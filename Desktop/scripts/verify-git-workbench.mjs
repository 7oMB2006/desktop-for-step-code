import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { mkdtemp } from './test-profile.mjs';

const exec = promisify(execFile);
const profile = await realpath(await mkdtemp(join(tmpdir(), 'step-git-workbench-')));
const projectId = join(profile, 'Workspace Git');
const project = join(profile, 'Primary Git source');
const parallel = join(profile, 'Parallel Git');
const unregistered = join(profile, 'Unregistered repo');
const remote = join(profile, 'Local remote.git');
const upstreamCheckout = join(profile, 'Upstream checkout');
const path = 'docs/说明 文档.md';
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))),
  DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(profile, 'gitconfig'), GIT_TERMINAL_PROMPT: '0',
};
delete env.ELECTRON_RUN_AS_NODE;
const gitAt = async (cwd, ...args) => (await exec('git', ['-C', cwd, ...args], { env, windowsHide: true })).stdout.trim();
const git = (...args) => gitAt(project, ...args);
await mkdir(join(project, 'docs'), { recursive: true });
await mkdir(projectId);
await mkdir(unregistered);
await gitAt(profile, 'init', '--bare', remote);
await git('init', '-b', 'main');
await git('config', 'user.name', 'Workbench Fixture');
await git('config', 'user.email', 'fixture@example.invalid');
await git('config', 'commit.gpgsign', 'false');
await git('config', 'core.hooksPath', join(profile, 'no-hooks'));
await git('config', 'core.autocrlf', 'false');
await git('config', 'core.quotePath', 'false');
const lines = Array.from({ length: 32 }, (_, index) => `original line ${index + 1}`);
await writeFile(join(project, path), lines.join('\n') + '\n');
await writeFile(join(project, 'previous.txt'), 'original contents\n');
await git('add', '--', '.');
await git('commit', '-m', 'fixture baseline');
const baseline = await git('rev-parse', 'HEAD');
await git('remote', 'add', 'origin', remote);
await git('push', '-u', 'origin', 'main');
await git('worktree', 'add', '-b', 'parallel', parallel, 'main');
const changed = [...lines];
changed[2] = 'first workspace change';
changed[26] = 'second workspace change';
await writeFile(join(project, path), changed.join('\n') + '\n');
await writeFile(join(project, 'previous.txt'), 'pre-existing staged contents\n');
await git('add', '--', 'previous.txt');
await writeFile(join(project, 'untracked.txt'), 'untracked workspace file\n');
await writeFile(join(parallel, 'parallel-only.txt'), 'parallel worktree file\n');
const projectKey = process.platform === 'win32' ? projectId.replaceAll('\\', '/').toLowerCase() : projectId;
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  theme: 'light', language: 'en', workspace: projectId, workspaces: [projectId, parallel],
  workspaceSourceFolders: { [projectKey]: { primary: project, additional: [] } },
}));
await mkdir('test-results', { recursive: true });

