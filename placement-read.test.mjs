import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {guardedRead,readArgs,readObserver,validatePage,verifyRead} from './placement-read.mjs';

const cfg={fileUrl:'https://www.figma.com/design/Example112233/File'};
const page={pageId:'0:1',ids:['1:2']};
const hash='ff'.repeat(20);
const expected=readArgs(cfg);
const name='mcp_figma_use_figma';
const session='7bff2358-93b2-4140-be6f-11cdaed6bfaf';
test('bounded read arguments and inventories reject ambiguous identifiers',()=>{
  for(const target of ['2:1','9'.repeat(18)+':'+'1'.repeat(18)]){
    for(const p of [undefined,page])assert.ok(readArgs(cfg,target,p).code.length<=512);
  }
  for(const ids of [['1:2','1:2'],['0:1'],['invalid'],Array.from({length:513},(_,i)=>'2:'+i)])assert.throws(()=>validatePage({...page,ids}));
  assert.throws(()=>readArgs(cfg,'1:2";throw Error()'));
  const r={pageId:'0:1',nodeId:'2:3',imageHash:hash};
  assert.equal(verifyRead(r,'2:3',null,'0:1',hash),'2:3');
  for(const change of [{nodeId:'2:4'},{imageHash:null},{pageId:'1:2'}])assert.throws(()=>verifyRead({...r,...change},'2:3',null,'0:1',hash));
});
test('only one completed exact read event may supply evidence',()=>{
  const t={name,parameters:{...expected,toolSummary:'Read'},output:JSON.stringify(page)};
  function observe(changes={},times=1,ok=true,answer='CHECKED'){
    const r=readObserver('figma',expected);
    const tool_info={...t,...changes};
    for(let i=0;i<times;i++)r.step({tool_info,tool_name:tool_info.name,state:'DONE'});
    return r.finish(ok,answer).verified;
  }
  assert.deepEqual(observe(),page);
  for(const change of [{name:'mcp_other_use_figma'},{error:true},{output:{error:true,result:page}},
    {output:[page,page]},{output:{...page,status:'failed'}},{parameters:{...expected,extra:true}},
    {parameters:{...expected,code:expected.code+'…'}},{parameters:{...expected,fileKey:'AnotherKey'}}])assert.equal(observe(change),undefined);
  for(const a of [[0],[2],[1,false],[1,true,'STOP'],[1,true,{}]])assert.equal(observe({},...a),undefined);
});
test('hook refuses changed code and a second call, requires matching session and cleans private scope',{skip:process.platform==='win32'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),"verify 'work-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const signal=new AbortController().signal;
  let returned=session;
  const runner=async(_prompt,_cfg,_op,_signal,{cwd})=>{
    const command=JSON.parse(readFileSync(join(cwd,'.agents/hooks.json'))).placement.PreToolUse[0].hooks[0].command;
    const check=(args,root=session)=>{
      const input=JSON.stringify({cwd,hookEventName:'PreToolUse',conversationId:session,rootConversationId:root,toolCall:{name,args}});
      return JSON.parse(spawnSync('/bin/sh',['-c',command],{input,encoding:'utf8'}).stdout).decision;
    };
    assert.equal(check({...expected,code:'other'}),'deny');
    assert.equal(check(expected,'other'),'deny');
    assert.equal(check({...expected,toolSummary:'Inspect'}),'allow');
    assert.equal(check(expected),'deny');
    return {verified:page,session:returned};
  };
  assert.deepEqual(await guardedRead(runner,cfg,signal,dir),page);
  returned='different';
  await assert.rejects(guardedRead(runner,cfg,signal,dir));
  await assert.rejects(guardedRead(runner,cfg,AbortSignal.abort(),dir));
  assert.deepEqual(readdirSync(dir),[]);
});

test('placement prompts include the CLI summary without changing the guarded MCP query',{skip:process.platform==='win32'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'placement-summary-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for(const [id,baseline] of [[undefined,undefined],['2:3',page],['2:4',undefined]]){
    let checked=false;
    const runner=async(prompt,_cfg,_op,_signal,{cwd})=>{
      const {toolSummary,...args}=JSON.parse(prompt.split('\n').at(-1));
      assert.match(toolSummary,/placement/);
      assert.deepEqual(args,readArgs(cfg,id,baseline));
      assert.deepEqual(JSON.parse(readFileSync(join(cwd,'.agents/scope.json'))).expected,args);
      checked=true;
      return {};
    };
    await assert.rejects(guardedRead(runner,cfg,new AbortController().signal,dir,id,baseline),/Invalid placement read/);
    assert.equal(checked,true);
  }
});
