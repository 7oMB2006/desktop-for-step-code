import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { bindWorkerProject, isolationReadiness, resolveWorkerProject, taskScratch, type ProjectGrant } from '../electron/worker-projects';
import { WorkerTasks, type WorkerGrant } from '../electron/worker-tasks';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-worker-project-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'project');
  await mkdir(path);
  const options = { id: 'p1', alias: 'dfsc', access: 'read', isolated: false } as const;
  const project = await bindWorkerProject(path, options);
  const grant: ProjectGrant = { current: () => true, scratch: false, projects: [project] };
  return { root, path, grant, options, project };
}

test('single admission and session scopes survive restart without permitting extra tasks or retention', async t => {
  const { project } = await fixture(t);
  for (const scope of ['task', 'session', 'persistent'] as const) {
    let stored: unknown;
    const grant: WorkerGrant = { projects: [{ ...project, scope }], scratch: false,
      revision: 'one', current: () => true, workers: new Map([['default', 'read']]) };
    const open = () => WorkerTasks.open({ load: async () => structuredClone(stored),
      save: async state => { stored = structuredClone(state); } }, () => grant, async () => 'end_turn');
    let tasks = await open();
    const call = (op: Parameters<typeof tasks.handle>[1]) => tasks.handle('caller', op, new AbortController().signal) as Promise<any>;
    const start = { method: 'dispatch', key: 'a', worker: 'default', workspace: { mode: 'direct', project: project.id }, message: 'read' } as const;
    const outcomes = await Promise.allSettled([call(start), call({ ...start, key: 'b' })]);
    assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, scope === 'persistent' ? 2 : 1);
    await tasks.flush();
    const ref = await call(start);
    const send = { method: 'send', key: 'next', taskId: ref.taskId, previousAttempt: ref.attemptId, message: 'again' } as const;
    if (scope === 'task') await assert.rejects(call(send), /scope/);
    else await call(send);
    await tasks.flush();
    tasks = await open();
    assert.deepEqual(await call(start), ref);
    if (scope !== 'persistent') {
      await assert.rejects(call({ ...start, key: 'c' }), /scope/);
      const latest = await call({ method: 'status', taskId: ref.taskId });
      await assert.rejects(call({ method: 'dispose', taskId: ref.taskId, attemptId: latest.attemptId, action: 'retain' }), /scope/);
    }
  }
});

test('scratch binds once per task and rejects another task, collision or directory replacement', async t => {
  const { root } = await fixture(t);
  const id = randomUUID();
  const dir = await taskScratch(root, id);
  assert.deepEqual(await taskScratch(root, id, dir), dir);
  await assert.rejects(taskScratch(root, id), /EEXIST/);
  await assert.rejects(taskScratch(root, randomUUID(), dir), /scope/);
  await assert.rejects(taskScratch(root, '../project'), /scope/);
  await rename(dir.path, join(root, 'retained'));
  await mkdir(dir.path);
  await assert.rejects(taskScratch(root, id, dir), /scope/);
});

test('non-Git isolation is rejected before admission without falling back to direct or consuming a temporary grant', async t => {
  const { project } = await fixture(t);
  const grant: WorkerGrant = { projects: [{ ...project, isolated: true, scope: 'task' }], scratch: false,
    prepareIsolation: async () => assert.fail('unexpected checkout'),
    revision: 'one', current: () => true, workers: new Map([['default', 'read']]), isolationReadiness };
  const tasks = await WorkerTasks.open({ load: async () => undefined, save: async () => assert.fail('unexpected admission') },
    () => grant, async () => assert.fail('unexpected model call'));
  const discover = async () => tasks.handle('caller', { method: 'discover' }, new AbortController().signal) as Promise<any>;
  assert.equal((await discover()).projects[0].isolation, 'not-git-root');
  await assert.rejects(tasks.handle('caller', { method: 'dispatch', key: 'test', worker: 'default',
    workspace: { mode: 'isolated', project: project.id }, message: 'inspect' }, new AbortController().signal), /isolation-unavailable/);
  await mkdir(join(project.directory.path, '.git'));
  assert.equal((await discover()).projects[0].isolation, 'candidate');
});

