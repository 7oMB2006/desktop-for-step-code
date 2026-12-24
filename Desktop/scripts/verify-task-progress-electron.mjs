import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import { mkdtemp } from './test-profile.mjs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { closeDesktopFixture } from './close-desktop-fixture.mjs';
import { captureWaapi } from './capture-waapi.mjs';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { waitForSessionFixtureSnapshot } from './session-fixture.mjs';

const profile = await mkdtemp(join(tmpdir(), 'step-task-progress-'));
const workspace = join(profile, 'workspace');
const runtimeProfile = join(profile, 'step-runtime');
await mkdir(workspace);
await mkdir(join(runtimeProfile, 'sessions'), { recursive: true });
await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'zh', theme: 'light', workspace, workspaces: [workspace], completionSound: true }));
await writeFile(join(runtimeProfile, 'config.toml'), [
  'defaultProvider = "fixture"', 'defaultModel = "fixture"', 'permissionPreset = "approve-for-me"',
  '[telemetry]', 'enabled = false', '[mcp_servers.steppage__steppage]', 'enabled = false', '',
].join('\n'));
const timestamp = new Date().toISOString();
const task = (id, subject, status) => ({ id, subject, status, description: subject,
  blocks: [], blockedBy: [], createdAt: Date.now(), updatedAt: Date.now() });
