import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { BackgroundCommandStateError, BackgroundCommandsRunningError, SessionRuntimes, runtimeUpdateTarget, taskOutcome,
  type DesktopHookRuntimeEvent, type WorkerTransport, type RuntimeStartupDiagnostic, type SessionRuntime } from '../electron/session-runtimes';
import { WORKSPACE_POLICY, DESKTOP_SYSTEM_POLICY, DESKTOP_CRON_POLICY, desktopSystemPolicy } from '../electron/workspace-policy';
import type { RuntimeEvent } from '../src/contracts';
import { QUESTION_TITLE } from '../src/questionnaire';
import { MessageRevision } from '../src/message-revision';
import { applyToolResult } from '../src/message-events';
import { quitReasons } from '../electron/quit-review';
import type { RuntimeStartup } from '../src/runtime-startup';
import { restoreSelectedModel } from '../electron/model-preference';
import { RpcCommandError } from '../electron/runtime';
import { MobilePermissionConsent } from '../electron/web-remote-permission';
import { BtwRequests } from '../electron/btw';
import { guardPrompt } from '../electron/guard-recovery';

class Transport implements WorkerTransport {
  stopped = false;
  calls: string[] = [];
  answers: Record<string, unknown>[] = [];
  startArgs: string[] = [];
  startEnv: NodeJS.ProcessEnv = {};
  constructor(readonly receive: (event: RuntimeEvent) => void, readonly sessionId: string) {}
  start(_node: string, _entry: string, _cwd: string, env: NodeJS.ProcessEnv, args: string[] = []) { this.startArgs = args; this.startEnv = env; }
  async request(type: string, _args?: Record<string, unknown>): Promise<any> {
    this.calls.push(type);
    if (type === 'get_state') return { sessionId: this.sessionId, sessionFile: `${this.sessionId}.jsonl`, isStreaming: false };
    if (type === 'get_entries') return { entries: [], leafId: null };
    if (type === 'get_available_models') return { models: [] };
    return {};
  }
  respond(value: Record<string, unknown>) { this.answers.push(value); }
  async stop() { this.stopped = true; }
}
function fixture(hooks: ConstructorParameters<typeof SessionRuntimes>[2] = {}) {
  const transports: Transport[] = [];
  const events: RuntimeEvent[] = [];
  const pool = new SessionRuntimes(event => events.push(event), receive => {
    const transport = new Transport(receive, `session-${transports.length}`);
    transports.push(transport);
    return transport;
  }, hooks);
  const open = (cwd = `workspace-${transports.length}`) => pool.open('node', 'step', cwd, {});
  return { pool, transports, events, open };
}

function hookUser(transport: Transport, text: string, timestamp = 100) {
  transport.receive({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text }], timestamp } });
}

function hookFinish(transport: Transport) {
  transport.receive({ type: 'message_end', message: { role: 'assistant', content: 'private reply', stopReason: 'stop' } });
  transport.receive({ type: 'agent_end' });
  transport.receive({ type: 'agent_settled' });
}

test('a restricted draft binds while the runtime is still unavailable; failed persistence never exposes it', async () => {
  const { pool, transports } = fixture();
  const seen: string[] = [];
  const create = (fail = false) => pool.prepare('node', 'step', 'project', {}, undefined, undefined, true,
    undefined, undefined, sessionId => {
      seen.push(sessionId);
      const starting = [...pool.workers.values()].find(worker => worker.rpc === transports.at(-1));
      assert.ok(starting);
      assert.notEqual(starting.status, 'connected');
      assert.throws(() => pool.require(starting.id), /not connected/);
      if (fail) throw new Error('could not bind');
    });
  try {
    await assert.rejects(create(true), /could not bind/);
    assert.ok(transports[0].stopped);
    assert.equal(pool.workers.size, 0);
    const worker = await create();
    assert.equal(pool.require(worker.id), worker);
    assert.equal(worker.state?.sessionId, 'session-1');
    assert.deepEqual(seen, ['session-0', 'session-1']);
  } finally { await pool.stopAll(); }
});

test('a failed unbound start keeps blocking writes until its resident generation is proven retired', async () => {
  const sessionFile = resolve('resident-recovery.jsonl');
  let retired!: () => void;
  const residentRetired = new Promise<void>(resolve => { retired = resolve; });
  let sequence = 0;
  const pool = new SessionRuntimes(() => {}, receive => {
    const index = ++sequence;
    const transport = new Transport(receive, `session-${index}`);
    if (index === 1) return Object.assign(transport, {
      isResident: true, residentRetired,
      openBound: async () => { throw new Error('Open reply lost'); },
      stop: async () => { throw new Error('Release unconfirmed'); },
    });
    return transport;
  });
  try {
    const target = { id: 'saved-session', path: sessionFile };
    await assert.rejects(pool.prepareSaved('node', 'step', 'unbound', {}, target), /Release unconfirmed/);
    assert.equal(pool.hasUnreleasedTransports, true);
    assert.equal(pool.hasSessionRetirement(undefined, sessionFile), true, 'Keep the file reserved before session identity is read');
    assert.equal(pool.hasSessionRetirement(target.id), true, 'Keep the requested session reserved before its identity is confirmed');
    assert.equal(pool.workers.size, 1);
    await assert.rejects(pool.prepare('node', 'step', 'dedicated', { STEP_PERMISSION_PRESET: 'ask' }, sessionFile),
      /capability:runtime-cleanup-unconfirmed/);
    await assert.rejects(pool.prepareSaved('node', 'step', 'dedicated', {}, { ...target, path: 'redirect.jsonl' }),
      /capability:runtime-cleanup-unconfirmed/);
    assert.equal(sequence, 1, 'An unknown opening result must not permit a second writer');
    const peer = await pool.open('node', 'step', 'other', {});
    assert.equal(pool.hasUnreleasedTransports, true);
    retired();
    await residentRetired;
    assert.equal(pool.hasUnreleasedTransports, false);
    assert.equal(pool.hasSessionRetirement(undefined, sessionFile), false);
    assert.equal(pool.hasSessionRetirement(target.id), false);
    assert.deepEqual([...pool.workers.values()], [peer]);
    assert.equal(pool.active, peer);
  } finally { await pool.stopAll(); }
});

test('release of an idle session excludes every same-history launch but does not delay an unrelated session', async () => {
  const { pool, transports } = fixture({ idleLimit: () => 0 });
  const worker = await pool.prepare('node', 'step', 'project', {});
  const { sessionId, sessionFile } = worker.state!;
  worker.messages = [{ role: 'user', content: 'saved' }];
  let release!: () => void;
  const receipt = new Promise<void>(resolve => { release = resolve; });
  transports[0].stop = () => receipt;
  const recycling = pool.recycle();
  try {
    assert.equal(pool.workers.has(worker.id), false);
    assert.equal(pool.hasSessionRetirement(sessionId), true);
    assert.equal(pool.hasSessionRetirement(undefined, resolve(sessionFile!)), true);
    for (const env of [{}, { STEP_PERMISSION_PRESET: 'ask' }, { DESKTOP_CRON_RECOVERY: '1' }])
      await assert.rejects(pool.prepare('node', 'step', 'destination', env, sessionFile), /capability:runtime-cleanup-unconfirmed/);
    assert.equal(transports.length, 1);
    const peer = await pool.prepare('node', 'step', 'other', {}, 'other.jsonl');
    assert.equal(peer.status, 'connected');
    release();
    await recycling;
    assert.equal(pool.hasSessionRetirement(sessionId, sessionFile), false);
    assert.equal((await pool.prepare('node', 'step', 'destination', {}, sessionFile)).status, 'connected');
  } finally { release(); await recycling; await pool.stopAll(); }
});

for (const bound of [false, true]) {
  for (const matches of [false, true]) {
    test(`saved session preparation ${matches ? 'accepts' : 'rejects'} its identity on the ${bound ? 'resident' : 'dedicated'} route`, async () => {
      const target = { id: 'saved', path: resolve('saved.jsonl') };
      const opened: string[] = [], initialized: string[] = [], dispatched: string[] = [];
      let selected = false, stopped = false, claims = 0;
      const pool = new SessionRuntimes(() => {}, receive => {
        const transport = new Transport(receive, '');
        return Object.assign(transport, {
          openBound: async (input: { sessionId?: string; sessionFile?: string }) => {
            claims++;
            assert.equal(input.sessionId, target.id);
            assert.equal(input.sessionFile, target.path);
            selected = bound;
            return bound;
          },
          request: async (type: string) => {
            dispatched.push(type);
            if (type === 'switch_session') selected = true;
            if (type === 'get_state') return { sessionId: selected ? (matches ? target.id : 'substituted') : 'empty' };
            if (type === 'get_entries') return { entries: [], leafId: null };
            if (type === 'get_available_models') return { models: [] };
            return {};
          },
          stop: async () => { stopped = true; },
        });
      }, {
        desktopHookOpened: worker => { opened.push(worker.state!.sessionId!); },
        initializeModel: async worker => { initialized.push(worker.state!.sessionId!); },
      });
      try {
        const preparation = pool.prepareSaved('node', 'step', 'workspace', {}, target);
        if (matches) {
          assert.equal((await preparation).state?.sessionId, target.id);
          assert.deepEqual(opened, [target.id]);
          assert.deepEqual(initialized, [target.id]);
        } else {
          await assert.rejects(preparation, /Session history identity changed/);
          assert.equal(pool.workers.size, 0);
          assert.equal(stopped, true);
          assert.deepEqual(opened, []);
          assert.deepEqual(initialized, []);
          assert.deepEqual(dispatched, bound ? ['get_state'] : ['get_state', 'switch_session', 'get_state']);
        }
        assert.equal(claims, 1);
        assert.equal(dispatched.includes('switch_session'), !bound);
        assert.equal(pool.active, undefined);
      } finally { await pool.stopAll(); }
    });
  }
}

test('only an eligible Desktop submission can attach a private memory probe to a prompt', async () => {
  const inputs: (string | undefined)[] = [], sent: Record<string, unknown>[] = [];
  let cancelled = 0;
  const { pool, transports, open } = fixture({
    memorySubmit: (_worker, input) => {
      inputs.push(input);
      if (input === 'unavailable') throw new Error('storage unavailable');
      return input ? { probe: 'private-probe', cancel: () => { cancelled++; } } : undefined;
    },
  });
  try {
    const worker = await open();
    const transport = transports[0], request = transport.request.bind(transport);
    transport.request = async (type, args) => {
      if (type !== 'prompt') return request(type, args);
      sent.push(args!);
      if (args?.message === 'rejected') throw new Error('rejected');
      return {};
    };
    const submit = (message: string, source: 'local' | 'queue' | 'remote' = 'local', extra = {}) =>
      pool.submitPrompt(worker, { message, desktopMemoryProbe: 'forged', ...extra }, source === 'local', 1000,
        undefined, undefined, false, source, source === 'queue' ? 'receipt' : undefined, true);
    await pool.submitPrompt(worker, { message: 'not stamped', desktopMemoryProbe: 'forged' }, true);
    await submit('remote', 'remote');
    await submit('with image', 'local', { images: [{}] });
    await submit('steer', 'local', { streamingBehavior: 'steer' });
    await submit('review', 'local', { completionReview: true });
    await submit('unavailable');
    assert.deepEqual(inputs, [undefined, undefined, undefined, undefined, undefined, 'unavailable']);
    assert.ok(sent.every(packet => !Object.hasOwn(packet, 'desktopMemoryProbe')));
    await submit('local');
    await submit('queued', 'queue');
    await assert.rejects(submit('rejected'), /rejected/);
    assert.equal(cancelled, 1);
    assert.deepEqual(inputs.slice(-3), ['local', 'queued', 'rejected']);
    assert.ok(sent.slice(-3).every(packet => packet.desktopMemoryProbe === 'private-probe'));
  } finally { await pool.stopAll(); }
});

test('Hooks correlate accepted local input and sanitize tool phases while backgrounded', async () => {
  const signals: DesktopHookRuntimeEvent[] = [];
  let epoch = 14;
  const { pool, transports, events, open } = fixture({
    desktopHookEpoch: () => epoch, desktopHookEvent: (_worker, event) => signals.push(event),
  });
  try {
    const owner = await open('same-workspace');
    const peer = await open('another-workspace');
    const [transport, peerTransport] = transports;
    const request = transport.request.bind(transport);
    let accept!: () => void;
    let observed!: () => void;
    const dispatched = new Promise<void>(resolve => { observed = resolve; });
    transport.request = (type, args) => type === 'prompt' ? new Promise(resolve => {
      accept = () => resolve({});
      observed();
    }) : request(type, args);
    const sent = pool.submitPrompt(owner, { message: 'secret user input' }, true, 600000, undefined, undefined, true);
    await dispatched;
    transport.receive({ type: 'agent_start' });
    hookUser(transport, 'secret user input');
    transport.receive({ type: 'tool_execution_start', toolName: 'bash', toolCallId: 'secret call ID', args: { command: 'secret command' } });
    epoch = 15;
    transport.receive({ type: 'tool_execution_update', toolName: 'bash', toolCallId: 'secret call ID', partialResult: { content: 'secret partial' } });
    assert.equal(signals.length, 0);
    epoch = 16;
    accept();
    await sent;
    const runId = signals[0].runId;
    assert.equal(pool.active, peer);
    assert.ok(pool.ownsDesktopHookRun(owner, runId));
    assert.equal(pool.ownsDesktopHookRun(owner, runId, true), false);
    peerTransport.receive({ type: 'agent_start' });
    hookUser(peerTransport, 'secret user input');
    hookFinish(peerTransport);
    transport.receive({ type: 'desktop_task_completed', desktopHookRunId: 'forged notice' });
    transport.receive({ type: 'tool_execution_end', toolName: 'bash', toolCallId: 'secret call ID',
      desktopHookRunId: 'forged marker', isError: true, notExecuted: { kind: 'blocked', reason: 'secret reason' },
      result: { content: 'secret result' } });
    hookFinish(transport);
    transport.receive({ type: 'agent_end' });
    await pool.read(owner);
    assert.deepEqual(signals.map(event => event.type), ['run.started', 'tool.phase', 'tool.phase', 'tool.phase', 'task.completed']);
    const phases = signals.filter(event => event.type === 'tool.phase');
    assert.deepEqual(phases.map(event => [event.phase, event.category, event.outcome]), [
      ['announced', 'command', undefined], ['updated', 'command', undefined], ['ended', 'command', 'not_executed'],
    ]);
    assert.equal(new Set(phases.map(event => event.callId)).size, 1);
    assert.ok(signals.every(event => event.runId === runId && event.sessionId === owner.state?.sessionId));
    assert.deepEqual(signals.map(event => event.epoch), [14, 14, 15, 16, 16]);
    assert.doesNotMatch(JSON.stringify(signals), /secret|private|forged/);
    assert.ok(events.some(event => event.type === 'desktop_task_completed' && event.desktopHookRunId === runId));
    assert.ok(events.every(event => event.desktopHookRunId === undefined || event.desktopHookRunId === runId));
    assert.ok(pool.ownsDesktopHookRun(owner, runId, true));
    transport.receive({ type: 'agent_start' });
    assert.equal(pool.ownsDesktopHookRun(owner, runId), false);
  } finally { await pool.stopAll(); }
});

test('Hooks exclude non-local, disconnected, transformed and scheduled inputs', async () => {
  const signals: DesktopHookRuntimeEvent[] = [];
  const { pool, transports, open } = fixture({ desktopHookEpoch: () => 4,
    desktopHookEvent: (_worker, event) => signals.push(event) });
  try {
    for (const origin of ['remote', 'cron', 'transformed', 'replacement'] as const) {
      const worker = await open(origin);
      const transport = transports.at(-1)!;
      if (origin === 'cron') worker.cron = { version: 1, status: 'unavailable', jobs: [] };
      await pool.submitPrompt(worker, { message: 'local input' }, true, 600000, undefined, undefined, origin !== 'remote');
      if (origin === 'replacement') await pool.suspend([worker]);
      transport.receive({ type: 'agent_start' });
      hookUser(transport, origin === 'transformed' ? 'different source' : 'local input');
      hookFinish(transport);
    }
    assert.deepEqual(signals, []);
  } finally { await pool.stopAll(); }
});

test('Goal slash commands check the Goal origin before dispatch without changing the transport origin', async () => {
  const admitted: string[] = [];
  const sent: Record<string, unknown>[] = [];
  const grant = 'local-goal-episode';
  let permitGoal = false;
  const { pool, transports, open } = fixture({
    desktopHookPacket: () => false,
    desktopHookLocalGoalApproval: () => grant,
    desktopHookBeforeSubmit: async (_worker, origin) => {
      admitted.push(origin);
      if (origin === 'goal' && !permitGoal) throw new Error('hooks:unsupported');
    },
  });
  try {
    const worker = await open();
    const [transport] = transports;
    const request = transport.request.bind(transport);
    transport.request = async (type, args) => {
      if (type === 'prompt') sent.push(args!);
      return request(type, args);
    };
    const submit = (message: string, source: 'local' | 'queue' | 'remote' = 'local', interactive = false) =>
      pool.submitPrompt(worker, { message, desktopHookGoalApproval: 'untrusted-input' },
        interactive, undefined, undefined, () => { assert.ok(permitGoal, 'Do not dispatch a denied command'); }, false, source);
    for (const [message, source] of [
      ['/goal start Objective', 'local'], ['/goal Objective', 'queue'], ['/goal  RESUME', 'local'],
      ['/goal off and running', 'queue'],
    ] as const) {
      await assert.rejects(submit(message, source), /hooks:unsupported/);
      assert.deepEqual(admitted.splice(0), [source, 'goal']);
    }
    assert.equal(sent.length, 0);
    for (const message of ['/goal', '/goal pause', '/goal clear', '/goal off', '/goal budget none']) {
      await pool.submitPrompt(worker, { message });
      assert.deepEqual(admitted.splice(0), []);
    }
    await pool.submitPrompt(worker, { message: '/goals Objective' });
    assert.deepEqual(admitted.splice(0), ['local']);
    permitGoal = true;
    for (const [source, interactive, expected] of [
      ['queue', true, undefined], ['remote', true, undefined], ['local', false, undefined], ['local', true, grant],
    ] as const) {
      await submit('/goal resume', source, interactive);
      assert.deepEqual(admitted.splice(0), [source, 'goal']);
      assert.equal(sent.at(-1)?.desktopHookOrigin, source);
      assert.equal(sent.at(-1)?.desktopHookUnattended, undefined);
      assert.equal(sent.at(-1)?.desktopHookGoalApproval, expected);
    }
  } finally { await pool.stopAll(); }
});

test('Hooks keep native recovery in one run and stop attributing progress after a mixed input', async () => {
  const signals: DesktopHookRuntimeEvent[] = [];
  const { pool, transports, open } = fixture({ desktopHookEpoch: () => 4,
    desktopHookEvent: (_worker, event) => signals.push(event) });
  try {
    const worker = await open();
    const [transport] = transports;
    const send = () => pool.submitPrompt(worker, { message: 'local input' }, true, 600000, undefined, undefined, true);
    await send();
    transport.receive({ type: 'agent_start' });
    hookUser(transport, 'local input');
    transport.receive({ type: 'message_end', message: { role: 'assistant', content: '', stopReason: 'length', incomplete: 'length' } });
    transport.receive({ type: 'agent_end', willRetry: false });
    transport.receive({ type: 'agent_start' });
    hookFinish(transport);
    await Promise.resolve();
    assert.deepEqual(signals.map(event => event.type), ['run.started', 'task.completed']);
    assert.equal(signals[0].runId, signals[1].runId);
    await send();
    transport.receive({ type: 'agent_start' });
    hookUser(transport, 'local input', 200);
    await Promise.resolve();
    hookUser(transport, 'local input', 201);
    hookFinish(transport);
    await Promise.resolve();
    assert.deepEqual(signals.slice(2).map(event => event.type), ['run.started', 'run.closed']);
    assert.equal(signals[2].runId, signals[3].runId);
  } finally { await pool.stopAll(); }
});

test('a snapshot rejected after its runtime is retired does not fail the current view', async () => {
  const { pool, open, transports } = fixture();
  try {
    const worker = await open();
    const transport = transports[0];
    const request = transport.request.bind(transport);
    let cancelRead!: (error: Error) => void;
    transport.request = (type, args) => type === 'get_entries'
      ? new Promise((_resolve, reject) => { cancelRead = reject; })
      : request(type, args);
    transport.stop = async () => { cancelRead(new Error('Runtime stopped')); };
    const reading = pool.read(worker);
    assert.equal(worker.operations, 1);
    const stopping = pool.remove(worker);
    await Promise.all([reading, stopping]);
    assert.equal(worker.operations, 0);
    assert.equal(pool.hasNonSnapshotOperations(worker), false);
    transport.request = async () => { assert.fail('No RPC may start for a retired worker'); };
    await pool.read(worker);
  } finally { await pool.stopAll(); }
});

