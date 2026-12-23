import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { RpcProcess, isolatedEnvironment } from '../../Desktop/electron/runtime.ts';
import { readRuntimeBaseline } from '../../Desktop/scripts/runtime-baseline.mjs';
import { retainTestProfile } from '../../Desktop/scripts/test-profile.mjs';
import { verifyInputs } from './verify-upgrade.mjs';

// Responsibility map, never a list of features to advertise in a runtime manifest.
export const layers = {
  foundation: ['windows-build', 'desktop-auth-exports', 'desktop-memory-auth', 'desktop-mcp-credential-isolation'],
  sessionHooks: ['desktop-summary-rpc', 'desktop-hooks-bridge'],
  asyncStartup: ['desktop-async-startup', 'desktop-auto-resume-origin'],
  delegation: ['subagent-child-env', 'desktop-workflow-role', 'desktop-subagent-session-privacy',
    'desktop-subagent-redaction', 'desktop-subagent-role-models', 'desktop-custom-subagents',
    'desktop-subagent-display-names', 'desktop-subagent-model-only', 'desktop-plugin-subagent-authority',
    'desktop-background-reply'],
  tasks: ['desktop-cron-state', 'desktop-cron-management', 'desktop-cron-recovery', 'desktop-cron-management-beta',
    'desktop-cron-recovery-guard', 'desktop-cron-session-ownership-v1', 'desktop-background-lifecycle',
    'desktop-background-control', 'desktop-background-command-state'],
  interactions: ['desktop-plan-review', 'desktop-clarification-beta', 'desktop-btw', 'desktop-template-input',
    'desktop-completion-review'],
  storage: ['desktop-session-import'],
  usage: ['desktop-usage-recency', 'desktop-usage-ledger'],
  models: ['desktop-ultra-effort', 'desktop-gemini-api'],
  web: ['desktop-web-search', 'desktop-web-takeover'],
  pluginBridge: ['desktop-plugin-management', 'desktop-plugin-host-launch', 'desktop-plugin-mcp-reload'],
};

