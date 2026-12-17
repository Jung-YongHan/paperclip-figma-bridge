// Optional REST reads. Callers resolve the registered Design URL before calling.
import { imageType } from './assets.mjs';
import { canonicalUrl } from './files.mjs';

const ID = /^\d{1,18}:\d{1,18}$/;
const VERSION = /^[\w.:-]{1,128}$/;
const CONTAINERS = new Set(['DOCUMENT', 'CANVAS', 'SECTION', 'GROUP', 'FRAME', 'COMPONENT',
  'COMPONENT_SET', 'INSTANCE', 'BOOLEAN_OPERATION', 'TABLE']);
const MAX_CALLS = 5, BATCH = 12, MAX_CHARS = 16_000;
const NODE_BYTES = 2 * 1024 * 1024, PNG_BYTES = 16 * 1024 * 1024;

class ReadError extends Error {
  constructor(reason, code = 'FIGMA_READ_FAILED') {
    super(reason);
    this.code = code;
  }
}
function check(ok, reason, code) {
  if (!ok) throw new ReadError(reason, code);
}

async function bounded(response, max, signal) {
  if (response.redirected || response.status !== 200 || !response.body) {
    await response.body?.cancel();
    const status = Number(response.status);
    if (Number.isInteger(status) && status >= 300 && status < 600)
      throw new ReadError('Figma read failed (HTTP ' + status + ').', 'FIGMA_HTTP_' + status);
    throw new ReadError('Unexpected or redirected Figma response.');
  }
  const message = 'Figma response exceeded the size limit.';
  if (Number(response.headers.get('content-length')) > max) {
    await response.body.cancel();
    throw new ReadError(message, 'FIGMA_TOO_LARGE');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    size += chunk.byteLength;
    if (size > max) throw new ReadError(message, 'FIGMA_TOO_LARGE');
    chunks.push(chunk);
  }
  signal.throwIfAborted();
  return Buffer.concat(chunks, size);
}

// The token is sent to the fixed REST origin only. Never relay a signed URL, the
// response body, a transport exception or a caller's abort reason in an error.
async function withClient({ fileUrl, nodeId, token, signal, request = fetch }, run) {
  check(typeof nodeId === 'string' && ID.test(nodeId), 'Invalid Figma node ID.', 'FIGMA_INVALID_INPUT');
  check(typeof token === 'string' && /^[!-~]{8,1024}$/.test(token),
    'A Figma read token is required.', 'FIGMA_INVALID_INPUT');
  check(signal == null || signal instanceof AbortSignal, 'Invalid cancellation signal.', 'FIGMA_INVALID_INPUT');
  let key;
  try { key = new URL(canonicalUrl(fileUrl)).pathname.split('/')[2]; }
  catch { throw new ReadError('Invalid Figma file URL.', 'FIGMA_INVALID_INPUT'); }
  const deadline = AbortSignal.timeout(45_000);
  const combined = signal ? AbortSignal.any([deadline, signal]) : deadline;
  const options = { redirect: 'error', credentials: 'omit', signal: combined };
  async function api(path, params, maxBytes) {
    const endpoint = new URL('https://api.figma.com/v1/' + path);
    endpoint.search = new URLSearchParams(params);
    combined.throwIfAborted();
    const response = await request(endpoint, { ...options, headers: { 'X-Figma-Token': token } });
    const data = JSON.parse((await bounded(response, maxBytes, combined)).toString('utf8'));
    check(data && !data.err && !data.error, 'Figma did not return a usable result.');
    return data;
  }
  try {
    const result = await run({ key, api, request, options });
    combined.throwIfAborted();
    return result;
  } catch (error) {
    if (deadline.aborted) throw new ReadError('Figma read timed out.', 'FIGMA_TIMEOUT');
    if (combined.aborted) throw new ReadError('Figma read cancelled.', 'FIGMA_CANCELLED');
    if (error instanceof ReadError) throw error;
    throw new ReadError('Unable to read the Figma response.');
  }
}

function deliveryUrl(raw, token) {
  check(typeof raw === 'string' && raw.length > 0 && raw.length <= 8192 && !raw.includes(token),
    'No usable PNG was returned for this node.', 'FIGMA_NO_RENDER');
  check(URL.canParse(raw) && !/[\s\\]/.test(raw), 'Untrusted Figma image location.', 'FIGMA_UNTRUSTED_URL');
  const url = new URL(raw);
  const bucket = /^figma-alpha-api\.s3(?:[.-]us-west-2)?\.amazonaws\.com$/.test(url.hostname) &&
    /^\/(images|img)\//.test(url.pathname);
  const legacy = /^s3(?:[.-]us-west-2)?\.amazonaws\.com$/.test(url.hostname) &&
    /^\/figma-alpha-api\/(images|img)\//.test(url.pathname);
  const cdn = url.hostname === 's3-alpha.figma.com' && /^\/(images|img)\//.test(url.pathname);
  check(url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash &&
    (bucket || legacy || cdn), 'Untrusted Figma image location.', 'FIGMA_UNTRUSTED_URL');
  return url;
}

