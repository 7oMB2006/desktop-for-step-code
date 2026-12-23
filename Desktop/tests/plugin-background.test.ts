import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, readFile, readdir, writeFile, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { backgroundIntent, backgroundScheme, PluginBackground, recoverBackgroundSnapshots, snapshotBackground } from '../electron/plugin-background';
import { parseFrontends } from '../electron/plugin-frontend-package.mjs';
import { parseWebui } from '../electron/plugin-library.mjs';
import { DEFAULT_BACKGROUND_OPTIONS } from '../src/custom-background';
import { CustomBackgroundStore } from '../electron/custom-background';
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
  const original = Buffer.alloc(256 * 1024 + 96, 9);
  original.writeUInt32BE(16);
  original.write('ftypisom', 4, 'ascii');
  const source = join(directory, `${offer}.mp4`);
  await writeFile(source, original);
  const identity = await lstat(directory);
  const owner = { pluginId: 'fixture', instance: 'one', current: () => true, claim: () => ({ directory, identity }) };
  let changes = 0;
  const active = new PluginBackground(() => { changes++; });
  try {
    const asset = await snapshotBackground(owner.claim(), input, profile, decode, new AbortController().signal);
    assert.equal(asset.digest, createHash('sha256').update(original).digest('hex'));
    await writeFile(source, Buffer.alloc(original.length));
    const revision = active.set(owner, input.title, asset, DEFAULT_BACKGROUND_OPTIONS);
    const url = `${backgroundScheme}://active/${revision}`;
    const reduced = await active.response(new Request(url, { headers: { range: 'bytes=4-11' } }));
    assert.equal(reduced.status, 206);
    assert.equal(reduced.headers.get('content-range'), `bytes 4-11/${original.length}`);
    assert.deepEqual(Buffer.from(await reduced.arrayBuffer()), original.subarray(4, 12));
    const invalid = await active.response(new Request(url, { headers: { range: `bytes=${original.length}-` } }));
    assert.equal(invalid.status, 416);
    const head = await active.response(new Request(url, { method: 'HEAD' }));
    assert.equal(head.body, null);
    assert.equal(head.headers.get('content-length'), String(original.length));
    assert.equal(active.owned(revision, { ...owner }), false);
    assert.equal(active.clear(state => state.revision === randomUUID()), false);
    await active.update(revision, { zoom: 130 });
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

test('approved wallpapers recall only their own edits across offers, service replacement and restart', async () => {
  const profile = await realpath(await testProfile(join(tmpdir(), 'dfsc-plugin-adjustments-')));
  const directory = join(profile, 'offers');
  const start = async () => {
    const store = new CustomBackgroundStore(profile, decode);
    await store.initialize();
    return new PluginBackground(() => {}, store);
  };
  let host = await start();
  try {
    await mkdir(directory);
    const identity = await lstat(directory);
    const apply = async (pluginId: string, byte: number, title = 'Test wallpaper', instance = 'one') => {
      const offer = randomUUID();
      const bytes = Buffer.alloc(32, byte);
      bytes.writeUInt32BE(16);
      bytes.write('ftypisom', 4, 'ascii');
      await writeFile(join(directory, `${offer}.mp4`), bytes);
      const owner = { pluginId, instance, current: () => true, claim: () => ({ directory, identity }) };
      const asset = await snapshotBackground(owner.claim(), { operation: 'apply', offer, format: 'mp4', title },
        profile, decode, new AbortController().signal);
      return host.set(owner, title, asset, { ...DEFAULT_BACKGROUND_OPTIONS, blur: byte });
    };
    const first = await apply('gallery', 1);
    await host.update(first, { brightness: 60, enabled: true });
    const saving = host.update(first, { zoom: 135, composerTransparency: 45 });
    host.clear();
    await host.drain();
    await saving;
    assert.equal(host.state(), undefined);
    host = await start();
    assert.equal(host.state(), undefined);
    await apply('other', 1);
    assert.equal(host.state()?.options.brightness, DEFAULT_BACKGROUND_OPTIONS.brightness);
    await apply('gallery', 1, 'Test wallpaper', 'reinstalled');
    assert.equal(host.state()?.options.brightness, DEFAULT_BACKGROUND_OPTIONS.brightness);
    await apply('gallery', 2);
    assert.equal(host.state()?.options.zoom, 100);
    const revision = await apply('gallery', 1, 'Renamed');
    assert.notEqual(revision, first);
    await assert.rejects(host.update(first, { zoom: 150 }), /STALE_CONTEXT/);
    assert.deepEqual(host.state()?.options, { ...DEFAULT_BACKGROUND_OPTIONS, enabled: true, blur: 1,
      brightness: 60, zoom: 135, composerTransparency: 45 });
    const root = join(profile, 'custom-background');
    assert.deepEqual(await readdir(root), ['plugin-adjustments-v1.json']);
    const entries = JSON.parse(await readFile(join(root, 'plugin-adjustments-v1.json'), 'utf8'));
    assert.equal(entries.length, 1);
    assert.match(entries[0][0], /^[a-f0-9]{64}:[a-f0-9]{64}$/);
    assert.deepEqual(entries[0][1], { brightness: 60, zoom: 135, composerTransparency: 45 });
  } finally {
    host.clear();
    await host.drain();
    await removeTestProfile(profile);
  }
});

test('clearing one installation orders pending saves and preserves the live wallpaper and other installations', async () => {
  const profile = await realpath(await testProfile(join(tmpdir(), 'dfsc-plugin-adjustments-clear-')));
  const store = new CustomBackgroundStore(profile, decode);
  const owner = { pluginId: 'gallery', instance: 'one', current: () => true, claim: () => assert.fail() };
  const other = { ...owner, instance: 'two' };
  const apply = (host: PluginBackground, source: typeof owner, digest: string) =>
    host.set(source, 'Wallpaper', { digest, size: 1, dispose: async () => {} }, DEFAULT_BACKGROUND_OPTIONS);
  const host = new PluginBackground(() => {}, store);
  try {
    await store.initialize();
    await host.update(apply(host, other, 'a'), { zoom: 144 });
    await host.update(apply(host, owner, 'b'), { brightness: 55 });
    await assert.rejects(store.clearPluginAdjustments(owner, () => false), /stale/);
    apply(host, owner, 'b');
    assert.equal(host.state()?.options.brightness, 55);
    const revision = apply(host, owner, 'a');
    await Promise.all([host.update(revision, { zoom: 130 }), store.clearPluginAdjustments(owner, owner.current)]);
    assert.equal(host.state()?.revision, revision);
    assert.equal(host.state()?.options.zoom, 130);
    await host.update(revision, { blur: 3 });
    host.clear();
    await host.drain();
    const restarted = new CustomBackgroundStore(profile, decode);
    await restarted.initialize();
    const fresh = new PluginBackground(() => {}, restarted);
    apply(fresh, owner, 'a');
    assert.equal(fresh.state()?.options.zoom, 100);
    assert.equal(fresh.state()?.options.blur, 3);
    apply(fresh, owner, 'b');
    assert.equal(fresh.state()?.options.brightness, DEFAULT_BACKGROUND_OPTIONS.brightness);
    apply(fresh, other, 'a');
    assert.equal(fresh.state()?.options.zoom, 144);
    fresh.clear();
    await fresh.drain();
  } finally { host.clear(); await host.drain(); await removeTestProfile(profile); }
});

test('unwritable adjustment storage does not confirm a save or block an approved image', async () => {
  const profile = await realpath(await testProfile(join(tmpdir(), 'dfsc-plugin-adjustments-failure-')));
  try {
    await mkdir(join(profile, 'custom-background', 'plugin-adjustments-v1.json'), { recursive: true });
    const store = new CustomBackgroundStore(profile, decode);
    assert.equal((await store.initialize()).issue, undefined);
    const host = new PluginBackground(() => {}, store);
    const offer = randomUUID(), identity = await lstat(profile);
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=', 'base64');
    await writeFile(join(profile, `${offer}.png`), bytes);
    const owner = { pluginId: 'gallery', instance: 'one', current: () => true, claim: () => ({ directory: profile, identity }) };
    const image = await snapshotBackground(owner.claim(), { operation: 'apply', offer, format: 'png', title: 'Image' },
      profile, bytes => ({ bytes, width: 1, height: 1 }), new AbortController().signal);
    assert.equal(image.digest, createHash('sha256').update(bytes).digest('hex'));
    const revision = host.set(owner, 'Image', image, DEFAULT_BACKGROUND_OPTIONS);
    await assert.rejects(host.update(revision, { zoom: 150 }), /storage/);
    assert.equal(host.state()?.options.zoom, 100);
    host.clear();
    await host.drain();
  } finally { await removeTestProfile(profile); }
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
