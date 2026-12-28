import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { acceptanceGroups, acceptanceTimeouts, defaultAcceptanceTimeout, localOnly, macosGroupScripts,
  platformOnly, validateInventory, windowsGroups } from './ci-acceptance.mjs';
import { executeScript, groupScripts, runGroup } from './ci-windows.mjs';
import { assertStagingNodeVersion } from '../Desktop/scripts/staging-node-version.mjs';

test('Windows staging excludes Node 24 releases with the TCP-connect crash', () => {
  for (const version of ['v24.0.0', 'v24.14.1', 'v24.15.0']) {
    assert.throws(() => assertStagingNodeVersion(version, 'win32'), /24\.16\.0/);
    assert.doesNotThrow(() => assertStagingNodeVersion(version, 'darwin'));
  }
  for (const version of ['v22.19.0', 'v24.16.0', 'v24.17.0', 'v26.0.0']) {
    assert.doesNotThrow(() => assertStagingNodeVersion(version, 'win32'));
  }
});

const files = readdirSync(new URL('../Desktop/scripts/', import.meta.url)).filter(file => /^verify-.*\.mjs$/.test(file));

test('every acceptance script is assigned exactly once or explicitly remains outside CI', () => {
  validateInventory(files);
  assert.equal(Object.values(acceptanceGroups).flat().length, files.length - localOnly.length - Object.values(platformOnly).flat().length);
  assert.deepEqual(windowsGroups, ['interface', 'sessions', 'runtime']);
  assert.ok(acceptanceGroups.interface.includes('verify-selection-inheritance.mjs'));
  assert.ok(acceptanceGroups.interface.includes('verify-notice-toast.mjs'),
    'Notice component timing needs the interface job that provisions Playwright Chromium');
  assert.ok(acceptanceGroups.runtime.includes('verify-plugin-reload-electron.mjs'));
  assert.ok(localOnly.includes('verify-plugin-reload-web.mjs'));
  assert.ok(acceptanceGroups.runtime.includes('verify-profile-lifecycle.mjs'));
  assert.ok(!localOnly.includes('verify-profile-lifecycle.mjs'));
  assert.ok(acceptanceGroups.interface.includes('verify-runtime-startup-status.mjs'));
  assert.ok(acceptanceGroups.sessions.includes('verify-optional-mcp-loop.mjs'));
  assert.ok(acceptanceGroups.sessions.includes('verify-task-workspaces.mjs'));
  assert.ok(acceptanceGroups.sessions.includes('verify-draft-worktrees.mjs'));
  assert.ok(acceptanceGroups.sessions.includes('verify-project-memory.mjs'));
  assert.ok(acceptanceGroups.sessions.includes('verify-resident-project-memory.mjs'));
  assert.ok(acceptanceGroups.runtime.includes('verify-task-workspace-hooks.mjs'));
  assert.ok(acceptanceGroups.sessions.includes('verify-conversation-media.mjs'));
  assert.ok(localOnly.includes('verify-tool-status-web.mjs'));
  for (const script of ['verify-model-catalog.mjs', 'verify-network-settings.mjs', 'verify-provider-proxy.mjs']) {
    assert.ok(acceptanceGroups.runtime.includes(script));
    assert.ok(!localOnly.includes(script));
    assert.equal(Object.values(acceptanceGroups).flat().filter(name => name === script).length, 1);
  }
  assert.equal(acceptanceTimeouts['verify-workers-electron.mjs'], 720_000);
  for (const [script, timeout] of Object.entries(acceptanceTimeouts)) {
    assert.ok(Object.values(acceptanceGroups).flat().includes(script));
    if (script !== 'verify-workers-electron.mjs') assert.equal(timeout, 300000);
  }
});

test('worker UI uses Chromium on both platforms and the two Windows host suites run independently', () => {
  for (const script of ['verify-worker-reply-decision.mjs', 'verify-worker-session.mjs']) {
    assert.ok(groupScripts('interface').includes(script));
    assert.ok(macosGroupScripts('interface').includes(script));
  }
  for (const script of ['verify-workers-electron.mjs', 'verify-worker-existing-electron.mjs']) {
    assert.ok(groupScripts('runtime').includes(script));
    assert.ok(!macosGroupScripts('all').includes(script));
  }
});

test('Windows sessions shares native interface and upgrade checks without dropping coverage', () => {
  const moved = ['verify-first-run.mjs', 'verify-device-storage-electron.mjs',
    'verify-plugin-update-electron.mjs', 'verify-cron-v018-upgrade.mjs'];
  assert.deepEqual(groupScripts('sessions').slice(-moved.length), moved);
  for (const script of moved) {
    assert.equal(windowsGroups.flatMap(groupScripts).filter(name => name === script).length, 1);
    assert.ok(!localOnly.includes(script));
  }
});

