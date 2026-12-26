import { strict as assert } from 'node:assert';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { GitHubHeadSource, GitHubPreview } from '../src/github-contract';
import { agentError, createGitHubWorkspace } from '../electron/github-workspace';
import { githubLocal, githubRemote } from '../electron/github-local';
import { git } from '../electron/git-workbench-repo';
import { pushGitHub } from '../electron/github-publish';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const alpha = 'github_pat_synthetic_alpha_test_token_123';
const alphaNew = 'github_pat_synthetic_alpha_test_token_456';
const beta = 'github_pat_synthetic_beta_test_token_123';
const head = 'a'.repeat(40), next = 'b'.repeat(40), base = 'c'.repeat(40), tagObject = 'd'.repeat(40);
const scope = { workspace: 'parent-project' }, sessionScope = { ...scope, sessionId: 'saved-session' };
const owner = 'main-window:first-generation', prefix = '/repos/octo/test', checkOwner = () => {};
const issue = { kind: 'issue-create', title: 'One issue', body: 'Use guarded operations' } as const;

async function fixture(t: TestContext, installation: string | null = 'verified-installation') {
  // Match the native bootstrap's canonical userData path, including macOS /var aliases.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-github-workspace-')), { encoding: 'utf8' });
  t.after(() => rm(root, { recursive: true, force: true }));
  const key = randomBytes(32), runtime = join(root, 'runtime');
  await mkdir(runtime);
  const requests: { method: string; path: string; token: string }[] = [];
  const controls = {
    installation, installationChecks: 0, token: alpha, timestamp: Date.UTC(2026, 11, 1, 10), head,
    branch: 'feature', source: { repository: 'octo/test', ref: 'feature' } as GitHubHeadSource | undefined,
    confirm: async (_preview: GitHubPreview) => true,
    confirmRepository: async (_preview: { account: string; repository: string; visibility: 'private' | 'public' }) => true,
    selectedFile: undefined as string | undefined,
    request: async (_url: URL, _method: string, _body: unknown) => undefined as Response | undefined,
  };
  const options: Parameters<typeof createGitHubWorkspace>[0] = {
    root: runtime, credentialsDirectory: join(root, 'creds'),
    storage: {
      isEncryptionAvailable: () => true,
      encryptString(value: string) {
        const nonce = randomBytes(12), ctx = createCipheriv('aes-256-gcm', key, nonce);
        return Buffer.concat([nonce, ctx.update(value, 'utf8'), ctx.final(), ctx.getAuthTag()]);
      },
      decryptString(value: Buffer) {
        const ctx = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
        ctx.setAuthTag(value.subarray(-16));
        return Buffer.concat([ctx.update(value.subarray(12, -16)), ctx.final()]).toString('utf8');
      },
    },
    legacyInstallation: async () => {
      controls.installationChecks++;
      return controls.installation ?? undefined;
    },
    resolveScope: async scope => ({ project: scope.workspace,
      worktree: scope.sessionId ? '/fixtures/session-worktree' : '/fixtures/project-worktree', sessionId: scope.sessionId }),
    enterCredential: async () => controls.token,
    chooseAsset: async () => controls.selectedFile,
    confirm: preview => controls.confirm(preview),
    confirmRepository: preview => controls.confirmRepository(preview),
    clock: () => controls.timestamp,
    local: async (worktree, preferred) => {
      const remote = { repository: 'octo/test', name: 'origin', pushIdentity: 'ssh' as const };
      return { root: worktree, commonDir: '/fixtures/common', branch: controls.branch, headSha: controls.head, headSource: controls.source,
        current: !preferred || preferred === 'origin' ? remote : undefined,
        remotes: [remote], author: { name: 'Git author', email: 'git@example.test' } };
    },
    request: async (input, options) => {
      const url = new URL(String(input));
      const token = new Headers(options?.headers).get('authorization')?.replace(/^Bearer /u, '') ?? '';
      const method = options?.method ?? 'GET';
      const body = typeof options?.body === 'string' ? JSON.parse(options.body) : options?.body;
      assert(['https://api.github.com', 'https://uploads.github.com'].includes(url.origin));
      assert.equal(options?.redirect, 'error');
      assert([alpha, alphaNew, beta].includes(token));
      requests.push({ path: url.pathname, method, token });
      const mocked = await controls.request(url, method, body);
      if (mocked) return mocked;
      if (url.pathname === '/user') return Response.json(token === beta ? { id: 22, login: 'beta' } : { id: 11, login: 'alpha' });
      if (url.pathname === prefix) return Response.json({ id: 765, full_name: 'octo/test' });
      throw new Error('Unexpected mocked request');
    },
  };
  const service = createGitHubWorkspace(options);
  const connect = async () => {
    const account = await service.githubConnect({ label: 'repository scoped' });
    assert(account);
    await service.githubSelect({ scope, connectionId: account.id });
    return account;
  };
  return { root, controls, options, requests, service, connect };
}

test('agent and workbench resolve session, project, global and sole connection without guessing', async t => {
  const f = await fixture(t);
  const a = await f.service.githubConnect({});
  assert(a);
  const status = () => f.service.githubStatus(sessionScope);
  const agent = () => f.service.agent(sessionScope, { operation: 'status' }, checkOwner);
  assert.equal((await status()).selectedId, a.id);
  assert.equal((await status()).projectConnectionId, undefined);
  assert.match(JSON.stringify(await agent()), /"account":"alpha"/);
  assert.deepEqual(await f.service.gitIdentity({ ...a, scope: sessionScope, once: false }, '/fixtures/session-worktree'),
    { login: 'alpha', author: undefined });
  f.controls.token = beta;
  const b = await f.service.githubConnect({});
  assert(b);
  await assert.rejects(agent(), /ACCOUNT_REQUIRED/);
  await f.service.githubSelect({ scope: 'global', connectionId: b.id });
  assert.equal((await createGitHubWorkspace(f.options).githubStatus(sessionScope)).selectedId, b.id);
  await f.service.githubSelect({ scope, connectionId: a.id });
  assert.equal((await status()).selectedId, a.id);
  await f.service.githubSelect({ scope: sessionScope, connectionId: b.id });
  assert.equal((await status()).selectedId, b.id);
  await f.service.githubSelect({ scope: sessionScope, connectionId: null });
  await f.service.githubSelect({ scope, connectionId: null });
  await f.service.githubDisconnect(b);
  assert.equal((await status()).globalConnectionId, b.id);
  await assert.rejects(agent(), /ACCOUNT_REQUIRED/);
  await f.service.githubSelect({ scope: 'global', connectionId: null });
  assert.equal((await status()).selectedId, a.id);
});

test('automatic selection lost during repository confirmation stops before POST', async t => {
  const f = await fixture(t);
  const a = await f.service.githubConnect({});
  assert(a);
  f.controls.confirmRepository = async () => {
    f.controls.token = beta;
    await f.service.githubConnect({});
    return true;
  };
  await assert.rejects(f.service.agent(sessionScope, { operation: 'create', account: 'alpha', name: 'new-repo',
    visibility: 'private' }, checkOwner), /STALE/);
  assert.ok(!f.requests.some(request => request.method === 'POST'));
});

