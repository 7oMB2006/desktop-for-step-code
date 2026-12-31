import assert from 'node:assert/strict';
import { appendFile, link, mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';
import { buildWindowsWorkerKey } from '../scripts/build-windows-resident-job.mjs';
import { WorkerHost } from '../electron/worker-host';
import { writeWorkerCopy } from '../electron/worker-conversion';
import { WorkerJournal } from '../electron/worker-journal';
import { WorkerTasks, type Attempt, type WorkerGrant } from '../electron/worker-tasks';
import { bindWorkerProject } from '../electron/worker-projects';
import { editDigest, editPatch } from '../electron/worker-edit';
import { unsealConnection } from '../electron/worker-key';
import { requestWorker } from '../electron/worker-channel';
import { acpChannel, probeConnections } from '../electron/worker-client';
import { WorkerAcp } from '../electron/worker-acp';
import type { WorkerSource } from '../electron/worker-routes';

// Protocol tests run before Desktop is built, so never use a helper left in dist.
let keyHelper: string;
if (process.platform === 'win32') {
  let directory: string;
  before(async () => {
    directory = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-journal-key-'));
    keyHelper = join(directory, 'windows-worker-key.exe');
    await buildWindowsWorkerKey(keyHelper);
  });
  after(async () => { if (directory) await removeTestProfile(directory); });
}

// Deterministic stand-in; real safeStorage is exercised by the Electron suite.
const cipher = { encrypt: (text: string) => Buffer.from(text).reverse(),
  decrypt: (bytes: Buffer) => Buffer.from(bytes).reverse().toString() };

test('native reservation is exclusive, fences v2 return and freezes on restart without downgrading the journal', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-native-'));
  let journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  const project = await bindWorkerProject(root, { id: 'project', access: 'read', isolated: true });
  const isolation = { directory: project.directory, base: 'a'.repeat(40), branch: 'dfsc-task-task' };
  const grant: WorkerGrant = { projects: [project], scratch: false, current: () => true, revision: 'one',
    workers: new Map([['default', 'read']]), hasWriter: () => false, prepareIsolation: async () => isolation };
  const seed: Attempt = { taskId: 'task', attemptId: 'attempt', keyHash: 'key', inputHash: 'input',
    caller: 'caller', revision: 'one', worker: 'default', projectId: project.id, control: 'local',
    generation: 'a'.repeat(36), workspace: { mode: 'isolated', project: project.id }, isolation,
    phase: 'end_turn', release: 'confirmed', createdAt: 1, accepted: false };
  await journal.save(undefined, seed);
  const open = () => WorkerTasks.open(journal, () => grant, async () => assert.fail('unexpected execution'));
  const tasks = await open();
  const reserve = () => tasks.reserveNative('task', 'attempt', seed.generation!, () => true);
  grant.hasWriter = () => true;
  await assert.rejects(reserve(), /stale/);
  grant.hasWriter = () => false;
  const [ticket] = await Promise.all([reserve(), assert.rejects(reserve(), /stale/)]);
  assert.notEqual(ticket.generation, seed.generation);
  await assert.rejects(tasks.transfer('task', 'attempt', { generation: ticket.generation }, () => true), /stale/);
  await assert.rejects(tasks.privateTurn('task', 'attempt', ticket.generation, 'test', () => true), /stale/);
  await journal.save(undefined, { ...seed, taskId: 'other', attemptId: 'other', keyHash: 'other', recorded: true },
    undefined, undefined, [{ kind: 'request', text: 'other' }]);
  journal.close();
  journal = await WorkerJournal.open(root, cipher);
  const recovered = await open();
  const status = await recovered.handle('caller', { method: 'status', taskId: 'task' }, new AbortController().signal);
  assert.equal((status as { control: string }).control, 'frozen');
  assert.ok(!JSON.stringify(status).includes(ticket.id));
  const db = new DatabaseSync(join(root, 'tasks.sqlite'), { readOnly: true });
  try { assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 4); }
  finally { db.close(); }
});

test('dispatch projects only opted-in public history; restart, retries and viewing cannot execute or renew a lease', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-observe-'));
  let journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  const grant: WorkerGrant = { projects: [], scratch: true, current: () => true, revision: 'one',
    workers: new Map([['default', 'read']]), profiles: new Map([['default', { name: 'test', instructions: 'internal-only' }]]) };
  let executions = 0;
  const open = () => WorkerTasks.open(journal, () => grant, async e => {
    executions++;
    assert.match(e.message, /internal-only/);
    e.publish('first ');
    e.publish('paragraph');
    e.progress({ id: 'x', action: 'list', status: 'in_progress' });
    e.progress({ id: 'x', action: 'list', status: 'completed' });
    e.publish('last');
    if (executions === 2) {
      await new Promise<void>(resolve => e.signal.addEventListener('abort', () => resolve()));
      return 'cancelled';
    }
    return 'end_turn';
  });
  let tasks = await open();
  const dispatch = (key: string) => tasks.handle('caller', { method: 'dispatch', worker: 'default',
    key, title: 'Inspect tests', workspace: { mode: 'scratch' }, message: 'public request', lease: 'wait' }, new AbortController().signal);
  const row = (id: string) => tasks.localRows(() => ({ caller: 'test', project: 'test', model: 'step-5', cwd: root }))
    .find(r => r.attemptId === id)!;
  const read = (id: string, cursor = 0) => tasks.localTimeline(row(id), id, cursor);
  const legacy = await dispatch('before') as { attemptId: string };
  await tasks.flush();
  assert.deepEqual(read(legacy.attemptId).events, []);
  grant.recordConversation = true;
  grant.identity = { preset: 'Codex', name: 'Original caller', color: '#168578', border: 'stripe' };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ref = await dispatch('after') as { attemptId: string };
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(44000);
  const page = read(ref.attemptId);
  assert.deepEqual(page.events.map(e => e.kind), ['request', 'reply', 'tool', 'tool', 'reply']);
  assert.equal(page.events[0].text, 'public request');
  assert.deepEqual(page.events[0].identity, grant.identity);
  assert.equal(page.reading?.summary, undefined);
  assert.doesNotMatch(JSON.stringify(page.reading), /privateTurns|patch|generation|cwd|caller/);
  grant.identity = { ...grant.identity, name: 'Renamed caller' };
  assert.equal(page.events[1].text, 'first paragraph');
  assert.doesNotMatch(JSON.stringify(page), /internal-only/);
  assert.throws(() => tasks.localTimeline(row(ref.attemptId), legacy.attemptId, 0), /stale/);
  t.mock.timers.tick(1000);
  await tasks.flush();
  assert.equal(read(ref.attemptId, page.cursor).events[0].text, 'cancelled');
  journal.close();
  journal = await WorkerJournal.open(root, cipher);
  tasks = await open();
  assert.deepEqual(await dispatch('after'), ref);
  assert.equal(executions, 2);
  assert.equal(read(ref.attemptId).events.filter(e => e.kind === 'request').length, 1);
  assert.equal(read(ref.attemptId).events[0].identity?.name, 'Original caller');
  assert.equal(read(legacy.attemptId).recorded, false);
  assert.throws(() => read(ref.attemptId, -1), /invalid-input/);
  grant.recordConversation = false;
  assert.throws(() => read(ref.attemptId), /scope/);
  grant.recordConversation = true;
  const third = await dispatch('final') as { taskId: string; attemptId: string };
  await tasks.flush();
  assert.equal(read(third.attemptId).events[0].identity?.name, 'Renamed caller');
  const clear = (ready = true) => tasks.clearTimeline(row(third.attemptId), third.attemptId, () => ready);
  await assert.rejects(clear(), /stale/);
  await tasks.handle('caller', { method: 'accept', ...third }, new AbortController().signal);
  await tasks.recordExit('caller', third.taskId, third.attemptId);
  assert.deepEqual(read(third.attemptId).events.slice(-2).map(e => e.text), ['end_turn', 'accepted']);
  await assert.rejects(clear(false), /stale/);
  assert.equal(row(third.attemptId).title, 'Inspect tests');
  await clear();
  assert.equal(row(third.attemptId).title, undefined);
  assert.equal(read(third.attemptId).cleared, true);
  assert.deepEqual(journal.timeline(third.attemptId, 0), []);
  assert.equal(journal.answer(third.attemptId), 'first paragraphlast');
  assert.deepEqual(await dispatch('final'), third);
  assert.equal(executions, 3);
  assert.throws(() => journal.appendEvent(third.attemptId, { kind: 'request', text: 'late' }), /stale/);
  const db = new DatabaseSync(join(root, 'tasks.sqlite'), { readOnly: true });
  try { assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 4); }
  finally { db.close(); }
});

test('local timeline commits with intent, preserves order across restart and recycles only reply bodies', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-timeline-'));
  let journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  const a: Attempt = { attemptId: 'a', taskId: 't', caller: 'caller', revision: 'rev', worker: 'explorer',
    workspace: { mode: 'scratch' }, keyHash: 'key', inputHash: 'input', phase: 'running', accepted: false, createdAt: 1 };
  await assert.rejects(journal.save(null, a, undefined, undefined, [{ kind: 'reply', text: 'orphan' }]), /stale/);
  assert.deepEqual((await journal.load()).attempts, []);
  await journal.save(null, a, undefined, undefined, [{ kind: 'request', text: 'original task' }]);
  journal.appendEvent('a', { kind: 'tool', text: 'read' });
  journal.appendEvent('a', { kind: 'reply', text: 'public answer' });
  const ready = { ...a, phase: 'end_turn', accepted: true, disposition: 'recycle', release: 'confirmed' } as const;
  await journal.save(null, ready, 'public answer');
  const size = journal.inventoryBytes().get('a')!.replies;
  assert.ok(size > journal.answerBytes('a')!);
  journal.close();
  journal = await WorkerJournal.open(root, cipher);
  assert.deepEqual(journal.timeline('a', 1).map(e => e.text), ['read', 'public answer']);
  assert.throws(() => journal.recycle({ ...ready, caller: 'other' }), /stale/);
  assert.equal(journal.timeline('a', 2)[0].text, 'public answer');
  journal.recycle({ ...ready, decision: 'approved' });
  assert.deepEqual(journal.timeline('a', 0).map(e => [e.seq, e.kind]), [[1, 'request'], [2, 'tool'], [4, 'state']]);
  assert.equal(journal.answer('a'), undefined);
  assert.equal(journal.inventoryBytes().get('a')!.replies, 0);
  assert.throws(() => journal.appendEvent('a', { kind: 'reply', text: 'late' }), /stale/);
});

test('a released checkpoint resumes from the public report after reopening the encrypted journal', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-checkpoint-'));
  let journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  const project = await bindWorkerProject(root, { id: 'project', access: 'read', isolated: false });
  const grant: WorkerGrant = { projects: [project], scratch: false, current: () => true, revision: 'one',
    workers: new Map([['default', 'read']]), hasWriter: () => false, recordConversation: true };
  const signal = new AbortController().signal;
  const tasks = await WorkerTasks.open(journal, () => grant, async e => {
    e.modelLimits?.({ contextWindow: 65536, maxTokens: 8192, source: 'fallback' });
    e.modelRequest?.();
    e.publish('x'.repeat(16000));
    e.forcedFinish?.('time');
    e.publish('remaining: check tests');
    return 'end_turn';
  });
  const ref = await tasks.handle('agent', { method: 'dispatch', key: 'first', message: 'original prompt',
    worker: 'default', workspace: { mode: 'direct', project: project.id } }, signal) as any;
  await tasks.flush();
  await tasks.recordExit('agent', ref.taskId, ref.attemptId);
  journal.close();
  journal = await WorkerJournal.open(root, cipher);
  assert.deepEqual(journal.timeline(ref.attemptId, 0).filter(e => e.kind === 'reply').map(e => e.text),
    ['x'.repeat(16000), 'remaining: check tests']);
  const messages: string[] = [];
  const restarted = await WorkerTasks.open(journal, () => grant, async e => {
    if (!e.continuation) messages.push(e.message);
    return 'end_turn';
  });
  await restarted.handle('agent', { method: 'send', key: 'second', taskId: ref.taskId,
    previousAttempt: ref.attemptId, message: 'continue now' }, signal);
  await restarted.flush();
  assert.equal(messages.length, 1);
  assert.match(messages[0], /remaining: check tests[\s\S]+continue now/);
  assert.doesNotMatch(messages[0], /original prompt/);
});

