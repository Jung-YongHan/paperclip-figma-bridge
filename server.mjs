import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync, existsSync, mkdirSync, statSync, mkdtempSync, rmSync, lstatSync } from 'node:fs';
import { dirname, join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const ROOT = dirname(fileURLToPath(import.meta.url));
const VERSION = '0.5.0';
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26'];
import { toolList, validate, isWrite } from './actions.mjs';
import { management } from './managed.mjs';
import { remote } from './remote.mjs';
import { resolveFile, listFiles, fileInfo } from './files.mjs';
import {guardedRead} from './placement-read.mjs';
import {placeImage} from './upload.mjs';
import { listAssets, assetDigest } from './assets.mjs';
import {traceReader} from './spill.mjs';
import { makePrompt, parseReport, parseViews } from './execution.mjs';
export { makePrompt };
import { createQueue, queueLimits } from './queue.mjs';
import { inspector, imageCache } from './inspect.mjs';
import { cleanOrphans, stagePreview } from './preview.mjs';
import { parseArgs } from 'node:util';
const isObj = o => o !== null && typeof o === 'object' && !Array.isArray(o);
function configOK(c) {
  if (!isObj(c) || c.version !== 1 || !Number.isInteger(c.port) || c.port < 1024 || c.port > 65535 ||
      !/^[a-f0-9]{64}$/.test(c.token || '') || !isAbsolute(c.agyPath || '') ||
      (c.figmaServerName != null && (typeof c.figmaServerName!=='string' || !/^[a-zA-Z0-9_.-]{1,64}$/.test(c.figmaServerName))) ||
      (c.model != null && (typeof c.model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(c.model))) ||
      c.fileUrl!==null && !/^https:\/\/www\.figma\.com\/design\/[A-Za-z0-9]{6,128}\/Bridge-Design$/.test(c.fileUrl || '')) {
    throw new Error('Invalid local.config.json. Run node setup.mjs on your Mac.');
  }
  return c;
}
export function runAgy(prompt, config, operation, signal, context = {}) {
  return new Promise(resolve => {
    const timeout = operation==='who' || (operation==='peek' && !context.args?.sections) ? 120_000 : 360_000;
    const streaming=operation==='place' || context.args?.nodeId && ['peek','review','handoff'].includes(operation) && (context.collect || context.viewFiles);
    const args = ['-p', prompt, ...(config.model ? ['--model', config.model] : []), '--output-format', streaming?'stream-json':'json',
      '--print-timeout', (timeout / 1000 - 10) + 's', '--mode', 'default', '--sandbox'];
    let child, trace;
    try {
      const env={...process.env};
      for(const key of Object.keys(env))if(/^FIGMA_.*TOKEN$/i.test(key)||key==='PAPERCLIP_API_KEY')delete env[key];
      const deny=['command(*)','write_file(*)','read_url(*)','execute_url(*)',...['create_new_file','create_branch','generate_figma_design','generate_diagram','set_comment_resolved_state','send_code_to_figma'].map(x=>'mcp('+(config.figmaServerName||'figma')+'/'+x+')')];
      if(context.readCheck)deny.push('read_file(*)','mcp(figma/upload_assets)');
      args.push('--disable-slash-commands','--settings',JSON.stringify({permissions:{deny}}));
      if(streaming)trace=traceReader({readCheck:context.readCheck,cwd:context.cwd,config,args:context.args,operation,viewFiles:context.viewFiles,home:context.home});
      child = (context.launch || spawn)(config.agyPath, args, {env,
        cwd: context.cwd || join(ROOT, 'work'), shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
      });
    } catch { resolve({ ok: false, message: 'Could not launch local Antigravity.' }); return; }
    let out = '', err = '', finished = false, stopped = false, stopReason = '';
    const finish = result => {
      if (finished) return;
      finished = true; clearTimeout(timer); clearTimeout(hardKill); signal?.removeEventListener('abort', aborted);
      resolve(result);
    };
    let hardKill;
    const stop = reason => {
      if (stopped || finished) return;
      stopped = true; stopReason = reason;
      child.kill('SIGTERM');
      hardKill = setTimeout(() => child.kill('SIGKILL'), 2500);
    };
    const aborted = () => stop('Executor stopped.');
    const timer = setTimeout(() => stop('Antigravity timed out.'), timeout);
    signal?.addEventListener('abort', aborted, { once: true });
    if (signal?.aborted) aborted();
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', b => {
      if(stopped)return;
      try{
        if(trace)trace.write(b);
        else if((out+=b).length>1_000_000)stop('Response exceeded output limit.');
      }catch{stop('Invalid or oversized CLI stream.');}
    });
    child.stderr.on('data', b => { if (stopped) return; err += b.toString(); if (err.length > 300_000) stop('Diagnostic output exceeded limit.'); });
    child.on('error', () => finish({ ok: false, message: 'Could not execute local Antigravity.' }));
    child.on('close', code => {
      if (stopped) return finish({ ok: false, message: stopReason, outcomeUnknown: isWrite(operation) });
      let events;
      if(trace){
        try { events=trace.finish(); out=events.out; }
        catch {return finish({ok:false,message:'Invalid or oversized CLI stream.',outcomeUnknown:false});}
      }
      if (/authentication required|waiting for authentication|please visit the url to log in/i.test(out + '\n' + err)) {
        return finish({ ok: false, message: 'Local Antigravity is not authenticated. Reauthenticate interactively in the ordinary Mac terminal; do not copy credentials.', outcomeUnknown:isWrite(operation) });
      }
      if (/soft.denied|permission denied|permission.*not granted|requires approval|permission.*blocked/i.test(err)) {
        return finish({ ok: false, message: 'A CLI tool permission was not granted. Review the specific Antigravity permission; do not bypass all permissions.', outcomeUnknown: isWrite(operation) });
      }
      if (code !== 0) return finish({ ok: false, message: 'Antigravity exited with code ' + String(code) + '. Inspect locally without sharing authentication details.', outcomeUnknown: isWrite(operation) });
      if(operation==='place')return finish(events?.reservation || {reason:'invalid_trace'});
      if(events && context.viewFiles)return finish(parseViews(out,config,events.seen,context.viewFiles,events.viewTrace));
      const result=parseReport(out,config,operation,context.args);
      if(events && result.report && !signal?.aborted &&
        !result.reasons?.some(x=>['permission','missing_tool'].includes(x))){
        try { context.collect(events.collect(result)); }
        catch { return finish({ok:false,message:'Could not validate CLI output.',outcomeUnknown:false}); }
      }
      finish(result);
    });
  });
}

