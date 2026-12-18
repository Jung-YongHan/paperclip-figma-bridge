import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import {
  chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { stagePreview, cleanOrphans } from './preview.mjs';
import { imageCache } from './inspect.mjs';
import { validate } from './actions.mjs';
import { probe } from './probe.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAAF0lEQVR42mOsmLWHgYGBgYGBiQEGECwAMrwB1AmqNTEAAAAASUVORK5CYII=','base64');
const images=[{id:'8:3',png}];
const secret='a'.repeat(64);
function fixture(t){
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'preview test-'));
  const work=join(root,'work');
  mkdirSync(work,{mode:0o700});
  let time=Date.now();
  const cache=imageCache(()=>time,(data,end)=>stagePreview(root,secret,data,end));
  t.after(()=>{ cache.clear(); rmSync(root,{recursive:true,force:true}); });
  cache.put('job','a',images);
  const files=()=>cache.files('job','a');
  return {root,work,cache,files,tick(ms){time+=ms;}};
}

test('preview is lazy, uses the original deadline and drops both representations on expiry',t=>{
  const {files,cache,work,tick}=fixture(t);
  assert.deepEqual(readdirSync(work),[]);
  tick(280000);
  const first=files();
  const path=first.imageFiles[0].path;
  assert.deepEqual(readFileSync(path),png);
  tick(19999);
  assert.deepEqual(files(),first);
  tick(1);
  assert.equal(files().imageStatus,'unavailable');
  assert.equal(existsSync(path),false);
  assert.deepEqual(cache.get('job','a'),[]);
  assert.deepEqual(readdirSync(work),[]);
});

test('eviction drops a previously requested preview even before expiry',t=>{
  const {files,cache}=fixture(t);
  const path=files().imageFiles[0].path;
  const large=Buffer.alloc(8*1024*1024);
  for(let i=0;i<4;i++) cache.put('test'+i,'other',[{id:'1:1',png:large}]);
  assert.equal(existsSync(path),false);
  assert.equal(files().imageStatus,'unavailable');
});

test('bad IDs, invalid bytes, and an unsafe work directory never stage PNGs',t=>{
  const {root,work,files}=fixture(t);
  for(const bytes of [[{id:'../other',png}],[{id:'2:4',png:Buffer.from('not a PNG')}],[],[...images,...images,...images]]){
    assert.throws(()=>stagePreview(root,secret,bytes,Date.now()+100000));
  }
  assert.deepEqual(readdirSync(work),[]);
  chmodSync(work,0o777);
  assert.equal(files().imageStatus,'unavailable');
  assert.deepEqual(readdirSync(work),[]);
});

test('a symlink in place of work does not receive files',t=>{
  const {root,work,files}=fixture(t);
  const other=join(root,'other');
  renameSync(work,other);
  symlinkSync(other,work);
  assert.equal(files().imageStatus,'unavailable');
  assert.deepEqual(readdirSync(other),[]);
});

test('never reissue a replaced path or follow a symlink during cleanup',t=>{
  const {root,files,cache}=fixture(t);
  const path=files().imageFiles[0].path;
  const other=join(root,'private');
  writeFileSync(other,'preserve');
  renameSync(path,join(root,'moved'));
  symlinkSync(other,path);
  assert.equal(files().imageStatus,'cleanup_failed');
  assert.equal(cache.drop('job'),false);
  assert.equal(files().imageStatus,'cleanup_failed');
  cache.forget('job');
  assert.equal(files().imageStatus,'unavailable');
  assert.deepEqual(cache.get('job','a'),[]);
  assert.equal(readFileSync(other,'utf8'),'preserve');
  assert.equal(existsSync(path),true);
  cleanOrphans(root,secret,Date.now()+600000);
  assert.equal(existsSync(path),true);
});

test('startup cleanup only removes recognized private stale previews for this installation',t=>{
  const {root,work,files}=fixture(t);
  const path=files().imageFiles[0].path;
  const unrelated=join(work,'preview-123-1-'+'f'.repeat(32)+'-'+'0'.repeat(32));
  mkdirSync(unrelated,{mode:0o700});
  writeFileSync(join(unrelated,'image-0.png'),png,{mode:0o400});
  cleanOrphans(root,secret);
  cleanOrphans(root,'b'.repeat(64),Date.now()+610000);
  assert.ok(existsSync(path));
  cleanOrphans(root,secret,Date.now()+610000);
  assert.equal(existsSync(dirname(path)),false);
  assert.deepEqual(readFileSync(join(unrelated,'image-0.png')),png);
});

test('stat supports explicit file or release without any caller-supplied path or node',()=>{
  const jobId='a'.repeat(36);
  for(const imageMode of ['file','release']){
    validate('stat',{jobId,imageMode},false);
    for(const extra of [{includeImages:true},{includeImages:false},{path:'file'},{nodeId:'10:1'},{file:'test'}])
      assert.throws(()=>validate('stat',{jobId,imageMode,...extra},false));
  }
  for(const imageMode of ['view','../','',1,true,null]) assert.throws(()=>validate('stat',{jobId,imageMode},false));
});

test('local diagnostics suppress paths and private job IDs',async()=>{
  const jobId='a'.repeat(36), logs=[];
  await probe(async (op,{name}={})=>{
    if(op==='initialize')return {serverInfo:{}};
    if(op==='tools/list')return {tools:[]};
    const value=name==='stat'?{jobId,status:'reported_completed',imageStatus:'ready',
      imageFiles:[{nodeId:'1:1',path:'/home/a name/check.png'}]}:{};
    return {content:[{type:'text',text:JSON.stringify(value)}]};
  },['--call','stat',JSON.stringify({jobId,imageMode:'file'})],{log:v=>logs.push(v)});
  assert.ok(!logs.join('').includes(jobId));
  assert.doesNotMatch(logs.join(''),/name|check\.png|home/);
});
