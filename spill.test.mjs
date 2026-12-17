import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, statSync} from 'node:fs';
import {traceReader} from './spill.mjs';
import {parseViews,redact} from './execution.mjs';

const config={fileUrl:'https://www.figma.com/design/ExampleKey/Bridge-Design'};
const nodeId='10:1';
function fixture(t){
  const home=mkdtempSync(join(realpathSync.native(tmpdir()),'private test-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  function make(id=randomUUID()){
    const cwd=mkdtempSync(join(home,'job-'));
    const dir=join(home,'.gemini','antigravity-cli','brain',id,'.system_generated','steps','4');
    mkdirSync(dir,{recursive:true,mode:0o700});
    const path=join(dir,'output.txt');
    writeFileSync(path,'<frame id="10:1"><text id="10:2"/></frame>',{mode:0o600});
    const startedAt=Math.floor(statSync(path).birthtimeMs);
    const opts={cwd,config,args:{nodeId},home,operation:'peek',startedAt};
    const file=pathToFileURL(path).href;
    const begin={event:'init',conversation_id:id,init:{cwd}};
    const end={event:'result',result:{conversation_id:id,status:'SUCCESS',response:'{}'}};
    const parameters={ServerName:'Figma',ToolName:'get_metadata',Arguments:JSON.stringify({fileKey:'ExampleKey',nodeId:'10-1'})};
    function step(change={},overrides={}){
      const name=change.name||'call_mcp_tool';
      const tool_info={name,parameters,output:'Full output saved at '+file+'.\nPreview... ',...change};
      return {event:'step_update',step_update:{conversation_id:id,step_index:4,state:'DONE',step_type:'tool',tool_name:name,tool_info,...overrides}};
    }
    function run(events=[begin,step(),end],options={}){
      const trace=traceReader({...opts,...options});
      const text=events.map(x=>JSON.stringify(x)).join('\n');
      for(let i=0;i<text.length;i+=23)trace.write(text.slice(i,i+23));
      return trace.finish();
    }
    return {opts,begin,end,id,run,step,file,parameters};
  }
  return make;
}
test('lazy and eager Figma tool names, JSON parameters and encoded paths work across split CLI chunks',t=>{
  const {run,step,begin,end,parameters}=fixture(t)();
  for(const params of [{},{name:'mcp__figma__get_metadata',parameters:JSON.parse(parameters.Arguments)},
    {parameters:JSON.stringify({...parameters,Arguments:JSON.parse(parameters.Arguments)})}]){
    const {snapshots,stats}=run([begin,step(params),end]).collect();
    assert.equal(snapshots[0].nodeCount,2);
    assert.deepEqual(stats,{matched:1,files:1,metadata:1,images:0,viewed:0,rejected:0});
  }
  const custom={parameters:{...parameters,ServerName:'design'}};
  assert.equal(run([begin,step(custom),end]).collect().stats.files,0);
  assert.equal(run([begin,step(custom),end],{config:{...config,figmaServerName:'design'}}).collect().stats.files,1);
});
test('concurrent invocations cannot reuse another step, workspace, output or conversation',t=>{
  const make=fixture(t), a=make(), b=make();
  const {run,begin,step,end}=a;
  for(const validStep of [step({output:b.file}),step({},{step_index:3})]){
    const result=run([begin,validStep,end]);
    assert.equal(result.collect().stats.files,0);
  }
  for(const events of [
    [b.begin,b.step(),b.end],[begin,b.step(),end],[begin,step(),b.end],
    [begin,step(),step(),end],[begin,step(),end,end],
    [begin,step(),{...end,result:{...end.result,status:'ERROR'}}],[begin,step()],[step(),end],
    [begin,step(),{event:'init',conversation_id:b.id,init:{cwd:a.opts.cwd}},end],
    [begin,step(),{event:'step_update',step_update:{conversation_id:b.id}},end],
    [{...begin,init:{cwd:b.opts.cwd}},step(),end]
  ]){
    const result=run(events);
    assert.equal(result.collect().stats.files,0);
    assert.notEqual(JSON.parse(result.out).status,'SUCCESS');
  }
  assert.equal(run().collect().stats.files,1);
  assert.equal(b.run().collect().stats.files,1);
});
test('untrusted paths, legacy final text, URLs, wrong node, errors and unapproved tools never authorize a file',t=>{
  const {file,begin,end,step,run,parameters}=fixture(t)();
  const alt=p=>step({parameters:{...parameters,...p}});
  for(const event of [step({name:'run_command'}),alt({ServerName:'other'}),alt({ToolName:'use_figma'}),
    alt({ToolName:'get_screenshot'}),alt({Arguments:{fileKey:'ExampleKey',nodeId:'10:5'}}),
    step({error:{message:'denied'}}),step({},{state:'ACTIVE'}),step({},{tool_name:'other'}),
    step({output:'https://example.invalid/'+file}),step({output:file+'.bak'}),
    step({output:file.replace('steps/4/','steps/4/../4/')}),step({output:file.replace('output.txt','notes.txt')}),
    step({},{step_type:'agent_response',text_delta:'Full output saved at '+file})])
    assert.equal(run([begin,event,end]).collect().stats.files,0);
  const finalOnly={status:'SUCCESS',response:'Full output saved at '+file};
  const result=run([finalOnly]);
  assert.equal(result.collect().stats.files,0);
  assert.equal(JSON.parse(result.out).response,finalOnly.response);
  assert.doesNotMatch(redact(finalOnly.response,config),/\.gemini|file:|output.txt/);
});
test('native viewer needs a positive image event on a staged path and a matching observation',t=>{
  const {begin,end,step,run}=fixture(t)();
  const viewFiles=[{nodeId,filename:'10-1.png'}];
  function view(Path,output){
    const event=step({name:'read_file',parameters:{Path},output});
    const r=run([begin,event,end],{viewFiles});
    const out=JSON.stringify({status:'SUCCESS',response:{views:[{nodeId,evidence:'Button at the top right.'},{nodeId:'8:5',evidence:'extra'}]}});
    return parseViews(out,config,r.seen).views;
  }
  assert.equal(view('./10-1.png','image').length,1);
  for(const path of ['./10-2.png','../10-1.png','/tmp/10-1.png'])assert.deepEqual(view(path,'image'),[]);
  for(const value of ['','permission denied','Unsupported binary content','Could not load image','PNG 390×844',
    'https://example.invalid/img','   ','image unavailable','File not found','Access denied'])
    assert.deepEqual(view('10-1.png',value),[]);
});
