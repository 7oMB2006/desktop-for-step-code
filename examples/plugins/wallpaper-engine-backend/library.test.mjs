import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { scanWallpaperLibrary } from './library.mjs';

// These fixtures cover signature checks, not media decoding.
const mp4 = Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex');
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const jpg = Buffer.from('ffd8ffe00000ffd9', 'hex');
const gif = Buffer.from('GIF89a');
const workshop = steam => join(steam, 'steamapps', 'workshop', 'content', '431960');
const local = (steam, name = 'wallpaper_engine') => join(steam, 'steamapps', 'common', name, 'projects', 'myprojects');
const escapeVdf = value => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

async function fixture(t) {
  const parent = await realpath(tmpdir());
  const dir = await mkdtemp(join(parent, 'dfsc-wallpaper-library-'));
  t.after(async () => {
    const target = await realpath(dir);
    assert.equal(target, dir);
    assert.equal(dirname(target), parent);
    assert.match(basename(target), /^dfsc-wallpaper-library-/);
    await rm(target, { recursive: true });
  });
  return dir;
}

async function write(path, content) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

async function project(root, folder, metadata, files = {}) {
  const dir = join(root, folder);
  await write(join(dir, 'project.json'), JSON.stringify(metadata));
  for (const [file, bytes] of Object.entries(files)) await write(join(dir, file), bytes);
  return dir;
}

async function readAsset(catalog, id, role, expectedMime, expectedBytes) {
  const asset = await catalog.openAsset(id, role);
  assert.ok(asset);
  try {
    assert.equal(asset.mime, expectedMime);
    assert.equal(asset.byteLength, expectedBytes.length);
    assert.deepEqual(await asset.handle.readFile(), expectedBytes);
  } finally {
    await asset.handle.close();
  }
}

test('discovers distinct Steam libraries, custom install directories, and stable IDs', async t => {
  const dir = await fixture(t);
  const steam = join(dir, 'steam with spaces');
  const secondary = join(dir, 'library with spaces');
  await write(join(steam, 'steamapps', 'libraryfolders.vdf'), `\uFEFF// Steam library paths
"libraryfolders"
{
  "0" { "path" "${escapeVdf(steam)}" }
  "1" { "path" "${escapeVdf(secondary)}" "apps" { "431960" "2" } }
  "2" "${escapeVdf(secondary)}"
}`);
  await write(join(secondary, 'steamapps', 'appmanifest_431960.acf'),
    '"AppState" { "appid" "431960" "installdir" "custom_wpe" }');
  await project(workshop(secondary), '1001',
    { title: 'Workshop movie', type: 'VIDEO', file: 'assets\\bg.mp4', preview: 'poster.gif' },
    { 'assets/bg.mp4': mp4, 'poster.gif': gif });
  await project(local(secondary, 'custom_wpe'), 'image draft',
    { title: 'Editor image', file: 'background.png' }, { 'background.png': png });
  await project(workshop(secondary), 'not-a-workshop-id', { title: 'Invisible' });

  const catalog = await scanWallpaperLibrary({ steamRoot: steam });
  assert.equal(catalog.status, 'ready');
  assert.equal(catalog.unreadableRoots, 0);
  assert.equal(catalog.truncated, false);
  assert.deepEqual(catalog.items.map(({ id, ...item }) => {
    assert.match(id, /^[a-f0-9]{64}$/);
    return item;
  }), [
    { title: 'Editor image', source: 'local', kind: 'image', preview: null, background: { mode: 'image', mime: 'image/png' } },
    { title: 'Workshop movie', source: 'workshop', kind: 'video', preview: { mime: 'image/gif' },
      background: { mode: 'video', mime: 'video/mp4' } },
  ]);
  const [image, movie] = catalog.items;
  await readAsset(catalog, image.id, 'background', 'image/png', png);
  await readAsset(catalog, movie.id, 'preview', 'image/gif', gif);
  await readAsset(catalog, movie.id, 'background', 'video/mp4', mp4);
  assert.equal(await catalog.openAsset(movie.id, 'project.json'), null);
  assert.equal(await catalog.openAsset('1001', 'background'), null);
  assert.ok(!JSON.stringify(catalog).includes('custom_wpe'));
  assert.deepEqual((await scanWallpaperLibrary({ steamRoot: steam })).items, catalog.items);
});

