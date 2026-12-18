import {join} from 'node:path';
import {proofCopy} from './viewer.mjs';
import {writeFileSync,mkdtempSync,rmSync,realpathSync} from 'node:fs';
import {makePrompt,viewPrompt,parseReport} from './execution.mjs';

const MAX_JOB_BYTES = 8*1024*1024, MAX_TOTAL_BYTES = MAX_JOB_BYTES*4;
const TTL = 5*60_000;
const rootKey = (url,id) => url+'#'+id;
const nodeLink = (url,id) => url+'?node-id='+id.replace(':','-');
// Avoid keeping large base64 strings in job history. Scope media to the same job
// and file registration, evict early under memory pressure, and expire even when idle.
export function imageCache(clock=Date.now, stage, warn=()=>{}) {
  const entries=new Map();
  // Keep failed cleanup visible for the lifetime of the corresponding job.
  // A retry after a replaced path must not turn a failure into "released".
  const cleanupFailures=new Set();
  function failed(id) {
    cleanupFailures.add(id);
    try { warn('Temporary PNG cleanup incomplete. Check the private work directory.'); } catch {}
    return false;
  }
  let total=0;
  function drop(id){
    const entry=entries.get(id);
    if(!entry)return !cleanupFailures.has(id);
    clearTimeout(entry.timer);
    total-=entry.size;
    entries.delete(id);
    if(entry.preview && !entry.preview.dispose())return failed(id);
    return true;
  }
  function put(id,key,images){
    if(!drop(id))return false;
    const size=images.reduce((sum,image)=>sum+image.png.length,0);
    if(!size||size>MAX_JOB_BYTES)return false;
    while(total+size>MAX_TOTAL_BYTES)drop(entries.keys().next().value);
    const timer=setTimeout(()=>drop(id),TTL);
    timer.unref();
    entries.set(id,{key,images,size,expires:clock()+TTL,timer});
    total+=size;
    return true;
  }
  function lookup(id,key){
    const found=entries.get(id);
    if(!found)return;
    if(found.expires<=clock()||found.key!==key){drop(id);return;}
    return found;
  }
  function get(id,key){
    return lookup(id,key)?.images.map(({png})=>({type:'image',mimeType:'image/png',data:png.toString('base64')})) || [];
  }
  function files(id,key){
    const entry=lookup(id,key);
    if(cleanupFailures.has(id))return {imageStatus:'cleanup_failed'};
    if(!entry || !stage) return {imageStatus:'unavailable'};
    try {
      entry.preview ??= stage(entry.images,entry.expires);
      const imageFiles=entry.preview.paths();
      if(lookup(id,key)!==entry) return {imageStatus:cleanupFailures.has(id)?'cleanup_failed':'unavailable'};
      return {imageStatus:'ready',imageFiles,imageExpiresAt:new Date(entry.expires).toISOString()};
    } catch(e) {
      const removed=drop(id);
      if(e.cleanupFailed && removed)failed(id);
      return {imageStatus:cleanupFailures.has(id)?'cleanup_failed':'unavailable'};
    }
  }
  return {put,get,files,drop,forget(id){drop(id);cleanupFailures.delete(id);},
    clear(){for(const id of entries.keys())drop(id);cleanupFailures.clear();}};
}

// Only the throwaway viewer copy can contain a proof strip. The registered
// Figma file and the bytes held by imageCache are never changed.
export async function reviewImages({staged,runner,cfg,op,signal,cwd,args}){
  const dir=realpathSync.native(mkdtempSync(join(cwd,'view-')));
  try{
    const viewFiles=[], codes=new Set();
    for(const [id,png] of staged){
      if(!/^\d{1,18}:\d{1,18}$/.test(id))throw Error('Invalid review target.');
      const filename=id.replace(':','-')+'.png';
      const path=join(dir,filename);
      let copy=proofCopy(png);
      // Do not allow two nodes in one call to share verification digits.
      for(let i=0;copy && codes.has(copy.code) && i<3;i++)copy=proofCopy(png);
      if(copy && codes.has(copy.code))throw Error('Duplicate review receipt.');
      if(copy)codes.add(copy.code);
      writeFileSync(path,copy?.png||png,{flag:'wx',mode:0o400});
      viewFiles.push({nodeId:id,filename,path,code:copy?.code});
    }
    signal.throwIfAborted();
    const view=await runner(viewPrompt(viewFiles,args),cfg,op,signal,{cwd:dir,args,viewFiles});
    if(view?.diagnostics)return view;
    const reason=/permission/i.test(view?.message||'')?'denied':
      /timed out/i.test(view?.message||'')?'viewer_timeout':'view_failed';
    return {ok:false,views:[],diagnostics:Object.fromEntries(viewFiles.map(f=>[f.nodeId,reason]))};
  }finally{
    rmSync(dir,{recursive:true,force:true,maxRetries:2});
  }
}

