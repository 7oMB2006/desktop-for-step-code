import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { CapabilityService } from '../electron/capability-service';
import { PluginPermissions } from '../electron/plugin-permissions';
import { PluginHostBindingStore } from '../electron/plugin-host-contract.mjs';
import { PluginConfigurationStore } from '../electron/plugin-configuration.mjs';
import { mockHost } from '../../examples/plugins/host-client/testing.mjs';
import { digest, packageFingerprint, readReceipts } from '../electron/plugin-files.mjs';
import { gitBytes } from '../electron/git-workbench-repo';
import { webuiStorage } from '../electron/plugin-webui-storage';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { assertPluginUnused } from '../electron/plugin-ownership';
import { ownershipStartup } from './plugin-ownership-fixture';
import { marketplaceRuntime } from './marketplace-runtime-fixture';
import { isolatedEnvironment } from '../electron/runtime';
import { SessionRuntimes, type SessionRuntime, type WorkerTransport } from '../electron/session-runtimes';
import type { CapabilityMutation } from '../src/capabilities';
import type { CapabilityPolicy } from '../electron/capability-policy';

class Transport implements WorkerTransport {
  stopped = false;
  mcp: { name: string; status: string }[] | undefined = [];
  state: Record<string, unknown> = { sessionId: 'remote-removal', isStreaming: false };
  startup?: () => unknown;
  start() {}
  async request(type: string): Promise<any> {
    if (type === 'get_state') return this.state;
    if (type === 'get_messages') return { messages: [] };
    if (type === 'get_available_models') return { models: [] };
    if (type === 'desktop_startup') return this.startup?.();
    return {};
  }
  respond() {}
  async stop() { this.stopped = true; }
}

async function fixture(t: test.TestContext, nativeMarket = false, storage = false,
  beforeFrontendReplacement?: ConstructorParameters<typeof CapabilityService>[0]['beforeFrontendReplacement']) {
  const profile = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-remote-removal-')));
  const root = join(profile, 'step-runtime');
  await mkdir(root);
  const runtime = await marketplaceRuntime(profile);
  const service = new CapabilityService({ root, runtime, beforeFrontendReplacement,
    ...(storage && { clearPluginStorage: async (_id: string, instance: string) => {
      await webuiStorage(root, instance, 'cache', () => true);
      await webuiStorage(root, instance, 'data', () => true);
    } }),
    node: join(runtime, 'node', process.platform === 'win32' ? 'node.exe' : 'node'),
    environment: () => ({ ...isolatedEnvironment(root), GIT_ALLOW_PROTOCOL: 'file' }) });
  const transport = new Transport();
  const pool = new SessionRuntimes(() => {}, () => transport);
  const worker = await pool.open('node', 'step', root, {});
  transport.startup = ownershipStartup(worker, () => transport.mcp);
  worker.remoteAttached = true;
  const plugin = join(root, 'plugins', 'theme');
  await mkdir(plugin, { recursive: true });
  const manifest = { id: 'theme', name: 'Data-only theme', version: '1.0.0', skills: [], commands: [], agents: [] };
  const saveManifest = (value: unknown) => writeFile(join(plugin, 'step.plugin.json'), JSON.stringify(value));
  await saveManifest(manifest);
  await writeFile(join(plugin, 'dfsc.theme.json'), JSON.stringify({ schemaVersion: 1, renderer: 'stellar-v1' }));
  await writeFile(join(plugin, 'scene.json'), '{"fixture":true}');
  const source = join(profile, 'source');
  await mkdir(join(source, '.step-plugin'), { recursive: true });
  await writeFile(join(source, '.step-plugin/marketplace.json'), JSON.stringify({ name: 'fixture', plugins: [] }));
  let market = { name: 'fixture' };
  if (nativeMarket) {
    await service.mutate({ action: 'marketplace-add', source });
    market = (await service.catalog()).marketplaces.find(item => item.kind === 'local')!;
    assert.ok(market);
  } else {
    await mkdir(join(root, 'marketplaces', market.name, '.step-plugin'), { recursive: true });
    await writeFile(join(root, 'marketplaces', market.name, '.step-plugin/marketplace.json'), '{"plugins":[]}');
  }
  const guard = async (input: CapabilityMutation, policy: Readonly<CapabilityPolicy>) => {
    if (policy.scope === 'runtime') await pool.assertAllIdle({ stopHost: false, resources: true });
    if (policy.pluginId) await assertPluginUnused(policy.pluginId, pool);
  };
  t.after(async () => {
    await service.stop();
    await pool.stopAll();
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  });
  return { root, plugin, source, manifest, saveManifest, service, pool, transport, worker, market, guard };
}

