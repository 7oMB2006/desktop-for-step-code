import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';

const app = await realpath(process.env.DESKTOP_VERIFY_MAIN);
const source = await realpath(process.env.DESKTOP_STEPAUDIO_PACKAGE);
const output = resolve(process.env.DESKTOP_VERIFY_OUTPUT ?? 'output/playwright/stepaudio-webui');
const verifyVoiceOnboarding = process.argv.includes('--verify-voice-onboarding');
const verifyLegacyColdStart = process.argv.includes('--verify-legacy-cold-start');
const profile = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-stepaudio-managed-')));
const runtime = join(profile, 'step-runtime');
const market = join(profile, 'market');
const id = 'dfsc-stepaudio', marketName = 'stepaudio-managed-fixture';
const key = 'fixture-stepaudio-webui';
const writeJson = (file, value) => writeFile(file, JSON.stringify(value));
const listen = async server => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};
const close = server => new Promise(resolve => server.close(resolve));
const wav = Buffer.alloc(44 + 16000);
wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16000, 40);
const mock = createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${key}`) { res.writeHead(401).end(); return; }
  if (req.url === '/v1/audio/speech' && req.method === 'POST') {
    for await (const _ of req) { /* Drain the fixture request. */ }
    res.writeHead(200, { 'content-type': 'audio/wav' }).end(wav);
  } else if (req.url.startsWith('/v1/audio/system_voices')) {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      voices: ['cixingnansheng'], 'voices-details': { cixingnansheng: { 'voice-name': 'Fixture voice' } },
    }));
  } else res.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[]}');
});
const occupant = createServer((_req, res) => res.end('unrelated listener'));
const until = async (label, inspect) => {
  for (let i = 0; i < 200; i++) {
    const result = await inspect();
    if (result) return result;
    await delay(100);
  }
  throw new Error(`Timed out: ${label}`);
};
let desktop;
try {
  await mkdir(output, { recursive: true });
  const port = await listen(occupant), mockPort = await listen(mock);
  const reservation = createServer();
  const webuiPort = await listen(reservation);
  await close(reservation);
  const origin = `http://127.0.0.1:${webuiPort}`;
  await mkdir(join(runtime, 'plugins'), { recursive: true });
  await mkdir(join(market, '.step-plugin'), { recursive: true });
  await cp(source, join(market, id), { recursive: true });
  const manifest = JSON.parse(await readFile(join(source, 'step.plugin.json'), 'utf8'));
  await writeJson(join(market, '.step-plugin', 'marketplace.json'), {
    name: marketName, plugins: [{ name: id, source: `./${id}`, description: 'Managed WebUI acceptance' }],
  });
  await writeFile(join(runtime, 'plugins', '.stepcode-preinstalled'), '["steppage"]');
  await writeFile(join(runtime, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\n[telemetry]\nenabled = false\n');
  await writeJson(join(runtime, 'models.json'), { providers: { fixture: {
    api: 'openai-completions', baseUrl: `http://127.0.0.1:${mockPort}/v1`, apiKey: 'fixture-only',
    models: [{ id: 'fixture', name: 'Offline fixture', contextWindow: 32768, maxTokens: 1024 }],
  } } });
  await writeJson(join(profile, 'preferences.json'), { language: 'en', theme: 'light', workspaces: [], autoCheckUpdates: false });
  const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
  for (const name of ['ELECTRON_RUN_AS_NODE', 'DESKTOP_DEV_URL', 'STEP_API_KEY', 'STEPFUN_API_KEY', 'DFSC_STEP_PLAN_API_KEY']) delete env[name];
  desktop = await launchDesktopAcceptance(electron, { args: [app], cwd: app, env, timeout: 60000 });
  const main = await desktop.firstWindow();
  main.setDefaultTimeout(20000);
  const errors = [];
  main.on('pageerror', error => errors.push(error.message));
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')).then(realpath), profile);
  const window = await desktop.browserWindow(main);
  await window.evaluate(win => {
    if (win.isFocusable()) throw new Error('Unexpected focusable acceptance window');
    if (process.platform === 'win32') win.setSkipTaskbar(true);
    if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') win.showInactive();
  });
  const pluginCenter = main.getByRole('button', { name: 'Plugin marketplace', exact: true });
  await pluginCenter.click();
  await main.getByRole('tab', { name: 'Marketplaces', exact: true }).click();
  await main.getByRole('button', { name: 'Add marketplace', exact: true }).click();
  await main.getByRole('textbox', { name: 'Marketplace source', exact: true }).fill(market);
  await main.locator('.pc-source-form').getByRole('button', { name: 'Add', exact: true }).click();
  await main.locator('.pc-source-form').waitFor({ state: 'detached' });
  await main.getByRole('tab', { name: 'Discover', exact: true }).click();
  await main.getByRole('searchbox', { name: 'Search plugins', exact: true }).fill(id);
  await main.locator('.pc-plugin-row').filter({ hasText: manifest.name }).getByRole('button', { name: 'Install', exact: true }).click();
  const confirmation = main.getByRole('dialog', { name: `Install ${manifest.name}?`, exact: true });
  await confirmation.getByRole('button', { name: 'Install plugin', exact: true }).click();
  const open = main.getByRole('button', { name: 'Open workbench', exact: true });
  await open.waitFor();
  const currentPackage = () => main.evaluate(async id =>
    (await globalThis.desktop.capabilityCatalog()).plugins.find(plugin => plugin.id === id).package, id);
  const pkg = await currentPackage();
  assert.equal(pkg.provenance, 'recorded');
  console.log('Installed the independent market payload and found its frontend shortcut.');

  const controls = main.getByRole('region', { name: 'WebUI service' });
  const frontendTab = main.getByRole('tab', { name: 'Frontends', exact: true });
  const serviceSettings = main.locator('.pc-frontend-disclosure').filter({ hasText: 'Service settings' });
  const guide = main.locator('.pc-frontend-disclosure').filter({ hasText: 'Workbench guide' });
  const disclosureSummary = disclosure => disclosure.locator('summary');
  const disclosureState = disclosure => disclosure.evaluate(panel => ({
    open: panel.open, inert: panel.querySelector(':scope > div').inert,
  }));
  const showServiceSettings = async () => {
    await frontendTab.click();
    if (await disclosureSummary(serviceSettings).getAttribute('aria-expanded') === 'false')
      await disclosureSummary(serviceSettings).click();
  };
  const custom = controls.getByRole('button', { name: 'Custom', exact: true });
  const input = controls.getByRole('textbox', { name: 'Custom port' });
  const save = controls.getByRole('button', { name: 'Save port', exact: true });
  const browserList = () => main.evaluate(() => globalThis.desktop.browserList());
  const sidebarList = () => main.evaluate(() => globalThis.desktop.pluginSidebarList());
  const panel = main.locator('#plugin-sidebar-panel');
  const rail = main.getByRole('navigation', { name: 'Right tools', exact: true });
  const shortcut = rail.getByRole('button', { name: manifest.name, exact: true });
  await showServiceSettings();
  assert.deepEqual(await disclosureState(serviceSettings), { open: true, inert: false });
  assert.deepEqual(await disclosureState(guide), { open: false, inert: true });
  await main.emulateMedia({ reducedMotion: 'reduce' });
  await disclosureSummary(guide).press('Enter');
  assert.deepEqual(await disclosureState(guide), { open: true, inert: false });
  await disclosureSummary(guide).press('Enter');
  assert.deepEqual(await disclosureState(guide), { open: false, inert: true });
  await main.emulateMedia({ reducedMotion: null });
  assert.equal(await main.getByRole('tab', { name: 'WebUI', exact: true }).count(), 0);
  await main.getByRole('button', { name: 'Open in right panel', exact: true }).waitFor();
  const initial = await main.evaluate(ref => globalThis.desktop.pluginWebuiService({ ref, action: 'status' })
    .catch(error => String(error)), pkg.ref);
  assert.equal(typeof initial, 'object', String(initial));
  await controls.getByText(/^(Stopped|Selected port is occupied)$/u).waitFor();
  await custom.click();
  await input.fill(String(port));
  await save.click();
  await controls.getByText('Selected port is occupied', { exact: true }).waitFor();
  await open.click();
  await main.getByRole('alert').filter({ hasText: 'This port is in use.' }).waitFor();
  assert.equal(await fetch(`http://127.0.0.1:${port}/`).then(r => r.text()), 'unrelated listener');
  assert.equal((await sidebarList()).tabs.some(tab => tab.managed), false);
  await input.fill(String(webuiPort));
  await save.click();
  await controls.getByText('Stopped', { exact: true }).waitFor();
  await window.evaluate(win => win.setSize(700, 780));
  await input.focus();
  assert.ok(await input.evaluate(field => {
    const a = field.getBoundingClientRect(), b = field.closest('.pc-detail-scroll').getBoundingClientRect();
    return a.left - 4 >= b.left && a.right + 4 <= b.right;
  }));
  const capture = async name => {
    const png = await window.evaluate(async win => (await win.webContents.capturePage(undefined, { stayHidden: true })).toPNG().toString('base64'));
    assert.ok(png.length > 1000);
    await writeFile(join(output, name), Buffer.from(png, 'base64'));
  };
  await capture('ports-narrow.png');
  await window.evaluate(win => win.setSize(1440, 900));
  await open.click();
  await panel.waitFor();
  const guest = await until('native StepAudio page', () => desktop.windows().find(page => page.url().startsWith(`${origin}/`)));
  guest.setDefaultTimeout(15000);
  guest.on('pageerror', error => errors.push(error.message));
  await guest.waitForFunction(() => location.hash === '' && Boolean(sessionStorage.getItem('stepaudio-webui-token')));
  if (verifyLegacyColdStart) {
    assert.equal(manifest.version, '0.4.2');
    await guest.locator('#tab-settings').waitFor();
    const observed = await guest.evaluate(async () => {
      const response = await fetch('/api/status', {
        headers: { 'x-stepaudio-token': sessionStorage.getItem('stepaudio-webui-token') },
      });
      const status = await response.json();
      return { configured: status.configured, cards: document.querySelectorAll('.voice-card').length,
        settingsVisible: !document.querySelector('#tab-settings').hidden, hostBridge: typeof globalThis.dfscHost };
    });
    assert.deepEqual(observed, { configured: false, cards: 0, settingsVisible: true, hostBridge: 'undefined' });
    await writeJson(join(output, 'legacy-cold-start.json'), { version: manifest.version, app, ...observed });
    console.log('Verified original StepAudio 0.4.2: empty configuration opens settings, not voice cards.');
  }
  if (verifyVoiceOnboarding) {
    await guest.locator('.voice-card').first().waitFor();
    assert.ok(await guest.locator('.voice-card').count() > 20, 'Unconfigured installs can browse built-in voices');
    await guest.locator('#voice-scope').selectOption('cloned');
    await guest.locator('#voice-connection-message').filter({ hasText: /连接 API 后/u }).waitFor();
    assert.equal(await guest.locator('#voices-empty').isVisible(), false, 'Missing credentials are not an empty account');
    await guest.getByRole('button', { name: '查看连接设置', exact: true }).click();
    await guest.locator('#tab-settings').waitFor();
    assert.equal(await guest.locator('#setting-api-key').isEditable(), true);
  }
  const snapshot = await sidebarList();
  const tab = snapshot.tabs.find(tab => tab.id === snapshot.activeId);
  assert.deepEqual([tab.installationId, tab.managed, tab.title], [pkg.installationId, true, manifest.name]);
  assert.equal((await browserList()).tabs.some(tab => tab.url.startsWith(origin + '/')), false);
  assert.equal(await guest.evaluate(() => typeof globalThis.desktop), 'undefined');
  assert.equal(await guest.evaluate(() => typeof globalThis.dfscFrontend), 'undefined');
  assert.equal(await shortcut.count(), 0);
  await rail.getByRole('button', { name: 'Configure right rail', exact: true }).click();
  const config = main.getByRole('dialog', { name: 'Configure right rail', exact: true });
  await config.getByRole('checkbox', { name: `Pin ${manifest.name}`, exact: true }).press('Space');
  await main.keyboard.press('Escape');
  await shortcut.waitFor();
  await shortcut.click();
  await panel.waitFor({ state: 'hidden' });
  assert.equal(guest.isClosed(), false);
  await shortcut.click();
  await panel.waitFor();
  assert.equal((await sidebarList()).activeId, tab.id);
  assert.equal(await fetch(`${origin}/api/settings`).then(r => r.status), 401);
  const otherMarket = join(profile, 'other-market');
  await mkdir(join(otherMarket, '.step-plugin'), { recursive: true });
  await writeJson(join(otherMarket, '.step-plugin', 'marketplace.json'), { name: 'other-local-fixture', plugins: [] });
  await main.evaluate(source => globalThis.desktop.capabilityMutate({ action: 'marketplace-add', source }), otherMarket);
  const refreshed = await currentPackage();
  assert.notEqual(pkg.ref, refreshed.ref);
  assert.equal(pkg.installationId, refreshed.installationId);
  await assert.rejects(main.evaluate(ref => globalThis.desktop.pluginWebuiService({ ref, action: 'status' }), pkg.ref), /stale/u);
  const result = await guest.evaluate(async ({ mockPort, key }) => {
    const headers = { 'x-stepaudio-token': sessionStorage.getItem('stepaudio-webui-token'), 'content-type': 'application/json' };
    const get = () => fetch('/api/settings', { headers });
    const before = await (await get()).json();
    const saved = await fetch('/api/settings', { method: 'POST', headers, body: JSON.stringify({
      revision: before.revision, selection: before.selection, apiKey: key,
      values: { mode: 'openapi', base_url: `http://127.0.0.1:${mockPort}/v1`, response_format: 'wav' },
    }) });
    const receipt = await saved.text();
    const speech = await fetch('/api/synthesize', { method: 'POST', headers, body: JSON.stringify({
      text: 'Managed WebUI acceptance', voice: 'cixingnansheng', response_format: 'wav',
    }) });
    const data = await speech.json();
    const audio = data.audioUrl && await fetch(data.audioUrl);
    return { settingsStatus: saved.status, secretReturned: receipt.includes(key), speechStatus: speech.status,
      audioBytes: audio ? (await audio.arrayBuffer()).byteLength : 0, error: data.error };
  }, { mockPort, key });
  assert.deepEqual(result, { settingsStatus: 200, secretReturned: false, speechStatus: 200, audioBytes: wav.length, error: undefined });
  if (verifyVoiceOnboarding) {
    await guest.reload();
    await guest.getByRole('button', { name: 'API 已配置', exact: true }).waitFor();
    await guest.locator('#voice-scope').selectOption('cloned');
    await guest.locator('#voices-empty').filter({ hasText: /^此 API 账户没有已复刻音色。$/u }).waitFor();
    await guest.locator('#voice-scope').selectOption('official');
    await guest.locator('.voice-card').filter({ hasText: 'cixingnansheng' })
      .getByRole('button', { name: '用于合成', exact: true }).click();
    await guest.locator('#synth-text').fill('Managed WebUI form acceptance');
    assert.equal(await guest.locator('#synth-voice').inputValue(), 'cixingnansheng');
    await guest.locator('#synth-format').selectOption('wav');
    const generate = guest.getByRole('button', { name: '生成语音', exact: true });
    await generate.click();
    const download = guest.getByRole('link', { name: '下载音频', exact: true });
    await download.waitFor();
    await generate.waitFor();
    assert.equal(await generate.isEnabled(), true);
    assert.match(await download.getAttribute('download') ?? '', /^stepaudio-\d+\.wav$/u);
  }
  assert.equal(await window.evaluate((win, origin) => win.contentView.children.some(child =>
    child.getVisible() && child.webContents?.getURL().startsWith(origin + '/')), origin), true);
  await capture('stepaudio-right-panel.png');
  const nativePng = await window.evaluate(async (win, origin) => {
    const view = win.contentView.children.find(child =>
      child.getVisible() && child.webContents?.getURL().startsWith(origin + '/'));
    const png = await view.webContents.capturePage(undefined, { stayHidden: true });
    return { size: png.getSize(), data: png.toPNG().toString('base64') };
  }, origin);
  assert.ok(nativePng.size.width >= 300 && nativePng.size.height > 400 && nativePng.data.length > 4000);
  await writeFile(join(output, 'stepaudio-native-content.png'), Buffer.from(nativePng.data, 'base64'));
  const persisted = await main.evaluate(async ref => (await globalThis.desktop.pluginHostSettings({ ref })).independent, refreshed.ref);
  assert.deepEqual([persisted.values.base_url, persisted.values.response_format, persisted.hasSecret.api_key],
    [`http://127.0.0.1:${mockPort}/v1`, 'wav', true]);
  const routed = await main.evaluate(async ref => {
    const before = await globalThis.desktop.pluginHostSettings({ ref });
    return globalThis.desktop.pluginSaveHostSettings({
      ref, revision: before.revision, mode: 'routed', models: {}, independentCapabilities: [],
      configuration: { ref, revision: before.independent.revision, values: before.independent.values,
        secrets: { api_key: { action: 'keep' } } },
    });
  }, refreshed.ref);
  const selections = await guest.evaluate(async () => {
    const headers = { 'x-stepaudio-token': sessionStorage.getItem('stepaudio-webui-token'), 'content-type': 'application/json' };
    const save = async values => {
      const before = await (await fetch('/api/settings', { headers })).json();
      const response = await fetch('/api/settings', { method: 'POST', headers, body: JSON.stringify({
        revision: before.revision, selection: before.selection, values,
      }) });
      const after = await response.json();
      if (!response.ok) throw new Error(JSON.stringify(after));
      return after.selection;
    };
    return [await save({ instruction: 'Read naturally' }), await save({ model: 'fixture-model' })];
  });
  assert.equal(selections[0], routed.revision);
  assert.notEqual(selections[1], routed.revision);
  const latest = await main.evaluate(ref => globalThis.desktop.pluginHostSettings({ ref }), refreshed.ref);
  assert.deepEqual([latest.revision, latest.configurationCurrent, latest.independent.values.model],
    [selections[1], true, 'fixture-model']);
  await pluginCenter.click();
  await showServiceSettings();
  await assert.rejects(main.evaluate(({ id, ref }) => globalThis.desktop.pluginRemovalPreflight({ id, ref }),
    { id, ref: refreshed.ref }), /webui-in-use/u);
  await controls.getByText('Running · managed by DFSC', { exact: true }).waitFor();
  await controls.getByRole('button', { name: 'Restart WebUI', exact: true }).click();
  await until('previous process panel closed', () => guest.isClosed());
  await controls.getByText('Running · managed by DFSC', { exact: true }).waitFor();
  assert.equal((await sidebarList()).tabs.some(tab => tab.managed), false);
  await controls.getByRole('button', { name: 'Stop WebUI', exact: true }).click();
  await controls.getByText('Stopped', { exact: true }).waitFor();
  assert.equal((await sidebarList()).tabs.some(tab => tab.managed), false);
  await assert.rejects(fetch(`${origin}/api/status`));
  await pluginCenter.click();
  await shortcut.click();
  await panel.waitFor();
  await closeDesktopFixtureAndWait(desktop);
  desktop = undefined;
  await assert.rejects(fetch(`${origin}/api/status`));
  assert.deepEqual(errors, []);
  console.log('Passed: dedicated panel, pinned startup and reuse, port conflict, catalog refresh, redacted settings, connection revision, mock synthesis, uninstall guard, restart, stop, and quit cleanup.');
} finally {
  if (desktop) await closeDesktopFixtureAndWait(desktop);
  await Promise.all([close(mock), close(occupant)]);
  await removeTestProfile(profile);
}