const edit = { path: 'test.js', identity: '1:2:3:4:5:6:7', before: 'x = ;', after: 'x = 1;' };
test('original repair requires explicit location, checks live authority, and serializes commits by directory', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-direct-edit-'));
  const journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  const project = await bindWorkerProject(root, { id: 'source', access: 'read', isolated: true, repairs: true });
  let base = 'branch:1', writes = 0, writing = 0, peak = 0;
  const grant: WorkerGrant = {
    ownerTag: 'a'.repeat(64), authorizationRevision: 'a'.repeat(36), projects: [project], revision: 'one',
    workers: new Map([['repair', 'read']]), current: () => true, scratch: true,
    policy: { preset: 'full-access', reviewer: 'caller' },
    projectRevision: async () => base,
    async applyEdit(directory, _file, current) {
      assert.deepEqual(directory, project.directory);
      peak = Math.max(peak, ++writing);
      await new Promise(resolve => setTimeout(resolve, 20));
      writing--;
      if (!current()) return 'stale';
      writes++;
      return 'applied';
    },
  };
  const tasks = await WorkerTasks.open(journal, () => grant, async e => {
    assert.equal(e.directRepair, true);
    assert.ok(e.propose?.(edit));
    e.publish('proposal');
    return 'end_turn';
  });
  const call = (op: Parameters<typeof tasks.handle>[1], caller = 'one') =>
    tasks.handle(caller, op, new AbortController().signal) as Promise<any>;
  const start = (key: string, caller?: string) => call({ method: 'dispatch', key, message: key, worker: 'repair',
    workspace: { mode: 'direct', cwd: root } }, caller);
  await assert.rejects(start('legacy'), /scope/);
  project.directRepairs = true;
  project.scope = 'persistent';
  await assert.rejects(start('temporary'), /scope/);
  project.approvedRepair = 'direct';
  const scoped = await start('scoped', 'on-demand');
  await tasks.flush();
  const held = await call({ method: 'result', ...scoped }, 'on-demand');
  assert.equal(held.edit.state, 'pending');
  assert.equal(held.policy.preset, 'ask');
  assert.equal(held.policy.reviewer, 'local');
  assert.equal(held.review, undefined);
  assert.equal(writes, 0);
  await assert.rejects(tasks.setPolicy({ type: 'worker-policy', ...scoped, binding: 'fixture',
    version: held.policy.version, policy: { preset: 'full-access', reviewer: 'caller' } }, () => true), /scope/);
  const decision = { type: 'edit' as const, ...scoped, digest: editDigest(edit), approve: true };
  for (const source of ['automatic', 'caller'] as const)
    await assert.rejects(tasks.decideEdit(decision, () => true, { source, caller: 'on-demand', version: held.policy.version }), /scope/);
  delete project.approvedRepair;
  await assert.rejects(tasks.decideEdit(decision, () => true), /scope/);
  assert.equal(writes, 0);
  delete project.scope;
  project.direct = false;
  await assert.rejects(start('isolated-only'), /scope/);
  project.direct = true;
  await assert.rejects(call({ method: 'dispatch', key: 'scratch', message: 'scratch', worker: 'repair',
    workspace: { mode: 'scratch' } }), /scope/);
  const [first, second] = await Promise.all([start('first'), start('second', 'two')]);
  await tasks.flush();
  assert.equal((await call({ method: 'result', ...first })).edit.state, 'applied');
  assert.equal((await call({ method: 'result', ...second }, 'two')).edit.state, 'applied');
  assert.equal(peak, 1);
  assert.equal(writes, 2);
  const resume = { method: 'resume_check', ...first, cwd: root };
  await assert.rejects(call(resume), /stale/);
  await call({ method: 'accept', ...first, disposition: 'retain' });
  const retain = () => tasks.decide({ type: 'decide', ...first, request: 'retain', approve: true }, () => true);
  await assert.rejects(retain(), /unconfirmed/);
  await tasks.recordExit('one', first.taskId, first.attemptId);
  await retain();
  assert.equal((await call(resume)).worker, 'repair');
  await assert.rejects(call({ ...resume, cwd: join(root, 'other') }), /stale/);
  delete project.directRepairs;
  await assert.rejects(call(resume), /scope/);
  project.directRepairs = true;
  grant.policy = { preset: 'ask', reviewer: 'local' };
  const pending = await start('review');
  await tasks.flush();
  const approve = () => tasks.decideEdit({ ...pending, type: 'edit', digest: editDigest(edit), approve: true }, () => true);
  delete project.directRepairs;
  await assert.rejects(approve(), /scope/);
  project.directRepairs = true;
  grant.authorizationRevision = 'b'.repeat(36);
  await assert.rejects(approve(), /stale/);
  grant.authorizationRevision = 'a'.repeat(36);
  base = 'branch:2';
  await approve();
  assert.equal((await call({ method: 'result', ...pending })).edit.state, 'stale');
  assert.equal(writes, 2);
});

test('batch repair binds all files to the approval and freezes partial writes', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-batch-'));
  const journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  const project = { ...await bindWorkerProject(root, { id: 'project', isolated: true, access: 'read' }), repairs: true };
  const writes: string[] = [];
  const grant: WorkerGrant = {
    ownerTag: 'b'.repeat(64), projects: [project], revision: 'one', scratch: false,
    policy: { preset: 'approve-for-me', reviewer: 'caller' },
    workers: new Map([['repair', 'read']]), current: () => true,
    async prepareIsolation(id, _source, _current, previous) {
      return previous ?? { directory: project.directory, base: 'a'.repeat(40), branch: `dfsc-task-${id}` };
    },
    async applyEdit(_directory, item) { writes.push(item.path); return writes.length === 1 ? 'applied' : 'stale'; },
  };
  const tasks = await WorkerTasks.open(journal, () => grant, async e => {
    assert.ok(e.propose?.(edit));
    assert.equal(e.propose?.({ ...edit, path: 'TEST.JS' }), false);
    assert.ok(e.propose?.({ ...edit, path: 'other.js' }));
    return 'end_turn';
  });
  const call = (op: Parameters<typeof tasks.handle>[1]) => tasks.handle('agent', op, new AbortController().signal) as Promise<any>;
  const ref = await call({ method: 'dispatch', key: 'batch', message: 'fix', worker: 'repair',
    workspace: { mode: 'isolated', project: project.id } });
  await tasks.flush();
  const { policy, review } = await call({ method: 'status', taskId: ref.taskId });
  assert.equal(review.patches.length, 2);
  assert.deepEqual(writes, []);
  const decision = { ...ref, method: 'review_edit', version: policy.version, decision: 'allow' };
  await assert.rejects(call({ ...decision, digest: editDigest(edit) }), /stale/);
  await assert.rejects(call({ ...decision, digest: review.digest }), /stale/);
  await assert.rejects(call({ ...decision, digest: review.digest, fileCount: 3 }), /stale/);
  assert.deepEqual(writes, []);
  const result = await call({ ...decision, digest: review.digest, fileCount: 2 });
  assert.equal(result.edit.state, 'unknown');
  assert.deepEqual(writes, ['test.js', 'other.js']);
  await assert.rejects(call({ method: 'accept', ...ref }), /stale/);
  await assert.rejects(call({ method: 'dispose', ...ref, action: 'archive' }), /stale/);
});

test('repair presets, delegated review and live session changes are bound to caller, attempt and policy generation', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-review-'));
  const journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  const options = { id: 'project', isolated: true, access: 'read' } as const;
  const project = { ...await bindWorkerProject(root, options), repairs: true };
  let writes = 0;
  const grant: WorkerGrant = {
    ownerTag: 'b'.repeat(64), projects: [project], revision: 'one', scratch: false, recordConversation: true,
    policy: { preset: 'approve-for-me', reviewer: 'caller' },
    workers: new Map([['repair', 'read']]), current: () => true,
    async prepareIsolation(id, _source, _current, previous) {
      return previous ?? { directory: project.directory, base: 'a'.repeat(40), branch: `dfsc-task-${id}` };
    },
    async applyEdit(_target, _edit, valid) { assert.ok(valid()); writes++; return 'applied'; },
  };
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const tasks = await WorkerTasks.open(journal, () => grant, async e => {
    if (e.message === 'pause') await gate;
    assert.ok(e.propose?.({ ...edit, path: ['routine', 'forced'].includes(e.message) ? 'src/test.js' : 'package.json' }));
    if (e.message === 'forced') {
      e.modelLimits?.({ contextWindow: 65536, maxTokens: 4096, source: 'fallback' });
      e.modelRequest?.(4096);
      e.forcedFinish?.('tools');
      e.publish('Proposed a fix; tests still pending.');
    }
    return 'end_turn';
  });
  const call = (op: Parameters<typeof tasks.handle>[1], caller = 'caller') =>
    tasks.handle(caller, op, new AbortController().signal) as Promise<any>;
  const start = (key: string) => call({ method: 'dispatch', key, message: key, worker: 'repair',
    workspace: { mode: 'isolated', project: project.id } });
  const status = (ref: { taskId: string }) => call({ method: 'status', taskId: ref.taskId });
  const first = await start('routine');
  await tasks.flush();
  assert.equal((await status(first)).edit.state, 'applied');
  const forced = await start('forced');
  await tasks.flush();
  assert.equal((await status(forced)).edit.state, 'pending');
  assert.match((await status(forced)).review.patch, /src\/test\.js/);
  assert.equal((await status(forced)).budget.forcedFinish, 'tools');
  const checkpoint = await status(forced);
  await call({ method: 'review_edit', ...forced, version: checkpoint.policy.version, digest: checkpoint.review.digest, decision: 'deny' });
  await assert.rejects(call({ method: 'accept', ...forced }), /partial-result/);
  await call({ method: 'accept', ...forced, acceptPartial: true });
  const second = await start('sensitive');
  await tasks.flush();
  const { policy, review } = await status(second);
  assert.match(review.patch, /package\.json/);
  const reply = { method: 'review_edit', ...second, version: policy.version, digest: review.digest, decision: 'allow' };
  await assert.rejects(call(reply, 'another'), /stale|scope/);
  await assert.rejects(call({ ...reply, digest: 'c'.repeat(64) }), /stale/);
  assert.equal((await call(reply)).edit.state, 'applied');
  await assert.rejects(call(reply), /stale/);
  const waiting = await start('pending');
  await tasks.flush();
  const change = { type: 'worker-policy', ...waiting, binding: 'local', version: (await status(waiting)).policy.version,
    policy: { preset: 'full-access', reviewer: 'caller' } };
  await tasks.setPolicy(change, () => true);
  await assert.rejects(tasks.setPolicy(change, () => true), /stale/);
  await assert.rejects(call({ ...reply, ...waiting, version: change.version }), /stale/);
  assert.equal((await status(waiting)).review, undefined);
  assert.equal((await status(waiting)).edit.state, 'pending');
  assert.equal(writes, 2);
  const running = await start('pause');
  const initial = (await status(running)).policy;
  assert.equal(initial.preset, 'approve-for-me');
  await tasks.setPolicy({ ...change, ...running, version: initial.version }, () => true);
  resume();
  await tasks.flush();
  assert.equal((await status(running)).edit.state, 'applied');
  assert.equal(writes, 3);
  const follow = await call({ method: 'send', taskId: running.taskId, previousAttempt: running.attemptId, key: 'again', message: 'again' });
  await tasks.flush();
  assert.equal((await status(follow)).policy.preset, 'full-access');
  assert.equal(writes, 4);
  for (const decision of ['deny', 'escalate'] as const) {
    const ref = await start(decision);
    await tasks.flush();
    const pending = await status(ref);
    const detail = () => tasks.localDetail(tasks.localRows(() => ({
      caller: 'caller', model: 'test', project: 'fixture', cwd: root,
    })).find(row => row.taskId === ref.taskId)!);
    assert.equal(detail().callerReview, true);
    const result = await call({ ...reply, ...ref, decision, version: pending.policy.version });
    assert.equal(result.edit.state, decision === 'deny' ? 'rejected' : 'pending');
    assert.equal(result.review, undefined);
    assert.equal(detail().callerReview, undefined);
    await assert.rejects(call({ ...reply, ...ref, version: pending.policy.version }), /stale/);
  }
  assert.equal(writes, 4);
});
test('one isolated repair survives follow-up, private handoff, exact review, verification and restart', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-roundtrip-'));
  let journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  const source = join(root, 'source'), checkout = join(root, 'checkout');
  await mkdir(source);
  await mkdir(checkout);
  const options = { id: 'project', isolated: true, access: 'read' } as const;
  const project = { ...await bindWorkerProject(source, options), repairs: true };
  const { directory } = await bindWorkerProject(checkout, options);
  let created = 0, applied = 0;
  const executions: string[] = [];
  const grant: WorkerGrant = {
    ownerTag: 'b'.repeat(64), projects: [project], revision: 'one', scratch: false, recordConversation: true,
    workers: new Map([['repair', 'read']]), current: () => true, releaseWriter: async () => {},
    async prepareIsolation(id, _source, _current, previous) {
      if (previous) return previous;
      created++;
      return { directory, base: 'a'.repeat(40), branch: `dfsc-task-${id}` };
    },
    async applyEdit(target, proposal, current) {
      assert.deepEqual(target, directory);
      assert.deepEqual(proposal, edit);
      assert.ok(current());
      applied++;
      return 'applied';
    },
  };
  const open = () => WorkerTasks.open(journal, () => grant, async e => {
    assert.deepEqual(e.project.directory, directory);
    executions.push(e.message);
    if (e.message === 'private-marker') assert.equal(e.propose, undefined);
    if (e.message.endsWith('request-fix')) {
      assert.equal(e.continuation, false);
      assert.ok(e.propose?.(edit));
    }
    e.publish(`reply-${executions.length}`);
    return 'end_turn';
  });
  let tasks = await open();
  const call = (op: Parameters<typeof tasks.handle>[1]) =>
    tasks.handle('caller', op, new AbortController().signal) as Promise<any>;
  const first = await call({ method: 'dispatch', key: 'start', message: 'inspect', worker: 'repair',
    workspace: { mode: 'isolated', project: project.id } });
  const { taskId } = first;
  const send = async (previousAttempt: string, message: string) => {
    const ref = await call({ method: 'send', key: message, taskId, previousAttempt, message });
    await tasks.flush();
    assert.equal(ref.taskId, taskId);
    return ref;
  };
  const row = () => tasks.localRows(() => ({ caller: 'test', model: 'test', project: 'fixture', cwd: source }))[0];
  await tasks.flush();
  const second = await send(first.attemptId, 'investigate');
  await tasks.transfer(taskId, second.attemptId, { stop: false }, () => true);
  const generation = row().generation!;
  await tasks.privateTurn(taskId, second.attemptId, generation, 'private-marker', () => true);
  await tasks.transfer(taskId, second.attemptId, { generation, summary: 'approved-marker' }, () => true);
  await assert.rejects(send(second.attemptId, 'obsolete'), /stale/);
  const third = await send((await call({ method: 'status', taskId })).resumeFrom, 'request-fix');
  assert.match(executions[3], /approved-marker/);
  assert.doesNotMatch(executions[3], /private-marker|reply-3/);
  await assert.rejects(call({ method: 'accept', ...third }), /stale/);
  assert.equal(applied, 0);
  await tasks.decideEdit({ type: 'edit', ...third, digest: editDigest(edit), approve: true }, () => true);
  const fourth = await send(third.attemptId, 'verify');
  assert.equal((await call({ method: 'accept', ...fourth })).accepted, true);
  journal.close();
  journal = await WorkerJournal.open(root, cipher);
  tasks = await open();
  assert.equal(row().accepted, true);
  assert.equal((await call({ method: 'result', ...third })).edit.state, 'applied');
  const pages = [first, second, third, fourth].map(ref => tasks.localTimeline(row(), ref.attemptId, 0));
  assert.deepEqual(pages.map(p => p.reading?.history.position), [1, 2, 3, 4]);
  assert.doesNotMatch(JSON.stringify(pages), /private-marker|approved-marker|reply-3/);
  assert.deepEqual([created, applied, executions.length], [1, 1, 5]);
});

