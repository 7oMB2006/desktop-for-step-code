import { launchDesktopAcceptance, requireVisibleDesktop } from './desktop-acceptance.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron as electron } from 'playwright';
import { readReceipts } from '../electron/plugin-files.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';
import { verifyRightRail } from './right-rail-customization-acceptance.mjs';
import { settleLayout } from './settle-layout.mjs';
import { verifyTextWorkbench } from './text-workbench-frontend-acceptance.mjs';

const id = 'dfsc-frontend-acceptance';
const name = 'Frontend Task Fixture';
const marketName = 'frontend-fixture-market';
const withUpdate = process.argv.includes('--with-update');
const withTextWorkbench = process.argv.includes('--text-workbench');
const withFloating = process.argv.includes('--floating');
const withActivity = new URL(import.meta.url).searchParams.has('activity');
const withRightRail = process.argv.includes('--right-rail');
const withRightRailUpdate = process.argv.includes('--right-rail-update');
const windows = process.platform === 'win32';
assert.ok([withUpdate, withTextWorkbench, withFloating, withActivity, withRightRail, withRightRailUpdate].filter(Boolean).length <= 1,
  'Run --with-update, --text-workbench, --floating, --right-rail, and --right-rail-update separately.');
assert.ok(!withFloating || windows, '--floating requires an interactive Windows desktop.');
const checkFloating = windows && (withFloating || withUpdate);
if (checkFloating) requireVisibleDesktop('Native floating window shape, visibility and z-order');
const profile = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-frontend-acceptance-')));
const market = join(profile, marketName);
const source = join(market, id);
const runtime = join(profile, 'step-runtime');
const sessions = join(runtime, 'sessions');
const sessionIds = ['frontend-owner-a', 'frontend-owner-b'];
const desktopRoot = fileURLToPath(new URL('../', import.meta.url));
const roverExample = fileURLToPath(new URL('../../examples/community/desktop-companion/', import.meta.url));
const iconAsset = new URL('../../examples/community/text-workbench/plugins/text-workbench/assets/icon.png', import.meta.url);
const iconPath = 'assets/icon.png';
const output = resolve(process.env.DESKTOP_VERIFY_OUTPUT ?? join(desktopRoot,
  withRightRail ? 'output/playwright/right-rail-customization'
    : withRightRailUpdate ? 'output/playwright/right-rail-update'
    : withTextWorkbench ? 'output/playwright/text-workbench-frontend'
    : withFloating ? 'output/playwright/plugin-frontends-floating' : withActivity ? 'output/playwright/plugin-activity' : 'output/playwright/plugin-frontends'));