async function installFixture(t: test.TestContext, storage = false) {
  const f = await fixture(t, true, storage);
  const marketRoot = join(f.root, 'marketplaces', f.market.name);
  const candidate = join(marketRoot, 'plugins', 'voyager');
  await mkdir(candidate, { recursive: true });
  const manifest = { ...f.manifest, id: 'voyager', name: 'Voyager theme' };
  await writeFile(join(candidate, 'step.plugin.json'), JSON.stringify(manifest));
  await writeFile(join(candidate, 'dfsc.theme.json'), '{"schemaVersion":1,"renderer":"stellar-v1"}');
  await writeFile(join(candidate, 'README.md'), '# Voyager fixture');
  await writeFile(join(marketRoot, '.step-plugin/marketplace.json'), JSON.stringify({
    name: 'fixture', plugins: [{ name: 'voyager', source: 'plugins/voyager' }],
  }));
  const input = async () => {
    const available = (await f.service.catalog()).available.find(item => item.name === 'voyager');
    assert.ok(available?.package);
    return { action: 'plugin-install', name: available.name, marketplace: available.marketplace, ref: available.package.ref } as const;
  };
  return { ...f, candidate, candidateManifest: manifest, input };
}

for (const mode of ['frontend', 'follow', 'routed'] as const)
test(`checked Git community upgrade keeps only verified decisions (${mode})`, async t => {
  const hosted = mode !== 'frontend';
  let policies: PluginPermissions;
  const f = await fixture(t, false, false, (id, update) => policies.beginUpdate(id, update?.permissions));
  policies = new PluginPermissions(f.root);
  await policies.load();
  const market = join(f.root, 'marketplaces', 'dfsc-community-plugins');
  const folder = join(market, 'plugins', 'speech');
  await mkdir(join(market, '.step-plugin'), { recursive: true });
  await mkdir(join(folder, 'dist'), { recursive: true });
  await writeFile(join(market, '.step-plugin/marketplace.json'), JSON.stringify({
    name: 'dfsc-community', plugins: [{ name: 'speech', source: './plugins/speech' }],
  }));
  const git = (...args: string[]) => gitBytes(market, args, { author: { name: 'Fixture', email: 'fixture@example.invalid' },
    config: [['core.autocrlf', 'false'], ['commit.gpgsign', 'false']] });
  await git('init', '--quiet');
  await git('remote', 'add', 'origin', 'https://github.com/7oMB2006/dfsc-community-plugins.git');
  await writeFile(join(folder, 'README.md'), 'Reviewed');
  await writeFile(join(folder, 'dist/web.mjs'), 'export {};');
  const stage = async (version: string, permissions: string[]) => {
    const mcpServers = { voice: { command: 'node', args: ['dist/web.mjs'], env: { STEPFUN_API_KEY: 'DFSC_INDEPENDENT_PLUGIN' } } };
    await writeFile(join(folder, 'step.plugin.json'), JSON.stringify({ id: 'speech', name: 'Speech', version, skills: [], commands: [], agents: [],
      ...(hosted && { mcpServers }) }));
    if (hosted) {
      const capabilities = permissions.filter(item => item !== 'model.text' && item.startsWith('model.'));
      await writeFile(join(folder, 'dfsc.host.json'), JSON.stringify({ schemaVersion: 1, hostApiVersion: 1,
        consumer: { kind: 'mcp-stdio', server: 'voice' }, capabilities, independentTools: true,
        ...(version !== '1.0.0' || mode === 'routed' ? { independentCapabilities: capabilities } : {}) }));
      await writeFile(join(folder, 'dfsc.settings.json'), JSON.stringify({ schemaVersion: 1,
        consumer: { kind: 'json-file-v1', server: 'voice' }, groups: [{ id: 'settings', title: 'Settings',
          fields: [{ id: 'model', type: 'text', label: version === '1.0.0' ? 'Model' : 'TTS model' }] }] }));
    }
    await writeFile(join(folder, 'dfsc.plugin.json'), JSON.stringify({ schemaVersion: 1, webui: {
      port: 3300, guide: 'README.md', auth: 'local-ticket-v1', managedEntry: 'dist/web.mjs', host: { version: 1, permissions },
    } }));
    const files: { path: string; sha256: string }[] = [];
    await packageFingerprint(folder, (path, bytes) => files.push({ path, sha256: digest(bytes) }));
    await writeFile(join(market, 'registry.lock.json'), JSON.stringify({ schemaVersion: 1, plugins: [{ id: 'speech', files }] }));
    await git('add', '-f', '.');
    const tree = (await git('write-tree')).toString().trim();
    const commit = (await git('commit-tree', tree, '-m', 'Fixture')).toString().trim();
    await git('update-ref', 'refs/remotes/origin/main', commit);
  };
  await stage('1.0.0', ['model.tts', 'account.voices']);
  const item = (await f.service.catalog()).available.find(entry => entry.name === 'speech')!;
  await f.service.mutate({ action: 'plugin-install', name: item.name, marketplace: item.marketplace, ref: item.package!.ref });
  const receipt = async () => (await readReceipts(f.root)).installations.find(row => row.id === 'speech')!;
  const { instance, fingerprint, source } = await receipt();
  const scope = { pluginId: 'speech', instance, fingerprint, caller: 'frontend' as const, entry: 'managed:webui',
    accountId: 'fixture', workspace: 'test', region: 'cn', channel: 'plan', capability: 'model.tts', model: 'tts' };
  await policies.change(scope, 'allow');
  const bindings = new PluginHostBindingStore(f.root);
  const descriptor = { kind: 'installed', provenance: 'recorded', root: join(f.root, 'plugins', 'speech'),
    name: 'speech', id: 'speech', instance, fingerprint, ref: item.package!.ref };
  if (mode === 'follow') await bindings.select(descriptor, { revision: 'unconfigured', mode,
    account: { id: digest('fixture'), region: 'cn', channel: 'plan' }, models: { 'model.tts': 'tts' } });
  if (mode === 'routed') {
    const saved = await new PluginConfigurationStore(f.root).save(descriptor, { ref: descriptor.ref,
      revision: 'unconfigured', values: { model: 'tts' }, secrets: {} });
    await bindings.select(descriptor, { revision: 'unconfigured', mode, configurationRevision: saved.revision,
      independentCapabilities: ['model.tts'] });
  }
  await stage('1.1.0', hosted ? ['model.tts', 'model.audio', 'model.music', 'model.text'] : ['model.tts', 'model.text']);
  await git('update-ref', 'refs/heads/main', 'refs/remotes/origin/main');
  const store = join(f.root, 'marketplaces', '.dfsc', 'dfsc-community-plugins', source, 'objects.git');
  await gitBytes(store, ['config', '--local', `url.${pathToFileURL(market).href}.insteadOf`,
    'https://github.com/7oMB2006/dfsc-community-plugins.git']);
  await writeFile(join(folder, 'README.md'), 'Uncommitted edit');
  await f.service.mutate({ action: 'marketplace-update', name: 'dfsc-community-plugins' });
  const installed = (await f.service.catalog()).plugins.find(plugin => plugin.id === 'speech')!;
  const input = { id: installed.id, ref: installed.package!.ref, candidate: installed.update!.ref! };
  const checked = await f.service.preflightUpdate(input);
  assert.deepEqual(checked.changes.filter(change => change.code === 'capability-added').map(change => change.field),
    hosted ? ['model.audio', 'model.music', 'model.text'] : ['model.text']);
  if (hosted) assert.ok(checked.changes.some(change => change.code === 'host-retained'));
  const result = await f.service.mutate({ action: 'plugin-update', ...input }, async (_, recheck) => { await recheck?.(); }, checked);
  const { commit } = JSON.parse(await readFile(join(resolve(process.env.DESKTOP_TEST_RUNTIME ?? 'runtime'), 'manifest.json'), 'utf8'));
  const warningByCommit: Record<string, string> = {
    '5309624e5deff3d8fee031f0853fe7e07bc68801': 'MCP declarations saved for voice; the server starts after Step restarts.',
    'ed1d6c0a8b6323ec6b0053acafe8b02e1b7e7239': 'MCP declarations saved for voice; running sessions start the server before their next request.',
  };
  assert.ok(warningByCommit[commit], `Unknown test runtime commit: ${commit}`);
  assert.deepEqual(result.warnings, hosted
    ? [warningByCommit[commit]] : []);
  const next = { ...scope, fingerprint: (await receipt()).fingerprint };
  assert.notEqual(next.fingerprint, fingerprint);
  await policies.load();
  assert.equal(policies.decision(next), 'allow');
  assert.equal(policies.decision({ ...next, capability: 'model.text' }), undefined);
  if (hosted) {
    const current = await bindings.current({ ...descriptor, fingerprint: next.fingerprint });
    assert.ok('mode' in current && current.configurationCurrent && current.mode === mode);
    assert.deepEqual(current.models, mode === 'follow' ? { 'model.tts': 'tts' } : {});
    if (mode === 'routed') assert.deepEqual(current.independentCapabilities, ['model.tts']);
    await policies.change({ ...next, capability: 'model.music' }, 'deny');
    assert.equal(policies.decision(next), 'allow');
    const broker = await mockHost();
    t.after(() => broker.close());
    const launch = await bindings.launch({ ...descriptor, fingerprint: next.fingerprint }, broker.launch());
    assert.deepEqual(launch.capabilities, ['model.tts']);
    assert.equal(policies.decision({ ...next, capability: 'model.audio' }), undefined);
    assert.equal(policies.decision({ ...next, capability: 'model.music' }), 'deny');
  }
});