test('read-only connection survives reload, reports unknown PAT grants and blocks service and agent writes', async t => {
  const f = await fixture(t);
  const c = await f.service.githubConnect({ mode: 'read' });
  assert(c);
  await f.service.githubSelect({ scope, connectionId: c.id });
  const service = createGitHubWorkspace(f.options);
  assert.deepEqual(await service.githubAccess(c), { login: 'alpha', fineGrained: true, mode: 'read', scopes: undefined });
  await assert.rejects(service.githubPrepare({ scope, mutation: issue }, owner), /READ_ONLY/);
  await assert.rejects(service.agent(sessionScope, { operation: 'create', account: 'alpha', name: 'demo', visibility: 'public' }, checkOwner), /READ_ONLY/);
  await assert.rejects(service.agent(sessionScope, { operation: 'access', account: 'beta' }, checkOwner), /ACCOUNT_CHANGED/);
  assert.equal(f.requests.some(r => r.method !== 'GET'), false);
});

test('only live Full Access skips repository prompts; downgrading stops dispatch', async t => {
  const f = await fixture(t);
  const account = await f.connect();
  let full = true, downgrade = false, prompts = 0;
  const deny = async () => { prompts++; return false; };
  const service = createGitHubWorkspace({ ...f.options, confirmAgentRead: deny, confirmRepository: deny });
  f.controls.request = async url => {
    if (url.pathname === `${prefix}/issues`) return Response.json([]);
    if (url.pathname === '/repos/alpha/demo') {
      if (downgrade) full = false;
      return new Response(null, { status: 404 });
    }
    if (url.pathname === '/user/repos') return Response.json({ id: 99, owner: { id: 11 }, full_name: 'alpha/demo', private: false }, { status: 201 });
  };
  const create = { operation: 'create', account: 'alpha', name: 'demo', visibility: 'public', autoApprove: true };
  const read = { operation: 'read', account: 'alpha', repository: 'octo/test', query: { kind: 'issues' }, fullAccess: true };
  assert.deepEqual(await service.agent(scope, read, checkOwner), { status: 'cancelled' });
  assert.deepEqual(await service.agent(scope, create, checkOwner), { status: 'cancelled', repository: 'alpha/demo' });
  assert.equal((await service.githubCreateRepository({ ...create, scope, connectionId: account.id, revision: account.revision }, checkOwner)).status, 'cancelled');
  assert.equal(prompts, 3);
  await service.agent(scope, read, checkOwner, () => full);
  assert.ok(f.requests.some(r => r.path === `${prefix}/issues`));
  downgrade = true;
  await assert.rejects(service.agent(scope, create, checkOwner, () => full), /STALE/);
  assert.ok(!f.requests.some(r => r.method === 'POST'));
  downgrade = false;
  full = true;
  assert.deepEqual(await service.agent(scope, create, checkOwner, () => full),
    { status: 'succeeded', repository: 'alpha/demo', url: 'https://github.com/alpha/demo' });
  assert.equal(prompts, 3);
});

test('Agent only shares issue comment text after approval, with pinned issue and a validated page or comment ID', async t => {
  const f = await fixture(t);
  await f.connect();
  const prompts: string[] = [];
  const service = createGitHubWorkspace({ ...f.options, confirmAgentRead: async (_account, _repo, detail) => {
    prompts.push(detail);
    return false;
  } });
  f.controls.request = async url => {
    if (url.pathname === `${prefix}/issues/2`) return Response.json({ number: 2 });
    if (url.pathname === `${prefix}/issues/comments/321`) return Response.json({
      id: 321, issue_url: `https://api.github.com${prefix}/issues/2`, user: { login: 'tester' }, body: `Reply ${alpha}`,
    });
  };
  const read = (fields: Record<string, unknown>, full = false) => service.agent(sessionScope, {
    operation: 'read', account: 'alpha', repository: 'octo/test', query: { kind: 'issue-comments', number: 2, ...fields },
  }, checkOwner, () => full);
  for (const invalid of [{ number: 0 }, { page: 101 }, { commentId: -1 }, { commentId: 321, page: 2 }])
    await assert.rejects(read(invalid, true), /BAD_INPUT/);
  assert.deepEqual(await read({ commentId: 321 }), { status: 'cancelled' });
  assert.deepEqual(prompts, ['Issue #2 · #321']);
  assert(!f.requests.some(request => request.path.includes('/issues/')));
  assert.deepEqual(await read({ commentId: 321 }, true), { complete: true, items: [
    { id: 321, author: 'tester', body: 'Reply [redacted]', truncated: false, url: 'https://github.com/octo/test/issues/2#issuecomment-321' },
  ] });
  assert.equal(prompts.length, 1);
  assert(f.requests.every(request => request.method === 'GET'));
});

test('Agent approval expiry and cancellation cannot dispatch a repository creation', async t => {
  const f = await fixture(t);
  await f.connect();
  const controller = new AbortController();
  let cancel = false;
  const service = createGitHubWorkspace({ ...f.options, confirmRepository: async (_, signal) => {
    assert.ok(signal);
    if (cancel) {
      controller.abort();
      assert.equal(signal.aborted, true);
    } else f.controls.timestamp += 300_000;
    return true;
  } });
  const create = () => service.agent(sessionScope, { operation: 'create', account: 'alpha', name: 'demo', visibility: 'private' },
    checkOwner, () => false, controller.signal);
  await assert.rejects(create(), /APPROVAL_EXPIRED/);
  cancel = true;
  await assert.rejects(create(), /STALE/);
  assert(!f.requests.some(r => r.method !== 'GET'));
});

