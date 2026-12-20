import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { createExecutor } from './server.mjs';
import { canonicalUrl,changeFile,fileInfo,resolveFile } from './files.mjs';
import { locked,atomic } from './storage.mjs';
import { receipt,remote } from './remote.mjs';
import { validate } from './actions.mjs';

const request={alias:'ux',name:'Sample wire',requestId:'req-ux'};
const target={id:'work',planKey:'team::123',projectId:'987'};
const defaults={enabled:true,targets:[target],editors:['design','figjam','slides'],write:true};
async function setup(t,opts={}){
  const root=mkdtempSync(join(tmpdir(),'registry-'));
  const config={port:8849,version:1,token:'b'.repeat(64),agyPath:process.execPath,fileUrl:opts.empty?null:canonicalUrl('https://figma.com/design/Sample000')};
  const policy=p=>atomic(join(root,'local.policy.json'),p);
  policy({...defaults,...opts.policy});
  const events=[];
  const connect=()=>({
    plans:async()=>[{key:opts.plan??target.planKey,seat:'Full'}],
    async create(a,d,fence){
      assert.equal(d.projectId,'987');
      fence();events.push(a.alias);
      await sleep(35);
      if(opts.drop)throw Error('timeout');
      return fileInfo('https://figma.com/'+(a.editorType==='figjam'?'board':a.editorType)+'/Sample'+a.alias);
    },
    async inspect(f,write){
      if(opts.fail)throw Error('no access');
      return {read:true,writeProbe:write,editorType:f.editorType,pages:1};
    }
  });
  let server;
  async function restart(){
    if(server)await new Promise(r=>server.close(r));
    server=createExecutor(config,{root,connect,drafts:true,log:()=>{},runner:async(_,cfg,op)=>{
      events.push([op,cfg.fileUrl]);return {ok:true,report:{}};
    }});
    await new Promise(r=>server.listen(0,'127.0.0.1',r));
    config.port=server.address().port;
  }
  t.after(async()=>{await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});});
  await restart();
  async function call(name,args={}){
    const r=await fetch('http://127.0.0.1:'+config.port+'/mcp',{method:'POST',headers:{
      'Content-Type':'application/json',Authorization:'Bearer '+config.token},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    return JSON.parse((await r.json()).result.content[0].text);
  }
  async function finish({jobId}){
    assert.ok(jobId);
    for(let i=0;i<100;i++){
      const j=await call('stat',{jobId});
      if(!['queued','running'].includes(j.status))return j;
      await sleep(5);
    }
    assert.fail('timeout');
  }
  return {root,config,call,events,finish,restart,policy};
}
test('two files overlap, same alias conflicts, repeated request joins, design tools target the new key immediately',async t=>{
  const {call,finish,events,restart}=await setup(t);
  const a=await call('create_file',request);
  assert.equal((await call('create_file',request)).jobId,a.jobId);
  assert.match((await call('create_file',{...request,requestId:'other'})).error,/Duplicate/);
  const b=await call('create_file',{...request,alias:'ui',requestId:'ui'});
  assert.equal((await call('jobs')).activeJobs,2);
  for(const j of [a,b])assert.equal((await finish(j)).status,'reported_completed');
  assert.equal((await call('files')).files.length,3);
  for(const [name,args] of [['peek',{}],['draft',{width:320,height:400,title:'Sample',brief:'Example'}]]){
    assert.equal((await finish(await call(name,{file:'ux',...args}))).status,'reported_completed');
    assert.ok(events.at(-1)[1].includes('Sampleux'));
  }
  await restart();
  assert.equal((await call('files')).files.length,3);
  assert.equal((await call('create_file',request)).status,'reported_completed');
  assert.equal((await finish(a)).status,'reported_completed');
  assert.equal(events.length,4);
});
test('timeout and lost reply block request and alias after restart',async t=>{
  const {call,finish,restart,events}=await setup(t,{drop:true});
  const j=await call('create_file',request);
  assert.equal((await finish(j)).status,'outcome_unknown');
  await restart();
  assert.equal((await finish(j)).status,'outcome_unknown');
  assert.equal((await call('create_file',request)).status,'outcome_unknown');
  assert.ok((await call('create_file',{...request,requestId:'new'})).error);
  assert.deepEqual(events,['ux']);
});
test('registration storage failure retains key and recovers registration alone',async t=>{
  const {call,finish,root,restart,events}=await setup(t);
  mkdirSync(join(root,'local.files.json.bak'));
  assert.equal((await finish(await call('create_file',request))).status,'partial');
  rmSync(join(root,'local.files.json.bak'),{recursive:true});
  await restart();
  assert.equal((await finish(await call('create_file',request))).status,'reported_completed');
  assert.deepEqual(events,['ux']);
});
test('denied plan, destination, disabled creation and full registry never send a create',async t=>{
  const {call,finish,policy,events,root,config}=await setup(t,{plan:'team::999'});
  assert.equal((await finish(await call('create_file',request))).status,'failed');
  policy({});
  assert.ok((await call('create_file',request)).error);
  policy({...defaults,targets:[target,{...target,id:'more'}]});
  assert.ok((await call('create_file',request)).error);
  policy({...defaults,limit:1});
  changeFile(root,config,'add','extra','https://figma.com/design/Sample111');
  assert.ok((await call('create_file',request)).error);
  assert.deepEqual(events,[]);
});
test('existing files require approval and metadata, default to read-only, cannot alias a key twice',async t=>{
  const opts={fail:true}, {call,finish,root,policy,config}=await setup(t,opts);
  const args={alias:'old',url:'https://figma.com/design/Sample222/Name?node-id=3-1'};
  assert.ok((await call('register_file',args)).error);
  policy({...defaults,approved:[{fileKey:'Sample222',editorType:'design',name:'Existing'}]});
  assert.equal((await finish(await call('register_file',args))).status,'failed');
  opts.fail=false;
  assert.equal((await finish(await call('register_file',args))).status,'reported_completed');
  assert.equal((await finish(await call('peek',{file:'old'}))).status,'reported_completed');
  assert.ok((await call('register_file',{...args,alias:'duplicate'})).error);
  assert.match((await call('edit',{file:'old',nodeId:'1:2',before:'x',after:'y'})).error,/read-only/);
  changeFile(root,config,'rename','old','new');
  changeFile(root,config,'write','new');
  assert.equal(resolveFile(root,config,'new').write,true);
  changeFile(root,config,'read','new');
  changeFile(root,config,'remove','new');
  changeFile(root,config,'restore');
  assert.equal(resolveFile(root,config,'new').write,false);
});
test('non-Design editors allow file-level peek only',async t=>{
  const {call,finish}=await setup(t);
  for(const editorType of ['figjam','slides']){
    const j=await finish(await call('create_file',{...request,editorType,alias:editorType,requestId:editorType}));
    assert.deepEqual(j.result.operations,['peek']);
    assert.equal((await finish(await call('peek',{file:editorType}))).status,'reported_completed');
    assert.ok((await call('review',{file:editorType,nodeId:'1:1'})).error);
  }
});
test('a crash at the send fence is durable without a queue history',async t=>{
  const {root,call,events}=await setup(t);
  locked(root,s=>s.put({...request,editorType:'design',phase:'sent',jobId:crypto.randomUUID()}));
  assert.equal((await call('create_file',request)).status,'outcome_unknown');
  assert.deepEqual(events,[]);
});
test('strict arguments, URL, skill and fixed MCP call shape',async t=>{
  for(const args of [{role:'admin'},{planKey:'team::9'},{projectId:'1'},{code:'x'},{name:'a\nb'}])
    assert.throws(()=>validate('create_file',{...request,...args},true));
  for(const url of ['https://figma.com@other.org/design/Sample22','https://figma.com/design/../abc','https://example.org'])
    assert.throws(()=>validate('register_file',{alias:'test3',url},true));
  assert.throws(()=>receipt({structuredContent:{file_key:'Sample22',url:'https://figma.com/design/Sample33'}},'design'));
  const {root}=await setup(t);
  const path=join(root,'.gemini','antigravity-cli');mkdirSync(path,{recursive:true});
  atomic(join(path,'mcp_oauth_tokens.json'),{'https://mcp.figma.com/mcp':{token:{access_token:'fixture'}}});
  const events=[];
  const client=remote(undefined,async(url,o)=>{
    assert.equal(url,'https://mcp.figma.com/mcp');assert.equal(o.redirect,'error');
    const {method,params,id}=JSON.parse(o.body);events.push(params.name??method);
    if(params.name)assert.deepEqual(params.arguments,{fileName:request.name,editorType:'design',planKey:target.planKey,projectId:'987'});
    const result=params.name?{content:[{type:'text',text:JSON.stringify({file_key:'Sample123',file_url:'https://www.figma.com/design/Sample123'})}]}:{contents:[{text:'name: figma-create-new-file'}]};
    return Response.json({id,result,jsonrpc:'2.0'});
  },root);
  assert.equal((await client.create({...request,editorType:'design'},target,()=>events.push('fence'))).fileKey,'Sample123');
  assert.deepEqual(events,['resources/read','fence','create_new_file']);
});
test('administrator can bind a verified lost receipt without clearing the send fence',async t=>{
  const {root,config,call,finish,events}=await setup(t,{drop:true});
  const first=await call('create_file',request);
  assert.equal((await finish(first)).status,'outcome_unknown');
  changeFile(root,config,'confirm',request.requestId,'https://figma.com/design/Recovered1');
  assert.equal((await finish(await call('create_file',request))).status,'reported_completed');
  assert.throws(()=>changeFile(root,config,'confirm',request.requestId,'https://figma.com/design/Recovered2'));
  changeFile(root,config,'remove',request.alias);
  const j=await finish(await call('reg_file',{alias:'again',url:'https://figma.com/design/Recovered1'}));
  assert.equal(j.status,'reported_completed');
  assert.equal(j.result.writable,false);
  assert.deepEqual(events,['ux']);
});
test('project routing and caller roles cannot change the target or elevate access',async t=>{
  const {policy,call,finish,events}=await setup(t);
  policy({...defaults,defaultTarget:'missing'});
  assert.ok((await call('create_file',request)).error);
  assert.ok((await call('create_file',{...request,target:'missing'})).error);
  assert.ok((await call('create_file',{...request,role:'admin'})).error);
  assert.equal((await finish(await call('create_file',{...request,target:'work'}))).status,'reported_completed');
  assert.ok((await call('create_file',{...request,target:'work',name:'changed'})).error);
  assert.deepEqual(events,['ux']);
});
test('no default file is required to create or register the first alias',async t=>{
  const {call,finish}=await setup(t,{empty:true,policy:{limit:1}});
  assert.deepEqual((await call('files')).files,[]);
  assert.ok((await call('peek')).error);
  assert.equal((await finish(await call('create_file',request))).status,'reported_completed');
  assert.equal((await call('files')).files[0].default,false);
  assert.ok((await call('create_file',{...request,alias:'extra',requestId:'extra'})).error);
});

test('admin check and plans reach the OAuth guard in an isolated CLI process',async t=>{
  const {spawnSync}=await import('node:child_process');
  const {copyFileSync}=await import('node:fs');
  const {root,config}=await setup(t);
  atomic(join(root,'local.config.json'),config);
  for(const name of ['files','file-url','storage','remote'])
    copyFileSync(new URL('./'+name+'.mjs',import.meta.url),join(root,name+'.mjs'));
  for(const command of [['plans'],['check','test']]){
    const run=spawnSync(process.execPath,['files.mjs',...command],{
      cwd:root,encoding:'utf8',timeout:5000,env:{HOME:root,USERPROFILE:root}
    });
    assert.equal(run.status,1);
    assert.match(run.stderr,/Refresh the official Figma connection/);
  }
});
