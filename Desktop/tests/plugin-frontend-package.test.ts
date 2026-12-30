import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { packageFingerprint } from '../electron/plugin-files.mjs';
import { PluginLibrary } from '../electron/plugin-library.mjs';
import {
  FRONTEND_HTML_LIMIT, frontendAssetPath, frontendAssetResponse, parseFrontends, readFrontendPackage,
} from '../electron/plugin-frontend-package.mjs';
import type { CapabilityCatalog } from '../src/capabilities';

const basic = { id: 'workbench', title: 'Plot workbench', entry: 'frontend/workbench.html', surfaces: ['sidebar', 'window'] };
const floating = { id: 'companion', title: 'Rover', entry: 'frontend/companion.html',
  surfaces: ['floating'], floating: { width: 180, height: 128, movable: true } };

test('frontend declarations normalize only named surfaces and explicit window permissions', () => {
  assert.deepEqual(parseFrontends([{ ...basic, title: '  Plot workbench  ' }, floating]), [
    basic,
    { ...floating, floating: { ...floating.floating, alwaysOnTop: false, shaped: false } },
  ]);
  assert.equal(parseFrontends([{ ...basic, entry: 'frontend/Tools_1/Plot-B.html' }])[0].entry, 'frontend/Tools_1/Plot-B.html');
  assert.equal(parseFrontends(Array.from({ length: 8 }, (_, index) => ({ ...basic, id: `plot-${index}` }))).length, 8);
});

test('floating and cross-session entries cannot carry account, write, storage or binding authority', () => {
  const host = { version: 1, permissions: ['agent.follow', 'agent.sessions', 'frontend.channel', 'frontend.open'] };
  assert.deepEqual(parseFrontends([{ ...floating, host }])[0].host, host);
  for (const entry of [basic, floating]) {
    for (const extra of [{ storage: ['plugin'] }, { bindings: true },
      ...['agent.activity', 'agent.message', 'account.models', 'model.text'].map(p => ({ permissions: [...host.permissions, p] }))])
      assert.throws(() => parseFrontends([{ ...entry, host: { ...host, ...extra } }]));
  }
  assert.throws(() => parseFrontends([{ ...floating, host: { version: 1, permissions: ['agent.files'] } }]));
});

test('frontend declarations reject unrecognized fields, paths, duplicate IDs, and invalid floating options', () => {
  const invalid: unknown[] = [
    null, {}, [], [null], Array.from({ length: 9 }, (_, index) => ({ ...basic, id: `plot-${index}` })),
    [basic, { ...basic, entry: 'frontend/alternate.html' }],
    ...['../plot', 'Plot', 'plot\n', 'p'.repeat(65)].map(id => [{ ...basic, id }]),
    ...[' ', 'a\nb', 'a\u202eb', 't'.repeat(97)].map(title => [{ ...basic, title }]),
    ...['../workbench.html', 'FRONTEND/workbench.html', 'frontend/\u212a.html', 'frontend/plot./index.html',
      'frontend/../workbench.html', 'frontend/.hidden.html', 'frontend/a%2Fb.html', 'frontend/workbench.htm',
      'frontend\\workbench.html', 'frontend/workbench.html?mode=normal', 'https://example.invalid/plot.html',
    ].map(entry => [{ ...basic, entry }]),
    ...[[], ['sidebar', 'sidebar'], ['tab'], ['floating']].map(surfaces => [{ ...basic, surfaces }]),
    [{ ...basic, teleport: true }], [{ ...basic, floating: floating.floating }],
    ...[null, false, 0, '', {}, { width: 63, height: 128 }, { width: 180, height: 513 },
      { width: 180.5, height: 128 }, { width: 180, height: 128, movable: 'yes' },
      { width: 180, height: 128, focusOtherWindows: true },
    ].map(value => [{ ...floating, floating: value }]),
  ];
  for (const value of invalid) assert.throws(() => parseFrontends(value), /invalid-presentation/, JSON.stringify(value));
});

test('frontend asset selection is scoped to the assigned scheme, guest and bundled directory', () => {
  const guest = 'view-test';
  assert.equal(frontendAssetPath(`dfsc-frontend://${guest}/frontend/nested/plot.js`, guest), 'frontend/nested/plot.js');
  for (const address of [`https://${guest}/frontend/plot.js`, 'dfsc-frontend://view-other/frontend/plot.js',
    `dfsc-frontend://${guest}:1234/frontend/plot.js`, `dfsc-frontend://user@${guest}/frontend/plot.js`,
    `dfsc-frontend://${guest}/README.md`, `dfsc-frontend://${guest}/frontend/%2e%2e/README.md`,
    `dfsc-frontend://${guest}/frontend/%2Fplot.js`, `dfsc-frontend://${guest}/frontend/%zz.js`,
    `dfsc-frontend://${guest}/FRONTEND/plot.js`, `dfsc-frontend://${guest}/frontend/\u212a.js`])
    assert.equal(frontendAssetPath(address, guest), undefined, address);
});

