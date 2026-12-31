import { fixtureRuntimeChildren } from './fixture-runtime-children.mjs';
import { expandSidebarFixture } from './expand-sidebar-fixture.mjs';
import { _electron as electron } from 'playwright';
import { mkdir, realpath, writeFile, readFile, rename } from 'node:fs/promises';
import { mkdtemp } from './test-profile.mjs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';

const profile = await realpath(await mkdtemp(join(tmpdir(), 'desktop-navigation-')));
const project = join(profile, 'project');
const failureProject = join(profile, 'failure-project');
const root = join(profile, 'step-runtime');
const sessions = join(root, 'sessions');
const output = resolve(process.env.DESKTOP_VERIFY_OUTPUT ?? 'test-results');
const modelFor = index => index % 2 ? { id: 'step-fixture', name: 'Step 5 fixture', level: 'high', label: '高' }
  : { id: 'fixture', name: 'DeepSeek fixture', level: 'low', label: '轻度' };
await mkdir(project);
await mkdir(failureProject);
await mkdir(sessions, { recursive: true });
await mkdir(output, { recursive: true });
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  language: 'zh', theme: 'light', workspaces: [project, failureProject], workspace: project,
  interfaceSettings: { preset: 'standard' },
}));
await writeFile(join(root, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
await writeFile(join(root, 'models.json'), JSON.stringify({ providers: {
  fixture: { baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'local-test-only',
    models: [modelFor(0), modelFor(1)].map(({ id, name }) => ({ id, name, reasoning: true,
      thinkingLevelMap: { minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null } })) },
} }));
for (let index = 0; index < 6; index++) {
  const timestamp = new Date(Date.now() - 10000 - index * 1000).toISOString();
  const entries = [{ type: 'session', version: 3, id: `navigation-${index}`, cwd: index === 5 ? failureProject : project, timestamp }];
  let parentId = null;
  const turnCount = index === 3 ? 100 : 22;
  for (let turn = 0; turn < turnCount; turn++) {
    const userId = `user-${turn}`;
    entries.push({ type: 'message', id: userId, parentId, timestamp,
      message: { role: 'user', content: [{ type: 'text', text: `Conversation ${index}, question ${turn}` }], timestamp: Date.parse(timestamp) } });
    const assistantId = `assistant-${turn}`;
    entries.push({ type: 'message', id: assistantId, parentId: userId, timestamp,
      message: { role: 'assistant', content: [...(turn === 21 ? [{ type: 'thinking', thinking: 'Saved reasoning stays readable during recovery.' }] : []), { type: 'text', text: `Answer ${index}/${turn}. ` + 'A readable history paragraph with stable message identity.\n\n'.repeat(3)
        + `\`\`\`typescript\nexport const turn${turn} = ${turn};\n\`\`\`` }],
        api: 'openai-completions', provider: 'fixture', model: 'fixture', stopReason: 'stop',
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        timestamp: Date.parse(timestamp) } });
    parentId = assistantId;
  }
  if (index === 3) {
    entries.push({ type: 'message', id: 'abandoned', parentId, timestamp,
      message: { role: 'user', content: 'ABANDONED_BRANCH_MUST_NOT_PAINT', timestamp: Date.parse(timestamp) } });
    entries.push({ type: 'compaction', id: 'compact', parentId, timestamp,
      summary: 'COMPACTED_CONTEXT_PREVIEW', firstKeptEntryId: 'user-48', tokensBefore: 100 });
    entries.push({ type: 'custom_message', id: 'preview-custom', parentId: 'compact', timestamp,
      customType: 'fixture', content: [{ type: 'text', text: 'Visible custom history' }], display: true });
    parentId = 'preview-custom';
  }
  const selected = modelFor(index);
  entries.push({ type: 'model_change', id: 'model-choice', parentId, timestamp, provider: 'fixture', modelId: selected.id });
  entries.push({ type: 'thinking_level_change', id: 'effort-choice', parentId: 'model-choice', timestamp, thinkingLevel: selected.level });
  entries.push({ type: 'session_info', id: 'name', parentId: 'effort-choice', timestamp, name: `Navigation ${index}` });
  await writeFile(join(sessions, `navigation-${index}.jsonl`), entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
}
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const executablePath = process.env.DESKTOP_VERIFY_EXE;
const app = await electron.launch({ ...(executablePath ? { executablePath } : { args: [resolve('.')] }), env, timeout: 60000 });
const errors = [];
const modelChecks = [];
const modelObservations = [];
let readingHandoff;
let phase = 'startup';
const waitForTrimmedResidents = async page => {
  const deadline = Date.now() + 15000;
  for (;;) {
    const snapshot = await page.evaluate(() => window.desktop.snapshot());
    if (snapshot.runtimes.length <= 3) return;
    if (Date.now() >= deadline) {
      console.error('Navigation resident timeout:', JSON.stringify({
        active: snapshot.runtimeId,
        residents: snapshot.runtimes.map(({ runtimeId, status }) => ({ runtimeId, status })),
      }));
      console.error('Native recycle protections:', JSON.stringify(await app.evaluate(() => ({
        workers: [...(globalThis.navigationDiagnosticWorkers?.values() ?? [])].map(worker => ({
          runtimeId: worker.id, sessionId: worker.state?.sessionId, status: worker.status,
          operations: worker.operations, mutating: worker.mutating, pendingModel: Boolean(worker.pendingModel),
          remoteAttached: Boolean(worker.remoteAttached), queued: Boolean(worker.queued),
          busy: worker.busy, submissions: worker.submissions, pendingUI: worker.pendingUI.size,
          goal: worker.launch?.goal?.status, cron: worker.cron?.status, cronJobs: worker.cron?.jobs.length,
          backgroundActive: worker.backgroundActive, backgroundLanes: worker.backgroundLanes?.length,
          messageCount: worker.messages.length,
        })),
        preparations: [...globalThis.navigationDiagnosticPreparations].map(([map, kind]) => ({
          kind, sessions: [...map.keys()].filter(id => /^navigation-\d$/.test(id)),
        })),
      })).catch(error => ({ diagnosticError: String(error) }))));
      assert.fail('Idle runtimes were not recycled');
    }
    await delay(50);
  }
};
try {
  const page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow, dialog }) => {
    // Exercise the conservative low-memory retention budget deterministically.
    process.getBuiltinModule('os').freemem = () => 1024 ** 3;
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); window.setSize(1400, 900); window.showInactive();
    dialog.showMessageBox = async () => ({ response: 1 });
  });
  await expandSidebarFixture(page, 6);
  const row = index => page.locator(`[data-reorder-id="navigation-${index}"] > button`).first();
  await page.exposeFunction('recordNavigationModel', value => modelObservations.push(value));
  const observeModels = () => {
    window.navigationModelObserver?.disconnect();
    window.navigationModelReports = [];
    let previous;
    window.navigationModelObserver = new MutationObserver(() => {
      if (!document.querySelector('.session-navigation-pending')) { previous = undefined; return; }
      const value = {
        title: document.querySelector('.window-session-title')?.textContent,
        selection: document.querySelector('.composer-tools .model-effort:not([data-selection])')?.textContent ?? null,
        placeholder: document.querySelector('.model-effort[data-selection] .model-effort-name')?.textContent,
        effort: document.querySelector('.model-effort[data-selection] .model-effort-level')?.textContent,
        readiness: document.querySelector('.session-reading-status')?.textContent,
      };
      const signature = JSON.stringify(value);
      if (signature === previous) return;
      previous = signature;
      window.navigationModelReports.push(window.recordNavigationModel(value));
    });
    window.navigationModelObserver.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  };
  await page.addInitScript(observeModels);
  await page.evaluate(observeModels);
  const opened = async index => {
    await page.waitForFunction(index => document.querySelector('.window-session-title')?.textContent === `Navigation ${index}` &&
      document.querySelector('.composer-wrap')?.getAttribute('aria-busy') !== 'true' &&
      !document.querySelector('.composer > .composer-input')?.disabled, index, { timeout: 60000 });
    const state = (await page.evaluate(() => window.desktop.snapshot())).state;
    assert.equal(state.sessionId, `navigation-${index}`);
    const expected = modelFor(index);
    assert.equal(state.model?.id, expected.id, 'Authoritative restoration follows the explicit saved choice, not the last assistant');
    assert.equal(state.thinkingLevel, expected.level);
    assert.equal(await page.locator('.model-effort-trigger .model-effort-name').textContent(), expected.name);
    assert.equal(await page.locator('.model-effort-trigger .model-effort-level').textContent(), expected.label);
    assert.equal(await page.locator('.model-effort[data-selection]').count(), 0);
    modelChecks.push(index);
  };
  const modelPlaceholder = async (failed = false) => {
    const placeholder = page.locator('.model-effort[data-selection]');
    await placeholder.waitFor({ state: 'visible' });
    assert.equal(await page.locator('.composer-tools > button[aria-label="会话指令"]').count(), 0,
      'Navigation must not leave instruction buttons from previous sessions in the toolbar');
    assert.ok(await placeholder.locator('button').isDisabled());
    const title = await page.locator('.window-session-title').textContent();
    const index = Number(title?.match(/(\d+)$/)?.[1]);
    const saved = modelFor(index);
    const label = await placeholder.locator('.model-effort-name').textContent();
    assert.ok((failed ? ['模型未就绪'] : ['模型待确认', saved.name]).includes(label),
      `Unexpected target model preview: ${title}: ${label}`);
    assert.equal(await page.locator('.composer-tools .model-effort:not([data-selection])').count(), 0);
    assert.equal(await page.locator('.model-effort-popover').count(), 0);
    assert.ok(await page.getByRole('button', { name: failed ? '模型未就绪' : '模型与思考强度', exact: true }).isDisabled());
    const level = await placeholder.locator('.model-effort-level').allTextContents();
    if (level.length) assert.deepEqual(level, [saved.label]);
    assert.ok(await page.getByRole('button', { name: '访问权限', exact: true }).isDisabled());
    assert.ok(await page.getByRole('button', { name: '添加附件', exact: true }).isDisabled());
    assert.ok((await page.locator('.session-reading-status').textContent()).includes(failed ? '模型未就绪' : '运行时连接中'));
    if (!failed) assert.equal(await page.locator('.session-reading-status').evaluate(node => getComputedStyle(node).position),
      'absolute', 'Connecting must not reserve a row above the conversation');
    const { box, layout } = await placeholder.evaluate(element => {
      const button = element.querySelector('.model-effort-trigger');
      const control = button.getBoundingClientRect();
      const style = getComputedStyle(element);
      const width = Number.parseFloat(style.width), height = Number.parseFloat(style.height), basis = style.flexBasis;
      const natural = button.cloneNode(true);
      Object.assign(natural.style, { position: 'absolute', width: 'max-content', maxWidth: 'none', visibility: 'hidden' });
      element.append(natural);
      const intrinsicWidth = natural.getBoundingClientRect().width;
      natural.remove();
      return { box: { width: control.width, height: control.height }, layout: { width, height, basis, intrinsicWidth } };
    });
    assert.ok(layout.width > 0 && layout.height === 29 && layout.basis === 'auto'
      && Math.abs(box.width - layout.intrinsicWidth) < 0.001
      && Math.abs(box.width - layout.width) < 0.001 && Math.abs(box.height - layout.height) < 0.001,
    `Model preview must retain its intrinsic geometry: ${JSON.stringify({ box, layout })}`);
    const geometry = await placeholder.evaluate(element => {
      const label = element.querySelector('.model-effort-name');
      const button = element.querySelector('button').getBoundingClientRect();
      const send = document.querySelector('.composer-action-button').getBoundingClientRect();
      return { fits: label.scrollWidth <= label.clientWidth && button.right <= send.left
        && button.left >= document.querySelector('.composer').getBoundingClientRect().left,
      rightGap: send.left - button.right };
    });
    assert.ok(geometry.fits, 'Preview text fits without overlapping send or the composer edge');
    return geometry;
  };
  phase = 'first cold reading before runtime and scroll handoff';
  await app.evaluate(({ ipcMain }) => {
    globalThis.navigationOriginalHandler = ipcMain._invokeHandlers.get('desktop');
    globalThis.navigationGate = new Promise(resolve => { globalThis.navigationRelease = resolve; });
    ipcMain.removeHandler('desktop');
    ipcMain.handle('desktop', async (event, method, ...args) => {
      if (method === 'navigateSession' && args[0] === 'navigation-4') await globalThis.navigationGate;
      return globalThis.navigationOriginalHandler(event, method, ...args);
    });
  });
  try {
    const before = await readFile(join(sessions, 'navigation-4.jsonl'));
    await row(4).click();
    await page.waitForFunction(() => document.querySelector('.session-reading-preview')?.textContent.includes('Answer 4/21'));
    await modelPlaceholder();
    assert.equal(await page.locator('.session-reading-preview').evaluate(element => element.inert), false);
    assert.equal(await page.locator('.composer > .composer-input').isDisabled(), false);
    const composer = page.getByRole('textbox', { name: '消息', exact: true });
    await composer.fill('Draft entered during cold recovery');
    assert.equal(await composer.evaluate(element => element.value), 'Draft entered during cold recovery');
    assert.ok(await page.locator('.composer-action-button').isEnabled(), 'Cold text can be pending before execution');
    const previewUser = page.locator('.session-reading-preview .message.user').last();
    await previewUser.hover();
    await previewUser.locator('.icon-button[aria-label="复制"]').click();
    assert.ok((await app.evaluate(({ clipboard }) => clipboard.readText())).includes('Conversation 4'));
    const thinking = page.locator('.session-reading-preview details.thinking').last();
    await thinking.locator('summary').click();
    await page.waitForFunction(() => document.querySelector('.session-reading-preview details.thinking')?.getAttribute('data-expanded') === 'true');
    const history = await page.evaluate(() => window.desktop.sessionReading('navigation-4'));
    assert.deepEqual(Object.keys(history).sort(), ['messages', 'modelChanges', 'sessionId', 'version']);
    assert.equal((await page.evaluate(() => window.desktop.snapshot())).runtimes.length, 0);
    assert.deepEqual(await readFile(join(sessions, 'navigation-4.jsonl')), before, 'Preview cannot repair or migrate history on disk');
    const position = await page.evaluate(() => {
      const viewport = document.querySelector('#conversation-scroll');
      const article = document.querySelector('.messages > article[data-message-index="12"]');
      viewport.dispatchEvent(new WheelEvent('wheel'));
      viewport.scrollTop += article.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 35;
      viewport.dispatchEvent(new Event('scroll'));
      return { top: article.getBoundingClientRect().top, viewportTop: viewport.getBoundingClientRect().top,
        scrollTop: viewport.scrollTop };
    });
    const timestamp = new Date().toISOString();
    const extra = [
      { type: 'message', id: 'handoff-user', parentId: 'name', timestamp,
        message: { role: 'user', content: 'History changed during preparation', timestamp: Date.now() } },
      { type: 'message', id: 'handoff-answer', parentId: 'handoff-user', timestamp,
        message: { role: 'assistant', content: [{ type: 'text', text: 'AUTHORITATIVE_HANDOFF_MESSAGE' }],
          provider: 'fixture', model: 'fixture', api: 'openai-completions', stopReason: 'stop', timestamp: Date.now(),
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } },
    ];
    await writeFile(join(sessions, 'navigation-4.jsonl'),
      Buffer.concat([before, Buffer.from(extra.map(entry => JSON.stringify(entry)).join('\n') + '\n')]));
    const newer = await page.evaluate(() => window.desktop.sessionReading('navigation-4'));
    assert.notEqual(newer.version, history.version);
    const updated = before.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    updated.find(entry => entry.id === 'assistant-20').message.content[0].text = 'AUTHORITATIVE_UPDATED_EXISTING_ANSWER';
    await writeFile(join(sessions, 'navigation-4.jsonl'),
      [...updated, ...extra].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    await page.evaluate(() => {
      const prose = document.querySelector('.session-reading-preview .response-text');
      const range = document.createRange();
      range.selectNodeContents(prose.querySelector('p'));
      window.navigationHistoryBeforeReady = {
        prose, paragraph: prose.querySelector('p'), code: prose.querySelector('code.hljs'),
        thinking: document.querySelector('.session-reading-preview details.thinking'),
        range, selectedText: range.toString(),
      };
    });
    await composer.focus();
    await composer.evaluate(element => {
      element.setSelectionRange(5, 5);
      window.navigationEditorBeforeReady = element;
    });
    await app.evaluate(() => globalThis.navigationRelease());
    await opened(4);
    assert.equal(await composer.evaluate(element => element.value), 'Draft entered during cold recovery');
    assert.ok(await composer.evaluate(element => element === window.navigationEditorBeforeReady &&
      document.activeElement === element && element.selectionStart === 5), 'Handoff preserves editor focus and caret');
    assert.equal(await page.locator('.messages').evaluate(element =>
      element.textContent.split('AUTHORITATIVE_HANDOFF_MESSAGE').length - 1), 1,
    'Runtime handoff replaces the historical snapshot with newer messages without duplicates');
    assert.equal(await page.locator('.messages').evaluate(element =>
      element.textContent.split('AUTHORITATIVE_UPDATED_EXISTING_ANSWER').length - 1), 1,
    'An updated existing answer must replace the preview text');
    assert.equal(await page.locator('.messages').evaluate(element => element.textContent.includes('Answer 4/20.')), false);
    assert.ok(await page.evaluate(() => {
      const saved = window.navigationHistoryBeforeReady;
      const prose = document.querySelector('.messages .response-text');
      return prose === saved.prose && prose.querySelector('p') === saved.paragraph
        && prose.querySelector('code.hljs') === saved.code && saved.code?.isConnected
        && saved.range.startContainer.isConnected && saved.range.toString() === saved.selectedText;
    }), 'Unchanged prose, highlighted code and text ranges survive authoritative handoff');
    assert.ok(await page.evaluate(() => {
      const saved = window.navigationHistoryBeforeReady.thinking;
      return saved === document.querySelector('.messages details.thinking')
        && saved.getAttribute('data-expanded') === 'true'
        && saved.textContent.includes('Saved reasoning stays readable');
    }), 'An expanded historical disclosure must stay expanded after handoff');
    const after = await page.evaluate(() => {
      const viewport = document.querySelector('#conversation-scroll');
      const article = document.querySelector('.messages > article[data-message-index="12"]');
      return { top: article.getBoundingClientRect().top, viewportTop: viewport.getBoundingClientRect().top,
        scrollTop: viewport.scrollTop };
    });
    readingHandoff = { before: position, after };
    console.log('First cold reading positions:', JSON.stringify(readingHandoff));
    // The readiness banner may move the viewport edge; the visible message
    // stays at the same screen position, not at the same offset from that edge.
    assert.ok(Math.abs(after.top - position.top) < 3, 'First cold preview retains its screen anchor through runtime handoff');
  } finally {
    await app.evaluate(({ ipcMain }) => {
      globalThis.navigationRelease?.();
      ipcMain.removeHandler('desktop');
      ipcMain.handle('desktop', globalThis.navigationOriginalHandler);
    });
  }
  phase = 'cold latest-target navigation';
  const cold = await page.evaluate(async () => {
    const times = [];
    const started = performance.now();
    const requests = [0, 1, 2].map(index => window.desktop.navigateSession(`navigation-${index}`));
    const results = await Promise.all(requests);
    times.push(performance.now() - started);
    return { ids: results.map(result => result?.state.sessionId ?? null), times };
  });
  assert.deepEqual(cold.ids, [null, null, 'navigation-2']);
  await page.reload();
  await opened(2);
  console.log('Cold coalesced navigation ms:', Math.round(cold.times[0]));
  phase = 'two overtaken startups cannot block a resident or unlock billing changes';
  const residentRuntimeId = (await page.evaluate(() => window.desktop.snapshot())).runtimeId;
  await app.evaluate(({ app }) => {
    const { join, resolve } = process.getBuiltinModule('path');
    const runtime = app.isPackaged ? join(process.resourcesPath, 'runtime') : resolve('runtime');
    const sessionEntry = join(runtime, 'step/dist/bundle/step.js');
    const childProcess = process.getBuiltinModule('child_process');
    const spawn = childProcess.spawn;
    const set = Map.prototype.set;
    globalThis.navigationDiagnosticPreparations = new Map();
    // Capture only fixture-owned worker/preparation maps; never change their values.
    Map.prototype.set = function (key, value) {
      if (value && typeof value === 'object' && value.rpc && value.pendingUI instanceof Map
        && Number.isInteger(value.operations) && key === value.id) globalThis.navigationDiagnosticWorkers = this;
      if (typeof key === 'string' && /^navigation-\d$/.test(key) && value && typeof value === 'object') {
        const kind = typeof value.then === 'function' ? 'opening' : value.controller && typeof value.cold === 'boolean' ? 'navigation' : undefined;
        if (kind) set.call(globalThis.navigationDiagnosticPreparations, this, kind);
      }
      return set.call(this, key, value);
    };
    let claimed = 0;
    const releases = [];
    globalThis.navigationStalled = 0;
    globalThis.navigationReleaseStartup = index => releases[index]?.();
    childProcess.spawn = function (...args) {
      const child = spawn.apply(this, args);
      let workerArgs = args[1];
      const jobIndex = workerArgs?.indexOf('-File'), specIndex = workerArgs?.indexOf('-Spec');
      if (jobIndex >= 0 && specIndex >= 0 && workerArgs[jobIndex + 1] === join(runtime, 'windows-runtime-job.ps1')) {
        try { workerArgs = JSON.parse(Buffer.from(workerArgs[specIndex + 1], 'base64').toString('utf8')).args; }
        catch { return child; }
      }
      // Management RPC also spawns here, but cannot consume a cold-session slot.
      if (claimed >= 2 || !Array.isArray(workerArgs) || workerArgs[0] !== sessionEntry
        || !workerArgs.includes('--mode') || !workerArgs.includes('rpc')) return child;
      const index = claimed++;
      const write = child.stdin.write;
      let held = false;
      child.stdin.write = function (...values) {
        let command;
        try { command = JSON.parse(String(values[0])); } catch {}
        if (command?.type === 'get_state' && !held) {
          held = true;
          globalThis.navigationStalled++;
          releases[index] = () => {
            releases[index] = undefined;
            child.stdin.write = write;
            write.apply(child.stdin, values);
          };
          return true;
        }
        return write.apply(this, values);
      };
      return child;
    };
    globalThis.navigationRestoreSpawn = () => {
      childProcess.spawn = spawn;
      Map.prototype.set = set;
      globalThis.navigationDiagnosticWorkers = undefined;
      globalThis.navigationDiagnosticPreparations = undefined;
    };
  });
  try {
    await row(1).click();
    const waitForStartups = count => app.evaluate(async (_electron, count) => {
      const deadline = Date.now() + 10000;
      while (globalThis.navigationStalled < count && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
      if (globalThis.navigationStalled < count) throw new Error('Fixture startups were not intercepted');
    }, count);
    await waitForStartups(1);
    await page.getByRole('textbox', { name: '消息', exact: true }).fill('Draft for overtaken one');
    await row(0).click();
    await waitForStartups(2);
    await page.getByRole('textbox', { name: '消息', exact: true }).fill('Draft for overtaken zero');
    await row(2).click();
    await opened(2);
    assert.equal((await page.evaluate(() => window.desktop.snapshot())).runtimeId, residentRuntimeId,
      'Two cold startups cannot queue or replace a connected resident');
    const commands = await page.evaluate(async () => {
      const snapshot = await window.desktop.snapshot();
      return window.desktop.command('get_commands', {}, snapshot.runtimeId);
    });
    assert.ok(Array.isArray(commands.commands), 'A reused resident is immediately usable while both startups are held');
    await assert.rejects(page.evaluate(() => window.desktop.logout()), /operation in progress/i,
      'Account changes remain locked while either startup uses the active credentials');
    await app.evaluate(() => globalThis.navigationReleaseStartup(0));
    const coldReading = await page.evaluate(() => window.desktop.sessionReading('navigation-3'));
    const turnIds = messages => messages.filter(message => message.role === 'user').map(message => message.entryId);
    const originalTurnIds = Array.from({ length: 100 }, (_, index) => `user-${index}`);
    assert.deepEqual(turnIds(coldReading.messages), originalTurnIds);
    assert.ok(!JSON.stringify(coldReading.messages).includes('COMPACTED_CONTEXT_PREVIEW'));
    assert.ok(!JSON.stringify(coldReading.messages).includes('ABANDONED_BRANCH_MUST_NOT_PAINT'));
    await row(3).click();
    await opened(3);
    const authoritative = await page.evaluate(() => window.desktop.snapshot());
    const transcript = messages => messages.map(({ role, content, entryId, customType }) => ({ role, content, entryId, customType }));
    assert.deepEqual(transcript(coldReading.messages), transcript(authoritative.messages),
      'Read-only compaction, custom messages and branch IDs match the actual runtime transcript');
    phase = 'compacted transcript navigation and model context stay independent';
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1706, 900));
    const navTool = page.locator('.right-tool-rail').getByRole('button', { name: '会话导航', exact: true });
    await navTool.click();
    const navigation = page.locator('#conversation-navigation-panel nav');
    await page.locator('.conversation-nav-track.is-open:not(.is-overlay)').waitFor();
    await navigation.getByRole('button').first().waitFor();
    assert.deepEqual(await navigation.locator('.nav-turn-number').allTextContents(),
      Array.from({ length: 100 }, (_, index) => String(100 - index)));
    assert.match(await navigation.getByRole('button').first().innerText(), /question 99/);
    await page.screenshot({ path: join(output, 'session-navigation-compacted-100.png') });
    await navigation.getByRole('button').last().click();
    await page.waitForFunction(() => document.querySelector('#conversation-navigation-panel [aria-current="location"] .nav-turn-number')?.textContent === '1');
    await page.waitForFunction(() => {
      const view = document.querySelector('#conversation-scroll')?.getBoundingClientRect();
      const message = document.querySelector('article[data-message-index="0"] .message-body');
      const first = message?.getBoundingClientRect();
      return view && first && first.top >= view.top - 1 && first.bottom <= view.bottom
        && message.contains(document.elementFromPoint(first.left + first.width / 2, first.top + first.height / 2));
    });
    await page.screenshot({ path: join(output, 'session-navigation-compacted-first-turn.png') });
    await page.locator('.right-tool-rail').getByRole('button', { name: '上下文', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#context-tab-user small')?.textContent === '52');
    const context = await page.evaluate(async () => {
      const snapshot = await window.desktop.snapshot();
      return window.desktop.contextMessages(snapshot.runtimeId, snapshot.state.sessionId);
    });
    assert.equal(context.filter(message => message.role === 'user').length, 52);
    assert.ok(JSON.stringify(context).includes('COMPACTED_CONTEXT_PREVIEW'));
    await assert.rejects(page.evaluate(() => window.desktop.snapshot().then(snapshot =>
      window.desktop.contextMessages(snapshot.runtimeId, 'navigation-0'))), /Session changed/);
    await page.locator('#context-panel').getByRole('button', { name: '关闭上下文', exact: true }).click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1400, 900));
    phase = 'idle recycling continues while an obsolete startup is held';
    for (const index of [4, 1, 2, 3]) {
      await row(index).click();
      await opened(index);
      if (index === 1) assert.equal(await page.getByRole('textbox', { name: '消息', exact: true }).evaluate(element => element.value),
        'Draft for overtaken one', 'Overtaken startup retains only its own draft');
      await waitForTrimmedResidents(page);
    }
    const reopened = await page.evaluate(() => window.desktop.snapshot());
    assert.deepEqual(turnIds(reopened.messages), originalTurnIds);
    await assert.rejects(page.evaluate(() => window.desktop.logout()), /operation in progress/i,
      'Recycling cannot release the shared account/settings lock');
    await page.evaluate(() => {
      window.navigationBackgroundPrepared = false;
      window.navigationStopBackgroundObserver = window.desktop.onEvent(event => {
        if (event.type === 'desktop_runtimes' && event.runtimes.some(runtime => runtime.sessionId === 'navigation-0'))
          window.navigationBackgroundPrepared = true;
      });
    });
    await app.evaluate(() => globalThis.navigationReleaseStartup(1));
    await page.waitForFunction(() => window.navigationBackgroundPrepared);
    await waitForTrimmedResidents(page);
    assert.equal((await page.evaluate(() => window.desktop.snapshot())).state.sessionId, 'navigation-3',
      'A late prepared worker cannot reactivate its overtaken target');
  } finally {
    await page.evaluate(() => window.navigationStopBackgroundObserver?.());
    await app.evaluate(() => {
      for (let index = 0; index < 2; index++) {
        globalThis.navigationReleaseStartup?.(index);
      }
      globalThis.navigationRestoreSpawn();
    });
  }
  phase = 'fixed circular loading indicator';
  const spinnerGeometry = await row(2).evaluate(button => {
    const spinner = document.createElement('span');
    spinner.className = 'session-navigation-spinner';
    spinner.setAttribute('role', 'status');
    button.append(spinner);
    const style = getComputedStyle(spinner);
    const rect = spinner.getBoundingClientRect();
    const result = { width: style.width, height: style.height, grow: style.flexGrow,
      basis: style.flexBasis, boundsWidth: rect.width, boundsHeight: rect.height };
    spinner.remove();
    return result;
  });
  assert.equal(spinnerGeometry.width, '12px', 'Title span rules must not stretch the loading indicator');
  assert.equal(spinnerGeometry.height, '12px');
  assert.equal(spinnerGeometry.grow, '0');
  assert.equal(spinnerGeometry.basis, '12px');
  assert.ok(Math.abs(spinnerGeometry.boundsWidth - spinnerGeometry.boundsHeight) < .1,
    'The rotating loading indicator remains circular');
  phase = 'rapid sidebar clicks and identity agreement';
  await page.evaluate(() => {
    for (const index of [0, 1, 3]) document.querySelector(`[data-reorder-id="navigation-${index}"] > button`).click();
    window.navigationImmediate = {
      selected: document.querySelector('.session-row.selected')?.dataset.reorderId,
      sendingDisabled: document.querySelector('.composer > .composer-input')?.disabled,
    };
  });
  await opened(3);
  assert.ok(!(await page.locator('.messages').textContent()).includes('Answer 0/'));
  phase = 'draft and reading anchor';
  await row(0).click();
  await opened(0);
  assert.equal(await page.getByRole('textbox', { name: '消息', exact: true }).evaluate(element => element.value),
    'Draft for overtaken zero', 'Rapid switching keeps the other target draft separate');
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('Retained draft zero');
  const reading = await page.evaluate(() => {
    const viewport = document.querySelector('#conversation-scroll');
    const article = document.querySelector('.messages > article[data-message-index="12"]');
    viewport.dispatchEvent(new WheelEvent('wheel'));
    viewport.scrollTop += article.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 35;
    viewport.dispatchEvent(new Event('scroll'));
    return { screenTop: article.getBoundingClientRect().top,
      viewportTop: viewport.getBoundingClientRect().top, scrollTop: viewport.scrollTop };
  });
  for (const index of [1, 2, 3, 4]) { await row(index).click(); await opened(index); }
  assert.ok(!(await page.evaluate(() => window.desktop.snapshot())).runtimes.some(runtime => runtime.sessionId === 'navigation-0'), 'Old idle worker must actually be recycled');
  phase = 'read-only fast preview after recycling';
  await page.evaluate(() => {
    window.previewEvidence = [];
    const observer = new MutationObserver(() => {
      const preview = document.querySelector('.session-reading-preview');
      const anchor = preview?.querySelector('article[data-message-index="12"]');
      if (preview) window.previewEvidence.push({
        inert: preview.inert, disabled: document.querySelector('.composer > .composer-input').disabled,
        text: preview.textContent.includes('Answer 0/'),
        screenTop: anchor?.getBoundingClientRect().top,
      });
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true });
    window.navigationPreviewObserver = observer;
    document.querySelector('[data-reorder-id="navigation-0"] > button').click();
  });
  await opened(0);
  const preview = await page.evaluate(() => { window.navigationPreviewObserver.disconnect(); return window.previewEvidence; });
  assert.ok(preview.some(value => !value.inert && !value.disabled && value.text), 'Recycled history and target draft are usable before execution reconnects');
  assert.equal(await page.getByRole('textbox', { name: '消息', exact: true }).evaluate(element => element.value), 'Retained draft zero');
  const restored = await page.evaluate(() => {
    const viewport = document.querySelector('#conversation-scroll');
    const article = document.querySelector('.messages > article[data-message-index="12"]');
    return { screenTop: article.getBoundingClientRect().top,
      viewportTop: viewport.getBoundingClientRect().top, scrollTop: viewport.scrollTop };
  });
  const previewTop = preview.findLast(value => value.text && Number.isFinite(value.screenTop))?.screenTop;
  const recycledReading = { previous: reading, previewTop, restored };
  console.log('Recycled reading positions:', JSON.stringify(recycledReading));
  assert.ok(Number.isFinite(previewTop) && Math.abs(previewTop - reading.screenTop) < 3
    && Math.abs(restored.screenTop - reading.screenTop) < 3, 'Recycled session retains its screen anchor in preview and live');
  await page.screenshot({ path: join(output, 'session-navigation-light.png') });
  phase = 'controlled draft preview and dual navigation/snapshot failure';
  await row(1).click();
  await opened(1);
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('Retained draft one');
  await row(0).click();
  await opened(0);
  await app.evaluate(({ ipcMain }) => {
    globalThis.navigationOriginalHandler = ipcMain._invokeHandlers.get('desktop');
    globalThis.navigationSnapshotFailures = 0;
    ipcMain.removeHandler('desktop');
    ipcMain.handle('desktop', async (event, method, ...args) => {
      if (method === 'navigateSession') {
        await new Promise(done => { globalThis.navigationReleaseFailure = done; });
        throw new Error('NAVIGATION_DOUBLE_FAILURE');
      }
      if (method === 'snapshot') {
        globalThis.navigationSnapshotFailures++;
        throw new Error('SNAPSHOT_DOUBLE_FAILURE');
      }
      return globalThis.navigationOriginalHandler(event, method, ...args);
    });
  });
  try {
    await row(1).click();
    await page.waitForFunction(() => {
      const input = document.querySelector('.composer > .composer-input');
      return !input?.disabled && input.value === 'Retained draft one' &&
        document.querySelector('.composer-wrap')?.getAttribute('aria-busy') === 'true';
    });
    await page.getByRole('textbox', { name: '消息', exact: true }).fill('Edited while failed target was opening');
    await app.evaluate(() => globalThis.navigationReleaseFailure());
    await page.getByRole('alert').filter({ hasText: 'NAVIGATION_DOUBLE_FAILURE' }).waitFor();
    await page.waitForFunction(() => {
      const input = document.querySelector('.composer > .composer-input');
      return !input?.disabled && input?.value === 'Edited while failed target was opening'
        && document.querySelector('.session-reading-status')?.textContent.includes('运行时未连接');
    });
    assert.equal(await app.evaluate(() => globalThis.navigationSnapshotFailures), 0,
      'Failure retains the inert target; it must not reconcile back to another conversation');
    assert.equal(await page.locator('.window-session-title').textContent(), 'Navigation 1');
    assert.ok(await page.locator('.composer-action-button').isDisabled());
    await modelPlaceholder(true);
    await page.screenshot({ path: join(output, 'session-navigation-model-failed.png') });
  } finally {
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('desktop');
      ipcMain.handle('desktop', globalThis.navigationOriginalHandler);
      delete globalThis.navigationOriginalHandler;
      delete globalThis.navigationReleaseFailure;
    });
  }
  await row(0).click();
  await opened(0);
  await row(1).click();
  await opened(1);
  assert.equal(await page.getByRole('textbox', { name: '消息', exact: true }).evaluate(element => element.value),
    'Edited while failed target was opening', 'Failed navigation preserves the target draft independently');
  await row(0).click();
  await opened(0);
  await row(2).click();
  await opened(2);
  await row(0).click();
  await opened(0);
  assert.equal(await page.getByRole('textbox', { name: '消息', exact: true }).evaluate(element => element.value),
    'Retained draft zero', 'Failed target preview must not overwrite the source draft or its later cache');
  phase = 'cold directory failure stays with the attempted navigation';
  const directoryWarning = page.locator('.app-error-banner[data-kind="workspace"]');
  await rename(failureProject, `${failureProject}-unavailable`);
  try {
    await row(5).click();
    await directoryWarning.waitFor({ timeout: 60000 });
    assert.equal(await directoryWarning.locator('.app-error-path').textContent(), failureProject);
    const failedSnapshot = await page.evaluate(() => window.desktop.snapshot());
    assert.equal(failedSnapshot.state.sessionId, 'navigation-0');
    assert.equal(failedSnapshot.startupWorkspaceIssue, undefined, 'a failed target is not part of the active snapshot');
    assert.equal(await page.locator('.window-session-title').textContent(), 'Navigation 5');
    assert.ok(await page.locator('.composer-action-button').isDisabled());
    await modelPlaceholder(true);
    await directoryWarning.getByRole('button', { name: '关闭', exact: true }).click();
    await directoryWarning.waitFor({ state: 'detached' });
    await row(0).click();
    await opened(0);
    assert.equal(await directoryWarning.count(), 0, 'dismissed warning does not return on the next snapshot');
    await row(5).click();
    await directoryWarning.waitFor({ timeout: 60000 });
    // Leaving without dismissing also clears the failure without repairing the old path.
    await row(0).click();
    await opened(0);
    assert.equal(await directoryWarning.count(), 0, 'an undismissed target warning cannot follow navigation');
    await page.reload();
    await opened(0);
    assert.equal(await directoryWarning.count(), 0, 'reload does not restore an old navigation failure');
  } finally { await rename(`${failureProject}-unavailable`, failureProject); }
  await row(5).click();
  await opened(5);
  await page.reload();
  await opened(5);
  assert.equal(await directoryWarning.count(), 0);
  phase = 'disconnected resident history recovery';
  const crashed = await page.evaluate(() => window.desktop.snapshot());
  await page.evaluate(() => {
    window.navigationExits = [];
    window.stopNavigationExits = window.desktop.onEvent(event => {
      if (event.type === 'desktop_exit') window.navigationExits.push(event.runtimeId);
    });
  });
  const mainPid = await app.evaluate(() => process.pid);
  const crashedPids = fixtureRuntimeChildren(mainPid);
  for (const pid of crashedPids) {
    try {
      if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'pipe' });
      else process.kill(pid);
    } catch (error) {
      // Idle workers can exit between enumeration and termination; live failures still fail.
      try { process.kill(pid, 0); } catch (probe) { if (probe.code === 'ESRCH') continue; }
      throw error;
    }
  }
  assert.ok(crashedPids.length > 0, 'Only fixture-owned RPC children are terminated');
  await page.waitForFunction(runtimeId => window.navigationExits.includes(runtimeId), crashed.runtimeId);
  await page.evaluate(() => window.stopNavigationExits());
  await row(0).click();
  await opened(0);
  await row(5).click();
  await opened(5);
  const recovered = await page.evaluate(() => window.desktop.snapshot());
  assert.notEqual(recovered.runtimeId, crashed.runtimeId);
  assert.ok(!recovered.runtimes.some(runtime => runtime.runtimeId === crashed.runtimeId));
  phase = 'late preview cannot overwrite a ready or different session';
  await page.reload();
  await opened(5);
  await app.evaluate(({ ipcMain }) => {
    globalThis.navigationOriginalHandler = ipcMain._invokeHandlers.get('desktop');
    globalThis.navigationGate = new Promise(resolve => { globalThis.navigationRelease = resolve; });
    globalThis.navigationReadingHeld = false;
    ipcMain.removeHandler('desktop');
    ipcMain.handle('desktop', async (event, method, ...args) => {
      const result = await globalThis.navigationOriginalHandler(event, method, ...args);
      if (method === 'sessionReading') {
        globalThis.navigationReadingHeld = true;
        await globalThis.navigationGate;
        return { ...result, sessionId: args[0], version: 'obsolete',
          messages: [{ role: 'user', content: 'LATE_STALE_PREVIEW_MUST_NOT_PAINT' }] };
      }
      return result;
    });
  });
  try {
    await row(1).click();
    await opened(1);
    assert.equal(await app.evaluate(() => globalThis.navigationReadingHeld), true);
    await row(0).click();
    await opened(0);
    await app.evaluate(() => globalThis.navigationRelease());
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(!(await page.locator('.messages').textContent()).includes('LATE_STALE_PREVIEW'));
    assert.equal((await page.evaluate(() => window.desktop.snapshot())).state.sessionId, 'navigation-0');
  } finally {
    await app.evaluate(({ ipcMain }) => {
      globalThis.navigationRelease?.();
      ipcMain.removeHandler('desktop');
      ipcMain.handle('desktop', globalThis.navigationOriginalHandler);
    });
  }
  phase = 'optional reading failure falls back to authoritative startup';
  await page.reload();
  await opened(0);
  await app.evaluate(({ ipcMain }) => {
    globalThis.navigationOriginalHandler = ipcMain._invokeHandlers.get('desktop');
    ipcMain.removeHandler('desktop');
    ipcMain.handle('desktop', (event, method, ...args) => {
      if (method === 'sessionReading') throw new Error('OPTIONAL_READING_UNAVAILABLE');
      return globalThis.navigationOriginalHandler(event, method, ...args);
    });
  });
  try {
    await row(2).click();
    await opened(2);
    assert.ok(!(await page.locator('body').textContent()).includes('OPTIONAL_READING_UNAVAILABLE'));
  } finally {
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('desktop');
      ipcMain.handle('desktop', globalThis.navigationOriginalHandler);
    });
  }
  phase = 'bidirectional model restoration and held rapid switches';
  await row(4).click();
  await opened(4);
  await app.evaluate(({ ipcMain }) => {
    globalThis.navigationOriginalHandler = ipcMain._invokeHandlers.get('desktop');
    globalThis.navigationModelReleases = [];
    globalThis.navigationPreviewReleases = [];
    ipcMain.removeHandler('desktop');
    ipcMain.handle('desktop', async (event, method, ...args) => {
      if (method === 'navigateSession')
        await new Promise(resolve => globalThis.navigationModelReleases.push(resolve));
      if (method === 'sessionSelectionPreview' && args[0] === 'navigation-4')
        await new Promise(resolve => globalThis.navigationPreviewReleases.push(resolve));
      return globalThis.navigationOriginalHandler(event, method, ...args);
    });
  });
  try {
    await page.getByRole('button', { name: '模型与思考强度', exact: true }).click();
    await page.getByRole('dialog', { name: '模型与思考强度', exact: true }).waitFor();
    await row(1).click();
    const loading = await modelPlaceholder();
    await page.screenshot({ path: join(output, 'session-navigation-model-loading-light.png') });
    await app.evaluate(() => globalThis.navigationModelReleases.shift()());
    await opened(1);
    await row(4).click();
    const reverse = await modelPlaceholder();
    assert.ok(Math.abs(reverse.rightGap - loading.rightGap) < 0.001, 'Both directions keep the original gap before Send');
    await page.evaluate(() => window.desktop.preferences({ theme: 'dark' }));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(700, 700));
    await modelPlaceholder();
    assert.equal(await page.locator('.model-effort-loading-icon').count(), 0, 'Only sending indicates preparation');
    await page.screenshot({ path: join(output, 'session-navigation-model-loading-dark-narrow.png') });
    await app.evaluate(() => globalThis.navigationModelReleases.shift()());
    await opened(4);
    await page.evaluate(() => window.desktop.preferences({ theme: 'light' }));
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1400, 900));
    for (const index of [1, 0, 3]) { await row(index).click(); await modelPlaceholder(); }
    await app.evaluate(() => {
      globalThis.navigationModelReleases.shift()();
      globalThis.navigationModelReleases.shift()();
    });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator('.window-session-title').textContent(), 'Navigation 3');
    await modelPlaceholder();
    await app.evaluate(() => globalThis.navigationModelReleases.shift()());
    await opened(3);
  } finally {
    await app.evaluate(({ ipcMain }) => {
      for (const release of globalThis.navigationModelReleases) release();
      for (const release of globalThis.navigationPreviewReleases) release();
      ipcMain.removeHandler('desktop');
      ipcMain.handle('desktop', globalThis.navigationOriginalHandler);
    });
  }
  await row(5).click();
  await opened(5);
  phase = 'dark narrow and reduced motion';
  await page.evaluate(() => window.desktop.preferences({ theme: 'dark' }));
  await page.reload();
  await opened(5);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(700, 700));
  await page.screenshot({ path: join(output, 'session-navigation-dark-narrow.png') });
  await page.evaluate(async () => {
    if (!window.navigationModelObserver) throw new Error('Model navigation observer was not installed after reload');
    await Promise.all(window.navigationModelReports);
    window.navigationModelObserver.disconnect();
  });
  assert.ok(modelObservations.some(value => value.readiness?.includes('运行时未连接 · 模型未就绪')),
    'Failure remains observable without presenting an unavailable model as ready');
  assert.ok(modelObservations.length >= 10, 'Multiple document generations and held switches were actually monitored');
  for (const value of modelObservations.filter(value => value.effort)) {
    const expected = modelFor(Number(value.title?.match(/(\d+)$/)?.[1]));
    assert.equal(value.effort, expected.label);
    assert.ok([expected.name, '模型待确认', '模型未就绪'].includes(value.placeholder));
  }
  const stale = modelObservations.filter(value => value.selection !== null);
  assert.deepEqual(stale, []);
  assert.deepEqual(errors, []);
  await writeFile(join(output, 'session-navigation-results.json'), JSON.stringify({
    modelChecks, modelObservations, staleModels: stale, errors, readingHandoff, recycledReading,
    bidirectionalModelRestoration: true, heldRapidSwitches: true, failurePlaceholder: true,
    lightDarkNarrowReducedMotion: true, compactedTurns: { transcript: 100, modelContext: 52 },
  }, null, 2));
} catch (error) {
  console.error('Navigation acceptance failed during:', phase);
  const page = await app.firstWindow().catch(() => null);
  if (page) {
    await page.screenshot({ path: join(output, 'session-navigation-failure.png') }).catch(() => {});
    console.error(await page.evaluate(() => ({
      title: document.querySelector('.window-session-title')?.textContent,
      error: document.querySelector('.app-error-banner')?.textContent,
      selected: document.querySelector('.session-row.selected')?.dataset.reorderId,
    })).catch(() => null));
  }
  throw error;
} finally { await closeDesktopFixtureAndWait(app); }
console.log('Session navigation passed: authoritative model/effort restoration, loading/failure placeholders, latest-target commits, two-startup resident bypass, bounded background recycling, locked billing changes, interactive read-only history, isolated editable drafts, caret handoff, anchors, failure recovery and narrow/reduced-motion layout.');
