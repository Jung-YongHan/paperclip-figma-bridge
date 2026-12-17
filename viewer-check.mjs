// Optional, standalone viewer diagnostic. No project image, file registration,
// bridge token, or MCP request is needed. Only the viewer uses the local CLI.
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, realpathSync, rmSync,
} from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { runAgy } from './server.mjs';
import { reviewImages } from './inspect.mjs';

const here = fileURLToPath(import.meta.url);
const reasons = new Set([
  'no_view', 'no_call', 'path_mismatch', 'tool_error', 'denied', 'no_observation',
  'proof_missing', 'proof_mismatch', 'output_unrecognized', 'view_failed', 'viewer_timeout',
  'unsupported_tool', 'bad_response', 'invalid_trace', 'unsafe_view', 'no_pixels',
  'output_empty', 'invalid_path', 'other_tool',
]);

function chunk(type, bytes) {
  const out = Buffer.alloc(bytes.length + 12);
  out.writeUInt32BE(bytes.length);
  out.write(type, 4);
  bytes.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
  return out;
}

function sample() {
  const width = 390, height = 844, stride = 1 + 3 * width;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc(stride * height, 255);
  for (let y = 0; y < height; y++) {
    const start = y * stride;
    rows[start] = 0;
    for (let x = 0; x < width; x++) {
      const color = (x-118)**2 + (y-146)**2 <= 80**2 ? 0x2455bf :
        y >= 314 && y < 497 && Math.abs(x-240) <= (y-314)/2 ? 0xe77615 :
        y >= 614 && y < 760 && x >= 40 && x < 350 ? 0x087665 : 0xffffff;
      rows.writeUIntBE(color, start + 1 + 3*x, 3);
    }
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

function viewerConfig(root) {
  const fd = openSync(join(root, 'local.config.json'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.size > 65536 || s.uid !== process.getuid() || (s.mode & 0o077)) throw Error();
    const {version, agyPath, model} = JSON.parse(readFileSync(fd, 'utf8'));
    if (version !== 1 || typeof agyPath !== 'string' || !isAbsolute(agyPath) ||
      (model != null && (typeof model !== 'string' || !/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(model)))) throw Error();
    // The stream reader parses the third URL component even in viewer mode.
    return {agyPath, model, fileUrl:'https://example.invalid/design/ViewerOnly'};
  } finally { closeSync(fd); }
}

export async function viewerCheck({root = dirname(here), argv = [], log = console.log,
  review = reviewImages, signal = new AbortController().signal} = {}) {
  let cwd, reason = 'invalid_config';
  try {
    if (argv.length) reason = 'unexpected_arguments';
    else {
      const cfg = viewerConfig(root);
      reason = 'unsafe_view';
      const work = join(realpathSync.native(root), 'work');
      mkdirSync(work, {recursive:true, mode:0o700});
      const dir = lstatSync(work);
      if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o022)) throw Error();
      cwd = mkdtempSync(join(work, 'viewer-check-'));
      reason = 'view_failed';
      const nodeId = '1:1';
      const result = await review({staged:new Map([[nodeId, sample()]]), runner:runAgy, cfg,
        op:'review', signal, cwd, args:{nodeId}});
      const code = result.diagnostics?.[nodeId];
      if (reasons.has(code)) reason = code;
      else if (code === 'viewed' && !signal.aborted &&
        result.views?.some(v=>v.nodeId === nodeId && typeof v.evidence === 'string' && v.evidence.trim()))
        reason = 'viewed';
    }
  } catch { /* Use the safe stage code only. */ }
  finally {
    if (cwd) {
      try { rmSync(cwd, {recursive:true, force:true}); }
      catch { reason = 'cleanup_failed'; }
    }
  }
  log('Viewer check · ' + reason);
  return reason === 'viewed';
}

if (process.argv[1] === here) {
  const controller = new AbortController();
  for (const name of ['SIGINT','SIGTERM']) process.once(name, ()=>controller.abort());
  if (!await viewerCheck({argv:process.argv.slice(2), signal:controller.signal})) process.exitCode = 1;
}