test('Agent follows host approval mode and pins local branch, commit, account and destination before push', async t => {
  const f = await fixture(t);
  await f.connect();
  const path = join(f.root, 'worktree');
  await mkdir(path);
  await git(path, ['init', '--template=', '--initial-branch=main']);
  const commit = () => git(path, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'test']);
  await commit();
  const sha = (await git(path, ['rev-parse', 'HEAD'])).trim();
  f.controls.request = async url => url.pathname === prefix ? Response.json({ id: 765, full_name: 'octo/test', private: false,
    permissions: { admin: true, push: true } }) : undefined;
  let confirm = async () => false, sent = 0;
  const service = createGitHubWorkspace({ ...f.options, local: githubLocal,
    resolveScope: async () => ({ project: scope.workspace, worktree: path, sessionId: sessionScope.sessionId }),
    confirmPublish: async () => confirm(),
    push: async (_dir, _common, slug, branch, commit, check) => {
      const token = await check();
      assert.deepEqual([slug, branch, commit, token], ['octo/test', 'main', sha, alpha]);
      sent++;
      return 'succeeded';
    },
  });
  const call = (operation: string, full = false) => service.agent(sessionScope, { operation, account: 'alpha', repository: 'octo/test', branch: 'main', headSha: sha }, checkOwner, () => full);
  const attach = { operation: 'add-origin', account: 'alpha', repository: 'octo/test' };
  const agent = (args: Record<string, unknown>) => service.agent(sessionScope, args, checkOwner, () => true);
  await assert.rejects(agent({ operation: 'access' }), /ACCOUNT_MISSING/);
  await assert.rejects(agent({ ...attach, branch: 'main' }), /HEAD_INPUT_REQUIRED/);
  await assert.rejects(agent({ ...attach, branch: 'main', headSha: next }), /HEAD_CHANGED/);
  await assert.rejects(agent({ ...attach, remote: 'https://github.com/octo/test.git' }), /REMOTE_NAME_REQUIRED/);
  for (const operation of ['push', 'read', 'write']) {
    await assert.rejects(call(operation), error => {
      const result = agentError(error);
      assert.equal(result.error, 'REMOTE_REQUIRED');
      assert.match(result.hint ?? '', /add-origin/);
      return true;
    });
  }
  assert.equal(await call('add-origin'), 'cancelled');
  assert.equal(await git(path, ['remote']), '');
  assert.equal(await agent(attach), 'succeeded');
  assert.equal((await git(path, ['remote', 'get-url', 'origin'])).trim(), 'https://github.com/octo/test.git');
  await assert.rejects(agent({ ...attach, operation: 'push' }), /HEAD_INPUT_REQUIRED/);
  await assert.rejects(agent({ ...attach, operation: 'push', headSha: sha }), /HEAD_INPUT_REQUIRED/);
  assert.equal(await call('push', true), 'succeeded');
  assert.equal(await call('push'), 'cancelled');
  confirm = async () => true;
  await assert.rejects(call('add-origin'), /ORIGIN_EXISTS/);
  assert.equal(await call('push'), 'succeeded');
  confirm = async () => { await commit(); return true; };
  await assert.rejects(call('push'), /HEAD_CHANGED/);
  assert.equal(sent, 2);
  assert.equal(f.requests.some(r => r.method !== 'GET'), false);
});

test('publish approval can rotate credentials before both repository verification and push', async t => {
  const f = await fixture(t);
  const clientId = 'fixtureClientID';
  let now = Date.now(), approvedAt = -1;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    access_token: alphaNew, refresh_token: 'fixture-refresh-token-new', expires_in: 3600, token_type: 'bearer',
  }));
  f.controls.request = async url => url.pathname === prefix
    ? Response.json({ id: 765, full_name: 'octo/test', private: true }) : undefined;
  const service = createGitHubWorkspace({ ...f.options,
    authorize: async () => ({ token: alpha, renewal: { clientId, refreshToken: 'fixture-refresh-token', expiresAt: now + 90_000 } }),
    local: async (...args) => {
      const info = await f.options.local!(...args);
      assert(info?.current);
      return { ...info, current: { ...info.current, pushRepository: 'octo/test' } };
    },
    confirmPublish: async () => { approvedAt = f.requests.length; now += 40_000; return true; },
    push: async (_dir, _common, _slug, _branch, _commit, check) => {
      assert.equal(await check(), alphaNew);
      return 'succeeded';
    },
  });
  const connection = await service.githubConnect({ source: { method: 'browser', clientId } });
  assert(connection);
  await service.githubSelect({ scope, connectionId: connection.id });
  assert.equal(await service.githubPublish({ scope, connectionId: connection.id, revision: connection.revision,
    action: 'push', repository: 'octo/test', branch: 'feature', headSha: head }, checkOwner), 'succeeded');
  assert(approvedAt > 0);
  const verified = f.requests.slice(approvedAt);
  assert(verified.some(r => r.path === prefix));
  assert(verified.every(r => r.token === alphaNew));
});

