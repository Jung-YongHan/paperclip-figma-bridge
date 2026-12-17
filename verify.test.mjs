import test from 'node:test';
import assert from 'node:assert/strict';
import { verify,transport } from './verify.mjs';
import { createExecutor } from './server.mjs';
import { mkdtempSync,realpathSync,rmSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';

async function setup(t,{failed,drafts=true}={}){
  const root=mkdtempSync(join(realpathSync(tmpdir()),'bridge-live-check-'));
  const socket=createServer();
  await new Promise((res,rej)=>socket.once('error',rej).listen(0,'127.0.0.1',res));
  const {port}=socket.address();
  await new Promise(res=>socket.close(res));
  const events=[],logs=[];
  const config={version:1,port,token:'c'.repeat(64),agyPath:resolve('stub'),model:'gemini-test',fileUrl:'https://www.figma.com/design/Example1234/Bridge-Design'};
  const runner=async(prompt,c,name,signal,ctx)=>{
    events.push([name,ctx.args]);
    if(name===failed)return {ok:false,outcomeUnknown:true};
    return {ok:true,report:{outcome:'completed',figmaUrl:c.fileUrl+'?node-id=4-2',evidence:'mock'}};
  };
  const server=createExecutor(config,{root,runner,drafts,log:()=>{}});
  await new Promise((r,j)=>server.once('error',j).listen(port,'127.0.0.1',r));
  t.after(async()=>{await server.stopJobs();await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});});
  return {logs,events,run:(mode,readNode)=>verify(transport(config),mode,{log:x=>logs.push(x),sleep:async()=>{},readNode})};
}
test('scoped verification requests only one small node, with no page walk or fallback',async t=>{
  const {run,events}=await setup(t);
  await run('--read','4:2');
  assert.deepEqual(events,[['who',{}],['peek',{file:'test',nodeId:'4:2'}]]);
});
test('declared node must match reported node',async t=>{
  const {run,events}=await setup(t);
  await assert.rejects(run('--read','4:3'),/ID/);
  assert.equal(events.length,2);
});
test('invalid node and unsupported modes fail before an agent is invoked',async t=>{
  const {run,events}=await setup(t);
  for(const n of ['https://example.com/','x','3-2','1:2:3',''])await assert.rejects(run('--read',n));
  await assert.rejects(run('--test-write','4:2'));
  assert.equal(events.length,0);
});
test('an agent block is never promoted to success or automatically retried',async t=>{
  const {run,events}=await setup(t,{failed:'peek'});
  await assert.rejects(run('--read','4:2'));
  assert.equal(events.length,2);
});
test('local check needs no agent, setup read check performs only identity and test-file metadata',async t=>{
  const {run,events,logs}=await setup(t);
  await run('');
  assert.deepEqual(events,[]);
  await run('--read');
  assert.deepEqual(events,[['who',{}],['peek',{file:'test'}]]);
  assert.ok(logs[0].includes('tools 17'));
  assert.ok(!JSON.stringify(logs).includes('Example1234'));
});
test('opt-in smoke check writes exactly one wire to test and inspects that ID twice',async t=>{
  const {run,events}=await setup(t);
  await run('--test-write');
  assert.deepEqual(events.map(([op])=>op),['wire','peek','review']);
  for(const [,args]of events)assert.equal(args.file,'test');
  for(const [,args]of events.slice(1))assert.equal(args.nodeId,'4:2');
});
test('uncertain result is never retried',async t=>{
  const {run,events}=await setup(t,{failed:'wire'});
  await assert.rejects(run('--test-write'));
  assert.equal(events.length,1);
});
test('read-only service and unknown flags cannot start the write test',async t=>{
  const {run,events}=await setup(t,{drafts:false});
  await run('');
  await assert.rejects(run('--test-write'));
  await assert.rejects(run('--unsafe'));
  assert.equal(events.length,0);
});
test('parallel read accepts two scoped jobs, samples overlap, and checks both reported IDs', async () => {
  const logs = [];
  const calls = [];
  const ids = new Map();
  const rpc = async (method, params) => {
    if (method === 'initialize') return {serverInfo:{name:'paperclip-figma-bridge',version:'0.3.1'}};
    if (method === 'tools/list') return {tools:(await import('./actions.mjs')).toolList(false)};
    const {name, arguments:args} = params;
    calls.push(name);
    let out;
    if (name === 'ping') out = {version:'0.3.1',draftMode:false,running:!!ids.size,activeJobs:ids.size,queuedJobs:0,maxConcurrent:2};
    if (name === 'files') out = {files:[{alias:'test',default:true,writable:false}]};
    if (name === 'assets') out = {assets:[]};
    if (name === 'peek') {
      assert.equal(args.file,'test');
      const jobId = '00000000-0000-0000-0000-00000000000' + ids.size;
      ids.set(jobId,args.nodeId);
      out = {jobId,operation:name,status:'running'};
    }
    if (name === 'stat') out = {jobId:args.jobId,operation:'peek',status:'reported_completed',
      result:{ok:true,report:{outcome:'completed',evidence:'mock',figmaUrl:'https://www.figma.com/design/Example1234/Foo?node-id='+ids.get(args.jobId).replace(':','-')}}};
    return {content:[{text:JSON.stringify(out)}]};
  };
  const run = (a,b) => verify(rpc,'--parallel-read',{log:x=>logs.push(x),sleep:async()=>{},readNode:a,secondNode:b});
  await assert.rejects(run('4:2','4:2'));
  await assert.rejects(run('4:2'));
  assert.equal(calls.length,0);
  await run('4:2','4:3');
  assert.deepEqual([...ids.values()],['4:2','4:3']);
  assert.equal(calls.filter(n=>n==='stat').length,2);
  assert.ok(logs.some(x=>x.includes('activeJobs 2')));
});
