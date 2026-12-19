import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readdir, readFile, realpath, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { settleLayout } from './settle-layout.mjs';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const executablePath = process.env.DESKTOP_VERIFY_EXE || undefined;
const entry = process.env.DESKTOP_VERIFY_ENTRY || undefined;
const executionRoot = resolve(process.env.DESKTOP_VERIFY_ROOT || (executablePath ? dirname(executablePath) : desktop));
assert.ok(!executablePath || isAbsolute(executablePath), 'DESKTOP_VERIFY_EXE must be absolute');
assert.ok(!entry || isAbsolute(entry), 'DESKTOP_VERIFY_ENTRY must be absolute');
assert.ok(!executablePath || !entry, 'Choose a packaged executable or a source main entry, not both');
const evidence = resolve(process.argv[2] ?? process.env.DESKTOP_PREVIEW_EVIDENCE ?? join(desktop, 'test-results/device-storage-electron'));
const scratch = resolve(process.env.DESKTOP_TEST_SCRATCH ?? join(evidence, 'scratch'));
await mkdir(scratch, { recursive: true });
await mkdir(evidence, { recursive: true });
const profile = await realpath(await mkdtemp(join(scratch, 'profile-')));
const root = join(profile, 'step-runtime');
const timestamp = new Date().toISOString();
const workspace = join(profile, 'workspaces/independent/storage-fixture');
const conversation = [
  { type: 'session', version: 3, id: 'storage-fixture', cwd: workspace, timestamp },
  { type: 'message', id: 'fixture-message', parentId: null, timestamp,
    message: { role: 'user', content: [{ type: 'text', text: 'Storage conversation sentinel' }], timestamp: Date.parse(timestamp) } },
].map(row => JSON.stringify(row)).join('\n') + '\n';
const file = {
  session: join(root, 'sessions/storage-fixture.jsonl'),
  workspace: join(workspace, 'work.txt'),
  preview: join(profile, 'cache/image-previews/image-preview.png'),
  export: join(profile, 'cache/session-attachment-exports/keep-export.txt'),
  oldLog: join(profile, 'logs/crash-2024-06-01T00-00-00-000Z-1234abcd.log'),
  newLog: join(profile, `logs/crash-${timestamp.replace(/[:.]/g, '-')}-9876abcd.log`),
  unknownLog: join(profile, 'logs/keep.log'),
  update: join(profile, 'app-updates/download-cache/keep-update.bin'),
};
const protectedFiles = new Map([
  [file.session, conversation], [file.workspace, 'User workspace fixture'],
  [file.export, 'Independent cache fixture'], [file.newLog, 'Recent crash fixture'],
  [file.unknownLog, 'Other logs fixture'], [file.update, 'Updater owned fixture'],
]);
const exists = path => stat(path).then(() => true, error => {
  if (error.code === 'ENOENT') return false;
  throw error;
});
const checks = [], errors = [], screenshots = [], layouts = [];
const waitUntil = async (read, message) => {
  const deadline = Date.now() + 15000;
  do { if (await read()) return; await delay(100); } while (Date.now() < deadline);
  assert.fail(message);
};
const requests = [];
const cachePayload = Buffer.alloc(128 * 1024, 0x61);
const server = createServer((request, response) => {
  requests.push(request.url);
  if (request.url !== '/personal.bin' && request.url !== '/agent.bin') {
    response.writeHead(503).end(); return;
  }
  response.writeHead(200, {
    'Content-Type': 'application/octet-stream', 'Cache-Control': 'public, max-age=3600',
    'Content-Length': cachePayload.length,
  }).end(cachePayload);
});
let app, page, appVersion, failure, complete = false, phase = 'prepare';
const mark = text => { phase = text; console.log(`Device storage acceptance: ${text}`); };
try {
  for (const [path, contents] of [...protectedFiles, [file.preview, Buffer.alloc(4096, 16)], [file.oldLog, 'Old crash fixture']]) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents);
  }
  await mkdir(join(root, 'compile-cache'));
  const old = new Date('2024-06-01T00:00:00Z');
  await utimes(file.oldLog, old, old);
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'en', theme: 'light', workspaces: [], autoCheckUpdates: false }));
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  await writeFile(join(root, 'config.toml'),
    'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "ask"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
  await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
    api: 'openai-completions', baseUrl: `${origin}/v1`, apiKey: 'storage-test-only',
    models: [{ id: 'fixture', name: 'Offline storage fixture', contextWindow: 32768, maxTokens: 1024 }],
  } } }));
  const env = { ...process.env,
    DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
    DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-personal-steppage.mjs'),
  };
  for (const key of Object.keys(env)) if (/^(ELECTRON_RUN_AS_NODE|DESKTOP_DEV_URL|NODE_OPTIONS|STEP|PI_|AI_AGENT)/i.test(key)
    || /(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|COOKIE)$/i.test(key)) delete env[key];

  mark('launch isolated production renderer');
  app = await launchDesktopAcceptance(electron, { ...(executablePath ? { executablePath } : { args: [entry ?? desktop] }),
    cwd: executionRoot, env, timeout: 60000 });
  const userData = await app.evaluate(async ({ app }) => {
    await app.whenReady();
    return app.getPath('userData');
  });
  assert.equal(await realpath(userData), profile);
  appVersion = await app.evaluate(({ app }) => app.getVersion());
  if (!executablePath && !entry)
    assert.equal(appVersion, JSON.parse(await readFile(join(desktop, 'package.json'), 'utf8')).version);
  page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', error => errors.push(error.message));
  const resize = async (width, height = 900) => {
    await app.evaluate(({ BrowserWindow }, { width, height }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setContentSize(width, height);
    }, { width, height });
    await page.waitForFunction(({ width, height }) => innerWidth === width && innerHeight === height, { width, height });
  };
  await app.evaluate(({ BrowserWindow, dialog }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setMinimumSize(390, 540);
    window.webContents.setBackgroundThrottling(false);
    dialog.showMessageBox = async () => ({ response: 1 });
  });
  await resize(1440);
  await page.getByRole('heading', { name: 'Let ideas reach the stars', exact: true }).waitFor();
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  await draft.fill('Device storage preserves this draft');
  const draftNode = await draft.elementHandle();
  assert.ok(draftNode);
  const windows = app.windows().length;
  const panel = page.locator('.device-storage-panel');
  const settings = page.locator('.settings-dialog');
  const settingsGear = page.locator('.sidebar-settings');
  const sidebarToggle = page.locator('.window-sidebar-toggle');
  const settingsNavigation = settings.locator('nav');
  const usageEntry = page.locator('.sidebar-utility-links .usage-entry');
  const usage = page.locator('.usage-overview-preview');
  const back = panel.getByRole('button', { name: 'Back to conversation', exact: true });
  const row = id => panel.locator(`[data-storage-cleanup="${id}"]`);
  const button = (id, label) => row(id).getByRole('button', { name: label, exact: true });
  const cleanupSubtotal = panel.locator('.device-storage-cleanup-subtotal');
  const cleanupControls = panel.getByRole('button', { name: /^(?:clear|clean)/i });
  const en = {
    title: 'Device storage', general: 'General', appearance: 'Appearance',
    migration: 'Migration center', search: 'Search settings', localData: 'Local data',
  };
  const zh = {
    title: '\u8bbe\u5907\u5b58\u50a8', clear: '\u6e05\u7406',
    cancel: '\u53d6\u6d88', confirm: '\u786e\u8ba4\u6e05\u7406', close: '\u5173\u95ed',
    account: '\u8d26\u6237', appearance: '\u5916\u89c2',
    migration: '\u8fc1\u79fb\u4e2d\u5fc3', search: '\u641c\u7d22\u8bbe\u7f6e',
  };
  const capture = async name => {
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      const image = await contents.capturePage(undefined, { stayHidden: true });
      if (image.isEmpty()) throw new Error('Missing storage screenshot');
      return image.toPNG().toString('base64');
    });
    await writeFile(join(evidence, name), Buffer.from(png, 'base64'));
    screenshots.push(name);
  };
  const captureSettings = async name => {
    await page.mouse.move(8, 8);
    await settleLayout(settings);
    await capture(name);
  };
  const settingsItem = name => settingsNavigation.getByRole('button', { name, exact: true });
  const openSettingsDialog = async () => {
    await settingsGear.click();
    await settings.waitFor();
  };
  const settingsNavigationLayout = entry => entry.evaluate(button => {
    const rail = button.parentElement;
    const next = button.nextElementSibling;
    const railBox = rail.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    return {
      next: next?.getAttribute('aria-label'),
      startsGroup: button.classList.contains('settings-group-start') && !next?.classList.contains('settings-group-start'),
      scrollTop: rail.scrollTop,
      visible: box.top >= railBox.top && box.bottom <= railBox.bottom && box.left >= railBox.left && box.right <= railBox.right,
      visibleAtTop: box.top + rail.scrollTop >= railBox.top && box.bottom + rail.scrollTop <= railBox.bottom
        && box.left >= railBox.left && box.right <= railBox.right,
    };
  });
  const expectStorageNavigation = async (copy, { initial = true } = {}) => {
    const entry = settingsItem(copy.title);
    await entry.waitFor();
    assert.equal(await entry.isEnabled(), true);
    assert.equal(await entry.getAttribute('aria-current'), null, 'Storage is a launcher, not a settings content tab');
    await settleLayout(settings);
    const layout = await settingsNavigationLayout(entry);
    assert.equal(layout.next, copy.migration, 'Device storage immediately precedes Migration center');
    assert.equal(layout.startsGroup, true, 'Device storage starts the same settings navigation group as Migration center');
    assert.ok((!initial || layout.scrollTop === 0) && layout.visible && layout.visibleAtTop,
      `The storage launcher must be fully visible in the default settings rail: ${JSON.stringify(layout)}`);
    return entry;
  };
  const expectStorageFromSettings = async copy => {
    await settings.waitFor({ state: 'detached' });
    await panel.getByRole('heading', { name: copy.title, exact: true }).waitFor();
    await panel.and(page.locator(':focus')).waitFor();
    assert.equal(app.windows().length, windows, 'The storage page stays in the original window');
  };
  const testSettingsSearch = async (copy, queries, screenshot) => {
    const search = settings.getByRole('searchbox', { name: copy.search, exact: true });
    const results = settings.locator('.settings-search-results');
    const result = results.getByRole('button', { name: copy.title, exact: true });
    for (const [index, query] of queries.entries()) {
      await openSettingsDialog();
      await settingsItem(copy.appearance).click();
      await search.fill(query);
      await result.waitFor();
      assert.equal(await results.getByRole('button').first().and(result).count(), 1,
        `Device storage is the first settings result for ${query}`);
      if (index === 0) {
        if (screenshot) await captureSettings(screenshot);
        await search.press('Enter');
      } else await result.click();
      await expectStorageFromSettings(copy);
    }
  };
  const setAppearance = async (language, theme) => {
    await page.evaluate(preferences => window.desktop.preferences(preferences), { language, theme });
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
    await panel.getByRole('heading', { name: language === 'zh' ? zh.title : 'Device storage', exact: true }).waitFor();
  };
  const assertStorageLayout = async (width, language, theme, columns) => {
    await settleLayout(panel);
    const geometry = await panel.locator('.device-storage-scroll').evaluate(scroll => {
      const rect = el => el.getBoundingClientRect();
      const sections = ['data-storage-cleanup', 'data-storage-area'].map(attribute =>
        scroll.querySelector(`[${attribute}]`)?.closest('section'));
      const panels = sections.map(el => el ? rect(el).toJSON() : null);
      const issues = [];
      const header = scroll.closest('.workbench-surface').querySelector(':scope > .workbench-heading');
      const title = rect(header.querySelector('.workbench-title'));
      const actions = rect(header.querySelector('.workbench-actions'));
      const summary = rect(scroll.querySelector('.device-storage-summary'));
      if (rect(header).bottom > rect(scroll).top + 1 || header.scrollWidth > header.clientWidth + 1)
        issues.push('Workbench heading overlaps the scroller or overflows');
      if (title.right > actions.left + 1 && title.bottom > actions.top + 1)
        issues.push('Title overlaps refresh controls');
      if (Math.abs(title.left - summary.left) > 1 || Math.abs(actions.right - summary.right) > 1)
        issues.push('Heading and storage overview gutters differ');
      const track = scroll.parentElement.querySelector('.workbench-scroll-thumb:not(.hidden)');
      if (track && rect(track).left < actions.right && rect(track).top < actions.bottom)
        issues.push('Scroll track overlaps the refresh controls');
      for (const row of scroll.querySelectorAll('[data-storage-cleanup], [data-storage-area], [data-location]')) {
        const bounds = rect(row);
        const key = row.dataset.storageCleanup ?? row.dataset.storageArea ?? row.dataset.location;
        const items = row.dataset.location ? [...row.children] : [...row.querySelectorAll(
          '.device-storage-row-label, .device-storage-size, :scope > .device-storage-action, [data-storage-folder]')];
        const edges = items.map(rect);
        for (const [index, item] of items.entries()) {
          const box = edges[index];
          if (box.left < bounds.left - 1 || box.right > bounds.right + 1 || item.scrollWidth > item.clientWidth + 1)
            issues.push(`${key}: horizontal overflow in ${item.className}`);
          if (edges.some((other, i) => i < index && Math.min(box.right, other.right) - Math.max(box.left, other.left) > 1
            && Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top) > 1))
            issues.push(`${key}: overlapping row content`);
        }
      }
      return { panels, issues, scrollWidth: scroll.scrollWidth, clientWidth: scroll.clientWidth };
    });
    const [cleanup, breakdown] = geometry.panels;
    const mode = `${width}px ${language}/${theme}`;
    assert.ok(cleanup?.width > 0 && breakdown?.width > 0, `Both storage sections are rendered at ${mode}`);
    assert.ok(geometry.scrollWidth <= geometry.clientWidth + 1, `No horizontal page overflow at ${mode}`);
    assert.deepEqual(geometry.issues, [], `Rows fit their columns at ${mode}`);
    if (columns === 2) {
      assert.ok(Math.abs(cleanup.top - breakdown.top) <= 1 && cleanup.right + 4 <= breakdown.left,
        `Two aligned, nonoverlapping columns at ${mode}`);
    } else {
      assert.ok(cleanup.bottom <= breakdown.top && Math.abs(cleanup.left - breakdown.left) <= 1
        && Math.abs(cleanup.right - breakdown.right) <= 1, `One column, cleanup above breakdown at ${mode}`);
    }
    layouts.push({ width, language, theme, columns, contentWidth: geometry.clientWidth });
    return geometry.clientWidth;
  };
  const assertCancelRing = async cancel => {
    await cancel.scrollIntoViewIfNeeded();
    const ring = await cancel.evaluate(el => {
      const box = el.getBoundingClientRect();
      const group = el.closest('.device-storage-confirm').getBoundingClientRect();
      const scroll = el.closest('.device-storage-scroll').getBoundingClientRect();
      const style = getComputedStyle(el);
      const extent = Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
      const clearance = Math.min(box.left - Math.max(group.left, scroll.left), box.top - Math.max(group.top, scroll.top),
        Math.min(group.right, scroll.right) - box.right, Math.min(group.bottom, scroll.bottom) - box.bottom);
      return { visible: el.ownerDocument.activeElement === el && el.matches(':focus-visible') && style.outlineStyle !== 'none',
        extent, clearance };
    });
    assert.ok(ring.visible && ring.extent > 0 && ring.clearance >= ring.extent - 1,
      'The Cancel button owns keyboard focus, with its full outline inside both confirmation and scroller');
  };
  const snapshot = () => page.evaluate(() => window.desktop.deviceStorage());
  const refreshedSnapshot = async () => {
    const refresh = panel.locator('.device-storage-scan button[aria-disabled="false"]');
    await refresh.waitFor();
    const value = await refresh.evaluate(button => {
      // Read from the same in-flight scan: Chromium cache sizes can change between scans.
      button.click();
      return window.desktop.deviceStorage();
    });
    await refresh.waitFor();
    return value;
  };
  const expectCleanupSubtotal = async (storage, language) => {
    const cleanups = Object.values(storage.cleanups);
    assert.equal(cleanups.length, 4);
    assert.ok(cleanups.every(({ bytes, limited }) => Number.isSafeInteger(bytes) && bytes >= 0 && !limited),
      'All four cleanup fixture sizes must be fully measured');
    const bytes = cleanups.reduce((sum, entry) => sum + entry.bytes, 0);
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
    const unit = Math.max(0, units.findLastIndex((_, index) => bytes >= 1024 ** index));
    const amount = new Intl.NumberFormat(language, { maximumFractionDigits: unit ? 1 : 0 }).format(bytes / 1024 ** unit);
    const expected = `${amount} ${units[unit]}`;
    await cleanupSubtotal.waitFor();
    await waitUntil(async () => await cleanupSubtotal.locator('strong').textContent() === expected,
      `The cleanup heading shows ${expected} from the four measured sizes`);
    assert.equal(await cleanupSubtotal.evaluate(el => {
      const actions = 'button, a[href], [role="button"], [tabindex]:not([tabindex="-1"])';
      return !el.closest(actions) && !el.querySelector(actions);
    }), true, 'The cleanup subtotal is not an action or keyboard stop');
  };
  const expectDraft = async () => {
    assert.equal(await draftNode.evaluate(el => el.isConnected), true, 'The original draft was not remounted');
    assert.equal(await draftNode.evaluate(el => el.innerText), 'Device storage preserves this draft');
  };
  const expectReturned = async target => {
    await panel.waitFor({ state: 'detached' });
    await expectDraft();
    await target.and(page.locator(':focus')).waitFor();
  };
  const browserPayloadSizes = () => app.evaluate(async ({ session }, origin) => {
    return Promise.all([['persist:desktop-browser', 'personal'], ['persist:desktop-browser-agent', 'agent']].map(async ([partition, name]) => {
      const response = await session.fromPartition(partition).fetch(`${origin}/${name}.bin`, { cache: 'force-cache' });
      if (!response.ok) throw new Error('The isolated browser HTTP cache fixture did not load');
      return (await response.arrayBuffer()).byteLength;
    }));
  }, origin);

  mark('seed separate persistent browser caches');
  await app.evaluate(async ({ session }, origin) => {
    for (const [partition, name] of [['persist:desktop-browser', 'personal'], ['persist:desktop-browser-agent', 'agent']]) {
      await session.fromPartition(partition).cookies.set({
        url: origin, name: 'storage-fixture', value: name, expirationDate: Date.now() / 1000 + 3600,
      });
    }
  }, origin);
  assert.deepEqual(await browserPayloadSizes(), [cachePayload.length, cachePayload.length]);
  await waitUntil(() => app.evaluate(async ({ session }) =>
    (await session.fromPartition('persist:desktop-browser').getCacheSize()) > 0 &&
    (await session.fromPartition('persist:desktop-browser-agent').getCacheSize()) > 0),
  'Both real browser partitions must have HTTP cache data before clearing either');
  const requestCount = name => requests.filter(url => url === `/${name}.bin`).length;
  assert.deepEqual(await browserPayloadSizes(), [cachePayload.length, cachePayload.length]);
  assert.deepEqual([requestCount('personal'), requestCount('agent')], [1, 1], 'Both entries must be readable from cache');

  mark('open storage from its own Settings rail item in the main window');
  assert.equal(await page.locator('.device-storage-entry').count(), 0, 'Storage is not a sidebar shortcut');
  await usageEntry.click();
  await usage.locator('h1').waitFor();
  await openSettingsDialog();
  const enEntry = await expectStorageNavigation(en);
  await settingsItem(en.general).click();
  await settings.getByRole('heading', { name: 'Language', exact: true }).waitFor();
  assert.equal(await settings.locator('.settings-content').getByRole('button', { name: en.title, exact: true }).count(), 0);
  assert.equal(await settings.getByRole('heading', { name: en.localData, exact: true }).count(), 0);
  // Hold one cache measurement in the disposable profile so even fast scans show the pending state.
  const duringScan = async check => {
    await app.evaluate(({ session }) => {
      const cache = session.fromPartition('persist:desktop-browser');
      const measure = cache.getCacheSize;
      const gate = new Promise(resolve => {
        globalThis.releaseStorageScan = () => {
          cache.getCacheSize = measure;
          resolve();
          delete globalThis.releaseStorageScan;
        };
      });
      cache.getCacheSize = async () => { await gate; return measure.call(cache); };
    });
    try { await check(); }
    finally { await app.evaluate(() => globalThis.releaseStorageScan()); }
  };
  await duringScan(async () => {
    await enEntry.click();
    await expectStorageFromSettings(en);
    const status = panel.getByRole('status');
    await status.locator('.matrix-pulse').waitFor();
    assert.equal(await status.count(), 1);
    // Hidden windows can skip animation frames until the cache measurement times out.
    await status.evaluate(el => {
      for (const animation of el.getAnimations()) {
        if (animation.animationName === 'page-loading-reveal') animation.finish();
      }
    });
    assert.equal(await status.locator('.matrix-pulse').isVisible(), true);
    await capture('device-storage-loading.png');
  });
  await button('image-previews', 'Clear').waitFor();
  await duringScan(async () => {
    await panel.locator('.device-storage-scan button').click();
    await panel.locator('.device-storage-scan [data-scanning=true]').waitFor();
    assert.equal(await cleanupControls.count(), 4);
    assert.equal(await panel.getByRole('status').locator('.matrix-pulse').count(), 0);
  });
  await panel.locator('.device-storage-scan button[aria-disabled=false]').waitFor();
  checks.push('single matrix status on first scan, existing rows retained during refresh');
  assert.equal(await usageEntry.getAttribute('aria-pressed'), 'false');
  assert.equal(await usage.count(), 0);
  assert.equal(await draft.isVisible(), false);
  assert.equal(await page.locator('.right-tool-rail').isVisible(), false);
  await testSettingsSearch(en, ['storage', 'cache', 'cleanup']);
  await openSettingsDialog();
  await (await expectStorageNavigation(en)).click();
  await expectStorageFromSettings(en);
  await button('image-previews', 'Clear').waitFor();
  assert.equal(await cleanupControls.count(), 4, 'There is one clear button per cleanup row');
  assert.equal(await cleanupControls
    .evaluateAll(controls => controls.every(el => el.closest('[data-storage-cleanup]'))), true, 'There is no global Clear action');
  const storage = await refreshedSnapshot();
  assert.ok(storage.areas.runtime.bytes > 0, 'The actual staged Step Code runtime is counted');
  assert.ok(storage.areas.sessions.bytes >= Buffer.byteLength(conversation));
  assert.equal(storage.areas.workspaces.bytes, Buffer.byteLength(protectedFiles.get(file.workspace)));
  assert.equal(storage.cleanups['image-previews'].bytes, 4096);
  assert.ok(!JSON.stringify(storage).includes(JSON.stringify(profile).slice(1, -1)), 'IPC does not expose the profile path');
  assert.equal(await panel.locator('[data-location="profile"] bdi').innerText(), profile);
  assert.equal(await panel.locator('[data-location="local-plugins"] bdi').innerText(), join(profile, 'local-plugins'));
  await assert.rejects(page.evaluate(path => window.desktop.openStorageLocation(path), profile));
  await expectCleanupSubtotal(storage, 'en-US');
  checks.push('dedicated Settings rail item before Migration center replaces the heatmap and refocuses the existing storage page; no General, sidebar, or global-clear shortcut');

  mark('open only known storage folders through the isolated shell stub');
  const host = await app.evaluate(({ app, shell }) => {
    globalThis.deviceStorageShell = { paths: [], error: '' };
    shell.openPath = async path => {
      globalThis.deviceStorageShell.paths.push(path);
      return globalThis.deviceStorageShell.error;
    };
    return { packaged: app.isPackaged, resources: process.resourcesPath, executable: app.getPath('exe') };
  });
  const folders = {
    ...(host.packaged ? { app: process.platform === 'darwin' ? resolve(host.executable, '../../..', 'Contents') : dirname(host.executable) } : {}),
    runtime: join(host.packaged ? host.resources : executionRoot, 'runtime'),
    sessions: dirname(file.session), workspaces: dirname(workspace), 'runtime-cache': join(root, 'compile-cache'),
    updates: dirname(file.update), 'image-previews': dirname(file.preview), 'crash-logs': dirname(file.oldLog),
  };
  if (host.packaged) {
    let minimum = 0;
    for (const directory of [dirname(host.executable), host.resources]) {
      for (const file of await readdir(directory, { withFileTypes: true })) {
        if (file.isFile()) minimum += (await stat(join(directory, file.name))).size;
      }
    }
    assert.ok(storage.areas.app.bytes >= minimum, `App size must include physical files including app.asar (${minimum} bytes)`);
  }
  const folderButtons = panel.locator('[data-storage-folder]');
  const folderButton = id => panel.locator(`[data-storage-folder="${id}"]`)
    .and(panel.getByRole('button', { name: /^Open (?:logs )?folder:/ }));
  const openFolder = id => page.evaluate(id => window.desktop.openDeviceStorageFolder(id), id);
  const openedPaths = () => app.evaluate(() => globalThis.deviceStorageShell.paths);
  const folderIds = Object.keys(folders).sort();
  assert.deepEqual([...storage.folders].sort(), folderIds, 'The snapshot publishes only known, existing folder IDs');
  assert.deepEqual((await folderButtons.evaluateAll(buttons => buttons.map(button => button.dataset.storageFolder))).sort(),
    folderIds, 'Only supported rows have a folder shortcut');
  const expectedPaths = [];
  for (const [id, path] of Object.entries(folders)) {
    await folderButton(id).click();
    expectedPaths.push(path);
    await waitUntil(async () => (await openedPaths()).length >= expectedPaths.length, `The ${id} button must invoke the host`);
  }
  assert.equal(await openFolder('sessions'), 'opened');
  expectedPaths.push(folders.sessions);
  if (!host.packaged) {
    await panel.locator('[data-storage-area="app"]').getByText('Not packaged (excluded)', { exact: true }).waitFor();
    assert.equal(await openFolder('app'), 'unavailable', 'A source launch cannot open the app installation directory');
  }
  for (const id of [workspace, 'browser-personal', 'browser-agent', 'plugins', 'other', 'not-a-folder'])
    await assert.rejects(openFolder(id));
  assert.deepEqual(await openedPaths(), expectedPaths, 'The native shell receives only the authorized absolute directories');
  await app.evaluate(() => { globalThis.deviceStorageShell.error = 'Fixture rejected folder open'; });
  await folderButton('image-previews').click();
  const openError = panel.getByText('Could not open the folder. Try again.', { exact: true });
  await openError.waitFor();
  expectedPaths.push(folders['image-previews']);
  await app.evaluate(() => { globalThis.deviceStorageShell.error = ''; });
  await folderButton('image-previews').click();
  expectedPaths.push(folders['image-previews']);
  await waitUntil(async () => (await openedPaths()).length >= expectedPaths.length, 'The failed folder shortcut can be retried');
  await openError.waitFor({ state: 'hidden' });
  assert.deepEqual(await openedPaths(), expectedPaths);
  await panel.locator('[data-location="profile"] button').click();
  expectedPaths.push(profile);
  await waitUntil(async () => (await openedPaths()).length === expectedPaths.length, 'User data opens the exact profile');
  assert.deepEqual(await openedPaths(), expectedPaths);
  assert.equal((await stat(file.preview)).size, storage.cleanups['image-previews'].bytes, 'Opening a folder does not clean its data');
  await panel.locator('.device-storage-scroll').evaluate(scroll => { scroll.scrollTop = 0; });
  checks.push('folder shortcuts reach exact allowlisted native paths, reject unsupported IDs, and retry errors without cleaning data');

  mark('show the Chinese Settings rail item and its search result');
  await setAppearance('zh', 'light');
  await page.keyboard.press('Escape');
  await expectReturned(settingsGear);
  await openSettingsDialog();
  await settingsItem(zh.account).click();
  await expectStorageNavigation(zh, { initial: false });
  await captureSettings('device-storage-settings-nav-zh-light.png');
  await settings.getByRole('button', { name: zh.close, exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  await testSettingsSearch(zh, ['\u5b58\u50a8', '\u7f13\u5b58', zh.clear, 'storage'], 'device-storage-settings-search-zh-light.png');
  await cleanupSubtotal.waitFor();
  checks.push('Chinese and English storage/cache/cleanup searches rank the standalone item first and open it directly with Enter or click');

  mark('verify two columns in wide windows and one in compact windows');
  for (const [language, theme, width, columns] of [
    ['zh', 'light', 1440, 2], ['en', 'light', 1440, 2], ['zh', 'light', 1040, 1],
    ['en', 'dark', 640, 1], ['en', 'dark', 390, 1],
  ]) {
    await setAppearance(language, theme);
    await resize(width);
    const contentWidth = await assertStorageLayout(width, language, theme, columns);
    if (width === 1040) {
      assert.equal(await page.locator('.app:not(.sidebar-compact) .sidebar:not([inert])').isVisible(), true,
        'The desktop sidebar stays visible at the intermediate window width');
      assert.ok(contentWidth < 840, 'The panel responds to its available content width, not the outer window width');
    }
    await capture(`device-storage-${language === 'zh' ? 'zh-' : ''}${theme}-${width}.png`);
  }
  checks.push('two columns in Chinese and English at 1440px; one column at 1040px with the sidebar and 640px/390px; no overlap or overflow');

  mark('cancel and confirm only the selected row');
  await setAppearance('zh', 'dark');
  await resize(640);
  const clearZh = button('image-previews', zh.clear);
  const cancelZh = button('image-previews', zh.cancel);
  const confirmZh = button('image-previews', zh.confirm);
  const isFocused = locator => locator.evaluate(el => el.ownerDocument.activeElement === el);
  const openZhConfirmation = async () => {
    await clearZh.focus();
    await page.keyboard.press('Enter');
    await cancelZh.waitFor();
  };
  const expectCanceled = async () => {
    await cancelZh.waitFor({ state: 'detached' });
    assert.equal(await panel.isVisible(), true, 'Cancelling a row does not close device storage');
    assert.equal(await isFocused(clearZh), true, 'Escape restores focus to the same row');
    assert.equal(await exists(file.preview), true, 'Cancelling must not remove the preview');
  };
  await openZhConfirmation();
  for (const width of [640, 390]) {
    await resize(width);
    await assertStorageLayout(width, 'zh', 'dark', 1);
    await assertCancelRing(cancelZh);
    await capture(`device-storage-zh-confirm-dark-${width}.png`);
  }
  await page.keyboard.press('Escape');
  await expectCanceled();
  await openZhConfirmation();
  await page.keyboard.press('Tab');
  assert.equal(await isFocused(confirmZh), true, 'Tab moves from Cancel to the confirmation action');
  await page.keyboard.press('Tab');
  assert.equal(await isFocused(button('browser-personal', zh.clear)), true, 'Tab moves on to the next cleanup row');
  await page.keyboard.press('Escape');
  await expectCanceled();
  await clearZh.click();
  await confirmZh.click();
  await waitUntil(async () => !(await exists(file.preview)), 'The real image preview file must be cleared');
  await row('image-previews').getByText('0 B', { exact: true }).waitFor();
  await cleanupSubtotal.waitFor();
  await expectCleanupSubtotal(await refreshedSnapshot(), 'zh-CN');
  assert.equal(await exists(file.oldLog), true, 'Another clearable item must remain untouched');
  await setAppearance('en', 'dark');
  await resize(640);
  await button('crash-logs', 'Clear').click();
  await button('crash-logs', 'Clear item').click();
  await waitUntil(async () => !(await exists(file.oldLog)), 'The separately confirmed old crash log must be cleared');
  for (const [path, contents] of protectedFiles) assert.equal(await readFile(path, 'utf8'), contents);
  checks.push('Chinese confirmation at 640px/390px retains the complete Cancel focus ring; Escape from either row returns focus; independent clears preserve files');
  checks.push('read-only cleanup subtotal matches all four measured items and updates after clearing only the selected item');

  mark('clear personal HTTP cache without losing cookies or Agent cache');
  const cleanupsBefore = (await snapshot()).cleanups;
  assert.ok(cleanupsBefore['browser-personal'].bytes > 0 && cleanupsBefore['browser-agent'].bytes > 0);
  await button('browser-personal', 'Clear').click();
  await button('browser-personal', 'Clear item').click();
  await waitUntil(async () => (await snapshot()).cleanups['browser-personal'].bytes === 0, 'Personal HTTP cache must clear');
  assert.ok((await snapshot()).cleanups['browser-agent'].bytes > 0);
  assert.deepEqual(await browserPayloadSizes(), [cachePayload.length, cachePayload.length]);
  assert.deepEqual([requestCount('personal'), requestCount('agent')], [2, 1],
  'Personal HTTP resources are fetched again while the same Agent resource is still served from its cache');
  const cookies = await app.evaluate(async ({ session }, origin) => {
    return Promise.all(['persist:desktop-browser', 'persist:desktop-browser-agent'].map(async partition =>
      (await session.fromPartition(partition).cookies.get({ url: origin, name: 'storage-fixture' })).map(cookie => cookie.value)));
  }, origin);
  assert.deepEqual(cookies, [['personal'], ['agent']]);
  await assert.rejects(page.evaluate(() => window.desktop.clearDeviceStorage('not-a-cleanup-item')));
  checks.push('native browser HTTP cache clears only its partition and preserves both cookies; unmanaged IDs rejected');

  mark('restore conversation and keyboard focus');
  await back.click();
  await expectReturned(sidebarToggle);
  await resize(390);
  await sidebarToggle.click();
  await openSettingsDialog();
  const narrowEntry = await expectStorageNavigation(en);
  await page.mouse.move(8, 8);
  await narrowEntry.focus();
  const narrowTooltip = page.locator('.app-tooltip[role="tooltip"]:popover-open').filter({ hasText: en.title });
  await narrowTooltip.waitFor();
  await settleLayout(narrowTooltip);
  const tooltipBox = await narrowTooltip.boundingBox();
  assert.ok(tooltipBox && tooltipBox.x >= 0 && tooltipBox.y >= 0
    && tooltipBox.x + tooltipBox.width <= 390 && tooltipBox.y + tooltipBox.height <= 900,
  'The narrow launch icon shows a complete Device storage tooltip on focus');
  await capture('device-storage-settings-nav-dark-390.png');
  await narrowEntry.click();
  await expectStorageFromSettings(en);
  await narrowTooltip.waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');
  await expectReturned(sidebarToggle);
  await resize(640, 540);
  await sidebarToggle.click();
  await openSettingsDialog();
  await settingsItem(en.appearance).focus();
  await page.keyboard.press('Tab');
  await settingsItem(en.title).and(page.locator(':focus')).waitFor();
  await settleLayout(settings);
  const keyboardLayout = await settingsNavigationLayout(settingsItem(en.title));
  assert.ok(keyboardLayout.scrollTop > 0 && keyboardLayout.visible, 'Tab reveals the storage launcher in the short settings rail');
  await page.keyboard.press('Enter');
  await expectStorageFromSettings(en);
  await back.click();
  await expectReturned(sidebarToggle);
  await resize(1440);
  await openSettingsDialog();
  await (await expectStorageNavigation(en)).click();
  await expectStorageFromSettings(en);
  await back.click();
  await expectReturned(settingsGear);
  assert.deepEqual(errors, []);
  assert.ok(requests.every(url => url === '/personal.bin' || url === '/agent.bin'), 'No external provider request is needed');
  checks.push('390px icon tooltip and click, plus keyboard scroll at 640x540; Back and Escape preserve the draft and restore focus');
  complete = true;
} catch (error) {
  failure = error;
  if (page && !page.isClosed()) await page.screenshot({ path: join(evidence, 'failure.png'), timeout: 5000 }).catch(() => {});
  throw error;
} finally {
  const teardown = [];
  let profileState = 'unreleased';
  try {
    if (app) await closeDesktopFixtureAndWait(app).catch(cause => {
      throw new Error(`Could not close the isolated Electron fixture using ${profile}: ${cause.message}`, { cause });
    });
    await removeTestProfile(profile);
    profileState = process.env.DESKTOP_KEEP_TEST_PROFILES === '1' ? 'retained by request' : 'removed';
    if (profileState === 'removed') assert.equal(await exists(profile), false, `Fixture profile remains at ${profile}`);
  } catch (error) { teardown.push(error); }
  try {
    if (server.listening) {
      server.closeAllConnections();
      await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
    }
  } catch (error) { teardown.push(error); }
  await writeFile(join(evidence, 'acceptance.json'), `${JSON.stringify({
    complete: complete && teardown.length === 0, appVersion, phase, checks, layouts, screenshots, pageErrors: errors, profileState,
    failure: failure?.message, teardownErrors: teardown.map(error => error.message),
    scope: 'Isolated Electron user profile and loopback HTTP cache. No live user data or installer changes.',
  }, null, 2)}\n`);
  if (teardown.length) throw new AggregateError(failure ? [failure, ...teardown] : teardown, 'Device storage fixture teardown failed');
}
console.log(`PASS device storage: ${checks.length} groups; evidence: ${evidence}`);
