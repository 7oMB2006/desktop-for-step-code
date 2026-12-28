import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { WorkerTasks, type WorkerExecutor, type WorkerGrant } from '../electron/worker-tasks';
import type { WorkerOperation } from '../electron/worker-protocol';

const { readReplay } = await import(new URL('../../skills/dfsc-worker/scripts/replay.mjs', import.meta.url).href);
const dispatch = { method: 'dispatch', key: 'first', worker: 'default', workspace: { mode: 'scratch' },
  message: 'private prompt' } as const;
type Ref = { taskId: string; attemptId: string };
async function fixture(execute: WorkerExecutor, reserve?: Parameters<typeof WorkerTasks.open>[3]) {
  let state: unknown;
  const store = { load: async () => structuredClone(state), save: async (value: unknown) => { state = structuredClone(value); } };
  let valid = true;
  const grant: WorkerGrant = { projects: [], scratch: true, current: () => valid,
    workers: new Map([['default', 'read']]), revision: '1' };
  const open = async () => {
    const tasks = await WorkerTasks.open(store, () => grant, execute, reserve);
    const call = (op: WorkerOperation, caller = 'a') => tasks.handle(caller, op, new AbortController().signal);
    return { call, tasks, revoke: () => { valid = false; tasks.revoke('a'); } };
  };
  return { ...await open(), open, store, grant };
}

test('clipped summaries advertise replay only for a complete, still available latest stream', async () => {
  const full = 'a'.repeat(16000) + '完整输出';
  const f = await fixture(async e => {
    e.publish(full.slice(0, 16000));
    e.progress({ id: 'tool', action: 'read', status: 'completed' });
    e.publish(full.slice(16000));
    return 'end_turn';
  });
  const ref = await f.call(dispatch) as Ref;
  await f.tasks.flush();
  const result = await f.call({ method: 'result', ...ref }) as any;
  assert.equal(result.truncated, true);
  assert.equal(result.summary.length, 16000);
  assert.deepEqual(result.replay, { cursor: 0, end: 3, bytes: Buffer.byteLength(full),
    sha256: createHash('sha256').update(full).digest('hex') });
  const first = await f.call({ method: 'wait', ...ref, cursor: 0 }) as any;
  const last = await f.call({ method: 'wait', ...ref, cursor: first.cursor }) as any;
  assert.equal(last.cursor, result.replay.end);
  assert.equal(last.stopReason, 'end_turn');
  assert.equal([...first.chunks, ...last.chunks].filter(c => typeof c === 'string').join(''), full);
  const read = (method: 'result' | 'wait', args: Ref & { cursor: number }) => f.call({ ...args, method });
  assert.deepEqual(await readReplay(ref, read), { ...ref, bytes: Buffer.byteLength(full), sha256: result.replay.sha256,
    streamVerified: true, text: full });
  await f.call({ method: 'send', taskId: ref.taskId, previousAttempt: ref.attemptId, key: 'second', message: 'continue' });
  await f.tasks.flush();
  assert.equal((await f.call({ method: 'result', ...ref }) as any).replay, undefined);
  await assert.rejects(readReplay(ref, read), /replay-unavailable/);
});

test('the portable replay helper rejects incomplete, foreign, partial and inconsistent receipts', async () => {
  const ids = { taskId: 'task', attemptId: 'attempt' };
  const full = 'a'.repeat(15999) + '\u{1F680}正文';
  const summary = full.slice(0, 16000);
  const replay = { cursor: 0, end: 2, bytes: Buffer.byteLength(full), sha256: createHash('sha256').update(full).digest('hex') };
  const result = { ...ids, phase: 'end_turn', truncated: true, summary, replay };
  const run = (overrides = {}, start = {}, end = {}) => readReplay(ids, async (method: string, args: Ref & { cursor?: number }) => {
    if (method === 'result') {
      assert.deepEqual(args, ids);
      return { ...result, ...overrides };
    }
    assert.equal(method, 'wait');
    if (!args.cursor) return { ...ids, chunks: [summary], cursor: 1, ...start };
    assert.deepEqual(args, { ...ids, cursor: 1 });
    return { ...ids, chunks: [full.slice(16000)], cursor: 2, stopReason: 'end_turn', ...end };
  });
  assert.equal((await run()).text, full);
  await assert.rejects(run({ taskId: 'other' }), /receipt-mismatch/);
  for (const invalid of [{ replay: undefined }, { phase: 'max_tokens' }, { checkpoint: {} }, { control: 'local' },
    { replay: { ...replay, end: 65537 } }, { replay: { ...replay, bytes: 524289 } }]) {
    await assert.rejects(run(invalid), /replay-unavailable/);
  }
  for (const invalid of [{ attemptId: 'changed' }, { chunks: [], cursor: 0 }, { cursor: 2 }, { stopReason: 'end_turn' }]) {
    await assert.rejects(run({}, invalid), /incomplete-replay/);
  }
  for (const invalid of [{ taskId: 'changed' }, { stopReason: 'max_tokens' }, { checkpoint: {} }, { cursor: 1 }]) {
    await assert.rejects(run({}, {}, invalid), /incomplete-replay/);
  }
  await assert.rejects(run({ summary: 'wrong' }), /replay-digest-mismatch/);
  await assert.rejects(run({ replay: { ...replay, bytes: replay.bytes + 1 } }), /replay-digest-mismatch/);
  await assert.rejects(run({ replay: { ...replay, sha256: '0'.repeat(64) } }), /replay-digest-mismatch/);
});

