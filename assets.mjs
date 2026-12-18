import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync,
  readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';

const MAX_BYTES = 8 * 1024 * 1024;
const types = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const check = (ok, reason = 'Invalid or unsupported image. Use a static PNG, JPEG or WebP.') => {
  if (!ok) throw new Error(reason);
};

export function validateAssetName(name) {
  check(typeof name === 'string' && /^[a-z][a-z0-9_-]{0,47}$/.test(name) &&
    !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(name),
  'Invalid asset alias. Use a lowercase letter, then lowercase letters, digits, underscores or hyphens. Maximum 48 characters.');
  return name;
}

function size(width, height) {
  check(width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 32_000_000,
    'Image exceeds the dimension limit or has no pixels.');
}

// Check container boundaries, dimensions and signatures. No rendering or eval.
export function imageType(b) {
  if (b.length >= 45 && b.toString('hex', 0, 8) === '89504e470d0a1a0a') {
    let pixels = false;
    for (let i = 8; i + 12 <= b.length;) {
      const n = b.readUInt32BE(i);
      const tag = b.toString('latin1', i + 4, i + 8);
      const end = i + 12 + n;
      check(end <= b.length && tag !== 'acTL');
      if (zlib.crc32) check(zlib.crc32(b.subarray(i + 4, end - 4)) === b.readUInt32BE(end - 4));
      if (i === 8) {
        check(tag === 'IHDR' && n === 13);
        size(b.readUInt32BE(i + 8), b.readUInt32BE(i + 12));
      } else check(tag !== 'IHDR');
      if (tag === 'IDAT' && n > 0) pixels = true;
      if (tag === 'IEND') {
        check(pixels && n === 0 && end === b.length);
        return 'png';
      }
      i = end;
    }
  } else if (b.length >= 24 && b.readUInt16BE(0) === 0xffd8 && b.readUInt16BE(b.length - 2) === 0xffd9) {
    let dimensions = false;
    for (let i = 2; i + 4 <= b.length;) {
      check(b[i++] === 0xff);
      while (b[i] === 0xff) i++;
      check(i + 3 <= b.length);
      const tag = b[i++];
      const n = b.readUInt16BE(i);
      check(n >= 2 && i + n <= b.length - 2);
      if ([0xc0, 0xc1, 0xc2].includes(tag)) {
        check(n >= 8);
        size(b.readUInt16BE(i + 5), b.readUInt16BE(i + 3));
        dimensions = true;
      }
      if (tag === 0xda) {
        check(dimensions && n >= 6 && i + n < b.length - 2);
        return 'jpg';
      }
      i += n;
    }
  } else if (b.length >= 26 && b.toString('latin1', 0, 4) === 'RIFF' &&
    b.toString('latin1', 8, 12) === 'WEBP' && b.readUInt32LE(4) === b.length - 8) {
    let pixels = false;
    let i = 12;
    while (i + 8 <= b.length) {
      const tag = b.toString('latin1', i, i + 4);
      const n = b.readUInt32LE(i + 4);
      i += 8;
      check(i + n <= b.length && tag !== 'ANIM' && tag !== 'ANMF');
      if (tag === 'VP8X') {
        check(n === 10 && !(b[i] & 2));
        size(1 + b.readUIntLE(i + 4, 3), 1 + b.readUIntLE(i + 7, 3));
      } else if (tag === 'VP8L') {
        check(n > 5 && b[i] === 0x2f);
        const bits = b.readUInt32LE(i + 1);
        size(1 + (bits & 16383), 1 + ((bits >>> 14) & 16383));
        pixels = true;
      } else if (tag === 'VP8 ') {
        check(n > 10 && b.toString('hex', i + 3, i + 6) === '9d012a');
        size(b.readUInt16LE(i + 6) & 16383, b.readUInt16LE(i + 8) & 16383);
        pixels = true;
      }
      i += n + (n & 1);
    }
    if (i === b.length && pixels) return 'webp';
  }
  throw new Error('Invalid or unsupported image. Use a static PNG, JPEG or WebP.');
}

function directory(path, create = false) {
  if (create) {
    try { mkdirSync(path, { mode: 0o700 }); }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return false;
  check(info.isDirectory() && !info.isSymbolicLink(), 'Expected a real asset directory without symbolic links.');
  return true;
}

// The operator and executor supply these directories, never an MCP argument.
// macOS exposes its temp directory through the standard /var and /tmp links.
function checkAncestors(path) {
  for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) {
    if (process.platform === 'darwin' && (dir === '/var' || dir === '/tmp') &&
        realpathSync(dir) === '/private' + dir) continue;
    check(directory(dir), 'Missing parent directory.');
  }
}

