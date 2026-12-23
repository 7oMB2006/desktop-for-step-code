import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { launchDesktopAcceptance, prepareDesktopAcceptance } from './desktop-acceptance.mjs';
import { mkdtemp, retainTestProfile } from './test-profile.mjs';
import { candidateRuntimeBaseline, defaultRuntimeBaseline, readRuntimeBaseline, windowsReleaseBaseline } from './runtime-baseline.mjs';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const profile = await mkdtemp(join(tmpdir(), 'dfsc-hidden-'));
const executablePath = process.env.DESKTOP_VERIFY_EXE;
const target = executablePath ? 'package' : 'source';
const candidate = process.argv.includes('--runtime-candidate');
const releaseRehearsal = process.argv.includes('--rehearse-v030');
const shipping = !candidate && !releaseRehearsal && defaultRuntimeBaseline === windowsReleaseBaseline;
assert.ok(!candidate || !releaseRehearsal, 'Choose a single runtime identity');
if (candidate || releaseRehearsal) assert.ok(executablePath, 'Build identity requires the packaged executable');
const output = resolve(process.env.DESKTOP_VERIFY_OUTPUT ?? join(root, 'test-results/background-desktop', target));
await mkdir(output, { recursive: true });
await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'en', autoCheckUpdates: false, workspaces: [] }));
const options = { executablePath, cwd: root, args: executablePath ? [] : [root], timeout: 60000,
  env: { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_STARTUP_WINDOW: '1' } };
// This check proves the hidden mode even when its enclosing CI job runs other native tests.
const settings = { controller: {} };
const prepared = await prepareDesktopAcceptance(options, settings);

let observer, observerExit, observation, observerError = '', app, failure;
const pids = new Set();
const timed = (ms = 15000) => AbortSignal.timeout(ms);
const report = { target, mode: prepared.mode, launches: 0, secondInstance: false };
try {
  if (process.platform === 'win32') {
    const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script = fileURLToPath(new URL('observe-desktop-windows.ps1', import.meta.url));
    observer = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    observerExit = once(observer, 'close', { signal: timed(150000) });
    observerExit.catch(() => {});
    observer.stderr.setEncoding('utf8').on('data', text => { observerError += text; });
    const lines = createInterface({ input: observer.stdout });
    lines.on('line', line => { if (line.startsWith('{')) observation = JSON.parse(line); });
    assert.deepEqual(await once(lines, 'line', { signal: timed() }), ['ready'], 'Start the OS observer before Electron');
  }
  for (let index = 0; index < 2; index++) {
    app = await launchDesktopAcceptance(electron, options, settings);
    pids.add(app.process().pid);
    pids.add(await app.evaluate(() => process.pid));
    let page;
    const rendererDeadline = timed(30000);
    while (!page) {
      page = app.windows().find(page => page.url().endsWith('/renderer/index.html'));
      if (!page) await delay(50, undefined, { signal: rendererDeadline });
    }
    await page.getByRole('button', { name: 'Plugin marketplace', exact: true }).click();
    await page.getByRole('tab', { name: 'Marketplaces', exact: true }).click();
    await page.getByRole('button', { name: 'Add marketplace', exact: true }).waitFor();

    if ((candidate || releaseRehearsal || shipping) && index === 1) {
      const { manifest } = await readRuntimeBaseline(candidate ? candidateRuntimeBaseline : windowsReleaseBaseline,
        { allowCandidate: candidate, releaseRehearsal });
      const info = await page.evaluate(() => window.desktop.appBuildInfo());
      assert.deepEqual(info.runtime, { commit: manifest.commit,
        baseline: shipping ? 'v0.3.0' : releaseRehearsal ? 'v0.3.0-rehearsal' : 'v0.3.0-candidate' });
      await page.locator('.sidebar-settings').click();
      await page.getByRole('button', { name: 'About', exact: true }).click();
      const versions = page.locator('.about-versions');
      await versions.getByText(info.runtime.baseline, { exact: true }).waitFor();
      await versions.getByRole('button', { name: 'Copy build commit', exact: true })
        .getByText(manifest.commit.slice(0, 7), { exact: true }).waitFor();
      report.runtime = info.runtime;
    }

    if (index === 0) {
      await app.evaluate(({ app }) => {
        globalThis.acceptanceSecondInstance = false;
        app.once('second-instance', () => { globalThis.acceptanceSecondInstance = true; });
        app.emit('activate', {}, true);
      });
      const second = spawn(prepared.options.executablePath, prepared.options.args, {
        cwd: root, env: prepared.options.env, windowsHide: true, stdio: 'ignore', signal: timed(),
      });
      pids.add(second.pid);
      assert.deepEqual(await once(second, 'exit', { signal: timed() }), [0, null]);
      assert.equal(await app.evaluate(() => globalThis.acceptanceSecondInstance), true);
      report.secondInstance = true;
    }
    const state = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => ({
      visible: window.isVisible(), focused: window.isFocused(), minimized: window.isMinimized(), focusable: window.isFocusable(),
    })));
    assert.ok(state.length > 0);
    for (const window of state) {
      assert.deepEqual(window, { visible: false, focused: false, minimized: false, focusable: false });
    }
    await closeDesktopFixtureAndWait(app);
    app = undefined;
    report.launches++;
  }
} catch (error) {
  failure = error;
} finally {
  try {
    if (app) await closeDesktopFixtureAndWait(app);
  } catch (error) { retainTestProfile(profile); throw error; }
  finally {
    if (observer) {
      observer.stdin.end();
      try {
        const [code] = await observerExit;
        assert.equal(code, 0, observerError);
      } catch (error) { observer.kill(); throw error; }
    }
  }
}
if (observer) {
  assert.ok(observation, 'Windows observer did not return a result');
  const own = values => values.filter(pid => pids.has(pid));
  report.windows = { samples: observation.samples, observedWindowOwners: own(observation.windows),
    visibleWindowOwners: own(observation.shown), foregroundOwners: own(observation.foreground) };
}
if (failure) report.failure = failure.message;
await writeFile(join(output, 'results.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report));
if (observer) {
  assert.deepEqual(report.windows.visibleWindowOwners, []);
  assert.deepEqual(report.windows.foregroundOwners, []);
  if (!failure) assert.ok(report.windows.observedWindowOwners.length >= 2, 'The OS must observe actual hidden windows in both launches');
}
if (failure) throw failure;
