import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { mkdtemp } from './test-profile.mjs';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { closeDesktopFixture } from './close-desktop-fixture.mjs';
import { waitForNewSessionButton, waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const profile = await mkdtemp(join(tmpdir(), 'step-message-feedback-'));
const workspace = join(profile, 'workspace');
await mkdir(workspace);
await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'zh', theme: 'dark', workspaces: [workspace], autoCheckUpdates: false }));
const sessions = join(profile, 'step-runtime', 'sessions');
await mkdir(sessions, { recursive: true });
await writeFile(join(profile, 'step-runtime', 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
await writeFile(join(profile, 'step-runtime', 'models.json'), JSON.stringify({ providers: { fixture: {
  baseUrl: 'http://127.0.0.1:9/v1', api: 'openai-completions', apiKey: 'local-feedback-only',
  models: [{ id: 'fixture', name: 'Feedback fixture', input: ['text', 'image'], contextWindow: 32768, maxTokens: 2048 }],
} } }));
await writeFile(join(sessions, 'feedback-history.jsonl'), [
  { type: 'session', version: 3, id: 'feedback-history', cwd: workspace, timestamp: new Date().toISOString() },
  { type: 'message', id: 'user-1', parentId: null, timestamp: new Date().toISOString(),
    message: { role: 'user', content: '历史用户消息不播放发送动画。', timestamp: Date.now() } },
].map(entry => JSON.stringify(entry)).join('\n') + '\n');
await mkdir('test-results', { recursive: true });
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const executablePath = process.env.DESKTOP_VERIFY_EXE;
const app = await launchDesktopAcceptance(electron, { ...(executablePath ? { executablePath } : { args: [resolve('.')] }), env, timeout: 60000 });
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow, clipboard }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.webContents.setBackgroundThrottling(false);
    window.setSize(1200, 850);
    // Substitute only the final OS write; retain production IPC and validation.
    globalThis.feedbackClipboard = { original: clipboard.writeText, values: [], fail: false };
    clipboard.writeText = async text => {
      if (globalThis.feedbackClipboard.fail) throw new Error('Fixture native clipboard failure');
      globalThis.feedbackClipboard.values.push(text);
    };
  });
  await waitForNewSessionButton(page, 'dark');
  const history = await page.evaluate(async () => (await window.desktop.snapshot()).sessions.find(session => session.id === 'feedback-history'));
  assert.ok(history, 'isolated history fixture must be discoverable');
  // Use the normal history action so both the runtime and React receive the snapshot.
  await page.locator('.session-row[data-reorder-id="feedback-history"]').click();
  await page.locator('.message.user').first().waitFor();
  const bound = await waitForSessionFixtureSnapshot(page, snapshot => snapshot.runtimeId
    && snapshot.state?.sessionId === history.id, 'history runtime binding');
  await waitForSessionFixtureTools(page, bound.runtimeId);
  assert.equal(await page.locator('.message.user').first().evaluate(element => element.getAnimations().length), 0);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error('Browser clipboard must not be used'); };
  });
  await assert.rejects(page.evaluate(() => window.desktop.copyText({ text: 'not a string' })), /Invalid text/);
  await assert.rejects(page.evaluate(() => window.desktop.copyText('x'.repeat(2000001))), /Invalid text/);
  assert.equal(await app.evaluate(() => globalThis.feedbackClipboard.values.length), 0);
  const emit = events => app.evaluate(({ BrowserWindow }, events) => {
    for (const event of events) BrowserWindow.getAllWindows()[0].webContents.send('runtime-event', event);
  }, events);
  const answer = '回复正文保留 **Markdown**。\n\n```ts\nconst value = 1;\n```\n\n第二段正文。';
  await emit([{ type: 'message_start', message: { role: 'assistant', content: [
    { type: 'thinking', thinking: '思考内容不能混入回复复制。' },
    { type: 'toolCall', id: 'copy-tool', name: 'read_file', arguments: { path: 'fixture.md' } },
    { type: 'text', text: answer },
  ] } }]);
  const userCopy = page.locator('.message.user').first().getByRole('button', { name: '复制', exact: true });
  await page.locator('.message.user').first().hover();
  await userCopy.click();
  await userCopy.locator('.lucide-check').waitFor();
  assert.equal(await app.evaluate(() => globalThis.feedbackClipboard.values.at(-1)), '历史用户消息不播放发送动画。');
  const assistant = page.locator('.message.assistant').last();
  await assistant.locator('.assistant-actions').getByRole('button', { name: '复制', exact: true }).click();
  assert.equal(await app.evaluate(() => globalThis.feedbackClipboard.values.at(-1)), answer);
  const codeCopy = assistant.locator('.code-header').getByRole('button', { name: '复制', exact: true });
  await codeCopy.click();
  assert.equal(await app.evaluate(() => globalThis.feedbackClipboard.values.at(-1)), 'const value = 1;\n');
  await app.evaluate(() => { globalThis.feedbackClipboard.fail = true; });
  await codeCopy.click();
  await page.getByRole('alert').filter({ hasText: 'Fixture native clipboard failure' }).waitFor();
  assert.equal(await codeCopy.locator('.lucide-check').count(), 0, 'failed copy must not retain success feedback');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await app.evaluate(() => { globalThis.feedbackClipboard.fail = false; });
  await codeCopy.click();
  await codeCopy.locator('.lucide-check').waitFor();

  const snapshot = await page.evaluate(() => window.desktop.snapshot());
  await app.evaluate(({ ipcMain }, snapshot) => {
    globalThis.feedbackFixture = { snapshot, calls: [], queue: [], fail: false };
    const original = ipcMain._invokeHandlers.get('desktop');
    ipcMain.removeHandler('desktop');
    ipcMain.handle('desktop', async (event, method, ...args) => {
      const fixture = globalThis.feedbackFixture;
      if (method === 'snapshot') return fixture.snapshot;
      if (method === 'command') {
        fixture.calls.push(args);
        if (args[0] === 'prompt') {
          if (fixture.fail) {
            await original(event, 'composerRestore', { owner: { sessionId: snapshot.state.sessionId }, token: args[1].composerReceipt });
            throw new Error('Fixture prompt failure');
          }
          const { images, message } = args[1];
          fixture.queue.push({ role: 'user', content: images?.length ? [...images, { type: 'text', text: message }] : message, timestamp: Date.now() });
        }
        return {};
      }
      return original(event, method, ...args);
    });
  }, snapshot);
  // Pause the paint layer without delaying admission or moving the working indicator.
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const result = animate.apply(this, args);
      if (this.matches('.message-glide,.message-image-glide') || result.id === 'user-arrival') { result.pause(); result.currentTime = 70; }
      return result;
    };
  });
  const input = page.getByRole('textbox', { name: '消息', exact: true });
  const queued = () => app.evaluate(() => globalThis.feedbackFixture.queue.length);
  const waitForPrompt = async () => {
    for (let i = 0; i < 100 && !(await queued()); i++) await page.waitForTimeout(25);
    assert.equal(await queued(), 1, 'one prompt before admission');
    await page.waitForFunction(() => document.querySelector('.main-conversation-composer > .composer-input')?.value === '',
      undefined, { timeout: 2000 });
  };
  const admit = () => app.evaluate(({ BrowserWindow }) => {
    const fixture = globalThis.feedbackFixture;
    const message = fixture.queue.shift();
    fixture.snapshot.messages.push(message);
    const window = BrowserWindow.getAllWindows()[0];
    window.webContents.send('runtime-event', { type: 'message_start', message });
    window.webContents.send('runtime-event', { type: 'agent_start' });
  });
  await input.evaluate(element => {
    const transfer = new DataTransfer();
    const canvas = document.createElement('canvas');
    canvas.width = 120; canvas.height = 90;
    const ctx = canvas.getContext('2d');
    for (let i = 0; i < 9; i++) {
      ctx.fillStyle = `hsl(${i * 40} 45% 50%)`;
      ctx.fillRect(0, 0, 120, 90);
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
      transfer.items.add(new File([bytes], `${i}.png`, { type: 'image/png' }));
    }
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => document.querySelectorAll('.attachments .attachment-card.image img').length === 9);
  await page.locator('.attachments img').evaluateAll(images => Promise.all(images.map(i => i.decode())));
  await input.fill('九张图片');
  await input.press('Enter');
  await waitForPrompt();
  await admit();
  const album = page.locator('.user-message-images[data-image-count="9"]');
  await album.waitFor();
  assert.equal(await page.locator('body > .message-image-glide').count(), 9);
  await page.evaluate(() => document.getAnimations().filter(a => ['image-glide', 'message-glide'].includes(a.id)).forEach(a => a.finish()));
  await page.locator('body > .message-image-glide').first().waitFor({ state: 'detached' });
  const checkAlbum = () => album.evaluate(el => {
    const tiles = [...el.querySelectorAll('img')].map(i => i.getBoundingClientRect());
    return tiles.length === 9 && tiles.every((tile, i) => tile.width > 0 && tile.left >= 0 && tile.right <= innerWidth
      && tiles.slice(0, i).every(other => other.right <= tile.left || other.bottom <= tile.top));
  });
  assert.ok(await checkAlbum());
  await album.locator('img').last().click();
  await page.locator('.attachment-preview-image img').waitFor();
  await page.keyboard.press('Escape');
  await emit([{ type: 'agent_end', messages: [] }, { type: 'agent_settled' }]);
  await input.fill('发送后的轻量落定动画。');
  const source = await input.locator('.composer-text').boundingBox();
  await input.press('Enter');
  await waitForPrompt();
  assert.equal(await input.evaluate(element => element.value), '', 'sending must clear immediately, without waiting for motion');
  assert.equal(await app.evaluate(() => globalThis.feedbackFixture.queue.length), 1);
  await admit();
  const arriving = page.locator('.message.user').last();
  await arriving.getByText('发送后的轻量落定动画。', { exact: true }).waitFor();
  const flight = page.locator('.message-glide');
  await flight.waitFor({ timeout: 5000 });
  const intermediate = await arriving.evaluate(element => ({ opacity: Number(getComputedStyle(element).opacity), height: element.offsetHeight }));
  assert.equal(intermediate.opacity, 0, 'the layout row is reserved without painting a duplicate');
  const destination = await arriving.locator('.message-body > p').boundingBox();
  const mid = await flight.locator('p').boundingBox();
  assert.equal(await flight.evaluate(el => el.getAnimations()[0].effect.getTiming().duration), 285);
  assert.ok(mid.x > source.x && mid.x < destination.x && mid.y < source.y && mid.y > destination.y);
  assert.ok((mid.x - source.x) / (destination.x - source.x) > .6 && (source.y - mid.y) / (source.y - destination.y) < .2);
  const pulse = page.locator('.working');
  const pulseBefore = await pulse.boundingBox();
  await page.screenshot({ path: 'test-results/user-send-mid-animation.png', animations: 'allow' });
  await flight.evaluate(element => { element.getAnimations()[0].currentTime = 284.9; });
  const landing = await flight.locator('p').boundingBox();
  assert.ok(Math.abs(landing.x - destination.x) < .5 && Math.abs(landing.y - destination.y) < .5,
    `glide must land on the text: ${JSON.stringify({ landing, destination })}`);
  await flight.evaluate(element => element.getAnimations()[0].finish());
  await flight.waitFor({ state: 'detached' });
  assert.equal(await arriving.evaluate(element => getComputedStyle(element).opacity), '1');
  assert.equal(await arriving.evaluate(element => element.offsetHeight), intermediate.height, 'motion must not animate transcript height');
  assert.ok(Math.abs((await pulse.boundingBox()).y - pulseBefore.y) < 1, 'user arrival must not move the pulse');
  await emit([{ type: 'message_start', message: { role: 'assistant', content: [{ type: 'text', text: '正在处理新消息。' }] } }]);
  assert.equal(await arriving.evaluate(element => element.getAnimations().length), 0, 'response updates must not replay arrival');
  const userCount = await page.locator('.message.user').count();
  await input.fill('执行中加入队列的消息。');
  await page.locator('.composer-action-button').click();
  await waitForPrompt();
  assert.equal(await input.evaluate(element => element.value), '');
  assert.equal(await page.locator('.message.user').count(), userCount, 'queued messages must not imply they have entered the transcript');
  await admit();
  await page.locator('.message.user').last().getByText('执行中加入队列的消息。', { exact: true }).waitFor();
  assert.equal(await flight.count(), 0);
  assert.equal(await page.locator('.message.user').last().evaluate(element => element.getAnimations().length), 1);
  await page.locator('.message.user').last().evaluate(element => element.getAnimations().forEach(animation => animation.finish()));
  await app.evaluate(() => { globalThis.feedbackFixture.fail = true; });
  await input.fill('失败后恢复输入草稿。');
  await input.press('Enter');
  await page.getByRole('alert').filter({ hasText: 'Fixture prompt failure' }).waitFor();
  assert.equal(await input.evaluate(element => element.value), '失败后恢复输入草稿。');
  assert.equal(await page.locator('.message.user').count(), userCount + 1);
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await app.evaluate(() => { globalThis.feedbackFixture.fail = false; });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await input.fill('减少动态效果时立即显示。');
  await input.press('Enter');
  await waitForPrompt();
  await admit();
  await page.locator('.message.user').last().getByText('减少动态效果时立即显示。', { exact: true }).waitFor();
  assert.equal(await page.locator('.message.user').last().evaluate(element => element.getAnimations().length), 0);
  assert.equal(await flight.count(), 0);

  const longDraft = '第1行：输入框使用原生细滚动条。\n'.repeat(40);
  await input.fill(longDraft);
  assert.ok(await input.evaluate(element => element.scrollHeight > element.clientHeight));
  const scrollStyle = await input.evaluate(element => ({
    width: getComputedStyle(element, '::-webkit-scrollbar').width,
    track: getComputedStyle(element, '::-webkit-scrollbar-track').backgroundColor,
    buttons: getComputedStyle(element, '::-webkit-scrollbar-button').display,
  }));
  assert.equal(scrollStyle.width, '4px');
  assert.equal(scrollStyle.track, 'rgba(0, 0, 0, 0)', 'scrollbar track stays transparent');
  assert.equal(scrollStyle.buttons, 'none', 'trackless scrollbar has no end buttons');
  await input.evaluate(element => { element.scrollTop = 100; });
  const inputBefore = await input.evaluate(element => element.scrollTop);
  const conversationBefore = await page.locator('.conversation').evaluate(element => element.scrollTop);
  const inputBounds = await input.boundingBox();
  await page.mouse.move(inputBounds.x + inputBounds.width / 2, inputBounds.y + inputBounds.height / 2);
  await page.mouse.wheel(0, 180);
  await page.waitForFunction(previous => document.querySelector('.composer > .composer-input').scrollTop > previous, inputBefore);
  assert.equal(await page.locator('.conversation').evaluate(element => element.scrollTop), conversationBefore);
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await page.locator('.composer-wrap').screenshot({ path: `test-results/composer-native-scroll-${theme}.png` });
  }
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setMinimumSize(560, 600);
    win.setSize(560, 760);
  });
  await page.waitForFunction(() => innerWidth <= 600);
  assert.ok(await checkAlbum());
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.locator('.composer-wrap').screenshot({ path: 'test-results/composer-native-scroll-narrow.png' });
  await input.fill('');
  assert.equal(await input.evaluate(element => element.scrollHeight > element.clientHeight), false);
  assert.deepEqual(errors, []);
  console.log('Message feedback passed: real text-copy IPC/validation/failure, user/assistant/code, history without motion, Enter/click/queue/failure, reduced motion, unchanged pulse and native input scrolling.');
} finally {
  await closeDesktopFixture(app);
}