test('LAN browser checks use Chromium CI on both platforms while native host checks stay local', () => {
  const browser = 'verify-web-remote.mjs', native = 'verify-web-remote-electron.mjs';
  assert.ok(groupScripts('interface').includes(browser));
  assert.ok(macosGroupScripts('interface').includes(browser));
  assert.ok(localOnly.includes(native));
  assert.ok(!Object.values(acceptanceGroups).flat().includes(native));
  assert.ok(!macosGroupScripts('all').includes(native));
});

test('file preview fixtures run in interface acceptance on both platforms', () => {
  for (const script of ['verify-file-preview.mjs', 'verify-visual-file-preview.mjs', 'verify-file-preview-interaction.mjs']) {
    assert.ok(groupScripts('interface').includes(script));
    assert.ok(macosGroupScripts('interface').includes(script));
  }
});

test('context virtualization runs in interface CI while comparative timing stays local', () => {
  const functional = 'verify-context-virtualization.mjs';
  const benchmark = 'verify-context-performance.mjs';
  assert.ok(acceptanceGroups.interface.includes(functional));
  assert.ok(!localOnly.includes(functional));
  assert.equal(Object.values(acceptanceGroups).flat().filter(script => script === functional).length, 1);
  assert.ok(localOnly.includes(benchmark));
  assert.ok(!Object.values(acceptanceGroups).flat().includes(benchmark));
});

test('macOS package verification is registered in native CI without entering Windows groups', () => {
  assert.deepEqual(platformOnly.macos, ['verify-macos-package.mjs', 'verify-macos-updater.mjs']);
  const workflow = readFileSync(new URL('../.github/workflows/macos-integration.yml', import.meta.url), 'utf8');
  const acceptance = readFileSync(new URL('../.github/workflows/macos-acceptance.yml', import.meta.url), 'utf8');
  for (const script of platformOnly.macos) {
    assert.ok(script === 'verify-macos-updater.mjs' ? acceptance.includes('node ../scripts/ci-macos.mjs') : workflow.includes(`node scripts/${script}`));
    assert.ok(!Object.values(acceptanceGroups).flat().includes(script));
  }
  assert.throws(() => validateInventory(files, acceptanceGroups, localOnly, {}), /Unassigned/);
  assert.throws(() => validateInventory(files, acceptanceGroups, localOnly,
    { macos: [...platformOnly.macos, acceptanceGroups.runtime[0]] }), /Duplicate/);
});

test('Darwin resident refusal requires the ARM64 public candidate package, not a production runtime', () => {
  const script = 'verify-darwin-resident-admission.mjs';
  assert.deepEqual(platformOnly.darwinCandidate, [script]);
  assert.ok(!windowsGroups.flatMap(groupScripts).includes(script));
  assert.ok(!macosGroupScripts('all').includes(script));
  const workflow = readFileSync(new URL('../.github/workflows/public-step-code-candidate.yml', import.meta.url), 'utf8');
  const step = workflow.split(/\n {6}- name: /).find(step => step.includes(`node scripts/${script}`));
  assert.ok(step);
  assert.match(step, /if: matrix\.target == 'darwin-arm64'/);
  assert.match(step, /package\/mac-arm64\/DFSC Public Image Evaluation\.app/);
  assert.match(step, /package-integrity\.json/);
});

test('inventory rejects duplicate, missing, new unassigned and unknown-group entries', () => {
  const duplicate = structuredClone(acceptanceGroups);
  duplicate.sessions.push(duplicate.interface[0]);
  assert.throws(() => validateInventory(files, duplicate), /Duplicate/);
  const missing = structuredClone(acceptanceGroups);
  missing.interface.pop();
  assert.throws(() => validateInventory(files, missing), /Unassigned/);
  assert.throws(() => validateInventory([...files, 'verify-new-feature.mjs']), /Unassigned/);
  assert.throws(() => validateInventory(files.filter(file => file !== acceptanceGroups.interface[0])), /Missing/);
  assert.throws(() => validateInventory(files, { ...acceptanceGroups, typo: [] }), /three Windows/);
  assert.throws(() => validateInventory(files, { ...acceptanceGroups, runtime: [] }), /Empty/);
  assert.throws(() => validateInventory(files, acceptanceGroups, [...localOnly, acceptanceGroups.runtime[0]]), /Duplicate/);
  assert.throws(() => groupScripts('toString'), /Unknown/);
  assert.throws(() => groupScripts(undefined), /Unknown/);
});

test('each group executes in order with at most one active script and preserves cwd/timeouts', async () => {
  for (const group of windowsGroups) {
    let active = 0;
    const executed = [];
    const rows = await runGroup(group, {
      log() {},
      async execute(script, options) {
        assert.equal(++active, 1);
        assert.ok(options.cwd.endsWith('Desktop'));
        const name = script.replaceAll('\\', '/').split('/').at(-1);
        assert.equal(options.timeout, acceptanceTimeouts[name] ?? defaultAcceptanceTimeout);
        executed.push(name);
        await new Promise(resolve => setImmediate(resolve));
        active--;
      },
    });
    assert.deepEqual(executed, acceptanceGroups[group]);
    assert.ok(rows.every(row => row.status === 'success' && row.seconds >= 0));
  }
});

