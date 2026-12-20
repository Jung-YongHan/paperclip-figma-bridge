// Only fixed MCP methods and argument builders. No general RPC or JavaScript
// endpoint is exposed to the bridge client. Never retry a create POST.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readPrivate } from './storage.mjs';
import { fileInfo } from './file-url.mjs';

const endpoint='https://mcp.figma.com/mcp';
const probe='return {editor:figma.editorType, title:figma.root.name, pages:figma.root.children.length}';
function json(result){
  if(result.structuredContent)return result.structuredContent;
  try{return JSON.parse(result.content[0].text);}catch{throw Error('Unexpected MCP response.');}
}
export function receipt(result,editorType){
  const data=json(result);
  const key=data.file_key;
  if(typeof key!=='string'||!/^[A-Za-z0-9]{6,128}$/.test(key))throw Error('Missing creation receipt.');
  const f=fileInfo(data.file_url??data.url);
  if(data.url&&fileInfo(data.url).fileUrl!==f.fileUrl)throw Error('Conflicting file URLs.');
  if(f.fileKey!==key||f.editorType!==editorType)throw Error('Conflicting creation receipt.');
  return f;
}
export function remote(signal,send=fetch,home=homedir()){
  const auth=readPrivate(join(home,'.gemini','antigravity-cli','mcp_oauth_tokens.json'))?.[endpoint]?.token;
  const token=auth?.access_token;
  if(typeof token!=='string'||!token||/\s/.test(token)||Date.parse(auth.expiry)<=Date.now())
    throw Error('Refresh the official Figma connection in Antigravity.');
  let seq=0;
  async function rpc(method,params){
    const id=++seq;
    const timer=AbortSignal.timeout(60000);
    const r=await send(endpoint,{method:'POST',redirect:'error',signal:signal?AbortSignal.any([signal,timer]):timer,
      headers:{Authorization:'Bearer '+token,Accept:'application/json, text/event-stream','Content-Type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id,method,params})});
    if(!r.ok)throw Error('Official MCP HTTP '+r.status);
    let size=0;const bytes=[];
    for await(const chunk of r.body){
      if((size+=chunk.length)>2000000)throw Error('Oversized MCP reply.');
      bytes.push(chunk);
    }
    const raw=Buffer.concat(bytes).toString('utf8');
    const messages=/^data:/m.test(raw)?raw.split(/\r?\n/).filter(x=>x.startsWith('data:')).map(x=>x.slice(5)):[raw];
    const replies=messages.map(x=>JSON.parse(x)).filter(x=>x.id===id&&x.jsonrpc==='2.0');
    const [m]=replies;
    if(replies.length!==1||m.error||!m.result||m.result.isError)throw Error('Official MCP request refused.');
    return m.result;
  }
  const call=(name,args)=>rpc('tools/call',{name,arguments:args});
  async function skill(name){
    const uri='skill://figma/'+name+'/SKILL.md';
    const doc=await rpc('resources/read',{uri});
    if(!doc.contents?.[0]?.text?.includes('name: '+name))throw Error('Required Figma guidance unavailable.');
  }
  return {
    async plans(){return json(await call('whoami',{})).whoami.plans;},
    async create({name,editorType},{planKey,projectId},beforeSend){
      const args={fileName:name,editorType,planKey,...(projectId?{projectId}:{})};
      await skill('figma-create-new-file');
      signal?.throwIfAborted();
      beforeSend();
      return receipt(await call('create_new_file',args),editorType);
    },
    async inspect({fileKey,editorType},write){
      if(editorType==='design'){
        const m=await call('get_metadata',{fileKey});
        if(!m.content?.some(x=>x.type==='text'&&x.text?.trim()))throw Error('No metadata.');
        if(!write)return {read:true,writeProbe:false,editorType};
      }
      await skill('figma-use');
      const d=json(await call('use_figma',{fileKey,code:probe,
        description:'Read file type, title and page count without editing',skillNames:'resource:figma-use'}));
      if(d.editor!==(editorType==='design'?'figma':editorType)||!Number.isInteger(d.pages)||d.pages<0)
        throw Error('Unexpected editor or page count.');
      return {read:true,writeProbe:write===true,editorType,pages:d.pages,
        name:typeof d.title==='string'?d.title.slice(0,128):undefined};
    }
  };
}
