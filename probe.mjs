import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { diagnostic, Stop, transport, VERSION } from './verify.mjs';

export async function probe(rpc, argv, { log = console.log, sleep = wait } = {}) {
  async function call(name, args = {}) {
    const r = await rpc('tools/call', { name, arguments: args });
    const data = JSON.parse(r.content[0].text);
    if (r.isError) throw new Stop(diagnostic(data.error || 'MCP request failed.'));
    return data;
  }
  function print(data) {
    const url = data.result?.report?.figmaUrl;
    log(JSON.stringify(data, (key, value) => {
      if (key === 'path' || (key === 'jobId' && (data.queueRef || data.imageStatus ||
          ['review','handoff'].includes(data.operation)))) return '[private]';
      if (typeof value !== 'string' || (key === 'sha256' && op === 'assets')) return value;
      if (key === 'figmaUrl') {
        // Keep a useful node reference without printing the private file key.
        let id;
        try { id = new URL(value).searchParams.get('node-id')?.replace('-', ':'); } catch {}
        if (/^\d{1,18}:\d{1,18}$/.test(id)) return '[link] · node ' + id;
      }
      return diagnostic(value, url);
    }, 2));
  }

  const info = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'local-probe', version: VERSION } });
  log('MCP:', info.serverInfo);
  log('Tools:', (await rpc('tools/list')).tools.map(t => t.name).join(', '));
  log('Ping:', await call('ping'));
  const [flag, name, json, ...extra] = argv;
  if (!flag) return;
  const op = flag === '--who' ? 'who' : name;
  if ((flag === '--who' && argv.length !== 1) || !['--who','--call'].includes(flag) || !op || extra.length)
    throw new Stop('Usage: node probe.mjs [--who | --call TOOL [JSON]]');
  const start = await call(op, json === undefined ? {} : JSON.parse(json));
  print(start);
  const pending = job => ['queued','running'].includes(job.status);
  let job = start;
  if (start.jobId && pending(job) && op !== 'stat') {
    for (let i = 0; i < 1400 && pending(job); i++) {
      await sleep(5000);
      job = await call('stat', { jobId: start.jobId });
      if (job.jobId !== start.jobId || job.operation !== op) throw new Stop('Mismatched job ID or operation.');
    }
    if (pending(job)) throw new Stop('Still running. Check stat before any retry.');
    print(job);
  }
  if (job.status && !pending(job) && job.status !== 'reported_completed')
    throw new Stop('Job incomplete. Check the reported evidence before any retry.');
}
if (fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const config = JSON.parse(readFileSync(new URL('./local.config.json', import.meta.url), 'utf8'));
    await probe(transport(config), process.argv.slice(2));
  } catch (err) {
    console.error('Probe failed:', err instanceof Stop ? err.message : err instanceof SyntaxError ? 'Invalid JSON' : 'Check the local MCP service.');
    process.exitCode = 1;
  }
}