test('only reported requests contribute to token subtotals, retaining gap counts across restarts', async () => {
  const f = await fixture(async e => {
    e.modelRequest?.(); e.modelUsage?.(41, 8);
    e.modelRequest?.(); e.modelUsageGap?.('missing');
    e.modelRequest?.(); e.modelUsageGap?.('missing');
    e.modelRequest?.(); e.modelUsageGap?.('zero');
    e.modelRequest?.(); // No complete response before cancellation.
    return 'cancelled';
  });
  const ref = await f.call(dispatch) as Ref;
  await f.tasks.flush();
  for (const { call } of [f, await f.open()]) {
    const { evidence } = await call({ method: 'result', ...ref }) as any;
    assert.equal(evidence.requests, 5);
    assert.equal(evidence.reported, 1);
    assert.deepEqual(evidence.usageGaps, { missing: 2, zero: 1, unsettled: 1 });
    assert.equal(evidence.inputTokens, 41);
    assert.equal(evidence.outputTokens, 8);
  }
});

test('a checkpoint needs explicit acceptance and keeps the final report, not just the first 16K', async () => {
  const f = await fixture(async e => {
    e.modelLimits?.({ contextWindow: 65536, maxTokens: 8192, source: 'fallback' });
    e.modelRequest?.();
    e.publish('x'.repeat(16000));
    e.forcedFinish?.('time');
    e.publish('check remaining tests');
    return 'end_turn';
  });
  const ref = await f.call(dispatch) as Ref;
  await f.tasks.flush();
  const result = await f.call({ method: 'result', ...ref }) as any;
  assert.deepEqual(result.checkpoint, { state: 'needs_decision', reason: 'time', reportTruncated: true });
  assert.equal(result.replay, undefined);
  assert.ok(result.summary.endsWith('check remaining tests'));
  await assert.rejects(f.call({ method: 'accept', ...ref }), /partial-result/);
  await f.call({ method: 'accept', ...ref, acceptPartial: true });
});

test('exploration text cannot replace an empty checkpoint', async () => {
  const f = await fixture(async e => {
    e.modelLimits?.({ contextWindow: 65536, maxTokens: 8192, source: 'fallback' });
    e.publish('starting investigation');
    e.forcedFinish?.('time');
    e.publish('  ');
    return 'end_turn';
  });
  const ref = await f.call(dispatch) as Ref;
  await f.tasks.flush();
  const status = await f.call({ method: 'status', taskId: ref.taskId }) as any;
  assert.equal(status.phase, 'unconfirmed');
  assert.equal(status.checkpoint, undefined);
  await assert.rejects(f.call({ method: 'accept', ...ref, acceptPartial: true }), /stale|unconfirmed/);
});

