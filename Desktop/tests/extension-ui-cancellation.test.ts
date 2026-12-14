import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionRuntimes, type WorkerTransport } from '../electron/session-runtimes';
import { MessageRevision } from '../src/message-revision';
import type { RuntimeEvent } from '../src/contracts';

class Transport implements WorkerTransport {
  answers: Record<string, unknown>[] = [];
  stopped = false;
  constructor(readonly receive: (event: RuntimeEvent) => void, readonly sessionId: string) {}
  start() {}
  async request(type: string) {
    if (type === 'get_state') return { sessionId: this.sessionId, isStreaming: false };
    if (type === 'get_entries') return { entries: [], leafId: null };
    if (type === 'get_available_models') return { models: [] };
    return {};
  }
  respond(value: Record<string, unknown>) { this.answers.push(value); }
  async stop() { this.stopped = true; }
}

function fixture(hooks: ConstructorParameters<typeof SessionRuntimes>[2] = {}, sameSession = false) {
  const transports: Transport[] = [];
  const events: RuntimeEvent[] = [];
  const pool = new SessionRuntimes(event => events.push(event), receive => {
    const transport = new Transport(receive, sameSession ? 'same-session' : `session-${transports.length}`);
    transports.push(transport);
    return transport;
  }, hooks);
  return { pool, transports, events, open: (cwd = `workspace-${transports.length}`) => pool.open('node', 'step', cwd, {}) };
}

test('a native cancellation expires only its matching request and rejects stale snapshots', async t => {
  const { pool, transports, events, open } = fixture();
  try {
    const worker = await open();
    const [transport] = transports;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    transport.receive({ type: 'extension_ui_request', method: 'select', id: 'choice', timeout: 1000 });
    const revision = new MessageRevision();
    const waiting = { runtimeId: worker.id, runtimeRevision: worker.revision };
    assert.equal(revision.acceptSnapshot(waiting), true);
    const beforeInvalid = events.length;
    const beforeRevision = worker.revision;
    for (const frame of [
      { type: 'extension_ui_cancel', version: 2, id: 'choice' },
      { type: 'extension_ui_cancel', version: 1, id: 5 },
      { type: 'extension_ui_cancel', version: 1, id: 'missing' },
    ]) transport.receive(frame);
    assert.equal(worker.pendingUI.has('choice'), true);
    assert.equal(worker.revision, beforeRevision);
    assert.equal(events.length, beforeInvalid);

    transport.receive({ type: 'extension_ui_cancel', version: 1, id: 'choice' });
    assert.equal(worker.pendingUI.has('choice'), false);
    assert.equal(worker.uiTimers.has('choice'), false);
    assert.equal(pool.isBusy(worker), false);
    const expired = events.find(event => event.type === 'desktop_ui_expired' && event.id === 'choice')!;
    assert.equal(expired.runtimeId, worker.id);
    assert.equal(expired.runtimeRevision, beforeRevision + 1);
    assert.equal(revision.acceptEvent(expired), true);
    assert.equal(revision.acceptSnapshot(waiting), false);
    assert.equal(pool.summaries()[0].status, 'idle');
    const afterCancellation = events.length;
    transport.receive({ type: 'extension_ui_cancel', version: 1, id: 'choice' });
    t.mock.timers.tick(1000);
    assert.equal(events.length, afterCancellation);
    assert.deepEqual(transport.answers, []);
    assert.ok(events.every(event => event.type !== 'extension_ui_cancel'));
  } finally { await pool.stopAll(); }
});

test('normal answers and desktop timeouts win over later native cancellation frames', async t => {
  const { pool, transports, events, open } = fixture();
  try {
    const worker = await open();
    const [transport] = transports;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    transport.receive({ type: 'extension_ui_request', method: 'select', id: 'answered', timeout: 100 });
    pool.respondToRequest(worker, { id: 'answered', value: 'selected' });
    const afterAnswer = events.length;
    transport.receive({ type: 'extension_ui_cancel', version: 1, id: 'answered' });
    t.mock.timers.tick(100);
    assert.equal(events.length, afterAnswer);
    assert.deepEqual(transport.answers, [{ id: 'answered', value: 'selected' }]);

    transport.receive({ type: 'extension_ui_request', method: 'input', id: 'timed', timeout: 20 });
    t.mock.timers.tick(20);
    assert.equal(worker.pendingUI.has('timed'), false);
    assert.deepEqual(transport.answers.at(-1), { id: 'timed', cancelled: true });
    assert.equal(events.filter(event => event.type === 'desktop_ui_expired' && event.id === 'timed').length, 1);
    const afterTimeout = events.length;
    transport.receive({ type: 'extension_ui_cancel', version: 1, id: 'timed' });
    assert.equal(events.length, afterTimeout);
  } finally { await pool.stopAll(); }
});

