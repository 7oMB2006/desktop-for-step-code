import test from 'node:test';
import assert from 'node:assert/strict';
import { PendingMessages, promptNeedsQueue } from '../electron/pending-messages';
import type { SessionRuntime } from '../electron/session-runtimes';
import { MessageRevision } from '../src/message-revision';
import { applyMessageEvent } from '../src/message-events';
import { SessionRuntimes, type WorkerTransport } from '../electron/session-runtimes';
import type { RuntimeEvent } from '../src/contracts';

const tick = () => new Promise(resolve => setTimeout(resolve, 10));
test('queue receipt observers use exact IDs for delivery, removal and clear, never message text alone', async () => {
  const { worker } = fixture();
  const events: [string, string][] = [];
  const queue = new PendingMessages(() => {}, (_worker, error) => assert.fail(String(error)), text => text,
    async () => {}, (target, id, event) => { assert.equal(target, worker); events.push([id, event]); });
  worker.busy = false; worker.rpc.request = async () => ({});
  const first = queue.enqueue(worker, 'same', { message: 'same' });
  const second = queue.enqueue(worker, 'same', { message: 'same' });
  await queue.drain(worker);
  assert.deepEqual(events, [[first, 'dispatching']]);
  assert.equal(queue.delivered(worker, 'same'), true);
  assert.deepEqual(events, [[first, 'dispatching'], [first, 'delivered']]);
  assert.equal(queue.delivered(worker, 'same'), false, 'An unsent identical input is not consumed');
  queue.remove(worker, second, 0);
  const third = queue.enqueue(worker, 'queued', { message: 'queued' });
  queue.clear(worker); queue.clear(worker);
  assert.deepEqual(events, [[first, 'dispatching'], [first, 'delivered'], [second, 'removed'], [third, 'removed']]);
});

test('recovery gaps do not drain queued work and final failure pauses it', async () => {
  const { worker, queue, requests } = fixture();
  queue.enqueue(worker, 'next task', { message: 'next task' });
  worker.busy = false;
  queue.runtimeEvent(worker, { type: 'agent_end', desktopRecoveryPending: true });
  await tick();
  assert.equal(requests.length, 0);
  worker.failed = true;
  queue.runtimeEvent(worker, { type: 'agent_settled', desktopRecoverySettled: true,
    failure: { kind: 'incomplete_turn' } });
  await tick();
  assert.equal(requests.length, 0);
  assert.equal(queue.list(worker)[0].message, 'next task');
  worker.failed = false;
  await queue.drain(worker);
  assert.equal(requests.length, 0, 'Recovery failure keeps the queue paused until an explicit resume');
  queue.resumed(worker);
  queue.runtimeEvent(worker, { type: 'agent_settled', desktopRecoverySettled: true });
  await tick();
  assert.equal(requests.length, 1);
});
test('all queue entry points reject bare init without losing ordinary drafts or attachment semantics', async () => {
  const { worker, queue, requests } = fixture();
  assert.throws(() => queue.enqueue(worker, '/init', { message: '/init' }), /cannot be queued/);
  assert.throws(() => queue.enqueue(worker, 'ordinary', { message: ' /init \n' }), /cannot be queued/);
  const id = queue.enqueue(worker, 'ordinary', { message: 'ordinary' });
  assert.throws(() => queue.edit(worker, id, 0, '/init'), /cannot be queued/);
  assert.equal(queue.list(worker)[0].message, 'ordinary');
  queue.remove(worker, id, 0);
  const payload = { message: 'legacy draft' };
  queue.enqueue(worker, 'legacy draft', payload);
  payload.message = '/init';
  await assert.rejects(queue.steer(worker, queue.list(worker)[0].id, 0), /cannot be queued/);
  assert.equal(requests.length, 0);
  assert.equal(worker.submissions, 0);
  const { worker: attached, queue: attachments } = fixture();
  assert.doesNotThrow(() => attachments.enqueue(attached, '/init', { message: '/init', images: [{ data: 'image' }] }));
});

