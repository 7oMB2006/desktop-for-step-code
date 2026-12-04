// Explicit local-only network acceptance. No login, model prompt, tool call or publishing.
import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';
import { join, resolve } from 'node:path';
import { closeDesktopFixture } from './close-desktop-fixture.mjs';

if (!['win32', 'darwin'].includes(process.platform)) throw new Error('StepPage acceptance requires Windows or macOS');
const output = resolve('test-results');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(output, 'steppage-prepare-profile-'));
const root = join(profile, 'step-runtime');
const home = join(profile, 'outer-home');
await mkdir(root); await mkdir(home);
await mkdir(join(home, 'Documents'));
await mkdir(join(home, 'Desktop'));
await mkdir(join(home, 'Downloads'));
await writeFile(join(root, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\n[telemetry]\nenabled = false\n');
await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
  api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'fixture-only',
  models: [{ id: 'fixture', name: 'Acceptance only', contextWindow: 32768, maxTokens: 1024 }],
} } }));
// macOS safeStorage uses the operating system login Keychain. Replacing the
// outer process HOME makes the packaged app ask Security.framework to create a
// new login keychain, blocking startup on an authorization UI before any window.
// Desktop still isolates runtime and StepPage HOME under this test's userData;
// keep the native login environment so the normal safeStorage path can start.
const env = { ...process.env, ...(process.platform === 'darwin' ? {} : { HOME: home }),
  USERPROFILE: home, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE; delete env.DESKTOP_STEPPAGE_BUNDLE;
const executablePath = process.env.DESKTOP_VERIFY_EXE;
let app;
const launch = async () => {
  app = await electron.launch({
    ...(executablePath ? { executablePath: resolve(executablePath) } : {}),
    args: [...(executablePath ? [] : [resolve(process.env.DESKTOP_VERIFY_MAIN ?? '.')]), '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding'], env, timeout: 60000,
    ...(process.env.DESKTOP_VERIFY_CWD ? { cwd: process.env.DESKTOP_VERIFY_CWD } : {}),
  });
  const page = await app.firstWindow();
  await page.locator('.app').waitFor();
  return page;
};
try {
  let page = await launch();
  const openCategory = async name => {
    if (!await page.locator('.settings-dialog').isVisible()) {
      if (await page.locator('.sidebar').evaluate(element => element.inert)) {
        await page.locator('.window-sidebar-toggle').click();
        await page.waitForFunction(() => !document.querySelector('.sidebar')?.inert);
      }
      await page.locator('.sidebar-settings').click();
    }
    await page.getByRole('navigation', { name: /设置分类|Settings categories/ }).getByRole('button', { name, exact: true }).click();
  };
  const openStepPage = async () => {
    if (await page.locator('.steppage-settings').isVisible()) return;
    const card = page.locator('.pc-plugin-row').filter({ hasText: /steppage/i });
    await page.locator('.steppage-settings:visible').or(card.locator('.pc-card-settings'))
      .or(page.locator('.cap-preparation > summary')).first().waitFor();
    if (await page.locator('.steppage-settings').isVisible()) return;
    if (await card.count()) await card.locator('.pc-card-settings').click();
    else await page.locator('.cap-preparation > summary').click();
  };
  const waitForStepPage = async runtimeId => {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const servers = await page.evaluate(async id =>
        (await window.desktop.summary(id)).mcp.filter(server => server.name.includes('steppage')), runtimeId);
      if (servers.length && servers.every(server => server.status !== 'connecting')) return servers;
      await delay(250);
    }
    assert.fail('StepPage did not settle in the new runtime');
  };
  await page.evaluate(() => window.desktop.snapshot());
  await page.evaluate(() => window.desktop.settings());
  assert.equal((await page.evaluate(() => window.desktop.stepPageState())).status, 'missing');
  const cronHost = await page.evaluate(async () => {
    const draft = await window.desktop.snapshot();
    const host = await window.desktop.createDraftSession(draft.draftId);
    const tomorrow = new Date(Date.now() + 86400000);
    await window.desktop.cronCreate({ runtimeId: host.runtimeId, cron: `0 9 ${tomorrow.getDate()} ${tomorrow.getMonth() + 1} *`,
      prompt: 'Isolated StepPage/Cron coexistence check; never fire during acceptance', recurring: false, durable: false });
    const { tasks } = await window.desktop.cronList();
    return { runtimeId: host.runtimeId, sessionId: host.state.sessionId, tasks: tasks.filter(job => job.runtimeId === host.runtimeId) };
  });
  assert.equal(cronHost.tasks.length, 1);
  // This direct fixture RPC does not run App's normal installSnapshot handoff.
  await page.reload();
  await page.locator('.app').waitFor();
  // Exercise the actual settings entry rather than installing through a fixture hook.
  await page.locator('.sidebar-settings').click();
  await page.getByRole('button', { name: /^(插件|Plugins)$/ }).click();
  const stepPageStatus = page.locator('.runtime-startup-status');
  if (process.platform === 'win32') {
    await stepPageStatus.locator('summary').click();
    const configure = stepPageStatus.getByRole('button', { name: /配置 StepPage|Configure StepPage/ });
    await configure.waitFor();
    await page.screenshot({ path: join(output, 'steppage-startup-status.png'), animations: 'disabled' });
    await configure.click();
    await page.locator('.steppage-settings:visible').waitFor();
    await page.getByRole('button', { name: /全部插件|All plugins/ }).click();
  }
  await page.getByRole('tab', { name: /^(发现|Discover)/ }).click();
  const marketCard = page.locator('.pc-plugin-row').filter({ hasText: /steppage/i });
  await marketCard.getByText(/已预置|Preinstalled/, { exact: true }).waitFor();
  assert.equal(await marketCard.getByRole('button', { name: /^(安装|Install)$/ }).count(), 0);
  await marketCard.locator('.pc-card-open').click();
  const detail = page.locator('.pc-detail');
  const configure = detail.getByRole('button', { name: /配置 StepPage|Configure StepPage/ });
  await configure.waitFor();
  assert.doesNotMatch(await detail.innerText(), /存在重复的包名|installation source conflicts/);
  await page.screenshot({ path: join(output, 'steppage-discover-detail.png'), animations: 'disabled' });
  await configure.click();
  await detail.getByRole('status').filter({ hasText: /已预置，尚未准备|Preinstalled, not set up/ }).waitFor();
  assert.match(await detail.locator('.steppage-settings').innerText(), /运行文件需从阶跃官方源下载并校验|downloads and verifies the files from Step/);
  assert.doesNotMatch(await detail.innerText(), /存在重复的包名|installation source conflicts/);
  assert.equal((await page.evaluate(() => window.desktop.stepPageState())).status, 'missing', 'Visiting the setup page does not start a download');
  await page.screenshot({ path: join(output, 'steppage-preinstalled-setup.png') });
  const setup = page.getByRole('button', { name: /安装并准备|Install and prepare/ });
  await setup.click();
  await page.getByRole('status').filter({ hasText: /文件就绪|Files ready/ }).waitFor({ timeout: 60000 });
  assert.equal((await page.evaluate(() => window.desktop.stepPageState())).installed, true);
  const config = await page.evaluate(() => window.desktop.settings());
  const server = config.mcp.steppage__steppage;
  assert.ok(server);
  assert.equal(server.args[0], join(root, 'steppage/bin/steppage-mcp.mjs'));
  assert.deepEqual(server.configuredSecrets.sort(), ['HOME', 'USERPROFILE']);
  assert.ok(!config.mcp.steppage);
  const afterPreparation = await page.evaluate(async () => ({
    snapshot: await window.desktop.snapshot(), cron: await window.desktop.cronList(),
  }));
  assert.equal(afterPreparation.snapshot.runtimeId, cronHost.runtimeId, 'Preparation must not replace the Cron host');
  assert.equal(afterPreparation.snapshot.state.sessionId, cronHost.sessionId);
  assert.deepEqual(afterPreparation.cron.tasks.filter(job => job.runtimeId === cronHost.runtimeId), cronHost.tasks);
  // Preparation is allowed, but this very same scheduled host must remain protected from restart.
  await page.locator('.steppage-settings').getByRole('button', { name: /重启当前会话|Restart current session/ }).click();
  const protection = page.getByRole('alert').filter({ hasText: /未执行重启|was not restarted/ });
  await protection.waitFor();
  await page.waitForTimeout(1800); // Cross a readiness poll; operation feedback must not disappear.
  assert.equal(await protection.isVisible(), true);
  await page.screenshot({ path: join(output, 'steppage-cron-restart-protected.png') });
  assert.deepEqual((await page.evaluate(() => window.desktop.cronList())).tasks.filter(job => job.runtimeId === cronHost.runtimeId), cronHost.tasks);
  await openCategory('MCP');
  await openCategory('插件');
  await openStepPage();
  await page.getByRole('status').filter({ hasText: /文件就绪|Files ready/ }).waitFor();
  await page.screenshot({ path: join(output, 'steppage-preparation-ready.png') });
  await page.evaluate(() => window.desktop.preferences({ theme: 'light', language: 'en' }));
  await page.reload();
  await page.locator('.app').waitFor();
  await page.locator('.sidebar-settings').click();
  await page.getByRole('button', { name: /^Plugins$/ }).click();
  await openStepPage();
  await page.getByRole('status').filter({ hasText: 'Files ready' }).waitFor();
  await page.screenshot({ path: join(output, 'steppage-preparation-light-en.png') });
  const mainWindow = await app.browserWindow(page);
  await mainWindow.evaluate(window => window.setSize(760, 720));
  await page.waitForFunction(() => window.innerWidth <= 760);
  await page.screenshot({ path: join(output, 'steppage-preparation-narrow.png') });
  assert.equal(await page.locator('.steppage-settings').evaluate(el => el.scrollWidth > el.clientWidth), false);
  await mainWindow.evaluate(window => window.setSize(1320, 880));
  await page.waitForFunction(() => window.innerWidth >= 1300);
  // A new worker sees the plugin without destroying the original Cron host.
  const connected = await waitForStepPage(await page.evaluate(async () => (await window.desktop.newIndependentSession()).runtimeId));
  assert.equal(connected.length, 1);
  assert.equal(connected[0].status, 'connected');
  assert.equal(connected[0].toolCount, 13);
  assert.deepEqual((await page.evaluate(() => window.desktop.cronList())).tasks.filter(job => job.runtimeId === cronHost.runtimeId), cronHost.tasks);
  await page.evaluate(({ runtimeId, jobId, revision }) => window.desktop.cronDelete(runtimeId, jobId, revision),
    { runtimeId: cronHost.runtimeId, jobId: cronHost.tasks[0].id, revision: cronHost.tasks[0].revision });
  await page.evaluate(async () => {
    const s = await window.desktop.settings();
    await window.desktop.saveMcp('steppage__steppage', { ...s.mcp.steppage__steppage, enabled: false });
    await window.desktop.prepareStepPage();
  });
  assert.equal((await page.evaluate(() => window.desktop.settings())).mcp.steppage__steppage.enabled, false);
  const disabled = await waitForStepPage(await page.evaluate(async () => (await window.desktop.restart()).runtimeId));
  assert.deepEqual(disabled, [{ name: 'steppage__steppage', status: 'disabled', toolCount: 0 }]);
  await closeDesktopFixture(app); app = undefined;
  page = await launch();
  assert.equal((await page.evaluate(() => window.desktop.stepPageState())).status, 'ready');
  assert.equal((await page.evaluate(() => window.desktop.settings())).mcp.steppage__steppage.enabled, false);
  const raw = await readFile(join(root, 'config.toml'), 'utf8');
  assert.ok(raw.includes(join(root, 'steppage/home').replaceAll('\\', '\\\\')));
  // An enabled declaration must not execute bytes that fail verification on next launch.
  await page.evaluate(async () => {
    const s = await window.desktop.settings();
    await window.desktop.saveMcp('steppage__steppage', { ...s.mcp.steppage__steppage, enabled: true });
  });
  await closeDesktopFixture(app); app = undefined;
  const marker = join(profile, 'unverified-bundle-executed');
  await writeFile(join(root, 'steppage/bin/steppage-mcp.mjs'),
    `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'must-not-run');\n`);
  page = await launch();
  assert.equal((await page.evaluate(() => window.desktop.stepPageState())).installed, false);
  assert.equal((await page.evaluate(() => window.desktop.settings())).mcp.steppage__steppage.enabled, false);
  const quarantined = await waitForStepPage(await page.evaluate(async () => (await window.desktop.newIndependentSession()).runtimeId));
  assert.deepEqual(quarantined, [{ name: 'steppage__steppage', status: 'disabled', toolCount: 0 }]);
  assert.equal(await stat(marker).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; }), false);
  assert.equal((await page.evaluate(() => window.desktop.prepareStepPage())).status, 'ready');
  assert.equal((await page.evaluate(() => window.desktop.settings())).mcp.steppage__steppage.enabled, false,
    'Repair must not silently undo the protective disable');
  const report = { checkedAt: new Date().toISOString(), explicitSettingsInstall: true, discoverSetup: true,
    startupRecoveryLink: process.platform === 'win32', connected, disabled,
    idleCronPreparation: true, cronHostAndJobPreserved: true, cronRestartStillProtected: true, feedbackSurvivesPoll: true,
    rejectedBundleDisabledOnLaunch: true, unverifiedBundleNeverExecuted: true, repairKeptDisable: true,
    relaunchKeptDisable: true, desktopOwnedHome: true,
    scope: 'Official download, pinned integrity and startup checks, UI entry, real MCP handshake and disable/relaunch only; no login, publishing, model prompt or installer acceptance' };
  await writeFile(join(output, 'steppage-preparation-check.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  if (app) {
    const page = await app.firstWindow();
    await page.screenshot({ path: join(output, 'steppage-preparation-failure.png') });
    console.error((await page.locator('body').innerText()).slice(0, 4000));
  }
  throw error;
} finally {
  if (app) {
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
    await closeDesktopFixture(app);
  }
  // This script owns the exact mkdtemp profile and all its children.
  assert.ok(profile.startsWith(join(output, 'steppage-prepare-profile-')));
  await removeTestProfile(profile);
}
