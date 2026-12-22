import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { GitLabMutation, GitLabPreview } from '../src/gitlab-contract';
import { gitlabRemote } from '../electron/gitlab-local';
import { gitlabApi } from '../electron/gitlab-rest';
import { createGitLabWorkspace } from '../electron/gitlab-workspace';

const head = 'a'.repeat(40), main = 'b'.repeat(40);
const cloud = 'https://gitlab.com', self = 'https://gitlab.example.test:8443';
const principal = 'glpat-fixture_only_12345', secondary = 'glpat-fixture_alice_23456';
const scope = { workspace: 'workspace', remote: 'lab' };
const merge: GitLabMutation = { kind: 'merge-request-merge', number: 2, headSha: head };
const comment: GitLabMutation = { kind: 'merge-request-comment', number: 2, headSha: head, body: 'Helpful review.' };
const create: GitLabMutation = {
  kind: 'merge-request-create', headSha: head, sourceBranch: 'topic', targetBranch: 'main', title: 'Work', body: 'Description',
};

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'dfsc-gitlab-test-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args]);
  git('init', '-b', 'topic');
  git('remote', 'add', 'gh', 'https://github.com/org/project.git');
  git('remote', 'add', 'lab', 'git@gitlab.com:group/nested/project.git');
  git('remote', 'add', 'self', `${self}/group/nested/project.git`);
  git('remote', 'add', 'other', 'https://code.example.test/group/project.git');
  // A synthetic commit id for API inputs; real git discovery uses an actual local commit separately.
  const seen: { url: URL; method: string; token: string | null; body: unknown }[] = [];
  const previews: GitLabPreview[] = [];
  const state = {
    token: principal, head, target: main, mergeStatus: 'mergeable', merged: false, project: 'group/nested/project',
    loseWrite: false, denyWrite: false, readOnly: false, train: false, createCount: 0, scopeStorage: true,
    confirm: (preview: GitLabPreview) => Promise.resolve(Boolean(preview)),
  };
  const mr = (number: number, actor: number) => ({
    id: number + 10, iid: number, project_id: 1, target_project_id: 1, source_project_id: 1, sha: state.head, draft: false,
    source_branch: 'topic', target_branch: 'main', state: state.merged ? 'merged' : 'opened', detailed_merge_status: state.mergeStatus,
    title: 'Work', description: 'Description', author: { id: actor, username: 'marie' }, merge_user: { id: actor },
    has_conflicts: false, merge_when_pipeline_succeeds: false, user: { can_merge: true }, squash_on_merge: false, squash: false,
    force_remove_source_branch: false, web_url: 'https://outside.example.test/gitlab/fake',
    head_pipeline: { id: 19, project_id: 1, status: 'success', sha: head, ref: 'topic' },
  });
  const note = (actor: number) => ({ id: 17, body: comment.kind === 'merge-request-comment' ? comment.body : '',
    author: { id: actor, username: 'marie' }, project_id: 1, noteable_iid: 2, noteable_type: 'MergeRequest', system: false });
  const fake: typeof fetch = async (input, init) => {
    const url = new URL(String(input)), token = new Headers(init?.headers).get('PRIVATE-TOKEN');
    const method = init?.method ?? 'GET', body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ url, token, method, body });
    assert.equal(init?.redirect, 'error');
    assert.ok([cloud, self].includes(url.origin));
    const path = url.pathname;
    const actor = token === principal ? 5 : 6;
    const json = (value: unknown) => Response.json(value);
    if (method !== 'GET' && state.denyWrite) return Response.json({}, { status: 403 });
    if (method !== 'GET' && state.loseWrite) throw new Error('lost response');
    if (path === '/api/v4/user') return json({ id: actor, state: 'active', username: actor === 5 ? 'marie' : 'alice' });
    if (path === '/api/v4/personal_access_tokens/self') return json({
      id: 82, user_id: actor, active: true, revoked: false, scopes: [state.readOnly ? 'read_api' : 'api'],
    });
    if (path === '/api/v4/projects/group%2Fnested%2Fproject') return json({
      id: 1, path_with_namespace: state.project, archived: false, permissions: { project_access: { access_level: 40 } },
      merge_method: 'ff', squash_option: 'never', merge_trains_enabled: state.train,
    });
    const local = path.replace('/api/v4/projects/1/', '');
    if (local === 'merge_requests' && method === 'POST') {
      state.createCount++;
      assert.deepEqual(body, { source_branch: 'topic', target_branch: 'main', title: 'Work', description: 'Description', remove_source_branch: false });
      return json(mr(3, actor));
    }
    if (local === 'merge_requests') return json([mr(2, actor)]);
    if (local === 'merge_requests/2' || local === 'merge_requests/3') return json(mr(Number(local.slice(-1)), actor));
    if (local === 'merge_requests/2/notes') return json(method === 'POST' ? note(actor) : [note(actor)]);
    if (local === 'merge_requests/2/notes/17') return json(note(actor));
    if (local === 'merge_requests/2/merge') {
      assert.deepEqual(body, { sha: head, should_remove_source_branch: false });
      state.merged = true;
      return json(mr(2, actor));
    }
    if (local.startsWith('repository/branches/')) {
      const branch = local.split('/').at(-1);
      return json({ name: branch, commit: { id: branch === 'main' ? state.target : state.head } });
    }
    if (local === 'issues') return json([{ iid: 4, project_id: 1, title: 'Issue', description: principal, state: 'opened', author: {} }]);
    if (local === 'pipelines') return json([{ id: 7, project_id: 1, sha: head, ref: 'topic', status: 'success' }]);
    if (local === 'releases') return json([{ tag_name: 'v1.2', name: 'Release', _links: { self: 'https://bogus.example.test' } }]);
    throw new Error(`unexpected mocked route: ${method} ${path}`);
  };
  const folder = join(dir, 'state');
  const { gitlabLocal } = await import('../electron/gitlab-local');
  const options: Parameters<typeof createGitLabWorkspace>[0] = {
    directory: folder,
    storage: {
      isEncryptionAvailable: () => state.scopeStorage,
      encryptString: text => Buffer.from(text, 'utf8').reverse(),
      decryptString: data => Buffer.from(data).reverse().toString('utf8'),
    },
    resolveScope: async () => ({ project: 'project-binding', worktree: dir }),
    local: async (worktree, remote) => {
      const target = await gitlabLocal(worktree, remote);
      return target && { ...target, headSha: head };
    },
    enterCredential: async () => state.token,
    confirmDisconnect: async () => true,
    confirm: async preview => {
      previews.push(preview);
      return state.confirm(preview);
    },
    fetch: fake,
  };
  const service = createGitLabWorkspace(options);
  const add = (origin = cloud) => service.gitlabConnect({ origin });
  const connect = async () => {
    await service.gitlabSetEnabled(true);
    const account = await add();
    assert.ok(account);
    await service.gitlabSelect({ scope, connectionId: account.id });
    return account;
  };
  return { service, seen, previews, state, add, connect, folder, options, git };
}

