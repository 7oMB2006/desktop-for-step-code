import assert from 'node:assert/strict';
import { mkdir, realpath, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { extractFile, statFile } from '@electron/asar';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { webRemoteAssets } from '../electron/web-remote-tls.ts';
import { previewWebRemote } from './preview-web-remote-takeover.mjs';
import { mkdtemp } from './test-profile.mjs';

async function packagedWebRemote(executable) {
  const binary = await realpath(executable);
  assert.ok((await stat(binary)).isFile(), 'DESKTOP_VERIFY_EXE must identify the candidate executable');
  const resources = await realpath(resolve(dirname(binary), process.platform === 'darwin' ? '../Resources' : 'resources'));
  if (process.env.DESKTOP_MACOS_RESOURCES) {
    assert.equal(await realpath(process.env.DESKTOP_MACOS_RESOURCES), resources,
      'DESKTOP_MACOS_RESOURCES must belong to DESKTOP_VERIFY_EXE');
  }
  const archive = join(resources, 'app.asar'), prefix = join('dist', 'web-remote');
  assert.ok(statFile(archive, join(prefix, 'index.html'), false).size > 0, 'Candidate is missing its built Web Remote page');
  const outDir = await mkdtemp(join(tmpdir(), 'dfsc-web-remote-assets-'));
  async function extract(member, target) {
    const item = statFile(archive, member, false);
    if (!item.files) {
      assert.ok(!item.link, `Unexpected link in packaged Web Remote: ${member}`);
      await writeFile(target, extractFile(archive, member, false));
      return;
    }
    await mkdir(target, { recursive: true });
    for (const name of Object.keys(item.files)) {
      assert.ok(name && name !== '.' && name !== '..' && !/[\\/:]/u.test(name), 'Invalid archive member');
      await extract(join(member, name), join(target, name));
    }
  }
  await extract(prefix, outDir);
  return outDir;
}

// UI-only fixture. Real HTTPS/auth checks live in tests/web-remote.test.ts.
const executable = process.env.DESKTOP_VERIFY_EXE;
const mode = executable ? 'package' : 'source';
assert.ok(executable || !process.env.DESKTOP_MACOS_RESOURCES, 'Set DESKTOP_VERIFY_EXE for package-mode verification');
const outDir = executable ? await packagedWebRemote(executable) : resolve(process.env.DESKTOP_WEB_REMOTE_DIST ?? 'dist/web-remote');
await webRemoteAssets(outDir);
const output = process.env.DESKTOP_VERIFY_OUTPUT ?? (executable ? 'test-results/web-remote-browser-package' : 'test-results/web-remote-browser');
await mkdir(output, { recursive: true });
const server = await preview({ preview: { host: '127.0.0.1', port: 5211, strictPort: false },
  build: { outDir } });
let browser, workbench;
const url = server.resolvedUrls.local[0];
const catalog = {
  projects: [{ id: 'project', name: 'Desktop for Step Code' }],
  sessions: [{ id: 'session', projectId: 'project', name: '排查连接 <img src=x onerror=alert(1)>', modified: '2026-11-17T09:00:00Z' }],
  truncated: false,
};
const transcriptMessages = Array.from({ length: 10 }, (_, index) => ({
  position: index + 1, role: index % 2 ? 'assistant' : 'user', truncated: false,
  text: `第 ${index + 1} 条测试消息\n\n${index === 9
    ? '**可以阅读 Markdown**\n\n![不能加载的图片](/image)\n\n[不可点击](/link)\n\n```js\n' + 'longText'.repeat(32) + '\n```'
    : '这是一行测试正文，用于确认会话阅读与向上分页。'}`,
}));
const otherMessages = [{ position: 1, role: 'assistant', text: 'A different conversation.', truncated: false }];
async function fixture(options = {}) {
  const context = await browser.newContext({ viewport: { width: 412, height: 860 }, ...options });
  const page = await context.newPage();
  const state = { phase: 'pair', csrf: 'preauth-csrf', browserWorkspace: true, failCatalog: 0, failBootstrap: 0,
    activity: [], activityFailure: false, live: null, liveReads: 0, rejectLive: false, canSend: false, canControl: false,
    controls: { decisions: [], localOnly: false }, actions: [], sends: [], lookups: [],
    catalogWait: undefined, claimWait: undefined, claims: 0, catalogs: 0, bootstraps: 0, disconnects: 0, transcripts: [] };
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const reply = (status, value) => route.fulfill({ status, json: value, headers: { 'Cache-Control': 'no-store' } });
    if (path === '/api/bootstrap') {
      state.bootstraps++;
      if (state.failBootstrap-- > 0) return reply(503, { error: 'unavailable' });
      return reply(200, { phase: state.phase, csrf: state.csrf, ...(state.canSend ? { canSend: true } : {}),
        ...(state.canControl ? { canControl: true } : {}),
        ...(state.phase === 'pair' && state.browserWorkspace ? { browserWorkspace: 1 } : {}) });
    }
    if (path === '/api/catalog') {
      state.catalogs++;
      if (state.catalogWait) await state.catalogWait;
      if (state.failCatalog-- > 0) return reply(503, { error: 'unavailable' });
      return reply(200, state.catalog ?? catalog);
    }
    if (path === '/api/activity') {
      if (state.phase !== 'ready') return reply(401, { error: 'unauthorized' });
      if (state.activityFailure) return reply(503, { error: 'busy' });
      return reply(200, { sessions: state.activity });
    }
    if (path === '/api/transcript/session/live') {
      state.liveReads++;
      if (state.phase !== 'ready' || state.rejectLive) return reply(401, { error: 'unauthorized' });
      return reply(200, state.live ?? (state.canSend ? { messages: transcriptMessages, sendReady: true } : null));
    }
    if (/\/(?:tasks|changes)$/u.test(path)) return reply(200, null);
    if (path === '/api/transcript/session/controls') return reply(200, state.controls);
    if (['/api/transcript/session/decision', '/api/transcript/session/interrupt'].includes(path)) {
      assert.equal(request.headers()['x-dfsc-csrf'], state.csrf);
      state.actions.push(request.postDataJSON());
      if (path.endsWith('/interrupt')) { delete state.controls.stop; return reply(200, { status: 'stopped' }); }
      state.controls.decisions = state.controls.decisions.filter(item => item.id !== request.postDataJSON().id);
      return reply(200, { status: 'submitted' });
    }
    if (path === '/api/transcript/session/send' || path === '/api/transcript/session/send-status') {
      assert.equal(request.headers()['x-dfsc-csrf'], state.csrf);
      if (path.endsWith('/send')) {
        state.sends.push(request.postDataJSON());
        return route.abort('connectionreset');
      }
      state.lookups.push(request.postDataJSON());
      return reply(200, { status: 'accepted' });
    }
    if (path === '/api/transcript/other/live') return reply(200, { messages: otherMessages, sendReady: state.canSend });
    if (path === '/api/transcript/other') return reply(200, { messages: otherMessages });
    if (path.startsWith('/api/transcript/session')) {
      state.transcripts.push(path);
      if (state.phase !== 'ready') return reply(401, { error: 'unauthorized' });
      if (path.endsWith('/older')) return reply(200, { messages: [
        { position: 0, role: 'assistant', text: '最早的一条测试消息', truncated: false },
      ] });
      return reply(200, { messages: transcriptMessages, older: 'older' });
    }
    assert.equal(request.headers()['x-dfsc-csrf'], state.csrf);
    if (path === '/api/pair') {
      assert.deepEqual(request.postDataJSON(), { code: '123456', name: '我的手机',
        ...(state.browserWorkspace ? { browserWorkspace: 1 } : {}) });
      state.phase = 'pending'; return reply(200, { phase: 'pending' });
    }
    if (path === '/api/claim') {
      state.claims++;
      if (state.claimWait) await state.claimWait;
      state.phase = 'ready'; state.csrf = 'rotated-device-csrf';
      return reply(200, { phase: 'ready', csrf: state.csrf });
    }
    assert.equal(path, '/api/disconnect');
    state.disconnects++; state.phase = 'pair'; state.csrf = 'new-preauth-csrf';
    return reply(200, { phase: 'pair' });
  });
  const open = () => page.goto(url);
  const pair = async () => {
    await page.getByRole('textbox', { name: '本机配对码' }).fill('123456');
    await page.getByRole('button', { name: '申请配对' }).click();
  };
  const visibility = value => page.evaluate(value => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, value);
  return { page, state, errors, context, open, pair, visibility };
}
try {
  browser = await chromium.launch();
  for (const [width, colorScheme] of [[320, 'light'], [412, 'dark'], [1024, 'light']]) {
    const f = await fixture({ viewport: { width, height: 860 }, colorScheme });
    f.state.failCatalog = 1;
    f.state.catalog = { ...catalog,
      projects: [{ id: 'independent', name: '', independent: true }, ...catalog.projects],
      sessions: [...catalog.sessions, { id: 'other', projectId: 'independent', name: '独立测试会话' }],
    };
    await f.open();
    await f.page.getByRole('textbox', { name: '本机配对码' }).focus();
    const focus = await f.page.getByRole('textbox', { name: '本机配对码' }).evaluate(input => {
      const rect = input.getBoundingClientRect();
      return { visible: document.activeElement === input && rect.left >= 4 && rect.right <= innerWidth - 4,
        outline: getComputedStyle(input).outlineStyle };
    });
    assert.equal(focus.visible, true); assert.equal(focus.outline, 'solid');
    await f.page.screenshot({ path: join(output, `pair-${width}-${colorScheme}.png`) });
    await f.pair();
    await f.page.getByRole('heading', { name: '等待本机确认' }).waitFor();
    await f.page.getByRole('alert').waitFor();
    assert.equal(f.state.catalogs, 1, 'first catalog failure must surface, not leave a hidden empty view');
    await f.page.getByRole('button', { name: '刷新目录' }).click();
    await f.page.getByText(catalog.sessions[0].name, { exact: true }).waitFor();
    await f.page.getByRole('region', { name: '独立会话', exact: true }).getByRole('button', { name: '独立测试会话', exact: true }).waitFor();
    assert.equal(await f.page.locator('.web-project img').count(), 0, 'untrusted titles remain text');
    assert.equal(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await f.page.screenshot({ path: join(output, `directory-${width}-${colorScheme}.png`) });
    const session = f.page.getByRole('button', { name: /排查连接/ });
    await session.click();
    await f.page.getByText('可以阅读 Markdown', { exact: true }).waitFor();
    assert.equal(await f.page.getByRole('textbox', { name: '消息', exact: true }).count(), 0, 'read-only devices have no composer');
    assert.equal(await f.page.locator('.web-messages img, .web-messages a').count(), 0);
    assert.equal(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await f.page.screenshot({ path: join(output, `transcript-${width}-${colorScheme}.png`) });
    await f.page.locator('.web-reader-history').evaluate(el => { el.scrollTop = 0; });
    await f.page.getByText('最早的一条测试消息', { exact: true }).waitFor();
    assert.deepEqual(f.state.transcripts, ['/api/transcript/session', '/api/transcript/session/older']);
    await f.page.getByRole('button', { name: '返回会话目录' }).click();
    await session.waitFor();
    assert.equal(await session.evaluate(button => button === document.activeElement), true);
    await f.page.getByRole('button', { name: '断开此设备' }).click();
    await f.page.getByRole('heading', { name: '连接你的 Desktop' }).waitFor();
    assert.equal(f.state.disconnects, 1);
    assert.deepEqual(f.errors, []);
    await f.context.close();
  }
  {
    const f = await fixture({ viewport: { width: 370, height: 650 }, colorScheme: 'dark' });
    f.state.phase = 'ready'; f.state.canSend = true;
    f.state.catalog = {
      ...catalog, projects: [...catalog.projects, { id: 'project2', name: '另一个项目' }],
      sessions: [...catalog.sessions, { id: 'other', projectId: 'project2', name: '文档回归' }],
    };
    await f.open();
    await f.page.getByRole('button', { name: /排查连接/ }).click();
    const input = f.page.getByRole('textbox', { name: '消息', exact: true });
    const drawer = f.page.getByRole('dialog', { name: '会话目录' });
    const open = f.page.getByRole('button', { name: '返回会话目录' });
    const reader = f.page.locator('.web-reader-history');
    await f.page.getByText('可以阅读 Markdown', { exact: true }).waitFor();
    await input.fill('第一份草稿');
    await reader.evaluate(el => { el.scrollTop = 180; });
    await f.page.getByRole('button', { name: '回到底部' }).waitFor();
    const scroll = await reader.evaluate(el => el.scrollTop);
    await open.click();
    await drawer.getByRole('searchbox').fill('另一个 文档');
    await drawer.getByRole('button', { name: '文档回归' }).waitFor();
    await f.page.screenshot({ path: join(output, 'session-drawer-370-dark.png'), animations: 'disabled' });
    await drawer.getByRole('button', { name: '文档回归' }).click();
    await f.page.getByText('A different conversation.').waitFor();
    assert.equal(await input.textContent(), '');
    await input.fill('第二份草稿');
    await open.click();
    await drawer.getByRole('searchbox').fill('排查');
    await drawer.getByRole('button', { name: /排查连接/ }).click();
    await f.page.getByText('可以阅读 Markdown', { exact: true }).waitFor();
    assert.equal(await input.textContent(), '第一份草稿');
    assert.equal(await reader.evaluate(el => el.scrollTop), scroll);
    await f.page.getByRole('button', { name: '发送消息' }).click();
    await f.page.getByText(/发送结果未确认/).waitFor();
    await open.click();
    await drawer.getByRole('searchbox').fill('文档');
    await drawer.getByRole('button', { name: '文档回归' }).click();
    assert.equal(await input.textContent(), '第二份草稿');
    await open.click();
    await drawer.getByRole('searchbox').fill('排查');
    await drawer.getByRole('button', { name: /排查连接/ }).click();
    assert.equal(await f.page.getByRole('button', { name: '发送消息' }).isDisabled(), true);
    await f.page.getByRole('button', { name: '查回执' }).click();
    assert.deepEqual(f.state.lookups, [{ id: f.state.sends[0].id }]);
    assert.equal(f.state.sends.length, 1, 'returning never replays an uncertain send');
    await open.click();
    await f.page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    assert.equal(await open.evaluate(el => document.activeElement === el), true);
    await f.visibility('hidden');
    await f.page.locator('.web-transcript').waitFor({ state: 'detached' });
    await f.visibility('visible');
    await f.page.getByText('可以阅读 Markdown', { exact: true }).waitFor();
    assert.deepEqual(f.errors, []);
    await f.context.close();
  }
  {
    const f = await fixture({ viewport: { width: 320, height: 700 }, colorScheme: 'dark', isMobile: true, hasTouch: true });
    f.state.phase = 'ready'; f.state.canSend = true;
    await f.open();
    await f.page.getByRole('button', { name: /排查连接/ }).click();
    const input = f.page.getByRole('textbox', { name: '消息', exact: true });
    await input.fill('手机发送测试');
    await input.press('Enter');
    assert.equal(f.state.sends.length, 0, 'Enter in the composer is not submit');
    await f.page.screenshot({ path: join(output, 'text-send-320-dark.png') });
    assert.equal(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const send = f.page.getByRole('button', { name: '发送消息' });
    await send.click();
    await f.page.getByText(/发送结果未确认/).waitFor();
    assert.equal(await send.isDisabled(), true);
    assert.equal(f.state.sends.length, 1);
    await f.page.getByRole('button', { name: '查回执' }).click();
    await f.page.getByText('本机已接收。', { exact: true }).waitFor();
    assert.deepEqual(f.state.lookups, [{ id: f.state.sends[0].id }]);
    assert.equal(f.state.sends.length, 1);
    assert.equal(await input.textContent(), '');
    assert.deepEqual(f.errors, []);
    await f.context.close();
  }
  {
    const f = await fixture({ viewport: { width: 370, height: 650 }, colorScheme: 'light' });
    f.state.phase = 'ready'; f.state.canSend = true; f.state.canControl = true;
    f.state.controls = { localOnly: true, stop: 'turn-1', decisions: [
      { id: 'q1', kind: 'question', title: 'Question', text: '', options: ['Submit', 'Cancel'],
        form: [{ text: '这轮先验证哪部分？', options: ['只验证手机', '验证两端'], custom: true }] },
      { id: 'p1', kind: 'plan', title: 'Plan', text: '## 联调计划\n\n- 核对双方状态\n- 检查重连', options: ['批准计划', '要求修改', '继续规划'] },
    ] };
    await f.open();
    await f.page.getByRole('button', { name: /排查连接/ }).click();
    const input = f.page.getByRole('textbox', { name: '消息', exact: true });
    await input.fill('本机保留这条手机草稿');
    const reader = f.page.locator('.web-reader-history');
    const before = await input.boundingBox();
    await reader.evaluate(el => { el.scrollTop = 220; });
    await f.page.getByRole('button', { name: '回到底部' }).waitFor();
    assert.equal((await input.boundingBox()).y, before.y, 'reading old messages does not move the input');
    await f.page.getByRole('button', { name: '回到底部' }).click();
    await f.page.getByRole('button', { name: '回答问题' }).click();
    await f.page.getByRole('radio', { name: '验证两端' }).check();
    await f.page.screenshot({ path: join(output, 'takeover-question-370-light.png') });
    await f.page.getByRole('button', { name: '提交', exact: true }).click();
    await f.page.getByText('已提交到本机。').waitFor();
    assert.deepEqual(f.state.actions[0], { id: 'q1', option: 0, form: { q0: '1' } });
    await f.page.getByRole('button', { name: '审阅计划' }).click();
    await f.page.getByRole('heading', { name: '联调计划' }).waitFor();
    await f.page.getByRole('button', { name: '要求修改' }).click();
    assert.deepEqual(f.state.actions[1], { id: 'p1', option: 1 });
    await f.page.getByRole('button', { name: '停止当前轮' }).click();
    await f.page.getByText('已停止当前轮。').waitFor();
    assert.deepEqual(f.state.actions[2], { id: 'turn-1' });
    assert.equal(await input.textContent(), '本机保留这条手机草稿');
    await f.page.setViewportSize({ width: 320, height: 420 });
    await f.page.waitForFunction(() => document.querySelector('.web-reader-dock').getBoundingClientRect().bottom <= innerHeight);
    assert.equal(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(f.errors, []);
    await f.context.close();
  }
  {
    const f = await fixture();
    f.state.phase = 'ready';
    f.state.activity = [{ id: 'session', status: 'running' }];
    await f.open();
    await f.page.getByRole('button', { name: /排查连接/ }).click();
    await f.page.getByText('可以阅读 Markdown', { exact: true }).waitFor();
    const live = text => ({ messages: [...transcriptMessages.slice(1),
      { position: 11, role: 'assistant', text, truncated: false }] });
    f.state.live = live('Live beginning.');
    await f.page.getByText('Live beginning.', { exact: true }).waitFor();
    assert.equal(await f.page.locator('.web-messages > article').count(), 11, 'the saved prefix stays in place');
    assert.equal(await f.page.getByText('Live beginning.', { exact: true }).evaluate(node => node.getBoundingClientRect().bottom <= innerHeight), true);
    const reader = f.page.locator('.web-reader-history');
    await reader.evaluate(el => { el.scrollTop = 240; });
    await f.page.getByRole('button', { name: '回到底部' }).waitFor();
    const scroll = await reader.evaluate(el => el.scrollTop);
    f.state.live = live('Live beginning.\n\nFinished reply.');
    f.state.activity = [];
    await f.page.getByText('Finished reply.', { exact: true }).waitFor();
    assert.equal(await reader.evaluate(el => el.scrollTop), scroll, 'streaming does not pull a reader back to the latest reply');
    await f.page.getByText('运行中', { exact: true }).waitFor({ state: 'detached' });
    assert.deepEqual(f.state.transcripts, ['/api/transcript/session']);
    f.state.rejectLive = true;
    f.state.phase = 'pair';
    await f.page.getByRole('heading', { name: '连接你的 Desktop' }).waitFor();
    assert.equal(await f.page.locator('.web-messages > article').count(), 0);
    assert.deepEqual(f.errors, []);
    await f.context.close();
  }
  {
    const f = await fixture();
    f.state.phase = 'ready';
    f.state.activity = [{ id: 'session', status: 'running' }, { id: 'other', status: 'failed' }];
    await f.open();
    const current = f.page.getByRole('button', { name: /排查连接/ });
    await current.getByRole('img', { name: '运行中' }).waitFor();
    await current.click();
    const header = f.page.locator('.web-reader-header');
    await header.getByText('运行中').waitFor();
    await f.page.getByText('可以阅读 Markdown', { exact: true }).waitFor();
    assert.equal(await f.page.locator('.web-transcript').getByText('失败').count(), 0);
    await f.page.screenshot({ path: join(output, 'transcript-activity.png') });
    f.state.activity = [{ id: 'session', status: 'waiting' }];
    await header.getByText('等待确认').waitFor();
    assert.deepEqual(f.state.transcripts, ['/api/transcript/session'], 'a status update does not reload the transcript');
    f.state.activityFailure = true;
    await header.getByText('状态暂不可用').waitFor();
    assert.equal(await header.getByText('等待确认').count(), 0);
    f.state.activityFailure = false;
    f.state.activity = [];
    await header.getByText('状态暂不可用').waitFor({ state: 'detached' });
    assert.equal(await header.locator('.web-task-status').count(), 0, 'idle sessions have no badge');
    f.state.phase = 'pair';
    await f.page.getByRole('heading', { name: '连接你的 Desktop' }).waitFor();
    assert.equal(await f.page.locator('.web-transcript, .web-project').count(), 0);
    assert.deepEqual(f.errors, []);
    await f.context.close();
  }
  {
    const f = await fixture();
    f.state.phase = 'ready';
    await f.open();
    await f.page.getByRole('button', { name: /排查连接/ }).click();
    await f.page.getByText('可以阅读 Markdown', { exact: true }).waitFor();
    f.state.phase = 'pair';
    await f.page.getByRole('button', { name: '刷新正文' }).click();
    await f.page.getByRole('heading', { name: '连接你的 Desktop' }).waitFor();
    assert.equal(await f.page.locator('.web-transcript, .web-project').count(), 0);
    assert.deepEqual(f.errors, []);
    await f.context.close();
  }
  {
    const f = await fixture();
    f.state.failBootstrap = 1;
    await f.open();
    await f.page.getByRole('alert').waitFor();
    await f.page.getByRole('button', { name: '重新连接' }).click();
    await f.page.getByRole('heading', { name: '连接你的 Desktop' }).waitFor();
    assert.deepEqual(f.errors, []);
    await f.context.close();
  }
  {
    const f = await fixture();
    f.state.phase = 'ready';
    let release;
    f.state.catalogWait = new Promise(resolve => { release = resolve; });
    await f.open();
    await f.page.waitForFunction(() => document.querySelector('.web-directory'));
    while (!f.state.catalogs) await new Promise(resolve => setTimeout(resolve, 10));
    await f.visibility('hidden');
    assert.equal(await f.page.locator('.web-directory').count(), 0);
    f.state.phase = 'pair';
    await f.visibility('visible');
    await f.page.getByRole('heading', { name: '连接你的 Desktop' }).waitFor();
    release();
    await f.page.waitForTimeout(100);
    assert.equal(await f.page.locator('.web-project').count(), 0, 'a late old catalog cannot restore revoked content');
    assert.deepEqual(f.errors, []);
    await f.context.close();
  }
  {
    const f = await fixture();
    let release;
    f.state.browserWorkspace = false;
    f.state.claimWait = new Promise(resolve => { release = resolve; });
    await f.open(); await f.pair();
    while (!f.state.claims) await new Promise(resolve => setTimeout(resolve, 10));
    await f.page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await f.page.getByRole('button', { name: '重新连接' }).click();
    await f.page.waitForTimeout(100);
    assert.equal(f.state.bootstraps, 1, 'reconnect must wait for the cookie-changing claim');
    release();
    await f.page.getByText(catalog.sessions[0].name, { exact: true }).waitFor();
    await f.page.getByRole('button', { name: '断开此设备' }).click();
    await f.page.getByRole('heading', { name: '连接你的 Desktop' }).waitFor();
    assert.equal(f.state.disconnects, 1, 'the claimed identity uses its rotated CSRF token');
    assert.deepEqual(f.errors, []);
    await f.context.close();
  }
  workbench = await previewWebRemote({ port: 5216, outDir });
  const workbenchUrl = workbench.resolvedUrls.local[0];
  for (const [width, height, colorScheme] of [[320, 700, 'light'], [412, 860, 'dark'], [1440, 900, 'dark'], [1440, 900, 'light']]) {
    const mobile = width < 1080;
    const context = await browser.newContext({ viewport: { width, height }, colorScheme, hasTouch: mobile, isMobile: mobile,
      reducedMotion: mobile && colorScheme === 'dark' ? 'reduce' : 'no-preference' });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(workbenchUrl);
    await page.getByRole('heading', { name: '布局核对' }).waitFor();
    await page.locator('.web-send').getByText('Ask', { exact: true }).waitFor();
    if (width === 412) {
      const [font] = await Promise.all([
        page.waitForResponse(response => /\/KaTeX_Size3-Regular-[^/]+\.woff2$/u.test(new URL(response.url()).pathname)),
        page.evaluate(() => document.fonts.load('16px "KaTeX_Size3"').then(faces => faces.length)),
      ]);
      assert.equal(font.status(), 200, 'the production CSP must allow the packaged formula font');
    }
    const editor = page.getByRole('textbox', { name: '消息' });
    const compose = async () => {
      await editor.focus();
      const focus = await editor.evaluate(input => {
        const field = input.closest('.composer');
        const style = getComputedStyle(field), rect = field.getBoundingClientRect();
        const gutter = Math.max(4, parseFloat(style.outlineWidth) + Math.max(0, parseFloat(style.outlineOffset)));
        const clipped = [];
        for (let parent = field.parentElement; parent; parent = parent.parentElement) {
          const css = getComputedStyle(parent), bounds = parent.getBoundingClientRect();
          const left = bounds.left + parent.clientLeft, top = bounds.top + parent.clientTop;
          if (/(auto|hidden|scroll|clip)/u.test(css.overflowX)
            && (rect.left - gutter < left - 0.5 || rect.right + gutter > left + parent.clientWidth + 0.5)) clipped.push('x');
          if (/(auto|hidden|scroll|clip)/u.test(css.overflowY)
            && (rect.top - gutter < top - 0.5 || rect.bottom + gutter > top + parent.clientHeight + 0.5)) clipped.push('y');
        }
        return { active: input === document.activeElement, outline: style.outlineStyle,
          width: style.outlineWidth, offset: style.outlineOffset, clipped,
          overflow: document.documentElement.scrollWidth > innerWidth };
      });
      assert.deepEqual(focus, { active: true, outline: 'solid', width: '1px', offset: '2px', clipped: [], overflow: false });
    };
    await compose();
    assert.equal(await page.locator('.web-rail[data-docked=true][open]').count(), mobile ? 0 : 2);
    await page.screenshot({ path: join(output, `workbench-${width}-${colorScheme}.png`), animations: 'disabled' });
    const summary = page.getByRole('button', { name: '会话摘要' });
    if (mobile) await summary.click();
    const task = page.getByRole('button', { name: /在 Via 验证键盘与重连/ });
    await task.click();
    await page.getByText('读旧消息时保持当前位置，键盘打开后也能发送。').waitFor();
    await page.screenshot({ path: join(output, `tasks-${width}-${colorScheme}.png`), animations: 'disabled' });
    if (mobile && colorScheme === 'dark') {
      assert.equal(await page.getByRole('dialog', { name: '摘要面板' }).evaluate(node => getComputedStyle(node).animationName), 'none');
    }
    await page.getByRole('tab', { name: '本轮变更' }).click();
    await page.getByRole('button', { name: '预览变更 Desktop/web-remote/style.css' }).click();
    const diff = page.getByRole('region', { name: 'Desktop/web-remote/style.css 变更预览' });
    await diff.getByText(/safe-area-inset-bottom/).waitFor();
    for (const selector of ['.turn-change-totals', '.turn-file-stats']) {
      const counts = await page.locator(`.web-changes ${selector} .diff-count`).evaluateAll(nodes => nodes.map(node => {
        const style = node.querySelector('number-flow-react')?.shadowRoot?.querySelector('style');
        return { count: node.getAttribute('data-count'), styled: !!style?.sheet?.cssRules.length };
      }));
      assert.deepEqual(counts, [{ count: '2', styled: true }, { count: '1', styled: true }],
        `${selector}: the production CSP must allow the digit-strip stylesheet`);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (width === 320) {
      const scroll = await diff.evaluate(node => {
        const { left, right } = node.getBoundingClientRect();
        node.scrollLeft = node.scrollWidth;
        const offset = node.scrollLeft;
        node.scrollLeft = 0;
        return { withinViewport: left >= 0 && right <= innerWidth, offset };
      });
      assert.equal(scroll.withinViewport, true);
      assert.ok(scroll.offset > 0, 'the long diff line can scroll within the drawer');
    }
    await page.screenshot({ path: join(output, `changes-${width}-${colorScheme}.png`), animations: 'disabled' });
    if (mobile) {
      await page.keyboard.press('Escape');
      assert.equal(await summary.evaluate(button => button === document.activeElement), true);
    }
    if (width === 412) {
      await page.setViewportSize({ width: 412, height: 390 });
      const maxHeight = await page.locator('.web-app').evaluate(node => node.getBoundingClientRect().height);
      assert.ok((await editor.boundingBox()).y < maxHeight);
      await compose();
      await page.screenshot({ path: join(output, 'workbench-keyboard-height-412-dark.png'), animations: 'disabled' });
      await page.setViewportSize({ width, height });
      await page.getByRole('button', { name: '返回会话目录' }).click();
      const drawer = page.getByRole('dialog', { name: '会话目录' });
      await drawer.getByRole('button', { name: '在 发布文档 新建会话' }).click();
      await drawer.waitFor({ state: 'hidden' });
      await page.locator('.web-home h2').getByText('发布文档', { exact: true }).waitFor();
      await editor.fill('手机新会话草稿');
      assert.equal(await page.getByRole('button', { name: '发送消息' }).isEnabled(), true);
    }
    if (width === 1440 && colorScheme === 'light') {
      const directory = page.getByRole('region', { name: '项目与会话' });
      const project = directory.getByRole('region', { name: '发布文档', exact: true });
      const fresh = project.getByRole('button', { name: '在 发布文档 新建会话' });
      const newChat = project.locator('button.web-session-link').filter({ has: page.getByText('新会话', { exact: true }) });
      await fresh.click();
      await page.locator('.web-home h2').getByText('发布文档', { exact: true }).waitFor();
      assert.equal(await newChat.count(), 0, 'opening a proposal creates no session');
      const sendPath = '**/api/project/phone-reference/send';
      let sends = 0;
      await page.route(sendPath, async route => {
        sends++;
        const accepted = await route.fetch();
        assert.equal(accepted.status(), 200);
        assert.equal((await accepted.json()).status, 'accepted');
        await route.abort('connectionreset');
      });
      await editor.fill('这条消息只能交付一次');
      await page.getByRole('button', { name: '发送消息' }).click();
      await page.getByText(/发送结果未确认/).waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await page.getByRole('button', { name: '重新连接' }).click();
      await page.getByRole('button', { name: '查回执' }).click();
      await page.getByText('这条消息只能交付一次', { exact: true }).waitFor();
      // The row's accessible name can still include the last observed task status.
      await newChat.and(project.locator('[aria-current="page"]')).waitFor();
      await page.getByText('核对完成。可在右侧查看任务清单与本轮变更。', { exact: true }).waitFor();
      assert.equal(await page.getByText('这条消息只能交付一次', { exact: true }).count(), 1);
      assert.equal(sends, 1);
      assert.equal(await newChat.count(), 1);
      const switchSession = async name => {
        await directory.getByRole('searchbox').fill(name);
        // The row's accessible name also announces the current activity.
        await directory.getByRole('button', { name }).click();
      };
      await switchSession('权限审批');
      await page.getByRole('region', { name: '任务接手' }).getByRole('button', { name: '权限审批' }).click();
      await page.getByRole('button', { name: '允许一次' }).click();
      await page.getByText('已提交到本机。').waitFor();
      await switchSession('停止当前轮');
      await page.locator('.web-send').getByRole('button', { name: '停止当前轮' }).click();
      await page.getByText('已停止当前轮。').waitFor();
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log(JSON.stringify({ status: 'passed', mode, coverage: ['pair/claim/disconnect', 'first-load errors',
    'identity/reconnect race', 'background authorization recheck', 'late catalog fencing', 'title escaping',
    '320/412/1024px', 'light/dark focus and overflow', 'transcript scrolling, pagination, back and revocation',
    'activity transitions, stale status clearing and revocation without refresh',
    'progressive prose updates, bottom follow and reading-position preservation',
    'read-only composer gate, explicit send and receipt lookup without replay',
    'fixed composer, return to latest, question and Plan responses, accurate stop request',
    'connected light/dark three-pane workbench, mobile project proposal, lost creation receipt and reconnect without replay',
    'shared task and diff presentation, digit strip styles and local math fonts under production CSP',
    'permission and stop, keyboard-height/composer focus and reduced motion'], output }));
} finally {
  await browser?.close();
  if (workbench) await new Promise(resolve => workbench.httpServer.close(resolve));
  await new Promise(resolve => server.httpServer.close(resolve));
}