async function managedFixture(t: test.TestContext) {
  const f = await installFixture(t, true);
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  assert.ok(address && typeof address === 'object');
  await new Promise<void>(resolve => probe.close(() => resolve()));
  await mkdir(join(f.candidate, 'dist'));
  await writeFile(join(f.candidate, 'dfsc.plugin.json'), JSON.stringify({ schemaVersion: 1,
    webui: { port: address.port, guide: 'README.md', auth: 'local-ticket-v1', managedEntry: 'dist/server.mjs', storage: 'directories-v1' } }));
  await writeFile(join(f.candidate, 'dist/server.mjs'), await readFile(new URL('./fixtures/storage-webui.mjs', import.meta.url)));
  const installed = async () => (await f.service.catalog()).plugins.find(item => item.id === 'voyager')!;
  return { ...f, installed };
}

test('managed update checks are passive and consent cannot follow a restarted frontend', async t => {
  const f = await managedFixture(t);
  await f.service.mutate(await f.input());
  const { instance } = await f.service.webuiOpen((await f.installed()).package!.ref);
  await writeFile(join(f.candidate, 'step.plugin.json'), JSON.stringify({ ...f.candidateManifest, version: '1.1.0' }));
  const before = await f.installed();
  const input = { id: before.id, ref: before.package!.ref, candidate: before.update!.ref! };
  const update = { action: 'plugin-update' as const, ...input };
  const guard: import('../electron/capability-policy').CapabilityGuard = async (_, recheck) => { await recheck?.(); };
  const first = f.service.managedTasks()[0].taskId;
  const previous = await f.service.preflightUpdate(input);
  assert.equal(previous.frontendRunning, true);
  assert.equal(f.service.managedTasks()[0].taskId, first);
  await assert.rejects(f.service.mutate(update), /webui-in-use/);
  await f.service.webuiControl({ action: 'stop', ref: input.ref });
  await f.service.webuiOpen(input.ref);
  const second = f.service.managedTasks()[0].taskId;
  assert.notEqual(second, first);
  await assert.rejects(f.service.mutate(update, guard, previous), /capability:stale/);
  const checked = await f.service.preflightUpdate(input);
  await assert.rejects(f.service.mutate(update, async () => { throw new Error('capability:session-busy'); }, checked), /session-busy/);
  assert.equal(f.service.managedTasks()[0].taskId, second);
  const phases: string[] = [];
  await f.service.mutate(update, guard, { ...checked, frontendProgress: phase => phases.push(phase) });
  assert.deepEqual(phases, ['stopped', 'writing']);
  assert.deepEqual(f.service.managedTasks(), []);
  const after = await f.installed();
  assert.equal(after.version, '1.1.0');
  assert.equal(after.package!.installationId, instance);
});

