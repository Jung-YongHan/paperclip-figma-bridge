import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync,readFileSync,readdirSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {createExecutor} from './server.mjs';
import {makePrompt,parseReport} from './execution.mjs';
import {manage} from './read-access.mjs';
import {imageCache} from './inspect.mjs';

const fileUrl='https://www.figma.com/design/ExampleKey/Bridge-Design', link=fileUrl+'?node-id=10-1';
const nodeId='10:1',sections=['10:2','10:3'];
const config={version:1,fileUrl,token:'a'.repeat(64),port:17989,agyPath:'/unused'};
const response={outcome:'completed',figmaUrl:link,metadata:'complete',evidence:'Verified structure',tools:['get_metadata']};
const review={...response,tools:['get_metadata','get_screenshot'],pixels:'full',evidence:'Checked text and alignment.'};
const envelope=value=>JSON.stringify({status:'SUCCESS',response:value});
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAAF0lEQVR42mOsmLWHgYGBgYGBiQEGECwAMrwB1AmqNTEAAAAASUVORK5CYII=', 'base64');

async function setup(t,{runner,request,direct=false,drafts=false}) {
  const root=mkdtempSync(join(tmpdir(),'inspect-'));
  const logs=[],runs=[],api=[];
  if(direct)await manage(root,['set'],['local-read-example']);
  const server=createExecutor(config,{root,drafts,log:s=>logs.push(s),
    request:async(url,opts)=>{api.push(url.pathname);return request(url,opts);},
    runner:async (prompt,cfg,name,signal,context)=>{
      runs.push({prompt,name,args:context.args});
      const value=await runner(prompt,context,name);
      return parseReport(envelope(value),cfg,name,context.args);
    }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await server.stopJobs();await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});});
  const host='127.0.0.1:'+server.address().port;
  config.port=server.address().port;
  async function call(name,args={}) {
    const r=await fetch('http://'+host+'/mcp',{method:'POST',
      headers:{authorization:'Bearer '+config.token,'Content-Type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',method:'tools/call',id:1,params:{name,arguments:args}})});
    const {result}=await r.json();
    assert.ok(!result.isError,result.content[0].text);
    return {body:JSON.parse(result.content[0].text),extra:result.content.slice(1)};
  }
  async function start(name,args){
    const {body:{jobId}}=await call(name,args);
    for(let i=0;i<100;i++){
      const {body,extra}=await call('stat',{jobId});
      assert.equal(extra.length,0);
      if(!['queued','running'].includes(body.status))return body;
      await wait(5);
    }
    assert.fail('Job did not finish.');
  }
  return {call,start,logs,runs,api,root};
}

test('review requires pixel coverage for both images and requested sections',()=>{
  const parse=overrides=>parseReport(envelope({...review,checkedSections:sections,referencePixels:'full',...overrides}),config,'review',{nodeId,sections,compareId:'10:8'});
  assert.equal(parse({}).ok,true);
  assert.equal(parse({pixels:null}).partial,true);
  assert.ok(parse({referencePixels:'sections'}).reasons.includes('reference_unverified'));
  assert.ok(parse({checkedSections:sections.slice(1)}).reasons.includes('sections_missing'));
  assert.equal(parse({tools:['get_metadata']}).report.pixels,'none');
  assert.equal(parse({figmaUrl:fileUrl+'?node-id=10-2'}).ok,false);
  const prompt=makePrompt('review',{nodeId,sections},config);
  assert.match(prompt,/enableBase64Response: true/);
  assert.match(prompt,/No local file access/);
  assert.ok(!prompt.includes('target.png'));
});

test('oversized root falls back to identified sections once within the same job',async t=>{
  const {start,runs,call}=await setup(t,{runner:prompt=>prompt.includes('Section-only pass')
    ? {...response,checkedSections:sections,metadata:'summary',evidence:'Two frames'}
    : {...response,outcome:'blocked',reason:'size_limit',metadata:'none',sectionIds:[...sections,nodeId,'../bad']}});
  const job=await start('peek',{nodeId});
  assert.equal(job.status,'partial');
  assert.deepEqual(job.result.report.checkedSections,sections);
  assert.match(job.result.report.evidence,/Two frames/);
  assert.ok(job.result.reasons.includes('size_limit'));
  assert.equal(runs.length,2);
  assert.deepEqual(runs[1].args.sections,sections);
  assert.doesNotMatch(runs[1].prompt,/get_metadata exactly once|bad/);
  assert.equal((await call('jobs')).body.total,0);
  assert.ok(Number.isFinite(Date.parse(job.finishedAt)));
});

test('only unattempted sections are requested and section views never imply full pixels',async t=>{
  const {start,runs}=await setup(t,{runner:prompt=>prompt.includes('Section-only pass')
    ? {...review,checkedSections:['10:3'],pixels:'sections'}
    : {...review,outcome:'blocked',reason:'image_url_only',attemptedSections:['10:2'],pixels:'none'}});
  const job=await start('review',{nodeId,sections});
  assert.equal(job.status,'partial');
  assert.equal(job.result.report.pixels,'sections');
  assert.deepEqual(runs[1].args.sections,['10:3']);
  assert.ok(job.result.reasons.includes('full_image_unverified'));
});

test('a denial is terminal and does not trigger any section calls',async t=>{
  const {start,runs}=await setup(t,{runner:()=>({...response,outcome:'blocked',reason:'permission',metadata:'none'})});
  const job=await start('peek',{nodeId,sections});
  assert.equal(job.status,'failed');
  assert.equal(runs.length,1);
  assert.ok(job.result.reasons.includes('permission'));
});

