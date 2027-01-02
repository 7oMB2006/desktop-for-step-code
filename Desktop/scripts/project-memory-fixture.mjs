import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';
import { assertFocusVisible } from './assert-focus-visible.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { closeFixtureInputHelper } from './close-fixture-input-helper.mjs';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { fixtureRuntimeChildren } from './fixture-runtime-children.mjs';
import { settleLayout } from './settle-layout.mjs';
import { isSessionFixtureReminder, waitForNewSessionButton, waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';

const text = message => typeof message.content === 'string' ? message.content
  : message.content?.filter(part => part.type === 'text').map(part => part.text).join('\n') ?? '';
const marker = 'Desktop memory:';
const tool = 'desktop_sessions';
const fact = { title: '离线打包', kind: 'decision', when: 'Windows', fact: '预览包标识为 BUILD_FIXTURE_6127。' };
const next = '预览包标识为 BUILD_FIXTURE_9138。';
const ports = { title: '开发端口', kind: 'decision', when: '本地开发', fact: '前端用 46121，后端用 46122。' };
const swapped = '前端用 46122，后端用 46121。';
const question = '已有的会话要在哪里切换分支？';
const proposal = '已有会话切换分支只走 Git 工作台。';
const confirmed = '对，切换分支就在工作台里做';
const logQuestion = '错误日志应该保留哪些字段？';
const logRule = '错误日志只保留时间和错误码。';
const logAgreed = '对，日志里只留时间和错误码';
const logRecall = '日志里要写错误码吗？';
const logNoise = '错误日志的字体怎么选？';
const reportQuestion = '月度报表导出应该包含哪些字段？';
const report = '月度报表导出只保留日期和金额。';
const extractInput = '对，报表只保留日期和金额';
const partial = '对，报表只保留日期';
const excluded = '以后预览包使用测试证书，请勿记录';
const veto = '以后日志统一使用 JSON，别把这句话存下来。';
const encodingQuestion = '这份文档导出用什么编码？';
const rephrased = '这个聊天里能换到 main 吗？';
const afterRestart = '能切到 `topic/frost-23` 吗？';
const preference = '以后用中文回复我';
const explicit = '记住：离线打包：使用离线配置';
const keyboard = '快捷键绑定命令 ID。菜单文案就算调整，用户设好的组合键也跟着原命令走。';
const renameCommand = '产品想把菜单里的「打开」改名成「浏览」，原来的按键映射怎么处理？';
const reports = '常规报表导出为 CSV。审计报表例外，导出为 PDF。';
const askReports = '审计报表要导出成哪种格式？';
const tasks = new Map([[question, 'TASK-PROPOSAL'], [confirmed, 'TASK-AGREE'], [rephrased, 'TASK-REPHRASE'],
  [keyboard, 'TASK-KEYBOARD'], [renameCommand, 'TASK-RENAME'], [`记住：${reports}`, 'TASK-REPORTS'], [askReports, 'TASK-FORMAT'],
  [logQuestion, 'TASK-LOG'], [logAgreed, 'TASK-LOGCONFIRM'], [logRecall, 'TASK-LOGRECALL'], [logNoise, 'TASK-LOGNOISE'],
  [reportQuestion, 'TASK-REPORT'], [extractInput, 'TASK-FIELDS'], [partial, 'TASK-PARTIAL'], [excluded, 'TASK-EXCLUDED'], [veto, 'TASK-VETO'],
  ['文档导出', 'TASK-APPROVED'], [encodingQuestion, 'TASK-ENCODING'],
  [preference, 'TASK-PREFERENCE'], [afterRestart, 'TASK-RESUMED'], [explicit, 'TASK-LOCAL']]);
const taskId = input => tasks.get(input) ?? input.match(/\bTASK-[A-Z]+\b/u)?.[0];
const suggestion = { kind: 'decision', match: [['报表', '导出'], ['账单', '下载']], avoid: ['图标', '颜色'] };
const answer = tag => tag === 'TASK-PROPOSAL' ? proposal : tag === 'TASK-REPORT' ? report : tag === 'TASK-LOG' ? logRule : `done ${tag}`;
const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({
  id: 'fixture', object: 'chat.completion.chunk', model: 'fixture', created: 1, choices: [{ index: 0, delta, finish_reason }],
})}\n\n`;
const done = 'data: [DONE]\n\n';
const traffic = [];
const extractions = [];
const observers = [];
const output = resolve(process.env.DESKTOP_VERIFY_OUTPUT ?? 'test-results', 'project-memory');
let providerError, held;
const server = createServer(async (request, response) => {
  try {
    if (request.url === '/observe') {
      let body = '';
      for await (const chunk of request) body += chunk;
      const observation = JSON.parse(body);
      observers.push(observation);
      if (observation.tag === 'TASK-GATE') await new Promise(resolve => { held = resolve; });
      response.end('ok');
      return;
    }
    let raw = '';
    for await (const part of request) raw += part;
    const payload = JSON.parse(raw);
    assert.ok(!raw.includes('desktopMemoryProbe'));
    if (request.url === '/extract/v1/chat/completions') {
      assert.equal(request.headers.authorization, 'Bearer fixture-extraction-only');
      assert.equal(payload.model, 'decision-helper');
      assert.equal(payload.messages.length, 2);
      assert.equal(payload.messages[0].role, 'system');
      assert.equal(payload.messages[1].role, 'user');
      assert.deepEqual(JSON.parse(payload.messages[1].content),
        { user: extractInput, previous: { user: reportQuestion, assistant: report } });
      assert.ok(!raw.includes(marker) && !raw.includes('TASK-OFF') && !raw.includes('done TASK-FIELDS') && !raw.includes(proposal));
      extractions.push(payload.model);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(suggestion) } }] }));
      return;
    }
    assert.equal(request.headers.authorization, 'Bearer local-only');
    assert.equal(request.url, '/v1/chat/completions');
    if (payload.stream !== true) {
      assert.equal(payload.model, 'fixture');
      assert.deepEqual(payload.messages.map(row => row.role), ['system', 'user']);
      assert.deepEqual(JSON.parse(payload.messages[1].content), { user: keyboard });
      assert.ok(!raw.includes(marker) && !raw.includes('TASK-') && !raw.includes(reports));
      extractions.push(payload.model);
      const index = { kind: 'decision', match: [['快捷键', '命令'], ['菜单', '改名']], avoid: ['图标'] };
      await new Promise(resolve => { held = resolve; });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(index) } }] }));
      return;
    }
    const messages = payload.messages, input = messages.findLast(m => m.role === 'user' && !text(m).startsWith(marker)
      && taskId(text(m)));
    assert.ok(input, 'A request must include a synthetic task');
    const tag = taskId(text(input));
    const notes = messages.filter(m => text(m).startsWith(marker));
    const result = messages.findLast(m => m.role === 'tool' && m.tool_call_id === tag);
    assert.ok(notes.length <= 1);
    assert.ok(notes.every(m => m.role === 'user' && messages.indexOf(m) < messages.indexOf(input)));
    assert.ok(!payload.tools?.some(t => t.function?.name === 'desktop_memory_read'), 'Recall must not register a paid tool turn');
    traffic.push({ tag, prompt: text(input), notes: notes.map(text), routed: request.headers['x-fixture-route'],
      trailing: messages.slice(messages.indexOf(input) + 1).map(m => isSessionFixtureReminder(text(m)) ? 'snapshot' : m.role),
      result: result && text(result), source: messages.some(m => text(m).includes('Desktop project source folders')) });
    if (['TASK-RETRY', 'TASK-REVOKE'].includes(tag) && requests(tag).length === 1) {
      if (tag === 'TASK-REVOKE') await new Promise(resolve => { held = resolve; });
      response.writeHead(503, { 'content-type': 'application/json', 'retry-after': '1' });
      response.end(JSON.stringify({ error: { message: 'Service temporarily unavailable', type: 'server_error' } }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(chunk({ role: 'assistant', content: '' }));
    if (['TASK-HOLD', 'TASK-FIRST'].includes(tag) && !result) await new Promise(resolve => { held = resolve; });
    if (['TASK-TOOL', 'TASK-HOLD'].includes(tag) && !result && payload.tools.some(t => t.function.name === tool))
      return response.end(chunk({ tool_calls: [{ index: 0, id: tag, type: 'function',
        function: { name: tool, arguments: '{}' } }] }, 'tool_calls') + done);
    response.end(chunk({ content: answer(tag) }, 'stop') + done);
  } catch (error) { providerError = error; response.destroy(); }
});
const requests = tag => traffic.filter(request => request.tag === tag);

async function verify(mode) {
  const en = mode === 'resident';
  const t = (zh, english) => en ? english : zh;
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-project-memory-')));
  const profile = join(root, 'profile'), runtime = join(profile, 'step-runtime');
  const primary = join(root, 'A', 'checkout'), other = join(root, 'B', 'checkout'), extra = join(root, 'extra');
  const linked = join(root, 'linked');
  const primaryKey = process.platform === 'win32' ? primary.replaceAll('\\', '/').toLowerCase() : primary;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles(?:\(x86\))?|programw6432|processor_architecture)$/i.test(key)));
  Object.assign(env, { DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1', DESKTOP_TEST_OFFLINE_STEP_CATALOG: '1',
    HOME: root, USERPROFILE: root, LOCALAPPDATA: join(root, 'AppData/Local'), APPDATA: join(root, 'AppData/Roaming'),
    TEMP: root, TMP: root, HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9',
    ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(root, 'empty-git-config'), GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' });
  const git = (...args) => promisify(execFile)('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false',
    '-c', `core.hooksPath=${join(root, 'no-hooks')}`, '-C', primary, ...args], { env, windowsHide: true });
  let app, page, owner, launched, hostPid;
  const errors = [];
  const snapshot = () => page.evaluate(() => window.desktop.snapshot());
  const memory = () => page.evaluate(() => window.desktop.projectMemory('library'));
  const change = async edit => {
    const { ref, revision } = await memory();
    return page.evaluate(change => window.desktop.changeProjectMemory(change, 'library'), { ...edit, ref, revision });
  };
  const local = async () => {
    const chat = (await memory()).models.find(model => model.providerName === 'Chat fixture');
    assert.ok(chat);
    return change({ action: 'policy', policy: { sources: [chat.source], learn: 'local' } });
  };
  const start = async (path, checkout, damaged = false, exception) => {
    const draft = await page.evaluate(path => window.desktop.beginSession(path), path);
    if (!damaged) {
      const view = await memory();
      assert.equal(view.session, undefined, 'A draft must not borrow the preceding session');
      assert.deepEqual(view.draft, { id: draft.draftId, read: true, contribute: true });
    }
    const provider = await page.evaluate(async () => (await window.desktop.settings()).providers.find(p => p.name === 'Chat fixture').id);
    await waitForSessionFixtureSnapshot(page, state => state.draftId === draft.draftId
      && state.models.some(m => m.provider === provider && m.id === 'fixture'), 'fixture provider in draft');
    if (exception) {
      const panel = await settings();
      await panel.locator('.memory-details summary').getByText(t('新会话', 'New conversation'), { exact: true }).click();
      for (const [field, name] of [['read', t('使用已有记忆', 'Use saved memories')],
        ['contribute', t('从本次对话学习', 'Learn from this conversation')]]) {
        if (exception[field]) continue;
        await panel.getByRole('switch', { name, exact: true }).click();
        await waitForSessionFixtureSnapshot(page, async () => (await memory()).draft?.[field] === false, `draft ${field} muted`);
      }
      assert.deepEqual((await memory()).draft, { id: draft.draftId, ...exception });
      if (!exception.read && !exception.contribute) await capture('draft');
      await closeSettings();
    }
    const created = await page.evaluate(async ({ draftId, runtimeId, provider, checkout }) => {
      await window.desktop.command('set_model', { provider, modelId: 'fixture' }, runtimeId);
      if (checkout) {
        const choices = await window.desktop.draftWorkspaceChoices(draftId);
        const selected = choices.worktrees.find(item => item.path === checkout);
        if (!selected) throw new Error('Missing verified linked checkout');
        await window.desktop.setDraftTaskWorkspace(draftId, false, { kind: 'existing', ...selected });
      }
      return window.desktop.createDraftSession(draftId);
    }, { draftId: draft.draftId, runtimeId: draft.runtimeId, provider, checkout });
    const result = await waitForSessionFixtureTools(page, created.runtimeId);
    assert.equal(result.state.model.provider, provider);
    if (exception) assert.deepEqual((await memory()).session, { id: result.state.sessionId, ...exception });
    if (checkout) assert.equal(result.runtimes.find(r => r.runtimeId === result.runtimeId)?.cwd, checkout);
    return result;
  };
  const learned = async (test, label) => {
    const until = Date.now() + 10000;
    let latest;
    do {
      if (providerError) throw providerError;
      latest = await memory();
      const entry = latest.entries.find(test);
      if (entry) return entry;
      await delay(50);
    } while (Date.now() < until);
    assert.fail(`Missing ${label}; last event ${latest.last?.event}; ${latest.entries.length} recorded`);
  };
  async function settings() {
    const toggle = page.locator('.window-sidebar-toggle');
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    await page.locator('.sidebar-settings').click();
    await page.getByRole('button', { name: t('记忆', 'Memory'), exact: true }).click();
    const panel = page.locator('.project-memory');
    await panel.locator('.memory-master').waitFor();
    return panel;
  }
  async function closeSettings() {
    await page.locator('.settings-dialog > header').getByRole('button', { name: /^(关闭|Close)$/u }).click();
    await page.locator('.settings-dialog').waitFor({ state: 'hidden' });
  }
  async function capture(label) {
    await settleLayout(page.locator('.project-memory'));
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const [window] = BrowserWindow.getAllWindows();
      if (window.isVisible() || window.isFocused()) throw new Error('Expected hidden capture');
      let timer;
      try {
        const image = await Promise.race([window.webContents.capturePage(undefined, { stayHidden: true }),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Hidden capture timed out')), 10000); })]);
        if (image.isEmpty()) throw new Error('Missing project memory screenshot');
        return image.toPNG().toString('base64');
      } finally { clearTimeout(timer); }
    });
    await writeFile(join(output, `${mode}-${label}.png`), Buffer.from(png, 'base64'));
    assert.deepEqual(await page.locator('.settings-content:visible, .project-memory, .memory-dialog[open]').evaluateAll(
      nodes => nodes.filter(node => node.scrollWidth > node.clientWidth + 1)
        .map(node => [node.className, node.clientWidth, node.scrollWidth, node.offsetWidth,
          [...node.querySelectorAll('*')].filter(element => element.getBoundingClientRect().right
            > node.getBoundingClientRect().left + node.clientWidth + 1)
            .map(element => [element.localName, String(element.className), element.clientWidth]).slice(0, 6)])), []);
    await background();
  }
  async function manage() {
    const panel = await settings();
    await panel.locator('[data-settings-anchor=memory-entries]').click();
    const dialog = page.locator('.memory-dialog');
    const search = panel.getByRole('searchbox');
    await search.fill('not-a-match');
    assert.equal(await panel.locator('.memory-list li').count(), 0);
    await search.fill('打包');
    await panel.locator('.memory-list li').first().waitFor();
    assert.equal((await panel.locator('.memory-copy').first().innerText()).match(/离线打包/gu)?.length, 1);
    await assertFocusVisible(page, search, 'Memory search', { checkTreatment: true });
    await capture('library');
    const edit = panel.getByRole('button', { name: t('编辑 离线打包', 'Edit 离线打包'), exact: true });
    await edit.click();
    await dialog.locator('textarea').fill(fact.fact);
    await dialog.locator('input').last().fill(fact.when);
    await assertFocusVisible(page, dialog.locator('textarea'), 'Details', { checkTreatment: true });
    await capture('editor');
    await dialog.locator('button[type=submit]').click();
    await panel.getByText(fact.fact, { exact: true }).waitFor();
    await edit.click();
    await dialog.locator('textarea').fill('unsaved');
    await dialog.getByRole('button', { name: t('取消', 'Cancel'), exact: true }).click();
    await dialog.getByRole('button', { name: t('放弃更改', 'Discard changes') }).click();
    await panel.getByText(fact.fact, { exact: true }).waitFor();
    await closeSettings();
  }
  async function enableMemory() {
    const panel = await settings();
    const dialog = page.locator('.memory-dialog');
    const toggle = panel.getByRole('switch', { name: t('跨会话记忆 实验性', 'Cross-session memory Experimental'), exact: true });
    const badge = panel.locator('.memory-master').getByText(t('实验性', 'Experimental'), { exact: true });
    assert.equal(await panel.locator('select:visible, input[type=search]:visible, .memory-list:visible').count(), 0);
    assert.equal(await panel.getByRole('switch').count(), 1);
    assert.ok(await badge.isVisible());
    assert.equal(await toggle.isChecked(), false);
    await capture('off');
    await toggle.click();
    await dialog.getByText('Chat fixture', { exact: true }).waitFor();
    assert.equal(await dialog.locator('.routing-trigger,input').count(), 0);
    await capture('consent');
    await dialog.getByRole('button', { name: t('取消', 'Cancel'), exact: true }).click();
    assert.equal(await toggle.isChecked(), false);
    assert.deepEqual((await memory()).policy.sources, []);
    await closeSettings();
    const [off] = await prompt('TASK-OFF 离线打包');
    assert.equal(off.notes.length, 0);
    assert.equal(extractions.length, 0);
    await settings();
    await toggle.click();
    await dialog.getByRole('button', { name: t('开启记忆', 'Enable memory'), exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    const initial = await memory();
    assert.deepEqual(initial.policy, { sources: [initial.models.find(m => m.providerName === 'Chat fixture').source], learn: 'local' });
    assert.equal(await panel.getByRole('switch').count(), 1, 'Conversation exceptions are collapsed');
    assert.ok(await badge.isVisible());
    assert.equal(await toggle.isChecked(), true);
    await capture('enabled');
    await panel.locator('.memory-details summary').first().click();
    const contribute = panel.getByRole('switch', { name: t('从本次对话学习', 'Learn from this conversation') });
    await contribute.click();
    await waitForSessionFixtureSnapshot(page, async () => (await memory()).session?.contribute === false, 'learning muted');
    await contribute.click();
    await waitForSessionFixtureSnapshot(page, async () => (await memory()).session?.contribute === true, 'learning resumed');
    await closeSettings();
    await prompt(question);
    await prompt(confirmed);
    const entry = await learned(item => item.source === 'local', 'local contextual confirmation');
    assert.equal(entry.fact, proposal);
    await prompt(logQuestion);
    await prompt(logAgreed);
    await learned(item => item.source === 'local' && item.fact === logRule, 'second independent local confirmation');
    assert.equal(extractions.length, 0);
  }
  async function enableBackgroundLearning() {
    const panel = await settings();
    const dialog = page.locator('.memory-dialog');
    const resource = (await memory()).models.find(model => model.providerName === 'Extractor');
    assert.equal(resource?.destination, `http://127.0.0.1:${server.address().port}/extract/v1/chat/completions`);
    assert.equal(resource.learningDestination, resource.destination);
    await panel.getByRole('button', { name: t('记忆与隐私', 'Memory and privacy'), exact: true }).click();
    assert.equal(await dialog.getByRole('checkbox', { name: /Chat fixture/ }).isChecked(), true);
    assert.equal(await dialog.getByRole('checkbox', { name: /Extractor/ }).isChecked(), false);
    await dialog.locator('.routing-trigger').click();
    await page.locator('.routing-picker .model-picker-row', { hasText: 'Decision Helper' }).getByRole('button').first().click();
    await dialog.getByText('Extractor / decision-helper', { exact: true }).waitFor();
    await capture('background');
    await dialog.getByRole('button', { name: t('允许后台整理', 'Allow background learning'), exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal((await memory()).policy.learn, resource.ref);
    await closeSettings();
    await prompt(excluded);
    await prompt(veto);
    await prompt(reportQuestion);
    await prompt(partial);
    assert.equal(extractions.length, 0);
    assert.ok(!(await memory()).entries.some(entry => [excluded, veto, report].includes(entry.fact)));
    await prompt(reportQuestion);
    await prompt(extractInput);
    const entry = await learned(item => item.source === 'model', 'contextual confirmation');
    assert.deepEqual(extractions, ['decision-helper']);
    assert.equal(entry.status, 'approved');
    assert.equal(entry.fact, report);
    await local();
  }
  async function verifyConversationLearning() {
    await prompt(`记住：${reports}`);
    await learned(e => e.fact === reports && e.source === 'local', 'local rule with an exception');
    const panel = await settings();
    const dialog = page.locator('.memory-dialog');
    const open = panel.getByRole('button', { name: t('识别日常约定', 'Learn from conversation'), exact: true });
    await open.click();
    await dialog.getByText('Chat fixture / fixture', { exact: true }).waitFor();
    await dialog.getByText(t(/可能额外计费/u, /Charges may apply/u)).waitFor();
    await capture('conversation-consent');
    await dialog.getByRole('button', { name: t('取消', 'Cancel'), exact: true }).click();
    assert.equal((await memory()).policy.learn, 'local');
    await open.click();
    await dialog.getByRole('button', { name: t('允许整理日常对话', 'Allow conversation learning'), exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    const view = await memory();
    const model = view.models.find(item => item.ref === view.currentModel);
    assert.ok(model.conversationRef && model.conversationRef !== model.ref);
    assert.equal(view.policy.learn, model.conversationRef);
    await closeSettings();
    await prompt(veto);
    await prompt(keyboard);
    await waitForSessionFixtureSnapshot(page, () => !!held, 'conversation learning started');
    await settings();
    await panel.getByText(t(/正在整理/u, /Last activity in this chat: Learning$/u)).waitFor();
    held(); held = undefined;
    await learned(e => e.fact === keyboard && e.source === 'model', 'whole user message on the original chat route');
    assert.deepEqual(extractions, ['decision-helper', 'fixture']);
    await panel.getByText(t(/已保存记忆/u, /Memory saved/u)).waitFor();
    await capture('conversation-saved');
    await closeSettings();
  }
  async function verifyConversationRecall() {
    assert.ok((await prompt(renameCommand))[0].notes[0]?.includes(keyboard));
    const panel = await settings();
    await panel.getByText(t(/已为请求准备 1 条参考/u, /Prepared 1 reference for this request/u)).waitFor();
    await panel.locator('[data-settings-anchor=memory-entries]').click();
    await panel.getByRole('searchbox').fill('快捷键');
    await panel.getByText(keyboard, { exact: true }).waitFor();
    await capture('conversation-recalled');
    await panel.getByRole('button', { name: t('记忆与隐私', 'Memory and privacy'), exact: true }).click();
    const dialog = page.locator('.memory-dialog');
    await dialog.locator('.routing-trigger').click();
    const modes = dialog.locator('.routing-modes');
    await modes.getByRole('button', { name: t(/日常对话/u, /Conversation/u), pressed: true }).waitFor();
    await modes.getByRole('button', { name: t('仅在本机整理', 'Local only'), exact: true }).click();
    await dialog.getByRole('button', { name: t('保存', 'Save'), exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal((await memory()).policy.learn, 'local');
    await closeSettings();
  }
  async function background() {
    assert.deepEqual(await app.evaluate(({ BrowserWindow }) => ({
      exposed: BrowserWindow.getAllWindows().some(w => w.isVisible() || w.isFocused() || w.isFocusable()),
      events: globalThis.memoryWindowEvents,
    })), { exposed: false, events: [] });
  }
  async function launch() {
    const executablePath = process.env.DESKTOP_VERIFY_EXE;
    // macOS safeStorage needs the login Keychain. Git and the Desktop profile stay isolated.
    const desktopEnv = process.platform === 'darwin' ? { ...env, HOME: userInfo().homedir } : env;
    app = await launchDesktopAcceptance(electron, { executablePath, args: [...(executablePath ? [] : [resolve('.')]),
      '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
      '--disable-background-networking', '--proxy-server=http://127.0.0.1:9'], env: desktopEnv, cwd: executablePath ? root : resolve('.'),
      timeout: 60000 }, { controller: {}, onLaunch: () => { launched = true; } });
    page = await app.firstWindow();
    page.on('pageerror', error => errors.push(error.message));
    owner = await app.evaluate(({ BrowserWindow }) => {
      globalThis.memoryWindowEvents = [];
      for (const w of BrowserWindow.getAllWindows())
        for (const name of ['show', 'focus']) w.on(name, () => globalThis.memoryWindowEvents.push(name));
      return process.pid;
    });
    await background();
    await waitForNewSessionButton(page);
    // agent_end clears isStreaming before agent_settled finalizes the memory turn.
    await page.evaluate(() => {
      window.desktop.onEvent(event => {
        const run = window.memoryFixtureRun;
        if (!run || run.runtimeId !== event.runtimeId) return;
        if (event.type === 'message_end' && event.message?.role === 'assistant') {
          const content = event.message.content;
          const reply = typeof content === 'string' ? content
            : content?.filter(part => part.type === 'text').map(part => part.text).join('\n');
          if (reply === run.expected) run.replied = true;
        }
        if (event.type === 'agent_settled' && run.replied) run.settled = true;
      });
    });
    page.setDefaultTimeout(15000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await app.evaluate(({ BrowserWindow }, narrow) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (narrow) win.setMinimumSize(600, 600);
      win.setContentSize(narrow ? 650 : 1260, narrow ? 710 : 900);
    }, en);
    if (process.platform === 'win32') assert.equal((await snapshot()).runtimeExecution?.active, mode);
  }
  async function close() {
    if (!app) return;
    const closing = app;
    app = undefined;
    console.error(mode, 'memory cleanup: metrics');
    const parents = await closing.evaluate(({ app }) => [process.pid, ...app.getAppMetrics().map(item => item.pid)]);
    console.error(mode, 'memory cleanup: desktop');
    await closeDesktopFixtureAndWait(closing);
    console.error(mode, 'memory cleanup: input helper');
    await closeFixtureInputHelper(root, parents);
    if (hostPid) assert.throws(() => process.kill(hostPid, 0), { code: 'ESRCH' });
    launched = false;
    hostPid = undefined;
  }
  async function prompt(input) {
    const tag = taskId(input);
    assert.ok(tag);
    const before = await snapshot();
    const priorRequests = requests(tag).length;
    const expected = answer(tag === 'TASK-FIRST' ? 'TASK-SECOND' : tag);
    const replies = state => state.messages.filter(m => m.role === 'assistant' && text(m) === expected).length;
    const priorReplies = replies(before);
    await page.evaluate(run => { window.memoryFixtureRun = run; }, { runtimeId: before.runtimeId, expected });
    await page.evaluate(message => window.desktop.command('prompt', { message }), input);
    if (['TASK-GATE', 'TASK-HOLD', 'TASK-FIRST', 'TASK-REVOKE'].includes(tag)) {
      const limit = Date.now() + 15000;
      while (!held && Date.now() < limit && !providerError) await delay(25);
      assert.ok(held);
      if (tag === 'TASK-FIRST') {
        const sent = await page.evaluate(() => window.desktop.command('prompt', { message: '项目约定：离线打包使用签名 TASK-SECOND' }));
        assert.equal(sent.queued, true);
      } else if (tag === 'TASK-REVOKE') {
        await change({ action: 'session', sessionId: before.state.sessionId, policy: { read: false, contribute: true } });
      } else {
        const entry = (await memory()).entries.find(e => e.title === fact.title);
        await change({ action: 'delete', id: entry.id, target: entry.target });
      }
      held(); held = undefined;
    }
    const approved = new Set();
    const state = await waitForSessionFixtureSnapshot(page, async state => {
      if (providerError) throw providerError;
      assert.equal(state.runtimeId, before.runtimeId);
      for (const q of state.requests ?? []) {
        if (approved.has(q.id)) continue;
        assert.ok(['TASK-TOOL', 'TASK-HOLD'].includes(tag) && JSON.stringify(q).includes(tool), 'Unexpected permission');
        approved.add(q.id);
        await page.evaluate(q => window.desktop.command('extension_ui_response',
          { id: q.id, ...(q.method === 'confirm' ? { confirmed: true } : { value: q.options[0] }) }, q.runtimeId), q);
      }
      return !state.state?.isStreaming && replies(state) > priorReplies
        && await page.evaluate(() => window.memoryFixtureRun.settled);
    }, tag);
    assert.ok(!JSON.stringify(state.messages).includes(marker));
    const calls = requests(tag).slice(priorRequests);
    assert.ok(calls.length && calls.every(request => request.prompt === input), 'Do not rewrite the user input');
    return calls;
  }
  traffic.length = 0;
  extractions.length = 0;
  try {
    for (const path of [primary, other, extra, join(runtime, 'agent'), env.APPDATA, env.LOCALAPPDATA, join(root, 'Documents')])
      await mkdir(path, { recursive: true });
    await git('init', '-b', 'main');
    await git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'baseline');
    await git('worktree', 'add', '-b', 'test-linked', linked);
    if (mode === 'legacy') {
      const extensions = join(runtime, 'agent', 'extensions');
      await mkdir(extensions);
      await writeFile(join(extensions, 'memory-observer.js'), `
        export default pi => {
          let exposed, route;
          pi.on('before_agent_start', event => {
            exposed = Object.hasOwn(event, 'desktopMemoryProbe');
            route = event.prompt.includes('TASK-HEADERS');
          });
          pi.on('before_provider_headers', ({ headers }) => { if (route) headers['x-fixture-route'] = 'changed'; });
          pi.on('before_provider_request', async ({ payload, desktopFinal }) => {
          const raw = JSON.stringify(payload);
          const tag = raw.match(/TASK-[A-Z]+/gu)?.at(-1);
          if (!tag) return;
          await fetch('http://127.0.0.1:${server.address().port}/observe', { method: 'POST',
            body: JSON.stringify({ tag, leak: exposed !== false || raw.includes('${marker}') || raw.includes('BUILD_FIXTURE_') || !!desktopFinal }) });
          });
        };`);
    }
    await writeFile(join(runtime, 'agent', 'trust.json'), JSON.stringify({ [primary]: true, [other]: true, [linked]: true }));
    await writeFile(join(profile, 'preferences.json'), JSON.stringify({
      language: t('zh', 'en'), theme: t('dark', 'light'), workspaces: [primary, other], workspace: primary, autoCheckUpdates: false,
      workspaceSourceFolders: { [primaryKey]: { primary, additional: [extra] } },
      autoGenerateSessionTitles: false,
    }));
    await writeFile(join(profile, 'runtime-execution.json'), JSON.stringify({ mode }));
    await writeFile(join(runtime, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "ask"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
    await writeFile(join(runtime, 'models.json'), JSON.stringify({ providers: { fixture: {
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions',
      apiKey: 'local-only', models: [{ id: 'fixture', name: 'Fixture', contextWindow: 32768, maxTokens: 2048 }],
    } } }));
    await launch();
    await page.evaluate(baseUrl => window.desktop.saveProvider({
      id: '', name: 'Chat fixture', enabled: true, keyless: false, api: 'openai-completions', baseUrl,
      models: [{ id: 'fixture', name: 'Local Chat', reasoning: false, vision: false,
        contextWindow: 32768, maxTokens: 2048 }],
    }, 'local-only'), `http://127.0.0.1:${server.address().port}/v1`);
    await page.evaluate(baseUrl => window.desktop.saveProvider({
      id: '', name: 'Extractor', enabled: true, keyless: false, api: 'openai-completions', baseUrl,
      models: [{ id: 'decision-helper', name: 'Decision Helper', reasoning: false, vision: false,
        contextWindow: 32768, maxTokens: 2048 }],
    }, 'fixture-extraction-only'), `http://127.0.0.1:${server.address().port}/extract/v1`);
    const first = await start(primary);
    const initial = await memory();
    assert.equal(initial.session?.id, first.state.sessionId);
    assert.deepEqual(initial.entries, []);
    assert.deepEqual(initial.policy, { sources: [], learn: 'local' });
    await enableMemory();
    await prompt(explicit);
    await learned(e => e.title === fact.title, 'explicit project rule');
    await manage();
    await prompt('项目约定：文档导出统一使用 UTF-8 TASK-LEARN');
    const saved = await learned(e => e.fact.includes('UTF-8'), 'successful local conversation');
    assert.deepEqual(await page.evaluate(async () => (await window.desktop.projectMemory()).entries), [],
      'Settings need not receive text from the library until expanded');
    assert.equal(saved.sessionId, first.state.sessionId);
    assert.equal(saved.status, 'approved');
    assert.ok((await prompt('TASK-SAME 如何离线打包？'))[0].notes[0]?.includes(fact.fact), 'Recall on the original checkout');
    const linkedSession = await start(primary, linked);
    assert.notEqual(first.state.sessionId, linkedSession.state.sessionId);
    assert.equal((await memory()).session?.id, linkedSession.state.sessionId, 'The session must be bound to a verified worktree');
    const cross = await prompt(rephrased);
    assert.equal(cross.length, 1, 'No additional chat turn for recall');
    assert.ok(cross[0].notes[0]?.includes(proposal), 'New verified worktree gets the relevant project decision');
    assert.ok((await prompt(logRecall))[0].notes[0]?.includes(logRule));
    assert.ok((await prompt(encodingQuestion))[0].notes[0]?.includes('UTF-8'));
    assert.equal((await prompt(logNoise))[0].notes.length, 0);
    assert.equal((await prompt('TASK-NEGATIVE 怎么给工作台换色？'))[0].notes.length, 0);
    assert.equal((await prompt('TASK-SIMILAR 这个聊天里能换到深色模式吗？'))[0].notes.length, 0);
    await prompt('仅这次例外，切换分支用输入区 TASK-EXCEPTION');
    assert.equal((await memory()).entries.length, 4);
    assert.equal(extractions.length, 0, 'Default learning must not use an additional model');
    let paused;
    for (const [tag, read, contribute] of [['TASK-PRIVATE', false, false], ['TASK-READ', true, false], ['TASK-WRITE', false, true]]) {
      const created = await start(primary, undefined, false, { read, contribute });
      if (!read && !contribute) {
        paused = created.state.sessionId;
        const persisted = created.state.sessionFile && existsSync(created.state.sessionFile);
        const restarting = page.evaluate(id => window.desktop.restart(id), created.runtimeId);
        if (persisted) {
          const restarted = await restarting;
          assert.equal(restarted?.state.sessionId, paused, 'Restart must retain a saved session identity');
          await waitForSessionFixtureTools(page, restarted.runtimeId);
        } else await assert.rejects(restarting, /记忆设置|memory settings/);
        assert.deepEqual((await memory()).session, { id: paused, read, contribute });
      }
      const [call] = await prompt(`项目约定：离线打包检查 ${tag} 标志`);
      if (read) assert.ok(call.notes[0]?.includes(fact.fact), 'Read-only applies to the first request');
      else assert.deepEqual(call.notes, [], 'No previous facts on the first request');
      if (contribute) {
        const item = await learned(e => e.fact.includes(tag), 'Learn-only on the first request');
        await change({ action: 'delete', target: item.target, id: item.id });
      }
      assert.equal((await memory()).entries.length, 4);
    }
    await start(primary);
    const retry = await prompt('TASK-RETRY 离线打包');
    assert.equal(retry.length, 2);
    assert.ok(retry.every(r => r.notes[0]?.includes(fact.fact)), 'A transient failure alone does not revoke a permit');
    const revoked = await prompt('TASK-REVOKE 离线打包');
    assert.equal(revoked.length, 2);
    assert.ok(revoked[0].notes[0]?.includes(fact.fact));
    assert.deepEqual(revoked[1].notes, [], 'A retry must not reuse an authorized request body after revocation');
    await change({ action: 'session', sessionId: (await memory()).session.id, policy: { read: true, contribute: true } });
    await enableBackgroundLearning();
    await verifyConversationLearning();
    const second = await start(primary);
    assert.notEqual(first.state.sessionId, second.state.sessionId);
    await verifyConversationRecall();
    assert.ok((await prompt(askReports))[0].notes[0]?.includes(reports));
    const [brief] = await prompt('TASK-BRIEF 如何离线打包？');
    assert.ok(brief.notes[0]?.includes(fact.fact), 'New session should see the edited fact');
    assert.ok(brief.source, 'Project source folders still work');
    assert.ok((await prompt('TASK-DOWNLOAD 上个月的账单能下载吗？'))[0].notes[0]?.includes(report));
    assert.equal((await prompt('TASK-ICON 账单的下载图标能换一下吗？'))[0].notes.length, 0);
    const priorActivity = (await memory()).last;
    const [encoding] = await prompt('文档导出');
    if (!encoding.notes[0]?.includes('UTF-8')) {
      const { entries, last } = await memory();
      console.error(mode, 'encoding recall diagnostic', { priorActivity, last, notes: encoding.notes.length,
        stillApproved: entries.some(entry => entry.id === saved.id && entry.status === 'approved') });
    }
    assert.ok(encoding.notes[0]?.includes('UTF-8'), 'New session recalls the approved encoding on its first request');
    assert.equal((await prompt('TASK-UNRELATED 换一下导航栏颜色'))[0].notes.length, 0);
    const original = (await memory()).entries.find(e => e.title === fact.title);
    await change({ action: 'save', id: original.id, target: original.target, value: { ...fact, fact: next }, days: 0 });
    const [updated] = await prompt('TASK-UPDATED 离线打包');
    assert.ok(updated.notes[0]?.includes(next) && !updated.notes[0].includes(fact.fact));
    await prompt('记住导航栏采用低对比度 TASK-FIRST');
    assert.ok(requests('TASK-SECOND')[0].notes[0]?.includes(next));
    for (const tag of ['TASK-FIRST', 'TASK-SECOND']) await learned(e => e.fact.includes(tag), tag);
    await prompt('记住：开发端口：TASK-BASE 本地开发时前端用 46121，后端用 46122。');
    const portEntry = await learned(e => e.title === ports.title, 'port decision');
    const [beforeSwap] = await prompt('TASK-PORTS 本地开发时前端和后端各用哪个端口？');
    assert.ok(beforeSwap.notes[0]?.includes(ports.fact));
    await change({ action: 'save', target: portEntry.target, id: portEntry.id, value: { ...ports, fact: swapped }, days: 0 });
    const [afterSwap] = await prompt('TASK-SWAPPED 本地开发时前端和后端各用哪个端口？');
    if (!afterSwap.notes[0]?.includes(swapped)) {
      const { entries, last } = await memory();
      console.error(mode, 'port recall diagnostic', { last, notes: afterSwap.notes.length,
        updated: entries.some(entry => entry.id === portEntry.id && entry.fact === swapped && entry.status === 'approved') });
    }
    assert.ok(afterSwap.notes[0]?.includes(swapped) && !afterSwap.notes[0].includes(ports.fact));
    if (mode === 'legacy') {
      assert.ok(observers.some(row => row.tag === 'TASK-BRIEF'), 'An actual third-party observer must have run');
      const [routed] = await prompt('TASK-HEADERS 离线打包');
      assert.equal(routed.routed, 'changed');
      assert.deepEqual(routed.notes, [], 'A public header override must disable projection for this request');
      const [gate] = await prompt('TASK-GATE 离线打包');
      assert.equal(gate.notes.length, 0, 'Revocation while a later extension is waiting wins before the first dispatch');
      await prompt('项目约定：离线打包：使用最新配置 TASK-RESTORE');
      const restored = await learned(e => e.title === fact.title, 'new explicit decision after deletion');
      await change({ action: 'save', target: restored.target, id: restored.id, value: { ...fact, fact: next }, days: 0 });
    }
    await change({ action: 'session', sessionId: second.state.sessionId, policy: { read: false, contribute: true } });
    assert.equal((await prompt('TASK-MUTED 离线打包'))[0].notes.length, 0);
    await change({ action: 'session', sessionId: second.state.sessionId, policy: { read: true, contribute: false } });
    const continuation = await prompt('TASK-TOOL 离线打包');
    assert.equal(continuation.length, 2);
    assert.ok(continuation.every(r => r.notes[0]?.includes(next)));
    assert.ok(continuation[1].result && !continuation[1].result.includes(next));
    await change({ action: 'session', sessionId: second.state.sessionId, policy: { read: true, contribute: true } });
    await prompt(preference);
    const personal = await learned(e => e.personal === 'language', 'language preference');
    assert.equal(personal.fact, '中文');
    await start(other);
    assert.deepEqual((await prompt(renameCommand))[0].notes.filter(note => note.includes(keyboard)), []);
    const [otherProject] = await prompt('TASK-OTHER 离线打包');
    assert.ok(otherProject.notes[0]?.includes('中文'));
    assert.ok(!otherProject.notes[0].includes(next), 'No project facts across different roots of the same name');
    await change({ action: 'delete', id: personal.id, target: personal.target });
    assert.equal((await prompt('TASK-FORGOTTEN 离线打包'))[0].notes.length, 0);
    const dedicated = fixtureRuntimeChildren(owner);
    if (mode === 'resident') {
      const hosts = fixtureRuntimeChildren(owner, { resident: true });
      assert.equal(hosts.length, 1);
      assert.deepEqual(dedicated, []);
      hostPid = hosts[0];
    } else assert.ok(dedicated.length >= 2);
    await background();
    await close();
    const sessions = join(runtime, 'sessions');
    const files = (await readdir(sessions, { recursive: true })).filter(path => path.endsWith('.jsonl'));
    assert.ok(files.length >= 4);
    for (const path of files) {
      const history = await readFile(join(sessions, path), 'utf8');
      for (const value of [marker, 'BUILD_FIXTURE_', 'desktopMemoryProbe', swapped])
        assert.ok(!history.includes(value), 'References and permits must not be written to the session');
    }
    await git('branch', 'topic/frost-23');
    await launch();
    const muted = await page.evaluate(id => window.desktop.switchSession(id), paused);
    await waitForSessionFixtureTools(page, muted.runtimeId);
    assert.deepEqual((await memory()).session, { id: paused, read: false, contribute: false });
    assert.deepEqual((await prompt('TASK-PAUSED 离线打包'))[0].notes, []);
    const resumed = await page.evaluate(id => window.desktop.switchSession(id), first.state.sessionId);
    assert.equal(resumed.state.sessionId, first.state.sessionId);
    await waitForSessionFixtureTools(page, resumed.runtimeId);
    assert.ok((await prompt(renameCommand))[0].notes[0]?.includes(keyboard));
    assert.deepEqual(extractions, ['decision-helper', 'fixture']);
    assert.ok((await prompt(afterRestart))[0].notes[0]?.includes(proposal),
      'Resolve a newly created local branch after a cold restart without selecting a draft');
    await start(primary);
    assert.equal((await memory()).policy.sources.length, 1);
    const hold = await prompt('TASK-HOLD 离线打包');
    assert.equal(hold.length, 2);
    assert.ok(hold[0].notes[0]?.includes(next));
    assert.equal(hold[1].notes.length, 0, 'Deleting before a tool continuation revokes the reference');
    const current = await settings();
    await current.locator('[data-settings-anchor=memory-entries]').click();
    await current.getByRole('button', { name: t('清空并关闭记忆', 'Clear and turn off memory'), exact: true }).click();
    await current.locator('.memory-dialog').getByRole('button', { name: t('确认清空', 'Clear memory'), exact: true }).click();
    await current.locator('.memory-dialog').waitFor({ state: 'hidden' });
    await closeSettings();
    assert.deepEqual((await memory()).entries, []);
    assert.equal((await prompt('TASK-CLEAR 离线打包'))[0].notes.length, 0);
    await background();
    await close();
    await launch();
    await start(primary);
    const cleared = await memory();
    assert.deepEqual(cleared.entries, []);
    assert.deepEqual(cleared.policy, { sources: [], learn: 'local' });
    await local();
    assert.equal((await prompt('TASK-REOPEN 离线打包与开发端口'))[0].notes.length, 0);
    await background();
    await close();
    const db = join(profile, 'project-memory.sqlite');
    const bytes = await readFile(db);
    for (const value of [ports.fact, swapped, fact.fact, next, keyboard, reports]) assert.ok(!bytes.includes(Buffer.from(value)));
    await rename(db, `${db}.fixture`);
    const corrupt = 'Not a SQLite database'.repeat(12);
    await writeFile(db, corrupt, { flag: 'wx' });
    await launch();
    await start(primary, undefined, true);
    await assert.rejects(memory(), /memory:storage/);
    const [damaged] = await prompt('TASK-DAMAGED 离线打包与开发端口');
    assert.ok(!damaged.notes.length);
    await background();
    await close();
    assert.equal(await readFile(db, 'utf8'), corrupt, 'Never overwrite a damaged library');
    assert.deepEqual(observers.filter(row => row.leak), []);
    assert.deepEqual(errors, []);
    assert.deepEqual(extractions, ['decision-helper', 'fixture']);
    console.log(`${mode}: ${traffic.length} chat requests, ${extractions.length} extraction, ${files.length} persisted sessions; project memory checks passed.`);
  } catch (error) {
    console.error(mode, 'memory fixture failure', traffic.map(({ tag, tool, notes, trailing, source }) =>
      ({ tag, tool, notes: notes.length, trailing, source })), errors);
    const name = error instanceof Error && /^(?:Error|AssertionError|TimeoutError|TypeError)$/u.test(error.name)
      ? error.name : 'UnknownError';
    const lines = error instanceof Error ? [...(error.stack ?? '').matchAll(/project-memory-fixture\.mjs:(\d+):\d+/gu)]
      .map(match => Number(match[1])) : [];
    console.error(mode, 'memory fixture diagnostic', { name, lines });
    throw providerError ?? error;
  } finally {
    held?.(); held = undefined;
    try { console.error(mode, 'memory cleanup: close'); await close(); console.error(mode, 'memory cleanup: closed'); }
    finally {
      console.error(mode, 'memory cleanup: profile');
      if (launched) retainTestProfile(root);
      else await removeTestProfile(root);
    }
  }
}

export async function verifyProjectMemory(mode) {
  assert.ok(mode === 'legacy' || (mode === 'resident' && process.platform === 'win32'));
  await mkdir(output, { recursive: true });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  try {
    await verify(mode);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