test('snapshot errors from the current runtime still reach the caller', async () => {
  const { pool, open, transports } = fixture();
  try {
    const worker = await open();
    const transport = transports[0];
    const request = transport.request.bind(transport);
    const failure = new Error('Fixture history read failed');
    transport.request = async (type, args) => {
      if (type === 'get_entries') throw failure;
      return request(type, args);
    };
    await assert.rejects(pool.read(worker), error => error === failure);
    assert.equal(worker.operations, 0);
  } finally { await pool.stopAll(); }
});

test('manual refresh can retire a read-only snapshot but not a session operation', async () => {
  const transports: Transport[] = [];
  const pool = new SessionRuntimes(() => {}, receive => {
    const transport = new Transport(receive, 'same-session');
    const request = transport.request.bind(transport);
    transport.request = async (type, args) => type === 'get_state'
      ? { ...await request(type, args), isCompacting: false, pendingMessageCount: 0 }
      : request(type, args);
    transports.push(transport);
    return transport;
  });
  try {
    const worker = await pool.open('node', 'step', 'workspace', {});
    const transport = transports[0], request = transport.request.bind(transport);
    let cancelRead!: (error: Error) => void;
    transport.request = (type, args) => type === 'get_entries'
      ? new Promise((_resolve, reject) => { cancelRead = reject; })
      : request(type, args);
    transport.stop = async () => { transport.stopped = true; cancelRead(new Error('Runtime stopped')); };
    const reading = pool.read(worker);
    const restart = () => pool.refresh(worker, 'node', 'step', {}, { manualRestart: { validate() {} } });
    worker.operations++;
    await assert.rejects(restart(), /Session operation in progress/);
    worker.operations--;
    assert.equal(transport.stopped, false);
    await assert.rejects(pool.refresh(worker, 'node', 'step', {}), /Session operation in progress/);
    await Promise.all([reading, restart()]);
    assert.equal(transport.stopped, true);
    assert.equal(pool.active, worker);
    assert.equal(worker.rpc, transports[1]);
    assert.equal(worker.operations, 0);
  } finally { await pool.stopAll(); }
});

for (const kind of ['startup', 'status'] as const) {
  test(`${kind} metadata during initial history decoration cannot leave a restored worker empty`, async () => {
    const saved = [{ role: 'user' as const, content: 'Saved history' }];
    const pool = new SessionRuntimes(() => {}, receive => {
      const transport = new Transport(receive, 'restored-session');
      const request = transport.request.bind(transport);
      transport.request = async (type, args) => type === 'get_entries' ? {
        entries: [{ id: 'saved-user', parentId: null, type: 'message', message: saved[0] }], leafId: 'saved-user',
      }
        : type === 'desktop_startup' ? pool.workers.get(transport.startEnv.DFSC_RUNTIME_ID!)!.startup : request(type, args);
      return transport;
    }, { messages: async (worker, messages) => {
      const transport = worker.rpc as Transport;
      if (kind === 'status')
        transport.receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'fixture-metadata', statusText: 'ready' });
      else transport.receive({ type: 'desktop_startup_changed', startup: {
        protocol: 1, runtimeId: worker.id, sessionId: worker.state!.sessionId!, startupEpoch: randomUUID(),
        configurationRevision: worker.startupConfigurationRevision!, catalogRevision: 0,
        targetBound: true, modelReady: true, cleanupConfirmed: true, discovery: 'ready', tools: [], coreReadyAt: 1,
      } });
      return messages;
    } });
    try {
      const worker = await pool.prepare('node', 'step', 'workspace', {}, 'saved.jsonl');
      assert.ok(worker.revision > 0, 'The real event handler advanced its native revision during the read');
      assert.deepEqual(worker.messages, [{ ...saved[0], entryId: 'saved-user' }], 'Metadata must not discard unchanged historical messages');
      await pool.recycle(() => false);
      // Age only this fixture past the unchanged idle deadline.
      worker.touched = Date.now() - 6 * 60000;
      await pool.recycle();
      assert.equal(pool.workers.size, 0, 'A nonempty restored resident must remain eligible for ordinary recycling');
    } finally { await pool.stopAll(); }
  });
}

for (const streamingBehavior of [undefined, 'steer', 'followUp'] as const) {
  test(`optional MCP failure admits ${streamingBehavior ?? 'normal'} submission without a confirmation`, async () => {
    const { pool, open, transports, events } = fixture();
    try {
      const worker = await open();
      const state: RuntimeStartup = { protocol: 1, runtimeId: worker.id, sessionId: worker.state!.sessionId!,
        startupEpoch: randomUUID(), configurationRevision: randomUUID(), catalogRevision: 1,
        targetBound: true, modelReady: true, cleanupConfirmed: true, discovery: 'ready', coreReadyAt: 1,
        tools: [{ name: 'optional', status: 'failed', toolCount: 0, startedAt: 1 }] };
      worker.startup = state;
      worker.startupConfigurationRevision = state.configurationRevision;
      const calls: { type: string; args?: Record<string, unknown> }[] = [];
      transports[0].request = async (type, args) => {
        calls.push({ type, args });
        if (type === 'desktop_startup' && args?.action === 'state') return state;
        assert.notEqual(type, 'desktop_startup', 'degraded submissions need no authorization RPC');
        return {};
      };
      await pool.assertExecutionReady(worker);
      await pool.submitPrompt(worker, { message: 'continue without the failed MCP', ...(streamingBehavior ? { streamingBehavior } : {}) });
      assert.equal(calls.filter(call => call.type === 'prompt').length, 1);
      assert.equal(calls.at(-1)?.args?.streamingBehavior, streamingBehavior);
      assert.equal(calls.at(-1)?.args?.startupApproval, undefined);
      assert.equal(events.some(event => event.type === 'extension_ui_request'), false);
      assert.equal(worker.startup.tools[0].status, 'failed');
    } finally { await pool.stopAll(); }
  });
}

for (const change of ['abort', 'epoch', 'disconnect'] as const) {
  test(`degraded admission rechecks ${change} after reading startup state`, async () => {
    const { pool, open, transports } = fixture();
    try {
      const worker = await open();
      const state: RuntimeStartup = { protocol: 1, runtimeId: worker.id, sessionId: worker.state!.sessionId!,
        startupEpoch: randomUUID(), configurationRevision: randomUUID(), catalogRevision: 1,
        targetBound: true, modelReady: true, cleanupConfirmed: true, discovery: 'ready', coreReadyAt: 1,
        tools: [{ name: 'optional', status: 'failed', toolCount: 0, startedAt: 1 }] };
      worker.startup = state;
      worker.startupConfigurationRevision = state.configurationRevision;
      let valid = true, prompts = 0;
      transports[0].request = async (type, args) => {
        if (args?.action === 'state') {
          if (change === 'abort') valid = false;
          if (change === 'epoch') worker.startup = { ...state, startupEpoch: randomUUID() };
          if (change === 'disconnect') worker.status = 'disconnected';
          return state;
        }
        if (type === 'prompt') prompts++;
        return {};
      };
      await assert.rejects(pool.submitPrompt(worker, { message: 'stale' }, false, 1000, () => valid), /STARTUP_NOT_READY|not connected/);
      assert.equal(prompts, 0);
    } finally { await pool.stopAll(); }
  });
}

for (const kind of ['message', 'compaction', 'unknown', 'manual revision'] as const) {
  test(`${kind} events still prevent stale history from overwriting a live snapshot`, async () => {
    let emitDuringRead = false;
    const { pool, open, transports } = fixture({ messages: async (worker, messages) => {
      if (emitDuringRead) {
        if (kind === 'manual revision') worker.revision++;
        else transports[0].receive(kind === 'message'
          ? { type: 'message_start', message: { role: 'user', content: 'Newer message' } }
          : kind === 'compaction' ? { type: 'auto_compaction_start' } : { type: 'future_history_change' });
      }
      return messages;
    } });
    try {
      const worker = await open();
      const current = [{ role: 'user' as const, content: 'Current history' }];
      worker.messages = current;
      emitDuringRead = true;
      await pool.read(worker);
      assert.equal(worker.messages[0], current[0]);
      if (kind === 'message') assert.equal(worker.messages.at(-1)?.content, 'Newer message');
      else assert.equal(worker.messages, current);
      if (kind === 'compaction') assert.equal(worker.state?.isCompacting, true);
    } finally { await pool.stopAll(); }
  });
}

for (const unsafe of ['cleanup', 'discovery', 'model', 'connecting'] as const) {
  test(`optional failure does not bypass the ${unsafe} safety gate`, async () => {
    const { pool, open, transports } = fixture();
    try {
      const worker = await open();
      const state: RuntimeStartup = { protocol: 1, runtimeId: worker.id, sessionId: worker.state!.sessionId!,
        startupEpoch: randomUUID(), configurationRevision: randomUUID(), catalogRevision: 1,
        targetBound: true, modelReady: unsafe !== 'model', cleanupConfirmed: unsafe !== 'cleanup',
        discovery: unsafe === 'discovery' ? 'failed' : 'ready', coreReadyAt: 1,
        tools: [{ name: 'optional', status: unsafe === 'connecting' ? 'connecting' : 'failed', toolCount: 0, startedAt: 1 }] };
      worker.startup = state; worker.startupConfigurationRevision = state.configurationRevision;
      transports[0].request = async type => { assert.equal(type, 'desktop_startup'); return state; };
      await assert.rejects(pool.assertExecutionReady(worker), /STARTUP_NOT_READY/);
      await assert.rejects(pool.submitPrompt(worker, { message: 'unsafe' }), /STARTUP_NOT_READY/);
    } finally { await pool.stopAll(); }
  });
}

for (const action of ['model', 'state'] as const) {
  for (const discovery of ['ready', 'failed'] as const) {
    test(`${action} startup response cannot overwrite a newer ${discovery} catalog event`, async () => {
      const { pool, open, transports } = fixture();
      try {
        const worker = await open();
        const previous: RuntimeStartup = { protocol: 1, runtimeId: worker.id, sessionId: worker.state!.sessionId!,
          startupEpoch: randomUUID(), configurationRevision: randomUUID(), catalogRevision: 0,
          targetBound: true, modelReady: false, cleanupConfirmed: true, discovery: 'discovering',
          tools: [], coreReadyAt: 1 };
        worker.startup = previous;
        worker.startupConfigurationRevision = previous.configurationRevision;
        const response = { ...previous, modelReady: true, modelReadyAt: 2 };
        const latest = { ...response, catalogRevision: 1, discovery };
        transports[0].request = async type => {
          assert.equal(type, 'desktop_startup');
          // The response is captured before the event; both may arrive in one stdout batch.
          transports[0].receive({ type: 'desktop_startup_changed', startup: latest });
          return response;
        };
        const result = action === 'model' ? await pool.modelReady(worker) : await pool.readStartup(worker);
        assert.equal(worker.startup?.catalogRevision, 1);
        assert.equal(worker.startup?.discovery, discovery);
        assert.equal(worker.state?.desktopStartup?.discovery, discovery);
        if (action === 'state') assert.equal(result?.discovery, discovery);
      } finally { await pool.stopAll(); }
    });
  }
}

for (const field of ['targetBound', 'modelReady', 'cleanupConfirmed', 'firstPromptAcceptedAt'] as const) {
  test(`state responses cannot roll back same-catalog ${field} progress`, async () => {
    const { pool, open, transports } = fixture();
    try {
      const worker = await open();
      const response: RuntimeStartup = { protocol: 1, runtimeId: worker.id, sessionId: worker.state!.sessionId!,
        startupEpoch: randomUUID(), configurationRevision: randomUUID(), catalogRevision: 0,
        targetBound: field !== 'targetBound', modelReady: field !== 'modelReady',
        cleanupConfirmed: true, discovery: 'ready', tools: [], coreReadyAt: 1 };
      worker.startup = response;
      worker.startupConfigurationRevision = response.configurationRevision;
      const latest = { ...response, [field]: field === 'cleanupConfirmed' ? false
        : field === 'firstPromptAcceptedAt' ? 3 : true };
      transports[0].request = async () => {
        transports[0].receive({ type: 'desktop_startup_changed', startup: latest });
        return response;
      };
      const result = await pool.readStartup(worker);
      assert.equal(result?.[field], latest[field]);
      assert.equal(worker.startup?.[field], latest[field]);
      assert.equal(worker.state?.desktopStartup?.[field], latest[field]);
    } finally { await pool.stopAll(); }
  });
}

for (const action of ['model', 'state'] as const) {
  test(`${action} startup response cannot replace a newer startup epoch`, async () => {
    const { pool, open, transports } = fixture();
    try {
      const worker = await open();
      const response: RuntimeStartup = { protocol: 1, runtimeId: worker.id, sessionId: worker.state!.sessionId!,
        startupEpoch: randomUUID(), configurationRevision: randomUUID(), catalogRevision: 2,
        targetBound: true, modelReady: true, cleanupConfirmed: true, discovery: 'ready',
        tools: [], coreReadyAt: 1 };
      worker.startup = response;
      worker.startupConfigurationRevision = response.configurationRevision;
      const latest = { ...response, startupEpoch: randomUUID(), catalogRevision: 0,
        targetBound: false, modelReady: false, discovery: 'waiting' as const };
      transports[0].request = async () => {
        transports[0].receive({ type: 'desktop_startup_changed', startup: latest });
        return response;
      };
      await assert.rejects(action === 'model' ? pool.modelReady(worker) : pool.readStartup(worker),
        /startup identity changed|startup model restoration failed/i);
      assert.equal(worker.startup?.startupEpoch, latest.startupEpoch);
      assert.equal(worker.startup?.modelReady, false);
      assert.equal(worker.state?.desktopStartup?.startupEpoch, latest.startupEpoch);
    } finally { await pool.stopAll(); }
  });
}

test('startup binding retains a catalog event delivered before its bind response resumes', async () => {
  let worker!: SessionRuntime;
  let latest!: RuntimeStartup;
  const pool = new SessionRuntimes(() => {}, receive => {
    const transport = new Transport(receive, 'bound-session');
    const request = transport.request.bind(transport);
    transport.request = async (type, args) => {
      if (type === 'get_state') {
        latest ??= { protocol: 1, runtimeId: worker.id, sessionId: transport.sessionId,
          startupEpoch: randomUUID(), configurationRevision: worker.startupConfigurationRevision!,
          catalogRevision: 0, targetBound: false, modelReady: false,
          cleanupConfirmed: true, discovery: 'waiting', tools: [], coreReadyAt: 1 };
        return { ...await request(type, args), desktopStartup: latest };
      }
      if (type === 'desktop_startup') {
        if (args?.action === 'bind') {
          const response = { ...latest, targetBound: true, discovery: 'discovering' as const };
          latest = { ...response, catalogRevision: 1, discovery: 'ready' };
          receive({ type: 'desktop_startup_changed', startup: latest });
          return response;
        }
        latest = { ...latest, modelReady: true };
        return latest;
      }
      return request(type, args);
    };
    return transport;
  }, {
    launch: current => { worker = current; return { env: {}, args: [] }; },
    initializeModel: async current => {
      assert.equal(current.startup?.discovery, 'ready',
        'binding must not leave main-process startup behind the native catalog');
      assert.equal(current.startup?.catalogRevision, 1);
    },
  });
  try { await pool.open('node', 'step', 'workspace', {}); }
  finally { await pool.stopAll(); }
});

test('host plugins are attached only after model restore and never for gated Cron preparation', async () => {
  const steps: string[] = [];
  const f = fixture({ initializeModel: async worker => {
    steps.push('model');
    worker.state!.model = { provider: 'step', id: 'restored', name: 'Restored' };
  }, pluginsReady: async worker => {
    assert.equal(worker.state?.model?.id, 'restored');
    assert.equal(worker.mutating, false);
    steps.push('plugins');
  } });
  try {
    await f.open();
    assert.deepEqual(steps, ['model', 'plugins']);
    await f.pool.prepare('node', 'step', 'cron-workspace', { DESKTOP_CRON_RECOVERY: '1' });
    assert.deepEqual(steps, ['model', 'plugins']);
  } finally { await f.pool.stopAll(); }
});
test('host plugins on refresh wait for the restored live model and released mutation lock', async () => {
  const original = { id: 'original', provider: 'fixture', name: 'Original' };
  const fallback = { id: 'fallback', provider: 'fixture', name: 'Fallback' };
  let launches = 0, attachments = 0;
  const pool = new SessionRuntimes(() => {}, receive => {
    const transport = new Transport(receive, 'same-session');
    let model = ++launches === 1 ? original : fallback;
    const request = transport.request.bind(transport);
    transport.request = async (type, args) => {
      if (type === 'set_model') { model = original; return {}; }
      if (type === 'get_state') return { sessionId: 'same-session', model, isStreaming: false };
      if (type === 'get_available_models') return { models: [original, fallback] };
      return request(type, args);
    };
    return transport;
  }, { pluginsReady: async worker => {
    assert.equal(worker.mutating, false);
    assert.equal(worker.state?.model?.id, 'original');
    attachments++;
  } });
  try {
    const worker = await pool.open('node', 'step', 'workspace', {});
    await pool.refresh(worker, 'node', 'step', {});
    assert.equal(attachments, 2);
  } finally { await pool.stopAll(); }
});

test('a MiniChat-selected empty runtime is not reused or recycled by main navigation', async () => {
  let retained: string | undefined;
  const { pool, open, transports } = fixture({ idleLimit: () => 0, retain: worker => worker.id === retained });
  try {
    const mini = await open('same-project');
    retained = mini.id;
    const main = await open('same-project');
    assert.notEqual(main.id, mini.id);
    assert.equal(pool.activeId, main.id);
    mini.messages = [{ role: 'assistant', content: 'Persisted answer' }];
    mini.touched = 0;
    await pool.recycle();
    assert.equal(transports[0].stopped, false);
    retained = undefined;
    await pool.recycle();
    assert.equal(transports[0].stopped, true);
  } finally { await pool.stopAll(); }
});

test('preparing a MiniChat runtime never activates it in the main window', async () => {
  const { pool, open } = fixture();
  try {
    const main = await open('main-project');
    const mini = await pool.prepare('node', 'step', 'mini-project', {}, 'saved-session.jsonl');
    assert.notEqual(main.id, mini.id);
    assert.equal(pool.activeId, main.id);
  } finally { await pool.stopAll(); }
});

test('Remote retains its host, rejects history mutation and does not reuse an attached empty session', async () => {
  const f = fixture({ idleLimit: () => 0 });
  try {
    const host = await f.open('remote-workspace');
    host.remoteAttached = true;
    const next = await f.open('remote-workspace');
    assert.notEqual(host.id, next.id);
    host.messages = [{ role: 'assistant', content: 'Saved', stopReason: 'stop' }];
    host.touched = 0;
    await f.pool.recycle();
    assert.equal(f.transports[0].stopped, false);
    await assert.rejects(f.pool.assertIdle(host), /Unbind Remote/);
    host.remoteAttached = false;
    await f.pool.assertIdle(host);
    await f.pool.recycle();
    assert.equal(f.transports[0].stopped, true);
  } finally { await f.pool.stopAll(); }
});

test('headless Remote preparation creates a new worker without moving local focus or clearing unread sessions', async () => {
  const f = fixture();
  try {
    const active = await f.open();
    f.pool.unreadSessionIds.add(active.state!.sessionId!);
    const remote = await f.pool.prepare('node', 'step', 'remote-project', { STEP_PERMISSION_PRESET: 'ask' });
    assert.notEqual(remote.id, active.id);
    assert.equal(f.pool.activeId, active.id);
    assert.equal(f.pool.unreadSessionIds.has(active.state!.sessionId!), true);
    assert.equal(f.transports[1].startEnv.STEP_PERMISSION_PRESET, 'ask');
    assert.equal(f.transports[1].calls.includes('new_session'), true);
    assert.equal(f.transports[1].calls.includes('prompt'), false);
  } finally { await f.pool.stopAll(); }
});
for (const final of ['recovered', 'exhausted', 'cancelled', 'exit'] as const) {
  test(`native incomplete recovery retains ownership until ${final} settlement`, async () => {
    const { pool, transports, events, open } = fixture();
    try {
      const host = await open();
      host.messages = [{ role: 'user', content: 'Task' }];
      await open();
      const receive = transports[0].receive;
      receive({ type: 'agent_start' });
      receive({ type: 'message_end', message: { role: 'assistant', content: [],
        incomplete: 'no_visible_output', stopReason: 'stop' } });
      receive({ type: 'agent_end' });
      assert.equal(host.busy, true);
      assert.equal(host.runActive, true);
      assert.equal(events.find(event => event.type === 'agent_end')?.desktopRecoveryPending, true);
      assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, 0);
      await pool.read(host);
      assert.equal(host.busy, true, 'An idle snapshot in the recovery gap cannot release run ownership');
      assert.equal(host.messages.at(-1)?.incomplete, 'no_visible_output');
      if (final === 'exit') receive({ type: 'desktop_exit' });
      else {
        if (final === 'cancelled') host.interrupted = true;
        receive({ type: 'agent_start' });
        if (final === 'cancelled') assert.equal(host.interrupted, true, 'A late continuation cannot erase an explicit stop');
        assert.equal(events.filter(event => event.type === 'agent_start').at(-1)?.desktopRecoveryContinuation, true);
        receive({ type: 'message_end', message: { role: 'assistant',
          content: final === 'recovered' ? 'Recovered answer' : [],
          stopReason: final === 'cancelled' ? 'aborted' : 'stop',
          ...(final === 'exhausted' ? { incomplete: 'no_visible_output' } : {}) } });
        receive({ type: 'agent_end' });
        assert.equal(host.busy, true);
        assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, 0);
        receive({ type: 'agent_settled', ...(final === 'exhausted'
          ? { failure: { kind: 'incomplete_turn', reason: 'no_visible_output', message: 'No valid answer' } } : {}) });
        receive({ type: 'agent_settled' });
      }
      assert.equal(host.busy, false);
      assert.equal(host.runActive, false);
      assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, final === 'recovered' ? 1 : 0);
      if (final === 'exhausted') assert.equal(pool.summaries().find(row => row.runtimeId === host.id)?.status, 'failed');
      assert.equal(taskOutcome([{ role: 'assistant', content: [], stopReason: 'stop', incomplete: 'no_visible_output' }]), 'interrupted');
    } finally { await pool.stopAll(); }
  });
}