test('maintenance routes new prompts to the queue and refuses steering until it ends', async () => {
  const { worker, queue, requests } = fixture();
  worker.busy = false;
  worker.state = { isStreaming: false, isCompacting: true };
  assert.equal(promptNeedsQueue(worker), true);
  const id = queue.enqueue(worker, 'during maintenance', { message: 'during maintenance' });
  await assert.rejects(queue.steer(worker, id, 0), /cannot send/);
  await queue.drain(worker);
  assert.equal(requests.length, 0);
  assert.equal(queue.list(worker)[0].sending, undefined);
  worker.state.isCompacting = false;
  assert.equal(promptNeedsQueue(worker), false);
  queue.runtimeEvent(worker, { type: 'auto_clm_end' });
  await tick();
  assert.deepEqual(requests.map(request => request.args.message), ['during maintenance']);
});
for (const maintenance of ['auto_clm', 'compaction', 'auto_compaction']) {
  test(`${maintenance} completion resumes queued prompts once after agent completion was blocked`, async () => {
    let receive!: (event: RuntimeEvent) => void;
    const requests: string[] = [];
    let finish!: () => void;
    const queue = new PendingMessages(() => {}, (_worker, error) => assert.fail(String(error)));
    const pool = new SessionRuntimes(event => {
      const worker = pool.workers.get(event.runtimeId);
      if (worker) queue.runtimeEvent(worker, event);
    }, callback => {
      receive = callback;
      return {
        start() {},
        stop: async () => {},
        respond() {},
        request: async (type, args) => {
          if (type === 'get_state') return { sessionId: 'maintenance-session', isStreaming: false };
          if (type === 'get_messages') return { messages: [] };
          if (type === 'get_available_models') return { models: [] };
          if (type === 'prompt') {
            requests.push(String(args?.message));
            await new Promise<void>(resolve => { finish = resolve; });
          }
          return {};
        },
      } satisfies WorkerTransport;
    });
    const worker = await pool.open('node', 'step', 'workspace', {});
    try {
      receive({ type: 'agent_start' });
      queue.enqueue(worker, 'next turn', { message: 'next turn' });
      receive({ type: `${maintenance}_start` });
      receive({ type: 'agent_end' });
      await tick();
      await queue.drain(worker);
      assert.deepEqual(requests, [], 'Both end-of-turn drain attempts must remain blocked during maintenance');
      assert.equal(worker.state?.isCompacting, true);
      assert.equal(queue.list(worker).length, 1);
      if (maintenance === 'compaction') {
        receive({ type: 'auto_clm_start' });
        receive({ type: 'auto_clm_end', result: { attempted: true, accepted: false, fallback: true } });
        receive({ type: 'compaction_start', reason: 'threshold' });
        await tick();
        assert.deepEqual(requests, [], 'CLM fallback must stay blocked until native compaction ends');
      }
      receive({ type: `${maintenance}_end` });
      await tick();
      assert.equal(worker.state?.isCompacting, false);
      assert.deepEqual(requests, ['next turn'], 'Maintenance completion retries the queue without another user action');
      receive({ type: `${maintenance}_end` });
      await tick();
      assert.deepEqual(requests, ['next turn'], 'Duplicate completion cannot dispatch the receipt twice');
      queue.delivered(worker, 'next turn');
      finish();
      await tick();
      assert.equal(queue.list(worker).length, 0);
    } finally {
      finish?.();
      await pool.stopAll();
    }
  });
  test(`${maintenance} completion never resumes a user-paused queue`, async () => {
    const { worker, queue, requests } = fixture();
    queue.enqueue(worker, 'paused', { message: 'paused' });
    worker.busy = false;
    worker.state = { isStreaming: false, isCompacting: false };
    queue.pause(worker);
    queue.runtimeEvent(worker, { type: `${maintenance}_end` });
    await tick();
    assert.deepEqual(requests, []);
    assert.equal(queue.list(worker).length, 1);
  });
}
test('queued new tasks prepare configuration before dispatch, while active steering skips preparation', async () => {
  const { worker } = fixture();
  const calls: string[] = [];
  const queue = new PendingMessages(() => {}, () => {}, text => text, async () => { calls.push('prepare'); });
  worker.rpc.request = async () => { calls.push('prompt'); };
  const steer = queue.enqueue(worker, 'steer', { message: 'steer' });
  await queue.steer(worker, steer, 0);
  assert.deepEqual(calls, ['prompt']);
  queue.delivered(worker, 'steer');
  queue.enqueue(worker, 'next', { message: 'next' });
  worker.busy = false;
  await queue.drain(worker);
  assert.deepEqual(calls, ['prompt', 'prepare', 'prompt']);
});
function fixture({ consume = true } = {}) {
  const requests: { type: string; args: Record<string, unknown> }[] = [];
  let failure = false;
  const worker = { id: 'A', busy: true, status: 'connected', submissions: 0, operations: 0, mutating: false, failed: false, interrupted: false,
    state: { model: { id: 'image-fixture', provider: 'fixture', name: 'Image fixture', input: ['text', 'image'] } },
    rpc: { request: async (type: string, args: Record<string, unknown>) => {
      requests.push({ type, args }); if (failure) throw new Error('offline');
      if (consume) queue.delivered(worker, args.message);
    } },
  } as unknown as SessionRuntime;
  const errors: unknown[] = [];
  const queue = new PendingMessages(() => {}, (_worker, error) => errors.push(error), (message, files) => `${message}${files.length ? `\nfiles:${files.join(',')}` : ''}`);
  return { worker, queue, requests, errors, fail: () => { failure = true; } };
}
test('queued images recheck the applied model after preparation and remain recoverable instead of silently omitted', async () => {
  const { worker } = fixture();
  worker.busy = false;
  let prompts = 0;
  worker.rpc.request = async () => { prompts++; };
  const errors: unknown[] = [];
  const queue = new PendingMessages(() => {}, (_worker, error) => errors.push(error), undefined, async () => {
    worker.state!.model = { id: 'text-only', provider: 'fixture', name: 'Text only', input: ['text'] };
  });
  const id = queue.enqueue(worker, 'inspect this', { message: 'inspect this', images: [{ data: 'retained-image' }] });
  await queue.drain(worker);
  assert.equal(prompts, 0);
  assert.match(String(errors[0]), /does not support images/);
  assert.equal(queue.list(worker)[0].id, id);
  assert.equal(queue.list(worker)[0].attachmentCount, 1);
  assert.equal(queue.list(worker)[0].sending, false);
});
for (const cancellation of ['recover', 'clear', 'pause-resume'] as const) {
  test(`preparing queued input cannot dispatch after ${cancellation}`, async () => {
    const { worker } = fixture();
    worker.busy = false;
    let prepared!: () => void;
    const hold = new Promise<void>(resolve => { prepared = resolve; });
    const requests: string[] = [], events: string[] = [];
    worker.rpc.request = async type => { requests.push(type); return {}; };
    const queue = new PendingMessages(() => {}, (_worker, error) => assert.fail(String(error)), undefined,
      async () => { await hold; }, (_worker, _id, event) => { events.push(event); });
    const id = queue.enqueue(worker, 'not sent', { message: 'not sent' });
    const draining = queue.drain(worker);
    await tick();
    worker.stopping = true; worker.interrupted = true; queue.pause(worker);
    await worker.rpc.request('abort'); await worker.rpc.request('clear_queue');
    if (cancellation === 'recover') queue.recover(worker);
    if (cancellation === 'clear') queue.clear(worker);
    if (cancellation === 'pause-resume') queue.resumed(worker);
    worker.stopping = false;
    prepared(); await draining; await tick();
    assert.deepEqual(requests, ['abort', 'clear_queue']);
    assert.equal(events.includes('dispatching'), false);
    assert.equal(events.includes('unknown'), false);
    if (cancellation !== 'clear') {
      assert.equal(queue.list(worker)[0].sending, false);
      assert.equal(queue.withdraw(worker, id), true, 'No prompt RPC was issued');
    }
    assert.equal(worker.submissions, 0); assert.equal(worker.operations, 0);
  });
}
test('queued drafts are worker scoped, bounded and expose neither image bytes nor file paths', () => {
  const { worker, queue } = fixture();
  const id = queue.enqueue(worker, 'draft', { message: 'draft', images: [{ data: 'private-image' }] }, ['private-path']);
  assert.deepEqual(queue.list(worker), [{ id, message: 'draft', attachmentCount: 2, version: 0, sending: undefined }]);
  assert.equal(queue.list({ ...worker }).length, 0);
  for (let i = 1; i < 20; i++) queue.enqueue(worker, String(i), { message: String(i) });
  assert.throws(() => queue.enqueue(worker, '21', {}), /limit/);
  assert.equal(worker.queued, true);
});
for (const change of ['pause-resume', 'clear', 'recover'] as const) {
  test(`startup admission cannot send cancelled queued input after ${change}`, async () => {
    const { worker, requests } = fixture();
    worker.busy = false;
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const events: string[] = [], errors: unknown[] = [];
    const queue = new PendingMessages(() => {}, (_worker, error) => errors.push(error), undefined, undefined,
      (_worker, _id, event) => events.push(event), async (target, payload, valid, dispatched) => {
        await waiting;
        if (!valid()) throw new Error('cancelled before prompt');
        dispatched();
        return target.rpc.request('prompt', payload);
      });
    const id = queue.enqueue(worker, 'not sent', { message: 'not sent' });
    const draining = queue.drain(worker);
    await tick();
    if (change === 'clear') queue.clear(worker);
    else if (change === 'recover') { worker.interrupted = true; queue.recover(worker); }
    else { queue.pause(worker); queue.resumed(worker); }
    release();
    await draining;
    assert.deepEqual(requests, []);
    assert.equal(events.includes('dispatching'), false);
    assert.equal(events.includes('unknown'), false);
    assert.equal(errors.length, change === 'pause-resume' ? 1 : 0);
    if (change !== 'clear') assert.equal(queue.withdraw(worker, id), true);
    assert.equal(worker.submissions, 0);
    assert.equal(worker.operations, 0);
  });
}
test('editing retains attachment payload and queue position; stale edits and withdrawn IDs fail closed', async () => {
  const { worker, queue, requests } = fixture();
  const first = queue.enqueue(worker, 'first', { message: 'first', images: [{ data: 'image' }] }, ['a']);
  const second = queue.enqueue(worker, 'second', { message: 'second' });
  queue.edit(worker, first, 0, 'updated');
  assert.deepEqual(queue.list(worker).map(item => item.id), [first, second]);
  assert.throws(() => queue.edit(worker, first, 0, 'old'), /changed/);
  queue.remove(worker, second, 0);
  await assert.rejects(queue.steer(worker, second, 0), /changed/);
  await queue.steer(worker, first, 1);
  assert.equal(requests[0].args.message, 'updated\nfiles:a');
  assert.deepEqual(requests[0].args.images, [{ data: 'image' }]);
  assert.equal(requests[0].args.streamingBehavior, 'steer');
  assert.equal(queue.list(worker).length, 0);
});
test('queued one-shot Ultracode stays with the edited message and never leaks to later FIFO messages', async () => {
  const { worker, queue, requests } = fixture();
  const first = queue.enqueue(worker, 'first', { message: 'ultracode:\n\nfirst', images: [{ data: 'image' }] }, ['a']);
  queue.enqueue(worker, 'second', { message: 'second' });
  queue.edit(worker, first, 0, 'updated');
  assert.equal(queue.list(worker)[0].message, 'updated');
  await queue.steer(worker, first, 1);
  assert.equal(requests[0].args.message, 'ultracode:\n\nupdated\nfiles:a');
  assert.deepEqual(requests[0].args.images, [{ data: 'image' }]);
  worker.busy = false;
  await queue.drain(worker);
  assert.equal(requests[1].args.message, 'second');
});
test('completion drains FIFO, failures and interruption retain undelivered drafts', async () => {
  const { worker, queue, requests, fail, errors } = fixture();
  queue.enqueue(worker, 'first', { message: 'first' }); queue.enqueue(worker, 'second', { message: 'second' });
  queue.completed(worker);
  await tick();
  assert.equal(requests.length, 0, 'still-running worker must not drain');
  worker.busy = false; worker.interrupted = true;
  queue.completed(worker); await tick();
  assert.equal(requests.length, 0);
  worker.interrupted = false; fail();
  queue.resumed(worker);
  queue.completed(worker); await tick();
  assert.equal(requests.length, 1);
  assert.equal(errors.length, 1);
  assert.equal(queue.list(worker).length, 2);
  assert.equal(queue.list(worker)[0].sending, false);
  await queue.drain(worker);
  assert.equal(requests.length, 1, 'failed delivery must not retry automatically');
});
test('successful completion sends each draft once and resets worker reservations', async () => {
  const { worker, queue, requests } = fixture();
  queue.enqueue(worker, 'one', { message: 'one' }); queue.enqueue(worker, 'two', { message: 'two' });
  worker.busy = false;
  queue.completed(worker); await tick(); await tick();
  assert.deepEqual(requests.map(item => item.args.message), ['one', 'two']);
  assert.equal(queue.list(worker).length, 0);
  assert.equal(worker.submissions, 0); assert.equal(worker.operations, 0); assert.equal(worker.queued, false);
});
test('consumption releases the row immediately and prevents editing or double steering during delivery', async () => {
  const { worker, queue } = fixture();
  let finish!: () => void;
  worker.rpc.request = () => new Promise<void>(resolve => { finish = resolve; });
  const id = queue.enqueue(worker, 'same', { message: 'same' });
  const sending = queue.steer(worker, id, 0);
  assert.throws(() => queue.remove(worker, id, 0), /already sent/);
  await assert.rejects(queue.steer(worker, id, 0), /already sent/);
  queue.delivered(worker, [{ type: 'text', text: 'same' }]);
  assert.equal(queue.list(worker).length, 0);
  finish(); await sending;
});
test('RPC acknowledgement retains the sent receipt until an authoritative matching user event', async () => {
  const { worker, queue, requests } = fixture({ consume: false });
  const id = queue.enqueue(worker, 'waiting', { message: 'waiting' });
  queue.enqueue(worker, 'next', { message: 'next' });
  await queue.steer(worker, id, 0);
  assert.equal(queue.list(worker)[0].sending, true);
  assert.equal(queue.list(worker)[0].id, id);
  assert.throws(() => queue.edit(worker, id, 0, 'changed'), /already sent/);
  worker.busy = false;
  await queue.drain(worker);
  assert.equal(requests.length, 1, 'no background dispatch while an accepted message waits for consumption');
  queue.delivered(worker, 'unrelated');
  assert.equal(queue.list(worker).length, 2);
  queue.delivered(worker, [{ type: 'text', text: 'waiting' }]);
  assert.deepEqual(queue.list(worker).map(item => item.message), ['next']);
  assert.equal(worker.queued, true);
});
test('private queue rejection is scoped to the dispatch transport, session and exact attempt', async () => {
  const sent: Record<string, unknown>[] = [];
  const transports: { receive: (event: RuntimeEvent) => void; rpc: WorkerTransport }[] = [];
  const emitted: RuntimeEvent[] = [], pluginPackets: RuntimeEvent[] = [];
  const events: [string, string][] = [];
  const pool = new SessionRuntimes(event => { emitted.push(event); }, receive => {
    const sessionId = `queue-session-${transports.length}`;
    const rpc: WorkerTransport = {
      start() {}, stop: async () => {}, respond() {},
      request: async (type, args) => {
        if (type === 'get_state') return { sessionId, isStreaming: false };
        if (type === 'get_messages') return { messages: [] };
        if (type === 'get_available_models') return { models: [] };
        if (type === 'prompt') sent.push(args!);
        return {};
      },
    };
    transports.push({ receive, rpc });
    return rpc;
  }, {
    desktopHookPacket: (_worker, _rpc, event) => { pluginPackets.push(event); return false; },
    desktopHookQueueRejected: (worker, receipt) => { queue.rejected(worker, receipt); },
  });
  const queue = new PendingMessages(() => {}, (_worker, error) => assert.fail(String(error)), undefined, undefined,
    (_worker, id, event) => events.push([id, event]),
    (worker, payload, valid, dispatched, source, attempt) =>
      pool.submitPrompt(worker, payload, false, undefined, valid, dispatched, false, source, attempt));
  const packet = (worker: SessionRuntime, receipt: unknown, change: Partial<RuntimeEvent> = {}) => ({
    type: 'desktop_hook_queue_rejected', version: 1, sessionId: worker.state?.sessionId, receipt, ...change,
  });
  try {
    const worker = await pool.open('node', 'step', 'queue-workspace', {});
    const peer = await pool.open('node', 'step', 'peer-workspace', {});
    const [owner, other] = transports;
    await pool.submitPrompt(worker, { message: 'direct', desktopHookQueueReceipt: 'injected' });
    assert.equal(sent[0].desktopHookQueueReceipt, undefined);
    sent.length = 0;
    worker.busy = true;
    const first = queue.enqueue(worker, 'same', { message: 'same', desktopHookQueueReceipt: 'injected' });
    const second = queue.enqueue(worker, 'same', { message: 'same' });
    await queue.steer(worker, first, 0);
    await queue.steer(worker, second, 0);
    const [firstAttempt, secondAttempt] = sent.map(args => args.desktopHookQueueReceipt);
    assert.notEqual(firstAttempt, secondAttempt);
    assert.notEqual(firstAttempt, 'injected');

    other.receive(packet(peer, firstAttempt));
    owner.receive(packet(peer, firstAttempt));
    owner.receive(packet(worker, firstAttempt, { version: 2 }));
    owner.receive(packet(worker, 'injected'));
    worker.rpc = other.rpc;
    owner.receive(packet(worker, firstAttempt));
    worker.rpc = owner.rpc;
    assert.deepEqual(queue.list(worker).map(row => row.sending), [true, true]);

    owner.receive(packet(worker, firstAttempt));
    owner.receive(packet(worker, firstAttempt));
    assert.deepEqual(queue.list(worker).map(({ id, version, sending }) => [id, version, sending]),
      [[first, 1, false], [second, 0, true]]);
    assert.deepEqual(events, [[first, 'dispatching'], [second, 'dispatching'], [first, 'rejected']]);
    assert.equal(queue.delivered(worker, 'same'), true, 'Successful identical input must consume only the still-sending draft');
    assert.deepEqual(queue.list(worker).map(row => row.id), [first]);
    assert.ok(![...emitted, ...pluginPackets].some(event => event.type === 'desktop_hook_queue_rejected'),
      'The private receipt must never reach renderer events or the plugin bridge');
  } finally {
    await pool.stopAll();
  }
});

