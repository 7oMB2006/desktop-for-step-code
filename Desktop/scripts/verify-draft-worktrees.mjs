import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, open, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { submitColdSessionFixture, waitForSessionFixtureSnapshot } from './session-fixture.mjs';
import { mkdtemp, retainTestProfile } from './test-profile.mjs';

const exec = promisify(execFile);
const scratch = await realpath(await mkdtemp(join(tmpdir(), 'step-draft-worktrees-')));
const profile = join(scratch, 'profile');
const project = join(scratch, 'Project checkout');
const existing = join(scratch, 'Existing checkout');
const runtime = join(profile, 'step-runtime');
const prefs = join(profile, 'preferences.json');
const existingBranch = 'existing-fixture';
const baseBranch = 'alternate-base';
const existingPrompt = 'DRAFT_EXISTING_WORKTREE_FIXTURE';
const basePrompt = 'DRAFT_ALTERNATE_BASE_FIXTURE';
const replies = new Map([[existingPrompt, 'Existing worktree fixture finished.'], [basePrompt, 'Alternate base fixture finished.']]);
const received = new Map();
await mkdir(project);
await mkdir(join(runtime, 'agent'), { recursive: true });
await mkdir(join(runtime, 'sessions'), { recursive: true });
const pathEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(?:path|pathext|systemroot|systemdrive|windir|comspec|tmp|tmpdir|temp)$/iu.test(key)));
const gitEnv = { ...pathEnv, HOME: scratch, USERPROFILE: scratch, GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: join(scratch, 'empty-git-config'), GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' };
const git = async (cwd, ...args) => (await exec('git',
  ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${join(scratch, 'no-hooks')}`, '-C', cwd, ...args],
  { env: gitEnv, windowsHide: true })).stdout;
const head = async (cwd, ref = 'HEAD') => (await git(cwd, 'rev-parse', '--verify', `${ref}^{commit}`)).trim();
const branch = async cwd => (await git(cwd, 'symbolic-ref', '--short', 'HEAD')).trim();
const localStatus = cwd => git(cwd, 'status', '--porcelain=v1', '--untracked-files=all');
await git(project, 'init', '-b', 'main');
await git(project, 'config', 'user.name', 'Draft worktree fixture');
await git(project, 'config', 'user.email', 'fixture@example.invalid');
await git(project, 'config', 'commit.gpgsign', 'false');
await git(project, 'config', 'core.autocrlf', 'false');
await writeFile(join(project, 'baseline.txt'), 'root\n');
await writeFile(join(project, 'existing-change.txt'), 'committed\n');
const template = join('.github', 'pull_request_template.md');
await mkdir(join(project, '.github'));
await writeFile(join(project, template), 'Existing checkout template\n');
await git(project, 'add', '--', '.');
await git(project, 'commit', '-m', 'root baseline');
await git(project, 'branch', existingBranch);
await git(project, 'switch', '-c', baseBranch);
await writeFile(join(project, template), 'Managed checkout template\n');
await writeFile(join(project, 'baseline.txt'), 'alternate committed baseline\n');
await git(project, 'commit', '-am', 'alternate baseline');
await git(project, 'switch', 'main');
await writeFile(join(project, template), 'Primary checkout template\n');
await writeFile(join(project, 'baseline.txt'), 'main committed baseline\n');
await git(project, 'commit', '-am', 'main baseline');
await git(project, 'worktree', 'add', existing, existingBranch);
await writeFile(join(project, 'main-only.txt'), 'main only, uncommitted\n');
await writeFile(join(existing, 'existing-change.txt'), 'existing dirty tracked content\n');
await writeFile(join(existing, 'existing-only.txt'), 'existing untracked content\n');
const mainHead = await head(project);
const baseHead = await head(project, baseBranch);
const existingHead = await head(existing);
assert.equal(new Set([mainHead, baseHead, existingHead]).size, 3);
const gitState = async () => ({
  worktrees: await git(project, 'worktree', 'list', '--porcelain'),
  refs: await git(project, 'for-each-ref', '--format=%(refname) %(objectname)'),
  mainStatus: await localStatus(project), existingStatus: await localStatus(existing),
  mainContent: await readFile(join(project, 'main-only.txt'), 'utf8'),
  existingTracked: await readFile(join(existing, 'existing-change.txt'), 'utf8'),
  existingUntracked: await readFile(join(existing, 'existing-only.txt'), 'utf8'),
});
const before = await gitState();

const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({
  id: 'draft-worktree-fixture', object: 'chat.completion.chunk', model: 'fixture', created: 1,
  choices: [{ index: 0, delta, finish_reason }],
})}\n\n`;
const server = createServer(async (request, response) => {
  try {
    if (request.url === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ object: 'list', data: [{ id: 'fixture', object: 'model' }] }));
      return;
    }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end();
      return;
    }
    let body = '';
    for await (const part of request) body += part;
    const messages = JSON.parse(body).messages;
    const prompt = [...replies.keys()].find(value => messages.some(message =>
      message.role === 'user' && JSON.stringify(message.content).includes(value)));
    if (prompt) received.set(prompt, (received.get(prompt) ?? 0) + 1);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(chunk({ role: 'assistant', content: prompt ? replies.get(prompt) : 'Fixture background request.' })
      + chunk({}, 'stop') + 'data: [DONE]\n\n');
  } catch {
    if (!response.headersSent) response.writeHead(400);
    response.end();
  }
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
let app;
let phase = 'fixture startup';
try {
  await writeFile(join(runtime, 'agent', 'trust.json'), JSON.stringify({ [project]: true }));
  await writeFile(prefs, JSON.stringify({
    theme: 'light', language: 'zh', workspace: project, workspaces: [project], autoGenerateSessionTitles: false,
  }));
  await writeFile(join(runtime, 'config.toml'),
    'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "ask"\n[telemetry]\nenabled = false\n'
    + '[mcp_servers.steppage__steppage]\nenabled = false\n');
  await writeFile(join(runtime, 'models.json'), JSON.stringify({
    providers: { fixture: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions',
      apiKey: 'local-test-only', models: [{ id: 'fixture', name: 'Draft fixture model', contextWindow: 32768, maxTokens: 2048 }] } },
  }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:DESKTOP_|DFSC_|STEP|PI_|AI_AGENT|ELECTRON_|NODE_|GIT_|(?:HTTP|HTTPS|ALL|NO)_PROXY$)/iu.test(key)
    && !/(?:API_KEY|TOKEN|SECRET|PASSWORD|COOKIE|PRIVATE_KEY)$/iu.test(key)));
  Object.assign(env, { DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' });
  if (process.platform === 'win32') env.DESKTOP_STEPPAGE_BUNDLE = join(scratch, 'no-personal-steppage.mjs');
  const executablePath = process.env.DESKTOP_VERIFY_EXE;
  const launch = () => launchDesktopAcceptance(electron, {
    ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : [resolve('.')]), '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding', '--disable-background-networking',
      '--disable-features=CalculateNativeWinOcclusion', '--proxy-server=http://127.0.0.1:9'],
    env, timeout: 60000,
  }, { controller: { DESKTOP_ACCEPTANCE_MODE: 'background' } });
  app = await launch();
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await page.locator('nav.right-tool-rail').waitFor({ state: 'attached', timeout: 60000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => { HTMLMediaElement.prototype.play = () => Promise.resolve(); });
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setSize(1500, 950);
    window.webContents.setBackgroundThrottling(false);
  });
  const hidden = async () => assert.deepEqual(await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().filter(window => window.isVisible() || window.isFocused()).map(window => window.id)), []);
  await hidden();
  const state = (predicate, label) => waitForSessionFixtureSnapshot(page, predicate, label, 60000);
  const snapshot = () => page.evaluate(() => window.desktop.snapshot());
  const mode = page.locator('.composer-workspace-mode');
  const choose = name => page.getByRole('menuitemradio', { name, exact: true }).click();
  const input = page.locator('.composer > .composer-input');
  const panel = page.locator('.git-workbench-panel');
  const gitRail = page.locator('button[aria-controls="git-panel"]');
  const openWorkbench = async (cwd, ref, sha, expectedFiles = []) => {
    if (await gitRail.getAttribute('aria-pressed') !== 'true') await gitRail.click();
    const location = panel.locator('.git-workbench-location[aria-controls]');
    await location.getByText(ref, { exact: true }).waitFor();
    if (await location.getAttribute('aria-expanded') !== 'true') await location.click();
    const facts = panel.locator('.git-workbench-location-facts');
    await facts.getByText(cwd, { exact: true }).waitFor();
    await facts.getByText(sha, { exact: true }).waitFor();
    const files = panel.locator('.git-workbench-file-trigger');
    const label = file => `\u9884\u89c8\u5dee\u5f02 ${file}`;
    for (const file of expectedFiles) await panel.getByRole('button', { name: label(file), exact: true }).waitFor();
    assert.deepEqual((await files.evaluateAll(items => items.map(item => item.getAttribute('aria-label')))).sort(),
      expectedFiles.map(label).sort());
  };
  const draftReady = await state(value => value.draftId && !value.runtimeId && value.projectPath === project
    && value.state?.model?.id === 'fixture', 'a ready project draft with its loopback model');
  const send = async prompt => {
    await input.fill(prompt);
    await submitColdSessionFixture(page, () => input.press('Enter'), 60000);
    await page.getByText(replies.get(prompt), { exact: true }).first().waitFor({ timeout: 20000 }).catch(async error => {
      console.error('Fixture request count:', received.get(prompt) ?? 0, (await page.locator('body').innerText()).slice(-650));
      throw error;
    });
    const result = await state(value => value.runtimeId && value.state?.sessionId && !value.state.isStreaming
      && !value.draftId && value.sessions.some(session => session.id === value.state.sessionId),
    'a completed, catalogued first message');
    assert.equal(received.get(prompt), 1, 'the loopback model received exactly one matching prompt');
    await page.locator('.composer-workspace').waitFor({ state: 'detached' });
    return result;
  };
  const assertOwner = async (value, cwd) => {
    assert.equal(value.preferences.workspace, cwd);
    assert.equal(value.projectPath, project);
    assert.deepEqual(value.preferences.workspaces, [project], 'linked checkout was not registered as a project');
    const catalog = value.sessions.find(session => session.id === value.state.sessionId);
    assert.equal(catalog.cwd, cwd);
    assert.equal(catalog.workspacePath, project);
    const persisted = JSON.parse(await readFile(prefs, 'utf8'));
    assert.equal(persisted.workspace, project, 'the next project draft still opens the primary workspace');
    assert.deepEqual(persisted.workspaces, [project]);
  };

  // Only the GitHub service is simulated; Git, session ownership and template reads use the actual checkout.
  const checkDraftPR = async (value, ref, sha, expectedTemplate) => {
    await app.evaluate(({ ipcMain, BrowserWindow }, expected) => {
      ipcMain.removeHandler('desktop-github');
      ipcMain.handle('desktop-github', (_event, method, input) => {
        const scope = method === 'githubStatus' ? input : input?.scope ?? input;
        if (scope && (scope.workspace !== expected.project || scope.sessionId !== expected.id))
          throw Error('Unexpected GitHub scope');
        if (method === 'githubStatus') return {
          installed: true, enabled: true, connections: [{ id: 'fixture', login: 'fixture', revision: '1' }],
          selectedId: 'fixture', sessionConnectionId: 'fixture', repository: 'fixture/project',
          remotes: [{ name: 'origin', repository: 'fixture/project' }], branch: expected.ref, headSha: expected.sha,
        };
        if (method === 'githubReceipts') return [];
        if (method === 'githubRead') return { items: [], complete: true };
        throw Error('No GitHub writes allowed');
      });
      BrowserWindow.getAllWindows()[0].webContents.send('runtime-event', { type: 'desktop_plugin_catalog_changed' });
    }, { project, id: value.state.sessionId, ref, sha });
    await panel.getByRole('button', { name: '分支与同步', exact: true }).click();
    await panel.getByRole('button', { name: '新建草稿 PR', exact: true }).click();
    const dialog = page.locator('.github-workspace');
    await dialog.getByLabel('已推送的来源分支', { exact: true }).waitFor();
    assert.equal(await dialog.getByLabel('已推送的来源分支', { exact: true }).inputValue(), ref);
    assert.equal(await dialog.getByLabel('已推送的来源提交 SHA', { exact: true }).inputValue(), sha);
    await dialog.getByText(/仓库模板来源/).waitFor();
    assert.equal((await dialog.locator('textarea:visible').inputValue()).trim(), expectedTemplate);
    await dialog.getByRole('button', { name: '关闭 GitHub 工作区' }).click();
    await panel.getByRole('button', { name: '工作区', exact: true }).click();
  };
  phase = 'selecting the dirty ordinary worktree without starting a runtime or writing Git';
  const spoof = () => page.evaluate(({ id, path }) => window.desktop.setDraftTaskWorkspace(id, false,
    { kind: 'existing', path, branch: 'main', identity: 'invalid' }), { id: draftReady.draftId, path: project });
  await assert.rejects(spoof, /Refresh the workspace choices/);
  await mode.click();
  await choose('\u5df2\u6709\u5de5\u4f5c\u6811');
  await page.getByRole('menuitemradio', { name: `${existingBranch} \u00b7 ${existing}`, exact: true }).waitFor();
  await assert.rejects(spoof, /Invalid workspace selection/);
  await choose(`${existingBranch} \u00b7 ${existing}`);
  await page.locator('.composer-workspace-target').getByText(existingBranch, { exact: true }).waitFor();
  const existingDraft = await snapshot();
  assert.equal(existingDraft.draftId, draftReady.draftId);
  assert.equal(existingDraft.runtimeId, undefined);
  assert.deepEqual(existingDraft.sessions, draftReady.sessions);
  assert.equal(received.size, 0);
  assert.deepEqual(await gitState(), before);

  phase = 'sending in the ordinary worktree and opening its session-scoped Git workbench';
  const ordinary = await send(existingPrompt);
  await assertOwner(ordinary, existing);
  assert.equal(ordinary.taskWorkspace, undefined, 'an existing checkout does not become a managed task');
  assert.equal(await branch(existing), existingBranch);
  assert.equal(await head(existing), existingHead);
  await openWorkbench(existing, existingBranch, existingHead, ['existing-change.txt', 'existing-only.txt']);
  await checkDraftPR(ordinary, existingBranch, existingHead, 'Existing checkout template');
  assert.deepEqual(await gitState(), before, 'launch and inspection preserved ordinary Git state');
  await gitRail.click();
  await panel.waitFor({ state: 'hidden' });

  phase = 'selecting a non-current local base without creating a worktree';
  const projectRow = page.getByRole('region', { name: project, exact: true });
  await projectRow.locator('.workspace-heading').hover();
  await projectRow.getByRole('button', { name: '\u5728 Project checkout \u65b0\u5efa\u4f1a\u8bdd', exact: true }).click();
  const newDraft = await state(value => value.draftId && !value.runtimeId && value.projectPath === project, 'a second project draft');
  await mode.click();
  await choose('\u72ec\u7acb\u5de5\u4f5c\u533a');
  const base = page.locator('.composer-workspace-base');
  await base.click();
  await choose(baseBranch);
  await base.getByText(baseBranch, { exact: true }).waitFor();
  const baseDraft = await snapshot();
  assert.equal(baseDraft.draftId, newDraft.draftId);
  assert.equal(baseDraft.runtimeId, undefined);
  assert.deepEqual(baseDraft.sessions.map(session => session.id), newDraft.sessions.map(session => session.id));
  assert.equal(received.has(basePrompt), false);
  assert.deepEqual(await gitState(), before);

  phase = 'sending in a newly managed worktree at the selected branch commit';
  const managed = await send(basePrompt);
  assert.ok(managed.taskWorkspace?.path && managed.taskWorkspace.branch);
  const { path: taskPath, branch: taskBranch } = managed.taskWorkspace;
  assert.equal(managed.taskWorkspace.project, project);
  await assertOwner(managed, taskPath);
  assert.notEqual(managed.state.sessionId, ordinary.state.sessionId);
  assert.notEqual(taskPath, existing);
  assert.notEqual(taskPath, project);
  assert.notEqual(taskBranch, baseBranch);
  assert.equal(await branch(taskPath), taskBranch);
  assert.equal(await head(taskPath), baseHead);
  assert.equal(await readFile(join(taskPath, 'baseline.txt'), 'utf8'), 'alternate committed baseline\n');
  assert.equal(await localStatus(taskPath), '');
  await openWorkbench(taskPath, taskBranch, baseHead);
  await checkDraftPR(managed, taskBranch, baseHead, 'Managed checkout template');
  const after = await gitState();
  assert.equal(after.worktrees.match(/^worktree /gmu)?.length, before.worktrees.match(/^worktree /gmu)?.length + 1);
  assert.ok(before.refs.trim().split(/\r?\n/u).every(line => after.refs.trim().split(/\r?\n/u).includes(line)));
  assert.equal(await branch(project), 'main');
  assert.equal(await head(project), mainHead);
  assert.equal(await head(project, baseBranch), baseHead);
  assert.equal(await branch(existing), existingBranch);
  assert.equal(await head(existing), existingHead);
  for (const key of ['mainStatus', 'existingStatus', 'mainContent', 'existingTracked', 'existingUntracked'])
    assert.equal(after[key], before[key], key);
  await hidden();
  phase = 'restoring the ordinary checkout after restarting the application';
  await closeDesktopFixtureAndWait(app);
  app = undefined;
  app = await launch();
  const reopened = await app.firstWindow();
  await hidden();
  await reopened.locator('nav.right-tool-rail').waitFor({ state: 'attached', timeout: 60000 });
  const id = ordinary.state.sessionId;
  await waitForSessionFixtureSnapshot(reopened, value => value.sessions.some(session => session.id === id), 'restored catalog', 60000);
  await reopened.locator(`.session-row[data-reorder-id="${id}"] > button`).first().click();
  await reopened.getByText(replies.get(existingPrompt), { exact: true }).first().waitFor({ timeout: 60000 });
  const restored = await waitForSessionFixtureSnapshot(reopened, value => value.runtimeId && value.state?.sessionId === id
    && value.status === 'connected', 'restored worktree session', 60000);
  await assertOwner(restored, existing);
  await reopened.locator('.composer-workspace').waitFor({ state: 'detached' });
  assert.deepEqual(await gitState(), after);
  phase = 'rejecting a redirected checkout while the original session stays open';
  const registration = join(existing, '.git');
  const original = await readFile(registration);
  const status = () => reopened.evaluate(runtimeId => window.desktop.repositoryStatus({ kind: 'session', runtimeId }), restored.runtimeId);
  assert.equal((await status()).state, 'ready');
  // Windows Git marks .git hidden; open the existing file without O_CREAT.
  const replaceRegistration = async bytes => {
    const handle = await open(registration, 'r+');
    try {
      await handle.truncate(0);
      await handle.writeFile(bytes);
    } finally { await handle.close(); }
  };
  try {
    await replaceRegistration(`gitdir: ${join(project, '.git')}\n`);
    await assert.rejects(status(), /worktree|checkout/i);
  } finally {
    await replaceRegistration(original);
  }
  assert.equal((await status()).state, 'ready');
  await hidden();
  console.log('Draft worktrees passed: validated choices, existing dirty checkout, explicit alternate base, project ownership, session-scoped Git, hidden isolated model exchange and restart.');
} catch (error) {
  console.error(`Draft worktree acceptance failed during ${phase}`);
  throw error;
} finally {
  try {
    if (app) await closeDesktopFixtureAndWait(app);
  } catch (error) {
    retainTestProfile(scratch);
    throw error;
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
