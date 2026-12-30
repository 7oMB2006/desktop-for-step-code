import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { TaskWorkspaces } from '../electron/task-workspaces';
import { randomUUID } from 'node:crypto';
import { bindWorkerProject, checkoutGone, inspectIsolation, taskIsolation } from '../electron/worker-projects';
import { WorkerJournal } from '../electron/worker-journal';
import { WorkerTasks, type WorkerGrant } from '../electron/worker-tasks';
import { directoryIdentity } from '../electron/external-connector-gateway';
import { TaskHookWorkspaces } from '../electron/task-hook-workspaces';
import type { SessionRuntime } from '../electron/session-runtimes';
import { repositoryDiff, repositoryFileDiff } from '../electron/repository-diff';
import { projectionSource } from '../electron/worker-projection';
import { proposeWorkerEdit } from '../electron/worker-edit';
import { WorkerNativeRuntime } from '../electron/worker-native';
import { parseWorkerOperation, workerProtocol } from '../electron/worker-protocol';

test('handoff projects only reviewed bytes, never the private native checkout', {
  skip: process.platform !== 'win32' || process.env.DFSC_TEST_NATIVE_RPC !== '1',
}, async t => {
  const { project, service, git } = await fixture(t);
  const reader = join(process.cwd(), 'runtime', 'windows-worker-read.exe');
  await writeFile(join(project, '.gitignore'), 'cache/\n');
  await writeFile(join(project, 'removed.txt'), 'old\n');
  git(project, 'add', '.gitignore', 'removed.txt');
  git(project, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'before');
  const id = randomUUID(), generation = randomUUID();
  const source = await directoryIdentity(project);
  const binding = await taskIsolation(service, id, source, () => true);
  const cwd = binding.directory.path;
  const write = (file: string, text: string) => writeFile(join(cwd, file), text);
  await mkdir(join(cwd, 'cache'));
  await mkdir(join(cwd, 'src'));
  await write('cache/session.txt', 'ignored');
  await write('.env', 'private');
  await write('local.txt', 'not shared');
  await write('index.txt', 'unapproved modification');
  await write('shared.txt', 'approved\n');
  await write('src/feature.ts', 'export const enabled = true;\n');
  await rename(join(cwd, 'removed.txt'), join(cwd, 'cache/removed.txt'));
  let current = true;
  const controller = new AbortController();
  const open = () => projectionSource(service, reader, id, source, binding, () => current, controller.signal);
  const preview = await open();
  const review = await preview.review(generation);
  assert.equal(review.ignored, 2);
  assert.ok(review.changes.find(c => c.path === 'shared.txt')?.patch.includes('+approved'));
  const selected = ['shared.txt', 'removed.txt', 'src/feature.ts'];
  await assert.rejects(preview.approve(randomUUID(), review.digest, selected), /stale/);
  const manifest = await preview.approve(generation, review.digest, selected);
  assert.doesNotMatch(JSON.stringify(manifest), /private|ignored|unapproved|local\.txt/);
  const read = (await open()).open(structuredClone(manifest));
  assert.equal(await read('list', '.'), 'index.txt\nshared.txt\nsrc/');
  assert.equal(await read('list', 'src'), 'feature.ts');
  assert.equal(await read('read', 'index.txt'), 'base index\n');
  assert.equal(await read('read', 'shared.txt'), 'approved\n');
  assert.equal(await read('read', 'src/feature.ts'), 'export const enabled = true;\n');
  for (const path of ['.git', '.env', 'cache/session.txt', 'local.txt', 'removed.txt', '../shared.txt',
    'src/../local.txt', 'LOCAL.TXT', 'shared.txt.cases.json']) await assert.rejects(read('read', path), /scope/);
  await assert.rejects(proposeWorkerEdit(reader, binding.directory, 'index.txt', 'unapproved',
    'replacement', () => true, controller.signal, read), /scope/);
  const diffGit = service.diffGit.bind(service);
  const altered = t.mock.method(service, 'diffGit', async (...args: Parameters<typeof diffGit>) => {
    const run = await diffGit(...args);
    return async (...command: Parameters<typeof run>) =>
      command[1].includes('cat-file') ? 'unexpected baseline content\n' : run(...command);
  });
  const inconsistent = await open();
  await assert.rejects(inconsistent.open(manifest)('read', 'index.txt'), /stale/);
  await assert.rejects(inconsistent.review(generation), /stale/);
  altered.mock.restore();
  await write('shared.txt', 'changed after approval');
  await assert.rejects(read('read', 'shared.txt'), /stale/);
  await assert.rejects(preview.approve(generation, review.digest, selected), /stale/);
  current = false;
  await assert.rejects(read('list', '.'), /stale/);
});

