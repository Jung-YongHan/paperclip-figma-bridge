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
    return {opts,begin,end,id,run,step,file,parameters,dir,path};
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

const limited={ok:false,reasons:['size_limit'],report:{metadata:'summary',pixels:'sections',outcome:'completed'}};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAAF0lEQVR42mOsmLWHgYGBgYGBiQEGECwAMrwB1AmqNTEAAAAASUVORK5CYII=','base64');
test('a missing pointer can recover only the exact completed tool step when coverage was limited',t=>{
  const {run,begin,end,step,dir}=fixture(t)();
  for(const output of [undefined,null,'','A large response was truncated.', '<frame id="10:1">']){
    const events=run([begin,step({output}),end]);
    assert.equal(events.collect().stats.files,0);
    for(const skipped of [{...limited,ok:true},{...limited,reasons:['size_limit','permission']},
      {...limited,report:{outcome:'failed'}},{...limited,report:{metadata:'complete'}}])
      assert.equal(events.collect(skipped).stats.files,0);
    const {snapshots,details,stats}=events.collect(limited);
    assert.equal(stats.files,1);
    assert.equal(snapshots[0].nodeCount,2);
    assert.deepEqual(details,[{nodeId,tool:'get_metadata',source:'step_text',reason:'decoded'}]);
  }
  for (const output of ['file:///tmp/other.txt', 'https://example.invalid/asset', '/tmp/other.txt',
    'Permission denied', 'Resource offloaded to an unknown location']) {
    assert.equal(run([begin,step({output}),end]).collect(limited).stats.files,0);
  }
  const missing=run([begin,step({output:''},{step_index:5}),end]).collect(limited);
  assert.equal(missing.details[0].reason,'missing');
  assert.equal(JSON.stringify(missing.details).includes(dir),false);
  const direct=run([begin,step({output:'<frame id="10:1"><text id="11:1" /></frame>'}),end]).collect(limited);
  assert.equal(direct.stats.files,0);
  assert.equal(direct.details[0].source,'inline');
  assert.match(direct.snapshots[0].summary,/11:1/);
});
test('a bracketed PNG notice, empty tool response or media ordinal remains bound to its exact directory',t=>{
  const {run,step,begin,end,parameters,dir,file}=fixture(t)();
  const path=join(dir,'media_0.png');
  writeFileSync(path,png,{mode:0o600});
  const url=pathToFileURL(path).href;
  const shot=output=>run([begin,step({parameters:{...parameters,ToolName:'get_screenshot'},output}),end],{operation:'review'}).collect(limited);
  for(const output of ['[Resource offloaded to '+url+']','PNG [Resource offloaded to '+url+']','',undefined]){
    const result=shot(output);
    assert.equal(result.stats.images,1);
    assert.deepEqual(result.snapshots[0].png,png);
    assert.equal(result.details[0].source,output?'media':'step_png');
  }
  assert.equal(shot('[Resource offloaded to '+url.replace('media_0','media_1')+']').details[0].reason,'missing');
  assert.equal(shot('https://example.invalid/asset').details[0].reason,'url_only');
  assert.equal(shot('[Resource offloaded to '+url.replace('.png','.jpg')+']').details[0].reason,'unsupported_media');
  for(const candidate of [url+'.bak',url.replace('steps/4','steps/3'),url.replace('media_0','../4/media_0'),
    url.replace('media_0','notes'),url.replace('media_0','media_32'),url+'] [Resource offloaded to '+file]){
    const result=shot('[Resource offloaded to '+candidate+']');
    assert.equal(result.stats.files,0);
    assert.equal(result.stats.rejected,1);
  }
  const wrong=run([begin,step({output:'[Resource offloaded to '+url+']'}),end]).collect(limited);
  assert.equal(wrong.stats.files,0);
});
test('safe diagnostics distinguish stale files, invalid content, and successful binary image viewing', t=>{
  const {run,step,begin,end,path,opts}=fixture(t)();
  const stale=run(undefined,{startedAt:opts.startedAt+60_000}).collect();
  assert.equal(stale.stats.files,0);
  assert.equal(stale.details[0].reason,'stale');
  writeFileSync(path,'secret unparseable content');
  const invalid=run().collect();
  assert.equal(invalid.stats.files,1);
  assert.equal(invalid.details[0].reason,'invalid_payload');
  assert.doesNotMatch(JSON.stringify(invalid),/secret|output\.txt|\.gemini|file:|brain/);
  for(const [output,ok] of [['Showing binary file of type image/png',true],['Showing binary file of type image/jpeg',false],
    ['Showing binary file of type image/png but cannot display',false],['[Resource offloaded to file:///tmp/out.png]',false]]){
    const read=step({name:'read_file',parameters:{Path:'10-1.png'},output});
    const {seen}=run([begin,read,end],{viewFiles:[{nodeId,filename:'10-1.png'}]});
    assert.equal(seen.has(nodeId),ok);
  }
});

