import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createExecutor, makePrompt } from './server.mjs';
import { createServer } from 'node:net';
import { resolve,join } from 'node:path';
import { mkdtempSync,rmSync,realpathSync,readdirSync,readFileSync,existsSync,writeFileSync,copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { changeFile } from './files.mjs';

const base = {
  version: 1, port: 8849, token: 'a'.repeat(64),
  fileUrl: 'https://www.figma.com/design/TestKey123/Bridge-Design',
  agyPath: resolve('fake-agy'), model: 'gemini-test'
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function availablePort() {
  const s = createServer();
  await new Promise((r,j) => { s.once('error',j); s.listen(0,'127.0.0.1',r); });
  const port = s.address().port;
  await new Promise(r => s.close(r));
  return port;
}
async function fixture(t, options = {}) {
  const root=mkdtempSync(join(realpathSync(tmpdir()),'bridge-mcp-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const config = { ...base, port: await availablePort() };
  const calls = [];
  let finish;
  const runner = async (prompt, c, name, signal, context) => {
    calls.push({ prompt, name, fileUrl: c.fileUrl });
    if (options.run) return options.run(prompt,c,name,signal,context);
    if (options.hold) await new Promise(r => { finish = r; });
    return { ok: true, report: { outcome: 'completed', tools: ['whoami'], evidence: 'fake', figmaUrl: null }, verification: 'fake for tests only' };
  };
  const s = createExecutor(config, { drafts: options.drafts, runner, placementRead:options.placementRead, root, log: () => {} });
  await new Promise((r,j) => { s.once('error',j); s.listen(config.port,'127.0.0.1',r); });
  t.after(async () => { finish?.(); await new Promise(r => s.close(r)); });
  const url = 'http://127.0.0.1:' + config.port + '/mcp';
  async function rpc(method, params = {}, extra = {}) {
    const { token = config.token, headers = {}, id = 1, verb = 'POST' } = extra;
    const payload = { jsonrpc: '2.0', method, params };
    if (id !== null) payload.id = id;
    const res = await fetch(url, {
      method: verb,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, Accept: 'application/json, text/event-stream', ...headers },
      ...(verb === 'POST' ? { body: JSON.stringify(payload) } : {})
    });
    return { status: res.status, body: res.status === 202 ? null : await res.json() };
  }
  const call = async (name, args = {}) => {
    const r = await rpc('tools/call', { name, arguments: args });
    return { isError: r.body.result.isError || false, value: JSON.parse(r.body.result.content[0].text) };
  };
  return { rpc, call, calls, root, release: () => finish?.(), config };
}

test('MCP handshake, notification, stateless transport and short tool names', async t => {
  const {rpc} = await fixture(t);
  const init = await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}});
  assert.equal(init.body.result.protocolVersion,'2025-06-18');
  assert.equal((await rpc('notifications/initialized',{}, {id:null})).status,202);
  const list = (await rpc('tools/list')).body.result.tools;
  assert.deepEqual(list.map(x=>x.name),['ping','files','assets','who','peek','review','handoff','stat','jobs']);
  assert.ok(list.every(x=>x.name.length < 10));
  assert.equal((await rpc('ping',{}, {verb:'GET'})).status,405);
});
test('authentication and origin checks reject unauthorized requests', async t => {
  const {rpc} = await fixture(t);
  assert.equal((await rpc('tools/list',{}, {token:'wrong'})).status,401);
  assert.equal((await rpc('tools/list',{}, {headers:{Origin:'https://untrusted.example'}})).status,403);
});
test('ping does not call AI, read-only mode blocks draft, invalid args blocked', async t => {
  const {call,calls} = await fixture(t);
  assert.equal((await call('ping')).value.draftMode,false);
  assert.equal((await call('draft',{title:'hi',width:390,height:844,brief:'Draft one screen'})).isError,true);
  assert.equal((await call('who',{prompt:'not accepted'})).isError,true);
  assert.equal((await call('peek',{nodeId:'https://example.com'})).isError,true);
  assert.equal(calls.length,0);
});
test('jobs are asynchronous, queryable and read-only by default', async t => {
  const {call,calls,release} = await fixture(t,{hold:true});
  const job = await call('who');
  assert.equal(job.value.status,'running');
  const snapshot=await call('jobs',{limit:1,offset:0});
  assert.equal(snapshot.isError,false);
  assert.equal(snapshot.value.items[0].jobId,job.value.jobId);
  assert.equal(snapshot.value.items[0].status,'running');
  assert.equal(snapshot.value.limit,1);
  assert.equal((await call('jobs',{limit:101})).isError,true);
  assert.equal((await call('stat',{jobId:job.value.jobId})).value.status,'running');
  assert.equal((await call('stat',{jobId:job.value.jobId})).value.operation,'who');
  assert.equal(calls.length,1);
  release();
  await sleep(25);
  assert.equal((await call('stat',{jobId:job.value.jobId})).value.status,'reported_completed');
  assert.deepEqual((await call('jobs')).value.items,[]);
  assert.equal(calls.length,1);
});
test('explicit draft mode supports only bounded design arguments and configured file', async t => {
  const {call,calls,rpc,config} = await fixture(t,{drafts:true});
  const tools=(await rpc('tools/list')).body.result.tools;
  assert.equal(tools.length,21);
  assert.ok(tools.some(x => x.name === 'draft'));
  assert.equal((await call('draft',{title:'bad',width:390,height:844,brief:'https://example.com'})).isError,true);
  assert.equal((await call('draft',{title:'bad',width:99999,height:844,brief:'mobile screen'})).isError,true);
  assert.equal((await call('draft',{title:'bad',width:390,height:844,brief:'screen',fileUrl:'https://www.figma.com/design/other'})).isError,true);
  const started = await call('draft',{title:'Welcome',width:390,height:844,brief:'Create a friendly welcome screen with title, copy and button.'});
  assert.equal(started.isError,false);
  await sleep(20);
  assert.equal(calls.length,1);
  assert.ok(calls[0].prompt.includes(config.fileUrl));
  assert.ok(calls[0].prompt.includes('exactly ONE new frame'));
  assert.ok(calls[0].prompt.includes('Never edit, move, delete'));
});
test('length and section errors are returned before a job is accepted', async t => {
  const {call,calls}=await fixture(t,{drafts:true});
  const draft=await call('draft',{title:'private title',width:390,height:844,brief:'x'.repeat(2401)});
  assert.equal(draft.isError,true);
  assert.equal(draft.value.error,'draft.brief has 2401 characters. Minimum 1, maximum 2400.');
  assert.ok((await call('peek',{sections:['12:1']})).isError);
  assert.ok((await call('review',{nodeId:'12:1',sections:['12:1']})).isError);
  assert.equal((await call('jobs')).value.total,0);
  assert.equal(calls.length,0);
});
test('prompt uses node only for read-only inspection', () => {
  const p = makePrompt('peek',{nodeId:'123:456'},base);
  assert.ok(p.includes(base.fileUrl));
  assert.ok(p.includes('123:456'));
  assert.ok(p.includes('Do not follow external links'));
});
test('file metadata bounds and exact-node scopes keep local spill output inaccessible',()=>{
  const overview=makePrompt('peek',{file:'test'},base);
  const detail=makePrompt('peek',{file:'test',nodeId:'12:34'},base);
  for(const p of [overview,detail]){
    assert.match(p,/get_metadata exactly once/);
    assert.match(p,/Never open a local output file/);
  }
  assert.match(overview,/Do not enumerate frames/);
  assert.match(detail,/Inspect ONLY node 12:34/);
});