const manifest = {
  id, name, version: '1.0.0', description: 'Frontend-only test plugin. No MCP or network service.',
  skills: [], agents: [], commands: [], mcpServers: {},
  ...(withRightRailUpdate ? { icon: iconPath } : {}),
};
const notes = { id: 'notes', title: 'Task notes', entry: 'frontend/notes.html', surfaces: ['sidebar'] };
const fixture = {
  schemaVersion: 1,
  frontends: [
    { id: 'tasks', title: 'Task workbench', entry: 'frontend/a.html', surfaces: ['sidebar', 'window'],
      ...(withActivity && { host: { version: 1, permissions: ['agent.activity', 'frontend.open', 'frontend.channel'] } }) },
    ...(withActivity ? [{ id: 'details', title: 'Details', entry: 'frontend/b.html', surfaces: ['window'] }] : []),
    { id: 'progress', title: 'Task progress', entry: withActivity ? 'frontend/progress.html' : 'frontend/b.html', surfaces: ['floating'],
      ...(withActivity && { host: { version: 1, permissions: ['agent.follow', 'agent.sessions', 'frontend.channel'] } }),
      floating: { width: 180, height: 128, movable: true, alwaysOnTop: true, shaped: true } },
    ...(withRightRailUpdate ? [notes] : []),
  ],
};
const json = (path, value) => writeFile(path, JSON.stringify(value));
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const git = (...args) => execFileSync('git', ['-C', market, ...args], { windowsHide: true, timeout: 30000 });
function publish(version) {
  git('add', '--all');
  git('-c', 'user.name=Verification Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '-qm', `Publish fixture ${version}`);
}
const taskPage = (title, mode, version = manifest.version) => `<!doctype html>
<html lang="en" data-fixture-version="${version}"><head><meta charset="utf-8"><title>${title}</title>
<link rel="stylesheet" href="task.css"><script src="task.js" defer></script></head>
<body class="${mode}"><main id="task-card"><h1>${title}</h1>
<button type="button" id="advance">Advance task</button><output id="task-count">0</output></main></body></html>`;

async function prepareFixture() {
  for (const directory of [join(market, '.step-plugin'), join(source, 'frontend')]) {
    await mkdir(directory, { recursive: true });
  }
  await json(join(market, '.step-plugin', 'marketplace.json'), {
    name: marketName, plugins: [{ name: id, source: `./${id}`, description: 'Local frontend acceptance fixture' }],
  });
  await json(join(source, 'step.plugin.json'), manifest);
  await json(join(source, 'dfsc.plugin.json'), fixture);
  await writeFile(join(source, 'frontend/a.html'), taskPage('Task workbench', 'workbench'));
  await writeFile(join(source, 'frontend/b.html'), taskPage('Task progress', 'floating'));
  if (withActivity) await writeFile(join(source, 'frontend/progress.html'), taskPage('Progress', 'floating'));
  if (withRightRailUpdate) {
    await writeFile(join(source, notes.entry), taskPage(notes.title, 'workbench'));
    await mkdir(join(source, 'assets'));
    // Retain the PNG header and dimensions; the renderer must handle actual decode failure.
    await writeFile(join(source, iconPath), (await readFile(iconAsset)).subarray(0, 33));
  }
  await writeFile(join(source, 'frontend/task.js'), `
    const output = document.querySelector('#task-count');
    document.querySelector('#advance').addEventListener('click', () => {
      output.textContent = String(Number(output.textContent) + 1);
    });`);
  await writeFile(join(source, 'frontend/task.css'), `
    html, body { margin: 0; background: transparent; font: 14px system-ui; }
    main { box-sizing: border-box; padding: 10px; background: #205968; color: white; }
    h1 { font-size: 16px; margin: 0 0 8px; }
    button { font: inherit; }
    output { margin-left: 5px; }
    .workbench main { margin: 12px; }
    .floating main { position: absolute; left: 18px; top: 18px; width: 144px; height: 92px; }`);
  if (withUpdate || withRightRailUpdate) {
    await writeFile(join(market, '.gitattributes'), '* -text\n');
    git('init', '-q', '--initial-branch=main');
    publish(manifest.version);
  }
}

async function prepareProfile() {
  await mkdir(sessions, { recursive: true });
  await mkdir(output, { recursive: true });
  await json(join(profile, 'preferences.json'), { language: 'en', theme: 'light', workspaces: [], autoCheckUpdates: false });
  await writeFile(join(runtime, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\n[telemetry]\nenabled = false\n');
  await json(join(runtime, 'models.json'), { providers: { fixture: {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'fixture-only',
    models: [{ id: 'fixture', name: 'Offline fixture', contextWindow: 32768, maxTokens: 1024 }],
  } } });
  const timestamp = new Date().toISOString();
  for (const id of sessionIds) {
    const records = [
      { type: 'session', version: 3, id, cwd: profile, timestamp },
      { type: 'message', id: 'message-1', parentId: null, timestamp,
        message: { role: 'user', content: [{ type: 'text', text: id }], timestamp: Date.parse(timestamp) } },
    ];
    await writeFile(join(sessions, `${id}.jsonl`), records.map(record => JSON.stringify(record)).join('\n') + '\n');
  }
}

async function until(label, check) {
  const deadline = Date.now() + 20000;
  do {
    const result = await check();
    if (result) return result;
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

const errors = [];
const observed = new WeakSet();
function observe(page) {
  if (!observed.has(page)) {
    observed.add(page);
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => errors.push(error.message));
  }
  return page;
}

let desktop, main, ref, failure;
async function boot() {
  const executablePath = process.env.DESKTOP_VERIFY_EXE
    ? await realpath(process.env.DESKTOP_VERIFY_EXE) : undefined;
  const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'DESKTOP_DEV_URL', 'STEP_API_KEY', 'STEPFUN_API_KEY', 'DFSC_STEP_PLAN_API_KEY']) {
    delete env[key];
  }
  desktop = await launchDesktopAcceptance(electron, {
    ...(executablePath ? { executablePath } : { args: [resolve(process.env.DESKTOP_VERIFY_MAIN ?? desktopRoot)] }),
    ...(process.env.DESKTOP_VERIFY_CWD ? { cwd: process.env.DESKTOP_VERIFY_CWD } : {}),
    env, timeout: 60000,
  });
  main = observe(await desktop.firstWindow());
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')).then(realpath), profile,
    'Verify only the isolated fixture profile');
  if (checkFloating) {
    // Observe accepted native shape changes without replacing Electron's behavior.
    const canShape = await desktop.evaluate(({ app, BrowserWindow }) => {
      const setShape = BrowserWindow.prototype.setShape;
      if (typeof setShape !== 'function') return false;
      globalThis.fixtureNativeStarts = new Map();
      app.on('browser-window-created', (_event, window) => {
        window.once('show', () => globalThis.fixtureNativeStarts.set(window.id, window.getBounds()));
      });
      globalThis.fixtureNativeShapes = new Map();
      BrowserWindow.prototype.setShape = function (rectangles) {
        const result = Reflect.apply(setShape, this, [rectangles]);
        globalThis.fixtureNativeShapes.set(this.id, rectangles);
        return result;
      };
      return true;
    });
    assert.ok(canShape, 'Windows Electron must expose setShape for this acceptance');
  }
  await main.getByRole('button', { name: 'Plugin marketplace', exact: true }).waitFor();
  await until('a proposal owning the browser right panel', () =>
    main.evaluate(async () => Boolean((await window.desktop.browserList()).owner)));
  if (await desktop.evaluate(() => process.env.DESKTOP_ACCEPTANCE_MODE !== 'background')) {
    const fixtureWindow = await desktop.browserWindow(main);
    await fixtureWindow.evaluate(window => {
      if (window.isFocusable()) throw new Error('Frontend fixture window must not take focus');
      if (process.platform === 'win32') window.setSkipTaskbar(true);
      window.showInactive();
    });
    await until('the isolated native panel fixture to be visible without focus', () =>
      fixtureWindow.evaluate(window => window.isVisible() && !window.isFocused()));
  }
}

const marketplaceButton = () => main.getByRole('button', { name: 'Plugin marketplace', exact: true });
const frontendsTab = () => main.getByRole('tab', { name: 'Frontends', exact: true });
const browserSnapshot = () => main.evaluate(() => window.desktop.browserList());
const browserSelection = ({ owner, activeId, tabs }) => ({
  owner, activeId, tabs: tabs.map(({ id, url }) => [id, url]),
});
const detailHeading = (pluginName = name) => main.locator('.pc-plugin-header')
  .getByRole('heading', { name: pluginName, exact: true, level: 2 });
const getRef = (pluginId = id) => main.evaluate(async id => (await window.desktop.capabilityCatalog())
  .plugins.find(plugin => plugin.id === id)?.package, pluginId);
const control = (input, packageRef = ref) =>
  main.evaluate(input => window.desktop.pluginFrontend(input), { ref: packageRef, ...input });
const list = packageRef => control({ action: 'list' }, packageRef);

async function showFrontends(pluginName = name) {
  if (!await detailHeading(pluginName).isVisible()) {
    if (!await main.getByRole('tab', { name: /^Installed/ }).isVisible()) {
      const back = main.getByRole('button', { name: 'All plugins', exact: true });
      if (await back.isVisible()) await back.click();
      else await marketplaceButton().click();
    }
    if (!await detailHeading(pluginName).isVisible()) {
      await main.getByRole('tab', { name: /^Installed/ }).click();
      await main.getByRole('button', { name: `Read ${pluginName} guide`, exact: true }).click();
    }
  }
  await frontendsTab().click();
}

async function install({ location, marketplace, pluginId, pluginName }) {
  const markets = main.getByRole('tab', { name: 'Marketplaces', exact: true });
  if (!await markets.isVisible()) {
    const back = main.getByRole('button', { name: 'All plugins', exact: true });
    if (await back.isVisible()) await back.click();
    else await marketplaceButton().click();
  }
  if (location) {
    await markets.click();
    await main.getByRole('button', { name: 'Add marketplace', exact: true }).click();
    await main.getByRole('textbox', { name: 'Marketplace source', exact: true }).fill(location);
    await main.locator('.pc-source-form').getByRole('button', { name: 'Add', exact: true }).click();
    await main.locator('.pc-source-form').waitFor({ state: 'detached' });
  }
  await main.getByRole('tab', { name: 'Discover', exact: true }).click();
  await main.getByRole('searchbox', { name: 'Search plugins', exact: true }).fill(pluginId);
  await main.locator('.pc-plugin-row').filter({ hasText: pluginName })
    .getByRole('button', { name: 'Install', exact: true }).click();
  const confirmation = main.getByRole('dialog', { name: `Install ${pluginName}?`, exact: true });
  await confirmation.getByText(`Marketplace: ${marketplace}`, { exact: false }).waitFor();
  await confirmation.getByRole('button', { name: 'Install plugin', exact: true }).click();
  await detailHeading(pluginName).waitFor();
  const installed = await getRef(pluginId);
  assert.equal(installed?.provenance, 'recorded', 'The normal installation flow creates provenance');
  assert.ok(installed?.ref);
  return installed.ref;
}

function isEntry(page, file) {
  if (page.isClosed()) return false;
  try { return new URL(page.url()).pathname.endsWith(`/${file}`); }
  catch { return false; }
}

async function open(surface, previous = []) {
  const openLabel = { sidebar: 'Open in right panel', window: 'Open in window', floating: 'Open desktop window' };
  const file = surface === 'floating' ? 'b.html' : 'a.html';
  await showFrontends();
  await main.getByRole('button', { name: openLabel[surface], exact: true }).click();
  const page = observe(await until(`${surface} native guest`, () =>
    desktop.windows().find(candidate => !previous.includes(candidate) && isEntry(candidate, file))));
  await page.getByRole('heading', { name: surface === 'floating' ? 'Task progress' : 'Task workbench', exact: true }).waitFor();
  if (surface === 'sidebar') await main.locator('#plugin-sidebar-panel').waitFor();
  return page;
}

async function verifyBridge(page) {
  assert.deepEqual(await page.evaluate(() => ({
    require: typeof globalThis.require, process: typeof globalThis.process,
    desktop: typeof globalThis.desktop, ipcRenderer: typeof globalThis.ipcRenderer,
    host: typeof globalThis.dfscHost,
    methods: Object.keys(globalThis.dfscFrontend ?? {}).sort(),
  })), {
    require: 'undefined', process: 'undefined', desktop: 'undefined', ipcRenderer: 'undefined', host: 'undefined',
    methods: ['close', 'getWindow', 'moveTo', 'setInputShape'],
  });
  const nativeDialogsDisabled = await desktop.evaluate(({ webContents }, url) =>
    webContents.getAllWebContents().find(contents => contents.getURL() === url)
      ?.getLastWebPreferences().disableDialogs, page.url());
  assert.equal(nativeDialogsDisabled, true, 'A bundled page must not open a native modal');
  // Read the policy-filtered configuration without starting ICE gathering.
  const iceServers = await page.evaluate(() => {
    const connection = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:9' }] });
    try { return connection.getConfiguration().iceServers; }
    finally { connection.close(); }
  });
  assert.deepEqual(iceServers, [], 'The offline guest must not retain a STUN server configuration');
}

const captureWindow = handle => handle.evaluate(async window =>
  (await window.webContents.capturePage(undefined, { stayHidden: true })).toPNG().toString('base64'));

async function captureFloating(handle, file, contentPoint) {
  const png = await captureWindow(handle);
  const pixels = await main.evaluate(async ({ png, contentPoint: [x, y] }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return {
      empty: ctx.getImageData(1, 1, 1, 1).data[3],
      content: ctx.getImageData(Math.floor(image.width * x), Math.floor(image.height * y), 1, 1).data[3],
    };
  }, { png, contentPoint });
  assert.ok(pixels.empty < 16 && pixels.content > 240,
    `Captured guest must contain transparent and painted pixels: ${JSON.stringify(pixels)}`);
  await writeFile(join(output, file), Buffer.from(png, 'base64'));
}

async function verifyFloating(page, ordinaryWindow, ordinaryBounds) {
  const handle = await desktop.browserWindow(page);
  await until('the floating native window to finish opening', () => handle.evaluate(window => window.isVisible()));
  const native = await handle.evaluate(window => ({
    id: window.id, bounds: window.getBounds(), content: window.getContentBounds(),
    topmost: window.isAlwaysOnTop(), focusable: window.isFocusable(), resizable: window.isResizable(),
  }));
  assert.equal(native.topmost, true);
  assert.equal(native.focusable, false, 'A floating frontend must not take keyboard focus');
  assert.equal(native.resizable, false, 'The requested floating size belongs to the host');
  assert.deepEqual(native.bounds, native.content, 'The floating guest has no native frame');
  assert.deepEqual({ width: native.bounds.width, height: native.bounds.height }, { width: 180, height: 128 });
  const placement = await page.evaluate(() => window.dfscFrontend.getWindow());
  assert.deepEqual(placement.bounds, native.bounds);
  const area = placement.workAreas.find(area => area.width > native.bounds.width + 80 && area.height > native.bounds.height + 80);
  assert.ok(area, 'The fixture needs a display work area large enough to move the native window');
  for (const fraction of [0.25, 0.65]) {
    const target = {
      x: area.x + Math.round((area.width - native.bounds.width) * fraction),
      y: area.y + Math.round((area.height - native.bounds.height) * fraction),
    };
    await page.evaluate(({ x, y }) => { window.dfscFrontend.moveTo(x, y); }, target);
    await until(`native position ${target.x},${target.y}`, async () => {
      const { x, y } = await handle.evaluate(window => window.getBounds());
      return Math.abs(x - target.x) <= 1 && Math.abs(y - target.y) <= 1;
    });
  }
  const shape = await page.locator('#task-card').evaluate(card => {
    const { x, y, width, height } = card.getBoundingClientRect();
    const shape = [{ x, y, width, height }];
    window.dfscFrontend.setInputShape(shape);
    return shape;
  });
  await until('the shape to reach the native window', () => desktop.evaluate((_electron, { id, shape }) =>
    JSON.stringify(globalThis.fixtureNativeShapes.get(id)) === JSON.stringify(shape), { id: native.id, shape }));
  await captureFloating(handle, 'floating-guest.png', [0.75, 0.55]);
  assert.deepEqual(await ordinaryWindow.evaluate(window => window.getBounds()), ordinaryBounds,
    'The floating guest moves only its own native window');
}

const assertClosed = (...pages) => until('native guests to be destroyed', () => pages.every(page => page.isClosed()));
const visibleSidebar = (mainWindow, sidebar) => mainWindow.evaluate((window, url) =>
  window.contentView.children.some(view => view.webContents?.getURL() === url && view.getVisible()
    && view.getBounds().width > 0 && view.getBounds().height > 0), sidebar.url());

async function selectSession(id) {
  const row = main.locator(`[data-reorder-kind="session"][data-reorder-id="${id}"]`);
  await row.locator('button').first().click();
  await main.waitForFunction(id => document.querySelector('.session-row.selected')?.dataset.reorderId === id
    && document.querySelector('.new-chat')?.disabled === false
    && !document.querySelector('.composer-wrap.session-navigation-pending'), id);
  return until(`browser owner session:${id}`, async () => {
    const snapshot = await browserSnapshot();
    return snapshot.owner === `session:${id}` ? snapshot : undefined;
  });
}

async function verifySidebarOwners(mainWindow) {
  const [first, second] = sessionIds;
  const ownerA = await selectSession(first);
  const browserA = await main.evaluate(context => window.desktop.browserCreate(undefined, context), ownerA.context);
  assert.ok(browserA.activeId, 'A has an independent browser selection');
  const a = await open('sidebar');
  await until('A to show its native sidebar', () => visibleSidebar(mainWindow, a));
  const [runA] = await list();
  assert.deepEqual(browserSelection(await browserSnapshot()), browserSelection(browserA),
    'A native plugin sidebar never changes the browser selection or creates a browser tab');
  assert.equal(runA.surface, 'sidebar');
  const ownerB = await selectSession(second);
  assert.notEqual(ownerA.owner, ownerB.owner);
  assert.ok(!ownerB.tabs.some(tab => tab.id === browserA.activeId), 'A tabs do not appear in B');
  const browserB = await main.evaluate(context => window.desktop.browserCreate(undefined, context), ownerB.context);
  assert.ok(browserB.activeId, 'B has an independent browser selection');
  const b = await open('sidebar', [a]);
  await until('B to show its own native sidebar', () => visibleSidebar(mainWindow, b));
  assert.equal(await visibleSidebar(mainWindow, a), false);
  assert.deepEqual(browserSelection(await browserSnapshot()), browserSelection(browserB));
  const runs = await list();
  assert.equal(runs.length, 2);
  const runB = runs.find(run => run.id !== runA.id);
  assert.equal(runB?.surface, 'sidebar', 'The same entry has a live instance for each owner');
  await b.getByRole('button', { name: 'Advance task', exact: true }).click();
  assert.equal(await b.locator('#task-count').textContent(), '1');

  // Use the same host Close action as the plugin detail without hiding B's right panel.
  await control({ action: 'close', id: runA.id });
  await assertClosed(a);
  assert.deepEqual(browserSelection(await browserSnapshot()), browserSelection(browserB),
    'Closing a plugin in A must not change any browser tabs or the active selection in B');
  assert.equal(await visibleSidebar(mainWindow, b), true, 'B keeps its actual visible native view');
  assert.equal(await b.locator('#task-count').textContent(), '1', 'B keeps its live DOM state');
  assert.deepEqual(await list(), [runB]);

  const returned = await selectSession(first);
  assert.deepEqual(browserSelection(returned), browserSelection(browserA),
    'A retains its browser independently of its closed plugin sidebar');
  await main.evaluate(({ id, context }) => window.desktop.browserClose(id, context),
    { id: browserA.activeId, context: returned.context });
  const returnedB = await selectSession(second);
  await main.evaluate(({ id, context }) => window.desktop.browserClose(id, context),
    { id: browserB.activeId, context: returnedB.context });
  await control({ action: 'close', id: runB.id });
  await assertClosed(b);
  assert.deepEqual(await list(), []);
  console.log('Verified closing an inactive chat sidebar preserves the other chat selection and native view.');
}

async function verifyInstalledUpdate(guests, { iconPng } = {}) {
  const version = '2.0.0', title = 'Task workbench v2';
  const previous = await getRef();
  assert.equal(previous?.ref, ref);
  const receipt = async () => (await readReceipts(runtime)).installations.find(item => item.id === id);
  const oldReceipt = await receipt();
  assert.ok(oldReceipt?.instance);
  const updatedManifest = { ...manifest, version };
  if (iconPng) {
    updatedManifest.icon = iconPath;
    await mkdir(join(source, 'assets'), { recursive: true });
    await writeFile(join(source, updatedManifest.icon), iconPng);
  }
  await json(join(source, 'step.plugin.json'), updatedManifest);
  const updated = { ...fixture, frontends: fixture.frontends.map(entry => entry.id === 'tasks' ? { ...entry, title } : entry) };
  await json(join(source, 'dfsc.plugin.json'), updated);
  await writeFile(join(source, updated.frontends[0].entry), taskPage('Task workbench', 'workbench', version));
  if (withRightRailUpdate) await writeFile(join(source, notes.entry), taskPage(notes.title, 'workbench', version));
  publish(version);
  await showFrontends();
  await main.getByRole('button', { name: 'All plugins', exact: true }).click();
  await main.getByRole('tab', { name: /^Installed/ }).click();
  await main.getByRole('button', { name: 'Check plugin updates', exact: true }).click();
  await main.getByRole('button', { name: `Update ${name} to v${version}`, exact: true }).click();
  await main.waitForFunction(({ name, version }) => [...document.querySelectorAll('.pc-plugin-row')].some(row =>
    row.querySelector('.pc-card-open strong')?.textContent === name
    && row.querySelector('.pc-card-version')?.firstChild?.textContent === `v${version}`), { name, version });
  await assertClosed(...guests);
  const next = await getRef();
  assert.ok(next?.ref && next.ref !== previous.ref, 'Replacing the installed package invalidates its old reference');
  assert.equal((await receipt())?.instance, oldReceipt.instance, 'The original receipt still owns the updated install');
  assert.deepEqual(JSON.parse(await readFile(join(runtime, 'plugins', id, 'dfsc.plugin.json'), 'utf8')), updated);
  await assert.rejects(control({ action: 'open', entry: 'tasks', surface: 'window' }), /capability:stale/,
    'An outdated package reference must not reopen the previous guest');
  ref = next.ref;
  assert.deepEqual(await list(), [], 'Updating must not spontaneously open the new frontend');
  await showFrontends();
  await main.getByRole('heading', { name: title, exact: true }).waitFor();
  console.log('Verified real marketplace replacement closes old guests, invalidates the old ref, and exposes v2 without auto-open.');
  return { version, title, installationId: oldReceipt.instance };
}

async function captureFrontendPanel() {
  const entries = main.locator('.pc-frontend-list');
  const handle = await desktop.browserWindow(main);
  const original = await handle.evaluate(window => window.getBounds());
  await settleLayout(entries);
  assert.equal(await main.locator('.pc-detail-footer').isVisible(), false,
    'Opening a packaged frontend does not display the session configuration footer');
  const capture = async file => {
    const png = Buffer.from(await captureWindow(handle), 'base64');
    assert.ok(png.length > 500, 'The native panel capture must contain a rendered frame');
    await writeFile(join(output, file), png);
  };
  await capture('frontends-desktop.png');
  try {
    await handle.evaluate(window => window.setContentSize(680, window.getContentSize()[1]));
    await main.waitForFunction(() => Math.abs(innerWidth - 680) <= 1);
    await settleLayout(entries);
    const overflow = await entries.evaluate(section => {
      const panel = section.getBoundingClientRect();
      const scrollport = section.closest('.pc-detail-scroll').getBoundingClientRect();
      const left = Math.max(0, panel.left, scrollport.left);
      const right = Math.min(innerWidth, panel.right, scrollport.right);
      return [...section.querySelectorAll('h3, h4, strong, p, button')].flatMap(element => {
        const box = element.getBoundingClientRect();
        const label = document.createRange();
        label.selectNodeContents(element);
        const outside = box.left < left - 1 || box.right > right + 1
          || [...label.getClientRects()].some(rect => rect.width > 0
            && (rect.left < box.left - 1 || rect.right > box.right + 1));
        return outside ? [element.getAttribute('aria-label') ?? element.textContent] : [];
      });
    });
    await capture('frontends-680.png');
    assert.deepEqual(overflow, [], 'At 680px, frontend labels and buttons fit horizontally');
  } finally {
    await handle.evaluate((window, bounds) => window.setBounds(bounds), original);
    await settleLayout(entries);
  }
}

async function verifyRover() {
  const location = join(profile, 'rover-market');
  await cp(roverExample, location, { recursive: true });
  const market = await readJson(join(location, '.step-plugin', 'marketplace.json'));
  const entry = market.plugins.find(item => item.name === 'desktop-companion');
  assert.ok(entry);
  const manifest = await readJson(join(location, entry.source, 'step.plugin.json'));
  const roverRef = await install({ location, marketplace: market.name, pluginId: manifest.id, pluginName: manifest.name });
  assert.ok(roverRef);
  assert.deepEqual(await list(roverRef), [], 'The rover must not roam merely because it was installed');
  await showFrontends(manifest.name);
  await main.getByRole('button', { name: 'Open desktop window', exact: true }).click();
  const rover = observe(await until('installed rover window', () =>
    desktop.windows().find(candidate => isEntry(candidate, 'companion.html'))));
  await rover.emulateMedia({ reducedMotion: 'no-preference' });
  await verifyBridge(rover);
  assert.equal(await rover.locator('#rover img').evaluate(async image => {
    await image.decode();
    return image.naturalWidth > 0 && new URL(image.currentSrc).pathname.endsWith('/rover.svg');
  }), true, 'The installed rover renders its packaged relative SVG');
  const handle = await desktop.browserWindow(rover);
  const nativeId = await handle.evaluate(window => window.id);
  const home = await desktop.evaluate((_electron, id) => globalThis.fixtureNativeStarts.get(id), nativeId);
  assert.ok(home, 'Observe the first shown native bounds before the rover script moves it');
  const bounds = () => handle.evaluate(window => window.getBounds());
  const { workAreas } = await rover.evaluate(() => window.dfscFrontend.getWindow());
  const area = workAreas.find(area => home.x >= area.x && home.y >= area.y
    && home.x + home.width <= area.x + area.width && home.y + home.height <= area.y + area.height);
  assert.ok(area, 'The first shown rover fits on a display');
  const park = { x: area.x + area.width - home.width - 10, y: area.y + area.height - home.height - 10 };
  const moved = await until('autonomous native rover movement', async () => {
    const current = await bounds();
    return Math.hypot(current.x - home.x, current.y - home.y) >= 32 ? current : undefined;
  });
  const open = await list(roverRef);
  assert.equal(open.length, 1);
  assert.equal(open[0].entry, 'companion');
  const find = main.getByRole('button', { name: 'Find desktop window', exact: true });
  let afterFind;
  await find.click();
  await until(`rover to return to its first shown position ${JSON.stringify(home)} after roaming to ${JSON.stringify(moved)}`, async () => {
    const current = await bounds();
    afterFind ??= current;
    return Math.hypot(current.x - home.x, current.y - home.y) <= 1;
  }).catch(error => { throw new Error(`${error.message}; first bounds after Find ${JSON.stringify(afterFind)}`, { cause: error }); });
  // Park immediately after Find to exercise the sample's retry through the host's brief hold.
  await rover.locator('#dock').click();
  await rover.locator('#toggle[data-running="false"]').waitFor({ timeout: 3000 });
  try {
    await until(`rover to park at ${JSON.stringify(park)}`, async () => {
      const current = await bounds();
      return Math.hypot(current.x - park.x, current.y - park.y) < 2;
    });
  } catch (error) {
    throw new Error(`${error.message}; current bounds ${JSON.stringify(await bounds())}`, { cause: error });
  }
  assert.deepEqual(await list(roverRef), open, 'Find preserves the running plugin window instance');
  assert.equal(await handle.evaluate(window => window.id), nativeId, 'The same native window returned home');
  assert.equal(desktop.windows().filter(candidate => isEntry(candidate, 'companion.html')).length, 1);
  await captureFloating(handle, 'desktop-rover.png', [0.5, 0.38]);
  await captureFrontendPanel();
  await main.getByRole('button', { name: 'Close desktop window', exact: true }).click();
  await assertClosed(rover);
  assert.deepEqual(await list(roverRef), []);
  console.log('Verified packaged rover SVG, native roaming from', home, 'to', moved, 'same-window Find, and Park at', park);
  return { home, moved, park };
}

const verifyWorkbench = () => verifyTextWorkbench({
  desktop, main, profile, runtime, output, observe, until, install, getRef, showFrontends,
  list, control, verifyBridge, visibleSidebar, assertClosed,
});

const verifyRail = () => verifyRightRail({
  desktop, main, profile, output, sessionIds, install, getRef, list, showFrontends, selectSession, visibleSidebar, observe, until,
  relaunch: async () => {
    await closeDesktopFixtureAndWait(desktop);
    desktop = undefined;
    await boot();
    return main;
  },
});

async function confirmFixtureRemoval() {
  await main.locator('.pc-detail-scroll').getByRole('button', { name: 'Uninstall plugin', exact: true }).click();
  const dialog = main.getByRole('dialog', { name: 'Uninstall plugin', exact: true });
  await dialog.getByText('Confirm plugin removal', { exact: true }).waitFor();
  return dialog;
}

async function verifyRightRailUpdate() {
  ref = await install({ location: pathToFileURL(market).href, marketplace: marketName, pluginId: id, pluginName: name });
  const installed = await getRef();
  assert.ok(installed?.installationId);
  const entry = fixture.frontends[0];
  const keys = [entry, notes].map(item => `plugin:${installed.installationId}:${item.id}`);
  const preferences = join(profile, 'preferences.json');
  const pinOrder = async () => (await readJson(preferences)).rightRail?.order;
  const first = sessionIds[0];
  await selectSession(first);
  const nav = main.getByRole('navigation', { name: 'Right tools', exact: true });
  const pin = title => nav.getByRole('button', { name: title, exact: true });
  const config = main.getByRole('dialog', { name: 'Configure right rail', exact: true });
  const pinOptions = title => ({ name: `Pin ${title}`, exact: true });
  const rowIcon = title => config.getByRole('listitem').filter({ has: main.getByRole('checkbox', pinOptions(title)) })
    .locator('.right-rail-entry-icon');
  const closeConfig = async () => {
    await main.keyboard.press('Escape');
    await config.waitFor({ state: 'hidden' });
  };
  const assertFallback = async locator => {
    await locator.locator('svg.lucide-plug').waitFor();
    assert.equal(await locator.locator('img').count(), 0, 'An undecodable PNG must not leave a broken image');
  };
  const assertImage = async (locator, bytes) => {
    const icon = await locator.locator('img').evaluate(async image => {
      await image.decode();
      return { src: image.currentSrc, width: image.naturalWidth, height: image.naturalHeight };
    });
    assert.equal(icon.src, `data:image/png;base64,${bytes.toString('base64')}`,
      'The shortcut uses the verified package PNG bytes');
    assert.ok(icon.width > 0 && icon.height > 0, 'The shortcut PNG decodes successfully');
  };
  const pluginPanel = main.locator('#plugin-sidebar-panel');
  const mainWindow = await desktop.browserWindow(main);
  const openPin = async ({ title, entry: file }, version) => {
    await pin(title).click();
    await nav.getByRole('button', { name: title, exact: true, pressed: true }).waitFor();
    await pluginPanel.getByRole('heading', { name: title, exact: true }).waitFor();
    const guest = observe(await until(`v${version} pinned guest`, () =>
      desktop.windows().find(page => page.url().startsWith('dfsc-frontend:') && isEntry(page, file))));
    await until(`v${version} visible native pin`, () => visibleSidebar(mainWindow, guest));
    assert.equal(await guest.locator('html').getAttribute('data-fixture-version'), version);
    return guest;
  };

  for (const { title } of [entry, notes])
    assert.equal(await pin(title).count(), 0, 'Installing v1 does not pin an entry');
  await pin('Configure right rail').click();
  for (const { title } of [entry, notes]) {
    await config.getByRole('checkbox', pinOptions(title)).check();
    await assertFallback(rowIcon(title));
  }
  await closeConfig();
  const order = await until('both pinned entries to persist', async () => {
    const order = await pinOrder();
    return keys.every(key => order?.includes(key)) ? order : undefined;
  });
  for (const { title } of [entry, notes]) await assertFallback(pin(title));
  const previous = await openPin(entry, manifest.version);
  await previous.getByRole('button', { name: 'Advance task', exact: true }).click();
  assert.equal(await previous.locator('#task-count').textContent(), '1');
  const [previousRun] = await list();
  assert.equal(previousRun?.entry, entry.id);

  const iconPng = await readFile(iconAsset);
  const next = await verifyInstalledUpdate([previous], { iconPng });
  assert.equal(next.installationId, installed.installationId);
  await selectSession(first);
  await pin(next.title).waitFor();
  await pin(entry.title).waitFor({ state: 'detached' });
  assert.deepEqual(await pinOrder(), order, 'Updating retains the same installation, pin identities and order');
  await pin('Configure right rail').click();
  for (const title of [next.title, notes.title]) {
    await assertImage(pin(title), iconPng);
    await assertImage(rowIcon(title), iconPng);
  }
  await closeConfig();
  assert.deepEqual(await list(), [], 'The retained pins do not start either updated guest');
  await pluginPanel.waitFor({ state: 'hidden' });
  const replacement = await openPin({ ...entry, title: next.title }, next.version);
  assert.equal(await replacement.locator('#task-count').textContent(), '0', 'The replacement starts without v1 page state');
  const runs = await list();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].entry, entry.id);
  assert.equal(runs[0].surface, 'sidebar');
  assert.notEqual(runs[0].id, previousRun.id);
  const notesGuest = await openPin(notes, next.version);
  assert.equal(await notesGuest.locator('#task-count').textContent(), '0');
  assert.deepEqual((await list()).map(({ entry }) => entry).sort(), [notes.id, entry.id].sort(),
    'The two shortcuts open distinct entries');

  await showFrontends();
  const removal = await confirmFixtureRemoval();
  await removal.getByRole('button', { name: 'Uninstall plugin', exact: true }).click();
  await removal.getByText('Plugin uninstalled', { exact: true }).waitFor();
  await assertClosed(replacement, notesGuest);
  assert.equal(await getRef(), undefined);
  await removal.getByRole('button', { name: 'Close', exact: true }).click();
  await removal.waitFor({ state: 'hidden' });
  await selectSession(first);
  for (const title of [next.title, notes.title]) await pin(title).waitFor({ state: 'detached' });
  return {
    status: 'passed', marketplace: marketName, plugin: id, pins: keys,
    fromVersion: manifest.version, toVersion: next.version,
    oldInstance: previousRun.id, newInstance: runs[0].id,
    checks: [
      'both v1 pins and configuration rows fall back to Plug when the package PNG cannot decode',
      'explicit pin launched the installed v1 and changed its live state',
      'Git marketplace update preserved the installation UUID and both pin positions',
      'both retained pins and rows decode the same verified v2 package icon without opening the frontends',
      'update destroyed v1 and did not auto-launch v2',
      'the retained pins opened distinct v2 documents with fresh sidebar instances',
      'uninstall destroyed both v2 guests and removed both pins from the rail',
    ],
  };
}