test('a guard stop on a tool result survives late background delivery without becoming an approval or success', async () => {
  const { pool, open, transports, events } = fixture();
  try {
    const host = await open();
    const receive = transports[0].receive;
    const notify = (lanes: unknown[]) => receive({ type: 'extension_ui_request', method: 'setStatus',
      statusKey: 'desktop-subagents', statusText: JSON.stringify({ version: 1, lanes }) });
    receive({ type: 'agent_start' });
    notify([{ id: 'lane_12345678', status: 'running' }]);
    receive({ type: 'task_stop', reason: 'repeated_tool_calls' });
    receive({ type: 'message_end', message: { role: 'toolResult', toolName: 'run_command', content: 'private', isError: true } });
    receive({ type: 'agent_end' });
    const stop = pool.summaries()[0].guardStop;
    assert.equal(stop?.reason, 'repeated_tool_calls');
    receive({ type: 'agent_settled', failure: { kind: 'guard_stop', reason: 'repeated_tool_calls', message: 'private' } });
    notify([{ id: 'lane_12345678', status: 'settling' }]);
    assert.equal(pool.summaries()[0].status, 'running');
    assert.deepEqual(pool.summaries()[0].guardStop, stop);
    assert.equal(pool.isBusy(host), false);
    notify([]);
    assert.equal(pool.summaries()[0].status, 'interrupted');
    assert.equal(pool.running, false);
    assert.ok(!events.some(event => event.type === 'desktop_task_completed'));
    receive({ type: 'agent_start' });
    assert.equal(pool.summaries()[0].guardStop, undefined);
    receive({ type: 'agent_end' });
    receive({ type: 'agent_settled', failure: { kind: 'guard_stop', reason: 'single_turn_loop' } });
    assert.equal(pool.summaries()[0].guardStop?.reason, 'single_turn_loop');
    assert.notEqual(pool.summaries()[0].guardStop?.id, stop?.id);
  } finally { await pool.stopAll(); }
});

test('restore guard stops only from versioned markers on the active branch until resume', async () => {
  const { pool, open, transports } = fixture();
  try {
    const host = await open();
    const original = transports[0].request.bind(transports[0]);
    const entries = [
      { type: 'custom', id: 'stop', parentId: null, customType: 'step-task-stop', data: { version: 1, reason: 'repeated_tool_calls' } },
      { type: 'custom', id: 'late', parentId: 'stop', customType: 'step-subagent-response', data: { output: 'private' } },
      { type: 'custom', id: 'resume', parentId: 'late', customType: 'step-task-resume', data: { version: 1 } },
      { type: 'custom', id: 'bad', parentId: null, customType: 'step-task-stop', data: { version: 1, reason: 'private' } },
      { type: 'custom', id: 'future', parentId: 'bad', customType: 'step-task-stop', data: { version: 2, reason: 'single_turn_loop' } },
    ];
    let leafId = 'late';
    transports[0].request = async (type, args) => type === 'get_entries' ? { entries, leafId } : original(type, args);
    await pool.read(host);
    assert.deepEqual(pool.summaries()[0].guardStop, { id: 'stop', reason: 'repeated_tool_calls' });
    assert.equal(pool.summaries()[0].status, 'interrupted');
    assert.equal(pool.activityStatus(host), 'idle', 'Display metadata does not change remote admission');
    for (leafId of ['resume', 'future']) {
      await pool.read(host);
      assert.equal(pool.summaries()[0].guardStop, undefined);
      assert.equal(pool.summaries()[0].status, 'idle');
    }
  } finally { await pool.stopAll(); }
});

test('only a verified local retry after the active stop clears a missing native resume marker', async () => {
  let verified = false;
  const { pool, open, transports } = fixture({ messages: async (_, messages) => messages.map(message =>
    verified && message.role === 'user' ? { ...message, desktopGuardRequest: { version: 1, source: 'local-guard-action' } } : message) });
  try {
    const host = await open(), rpc = transports[0];
    const original = rpc.request.bind(rpc);
    const stop = { type: 'custom', customType: 'step-task-stop', data: { version: 1, reason: 'repeated_tool_calls' } };
    const entries = [
      { ...stop, id: 'first', parentId: null },
      { type: 'message', id: 'retry', parentId: 'first', message: { role: 'user', content: 'retry' } },
      { ...stop, id: 'second', parentId: 'retry' },
    ];
    let leafId = 'retry';
    rpc.request = async (type, args) => type === 'get_entries' ? { entries, leafId } : original(type, args);
    await pool.read(host);
    assert.equal(pool.summaries()[0].guardStop?.id, 'first');
    verified = true;
    await pool.read(host);
    assert.equal(pool.summaries()[0].guardStop, undefined);
    for (leafId of ['second', 'first']) {
      await pool.read(host);
      assert.equal(pool.summaries()[0].guardStop?.id, leafId);
    }
  } finally { await pool.stopAll(); }
});

test('dismissing a live guard follows its persisted marker, not a later stop with the same reason', async () => {
  const { pool, open, transports } = fixture();
  try {
    const host = await open(), rpc = transports[0];
    rpc.receive({ type: 'task_stop', reason: 'repeated_tool_calls' });
    const id = pool.summaries()[0].guardStop!.id;
    pool.ignoreGuard(host, id);
    assert.equal(pool.summaries()[0].status, 'idle');
    host.pendingUI.set('approval', { id: 'approval', type: 'extension_ui_request', method: 'confirm' });
    assert.equal(pool.summaries()[0].status, 'waiting');
    host.pendingUI.clear();
    host.backgroundActive = true;
    assert.equal(pool.summaries()[0].status, 'running');
    host.backgroundActive = false;
    const original = rpc.request.bind(rpc);
    const entries = [
      { type: 'message', id: 'call', parentId: null, message: { role: 'assistant', content: [{ type: 'toolCall', name: 'read' }] } },
      { type: 'custom', id: 'saved', parentId: 'call', customType: 'step-task-stop', data: { version: 1, reason: 'repeated_tool_calls' } },
      { type: 'custom', id: 'resume', parentId: 'saved', customType: 'step-task-resume', data: { version: 1 } },
      { type: 'custom', id: 'again', parentId: 'resume', customType: 'step-task-stop', data: { version: 1, reason: 'repeated_tool_calls' } },
    ];
    let leafId = 'saved';
    rpc.request = async (type, args) => type === 'get_entries' ? { entries, leafId } : original(type, args);
    await pool.read(host);
    await pool.read(host);
    assert.equal(pool.summaries()[0].guardStop, undefined);
    assert.equal(pool.summaries()[0].status, 'idle');
    leafId = 'again';
    await pool.read(host);
    assert.deepEqual(pool.summaries()[0].guardStop, { id: 'again', reason: 'repeated_tool_calls', toolIndex: 0 });
    assert.throws(() => pool.ignoreGuard(host, id), /Stop changed/);
  } finally { await pool.stopAll(); }
});

test('side questions block only guard recovery until completion, cancellation or error, without replay', async () => {
  const { pool, open, transports } = fixture();
  try {
    const host = await open(), rpc = transports[0];
    const original = rpc.request.bind(rpc);
    rpc.request = async (type, args) => type === 'get_state'
      ? { ...await original(type), isCompacting: false, pendingMessageCount: 0 } : original(type, args);
    const btw = new BtwRequests(pool, () => {});
    host.messages = [{ role: 'assistant', content: [{ type: 'toolCall', name: 'desktop_session_attachments',
      arguments: { messageId: 'private-data' } }] }];
    rpc.receive({ type: 'task_stop', reason: 'repeated_tool_calls' });
    const stop = host.guardStop!;
    const resume = () => pool.resumeGuard(host, stop.id, true, () => true, () => {}, false);
    for (const kind of ['done', 'cancelled', 'error']) {
      const input = { runtimeId: host.id, sessionId: rpc.sessionId, scopeId: 'side', requestId: kind, question: 'why?' };
      await btw.ask(input);
      const summary = pool.summaries()[0];
      assert.equal(summary.status, 'interrupted');
      assert.deepEqual(summary.guardStop, { ...stop, sideQuestionActive: true });
      await assert.rejects(resume(), /guard:side-question/);
      if (kind === 'cancelled') await btw.cancel(input);
      else btw.event(host, { ...input, kind, text: 'answer' });
      assert.equal(host.guardStop, stop);
      assert.equal(pool.summaries()[0].guardStop?.sideQuestionActive, undefined);
      assert.ok(!rpc.calls.includes('prompt'));
    }
    await resume();
    assert.equal(rpc.calls.filter(type => type === 'prompt').length, 1);
    assert.match(host.guardInput!.text, /desktop_session_attachments.*\{\}.*\{"operation":"list"\}.*"export"/);
    assert.match(guardPrompt('repeated_tool_calls', true, host.messages[0]), /最近一组原图只传 \{\}.*\{"operation":"list"\}/);
    assert.doesNotMatch(host.guardInput!.text, /private-data/);
    assert.doesNotMatch(guardPrompt('repeated_tool_calls', false, { ...host.messages[0], desktopImported: true }), /desktop_session_attachments/);
    assert.doesNotMatch(guardPrompt('single_turn_loop', false, host.messages[0]), /desktop_session_attachments/);
  } finally { await pool.stopAll(); }
});

test('guard recovery verifies selection and local idle state through dispatch, never queues or retries an uncertain send', async () => {
  let selected = true;
  const { pool, open, transports } = fixture();
  try {
    const host = await open(), rpc = transports[0];
    const original = rpc.request.bind(rpc);
    const prompts: Record<string, unknown>[] = [];
    rpc.request = async (type, args) => {
      if (type === 'get_state') return { ...await original(type), isCompacting: false, pendingMessageCount: 0 };
      if (type === 'prompt') { prompts.push(args!); throw new Error('lost acknowledgement'); }
      return original(type, args);
    };
    rpc.receive({ type: 'task_stop', reason: 'repeated_reasoning_no_progress' });
    const id = host.guardStop!.id;
    let dispatched = 0;
    const resume = (token = id) => pool.resumeGuard(host, token, true, () => selected, () => { dispatched++; }, false);
    await assert.rejects(resume('wrong'));
    for (const flag of ['queued', 'busy', 'runActive', 'remoteAttached', 'stopping', 'backgroundActive', 'btwActive'] as const) {
      host[flag] = true;
      await assert.rejects(resume());
      host[flag] = false;
    }
    host.pendingUI.set('approval', { id: 'approval', type: 'extension_ui_request', method: 'confirm' });
    await assert.rejects(resume());
    host.pendingUI.clear();
    host.launch!.reviewArmed = true;
    await assert.rejects(resume());
    host.launch!.reviewArmed = false;
    const stale = resume();
    selected = false;
    await assert.rejects(stale);
    selected = true;
    assert.equal(prompts.length, 0);
    const first = resume();
    await assert.rejects(resume());
    assert.deepEqual(await first, { unconfirmed: true });
    await assert.rejects(resume());
    assert.equal(dispatched, 1);
    assert.equal(prompts.length, 1);
    assert.match(String(prompts[0].message), /反复推理.*保留已完成的工作.*授权范围/);
    assert.deepEqual(Object.keys(prompts[0]), ['message']);
    assert.equal(pool.summaries()[0].guardStop?.unconfirmed, true);
    assert.equal(host.mutating, false);
    assert.equal(host.submissions, 0);
    pool.ignoreGuard(host, id);
    assert.equal(pool.summaries()[0].guardStop, undefined);
  } finally { await pool.stopAll(); }
});

test('live background lanes retain their host without blocking foreground messages', async () => {
  const { pool, open, transports, events } = fixture({ idleLimit: () => 0 });
  try {
    const host = await open();
    host.messages = [{ role: 'assistant', content: 'Delegated', stopReason: 'stop' }];
    const notify = (lanes: unknown[]) => transports[0].receive({ type: 'extension_ui_request',
      method: 'setStatus', statusKey: 'desktop-subagents', statusText: JSON.stringify({ version: 1, lanes }) });
    notify([{ id: 'lane_12345678', status: 'running' }]);
    assert.deepEqual(host.backgroundLanes, [{ id: 'lane_12345678', status: 'running' }]);
    assert.deepEqual(pool.summaries()[0].background, { status: 'known', lanes: [{ id: 'lane_12345678', status: 'running' }] });
    assert.equal(pool.summaries()[0].backgroundCount, 1);
    transports[0].receive({ type: 'agent_start' });
    transports[0].receive({ type: 'agent_end', messages: host.messages });
    assert.equal(pool.isBusy(host), false, 'The parent can accept another prompt');
    assert.equal(pool.running, true, 'Billing/config changes still have a live owner');
    assert.equal(pool.summaries()[0].status, 'running');
    assert.equal(quitReasons(pool, false).runningTasks, 1);
    await assert.rejects(pool.assertIdle(host), /background/i);
    await assert.rejects(pool.assertAllIdle({ stopHost: false }), /background/i);
    await assert.rejects(pool.refresh(host, 'node', 'step', {}), /background/i);
    assert.ok(!events.some(event => event.type === 'desktop_task_completed'));
    assert.ok(!events.some(event => event.statusKey === 'desktop-subagents'));
    await open();
    host.touched = 0;
    await pool.recycle();
    assert.equal(transports[0].stopped, false);
    notify([{ id: 'lane_12345678', status: 'settling' }]);
    assert.equal(pool.running, true, 'Final notification delivery retains the host too');
    notify([]);
    assert.deepEqual(pool.summaries().find(runtime => runtime.runtimeId === host.id)?.background, { status: 'known', lanes: [] });
    assert.equal(pool.summaries().find(runtime => runtime.runtimeId === host.id)?.backgroundCount, 0);
    await new Promise(resolve => setImmediate(resolve));
    await pool.recycle();
    assert.equal(transports[0].stopped, true);
  } finally { await pool.stopAll(); }
});

test('historical lanes and stale transports cannot revive live background ownership', async () => {
  const { pool, open, transports } = fixture();
  try {
    const host = await open();
    host.messages = [{ role: 'custom', customType: 'agent-notification', content: '',
      details: { agentId: 'lane_12345678', event: 'background_progress', status: 'running' } }];
    assert.equal(pool.running, false);
    const receive = transports[0].receive;
    receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'desktop-subagents',
      statusText: '{invalid' });
    assert.equal(pool.running, true, 'Unknown live state fails closed');
    receive({ type: 'desktop_exit' });
    assert.equal(host.backgroundLanes, undefined);
    assert.deepEqual(pool.summaries()[0].background, { status: 'unavailable' });
    assert.equal(pool.summaries()[0].backgroundCount, undefined);
    receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'desktop-subagents',
      statusText: JSON.stringify({ version: 1, lanes: [{ id: 'lane_12345678', status: 'running' }] }) });
    assert.equal(pool.running, false);
    assert.equal(quitReasons(pool, false).runningTasks, 0);
  } finally { await pool.stopAll(); }
});

test('idle guard rechecks a background lane starting while its RPC read is pending', async () => {
  const { pool, open, transports } = fixture();
  try {
    const host = await open();
    const original = transports[0].request.bind(transports[0]);
    transports[0].request = async (type, args) => {
      if (type === 'get_state') transports[0].receive({ type: 'extension_ui_request', method: 'setStatus',
        statusKey: 'desktop-subagents', statusText: JSON.stringify({
          version: 1, lanes: [{ id: 'lane_12345678', status: 'running' }],
        }) });
      return original(type, args);
    };
    await assert.rejects(pool.assertIdle(host), /background/i);
    assert.equal(transports[0].stopped, false);
  } finally { await pool.stopAll(); }
});

test('background notification handoff retains the host before the parent emits agent_start', async () => {
  const { pool, open, transports } = fixture({ idleLimit: () => 0 });
  try {
    const host = await open();
    host.messages = [{ role: 'user', content: 'saved' }];
    await open();
    transports[0].receive({ type: 'extension_ui_request', method: 'setStatus',
      statusKey: 'desktop-subagents', statusText: JSON.stringify({ version: 1, lanes: [], parentActive: true }) });
    assert.equal(host.backgroundActive, false);
    assert.equal(pool.running, true);
    await assert.rejects(pool.assertIdle(host), /Stop/);
    await pool.recycle();
    assert.equal(transports[0].stopped, false);
    // Pre-prompt cancellation may settle without starting a model turn.
    transports[0].receive({ type: 'agent_settled' });
    assert.equal(pool.running, false);
    await pool.recycle();
    assert.equal(transports[0].stopped, true);
  } finally { await pool.stopAll(); }
});

test('startup diagnostics separate process, restoration, snapshot, model and plugin phases without session content', async () => {
  const progress: RuntimeStartupDiagnostic[] = [];
  const { pool, open, events } = fixture({ startup: diagnostic => progress.push(diagnostic) });
  try {
    const worker = await open();
    const timing = worker.startupTiming!;
    assert.deepEqual(Object.keys(timing).sort(),
      ['modelRestoreMs', 'pluginAttachMs', 'processReadyMs', 'sessionRestoreMs', 'snapshotMs', 'totalMs']);
    assert.ok(Object.values(timing).every(value => Number.isFinite(value) && value >= 0));
    assert.equal(typeof timing.pluginAttachMs, 'number');
    assert.ok(timing.pluginAttachMs !== undefined);
    assert.ok(Math.abs(timing.totalMs - timing.processReadyMs - timing.sessionRestoreMs - timing.snapshotMs - timing.modelRestoreMs - timing.pluginAttachMs) < .001);
    assert.deepEqual(progress.map(({ phase, status }) => `${phase}:${status}`),
      ['launch:starting', 'process:starting', 'session:starting', 'snapshot:starting', 'model:starting', 'plugins:starting', 'plugins:ready']);
    assert.ok(progress.every(sample => sample.runtimeId === worker.id && sample.elapsedMs >= sample.phaseMs && sample.phaseMs >= 0));
    assert.ok(!events.some(event => 'phaseMs' in event), 'Startup diagnostics stay in the main process');
    pool.activate(worker);
    assert.equal(worker.startupTiming, timing, 'Resident activation does not claim a new cold startup');
    assert.equal(progress.length, 7);
  } finally { await pool.stopAll(); }
});

for (const outcome of ['resolved', 'rejected', 'replaced'] as const) {
  test(`asynchronous plugin timing remains nonblocking and handles ${outcome} attachment`, { timeout: 5000 }, async () => {
    let resolveAttachment!: () => void, rejectAttachment!: (error: Error) => void;
    const attachment = new Promise<void>((resolve, reject) => {
      resolveAttachment = resolve; rejectAttachment = reject;
    });
    const progress: RuntimeStartupDiagnostic[] = [];
    const f = fixture({
      initializeModel: async worker => {
        const startup: RuntimeStartup = { protocol: 1, runtimeId: worker.id, sessionId: worker.state!.sessionId!,
          startupEpoch: randomUUID(), configurationRevision: randomUUID(), catalogRevision: 1,
          targetBound: true, modelReady: false, cleanupConfirmed: true, discovery: 'ready', tools: [], coreReadyAt: 1 };
        worker.startup = startup;
        worker.startupConfigurationRevision = startup.configurationRevision;
        const transport = f.transports[0], request = transport.request.bind(transport);
        transport.request = async (type, args) => type === 'desktop_startup'
          ? { ...startup, modelReady: true } : request(type, args);
      },
      pluginsReady: () => attachment,
      startup: diagnostic => progress.push(diagnostic),
    });
    try {
      const worker = await f.open();
      const pending = worker.startupTiming!;
      assert.equal(worker.startup?.modelReady, true);
      assert.equal(pending.pluginAttachMs, undefined, 'Pending attachment is not reported as zero or complete');
      assert.equal(progress.at(-1)?.phase, 'model');
      assert.equal(progress.at(-1)?.status, 'ready');
      if (outcome === 'replaced') worker.startup = { ...worker.startup!, startupEpoch: randomUUID() };
      if (outcome === 'rejected') rejectAttachment(new Error('private-attachment-error'));
      else resolveAttachment();
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(worker.status, 'connected', 'Background attachment does not undo authoritative session readiness');
      if (outcome === 'resolved') {
        const timing = worker.startupTiming!;
        assert.ok(timing.pluginAttachMs !== undefined && timing.pluginAttachMs >= 0);
        assert.ok(Math.abs(timing.totalMs - timing.processReadyMs - timing.sessionRestoreMs
          - timing.snapshotMs - timing.modelRestoreMs - timing.pluginAttachMs) < .001);
        assert.equal(progress.at(-1)?.phase, 'plugins');
        assert.equal(progress.at(-1)?.status, 'ready');
      } else {
        assert.equal(worker.startupTiming, pending, 'Failure or superseded epochs cannot publish completed timing');
        assert.equal(progress.at(-1)?.status, outcome === 'rejected' ? 'failed' : 'ready');
        assert.ok(!progress.some(item => item.phase === 'plugins' && item.status === 'ready'));
      }
      assert.doesNotMatch(JSON.stringify(progress), /private-attachment-error/);
    } finally {
      resolveAttachment();
      await f.pool.stopAll();
    }
  });
}

