import test from 'node:test';
import assert from 'node:assert/strict';
import { readPng, readStructure } from './figma-read.mjs';

const token = 'figd_private_test_token';
const fileUrl = 'https://www.figma.com/design/ExampleKey/Example?node-id=9-9';
const nodeId = '51:8';
const imageUrl = 'https://figma-alpha-api.s3.us-west-2.amazonaws.com/images/abc?signature=private';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAAF0lEQVR42mOsmLWHgYGBgYGBiQEGECwAMrwB1AmqNTEAAAAASUVORK5CYII=', 'base64');
const input = { fileUrl, token, nodeId };

function frame(id, children, name = 'Section') {
  return { id, type: 'FRAME', name, children, absoluteBoundingBox: { x: 240, y: -0.5, width: 390, height: 844 } };
}
function nodes(entries, version = '123456') {
  return Response.json({ version, nodes: Object.fromEntries(entries.map(document => [document.id, { document }])) });
}
function images(raw) {
  return Response.json({ images: { [nodeId]: raw, '9:9': 'https://untrusted.invalid/' } });
}
function scripted(...responses) {
  const calls = [];
  const request = async (url, options) => {
    calls.push({ url: new URL(url), options });
    const next = responses.shift();
    if (typeof next === 'function') return next(url, options);
    return next;
  };
  return { request, calls };
}

test('Reads only the target subtree, pinning its version across breadth-first batches', async () => {
  const children = Array.from({ length: 13 }, (_, i) => frame('7:' + i, []));
  const nested = frame('8:1', [{ id: '8:2', type: 'TEXT', name: 'Label', characters: 'Private copy' }]);
  const { request, calls } = scripted(
    nodes([frame(nodeId, children, 'Root'), frame('9:9', [], 'Unrelated')]),
    nodes(children.slice(0, 12).map((node, i) => frame(node.id, i ? [] : [nested]))),
    nodes([children[12]]),
  );
  const report = await readStructure({ ...input, request });
  assert.equal(report.version, '123456');
  assert.equal(report.requestCount, 3);
  assert.equal(report.nodeCount, 16);
  assert.equal(report.truncated, false);
  assert.deepEqual(report.sectionIds, children.slice(0, 12).map(child => child.id));
  assert.match(report.summary, /51:8 - FRAME 240,-0.5,390,844 "Root"/);
  assert.match(report.summary, /8:2 8:1 TEXT \? "Label"/);
  assert.doesNotMatch(report.summary, /Unrelated|Private copy|9:9/);
  assert.deepEqual(calls.map(c => c.url.searchParams.get('ids')), [nodeId, report.sectionIds.join(','), '7:12']);
  for (const [index, { url, options }] of calls.entries()) {
    assert.equal(url.origin + url.pathname, 'https://api.figma.com/v1/files/ExampleKey/nodes');
    assert.equal(url.searchParams.get('depth'), index ? null : '1');
    assert.equal(url.searchParams.get('version'), index ? '123456' : null);
    assert.equal(url.href.includes(token), false);
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.deepEqual(options.headers, { 'X-Figma-Token': token });
    assert.equal(options.signal, calls[0].options.signal);
  }
});

test('Covers all 139 layers of a six-level screen in two requests, including nested instance descendants', async () => {
  let next = 2;
  const widths = [3, 3, 2, 2, 1, 1];
  function make(depth) {
    const id = '6:' + next++;
    if (depth === widths.length) return { id: 'I10:1;' + id, type: 'TEXT', name: 'Value ' + id };
    const group = frame(id, Array.from({ length: widths[depth] }, () => make(depth + 1)), 'Property ' + id);
    if (depth === 5) group.type = 'INSTANCE';
    return group;
  }
  const root = make(0);
  const { request, calls } = scripted(
    nodes([frame(nodeId, root.children.map(section => frame(section.id, [], section.name)))]),
    nodes(root.children),
  );
  const report = await readStructure({ ...input, request });
  assert.equal(report.truncated, false);
  assert.equal(report.nodeCount, 139);
  assert.equal(new Set(report.summary.split('\n').slice(1).map(line => line.split(' ')[0])).size, 139);
  assert.equal(report.requestCount, 2);
  assert.deepEqual(report.sectionIds, root.children.map(section => section.id));
  assert.deepEqual(calls.map(c => c.url.searchParams.get('depth')), ['1', null]);
  assert.equal(calls[1].url.searchParams.get('ids'), report.sectionIds.join(','));
  assert.ok(report.summary.length <= 16_000);
  assert.match(report.summary, /I10:1;6:140 6:139 TEXT \? "Value 6:140"/);
});