test('independent managed package persists across update and isolates retained and erased installations', async t => {
  const f = await managedFixture(t);
  const { installed } = f;
  const launch = async () => {
    const ref = (await installed()).package!.ref;
    const { instance } = await f.service.webuiOpen(ref);
    await f.service.webuiControl({ ref, action: 'stop' });
    return instance;
  };
  const remove = async (clear: boolean) => {
    const input = { id: 'voyager', ref: (await installed()).package!.ref };
    const check = await f.service.preflightRemoval(input);
    assert.equal(check.canClearStorage, true);
    return f.service.remove(input, async (_, recheck) => { await recheck?.(); },
      { ...check, ...(clear && { clearStorage: true }) });
  };
  await f.service.mutate(await f.input());
  const first = await launch();
  await writeFile(join(f.candidate, 'step.plugin.json'), JSON.stringify({ ...f.candidateManifest, version: '1.1.0' }));
  const before = await installed();
  await f.service.mutate({ action: 'plugin-update', id: before.id, ref: before.package!.ref, candidate: before.update!.ref! });
  assert.equal(await launch(), first);
  await remove(false);
  assert.equal(await webuiStorage(f.root, first, 'data'), 2);
  await f.service.mutate(await f.input());
  const second = await launch();
  assert.notEqual(first, second);
  assert.equal(await webuiStorage(f.root, second, 'data'), 1);
  await remove(true);
  assert.equal(await webuiStorage(f.root, second, 'data'), 0);
  assert.equal(await webuiStorage(f.root, second, 'cache'), 0);
  assert.equal(await webuiStorage(f.root, first, 'data'), 2);
  await f.service.mutate(await f.input());
  const third = await launch();
  await symlink(join(f.root, 'desktop-plugins/webui-storage', first, 'data'),
    join(f.root, 'desktop-plugins/webui-storage', third, 'cache/redirect'), 'junction');
  assert.ok((await remove(true)).warnings.includes('capability:plugin-storage-incomplete'));
  assert.equal(await installed(), undefined);
  assert.equal(await webuiStorage(f.root, first, 'data'), 2);
});

test('idle Remote installs a referenced data-only theme without restarting its worker', async t => {
  const f = await installFixture(t), input = await f.input();
  await f.service.mutate(input, options => f.guard(input, options));
  const installed = (await f.service.catalog()).plugins.find(item => item.id === 'voyager');
  assert.equal(installed?.package?.provenance, 'recorded');
  assert.equal(f.worker.remoteAttached, true);
  assert.equal(f.pool.workers.get(f.worker.id), f.worker);
  assert.equal(f.transport.stopped, false);
  assert.match(await readFile(join(f.root, 'plugins/voyager/README.md'), 'utf8'), /Voyager fixture/);
});

test('removal preflight binds the installed target without stopping its runtime or deleting files', async t => {
  const f = await fixture(t);
  const plugin = (await f.service.catalog()).plugins.find(item => item.id === 'theme')!;
  const checked = await f.service.preflightRemoval({ id: plugin.id, ref: plugin.package!.ref });
  assert.equal(checked.scope, 'theme');
  assert.equal(checked.status, 'compatible');
  assert.equal(f.transport.stopped, false);
  assert.ok(await readFile(join(f.plugin, 'step.plugin.json')));
  await assert.rejects(f.service.preflightRemoval({ id: 'different', ref: plugin.package!.ref }), /stale/);
});

