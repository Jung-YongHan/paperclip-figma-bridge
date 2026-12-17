import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { toolList } from './actions.mjs';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

class Stop extends Error {}
function check(value,message){if(!value)throw new Stop(message);}
export function transport(config) {
  let id=0;
  check(Number.isInteger(config.port)&&config.port>=1024&&config.port<=65535&&/^[a-f0-9]{64}$/.test(config.token),'Check local configuration.');
  return async (method,params={})=>{
    const seq=++id;
    const response=await fetch('http://127.0.0.1:'+config.port+'/mcp',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+config.token,Accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0',id:seq,method,params})
    });
    check(response.ok,'Bridge error HTTP '+response.status);
    const data=await response.json();
    check(data.id===seq&&data.result&&!data.error,'Invalid MCP response.');
    return data.result;
  };
}
export async function verify(rpc,mode='',{log=console.log,sleep=wait,readNode,secondNode}={}){
  check(['','--read','--parallel-read','--test-write'].includes(mode),'node verify.mjs [--read [NODE_ID] | --parallel-read NODE_A NODE_B | --test-write]');
  const nodePattern = /^\d{1,18}:\d{1,18}$/;
  if (mode === '--parallel-read') {
    check([readNode,secondNode].every(n => typeof n === 'string' && nodePattern.test(n)) &&
      readNode !== secondNode, 'Provide two distinct node IDs, for example 12:34 12:35.');
  } else check(secondNode===undefined, 'Unexpected extra argument.');
  if(mode!=='--parallel-read' && readNode!==undefined)check(mode==='--read'&&typeof readNode==='string'&&/^\d{1,18}:\d{1,18}$/.test(readNode),'Use a node ID such as 12:34.');
  async function call(name,args={}){
    const r=await rpc('tools/call',{name,arguments:args});
    check(!r.isError,name+' failed. Check existing jobs and access permissions.');
    return JSON.parse(r.content[0].text);
  }
  async function job(name,args={},started){
    const start=started || await call(name,args);
    const jobId=start.jobId;
    check(/^[a-f0-9-]{36}$/.test(jobId),'Invalid job ID');
    log(name+' · '+jobId);
    for(let i=0;i<1400;i++){
      await sleep(5000);
      const r=await call('stat',{jobId});
      check(r.operation===name&&r.jobId===jobId,'Mismatched job ID');
      if(['queued','running'].includes(r.status))continue;
      check(r.status==='reported_completed'&&r.result?.ok&&r.result?.report?.outcome==='completed',
        name+' incomplete. Inspect the job with node probe.mjs --call stat \'{"jobId":"'+jobId+'"}\'. Do not repeat writes.');
      log(name+' · reported_completed');
      return r.result.report;
    }
    throw new Stop(name+' timed out. Check stat and inspect the file first.');
  }
  const init=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'bridge-local-check',version:'0.3.1'}});
  const info=await call('ping');
  check(init.serverInfo?.name==='paperclip-figma-bridge'&&info.version==='0.3.1'&&init.serverInfo.version===info.version,'Expected bridge version 0.3.1.');
  const list=(await rpc('tools/list')).tools.map(t=>t.name);
  const expected=toolList(info.draftMode);
  check(list.length===expected.length&&expected.every(t=>list.includes(t.name)),'Unexpected tools');
  const {files}=await call('files');
  const test=files.find(f=>f.alias==='test'&&f.default);
  check(test&&test.writable===info.draftMode,'Check the test file settings.');
  const assets=await call('assets');
  check(Array.isArray(assets.assets),'Invalid asset list');
  log('Bridge '+info.version+' · tools '+list.length+' · draftMode '+info.draftMode+' · maxConcurrent '+info.maxConcurrent+' · maxQueued '+info.maxQueued+' · files '+files.length+' · assets '+assets.assets.length);
  if(!mode)return;
  check(!info.running,'Wait until existing jobs have finished.');
  if (mode === '--parallel-read') {
    check(info.maxConcurrent >= 2, 'Set --concurrency to 2 or higher to run this test.');
    const ids = [readNode, secondNode];
    const requests = await Promise.allSettled(ids.map(nodeId => call('peek', {file:'test',nodeId})));
    const results = requests.map(async (r, i) => {
      if (r.status === 'rejected') throw r.reason;
      const report = await job('peek', {}, r.value);
      const actual = new URL(report.figmaUrl).searchParams.get('node-id')?.replace('-',':');
      check(actual === ids[i], 'Mismatched node ID in parallel read.');
      log('Node ' + actual + ' · ' + report.evidence);
      return r.value.jobId;
    });
    const done = Promise.allSettled(results);
    const sample = await call('ping').catch(() => null);
    if (sample) log('activeJobs ' + sample.activeJobs + ' · queuedJobs ' + sample.queuedJobs);
    const finished = await done;
    for (const r of finished) if (r.status === 'rejected') throw r.reason;
    check(finished[0].value !== finished[1].value, 'Duplicate job ID.');
    log('2 reads reported completed. ' + (sample?.activeJobs >= 2
      ? 'Overlapping jobs observed on the bridge.' : 'Overlap was not observed in the sample.'));
    return;
  }
  if(mode==='--read'){
    await job('who');
    const metadata=await job('peek',readNode ? {file:'test',nodeId:readNode} : {file:'test'});
    log(metadata.evidence);
    if(readNode){
      let reportedId;
      try{reportedId=new URL(metadata.figmaUrl).searchParams.get('node-id')?.replace('-',':');}catch{}
      check(reportedId===readNode,'Mismatched node ID in report.');
      log('Test node reported · '+readNode);
    }

    return;
  }
  check(test.writable,'Test file is read-only.');
  const title='Bridge 0.3 QA '+randomUUID().slice(0,8);
  log('New frame for test file · '+title);
  const frame=await job('wire',{file:'test',title,width:390,height:844,brief:'Create a welcome screen with a short heading, body text, and a Continue button in Auto Layout.'});
  const nodeId=new URL(frame.figmaUrl).searchParams.get('node-id')?.replace('-',':');
  check(/^\d+:\d+$/.test(nodeId),'Inspect the result link. Do not repeat the write.');
  log('Test frame · '+frame.figmaUrl);
  await job('peek',{file:'test',nodeId});
  const report=await job('review',{file:'test',nodeId,platform:'ios',focus:'Check text clipping, alignment, button size and spacing.'});
  log('Review · '+report.evidence);
  log('Inspect the linked frame and check that its layers are editable.');
}
if(fileURLToPath(import.meta.url)===process.argv[1]){
  try{
    check(process.argv.length<=5,'node verify.mjs [--read [NODE_ID] | --parallel-read NODE_A NODE_B | --test-write]');
    const config=JSON.parse(readFileSync(new URL('./local.config.json', import.meta.url),'utf8'));
    await verify(transport(config),process.argv[2],{readNode:process.argv[3],secondNode:process.argv[4]});
  }catch(e){console.error(e instanceof Stop?e.message:'Check the local MCP service. Inspect the file before any new writes.');process.exitCode=1;}
}
