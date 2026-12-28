import { _electron as electron } from 'playwright';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { captureAccount as captureHiddenWindow } from './account-capture.mjs';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { mkdtemp } from './test-profile.mjs';
import { submitColdSessionFixture, waitForSessionFixtureSnapshot } from './session-fixture.mjs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import assert from 'node:assert/strict';
import { assertPersistentTurnStatus } from './turn-status-assertions.mjs';
import { closeDesktopFixture, closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { settleLayout } from './settle-layout.mjs';
import { assertFocusVisible } from './assert-focus-visible.mjs';
import { planContext, planPath as planFilePath } from './plan-context.mjs';
import { usesPublicReviewProtocol } from './acceptance-runtime-pin.mjs';

const text = value => typeof value === 'string' ? value : value?.filter(c => c.type === 'text').map(c => c.text).join('\n') ?? '';
const requests = [];
const anchorChecks = [];
const dragChecks = [];
let rereadExistingPlan = false;
const initialProposal = process.env.DESKTOP_VERIFY_PLAN_FILE
  ? await readFile(process.env.DESKTOP_VERIFY_PLAN_FILE, 'utf8')
  : '# Proposal\n\nCreate approved.txt after approval.\n\nValidation: inspect the file.\nEND OF PROPOSAL';
let stage = 0;
let planPath;
let refining = false;
let checkedRestriction = false;
let previousPlan;
let finishExecution;
let holdExecution = true;
const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'plan-fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
const server = createServer(async (req, res) => {
  let body = ''; for await (const part of req) body += part;
  const payload = JSON.parse(body); requests.push(payload);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const context = payload.messages.map(m => text(m.content)).join('\n');
  const mode = planContext(payload.messages);
  const tool = (name, args) => res.end(chunk({ tool_calls: [{ index: 0, id: `plan-${requests.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls') + 'data: [DONE]\n\n');
  if (stage === 0) {
    assert.match(mode, /# Plan Mode/);
    assert.ok(!payload.tools.some(tool => tool.function.name === 'enter_plan_mode'), 'Only the user can enter Plan');
    const path = planFilePath(mode);
    assert.ok(path);
    if (path === planPath && previousPlan && rereadExistingPlan) {
      stage = 'reread';
      tool('read_file', { path });
      return;
    }
    planPath = path;
    if (!checkedRestriction) {
      checkedRestriction = true;
      tool('write_file', { path: 'must-not-write.txt', content: 'Unapproved implementation' });
      return;
    }
    stage = 1; tool('write_file', { path: planPath, content: initialProposal });
  } else if (stage === 'reread') {
    assert.match(mode, /# Plan Mode/);
    assert.ok(text(payload.messages.findLast(m => m.role === 'tool')?.content).includes(previousPlan));
    previousPlan = undefined;
    stage = 1; tool('write_file', { path: planPath, content: initialProposal });
  } else if (stage === 1) {
    assert.match(mode, /# Plan Mode/); stage = 2; tool('exit_plan_mode', {});
  } else if (stage === 2) {
    if (refining) {
      assert.match(mode, /# Plan Mode/);
      assert.match(context, /Add validation/);
      refining = false; stage = 1;
      tool('write_file', { path: planPath, content: '# Revised proposal\n\nAdd validation before creating approved.txt.\nEND OF PROPOSAL' });
      return;
    }
    assert.match(mode, /# Collaboration Mode: Default/); stage = 3; tool('write_file', { path: 'approved.txt', content: 'Approved execution' });
  } else {
    const finish = () => res.end(chunk({ role: 'assistant', content: 'Completed approved plan.' }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
    if (holdExecution) { holdExecution = false; finishExecution = () => { if (!res.writableEnded && !res.destroyed) finish(); }; }
    else finish();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const profile = await mkdtemp(join(tmpdir(), 'desktop-plan-review-'));
const root = join(profile, 'step-runtime'), workspace = join(profile, 'workspace');
await mkdir(root); await mkdir(workspace); await mkdir('test-results', { recursive: true });
await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'zh', theme: 'dark', workspaces: [workspace] }));
await writeFile(join(root, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "approve-for-me"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'isolated-test', models: [{ id: 'fixture', name: 'Plan fixture', contextWindow: 32768, maxTokens: 2048 }] } } }));
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' }; delete env.ELECTRON_RUN_AS_NODE;
const launchOptions = { ...(process.env.DESKTOP_VERIFY_EXE ? { executablePath: process.env.DESKTOP_VERIFY_EXE } : {}),
  args: [...(process.env.DESKTOP_VERIFY_EXE ? [] : [resolve('.')]), '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion'], env, timeout: 60000 };
let app = await launchDesktopAcceptance(electron, launchOptions);
const errors = [];
const waitForIdle = (page, label, match = () => true) => waitForSessionFixtureSnapshot(page, snapshot =>
  snapshot.state?.isStreaming === false && !snapshot.requests?.length
  && snapshot.runtimes.some(runtime => runtime.runtimeId === snapshot.runtimeId && !['running', 'waiting'].includes(runtime.status))
  && match(snapshot), label);
try {
  const page = await app.firstWindow(); page.setDefaultTimeout(30000); page.on('pageerror', e => errors.push(e.message));
  const setTheme = async theme => {
    await page.evaluate(theme => window.desktop.preferences({ theme }), theme);
    // Direct preference IPC does not refresh React's snapshot.
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.send('runtime-event', { type: 'desktop_sessions_changed' }));
    await page.waitForFunction(theme => document.documentElement.dataset.palette === theme, theme);
  };
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') {
      w.setOpacity(0); w.setIgnoreMouseEvents(true); w.showInactive();
    }
    w.setSize(1360, 900);
  });
  await page.waitForFunction(() => !document.querySelector('.composer-wrap[aria-busy="true"]') && !document.querySelector('.composer > .composer-input')?.disabled, undefined, { timeout: 60000 });
  await page.getByText('Step Code 已连接', { exact: true }).waitFor({ timeout: 60000 });
  rereadExistingPlan = await usesPublicReviewProtocol(page);
  if (process.env.DESKTOP_VERIFY_FULL_ACCESS) {
    await page.evaluate(() => window.desktop.command('set_permission_preset', { preset: 'full-access' }));
  }
  await page.getByRole('button', { name: '访问权限', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: '计划模式', exact: true }).click();
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('Plan a small file change.');
  const sendPlan = () => page.getByRole('textbox', { name: '消息', exact: true }).press('Enter');
  if (process.env.DESKTOP_VERIFY_FULL_ACCESS) await sendPlan();
  else await submitColdSessionFixture(page, sendPlan);
  if (process.env.DESKTOP_VERIFY_FULL_ACCESS) {
    const risk = page.getByRole('dialog', { name: '启用完全访问？', exact: true });
    await risk.waitFor({ timeout: 60000 });
    await risk.getByRole('button', { name: '仅本会话启用', exact: true }).click();
    await waitForSessionFixtureSnapshot(page, snapshot => snapshot.permissionPreset === 'full-access', 'the scoped access grant');
  }
  const dialog = page.getByRole('dialog', { name: '审阅计划', exact: true });
  await dialog.waitFor({ timeout: 60000 });
  assert.equal(requests.length, 3, 'Only blocked write, proposal write and submission occur before approval');
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).launch.plan, true);
  const output = join(dirname(dirname(dirname(planPath))), 'approved.txt');
  await assert.rejects(readFile(output), { code: 'ENOENT' });
  await assert.rejects(readFile(join(dirname(output), 'must-not-write.txt')), { code: 'ENOENT' });
  const reviewSnapshot = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(reviewSnapshot.requests[0].timeout, process.argv.includes('--legacy-repro') ? 120000 : 240000, 'Packaged runtime must include the expected Plan review timeout');
  assert.ok(reviewSnapshot.requests[0].title.endsWith(initialProposal), 'The complete proposal reaches the renderer');
  await dialog.locator('.markdown').waitFor();
  assert.ok((await dialog.locator('.markdown').textContent()).trim().length > 0);
  await app.evaluate(({ ipcMain, BrowserWindow }, saved) => {
    const original = ipcMain._invokeHandlers.get('desktop');
    let stale = true;
    ipcMain.removeHandler('desktop');
    ipcMain.handle('desktop', (event, method, ...args) => {
      if (method === 'snapshot' && stale) {
        stale = false;
        return { ...saved, runtimeRevision: saved.runtimeRevision - 1, requests: [] };
      }
      return original(event, method, ...args);
    });
    BrowserWindow.getAllWindows()[0].webContents.send('runtime-event', { type: 'desktop_sessions_changed' });
  }, reviewSnapshot);
  await page.waitForTimeout(200);
  assert.equal(await dialog.isVisible(), true, 'A pre-request snapshot cannot erase the live review drawer');
  assert.equal(await dialog.getAttribute('aria-modal'), 'false');
  await dialog.locator('h1').waitFor();
  assert.equal(await page.locator('.modal-backdrop').count(), 0);
  await settleLayout(dialog);
  const proposalText = await dialog.locator('.markdown').textContent();
  const compactHeight = (await dialog.boundingBox()).height;
  assert.equal(await page.locator('.composer-underlay').evaluate(el => getComputedStyle(el).visibility), 'hidden', 'Drawer covers the entire composer including runtime metrics');
  const grip = dialog.getByRole('button', { name: '调整计划批阅高度', exact: true });
  const gripBounds = await grip.boundingBox();
  await page.mouse.move(gripBounds.x + gripBounds.width / 2, gripBounds.y + gripBounds.height / 2);
  await page.mouse.down();
  await page.waitForFunction(() => document.querySelector('.plan-review-drawer')?.getAttribute('data-dragging') === 'true');
  for (const distance of [10, 20, 35]) {
    await page.mouse.move(gripBounds.x + gripBounds.width / 2, gripBounds.y + gripBounds.height / 2 - distance);
    // Native input dispatch may finish before React commits the pointer update.
    await page.waitForFunction(({ compactHeight, distance }) => {
      const drawer = document.querySelector('.plan-review-drawer');
      return drawer?.getAttribute('data-dragging') === 'true'
        && Math.abs(drawer.getBoundingClientRect().height - compactHeight - distance) < 1;
    }, { compactHeight, distance });
    const height = (await dialog.boundingBox()).height;
    dragChecks.push({ compactHeight, distance, height });
    assert.ok(Math.abs(height - compactHeight - distance) < 1, `Dragging follows the ${distance}px pointer displacement`);
  }
  const dragSize = (await dialog.boundingBox()).height;
  assert.ok(dragSize > compactHeight + 15 && dragSize < compactHeight + 55, 'Dragging changes height continuously rather than switching instantly');
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('.plan-review-drawer')?.getAttribute('data-dragging') === 'false');
  await settleLayout(dialog);
  const dragDown = async (surface, distance) => {
    await settleLayout(surface);
    const handle = await surface.locator('.approval-drawer-grip').boundingBox();
    const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.waitForFunction(() => document.querySelector('.plan-review-drawer')?.dataset.dragging === 'true');
    await page.mouse.move(x, y + distance, { steps: 8 });
    await page.mouse.up();
  };
  const assertStillPending = async (before, calls) => {
    const after = await page.evaluate(() => window.desktop.snapshot());
    assert.equal(after.requests[0]?.id, before.requests[0].id, 'Dragging retains the exact pending review');
    assert.equal(after.launch.plan, true, 'Dragging does not exit Plan mode');
    assert.equal(after.state.isStreaming, true, 'Dragging does not cancel the pending turn');
    assert.equal(requests.length, calls, 'Dragging never answers the review or resumes the model');
  };
  await dragDown(dialog, 60);
  await settleLayout(dialog);
  assert.equal(await dialog.isVisible(), true, 'A short downward drag does not dismiss the review');
  assert.equal(await dialog.getAttribute('data-size'), 'compact');
  const beforeDrag = await page.evaluate(() => window.desktop.snapshot());
  const callsBeforeDrag = requests.length;
  await dragDown(dialog, 110);
  await dialog.waitFor({ state: 'hidden' });
  await assertStillPending(beforeDrag, callsBeforeDrag);
  await assert.rejects(readFile(output), { code: 'ENOENT' });
  const reviewTrigger = page.getByRole('button', { name: '批阅计划', exact: true });
  assert.equal(await page.evaluate(() => document.activeElement?.matches('.plan-review-trigger')), true, 'Dismissal returns focus to a review entry');
  await reviewTrigger.click();
  await dialog.waitFor();
  assert.equal(await dialog.locator('.markdown').textContent(), proposalText, 'Reopening retains the complete proposal');
  await dialog.getByRole('button', { name: '调整计划批阅高度', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.plan-review-drawer')?.getAttribute('data-size') === 'expanded');
  await settleLayout(dialog);
  const expandedHeight = (await dialog.boundingBox()).height;
  assert.ok(expandedHeight > compactHeight * 1.5);
  await dragDown(dialog, expandedHeight - compactHeight + 20);
  await dialog.waitFor({ state: 'hidden' });
  await assertStillPending(beforeDrag, callsBeforeDrag);
  await reviewTrigger.click();
  await dialog.waitFor();
  await dialog.getByRole('button', { name: '稍后批阅', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  const triggerAnimation = await page.getByRole('button', { name: '批阅计划', exact: true }).evaluate(el => getComputedStyle(el).animationName);
  assert.match(triggerAnimation, /permission-review-flow/);
  assert.equal(requests.length, 3, 'Review later does not answer or resume the runtime');
  await page.getByRole('button', { name: '批阅计划', exact: true }).click();
  await dialog.waitFor();
  await settleLayout(dialog);
  await captureHiddenWindow(app, page, 'test-results/plan-review-dark.png');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(640, 620));
  await page.waitForFunction(() => innerWidth === 640 && innerHeight === 620);
  await settleLayout(dialog);
  const bounds = await dialog.boundingBox();
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width && bounds.y + bounds.height <= viewport.height);
  await captureHiddenWindow(app, page, 'test-results/plan-review-narrow.png');
  await setTheme('light');
  await settleLayout(dialog);
  await captureHiddenWindow(app, page, 'test-results/plan-review-light.png');
  await dialog.locator('.approval-drawer-grip').press('Home');
  await dragDown(dialog, 110);
  await dialog.waitFor({ state: 'hidden' });
  await assertStillPending(beforeDrag, callsBeforeDrag);
  await reviewTrigger.click();
  await dialog.waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1360, 900));
  await dialog.getByRole('button', { name: '提出修改', exact: true }).click();
  const initialEdits = page.getByRole('dialog', { name: '修改计划', exact: true });
  await initialEdits.waitFor();
  await initialEdits.getByRole('button', { name: '返回批阅', exact: true }).click();
  await dialog.waitFor();
  await dialog.getByRole('button', { name: '批准并执行', exact: true }).click();
  const runningPlan = page.getByRole('button', { name: '执行计划中', exact: true });
  await runningPlan.waitFor();
  {
    const approved = await page.evaluate(async () => (await window.desktop.snapshot()).messages
      .findLast(message => message.toolName === 'exit_plan_mode' && message.details?.outcome === 'approved'));
    assert.equal(approved.details.planContents, initialProposal);
    assert.equal(approved.details.planHash, createHash('sha256').update(initialProposal, 'utf8').digest('hex'));
    assert.equal(approved.details.planModeExited, true);
    assert.equal(approved.details.approvalSource, 'user', 'The user owns the decision; Desktop is its transport');
  }
  const approvalNote = page.locator('.plan-approval-note');
  assert.equal(await approvalNote.count(), 1, 'A confirmed approval produces exactly one inline note');
  await approvalNote.locator('button').click();
  await approvalNote.locator('.plan-approved-snapshot h1').waitFor();
  previousPlan = '# Changed after approval';
  await writeFile(planPath, previousPlan);
  assert.doesNotMatch(await approvalNote.textContent(), /Changed after approval/, 'Disclosure uses the approved snapshot, not the mutable file');
  await captureHiddenWindow(app, page, 'test-results/plan-execution-running-light.png');
  await approvalNote.locator('button').click();
  await page.waitForTimeout(220);
  await setTheme('dark');
  await settleLayout(runningPlan);
  await captureHiddenWindow(app, page, 'test-results/plan-execution-running-dark.png');
  const anchorPosition = async locator => {
    const measured = await locator.evaluate(el => {
      const button = el.getBoundingClientRect(), row = el.closest('.working');
      const bounds = row.getBoundingClientRect();
      const sibling = row.querySelector(':scope > .working-indicator');
      const indicator = sibling?.getBoundingClientRect();
      // The running timer may legitimately change width between samples. The
      // disclosure must retain its exact gap after that indicator and its row;
      // a settled footer has no timer and remains relative to the row itself.
      return { anchor: { x: button.left - (indicator?.right ?? bounds.left), y: button.top - bounds.top },
        adjacent: !sibling || sibling.nextElementSibling === el.closest('.plan-execution'),
        sameLine: !indicator || Math.min(button.bottom, indicator.bottom) > Math.max(button.top, indicator.top) };
    });
    assert.ok(measured.adjacent, 'The running fixture measures the Plan immediately after its working indicator');
    assert.ok(measured.sameLine, 'The running Plan trigger shares the working indicator line');
    return measured.anchor;
  };
  const settleDisclosure = locator => locator.evaluate(async element => {
    // Hidden native fixtures can finish wall-clock sleeps before rendering the
    // disclosure. Observe actual finite animations and the resulting layout.
    const root = element.closest('.plan-execution');
    await Promise.allSettled(root.getAnimations({ subtree: true })
      .filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map(animation => animation.finished));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const assertAnchor = async (locator, before, label) => {
    const after = await anchorPosition(locator);
    const layout = await locator.evaluate(el => {
      const row = el.closest('.working'), indicator = row.querySelector(':scope > .working-indicator');
      const rect = element => { const r = element?.getBoundingClientRect(); return r && { left: r.left, top: r.top, width: r.width }; };
      return { button: rect(el), row: rect(row), indicator: rect(indicator), elapsed: indicator?.querySelector('.working-elapsed')?.textContent };
    });
    anchorChecks.push({ label, before, after, layout });
    assert.deepEqual(after, before, label);
  };
  await settleDisclosure(runningPlan);
  const runningAnchor = await anchorPosition(runningPlan);
  await runningPlan.click();
  await page.getByRole('region', { name: '已批准的计划快照', exact: true }).last().waitFor();
  await settleDisclosure(runningPlan);
  await assertAnchor(runningPlan, runningAnchor, 'Running disclosure does not move the status trigger onto a new line');
  await captureHiddenWindow(app, page, 'test-results/plan-execution-running-anchored.png');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(640, 620));
  await page.waitForTimeout(220);
  const executionBounds = await page.locator('.working:not(.working-idle) .plan-approved-snapshot').boundingBox();
  const executionViewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.ok(executionBounds.x >= 0 && executionBounds.x + executionBounds.width <= executionViewport.width + 1);
  await captureHiddenWindow(app, page, 'test-results/plan-execution-running-narrow.png');
  await runningPlan.click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1360, 900));
  await page.waitForFunction(() => document.querySelector('.plan-approval-note'));
  while (!finishExecution) await new Promise(resolve => setTimeout(resolve, 10));
  finishExecution();
  await waitForIdle(page, 'approved execution to settle');
  assert.equal(await readFile(output, 'utf8'), 'Approved execution');
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).launch.plan, false);
  assert.equal(await runningPlan.count(), 0);
  const executedPlan = page.getByRole('button', { name: '计划已执行', exact: true });
  await executedPlan.waitFor({ state: 'attached' });
  await page.mouse.move(0, 0);
  await page.locator('.composer .composer-input').focus();
  await page.waitForTimeout(200);
  await assertPersistentTurnStatus(executedPlan);
  assert.equal(await executedPlan.evaluate(el =>
    getComputedStyle(el.closest('.assistant-footer-row').querySelector('.assistant-actions')).opacity), '0',
  'Persistent Plan status does not reveal ordinary response actions');
  await page.locator('.message.assistant').last().hover();
  await page.waitForTimeout(200);
  assert.equal(await executedPlan.evaluate(el => getComputedStyle(el).opacity), '1');
  await captureHiddenWindow(app, page, 'test-results/plan-execution-completed-dark.png');
  await settleDisclosure(executedPlan);
  const settledAnchor = await anchorPosition(executedPlan);
  await executedPlan.click();
  await settleDisclosure(executedPlan);
  await assertAnchor(executedPlan, settledAnchor, 'Settled disclosure stays beside the response actions');
  await captureHiddenWindow(app, page, 'test-results/plan-execution-completed-anchored.png');
  await executedPlan.click();
  await settleDisclosure(executedPlan);
  await assertAnchor(executedPlan, settledAnchor, 'Closing restores the same settled anchor');
  // The next submission stays in Plan when the user cancels its review.
  stage = 0;
  await page.getByRole('button', { name: '访问权限', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: '计划模式', exact: true }).click();
  await waitForSessionFixtureSnapshot(page, snapshot => snapshot.launch.plan === true || snapshot.launch.planArmed === true,
    'Plan to be enabled for the next submission');
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('Plan again, but wait for my decision.');
  await page.getByRole('textbox', { name: '消息', exact: true }).press('Enter');
  await dialog.waitFor({ timeout: 60000 });
  assert.equal(await page.locator('.working:not(.working-idle) .plan-execution-status').count(), 0, 'Another planning turn does not inherit execution');
  refining = true;
  await dialog.getByRole('button', { name: '提出修改', exact: true }).click();
  const feedback = page.getByRole('dialog', { name: '修改计划', exact: true });
  await feedback.waitFor();
  const feedbackField = feedback.getByRole('textbox', { name: '修改意见', exact: true });
  await feedbackField.fill('Add validation');
  await assertFocusVisible(page, feedbackField, 'Plan refinement');
  const editingSnapshot = await page.evaluate(() => window.desktop.snapshot());
  const callsBeforeBack = requests.length;
  assert.equal(editingSnapshot.requests[0].method, 'select', 'Editing is local until notes are submitted');
  await feedback.getByRole('button', { name: '返回批阅', exact: true }).click();
  await dialog.waitFor();
  const returnedSnapshot = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(returnedSnapshot.requests[0].id, editingSnapshot.requests[0].id, 'Back retains the same pending approval');
  assert.equal(returnedSnapshot.state.isStreaming, true, 'Back does not terminate the turn');
  assert.equal(requests.length, callsBeforeBack, 'Back does not resume the model');
  await dialog.getByRole('button', { name: '提出修改', exact: true }).click();
  await feedback.waitFor();
  assert.equal(await feedback.locator('textarea').evaluate(element => element.value), 'Add validation', 'Back retains the unsubmitted draft');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await feedback.locator('.approval-drawer-grip').press('Home');
  await settleLayout(feedback);
  await dragDown(feedback, 110);
  await feedback.waitFor({ state: 'hidden' });
  await assertStillPending(editingSnapshot, callsBeforeBack);
  await page.getByRole('button', { name: '批阅计划', exact: true }).click();
  await feedback.waitFor();
  assert.equal(await feedback.locator('textarea').inputValue(), 'Add validation', 'Drag dismissal retains the unsubmitted refinement draft');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await feedback.getByRole('button', { name: '稍后批阅', exact: true }).click();
  await feedback.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '批阅计划', exact: true }).click();
  await feedback.waitFor();
  assert.equal(await feedback.locator('textarea').evaluate(element => element.value), 'Add validation');
  await feedback.getByRole('button', { name: '提交修改意见', exact: true }).click();
  await dialog.waitFor();
  await dialog.getByText('Revised proposal', { exact: false }).waitFor();
  const beforeCancel = requests.length;
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await waitForIdle(page, 'the cancelled review to settle');
  assert.equal(requests.length, beforeCancel, 'Cancellation terminates without another provider call');
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).launch.plan, true);
  const expired = await page.evaluate(() => window.desktop.command('extension_ui_response', { id: 'expired-review', value: 'Approve plan' }).then(() => false, () => true));
  assert.equal(expired, true, 'Unknown or duplicate review responses cannot grant approval');
  await page.reload();
  await waitForSessionFixtureSnapshot(page, snapshot => snapshot.launch.plan === true, 'Plan to survive the renderer reload');
  assert.equal(await dialog.count(), 0, 'Renderer reload does not recreate cancelled review');
  await page.getByRole('button', { name: '重新批阅计划', exact: true }).waitFor();
  stage = 3;
  const followUp = 'An ordinary follow-up, not approval.';
  await page.getByRole('textbox', { name: '消息', exact: true }).fill(followUp);
  await page.getByRole('textbox', { name: '消息', exact: true }).press('Enter');
  await waitForIdle(page, 'the ordinary follow-up to be recorded and settle',
    snapshot => snapshot.messages.some(message => message.role === 'user' && text(message.content) === followUp));
  await page.getByRole('button', { name: '重新批阅计划', exact: true }).waitFor();
  stage = 0;
  await page.getByRole('button', { name: '重新批阅计划', exact: true }).click();
  await dialog.waitFor({ timeout: 60000 });
  previousPlan = 'Externally changed proposal';
  await writeFile(planPath, previousPlan);
  const staleCalls = requests.length;
  await dialog.getByRole('button', { name: '批准并执行', exact: true }).click();
  await waitForIdle(page, 'the rejected stale approval to settle');
  assert.equal(requests.length, staleCalls, 'Changed proposal approval does not resume execution');
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).launch.plan, true);
  assert.deepEqual(errors, []);
  const sessionId = (await page.evaluate(() => window.desktop.snapshot())).state.sessionId;
  await closeDesktopFixtureAndWait(app);
  app = await launchDesktopAcceptance(electron, launchOptions);
  const restored = await app.firstWindow();
  restored.setDefaultTimeout(30000);
  const waitForRestoredComposer = () => restored.waitForFunction(() =>
    !document.querySelector('.composer-wrap[aria-busy="true"]')
    && document.querySelector('.composer > .composer-input')?.getAttribute('contenteditable') === 'true',
  undefined, { timeout: 60000 });
  await waitForRestoredComposer();
  // Use the sidebar navigation path, which waits for main-process startup.
  const reopened = await restored.evaluate(id => window.desktop.navigateSession(id), sessionId);
  assert.equal(reopened?.state?.sessionId, sessionId, 'Navigation restores the saved Plan session after startup');
  await restored.reload();
  await waitForRestoredComposer();
  await waitForSessionFixtureSnapshot(restored, snapshot => snapshot.state?.sessionId === sessionId && snapshot.launch.plan === true,
    'the original Plan session to be restored', 60000);
  assert.equal((await restored.evaluate(() => window.desktop.snapshot())).requests.length, 0, 'Restart does not restore a grant or pending approval');
  await restored.getByRole('button', { name: '重新批阅计划', exact: true }).waitFor();
  stage = 0;
  await app.evaluate(() => {
    globalThis.planOriginalTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (callback, delay, ...args) => globalThis.planOriginalTimeout(callback, delay === 240000 ? 1000 : delay, ...args);
  });
  await restored.getByRole('button', { name: '重新批阅计划', exact: true }).click();
  const restoredDialog = restored.getByRole('dialog', { name: '审阅计划', exact: true });
  await restoredDialog.waitFor({ timeout: 60000 });
  const expiryCalls = requests.length;
  await waitForIdle(restored, 'the expired review to settle');
  await app.evaluate(() => { globalThis.setTimeout = globalThis.planOriginalTimeout; });
  await restoredDialog.waitFor({ state: 'hidden' });
  await restored.getByRole('button', { name: '重新批阅计划', exact: true }).waitFor();
  const expiredSnapshot = await restored.evaluate(() => window.desktop.snapshot());
  assert.equal(expiredSnapshot.launch.plan, true, 'Expiry preserves planning and reentry, not approval');
  assert.equal(expiredSnapshot.requests.length, 0);
  assert.match(text(expiredSnapshot.messages.findLast(m => m.toolName === 'exit_plan_mode').content), /may have expired or been cancelled/);
  assert.equal(requests.length, expiryCalls, 'Expiry never starts another provider call or grants execution');
  await captureHiddenWindow(app, restored, 'test-results/plan-review-expired-reentry.png');
  stage = 0;
  await restored.getByRole('button', { name: '重新批阅计划', exact: true }).click();
  await restoredDialog.waitFor({ timeout: 60000 });
  await captureHiddenWindow(app, restored, 'test-results/plan-review-fresh-resubmission.png');
  await restoredDialog.getByRole('button', { name: '取消', exact: true }).click();
  await waitForIdle(restored, 'the reopened review cancellation to settle');
  console.log('Plan context, approval, stale-snapshot protection, expiry and durable fresh-review reentry passed');
} catch (error) {
  console.error('Plan acceptance error:', error.stack ?? String(error));
  const page = await app.firstWindow().catch(() => undefined);
  if (page) {
    await captureHiddenWindow(app, page, 'test-results/plan-review-failure.png').catch(() => {});
    const snapshot = await page.evaluate(() => window.desktop.snapshot()).catch(() => undefined);
    const drawer = await page.locator('.plan-review-drawer').evaluate(element => ({
      height: element.getBoundingClientRect().height, styleHeight: element.style.height,
      dragging: element.dataset.dragging, size: element.dataset.size,
      transform: getComputedStyle(element).transform,
    })).catch(() => undefined);
    console.error('Plan acceptance diagnostic', JSON.stringify({
      error: String(error), anchorChecks, dragChecks, drawer, stage, providerCalls: requests.length, launch: snapshot?.launch, state: snapshot?.state,
      pendingRequests: snapshot?.requests?.map(r => ({ id: r.id, method: r.method })),
      lastResult: text(snapshot?.messages?.at(-1)?.content),
    }));
  }
  throw error;
} finally {
  finishExecution?.();
  try { await closeDesktopFixture(app); }
  finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
