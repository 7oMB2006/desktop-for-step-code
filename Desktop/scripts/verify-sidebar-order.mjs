import { _electron as electron } from 'playwright';
import { appendFile, mkdir, readFile, realpath, writeFile, utimes, rename, stat } from 'node:fs/promises';
import { mkdtemp } from './test-profile.mjs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { settleLayout } from './settle-layout.mjs';
import { relocateIdleWorkspaceFixture, waitForSessionFixtureSnapshot } from './session-fixture.mjs';

// Windows runner TEMP can use an 8.3 alias; match the main process's canonical paths.
const profile = await realpath(await mkdtemp(join(tmpdir(), 'step-desktop-sidebar-')));
const projects = ['Desktop For Step Code', 'Frontend', 'Research'].map(name => join(profile, name));
for (const path of projects) await mkdir(path);
await writeFile(join(profile, 'preferences.json'), JSON.stringify({ theme: 'light', language: 'zh', workspaces: projects }));
const sessionsDir = join(profile, 'step-runtime', 'sessions');
await mkdir(sessionsDir, { recursive: true });
for (let index = 0; index < 5; index++) {
  const timestamp = new Date(Date.now() - index * 1000).toISOString();
  const entries = [
    { type: 'session', version: 3, id: `sidebar-${index}`, cwd: projects[index < 3 ? 0 : index - 2], timestamp },
    { type: 'message', id: 'user-1', parentId: null, timestamp, message: { role: 'user', content: [{ type: 'text', text: `Task ${index}` }], timestamp: Date.parse(timestamp) } },
    { type: 'session_info', id: 'name-1', parentId: 'user-1', timestamp, name: ['Main feature', 'Fix streaming', 'Runtime baseline', 'Layout', 'Investigation'][index] },
  ];
  await writeFile(join(sessionsDir, `sidebar-${index}.jsonl`), entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
  await utimes(join(sessionsDir, `sidebar-${index}.jsonl`), new Date(timestamp), new Date(timestamp));
}
await mkdir('test-results', { recursive: true });
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
let app;
const errors = [];
let phase = 'fixture setup';
let closing = false;
let dragDestination;
const mark = value => { phase = value; console.log(`Sidebar acceptance: ${phase}`); };
process.on('exit', code => {
  if (code !== 0) console.error(`Sidebar acceptance exited (${code}) during ${phase}`);
});
async function launch(unavailable = false) {
  mark('Electron launch');
  closing = false;
  const executablePath = process.env.DESKTOP_VERIFY_EXE;
  app = await electron.launch({ ...(executablePath ? { executablePath } : { args: [resolve('.')] }), env, timeout: 60000 });
  app.process().on('exit', (code, signal) => {
    if (!closing) console.error(`Unexpected Electron exit during ${phase}: code=${code}, signal=${signal}`);
  });
  mark('first window');
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow, dialog }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
    // An isolated acceptance window must never wait on an invisible native quit confirmation.
    dialog.showMessageBox = async () => ({ response: 1 });
  });
  page.on('pageerror', error => errors.push(error.message));
  const recordSidebarEvents = () => {
    const events = window.sidebarAcceptanceEvents = [];
    const record = event => {
      const target = event.target;
      if (event.type === 'scroll' && !target?.matches?.('.workspace-tree')) return;
      events.push({ type: event.type, button: event.button,
        project: target?.closest?.('[data-reorder-kind="workspace"]')?.dataset.reorderId,
        scrollTop: document.querySelector('.workspace-tree')?.scrollTop });
      if (events.length > 12) events.shift();
    };
    for (const type of ['contextmenu', 'scroll', 'resize']) window.addEventListener(type, record, true);
  };
  await page.addInitScript(recordSidebarEvents);
  await page.evaluate(recordSidebarEvents);
  mark('runtime ready');
  if (unavailable) await page.locator('.app-error-banner').waitFor({ timeout: 60000 });
  else await page.getByText('Step Code 已连接', { exact: true }).waitFor({ timeout: 60000 });
  await page.waitForFunction(() => !document.querySelector('.new-chat')?.disabled &&
    ['sidebar-0', 'sidebar-1', 'sidebar-2', 'sidebar-3', 'sidebar-4'].every(id =>
      document.querySelector(`[data-reorder-kind="session"][data-reorder-id="${id}"]`)));
  return page;
}
const key = path => process.platform === 'win32' ? path.replaceAll('\\', '/').toLowerCase() : path.replace(/\/+$/, '');
const project = (page, index) => page.locator(`[data-reorder-kind="workspace"][data-reorder-id="${key(projects[index])}"]`);
const session = (page, index) => page.locator(`[data-reorder-kind="session"][data-reorder-id="sidebar-${index}"]`);
const rows = group => group.locator('.session-row').evaluateAll(rows => rows.map(row => row.dataset.reorderId));
const projectOrder = page => page.locator('[data-reorder-kind="workspace"]').evaluateAll(rows => rows.map(row => row.dataset.reorderId));
const waitOrder = async (page, expected) => page.waitForFunction(expected => JSON.stringify([...document.querySelectorAll('[data-reorder-kind="workspace"]')].map(row => row.dataset.reorderId)) === JSON.stringify(expected), expected);
const settle = locator => locator.evaluate(async element => {
  await Promise.all(element.getAnimations({ subtree: true }).filter(animation => animation.effect?.getTiming().iterations !== Infinity)
    .map(animation => animation.finished.catch(() => {})));
});
async function openProjectMenu(page, group) {
  const trigger = group.locator('.workspace-heading > .workspace-toggle');
  // A click which first scrolls into view can open the menu before the scroll event dismisses it.
  await trigger.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }));
  await settleLayout(page.locator('.workspace-tree'));
  await trigger.click({ button: 'right' });
  assert.ok(await page.locator('.sidebar-context.project-context').evaluate(menu => {
    const box = menu.getBoundingClientRect();
    return box.top >= 7 && box.left >= 7 && box.bottom <= innerHeight - 7 && box.right <= innerWidth - 7;
  }), 'project menu stays within the viewport');
}
async function drag(page, from, to, after = false, cancel = false) {
  const scrollArea = page.locator('.workspace-tree');
  await from.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }));
  await settleLayout(scrollArea);
  await from.hover({ position: { x: 65, y: 17 } });
  await page.mouse.down();
  await page.locator('.session-drag-preview').waitFor();
  await settleLayout(scrollArea);
  // Re-resolve the target after the hold; native/package layout can settle meanwhile.
  const target = await to.boundingBox();
  assert.ok(target, 'the drag destination is visible');
  const tree = await scrollArea.boundingBox();
  assert.ok(tree, 'the sidebar scroll area is visible');
  // Locator.hover can scroll a project to the edge and trigger edge-autoscroll.
  // Keep the pointer in the visible destination half, outside the 32px edge zones.
  const top = Math.max(target.y + (after ? target.height / 2 + 2 : 8), tree.y + 40);
  const bottom = Math.min(target.y + (after ? target.height - 8 : target.height / 2 - 2), tree.y + tree.height - 40);
  assert.ok(top <= bottom, 'the intended drop half has a visible area away from edge-autoscroll');
  dragDestination = { target: await to.getAttribute('data-reorder-id'), after,
    x: target.x + Math.min(65, target.width / 2), y: (top + bottom) / 2, bounds: target, tree };
  await page.mouse.move(dragDestination.x, dragDestination.y);
  if (await to.getAttribute('data-reorder-kind') === 'workspace') {
    await page.waitForFunction(({ id, after }) =>
      [...document.querySelectorAll('[data-reorder-kind="workspace"]')].some(row =>
        row.dataset.reorderId === id && row.classList.contains(after ? 'drop-after' : 'drop-before')),
    { id: await to.getAttribute('data-reorder-id'), after });
  }
  if (cancel) await page.keyboard.press('Escape');
  else await page.screenshot({ path: 'test-results/sidebar-dragging.png' });
  await page.mouse.up();
  await page.locator('.session-drag-preview').waitFor({ state: 'detached' });
}
try {
  let page = await launch();
  mark('cold rename and default fixed positions');
  const coldPath = join(sessionsDir, 'sidebar-1.jsonl');
  const beforeRename = await page.evaluate(() => window.desktop.snapshot());
  const coldHistory = await readFile(coldPath, 'utf8');
  await session(page, 1).locator('button').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
  const renameDialog = page.getByRole('dialog', { name: '重命名会话', exact: true });
  await renameDialog.getByRole('textbox').fill('Renamed cold session');
  await renameDialog.getByRole('textbox').press('Enter');
  await renameDialog.waitFor({ state: 'detached' });
  await session(page, 1).getByText('Renamed cold session', { exact: true }).waitFor();
  const afterRename = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(afterRename.state.sessionId, beforeRename.state.sessionId);
  assert.deepEqual(afterRename.runtimes.map(worker => worker.runtimeId), beforeRename.runtimes.map(worker => worker.runtimeId));
  assert.deepEqual(await rows(project(page, 0)), ['sidebar-0', 'sidebar-1', 'sidebar-2']);
  const updatedHistory = await readFile(coldPath, 'utf8');
  assert.ok(updatedHistory.startsWith(coldHistory), 'renaming preserves the original history bytes');
  const renameEntry = JSON.parse(updatedHistory.slice(coldHistory.length).trim());
  assert.equal(renameEntry.name, 'Renamed cold session');
  // The activity sort follows messages, not file mtime or rename metadata.
  const activityTime = new Date().toISOString();
  await appendFile(coldPath, JSON.stringify({ type: 'message', id: 'new-activity',
    parentId: renameEntry.id, timestamp: activityTime,
    message: { role: 'user', content: [{ type: 'text', text: 'New activity' }], timestamp: Date.parse(activityTime) },
  }) + '\n');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('runtime-event', { type: 'desktop_sessions_changed' }));
  await waitForSessionFixtureSnapshot(page, value => value.sessions[0]?.id === 'sidebar-1', 'updated session catalog');
  assert.deepEqual(await rows(project(page, 0)), ['sidebar-0', 'sidebar-1', 'sidebar-2']);
  mark('session drag and cancellation');
  const initialOrder = await rows(project(page, 0));
  const initialActive = (await page.evaluate(() => window.desktop.snapshot())).state.sessionId;
  assert.deepEqual(await projectOrder(page), projects.map(key));
  await drag(page, session(page, 2), session(page, 0));
  await page.waitForFunction(() => document.querySelector('[data-reorder-kind="workspace"] .session-row').dataset.reorderId === 'sidebar-2');
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).state.sessionId, initialActive, 'drag must not navigate');
  const reorderedSessions = await rows(project(page, 0));
  assert.deepEqual(reorderedSessions, ['sidebar-2', ...initialOrder.filter(id => id !== 'sidebar-2')]);
  await drag(page, session(page, 0), session(page, 1), true, true);
  assert.deepEqual(await rows(project(page, 0)), reorderedSessions, 'Escape cancels without changing order');
  await drag(page, session(page, 0), session(page, 3));
  const moveDialog = page.getByRole('dialog', { name: '移至项目', exact: true });
  await moveDialog.waitFor();
  assert.deepEqual(await rows(project(page, 0)), reorderedSessions, 'cross-project movement requires confirmation');
  await moveDialog.getByRole('button', { name: '取消', exact: true }).click();
  await moveDialog.waitFor({ state: 'detached' });
  assert.deepEqual(await rows(project(page, 0)), reorderedSessions, 'cancel preserves grouping and order');

  mark('project drag and pinning');
  await drag(page, project(page, 2).locator('.workspace-toggle'), project(page, 0));
  await waitOrder(page, [key(projects[2]), key(projects[0]), key(projects[1])]);
  assert.equal(await project(page, 2).locator('.workspace-toggle').getAttribute('aria-expanded'), 'true', 'drag must not toggle project');
  await openProjectMenu(page, project(page, 0));
  await page.getByRole('menuitem', { name: '置顶项目', exact: true }).click();
  await page.locator('.pinned-projects').waitFor();
  assert.equal(await page.locator('.workspace-tree').evaluate(tree => tree.firstElementChild.classList.contains('independent-group')), true);
  assert.equal(await page.locator('.pinned-projects > .section-label button').count(), 0);
  assert.equal(await page.locator(`[data-reorder-kind="workspace"][data-reorder-id="${key(projects[0])}"]`).count(), 1);
  await openProjectMenu(page, project(page, 1));
  await page.getByRole('menuitem', { name: '置顶项目', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.pinned-projects > .workspace-group').length === 2);
  await drag(page, project(page, 1).locator('.workspace-toggle'), project(page, 0));
  await waitOrder(page, [key(projects[1]), key(projects[0]), key(projects[2])]);
  await page.screenshot({ path: 'test-results/sidebar-order-light.png' });
  await page.locator('.sidebar').screenshot({ path: 'test-results/sidebar-order-light-detail.png' });

  mark('sorting settings');
  await page.locator('.sidebar-settings').click();
  await page.getByRole('button', { name: '通用', exact: true }).click();
  const sort = page.getByLabel('会话排序', { exact: true });
  assert.equal(await sort.inputValue(), 'manual');
  await sort.selectOption('updated');
  await page.waitForFunction(() => document.querySelector('[data-reorder-id="sidebar-1"]').parentElement.firstElementChild.dataset.reorderId === 'sidebar-1');
  assert.deepEqual(await projectOrder(page), [key(projects[1]), key(projects[0]), key(projects[2])]);
  await page.locator('.settings-dialog > header').getByRole('button', { name: /^(?:Close|\u5173\u95ed)$/u }).click();
  await page.locator('.settings-backdrop').waitFor({ state: 'detached' });
  const beforeUpdatedDrag = await rows(project(page, 0));
  await drag(page, session(page, 2), session(page, 0));
  assert.deepEqual(await rows(project(page, 0)), beforeUpdatedDrag, 'updated sort does not allow manual same-group reordering');
  await drag(page, session(page, 0), session(page, 3));
  await moveDialog.waitFor();
  await page.keyboard.press('Escape');
  await moveDialog.waitFor({ state: 'detached' });
  assert.deepEqual(await rows(project(page, 0)), beforeUpdatedDrag, 'updated sort supports cancelled cross-project movement');
  await drag(page, project(page, 1).locator('.workspace-toggle'), project(page, 0), true);
  await waitOrder(page, [key(projects[0]), key(projects[1]), key(projects[2])]);
  await drag(page, project(page, 1).locator('.workspace-toggle'), project(page, 0));
  await waitOrder(page, [key(projects[1]), key(projects[0]), key(projects[2])]);
  await page.locator('.sidebar-settings').click();
  await page.getByRole('button', { name: '通用', exact: true }).click();
  await sort.selectOption('manual');
  await page.waitForFunction(() => document.querySelector('[data-reorder-id="sidebar-2"]').parentElement.firstElementChild.dataset.reorderId === 'sidebar-2');
  await page.screenshot({ path: 'test-results/sidebar-order-settings.png' });
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await page.getByRole('button', { name: '暗', exact: true }).click();
  await page.locator('.settings-dialog > header').getByRole('button', { name: /^(?:Close|\u5173\u95ed)$/u }).click();
  await page.screenshot({ path: 'test-results/sidebar-order-dark.png' });
  await page.locator('.sidebar').screenshot({ path: 'test-results/sidebar-order-dark-detail.png' });
  mark('reload');
  await page.reload();
  await page.getByText('Step Code 已连接', { exact: true }).waitFor({ timeout: 60000 });
  await page.waitForFunction(() => ['sidebar-0', 'sidebar-1', 'sidebar-2'].every(id =>
    document.querySelector(`[data-reorder-kind="session"][data-reorder-id="${id}"]`)));
  assert.deepEqual(await rows(project(page, 0)), reorderedSessions);
  assert.deepEqual(await projectOrder(page), [key(projects[1]), key(projects[0]), key(projects[2])]);
  mark('remembered project open');

  // Reopening a remembered project cannot promote it above its saved siblings.
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, projects[0]);
  await page.locator('.workspace-tree > .section-label').hover();
  const addWorkspace = page.getByRole('button', { name: '添加工作区', exact: true });
  await addWorkspace.click();
  if (await addWorkspace.getAttribute('aria-haspopup') === 'menu')
    await page.getByRole('menuitem', { name: '添加本机项目', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.new-chat')?.disabled);
  assert.deepEqual((await page.evaluate(() => window.desktop.snapshot())).preferences.workspaces.map(key), [key(projects[2]), key(projects[0]), key(projects[1])]);
  await openProjectMenu(page, project(page, 0));
  await page.getByRole('menuitem', { name: '取消置顶', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.pinned-projects > .workspace-group').length === 1);
  assert.deepEqual(await projectOrder(page), [key(projects[1]), key(projects[2]), key(projects[0])]);
  await assert.rejects(page.evaluate(() => window.desktop.preferences({ workspaces: ['C:/not-remembered'] })), /Invalid workspace order/);
  mark('persisted project disclosure');
  // Only an independent group with history can be folded.
  const independentCwd = join(profile, 'workspaces', 'independent', 'sidebar-fixture');
  const independentId = 'sidebar-independent';
  const independentTimestamp = new Date().toISOString();
  await mkdir(independentCwd, { recursive: true });
  await writeFile(join(sessionsDir, `${independentId}.jsonl`), [
    { type: 'session', version: 3, id: independentId, cwd: independentCwd, timestamp: independentTimestamp },
    { type: 'message', id: 'user-1', parentId: null, timestamp: independentTimestamp,
      message: { role: 'user', content: [{ type: 'text', text: 'Independent task' }], timestamp: Date.parse(independentTimestamp) } },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('runtime-event', { type: 'desktop_sessions_changed' }));
  await page.locator(`.independent-group [data-reorder-id="${independentId}"]`).waitFor();
  await project(page, 1).locator('.workspace-toggle').click();
  await project(page, 2).locator('.workspace-toggle').click();
  const independentToggle = page.locator('.independent-group .workspace-toggle');
  await independentToggle.click();
  const collapsed = [key(projects[1]), key(projects[2]), '__independent__'];
  await page.waitForFunction(expected => expected.every(key =>
    key === '__independent__'
      ? document.querySelector('.independent-group .workspace-toggle')?.getAttribute('aria-expanded') === 'false'
      : document.querySelector(`[data-reorder-id="${key}"] .workspace-toggle`)?.getAttribute('aria-expanded') === 'false'), collapsed);
  await page.reload();
  await page.getByText('Step Code 已连接', { exact: true }).waitFor({ timeout: 60000 });
  for (const index of [1, 2]) assert.equal(await project(page, index).locator('.workspace-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(await independentToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await project(page, 0).locator('.workspace-toggle').getAttribute('aria-expanded'), 'true');
  const beforeRestart = await readFile(join(profile, 'preferences.json'), 'utf8');
  assert.deepEqual(JSON.parse(beforeRestart).collapsedWorkspaces.sort(), collapsed.sort());
  mark('app restart');
  closing = true;
  await app.close(); app = null;
  page = await launch();
  await page.waitForFunction(() => ['sidebar-0', 'sidebar-1', 'sidebar-2'].every(id =>
    document.querySelector(`[data-reorder-kind="session"][data-reorder-id="${id}"]`)));
  assert.deepEqual(await projectOrder(page), [key(projects[1]), key(projects[2]), key(projects[0])]);
  const restoredFixtureOrder = (await rows(project(page, 0))).filter(id => id.startsWith('sidebar-'));
  assert.deepEqual(restoredFixtureOrder, JSON.parse(beforeRestart).sessionOrder.filter(id => ['sidebar-0', 'sidebar-1', 'sidebar-2'].includes(id)));
  for (const index of [1, 2]) assert.equal(await project(page, index).locator('.workspace-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('.independent-group .workspace-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(await project(page, 0).locator('.workspace-toggle').getAttribute('aria-expanded'), 'true');
  // Multiple clicks in one frame must compose rather than lose another group's state.
  await page.evaluate(keys => {
    for (const key of keys) document.querySelector(`[data-reorder-id="${key}"] .workspace-toggle`).click();
  }, [key(projects[0]), key(projects[1]), key(projects[0])]);
  await page.waitForFunction(async expected => {
    const snapshot = await window.desktop.snapshot();
    return JSON.stringify([...(snapshot.preferences.collapsedWorkspaces ?? [])].sort()) === JSON.stringify(expected);
  }, [key(projects[2]), '__independent__'].sort());
  await page.waitForFunction(keys => keys.every(key =>
    document.querySelector(`[data-reorder-id="${key}"] .workspace-toggle`)?.getAttribute('aria-expanded') === 'true'),
  [key(projects[0]), key(projects[1])]);
  assert.equal(await project(page, 0).locator('.workspace-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(await project(page, 1).locator('.workspace-toggle').getAttribute('aria-expanded'), 'true');
  await project(page, 2).locator('.workspace-toggle').click();
  await page.locator('.independent-group .workspace-toggle').click();
  await page.waitForFunction(async () => (await window.desktop.snapshot()).preferences.collapsedWorkspaces?.length === 0);
  mark('narrow layout and keyboard reorder');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(680, 780));
  await page.waitForFunction(() => document.querySelector('.app').classList.contains('sidebar-compact'));
  await page.locator('.window-sidebar-toggle').click();
  await page.locator('.sidebar').waitFor({ state: 'visible' });
  await page.screenshot({ path: 'test-results/sidebar-order-narrow.png' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await project(page, 0).locator('.workspace-toggle').press('Alt+ArrowUp');
  await waitOrder(page, [key(projects[1]), key(projects[0]), key(projects[2])]);
  mark('missing project recovery and removal');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 820));
  await page.waitForFunction(() => !document.querySelector('.app').classList.contains('sidebar-compact'));
  await page.mouse.move(600, 400);
  assert.equal(await project(page, 2).locator('.workspace-heading > .icon-button').first().evaluate(button => getComputedStyle(button).opacity), '0');
  await project(page, 2).locator('.workspace-heading').hover();
  await page.waitForFunction(path => getComputedStyle(document.querySelector(`[data-reorder-id="${path}"] .workspace-heading > .icon-button`)).opacity === '1', key(projects[2]));
  const relocated = join(profile, 'Research renamed');
  const railTop = await page.locator('.right-tool-rail').evaluate(element => element.getBoundingClientRect().top);
  await page.evaluate(path => window.desktop.beginSession(path), projects[2]);
  await page.reload();
  await page.waitForFunction(() => !document.querySelector('.new-chat')?.disabled);
  await rename(projects[2], relocated);
  await project(page, 2).locator('.workspace-toggle').click();
  await page.waitForFunction(key => document.querySelector(`[data-reorder-id="${key}"] .workspace-toggle`)?.getAttribute('aria-expanded') === 'false', key(projects[2]));
  await project(page, 2).locator('.workspace-heading').hover();
  await project(page, 2).getByRole('button', { name: '在 Research 新建会话', exact: true }).click();
  const banner = page.locator('.app-error-banner');
  await banner.waitFor();
  assert.equal(await project(page, 2).locator('.workspace-toggle').getAttribute('aria-expanded'), 'true', 'new-session action expands its project');
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).preferences.collapsedWorkspaces.includes(key(projects[2])), false);
  assert.equal(await page.locator('.right-tool-rail').evaluate(element => element.getBoundingClientRect().top), railTop,
    'a main-view warning never displaces the fixed right rail');
  assert.equal(await banner.evaluate(element => {
    const parent = element.parentElement;
    return parent?.matches('.conversation-environment:not([hidden])')
      && getComputedStyle(parent).display === 'contents'
      && parent.parentElement?.matches('main[data-coding][data-environment="local"]');
  }), true, 'the warning belongs to the local conversation in the coding main');
  assert.match(await banner.innerText(), /项目目录不可用/);
  assert.doesNotMatch(await banner.innerText(), /Error invoking remote method|ENOENT/);
  await page.locator('.right-tool-rail').getByRole('button', { name: '摘要', exact: true }).click();
  await page.locator('.summary-board').waitFor({ state: 'visible' });
  await settle(page.locator('.summary-board'));
  assert.ok((await page.locator('.summary-board').boundingBox()).y >= await banner.evaluate(element => element.getBoundingClientRect().bottom),
    'the warning must not cover the Summary header');
  await page.mouse.move(400, 400);
  await page.locator('[role="tooltip"]').waitFor({ state: 'hidden' });
  await page.screenshot({ path: 'test-results/sidebar-project-warning-dark.png' });
  await page.reload();
  await page.waitForFunction(() => !document.querySelector('.new-chat')?.disabled);
  assert.equal(await banner.count(), 0, 'a renderer reload must not restore a failed project action');
  await project(page, 2).locator('.workspace-heading').hover();
  await project(page, 2).getByRole('button', { name: '在 Research 新建会话', exact: true }).click();
  await banner.waitFor();
  assert.match(await banner.innerText(), /Research/);
  mark('warning controls above an expanded inspector');
  await page.locator('.right-tool-rail').getByRole('button', { name: '上下文', exact: true }).click();
  const contextPanel = page.locator('#context-panel');
  await contextPanel.getByRole('button', { name: '全屏查看', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.main-content').inert);
  assert.equal(await banner.evaluate(element => !!element.closest('[inert]')), false);
  await banner.getByRole('button', { name: '关闭', exact: true }).focus();
  assert.equal(await banner.getByRole('button', { name: '关闭', exact: true }).evaluate(button => button === document.activeElement), true);
  await page.screenshot({ path: 'test-results/sidebar-warning-expanded-inspector.png' });
  await banner.getByRole('button', { name: '移除项目', exact: true }).click();
  const expandedRemoval = page.getByRole('dialog', { name: '移除项目', exact: true });
  await expandedRemoval.waitFor();
  await expandedRemoval.getByRole('button', { name: '取消', exact: true }).click();
  await expandedRemoval.waitFor({ state: 'detached' });
  await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }); });
  await banner.getByRole('button', { name: '重新定位', exact: true }).click();
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).preferences.workspaces.includes(projects[2]), true);
  await app.evaluate(({ dialog }, path) => {
    globalThis.__sidebarRelocationDialogs = 0;
    dialog.showOpenDialog = async () => {
      globalThis.__sidebarRelocationDialogs++;
      return { canceled: false, filePaths: [path] };
    };
  }, relocated);
  await banner.getByRole('button', { name: '重新定位', exact: true }).click();
  await banner.waitFor({ state: 'detached' });
  await page.waitForFunction(path => !!document.querySelector(`[data-reorder-id="${path}"]`), key(relocated));
  await page.locator(`[data-reorder-kind="workspace"][data-reorder-id="${key(relocated)}"] [data-reorder-id="sidebar-4"]`).waitFor();
  assert.equal(await page.locator(`[data-reorder-id="${key(projects[2])}"]`).count(), 0,
    'draft relocation refreshes catalog grouping before another snapshot');
  await contextPanel.getByRole('button', { name: '还原侧栏', exact: true }).focus();
  await page.keyboard.press('Enter');
  await session(page, 4).locator('button').first().click();
  await page.waitForFunction(() => document.querySelector('.session-row.selected')?.dataset.reorderId === 'sidebar-4');
  await page.waitForFunction(() => !document.querySelector('.new-chat')?.disabled &&
    !document.querySelector('.composer-wrap.session-navigation-pending'));
  const beforeRelocation = await waitForSessionFixtureSnapshot(page, snapshot => snapshot.runtimeId
    && snapshot.status === 'connected' && snapshot.state?.sessionId === 'sidebar-4'
    && !snapshot.state.isStreaming, 'the restored project session to connect before relocation');
  await relocateIdleWorkspaceFixture(page, relocated, beforeRelocation.runtimeId,
    () => app.evaluate(() => globalThis.__sidebarRelocationDialogs));
  const repaired = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(repaired.state.sessionId, 'sidebar-4', 'the active original session is restored');
  assert.equal(repaired.preferences.workspace, relocated);
  assert.equal(repaired.sessions.find(session => session.id === 'sidebar-4').cwd, relocated);
  assert.equal(repaired.sessions.find(session => session.id === 'sidebar-4').independent, false);
  await page.reload();
  await page.waitForFunction(path => !!document.querySelector(`[data-reorder-id="${path}"]`), key(relocated));
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).sessions.find(session => session.id === 'sidebar-4').cwd, relocated);
  mark('recreated old directory keeps new sessions separate');
  await mkdir(projects[2]);
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, projects[2]);
  const draft = await page.evaluate(() => window.desktop.chooseSessionProject());
  assert.equal(draft.preferences.workspace, projects[2]);
  const freshId = 'sidebar-recreated';
  const timestamp = new Date().toISOString();
  await writeFile(join(sessionsDir, `${freshId}.jsonl`), [
    { type: 'session', version: 3, id: freshId, cwd: projects[2], timestamp },
    { type: 'message', id: 'user-1', parentId: null, timestamp,
      message: { role: 'user', content: [{ type: 'text', text: 'New project at the reused path' }], timestamp: Date.parse(timestamp) } },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
  const fresh = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(fresh.sessions.find(session => session.id === freshId).cwd, projects[2]);
  assert.equal(fresh.sessions.find(session => session.id === 'sidebar-4').cwd, relocated);
  await page.reload();
  const catalog = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(catalog.sessions.find(session => session.id === freshId).cwd, projects[2]);
  assert.equal(catalog.sessions.find(session => session.id === freshId).workspacePath, projects[2]);
  const openedFresh = await page.evaluate(id => window.desktop.navigateSession(id), freshId);
  assert.equal(openedFresh.state.sessionId, freshId);
  assert.equal(openedFresh.preferences.workspace, projects[2]);
  const reopened = await page.evaluate(() => window.desktop.navigateSession('sidebar-4'));
  assert.equal(reopened.state.sessionId, 'sidebar-4');
  assert.equal(reopened.preferences.workspace, relocated);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('.session-row.selected')?.dataset.reorderId === 'sidebar-4' &&
    !document.querySelector('.new-chat')?.disabled);
  const relocatedGroup = page.locator(`[data-reorder-kind="workspace"][data-reorder-id="${key(relocated)}"]`);
  await openProjectMenu(page, relocatedGroup);
  await page.getByRole('menuitem', { name: '移除项目…', exact: true }).click();
  const removal = page.getByRole('dialog', { name: '移除项目', exact: true });
  await removal.waitFor();
  assert.match(await removal.innerText(), /磁盘文件不会删除/);
  assert.equal(await removal.evaluate(element => getComputedStyle(element).animationName), 'settings-dialog-enter');
  await settle(page.locator('.project-removal-backdrop'));
  await page.screenshot({ path: 'test-results/sidebar-project-removal-dark.png' });
  await removal.getByRole('button', { name: '取消', exact: true }).click();
  await removal.waitFor({ state: 'detached' });
  assert.equal(await relocatedGroup.count(), 1, 'cancel leaves the project registered');
  await page.evaluate(() => window.desktop.preferences({ theme: 'light' }));
  await page.reload();
  await relocatedGroup.waitFor();
  await openProjectMenu(page, relocatedGroup);
  await page.getByRole('menuitem', { name: '移除项目…', exact: true }).click();
  await removal.waitFor();
  await settle(page.locator('.project-removal-backdrop'));
  await page.screenshot({ path: 'test-results/sidebar-project-removal-light.png' });
  await removal.getByRole('button', { name: '移除项目', exact: true }).click();
  await removal.waitFor({ state: 'detached' });
  await relocatedGroup.waitFor({ state: 'detached' });
  const removed = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(removed.sessions.find(session => session.id === 'sidebar-4').independent, true);
  assert.equal(removed.state.sessionId, 'sidebar-4', 'removal does not close a resident session');
  assert.equal((await stat(relocated)).isDirectory(), true);
  assert.match(await readFile(join(sessionsDir, 'sidebar-4.jsonl'), 'utf8'), /Task 4/);
  await page.reload();
  await page.waitForFunction(() => !!document.querySelector('.independent-group [data-reorder-id="sidebar-4"]'));
  mark('missing directory on app startup');
  closing = true;
  await app.close(); app = null;
  const missing = join(profile, 'Missing startup project');
  const recovery = join(profile, 'Recovered startup project');
  await mkdir(recovery);
  const preferencesPath = join(profile, 'preferences.json');
  const stored = JSON.parse(await readFile(preferencesPath, 'utf8'));
  await writeFile(preferencesPath, JSON.stringify({ ...stored, workspaces: [...stored.workspaces, missing], workspace: missing }));
  page = await launch(true);
  mark('startup warning, narrow layout and repair');
  const startupSnapshot = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(startupSnapshot.startupWorkspaceIssue, missing);
  assert.equal(startupSnapshot.preferences.workspace, missing);
  assert.equal(startupSnapshot.draftId, undefined, 'failed startup must not retain the empty bootstrap draft');
  const startupBanner = page.locator('.app-error-banner');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(660, 650));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => innerWidth <= 660);
  assert.equal(await startupBanner.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return getComputedStyle(element).animationName === 'none'
      && [...element.querySelectorAll('button, .app-error-path')].every(child => {
        const rect = child.getBoundingClientRect();
        return rect.left >= bounds.left + 4 && rect.right <= bounds.right - 4
          && rect.top >= bounds.top + 4 && rect.bottom <= bounds.bottom - 4;
      });
  }), true, 'path and recovery controls fit a narrow banner with room for focus');
  await page.screenshot({ path: 'test-results/sidebar-project-warning-narrow.png' });
  await startupBanner.getByRole('button', { name: '关闭', exact: true }).click();
  await page.evaluate(() => window.desktop.snapshot());
  assert.equal(await startupBanner.count(), 0, 'ordinary snapshots must not reopen a dismissed startup warning');
  await page.reload();
  await startupBanner.waitFor();
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, recovery);
  await page.locator('.app-error-banner').getByRole('button', { name: '重新定位', exact: true }).click();
  await page.locator('.app-error-banner').waitFor({ state: 'detached' });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 820));
  await page.getByText('Step Code 已连接', { exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.new-chat')?.disabled);
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).preferences.workspace, recovery);
  assert.deepEqual(errors, []);
  console.log('Sidebar: reorder, pins, sorting, missing-path repair, retained session identity/history, warning layering, removal/cancel, hover controls, reload and reduced motion passed.');
} catch (error) {
  console.error(`Sidebar acceptance failed during ${phase}`);
  const page = await app?.firstWindow().catch(() => undefined);
  if (page) {
    console.error('Sidebar context diagnostic', await page.evaluate(() => window.sidebarAcceptanceEvents).catch(() => undefined));
    await page.screenshot({ path: 'test-results/sidebar-order-failure.png' }).catch(() => {});
    console.error('Sidebar pointer diagnostic', dragDestination, await page.evaluate(point => {
      const tree = document.querySelector('.workspace-tree'), preview = document.querySelector('.session-drag-preview');
      const hit = point && document.elementFromPoint(point.x, point.y)?.closest('[data-reorder-id]');
      return { scrollTop: tree?.scrollTop, preview: preview?.getBoundingClientRect().toJSON(),
        hit: hit && { id: hit.dataset.reorderId, group: hit.dataset.reorderGroup } };
    }, dragDestination).catch(() => undefined));
    console.error('Sidebar drag diagnostic', await page.evaluate(() =>
      [...document.querySelectorAll('[data-reorder-id]')].map(row => ({
        id: row.dataset.reorderId, group: row.dataset.reorderGroup, classes: row.className,
        bounds: row.getBoundingClientRect().toJSON(),
      }))).catch(() => undefined));
  }
  throw error;
} finally {
  closing = true;
  if (app) await app.close();
}
