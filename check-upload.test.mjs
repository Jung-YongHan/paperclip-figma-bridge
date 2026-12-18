import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

test('offline upload check reports flags without arbitrary names or config values', t=>{
  const home=mkdtempSync(join(tmpdir(),'upload-check-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('./scripts/check-upload.mjs',import.meta.url));
  function put(path,obj){
    const target=join(home,path);
    mkdirSync(dirname(target),{recursive:true});
    writeFileSync(target,JSON.stringify(obj));
  }
  function run(){
    const r=spawnSync(process.execPath,[script],{cwd:home,env:{HOME:home,USERPROFILE:home},encoding:'utf8'});
    assert.equal(r.status,0);
    assert.equal(r.stderr,'');
    assert.doesNotMatch(r.stdout,/secret|PrivateServer|forbiddenField/);
    return r.stdout;
  }
  assert.match(run(),/local.config.json/);
  put('local.config.json',{token:'secret',figmaServerName:'PrivateServer'});
  put('.gemini/config/mcp_config.json',{mcpServers:{PrivateServer:{
    disabledTools:['get_metadata'],headers:{Authorization:'secret'},tools:{use_figma:{eager:true}}
  }}});
  put('.gemini/antigravity-cli/mcp/PrivateServer/upload_assets.json',{
    parameters:{properties:{count:{},forbiddenField:{}},required:['count','forbiddenField']}
  });
  const out=run();
  assert.match(out,/use_figma · eager/);
  assert.match(out,/upload_assets · lazy\/default · cache=present \[count\*\] extraRequired=1/);
  assert.match(out,/get_metadata · filtered/);
  put('local.config.json',{figmaServerName:'..'});
  assert.match(run(),/invalid server/);
});
