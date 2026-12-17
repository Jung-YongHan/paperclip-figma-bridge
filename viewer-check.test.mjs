import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { viewerCheck } from './viewer-check.mjs';
import { parsePayload } from './payload.mjs';
import { runAgy } from './server.mjs';

function fixture(t) {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'viewer-check-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const path = join(root, 'local.config.json');
  const work = join(root, 'work');
  const config = JSON.stringify({version:1, token:'private', agyPath:process.execPath,
    model:'test-model', fileUrl:'https://project.invalid/design/Private'});
  writeFileSync(path, config, {mode:0o600});
  const logs = [];
  const run = (review, argv=[]) => viewerCheck({root, review, argv, log:line=>logs.push(line)});
  return {root,path,work,config,logs,run};
}

test('viewer check uses one generated RGB frame, no credentials or project data, and a fresh private directory',async t=>{
  const {work,path,config,logs,run} = fixture(t);
  mkdirSync(work,{mode:0o700});
  writeFileSync(join(work,'kept'),'unchanged');
  let task;
  const ok = await run(async options=>{
    task = options;
    writeFileSync(join(task.cwd,'scratch'),'temporary');
    return {views:[{nodeId:'1:1',evidence:'Private response'}],diagnostics:{'1:1':'viewed'}};
  });
  assert.equal(ok,true);
  assert.equal(task.runner,runAgy);
  assert.equal(task.op,'review');
  assert.deepEqual(task.args,{nodeId:'1:1'});
  assert.ok(task.signal instanceof AbortSignal);
  assert.deepEqual(task.cfg,{agyPath:process.execPath,model:'test-model',fileUrl:'https://example.invalid/design/ViewerOnly'});
  assert.deepEqual([...task.staged.keys()],['1:1']);
  const png = task.staged.get('1:1');
  assert.equal(png.readUInt32BE(16),390);
  assert.equal(png.readUInt32BE(20),844);
  assert.equal(png[24],8);
  assert.equal(png[25],2);
  assert.deepEqual(parsePayload(png,'get_screenshot','1:1').png,png);
  assert.equal(existsSync(task.cwd),false);
  assert.deepEqual(readdirSync(work),['kept']);
  assert.equal(readFileSync(path,'utf8'),config);
  assert.deepEqual(logs,['Viewer check · viewed']);
});

test('viewer diagnostic never prints raw data or counts a claim without matching evidence',async t=>{
  const {run,work,logs} = fixture(t);
  const mock = (reason,views=[])=>async ()=>({views, diagnostics:{'1:1':reason}});
  for (const check of [mock('proof_mismatch'), mock('/tmp/private\n012345'),
    mock('viewed',[{nodeId:'1:2',evidence:'wrong node'}]),mock('viewed'),
    async ()=>{throw Error('private');}]) {
    assert.equal(await run(check),false);
    assert.deepEqual(readdirSync(work),[]);
  }
  assert.deepEqual(logs,['Viewer check · proof_mismatch', ...Array(4).fill('Viewer check · view_failed')]);
});

test('viewer check rejects arguments, unsafe config and linked work before any viewer call',async t=>{
  const {root,path,work,run,logs} = fixture(t);
  let calls=0;
  const review = async ()=>{calls++;};
  assert.equal(await run(review,['/tmp/private']),false);
  chmodSync(path,0o644);
  assert.equal(await run(review),false);
  chmodSync(path,0o600);
  symlinkSync(root,work);
  assert.equal(await run(review),false);
  assert.equal(calls,0);
  assert.deepEqual(logs,['Viewer check · unexpected_arguments','Viewer check · invalid_config','Viewer check · unsafe_view']);
});
