import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import { execFileSync } from 'node:child_process';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { createServer } from 'node:http';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { mkdtemp } from './test-profile.mjs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { closeDesktopFixture } from './close-desktop-fixture.mjs';
import { expectCronBlockedMove } from './expect-cron-blocked-move.mjs';
import { waitForNewSessionButton, waitForSessionFixtureTools } from './session-fixture.mjs';
import { settleLayout } from './settle-layout.mjs';
import { fixtureRuntimeChildren } from './fixture-runtime-children.mjs';

const profile = await realpath(await mkdtemp(join(tmpdir(), 'desktop-session-move-')));
const root = join(profile, 'step-runtime');
const origin = join(profile, 'brainstorm');
const projects = ['Project A', 'Project B', 'Unavailable'].map(name => join(profile, name));
for (const directory of [join(root, 'sessions'), origin, ...projects.slice(0, 2)])
  await mkdir(directory, { recursive: true });
await mkdir('test-results', { recursive: true });
await writeFile(join(origin, 'original.txt'), 'Never move this file\n');
const bytes = {};
for (const [id, cwd] of [['move-one', origin], ['move-two', projects[0]], ['move-three', projects[0]], ['old-shell', origin]]) {
  const timestamp = new Date().toISOString();
  bytes[id] = [
    { type: 'session', version: 3, id, cwd, timestamp },
    { type: 'message', id: 'user-1', parentId: null, timestamp,
      message: { role: 'user', content: 'Keep this brainstorm and implement it later.', timestamp: Date.now() } },
    { type: 'session_info', id: 'name-1', parentId: 'user-1', timestamp, name: id },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n';
  await writeFile(join(root, 'sessions', `${id}.jsonl`), bytes[id]);
}
const backgroundStamp = new Date().toISOString();
for (const status of ['running', 'queued']) {
  const id = status === 'running' ? 'move-background' : 'move-background-queued';
  await writeFile(join(root, 'sessions', `${id}.jsonl`), [
    { type: 'session', version: 3, id, cwd: origin, timestamp: backgroundStamp },
    { type: 'message', id: 'bg-call', parentId: null, timestamp: backgroundStamp,
      message: { role: 'assistant', content: [{ type: 'toolCall', id: 'bg-tool', name: 'subagent',
        arguments: { agent: 'explore', task: 'Unsettled background work', run_in_background: true } }],
      provider: 'fixture', model: 'fixture', stopReason: 'toolUse', timestamp: Date.now() } },
    { type: 'message', id: 'bg-result', parentId: 'bg-call', timestamp: backgroundStamp,
      message: { role: 'toolResult', toolName: 'subagent', toolCallId: 'bg-tool', content: [{ type: 'text', text: 'Started' }],
        details: { agentId: 'move-lane', status, results: [] }, timestamp: Date.now() } },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
}
let commandId = 0;
let hold = false;
const responses = new Set();
const requests = [];
const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({
  id: 'move-fixture', object: 'chat.completion.chunk', model: 'fixture', created: 1,
  choices: [{ index: 0, delta, finish_reason }],
})}\n\n`;
const server = createServer(async (request, response) => {
  try {
    if (request.url?.endsWith('/models')) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'fixture' }] }));
      return;
    }
    let body = '';
    for await (const part of request) body += part;
    const payload = JSON.parse(body);
    requests.push(payload);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const lastUser = payload.messages.findLastIndex(message => message.role === 'user');
    if (!payload.messages.slice(lastUser + 1).some(message => message.role === 'tool')) {
      if (hold) {
        responses.add(response);
        response.write(chunk({ role: 'assistant', content: 'Working in the isolated fixture.' }));
        response.on('close', () => responses.delete(response));
        return;
      }
      const tool = payload.tools.find(item => item.function.name === 'run_command');
      assert.ok(tool, 'native runtime must expose run_command');
      // Relative file output proves the actual tool cwd, not just sidebar metadata.
      response.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `cwd-${++commandId}`, type: 'function',
        function: { name: tool.function.name, arguments: JSON.stringify({
          cwd: '.',
          command: 'node -e "require(\'fs\').writeFileSync(\'moved-cwd.txt\', process.cwd())"',
        }) } }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
    } else {
      response.end(chunk({ role: 'assistant', content: 'Destination verified.' }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
    }
  } catch (error) {
    console.error(error);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  theme: 'light', language: 'zh', workspaces: projects, sessionSort: 'updated',
  workspaceSessionProjects: { 'old-shell': projects[0] }, workspaceSessionRedirects: { 'old-shell': origin },
}));
await writeFile(join(root, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "approve-for-me"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
  baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'local-move-only',
  models: [{ id: 'fixture', name: 'Move fixture', contextWindow: 32768, maxTokens: 2048 }],
} } }));
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
let app;
const errors = [];
const launch = async () => {
  app = await launchDesktopAcceptance(electron, { ...(process.env.DESKTOP_VERIFY_EXE ? { executablePath: process.env.DESKTOP_VERIFY_EXE }
    : { args: [resolve('.')] }), env, timeout: 60000 });
  const page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.webContents.setBackgroundThrottling(false);
    window.setSize(1200, 900);
  });
  await page.waitForFunction(() => window.desktop && document.querySelector('.new-chat')?.disabled === false);
  return page;
};
const snapshot = page => page.evaluate(() => window.desktop.snapshot());
const capture = async name => {
  const frame = () => app.evaluate(async ({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    const image = await contents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    if (image.isEmpty()) throw new Error('Empty session move capture');
    return image.toPNG().toString('base64');
  });
  // The first hidden frame can still belong to the previous view.
  await frame();
  await new Promise(resolve => setTimeout(resolve, 1200));
  await writeFile(`test-results/session-move-${name}.png`, Buffer.from(await frame(), 'base64'));
};
const row = (page, id) => page.locator(`.session-row[data-reorder-id="${id}"]`);
const project = (page, directory) => page.locator(`[data-session-workspace="${directory.replaceAll('\\', '\\\\')}"]`);
const waitSnapshot = async (page, predicate) => {
  for (let count = 0; count < 200; count++) {
    const value = await snapshot(page);
    if (predicate(value)) return value;
    await page.waitForTimeout(100);
  }
  throw new Error('Timed out waiting for native state');
};
try {
  let page = await launch();
  const { sessionOwned } = await page.evaluate(() => window.desktop.cronList());
  const deleteJob = (job, runtimeId = job.runtimeId) => {
    if (sessionOwned) assert.match(job.revision, /^[a-f0-9]{64}$/);
    return page.evaluate(({ runtimeId, jobId, revision }) => window.desktop.cronDelete(runtimeId, jobId, revision),
      { runtimeId, jobId: job.id, revision: job.revision });
  };
  await row(page, 'move-one').locator('button').first().click();
  await page.waitForFunction(() => document.querySelector('.session-row.selected')?.dataset.reorderId === 'move-one' &&
    !document.querySelector('.composer-wrap.session-navigation-pending'));
  const before = await waitSnapshot(page, value => value.state?.sessionId === 'move-one');
  assert.equal(before.permissionPreset, 'approve-for-me');
  await page.evaluate(() => {
    window.moveGrant = window.desktop.command('set_permission_preset', { preset: 'full-access' });
  });
  await page.getByRole('dialog', { name: '启用完全访问？', exact: true })
    .getByRole('button', { name: '仅本会话启用', exact: true }).click();
  await page.evaluate(() => window.moveGrant);
  assert.equal((await snapshot(page)).permissionPreset, 'full-access');
  const loadedBytes = await readFile(join(root, 'sessions', 'move-one.jsonl'), 'utf8');
  await row(page, 'move-one').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移至项目…', exact: true }).click();
  const dialog = () => page.getByRole('dialog', { name: '移至项目', exact: true });
  await dialog().waitFor();
  assert.equal(await dialog().getByRole('button', { name: '确认移动', exact: true }).isEnabled(), false);
  assert.equal(await dialog().getByRole('button', { name: '取消', exact: true }).evaluate(element => element === document.activeElement), true);
  await dialog().getByRole('radio').first().check();
  await dialog().getByRole('button', { name: '确认移动', exact: true }).focus();
  await page.keyboard.press('Tab');
  assert.equal(await dialog().getByRole('button', { name: '关闭', exact: true }).evaluate(element => element === document.activeElement), true);
  await page.keyboard.press('Shift+Tab');
  assert.equal(await dialog().getByRole('button', { name: '确认移动', exact: true }).evaluate(element => element === document.activeElement), true);
  await capture('light');
  await page.keyboard.press('Escape');
  await dialog().waitFor({ state: 'detached' });
  assert.deepEqual((await snapshot(page)).preferences.workspaceSessionRedirects, before.preferences.workspaceSessionRedirects);
  assert.equal(await readFile(join(root, 'sessions', 'move-one.jsonl'), 'utf8'), loadedBytes);
  console.log('Session move: cancellation preserves history and association');

  // Updated sorting still allows cross-project dragging, without manual reordering.
  const source = await row(page, 'move-one').boundingBox();
  const target = await project(page, projects[0]).locator('.workspace-heading').boundingBox();
  await page.mouse.move(source.x + 60, source.y + 16);
  await page.mouse.down();
  await page.waitForTimeout(340);
  await page.locator('.session-drag-preview').waitFor();
  await page.mouse.move(target.x + 60, target.y + target.height / 2, { steps: 8 });
  await project(page, projects[0]).locator('.workspace-heading').evaluate(element => {
    assertHighlighted(element);
    function assertHighlighted(element) {
      if (!element.parentElement.classList.contains('session-drop-target')) throw new Error('Destination not highlighted');
    }
  });
  await page.mouse.up();
  await dialog().waitFor();
  assert.equal(await dialog().getByRole('radio').first().isChecked(), true);
  for (const [theme, width] of [['dark', 1200], ['light', 560]]) {
    await page.evaluate(theme => window.desktop.preferences({ theme }), theme);
    await page.reload();
    // Reload deliberately discards unconfirmed movement.
    await waitForNewSessionButton(page, theme);
    const trigger = row(page, 'move-one');
    await trigger.scrollIntoViewIfNeeded();
    // A resize or workspace scroll dismisses the menu. Finish restoring the
    // sidebar's layout and scroll position before opening it after reload.
    await settleLayout(page.locator('.workspace-tree'));
    const move = page.getByRole('menuitem', { name: '移至项目…', exact: true });
    await trigger.click({ button: 'right' });
    await settleLayout(move);
    await move.click();
    await dialog().getByRole('radio').first().check();
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 900), width);
    await page.waitForFunction(narrow => (innerWidth <= 760) === narrow, width <= 760);
    await settleLayout(dialog());
    assert.equal(await dialog().evaluate(element => element.scrollWidth <= element.clientWidth + 1), true);
    await capture(`${theme}-${width}`);
    await page.keyboard.press('Escape');
    await dialog().waitFor({ state: 'detached' });
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1200, 900));
  // Native resize can return before Chromium leaves the compact sidebar layout.
  await page.waitForFunction(() => innerWidth > 760 && document.querySelector('.sidebar')?.inert === false);
  await settleLayout(row(page, 'move-one'));
  await row(page, 'move-one').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移至项目…', exact: true }).click();
  await dialog().getByRole('radio').first().check();
  await waitForSessionFixtureTools(page, before.runtimeId);
  await dialog().getByRole('button', { name: '确认移动', exact: true }).click();
  const moveError = await Promise.race([
    dialog().waitFor({ state: 'detached' }).then(() => undefined),
    dialog().getByRole('alert').waitFor().then(() => dialog().getByRole('alert').textContent()),
  ]);
  assert.equal(moveError, undefined, `Expected the first move to succeed: ${moveError}`);
  const moved = await snapshot(page);
  assert.equal(moved.state.sessionId, 'move-one');
  assert.equal(moved.state.sessionFile, before.state.sessionFile);
  assert.notEqual(moved.runtimeId, before.runtimeId, 'cwd change replaces the transport');
  assert.equal(moved.permissionPreset, 'ask');
  assert.equal(moved.sessions.find(session => session.id === 'move-one').cwd, projects[0]);
  assert.equal(moved.sessions.find(session => session.id === 'move-one').independent, false);
  assert.equal(moved.runtimes.filter(runtime => runtime.sessionId === 'move-one').length, 1);
  const movedBytes = await readFile(join(root, 'sessions', 'move-one.jsonl'), 'utf8');
  const movedHeader = JSON.parse(movedBytes.split('\n')[0]);
  assert.ok([origin, projects[0]].includes(movedHeader.cwd));
  assert.ok(movedBytes.startsWith(bytes['move-one'].replace(JSON.stringify(origin), JSON.stringify(movedHeader.cwd))));
  assert.equal(await readFile(join(origin, 'original.txt'), 'utf8'), 'Never move this file\n');
  await assert.rejects(readFile(join(projects[0], 'original.txt')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(root, 'agent', 'trust.json')), { code: 'ENOENT' });
  assert.equal(requests.length, 0, 'movement never calls a model');
  console.log('Session move: native identity, history, cwd binding and permission reset');

  await page.reload();
  await page.waitForFunction(() => document.querySelector('.new-chat')?.disabled === false);
  await page.evaluate(() => window.desktop.command('prompt', { message: 'Verify destination' }));
  const approval = await waitSnapshot(page, value => value.requests?.length);
  await assert.rejects(page.evaluate(destination => window.desktop.moveSessionToProject('move-one', destination), projects[1]),
    /Stop|operation|pending|task/i);
  await page.evaluate(request => window.desktop.command('extension_ui_response', {
    id: request.id, ...(request.method === 'confirm' ? { confirmed: true } : { value: request.options?.[0] }),
  }), approval.requests[0]);
  await waitSnapshot(page, value => !value.state?.isStreaming && value.messages.some(message =>
    message.role === 'assistant' && JSON.stringify(message.content).includes('Destination verified.')));
  assert.equal(await readFile(join(projects[0], 'moved-cwd.txt'), 'utf8'), projects[0]);
  await assert.rejects(readFile(join(origin, 'moved-cwd.txt')), { code: 'ENOENT' });
  console.log('Session move: actual native command writes relative to destination, pending approval blocks moves');

  hold = true;
  await page.evaluate(() => window.desktop.command('prompt', { message: 'Keep running' }));
  await waitSnapshot(page, value => value.state?.isStreaming);
  await assert.rejects(page.evaluate(destination => window.desktop.moveSessionToProject('move-one', destination), projects[1]),
    /Stop|operation|pending|task/i);
  await page.evaluate(() => window.desktop.command('prompt', { message: 'Queued follow-up' }));
  await waitSnapshot(page, value => value.pendingMessages?.length);
  await page.evaluate(() => window.desktop.command('abort'));
  for (const response of responses) response.end(chunk({}, 'stop') + 'data: [DONE]\n\n');
  hold = false;
  await waitSnapshot(page, value => !value.state?.isStreaming && !value.requests?.length);
  await assert.rejects(page.evaluate(destination => window.desktop.moveSessionToProject('move-one', destination), projects[1]), /pending|queue/i);
  for (const message of (await snapshot(page)).pendingMessages)
    await page.evaluate(message => window.desktop.command('queue_remove', { id: message.id, version: message.version }), message);
  await assert.rejects(page.evaluate(destination => window.desktop.moveSessionToProject('move-one', destination), projects[2]), /unavailable|ENOENT|directory/i);
  assert.equal((await snapshot(page)).preferences.workspaceSessionRedirects['move-one'], projects[0]);
  console.log('Session move: busy and missing-directory rejection leave the original association intact');

  await page.evaluate(() => window.desktop.navigateSession('move-two'));
  const viewing = await snapshot(page);
  const background = await page.evaluate(destination => window.desktop.moveSessionToProject('move-one', destination), projects[1]);
  assert.equal(background.state.sessionId, 'move-two');
  assert.equal(background.runtimeId, viewing.runtimeId);
  assert.equal(background.preferences.workspace, projects[0]);
  assert.equal(background.preferences.workspaceSessionRedirects['move-one'], projects[1]);
  await closeDesktopFixture(app); app = undefined;
  page = await launch();
  const reopened = await page.evaluate(() => window.desktop.navigateSession('move-one'));
  assert.equal(reopened.state.sessionId, 'move-one');
  assert.equal(reopened.preferences.workspace, projects[1]);
  assert.equal(reopened.permissionPreset, 'ask');
  assert.equal(reopened.sessions.find(session => session.id === 'move-two').cwd, projects[0]);
  const restored = await waitSnapshot(page, value => value.state?.sessionId === 'move-one'
    && JSON.stringify(value.messages).includes('Keep this brainstorm'));
  assert.ok(JSON.stringify(restored.messages).includes('Keep this brainstorm'));
  const restarted = await page.evaluate(() => window.desktop.restart());
  assert.equal(restarted.permissionPreset, 'ask', 'explicit runtime restart keeps moved history gated');
  const tomorrow = new Date(Date.now() + 86400000);
  await page.evaluate(input => window.desktop.cronCreate(input), { runtimeId: restarted.runtimeId,
    cron: `0 9 ${tomorrow.getDate()} ${tomorrow.getMonth() + 1} *`, prompt: 'Move guard fixture', recurring: false, durable: false });
  await expectCronBlockedMove(page, 'move-one', projects[0]);
  const cron = await page.evaluate(() => window.desktop.cronList());
  const jobs = cron.tasks.filter(task => task.runtimeId === restarted.runtimeId);
  assert.ok(jobs.length);
  for (const job of jobs) await deleteJob(job);
  console.log('Session move: Full Access does not carry over; runtime restart and Cron host guard passed');
  await closeDesktopFixture(app); app = undefined;
  await mkdir(join(root, 'agent'), { recursive: true });
  await writeFile(join(root, 'agent', 'trust.json'), JSON.stringify({ [projects[0]]: true }));
  await mkdir(join(projects[0], '.stepcode', 'cron'), { recursive: true });
  const savedCronFile = join(projects[0], '.stepcode', 'cron', 'tasks.json');
  const offlineJob = {
    schemaVersion: 1, id: 'move-guard', cron: `0 9 ${tomorrow.getDate()} ${tomorrow.getMonth() + 1} *`,
    prompt: 'Offline guard', recurring: false, durable: true, createdAt: Date.now(), nextFireAt: tomorrow.getTime(),
  };
  const ownedJob = async (job, sessionId) => ({ ...job, schemaVersion: 2, status: 'enabled', origin: 'desktop',
    workspace: projects[0], sessionId, sessionFile: await realpath(join(root, 'sessions', `${sessionId}.jsonl`)),
    runAt: job.nextFireAt, jitter: false });
  const savedCronBytes = JSON.stringify(sessionOwned ? await ownedJob(offlineJob, 'move-two') : offlineJob) + '\n';
  await writeFile(savedCronFile, savedCronBytes);
  page = await launch();
  const cronOwner = await page.evaluate(() => window.desktop.navigateSession('move-two'));
  const ownerCron = await page.evaluate(() => window.desktop.cronList());
  assert.ok(ownerCron.tasks.some(task => task.id === 'move-guard' && task.runtimeId === cronOwner.runtimeId));
  const foreignTarget = await page.evaluate(destination => window.desktop.moveSessionToProject('move-one', destination), projects[0]);
  assert.equal(foreignTarget.runtimeId, cronOwner.runtimeId, 'moving a background conversation leaves the Cron host viewed');
  assert.ok(foreignTarget.runtimes.some(runtime => runtime.runtimeId === cronOwner.runtimeId));
  const targetCron = await page.evaluate(() => window.desktop.cronList());
  assert.equal(targetCron.tasks.find(task => task.id === 'move-guard')?.runtimeId, cronOwner.runtimeId);
  assert.equal(await readFile(savedCronFile, 'utf8'), savedCronBytes);
  const foreignSource = await page.evaluate(destination => window.desktop.moveSessionToProject('move-three', destination), projects[1]);
  assert.equal(foreignSource.sessions.find(session => session.id === 'move-three').cwd, projects[1]);
  await expectCronBlockedMove(page, 'move-two', projects[1]);
  const scoped = await page.evaluate(() => window.desktop.navigateSession('move-one'));
  await page.evaluate(input => window.desktop.cronCreate(input), { runtimeId: scoped.runtimeId,
    cron: `0 10 ${tomorrow.getDate()} ${tomorrow.getMonth() + 1} *`, prompt: 'New moved-session task', recurring: false, durable: true });
  const scopedTasks = await page.evaluate(() => window.desktop.cronList());
  const own = scopedTasks.tasks.find(task => task.prompt === 'New moved-session task');
  assert.ok(own);
  assert.equal(own.association?.sessionId, 'move-one');
  await deleteJob(own, scoped.runtimeId);
  assert.equal(await readFile(savedCronFile, 'utf8'), savedCronBytes);
  const scopedRestart = await page.evaluate(() => window.desktop.restart());
  assert.equal(scopedRestart.state.sessionId, 'move-one');
  assert.equal(scopedRestart.permissionPreset, 'ask');
  const restartedCron = await page.evaluate(() => window.desktop.cronList());
  assert.equal(restartedCron.tasks.find(task => task.id === 'move-guard')?.runtimeId, cronOwner.runtimeId);
  if (sessionOwned) {
    const bound = await ownedJob({ ...offlineJob, id: 'move-association' }, 'move-one');
    await writeFile(savedCronFile, savedCronBytes + JSON.stringify(bound) + '\n');
    await expectCronBlockedMove(page, 'move-one', projects[1], /MOVE_CRON_ASSOCIATED: move-association$/);
  } else {
    const bindingPath = process.platform === 'win32' ? projects[0].replaceAll('\\', '/').toLowerCase() : projects[0];
    const bindingKey = JSON.stringify([bindingPath, offlineJob.id, offlineJob.createdAt]);
    await mkdir(join(profile, 'cron-bindings'), { recursive: true });
    await writeFile(join(profile, 'cron-bindings', `${createHash('sha256').update(bindingKey).digest('hex')}.json`),
      JSON.stringify({ sessionId: 'move-one', source: 'created', at: Date.now() }));
    await expectCronBlockedMove(page, 'move-one', projects[1], /MOVE_CRON_ASSOCIATED: move-guard$/);
  }
  console.log('Session move: unrelated source/destination schedules stay with their original host; associated jobs still block movement');
  await closeDesktopFixture(app); app = undefined;
  await writeFile(savedCronFile, '');
  page = await launch();
  const draft = await snapshot(page);
  const coldMove = await page.evaluate(destination => window.desktop.moveSessionToProject('move-two', destination), projects[1]);
  assert.equal(coldMove.draftId, draft.draftId);
  assert.equal(coldMove.runtimeId, draft.runtimeId);
  assert.equal(coldMove.sessions.find(session => session.id === 'move-two').cwd, projects[1]);
  console.log('Session move: moving a cold conversation preserves the active draft');
  for (const id of ['move-background', 'move-background-queued']) {
    const beforeMove = await snapshot(page);
    assert.equal(beforeMove.runtimes.some(runtime => runtime.sessionId === id), false);
    const historyPath = join(root, 'sessions', `${id}.jsonl`);
    const historical = await readFile(historyPath, 'utf8');
    const requestCount = requests.length;
    const movedHistory = await page.evaluate(({ id, destination }) => window.desktop.moveSessionToProject(id, destination),
      { id, destination: projects[1] });
    assert.equal(movedHistory.sessions.find(session => session.id === id).cwd, projects[1]);
    assert.equal(movedHistory.preferences.workspaceSessionRedirects[id], projects[1]);
    assert.equal(movedHistory.draftId, beforeMove.draftId);
    assert.equal(movedHistory.runtimeId, beforeMove.runtimeId);
    const after = await readFile(historyPath, 'utf8');
    const header = JSON.parse(after.split('\n')[0]);
    assert.ok([origin, projects[1]].includes(header.cwd));
    assert.ok(after.startsWith(historical.replace(JSON.stringify(origin), JSON.stringify(header.cwd))),
      'saved background history is never rewritten to invent a terminal state');
    assert.equal(requests.length, requestCount, 'moving cold background history never resumes a model task');
  }
  console.log('Session move: cold running and queued records do not own processes; verified idle runtimes permit movement');
  const backgroundOwner = await page.evaluate(() => window.desktop.navigateSession('move-background'));
  assert.equal(backgroundOwner.state.isStreaming, false);
  assert.deepEqual(backgroundOwner.runtimes.find(runtime => runtime.runtimeId === backgroundOwner.runtimeId).background,
    { status: 'known', lanes: [] });
  const movedOwner = await page.evaluate(destination => window.desktop.moveSessionToProject('move-background', destination), projects[0]);
  assert.equal(movedOwner.state.sessionId, 'move-background');
  assert.equal(movedOwner.sessions.find(session => session.id === 'move-background').cwd, projects[0]);
  console.log('Session move: authoritative empty background registry permits movement of unresolved historical records');
  const git = (...args) => execFileSync('git', ['-C', projects[0], ...args], { windowsHide: true });
  git('init', '--quiet', '--template=', '--initial-branch=main');
  git('config', '--local', 'user.name', 'Session fixture');
  git('config', '--local', 'user.email', 'session@example.invalid');
  git('remote', 'add', 'origin', 'https://github.com/fixture/history.git');
  await closeDesktopFixture(app); app = undefined;
  page = await launch();
  await row(page, 'old-shell').locator('button').first().click();
  const old = await waitSnapshot(page, value => value.state?.sessionId === 'old-shell');
  assert.equal(old.sessions.find(s => s.id === 'old-shell').cwd, origin);
  const scope = { workspace: projects[0], sessionId: 'old-shell' };
  const status = await page.evaluate(scope => window.desktop.githubStatus(scope), scope);
  assert.equal(status.remotes[0].repository, 'fixture/history');
  await page.evaluate(() => window.desktop.githubSetEnabled(true));
  await page.reload();
  await page.waitForFunction(() => document.querySelector('.session-row.selected')?.dataset.reorderId === 'old-shell');
  const gitPanel = page.locator('nav.right-tool-rail [aria-controls="git-panel"]');
  await gitPanel.click();
  const identity = page.locator('.git-identity');
  await identity.locator('button.git-workbench-location').click();
  await identity.getByText('GitHub API', { exact: true }).waitFor();
  assert.equal(await identity.getByRole('alert').count(), 0);
  await gitPanel.click();
  console.log('Historical shell: Git Workbench resolved GitHub identity through native IPC');
  const rail = page.locator('nav.right-tool-rail [aria-controls="collaboration-workspace"]');
  for (const trigger of [rail, row(page, 'old-shell'), project(page, projects[0]).locator('.workspace-heading')]) {
    if (trigger === rail) await rail.click();
    else {
      await trigger.click({ button: 'right' });
      await page.getByRole('menuitem', { name: '代码协作', exact: true }).click();
    }
    const remote = page.locator('.hosting-bar select').nth(1);
    await remote.waitFor({ state: 'attached' });
    assert.match(await remote.evaluate(el => el.selectedOptions[0].textContent), /fixture\/history/);
    assert.equal(await page.locator('#collaboration-workspace').evaluate(el =>
      getComputedStyle(el).backgroundColor === getComputedStyle(el.querySelector('.github-workspace')).backgroundColor
      && getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)'), true);
    if (trigger === rail) {
      await page.evaluate(() => {
        document.documentElement.dataset.themeBackground = 'image-v1';
        document.documentElement.dataset.customBackgroundSurfaces = 'true';
        document.body.style.background = 'magenta';
      });
      const opaque = () => page.locator('#collaboration-workspace').evaluate(el =>
        !['transparent', 'rgba(0, 0, 0, 0)'].includes(getComputedStyle(el).backgroundColor));
      assert.ok(await opaque());
      await capture('historical-collaboration');
      git('remote', 'remove', 'origin');
      await page.getByRole('button', { name: '重新读取远端' }).click();
      await page.locator('.hosting-empty').getByText(/未找到 GitHub/).waitFor();
      assert.ok(await opaque());
      await capture('empty-collaboration');
      git('remote', 'add', 'origin', 'https://github.com/fixture/history.git');
    }
    await rail.click();
    await page.locator('#collaboration-workspace').waitFor({ state: 'detached' });
  }
  await row(page, 'old-shell').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移至项目…', exact: true }).click();
  await dialog().getByRole('radio', { name: /当前项目主目录/ }).check();
  await dialog().getByRole('button', { name: '确认移动', exact: true }).click();
  await dialog().waitFor({ state: 'detached' });
  await closeDesktopFixture(app); app = undefined;
  page = await launch();
  const fixed = await page.evaluate(() => window.desktop.navigateSession('old-shell'));
  assert.equal(fixed.preferences.workspaceSessionRedirects['old-shell'], projects[0]);
  assert.equal(fixed.permissionPreset, 'ask');
  await writeFile(join(projects[0], 'moved-cwd.txt'), 'not yet verified');
  await page.evaluate(() => window.desktop.command('prompt', { message: 'Check repaired history' }));
  const pending = await waitSnapshot(page, value => value.requests?.length);
  await page.evaluate(request => window.desktop.command('extension_ui_response', {
    id: request.id, ...(request.method === 'confirm' ? { confirmed: true } : { value: request.options?.[0] }),
  }), pending.requests[0]);
  await waitSnapshot(page, value => !value.state?.isStreaming && JSON.stringify(value.messages).includes('Destination verified.'));
  assert.equal(await readFile(join(projects[0], 'moved-cwd.txt'), 'utf8'), projects[0]);
  await assert.rejects(readFile(join(origin, 'moved-cwd.txt')), { code: 'ENOENT' });
  console.log('Historical shell: three real collaboration entries, primary rebind and cold native command passed');
  const authorize = async index => {
    const start = await snapshot(page);
    await page.evaluate(id => {
      window.moveGrant = window.desktop.command('set_permission_preset', { preset: 'full-access' }, id);
    }, start.runtimeId);
    const risk = (await waitSnapshot(page, value => value.requests.some(request => request.desktopLocalOnly)))
      .requests.find(request => request.desktopLocalOnly);
    assert.equal(risk.options.length, 3);
    await page.evaluate(({ id, value, runtimeId }) => window.desktop.command('extension_ui_response', { id, value }, runtimeId),
      { id: risk.id, value: risk.options[index], runtimeId: start.runtimeId });
    await page.evaluate(() => window.moveGrant);
    return snapshot(page);
  };
  assert.equal((await authorize(2)).permissionPreset, 'ask');
  assert.equal((await authorize(0)).permissionPreset, 'full-access');
  assert.equal((await page.evaluate(() => window.desktop.restart())).permissionPreset, 'ask');
  assert.equal((await authorize(1)).permissionPreset, 'full-access');
  await closeDesktopFixture(app); app = undefined;
  page = await launch();
  const remembered = await page.evaluate(() => window.desktop.navigateSession('old-shell'));
  assert.equal(remembered.permissionPreset, 'full-access');
  assert.equal(remembered.preferences.workspaceSessionRedirects['old-shell'], projects[0]);
  if (process.platform === 'win32' && remembered.runtimeExecution.active === 'resident') {
    const pid = await app.evaluate(() => process.pid);
    assert.equal(fixtureRuntimeChildren(pid, { resident: true }).length, 1);
    assert.deepEqual(fixtureRuntimeChildren(pid), []);
  }
  assert.deepEqual(errors, []);
  await writeFile('test-results/session-move.json', JSON.stringify({ profile, passed: true, modelRequests: requests.length }, null, 2));
  console.log('Session move: background movement preserves the viewed chat; relaunch preserves the new cwd and history');
} finally {
  for (const response of responses) response.destroy();
  if (app) await closeDesktopFixture(app);
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
