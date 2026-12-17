import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {runAgy} from './server.mjs';
import {canonicalUrl} from './files.mjs';
import {validate,toolList} from './actions.mjs';
import {program,parseReport} from './execution.mjs';
const fileUrl='https://www.figma.com/design/Example1234/Bridge-Design';
const config={fileUrl,token:'e'.repeat(64),model:'gemini-test',agyPath:'fake-agy'};
const link=fileUrl+'?node-id=4-2&t=random';
const good={outcome:'completed',tools:['use_figma'],evidence:'시안 작성',figmaUrl:link};
const wrap=r=>JSON.stringify({status:'SUCCESS',response:JSON.stringify(r)});
const response=(overrides,op='draft',args={})=>parseReport(wrap({...good,...overrides}),config,op,args);
const fn=Object.getPrototypeOf(async function(){}).constructor;

test('every tool has a strict input object and local alias guard',()=>{
  assert.equal(toolList(true).length,18);
  for(const t of toolList(true)){
    assert.equal(t.inputSchema.additionalProperties,false);
    assert.throws(()=>validate(t.name,{script:'x'},true));
  }
  assert.throws(()=>validate('constructor',{},true));
  assert.throws(()=>validate('who',null,true));
  for(const url of ['http://figma.com/design/Example1234','https://figma.com@fake.example/design/Example1234','https://figma.com.evil/design/Example1234','https://figma.com/board/Example1234','https://www.figma.com/design/abcde','https://figma.com:4000/design/Example1234'])assert.throws(()=>canonicalUrl(url));
  assert.equal(canonicalUrl('https://figma.com/file/Example1234/테스트?t=private'),fileUrl);
});
test('invalid graphs, duplicated variants, conflicted tokens and accidental fill replacement are rejected',()=>{
  for(const [name,a] of [
    ['flow',{title:'A',steps:[{id:'a',label:'Alpha'}],edges:[{from:'a',to:'b'}]}],
    ['flow',{title:'A',steps:[{id:'a',label:'Alpha'},{id:'a',label:'Beta'}]}],
    ['proto',{links:Array(2).fill({from:'2:1',to:'2:2',trigger:'click',transition:'smart'})}],
    ['proto',{links:[{from:'2:1',to:'2:2',trigger:'touch',transition:'smart'}]}],
    ['component',{title:'Button',variants:[{nodeId:'1:2',value:'D'},{nodeId:'1:3',value:'D'}]}],
    ['tokens',{collection:'Sys',colors:[{name:'x',value:'#FFFFFF'}],spacing:[{name:'x',value:8}]}],
    ['tokens',{collection:'Sys'}],['tokens',{collection:'Sys',colors:[{name:'x',value:'#fff'}]}],
    ['place',{asset:'welcome',nodeId:'1:2'}],['place',{asset:'../escape'}],['place',{asset:'welcome',replaceFill:true}],
    ['revise',{title:'New',nodeId:'1:2',brief:'https://evil.example'}],
    ['review',{nodeId:'1:2',compareId:'1:2'}],['handoff',{file:'a.b',nodeId:'1:2'}],
    ['edit',{nodeId:'1:2',before:'A',after:'A'}]
  ])assert.throws(()=>validate(name,a,true),name);
});
test('text replacement checks current value before and after asynchronous font loading',async()=>{
  const a={nodeId:'4:2',before:'Start',after:'비교하기'};
  const edit=new fn('figma',program('edit',a));
  const n={id:'4:2',type:'TEXT',characters:'Start',fontName:{family:'Inter'},name:'Action',getStyledTextSegments:()=>[{}]};
  const f={getNodeByIdAsync:async()=>n,loadFontAsync:async()=>{}};
  assert.deepEqual(await edit(f),{nodeId:'4:2',matched:true});
  await assert.rejects(edit(f),/current/);
  n.characters='Start';n.locked=true;await assert.rejects(edit(f),/Protected/);
  n.locked=false;f.loadFontAsync=async()=>{n.characters='intervening edit';};
  await assert.rejects(edit(f),/changed/);assert.equal(n.characters,'intervening edit');
});
test('revision duplicates exactly one top-level frame away from originals',async()=>{
  const page={id:'1:1',children:[]};
  const old={id:'2:1',x:5,y:30,width:390,type:'FRAME',parent:page,visible:true,name:'V1',
    clone(){const copy={...this,id:'2:3'};page.children.push(copy);return copy;}};
  page.children.push(old,{x:500,width:500});
  const create=new fn('figma',program('revise',{nodeId:'2:1',title:'V2'}));
  const f={currentPage:page,getNodeByIdAsync:async()=>old};
  assert.deepEqual(await create(f),{nodeId:'2:3',original:'2:1'});
  assert.equal(old.name,'V1');assert.equal(page.children[2].x,1120);
  await assert.rejects(create(f),/Duplicate/);
});
test('write completion needs exact tool, correct file, node and a consistent result',()=>{
  assert.equal(response({}).report.figmaUrl,fileUrl+'?node-id=4-2');
  for(const changes of [{figmaUrl:null},{figmaUrl:fileUrl},{figmaUrl:link.replace('Example1234','OtherKey')},
    {evidence:''},{tools:['not_use_figma']},{outcome:'blocked'},{tools:['get_screenshot']}]){
    const r=response(changes);assert.equal(r.ok,false);assert.equal(r.outcomeUnknown,true);
  }
  assert.equal(response({},'edit',{nodeId:'4:3'}).ok,false);
  assert.equal(response({},'revise',{nodeId:'4:2'}).ok,false);
  assert.equal(response({},'proto',{links:[{from:'4:2'}]}).ok,true);
  assert.equal(response({figmaUrl:fileUrl},'tokens').ok,true);
  assert.equal(response({tools:['upload_assets']},'place').ok,false);
  assert.equal(response({tools:['upload_assets','get_screenshot']},'place').ok,true);
  for(const output of ['malformed',JSON.stringify({status:'ERROR',response:good})])
    assert.equal(parseReport(output,config,'edit').outcomeUnknown,true);
});
test('review and handoff require rendered evidence, redact links, token and email',()=>{
  const a={nodeId:'4:2'};
  for(const op of ['review','handoff']){
    assert.equal(response({tools:['get_design_context']},op,a).ok,false);
    const r=response({pixels:'full',metadata:'complete',tools:['get_design_context','mcp__figma__get_screenshot'],
      evidence:'확인 '+config.token+' person@example.com https://x.com/a?t=token123 Bearer abc123'},op,a);
    assert.equal(r.ok,true);assert.doesNotMatch(r.report.evidence,/eeeeee|@|token123|abc123/);
    assert.equal(r.verification,'agent-reported; verify in Figma');
  }
  const who=response({tools:['whoami'],figmaUrl:null},'who');assert.equal(who.ok,true);
});
test('real child process handles successful JSON, zero-exit permission refusals and interrupted writes',async()=>{
  const run=(code,ctrl)=>runAgy('test',config,'draft',ctrl?.signal,{cwd:tmpdir(),launch:(exe,argv,opts)=>{
    assert.equal(exe,'fake-agy');assert.ok(argv.includes('--sandbox'));assert.equal(opts.shell,false);
    assert.ok(!Object.hasOwn(opts.env,'FIGMA_READ_TOKEN'));
    return spawn(process.execPath,['-e',code],opts);
  }});
  const body='process.stdout.write('+JSON.stringify(wrap(good))+')';
  assert.equal((await run(body)).ok,true);
  const denied=await run("console.error('permission denied');"+body);
  assert.equal(denied.ok,false);assert.equal(denied.outcomeUnknown,true);
  const auth=await run("console.error('Authentication required. Please visit the URL to log in: SECRET')");
  assert.ok(!auth.ok);assert.doesNotMatch(auth.message,/SECRET/);
  const c=new AbortController();const pending=run('setTimeout(()=>{},20000)',c);c.abort();
  assert.equal((await pending).outcomeUnknown,true);
});
test('a targeted metadata request needs a link for the exact node', () => {
  const a = {nodeId:'4:2'};
  const fields = {tools:['get_metadata'],metadata:'complete'};
  assert.equal(response({tools:['get_metadata']},'peek',a).ok,false);
  assert.equal(response(fields,'peek',a).ok,true);
  assert.equal(response({...fields,figmaUrl:null},'peek',a).ok,false);
  assert.equal(response(fields,'peek',{nodeId:'4:3'}).ok,false);
});