function shotFixture(t){
  const f=fixture(t)();
  const {run,step,begin,end,parameters,dir}=f;
  const path=join(dir,'media_0.png'), url=pathToFileURL(path).href;
  const shot=(output,result=limited)=>run([begin,step({parameters:{...parameters,ToolName:'get_screenshot'},output}),end],
    {operation:'review'}).collect(result);
  return {...f,media:path,url,shot};
}

test('image receipt is bound to a tool step irrespective of notice wording, punctuation or repeated references',t=>{
  const {media,url,shot}=shotFixture(t);
  writeFileSync(media,png,{mode:0o600});
  for(const marker of [
    url,media,'Image: '+url+', 3x3','[preview]('+url+')','<'+url+'>',
    'https://example.invalid/preview\n[Resource offloaded to '+url+']',
    'Screenshot stored at '+url+'.\n'+url, '저장 위치 '+url,
    JSON.stringify({image:url,copy:media}), JSON.stringify({src:url}).replaceAll('/','\\/'),
    'Created At: today\nCompleted At: today\n\n'+JSON.stringify([{type:'text',text:'Image: '+url}])
  ]){
    const r=shot(marker);
    assert.deepEqual(r.details,[{nodeId,tool:'get_screenshot',source:'media',reason:'decoded'}]);
    assert.deepEqual(r.snapshots[0].png,png);
    assert.equal(r.stats.files,1);
  }
});
test('bad or conflicting screenshot references cannot select a nearby valid PNG or text file',t=>{
  const {media,url,id,shot,path,file}=shotFixture(t);
  writeFileSync(media,png,{mode:0o600});
  writeFileSync(path,png);
  for(const [notice,reason] of [
    ['Access denied\n[Resource offloaded to '+url+']','denied'],
    [url+'\nPermission denied','denied'],[url+' '+url.replace(id,randomUUID()),'foreign_session'],
    [url+' '+url.replace('steps/4','steps/40'),'foreign_step'],['file:///tmp/elsewhere.png '+url,'mixed_markers'],
    [url+' '+file,'mixed_markers'],[url+' '+url.replace('media_0','media_1'),'ambiguous_media'],
    [url+'.tmp','unsafe_marker'],[url+'%2fother','unsafe_marker'],[url+'?next=secret','unsafe_marker'],
    [url.replace('media_0','sub/../media_0'),'unsafe_marker'],[url.replace('media_0','anything'),'unsupported_name'],
    [url.replace('media_0','media_32'),'unsupported_name'],[url.replace('/.gemini','/alternate'),'outside_step'],
    ['https://example.invalid/?png='+url,'untrusted_path'],['https://example.invalid/'+url,'untrusted_path'],
    ['https://example.invalid/asset','url_only'],[url+' '.repeat(65536)+'file:///somewhere','limit'],
    [url.replace('media_0','media_1'),'missing']
  ]){
    const r=shot(notice);
    assert.equal(r.stats.files,0);
    assert.equal(r.stats.rejected,1);
    assert.equal(r.details[0].reason,reason);
    assert.doesNotMatch(JSON.stringify(r.details),/\.png|file:|secret|\/brain\//);
  }
});
test('only an absent implicit media file permits a same-step single PNG envelope',t=>{
  const {media,path,shot}=shotFixture(t);
  const image={type:'image',nodeId,mimeType:'image/png',data:png.toString('base64')};
  writeFileSync(path,JSON.stringify({content:[image]}));
  const r=shot(undefined);
  assert.deepEqual(r.details,[{nodeId,tool:'get_screenshot',source:'step_result',reason:'decoded'}]);
  assert.deepEqual(r.snapshots[0].png,png);
  for(const reason of ['permission','missing_tool','image_url_only','incomplete'])
    assert.equal(shot('',{...limited,reasons:[reason]}).stats.files,0);
  writeFileSync(media,'broken',{mode:0o600});
  const bad=shot('Truncated');
  assert.equal(bad.stats.files,1);
  assert.equal(bad.stats.images,0);
  assert.equal(bad.details[0].reason,'invalid_payload');
  const inline=shot(JSON.stringify(image));
  assert.equal(inline.details[0].source,'inline');
  assert.equal(inline.stats.files,0);
});

test('bounded nested receipts and bare names require the correct image call without conflicting hints',t=>{
  const {media,url,shot}=shotFixture(t);
  writeFileSync(media,png,{mode:0o600});
  for(const receipt of [JSON.stringify(JSON.stringify({output:'Image:\n'+url+'\n'})),
    JSON.stringify({text:'[Resource offloaded to '+url+']\n'}), '[image: media_0.png]']){
    assert.equal(shot(receipt).stats.images,1);
  }
  assert.equal(shot('[image: media_0.png]',{ok:true}).stats.files,0);
  for(const receipt of [url+' [image: media_1.png]', 'Unauthorized '+url, 'Permission not granted\n'+url,
    JSON.stringify({isError:true,output:url}), 'https://example.invalid/preview [image: media_0.png]',
    JSON.stringify(Array.from({length:130},()=>url))]){
    assert.equal(shot(receipt).stats.files,0);
  }
});

test('pixel receipt and concrete observation require an exact, completed native read, even on an opaque stream',t=>{
  const {begin,step,end,run,opts}=fixture(t)();
  const entry={nodeId,filename:'10-1.png',path:join(opts.cwd,'10-1.png'),code:'037815'};
  const files=[entry], evidence='The blue bar is below the gray title.';
  const cmd=(output,params={Path:entry.path},change={},s={})=>step({name:'read_file',parameters:params,output,...change},s);
  const check=(event,code=entry.code,text=evidence,more=[],views)=>{
    const response={views:views||[{nodeId,code,evidence:text}]};
    const e={...end,result:{...end.result,response}};
    const r=run([begin,...(event?[event]:[]),...more,e],{viewFiles:files});
    return parseViews(r.out,config,r.seen,files,r.viewTrace);
  };
  for(const output of ['1 lines, 34732 bytes','',undefined,'Showing binary file of type image/png.',{type:'image',mimeType:'image/png'}]){
    const r=check(cmd(output));
    assert.equal(r.ok,true);
    assert.equal(r.diagnostics[nodeId],'viewed');
    assert.deepEqual(r.views,[{nodeId,evidence}]);
    assert.doesNotMatch(JSON.stringify(r),/037815|private test|\.png/);
  }
  for(const params of [{path:entry.filename},{Path:'./10-1.png'},{AbsolutePath:entry.path},
    {Path:pathToFileURL(entry.path).href},JSON.stringify({Path:entry.path})])
    assert.equal(check(cmd('',params)).ok,true);
  for(const [r,why] of [
    [check(null),'no_call'],
    [check(cmd('image'),null),'proof_missing'],
    [check(cmd('image'),'123456'),'proof_mismatch'],
    [check(cmd('image'),entry.code,'037815'),'no_observation'],
    [check(cmd('image'),entry.code,'Unable to see anything.'),'no_observation'],
    [check(cmd('image'),entry.code,'image only',[],[{nodeId,code:entry.code,evidence},{nodeId,code:'999999',evidence}]),'bad_response'],
    [check(cmd('image',{Path:'./10-2.png'})),'path_mismatch'],
    [check(cmd('image',{Path:'../10-1.png'})),'path_mismatch'],
    [check(cmd('image',{Path:entry.path,path:entry.path})),'invalid_path'],
    [check(cmd('image',{Path:entry.path,StartLine:1})),'unsafe_view'],
    [check(cmd('image',undefined,{isError:true})),'tool_error'],
    [check(cmd('permission denied')),'denied'],
    [check(cmd('image',undefined,{error:{message:'access denied'}},{state:'ERROR'}),entry.code,evidence,
      [cmd('image',undefined,{},{step_index:7})]),'denied'],
    [check(cmd('cannot open image')),'tool_error'],
    [check(cmd('image',undefined,{name:'run_command'})),'other_tool'],
    [check(cmd('image',undefined,{}, {conversation_id:randomUUID()})),'invalid_trace']
  ]){
    assert.equal(r.ok,false);
    assert.equal(r.diagnostics[nodeId],why);
  }
});
