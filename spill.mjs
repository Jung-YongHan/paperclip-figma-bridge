// A file path in a prompt, layer name or model report is never authority.
// Retain only completed, scoped tool events from this specific CLI process.
import {join} from 'node:path';
import {ticketReader} from './upload.mjs';
import {homedir} from 'node:os';
import {realpathSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {readSpill} from './spill-file.mjs';
import {parsePayload} from './payload.mjs';

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const toolNames=['get_metadata','get_design_context','get_screenshot'];
const serverNames=['figma','figma-desktop','figma-mcp','figma-remote'];
const MiB=1024*1024;
function object(value) {
  try {
    const obj=typeof value==='string'?JSON.parse(value):value;
    if(obj && typeof obj==='object' && !Array.isArray(obj))return obj;
  } catch {}
  return {};
}
function viewedImage(output) {
  if(typeof output!=='string')return false;
  const s=output.trim().replace(/^Created At: [^\r\n]{1,64}\r?\nCompleted At: [^\r\n]{1,64}\r?\n\s*/,'');
  if(/^Showing binary file of type image\/png\.?$/i.test(s))return true;
  if(/^(?:\[?image\]?|(?:viewed|displayed|loaded|opened|rendered)(?: the)? image(?: successfully)?[.!]?|image (?:displayed|loaded|rendered)(?: successfully)?[.!]?)$/i.test(s))return true;
  if(/^data:image\/png;base64,iVBORw0KGgo[a-z0-9+/=]+$/i.test(s))return true;
  if(/^image (?:file )?(?:successfully )?(?:viewed|read|loaded|displayed|opened)(?: successfully)?[.!]?$/i.test(s))return true;
  if(!s.startsWith('{'))return false;
  const o=object(s);
  return !o.error && !o.isError && o.type==='image' && o.mimeType==='image/png' &&
    typeof o.data==='string' && o.data.startsWith('iVBORw0KGgo');
}
function identify(name,params,servers) {
  if(name==='call_mcp_tool'){
    if(!servers.includes(params.ServerName?.toLowerCase?.()) || !toolNames.includes(params.ToolName))return;
    return {tool:params.ToolName,args:object(params.Arguments)};
  }
  for(const server of servers)for(const tool of toolNames){
    const n=name.toLowerCase();
    if(n==='mcp_'+server+'_'+tool || n==='mcp__'+server+'__'+tool)
      return {tool,args:params};
  }
}
// A screenshot notice may be a Markdown link, a JSON string, or just a
// filename. Match each reference to a precomputed directory. Never resolve
// text from a tool as a filesystem path, follow a URL, or search for files.
const shotNames=new Set(['image.png','image_0.png','output.png','output.txt','output.json',
  ...Array.from({length:32},(_,i)=>'media_'+i+'.png')]);
const reject=reason=>({source:'unknown',reason});
const denial=/\b(?:permission denied|not authorized|unauthorized|access denied|requires approval|permission (?:required|not granted)|not permitted|operation denied|forbidden)\b/i;
// Decode complete JSON envelopes only. A path in a prose fragment cannot
// change interpretation of the surrounding text by injecting JSON escapes.
function noticeText(text){
  let count=0;
  function unpack(value,depth,encodings){
    if(++count>128 || depth>8)throw Error();
    if(typeof value==='string'){
      if(encodings<2 && /^\s*["\[{]/.test(value)){
        let inner;
        try{inner=JSON.parse(value);}catch{return value;}
        return unpack(inner,depth+1,encodings+1);
      }
      return value;
    }
    if(value && typeof value==='object'){
      if(value.error||value.isError||value.denied)return 'Access denied';
      return Object.entries(value).map(([k,v])=>k+'\n'+unpack(v,depth+1,encodings)).join('\n');
    }
    return '';
  }
  return unpack(text,0,0).trim();
}
function screenshotArtifact(root,index,dir,output){
  if(output!=null && typeof output!=='string')return reject('unsupported_layout');
  const raw=output||'';
  let notice;
  try{notice=noticeText(raw.slice(0,65536));}catch{return reject('limit');}
  if(denial.test(notice))return reject('denied');
  // Do not treat a discarded tail as evidence of an unambiguous file.
  if(raw.length>65536 && /file:\/|\.system_generated|\/brain\/|https?:\/|offloaded to|\/media_\d+\./i.test(raw))
    return reject('limit');
  const tag='.system_generated/steps/';
  const starts=[pathToFileURL(root).href+'/', 'file://'+root+'/', root+'/', 'file:'+root+'/'];
  const id=root.split('/').at(-1);
  const matched=new Set();
  let rest='',last=0,count=0;
  for(const m of notice.matchAll(/\.system_generated\/steps\//g)){
    if(++count>32)return reject('limit');
    const before=notice.slice(last,m.index);
    const base=starts.find(p=>before.endsWith(p));
    if(!base){
      if(before.includes('/brain/') && !before.endsWith('/brain/'+id+'/'))return reject('foreign_session');
      return reject('outside_step');
    }
    const prefix=before.slice(0,-base.length);
    if(prefix && (!/[\s"'(\x60\[<:=,]$/u.test(prefix) ||
      /(?:https?|file):[^\s"'<>]*$/i.test(prefix)))return reject('untrusted_path');
    const at=m.index+tag.length;
    if(!notice.startsWith(index+'/',at))return reject('foreign_step');
    const tail=notice.slice(at+String(index).length+1);
    // Permit punctuation around the name, never a second extension, encoded
    // suffix, a query or a child path. Only constants from shotNames are used.
    const name=tail.match(/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/)?.[0];
    if(!name || !/^(?:$|\.(?:\s|$)|[\s"'\x60)\]>,;:}])/.test(tail.slice(name.length)))return reject('unsafe_marker');
    if(!shotNames.has(name))return reject(/\.(?:jpe?g|gif|webp)$/i.test(name)?'unsupported_media':'unsupported_name');
    matched.add(name);
    rest+=prefix+' ';
    last=notice.length-tail.length+name.length;
  }
  rest+=notice.slice(last);
  if(/file:\/|\.system_generated|\/brain\/|(?:^|[\s"'(\x60\[<=])(?:~?\/(?!>)|\.\.?\/|[a-z]:\\)|\/\.\.\//i.test(rest))
    return reject(matched.size?'mixed_markers':'untrusted_path');
  // Some wrappers use a bare name. It is a hint, never authority to
  // choose a directory. An unrelated URL cannot authorize a bare hint.
  const explicit=matched.size>0;
  if(!explicit && /https?:\/\//i.test(notice))return reject('url_only');
  for(const m of rest.matchAll(/(?:^|[\s"'(\x60\[<:=,])((?:media_\d+|image(?:_\d+)?|output)\.[a-zA-Z0-9_-]+)(?=$|\.(?:\s|$)|[\s"'\x60)\]>,;:}])/g)){
    if(!shotNames.has(m[1]))return reject('unsupported_name');
    matched.add(m[1]);
  }
  if(matched.size>1)return reject([...matched].every(n=>n.endsWith('.png'))?'ambiguous_media':'mixed_markers');
  if(matched.size){
    const [name]=matched;
    if(!explicit)return {path:join(dir,name),source:name.endsWith('.png')?'step_media':'step_result',implicit:true};
    return {path:join(dir,name),source:name.endsWith('.png')?'media':'notice'};
  }
  if(/Resource offloaded to|file:|media_\d+\.|(?:^|\s)\S+\.(?:png|jpe?g|webp)\b/i.test(notice))return reject('unsupported_layout');
  // A lazy call can omit the artifact pointer entirely. Recovery is gated
  // below on a size limit and missing coverage for this exact node.
  return {source:'step_png',implicit:true,path:join(dir,'media_0.png'),fallback:join(dir,'output.txt')};
}

// Derive every filesystem path from the authenticated process and exact tool
// step. Provider text may corroborate this path but cannot supply a directory.
function artifact(root,index,tool,output) {
  const dir=join(root,'.system_generated','steps',String(index));
  if(tool==='get_screenshot')return screenshotArtifact(root,index,dir,output);
  const notice=typeof output==='string'?output.slice(0,65536).trim():'';
  if(denial.test(notice))return reject('denied');
  const names=['output.txt','output.json','output.xml'];
  const marker=typeof output==='string' && /file:|\.system_generated\/steps\/|\/brain\/|Resource offloaded to/i.test(output);
  if(marker){
    for(const name of names){
      const path=join(dir,name);
      for(const value of new Set([pathToFileURL(path).href,'file://'+path,path])){
        const at=notice.indexOf(value);
        if(at===-1)continue;
        const before=notice.slice(0,at);
        const after=notice.slice(at+value.length);
        if(before && (!/truncat|too long|too large|saved|offload|full output|exceed/i.test(before) ||
          !/[\s:'"\x60]$/.test(before) || /(?:file:|https?:|\/\.\.\/)/i.test(before)))continue;
        if(/file:|\.system_generated\/steps\//i.test(after))continue;
        if(!after || /^(?:\.(?:\s|$)|[\s'"\x60)\]])/u.test(after))
          return {path,source:'notice'};
      }
    }
    const homePaths=[root,pathToFileURL(root).href];
    const reason=/\/media_\d+\.(?:jpg|jpeg|webp|gif)\b/i.test(notice)?'unsupported_media':
      homePaths.some(p=>notice.includes(p+'/')) && ![dir,pathToFileURL(dir).href].some(p=>notice.includes(p+'/'))?'step_mismatch':
      notice.includes('/brain/') && !notice.includes('/brain/'+root.split('/').at(-1)+'/')?'session_mismatch':
      !notice.includes('.system_generated/steps/')?'unsupported_layout':'marker_mismatch';
    return {source:'unknown',reason};
  }
  // A missing pointer is possible in lazy call_mcp_tool mode. Only when
  // coverage is missing may we try the canonical result of this specific call.
  if(typeof output==='string' && /https?:\/\//i.test(output) && /^https?:/i.test(notice))return {source:'unknown',reason:'url_only'};
  if(output!=null && typeof output!=='string')return {source:'unknown',reason:'unsupported_layout'};
  if(notice && /(?:^|\s)(?:\/(?!>)|~\/|[a-z]:\\)|permission denied|not authorized|access denied|requires approval/i.test(notice))
    return {source:'unknown',reason:'marker_mismatch'};
  return {source:'step_text',implicit:true,path:join(dir,'output.txt')};
}

function needsRecovery(result,args,tool,nodeId){
  if(!result?.report || result.ok || result.report.outcome==='failed')return false;
  const r=result.report;
  if(!result.reasons?.includes('size_limit') || result.reasons.some(x=>['permission','missing_tool'].includes(x)))return false;
  if(tool==='get_screenshot'){
    if(nodeId===args.nodeId)return r.pixels!=='full';
    if(nodeId===args.compareId)return r.referencePixels!=='full';
    return !r.checkedSections?.includes(nodeId);
  }
  return nodeId===args.nodeId && r.metadata!=='complete';
}

// Read only the CLI's structured tool events. No paths provided by the model
// are opened here. A summary is eligible for a pixel check, not proof by itself.
function viewerReceipt(s,entryList,work,cwd){
  const info=s.tool_info,name=s.tool_name;
  if(!info || info.name!==name || typeof name!=='string')return {problem:'invalid_trace'};
  if(!['read_file','view_file','view_image'].includes(name))return {problem:'other_tool'};
  const params=object(info.parameters);
  const keys=['Path','AbsolutePath','path','file_path','filePath'].filter(k=>Object.hasOwn(params,k));
  const path=params[keys[0]];
  if(keys.length!==1 || typeof path!=='string' || !path || /[\p{Cc}\p{Cf}]/u.test(path))return {problem:'invalid_path'};
  const entry=entryList.find(({filename})=>[filename,'./'+filename,join(cwd,filename),join(work,filename),
    pathToFileURL(join(work,filename)).href].includes(path));
  if(!entry)return {problem:'path_mismatch'};
  const nodeId=entry.nodeId;
  const output=info.output;
  const text=(typeof output==='string'?output:JSON.stringify(output)||'').slice(0,8192);
  const error=info.error || s.error;
  if(denial.test(text) || denial.test(JSON.stringify(error)||'') ||
     /(?:\b(?:denied|EACCES|EPERM|unauthorized|permission[_ -]?denied)\b|not allowed to read|access (?:is )?restricted)/i.test(text+' '+JSON.stringify(error)))
    return {nodeId,status:'denied'};
  if(s.state!=='DONE' || error || info.isError || output?.isError || output?.error ||
     /\b(?:error|failed|not found|no such file|unable to|invalid file|could not|cannot|unsupported|not supported|unavailable)\b/i.test(text))
    return {nodeId,status:'tool_error'};
  if(['StartLine','EndLine','ByteOffset','ByteLimit','offset','limit'].some(k=>params[k]!=null))
    return {nodeId,status:'unsafe_view'};
  if(viewedImage(output))return {nodeId,status:'native'};
  // Some CLI versions emit a summary or omit media from the event. Require
  // the independently generated code in the actual PNG for those receipts.
  return {nodeId,status:text.trim()?'output_unrecognized':'output_empty'};
}

export function traceReader({cwd,config,args,operation,viewFiles,readCheck,home=homedir(),startedAt=Date.now()}) {
  const work=realpathSync.native(cwd);
  const key=new URL(config.fileUrl).pathname.split('/')[2];
  const allowed=new Set([args.nodeId,args.compareId,...(args.sections||[])].filter(Boolean));
  const servers=config.figmaServerName?[config.figmaServerName.toLowerCase()]:serverNames;
  let buffer='',size=0,id,root,terminal='',invalid=false,legacy=false,linesRead=0,matched=0,rejected=0,inlineBudget=24*MiB;
  const upload=readCheck || (operation==='place'?ticketReader(config,args,servers):null);
  const steps=new Set(), files=[], seen=new Set();
  const receipts=new Map();
  let viewProblem;
  function toolStep(s) {
    const info=s.tool_info, name=s.tool_name, index=s.step_index;
    if(!Number.isSafeInteger(index)||index<0||index>100000||steps.has(index)||steps.size>=256){invalid=true;return;}
    steps.add(index);
    if(upload){upload.step(s);return}
    if(viewFiles){
      const {problem,nodeId,status}=viewerReceipt(s,viewFiles,work,cwd);
      if(problem){viewProblem ||= problem;return;}
      if(receipts.has(nodeId)){
        // A later successful step can never override a denial or error.
        if(!['native','output_empty','output_unrecognized'].includes(receipts.get(nodeId)))return;
        if(['output_empty','output_unrecognized'].includes(status))return;
      }
      receipts.set(nodeId,status);
      if(status==='native')seen.add(nodeId);
      else seen.delete(nodeId);
      return;
    }
    if(!info || typeof name!=='string'||info.name!==name||info.error||s.error||info.isError)return;
    if(['run_command','write_file','edit_file','write_to_file','replace_file_content','multi_replace_file_content','execute_command'].includes(name)){
      invalid=true;
      return;
    }
    const params=object(info.parameters);
    const call=identify(name,params,servers);
    if(!call)return;
    const {tool,args:input}=call;
    const nodeId=typeof input.nodeId==='string'?input.nodeId.replace('-',':'):'';
    if(!allowed.has(nodeId)||input.fileKey!==key|| (operation==='peek'&&tool==='get_screenshot'))return;
    matched++;
    // A typed MCP result is an in-memory candidate only. Never interpret
    // properties of an object as filesystem hints.
    const typed=tool==='get_screenshot' && info.output!=null && typeof info.output==='object';
    const candidate=typed ? {source:'inline',implicit:true,memoryOnly:true}
      : artifact(root,index,tool,info.output);
    if(files.length>=32){rejected++;return;}
    let inline;
    const value=typed ? JSON.stringify(info.output) : info.output;
    if(candidate.implicit && typeof value==='string' && /^\s*(?:<|[\[{]|Created At:|iVBORw0KGgo|data:image\/png)/.test(value)){
      const length=Buffer.byteLength(value);
      if(length<=Math.min(inlineBudget,12*MiB)){
        inline=Buffer.from(value);inlineBudget-=length;
      }
    }
    files.push({candidate,tool,nodeId,inline});
  }
  function line(value){
    if(!value.trim())return;
    if(value.length>16*MiB)throw Error();
    linesRead++;
    const event=object(value);
    if(terminal){invalid=true;terminal='{}';return;}
    if(event.event==='init'){
      if(id||typeof event.conversation_id!=='string'||!uuid.test(event.conversation_id)||
        ![cwd,work].includes(event.init?.cwd)||event.init?.permission_mode==='always-proceed'){
        invalid=true;return;
      }
      id=event.conversation_id;
      root=join(home,'.gemini','antigravity-cli','brain',id);
    } else if(event.event==='step_update'){
      const s=event.step_update;
      if(!id||s?.conversation_id!==id || (event.conversation_id!=null&&event.conversation_id!==id)){invalid=true;return;}
      if((s.state==='DONE'||(viewFiles && s.state==='ERROR')||(upload && ['ERROR','FAILED','CANCELLED'].includes(s.state))) && s.step_type==='tool' && !invalid)toolStep(s);
    } else if(event.event==='result'){
      const res=event.result;
      if(!id||res?.conversation_id!==id||res.status!=='SUCCESS'||res.error||
         (event.conversation_id!=null&&event.conversation_id!==id))invalid=true;
      terminal=JSON.stringify(res||{});
    } else {
      // Older wrappers can return a single envelope. Never use it for disk reads.
      invalid=true;
      if(linesRead===1 && !event.event && event.status){legacy=true;terminal=value;}
    }
    if(terminal.length>1_000_000)throw Error();
  }
  return {
    write(data){
      size+=Buffer.byteLength(data);
      if(size>64*MiB)throw Error();
      const lines=(buffer+data).split('\n');
      buffer=lines.pop();
      if(buffer.length>16*MiB)throw Error();
      for(const row of lines)line(row);
    },
    finish(){
      line(buffer);
      const valid=!!(terminal && id && !invalid);
      if(readCheck)return {out:'',reservation:{...readCheck.finish(valid,valid?JSON.parse(terminal).response:null),session:id}};
      if(upload)return {out:'',reservation:upload.finish(valid,valid?JSON.parse(terminal).response:null)};
      return {out:(valid || (legacy && linesRead===1))?terminal:'{}',seen:valid && !viewProblem?seen:new Set(),
        viewTrace:viewFiles?{receipts,problem:valid?viewProblem:'invalid_trace'}:undefined,
        collect(result){
          const snapshots=[],details=[];
          const stats={matched:valid?matched:0,files:0,metadata:0,images:0,viewed:0,rejected:valid?rejected:1};
          let budget=24*MiB;
          if(valid && !result?.reasons?.some(x=>['permission','missing_tool'].includes(x)) && result?.report?.outcome!=='failed')
          for(const {candidate,tool,nodeId,inline} of files){
            let {source,path,reason,implicit}=candidate;
            const needed=needsRecovery(result,args,tool,nodeId);
            if(implicit && !needed){
              // A successful inline review may already contain the target
              // PNG. Save that exact payload without reading any step files
              // or running an extra viewer that could change its coverage.
              if(inline && inline.length<=budget && tool==='get_screenshot' &&
                result?.report?.outcome==='completed' &&
                ((nodeId===args.nodeId && result.report.pixels==='full') ||
                  (nodeId===args.compareId && result.report.referencePixels==='full'))){
                try {
                  const {png}=parsePayload(inline,tool,nodeId);
                  if(png){
                    snapshots.push({nodeId,tool,png,previewOnly:true});
                    details.push({nodeId,tool,source:'inline',reason:'decoded'});
                    stats.images++;
                    budget-=inline.length;
                  }
                } catch { /* Image bytes are optional. No disk fallback here. */ }
              }
              continue;
            }
            // Keep the normal inline section evidence. A failed second viewer
            // must not remove a section already covered in this same review.
            // The root and reference always have their own full-image gate.
            if(tool==='get_screenshot' && nodeId!==args.nodeId && nodeId!==args.compareId &&
              result?.report?.outcome==='completed' && result.report.pixels==='sections' &&
              result.report.checkedSections?.includes(nodeId))continue;
            if(reason==='url_only' && !needed && !result?.reasons?.includes('image_url_only'))continue;
            const report=code=>details.push({nodeId,tool,source,reason:code});
            if(reason){stats.rejected++;report(reason);continue;}
            if(budget<=0){stats.rejected++;report('limit');continue;}
            let parsed;
            // A complete structured result may be in the tool stream even if
            // the model only saw a preview. Never parse a final answer as data.
            if(implicit && inline && inline.length<=budget){
              try{
                const decoded=parsePayload(inline,tool,nodeId);
                if(!decoded.truncated){parsed=decoded;source='inline';budget-=inline.length;}
              }catch{}
            }
            if(!parsed){
              if(candidate.memoryOnly){stats.rejected++;report('invalid_payload');continue;}
              let bytes;
              const read=target=>readSpill({path:target,roots:[root],startedAt,maxBytes:Math.min(12*MiB,budget)});
              try{
                bytes=read(path);
              }catch(e){
                // A CLI can spill a single MCP image envelope as text. Only
                // ENOENT for an implicit PNG permits checking its peer result.
                if(e.reason!=='missing' || !candidate.fallback){
                  stats.rejected++;report(e.reason||'unreadable');continue;
                }
                source='step_result';
                try{bytes=read(candidate.fallback);}
                catch(err){stats.rejected++;report(err.reason==='missing'?'no_media':err.reason||'unreadable');continue;}
              }
              budget-=bytes.length;
              stats.files++;
              try {parsed=parsePayload(bytes,tool,nodeId);}
              catch {stats.rejected++;report('invalid_payload');continue;}
            }
            snapshots.push({tool,nodeId,...parsed});
            stats[parsed.png?'images':'metadata']++;
            report(parsed.truncated?'truncated':'decoded');
          }
          return {snapshots,stats,details};
        }};
    }
  };
}
