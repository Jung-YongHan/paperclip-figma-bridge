import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {regrade} from './regrade.mjs';

const closing='QA_END Designer trial SAFE';
const first='QA_ID Card=1:2\nQA_CHECK peek | PASS | one frame';
const final=first+'\nQA_CHECK place | PASS | image checked\n'+closing;
const input=(...bodies)=>({
  role:'Designer',phase:'trial',taskId:'item',agentId:'author',status:'done',
  checks:['peek','place'],ids:['Card'],
  comments:bodies.map((body,i)=>({issueId:'item',authorAgentId:'author',
    createdAt:new Date(1000*i).toISOString(),body}))
});
const cli=payload=>spawnSync(process.execPath,[fileURLToPath(new URL('./regrade.mjs',import.meta.url))],
  {input:payload,encoding:'utf8',timeout:10000});

test('one complete closing record is a report, never an authorization',()=>{
  const r=regrade(input(final));
  assert.equal(r.decision,'reported_complete');
  assert.equal(r.automaticRelease,false);
  assert.equal(r.totals.PASS,2);
  assert.equal(r.rows[0].source,1);
});
test('supplements keep older evidence without combining signatures',()=>{
  const d=input(first,'QA_CHECK place | PASS | observed\n'+closing);
  d.comments.reverse();
  const r=regrade(d);
  assert.equal(r.decision,'needs_review');
  assert.equal(r.totals.PASS,2);
  assert.deepEqual(r.retained,['peek']);
  assert.deepEqual(r.rows.map(row=>row.source),[1,2]);
});
test('escaped Markdown, HTML and translated statuses are recognized',()=>{
  const r=regrade(input('**QA\\_CHECK peek \\| 통과 \\| 측정**<br>QA\\_CHECK place &#124; PARTIAL &#124; partial image'));
  assert.equal(r.totals.PASS,1);
  assert.equal(r.totals.PARTIAL,1);
  assert.equal(r.decision,'needs_review');
});
test('a newer partial row supersedes its own pass, preserving unrelated results',()=>{
  const r=regrade(input(final,'QA_CHECK place | PARTIAL | incomplete'));
  assert.deepEqual(r.retained,['peek']);
  assert.deepEqual(r.rows.map(row=>row.reported),['PASS','PARTIAL']);
  assert.equal(r.decision,'needs_review');
});
test('STOP, uncertainty and failed writes survive subsequent success',()=>{
  for(const body of ['QA_END Designer trial STOP','outcomeUnknown: true',
    'outcome_unknown','unresolvedWrites=10','QA_CHECK place | FAIL | submission failed']){
    const r=regrade(input(body,final));
    assert.equal(r.decision,'needs_review',body);
  }
  assert.equal(regrade(input('outcomeUnknown: false',final)).decision,'reported_complete');
});
test('conflicting node declarations and duplicate rows cannot sign off',()=>{
  const conflict=regrade(input('QA_ID Card=5:9',final));
  assert.equal(conflict.decision,'needs_review');
  assert.equal(conflict.totals.PASS,0);
  assert.equal(regrade(input('QA_CHECK place | PASS | valid\n'+final)).decision,'needs_review');
});
test('missing time, tied timestamps, blocked task or wrong role prevent signoff',()=>{
  const d=input('working',final);
  d.comments[0].createdAt=d.comments[1].createdAt;
  assert.equal(regrade(d).decision,'needs_review');
  delete d.comments[0].createdAt;
  assert.equal(regrade(d).decision,'needs_review');
  assert.equal(regrade({...input(final),status:'blocked'}).decision,'needs_review');
  assert.equal(regrade({...input(final),role:'Reviewer'}).decision,'needs_review');
});
test('ignores unrelated authors and rejects mixed tasks or an injected rubric',()=>{
  const d=input(final);
  d.comments[0].authorAgentId='someone';
  assert.equal(regrade(d).totals.MISSING,2);
  d.comments[0].issueId='other';
  assert.throws(()=>regrade(d));
  for(const override of [{checks:['unknown']},{checks:[]},{ids:['Card','card']},{ids:['constructor']}]){
    assert.throws(()=>regrade({...input(final),...override}));
  }
});
test('command prints bounded summaries without inputs, logs or identifiers',()=>{
  const secret='private-text.example';
  const d=input(final.replace('one frame',secret));
  const r=cli(JSON.stringify(d));
  assert.equal(r.status,0,r.stderr);
  assert.equal(JSON.parse(r.stdout).decision,'reported_complete');
  assert.doesNotMatch(r.stdout+r.stderr,/private-text|author|Designer|Card|1:2|item/);
  const held=cli(JSON.stringify(input(first)));
  assert.equal(held.status,2,held.stderr);
  assert.equal(JSON.parse(held.stdout).totals.MISSING,1);
  const error=cli(secret);
  assert.equal(error.status,1);
  assert.ok(!(error.stdout+error.stderr).includes(secret));
});

test('table rows and ID conflict across a later declaration are recognized',()=>{
  const d=input('| QA_CHECK | peek | PASS | Card=2:3 |',final);
  const r=regrade(d);
  assert.ok(r.reasons.includes('stop_or_conflict'));
  assert.equal(r.rows[1].reported,'PARTIAL');
  assert.equal(r.totals.PASS,0);
  const table=regrade(input('| QA_CHECK | peek | PASS | one frame |'));
  assert.equal(table.totals.PASS,1);
});

test('a later SAFE cannot turn an ambiguous upload or missing visual check into a pass',()=>{
  for(const [marker,why] of [
    ['uploadPhase=post_unconfirmed','upload_incomplete'],
    ['업로드 단계 "uploadPhase": "before_post"','upload_incomplete'],
    ['전송 전 차단','upload_incomplete'],
    ['visualCheck=unverified','visual_unverified'],
    ['{"visualCheck":"unverified"}','visual_unverified'],
    ['시각 검수 미검증','visual_unverified'],
    ['IMAGE\\_VIEW\\_UNVERIFIED','visual_unverified']
  ]){
    for(const language of ['PASS','통과']){
      const claimed=final.replace('image checked',marker).replaceAll('PASS',language);
      for(const comments of [[claimed],[claimed,final]]){
        const r=regrade(input(...comments));
        assert.equal(r.decision,'needs_review',marker);
        assert.ok(r.reasons.includes(why),marker);
        assert.deepEqual(r.rows.map(row=>row.reported),['PASS','PARTIAL'],marker);
      }
    }
  }
});

test('duplicate write failures in mixed Markdown and English/Korean stay blocked',()=>{
  const d=input('QA_CHECK place | FAIL | blocked\n| QA_CHECK | place | 통과 | done |',final);
  const r=regrade(d);
  assert.equal(r.decision,'needs_review');
  assert.ok(r.reasons.includes('stop_or_conflict'));
  assert.equal(r.rows[1].reported,'PARTIAL');
});
test('clean placement with confirmed visuals and zero unresolved writes may stand',()=>{
  const r=regrade(input(final.replace('image checked','uploadPhase=placed visualCheck=reported_full unresolvedWrites=0')));
  assert.equal(r.decision,'reported_complete');
});
