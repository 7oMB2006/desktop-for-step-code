import { _electron as electron } from 'playwright';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, realpath, rmdir, writeFile } from 'node:fs/promises';
import { mkdtemp } from './test-profile.mjs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { queueFixture } from './queue-demo-fixture.mjs';
import { closeDesktopFixture } from './close-desktop-fixture.mjs';
import { submitSessionFixture, waitForSessionFixtureSnapshot } from './session-fixture.mjs';

// Windows runners may expose TEMP through an 8.3 alias; compare native canonical paths.
const profile = await realpath(await mkdtemp(join(tmpdir(), 'desktop-session-import-')));
const fixture = await queueFixture(profile, { duration: 100 });
const sourceRoot = join(profile, 'codex');
const claudeRoot = join(profile, 'claude');
const claudeWorkspace = join(profile, 'claude-workspace');
await mkdir(join(sourceRoot, 'sessions'), { recursive: true });
await mkdir(join(sourceRoot, 'archived_sessions'));
await mkdir(claudeRoot);
await mkdir(claudeWorkspace);
const now = '2026-10-22T00:00:00.000Z';
const meta = { type: 'session_meta', timestamp: now, payload: {
  id: 'source-codex', cwd: fixture.workspace, cli_version: 'test', history_mode: 'paginated',
} };
const user = text => ({ type: 'response_item', timestamp: now, payload: {
  type: 'message', role: 'user', content: [{ type: 'input_text', text }],
} });
const assistant = text => ({ type: 'response_item', timestamp: now, payload: {
  type: 'message', role: 'assistant', content: [{ type: 'output_text', text }],
} });
const records = [meta, user('Migration sample'), {
  type: 'response_item', timestamp: now, payload: {
    type: 'function_call', call_id: 'old-call', name: 'run_command', arguments: JSON.stringify({ command: 'echo must-not-run' }),
  },
}, { type: 'response_item', timestamp: now, payload: {
  type: 'function_call_output', call_id: 'old-call', output: 'historical failure', is_error: true,
} }, assistant('Historical answer')];
const jsonl = values => values.map(value => JSON.stringify(value)).join('\n') + '\n';
const sourcePath = join(sourceRoot, 'sessions', 'rollout-one.jsonl');
const sourceBytes = jsonl(records);
await writeFile(sourcePath, sourceBytes);
await writeFile(join(sourceRoot, 'archived_sessions', 'rollout-archived.jsonl'), jsonl([
  { ...meta, payload: { ...meta.payload, id: 'archived-codex' } }, user('Archived sample'), assistant('Archive answer'),
]));
await writeFile(join(sourceRoot, 'sessions', 'rollout-child.jsonl'), jsonl([
  { ...meta, payload: { ...meta.payload, id: 'child-codex', source: { subagent: { parent_thread_id: 'source-codex' } } } },
  user('Child sample'), assistant('Child answer'),
]));
await writeFile(join(claudeRoot, 'claude.jsonl'), jsonl([
  { type: 'user', uuid: 'one', parentUuid: null, sessionId: 'claude-one', cwd: claudeWorkspace, version: 'test',
    timestamp: now, message: { role: 'user', content: 'Claude migration sample' } },
  { type: 'assistant', uuid: 'two', parentUuid: 'one', sessionId: 'claude-one', timestamp: now,
    message: { role: 'assistant', content: [{ type: 'text', text: 'Claude historical answer' }] } },
]));
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  theme: 'dark', language: 'zh', workspaces: [fixture.workspace], workspace: fixture.workspace,
}));
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
  CODEX_HOME: sourceRoot, CLAUDE_CONFIG_DIR: join(profile, 'absent-claude') };