for (const phase of ['launch', 'process', 'session', 'snapshot', 'model', 'plugins'] as const) {
  test(`failed ${phase} startup preserves bounded diagnostics and clears its pending approvals`, async () => {
    const progress: RuntimeStartupDiagnostic[] = [];
    const original = new Error('private-error-content');
    let worker!: SessionRuntime, transport!: Transport, observedBeforeDisposal = false;
    const fail = () => {
      transport.receive({ type: 'extension_ui_request', method: 'confirm', id: 'private-request',
        message: 'private-message', timeout: 60000 });
      throw original;
    };
    const pool = new SessionRuntimes(() => {}, receive => {
      transport = new Transport(receive, 'private-session');
      const request = transport.request.bind(transport);
      transport.request = async (type, args) => {
        if (type === { launch: '', process: 'get_state', session: 'switch_session', snapshot: 'get_available_models', model: '', plugins: '' }[phase])
          fail();
        return request(type, args);
      };
      return transport;
    }, {
      launch: current => { worker = current; if (phase === 'launch') fail(); return { env: {}, args: [] }; },
      initializeModel: async () => { if (phase === 'model') fail(); },
      pluginsReady: async () => { if (phase === 'plugins') fail(); },
      startup: diagnostic => {
        progress.push(diagnostic);
        if (diagnostic.status === 'failed') observedBeforeDisposal = pool.workers.has(diagnostic.runtimeId);
      },
    });
    try {
      await assert.rejects(pool.open('node', 'private-entry', 'private-workspace',
        { API_KEY: 'private-credential' }, 'private-session.jsonl'), error => error === original);
      assert.equal(observedBeforeDisposal, true);
      assert.equal(progress.at(-1)?.phase, phase);
      assert.equal(progress.at(-1)?.status, 'failed');
      assert.ok(!progress.some(sample => sample.status === 'ready'));
      assert.doesNotMatch(JSON.stringify(progress), /private-/);
      assert.deepEqual(Object.keys(progress.at(-1)!).sort(), ['elapsedMs', 'phase', 'phaseMs', 'pid', 'runtimeId', 'status']);
      assert.equal(pool.workers.size, 0);
      assert.equal(worker.pendingUI.size, 0);
      assert.equal(worker.uiTimers.size, 0);
      assert.equal(transport.stopped, true);
    } finally { await pool.stopAll(); }
  });
}

for (const phase of ['snapshot', 'model'] as const) {
  test(`failed ${phase} startup and shutdown retain cleanup ownership without incomplete recovery activity`, async () => {
    const events: RuntimeEvent[] = [];
    const startupError = new Error('restoration failed'), stopError = new Error('termination failed');
    let worker!: SessionRuntime, transport!: Transport, failStop = true, attempts = 0, disposed = 0;
    const fail = () => {
      transport.receive({ type: 'agent_start' });
      transport.receive({ type: 'message_end', message: { role: 'assistant', content: [],
        incomplete: 'no_visible_output', stopReason: 'stop' } });
      transport.receive({ type: 'agent_end' });
      transport.receive({ type: 'auto_compaction_start' });
      transport.receive({ type: 'extension_ui_request', method: 'confirm', id: 'startup-request',
        message: 'Confirm', timeout: 60000 });
      worker.state = { ...worker.state!, pendingMessageCount: 1 };
      worker.backgroundActive = true;
      worker.backgroundLanes = [{ id: 'lane_12345678', status: 'running' }];
      throw startupError;
    };
    const pool = new SessionRuntimes(event => events.push(event), receive => {
      transport = new Transport(receive, 'startup-session');
      const request = transport.request.bind(transport), stop = transport.stop.bind(transport);
      transport.request = async (type, args) => {
        if (phase === 'snapshot' && type === 'get_available_models') fail();
        return request(type, args);
      };
      transport.stop = async () => {
        attempts++;
        if (failStop) throw stopError;
        await stop();
      };
      return transport;
    }, {
      launch: current => { worker = current; return { env: {}, args: [] }; },
      initializeModel: async () => { if (phase === 'model') fail(); },
      dispose: () => { disposed++; },
    });
    try {
      await assert.rejects(pool.open('node', 'step', 'workspace', {}), error => error === stopError);
      assert.equal(pool.workers.get(worker.id), worker);
      assert.equal(worker.rpc, transport);
      assert.equal(worker.status, 'disconnected');
      assert.equal(worker.busy, false);
      assert.equal(worker.runActive, false);
      assert.equal(worker.failed, true);
      assert.equal(worker.state?.isStreaming, false);
      assert.equal(worker.state?.isCompacting, false);
      assert.equal(worker.state?.pendingMessageCount, 0);
      assert.equal(worker.backgroundActive, false);
      assert.equal(worker.backgroundLanes, undefined);
      assert.equal(worker.pendingUI.size, 0);
      assert.equal(worker.uiTimers.size, 0);
      assert.equal(disposed, 1);
      assert.equal(pool.activeId, undefined);
      assert.equal(pool.running, false);
      await pool.assertAllIdle();
      const revision = worker.revision;
      transport.receive({ type: 'agent_settled' });
      transport.receive({ type: 'agent_start' });
      assert.equal(worker.revision, revision, 'Late recovery cannot revive a failed startup');
      assert.equal(pool.running, false);
      assert.ok(!events.some(event => event.type === 'desktop_task_completed'));
      assert.equal(attempts, 1, 'Only explicit cleanup retries termination');
      failStop = false;
      await pool.stopAll();
      assert.equal(attempts, 2);
      assert.equal(transport.stopped, true);
      assert.equal(pool.workers.size, 0);
    } finally {
      failStop = false;
      await pool.stopAll();
    }
  });
}

for (const replacement of ['worker', 'transport'] as const) {
  test(`failed startup cleanup cannot overwrite a newer ${replacement} owner`, async () => {
    let worker!: SessionRuntime, transport!: Transport, entered!: () => void, release!: () => void;
    const stopping = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const stopError = new Error('termination failed');
    const pool = new SessionRuntimes(() => {}, receive => {
      transport = new Transport(receive, 'startup-session');
      transport.stop = async () => { entered(); await gate; throw stopError; };
      return transport;
    }, {
      launch: current => { worker = current; return { env: {}, args: [] }; },
      initializeModel: async () => { throw new Error('restoration failed'); },
    });
    const opening = pool.open('node', 'step', 'workspace', {});
    const rejected = assert.rejects(opening, error => error === stopError);
    try {
      await stopping;
      const nextTransport = new Transport(() => {}, 'replacement-session');
      const next = replacement === 'worker' ? { ...worker } : worker;
      next.rpc = nextTransport;
      next.status = 'connected';
      next.busy = true;
      next.runActive = true;
      next.failed = false;
      pool.workers.set(worker.id, next);
      release();
      await rejected;
      assert.equal(pool.workers.get(worker.id), next);
      assert.equal(next.rpc, nextTransport);
      assert.equal(next.status, 'connected');
      assert.equal(next.busy, true);
      assert.equal(next.runActive, true);
      assert.equal(next.failed, false);
    } finally {
      release();
      await Promise.allSettled([opening, rejected]);
      transport.stop = async () => { transport.stopped = true; };
      await transport.stop();
      await pool.stopAll();
    }
  });
}

test('a failed diagnostic observer cannot fail or retain a healthy runtime', async () => {
  const { pool, open, transports } = fixture({ startup: () => { throw new Error('sink failed'); } });
  try {
    const worker = await open();
    assert.equal(pool.active, worker);
    assert.equal(worker.status, 'connected');
  } finally { await pool.stopAll(); }
  assert.equal(transports[0].stopped, true);
});

for (const phase of ['process', 'session', 'snapshot', 'model', 'plugins'] as const) {
  test(`stopping during ${phase} startup cannot activate a disposed worker`, async () => {
    let reached!: () => void, release!: () => void;
    const pending = new Promise<void>(resolve => { reached = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const hold = async () => { reached(); await gate; };
    const transports: Transport[] = [];
    let disposed = 0;
    const pool = new SessionRuntimes(() => {}, receive => {
      const transport = new Transport(receive, 'startup-session');
      const request = transport.request.bind(transport);
      transport.request = async (type, args) => {
        if (type === { process: 'get_state', session: 'new_session', snapshot: 'get_entries', model: '', plugins: '' }[phase])
          await hold();
        return request(type, args);
      };
      transports.push(transport);
      return transport;
    }, { initializeModel: phase === 'model' ? hold : undefined,
      pluginsReady: phase === 'plugins' ? hold : undefined, dispose: () => { disposed++; } });
    const opening = pool.open('node', 'step', 'workspace', {});
    const rejected = assert.rejects(opening, /stopped during startup/);
    try {
      await pending;
      await pool.stopAll();
      release();
      await rejected;
      assert.equal(pool.activeId, undefined);
      assert.equal(pool.workers.size, 0);
      assert.equal(disposed, 1, 'Startup cleanup does not dispose the stopped worker twice');
      assert.equal(transports[0].stopped, true);
      if (phase === 'process') assert.ok(!transports[0].calls.includes('new_session'));
    } finally {
      release();
      await Promise.allSettled([opening, rejected]);
      await pool.stopAll();
    }
  });
}

test('closing during empty-worker model refresh cannot reactivate the removed session', async () => {
  let reached!: () => void, release!: () => void, count = 0;
  const pending = new Promise<void>(resolve => { reached = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { pool, open } = fixture({ initializeModel: async () => {
    if (++count > 1) { reached(); await gate; }
  } });
  await open('workspace');
  const opening = open('workspace');
  const rejected = assert.rejects(opening, /stopped during startup/);
  try {
    await pending;
    await pool.stopAll();
    release();
    await rejected;
    assert.equal(pool.activeId, undefined);
    assert.equal(pool.workers.size, 0);
  } finally {
    release();
    await Promise.allSettled([opening, rejected]);
    await pool.stopAll();
  }
});

test('failed removal retains a disconnected cleanup handle without retrying or reactivating it', async () => {
  const { pool, open, transports } = fixture();
  const worker = await open();
  const stop = transports[0].stop.bind(transports[0]);
  const error = new Error('termination failed');
  let attempts = 0;
  transports[0].stop = async () => { attempts++; throw error; };
  worker.backgroundActive = true;
  try {
    await assert.rejects(pool.remove(worker), failure => failure === error);
    assert.equal(pool.workers.get(worker.id), worker);
    assert.equal(pool.activeId, undefined);
    assert.equal(worker.status, 'disconnected');
    assert.equal(pool.running, false);
    assert.equal(attempts, 1, 'Only an explicit cleanup may retry termination');
    const next = await open(worker.cwd);
    assert.notEqual(next, worker, 'A failed transport cannot be reused');
    assert.equal(pool.active, next);
    transports[0].stop = stop;
    await pool.stopAll();
    assert.equal(pool.workers.size, 0);
    assert.equal(transports[0].stopped, true);
  } finally {
    transports[0].stop = stop;
    await pool.stopAll();
  }
});

test('failed stopAll retains only failed transports for explicit cleanup without reviving activity', async () => {
  const { pool, open, transports } = fixture();
  const host = await open();
  await open();
  host.backgroundActive = true;
  const stop = transports[0].stop.bind(transports[0]);
  const error = new Error('termination failed');
  transports[0].stop = async () => { throw error; };
  try {
    await assert.rejects(pool.stopAll(), failure => failure === error);
    assert.deepEqual([...pool.workers.keys()], [host.id]);
    assert.equal(pool.activeId, undefined);
    assert.equal(host.status, 'disconnected');
    assert.equal(pool.running, false);
    assert.equal(transports[1].stopped, true, 'A failed peer does not prevent other stops');
    transports[0].stop = stop;
    await pool.stopAll();
    assert.equal(pool.workers.size, 0);
    assert.equal(transports[0].stopped, true);
  } finally {
    transports[0].stop = stop;
    await pool.stopAll();
  }
});

test('idle retention grows within its cap, shrinks under pressure and still expires old sessions', async () => {
  let limit = 4;
  const { pool, open } = fixture({ idleLimit: () => limit });
  try {
    const workers = [];
    for (let index = 0; index < 6; index++) {
      const worker = await open();
      worker.messages = [{ role: 'user', content: 'saved' }];
      worker.touched = Date.now() - (6 - index) * 100;
      workers.push(worker);
    }
    await pool.recycle();
    assert.equal(pool.workers.size, 5, 'Four idle sessions plus the active session');
    assert.equal(pool.workers.has(workers[0].id), false);
    limit = 2;
    await pool.recycle();
    assert.equal(pool.workers.size, 3);
    assert.equal(pool.active, workers[5]);
    workers[3].touched = Date.now() - 6 * 60000;
    limit = 100;
    await pool.recycle();
    assert.equal(pool.workers.has(workers[3].id), false, 'More headroom does not override expiry');
  } finally { await pool.stopAll(); }
});

test('live background commands keep only their owner resident without making the session busy', async () => {
  const { pool, open, transports } = fixture({ idleLimit: () => 0, backgroundCommandsAvailable: () => true });
  try {
    const owner = await open('shared-project');
    owner.messages = [{ role: 'user', content: 'start a server' }];
    const other = await open('shared-project');
    other.messages = [{ role: 'user', content: 'unrelated session' }];
    const active = await open('shared-project');
    let count = 1;
    for (const [index, transport] of transports.entries()) {
      const request = transport.request.bind(transport);
      transport.request = async (type, args) => ({
        ...await request(type, args), desktopBackgroundCommands: { version: 1, count: index === 0 ? count : 0 },
      });
    }
    owner.touched -= 6 * 60000;
    await pool.recycle();
    assert.equal(transports[1].stopped, true);
    assert.equal(transports[0].stopped, false);
    assert.equal(pool.isBusy(owner), false);
    await pool.assertIdle(owner);
    await assert.rejects(pool.assertIdle(owner, { stopHost: true }), BackgroundCommandsRunningError);
    await assert.rejects(pool.assertBackgroundCommandsMayStop(owner), BackgroundCommandsRunningError);
    await pool.assertIdle(owner, { stopHost: true, allowStoppingBackgroundCommands: true });
    pool.activate(owner);
    pool.activate(active);
    count = 0;
    await pool.recycle();
    assert.equal(transports[0].stopped, true);
  } finally { await pool.stopAll(); }
});

test('provider preflight does not queue a host change while a capable runtime can still launch commands', async () => {
  let capable = false;
  const { pool, open, transports } = fixture({ backgroundCommandsAvailable: () => capable });
  try {
    const worker = await open();
    const transport = transports[0];
    let isStreaming = true;
    transport.request = async () => ({
      sessionId: transport.sessionId, isStreaming, desktopBackgroundCommands: { version: 1, count: 0 },
    });
    await pool.assertBackgroundCommandsMayStop(worker);
    capable = true;
    await assert.rejects(pool.assertBackgroundCommandsMayStop(worker), /Wait for the current session task/);
    isStreaming = false;
    await pool.assertBackgroundCommandsMayStop(worker);
  } finally { await pool.stopAll(); }
});

test('recycling requires a current, valid zero command count from the owning session', async () => {
  const { pool, open, transports } = fixture({ idleLimit: () => 0, backgroundCommandsAvailable: () => true });
  try {
    const owner = await open();
    owner.messages = [{ role: 'user', content: 'saved' }];
    const another = await open();
    const transport = transports[0];
    const base = { sessionId: transport.sessionId, isStreaming: false };
    for (const reply of [
      base,
      { ...base, desktopBackgroundCommands: { version: 2, count: 0 } },
      { ...base, desktopBackgroundCommands: { version: 1, count: -1 } },
      { ...base, sessionId: another.state!.sessionId, desktopBackgroundCommands: { version: 1, count: 0 } },
    ]) {
      transport.request = async () => reply;
      await pool.recycle();
      assert.equal(transport.stopped, false);
      await assert.rejects(pool.assertIdle(owner, { stopHost: true }), /Cannot verify background commands/);
    }
    transport.request = async () => { throw new Error('timed out'); };
    await pool.recycle();
    assert.equal(transport.stopped, false);
    const zero = { ...base, desktopBackgroundCommands: { version: 1, count: 0 } };
    transport.request = async () => {
      transport.receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'fixture-metadata', statusText: 'changed' });
      return zero;
    };
    await pool.recycle();
    assert.equal(transport.stopped, false);
    await assert.rejects(pool.assertIdle(owner, { stopHost: true }), /Cannot verify background commands/);
    transport.request = async () => zero;
    await pool.recycle();
    assert.equal(transport.stopped, true);
  } finally { await pool.stopAll(); }
});

test('a restart approval is usable only for the same verified command state on the same worker', async () => {
  const { pool, open, transports } = fixture({ backgroundCommandsAvailable: () => true });
  try {
    const worker = await open();
    const rpc = transports[0];
    const base = { sessionId: rpc.sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
    const live = { ...base, desktopBackgroundCommands: { version: 1, count: 1 } };
    rpc.request = async () => live;
    await assert.rejects(pool.assertIdle(worker, { stopHost: true, verifyState: true }),
      error => error instanceof BackgroundCommandsRunningError && error.count === 1);
    const approval = { ...runtimeUpdateTarget(worker), revision: worker.revision, count: 1 };
    await pool.assertConfirmedRestartIdle(approval);
    await assert.rejects(pool.assertIdle(worker, { stopHost: true }), BackgroundCommandsRunningError,
      'An approval is never used by another maintenance operation');

    for (const count of [0, 2]) {
      rpc.request = async () => ({ ...live, desktopBackgroundCommands: { version: 1, count } });
      await assert.rejects(pool.assertConfirmedRestartIdle(approval), /restart-state-changed/);
    }
    for (const state of [base, { ...live, sessionId: 'other-session' }, { ...live, pendingMessageCount: undefined }]) {
      rpc.request = async () => state;
      await assert.rejects(pool.assertConfirmedRestartIdle(approval), /restart-state-unknown/);
    }
    rpc.request = async () => { throw new Error('timed out'); };
    await assert.rejects(pool.assertConfirmedRestartIdle(approval), /restart-state-unknown/);
    rpc.request = async () => ({ ...live, isStreaming: true });
    await assert.rejects(pool.assertConfirmedRestartIdle(approval), /Stop this session task first/);
    rpc.request = async () => live;
    worker.queued = true;
    await assert.rejects(pool.assertConfirmedRestartIdle(approval), /pending messages/);
    worker.queued = false;
    worker.remoteAttached = true;
    await assert.rejects(pool.assertConfirmedRestartIdle(approval), /Unbind Remote/);
    await pool.assertConfirmedRestartIdle(approval, true);
    worker.remoteAttached = false;
    await assert.rejects(pool.refresh(worker, 'node', 'step', {}, { manualRestart: { approval, validate() {
      throw new Error('Origin window changed');
    } } }), /Origin window changed/);
    const peer = await open();
    const oldTransport = worker.rpc;
    worker.rpc = peer.rpc;
    await assert.rejects(pool.assertConfirmedRestartIdle(approval), /restart-state-changed/);
    worker.rpc = oldTransport;
    assert.equal(rpc.stopped, false);
    assert.equal(transports[1].stopped, false);
  } finally { await pool.stopAll(); }
});

test('a positive count from an older revision cannot trigger a restart confirmation', async () => {
  const { pool, open, transports } = fixture({ backgroundCommandsAvailable: () => true });
  try {
    const worker = await open();
    const rpc = transports[0];
    const approval = { ...runtimeUpdateTarget(worker), revision: worker.revision, count: 1 };
    rpc.request = async () => {
      rpc.receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'fixture-revision' });
      return { sessionId: rpc.sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0,
        desktopBackgroundCommands: { version: 1, count: 1 } };
    };
    await assert.rejects(pool.assertIdle(worker, { stopHost: true }),
      error => error instanceof BackgroundCommandStateError && !(error instanceof BackgroundCommandsRunningError));
    await assert.rejects(pool.assertConfirmedRestartIdle(approval), /restart-state-changed/);
    assert.equal(rpc.stopped, false);
  } finally { await pool.stopAll(); }
});

test('Moved-session Cron isolation survives provider-driven transport refresh', async () => {
  const transports: Transport[] = [];
  const pool = new SessionRuntimes(() => {}, receive => {
    const transport = new Transport(receive, 'moved');
    transports.push(transport);
    return transport;
  });
  try {
    const worker = await pool.prepare('node', 'step', 'project',
      { DESKTOP_CRON_SCOPE_DIR: 'desktop-owned-bindings' }, 'moved.jsonl');
    assert.equal(transports[0].startEnv.DESKTOP_CRON_SCOPE_DIR, 'desktop-owned-bindings');
    await pool.refresh(worker, 'node', 'step', {});
    assert.equal(transports[1].startEnv.DESKTOP_CRON_SCOPE_DIR, 'desktop-owned-bindings');
    assert.equal(worker.state?.sessionId, 'moved');
  } finally { await pool.stopAll(); }
});

test('native extension dialogs cannot impersonate Desktop project-trust confirmations', async () => {
  const { pool, transports, events, open } = fixture();
  try {
    const worker = await open();
    transports[0].receive({ type: 'extension_ui_request', method: 'confirm', id: 'native-confirm',
      title: 'Native tool', projectTrust: { cwd: 'another-project' }, message: 'not a Desktop authorization' });
    assert.equal(worker.pendingUI.get('native-confirm')?.projectTrust, undefined);
    assert.equal(events.find(event => event.id === 'native-confirm')?.projectTrust, undefined);
    pool.respondToRequest(worker, { id: 'native-confirm', confirmed: false });
    assert.deepEqual(transports[0].answers, [{ id: 'native-confirm', confirmed: false }]);
  } finally { await pool.stopAll(); }
});

for (const durable of [true, false]) {
  test(`Cron ${durable ? 'durable' : 'session'} host survives idle and count-based recycling until native release`, async () => {
    const { pool, transports, events, open } = fixture();
    try {
      const host = await open();
      host.messages = [{ role: 'user', content: 'schedule' }];
      host.touched = 0;
      const notify = (jobs: any[]) => transports[0].receive({ type: 'extension_ui_request',
        method: 'setStatus', statusKey: 'desktop-cron', statusText: JSON.stringify({ version: 1, status: 'ready', jobs }) });
      notify([{ id: 'scheduled', recurring: true, durable, nextFireAt: 0, autoExpireAt: 1 }]);
      for (let i = 0; i < 4; i++) {
        const other = await open();
        other.messages = [{ role: 'user', content: 'other' }];
      }
      assert.equal(pool.isBusy(host), false, 'Scheduling is not an active model turn');
      assert.equal(pool.running, true, 'Account changes must not silently move scheduled billing');
      await pool.assertIdle(host);
      await pool.assertAllIdle({ stopHost: false });
      await assert.rejects(pool.assertIdle(host, { stopHost: true }), /Cron/);
      await assert.rejects(pool.assertAllIdle(), /Cron/);
      await assert.rejects(pool.refresh(host, 'node', 'step', {}), /Cron/);
      await pool.recycle();
      assert.equal(transports[0].stopped, false);
      assert.equal(pool.workers.has(host.id), true);
      assert.ok(!events.some(event => event.statusKey === 'desktop-cron'), 'Internal state is not renderer status text');
      notify([]);
      await pool.recycle();
      assert.equal(transports[0].stopped, true);
      assert.equal(pool.workers.has(host.id), false);
    } finally { await pool.stopAll(); }
  });
}

test('non-stopping idle checks retain task, queue, Goal and mutation protection with Cron waiting', async () => {
  const { pool, transports, open } = fixture();
  const host = await open();
  try {
    transports[0].receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'desktop-cron',
      statusText: JSON.stringify({ version: 1, status: 'ready', jobs: [
        { id: 'scheduled', recurring: true, durable: false, nextFireAt: Date.now() + 60000 },
      ] }) });
    await pool.assertAllIdle({ stopHost: false });
    host.busy = true;
    await assert.rejects(pool.assertAllIdle({ stopHost: false }), /Stop/);
    host.busy = false;
    host.queued = true;
    await assert.rejects(pool.assertAllIdle({ stopHost: false }), /pending messages/);
    host.queued = false;
    host.mutating = true;
    await assert.rejects(pool.assertAllIdle({ stopHost: false }), /Session operation/);
    host.mutating = false;
    host.launch!.goal = { status: 'active', objective: 'fixture', id: 'goal', sessionId: 'session-0',
      tokensUsed: 0, timeUsedSeconds: 0, iteration: 1, createdAt: '', updatedAt: '' };
    await assert.rejects(pool.assertAllIdle({ stopHost: false }), /Pause/);
    host.launch!.goal = undefined;
    await pool.assertAllIdle({ stopHost: false });
    await assert.rejects(pool.assertAllIdle(), /Cron/);
    assert.equal(transports[0].stopped, false);
  } finally { await pool.stopAll(); }
});

