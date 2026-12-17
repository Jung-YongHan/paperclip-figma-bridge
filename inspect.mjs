import {join} from 'node:path';
import {writeFileSync} from 'node:fs';
import {readAccess} from './read-access.mjs';
import {readStructure,readPng} from './figma-read.mjs';
import {redact,makePrompt} from './execution.mjs';

const MAX_JOB_BYTES = 8*1024*1024, MAX_TOTAL_BYTES = MAX_JOB_BYTES*4;
const TTL = 5*60_000;
const rootKey = (url,id) => url+'#'+id;
const nodeLink = (url,id) => url+'?node-id='+id.replace(':','-');
const safeCode = e => /^FIGMA_(?:[A-Z_]+|HTTP_\d{3})$/.test(e?.code) ? e.code : 'FIGMA_READ_FAILED';

// Avoid keeping large base64 strings in job history. Scope media to the same job
// and file registration, evict early under memory pressure, and expire even when idle.
export function imageCache(clock=Date.now) {
  const entries=new Map();
  let total=0;
  function drop(id){
    const entry=entries.get(id);
    if(!entry)return;
    clearTimeout(entry.timer);
    total-=entry.size;
    entries.delete(id);
  }
  function put(id,key,images){
    drop(id);
    const size=images.reduce((sum,image)=>sum+image.png.length,0);
    if(!size||size>MAX_JOB_BYTES)return false;
    while(total+size>MAX_TOTAL_BYTES)drop(entries.keys().next().value);
    const timer=setTimeout(()=>drop(id),TTL);
    timer.unref();
    entries.set(id,{key,images,size,expires:clock()+TTL,timer});
    total+=size;
    return true;
  }
  function get(id,key){
    const found=entries.get(id);
    if(!found)return [];
    if(found.expires<=clock()||found.key!==key){drop(id);return [];}
    return found.images.map(({png})=>({type:'image',mimeType:'image/png',data:png.toString('base64')}));
  }
  return {put,get,clear(){for(const id of entries.keys())drop(id);}};
}