test('authorization generations fence old actions without reopening durable dispatch keys', async () => {
  let runs = 0;
  const f = await fixture(async e => { runs++; e.publish('review'); return 'end_turn'; });
  const initial = '00000000-0000-4000-8000-000000000001';
  const updated = '00000000-0000-4000-8000-000000000002';
  f.grant.authorizationRevision = initial;
  const op = { ...dispatch, authorizationRevision: initial };
  const ref = await f.call(op) as Ref;
  await f.tasks.flush();
  f.grant.authorizationRevision = updated;
  assert.deepEqual(await f.call(op), ref);
  await assert.rejects(f.call({ ...op, message: 'different intent' }), /key-conflict/);
  await assert.rejects(f.call({ ...op, key: 'old-acp-first-prompt' }), /authorization-changed/);
  await assert.rejects(f.call({ method: 'send', taskId: ref.taskId, previousAttempt: ref.attemptId,
    key: 'followup', message: 'follow up', authorizationRevision: updated }), /authorization-changed/);
  await assert.rejects(f.call({ method: 'accept', ...ref }), /stale/);
  await assert.rejects(f.tasks.transfer(ref.taskId, ref.attemptId, { stop: false }, () => true), /stale/);
  assert.equal((await f.call({ method: 'result', ...ref }) as { summary: string }).summary, 'review');
  f.grant.workers = new Map();
  await assert.rejects(f.call({ method: 'result', ...ref }), /scope/);
  const [row] = f.tasks.localRows(() => ({ caller: 'Owner', model: 'unused', cwd: '', project: 'scratch' }));
  assert.equal(row.authorizationStale, true);
  assert.equal(f.tasks.localDetail(row).summary, 'review');
  assert.deepEqual(f.tasks.localDetail(row).resources, []);
  f.grant.workers = new Map([['default', 'read']]);
  const reopened = await f.open();
  assert.deepEqual(await reopened.call({ ...op, authorizationRevision: updated }), ref);
  assert.equal(runs, 1);
});

test('worker pool defaults apply to dispatch and explicit default; removal never falls back to Step', async () => {
  const calls: unknown[] = [];
  const f = await fixture(async e => { calls.push([e.selection?.model, e.selection?.effort]); return 'end_turn'; });
  f.grant.poolDefault = 'primary';
  f.grant.model = 'one';
  f.grant.privateModel = 'step-5';
  f.grant.routes = [{ id: 'primary', model: 'one', provider: 'fixture', efforts: ['high', 'low'] }];
  await f.call(dispatch);
  await f.tasks.flush();
  const [row] = f.tasks.localRows(() => ({ caller: 'test', project: 'test', model: 'one', cwd: '' }));
  assert.equal(row.model, 'one');
  assert.equal(row.privateModel, 'step-5');
  await f.call({ ...dispatch, key: 'second', route: 'default', effort: 'low' });
  await f.tasks.flush();
  f.grant.routes = [];
  await assert.rejects(f.call({ ...dispatch, key: 'third' }), /scope/);
  await assert.rejects(f.call({ ...dispatch, key: 'fourth', route: 'default' }), /scope/);
  assert.deepEqual(calls, [['one', undefined], ['one', 'low']]);
});

test('only authorized routes and efforts can run; changing route starts clean, retries never reselect', async () => {
  const calls: unknown[] = [];
  const f = await fixture(async e => {
    calls.push([e.selection?.model, e.selection?.effort, e.continuation, e.message]);
    e.publish('not for the other provider');
    return 'end_turn';
  });
  f.grant.routes = [{ id: 'default', model: 'step-5', provider: 'plan', efforts: [] },
    { id: 'custom', model: 'other', provider: 'fixture', efforts: ['high'] }];
  await assert.rejects(f.call({ ...dispatch, route: 'missing' }), /scope/);
  await assert.rejects(f.call({ ...dispatch, route: 'custom', effort: 'low' }), /scope/);
  const first = await f.call(dispatch) as Ref;
  await f.tasks.flush();
  const send = { method: 'send', key: 'new', taskId: first.taskId, previousAttempt: first.attemptId,
    message: 'next', route: 'custom', effort: 'high' } as const;
  const next = await f.call(send) as Ref;
  await f.tasks.flush();
  await assert.rejects(f.call({ ...send, route: 'default' }), /key-conflict/);
  await f.call({ method: 'send', key: 'last', taskId: first.taskId, previousAttempt: next.attemptId, message: 'more' });
  await f.tasks.flush();
  assert.deepEqual(calls, [['step-5', undefined, false, dispatch.message], ['other', 'high', false, 'next'],
    ['other', undefined, true, 'more']]);
});

