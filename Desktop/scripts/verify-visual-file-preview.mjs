import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, truncate, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mkdtemp, retainTestProfile } from './test-profile.mjs';
import { prepareSessionFixture } from './session-fixture.mjs';
import { settleLayout } from './settle-layout.mjs';
import { createDocx, imageSvg, png } from '../tests/fixtures/docx-preview.mjs';

const evidenceRoot = resolve(process.env.DESKTOP_VISUAL_PREVIEW_EVIDENCE ?? 'test-results');
await mkdir(evidenceRoot, { recursive: true });
const evidenceDir = join(evidenceRoot, `visual-preview-${randomUUID()}`);
await mkdir(evidenceDir);
const profile = await mkdtemp(join(tmpdir(), 'step-visual-preview-'));
const picked = join(profile, 'picked.docx');
await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'zh', theme: 'light', workspaces: [] }));
const requests = [];
const server = createServer((request, response) => { requests.push(request.url); response.end(png); });
await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
const external = `http://127.0.0.1:${server.address().port}/preview-external.png`;
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const executablePath = process.env.DESKTOP_VERIFY_EXE;
let app, page;
let stage = 'startup';
let result;
const errors = [];
try {
  const pickedBytes = createDocx({ external, imageExtension: 'png', drawingImage: png });
  await writeFile(picked, pickedBytes);
  app = await launchDesktopAcceptance(electron, { ...(executablePath ? { executablePath } : { args: [resolve('.')] }), env, timeout: 60000 });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') window.showInactive(); window.setSize(1500, 900);
  });
  await page.getByText('Step Code 已连接', { exact: true }).waitFor({ timeout: 60000 });
  const snapshot = await prepareSessionFixture(page);
  const { runtimeId } = snapshot;
  const { cwd } = snapshot.runtimes.find(item => item.runtimeId === runtimeId);
  const report = join(cwd, 'report.docx');
  const legacy = join(cwd, 'legacy.doc');
  const docx = createDocx({ external, drawingImage: imageSvg(external) });
  const broken = join(cwd, 'broken.docx');
  const large = join(cwd, 'large.docx');
  await Promise.all([
    writeFile(report, docx), writeFile(legacy, 'Legacy Word fixture'),
    writeFile(broken, 'Not a Word package'), writeFile(large, ''),
  ]);
  await truncate(large, 16 * 1024 * 1024 + 1);
  const chatSvg = '<svg viewBox="0 0 1 1"/>';
  const media = process.env.DESKTOP_PREVIEW_FFMPEG;
  if (media) {
    for (const [name, source] of [['tone.mp3', 'sine=frequency=440'], ['clip.mp4', 'testsrc2=size=320x180:rate=24']]) {
      execFileSync(media, ['-v', 'error', '-f', 'lavfi', '-i', source, '-t', '4', '-n', join(cwd, name)], { windowsHide: true });
    }
    await writeFile(join(cwd, 'broken.mp3'), 'invalid audio');
  }
  const messages = [
    { role: 'user', timestamp: Date.now() - 10000, content: '请交付报告。' },
    { role: 'assistant', timestamp: Date.now(), content: [
      `可检查下面的交付文件。\n\n\`\`\`svg\n${chatSvg}\n\`\`\``,
      '[DOCX 交付](./report.docx)',
      ...(media ? ['[测试音频](./tone.mp3)', '[测试视频](./clip.mp4)', '[损坏音频](./broken.mp3)'] : []),
      '[损坏 DOCX](./broken.docx)', '[大文件 DOCX](./large.docx)', '[旧版 DOC](./legacy.doc)',
    ].join('\n\n') },
  ];
  // Keep production file IPC and isolate the host-dependent native services.
  await app.evaluate(({ ipcMain, dialog, shell }, { snapshot, messages, picked }) => {
    const original = ipcMain._invokeHandlers.get('desktop');
    ipcMain.removeHandler('desktop');
    ipcMain.handle('desktop', async (event, method, ...args) => {
      const response = await original(event, method, ...args);
      if (method === 'snapshot') return { ...snapshot, messages, preferences: response.preferences };
      if (method === 'sessions') return snapshot.sessions;
      return response;
    });
    globalThis.visualPreviewFixture = { opens: [], filters: [] };
    dialog.showOpenDialog = async (_window, options) => {
      globalThis.visualPreviewFixture.filters = options.filters.flatMap(filter => filter.extensions);
      return { canceled: false, filePaths: [picked] };
    };
    shell.openPath = async path => { globalThis.visualPreviewFixture.opens.push(path); return ''; };
  }, { snapshot, messages, picked });
  if (process.platform === 'win32') {
    await app.evaluate(() => {
      const childProcess = process.getBuiltinModule('child_process');
      const { EventEmitter } = process.getBuiltinModule('events');
      const { PassThrough } = process.getBuiltinModule('stream');
      const spawn = childProcess.spawn;
      const fixture = globalThis.visualPreviewFixture;
      fixture.lookups = [];
      childProcess.spawn = (...args) => {
        if (!args[1]?.some(arg => typeof arg === 'string' && arg.endsWith('file-associations.ps1'))) return spawn(...args);
        const child = new EventEmitter();
        child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
        child.kill = () => true;
        let input = '';
        child.stdin.on('data', part => { input += part; });
        child.stdin.on('finish', () => {
          const { action, extension } = JSON.parse(input);
          fixture.lookups.push({ action, extension });
          // Installed handlers are not part of the DOCX fallback contract.
          const listed = action === 'list' && ['.docx', '.doc'].includes(extension);
          child.stdout.end(listed ? '[]' : '');
          child.emit('close', listed ? 0 : 1);
        });
        return child;
      };
    });
  }
  await page.reload();
  const panel = page.locator('#file-panel');
  const link = name => page.getByRole('link', { name, exact: true });
  const button = name => panel.getByRole('button', { name, exact: true });
  const title = name => panel.getByRole('heading', { name, exact: true });
  const assertDecoded = async (alt, width) => {
    const image = panel.getByRole('img', { name: alt, exact: true });
    await image.scrollIntoViewIfNeeded();
    await page.waitForFunction(width => [...document.querySelectorAll('#file-panel .file-preview-docx-image')].some(image =>
      image.complete && image.naturalWidth === width), width);
    assert.match(await image.getAttribute('src'), /^data:image\//);
  };

  stage = 'delivery-card';
  await page.locator('.artifact-main').filter({ hasText: 'DOCX 交付' }).click();
  await title('交付报告').waitFor();
  assert.equal(await panel.getByText('重点内容加粗', { exact: true }).evaluate(node => node.tagName), 'STRONG');
  assert.equal(await panel.getByRole('table').getByRole('cell', { name: '通过', exact: true }).count(), 1);
  await panel.getByText('附注：这里只显示阅读内容。', { exact: true }).waitFor();
  await panel.getByText('只显示链接文字', { exact: true }).waitFor();
  await assertDecoded('内嵌插图', 480);
  await panel.getByText('外部插图 · 图片不可预览', { exact: true }).waitFor();
  await panel.getByText('DOCX 内容预览 · 不保留原始分页', { exact: true }).waitFor();
  await panel.getByText('只读', { exact: true }).waitFor();
  assert.equal(await panel.locator('article :is(a, iframe, object, embed, [contenteditable])').count(), 0);
  await settleLayout(panel);
  await panel.screenshot({ path: join(evidenceDir, 'docx-light.png') });

  stage = 'chat-link-and-refresh';
  await button('关闭文件预览').click();
  await link('DOCX 交付').click();
  await title('交付报告').waitFor();
  const updated = createDocx({ body: '<w:p><w:r><w:t>刷新后的正文</w:t></w:r></w:p>' });
  await writeFile(report, updated);
  await button('刷新文件').click();
  await panel.getByText('刷新后的正文', { exact: true }).waitFor();
  assert.deepEqual(await readFile(report), updated, 'reading the DOCX must not change file bytes');
  await writeFile(report, docx);
  await button('刷新文件').click();
  await title('交付报告').waitFor();
  assert.deepEqual(await readFile(report), docx);

  stage = 'narrow-dark';
  await page.locator('.sidebar-settings').click();
  const settings = page.getByRole('dialog', { name: '设置', exact: true });
  await settings.getByRole('button', { name: '外观', exact: true }).click();
  await settings.getByRole('button', { name: '暗', exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.palette === 'dark');
  await settings.getByRole('button', { name: '关闭', exact: true }).click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(640, 800));
  await page.waitForFunction(() => innerWidth <= 640);
  await settleLayout(panel);
  assert.ok(await panel.locator('.file-preview-docx').evaluate(element => element.scrollWidth === element.clientWidth));
  await panel.locator('.file-preview-scroll').press('Tab');
  const table = panel.getByRole('region', { name: '文档表格', exact: true });
  assert.ok(await table.evaluate(element => element === document.activeElement
    && getComputedStyle(element).outlineStyle === 'solid' && getComputedStyle(element).outlineOffset === '-2px'));
  await panel.screenshot({ path: join(evidenceDir, 'docx-narrow-dark.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 900));
  await page.waitForFunction(() => innerWidth > 1000);
  await settleLayout(panel);

  stage = 'unreadable-and-oversized';
  for (const [name, notice] of [
    ['损坏 DOCX', '无法预览此 DOCX，请使用外部应用打开。'],
    ['大文件 DOCX', 'DOCX 超出预览大小限制，请使用外部应用打开。'],
  ]) {
    await link(name).click();
    await panel.getByRole('status').filter({ hasText: notice }).waitFor();
    assert.equal(await panel.locator('article').count(), 0);
    await button('选择打开方式').click();
    const menu = page.getByRole('menu', { name: '打开方式', exact: true });
    await menu.getByRole('menuitemradio', { name: '系统默认应用', exact: true }).waitFor();
    const selectedOption = menu.getByRole('menuitemradio', { name: '文件预览', exact: true });
    assert.equal(await selectedOption.getAttribute('aria-checked'), 'true');
    // AppMenu moves focus on the next animation frame, after it becomes visible.
    await page.waitForFunction(() => document.activeElement?.matches(
      '.app-menu[aria-label="打开方式"]:popover-open [role="menuitemradio"][aria-checked="true"]'));
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    assert.equal(await panel.getAttribute('aria-hidden'), 'false', 'dismissing the open-with menu keeps file preview open');
    assert.equal(await button('选择打开方式').evaluate(element => element === document.activeElement), true,
      'dismissing the open-with menu restores focus to its trigger');
  }
  assert.deepEqual(await app.evaluate(() => globalThis.visualPreviewFixture.opens), [], 'fallback must not launch an external app');

  stage = 'chooser-and-external';
  await assert.rejects(page.evaluate(({ runtimeId, picked }) => window.desktop.fileOpen({ runtimeId, path: picked }), { runtimeId, picked }), /outside/);
  await assert.rejects(page.evaluate(() => window.desktop.fileOpen({ grantId: 'not-a-file-grant' })), /Unknown file permission/);
  await assert.rejects(page.evaluate(() => window.desktop.fileOpenOptions({ grantId: 'not-a-file-grant' })), /Unknown file permission/);
  await button('打开文件').click();
  await panel.locator('.file-preview-identity strong').filter({ hasText: 'picked.docx' }).waitFor();
  await assertDecoded('内嵌插图', 2);
  assert.deepEqual(await readFile(picked), pickedBytes);
  const filters = await app.evaluate(() => globalThis.visualPreviewFixture.filters);
  assert.ok(filters.includes('docx') && !filters.includes('doc'));
  await button('选择打开方式').click();
  await page.getByRole('menuitemradio', { name: '系统默认应用', exact: true }).click();
  // Wait for the first asynchronous action to settle before the second click.
  await page.waitForFunction(() => !document.querySelector('#file-panel .file-open-options')?.disabled);
  await link('旧版 DOC').click();
  const legacyOptions = await page.evaluate(runtimeId => window.desktop.fileOpenOptions({ runtimeId, path: './legacy.doc' }), runtimeId);
  assert.equal(legacyOptions.choices.some(choice => choice.id === 'internal'), false);
  assert.deepEqual(await app.evaluate(() => globalThis.visualPreviewFixture.opens), [await realpath(picked), legacy]);
  if (process.platform === 'win32') {
    const lookups = await app.evaluate(() => globalThis.visualPreviewFixture.lookups);
    assert.deepEqual(lookups, [{ action: 'list', extension: '.docx' }, { action: 'list', extension: '.doc' }]);
  }
  assert.deepEqual(requests, [], 'DOCX must not request external relationships or SVG subresources');
  if (media) {
    const opens = await app.evaluate(() => [...globalThis.visualPreviewFixture.opens]);
    for (const kind of ['audio', 'video']) {
      stage = `media-${kind}`;
      if (kind === 'audio') await page.locator('.artifact-main').filter({ hasText: '测试音频' }).click();
      else await link('测试视频').click();
      const player = panel.locator(kind);
      await player.waitFor();
      if (kind === 'audio') {
        const label = panel.locator('.media-vinyl > span');
        assert.equal(await label.locator('img').count(), 0, 'unbranded label for audio without cover art');
        assert.ok(await label.evaluate(el => el.offsetWidth > 0 && el.offsetWidth === el.offsetHeight));
      }
      await page.waitForFunction(kind => document.querySelector(`#file-panel ${kind}`)?.duration > 3, kind);
      const previous = await player.elementHandle();
      assert.ok(await player.evaluate(el => el.paused && el.controls && el.src.startsWith('dfsc-media://preview/')));
      await player.evaluate(async el => { el.muted = true; el.loop = true; el.currentTime = 1; await el.play(); });
      await page.waitForFunction(kind => document.querySelector(`#file-panel ${kind}`)?.currentTime > 1.2, kind);
      if (kind === 'video') assert.equal(await player.evaluate(el => el.videoWidth), 320);
      await player.evaluate(el => el.pause());
      assert.ok(await player.evaluate(el => el.paused));
      await player.evaluate(el => el.play());
      assert.ok(await player.evaluate(el => !el.paused));
      await button('关闭文件预览').click();
      await player.waitFor({ state: 'detached' });
      assert.ok(await previous.evaluate(el => el.paused && !el.hasAttribute('src')));
    }
    stage = 'media-invalid';
    await link('损坏音频').click();
    await panel.getByText(/无法播放/).waitFor();
    assert.deepEqual(await app.evaluate(() => globalThis.visualPreviewFixture.opens), opens);
  }
  stage = 'chat-svg-source';
  const diagram = page.locator('.messages [data-svg-source]');
  await diagram.scrollIntoViewIfNeeded();
  await diagram.locator('img').evaluate(image => image.decode());
  await diagram.getByRole('button', { name: '查看源码', exact: true }).click();
  assert.equal(await diagram.locator('pre code.language-svg').textContent(), chatSvg, 'file preview preserves the original SVG source');
  assert.deepEqual(errors, []);
  result = { platform: process.platform, electron: await app.evaluate(() => process.versions.electron),
    target: executablePath ? 'packaged' : 'source', requests, rendererErrors: errors,
    checks: [...(media ? ['MP3 and MP4 playback, seek, close and decode error'] : []), 'delivery card', 'chat file link', 'refresh', 'narrow dark with keyboard focus',
      'malformed and oversize', 'chooser filter and grant', 'explicit external open', 'legacy DOC', 'unchanged file bytes and chat body'] };
} catch (error) {
  await page?.screenshot({ path: join(evidenceDir, 'failure.png'), timeout: 2000 }).catch(() => {});
  await writeFile(join(evidenceDir, 'failure.json'), JSON.stringify({ stage, error: String(error), errors, requests }, null, 2) + '\n');
  console.error(`Visual file preview failed at ${stage}; evidence: ${evidenceDir}`);
  throw error;
} finally {
  try { await app?.close(); }
  catch (error) { retainTestProfile(profile); throw error; }
  finally { await new Promise(done => server.close(done)); }
}
await writeFile(join(evidenceDir, 'result.json'), JSON.stringify(result, null, 2) + '\n');
console.log(`DOCX visual file preview passed; evidence: ${evidenceDir}`);