test('strict origins, nested remotes, no embedded credentials and no authorization redirects', async () => {
  assert.deepEqual(gitlabRemote('git@gitlab.com:group/sub/project.git'), { origin: cloud, repository: 'group/sub/project' });
  assert.deepEqual(gitlabRemote(`${self}/group/repo.git`), { origin: self, repository: 'group/repo' });
  for (const value of ['https://github.com/group/repo', 'https://token@gitlab.com/group/repo', 'ssh://git@gitlab.com:2222/group/repo',
    'https://gitlab.com/group/%2e%2e/project', 'https://gitlab.com/group/../project', 'http://gitlab.com/group/project']) {
    assert.equal(gitlabRemote(value), undefined);
  }
  let calls = 0;
  const api = gitlabApi(cloud, principal, async (url, init) => {
    assert.equal(new URL(String(url)).origin, cloud);
    assert.equal(init?.redirect, 'error');
    calls++;
    return new Response(null, { status: 302, headers: { location: `${self}/api/v4/user` } });
  });
  await assert.rejects(api.get('user'), /gitlab:UNAVAILABLE/);
  await assert.rejects(api.get('../internal'), /gitlab:BAD_INPUT/);
  assert.equal(calls, 1);
});

test('mixed remotes are local-only until an origin-compatible account is explicitly selected', async t => {
  const f = await fixture(t);
  const disabled = await f.service.gitlabStatus({ workspace: scope.workspace });
  assert.equal(disabled.enabled, false);
  assert.deepEqual(disabled.remotes.map(remote => remote.name), ['lab']);
  assert.equal(disabled.repository, 'group/nested/project');
  assert.equal(f.seen.length, 0);
  await f.service.gitlabSetEnabled(true);
  const account = await f.add();
  assert.ok(account);
  assert.equal(f.seen.length, 1);
  await assert.rejects(f.service.gitlabRead({ scope, query: { kind: 'issues' } }), /gitlab:ACCOUNT_REQUIRED/);
  assert.equal(f.seen.length, 1);
  await assert.rejects(f.add(self), /gitlab:ALREADY_LINKED/);
  assert.equal(f.seen.length, 1);
  f.state.token = secondary;
  const selfAccount = await f.add(self);
  assert.ok(selfAccount);
  assert.deepEqual((await f.service.gitlabStatus({ workspace: scope.workspace })).remotes.map(remote => remote.name), ['lab', 'self']);
  await assert.rejects(f.service.gitlabSelect({ scope, connectionId: selfAccount.id }), /gitlab:ACCOUNT_CHANGED/);
  await assert.rejects(f.service.gitlabConnect({ origin: self, id: account.id, revision: account.revision }), /gitlab:ACCOUNT_CHANGED/);
  await f.service.gitlabSelect({ scope, connectionId: account.id });
  const issues = await f.service.gitlabRead({ scope, query: { kind: 'issues' } });
  assert.equal(issues.items[0].body, '[redacted]');
  assert.ok(f.seen.every(({ url, token }) => token === (url.origin === cloud ? principal : secondary)));
  assert.ok(!(await readFile(join(f.folder, 'gitlab-state-v1.enc'), 'utf8')).includes(principal));
  const before = f.seen.length;
  f.git('remote', 'set-url', 'lab', `${self}/group/nested/project.git`);
  await assert.rejects(f.service.gitlabRead({ scope, query: { kind: 'issues' } }), /gitlab:ACCOUNT_REQUIRED/);
  assert.equal(f.seen.length, before);
});

