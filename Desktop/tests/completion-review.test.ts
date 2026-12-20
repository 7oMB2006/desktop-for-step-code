import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewPayload, reserveReview } from '../electron/completion-review';
import { SessionRuntimes, type SessionRuntime, type WorkerTransport } from '../electron/session-runtimes';
import { PendingMessages, promptNeedsQueue } from '../electron/pending-messages';
import { projectLaunch } from '../electron/launch-state';
import { emptyLaunch, draftLaunchChanges } from '../src/launch-state';
import { completionReview, reviewActive, reviewErrorText, reviewLabel, reviewReason } from '../src/completion-review';
import { conversationEntries, responsePresentation } from '../src/conversation-presentation';

const review = { version: 1 as const, id: 'review-1', sessionId: 'session-1', status: 'pending' as const, sent: false };
const worker = () => ({ status: 'connected', busy: false, submissions: 0, operations: 0, mutating: false,
  failed: false, interrupted: false, messages: [], pendingUI: new Map(),
  state: { sessionId: 'session-1', isStreaming: false, desktopCompletionReview: 1 },
  launch: { ...emptyLaunch(), reviewArmed: true } }) as unknown as SessionRuntime;

test('review labels and guarded errors follow the selected language without claiming verification passed', () => {
  assert.equal(reviewLabel('ended', true), '自查流程结束');
  assert.equal(reviewLabel('ended', false), 'Self-review ended');
  assert.equal(reviewReason('persistence', true), '自查状态保存失败');
  const message = 'Error: Completion review is only available for ordinary main tasks';
  assert.equal(reviewErrorText(message, false), message);
  assert.equal(reviewErrorText(message, true), 'Error: 完成后自查仅适用于普通主会话任务');
  assert.equal(reviewErrorText('Unrelated error', true), 'Unrelated error');
});

test('review is a one-shot snapshot, never an unchecked renderer RPC option', () => {
  const host = worker();
  const payload = reviewPayload(host, { message: 'task' });
  assert.equal(payload.completionReview, true);
  assert.equal(host.launch?.reviewArmed, true, 'Preparing or failing submission does not consume consent');
  assert.equal(reserveReview(host, {}), undefined);
  assert.equal(host.launch?.reviewArmed, true);
  const restore = reserveReview(host, payload);
  assert.equal(host.launch?.reviewArmed, false);
  restore!();
  assert.equal(host.launch?.reviewArmed, true, 'A rejected submission restores its choice');
  reserveReview(host, payload);
  assert.equal(host.launch?.reviewArmed, false);
  assert.equal(payload.completionReview, true, 'A queued task keeps its captured choice');
  for (const launch of [{ plan: true }, { goalArmed: true }, { ultracode: true }, { ultracodeArmed: true }]) {
    host.launch = { ...emptyLaunch(), reviewArmed: true, ...launch };
    assert.throws(() => reviewPayload(host, { message: 'task' }), /ordinary/);
  }
  host.launch = { ...emptyLaunch(), reviewArmed: true };
  for (const message of ['/usage', ' /compact', 'ultracode: task'])
    assert.throws(() => reviewPayload(host, { message }), /ordinary/);
  delete host.state!.desktopCompletionReview;
  assert.throws(() => reviewPayload(host, { message: 'task' }), /does not support/);
  assert.deepEqual(draftLaunchChanges({ ...emptyLaunch(), reviewArmed: true }, { ...emptyLaunch(), plan: true }),
    [{ mode: 'review', enabled: false }, { mode: 'plan', enabled: true }]);
});

for (const queued of [false, true]) {
  for (const accepted of [true, false]) {
    test(`an in-flight ${queued ? 'enqueue' : 'direct submission'} reserves review from a concurrent follow-up (${accepted ? 'accepted' : 'rejected'})`, async () => {
      const host = worker(), calls: Record<string, unknown>[] = [];
      const queue = new PendingMessages(() => {}, () => {});
      host.rpc = { start() {}, respond() {}, async stop() {}, async request(_type, payload) {
        calls.push(payload!); return {};
      } };
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      host.submissions++;
      const first = reviewPayload(host, { message: 'first task' });
      let restore = reserveReview(host, first);
      const submission = (async () => {
        try {
          await gate;
          if (!accepted) throw new Error('submission rejected');
          if (queued) queue.enqueue(host, 'first task', first);
          else await host.rpc.request('prompt', first);
          restore = undefined;
        } finally {
          restore?.(); host.submissions--;
        }
      })();
      assert.equal(promptNeedsQueue(host), true);
      const followup = reviewPayload(host, { message: 'follow-up' });
      assert.equal(followup.completionReview, undefined, 'No second opt-in was given');
      queue.enqueue(host, 'follow-up', followup);
      release();
      if (accepted) await submission;
      else await assert.rejects(submission, /rejected/);
      assert.equal(host.launch?.reviewArmed, !accepted, 'Only rejection returns the reserved choice');
      await queue.drain(host);
      const delivered = calls.find(call => call.message === 'follow-up');
      assert.ok(delivered, 'The captured follow-up actually dispatches');
      assert.equal(delivered.completionReview, undefined);
      assert.equal(host.launch?.reviewArmed, !accepted, 'Dispatching the captured follow-up does not consume a restored choice');
    });
  }
}