await writeFile(join(runtimeProfile, 'sessions', 'progress-fixture.jsonl'), [
  { type: 'session', version: 3, id: 'progress-fixture', cwd: workspace, timestamp },
  { type: 'message', id: 'u', parentId: null, timestamp, message: { role: 'user', content: '核对日报并归档。', timestamp: Date.now() } },
  { type: 'custom', id: 'tasks', parentId: 'u', timestamp, customType: 'step-tasks', data: {
    nextId: 3, activePlan: { id: 'progress-plan', title: '每日简报' },
    tasks: [task('1', '核对日报', 'completed'), task('2', '验证并归档', 'in_progress')],
  } },
  { type: 'message', id: 'a', parentId: 'tasks', timestamp, message: { role: 'assistant', content: [{ type: 'text', text: '日报已经核对，继续归档。' }],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } }, timestamp: Date.now() } },
  { type: 'session_info', id: 'name', parentId: 'a', timestamp, name: '进度条声画验收' },
].map(entry => JSON.stringify(entry)).join('\n') + '\n');
let taskUpdateRequests = 0;
let taskSummaryRequests = 0;
let nextTurnRequests = 0;
let finishTaskAnswer;
let finishNextTurn;
const confirmationPrompt = '下一轮只回复确认即可。';
const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({
  id: 'progress', object: 'chat.completion.chunk', model: 'fixture', created: 1,
  choices: [{ index: 0, delta, finish_reason }],
})}\n\n`;
const server = createServer(async (request, response) => {
  let body = '';
  for await (const part of request) body += part;
  const { messages = [] } = JSON.parse(body);
  // Auxiliary requests and trailing context reminders must not consume the task scenario.
  const scenario = [...messages].reverse().filter(message => message.role === 'user')
    .map(message => JSON.stringify(message.content))
    .find(content => /完成最后一项，然后总结。|下一轮只回复确认即可。/.test(content)) ?? '';
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  if (scenario.includes('完成最后一项，然后总结。')
    && !messages.some(message => message.role === 'tool' && message.tool_call_id === 'finish-task')) {
    taskUpdateRequests++;
    response.end(chunk({ role: 'assistant', tool_calls: [{
      index: 0, id: 'finish-task', type: 'function', function: {
        name: 'task_update', arguments: JSON.stringify({ taskId: '2', status: 'completed' }),
      },
    }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
  } else if (scenario.includes('完成最后一项，然后总结。')) {
    taskSummaryRequests++;
    response.write(chunk({ role: 'assistant', content: '归档已完成，正在汇总结果。' }));
    finishTaskAnswer = () => response.end(chunk({ content: '本轮任务已完成。' }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  } else if (scenario.includes(confirmationPrompt)) {
    nextTurnRequests++;
    response.write(chunk({ role: 'assistant', content: '确认。' }));
    finishNextTurn = () => response.end(chunk({}, 'stop') + 'data: [DONE]\n\n');
  } else {
    response.end(chunk({ role: 'assistant', content: '确认。' }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
await writeFile(join(runtimeProfile, 'models.json'), JSON.stringify({ providers: { fixture: {
  baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'local-fixture-only',
  models: [{ id: 'fixture', name: 'Local fixture', contextWindow: 32768, maxTokens: 2048 }],
} } }));
await mkdir('test-results', { recursive: true });
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const executablePath = process.env.DESKTOP_VERIFY_EXE;
let app;
let page;
const errors = [];
const screenshot = async path => {
  if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') return page.screenshot({ path });
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    const image = await contents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    if (image.isEmpty()) throw new Error('Missing hidden task progress screenshot');
    return image.toPNG().toString('base64');
  });
  await writeFile(path, Buffer.from(png, 'base64'));
};
try {
  app = await launchDesktopAcceptance(electron, { ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : [resolve('.')]), '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion'],
    env, timeout: 60000 });
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') {
      window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
    }
    window.setSize(1600, 950);
  });
  await page.getByRole('button', { name: '进度条声画验收', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.conversation')?.getAttribute('aria-busy') === 'false'
    && !document.querySelector('.composer-wrap[aria-busy="true"]') && !document.querySelector('.composer > .composer-input')?.disabled);
  await page.locator('.composer > .composer-input').fill('/todos');
  await page.locator('.composer > .composer-input').press('Escape');
  await page.locator('.composer > .composer-input').press('Enter');
  const board = page.getByRole('complementary', { name: '摘要', exact: true });
  const progress = board.getByRole('progressbar');
  await progress.waitFor();
  assert.equal(await board.getByRole('heading', { name: '推进清单', exact: true }).evaluate(element => element === document.activeElement), true);
  assert.equal(await progress.getAttribute('aria-valuenow'), '1');
  await board.evaluate(boardRoot => {
    window.progressAudio = [];
    window.progressFrames = [];
    HTMLMediaElement.prototype.play = function () {
      window.progressAudio.push({ phase: document.querySelector('.sb-task-progress')?.dataset.phase, at: performance.now() });
      return Promise.resolve();
    };
    window.progressRecording = true;
    const readFrame = () => {
      const root = document.querySelector('.sb-task-progress');
      if (root && window.progressFrames.length < 2400) {
        const transform = new DOMMatrix(getComputedStyle(root).transform);
        window.progressFrames.push({ phase: root.dataset.phase, y: transform.m42, at: performance.now(),
          width: root.querySelector('.task-progress-fill').getBoundingClientRect().width,
          full: root.getBoundingClientRect().width, dust: root.querySelector('.task-progress-dust').children.length });
      }
    };
    const record = () => {
      readFrame();
      if (window.progressRecording && window.progressFrames.length < 2400) requestAnimationFrame(record);
    };
    window.progressObserver = new MutationObserver(() => {
      if (window.progressRecording) readFrame();
    });
    window.progressObserver.observe(boardRoot, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-phase'] });
    requestAnimationFrame(record);
  });
  await page.locator('.composer > .composer-input').fill('完成最后一项，然后总结。');
  await page.locator('.composer > .composer-input').press('Enter');
  await page.waitForFunction(() => document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow') === '1'
    && document.querySelector('[role=progressbar]')?.getAttribute('aria-valuemax') === '1'
    && document.querySelector('.sb-task-progress')?.dataset.phase === 'running');
  await board.locator('.sb-task-history').getByRole('button', { name: /已完成任务.*1 项/ }).waitFor();
  assert.equal(await progress.getAttribute('data-phase'), 'running', 'Task completion must wait for round completion');
  assert.equal(await page.evaluate(() => window.progressAudio.length), 0);
  await page.waitForFunction(() => window.progressFrames.some(frame =>
    frame.phase === 'running' && Math.abs(frame.full - frame.width) < 1));
  await screenshot('test-results/task-progress-electron-full-waiting.png');
  assert.equal(typeof finishTaskAnswer, 'function');
  assert.equal(taskUpdateRequests, 1, 'The task command runs once regardless of auxiliary requests');
  assert.equal(taskSummaryRequests, 1, 'Only the post-tool answer is held for completion');
  await page.locator('.composer > .composer-input').fill('/todos');
  await page.locator('.composer > .composer-input').press('Escape');
  await page.locator('.composer > .composer-input').press('Enter');
  const inspected = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(inspected.pendingMessages?.length ?? 0, 0, 'Inspecting tasks while running never queues model input');
  assert.equal(inspected.messages.some(message => message.role === 'user'
    && (typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).includes('/todos')), false,
  'The local shortcut is not written into the native conversation or task history');
  assert.equal(await progress.getAttribute('data-phase'), 'running', 'Inspection cannot settle or restart completion motion');
  assert.equal(await page.evaluate(() => window.progressAudio.length), 0);
  const impact = await captureWaapi(page, '.sb-task-progress', () => {
    finishTaskAnswer();
    finishTaskAnswer = undefined;
  });
  let impactEvidence;
  try {
    impactEvidence = await impact.evaluate(animation => ({
      duration: animation.effect.getTiming().duration,
      frames: [0, .16, .38, .62, .8, 1].map(progress => {
        animation.currentTime = animation.effect.getTiming().duration * progress;
        return { progress, y: new DOMMatrix(getComputedStyle(animation.effect.target).transform).m42 };
      }),
    }));
  } finally {
    await impact.evaluate(animation => { animation.currentTime = 0; animation.play(); });
    await impact.dispose();
  }
  await page.waitForFunction(() => window.progressFrames.some(frame => frame.phase === 'settling'));
  await progress.waitFor();
  await page.waitForFunction(() => document.querySelector('.sb-task-progress')?.dataset.phase === 'complete');
  await page.waitForFunction(() => !document.querySelector('.sb-task-progress .task-progress-dust i'), undefined, { timeout: 5000 });
  await page.evaluate(() => { window.progressRecording = false; window.progressObserver.disconnect(); });
  const evidence = await page.evaluate(() => ({ frames: window.progressFrames, audio: window.progressAudio }));
  assert.equal(evidence.audio.length, 1, 'Real completion event plays one sound');
  assert.equal(evidence.audio[0].phase, 'settling');
  assert.equal(impactEvidence.duration, 360);
  assert.ok(impactEvidence.frames.some(frame => Math.abs(frame.y) > 1.5));
  assert.equal(impactEvidence.frames[0].y, 0);
  assert.equal(impactEvidence.frames.at(-1).y, 0);
  console.log('Native task impact sample:', JSON.stringify(impactEvidence));
  assert.ok(evidence.frames.some(frame => frame.dust > 0));
  assert.ok(evidence.frames.some(frame => frame.phase === 'running' && Math.abs(frame.full - frame.width) < 1));
  assert.equal(await board.locator('.task-progress-dust i').count(), 0);
  await screenshot('test-results/task-progress-electron-complete.png');
  await board.getByRole('button', { name: '关闭侧栏', exact: true }).click();
  await board.waitFor({ state: 'hidden' });
  await page.locator('.right-tool-rail').getByRole('button', { name: '摘要', exact: true }).click();
  await progress.waitFor();
  await page.waitForFunction(() => document.querySelector('.sb-task-progress')?.dataset.phase === 'complete');
  assert.equal(await page.evaluate(() => window.progressAudio.length), 1);
  assert.equal(await progress.evaluate(element => element.getAnimations().length), 0);
  await page.locator('.composer > .composer-input').fill(confirmationPrompt);
  await page.locator('.composer > .composer-input').press('Enter');
  const history = board.locator('.sb-task-history');
  const trigger = history.getByRole('button', { name: /已完成计划.*2 项/ });
  await trigger.waitFor();
  assert.equal(await progress.count(), 0, 'Next turn retires all previous completed tasks');
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  await trigger.click();
  const retiredTask = history.getByRole('button', { name: /验证并归档/ });
  await retiredTask.waitFor();
  await page.locator('.conversation .message.assistant .response-text').getByText('确认。', { exact: true }).waitFor();
  const latestUser = snapshot => snapshot.messages.findLast(message => message.role === 'user');
  const streaming = await page.evaluate(() => window.desktop.snapshot());
  const turnTime = latestUser(streaming)?.timestamp;
  assert.ok(Number.isFinite(turnTime));
  assert.equal(streaming.state?.isStreaming, true, 'Open history before the confirmation turn settles');
  assert.equal(typeof finishNextTurn, 'function');
  finishNextTurn();
  finishNextTurn = undefined;
  const settled = await waitForSessionFixtureSnapshot(page, snapshot => snapshot.state?.isStreaming === false
    && latestUser(snapshot)?.timestamp === turnTime && !!latestUser(snapshot)?.entryId,
    'the confirmation turn to finish and publish its saved user entry');
  const entryId = latestUser(settled).entryId;
  await page.locator(`.conversation .message.user[data-message-entry-id=${JSON.stringify(entryId)}]`).waitFor({ state: 'attached' });
  await page.waitForFunction(() => document.querySelector('.conversation')?.getAttribute('aria-busy') === 'false');
  assert.equal(await trigger.getAttribute('aria-expanded'), 'true',
    'Saving the same turn must not close the history a reader opened while it streamed');
  await retiredTask.waitFor();
  await screenshot('test-results/task-history-electron.png');
  await page.reload();
  await page.waitForFunction(() => document.querySelector('.conversation')?.getAttribute('aria-busy') === 'false');
  if (!await board.isVisible()) await page.locator('.right-tool-rail').getByRole('button', { name: '摘要', exact: true }).click();
  await trigger.waitFor();
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(await progress.count(), 0, 'Reload reconstructs history from persisted runtime/message records');
  assert.equal(nextTurnRequests, 1, 'The next turn uses its own scenario rather than replaying the task tool');
  assert.equal(taskUpdateRequests, 1, 'The next turn must not replay the completed task command');
  assert.equal(taskSummaryRequests, 1, 'The next turn must not replay the prior task summary');
  assert.deepEqual(errors, []);
  console.log('Real Electron task progress verified: runtime tasks, round event, sound/impact/sweep, next-turn retirement, history and renderer reload.');
} catch (error) {
  page ??= app && await app.firstWindow().catch(() => undefined);
  if (page) {
    const state = await page.evaluate(() => ({
      navigationBusy: document.querySelector('.conversation')?.getAttribute('aria-busy'),
      working: !!document.querySelector('.working'),
      composerDisabled: document.querySelector('.composer > .composer-input')?.disabled,
      composerValue: document.querySelector('.composer > .composer-input')?.value,
      renderedUsers: [...document.querySelectorAll('.conversation .message.user')].map(element => ({
        index: element.dataset.messageIndex, entryId: element.dataset.messageEntryId,
      })),
      progress: [...document.querySelectorAll('.sb-task-progress')].map(root => ({
        now: root.getAttribute('aria-valuenow'), max: root.getAttribute('aria-valuemax'), phase: root.dataset.phase,
        className: root.className,
      })),
      taskText: document.querySelector('.sb-steps')?.textContent,
      toolStates: [...document.querySelectorAll('[data-tool-state]')].map(element => element.dataset.toolState).slice(-8),
    })).catch(error => ({ diagnosticError: String(error) }));
    const runtime = await page.evaluate(async () => {
      const observe = async request => {
        let timer;
        try {
          return await Promise.race([
            request,
            new Promise(resolve => { timer = setTimeout(() => resolve(undefined), 1000); }),
          ]);
        } finally { clearTimeout(timer); }
      };
      const snapshot = await observe(window.desktop.snapshot());
      if (!snapshot) return { unavailable: true };
      const summary = snapshot.runtimeId ? await observe(window.desktop.summary(snapshot.runtimeId)) : undefined;
      const active = snapshot.runtimes?.find(runtime => runtime.runtimeId === snapshot.runtimeId);
      return { status: snapshot.status, sessionId: snapshot.state?.sessionId,
        isStreaming: snapshot.state?.isStreaming, runtimeStatus: active?.status,
        tasks: summary?.tasks, plan: summary?.plan,
        messages: snapshot.messages?.map(message => ({
          role: message.role, timestamp: message.timestamp, entryId: message.entryId, toolName: message.toolName,
          toolCallId: message.toolCallId, isError: message.isError,
        })),
      };
    }).catch(error => ({ diagnosticError: String(error) }));
    const evidence = { taskUpdateRequests, taskSummaryRequests, nextTurnRequests,
      answerPending: typeof finishTaskAnswer === 'function', errors, state, runtime };
    console.error('Task progress failure diagnostic:', JSON.stringify(evidence));
    await writeFile('test-results/task-progress-electron-failure.json', JSON.stringify(evidence, null, 2)).catch(() => {});
    await screenshot('test-results/task-progress-electron-failure.png').catch(() => {});
  }
  throw error;
} finally {
  if (app) await closeDesktopFixture(app);
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
