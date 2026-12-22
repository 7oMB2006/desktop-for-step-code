import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginPreferences } from '../electron/plugin-preferences';
import type { FrontendBinding } from '../electron/plugin-frontend-broker';
import { parseFrontendCapabilities } from '../src/plugin-frontend-capabilities.mjs';
import { connectFrontendHost } from '../../examples/plugins/frontend-sdk/dfsc-frontend.mjs';

const declaration = parseFrontendCapabilities({ version: 1, permissions: [], storage: ['plugin', 'workspace', 'account'] })!;
const current = () => true;
const binding: FrontendBinding = {
  pluginId: 'audio', instance: 'one', viewId: 'page', fingerprint: 'package', label: 'Audio', entry: 'webui',
  workspace: 'dir', readScope: { workspace: 'dir', accountId: 'one', channel: 'plan', region: 'cn' },
  declaration, current, emit() {},
};
const empty = { ok: true, value: { revision: 'empty', data: {} } };
async function fixture(t: test.TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-preferences-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  let now = 0;
  const events: string[] = [];
  const open = () => new PluginPreferences(root, id => events.push(id), () => now);
  return { root, events, open, advance() { now += 1000; } };
}
test('an interrupted replacement preserves legacy scalar data and future structured writes', async t => {
  const { root, open } = await fixture(t);
  const scope = 'plugin';
  const saved = await open().request(binding, { scope, revision: 'empty', data: { layout: 'compact' } }, current);
  assert.ok(saved.ok);
  const dir = join(root, 'desktop-plugins/preferences');
  const [name] = await readdir(dir);
  const file = join(dir, name);
  const original = await readFile(file);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { writePrivateData } from '${new URL('../electron/plugin-files.mjs', import.meta.url).href}';
    await writePrivateData(process.argv[1], process.argv[2], { version: 1, rows: {} },
      { beforeCommit: () => process.exit(73) });
  `, root, `desktop-plugins/preferences/${name}`], { windowsHide: true, timeout: 10000 });
  assert.equal(child.status, 73, child.stderr?.toString());
  assert.deepEqual(await readFile(file), original);
  assert.deepEqual(await open().request(binding, { scope }, current), saved);
  const data = { layout: 'compact', gallery: { selectedId: 'sample' } };
  const next = await open().request(binding, { scope, revision: (saved.value as { revision: string }).revision, data }, current);
  assert.ok(next.ok);
  assert.deepEqual(await open().request(binding, { scope }, current), next);
  assert.deepEqual(Object.values<{ data: unknown }>(JSON.parse(await readFile(file, 'utf8')).rows)[0].data, { layout: 'compact' });
});
test('storage declarations are strict; webui and packaged views share only matching partitions', async t => {
  assert.ok(declaration);
  for (const storage of [[], ['plugin', 'plugin'], ['credentials']])
    assert.equal(parseFrontendCapabilities({ version: 1, permissions: [], storage }), undefined);
  const { open, events } = await fixture(t);
  const store = open();
  for (const scope of ['plugin', 'workspace', 'account']) {
    const values = await Promise.all(['first', 'second'].map(voice => store.request(binding,
      { scope, revision: 'empty', data: { voice } }, current)));
    assert.equal(values[0].ok, true);
    assert.deepEqual(values[1], { ok: false, error: 'CONFLICT' });
    const reboot = open();
    assert.deepEqual(await reboot.request({ ...binding, entry: 'packaged' }, { scope }, current), values[0]);
    for (const change of [{ pluginId: 'other' }, { instance: 'reinstalled' },
      ...(scope === 'workspace' ? [{ workspace: 'other' }] : []),
      ...(scope === 'account' ? [{ readScope: { ...binding.readScope!, accountId: 'other' } }] : [])])
      assert.deepEqual(await reboot.request({ ...binding, ...change }, { scope }, current), empty);
  }
  assert.equal(new Set(events).size, 3);
  await store.clear(binding, current);
  assert.deepEqual(await store.request(binding, { scope: 'plugin' }, current), empty);
});
test('storage refuses overquota, secrets, undeclared, stale and cross-instance requests', async t => {
  const { open, advance } = await fixture(t);
  const store = open(), scope = 'plugin', revision = 'empty';
  const bad = { ok: false, error: 'INVALID_REQUEST' };
  for (const data of [{ apiKey: 'private' }, { nested: [{ password: 'x' }] }, { value: Infinity }, { token: 'x' }])
    assert.deepEqual(await store.request(binding, { scope, revision, data }, current), bad);
  assert.deepEqual(await store.request(binding, { scope, pluginId: 'other' }, current), bad);
  assert.deepEqual(await store.request({ ...binding, declaration: { version: 1, permissions: [] } }, { scope }, current),
    { ok: false, error: 'UNDECLARED' });
  const data = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`v${i}`, 'x'.repeat(4096)]));
  assert.deepEqual(await store.request(binding, { scope, revision, data }, current), { ok: false, error: 'QUOTA' });
  let active = true;
  const pending = store.request(binding, { scope, revision, data: { voice: 'old' } }, () => active);
  active = false;
  assert.deepEqual(await pending, { ok: false, error: 'STALE_CONTEXT' });
  for (let i = 0; i < 22; i++) assert.deepEqual(await store.request(binding, { scope }, current), empty);
  assert.deepEqual(await store.request(binding, { scope }, current), { ok: false, error: 'BUSY' });
  advance();
  assert.deepEqual(await store.request(binding, { scope }, current), empty);
});

test('SDK structured data survives restart and only current revisions delete the selected partition', async t => {
  const { open, events } = await fixture(t);
  let store = open();
  const host = await connectFrontendHost({ version: 1, invoke() {}, cancel() {}, subscribe() {},
    context: () => ({ ok: true, value: { version: 1, permissions: [] } }),
    storage: (input: unknown) => store.request(binding, input, current) });
  const sdk = host.storage!;
  const data = { title: 'page', items: [{ size: 1, flags: [false, null] }], layout: {} };
  const first = await sdk.write('workspace', 'empty', data);
  const other = await sdk.write('plugin', 'empty', { legacy: true });
  store = open();
  assert.ok(await store.usage(binding));
  assert.deepEqual(await sdk.read('workspace'), { revision: first.revision, data });
  await assert.rejects(sdk.delete('workspace', 'empty'), /CONFLICT/);
  const cleared = await sdk.delete('workspace', first.revision);
  assert.deepEqual(cleared.data, {});
  assert.notEqual(cleared.revision, 'empty');
  await assert.rejects(sdk.write('workspace', 'empty', data), /CONFLICT/);
  await assert.rejects(sdk.write('workspace', first.revision, data), /CONFLICT/);
  assert.deepEqual(await sdk.read('plugin'), other);
  assert.deepEqual(await open().request(binding, { scope: 'workspace' }, current), { ok: true, value: cleared });
  assert.equal(events.length, 3);
});

test('structured validation is bounded and rejects unsafe keys, sparse arrays and ambiguous requests', async t => {
  const { open } = await fixture(t);
  const store = open();
  const base = { scope: 'plugin', revision: 'empty' };
  const cycle: unknown[] = [];
  cycle.push(cycle);
  for (const data of [{ value: cycle }, { a: [[[[[[]]]]]] }, { a: new Array(4) }, { a: new Date() },
    { a: Array(129).fill(1) }, { a: Array(10).fill(Array(120).fill(null)) },
    { a: [{ x: 'Bearer secret' }] }, JSON.parse('{"a":{"__proto__":{}}}')])
    assert.deepEqual(await store.request(binding, { ...base, data }, current), { ok: false, error: 'INVALID_REQUEST' });
  assert.deepEqual(await store.request(binding, { ...base, delete: true, data: {} }, current), { ok: false, error: 'INVALID_REQUEST' });
  assert.equal(await store.usage(binding), 0);
});