test('unknown Cron state keeps its host; stale transports cannot pin a replacement', async () => {
  const transports: Transport[] = [];
  const pool = new SessionRuntimes(() => {}, receive => {
    const transport = new Transport(receive, 'same-session');
    transports.push(transport);
    return transport;
  });
  try {
    const host = await pool.open('node', 'step', 'workspace', {});
    host.messages = [{ role: 'user', content: 'history' }];
    host.touched = 0;
    pool.activeId = undefined;
    transports[0].receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'desktop-cron', statusText: 'broken' });
    await pool.recycle();
    assert.equal(transports[0].stopped, false);
    assert.equal(host.cron?.status, 'unavailable');
    transports[0].receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'desktop-cron',
      statusText: JSON.stringify({ version: 1, status: 'ready', jobs: [] }) });
    await pool.refresh(host, 'node', 'step', {});
    const replacement = host.rpc;
    transports[0].receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'desktop-cron', statusText: 'broken' });
    assert.equal(host.cron, undefined);
    assert.equal(host.rpc, replacement);
    const live = transports.at(-1)!;
    live.receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'desktop-cron', statusText: 'broken' });
    assert.equal(pool.running, true);
    live.receive({ type: 'desktop_exit' });
    assert.equal(host.cron, undefined, 'A crashed process has no live scheduler or temporary jobs');
    assert.equal(pool.running, false);
    await pool.assertAllIdle();
  } finally { await pool.stopAll(); }
});

test('host-stop guard rechecks Cron state arriving during the idle RPC read', async () => {
  const { pool, transports, open } = fixture();
  try {
    const host = await open();
    const transport = transports[0];
    const request = transport.request.bind(transport);
    transport.request = async (type, args) => {
      if (type === 'get_state') transport.receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'desktop-cron',
        statusText: JSON.stringify({ version: 1, status: 'ready', jobs: [
          { id: 'racing-cron', recurring: true, durable: false, nextFireAt: Date.now() + 60000 },
        ] }) });
      return request(type, args);
    };
    await assert.rejects(pool.assertIdle(host, { stopHost: true }), /Cron/);
    assert.equal(transport.stopped, false);
    await pool.assertIdle(host);
  } finally { await pool.stopAll(); }
});

test('clarification has no implicit expiry and only its matching completion clears it', async () => {
  const { pool, transports, events, open } = fixture();
  const worker = await open();
  try {
    const question = { version: 1, callId: 'ask-1', questions: [
      { id: 'q1', label: 'Question', question: 'Which?', options: [], allowFreeform: true },
    ] };
    transports[0].receive({ type: 'extension_ui_request', method: 'input', id: 'question',
      title: QUESTION_TITLE + JSON.stringify(question) });
    assert.equal(worker.pendingUI.has('question'), true);
    assert.equal(worker.uiTimers.size, 0, 'No desktop invented timeout or automatic answer');
    transports[0].receive({ type: 'tool_execution_end', toolCallId: 'another' });
    assert.equal(worker.pendingUI.has('question'), true);
    transports[0].receive({ type: 'tool_execution_end', toolCallId: 'ask-1' });
    assert.equal(worker.pendingUI.size, 0);
    assert.ok(events.some(e => e.type === 'desktop_ui_expired' && e.id === 'question'));
    assert.equal(transports[0].answers.length, 0);
  } finally { await pool.stopAll(); }
});

for (const type of ['tool_execution_end', 'agent_end'] as const) {
  test(`clarification expiry preserves renderer acceptance of ${type}`, async () => {
    const { pool, transports, events, open } = fixture();
    const worker = await open();
    try {
      const count = type === 'agent_end' ? 2 : 1;
      for (let index = 0; index < count; index++) {
        transports[0].receive({ type: 'extension_ui_request', method: 'input', id: `question-${index}`,
          title: QUESTION_TITLE + JSON.stringify({ version: 1, callId: `ask-${index}`, questions: [
            { id: 'q1', label: 'Question', question: 'Which?', options: [], allowFreeform: true },
          ] }) });
      }
      const revision = new MessageRevision();
      revision.acceptSnapshot({ runtimeId: worker.id, runtimeRevision: worker.revision });
      const start = events.length;
      transports[0].receive({ type, toolCallId: 'ask-0', toolName: 'clarify_user',
        isError: true, result: { content: [{ type: 'text', text: 'Question cancelled' }] } });
      const emitted = events.slice(start).filter(event => event.runtimeId === worker.id
        && (event.type === 'desktop_ui_expired' || event.type === type));
      assert.equal(emitted.length, count + 1);
      assert.equal(emitted.at(-1)?.type, type);
      for (const event of emitted) assert.equal(revision.acceptEvent(event), true,
        `${event.type} must have a newer revision than every preceding expiry`);
      assert.equal(emitted.at(-1)?.runtimeRevision, worker.revision);
      assert.equal(worker.pendingUI.size, 0);
      if (type === 'tool_execution_end') {
        const result = applyToolResult([], emitted.at(-1)!)[0];
        assert.equal(result.toolCallId, 'ask-0');
        assert.equal(result.isError, true);
        assert.deepEqual(result.content, [{ type: 'text', text: 'Question cancelled' }]);
      }
    } finally { await pool.stopAll(); }
  });
}

test('native Ultracode restore and CLM maintenance update worker state without granting one-turn consent', async () => {
  const { pool, transports, open } = fixture();
  const worker = await open();
  try {
    transports[0].receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'ultracode', statusText: 'Ultracode on' });
    assert.equal(worker.launch?.ultracode, true);
    assert.equal(Boolean(worker.launch?.ultracodeTurn), false);
    transports[0].receive({ type: 'auto_clm_start', reason: 'native-threshold' });
    assert.equal(worker.state?.isCompacting, true);
    assert.equal(pool.isBusy(worker), true);
    await assert.rejects(pool.refresh(worker, 'node', 'step', {}));
    transports[0].receive({ type: 'auto_clm_end', result: { attempted: true, accepted: false, fallback: true } });
    assert.equal(worker.state?.isCompacting, false);
    transports[0].receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'ultracode' });
    assert.equal(worker.launch?.ultracode, false);
  } finally { await pool.stopAll(); }
});

for (const outcome of [{ result: {}, aborted: false }, { errorMessage: 'failed', aborted: false }, { aborted: true }]) {
  test(`native compaction clears maintenance on ${outcome.aborted ? 'cancel' : outcome.errorMessage ? 'failure' : 'success'}`, async () => {
    const { pool, transports, events, open } = fixture();
    const worker = await open();
    try {
      const transport = transports[0];
      const request = transport.request.bind(transport);
      const entries = [
        { id: 'old', parentId: null, type: 'message', message: { role: 'user', content: 'Old request' } },
        { id: 'current', parentId: 'old', type: 'message', message: { role: 'user', content: 'Current request' } },
      ];
      let compacted = false;
      const checkpoint = { id: 'compact', parentId: 'current', type: 'compaction',
        summary: 'Unrelated but nonempty', firstKeptEntryId: 'current', tokensBefore: 100 };
      transport.request = async (type, args) => type === 'get_entries'
        ? compacted ? { entries: [...entries, checkpoint], leafId: checkpoint.id } : { entries, leafId: 'current' }
        : request(type, args);
      await pool.read(worker);
      assert.deepEqual(worker.messages.map(message => message.entryId), ['old', 'current']);
      transports[0].receive({ type: 'compaction_start', reason: 'manual' });
      assert.equal(worker.state?.isCompacting, true);
      assert.equal(pool.isBusy(worker), true);
      compacted = Boolean(outcome.result);
      transports[0].receive({ type: 'compaction_end', reason: 'manual', willRetry: false, ...outcome });
      assert.equal(worker.state?.isCompacting, false);
      assert.equal(pool.isBusy(worker), false);
      assert.ok(events.some(event => event.type === 'desktop_runtimes'));
      await pool.read(worker);
      assert.deepEqual(worker.messages.map(message => message.entryId), ['old', 'current']);
    } finally { await pool.stopAll(); }
  });
}

test('idle configuration refresh preserves runtime identity and ignores the retired transport', async () => {
  const transports: Transport[] = [];
  const pool = new SessionRuntimes(() => {}, receive => {
    const transport = new Transport(receive, 'same-session');
    transports.push(transport);
    return transport;
  });
  const worker = await pool.open('node', 'step', 'workspace', {});
  const id = worker.id;
  worker.permissionPreset = 'approve-for-me';
  await pool.refresh(worker, 'node', 'step', { NEW_CONFIG: '1' });
  assert.equal(pool.active, worker);
  assert.equal(worker.id, id);
  assert.equal(worker.state?.sessionId, 'same-session');
  assert.equal(worker.permissionPreset, 'approve-for-me');
  assert.equal(transports[0].stopped, true);
  const resumeAt = transports[1].startArgs.indexOf('--session-id');
  assert.deepEqual(transports[1].startArgs.slice(resumeAt, resumeAt + 2), ['--session-id', 'same-session']);
  assert.equal(transports[1].calls.includes('new_session'), false, 'unpersisted empty session is not recreated');
  const revision = worker.revision;
  transports[0].receive({ type: 'desktop_exit' });
  transports[0].receive({ type: 'agent_start' });
  assert.equal(worker.revision, revision);
  assert.equal(worker.status, 'connected');
  assert.equal(worker.busy, false);
  transports[1].receive({ type: 'agent_start' });
  assert.equal(worker.busy, true);
  await pool.stopAll();
});

test('configuration refresh suspends a missing selected model instead of applying the first provider', async () => {
  const transports: Transport[] = [];
  const step = { provider: 'step', id: 'step-5', name: 'Step 5' };
  const sol = { provider: 'fixture', id: 'sol', name: 'Sol' };
  const pool = new SessionRuntimes(() => {}, receive => {
    const transport = new Transport(receive, 'same-session');
    const first = transports.length === 0;
    const request = transport.request.bind(transport);
    transport.request = async (type, args) => {
      if (type === 'get_state') return { sessionId: 'same-session', isStreaming: false, model: first ? step : sol };
      if (type === 'get_available_models') return { models: first ? [sol, step] : [sol] };
      return request(type, args);
    };
    transports.push(transport);
    return transport;
  });
  try {
    const worker = await pool.open('node', 'step', 'workspace', {});
    await assert.rejects(pool.refresh(worker, 'node', 'step', {}), /step\/step-5.*unavailable/);
    assert.equal(transports[1].calls.includes('set_model'), false);
    assert.equal(transports[1].stopped, true);
    assert.equal(worker.status, 'disconnected');
    assert.equal(worker.state?.model?.provider, 'step', 'UI retains the original identity, not the runtime fallback');
  } finally { await pool.stopAll(); }
});

test('provider saves keep an unavailable conversation open and restore only that identity when enabled again', async () => {
  const transports: Transport[] = [];
  const step = { provider: 'step', id: 'step-5', name: 'Step 5' };
  const sol = { provider: 'fixture', id: 'sol', name: 'Sol' };
  let enabled = true;
  let broken = false;
  const pool = new SessionRuntimes(() => {}, receive => {
    const transport = new Transport(receive, 'same-session');
    let selected = transports.length === 0 ? step : sol;
    const request = transport.request.bind(transport);
    transport.request = async (type, args) => {
      if (broken) throw new Error('Transport failed');
      if (type === 'get_state') return { sessionId: 'same-session', isStreaming: false, model: selected };
      if (type === 'get_available_models') return { models: enabled ? [sol, step] : [sol] };
      if (type === 'set_model') {
        assert.deepEqual(args, { provider: step.provider, modelId: step.id });
        selected = step;
      }
      return request(type, args);
    };
    transports.push(transport);
    return transport;
  });
  try {
    const worker = await pool.open('node', 'step', 'workspace', {});
    enabled = false;
    await pool.refresh(worker, 'node', 'step', {}, { allowUnavailableModel: true });
    assert.deepEqual(worker.modelUnavailable, { model: step, reason: 'not-listed' });
    assert.equal(worker.status, 'connected');
    await assert.rejects(pool.submitPrompt(worker, { message: 'Do not send' }), /select an available model/);
    assert.equal(transports[1].stopped, false);
    assert.equal(transports[1].calls.includes('set_model'), false);
    enabled = true;
    await pool.refresh(worker, 'node', 'step', {}, { allowUnavailableModel: true });
    assert.equal(worker.modelUnavailable, undefined);
    assert.equal(worker.status, 'connected');
    assert.equal(worker.state?.model?.id, step.id);
    assert.equal(worker.state?.sessionId, 'same-session');
    broken = true;
    await assert.rejects(pool.refresh(worker, 'node', 'step', {}, { allowUnavailableModel: true }), /Transport failed/);
    assert.equal(worker.modelUnavailable, undefined, 'unrelated failures are not treated as a disabled model');
  } finally { await pool.stopAll(); }
});

test('model initialization verifies saved sessions before activation and does not change the viewed chat on failure', async () => {
  const transports: Transport[] = [];
  const initializing: boolean[] = [];
  const pool = new SessionRuntimes(() => {}, receive => {
    const transport = new Transport(receive, `session-${transports.length}`);
    transports.push(transport);
    return transport;
  }, { initializeModel: async (_worker, restoring) => {
    initializing.push(restoring);
    if (restoring) throw new Error('Saved model unavailable');
  } });
  try {
    const original = await pool.open('node', 'step', 'workspace', {});
    await assert.rejects(pool.prepare('node', 'step', 'workspace', {}, 'saved.jsonl', undefined, true), /Saved model unavailable/);
    assert.equal(pool.active, original);
    assert.equal(transports[1].stopped, true);
    assert.deepEqual(initializing, [false, true]);
  } finally { await pool.stopAll(); }
});

test('saved chats with a missing model require a confirmed explicit replacement even when it matches the provisional default', async () => {
  const missing = { provider: 'deleted', id: 'alpha-c', name: 'Alpha C' };
  const replacement = { provider: 'local', id: 'replacement', name: 'Replacement' };
  let saved = missing;
  let fail = true;
  let attaches = 0;
  const transports: Transport[] = [];
  const pool = new SessionRuntimes(() => {}, receive => {
    const transport = new Transport(receive, 'saved');
    const request = transport.request.bind(transport);
    transport.request = async (type, args) => {
      await request(type, args);
      if (type === 'get_state') return { sessionId: 'saved', isStreaming: false, model: replacement };
      if (type === 'get_desktop_clm') return { sessionId: 'saved', enabled: true };
      if (type === 'prompt' && !transport.calls.includes('get_desktop_clm')) assert.equal(args?.message, '/clm on');
      if (type === 'get_available_models') return { models: [replacement] };
      if (type === 'set_model') {
        if (fail) throw new Error('Credential rejected');
        assert.deepEqual(args, { provider: replacement.provider, modelId: replacement.id });
        saved = replacement;
      }
      if (type === 'get_entries') return { entries: [], leafId: null };
      return {};
    };
    transports.push(transport);
    return transport;
  }, {
    initializeModel: worker => restoreSelectedModel(worker, saved),
    pluginsReady: async () => { attaches++; },
  });
  try {
    await assert.rejects(pool.prepare('node', 'step', 'workspace', {}, 'saved.jsonl'), /deleted\/alpha-c/);
    const worker = await pool.prepare('node', 'step', 'workspace', {}, 'saved.jsonl', undefined, true);
    assert.equal(worker.status, 'connected');
    assert.deepEqual(worker.modelUnavailable, { model: missing, reason: 'not-listed' });
    assert.equal(attaches, 0);
    await assert.rejects(worker.rpc.request('prompt', { message: 'legacy direct call' }), /select an available model/);
    await assert.rejects(worker.rpc.request('compact'), /select an available model/);
    await assert.rejects(pool.recoverModel(worker, replacement), /Credential rejected/);
    await assert.rejects(pool.submitPrompt(worker, { message: 'still blocked' }), /select an available model/);
    assert.equal(transports[1].calls.includes('prompt'), false);
    assert.equal(saved, missing);
    fail = false;
    worker.clmOverride = { sessionId: 'saved', enabled: true };
    await pool.recoverModel(worker, replacement);
    assert.equal(transports[1].calls.filter(type => type === 'get_desktop_clm').length, 1);
    assert.equal(worker.modelUnavailable, undefined);
    assert.equal(attaches, 1);
    assert.equal(saved, replacement);
    await pool.submitPrompt(worker, { message: 'ready' });
    assert.equal(transports[1].calls.filter(type => type === 'prompt').length, 2);
    await pool.remove(worker);
    const reopened = await pool.prepare('node', 'step', 'workspace', {}, 'saved.jsonl', undefined, true);
    assert.equal(reopened.modelUnavailable, undefined);
    assert.equal(reopened.state?.model?.id, replacement.id);
  } finally { await pool.stopAll(); }
});

