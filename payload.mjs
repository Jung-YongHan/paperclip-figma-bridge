// Pure decoder for bytes already attributed to an authenticated Figma tool call.
// A PNG carries no trustworthy target identity. The caller MUST bind invocation,
// node ID, tool, and bytes before calling this module. No I/O or URL resolution.
import { inflateSync } from 'node:zlib';
import { imageType } from './assets.mjs';

const ID = /^\d{1,18}:\d{1,18}$/;
const INSTANCE_ID = /^I\d{1,18}:\d{1,18}(?:;\d{1,18}:\d{1,18}){1,8}$/;
const PNG_LIMIT = 8 * 1024 * 1024;
const ENVELOPE_LIMIT = 12 * 1024 * 1024; // Includes possible base64 expansion.
const MAX_NODES = 30_000, MAX_DEPTH = 64, MAX_ROWS = 512, MAX_CHARS = 16_000;
const CONTAINERS = new Set(['DOCUMENT', 'CANVAS', 'PAGE', 'SECTION', 'COMPONENT', 'COMPONENT_SET',
  'FRAME', 'GROUP', 'INSTANCE', 'BOOLEAN_OPERATION', 'TRANSFORM_GROUP', 'TABLE', 'SLOT', 'SYMBOL']);
const TYPES = new Set([...CONTAINERS, 'VECTOR', 'RECTANGLE', 'ROUNDED_RECTANGLE', 'ELLIPSE', 'LINE',
  'REGULAR_POLYGON', 'POLYGON', 'STAR', 'TEXT', 'SLICE', 'SHAPE_WITH_TEXT', 'CONNECTOR', 'STICKY',
  'STAMP', 'CODE_BLOCK', 'WIDGET', 'EMBED', 'LINK_UNFURL', 'HIGHLIGHT', 'WASHI_TAPE', 'SHAPE']);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
function check(ok) { if (!ok) throw Error(); }

// Tool timestamps are formatting, never proof of origin or file freshness.
// Strip exactly one pair, anchored before the payload and within a short prefix.
const timestamp = String.raw`\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)`;
const toolHeader = new RegExp('^Created At: (' + timestamp + ')\\r?\\nCompleted At: (' + timestamp + ')\\r?\\n');
function withoutHeader(text) {
  if (!text.startsWith('Created At:')) return text;
  const match = toolHeader.exec(text.slice(0, 128));
  check(match && Number.isFinite(Date.parse(match[1])) && Number.isFinite(Date.parse(match[2])));
  return text.slice(match[0].length).trimStart();
}

// Some clients flatten Figma's post-metadata reminder onto its own line.
// Only recognize the short reminder after a fully closed XML document.
function metadataFooter(tail) {
  if (tail.length > 384 || !/^[ \t]*\r?\n/.test(tail)) return false;
  const note = tail.trim().replace(/\s+/g, ' ');
  return /^IMPORTANT: After you call this tool, you MUST call get_design_context if (?:trying|you intend) to implement the design, since this tool only returns metadata\.(?: If you do not call get_design_context, the agent will (?:not be able|be unable) to implement the design\.)?$/.test(note);
}

// Reject deep nesting, duplicate keys (including escaped spellings) and excessive
// token counts before JSON.parse can construct a very large object graph.
function json(text) {
  const stack = [];
  let budget = 500_000;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const start = i;
      while (++i < text.length && text[i] !== '"') if (text[i] === '\\') i++;
      check(i < text.length && --budget > 0);
      let after = i + 1;
      while (after < text.length && /\s/.test(text[after])) after++;
      if (text[after] === ':') {
        const keys = stack.at(-1);
        check(keys && i - start <= 256);
        const key = JSON.parse(text.slice(start, i + 1));
        check(!keys.has(key));
        keys.add(key);
      }
    } else if (c === '[' || c === '{') {
      check(stack.length < 160 && --budget > 0);
      stack.push(c === '{' ? new Set() : null);
    } else if (c === ']' || c === '}') {
      check(stack.length && Boolean(stack.pop()) === (c === '}'));
    } else if (c === ',') check(--budget > 0);
  }
  check(!stack.length);
  return JSON.parse(text);
}

