import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, readdir, writeFile, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { backgroundIntent, backgroundScheme, PluginBackground, recoverBackgroundSnapshots, snapshotBackground } from '../electron/plugin-background';
import { parseFrontends } from '../electron/plugin-frontend-package.mjs';
import { parseWebui } from '../electron/plugin-library.mjs';
import { DEFAULT_BACKGROUND_OPTIONS } from '../src/custom-background';
import { mkdtemp as testProfile, removeTestProfile } from '../scripts/test-profile.mjs';

const decode = () => { throw new Error('Unexpected image decode'); };

test('only an installed managed WebUI may declare the background grant; request takes no path or URL', () => {
  const host = { version: 1, permissions: ['appearance.background.apply'] };
  assert.deepEqual(parseWebui({ port: 47101, guide: 'README.md', auth: 'local-ticket-v1', managedEntry: 'dist/webui.mjs', host }).host, host);
  assert.throws(() => parseFrontends([{ id: 'gallery', title: 'Gallery', entry: 'frontend/index.html', surfaces: ['sidebar'], host }]));
  const offer = randomUUID(), intent = { operation: 'apply', offer, format: 'mp4', title: 'Local video' };
  assert.deepEqual(backgroundIntent(intent), intent);
  assert.throws(() => backgroundIntent({ ...intent, path: '/private/file' }));
  assert.throws(() => backgroundIntent({ ...intent, offer: '../local' }));
  assert.throws(() => backgroundIntent({ ...intent, format: 'html' }));
  assert.deepEqual(backgroundIntent({ operation: 'restore', revision: offer }), { operation: 'restore', revision: offer });
});

test('video snapshots keep approved bytes and expose only the active revision to Range playback', async () => {
  const profile = await realpath(await testProfile(join(tmpdir(), 'dfsc-plugin-background-unit-')));
  const directory = join(profile, 'source');
  await mkdir(directory);
  const offer = randomUUID();
  const input = { operation: 'apply', offer, format: 'mp4', title: 'Local video' } as const;
  const original = Buffer.alloc(96, 9);
  original.writeUInt32BE(16);
  original.write('ftypisom', 4, 'ascii');
  const source = join(directory, `${offer}.mp4`);
  await writeFile(source, original);
  const identity = await lstat(directory);
  const owner = { pluginId: 'fixture', current: () => true, claim: () => ({ directory, identity }) };
  let changes = 0;
  const active = new PluginBackground(() => { changes++; });
  try {
    const asset = await snapshotBackground(owner.claim(), input, profile, decode, new AbortController().signal);
    await writeFile(source, Buffer.alloc(original.length));
    const revision = active.set(owner, input.title, asset, DEFAULT_BACKGROUND_OPTIONS);
    const url = `${backgroundScheme}://active/${revision}`;
    const reduced = await active.response(new Request(url, { headers: { range: 'bytes=4-11' } }));
    assert.equal(reduced.status, 206);
    assert.equal(reduced.headers.get('content-range'), `bytes 4-11/${original.length}`);
    assert.deepEqual(Buffer.from(await reduced.arrayBuffer()), original.subarray(4, 12));
    const invalid = await active.response(new Request(url, { headers: { range: 'bytes=99-100' } }));
    assert.equal(invalid.status, 416);
    const head = await active.response(new Request(url, { method: 'HEAD' }));
    assert.equal(head.body, null);
    assert.equal(head.headers.get('content-length'), String(original.length));
    assert.equal(active.owned(revision, { ...owner }), false);
    assert.equal(active.clear(state => state.revision === randomUUID()), false);
    active.update(revision, { zoom: 130 });
    assert.equal(active.state()?.options.zoom, 130);
    assert.equal(DEFAULT_BACKGROUND_OPTIONS.zoom, 100);
    assert.equal(active.clear(), true);
    assert.equal((await active.response(new Request(url))).status, 404);
    assert.equal(changes, 3);
  } finally {
    active.clear();
    await active.drain();
    const remaining = await readdir(join(profile, 'plugin-background-cache-v1'));
    await removeTestProfile(profile);
    assert.deepEqual(remaining, []);
  }
});

test('startup recovers only marked host snapshots and leaves unknown cache contents untouched', async () => {
  const profile = await realpath(await testProfile(join(tmpdir(), 'dfsc-plugin-recovery-unit-')));
  try {
    const directory = join(profile, 'offers');
    await mkdir(directory);
    const offer = randomUUID(), root = join(profile, 'plugin-background-cache-v1');
    const original = Buffer.alloc(32);
    original.writeUInt32BE(16);
    original.write('ftypisom', 4, 'ascii');
    await writeFile(join(directory, `${offer}.mp4`), original);
    const identity = await lstat(directory);
    await snapshotBackground({ directory, identity }, { operation: 'apply', offer, format: 'mp4', title: 'Video' },
      profile, decode, new AbortController().signal);
    const unknown = randomUUID();
    await mkdir(join(root, unknown));
    await writeFile(join(root, unknown, 'media'), original);
    await writeFile(join(root, unknown, 'owner'), 'not an ownership record');
    await recoverBackgroundSnapshots(profile);
    assert.deepEqual(await readdir(root), [unknown]);
    assert.deepEqual((await readdir(join(root, unknown))).sort(), ['media', 'owner']);
  } finally { await removeTestProfile(profile); }
});

test('unsafe exports and aborted candidates cannot be applied', async () => {
  const profile = await realpath(await testProfile(join(tmpdir(), 'dfsc-invalid-background-unit-')));
  try {
    const directory = join(profile, 'offers');
    await mkdir(directory);
    const input = { operation: 'apply', offer: randomUUID(), format: 'mp4', title: 'Local video' } as const;
    const identity = await lstat(directory);
    const misplaced = join(profile, 'outside');
    await writeFile(misplaced, Buffer.alloc(32));
    const source = join(directory, `${input.offer}.mp4`);
    await link(misplaced, source);
    const copy = (signal: AbortSignal) => snapshotBackground({ directory, identity }, input, profile, decode, signal);
    await assert.rejects(copy(new AbortController().signal), /INVALID_REQUEST/);
    const other = { ...input, offer: randomUUID() };
    await writeFile(join(directory, `${other.offer}.mp4`), Buffer.alloc(32));
    await assert.rejects(snapshotBackground({ directory, identity }, other, profile, decode, new AbortController().signal), /INVALID_REQUEST/);
    await assert.rejects(snapshotBackground({ directory, identity }, other, profile, decode, AbortSignal.abort()));
    assert.deepEqual((await readdir(profile)).sort(), ['offers', 'outside']);
  } finally { await removeTestProfile(profile); }
});
