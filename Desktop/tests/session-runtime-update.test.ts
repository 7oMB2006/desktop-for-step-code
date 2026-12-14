import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { SessionRuntimes, runtimeUpdateTarget, type RuntimeUpdateLease, type SessionRuntime, type WorkerTransport } from '../electron/session-runtimes';
import type { HistoryEntry } from '../electron/session-branching';
import type { TaskWorkspace } from '../electron/task-workspaces';
import type { Message, Model, PermissionPreset, RuntimeEvent, RuntimeState, SessionStats } from '../src/contracts';
import type { PluginUpdateRestorationFailure } from '../src/plugin-update';

const original: Model = { provider: 'fixture', id: 'original', name: 'Original' };
const fallback: Model = { provider: 'fixture', id: 'fallback', name: 'Fallback' };
const pending: Model = { provider: 'fixture', id: 'pending', name: 'Pending' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function history(messages: Message[], leafId = 'answer'): HistoryEntry[] {
  return messages.map((message, index) => ({
    id: index === messages.length - 1 ? leafId : 'question',
    parentId: index ? 'question' : null, type: 'message', message,
  }));
}

function stats(total: number): SessionStats {
  return { toolCalls: 0, assistantMessages: 1, tokens: { input: total, output: 0, cacheRead: 0, cacheWrite: 0, total } };
}

interface SavedSession {
  id: string;
  file: string;
  messages: Message[];
  entries: HistoryEntry[];
  leafId: string;
}

interface RestoreOptions {
  modelFalseSuccess?: boolean;
  effortFalseSuccess?: boolean;
  permissionFalseSuccess?: boolean;
  permissionResult?: PermissionPreset;
  startupPermission?: PermissionPreset;
  changedSession?: boolean;
  changedLeaf?: boolean;
  startupMetadata?: 'trusted' | 'foreign-session' | 'invocation';
  levels?: string[];
  configure?: (transport: UpdateTransport) => void;
}

class UpdateTransport implements WorkerTransport {
  calls: { type: string; args?: Record<string, unknown> }[] = [];
  startedIn: string[] = [];
  stopCalls = 0;
  updateStopCalls = 0;
  responses: Record<string, unknown>[] = [];
  state: RuntimeState;
  messages: Message[];
  entries: HistoryEntry[];
  leafId: string;
  models: Model[] = [original, fallback];
  stats = stats(20);

  constructor(
    readonly receive: (event: RuntimeEvent) => void,
    readonly session: SavedSession,
    readonly restoring: boolean,
    readonly options: RestoreOptions = {},
  ) {
    this.state = {
      sessionId: options.changedSession ? `${session.id}-changed` : session.id,
      sessionFile: session.file, isStreaming: false, isCompacting: false, pendingMessageCount: 0,
      model: restoring ? fallback : original, thinkingLevel: restoring ? 'low' : 'high',
    };
    this.messages = structuredClone(session.messages);
    this.entries = structuredClone(session.entries);
    this.leafId = options.changedLeaf ? 'changed-leaf' : session.leafId;
    if (options.changedLeaf) this.entries.push({ id: this.leafId, parentId: session.leafId, type: 'custom' });
    if (options.startupMetadata) {
      const capabilities = { id: 'capabilities', parentId: this.leafId, type: 'custom',
        customType: 'step.activity_capabilities', data: { version: 1,
          sessionId: options.startupMetadata === 'foreign-session' ? 'another-session' : session.id } };
      const discovery = { id: 'discovery', parentId: capabilities.id, type: 'custom',
        customType: 'step.activity', data: { version: 1, sessionId: session.id,
          kind: options.startupMetadata === 'invocation' ? 'plugin' : 'skill', stage: 'discovered' } };
      this.entries.push(capabilities, discovery);
      this.leafId = discovery.id;
    }
  }

  start(_node: string, _entry: string, cwd: string) { this.startedIn.push(cwd); }
  respond(value: Record<string, unknown>) { this.responses.push(value); }
  async stop() { this.stopCalls++; }
  async stopForUpdate() { this.updateStopCalls++; }
  permission(preset: PermissionPreset) {
    const label = { ask: 'Ask', 'approve-for-me': 'Approve for Me', 'full-access': 'Full Access' }[preset];
    this.receive({ type: 'extension_ui_request', method: 'setStatus',
      statusKey: 'step-permission', statusText: `Mode: ${label}` });
  }

  async request(type: string, args?: Record<string, unknown>): Promise<any> {
    this.calls.push({ type, args });
    switch (type) {
      case 'get_state': return structuredClone(this.state);
      case 'get_desktop_summary': return { sessionId: this.state.sessionId, status: { trusted: true } };
      case 'switch_session':
        if (this.options.startupPermission) this.permission(this.options.startupPermission);
        return {};
      case 'get_commands': return { commands: [{ name: 'permissions', source: 'extension' }] };
      case 'get_messages': return { messages: structuredClone(this.messages) };
      case 'get_available_models': return { models: structuredClone(this.models) };
      case 'get_session_stats': return structuredClone(this.stats);
      case 'get_entries': return { entries: structuredClone(this.entries), leafId: this.leafId };
      case 'get_available_thinking_levels': return { levels: this.options.levels ?? ['low', 'high'] };
      case 'set_model':
        if (!this.options.modelFalseSuccess) this.state.model = this.models.find(model =>
          model.provider === args?.provider && model.id === args?.modelId);
        return {};
      case 'set_thinking_level':
        if (!this.options.effortFalseSuccess) this.state.thinkingLevel = String(args?.level);
        return {};
      case 'prompt':
        if (!this.options.permissionFalseSuccess && args?.message === '/permissions ask --session')
          this.permission(this.options.permissionResult ?? 'ask');
        return {};
      default: return {};
    }
  }
}

async function fixture(t: TestContext, hooks: ConstructorParameters<typeof SessionRuntimes>[2] = {}) {
  const tempRoot = await realpath(tmpdir());
  const root = await mkdtemp(join(tempRoot, 'dfsc-runtime-update-'));
  const sessions = new Map<string, SavedSession>();
  const transports: UpdateTransport[] = [];
  const events: RuntimeEvent[] = [];
  let next: { session: SavedSession; restoring: boolean; options?: RestoreOptions } | undefined;
  const pool = new SessionRuntimes(event => events.push(event), receive => {
    assert.ok(next, 'Every transport launch must have an explicit saved session');
    const { session, restoring, options } = next;
    next = undefined;
    const transport = new UpdateTransport(receive, session, restoring, options);
    transports.push(transport);
    options?.configure?.(transport);
    return transport;
  }, hooks);
  t.after(async () => {
    await pool.stopAll();
    assert.equal(dirname(root), tempRoot);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  return {
    pool, transports, events,
    async open(name = `session-${sessions.size}`, task?: TaskWorkspace, options?: RestoreOptions) {
      const messages: Message[] = [
        { role: 'user', content: `Question for ${name}`, timestamp: 1 },
        { role: 'assistant', content: `Saved answer for ${name}`, timestamp: 2, stopReason: 'stop' },
      ];
      const session: SavedSession = { id: name, file: join(root, `${name}.jsonl`),
        messages, entries: history(messages), leafId: 'answer' };
      await writeFile(session.file, [
        JSON.stringify({ type: 'session', id: session.id }),
        ...session.entries.map(entry => JSON.stringify(entry)),
      ].join('\n') + '\n', 'utf8');
      sessions.set(name, session);
      next = { session, restoring: false, options };
      const worker = task ? await pool.prepare('node', 'step', root, {}, session.file, undefined, true, { sessionId: name, workspace: task })
        : await pool.open('node', 'step', root, {}, session.file);
      transports.at(-1)!.permission(options?.startupPermission ?? 'ask');
      return worker;
    },
    refresh(worker: SessionRuntime, options?: RestoreOptions) {
      const session = sessions.get(worker.state!.sessionId!);
      assert.ok(session);
      next = { session, restoring: true, options };
      return pool.refresh(worker, 'node', 'step', {});
    },
    restore(lease: RuntimeUpdateLease, options: RestoreOptions = {}) {
      const session = sessions.get(lease.sessionId);
      assert.ok(session);
      next = { session, restoring: true, options };
      return pool.restoreAfterUpdate(lease, 'node', 'step', {});
    },
  };
}

const hookTask: TaskWorkspace = {
  path: '/task', branch: 'task-branch', project: '/project', gitDirectory: '/project/.git/worktrees/task',
  directoryIdentity: '1:2', gitDirectoryIdentity: '3:4', projectGitIdentity: '5:6',
};

test('cold task open and refresh only announce the verified session on the new transport', async t => {
  const restored: WorkerTransport[] = [], opened: WorkerTransport[] = [];
  const f = await fixture(t, {
    validateWorkspace: async () => hookTask,
    taskWorkspaceRestored: async (worker, verified, pending) => {
      assert.equal(verified, hookTask);
      assert.equal(pending, false);
      restored.push(worker.rpc);
    },
    desktopHookOpened: worker => {
      assert.equal(restored.at(-1), worker.rpc);
      opened.push(worker.rpc);
    },
  });
  await assert.rejects(f.open('wrong-session', hookTask, { changedSession: true }), /identity changed during startup/);
  assert.equal(restored.length, 0);
  const worker = await f.open('bound-session', hookTask);
  assert.deepEqual(opened, [f.transports[1]]);
  await f.refresh(worker);
  assert.deepEqual(opened, [f.transports[1], f.transports[2]]);
  await assert.rejects(f.refresh(worker, { changedSession: true }), /identity changed during startup/);
  assert.deepEqual(restored, opened);
  assert.equal(worker.status, 'disconnected');
});

test('cold task open refuses altered binding metadata before starting the transport', async t => {
  const f = await fixture(t, { validateWorkspace: async () => ({ ...hookTask, gitDirectoryIdentity: '7:8' }) });
  await assert.rejects(f.open('bound-session', hookTask), /association changed during startup/);
  assert.deepEqual(f.transports.flatMap(transport => transport.startedIn), []);
});

async function release(pool: SessionRuntimes, worker: SessionRuntime) {
  const leases: RuntimeUpdateLease[] = [];
  await pool.releaseForUpdate([runtimeUpdateTarget(worker)], leases);
  assert.equal(leases.length, 1);
  assert.equal(pool.isReleasedForUpdate(leases[0]), true);
  return leases[0];
}

for (const operation of ['provider refresh', 'plugin restore'] as const) {
  test(`${operation} does not start a replacement after workspace validation rejects`, async t => {
    const targets: [string, string | undefined, string | undefined][] = [];
    const error = new Error('The task workspace no longer matches the saved session');
    let reject = false;
    const f = await fixture(t, { validateWorkspace: (cwd, sessionFile, sessionId) => {
      targets.push([cwd, sessionFile, sessionId]);
      if (reject) return Promise.reject(error);
    } });
    const worker = await f.open('task-session');
    const { cwd, state } = worker;
    assert.ok(state?.sessionFile);
    const { sessionFile, sessionId } = state;
    const originalFile = await readFile(sessionFile, 'utf8');
    assert.deepEqual(targets, [[cwd, sessionFile, undefined]]);

    reject = true;
    const replacing = operation === 'provider refresh'
      ? f.refresh(worker) : f.restore(await release(f.pool, worker));
    if (operation === 'provider refresh') await assert.rejects(replacing, error);
    else await assert.rejects(replacing, { code: 'runtime-open', cause: error });

    assert.deepEqual(targets, [[cwd, sessionFile, undefined], [cwd, sessionFile, sessionId]]);
    assert.deepEqual(f.transports.flatMap(transport => transport.startedIn), [cwd]);
    assert.equal(worker.status, 'disconnected');
    assert.equal(worker.cwd, cwd);
    assert.equal(worker.state?.sessionId, sessionId);
    assert.equal(worker.state?.sessionFile, sessionFile);
    assert.equal(await readFile(sessionFile, 'utf8'), originalFile);
  });
}

test('ordinary persisted sessions open, refresh and restore on the original workspace', async t => {
  const targets: [string, string | undefined, string | undefined][] = [];
  const f = await fixture(t, { validateWorkspace: (cwd, sessionFile, sessionId) => {
    targets.push([cwd, sessionFile, sessionId]);
    return undefined;
  } });
  const worker = await f.open('ordinary-session');
  const { cwd, state } = worker;
  const { sessionFile, sessionId } = state!;

  await f.refresh(worker);
  await f.restore(await release(f.pool, worker));

  assert.deepEqual(targets, [[cwd, sessionFile, undefined], [cwd, sessionFile, sessionId], [cwd, sessionFile, sessionId]]);
  assert.deepEqual(f.transports.map(transport => transport.startedIn), [[cwd], [cwd], [cwd]]);
  assert.equal(worker.status, 'connected');
  assert.equal(worker.cwd, cwd);
  assert.equal(worker.state?.sessionId, sessionId);
  assert.equal(worker.state?.sessionFile, sessionFile);
});

test('stopping during asynchronous workspace validation prevents the initial process from starting', { timeout: 10000 }, async t => {
  const validating = deferred<void>();
  const proceed = deferred<void>();
  const f = await fixture(t, { validateWorkspace: () => {
    validating.resolve();
    return proceed.promise;
  } });
  const opening = f.open();
  try {
    await Promise.race([validating.promise, opening.then(() => assert.fail('Process started before workspace validation'))]);
    await f.pool.stopAll();
  } finally { proceed.resolve(); }

  await assert.rejects(opening, /Session runtime stopped during startup/);
  assert.deepEqual(f.transports.flatMap(transport => transport.startedIn), []);
  assert.equal(f.pool.workers.size, 0);
});

test('a removed runtime remains a resource-write blocker until its transport exits', async t => {
  const f = await fixture(t);
  const worker = await f.open();
  const done = deferred<void>();
  worker.rpc.stop = () => done.promise;
  const stopping = f.pool.remove(worker);
  assert.equal(f.pool.workers.has(worker.id), false);
  await assert.rejects(f.pool.assertUpdateIdle([]), /runtime-cleanup-unconfirmed/);
  done.resolve();
  await stopping;
  await f.pool.assertUpdateIdle([]);
});

test('a replacement during release validation cannot inherit the stop authorization', async t => {
  const f = await fixture(t);
  const first = await f.open('first'), second = await f.open('second');
  const leases: RuntimeUpdateLease[] = [];
  await assert.rejects(f.pool.releaseForUpdate([first, second].map(runtimeUpdateTarget), leases, async target => {
    if (target.worker === second) second.rpc = { ...second.rpc, stopForUpdate: async () => assert.fail('replacement stopped') };
  }), /runtime-changed/);
  assert.equal(leases.length, 1);
  assert.equal(leases[0].worker, first);
  assert.equal(f.transports[1].updateStopCalls, 0);
  second.rpc = f.transports[1];
});

for (const missing of ['file', 'empty-file', 'path-with-messages', 'path-with-leaf', 'empty-session'] as const) {
  test(`update refuses unavailable persisted history (${missing}) before stopping the runtime`, async t => {
    const f = await fixture(t);
    const worker = await f.open();
    const transport = f.transports[0];
    if (missing === 'file') await rm(worker.state!.sessionFile!);
    else if (missing === 'empty-file') await writeFile(worker.state!.sessionFile!, '');
    else {
      delete worker.state!.sessionFile;
      if (missing === 'path-with-leaf' || missing === 'empty-session') worker.messages = [];
      if (missing === 'empty-session') worker.leafId = undefined;
    }
    const savedMessages = worker.messages;
    const savedLeaf = worker.leafId;
    const leases: RuntimeUpdateLease[] = [];
    assert.throws(() => f.pool.assertUpdateRestorable(worker), /capability:runtime-history-unavailable/);
    await assert.rejects(f.pool.releaseForUpdate([runtimeUpdateTarget(worker)], leases), /capability:runtime-history-unavailable/);
    assert.deepEqual(leases, []);
    assert.equal(transport.updateStopCalls, 0);
    assert.equal(transport.stopCalls, 0);
    assert.equal(worker.status, 'connected');
    assert.equal(worker.mutating, false);
    assert.equal(worker.messages, savedMessages);
    assert.equal(worker.leafId, savedLeaf);
    assert.equal(f.pool.workers.get(worker.id), worker);
  });
}

test('background update restoration preserves navigation, unread state, recency and pending selection', async t => {
  const f = await fixture(t);
  const background = await f.open('background');
  const foreground = await f.open('foreground');
  const oldTransport = f.transports[0];
  background.pendingModel = { model: pending, thinkingLevel: 'medium' };
  background.touched = 123;
  foreground.touched = 456;
  f.pool.unreadSessionIds.add('background');
  f.pool.unreadSessionIds.add('foreground');
  f.pool.unreadSessionIds.add('unopened');
  const unread = [...f.pool.unreadSessionIds];
  const pendingModel = background.pendingModel;
  const file = await readFile(background.state!.sessionFile!, 'utf8');
  const lease = await release(f.pool, background);
  assert.equal(oldTransport.updateStopCalls, 1);
  assert.equal(oldTransport.stopCalls, 0);
  assert.equal(f.pool.activeId, foreground.id);
  assert.deepEqual([...f.pool.unreadSessionIds], unread);

  await f.restore(lease);

  const replacement = f.transports.at(-1)!;
  assert.notEqual(background.rpc, oldTransport);
  assert.equal(background.rpc, replacement);
  assert.equal(background.status, 'connected');
  assert.equal(background.mutating, false);
  assert.equal(background.state?.sessionId, 'background');
  assert.equal(background.state?.model?.id, original.id);
  assert.equal(background.state?.thinkingLevel, 'high');
  assert.equal(background.permissionPreset, 'ask');
  assert.equal(background.leafId, lease.leafId);
  assert.deepEqual(background.messages, lease.messages);
  assert.equal(background.pendingModel, pendingModel);
  assert.equal(background.touched, 123);
  assert.equal(foreground.touched, 456);
  assert.equal(f.pool.activeId, foreground.id);
  assert.deepEqual([...f.pool.unreadSessionIds], unread);
  assert.equal(f.pool.isReleasedForUpdate(lease), false);
  assert.equal(replacement.calls.some(call => call.type === 'switch_session' && call.args?.sessionPath === lease.sessionFile), true);
  assert.equal(replacement.calls.some(call => call.type === 'set_model'), true);
  assert.equal(replacement.calls.some(call => call.type === 'set_thinking_level' && call.args?.level === 'high'), true);
  assert.equal(replacement.calls.some(call => call.type === 'prompt' && call.args?.message === '/permissions ask --session'), true);
  assert.equal(await readFile(lease.sessionFile!, 'utf8'), file);
});

test('release after a completed turn restores its saved reply even if the Desktop leaf is stale', async t => {
  const f = await fixture(t);
  const worker = await f.open();
  const transport = f.transports[0];
  const question: Message = { role: 'user', content: 'New question', timestamp: 3 };
  const answer: Message = { role: 'assistant', content: 'Just finished', timestamp: 4, stopReason: 'stop' };
  const entries: HistoryEntry[] = [
    { id: 'new-question', parentId: 'answer', type: 'message', message: question },
    { id: 'new-answer', parentId: 'new-question', type: 'message', message: answer },
  ];
  await appendFile(transport.session.file, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
  transport.session.entries.push(...entries);
  transport.entries.push(...entries);
  transport.session.leafId = transport.leafId = 'new-answer';
  transport.receive({ type: 'message_end', message: question });
  transport.receive({ type: 'message_end', message: answer });
  await new Promise<void>(done => setImmediate(done));
  assert.equal(worker.leafId, 'answer');

  const lease = await release(f.pool, worker);
  assert.equal(lease.leafId, 'new-answer');
  assert.equal(lease.messages.at(-1)?.entryId, 'new-answer');
  await f.restore(lease, { startupMetadata: 'trusted' });

  assert.equal(worker.status, 'connected');
  assert.equal(worker.messages.at(-1)?.content, 'Just finished');
  assert.equal(worker.state?.sessionId, lease.sessionId);
});

test('release does not interrupt a runtime if its saved history cannot be read', async t => {
  const f = await fixture(t);
  const worker = await f.open();
  const transport = f.transports[0], request = transport.request.bind(transport);
  transport.request = (type, args) => type === 'get_entries' ? Promise.reject(new Error('Fixture read failed')) : request(type, args);
  const leases: RuntimeUpdateLease[] = [];
  await assert.rejects(f.pool.releaseForUpdate([runtimeUpdateTarget(worker)], leases), /capability:runtime-history-unavailable/);
  assert.deepEqual(leases, []);
  assert.equal(transport.updateStopCalls, 0);
  assert.equal(worker.status, 'connected');
});

test('update accepts only native startup metadata extending the original history branch', async t => {
  const f = await fixture(t);
  const worker = await f.open();
  const lease = await release(f.pool, worker);
  await f.restore(lease, { startupMetadata: 'trusted' });
  assert.equal(worker.status, 'connected');
  assert.equal(worker.state?.sessionId, lease.sessionId);
  assert.equal(worker.leafId, 'discovery');
  assert.deepEqual(worker.messages, lease.messages);
});

for (const startupMetadata of ['foreign-session', 'invocation'] as const) {
  test(`update rejects non-startup or foreign metadata (${startupMetadata})`, async t => {
    const f = await fixture(t);
    const worker = await f.open();
    const lease = await release(f.pool, worker);
    await assert.rejects(f.restore(lease, { startupMetadata }), { code: 'history' });
    assert.equal(worker.status, 'disconnected');
    assert.equal(worker.leafId, lease.leafId);
    assert.equal(worker.messages, lease.messages);
  });
}

const failedRestorations: { name: string; options: RestoreOptions; code: PluginUpdateRestorationFailure }[] = [
  { name: 'model false success', options: { modelFalseSuccess: true }, code: 'model' },
  { name: 'effort false success', options: { effortFalseSuccess: true }, code: 'model' },
  { name: 'permission false success', options: { permissionFalseSuccess: true }, code: 'permission' },
  { name: 'unexpected Full Access', options: { permissionResult: 'full-access' }, code: 'permission' },
  { name: 'session identity drift', options: { changedSession: true }, code: 'session-identity' },
  { name: 'history leaf drift', options: { changedLeaf: true }, code: 'history' },
  { name: 'unavailable effort', options: { levels: ['low'] }, code: 'model' },
];

for (const failure of failedRestorations) {
  test(`update rejects ${failure.name} and preserves the saved history`, async t => {
    const f = await fixture(t);
    const worker = await f.open();
    worker.pendingModel = { model: pending, thinkingLevel: 'medium' };
    worker.touched = 123;
    f.pool.unreadSessionIds.add(worker.state!.sessionId!);
    const file = await readFile(worker.state!.sessionFile!, 'utf8');
    const lease = await release(f.pool, worker);

    await assert.rejects(f.restore(lease, failure.options), { code: failure.code });

    assert.equal(worker.status, 'disconnected');
    assert.equal(worker.failed, true);
    assert.equal(worker.mutating, false);
    assert.equal(f.pool.workers.get(worker.id), worker);
    assert.equal(f.pool.activeId, worker.id);
    assert.deepEqual([...f.pool.unreadSessionIds], [lease.sessionId]);
    assert.equal(worker.state?.sessionId, lease.sessionId);
    assert.equal(worker.state?.sessionFile, lease.sessionFile);
    assert.equal(worker.state?.model?.id, original.id);
    assert.equal(worker.messages, lease.messages);
    assert.equal(worker.leafId, lease.leafId);
    assert.equal(worker.models, lease.models);
    assert.equal(worker.stats, lease.stats);
    assert.equal(worker.launch, lease.launch);
    assert.equal(worker.pendingModel, lease.pendingModel);
    assert.equal(worker.touched, lease.touched);
    assert.equal(f.pool.isReleasedForUpdate(lease), false);
    assert.equal(f.transports.at(-1)!.stopCalls, 1);
    assert.notEqual(worker.permissionPreset, 'full-access');
    assert.equal(await readFile(lease.sessionFile!, 'utf8'), file);
  });
}

test('a process-local Full Access grant is not replayed after update', async t => {
  const f = await fixture(t);
  const worker = await f.open();
  f.transports[0].permission('full-access');
  const lease = await release(f.pool, worker);

  await f.restore(lease, { startupPermission: 'ask' });

  assert.equal(worker.status, 'connected');
  assert.equal(worker.permissionPreset, 'ask');
  assert.equal(f.transports.at(-1)!.calls.some(call =>
    call.type === 'prompt' && String(call.args?.message).startsWith('/permissions')), false);
});

test('update accepts remembered Full Access from the new session without sending a permission command', async t => {
  const reads: [string, boolean][] = [];
  const f = await fixture(t, { hasRememberedFullAccess: async (cwd, trusted) => { reads.push([cwd, trusted]); return true; } });
  const worker = await f.open('remembered-full-access', undefined, { startupPermission: 'full-access' });
  const lease = await release(f.pool, worker);

  await f.restore(lease, { startupPermission: 'full-access' });

  assert.equal(worker.status, 'connected');
  assert.equal(worker.permissionPreset, 'full-access');
  assert.equal(worker.state?.sessionId, lease.sessionId);
  assert.deepEqual(worker.messages, lease.messages);
  assert.deepEqual(reads, [[worker.cwd, true]]);
  assert.equal(f.transports.at(-1)!.calls.some(call => call.type === 'prompt'), false);
});

test('update restores a lower tier for the session only when startup reads a higher default', async t => {
  const f = await fixture(t, { hasRememberedFullAccess: async () => assert.fail('The lower tier needs no Full Access proof') });
  const worker = await f.open();
  const lease = await release(f.pool, worker);

  await f.restore(lease, { startupPermission: 'full-access' });

  assert.equal(worker.status, 'connected');
  assert.equal(worker.permissionPreset, 'ask');
  assert.deepEqual(f.transports.at(-1)!.calls.filter(call => call.type === 'prompt'),
    [{ type: 'prompt', args: { message: '/permissions ask --session' } }]);
});

test('matching old and new Full Access statuses cannot stand in for a persisted acknowledgment', async t => {
  const f = await fixture(t, { hasRememberedFullAccess: async () => false });
  const worker = await f.open('transient-full-access', undefined, { startupPermission: 'full-access' });
  const lease = await release(f.pool, worker);

  await assert.rejects(f.restore(lease, { startupPermission: 'full-access' }), { code: 'permission' });

  assert.equal(worker.status, 'disconnected');
  assert.equal(worker.permissionPreset, undefined);
  assert.equal(f.transports.at(-1)!.calls.some(call => call.type === 'prompt'), false);
});

test('update refuses Full Access attestation from another session', async t => {
  let settingsReads = 0;
  const f = await fixture(t, { hasRememberedFullAccess: async () => { settingsReads++; return true; } });
  const worker = await f.open('full-access', undefined, { startupPermission: 'full-access' });
  const lease = await release(f.pool, worker);

  await assert.rejects(f.restore(lease, { startupPermission: 'full-access', configure: transport => {
    const request = transport.request.bind(transport);
    transport.request = async (type, args) => {
      if (type === 'get_desktop_summary') return { sessionId: 'another-session', status: { trusted: true } };
      return request(type, args);
    };
  } }), { code: 'permission' });
  assert.equal(settingsReads, 0);
  assert.equal(worker.status, 'disconnected');
});

test('a plugin restart cannot prompt for a new Full Access grant', async t => {
  const f = await fixture(t);
  const worker = await f.open('previous-full-access', undefined, { startupPermission: 'full-access' });
  const lease = await release(f.pool, worker);

  await f.restore(lease, { startupPermission: 'approve-for-me', configure: transport => {
    const request = transport.request.bind(transport);
    transport.request = async (type, args) => {
      if (type === 'switch_session') transport.receive({ type: 'extension_ui_request', method: 'select', id: 'grant',
        title: 'Enable full access?\n\nFixture', options: [
          'Yes, continue anyway \u2014 apply full access for this session',
          "Yes, and don't ask again \u2014 enable full access and remember this choice",
          'Cancel \u2014 go back without enabling full access',
        ] });
      return request(type, args);
    };
  } });

  assert.equal(worker.status, 'connected');
  assert.equal(worker.permissionPreset, 'approve-for-me');
  assert.equal(worker.pendingUI.size, 0);
  assert.deepEqual(f.transports.at(-1)!.responses, [{ id: 'grant', cancelled: true }]);
  assert.ok(!f.events.some(event => event.type === 'extension_ui_request' && event.id === 'grant'));
});

test('history failure remains identifiable even if stopping the replacement cannot be confirmed', async t => {
  const f = await fixture(t);
  const worker = await f.open();
  const lease = await release(f.pool, worker);

  await assert.rejects(f.restore(lease, { changedLeaf: true, configure: transport => {
    transport.stop = async () => {
      if (++transport.stopCalls === 1) throw new Error('Unexpected stop failure');
    };
  } }), { code: 'history' });

  assert.equal(worker.status, 'disconnected');
  assert.equal(f.pool.hasUnreleasedTransports, true);
  await assert.rejects(f.pool.assertUpdateIdle([]), /runtime-cleanup-unconfirmed/);
});

for (const delayedAt of ['rpc', 'decoration'] as const) {
  test(`a stale restore-time snapshot delayed at ${delayedAt} cannot replace the final restored state`, async t => {
    const held = deferred<void>();
    const unblock = deferred<Message[]>();
    const staleMessages: Message[] = [
      { role: 'user', content: 'Stale question', timestamp: 3 },
      { role: 'assistant', content: 'Stale answer', timestamp: 4, stopReason: 'stop' },
    ];
    const f = await fixture(t, { messages: async (_worker, messages) => {
      if (delayedAt === 'decoration' && messages[0]?.content === 'Stale question') {
        held.resolve();
        return unblock.promise;
      }
      return messages;
    } });
    const worker = await f.open();
    worker.pendingModel = { model: pending, thinkingLevel: 'medium' };
    worker.touched = 123;
    const lease = await release(f.pool, worker);
    let lateRead: Promise<void> | undefined;
    let replacement: UpdateTransport | undefined;
    let interceptEntries = false;

    try {
      await f.restore(lease, { configure: transport => {
        replacement = transport;
        const request = transport.request.bind(transport);
        transport.request = async (type, args) => {
          if (type === 'get_entries' && interceptEntries) {
            interceptEntries = false;
            const stale = { entries: structuredClone(transport.entries), leafId: transport.leafId };
            held.resolve();
            await unblock.promise;
            return stale;
          }
          if (type !== 'set_thinking_level' || lateRead) return request(type, args);
          const live = { state: transport.state, messages: transport.messages, entries: transport.entries,
            leafId: transport.leafId, models: transport.models, stats: transport.stats };
          transport.state = { ...transport.state, model: fallback, thinkingLevel: 'low' };
          transport.messages = staleMessages;
          transport.entries = history(staleMessages, 'stale-answer');
          transport.leafId = 'stale-answer';
          transport.models = [fallback];
          transport.stats = stats(999);
          interceptEntries = delayedAt === 'rpc';
          // Capture a concurrent internal read on the replacement transport, not an obsolete process.
          lateRead = f.pool.read(worker);
          Object.assign(transport, live);
          await held.promise;
          return request(type, args);
        };
      } });
      assert.ok(lateRead);
      assert.equal(worker.rpc, replacement);
      assert.equal(worker.operations, 1);
      assert.equal(worker.state?.model?.id, original.id);
      assert.equal(worker.state?.thinkingLevel, 'high');
      assert.equal(worker.leafId, lease.leafId);
      assert.equal(worker.touched, lease.touched);
      const restored = structuredClone({
        state: worker.state, messages: worker.messages, leafId: worker.leafId,
        models: worker.models, stats: worker.stats, launch: worker.launch, touched: worker.touched,
      });

      unblock.resolve(staleMessages);
      await lateRead;

      assert.equal(worker.operations, 0);
      assert.deepEqual({
        state: worker.state, messages: worker.messages, leafId: worker.leafId,
        models: worker.models, stats: worker.stats, launch: worker.launch, touched: worker.touched,
      }, restored);
      assert.equal(worker.pendingModel, lease.pendingModel);
      assert.equal(f.pool.activeId, worker.id);
    } finally {
      unblock.resolve(staleMessages);
      await lateRead;
    }
  });
}