export function createExecutor(config, {
  drafts = false, runner = runAgy, connect = remote, placementRead = guardedRead, uploadRequest, root = ROOT, log = msg => console.log(msg),
  maxConcurrent = config.maxConcurrent, maxQueued = config.maxQueued
} = {}) {
  configOK(config);
  const ok = obj => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] });
  const fail = message => ({ ...ok({ error: message }), isError: true });
  const managed=management(root,config,connect);
  function targetFor(name, args) {
    if (name === 'who') return null;
    const file = resolveFile(root, config, args.file);
    if(file.editorType!=='design'&&(name!=='peek'||args.nodeId))throw Error('This editor supports file-level peek only.');
    if (isWrite(name) && !file.write) throw Error('This file is read-only.');
    return file.fileUrl;
  }
  const media = imageCache(Date.now, (images,expires)=>stagePreview(root,config.token,images,expires), log);
  const reads = inspector({runner,media});
  const queue = createQueue({ maxConcurrent, maxQueued, execute, log, onForget:media.forget, onFinish:managed.forget });

  async function execute({ job, key, args, digest }, signal) {
    const name = job.operation;
    if(name==='create_file'||name==='register_file')return managed.execute(job,args,signal);
    const cfg = { ...config, fileUrl: key ?? config.fileUrl };
    let cwd, started = false;
    try {
      // Never silently retarget a job when the operator edits an alias or asset.
      if (signal.aborted || targetFor(name, args) !== key)
        throw Error('File registration changed.');
      if(name==='peek'&&fileInfo(key).editorType!=='design'){
        const info=await connect(signal).inspect(fileInfo(key),false);
        return {ok:true,report:{outcome:'completed',tools:['use_figma'],evidence:JSON.stringify(info),figmaUrl:key}};
      }
      const work = join(root, 'work');
      mkdirSync(work, { recursive: true, mode: 0o700 });
      if (!lstatSync(work).isDirectory()) throw Error('Invalid work directory.');
      cwd = mkdtempSync(join(work, 'run-'));
      if(name==='place'){
        if(assetDigest(root,args.asset)!==digest)throw Error('Image changed while queued.');
        return await placeImage({root,args,cfg,digest,signal,send:uploadRequest,
          stillCurrent:()=>targetFor(name,args)===key,
          snapshot:process.platform==='win32'?undefined:()=>placementRead(runner,cfg,signal,cwd),
          readback:(id,baseline,server)=>placementRead(runner,cfg,signal,cwd,id,baseline,server),
          reserve:prompt=>runner(prompt,cfg,'place',signal,{cwd,args}),
          review:async nodeId=>{
            const read={file:args.file||'test',nodeId,focus:'Inspect this image placement for visible content, distortion and clipping. No edits.'};
            // Inspect within the current file lock. Do not enqueue a second job
            // that could deadlock behind this write or leak a preview capability.
            try{
              return await reads.inspect({job:{jobId:job.jobId,operation:'review'},args:read,cfg,signal,cwd,
                checkTarget:()=>targetFor(name,args)===key});
            }finally{media.drop(job.jobId)}
          }
        });
      }
      if(args.nodeId && ['peek','review','handoff'].includes(name)){
        started=true;
        return await reads.inspect({job,args,cfg,signal,cwd,checkTarget:()=>targetFor(name,args)===key});
      }
      const prompt = makePrompt(name, args, cfg);
      started = true;
      const result = await runner(prompt, cfg, name, signal, { cwd, args });
      if(result.ok && ['draft','wire'].includes(name))reads.remember(key,result.report);
      return result;
    } catch (e) {
      if (started) throw e;
      return { ok: false, outcomeUnknown: false, message: e.code ?
        'Cannot prepare local working directory.' : e.message };
    } finally {
      if (cwd) {
        try { rmSync(cwd, { recursive: true, force: true, maxRetries: 2 }); }
        catch { job.cleanupWarning = 'Check leftover local work/run-* folder.'; }
      }
    }
  }

  function call(name, args) {
    try {
      if(name==='reg_file')name='register_file';
      validate(name, args, drafts);
      if (name === 'ping') return ok({ service: 'Paperclip Figma Bridge', version: VERSION,
        draftMode: drafts, ...queue.counts(), message: 'Local bridge reachable; Figma authentication not checked.' });
      if (name === 'stat') {
        let job;
        try{job=queue.stat(args.jobId);}catch{job=managed.recover(args.jobId);}
        if(!args.imageMode && !args.includeImages) return ok(job);
        const {jobId,status,operation}=job;
        const imageReply=fields=>ok({jobId,status,...fields});
        const visual=operation==='review'||operation==='handoff';
        const pending=status==='queued'||status==='running';
        if(args.imageMode){
          if(!visual) return imageReply({imageStatus:'unavailable'});
          if(pending) return imageReply({imageStatus:'pending'});
          if(args.imageMode==='release')
            return imageReply({imageStatus:media.drop(jobId)?'released':'cleanup_failed'});
        }
        if(!visual || !job.result?.imageNodes || !['reported_completed','partial'].includes(status))
          return args.imageMode ? imageReply({imageStatus:'unavailable'}) : ok(job);
        // Both transports recheck the registration. Do not replay a historical
        // report, including model text, alongside a trusted local file path.
        let key;
        try { key=targetFor(operation,{file:job.file}); }
        catch {
          const removed=media.drop(jobId);
          return args.imageMode ? imageReply({imageStatus:removed?'unavailable':'cleanup_failed'})
            : ok({...job,imagesUnavailable:true});
        }
        if(args.imageMode==='file') return imageReply(media.files(jobId,key));
        const images=media.get(jobId,key);
        if(!images.length)return ok({...job,imagesUnavailable:true});
        const response=ok(job);
        response.content.push(...images);
        return response;
      }
      if (name === 'jobs') return ok(queue.jobs(args));
      if (name === 'files') return ok({ scope:'bridge', files: listFiles(root, config, drafts) });
      if (name === 'assets') return ok({ assets: listAssets(root) });
      if(name==='create_file'||name==='register_file'){
        return ok(managed.submit(queue,name,args));
      }
      const key = targetFor(name, args);
      const digest = name === 'place' ? assetDigest(root, args.asset) : undefined;
      return ok(queue.submit({ name, key, args, write: isWrite(name), digest }));
    } catch (e) { return fail(e.code ? 'Local operation failed. Check file permissions.' : e.message || 'Invalid request.'); }
  }

  const server = createServer(async (req, res) => {
    const send = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
    const hosts = ['127.0.0.1:' + config.port, 'localhost:' + config.port];
    if (!hosts.includes(req.headers.host) || (req.headers.origin && !hosts.map(h => 'http://' + h).includes(req.headers.origin))) return send(403, { error: 'Forbidden origin or host.' });
    const presented = Buffer.from(String(req.headers.authorization || ''));
    const required = Buffer.from('Bearer ' + config.token);
    if (presented.length !== required.length || !timingSafeEqual(presented, required)) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="bridge-executor"');
      return send(401, { error: 'A valid bridge token is required.' });
    }
    if (req.url !== '/mcp') return send(404, { error: 'Not found.' });
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return send(405, { error: 'Stateless endpoint: POST only.' }); }
    if (!/^application\/json(?:;|$)/i.test(String(req.headers['content-type'] || ''))) return send(415, { error: 'JSON required.' });
    const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
    let body = ''; req.setEncoding('utf8');
    try {
      for await (const chunk of req) { body += chunk.toString(); if (Buffer.byteLength(body) > 64_000) return send(413, { error: 'Request too large.' }); }
      const m = JSON.parse(body);
      if (!isObj(m) || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return send(400, rpcError(null, -32600, 'Invalid request.'));
      if (!Object.hasOwn(m, 'id')) { res.writeHead(202); return res.end(); }
      let result;
      if (m.method === 'initialize') {
        const requested = m.params?.protocolVersion;
        result = { protocolVersion: PROTOCOLS.includes(requested) ? requested : PROTOCOLS[0],
          serverInfo: { name: 'paperclip-figma-bridge', version: VERSION }, capabilities: { tools: {} },
          instructions: 'Use ping first. Use files and assets to discover aliases. Remote operations create asynchronous jobs. Poll stat while queued or running. Use sequential calls for dependent work; results are agent-reported. Never retry interrupted writes blindly.' };
      } else if (m.method === 'ping') result = {};
      else if (m.method === 'tools/list') result = { tools: toolList(drafts) };
      else if (m.method === 'tools/call') result = await call(m.params?.name, Object.hasOwn(m.params||{},'arguments') ? m.params.arguments : {});
      else return send(200, rpcError(m.id, -32601, 'Method not found.'));
      return send(200, { jsonrpc: '2.0', id: m.id, result });
    } catch { return send(400, rpcError(null, -32700, 'Invalid JSON request.')); }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.once('listening', () => {
    try { cleanOrphans(root,config.token); } catch { /* Never prevent startup. */ }
  });
  server.stopJobs = async () => {
    const stopping=queue.stop();
    media.clear();
    try { await stopping; } finally { media.clear(); }
  };
  server.on('close', () => { void server.stopJobs(); });
  return server;
}

