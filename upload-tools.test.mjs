import {test} from 'node:test';
import assert from 'node:assert/strict';
import {plan,restore} from './scripts/upload-tools.mjs';

test('eager changes are narrow, reversible and preserve untouched bytes',()=>{
  for(const tools of [undefined,{}, {use_figma:{background:'off'},upload_assets:{eager:false}},
    {use_figma:{eager:false},upload_assets:{eager:false},get_metadata:{eager:false,background:'off'}},
    {get_metadata:{eager:true},other:{eager:false}}]){
    const raw=JSON.stringify({mcpServers:{Figma:{headers:{Authorization:'secret'},tools},other:{disabled:true}}},null,2)+'\n';
    const {updated,undo}=plan(raw);
    assert.equal(restore(updated,undefined,undo),raw);
    assert.equal(plan(updated).updated,updated);
    assert.doesNotMatch(JSON.stringify(undo),/secret|Authorization/);
    const expected=JSON.parse(raw),s=expected.mcpServers.Figma;
    s.tools??={};
    for(const k of ['use_figma','upload_assets','get_metadata'])(s.tools[k]??={}).eager=true;
    assert.deepEqual(JSON.parse(updated),expected);
    assert.throws(()=>restore(updated+' ',undefined,undo),/changed/);
  }
});
test('eager selection rejects missing, ambiguous, filtered, invalid or duplicated entries',()=>{
  for(const mcpServers of [{},{figma:{},'figma-mcp':{}},{figma:{disabled:true}},
    {figma:{disabledTools:['use_figma']}},{figma:{enabledTools:['use_figma']}},
    {figma:{tools:{upload_assets:{eager:null}}}}])
    assert.throws(()=>plan(JSON.stringify({mcpServers})));
  assert.throws(()=>plan('{"mcpServers":{"figma":{},"figma":{}}}'),/duplicate_key/);
  const raw='{"mcpServers":{"custom":{"headers":{"secret":"{\\\"q\\\":1}"}}}}';
  const {updated,undo}=plan(raw,'custom');
  assert.equal(restore(updated,'custom',undo),raw);
});

test('config adjustment and rollback use one private journal without credentials',async t=>{
  if(process.platform==='win32')return t.skip('requires POSIX files');
  const {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync,statSync}=await import('node:fs');
  const {join}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const {fileURLToPath}=await import('node:url');
  const {spawnSync}=await import('node:child_process');
  const home=mkdtempSync(join(tmpdir(),'bridge-tools-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const root=join(home,'.gemini','config'), path=join(root,'mcp_config.json');
  const journal=join(root,'.figma-bridge-eager-undo.json');
  mkdirSync(root,{recursive:true,mode:0o700});
  writeFileSync(join(home,'local.config.json'),'{}');
  const raw=JSON.stringify({mcpServers:{figma:{headers:{Authorization:'hidden-value'}}}},null,2);
  writeFileSync(path,raw,{mode:0o600});
  function run(mode,expected=0){
    const cmd=fileURLToPath(new URL('./scripts/upload-tools.mjs',import.meta.url));
    const r=spawnSync(process.execPath,[cmd,mode],{cwd:home,env:{HOME:home},encoding:'utf8'});
    assert.equal(r.status,expected,r.stderr);
    assert.doesNotMatch(r.stdout+r.stderr,/hidden-value|Authorization/);
    return r.stdout;
  }
  assert.match(run('--check'),/lazy/);
  assert.equal(existsSync(journal),false);
  assert.equal((run('--apply').match(/ · eager/g)||[]).length,3);
  assert.doesNotMatch(readFileSync(journal,'utf8'),/hidden-value|Authorization/);
  assert.equal(statSync(journal).mode&0o077,0);
  const after=readFileSync(path,'utf8');
  run('--apply');
  writeFileSync(path,after+' ');
  run('--restore',1);
  assert.equal(readFileSync(path,'utf8'),after+' ');
  writeFileSync(path,after);
  run('--restore');
  assert.equal(readFileSync(path,'utf8'),raw);
  assert.equal(existsSync(journal),false);
});