function registry(root, create = false) {
  const base = resolve(root);
  checkAncestors(base);
  const work = join(base, 'work');
  const folder = join(work, 'registered-assets');
  check(directory(base), 'Missing executor directory.');
  return directory(work, create) && directory(folder, create) ? folder : null;
}

function readImage(path) {
  const before = lstatSync(path);
  check(before.isFile() && before.nlink === 1 && !before.isSymbolicLink(), 'Expected a regular, unlinked image file.');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = fstatSync(fd);
    check(info.isFile() && info.nlink === 1 && info.dev === before.dev && info.ino === before.ino, 'Image file changed.');
    check(info.size > 0 && info.size <= MAX_BYTES, 'Image must be non-empty and at most 8 MiB.');
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      check(count > 0, 'Image changed during read.');
      offset += count;
    }
    const after = fstatSync(fd);
    check(info.size === after.size && info.ctimeMs === after.ctimeMs, 'Image changed during read.');
    return bytes;
  } finally { closeSync(fd); }
}

function entry(folder, name) {
  validateAssetName(name);
  check(folder && directory(join(folder, name)), 'Unknown asset alias.');
  const files = readdirSync(join(folder, name));
  const match = files.length === 1 && /^([0-9a-f]{64})\.(png|jpg|webp)$/.exec(files[0]);
  check(match, 'Invalid registry entry.');
  const path = join(folder, name, files[0]);
  const data = readImage(path);
  check(hash(data) === match[1] && imageType(data) === match[2], 'Asset integrity check failed.');
  const meta = { name, mime: types[match[2]], bytes: data.length, sha256: match[1] };
  return { path, data, meta, ext: match[2] };
}

// Compare the registered bytes at dispatch with the digest at submission.
export function loadAsset(root, name) {
  const {data,meta,ext}=entry(registry(root),name);
  return {data,meta,ext};
}
export function assetDigest(root, name) {
  return entry(registry(root), name).meta.sha256;
}

export function listAssets(root) {
  try {
    const folder = registry(root);
    return folder ? readdirSync(folder).filter(name => name !== '.DS_Store')
      .sort().map(name => entry(folder, name).meta) : [];
  } catch (e) {
    if (e.code) throw new Error('Could not read the local asset registry.');
    throw e;
  }
}

export function stageAsset(root, name, destinationDir) {
  validateAssetName(name);
  try {
    const { data, meta, ext } = entry(registry(root), name);
    const dir = resolve(destinationDir);
    checkAncestors(dir);
    check(directory(dir) && readdirSync(dir).length === 0, 'Expected an empty private staging directory.');
    const filename = 'asset.' + ext;
    writeFileSync(join(dir, filename), data, { flag: 'wx', mode: 0o400 });
    return { ...meta, filename };
  } catch (e) {
    if (e.code) throw new Error('Could not stage the registered image.');
    throw e;
  }
}

// Registration and removal are operator-only. Neither takes a remote URL.
function add(root, name, source) {
  validateAssetName(name);
  check(!/^[a-z][a-z0-9+.-]*:\/\//i.test(source) && !/^[\\/]{2}/.test(source), 'Use a local path.');
  const absolute = resolve(source);
  checkAncestors(absolute);
  const data = readImage(absolute);
  const ext = imageType(data);
  const sha256 = hash(data);
  const folder = join(registry(root, true), name);
  try { mkdirSync(folder, { mode: 0o700 }); }
  catch (e) {
    if (e.code === 'EEXIST') throw new Error('Alias already registered. Choose a new version or remove it first.');
    throw e;
  }
  const path = join(folder, sha256 + '.' + ext);
  try { writeFileSync(path, data, { flag: 'wx', mode: 0o400 }); }
  catch (e) {
    if (e.code !== 'EEXIST') {
      try { unlinkSync(path); } catch {}
      try { rmdirSync(folder); } catch {}
    }
    throw e;
  }
  return { name, mime: types[ext], bytes: data.length, sha256 };
}

function remove(root, name) {
  const folder = registry(root);
  const { path } = entry(folder, name);
  unlinkSync(path);
  rmdirSync(join(folder, name));
  return { removed: name };
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === self) {
  const root = dirname(self);
  const [op, ...args] = process.argv.slice(2);
  try {
    let result;
    if (op === 'add' && args.length === 2) result = add(root, ...args);
    else if (op === 'remove' && args.length === 1) result = remove(root, ...args);
    else if (op === 'list' && args.length === 0) result = listAssets(root);
    else throw new Error('Usage: node assets.mjs add NAME PATH | list | remove NAME');
    console.log(JSON.stringify(result, null, 2));
  } catch (e) {
    console.error(e.code ? 'Asset operation failed (' + e.code + ').' : e.message);
    process.exitCode = 1;
  }
}
