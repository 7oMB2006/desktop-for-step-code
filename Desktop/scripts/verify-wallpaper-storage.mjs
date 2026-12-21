import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';

const realLibrary = process.argv[4] === '--real-library';
if (process.platform !== 'win32' || process.argv.length !== (realLibrary ? 5 : 4))
  throw new Error('Pass a staged 0.1.0 marketplace and a new evidence directory on Windows, optionally --real-library');
const previous = await realpath(process.argv[2]);
const output = resolve(process.argv[3]);
await mkdir(output);
const profile = await realpath(await mkdtemp(join(output, 'profile-')));
const root = join(profile, 'step-runtime');
const market = join(profile, 'market');
const plugin = 'dfsc-wallpaper-engine';
const checks = [];
async function useFixtureLibrary(sources) {
  const steamRoot = join(profile, 'steam');
  const project = join(steamRoot, 'steamapps/workshop/content/431960/1234');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'project.json'), JSON.stringify({ title: 'Fixture', preview: 'cover.png' }));
  await cp(resolve('../theme-marketplace/plugins/stellar-cruise/cover.png'), join(project, 'cover.png'));
  for (const source of sources) {
    const file = join(source, plugin, 'dist/wallpaper-webui.mjs');
    const code = await readFile(file, 'utf8');
    assert.equal(code.split('scanWallpaperLibrary()').length, 2);
    await writeFile(file, code.replace('scanWallpaperLibrary()', () => `scanWallpaperLibrary(${JSON.stringify({ steamRoot })})`));
  }
}
let desktop, main;
async function until(check, label) {
  for (let i = 0; i < 120; i++) {
    const value = await check();
    if (value) return value;
    await delay(150);
  }
  throw new Error(`Timed out: ${label}`);
}
async function launch(first = false) {
  const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
  for (const key of Object.keys(env)) if (/^DESKTOP_DEV_URL$|(?:TOKEN|API_KEY|PASSWORD)$/iu.test(key)) delete env[key];
  desktop = await launchDesktopAcceptance(electron, { args: [resolve('.'), '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding'], cwd: resolve('.'), env, timeout: 60000 });
  main = await desktop.firstWindow();
  await main.waitForURL('**/renderer/index.html');
  await main.waitForFunction(() => globalThis.desktop?.snapshot);
  if (first) {
    await main.evaluate(() => window.desktop.finishFirstRun('skipped'));
    await main.reload();
  }
  await main.locator('.sidebar-settings').waitFor();
  await until(() => main.evaluate(async () => (await window.desktop.snapshot()).draftId), 'draft');
}
async function close() {
  assert.ok(await desktop.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().every(win => !win.isVisible() && !win.isFocused())));
  await closeDesktopFixtureAndWait(desktop);
  desktop = undefined;
}
const catalog = () => main.evaluate(() => window.desktop.capabilityCatalog());
const installed = async () => (await catalog()).plugins.find(item => item.id === plugin);
const mutate = input => main.evaluate(value => window.desktop.capabilityMutate(value), input);
async function install() {
  const source = (await catalog()).available.find(item => item.name === plugin);
  await mutate({ action: 'plugin-install', name: plugin, marketplace: source.marketplace, ref: source.package.ref });
  assert.equal((await installed()).package.provenance, 'recorded');
}
async function open() {
  const { ref } = (await installed()).package;
  await main.evaluate(async ref => window.desktop.pluginWebuiOpen({ ref,
    context: (await window.desktop.pluginSidebarList()).context }), ref);
  const page = await until(() => desktop.windows().find(p => p.url().startsWith('http://127.0.0.1:47661/')), 'gallery');
  await page.locator('#items button').first().waitFor({ state: 'attached' });
  assert.equal(await main.evaluate(async () => !!(await window.desktop.customBackgroundState()).plugin), false);
  return page;
}
async function stop() {
  await main.evaluate(ref => window.desktop.pluginWebuiService({ ref, action: 'stop' }), (await installed()).package.ref);
}
const selection = page => page.locator('#items [aria-pressed=true]').allTextContents();
const stored = page => page.evaluate(() => window.dfscHost.storage({ scope: 'plugin' }));
try {
  await mkdir(join(root, 'plugins'), { recursive: true });
  await writeFile(join(root, 'plugins/.stepcode-preinstalled'), '["steppage"]');
  await writeFile(join(root, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\n[telemetry]\nenabled = false\n');
  await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'fixture-only',
    models: [{ id: 'fixture', name: 'Fixture', contextWindow: 32768, maxTokens: 1024 }],
  } } }));
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({ theme: 'original-dark', language: 'en',
    workspaces: [], autoCheckUpdates: false }));
  await cp(previous, market, { recursive: true });
  const next = join(profile, 'next');
  execFileSync(process.execPath, [resolve('scripts/stage-wallpaper-marketplace.mjs'), next], { windowsHide: true });
  if (!realLibrary) await useFixtureLibrary([market, next]);
  checks.push(realLibrary ? 'Real local Steam library' : 'Isolated Steam library fixture');
  await launch(true);
  await mutate({ action: 'marketplace-add', source: market });
  await install();
  assert.equal((await installed()).version, '0.1.0');
  const old = await open();
  assert.equal((await stored(old)).error, 'UNDECLARED');
  await stop();
  const receipt = async () => JSON.parse(await readFile(join(root, 'desktop-plugins/installations.json'), 'utf8'))
    .installations.find(item => item.id === plugin).instance;
  const instance = await receipt();
  const legacy = join(root, 'desktop-plugins/webui-managed', instance, 'profile', 'keep.txt');
  await writeFile(legacy, 'legacy');
  const sources = (await catalog()).marketplaces.filter(item => item.kind === 'local' && item.localType === 'market');
  assert.equal(sources.length, 1);
  await cp(join(next, plugin), join(market, plugin), { recursive: true });
  await mutate({ action: 'marketplace-update', name: sources[0].name });
  const before = await installed();
  const update = await main.evaluate(input => window.desktop.pluginUpdatePreflight(input),
    { id: plugin, ref: before.package.ref, candidate: before.update.ref });
  const applied = await main.evaluate(token => window.desktop.pluginUpdateApply({ token, release: true }), update.token);
  assert.equal(applied.installation, 'committed');
  assert.equal(await receipt(), instance);
  assert.equal(await readFile(legacy, 'utf8'), 'legacy');
  assert.equal((await installed()).version, '0.2.0');
  checks.push('0.1.0 to 0.2.0: same installation and legacy profile');
  const gallery = await open();
  assert.deepEqual(await selection(gallery), []);
  await gallery.locator('#items button').first().evaluate(button => button.click());
  const chosen = await selection(gallery);
  assert.equal(chosen.length, 1);
  const saved = await until(async () => (await stored(gallery)).value?.data.gallery?.selectedId, 'saved preference');
  assert.match(saved, /^[a-f0-9]{64}$/);
  assert.deepEqual((await stored(gallery)).value.data, { gallery: { selectedId: saved } });
  await close();
  await launch();
  const reopened = await open();
  assert.deepEqual(await selection(reopened), chosen);
  assert.equal((await stored(reopened)).value.data.gallery.selectedId, saved);
  checks.push('host restart: restored selection only, no background applied');
  await desktop.evaluate(({ webContents }) => {
    const guests = webContents.getAllWebContents().filter(item => item.getURL().startsWith('http://127.0.0.1:47661/'));
    if (guests.length !== 1) throw new Error('Ambiguous test gallery');
    guests[0].forcefullyCrashRenderer();
  });
  await until(() => reopened.isClosed(), 'crashed gallery closed');
  await stop();
  const recovered = await open();
  assert.deepEqual(await selection(recovered), chosen);
  checks.push('gallery renderer crash and service restart: selection recovered');
  await stop();
  await main.evaluate(async ref => {
    const { revision } = await window.desktop.pluginPermissions({ ref, action: 'read' });
    await window.desktop.pluginPermissions({ ref, action: 'clear', revision });
  }, (await installed()).package.ref);
  const cleared = await open();
  assert.deepEqual(await selection(cleared), []);
  await cleared.locator('#items button').first().evaluate(button => button.click());
  await until(async () => (await stored(cleared)).value?.data.gallery?.selectedId, 'saved before reinstall');
  await stop();
  const removal = await main.evaluate(input => window.desktop.pluginRemovalPreflight(input),
    { id: plugin, ref: (await installed()).package.ref });
  const removed = await main.evaluate(token => window.desktop.pluginRemovalApply({ token, release: true }), removal.token);
  assert.equal(removed.installation, 'committed');
  await install();
  assert.notEqual(await receipt(), instance);
  const fresh = await open();
  assert.deepEqual(await selection(fresh), []);
  assert.deepEqual((await stored(fresh)).value.data, {});
  checks.push('clear preferences and fresh reinstall both start unselected');
  await stop();
  await close();
  console.log(checks.join('\n'));
} finally {
  try {
    if (desktop) await close();
    await removeTestProfile(profile);
  } catch (error) { retainTestProfile(profile); throw error; }
  finally { await writeFile(join(output, 'checks.json'), JSON.stringify(checks, null, 2)); }
}