test('repair proposals must fit the encrypted journal and the local diff viewer', () => {
  assert.match(editPatch(edit), /\+x = 1;/);
  for (const [before, after] of [['x\r\n', 'x\n'], ['x', 'x\u200b'], ['x', 'a'.repeat(12000)],
    [('\\'.repeat(8000) + '\n').repeat(4), ('"'.repeat(8000) + '\n').repeat(4)]]) {
    assert.throws(() => editPatch({ ...edit, before, after }), /scope/);
  }
});

test('repair approval binds one attempt, blocks early disposal and freezes interrupted writes across restart', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-edit-'));
  const source = join(root, 'source'), checkout = join(root, 'checkout');
  await mkdir(source);
  await mkdir(checkout);
  const options = { id: 'project', isolated: true, access: 'read' } as const;
  const project = { ...await bindWorkerProject(source, options), repairs: true };
  const { directory } = await bindWorkerProject(checkout, options);
  let journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  let writes = 0, authorized = true;
  const grant: WorkerGrant = {
    ownerTag: 'a'.repeat(64), projects: [project], revision: 'one', scratch: false,
    workers: new Map([['repair', 'read']]), current: () => authorized,
    async prepareIsolation(id, _source, _current, previous) {
      return previous ?? { directory, base: 'a'.repeat(40), branch: `dfsc-task-${id}` };
    },
    async applyEdit() { writes++; throw new Error('lost receipt'); }
  };
  const open = () => WorkerTasks.open(journal, () => grant, async e => {
    assert.ok(e.propose?.(edit));
    assert.equal(e.propose?.(edit), false);
    e.publish('review');
    return 'end_turn';
  });
  let tasks = await open();
  const call = (op: Parameters<typeof tasks.handle>[1]) =>
    tasks.handle('caller', op, new AbortController().signal) as Promise<any>;
  const start = async (key: string) => {
    const { taskId, attemptId } = await call({ method: 'dispatch', key, message: 'fix', worker: 'repair',
      workspace: { mode: 'isolated', project: project.id } });
    await tasks.flush();
    const ref = { taskId, attemptId };
    const action = { type: 'edit', ...ref, digest: editDigest(edit), approve: true } as const;
    return { ref, action, state: async () => (await call({ method: 'result', ...ref })).edit.state };
  };
  const { ref, action, state } = await start('first');
  const ready = () => true;
  assert.equal(await state(), 'pending');
  const material = () => tasks.localDetail(tasks.localRows(() => ({
    caller: 'caller', model: 'test', project: 'fixture', cwd: source,
  }))[0]).resources.find(r => r.kind === 'edit')!;
  assert.equal(material().reason, 'review');
  assert.equal(material().expiry, 'never');
  assert.ok(material().bytes);
  for (const invalid of [{ taskId: 'other' }, { attemptId: 'other' }, { digest: '0'.repeat(64) }])
    await assert.rejects(tasks.decideEdit({ ...action, ...invalid }, ready), /stale/);
  await assert.rejects(call({ method: 'accept', ...ref }), /stale/);
  await assert.rejects(call({ method: 'dispose', ...ref, action: 'recycle' }), /stale/);
  await assert.rejects(call({ method: 'send', taskId: ref.taskId, previousAttempt: ref.attemptId,
    key: 'follow', message: 'again' }), /stale/);
  authorized = false;
  await assert.rejects(tasks.decideEdit(action, ready), /revoked/);
  authorized = true;
  project.repairs = false;
  await assert.rejects(tasks.decideEdit(action, ready), /scope/);
  project.repairs = true;
  await tasks.decideEdit({ ...action, approve: false }, ready);
  assert.equal(await state(), 'rejected');
  assert.equal(material().reason, 'protected');
  await assert.rejects(tasks.decideEdit(action, ready), /stale/);
  assert.equal(writes, 0);
  await call({ method: 'send', taskId: ref.taskId, previousAttempt: ref.attemptId, key: 'follow', message: 'again' });
  await tasks.flush();
  const anchor = tasks.localRows(() => ({ caller: 'caller', model: 'test', project: 'fixture', cwd: source }))[0];
  assert.match(tasks.localDetail(anchor).patch!, /\+x = 1;/);
  const previous = tasks.localDetail(anchor, ref.attemptId);
  assert.equal(previous.edit?.state, 'rejected');
  assert.equal(previous.patch, undefined);
  assert.deepEqual(previous.resources, []);
  await tasks.decideEdit({ ...action, attemptId: anchor.attemptId, approve: false }, ready);
  const lost = await start('lost');
  await tasks.decideEdit(lost.action, ready);
  assert.equal(await lost.state(), 'unknown');
  const interrupted = await start('interrupted');
  journal.close();
  const db = new DatabaseSync(join(root, 'tasks.sqlite'));
  try {
    db.prepare(`UPDATE attempts SET metadata=json_set(metadata,'$.edit.state','applying') WHERE id=?`)
      .run(interrupted.ref.attemptId);
  } finally { db.close(); }
  journal = await WorkerJournal.open(root, cipher);
  tasks = await open();
  assert.equal(material().reason, 'unconfirmed');
  for (const item of [interrupted, lost]) {
    assert.equal(await item.state(), 'unknown');
    await assert.rejects(tasks.decideEdit(item.action, ready), /stale/);
    await assert.rejects(call({ method: 'accept', ...item.ref }), /stale/);
  }
  assert.equal(tasks.inventory(() => ({ connected: true })).rows[0].reason, 'unknown');
  assert.equal(writes, 1);

  let signalEntry!: () => void, finishHelper!: () => void;
  const entered = new Promise<void>(resolve => { signalEntry = resolve; });
  const release = new Promise<void>(resolve => { finishHelper = resolve; });
  grant.applyEdit = async (_directory, _edit, current) => {
    signalEntry();
    await release;
    return current() ? 'applied' : 'stale';
  };
  const retiring = await start('retiring');
  const applying = tasks.decideEdit(retiring.action, ready);
  await entered;
  assert.equal(await retiring.state(), 'applying');
  await assert.rejects(call({ method: 'cancel', ...retiring.ref }), /worker:busy/);
  assert.equal(tasks.inventory(() => ({ connected: true })).rows[0].reason, 'active');
  authorized = false;
  let finished = false;
  const revoke = tasks.revoke('caller').then(() => { finished = true; });
  await tasks.revoke('unrelated');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  finishHelper();
  await revoke;
  assert.equal((await journal.load()).attempts.at(-1)?.edit?.state, 'stale');
  await applying;
});

test('failed handback metadata leaves no orphan summary and restart preserves private control', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-handoff-'));
  const journal = await WorkerJournal.open(root, cipher);
  const db = new DatabaseSync(join(root, 'tasks.sqlite'));
  t.after(async () => { db.close(); journal.close(); await removeTestProfile(root); });
  const source = await bindWorkerProject(root, { id: 'repo', access: 'read', isolated: false });
  const open = () => WorkerTasks.open(journal, () => ({
    current: () => true, scratch: false, projects: [source], revision: 'one',
    workers: new Map([['default', 'read']]), releaseWriter: async () => {},
  }), async () => 'end_turn');
  let tasks = await open();
  const ref = await tasks.handle('caller', { method: 'dispatch', key: 'first', worker: 'default',
    workspace: { mode: 'direct', project: 'repo' }, message: 'check' }, new AbortController().signal) as
    { taskId: string; attemptId: string };
  await tasks.flush();
  await tasks.transfer(ref.taskId, ref.attemptId, { stop: false }, () => true);
  const generation = (await journal.load()).attempts[0].generation!;
  const handback = () => tasks.transfer(ref.taskId, ref.attemptId, { generation, summary: 'approved' }, () => true);
  db.exec(`CREATE TRIGGER fail_handoff BEFORE UPDATE ON attempts
    WHEN json_extract(NEW.metadata,'$.control') = 'returning'
    BEGIN SELECT RAISE(ABORT,'fixture'); END`);
  await assert.rejects(handback(), /unconfirmed/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM private_context').get()?.n, 0);
  assert.equal((await journal.load()).attempts[0].control, 'local');
  db.exec('DROP TRIGGER fail_handoff');
  tasks = await open();
  await handback();
  const saved = (await journal.load()).attempts[0];
  assert.equal(saved.control, 'returned');
  assert.equal(journal.readPrivate(`handoff:${saved.generation}`), 'approved');
  assert.ok(tasks.inventory(() => ({ connected: true })).privateBytes > 0);
});

test('long recorded streams page without gaps, account separately, and reserve enough room for terminal state', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-pages-'));
  const journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  const tasks = await WorkerTasks.open(journal, () => ({ current: () => true, scratch: true, projects: [],
    recordConversation: true, revision: 'one', workers: new Map([['default', 'read']]) }), async e => {
    for (let i = 0; i < 64; i++) {
      e.publish(`part-${i}`);
      for (const status of ['in_progress', 'completed'] as const) e.progress({ id: `read-${i}`, action: 'read', status });
    }
    return 'end_turn';
  });
  await tasks.handle('caller', { method: 'dispatch', key: 'long', message: 'check', workspace: { mode: 'scratch' },
    worker: 'default' }, new AbortController().signal);
  await tasks.flush();
  const row = tasks.localRows(() => ({ caller: 'test', project: 'repo', model: 'step-5', cwd: root }))[0];
  let cursor = 0;
  const history = [];
  for (;;) {
    const page = tasks.localTimeline(row, row.attemptId, cursor);
    history.push(...page.events);
    if (!page.more) break;
    assert.equal(page.cursor - cursor, 64);
    cursor = page.cursor;
  }
  assert.equal(history.length, 194);
  assert.ok(history.every((e, i) => e.seq === i + 1));
  assert.equal(history.at(-1)?.text, 'end_turn');
  assert.equal(journal.inventoryBytes().get(row.attemptId)?.privateBytes, 0);
  assert.throws(() => journal.appendEvent(row.attemptId, { kind: 'reply', text: 'x'.repeat(384 * 1024) }), /limit/);
});

