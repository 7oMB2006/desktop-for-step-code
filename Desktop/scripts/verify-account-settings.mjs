import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, realpath } from 'node:fs/promises';
import { mkdtemp } from './test-profile.mjs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { installRuntimeFixturePreload } from './runtime-transport-fixture.mjs';
import { waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';

const profile = await realpath(await mkdtemp(join(tmpdir(), 'desktop-account-settings-')));
const requests = [];
const server = createServer(async (req, res) => {
  try {
    let raw = '';
    for await (const chunk of req) { raw += chunk; assert.ok(raw.length < 1024 * 1024); }
    requests.push(JSON.parse(raw));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const [delta, finish_reason] of [[{ role: 'assistant', content: 'Thinking fixture reply.' }, null], [{}, 'stop']])
      res.write(`data: ${JSON.stringify({ id: 'account-thinking-fixture', object: 'chat.completion.chunk',
        created: 1, model: requests.at(-1).model, choices: [{ index: 0, delta, finish_reason }],
        ...(finish_reason ? { usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120,
          prompt_tokens_details: { cached_tokens: 50 } } } : {}) })}\n\n`);
    res.end('data: [DONE]\n\n');
  } catch {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const transportPreload = join(profile, 'estimate-transport.cjs');
await writeFile(transportPreload, `
const original = globalThis.fetch;
let transport = original;
const routed = (input, init) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (['api.stepfun.com', 'api.stepfun.ai'].includes(url.hostname))
    return transport(${JSON.stringify(`http://127.0.0.1:${server.address().port}/v1/chat/completions`)}, init);
  if (url.hostname === '127.0.0.1') return transport(input, init);
  throw new Error('Non-fixture model request blocked');
};
Object.defineProperty(globalThis, 'fetch', { configurable: true, get: () => routed,
  set: value => { if (value !== routed) transport = value; } });
`);
await mkdir('test-results', { recursive: true });
await mkdir(join(profile, 'step-runtime'), { recursive: true });
await writeFile(join(profile, 'step-runtime', 'config.toml'),
  '[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'zh', theme: 'light', workspaces: [] }));
const secret = 'isolated-account-fixture-only';
await writeFile(join(profile, 'step-runtime/auth.json'), JSON.stringify({ step: {
  type: 'oauth', access: secret, refresh: 'fixture', expires: Number.MAX_SAFE_INTEGER,
  profile: 'step_plan', uid: 'fixture-user-1042',
} }));
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
delete env.STEP_API_KEY;
let app;
try {
  const executablePath = process.env.DESKTOP_VERIFY_EXE;
  app = await electron.launch({ ...(executablePath ? { executablePath } : { args: [resolve('.')] }), env, timeout: 60000 });
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow, dialog }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
    dialog.showMessageBox = async () => ({ response: 1 });
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('heading', { name: /^(让想法阶跃星辰|星辰因你而阶跃)$/ }).waitFor();
  const initial = await page.evaluate(() => window.desktop.snapshot());
  if (!initial.draftId) {
    console.log('Account startup diagnostic:', { status: initial.status,
      errors: await page.locator('.app-error-banner, .modal-error').allTextContents() });
    await page.screenshot({ path: 'test-results/account-settings-startup-failure.png' });
  }
  assert.ok(initial.draftId, 'Account fixture requires a ready proposal before editing its draft');
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('Keep this unsent draft through login');
  await page.locator('.sidebar-settings').click();
  await page.getByText('UID fixture-user-1042', { exact: true }).waitFor();
  const account = await page.evaluate(async () => (await window.desktop.settings()).account);
  assert.equal(account.userId, 'fixture-user-1042');
  assert.equal(account.profile, 'step_plan');
  assert.equal(await page.locator('.account-channel').count(), 4);
  await page.locator('.account-status').waitFor();
  await mkdir('test-results', { recursive: true });
  await page.screenshot({ path: 'test-results/account-settings-light.png' });
  await page.getByRole('button', { name: '供应商', exact: true }).click();
  await page.getByText('自定义供应商', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '添加供应商', exact: true }).count(), 2);
  await page.screenshot({ path: 'test-results/provider-settings-light.png' });
  await page.getByRole('button', { name: '账户', exact: true }).click();
  await page.locator('.account-channel').nth(2).click();
  await page.getByLabel('API Key', { exact: true }).fill('fixture-key-to-discard');
  await page.locator('.account-channel').nth(3).click();
  assert.equal(await page.getByLabel('API Key', { exact: true }).evaluate(element => element.value), '');
  assert.equal(await page.getByRole('button', { name: '登录', exact: true }).isEnabled(), false);
  await page.getByLabel('API Key', { exact: true }).fill('isolated-api-fixture-only');
  const proposedBefore = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(proposedBefore.state.model.thinkingLevels, undefined, 'Fixture starts with the unauthenticated placeholder capability state');
  // Discovery becomes available after authentication; the existing proposal must refresh.
  await writeFile(join(profile, 'step-runtime/models.json'), JSON.stringify({ providers: {
    step: { apiKey: 'isolated-model-fixture-only', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions',
      models: [{ id: 'step-5-preview', name: 'Step thinking fixture', reasoning: true,
        thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: null, max: null },
        contextWindow: 32768, maxTokens: 2048 }] },
    'thinking-fixture': { apiKey: 'isolated-model-fixture-only', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions',
      models: [{
        id: 'step-thinking-alternative', name: 'Step alternate thinking fixture', reasoning: true,
        thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
        contextWindow: 32768, maxTokens: 2048 }] },
  } }));
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByText('API Key · 海外', { exact: true }).waitFor();
  const proposedAfter = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(proposedAfter.draftId, proposedBefore.draftId, 'Authentication refresh retains the proposal identity');
  assert.equal(proposedAfter.runtimeId, undefined, 'Authentication must not eagerly create a conversation');
  assert.deepEqual(proposedAfter.state.model.thinkingLevels, ['low', 'medium', 'high']);
  assert.equal(proposedAfter.state.thinkingLevel, 'medium');
  await page.locator('.settings-dialog > header').getByRole('button', { name: /^(?:Close|\u5173\u95ed)$/u }).click();
  assert.equal(await page.getByRole('textbox', { name: '消息', exact: true }).evaluate(element => element.value), 'Keep this unsent draft through login');
  await page.getByRole('button', { name: '模型与思考强度', exact: true }).click();
  const effort = page.getByRole('slider', { name: '思考强度', exact: true });
  await effort.waitFor();
  assert.equal(await effort.getAttribute('aria-valuemax'), '2', 'Fresh model levels reach the renderer without reopening a project');
  assert.equal(await page.getByText('暂无可用档位', { exact: true }).count(), 0);
  await page.screenshot({ path: 'test-results/account-thinking-after-login.png' });
  await effort.press('End');
  await waitForSessionFixtureSnapshot(page, snapshot => snapshot.state.thinkingLevel === 'high',
    'the selected account thinking level');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.desktop.command('set_model', { provider: 'thinking-fixture', modelId: 'step-thinking-alternative' }));
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).state.thinkingLevel, 'high', 'Fixture has a manually selected effort before it disappears');
  const catalog = JSON.parse(await readFile(join(profile, 'step-runtime/models.json'), 'utf8'));
  catalog.providers['thinking-fixture'].models[0].thinkingLevelMap.high = null;
  catalog.providers['thinking-fixture'].models[0].thinkingLevelMap.xhigh = 'xhigh';
  await writeFile(join(profile, 'step-runtime/models.json'), JSON.stringify(catalog));
  const refreshed = await page.evaluate(async () => {
    await window.desktop.login('platform_oversea', 'isolated-api-fixture-only');
    return window.desktop.snapshot();
  });
  assert.deepEqual(refreshed.state.model.thinkingLevels, ['low', 'xhigh'], 'Explicitly selected models take fresh capabilities instead of retaining the old object');
  assert.equal(refreshed.state.thinkingLevel, 'low', 'Removed manual effort falls back to the first available level');
  assert.equal(refreshed.draftId, proposedBefore.draftId);
  assert.equal(refreshed.sessions.length, 0);
  assert.equal(refreshed.runtimes.length, 0);
  // Official login owns the endpoint, regardless of models.json baseUrl overrides.
  await app.evaluate(installRuntimeFixturePreload, { preload: transportPreload, admin: false });
  const created = await page.evaluate(id => window.desktop.createDraftSession(id), refreshed.draftId);
  assert.equal(created.state.model.id, 'step-thinking-alternative');
  assert.equal(created.state.thinkingLevel, refreshed.state.thinkingLevel, 'Created runtime must use the effort displayed in the proposal, not its own model-switch fallback');
  await waitForSessionFixtureTools(page, created.runtimeId);
  await page.evaluate(runtimeId => window.desktop.command('prompt', { message: 'Verify the displayed thinking fallback' }, runtimeId), created.runtimeId);
  let replied = false;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const current = await page.evaluate(() => window.desktop.snapshot());
    if (!current.state.isStreaming && current.messages.some(message => message.role === 'assistant'
      && message.stopReason === 'stop' && message.content?.some(block => block.type === 'text' && block.text === 'Thinking fixture reply.'))) {
      replied = true; break;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(replied, 'First prompt receives the local fixture reply and settles');
  assert.equal(requests.length, 1, 'One first prompt reaches only the local model fixture');
  assert.equal(requests[0].model, 'step-thinking-alternative');
  assert.equal(requests[0].reasoning_effort, refreshed.state.thinkingLevel, 'First provider request matches the displayed effort');
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).estimate.groups.length, 0,
    'non-official providers never enter the official estimate ledger');
  await page.evaluate(runtimeId => window.desktop.command('set_model', { provider: 'step', modelId: 'step-5-preview' }, runtimeId), created.runtimeId);
  await waitForSessionFixtureTools(page, created.runtimeId);
  await page.evaluate(runtimeId => window.desktop.command('prompt', { message: 'Verify the official profile usage estimate' }, runtimeId), created.runtimeId);
  let estimated;
  const estimateDeadline = Date.now() + 60000;
  while (Date.now() < estimateDeadline) {
    const current = await page.evaluate(() => window.desktop.snapshot());
    if (!current.state.isStreaming && current.estimate?.active?.responses === 1) {
      assert.equal(current.messages.at(-1).stopReason, 'stop', 'official fixture must complete successfully');
      estimated = current.estimate; break;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(estimated, 'Official RPC response reaches the estimate ledger and settles');
  assert.equal(estimated.active.mode, 'api');
  assert.equal(estimated.active.currency, 'USD');
  assert.ok(Math.abs(estimated.active.amount - .000109) < 1e-10,
    `real RPC response uses cache-exclusive input and official USD rates: ${estimated.active.amount}`);
  assert.equal(requests.length, 2, 'both controlled prompts reach only the local fixture server');
  const nextDraft = await page.evaluate(() => window.desktop.beginSession());
  await page.locator('.sidebar-settings').click();
  assert.equal(await page.locator('.account-user-id').count(), 0);
  const apiAccount = await page.evaluate(async () => (await window.desktop.settings()).account);
  assert.equal(apiAccount.profile, 'platform_oversea');
  assert.equal(apiAccount.userId, undefined);
  const encrypted = await readFile(join(profile, 'step-runtime/auth.dpapi'));
  assert.equal(encrypted.includes(Buffer.from('isolated-api-fixture-only')), false);
  await assert.rejects(readFile(join(profile, 'step-runtime/auth.json')), { code: 'ENOENT' });
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await page.getByRole('button', { name: '暗', exact: true }).click();
  await page.getByRole('button', { name: '账户', exact: true }).click();
  await page.locator('html[data-theme="dark"]').waitFor();
  await page.screenshot({ path: 'test-results/account-settings-dark.png' });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(640, 720));
  await page.screenshot({ path: 'test-results/account-settings-narrow.png' });
  assert.equal(await page.locator('.settings-content').evaluate(element => element.scrollWidth > element.clientWidth), false);
  await writeFile(join(profile, 'step-runtime/models.json'), JSON.stringify({ providers: {} }));
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  try {
    await page.getByText('未登录', { exact: true }).waitFor();
  } catch (error) {
    const account = await page.evaluate(async () => (await window.desktop.settings()).account);
    console.log('Sign-out diagnostic:', { loggedIn: account.loggedIn, validity: account.validity,
      profile: account.profile, visibleStatus: await page.locator('.account-status').textContent(),
      errorBanner: await page.locator('.app-error-banner, .modal-error').allTextContents() });
    await page.screenshot({ path: 'test-results/account-settings-signout-failure.png' });
    throw error;
  }
  const signedOut = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(signedOut.draftId, nextDraft.draftId);
  assert.equal(signedOut.state.model.thinkingLevels, undefined, 'Signed-out proposal does not retain the authenticated catalog');
  assert.equal(signedOut.runtimeId, undefined);
  await page.getByRole('button', { name: '通用', exact: true }).click();
  await page.getByRole('dialog').getByLabel(/^(语言|Language)$/).selectOption('en');
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await page.getByText('Not signed in', { exact: true }).waitFor();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await page.locator('.account-login-area').evaluate(element => getComputedStyle(element).animationName), 'none');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1200, 800));
  await page.locator('.settings-dialog > header').getByRole('button', { name: /^(?:Close|\u5173\u95ed)$/u }).click();
  await app.evaluate(({ ipcMain }) => {
    const original = ipcMain._invokeHandlers.get('desktop');
    globalThis.accountFixture = { calls: 0, login: undefined, release: undefined, finished: false, logout: 0 };
    ipcMain.removeHandler('desktop');
    ipcMain.handle('desktop', async (event, method, ...args) => {
      if (method === 'settings') {
        const next = await original(event, method, ...args);
        if (++globalThis.accountFixture.calls === 2) {
          await new Promise(resolve => { globalThis.accountFixture.release = resolve; });
          globalThis.accountFixture.finished = true;
        }
        return { ...next, account: { loggedIn: true, validity: 'valid', profile: 'platform_cn' } };
      }
      if (method === 'login') {
        globalThis.accountFixture.login = { profile: args[0], matches: args[1] === 'overseas-race-fixture' };
        throw new Error('Fixture login intercepted');
      }
      if (method === 'logout') {
        if (++globalThis.accountFixture.logout === 1)
          throw new Error('account-remote:remote-input-pending:' + encodeURIComponent('Feishu QA session'));
        return { remotePaused: true };
      }
      return original(event, method, ...args);
    });
  });
  await page.locator('.sidebar-settings').click();
  await page.locator('.account-channel.is-selected').filter({ hasText: 'Mainland China' }).waitFor();
  await page.locator('.settings-dialog > header').getByRole('button', { name: /^(?:Close|\u5173\u95ed)$/u }).click();
  await page.locator('.sidebar-settings').click();
  await page.locator('.account-channel').nth(3).click();
  await page.getByLabel('API Key', { exact: true }).fill('overseas-race-fixture');
  await assert.doesNotReject(async () => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await app.evaluate(() => Boolean(globalThis.accountFixture.release))) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Delayed settings fixture not ready');
  });
  await app.evaluate(() => globalThis.accountFixture.release());
  await page.getByText('API Key · Mainland China', { exact: true }).waitFor();
  assert.match(await page.locator('.account-channel.is-selected').innerText(), /International/);
  assert.equal(await page.getByLabel('API Key', { exact: true }).evaluate(element => element.value), 'overseas-race-fixture');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'Fixture login intercepted' }).waitFor();
  assert.deepEqual(await app.evaluate(() => globalThis.accountFixture.login), { profile: 'platform_oversea', matches: true });
  const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
  await signOut.click();
  await page.locator('.account-remote-feedback [role="alert"]').filter({ hasText: 'Feishu QA session' }).waitFor();
  await page.getByRole('button', { name: 'Open Remote Access', exact: true }).waitFor();
  await signOut.click();
  await page.locator('.account-remote-feedback [role="status"]').filter({ hasText: 'Feishu remains paired' }).waitFor();
  await page.screenshot({ path: 'test-results/account-settings-remote-feedback.png' });
  assert.deepEqual(errors, []);
  console.log('Account channels, UID projection, credential states, API login/logout, thinking fallback through the first provider request, themes and narrow layouts passed with isolated fixtures.');
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  if (app) await app.close();
}
