import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expected, isWrite, toolList, validate } from './actions.mjs';

test('jobs is a local read with optional, bounded integer pagination', () => {
  const jobs=toolList(false).find(t=>t.name==='jobs');
  assert.equal(isWrite('jobs'),false);
  assert.equal(jobs.annotations.openWorldHint,false);
  assert.equal(jobs.annotations.readOnlyHint,true);
  assert.equal(Object.hasOwn(expected,'jobs'),false);
  for(const args of [{},{offset:0},{limit:1},{offset:Number.MAX_SAFE_INTEGER,limit:100}])
    assert.equal(validate('jobs',args,false),args);
  for(const args of [{limit:0},{limit:101},{limit:1.2},{limit:'2'},{offset:-1},{offset:1.2},
    {offset:Number.MAX_SAFE_INTEGER+1},{offset:null},{offset:NaN},{offset:Infinity},{file:'test'}])
    assert.throws(()=>validate('jobs',args,true));
});

test('peek and review permit up to twelve distinct section IDs for a named target', () => {
  const nodeId='12:1';
  const sections=Array.from({length:12},(_,i)=>'12:'+(i+2));
  assert.deepEqual(validate('peek',{},false),{});
  for(const op of ['peek','review']){
    const schema=toolList(false).find(t=>t.name===op).inputSchema.properties.sections;
    assert.equal(schema.uniqueItems,true);
    assert.equal(schema.maxItems,12);
    for(const args of [{nodeId},{nodeId,sections:[sections[0]]},{nodeId,sections}])
      assert.equal(validate(op,args,false),args);
    assert.throws(()=>validate(op,{sections},false));
    for(const invalid of [[],[...sections,'12:14'],[nodeId],['12:2','12:2'],['12-2'],['12:2',null],'12:2',{}])
      assert.throws(()=>validate(op,{nodeId,sections:invalid},false));
  }
  assert.throws(()=>validate('handoff',{nodeId,sections},false));
  assert.throws(()=>validate('review',{nodeId,sections,compareId:nodeId},false));
  assert.deepEqual(expected.peek,[['get_metadata']]);
  assert.deepEqual(expected.review,[['get_screenshot'],['get_metadata','get_design_context']]);
});

test('flow accepts both untyped steps and explicit step and edge kinds', () => {
  const title='Account setup';
  const steps=['start','step','decision','exception','end'].map((kind,i)=>({id:'s'+i,label:kind,kind}));
  const edges=[{from:'s0',to:'s1',kind:'forward'},{from:'s1',to:'s2'},
    {from:'s2',to:'s3',kind:'exception'},{from:'s3',to:'s1',kind:'return'},{from:'s2',to:'s4'}];
  for(const args of [{title,steps:[{id:'a',label:'A'}]},{title,steps,edges}])
    assert.equal(validate('flow',args,true),args);
  for(const kind of ['forward','other','',null])
    assert.throws(()=>validate('flow',{title,steps:[{id:'a',label:'A',kind}]},true));
  for(const kind of ['decision','other','',null])
    assert.throws(()=>validate('flow',{title,steps,edges:[{from:'s0',to:'s1',kind}]},true));
  assert.throws(()=>validate('flow',{title,steps,edges:[{from:'s3',to:'missing',kind:'return'}]},true));
});

test('brief length follows JSON Schema code points and reports only field and counts', () => {
  const brief='🔎'.repeat(2399)+'가';
  for(const op of ['draft','wire','revise']){
    const args=op==='revise'?{title:'Update',nodeId:'12:1',brief}:{title:'Screen',width:390,height:844,brief};
    assert.equal(validate(op,args,true),args);
    assert.throws(()=>validate(op,{...args,brief:brief+'!'},true),
      {message:op+'.brief has 2401 characters. Minimum 1, maximum 2400.'});
    assert.throws(()=>validate(op,{...args,brief:''},true),
      {message:op+'.brief has 0 characters. Minimum 1, maximum 2400.'});
  }
});

test('nested field and array length errors omit private keys and values', () => {
  const title='Private title';
  assert.throws(()=>validate('flow',{title,steps:[{id:'a',label:'A'},{id:'b',label:'z'.repeat(101)}]},true),
    {message:'flow.steps[1].label has 101 characters. Minimum 1, maximum 100.'});
  assert.throws(()=>validate('review',{nodeId:'12:1',focus:'z'.repeat(601)},false),
    {message:'review.focus has 601 characters. Minimum 1, maximum 600.'});
  assert.throws(()=>validate('peek',{nodeId:'12:1',sections:Array(13).fill('12:2')},false),
    {message:'peek.sections has 13 items. Minimum 1, maximum 12.'});
  assert.throws(()=>validate('peek',{privateKey:'privateValue'},false),err=>!err.message.includes('private'));
});