test('removal rechecks package proof before the guard may release a session', async t => {
  const f = await fixture(t);
  const plugin = (await f.service.catalog()).plugins.find(item => item.id === 'theme')!;
  const input = { id: plugin.id, ref: plugin.package!.ref };
  const checked = await f.service.preflightRemoval(input);
  let reachedRelease = false;
  await assert.rejects(f.service.remove(input, async (_policy, recheck) => {
    await f.saveManifest({ ...f.manifest, version: '9.0.0' });
    await recheck!();
    reachedRelease = true;
  }, checked), /stale/);
  assert.equal(reachedRelease, false);
  assert.equal(f.transport.stopped, false);
  assert.ok(await readFile(join(f.plugin, 'step.plugin.json')));
});

test('removal refuses a pending transaction before calling the release guard', async t => {
  const f = await fixture(t);
  const plugin = (await f.service.catalog()).plugins.find(item => item.id === 'theme')!;
  const input = { id: plugin.id, ref: plugin.package!.ref };
  const checked = await f.service.preflightRemoval(input);
  await mkdir(join(f.root, 'desktop-plugins'), { recursive: true });
  await writeFile(join(f.root, 'desktop-plugins/update-transaction.json'), '{}');
  let guarded = false;
  await assert.rejects(f.service.remove(input, async () => { guarded = true; }, checked), /update-recovery-required/);
  assert.equal(guarded, false);
});

test('a busy Remote updates a proven theme without replacing its runtime, RPC, session or installation instance', async t => {
  const f = await installFixture(t), install = await f.input();
  await f.service.mutate(install, policy => f.guard(install, policy));
  const receiptFile = join(f.root, 'desktop-plugins/installations.json');
  const before = JSON.parse(await readFile(receiptFile, 'utf8')).installations.find((item: any) => item.id === 'voyager');
  const rpc = f.worker.rpc, sessionId = f.worker.state?.sessionId;
  await writeFile(join(f.candidate, 'step.plugin.json'), JSON.stringify({ ...f.candidateManifest, version: '1.1.0' }));
  const plugin = (await f.service.catalog()).plugins.find(item => item.id === 'voyager')!;
  assert.equal(plugin.update?.status, 'available');
  const input = { action: 'plugin-update', id: plugin.id, ref: plugin.package!.ref, candidate: plugin.update!.ref! } as const;
  f.worker.busy = true;
  f.transport.state.isStreaming = true;
  await f.service.mutate(input, async policy => {
    assert.equal(policy.scope, 'theme');
    await f.guard(input, policy);
  });
  const after = JSON.parse(await readFile(receiptFile, 'utf8')).installations.find((item: any) => item.id === 'voyager');
  assert.equal(after.instance, before.instance);
  assert.notEqual(after.fingerprint, before.fingerprint);
  assert.equal(JSON.parse(await readFile(join(f.root, 'plugins/voyager/step.plugin.json'), 'utf8')).version, '1.1.0');
  assert.equal(f.pool.workers.get(f.worker.id), f.worker);
  assert.equal(f.worker.rpc, rpc);
  assert.equal(f.worker.state?.sessionId, sessionId);
  assert.equal(f.worker.remoteAttached, true);
  assert.equal(f.transport.stopped, false);
});

test('theme update refuses a candidate changed after classification and preserves the installed version', async t => {
  const f = await installFixture(t), install = await f.input();
  await f.service.mutate(install, policy => f.guard(install, policy));
  await writeFile(join(f.candidate, 'step.plugin.json'), JSON.stringify({ ...f.candidateManifest, version: '1.1.0' }));
  const plugin = (await f.service.catalog()).plugins.find(item => item.id === 'voyager')!;
  const input = { action: 'plugin-update', id: plugin.id, ref: plugin.package!.ref, candidate: plugin.update!.ref! } as const;
  await assert.rejects(f.service.mutate(input, async policy => {
    assert.equal(policy.scope, 'theme');
    await f.guard(input, policy);
    await writeFile(join(f.candidate, 'step.plugin.json'),
      JSON.stringify({ ...f.candidateManifest, version: '1.1.0', commands: ['commands'] }));
  }), /capability:stale/);
  assert.equal(JSON.parse(await readFile(join(f.root, 'plugins/voyager/step.plugin.json'), 'utf8')).version, '1.0.0');
  assert.equal(f.transport.stopped, false);
});