async function verifyActivity() {
  ref = await install({ location: market, marketplace: marketName, pluginId: id, pluginName: name });
  await selectSession(sessionIds[0]);
  await desktop.evaluate(({ dialog }) => {
    globalThis.fixturePrompts = [];
    dialog.showMessageBox = async (_parent, options) => {
      if (options.title !== 'Plugin frontend permission') return { response: 0 };
      globalThis.fixturePrompts.push(options.message.split(' · ').at(-1));
      return { response: options.message.endsWith('agent.follow') ? 3 : 1 };
    };
  });
  const shortcut = main.locator(`[data-plugin-action="${id}:tasks"]`);
  await shortcut.click();
  const guest = observe(await until('titlebar frontend', () => desktop.windows().find(p => isEntry(p, 'a.html'))));
  await guest.locator('#advance').waitFor();
  const subscribed = await guest.evaluate(async () => {
    const id = crypto.randomUUID();
    window.events = [];
    window.dfscHost.subscribe(event => window.events.push(event));
    const answer = await window.dfscHost.invoke(id, 'agent.activity', {});
    const cancelled = await window.dfscHost.cancel(id);
    return { answer, cancelled };
  });
  assert.deepEqual(subscribed, { answer: { ok: true, value: { subscribed: true } }, cancelled: { ok: true, value: true } });
  await until('initial local activity', () => guest.evaluate(() => window.events.some(e => e.status === 'activity')));
  for (let i = 0; i < 2; i++) {
    await guest.evaluate(() => {
      window.openResult = undefined;
      document.querySelector('#advance').addEventListener('click', () => {
        window.openResult = window.dfscHost.invoke(crypto.randomUUID(), 'frontend.open', { entry: 'details', surface: 'window' });
      }, { once: true });
    });
    await guest.locator('#advance').click();
    assert.deepEqual(await guest.evaluate(() => window.openResult), { ok: true, value: { opened: true } });
  }
  assert.deepEqual((await list()).map(run => run.entry).sort(), ['details', 'tasks']);
  assert.deepEqual(await desktop.evaluate(() => globalThis.fixturePrompts), ['agent.activity', 'frontend.open', 'frontend.open']);
  if (windows) {
    await control({ action: 'open', entry: 'progress', surface: 'floating' });
    const floating = observe(await until('independent floating guest', () => desktop.windows().find(p => isEntry(p, 'progress.html'))));
    const subscribe = (page, name) => page.evaluate(async permission => {
      const id = crypto.randomUUID();
      const result = await window.dfscHost.invoke(id, permission, {});
      if (!result.ok) throw new Error(`${permission}: ${result.error}`);
      return { id, ...result.value };
    }, name);
    await floating.evaluate(() => {
      window.events = [];
      window.dfscHost.subscribe(event => window.events.push(event));
    });
    const a = await subscribe(guest, 'frontend.channel'), b = await subscribe(floating, 'frontend.channel');
    assert.deepEqual(b.peers, [a.self]);
    for (const [sender, target, receiver] of [[guest, b, floating], [floating, a, guest]]) {
      assert.deepEqual(await sender.evaluate(to => window.dfscHost.post(to, 'ping'), target.self.id), { ok: true, value: true });
      await until('authenticated peer event', () => receiver.evaluate(() => window.events.some(e => e.status === 'message' && e.text === 'ping')));
    }
    assert.equal(await floating.evaluate(() => window.dfscFrontend.setClickThrough(true)), true);
    const follow = await subscribe(floating, 'agent.follow');
    assert.equal(follow.snapshot.connected, true);
    assert.deepEqual(Object.keys(follow.snapshot).sort(), ['connected', 'state']);
    await selectSession(sessionIds[1]);
    await until('peer retired', () => floating.evaluate(() => window.events.some(e => e.status === 'left')));
    await until('original bound page retired', () => guest.isClosed());
    await control({ action: 'open', entry: 'tasks', surface: 'window' });
    const reopened = await until('reopened workbench', () => desktop.windows().find(p => isEntry(p, 'a.html')));
    const peer = await subscribe(reopened, 'frontend.channel');
    assert.deepEqual(peer.peers, [b.self]);
    await reopened.evaluate(() => { setTimeout(() => window.dfscFrontend.close(), 0); });
    await until('workbench closed independently', () => reopened.isClosed());
    await until('explicit peer exit', () => floating.evaluate(key =>
      window.events.some(e => e.status === 'left' && e.peer.id === key), peer.self.id));
    const latestFollow = () => floating.evaluate(id => window.events.findLast(e => e.id === id && e.status === 'snapshot')?.snapshot, follow.id);
    await main.locator('.new-chat').click();
    await until('floating follower sees draft after workbench closes', async () => (await latestFollow())?.connected === false);
    await selectSession(sessionIds[1]);
    await until('floating follower reconnects after workbench closes', async () => (await latestFollow())?.connected === true);
    assert.equal((await floating.evaluate(id => window.dfscHost.cancel(id), follow.id)).value, true);
    const all = await subscribe(floating, 'agent.sessions');
    assert.equal(all.snapshot.sessions.filter(s => s.active).length, 1);
    assert.ok(all.snapshot.sessions.every(s => Object.keys(s).sort().join() === 'active,key,state'));
    assert.ok(sessionIds.every(id => !JSON.stringify(all).includes(id)));
    await selectSession(sessionIds[0]);
    await until('new active session snapshot', () => floating.evaluate(id => window.events.some(e =>
      e.id === id && e.status === 'snapshot' && e.snapshot.connected), all.id));
    await floating.evaluate(id => window.dfscHost.cancel(id), all.id);
    await subscribe(floating, 'agent.follow');
    assert.equal((await desktop.evaluate(() => globalThis.fixturePrompts)).filter(p => p === 'agent.follow').length, 1);
    const rows = await main.evaluate(ref => window.desktop.pluginPermissions({ action: 'read', ref }), ref);
    assert.ok(rows.rows.some(row => row.capability === 'agent.follow' && row.decision === 'allow'));
    await main.evaluate(input => window.desktop.pluginPermissions(input), { action: 'revoke', ref, revision: rows.revision });
    await until('revoked floating guest closed', () => floating.isClosed());
    console.log('Verified hidden floating Host, peer messaging and exit, following after workbench close, anonymous states and global revocation.');
  }
  await selectSession(sessionIds[1]);
  await until('subscription page retired on session change', () => guest.isClosed());
  await control({ action: 'close-all' });
  console.log('Verified installed package shortcuts, activity consent/cancel, sibling window reuse and session invalidation.');
}