test('local history requires the current caller revision, worker and project before reading an old reply', async () => {
  const dir = { path: 'D:\\fixture', dev: '1', ino: '2' };
  const project = { id: 'project', directory: dir, access: 'read', isolated: true } as const;
  const grant: WorkerGrant = { projects: [project], scratch: false, current: () => true,
    workers: new Map([['default', 'read']]), revision: 'one' };
  const attempt = { taskId: 'task', caller: 'a', worker: 'default', revision: 'one', projectId: project.id,
    workspace: { mode: 'isolated', project: project.id }, phase: 'end_turn', createdAt: 1, accepted: false };
  const turns = ['old', 'latest'].map(id => ({ ...attempt, attemptId: id, keyHash: id, inputHash: id }));
  let reads = 0, active: WorkerGrant | undefined = grant;
  const tasks = await WorkerTasks.open({
    load: async () => ({ version: 1, attempts: turns }), save: async () => assert.fail('unexpected write'),
    answer(id) { reads++; return `answer-${id}`; },
  }, caller => caller === 'a' ? active : undefined, async () => assert.fail('unexpected execution'));
  const [anchor] = tasks.localRows(() => ({ caller: 'agent', model: 'model', project: 'p', cwd: dir.path }));
  const history = () => tasks.localDetail(anchor, 'old');
  assert.equal(history().summary, 'answer-old');
  for (active of [undefined, { ...grant, current: () => false }, { ...grant, revision: 'new' },
    { ...grant, workers: new Map() }, { ...grant, projects: [] }, { ...grant, projects: [{ ...project, isolated: false }] }]) {
    assert.throws(history, /worker:(revoked|scope)/);
  }
  assert.equal(reads, 1);
});

test('retained discovery pages only the latest authorized public references without exposing labels or generations', async () => {
  const f = await fixture(async () => 'end_turn');
  await f.call(dispatch);
  await f.tasks.flush();
  const { attempts: [seed] } = await f.store.load() as any;
  const attempts = Array.from({ length: 36 }, (_, index) => ({
    ...seed, taskId: `task-${100 + index}`, attemptId: `attempt-${index}`,
    retained: true, label: 'private', generation: 'a'.repeat(36),
  }));
  attempts[33].revision = 'old';
  attempts[34].worker = 'unavailable';
  attempts.push({ ...attempts[35], control: 'local', attemptId: 'taken' });
  await f.store.save({ version: 1, attempts });
  const { call } = await f.open();
  const page = (afterInstance?: string) => call({ method: 'discover', afterInstance }) as Promise<any>;
  const first = await page();
  assert.equal(first.instances.length, 32);
  assert.equal(first.nextInstance, 'task-131');
  const last = await page(first.nextInstance);
  assert.equal(last.nextInstance, undefined);
  assert.deepEqual([...first.instances, ...last.instances], attempts.slice(0, 33).map(({ taskId, attemptId }) =>
    ({ taskId, attemptId, worker: 'default', mode: 'scratch', createdAt: seed.createdAt })));
  f.grant.workers = new Map();
  assert.deepEqual((await page()).instances, []);
});

test('validator is selected by grant id, not a custom name or a model claim, and preserves check evidence across restart', async () => {
  const check = { path: 'broken.cjs', command: 'node --check --input-type=commonjs -',
    exitCode: 1, line: 2, sha256: 'a'.repeat(64) } as const;
  const f = await fixture(async e => {
    e.modelRequest!();
    e.publish('All tests passed');
    e.checked?.(check);
    return 'end_turn';
  });
  f.grant.workers = new Map([['profile-1', 'read'], ['validator', 'read']]);
  f.grant.profiles = new Map(['profile-1', 'validator'].map(id => [id, { name: 'Validator', instructions: '' }]));
  const { profiles } = await f.call({ method: 'discover' }) as { profiles: { id: string; tools: string[] }[] };
  assert.deepEqual(profiles.map(p => p.tools.includes('dfsc_check_syntax')), [false, true]);
  const custom = await f.call({ ...dispatch, worker: 'profile-1' }) as Ref;
  const builtIn = await f.call({ ...dispatch, key: 'second', worker: 'validator' }) as Ref;
  await f.tasks.flush();
  const restarted = await f.open();
  const result = (ref: Ref) => restarted.call({ method: 'result', ...ref }) as Promise<any>;
  assert.equal((await result(custom)).evidence.checks, undefined);
  assert.deepEqual((await result(builtIn)).evidence.checks, [check]);
  await assert.rejects(restarted.call({ method: 'result', ...builtIn }, 'other'), /scope/);
});

