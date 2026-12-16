import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mkdtemp, retainTestProfile } from './test-profile.mjs';
import { settleLayout } from './settle-layout.mjs';
import { prepareSessionFixture, waitForSessionFixtureSnapshot } from './session-fixture.mjs';
import { previewPdf } from './file-preview-fixtures.mjs';
import { createDocx, png } from '../tests/fixtures/docx-preview.mjs';

const evidence = resolve(process.env.DESKTOP_FILE_PREVIEW_EVIDENCE ?? 'test-results', `interaction-${randomUUID()}`);
await mkdir(evidence, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'step-preview-interaction-'));
const outside = join(profile, 'outside-workspace');
const first = join(outside, 'client');
const second = join(outside, 'server');
await Promise.all([mkdir(first, { recursive: true }), mkdir(second, { recursive: true })]);
const c = join(first, 'example.c');
const duplicateName = join(second, 'example.c');
const docx = join(outside, 'field-notes.docx');
const pdf = join(outside, 'brief.pdf');
const svg = join(outside, 'schema.svg');
const csv = join(outside, 'records.csv');
const markdown = join(outside, 'long-notes.md');
const text = join(outside, 'plain-notes.txt');
const raster = join(outside, 'raster.png');
const html = join(outside, 'not-a-drop-preview.html');
const malformed = join(outside, 'malformed.c');
const invalidDocx = join(outside, 'malformed.docx');
const code = ['/* Local file preview: telemetry sample */', ...Array.from({ length: 110 }, (_, index) =>
  `const unsigned sample_${index} = ${index}U;`)].join('\n');
