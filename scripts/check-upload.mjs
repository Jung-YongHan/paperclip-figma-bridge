// Offline check for a bridge installation. Run from its root directory.
// 설치 폴더에서 실행합니다. 파일을 수정하거나 CLI, MCP, Figma를 호출하지 않습니다.
// Only fixed labels and counts go to stdout. Never print JSON or exception text.
import {openSync, fstatSync, closeSync, readFileSync, constants} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';

function load(path){
  let fd;
  try{
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const st=fstatSync(fd);
    if(!st.isFile()||st.size>2*1024*1024)return {state:'unsupported'};
    const value=JSON.parse(readFileSync(fd,'utf8'));
    if(!record(value))return {state:'unsupported'};
    return {state:'ok',value};
  }catch(e){
    return {state:e?.code==='ENOENT'?'absent':'unreadable'};
  }finally{if(fd!==undefined)closeSync(fd)}
}

const record=x=>!!x && typeof x==='object' && !Array.isArray(x);
const defaults=['figma','figma-desktop','figma-mcp','figma-remote'];
const tools=['use_figma','upload_assets','get_metadata'];
const known=['fileKey','code','count','nodeIds','scaleMode','currentPageId','nodeId','editorType','description','skillNames'];
function checkSchema(file){
  if(file.state!=='ok')return file.state;
  const v=file.value;
  const schema=v.parameters??v.inputSchema??v.input_schema;
  if(!record(schema?.properties))return 'present/unknown_format';
  const fields=Object.keys(schema.properties);
  const req=Array.isArray(schema.required)?schema.required:[];
  const labels=known.filter(k=>fields.includes(k)).map(k=>k+(req.includes(k)?'*':''));
  const extra=req.filter(k=>!known.includes(k)).length;
  return 'present ['+labels.join(',')+'] extraRequired='+extra;
}

function run(){
  const local=load('local.config.json');
  if(local.state!=='ok')return console.log('STOP · local.config.json · '+local.state);
  const selected=local.value.figmaServerName;
  if(selected!=null && (typeof selected!=='string'||!/^[A-Za-z0-9_.-]{1,64}$/.test(selected)||selected==='.'||selected==='..'))
    return console.log('STOP · invalid server setting');
  const allowed=selected?[selected.toLowerCase()]:defaults;
  const root=join(homedir(),'.gemini');
  const global=load(join(root,'config','mcp_config.json'));
  const map=global.value?.mcpServers;
  const matches=record(map)?Object.keys(map).filter(k=>allowed.includes(k.toLowerCase())):[];
  console.log('Offline · global='+global.state+' · bridge='+(selected?'explicit':'defaults')+' · matches='+matches.length);
  console.log('Schema cache · * required · effective session settings may differ');
  if(!matches.length){
    console.log('No matching global entry. Check workspace or plugin configuration separately.');
    return;
  }
  let i=0;
  for(const key of matches){
    const s=map[key];
    console.log('Server #'+(++i));
    if(!record(s)){console.log('unsupported');continue}
    for(const name of tools){
      const hidden=s.disabled===true || (Array.isArray(s.enabledTools)&&s.enabledTools.length>0&&!s.enabledTools.includes(name))
        || (Array.isArray(s.disabledTools)&&s.disabledTools.includes(name));
      const mode=hidden?'filtered':s.tools?.[name]?.eager===true?'eager':'lazy/default';
      const path=join(root,'antigravity-cli','mcp',key,name+'.json');
      console.log(name+' · '+mode+' · cache='+checkSchema(load(path)));
    }
  }
}
try{run()}catch{console.log('STOP · offline diagnostic unavailable');process.exitCode=1}