test('rejection before acknowledgement keeps FIFO and preserves a fresh explicit retry across a late RPC error', async () => {
  const { worker } = fixture();
  worker.state = { ...worker.state, isStreaming: true, sessionId: 'queue-session' };
  const errors: unknown[] = [], events: [string, string][] = [];
  const attempts: { payload: Record<string, unknown>; id: string; ack: () => void; fail: (error: Error) => void }[] = [];
  const queue = new PendingMessages(() => {}, (_worker, error) => errors.push(error),
    (message, files) => `${message}\nfiles:${files.join(',')}`, undefined,
    (_worker, id, event) => events.push([id, event]), (_worker, payload, valid, dispatched, _source, id) => {
      assert.equal(valid(), true);
      dispatched();
      return new Promise<void>((ack, fail) => { attempts.push({ payload, id, ack, fail }); });
    });
  const first = queue.enqueue(worker, 'held', { message: 'held', images: [{ data: 'retained-image' }] }, ['retained-path']);
  const second = queue.enqueue(worker, 'next', { message: 'next' });
  const third = queue.enqueue(worker, 'last', { message: 'last' });
  const initial = queue.steer(worker, first, 0);
  assert.equal(queue.rejected(worker, attempts[0].id), true);
  assert.equal(queue.rejected(worker, attempts[0].id), false);
  assert.deepEqual(queue.list(worker).map(({ id, version, attachmentCount }) => [id, version, attachmentCount]),
    [[first, 1, 2], [second, 0, 0], [third, 0, 0]]);
  assert.throws(() => queue.edit(worker, first, 0, 'stale'), /changed/);
  queue.edit(worker, first, 1, 'explicit retry');
  const retry = queue.steer(worker, first, 2);
  assert.notEqual(attempts[0].id, attempts[1].id);
  assert.equal(queue.rejected(worker, attempts[0].id), false);
  assert.equal(attempts[1].payload.message, 'explicit retry\nfiles:retained-path');
  assert.deepEqual(attempts[1].payload.images, [{ data: 'retained-image' }]);
  attempts[0].fail(new Error('late initial RPC error'));
  await initial;
  assert.equal(queue.list(worker)[0].sending, true, 'Older settlement cannot overwrite the retry');
  attempts[1].ack();
  await retry;
  assert.equal(queue.rejected(worker, attempts[1].id), true);
  worker.busy = false;
  await tick();
  assert.deepEqual(attempts.map(item => item.payload.message), ['held', 'explicit retry\nfiles:retained-path', 'next']);
  queue.delivered(worker, 'next');
  attempts[2].ack();
  await tick();
  assert.deepEqual(attempts.map(item => item.payload.message), ['held', 'explicit retry\nfiles:retained-path', 'next', 'last']);
  queue.delivered(worker, 'last');
  attempts[3].ack();
  await tick();
  queue.resumed(worker);
  await queue.drain(worker);
  assert.equal(attempts.length, 4, 'Running or explicitly resuming the queue never retries a rejected draft');
  assert.deepEqual(queue.list(worker).map(({ id, version, sending, attachmentCount }) => [id, version, sending, attachmentCount]),
    [[first, 3, false, 2]]);
  assert.deepEqual(events.filter(([, event]) => event !== 'dispatching'),
    [[first, 'rejected'], [first, 'rejected'], [second, 'delivered'], [third, 'delivered']]);
  assert.deepEqual(errors, []);
  assert.equal(worker.operations, 0);
  assert.equal(worker.submissions, 0);
});

