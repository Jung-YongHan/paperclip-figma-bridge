// Opt-in configuration for the existing Figma entry. No CLI, MCP or network calls.
// 설정 확인은 읽기 전용입니다. --apply는 승인된 세 도구의 eager만 설정합니다.
import {constants,openSync,closeSync,fstatSync,realpathSync,readFileSync,writeFileSync,renameSync,unlinkSync,fsyncSync,lstatSync,existsSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';

const names=['use_figma','upload_assets','get_metadata'];
const obj=x=>x!==null && typeof x==='object' && !Array.isArray(x);
const demand=(v,c)=>{if(!v)throw Error(c)};
const hash=s=>createHash('sha256').update(s).digest('hex');

// Locate tokens without rewriting unrelated values, escaping, indentation or numbers.
function positions(raw){
  const tokens=[...raw.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\],:]|[^\s{}\[\],:"]+/g)];
  let i=0;
  function item(depth){
    demand(depth<128,'depth');
    const t=tokens[i++],result={at:t.index,keys:new Map()};
    if(t[0]!=='{'&&t[0]!=='[')return result;
    const isMap=t[0]==='{',close=isMap?'}':']';
    while(tokens[i][0]!==close){
      if(isMap){
        const key=JSON.parse(tokens[i++][0]);
        demand(!result.keys.has(key),'duplicate_key');
        i++; // colon. JSON syntax was checked first
        result.keys.set(key,item(depth+1));
      }else item(depth+1);
      if(tokens[i][0]===',')i++;
    }
    result.end=tokens[i++].index;
    return result;
  }
  const root=item(0);demand(i===tokens.length,'invalid_json');return root;
}

function config(raw,selection){
  const data=JSON.parse(raw);
  demand(obj(data?.mcpServers),'no_servers');
  const allowed=selection==null?['figma','figma-desktop','figma-mcp','figma-remote']:[selection.toLowerCase()];
  const keys=Object.keys(data.mcpServers).filter(k=>allowed.includes(k.toLowerCase()));
  demand(keys.length===1,'ambiguous_or_missing_server');
  const key=keys[0],s=data.mcpServers[key];
  demand(obj(s)&&!s.disabled,'disabled');
  demand([s.enabledTools,s.disabledTools].every(a=>a===undefined||Array.isArray(a)),'filters');
  demand(s.tools===undefined||obj(s.tools),'tool_settings');
  for(const name of names){
    demand(!s.disabledTools?.includes(name)&&(!s.enabledTools?.length||s.enabledTools.includes(name)),'filtered');
    const opts=s.tools?.[name];
    demand(opts===undefined||(obj(opts)&&(opts.eager===undefined||typeof opts.eager==='boolean')),'tool_settings');
  }
  return {key,s};
}

export function plan(raw,selection){
  const {key,s}=config(raw,selection),node=positions(raw).keys.get('mcpServers').keys.get(key);
  const edits=[];
  function insert(parent,extra){
    const text=JSON.stringify(extra).slice(1,-1);
    if(text)edits.push({at:parent.end,old:'',put:(parent.keys.size?',':'')+text});
  }
  const tools=node.keys.get('tools'),additional={};
  for(const name of names){
    const entry=tools?.keys.get(name);
    if(!entry)additional[name]={eager:true};
    else if(!entry.keys.has('eager'))insert(entry,{eager:true});
    else if(!s.tools[name].eager)edits.push({at:entry.keys.get('eager').at,old:'false',put:'true'});
  }
  if(tools)insert(tools,additional);
  else insert(node,{tools:additional});
  let updated=raw;
  for(const e of edits.sort((a,b)=>b.at-a.at)){
    updated=updated.slice(0,e.at)+e.put+updated.slice(e.at+e.old.length);
  }
  const after=config(updated,selection).s;
  demand(names.every(k=>after.tools?.[k]?.eager===true),'verify');
  // No account values, authorization headers or server settings in rollback data.
  return {updated,undo:{before:hash(raw),after:hash(updated),edits:edits.reverse()}};
}
export function restore(raw,selection,undo){
  demand(undo.after===hash(raw)&&Array.isArray(undo.edits)&&undo.edits.length<=4,'changed');
  let original=raw;
  for(const {at,old,put} of undo.edits){
    demand((old===''||old==='false')&&Number.isSafeInteger(at)&&at>=0&&typeof put==='string'&&original.startsWith(put,at),'journal');
    original=original.slice(0,at)+old+original.slice(at+put.length);
  }
  demand(undo.before===hash(original)&&plan(original,selection).updated===raw,'journal');
  return original;
}
function read(path){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const st=fstatSync(fd);
    demand(st.isFile()&&st.uid===process.getuid()&&st.nlink===1&&st.size<=2097152,'unsafe_file');
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(readFileSync(fd));
  }finally{closeSync(fd)}
}
function create(path,text){
  const fd=openSync(path,'wx',0o600);
  try{writeFileSync(fd,text);fsyncSync(fd)}
  catch(e){try{unlinkSync(path)}catch{}throw e}
  finally{closeSync(fd)}
}
function main(argv){
  const mode=argv[0]??'--check';
  demand(argv.length<=1&&['--check','--apply','--restore'].includes(mode),'mode');
  const selection=JSON.parse(read('local.config.json')).figmaServerName;
  const dir=join(homedir(),'.gemini','config');
  const st=lstatSync(dir);
  demand(st.isDirectory()&&st.uid===process.getuid()&&!(st.mode&0o022),'unsafe_dir');
  const path=join(dir,'mcp_config.json'),record=join(dir,'.figma-bridge-eager-undo.json');
  const raw=read(path);
  const show=text=>{
    const {s}=config(text,selection);
    for(const name of names)console.log(name+' · '+(s.tools?.[name]?.eager?'eager':'lazy/default'));
  };
  let next;
  if(mode==='--restore'){
    const undo=JSON.parse(read(record));
    if(hash(raw)===undo.before){
      demand(plan(raw,selection).undo.after===undo.after,'journal');
      unlinkSync(record);show(raw);return;
    }
    next=restore(raw,selection,undo);
  }else{
    const {updated,undo}=plan(raw,selection);
    if(mode==='--check'||updated===raw){show(raw);return}
    demand(!existsSync(record),'pending_undo');
    create(record,JSON.stringify(undo));next=updated;
  }
  const tmp=join(dir,'.figma-tools-'+randomUUID());
  let created=false;
  try{
    create(tmp,next);created=true;
    demand(read(path)===raw,'changed');
    renameSync(tmp,path);created=false;
    demand(read(path)===next,'verify');
    if(mode==='--restore')unlinkSync(record);
    show(next);
  }finally{if(created)unlinkSync(tmp)}
}
if(process.argv[1] && realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  try{main(process.argv.slice(2))}
  catch(e){
    const safe=['unsafe_dir','unsafe_file','ambiguous_or_missing_server','disabled','filtered','duplicate_key','pending_undo','changed','journal','mode','verify','tool_settings','filters','no_servers','depth'];
    console.error('STOP · '+(safe.includes(e.message)?e.message:'check configuration and file access'));process.exitCode=1;
  }
}