export function inspector({runner,media}) {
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
    const warnings=[],details=[];
    const hint=hints.get(rootKey(key,nodeId));
    const prior=hint?.until>Date.now()?hint.ids:[];
    const sections=args.sections || (name!=='handoff'&&prior.length?prior:undefined);
    const scoped=sections?{...args,sections}:args;
    const stats={matched:0,files:0,metadata:0,images:0,viewed:0,rejected:0};
    let collected=false, descendants;
    const inScope=id=>!descendants||descendants.has(id);
    const images=new Map();
    function check(){
      signal.throwIfAborted();
      if(!checkTarget())throw Error('File registration changed.');
    }
    async function invoke(op,a,opts={}){
      check();
      let recovered;
      const res=await runner(makePrompt(op,a,cfg,undefined,opts),cfg,op,signal,
        {cwd,args:a,collect:data=>{recovered=data;}});
      check();
      if(!recovered || !res.report || res.reasons?.some(r=>['permission','missing_tool'].includes(r)))return res;
      collected=true;
      if(recovered.details)details.push(...recovered.details);
      for(const k of Object.keys(stats))stats[k]+=recovered.stats[k]||0;
      if(!recovered.snapshots.length)return res;
      const r=res.report;
      const hasHandoff=op==='handoff' && r.metadata==='complete' && r.outcome==='completed' && r.tools.some(t=>t.endsWith('get_design_context'));
      const expectedLink=nodeLink(key,nodeId);
      if(r.figmaUrl!==expectedLink && (r.figmaUrl || r.outcome!=='blocked'))return res;
      const wanted=a.sections||[];
      const selected=recovered.snapshots.filter(s=>{
        const target=!opts.sectionOnly&&(s.nodeId===nodeId || s.nodeId===a.compareId);
        if(s.previewOnly){
          if(target && r.figmaUrl===expectedLink && s.tool==='get_screenshot' && s.png &&
            op!=='peek' && !images.has(s.nodeId))images.set(s.nodeId,s.png);
          return false;
        }
        return target || (wanted.includes(s.nodeId) && inScope(s.nodeId));
      });
      if(!selected.length)return res;
      const visual=op!=='peek', checked=new Set(r.checkedSections||[]);
      const summaries=selected.filter(s=>s.summary);
      const structure=summaries.find(s=>s.nodeId===nodeId && s.tool==='get_metadata') ||
        summaries.find(s=>s.nodeId===nodeId);
      const observations=[];
      const tools=new Set(r.tools);
      for(const snap of selected)tools.add(snap.tool);
      if(structure){
        r.metadata=structure.truncated?'summary':'complete';
        r.sectionIds=structure.sectionIds;
        r.nodeCount=structure.nodeCount;
        const rows=new Set(structure.summary.split('\n').slice(1).map(row=>row.split(' ')[0]));
        if(!visual)for(const id of wanted)if(rows.has(id))checked.add(id);
        if(!structure.truncated){
          rows.delete(nodeId);
          descendants=rows;
          for(const id of checked)if(!inScope(id))checked.delete(id);
        }
        res.structure={summary:structure.summary,truncated:structure.truncated,sectionIds:structure.sectionIds};
      }
      if(!visual){
        for(const s of summaries)if(wanted.includes(s.nodeId) && inScope(s.nodeId) && !s.truncated)checked.add(s.nodeId);
        if(!structure && summaries.length && r.metadata==='none')r.metadata='summary';
        if(!structure)for(const s of summaries)if(inScope(s.nodeId))observations.push(s.summary);
      }
      const staged=new Map();
      if(visual)for(const {nodeId:id,png} of selected){
        if(!png||staged.has(id)||(id!==nodeId&&id!==a.compareId&&!inScope(id)))continue;
        if(id===nodeId||id===a.compareId)images.set(id,png);
        staged.set(id,png);
      }
      if(staged.size){
        // A file is evidence of retrieval only. A matching native view plus a
        // concrete observation are both required before crediting visual QA.
        if(staged.has(nodeId))r.pixels='none';
        if(staged.has(a.compareId))r.referencePixels='none';
        for(const id of staged.keys())checked.delete(id);
        check();
        const view=await reviewImages({staged,runner,cfg,op,signal,cwd,args:a});
        check();
        for(const {nodeId:id,evidence} of view.views||[]){
          if(!staged.has(id))continue;
          stats.viewed++;
          if(id===nodeId)r.pixels='full';
          else if(id===a.compareId)r.referencePixels='full';
          else checked.add(id);
          observations.push(id+' '+evidence);
        }
        for(const id of staged.keys()){
          const viewed=view.views?.some(v=>v.nodeId===id);
          details.push({nodeId:id,tool:'viewer',source:'viewer',reason:view.diagnostics[id]||'no_view'});
          if(!viewed)warnings.push('IMAGE_VIEW_UNVERIFIED');
        }
      }
      r.figmaUrl=expectedLink;
      r.tools=[...tools];
      r.checkedSections=[...new Set([...wanted.filter(id=>checked.has(id)),...checked])].slice(0,12);
      if(visual && r.pixels!=='full')r.pixels=checked.size?'sections':'none';
      if(observations.length)r.evidence=('Recovered observations:\n'+observations.join('\n')).slice(0,15800)+'\nInitial MCP report:\n'+r.evidence.slice(0,8000);
      if(structure && !visual)r.evidence=structure.summary+'\nInitial MCP report:\n'+r.evidence.slice(0,7500);
      // Reuse the same coverage gates as inline results. A structural summary
      // cannot replace an engineering handoff or verify screenshot pixels.
      const complete=(!visual?!!structure && !structure.truncated && structure.tool==='get_metadata':
        r.pixels==='full' && r.metadata==='complete' && (!a.compareId||r.referencePixels==='full')) &&
        wanted.every(id=>checked.has(id)) && (!staged.size || [...staged.keys()].every(id=>
          id===nodeId?r.pixels==='full':id===a.compareId?r.referencePixels==='full':checked.has(id))) &&
        (op!=='handoff'||hasHandoff) &&
        !res.reasons?.includes('incomplete') && r.outcome!=='failed';
      const reason=res.reasons?.includes('incomplete')?'incomplete':res.reasons?.includes('image_url_only')&&r.pixels!=='full'?'image_url_only':'size_limit';
      const onlySections=r.metadata==='complete' && (!visual || (r.pixels==='full' && (!a.compareId||r.referencePixels==='full'))) &&
        wanted.some(id=>!checked.has(id)) && !res.reasons?.includes('incomplete');
      const repaired={...r,outcome:complete?'completed':r.outcome,reason:(complete||onlySections)?null:reason};
      const parsed=parseReport(JSON.stringify({status:'SUCCESS',response:repaired}),cfg,op,a);
      if(parsed.report && r.nodeCount)parsed.report.nodeCount=r.nodeCount;
      if(res.structure)parsed.structure=res.structure;
      if(parsed.ok)parsed.verification=visual?'validated MCP output and agent-reported visual inspection':'validated MCP structure';
      return parsed;
    }
    let result=await invoke(name,scoped);
    check();
    if(result.ok)remember(key,result.report);
    // When the root was opaque, use only new child IDs. Do not submit a
    // duplicate request for the root or retry a denial, write or transport error.
    const report=result.report;
    if(name!=='handoff' && !result.ok && result.reasons?.some(r=>['size_limit','image_url_only','limited_metadata','sections_missing'].includes(r))
        && !result.reasons.some(x=>['permission','missing_tool'].includes(x)) && (report?.figmaUrl===nodeLink(key,nodeId)||(!report?.figmaUrl && sections && report?.outcome==='blocked'))){
      const ids=sections||report.sectionIds||[];
      const remaining=ids.filter(id=>inScope(id) && !report.checkedSections?.includes(id) && !report.attemptedSections?.includes(id));
      if(remaining.length){
        // Sibling IDs are independent targets. A dedicated multi-target
        // read keeps them in this same job and does not nest queue slots.
        const extra=await invoke(name,{...scoped,sections:remaining},{sectionOnly:true});
        check();
        const denied=extra.reasons?.find(r=>['permission','missing_tool','missing_tool_evidence'].includes(r));
        if(denied)result.reasons=[...new Set([...result.reasons,denied])];
        const valid=extra.report?.figmaUrl===nodeLink(key,nodeId) && extra.report.outcome!=='failed' && !denied;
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
          if(!result.reasons.length){
            const merged=parseReport(JSON.stringify({status:'SUCCESS',response:report}),cfg,name,scoped);
            if(merged.ok){
              result={...merged,report,...(result.structure?{structure:result.structure}:{})};
              remember(key,report);
            }else result.reasons=['root_unverified'];
          }
        }
      }
    }
    if(collected)result.recovery=stats;
    if(details.length)result.recoveryDetails=details.slice(0,96);
    if(images.size && !result.reasons?.some(r=>['permission','missing_tool'].includes(r))){
      const list=[nodeId,args.compareId].filter(id=>images.has(id)).map(id=>({id,png:images.get(id)}));
      if(media.put(job.jobId,key,list))result.imageNodes=list.map(image=>image.id);
      else warnings.push('IMAGES_TOO_LARGE_TO_CACHE');
      if(!result.ok)result.partial=true;
    }
    if(result.partial && !result.reasons?.length)result.reasons=['incomplete'];
    if(warnings.length)result.warnings=[...new Set(warnings)];
    return result;
  }
  return {inspect,remember};
}