test('new installations cannot bypass an explicitly strict caller guard under Remote', async t => {
  const f = await installFixture(t);
  for (const extra of [
    { entry: 'index.js' }, { skills: ['skills'] }, { commands: ['commands'] }, { agents: ['agents'] },
    { mcpServers: { tools: { command: 'never-run' } } }, { mcpServers: 'mcp.json' },
    { skills: null }, { futureCapability: {} }, { provision: {} },
  ]) {
    await writeFile(join(f.candidate, 'step.plugin.json'), JSON.stringify({ ...f.candidateManifest, ...extra }));
    const input = await f.input();
    await assert.rejects(f.service.mutate(input, () =>
      f.pool.assertAllIdle({ stopHost: false, resources: true })), /Unbind Remote/);
  }
  await writeFile(join(f.candidate, 'step.plugin.json'), JSON.stringify(f.candidateManifest));
  const input = await f.input();
  for (const forged of [
    { ...input, ref: undefined }, { ...input, ref: 'not-issued' },
    { ...input, name: 'other' }, { ...input, marketplace: 'other' },
  ]) {
    const input = { ...forged, preserveRuntime: true };
    await assert.rejects(f.service.mutate(input, options => f.guard(forged, options)), /Unbind Remote/);
  }
  await assert.rejects(readFile(join(f.root, 'plugins/voyager/step.plugin.json')), { code: 'ENOENT' });
});

test('a verified non-theme installation is next-start only and leaves a busy Remote intact', async t => {
  const f = await installFixture(t);
  await writeFile(join(f.candidate, 'step.plugin.json'), JSON.stringify({
    ...f.candidateManifest, mcpServers: { tools: { command: 'never-run' } },
  }));
  const input = await f.input(), rpc = f.worker.rpc;
  f.worker.busy = true; f.transport.state.isStreaming = true;
  await f.service.mutate(input, async policy => {
    assert.equal(policy.scope, 'next-start');
    await f.guard(input, policy);
  });
  assert.equal(f.worker.rpc, rpc);
  assert.equal(f.transport.stopped, false);
  assert.equal(f.worker.busy, true);
  assert.equal((await f.service.catalog()).plugins.find(plugin => plugin.id === 'voyager')?.package?.provenance, 'recorded');
});

test('theme installation rejects a changed candidate after the idle guard without publishing it', async t => {
  const f = await installFixture(t), input = await f.input();
  await assert.rejects(f.service.mutate(input, async options => {
    assert.equal(options.scope, 'theme');
    await f.guard(input, options);
    await writeFile(join(f.candidate, 'step.plugin.json'), JSON.stringify({ ...f.candidateManifest, entry: 'changed.js' }));
  }), /capability:stale/);
  await assert.rejects(readFile(join(f.root, 'plugins/voyager/step.plugin.json')), { code: 'ENOENT' });
  assert.equal(f.worker.remoteAttached, true);
  assert.equal(f.transport.stopped, false);
});

test('theme installation refuses pending recovery before and after the guard without recovering it', async t => {
  const f = await installFixture(t), input = await f.input();
  const journal = join(f.root, 'desktop-plugins/update-transaction.json');
  await mkdir(join(f.root, 'desktop-plugins'), { recursive: true });
  const bytes = '{"pending":"must remain untouched"}';
  await writeFile(journal, bytes);
  await assert.rejects(f.service.mutate(input, options => f.guard(input, options)), /update-recovery-required/);
  assert.equal(await readFile(journal, 'utf8'), bytes);
  await rm(journal);
  await assert.rejects(f.service.mutate(input, async options => {
    assert.equal(options.scope, 'theme');
    await f.guard(input, options);
    await writeFile(journal, bytes);
  }), /capability:update-recovery-required/);
  assert.equal(await readFile(journal, 'utf8'), bytes);
  await assert.rejects(readFile(join(f.root, 'plugins/voyager/step.plugin.json')), { code: 'ENOENT' });
});

test('idle Remote survives marketplace removal and data-only theme uninstall without restarting its worker', async t => {
  const f = await fixture(t, true);
  for (const input of [
    { action: 'marketplace-remove', name: f.market.name },
    { action: 'plugin-remove', id: 'theme' },
  ] as const) {
    await f.service.mutate(input, options => f.guard(input, options));
    assert.equal(f.worker.remoteAttached, true);
    assert.equal(f.pool.workers.get(f.worker.id), f.worker);
    assert.equal(f.transport.stopped, false);
    if (input.action === 'marketplace-remove')
      assert.match(await readFile(join(f.plugin, 'step.plugin.json'), 'utf8'), /Data-only theme/);
  }
  const catalog = await f.service.catalog();
  assert.equal(catalog.plugins.length, 0);
  assert.equal(catalog.marketplaces.some(item => item.name === f.market.name), false);
});