const execute = promisify(execFile);

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-task-workspaces-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'authorized project');
  const profile = join(root, 'disposable profile');
  const gitConfig = join(root, 'gitconfig');
  await Promise.all([mkdir(project), mkdir(profile), writeFile(gitConfig, '')]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:path|pathext|systemroot|systemdrive|windir|comspec|tmp|tmpdir|temp)$/iu.test(key)));
  Object.assign(env, { HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: root, GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' });
  const git = (path: string, ...args: string[]) => execFileSync('git', ['-C', path, ...args], { env, encoding: 'utf8' }).trim();
  git(project, 'init', '--initial-branch=main');
  git(project, 'config', 'core.autocrlf', 'false');
  await writeFile(join(project, 'shared.txt'), 'base\n');
  await writeFile(join(project, 'index.txt'), 'base index\n');
  git(project, 'add', '--', 'shared.txt', 'index.txt');
  git(project, '-c', 'user.name=Desktop Fixture', '-c', 'user.email=desktop@example.invalid', 'commit', '-m', 'base');
  return { git, env, project, profile, root, service: new TaskWorkspaces(profile) };
}

test('native drain, encrypted handoff and explicit resume survive restart without opening the raw checkout', {
  skip: process.platform !== 'win32' || process.env.DFSC_TEST_NATIVE_RPC !== '1',
}, async t => {
  // Node runs after hooks in registration order. Release SQLite before fixture teardown.
  let journal: WorkerJournal;
  t.after(() => journal?.close());
  const { project, profile, service } = await fixture(t);
  const reader = join(process.cwd(), 'runtime', 'windows-worker-read.exe');
  const cipher = { encrypt: (s: string) => Buffer.from(s).reverse(), decrypt: (b: Buffer) => Buffer.from(b).reverse().toString() };
  journal = await WorkerJournal.open(profile, cipher);
  const grant: WorkerGrant = {
    current: () => true, revision: 'test', workers: new Map([['default', 'read']]), scratch: false,
    projects: [await bindWorkerProject(project, { id: 'repo', access: 'read', isolated: true })],
    hasWriter: () => false, releaseWriter: async () => {},
    prepareIsolation: (...args) => taskIsolation(service, ...args),
    projection: (...args) => projectionSource(service, reader, ...args),
  };
  const messages: string[] = [];
  const reads: string[] = [];
  const open = () => WorkerTasks.open(journal, () => grant, async e => {
    messages.push(e.message);
    if (e.projected) reads.push(await e.projected('read', 'shared.txt'), await e.projected('list', '.'));
    return 'end_turn';
  });
  let tasks = await open();
  const signal = new AbortController().signal;
  const call = (method: string, params: object, caller = 'caller') => tasks.handle(caller,
    parseWorkerOperation({ protocol: workerProtocol, method, params }), signal) as Promise<any>;
  const ref = await call('dispatch', { worker: 'default', key: 'one', message: 'start', workspace: { mode: 'isolated', project: 'repo' } });
  const { taskId, attemptId } = ref;
  await tasks.flush();
  const ready = () => true;
  const row = () => tasks.localRows(() => ({ caller: 'test', model: 'fixture', project, cwd: project }))[0];
  await tasks.recordExit('caller', taskId, attemptId);
  await tasks.transfer(taskId, attemptId, { stop: false }, ready);
  class NativeFixture extends WorkerNativeRuntime {
    override checkpoint() { return undefined; }
    override async start() {}
    override async stop() {}
    override require(): never { return undefined as never; }
  }
  let cwd = '';
  await tasks.startNative(taskId, attemptId, row().generation!, ready, (ticket, authorized) => {
    cwd = ticket.directory.path;
    return new NativeFixture(ticket, { root: profile, node: '', entry: '', environment: () => ({}) }, authorized, () => {});
  });
  const generation = row().generation!;
  await writeFile(join(cwd, 'shared.txt'), 'reviewed\n');
  await writeFile(join(cwd, 'private.txt'), 'private marker');
  await assert.rejects(tasks.reviewNative(taskId, attemptId, generation, ready, signal), /stale/);
  let drained = false;
  await tasks.drainNative(taskId, attemptId, generation, ready, async () => { drained = true; });
  assert.equal(drained, true);
  const review = await tasks.reviewNative(taskId, attemptId, generation, ready, signal);
  await tasks.returnNative(taskId, attemptId, generation, review.digest, ['shared.txt'], 'confirmed brief', ready, signal);
  journal.close();
  journal = await WorkerJournal.open(profile, cipher);
  tasks = await open();
  const status = await call('status', { taskId });
  assert.equal(status.handoffRequired, true);
  assert.equal(status.resumeFrom, undefined);
  await assert.rejects(call('handoff', ref, 'other'), /scope/);
  const handoff = await call('handoff', ref);
  assert.equal(handoff.summary, 'confirmed brief');
  assert.doesNotMatch(JSON.stringify(handoff), /private/);
  assert.deepEqual(messages, ['start']);
  const follow = { taskId, key: 'two', previousAttempt: handoff.resumeFrom, message: 'verify' };
  await assert.rejects(call('send', follow), /stale/);
  await assert.rejects(call('send', { ...follow, acknowledge: 'a'.repeat(64) }), /stale/);
  const next = await call('send', { ...follow, acknowledge: handoff.acknowledge });
  await tasks.flush();
  assert.match(messages[1], /confirmed brief/);
  await assert.rejects(call('handoff', ref), /stale/);
  await assert.rejects(call('send', { ...follow, key: 'again', acknowledge: handoff.acknowledge }), /stale/);
  await call('send', { taskId, key: 'three', previousAttempt: next.attemptId, message: 'continue' });
  await tasks.flush();
  assert.deepEqual(reads, ['reviewed\n', 'index.txt\nshared.txt', 'reviewed\n', 'index.txt\nshared.txt']);
});

test('direct repairs bind a linked worktree to the authorized main root, registration, branch and commit', async t => {
  const { service, project, root, git } = await fixture(t);
  const linked = join(root, 'linked');
  git(project, 'worktree', 'add', '-b', 'linked', linked);
  await assert.rejects(service.projectRevision(linked));
  await assert.rejects(service.projectRevision(linked, [root]));
  const revision = () => service.projectRevision(linked, [project]);
  const original = await revision();
  git(linked, 'switch', '-c', 'changed');
  const changed = await revision();
  assert.notEqual(changed, original);
  git(linked, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'next');
  assert.notEqual(await revision(), changed);
  const admin = git(linked, 'rev-parse', '--absolute-git-dir');
  await writeFile(join(admin, 'gitdir'), join(root, 'other', '.git'));
  await assert.rejects(revision());
});

test('direct worker retention distinguishes a branch change at the very same commit', async t => {
  const { service, project, git } = await fixture(t);
  const before = await service.projectRevision(project);
  const base = git(project, 'rev-parse', 'HEAD');
  git(project, 'switch', '-c', 'other');
  assert.equal(git(project, 'rev-parse', 'HEAD'), base);
  assert.notEqual(await service.projectRevision(project), before);
});

test('worker checkout requires live authorization at registration and rejects changed baselines when resumed', async t => {
  const { service, project, git } = await fixture(t);
  const source = await directoryIdentity(project);
  const id = randomUUID();
  let checks = 0;
  await assert.rejects(taskIsolation(service, id, source, () => ++checks === 1), /scope/);
  assert.equal(git(project, 'branch', '--list', `dfsc-task-${id}`), '');
  const binding = await taskIsolation(service, id, source, () => true);
  assert.equal(binding.base, git(project, 'rev-parse', 'HEAD'));
  assert.deepEqual(await taskIsolation(service, id, source, () => true, binding), binding);
  git(binding.directory.path, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--allow-empty', '-m', 'unique');
  await assert.rejects(taskIsolation(service, id, source, () => true, binding), /scope/);
  assert.notEqual(git(binding.directory.path, 'rev-parse', 'HEAD'), binding.base);
});

test('checkout quota requires the original binding and absence of directory, registration and branch', async t => {
  const { service, project, git, root, profile } = await fixture(t);
  const source = await directoryIdentity(project);
  const cipher = { encrypt: (s: string) => Buffer.from(s).reverse(), decrypt: (b: Buffer) => Buffer.from(b).reverse().toString() };
  let journal = await WorkerJournal.open(profile, cipher);
  let runs = 0, simulateInterrupted = false;
  const grant: WorkerGrant = {
    current: () => true, revision: 'fixture', workers: new Map([['default', 'read']]), scratch: false,
    projects: [await bindWorkerProject(project, { id: 'repo', access: 'read', isolated: true })],
    async prepareIsolation(task, directory, current, previous, record) {
      if (simulateInterrupted) {
        await record('a'.repeat(40));
        throw Error('fixture: incomplete registration');
      }
      return taskIsolation(service, task, directory, current, previous, record);
    },
    checkoutGone: (task, directory, binding, current) => checkoutGone(service, task, directory, binding, current),
  };
  const openTasks = () => WorkerTasks.open(journal, () => grant, async e => {
    e.publish(`reply-${++runs}`);
    return 'end_turn';
  });
  let tasks = await openTasks();
  const call = (op: Parameters<typeof tasks.handle>[1]) => tasks.handle('fixture', op, new AbortController().signal) as Promise<any>;
  const submit = (key: string) => call({ method: 'dispatch', key, worker: 'default',
    workspace: { mode: 'isolated', project: 'repo' }, message: 'inspect' });
  try {
    const first = await submit('first');
    await tasks.flush();
    await call({ method: 'accept', ...first });
    await tasks.recordExit('fixture', first.taskId, first.attemptId);
    simulateInterrupted = true;
    for (let i = 0; i < 7; i++) {
      await submit(`incomplete-${i}`);
      await tasks.flush();
    }
    simulateInterrupted = false;
    await assert.rejects(submit('replacement'), /worker:limit/);
    const id = first.taskId;
    const binding = tasks.checkoutTarget(id, first.attemptId).binding;
    await checkRemoval(id, binding);
    const next = await submit('replacement');
    await tasks.flush();
    assert.equal((await call({ method: 'result', ...next })).summary, 'reply-2');
    journal.close();
    journal = await WorkerJournal.open(profile, cipher);
    tasks = await openTasks();
    assert.deepEqual(await submit('first'), first);
    const result = await call({ method: 'result', ...first });
    assert.equal(result.summary, 'reply-1');
    assert.ok(result.checkoutReleasedAt);
    await assert.rejects(submit('extra'), /worker:limit/);
    assert.equal(runs, 2);
    assert.ok(await service.find(id));
  } finally {
    await tasks.flush();
    journal.close();
  }

  async function checkRemoval(id: string, binding: Awaited<ReturnType<typeof taskIsolation>>) {
    const gone = (current = () => true) => checkoutGone(service, id, source, binding, current);
    const path = binding.directory.path;
    assert.equal(path, join(await realpath(profile), 'task-worktrees', id));
    assert.equal(await gone(), false);
    const parked = join(root, 'parked');
    await rename(path, parked);
    assert.equal(await gone(), false);
    await rename(parked, path);
    assert.equal(await realpath(path), path);
    git(project, 'worktree', 'remove', path);
    assert.equal(await gone(), false);
    await assert.rejects(submit('replacement'), /worker:limit/);
    git(project, 'branch', '-d', binding.branch);
    assert.equal(await gone(), true);
    assert.equal(await gone(() => false), false);
    assert.equal(await checkoutGone(service, id, source, { ...binding, directory: { ...binding.directory, ino: '0' } }, () => true), false);
    await mkdir(path);
    await writeFile(join(path, 'unrelated.txt'), 'keep');
    assert.equal(await gone(), false);
    await assert.rejects(submit('replacement'), /worker:limit/);
    assert.equal(await readFile(join(path, 'unrelated.txt'), 'utf8'), 'keep');
    await rename(path, join(root, 'unrelated'));
  }
});

test('checkout inspection protects untracked, ignored and unique changes without disturbing the index', async t => {
  const { service, project, git, root } = await fixture(t);
  const source = await directoryIdentity(project);
  const id = randomUUID();
  const binding = await taskIsolation(service, id, source, () => true);
  const path = binding.directory.path;
  const inspect = (current = () => true) => inspectIsolation(service, id, source, binding, current);
  const initial = await inspect();
  assert.deepEqual(initial, { checkedAt: initial.checkedAt, state: 'observed', tracked: false,
    ignored: false, untracked: false, headChanged: false, beyondBase: false, sharedTip: true });
  git(path, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'unique');
  await writeFile(join(path, 'shared.txt'), 'changed\n');
  await writeFile(join(path, '.gitignore'), 'ignored\n');
  await writeFile(join(path, 'ignored'), 'private');
  const index = git(path, 'rev-parse', '--path-format=absolute', '--git-path', 'index');
  const bytes = await readFile(index);
  const report = await inspect();
  assert.deepEqual(report, { checkedAt: report.checkedAt, state: 'observed', tracked: true,
    ignored: true, untracked: true, headChanged: true, beyondBase: true, sharedTip: false });
  assert.deepEqual(await readFile(index), bytes);
  git(path, 'branch', 'another-ref');
  const shared = await inspect();
  assert.ok(shared.state === 'observed' && shared.sharedTip && shared.beyondBase);
  let checks = 0;
  assert.notEqual((await inspect(() => ++checks < 4)).state, 'observed');
  await rename(path, join(root, 'saved'));
  await mkdir(path);
  assert.equal((await inspect()).state, 'binding');
  assert.equal(await readFile(join(root, 'saved', 'ignored'), 'utf8'), 'private');
});

test('parallel task worktrees start at the source commit and isolate normal subprocess working directories', async t => {
  const { git, env, project, service } = await fixture(t);
  const head = git(project, 'rev-parse', 'HEAD');
  const branch = git(project, 'symbolic-ref', 'HEAD');
  await writeFile(join(project, 'shared.txt'), 'original unstaged\n');
  await writeFile(join(project, 'index.txt'), 'original staged\n');
  await writeFile(join(project, 'untracked.txt'), 'user-owned\n');
  git(project, 'add', '--', 'index.txt');
  const oldStatus = git(project, 'status', '--porcelain=v1', '-z');
  const oldIndex = await readFile(join(project, '.git', 'index'));

  const [first, second] = await Promise.all([service.create(project), service.create(project)]);
  assert.notEqual(first.path, second.path);
  assert.notEqual(first.branch, second.branch);
  for (const workspace of [first, second]) {
    assert.equal(workspace.project, project);
    assert.equal(git(workspace.path, 'rev-parse', 'HEAD'), head);
    assert.equal(git(workspace.path, 'symbolic-ref', 'HEAD'), `refs/heads/${workspace.branch}`);
    assert.equal(git(workspace.path, 'status', '--porcelain=v1'), '');
    assert.equal(await readFile(join(workspace.path, 'shared.txt'), 'utf8'), 'base\n');
  }
  const edit = (cwd: string, content: string) => execute(process.execPath, ['-e',
    `const fs = require('node:fs'); fs.writeFileSync('shared.txt', process.argv[1]); process.stdout.write(process.cwd())`, content],
  { cwd, env });
  const processes = await Promise.all([edit(first.path, 'first task\n'), edit(second.path, 'second task\n')]);
  assert.deepEqual(await Promise.all(processes.map(p => realpath(p.stdout))), [first.path, second.path]);
  assert.equal(await readFile(join(first.path, 'shared.txt'), 'utf8'), 'first task\n');
  assert.equal(await readFile(join(second.path, 'shared.txt'), 'utf8'), 'second task\n');
  assert.equal(git(first.path, 'diff', '--name-only'), 'shared.txt');
  assert.equal(git(second.path, 'diff', '--name-only'), 'shared.txt');
  const runFirst = await service.diffGit(first);
  const runSecond = await service.diffGit(second);
  await assert.rejects(runFirst(second.path, ['rev-parse', 'HEAD']), /checkout changed/);
  for (const [workspace, run, expected, other] of [[first, runFirst, 'first task', 'second task'],
    [second, runSecond, 'second task', 'first task']] as const) {
    const diff = await repositoryDiff(workspace.path, 'HEAD', run);
    assert.deepEqual(diff.files.map(file => file.path), ['shared.txt']);
    const file = await repositoryFileDiff(workspace.path, 'HEAD', 'shared.txt', run);
    assert.ok(file.rows.some(row => row.text.includes(expected)));
    assert.ok(file.rows.every(row => !row.text.includes(other) && !row.text.includes('original unstaged')));
  }
  assert.equal(git(project, 'rev-parse', 'HEAD'), head);
  assert.equal(git(project, 'symbolic-ref', 'HEAD'), branch);
  assert.deepEqual(await readFile(join(project, '.git', 'index')), oldIndex);
  assert.equal(git(project, 'status', '--porcelain=v1', '-z'), oldStatus);
  assert.equal(await readFile(join(project, 'shared.txt'), 'utf8'), 'original unstaged\n');
  assert.equal(await readFile(join(project, 'index.txt'), 'utf8'), 'original staged\n');
  assert.equal(await readFile(join(project, 'untracked.txt'), 'utf8'), 'user-owned\n');
});

test('choices read local branches and eligible registered worktrees without writing Git or profile data', async t => {
  const { git, project, profile, root, service } = await fixture(t);
  const head = git(project, 'rev-parse', 'HEAD');
  const ordinary = join(root, 'ordinary checkout');
  const missing = join(root, 'missing checkout');
  const detached = join(root, 'detached checkout');
  git(project, 'branch', 'topic/branch');
  git(project, 'tag', 'not-a-branch');
  git(project, 'update-ref', 'refs/remotes/origin/remote-only', head);
  git(project, 'worktree', 'add', ordinary, 'topic/branch');
  git(project, 'worktree', 'add', '-b', 'missing-branch', missing);
  git(project, 'worktree', 'add', '--detach', detached, head);
  await rename(missing, join(root, 'retained checkout'));
  const registration = git(ordinary, 'rev-parse', '--absolute-git-dir');
  const protectedFiles = [join(project, '.git', 'index'), join(registration, 'index'),
    join(ordinary, '.git'), join(registration, 'gitdir')];
  const before = await Promise.all(protectedFiles.map(path => readFile(path)));
  const registered = git(project, 'worktree', 'list', '--porcelain');

  const { branches, worktrees } = await service.choices(project);
  assert.deepEqual(branches, ['main', 'missing-branch', 'topic/branch'].map(name => ({ name, sha: head })));
  assert.equal(worktrees.length, 1);
  const [selected] = worktrees;
  assert.equal(selected.path, ordinary);
  assert.equal(selected.branch, 'topic/branch');
  assert.ok(selected.identity);
  assert.equal(await service.hasLocalBranch(project, 'topic/branch'), true);
  assert.equal(await service.hasLocalBranch(project, 'not-a-branch'), false);
  assert.equal(await service.hasLocalBranch(project, 'origin/remote-only'), false);
  await service.verifyChoice(project, selected);
  await service.verifyChoiceBinding(project, selected);
  await assert.rejects(service.verifyChoiceBinding(project, { ...selected, identity: 'forged' }), /registration changed/);
  await assert.rejects(service.verifyChoice(project, { ...selected, identity: 'forged' }), /selected worktree changed/);
  await assert.rejects(service.verifyChoice(project, { ...selected, path: project }), /selected worktree changed/);
  assert.deepEqual(await readdir(profile), []);
  assert.deepEqual(await Promise.all(protectedFiles.map(path => readFile(path))), before);
  assert.equal(git(project, 'worktree', 'list', '--porcelain'), registered);

  const task = await service.create(project);
  assert.deepEqual((await service.choices(project)).worktrees, [selected]);
  await assert.rejects(service.verifyChoice(project, { ...selected, path: task.path, branch: task.branch }), /selected worktree changed/);
  git(ordinary, 'switch', '-c', 'ordinary-new-branch');
  await assert.rejects(service.verifyChoice(project, selected), /selected worktree changed/);
  assert.deepEqual((await service.choices(project)).worktrees, [{ ...selected, branch: 'ordinary-new-branch' }]);

  const active = { path: selected.path, identity: selected.identity };
  git(ordinary, 'switch', '--detach', head);
  await service.verifyChoice(project, active);
  await service.verifyChoiceBinding(project, active);
  await assert.rejects(service.verifyChoice(project, { ...active, branch: 'ordinary-new-branch' }), /selected worktree changed/);
  assert.deepEqual((await service.choices(project)).worktrees, []);
  await assert.rejects(service.verifyChoice(project, { ...active, path: detached }), /selected worktree changed/);
});

test('ordinary worktree choices reject replaced directories and redirected registrations', async t => {
  const { git, project, root, service } = await fixture(t);
  const ordinary = join(root, 'ordinary checkout');
  git(project, 'worktree', 'add', '-b', 'ordinary', ordinary);
  const [selected] = (await service.choices(project)).worktrees;
  const registration = git(ordinary, 'rev-parse', '--absolute-git-dir');
  const marker = await readFile(join(ordinary, '.git'));
  const retained = join(root, 'retained ordinary checkout');
  await rename(ordinary, retained);
  await mkdir(ordinary);
  await writeFile(join(ordinary, '.git'), marker);
  await assert.rejects(service.verifyChoice(project, selected), /selected worktree changed/);
  await assert.rejects(service.verifyChoiceBinding(project, selected));

  const backlink = join(registration, 'gitdir');
  await writeFile(backlink, `${join(retained, '.git')}\n`);
  await assert.rejects(service.verifyChoice(project, selected), /selected worktree changed/);
  await assert.rejects(service.verifyChoiceBinding(project, selected));
  assert.deepEqual((await service.choices(project)).worktrees.map(choice => choice.path), [retained]);
  await writeFile(backlink, `${join(project, '.git')}\n`);
  assert.deepEqual((await service.choices(project)).worktrees, []);
});

test('batched choices resolve symbolic local branches and skip unborn or redirected worktrees', async t => {
  const { git, project, root, service } = await fixture(t);
  const symbolic = join(root, 'symbolic checkout');
  const unborn = join(root, 'unborn checkout');
  const redirected = join(root, 'redirected checkout');
  git(project, 'worktree', 'add', '-b', 'topic', symbolic);
  git(project, 'worktree', 'add', '-b', 'unborn', unborn);
  git(project, 'worktree', 'add', '-b', 'redirected', redirected);
  git(project, 'symbolic-ref', 'refs/heads/topic-alias', 'refs/heads/topic');
  git(project, 'symbolic-ref', 'refs/heads/topic-chain', 'refs/heads/topic-alias');
  git(symbolic, 'symbolic-ref', 'HEAD', 'refs/heads/topic-chain');
  git(unborn, 'symbolic-ref', 'HEAD', 'refs/heads/not-created');
  const registration = git(redirected, 'rev-parse', '--absolute-git-dir');
  await writeFile(join(registration, 'commondir'), `${root}\n`);

  const { worktrees } = await service.choices(project);
  assert.deepEqual(worktrees.map(({ path, branch }) => ({ path, branch })), [{ path: symbolic, branch: 'topic' }]);
  await service.verifyChoice(project, worktrees[0]);
});

test('choices preserve valid checkout-local configuration and avoid unsafe or redirected configs', async t => {
  const { git, project, profile, root, service } = await fixture(t);
  const ordinary = join(root, 'ordinary checkout');
  const configured = join(root, 'configured checkout');
  const included = join(root, 'included checkout');
  const redirected = join(root, 'configured redirect');
  for (const [branch, path] of [['ordinary', ordinary], ['configured', configured], ['included', included], ['redirected', redirected]])
    git(project, 'worktree', 'add', '-b', branch, path);
  git(project, 'config', 'extensions.worktreeConfig', 'true');
  git(configured, 'config', '--worktree', 'core.autocrlf', 'false');
  git(included, 'config', '--worktree', 'include.path', join(root, 'outside git config'));
  git(redirected, 'config', '--worktree', 'core.worktree', project);

  const { worktrees } = await service.choices(project);
  assert.deepEqual(worktrees.map(choice => choice.path), [configured, ordinary]);
  for (const choice of worktrees) await service.verifyChoice(project, choice);
  git(ordinary, 'config', '--worktree', 'filter.example.smudge', 'exit 1');
  await assert.rejects(service.verifyChoice(project, worktrees[1]), /selected worktree changed/);
  assert.deepEqual((await service.choices(project)).worktrees, [worktrees[0]]);
  assert.deepEqual(await readdir(profile), []);
});

test('task creation uses exactly the selected local branch commit and rejects invalid or stale selections', async t => {
  const { git, project, service } = await fixture(t);
  const before = git(project, 'rev-parse', 'HEAD');
  git(project, 'branch', 'topic/base');
  git(project, 'tag', 'tag-only');
  git(project, '-c', 'user.name=Desktop Fixture', '-c', 'user.email=desktop@example.invalid',
    'commit', '--allow-empty', '-m', 'advance main');
  const head = git(project, 'rev-parse', 'HEAD');
  const base = (await service.choices(project)).branches.find(branch => branch.name === 'topic/base')!;
  assert.deepEqual(base, { name: 'topic/base', sha: before });
  const selected = await service.create(project, base);
  const fallback = await service.create(project);
  assert.equal(git(selected.path, 'rev-parse', 'HEAD'), before);
  assert.equal(git(fallback.path, 'rev-parse', 'HEAD'), head);
  assert.equal(git(project, 'symbolic-ref', '--short', 'HEAD'), 'main');
  git(project, 'branch', '-f', 'topic/base', head);
  const registered = git(project, 'worktree', 'list', '--porcelain');
  for (const candidate of [base, { name: 'main', sha: before }, { name: 'tag-only', sha: before },
    { name: 'topic/base~1', sha: before }, { name: 'refs/heads/main', sha: head }, { name: 'main', sha: 'HEAD' }])
    await assert.rejects(service.create(project, candidate), /selected local branch changed|Invalid task workspace base branch/);
  assert.equal(git(project, 'worktree', 'list', '--porcelain'), registered);
});

test('bindings are atomic, exclusive, durable and never redirect a mismatched session', async t => {
  const { project, profile, service, git } = await fixture(t);
  const [first, second] = await Promise.all([service.create(project), service.create(project)]);
  await assert.rejects(service.bind('wrong-cwd', first, second.path), /does not match/);
  assert.equal(await service.find('wrong-cwd'), undefined);
  const attempts = await Promise.allSettled([
    service.bind('session-a', first, first.path), service.bind('session-b', first, first.path),
  ]);
  assert.deepEqual(attempts.map(item => item.status), ['fulfilled', 'rejected']);
  assert.match(String((attempts[1] as PromiseRejectedResult).reason), /another session/);
  await assert.rejects(service.bind('session-a', second, second.path), /another task workspace/);
  await service.bind('session-a', first, first.path);
  await service.bind('session-b', second, second.path);

  const reopened = new TaskWorkspaces(profile);
  assert.deepEqual(await reopened.associations(), new Map([['session-a', first], ['session-b', second]]));
  assert.deepEqual(await reopened.find('session-a', first.path), first);
  assert.deepEqual(await reopened.find('session-b'), second);
  assert.equal(await reopened.find('session-a', second.path), undefined);
  await reopened.verifyBinding('session-a', first);
  await assert.rejects(reopened.verifyBinding('session-a', second), /binding changed/);
  await assert.rejects(reopened.verifyBinding('unknown-session', first), /binding changed/);
  await reopened.verify(first);
  await reopened.verify(second);
  await writeFile(join(first.path, 'pending.txt'), 'keep me');
  git(first.path, 'switch', '-c', 'manual-branch');
  await assert.rejects(reopened.verify(first), /checkout changed/);
  const preserved = join(profile, 'retained task');
  await rename(first.path, preserved);
  await mkdir(first.path);
  assert.equal(await reopened.find('session-a', first.path), undefined);
  await assert.rejects(reopened.verifyBinding('session-a', first), /repository changed/);
  await assert.rejects(reopened.verify(first), /repository changed/);
  assert.equal(await readFile(join(preserved, 'pending.txt'), 'utf8'), 'keep me');
  assert.equal(git(project, 'rev-parse', '--verify', first.branch), git(project, 'rev-parse', 'HEAD'));
});

test('task Hooks stay closed until durable binding and verify anew after transport replacement', async t => {
  const { profile, project, service } = await fixture(t);
  const task = await service.create(project);
  const worker = { cwd: task.path, rpc: {}, state: { sessionId: 'new-task' } } as SessionRuntime;
  const hooks = new TaskHookWorkspaces(service);
  assert.equal(hooks.required(worker), true);
  assert.equal(hooks.parent(worker), undefined);
  await hooks.stage(worker, task, true);
  assert.equal(hooks.parent(worker), project);
  await assert.rejects(hooks.verify(worker), /binding is unavailable/);
  await assert.rejects(hooks.activate(worker, 'new-task'), /binding changed/);
  await service.bind('new-task', task, worker.cwd);
  await hooks.activate(worker, 'new-task');
  const original = await hooks.verify(worker);

  const transport = worker.rpc;
  const recheck = hooks.verify(worker);
  worker.rpc = {} as SessionRuntime['rpc'];
  await assert.rejects(recheck, /session changed/i);
  await assert.rejects(hooks.verify(worker), /binding is unavailable/);
  await hooks.stage(worker, task, false);
  assert.notEqual(await hooks.verify(worker), original);
  worker.rpc = transport;
  assert.equal(hooks.current(worker), undefined);
  worker.cwd = project;
  assert.equal(hooks.required(worker), true);
  await assert.rejects(hooks.stage(worker, task, false), /directory changed/);
  worker.cwd = task.path;
  worker.state = { ...worker.state!, sessionId: 'wrong-task' };
  await assert.rejects(hooks.stage(worker, task, false), /association changed/);
  worker.state = { ...worker.state, sessionId: 'new-task' };

  const reopened = new TaskHookWorkspaces(new TaskWorkspaces(profile));
  await reopened.stage(worker, task, false);
  assert.equal((await reopened.verify(worker)).workspace, task);
  await rename(join(task.gitDirectory, 'gitdir'), join(task.gitDirectory, 'gitdir.original'));
  await writeFile(join(task.gitDirectory, 'gitdir'), join(project, '.git'));
  await assert.rejects(reopened.verify(worker), /registration changed/);
});

test('inventory reports bound worktrees, local changes and commits unique relative to the current project HEAD', async t => {
  const { git, project, profile, root, service } = await fixture(t);
  const { project: otherProject } = await fixture(t);
  assert.deepEqual(await service.inventory(project), []);
  const [clean, staged, unstaged, untracked, other] = await Promise.all([
    service.create(project), service.create(project), service.create(project), service.create(project), service.create(otherProject),
  ]);
  for (const [sessionId, workspace] of [['clean', clean], ['staged', staged], ['unstaged', unstaged],
    ['untracked', untracked], ['other', other]] as const)
    await service.bind(sessionId, workspace, workspace.path);
  await service.create(project);
  git(project, 'worktree', 'add', '--detach', join(root, 'external checkout'), 'HEAD');

  const author = ['-c', 'user.name=Desktop Fixture', '-c', 'user.email=desktop@example.invalid'];
  git(clean.path, ...author, 'commit', '--allow-empty', '-m', 'first task commit');
  git(clean.path, ...author, 'commit', '--allow-empty', '-m', 'second task commit');
  git(project, ...author, 'commit', '--allow-empty', '-m', 'independent project commit');
  await writeFile(join(staged.path, 'index.txt'), 'staged\n');
  git(staged.path, 'add', '--', 'index.txt');
  await writeFile(join(unstaged.path, 'shared.txt'), 'unstaged\n');
  await writeFile(join(untracked.path, 'new file.txt'), 'untracked\n');
  await utimes(join(clean.path, 'shared.txt'), 946684800, 946684800);

  const protectedFiles = [join(profile, 'task-worktrees', '.session-bindings.json'), join(project, '.git', 'index'),
    ...[clean, staged, unstaged, untracked].map(workspace => join(workspace.gitDirectory, 'index'))];
  const before = await Promise.all(protectedFiles.map(path => readFile(path)));
  const reopened = new TaskWorkspaces(profile);
  assert.deepEqual(await reopened.inventory(project), [
    { sessionId: 'clean', workspace: clean, git: { state: 'ready', dirty: false, uniqueCommits: 2 } },
    { sessionId: 'staged', workspace: staged, git: { state: 'ready', dirty: true, uniqueCommits: 0 } },
    { sessionId: 'unstaged', workspace: unstaged, git: { state: 'ready', dirty: true, uniqueCommits: 0 } },
    { sessionId: 'untracked', workspace: untracked, git: { state: 'ready', dirty: true, uniqueCommits: 0 } },
  ]);
  assert.deepEqual(await reopened.inventory(otherProject), [
    { sessionId: 'other', workspace: other, git: { state: 'ready', dirty: false, uniqueCommits: 0 } },
  ]);
  assert.deepEqual(await Promise.all(protectedFiles.map(path => readFile(path))), before);
  git(project, ...author, 'merge', '--no-ff', '-m', 'integrate task', clean.branch);
  assert.deepEqual((await reopened.inventory(project))[0].git, { state: 'ready', dirty: false, uniqueCommits: 0 });
});

test('inventory reports staged gitlink changes without comparing submodule worktrees', async t => {
  const { git, project, service } = await fixture(t);
  const before = git(project, 'rev-parse', 'HEAD');
  const author = ['-c', 'user.name=Desktop Fixture', '-c', 'user.email=desktop@example.invalid'];
  git(project, ...author, 'commit', '--allow-empty', '-m', 'next submodule revision');
  const after = git(project, 'rev-parse', 'HEAD');
  // A gitlink does not need a submodule checkout to test the superproject index.
  git(project, 'update-index', '--add', '--cacheinfo', `160000,${before},nested`);
  git(project, ...author, 'commit', '-m', 'record initial gitlink');
  const workspace = await service.create(project);
  await service.bind('gitlink', workspace, workspace.path);
  assert.deepEqual((await service.inventory(project))[0].git, { state: 'ready', dirty: false, uniqueCommits: 0 });
  git(workspace.path, 'update-index', '--cacheinfo', `160000,${after},nested`);
  assert.equal(git(workspace.path, 'status', '--porcelain=v1', '--ignore-submodules=all'), '');
  const index = join(workspace.gitDirectory, 'index');
  const staged = await readFile(index);
  assert.deepEqual((await service.inventory(project))[0].git, { state: 'ready', dirty: true, uniqueCommits: 0 });
  assert.deepEqual(await readFile(index), staged);
});

test('worktree creation across services waits for the preceding authorization and survives rejection', async t => {
  const { project, profile, service } = await fixture(t);
  const events: string[] = [];
  const first = service.create(project, {
    id: randomUUID(), record: async () => { events.push('first'); },
    authorize: async () => { throw new Error('authorization revoked'); },
  });
  const second = new TaskWorkspaces(profile).create(project, {
    id: randomUUID(), record: async () => { events.push('second'); }, authorize: async () => {},
  });
  await Promise.all([assert.rejects(first, /authorization revoked/), second]);
  assert.deepEqual(events, ['first', 'second']);
});

test('inventory retains unavailable associations and does not recreate missing Git controls', async t => {
  const { git, project, profile, root, service } = await fixture(t);
  const [missing, moved, ready] = await Promise.all([service.create(project), service.create(project), service.create(project)]);
  await service.bind('missing', missing, missing.path);
  await service.bind('moved', moved, moved.path);
  await service.bind('ready', ready, ready.path);
  await rename(missing.path, join(root, 'retained checkout'));
  git(moved.path, 'switch', '-c', 'no-longer-on-task-branch');
  const unavailable = { state: 'unavailable' };
  const inventory = [
    { sessionId: 'missing', workspace: missing, git: unavailable },
    { sessionId: 'moved', workspace: moved, git: unavailable },
    { sessionId: 'ready', workspace: ready, git: { state: 'ready', dirty: false, uniqueCommits: 0 } },
  ];
  assert.deepEqual(await service.inventory(project), inventory);

  const included = join(root, 'outside git config');
  await writeFile(included, '');
  git(project, 'config', 'extensions.worktreeConfig', 'true');
  git(project, 'config', '--worktree', 'include.path', included);
  const allUnavailable = inventory.map(entry => ({ ...entry, git: unavailable }));
  assert.deepEqual(await service.inventory(project), allUnavailable);
  git(project, 'config', '--worktree', '--unset', 'include.path');
  assert.deepEqual(await service.inventory(project), inventory);

  const controls = join(profile, 'task-worktrees', '.git-options-disabled');
  await unlink(controls);
  assert.deepEqual(await service.inventory(project), allUnavailable);
  await assert.rejects(readFile(controls), { code: 'ENOENT' });
});

test('rejects ineligible source paths without mutating a project', async t => {
  const { project, profile, root, service } = await fixture(t);
  const subdirectory = join(project, 'nested directory');
  await mkdir(subdirectory);
  const alias = join(root, 'alias outside');
  await symlink(project, alias, 'junction');
  await assert.rejects(service.create(subdirectory), /\.git/u);
  await assert.rejects(service.create(alias), /canonical local directories/);
  const inProject = new TaskWorkspaces(project);
  await assert.rejects(inProject.create(project), /overlaps/);
  await assert.rejects(readFile(join(project, 'task-worktrees')), { code: 'ENOENT' });
  const task = await service.create(project);
  await assert.rejects(service.create(task.path), /directory is unavailable/);
  assert.equal(await new TaskWorkspaces(profile).find('unbound-task'), undefined);
});

test('profile aliases recognize both managed paths and cannot retarget the service', async t => {
  const { git, profile, project, root } = await fixture(t);
  const alias = join(root, 'profile alias');
  const other = join(root, 'different profile');
  const canonicalRoot = join(profile, 'task-worktrees');
  const aliasRoot = join(alias, 'task-worktrees');
  await mkdir(other);
  await symlink(profile, alias, 'junction');

  const service = new TaskWorkspaces(alias);
  assert.equal(service.ownsPath(canonicalRoot), true);
  assert.equal(service.ownsPath(aliasRoot), true);
  assert.equal(service.ownsPath(join(profile, 'task-worktrees-other')), false);
  assert.equal(service.ownsPath(join(aliasRoot, '..', 'outside')), false);
  const task = await service.create(project);
  assert.equal(service.ownsPath(task.path), true);
  assert.equal(service.ownsPath(join(aliasRoot, task.branch.slice('dfsc-task-'.length))), true);
  assert.equal(await realpath(task.path), task.path);
  assert.equal(git(task.path, 'symbolic-ref', '--short', 'HEAD'), task.branch);
  await service.bind('alias-task', task, task.path);

  await rename(alias, join(root, 'retained alias'));
  await symlink(other, alias, 'junction');
  assert.equal(service.ownsPath(task.path), true);
  assert.equal(service.ownsPath(join(other, 'task-worktrees')), false);
  await assert.rejects(service.find('alias-task'), /profile location changed/);
  await assert.rejects(service.create(project), /profile location changed/);
  assert.deepEqual(await new TaskWorkspaces(profile).find('alias-task'), task);
  await assert.rejects(readFile(join(other, 'task-worktrees')), { code: 'ENOENT' });
});

test('task checkout and Changes ignore configured external attributes and excludes', async t => {
  const { git, project, root, service } = await fixture(t);
  const attributes = join(root, 'outside attributes');
  const excludes = join(root, 'outside excludes');
  await writeFile(attributes, 'shared.txt eol=crlf\n');
  await writeFile(excludes, 'hidden-by-external.txt\n');
  git(project, 'config', 'core.attributesFile', attributes);
  git(project, 'config', 'core.excludesFile', excludes);
  assert.equal(git(project, 'check-attr', 'eol', '--', 'shared.txt'), 'shared.txt: eol: crlf');
  const task = await service.create(project);
  assert.equal(await readFile(join(task.path, 'shared.txt'), 'utf8'), 'base\n');
  await writeFile(join(task.path, 'hidden-by-external.txt'), 'task output\n');
  const diff = await repositoryDiff(task.path, 'HEAD', await service.diffGit(task));
  assert.deepEqual(diff.files.map(file => file.path), ['hidden-by-external.txt']);
  assert.equal(git(project, 'config', 'core.attributesFile'), attributes);
  assert.equal(git(project, 'config', 'core.excludesFile'), excludes);

  // Ordinary in-repository Git metadata still participates in checkout and diff.
  await writeFile(join(project, '.git', 'info', 'attributes'), 'shared.txt eol=crlf\n');
  await writeFile(join(project, '.git', 'info', 'exclude'), 'hidden-by-project.txt\n');
  const local = await service.create(project);
  assert.equal(await readFile(join(local.path, 'shared.txt'), 'utf8'), 'base\r\n');
  await writeFile(join(local.path, 'hidden-by-project.txt'), 'ignored\n');
  const localDiff = await repositoryDiff(local.path, 'HEAD', await service.diffGit(local));
  assert.deepEqual(localDiff.files, []);
});

test('redirected Git info and alternate object stores cannot escape the project', async t => {
  const { git, project, root, service } = await fixture(t);
  const common = join(project, '.git');
  const external = join(root, 'outside Git data');
  await mkdir(external);
  const before = git(project, 'worktree', 'list', '--porcelain');
  const alternates = join(common, 'objects', 'info', 'alternates');
  await writeFile(alternates, `${external}\n`);
  await assert.rejects(service.create(project), /inside the selected project/);
  assert.equal(git(project, 'worktree', 'list', '--porcelain'), before);

  const local = join(common, 'local object store');
  await mkdir(local);
  await writeFile(alternates, '../local object store\n');
  const task = await service.create(project);
  assert.equal(await readFile(join(task.path, 'shared.txt'), 'utf8'), 'base\n');

  const info = join(common, 'info');
  await rename(info, join(common, 'retained-info'));
  await symlink(external, info, 'junction');
  await writeFile(join(external, 'attributes'), 'shared.txt eol=crlf\n');
  await assert.rejects(service.verify(task), /inside the selected project/);
  await assert.rejects(service.create(project), /inside the selected project/);
  assert.equal(await readFile(join(task.path, 'shared.txt'), 'utf8'), 'base\n');
});

test('redirected Git write directories are rejected before creating a task', async t => {
  for (const name of ['worktrees', 'refs', 'refs/heads', 'logs', 'logs/refs', 'logs/refs/heads', 'reftable']) {
    await t.test(name, async t => {
      const { git, profile, project, root, service } = await fixture(t);
      const common = join(project, '.git');
      const directory = join(common, name);
      const outside = join(root, 'outside Git metadata');
      const original = join(root, 'retained Git directory');
      const refs = () => git(project, 'for-each-ref', '--format=%(refname)', 'refs/heads');
      const registrations = () => git(project, 'worktree', 'list', '--porcelain');
      await mkdir(directory, { recursive: true });
      await mkdir(outside);
      const before = { refs: refs(), registrations: registrations() };
      await rename(directory, original);
      await symlink(outside, directory, 'junction');
      try {
        await assert.rejects(service.create(project), /canonical local directories/);
        assert.deepEqual(await readdir(outside), []);
        assert.deepEqual(await readdir(profile), []);
      } finally {
        await rename(directory, join(root, 'retained redirect'));
        await rename(original, directory);
      }
      assert.deepEqual({ refs: refs(), registrations: registrations() }, before);
    });
  }
});

test('the protected checkout does not run repository hooks or filters', async t => {
  const { git, project, root, service } = await fixture(t);
  const hookDirectory = join(project, '.git', 'hooks');
  const hook = join(hookDirectory, 'post-checkout');
  const marker = join(root, 'hook-ran');
  const literal = `'${marker.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`;
  await writeFile(hook, `#!/bin/sh\nprintf '%s' ran > ${literal}\n`, { mode: 0o700 });
  const task = await service.create(project);
  assert.equal(await readFile(join(task.path, 'shared.txt'), 'utf8'), 'base\n');
  await assert.rejects(readFile(marker), { code: 'ENOENT' });

  git(project, 'config', 'filter.example.smudge', 'exit 1');
  const registrations = git(project, 'worktree', 'list', '--porcelain');
  await assert.rejects(service.create(project), /checkout filters/);
  assert.equal(git(project, 'worktree', 'list', '--porcelain'), registrations);

  git(project, 'config', 'include.path', join(root, 'unrelated synthetic config'));
  await assert.rejects(service.create(project), /self-contained Git configuration/);
  assert.equal(git(project, 'worktree', 'list', '--porcelain'), registrations);
});

test('a replaced Git marker cannot redirect an existing task to a different repository', async t => {
  const { git, project, root, service } = await fixture(t);
  const task = await service.create(project);
  await service.bind('original', task, task.path);
  const unrelated = join(root, 'unrelated project');
  await mkdir(unrelated);
  git(unrelated, 'init', '--initial-branch=main');
  // Git for Windows hides the marker, so opening it with 'w' fails with EPERM.
  const marker = await open(join(task.path, '.git'), 'r+');
  try {
    await marker.truncate(0);
    await marker.writeFile(`gitdir: ${join(unrelated, '.git')}\n`);
  } finally {
    await marker.close();
  }
  await assert.rejects(service.diffGit(task), /registration changed/);
  await assert.rejects(service.bind('unexpected', task, task.path), /registration changed/);
  assert.deepEqual(await service.find('original'), task);
  assert.equal(await service.find('unexpected'), undefined);
});
