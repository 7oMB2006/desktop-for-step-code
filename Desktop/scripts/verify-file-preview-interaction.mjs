import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mkdtemp, retainTestProfile } from './test-profile.mjs';
import { settleLayout } from './settle-layout.mjs';
import { prepareSessionFixture } from './session-fixture.mjs';
import { previewPdf } from './file-preview-fixtures.mjs';
import { createDocx } from '../tests/fixtures/docx-preview.mjs';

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
const html = join(outside, 'not-a-drop-preview.html');
const malformed = join(outside, 'malformed.c');
const invalidDocx = join(outside, 'malformed.docx');
const code = ['/* Local file preview: telemetry sample */', ...Array.from({ length: 110 }, (_, index) =>
  `const unsigned sample_${index} = ${index}U;`)].join('\n');
const docxBytes = createDocx({ body: '<w:p><w:r><w:t>Local fixture reading notes</w:t></w:r></w:p>' });
await Promise.all([
  writeFile(c, code), writeFile(duplicateName, 'int server = 2;'), writeFile(docx, docxBytes),
  writeFile(pdf, previewPdf('https://invalid.example/local-preview')), writeFile(html, '<h1>Never navigate</h1>'),
  writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 25"><path fill="teal" d="M0 0h50v25H0z"/></svg>'),
  writeFile(csv, 'sample,count\nclient,23\nserver,42'), writeFile(malformed, Buffer.from([0, 1, 2])),
  writeFile(invalidDocx, 'invalid DOCX'),
  writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'en', theme: 'light', workspaces: [] })),
]);
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const executablePath = process.env.DESKTOP_VERIFY_EXE;
const errors = [];
const checks = {};
let app, page, result;
let stage = 'startup';
try {
  app = await electron.launch({ ...(executablePath ? { executablePath } : { args: [resolve('.')] }), env, timeout: 60000 });
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive(); window.setSize(1500, 880);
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
  const identity = panel.locator('.file-preview-identity strong');
  const editor = page.locator('main .composer-input');
  const button = name => panel.getByRole('button', { name, exact: true });
  const select = name => panel.getByRole('tab', { name, exact: true });
  const fontSize = locator => locator.evaluate(node => parseFloat(getComputedStyle(node).fontSize));
  const zoom = value => panel.locator('.file-preview-zoom-reset').filter({ hasText: `${value}%` }).waitFor();
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  const isWindowFocused = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused());
  assert.equal(await isWindowFocused(), false);
  const startingWindowZoom = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor());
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
  checks.drop = 'Trusted Chromium CDP file drag with real, on-disk files outside the workspace';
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
  await panel.locator('.file-preview-scroll').focus();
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
  await select('brief.pdf').click();
  await panel.locator('canvas[data-ready=true]').waitFor();
  assert.equal(await panel.getByRole('textbox', { name: 'Page number' }).inputValue(), '2');
  assert.equal(await button('Actual size').getAttribute('aria-pressed'), 'true');
  assert.equal(await panel.locator('.file-preview-zoom').count(), 0);
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor()), startingWindowZoom);
  assert.equal(await isWindowFocused(), false);
  assert.deepEqual(await readFile(c, 'utf8'), code);
  assert.deepEqual(await readFile(docx), docxBytes);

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
  await page.locator('.new-chat').click();
  await page.waitForFunction(async () => Boolean((await window.desktop.snapshot()).draftId));
  if (await panel.getAttribute('aria-hidden') === 'true') await rail.click();
  await panel.locator('.file-preview-empty').waitFor();
  await assert.rejects(page.evaluate(grantId => window.desktop.fileOpen({ grantId }, 'preview'), oldGrant), /Unknown file permission/);
  assert.deepEqual(errors, []);
  result = { platform: process.platform, electron: await app.evaluate(() => process.versions.electron), target: executablePath ? 'packaged' : 'source',
    nativeExplorerDrag: false, fileEvent: checks.drop, fixtureStubs: 'SessionFixture runtime setup; no drop IPC, file selection, or file reads stubbed',
    renderedSizes: { codeBase, codeLarge, docxBase, docxLarge, chatBase }, rendererErrors: errors,
    checks: ['empty and occupied native file event', 'multi-file and duplicates', 'directory, HTML, malformed/native and untrusted input rejection',
      'grant confinement, revocation on close, and conversation isolation', 'narrow and wide tab layout, keyboard focus, and close behavior',
      'code, DOCX, CSV, and SVG source zoom', 'chat and window zoom unchanged', 'PDF page and actual-size state remains separate'] };
} catch (error) {
  await page?.screenshot({ path: join(evidence, 'failure.png'), timeout: 2000 }).catch(() => {});
  await writeFile(join(evidence, 'failure.json'), JSON.stringify({ stage, error: String(error), errors }, null, 2) + '\n');
  console.error(`File-preview interaction failed at ${stage}; evidence: ${evidence}`);
  throw error;
} finally {
  try { await app?.close(); } catch (error) { retainTestProfile(profile); throw error; }
}
await writeFile(join(evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n');
console.log(`File-preview interaction passed; evidence: ${evidence}`);