test('reused empty sessions recheck the current new-session model preference', async () => {
  let initialized = 0;
  const pool = new SessionRuntimes(() => {}, receive => new Transport(receive, 'same-session'),
    { initializeModel: async (_worker, restoring) => {
      assert.equal(restoring, false);
      initialized++;
    } });
  try {
    const first = await pool.open('node', 'step', 'workspace', {});
    assert.equal(await pool.open('node', 'step', 'workspace', {}), first);
    assert.equal(initialized, 2);
  } finally { await pool.stopAll(); }
});

test('configuration refresh never stops running, queued or mutating workers', async () => {
  for (const field of ['busy', 'queued', 'mutating', 'operations', 'stopping'] as const) {
    const { pool, transports, open } = fixture();
    const worker = await open();
    Object.assign(worker, { [field]: field === 'operations' ? 1 : true });
    await assert.rejects(pool.refresh(worker, 'node', 'step', {}));
    assert.equal(transports[0].stopped, false, field);
    await pool.stopAll();
  }
});
test('configuration refresh never replays a session-only Full Access grant or hides the new native tier', async () => {
  for (const nativeTier of ['Ask', 'Full Access']) {
    const transports: Transport[] = [];
    const prompts: string[] = [];
    const pool = new SessionRuntimes(() => {}, receive => {
      const transport = new Transport(receive, 'same-session');
      const index = transports.length;
      transport.start = () => {
        if (index) receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'step-permission', statusText: `Mode: ${nativeTier}` });
      };
      const request = transport.request.bind(transport);
      transport.request = async (type, args) => {
        if (type === 'prompt') prompts.push(String(args?.message));
        return request(type, args);
      };
      transports.push(transport);
      return transport;
    });
    try {
      const worker = await pool.open('node', 'step', 'workspace', {});
      worker.permissionPreset = 'full-access';
      await pool.refresh(worker, 'node', 'step', {});
      assert.deepEqual(prompts, [], 'Reconstruction must not request a fresh Full Access grant');
      assert.equal(worker.permissionPreset, nativeTier === 'Ask' ? 'ask' : 'full-access');
      transports[0].receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'step-permission', statusText: 'Mode: Full Access' });
      assert.equal(worker.permissionPreset, nativeTier === 'Ask' ? 'ask' : 'full-access', 'Old transport cannot restore its grant');
    } finally { await pool.stopAll(); }
  }
});
test('unanswered Full Access consent expires without granting and cannot accept a late response', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { pool, transports, open } = fixture();
  try {
    const worker = await open();
    worker.permissionPreset = 'ask';
    transports[0].receive({ type: 'extension_ui_request', id: 'full-risk', method: 'select',
      title: 'Enable full access?\n\nRisk message', options: [
        'Yes, continue anyway \u2014 apply full access for this session',
        "Yes, and don't ask again \u2014 enable full access and remember this choice",
        'Cancel \u2014 go back without enabling full access',
      ] });
    assert.equal(worker.pendingUI.has('full-risk'), true);
    t.mock.timers.tick(119999);
    assert.equal(worker.pendingUI.has('full-risk'), true);
    t.mock.timers.tick(1);
    assert.equal(worker.pendingUI.has('full-risk'), false);
    assert.deepEqual(transports[0].answers, [{ id: 'full-risk', cancelled: true }]);
    assert.equal(worker.permissionPreset, 'ask');
    assert.equal(worker.fullAccessCancellationRevision, 0, 'Expiry is not an intentional user cancellation');
    assert.throws(() => pool.respondToRequest(worker, { id: 'full-risk', value: 'grant' }), /expired/);
  } finally { await pool.stopAll(); }
});
test('only explicit native Full Access cancellation records a cancellation result', async () => {
  const { pool, transports, open } = fixture();
  const options = [
    'Yes, continue anyway \u2014 apply full access for this session',
    "Yes, and don't ask again \u2014 enable full access and remember this choice",
    'Cancel \u2014 go back without enabling full access',
  ];
  try {
    const worker = await open();
    for (const value of options.slice(0, 2)) {
      transports[0].receive({ type: 'extension_ui_request', id: 'risk', method: 'select', title: 'Enable full access?\n\nRisk', options });
      pool.respondToRequest(worker, { id: 'risk', value });
      assert.equal(worker.fullAccessCancellationRevision, 0);
    }
    for (const answer of [{ value: options[2] }, { cancelled: true }]) {
      const before = worker.fullAccessCancellationRevision!;
      transports[0].receive({ type: 'extension_ui_request', id: 'risk', method: 'select', title: 'Enable full access?\n\nRisk', options });
      pool.respondToRequest(worker, { id: 'risk', ...answer });
      assert.equal(worker.fullAccessCancellationRevision, before + 1);
    }
    transports[0].receive({ type: 'extension_ui_request', id: 'other', method: 'select', title: 'Another choice', options });
    pool.respondToRequest(worker, { id: 'other', cancelled: true });
    assert.equal(worker.fullAccessCancellationRevision, 2, 'Unrelated dialogs do not cancel permission activation');
    assert.throws(() => pool.respondToRequest(worker, { id: 'risk', cancelled: true }), /expired/);
    assert.equal(worker.fullAccessCancellationRevision, 2);
  } finally { await pool.stopAll(); }
});

test('an unsent mobile worker cannot appear, become active, or be reused by a Desktop draft', async () => {
  const { pool, open } = fixture();
  try {
    const pending = await pool.prepare('node', 'step', 'shared-workspace', {}, undefined, undefined, false, undefined, true);
    assert.deepEqual(pool.summaries(), []);
    assert.throws(() => pool.require(pending.id), /not connected/);
    assert.throws(() => pool.activate(pending), /mobile draft/);
    const desktop = await open('shared-workspace');
    assert.notEqual(desktop, pending);
    assert.equal(pool.active, desktop);
    assert.deepEqual(pool.summaries().map(worker => worker.runtimeId), [desktop.id]);
    await pool.remove(pending);
    assert.equal(pool.active, desktop);
  } finally { await pool.stopAll(); }
});

for (const outcome of ['session', 'remember', 'cancel', 'expired', 'revoked'] as const) {
  test(`mobile Full Access maps ${outcome} to the originating native select only`, { timeout: 5000 }, async () => {
    const { pool, events, transports, open } = fixture();
    const worker = await open();
    const native = transports[0];
    const options = [
      'Yes, continue anyway \u2014 apply full access for this session',
      "Yes, and don't ask again \u2014 enable full access and remember this choice",
      'Cancel \u2014 go back without enabling full access',
    ];
    const value = options[outcome === 'session' ? 0 : outcome === 'remember' ? 1 : 2];
    let now = 0;
    const consent = new MobilePermissionConsent(() => now);
    let asked!: () => void, responded!: () => void;
    const asking = new Promise<void>(resolve => { asked = resolve; });
    worker.permissionPreset = 'ask';
    native.request = async (type, data) => {
      if (type === 'get_commands') return { commands: [{ name: 'permissions', source: 'extension' }] };
      assert.equal(type, 'prompt');
      assert.equal(data?.message, '/permissions full-access');
      await new Promise<void>(resolve => {
        responded = resolve;
        native.receive({ type: 'extension_ui_request', method: 'select', id: 'native-full-access',
          title: 'Enable full access?\n\nRisk', options, timeout: 700 });
        asked();
      });
      return {};
    };
    native.respond = answer => {
      native.answers.push(answer);
      if (answer.value === options[0] || answer.value === options[1])
        native.receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'step-permission', statusText: 'Mode: Full Access' });
      responded();
    };
    try {
      const change = pool.setPermissionPreset(worker, 'full-access', { consent, recheck: async () => consent.signal.throwIfAborted() });
      await asking;
      const token = consent.confirmation!.token;
      assert.equal(worker.pendingUI.size, 0);
      assert.ok(!events.some(event => event.id === 'native-full-access'));
      assert.throws(() => pool.respondToRequest(worker, { id: 'native-full-access', value: options[0] }), /expired/);
      if (outcome === 'expired') {
        now += 700;
        assert.equal(consent.answer({ id: randomUUID(), token, choice: 'session' }), false);
      } else if (outcome === 'revoked') consent.cancel();
      else assert.equal(consent.answer({ id: randomUUID(), token, choice: outcome }), true);
      assert.deepEqual(await change, value === options[2] ? { cancelled: true } : undefined);
      assert.deepEqual(native.answers, [{ id: 'native-full-access', value }]);
      assert.equal(worker.permissionPreset, value === options[2] ? 'ask' : 'full-access');
    } finally { consent.cancel(); await pool.stopAll(); }
  });
}

test('failed replacement preserves the active session and suspends all configuration peers', async () => {
  const transports: Transport[] = [];
  const pool = new SessionRuntimes(() => {}, receive => {
    const transport = new Transport(receive, 'same-session');
    if (transports.length === 2) transport.start = () => { throw new Error('replacement failed'); };
    transports.push(transport);
    return transport;
  });
  const peer = await pool.open('node', 'step', 'peer', {});
  const active = await pool.open('node', 'step', 'active', {});
  await assert.rejects(pool.refresh(active, 'node', 'step', {}), /replacement failed/);
  assert.equal(pool.active, active);
  assert.equal(active.state?.sessionId, 'same-session');
  assert.equal(active.status, 'disconnected');
  await pool.suspend([peer, active]);
  assert.equal(peer.status, 'disconnected');
  assert.ok(transports.every(transport => transport.stopped));
  assert.equal(pool.workers.size, 2);
  transports[0].receive({ type: 'agent_start' });
  assert.equal(peer.busy, false, 'late stopped-transport events cannot revive a suspended worker');
  assert.equal(pool.running, false);
  await pool.stopAll();
});

test('wire message revisions increase per worker and match its snapshot revision', async () => {
  const { pool, transports, events, open } = fixture();
  const worker = await open();
  try {
    for (const event of [
      { type: 'message_start', message: { role: 'assistant', content: [] } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Alpha' } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Alpha' } },
    ]) transports[0].receive(event);
    const messages = events.filter(event => event.type.startsWith('message_'));
    assert.deepEqual(messages.map(event => event.runtimeRevision), [1, 2, 3]);
    assert.equal(worker.revision, 3);
    assert.deepEqual(worker.messages[0].content, [{ type: 'text', text: 'AlphaAlpha' }]);
  } finally { await pool.stopAll(); }
});

test('preparing cold history does not activate it or clear its unread status', async () => {
  const { pool, open } = fixture();
  const original = await open();
  pool.unreadSessionIds.add('session-1');
  const prepared = await pool.prepare('node', 'step', 'other-workspace', {}, 'session-1.jsonl');
  assert.equal(pool.active, original);
  assert.equal(prepared.state?.sessionId, 'session-1');
  assert.equal(pool.unreadSessionIds.has('session-1'), true);
  pool.activate(prepared);
  assert.equal(pool.active, prepared);
  assert.equal(pool.unreadSessionIds.has('session-1'), false);
  await pool.stopAll();
});

test('recycling rechecks activation and pending operations after awaiting another disposal', async () => {
  const { pool, transports, open } = fixture();
  const workers = [];
  for (let i = 0; i < 5; i++) {
    const worker = await open();
    worker.messages = [{ role: 'user', content: 'saved' }];
    worker.touched = i;
    workers.push(worker);
  }
  let finish!: () => void;
  let disposing!: () => void;
  const began = new Promise<void>(resolve => { disposing = resolve; });
  const stop = new Promise<void>(resolve => { finish = resolve; });
  transports[3].stop = async () => { disposing(); await stop; };
  const recycling = pool.recycle();
  await began;
  pool.activate(workers[2]);
  workers[1].operations++;
  transports[0].receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'desktop-cron',
    statusText: JSON.stringify({ version: 1, status: 'ready', jobs: [
      { id: 'late-cron', recurring: true, durable: false, nextFireAt: Date.now() + 60000 },
    ] }) });
  finish();
  await recycling;
  assert.equal(pool.active, workers[2]);
  assert.equal(pool.workers.has(workers[2].id), true);
  assert.equal(pool.workers.has(workers[1].id), true);
  assert.equal(pool.workers.has(workers[0].id), true, 'Recheck a Cron pin acquired while another host was stopping');
  workers[1].operations--;
  await pool.stopAll();
});

test('recycling retains navigation preparations and rechecks new reservations during disposal', async () => {
  const { pool, transports, open } = fixture();
  const workers = [];
  for (let i = 0; i < 5; i++) {
    const worker = await open();
    worker.messages = [{ role: 'user', content: 'saved' }];
    worker.touched = i;
    workers.push(worker);
  }
  const reserved = new Set([workers[2]]);
  let finish!: () => void, disposing!: () => void;
  const began = new Promise<void>(resolve => { disposing = resolve; });
  const stop = new Promise<void>(resolve => { finish = resolve; });
  transports[3].stop = async () => { disposing(); await stop; };
  const recycling = pool.recycle(worker => reserved.has(worker));
  try {
    await began;
    reserved.add(workers[1]);
    finish();
    await recycling;
    assert.equal(pool.workers.get(workers[2].id), workers[2], 'A preparation can be connected before initialization finishes');
    assert.equal(pool.workers.get(workers[1].id), workers[1], 'A new navigation reservation is rechecked after awaiting disposal');
    assert.equal(pool.workers.has(workers[0].id), false, 'Unreserved expired workers still recycle');
    assert.equal(pool.active, workers[4]);
  } finally {
    finish();
    await recycling;
    await pool.stopAll();
  }
});

test('repeated new-session requests reuse one empty worker without resetting it', async () => {
  const { pool, transports, open } = fixture();
  const empty = await open('workspace');
  empty.permissionPreset = 'approve-for-me';
  const calls = transports[0].calls.length;
  for (let i = 0; i < 5; i++) assert.equal(await open('workspace'), empty);
  assert.equal(pool.active, empty);
  assert.equal(pool.workers.size, 1);
  assert.equal(transports.length, 1);
  assert.equal(transports[0].calls.length, calls);
  assert.equal(empty.permissionPreset, 'approve-for-me');
  await pool.stopAll();
});

test('concurrent new-session requests share the startup worker', async () => {
  const { pool, transports, open } = fixture();
  const workers = await Promise.all(Array.from({ length: 5 }, () => open('workspace')));
  assert.ok(workers.every(worker => worker === workers[0]));
  assert.equal(transports.length, 1);
  assert.equal(transports[0].calls.filter(type => type === 'new_session').length, 1);
  await pool.stopAll();
});

test('a new session skips outdated empty workers without mutating or stopping resident sessions', async () => {
  const transports: Transport[] = [];
  const outdated = new WeakSet();
  const pool = new SessionRuntimes(() => {}, receive => {
    const transport = new Transport(receive, `session-${transports.length}`);
    transports.push(transport);
    return transport;
  }, { canReuseEmpty: worker => !outdated.has(worker) });
  try {
    const old = await pool.open('node', 'step', 'workspace', {});
    outdated.add(old);
    const current = await pool.open('node', 'step', 'workspace', {});
    assert.notEqual(current, old);
    assert.equal(transports[0].stopped, false);
    assert.equal(old.state?.sessionId, 'session-0');
    assert.equal(await pool.open('node', 'step', 'workspace', {}), current);
    assert.equal(transports.length, 2);
  } finally { await pool.stopAll(); }
});

test('new-session requests wait for all ordinary snapshot reads and then reuse the empty worker', async () => {
  const { pool, transports, open } = fixture();
  const empty = await open('workspace');
  const original = transports[0].request.bind(transports[0]);
  const releases: Array<() => void> = [];
  transports[0].request = async type => {
    if (type === 'get_entries') await new Promise<void>(resolve => releases.push(resolve));
    return original(type);
  };
  const reads = [pool.read(empty), pool.read(empty)];
  let opened = false;
  const openings = Promise.all(Array.from({ length: 5 }, () => open('workspace'))).then(workers => {
    opened = true;
    return workers;
  });
  try {
    await Promise.resolve();
    assert.equal(transports.length, 1, 'Snapshot refresh must not cause another worker to start');
    releases[0]();
    await reads[0];
    assert.equal(opened, false, 'The second refresh must also finish before reuse');
    releases[1]();
    await reads[1];
    const workers = await openings;
    assert.ok(workers.every(worker => worker === empty));
    assert.equal(transports.length, 1);
    assert.equal(empty.operations, 0);
  } finally {
    for (const release of releases) release();
    await Promise.allSettled([...reads, openings]);
    await pool.stopAll();
  }
});

test('waiting for a snapshot rechecks history, activity, operations and worker membership', async () => {
  for (const change of ['history', 'running', 'approval', 'mutating', 'operation', 'failed', 'removed']) {
    const { pool, transports, open } = fixture();
    const empty = await open('workspace');
    const original = transports[0].request.bind(transports[0]);
    let release!: () => void;
    transports[0].request = async type => {
      if (type === 'get_entries') await new Promise<void>(resolve => { release = resolve; });
      return original(type);
    };
    const read = pool.read(empty);
    const opening = open('workspace');
    try {
      await Promise.resolve();
      assert.equal(transports.length, 1, change);
      if (change === 'history') transports[0].receive({ type: 'message_start', message: { role: 'user', content: 'new message' } });
      if (change === 'running') transports[0].receive({ type: 'agent_start' });
      if (change === 'approval') transports[0].receive({ type: 'extension_ui_request', method: 'confirm', id: 'approval' });
      if (change === 'mutating') empty.mutating = true;
      if (change === 'operation') empty.operations++;
      if (change === 'failed') empty.failed = true;
      if (change === 'removed') await pool.remove(empty);
      release();
      await read;
      assert.notEqual(await opening, empty, change);
      assert.equal(transports.length, 2, change);
    } finally {
      release();
      await Promise.allSettled([read, opening]);
      await pool.stopAll();
    }
  }
});

test('a non-snapshot operation alongside a read is not treated as a reusable empty worker', async () => {
  const { pool, transports, open } = fixture();
  const empty = await open('workspace');
  const original = transports[0].request.bind(transports[0]);
  let release!: () => void;
  transports[0].request = async type => {
    if (type === 'get_entries') await new Promise<void>(resolve => { release = resolve; });
    return original(type);
  };
  const read = pool.read(empty);
  empty.operations++;
  try {
    assert.notEqual(await open('workspace'), empty);
    assert.equal(transports.length, 2);
  } finally {
    release();
    await read;
    await pool.stopAll();
  }
});

test('failed snapshot reads reject waiting opens without spawning and release their bookkeeping', async () => {
  const { pool, transports, open } = fixture();
  const empty = await open('workspace');
  const original = transports[0].request.bind(transports[0]);
  let fail!: (error: Error) => void;
  transports[0].request = async type => {
    if (type === 'get_entries') await new Promise<void>((_resolve, reject) => { fail = reject; });
    return original(type);
  };
  const read = pool.read(empty);
  const reading = assert.rejects(read, /Snapshot failed/);
  const opening = assert.rejects(open('workspace'), /Snapshot failed/);
  fail(new Error('Snapshot failed'));
  await Promise.all([reading, opening]);
  assert.equal(transports.length, 1);
  assert.equal(empty.operations, 0);
  transports[0].request = original;
  await pool.read(empty);
  assert.equal(await open('workspace'), empty);
  await pool.stopAll();
});

test('new sessions reuse background empties only in the same workspace', async () => {
  const { pool, transports, open } = fixture();
  const a = await open('workspace-a');
  const b = await open('workspace-b');
  assert.notEqual(a, b);
  assert.equal(await open('workspace-a'), a);
  assert.equal(pool.active, a);
  assert.equal(transports.length, 2);
  a.messages = [{ role: 'user', content: 'saved' }];
  const next = await open('workspace-a');
  assert.notEqual(next, a);
  assert.equal(await open('workspace-a'), next);
  assert.equal(transports.length, 3);
  await pool.stopAll();
});

test('an empty worker at the same cwd is not reused across project owners', async () => {
  const { pool, transports, open } = fixture();
  try {
    const empty = await open('same-cwd');
    const other = await pool.open('node', 'step', 'same-cwd', {}, undefined, undefined, false, worker => worker !== empty);
    assert.notEqual(other, empty);
    assert.equal(await pool.open('node', 'step', 'same-cwd', {}, undefined, undefined, false, worker => worker === empty), empty);
    assert.equal(transports.length, 2);
    assert.equal(transports[0].stopped, false);
  } finally { await pool.stopAll(); }
});