test('failed preflight consumes no checkout slot; uncertain Git mutations remain reserved after restart', async t => {
  const { project } = await fixture(t);
  let stored: unknown, mutating = false;
  const grant: WorkerGrant = { projects: [{ ...project, isolated: true }], scratch: false,
    revision: 'one', current: () => true, workers: new Map([['default', 'read']]),
    async prepareIsolation(_task, _source, _current, _previous, record) {
      if (mutating) await record('a'.repeat(40));
      throw new Error('fixture-checkout-failure');
    } };
  const open = () => WorkerTasks.open({ load: async () => structuredClone(stored),
    save: async state => { stored = structuredClone(state); } }, () => grant, async () => 'end_turn');
  let tasks = await open();
  const submit = (key: string) => tasks.handle('caller', { method: 'dispatch', key, worker: 'default',
    workspace: { mode: 'isolated', project: project.id }, message: 'inspect' }, new AbortController().signal);
  for (mutating of [false, true]) {
    for (let n = 0; n < 8; n++) {
      await submit(`${mutating}-${n}`);
      await tasks.flush();
    }
    tasks = await open();
  }
  await assert.rejects(submit('over-limit'), /worker:limit/);
  assert.ok(await submit('true-0'));
});

test('capacity pressure releases only a verified absent, accepted and idle checkout and preserves replay across restart', async t => {
  const { project } = await fixture(t);
  let stored: unknown, valid = true, writer = false, inspected = 0, runs = 0;
  const grant: WorkerGrant = { projects: [{ ...project, isolated: true }], scratch: false,
    revision: 'one', ownerTag: 'a'.repeat(64), current: () => valid, workers: new Map([['default', 'read']]), hasWriter: () => writer,
    async prepareIsolation(task, source, _current, previous) {
      return previous ?? { directory: source, base: 'a'.repeat(40), branch: `dfsc-task-${task}` };
    } };
  const open = () => WorkerTasks.open({ load: async () => structuredClone(stored),
    save: async state => { stored = structuredClone(state); } }, () => grant, async () => { runs++; return 'end_turn'; });
  let tasks = await open();
  const call = (op: Parameters<typeof tasks.handle>[1]) => tasks.handle('caller', op, new AbortController().signal) as Promise<any>;
  const submit = (key: string) => call({ method: 'dispatch', key, worker: 'default',
    workspace: { mode: 'isolated', project: project.id }, message: 'inspect' });
  const first = await submit('0');
  await tasks.flush();
  const latest = await call({ method: 'send', key: 'again', taskId: first.taskId, previousAttempt: first.attemptId, message: 'review' });
  await tasks.flush();
  for (let i = 1; i < 8; i++) { await submit(String(i)); await tasks.flush(); }
  const full = () => assert.rejects(submit('next'), /limit/);
  grant.checkoutGone = async () => { inspected++; return true; };
  await full();
  await call({ method: 'accept', ...latest });
  await full();
  await tasks.recordExit('caller', latest.taskId, latest.attemptId);
  writer = true;
  await full();
  assert.equal(inspected, 0);
  writer = false;
  grant.checkoutGone = async () => { throw Error('cannot verify'); };
  await full();
  grant.checkoutGone = async () => { valid = false; return true; };
  await assert.rejects(submit('next'), /worker:revoked/);
  valid = true;
  let notify!: () => void, resume!: () => void;
  const started = new Promise<void>(resolve => { notify = resolve; });
  const blocked = new Promise<void>(resolve => { resume = resolve; });
  grant.checkoutGone = async () => { notify(); await blocked; return false; };
  const pending = full();
  await started;
  try {
    assert.deepEqual(await submit('0'), first);
    await full();
  } finally { resume(); }
  await pending;
  const beforeRotation = structuredClone(stored);
  grant.checkoutGone = async id => id === first.taskId;
  const admitted = await submit('next');
  await tasks.flush();
  assert.equal(runs, 10);
  tasks = await open();
  assert.deepEqual(await submit('next'), admitted);
  await assert.rejects(submit('one-too-many'), /worker:limit/);
  assert.deepEqual(await submit('0'), first);
  assert.ok((await call({ method: 'result', ...latest })).checkoutReleasedAt);
  await assert.rejects(call({ method: 'dispose', ...latest, action: 'retain' }), /scope/);
  assert.equal(runs, 10);

  stored = beforeRotation;
  grant.revision = 'two';
  grant.ownerTag = 'b'.repeat(64);
  tasks = await open();
  await full();
  grant.ownsReservation = () => false;
  await full();
  grant.ownsReservation = (revision, tag) => revision === 'one' && tag === 'a'.repeat(64);
  await submit('next');
  await tasks.flush();
  assert.equal(runs, 11);
  await assert.rejects(call({ method: 'result', ...latest }), /revoked/);
  await assert.rejects(submit('0'), /revoked/);
});