test('a rejected idle drain stays editable and is not retried when ordinary activity resumes the queue', async () => {
  const { worker } = fixture();
  worker.busy = false;
  worker.state = { ...worker.state, isStreaming: false, sessionId: 'queue-session' };
  const sent: string[] = [];
  const queue = new PendingMessages(() => {}, (_worker, error) => assert.fail(String(error)),
    undefined, undefined, undefined, async (_worker, payload, valid, dispatched, _source, attempt) => {
      assert.ok(valid());
      dispatched();
      sent.push(String(payload.message));
      if (payload.message === 'blocked at initial admission') {
        assert.equal(queue.rejected(worker, attempt), true);
        throw new Error('Desktop Hook blocked this prompt');
      }
    });
  const rejected = queue.enqueue(worker, 'blocked at initial admission', { message: 'blocked at initial admission' });
  await queue.drain(worker);
  const later = queue.enqueue(worker, 'another draft', { message: 'another draft' });
  queue.resumed(worker);
  await queue.drain(worker);
  assert.deepEqual(sent, ['blocked at initial admission', 'another draft']);
  assert.deepEqual(queue.list(worker).map(({ id, version, sending }) => [id, version, sending]),
    [[rejected, 1, false], [later, 0, true]]);
  queue.edit(worker, rejected, 1, 'still editable');
  assert.equal(queue.list(worker)[0].message, 'still editable');
});