test('one-way transfer fences both writers before publication and reconciles the same independent history after restart', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-transfer-'));
  let journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  const source = await bindWorkerProject(root, { id: 'repo', access: 'read', isolated: false });
  let runs = 0;
  const open = () => WorkerTasks.open(journal, () => ({
    current: () => true, scratch: false, projects: [source], revision: 'one', recordConversation: true,
    workers: new Map([['default', 'read']]), releaseWriter: async () => {},
  }), async e => { runs++; e.publish(runs === 1 ? 'public reply' : 'local secret'); return 'end_turn'; });
  let tasks = await open();
  const signal = new AbortController().signal;
  const ref = await tasks.handle('caller', { method: 'dispatch', key: 'first', worker: 'default',
    workspace: { mode: 'direct', cwd: root }, message: 'public request' }, signal) as { taskId: string; attemptId: string };
  await tasks.flush();
  await tasks.transfer(ref.taskId, ref.attemptId, { stop: false }, () => true);
  const row = () => tasks.localRows(() => ({ caller: 'test', project: 'repo', model: 'step-5', cwd: root }))[0];
  const generation = row().generation!;
  await tasks.privateTurn(ref.taskId, ref.attemptId, generation, 'private question', () => true);
  const action = { ...ref, type: 'convert' as const, binding: 'test', generation, selected: [ref.attemptId] };
  const write: Parameters<WorkerTasks['convert']>[2] = (copy, ready) =>
    writeWorkerCopy(join(root, 'sessions'), join(root, 'independent'), copy, ready);
  await assert.rejects(tasks.convert(row(), action, write, () => false), /stale/);
  await assert.rejects(tasks.convert(row(), { ...action, selected: ['wrong'] }, write, () => true), /stale/);
  const privateKey = `local:${ref.attemptId}`;
  const saved = journal.readPrivate(privateKey)!;
  journal.savePrivate(privateKey, JSON.stringify([{ phase: 'running' }]));
  await assert.rejects(tasks.convert(row(), action, write, () => true), /unconfirmed/);
  assert.equal(row().control, 'local');
  journal.savePrivate(privateKey, saved);
  await assert.rejects(tasks.convert(row(), action, async (copy, ready) => {
    assert.equal((await journal.load()).attempts[0].control, 'converting');
    await write(copy, ready);
    throw Error('interrupted');
  }, () => true), /interrupted/);
  const id = row().conversion!.id;
  journal.close();
  journal = await WorkerJournal.open(root, cipher);
  tasks = await open();
  assert.equal(row().control, 'converting');
  await assert.rejects(tasks.privateTurn(ref.taskId, ref.attemptId, generation, 'more', () => true), /stale/);
  await assert.rejects(tasks.handle('caller', { method: 'send', taskId: ref.taskId, previousAttempt: generation,
    key: 'retry', message: 'more' }, signal), /stale/);
  await tasks.convert(row(), action, write, () => true);
  assert.equal(row().control, 'converted');
  assert.equal(row().conversion!.id, id);
  const data = await readFile(join(root, 'sessions', `${id}.jsonl`), 'utf8');
  assert.match(data, /public request.*public reply/su);
  assert.doesNotMatch(data, /private question|local secret|generation|permission/u);
  assert.equal(JSON.parse(data.split('\n')[0]).cwd, join(root, 'independent', id));
  await assert.rejects(tasks.transfer(ref.taskId, ref.attemptId, { generation }, () => true), /stale/);
  assert.equal(runs, 2);
});

test('transfer resumes a partial, preserves later messages and never restores a removed destination', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-partial-'));
  t.after(() => removeTestProfile(root));
  const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const partial = join(root, `.${id}.worker.partial`), target = join(root, `${id}.jsonl`);
  const copy = { id, time: 123, turns: [{ request: 'one', reply: 'two', model: 'step-5' }], fence: async () => {} };
  const retry = () => writeWorkerCopy(root, join(root, 'independent'), { ...copy, publishing: true }, () => true);
  await writeFile(partial, '{"type":');
  await writeWorkerCopy(root, join(root, 'independent'), copy, () => true);
  await link(target, partial);
  await appendFile(target, '{"later":true}\n');
  await retry();
  await assert.rejects(readFile(partial), { code: 'ENOENT' });
  assert.match(await readFile(target, 'utf8'), /"later":true/);
  await rename(target, join(root, 'removed'));
  await assert.rejects(retry(), /unconfirmed/);
  await assert.rejects(readFile(target), { code: 'ENOENT' });
});

test('capacity accounts for in-flight writes and reuses free pages without evicting receipts', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-capacity-'));
  const journal = await WorkerJournal.open(root, cipher);
  const db = new DatabaseSync(join(root, 'tasks.sqlite'));
  t.after(async () => { db.close(); journal.close(); await removeTestProfile(root); });
  let runs = 0;
  const tasks = await WorkerTasks.open(journal, () => ({ current: () => true, scratch: true,
    projects: [], revision: 'one', workers: new Map([['default', 'read']]) }),
  async e => { runs++; e.publish('original'); return 'end_turn'; });
  const dispatch = { method: 'dispatch', key: 'one', message: 'check', workspace: { mode: 'scratch' }, worker: 'default' } as const;
  const send = (key: string) => tasks.handle('caller', { ...dispatch, key }, new AbortController().signal);
  const ref = await send('one');
  await tasks.flush();
  // Fill only this disposable database. No persistent profile or filesystem
  // free-space simulation is involved.
  db.exec('CREATE TABLE pressure(payload BLOB)');
  const size = Number(db.prepare('PRAGMA page_size').get()!.page_size);
  const pages = Number(db.prepare('PRAGMA page_count').get()!.page_count);
  db.prepare('INSERT INTO pressure VALUES(zeroblob(?))').run((32768 - pages) * size - 384 * 1024);
  assert.equal(journal.capacity(0), false);
  await assert.rejects(send('two'), /limit/);
  assert.deepEqual(await send('one'), ref);
  assert.equal(runs, 1);
  db.exec('DELETE FROM pressure');
  assert.equal(journal.capacity(8), true);
  assert.equal(journal.capacity(256), false);
  await send('two');
  await tasks.flush();
  assert.equal(runs, 2);
});

test('storage admission isolates profiles and callers and counts private context without decrypting', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-scoped-capacity-'));
  const journal = await WorkerJournal.open(root, { ...cipher, decrypt() { throw new Error('unexpected read'); } });
  const db = new DatabaseSync(join(root, 'tasks.sqlite'));
  t.after(async () => { db.close(); journal.close(); await removeTestProfile(root); });
  const tasks = await WorkerTasks.open(journal, () => ({ current: () => true, scratch: true,
    projects: [], revision: 'one', workers: new Map([['default', 'read'], ['other', 'read']]) }),
  async () => 'end_turn');
  const send = (key: string, worker = 'default', caller = 'a') => tasks.handle(caller,
    { method: 'dispatch', key, message: 'test', workspace: { mode: 'scratch' }, worker }, new AbortController().signal);
  const ref = await send('one') as { attemptId: string };
  await tasks.flush();
  // Oversized opaque fixtures exercise the boundary without creating real conversations.
  const mib = 1024 * 1024;
  const baseline = journal.inventoryBytes();
  const initialAnswer = journal.answerBytes(ref.attemptId);
  assert.ok(initialAnswer);
  assert.equal(journal.inventoryBytes(), baseline);
  db.prepare('UPDATE attempts SET answer=zeroblob(?) WHERE id=?').run(31 * mib, ref.attemptId);
  const measured = journal.inventoryBytes().get(ref.attemptId)!;
  assert.equal(measured.bytes, baseline.get(ref.attemptId)!.bytes - initialAnswer + 31 * mib);
  assert.equal(measured.replies, 31 * mib);
  assert.ok(journal.scopedCapacity('a', 'default', 0, 0));
  assert.equal(journal.scopedCapacity('a', 'default', 1, 1), false);
  db.prepare('INSERT INTO private_context VALUES(?,zeroblob(?))').run(`local:${ref.attemptId}`, mib);
  const usage = tasks.inventory(() => ({ connected: true }));
  assert.equal(usage.replies, 31 * mib);
  assert.equal(usage.privateBytes, mib);
  assert.equal(usage.bytes, measured.bytes + mib);
  const hidden = tasks.inventory(() => undefined);
  assert.equal(hidden.bytes + hidden.privateBytes + hidden.replies, 0);
  await assert.rejects(send('two'), /limit/);
  assert.deepEqual(await send('one'), ref);
  const other = await send('two', 'other') as { attemptId: string };
  await tasks.flush();
  db.prepare(`UPDATE attempts SET metadata=json_set(metadata,'$.generation','test') WHERE id=?`).run(other.attemptId);
  db.prepare(`INSERT INTO private_context VALUES('handoff:test',zeroblob(?))`).run(32 * mib);
  assert.equal(journal.scopedCapacity('a', 'unused', 0, 0), false);
  assert.ok(await send('one', 'default', 'b'));
  await tasks.flush();
});

test('connection ceilings limit concurrent turns, rework and private follow-ups without expiring or resetting on restart', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-ceiling-'));
  let journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  t.mock.timers.enable({ apis: ['Date'], now: 10000000 });
  journal.createLimit('caller', 68);
  assert.throws(() => journal.createLimit('caller', 68));
  const interrupted = journal.reserveBudget('interrupted', 'caller', 'default', 68);
  const partial = journal.reserveBudget('partial', 'caller', 'explorer', 68);
  assert.equal(interrupted.count, 64);
  assert.equal(partial.count, 4);
  assert.throws(() => journal.reserveBudget('blocked', 'caller', 'default', 68), /limit/);
  partial.finish(1);
  assert.throws(() => partial.finish(0), /storage/);
  journal.close();
  t.mock.timers.tick(86400000);
  journal = await WorkerJournal.open(root, cipher);
  assert.equal(journal.remaining('caller', 68), 3);
  const source = await bindWorkerProject(root, { id: 'repo', access: 'read', isolated: false });
  let runs = 0;
  const tasks = await WorkerTasks.open(journal, () => ({
    requestLimit: 68, current: () => true, scratch: false, projects: [source], revision: 'one',
    workers: new Map([['default', 'read']]), releaseWriter: async () => {},
  }), async e => {
    runs++;
    e.modelRequest!();
    if (runs === 3) assert.throws(() => e.modelRequest!(), /limit/);
    return 'end_turn';
  });
  const call = (op: Parameters<typeof tasks.handle>[1]) => tasks.handle('caller', op, new AbortController().signal) as Promise<any>;
  const dispatch = { method: 'dispatch', key: 'first', worker: 'default',
    workspace: { mode: 'direct', project: 'repo' }, message: 'check' } as const;
  const ref = await call(dispatch);
  await tasks.flush();
  const next = await call({ method: 'send', taskId: ref.taskId, previousAttempt: ref.attemptId, key: 'second', message: 'verify' });
  await tasks.flush();
  assert.equal(journal.remaining('caller', 68), 1);
  await tasks.transfer(next.taskId, next.attemptId, { stop: false }, () => true);
  const generation = (await journal.load()).attempts.at(-1)!.generation!;
  const ask = () => tasks.privateTurn(next.taskId, next.attemptId, generation, 'private', () => true);
  await ask();
  assert.equal(journal.remaining('caller', 68), 0);
  await assert.rejects(ask(), /limit/);
  assert.deepEqual(await call(dispatch), ref);
  for (let i = 0; i < 10; i++) await assert.rejects(call({ ...dispatch, key: `full-${i}` }), /limit/);
  assert.equal(runs, 3);
  const db = new DatabaseSync(join(root, 'tasks.sqlite'));
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM request_budget').get()?.n, 3); }
  finally { db.close(); }
});

test('daily request reservations span profiles and restart and age from the last charged call', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-daily-'));
  let journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  t.mock.timers.enable({ apis: ['Date'], now: 10000000 });
  const first = journal.reserveBudget('a', 'agent', 'x', undefined, 70);
  assert.equal(journal.reserveBudget('b', 'agent', 'y', undefined, 70).count, 6);
  assert.throws(() => journal.reserveBudget('c', 'agent', 'z', undefined, 70), /limit/);
  t.mock.timers.tick(3000000);
  first.touch();
  first.finish(5);
  journal.close();
  journal = await WorkerJournal.open(root, cipher);
  assert.equal(journal.dailyRemaining('agent', 70), 59);
  t.mock.timers.tick(83400001);
  assert.equal(journal.dailyRemaining('agent', 70), 65);
  t.mock.timers.tick(3000000);
  assert.equal(journal.dailyRemaining('agent', 70), 70);
});

test('changing or removing ceilings does not reset cumulative or daily usage', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-budget-edits-'));
  let journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  t.mock.timers.enable({ apis: ['Date'], now: 10000000 });
  journal.reserveBudget('first', 'caller', 'default').finish(53);
  journal.reserveBudget('second', 'caller', 'explorer').finish(27);
  assert.equal(journal.remaining('caller', 100), 20);
  assert.equal(journal.dailyRemaining('caller', 100), 20);
  assert.equal(journal.remaining('caller', 50), 0);
  assert.throws(() => journal.reserveBudget('low-total', 'caller', 'default', 50), /limit/);
  assert.throws(() => journal.reserveBudget('low-daily', 'caller', 'default', undefined, 50), /limit/);
  journal.reserveBudget('uncapped', 'caller', 'default').finish(5);
  journal.close();
  journal = await WorkerJournal.open(root, cipher);
  assert.equal(journal.remaining('caller', 100), 15);
  const last = journal.reserveBudget('last', 'caller', 'default', 120, 100);
  assert.equal(last.count, 15);
  assert.throws(() => journal.reserveBudget('blocked', 'caller', 'explorer', 120, 100), /limit/);
  last.finish(3);
  assert.equal(journal.remaining('caller', 120), 32);
  assert.equal(journal.dailyRemaining('caller', 100), 12);
});

test('migration preserves legacy debits and merges known uncapped usage without double counting', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-budget-migrate-'));
  t.after(() => removeTestProfile(root));
  t.mock.timers.enable({ apis: ['Date'], now: 100000000 });
  (await WorkerJournal.open(root, cipher)).close();
  const legacy = new DatabaseSync(join(root, 'tasks.sqlite'));
  try {
    legacy.exec(`PRAGMA user_version=3; DROP TABLE connection_usage;
      CREATE TABLE connection_limits (caller TEXT PRIMARY KEY, ceiling INTEGER, remaining INTEGER) STRICT;
      INSERT INTO connection_limits VALUES('limited',100,20);
      INSERT INTO daily_budget VALUES('limited-turn','limited',99000000,15),('known','uncapped',99000000,8);
      INSERT INTO request_budget VALUES('limited-turn','limited','default',99000000,15),
        ('known','uncapped','default',99000000,8),('split','uncapped','default',99000000,32),
        ('split:extra','uncapped','default',99000000,13),('too-old','expired','default',1000000,17);`);
  } finally { legacy.close(); }
  for (let i = 0; i < 2; i++) {
    const journal = await WorkerJournal.open(root, cipher);
    try {
      assert.equal(journal.remaining('limited', 120), 40);
      assert.equal(journal.dailyRemaining('limited', 100), 85);
      assert.equal(journal.remaining('uncapped', 100), 47);
      assert.equal(journal.dailyRemaining('uncapped', 100), 47);
      assert.equal(journal.dailyRemaining('expired', 100), 100);
    } finally { journal.close(); }
  }
  const probe = new DatabaseSync(join(root, 'tasks.sqlite'));
  try {
    assert.equal(probe.prepare('PRAGMA user_version').get()?.user_version, 4);
    probe.exec('PRAGMA user_version=5');
  } finally { probe.close(); }
  await assert.rejects(WorkerJournal.open(root, cipher), /storage/);
});