test('pinned profiles reject changes before admission but preserve receipts and historical evidence', async () => {
  let runs = 0;
  const f = await fixture(async () => { runs++; return 'end_turn'; });
  const brief = { name: 'Explorer', instructions: 'project-only brief' };
  f.grant.profiles = new Map([['default', brief]]);
  f.grant.model = 'step-5';
  const discover = async () => (await f.call({ method: 'discover' }) as any).profiles[0];
  const original = await discover();
  assert.equal(original.model, 'step-5');
  assert.equal(original.limits.modelRequestsPerTurn, 64);
  assert.deepEqual(original.skills, []);
  assert.doesNotMatch(JSON.stringify(original), /project-only brief/);
  const op = { ...dispatch, profileRevision: original.profileRevision };
  const ref = await f.call(op) as Ref;
  await f.tasks.flush();
  assert.doesNotMatch(JSON.stringify(await f.store.load()), /project-only brief/);
  f.grant.model = 'step-3.7-flash';
  assert.notEqual((await discover()).profileRevision, original.profileRevision);
  await assert.rejects(f.call({ ...op, key: 'other' }), /stale/);
  f.grant.model = 'step-5';
  brief.instructions = 'different';
  assert.notEqual((await discover()).profileRevision, original.profileRevision);
  await assert.rejects(f.call({ method: 'send', taskId: ref.taskId, previousAttempt: ref.attemptId,
    key: 'follow', message: 'continue' }), /stale/);
  const restarted = await f.open();
  assert.deepEqual(await restarted.call(op), ref);
  assert.equal((await restarted.call({ method: 'result', ...ref }) as any).profileRevision, original.profileRevision);
  assert.equal(runs, 1);
});

test('admission reserves per profile, caller and global slots without charging retries', async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(async () => { await hold; return 'end_turn'; });
  f.grant.workers = new Map([['default', 'read'], ['second', 'read']]);
  const submit = (key: string, worker = 'default', caller = 'a') => f.call({ ...dispatch, key, worker }, caller);
  try {
    const ref = await submit('0');
    for (let i = 1; i < 4; i++) await submit(String(i));
    await assert.rejects(submit('4'), /limit/);
    await submit('4', 'second');
    await submit('5', 'second');
    await assert.rejects(submit('6', 'second'), /limit/);
    await submit('6', 'default', 'b');
    await submit('7', 'default', 'b');
    await assert.rejects(submit('8', 'default', 'b'), /limit/);
    assert.deepEqual(await submit('0'), ref);
  } finally { release(); await f.tasks.flush(); }
  await submit('8');
  await f.tasks.flush();
});

test('closing a one-shot CLI after receipt does not cancel scratch preparation; an explicit stop still does', async () => {
  for (const cancel of [false, true]) {
    let resume!: () => void;
    const pending = new Promise<void>(resolve => { resume = resolve; });
    let calls = 0;
    const f = await fixture(async () => { calls++; return 'end_turn'; });
    f.grant.prepareScratch = async () => { await pending; return { path: 'scratch', dev: '1', ino: '2' }; };
    const channel = new AbortController();
    const ref = await f.tasks.handle('a', dispatch, channel.signal) as Ref;
    channel.abort();
    if (cancel) await f.tasks.stopLocal(ref.taskId, ref.attemptId);
    resume();
    await f.tasks.flush();
    assert.equal(calls, cancel ? 0 : 1);
    assert.equal((await f.call({ method: 'status', taskId: ref.taskId }) as any).phase, cancel ? 'cancelled' : 'end_turn');
  }
});

test('only same-attempt wait renews an observed lease; expiry waits for release or protects uncertainty', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const fails of [false, true]) {
    let stopped = false, releases = 0;
    const f = await fixture(e => new Promise(resolve => {
      e.publish('progress');
      e.signal.addEventListener('abort', () => { stopped = true; resolve('cancelled'); });
    }));
    f.grant.releaseExpired = async () => { releases++; if (fails) throw new Error('unconfirmed'); };
    const ref = await f.call({ ...dispatch, lease: 'wait' }) as Ref;
    t.mock.timers.tick(30000);
    await f.call({ method: 'wait', ...ref, cursor: 0 });
    t.mock.timers.tick(30000);
    assert.equal(stopped, false);
    await f.call({ method: 'status', taskId: ref.taskId });
    await assert.rejects(f.call({ method: 'wait', ...ref, cursor: 0, attemptId: 'old' }), /stale/);
    t.mock.timers.tick(15000);
    assert.equal(stopped, true);
    await f.tasks.flush();
    assert.equal(releases, 1);
    const result = await f.call({ method: 'result', ...ref }) as any;
    assert.equal(result.disposition, 'hibernate');
    assert.equal(result.release, fails ? 'unknown' : 'confirmed');
  }
});