test('read mapping retains GitLab policy and canonical same-origin outbound links', async t => {
  const f = await fixture(t);
  await f.connect();
  const list = await f.service.gitlabRead({ scope, query: { kind: 'merge-requests', state: 'opened' } });
  const mr = await f.service.gitlabRead({ scope, query: { kind: 'merge-request', number: 2 } });
  assert.equal(list.items[0].mergeStatus, 'mergeable');
  assert.equal(mr.mergeRequest.url, `${cloud}/group/nested/project/-/merge_requests/2`);
  assert.equal(mr.pipeline?.id, 19);
  assert.equal(mr.notes.items[0].id, 17);
  assert.equal((await f.service.gitlabRead({ scope, query: { kind: 'pipelines' } })).items[0].id, 7);
  assert.equal((await f.service.gitlabRead({ scope, query: { kind: 'releases' } })).items[0].url,
    `${cloud}/group/nested/project/-/releases/v1.2`);
});

test('prepare requires GitLab policy; confirmation is one-time and rechecks policy/head', async t => {
  const f = await fixture(t);
  await f.connect();
  f.state.mergeStatus = 'not_approved';
  await assert.rejects(f.service.gitlabPrepare({ scope, mutation: merge }, 'owner'), /gitlab:MERGE_BLOCKED/);
  f.state.mergeStatus = 'mergeable';
  f.state.readOnly = true;
  await assert.rejects(f.service.gitlabPrepare({ scope, mutation: merge }, 'owner'), /gitlab:FORBIDDEN/);
  f.state.readOnly = false;
  f.state.train = true;
  await assert.rejects(f.service.gitlabPrepare({ scope, mutation: merge }, 'owner'), /gitlab:MERGE_BLOCKED/);
  f.state.train = false;
  const first = await f.service.gitlabPrepare({ scope, mutation: merge }, 'owner');
  await assert.rejects(f.service.gitlabConfirm(first, 'other'), /gitlab:STALE/);
  f.state.confirm = async () => { f.state.target = 'c'.repeat(40); return true; };
  const stale = await f.service.gitlabConfirm(first, 'owner');
  assert.equal(stale.status, 'rejected');
  assert.equal(stale.code, 'STALE');
  assert.ok(f.seen.every(entry => entry.method === 'GET'));
  await assert.rejects(f.service.gitlabConfirm(first, 'owner'), /gitlab:STALE/);
  f.state.confirm = async () => true;
  const second = await f.service.gitlabPrepare({ scope, mutation: merge }, 'owner');
  const outcome = await f.service.gitlabConfirm(second, 'owner');
  assert.equal(outcome.status, 'succeeded');
  assert.equal(f.seen.at(-2)?.method, 'PUT');
  assert.equal(f.seen.at(-1)?.url.pathname, '/api/v4/projects/1/merge_requests/2');
});

