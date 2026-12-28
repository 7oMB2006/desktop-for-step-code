import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { mkdtemp } from './test-profile.mjs';
import { verifyGitLabWorkspace } from './gitlab-workspace-fixture.mjs';

const profile = await realpath(await mkdtemp(join(tmpdir(), 'desktop-github-workspace-')));
const project = join(profile, 'Fixture GitHub project');
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const repository = 'fixture/example';
await mkdir(project);
const git = (...args) => execFileSync('git', ['-C', project, ...args], { windowsHide: true });
git('init', '--quiet', '--template=', '--initial-branch=main');
git('remote', 'add', 'origin', 'https://github.com/fixture/example.git');
git('remote', 'add', 'team', 'git@gitlab.com:fixture/group/example.git');
await mkdir('test-results', { recursive: true });
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  language: 'en', theme: 'light', workspaces: [project], workspace: project,
  git: { defaults: { prTitle: 'Track issue {{issue}}' }, projects: {} },
}));
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
let app, page;
let phase = 'launch';
const errors = [];
try {
  app = await launchDesktopAcceptance(electron, { ...(process.env.DESKTOP_VERIFY_EXE
    ? { executablePath: process.env.DESKTOP_VERIFY_EXE } : { args: [resolve('.')] }), env, timeout: 60000 });
  page = await app.firstWindow({ timeout: 30000 });
  page.setDefaultTimeout(30000);
  page.on('pageerror', error => errors.push(error.message));
  phase = 'unconfigured built-ins and real local remotes';
  const entry = page.locator('nav.right-tool-rail [aria-controls="git-panel"] + [aria-controls="collaboration-workspace"]');
  await entry.hover();
  await page.getByRole('tooltip').getByText('Code collaboration · GitHub / GitLab', { exact: true }).waitFor();
  await entry.click({ timeout: 90000 });
  assert.equal(await page.getByRole('button', { name: 'Code collaboration', exact: true }).count(), 1);
  assert.equal(await entry.getAttribute('aria-pressed'), 'true');
  await entry.locator('svg').waitFor();
  const remotes = page.getByRole('combobox', { name: 'Hosting remote' });
  await remotes.waitFor();
  assert.equal(await remotes.inputValue(), '');
  assert.equal(await remotes.locator('option').count(), 3);
  await remotes.selectOption({ label: 'GitLab · team · gitlab.com/fixture/group/example' });
  await entry.locator('.gitlab-mark').waitFor();
  await page.getByRole('button', { name: 'Open GitLab settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('switch', { name: 'Enable GitLab workspace', checked: false }).waitFor();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await settings.waitFor({ state: 'hidden' });
  await remotes.selectOption({ label: 'GitHub · origin · github.com/fixture/example' });
  await entry.locator('.github-mark').waitFor();
  await page.getByRole('button', { name: 'Enable GitHub in Integrations' }).waitFor();
  await page.getByRole('button', { name: 'Close GitHub workspace' }).click();
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Code collaboration');
  git('remote', 'remove', 'team');
  await app.evaluate(({ BrowserWindow, ipcMain }, { project, head, base, repository }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') {
      window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
    }
    window.setSize(1170, 850);
    const fixture = { installed: true, enabled: false, accounts: [], selected: undefined, calls: [], staged: null, receipts: [],
      requiredState: 'failed', includeMergeProof: true };
    globalThis.githubWorkspaceFixture = fixture;
    const issue = { number: 3, title: 'Fixture issue', body: '<script>fixture issue text</script>', state: 'open', author: 'fixture-one', url: `https://github.com/${repository}/issues/3` };
    const pull = { ...issue, number: 8, title: '重启后恢复会话的工作树选择', url: `https://github.com/${repository}/pull/8`, headSha: head, baseSha: base,
      headRef: 'fix/restore-worktree', baseRef: 'main', headRepository: repository, draft: false, merged: false, mergeableState: 'blocked' };
    const other = { ...pull, number: 7, title: '支持本地插件目录', headRef: 'feat/local-plugins', url: `https://github.com/${repository}/pull/7`,
      body: '## 本地插件目录\n\n支持从 **本机目录** 加载插件，保留原有的授权流程。\n\n- [x] 识别 `plugin.json`\n- [ ] 验证目录迁移\n\n| 来源 | 更新方式 |\n| --- | --- |\n| 本地 | 重新加载 |\n| 社区 | 检查更新 |\n\n<script>alert(1)</script>\n\n![](https://example.invalid/image) [外部地址](javascript:alert)' };
    const reviews = [
      { id: 1, author: 'lin', state: 'CHANGES_REQUESTED', body: '请补上 **目录不存在** 的情况。', commitSha: base, submittedAt: Date.UTC(2026, 11, 19, 3) },
      { id: 2, author: 'river', state: 'COMMENTED', body: '已验证 `plugin.json` 缺失时的提示。', commitSha: head, submittedAt: Date.UTC(2026, 11, 19, 6) },
      { id: 3, author: 'lin', state: 'APPROVED', body: '本地目录和社区来源都验证过了。', commitSha: head, submittedAt: Date.UTC(2026, 11, 19, 7) },
    ];
    const pulls = [pull, other, ...[
      { number: 6, title: '优化 Git 历史图的拖动体验', headRef: 'feat/git-graph', draft: true, mergeableState: 'draft' },
      { number: 5, title: '修复分支切换后的文件列表', headRef: 'fix/branch-files', state: 'closed', merged: true },
      { number: 4, title: '调整工作台默认宽度', headRef: 'ui/workbench-width', state: 'closed' },
    ].map(item => ({ ...pull, ...item, url: `https://github.com/${repository}/pull/${item.number}` }))];
    const run = { id: 5, name: 'Desktop CI', status: 'completed', conclusion: 'failure', attempt: 3 };
    const job = { id: 7, name: 'Exact fixture job', status: 'completed', conclusion: 'failure', runId: run.id, attempt: run.attempt, headSha: head,
      steps: [{ name: 'Fixture step', status: 'completed', conclusion: 'failure' }] };
    const release = { id: 12, tag: 'v1.0.0', title: 'Fixture release', body: 'Fixture release notes', draft: true, prerelease: false,
      url: `https://github.com/${repository}/releases/tag/v1.0.0`, targetSha: base, assets: [] };
    const list = items => ({ items, complete: true });
    const requiredChecks = () => ({
      state: fixture.requiredState, headSha: head, evaluatedSha: head,
      checks: fixture.requiredState === 'none' ? [] : [
        { name: 'TypeScript', integrationId: 21, state: 'passing' },
        { name: 'Plugin compatibility', integrationId: 21, state: 'passing' },
        { name: 'Windows build', integrationId: 21, state: fixture.requiredState },
      ],
      ...(fixture.requiredState === 'unverified' ? { reason: 'FORBIDDEN' } : {}),
    });
    const pushFixtureStatus = () => window.webContents.send('runtime-event', { type: 'desktop_plugin_catalog_changed' });
    ipcMain.removeHandler('desktop-github');
    ipcMain.handle('desktop-github', async (_event, method, input) => {
      fixture.calls.push({ method, input });
      if (method === 'githubAccess') return { login: 'fixture-one', fineGrained: true, mode: 'custom' };
      if (method === 'githubPublish') return 'succeeded';
      if (method === 'githubStatus') return {
        installed: fixture.installed, enabled: fixture.enabled, connections: fixture.accounts, globalConnectionId: fixture.global,
        ...(input?.workspace === project ? {
          selectedId: fixture.selected, projectConnectionId: fixture.selected, repository: fixture.noRemote ? undefined : repository,
          remotes: fixture.noRemote ? [] : [{ name: 'origin', repository, pushIdentity: 'ssh' }], branch: 'feature', headSha: head,
          author: { name: 'Fixture Git Author', email: 'fixture@example.invalid' },
        } : { remotes: [] }),
      };
      if (method === 'githubSetEnabled') { fixture.enabled = input; pushFixtureStatus(); return; }
      if (method === 'githubConnect') {
        const account = { id: 'fixture-connection', accountId: 4, login: 'fixture-one', label: input.label ?? 'Fixture account', revision: 'fixture-v1' };
        fixture.accounts = [account]; return account;
      }
      if (method === 'githubAuthor') {
        const account = fixture.accounts.find(item => item.id === input.id && item.revision === input.revision);
        if (!account) throw Error('unexpected author account');
        account.author = input.author;
        return;
      }
      if (method === 'githubSelect') {
        if (input.scope === 'global') fixture.global = input.connectionId;
        else fixture.selected = input.connectionId;
        return;
      }
      if (method === 'githubCreateRepository') return {
        status: 'succeeded', repository: 'fixture-one/new-repo', url: 'https://github.com/fixture-one/new-repo',
      };
      if (method === 'githubReceipts') return fixture.receipts;
      if (method === 'githubVerify') {
        const receipt = fixture.receipts.find(row => row.id === input.id);
        if (!receipt) throw Error('unexpected verification');
        const observed = { ...receipt, status: 'observed' };
        fixture.receipts = [observed]; return observed;
      }
      if (method === 'githubRead') {
        const query = input.query;
        if (input.scope.workspace !== project || fixture.selected !== 'fixture-connection') throw Error('unexpected repository/account');
        if (query.kind === 'issues') return list([issue]);
        if (query.kind === 'pulls') return list(pulls.filter(item => query.state === 'all' || item.state === query.state));
        const selected = pulls.find(item => item.number === query.number);
        if (query.kind === 'pull' && selected) return {
          pull: selected === pull && ['passing', 'none'].includes(fixture.requiredState) ? { ...selected, mergeableState: 'clean' } : selected,
          reviews: list(selected === other ? reviews : []), checks: list([
            ...['TypeScript', 'Plugin compatibility', 'Lint'].map((name, i) => ({ id: i + 3, name, status: 'completed', conclusion: 'success' })),
            { id: 1, name: 'macOS build', status: 'in_progress' },
            { id: 2, name: 'Windows build', status: 'completed', conclusion: 'failure' },
          ]), actions: list([run]),
          requiredChecks: requiredChecks(),
        };
        if (query.kind === 'jobs' && query.headSha === head && query.runId === run.id && query.attempt === run.attempt) return list([job]);
        if (query.kind === 'releases') return list([release]);
        if (query.kind === 'release' && query.releaseId === release.id) return release;
      }
      if (method === 'githubPrepare') {
        const target = input.mutation.kind === 'release-publish' ? release.tag : '#8';
        fixture.staged = { id: `${input.mutation.kind}-fixture`, target, kind: input.mutation.kind, account: 'fixture-one', repository,
          connectionLabel: fixture.accounts[0].label,
          ...(input.mutation.kind === 'release-publish' ? { releaseChannel: release.prerelease ? 'prerelease' : 'stable' } : {}),
          lines: [head], expiresAt: Date.now() + 60_000,
          ...(input.mutation.kind === 'pull-merge' && fixture.includeMergeProof ? { requiredChecks: requiredChecks() } : {}) };
        return fixture.staged;
      }
      if (method === 'githubConfirm' && input.id === fixture.staged?.id) {
        const { id, kind, target, account, repository } = fixture.staged;
        const outcome = { id, kind, target, account, repository, status: kind === 'release-publish' ? 'unknown' : 'cancelled' };
        fixture.staged = null;
        if (outcome.status === 'unknown') fixture.receipts = [outcome];
        return outcome;
      }
      throw Error(`unexpected GitHub fixture operation ${method}`);
    });
    pushFixtureStatus();
  }, { project, head, base, repository });

  phase = 'built-in settings and connection';
  await page.locator('.sidebar-settings').click();
  await settings.getByRole('button', { name: 'Integrations', exact: true }).click();
  await settings.getByRole('button', { name: 'GitHub', exact: true }).click();
  const enableWorkspace = { name: 'Enable GitHub workspace', exact: true };
  const workspaceSwitch = settings.getByRole('switch', { ...enableWorkspace, checked: false });
  assert.equal(await workspaceSwitch.evaluate(input => {
    const row = input.parentElement.getBoundingClientRect();
    const label = input.previousElementSibling.getBoundingClientRect();
    const toggle = input.getBoundingClientRect();
    return getComputedStyle(input).appearance === 'none' && toggle.width === 32 && toggle.height === 18 &&
      row.right - toggle.right === 5 && label.right < toggle.left &&
      Math.abs(label.top + label.height / 2 - (toggle.top + toggle.height / 2)) < 1;
  }), true, 'workspace switch is styled and aligned on the right of its label');
  await workspaceSwitch.press('Space');
  await settings.getByRole('switch', { ...enableWorkspace, checked: true }).waitFor();
  assert.deepEqual(await app.evaluate(() => {
    const { enabled, calls } = globalThis.githubWorkspaceFixture;
    return { enabled, writes: calls.filter(call => call.method === 'githubSetEnabled').map(call => call.input) };
  }), { enabled: true, writes: [true] });
  await settings.getByRole('button', { name: 'Browser (OAuth)', pressed: true }).waitFor();
  await settings.getByRole('button', { name: 'Development', pressed: true }).waitFor();
  await settings.getByRole('button', { name: 'Sign in with GitHub' }).waitFor();
  assert.equal(await settings.getByLabel('OAuth App client ID').count(), 0);
  assert.ok(await settings.getByRole('button', { name: 'Sign in with GitHub' }).isEnabled());
  await settings.getByRole('button', { name: 'GitHub CLI', exact: true }).click();
  await settings.getByLabel('GitHub username signed in to gh').fill('fixture-one');
  await settings.getByLabel('Account label (optional)', { exact: true }).fill('Work fixture');
  await settings.getByRole('button', { name: 'Connect GitHub' }).click();
  await settings.getByText('Verified and saved @fixture-one.').waitFor();
  const defaultAccount = settings.getByRole('combobox', { name: 'Global default account' });
  assert.equal(await defaultAccount.locator('option:checked').innerText(), 'Automatically use @fixture-one');
  await defaultAccount.selectOption('fixture-connection');
  await settings.locator('select:enabled option:checked[value="fixture-connection"]').waitFor({ state: 'attached' });
  await defaultAccount.selectOption('');
  await settings.locator('select:enabled option:checked[value=""]').filter({ hasText: 'Automatically use' }).waitFor({ state: 'attached' });
  await settings.getByRole('button', { name: 'Check access' }).click();
  await settings.getByText('Workflow edits · Unverified', { exact: true }).waitFor();
  assert.deepEqual(await app.evaluate(() => globalThis.githubWorkspaceFixture.calls.find(c => c.method === 'githubConnect').input.source),
    { method: 'gh', login: 'fixture-one' });
  await settings.getByLabel('Author name', { exact: true }).fill('Second Author');
  await settings.getByLabel('Author email', { exact: true }).fill('second@example.invalid');
  await settings.getByRole('button', { name: 'Save author', exact: true }).click();
  await settings.getByText('Second Author · second@example.invalid', { exact: true }).waitFor();
  assert.equal(await settings.locator('input[type="password"]').count(), 0);
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await settings.waitFor({ state: 'hidden' });

  phase = 'project workspace and separate identities';
  const openWorkspace = async () => {
    await page.getByRole('region', { name: project, exact: true }).locator('.workspace-heading').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Code collaboration', exact: true }).click();
  };
  await openWorkspace();
  const workspace = page.getByRole('region', { name: 'GitHub workspace', exact: true });
  await page.locator('main > .github-workspace').waitFor();
  const capture = async name => {
    if (process.env.GITHUB_FIXTURE_SCREENSHOTS !== '1') return;
    const captureFrame = () => app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (win.isVisible()) throw new Error('Expected a hidden fixture window');
      win.webContents.setBackgroundThrottling(false);
      return (await win.webContents.capturePage(undefined, { stayHidden: true })).toPNG().toString('base64');
    });
    // The first hidden frame can still contain the previous view.
    await page.waitForTimeout(1200);
    await captureFrame();
    await page.waitForTimeout(1600);
    await writeFile(`test-results/github-current-${name}.png`, Buffer.from(await captureFrame(), 'base64'));
  };
  const accountSelect = workspace.getByRole('combobox', { name: 'Project default account' });
  await accountSelect.selectOption('fixture-connection');
  await workspace.locator('.git-workbench-location').filter({ hasText: '@fixture-one' }).click();
  await workspace.locator('.github-facts').getByText('Work fixture · @fixture-one', { exact: true }).waitFor();
  assert.equal(await accountSelect.inputValue(), 'fixture-connection');
  assert.equal(await app.evaluate(() => globalThis.githubWorkspaceFixture.selected), 'fixture-connection');
  await workspace.getByText('SSH · Local Git, account unverified', { exact: true }).waitFor();
  await workspace.getByText('Second Author · second@example.invalid', { exact: true }).waitFor();
  await workspace.locator('.git-workbench-location').click();

  phase = 'repository creation without a remote';
  await app.evaluate(() => { globalThis.githubWorkspaceFixture.noRemote = true; });
  await page.getByRole('button', { name: 'Reload remotes' }).click();
  await page.getByRole('button', { name: 'New GitHub repository' }).click();
  await workspace.getByRole('button', { name: 'Create GitHub repository' }).click();
  await workspace.getByLabel('Repository name').fill('new-repo');
  assert.equal(await workspace.getByLabel('Visibility').inputValue(), 'private');
  await workspace.getByRole('button', { name: 'Review creation' }).click();
  await workspace.getByRole('link', { name: 'fixture-one/new-repo' }).waitFor();
  const create = await app.evaluate(() => globalThis.githubWorkspaceFixture.calls.find(entry => entry.method === 'githubCreateRepository').input);
  assert.equal(create.connectionId, 'fixture-connection');
  assert.equal(create.revision, 'fixture-v1');
  assert.equal(create.name, 'new-repo');
  assert.equal(create.visibility, 'private');
  assert.equal(create.scope.remote, undefined);
  assert.equal(await workspace.getByLabel('Existing repository').inputValue(), 'fixture-one/new-repo');
  await workspace.getByRole('button', { name: 'Add origin · @fixture-one' }).click();
  await workspace.getByText('Added origin', { exact: true }).waitFor();
  await app.evaluate(() => { globalThis.githubWorkspaceFixture.noRemote = false; });
  await page.getByRole('button', { name: 'Reload remotes' }).click();

  phase = 'linked draft PR and native write preview';
  await workspace.getByRole('button', { name: 'Push branch · @fixture-one' }).click();
  await workspace.getByText('Pushed feature', { exact: true }).waitFor();
  assert.deepEqual(await app.evaluate(() => globalThis.githubWorkspaceFixture.calls.filter(c => c.method === 'githubPublish')
    .map(({ input }) => [input.action, input.repository, input.connectionId, input.headSha])), [
    ['add-origin', 'fixture-one/new-repo', 'fixture-connection', head], ['push', repository, 'fixture-connection', head],
  ]);
  await workspace.getByRole('button', { name: 'Details', exact: true }).click();
  await workspace.getByText('<script>fixture issue text</script>', { exact: true }).waitFor();
  await workspace.getByRole('button', { name: 'Draft a linked pull request' }).click();
  assert.equal(await workspace.getByLabel('Linked issue number (optional)').inputValue(), '3');
  assert.equal(await workspace.getByLabel('Title', { exact: true }).inputValue(), 'Track issue 3');
  await workspace.getByLabel('Title', { exact: true }).fill('Explicit fixture title');
  await workspace.getByLabel('Base branch', { exact: true }).fill('main');
  const source = workspace.getByRole('button', { name: /^Source ·/ });
  const sha = workspace.getByLabel('Pushed head SHA', { exact: true });
  assert.equal(await sha.isVisible(), false);
  await source.click();
  assert.equal(await sha.inputValue(), head);
  await source.click();
  assert.equal(await sha.isVisible(), false);
  await capture('draft');
  await workspace.getByRole('button', { name: 'Preview write' }).click();
  const preview = workspace.getByRole('region', { name: 'Write preview' });
  await preview.getByText(repository, { exact: true }).waitFor();
  let calls = await app.evaluate(() => globalThis.githubWorkspaceFixture.calls);
  assert.deepEqual(calls.find(row => row.method === 'githubPrepare').input.mutation, {
    kind: 'pull-create', baseRef: 'main', headRef: 'feature', headSha: head,
    headRemote: undefined, title: 'Explicit fixture title', body: '', issueNumber: 3,
  });
  assert.equal(calls.some(row => row.method === 'githubConfirm'), false);
  await preview.getByRole('button', { name: 'Open confirmation' }).click();
  await workspace.getByText('· Cancelled', { exact: false }).waitFor();

  phase = 'specific head, workflow attempt and job';
  await workspace.getByRole('button', { name: 'PR list', exact: true }).click();
  await workspace.getByRole('button', { name: 'New draft PR', exact: true }).click();
  assert.equal(await workspace.getByLabel('Title', { exact: true }).inputValue(), 'Explicit fixture title');
  await workspace.getByRole('button', { name: 'PR list', exact: true }).click();
  const search = workspace.getByRole('searchbox', { name: 'Open PR by number or filter this page' });
  const filters = workspace.getByRole('group', { name: 'PR status' });
  await workspace.locator('.github-pr-entry[data-pr=draft]').waitFor();
  assert.equal(await workspace.locator('.github-pr-entry').count(), 3);
  await filters.getByRole('button', { name: 'Closed' }).click();
  await workspace.locator('.github-pr-entry[data-pr=merged]').waitFor();
  assert.equal(await workspace.locator('.github-pr-entry').count(), 2);
  await filters.getByRole('button', { name: 'All' }).click();
  await workspace.locator('.github-pr-entry[data-pr=closed]').waitFor();
  const states = await workspace.locator('.github-pr-entry').evaluateAll(entries => entries.map(entry => {
    const icon = getComputedStyle(entry, '::before');
    return [entry.dataset.pr, icon.color, icon.maskImage];
  }));
  assert.deepEqual(states.map(([state]) => state), ['open', 'open', 'draft', 'merged', 'closed']);
  assert.equal(new Set(states.map(([, color]) => color)).size, 4);
  assert.equal(new Set(states.map(([, , mask]) => mask)).size, 4);
  assert.ok(states.every(([, , mask]) => mask !== 'none'));
  await search.fill('LOCAL-PLUGINS');
  await workspace.locator('.github-pr-entry').getByText('支持本地插件目录').waitFor();
  assert.equal(await workspace.locator('.github-pr-entry').count(), 1);
  await search.fill('no-such-pr');
  await workspace.getByText('No matches on this page.').waitFor();
  await search.fill('#8');
  await workspace.getByRole('button', { name: 'Look up PR' }).click();
  const requirements = workspace.getByRole('region', { name: 'Required merge checks' });
  await requirements.getByText('2/3 passed', { exact: true }).waitFor();
  const checks = workspace.getByRole('region', { name: 'Checks for the current head' });
  const summary = checks.getByRole('button', { name: /Checks for the current head.*1 failed.*1 in progress/ });
  await summary.click();
  const rows = checks.locator(':scope > div .github-item-list > li');
  assert.deepEqual(await rows.locator('.github-grow').allTextContents(), ['Windows build', 'macOS build']);
  await checks.getByRole('button', { name: '3 passed', exact: true }).click();
  assert.equal(await rows.count(), 5);
  await checks.getByRole('button', { name: '3 passed', exact: true }).click();
  await summary.click();
  assert.equal(await workspace.getByText('Windows build', { exact: true }).count(), 1);
  await requirements.getByRole('button', { name: '2 passed' }).click();
  assert.equal(await requirements.getByRole('listitem').count(), 3);
  await requirements.getByRole('button', { name: '2 passed' }).click();
  assert.equal(await requirements.getByText(head, { exact: true }).count(), 0);
  await capture('checks');
  await workspace.getByRole('navigation', { name: 'GitHub workflow' }).waitFor();
  if (process.env.GITHUB_FIXTURE_SCREENSHOTS === '1') {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1570, 940));
    await page.evaluate(() => window.desktop.preferences({ language: 'zh' }));
    await page.getByText('暂不能合并：1 项必需检查失败', { exact: true }).waitFor();
    await page.locator('.github-pulls.is-split .github-pr-entry[aria-current]').waitFor();
    await capture('checks-zh');
    for (const [state, label] of [['draft', '草稿'], ['merged', '已合并'], ['closed', '已关闭'], ['open', '开放']]) {
      await page.locator(`.github-pr-entry[data-pr=${state}]`).first().click();
      await page.locator(`.github-pr-state[data-pr=${state}]`).filter({ hasText: label }).waitFor();
    }
    assert.equal(await page.locator('.github-pr-search input').inputValue(), '');
    const workflow = page.getByRole('button', { name: /Desktop CI/ });
    await workflow.click();
    await page.locator('.github-jobs').getByText('Fixture step').waitFor();
    await capture('jobs-zh');
    await workflow.click();
    assert.equal(await page.locator('.github-jobs').count(), 0);
    await page.locator('.github-pr-entry').filter({ hasText: '支持本地插件目录' }).click();
    await page.locator('.github-pr-title').getByText(/支持本地插件目录/).waitFor();
    await page.getByRole('button', { name: '评审记录', exact: true }).click();
    await page.locator('.github-reviews time').first().waitFor();
    await capture('reviews-zh');
    await page.getByRole('button', { name: '说明', exact: true }).click();
    await page.locator('.github-markdown table').waitFor();
    await capture('description-zh');
    await page.locator('.github-pr-entry').filter({ hasText: '重启后恢复会话' }).click();
    await page.locator('.github-pr-title').getByText(/重启后恢复会话/).waitFor();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(930, 800));
    await page.locator('.github-pulls:not(.is-split) .github-pr-detail').waitFor();
    await capture('checks-zh-narrow');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1170, 850));
    await page.evaluate(() => window.desktop.preferences({ language: 'en' }));
    await requirements.getByText('2/3 passed', { exact: true }).waitFor();
  }
  assert.equal(await workspace.getByLabel('Base branch', { exact: true }).isVisible(), false);
  await workspace.getByRole('button', { name: 'Review history', exact: true }).click();
  await workspace.getByText('No reviews returned.', { exact: true }).waitFor();
  assert.equal(await workspace.getByRole('button', { name: /Desktop CI/ }).count(), 0);
  await workspace.getByRole('button', { name: 'Checks and workflows', exact: true }).click();
  await workspace.getByRole('button', { name: /Desktop CI/ }).click();
  await workspace.locator('.github-run').filter({ hasText: 'Desktop CI' }).locator('li.github-row')
    .filter({ hasText: 'Fixture step' }).getByText('Failed', { exact: true }).waitFor();
  await workspace.getByRole('button', { name: 'Preview rerun for this job' }).click();
  await preview.getByRole('button', { name: 'Return to edit' }).click();
  calls = await app.evaluate(() => globalThis.githubWorkspaceFixture.calls);
  assert.deepEqual(calls.filter(row => row.method === 'githubPrepare').at(-1).input.mutation,
    { kind: 'job-rerun', number: 8, headSha: head, runId: 5, attempt: 3, jobId: 7 });

  phase = 'required checks and merge preview';
  const pr = workspace.getByRole('region', { name: 'Pull request details' });
  const options = pr.getByRole('button', { name: 'Merge options', exact: true });
  const previewMerge = pr.getByRole('button', { name: 'Preview write', exact: true });
  const refresh = pr.getByRole('button', { name: 'Refresh', exact: true }).first();
  for (const [state, label, allowed] of [
    ['failed', '1 required check failed. Merge blocked.', false],
    ['pending', 'Required checks are queued, running, or awaiting results', false],
    ['unverified', 'Required checks could not be verified', false],
    ['none', 'No required checks are configured for the base branch', true],
    ['passing', 'Required checks passed for this head', true],
  ]) {
    await app.evaluate((_electron, state) => { globalThis.githubWorkspaceFixture.requiredState = state; }, state);
    await refresh.click();
    await requirements.getByText(label, { exact: true }).waitFor();
    const sources = requirements.getByRole('button', { name: 'Check sources' });
    if (await sources.getAttribute('aria-expanded') === 'false') await sources.click();
    await requirements.getByText(head, { exact: true }).waitFor();
    if (allowed) await options.click();
    else {
      assert.equal(await options.count(), 0);
      await pr.getByRole('button', { name: /^Refresh: / }).waitFor();
    }
    assert.equal(await previewMerge.count(), allowed ? 1 : 0);
  }
  await app.evaluate(() => { globalThis.githubWorkspaceFixture.includeMergeProof = false; });
  await previewMerge.click();
  await preview.getByText('Required checks in this preview could not be verified.', { exact: false }).waitFor();
  assert.equal(await preview.getByRole('button', { name: 'Open confirmation' }).isDisabled(), true);
  await preview.getByRole('button', { name: 'Return to edit' }).click();
  await app.evaluate(() => { globalThis.githubWorkspaceFixture.includeMergeProof = true; });
  await previewMerge.click();
  const reviewChecks = preview.getByRole('region', { name: 'Required merge checks' });
  await reviewChecks.getByText('Required checks passed for this head', { exact: true }).waitFor();
  const passedCheck = reviewChecks.getByRole('listitem').filter({ hasText: 'Windows build' });
  await passedCheck.getByText('GitHub App #21', { exact: true }).waitFor();
  await passedCheck.getByText('Passed', { exact: true }).waitFor();
  await reviewChecks.getByText('3/3 passed', { exact: true }).waitFor();
  await preview.getByRole('button', { name: 'Open confirmation' }).click();
  await workspace.getByText('· Cancelled', { exact: false }).waitFor();
  calls = await app.evaluate(() => globalThis.githubWorkspaceFixture.calls);
  assert.deepEqual(calls.filter(row => row.method === 'githubPrepare').at(-1).input.mutation,
    { kind: 'pull-merge', number: 8, headSha: head, method: 'merge' });
  assert.equal(calls.filter(row => row.method === 'githubConfirm' && row.input.id === 'pull-merge-fixture').length, 1);

  phase = 'unknown release receipt and read-only verification';
  await workspace.getByRole('button', { name: 'PR list', exact: true }).click();
  await workspace.locator('.github-pr-entry').filter({ hasText: '支持本地插件目录' }).click();
  await workspace.getByRole('button', { name: 'Review history', exact: true }).click();
  await workspace.locator('[data-review=CHANGES_REQUESTED]').getByText(/Other commit/).waitFor();
  await workspace.locator('[data-review=APPROVED]').getByText(/Current commit/).waitFor();
  assert.equal(await workspace.locator('.github-reviews time').count(), 3);
  await workspace.getByRole('button', { name: 'Description', exact: true }).click();
  await workspace.locator('.github-markdown table').waitFor();
  assert.equal(await workspace.locator('.github-markdown input:checked').count(), 1);
  assert.equal(await workspace.locator('.github-markdown :is(img, script, a)').count(), 0);
  await workspace.getByRole('button', { name: 'PR list', exact: true }).click();
  await workspace.getByRole('button', { name: 'Releases', exact: true }).click();
  await workspace.getByRole('button', { name: 'Details', exact: true }).click();
  await workspace.getByRole('button', { name: 'Preview publication' }).click();
  await preview.getByText('Work fixture · @fixture-one', { exact: true }).waitFor();
  await preview.getByText('Stable', { exact: true }).waitFor();
  await preview.getByRole('button', { name: 'Open confirmation' }).click();
  await workspace.getByText('An outcome needs verification.', { exact: false }).waitFor();
  await workspace.getByRole('button', { name: 'Close GitHub workspace' }).click();
  await openWorkspace();
  await workspace.getByRole('button', { name: 'Activity (1)' }).click();
  await workspace.getByRole('button', { name: 'Verify outcome', exact: true }).click();
  await workspace.getByText('Verified on GitHub', { exact: false }).first().waitFor();
  calls = await app.evaluate(() => globalThis.githubWorkspaceFixture.calls);
  assert.equal(calls.filter(row => row.method === 'githubConfirm' && row.input.id === 'release-publish-fixture').length, 1);
  assert.equal(calls.filter(row => row.method === 'githubVerify').length, 1);
  await workspace.getByRole('button', { name: 'Close GitHub workspace' }).click();
  phase = 'GitLab collaboration';
  await verifyGitLabWorkspace({ app, page, project });
  assert.deepEqual(errors, []);
  console.log('Collaboration passed local remote detection, built-in settings, project identity, linked PR preview, exact job, required merge checks, and durable outcome verification.');
} catch (error) {
  await page?.screenshot({ path: 'test-results/github-workspace-failure.png', timeout: 5000 }).catch(() => {});
  throw new Error(`GitHub workspace acceptance failed during ${phase}`, { cause: error });
} finally {
  if (app) await closeDesktopFixtureAndWait(app);
}