test('request reservations survive a crash, settle and age out independently of receipts', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-budget-'));
  let journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  t.mock.timers.enable({ apis: ['Date'], now: 10000000 });
  for (let i = 0; i < 50; i++) journal.reserveBudget(`free${i}`, 'a', 'x').finish(0);
  for (const caller of ['a', 'b']) {
    for (const worker of ['x', 'y']) {
      for (let i = 0; i < 4; i++) journal.reserveBudget(`${caller}${worker}${i}`, caller, worker);
      assert.throws(() => journal.reserveBudget('overflow', caller, worker), /limit/);
    }
    assert.throws(() => journal.reserveBudget('overflow', caller, 'z'), /limit/);
  }
  journal.close();
  journal = await WorkerJournal.open(root, cipher);
  assert.throws(() => journal.reserveBudget('overflow', 'new', 'new'), /limit/);
  t.mock.timers.tick(3600001);
  journal.reserveBudget('after', 'a', 'x').finish(45);
  const db = new DatabaseSync(join(root, 'tasks.sqlite'), { readOnly: true });
  try { assert.equal(db.prepare('SELECT sum(requests) AS used FROM request_budget').get()?.used, 45); }
  finally { db.close(); }
  for (let i = 0; i < 3; i++) assert.equal(journal.reserveBudget(`full${i}`, 'a', 'x').count, 64);
  assert.equal(journal.reserveBudget('partial', 'a', 'x').count, 19);
  assert.throws(() => journal.reserveBudget('overflow', 'a', 'x'), /limit/);
});

test('retention and reply recycling require separate local approval and survive restart', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10000000 });
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-decide-'));
  let journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  const messages: string[] = [];
  let writer = false;
  const open = () => WorkerTasks.open(journal, () => ({ current: () => true, scratch: true,
    hasWriter: () => writer,
    prepareScratch: async () => ({ path: root, ino: '1', dev: '1' }),
    projects: [], revision: 'one', workers: new Map([['default', 'read']]) }),
  async e => { messages.push(e.message); e.publish('reply-' + messages.length); return 'end_turn'; });
  let tasks = await open();
  const call = (op: Parameters<typeof tasks.handle>[1]) => tasks.handle('caller', op, new AbortController().signal) as Promise<any>;
  const refs = [];
  for (const request of ['retain', 'recycle'] as const) {
    const op = { method: 'dispatch', key: request, worker: 'default', workspace: { mode: 'scratch' }, message: 'original' } as const;
    const ref = await call(op);
    refs.push({ ref, op });
    await tasks.flush();
    await call({ method: 'accept', ...ref });
    writer = true;
    await call({ method: 'dispose', ...ref, action: request });
    const action = { type: 'decide', ...ref, request, approve: true };
    await assert.rejects(tasks.decide(action, () => true), /unconfirmed/);
    writer = false;
    await tasks.recordExit('caller', ref.taskId, ref.attemptId);
    await assert.rejects(tasks.decide(action, () => false), /stale/);
    const previous = journal.inventoryBytes();
    await tasks.decide(action, () => true);
    assert.notEqual(journal.inventoryBytes(), previous);
    assert.equal(tasks.inventory(() => ({ connected: true })).rows[0].reason, request === 'retain' ? 'retained' : 'recycled');
    await assert.rejects(tasks.decide(action, () => true), /stale/);
    assert.equal((await call({ method: 'result', ...ref })).resultAvailable, request === 'retain');
  }
  journal.close();
  journal = await WorkerJournal.open(root, cipher);
  tasks = await open();
  const [kept, removed] = refs;
  const { instances } = await call({ method: 'discover' });
  assert.deepEqual(instances, [{ ...kept.ref, worker: 'default', mode: 'scratch', createdAt: 10000000 }]);
  assert.deepEqual((await call({ method: 'discover', afterInstance: kept.ref.taskId })).instances, []);
  const other = await tasks.handle('other', { method: 'discover' }, new AbortController().signal) as any;
  assert.deepEqual(other.instances, []);
  assert.deepEqual(await call(removed.op), removed.ref);
  assert.equal((await call({ method: 'result', ...removed.ref })).resultAvailable, false);
  t.mock.timers.tick(7 * 86400000 - 1);
  await tasks.labelLocal(removed.ref.taskId, removed.ref.attemptId, 'audit', () => true);
  assert.deepEqual(await call(removed.op), removed.ref);
  t.mock.timers.tick(1);
  tasks = await open();
  await assert.rejects(call(removed.op), /worker:expired/);
  await assert.rejects(call({ ...removed.op, message: 'replacement' }), /worker:key-conflict/);
  assert.equal(messages.length, 2);
  const { taskId, attemptId } = kept.ref;
  const { resumeFrom } = await call({ method: 'status', taskId });
  assert.ok(resumeFrom && resumeFrom !== attemptId);
  const send = { method: 'send', key: 'next', message: 'continue', taskId, previousAttempt: attemptId } as const;
  await assert.rejects(call(send), /stale/);
  const next = await call({ ...send, previousAttempt: resumeFrom });
  await tasks.flush();
  assert.equal(messages.length, 3);
  assert.match(messages[2], /reply-1/);
  assert.doesNotMatch(messages[2], /original|reply-2/);
  assert.equal((await call({ method: 'accept', ...next })).resumeFrom, undefined);
  await assert.rejects(call({ method: 'dispose', ...next, action: 'recycle' }), /scope/);
  await assert.rejects(call({ ...send, key: 'premature', previousAttempt: next.attemptId }), /stale/);
  await tasks.recordExit('caller', taskId, next.attemptId);
  const accepted = await call({ method: 'status', taskId });
  assert.ok(accepted.resumeFrom && accepted.resumeFrom !== resumeFrom && accepted.resumeFrom !== next.attemptId);
  assert.equal((await call({ method: 'result', ...kept.ref })).resumeFrom, undefined);
  journal.close();
  journal = await WorkerJournal.open(root, cipher);
  tasks = await open();
  assert.equal((await call({ method: 'status', taskId })).resumeFrom, accepted.resumeFrom);
  const anchor = tasks.localRows(() => ({ caller: 'caller', model: 'test', project: 'scratch', cwd: root }))
    .find(row => row.taskId === taskId)!;
  const earlier = tasks.localDetail(anchor, attemptId);
  assert.equal(earlier.summary, 'reply-1');
  assert.equal(earlier.generation, undefined);
  assert.equal(earlier.privateTurns, undefined);
  assert.deepEqual(earlier.resources, []);
  assert.deepEqual(earlier.history, { position: 1, total: 2, previous: undefined, next: next.attemptId });
  assert.equal(tasks.localDetail(anchor).summary, 'reply-3');
  assert.throws(() => tasks.localDetail(anchor, removed.ref.attemptId), /stale/);
  const third = { ...send, key: 'third', previousAttempt: accepted.resumeFrom };
  await assert.rejects(call({ ...third, previousAttempt: resumeFrom }), /stale/);
  await assert.rejects(call({ ...third, previousAttempt: next.attemptId }), /stale/);
  writer = true;
  await assert.rejects(call(third), /stale/);
  writer = false;
  const resumed = await call(third);
  await tasks.flush();
  assert.throws(() => tasks.localDetail(anchor, attemptId), /stale/);
  assert.deepEqual(await call(third), resumed);
  assert.equal(messages.length, 4);
  assert.match(messages[3], /reply-3/);
  assert.doesNotMatch(messages[3], /reply-1|reply-2/);
  writer = true;
  assert.equal((await call({ method: 'dispose', ...resumed, action: 'hibernate' })).resumeFrom, undefined);
  writer = false;
  await tasks.recordExit('caller', taskId, resumed.attemptId);
  const sleeping = await call({ method: 'status', taskId });
  assert.ok(sleeping.resumeFrom && sleeping.resumeFrom !== accepted.resumeFrom);
  const last = await call({ ...send, key: 'fourth', previousAttempt: sleeping.resumeFrom });
  await tasks.flush();
  await tasks.recordExit('caller', taskId, last.attemptId);
  assert.equal((await call({ method: 'dispose', ...last, action: 'archive' })).resumeFrom, undefined);
  await assert.rejects(call({ ...send, key: 'archived', previousAttempt: last.attemptId }), /stale/);
});

test('accepted history: consent, undo, offline grace, atomic multi-turn purge and retry receipts', async t => {
  const day = 86400000;
  t.mock.timers.enable({ apis: ['Date'], now: 10000000 });
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-trash-'));
  let journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  let writer = false, runs = 0;
  const grant: WorkerGrant = { current: () => true, scratch: true, projects: [], recordConversation: true,
    workers: new Map([['default', 'read']]), revision: 'rev', ownerTag: 'a'.repeat(64),
    cleanup: { days: 7, caller: false }, hasWriter: () => writer };
  const open = () => WorkerTasks.open(journal, () => grant, async e => {
    runs++; e.publish('answer'); return 'end_turn';
  });
  let tasks = await open();
  const call = (op: Parameters<typeof tasks.handle>[1]) => tasks.handle('caller', op, new AbortController().signal) as Promise<any>;
  const dispatch = async (key: string) => {
    const ref = await call({ method: 'dispatch', key, worker: 'default', workspace: { mode: 'scratch' }, message: 'test' });
    await tasks.flush();
    return ref;
  };
  const undo = await dispatch('undo');
  const recycle = { method: 'accept', ...undo, disposition: 'recycle' };
  await assert.rejects(call(recycle), /scope/);
  assert.equal((await call({ method: 'status', taskId: undo.taskId })).accepted, false);
  grant.cleanup!.caller = true;
  const accepted = await call(recycle);
  assert.equal(accepted.cleanup.purgeAt, Date.now() + day);
  await tasks.recordExit('caller', undo.taskId, undo.attemptId);
  assert.equal((await call(recycle)).cleanup.purgeAt, accepted.cleanup.purgeAt);
  const trash = () => tasks.inventory(() => ({ connected: true }), undefined, { trash: true, caller: 'caller' });
  assert.equal(trash().trashed, 1);
  await tasks.protectReply(undo.taskId, undo.attemptId, () => true);
  await assert.rejects(call(recycle), /stale/);
  assert.equal(trash().tasks, 0);
  const archived = await dispatch('archived');
  assert.equal((await call({ method: 'accept', ...archived, disposition: 'archive' })).disposition, 'archive');
  await tasks.recordExit('caller', archived.taskId, archived.attemptId);
  const tagged = await dispatch('tagged');
  await tasks.labelLocal(tagged.taskId, tagged.attemptId, 'important', () => true);
  await assert.rejects(call({ method: 'accept', ...tagged, disposition: 'recycle' }), /scope/);
  assert.equal((await call({ method: 'accept', ...tagged })).cleanup, undefined);
  const first = await dispatch('first');
  const last = await call({ method: 'send', taskId: first.taskId, previousAttempt: first.attemptId, key: 'second', message: 'again' });
  await tasks.flush();
  assert.equal((await call({ method: 'accept', ...last })).cleanup.trashAt, Date.now() + 7 * day);
  await tasks.recordExit('caller', last.taskId, last.attemptId);
  t.mock.timers.tick(10 * day);
  writer = true;
  assert.equal(await tasks.expireReplies(), 0);
  writer = false;
  assert.equal(await tasks.expireReplies(), 1);
  assert.equal(trash().rows[0].cleanup?.purgeAt, Date.now() + day);
  assert.equal(trash().attempts, 2);
  assert.ok(trash().scheduledBytes);
  journal.close();
  journal = await WorkerJournal.open(root, cipher);
  tasks = await open();
  t.mock.timers.tick(day);
  grant.revision = 'rotated';
  assert.equal(await tasks.expireReplies(), 0);
  grant.revision = 'rev';
  const db = new DatabaseSync(join(root, 'tasks.sqlite'));
  try {
    db.exec(`CREATE TRIGGER fail_purge BEFORE DELETE ON worker_timeline WHEN old.attempt='${last.attemptId}'
      BEGIN SELECT RAISE(ABORT,'purge-failed'); END`);
    await assert.rejects(tasks.expireReplies(), /purge-failed/);
    assert.equal(journal.answer(first.attemptId), 'answer');
    assert.ok(journal.timeline(first.attemptId, 0).length);
    db.exec('DROP TRIGGER fail_purge');
  } finally { db.close(); }
  assert.equal(await tasks.expireReplies(), 1);
  assert.equal(await tasks.expireReplies(), 0);
  const purged = tasks.localRows(() => ({ caller: 'test', project: 'test', model: 'test', cwd: root }))
    .find(row => row.attemptId === last.attemptId);
  assert.ok(purged?.purged);
  assert.equal(purged.topic, undefined);
  for (const ref of [first, last]) {
    assert.equal(journal.answer(ref.attemptId), undefined);
    assert.deepEqual(journal.timeline(ref.attemptId, 0), []);
    assert.equal((await call({ method: 'result', ...ref })).resultAvailable, false);
  }
  assert.equal(journal.answer(archived.attemptId), 'answer');
  assert.equal(journal.answer(undo.attemptId), 'answer');
  tasks = await open();
  assert.deepEqual(await dispatch('first'), first);
  assert.equal(runs, 5);
});

