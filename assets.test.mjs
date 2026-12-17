import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import {
  chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync,
  readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listAssets, stageAsset, validateAssetName } from './assets.mjs';

// Tiny 3×3 raster fixtures. Tests never use the operator's registry.
const images = {
  png: 'iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAAF0lEQVR42mOsmLWHgYGBgYGBiQEGECwAMrwB1AmqNTEAAAAASUVORK5CYII=',
  jpg: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQgJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAADAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKgBcW//2Q==',
  webp: 'UklGRjQAAABXRUJQVlA4ICgAAACQAQCdASoDAAMAAUAmJYgCdLoAA5gA/ucw/2psVU87v43ZZw3SAAAA',
};
const png = Buffer.from(images.png, 'base64');

function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'bridge-assets-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  copyFileSync(new URL('./assets.mjs', import.meta.url), join(root, 'assets.mjs'));
  const run = (...args) => spawnSync(process.execPath, ['assets.mjs', ...args], { cwd: root, encoding: 'utf8' });
  const cli = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const stage = join(root, 'stage');
  const source = join(root, '한글 공백.input');
  writeFileSync(source, png);
  mkdirSync(stage);
  return { root, stage, source, cli, run, registry: join(root, 'work', 'registered-assets') };
}

test('Listing is read-only and aliases cannot be paths', t => {
  const { root, stage, cli } = fixture(t);
  assert.deepEqual(listAssets(root), []);
  assert.deepEqual(cli('list'), []);
  assert.equal(existsSync(join(root, 'work')), false);
  for (const value of ['../secret', 'foo/bar', 'foo\\bar', 'https://a/b', '/tmp/img', '~', 'asset.png',
    'a\n', 'x'.repeat(49), 'A', 'nul', 'con', 'com3', '', 4, null, ['foo'], { name: 'hi' }]) {
    assert.throws(() => validateAssetName(value), /Invalid asset alias/);
    assert.throws(() => stageAsset(root, value, stage), /Invalid asset alias/);
  }
  assert.throws(() => stageAsset(root, 'missing', stage), /Unknown asset/);
  assert.deepEqual(readdirSync(stage), []);
});

for (const [ext, encoded] of Object.entries(images)) {
  test('Register, list, copy and remove ' + ext, t => {
    const { root, stage, source, cli, run } = fixture(t);
    const original = Buffer.from(encoded, 'base64');
    writeFileSync(source, original);
    const expected = {
      name: 'welcome_home-v1', mime: ext === 'jpg' ? 'image/jpeg' : 'image/' + ext,
      bytes: original.length, sha256: createHash('sha256').update(original).digest('hex'),
    };
    assert.deepEqual(cli('add', expected.name, source), expected);
    assert.notEqual(run('add', expected.name, source).status, 0);
    writeFileSync(source, 'unrelated data');
    assert.deepEqual(cli('list'), [expected]);
    assert.deepEqual(listAssets(root), [expected]);
    const staged = stageAsset(root, expected.name, stage);
    assert.deepEqual(staged, { ...expected, filename: 'asset.' + ext });
    const file = join(stage, staged.filename);
    assert.deepEqual(readFileSync(file), original);
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o400);
    assert.throws(() => stageAsset(root, expected.name, stage), /empty private/);
    assert.deepEqual(cli('remove', expected.name), { removed: expected.name });
    assert.deepEqual(listAssets(root), []);
    assert.equal(readFileSync(source, 'utf8'), 'unrelated data');
    assert.deepEqual(readFileSync(file), original);
  });
}

test('Reject modified content and do not expose filesystem paths', t => {
  const { root, stage, source, cli, registry } = fixture(t);
  const { sha256 } = cli('add', 'home', source);
  const path = join(registry, 'home', sha256 + '.png');
  chmodSync(path, 0o600);
  writeFileSync(path, Buffer.from(images.webp, 'base64'));
  assert.throws(() => listAssets(root), /integrity/);
  assert.throws(() => stageAsset(root, 'home', stage), /integrity/);
  assert.deepEqual(readdirSync(stage), []);
});

function rejectLinksEvenInRestrictedSandbox(t, links, hard = false) {
  try {
    for (const [source, target] of links) {
      if (hard) linkSync(source, target);
      else symlinkSync(source, target, 'junction');
    }
  } catch (e) {
    if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(e.code)) throw e;
    t.diagnostic('Host denies creating links. Simulating the filesystem metadata for this test.');
    const paths = new Set(links.map(([source, target]) => hard ? source : target));
    const realLstat = fs.lstatSync;
    for (const [source, target] of links) {
      if (!existsSync(target)) {
        if (hard) copyFileSync(source, target);
        else mkdirSync(target);
      }
    }
    t.mock.method(fs, 'lstatSync', (path, ...options) => {
      const info = realLstat(path, ...options);
      if (paths.has(path)) {
        if (hard) info.nlink = 2;
        else info.isSymbolicLink = () => true;
      }
      return info;
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  }
}

test('Reject symbolic links in the registry and staging directory', t => {
  const { root, stage, source, cli, registry } = fixture(t);
  cli('add', 'home', source);
  const linked = join(root, 'redirect');
  rejectLinksEvenInRestrictedSandbox(t, [[stage, linked], [join(registry, 'home'), join(registry, 'other')]]);
  assert.throws(() => stageAsset(root, 'home', linked), /symbolic links/);
  assert.throws(() => listAssets(root), /symbolic links/);
  assert.throws(() => stageAsset(root, 'other', stage), /symbolic links/);
  assert.deepEqual(readdirSync(stage), []);
});

test('Reject hard links to registered images', t => {
  const { root, source, stage, registry, cli } = fixture(t);
  const { sha256 } = cli('add', 'home', source);
  const existing = join(registry, 'home', sha256 + '.png');
  rejectLinksEvenInRestrictedSandbox(t, [[existing, join(root, 'linked')]], true);
  assert.throws(() => stageAsset(root, 'home', stage), /regular, unlinked/);
});

test('Local registration rejects URIs, invalid and oversized data', t => {
  const { root, source, run } = fixture(t);
  const rejected = file => assert.equal(run('add', 'home', file).status, 1);
  rejected('https://example.invalid/anything');
  rejected('file:///etc/passwd');
  for (const data of ['<svg><script/></svg>', '', png.subarray(0, -1), Buffer.alloc(8 * 1024 * 1024 + 1)]) {
    writeFileSync(source, data);
    rejected(source);
  }
  assert.deepEqual(listAssets(root), []);
});