test('new draft supplies hints to the next read of this root only',async t=>{
  const {start,runs}=await setup(t,{drafts:true,runner:(prompt,ctx,name)=>name==='draft'?
    {...response,tools:['use_figma'],sectionIds:sections}:
    {...response,checkedSections:sections,figmaUrl:fileUrl+'?node-id='+ctx.args.nodeId.replace(':','-')}});
  const job=await start('draft',{title:'Test',brief:'List',width:390,height:844});
  assert.equal(job.status,'reported_completed');
  await start('peek',{nodeId});
  await start('peek',{nodeId:'10:9'});
  assert.deepEqual(runs[1].args.sections,sections);
  assert.equal(runs[2].args.sections,undefined);
  assert.equal(runs.length,3);
});

test('opt-in REST uses scoped structure and stages PNGs for a single job with explicit MCP retrieval',async t=>{
  const {start,call,runs,logs,api,root}=await setup(t,{direct:true,
    request:async (url,opts)=>{
      if(url.hostname==='api.figma.com'){
        assert.equal(opts.headers['X-Figma-Token'],'local-read-example');
        if(url.pathname.endsWith('/nodes'))return Response.json({version:'123',nodes:{
          [nodeId]:{document:{id:nodeId,name:'Screen',type:'FRAME',children:[{id:'10:6',name:'Title',type:'TEXT'}]}}}});
        const id=url.searchParams.get('ids');
        assert.equal(url.searchParams.get('version'),'123');
        return Response.json({images:{[id]:'https://s3-alpha.figma.com/img/test?signature=private'}});
      }
      assert.equal(opts.headers,undefined);
      return new Response(png);
    },
    runner:(prompt,{cwd})=>{
      assert.deepEqual(readdirSync(cwd).sort(),['reference.png','target.png']);
      assert.deepEqual(readFileSync(join(cwd,'target.png')),png);
      assert.equal(statSync(join(cwd,'reference.png')).mode&0o077,0);
      assert.match(prompt,/target.png/);
      assert.match(prompt,/reference.png/);
      assert.match(prompt,/10:6/);
      assert.doesNotMatch(prompt,/local-read-example|signature=private/);
      return {...review,referencePixels:'full'};
    }
  });
  const peek=await start('peek',{nodeId});
  assert.equal(peek.status,'reported_completed');
  assert.equal(peek.result.report.nodeCount,2);
  assert.equal(runs.length,0);
  const job=await start('review',{nodeId,compareId:'10:9'});
  assert.equal(job.status,'reported_completed');
  assert.equal(runs.length,1);
  assert.deepEqual(readdirSync(join(root,'work')),[]);
  assert.deepEqual(job.result.imageNodes,[nodeId,'10:9']);
  assert.equal(api.length,6);
  assert.doesNotMatch(JSON.stringify({job,logs}),/local-read-example|signature=private|iVBORw0K/);
  const images=await call('stat',{jobId:job.jobId,includeImages:true});
  assert.equal(images.extra.length,2);
  assert.deepEqual(images.extra[0],{type:'image',mimeType:'image/png',data:png.toString('base64')});
});

test('job images expire, respect registration changes, and have strict memory limits',()=>{
  let now=1;
  const c=imageCache(()=>now);
  assert.ok(c.put('a','one',[{png}]));
  now+=300000;
  assert.deepEqual(c.get('a','one'),[]);
  assert.ok(c.put('b','one',[{png}]));
  assert.deepEqual(c.get('b','two'),[]);
  const large=Buffer.alloc(8*1024*1024);
  assert.equal(c.put('large','one',[{png:large},{png}]),false);
  for(let i=0;i<5;i++)assert.ok(c.put(String(i),'one',[{png:large}]));
  assert.deepEqual(c.get('0','one'),[]);
  c.clear();
});

test('missing root link cannot validate evidence or repeat attempts on blocked sections',async t=>{
  const {start,runs}=await setup(t,{runner:prompt=>prompt.includes('Section-only pass')
    ? {...response,checkedSections:['10:3'],evidence:'Only bottom row was visible.'}
    : {...response,figmaUrl:null,outcome:'blocked',reason:'size_limit',attemptedSections:['10:2'],checkedSections:['10:2']}});
  const job=await start('peek',{nodeId,sections});
  assert.equal(job.status,'partial');
  assert.deepEqual(runs[1].args.sections,['10:3']);
  assert.equal(job.result.report.metadata,'summary');
  assert.deepEqual(job.result.report.checkedSections,['10:3']);
});

test('complete structure excludes unrelated section IDs before any model or screenshot call',async t=>{
  const {start,runs,api}=await setup(t,{direct:true,
    request:()=>Response.json({nodes:{[nodeId]:{document:{id:nodeId,name:'Empty',type:'FRAME',children:[]}}}})});
  for(const op of ['peek','review']){
    const job=await start(op,{nodeId,sections});
    assert.equal(job.status,'partial');
    assert.ok(job.result.reasons.includes('sections_missing'));
  }
  assert.equal(api.length,2);
  assert.equal(runs.length,0);
});

test('REST access denial does not cause an alternate agent request or disclose the error body', async t=>{
  const {start,runs,api}=await setup(t,{direct:true,request:()=>new Response('private-denial',{status:403})});
  const job=await start('review',{nodeId,sections});
  assert.equal(job.status,'failed');
  assert.ok(job.result.reasons.includes('FIGMA_HTTP_403'));
  assert.doesNotMatch(JSON.stringify(job),/private-denial|local-read-example/);
  assert.equal(api.length,1);
  assert.equal(runs.length,0);
});
