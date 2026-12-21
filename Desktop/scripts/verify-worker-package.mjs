import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { extractFile, listPackage, statFile } from '@electron/asar';
import { _electron as electron } from 'playwright';
import { launchDesktopAcceptance, prepareDesktopAcceptance } from './desktop-acceptance.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { mkdtemp, retainTestProfile } from './test-profile.mjs';

const candidate = process.env.CI_WINDOWS_GROUP === 'sessions' ? process.env.CI_COLD_SUBMISSION_EXE : undefined;
const target = process.env.CI_WINDOWS_GROUP ? candidate && dirname(candidate) : process.env.DFSC_VERIFY_WORKER_PACKAGE;
assert.ok(process.platform === 'win32' && target && isAbsolute(target));
const dir = await realpath(target);
const executablePath = join(dir, 'Desktop for Step Code.exe');
if (candidate) assert.equal(await realpath(candidate), await realpath(executablePath));
const resources = join(dir, 'resources');
const archive = join(resources, 'app.asar');
const hash = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const asar = await hash(archive);
const renderer = join('dist', 'renderer');
const expected = (await readdir(renderer, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort();
const packaged = listPackage(archive).map(name => name.slice(1))
  .filter(name => name.startsWith(`${renderer}\\`) && !statFile(archive, name).files).sort();
assert.ok(expected.includes(join(renderer, 'index.html')));
assert.deepEqual(packaged, expected, 'packaged renderer file set must match this checkout');
for (const name of [join('dist', 'main.cjs'), join('dist', 'preload.cjs'), ...expected])
  assert.ok(extractFile(archive, name).equals(await readFile(name)), `rebuild package from this checkout: ${name}`);
for (const name of ['dfsc.cjs', 'windows-worker-key.exe']) {
  assert.equal(await hash(join(resources, 'workers', name)), await hash(join('dist', name)), name);
}
const output = resolve(process.env.DESKTOP_VERIFY_OUTPUT || 'test-results/workers-packaged-desktop');
await mkdir(output, { recursive: true });
const root = await mkdtemp(join(output, 'fixture-'));
const profile = join(root, 'profile'), project = join(root, 'empty-project');
await mkdir(profile);
await mkdir(project);
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  language: 'zh', workspace: project, workspaces: [project], autoCheckUpdates: false,
}));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(?:path|pathext|systemroot|systemdrive|windir|comspec|tmp|temp|appdata|localappdata|userprofile|programdata|programfiles|programfiles\(x86\))$/iu.test(key)));
Object.assign(env, { DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
  DESKTOP_TEST_OFFLINE_STEP_CATALOG: '1', DESKTOP_TEST_WORKER_PORT: '1' });
const checks = [];
let passed = false;
try {
  const rejected = await prepareDesktopAcceptance({ executablePath, cwd: dir, args: [],
    env: { ...env, DFSC_WORKER_BACKGROUND: randomBytes(16).toString('hex') } },
  { controller: { DESKTOP_ACCEPTANCE_MODE: 'background' } });
  const background = spawn(executablePath, rejected.options.args, {
    cwd: dir, env: rejected.options.env, windowsHide: true, stdio: 'ignore', timeout: 20000,
  });
  assert.deepEqual(await once(background, 'close'), [0, null]);
  const files = await readdir(profile);
  assert.ok(!files.includes('step-runtime') && !files.includes('workers-v1'));
  checks.push('unpaired background request exited without initializing Step or a worker ledger');
  for (const restart of [false, true]) {
    const app = await launchDesktopAcceptance(electron, { executablePath, cwd: dir, env, timeout: 60000,
      args: ['--disable-background-networking', '--proxy-server=http://127.0.0.1:9',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] },
    { controller: { DESKTOP_ACCEPTANCE_MODE: 'background' } });
    const child = app.process();
    try {
      const page = await app.firstWindow();
      await page.waitForFunction(() => document.querySelector('.new-chat')?.disabled === false, undefined, { timeout: 60000 });
      const state = await page.evaluate(() => window.desktop.workerState());
      assert.equal(state.available, true);
      assert.equal(state.enabled, restart);
      assert.equal(state.binding, undefined);
      assert.equal(state.channel, undefined);
      assert.deepEqual(state.clients, []);
      assert.equal(await realpath(state.command), await realpath(join(resources, 'runtime/node/node.exe')));
      assert.equal(await realpath(state.entry), await realpath(join(resources, 'workers/dfsc.cjs')));
      await page.getByRole('button', { name: '天工·百工', exact: true }).click();
      const panel = page.locator('.worker-panel');
      assert.equal(state.firstUse, !restart);
      if (!restart) await panel.getByRole('button', { name: '开启百工', exact: true }).click();
      await panel.getByText('未登录', { exact: true }).waitFor();
      assert.equal(await panel.getByRole('switch', { name: '允许本机派工' }).isChecked(), true);
      const preset = panel.getByRole('button', { name: 'Codex', exact: true });
      await preset.waitFor();
      assert.equal(await preset.isDisabled(), true);
      await assert.rejects(page.evaluate(() => window.desktop.workerAction({ type: 'pair', binding: '0'.repeat(64),
        name: 'fixture', preset: 'custom', model: 'step-5', projects: [], scratch: true, background: false })), /worker:unavailable/);
      if (restart) assert.equal((await page.evaluate(() => window.desktop.workerAction({ type: 'disable' }))).enabled, false);
      const hidden = await app.evaluate(({ app, BrowserWindow }) => app.isPackaged && BrowserWindow.getAllWindows()
        .every(win => !win.isVisible() && !win.isFocused()));
      assert.ok(hidden);
    } finally {
      try {
        await closeDesktopFixtureAndWait(app, 45000);
        assert.equal(child.exitCode, 0);
      } catch (error) { retainTestProfile(root); throw error; }
    }
    checks.push(restart ? 'isolated restart, pairing refused, disabled and closed' :
      'packaged paths, default off, enabled without credentials, test account refused, closed');
  }
  assert.equal(await hash(archive), asar);
  passed = true;
} finally {
  await writeFile(join(output, 'verification.json'), JSON.stringify({ passed, asar, checks,
    matchedRendererFiles: expected.length, matchedPreload: true,
    realAccount: false, model: false, installed: false }, null, 2) + '\n');
}
console.log('Packaged Windows desktop passed:', checks);