function unwrap(data, nodeId, image = false) {
  for (let i = 0; i < 5 && object(data); i++) {
    check(!data.isError && !data.error && !data.err && !data.isTruncated &&
      (!Object.hasOwn(data, 'nodeId') || data.nodeId === nodeId));
    if (Object.hasOwn(data, 'result')) {
      check(!data.truncated && !Object.hasOwn(data, 'content'));
      if (image) check(Object.keys(data).every(k => ['jsonrpc', 'id', 'result', 'nodeId'].includes(k)));
      data = data.result;
    } else if (Object.hasOwn(data, 'content')) {
      check(!data.truncated && Array.isArray(data.content));
      if (image) check(Object.keys(data).every(k => ['content', 'isError', 'nodeId'].includes(k)));
      data = data.content;
    } else return data;
  }
  return data;
}

function mcpImage(data, nodeId) {
  const value = unwrap(data, nodeId, true);
  if (Array.isArray(value)) check(value.length === 1);
  const image = Array.isArray(value) ? value[0] : value;
  check(object(image) && image.type === 'image' && image.mimeType === 'image/png' &&
    (!Object.hasOwn(image, 'nodeId') || image.nodeId === nodeId) &&
    Object.keys(image).every(key => ['type', 'mimeType', 'data', 'nodeId'].includes(key)));
  return decodeImage(image.data);
}

function decodeImage(s) {
  check(typeof s === 'string' && s.length <= Math.ceil(PNG_LIMIT / 3) * 4 &&
    s.length % 4 === 0 && /^[a-zA-Z0-9+/]+={0,2}$/.test(s));
  const png = Buffer.from(s, 'base64');
  check(png.length <= PNG_LIMIT && png.toString('base64') === s);
  return png;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const x = Math.abs(p - a), y = Math.abs(p - b), z = Math.abs(p - c);
  return x <= y && x <= z ? a : y <= z ? b : c;
}

// Indexed PNGs require unfiltering to verify that all indices exist in PLTE.
function checkIndices(row, previous, filter, depth, width, count) {
  for (let i = 0; i < row.length; i++) {
    const a = row[i - 1] || 0, b = previous?.[i] || 0, c = previous?.[i - 1] || 0;
    if (filter === 1) row[i] += a;
    if (filter === 2) row[i] += b;
    if (filter === 3) row[i] += (a + b) >> 1;
    if (filter === 4) row[i] += paeth(a, b, c);
  }
  for (let x = 0; x < width; x++) {
    const bit = x * depth;
    check(((row[bit >> 3] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1)) < count);
  }
}

