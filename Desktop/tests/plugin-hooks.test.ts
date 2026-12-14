import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { installationReceipt, packageFingerprint, writeReceipts } from '../electron/plugin-files.mjs';
import { readInstalledPluginHooks, readPluginHooks } from '../electron/plugin-hooks.mjs';
import { hookFixtureWasm } from './fixtures/hook-runner-wasm.mjs';

const id = 'dfsc-progress-board';
const starter = fileURLToPath(new URL(`../../examples/plugins/hooks-starter/plugins/${id}/`, import.meta.url));

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-plugin-hooks-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'plugins', id);
  await mkdir(dirname(directory));
  await cp(starter, directory, { recursive: true });
  const writeJson = (file: string, value: unknown) => writeFile(join(directory, file), JSON.stringify(value));
  const manifest = JSON.parse(await readFile(join(directory, 'step.plugin.json'), 'utf8'));
  const receipt = installationReceipt({ name: id },
    { name: 'fixture-market', kind: 'local', path: root }, { id }, await packageFingerprint(directory));
  const record = () => writeReceipts(root, { version: 1, installations: [receipt] });
  return { root, directory, manifest, writeJson, receipt, record };
}

test('only the current unique recorded install can contribute a Hook', async t => {
  const { root, directory, record, receipt } = await fixture(t);
  const contribution = await readPluginHooks(directory, id);
  assert.equal(contribution?.file.rules[0]?.action.id, 'plugin:dfsc-progress-board/progress-board');
  assert.deepEqual(await readInstalledPluginHooks(root), []);
  await record();
  assert.deepEqual(await readInstalledPluginHooks(root), []);
  receipt.state = 'installed';
  await record();
  const [installed] = await readInstalledPluginHooks(root);
  assert.equal(installed.instance, receipt.instance);
  assert.equal(installed.fingerprint, receipt.fingerprint);
  assert.deepEqual(installed.file, contribution?.file);

  const duplicate = join(root, 'plugins', 'different-folder');
  await cp(directory, duplicate, { recursive: true });
  assert.deepEqual(await readInstalledPluginHooks(root), []);
  await rm(duplicate, { recursive: true });
  await writeFile(join(directory, 'README.md'), '# Changed after installation\n');
  assert.deepEqual(await readInstalledPluginHooks(root), []);
});

test('installed Hook delivery binds its manifest and runner bytes to the recorded package fingerprint', async t => {
  const { root, directory, manifest, writeJson, receipt, record } = await fixture(t);
  const module = 'hooks/observe.wasm';
  const target = join(directory, module);
  const initial = hookFixtureWasm({ state: { generation: 1 } });
  await mkdir(dirname(target));
  await writeFile(target, initial);
  await writeJson('dfsc.hooks.json', { schemaVersion: 1, hooksApiVersion: 1, rules: [], runtime: {
    apiVersion: 1, abi: 'wasm-json-v1', handlers: [{ id: 'observe', module, on: 'run.settled', origins: ['local'] }],
  } });
  receipt.state = 'installed';
  receipt.fingerprint = await packageFingerprint(directory);
  await record();
  const [installed] = await readInstalledPluginHooks(root, [receipt.instance]);
  assert.equal(installed.name, manifest.name);
  assert.equal(installed.fingerprint, receipt.fingerprint);
  assert.equal(installed.file.runtime?.handlers[0]?.module, module);
  assert.ok(installed.modules);
  assert.deepEqual(installed.modules.get(module), initial);

  const updated = hookFixtureWasm({ state: { generation: 2 } });
  await writeFile(target, updated);
  assert.deepEqual(await readInstalledPluginHooks(root, [receipt.instance]), []);
  assert.deepEqual(installed.modules.get(module), initial, 'the delivered snapshot does not change with the file');

  receipt.fingerprint = await packageFingerprint(directory);
  await record();
  const [reinstalled] = await readInstalledPluginHooks(root, [receipt.instance]);
  assert.deepEqual(reinstalled.modules?.get(module), updated);
});

test('Hook packages reject executable and implicit native capabilities, and non-data files', async t => {
  const { directory, manifest, writeJson } = await fixture(t);
  const reject = () => assert.rejects(readPluginHooks(directory, id), { code: 'invalid-hooks' });
  for (const extra of [
    { mcpServers: { tool: { command: 'node', args: ['server.mjs'] } } },
    { entry: 'server.mjs' },
    { provision: { command: 'node' } },
    { skills: ['skills'] },
    { agents: undefined },
  ]) {
    await writeJson('step.plugin.json', { ...manifest, ...extra });
    await reject();
  }
  await writeJson('step.plugin.json', manifest);
  const code = join(directory, 'assets', 'server.mjs');
  await mkdir(dirname(code));
  await writeFile(code, 'export {};');
  await reject();
});

test('Hook packages reject unknown protocol versions and cross-plugin action aliases', async t => {
  const { directory, writeJson } = await fixture(t);
  const declaration = (await readPluginHooks(directory, id))?.file;
  assert.ok(declaration);
  await writeJson('dfsc.hooks.json', { ...declaration, hooksApiVersion: 2 });
  await assert.rejects(readPluginHooks(directory, id), { code: 'unsupported-hooks' });
  const rules = [{ ...declaration.rules[0], action: { id: 'plugin:another-plugin/progress-board', params: {} } }];
  await writeJson('dfsc.hooks.json', { ...declaration, rules });
  await assert.rejects(readPluginHooks(directory, id), { code: 'invalid-hooks' });
});

test('targeted delivery verifies its receipt without inspecting other packages', async t => {
  const { root, receipt, record } = await fixture(t);
  receipt.state = 'installed';
  await record();
  const unrelated = join(root, 'plugins', 'unrelated');
  await mkdir(unrelated);
  await writeFile(join(unrelated, 'step.plugin.json'), Buffer.alloc(513 * 1024));
  await assert.rejects(readInstalledPluginHooks(root), { code: 'too-large' });
  const [installed] = await readInstalledPluginHooks(root, [receipt.instance]);
  assert.equal(installed.instance, receipt.instance);
  assert.deepEqual(await readInstalledPluginHooks(root, []), []);
});