test('only steering an active response marks the consumed user message, scoped to its worker and timestamp', async () => {
  const { worker, queue } = fixture({ consume: false });
  const id = queue.enqueue(worker, 'same', { message: 'same' });
  await queue.steer(worker, id, 0);
  assert.equal(queue.list(worker)[0].steered, true);
  queue.delivered(worker, 'same', 123);
  const message = { role: 'user', content: 'same', timestamp: 123 };
  assert.equal(queue.decorate(worker, message).desktopSteered, true);
  assert.equal(queue.decorate({ ...worker }, message).desktopSteered, undefined);
  assert.equal(queue.decorate(worker, { ...message, timestamp: 124 }).desktopSteered, undefined);
  assert.equal(queue.decorate(worker, { ...message, role: 'assistant' }).desktopSteered, undefined);
  worker.busy = false;
  const next = queue.enqueue(worker, 'same', { message: 'same' });
  await queue.steer(worker, next, 0);
  queue.delivered(worker, 'same', 125);
  assert.equal(queue.decorate(worker, { ...message, timestamp: 125 }).desktopSteered, undefined);
});
test('consumption can publish its authoritative user event before a newer queue revision', async () => {
  const { worker } = fixture({ consume: false });
  const revision = new MessageRevision();
  revision.acceptSnapshot({ runtimeId: worker.id, runtimeRevision: 4 });
  let notifications = 0;
  const message = { role: 'user', content: 'steered', timestamp: 55 };
  const ordered = new PendingMessages(() => { notifications++; }, () => {});
  const orderedId = ordered.enqueue(worker, 'steered', { message: 'steered' });
  await ordered.steer(worker, orderedId, 0);
  notifications = 0;
  assert.equal(ordered.delivered(worker, message.content, message.timestamp, false), true);
  assert.equal(notifications, 0);
  const event = { type: 'message_start', runtimeId: worker.id, runtimeRevision: 5, message: ordered.decorate(worker, message) };
  assert.equal(revision.acceptEvent(event), true);
  assert.equal(applyMessageEvent([], event)[0].desktopSteered, true);
  ordered.publish(worker);
  assert.equal(notifications, 1);
  assert.equal(revision.acceptEvent({ type: 'desktop_queue', runtimeId: worker.id, runtimeRevision: 6 }), true);
});
test('confirmed cancellation restores in-flight drafts without retry, version reuse or attachment loss', async () => {
  const { worker, queue, requests } = fixture({ consume: false });
  const first = queue.enqueue(worker, 'same', { message: 'same', images: [{ data: 'image' }] }, ['file']);
  await queue.steer(worker, first, 0);
  queue.enqueue(worker, 'later', { message: 'later' });
  assert.throws(() => queue.recover(worker), /stop/);
  worker.busy = false; worker.interrupted = true;
  queue.recover(worker);
  assert.equal(queue.list(worker)[0].sending, false);
  assert.equal(queue.list(worker)[0].version, 1);
  assert.equal(queue.list(worker)[0].attachmentCount, 2);
  await queue.drain(worker);
  assert.equal(requests.length, 1, 'recovery must not retry automatically');
  assert.throws(() => queue.remove(worker, first, 0), /changed/);
  queue.edit(worker, first, 1, 'edited');
  queue.remove(worker, first, 2);
  assert.deepEqual(queue.list(worker).map(item => item.message), ['later']);
});
test('a dead child releases waiting receipts for local withdrawal', async () => {
  const { worker, queue } = fixture({ consume: false });
  const first = queue.enqueue(worker, 'lost', { message: 'lost' });
  await queue.steer(worker, first, 0);
  worker.status = 'disconnected'; worker.busy = false;
  queue.recover(worker);
  queue.remove(worker, first, 1);
  assert.equal(worker.queued, false);
});