export async function readPng(input) {
  return withClient(input, async ({ key, api, request, options }) => {
    const { nodeId, token, version } = input;
    check(version == null || (typeof version === 'string' && VERSION.test(version) && !version.includes(token)),
      'Invalid Figma version.', 'FIGMA_INVALID_INPUT');
    const result = await api('images/' + key, {
      ids: nodeId, format: 'png', scale: '1', use_absolute_bounds: 'true', contents_only: 'true',
      ...(version ? { version } : {}),
    }, 65_536);
    const url = deliveryUrl(result.images?.[nodeId], token);
    options.signal.throwIfAborted();
    const bytes = await bounded(await request(url, options), PNG_BYTES, options.signal);
    let png = false;
    try { png = imageType(bytes) === 'png'; } catch {}
    check(png, 'Invalid or oversized Figma PNG.', 'FIGMA_INVALID_PNG');
    return bytes;
  });
}

function line(node, parent, token) {
  const name = typeof node.name === 'string' ? node.name.replaceAll(token, '[redacted]').slice(0, 512)
    .replace(/https?:\/\/\S+/gi, '[link]').replace(/\bfigd_[\w.-]+/g, '[redacted]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ') : '';
  const box = node.absoluteBoundingBox;
  const values = [box?.x, box?.y, box?.width, box?.height];
  const bounds = values.every(Number.isFinite) ? values.join(',') : '?';
  const type = typeof node.type === 'string' && /^[A-Z_]{1,40}$/.test(node.type) ? node.type : 'UNKNOWN';
  const label = name.length > 96 ? name.slice(0, 95) + '…' : name;
  return [node.id, parent, type, bounds, JSON.stringify(label), node.visible === false ? 'hidden' : '']
    .join(' ').trimEnd();
}

export async function readStructure(input) {
  return withClient(input, async ({ key, api }) => {
    const { nodeId, token } = input;
    const sectionIds = [], seen = new Set();
    let version = null, requestCount = 0, truncated = false;
    let summary = 'id parent type absolute(x,y,width,height) name [hidden]';
    function append(node, parent) {
      const row = line(node, parent, token);
      if (summary.length + 1 + row.length > MAX_CHARS) return false;
      if (typeof node.name === 'string' && node.name.length > 96) truncated = true;
      summary += '\n' + row;
      seen.add(node.id);
      return true;
    }

    // Get section IDs first, then omit depth for complete subtrees. A shallow
    // response may report empty child arrays at its depth boundary.
    const pending = [{ ids: [nodeId], shallow: true }];
    while (pending.length) {
      if (requestCount === MAX_CALLS) return finish(true);
      const { ids, shallow } = pending.shift();
      const root = requestCount === 0;
      const params = { ids: ids.join(',') };
      if (shallow) params.depth = '1';
      if (version) params.version = version;
      requestCount++;
      let data;
      try {
        data = await api('files/' + key + '/nodes', params, NODE_BYTES);
      } catch (error) {
        if (root || !(error instanceof ReadError) || error.code !== 'FIGMA_TOO_LARGE') throw error;
        // Split a wide batch, or descend one level inside a single large
        // section. Never repeat the same request or retry other errors.
        if (ids.length > 1) {
          const mid = Math.ceil(ids.length / 2);
          pending.unshift({ ids: ids.slice(0, mid) }, { ids: ids.slice(mid) });
        } else if (!shallow) pending.push({ ids, shallow: true });
        else truncated = true;
        continue;
      }
      if (root && typeof data.version === 'string' && VERSION.test(data.version) &&
          !data.version.includes(token)) version = data.version;
      if (version && data.version != null && data.version !== version) return finish(true);

      // Visit only requested documents. Scan each batch breadth first so that
      // a deeply nested branch cannot crowd out other sections' top layers.
      const scan = [], next = [];
      for (const id of ids) {
        const node = data.nodes?.[id]?.document;
        if (node?.id !== id) {
          check(!root, 'Figma did not return the requested node.', 'FIGMA_NODE_MISSING');
          truncated = true;
          continue;
        }
        if (root) append(node, '-');
        scan.push(node);
      }
      for (const node of scan) {
        if (!Array.isArray(node.children)) {
          if (CONTAINERS.has(node.type) || node.children != null) truncated = true;
          continue;
        }
        for (const child of node.children) {
          // Compound instance IDs can be displayed in complete results, but
          // must never become API parameters or suggested MCP section IDs.
          const id = child?.id;
          const instanceId = !shallow && typeof id === 'string' &&
            /^I\d{1,18}:\d{1,18}(?:;\d{1,18}:\d{1,18}){1,8}$/.test(id);
          if (typeof id !== 'string' || (!ID.test(id) && !instanceId) || seen.has(id)) {
            truncated = true;
            continue;
          }
          if (!append(child, node.id)) return finish(true);
          if (!CONTAINERS.has(child.type) && child.children == null) continue;
          if (!shallow) scan.push(child);
          else {
            if (root && child.visible !== false && sectionIds.length < BATCH) sectionIds.push(id);
            next.push(id);
          }
        }
      }
      for (let i = 0; i < next.length; i += BATCH) pending.push({ ids: next.slice(i, i + BATCH) });
    }
    return finish(truncated);

    function finish(incomplete) {
      return { summary, sectionIds, truncated: incomplete, nodeCount: seen.size, requestCount, version };
    }
  });
}