test('idle Remote can add and refresh Git markets and check updates without changing installed plugins', async t => {
  const f = await fixture(t);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: f.source, encoding: 'utf8', stdio: 'pipe' });
  git('init', '--quiet');
  git('add', '--', '.');
  const commit = () => git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-am', 'Offline market revision');
  commit();
  const installed = await readFile(join(f.plugin, 'step.plugin.json'), 'utf8');
  const add = { action: 'marketplace-add', source: pathToFileURL(f.source).href } as const;
  await f.service.mutate(add, options => f.guard(add, options));
  const market = (await f.service.catalog()).marketplaces.find(item => item.kind === 'git')!;
  assert.ok(market);
  for (const [revision, action] of ['marketplace-update', 'plugin-check-updates'].entries()) {
    await writeFile(join(f.source, '.step-plugin/marketplace.json'),
      JSON.stringify({ name: 'fixture', plugins: [], revision }));
    commit();
    const input: CapabilityMutation = action === 'marketplace-update'
      ? { action, name: market.name } : { action: 'plugin-check-updates' };
    await f.service.mutate(input, options => f.guard(input, options));
    const { sources } = JSON.parse(await readFile(join(f.root, 'desktop-plugins/sources.json'), 'utf8'));
    const identity = sources.find((item: { name: string }) => item.name === market.name).generation;
    const cache = join(f.root, 'marketplaces', '.dfsc', market.name, identity);
    const branch = await readFile(join(cache, 'objects.git/branch'), 'utf8');
    const active = git('-C', join(cache, 'objects.git'), 'rev-parse', `refs/remotes/origin/${branch}`).trim();
    assert.equal(active, git('rev-parse', 'HEAD').trim());
    assert.equal(JSON.parse(await readFile(join(cache, active, '.step-plugin/marketplace.json'), 'utf8')).revision, revision);
    assert.equal(await readFile(join(f.plugin, 'step.plugin.json'), 'utf8'), installed);
    assert.equal(f.worker.remoteAttached, true);
    assert.equal(f.pool.workers.get(f.worker.id), f.worker);
    assert.equal(f.transport.stopped, false);
  }
});

const busyCases: [string, (worker: SessionRuntime, transport: Transport) => void, RegExp][] = [
  ['task', worker => { worker.busy = true; }, /Stop this session/],
  ['queue', worker => { worker.queued = true; }, /pending messages/],
  ['operation', worker => { worker.mutating = true; }, /Session operation/],
  ['side question', worker => { worker.btwActive = true; }, /side question/],
  ['background work', worker => { worker.backgroundActive = true; }, /background/],
  ['approval', worker => { worker.pendingUI.set('approval', { id: 'approval' } as any); }, /Stop this session/],
  ['active goal', worker => {
    worker.launch!.goal = { status: 'active' } as any;
  }, /Pause the active goal/],
  ['stream observed by RPC', (_worker, transport) => { transport.state.isStreaming = true; }, /Stop this session/],
  ['compaction observed by RPC', (_worker, transport) => { transport.state.isCompacting = true; }, /Stop this session/],
  ['pending messages observed by RPC', (_worker, transport) => { transport.state.pendingMessageCount = 1; }, /Stop this session/],
];
for (const [label, setBusy, message] of busyCases) {
  test(`data-only theme installation leaves Remote ${label} undisturbed`, async t => {
    const f = await installFixture(t), input = await f.input();
    setBusy(f.worker, f.transport);
    await f.service.mutate(input, options => f.guard(input, options));
    assert.ok(await readFile(join(f.root, 'plugins/voyager/step.plugin.json')));
    assert.equal(f.worker.remoteAttached, true);
    assert.equal(f.transport.stopped, false);
  });
}
for (const action of ['plugin-remove', 'marketplace-remove', 'marketplace-add', 'marketplace-update', 'plugin-check-updates'] as const) {
  for (const [label, setBusy, message] of busyCases) {
    test(`${action} leaves Remote ${label} undisturbed`, async t => {
      const f = await fixture(t);
      setBusy(f.worker, f.transport);
      const input: CapabilityMutation = action === 'plugin-remove' ? { action, id: 'theme' }
        : action === 'marketplace-add' ? { action, source: f.source }
        : action === 'plugin-check-updates' ? { action } : { action, name: f.market.name };
      if (action === 'marketplace-update') {
        const classified = new Error('classification complete');
        await assert.rejects(f.service.mutate(input, async policy => {
          await f.guard(input, policy);
          assert.equal(policy.scope, 'discovery');
          throw classified;
        }), error => error === classified);
      } else await f.service.mutate(input, options => f.guard(input, options));
      assert.equal(f.worker.remoteAttached, true);
      assert.equal(f.transport.stopped, false);
      if (action !== 'plugin-remove') assert.ok(await readFile(join(f.plugin, 'step.plugin.json')));
      if (action !== 'marketplace-remove')
        assert.ok(await readFile(join(f.root, 'marketplaces', f.market.name, '.step-plugin/marketplace.json')));
    });
  }
}

test('theme files do not exempt executable, malformed or unknown plugin declarations from Remote ownership', async t => {
  const f = await fixture(t);
  const sentinel = new Error('classification only');
  for (const extra of [
    { entry: 'index.js' }, { skills: ['skills'] }, { commands: ['commands'] }, { agents: ['agents'] },
    { mcpServers: { tools: { command: 'never-run' } } }, { mcpServers: 'mcp.json' },
    { skills: null }, { extensions: [] }, { futureCapability: {} }, { provision: {} },
  ]) {
    await f.saveManifest({ ...f.manifest, ...extra });
    await assert.rejects(f.service.mutate({ action: 'plugin-remove', id: 'theme' }, async options => {
      assert.equal(options.scope, 'runtime', JSON.stringify(extra));
      throw sentinel;
    }), error => error === sentinel);
  }
});

