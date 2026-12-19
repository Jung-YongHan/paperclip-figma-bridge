import { dirname,join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { atomic,locked,readPrivate } from './storage.mjs';

export const ALIAS='^[a-z][a-z0-9_-]{0,47}$';
export const paths={design:'design',figjam:'board',slides:'slides'};
export function fileInfo(raw){
  if(typeof raw!=='string'||/[\x00-\x20\\]/.test(raw))throw Error('Invalid Figma URL.');
  const m=/^https:\/\/(?:www\.)?figma\.com\/(design|file|board|slides)\/([A-Za-z0-9]{6,128})(?:\/[^/?#]*)?\/?(?:[?#].*)?$/.exec(raw);
  if(!m)throw Error('Invalid Figma URL.');
  const editorType=m[1]==='board'?'figjam':m[1]==='slides'?'slides':'design';
  return {editorType,fileKey:m[2],fileUrl:'https://www.figma.com/'+paths[editorType]+'/'+m[2]+'/Bridge-Design'};
}
export function canonicalUrl(raw){
  const f=fileInfo(raw);
  if(f.editorType!=='design')throw Error('Only a Figma Design file is allowed.');
  return f.fileUrl;
}
export function checkName(alias) {
  if(typeof alias!=='string'||!new RegExp(ALIAS).test(alias)||['test','constructor','prototype'].includes(alias))
    throw Error('Use a distinct lowercase alias. The original test file is reserved.');
}
export function policy(root){
  const p=readPrivate(join(root,'local.policy.json'),{});
  const {targets=[],editors=['design'],approved=[],limit=64}=p;
  if(!p||Array.isArray(p)||typeof p!=='object'||!Number.isInteger(limit)||limit<1||limit>64||!Array.isArray(approved)||
    approved.some(a=>!a||typeof a.fileKey!=='string'||!/^[A-Za-z0-9]{6,128}$/.test(a.fileKey)||
      !Object.hasOwn(paths,a.editorType)||a.name!==undefined&&(typeof a.name!=='string'||a.name.length>128))||
    !Array.isArray(editors)||!editors.every(x=>Object.hasOwn(paths,x))||
    !Array.isArray(targets)||targets.some(t=>!t||typeof t.id!=='string'||!new RegExp(ALIAS).test(t.id)||
    typeof t.planKey!=='string'||!/^(team|organization)::\d+$/.test(t.planKey)||
    t.projectId!==undefined&&(typeof t.projectId!=='string'||!/^\d+$/.test(t.projectId)))||
    new Set(targets.map(t=>t.id)).size!==targets.length)throw Error('Invalid local file policy.');
  return {targets,editors,limit,approved,enabled:p.enabled===true,write:p.write===true,defaultTarget:p.defaultTarget};
}
const indexPath=root=>join(root,'local.files.json');
export function registry(root,config,path=indexPath(root)){
  const files=new Map(config.fileUrl===null?[]:[['test',{fileUrl:canonicalUrl(config.fileUrl),write:true,editorType:'design'}]]);
  try{
    const rows=readPrivate(path,[]);
    if(!Array.isArray(rows)||rows.length>64)throw Error();
    for(const {alias,fileUrl,write,name,registeredAt,editorType} of rows){
      checkName(alias);
      const f=fileInfo(fileUrl);
      if(files.has(alias)||typeof write!=='boolean'||fileUrl!==f.fileUrl||
          editorType!==undefined&&editorType!==f.editorType||name!==undefined&&(typeof name!=='string'||name.length>256)||
          registeredAt!==undefined&&!Number.isFinite(Date.parse(registeredAt))||
          [...files.values()].some(x=>fileInfo(x.fileUrl).fileKey===f.fileKey))throw Error();
      files.set(alias,{fileUrl,write,name,registeredAt,editorType:f.editorType});
    }
    return files;
  }catch{throw Error('Check local.files.json structure and private permissions (600).');}
}
export function resolveFile(root,config,alias='test'){
  const f=registry(root,config).get(alias);
  if(!f)throw Error('Unregistered file. Check files before requesting a job.');
  return f;
}
export function operations(f,writable){
  if(f.editorType!=='design')return ['peek'];
  return ['peek','review','handoff',...(writable?['draft','wire','revise','edit','flow','component','tokens','proto','place']:[])];
}
export function listFiles(root,config,drafts=false){
  return [...registry(root,config)].map(([alias,f])=>{
    const writable=drafts&&f.write&&f.editorType==='design';
    return {alias,default:alias==='test',writable,name:f.name??alias,editorType:f.editorType,
      status:'registered',registeredAt:f.registeredAt??null,operations:operations(f,writable)};
  });
}
export function saveRegistry(root,files){
  const dest=indexPath(root);
  const rows=[...files].filter(([a])=>a!=='test').map(([alias,f])=>({alias,...f}));
  atomic(dest+'.bak',readPrivate(dest,[]));
  atomic(dest,rows);
}
export function checkRoom(files,alias,key,store,limit,own){
  checkName(alias);
  const pending=store.all().filter(r=>r.requestId!==own&&['sent','created'].includes(r.phase)&&!files.has(r.alias));
  if(store.all().some(r=>r.alias===alias&&r.requestId!==own&&['sent','created'].includes(r.phase))||
    files.has(alias)||pending.some(r=>r.alias===alias||key&&r.fileKey===key)||
    key&&[...files.values()].some(f=>fileInfo(f.fileUrl).fileKey===key)||files.size-Number(files.has('test'))+pending.length>=limit)
    throw Error('Duplicate alias, file or full registry. Check prior requests.');
}
export function changeFile(root,config,action,alias,raw,write=false){
  return locked(root,store=>{
    if(action==='confirm'){
      // Offline operator decision only, after verifying ownership and the exact
      // outcome in Figma. This cannot clear a fence or send another create.
      const r=store.get(alias),f=fileInfo(raw);
      if(!r||r.phase!=='sent'||f.editorType!==r.editorType)throw Error('No matching uncertain request.');
      checkRoom(registry(root,config),r.alias,f.fileKey,store,policy(root).limit,r.requestId);
      return store.put({...r,...f,phase:'created',operatorVerified:true});
    }
    if(action==='restore'){
      const path=indexPath(root)+'.bak';
      if(!readPrivate(path))throw Error('Missing registry backup.');
      registry(root,config,path);
      return atomic(indexPath(root),readPrivate(path));
    }
    checkName(alias);
    const files=registry(root,config),f=files.get(alias);
    if(action==='add'){
      const fileUrl=canonicalUrl(raw);
      checkRoom(files,alias,fileInfo(fileUrl).fileKey,store,policy(root).limit);
      files.set(alias,{fileUrl,write:write===true,registeredAt:new Date().toISOString()});
    }else if(action==='remove'&&f)files.delete(alias);
    else if(action==='rename'&&f){
      checkName(raw);
      if(files.has(raw)||store.all().some(r=>r.alias===raw&&['created','sent'].includes(r.phase)))throw Error('Duplicate alias.');
      files.delete(alias);files.set(raw,f);
    }else if(f&&['read','write'].includes(action)&&f.editorType==='design')f.write=action==='write';
    else throw Error('Unknown entry or action.');
    saveRegistry(root,files);
  });
}
if(fileURLToPath(import.meta.url)===process.argv[1]){
  try{
    const root=dirname(fileURLToPath(import.meta.url)),config=readPrivate(join(root,'local.config.json'));
    const [cmd='list',alias,...opts]=process.argv.slice(2);
    if(cmd==='add'&&alias&&(!opts.length||opts.length===1&&opts[0]==='--write')){
      const rl=createInterface({input:process.stdin,output:process.stdout});
      let raw;
      try{raw=(await rl.question('Figma DESIGN file URL: ')).trim();}finally{rl.close();}
      changeFile(root,config,'add',alias,raw,opts.includes('--write'));
    }else if(['read','write','remove'].includes(cmd)&&alias&&!opts.length||cmd==='rename'&&opts.length===1||cmd==='restore'&&!alias)
      changeFile(root,config,cmd,alias,opts[0]);
    else if(cmd==='confirm'&&alias&&!opts.length){
      const rl=createInterface({input:process.stdin,output:process.stdout});
      try{changeFile(root,config,cmd,alias,(await rl.question('Verified original file URL: ')).trim());}finally{rl.close();}
    }else if(cmd==='check'&&alias){
      const {remote}=await import('./remote.mjs');
      const f=resolveFile(root,config,alias);
      console.log(await remote().inspect(fileInfo(f.fileUrl),f.write));
    }else if(cmd==='plans')console.table(await (await import('./remote.mjs')).remote().plans());
    else if(cmd==='requests')console.table(locked(root,s=>s.all().map(({alias,requestId,phase,fileKey})=>({alias,requestId,phase,fileKey}))));
    else if(cmd!=='list'||alias)throw Error('Use list, plans, requests, confirm, check, add, remove, rename, read, write or restore.');
    console.table(listFiles(root,config,true));
  }catch(e){console.error(e.code?'Local file operation failed.':e.message);process.exitCode=1;}
}