test('revocation waits for pending workspace setup and never executes after teardown', async () => {
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  let calls = 0;
  const f = await fixture(async () => { calls++; return 'end_turn'; });
  f.grant.prepareScratch = async () => { await gate; return { path: 'scratch', dev: '1', ino: '2' }; };
  await f.call(dispatch);
  let done = false;
  const revoked = f.tasks.revoke('a').then(() => { done = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false);
  resume();
  await revoked;
  assert.equal(calls, 0);
  assert.equal(f.tasks.busy(), false);
});

test('transfer fences old actions, waits for release, freezes after a crash and hands back only to a fresh runtime', async () => {
  const messages: string[] = [];
  let finish!: () => void;
  const f = await fixture(async e => {
    assert.equal(e.continuation, false);
    messages.push(e.message);
    if (messages.length === 1) await new Promise<void>(resolve => { finish = resolve; });
    e.publish('public');
    return 'end_turn';
  });
  let release!: () => void;
  f.grant.releaseWriter = () => new Promise<void>(resolve => { release = resolve; });
  f.grant.prepareScratch = async () => ({ path: 'fixture', dev: '1', ino: '2' });
  const ref = await f.call(dispatch) as Ref;
  await new Promise(resolve => setImmediate(resolve));
  const taking = f.tasks.transfer(ref.taskId, ref.attemptId, { stop: false }, () => true);
  const status = async () => await f.call({ method: 'status', taskId: ref.taskId }) as any;
  assert.equal((await status()).control, 'taking');
  await assert.rejects(f.call({ method: 'cancel', ...ref }), /stale/);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await status()).control, 'taking');
  const crash = await f.open();
  assert.equal((await crash.call({ method: 'status', taskId: ref.taskId }) as any).control, 'frozen');
  release();
  await taking;
  assert.equal((await status()).control, 'local');
  assert.equal((await f.call({ method: 'result', ...ref }) as any).summary, 'public');
  const row = f.tasks.localRows(() => ({ caller: 'a', model: 'm', project: 'p', cwd: 'c' }))[0];
  const send = { method: 'send', key: 'again', taskId: ref.taskId, previousAttempt: ref.attemptId, message: 'recheck' } as const;
  await assert.rejects(f.call(send), /stale/);
  f.grant.releaseWriter = async () => {};
  await f.tasks.transfer(ref.taskId, ref.attemptId, { generation: row.generation! }, () => true);
  const returned = await status();
  assert.equal(returned.control, 'returned');
  assert.notEqual(returned.resumeFrom, row.generation);
  await assert.rejects(f.call(send), /stale/);
  await assert.rejects(f.call({ method: 'accept', ...ref }), /stale/);
  await assert.rejects(f.call({ method: 'dispose', ...ref, action: 'archive' }), /stale/);
  await f.call({ ...send, previousAttempt: returned.resumeFrom });
  await f.tasks.flush();
  assert.deepEqual(messages, [dispatch.message, 'recheck']);
});

test('queued local stop revalidates the exact attempt, host transition and caller at abort time', async () => {
  let stopped = false;
  const f = await fixture(e => new Promise(resolve => {
    e.signal.addEventListener('abort', () => { stopped = true; resolve('cancelled'); });
  }));
  const ref = await f.call(dispatch) as Ref;
  const stop = (ready = () => true) => f.tasks.stopLocal(ref.taskId, ref.attemptId, ready);
  await assert.rejects(f.tasks.stopLocal(ref.taskId, 'old'), /stale/);
  await assert.rejects(stop(() => false), /busy/);
  const queued = stop();
  f.grant.current = () => false;
  await assert.rejects(queued, /revoked/);
  assert.equal(stopped, false);
  f.grant.current = () => true;
  await stop();
  assert.equal(stopped, true);
});

test('only fixed topics are derived from unlabelled private prompts', async () => {
  const f = await fixture(async () => 'end_turn');
  await f.call({ ...dispatch, message: '排查 CI 中 private-identifier 的失败' });
  const [row] = f.tasks.localRows(() => ({ caller: 'a', model: 'm', project: 'p', cwd: 'c' }));
  assert.equal(row.topic, 'ci');
  assert.equal(row.title, undefined);
  assert.doesNotMatch(JSON.stringify(await f.store.load()), /private-identifier/);
});