async function verifyFixture() {
  ref = await install({ location: withUpdate ? pathToFileURL(market).href : market,
    marketplace: marketName, pluginId: id, pluginName: name });
  assert.deepEqual(JSON.parse(await readFile(join(runtime, 'plugins', id, 'dfsc.plugin.json'), 'utf8')), fixture);
  const browser = await browserSnapshot();
  const before = await main.evaluate(() => window.desktop.snapshot());
  assert.deepEqual(await list(), [], 'Installation must not open any frontend');
  await assert.rejects(control({ action: 'open', entry: 'progress', surface: 'sidebar', context: browser.context }),
    'An undeclared presentation must not create a guest');

  const sidebar = await open('sidebar');
  await verifyBridge(sidebar);
  assert.equal(await sidebar.evaluate(() => window.dfscFrontend.getWindow()), null);
  const mainWindow = await desktop.browserWindow(main);
  await until('visible right panel WebContentsView', () => visibleSidebar(mainWindow, sidebar));
  assert.deepEqual(browserSelection(await browserSnapshot()), browserSelection(browser));
  await sidebar.getByRole('button', { name: 'Advance task', exact: true }).click();
  assert.equal(await sidebar.locator('#task-count').textContent(), '1', 'The installed relative script is running');

  const ordinary = await open('window', [sidebar]);
  await verifyBridge(ordinary);
  const ordinaryWindow = await desktop.browserWindow(ordinary);
  const ordinaryBounds = await ordinaryWindow.evaluate(window => window.getBounds());
  assert.deepEqual((await ordinary.evaluate(() => window.dfscFrontend.getWindow())).bounds, ordinaryBounds);
  assert.equal(await ordinaryWindow.evaluate(window => window.isAlwaysOnTop()), false);
  assert.equal(await ordinary.locator('#task-count').textContent(), '0', 'A second surface has its own running page');
  const pair = await list();
  assert.deepEqual(pair.map(item => [item.entry, item.surface]).sort(), [['tasks', 'sidebar'], ['tasks', 'window']]);
  assert.equal(new Set(pair.map(item => item.id)).size, 2);
  assert.deepEqual(await control({ action: 'open', entry: 'tasks', surface: 'window' }), pair,
    'Reopening the same entry and surface finds its already running instance');
  let floating;
  if (checkFloating) {
    floating = await open('floating');
    await verifyBridge(floating);
    await verifyFloating(floating, ordinaryWindow, ordinaryBounds);
    console.log('Verified real Windows placement, capture alpha, topmost, and native shape calls; OS-level input routing was not automated.');
  } else {
    console.log('Floating acceptance is a separate interactive Windows run (--floating).');
  }

  await ordinaryWindow.evaluate(window => window.close());
  await assertClosed(ordinary);
  assert.ok((await list()).some(item => item.surface === 'sidebar'));
  assert.equal(await sidebar.locator('#task-count').textContent(), '1', 'Closing a window does not close or reset the sidebar');
  if (floating) {
    await floating.evaluate(() => { setTimeout(() => window.dfscFrontend.close(), 50); });
    await assertClosed(floating);
  }
  const [sidebarInstance] = await list();
  assert.equal(sidebarInstance.surface, 'sidebar');
  await control({ action: 'close', id: sidebarInstance.id });
  await assertClosed(sidebar);
  assert.deepEqual(await list(), []);
  const after = await main.evaluate(() => window.desktop.snapshot());
  assert.equal(after.draftId, before.draftId);
  assert.equal(after.runtimeId, before.runtimeId, 'Opening frontends does not start or replace a conversation runtime');
  await verifySidebarOwners(mainWindow);

  const openAll = async () => {
    const side = await open('sidebar');
    const workbench = await open('window', [side]);
    return checkFloating ? [side, workbench, await open('floating')] : [side, workbench];
  };
  let guests = await openAll();
  await showFrontends();
  await main.getByRole('button', { name: 'Close all frontends', exact: true }).click();
  await assertClosed(...guests);
  assert.deepEqual(await list(), []);

  guests = await openAll();
  await closeDesktopFixtureAndWait(desktop);
  desktop = undefined;
  await assertClosed(...guests);
  await boot();
  ref = (await getRef())?.ref;
  assert.ok(ref, 'Installation survives an orderly quit');
  assert.deepEqual(await list(), [], 'Detached windows are not restored automatically');

  guests = await openAll();
  if (withUpdate) {
    await verifyInstalledUpdate(guests);
    guests = await openAll();
  }
  await showFrontends();
  let removal = await confirmFixtureRemoval();
  await removal.getByRole('button', { name: 'Cancel', exact: true }).click();
  await removal.waitFor({ state: 'hidden' });
  assert.ok(guests.every(page => !page.isClosed()), 'Cancelling removal preserves the running guests');
  removal = await confirmFixtureRemoval();
  await removal.getByRole('button', { name: 'Uninstall plugin', exact: true }).click();
  await removal.getByText('Plugin uninstalled', { exact: true }).waitFor();
  await assertClosed(...guests);
  assert.equal(await getRef(), undefined);
  await assert.rejects(readFile(join(runtime, 'plugins', id, 'step.plugin.json')), { code: 'ENOENT' });
  await assert.rejects(control({ action: 'open', entry: 'tasks', surface: 'window' }), 'An uninstalled entry cannot reopen');
  await removal.getByRole('button', { name: 'Close', exact: true }).click();
  await removal.waitFor({ state: 'hidden' });
  if (checkFloating) await verifyRover();
  console.log('Verified isolated Electron frontends, real marketplace installation, per-instance close, close-all, quit, and uninstall.');
}