const rows = Array.from({ length: 110 }, (_, index) => `Local fixture reading notes ${index + 1}`);
const docxBytes = createDocx({ body: rows.map(row => `<w:p><w:r><w:t>${row}</w:t></w:r></w:p>`).join('') });
await mkdir(join(profile, 'step-runtime'));
await Promise.all([
  writeFile(c, code), writeFile(duplicateName, 'int server = 2;'), writeFile(docx, docxBytes),
  writeFile(markdown, rows.map(row => `**${row}**`).join('\n\n')), writeFile(text, rows.join('\n')), writeFile(raster, png),
  writeFile(pdf, previewPdf('https://invalid.example/local-preview')), writeFile(html, '<h1>Never navigate</h1>'),
  writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 25"><path fill="teal" d="M0 0h50v25H0z"/></svg>'),
  writeFile(csv, 'sample,count\nclient,23\nserver,42'), writeFile(malformed, Buffer.from([0, 1, 2])),
  writeFile(invalidDocx, 'invalid DOCX'),
  writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'en', theme: 'light', workspaces: [] })),
  writeFile(join(profile, 'step-runtime', 'config.toml'), '[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n'),
]);
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1', VITE_DEV_SERVER_URL: '' };
for (const key of ['ELECTRON_RUN_AS_NODE', 'DFSC_RESIDENT_EXECUTOR', 'DESKTOP_DEV_URL']) delete env[key];
const executablePath = process.env.DESKTOP_VERIFY_EXE;
const errors = [];
const wheelChecks = {};
let app, page, result, server;
let stage = 'startup';
try {
  const network = '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1';
  app = await launchDesktopAcceptance(electron, { ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : [resolve('.')]), network], env, timeout: 60000 });
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  const launch = await app.evaluate(({ app, BrowserWindow }) => ({
    exe: process.execPath, pid: process.pid, profile: app.getPath('userData'), packaged: app.isPackaged,
    electron: process.versions.electron, focusable: BrowserWindow.getAllWindows()[0].isFocusable(),
  }));
  assert.equal(await realpath(launch.profile), await realpath(profile));
  assert.equal(launch.packaged, Boolean(executablePath));
  assert.equal(launch.focusable, false);
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') {
      window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
    }
    window.setSize(1500, 880);
  });
  await page.locator('.connection .online').waitFor({ state: 'attached', timeout: 60000 });
  const snapshot = await prepareSessionFixture(page);
  const runtimeId = snapshot.runtimeId;
  // Observe, but do not wrap the drop IPC or replace any file selection/read.
  const cdp = await page.context().newCDPSession(page);
  const panel = page.locator('#file-panel');
  const rail = page.locator('[aria-controls=file-panel]');
  const tabs = panel.getByRole('tab');
  const source = panel.locator('.file-preview-source');
  const scroll = panel.locator('.file-preview-scroll');
  const identity = panel.locator('.file-preview-identity strong');
  const editor = page.locator('main .composer-input');
  const button = name => panel.getByRole('button', { name, exact: true });
  const select = name => panel.getByRole('tab', { name, exact: true });
  const fontSize = locator => locator.evaluate(node => parseFloat(getComputedStyle(node).fontSize));
  const zoomLabel = panel.locator('.file-preview-zoom-reset');
  const zoom = value => zoomLabel.filter({ hasText: new RegExp(`^${value}%$`) }).waitFor();
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  const isWindowFocused = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused());
  assert.equal(await isWindowFocused(), false);
  const startingWindowZoom = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor());
  const startingVisualScale = await page.evaluate(() => visualViewport.scale);
  const windows = process.platform === 'win32';
  if (windows) await page.evaluate(() => {
    window.fixtureWheels = [];
    window.addEventListener('wheel', event => {
      const info = { trusted: event.isTrusted, ctrl: event.ctrlKey, cancelable: event.cancelable, delta: event.deltaY,
        preview: Boolean(event.target.closest('#file-panel .file-preview-scroll')),
        chatFocused: Boolean(document.activeElement?.closest('main .composer-input')) };
      // Sample after the target listener has had its turn.
      setTimeout(() => window.fixtureWheels.push({ ...info, prevented: event.defaultPrevented }), 0);
    }, { capture: true, passive: true });
  });
  const pulse = async (target, deltaY, { ctrl = true, handled = false, inPreview = false, chatFocused = false } = {}) => {
    const bounds = await target.boundingBox();
    assert.ok(bounds);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: bounds.x + bounds.width / 2,
      y: bounds.y + Math.min(bounds.height / 2, 100), modifiers: ctrl ? 2 : 0, deltaX: 0, deltaY });
    await page.waitForFunction(() => window.fixtureWheels.length > 0);
    const [event] = await page.evaluate(() => window.fixtureWheels.splice(0));
    assert.equal(event.trusted, true);
    assert.equal(event.ctrl, ctrl);
    assert.equal(event.preview, inPreview);
    assert.equal(event.chatFocused, chatFocused);
    assert.equal(Math.sign(event.delta), Math.sign(deltaY));
    assert.equal(event.prevented, handled);
    if (handled) assert.equal(event.cancelable, true);
    return event;
  };
  const checkWheelZoom = async (name, content) => {
    await settleLayout(scroll);
    await editor.focus();
    const measure = async () => ({ zoom: await zoomLabel.textContent(), fontPx: await fontSize(content),
      top: await scroll.evaluate(node => node.scrollTop) });
    const before = await measure();
    assert.equal(before.zoom, '100%');
    const send = delta => pulse(scroll, delta, { handled: true, inPreview: true, chatFocused: true });
    const up = await send(-120);
    await zoom(110);
    const larger = await measure();
    assert.ok(Math.abs(larger.fontPx / before.fontPx - 1.1) < .02);
    assert.equal(larger.top, before.top);
    await new Promise(done => setTimeout(done, 140)); // Advance past the intentional wheel rate limit.
    const down = await send(120);
    await zoom(100);
    const after = await measure();
    assert.deepEqual(after, before);
    assert.equal(await editor.evaluate(node => node === document.activeElement), true);
    wheelChecks[name] = { before, up, larger, down, after };
  };
  const checkUnconsumed = async (name, target, options) => {
    wheelChecks[name] = [await pulse(target, -120, options), await pulse(target, 120, options)];
  };
  const drop = async (files, { items = [], screenshot } = {}) => {
    await settleLayout(panel);
    const bounds = await panel.boundingBox();
    assert.ok(bounds);
    const drag = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2,
      data: { items, files, dragOperationsMask: 1 } };
    await cdp.send('Input.dispatchDragEvent', { ...drag, type: 'dragEnter' });
    await cdp.send('Input.dispatchDragEvent', { ...drag, type: 'dragOver' });
    if (screenshot) {
      await panel.getByText('Drop to preview files', { exact: true }).waitFor();
      await page.screenshot({ path: join(evidence, screenshot) });
    }
    await cdp.send('Input.dispatchDragEvent', { ...drag, type: 'drop' });
    await panel.getByText('Drop to preview files', { exact: true }).waitFor({ state: 'hidden' });
  };

  stage = 'empty-and-rejection';
  await rail.click();
  await panel.locator('.file-preview-empty').waitFor();
  await assert.rejects(page.evaluate(({ runtimeId, c }) => window.desktop.fileOpen({ runtimeId, path: c }), { runtimeId, c }), /outside/);
  await assert.rejects(page.evaluate(() => window.desktop.fileOpen({ grantId: 'not-a-file-grant' }, 'preview')), /Unknown file permission/);
  await page.evaluate(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['int forged = 1;'], 'forged.c'));
    document.querySelector('#file-panel').dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true }));
  });
  await drop([], { items: [{ mimeType: 'text/uri-list', data: 'file:///C:/fake.c' }] });
  assert.equal(await tabs.count(), 0);
  assert.equal(await identity.count(), 0);
  await drop([c], { screenshot: 'drop-empty.png' });
  await source.filter({ hasText: 'Local file preview' }).waitFor();
  assert.equal(await tabs.count(), 0, 'one file uses only the compact identity row');
  await page.evaluate(() => {
    // Observe only the result of a duplicate native drop via the existing typed subscription.
    window.fixtureFileDrop = undefined;
    const unsubscribe = window.desktop.onFilePreviewDrop(event => {
      if (event.result) { window.fixtureFileDrop = event.result; unsubscribe(); }
    });
  });
  await drop([c]);
  await page.waitForFunction(() => Boolean(window.fixtureFileDrop?.files.length));
  const grantId = await page.evaluate(() => window.fixtureFileDrop.files[0].id);
  await assert.rejects(page.evaluate(grantId => window.desktop.fileOpen({ grantId }, 'system'), grantId), /only support read-only/);
  assert.deepEqual((await page.evaluate(grantId => window.desktop.fileOpenOptions({ grantId }), grantId)).choices.map(choice => choice.id), ['internal']);

  stage = 'zoom-and-multi-drop';
  const codeBase = await fontSize(source.locator('code'));
  const chatBase = await fontSize(editor);
  if (windows) {
    stage = 'code-wheel-and-scroll';
    await checkWheelZoom('code', source.locator('code'));
    const plain = await pulse(scroll, 240, { ctrl: false, inPreview: true, chatFocused: true });
    await page.waitForFunction(() => document.querySelector('#file-panel .file-preview-scroll').scrollTop > 0);
    wheelChecks.plainScroll = { event: plain, top: await scroll.evaluate(node => node.scrollTop) };
    await zoom(100);
    await scroll.evaluate(node => { node.scrollTop = 0; });
    await new Promise(done => setTimeout(done, 140));
    // Synchronous constructed events make burst spacing deterministic independently of CDP round trips.
    const burst = await scroll.evaluate(node => Array.from({ length: 30 }, () => {
      const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -.25 });
      node.dispatchEvent(event);
      return { prevented: event.defaultPrevented, trusted: event.isTrusted };
    }));
    assert.ok(burst.every(event => event.prevented && !event.trusted));
    await zoom(110);
    assert.equal(await scroll.evaluate(node => node.scrollTop), 0);
    wheelChecks.fractionalBurst = { events: burst.length, actualZoom: await zoomLabel.textContent(),
      allPrevented: true, trusted: false, delta: -.25 };
    const observedBurst = await page.waitForFunction(() => window.fixtureWheels.length === 30);
    await observedBurst.dispose();
    await page.evaluate(() => { window.fixtureWheels.length = 0; });
    await zoomLabel.click();
    stage = 'zoom-and-multi-drop';
  }
  await scroll.focus();
  await page.keyboard.press(`${modifier}+=`);
  await page.keyboard.press(`${modifier}+Shift+Equal`);
  await zoom(125);
  const codeLarge = await fontSize(source.locator('code'));
  assert.ok(Math.abs(codeLarge / codeBase - 1.25) < .02);
  assert.equal(await fontSize(editor), chatBase);
  await button('Wrap lines').click();
  const position = await panel.locator('.file-preview-scroll').evaluate(node => { node.scrollTop = 410; return node.scrollTop; });
  assert.ok(position > 300);
  await drop([duplicateName, docx, html, first, malformed, invalidDocx], { screenshot: 'drop-occupied.png' });
  await panel.locator('.file-preview-docx').waitFor();
  await panel.getByText('not-a-drop-preview.html: This format cannot be previewed here', { exact: true }).waitFor();
  await panel.getByText('client: Only regular files, not folders', { exact: true }).waitFor();
  await panel.getByText('malformed.c: Could not read the preview', { exact: true }).waitFor();
  assert.equal(await tabs.count(), 3);
  assert.deepEqual(await tabs.allTextContents().then(names => names.map(name => name.slice(0, 9))), ['example.c', 'example.c', 'field-not']);
  assert.notEqual(await tabs.nth(0).getAttribute('aria-label'), await tabs.nth(1).getAttribute('aria-label'));
  assert.deepEqual(await tabs.locator('small').allTextContents(), ['client', 'server']);
  await button('Dismiss notice').click();
  await zoom(125);
  const docxLarge = await fontSize(panel.locator('.file-preview-docx'));
  await button('125%, reset to 100%').click();
  await zoom(100);
  const docxBase = await fontSize(panel.locator('.file-preview-docx'));
  assert.ok(Math.abs(docxLarge / docxBase - 1.25) < .02);
  if (windows) await checkWheelZoom('docx', panel.locator('.file-preview-docx'));
  await button('Increase text size').click();
  await button('Decrease text size').click();
  await zoom(100);
  await button('Increase text size').click();
  await button('Increase text size').click();
  await tabs.nth(0).click();
  await source.filter({ hasText: 'Local file preview' }).waitFor();
  assert.equal(await button('Wrap lines').getAttribute('aria-pressed'), 'true');
  assert.equal(await panel.locator('.file-preview-scroll').evaluate(node => node.scrollTop), position);
  assert.equal(await panel.locator('.file-preview-docx').count(), 0);
  await button('Wrap lines').focus();
  await page.keyboard.press(`${modifier}+0`);
  await zoom(100);
  assert.equal(await fontSize(source.locator('code')), codeBase);
  await button('Increase text size').click();
  await button('Increase text size').click();
  await button('Increase text size').click();

  stage = 'wide-and-narrow';
  const wideButton = panel.locator('.right-panel-header button[aria-haspopup=menu]');
  await wideButton.click();
  await page.getByRole('menuitemradio', { name: /wide/i }).click();
  await settleLayout(panel);
  await page.screenshot({ path: join(evidence, 'wide-code.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(640, 780));
  await page.waitForFunction(() => innerWidth <= 640);
  await settleLayout(panel);
  await tabs.nth(0).focus();
  await page.keyboard.press('ArrowRight');
  await source.filter({ hasText: 'int server = 2;' }).waitFor();
  await page.screenshot({ path: join(evidence, 'narrow-tabs.png') });
  assert.equal(await panel.evaluate(node => node.scrollWidth === node.clientWidth), true);
  await page.keyboard.press('Delete');
  await panel.locator('.file-preview-docx').waitFor();
  assert.equal(await select('field-notes.docx').evaluate(node => node === document.activeElement), true);
  await page.screenshot({ path: join(evidence, 'narrow-docx.png') });
  await panel.getByRole('button', { name: /^Close .*client.*example\.c$/ }).click();
  assert.equal(await tabs.count(), 0);
  assert.equal(await identity.textContent(), 'field-notes.docx');
  await assert.rejects(page.evaluate(grantId => window.desktop.fileOpen({ grantId }, 'preview'), grantId), /Unknown file permission/);
  await button('Close file tab').click();
  assert.equal(await panel.locator('.file-preview-empty button').evaluate(node => node === document.activeElement), true);

  stage = 'pdf-svg-table-and-chat';
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 880));
  await drop([pdf, svg, csv]);
  await panel.getByRole('table').waitFor();
  const table = panel.getByRole('table');
  const tableLarge = await fontSize(table);
  await button('150%, reset to 100%').click();
  await zoom(100);
  assert.ok(Math.abs(tableLarge / await fontSize(table) - 1.5) < .02);
  await select('schema.svg').click();
  await panel.getByRole('img', { name: 'schema.svg' }).waitFor();
  assert.equal(await panel.locator('.file-preview-zoom').count(), 0);
  await button('View source').click();
  const svgBase = await fontSize(source);
  await button('Increase text size').click();
  await zoom(110);
  assert.ok(await fontSize(source) > svgBase);
  await select('brief.pdf').click();
  await panel.locator('canvas[data-ready=true]').waitFor();
  assert.equal(await panel.locator('.file-preview-zoom').count(), 0);
  const pdfWidth = await panel.locator('canvas').evaluate(node => node.width);
  await panel.locator('.file-preview-scroll').focus();
  await page.keyboard.press(`${modifier}+=`);
  assert.equal(await panel.locator('canvas').evaluate(node => node.width), pdfWidth);
  await button('Next page').click();
  await button('Actual size').click();
  await select('schema.svg').click();
  await source.waitFor();
  assert.equal(await button('View source').getAttribute('aria-pressed'), 'true');
  await zoom(110);
  await editor.focus();
  await page.keyboard.press(`${modifier}+=`);
  await zoom(110);
  assert.equal(await fontSize(editor), chatBase);
  if (windows) {
    await checkUnconsumed('chatComposer', editor, { chatFocused: true });
    await checkUnconsumed('previewToolbar', panel.locator('.file-preview-toolbar'), { chatFocused: true });
    await zoom(110);
  }
  await select('brief.pdf').click();
  await panel.locator('canvas[data-ready=true]').waitFor();
  assert.equal(await panel.getByRole('textbox', { name: 'Page number' }).inputValue(), '2');
  assert.equal(await button('Actual size').getAttribute('aria-pressed'), 'true');
  assert.equal(await panel.locator('.file-preview-zoom').count(), 0);
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor()), startingWindowZoom);
  assert.equal(await isWindowFocused(), false);
  assert.deepEqual(await readFile(c, 'utf8'), code);
  assert.deepEqual(await readFile(docx), docxBytes);

  if (windows) {
    stage = 'windows-wheel-modes';
    await drop([markdown, text, raster]);
    await panel.getByRole('img', { name: 'raster.png' }).waitFor();
    await checkUnconsumed('rasterImage', scroll, { inPreview: true });
    assert.equal(await zoomLabel.count(), 0);
    await select('schema.svg').click();
    await source.waitFor();
    await checkUnconsumed('svgSource', scroll, { inPreview: true });
    await zoom(110);
    await button('Image preview').click();
    await panel.getByRole('img', { name: 'schema.svg' }).waitFor();
    await checkUnconsumed('svgImage', scroll, { inPreview: true });
    assert.equal(await zoomLabel.count(), 0);
    await select('records.csv').click();
    await table.waitFor();
    await checkUnconsumed('csvTable', scroll, { inPreview: true });
    await zoom(110);
    await select('brief.pdf').click();
    const canvas = panel.locator('canvas[data-ready=true]');
    await canvas.waitFor();
    const pdfState = async () => ({ canvasWidth: await canvas.evaluate(node => node.width),
      actual: await button('Actual size').getAttribute('aria-pressed'),
      page: await panel.getByRole('textbox', { name: 'Page number' }).inputValue() });
    const pdfBefore = await pdfState();
    await checkUnconsumed('pdf', scroll, { inPreview: true });
    assert.deepEqual(await pdfState(), pdfBefore);
    wheelChecks.pdfState = pdfBefore;
    assert.equal(await zoomLabel.count(), 0);
    await select('plain-notes.txt').click();
    await source.waitFor();
    await zoom(110);
    await zoomLabel.click();
    await checkWheelZoom('plainText', source);
    await select('long-notes.md').click();
    const rendered = panel.locator('.file-preview-markdown');
    await rendered.waitFor();
    await checkWheelZoom('markdownRendered', rendered);
    await button('View source').click();
    await source.waitFor();
    await checkWheelZoom('markdownSource', source);
  }

  stage = 'conversation-boundary';
  await page.evaluate(() => {
    window.fixtureFileDrop = undefined;
    const unsubscribe = window.desktop.onFilePreviewDrop(event => {
      if (event.result) { window.fixtureFileDrop = event.result; unsubscribe(); }
    });
  });
  await drop([pdf]);
  await page.waitForFunction(() => Boolean(window.fixtureFileDrop?.files.length));
  const oldGrant = await page.evaluate(() => window.fixtureFileDrop.files[0].id);
  await panel.locator('canvas[data-ready=true]').waitFor();
  assert.equal(await identity.textContent(), 'brief.pdf');
  assert.equal(await page.evaluate(async grantId => (await window.desktop.fileOpen({ grantId }, 'preview')).destination,
    oldGrant), 'preview');
  const oldPanel = await panel.elementHandle();
  try {
    const newChat = page.locator('.new-chat');
    await newChat.click();
    await waitForSessionFixtureSnapshot(page, value => Boolean(value.draftId && !value.runtimeId),
      'the new conversation draft', 10000);
    // The main-process draft can become observable before React replaces the preview surface.
    await page.waitForFunction(node => !node.isConnected && document.querySelector('.new-chat')?.disabled === false, oldPanel);
    await panel.waitFor({ state: 'hidden' });
    await rail.and(page.locator('[aria-pressed="false"]')).click();
  } finally {
    await oldPanel.dispose();
  }
  await panel.locator('.file-preview-empty').waitFor();
  await assert.rejects(page.evaluate(grantId => window.desktop.fileOpen({ grantId }, 'preview'), oldGrant), /Unknown file permission/);
  if (windows) {
    stage = 'closed-preview-and-embedded-browser';
    await drop([c]);
    await source.waitFor();
    const formerScroll = await scroll.boundingBox();
    assert.ok(formerScroll);
    await button('Close file preview').click();
    await scroll.waitFor({ state: 'detached' });
    await checkUnconsumed('closedPreview', { boundingBox: async () => formerScroll });
    await rail.click();
    await source.waitFor();
    await zoom(100);

    server = createServer((_request, response) => {
      response.setHeader('Content-Type', 'text/html');
      response.end(`<title>Wheel fixture</title><body style="height:3000px"><h1>Loopback test</h1><script>
        window.fixtureWheels = []; addEventListener('wheel', event => {
          window.fixtureWheels.push({ trusted: event.isTrusted, ctrl: event.ctrlKey,
            delta: event.deltaY, prevented: event.defaultPrevented });
        }, { passive: true });
      </script></body>`);
    });
    await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${server.address().port}/`;
    await page.locator('[aria-controls=browser-panel]').click();
    await scroll.waitFor({ state: 'detached' });
    await page.evaluate(url => window.desktop.browserList().then(({ context }) => window.desktop.browserOpenLink(url, context)), url);
    await page.getByRole('button', { name: 'Reset zoom', exact: true }).waitFor();
    const browserFixture = await app.evaluate(async ({ webContents }, url) => {
      const deadline = Date.now() + 5000;
      let contents;
      while (!(contents = webContents.getAllWebContents().find(contents => contents.getURL() === url)) && Date.now() < deadline) {
        await new Promise(done => setTimeout(done, 40));
      }
      if (!contents) throw new Error('Could not find the owned loopback browser WebContents');
      await contents.executeJavaScript(`new Promise(resolve => {
        if (document.readyState === 'complete') resolve();
        else addEventListener('load', () => resolve(), { once: true });
      })`);
      const debug = contents.debugger;
      const before = contents.getZoomFactor();
      const visualScaleBefore = await contents.executeJavaScript('visualViewport.scale');
      debug.attach('1.3');
      try {
        for (const deltaY of [-120, 120]) await debug.sendCommand('Input.dispatchMouseEvent',
          { type: 'mouseWheel', x: 120, y: 140, modifiers: 2, deltaX: 0, deltaY });
      } finally { debug.detach(); }
      const { events, visualScale } = await contents.executeJavaScript(`new Promise(resolve => {
        const deadline = performance.now() + 2000;
        const poll = () => {
          if (window.fixtureWheels.length >= 2 || performance.now() > deadline)
            resolve({ events: window.fixtureWheels, visualScale: visualViewport.scale });
          else setTimeout(poll, 30);
        };
        poll();
      })`);
      return { before, after: contents.getZoomFactor(), visualScaleBefore, visualScale, events };
    }, url);
    assert.equal(browserFixture.after, browserFixture.before);
    assert.equal(browserFixture.visualScale, browserFixture.visualScaleBefore);
    assert.deepEqual(browserFixture.events.map(event => Math.sign(event.delta)), [-1, 1]);
    assert.ok(browserFixture.events.every(event => event.trusted && event.ctrl && !event.prevented));
    wheelChecks.embeddedBrowser = browserFixture;
    await rail.click();
    await source.waitFor();
    await zoom(100);
    assert.equal(await fontSize(editor), chatBase);
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor()), startingWindowZoom);
    assert.equal(await page.evaluate(() => visualViewport.scale), startingVisualScale);
    assert.equal(await isWindowFocused(), false);
  }
  assert.deepEqual(errors, []);
  result = { platform: process.platform, electron: launch.electron, target: executablePath ? 'packaged' : 'source', launch,
    nativeExplorerDrag: false, fileEvent: 'Trusted Chromium CDP file drag with real, on-disk files outside the workspace',
    fixtureStubs: 'SessionFixture runtime setup; no drop IPC, file selection, or file reads stubbed',
    wheel: windows ? { input: 'Chromium CDP trusted mouseWheel; only the fractional burst uses constructed DOM events',
      physical: false, mainZoom: startingWindowZoom, mainVisualScale: startingVisualScale, checks: wheelChecks } : 'Windows-only',
    renderedSizes: { codeBase, codeLarge, docxBase, docxLarge, chatBase }, rendererErrors: errors,
    checks: ['empty and occupied native file event', 'multi-file and duplicates', 'directory, HTML, malformed/native and untrusted input rejection',
      'grant confinement, revocation on close, and conversation isolation', 'narrow and wide tab layout, keyboard focus, and close behavior',
      'code, DOCX, CSV, and SVG source zoom', 'chat and window zoom unchanged', 'PDF page and actual-size state remains separate'] };
} catch (error) {
  await page?.screenshot({ path: join(evidence, 'failure.png'), timeout: 2000 }).catch(() => {});
  const preview = stage === 'conversation-boundary' && await page.evaluate(() => {
    const panel = document.querySelector('#file-panel');
    return { pressed: document.querySelector('[aria-controls="file-panel"]')?.getAttribute('aria-pressed'),
      hidden: panel?.getAttribute('aria-hidden'), visibility: panel && getComputedStyle(panel).visibility,
      empty: Boolean(panel?.querySelector('.file-preview-empty')) };
  }).catch(() => undefined);
  await writeFile(join(evidence, 'failure.json'), JSON.stringify({ stage, error: String(error), errors, wheelChecks, preview }, null, 2) + '\n');
  console.error(`File-preview interaction failed at ${stage}; evidence: ${evidence}`);
  throw error;
} finally {
  try { await app?.close(); } catch (error) { retainTestProfile(profile); throw error; }
  finally { if (server?.listening) { server.closeAllConnections(); await new Promise(done => server.close(done)); } }
}
await writeFile(join(evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n');
console.log(`File-preview interaction passed; evidence: ${evidence}`);