const executablePath = process.env.DESKTOP_VERIFY_EXE;
let app;
let page;
let phase = 'workbench launch';
const checks = [];
const errors = [];
try {
  app = await launchDesktopAcceptance(electron, { ...(executablePath ? { executablePath } : { args: [resolve('.')] }), env, timeout: 60000 });
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow, dialog }) => {
    const main = BrowserWindow.getAllWindows()[0];
    if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') {
      main.setOpacity(0);
      main.setIgnoreMouseEvents(true);
      main.showInactive();
    }
    main.setSize(1380, 870);
    globalThis.gitFixture = { calls: [], mode: 'cancel', finish: null };
    dialog.showMessageBox = async (...args) => {
      const options = args.at(-1);
      const fixture = globalThis.gitFixture;
      fixture.calls.push({ title: options.title, buttons: options.buttons, defaultId: options.defaultId, cancelId: options.cancelId });
      if (fixture.mode === 'hold') return new Promise(done => {
        fixture.finish = (approve = true) => {
          fixture.finish = null;
          done({ response: approve ? options.buttons.findIndex((_, index) => index !== options.cancelId) : options.cancelId });
        };
      });
      return { response: fixture.mode === 'cancel' ? options.cancelId : options.buttons.findIndex((_, index) => index !== options.cancelId) };
    };
  });
  await page.getByText('Step Code connected', { exact: true }).waitFor({ timeout: 60000 });
  const panel = page.getByRole('complementary', { name: 'Git workbench', exact: true });
  const ready = () => page.waitForFunction(() => {
    const button = document.querySelector('#git-panel [aria-label="Refresh Git status"]');
    return button && !button.disabled;
  });
  const rail = page.locator('button[aria-controls="git-panel"]');
  const open = async title => {
    const projectRow = page.getByRole('region', { name: title === 'Workspace Git' ? projectId : parallel, exact: true });
    assert.equal(await projectRow.locator('.workspace-git-button').count(), 0);
    if (title === 'Workspace Git') {
      if (await rail.getAttribute('aria-pressed') === 'true') {
        await rail.click();
        await panel.waitFor({ state: 'hidden' });
      }
      await rail.click();
    } else {
      const heading = projectRow.locator('.workspace-heading');
      await heading.hover();
      await heading.getByRole('button', { name: 'More actions', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Open Git workbench', exact: true }).click();
    }
    await panel.waitFor();
    await ready();
  };
  const group = label => panel.getByRole('region', { name: label, exact: true });
  const success = () => panel.getByText('Git operation completed.', { exact: true }).waitFor();
  const nativeMode = mode => app.evaluate((_, mode) => { globalThis.gitFixture.mode = mode; }, mode);
  const preparedDialog = page.getByRole('dialog', { name: 'Commit preview', exact: true });
  const submit = message => panel.getByRole('textbox', { name: 'Commit message', exact: true }).fill(message);
  const preview = () => panel.getByRole('button', { name: 'Preview commit', exact: true }).click();
  const commit = () => preparedDialog.getByRole('button', { name: 'Commit all staged files', exact: true }).click();

  phase = 'normal project entry and separate worktrees';
  const hint = page.locator('.app-tooltip.session-tip[role="tooltip"]:popover-open');
  const checkHint = async (path, branch, changes) => {
    const tip = hint.filter({ hasText: path });
    await tip.locator('.project-tip-git').filter({ hasText: changes }).waitFor({ timeout: 15000 });
    assert.equal(await tip.locator('bdi').innerText(), branch);
    await tip.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
    const box = await tip.boundingBox();
    const sidebar = await page.locator('.sidebar').first().boundingBox();
    assert.ok(Math.abs(box.x - sidebar.x - sidebar.width - 6) < 1);
  };
  const projectName = path => page.getByRole('region', { name: path, exact: true }).locator('.workspace-toggle');
  await projectName(projectId).hover();
  await checkHint(projectId, 'main', '3 files changed');
  await projectName(parallel).hover();
  await checkHint(parallel, 'parallel', '1 file changed');
  await page.mouse.move(0, 0);
  await hint.waitFor({ state: 'hidden' });
  await projectName(projectId).focus();
  await checkHint(projectId, 'main', '3 files changed');
  checks.push('project hover and keyboard focus show the matching path, branch and changed file count');
  await open('Workspace Git');
  await group('Untracked').getByRole('button', { name: 'Preview diff untracked.txt', exact: true }).waitFor();
  assert.match(await rail.getAttribute('data-tooltip'), /main.*3 files changed/);
  const location = panel.locator('.git-workbench-location[aria-controls]');
  const facts = panel.locator('.git-workbench-location-facts');
  assert.equal(await facts.isVisible(), false);
  await location.click();
  await facts.getByText(project, { exact: true }).waitFor();
  await facts.getByText(await git('rev-parse', 'HEAD'), { exact: true }).waitFor();
  await location.click();
  await facts.waitFor({ state: 'hidden' });
  assert.equal(await panel.getByText('parallel-only.txt', { exact: true }).count(), 0);
  await open('Parallel Git');
  await group('Untracked').getByRole('button', { name: 'Preview diff parallel-only.txt', exact: true }).waitFor();
  assert.equal(await panel.getByText('untracked.txt', { exact: true }).count(), 0);
  await open('Workspace Git');
  await assert.rejects(page.evaluate(path => window.desktop.repositoryStatus({ kind: 'project', path }), unregistered));
  await assert.rejects(page.evaluate(path => window.desktop.repositoryStatus({ kind: 'project', path }), project));
  checks.push('the registered project opens its configured primary checkout without registering its raw path; linked worktrees keep independent files and index');

  phase = 'safe hunk staging and unstaging';
  await group('Unstaged').getByRole('button', { name: `Preview diff ${path}`, exact: true }).click();
  await panel.getByRole('button', { name: 'Stage hunk 1', exact: true }).click();
  await success();
  await ready();
  assert.match(await git('diff', '--cached', '--', path), /first workspace change/);
  assert.doesNotMatch(await git('diff', '--cached', '--', path), /second workspace change/);
  assert.match(await git('diff', '--', path), /second workspace change/);
  const stagedFile = group('Staged').getByRole('button', { name: `Preview diff ${path}`, exact: true });
  await stagedFile.click();
  await panel.getByRole('button', { name: 'Unstage hunk 1', exact: true }).click();
  await success();
  await ready();
  assert.equal(await git('diff', '--cached', '--', path), '');
  assert.match(await git('diff', '--', path), /first workspace change/);
  await group('Unstaged').getByRole('button', { name: `Stage ${path}`, exact: true }).click();
  await success();
  await ready();
  assert.match(await git('diff', '--cached', '--', path), /second workspace change/);
  checks.push('staging and unstaging an approved text block touches only that block; whole-file staging preserves the other staged file');

  phase = 'frozen commit preview and default cancellation';
  await submit('Git fixture commit');
  await panel.getByRole('button', { name: 'Branches & sync', exact: true }).click();
  await panel.getByRole('button', { name: 'Workspace', exact: true }).click();
  assert.equal(await panel.getByRole('textbox', { name: 'Commit message', exact: true }).inputValue(), 'Git fixture commit');
  const cancelledTree = await git('write-tree');
  await preview();
  await preparedDialog.getByText('Committer', { exact: true }).waitFor();
  assert.equal(await preparedDialog.getByText('Workbench Fixture <fixture@example.invalid>', { exact: true }).count(), 2);
  await preparedDialog.getByText(cancelledTree, { exact: true }).waitFor();
  await preparedDialog.getByRole('button', { name: /previous\.txt/ }).click();
  await preparedDialog.locator('.turn-diff-table').getByText('pre-existing staged contents', { exact: true }).waitFor();
  assert.match(await preparedDialog.innerText(), /commit all 2 staged files/i);
  const dialogCount = await app.evaluate(() => globalThis.gitFixture.calls.length);
  await commit();
  await panel.getByText('Git operation cancelled.', { exact: true }).waitFor();
  await ready();
  const confirmation = await app.evaluate(() => globalThis.gitFixture.calls.at(-1));
  assert.equal(await app.evaluate(() => globalThis.gitFixture.calls.length), dialogCount + 1);
  assert.equal(confirmation.defaultId, confirmation.cancelId);
  assert.ok(confirmation.buttons[confirmation.cancelId]);
  assert.equal(await git('rev-parse', 'HEAD'), baseline);
  assert.equal(await git('write-tree'), cancelledTree);

  phase = 'external index change during native approval';
  await nativeMode('hold');
  await preview();
  await preparedDialog.waitFor();
  await commit();
  const deadline = Date.now() + 10000;
  while (!(await app.evaluate(() => Boolean(globalThis.gitFixture.finish)))) {
    if (Date.now() >= deadline) assert.fail('Git commit did not request native approval');
    await new Promise(done => setTimeout(done, 40));
  }
  await writeFile(join(project, 'previous.txt'), 'new staging during approval\n');
  await git('add', '--', 'previous.txt');
  await app.evaluate(() => globalThis.gitFixture.finish());
  await panel.getByRole('alert').waitFor();
  await ready();
  assert.equal(await git('rev-parse', 'HEAD'), baseline);
  assert.match(await git('diff', '--cached', '--', 'previous.txt'), /new staging during approval/);
  checks.push('native cancel leaves HEAD and index intact; a concurrent index change makes the original approval stale');

  phase = 'commit the exact approved index';
  await nativeMode('approve');
  const approvedTree = await git('write-tree');
  await preview();
  await preparedDialog.getByText(approvedTree, { exact: true }).waitFor();
  await commit();
  await panel.getByText('Committed', { exact: false }).waitFor();
  await ready();
  const head = await git('rev-parse', 'HEAD');
  assert.notEqual(head, baseline);
  assert.equal(await git('rev-parse', 'HEAD^{tree}'), approvedTree);
  assert.equal(await git('show', '-s', '--format=%s', 'HEAD'), 'Git fixture commit');
  assert.equal((await readFile(join(project, 'untracked.txt'), 'utf8')).trim(), 'untracked workspace file');
  assert.equal(await gitAt(parallel, 'rev-parse', 'HEAD'), baseline);
  assert.equal(await gitAt(parallel, 'diff', '--cached'), '');
  checks.push('HEAD tree matches the reviewed index; other worktree and untracked contents survive the commit');

  phase = 'branch and local remote operations';
  await panel.getByRole('button', { name: 'Branches & sync', exact: true }).click();
  const worktrees = panel.locator('.git-workbench-worktrees');
  const projectWorktree = worktrees.getByRole('listitem').filter({ has: page.getByText(project, { exact: true }) });
  await projectWorktree.getByText('Current', { exact: true }).waitFor();
  assert.equal(await worktrees.getByText('Current', { exact: true }).count(), 1);
  const rows = await panel.locator('.git-workbench-form.git-workbench-inline-form').evaluateAll(forms => forms.map(form => {
    const field = form.querySelector('input,select').getBoundingClientRect();
    const action = form.querySelector('button[type=submit]').getBoundingClientRect();
    return [field.top - action.top, field.bottom - action.bottom];
  }));
  assert.equal(rows.length, 2);
  assert.ok(rows.flat().every(offset => Math.abs(offset) <= 1), JSON.stringify(rows));
  await panel.getByRole('combobox', { name: 'Branch to switch to', exact: true }).selectOption('parallel');
  await panel.getByText('This branch is already checked out in', { exact: false }).waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Switch branch', exact: true }).isDisabled(), true);
  await panel.getByRole('textbox', { name: 'New branch name', exact: true }).fill('fixture-topic');
  await panel.getByRole('button', { name: 'Create branch', exact: true }).click();
  await success();
  await ready();
  assert.equal(await git('rev-parse', 'refs/heads/fixture-topic'), head);
  assert.equal(await git('branch', '--show-current'), 'main');
  assert.equal(await panel.getByRole('textbox', { name: 'Destination branch for push', exact: true }).inputValue(), 'main');
  await panel.getByRole('button', { name: 'Push', exact: true }).click();
  await success();
  await ready();
  assert.equal(await gitAt(remote, 'rev-parse', 'refs/heads/main'), head);

  await gitAt(profile, 'clone', '--branch', 'main', remote, upstreamCheckout);
  const upstreamGit = (...args) => gitAt(upstreamCheckout, ...args);
  await upstreamGit('config', 'user.name', 'Upstream Fixture');
  await upstreamGit('config', 'user.email', 'fixture@example.invalid');
  await upstreamGit('config', 'commit.gpgsign', 'false');
  await writeFile(join(upstreamCheckout, 'upstream.txt'), 'Fast-forward target\n');
  await upstreamGit('add', '--', 'upstream.txt');
  await upstreamGit('commit', '-m', 'advance local upstream');
  await upstreamGit('push', 'origin', 'main');
  const upstreamHead = await upstreamGit('rev-parse', 'HEAD');
  await panel.getByRole('button', { name: 'Fetch', exact: true }).click();
  await success();
  await ready();
  assert.equal(await git('rev-parse', 'refs/remotes/origin/main'), upstreamHead);
  assert.equal(await git('rev-parse', 'HEAD'), head);
  await panel.getByRole('button', { name: 'Fast-forward pull', exact: true }).click();
  await success();
  await ready();
  assert.equal(await git('rev-parse', 'HEAD'), upstreamHead);
  assert.equal((await readFile(join(project, 'untracked.txt'), 'utf8')).trim(), 'untracked workspace file');
  await panel.getByRole('combobox', { name: 'Branch to switch to', exact: true }).selectOption('fixture-topic');
  await panel.getByRole('button', { name: 'Switch branch', exact: true }).click();
  await success();
  await ready();
  assert.equal(await git('branch', '--show-current'), 'fixture-topic');
  checks.push('branch creation and worktree occupancy, normal push, fetch, fast-forward pull, and branch switch operate on their explicit targets');

  phase = 'development graph selects exact commit and diff';
  await panel.getByRole('button', { name: 'History', exact: true }).click();
  const history = panel.getByRole('region', { name: 'Development history', exact: true });
  const graph = history.getByLabel('Browse development graph', { exact: true });
  const details = history.locator('.git-history-details');
  const checkoutHead = await git('rev-parse', 'HEAD');
  assert.equal(checkoutHead, head);
  assert.equal(await git('rev-parse', `${upstreamHead}^`), checkoutHead);
  const displayedHistory = await page.evaluate(workspace => window.desktop.repositoryGitHistory({ kind: 'project', path: workspace }), projectId);
  const upstreamPosition = displayedHistory.commits.findIndex(commit => commit.sha === upstreamHead);
  const checkoutPosition = displayedHistory.commits.findIndex(commit => commit.sha === checkoutHead);
  assert.ok(upstreamPosition >= 0 && checkoutPosition > upstreamPosition, 'the newer upstream commit must precede the checkout HEAD in the history response');
  await details.getByRole('heading', { name: 'Git fixture commit', exact: true }).waitFor();
  await details.locator(`code[title="${checkoutHead}"]`).waitFor();
  const initiallySelected = graph.getByRole('button', { pressed: true });
  await initiallySelected.getByText(checkoutHead.slice(0, 8), { exact: true }).waitFor();
  assert.ok(await graph.evaluate(el => {
    const bottom = el.getBoundingClientRect().top + el.clientHeight;
    return el.scrollHeight === el.clientHeight && [...el.querySelectorAll('.git-history-node')]
      .every(node => node.getBoundingClientRect().bottom <= bottom - 10);
  }), 'Graph labels must fit with breathing room and no vertical scrolling');
  const marker = await initiallySelected.locator('span').evaluate(node => {
    const style = getComputedStyle(node);
    return { border: style.borderTopStyle, stroke: style.borderTopColor, fill: style.backgroundColor };
  });
  assert.equal(marker.border, 'solid');
  assert.equal(marker.fill, marker.stroke, 'the selected commit must use a visible filled marker');

  const originalWidth = await graph.evaluate(el => {
    const width = el.style.width;
    el.style.width = '300px';
    el.scrollLeft = 0;
    return width;
  });
  await history.locator('.git-history-viewport[data-pannable]').waitFor();
  const box = await graph.boundingBox();
  const drag = async (from, to) => {
    await page.mouse.move(box.x + from, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + to, box.y + 10, { steps: 5 });
    await page.mouse.up();
    assert.equal(await graph.getAttribute('data-panning'), null);
    return graph.evaluate(el => el.scrollLeft);
  };
  assert.ok(await drag(180, 100) > 0);
  assert.equal(await drag(100, 180), 0);
  await initiallySelected.getByText(checkoutHead.slice(0, 8), { exact: true }).waitFor();
  await graph.evaluate((el, width) => { el.style.width = width; }, originalWidth);
  checks.push('dragging empty graph space pans both ways without changing the selected commit');

  const selectCommit = async (sha, subject) => {
    const node = graph.getByRole('button').filter({ has: page.getByText(sha.slice(0, 8), { exact: true }) });
    await node.click();
    assert.equal(await node.getAttribute('aria-pressed'), 'true');
    await details.getByRole('heading', { name: subject, exact: true }).waitFor();
    await details.locator(`code[title="${sha}"]`).waitFor();
  };
  await selectCommit(upstreamHead, 'advance local upstream');
  await selectCommit(checkoutHead, 'Git fixture commit');
  await details.getByText('Workbench Fixture', { exact: true }).waitFor();
  await details.getByRole('button', { name: /previous\.txt/ }).click();
  await details.locator('.turn-diff-table').getByText('new staging during approval', { exact: true }).waitFor();
  checks.push('the graph defaults to the real checkout HEAD before clicks, selects both commits by SHA, and opens the reviewed commit diff');
  phase = 'overlapping branches pan within the bounded graph';
  await panel.getByRole('button', { name: 'Branches & sync', exact: true }).click();
  const tree = await git('rev-parse', `${baseline}^{tree}`);
  for (let index = 0; index < 8; index++) {
    const tip = await git('commit-tree', tree, '-p', baseline, '-m', `Parallel topic ${index}`);
    await git('branch', `pan-${index}`, tip);
  }
  await panel.getByRole('button', { name: 'History', exact: true }).click();
  await graph.getByText('pan-7', { exact: true }).waitFor();
  await graph.scrollIntoViewIfNeeded();
  const tall = await graph.boundingBox();
  assert.ok(tall.height <= 438);
  const start = await graph.evaluate(el => {
    el.scrollTo(0, 0);
    return { overflow: el.scrollHeight - el.clientHeight, top: el.getBoundingClientRect().top };
  });
  assert.ok(start.overflow > 120);
  await page.mouse.move(tall.x + 180, tall.y + 10);
  await page.mouse.down();
  await page.mouse.move(tall.x + 100, tall.y - 110, { steps: 6 });
  await page.mouse.up();
  const moved = await graph.evaluate(el => [el.scrollLeft, el.scrollTop, el.getBoundingClientRect().top]);
  assert.deepEqual(moved, [80, 120, start.top]);
  await initiallySelected.getByText(checkoutHead.slice(0, 8), { exact: true }).waitFor();
  checks.push('overlapping branches pan diagonally without moving the panel or changing the selection');
  phase = 'one-time author and project GitHub identity';
  await panel.getByRole('button', { name: 'Workspace', exact: true }).click();
  await app.evaluate(({ BrowserWindow, ipcMain }) => {
    const connections = ['primary', 'second'].map(login => ({ id: login, login, label: login, revision: 'fixture',
      author: { name: login, email: `${login}@example.invalid` } }));
    let selectedId = 'primary';
    ipcMain.removeHandler('desktop-github');
    ipcMain.handle('desktop-github', (_event, method, input) => {
      if (method === 'githubStatus') return { installed: true, enabled: true, connections, remotes: [], selectedId, projectConnectionId: selectedId };
      if (method === 'githubSelect' && !input.scope.sessionId) { selectedId = input.connectionId; return; }
      throw Error('Unexpected identity action');
    });
    BrowserWindow.getAllWindows()[0].webContents.send('runtime-event', { type: 'desktop_plugin_catalog_changed' });
  });
  const identity = panel.locator('.git-identity');
  await identity.getByRole('button', { name: /@primary/ }).click({ timeout: 15000 });
  const select = identity.locator('select');
  await select.first().selectOption('second');
  await identity.getByRole('button', { name: /@second.*Next commit/ }).waitFor({ timeout: 5000 });
  await identity.getByText('@primary', { exact: true }).waitFor({ timeout: 5000 });
  await identity.getByText('second · second@example.invalid', { exact: true }).waitFor({ timeout: 5000 });
  await select.first().selectOption('');
  await select.last().selectOption('second');
  await identity.getByRole('button', { name: /@second.*Project/ }).waitFor({ timeout: 5000 });
  assert.equal(await select.first().inputValue(), '');
  checks.push('a one-time author leaves the API identity alone; the project selector changes the default');
  phase = 'lazy untracked folders';
  await mkdir(join(project, 'lazy folder', 'nested'), { recursive: true });
  await writeFile(join(project, 'lazy folder', 'nested', 'example.txt'), 'lazy file contents\n');
  await open('Workspace Git');
  const folder = group('Untracked').getByRole('button', { name: 'lazy folder/', exact: true });
  await folder.waitFor();
  const nested = group('Untracked').getByRole('button', { name: 'lazy folder/nested/', exact: true });
  assert.equal(await nested.count(), 0);
  await folder.click();
  await nested.click();
  await group('Untracked').getByRole('button', { name: 'Preview diff lazy folder/nested/example.txt', exact: true }).click();
  await group('Untracked').getByText('lazy file contents', { exact: true }).waitFor();
  await folder.click();
  assert.equal(await nested.count(), 0);
  checks.push('untracked folders expand by level and preserve individual file previews');

  phase = 'branch inventory survives failed status';
  await git('config', 'status.showUntrackedFiles', 'invalid-fixture-value');
  await panel.getByRole('button', { name: 'Refresh Git status' }).click();
  await panel.getByText('Could not read repository status. Try refreshing.', { exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Branches & sync', exact: true }).click();
  await projectWorktree.getByText('Current', { exact: true }).waitFor();
  assert.ok(await panel.getByRole('button', { name: 'Switch branch', exact: true }).isDisabled());
  checks.push('worktrees remain readable and branch writes stay disabled without status');
  assert.deepEqual(errors, []);
  await writeFile('test-results/git-workbench.json', JSON.stringify({ checks, errors, baseline, head }, null, 2));
  console.log(`Git workbench acceptance: ${checks.length} scenarios passed`);
} catch (error) {
  console.error(`Git workbench acceptance failed during ${phase}`);
  await page?.screenshot({ path: 'test-results/git-workbench-failure.png', animations: 'disabled', timeout: 3000 }).catch(() => {});
  throw error;
} finally {
  await app?.evaluate(() => {
    if (!globalThis.gitFixture) return;
    globalThis.gitFixture.mode = 'cancel';
    globalThis.gitFixture.finish?.(false);
  }).catch(() => {});
  await app?.close();
}
