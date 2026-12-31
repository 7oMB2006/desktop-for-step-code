import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { resolveGitHubScope } from '../electron/github-scope';

const primary = '/repo';
const project = '/project-handle';
const sessionId = 'session-id';
const scope = { workspace: project, sessionId };
const linked = { project: primary, path: '/linked', identity: 'binding-identity' };
const task = { project: primary, path: '/task' };

function fixture() {
  const worker = { cwd: primary, rpc: {}, status: 'connected', state: { sessionId } };
  const context = {
    worker, owner: project as string | null | undefined,
    saved: undefined as string | undefined,
    registered: true, targetCurrent: true, active: true,
    linked: undefined as typeof linked | undefined, task: undefined as typeof task | undefined,
    duringVerification: () => {},
  };
  const resolve = (input: { workspace: string; sessionId?: string } = scope) => resolveGitHubScope(input, {
    key: path => path,
    registered: path => context.registered && path === project ? path : undefined,
    primary: async () => ({ cwd: primary, isCurrent: async () => context.targetCurrent }),
    activeSession: () => context.active ? context.worker : undefined,
    sessionOwner: () => context.owner,
    savedDirectory: () => context.saved,
    linked: () => context.linked,
    async verifyTaskSession(id, cwd, requireProject) {
      assert.deepEqual([id, cwd, requireProject], [sessionId, worker.cwd, true]);
      context.duringVerification();
      return context.task;
    },
    samePath: async (a, b) => a === b || a === '/legacy-alias' && b === primary,
  });
  return { context, worker, resolve };
}

test('project and unbound primary session scopes keep their existing targets', async () => {
  const { context, worker, resolve } = fixture();
  assert.deepEqual(await resolve({ workspace: project }), { project, worktree: primary });
  assert.deepEqual(await resolve(), { project, worktree: primary, sessionId });
  worker.cwd = '/legacy-alias';
  context.owner = undefined;
  assert.deepEqual(await resolve(), { project, worktree: primary, sessionId });
  context.targetCurrent = false;
  await assert.rejects(resolve({ workspace: project }), { code: 'WORKSPACE_REQUIRED' });
  context.registered = false;
  await assert.rejects(resolve(), { code: 'WORKSPACE_REQUIRED' });
});

test('ordinary history keeps its session account but uses the current project repository', async () => {
  const { context, worker, resolve } = fixture();
  worker.cwd = project;
  assert.deepEqual(await resolve(), { project, worktree: primary, sessionId });
  context.saved = worker.cwd = '/old-shell';
  assert.deepEqual(await resolve(), { project, worktree: primary, sessionId });
  assert.equal(worker.cwd, '/old-shell');
  context.owner = undefined;
  await assert.rejects(resolve(), { code: 'SESSION_CHANGED' });
  context.owner = project;
  context.duringVerification = () => { context.saved = '/changed'; };
  await assert.rejects(resolve(), { code: 'SESSION_CHANGED' });
});

test('linked and managed bindings use the active worktree under its physical primary', async () => {
  const { context, worker, resolve } = fixture();
  worker.cwd = linked.path;
  context.linked = linked;
  assert.deepEqual(await resolve(), { project, worktree: linked.path, sessionId });
  context.linked = undefined;
  context.task = task;
  worker.cwd = task.path;
  assert.deepEqual(await resolve(), { project, worktree: task.path, sessionId });
});

test('unbound paths, spoofed owners and stale primary bindings cannot resolve', async () => {
  const { context, worker, resolve } = fixture();
  worker.cwd = '/unbound';
  await assert.rejects(resolve(), { code: 'SESSION_CHANGED' });
  worker.cwd = linked.path;
  context.linked = { ...linked, project };
  await assert.rejects(resolve(), { code: 'SESSION_CHANGED' });
  context.linked = linked;
  worker.cwd = task.path;
  await assert.rejects(resolve(), { code: 'SESSION_CHANGED' });
  worker.cwd = linked.path;
  for (const owner of ['/other-project', null, undefined]) {
    context.owner = owner;
    await assert.rejects(resolve(), { code: 'SESSION_CHANGED' });
  }
  context.owner = project;
  context.task = task;
  await assert.rejects(resolve(), { code: 'SESSION_CHANGED' });
});

test('verification failure and runtime, RPC, binding or primary changes fail closed', async () => {
  for (const change of [
    ({ context }: ReturnType<typeof fixture>) => { context.active = false; },
    ({ context, worker }: ReturnType<typeof fixture>) => { context.worker = { ...worker }; },
    ({ context }: ReturnType<typeof fixture>) => { context.linked = { ...linked }; },
    ({ worker }: ReturnType<typeof fixture>) => { worker.rpc = {}; },
    ({ worker }: ReturnType<typeof fixture>) => { worker.cwd = '/other'; },
    ({ worker }: ReturnType<typeof fixture>) => { worker.state.sessionId = 'other-id'; },
    ({ context }: ReturnType<typeof fixture>) => { context.targetCurrent = false; },
    () => { throw new Error('Worktree no longer verified'); },
  ]) {
    const f = fixture();
    f.worker.cwd = linked.path;
    f.context.linked = linked;
    f.context.duringVerification = () => change(f);
    await assert.rejects(f.resolve(), { code: 'SESSION_CHANGED' });
  }
});