test('every script has a finite default deadline and records its identity before execution', async () => {
  assert.equal(defaultAcceptanceTimeout, 300000);
  const events = [];
  await assert.rejects(runGroup('runtime', {
    log() {},
    record(rows, active) { events.push({ completed: rows.length, active }); },
    execute(script, options) {
      const pending = events.at(-1);
      assert.equal(pending.completed, 0);
      assert.equal(pending.active.script, 'verify-electron.mjs');
      assert.equal(pending.active.timeoutMs, defaultAcceptanceTimeout);
      assert.ok(Number.isFinite(Date.parse(pending.active.startedAt)));
      assert.equal(options.timeout, defaultAcceptanceTimeout);
      throw new Error('fixture stopped');
    },
  }), /verify-electron.mjs failed/);
  assert.equal(events.at(-1).completed, 1);
  assert.equal(events.at(-1).active, null);
});

test('failure stops the group without hiding the failing script or running later scripts', async () => {
  const executed = [];
  let recorded;
  await assert.rejects(runGroup('sessions', {
    log() {},
    execute(script) {
      executed.push(script);
      if (executed.length === 2) throw new Error('Fixture failure');
    },
    record(rows) { recorded = [...rows]; },
  }), /verify-launch-modes.mjs failed/);
  assert.equal(executed.length, 2);
  assert.deepEqual(recorded.map(row => row.status), ['success', 'failure']);
});

test('cancellation between scripts cannot start another acceptance', async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(runGroup('runtime', {
    log() {}, signal: controller.signal,
    execute() { calls++; controller.abort(); },
  }), /abort/i);
  assert.equal(calls, 1);
});

test('command-line listing validates groups without starting Electron', () => {
  const cli = fileURLToPath(new URL('./ci-windows.mjs', import.meta.url));
  const run = (group, args = ['--list']) => spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8', env: { ...process.env, CI_WINDOWS_GROUP: group },
  });
  for (const group of windowsGroups) {
    const result = run(group);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(`${group}: ${acceptanceGroups[group].length} serial checks`));
    assert.deepEqual(result.stdout.trim().split('\n').slice(1), acceptanceGroups[group]);
  }
  assert.notEqual(run('typo').status, 0);
  assert.notEqual(run('').status, 0);
  assert.notEqual(run('runtime', ['--list', 'extra']).status, 0);
});

test('script runner propagates real success, nonzero exit, timeout and abort', async () => {
  await executeScript(fileURLToPath(new URL('./fixtures/ci-exit-ok.mjs', import.meta.url)));
  await assert.rejects(executeScript(fileURLToPath(new URL('./fixtures/ci-exit-fail.mjs', import.meta.url))), /exited with 7/);
  const hanging = fileURLToPath(new URL('./fixtures/ci-wait.mjs', import.meta.url));
  await assert.rejects(executeScript(hanging, { timeout: 150 }), /timed out/);
  const controller = new AbortController();
  const pending = executeScript(hanging, { signal: controller.signal });
  const timer = setTimeout(() => controller.abort(), 150);
  try { await assert.rejects(pending, /cancelled/); } finally { clearTimeout(timer); }
});

test('Windows cancellation terminates both the owned script and its descendant', { skip: process.platform !== 'win32', timeout: 15000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ci-process-tree-'));
  const receipt = join(directory, 'pids.json');
  const previous = process.env.CI_FIXTURE_PID_FILE;
  process.env.CI_FIXTURE_PID_FILE = receipt;
  const controller = new AbortController();
  const pending = executeScript(fileURLToPath(new URL('./fixtures/ci-wait.mjs', import.meta.url)), { signal: controller.signal });
  // Attach rejection handling before the readiness poll to avoid an unhandled rejection.
  pending.catch(() => {});
  let pids;
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try {
    const deadline = Date.now() + 5000;
    while (!pids && Date.now() < deadline) {
      try { pids = JSON.parse(readFileSync(receipt, 'utf8')); } catch {}
      if (!pids) await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(pids, 'Fixture must publish its owned PIDs');
    assert.ok(alive(pids.parent) && alive(pids.child));
    controller.abort();
    await assert.rejects(pending, /cancelled/);
    assert.equal(alive(pids.parent), false);
    assert.equal(alive(pids.child), false);
  } finally {
    controller.abort();
    await pending.catch(() => {});
    // Cleanup remains restricted to PIDs created by this fixture if an assertion fails.
    for (const pid of Object.values(pids ?? {})) {
      if (alive(pid)) execFileSync('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true, stdio: 'pipe' });
    }
    if (previous === undefined) delete process.env.CI_FIXTURE_PID_FILE;
    else process.env.CI_FIXTURE_PID_FILE = previous;
    if (existsSync(receipt)) unlinkSync(receipt);
    rmdirSync(directory);
  }
});