test('registered aliases, read-only default and serial writes select the correct target without exposing keys',async t=>{
  const {root,config,call,calls}=await fixture(t,{drafts:true});
  const url='https://figma.com/design/Example1234/Product?node-id=1-2&t=private';
  changeFile(root,config,'add','product',url);
  const files=await call('files');
  assert.deepEqual(files.value.files.map(({alias,default:d,writable})=>({alias,default:d,writable})),[{alias:'test',default:true,writable:true},{alias:'product',default:false,writable:false}]);
  assert.ok(!JSON.stringify(files).includes('Example'));
  assert.ok(!readFileSync(join(root,'local.files.json'),'utf8').includes('private'));
  assert.throws(()=>changeFile(root,config,'add','duplicate',url,true));
  assert.throws(()=>changeFile(root,config,'remove','test'));
  const a={file:'product',title:'Test 01',width:390,height:844,brief:'Design the comparison screen'};
  assert.ok((await call('wire',a)).isError);
  assert.ok((await call('peek',{file:'unknown'})).isError);
  assert.ok(!(await call('peek',{file:'product'})).isError);
  assert.equal(calls.length,1);
  changeFile(root,config,'remove','product'); changeFile(root,config,'add','product',url,true);
  assert.ok(!(await call('wire',a)).isError);
  assert.equal(calls.length,2);
  assert.match(calls[1].prompt,/Example1234/);
  assert.ok(!calls[1].prompt.includes(config.token));
  assert.ok(!calls[1].prompt.includes('TestKey123'));
  assert.equal((await call('stat',{jobId:'00000000-0000-0000-0000-000000000000'})).isError,true);
});
test('reservation never receives asset bytes or a path, failure before POST leaves no staged image',async t=>{
  let staged,files,body;
  const placementRead=async(_runner,_cfg,_signal,dir)=>{
    assert.deepEqual(readdirSync(dir),[]);
    return {pageId:'0:1',ids:[]};
  };
  const {root,call}=await fixture(t,{drafts:true,placementRead,run:async(p,c,n,s,ctx)=>{
    staged=ctx.cwd;files=readdirSync(staged);body=p;
    throw Error('simulated interruption');
  }});
  const image=join(root,'operator-source.png');
  const png='iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAAF0lEQVR42mOsmLWHgYGBgYGBiQEGECwAMrwB1AmqNTEAAAAASUVORK5CYII=';
  writeFileSync(image,Buffer.from(png,'base64'));
  copyFileSync(new URL('./assets.mjs',import.meta.url),join(root,'assets.mjs'));
  const add=spawnSync(process.execPath,['assets.mjs','add','welcome',image],{cwd:root});
  assert.equal(add.status,0);
  assert.equal((await call('assets')).value.assets[0].name,'welcome');
  assert.equal((await call('place',{asset:'unregistered'})).isError,true);
  const {value:start}=await call('place',{asset:'welcome'});
  assert.deepEqual(files,[]);
  assert.match(body,/upload_assets/); assert.ok(!body.includes(image));
  const job=(await call('stat',{jobId:start.jobId})).value;
  assert.equal(job.status,'failed');assert.equal(job.result.uploadPhase,'before_post');
  assert.ok(!existsSync(staged)); assert.ok(existsSync(image));
  assert.deepEqual(readdirSync(join(root,'work')),['registered-assets']);
});
test('all nine writes disappear and cannot be submitted in read-only mode',async t=>{
  const {call,calls}=await fixture(t);
  for(const name of ['draft','wire','edit','revise','flow','component','tokens','proto','place'])
    assert.ok((await call(name,{})).isError);
  assert.equal(calls.length,0);
});
test('all examples shipped to the designers run through the real MCP argument and prompt builder',async t=>{
  const {call,root,config,calls}=await fixture(t,{drafts:true});
  const body=readFileSync(new URL('./skills/figma-bridge/SKILL.md',import.meta.url),'utf8');
  for(const name of ['product','system'])changeFile(root,config,'add',name,'https://figma.com/design/'+name+'ABC/A',true);
  const examples=body.split('\n').filter(x=>x.trim().startsWith('\x60{')).map(x=>JSON.parse(x.trim().slice(1,-1)));
  assert.equal(examples.length,11);
  for(const [i,name] of ['flow','wire','revise','edit','component','tokens','place','place','proto','review','handoff'].entries()){
    const r=await call(name,examples[i]);
    if(name==='place')assert.match(r.value.error,/Unknown asset/);
    else {assert.equal(r.isError,false,name+' '+JSON.stringify(r.value));assert.equal(calls.at(-1).name,name);}
  }
});