test('replaced, busy and expired previews cannot dispatch or create an unknown write', async t => {
  const f = await fixture(t);
  await f.connect();
  const prepare = (owner: string) => f.service.gitlabPrepare({ scope, mutation: comment }, owner);
  const old = await prepare('first');
  const active = await prepare('first');
  await assert.rejects(f.service.gitlabConfirm(old, 'first'), /gitlab:STALE/);
  const other = await prepare('second');
  f.state.confirm = async () => false;
  const pending = f.service.gitlabConfirm(active, 'first');
  const busy = await f.service.gitlabConfirm(other, 'second');
  assert.equal(busy.status, 'rejected');
  assert.equal(busy.code, 'BUSY');
  assert.equal((await pending).status, 'cancelled');
  const expires = await prepare('first');
  t.mock.method(Date, 'now', () => expires.expiresAt);
  const expired = await f.service.gitlabConfirm(expires, 'first');
  assert.equal(expired.status, 'rejected');
  assert.equal(expired.code, 'STALE');
  assert.ok(f.seen.every(entry => entry.method === 'GET'));
});

test('create and comment check source/target, block quick actions and verify the resulting record', async t => {
  const f = await fixture(t);
  await f.connect();
  await assert.rejects(f.service.gitlabPrepare({ scope, mutation: { ...comment, body: 'Quote\n /merge' } }, 'owner'), /gitlab:BAD_INPUT/);
  for (const mutation of [create, comment]) {
    const preview = await f.service.gitlabPrepare({ scope, mutation }, 'owner');
    const outcome = await f.service.gitlabConfirm(preview, 'owner');
    assert.equal(outcome.status, 'succeeded');
    assert.ok(outcome.url?.startsWith(cloud));
  }
  assert.equal(f.state.createCount, 1);
});

test('cancellation and platform denial do not create a lock, ambiguous response persists across restart', async t => {
  const f = await fixture(t);
  await f.connect();
  const preview = () => f.service.gitlabPrepare({ scope, mutation: comment }, 'owner');
  f.state.confirm = async () => false;
  assert.equal((await f.service.gitlabConfirm(await preview(), 'owner')).status, 'cancelled');
  assert.ok(f.seen.every(entry => entry.method === 'GET'));
  f.state.confirm = async () => true;
  f.state.denyWrite = true;
  const rejected = await f.service.gitlabConfirm(await preview(), 'owner');
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.code, 'FORBIDDEN');
  f.state.denyWrite = false;
  f.state.loseWrite = true;
  const unknown = await f.service.gitlabConfirm(await preview(), 'owner');
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.url, `${cloud}/group/nested/project/-/merge_requests/2`);
  const restarted = createGitLabWorkspace(f.options);
  const before = f.seen.length;
  await assert.rejects(restarted.gitlabPrepare({ scope, mutation: comment }, 'owner'), /gitlab:OUTCOME_UNKNOWN/);
  assert.equal(f.seen.length, before);
});