test('Marks missing, repeated or invalid descendants as incomplete and ignores other versions', async () => {
  const { request, calls } = scripted(
    nodes([frame(nodeId, [frame(nodeId), frame('1:2'), frame('1:3'), frame('1:4,1:5')])]),
    nodes([frame('1:2', [frame('2:1', [frame('3:1', [])])])]),
  );
  const partial = await readStructure({ ...input, request });
  assert.equal(partial.truncated, true);
  assert.equal(partial.nodeCount, 5);
  assert.deepEqual(partial.sectionIds, ['1:2', '1:3']);
  assert.deepEqual(calls.map(c => c.url.searchParams.get('ids')), [nodeId, '1:2,1:3']);
  const mismatch = scripted(nodes([frame(nodeId, [frame('1:2')])]),
    nodes([frame('1:2', [frame('4:3')])], 'different'));
  const changed = await readStructure({ ...input, request: mismatch.request });
  assert.equal(changed.truncated, true);
  assert.doesNotMatch(changed.summary, /4:3/);
});

test('Truncates at the call or summary budget, without echoing URLs, controls or the token', async () => {
  const children = Array.from({ length: 60 }, (_, i) => frame('7:' + i, []));
  const { request, calls } = scripted(nodes([frame(nodeId, children)]),
    ...Array.from({ length: 4 }, (_, i) => nodes(children.slice(12 * i, 12 * (i + 1)))));
  const wide = await readStructure({ ...input, request });
  assert.equal(wide.truncated, true);
  assert.equal(calls.length, 5);
  assert.equal(wide.requestCount, 5);
  const big = scripted(nodes([frame(nodeId, Array.from({ length: 300 }, (_, i) =>
    ({ id: '2:' + i, type: 'TEXT', name: token + '\n' + imageUrl + ' ' + 'x'.repeat(128) })))]));
  const limited = await readStructure({ ...input, request: big.request });
  assert.ok(limited.summary.length <= 16_000 && limited.summary.length > 15_000);
  assert.equal(limited.summary.split('\n').length, limited.nodeCount + 1);
  assert.equal(limited.truncated, true);
  assert.doesNotMatch(limited.summary, /https:|private|signature/);
});

test('Splits oversized descendant batches and checks streamed lengths even without a content length', async () => {
  const children = [frame('1:1', []), frame('1:2', [])];
  const { request, calls } = scripted(nodes([frame(nodeId, children)]),
    new Response(Buffer.alloc(2 * 1024 * 1024 + 1)), nodes([children[0]]), nodes([children[1]]));
  const report = await readStructure({ ...input, request });
  assert.equal(report.truncated, false);
  assert.deepEqual(calls.map(c => c.url.searchParams.get('ids')), [nodeId, '1:1,1:2', '1:1', '1:2']);
  const oversized = scripted(new Response('short', { headers: { 'content-length': '99999999' } }));
  await assert.rejects(readStructure({ ...input, request: oversized.request }), { code: 'FIGMA_TOO_LARGE' });
});

test('Descends inside an oversized single section without discarding children or retrying a full read', async () => {
  const children = [frame('2:1', [frame('3:1', [])]), frame('2:2', [frame('3:2', [])])];
  const { request, calls } = scripted(
    nodes([frame(nodeId, [frame('1:1', [])])]),
    new Response('', { headers: { 'content-length': '9000000' } }),
    nodes([frame('1:1', children.map(child => frame(child.id, [])))]),
    nodes(children),
  );
  const report = await readStructure({ ...input, request });
  assert.equal(report.truncated, false);
  assert.equal(report.nodeCount, 6);
  assert.equal(report.requestCount, 4);
  assert.deepEqual(report.sectionIds, ['1:1']);
  assert.deepEqual(calls.map(c => c.url.searchParams.get('ids')), [nodeId, '1:1', '1:1', '2:1,2:2']);
  assert.deepEqual(calls.map(c => c.url.searchParams.get('depth')), ['1', null, '1', null]);
  assert.match(report.summary, /3:2 2:2 FRAME/);
});

test('Clips a very large full subtree at complete rows and records the omission', async () => {
  const children = Array.from({ length: 600 }, (_, i) =>
    ({ type: 'TEXT', name: 'Row label ' + i, id: '2:' + i }));
  const { request } = scripted(nodes([frame(nodeId, [frame('1:1', [])])]), nodes([frame('1:1', children)]));
  const report = await readStructure({ ...input, request });
  assert.equal(report.truncated, true);
  assert.equal(report.requestCount, 2);
  assert.equal(report.summary.split('\n').length, 1 + report.nodeCount);
  assert.ok(report.nodeCount < 602 && report.summary.length <= 16_000);
  assert.match(report.summary, /"Row label \d+"$/);
});

test('Returns the exact target PNG, preserving bounds and excluding credentials from image delivery', async () => {
  const { request, calls } = scripted(images(imageUrl), new Response(png));
  assert.deepEqual(await readPng({ ...input, request, version: '123456' }), png);
  assert.equal(calls.length, 2);
  const [render, image] = calls;
  assert.equal(render.url.origin + render.url.pathname, 'https://api.figma.com/v1/images/ExampleKey');
  assert.deepEqual(Object.fromEntries(render.url.searchParams), {
    ids: nodeId, format: 'png', scale: '1', contents_only: 'true', use_absolute_bounds: 'true', version: '123456',
  });
  assert.deepEqual(render.options.headers, { 'X-Figma-Token': token });
  assert.equal(image.url.href, imageUrl);
  assert.equal(image.options.headers, undefined);
  assert.equal(image.options.credentials, 'omit');
  assert.equal(image.options.signal, render.options.signal);
  assert.equal(image.options.redirect, 'error');
  assert.equal(render.options.redirect, 'error');
});