test('a lost prompt receipt or disconnected host never automatically replays the issued draft', async () => {
  for (const loss of ['reply', 'host'] as const) {
    const { worker, requests } = fixture({ consume: false });
    const events: [string, string][] = [];
    const queue = new PendingMessages(() => {}, (_worker, error) => assert.fail(String(error)), undefined,
      undefined, (_worker, id, event) => events.push([id, event]));
    worker.state = { ...worker.state!, sessionId: 'original' };
    const old = worker.rpc;
    const request = old.request;
    old.request = async (...args) => {
      await request(...args);
      if (loss === 'reply') throw new Error('Reply was lost');
      return {};
    };
    const draft = queue.enqueue(worker, 'issued', { message: 'issued' });
    if (loss === 'reply') await assert.rejects(queue.steer(worker, draft, 0), /Reply was lost/);
    else {
      await queue.steer(worker, draft, 0);
      worker.status = 'disconnected';
      queue.recover(worker);
    }
    const fresh = queue.enqueue(worker, 'never issued', { message: 'never issued' });
    worker.rpc = { ...old, request };
    worker.status = 'connected'; worker.busy = false;
    queue.resumed(worker);
    await queue.drain(worker);
    assert.deepEqual(requests.map(input => input.args.message), ['issued', 'never issued']);
    assert.deepEqual(events, [[draft, 'dispatching'], [draft, 'unknown'], [fresh, 'dispatching']]);
    assert.equal(queue.delivered(worker, 'issued'), false);
    assert.equal(queue.delivered(worker, 'never issued'), true);
    assert.deepEqual(queue.list(worker).map(row => [row.id, row.sending, row.retry]), [[draft, false, 'unknown']]);
    assert.equal(queue.firstSendable(worker), undefined);
  }
});