test('isolated Git can resolve the confirmed commit and only receives auth at dispatch; errors stay private', async t => {
  const f = await fixture(t);
  await git(f.root, ['init', '--template=', '--initial-branch=main']);
  await git(f.root, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'fixture']);
  const sha = (await git(f.root, ['rev-parse', 'HEAD'])).trim();
  const run = promisify(execFile);
  let approved = false, dispatched = false;
  const execute = (file: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => {
    assert.notEqual(options.cwd, f.root);
    assert(!args.join(' ').includes(alpha));
    if (!args.includes('push')) {
      assert.equal(options.env.GIT_CONFIG_VALUE_0, undefined);
      return run(file, args, options);
    }
    assert(approved);
    assert.equal(options.env.GIT_ALLOW_PROTOCOL, 'https');
    assert.equal(options.env.GIT_CONFIG_NOSYSTEM, '1');
    assert.equal(options.env.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraHeader');
    assert.deepEqual(args.slice(-2), ['https://github.com/octo/test.git', `${sha}:refs/heads/main`]);
    dispatched = true;
    throw Object.assign(new Error(alpha), { stderr: `403 ${alpha}` });
  };
  await assert.rejects(pushGitHub(f.root, join(f.root, '.git'), 'octo/test', 'main', sha,
    async () => { approved = true; return alpha; }, execute as typeof run), { message: 'github:PUSH_FORBIDDEN' });
  assert(dispatched);
});

test('repository creation uses the selected session account without needing a remote', async t => {
  const f = await fixture(t);
  const project = await f.connect();
  f.controls.token = beta;
  const session = await f.service.githubConnect({ label: 'Small account' });
  assert(session);
  await f.service.githubSelect({ scope: sessionScope, connectionId: session.id });
  const service = createGitHubWorkspace({ ...f.options, local: async () => undefined });
  const input = { scope: sessionScope, connectionId: session.id, revision: session.revision, name: 'new-repo', visibility: 'private' };
  f.controls.confirmRepository = async preview => {
    assert.deepEqual(preview, { account: 'beta', repository: 'beta/new-repo', visibility: 'private' });
    return true;
  };
  f.controls.request = async (url, method, body) => {
    if (url.pathname === '/repos/beta/new-repo') return new Response(null, { status: 404 });
    if (url.pathname !== '/user/repos') return;
    assert.equal(method, 'POST');
    assert.deepEqual(body, { name: 'new-repo', private: true, auto_init: false });
    return Response.json({ id: 99, owner: { id: 22 }, full_name: 'beta/new-repo', private: true }, { status: 201 });
  };
  await assert.rejects(service.githubCreateRepository({ ...input, connectionId: project.id, revision: project.revision }, checkOwner), { code: 'STALE' });
  assert.deepEqual(await service.githubCreateRepository(input, checkOwner), {
    status: 'succeeded', repository: 'beta/new-repo', url: 'https://github.com/beta/new-repo',
  });
  assert.deepEqual(f.requests.filter(request => request.method === 'POST'), [{ method: 'POST', path: '/user/repos', token: beta }]);
});

test('repository creation refuses denied, stale, existing and invalid targets before a POST', async t => {
  const f = await fixture(t);
  const account = await f.connect();
  const input = { scope, connectionId: account.id, revision: account.revision, name: 'new-repo', visibility: 'public' };
  f.controls.confirmRepository = async () => false;
  assert.equal((await f.service.githubCreateRepository(input, checkOwner)).status, 'cancelled');
  await assert.rejects(f.service.githubCreateRepository({ ...input, name: 'other/repo' }, checkOwner), { code: 'BAD_INPUT' });
  f.controls.token = beta;
  await f.service.githubConnect({});
  f.controls.confirmRepository = async () => {
    await f.service.githubSelect({ scope, connectionId: null });
    return true;
  };
  await assert.rejects(f.service.githubCreateRepository(input, checkOwner), { code: 'STALE' });
  await f.service.githubSelect({ scope, connectionId: account.id });
  f.controls.confirmRepository = async () => true;
  f.controls.request = async url => url.pathname === '/repos/alpha/new-repo' ? Response.json({ id: 99 }) : undefined;
  await assert.rejects(f.service.githubCreateRepository(input, checkOwner), { code: 'REPOSITORY_EXISTS' });
  assert.equal(f.requests.some(request => request.method === 'POST'), false);
});

test('a mismatched create response is unknown and is never retried automatically', async t => {
  const f = await fixture(t);
  const account = await f.connect();
  f.controls.request = async url => url.pathname === '/repos/alpha/new-repo' ? new Response(null, { status: 404 })
    : url.pathname === '/user/repos' ? Response.json({ id: 99, full_name: 'alpha/new-repo', private: false, owner: { id: 22 } }) : undefined;
  const result = await f.service.githubCreateRepository({
    scope, connectionId: account.id, revision: account.revision, name: 'new-repo', visibility: 'private',
  }, checkOwner);
  assert.deepEqual(result, { status: 'unknown', repository: 'alpha/new-repo' });
  assert.equal(f.requests.filter(request => request.method === 'POST').length, 1);
});

test('a fresh built-in workspace defaults to off, and a later plugin install does not opt in', async t => {
  const f = await fixture(t, null);
  assert.deepEqual(await Promise.all([f.service.githubStatus(), f.service.githubStatus()]), [
    { installed: true, enabled: false, connections: [], remotes: [] },
    { installed: true, enabled: false, connections: [], remotes: [] },
  ]);
  assert.equal(f.controls.installationChecks, 1);
  f.controls.installation = 'installed-later';
  const reopened = createGitHubWorkspace(f.options);
  assert.equal((await reopened.githubStatus()).enabled, false);
  await assert.rejects(reopened.githubConnect({}), { code: 'PLUGIN_DISABLED' });
  assert.equal(f.requests.length, 0);
  assert.equal(f.controls.installationChecks, 1);
  await reopened.githubSetEnabled(true);
  assert.equal((await createGitHubWorkspace(f.options).githubStatus()).enabled, true);
  assert.equal(f.requests.length, 0);
});

test('trusted legacy install preserves enabled default independently of subsequent marketplace changes', async t => {
  const f = await fixture(t);
  assert.equal((await f.service.githubStatus()).enabled, true);
  assert.equal(f.requests.length, 0);
  const account = await f.connect();
  f.controls.installation = null;
  const reopened = createGitHubWorkspace(f.options);
  assert.equal((await reopened.githubStatus(scope)).selectedId, account.id);
  f.controls.request = async url => url.pathname === `${prefix}/issues` ? Response.json([]) : undefined;
  await reopened.githubRead({ scope, query: { kind: 'issues' } });
  assert.equal(f.controls.installationChecks, 1);
});

test('disabling the built-in workspace invalidates outstanding write approvals across re-enablement', async t => {
  const f = await fixture(t);
  await f.connect();
  const preview = await f.service.githubPrepare({ scope, mutation: issue }, owner);
  const count = f.requests.length;
  await f.service.githubSetEnabled(false);
  await f.service.githubSetEnabled(true);
  await assert.rejects(f.service.githubConfirm(preview, owner, checkOwner), { code: 'STALE' });
  assert.equal(f.requests.length, count);
});

for (const reason of ['disabled', 'removed', 'unverifiable'] as const) {
  test(`legacy ${reason} stays dormant, preserving selections and encrypted credentials`, async t => {
    const f = await fixture(t);
    const account = await f.connect();
    const author = { name: 'Legacy author', email: 'legacy@example.test' };
    await f.service.githubAuthor({ id: account.id, revision: account.revision, author });
    const oldFile = join(f.options.root, 'desktop-plugins', 'github-workbench.json');
    const saved = JSON.parse(await readFile(oldFile, 'utf8'));
    delete saved.builtIn;
    saved.enabled = reason !== 'disabled';
    await writeFile(oldFile, JSON.stringify(saved));
    if (reason === 'removed') f.controls.installation = null;
    const reopened = createGitHubWorkspace({
      ...f.options,
      legacyInstallation: reason === 'unverifiable' ? async () => { throw new Error('unavailable'); } : f.options.legacyInstallation,
    });
    f.requests.length = 0;
    const status = await reopened.githubStatus(scope);
    assert.equal(status.installed, true);
    assert.equal(status.enabled, false);
    assert.deepEqual(status.connections, [{ ...account, author }]);
    assert.equal(status.selectedId, account.id);
    const migrated = JSON.parse(await readFile(oldFile, 'utf8'));
    assert.deepEqual(migrated, { ...saved, builtIn: true, enabled: false });
    f.controls.installation = 'reinstalled';
    const restored = createGitHubWorkspace(f.options);
    await assert.rejects(restored.githubRead({ scope, query: { kind: 'issues' } }), { code: 'PLUGIN_DISABLED' });
    assert.equal(f.requests.length, 0);
    await restored.githubSetEnabled(true);
    assert.equal(f.requests.length, 0);
    f.controls.request = async url => url.pathname === `${prefix}/issues` ? Response.json([]) : undefined;
    await restored.githubRead({ scope, query: { kind: 'issues' } });
    assert(f.requests.length > 0 && f.requests.every(row => row.token === alpha));
  });
}

test('one-time author survives reload without changing API selection and rejects stale profiles', async t => {
  const f = await fixture(t);
  const project = await f.connect();
  f.options.authorize = async () => beta;
  const service = createGitHubWorkspace(f.options);
  await assert.rejects(service.githubConnect({ source: { method: 'gh', login: 'alpha' } }), { code: 'ACCOUNT_CHANGED' });
  const other = await service.githubConnect({ source: { method: 'gh', login: 'beta' } });
  assert(other);
  const author = { name: 'Second', email: 'second@example.test' };
  const choice = { id: other.id, revision: other.revision, scope: sessionScope, once: true, author };
  await assert.rejects(service.githubAuthor({ ...choice, author: { ...author, name: 'bad\nname' } }), { code: 'BAD_INPUT' });
  await service.githubAuthor(choice);
  const reopened = createGitHubWorkspace(f.options);
  const cwd = '/fixtures/session-worktree';
  assert.deepEqual(await reopened.gitIdentity(choice, cwd), { login: 'beta', author });
  assert.equal((await reopened.githubStatus(sessionScope)).selectedId, project.id);
  await assert.rejects(reopened.gitIdentity(choice, '/other'), { code: 'STALE' });
  await assert.rejects(reopened.gitIdentity({ ...choice, once: false }, cwd), { code: 'ACCOUNT_CHANGED' });
  await reopened.githubSelect({ scope: sessionScope, connectionId: other.id });
  assert.deepEqual(await reopened.gitIdentity({ ...choice, once: false }, cwd), { login: 'beta', author });
  await reopened.githubAuthor({ ...choice, author: null });
  await assert.rejects(reopened.gitIdentity(choice, cwd), { code: 'ACCOUNT_CHANGED' });
  await reopened.githubDisconnect(other);
  await assert.rejects(reopened.gitIdentity({ ...choice, once: false, author: undefined }, cwd), { code: 'ACCOUNT_CHANGED' });
});

test('project and session credentials stay isolated, with no fallback on disconnect', async t => {
  const f = await fixture(t);
  const project = await f.connect();
  f.controls.token = beta;
  const session = await f.service.githubConnect({ label: 'session' });
  assert(session);
  assert(!JSON.stringify([project, session]).includes('github_pat'));
  await f.service.githubSelect({ scope: sessionScope, connectionId: session.id });
  f.controls.request = async url => url.pathname === `${prefix}/issues` ? Response.json([
    { number: 1, title: `Remote text ${alpha}`, state: 'open', user: { login: 'someone' } },
  ]) : undefined;
  const snapshots = await Promise.all([scope, sessionScope].map(scope => f.service.githubRead({ scope, query: { kind: 'issues' } })));
  assert(snapshots.every(value => value.items[0].title === 'Remote text [redacted]'));
  assert.deepEqual(new Set(f.requests.filter(row => row.path.endsWith('/issues')).map(row => row.token)), new Set([alpha, beta]));
  assert.equal((await f.service.githubStatus(sessionScope)).selectedId, session.id);
  assert.equal((await f.service.githubStatus(sessionScope)).author?.name, 'Git author');
  assert.equal(await f.service.githubDisconnect(session), true);
  await assert.rejects(f.service.githubRead({ scope: sessionScope, query: { kind: 'issues' } }), { code: 'ACCOUNT_CHANGED' });
  await f.service.githubSelect({ scope: sessionScope, connectionId: null });
  assert.equal((await f.service.githubStatus(sessionScope)).selectedId, project.id);
  const disk = await readFile(join(f.options.credentialsDirectory, 'github-accounts-v1.enc'));
  assert(!disk.includes(alpha) && !disk.includes(beta));
});

test('local PR head uses the configured source rather than the selected target repository', async t => {
  const f = await fixture(t);
  const setup = (...args: string[]) => git(f.root, args);
  await setup('init', '-b', 'local-feature');
  await setup('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--allow-empty', '-m', 'Fixture');
  await setup('remote', 'add', 'upstream', 'https://github.com/fixture/upstream.git');
  assert.deepEqual((await githubLocal(f.root))?.headSource, { repository: 'fixture/upstream', ref: 'local-feature' });
  await setup('remote', 'add', 'fork', 'https://github.com/fixture/fork.git');
  assert.equal((await githubLocal(f.root, 'upstream'))?.headSource, undefined);
  await setup('update-ref', 'refs/remotes/fork/different-feature', 'HEAD');
  await setup('branch', '--set-upstream-to=fork/different-feature');
  const tracked = await githubLocal(f.root, 'upstream');
  assert.equal(tracked?.current?.repository, 'fixture/upstream');
  assert.deepEqual(tracked?.headSource, { repository: 'fixture/fork', ref: 'different-feature' });
  await setup('config', 'push.default', 'current');
  await setup('config', 'branch.local-feature.pushRemote', 'fork');
  await setup('remote', 'set-url', '--push', 'fork', 'git@github.com:fixture/other-fork.git');
  assert.deepEqual((await githubLocal(f.root, 'upstream'))?.headSource, { repository: 'fixture/other-fork', ref: 'local-feature' });
  await setup('switch', '--detach');
  assert.equal((await githubLocal(f.root, 'upstream'))?.headSource, undefined);
});

test('branch-related reads stop when the local branch, SHA or source is no longer current', async t => {
  const f = await fixture(t);
  await f.connect();
  const query = { kind: 'branch-related', sha: head, branch: 'feature' } as const;
  const path = `${prefix}/commits/${head}/pulls`;
  f.controls.request = async url => url.pathname === path ? Response.json([]) : undefined;
  assert.deepEqual(await f.service.githubRead({ scope, query }), { items: [], complete: true });
  f.controls.branch = 'other';
  await assert.rejects(f.service.githubRead({ scope, query }), { code: 'HEAD_CHANGED' });
  f.controls.branch = query.branch;
  f.controls.head = next;
  await assert.rejects(f.service.githubRead({ scope, query }), { code: 'HEAD_CHANGED' });
  assert.equal(f.requests.filter(request => request.path === path).length, 1);
  f.controls.head = head;
  f.controls.request = async url => {
    if (url.pathname !== path) return;
    f.controls.source = { repository: 'octo/other-fork', ref: 'feature' };
    return Response.json([]);
  };
  await assert.rejects(f.service.githubRead({ scope, query }), { code: 'STALE' });
  await assert.rejects(f.service.githubRead({ scope, query: { kind: 'pull', number: 7, headSha: head,
    headSource: { repository: 'octo/test', ref: 'feature' } } }), { code: 'HEAD_CHANGED' });
  assert.equal(f.requests.some(request => request.path === `${prefix}/pulls/7`), false);
});

test('confirmation cancellation, changed head and rotated credential send no mutation', async t => {
  const f = await fixture(t);
  const account = await f.connect();
  const prepare = () => f.service.githubPrepare({ scope, mutation: issue }, owner);
  const confirm = (preview: GitHubPreview) => f.service.githubConfirm(preview, owner, checkOwner);
  f.controls.confirm = async preview => {
    assert.equal(preview.account, 'alpha');
    assert.equal(preview.connectionLabel, 'repository scoped');
    assert.deepEqual(preview.lines, [issue.title, issue.body]);
    return false;
  };
  const cancelled = await prepare();
  assert.equal((await confirm(cancelled)).status, 'cancelled');
  await assert.rejects(confirm(cancelled), { code: 'STALE' });
  f.controls.confirm = async () => { f.controls.head = next; return true; };
  await assert.rejects(confirm(await prepare()), { code: 'STALE' });
  f.controls.head = head;
  f.controls.confirm = async () => {
    f.controls.token = alphaNew;
    await f.service.githubConnect({ id: account.id, revision: account.revision });
    return true;
  };
  await assert.rejects(confirm(await prepare()), { code: 'STALE' });
  assert(f.requests.every(request => request.method === 'GET'));
});

test('journals before a mutation and never uses matching issue text to unlock an uncertain result', async t => {
  const f = await fixture(t);
  await f.connect();
  let writes = 0;
  f.controls.request = async (url, method, body) => {
    if (url.pathname !== `${prefix}/issues`) return;
    if (method === 'POST') {
      writes++;
      assert.deepEqual(body, { title: issue.title, body: issue.body });
      const disk = await readFile(join(f.options.root, 'desktop-plugins', 'github-workbench.json'), 'utf8');
      assert.equal(JSON.parse(disk).receipts[0].status, 'unknown');
      assert(!disk.includes(issue.body));
      throw new Error('simulated disconnect after issue was accepted');
    }
    return Response.json([{ number: 9, title: issue.title, body: issue.body,
      user: { id: 11 }, created_at: new Date(f.controls.timestamp - 1000).toISOString() }]);
  };
  const preview = await f.service.githubPrepare({ scope, mutation: issue }, owner);
  assert.equal((await f.service.githubConfirm(preview, owner, checkOwner)).status, 'unknown');
  const restarted = createGitHubWorkspace(f.options);
  assert.equal((await restarted.githubReceipts(scope))[0].status, 'unknown');
  await assert.rejects(restarted.githubPrepare({ scope, mutation: issue }, owner), { code: 'PENDING_VERIFICATION' });
  const outcome = await restarted.githubVerify(preview, checkOwner);
  assert.equal(outcome.status, 'unknown');
  assert.equal(outcome.url, undefined);
  await assert.rejects(restarted.githubPrepare({ scope, mutation: issue }, owner), { code: 'PENDING_VERIFICATION' });
  assert.equal(writes, 1);
});

test('a pre-existing matching comment cannot unlock a lost comment response', async t => {
  const f = await fixture(t);
  await f.connect();
  const mutation = { kind: 'issue-comment', number: 9, body: 'Same comment' } as const;
  f.controls.request = async (url, method) => {
    if (url.pathname === `${prefix}/issues/9`) return Response.json({ id: 77, number: 9, state: 'open', title: issue.title });
    if (url.pathname === `${prefix}/issues/9/comments`) {
      if (method === 'POST') throw new Error('simulated lost response');
      return Response.json([{ id: 89, body: mutation.body, user: { id: 11 },
        created_at: new Date(f.controls.timestamp - 1000).toISOString() }]);
    }
  };
  const preview = await f.service.githubPrepare({ scope, mutation }, owner);
  assert.equal((await f.service.githubConfirm(preview, owner, checkOwner)).status, 'unknown');
  assert.equal((await f.service.githubVerify(preview, checkOwner)).status, 'unknown');
  await assert.rejects(f.service.githubPrepare({ scope, mutation }, owner), { code: 'PENDING_VERIFICATION' });
  assert.equal(f.requests.filter(request => request.method === 'POST').length, 1);
});

test('observes changed fields on the exact draft PR but not a pre-existing match', async t => {
  const f = await fixture(t);
  await f.connect();
  const mutation = { kind: 'pull-update', number: 2, headSha: head, title: 'New title', body: 'New body' } as const;
  let edited = false;
  f.controls.request = async (url, method) => {
    if (url.pathname !== `${prefix}/pulls/2`) return;
    if (method === 'PATCH') {
      edited = true;
      throw new Error('simulated lost response');
    }
    return Response.json({ id: 71, number: 2, state: 'open', draft: true,
      title: edited ? mutation.title : 'Old title', body: edited ? mutation.body : 'Old body',
      updated_at: new Date(f.controls.timestamp + 1000).toISOString(),
      head: { sha: head, ref: 'feature', repo: { full_name: 'octo/test' } },
      base: { sha: base, ref: 'main', repo: { full_name: 'octo/test' } } });
  };
  const prepare = () => f.service.githubPrepare({ scope, mutation }, owner);
  const send = (preview: GitHubPreview) => f.service.githubConfirm(preview, owner, checkOwner);
  const first = await prepare();
  assert.equal((await send(first)).status, 'unknown');
  assert.equal((await f.service.githubVerify(first, checkOwner)).status, 'observed');
  const sameFields = await prepare();
  assert.equal((await send(sameFields)).status, 'unknown');
  assert.equal((await f.service.githubVerify(sameFields, checkOwner)).status, 'unknown');
});

test('credential commit rechecks renderer owner and enable generation after remote verification', async t => {
  const f = await fixture(t);
  const account = await f.connect();
  f.controls.token = alphaNew;
  let ownerValid = true;
  f.controls.request = async url => {
    if (url.pathname === '/user') ownerValid = false;
    return undefined;
  };
  const reconnect = () => f.service.githubConnect({ id: account.id, revision: account.revision }, () => {
    if (!ownerValid) throw new Error('github:STALE');
  });
  await assert.rejects(reconnect(), /github:STALE/u);
  ownerValid = true;
  f.controls.request = async url => {
    if (url.pathname === '/user') {
      await f.service.githubSetEnabled(false);
      await f.service.githubSetEnabled(true);
    }
    return undefined;
  };
  await assert.rejects(reconnect(), { code: 'STALE' });
  await f.service.githubSetEnabled(false);
  const count = f.requests.length;
  await assert.rejects(reconnect(), { code: 'PLUGIN_DISABLED' });
  assert.equal(f.requests.length, count);
  assert.equal((await f.service.githubStatus()).connections[0].revision, account.revision);
});

function mergePolicyResponse(overrides: Record<string, unknown> = {}) {
  return Response.json({ data: { repository: { nameWithOwner: 'octo/test', pullRequest: {
    number: 2, state: 'OPEN', isDraft: false, headRefOid: head, baseRefName: 'main', baseRefOid: base,
    reviewDecision: null, mergeStateStatus: 'CLEAN', ...overrides,
  } } } });
}

test('merge follows GitHub review policy, rechecks on confirmation and permits no required review', async t => {
  const f = await fixture(t);
  await f.connect();
  let policy: Record<string, unknown> = {};
  f.controls.request = async (url, method, body) => {
    if (url.pathname === `${prefix}/pulls/2`) return Response.json({
      id: 10, number: 2, title: 'Change', state: 'open', draft: false, mergeable: true,
      head: { sha: head, ref: 'feature', repo: { full_name: 'octo/test' } },
      base: { sha: base, ref: 'main', repo: { full_name: 'octo/test' } },
    });
    if (url.pathname === '/graphql') {
      const graph = body as { query: string; variables: Record<string, unknown> };
      assert.match(graph.query, /^query PullMergePolicy/u);
      assert.deepEqual(graph.variables, { owner: 'octo', name: 'test', number: 2 });
      return mergePolicyResponse(policy);
    }
    if (url.pathname === `${prefix}/branches/main`) return Response.json({ name: 'main', commit: { sha: base }, protected: false });
    if (url.pathname === `${prefix}/rules/branches/main`) return Response.json([]);
    if (url.pathname === `${prefix}/pulls/2/merge`) {
      assert.equal(method, 'PUT');
      assert.deepEqual(body, { sha: head, merge_method: 'squash' });
      return Response.json({ merged: true, sha: next });
    }
  };
  const mutation = { kind: 'pull-merge', number: 2, headSha: head, method: 'squash' } as const;
  const prepare = () => f.service.githubPrepare({ scope, mutation }, owner);
  const confirm = (preview: GitHubPreview) => f.service.githubConfirm(preview, owner, checkOwner);
  for (const [override, code] of [
    [{ reviewDecision: 'REVIEW_REQUIRED', mergeStateStatus: 'BLOCKED' }, 'REVIEW_REQUIRED'],
    [{ reviewDecision: 'CHANGES_REQUESTED' }, 'CHANGES_REQUESTED'],
    [{ reviewDecision: undefined }, 'REVIEW_UNVERIFIED'],
    [{ mergeStateStatus: 'UNKNOWN' }, 'MERGE_NOT_READY'],
    [{ reviewDecision: 'APPROVED', mergeStateStatus: 'BLOCKED' }, 'MERGE_NOT_READY'],
    [{ headRefOid: next }, 'HEAD_CHANGED'],
    [{ baseRefOid: next }, 'BASE_CHANGED'],
  ] as const) {
    policy = override;
    await assert.rejects(prepare(), { code });
  }
  policy = {};
  f.controls.confirm = async () => { policy = { reviewDecision: 'REVIEW_REQUIRED' }; return true; };
  await assert.rejects(confirm(await prepare()), { code: 'REVIEW_REQUIRED' });
  policy = { reviewDecision: 'APPROVED' };
  f.controls.confirm = async () => { policy = {}; return true; };
  await assert.rejects(confirm(await prepare()), { code: 'STALE' });
  assert.equal(f.requests.filter(x => x.method === 'PUT').length, 0);
  f.controls.confirm = async () => true;
  const preview = await prepare();
  assert.equal(preview.requiredChecks?.state, 'none');
  assert.equal((await confirm(preview)).status, 'succeeded');
  assert.equal(f.requests.filter(x => x.method === 'PUT').length, 1);
  f.controls.confirm = async () => { throw Error('Unexpected Full Access prompt'); };
  const merge = () => f.service.agent(scope, { operation: 'write', account: 'alpha', repository: 'octo/test', mutation }, checkOwner, () => true);
  policy = { reviewDecision: 'REVIEW_REQUIRED' };
  await assert.rejects(merge(), /REVIEW_REQUIRED/);
  policy = {};
  assert.match(JSON.stringify(await merge()), /"status":"succeeded"/);
  assert.equal(f.requests.filter(x => x.method === 'PUT').length, 2);
});

test('checks release asset bytes, tag target and published draft protection at approval', async t => {
  const f = await fixture(t);
  await f.connect();
  const tag = 'v0.1.0', releaseId = 42;
  const original = { id: releaseId, tag_name: tag, draft: true, prerelease: false, name: 'Fixture', body: 'Release notes' };
  let rule: unknown = { id: 17 }, actual = head, released = false, digest = '';
  let asset: { id: number; name: string; size: number; state: string; digest: string } | undefined;
  f.controls.request = async (url, method, body) => {
    const path = decodeURIComponent(url.pathname);
    if (path === `${prefix}/git/ref/tags/${tag}`) return Response.json({ ref: `refs/tags/${tag}`, object: { sha: tagObject, type: 'tag' } });
    if (path === `${prefix}/git/tags/${tagObject}`) return Response.json({ sha: tagObject, object: { sha: actual, type: 'commit' } });
    if (path === `${prefix}/rulesets`) return Response.json([{ id: 17 }]);
    if (path === `${prefix}/rulesets/17`) return Response.json(rule);
    if (path === `${prefix}/releases/42/assets`) {
      if (method === 'GET') return Response.json(asset ? [asset] : []);
      assert.equal(url.origin, 'https://uploads.github.com');
      assert.equal(url.searchParams.get('name'), 'fixture.zip');
      assert(body instanceof Blob);
      assert.equal(await body.text(), 'example');
      asset = { id: 27, name: 'fixture.zip', size: body.size, state: 'uploaded', digest: `sha256:${digest}` };
      return Response.json(asset);
    }
    if (path === `${prefix}/releases/42`) {
      if (method === 'PATCH') {
        assert.deepEqual(body, { tag_name: tag, draft: false, target_commitish: 'refs/heads/.dfsc-requires-existing-tag' });
        released = true;
      }
      return Response.json({ ...original, draft: !released });
    }
  };
  const publish = { kind: 'release-publish', releaseId, tag, targetSha: head } as const;
  const prepare = () => f.service.githubPrepare({ scope, mutation: publish }, owner);
  const confirm = (preview: GitHubPreview) => f.service.githubConfirm(preview, owner, checkOwner);
  await assert.rejects(prepare(), { code: 'TAG_PROTECTION_UNVERIFIED' });
  rule = { id: 17, source_type: 'Repository', source: 'octo/test', target: 'tag', enforcement: 'active',
    conditions: { ref_name: { include: [`refs/tags/${tag}`], exclude: [] } }, rules: [{ type: 'update' }, { type: 'deletion' }],
    bypass_actors: [] };
  f.controls.selectedFile = join(f.root, 'fixture.zip');
  const prepareAsset = async () => {
    const file = await f.service.githubChooseAsset(scope, owner, checkOwner);
    assert(file);
    digest = file.sha256;
    return f.service.githubPrepare({ scope, mutation: { ...publish, kind: 'release-asset', assetGrant: file.id } }, owner);
  };
  await writeFile(f.controls.selectedFile, 'example');
  const priorFile = await f.service.githubChooseAsset(scope, owner, checkOwner);
  assert(priorFile);
  f.controls.token = beta;
  const other = await f.service.githubConnect({ label: 'other credential' });
  assert(other);
  const projectConnectionId = (await f.service.githubStatus(scope)).projectConnectionId;
  await f.service.githubSelect({ scope, connectionId: other.id });
  await assert.rejects(f.service.githubPrepare({ scope, mutation: { ...publish, kind: 'release-asset',
    assetGrant: priorFile.id } }, owner), { code: 'ASSET_CHANGED' });
  await f.service.githubSelect({ scope, connectionId: projectConnectionId! });
  const selected = await prepareAsset();
  await writeFile(f.controls.selectedFile, 'changed');
  await assert.rejects(confirm(selected), { code: 'ASSET_CHANGED' });
  await writeFile(f.controls.selectedFile, 'example');
  assert.equal((await confirm(await prepareAsset())).status, 'succeeded');
  f.controls.confirm = async () => { actual = next; return true; };
  await assert.rejects(confirm(await prepare()), { code: 'TAG_CHANGED' });
  f.controls.confirm = async preview => {
    assert.equal(preview.releaseChannel, 'stable');
    return true;
  };
  actual = head;
  const outcome = await confirm(await prepare());
  assert.equal(outcome.status, 'succeeded');
  assert.equal(outcome.url, `https://github.com/octo/test/releases/tag/${tag}`);
  assert.equal(f.requests.filter(row => row.method === 'PATCH').length, 1);
});

test('parses credential-free GitHub.com SSH and HTTPS remotes', () => {
  assert.deepEqual(githubRemote('https://github.com/octo/test.git'), { repository: 'octo/test', transport: 'https' });
  assert.deepEqual(githubRemote('git@github.com:octo/test'), { repository: 'octo/test', transport: 'ssh' });
  assert.deepEqual(githubRemote('ssh://git@github.com/octo/test'), { repository: 'octo/test', transport: 'ssh' });
  for (const remote of ['https://user@github.com/octo/test', 'git@evil.example:octo/test', 'https://github.com/octo/..',
    'https://github.com/octo/test?query=yes', 'https://github.com/octo/test\nhttps://github.com/attacker/test'])
    assert.equal(githubRemote(remote), undefined);
});

test('verified unprotected branch at preview cannot authorize a merge after rules access is denied', async t => {
  const f = await fixture(t);
  await f.connect();
  let denied = false;
  const branch = { name: 'main', commit: { sha: base }, protected: false, protection: { enabled: false,
    required_status_checks: { enforcement_level: 'off', contexts: [], checks: [] } } };
  f.controls.request = async url => {
    switch (url.pathname) {
      case prefix: return Response.json({ id: 765, full_name: 'octo/test', private: true });
      case `${prefix}/pulls/2`: return Response.json({ id: 10, number: 2, title: 'Change', state: 'open', draft: false, mergeable: true,
        head: { sha: head, ref: 'feature', repo: { full_name: 'octo/test' } },
        base: { sha: base, ref: 'main', repo: { full_name: 'octo/test' } } });
      case `${prefix}/branches/main`: return Response.json(branch);
      case `${prefix}/branches`: return Response.json([branch]);
      case `${prefix}/rules/branches/main`: return Response.json({ message: denied ? 'Forbidden'
        : 'Upgrade to GitHub Pro or make this repository public to enable this feature.' }, { status: 403 });
      case '/graphql': return mergePolicyResponse({ reviewDecision: 'APPROVED' });
    }
  };
  const mutation = { kind: 'pull-merge', number: 2, headSha: head, method: 'merge' } as const;
  const preview = await f.service.githubPrepare({ scope, mutation }, owner);
  assert.equal(preview.requiredChecks?.source, 'unprotected-branches');
  f.controls.confirm = async () => { denied = true; return true; };
  await assert.rejects(f.service.githubConfirm(preview, owner, checkOwner), { code: 'REQUIRED_CHECKS_UNVERIFIED' });
  assert(!f.requests.some(request => request.method === 'PUT'));
});

test('required CI is pinned into merge approval and changes during native confirmation prevent dispatch', async t => {
  const f = await fixture(t);
  await f.connect();
  const mode: { value: 'passing' | 'pending' | 'failed' | 'incomplete' | 'forbidden' | 'changed' } = { value: 'passing' };
  f.controls.request = async (url, method, body) => {
    const path = url.pathname;
    if (path === `${prefix}/pulls/2`) return Response.json({
      id: 10, number: 2, title: 'Change', state: 'open', draft: false, mergeable: true,
      head: { sha: head, ref: 'feature', repo: { full_name: 'octo/test' } },
      base: { sha: base, ref: 'main', repo: { full_name: 'octo/test' } },
    });
    if (path === `${prefix}/branches/main`) return Response.json({ name: 'main', commit: { sha: base }, protected: false });
    if (path === `${prefix}/rules/branches/main`) return mode.value === 'forbidden' ? new Response(null, { status: 403 }) : Response.json([
      { type: 'required_status_checks', ruleset_id: 8,
        parameters: { strict_required_status_checks_policy: true, required_status_checks: [{ context: 'Build', integration_id: 303 }] } },
    ]);
    if (path === '/graphql') {
      assert.equal(method, 'POST');
      const graph = body as { query: string; variables: Record<string, unknown> };
      if (graph.query.startsWith('query PullMergePolicy')) return mergePolicyResponse({ reviewDecision: 'APPROVED' });
      assert.match(graph.query, /^query RequiredPullChecks/u);
      assert.equal(graph.variables.head, head);
      assert.equal(graph.variables.number, 2);
      return Response.json({ data: { repository: {
        nameWithOwner: 'octo/test', pullRequest: { number: 2, headRefOid: head, baseRefName: 'main', baseRefOid: base },
        head: { oid: head, statusCheckRollup: { contexts: { totalCount: 1, pageInfo: { hasNextPage: mode.value === 'incomplete' },
          nodes: [{ __typename: 'CheckRun', id: mode.value === 'changed' ? 'CI-2' : 'CI-1', name: 'Build',
            isRequired: true, status: mode.value === 'pending' ? 'IN_PROGRESS' : 'COMPLETED',
            conclusion: mode.value === 'failed' ? 'FAILURE' : 'SUCCESS', checkSuite: { app: { databaseId: 303 } } }],
        } } },
      } } });
    }
    if (path === `${prefix}/pulls/2/merge`) {
      assert.equal(method, 'PUT');
      assert.deepEqual(body, { sha: head, merge_method: 'merge' });
      return Response.json({ merged: true });
    }
  };
  const mutation = { kind: 'pull-merge', number: 2, headSha: head, method: 'merge' } as const;
  const prepare = () => f.service.githubPrepare({ scope, mutation }, owner);
  const confirm = (preview: GitHubPreview) => f.service.githubConfirm(preview, owner, checkOwner);
  for (const [value, code] of [
    ['pending', 'REQUIRED_CHECKS_PENDING'], ['failed', 'REQUIRED_CHECKS_FAILED'],
    ['incomplete', 'REQUIRED_CHECKS_UNVERIFIED'], ['forbidden', 'REQUIRED_CHECKS_UNVERIFIED'],
  ] as const) {
    mode.value = value;
    await assert.rejects(prepare(), { code });
  }
  mode.value = 'passing';
  const beforeFailure = await prepare();
  assert.deepEqual(beforeFailure.requiredChecks, { state: 'passing', headSha: head, evaluatedSha: head,
    checks: [{ name: 'Build', integrationId: 303, state: 'passing' }] });
  f.controls.confirm = async preview => {
    assert.equal(preview.requiredChecks?.state, 'passing');
    mode.value = 'failed';
    return true;
  };
  await assert.rejects(confirm(beforeFailure), { code: 'REQUIRED_CHECKS_FAILED' });
  mode.value = 'passing';
  f.controls.confirm = async () => { mode.value = 'changed'; return true; };
  await assert.rejects(confirm(await prepare()), { code: 'STALE' });
  assert.equal(f.requests.filter(request => request.method === 'PUT').length, 0);
  mode.value = 'passing';
  f.controls.confirm = async () => true;
  assert.equal((await confirm(await prepare())).status, 'succeeded');
  assert.equal(f.requests.filter(request => request.method === 'PUT').length, 1);
});