test('frontend asset responses preserve package bytes and apply a same-origin policy that blocks WebRTC', async () => {
  const address = 'dfsc-frontend://view-test/frontend/test.html';
  const asset = { data: Buffer.from('frontend'), contentType: 'text/html; charset=utf-8' };
  const response = (init?: RequestInit) => frontendAssetResponse(new Request(address, init), asset);
  const assertPolicy = (result: Response) => {
    assert.equal(result.headers.get('Connection-Allowlist'), '(response-origin); redirects=block; webrtc=block');
    assert.match(result.headers.get('Content-Security-Policy') ?? '', /connect-src 'self'/u);
    assert.equal(result.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
    assert.equal(result.headers.get('Content-Type'), asset.contentType);
  };
  const full = response();
  assert.equal(full.status, 200);
  assertPolicy(full);
  assert.equal(await full.text(), 'frontend');
  const ranged = response({ headers: { Range: 'bytes=0-4' } });
  assert.equal(ranged.status, 206);
  assertPolicy(ranged);
  assert.equal(ranged.headers.get('Content-Range'), 'bytes 0-4/8');
  assert.equal(await ranged.text(), 'front');
  const head = response({ method: 'HEAD' });
  assert.equal(head.body, null);
  assertPolicy(head);
  assert.equal(head.headers.get('Content-Length'), '8');
  assert.equal(response({ method: 'POST' }).status, 405);
  assert.equal(response({ headers: { Range: 'bytes=30-80' } }).status, 416);
});

async function packageFixture(t: test.TestContext) {
  const parent = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(join(parent, 'dfsc-frontend-assets-')));
  assert.equal(dirname(root), parent);
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  await mkdir(join(root, 'frontend'));
  await writeFile(join(root, 'frontend/workbench.html'), '<title>Plot</title>');
  await writeFile(join(root, 'dfsc.plugin.json'), JSON.stringify({
    schemaVersion: 1, frontends: [{ ...basic, title: ` ${basic.title} ` }],
  }));
  return root;
}

test('only recorded installed plugins get author launch entries and invalid frontends leave legacy metadata intact', async t => {
  const profile = await packageFixture(t);
  const root = join(profile, 'plugins', 'workbench');
  await mkdir(join(root, 'frontend'), { recursive: true });
  await writeFile(join(root, basic.entry), '<title>Plot</title>');
  await writeFile(join(root, 'README.md'), '# Existing guide');
  const manifest = join(root, 'dfsc.plugin.json');
  const declare = (frontends: unknown) => writeFile(manifest, JSON.stringify({
    schemaVersion: 1, authors: [{ name: 'Author' }], documentation: { readme: 'README.md' }, frontends,
  }));
  const library = new PluginLibrary(profile);
  async function project(kind: 'installed' | 'available', provenance: 'recorded' | 'unknown') {
    const plugin = { id: 'workbench', name: 'Plot', mcpServers: [], warnings: [],
      packageDescriptor: { root, id: 'workbench', kind, provenance,
        fingerprint: await packageFingerprint(root), instance: '12345678-1234-1234-1234-123456789abc' } };
    const projected = await library.project({
      plugins: kind === 'installed' ? [plugin] : [],
      available: kind === 'available' ? [plugin] : [],
      marketplaces: [], mcp: [], skills: [], warnings: [],
    } as unknown as CapabilityCatalog);
    return (kind === 'installed' ? projected.plugins : projected.available)[0].package!;
  }
  await declare([basic]);
  const installed = await project('installed', 'recorded');
  assert.deepEqual(installed.frontends, [basic]);
  assert.equal(installed.installationId, '12345678-1234-1234-1234-123456789abc');
  assert.equal((await project('available', 'recorded')).frontends, undefined);
  const unrecorded = await project('installed', 'unknown');
  assert.equal(unrecorded.frontends, undefined);
  assert.equal(unrecorded.installationId, undefined);
  await declare([{ ...basic, entry: 'frontend/missing.html' }]);
  const unavailable = await project('installed', 'recorded');
  assert.equal(unavailable.frontends, undefined);
  assert.equal(unavailable.author, 'Author');
  assert.equal(unavailable.documentation.readme, 'README.md');
  assert.match(unavailable.warnings.join(' '), /bundled frontend/);
});