test('a retired grant can release verified missing worktrees without accepting old tasks or probing revoked roots', async t => {
  const { project } = await fixture(t);
  let stored: unknown, inspected = 0;
  let grant: WorkerGrant = { projects: [{ ...project, isolated: true }], scratch: false,
    revision: randomUUID(), authorizationRevision: randomUUID(), current: () => true, workers: new Map([['default', 'read']]),
    async prepareIsolation(task, directory) { return { directory, base: 'a'.repeat(40), branch: `dfsc-task-${task}` }; },
    async checkoutGone() { inspected++; return true; } };
  const open = () => WorkerTasks.open({ load: async () => structuredClone(stored),
    save: async state => { stored = structuredClone(state); } }, () => grant, async () => 'end_turn');
  let tasks = await open();
  const call = (op: Parameters<typeof tasks.handle>[1]) => tasks.handle('caller', op, new AbortController().signal) as Promise<any>;
  const submit = (key: string) => call({ method: 'dispatch', key, worker: 'default',
    workspace: { mode: 'isolated', project: grant.projects[0].id }, message: 'inspect' });
  const refs = [];
  for (let i = 0; i < 8; i++) {
    const ref = await submit(String(i));
    refs.push(ref);
    await tasks.flush();
    await tasks.recordExit('caller', ref.taskId, ref.attemptId);
  }
  await assert.rejects(submit('next'), /limit/);
  grant.authorizationRevision = randomUUID();
  const other = await fixture(t);
  grant = { ...grant, projects: [{ ...other.project, id: 'different', isolated: true }] };
  await assert.rejects(submit('next'), /limit/);
  assert.equal(inspected, 0);
  grant = { ...grant, projects: [{ ...project, id: 'readded', isolated: true }] };
  await submit('next');
  await tasks.flush();
  assert.equal(inspected, 1);
  tasks = await open();
  await assert.rejects(call({ method: 'accept', ...refs[0] }), /stale|scope/);
  await assert.rejects(call({ method: 'result', ...refs[0] }), /scope/);
  grant = { ...grant, projects: [{ ...project, isolated: true }] };
  assert.equal((await call({ method: 'result', ...refs[0] })).accepted, false);
});

test('discovery by alias and exact directory share one grant, never siblings or children', async t => {
  const { grant, path, root } = await fixture(t);
  const direct = await resolveWorkerProject(grant, { mode: 'direct', cwd: path }, 'read');
  assert.equal(direct.projectId, 'p1');
  assert.deepEqual(await resolveWorkerProject(grant, { mode: 'direct', project: 'dfsc' }, 'read'), direct);
  for (const cwd of [join(root, 'other-worktree'), join(path, 'child')]) {
    await mkdir(cwd);
    await assert.rejects(resolveWorkerProject(grant, { mode: 'direct', cwd }, 'read'), /worker:scope/);
  }
  await assert.rejects(resolveWorkerProject(grant, { mode: 'direct', cwd: path }, 'write'), /worker:scope/);
  await assert.rejects(resolveWorkerProject(grant, { mode: 'isolated', project: 'p1' }, 'read'), /worker:scope/);
  await assert.rejects(resolveWorkerProject(grant, { mode: 'scratch' }, 'read'), /worker:scope/);
});

test('a path replacement and a directory link do not inherit the old project', async t => {
  const { grant, path, root, options } = await fixture(t);
  const moved = join(root, 'original');
  await rename(path, moved);
  await symlink(moved, join(root, 'link'), 'junction');
  await assert.rejects(bindWorkerProject(join(root, 'link'), options), /invalid-scope/);
  await mkdir(path);
  await assert.rejects(resolveWorkerProject(grant, { mode: 'direct', project: 'dfsc' }, 'read'), /worker:scope/);
});

test('ambiguous aliases and a grant revoked during directory validation fail closed', async t => {
  const { grant, project } = await fixture(t);
  const request = { mode: 'direct', project: 'dfsc' } as const;
  await assert.rejects(resolveWorkerProject({ ...grant, projects: [project, { ...project, id: 'dfsc' }] }, request, 'read'),
    /worker:scope/);
  let valid = true;
  const result = resolveWorkerProject({ ...grant, current: () => valid }, request, 'read');
  valid = false;
  await assert.rejects(result, /worker:scope/);
});
