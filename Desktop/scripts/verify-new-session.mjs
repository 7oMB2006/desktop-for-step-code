import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { mkdtemp } from './test-profile.mjs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { queueFixture } from './queue-demo-fixture.mjs';
import { submitColdSessionFixture, waitForNewSessionButton, waitForSessionFixtureSnapshot } from './session-fixture.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';

const nativeHeightLimit = process.env.DESKTOP_NEW_SESSION_TEST_MAX_HEIGHT ? Number(process.env.DESKTOP_NEW_SESSION_TEST_MAX_HEIGHT) : undefined;
if (nativeHeightLimit !== undefined) assert.ok(Number.isSafeInteger(nativeHeightLimit) && nativeHeightLimit >= 540, 'Invalid native test window height limit');
const profile = await mkdtemp(join(tmpdir(), 'step-new-session-'));
const fixture = await queueFixture(profile, { duration: 1600 });
const other = join(profile, 'Second project');
const fresh = join(profile, 'New project');
await mkdir(other); await mkdir(fresh);
const extraProjects = Array.from({ length: 4 }, (_, index) => join(profile, `Project ${index + 3}`));
await Promise.all(extraProjects.map(path => mkdir(path)));
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  theme: 'dark', language: 'zh', workspace: fixture.workspace, workspaces: [fixture.workspace, other, ...extraProjects],
  workspaceNames: { [fixture.workspace.replace(/\\/g, '/').toLowerCase()]: 'Desktop for Step Code' },
}));
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ ...(process.env.DESKTOP_VERIFY_EXE ? { executablePath: process.env.DESKTOP_VERIFY_EXE } : { args: [resolve('.')] }), env, timeout: 60000 });
await mkdir('test-results', { recursive: true });
const errors = [];
const pickerLayouts = [];
let page;
try {
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.headingFrames = [];
    new MutationObserver(() => {
      const output = document.querySelector('.terminal-heading-output');
      const heading = document.querySelector('.terminal-heading');
      if (!output || !heading) return;
      window.headingFrames.push({ text: output.textContent, width: heading.getBoundingClientRect().width });
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  await app.evaluate(({ BrowserWindow }, nativeHeightLimit) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (nativeHeightLimit) window.setMaximumSize(5000, nativeHeightLimit);
    window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive(); window.setSize(1440, 960);
  }, nativeHeightLimit);
  const heading = page.getByRole('heading', { name: /^(让想法阶跃星辰|星辰因你而阶跃)$/ });
  await heading.waitFor();
  await waitForNewSessionButton(page);
  const snapshot = () => page.evaluate(() => window.desktop.snapshot());
  const waitState = async predicate => {
    const until = Date.now() + 60000;
    while (Date.now() < until) {
      const value = await snapshot();
      if (predicate(value)) return value;
      await page.waitForTimeout(50);
    }
    throw new Error(`State wait timed out: ${JSON.stringify(await snapshot())}`);
  };
  const initial = await snapshot();
  assert.ok(initial.draftId);
  assert.equal(initial.runtimeId, undefined);
  assert.equal(initial.state.sessionId, undefined);
  assert.equal(initial.sessions.length, 1);
  assert.equal(initial.runtimes.length, 0);
  assert.equal(initial.preferences.workspace, fixture.workspace);
  assert.equal(initial.models[0]?.id, 'queue-demo', 'load model choices without an agent');
  const historyBefore = await readdir(join(profile, 'step-runtime', 'sessions'));
  await assert.rejects(readdir(join(profile, 'workspaces', 'independent')), /ENOENT/);
  await heading.locator('.terminal-heading-output').evaluate(async element => {
    while (element.textContent !== element.closest('h1').getAttribute('aria-label')) await new Promise(resolve => setTimeout(resolve, 20));
  });
  const input = page.getByRole('textbox', { name: '消息', exact: true });
  assert.equal(await input.isEnabled(), true);
  await page.screenshot({ path: 'test-results/new-session-dark.png' });
  const selector = page.locator('.new-session-project-trigger');
  const independent = page.getByRole('region', { name: '独立会话', exact: true })
    .getByRole('button', { name: '独立会话', exact: true });
  assert.equal(await independent.locator('small').textContent(), '0');
  assert.equal(await independent.getAttribute('aria-expanded'), null);
  await independent.press('Enter');
  await page.getByRole('button', { name: '会话归属: 独立会话', exact: true }).waitFor();
  const independentDraft = await snapshot();
  assert.equal(independentDraft.draftId, initial.draftId, 'use the existing draft instead of creating a saved session');
  assert.equal(independentDraft.independent, true);
  assert.equal(independentDraft.preferences.workspace, undefined);
  assert.equal(independentDraft.runtimeId, undefined);
  assert.equal(independentDraft.runtimes.length, 0);
  assert.deepEqual(independentDraft.sessions, initial.sessions);
  assert.deepEqual(independentDraft.preferences.collapsedWorkspaces, initial.preferences.collapsedWorkspaces);
  assert.deepEqual(await readdir(join(profile, 'step-runtime', 'sessions')), historyBefore);
  await assert.rejects(readdir(join(profile, 'workspaces', 'independent')), /ENOENT/);
  assert.deepEqual(fixture.requests, []);
  await selector.click();
  const picker = page.getByRole('dialog', { name: '选择项目', exact: true });
  await picker.waitFor();
  await picker.evaluate(async element => {
    await document.fonts.ready;
    await Promise.allSettled(element.getAnimations().map(animation => animation.finished));
  });
  const pickerLayout = await picker.evaluate(element => {
    const list = element.querySelector('.new-session-project-list');
    const rect = node => node.getBoundingClientRect().toJSON();
    const style = getComputedStyle(list);
    return { viewport: [innerWidth, innerHeight], picker: rect(element), list: rect(list),
      clientHeight: list.clientHeight, scrollHeight: list.scrollHeight,
      padding: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom),
      rows: [...list.querySelectorAll('button')].map(rect),
      trigger: rect(document.querySelector('.new-session-project-trigger')),
      main: rect(document.querySelector('main')), composer: rect(document.querySelector('.composer')) };
  });
  const availableRoom = Math.max(pickerLayout.trigger.top - pickerLayout.main.top,
    pickerLayout.composer.top - pickerLayout.trigger.bottom);
  const fiveRowsHeight = pickerLayout.rows[0].height * 5 + pickerLayout.padding;
  // Native macOS displays may clamp the requested 960px window. Keep the five-row
  // contract when its measured controls and rows fit, reserving edge/anchor gaps;
  // otherwise require a bounded scrollable menu with every project reachable.
  const roomy = availableRoom >= pickerLayout.picker.height - pickerLayout.list.height + fiveRowsHeight + 40;
  pickerLayouts.push({ label: 'initial', roomy, availableRoom, fiveRowsHeight, ...pickerLayout });
  assert.equal(pickerLayout.rows.length, 6, 'all six fixture projects remain in the picker');
  assert.ok(pickerLayout.picker.top >= pickerLayout.main.top && pickerLayout.picker.bottom < pickerLayout.composer.top,
    'project picker stays between the main-view top and composer');
  if (roomy) assert.ok(pickerLayout.clientHeight + 1 >= fiveRowsHeight, 'roomy project picker shows at least five complete project rows');
  else {
    assert.ok(pickerLayout.clientHeight >= pickerLayout.rows[0].height + pickerLayout.padding - 1,
      'constrained picker still shows a complete project row');
    assert.ok(pickerLayout.scrollHeight > pickerLayout.clientHeight, 'constrained picker scrolls instead of hiding projects');
  }
  for (const row of await picker.locator('.new-session-project-list button').all()) {
    await row.scrollIntoViewIfNeeded();
    assert.ok(await row.evaluate(element => {
      const row = element.getBoundingClientRect(), list = element.parentElement.getBoundingClientRect();
      return row.top >= list.top - 1 && row.bottom <= list.bottom + 1;
    }), 'each project can be scrolled fully into view');
  }
  await picker.getByRole('button', { name: 'Project 6', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.new-session-project-trigger')?.textContent.includes('Project 6'));
  const lastProject = await snapshot();
  assert.equal(await realpath(lastProject.preferences.workspace), await realpath(extraProjects.at(-1)));
  assert.equal(lastProject.runtimeId, undefined, 'selecting the last scrolled project must not create a worker');
  assert.deepEqual(await readdir(join(profile, 'step-runtime', 'sessions')), historyBefore);
  await selector.click();
  await picker.waitFor();
  await page.screenshot({ path: 'test-results/new-session-project-picker-dark.png' });
  await picker.getByRole('textbox', { name: '搜索项目' }).fill('Second');
  assert.equal(await picker.locator('.new-session-project-list button').count(), 1);
  await picker.getByRole('button', { name: 'Second project', exact: true }).click();
  await page.waitForFunction(path => document.querySelector('.new-session-project-trigger')?.textContent.includes(path), 'Second project');
  assert.equal((await snapshot()).runtimeId, undefined);
  await input.fill('A draft preserved while choosing a project');
  await selector.click();
  await picker.getByRole('button', { name: '独立会话', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.new-session-project-trigger')?.textContent.includes('独立会话'));
  assert.equal(await input.evaluate(element => element.value), 'A draft preserved while choosing a project');
  assert.deepEqual(await readdir(join(profile, 'step-runtime', 'sessions')), historyBefore);
  await page.reload();
  await heading.waitFor();
  await waitForNewSessionButton(page);
  await page.waitForFunction(() => document.querySelector('.composer-input')?.textContent === 'A draft preserved while choosing a project');
  assert.equal(await input.textContent(), 'A draft preserved while choosing a project', 'reload preserves the main-owned draft');
  // A restored nonempty draft deliberately pauses the greeting. Test typing on
  // a fresh empty presentation instead of interpreting that pause as lost motion.
  await input.press('ControlOrMeta+A');
  await input.press('Backspace');
  await page.waitForFunction(() => document.querySelector('.composer-input')?.value === '');
  await waitForSessionFixtureSnapshot(page, async snapshot =>
    (await page.evaluate(draftId => window.desktop.composerRead({ draftId }), snapshot.draftId)).value.text === '',
  'the persisted empty draft');
  await page.reload();
  await heading.waitFor();
  await waitForNewSessionButton(page);
  const openingText = await heading.getAttribute('aria-label');
  await page.waitForFunction(text => document.querySelector('.terminal-heading-output')?.textContent === text, openingText);
  await page.waitForFunction(() => document.querySelector('.terminal-heading-output')?.textContent.length < 7, undefined, { timeout: 12000 });
  await page.waitForFunction(text => document.querySelector('.new-session h1')?.getAttribute('aria-label') !== text, openingText, { timeout: 12000 });
  const nextText = await page.locator('.new-session h1').getAttribute('aria-label');
  await page.waitForFunction(text => document.querySelector('.terminal-heading-output')?.textContent === text, nextText);
  const frames = await page.evaluate(() => window.headingFrames);
  const textLengths = [...new Set(frames.map(frame => frame.text.length))];
  assert.ok(textLengths.some(length => length > 0 && length < 7) && textLengths.includes(7), 'headline reveals individual characters');
  assert.ok(frames.every(frame => Math.abs(frame.width - frames[0].width) < .5), 'headline typing cannot shift its width');
  await input.fill('Pause the greeting while composing');
  await page.waitForFunction(text => document.querySelector('.terminal-heading-output')?.textContent === text, nextText);
  assert.ok(await page.locator('.terminal-heading-space').evaluate(element => {
    const text = element.getBoundingClientRect();
    const heading = element.closest('h1').getBoundingClientRect();
    return Math.abs(text.left + text.width / 2 - heading.left - heading.width / 2) < 1;
  }), 'complete text is centered independently of the cursor');
  await page.waitForTimeout(7200);
  assert.equal(await page.locator('.terminal-heading-output').textContent(), nextText, 'composing keeps the complete greeting still');
  await input.press('ControlOrMeta+A');
  await input.press('Backspace');
  await page.waitForFunction(() => document.querySelector('.composer-input')?.value === '');
  assert.ok((await snapshot()).draftId);
  assert.equal((await snapshot()).runtimeId, undefined);
  // Switching away never submits a proposal or modifies saved history.
  await page.getByText('队列交互示例（本地模拟）', { exact: true }).click();
  const restoredProject = await waitState(value => value.state?.sessionId === 'queue-demo');
  assert.equal(restoredProject.independent, false, 'registered project history stays project-scoped across Windows path aliases');
  assert.equal(restoredProject.sessions.find(session => session.id === 'queue-demo')?.workspacePath, fixture.workspace);
  const openedHistory = await readFile(join(profile, 'step-runtime', 'sessions', 'queue-demo.jsonl'), 'utf8');
  await page.getByRole('button', { name: '新建会话', exact: true }).click();
  await heading.waitFor();
  assert.equal((await snapshot()).preferences.workspace, fixture.workspace);
  const abandoned = (await snapshot()).draftId;
  assert.equal((await snapshot()).runtimes.length, 1);
  assert.equal((await snapshot()).sessions.length, 1);
  const reference = 'stepcode-desktop://sessions/queue-demo';
  const unsent = `Draft with ${reference}`;
  const longReferenceTitle = '某团队上线自动重试后，首次请求失败率和用户手动重试成功率发生了哪些变化？';
  const verifyCompactReference = async label => {
    await label.waitFor();
    assert.equal(await label.textContent(), longReferenceTitle);
    const layout = await label.evaluate(element => {
      const title = element.querySelector('.session-reference-title');
      const style = getComputedStyle(title);
      const { width, height } = element.getBoundingClientRect();
      return {
        width, height,
        fontSize: parseFloat(style.fontSize),
        lineHeight: parseFloat(style.lineHeight),
        clipped: title.scrollWidth > title.clientWidth,
        ellipsis: style.textOverflow,
      };
    });
    assert.ok(layout.width <= layout.fontSize * 12 + 1, 'reference does not take over the line');
    assert.ok(layout.height <= layout.lineHeight + 1, 'title stays on one line');
    assert.equal(layout.clipped, true, 'long title exceeds the visible label width');
    assert.equal(layout.ellipsis, 'ellipsis');
  };
  await selector.click();
  await picker.getByRole('button', { name: 'Second project', exact: true }).click();
  await waitState(value => value.preferences.workspace === other);
  await input.fill(unsent);
  const mappedReference = input.locator('.session-reference-label');
  await mappedReference.waitFor();
  assert.equal(await mappedReference.textContent(), '队列交互示例（本地模拟）');
  assert.equal(await input.evaluate(element => element.value), unsent);
  await page.locator('.workspace-tree').getByText('队列交互示例（本地模拟）', { exact: true }).click();
  await waitState(value => value.state?.sessionId === 'queue-demo');
  await assert.rejects(page.evaluate(id => window.desktop.createDraftSession(id), abandoned), /no longer active/);
  assert.deepEqual(await readdir(join(profile, 'step-runtime', 'sessions')), historyBefore);
  const messagesIn = history => history.trim().split('\n').map(line => JSON.parse(line)).filter(entry => entry.type === 'message');
  assert.deepEqual(messagesIn(await readFile(join(profile, 'step-runtime', 'sessions', 'queue-demo.jsonl'), 'utf8')), messagesIn(openedHistory));
  await page.getByRole('button', { name: '新建会话', exact: true }).click();
  await heading.waitFor();
  await page.waitForFunction(value => document.querySelector('.composer-input')?.value === value, unsent);
  const resumed = await snapshot();
  assert.equal(resumed.draftId, abandoned);
  assert.equal(resumed.preferences.workspace, other, 'Global New resumes the draft with its original project');
  assert.equal(resumed.runtimeId, undefined);
  await mappedReference.waitFor();
  await page.evaluate(name => window.desktop.renameSession('queue-demo', name), longReferenceTitle);
  await mappedReference.getByText(longReferenceTitle, { exact: true }).waitFor();
  await verifyCompactReference(mappedReference);
  await mappedReference.hover();
  await page.getByRole('tooltip').filter({ hasText: longReferenceTitle }).waitFor();
  await page.screenshot({ path: 'test-results/new-session-reference-dark.png' });
  await input.evaluate(element => {
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  });
  assert.equal(await input.evaluate(element => element.selectionStart), unsent.length);
  await page.keyboard.press('Backspace');
  assert.equal(await input.evaluate(element => element.value), 'Draft with ', 'Backspace removes the displayed reference as a unit');
  await page.keyboard.press('ControlOrMeta+Z');
  assert.equal(await input.evaluate(element => element.value), unsent, 'Undo restores the canonical reference');
  await input.fill('');
  await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }); });
  const beforeCancel = (await snapshot()).draftId;
  await selector.click();
  await picker.getByRole('button', { name: '打开新项目…' }).click();
  await waitForNewSessionButton(page);
  assert.equal((await snapshot()).draftId, beforeCancel);
  assert.equal((await snapshot()).sessions.length, 1);
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, fresh);
  await selector.click();
  await picker.getByRole('button', { name: '打开新项目…' }).click();
  await page.waitForFunction(() => document.querySelector('.new-session-project-trigger')?.textContent.includes('New project'));
  assert.equal((await snapshot()).runtimeId, undefined);
  assert.equal((await snapshot()).sessions.length, 1);
  const canonicalFresh = await realpath(fresh);
  const selectedFresh = await snapshot();
  assert.ok(selectedFresh.preferences.workspaces.includes(canonicalFresh));
  assert.equal(selectedFresh.preferences.workspace, canonicalFresh);
  await page.evaluate(() => window.desktop.preferences({ theme: 'light' }));
  await page.reload();
  await waitForNewSessionButton(page, 'light');
  await page.waitForTimeout(1050);
  await selector.click();
  await page.waitForTimeout(220);
  await page.screenshot({ path: 'test-results/new-session-project-picker-light.png' });
  await page.keyboard.press('Escape');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(640, 720));
  await page.waitForTimeout(350);
  await selector.click();
  await page.waitForTimeout(220);
  assert.ok(await picker.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom < document.querySelector('.composer').getBoundingClientRect().top;
  }), 'project menu stays in the main view, above the composer');
  await page.screenshot({ path: 'test-results/new-session-narrow.png' });
  await page.keyboard.press('Escape');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await heading.waitFor();
  await waitForNewSessionButton(page);
  await input.fill(reference);
  await verifyCompactReference(mappedReference);
  assert.equal(await input.evaluate(element => element.value), reference);
  await input.fill('');
  assert.equal(await heading.locator('.terminal-heading-output').textContent(), await heading.getAttribute('aria-label'));
  assert.equal(await heading.locator('.terminal-cursor').evaluate(element => getComputedStyle(element).animationName), 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960));
  // Select the known local provider project and submit via the real composer.
  await selector.click();
  await picker.getByRole('button', { name: 'Desktop for Step Code', exact: true }).click();
  await waitForNewSessionButton(page);
  assert.equal((await snapshot()).runtimeId, undefined);
  await input.fill(`FIRST-SEND 验证首次创建 ${reference}`);
  await submitColdSessionFixture(page, async () => {
    await input.press('Enter');
    await input.press('Enter');
  });
  await waitState(value => value.runtimeId && value.messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes('FIRST-SEND')));
  await waitState(value => !value.state?.isStreaming && value.messages.some(message => message.role === 'assistant' && message.stopReason === 'stop'));
  const sent = await snapshot();
  assert.equal(sent.draftId, undefined);
  assert.equal(sent.sessions.length, 2);
  assert.equal(sent.messages.filter(message => message.role === 'user').length, 1);
  assert.equal(sent.preferences.workspace, await realpath(fixture.workspace));
  assert.ok(fixture.requests.some(text => text.includes('FIRST-SEND')));
  assert.ok(fixture.requests.some(text => text.includes(reference)));
  await verifyCompactReference(page.locator('.message-body .session-reference-label').first());
  assert.equal((await readdir(join(profile, 'step-runtime', 'sessions'))).length, historyBefore.length + 1);
  await page.screenshot({ path: 'test-results/new-session-first-send.png' });
  // New session from an independent history inherits no project.
  await page.evaluate(async () => {
    const state = await window.desktop.newIndependentSession();
    window.independentForDraftTest = state.state.sessionId;
  });
  await page.reload();
  await waitForNewSessionButton(page);
  await page.getByRole('button', { name: '新建会话', exact: true }).click();
  await waitState(value => value.draftId);
  assert.equal((await snapshot()).independent, true);
  assert.equal((await snapshot()).preferences.workspace, undefined);
} catch (error) {
  await page?.screenshot({ path: 'test-results/new-session-failure.png' }).catch(() => {});
  console.error('Greeting frames:', await page?.evaluate(() => ({ frames: window.headingFrames,
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    draft: document.querySelector('.composer-input')?.textContent })).catch(() => undefined));
  throw error;
} finally {
  try {
    await writeFile('test-results/new-session-layout.json', JSON.stringify({ nativeHeightLimit, pickerLayouts, errors }, null, 2));
  } finally {
    try { await closeDesktopFixtureAndWait(app); }
    finally { await fixture.close(); }
  }
}
assert.deepEqual(errors, []);
console.log('New session draft acceptance passed');