test('keeps scenes and web projects browsable without opening executable entries', async t => {
  const steam = await fixture(t);
  const root = workshop(steam);
  const general = { properties: { showtitle: { type: 'bool', value: false, text: 'Show title' } } };
  await project(root, '10', { title: 'Scene', type: 'scene', file: 'scene.pkg', preview: 'cover.jpg', general },
    { 'scene.pkg': 'not opened', 'cover.jpg': jpg });
  await project(root, '20', { title: 'Web', type: 'web', file: 'index.html', preview: 'cover.gif', general },
    { 'index.html': '<script>shouldNotRun()</script>', 'cover.gif': gif });
  await project(root, '30', { title: 'Unknown', file: 'scene.json' }, { 'scene.json': '{}' });
  await project(root, '40', { title: 'Invalid preview', preview: 'cover.jpg' }, { 'cover.jpg': '<svg></svg>' });
  await project(root, '50', { title: 'Invalid video', type: 'video', file: 'bg.mp4', preview: 'cover.jpg' },
    { 'bg.mp4': 'not mp4', 'cover.jpg': jpg });

  const { items, openAsset, getPropertySchema } = await scanWallpaperLibrary({ steamRoot: steam });
  const item = title => items.find(entry => entry.title === title);
  assert.deepEqual(item('Scene').background, { mode: 'cover', mime: 'image/jpeg' });
  await readAsset({ openAsset }, item('Scene').id, 'background', 'image/jpeg', jpg);
  assert.deepEqual(item('Web').preview, { mime: 'image/gif' });
  assert.equal(await openAsset(item('Web').id, 'background'), null);
  const schema = getPropertySchema(item('Web').id);
  assert.deepEqual(schema, [{ id: 'showtitle', type: 'bool', label: 'Show title', defaultValue: false }]);
  schema[0].defaultValue = true;
  assert.equal(getPropertySchema(item('Web').id)[0].defaultValue, false);
  assert.deepEqual(getPropertySchema(item('Scene').id), []);
  assert.equal(getPropertySchema('missing'), null);
  assert.equal(item('Unknown').kind, 'unknown');
  assert.equal(item('Invalid preview').preview, null);
  assert.deepEqual(item('Invalid video').background, { mode: 'cover', mime: 'image/jpeg' });
});

test('rejects traversal, absolute paths, ADS, remote URLs and junction escapes', async t => {
  const steam = await fixture(t);
  const root = local(steam);
  const outside = join(steam, 'outside');
  await project(steam, 'outside', { title: 'Hidden' }, { 'private.jpg': jpg });
  for (const [idx, file] of ['../outside/private.jpg', join(outside, 'private.jpg'),
    'private.jpg:stream.jpg', 'https://example.test/file.jpg', '..\\private.jpg', 'folder. /private.jpg'].entries()) {
    await project(root, `bad-${idx}`, { title: `Bad ${idx}`, preview: file });
  }
  const projectDir = await project(root, 'junction-asset', { title: 'Junction asset', preview: 'jump/private.jpg' });
  await symlink(outside, join(projectDir, 'jump'), 'junction');
  await symlink(outside, join(root, 'junction-project'), 'junction');
  const catalog = await scanWallpaperLibrary({ steamRoot: steam });
  assert.equal(catalog.items.length, 7);
  assert.ok(catalog.items.every(item => item.preview === null && item.background === null));
});

test('skips malformed and oversized metadata, rejects oversized assets and stale snapshots', async t => {
  const steam = await fixture(t);
  const root = workshop(steam);
  await write(join(steam, 'steamapps', 'libraryfolders.vdf'), '"libraryfolders" { "bad" {');
  await write(join(root, '100', 'project.json'), '{');
  await write(join(root, '200', 'project.json'), `{"title":"${'x'.repeat(256 * 1024)}"}`);
  await write(join(root, '300', 'project.json'), '[]');
  const oversized = await project(root, '400', { title: 'Oversized cover', preview: 'poster.jpg' }, { 'poster.jpg': jpg });
  await truncate(join(oversized, 'poster.jpg'), 12 * 1024 * 1024 + 1);
  const dir = await project(root, '500', { title: 'Changing wallpaper', preview: 'poster.jpg' }, { 'poster.jpg': jpg });
  const first = await scanWallpaperLibrary({ steamRoot: steam });
  assert.equal(first.items.length, 2);
  assert.equal(first.items.find(item => item.title === 'Oversized cover').preview, null);
  const [changing] = first.items;
  await writeFile(join(dir, 'poster.jpg'), Buffer.concat([jpg, jpg]));
  assert.equal(await first.openAsset(changing.id, 'preview'), null);
  const second = await scanWallpaperLibrary({ steamRoot: steam });
  await readAsset(second, changing.id, 'preview', 'image/jpeg', Buffer.concat([jpg, jpg]));
  await rm(join(dir, 'poster.jpg'));
  assert.equal(await second.openAsset(changing.id, 'preview'), null);
});

test('distinguishes missing Steam, missing roots, and an empty catalog', async t => {
  const steam = await fixture(t);
  assert.equal((await scanWallpaperLibrary({ steamRoot: join(steam, 'missing') })).status, 'steam-not-found');
  assert.equal((await scanWallpaperLibrary({ steamRoot: steam })).status, 'wallpaper-roots-not-found');
  await mkdir(local(steam), { recursive: true });
  const catalog = await scanWallpaperLibrary({ steamRoot: steam });
  assert.equal(catalog.status, 'ready');
  assert.deepEqual(catalog.items, []);
  await assert.rejects(scanWallpaperLibrary({ steamRoot: './relative' }), TypeError);
});