test('seven-day reply expiry rechecks durable consent, writer, task and scope before clearing only the payload', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10000000 });
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-expiry-'));
  let journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  const writers = new Set<string>();
  let enabled = true, revision = 'original', ownerTag = 'a'.repeat(64), runs = 0;
  const open = () => WorkerTasks.open(journal, () => ({ current: () => true, scratch: true, projects: [],
    workers: new Map([['default', 'read']]), revision, ownerTag, expireReplies: enabled,
    hasWriter: task => writers.has(task) }),
  async e => { runs++; e.publish('kept-until-approved'); return 'end_turn'; });
  let tasks = await open();
  const call = (op: Parameters<typeof tasks.handle>[1]) => tasks.handle('caller', op, new AbortController().signal) as Promise<any>;
  const dispatch = (key: string) => call({ method: 'dispatch', key, worker: 'default', workspace: { mode: 'scratch' }, message: 'test' });
  const refs = new Map<string, { taskId: string; attemptId: string }>();
  for (const key of ['default', 'review', 'protected', 'tagged', 'archive', 'writer', 'unknown', 'due']) {
    enabled = key !== 'default';
    const ref = await dispatch(key);
    refs.set(key, ref);
    await tasks.flush();
    if (key !== 'review') await call({ method: 'accept', ...ref });
    if (key !== 'unknown') await tasks.recordExit('caller', ref.taskId, ref.attemptId);
    if (key === 'writer') writers.add(ref.taskId);
    if (key === 'protected') await tasks.protectReply(ref.taskId, ref.attemptId, () => true);
    if (key === 'tagged') {
      await tasks.labelLocal(ref.taskId, ref.attemptId, 'test', () => true);
      await tasks.labelLocal(ref.taskId, ref.attemptId, '', () => true);
    }
    if (key === 'archive') await call({ method: 'dispose', ...ref, action: 'archive' });
  }
  const due = refs.get('due')!;
  journal.savePrivate(`local:${due.attemptId}`, 'not a public reply');
  journal.close();
  journal = await WorkerJournal.open(root, cipher);
  tasks = await open();
  const dueRow = tasks.localRows(() => ({ caller: 'caller', model: 'fixture', project: '', cwd: '' }))[0];
  const resources = tasks.localDetail(dueRow).resources;
  assert.equal(resources.find(r => r.kind === 'reply')?.expiry, 'review-at');
  assert.equal(resources.find(r => r.kind === 'reply')?.reviewAt, Date.now() + 7 * 86400000);
  assert.equal(resources.find(r => r.kind === 'local')?.expiry, 'never');
  t.mock.timers.tick(7 * 86400000 - 1);
  assert.equal(await tasks.expireReplies(), 0);
  t.mock.timers.tick(1);
  enabled = false;
  assert.equal(await tasks.expireReplies(), 0);
  enabled = true;
  revision = 'rotated';
  assert.equal(await tasks.expireReplies(), 0);
  revision = 'original';
  ownerTag = 'b'.repeat(64);
  assert.equal(await tasks.expireReplies(), 0);
  ownerTag = 'a'.repeat(64);
  const failure = t.mock.method(journal, 'recycle', () => { throw new Error('fixture:write-failed'); });
  await assert.rejects(tasks.expireReplies(), /write-failed/);
  assert.equal((await call({ method: 'result', ...due })).summary, 'kept-until-approved');
  assert.deepEqual(await dispatch('due'), due);
  failure.mock.restore();
  journal.close();
  journal = await WorkerJournal.open(root, cipher);
  tasks = await open();
  assert.equal(await tasks.expireReplies(), 1);
  assert.equal(await tasks.expireReplies(), 0);
  assert.equal(journal.readPrivate(`local:${due.attemptId}`), 'not a public reply');
  for (const [key, ref] of refs) {
    assert.equal((await call({ method: 'result', ...ref })).resultAvailable, key !== 'due', key);
    assert.deepEqual(await dispatch(key), ref);
  }
  writers.clear();
  assert.equal(await tasks.expireReplies(), 1);
  t.mock.timers.tick(7 * 86400000);
  await assert.rejects(dispatch('due'), /expired/);
  assert.equal(runs, refs.size);
});

test('trusted pairing follows DFSC membership after restart without granting existing sessions', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-trusted-pair-'));
  const paths = [join(root, 'first')];
  const open = () => new WorkerHost({ root, keyHelper, runtime: '', ...cipher, available: () => true,
    projects: () => [...paths], allowed: path => paths.includes(path), request: async () => assert.fail('unexpected model request'),
    account: () => ({ id: 'fixture', channel: 'fixture', endpoint: '', key: '' }) });
  let host = open();
  t.after(async () => { await host.shutdown(); await removeTestProfile(root); });
  await mkdir(paths[0]);
  await host.initialize();
  await host.action({ type: 'enable' });
  const pair = { type: 'pair', binding: host.snapshot().binding, name: 'test', preset: 'custom', model: 'step-5',
    trustedAccess: 'repair', policy: { preset: 'full-access', reviewer: 'caller' }, createProjects: true,
    projects: [{ path: paths[0], alias: 'first', isolated: true, repairs: true }], background: false };
  await assert.rejects(host.action({ ...pair, trustedAccess: 'read' }), /invalid-input/);
  await assert.rejects(host.action({ ...pair, projects: [] }), /stale/);
  paths.push(join(root, 'offline'));
  const paired = await host.action({ ...pair, projects: [...pair.projects, { ...pair.projects[0], path: paths[1], alias: 'offline' }] });
  assert.deepEqual(paired.clients[0].projects.map(p => p.path), [paths[0]]);
  await host.shutdown();
  await mkdir(paths[1]);
  paths.push(join(root, 'second'));
  await mkdir(paths[2]);
  host = open();
  await host.initialize();
  const [client] = (await host.managementState()).clients;
  assert.equal(client.trustedAccess, 'repair');
  assert.equal(client.existing, undefined);
  assert.equal(client.projects[0].alias, 'first');
  assert.deepEqual(client.projects.map(p => p.path), paths);
  assert.ok(client.projects.every(p => p.isolated && p.repairs));
  paths.shift();
  assert.deepEqual((await host.managementState()).clients[0].projects.map(p => p.path), paths);
});

test('paired cleanup policy survives restart and authenticated acceptance can be undone locally', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-owner-trash-'));
  const open = () => new WorkerHost({ root, keyHelper, runtime: '', ...cipher, available: () => true,
    allowed: () => false, request: async () => assert.fail('unexpected model request'),
    account: () => ({ id: 'fixture', channel: 'fixture', endpoint: '', key: '' }) });
  let host = open();
  t.after(async () => { await host.shutdown(); await removeTestProfile(root); });
  await host.initialize();
  await host.action({ type: 'enable' });
  const cleanup = { days: 14, caller: true };
  const pair = { type: 'pair', binding: host.snapshot().binding, name: 'test', preset: 'custom',
    model: 'step-5', scratch: true, projects: [], background: false, cleanup };
  for (const days of [0, 366, 1.5, '1']) await assert.rejects(host.action({ ...pair, cleanup: { days, caller: true } }), /invalid-input/);
  await assert.rejects(host.action({ ...pair, expireReplies: true }), /invalid-input/);
  const [client] = (await host.action(pair)).clients;
  const connection = await unsealConnection(keyHelper, JSON.parse(await readFile(client.connection, 'utf8')));
  await host.shutdown();
  const { sealed } = JSON.parse(await readFile(join(root, 'settings.json'), 'utf8'));
  const settings = JSON.parse(cipher.decrypt(Buffer.from(sealed, 'base64')));
  const revision = settings.clients[0].revision;
  const ownerTag = createHmac('sha256', settings.inventoryKey)
    .update(JSON.stringify(['fixture', 'fixture', client.id, revision])).digest('hex');
  const journal = await WorkerJournal.open(root, cipher);
  let ref: { taskId: string; attemptId: string };
  try {
    const tasks = await WorkerTasks.open(journal, () => ({ current: () => true, revision, ownerTag, cleanup,
      projects: [], scratch: true, workers: new Map([['default', 'read']]) }),
    async e => { e.publish('fixture-answer'); return 'end_turn'; });
    ref = await tasks.handle(client.id, { method: 'dispatch', key: 'one', message: 'test',
      worker: 'default', workspace: { mode: 'scratch' } }, new AbortController().signal) as typeof ref;
    await tasks.flush();
    await tasks.recordExit(client.id, ref.taskId, ref.attemptId);
  } finally { journal.close(); }
  host = open();
  await host.initialize();
  assert.deepEqual((await requestWorker(connection, { method: 'discover' }) as any).cleanup, cleanup);
  const accepted = await requestWorker(connection, { method: 'accept', disposition: 'recycle', ...ref }) as any;
  assert.ok(accepted.cleanup.purgeAt);
  const trash = () => host.inventory(host.snapshot().binding, undefined, { caller: client.id, trash: true });
  assert.equal(trash().tasks, 1);
  await host.action({ type: 'protect-reply', ...ref });
  assert.equal(trash().tasks, 0);
  assert.equal((await requestWorker(connection, { method: 'result', ...ref }) as any).summary, 'fixture-answer');
});

test('owner startup tolerates a rejected expiry transaction and retries only after rechecking the grant', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-owner-expiry-'));
  const open = () => new WorkerHost({ root, keyHelper, runtime: '', ...cipher, available: () => true,
    allowed: () => false, request: async () => assert.fail('unexpected model request'),
    account: () => ({ id: 'fixture', channel: 'fixture', endpoint: '', key: '' }) });
  let host = open();
  t.after(async () => { await host.shutdown(); await removeTestProfile(root); });
  await host.initialize();
  await host.action({ type: 'enable' });
  const [client] = (await host.action({ type: 'pair', binding: host.snapshot().binding, name: 'test', preset: 'custom',
    model: 'step-5', scratch: true, projects: [], background: false, expireReplies: true })).clients;
  const connection = await unsealConnection(keyHelper, JSON.parse(await readFile(client.connection, 'utf8')));
  await host.shutdown();
  const { sealed } = JSON.parse(await readFile(join(root, 'settings.json'), 'utf8'));
  const settings = JSON.parse(cipher.decrypt(Buffer.from(sealed, 'base64')));
  const revision = settings.clients[0].revision;
  const ownerTag = createHmac('sha256', settings.inventoryKey)
    .update(JSON.stringify(['fixture', 'fixture', client.id, revision])).digest('hex');
  const journal = await WorkerJournal.open(root, cipher);
  const clock = t.mock.method(Date, 'now', () => 10000000);
  let ref: { taskId: string; attemptId: string };
  try {
    const tasks = await WorkerTasks.open(journal, () => ({ current: () => true, revision, ownerTag, expireReplies: true,
      projects: [], scratch: true, workers: new Map([['default', 'read']]) }),
    async e => { e.publish('fixture-answer'); return 'end_turn'; });
    const signal = new AbortController().signal;
    ref = await tasks.handle(client.id, { method: 'dispatch', key: 'one', message: 'test',
      worker: 'default', workspace: { mode: 'scratch' } }, signal) as typeof ref;
    await tasks.flush();
    await tasks.handle(client.id, { method: 'accept', ...ref }, signal);
    await tasks.recordExit(client.id, ref.taskId, ref.attemptId);
  } finally { clock.mock.restore(); journal.close(); }
  const db = new DatabaseSync(join(root, 'tasks.sqlite'));
  try {
    db.exec(`CREATE TRIGGER reject_expiry BEFORE UPDATE OF answer ON attempts
      WHEN new.answer IS NULL BEGIN SELECT RAISE(ABORT,'fixture:blocked'); END`);
    host = open();
    await host.initialize();
    assert.equal(host.snapshot().expiryFailure, true);
    assert.equal((await requestWorker(connection, { method: 'result', ...ref }) as any).summary, 'fixture-answer');
    await host.shutdown();
    db.exec('DROP TRIGGER reject_expiry');
  } finally { db.close(); }
  host = open();
  await host.initialize();
  assert.equal(host.snapshot().expiryFailure, false);
  const result = await requestWorker(connection, { method: 'result', ...ref }) as any;
  assert.equal(result.resultAvailable, false);
  assert.equal(result.disposition, 'recycle');
  assert.equal(result.approval, 'approved');
});

