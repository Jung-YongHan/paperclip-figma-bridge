import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const config = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'local.config.json'), 'utf8'));
const url = 'http://127.0.0.1:' + config.port + '/mcp';
let next = 1;
async function rpc(method, params = {}) {
  const res = await fetch(url, {
    method: 'POST', redirect: 'error',
    headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: next++, method, params }),
    signal: AbortSignal.timeout(10_000)
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const body = await res.json();
  if (body.error) throw new Error(body.error.message);
  return body.result;
}
async function call(name, args = {}) {
  const r = await rpc('tools/call', { name, arguments: args });
  const d = JSON.parse(r.content[0].text);
  if (r.isError) throw new Error(d.error);
  return d;
}
try {
  const info = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'local-probe', version: '0.3.1' } });
  console.log('MCP:', info.serverInfo);
  console.log('Tools:', (await rpc('tools/list')).tools.map(t => t.name).join(', '));
  console.log('Ping:', await call('ping'));
  const [flag,name,json,...extra] = process.argv.slice(2);
  if(flag) {
    const op=flag==='--who'?'who':name;
    if((flag==='--who' && name) || !['--who','--call'].includes(flag) || !op || extra.length)
      throw Error('Usage: node probe.mjs [--who | --call TOOL [JSON]]');
    const start = await call(op,json?JSON.parse(json):{});
    console.log(JSON.stringify(start,null,2));
    if(start.status && !['queued','running'].includes(start.status) && start.status!=='reported_completed')process.exitCode=1;
    if(start.jobId && ['queued','running'].includes(start.status) && op!=='stat') {
      for(let i=0;i<1400;i++){
        await new Promise(r=>setTimeout(r,5000));
        const job=await call('stat',{jobId:start.jobId});
        if(!['queued','running'].includes(job.status)){
          console.log(JSON.stringify(job,null,2));
          if(job.status!=='reported_completed')process.exitCode=1;
          break;
        }
        if(i===1399)throw Error('Still running. Check stat before any retry.');
      }
    }
  }
} catch (err) {
  console.error('Probe failed:',err instanceof SyntaxError?'Invalid JSON':err.message);
  process.exitCode=1;
}