test('same request ids in different workers remain independent', async () => {
  const { pool, transports, open } = fixture();
  try {
    const first = await open();
    const second = await open();
    for (const transport of transports)
      transport.receive({ type: 'extension_ui_request', method: 'confirm', id: 'shared' });
    transports[0].receive({ type: 'extension_ui_cancel', version: 1, id: 'shared' });
    assert.equal(first.pendingUI.has('shared'), false);
    assert.equal(second.pendingUI.has('shared'), true);
    assert.deepEqual(transports[1].answers, []);
    pool.respondToRequest(second, { id: 'shared', confirmed: true });
    assert.deepEqual(transports[1].answers, [{ id: 'shared', confirmed: true }]);
  } finally { await pool.stopAll(); }
});

test('ordinary cancellation frames cannot withdraw editor requests', async () => {
  const { pool, transports, events, open } = fixture();
  try {
    const worker = await open();
    const [transport] = transports;
    transport.receive({ type: 'extension_ui_request', method: 'editor', id: 'editor' });
    const request = worker.pendingUI.get('editor');
    const before = events.length;
    transport.receive({ type: 'extension_ui_cancel', version: 1, id: 'editor' });
    assert.equal(worker.pendingUI.get('editor'), request);
    assert.equal(events.length, before);
    pool.respondToRequest(worker, { id: 'editor', value: 'text' });
    assert.deepEqual(transport.answers, [{ id: 'editor', value: 'text' }]);
  } finally { await pool.stopAll(); }
});

test('a colliding native request cannot replace or cancel a Desktop confirmation', async () => {
  const { pool, transports, events, open } = fixture();
  try {
    const worker = await open();
    const [transport] = transports;
    const pending = pool.confirm(worker, 'Host approval', 'Host-owned', undefined, undefined,
      { id: 'shared', localOnly: true, preformatted: true });
    const hostRequest = worker.pendingUI.get('shared');
    const arrivalCount = events.filter(event => event.type === 'extension_ui_request' && event.id === 'shared').length;
    transport.receive({ type: 'extension_ui_request', method: 'confirm', id: 'shared', title: 'Native collision' });
    assert.equal(worker.pendingUI.get('shared'), hostRequest);
    assert.deepEqual(transport.answers, [{ id: 'shared', cancelled: true }]);
    assert.equal(events.filter(event => event.type === 'extension_ui_request' && event.id === 'shared').length, arrivalCount);
    transport.receive({ type: 'extension_ui_cancel', version: 1, id: 'shared' });
    assert.equal(worker.pendingUI.get('shared'), hostRequest);
    pool.respondToRequest(worker, { id: 'shared', confirmed: true });
    assert.equal(await pending, true);
  } finally { await pool.stopAll(); }
});

test('old timer callbacks and old transports cannot cancel a replacement request', async t => {
  const { pool, transports, events, open } = fixture({}, true);
  try {
    const worker = await open();
    const oldTransport = transports[0];
    const timers = t.mock.method(globalThis, 'setTimeout');
    oldTransport.receive({ type: 'extension_ui_request', method: 'select', id: 'shared', timeout: 5000 });
    const oldTimeout = timers.mock.calls.find(call => call.arguments[1] === 5000)?.arguments[0];
    assert.equal(typeof oldTimeout, 'function');
    pool.respondToRequest(worker, { id: 'shared', value: 'old' });
    await pool.refresh(worker, 'node', 'step', {});
    const newTransport = transports[1];
    newTransport.receive({ type: 'extension_ui_request', method: 'input', id: 'shared' });
    const current = worker.pendingUI.get('shared');
    const before = events.length;
    oldTransport.receive({ type: 'extension_ui_cancel', version: 1, id: 'shared' });
    (oldTimeout as () => void)();
    assert.equal(worker.pendingUI.get('shared'), current);
    assert.equal(events.length, before);
    assert.deepEqual(newTransport.answers, []);
    pool.respondToRequest(worker, { id: 'shared', value: 'new' });
  } finally { await pool.stopAll(); }
});

test('Hook approval cancellation stays on the Hook channel', async () => {
  const packets: RuntimeEvent[] = [];
  const { pool, transports, events, open } = fixture({
    desktopHookPacket: (_worker, _transport, event) => {
      if (!event.type.startsWith('desktop_hook_')) return false;
      packets.push(event);
      return true;
    },
  });
  try {
    const worker = await open();
    const controller = new AbortController();
    const pending = pool.confirm(worker, 'Hook approval', 'Hook-owned', controller.signal, undefined,
      { id: 'hook-id', localOnly: true, preformatted: true });
    const request = worker.pendingUI.get('hook-id');
    transports[0].receive({ type: 'extension_ui_cancel', version: 1, id: 'hook-id' });
    assert.equal(worker.pendingUI.get('hook-id'), request);
    transports[0].receive({ type: 'desktop_hook_approval_cancel', version: 1, id: 'hook-id' });
    assert.equal(packets.at(-1)?.type, 'desktop_hook_approval_cancel');
    assert.ok(events.every(event => event.type !== 'desktop_hook_approval_cancel'));
    controller.abort();
    assert.equal(await pending, false);
  } finally { await pool.stopAll(); }
});