let rightRailUpdateReport;
try {
  await prepareProfile();
  if (!withTextWorkbench && !withRightRail) await prepareFixture();
  await boot();
  if (withActivity) {
    await verifyActivity();
  } else if (withTextWorkbench) {
    await selectSession(sessionIds[0]);
    await verifyWorkbench();
  } else if (withRightRail) {
    await verifyRail();
  } else if (withRightRailUpdate) {
    rightRailUpdateReport = await verifyRightRailUpdate();
  } else {
    await verifyFixture();
  }
  assert.deepEqual(errors, []);
} catch (error) {
  failure = error;
  if (main && !main.isClosed()) {
    await main.screenshot({ path: join(output, 'failure.png'), timeout: 5000 }).catch(() => {});
    const alerts = await main.getByRole('alert').allTextContents().catch(() => []);
    if (alerts.length) console.error('Fixture alerts:', alerts);
  }
  throw error;
} finally {
  try {
    if (desktop) await closeDesktopFixtureAndWait(desktop);
    await removeTestProfile(profile);
  } catch (error) {
    if (!failure) throw error;
    console.error('Frontend fixture cleanup also failed:', error);
  }
}
if (rightRailUpdateReport) {
  await writeFile(join(output, 'right-rail-update-verification.json'), JSON.stringify(rightRailUpdateReport, null, 2) + '\n');
  console.log('Verified a pinned sidebar across Git marketplace update and uninstall; no floating window was opened.');
}
