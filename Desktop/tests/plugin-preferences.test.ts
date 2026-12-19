import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginPreferences } from '../electron/plugin-preferences';
import type { FrontendBinding } from '../electron/plugin-frontend-broker';
import { parseFrontendCapabilities } from '../src/plugin-frontend-capabilities.mjs';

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
  return { events, open, advance() { now += 1000; } };
}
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
  for (const data of [{ apiKey: 'private' }, { nested: {} }, { value: Infinity }, { token: 'x' }])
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
