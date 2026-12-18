import {fileURLToPath} from 'node:url';
import {collectEvidence, evidenceLines, unverifiedImage} from './evidence.mjs';

// The operator selects a rubric before exporting the task. Nothing in a
// comment can select another task, widen this rubric, or dispatch a tool.
const writes = ['draft','wire','revise','edit','flow','component','tokens','proto','place'];
const checks = new Set([...writes,'ping','files','assets','who','peek','review','handoff','stat','jobs',
  'queue','serialization','preservation','png','playback','variants','fill']);
const labels = {PASS:'통과', PARTIAL:'부분', FAIL:'실패', UNVERIFIED:'미검증'};
const statuses = new Map(Object.entries(labels).map(([k,v])=>[v,k]));
const identifier = k => typeof k==='string' && /^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(k) && !(k in Object.prototype);
const token = s => typeof s==='string' && s.length>0 && s.length<=160 && !/\s/.test(s);
const node = /^(?:0|[1-9]\d{0,17}):(?:0|[1-9]\d{0,17})$/;
const list = (xs, valid) => Array.isArray(xs) && xs.length<=32 && xs.every(valid) &&
  new Set(xs.map(x=>x.toLowerCase())).size===xs.length;
function requireInput(cond) { if(!cond)throw Error('Invalid QA input'); }

function normalize(body) {
  return evidenceLines(body).map(line=>line.replace(
    /^(QA_CHECK\s+\w+\s*\|\s*)(PASS|PARTIAL|FAIL|UNVERIFIED)(\s*\|)/,
    (_,prefix,status,separator)=>prefix+labels[status]+separator
  )).join('\n');
}

// A fresh complete record must stand on its own. Older fragments can still
// contribute to reported coverage through collectEvidence.
function closingRecord(body,role,phase,keys,ids) {
  const lines=body.split('\n').filter(Boolean);
  const end=lines.at(-1);
  if(end!=='QA_END '+role+' '+phase+' SAFE' || lines.filter(s=>/^QA_END\b/i.test(s)).length!==1)return null;
  const rows=[], nodes={}, used=new Set();
  let idLine=false;
  for(const line of lines.slice(0,-1)){
    if(!/^QA_/i.test(line))continue;
    if(/^QA_ID\s+/.test(line)){
      if(idLine||!ids.length)return null;
      idLine=true;
      for(const part of line.split(/\s+/).slice(1)){
        const [k,v,...extra]=part.split('=');
        if(extra.length||!ids.includes(k)||!node.test(v)||Object.hasOwn(nodes,k))return null;
        nodes[k]=v;
      }
      continue;
    }
    const row=line.match(/^QA_CHECK\s+(\w+)\s*\|\s*(통과|부분|실패|미검증)\s*\|\s*(.{1,700})$/u);
    if(!row||!keys.includes(row[1])||used.has(row[1])||!row[3].trim()||row[3].trim()==='-')return null;
    used.add(row[1]);
    rows.push({key:row[1],status:row[2],evidence:row[3].trim()});
  }
  if(used.size!==keys.length||Object.keys(nodes).length!==ids.length)return null;
  return {complete:true,safe:true,nodes,rows,missing:[]};
}

export function regrade({taskId,agentId,role,phase,status,checks:keys,ids=[],comments}) {
  requireInput(token(taskId)&&token(agentId)&&identifier(role)&&identifier(phase)&&token(status));
  requireInput(list(keys,k=>checks.has(k))&&keys.length>0&&list(ids,identifier));
  requireInput(Array.isArray(comments)&&comments.length<=500);
  const own=[];
  const failedWrites=new Set();
  let uncertain=false,uploadHold=false,visualHold=false;
  for(const c of comments){
    requireInput(c?.issueId===taskId);
    if(c.authorAgentId!==agentId)continue;
    requireInput(typeof c.body==='string' && c.body.length<=100000);
    const body=normalize(c.body);
    const createdAt=typeof c.createdAt==='string' && /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(c.createdAt)?c.createdAt:'';
    // English safety markers supplement the shared collector's checks.
    if(/\b(?:unknown\s+outcome|write\s+(?:failed|cancelled|timed\s+out))\b/i.test(body))uncertain=true;
    // An earlier transport or image warning survives a later PASS or SAFE.
    // Recognize JSON as well as field=value and escaped Markdown.
    if(/\b(?:post[_ -]unconfirmed|before[_ -]post)\b|전송\s*전\s*(?:차단|중단)|전송\s*후\s*(?:결과\s*)?(?:불명|미확인)/i.test(body))uploadHold=true;
    if(unverifiedImage(body))visualHold=true;
    for(const [,k] of body.matchAll(/^QA_CHECK\s+(\w+)\s*\|\s*실패\s*\|/gm)){
      if(writes.includes(k))failedWrites.add(k);
    }
    own.push({authorAgentId:agentId,createdAt,body});
  }
  const report=collectEvidence(role,phase,own,agentId,{
    keys,ids,writeKeys:writes,
    parseProof:(r,p,body)=>closingRecord(body,r,p,keys,ids)
  });
  const rows=keys.map(key=>{
    const row=report?.rows.find(r=>r.key===key);
    const reported=statuses.get(row?.status)??'MISSING';
    return {key,reported:failedWrites.has(key)&&reported==='PASS'?'PARTIAL':reported,source:row?.source??null};
  });
  const totals={PASS:0,PARTIAL:0,FAIL:0,UNVERIFIED:0,MISSING:0};
  for(const row of rows)totals[row.reported]++;
  const reasons=[];
  if(status!=='done')reasons.push('task_not_done');
  if(!own.length)reasons.push('no_author_comments');
  if(!report?.complete)reasons.push('incomplete_closing_record');
  if(uncertain||report?.stop||failedWrites.size)reasons.push('stop_or_conflict');
  if(uploadHold)reasons.push('upload_incomplete');
  if(visualHold)reasons.push('visual_unverified');
  if(report?.issues.length&&report?.complete&&!report.stop)reasons.push('evidence_warning');
  if(totals.PASS!==keys.length)reasons.push('checks_pending');
  const hold=reasons.length>0||!report?.safe;
  // No free-form evidence, IDs, links, logs, or exception details are echoed.
  return {decision:hold?'needs_review':'reported_complete',automaticRelease:false,
    reasons,comments:own.length,retained:report?.retained??[],totals,rows};
}

async function readInput(){
  requireInput(process.argv.length===2);
  const chunks=[];
  let size=0;
  for await(const chunk of process.stdin){
    size+=chunk.length;
    requireInput(size<=4*1024*1024);
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  try{
    const result=regrade(await readInput());
    console.log(JSON.stringify(result,null,2));
    if(result.decision==='needs_review')process.exitCode=2;
  } catch {
    console.error('Invalid input. Use node qa/regrade.mjs < report-input.json and check qa/README.md.');
    process.exitCode=1;
  }
}