test('duplicate IDs, missing theme metadata and links cannot authorize a Remote-preserving removal', async t => {
  const f = await fixture(t);
  const probe = async () => {
    const sentinel = new Error('classification only');
    await assert.rejects(f.service.mutate({ action: 'plugin-remove', id: 'theme' }, async options => {
      assert.equal(options.scope, 'runtime');
      throw sentinel;
    }), error => error === sentinel);
  };
  const duplicate = join(f.root, 'plugins/duplicate');
  await mkdir(duplicate);
  await writeFile(join(duplicate, 'step.plugin.json'), JSON.stringify(f.manifest));
  await probe();
  await rm(duplicate, { recursive: true });
  await rm(join(f.plugin, 'dfsc.theme.json'));
  await probe();
  await writeFile(join(f.plugin, 'dfsc.theme.json'), '{"schemaVersion":1,"renderer":"stellar-v1"}');
  await symlink(f.root, join(f.plugin, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await probe();
});

test('theme removal revalidates its frozen fingerprint after the idle and resource checks', async t => {
  const f = await fixture(t);
  const input = { action: 'plugin-remove', id: 'theme' } as const;
  await assert.rejects(f.service.mutate(input, async options => {
    assert.equal(options.scope, 'theme');
    await f.guard(input, options);
    await f.saveManifest({ ...f.manifest, entry: 'changed-after-check.js' });
  }), /capability:stale/);
  assert.match(await readFile(join(f.plugin, 'step.plugin.json'), 'utf8'), /changed-after-check/);
  assert.equal(f.worker.remoteAttached, true);
  assert.equal(f.transport.stopped, false);
});

test('data-only removal retains MCP usage and unavailable-observation guards', async t => {
  const f = await fixture(t);
  const input = { action: 'plugin-remove', id: 'theme' } as const;
  for (const mcp of [[{ name: 'theme__tools', status: 'connected' }], undefined]) {
    f.transport.mcp = mcp;
    await assert.rejects(f.service.mutate(input, options => f.guard(input, options)),
      mcp ? /resource-in-use/ : /runtime-ownership-unknown/);
    assert.ok(await readFile(join(f.plugin, 'step.plugin.json')));
  }
});

test('pending plugin recovery cannot be disguised as Remote-preserving market maintenance', async t => {
  const f = await fixture(t);
  const journal = join(f.root, 'desktop-plugins/update-transaction.json');
  await mkdir(join(f.root, 'desktop-plugins'), { recursive: true });
  await writeFile(journal, '{"pending":"must remain untouched"}');
  for (const input of [
    { action: 'marketplace-add', source: f.source }, { action: 'marketplace-update', name: f.market.name },
    { action: 'plugin-check-updates' }, { action: 'marketplace-remove', name: f.market.name },
    { action: 'plugin-remove', id: 'theme' },
  ] as const) {
    await assert.rejects(f.service.mutate(input, options => f.guard(input, options)), /update-recovery-required/);
    assert.equal(await readFile(journal, 'utf8'), '{"pending":"must remain untouched"}');
  }
});

test('recovery appearing after the guard is refused inside the native management worker', async t => {
  const f = await fixture(t);
  const input = { action: 'plugin-check-updates' } as const;
  const journal = join(f.root, 'desktop-plugins/update-transaction.json');
  await assert.rejects(f.service.mutate(input, async options => {
    assert.equal(options.scope, 'discovery');
    await f.guard(input, options);
    await mkdir(join(f.root, 'desktop-plugins'), { recursive: true });
    await writeFile(journal, '{"pending":"must remain untouched"}');
  }), /capability:update-recovery-required/);
  assert.equal(await readFile(journal, 'utf8'), '{"pending":"must remain untouched"}');
  assert.equal(f.worker.remoteAttached, true);
  assert.equal(f.transport.stopped, false);
});

test('renderer-supplied flags cannot exempt capability mutations from a strict caller or restart guard', async t => {
  const f = await fixture(t);
  for (const mutation of [
    { action: 'plugin-toggle', id: 'theme', enabled: false },
    { action: 'plugin-update', id: 'theme', ref: 'fixture-ref', candidate: 'fixture-candidate' },
    { action: 'plugin-install', name: 'theme', marketplace: f.market.name },
    { action: 'skill-create', name: 'fixture', description: 'Fixture', instructions: 'Never execute.' },
    { action: 'mcp-toggle', name: 'fixture', enabled: false },
  ] satisfies CapabilityMutation[]) {
    const input = { ...mutation, allowRemote: true, preserveRuntime: true };
    await assert.rejects(f.service.mutate(input, () => f.pool.assertAllIdle({ stopHost: false, resources: true })),
      mutation.action === 'plugin-update' ? /capability:stale/ : /Unbind Remote/);
  }
  await assert.rejects(f.pool.assertIdle(f.worker, { allowRemote: true }), /Unbind Remote/);
  await assert.rejects(f.pool.assertAllIdle({ stopHost: true, allowRemote: true }), /Unbind Remote/);
  await assert.rejects(f.pool.assertIdle(f.worker, { stopHost: false }), /Unbind Remote/);
});
