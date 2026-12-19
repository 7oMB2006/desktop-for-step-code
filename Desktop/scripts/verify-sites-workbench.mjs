// The default uses synthetic records. Official modes never replace the built client.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';

const mode = process.argv[2];
if (process.argv.length > 3 || (mode && !['--official-no-key', '--official-read-only'].includes(mode)))
  throw new Error('Use no arguments, --official-no-key, or --official-read-only');
const official = Boolean(mode);
const interactive = mode === '--official-read-only';
const executablePath = process.env.DESKTOP_VERIFY_EXE;
if (executablePath && !official) throw new Error('Packaged executable verification requires an official mode');
if (official && process.env.DESKTOP_KEEP_TEST_PROFILES === '1') throw new Error('Official acceptance requires automatic test profile cleanup');
const output = resolve(process.env.DESKTOP_SITES_EVIDENCE ?? join('test-results', 'sites-workbench'));
await mkdir(output, { recursive: true });
const run = await mkdtemp(join(output, 'isolated-'));
const profile = join(run, 'profile'), runtime = join(run, 'runtime'), dist = join(run, 'dist');
const home = join(run, 'home'), project = join(run, 'Fixture Project'), projectRuntime = join(profile, 'step-runtime');
const workspaces = [project, ...(!official ? Array.from({ length: 8 }, (_, index) => join(run, `Sample Project ${index + 1}`)) : [])];
const id = '7258884454554856789';
let app, download;
try {
  await Promise.all([profile, runtime, dist, home, ...workspaces, projectRuntime].map(dir => mkdir(dir, { recursive: true })));
  await Promise.all(['Documents', 'Desktop', 'Downloads', 'AppData', 'Temp'].map(dir => mkdir(join(home, dir))));
  if (!executablePath) {
    const staged = resolve(process.env.DESKTOP_VERIFY_RUNTIME ?? 'runtime');
    const manifest = await readFile(join(staged, 'manifest.json'));
    await writeFile(join(runtime, 'manifest.json'), manifest);
    for (const name of ['node', 'step', 'remote']) await symlink(join(staged, name), join(runtime, name), 'junction');
    for (const dir of ['build', 'terminal-runtime']) await symlink(resolve(dir), join(run, dir), 'junction');
    await symlink(resolve('dist/renderer'), join(dist, 'renderer'), 'junction');
    for (const entry of await readdir(staged, { withFileTypes: true }))
      if (entry.isFile() && entry.name !== 'manifest.json') await cp(join(staged, entry.name), join(runtime, entry.name));
    for (const name of ['admin.mjs', 'steppage-config.mjs']) await cp(resolve('electron', name), join(runtime, name));
    for (const name of ['preload.cjs', 'tray-preload.cjs', 'startup-preload.cjs', 'keyless-fetch.cjs'])
      await cp(resolve('dist', name), join(dist, name));
    await writeFile(join(run, 'package.json'), JSON.stringify({
      name: 'dfsc-sites-fixture', productName: 'DFSC Sites Acceptance', main: 'dist/main.cjs',
    }));
    if (official) await cp(resolve('dist/main.cjs'), join(dist, 'main.cjs'));
    else await stageFixtureMain();
  }
  async function stageFixtureMain() {
    const production = await readFile('dist/main.cjs', 'utf8');
    const fixture = await readFile('tests/fixtures/site-workbench-mcp.mjs');
    const fixturePin = createHash('sha256').update(fixture).digest('hex');
    const officialPin = '353070e06e144ce700159b1835f36cea2674911c85334ddbb8503c69d9f87e7e';
    const officialUrl = 'https://dl.stepfun.com/steppage-mcp/p/latest/steppage-mcp.mjs';
    download = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/javascript' });
      response.end(fixture);
    });
    await new Promise(resolve => download.listen(0, '127.0.0.1', resolve));
    const testTransport = `http://127.0.0.1:${download.address().port}/steppage-mcp.mjs`;
    const faviconReader = 'read = readPreviewResource) {';
    const readIconFixture = async (url, _signal, _limit, _redirects, _localOrigin, route) => {
      if (url.origin !== 'https://example.com' || route?.origin !== url.origin) throw new Error('Unexpected favicon origin');
      if (url.pathname === '/') return { url, type: 'text/html',
        bytes: Buffer.from('<link rel="icon" href="/field-notes.svg">') };
      if (url.pathname === '/field-notes.svg') return { url, type: 'image/svg+xml',
        bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="5" fill="#216c65"/><path d="M6 17l4-10 3 6 2-3 3 7z" fill="#fff"/></svg>') };
      throw new Error('Unexpected favicon path');
    };
    assert.ok(production.includes(officialPin) && production.includes(officialUrl) && production.includes(faviconReader));
    // Only the throwaway app substitutes the downloaded MCP and favicon HTTP response.
    await writeFile(join(dist, 'main.cjs'), production.replace(officialPin, fixturePin).replace(officialUrl, testTransport)
      .replace(faviconReader, () => `read = (${readIconFixture.toString()})) {`));
  }
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'zh', theme: 'light', workspaces, workspace: project }));
  await writeFile(join(projectRuntime, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\n[telemetry]\nenabled = false\n');
  await writeFile(join(projectRuntime, 'models.json'), JSON.stringify({ providers: { fixture: {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'fixture-model',
    models: [{ id: 'fixture', name: 'Fixture model', contextWindow: 32768, maxTokens: 1024 }],
  } } }));
  const env = { ...process.env, USERPROFILE: home, APPDATA: join(home, 'AppData'), LOCALAPPDATA: join(home, 'AppData'),
    TEMP: join(home, 'Temp'), TMP: join(home, 'Temp'), DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
  if (process.platform !== 'darwin') env.HOME = home;
  for (const name of Object.keys(env)) if (/^(?:STEP|DFSC_|PI_|AI_AGENT|ELECTRON_|NODE_OPTIONS$|NODE_PATH$)/i.test(name)
    || /(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|COOKIE)$/i.test(name)
    || ['DESKTOP_STEPPAGE_BUNDLE', 'DESKTOP_DEV_URL', 'DESKTOP_TEST_STARTUP_WINDOW'].includes(name)) delete env[name];
  if (interactive) delete env.DESKTOP_TEST_NO_FOCUS;
  app = await electron.launch({ ...(executablePath ? { executablePath: resolve(executablePath) } : {}),
    args: [...(executablePath ? [] : [run]), '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
    cwd: run, env, timeout: 60000 });
  const page = await app.firstWindow();
  if (official) await verifyOfficial(app, page, interactive);
  else await verifyFixture(app, page);
} finally {
  download?.close();
  try { if (app) await closeDesktopFixtureAndWait(app); }
  finally { await removeTestProfile(run); }
}

async function verifyOfficial(app, page, interactive) {
  page.setDefaultTimeout(15000);
  const sites = page.getByRole('region', { name: '站点', exact: true });
  const entry = page.getByRole('button', { name: '站点', exact: true });
  await entry.waitFor();
  await entry.click();
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData') === process.env.DESKTOP_TEST_USER_DATA), true);
  const selection = () => page.evaluate(async () => {
    const snapshot = await window.desktop.snapshot();
    return { draftId: snapshot.draftId, runtimeId: snapshot.runtimeId, sessions: snapshot.sessions.length };
  });
  const before = await selection();
  assert.ok(before.draftId && !before.runtimeId);
  await sites.getByRole('button', { name: '安装并准备' }).click();
  await sites.getByLabel('STEPFUN_API_KEY').waitFor({ timeout: 60000 });
  const state = await page.evaluate(() => window.desktop.stepPageState());
  assert.ok(state.installed && state.status === 'ready');
  assert.deepEqual(await page.evaluate(() => window.desktop.siteList()), { ok: false, issue: 'authorization' });
  assert.deepEqual(await selection(), before);
  console.log(`Official StepPage ${state.version}: pinned preparation and no-key authorization recovery verified in Electron.`);
  if (!interactive) return;

  // Do not read the credential field, site names, URLs, or the contents of any real site.
  console.log('Enter a dedicated test key in the DFSC window. Open a published test site and wait for its live preview.');
  const visibleGuest = () => app.evaluate(({ BrowserWindow }) => {
    const owner = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/index.html'));
    const view = owner?.contentView.children.find(child => child.webContents && child.webContents !== owner.webContents
      && child.getVisible() && child.webContents.getURL().startsWith('https://'));
    if (!view) return null;
    const guest = view.webContents;
    const prefs = guest.getLastWebPreferences();
    return { id: guest.id, secure: Boolean(prefs.sandbox && prefs.contextIsolation && !prefs.preload
      && !prefs.nodeIntegration && guest.session !== owner.webContents.session) };
  });
  const preview = async (historical, excludeId) => {
    const end = Date.now() + 300000;
    while (Date.now() < end && !page.isClosed()) {
      const selected = await sites.locator('.sites-version-list button').evaluateAll(buttons =>
        buttons.findIndex(button => button.getAttribute('aria-pressed') === 'true'));
      if ((!historical && selected === 0) || (historical && selected > 0)) {
        const guest = await visibleGuest();
        if (guest && guest.id !== excludeId) {
          assert.ok(guest.secure, 'Site preview did not use isolated browser settings');
          return guest.id;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error(historical ? 'Historical preview was not verified' : 'Authorized list and live preview were not verified');
  };
  const live = await preview(false);
  console.log('Live preview verified. Select a historical version of that test site in the same detail view.');
  await preview(true, live);
  assert.deepEqual(await selection(), before);
  console.log('Official read-only acceptance passed: authorized list, live preview, history and unchanged conversation state.');
}

async function verifyFixture(app, page) {
  await app.evaluate(({ app, BrowserWindow }) => {
    const owner = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/index.html'));
    owner?.showInactive();
    globalThis.siteFixtureEvents = [];
    app.on('web-contents-created', (_event, contents) => {
      contents.on('did-fail-load', (_event, code, description) => globalThis.siteFixtureEvents.push(`load: ${contents.getType()} ${code} ${description}`));
      contents.on('destroyed', () => globalThis.siteFixtureEvents.push('destroyed'));
      contents.on('did-finish-load', () => globalThis.siteFixtureEvents.push('loaded'));
    });
  });
  page.setDefaultTimeout(12000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const snapshot = () => page.evaluate(() => window.desktop.snapshot());
  const readDraft = draftId => page.evaluate(id => window.desktop.composerRead({ draftId: id }), draftId);
  const entry = page.getByRole('button', { name: '站点', exact: true });
  const sites = page.getByRole('region', { name: '站点', exact: true });
  const take = name => page.screenshot({ path: join(output, `${name}.png`), animations: 'disabled' });
  const captureGuest = async (name, historical) => {
    const result = await app.evaluate(async ({ webContents }, selectHistorical) => {
      const guest = webContents.getAllWebContents().find(contents => contents.getURL().startsWith('https://example.com/')
        && new URL(contents.getURL()).searchParams.has('fixture-version') === selectHistorical);
      if (!guest) return null;
      const page = await guest.executeJavaScript('({ title: document.title, bridge: typeof window.desktop, node: typeof require })');
      const image = await guest.capturePage();
      const pixels = image.getBitmap();
      const shades = new Set();
      for (let offset = 0; offset < pixels.length; offset += 16) shades.add(pixels.readUInt32LE(offset));
      return { page, shades: shades.size, size: image.getSize(), png: image.toPNG().toString('base64') };
    }, historical);
    assert.ok(result);
    assert.deepEqual(result.page, { title: 'Example Domain', bridge: 'undefined', node: 'undefined' });
    assert.ok(result.size.width >= 300 && result.size.height >= 200 && result.shades > 20, 'Guest renders nonblank pixels');
    await writeFile(join(output, `${name}.png`), Buffer.from(result.png, 'base64'));
  };
  const native = () => app.evaluate(({ BrowserWindow }) => {
    const owner = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/index.html'));
    return owner?.contentView.children.filter(view => view.webContents && view.webContents !== owner.webContents)
      .filter(view => view.webContents.getURL().startsWith('https://example.com/'))
      .map(view => ({ path: new URL(view.webContents.getURL()).pathname, historical: new URL(view.webContents.getURL()).searchParams.has('fixture-version'),
        bounds: view.getBounds(), visible: view.getVisible(), secure: view.webContents.getLastWebPreferences().sandbox,
        preload: Boolean(view.webContents.getLastWebPreferences().preload), cookies: view.webContents.session === owner.webContents.session }));
  });
  const waitFor = async check => {
    for (let count = 0; count < 70; count++) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    console.error('Native preview diagnostics:', await native(), await app.evaluate(() => globalThis.siteFixtureEvents),
      await page.locator('.sites-preview-mount').evaluate(element => ({ viewport: innerHeight, bounds: element.getBoundingClientRect().toJSON() })).catch(() => null),
      await sites.innerText().catch(() => 'not open'));
    await take('failure').catch(() => {});
    assert.fail('Native site state did not settle');
  };
  const message = page.getByRole('textbox', { name: '消息', exact: true });
  await message.fill('Keep this unrelated draft unchanged.');
  const before = await snapshot();
  assert.ok(before.draftId);
  await waitFor(async () => (await readDraft(before.draftId)).value.text === 'Keep this unrelated draft unchanged.');
  await entry.click();
  assert.equal(await entry.evaluate(button => button.nextElementSibling?.getAttribute('aria-label')), '用量统计');
  await sites.getByRole('button', { name: '安装并准备' }).waitFor();
  await take('01-setup');
  await sites.getByRole('button', { name: '安装并准备' }).click();
  await sites.getByLabel('STEPFUN_API_KEY').waitFor().catch(async error => {
    console.error('Preparation state:', await page.evaluate(() => window.desktop.stepPageState()), await sites.innerText());
    throw error;
  });
  await take('02-authorization');
  assert.equal((await snapshot()).draftId, before.draftId);
  await sites.getByLabel('STEPFUN_API_KEY').fill('fixture-site-access');
  await sites.getByRole('button', { name: '保存并验证' }).click();
  await sites.getByText('Northwind Field Notes', { exact: true }).waitFor();
  const config = await page.evaluate(() => window.desktop.settings());
  assert.ok(config.mcp.steppage__steppage.configuredSecrets.includes('STEPFUN_API_KEY'));
  assert.doesNotMatch(JSON.stringify(config), /fixture-site-access/);
  const icon = sites.locator(`[data-site-id="${id}"] .sites-mark img`);
  await icon.waitFor();
  await icon.evaluate(image => image.decode());
  assert.ok((await icon.getAttribute('src')).startsWith('data:image/svg+xml;base64,'));
  for (const siteId of ['92', '93'])
    assert.equal(await sites.locator(`[data-site-id="${siteId}"] .sites-mark svg`).count(), 1);
  await take('03-list');
  const search = sites.getByRole('searchbox', { name: '搜索站点' });
  await search.focus();
  assert.ok(await search.evaluate(element => {
    const shell = element.parentElement;
    const style = getComputedStyle(shell);
    const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    const field = shell.getBoundingClientRect();
    const header = element.closest('header').getBoundingClientRect();
    return style.outlineStyle === 'solid' && getComputedStyle(element).outlineStyle === 'none'
      && field.left - ring >= header.left && field.right + ring <= header.right
      && field.top - ring >= header.top && field.bottom + ring <= header.bottom;
  }), 'Search keeps one focus ring with room on all four sides in the toolbar');
  await search.fill('studio');
  await sites.getByText('Studio Draft', { exact: true }).waitFor();
  assert.equal(await sites.locator('.workbench-count').textContent(), '1 个站点');
  assert.equal(await sites.getByText('Northwind Field Notes', { exact: true }).count(), 0);
  await search.fill('');
  await sites.getByText('Northwind Field Notes', { exact: true }).click();
  await sites.getByRole('button', { name: /Winter edition/ }).waitFor();
  await waitFor(async () => (await native())?.some(view => view.visible));
  const [desktop] = await native();
  assert.ok(desktop.secure && !desktop.preload && !desktop.cookies && desktop.bounds.width > 390);
  await captureGuest('04-live-guest', false);
  await take('04-live');
  await sites.getByRole('button', { name: '手机预览' }).click();
  await sites.getByRole('button', { name: /Winter edition/ }).click();
  await waitFor(async () => (await native())?.some(view => view.visible && view.historical && view.bounds.width <= 390));
  assert.equal(await sites.getByRole('button', { name: /Revoked edition/ }).isDisabled(), true);
  await captureGuest('05-history-guest', true);
  await take('05-history-mobile');
  assert.doesNotMatch(await sites.innerText(), /fixture-version|never-project/);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/index.html')).setSize(660, 600));
  await waitFor(async () => (await native())?.some(view => view.visible && view.historical && view.bounds.width <= 390));
  assert.ok(await sites.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
  await take('06-narrow');
  await page.locator('.window-sidebar-toggle').click();
  await waitFor(async () => (await native())?.every(view => !view.visible));
  await page.locator('.sidebar-settings').click();
  await page.getByRole('dialog').first().waitFor();
  assert.ok((await native()).every(view => !view.visible));
  await page.locator('.settings-dialog header button').last().click();
  await page.locator('.settings-dialog').waitFor({ state: 'hidden' });
  if (await page.locator('.sidebar-backdrop').isVisible()) await page.locator('.sidebar-backdrop').click({ position: { x: 550, y: 120 } });
  await sites.getByRole('button', { name: '在会话中修改' }).click();
  await waitFor(async () => (await native())?.length === 0);
  const projectField = sites.locator('#sites-project');
  const projectMenu = page.getByRole('menu', { name: '项目', exact: true });
  await projectField.press('ArrowDown');
  await projectMenu.waitFor();
  await page.getByRole('scrollbar', { name: '滚动项目列表' }).waitFor();
  assert.equal(await projectMenu.evaluate(element => getComputedStyle(element).scrollbarWidth), 'none');
  await projectMenu.hover();
  await page.mouse.wheel(0, 140);
  await waitFor(() => projectMenu.evaluate(element => element.scrollTop > 0));
  await page.keyboard.press('Escape');
  await projectMenu.waitFor({ state: 'hidden' });
  assert.equal(await projectField.evaluate(element => document.activeElement === element), true);
  await projectField.click();
  await projectMenu.getByRole('menuitemradio', { name: 'Fixture Project', exact: true }).click();
  assert.equal(await projectField.textContent(), 'Fixture Project');
  await sites.getByRole('button', { name: '打开会话草稿' }).click();
  await message.waitFor();
  const edit = await snapshot();
  assert.notEqual(edit.draftId, before.draftId);
  assert.match((await readDraft(edit.draftId)).value.text, new RegExp(`ID ${id}`));
  assert.equal((await readDraft(before.draftId)).value.text, 'Keep this unrelated draft unchanged.');
  assert.equal(edit.runtimeId, undefined);
  await take('07-edit-draft');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/index.html')).setSize(1260, 840));
  await entry.click();
  await sites.getByRole('button', { name: '新建站点' }).click();
  await sites.getByRole('button', { name: '打开会话草稿' }).click();
  await message.waitFor();
  const create = await snapshot();
  assert.ok(create.draftId && create.draftId !== edit.draftId && create.draftId !== before.draftId);
  assert.match((await readDraft(create.draftId)).value.text, /站点需求/);
  assert.equal(create.runtimeId, undefined);
  assert.equal(create.sessions.length, before.sessions.length);
  // Exercise the real existing-session handoff after the two unsent draft scenarios.
  const chat = await page.evaluate(async () => {
    const current = await window.desktop.snapshot();
    const created = await window.desktop.createDraftSession(current.draftId);
    return { id: created.state.sessionId, runtime: created.runtimeId };
  });
  await page.reload();
  await entry.click();
  await sites.getByText('Northwind Field Notes', { exact: true }).waitFor();
  const duringBrowse = await snapshot();
  assert.equal(duringBrowse.runtimeId, chat.runtime);
  assert.equal(duringBrowse.state.sessionId, chat.id);
  await sites.getByRole('button', { name: '返回会话' }).click();
  assert.equal((await snapshot()).runtimeId, chat.runtime);
  assert.deepEqual(pageErrors, []);
  const calls = await readFile(join(projectRuntime, 'steppage/home/fixture-calls.jsonl'), 'utf8');
  assert.doesNotMatch(calls, /page_(?:deploy|rollback|delete_site|update_site)/);
  console.log('Sites Electron acceptance passed: setup, authorization, toolbar search, project menu and scrolling, native live/history, narrow overlay, and separate drafts.');
}