function pngBytes(png) {
  check(png.length <= PNG_LIMIT && imageType(png) === 'png');
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  const depth = png[24], color = png[25], interlace = png[28];
  const channels = [1, 0, 3, 1, 2, 0, 4][color];
  const depths = color === 0 ? [1, 2, 4, 8, 16] : color === 3 ? [1, 2, 4, 8] : [8, 16];
  check(channels && depths.includes(depth) && !png[26] && !png[27] && interlace <= 1);
  const kept = [png.subarray(0, 8)], blocks = [];
  let palette = 0, transparent = false, ended = false, chunks = 0;
  for (let i = 8; i < png.length;) {
    const n = png.readUInt32BE(i), type = png.toString('latin1', i + 4, i + 8);
    const end = i + n + 12;
    check(++chunks <= 8192 && /^[a-zA-Z]{2}[A-Z][a-zA-Z]$/.test(type));
    if (blocks.length && type !== 'IDAT') ended = true;
    if (type === 'IDAT') {
      check(!ended && (color !== 3 || palette));
      blocks.push(png.subarray(i + 8, end - 4));
    } else if (type === 'PLTE') {
      check(!palette && !blocks.length && !transparent && color !== 0 && color !== 4);
      check(n && n % 3 === 0 && n <= 768 && (color !== 3 || n / 3 <= (1 << depth)));
      palette = n / 3;
    } else if (type === 'tRNS') {
      check(!transparent && !blocks.length &&
        ((color === 3 && n && n <= palette) || (color === 0 && n === 2) || (color === 2 && n === 6)));
      transparent = true;
    } else if (type !== 'IHDR' && type !== 'IEND') {
      // Drop metadata (including text, URLs, EXIF and compressed profiles).
      // Never pass unknown critical chunks or animation frames to a decoder.
      check(/^[a-z]/.test(type) && type !== 'fcTL' && type !== 'fdAT');
      i = end;
      continue;
    }
    kept.push(png.subarray(i, end));
    i = end;
  }

  const passes = interlace ? [
    [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
    [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
  ] : [[0, 0, 1, 1]];
  const layout = [];
  let expected = 0;
  for (const [x, y, dx, dy] of passes) {
    if (x >= width || y >= height) continue;
    const w = Math.ceil((width - x) / dx), h = Math.ceil((height - y) / dy);
    const stride = Math.ceil(w * channels * depth / 8);
    expected += (stride + 1) * h;
    layout.push({ w, h, stride });
  }
  check(expected <= 64 * 1024 * 1024);
  const compressed = Buffer.concat(blocks);
  const { buffer, engine } = inflateSync(compressed, { info: true, maxOutputLength: expected });
  check(engine.bytesWritten === compressed.length && buffer.length === expected);
  let offset = 0;
  for (const { w, h, stride } of layout) {
    let previous;
    for (let y = 0; y < h; y++) {
      const filter = buffer[offset++];
      check(filter <= 4);
      if (color === 3 && palette < (1 << depth)) {
        const row = buffer.subarray(offset, offset + stride);
        checkIndices(row, previous, filter, depth, w, palette);
        previous = row;
      }
      offset += stride;
    }
  }
  return Buffer.concat(kept);
}

function kind(raw) {
  check(typeof raw === 'string' && /^[a-zA-Z_-]{1,40}$/.test(raw));
  const type = raw.toUpperCase().replaceAll('-', '_');
  check(TYPES.has(type));
  return type;
}

// Figma's metadata dialect only: quoted attributes, nested or self-closing
// layer tags. No browser HTML parsing, DTD, entity resolution, JSX or scripts.
function xml(text) {
  const stack = [];
  let root, nodes = 0;
  const open = /<([A-Za-z_-]{1,40})/y;
  const close = /<\/([A-Za-z_-]{1,40})\s*>/y;
  const attr = /\s+([A-Za-z_][\w.:-]{0,79})\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
  const end = /\s*(\/?)>/y;
  const preamble = /^<\?xml\s+version=["']1\.0["'](?:\s+encoding=["']UTF-8["'])?\s*\?>/i;
  let i = preamble.exec(text)?.[0].length || 0;
  function match(re) {
    re.lastIndex = i;
    const result = re.exec(text);
    if (result) i = re.lastIndex;
    return result;
  }
  while (i < text.length) {
    const start = text.indexOf('<', i);
    if (start < 0 && root && !stack.length && metadataFooter(text.slice(i))) break;
    check(start >= 0 && (!text.slice(i, start).trim() || stack.at(-1)?.node.type === 'TEXT'));
    i = start;
    const closing = match(close);
    if (closing) {
      check(stack.pop()?.tag === closing[1]);
      continue;
    }
    const tag = match(open)?.[1];
    check(tag && ++nodes <= MAX_NODES && stack.length < MAX_DEPTH);
    const node = Object.create(null);
    node.type = kind(tag);
    node.children = [];
    const attrs = new Set();
    let ending;
    while (!(ending = match(end))) {
      const pair = match(attr);
      check(pair && !attrs.has(pair[1]) && attrs.size < 80);
      const key = pair[1], value = pair[2] ?? pair[3];
      check(!/&(?!amp;|lt;|gt;|quot;|apos;|#\d{1,7};|#x[a-fA-F0-9]{1,6};)/.test(value));
      attrs.add(key);
      if (['id', 'x', 'y', 'width', 'height', 'visible', 'hidden'].includes(key)) node[key] = value;
      if (['truncated', 'isTruncated', 'hasMore'].includes(key) && value !== 'false') node.truncated = true;
    }
    if (stack.length) stack.at(-1).node.children.push(node);
    else { check(!root); root = node; }
    if (!ending[1]) stack.push({ node, tag });
  }
  check(root && !stack.length);
  return root;
}

function extract(value, nodeId, depth = 0) {
  check(depth <= 4);
  if (typeof value === 'string') {
    const s = value.trim();
    if (s.startsWith('<')) return xml(s);
    check(s.startsWith('{') || s.startsWith('['));
    return extract(json(s), nodeId, depth + 1);
  }
  const data = unwrap(value, nodeId);
  if (Array.isArray(data)) {
    check(data.length && data.length <= 64);
    for (const item of data) {
      check(!item?.isError && !item?.error && !item?.truncated && !item?.isTruncated && !item?.hasMore);
      if (item?.type === 'text' && typeof item.text === 'string' && !/^[<{\[]/.test(item.text.trimStart()))
        check(!/\b(?:truncated|omitted|offloaded|size_limit)\b/i.test(item.text));
    }
    const parts = data.filter(item => item?.type === 'text' && typeof item.text === 'string' &&
      /^[<{\[]/.test(item.text.trimStart()));
    check(parts.length === 1);
    return extract(parts[0], nodeId, depth + 1);
  }
  if (typeof data === 'string') return extract(data, nodeId, depth + 1);
  check(object(data));
  if (data.type === 'text' && typeof data.text === 'string' && !data.id) {
    check(!data.truncated);
    return extract(data.text, nodeId, depth + 1);
  }
  if (data.nodes || data.document || data.metadata) check(!data.truncated);
  if (data.nodes) {
    const node = data.nodes[nodeId]?.document;
    check(node?.id === nodeId);
    return node;
  }
  if (object(data.document)) return data.document;
  if (Object.hasOwn(data, 'metadata') && !data.id) return extract(data.metadata, nodeId, depth + 1);
  return data;
}

// Deliberately excludes ALL user-controlled prose (even names and text labels),
// style payloads, links, plugin fields and markup. Only normalized numeric IDs,
// parent relations, allowlisted node types, numeric bounds and visibility remain.
function summarize(root, nodeId) {
  let target, count = 0;
  const seen = new Set();
  function find(node, depth) {
    check(object(node) && ++count <= MAX_NODES && depth <= MAX_DEPTH);
    check(typeof node.id === 'string' && (ID.test(node.id) || INSTANCE_ID.test(node.id)) && !seen.has(node.id));
    seen.add(node.id);
    if (node.id === nodeId) target = node;
    if (node.children == null) return;
    check(Array.isArray(node.children));
    for (const child of node.children) find(child, depth + 1);
  }
  find(root, 1);
  check(target);
  let summary = 'id parent type bounds(x,y,width,height) [absolute] [hidden]';
  let nodeCount = 0, truncated = false;
  const sectionIds = [];
  const pending = [[target, '-']];
  for (const [node, parent] of pending) {
    const type = kind(node.type);
    const absolute = object(node.absoluteBoundingBox), box = absolute ? node.absoluteBoundingBox : node;
    const values = ['x', 'y', 'width', 'height'].map((field, index) => {
      const raw = box[field];
      if (raw == null) return '?';
      const n = typeof raw === 'number' || (typeof raw === 'string' &&
        /^-?(?:\d{1,12}(?:\.\d{1,20})?|\.\d{1,20})(?:[Ee][+-]?\d{1,3})?$/.test(raw)) ? Number(raw) : NaN;
      if (!Number.isFinite(n) || Math.abs(n) > 1e9 || (index > 1 && n < 0)) {
        truncated = true;
        return '?';
      }
      return n;
    });
    const hidden = node.visible === false || node.visible === 'false' || node.hidden === true || node.hidden === 'true';
    const row = [node.id, parent, type, values.join(','), absolute && 'absolute', hidden && 'hidden'].filter(Boolean).join(' ');
    if (nodeCount >= MAX_ROWS || summary.length + row.length + 1 > MAX_CHARS) { truncated = true; break; }
    summary += '\n' + row;
    nodeCount++;
    const container = CONTAINERS.has(type);
    if (container && parent === nodeId && !hidden && ID.test(node.id) && sectionIds.length < 12)
      sectionIds.push(node.id);
    if ((container && !node.children) || node.truncated || node.hasMore || node.isTruncated) truncated = true;
    if (node.children?.length) {
      check(container);
      for (const child of node.children) pending.push([child, node.id]);
    }
  }
  return { summary, sectionIds, truncated, nodeCount };
}

export function parsePayload(bytes, tool, nodeId) {
  try {
    check(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= ENVELOPE_LIMIT);
    check(typeof nodeId === 'string' && ID.test(nodeId));
    check(['get_screenshot', 'get_metadata', 'get_design_context'].includes(tool));
    const input = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    if (tool === 'get_screenshot' && input[0] === 0x89) return { png: pngBytes(input) };
    const text = withoutHeader(new TextDecoder('utf-8', { fatal: true }).decode(input).trim());
    if (tool === 'get_screenshot') {
      // A CLI may flatten a single MCP image into its base64 text. Require
      // the entire payload to be that one PNG, never a fragment or a URL.
      const raw = text.replace(/^data:image\/png;base64,/, '');
      return { png: pngBytes(raw.startsWith('iVBORw0KGgo') ? decodeImage(raw) : mcpImage(json(text), nodeId)) };
    }
    return summarize(extract(text, nodeId), nodeId);
  } catch { throw Error('Unsupported Figma tool payload.'); }
}