export function serverOptions(args, config = {}) {
  const { values } = parseArgs({ args, options: {
    drafts: { type: 'boolean', default: false },
    concurrency: { type: 'string', multiple: true },
    'queue-size': { type: 'string', multiple: true }
  } });
  function numberOption(flag, fallback) {
    const entries = values[flag];
    if (entries === undefined) return fallback;
    if (entries.length !== 1 || !/^[0-9]+$/.test(entries[0]))
      throw Error('Specify --' + flag + ' once with a decimal integer.');
    return Number(entries[0]);
  }
  return { drafts: values.drafts, ...queueLimits({
    maxConcurrent: numberOption('concurrency', config.maxConcurrent),
    maxQueued: numberOption('queue-size', config.maxQueued)
  }) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const configPath = join(ROOT, 'local.config.json');
  if (!existsSync(configPath)) { console.error('Run node setup.mjs first.'); process.exit(1); }
  if (process.platform !== 'win32' && (statSync(configPath).mode & 0o077) !== 0) {
    console.error('Config contains a secret; set chmod 600 local.config.json before starting.'); process.exit(1);
  }
  let config;
  try { config = configOK(JSON.parse(readFileSync(configPath, 'utf8'))); }
  catch { console.error('Invalid local.config.json.'); process.exit(1); }
  if (!existsSync(config.agyPath)) { console.error('Configured Antigravity executable not found.'); process.exit(1); }
  mkdirSync(join(ROOT, 'work'), { recursive: true, mode: 0o700 });
  let options;
  try { options = serverOptions(process.argv.slice(2), config); }
  catch (error) { console.error(error.message); process.exit(1); }
  const { drafts } = options;
  const server = createExecutor(config, options);
  server.listen(config.port, '127.0.0.1', () => console.log('Listening on http://127.0.0.1:' + config.port + '/mcp | drafts: ' + (drafts ? 'ENABLED (registered draft targets only)' : 'OFF')));
  let stopping = false;
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => {
    if (stopping) return;
    stopping = true;
    const closing = new Promise(resolve => server.close(resolve));
    await Promise.all([closing, server.stopJobs()]);
    process.exit(0);
  });
}