test('a rejected reservation never rearms review on a replaced runtime or incompatible task mode', () => {
  for (const changed of ['runtime', 'session', 'plan', 'goal', 'ultracode'] as const) {
    const host = worker();
    const restore = reserveReview(host, reviewPayload(host, { message: 'task' }))!;
    if (changed === 'runtime') host.rpc = {} as WorkerTransport;
    else if (changed === 'session') host.state!.sessionId = 'different-session';
    else if (changed === 'plan') host.launch!.plan = true;
    else if (changed === 'goal') host.launch!.goalArmed = true;
    else host.launch!.ultracodeArmed = true;
    restore();
    assert.equal(host.launch?.reviewArmed, false, changed);
  }
});

test('history restores the outcome, but never resumes an unfinished review or accepts foreign records', () => {
  const entry = (data: unknown) => ({ id: 'record', parentId: null, type: 'custom', customType: 'desktop-completion-review', data });
  const interrupted = projectLaunch([entry(review)], 'record', 'session-1');
  assert.equal(interrupted.review?.status, 'cancelled');
  assert.equal(interrupted.review?.reason, 'rebound');
  assert.equal(interrupted.reviewArmed, undefined);
  const live = { ...review, status: 'reviewing' as const };
  assert.deepEqual(projectLaunch([entry(review)], 'record', 'session-1', { ...emptyLaunch(), review: live }).review, live);
  assert.equal(projectLaunch([entry({ ...review, sessionId: 'foreign' })], 'record', 'session-1').review, undefined);
  assert.equal(completionReview({ ...review, sent: 'yes' }), undefined);
  assert.equal(reviewActive({ ...review, status: 'ended' }), false);
});

test('structured review notes stay in the assistant response, not fake user bubbles or copied internal prompts', () => {
  const messages = [
    { role: 'user', content: 'task' }, { role: 'assistant', content: 'Initial answer' },
    { role: 'custom', customType: 'desktop-completion-review-input', display: true, content: 'PRIVATE NATIVE FEEDBACK',
      details: { version: 1, source: 'completion-review', reviewId: review.id } },
    { role: 'assistant', content: 'Checked and fixed' },
    { role: 'custom', customType: 'desktop-completion-review-result', display: true, content: 'Completion ended',
      details: { ...review, status: 'ended', sent: true } },
  ];
  const entries = conversationEntries(messages);
  assert.equal(entries.length, 2);
  assert.equal(entries[1].type, 'response');
  if (entries[1].type !== 'response') throw new Error('Missing response');
  const rendered = responsePresentation(entries[1].items);
  assert.deepEqual(rendered.content.map(item => item.type), ['text', 'completion-review', 'text', 'completion-review']);
  assert.equal(rendered.text, 'Initial answer\n\nChecked and fixed');
  const ordinary = responsePresentation([{ index: 0, message: { role: 'assistant', content: 'Final self-review: ordinary prose' } }]);
  assert.equal(ordinary.content[0].type, 'text', 'Natural language never identifies automation');
});

