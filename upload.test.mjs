import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync, readdirSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {PassThrough,Readable} from 'node:stream';
import {setTimeout as wait} from 'node:timers/promises';
import {ticketReader,uploadPrompt,placement,placeImage,submitOnce} from './upload.mjs';
import {runAgy,createExecutor} from './server.mjs';
import {traceReader} from './spill.mjs';
import {transport} from './verify.mjs';
import {canonicalUrl} from './files.mjs';

const fileKey='Example123abc';
const config={fileUrl:canonicalUrl('https://www.figma.com/design/'+fileKey+'/Sample'),version:1,token:'b'.repeat(64),agyPath:'/unused',port:18777};
const args={file:'test',asset:'art'},fill={...args,nodeId:'10:1',replaceFill:true};
const ticket='https://mcp.figma.com/mcp/upload/opaque-id/submit?sig=Private%2FCode&expiry=123';
const imageHash='abcd'.repeat(10);
const receipt={imageHash,placement:{nodeId:'20:1'}};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAAF0lEQVR42mOsmLWHgYGBgYGBiQEGECwAMrwB1AmqNTEAAAAASUVORK5CYII=','base64');
const digest=createHash('sha256').update(png).digest('hex');
const image={data:png,ext:'png',meta:{mime:'image/png'}};
const cwd=realpathSync.native(tmpdir());
const info=(params={},out={uploads:[{submitUrl:ticket}]},tool='upload_assets',idx=4)=>({
  step_index:idx,state:'DONE',step_type:'tool',tool_name:'call_mcp_tool',
  tool_info:{name:'call_mcp_tool',parameters:{ServerName:'Figma',ToolName:tool,
    Arguments:JSON.stringify({fileKey,...(tool==='upload_assets'?{count:1}:{}),...params})},output:typeof out==='string'?out:JSON.stringify(out)}
});
function events(steps,dir=cwd,answer={reserved:true}){
  const id=randomUUID();
  return [{event:'init',conversation_id:id,init:{cwd:dir,permission_mode:'request-review'}},
    ...steps.map(step=>({event:'step_update',step_update:{...step,conversation_id:id}})),
    {event:'result',result:{conversation_id:id,status:'SUCCESS',response:JSON.stringify(answer)}}];
}
function collect(list,a=args){
  const trace=traceReader({config,cwd,operation:'place',args:a});
  const raw=list.map(x=>JSON.stringify(x)).join('\n');
  for(let i=0;i<raw.length;i+=29)trace.write(raw.slice(i,i+29));
  return trace.finish().reservation;
}
function guarded(){
  const preflight=JSON.parse(uploadPrompt(config,fill).split('\n').find(s=>s.startsWith('{"fileKey"')));
  assert.equal(preflight.fileKey,fileKey);
  assert.match(preflight.description,/rectangle/);
  assert.deepEqual(Object.keys(preflight).sort(),['code','description','fileKey']);
  const opt={nodeIds:['10:1'],scaleMode:'FILL',currentPageId:'0:1'};
  return [info(preflight,{eligible:'10:1',pageId:'0:1'},'use_figma',2),info(opt,{uploads:[{submitUrl:ticket,targetNodeId:'10:1'}]})];
}
function make(t){
  const root=mkdtempSync(join(cwd,'asset-test-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,'work','registered-assets','art');
  mkdirSync(dir,{recursive:true,mode:0o700});
  writeFileSync(join(dir,digest+'.png'),png,{mode:0o400});
  return {root,args,cfg:config,digest,signal:new AbortController().signal,stillCurrent:()=>true,reserve:async()=>({ticket,server:"figma"}),
    review:async id=>({ok:true,report:{tools:['get_design_context','get_screenshot'],pixels:'full',metadata:'complete',figmaUrl:config.fileUrl+'?node-id='+id.replace(':','-')}})};
}
function network(status=200,data=receipt){
  const calls=[];
  function send(options,onResponse){
    const request=new EventEmitter();
    request.end=body=>{
      calls.push({options,body});
      if(status==='offline'){request.emit('error',Error(ticket));return}
      const res=Readable.from([Buffer.from(typeof data==='string'?data:JSON.stringify(data))]);
      res.complete=true;res.statusCode=status;
      onResponse(res);
    };
    return request;
  }
  return {calls,send};
}

test('signed tool output must belong to a single successful scoped invocation',()=>{
  const streamed=events([info()]);
  assert.equal(collect(streamed).ticket,ticket);
  for(const change of [
    a=>a[0].init.cwd='/other',a=>a[0].init.permission_mode='always-proceed',
    a=>a[1].step_update.conversation_id=randomUUID(),a=>a[2].result.status='FAILURE',
    a=>a[1].step_update.tool_info.parameters.ServerName='other',
    a=>a[1].step_update.tool_info.name='incorrect',a=>a[1].step_update.state='ERROR',
    a=>a[1].step_update.tool_info.isError=true,a=>a[2].result.response='{"reserved":false}',
    a=>a[2].result.response=JSON.stringify({reserved:true,submitUrl:ticket})]){
    const a=structuredClone(streamed);change(a);assert.equal(collect(a).ticket,undefined);
  }
  for(const steps of [[],[info(),info({},undefined,undefined,8)],[info({fileKey:'other'})],
   [info({nodeIds:['1:2']})],[info({count:2})],[info({target:'other'})],
   [info({},{uploads:[{submitUrl:ticket,targetNodeId:'10:1'}]})],[info({},undefined,'run_command')]]){
    assert.ok(!collect(events(steps)).ticket);
  }
  assert.equal(collect(events([],cwd,{reserved:true,uploads:[{submitUrl:ticket}]})).ticket,undefined);
});

test('typed/direct and text/CLI-wrapped results work without reading the model answer for a URL',()=>{
  const raw=JSON.stringify({uploads:[{submitUrl:ticket}]});
  for(const out of [{content:[{type:'text',text:raw}]},{structuredContent:JSON.parse(raw)},'Created At: now\nCompleted At: later\n'+raw,JSON.parse(raw)]){
    const item=info();
    item.tool_info={name:'mcp__figma__upload_assets',parameters:{fileKey,count:1},output:out};
    item.tool_name=item.tool_info.name;
    assert.equal(collect(events([item])).ticket,ticket);
  }
  for(const out of [{isError:true,uploads:[{submitUrl:ticket}]},{instructions:raw},'prefix '+raw,
    {uploads:[{submitUrl:ticket},{submitUrl:ticket}]},{uploads:[{submitUrl:ticket,fileKey:'other'}]}])
    assert.ok(!collect(events([info({},out)])).ticket);
});

test('only exact Figma upload host and unmodified one-time target, no fragments or redirects',async()=>{
  for(const bad of ['http://mcp.figma.com', 'https://figma.com.evil', 'https://mcp.figma.com@evil', 'https://user@mcp.figma.com','https://mcp.figma.com:443']){
    const s=ticket.replace('https://mcp.figma.com',bad);
    assert.ok(!collect(events([info({},{uploads:[{submitUrl:s}]})])).ticket);
  }
  for(const s of [ticket+'#bad',ticket+'%0A',ticket.split('?')[0],ticket.replace('/opaque-id/','/a/../b/'),ticket.replace('opaque-id','%2fanything'),ticket+'\n']){
    assert.throws(()=>submitOnce(s,image,null,()=>assert.fail()));
  }
  const net=network(307);
  assert.equal((await submitOnce(ticket,image,null,net.send)).status,307);
  assert.equal(net.calls.length,1);
});

test('empty rectangle preflight is read only and rejects protected or populated layers',async()=>{
  const script=JSON.parse(guarded()[0].tool_info.parameters.Arguments).code;
  const exec=new (async()=>{}).constructor('figma',script);
  const n={id:'10:1',type:'RECTANGLE',fills:[{type:'SOLID'}],parent:{type:'PAGE',id:'0:1'}};
  const check=x=>exec({getNodeByIdAsync:async id=>{assert.equal(id,n.id);return Object.freeze({...n,...x})}});
  assert.deepEqual(await check({}),{eligible:n.id,pageId:n.parent.id});
  for(const state of [{locked:true},{visible:false},{type:'TEXT'},{fills:[{type:'IMAGE'}]},{parent:{type:'INSTANCE',parent:n.parent}}])
    await assert.rejects(check(state));
});

test('replacement requires matching page, read-only code, verified target and ticket',()=>{
  assert.equal(collect(events(guarded()),fill).ticket,ticket);
  for(const edit of [a=>a.shift(),a=>a[0].tool_info.output='{}',a=>a[0].tool_info.parameters.Arguments='{}',
    a=>a[1].tool_info.output=JSON.stringify({uploads:[{submitUrl:ticket}]}),
    a=>a[1].tool_info.output=JSON.stringify({uploads:[{submitUrl:ticket,targetNodeId:'3:3'}]}),
    a=>a[1].tool_info.parameters.Arguments=JSON.stringify({count:1,fileKey,nodeIds:['10:1'],currentPageId:'1:1'})]){
    const a=guarded();edit(a);assert.ok(!collect(events(a),fill).ticket);
  }
});

test('one request with verified bytes, fixed filename, no bearer, secret or arbitrary host disclosure',async t=>{
  const net=network(),res=await placeImage({...make(t),send:net.send});
  assert.equal(res.ok,true);assert.equal(res.visualCheck,'reported_full');assert.equal(res.nodeId,'20:1');
  assert.deepEqual(res.report.tools,['upload_assets','get_design_context','get_screenshot']);
  assert.equal(net.calls.length,1);
  const {options,body}=net.calls[0];
  assert.equal(options.method,'POST');assert.equal(options.hostname,'mcp.figma.com');
  assert.equal(options.path,ticket.slice('https://mcp.figma.com'.length));
  assert.equal(options.headers['Content-Length'],body.length);
  assert.ok(!('Authorization' in options.headers));assert.equal(options.rejectUnauthorized,true);
  const bound=options.headers['Content-Type'].split('boundary=')[1];
  assert.match(body.toString('latin1'),/name="file"; filename="asset.png"/);
  assert.ok(body.subarray(body.indexOf('\r\n\r\n')+4,-Buffer.byteLength('\r\n--'+bound+'--\r\n')).equals(png));
  assert.ok(![ticket,imageHash,digest].some(s=>JSON.stringify(res).includes(s)));
});

test('no POST for missing reservation, abort, changed registry, target or digest',async t=>{
  const net=network(),a=make(t);let unchanged=true;
  for(const change of [{reserve:async()=>({ticket:'https://example.org'})},{reserve:async()=>{throw Error(ticket)}},
    {signal:AbortSignal.abort()},{digest:'a'.repeat(64)},{stillCurrent:()=>false},
    {reserve:async()=>{unchanged=false;return {ticket}},stillCurrent:()=>unchanged},
    {reserve:async()=>{rmSync(join(a.root,'work'),{recursive:true});return {ticket}}}]){
    const r=await placeImage({...a,...change,send:net.send});
    assert.equal(r.uploadPhase,'before_post');assert.equal(r.outcomeUnknown,false);
    assert.ok(!JSON.stringify(r).includes(ticket));
  }
  assert.equal(net.calls.length,0);
});

test('interrupted, redirected, conflicting or malformed placement cannot be retried or reported successful',async t=>{
  const a=make(t);
  for(const [status,body] of [['offline'],[307],[405],[500],[200,'not json'],[200,'x'.repeat(140000)],
   [200,{ok:false,...receipt}],[200,{...receipt,fileKey:'wrong'}],[200,{...receipt,nodeId:'3:4'}],[200,{imageHash}],[200,{nodeId:'3:4'}]]){
    const net=network(status,body);
    const r=await placeImage({...a,send:net.send});
    assert.equal(r.outcomeUnknown,true);assert.equal(r.uploadPhase,'post_unconfirmed');
    assert.ok(!JSON.stringify(r).includes(ticket));assert.equal(net.calls.length,1);
  }
  assert.throws(()=>placement(receipt,config,fill));
  assert.equal(placement({result:{imageHash,targetNodeId:'10:1'}},config,fill),'10:1');
});
test('post diagnostics explain the receipt rejection without disclosing its contents',async t=>{
  const cases=[
    [{imageHash},'receipt_missing_node'],
    [{nodeId:'20:1'},'receipt_missing_hash'],
    [{...receipt, nodeId:'20:2'},'receipt_multiple_nodes'],
    [{...receipt, fileKey:'private-file-key'},'receipt_scope'],
    [{...receipt, imageHash:'private-not-a-hash'},'receipt_invalid_hash'],
    [{...receipt, error:'private-untrusted-response'},'receipt_failure']
  ];
  for(const [body, expected] of cases){
    const net=network(200,body);
    const result=await placeImage({...make(t),send:net.send});
    assert.equal(result.receiptCheck,expected);
    assert.equal(result.outcomeUnknown,true);
    assert.equal(result.httpStatus,200);
    assert.equal(net.calls.length,1);
    assert.ok(!JSON.stringify(result).includes('private-'));
  }
});

test('confirmed receipt survives missing post-upload review, with warning',async t=>{
  const net=network(200,{targetNodeId:'10:1',imageHash});
  const r=await placeImage({...make(t),args:fill,send:net.send,review:async()=>{throw Error(ticket)}});
  assert.equal(r.ok,true);assert.equal(r.visualCheck,'unverified');assert.equal(r.nodeId,'10:1');
  assert.equal(net.calls.length,1);assert.ok(!JSON.stringify(r).includes(ticket));
});

test('0.4.7 loopback bridge with simulated CLI and HTTPS receives private reservation without extra writes',async t=>{
  const a=make(t),net=network(),calls=[],logs=[];
  const launch=(_bin,argv,opts)=>{
    assert.ok(argv.includes('stream-json')&&argv.includes('--sandbox'));
    assert.deepEqual(readdirSync(opts.cwd),[]);
    const proc=new EventEmitter();proc.stdout=new PassThrough();proc.stderr=new PassThrough();
    setImmediate(()=>{
      proc.stdout.end(events([info()],opts.cwd).map(row=>JSON.stringify(row)).join('\n'));
      proc.emit('close',0);
    });
    return proc;
  };
  const runner=async(p,c,n,s,opts)=>{
    calls.push(n);
    if(n==='place')return runAgy(p,c,n,s,{...opts,launch});
    assert.equal(n,'review');return a.review(opts.args.nodeId);
  };
  const local={...config};
  const srv=createExecutor(local,{drafts:true,runner,placementRead:async()=>baseline,root:a.root,uploadRequest:net.send,log:m=>logs.push(m)});
  await new Promise(r=>srv.listen(0,'127.0.0.1',r));
  t.after(async()=>{await srv.stopJobs();await new Promise(r=>srv.close(r))});
  local.port=srv.address().port;
  const rpc=transport(local);
  const call=async(name,params)=>JSON.parse((await rpc('tools/call',{name,arguments:params})).content[0].text);
  let r=await call('place',args);
  for(let i=0;i<100&&['running','queued'].includes(r.status);i++){
    await wait(10);r=await call('stat',{jobId:r.jobId});
  }
  assert.equal(r.status,'reported_completed');assert.equal(r.result.nodeId,'20:1');
  assert.deepEqual(calls,['place','review']);assert.equal(net.calls.length,1);
  assert.doesNotMatch(JSON.stringify({r,logs}),/Private%2FCode|submitUrl|opaque-id/);
});

test('discovery is not a reservation and read_file never authorizes upload',()=>{
  const discovery={step_type:'tool',step_index:0,tool_name:'list_mcp_tools',state:'DONE',tool_info:{name:'list_mcp_tools'}};
  assert.deepEqual(collect(events([discovery])),{reason:'missing_reservation'});
  assert.deepEqual(collect(events([guarded()[0]]),fill),{reason:'missing_reservation'});
  assert.equal(collect(events([discovery,...guarded()]),fill).ticket,ticket);
  const read={...discovery,tool_name:'read_file',tool_info:{name:'read_file',parameters:{Path:'private-path'}}};
  assert.deepEqual(collect(events([read,...guarded()]),fill),{reason:'unexpected_tool',toolCheck:'file_read'});
});

test('upload failures reveal only a fixed tool check and never submit bytes',async t=>{
  const a=make(t),net=network();
  for(const [code,mutate] of [
    ['event_shape',s=>s.tool_info.name='mismatch'],
    ['tool_failed',s=>s.state='ERROR'],
    ['parameters',s=>s.tool_info.parameters='bad JSON'],
    ['arguments',s=>s.tool_info.parameters.Arguments='bad JSON'],
    ['server',s=>s.tool_info.parameters.ServerName='private-server'],
    ['not_allowed',s=>s.tool_info.name=s.tool_name='other_private_tool'],
    ['file_read',s=>s.tool_info.name=s.tool_name='read_file']
  ]){
    const step=info();mutate(step);
    const reservation=collect(events([step,info({},undefined,undefined,8)]));
    assert.deepEqual(reservation,{reason:'unexpected_tool',toolCheck:code});
    const r=await placeImage({...a,reserve:async()=>reservation,send:net.send});
    assert.equal(r.uploadPhase,'before_post');
    assert.equal(r.reason,'unexpected_tool');
    assert.equal(r.outcomeUnknown,false);
    assert.equal(r.toolCheck,code);
    assert.doesNotMatch(JSON.stringify(r),/private|submitUrl|sig=|bad JSON/);
  }
  const untrusted=await placeImage({...a,reserve:async()=>({reason:'unexpected_tool',toolCheck:ticket}),send:net.send});
  assert.equal(Object.hasOwn(untrusted,'toolCheck'),false);
  assert.equal(net.calls.length,0);
});

test('replacement preflight accepts direct or wrapped tools and requires description',()=>{
  for(const prefix of ['mcp_figma_', 'mcp__figma__','wrapped']){
    const steps=guarded();
    if(prefix!=='wrapped')for(const s of steps){
      const p=s.tool_info.parameters;
      s.tool_name=s.tool_info.name=prefix+p.ToolName;
      s.tool_info.parameters=JSON.parse(p.Arguments);
    }
    assert.equal(collect(events(steps),fill).ticket,ticket);
    for(const description of [undefined,'','  ',{}]){
      const [pre,upload]=JSON.parse(JSON.stringify(steps));
      const p=pre.tool_info.parameters;
      const a=prefix==='wrapped'?JSON.parse(p.Arguments):p;
      a.description=description;
      if(prefix==='wrapped')p.Arguments=JSON.stringify(a);
      assert.deepEqual(collect(events([pre,upload]),fill),{reason:'placeholder_description'});
    }
  }
  assert.ok(!uploadPrompt(config,args).includes('getNodeByIdAsync'));
});

const actualHash=createHash('sha1').update(png).digest('hex');
const baseline={pageId:'0:1',ids:['1:1','2:1']};
const newFrame={pageId:'0:1',ids:['1:1','20:1','2:1'],nodeId:'20:1',imageHash:actualHash};
test('hash-only POST requires a unique new sibling and an independent matching image fill',async t=>{
  for(const target of [undefined,'10:1']){
    const net=network(200,{imageHash:actualHash});
    const a=make(t);
    const observed=await placeImage({...a,args:target?fill:args,send:net.send,
      reserve:async()=>({ticket,server:'figma',page:'0:1'}),
      snapshot:async()=>baseline,readback:async()=>target?{pageId:'0:1',nodeId:target,imageHash:actualHash}:newFrame});
    assert.equal(observed.uploadPhase,'placed');
    assert.equal(observed.nodeId,target||'20:1');
    assert.equal(observed.placementProof,'post_and_readback');
    assert.equal(net.calls.length,1);
    assert.ok(!JSON.stringify(observed).includes(actualHash));
  }
});
test('ambiguous or stale readback, missing hash or conflicting response cannot confirm a write',async t=>{
  for(const change of [
    {ids:['1:1','20:1','2:1','3:1']},{ids:['1:1','2:1']},{ids:['2:1','20:1','1:1']},
    {pageId:'5:1'},{nodeId:'1:1'},{nodeId:'3:0'},{imageHash:'ab'.repeat(20)},{imageHash:null}]){
    const net=network(200,{imageHash:actualHash});
    const result=await placeImage({...make(t),send:net.send,snapshot:async()=>baseline,readback:async()=>({...newFrame,...change})});
    assert.equal(result.uploadPhase,'post_unconfirmed');assert.equal(net.calls.length,1);
  }
  for(const body of [{imageHash},{imageHash:actualHash,error:true},{imageHash:actualHash,denied:true},{imageHash:actualHash,status:'pending'},
    {imageHash:actualHash,fileKey:'elsewhere'},{imageHash:actualHash,frameId:'bad'},{}]){
    let reads=0;
    const net=network(200,body);
    const result=await placeImage({...make(t),send:net.send,snapshot:async()=>baseline,readback:async()=>{reads++;return newFrame}});
    assert.equal(reads,0);assert.equal(result.uploadPhase,'post_unconfirmed');assert.equal(net.calls.length,1);
  }
});
test('invalid inventory and changed reservation scope stop before POST',async t=>{
  for(const snap of [null,{...baseline,ids:['2:2','2:2']},baseline]){
    const net=network();
    const r=await placeImage({...make(t),snapshot:async()=>snap,send:net.send,reserve:async()=>({server:'other',ticket})});
    assert.equal(net.calls.length,0);assert.equal(r.uploadPhase,'before_post');
  }
});
test('unexpected conflicting response fields or stale target are never recovered by readback',async t=>{
  for(const extra of [{id:'77:1'},{targetFrame:'3:2'},{errors:['failed']},{unknown:{nodeId:'1:1'}},{status:'unknown'},{}]){
    const net=network(200,{imageHash:actualHash,...extra});
    const r=await placeImage({...make(t),args:fill,send:net.send,reserve:async()=>({ticket,server:'figma',page:'0:1'}),
      readback:async()=>({pageId:'0:1',nodeId:Object.keys(extra).length?'10:1':'11:1',imageHash:actualHash})});
    assert.equal(r.uploadPhase,'post_unconfirmed');assert.equal(net.calls.length,1);
  }
});
test('hash-only recovery binds optional page identifiers and rejects inconsistent scope',async t=>{
  for(const [pageId,ok] of [['0:1',true],['7:9',false],['invalid',false]]){
    const net=network(200,{imageHash:actualHash.toUpperCase(),placement:{pageId}});
    const r=await placeImage({...make(t),args:fill,send:net.send,reserve:async()=>({ticket,server:'figma',page:'0:1'}),
      readback:async()=>({pageId:'0:1',nodeId:'10:1',imageHash:actualHash})});
    assert.equal(r.ok,ok);assert.equal(net.calls.length,1);
    if(!ok)assert.equal(r.readbackCheck,'receipt_scope');
  }
});
test('readback failure stage is bounded and never contains returned text',async t=>{
  for(const [body,code] of [[{imageHash},'digest_mismatch'],[{imageHash:actualHash},'read_unavailable'],[{imageHash:actualHash,invalid:{}},'receipt_shape']]){
    const net=network(200,body);
    const r=await placeImage({...make(t),send:net.send,snapshot:async()=>baseline,readback:async()=>{throw Error(ticket)}});
    assert.equal(r.readbackCheck,code);assert.equal(r.uploadPhase,'post_unconfirmed');
    assert.equal(net.calls.length,1);assert.ok(!JSON.stringify(r).includes(ticket));
  }
});
test('a POST SHA-256 still needs the exact independent Figma SHA-1, even for the correct target',async t=>{
  for(const imageHash of [actualHash,'f'.repeat(40)]){
    const net=network(200,{imageHash:digest});
    const r=await placeImage({...make(t),args:fill,send:net.send,reserve:async()=>({ticket,server:'figma',page:'0:1'}),
      readback:async()=>({pageId:'0:1',nodeId:'10:1',imageHash})});
    assert.equal(r.ok,imageHash===actualHash);assert.equal(net.calls.length,1);
  }
});
test('one flat unfamiliar ID must match a separate guarded read on both paths',async t=>{
  for(const target of [undefined,'10:1']){
    for(const extra of [{destinationNodeId:target||'20:1'},{outputFrameId:'9:9'},{id:'8:8'},{unfamiliarNode:'not an ID'},
      {destinationNodeId:'20:1',other:'22:3'},{destinationNodeId:'20:1',errorCode:'invalid'},
      {destinationNodeId:'20:1',otherNodeId:'20:1'},{destinationNodeId:'20:1',other:{id:'9:2'}}]){
      const net=network(200,{success:true,imageHash:actualHash,bytes:png.length,mime:'image/png',...extra});
      const result=await placeImage({...make(t),args:target?fill:args,send:net.send,
        reserve:async()=>({ticket,server:'figma',page:'0:1'}),snapshot:async()=>baseline,
        readback:async()=>target?{pageId:'0:1',nodeId:target,imageHash:actualHash}:newFrame});
      const ok=Object.keys(extra).length===1&&extra.destinationNodeId===(target||'20:1');
      assert.equal(result.uploadPhase,ok?'placed':'post_unconfirmed');
      if(ok)assert.equal(result.placementProof,'post_and_readback');
      assert.equal(net.calls.length,1);
    }
  }
});