export function inspector({root,runner,request,media}) {
  // Hints are numeric IDs only. They are scoped to the registered file and
  // returned root, and never replace the fresh, authoritative read.
  const hints=new Map();
  function remember(key,report){
    if(!report?.sectionIds?.length||!report.figmaUrl)return;
    const id=new URL(report.figmaUrl).searchParams.get('node-id')?.replace('-',':');
    if(!id || report.figmaUrl!==nodeLink(key,id))return;
    const k=rootKey(key,id);
    hints.delete(k);
    hints.set(k,{ids:report.sectionIds,until:Date.now()+30*60_000});
    if(hints.size>64)hints.delete(hints.keys().next().value);
  }

  async function inspect({job,args,cfg,signal,cwd,checkTarget}) {
    const key=cfg.fileUrl, name=job.operation, nodeId=args.nodeId;
    const warnings=[];
    const hint=hints.get(rootKey(key,nodeId));
    const prior=hint?.until>Date.now()?hint.ids:[];
    let structure,token;
    const images=[];
    function check() {
      signal.throwIfAborted();
      if(!checkTarget())throw Error('File registration changed.');
    }
    try { token=readAccess(root); } catch {warnings.push('FIGMA_TOKEN_FILE_INVALID');}
    const input={fileUrl:key,nodeId,token,signal,request};
    if(token){
      check();
      try {
        structure=await readStructure(input);
        structure.summary=redact(structure.summary,cfg);
      } catch(e){warnings.push(safeCode(e));}
      check();
      if(warnings.some(code=>/^FIGMA_HTTP_(401|403|429)$/.test(code)))
        return {ok:false,outcomeUnknown:false,reasons:warnings,
          message:'REST read refused or rate limited. Check token scope, file access and quota.'};
      if(structure && !structure.truncated && args.sections) {
        const existing=new Set(structure.summary.split('\n').slice(1).map(row=>row.split(' ')[0]));
        const missing=args.sections.filter(id=>!existing.has(id));
        if(missing.length){
          return {ok:false,partial:true,reasons:['sections_missing'],outcomeUnknown:false,
            message:'Section IDs not found under the requested target: '+missing.join(', '),
            report:{outcome:'blocked',tools:['figma_rest_nodes'],figmaUrl:nodeLink(key,nodeId),
              evidence:structure.summary,metadata:'complete',sectionIds:structure.sectionIds,checkedSections:[],
              ...(name==='review'?{pixels:'none'}:{})}};
        }
      }
      // A direct, bounded metadata result needs no model re-interpretation.
      if(name==='peek' && structure){
        const rows=new Set(structure.summary.split('\n').slice(1).map(row=>row.split(' ')[0]));
        const wanted=args.sections || structure.sectionIds;
        const found=wanted.filter(id=>rows.has(id));
        if (found.length===wanted.length) {
          const report={outcome:'completed',tools:['figma_rest_nodes'],figmaUrl:nodeLink(key,nodeId),
            metadata:structure.truncated?'summary':'complete',sectionIds:structure.sectionIds,
            checkedSections:found,evidence:structure.summary,nodeCount:structure.nodeCount,
            requestCount:structure.requestCount};
          remember(key,report);
          return structure.truncated
            ? {ok:false,partial:true,reasons:['limited_metadata'],outcomeUnknown:false,report,
              message:'Bounded structure available. Inspect the listed child IDs for deeper details.'}
            : {ok:true,report,verification:'Figma REST node metadata'};
        }
      }
      if(name==='review'){
        for(const id of [nodeId,args.compareId].filter(Boolean)){
          check();
          try{
            const png=await readPng({...input,nodeId:id,version:structure?.version});
            check();
            writeFileSync(join(cwd,id===nodeId?'target.png':'reference.png'),png,{flag:'wx',mode:0o600});
            images.push({id,png});
          }catch(e){
            const code=safeCode(e);
            warnings.push(code);
            if(/^FIGMA_HTTP_(401|403|429)$/.test(code))break;
          }
        }
      }
    }
    check();
    const discovered=structure ? structure.sectionIds : prior;
    // The first prompt also requests sectioning if no previous hints exist.
    const sections=args.sections || (discovered.length?discovered:undefined);
    const scoped=sections?{...args,sections}:args;
    const inspection={summary:structure?.summary,images:images.map(image=>image.id)};
    const invoke=(op,a,opts)=>runner(makePrompt(op,a,cfg,undefined,opts),cfg,op,signal,{cwd,args:a});
    const denied=warnings.some(code=>/^FIGMA_HTTP_(401|403|429)$/.test(code));
    const result=denied
      ? {ok:false,outcomeUnknown:false,reasons:warnings,message:'REST image request refused or rate limited.'}
      : await invoke(name,scoped,inspection);
    check();
    if(result.ok)remember(key,result.report);
    // When the root was opaque, use only new child IDs. Do not submit a
    // duplicate request for the root or retry a denial, write or transport error.
    const report=result.report;
    if(!result.ok && result.reasons?.some(r=>['size_limit','image_url_only','limited_metadata','sections_missing'].includes(r))
        && !result.reasons.some(x=>['permission','missing_tool'].includes(x)) && (report?.figmaUrl===nodeLink(key,nodeId)||(!report?.figmaUrl && sections && report?.outcome==='blocked'))){
      const ids=sections||report.sectionIds||[];
      const remaining=ids.filter(id=>!report.checkedSections?.includes(id) && !report.attemptedSections?.includes(id));
      if(remaining.length){
        // Sibling IDs are independent targets. A dedicated multi-target
        // read keeps them in this same job and does not nest queue slots.
        const extra=await invoke(name,{...scoped,sections:remaining},{sectionOnly:true});
        check();
        const valid=extra.report?.figmaUrl===nodeLink(key,nodeId);
        const done=valid?remaining.filter(x=>extra.report.checkedSections?.includes(x)):[];
        if(done.length && (name==='review'?extra.report.pixels==='sections':extra.report.metadata!=='none')){
          report.figmaUrl=nodeLink(key,nodeId);
          report.checkedSections=[...new Set([...(report.checkedSections||[]),...done])];
          report.tools=[...new Set([...report.tools,...extra.report.tools])];
          if(name==='review'&&report.pixels!=='full')report.pixels='sections';
          if(report.metadata==='none'&&extra.report.metadata!=='none')report.metadata='summary';
          report.evidence=report.evidence.slice(0,6000)+'\nSection observations:\n'+extra.report.evidence.slice(0,17500);
          result.partial=true;
          result.message='Read coverage incomplete. See reasons and verified scope.';
          if(ids.every(x=>report.checkedSections.includes(x)))result.reasons=result.reasons.filter(x=>x!=='sections_missing');
          if(!result.reasons.length)result.reasons=['root_unverified'];
        }
      }
    }
    if (structure && !result.ok) {
      result.structure={summary:structure.summary,truncated:structure.truncated,sectionIds:structure.sectionIds};
      result.partial=true;
    }
    if(images.length){
      if(media.put(job.jobId,key,images))result.imageNodes=inspection.images;
      else warnings.push('IMAGES_TOO_LARGE_TO_CACHE');
      if(!result.ok)result.partial=true;
    }
    if(result.partial && !result.reasons?.length)result.reasons=['incomplete'];
    if(warnings.length&&!denied)result.warnings=[...new Set(warnings)];
    return result;
  }
  return {inspect,remember};
}
