// Only the server supplies roots and start time. A provider's path is untrusted.
// The caller must still verify the response envelope, operation and node IDs.
import fs from 'node:fs';
import { isAbsolute, normalize } from 'node:path';

const C = fs.constants;
const big = { bigint: true };
const MAX_BYTES = 12 * 1024 * 1024;
const types = new Set(['xml', 'json', 'txt', 'png', 'bin', 'tmp', 'dat', 'base64',
  'b64', 'text', 'data', 'out', 'blob', 'raw', 'jsonl']);

function check(value, reason='unsafe') {
  if (!value) throw Object.assign(Error(),{reason});
}

function absolute(path) {
  return typeof path === 'string' && isAbsolute(path) && path === normalize(path) &&
    !path.endsWith('/') && !/[\\\p{Cc}\p{Cf}\p{Cs}]/u.test(path);
}

function validateName(name, file) {
  if (!file && name === '.system_generated') return;
  check(/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(name));
  check(!/(?:^|[._-])(?:logs?|config|settings|auth|oauth|credentials?|keys?|tokens?|secrets?|cookies?|passwords?|id_rsa)(?:$|[._-])/i.test(name));
  if (file && name.includes('.')) check(types.has(name.split('.').at(-1).toLowerCase()));
}

function same(a, b) {
  check(a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.mode === b.mode, 'changed');
  if (a.isFile()) {
    check(a.nlink === b.nlink && a.size === b.size && a.ctimeNs === b.ctimeNs &&
      a.birthtimeNs === b.birthtimeNs && a.mtimeNs === b.mtimeNs, 'changed');
  }
}

function read({ path, roots, startedAt, maxBytes = MAX_BYTES }, handles) {
  check(typeof process.getuid === 'function' && C.O_NOFOLLOW && C.O_DIRECTORY && C.O_NONBLOCK);
  check(absolute(path) && Array.isArray(roots) && roots.every(absolute));
  check(Number.isSafeInteger(startedAt) && startedAt > 0);
  check(Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= MAX_BYTES);
  const root = roots.find(dir => path.startsWith(dir + '/'));
  check(root);
  const parts = path.slice(1).split('/');
  const rootIndex = root.slice(1).split('/').length - 1;
  for (let i = rootIndex + 1; i < parts.length; i++) validateName(parts[i], i === parts.length - 1);

  const uid = BigInt(process.getuid());
  const flags = C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK | C.O_NOCTTY;
  let current = '';
  for (let i = 0; i < parts.length; i++) {
    current += '/' + parts[i];
    const file = i === parts.length - 1;
    // On Linux descend via the pinned parent, not a replaceable path prefix.
    // macOS has no equivalent /proc mount. Pin and recheck every component.
    const name = i > 0 && process.platform === 'linux'
      ? '/proc/self/fd/' + handles.at(-1).fd + '/' + parts[i] : current;
    const entry = fs.lstatSync(name, big);
    check(file ? entry.isFile() : entry.isDirectory());
    if (i >= rootIndex) check(entry.uid === uid && !(entry.mode & 0o022n));
    if (file) {
      check(entry.nlink === 1n && entry.size > 0n);
      check(entry.size <= BigInt(maxBytes), 'too_large');
      // Compare nanoseconds to avoid accepting a file a whole millisecond older.
      const floor = (BigInt(startedAt) - 1n) * 1_000_000n;
      check(entry.birthtimeNs > floor && entry.mtimeNs > floor, 'stale');
    }
    const fd = fs.openSync(name, file ? flags : flags | C.O_DIRECTORY);
    handles.push({ fd, current, entry });
    same(entry, fs.fstatSync(fd, big));
  }

  function verify() {
    for (const { fd, current, entry } of handles) {
      same(entry, fs.fstatSync(fd, big));
      same(entry, fs.lstatSync(current, big));
    }
    check(fs.realpathSync.native(root) === root && fs.realpathSync.native(path) === path);
  }
  verify();
  const { fd, entry } = handles.at(-1);
  const bytes = Buffer.alloc(Number(entry.size));
  let offset = 0;
  while (offset < bytes.length) {
    const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
    check(count > 0);
    offset += count;
  }
  verify();
  return bytes;
}

export function readSpill(options) {
  const handles = [];
  try {
    return read(options, handles);
  } catch (e) {
    const reason = ['unsafe','changed','too_large','stale'].includes(e?.reason) ? e.reason :
      e?.code==='ENOENT' ? 'missing' : ['EACCES','EPERM'].includes(e?.code) ? 'denied' : 'unreadable';
    throw Object.assign(Error('Unavailable local response.'), {reason});
  } finally {
    for (const { fd } of handles.reverse()) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}
