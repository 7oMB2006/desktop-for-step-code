import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';

if (process.platform !== 'win32' || process.argv.length !== 4)
  throw new Error('On Windows, pass the compatible source build and a new evidence directory');
const build = await realpath(process.argv[2]);
const output = resolve(process.argv[3]);
await mkdir(output);
const profile = await realpath(await mkdtemp(join(output, 'profile-')));
const root = join(profile, 'step-runtime');
const market = join(profile, 'marketplace');
const personal = join(profile, 'personal.png');
const plugin = 'dfsc-wallpaper-engine';
const origin = 'http://127.0.0.1:47661';
const observed = [];
const report = { status: 'failed', realLibrary: true, controls: 'Native dialogs and visibility inputs simulated; all OS windows remain hidden',
  checks: observed };
let desktop, guest, mini;
async function until(check, label, timeout = 25_000) {
  const end = Date.now() + timeout;
  do { const result = await check(); if (result) return result; await delay(150); } while (Date.now() < end);
  throw new Error(`Timed out: ${label}`);
}
async function checkReadingSurfaces(page, renderer) {
  await page.waitForFunction(value => document.documentElement.dataset.themeBackground === value
    && document.documentElement.dataset.customBackgroundSurfaces === 'true', renderer);
  const window = await desktop.browserWindow(page);
  const history = messages => window.evaluate((win, messages) =>
    win.webContents.send('runtime-event', { type: 'desktop_history', messages }), messages);
  // Exercise both branches of the conversation without sending a provider request.
  const colors = {};
  for (const [selector, messages] of [
    ['.new-session', []],
    ['.messages', [{ role: 'user', content: 'Background fixture', timestamp: Date.now() }]],
  ]) {
    await history(messages);
    const surface = page.locator(`#conversation-scroll ${selector}`);
    await surface.waitFor();
    colors[selector] = await surface.evaluate(node => getComputedStyle(node).backgroundColor);
  }
  await history([]);
  assert.deepEqual(colors, { '.new-session': 'rgba(0, 0, 0, 0)', '.messages': 'rgba(0, 0, 0, 0)' },
    `${renderer} must leave the shared reading surface visible`);
}
try {
  await mkdir(join(root, 'plugins'), { recursive: true });
  await writeFile(join(root, 'plugins', '.stepcode-preinstalled'), '["steppage"]');
  await writeFile(join(root, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\n[telemetry]\nenabled = false\n');
  await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'fixture-only',
    models: [{ id: 'fixture', name: 'Fixture', contextWindow: 32768, maxTokens: 1024 }],
  } } }));
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({
    theme: 'original-dark', language: 'en', workspaces: [], autoCheckUpdates: false,
  }));
  await cp(resolve('../theme-marketplace/plugins/stellar-cruise/cover.png'), personal);
  execFileSync(process.execPath, [resolve('scripts/stage-wallpaper-marketplace.mjs'), market], { windowsHide: true });
  const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
  for (const key of Object.keys(env)) if (/^DESKTOP_DEV_URL$|(?:TOKEN|API_KEY|PASSWORD)$/iu.test(key)) delete env[key];
  desktop = await launchDesktopAcceptance(electron, { args: [build, '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding'], cwd: build, env, timeout: 60_000 });
  const main = await desktop.firstWindow();
  main.setDefaultTimeout(25_000);
  await main.waitForURL('**/renderer/index.html');
  await main.waitForFunction(() => globalThis.desktop?.snapshot);
  await main.evaluate(() => window.desktop.finishFirstRun('skipped'));
  await main.reload();
  await main.locator('.sidebar-settings').waitFor();
  await until(async () => (await main.evaluate(() => window.desktop.snapshot())).draftId, 'initial draft');
  const errors = [];
  main.on('pageerror', error => errors.push(error.message));
  const previouslyActive = () => main.evaluate(() => window.desktop.customBackgroundState());
  await desktop.evaluate(({ BrowserWindow, dialog }, path) => {
    const window = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().includes('/renderer/index.html'));
    const visible = window.isVisible.bind(window);
    if (visible() || window.isFocused()) throw new Error('Acceptance must remain hidden');
    const fixture = globalThis.backgroundFixture = { visible, window, allow: false, prompts: [], hold: false };
    window.isVisible = () => true;
    dialog.showMessageBox = async (_parent, options) => {
      if (!options.message?.endsWith(' · appearance.background.apply')) throw new Error('Unexpected confirmation');
      fixture.prompts.push(options.detail);
      if (fixture.hold) await new Promise(resolve => { fixture.release = resolve; });
      return { response: fixture.allow ? 1 : 0 };
    };
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, personal);
  await main.evaluate(() => window.desktop.customBackgroundImport());
  const personalState = await previouslyActive();
  assert.ok(personalState.image);
  const statePath = join(profile, 'custom-background', 'state.json');
  const before = await readFile(statePath);
  await main.evaluate(source => window.desktop.capabilityMutate({ action: 'marketplace-add', source }), market);
  await main.getByRole('button', { name: 'Plugin marketplace', exact: true }).click();
  await main.getByRole('tab', { name: 'Discover', exact: true }).click();
  await main.getByRole('searchbox', { name: 'Search plugins', exact: true }).fill(plugin);
  await main.locator('.pc-plugin-row').filter({ hasText: 'Wallpaper Engine' }).getByRole('button', { name: 'Install', exact: true }).click();
  await main.getByRole('dialog', { name: 'Install Wallpaper Engine?', exact: true })
    .getByRole('button', { name: 'Install plugin', exact: true }).click();
  const installed = await until(() => main.evaluate(async id =>
    (await window.desktop.capabilityCatalog()).plugins.find(item => item.id === id)?.package, plugin), 'recorded installation');
  assert.equal(installed.provenance, 'recorded');
  await main.getByRole('button', { name: 'Open workbench', exact: true }).click();
  guest = await until(() => desktop.windows().find(page => page.url().startsWith(origin)), 'managed gallery');
  guest.on('pageerror', error => errors.push(error.message));
  const images = guest.locator('#items button').filter({ hasText: /\((image|cover)\)$/u });
  const videos = guest.locator('#items button').filter({ hasText: /\(video\)$/u });
  await videos.first().waitFor();
  await images.first().waitFor();
  report.projects = await guest.locator('#items button').count();
  observed.push('Recorded local market and real Steam gallery browse');
  await images.first().click();
  await guest.locator('#preview').waitFor();
  const apply = guest.getByRole('button', { name: 'Set as background', exact: true });
  await apply.click();
  await guest.locator('#status').getByText('DENIED', { exact: true }).waitFor();
  assert.equal((await previouslyActive()).plugin, undefined);
  assert.deepEqual(await readFile(statePath), before);
  const dock = await main.evaluate(() => window.desktop.pluginSidebarList());
  const layout = bounds => main.evaluate(({ bounds, context }) => window.desktop.pluginSidebarLayout(bounds, context),
    { bounds, context: dock.context });
  const bounds = await main.locator('.plugin-sidebar-viewport').evaluate(viewport => {
    const { x, y, width, height } = viewport.getBoundingClientRect();
    return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
  });
  await layout(null);
  assert.equal((await main.evaluate(() => window.desktop.pluginSidebarList())).activeId, dock.activeId);
  await apply.evaluate(button => button.click());
  await guest.locator('#status').getByText('STALE_CONTEXT', { exact: true }).waitFor();
  assert.equal(await desktop.evaluate(() => globalThis.backgroundFixture.prompts.length), 1);
  await layout(bounds);
  await desktop.evaluate(() => {
    globalThis.backgroundFixture.allow = true;
    globalThis.backgroundFixture.hold = true;
  });
  await apply.click();
  await until(() => desktop.evaluate(() => !!globalThis.backgroundFixture.release), 'pending approval');
  await layout(null);
  await layout(bounds);
  await desktop.evaluate(() => {
    globalThis.backgroundFixture.hold = false;
    globalThis.backgroundFixture.release();
  });
  await guest.locator('#status').getByText('STALE_CONTEXT', { exact: true }).waitFor();
  assert.equal((await previouslyActive()).plugin, undefined);
  observed.push('Hidden guest cannot prompt; closing and reopening invalidates outstanding consent');
  await apply.click();
  await guest.locator('#status').getByText('Background applied', { exact: true }).waitFor();
  const image = (await previouslyActive()).plugin;
  assert.equal(image.kind, 'image');
  const decoded = await main.evaluate(revision => window.desktop.pluginBackgroundImage(revision), image.revision);
  assert.ok(decoded.width > 0 && decoded.height > 0 && decoded.dataUrl.startsWith('data:image/png;base64,'));
  await checkReadingSurfaces(main, 'image-v1');
  await guest.getByRole('button', { name: 'Restore', exact: true }).click();
  await guest.locator('#status').getByText('Original background restored', { exact: true }).waitFor();
  observed.push('Exact native approval mapping, static application and scoped restore');

  await videos.first().click();
  await apply.click();
  await guest.locator('#status').getByText('Background applied', { exact: true }).waitFor();
  const video = (await previouslyActive()).plugin;
  assert.equal(video.kind, 'video');
  assert.ok(await guest.evaluate(revision =>
    fetch(`dfsc-workspace-media://active/${revision}`).then(() => false, () => true), video.revision));
  const setVisibility = async (page, visible) => {
    await page.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }));
    await (await desktop.browserWindow(page)).evaluate((window, visible) =>
      window.webContents.send('runtime-event', { type: 'desktop_background_visibility', visible }), visible);
  };
  const player = page => page.locator('[data-background-renderer="video-v1"] video');
  await setVisibility(main, true);
  await until(() => player(main).evaluate(video => video.currentTime > .15 && !video.paused).catch(() => false), 'main decoded moving video');
  await main.evaluate(() => window.desktop.miniChatOpen());
  mini = await until(async () => {
    for (const page of desktop.windows())
      if (page !== main && page.url().endsWith('/renderer/index.html')
        && await page.evaluate(() => window.desktop?.surface === 'mini').catch(() => false)) return page;
  }, 'MiniChat');
  mini.setDefaultTimeout(25_000);
  mini.on('pageerror', error => errors.push(error.message));
  await until(async () => {
    await setVisibility(mini, true);
    return mini.evaluate(() => {
      const video = document.querySelector('[data-background-renderer="video-v1"] video');
      return video && video.currentTime > .15 && !video.paused;
    }).catch(() => false);
  }, 'MiniChat decoded moving video');
  assert.equal(await player(main).getAttribute('src'), await player(mini).getAttribute('src'));
  await checkReadingSurfaces(main, 'video-v1');
  await checkReadingSurfaces(mini, 'video-v1');
  observed.push('Transparent new session and transcript over plugin images on Main and MP4 on Main and MiniChat');
  await setVisibility(mini, false);
  await until(() => player(mini).evaluate(video => video.paused), 'hidden MiniChat paused');
  await main.emulateMedia({ reducedMotion: 'reduce' });
  await player(main).waitFor({ state: 'detached' });
  await main.emulateMedia({ reducedMotion: 'no-preference' });
  await until(() => player(main).evaluate(video => video.currentTime > .15 && !video.paused).catch(() => false), 'motion resumed');
  observed.push('Real MP4 decode and advancing playback on both surfaces; plugin media denial, hidden and reduced-motion policy');
  await main.evaluate(revision => window.desktop.customBackgroundSave({ pluginRevision: revision, patch: { zoom: 125 } }), video.revision);
  assert.equal((await previouslyActive()).plugin.options.zoom, 125);
  assert.deepEqual(await readFile(statePath), before);
  const stillInstalled = await main.evaluate(async id =>
    (await window.desktop.capabilityCatalog()).plugins.find(item => item.id === id).package, plugin);
  await main.evaluate(ref => window.desktop.pluginWebuiService({ ref, action: 'stop' }), stillInstalled.ref);
  await until(async () => !(await previouslyActive()).plugin, 'service exit revokes current background');
  await until(async () => (await readdir(join(profile, 'plugin-background-cache-v1'))).length === 0, 'released video snapshot');
  assert.deepEqual((await previouslyActive()).image, personalState.image);
  assert.deepEqual(await readFile(statePath), before);
  assert.deepEqual(errors, []);
  assert.ok(await desktop.evaluate(({ BrowserWindow }) => {
    const fixture = globalThis.backgroundFixture;
    return BrowserWindow.getAllWindows().every(window => !window.isFocused()
      && !(window === fixture.window ? fixture.visible() : window.isVisible()));
  }));
  observed.push('Service stop releases the video snapshot and restores exact personal settings after temporary Appearance edits');
  observed.push('Native windows never shown or focused');
  report.status = 'passed';
} catch (error) {
  report.failure = String(error).split('\n')[0];
  if (guest && !guest.isClosed()) report.galleryStatus = await guest.locator('#status').textContent({ timeout: 500 }).catch(() => undefined);
  if (mini && !mini.isClosed()) report.mini = await mini.evaluate(() => {
    const video = document.querySelector('[data-background-renderer="video-v1"] video');
    return { surface: window.desktop?.surface, hidden: document.hidden, video: video && {
      readyState: video.readyState, error: video.error?.code, paused: video.paused, width: video.videoWidth,
    } };
  }).catch(() => undefined);
  throw error;
} finally {
  try {
    if (desktop) {
      await desktop.evaluate(() => {
        const fixture = globalThis.backgroundFixture;
        if (fixture && !fixture.window.isDestroyed()) fixture.window.isVisible = fixture.visible;
      }).catch(() => {});
      await closeDesktopFixtureAndWait(desktop);
    }
    await removeTestProfile(profile);
  } catch (error) { retainTestProfile(profile); throw error; }
  finally { await writeFile(join(output, 'results.json'), `${JSON.stringify(report, null, 2)}\n`); }
}
console.log(observed.join('\n'));