async function probe(dir, profile, name, parent, prelude, desktop) {
  const root = join(profile, name);
  const project = join(root, 'workspace');
  const plugins = join(root, 'plugins');
  await mkdir(root);
  await mkdir(project);
  await mkdir(plugins);
  await writeFile(join(plugins, '.stepcode-preinstalled'), '["steppage"]');
  await writeFile(join(root, 'config.toml'), '[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
  const env = { ...isolatedEnvironment(root, parent), STEPCODE_DISABLE_TELEMETRY: '1',
    DFSC_ASYNC_STARTUP_V1: '1', DFSC_RUNTIME_ID: randomUUID(), DFSC_CONFIGURATION_REVISION: randomUUID(),
    DFSC_RUNTIME_HOST_V1: '1', STEPCODE_DESKTOP_AUTH_PATH: join(root, 'auth.json'), STEPCODE_DESKTOP_AUTH_DATA: '{}',
    NODE_OPTIONS: prelude(`import { Socket } from 'node:net';
      Socket.prototype.connect = () => { throw new Error('Offline contract probe'); };`) };
  const node = join(dir, 'node/node.exe');
  const bundle = join(dir, 'step/dist/bundle');
  const log = join(root, 'startup.jsonl');
  const pluginId = 'reload-probe';
  const plugin = join(plugins, pluginId);
  const declare = role => writeFile(join(plugin, 'step.plugin.json'), JSON.stringify({
    id: pluginId, mcpServers: { local: { command: node,
      args: [join(desktop, 'scripts/fixture-plugin-reload-mcp.mjs'), role, log, join(root, 'release'), join(root, 'fail')] } },
  }));
  if (desktop) {
    await mkdir(plugin);
    await declare('before');
  }
  const rpc = new RpcProcess(() => {});
  const result = {};
  try {
    rpc.start(node, join(bundle, 'step.js'), project, env, ['--no-skills', '--no-context-files', '--include-live-events']);
    const { sessionId, desktopStartup } = await rpc.request('get_state');
    assert.equal(desktopStartup.runtimeId, env.DFSC_RUNTIME_ID);
    const identity = { sessionId, startupEpoch: desktopStartup.startupEpoch };
    for (const action of ['bind', 'model']) await rpc.request('desktop_startup', { ...identity, action });
    // Match PluginHostLauncher.open: the inventory is not valid until discovery finishes.
    const deadline = Date.now() + 60000;
    for (;;) {
      const state = await rpc.request('desktop_startup', { action: 'state' }, 10000);
      assert.equal(state.runtimeId, env.DFSC_RUNTIME_ID);
      assert.equal(state.sessionId, sessionId);
      assert.equal(state.startupEpoch, identity.startupEpoch);
      assert.ok(state.targetBound && state.modelReady);
      assert.notEqual(state.discovery, 'failed');
      if (state.discovery === 'ready' && (!desktop || state.toolsSettledAt)) break;
      assert.ok(Date.now() < deadline, 'Timed out waiting for plugin discovery');
      await delay(100);
    }
    try {
      const response = await rpc.request('desktop_plugin_host', { action: 'list' });
      result.host = Array.isArray(response.records) && !response.records.length;
    } catch (error) {
      if (!/Unknown command: desktop_plugin_host/.test(error.message)) throw error;
      result.host = false;
    }
    try {
      const response = await rpc.request('desktop_plugin_reload', { action: 'inspect',
        sessionId, pluginId: 'probe-absent', root: join(plugins, 'probe-absent') });
      result.inspect = response.status;
    } catch (error) {
      if (!/Invalid resident plugin session/.test(error.message)) throw error;
      result.inspect = 'rejected';
    }
    if (desktop) {
      const reload = async (action, args = {}) => (await rpc.request('desktop_plugin_reload',
        { action, sessionId, pluginId, root: plugin, ...args })).status;
      const starts = async () => (await readFile(log, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line));
      assert.equal(await reload('inspect'), 'ready');
      await assert.rejects(reload('reload', { sessionId: 'other' }), /session/i);
      assert.equal(await reload('reload', { root: project }), 'unsupported');
      await declare('after');
      assert.deepEqual((await starts()).map(s => s.role), ['before']);
      assert.equal(await reload('reload'), 'applied');
      const rows = await starts();
      assert.deepEqual(rows.map(s => s.role), ['before', 'after']);
      assert.notEqual(rows[0].pid, rows[1].pid);
      assert.throws(() => process.kill(rows[0].pid, 0), { code: 'ESRCH' });
      await writeFile(join(plugin, 'dfsc.host.json'), JSON.stringify({ consumer: { server: 'local' } }));
      assert.equal(await reload('reload'), 'unsupported');
      assert.deepEqual(await starts(), rows);
      console.log('Dedicated stdio reload: replacement, prior exit, owner, root and sidecar checks passed');
    }
  } finally {
    try { await rpc.stop(); }
    catch (error) { retainTestProfile(profile); throw error; }
  }

  // Probe only a newly created, unreceipted directory in this disposable profile.
  const target = join(plugins, 'agent-team');
  await mkdir(target);
  const url = pathToFileURL(join(bundle, 'index.js')).href;
  const sdk = JSON.parse(execFileSync(node, ['--input-type=module', '-e', `
    import * as api from ${JSON.stringify(url)};
    import assert from 'node:assert/strict';
    import { mkdir, writeFile } from 'node:fs/promises';
    import { join } from 'node:path';
    if (typeof api.readStepPluginManifest === 'function') {
      const sourcePath = join(process.cwd(), 'local-source');
      const name = 'local-example';
      await mkdir(sourcePath);
      for (const version of ['1.0.0', '2.0.0']) {
        await writeFile(join(sourcePath, 'step.plugin.json'), JSON.stringify({ id: name, version }));
        const dest = join(process.cwd(), 'stage-' + version);
        const installed = await api.installMarketplacePlugin({ name, sourcePath, marketplace: 'local', declaration: {} },
          dest, { provision: false });
        const { manifest, errors } = await api.readStepPluginManifest(installed.installedPath);
        assert.deepEqual(errors, []);
        assert.equal(manifest.version, version);
        assert.equal((await api.uninstallPlugin(dest, name)).removedPath, installed.installedPath);
      }
    }
    let blocked = false;
    try { await api.uninstallPlugin(${JSON.stringify(plugins)}, 'agent-team'); }
    catch (error) {
      if (!/state preservation is required/.test(error.message)) throw error;
      blocked = true;
    }
    console.log(JSON.stringify({ reader: typeof api.readStepPluginManifest === 'function', blocked }));
  `], { env, cwd: project, windowsHide: true, encoding: 'utf8', timeout: 15000 }));
  if (sdk.blocked) assert.ok((await stat(target)).isDirectory());
  else await assert.rejects(stat(target), { code: 'ENOENT' });
  return { ...result, ...sdk };
}

export async function verifyContracts({ runtime, profile, parent, prelude, candidate, desktop, tsx }) {
  const { manifest } = await readRuntimeBaseline('v018');
  const ids = Object.values(layers).flat();
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids.sort(), [...manifest.patchIds].sort());
  for (const [layer, members] of Object.entries(layers)) {
    assert.ok((layer === 'foundation' ? candidate : candidate[layer]).patchedTree);
    console.log(`${layer}: ${members.length}`);
  }
  console.log(`${ids.length} v018 markers accounted for; this is not a parity verdict.`);
  const old = await verifyInputs(runtime, candidate);
  const control = await probe(old, profile, 'control', parent, prelude);
  console.log('v018 plugin control:', control);
  assert.deepEqual(control, { host: true, inspect: 'absent', reader: true, blocked: true });
  const actual = await probe(runtime, profile, 'candidate', parent, prelude, desktop);
  console.log('Dedicated candidate plugin contracts:', actual);
  assert.deepEqual(actual, control, 'Dedicated plugin bridge differs from the v018 control');
  execFileSync(process.execPath, ['--import', tsx, '--test', '--test-concurrency=2',
    'tests/plugin-host-runtime.test.ts', 'tests/agent-team-removal-contract.test.ts',
    'tests/plugin-reload-coordinator.test.ts', 'tests/plugin-host-launcher.test.ts', 'tests/plugin-host-broker.test.ts',
    'tests/plugin-host-contract.test.ts', 'tests/plugin-host-descriptor.test.ts', 'tests/plugin-host-settings.test.ts'],
  { cwd: desktop, env: { ...parent, DESKTOP_TEST_RUNTIME: runtime,
    DFSC_TEST_RUNTIME_PLUGINS: join(runtime, 'step/dist/bundle/index.js') }, windowsHide: true, stdio: 'inherit' });
}
