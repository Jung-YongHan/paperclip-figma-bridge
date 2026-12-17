// A file path in a prompt, layer name or model report is never authority.
// Retain only completed, scoped tool events from this specific CLI process.
import {join, resolve} from 'node:path';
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
  const s=output.trim();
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
// Compute the path independently of the supplied text. Only the documented
// conversation layout and a matching CLI output notice may select a file.
function artifact(root,index,tool,output) {
  if(typeof output!=='string')return;
  const notice=output.slice(0,4096).trim();
  const names=['output.txt','output.json',...(tool==='get_screenshot'?['output.png','image.png','image_0.png']:['output.xml'])];
  for(const name of names){
    const path=join(root,'.system_generated','steps',String(index),name);
    for(const value of new Set([path,pathToFileURL(path).href,'file://'+path])){
      const at=notice.indexOf(value);
      if(at===-1)continue;
      const before=notice.slice(0,at);
      const after=notice.slice(at+value.length);
      if(before && (!/truncat|too long|too large|saved|offload|full output|exceed/i.test(before) ||
        !/[\s:'"\x60]$/.test(before) || /(?:file:|https?:|\/\.\.\/)/i.test(before)))continue;
      if(!after || /^(?:\.(?:\s|$)|[\s'"\x60)])/u.test(after))return path;
    }
  }
}
export function traceReader({cwd,config,args,operation,viewFiles,home=homedir(),startedAt=Date.now()}) {
  const work=realpathSync.native(cwd);
  const key=new URL(config.fileUrl).pathname.split('/')[2];
  const allowed=new Set([args.nodeId,args.compareId,...(args.sections||[])].filter(Boolean));
  const servers=config.figmaServerName?[config.figmaServerName.toLowerCase()]:serverNames;
  let buffer='',size=0,id,root,terminal='',invalid=false,legacy=false,linesRead=0,matched=0,rejected=0;
  const steps=new Set(), files=[], seen=new Set();
  function toolStep(s) {
    const info=s.tool_info, name=s.tool_name, index=s.step_index;
    if(!Number.isSafeInteger(index)||index<0||index>100000||steps.has(index)||steps.size>=256){invalid=true;return;}
    steps.add(index);
    if(!info || typeof name!=='string'||info.name!==name||info.error||s.error||info.isError)return;
    if(['run_command','write_to_file','replace_file_content','multi_replace_file_content','execute_command'].includes(name)){
      invalid=true;
      return;
    }
    const params=object(info.parameters);
    if(viewFiles){
      if(!['read_file','view_file','view_image'].includes(name))return;
      const path=params.Path??params.AbsolutePath??params.path;
      if(typeof path!=='string'||path.split('/').includes('..')||!viewedImage(info.output))return;
      const entry=viewFiles.find(e=>join(work,e.filename)===resolve(work,path));
      if(entry)seen.add(entry.nodeId);
      return;
    }
    const call=identify(name,params,servers);
    if(!call)return;
    const {tool,args:input}=call;
    const nodeId=typeof input.nodeId==='string'?input.nodeId.replace('-',':'):'';
    if(!allowed.has(nodeId)||input.fileKey!==key|| (operation==='peek'&&tool==='get_screenshot'))return;
    matched++;
    const path=artifact(root,index,tool,info.output);
    if(path && files.length<32) files.push({path,tool,nodeId});
    else if(path || (typeof info.output==='string' && /file:\/\/|\.system_generated\/steps\//.test(info.output))) rejected++;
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
      if(s.state==='DONE' && s.step_type==='tool' && !invalid)toolStep(s);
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
      return {out:(valid || (legacy && linesRead===1))?terminal:'{}',seen:valid?seen:new Set(),
        collect(){
          const snapshots=[];
          const stats={matched:valid?matched:0,files:0,metadata:0,images:0,viewed:0,rejected:valid?rejected:1};
          let budget=24*MiB;
          if(valid)for(const {path,tool,nodeId} of files){
            try {
              const bytes=readSpill({path,roots:[root],startedAt,maxBytes:Math.min(12*MiB,budget)});
              budget-=bytes.length;
              stats.files++;
              const parsed=parsePayload(bytes,tool,nodeId);
              snapshots.push({tool,nodeId,...parsed});
              stats[parsed.png?'images':'metadata']++;
            } catch {stats.rejected++;}
          }
          return {snapshots,stats};
        }};
    }
  };
}
