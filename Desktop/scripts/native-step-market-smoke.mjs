import assert from 'node:assert/strict';
import { cp, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { durationInput, nextInput, rollbackDurationInput, upgradeDurationInput } from './fixtures/native-step-provider.mjs';

export async function verifyNativeStepMarket({ id, file, prepared, confirmPackage, root, desktop, fixture, getPage, getApp, launch, close, openSession,
  send, settled, duration, starts, alive, startWindowsJobChild, assertRejectedReopen, checked, report, timeout }) {
  const missing = join(root, 'missing dependencies');
  const binary = join(root, 'unsupported addon');
  const upgrade = join(root, 'upgraded package');
  const lifecycle = join(root, 'unsupported lifecycle script');
  await cp(prepared, missing, { recursive: true, filter: path => !/[/\\]node_modules(?:[/\\]|$)/u.test(path) });
  await cp(prepared, binary, { recursive: true });
  await cp(prepared, upgrade, { recursive: true });
  await cp(prepared, lifecycle, { recursive: true });
  const lifecycleManifest = JSON.parse(await readFile(join(lifecycle, 'package.json'), 'utf8'));
  lifecycleManifest.scripts = { install: 'echo fixture-install-script-must-never-run' };
  await writeFile(join(lifecycle, 'package.json'), JSON.stringify(lifecycleManifest));
  await writeFile(join(binary, 'fixture.node'), 'synthetic bytes');
  const manifest = JSON.parse(await readFile(join(upgrade, 'package.json'), 'utf8'));
  manifest.version = '9.9.9';
  await writeFile(join(upgrade, 'package.json'), JSON.stringify(manifest));
  const lock = JSON.parse(await readFile(join(upgrade, 'package-lock.json'), 'utf8'));
  lock.version = lock.packages[''].version = manifest.version;
  await writeFile(join(upgrade, 'package-lock.json'), JSON.stringify(lock));

  let packageName = manifest.name;
  const page = () => getPage();
  const panel = () => page().getByRole('region', { name: 'Local native Step extensions' });
  const card = () => panel().getByRole('article', { name: packageName });
  const button = name => card().getByRole('button', { name, exact: true });
  const alert = () => panel().getByRole('alert');
  const ready = () => panel().locator('select').first().waitFor({ timeout });
  const market = async () => {
    await page().getByRole('button', { name: 'Plugin marketplace', exact: true }).click({ timeout });
    await page().getByRole('tab', { name: 'Native Step extensions', exact: true }).click({ timeout });
    await panel().waitFor({ timeout });
  };
  const back = () => page().getByRole('button', { name: 'Back to conversation', exact: true }).click({ timeout });
  const dialog = async ({ directory, response = 0 }) => {
    // Only the platform picker/confirmation is stubbed. Renderer, preload, IPC,
    // consent handling, disk admission and worker launch all run in Electron.
    await getApp().evaluate(({ app, dialog }, input) => {
      const log = [];
      Reflect.set(app, Symbol.for('native-step-market-smoke-dialogs'), log);
      dialog.showOpenDialog = async () => ({ canceled: input.directory === undefined, filePaths: input.directory ? [input.directory] : [] });
      dialog.showMessageBox = async (_window, options) => {
        log.push({ message: options.message, detail: options.detail, defaultId: options.defaultId, cancelId: options.cancelId });
        return { response: input.response };
      };
    }, { directory, response });
  };
  const recordedDialogs = () => getApp().evaluate(({ app }) => Reflect.get(app, Symbol.for('native-step-market-smoke-dialogs')));
  const install = async directory => {
    await dialog({ directory });
    await panel().getByRole('button', { name: 'Install or upgrade from folder' }).click({ timeout });
    await page().waitForFunction(() => document.querySelector('.pc-native-step')?.getAttribute('aria-busy') === 'false', null, { timeout });
  };
  const manifestPath = join(desktop, 'native-step-market', 'packages.json');
  const record = async () => JSON.parse(await readFile(manifestPath, 'utf8')).packages[0];
  const disabled = () => card().getByText('Disabled', { exact: true }).waitFor({ timeout });
  const enable = async response => {
    await ready();
    await card().getByLabel('Saved local conversation').selectOption(id, { timeout });
    await dialog({ response });
    await button('Review and enable').click({ timeout });
    await page().waitForFunction(() => document.querySelector('.pc-native-step')?.getAttribute('aria-busy') === 'false', null, { timeout });
    const dialogs = await recordedDialogs();
    assert.equal(dialogs.length, 1);
    const current = await record();
    const version = current.revisions.find(revision => revision.sha256 === current.current).version;
    assert.ok(dialogs[0].detail.includes(`${packageName}@${version}`));
    assert.ok(dialogs[0].detail.includes(`SHA-256 ${current.current}`));
    assert.ok(dialogs[0].detail.includes(id), 'Consent must name the exact saved conversation');
    assert.equal(current.binding?.id, response === 1 ? id : undefined);
    assert.match(dialogs[0].detail, /not a security sandbox/u);
    assert.equal(dialogs[0].defaultId, 0);
    assert.equal(dialogs[0].cancelId, 0);
    assert.equal((await record()).enabled, response === 1);
  };

  await launch();
  await market();
  await install(undefined);
  await panel().getByText('No local native extensions installed.').waitFor({ timeout });
  await install(missing);
  await alert().filter({ hasText: /lock|node_modules/u }).waitFor({ timeout });
  await install(binary);
  await alert().filter({ hasText: /JavaScript-only/u }).waitFor({ timeout });
  await install(lifecycle);
  await alert().filter({ hasText: /lifecycle scripts/u }).waitFor({ timeout });
  await install(prepared);
  await disabled();
  assert.equal((await record()).current, report.package);
  const snapshot = process.env.DFSC_NATIVE_STEP_MARKET_SCREENSHOT;
  if (snapshot) await page().screenshot({ path: snapshot });
  await enable(0);
  assert.equal((await starts()).some(start => start.native), false);
  checked('market-picker-cancel', 'market-missing-dependencies', 'market-addon-refused', 'market-lifecycle-refused', 'market-install-disabled', 'market-trust-cancel');

  const pkgId = (await record()).id;
  await fixture.setup(join(desktop, 'native-step-market', 'runtime', pkgId));
  await enable(1);
  await close();
  await launch();
  await market();
  await card().getByText('Enabled', { exact: true }).waitFor({ timeout });
  await button('Open assigned conversation').click({ timeout });
  await page().getByRole('textbox', { name: 'Message', exact: true }).waitFor({ timeout });
  await duration(durationInput);
  const nativeMcp = await page().evaluate(async () => {
    const state = await window.desktop.snapshot();
    return (await window.desktop.summary(state.runtimeId)).mcp;
  });
  assert.ok(!nativeMcp.some(server => server.name === 'fixture'), 'Ordinary MCP configuration must stay out of the native CLI');
  checked('market-isolated-runtime-configuration');
  const [native] = (await starts()).filter(start => start.native);
  assert.ok(native?.cliPid && alive(native.cliPid));
  await market();
  await button('Disable').click({ timeout });
  await alert().filter({ hasText: 'Close the runtime' }).waitFor({ timeout });
  await dialog({ response: 1 });
  await button('Uninstall').click({ timeout });
  await alert().filter({ hasText: 'Close the runtime' }).waitFor({ timeout });
  assert.equal((await record()).enabled, true);
  await back();
  await page().getByRole('button', { name: 'New chat', exact: true }).click({ timeout });
  const ordinary = 'DFSC fixture market ordinary isolation';
  await send(ordinary);
  const other = await settled(ordinary);
  assert.notEqual(other.state?.sessionId, id);
  assert.equal(other.nativeStepExtension, undefined);
  assert.equal(fixture.observations.get(ordinary)?.available.includes('parse_duration'), false);
  await market();
  await button('Close idle runtime').click({ timeout });
  await button('Close idle runtime').waitFor({ state: 'hidden', timeout });
  assert.equal(alive(native.cliPid), false);
  await button('Disable').click({ timeout });
  await disabled();
  await close();
  checked('market-approval-persisted', 'market-native-1500ms', 'market-owning-runtime-blocks-change',
    'market-ordinary-session-isolated', 'market-idle-cli-exit', 'market-disable');

  await launch();
  const reopened = await openSession(id);
  assert.equal(reopened.nativeStepExtension, undefined);
  await close();
  await launch();
  await market();
  await disabled();
  await install(upgrade);
  await card().getByText('v9.9.9', { exact: true }).waitFor({ timeout });
  assert.equal((await record()).enabled, false);
  await enable(1);
  await back();
  assert.equal((await openSession(id)).nativeStepExtension?.version, '9.9.9');
  await duration(upgradeDurationInput);
  await close();
  checked('market-upgrade-reauthorized-1500ms');

  await launch();
  await market();
  await card().getByLabel('Revision history').selectOption(report.package, { timeout });
  await button('Select this revision (disabled)').click({ timeout });
  await card().getByText('v9.9.9', { exact: true }).waitFor({ state: 'hidden', timeout });
  assert.equal((await record()).current, report.package);
  assert.equal((await record()).enabled, false);
  await enable(1);
  await back();
  assert.equal((await openSession(id)).nativeStepExtension?.version, JSON.parse(await readFile(join(prepared, 'package.json'), 'utf8')).version);
  await duration(rollbackDurationInput);
  await close();
  checked('market-disabled-restart', 'market-upgrade-disabled', 'market-rollback-disabled', 'market-rollback-1500ms');

  const stored = join(desktop, 'native-step-market', pkgId);
  await writeFile(join(stored, report.package, 'node_modules', 'ms', 'index.js'), '\n// tampered fixture\n', { flag: 'a' });
  await launch();
  await assertRejectedReopen(id, /SHA-256/i, []);
  const original = await readFile(join(prepared, 'index.ts'));
  const history = await readFile(file);
  const settingsPath = join(desktop, 'native-step-market', 'runtime', pkgId, 'models.json');
  const settings = await readFile(settingsPath);
  await market();
  await dialog({ response: 1 });
  await button('Uninstall').click({ timeout });
  await panel().getByText('No local native extensions installed.').waitFor({ timeout });
  assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')).packages, []);
  assert.ok(!(await readdir(join(desktop, 'native-step-market'))).includes(pkgId));
  assert.deepEqual(await readFile(join(prepared, 'index.ts')), original);
  assert.deepEqual(await readFile(file), history);
  assert.deepEqual(await readFile(settingsPath), settings);
  checked('market-tamper-no-fallback', 'market-uninstall-owned-snapshot-only');

  packageName = 'dfsc-native-step-package-fixture';
  await install(confirmPackage);
  await disabled();
  await fixture.setup(join(desktop, 'native-step-market', 'runtime', (await record()).id));
  await enable(1);
  await back();
  assert.equal((await openSession(id)).nativeStepExtension?.name, packageName);
  await page().evaluate(() => {
    const results = [];
    Reflect.set(window, '__nativeStepMarketConfirmation', results);
    window.desktop.onEvent(event => {
      if (typeof event.message === 'string' && /^NATIVE_STEP_CONFIRM_/u.test(event.message)) results.push(event.message);
    });
  });
  for (const decision of ['Confirm', 'Cancel']) {
    await send('/native-step-fixture-confirm');
    const prompt = page().getByRole('dialog', { name: 'Native fixture confirmation' });
    await prompt.getByRole('button', { name: decision, exact: true }).click({ timeout });
    await prompt.waitFor({ state: 'hidden', timeout });
  }
  await page().waitForFunction(() => Reflect.get(window, '__nativeStepMarketConfirmation').length === 2, null, { timeout });
  assert.deepEqual(await page().evaluate(() => Reflect.get(window, '__nativeStepMarketConfirmation')),
    ['NATIVE_STEP_CONFIRM_ACCEPTED', 'NATIVE_STEP_CONFIRM_DECLINED']);
  await send(nextInput);
  await settled(nextInput);
  if (process.platform === 'win32') await startWindowsJobChild();
  await close();
  checked('market-RPC-confirm', 'market-RPC-cancel', 'market-next-prompt');
  if (process.platform === 'win32') checked('market-windows-job-and-child-retired');
}