test('600 durable attempts, bounded streams, historical receipts and missing key recovery', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-worker-journal-'));
  let journal = await WorkerJournal.open(root, cipher);
  t.after(async () => { journal.close(); await removeTestProfile(root); });
  let runs = 0;
  const open = () => WorkerTasks.open(journal, () => ({ current: () => true, scratch: true,
    projects: [], revision: 'one', workers: new Map([['default', 'read']]) }),
  async e => { runs++; e.publish('secret-result-' + runs); return 'end_turn'; });
  const dispatch = { method: 'dispatch', key: 'a', worker: 'default', workspace: { mode: 'scratch' },
    message: 'private prompt' } as const;
  const signal = new AbortController().signal;
  const tasks = await open();
  const ref = await tasks.handle('caller', dispatch, signal) as { taskId: string; attemptId: string };
  for (let i = 1; i < 600; i++) {
    await tasks.handle('caller', { ...dispatch, key: `k${i}` }, signal);
  }
  await tasks.flush();
  await assert.rejects(tasks.handle('caller', { method: 'wait', ...ref, cursor: 0 }, signal), /stale/);
  const query = { method: 'result', ...ref } as const;
  assert.equal((await tasks.handle('caller', query, signal) as any).summary, 'secret-result-1');
  journal.close();
  const raw = await readFile(join(root, 'tasks.sqlite'));
  assert.ok(!raw.includes('secret-result') && !raw.includes('private prompt'));
  journal = await WorkerJournal.open(root, cipher);
  const restarted = await open();
  assert.deepEqual(await restarted.handle('caller', dispatch, signal), ref);
  assert.equal((await restarted.handle('caller', query, signal) as any).summary, 'secret-result-1');
  await assert.rejects(restarted.handle('other', query, signal), /scope/);
  journal.close();
  journal = await WorkerJournal.open(root, { ...cipher, decrypt: () => { throw new Error(); } });
  const lost = await open();
  assert.deepEqual(await lost.handle('caller', dispatch, signal), ref);
  assert.equal((await lost.handle('caller', query, signal) as any).resultAvailable, false);
  const entries = new Set<string>();
  let cursor: string | undefined;
  let size = 0;
  do {
    const page = lost.inventory(() => ({ connected: false }), cursor);
    assert.equal(page.attempts, 600);
    assert.equal(page.tasks, 600);
    assert.equal(page.disconnected, 600);
    assert.equal(page.rows.length, 10);
    assert.doesNotMatch(JSON.stringify(page), /secret-result|private prompt/);
    for (const row of page.rows) {
      assert.ok(!entries.has(row.attemptId));
      entries.add(row.attemptId);
      size += row.bytes;
    }
    cursor = page.next;
    if (!cursor) assert.equal(size, page.bytes);
  } while (cursor);
  assert.equal(entries.size, 600);
  assert.ok(entries.has(ref.attemptId));
  assert.throws(() => lost.inventory(() => undefined, ref.attemptId), /stale/);
  assert.equal(runs, 600);
});

test('dedicated project creation is optional, durable, name-only and scoped to one connection', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-create-'));
  const open = () => new WorkerHost({ root, keyHelper, runtime: '', ...cipher, available: () => true,
    allowed: () => false, request: async () => assert.fail('unexpected model request'),
    account: () => ({ id: 'fixture', channel: 'fixture', endpoint: '', key: '' }) });
  let host = open();
  t.after(async () => { await host.shutdown(); await removeTestProfile(root); });
  await host.initialize();
  await host.action({ type: 'enable' });
  const pair = { type: 'pair', binding: host.snapshot().binding, name: 'test', preset: 'custom',
    model: 'step-5', projects: [], background: false };
  const [plain] = (await host.action({ ...pair, scratch: true })).clients;
  const request = { method: 'create_project', name: 'demo' } as const;
  const connect = async (file: string) => unsealConnection(keyHelper, JSON.parse(await readFile(file, 'utf8')));
  await assert.rejects(requestWorker(await connect(plain.connection), request), /scope/);
  const client = (await host.action({ ...pair, createProjects: true, policy: { preset: 'ask', reviewer: 'local' } })).clients[1];
  const connection = await connect(client.connection);
  for (const name of ['../bad', 'D:\\bad', 'NUL', '.git', 'a/b'])
    await assert.rejects(requestWorker(connection, { ...request, name }), /invalid-input/);
  const result = await requestWorker(connection, request) as { id: string; cwd: string };
  assert.equal(result.cwd, join(root, 'projects', client.id, 'demo'));
  assert.equal(await readFile(join(result.cwd, 'README.md'), 'utf8'), '# Project\n');
  assert.deepEqual(await requestWorker(connection, request), result);
  await assert.rejects(requestWorker(connection, { ...request, name: 'DEMO' }), /key-conflict/);
  await host.shutdown();
  host = open();
  await host.initialize();
  const catalog = await requestWorker(connection, { method: 'discover' }) as any;
  assert.equal(catalog.projects[0].id, result.id);
  assert.equal(catalog.projects[0].repairs, true);
  assert.ok(catalog.workers.includes('repair'));
  await host.action({ type: 'revoke', id: client.id });
  assert.equal(await readFile(join(result.cwd, 'README.md'), 'utf8'), '# Project\n');
});

test('pending paths do not probe disk; approval binds the inspected identity and disconnect invalidates inspection', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-access-'));
  const cwd = join(root, 'unregistered');
  let checks = 0;
  const host = new WorkerHost({ root, keyHelper, runtime: '', ...cipher, available: () => true,
    allowed: () => false, eligible(path) { checks++; return path === cwd; },
    request: async () => assert.fail('unexpected model request'),
    account: () => ({ id: 'fixture', channel: 'fixture', endpoint: '', key: '' }) });
  t.after(async () => { await host.shutdown(); await removeTestProfile(root); });
  await host.initialize();
  await host.action({ type: 'enable' });
  const [client] = (await host.action({ type: 'pair', binding: host.snapshot().binding, name: 'test', preset: 'custom',
    model: 'step-5', onDemand: true, projects: [], background: false })).clients;
  const connection = await unsealConnection(keyHelper, JSON.parse(await readFile(client.connection, 'utf8')));
  for (const view of [undefined, 'brief'] as const) {
    const catalog = await requestWorker(connection, { method: 'discover', view }) as any;
    assert.equal(catalog.projectScope, 'selected');
    assert.deepEqual(catalog.directoryRequest, { defaultMode: 'read', modes: ['read'], repairReview: 'local',
      durations: ['task', 'session', 'persistent'], approvedBy: 'local' });
  }
  const request = { method: 'request_access', key: 'once', cwd, reason: 'inspect' } as const;
  for (const mode of ['direct', 'isolated'] as const)
    await assert.rejects(requestWorker(connection, { ...request, mode }), /scope/);
  const pending = await requestWorker(connection, request) as { id: string; state: string };
  assert.equal(pending.state, 'pending');
  await assert.rejects(requestWorker(connection, { ...request, mode: 'direct' }), /key-conflict/);
  assert.equal(host.index().pendingAccess, 1);
  assert.equal(checks, 0);
  assert.equal(host.idle(0), false);
  const action = { type: 'access', id: client.id, request: pending.id, decision: 'inspect' };
  await assert.rejects(host.action(action), /scope/);
  await mkdir(cwd);
  const inspect = async () => (await host.action(action)).clients[0].requests[0].check;
  const grant = (check?: string) => host.action({ type: 'grant', id: client.id, request: pending.id, check, scope: 'persistent' });
  const expired = await inspect();
  const firstCheckTime = Date.now();
  const clock = t.mock.method(Date, 'now', () => firstCheckTime + 300001);
  try {
    assert.equal(host.idle(60000), true);
    await assert.rejects(grant(expired), /stale/);
    assert.equal(host.index().pendingAccess, 1);
  } finally { clock.mock.restore(); }
  const first = await inspect();
  await rename(cwd, join(root, 'old'));
  await mkdir(cwd);
  await assert.rejects(grant(first), /scope/);
  await assert.rejects(grant(first), /stale/);
  const second = await inspect();
  await host.invalidate();
  await host.initialize();
  await assert.rejects(grant(second), /stale/);
  await grant(await inspect());
  assert.equal(host.index().pendingAccess, 0);
  assert.deepEqual(await requestWorker(connection, request), { id: pending.id, state: 'persistent' });
  const discover = async () => (await requestWorker(connection, { method: 'discover' }) as any).projects;
  assert.deepEqual(await discover(), [{ id: pending.id, cwd, access: 'read', isolated: false, scope: 'persistent' }]);
  await host.action({ ...action, decision: 'revoke' });
  assert.deepEqual(await discover(), []);
  assert.deepEqual(await requestWorker(connection, request), { id: pending.id, state: 'revoked' });
});

test('limited pairing uses a fail-closed settings version until the last limited connection is revoked', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-worker-limits-'));
  const open = () => new WorkerHost({ root, keyHelper, runtime: '',
    ...cipher, available: () => true, allowed: () => false, request: async () => assert.fail('unexpected request'),
    account: () => ({ id: 'fixture', channel: 'fixture', endpoint: '', key: '' }) });
  let host = open();
  t.after(async () => { await host.shutdown(); await removeTestProfile(root); });
  const version = async () => {
    const { sealed } = JSON.parse(await readFile(join(root, 'settings.json'), 'utf8'));
    return JSON.parse(cipher.decrypt(Buffer.from(sealed, 'base64'))).version;
  };
  await host.initialize();
  await host.action({ type: 'enable' });
  const pair = () => ({ type: 'pair', binding: host.snapshot().binding, name: 'test', preset: 'custom',
    model: 'step-5', projects: [], scratch: true, background: false });
  const [plain] = (await host.action(pair())).clients;
  const broken = join(root, 'broken.json');
  await writeFile(broken, 'not JSON');
  assert.deepEqual(await probeConnections([broken, plain.connection], keyHelper), { active: [1], selected: 1 });
  assert.equal(host.snapshot().clients[0].connected, false);
  assert.equal(await version(), 1);
  const limited = (await host.action({ ...pair(), requestLimit: 96 })).clients[1];
  assert.deepEqual(await probeConnections([plain.connection, limited.connection], keyHelper), { active: [0, 1], selected: null });
  assert.equal(await version(), 2);
  for (const builtins of [[], ['repair'], ['explorer', 'explorer'], ['unknown'], 'default', null])
    await assert.rejects(host.action({ ...pair(), builtins }), /invalid-input/);
  const restricted = (await host.action({ ...pair(), builtins: ['explorer'] })).clients[2];
  assert.equal(await version(), 3);
  await assert.rejects(host.action({ ...pair(), recordConversation: 'true' }), /invalid-input/);
  const recorded = (await host.action({ ...pair(), recordConversation: true })).clients[3];
  const appearance = { name: 'Test caller', color: '#168578', border: 'stripe', avatar: Buffer.alloc(4096).toString('base64') };
  const change = { type: 'appearance', id: recorded.id, revision: recorded.revision, binding: host.snapshot().binding, appearance };
  for (const bad of [{ avatar: 'https://example.org/' }, { name: 'fake\u202e' }, { color: 'url(x)' }, { border: 'none' }, { preset: 'Codex' }])
    await assert.rejects(host.action({ ...change, appearance: { ...appearance, ...bad } }), /invalid-input/);
  await assert.rejects(host.action({ ...change, revision: restricted.revision }), /stale/);
  const edited = (await host.action(change)).clients[3];
  assert.equal(edited.connection, recorded.connection);
  assert.equal(edited.listening, true);
  assert.deepEqual(edited.appearance, appearance);
  await host.action({ type: 'test', id: recorded.id });
  assert.equal(await version(), 4);
  await host.shutdown();
  host = open();
  await host.initialize();
  assert.equal(host.snapshot().clients[0].recordConversation, false);
  assert.equal(host.snapshot().clients[3].recordConversation, true);
  assert.deepEqual(host.snapshot().clients[3].appearance, appearance);
  await host.action({ type: 'revoke', id: recorded.id });
  assert.equal(await version(), 3);
  assert.equal(host.snapshot().clients[1].remainingRequests, 96);
  assert.deepEqual(host.snapshot().clients[2].builtins, ['explorer']);
  const rotated = (await host.action({ type: 'rotate', id: restricted.id })).clients[2];
  const candidates = [restricted.connection, rotated.connection];
  assert.deepEqual(await probeConnections(candidates, keyHelper), { active: [1], selected: 1 });
  const connection = await unsealConnection(keyHelper, JSON.parse(await readFile(rotated.connection, 'utf8')));
  assert.deepEqual((await requestWorker(connection, { method: 'discover' }) as any).workers, ['explorer']);
  assert.equal(await version(), 3);
  await host.action({ type: 'revoke', id: restricted.id });
  assert.deepEqual(await probeConnections(candidates, keyHelper), { active: [], selected: null });
  for (const path of candidates) assert.ok((await readFile(path)).length);
  assert.equal(await version(), 2);
  await host.action({ type: 'rotate', id: limited.id });
  assert.equal(await version(), 2);
  await host.action({ type: 'revoke', id: limited.id });
  assert.equal(await version(), 1);
  await host.action({ type: 'test', id: plain.id });
});

