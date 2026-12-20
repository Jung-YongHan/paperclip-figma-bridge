import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { toolList, validate } from './actions.mjs';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

export const VERSION = '0.5.0';
const usage = 'node verify.mjs [--read [NODE_ID] | --parallel-read NODE_A NODE_B | --inspect FILE NODE_ID [SECTION_ID ...] | --inspect-brief FILE NODE_ID [SECTION_ID ...] | --review-brief FILE NODE_ID [SECTION_ID ...] | --test-write]';
const nodePattern = /^\d{1,18}:\d{1,18}$/;
export class Stop extends Error {}
// Report evidence is free-form text. Do not print links, credentials or terminal controls.
export function diagnostic(text, figmaUrl) {
  let key;
  try { key = new URL(figmaUrl).pathname.split('/')[2]; } catch {}
  if (key && /^[A-Za-z0-9]{6,128}$/.test(key)) text = text.replaceAll(key, '[redacted]');
  return text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
    .replace(/(?:https?|file):\/\/\S+/gi, '[link]')
    .replace(/(?:^|\s)(?:~?\/|[a-z]:\\)\S+/gi, ' [path]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/\b(?:Bearer\s+|(?:\w*token|api[_-]?key|secret|password)\s*[=:]\s*)\S+/gi,'[credential]')
    .replace(/\b(?:figd_|ya29\.|gh[opsru]_|sk-)[\w.-]+|[a-f0-9]{64}/gi,'[credential]');
}

function nodeOf(report) {
  try { return new URL(report.figmaUrl).searchParams.get('node-id')?.replace('-', ':'); } catch {}
}

// Report counters only. Never print arbitrary diagnostic keys, paths or artifacts.
function recoveryCounts(recovery) {
  const counts = ['matched','files','metadata','images','viewed','rejected']
    .filter(key => Number.isSafeInteger(recovery?.[key]) && recovery[key] >= 0)
    .map(key => key+'='+recovery[key]);
  return counts.length ? 'recovery '+counts.join(' ') : '';
}

// Brief mode is suitable for sharing with a maintainer. Only emit fixed
// vocabulary, counters, and numeric IDs already in the user's request.
const detailTools = new Set(['get_metadata','get_design_context','get_screenshot','viewer']);
const detailSources = new Set(['notice','media','step_text','step_png','step_media','step_result','inline','viewer','unknown']);
const detailReasons = new Set(['decoded','truncated','marker_mismatch','unsupported_media','unsupported_layout',
  'step_mismatch','session_mismatch','missing','denied','unsafe','stale','too_large','changed','unreadable',
  'invalid_payload','limit','viewed','no_view','no_observation','view_failed','url_only',
  'no_media','ambiguous_media','unsupported_name','untrusted_path','unsafe_marker','unexpected_format',
  'foreign_step','foreign_session','mixed_markers','not_png','empty_step','non_image','outside_step',
  'no_call','path_mismatch','tool_error','proof_missing','proof_mismatch','output_unrecognized',
  'viewer_timeout','unsupported_tool','bad_response','invalid_trace','unsafe_view','no_pixels',
  'output_empty','invalid_path','other_tool']);

function briefDiagnostics(name, {status, result}, {nodeId, sections=[]}, log) {
  const report = result?.report;
  const state = ['reported_completed','partial','failed','cancelled','outcome_unknown'].includes(status) ? status : 'unknown';
  const metadata = ['none','summary','complete'].includes(report?.metadata) ? report.metadata : 'unknown';
  const pixels = ['none','sections','full'].includes(report?.pixels) ? report.pixels : 'unknown';
  const checked = Array.isArray(report?.checkedSections) ? report.checkedSections : [];
  const missing = sections.filter(id=>!checked.includes(id));
  const fields = [name, state, 'metadata='+metadata];
  if (name === 'review') fields.push('pixels='+pixels);
  if (sections.length) fields.push('missing=['+missing.join(', ')+']');
  const counts = recoveryCounts(result?.recovery);
  if (counts) fields.push(counts);
  log(fields.join(' · '));
  if (!Array.isArray(result?.recoveryDetails)) return;
  const groups = new Map();
  for (const item of result.recoveryDetails) {
    if (!(item?.nodeId===nodeId || sections.includes(item?.nodeId)) ||
        !detailTools.has(item.tool) || !detailSources.has(item.source) || !detailReasons.has(item.reason)) continue;
    const key = [item.tool, item.source, item.reason].join(' · ');
    if (!groups.has(key)) groups.set(key, new Set());
    groups.get(key).add(item.nodeId);
  }
  for (const [key, ids] of groups) log('  '+key+' · ['+[...ids].join(', ')+']');
}

function diagnostics(name, {status, result}, log) {
  const report = result?.report;
  const fields = [status, report?.outcome, result?.message, recoveryCounts(result?.recovery)];
  if (name === 'review' && report?.pixels !== 'full') fields.push('Full screenshot not verified.');
  if (Array.isArray(result?.reasons)) fields.push(...result.reasons);
  if (Array.isArray(result?.warnings)) fields.push(...result.warnings);
  if (Array.isArray(result?.imageNodes)) fields.push('Available PNG nodes ' + result.imageNodes.join(', '));
  if (['none','sections','full'].includes(report?.pixels)) fields.push('pixels=' + report.pixels);
  if (['none','summary','complete'].includes(report?.metadata)) fields.push('metadata=' + report.metadata);
  for (const key of ['sectionIds', 'checkedSections']) {
    if (!Array.isArray(report?.[key])) continue;
    const ids = report[key].filter(id => typeof id === 'string' && nodePattern.test(id));
    fields.push(key + '=[' + ids.join(', ') + ']');
  }
  fields.push(report?.evidence);
  const details = fields.filter(v => typeof v === 'string' && v.length).map(v => diagnostic(v, report?.figmaUrl));
  log([name, ...new Set(details)].join(' · '));
}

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
export async function verifyCli(rpc, argv, options = {}) {
  const [mode, first, second, ...sections] = argv;
  if (['--inspect','--inspect-brief','--review-brief'].includes(mode)) return verify(rpc, mode, {...options, file:first, readNode:second, sections});
  check(!sections.length, usage);
  return verify(rpc, mode, {...options, readNode:first, secondNode:second});
}

export async function verify(rpc,mode='',{log=console.log,sleep=wait,readNode,secondNode,file,sections=[]}={}){
  check(['','--read','--parallel-read','--inspect','--inspect-brief','--review-brief','--test-write'].includes(mode),usage);
  const reviewOnly = mode === '--review-brief';
  const brief = reviewOnly || mode === '--inspect-brief';
  let target;
  if (mode === '--inspect' || brief) {
    check(typeof file === 'string' && Array.isArray(sections) && secondNode === undefined, usage);
    target = {file, nodeId:readNode, ...(sections.length ? {sections} : {})};
    try { validate('review', target, false); }
    catch { throw new Stop('Use a file alias, a target ID and up to 12 distinct section IDs excluding the target.'); }
  } else check(file === undefined && !sections.length, usage);
  if (mode === '--parallel-read') {
    check([readNode,secondNode].every(n => typeof n === 'string' && nodePattern.test(n)) &&
      readNode !== secondNode, 'Provide two distinct node IDs, for example 12:34 12:35.');
  } else check(secondNode===undefined, 'Unexpected extra argument.');
  if(!target && mode!=='--parallel-read' && readNode!==undefined)check(mode==='--read'&&typeof readNode==='string'&&nodePattern.test(readNode),'Use a node ID such as 12:34.');
  async function call(name,args={}){
    const r=await rpc('tools/call',{name,arguments:args});
    const data=JSON.parse(r.content[0].text);
    if (!brief && r.isError && typeof data.error === 'string') log(name + ' · ' + diagnostic(data.error));
    check(!r.isError,name+' failed. Check existing jobs and access permissions.');
    return data;
  }
  async function job(name,args={},started){
    const start=started || await call(name,args);
    const jobId=start.jobId;
    check(/^[a-f0-9-]{36}$/.test(jobId),'Invalid job ID');
    if (!brief) log(name+' · '+(['review','handoff'].includes(name)
      ? (/^q_[a-f0-9]{24}$/.test(start.queueRef) ? start.queueRef : 'private job') : jobId));
    for(let i=0;i<1400;i++){
      await sleep(5000);
      const r=await call('stat',{jobId});
      check(r.operation===name&&r.jobId===jobId,'Mismatched job ID');
      if(['queued','running'].includes(r.status))continue;
      const complete = r.status === 'reported_completed' && r.result?.ok === true &&
        r.result.partial !== true && r.result.report?.outcome === 'completed' &&
        (name !== 'review' || r.result.report.pixels === 'full');
      if (brief) briefDiagnostics(name, r, target, log);
      else if (!complete || target) diagnostics(name, r, log);
      // Inspect both kinds of evidence, even when metadata could only be partially read.
      if (target) {
        if (!complete) return null;
        check(r.file === file && nodeOf(r.result.report) === readNode, 'Mismatched file or node ID.');
        return r.result.report;
      }
      check(complete, ['review','handoff'].includes(name)
        ? 'Review incomplete. Check the reported evidence and inspect the file. Do not repeat writes.'
        : name+' incomplete. Inspect the job with node probe.mjs --call stat \'{"jobId":"'+jobId+'"}\'. Do not repeat writes.');
      const recovery = recoveryCounts(r.result.recovery);
      log(name+' · reported_completed'+(recovery ? ' · '+recovery : ''));
      return r.result.report;
    }
    throw new Stop(name+' timed out. Check stat and inspect the file first.');
  }
  const init=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'bridge-local-check',version:VERSION}});
  const info=await call('ping');
  check(init.serverInfo?.name==='paperclip-figma-bridge'&&info.version===VERSION&&init.serverInfo.version===info.version,'Expected bridge version '+VERSION+'.');
  const list=(await rpc('tools/list')).tools.map(t=>t.name);
  const expected=toolList(info.draftMode);
  check(list.length===(info.draftMode ? 21 : 9)&&list.length===expected.length&&expected.every(t=>list.includes(t.name)),'Unexpected tools');
  const {files}=await call('files');
  const test=files.find(f=>f.alias==='test'&&f.default);
  check(test?test.writable===info.draftMode:!mode||!!target,'Check the test file settings.');
  const assets=await call('assets');
  check(Array.isArray(assets.assets),'Invalid asset list');
  if (!brief) log('Bridge '+info.version+' · tools '+list.length+' · draftMode '+info.draftMode+' · maxConcurrent '+info.maxConcurrent+' · maxQueued '+info.maxQueued+' · files '+files.length+' · assets '+assets.assets.length);
  if (!mode || target) {
    const jobs = await call('jobs');
    check(Number.isSafeInteger(jobs.activeJobs) && jobs.activeJobs >= 0 &&
      Number.isSafeInteger(jobs.queuedJobs) && jobs.queuedJobs >= 0 &&
      jobs.total === jobs.activeJobs + jobs.queuedJobs && Array.isArray(jobs.items), 'Invalid jobs snapshot.');
    if (!brief) log('activeJobs ' + jobs.activeJobs + ' · queuedJobs ' + jobs.queuedJobs);
    if (!mode) return;
    check(files.some(f => f.alias === file), 'Unregistered file alias. Check node probe.mjs --call files.');
    log(brief ? (reviewOnly ? 'Review ' : 'Inspect ')+VERSION+' · target='+readNode : 'Inspect · '+file+' · '+readNode);
    const metadata = reviewOnly || await job('peek', target);
    const review = await job('review', target);
    check(metadata && review, brief ? 'Inspection incomplete.' : 'Inspection incomplete. Check the reported evidence and queue references.');
    if (!brief) log('Inspection reported completed · ' + file + ' · ' + readNode);
    return;
  }
  check(!info.running,'Wait until existing jobs have finished.');
  if (mode === '--parallel-read') {
    check(info.maxConcurrent >= 2, 'Set --concurrency to 2 or higher to run this test.');
    const ids = [readNode, secondNode];
    const requests = await Promise.allSettled(ids.map(nodeId => call('peek', {file:'test',nodeId})));
    const results = requests.map(async (r, i) => {
      if (r.status === 'rejected') throw r.reason;
      const report = await job('peek', {}, r.value);
      const actual = nodeOf(report);
      check(actual === ids[i], 'Mismatched node ID in parallel read.');
      log('Node ' + actual + ' · ' + diagnostic(report.evidence, report.figmaUrl));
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
    log(diagnostic(metadata.evidence, metadata.figmaUrl));
    if(readNode){
      const reportedId = nodeOf(metadata);
      check(reportedId===readNode,'Mismatched node ID in report.');
      log('Test node reported · '+readNode);
    }

    return;
  }
  check(test.writable,'Test file is read-only.');
  const title='Bridge 0.4 QA '+randomUUID().slice(0,8);
  log('New frame for test file · '+title);
  const frame=await job('wire',{file:'test',title,width:390,height:844,brief:'Create a welcome screen with a short heading, body text, and a Continue button in Auto Layout.'});
  const nodeId=nodeOf(frame);
  check(/^\d+:\d+$/.test(nodeId),'Inspect the result link. Do not repeat the write.');
  log('Test frame ID · '+nodeId);
  await job('peek',{file:'test',nodeId});
  const report=await job('review',{file:'test',nodeId,platform:'ios',focus:'Check text clipping, alignment, button size and spacing.'});
  log('Review · '+diagnostic(report.evidence, report.figmaUrl));
  log('Inspect the test frame and check that its layers are editable.');
}
if(fileURLToPath(import.meta.url)===process.argv[1]){
  try{
    const config=JSON.parse(readFileSync(new URL('./local.config.json', import.meta.url),'utf8'));
    await verifyCli(transport(config), process.argv.slice(2));
  }catch(e){console.error(e instanceof Stop?e.message:'Check the local MCP service. Inspect the file before any new writes.');process.exitCode=1;}
}