test('frontend serving selects the normalized declaration by ID and keeps only verified frontend assets', async t => {
  const root = await packageFixture(t);
  const script = join(root, 'frontend/app.js');
  await writeFile(script, 'export const revision = 1;');
  await writeFile(join(root, 'frontend/unsupported.ini'), 'data');
  await writeFile(join(root, 'README.md'), 'data');

  const fingerprint = await packageFingerprint(root);
  const { entry, assets } = await readFrontendPackage(root, fingerprint, basic.id);
  assert.deepEqual(entry, basic);
  assert.deepEqual([...assets.keys()].sort(), ['frontend/app.js', basic.entry]);
  assert.match(assets.get('frontend/app.js')!.contentType, /^text\/javascript/);
  assert.match(assets.get(basic.entry)!.contentType, /^text\/html/);
  await assert.rejects(readFrontendPackage(root, fingerprint, basic.entry), /not-found/);

  await writeFile(script, 'export const revision = 2;');
  await writeFile(join(root, 'dfsc.plugin.json'), JSON.stringify({ schemaVersion: 1, frontends: [{ ...basic, title: 'Changed' }] }));
  assert.equal(entry.title, basic.title);
  assert.equal(assets.get('frontend/app.js')!.data.toString(), 'export const revision = 1;');
  await assert.rejects(readFrontendPackage(root, fingerprint, basic.id), /stale/);
});

test('frontend capture rejects missing or invalid verified metadata and missing declared HTML', async t => {
  const root = await packageFixture(t), manifest = join(root, 'dfsc.plugin.json');
  await unlink(manifest);
  await assert.rejects(readFrontendPackage(root, await packageFingerprint(root), basic.id), /not-found/);
  for (const [data, code] of [
    [JSON.stringify({ schemaVersion: 1 }), 'not-found'],
    [JSON.stringify({ schemaVersion: 1, frontends: [{ ...basic, id: 'other' }] }), 'not-found'],
    [JSON.stringify({ schemaVersion: 1, frontends: [{ ...basic, entry: 'frontend/missing.html' }] }), 'not-found'],
    [JSON.stringify({ schemaVersion: 1, frontends: [{ ...basic, surfaces: ['floating'] }] }), 'invalid-presentation'],
    [JSON.stringify({ schemaVersion: 2, frontends: [basic] }), 'invalid-presentation'],
    ['{', 'invalid-presentation'],
    [Buffer.alloc(64 * 1024 + 1), 'too-large'],
  ] as const) {
    await writeFile(manifest, data);
    await assert.rejects(readFrontendPackage(root, await packageFingerprint(root), basic.id),
      { message: `capability:${code}` });
  }
});

test('frontend serving rejects oversized and linked assets', async t => {
  const root = await packageFixture(t);
  const file = join(root, 'frontend/workbench.html');
  await writeFile(file, Buffer.alloc(FRONTEND_HTML_LIMIT + 1));
  await assert.rejects(readFrontendPackage(root, await packageFingerprint(root), basic.id), /too-large/);
  await writeFile(file, '<title>Plot</title>');
  const fingerprint = await packageFingerprint(root);
  const unrelated = join(root, 'other');
  await mkdir(unrelated);
  await writeFile(join(unrelated, 'app.js'), 'export const x = 1;');
  try { await symlink(unrelated, join(root, 'frontend/linked'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') { t.skip('Directory links unavailable'); return; }
    throw error;
  }
  await assert.rejects(readFrontendPackage(root, fingerprint, basic.id), /invalid-path/);
});

test('the installable community rover passes the same declaration and frozen byte policy', async () => {
  const source = new URL('../../examples/community/desktop-companion/plugins/desktop-companion/', import.meta.url);
  const root = await realpath(fileURLToPath(source));
  const metadata = JSON.parse(await readFile(new URL('dfsc.plugin.json', source), 'utf8'));
  const entries = parseFrontends(metadata.frontends);
  assert.deepEqual(entries.map(entry => entry.surfaces), [['sidebar', 'window'], ['floating']]);
  const fingerprint = await packageFingerprint(root);
  for (const entry of entries) {
    const captured = await readFrontendPackage(root, fingerprint, entry.id);
    assert.deepEqual(captured.entry, entry);
    const { assets } = captured;
    assert.match(assets.get(entry.entry)!.contentType, /^text\/html/);
    assert.match(assets.get('frontend/rover.svg')!.contentType, /^image\/svg\+xml/);
  }
});