test('Rejects external origins, redirects, missing renders, non-PNG responses and oversized downloads', async () => {
  for (const raw of [null, 'file:///tmp/image', 'https://evil.invalid/images/test', 'http://s3-alpha.figma.com/images/a',
    'https://s3.amazonaws.com/other/images/a', 'https://s3-alpha.figma.com:8080/images/a',
    'https://s3-alpha.figma.com.other.invalid/images/a', 'https://user@s3-alpha.figma.com/images/a',
    'https://s3-alpha.figma.com/images/../private', imageUrl + token]) {
    const { request, calls } = scripted(images(raw));
    await assert.rejects(readPng({ ...input, request }));
    assert.equal(calls.length, 1);
  }
  for (const [response, code] of [[Response.redirect('https://evil.invalid/'), 'FIGMA_HTTP_302'],
    [new Response(png.subarray(0, 36)), 'FIGMA_INVALID_PNG'],
    [new Response('not a PNG'), 'FIGMA_INVALID_PNG'],
    [new Response('x', { headers: { 'content-length': String(16 * 1024 * 1024 + 1) } }), 'FIGMA_TOO_LARGE']]) {
    const { request, calls } = scripted(images(imageUrl), response);
    await assert.rejects(readPng({ ...input, request }), { code });
    assert.equal(calls.length, 2);
  }
});

test('No requests for invalid inputs or pre-cancelled jobs. Cancellation stops follow-up calls', async () => {
  const { request, calls } = scripted();
  for (const bad of [{ fileUrl: 'https://wrong.invalid/design/ExampleKey' }, { nodeId: '1:1,1:2' },
    { token: 'invalid\nheader' }, { version: 'x&token=bad' }]) {
    await assert.rejects(readPng({ ...input, request, ...bad }), { code: 'FIGMA_INVALID_INPUT' });
  }
  await assert.rejects(readStructure({ ...input, request, signal: AbortSignal.abort(token) }), { code: 'FIGMA_CANCELLED' });
  assert.equal(calls.length, 0);
  const control = new AbortController();
  const aborted = scripted(() => { control.abort(token); return images(imageUrl); });
  await assert.rejects(readPng({ ...input, request: aborted.request, signal: control.signal }), { code: 'FIGMA_CANCELLED' });
  assert.equal(aborted.calls.length, 1);
});

test('Missing roots, rate limits and transport failures are sanitized and never retried', async () => {
  for (const [response, code] of [
    [Response.json({ nodes: { [nodeId]: null } }), 'FIGMA_NODE_MISSING'],
    [nodes([frame('2:3')]), 'FIGMA_NODE_MISSING'],
    [Response.redirect('https://untrusted.invalid/'), 'FIGMA_HTTP_302'],
    [new Response(token, { status: 429, statusText: token }), 'FIGMA_HTTP_429'],
    [new Response(token + imageUrl), 'FIGMA_READ_FAILED'],
    [() => { throw Error(token + imageUrl); }, 'FIGMA_READ_FAILED'],
  ]) {
    const { request, calls } = scripted(response);
    await assert.rejects(readStructure({ ...input, request }), error => {
      assert.equal(error.code, code);
      assert.doesNotMatch(error.message + JSON.stringify(error), /private|signature|https:/);
      return true;
    });
    assert.equal(calls.length, 1);
  }
});

test('One deadline covers the entire read, including image delivery', async t => {
  const timer = new AbortController();
  const timeout = t.mock.method(AbortSignal, 'timeout', () => timer.signal);
  const { request, calls } = scripted(images(imageUrl), () => {
    timer.abort(token);
    return new Response(png);
  });
  await assert.rejects(readPng({ ...input, request }), { code: 'FIGMA_TIMEOUT' });
  assert.equal(timeout.mock.callCount(), 1);
  assert.equal(timeout.mock.calls[0].arguments[0], 45_000);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.signal.aborted, true);
});

test('Hidden sections and an oversized individual subtree leave useful, explicitly partial metadata', async () => {
  const hidden = { ...frame('1:1', []), visible: false };
  const { request } = scripted(nodes([frame(nodeId, [hidden], 'root@example.invalid')]),
    new Response('', { headers: { 'content-length': '9000000' } }),
    new Response('', { headers: { 'content-length': '9000000' } }));
  const result = await readStructure({ ...input, request });
  assert.equal(result.truncated, true);
  assert.equal(result.nodeCount, 2);
  assert.equal(result.requestCount, 3);
  assert.deepEqual(result.sectionIds, []);
  assert.match(result.summary, /"Section" hidden/);
  assert.doesNotMatch(result.summary, /example\.invalid/);
});