test('prepared queue input cannot cross a transport replacement, and another worker can still drain', async () => {
  const first = fixture({ consume: false }), peer = fixture({ consume: false });
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const queue = new PendingMessages(() => {}, (_worker, error) => assert.fail(String(error)), undefined,
    async worker => { if (worker === first.worker) await hold; });
  first.worker.state = { ...first.worker.state!, sessionId: 'original' };
  first.worker.busy = false; peer.worker.busy = false;
  const id = queue.enqueue(first.worker, 'held', { message: 'held' });
  const draining = queue.drain(first.worker);
  const old = first.worker.rpc;
  first.worker.rpc = { ...old, request: async () => assert.fail('Stale input crossed to the replacement') };
  queue.enqueue(peer.worker, 'peer', { message: 'peer' });
  await queue.drain(peer.worker);
  release();
  await draining;
  await tick();
  assert.deepEqual(first.requests, []);
  assert.deepEqual(peer.requests.map(input => input.args.message), ['peer']);
  assert.equal(queue.list(first.worker)[0].id, id);
});

test('an identical text event from a replacement transport cannot consume the old queue receipt', async () => {
  const { worker, queue } = fixture({ consume: false });
  worker.state = { ...worker.state!, sessionId: 'same-saved-session' };
  const id = queue.enqueue(worker, 'same', { message: 'same' });
  await queue.steer(worker, id, 0);
  const old = worker.rpc;
  worker.rpc = { ...old };
  assert.equal(queue.delivered(worker, 'same'), false);
  assert.equal(queue.list(worker)[0].id, id);
  worker.rpc = old;
  assert.equal(queue.delivered(worker, 'same'), true);
});

