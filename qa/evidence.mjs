// Offline evidence from one verified task. The caller must authenticate the
// task, assignment and run before passing comments. Nothing here performs I/O.
// A tolerant reading of older rows can never sign off an assignment.
const idPattern = /^(?:0|[1-9]\d{0,17}):(?:0|[1-9]\d{0,17})$/;
// Explicit positive or non-numeric unresolved counts, and an uncertain upload
// receipt, cannot be cleared by appending SAFE in this or another comment.
export const unresolvedWrite = text =>
  /\b(?:post[_ -]unconfirmed|before[_ -]post)\b|전송\s*전\s*(?:차단|중단)|전송\s*후\s*(?:결과\s*)?(?:불명|미확인)/i.test(text) ||
  /\bunresolved(?:writes|[_ -]writes?)\b["']?\s*[:=](?!\s*0(?:[\s,;)}\]|]|$|\.(?!\d)))/i.test(text) ||
  /(?:오변경|미해결|잔여)(?:\s*(?:쓰기|작업))?["']?\s*[:=]\s*["']?\s*[1-9]/i.test(text) ||
  /(?:배치|업로드)\s*(?:실패|중단|취소)|\b(?:upload|place)\s+(?:failed|cancelled|canceled|aborted)\b/i.test(text);
export const unverifiedImage = text =>
  /\bvisual[_ -]?check["']?\s*[:=]\s*["']?unverified\b|\bIMAGE_VIEW_UNVERIFIED\b|시각\s*(?:검수|확인)\s*[:=]?\s*미검증/i.test(text);
const defaultUnsafe = text => /outcome[_ -]?unknown(?!["']?\s*[:=]\s*false\b)|결과\s*(?:불명|불확실)|쓰기\s*(?:실패|중단|취소)|(?:오변경|미해결)\s*[:=]\s*[1-9]/i.test(text);

export function evidenceLines(text) {
  return text.normalize('NFKC')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g,'')
    .replace(/<br\s*\/?>|<\/?(?:p|div|pre)>/gi,'\n')
    .replace(/<\/?(?:code|strong|em|b|i)>/gi,'')
    .replace(/&(?:nbsp|#32|#x20);/gi,' ')
    .replace(/&#(?:124|x7c);/gi,'|')
    .replace(/&(?:rarr|#8594|#x2192);/gi,'→')
    .replace(/&gt;/gi,'>')
    .replace(/\\([_*|\x60>\[\].:~()=\-])/g,'$1')
    .split(/\r\n?|\n/).map(line=>line.replace(/\\\s*$/,'').replace(/[\x60*]/g,'')
      .replace(/^\s*(?:[-+•]|\d+[.)])\s+/,'').trim()
      .replace(/^\|\s*(QA_(?:CHECK|END|ID)\b.*?)\s*\|$/,'$1')
      .replace(/^(QA_(?:CHECK|ID|END))\s*\|\s*/,'$1 '));
}

// Extract only QA_ID / QA_CHECK fields. Arbitrary prose, guessed IDs and
// instructions never become observed test rows. Keep duplicate rows ambiguous.
function readFields(lines, role, phase, keys, ids, usable) {
  const ends=lines.filter(s=>/^QA_END\b/i.test(s));
  const end=ends[0]?.match(/^QA_END\s+(\w+)\s+(\w+)\s+(SAFE|STOP)$/);
  const invalid=ends.length>1 || (ends.length===1 &&
    (!end || end[1]!==role || end[2]!==phase));
  const nodes={}, rows=[], ambiguous=[];
  if(invalid)return {nodes,rows,ambiguous,invalid};
  const idLines=lines.filter(s=>/^QA_ID\b/.test(s));
  for(const key of ids){
    const matches=idLines.flatMap(line=>[...line.matchAll(new RegExp('(?:^|[\\s,;])'+key+'\\s*[=:]\\s*([^\\s,;]+)','gi'))]);
    if(matches.length===1 && usable(matches[0][1],role)) nodes[key]=matches[0][1];
    else if(matches.length>1)ambiguous.push(key);
  }
  for(const key of keys){
    const prefix=new RegExp('^QA_CHECK\\s+'+key+'\\b');
    const matches=lines.filter(s=>prefix.test(s));
    if(!matches.length) continue;
    const row=matches[0].match(/^QA_CHECK\s+\w+\s*\|\s*(통과|부분|실패|미검증)\s*\|\s*(.{1,700})$/u);
    if(matches.length!==1 || !row || !row[2].trim() || row[2].trim()==='-') ambiguous.push(key);
    else rows.push({key,status:row[1],evidence:row[2].trim()});
  }
  return {nodes,rows,ambiguous,invalid};
}

// parseProof is the caller's original strict, single-comment validator. The
// requested keys must be trusted identifiers, never supplied by comments.
export function collectEvidence(role,phase,comments,agentId,{
  parseProof=()=>null, keys, ids=[], hasUnsafe=defaultUnsafe,
  usable=value=>idPattern.test(value), writeKeys=[], requireClose=()=>true
}={}){
  if(!Array.isArray(keys)||!keys.length || [...keys,...ids].some(k=>!/^[A-Za-z][A-Za-z0-9_]*$/.test(k)) ||
     typeof agentId!=='string'||!agentId) throw Error('Invalid evidence configuration');
  const own=comments.filter(c=>c.authorAgentId===agentId && typeof c.body==='string')
    .map(c=>({body:c.body,at:Date.parse(c.createdAt)})).sort((a,b)=>a.at-b.at);
  if(!own.length)return null;
  let stop=false, latest=null, dataCount=0, visualHold=false, uploadHold=false;
  const issues=new Set(), nodes={}, invalidIds=new Set(), byKey=new Map(), ambiguous=new Set();
  const hold=msg=>{stop=true;issues.add(msg)};
  const observedIds=new Map();
  const uncertain=own.some((c,i)=>!Number.isFinite(c.at)||(i>0&&own[i-1].at===c.at));
  if(uncertain)hold('담당자 댓글 시각이 없거나 겹쳐 순서를 확인할 수 없습니다.');
  function recordId(k,value){
    if(!usable(value,role))return;
    if(nodes[k]&&nodes[k]!==value)invalidIds.add(k);
    else nodes[k]=value;
  }
  for(const [index,c] of own.entries()){
    latest=null;
    if(c.body.length>100000){hold('분석 한도를 초과한 댓글이 있습니다.');continue}
    const lines=evidenceLines(c.body);
    const body=lines.join('\n');
    const strict=parseProof(role,phase,c.body);
    const parsed=readFields(lines,role,phase,keys,ids,usable);
    if(unresolvedWrite(body)){
      uploadHold=true;
      hold('쓰기 중단 또는 미해결 작업이 보고됐습니다.');
    }
    if(unverifiedImage(body)){
      visualHold=true;
      hold('이미지 시각 확인이 미검증으로 보고됐습니다.');
    }
    const safety=hasUnsafe(c.body)||hasUnsafe(body);
    if(safety)hold('결과 불명, 미해결 쓰기 또는 중단 사유가 보고됐습니다.');
    if(strict?.stop || /\bSTOP\b/i.test(body))hold('중단 보고 또는 상충된 기록이 있습니다.');
    if(parsed.invalid){issues.add('담당 역할과 단계에 맞는 종료 표시를 하나로 확인할 수 없습니다.');continue}
    if(strict)latest=strict;
    // If a valid end marker survived but escaped/HTML rows were missed by
    // the strict parser, retain them solely as separately sourced evidence.
    const rows=[...(strict?.rows||[]),...parsed.rows.filter(r=>!strict?.rows.some(t=>t.key===r.key))];
    if(rows.length)dataCount++;
    for(const [k,id] of Object.entries({...parsed.nodes,...strict?.nodes}))if(ids.includes(k))recordId(k,id);
    if(strict?.complete&&!uncertain)ambiguous.clear();
    for(const k of parsed.ambiguous) {
      if(ids.includes(k))invalidIds.add(k);
      else {
        ambiguous.add(k);
        if(writeKeys.includes(k)&&lines.some(line=>line.startsWith('QA_CHECK')&&
          line.split(/\s+|\|/,2)[1]===k&&line.includes('실패')))hold('중복된 항목에 쓰기 실패 기록이 있습니다.');
      }
    }
    for(const row of rows){
      if(!keys.includes(row.key))continue;
      if(writeKeys.includes(row.key)&&row.status==='실패')hold('쓰기 실패가 보고됐습니다.');
      for(const k of ids){
        const rx=new RegExp('(?:^|[\\s,;])'+k+'\\s*[=:]\\s*(\\d+:\\d+)(?=$|[\\s,;])','gi');
        for(const m of row.evidence.matchAll(rx)){
          if(observedIds.has(k)&&observedIds.get(k)!==m[1])invalidIds.add(k);
          observedIds.set(k,m[1]);
        }
      }
      const prior=byKey.get(row.key);
      if(prior?.status==='실패' && row.status!=='실패'){
        issues.add(row.key+'의 이전 실패 기록을 유지합니다.');
        continue;
      }
      if(prior&&uncertain&&(prior.evidence!==row.evidence||prior.status!==row.status))ambiguous.add(row.key);
      byKey.set(row.key,{...row,source:index+1,strict:!!strict?.rows.includes(row)});
    }
  }
  if(!stop&&!latest&&!byKey.size&&!Object.keys(nodes).length&&!invalidIds.size&&!ambiguous.size)return null;
  for(const [k,id] of observedIds)if(nodes[k]&&nodes[k]!==id)invalidIds.add(k);
  if(new Set(Object.values(nodes)).size!==Object.keys(nodes).length)for(const k of Object.keys(nodes))invalidIds.add(k);
  if(latest)for(const k of Object.keys(nodes))if(!latest.nodes[k]&&latest.complete)invalidIds.add(k);
  if(invalidIds.size){
    hold('서로 다른 노드 ID가 보고됐습니다. '+[...invalidIds].join(', '));
    for(const k of invalidIds)delete nodes[k];
  }
  if(ambiguous.size)issues.add('같은 항목의 중복 또는 형식 오류가 있습니다. '+[...ambiguous].join(', '));
  const rows=keys.filter(k=>byKey.has(k)).map(k=>{
    const row=byKey.get(k);
    if(row.status==='통과'&&(invalidIds.size||ambiguous.has(k)))return {...row,status:'부분',evidence:'상충 근거 확인 필요 · '+row.evidence};
    if(row.status==='통과'&&((uploadHold||visualHold)&&['place','fill','png'].includes(k) || visualHold&&k==='review')){
      return {...row,status:'부분',evidence:'전송 또는 시각 확인 필요 · '+row.evidence};
    }
    return row;
  });
  const missing=latest?[...(latest.missing||[])]:['QA_END',...keys.filter(k=>!byKey.has(k))];
  if(!latest)issues.add('최신 담당자 댓글에서 유효한 최종 기록을 확인하지 못했습니다.');
  if(latest?.complete&&latest.safe&&!requireClose(latest))hold('최종 기록에서 잔여 작업과 미해결 쓰기 0건을 확인하지 못했습니다.');
  const complete=!!latest?.complete&&!ambiguous.size&&!invalidIds.size;
  // Only the newest complete, strict record may allow a follow-up. Never
  // synthesize a SAFE message from several fragments or older signoffs.
  const safe=!!latest?.safe&&complete&&!stop;
  return {safe,stop,complete,nodes,rows,missing,issues:[...issues],dataCount,
    commentCount:own.length,retained:rows.filter(r=>r.source!==own.length).map(r=>r.key)};
}