test('intermediate agent_end and settled never release ownership or announce completion', async () => {
  const events: any[] = [];
  let receive!: (event: any) => void;
  const transport: WorkerTransport = { start() {}, respond() {}, async stop() {},
    async request(type) {
      if (type === 'get_state') return { sessionId: 'session-1', isStreaming: false, desktopCompletionReview: 1 };
      if (type === 'get_messages') return { messages: [] };
      if (type === 'get_entries') return { entries: [], leafId: null };
      if (type === 'get_available_models') return { models: [] };
      return {};
    } };
  const pool = new SessionRuntimes(event => events.push(event), callback => { receive = callback; return transport; });
  const host = await pool.open('node', 'entry', 'workspace', {});
  try {
    const emitReview = (status: string, completed = false) => receive({ type: 'desktop_completion_review', review: { ...review, status }, completed });
    emitReview('pending');
    receive({ type: 'agent_start' });
    receive({ type: 'message_end', message: { role: 'assistant', content: 'Initial', stopReason: 'stop' } });
    receive({ type: 'agent_end' });
    receive({ type: 'agent_settled' });
    assert.equal(pool.isBusy(host), true);
    assert.equal(host.runActive, true);
    assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, 0);
    assert.equal(events.find(event => event.type === 'agent_end').desktopReviewPending, true);
    await assert.rejects(pool.assertIdle(host), /Stop/);
    emitReview('reviewing');
    receive({ type: 'agent_start' });
    receive({ type: 'message_end', message: { role: 'assistant', content: 'Reviewed', stopReason: 'stop' } });
    receive({ type: 'agent_end' });
    assert.equal(pool.isBusy(host), true);
    emitReview('ended', true);
    emitReview('ended', true);
    assert.equal(pool.isBusy(host), false);
    assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, 1);
    receive({ type: 'desktop_completion_review', review: { ...review, sessionId: 'foreign', status: 'pending' } });
    assert.equal(pool.isBusy(host), false, 'Foreign review cannot seize ownership');
  } finally { await pool.stopAll(); }
});

test('queued review choices survive edits and preflight rejection, and cannot become a mid-task steer', async () => {
  const host = worker();
  const calls: Record<string, unknown>[] = [], admitted: Record<string, unknown>[] = [], failures: unknown[] = [];
  let rejectPreflight = true;
  host.rpc = { start() {}, respond() {}, async stop() {}, async request(_type, payload) {
    calls.push(payload!); return {};
  } };
  const queue = new PendingMessages(() => {}, (_host, error) => failures.push(error), undefined, undefined, undefined,
    async (target, payload, valid, dispatched) => {
      assert.equal(valid(), true);
      admitted.push(payload);
      if (rejectPreflight) throw new Error('preflight failed');
      dispatched();
      return target.rpc.request('prompt', payload);
    });
  const id = queue.enqueue(host, 'task', reviewPayload(host, { message: 'task' }));
  reserveReview(host, reviewPayload(host, { message: 'task' }));
  queue.edit(host, id, 0, 'edited task');
  host.busy = true;
  await assert.rejects(queue.steer(host, id, 1), /in order/);
  assert.equal(calls.length, 0);
  assert.equal(admitted.length, 0);
  host.busy = false;
  await queue.drain(host);
  const edited = { message: 'edited task', completionReview: true };
  assert.deepEqual(admitted, [edited]);
  assert.deepEqual(calls, [], 'Rejected preflight never issues a prompt RPC');
  assert.deepEqual(failures, [new Error('preflight failed')]);
  assert.equal(queue.list(host)[0].sending, false);
  assert.equal(queue.list(host)[0].retry, undefined);
  assert.deepEqual(queue.firstSendable(host), { id, version: 1 });
  rejectPreflight = false; queue.resumed(host);
  await queue.drain(host);
  assert.deepEqual(admitted, [edited, edited]);
  assert.deepEqual(calls, [edited]);
  assert.equal(queue.delivered(host, 'edited task'), true);
  assert.equal(queue.list(host).length, 0);
});

test('a queued review with a lost prompt receipt cannot replay without an explicit, versioned resend', async () => {
  const host = worker();
  const calls: Record<string, unknown>[] = [], failures: unknown[] = [];
  host.rpc = { start() {}, respond() {}, async stop() {}, async request(_type, payload) {
    calls.push(payload!);
    if (calls.length === 1) throw new Error('prompt receipt lost');
    return {};
  } };
  const queue = new PendingMessages(() => {}, (_host, error) => failures.push(error));
  const payload = reviewPayload(host, { message: 'task' });
  const id = queue.enqueue(host, 'task', payload);
  reserveReview(host, payload);
  await queue.drain(host);
  assert.deepEqual(calls, [{ message: 'task', completionReview: true }]);
  assert.deepEqual(failures, [new Error('prompt receipt lost')]);
  assert.equal(queue.list(host)[0].retry, 'unknown');
  assert.equal(queue.list(host)[0].version, 1);
  assert.equal(queue.firstSendable(host), undefined);
  queue.resumed(host);
  await queue.drain(host);
  await assert.rejects(queue.steer(host, id, 0), /has changed/);
  assert.equal(calls.length, 1);
  await queue.steer(host, id, 1);
  assert.deepEqual(calls[1], { message: 'task', completionReview: true, streamingBehavior: 'steer' });
  assert.equal(queue.delivered(host, 'task'), true);
  assert.equal(host.launch?.reviewArmed, false);
  assert.equal(queue.list(host).length, 0);
});