test('interrupted tasks can leave daily summaries without accepting, replaying or losing their history', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-notice-'));
  const project = join(root, 'project');
  await mkdir(project);
  const open = () => new WorkerHost({ root, keyHelper, runtime: '', ...cipher, available: () => true,
    allowed: p => p === project, eligible: p => p === project, request: async () => assert.fail('unexpected model request'),
    account: () => ({ id: 'fixture', channel: 'fixture', endpoint: '', key: '' }) });
  let host = open();
  t.after(async () => { await host.shutdown(); await removeTestProfile(root); });
  await host.initialize();
  await host.action({ type: 'enable' });
  const [client] = (await host.action({ type: 'pair', binding: host.snapshot().binding, name: 'wb', preset: 'custom',
    model: 'step-5', projects: [{ path: project, alias: 'demo', isolated: true }], background: false })).clients;
  await host.shutdown();
  const ref = { taskId: randomUUID(), attemptId: randomUUID() };
  const seed: Attempt = { ...ref, caller: client.id, revision: client.revision, worker: 'default', keyHash: 'original',
    inputHash: 'input', projectId: client.projects[0].id, workspace: { mode: 'isolated', project: 'demo' },
    createdAt: 1, phase: 'running', accepted: false };
  const pending = { taskId: randomUUID(), attemptId: randomUUID() };
  const journal = await WorkerJournal.open(root, cipher);
  try {
    await journal.save(undefined, seed, 'partial report');
    await journal.save(undefined, { ...seed, ...pending, keyHash: 'request', phase: 'end_turn', disposition: 'retain', release: 'unknown' });
  } finally { journal.close(); }
  host = open();
  await host.initialize();
  const detail = () => host.detail(ref.taskId, ref.attemptId);
  const hide = { type: 'daily-notice', ...ref, binding: host.index().accountBinding, dismissed: true };
  assert.equal(detail().dailyNotice, 'shown');
  await assert.rejects(host.action({ ...hide, binding: '0'.repeat(64) }), /stale/);
  await assert.rejects(host.action({ ...hide, attemptId: randomUUID() }), /stale/);
  await assert.rejects(host.action({ ...hide, ...pending }), /stale/);
  await host.action(hide);
  await host.shutdown();
  host = open();
  await host.initialize();
  const saved = detail();
  assert.equal(saved.dailyNotice, 'dismissed');
  assert.equal(saved.phase, 'unconfirmed');
  assert.equal(saved.accepted, false);
  assert.equal(saved.release, 'unknown');
  assert.equal(saved.summary, 'partial report');
  await host.action({ ...hide, binding: host.index().accountBinding, dismissed: false });
  assert.equal(detail().dailyNotice, 'shown');
});

test('connection authorization changes in place and rejects old ACP, stale drafts and unavailable routes', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-edit-authorization-'));
  const first = join(root, 'first'), second = join(root, 'second');
  await Promise.all([mkdir(first), mkdir(second)]);
  const route = 'a'.repeat(64);
  const fixture = { id: 'fixture', channel: 'fixture', endpoint: '', key: '' } as const;
  let account: 'fixture' | 'api' = 'fixture';
  let sources: WorkerSource[] = [{ route: { id: route, model: 'custom', provider: 'fixture', efforts: [] }, account: fixture, mapping: {} }];
  const open = () => new WorkerHost({ root, keyHelper, runtime: '', ...cipher, available: () => true,
    allowed: p => p === first || p === second, eligible: p => p === first || p === second,
    sources: () => sources, request: async () => assert.fail('unexpected model request'),
    account: () => ({ ...fixture, channel: account }) });
  let host = open();
  t.after(async () => { await host.shutdown(); await removeTestProfile(root); });
  await host.initialize();
  await host.action({ type: 'enable' });
  const binding = () => host.snapshot().binding;
  const [original] = (await host.action({ type: 'pair', binding: binding(), name: 'fixture', preset: 'custom',
    model: 'step-5', projects: [{ path: first, alias: 'first' }], background: false })).clients;
  const descriptor = await readFile(original.connection, 'utf8');
  const connection = await unsealConnection(keyHelper, JSON.parse(descriptor));
  const discover = () => requestWorker(connection, { method: 'discover' }) as Promise<any>;
  const publicKey = Buffer.alloc(32, 7).toString('base64url');
  await host.action({ type: 'retention-trust', id: original.id, revision: original.revision, binding: binding(), publicKey });
  const initial = await discover();
  const acp = new WorkerAcp(acpChannel(connection), () => {});
  await acp.receive({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });
  const session = await acp.receive({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: first, mcpServers: [] } }) as any;
  assert.ok(session.result.sessionId);

  const action = { type: 'authorization', id: original.id, revision: original.revision,
    authorizationRevision: original.authorizationRevision, binding: binding(), model: 'step-5',
    projects: [{ path: first, alias: 'first' }] };
  const unchanged = (await host.action(action)).clients[0];
  assert.equal(unchanged.authorizationRevision, original.authorizationRevision);
  assert.equal(unchanged.connected, true);
  const nextAction = { ...action, model: 'step-3.7-flash', routes: [route], poolDefault: route,
    projects: [{ path: second, alias: 'second', isolated: true, repairs: true }], builtins: ['reviewer'], requestLimit: 13, dailyLimit: 3 };
  const edited = (await host.action(nextAction)).clients[0];
  assert.equal(edited.connection, original.connection);
  assert.equal(await readFile(original.connection, 'utf8'), descriptor);
  assert.equal(edited.revision, original.revision);
  assert.notEqual(edited.authorizationRevision, original.authorizationRevision);
  assert.equal(edited.retentionKey, publicKey);
  assert.equal(edited.remainingRequests, 13);
  assert.equal(edited.dailyRemaining, 3);
  assert.equal(edited.projects[0].path, second);
  assert.notEqual(edited.projects[0].id, initial.projects[0].id);
  await assert.rejects(host.action(nextAction), /stale/);
  const blocked = await acp.receive({ jsonrpc: '2.0', id: 3, method: 'session/prompt',
    params: { sessionId: session.result.sessionId, prompt: [{ type: 'text', text: 'read' }] } }) as any;
  assert.match(blocked.error.message, /authorization changed.*no task submitted/i);
  await assert.rejects(requestWorker(connection, { method: 'dispatch', key: 'legacy-acp', worker: 'reviewer', lease: 'wait',
    workspace: { mode: 'direct', cwd: second }, message: 'do not start' }), /authorization-changed/);
  const fresh = await discover();
  assert.deepEqual(fresh.workers, ['reviewer', 'repair']);
  assert.equal(fresh.routes[0].model, 'custom');
  await assert.rejects(requestWorker(connection, { method: 'dispatch', key: 'old-project', worker: 'reviewer',
    workspace: { mode: 'direct', cwd: first }, message: 'do not start' }), /scope/);
  sources = [];
  await assert.rejects(requestWorker(connection, { method: 'dispatch', key: 'stale-default', worker: 'reviewer',
    workspace: { mode: 'direct', cwd: second }, message: 'do not start' }), /scope/);
  assert.deepEqual(host.snapshot().clients[0].routeIds, [route]);
  const closed = (await host.action({ ...nextAction, authorizationRevision: edited.authorizationRevision, projects: [], builtins: [] })).clients[0];
  assert.deepEqual(closed.projects, []);
  assert.deepEqual((await discover()).workers, []);
  await host.shutdown();
  host = open();
  await host.initialize();
  assert.equal(host.snapshot().clients[0].authorizationRevision, closed.authorizationRevision);
  assert.equal(host.snapshot().clients[0].connection, original.connection);
  assert.deepEqual((await discover()).projects, []);
  await host.invalidate();
  account = 'api';
  await host.resumeAccount();
  await assert.rejects(host.action({ ...nextAction, binding: binding(), authorizationRevision: closed.authorizationRevision }), /stale/);
});

test('local templates are account-scoped, revision-bound and do not enable another connection proposal', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-local-templates-'));
  const repo = join(root, 'repo');
  await mkdir(repo);
  let channel: 'fixture' | 'api' = 'fixture';
  const open = () => new WorkerHost({ root, keyHelper, runtime: '', ...cipher, available: () => true, allowed: p => p === repo,
    request: async () => assert.fail('unexpected model request'),
    account: () => ({ id: 'fixture', channel, endpoint: '', key: '' }) });
  let host = open();
  t.after(async () => { await host.shutdown(); await removeTestProfile(root); });
  await host.initialize();
  await host.action({ type: 'enable' });
  const binding = () => host.snapshot().binding;
  const create = { type: 'template', binding: binding(), name: '  Read project  ', instructions: 'Read tree\r\nSummarize.' };
  await assert.rejects(host.action({ ...create, instructions: '/resume' }), /invalid-input/);
  const [template] = (await host.action(create)).templates!;
  assert.equal(template.name, 'Read project');
  assert.equal(template.instructions, 'Read tree\nSummarize.');
  const config = { type: 'pair', binding: binding(), name: 'fixture', preset: 'custom', model: 'step-5',
    background: false, projects: [{ path: repo, alias: 'repo' }], builtins: [], customTemplates: [template.id],
    templateRevisions: { [template.id]: template.revision } };
  const [first] = (await host.action(config)).clients;
  const read = async (client: typeof first) => unsealConnection(keyHelper, JSON.parse(await readFile(client.connection, 'utf8')));
  const connection = await read(first);
  assert.equal(await acpChannel(connection).checkDirectory(repo), template.id);
  const old = host.snapshot().templates![0];
  const edit = { ...create, ...old, instructions: 'Summarize the repository.' };
  const [, second] = (await host.action(config)).clients;
  await assert.rejects(host.action(edit), /stale/);
  const edited = await host.action({ ...edit, affected: host.snapshot().templates![0].affected });
  assert.equal(edited.templates![0].affected.length, 2);
  assert.ok(edited.clients.every(c => c.authorizationRevision !== [first, second].find(p => p.id === c.id)?.authorizationRevision));
  await assert.rejects(host.action(config), /stale/);
  const proposal = await requestWorker(connection, { method: 'propose', key: 'name', name: 'ReadOnly',
    instructions: 'Read files and summarize.' }) as { id: string };
  await host.action({ type: 'profile', id: first.id, proposal: proposal.id, approve: true });
  const discover = (conn = connection) => requestWorker(conn, { method: 'discover' }) as Promise<any>;
  assert.ok((await discover()).workers.includes(proposal.id));
  assert.ok(!(await discover(await read(second))).workers.includes(proposal.id));
  const current = host.snapshot().clients[0];
  const update = { ...config, type: 'authorization', id: current.id, revision: current.revision,
    authorizationRevision: current.authorizationRevision, disabledProposals: [proposal.id],
    templateRevisions: { [template.id]: edited.templates![0].revision } };
  const { name: _name, preset: _preset, background: _background, ...authorization } = update;
  await host.action(authorization);
  assert.deepEqual((await discover()).workers, [template.id]);
  await host.shutdown();
  host = open();
  await host.initialize();
  assert.deepEqual((await discover()).workers, [template.id]);
  await host.invalidate();
  channel = 'api';
  assert.deepEqual(host.snapshot().templates, []);
  await assert.rejects(host.action({ ...config, binding: binding() }), /stale/);
});

test('upgrade blocks background launch and existing connections until rollback', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-worker-update-'));
  const project = join(root, 'repo');
  await mkdir(project);
  let channel: 'fixture' | 'api' = 'fixture';
  const host = new WorkerHost({ root, keyHelper, runtime: '', ...cipher, available: () => true,
    allowed: path => path === project, request: async () => assert.fail('unexpected model request'),
    account: () => ({ id: 'fixture', channel, endpoint: '', key: '' }) });
  t.after(async () => { await host.shutdown(); await removeTestProfile(root); });
  await host.initialize();
  await host.action({ type: 'enable' });
  const [client] = (await host.action({ type: 'pair', binding: host.snapshot().binding, name: 'test', preset: 'custom', model: 'step-5',
    projects: [{ path: project, alias: 'repo' }], builtins: ['explorer'], background: true })).clients;
  const connection = await unsealConnection(keyHelper, JSON.parse(await readFile(client.connection, 'utf8')));
  assert.equal(await acpChannel(connection).checkDirectory(project), 'explorer');
  const discover = () => requestWorker(connection, { method: 'discover' });
  await discover();
  await host.invalidate();
  await assert.rejects(discover());
  await host.resumeAccount();
  await host.resumeAccount();
  await discover();
  await host.invalidate();
  channel = 'api';
  await host.resumeAccount();
  await assert.rejects(discover());
  assert.deepEqual(host.snapshot().clients, []);
  const other = { type: 'revoke-other-bindings', confirmation: host.snapshot().otherBindings };
  assert.ok(other.confirmation);
  await assert.rejects(host.action({ type: 'revoke', id: client.id }), /scope/);
  await assert.rejects(host.action({ type: 'rotate', id: client.id }), /scope/);
  channel = 'fixture';
  await assert.rejects(host.action(other), /stale/);
  assert.equal(host.snapshot().clients[0].listening, false);
  await host.resumeAccount();
  await discover();
  assert.equal(host.snapshot().clients[0].id, client.id);
  await host.prepareUpdate();
  await host.resumeAccount();
  assert.equal(await host.canStart(connection.endpoint), false);
  await host.initialize();
  await assert.rejects(discover());
  await assert.rejects(host.action({ type: 'enable' }), /unavailable/);
  await host.resumeAfterUpdateFailure();
  await discover();
  assert.equal(await host.canStart(connection.endpoint), true);
  await host.invalidate();
  channel = 'api';
  const [second] = (await host.action({ type: 'pair', binding: host.snapshot().binding, name: 'second', preset: 'custom',
    model: 'step-5', projects: [], scratch: true, background: false })).clients;
  await assert.rejects(host.action(other), /stale/);
  const confirm = { ...other, confirmation: host.snapshot().otherBindings };
  const kept = await host.action(confirm);
  assert.deepEqual(kept.clients.map(c => c.id), [second.id]);
  await host.action({ type: 'test', id: second.id });
  assert.equal(kept.otherBindings, undefined);
  await assert.rejects(host.action(confirm), /stale/);
  assert.equal(await host.canStart(connection.endpoint), false);
});