test('desktop labels survive rework but never enter external results or mutate an obsolete attempt', async () => {
  const f = await fixture(async e => { e.publish('answer'); return 'end_turn'; });
  const ref = await f.call({ ...dispatch, title: 'Review CI' }) as Ref;
  await assert.rejects(f.call({ ...dispatch, title: 'Different' }), /key-conflict/);
  const tag = () => f.tasks.labelLocal(ref.taskId, ref.attemptId, 'reference', () => true);
  await tag();
  assert.equal('label' in (await f.call({ method: 'result', ...ref }) as object), false);
  await f.call({ method: 'send', taskId: ref.taskId, previousAttempt: ref.attemptId, key: 'again', message: 'again' });
  await assert.rejects(tag(), /stale/);
  const reopened = await f.open();
  const [row] = reopened.tasks.localRows(() => ({ caller: 'a', model: 'm', project: 'p', cwd: 'c' }));
  assert.equal(row.label, 'reference');
  assert.equal(row.title, 'Review CI');
});

test('release is separate from acceptance, restart cannot confirm an interrupted disposal', async () => {
  const f = await fixture(async e => { e.publish('answer'); return 'end_turn'; });
  f.grant.hasWriter = () => true;
  const ref = await f.call(dispatch) as Ref;
  const archive = { method: 'dispose', ...ref, action: 'archive' } as const;
  await assert.rejects(f.call({ ...archive, action: 'recycle' }), /scope/);
  await assert.rejects(f.call(archive, 'other'), /scope/);
  await assert.rejects(f.call({ ...archive, attemptId: 'old' }), /stale/);
  assert.equal((await f.call(archive) as any).release, 'pending');
  const restarted = await f.open();
  assert.equal((await restarted.call(archive) as any).release, 'unknown');
  await restarted.tasks.recordExit('a', ref.taskId, ref.attemptId);
  assert.equal((await restarted.call(archive) as any).release, 'unknown');
  await Promise.all([1, 2].map(() => f.tasks.recordExit('a', ref.taskId, ref.attemptId)));
  assert.equal((await f.call(archive) as any).release, 'confirmed');
  const result = await f.call({ method: 'result', ...ref }) as any;
  assert.equal(result.summary, 'answer');
  assert.equal(result.accepted, false);
  await assert.rejects(f.call({ ...archive, action: 'retain' }), /stale/);
  await assert.rejects(f.call({ method: 'send', key: 'again', taskId: ref.taskId,
    previousAttempt: ref.attemptId, message: 'again' }), /stale/);
});

test('cached reply alone cannot attest to a live writer or its exit', async () => {
  const f = await fixture(async e => { e.publish('answer'); return 'end_turn'; });
  const ref = await f.call(dispatch) as Ref;
  await f.tasks.flush();
  const result = await f.call({ method: 'dispose', ...ref, action: 'archive' }) as any;
  assert.equal(result.resultAvailable, true);
  assert.equal(result.release, 'unknown');
});

test('observed exit is durable only for the exact settled attempt and survives a later disposal', async () => {
  const f = await fixture(async () => 'end_turn');
  const first = await f.call(dispatch) as Ref;
  await f.tasks.flush();
  const next = await f.call({ method: 'send', taskId: first.taskId, previousAttempt: first.attemptId,
    message: 'verify', key: 'followup' }) as Ref;
  await f.tasks.flush();
  await f.tasks.recordExit('a', first.taskId, first.attemptId);
  await f.tasks.recordExit('other', next.taskId, next.attemptId);
  assert.equal((await f.call({ method: 'status', taskId: next.taskId }) as any).release, undefined);
  await f.tasks.recordExit('a', next.taskId, next.attemptId);
  const restarted = await f.open();
  const result = await restarted.call({ method: 'dispose', ...next, action: 'retain' }) as any;
  assert.equal(result.release, 'confirmed');
  assert.equal(result.approval, 'pending');
  assert.equal(result.accepted, false);
});

test('capacity and expired runner checks precede the durable intent and preserve the last answer', async () => {
  let capacity = false;
  const f = await fixture(async e => { e.publish('first'); return 'end_turn'; }, (_caller, _task, continuation) => {
    if (!capacity || continuation) throw new Error(continuation ? 'worker:stale' : 'worker:limit');
    return () => {};
  });
  await assert.rejects(f.call(dispatch), /limit/);
  assert.equal(await f.store.load(), undefined);
  capacity = true;
  const ref = await f.call(dispatch) as Ref;
  const before = await f.store.load();
  await assert.rejects(f.call({ method: 'send', key: 'second', taskId: ref.taskId,
    previousAttempt: ref.attemptId, message: 'continue' }), /stale/);
  assert.deepEqual(await f.store.load(), before);
  assert.deepEqual(await f.call({ method: 'result', taskId: ref.taskId }),
    { ...ref, phase: 'end_turn', accepted: false, resultAvailable: true, summary: 'first', truncated: false });
});

