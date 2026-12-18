import test from 'node:test';
import assert from 'node:assert/strict';
import { verify, verifyCli, transport } from './verify.mjs';
import { probe } from './probe.mjs';
import { changeFile } from './files.mjs';
import { createExecutor } from './server.mjs';
import { mkdtempSync,realpathSync,rmSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';

async function setup(t,{failed,drafts=true,results={},extraFile=false}={}){
  const root=mkdtempSync(join(realpathSync(tmpdir()),'bridge-live-check-'));
  const socket=createServer();
  await new Promise((res,rej)=>socket.once('error',rej).listen(0,'127.0.0.1',res));
  const {port}=socket.address();
  await new Promise(res=>socket.close(res));
  const events=[],logs=[];
  const config={version:1,port,token:'c'.repeat(64),agyPath:resolve('stub'),model:'gemini-test',fileUrl:'https://www.figma.com/design/Example1234/Bridge-Design'};
  if (extraFile) changeFile(root, config, 'add', 'fixture', 'https://www.figma.com/design/Example5678/Fixture');
  const runner=async(prompt,c,name,signal,ctx)=>{
    events.push([name,ctx.args]);
    if(name===failed)return {ok:false,outcomeUnknown:true};
    if (results[name]) return results[name];
    return {ok:true,report:{outcome:'completed',figmaUrl:c.fileUrl+'?node-id=4-2',evidence:'mock',
      ...(name === 'review' ? {pixels:'full'} : {})}};
  };
  const server=createExecutor(config,{root,runner,drafts,log:()=>{}});
  await new Promise((r,j)=>server.once('error',j).listen(port,'127.0.0.1',r));
  t.after(async()=>{await server.stopJobs();await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});});
  const rpc = transport(config);
  const opts = {log:x=>logs.push(x),sleep:async ms=>assert.ok(ms >= 5000)};
  return {logs, events, rpc, run:(...argv)=>verifyCli(rpc, argv, opts)};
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
  assert.ok(logs[0].includes('tools 18'));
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
  const {run,events,logs}=await setup(t,{drafts:false});
  await run('');
  assert.ok(logs[0].includes('tools 9'));
  await assert.rejects(run('--test-write'));
  await assert.rejects(run('--unsafe'));
  assert.equal(events.length,0);
});
test('parallel read accepts two scoped jobs, samples overlap, and checks both reported IDs', async () => {
  const logs = [];
  const calls = [];
  const ids = new Map();
  const rpc = async (method, params) => {
    if (method === 'initialize') return {serverInfo:{name:'paperclip-figma-bridge',version:'0.4.7'}};
    if (method === 'tools/list') return {tools:(await import('./actions.mjs')).toolList(false)};
    const {name, arguments:args} = params;
    calls.push(name);
    let out;
    if (name === 'ping') out = {version:'0.4.7',draftMode:false,running:!!ids.size,activeJobs:ids.size,queuedJobs:0,maxConcurrent:2};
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

test('probe --call jobs is local and supports snapshots with optional paging', async t => {
  const { rpc, events } = await setup(t);
  for (const args of [[], ['{"limit":2,"offset":3}']]) {
    const lines = [];
    await probe(rpc, ['--call', 'jobs', ...args], {
      log:(...values)=>lines.push(values), sleep:()=>assert.fail('jobs is not asynchronous')
    });
    assert.deepEqual(JSON.parse(lines.at(-1)[0]), {
      activeJobs:0, queuedJobs:0, total:0, offset:args.length ? 3 : 0,
      limit:args.length ? 2 : 50, items:[], nextOffset:null
    });
  }
  assert.deepEqual(events, []);
});

test('inspect passes the same scoped alias and sections to two read-only jobs', async t => {
  const {run, events, logs} = await setup(t, {extraFile:true, drafts:false});
  const sections = ['4:3','4:21','4:42'];
  await run('--inspect', 'fixture', '4:2', ...sections);
  const target = {file:'fixture', nodeId:'4:2', sections};
  assert.deepEqual(events, [['peek', target], ['review', target]]);
  assert.ok(logs.includes('activeJobs 0 · queuedJobs 0'));
  assert.match(logs.join(' '), /pixels=full/);
  assert.doesNotMatch(logs.join(' '), /recovery /);
  assert.doesNotMatch(logs.join(' '), /Example|figma.com/);
});

test('inspect excludes empty sections and rejects malformed or unknown targets before submission', async t => {
  const {run, events} = await setup(t);
  for (const args of [[], ['test'], ['other','4:2'], ['Test','4:2'], ['test','4-2'], ['test','4:2','4:2'],
     ['test','4:2','4:3','4:3'], ['test','4:2','--test-write'],
     ['test','4:2',...Array.from({length:13}, (_, i) => '5:' + i)]])
    await assert.rejects(run('--inspect', ...args));
  assert.deepEqual(events, []);
  await run('--inspect', 'test', '4:2');
  const target = {file:'test', nodeId:'4:2'};
  assert.deepEqual(events, [['peek',target],['review',target]]);
});

test('partial and failed inspections preserve useful evidence without leaking credentials or retrying', async t => {
  const {run, events, logs} = await setup(t, {results:{
    peek:{ok:false, partial:true, reasons:['metadata_truncated', 'size_limit'], report:{
      outcome:'partial', metadata:'summary', sectionIds:['4:3','4:4'], evidence:'2 layers · Example1234 · figd_hidden · user@example.com',
      figmaUrl:'https://www.figma.com/design/Example1234/Frame?node-id=4-2', checkedSections:['4:3']}},
    review:{ok:false, message:'Image unavailable. Bearer hidden', report:{
      outcome:'blocked', pixels:'none', evidence:'No PNG https://example.com/?signature=hidden /tmp/hidden '+ 'c'.repeat(64)}}
  }});
  await assert.rejects(run('--inspect','test','4:2','4:3'), /incomplete/);
  assert.deepEqual(events.map(([op])=>op), ['peek','review']);
  const text = logs.join(' ');
  for (const token of ['partial','metadata_truncated','size_limit','2 layers','metadata=summary','sectionIds=[4:3, 4:4]','checkedSections=[4:3]',
    'failed','blocked','pixels=none','Image unavailable','No PNG']) assert.ok(text.includes(token), token);
  assert.doesNotMatch(text, /Example1234|example.com|hidden|c{64}|Inspection reported completed/);
});

test('inspection requires the reported node and full pixels for a completed review', async t => {
  const {run,events} = await setup(t, {results:{
    review:{ok:true, report:{outcome:'completed', pixels:'sections', evidence:'only sections',
      figmaUrl:'https://www.figma.com/design/Example1234/Frame?node-id=4-2'}}
  }});
  await assert.rejects(run('--inspect','test','4:2'), /incomplete/);
  await assert.rejects(run('--inspect','test','9:1'), /ID/);
  assert.deepEqual(events.map(([op])=>op), ['peek','review','peek']);
});

test('inspect polls queued and running jobs without resubmitting or issuing other reads', async t => {
  const {rpc,events} = await setup(t);
  const polls = new Map(), sleeps = [];
  const withQueue = async (method, params) => {
    if (params?.name === 'stat') {
      const {jobId} = params.arguments;
      const count = polls.get(jobId) || 0;
      polls.set(jobId, count + 1);
      if (count < 2) {
        const operation = events.at(-1)[0];
        const status = count === 0 ? 'queued' : 'running';
        return {content:[{text:JSON.stringify({jobId, operation, status})}]};
      }
    }
    return rpc(method, params);
  };
  await verifyCli(withQueue, ['--inspect','test','4:2'], {log:()=>{}, sleep:async ms=>sleeps.push(ms)});
  assert.deepEqual([...polls.values()], [3,3]);
  assert.deepEqual(sleeps, Array(6).fill(5000));
  assert.deepEqual(events.map(([op])=>op), ['peek','review']);
});

test('inspect prints only valid recovery counts on completed and partial reads', async t => {
  const {rpc, events} = await setup(t);
  const logs = [];
  const observed = async (method, params) => {
    const reply = await rpc(method, params);
    if (params?.name !== 'stat') return reply;
    const job = JSON.parse(reply.content[0].text);
    if (!job.result) return reply;
    if (job.operation === 'peek') {
      job.result.recovery = {matched:3,files:2,metadata:2,images:0,viewed:0,rejected:1,hidden:99};
    } else {
      job.status = 'partial';
      job.result = {ok:false,partial:true,report:{pixels:'sections',outcome:'partial'},
        recovery:{matched:1,files:1,metadata:'hidden',images:1,viewed:-1,rejected:0.5}};
    }
    return {content:[{text:JSON.stringify(job)}]};
  };
  await assert.rejects(verifyCli(observed, ['--inspect','test','4:2'], {
    log:line=>logs.push(line), sleep:async()=>{}
  }), /incomplete/);
  assert.deepEqual(events.map(([op])=>op), ['peek','review']);
  const lines = logs.filter(line=>line.includes('recovery '));
  assert.equal(lines.length,2);
  assert.match(lines[0], /^peek · reported_completed .*recovery matched=3 files=2 metadata=2 images=0 viewed=0 rejected=1/);
  assert.match(lines[1], /^review · partial .*recovery matched=1 files=1 images=1 ·/);
  assert.doesNotMatch(lines.join(' '), /hidden|viewed=-1|rejected=0\.5|Inspection reported completed/);
});

test('brief inspection shares only fixed diagnostic fields and requested node IDs', async t => {
  const {rpc, events} = await setup(t, {extraFile:true});
  const logs = [];
  const observed = async (method, params) => {
    const reply = await rpc(method, params);
    if (params?.name !== 'stat') return reply;
    const job = JSON.parse(reply.content[0].text);
    if (!job.result) return reply;
    job.result.message='private message';
    job.result.report.evidence='private evidence https://example.com/secret';
    job.result.report.metadata='complete';
    job.result.recovery={matched:2,files:1,rejected:1,images:'unknown',viewed:-1,private:1};
    job.result.report.checkedSections=['4:3','4:5'];
    if (job.operation === 'peek') {
      job.result.recoveryDetails = [
        {nodeId:'4:2',tool:'get_metadata',source:'step_text',reason:'decoded'},
        {nodeId:'4:3',tool:'get_metadata',source:'step_text',reason:'decoded'},
        {nodeId:'4:5',tool:'get_metadata',source:'step_text',reason:'decoded'}
      ];
    } else {
      job.status='partial';
      job.result.report.pixels='sections';
      job.result.report.checkedSections=['4:3'];
      const valid = {nodeId:'4:5',tool:'get_screenshot',source:'media',reason:'step_mismatch'};
      job.result.recoveryDetails = [valid, null, {...valid,nodeId:'5:2'}, {...valid,source:'/tmp/secret'},
        {...valid,reason:'unexpected'}, {...valid,tool:'other'}, {...valid,nodeId:job.jobId}];
    }
    return {content:[{text:JSON.stringify(job)}]};
  };
  await assert.rejects(verifyCli(observed, ['--inspect-brief','fixture','4:2','4:3','4:5'], {
    log:line=>logs.push(line), sleep:async()=>{}
  }), /incomplete/);
  const target = {file:'fixture', nodeId:'4:2', sections:['4:3','4:5']};
  assert.deepEqual(events,[['peek',target],['review',target]]);
  assert.deepEqual(logs, [
    'Inspect 0.4.7 · target=4:2',
    'peek · reported_completed · metadata=complete · missing=[] · recovery matched=2 files=1 rejected=1',
    '  get_metadata · step_text · decoded · [4:2, 4:3, 4:5]',
    'review · partial · metadata=complete · pixels=sections · missing=[4:5] · recovery matched=2 files=1 rejected=1',
    '  get_screenshot · media · step_mismatch · [4:5]'
  ]);
});

test('brief inspection accepts a root alone, validates scope, and hides provider errors', async t=>{
  const {rpc, events, logs, run} = await setup(t);
  await assert.rejects(run('--inspect-brief','test','4:2','4:2'));
  assert.deepEqual(events,[]);
  await run('--inspect-brief','test','4:2');
  assert.deepEqual(events.map(([op])=>op),['peek','review']);
  assert.equal(logs.length,3);
  assert.match(logs.at(-1), /pixels=full/);
  const failing = async (method, params) => params?.name==='peek'
    ? {isError:true,content:[{text:JSON.stringify({error:'private error message'})}]}
    : rpc(method, params);
  await assert.rejects(verifyCli(failing,['--inspect-brief','test','4:2'],{log:line=>logs.push(line)}));
  assert.doesNotMatch(logs.join(' '), /private|mock|missing=|[a-f0-9-]{36}/);
});

test('brief review only submits review once for a valid target', async t=>{
  const {events,logs,run}=await setup(t,{extraFile:true,drafts:false});
  for(const args of [[],['fixture'],['missing','4:2'],['fixture','4:2','4:2'],['fixture','4:2','4:3','4:3']])
    await assert.rejects(run('--review-brief',...args));
  assert.deepEqual(events,[]);
  await run('--review-brief','fixture','4:2');
  assert.deepEqual(events,[['review',{file:'fixture',nodeId:'4:2'}]]);
  assert.deepEqual(logs,['Review 0.4.7 · target=4:2', 'review · reported_completed · metadata=unknown · pixels=full']);
});

test('brief review shows only allowed media and result diagnostics on partial coverage',async t=>{
  const {rpc,events}=await setup(t,{extraFile:true});
  const logs=[];
  const observed=async (method,params)=>{
    const reply=await rpc(method,params);
    if (params?.name!=='stat') return reply;
    const job=JSON.parse(reply.content[0].text);
    if (!job.result) return reply;
    job.status='partial';
    job.result={ok:false,partial:true,message:'private message',report:{
      pixels:'sections',metadata:'summary',checkedSections:['4:3'],evidence:'private evidence'},
      recovery:{matched:4,files:1,images:0,viewed:0,rejected:2},
      recoveryDetails:[
        {nodeId:'4:2',tool:'get_screenshot',source:'step_media',reason:'no_media'},
        {nodeId:'4:5',tool:'get_screenshot',source:'step_result',reason:'not_png'},
        {nodeId:'4:2',tool:'get_screenshot',source:'step_media',reason:job.jobId},
        {nodeId:'4:3',tool:'get_screenshot',source:'/tmp/private',reason:'ambiguous_media'},
        {nodeId:'4:2',tool:'viewer',source:'viewer',reason:'proof_missing'},
        {nodeId:'4:5',tool:'viewer',source:'viewer',reason:'path_mismatch'},
        {nodeId:'4:2',tool:'viewer',source:'viewer',reason:'secret 790416'}]};
    return {content:[{text:JSON.stringify(job)}]};
  };
  await assert.rejects(verifyCli(observed,['--review-brief','fixture','4:2','4:3','4:5'],{
    log:line=>logs.push(line),sleep:async()=>{}
  }),/incomplete/);
  assert.deepEqual(events,[['review',{file:'fixture',nodeId:'4:2',sections:['4:3','4:5']}]]);
  assert.deepEqual(logs,[
    'Review 0.4.7 · target=4:2',
    'review · partial · metadata=summary · pixels=sections · missing=[4:5] · recovery matched=4 files=1 images=0 viewed=0 rejected=2',
    '  get_screenshot · step_media · no_media · [4:2]',
    '  get_screenshot · step_result · not_png · [4:5]',
    '  viewer · viewer · proof_missing · [4:2]',
    '  viewer · viewer · path_mismatch · [4:5]'
  ]);
});

test('a failed review after a write exposes only the queue reference in diagnostics',async t=>{
  const {run,logs,events}=await setup(t,{failed:'review'});
  await assert.rejects(run('--test-write'),error=>{
    assert.doesNotMatch(error.message,/jobId|[a-f0-9-]{36}/);
    return true;
  });
  assert.deepEqual(events.map(([op])=>op),['wire','peek','review']);
  assert.ok(logs.some(line=>/^review · q_[a-f0-9]{24}$/.test(line)));
});
