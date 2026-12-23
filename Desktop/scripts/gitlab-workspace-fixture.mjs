import assert from 'node:assert/strict';
import { settleLayout } from './settle-layout.mjs';

export async function verifyGitLabWorkspace({ app, page, project }) {
  const origin = 'https://gitlab.com';
  const privateOrigin = 'https://gitlab.fixture.invalid:8443';
  const repository = 'fixture/group/example';
  const head = 'c'.repeat(40);
  const sourceBranch = 'fixture-work';
  const fixtureRemote = { name: 'lab', origin, repository };
  const internalRemote = { name: 'internal', origin: privateOrigin, repository: 'internal/other' };
  await app.evaluate(({ ipcMain }, { project, head, sourceBranch, fixtureRemote, internalRemote }) => {
    const { origin, repository } = fixtureRemote;
    const fixture = { enabled: false, accounts: [], selected: new Map(), calls: [], preview: null, notes: [] };
    globalThis.gitlabWorkspaceFixture = fixture;
    const list = items => ({ items, complete: true });
    const mergeRequest = { number: 12, title: 'Fixture merge request', body: '<script>fixture MR description</script>', state: 'opened',
      author: 'lab-fixture', url: `${origin}/${repository}/-/merge_requests/12`, draft: false, headSha: head,
      sourceBranch, targetBranch: 'main', mergeStatus: 'mergeable', projectId: 6, sourceProjectId: 6, squash: false };
    const pipeline = { id: 34, name: 'Fixture GitLab pipeline', status: 'success', sha: head, ref: sourceBranch, url: `${origin}/${repository}/-/pipelines/34` };
    const enabledRemotes = () => fixture.accounts.some(item => item.origin === internalRemote.origin)
      ? [fixtureRemote, internalRemote] : [fixtureRemote];
    ipcMain.removeHandler('desktop-gitlab');
    ipcMain.handle('desktop-gitlab', async (_event, method, input) => {
      fixture.calls.push({ method, input });
      if (method === 'gitlabStatus') {
        const remotes = input?.workspace === project ? enabledRemotes() : [];
        const remote = remotes.find(item => item.name === input?.remote);
        return { enabled: fixture.enabled, connections: fixture.accounts, remotes,
          ...(remote ? { origin: remote.origin, repository: remote.repository, branch: sourceBranch, headSha: head, selectedId: fixture.selected.get(remote.name) } : {}) };
      }
      if (method === 'gitlabSetEnabled') { fixture.enabled = input; return; }
      if (method === 'gitlabConnect') {
        if (!fixture.enabled || ![fixtureRemote.origin, internalRemote.origin].includes(input.origin)) throw Error('unexpected GitLab instance');
        if (Object.hasOwn(input, 'token')) throw Error('credential must not be provided by the renderer');
        const account = { id: input.origin === origin ? 'lab-public' : 'lab-internal', origin: input.origin,
          login: input.origin === origin ? 'lab-fixture' : 'lab-private', label: input.label, revision: 'fixture-v1', accountId: 5 };
        fixture.accounts.push(account);
        return account;
      }
      if (method === 'gitlabSelect') {
        const remote = enabledRemotes().find(item => item.name === input.scope.remote);
        if (!remote || input.scope.workspace !== project || !fixture.accounts.some(account => account.id === input.connectionId && account.origin === remote.origin)) {
          throw Error('unexpected GitLab account selection');
        }
        fixture.selected.set(remote.name, input.connectionId);
        return;
      }
      if (['gitlabRead', 'gitlabPrepare'].includes(method)
        && (input.scope.workspace !== project || input.scope.remote !== fixtureRemote.name || fixture.selected.get(fixtureRemote.name) !== 'lab-public')) {
        throw Error('unexpected GitLab query scope');
      }
      if (method === 'gitlabRead') {
        switch (input.query.kind) {
          case 'merge-requests': return list([mergeRequest,
            { ...mergeRequest, number: 11, title: 'Update project settings', draft: true, sourceBranch: 'feat/settings' },
            { ...mergeRequest, number: 10, title: 'Fix branch selection', state: 'merged', sourceBranch: 'fix/branch' },
            { ...mergeRequest, number: 9, title: 'Adjust sidebar width', state: 'closed', sourceBranch: 'ui/width' },
          ].filter(item => input.query.state === 'all' || item.state === input.query.state));
          case 'merge-request':
            if (input.query.number === 12) return { mergeRequest, notes: list(fixture.notes), pipeline };
            break;
          case 'issues': return list([{ ...mergeRequest, number: 4, title: 'Fixture GitLab issue', url: `${origin}/${repository}/-/issues/4` }]);
          case 'pipelines': return list([pipeline]);
          case 'releases': return list([{ tag: 'v1.0.0', title: 'Fixture GitLab release', body: 'Fixture release notes',
            url: `${origin}/${repository}/-/releases/v1.0.0`, releasedAt: '2026-12-21T00:00:00Z' }]);
        }
      }
      if (method === 'gitlabPrepare') {
        const request = input.mutation;
        if (request.headSha !== head) throw Error('missing expected GitLab commit');
        fixture.preview = { id: request.kind, kind: request.kind, origin, repository, account: 'lab-fixture', connectionLabel: 'Fixture Lab',
          target: request.number ? `!${request.number}` : `${request.sourceBranch} -> ${request.targetBranch}`,
          lines: [request.title ?? mergeRequest.title, ...(request.body ? [request.body] : [])], expiresAt: Date.now() + 60_000 };
        fixture.pending = request;
        return fixture.preview;
      }
      if (method === 'gitlabConfirm' && input.id === fixture.preview?.id) {
        const { id, kind, origin, repository, account, target } = fixture.preview;
        fixture.preview = null;
        if (kind === 'merge-request-comment') fixture.notes.push({ id: 1, body: fixture.pending.body, author: account, system: false });
        return { id, kind, origin, repository, account, target,
          status: kind === 'merge-request-merge' ? 'unknown' : 'succeeded', url: mergeRequest.url };
      }
      throw Error(`unexpected GitLab fixture operation ${method}`);
    });
  }, { project, head, sourceBranch, fixtureRemote, internalRemote });

  await page.getByRole('button', { name: 'Code collaboration', exact: true }).click();
  const target = page.getByRole('combobox', { name: 'Hosting remote', exact: true });
  const labOption = `GitLab · ${fixtureRemote.name} · ${origin.slice(8)}/${repository}`;
  await target.selectOption({ label: labOption });
  const workspace = page.getByRole('region', { name: 'GitLab workspace', exact: true });
  await workspace.getByRole('heading', { name: 'GitLab is disabled' }).waitFor();
  await workspace.getByRole('button', { name: 'Open GitLab settings' }).click();

  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const accounts = settings.getByRole('region', { name: 'GitLab settings', exact: true });
  await accounts.getByRole('checkbox', { name: 'Enable GitLab workspace', checked: false }).click();
  await accounts.getByRole('checkbox', { name: 'Enable GitLab workspace', checked: true }).waitFor();
  await accounts.getByRole('textbox', { name: 'Account label (optional)' }).fill('Fixture Lab');
  await accounts.getByRole('button', { name: 'Connect GitLab', exact: true }).click();
  await accounts.getByText('Verified and connected @lab-fixture.').waitFor();
  await accounts.getByRole('combobox', { name: 'Instance' }).selectOption('self-hosted');
  await accounts.getByRole('textbox', { name: /Trusted instance HTTPS origin/ }).fill(privateOrigin);
  await accounts.getByRole('textbox', { name: 'Account label (optional)' }).fill('Internal Lab');
  await accounts.getByRole('button', { name: 'Connect GitLab', exact: true }).click();
  await accounts.getByText('Verified and connected @lab-private.').waitFor();
  assert.equal(await accounts.locator('input[type=password]').count(), 0);
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await settings.waitFor({ state: 'hidden' });

  await target.waitFor();
  await target.selectOption({ label: labOption });
  const account = workspace.getByRole('combobox', { name: 'GitLab API account' });
  await account.getByRole('option', { name: 'Fixture Lab · @lab-fixture' }).waitFor({ state: 'attached' });
  assert.equal(await account.inputValue(), '');
  assert.equal(await account.getByRole('option', { name: /lab-private/ }).count(), 0);
  await account.selectOption('lab-public');
  const row = workspace.getByRole('button', { name: /Fixture merge request/ });
  await row.waitFor();
  const identity = workspace.locator('.git-workbench-location');
  await identity.click();
  assert.equal(await account.inputValue(), 'lab-public');
  await identity.click();
  await workspace.getByRole('button', { name: 'All', exact: true }).click();
  await workspace.locator('.github-pr-entry[data-pr=closed]').waitFor();
  assert.deepEqual(await workspace.locator('.github-pr-entry').evaluateAll(rows => rows.map(row => row.dataset.pr)),
    ['open', 'draft', 'merged', 'closed']);
  const search = workspace.getByRole('searchbox');
  await search.fill('fix/branch');
  assert.equal(await workspace.locator('.github-pr-entry').count(), 1);
  await search.fill('!12');
  await search.press('Enter');
  const detail = workspace.getByRole('region', { name: 'Merge request details' });
  await detail.getByRole('link', { name: 'Fixture GitLab pipeline' }).waitFor();
  if (process.env.GITHUB_FIXTURE_SCREENSHOTS === '1') {
    const { writeFile } = await import('node:fs/promises');
    const capture = () => app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (win.isVisible()) throw new Error('Expected a hidden fixture window');
      return (await win.webContents.capturePage(undefined, { stayHidden: true })).toPNG().toString('base64');
    });
    const snapshot = async name => {
      await settleLayout(page.locator('.gitlab-workspace'));
      await capture();
      await page.waitForTimeout(1600);
      await writeFile(`test-results/gitlab-${name}.png`, Buffer.from(await capture(), 'base64'));
    };
    await workspace.locator('.github-pulls.is-split .github-pr-entry[aria-current]').waitFor();
    const heading = workspace.locator('.github-pr-list h3');
    const create = workspace.getByRole('button', { name: 'New', exact: true });
    assert.ok(Math.abs((await heading.boundingBox()).y - (await create.boundingBox()).y) < 12);
    await snapshot('mr');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1570, 940));
    await page.evaluate(() => window.desktop.preferences({ language: 'zh' }));
    await page.getByRole('region', { name: '合并请求详情' }).waitFor();
    await snapshot('mr-zh');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(930, 800));
    await page.locator('.github-pulls:not(.is-split) .github-pr-detail').waitFor();
    assert.equal(await page.locator('.github-pr-list').isVisible(), false);
    await snapshot('mr-zh-narrow');
    await page.evaluate(() => window.desktop.preferences({ theme: 'dark' }));
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await settleLayout(page.locator('html'));
    await snapshot('mr-zh-narrow-dark');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1170, 850));
    await page.evaluate(() => window.desktop.preferences({ language: 'en', theme: 'light' }));
    await detail.waitFor();
  }

  const preview = workspace.getByRole('region', { name: 'Review comment', exact: true });
  await detail.getByRole('button', { name: 'Discussion', exact: true }).click();
  await detail.getByRole('textbox', { name: 'Comment', exact: true }).fill('A fixture GitLab comment.');
  await detail.getByRole('button', { name: 'Description', exact: true }).click();
  await detail.getByText('<script>fixture MR description</script>', { exact: true }).waitFor();
  assert.equal(await detail.locator('script').count(), 0);
  await detail.getByRole('button', { name: 'Discussion', exact: true }).click();
  assert.equal(await detail.getByRole('textbox', { name: 'Comment', exact: true }).inputValue(), 'A fixture GitLab comment.');
  await detail.getByRole('button', { name: 'Review comment', exact: true }).click();
  await preview.getByText(head, { exact: true }).waitFor();
  assert.ok(await target.isDisabled());
  assert.ok(await page.getByRole('combobox', { name: 'Collaboration project' }).isDisabled());
  assert.ok(await page.locator('.right-tool-rail').evaluate(node => node.inert));
  assert.ok(await page.locator('aside.sidebar').evaluate(node => node.inert));
  await preview.getByRole('button', { name: 'Open confirmation' }).click();
  await detail.getByText('A fixture GitLab comment.', { exact: true }).waitFor();
  await detail.getByRole('button', { name: 'Back to merge requests' }).click();

  await workspace.getByRole('button', { name: 'New', exact: true }).click();
  assert.equal(await workspace.getByRole('textbox', { name: 'Source branch' }).inputValue(), sourceBranch);
  await workspace.getByRole('textbox', { name: 'Target branch' }).fill('main');
  await workspace.getByRole('textbox', { name: 'Title', exact: true }).fill('Fixture new MR');
  await workspace.getByRole('button', { name: 'Review merge request' }).click();
  const create = workspace.getByRole('region', { name: 'Review merge request creation' });
  await create.getByText('Fixture new MR', { exact: true }).waitFor();
  await create.getByRole('button', { name: 'Return to edit' }).click();
  assert.equal(await workspace.getByRole('textbox', { name: 'Title', exact: true }).inputValue(), 'Fixture new MR');
  await workspace.getByRole('button', { name: 'Back to merge requests' }).click();

  for (const [tab, title] of [['Issues', '#4 Fixture GitLab issue'], ['Pipelines', 'Fixture GitLab pipeline'], ['Releases', 'Fixture GitLab release']]) {
    await workspace.getByRole('button', { name: tab, exact: true }).click();
    await workspace.getByRole('link', { name: title, exact: true }).waitFor();
  }
  await workspace.getByRole('button', { name: 'Merge requests', exact: true }).click();
  await row.click();
  await detail.getByRole('button', { name: 'Review merge', exact: true }).click();
  await workspace.getByRole('region', { name: 'Review merge', exact: true }).getByRole('button', { name: 'Open confirmation' }).click();
  await workspace.getByText('The write was not confirmed.', { exact: false }).waitFor();
  assert.ok(await detail.getByRole('button', { name: 'Review merge', exact: true }).isDisabled());
  assert.deepEqual(await app.evaluate(() => {
    const operations = globalThis.gitlabWorkspaceFixture.calls;
    return {
      connected: operations.filter(c => c.method === 'gitlabConnect').map(c => c.input.origin),
      prepared: operations.filter(c => c.method === 'gitlabPrepare').map(c => c.input.mutation),
      confirmed: operations.filter(c => c.method === 'gitlabConfirm').map(c => c.input.id),
    };
  }), {
    connected: [origin, privateOrigin],
    prepared: [
      { kind: 'merge-request-comment', number: 12, headSha: head, body: 'A fixture GitLab comment.' },
      { kind: 'merge-request-create', sourceBranch, headSha: head, targetBranch: 'main', title: 'Fixture new MR', body: '' },
      { kind: 'merge-request-merge', number: 12, headSha: head },
    ],
    confirmed: ['merge-request-comment', 'merge-request-merge'],
  });
  await workspace.getByRole('button', { name: 'Back to workspace', exact: true }).click();
  console.log('GitLab workspace fixture passed mixed remote selection, account isolation, repository views, preview, and unknown outcome handling.');
}