test('restoring a saved session never reuses an unrelated empty worker', async () => {
  const { pool, transports, open } = fixture();
  const empty = await open('workspace');
  const restored = await pool.open('node', 'step', 'workspace', {}, 'saved.jsonl');
  assert.notEqual(restored, empty);
  assert.ok(transports[1].calls.includes('switch_session'));
  await pool.stopAll();
});

test('busy, modifying, failed and disconnected empty workers are not reused', async () => {
  const states = [
    { busy: true }, { submissions: 1 }, { operations: 1 }, { mutating: true },
    { failed: true }, { interrupted: true }, { status: 'disconnected' },
  ];
  for (const state of states) {
    const { pool, transports, open } = fixture();
    const old = await open('workspace');
    Object.assign(old, state);
    assert.notEqual(await open('workspace'), old, JSON.stringify(state));
    assert.equal(transports[0].stopped, false);
    await pool.stopAll();
  }
  for (const state of [{ isCompacting: true }, { pendingMessageCount: 1 }, { isStreaming: true }]) {
    const { pool, open } = fixture();
    const old = await open('workspace');
    Object.assign(old.state!, state);
    assert.notEqual(await open('workspace'), old);
    await pool.stopAll();
  }
  const { pool, transports, open } = fixture();
  const old = await open('workspace');
  transports[0].receive({ type: 'extension_ui_request', method: 'confirm', id: 'approval' });
  assert.notEqual(await open('workspace'), old);
  assert.equal(old.pendingUI.size, 1);
  await pool.stopAll();
});

test('failed empty-worker startup is released so a later new session can retry', async () => {
  const { pool, transports, open } = fixture();
  const first = open('workspace');
  transports[0].request = async () => { throw new Error('Startup failed'); };
  await assert.rejects(first, /Startup failed/);
  assert.equal(pool.workers.size, 0);
  assert.equal(transports[0].stopped, true);
  const next = await open('workspace');
  assert.equal(pool.active, next);
  assert.equal(transports.length, 2);
  await pool.stopAll();
});

function branchFixture(outcome: 'success' | 'cancelled' | 'changed' = 'success') {
  const transports: Transport[] = [];
  const events: RuntimeEvent[] = [];
  const history = [{ id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: 'question', timestamp: 1 } },
    { id: 'a1', parentId: 'u1', type: 'message', message: { role: 'assistant', content: 'answer', timestamp: 2 } }];
  const pool = new SessionRuntimes(event => events.push(event), receive => {
    const transport = new Transport(receive, 'source');
    let branched = false;
    transport.request = async (type, args) => {
      transport.calls.push(type);
      if (type === 'get_state') return { sessionId: branched ? 'branch' : 'source', sessionFile: 'source.jsonl', isStreaming: false };
      if (type === 'get_entries') {
        if (branched && transport.calls.includes('fork')) return { entries: [], leafId: null };
        return { entries: history, leafId: outcome === 'changed' && transports.length > 1 ? 'u1' : 'a1' };
      }
      if (type === 'get_available_models') return { models: [] };
      if (type === 'get_commands') return { commands: [{ name: 'permissions', source: 'extension' }] };
      if (type === 'prompt') assert.equal(args?.message, '/permissions approve-for-me --session');
      if (type === 'clone' || type === 'fork') {
        branched = outcome !== 'cancelled';
        return { cancelled: outcome === 'cancelled' };
      }
      return {};
    };
    transports.push(transport);
    return transport;
  });
  return { pool, transports, events };
}

function retryFixture(outcome: 'success' | 'cancelled' | 'unsupported' | 'rejected' | 'uncertain' = 'success', withImages = true,
  hooks: ConstructorParameters<typeof SessionRuntimes>[2] = {}, resident = false) {
  const events: RuntimeEvent[] = [];
  const transports: Transport[] = [];
  const image = { type: 'image', mimeType: 'image/png', data: 'fixture' };
  const entries = [
    { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: 'same', timestamp: 1 } },
    { id: 'a1', parentId: 'u1', type: 'message', message: { role: 'assistant', content: 'earlier', timestamp: 2 } },
    { id: 'u2', parentId: 'a1', type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'same' }, ...(withImages ? [image] : [])], timestamp: 3 } },
    { id: 'a2', parentId: 'u2', type: 'message', message: { role: 'assistant', content: 'discarded', timestamp: 4 } },
  ];
  let leafId = 'a2';
  const submitted: Record<string, unknown>[] = [];
  const pool = new SessionRuntimes(event => events.push(event), receive => {
    const transport = new Transport(receive, 'source');
    Object.defineProperty(transport, 'isResident', { value: resident });
    transport.request = async (type, args) => {
      transport.calls.push(type);
      if (type === 'get_state') return { sessionId: 'source', sessionFile: 'source.jsonl', isStreaming: false };
      if (type === 'get_entries') return { entries, leafId };
      if (type === 'get_available_models') return { models: [] };
      if (type === 'get_commands') return { commands: outcome === 'unsupported' ? [] : [{ name: '_desktop_retry', source: 'extension' }] };
      if (type === 'switch_session') { leafId = 'a2'; return {}; }
      if (type === 'desktop_restore_retry') {
        assert.deepEqual(args, { sessionId: 'source', expectedLeaf: 'a1', leafId: 'a2' });
        leafId = 'a2';
        return {};
      }
      if (type === 'prompt') {
        if (args?.message === '/_desktop_retry u2') {
          if (outcome !== 'cancelled') leafId = 'a1';
        } else if (args?.message !== '/permissions approve-for-me --session') {
          submitted.push(args!);
          if (outcome === 'rejected') throw new RpcCommandError('Submission rejected');
          if (outcome === 'uncertain') throw new Error('Runtime timed out');
          assert.equal(events.some(event => event.type === 'desktop_history'), true);
        }
      }
      return {};
    };
    transports.push(transport);
    return transport;
  }, hooks);
  return { pool, events, submitted, image, transports };
}

test('retry stays in the same worker/session, excludes the old turn and retains images', async () => {
  const { pool, events, submitted, image } = retryFixture();
  const worker = await pool.open('node', 'step', 'cwd', {});
  worker.permissionPreset = 'approve-for-me';
  await pool.retryLatest(worker, 'u2', 'edited');
  assert.equal(pool.active, worker);
  assert.equal(pool.workers.size, 1);
  assert.equal(worker.state?.sessionId, 'source');
  assert.equal(worker.permissionPreset, 'approve-for-me');
  assert.deepEqual(events.find(event => event.type === 'desktop_history')?.messages.map((message: { content: unknown }) => message.content), ['same', 'earlier']);
  assert.deepEqual(submitted, [{ message: 'edited', images: [image] }]);
  assert.equal(worker.submissions, 0);
});
test('retry prepares only attachment-free init through execution-time detection', async () => {
  for (const withImages of [false, true]) {
    const { pool, submitted, image } = retryFixture('success', withImages);
    const worker = await pool.open('node', 'step', process.cwd(), {});
    await pool.retryLatest(worker, 'u2', '/init');
    if (withImages) assert.deepEqual(submitted, [{ message: '/init', images: [image] }]);
    else assert.match(String(submitted[0].message), /Desktop project AI instructions \(\/init\)/);
    assert.equal(worker.submissions, 0);
    await pool.stopAll();
  }
});
test('retry rejects old and forged entries before navigating', async () => {
  const { pool, events, submitted } = retryFixture();
  const worker = await pool.open('node', 'step', 'cwd', {});
  await assert.rejects(pool.retryLatest(worker, 'u1', 'edited'), /most recent/);
  await assert.rejects(pool.retryLatest(worker, 'forged', 'edited'), /most recent/);
  assert.equal(events.some(event => event.type === 'desktop_history'), false);
  assert.deepEqual(submitted, []);
});
test('cancelled navigation never submits an edited prompt', async () => {
  const { pool, submitted } = retryFixture('cancelled');
  const worker = await pool.open('node', 'step', 'cwd', {});
  await assert.rejects(pool.retryLatest(worker, 'u2', 'edited'), /restore the edit point/);
  assert.equal(worker.messages.length, 4);
  assert.deepEqual(submitted, []);
});
test('missing edit extension and busy workers fail before history changes', async () => {
  const { pool, submitted } = retryFixture('unsupported');
  const worker = await pool.open('node', 'step', 'cwd', {});
  await assert.rejects(pool.retryLatest(worker, 'u2', 'edited'), /does not support/);
  worker.busy = true;
  await assert.rejects(pool.retryLatest(worker, 'u2', 'edited'), /Stop/);
  assert.equal(worker.messages.length, 4);
  assert.deepEqual(submitted, []);
});
test('rejected submission without a persisted user turn restores history and permissions', async () => {
  const { pool, events } = retryFixture('rejected');
  const worker = await pool.open('node', 'step', 'cwd', {});
  worker.permissionPreset = 'approve-for-me';
  await assert.rejects(pool.retryLatest(worker, 'u2', 'edited'), /Submission rejected/);
  assert.equal(worker.leafId, 'a2');
  assert.equal(worker.messages.length, 4);
  assert.equal(events.filter(event => event.type === 'desktop_history').length, 2);
  assert.equal(worker.submissions, 0);
});
test('resident retry restores the same generation only after a confirmed rejection', async () => {
  for (const outcome of ['rejected', 'uncertain'] as const) {
    const { pool, events, transports, submitted } = retryFixture(outcome, false, {
      pluginsReset: () => assert.fail('Resident history restore must not reset plugin leases'),
    }, true);
    const worker = await pool.open('node', 'step', 'cwd', {});
    worker.permissionPreset = 'approve-for-me';
    const calls = transports[0].calls;
    const previousSwitches = calls.filter(type => type === 'switch_session').length;
    await assert.rejects(pool.retryLatest(worker, 'u2', 'edited'), /Submission rejected|Runtime timed out/);
    assert.equal(worker.leafId, outcome === 'rejected' ? 'a2' : 'a1');
    assert.equal(calls.includes('desktop_restore_retry'), outcome === 'rejected');
    assert.equal(calls.filter(type => type === 'switch_session').length, previousSwitches);
    assert.equal(events.filter(event => event.type === 'desktop_history').length, outcome === 'rejected' ? 2 : 1);
    assert.deepEqual(submitted, [{ message: 'edited' }]);
    assert.equal(worker.submissions, 0);
  }
});
test('legacy retry does not navigate history or restore permissions after an ambiguous dispatch', async () => {
  const { pool, transports, events, submitted } = retryFixture('uncertain');
  const worker = await pool.open('node', 'step', 'cwd', {});
  worker.permissionPreset = 'approve-for-me';
  const previousSwitches = transports[0].calls.filter(type => type === 'switch_session').length;
  await assert.rejects(pool.retryLatest(worker, 'u2', 'edited'), /Runtime timed out/);
  assert.equal(worker.leafId, 'a1');
  assert.equal(transports[0].calls.filter(type => type === 'switch_session').length, previousSwitches);
  assert.equal(events.filter(event => event.type === 'desktop_history').length, 1);
  assert.deepEqual(submitted, [{ message: 'edited', images: [{ type: 'image', data: 'fixture', mimeType: 'image/png' }] }]);
  assert.equal(worker.submissions, 0);
});
for (const change of ['transport', 'completed stop', 'permission'] as const) {
  test(`a rejected retry cannot restore the old leaf after ${change} changes`, async () => {
    const { pool, transports, events } = retryFixture('rejected');
    const worker = await pool.open('node', 'step', 'cwd', {});
    worker.permissionPreset = 'approve-for-me';
    const transport = transports[0], oldRequest = transport.request;
    transport.request = async (type, args) => {
      try { return await oldRequest(type, args); }
      catch (error) {
        if (type !== 'prompt' || args?.message !== 'edited') throw error;
        transport.request = async (name, value) => {
          const reply = await oldRequest(name, value);
          if (name === 'get_entries') {
            if (change === 'transport') worker.rpc = new Transport(() => {}, 'replacement');
            if (change === 'completed stop') worker.stopRevision = 1;
            if (change === 'permission') worker.permissionPreset = 'ask';
          }
          return reply;
        };
        throw error;
      }
    };
    const previousSwitches = transport.calls.filter(type => type === 'switch_session').length;
    await assert.rejects(pool.retryLatest(worker, 'u2', 'edited'), /Submission rejected/);
    assert.equal(transport.calls.filter(type => type === 'switch_session').length, previousSwitches);
    assert.equal(events.filter(event => event.type === 'desktop_history').length, 1);
    assert.equal(worker.submissions, 0);
  });
}
test('rejected retry resets hosted leases and rebinds the restored startup epoch before model and host readiness', { timeout: 10000 }, async t => {
  const steps: string[] = [];
  let release!: () => void;
  const heldPlugins = new Promise<void>(resolve => { release = resolve; });
  t.after(() => release());
  const { pool, transports } = retryFixture('rejected', false, {
    pluginsReset: () => { steps.push('host-reset'); },
    pluginsReady: async worker => {
      if (!worker.startup) return;
      assert.equal(worker.startup.targetBound, true);
      assert.equal(worker.startup.modelReady, true);
      steps.push('plugins');
      await heldPlugins;
    },
  });
  try {
    const worker = await pool.open('node', 'step', 'cwd', {});
    worker.permissionPreset = 'approve-for-me';
    let startup: RuntimeStartup = { protocol: 1, runtimeId: worker.id, sessionId: 'source',
      startupEpoch: randomUUID(), configurationRevision: randomUUID(), catalogRevision: 1,
      targetBound: true, modelReady: true, cleanupConfirmed: true, discovery: 'ready', tools: [], coreReadyAt: 1 };
    const previousEpoch = startup.startupEpoch;
    worker.startup = { ...startup };
    worker.startupConfigurationRevision = startup.configurationRevision;
    const request = transports[0].request.bind(transports[0]);
    transports[0].request = async (type, args) => {
      if (type === 'get_state') return { ...await request(type, args), desktopStartup: { ...startup } };
      if (type === 'desktop_startup') {
        if (args?.action === 'bind') {
          assert.equal(args.startupEpoch, startup.startupEpoch);
          assert.equal(args.sessionId, startup.sessionId);
          assert.equal(startup.targetBound, false);
          steps.push('bind');
          startup = { ...startup, targetBound: true };
        } else if (args?.action === 'model') {
          assert.equal(args.startupEpoch, startup.startupEpoch);
          assert.equal(startup.targetBound, true);
          steps.push('model');
          startup = { ...startup, modelReady: true, discovery: 'ready' };
        } else assert.equal(args?.action, 'state');
        return { ...startup };
      }
      if (type === 'switch_session') {
        assert.equal(steps.at(-1), 'host-reset');
        steps.push('switch');
        const restored = await request(type, args);
        startup = { ...startup, startupEpoch: randomUUID(), targetBound: false, modelReady: false,
          discovery: 'waiting' };
        return restored;
      }
      if (type === 'prompt' && args?.message === '/permissions approve-for-me --session') steps.push('permissions');
      return request(type, args);
    };
    await assert.rejects(pool.retryLatest(worker, 'u2', 'edited'), /Submission rejected/);
    assert.deepEqual(steps, ['host-reset', 'switch', 'permissions', 'bind', 'model', 'plugins']);
    assert.notEqual(worker.startup?.startupEpoch, previousEpoch);
    assert.equal(worker.startup?.startupEpoch, startup.startupEpoch);
    assert.equal(worker.state?.desktopStartup?.startupEpoch, startup.startupEpoch);
    assert.equal(worker.leafId, 'a2');
    assert.equal(worker.messages.length, 4);
    assert.equal(worker.submissions, 0);
    await pool.assertExecutionReady(worker);
  } finally { release(); await pool.stopAll(); }
});

test('clone is prepared in a different worker and preserves the source and permissions', async () => {
  const { pool, transports } = branchFixture();
  const source = await pool.open('node', 'step', 'cwd', {});
  const originalMessages = source.messages;
  const branch = await pool.open('node', 'step', 'cwd', {}, 'source.jsonl',
    { kind: 'clone', entryId: 'a1', leafId: 'a1', permissionPreset: 'approve-for-me' });
  assert.notEqual(branch.id, source.id);
  assert.equal(pool.active, branch);
  assert.equal(source.state?.sessionId, 'source');
  assert.equal(source.messages, originalMessages);
  assert.equal(transports[0].calls.includes('clone'), false);
  assert.equal(transports[1].calls.includes('clone'), true);
  assert.equal(transports[1].calls.includes('prompt'), true);
  assert.equal(transports[0].startEnv.STEPCODE_DESKTOP_BRANCH_SOURCE, undefined);
  assert.equal(transports[1].startEnv.STEPCODE_DESKTOP_BRANCH_SOURCE, resolve('source.jsonl'));
  assert.equal(transports[0].stopped, false);
  await pool.stopAll();
});

test('prepared copies open without cloning or clearing the source unread state', async () => {
  const { pool, transports, open } = fixture();
  const source = await open();
  pool.unreadSessionIds.add(source.state!.sessionId!);
  const copy = await pool.open('node', 'step', 'cwd', {}, 'copy.jsonl',
    { kind: 'open-copy', sessionId: 'session-1', name: 'Copied session' });
  assert.notEqual(copy.id, source.id);
  assert.equal(pool.active, copy);
  assert.equal(pool.unreadSessionIds.has(source.state!.sessionId!), true);
  assert.equal(transports[0].calls.includes('clone'), false);
  assert.equal(transports[1].calls.includes('clone'), false);
  assert.equal(transports[1].calls.includes('switch_session'), true);
  assert.equal(transports[1].startEnv.STEPCODE_DESKTOP_BRANCH_SOURCE, undefined);
  assert.equal(transports[0].stopped, false);
  await pool.stopAll();
});

test('prepared copies reject a mismatched saved identity without replacing the active worker', async () => {
  const { pool, transports, open } = fixture();
  const source = await open();
  await assert.rejects(pool.open('node', 'step', 'cwd', {}, 'copy.jsonl',
    { kind: 'open-copy', sessionId: 'forged' }), /identity changed/);
  assert.equal(pool.active, source);
  assert.equal(pool.workers.size, 1);
  assert.equal(transports[1].stopped, true);
  await pool.stopAll();
});

test('a prepared branch does not send an inherited Full Access grant to the new lane', async () => {
  const { pool, transports, open } = fixture();
  await open();
  await pool.open('node', 'step', 'cwd', {}, 'copy.jsonl',
    { kind: 'open-copy', sessionId: 'session-1', permissionPreset: 'full-access' });
  assert.equal(transports[1].calls.includes('prompt'), false);
  await pool.stopAll();
});

for (const outcome of ['opened', 'declined', 'substituted', 'unknown'] as const) {
  test(`a prepared copy preserves resident admission and fallback rules: ${outcome}`, async () => {
    const sourcePath = resolve('source.jsonl'), copyPath = resolve('copy.jsonl');
    const transports: Transport[] = [], writes: string[] = [], opened: string[] = [];
    let retire!: () => void;
    const residentRetired = new Promise<void>(resolve => { retire = resolve; });
    const pool = new SessionRuntimes(() => {}, receive => {
      const transport = new Transport(receive, transports.length ? 'copy' : 'source');
      transports.push(transport);
      if (transports.length !== 2) return transport;
      const request = transport.request.bind(transport);
      return Object.assign(transport, {
        residentRetired,
        openBound: async (input: { sessionFile?: string; sessionId?: string }) => {
          assert.equal(input.sessionFile, copyPath);
          assert.equal(input.sessionId, 'copy');
          if (outcome === 'unknown') throw new Error('Copy open reply lost');
          return outcome !== 'declined';
        },
        request: async (type: string, args?: Record<string, unknown>) => {
          if (type === 'get_state' && outcome === 'substituted') return { sessionId: 'source', sessionFile: sourcePath };
          if (type === 'get_commands') return { commands: [{ name: 'permissions', source: 'extension' }] };
          if (type === 'prompt') writes.push(String(args?.message));
          if (type === 'set_session_name') writes.push(String(args?.name));
          return request(type, args);
        },
        stop: async () => {
          if (outcome === 'unknown') throw new Error('Copy release unconfirmed');
          transport.stopped = true;
        },
      });
    }, { desktopHookOpened: worker => { opened.push(worker.state!.sessionId!); } });
    try {
      const source = await pool.open('node', 'step', 'workspace', {}, sourcePath);
      const admission = pool.open('node', 'step', 'workspace', {}, copyPath,
        { kind: 'open-copy', sessionId: 'copy', name: 'Copied name', permissionPreset: 'approve-for-me' });
      if (outcome === 'opened' || outcome === 'declined') {
        const copy = await admission;
        assert.equal(pool.active, copy);
        assert.equal(copy.state?.sessionId, 'copy');
        assert.deepEqual(writes, ['/permissions approve-for-me --session', 'Copied name']);
        assert.deepEqual(opened, ['source', 'copy']);
      } else {
        await assert.rejects(admission, outcome === 'unknown' ? /release unconfirmed/ : /identity changed/);
        assert.deepEqual(writes, []);
        assert.deepEqual(opened, ['source']);
        assert.equal(pool.active, source);
        if (outcome === 'unknown') {
          assert.equal(pool.hasSessionRetirement(undefined, copyPath), true);
          assert.equal(pool.hasSessionRetirement('copy'), true);
          assert.equal(pool.hasSessionRetirement('source', sourcePath), false);
          await assert.rejects(pool.prepareSaved('node', 'step', 'workspace', {}, { id: 'copy', path: copyPath }),
            /runtime-cleanup-unconfirmed/);
          assert.equal(transports.length, 2);
          retire();
          await residentRetired;
          assert.equal(pool.hasSessionRetirement('copy', copyPath), false);
        } else assert.equal(transports[1].stopped, true);
      }
      assert.equal(transports[1].startArgs.length > 0, outcome === 'declined');
      assert.equal(transports[1].calls.includes('switch_session'), outcome === 'declined');
      assert.equal(transports[0].stopped, false);
    } finally { await pool.stopAll(); }
  });
}