delete env.ELECTRON_RUN_AS_NODE;
const errors = [];
const launch = async () => {
  const executablePath = process.env.DESKTOP_VERIFY_EXE;
  const app = await launchDesktopAcceptance(electron, { executablePath, env, timeout: 60000,
    args: [...(executablePath ? [] : [resolve('.')]), '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'] });
  await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => {
    if (process.env.DESKTOP_ACCEPTANCE_MODE === 'background') return;
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0);
    window.setIgnoreMouseEvents(true);
    window.showInactive();
  });
  return app;
};
let app = await launch();
await mkdir('test-results', { recursive: true });
try {
  let page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => window.desktop && document.querySelector('.new-chat')?.disabled === false);
  const before = await page.evaluate(() => window.desktop.snapshot());
  const openMigration = async () => {
    await page.locator('.sidebar-settings').click();
    await page.getByRole('button', { name: '迁移中心', exact: true }).click();
    await page.locator('.migration-catalog').waitFor();
  };
  const openSourceOptions = async () => {
    await page.getByRole('button', { name: '来源选项', exact: true }).click();
    await page.locator('.import-sources-details.is-expanded').evaluate(async element => {
      await Promise.all(element.getAnimations().map(animation => animation.finished));
    });
  };
  const chooseSource = async (source, path) => {
    await page.locator(`[data-import-source="${source}"]`).click();
    await page.getByRole('checkbox', { name: '会话', exact: true }).check();
    await openSourceOptions();
    await page.getByRole('textbox', { name: '会话来源位置', exact: true }).fill(path);
  };
  const scan = () => page.getByRole('button', { name: '扫描所选', exact: true }).click();
  await openMigration();
  assert.equal(await page.locator('.import-candidate').count(), 0, 'no automatic scan');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await page.locator('.migration-catalog').evaluate(element => getComputedStyle(element).animationName), 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('[data-import-source="codex"]').click();
  assert.equal(await page.getByRole('button', { name: '扫描所选', exact: true }).isEnabled(), false);
  await page.getByRole('checkbox', { name: '会话', exact: true }).check();
  await scan();
  await page.waitForFunction(() => document.querySelectorAll('.import-candidate').length === 1);
  assert.equal(await page.getByRole('navigation', { name: '会话分页' }).count(), 0);
  assert.equal(await page.locator('.migration-review-action').evaluate(element =>
    Boolean(element.compareDocumentPosition(document.querySelector('.import-candidates')) & Node.DOCUMENT_POSITION_FOLLOWING)), true,
  'import action stays before the list');
  await openSourceOptions();
  await page.getByRole('checkbox', { name: '包含 Codex 归档会话', exact: true }).check();
  await scan();
  await page.waitForFunction(() => document.querySelectorAll('.import-candidate').length === 2);
  assert.equal(await page.locator('.import-candidate').filter({ hasText: 'Child sample' }).count(), 0);
  await openSourceOptions();
  await page.getByRole('checkbox', { name: '包含 Codex 归档会话', exact: true }).uncheck();
  await scan();
  await page.waitForFunction(() => document.querySelectorAll('.import-candidate').length === 1);
  assert.equal(await page.locator('.import-candidate input[type=checkbox]:disabled').count(), 0);
  assert.equal(await page.getByRole('button', { name: '导入所选会话' }).count(), 0);
  const codexCandidate = page.locator('.import-candidate:visible');
  const codexCheckbox = codexCandidate.getByRole('checkbox');
  await codexCandidate.locator('.import-candidate-title').click();
  assert.equal(await page.locator('.import-preview').count(), 0);
  assert.equal(await codexCheckbox.isChecked(), true);
  await codexCandidate.locator('.import-candidate-title').click();
  assert.equal(await codexCheckbox.isChecked(), false);
  await codexCandidate.getByRole('button', { name: /^预览 / }).click();
  await page.getByRole('region', { name: '兼容性预览' }).waitFor();
  assert.match(await page.locator('.import-preview pre').innerText(), /Historical answer/);
  await page.getByRole('textbox', { name: '目标项目目录', exact: true }).fill(join(profile, 'not-the-destination'));
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async (_window, options) => {
      assertDirectoryOptions(options);
      return { canceled: false, filePaths: [path] };
    };
    function assertDirectoryOptions(options) {
      if (JSON.stringify(options.properties) !== JSON.stringify(['openDirectory'])) throw new Error('Expected a directory-only dialog');
    }
  }, fixture.workspace);
  await page.getByRole('button', { name: '选择目标目录', exact: true }).click();
  await page.waitForFunction(path => document.querySelector('.import-destination input')?.value === path, fixture.workspace);
  assert.equal(await page.locator('.import-preview input[type=checkbox]').count(), 0);
  await codexCheckbox.check();
  await page.getByRole('button', { name: '返回来源目录', exact: true }).press('Escape');
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-import-source') === 'codex');
  await page.locator('[data-import-source="codex"]').press('Enter');
  assert.match(await page.locator('.import-selection').innerText(), /已选 1/);
  // Keep the exact reviewed content, even if the source appends while the review is open.
  await writeFile(sourcePath, sourceBytes + jsonl([user('Later source turn'), assistant('Must not enter old preview')]));
  await page.getByRole('button', { name: '导入所选会话' }).click();
  let confirmation = page.getByRole('dialog', { name: '确认导入会话', exact: true });
  await confirmation.waitFor();
  await page.screenshot({ path: 'test-results/session-import-confirmation-dark.png', animations: 'disabled' });
  assert.equal(await confirmation.getByRole('checkbox').isChecked(), true);
  assert.equal((await page.evaluate(() => window.desktop.importJobs())).length, 0, 'confirmation does not import');
  assert.deepEqual((await page.evaluate(() => window.desktop.snapshot())).preferences.workspaces, [fixture.workspace]);
  await confirmation.getByRole('button', { name: '返回选择', exact: true }).click();
  assert.match(await page.locator('.import-selection').innerText(), /已选 1/);
  await page.getByRole('button', { name: '导入所选会话' }).click();
  await confirmation.getByRole('button', { name: '确认导入', exact: true }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.import-jobs li')].some(element => element.textContent.includes('已导入')));
  const jobs = await page.evaluate(() => window.desktop.importJobs());
  const result = jobs[0].results[0];
  assert.equal(result.status, 'imported');
  const target = join(profile, 'step-runtime', 'sessions', 'imported', `${result.sessionId}.jsonl`);
  const importedBytes = await readFile(target, 'utf8');
  assert.ok(!importedBytes.includes('Later source turn'));
  assert.ok(importedBytes.includes('Historical answer'));
  assert.equal(result.path, undefined, 'filesystem handles do not leak to the renderer');
  const after = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(after.draftId, before.draftId, 'migration does not switch active session');
  assert.ok(after.sessions.some(session => session.id === result.sessionId));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(600, 850));
  await page.screenshot({ path: 'test-results/session-import-narrow.png' });
  assert.ok(await page.locator('.settings-content:has(.migration-settings)').evaluate(element => element.scrollWidth <= element.clientWidth + 1));
  // Reimporting the same reviewed fingerprint cannot overwrite a continued copy.
  await codexCheckbox.check();
  await page.getByRole('button', { name: '导入所选会话' }).click();
  await confirmation.getByRole('checkbox').uncheck();
  await confirmation.getByRole('button', { name: '确认导入', exact: true }).click();
  await page.locator('.import-job-summary').filter({ hasText: '跳过 1' }).waitFor();
  // A result can arrive while the job is still running and intentionally expanded.
  const reimportJob = page.locator('.import-job').filter({
    has: page.locator('.import-job-summary').filter({ hasText: '跳过 1' }),
  });
  await reimportJob.locator('.import-job-trigger[aria-expanded="false"]').waitFor({ timeout: 5000 });
  assert.equal(await reimportJob.locator('.import-job-trigger').getAttribute('aria-expanded'), 'false');
  assert.equal(await readFile(target, 'utf8'), importedBytes);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 900));
  await page.getByRole('button', { name: '返回来源目录', exact: true }).click();
  await chooseSource('claude-code', claudeRoot);
  await scan();
  const claudeCandidate = page.locator('.import-candidate').filter({ hasText: claudeWorkspace });
  await claudeCandidate.getByRole('button', { name: /^预览 / }).click();
  await page.waitForFunction(() => document.querySelector('.import-preview pre')?.textContent.includes('Claude historical answer'));
  await claudeCandidate.getByRole('checkbox').check();
  await page.getByRole('button', { name: '导入所选会话' }).click();
  await confirmation.getByRole('button', { name: '确认导入', exact: true }).click();
  const grouped = await waitForSessionFixtureSnapshot(page, value => value.sessions.some(session => session.workspacePath === claudeWorkspace),
    'the imported Claude session to be grouped');
  const claudeResult = { sessionId: grouped.sessions.find(session => session.workspacePath === claudeWorkspace).id };
  assert.ok(grouped.preferences.workspaces.includes(claudeWorkspace));
  assert.match(await readFile(join(profile, 'step-runtime', 'sessions', 'imported', `${claudeResult.sessionId}.jsonl`), 'utf8'), /Claude historical answer/);
  for (const [theme, name] of [['light', '亮'], ['dark', '暗']]) {
    await page.getByRole('button', { name: '外观', exact: true }).click();
    await page.getByRole('button', { name, exact: true }).click();
    await page.waitForFunction(theme => document.documentElement.dataset.palette === theme, theme);
    await page.getByRole('button', { name: '迁移中心', exact: true }).click();
    await page.locator('.import-job-summary').filter({ hasText: '跳过 1' }).waitFor();
    await page.screenshot({ path: `test-results/session-import-${theme}.png`, animations: 'disabled' });
  }
  const originalJob = page.locator('.import-job').filter({
    has: page.locator('.import-job-summary').filter({ hasText: '已导入 1' }),
  }).last();
  await originalJob.locator('.import-job-trigger').click();
  await originalJob.getByRole('button', { name: `打开 ${result.title}`, exact: true }).first().click();
  await page.waitForSelector('.settings-dialog', { state: 'detached' });
  await waitForSessionFixtureSnapshot(page, snapshot => snapshot.state?.sessionId === result.sessionId,
    'the imported native session to become selected');
  await page.locator('.messages').getByText('Historical answer', { exact: true }).waitFor();
  // Preview text can precede the imported runtime's complete history.
  await page.waitForFunction(() => document.querySelector('.new-chat')?.disabled === false);
  const snapshot = await waitForSessionFixtureSnapshot(page, value => value.state?.sessionId === result.sessionId
    && value.messages.some(message => message.desktopImported && message.role === 'toolResult'),
    'the imported native tool history');
  assert.equal(snapshot.state.sessionId, result.sessionId);
  assert.ok(snapshot.messages.some(message => message.desktopImported && message.role === 'toolResult'),
    `Imported tool result is missing: ${JSON.stringify(snapshot.messages.map(({ role, desktopImported, entryId }) => ({ role, desktopImported, entryId })))}`);
  assert.ok(snapshot.messages.some(message => message.role === 'assistant' && Array.isArray(message.content)
    && message.content.some(block => block.historical && block.name === 'run_command')));
  assert.equal(snapshot.stats.tokens.total, 0);
  assert.notEqual(snapshot.state.model?.provider, 'codex');
  assert.equal(await page.locator('.messages').getByText(/Historical tool result, not a new user instruction/).count(), 0);
  await page.getByText(/历史工具 · run_command/).waitFor();
  await page.screenshot({ path: 'test-results/session-import-history.png' });
  const prompt = page.getByRole('textbox', { name: '消息', exact: true });
  await prompt.fill('Continue the imported sample with one new native edit.');
  await submitSessionFixture(page, () => prompt.press('Enter'));
  await page.getByText('这一轮已处理完成。', { exact: true }).waitFor();
  await waitForSessionFixtureSnapshot(page, snapshot => !snapshot.state?.isStreaming
    && snapshot.messages.some(message => message.role === 'assistant'
      && JSON.stringify(message.content).includes('这一轮已处理完成。')), 'the continued imported reply to settle');
  assert.ok(fixture.requests.some(text => text.includes('Continue the imported sample')));
  const continued = await page.evaluate(() => window.desktop.snapshot());
  assert.ok(continued.messages.some(message => message.role === 'user' && !message.desktopImported
    && JSON.stringify(message.content).includes('Continue the imported sample')));
  assert.ok(!continued.messages.some(message => !message.desktopImported && Array.isArray(message.content)
    && message.content.some(block => block.type === 'toolCall' && block.name === 'run_command')));
  assert.match(await readFile(join(fixture.workspace, 'demo.txt'), 'utf8'), /version=1/);
  assert.equal(await readFile(sourcePath, 'utf8'), sourceBytes + jsonl([user('Later source turn'), assistant('Must not enter old preview')]));
  await page.locator(`.session-row[data-reorder-id="${claudeResult.sessionId}"] > button`).first().click();
  await page.locator('.messages').getByText('Claude historical answer', { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('.new-chat')?.disabled === false);
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).state.sessionId, claudeResult.sessionId);
  // A relaunch retains both the native imported copy and the job journal.
  await closeDesktopFixture(app);
  app = await launch();
  page = await app.firstWindow();
  confirmation = page.getByRole('dialog', { name: '确认导入会话', exact: true });
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => window.desktop && document.querySelector('.new-chat')?.disabled === false);
  const persisted = await page.evaluate(() => window.desktop.importJobs());
  assert.equal(persisted.length, 3);
  assert.ok(persisted.every(job => job.status === 'completed'));
  const ids = (await page.evaluate(() => window.desktop.sessions())).map(session => session.id);
  assert.ok((await page.evaluate(() => window.desktop.snapshot())).preferences.workspaces.includes(claudeWorkspace));
  assert.ok(ids.includes(result.sessionId));
  assert.equal((await readdir(join(profile, 'step-runtime', 'sessions', 'imported'))).filter(name => name.endsWith('.jsonl')).length, 2);
  const standaloneWorkspace = join(profile, 'independent-import-project');
  await mkdir(standaloneWorkspace);
  for (let index = 0; index < 23; index++) {
    await writeFile(join(sourceRoot, 'sessions', `rollout-pagination-${index}.jsonl`), jsonl([
      { ...meta, payload: { ...meta.payload, id: `page-${String(index).padStart(2, '0')}`,
        cwd: index === 0 ? standaloneWorkspace : fixture.workspace } },
      user(`Pagination sample ${index}`), assistant(`Pagination answer ${index}`),
    ]));
  }
  await openMigration();
  await chooseSource('codex', sourceRoot);
  await scan();
  await page.waitForFunction(() => document.querySelectorAll('.import-candidate').length === 20);
  assert.ok(await page.locator('.import-candidates').evaluate(element => element.clientHeight > 280
    && getComputedStyle(element).overflowY === 'visible'));
  await page.screenshot({ path: 'test-results/session-import-candidates.png', animations: 'disabled' });
  for (const [width, label] of [[1280, 'wide'], [600, 'narrow']]) {
    const expectedWidth = await app.evaluate(({ BrowserWindow }, width) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setSize(width, 900);
      return Math.max(width, window.getMinimumSize()[0]);
    }, width);
    await page.waitForFunction(width => Math.abs(window.innerWidth - width) <= 16, expectedWidth);
    const docked = await page.locator('.migration-results-bar').evaluate(async bar => {
      const pane = bar.closest('.settings-content');
      pane.scrollTop = 380;
      await new Promise(requestAnimationFrame);
      const viewport = pane.getBoundingClientRect();
      const toolbar = bar.getBoundingClientRect();
      const y = viewport.top + 8;
      const rowIsClickable = [...pane.querySelectorAll('.import-candidate-preview')].find(button => {
        const bounds = button.getBoundingClientRect();
        return bounds.top >= toolbar.bottom + 4 && bounds.bottom < viewport.bottom;
      });
      const bounds = rowIsClickable?.getBoundingClientRect();
      return {
        top: toolbar.top - viewport.top,
        left: bar.contains(document.elementFromPoint(viewport.left + 8, y)),
        right: bar.contains(document.elementFromPoint(viewport.left + pane.clientWidth - 8, y)),
        row: Boolean(bounds && rowIsClickable.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2))),
      };
    });
    assert.ok(Math.abs(docked.top) <= 1 && docked.left && docked.right && docked.row,
      `Results bar must dock flush without blocking the next row (${label}): ${JSON.stringify(docked)}`);
    await page.screenshot({ path: `test-results/session-import-docked-${label}.png`, animations: 'disabled' });
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 900));
  await page.locator('.settings-content:has(.migration-settings)').evaluate(pane => { pane.scrollTop = 0; });
  const chosenTitle = await page.locator('.import-candidate-title strong').first().innerText();
  await page.locator('.import-candidate-preview').first().click();
  await page.locator('.import-candidate input[type=checkbox]').first().check();
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  assert.equal(await page.locator('.import-candidate').count(), 4);
  assert.equal(await page.locator('.import-page-number').innerText(), '2 / 2');
  assert.match(await page.locator('.import-selection').innerText(), /已选 1 \/ 100/);
  assert.match(await page.locator('.import-selection').innerText(), /含其他页或筛选外 1 个/);
  assert.equal(await page.getByRole('button', { name: '下一页', exact: true }).isEnabled(), false);
  await page.getByRole('textbox', { name: '搜索来源会话', exact: true }).fill(chosenTitle);
  assert.equal(await page.getByRole('navigation', { name: '会话分页' }).count(), 0);
  assert.equal(await page.locator('.import-candidate').count(), 1);
  assert.equal(await page.locator('.import-candidate input[type=checkbox]').isChecked(), true);
  await page.getByRole('textbox', { name: '搜索来源会话', exact: true }).fill('no-matching-session');
  assert.equal(await page.locator('.import-candidate').count(), 0);
  assert.equal(await page.getByRole('button', { name: '导入所选会话', exact: true }).isEnabled(), true);
  await page.getByRole('button', { name: '清空选择', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: '导入所选会话', exact: true }).count(), 0);
  await page.getByRole('textbox', { name: '搜索来源会话', exact: true }).fill('');
  await page.getByRole('button', { name: '选择全部匹配（24）', exact: true }).click();
  assert.match(await page.locator('.import-selection').innerText(), /已选 24 \/ 100/);
  await page.getByRole('checkbox', { name: '全选本页', exact: true }).uncheck();
  assert.match(await page.locator('.import-selection').innerText(), /已选 4 \/ 100/);
  await page.getByRole('checkbox', { name: '全选本页', exact: true }).check();
  assert.match(await page.locator('.import-selection').innerText(), /已选 24 \/ 100/);
  await page.getByRole('button', { name: '导入所选会话', exact: true }).click();
  await confirmation.getByRole('checkbox').uncheck();
  await confirmation.getByRole('button', { name: '确认导入', exact: true }).click();
  const batch = page.locator('.import-job').filter({
    has: page.locator('header span').filter({ hasText: /^\s*24\s*\/\s*24\s*$/ }),
  });
  await batch.locator('header strong').filter({ hasText: '已结束' }).waitFor();
  assert.equal(await batch.locator('.import-job-trigger').getAttribute('aria-expanded'), 'false');
  await batch.locator('.import-job-trigger').click();
  await batch.locator('.import-job-results').waitFor();
  assert.ok(await batch.locator('.import-job-results').evaluate(element => element.clientHeight <= 280 && element.scrollHeight > element.clientHeight));
  assert.equal(await batch.locator('li').count(), 24);
  assert.equal(await batch.locator('.import-error').count(), 0);
  for (const text of await batch.locator('li').allTextContents()) assert.match(text, /已导入|已有相同副本/);
  const ungrouped = await page.evaluate(() => window.desktop.snapshot());
  assert.ok(!ungrouped.preferences.workspaces.includes(standaloneWorkspace), 'unchecked option never adds missing projects');
  assert.ok(ungrouped.sessions.some(session => session.cwd === standaloneWorkspace && session.independent));
  assert.ok(ungrouped.sessions.some(session => session.id === claudeResult.sessionId && session.workspacePath === claudeWorkspace),
    'unchecked option does not detach existing projects');
  // Explicitly reimporting an existing copy can repair grouping without rewriting its cwd/history.
  const repair = await page.evaluate(async ({ sourceRoot, claudeRoot, standaloneWorkspace, destination }) => {
    const scan = await window.desktop.importScan({ codexRoot: sourceRoot, claudeRoot });
    const candidate = scan.candidates.find(item => item.cwd === standaloneWorkspace);
    const preview = await window.desktop.importPreview(candidate.id);
    return window.desktop.importStart([{ candidateId: candidate.id, fingerprint: preview.fingerprint, cwd: destination }],
      { addProjects: true });
  }, { sourceRoot, claudeRoot, standaloneWorkspace, destination: fixture.workspace });
  let repaired;
  for (let attempt = 0; attempt < 100; attempt++) {
    repaired = (await page.evaluate(() => window.desktop.importJobs())).find(job => job.id === repair.id);
    if (repaired.status !== 'running') break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(repaired.results[0].status, 'skipped');
  const regrouped = await page.evaluate(() => window.desktop.snapshot());
  assert.ok(regrouped.preferences.workspaces.includes(standaloneWorkspace), 'repair uses the saved copy directory, not the new selection');
  assert.equal(regrouped.preferences.workspaces.filter(path => path === fixture.workspace).length, 1);
  // A saved copy may outlive its original directory. Skipping unavailable grouping
  // must not make the durable import journal unreadable.
  await rmdir(standaloneWorkspace);
  const unavailable = await page.evaluate(async destination => {
    const scan = await window.desktop.importScan({});
    const candidate = scan.candidates.find(item => item.sessionId === 'page-00');
    const preview = await window.desktop.importPreview(candidate.id);
    return window.desktop.importStart([{ candidateId: candidate.id, fingerprint: preview.fingerprint, cwd: destination }],
      { addProjects: true });
  }, fixture.workspace);
  let unavailableResult;
  for (let attempt = 0; attempt < 100; attempt++) {
    unavailableResult = (await page.evaluate(() => window.desktop.importJobs())).find(job => job.id === unavailable.id);
    if (unavailableResult.status !== 'running') break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(unavailableResult.results[0].status, 'skipped');
  assert.ok((await page.evaluate(() => window.desktop.importJobs())).length >= 5, 'unavailable saved directory cannot poison later history queries');
  assert.deepEqual(errors, []);
  console.log('Session migration passed: isolated scan, optional preview, immutable import, duplicate protection, native history/model/usage, themes, narrow layout, durable relaunch, pagination and bulk import with automatic snapshots.');
} catch (error) {
  console.error(error);
  const page = (await app.windows())[0];
  if (page) {
    await page.screenshot({ path: 'test-results/session-import-failure.png' }).catch(() => {});
    console.error(await page.locator('.session-import-settings:visible').innerText().catch(() => 'Migration view not mounted'));
  }
  throw error;
} finally {
  try { await closeDesktopFixture(app); }
  finally { await fixture.close(); }
}
