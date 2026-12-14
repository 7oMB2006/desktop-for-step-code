import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { packageFingerprint, readReceipts, writeReceipts } from '../electron/plugin-files.mjs';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';

const { createCapabilitySettings } = await import(pathToFileURL(resolve('electron/capability-settings.mjs')).href);

type RemovalIdentity = { instance: string; source: string; fingerprint: string };
type Uninstall = (
  pluginsDir: string,
  folder: string,
  options?: { desktopRemoval?: RemovalIdentity },
) => Promise<unknown>;

async function fixture(t: test.TestContext, id = 'agent-team', uninstall?: Uninstall) {
  const created = await mkdtemp(join(tmpdir(), 'dfsc-agent-team-removal-'));
  const root = await realpath(created);
  t.after(() => removeTestProfile(created));
  const directory = join(root, 'plugins', id);
  await mkdir(directory, { recursive: true });
  for (const name of ['desktop-plugins', 'marketplaces', 'agent']) await mkdir(join(root, name));
  await writeFile(join(directory, 'step.plugin.json'), JSON.stringify({ id, name: 'Fixture', version: '3.0.0' }));
  await writeFile(join(directory, 'README.md'), '# Removal fixture\n');
  const receipt = { instance: randomUUID(), folder: id, id, source: randomUUID(), marketplace: 'fixture',
    fingerprint: await packageFingerprint(directory), state: 'installed' as const };
  await writeReceipts(root, { version: 1, installations: [receipt] });
  const old = { HOME: process.env.HOME, STEPCODE_STORAGE_ROOT_DIR: process.env.STEPCODE_STORAGE_ROOT_DIR,
    STEP_CODING_AGENT_DIR: process.env.STEP_CODING_AGENT_DIR, STEP_CLIENT: process.env.STEP_CLIENT };
  Object.assign(process.env, { HOME: root, STEPCODE_STORAGE_ROOT_DIR: root,
    STEP_CODING_AGENT_DIR: join(root, 'agent'), STEP_CLIENT: 'desktop-for-step-code' });
  t.after(() => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const manifest = async (target: string) => ({
    manifest: JSON.parse(await readFile(join(target, 'step.plugin.json'), 'utf8')), errors: [],
  });
  const calls: { args: Parameters<Uninstall>; receipt: unknown; binding: unknown }[] = [];
  const upstream = {
    async listInstalledStepPlugins() {
      return { plugins: [{ id, rootPath: directory, name: id, version: '3.0.0',
        mcpServers: [], warnings: [] }], warnings: [] };
    },
    readStepPluginManifest: manifest,
    async uninstallPlugin(...args: Parameters<Uninstall>) {
      calls.push({ args, receipt: (await readReceipts(root)).installations[0],
        binding: JSON.parse(await readFile(join(root, 'desktop-plugins', 'bindings', `${id}.json`), 'utf8')) });
      if (uninstall) await uninstall(...args);
    },
    readStepConfig() { return {}; },
    async listMarketplaceSources() { return []; },
    async discoverStepPluginResourcePaths() { return { skillPaths: [], warnings: [] }; },
    SettingsManager: { fromStorage() { return {}; } },
    DefaultPackageManager: class { async resolve() { return { skills: [] }; } },
  };
  return { root, directory, receipt, calls, manager: createCapabilitySettings(upstream, { root }) };
}

test('Desktop passes the exact removal identity only after recording revocation', async t => {
  const f = await fixture(t);
  await f.manager.mutate({ action: 'plugin-remove', id: 'agent-team' });
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].args, [join(f.root, 'plugins'), 'agent-team', { desktopRemoval: {
    instance: f.receipt.instance, source: f.receipt.source, fingerprint: f.receipt.fingerprint,
  } }]);
  assert.deepEqual(f.calls[0].receipt, { ...f.receipt, state: 'removing' });
  assert.deepEqual(f.calls[0].binding, {
    version: 1, instance: f.receipt.instance, id: 'agent-team', revoked: true,
  });
  assert.deepEqual((await readReceipts(f.root)).installations, []);
});

test('Desktop retains the original two-argument removal call for other plugins', async t => {
  const f = await fixture(t, 'other-plugin');
  await f.manager.mutate({ action: 'plugin-remove', id: 'other-plugin' });
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].args, [join(f.root, 'plugins'), 'other-plugin']);
  assert.deepEqual((await readReceipts(f.root)).installations, []);
});

const runtimeModule = process.env.DFSC_TEST_RUNTIME_PLUGINS;
test('Desktop management removes a different Agent Team revision through the actual runtime',
  { skip: !runtimeModule && 'Set DFSC_TEST_RUNTIME_PLUGINS to the Step runtime plugins.ts source' }, async t => {
    if (!runtimeModule) throw new Error('The runtime module path is required');
    const { uninstallPlugin } = await import(pathToFileURL(resolve(runtimeModule)).href) as { uninstallPlugin: Uninstall };
    const f = await fixture(t, 'agent-team', uninstallPlugin);
    await f.manager.mutate({ action: 'plugin-remove', id: 'agent-team' });
    assert.equal(f.calls.length, 1);
    await assert.rejects(lstat(f.directory), { code: 'ENOENT' });
    assert.deepEqual((await readReceipts(f.root)).installations, []);
  });