test('lost receipts deduplicate across concurrent calls and restart without journalling prompts or answers', async () => {
  let calls = 0;
  const f = await fixture(async e => { calls++; e.publish('private result'); return 'end_turn'; });
  const [ref, replay] = await Promise.all([f.call(dispatch), f.call(dispatch)]) as Ref[];
  assert.deepEqual(ref, replay);
  assert.equal(calls, 1);
  await assert.rejects(f.call({ ...dispatch, message: 'changed' }), /key-conflict/);
  await assert.rejects(f.call({ method: 'result', taskId: ref.taskId }, 'b'), /scope/);
  assert.doesNotMatch(JSON.stringify(await f.store.load()), /private/);
  const restarted = await f.open();
  assert.deepEqual(await restarted.call(dispatch), ref);
  assert.equal(calls, 1);
  assert.deepEqual(await restarted.call({ method: 'result', taskId: ref.taskId }),
    { ...ref, phase: 'end_turn', accepted: false, resultAvailable: false });
});

test('restart freezes running intent and revocation interrupts only the live attempt', async () => {
  let stopped = false;
  const f = await fixture(e => new Promise(resolve => {
    e.signal.addEventListener('abort', () => { stopped = true; resolve('cancelled'); });
  }));
  const ref = await f.call(dispatch) as Ref;
  const restarted = await f.open();
  assert.deepEqual(await restarted.call(dispatch), ref);
  assert.deepEqual(await restarted.call({ method: 'status', taskId: ref.taskId }),
    { ...ref, phase: 'unconfirmed', release: 'unknown', accepted: false, resultAvailable: false });
  const recovered = (await f.store.load() as any).attempts[0];
  assert.equal(recovered.phase, 'unconfirmed');
  assert.equal(recovered.release, 'unknown');
  await assert.rejects(restarted.call({ method: 'send', taskId: ref.taskId, previousAttempt: ref.attemptId,
    key: 'again', message: 'retry' }), /stale/);
  const pending = f.call({ method: 'wait', ...ref, cursor: 0 });
  f.revoke();
  await assert.rejects(pending, /revoked/);
  assert.equal(stopped, true);
});

test('recovery validates every row first, fails closed on a write error and never rewrites settled recovery', async () => {
  const pending = { caller: 'a', revision: 'r', taskId: 't', attemptId: 'a', keyHash: 'k', inputHash: 'i',
    worker: 'default', workspace: { mode: 'scratch' }, phase: 'running', accepted: false, createdAt: 1 };
  let attempts = [pending, pending];
  let writes = 0, failing = true;
  const open = () => WorkerTasks.open({ load: async () => ({ version: 1, attempts }),
    save: async state => {
      writes++;
      if (failing) throw new Error('disk full');
      attempts = structuredClone((state as any).attempts);
    } }, () => undefined, async () => assert.fail('must not execute'));
  await assert.rejects(open(), /worker:unavailable/);
  assert.equal(writes, 0);
  attempts = [pending];
  await assert.rejects(open(), /worker:unconfirmed/);
  assert.equal(attempts[0].phase, 'running');
  failing = false;
  await open();
  assert.equal(attempts[0].phase, 'unconfirmed');
  await open();
  assert.equal(writes, 2);
});

test('late acceptance or cancellation cannot act on a newer attempt; accepted results are sealed', async () => {
  const f = await fixture(async () => 'end_turn');
  const first = await f.call(dispatch) as Ref;
  const send = { method: 'send', key: 'first', taskId: first.taskId, previousAttempt: first.attemptId,
    message: 'rework' } as const;
  const next = await f.call(send) as Ref;
  assert.notEqual(first.attemptId, next.attemptId);
  await assert.rejects(f.call({ method: 'accept', ...first }), /stale/);
  await assert.rejects(f.call({ method: 'cancel', ...first }), /stale/);
  assert.deepEqual(await f.call({ method: 'accept', ...next }),
    { ...next, phase: 'end_turn', resultAvailable: true, accepted: true });
  await assert.rejects(f.call({ ...send, previousAttempt: next.attemptId, key: 'third' }), /stale/);
});

test('failure to persist before execution blocks admission and subsequent attempts', async () => {
  let calls = 0;
  const f = await fixture(async () => { calls++; return 'end_turn'; });
  f.store.save = async () => { throw new Error('disk'); };
  await assert.rejects(f.call(dispatch), /unconfirmed/);
  await assert.rejects(f.call(dispatch), /revoked/);
  assert.equal(calls, 0);
});
