// An ephemeral copy for the local viewer only. The check digits occur solely
// as pixels below the screenshot. Never put them into a prompt or filename.
import { randomInt } from 'node:crypto';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { imageType } from './assets.mjs';

const maxPng = 8 * 1024 * 1024;
const maxRaw = 64 * 1024 * 1024;

// Five columns per digit, most significant bit on the left.
const digits = [
  [14,17,17,17,17,17,14],
  [ 4,12, 4, 4, 4, 4,14],
  [14,17, 1, 2, 4, 8,31],
  [30, 1, 1,14, 1, 1,30],
  [ 2, 6,10,18,31, 2, 2],
  [31,16,16,30, 1, 1,30],
  [ 6, 8,16,30,17,17,14],
  [31, 1, 2, 4, 8, 8, 8],
  [14,17,17,14,17,17,14],
  [14,17,17,15, 1, 2,12],
];

function footer(code, width, channels, scale) {
  const stride = 1 + channels * width;
  const rows = Buffer.alloc(stride * 11 * scale, 255);
  const left = Math.floor((width - 40 * scale) / 2);
  for (let y = 0; y < 11 * scale; y++) {
    const offset = y * stride;
    rows[offset] = 0; // No filter. The first new row is independent of the screenshot.
    const row = Math.floor(y / scale) - 2;
    if (y < Math.floor(scale / 2)) {
      for (let x = 0; x < width; x++) ink(x, 80);
    } else if (row >= 0 && row < 7) {
      for (let i = 0; i < code.length; i++) {
        const bits = digits[code[i]][row];
        for (let col = 0; col < 5; col++) {
          if (!(bits & (16 >> col))) continue;
          const x = left + (7 * i + col) * scale;
          for (let dx = 0; dx < scale; dx++) ink(x + dx, 0);
        }
      }
    }
    function ink(x, shade) {
      const start = offset + 1 + channels * x;
      rows.fill(shade, start, start + Math.min(channels, 3));
    }
  }
  return rows;
}

function chunk(type, bytes) {
  const out = Buffer.alloc(bytes.length + 12);
  out.writeUInt32BE(bytes.length);
  out.write(type, 4);
  bytes.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
  return out;
}

function paeth(left, up, corner) {
  const value = left + up - corner;
  const a = Math.abs(value - left), b = Math.abs(value - up), c = Math.abs(value - corner);
  return a <= b && a <= c ? left : b <= c ? up : corner;
}

// Indexed PNG filters operate on packed bytes even at sub-byte pixel depths.
// Undo them in the private inflate buffer, then expand only real pixels into
// RGBA scanlines. The footer can now use opaque ink regardless of the palette.
function expand(rows, packed, width, depth, palette, alpha) {
  const stride = 1 + Math.ceil(width * depth / 8);
  const mask = (1 << depth) - 1;
  let out = 0;
  for (let start = 0; start < packed.length; start += stride) {
    const filter = packed[start];
    for (let i = start + 1; filter && i < start + stride; i++) {
      const left = i > start + 1 ? packed[i - 1] : 0;
      const up = start ? packed[i - stride] : 0;
      const corner = start && i > start + 1 ? packed[i - stride - 1] : 0;
      packed[i] += filter === 1 ? left : filter === 2 ? up :
        filter === 3 ? (left + up) >> 1 : paeth(left, up, corner);
    }
    rows[out++] = 0;
    for (let x = 0; x < width; x++) {
      const bit = x * depth;
      const index = (packed[start + 1 + (bit >> 3)] >> (8 - depth - (bit & 7))) & mask;
      if (index * 3 >= palette.length) return false;
      rows[out++] = palette[index * 3];
      rows[out++] = palette[index * 3 + 1];
      rows[out++] = palette[index * 3 + 2];
      rows[out++] = alpha?.[index] ?? 255;
    }
  }
  return true;
}

// The caller supplies the sanitized PNG from parsePayload. For unsupported
// formats or exhausted budgets, keep the original viewer path available.
export function proofCopy(png) {
  try {
    if (!Buffer.isBuffer(png) || png.length > maxPng || imageType(png) !== 'png') return null;
    const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
    const depth = png[24], color = png[25], indexed = color === 3;
    const channels = ({0:1, 2:3, 3:4, 6:4})[color];
    if (width < 180 || !channels || png[26] || png[27] || png[28]) return null;
    if (indexed ? ![1,2,4,8].includes(depth) : depth !== 8) return null;
    const scale = Math.min(16, Math.floor(width / 44));
    const totalHeight = height + 11 * scale;
    const stride = 1 + channels * width;
    if (totalHeight > 8192 || totalHeight * width > 32_000_000 || totalHeight * stride > maxRaw) return null;

    const chunks = [];
    let palette, alpha, count = 0;
    for (let i = 33; i < png.length - 12;) {
      const n = png.readUInt32BE(i);
      if (++count > 8190) return null;
      const type = png.toString('latin1', i + 4, i + 8);
      const bytes = png.subarray(i + 8, i + 8 + n);
      if (type === 'PLTE') {
        if (!n || n % 3 || n > 768 || color === 0 || palette || chunks.length) return null;
        if (indexed && n / 3 > (1 << depth)) return null;
        palette = bytes;
      } else if (type === 'tRNS') {
        if (!indexed || !palette || alpha || !n || n > palette.length / 3 || chunks.length) return null;
        alpha = bytes;
      } else if (type === 'IDAT') chunks.push(bytes);
      else return null;
      i += 12 + n;
    }
    if (indexed && !palette) return null;
    const compressed = Buffer.concat(chunks);
    const sourceStride = indexed ? 1 + Math.ceil(width * depth / 8) : stride;
    const expected = sourceStride * height;
    const {buffer: original, engine} = inflateSync(compressed, {info:true, maxOutputLength:expected});
    if (engine.bytesWritten !== compressed.length || original.length !== expected) return null;
    for (let pos = 0; pos < expected; pos += sourceStride) if (original[pos] > 4) return null;

    const rows = Buffer.alloc(stride * totalHeight);
    if (indexed) {
      if (!expand(rows, original, width, depth, palette, alpha)) return null;
    } else original.copy(rows);
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    footer(code, width, channels, scale).copy(rows, stride * height);
    const data = deflateSync(rows, {maxOutputLength:maxPng - 57});
    const header = Buffer.from(png.subarray(16, 29));
    header.writeUInt32BE(totalHeight, 4);
    if (indexed) {
      header[8] = 8;
      header[9] = 6;
    }
    const copy = Buffer.concat([png.subarray(0, 8), chunk('IHDR', header), chunk('IDAT', data), png.subarray(-12)]);
    if (copy.length > maxPng) return null;
    return {png:copy, code};
  } catch {
    return null;
  }
}