for (const stage of ['abort', 'clear_queue', 'recover-only'] as const) {
  test(`late ${stage} settlement cannot recover drafts or stop a replacement or a peer`, async () => {
    const first = fixture({ consume: false }), peer = fixture({ consume: false });
    const worker = first.worker;
    const queue = new PendingMessages(() => {}, (_worker, error) => assert.fail(String(error)));
    worker.state = { ...worker.state!, sessionId: 'original' };
    peer.worker.state = { ...peer.worker.state!, sessionId: 'peer' };
    const calls: string[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const original = worker.rpc;
    original.request = async type => {
      calls.push(type);
      if (type === stage || stage === 'recover-only' && type === 'clear_queue') await held;
      return {};
    };
    const draft = queue.enqueue(worker, 'first', { message: 'first' });
    const peerDraft = queue.enqueue(peer.worker, 'peer', { message: 'peer' });
    worker.busy = false;
    await queue.steer(worker, draft, 0);
    await queue.steer(peer.worker, peerDraft, 0);
    let stopped = false;
    const cancelling = assert.rejects(queue.recoverConnected(worker, () => true, stage !== 'recover-only',
      () => { stopped = true; }), /runtime changed/);
    await Promise.resolve();
    if (stage === 'recover-only') worker.state = { ...worker.state!, sessionId: 'replacement' };
    else worker.rpc = { ...original, request: async () => assert.fail('Cancellation touched replacement') };
    release();
    await cancelling;
    assert.deepEqual(calls, ['prompt', ...(stage === 'recover-only' ? [] : ['abort']), ...(stage === 'abort' ? [] : ['clear_queue'])]);
    assert.equal(stopped, false);
    assert.equal(queue.list(worker)[0].sending, true);
    assert.equal(queue.list(peer.worker)[0].sending, true);
    assert.deepEqual(peer.requests.map(input => input.type), ['prompt']);
  });
}

test('successful scoped stop releases only its draft and requires deliberate resend', async () => {
  const first = fixture({ consume: false }), peer = fixture({ consume: false });
  const queue = new PendingMessages(() => {}, (_worker, error) => assert.fail(String(error)));
  const [draft, peerDraft] = [first, peer].map(({ worker }) => queue.enqueue(worker, 'same', { message: 'same' }));
  await queue.steer(first.worker, draft, 0);
  await queue.steer(peer.worker, peerDraft, 0);
  first.worker.busy = false;
  let stopped = 0;
  await queue.recoverConnected(first.worker, () => true, true, () => { stopped++; });
  assert.equal(stopped, 1);
  assert.deepEqual(first.requests.map(input => input.type), ['prompt', 'abort', 'clear_queue']);
  assert.deepEqual(peer.requests.map(input => input.type), ['prompt']);
  assert.equal(queue.list(first.worker)[0].retry, 'unknown');
  assert.equal(queue.firstSendable(first.worker), undefined);
  assert.equal(queue.delivered(first.worker, 'same'), false);
  assert.equal(queue.delivered(peer.worker, 'same'), true);
  await assert.rejects(queue.steer(first.worker, draft, 0), /has changed/);
  await queue.steer(first.worker, draft, 1);
  assert.equal(first.requests.filter(input => input.type === 'prompt').length, 2);
});

test('steering is blocked while abort and queue cancellation settle', async () => {
  const { worker, queue, requests } = fixture({ consume: false });
  const first = queue.enqueue(worker, 'later', { message: 'later' });
  worker.stopping = true;
  await assert.rejects(queue.steer(worker, first, 0), /cannot send/);
  assert.equal(requests.length, 0);
});
test('remote withdrawal is limited to never-dispatched input even after failed RPC and local recovery', async () => {
  const { worker } = fixture({ consume: false });
  const events: string[] = [];
  const queue = new PendingMessages(() => {}, () => {}, value => value, async () => {},
    (_worker, _id, event) => { events.push(event); });
  const waiting = queue.enqueue(worker, 'waiting', { message: 'waiting' });
  assert.equal(queue.withdraw(worker, waiting), true);
  const attempted = queue.enqueue(worker, 'attempt', { message: 'attempt' });
  worker.rpc = { request: async () => { throw new Error('RPC delivery unknown'); }, start() {}, respond() {}, stop: async () => {} };
  await assert.rejects(queue.steer(worker, attempted, 0));
  assert.equal(queue.list(worker)[0].sending, false);
  assert.equal(queue.withdraw(worker, attempted), false);
  worker.busy = false; worker.interrupted = true; queue.recover(worker);
  assert.equal(queue.withdraw(worker, attempted), false);
  assert.ok(events.includes('dispatching')); assert.ok(events.includes('unknown'));
});