test('fork prepares a new empty route without the selected question or answer', async () => {
  const { pool, transports } = branchFixture();
  const source = await pool.open('node', 'step', 'cwd', {});
  const branch = await pool.open('node', 'step', 'cwd', {}, 'source.jsonl', { kind: 'fork', entryId: 'u1', leafId: 'a1' });
  assert.deepEqual(branch.messages, []);
  assert.equal(source.messages.length, 2);
  assert.equal(transports[0].calls.includes('fork'), false);
  await pool.stopAll();
});

test('cancelled or stale branches dispose the new worker and leave the source active', async () => {
  for (const outcome of ['cancelled', 'changed'] as const) {
    const { pool, transports } = branchFixture(outcome);
    const source = await pool.open('node', 'step', 'cwd', {});
    await assert.rejects(pool.open('node', 'step', 'cwd', {}, 'source.jsonl',
      { kind: 'clone', entryId: 'a1', leafId: 'a1' }), /cancelled|changed/);
    assert.equal(pool.active, source);
    assert.equal(pool.workers.size, 1);
    assert.equal(transports[1].stopped, true);
    assert.equal(transports[0].stopped, false);
    await pool.stopAll();
  }
});

test('session workers append shared-workspace rules without replacing project or product instructions', async () => {
  const { pool, transports, open } = fixture();
  const worker = await open();
  assert.deepEqual(transports[0].startArgs, ['--include-live-events', '--append-system-prompt', desktopSystemPolicy(worker.cwd)]);
  assert.ok(desktopSystemPolicy('/Work/中文 project', 'darwin').includes('Platform: darwin'));
  assert.ok(desktopSystemPolicy('/Work/中文 project', 'darwin').includes(JSON.stringify('/Work/中文 project')));
  assert.ok(WORKSPACE_POLICY.includes('Re-read the current file'));
  assert.ok(WORKSPACE_POLICY.includes('paths or hunks'));
  assert.ok(WORKSPACE_POLICY.includes('do not assume'));
  assert.ok(DESKTOP_SYSTEM_POLICY.includes(WORKSPACE_POLICY));
  assert.ok(DESKTOP_SYSTEM_POLICY.includes('[Open preview](http://localhost:8765/)'));
  assert.ok(DESKTOP_SYSTEM_POLICY.includes('Do not probe Desktop'));
  assert.ok(DESKTOP_SYSTEM_POLICY.includes('Only publish when the user explicitly requests it'));
  assert.ok(DESKTOP_SYSTEM_POLICY.includes(DESKTOP_CRON_POLICY));
  assert.ok(DESKTOP_CRON_POLICY.includes('recurring=true does not make a job durable'));
  assert.ok(DESKTOP_CRON_POLICY.includes('prefer cron_create with durable=true'));
  assert.ok(DESKTOP_CRON_POLICY.includes('Do not silently retry as temporary'));
  assert.ok(DESKTOP_CRON_POLICY.includes('read-only'));
  assert.ok(DESKTOP_CRON_POLICY.includes('ask for authorization before recreating'));
  await pool.stopAll();
});

test('workers keep separate histories and approvals across navigation and targeted stop', async () => {
  const { pool, transports, events, open } = fixture();
  const a = await open();
  transports[0].receive({ type: 'agent_start' });
  const b = await open('other');
  transports[1].receive({ type: 'agent_start' });
  transports[0].receive({ type: 'message_start', message: { role: 'user', content: 'only A', timestamp: 1 } });
  transports[1].receive({ type: 'message_start', message: { role: 'user', content: 'only B', timestamp: 2 } });
  transports[0].receive({ type: 'extension_ui_request', method: 'confirm', id: 'same-id' });
  transports[1].receive({ type: 'extension_ui_request', method: 'confirm', id: 'same-id' });
  assert.equal(pool.active, b);
  assert.equal(a.messages[0].content, 'only A');
  assert.equal(b.messages[0].content, 'only B');
  assert.equal(a.pendingUI.get('same-id')?.runtimeId, a.id);
  assert.equal(b.pendingUI.get('same-id')?.runtimeId, b.id);
  assert.deepEqual(pool.summaries().map(summary => summary.status), ['waiting', 'waiting']);
  await pool.require(b.id).rpc.request('abort');
  assert.ok(transports[1].calls.includes('abort'));
  assert.ok(!transports[0].calls.includes('abort'));
  assert.equal(transports[0].stopped, false);
  assert.ok(events.some(event => event.type === 'message_start' && event.runtimeId === a.id));
  await assert.rejects(pool.assertAllIdle(), /Stop/);
  await pool.stopAll();
});

test('Desktop confirmation arrival prevents a delayed snapshot from hiding the live request', async () => {
  const { pool, events, open } = fixture();
  try {
    const worker = await open();
    worker.permissionPreset = 'full-access';
    const revision = new MessageRevision();
    const before = { runtimeId: worker.id, runtimeRevision: worker.revision, requests: [] };
    assert.equal(revision.acceptSnapshot(before), true);
    const pending = pool.confirm(worker, 'Plugin account authorization', 'Explicit approval is required');
    const request = [...worker.pendingUI.values()][0];
    const arrival = events.find(event => event.type === 'extension_ui_request' && event.id === request.id)!;
    assert.equal(revision.acceptEvent(arrival), true);
    assert.equal(arrival.runtimeRevision, worker.revision);
    assert.equal(revision.acceptSnapshot(before), false);
    assert.equal(worker.pendingUI.has(request.id), true);
    pool.respondToRequest(worker, { id: request.id, confirmed: true });
    assert.equal(await pending, true);
  } finally { await pool.stopAll(); }
});

test('Desktop confirmation cancellation prevents a delayed snapshot from restoring an expired request', async () => {
  const { pool, events, open } = fixture();
  try {
    const worker = await open(), controller = new AbortController();
    const pending = pool.confirm(worker, 'Plugin account authorization', 'Explicit approval is required', controller.signal);
    const request = [...worker.pendingUI.values()][0];
    const revision = new MessageRevision();
    const waiting = { runtimeId: worker.id, runtimeRevision: worker.revision };
    assert.equal(revision.acceptSnapshot(waiting), true);
    controller.abort();
    assert.equal(await pending, false);
    const expiry = events.find(event => event.type === 'desktop_ui_expired' && event.id === request.id)!;
    assert.equal(revision.acceptEvent(expiry), true);
    assert.equal(expiry.runtimeRevision, worker.revision);
    assert.equal(revision.acceptSnapshot(waiting), false);
    assert.equal(worker.pendingUI.size, 0);
  } finally { await pool.stopAll(); }
});

test('Desktop confirmation answers advance snapshots without answering the native transport', async () => {
  const { pool, transports, open } = fixture();
  try {
    const worker = await open();
    const pending = pool.confirm(worker, 'Plugin account authorization', 'Explicit approval is required');
    const request = [...worker.pendingUI.values()][0];
    const waiting = { runtimeId: worker.id, runtimeRevision: worker.revision };
    pool.respondToRequest(worker, { id: request.id, confirmed: true });
    assert.equal(await pending, true);
    const revision = new MessageRevision();
    assert.equal(revision.acceptSnapshot({ runtimeId: worker.id, runtimeRevision: worker.revision }), true);
    assert.equal(revision.acceptSnapshot(waiting), false);
    assert.equal(worker.pendingUI.size, 0);
    assert.deepEqual(transports[0].answers, []);
  } finally { await pool.stopAll(); }
});

test('disposed workers cannot deliver late events or receive stale commands', async () => {
  const { pool, transports, events, open } = fixture();
  const a = await open();
  await pool.remove(a);
  const before = events.length;
  transports[0].receive({ type: 'desktop_exit' });
  transports[0].receive({ type: 'message_start', message: { role: 'user', content: 'stale' } });
  assert.equal(events.length, before);
  assert.throws(() => pool.require(a.id), /not connected/);
});

test('crash is session scoped and leaves other running workers intact', async () => {
  const { pool, transports, open } = fixture();
  const a = await open();
  const b = await open();
  transports[1].receive({ type: 'agent_start' });
  transports[0].receive({ type: 'desktop_exit', code: 1 });
  assert.equal(a.status, 'disconnected');
  assert.equal(b.status, 'connected');
  assert.equal(pool.running, true);
  assert.deepEqual(pool.summaries().map(summary => summary.status), ['failed', 'running']);
  await pool.stopAll();
});

test('idle recycling retains active, running, pending and unpersisted workers', async () => {
  const { pool, transports, open } = fixture();
  const old = await open();
  old.messages = [{ role: 'user', content: 'persisted' }]; old.touched = 0;
  const running = await open();
  transports[1].receive({ type: 'agent_start' });
  const pending = await open();
  transports[2].receive({ type: 'extension_ui_request', method: 'confirm', id: 'approval' });
  const empty = await open();
  const active = await open();
  await pool.recycle();
  assert.ok(transports[0].stopped);
  for (const worker of [running, pending, empty, active]) assert.equal(pool.workers.get(worker.id), worker);
  await pool.stopAll();
});

test('snapshot read cannot overwrite a message arriving while queries are pending', async () => {
  const { pool, transports, open } = fixture();
  const a = await open();
  const original = transports[0].request.bind(transports[0]);
  let release!: () => void;
  transports[0].request = async type => {
    if (type === 'get_entries') await new Promise<void>(resolve => { release = resolve; });
    return original(type);
  };
  const read = pool.read(a);
  transports[0].receive({ type: 'agent_start' });
  transports[0].receive({ type: 'message_start', message: { role: 'user', content: 'new delta' } });
  release(); await read;
  assert.equal(a.messages[0].content, 'new delta');
  assert.equal(a.busy, true);
  await pool.stopAll();
});

test('background request timeout expires only its own worker and is not reset by navigation', async () => {
  const { pool, transports, events, open } = fixture();
  const a = await open();
  transports[0].receive({ type: 'extension_ui_request', method: 'confirm', id: 'timed', timeout: 20 });
  const b = await open();
  transports[1].receive({ type: 'extension_ui_request', method: 'confirm', id: 'timed' });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(a.pendingUI.size, 0);
  assert.equal(b.pendingUI.size, 1);
  assert.deepEqual(transports[0].answers, [{ id: 'timed', cancelled: true }]);
  assert.deepEqual(transports[1].answers, []);
  assert.ok(events.some(event => event.type === 'desktop_ui_expired' && event.runtimeId === a.id));
  await pool.stopAll();
});

test('reading committed history during a stream preserves the live assistant message', async () => {
  const { pool, transports, open } = fixture();
  const a = await open();
  transports[0].receive({ type: 'agent_start' });
  transports[0].receive({ type: 'message_start', message: { role: 'assistant', content: [{ type: 'text', text: 'live text' }] } });
  const original = transports[0].request.bind(transports[0]);
  transports[0].request = async type => type === 'get_state' ? { sessionId: 'session-0', sessionFile: 'session-0.jsonl', isStreaming: true } : original(type);
  await pool.read(a);
  assert.equal(JSON.stringify(a.messages), '[{"role":"assistant","content":[{"type":"text","text":"live text"}]}]');
  assert.equal(a.busy, true);
  await pool.stopAll();
});

test('feedback keeps committed turns during streaming but drops a changed leaf or session', async () => {
  const { pool, transports, open } = fixture();
  const worker = await open();
  try {
    const rpc = transports[0];
    const original = rpc.request.bind(rpc);
    rpc.request = async type => type === 'get_entries' ? { entries: [
      { type: 'message', id: 'user', parentId: null, message: { role: 'user', content: 'Saved turn' } },
      { type: 'message', id: 'reply', parentId: 'user', message: { role: 'assistant', content: [], stopReason: 'aborted' } },
    ], leafId: 'reply' } : original(type);
    await pool.read(worker);
    const saved = pool.feedbackSnapshot(worker);
    assert.equal(saved?.messages.length, 2);
    rpc.receive({ type: 'agent_start' });
    rpc.receive({ type: 'message_start', message: { role: 'user', content: 'Next turn' } });
    assert.equal(pool.feedbackEvidence(worker), undefined);
    assert.equal(pool.feedbackSnapshot(worker), saved);
    worker.leafId = 'different-leaf';
    assert.equal(pool.feedbackSnapshot(worker), undefined);
    worker.leafId = 'reply';
    worker.state = { ...worker.state!, sessionId: 'other-session' };
    assert.equal(pool.feedbackSnapshot(worker), undefined);
  } finally { await pool.stopAll(); }
});

test('successful background completion emits sound event once, never from restored history', async () => {
  const { pool, transports, events, open } = fixture();
  const a = await open();
  await open('foreground');
  transports[0].receive({ type: 'agent_start' });
  transports[0].receive({ type: 'message_end', message: { role: 'assistant', content: 'done', stopReason: 'stop' } });
  transports[0].receive({ type: 'agent_end' });
  transports[0].receive({ type: 'agent_end' });
  const completed = events.filter(event => event.type === 'desktop_task_completed');
  assert.equal(completed.length, 1);
  assert.equal(completed[0].runtimeId, a.id);
  assert.equal(pool.summaries()[0].status, 'completed');
  assert.ok(pool.unreadSessionIds.has(a.state!.sessionId!));
  assert.equal(taskOutcome([{ role: 'assistant', content: 'history', stopReason: 'stop' }]), 'completed');
  await pool.read(a);
  assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, 1);
  const calls = transports[0].calls.length;
  pool.activate(a);
  assert.equal(transports[0].calls.length, calls, 'Activating a resident worker does not query RPC');
  assert.equal(pool.summaries()[0].status, 'idle');
  assert.equal(pool.unreadSessionIds.size, 0);
  await pool.stopAll();
});
test('background Goal attention notifications wait for authoritative status and fire once', async () => {
  for (const status of ['complete', 'blocked', 'usage_limited', 'budget_limited', 'active', 'paused'] as const) {
    const { pool, transports, events, open } = fixture();
    const worker = await open();
    await open('foreground');
    const goal = { id: 'goal-1', sessionId: worker.state!.sessionId!, objective: 'Goal',
      status: 'active' as const, tokensUsed: 0, timeUsedSeconds: 0, iteration: 0,
      createdAt: '2026-10-11T00:00:00Z', updatedAt: '2026-10-11T00:00:00Z' };
    worker.launch = { plan: false, ultracode: false, goalArmed: false, goal };
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const original = transports[0].request.bind(transports[0]);
    transports[0].request = async (type, args) => {
      if (type === 'get_entries') {
        await gate;
        return { entries: [{ id: 'status', parentId: null, type: 'custom',
          customType: 'step-goal', data: { ...goal, status } }], leafId: 'status' };
      }
      return original(type, args);
    };
    try {
      transports[0].receive({ type: 'agent_start' });
      transports[0].receive({ type: 'message_end', message: { role: 'assistant', content: 'Stopped', stopReason: 'stop' } });
      transports[0].receive({ type: 'agent_end' });
      transports[0].receive({ type: 'agent_end' });
      assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, 0);
      release();
      await pool.readLaunch(worker);
      const expected = status === 'active' || status === 'paused' ? 0 : 1;
      assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, expected, status);
      assert.equal(pool.unreadSessionIds.has(goal.sessionId), expected === 1, status);
      await pool.readLaunch(worker);
      assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, expected, 'History refresh cannot repeat notifications');
    } finally { release(); await pool.stopAll(); }
  }
});

test('delayed Goal completion belongs only to the latest successful idle run', async () => {
  for (const status of ['complete', 'blocked', 'usage_limited', 'budget_limited'] as const) {
    for (const next of ['completed', 'running', 'failed', 'exited', 'replaced'] as const) {
      const { pool, transports, events, open } = fixture();
      const worker = await open();
      await open('foreground');
      const goal = { id: 'goal-1', sessionId: worker.state!.sessionId!, objective: 'Goal',
        status: 'active' as const, tokensUsed: 0, timeUsedSeconds: 0, iteration: 0,
        createdAt: '2026-10-11T00:00:00Z', updatedAt: '2026-10-11T00:00:00Z' };
      worker.launch = { plan: false, ultracode: false, goalArmed: false, goal };
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const original = transports[0].request.bind(transports[0]);
      transports[0].request = async (type, args) => {
        if (type === 'get_entries') {
          await gate;
          return { entries: [{ id: 'status', parentId: null, type: 'custom',
            customType: 'step-goal', data: { ...goal, status } }], leafId: 'status' };
        }
        return original(type, args);
      };
      try {
        transports[0].receive({ type: 'agent_start' });
        transports[0].receive({ type: 'message_end', message: { role: 'assistant', content: 'First', stopReason: 'stop' } });
        transports[0].receive({ type: 'agent_end' });
        if (next === 'exited') transports[0].receive({ type: 'desktop_exit', code: 1 });
        else if (next === 'replaced') worker.rpc = new Transport(() => {}, goal.sessionId);
        else {
          transports[0].receive({ type: 'agent_start' });
          if (next !== 'running') {
            transports[0].receive({ type: 'message_end', message: { role: 'assistant',
              content: 'Second', stopReason: next === 'failed' ? 'error' : 'stop' } });
            transports[0].receive({ type: 'agent_end' });
          }
        }
        assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, 0);
        release();
        await pool.readLaunch(worker);
        const expected = next === 'completed' ? 1 : 0;
        assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, expected, `${status}: ${next}`);
        assert.equal(pool.unreadSessionIds.has(goal.sessionId), expected === 1, `${status}: ${next}`);
        await pool.readLaunch(worker);
        assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, expected);
      } finally { release(); await pool.stopAll(); }
    }
  }
});

test('successive ordinary runs each emit one completion event', async () => {
  const { pool, transports, events, open } = fixture();
  await open();
  await open('foreground');
  for (let run = 1; run <= 2; run++) {
    transports[0].receive({ type: 'agent_start' });
    transports[0].receive({ type: 'message_end', message: { role: 'assistant', content: `Run ${run}`, stopReason: 'stop' } });
    transports[0].receive({ type: 'agent_end' });
    transports[0].receive({ type: 'agent_end' });
    assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, run);
  }
  await pool.stopAll();
});

test('foreground completion and restored successful history do not create unread dots', async () => {
  const { pool, transports, open } = fixture();
  const a = await open();
  a.messages = [{ role: 'assistant', content: 'old reply', stopReason: 'stop' }];
  assert.equal(pool.summaries()[0].status, 'idle');
  transports[0].receive({ type: 'agent_start' });
  transports[0].receive({ type: 'message_end', message: { role: 'assistant', content: 'new reply', stopReason: 'stop' } });
  transports[0].receive({ type: 'agent_end' });
  assert.equal(pool.summaries()[0].status, 'idle');
  assert.equal(pool.unreadSessionIds.size, 0);
  await pool.stopAll();
});

test('unread completion survives worker recycling and clears when the session reopens', async () => {
  const { pool, transports, open } = fixture();
  const a = await open();
  await open('other');
  transports[0].receive({ type: 'agent_start' });
  transports[0].receive({ type: 'message_end', message: { role: 'assistant', content: 'done', stopReason: 'stop' } });
  transports[0].receive({ type: 'agent_end' });
  const sessionId = a.state!.sessionId!;
  await pool.remove(a);
  assert.ok(pool.unreadSessionIds.has(sessionId));
  const replacement = await open();
  replacement.state = { ...replacement.state!, sessionId };
  pool.activate(replacement);
  assert.ok(!pool.unreadSessionIds.has(sessionId));
  await pool.stopAll();
});

test('abort, error, truncation and process exit never signal successful completion', async () => {
  for (const reason of ['aborted', 'error', 'length', 'manual', 'crash']) {
    const { pool, transports, events, open } = fixture();
    const worker = await open();
    transports[0].receive({ type: 'agent_start' });
    if (reason === 'manual') worker.interrupted = true;
    transports[0].receive({ type: 'message_end', message: { role: 'assistant', content: 'partial', stopReason: reason === 'manual' || reason === 'crash' ? 'stop' : reason } });
    if (reason === 'crash') transports[0].receive({ type: 'desktop_exit', code: 1 });
    transports[0].receive({ type: 'agent_end' });
    if (reason === 'error' || reason === 'length') assert.equal(worker.busy, true, reason);
    transports[0].receive({ type: 'agent_settled' });
    assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, 0, reason);
    assert.ok(['failed', 'interrupted'].includes(pool.summaries()[0].status), reason);
    await pool.stopAll();
  }
});
