import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopHookBridge } from '../electron/desktop-hook-bridge';
import type { HookPolicyTicket, HookRuntimeOwner, HookRuntimeService } from '../electron/hook-runtime-service';
import type { SessionRuntime, WorkerTransport } from '../electron/session-runtimes';
import type { HookObservation, HookRuntimePayload } from '../src/hook-runtime-contract';
import type { RuntimeEvent } from '../src/contracts';

const projectRef = 'f'.repeat(64);
const nativeId = 'private-session-one';
const callId = 'private-raw-call';
const beforeDigest = '0'.repeat(64);
const afterDigest = '9'.repeat(64);
const taskPath = '/fixture/managed-task';
const rootScope = () => ({ source: 'local', sessionId: nativeId, runId: randomUUID(), unattended: false });
type Scope = ReturnType<typeof rootScope> & {
  parentRunId?: string; parentSessionId?: string; lane?: string; relatedSources?: string[];
};

async function until(check: () => boolean) {
  for (let i = 0; i < 40 && !check(); ++i) await delay(5);
  assert.ok(check(), 'expected the bridge to reach the fixture checkpoint');
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  const packets = new Map<string, Record<string, unknown>>();
  const nativeApprovalAnswers: Record<string, unknown>[] = [];
  const observes: { event: HookObservation; owner: HookRuntimeOwner; payload: HookRuntimePayload }[] = [];
  const pending: { localOnly: boolean; preformatted: boolean; signal: AbortSignal; resolve(value: boolean): void }[] = [];
  const requests: { type: string; owner: HookRuntimeOwner; payload: HookRuntimePayload }[] = [];
  let controller = new AbortController(), epoch = 0, ownership = 'local', interactive = true, externalOwner = false, supported = true;
  let decision: Partial<HookPolicyTicket> | undefined = {}, explicitRejection = false, localSessionApproval: string | undefined;
  let project: string | undefined = projectRef, registered = true, required = false;
  let beforeWait: Promise<void> | undefined, beforeRevalidate: (() => Promise<void>) | undefined;
  let readWorkspace: (() => Promise<string | undefined>) | undefined;
  const config = {
    set localSessionApproval(value: string | undefined) { localSessionApproval = value; },
    set policy(value: Partial<HookPolicyTicket> | undefined) { decision = value; },
    set explicitRejection(value: boolean) { explicitRejection = value; },
    set beforeWait(value: Promise<void> | undefined) { beforeWait = value; },
    set beforeRevalidate(value: (() => Promise<void>) | undefined) { beforeRevalidate = value; },
    set readWorkspace(value: (() => Promise<string | undefined>) | undefined) { readWorkspace = value; },
    set interactive(value: boolean) { interactive = value; },
    set supported(value: boolean) { supported = value; },
    set ownership(value: string) { ownership = value; },
    set externalOwner(value: boolean) { externalOwner = value; },
    set requiredWorkspace(value: boolean) { required = value; },
    workspace(value: string | undefined, listed = !!value) { project = value; registered = listed; },
    revoke() { controller.abort(); controller = new AbortController(); ++epoch; },
  };
  const service = {
    get signal() { return controller.signal; }, get epoch() { return epoch; },
    before: async (owner: HookRuntimeOwner, type: string, payload: HookRuntimePayload, support = true,
      rejected?: () => void) => {
      requests.push({ type, owner, payload });
      await beforeWait;
      if (explicitRejection) { rejected?.(); return undefined; }
      if (!supported && !support || !decision) return undefined;
      return { epoch, grants: [], projectRef: owner.projectRef, requireConfirmation: false, ...decision };
    },
    revalidate: async (_owner: HookRuntimeOwner, ticket: HookPolicyTicket) => {
      if (beforeRevalidate) await beforeRevalidate();
      return epoch === ticket.epoch;
    },
    observe: (owner: HookRuntimeOwner, event: HookObservation, payload: HookRuntimePayload) => observes.push({ event, owner, payload }),
  } as unknown as HookRuntimeService;
  const transport = { hookDecision: (id: string, value: Record<string, unknown>) => packets.set(id, value),
    respond: (value: Record<string, unknown>) => nativeApprovalAnswers.push(value) } as unknown as WorkerTransport;
  const worker = { state: { sessionId: nativeId }, rpc: transport } as SessionRuntime;
  const bridge = new DesktopHookBridge({ service, current: (w, rpc) => w.rpc === rpc,
    workspace: async () => readWorkspace ? readWorkspace() : project,
    registered: () => registered, requiredWorkspace: () => required, ownership: () => ownership, interactive: () => interactive,
    externalApprovalOwner: () => externalOwner,
    localSessionApproval: () => localSessionApproval,
    category: () => 'write', approve: (_worker, value, signal) => new Promise(resolve =>
      pending.push({ localOnly: value.localOnly, preformatted: value.preformatted, signal, resolve })) });
  const receive = (event: RuntimeEvent, w: SessionRuntime = worker, rpc: WorkerTransport = transport) =>
    bridge.receive(w, rpc, { version: 1, ...event });
  const request = async (scope: Scope, fields: Record<string, unknown>, opts: { worker?: SessionRuntime; rpc?: WorkerTransport } = {}) => {
    const id = randomUUID();
    receive({ type: 'desktop_hook_request', id, candidateDigest: beforeDigest, ...scope, ...fields }, opts.worker, opts.rpc);
    for (let i = 0; i < 15 && !packets.has(id); ++i) await delay(5);
    return packets.get(id);
  };
  const start = async (scope: Scope = rootScope()) => {
    const result = await request(scope, { phase: 'before-prompt' });
    assert.ok(result?.ticket);
    assert.deepEqual(await request(scope, { phase: 'commit', ticket: result.ticket }), { kind: 'continue' });
    receive({ ...scope, type: 'desktop_hook_event', event: 'run.started', payload: {} });
    return scope;
  };
  return { bridge, receive, worker, transport, request, start, observes, requests, pending, nativeApprovalAnswers, config };
}

test('Goal preview is bound to a verified local run, not a Goal status or a previous turn', async () => {
  const f = fixture();
  f.receive({ type: 'desktop_hook_ready' });
  const issue = () => f.bridge.issueLocalGoalApproval(f.worker, f.transport)!;
  const token = issue();
  const proof = (id: string) => createHash('sha256').update(`${token}:${id}`).digest('hex');
  const preview = () => f.bridge.localGoalPreviewRun(f.worker);
  const start = (source = 'goal', relatedSources: string[] = [], stale?: string) => {
    const scope = { ...rootScope(), source, relatedSources, unattended: true };
    f.receive({ ...scope, type: 'desktop_hook_event', event: 'run.started', payload: {},
      goalRunProof: stale ?? proof(scope.runId) });
    return scope;
  };
  f.config.interactive = false;
  const first = start();
  assert.ok(preview());
  f.receive({ ...first, type: 'desktop_hook_event', event: 'run.settled', payload: { status: 'completed' } });
  assert.equal(preview(), undefined);
  start('goal', [], proof(first.runId));
  assert.equal(preview(), undefined);
  for (const origin of ['remote', 'cron', 'external', 'queue']) {
    start(origin);
    assert.equal(preview(), undefined);
    start('goal', [origin]);
    assert.equal(preview(), undefined);
  }
  const next = start();
  assert.ok(preview());
  f.receive({ ...next, type: 'desktop_hook_event', event: 'turn.started', payload: { turn: 2 }, relatedSources: ['remote'] });
  assert.equal(preview(), undefined);
  start();
  assert.ok(preview());
  issue();
  start();
  assert.equal(preview(), undefined);
  await until(() => f.observes.length > 0);
  assert.ok(!JSON.stringify(f.observes).includes(proof(first.runId)));
});

test('the unnegotiated native bridge cannot admit an unknown required route', async () => {
  const f = fixture();
  f.config.supported = false;
  const scope = rootScope();
  assert.deepEqual(await f.request(scope, { phase: 'before-prompt' }), { kind: 'block' });
  await assert.rejects(f.bridge.ensureAdmission(f.worker, 'workflow'), /hooks:unsupported/u);
  f.receive({ type: 'desktop_hook_ready' });
  await f.bridge.ensureAdmission(f.worker, 'workflow');
});

test('only an affirmative prompt denial under the current owner is marked for queue recovery', async () => {
  const f = fixture();
  f.receive({ type: 'desktop_hook_ready' });
  const prompt = () => f.request({ ...rootScope(), source: 'queue' }, { phase: 'before-prompt' });
  f.config.policy = undefined;
  assert.deepEqual(await prompt(), { kind: 'block' });
  f.config.explicitRejection = true;
  assert.deepEqual(await prompt(), { kind: 'block', rejected: true });
  const wait = deferred<void>();
  f.config.beforeWait = wait.promise;
  const denied = prompt();
  await until(() => f.requests.length === 3);
  f.config.revoke();
  wait.resolve();
  assert.deepEqual(await denied, { kind: 'block' }, 'A stale decision cannot mark a cancelled admission');
});

test('negotiated bridge admission stays cheap for ordinary sessions but fails closed for an unavailable managed task', async () => {
  const f = fixture();
  f.receive({ type: 'desktop_hook_ready' });
  let reads = 0;
  f.config.readWorkspace = async () => { ++reads; return undefined; };
  await f.bridge.ensureAdmission(f.worker, 'local');
  assert.equal(reads, 0, 'ordinary ready admission leaves workspace checks to the native gate');
  f.config.requiredWorkspace = true;
  f.worker.cwd = taskPath;
  const admit = () => f.bridge.ensureAdmission(f.worker, 'local');
  const probe = () => f.request(rootScope(), { phase: 'before-prompt' });
  await assert.rejects(admit, /hooks:unavailable$/u);
  assert.deepEqual(await probe(), { kind: 'block' });
  assert.ok(reads > 0);
  const missed = reads;
  f.config.workspace(projectRef, false);
  f.config.readWorkspace = async () => { ++reads; return projectRef; };
  await assert.rejects(admit, /hooks:unavailable$/u);
  assert.deepEqual(await probe(), { kind: 'block' });
  assert.equal(reads, missed, 'an unregistered managed task cannot fall back to a matching project lookup');
  assert.equal(f.requests.length, 0);
  f.config.workspace(projectRef);
  await admit();
  await f.start();
  assert.ok(f.requests.length > 0);
  assert.ok(f.requests.every(row => row.owner.projectRef === projectRef && row.owner.taskWorktree === taskPath));
});

test('the same grant cannot silently replace the active task checkout or be transferred to another project', async () => {
  const f = fixture();
  f.config.requiredWorkspace = true;
  f.worker.cwd = taskPath;
  f.receive({ type: 'desktop_hook_ready' });
  f.bridge.sessionOpened(f.worker, 'local');
  await until(() => f.observes.length === 1);
  const owner = f.observes[0].owner;
  assert.equal(owner.taskWorktree, taskPath);
  assert.equal(await owner.verifyTaskWorkspace?.(), true);
  f.worker.cwd = `${taskPath}-replaced`;
  assert.equal(owner.current(), false);
  assert.equal(await owner.verifyTaskWorkspace?.(), false);
  await assert.rejects(f.bridge.ensureAdmission(f.worker, 'local'), /hooks:unavailable$/u);
  assert.deepEqual(await f.request(rootScope(), { phase: 'before-prompt' }), { kind: 'block' });
  f.worker.cwd = taskPath;
  f.config.workspace('1'.repeat(64));
  assert.equal(await owner.verifyTaskWorkspace?.(), false);
  await assert.rejects(f.bridge.ensureAdmission(f.worker, 'local'), /hooks:unavailable$/u);
  assert.deepEqual(await f.request(rootScope(), { phase: 'before-prompt' }), { kind: 'block' });
  f.config.workspace(projectRef);
  f.bridge.cancel(f.worker, true);
  await until(() => f.observes.at(-1)?.event === 'session.closed');
  const closed = f.observes.at(-1)!.owner;
  assert.equal(closed.taskWorktree, taskPath);
  assert.equal(await closed.verifyTaskWorkspace?.(), true, 'a valid just-closed task preserves detached delivery');
});

test('resuming an unchanged managed task after rollback does not replay session.opened', async () => {
  const f = fixture();
  f.config.requiredWorkspace = true;
  f.worker.cwd = taskPath;
  f.receive({ type: 'desktop_hook_ready' });
  f.bridge.sessionOpened(f.worker, 'local');
  await until(() => f.observes.length === 1);
  const owner = f.observes[0].owner;
  f.bridge.suspendWorkspace(f.worker);
  assert.equal(owner.signal.aborted, true);
  f.bridge.resumeWorkspace(f.worker);
  await f.bridge.ensureAdmission(f.worker, 'local');
  await f.start();
  await until(() => f.observes.some(row => row.event === 'run.started'));
  assert.deepEqual(f.observes.map(row => row.event), ['session.opened', 'run.started']);

  f.bridge.suspendWorkspace(f.worker);
  f.config.workspace('1'.repeat(64));
  f.bridge.resumeWorkspace(f.worker);
  await until(() => f.observes.some(row => row.event === 'session.opened' && row.owner.projectRef !== projectRef));
  assert.equal(f.observes.filter(row => row.event === 'session.opened').length, 2);
});

test('only a valid worker, run, call and final path may spend an amended permit, once', async () => {
  const f = fixture();
  f.receive({ type: 'desktop_hook_ready' });
  const scope = await f.start();
  f.config.policy = { path: 'replacement.txt' };
  const tool = { callId, toolName: 'write_file' };
  const propose = () => f.request(scope, { phase: 'before-tool', ...tool, path: 'before.txt' });
  const commit = (ticket: unknown, props: Record<string, unknown> = {}) => f.request(scope, {
    phase: 'commit', ...tool, path: 'replacement.txt', candidateDigest: afterDigest, ticket, ...props,
  });
  const first = await propose();
  assert.equal(first?.kind, 'amend');
  assert.deepEqual(await commit(first!.ticket, { path: 'other.txt' }), { kind: 'block' });
  assert.deepEqual(await commit(first!.ticket), { kind: 'block' });
  const second = await propose();
  assert.deepEqual(await commit(second!.ticket, { callId: 'different-native-tool-call' }), { kind: 'block' });
  assert.deepEqual(await commit(second!.ticket), { kind: 'continue' });
  assert.deepEqual(await commit(second!.ticket), { kind: 'block' });

  const third = await propose();
  const displacedTransport = { ...f.transport }, replacement = { ...f.worker, rpc: displacedTransport };
  f.receive({ type: 'desktop_hook_ready' }, replacement, displacedTransport);
  assert.deepEqual(await f.request(scope, { phase: 'commit', ...tool, path: 'replacement.txt', ticket: third!.ticket },
    { worker: replacement, rpc: displacedTransport }), { kind: 'block' });
  f.config.ownership = 'remote';
  assert.deepEqual(await commit(third!.ticket), { kind: 'block' });
});

test('Remote attach and detach preserve live run lineage without carrying old approvals or effects', async () => {
  const f = fixture();
  f.receive({ type: 'desktop_hook_ready' });
  f.bridge.sessionOpened(f.worker, 'local');
  const root = await f.start();
  const child = { ...rootScope(), source: 'subagent', sessionId: 'private-child-session', lane: 'private-lane',
    parentSessionId: root.sessionId, parentRunId: root.runId };
  await f.start(child);
  await until(() => f.observes.filter(row => row.event === 'run.started').length === 2);
  const started = f.observes.filter(row => row.event === 'run.started').map(row => row.owner);
  const candidate = { callId, toolName: 'write_file', path: 'before.txt' };
  const propose = (scope: Scope) => f.request(scope, { phase: 'before-tool', ...candidate });
  const commit = (scope: Scope, ticket: unknown) => f.request(scope, { phase: 'commit', ...candidate, ticket });
  f.config.policy = { requireConfirmation: true };
  const local = await propose(root);
  assert.equal(local?.kind, 'require-confirmation');
  const id = randomUUID();
  f.receive({ type: 'extension_ui_request', id, method: 'confirm', title: 'Approve write', message: 'Target: before.txt',
    desktopHook: { ...root, version: 1, ticket: local?.ticket, callId, path: candidate.path, candidateDigest: beforeDigest } });
  await until(() => f.pending.length === 1);

  const delayed = deferred<void>();
  f.config.beforeWait = delayed.promise;
  const calls = f.requests.length, oldRequest = propose(child);
  await until(() => f.requests.length > calls);
  f.config.ownership = 'remote';
  f.bridge.remoteOwnershipChanged(f.worker);
  assert.ok(started.every(owner => owner.signal.aborted && !owner.current()));
  assert.equal(f.pending[0].signal.aborted, true);
  f.config.beforeWait = undefined;
  f.config.policy = {};
  delayed.resolve();
  f.pending[0].resolve(true);
  await until(() => f.nativeApprovalAnswers.length === 1);
  assert.deepEqual(f.nativeApprovalAnswers[0], { id, cancelled: true });
  assert.deepEqual(await oldRequest, { kind: 'block' });
  assert.deepEqual(await commit(root, local?.ticket), { kind: 'block' });
  const remote = await propose(child);
  assert.equal(remote?.kind, 'continue');
  assert.deepEqual(await commit(child, remote?.ticket), { kind: 'continue' });
  const oldRemote = await propose(root);
  assert.ok(oldRemote?.ticket);

  f.config.ownership = 'local';
  f.bridge.remoteOwnershipChanged(f.worker);
  assert.deepEqual(await commit(root, oldRemote?.ticket), { kind: 'block' });
  const fresh = await propose(root);
  assert.equal(fresh?.kind, 'continue');
  assert.deepEqual(await commit(root, fresh?.ticket), { kind: 'continue' });
  for (const scope of [child, root]) f.receive({ ...scope, type: 'desktop_hook_event', event: 'run.settled', payload: { status: 'completed' } });
  await until(() => f.observes.filter(row => row.event === 'run.settled').length === 2);
  const [childEnd, rootEnd] = f.observes.filter(row => row.event === 'run.settled').map(row => row.owner);
  assert.equal(rootEnd.runRef, started[0].runRef);
  assert.equal(childEnd.runRef, started[1].runRef);
  assert.equal(childEnd.parentRunRef, rootEnd.runRef);
  assert.ok([childEnd, rootEnd].every(owner => owner.current() && !owner.signal.aborted));
  assert.deepEqual(f.observes.map(row => row.event), ['session.opened', 'run.started', 'run.started', 'run.settled', 'run.settled']);
});

test('Remote ownership cannot reuse a run across a transport or native session replacement', async t => {
  for (const replacement of ['transport', 'session'] as const) await t.test(replacement, async () => {
    const f = fixture();
    f.receive({ type: 'desktop_hook_ready' });
    const root = await f.start();
    await until(() => f.observes.length === 1);
    if (replacement === 'transport') {
      f.worker.rpc = { ...f.transport };
      f.receive({ type: 'desktop_hook_ready' }, f.worker, f.worker.rpc);
    } else f.worker.state = { ...f.worker.state!, sessionId: 'replacement-session' };
    f.config.ownership = 'remote';
    f.bridge.remoteOwnershipChanged(f.worker);
    assert.equal(f.observes[0].owner.signal.aborted, true);
    const scope = { ...root, sessionId: f.worker.state!.sessionId! };
    assert.deepEqual(await f.request(scope, { phase: 'before-tool', callId, toolName: 'write_file' },
      { worker: f.worker, rpc: f.worker.rpc }), { kind: 'block' });
  });
});

test('Hook-required approval is local-only, bound to final digest, and revoked while pending', async () => {
  const f = fixture();
  f.receive({ type: 'desktop_hook_ready' });
  const scope = await f.start();
  const tool = { callId, toolName: 'write_file' };
  f.config.policy = { path: 'replacement.txt', requireConfirmation: true };
  const before = () => f.request(scope, { phase: 'before-tool', ...tool, path: 'before.txt' });
  const confirm = (ticket: unknown, digest = afterDigest) => {
    const id = randomUUID();
    assert.equal(f.receive({ type: 'extension_ui_request', id, method: 'confirm', title: 'Approve write',
      message: 'Target: replacement.txt',
      desktopHook: { version: 1, ...scope, ticket, callId, path: 'replacement.txt', candidateDigest: digest } }), true);
    return id;
  };
  const commit = (ticket: unknown, digest = afterDigest) => f.request(scope, {
    phase: 'commit', ...tool, path: 'replacement.txt', candidateDigest: digest, ticket,
  });
  const denied = await before();
  assert.deepEqual(await commit(denied!.ticket), { kind: 'block' });
  const revoked = await before();
  const revokedId = confirm(revoked!.ticket);
  await until(() => f.pending.length === 1);
  assert.equal(f.pending[0].localOnly, true);
  f.config.revoke();
  assert.equal(f.pending[0].signal.aborted, true);
  f.pending[0].resolve(true);
  await delay(5);
  assert.deepEqual(f.nativeApprovalAnswers[0], { id: revokedId, cancelled: true });
  assert.deepEqual(await commit(revoked!.ticket), { kind: 'block' });
  const selected = await before();
  const selectedId = confirm(selected!.ticket);
  await until(() => f.pending.length === 2);
  f.pending[1].resolve(true);
  await delay(5);
  assert.deepEqual(f.nativeApprovalAnswers[1], { id: selectedId, confirmed: true });
  assert.deepEqual(await commit(selected!.ticket, beforeDigest), { kind: 'block' });
  const current = await before();
  confirm(current!.ticket);
  await until(() => f.pending.length === 3);
  f.pending[2].resolve(true);
  await delay(5);
  assert.deepEqual(await commit(current!.ticket), { kind: 'continue' });
});

test('a native approval cannot outlive its verified task checkout or parent registration', async t => {
  for (const reason of ['changed binding', 'removed project']) await t.test(reason, async () => {
    const f = fixture();
    f.config.requiredWorkspace = true;
    f.worker.cwd = taskPath;
    f.receive({ type: 'desktop_hook_ready' });
    const scope = await f.start();
    const tool = { callId, toolName: 'write_file', path: 'before.txt' };
    f.config.policy = { requireConfirmation: true };
    const decision = await f.request(scope, { phase: 'before-tool', ...tool });
    assert.equal(decision?.kind, 'require-confirmation');
    const id = randomUUID(), ticket = decision?.ticket;
    f.receive({ type: 'extension_ui_request', id, method: 'confirm', title: 'Approve write',
      message: 'Target: before.txt',
      desktopHook: { version: 1, ...scope, ticket, callId, path: tool.path, candidateDigest: beforeDigest } });
    await until(() => f.pending.length === 1);
    if (reason === 'removed project') {
      f.bridge.suspendWorkspace(f.worker);
      f.config.workspace(undefined, false);
      f.bridge.resumeWorkspace(f.worker);
      assert.equal(f.pending[0].signal.aborted, true);
    } else f.config.readWorkspace = async () => undefined;
    f.pending[0].resolve(true);
    await until(() => f.nativeApprovalAnswers.length === 1);
    assert.deepEqual(f.nativeApprovalAnswers, [{ id, cancelled: true }]);
    assert.deepEqual(await f.request(scope, { phase: 'commit', ticket, ...tool }), { kind: 'block' });
    await assert.rejects(f.bridge.ensureAdmission(f.worker, 'local'), /hooks:unavailable$/u);
  });
});

test('an owned external task keeps its ordinary native approval but cannot approve Hook changes', async () => {
  const f = fixture();
  f.config.ownership = 'external';
  f.config.interactive = false;
  f.receive({ type: 'desktop_hook_ready' });
  const scope = await f.start({ ...rootScope(), source: 'external', unattended: true });
  const tool = { callId, toolName: 'write_file', path: 'before.txt' };
  const propose = () => f.request(scope, { phase: 'before-tool', ...tool });
  const ask = (ticket: unknown, nativeApproval = true) => {
    const id = randomUUID();
    f.receive({ type: 'extension_ui_request', id, method: 'confirm', title: 'Approve write', message: 'Target: before.txt',
      desktopHook: { ...scope, version: 1, ticket, callId, path: tool.path, candidateDigest: beforeDigest, nativeApproval } });
    return id;
  };
  const unowned = ask((await propose())?.ticket);
  assert.deepEqual(f.nativeApprovalAnswers.at(-1), { id: unowned, cancelled: true });
  f.config.externalOwner = true;
  const withoutProof = ask((await propose())?.ticket, false);
  assert.deepEqual(f.nativeApprovalAnswers.at(-1), { id: withoutProof, cancelled: true });
  const allowed = await propose(), approval = ask(allowed?.ticket);
  await until(() => f.pending.length === 1);
  assert.equal(f.pending[0].localOnly, false);
  f.pending[0].resolve(true);
  await delay(5);
  assert.deepEqual(f.nativeApprovalAnswers.at(-1), { id: approval, confirmed: true });
  assert.deepEqual(await f.request(scope, { phase: 'commit', ...tool, ticket: allowed?.ticket }), { kind: 'continue' });
  f.config.policy = { requireConfirmation: true };
  const changed = ask((await propose())?.ticket);
  assert.equal(f.pending.length, 1);
  assert.deepEqual(f.nativeApprovalAnswers.at(-1), { id: changed, cancelled: true });
});

test('native paired calls require the original local receipt at prompt, approval and commit', async () => {
  const f = fixture();
  f.receive({ type: 'desktop_hook_ready' });
  const start = () => f.start({ ...rootScope(), source: 'external', unattended: true });
  const tool = { callId, toolName: 'write_file', path: 'before.txt' };
  const propose = async (scope: Scope, nativeApproval = true) => {
    const { ticket } = (await f.request(scope, { phase: 'before-tool', ...tool }))!;
    const id = randomUUID();
    f.receive({ type: 'extension_ui_request', id, method: 'confirm', title: 'Approve write', message: 'Target: before.txt',
      desktopHook: { ...scope, version: 1, ticket, callId, path: tool.path, candidateDigest: beforeDigest, nativeApproval } });
    return { id, commit: () => f.request(scope, { phase: 'commit', ...tool, ticket }) };
  };
  const other = await start();
  f.config.localSessionApproval = randomUUID();
  const old = await propose(other);
  assert.deepEqual(f.nativeApprovalAnswers.at(-1), { id: old.id, cancelled: true });
  const scope = await start();
  const missing = await propose(scope, false);
  assert.deepEqual(f.nativeApprovalAnswers.at(-1), { id: missing.id, cancelled: true });
  const valid = await propose(scope);
  await until(() => f.pending.length === 1);
  assert.equal(f.pending[0].localOnly, true);
  f.pending[0].resolve(true);
  await until(() => f.nativeApprovalAnswers.at(-1)?.id === valid.id);
  assert.deepEqual(await valid.commit(), { kind: 'continue' });
  f.config.policy = { requireConfirmation: true };
  const amended = await propose(scope);
  assert.deepEqual(f.nativeApprovalAnswers.at(-1), { id: amended.id, cancelled: true });
  f.config.policy = {};
  const rotated = await propose(scope);
  await until(() => f.pending.length === 2);
  f.pending[1].resolve(true);
  await until(() => f.nativeApprovalAnswers.at(-1)?.id === rotated.id);
  f.config.localSessionApproval = randomUUID();
  assert.deepEqual(await rotated.commit(), { kind: 'block' });
  const revoked = await propose(await start());
  await until(() => f.pending.length === 3);
  f.config.localSessionApproval = undefined;
  f.pending[2].resolve(true);
  await until(() => f.nativeApprovalAnswers.at(-1)?.id === revoked.id);
  assert.deepEqual(f.nativeApprovalAnswers.at(-1), { id: revoked.id, cancelled: true });
  assert.deepEqual(await revoked.commit(), { kind: 'block' });
});

test('an explicitly local Goal can only ask for the unchanged native call, with its current local owner', async () => {
  const f = fixture();
  const issue = () => f.bridge.issueLocalGoalApproval(f.worker, f.transport);
  assert.equal(issue(), undefined, 'A runtime without the bridge cannot get an approval episode');
  f.receive({ type: 'desktop_hook_ready' });
  const token = issue();
  assert.ok(token);
  const scope = await f.start({ ...rootScope(), source: 'goal', unattended: true });
  const tool = { callId, toolName: 'write_file', path: 'before.txt' };
  const propose = (origin = scope) => f.request(origin, { phase: 'before-tool', ...tool });
  const commit = (ticket: unknown) => f.request(scope, { phase: 'commit', ...tool, ticket });
  const ask = (ticket: unknown, props: Record<string, unknown> = {}, origin = scope) => {
    const id = randomUUID();
    f.receive({ type: 'extension_ui_request', id, method: 'confirm', title: 'Approve write', message: 'Target: before.txt',
      desktopHook: { ...origin, version: 1, ticket, callId, path: tool.path, candidateDigest: beforeDigest,
        nativeApproval: true, localGoalApproval: token, ...props } });
    return id;
  };
  const cancelled = (id: string) => assert.deepEqual(f.nativeApprovalAnswers.at(-1), { id, cancelled: true });
  cancelled(ask((await propose())?.ticket, { localGoalApproval: undefined }));
  cancelled(ask((await propose())?.ticket, { localGoalApproval: randomUUID() }));
  cancelled(ask((await propose())?.ticket, { nativeApproval: false }));
  f.config.interactive = false;
  cancelled(ask((await propose())?.ticket));
  f.config.interactive = true;
  const mixed = { ...scope, relatedSources: ['cron'] };
  cancelled(ask((await propose(mixed))?.ticket, {}, mixed));
  f.config.policy = { requireConfirmation: true };
  cancelled(ask((await propose())?.ticket));
  f.config.policy = { path: 'replacement.txt' };
  cancelled(ask((await propose())?.ticket, { path: 'replacement.txt', candidateDigest: afterDigest }));
  assert.equal(f.pending.length, 0);

  f.config.policy = {};
  const accepted = await propose();
  const approval = ask(accepted?.ticket);
  await until(() => f.pending.length === 1);
  assert.equal(f.pending[0].localOnly, true);
  assert.equal(f.pending[0].preformatted, false);
  f.pending[0].resolve(true);
  await until(() => f.nativeApprovalAnswers.at(-1)?.id === approval);
  assert.deepEqual(f.nativeApprovalAnswers.at(-1), { id: approval, confirmed: true });
  assert.deepEqual(await commit(accepted?.ticket), { kind: 'continue' });

  const superseded = await propose();
  const pending = ask(superseded?.ticket);
  await until(() => f.pending.length === 2);
  assert.notEqual(issue(), token);
  f.pending[1].resolve(true);
  await until(() => f.nativeApprovalAnswers.at(-1)?.id === pending);
  cancelled(pending);
  assert.deepEqual(await commit(superseded?.ticket), { kind: 'block' });
  f.config.ownership = 'remote';
  assert.equal(issue(), undefined);
  f.bridge.cancel(f.worker);
  f.config.ownership = 'local';
  await f.start(scope);
  cancelled(ask((await propose())?.ticket));
});

test('local Goal approval is rechecked through final native commit', async t => {
  async function approved() {
    const f = fixture();
    f.receive({ type: 'desktop_hook_ready' });
    const issue = () => f.bridge.issueLocalGoalApproval(f.worker, f.transport);
    const token = issue();
    assert.ok(token);
    const scope = await f.start({ ...rootScope(), source: 'goal', unattended: true });
    const candidate = { callId, toolName: 'write_file', path: 'before.txt' };
    const proposal = await f.request(scope, { phase: 'before-tool', ...candidate });
    assert.ok(proposal?.ticket);
    const id = randomUUID();
    f.receive({ type: 'extension_ui_request', method: 'confirm', id, title: 'Approve write', message: 'Target: before.txt',
      desktopHook: { ...scope, version: 1, ticket: proposal.ticket, ...candidate, candidateDigest: beforeDigest,
        nativeApproval: true, localGoalApproval: token } });
    await until(() => f.pending.length === 1);
    f.pending[0].resolve(true);
    await until(() => f.nativeApprovalAnswers.length === 1);
    assert.deepEqual(f.nativeApprovalAnswers[0], { id, confirmed: true });
    return { f, issue, token, commit: () => f.request(scope, { phase: 'commit', ...candidate, ticket: proposal.ticket }) };
  }

  await t.test('a lost local approver is rejected before policy revalidation', async () => {
    const { f, commit } = await approved();
    let revalidated = false;
    f.config.beforeRevalidate = async () => { revalidated = true; };
    f.config.interactive = false;
    assert.deepEqual(await commit(), { kind: 'block' });
    assert.equal(revalidated, false);
  });

  await t.test('a superseding Goal during policy revalidation is rejected before another workspace read', async () => {
    const { f, issue, token, commit } = await approved();
    const policy = deferred<void>();
    let revalidating = false, readAfterPolicy = false;
    f.config.beforeRevalidate = () => {
      revalidating = true;
      f.config.readWorkspace = async () => { readAfterPolicy = true; return projectRef; };
      return policy.promise;
    };
    const result = commit();
    try {
      await until(() => revalidating);
      const replacement = issue();
      assert.ok(replacement && replacement !== token);
    } finally {
      policy.resolve(undefined);
    }
    assert.deepEqual(await result, { kind: 'block' });
    assert.equal(readAfterPolicy, false);
  });

  await t.test('a superseding Goal during the last workspace read invalidates the approved digest', async () => {
    const { f, issue, token, commit } = await approved();
    const workspace = deferred<string>();
    let reading = false;
    f.config.beforeRevalidate = async () => {
      f.config.readWorkspace = () => { reading = true; return workspace.promise; };
    };
    const result = commit();
    try {
      await until(() => reading);
      const replacement = issue();
      assert.ok(replacement && replacement !== token);
    } finally {
      workspace.resolve(projectRef);
    }
    assert.deepEqual(await result, { kind: 'block' });
    assert.deepEqual(await commit(), { kind: 'block' }, 'the rejected ticket may not be retried');
  });
});

test('Stop invalidates active work but preserves the authoritative terminal observation and later close', async () => {
  const f = fixture();
  f.receive({ type: 'desktop_hook_ready' });
  f.bridge.sessionOpened(f.worker, 'local');
  const scope = await f.start();
  await until(() => f.observes.some(row => row.event === 'run.started'));
  const previous = f.observes.find(row => row.event === 'run.started')!;
  const candidate = { callId, toolName: 'write_file', path: 'before.txt' };
  const permit = await f.request(scope, { phase: 'before-tool', ...candidate });
  f.worker.stopping = true;
  f.bridge.interrupt(f.worker);
  assert.equal(previous.owner.signal.aborted, true);
  assert.deepEqual(await f.request(scope, { phase: 'commit', ...candidate, ticket: permit?.ticket }), { kind: 'block' });
  f.receive({ ...scope, type: 'desktop_hook_event', event: 'tool.finished', payload: { ...candidate, status: 'completed' } });
  const terminal = { ...scope, type: 'desktop_hook_event', event: 'run.settled', payload: { status: 'stopped' } };
  f.receive(terminal); f.receive(terminal);
  await until(() => f.observes.length === 3);
  assert.deepEqual(f.observes.map(row => row.event), ['session.opened', 'run.started', 'run.settled']);
  const settled = f.observes.at(-1)!;
  assert.equal(settled.owner.runRef, previous.owner.runRef);
  assert.equal(settled.owner.observationOnly, true);
  assert.equal(settled.owner.current(), true);
  assert.equal(settled.payload.stopped, true);
  f.worker.stopping = false;
  await f.start();
  f.bridge.cancel(f.worker);
  f.bridge.cancel(f.worker, true);
  await until(() => f.observes.at(-1)?.event === 'session.closed');
  assert.equal(f.observes.at(-1)?.event, 'session.closed');
  assert.equal(f.observes.at(-1)?.owner.sessionRef, previous.owner.sessionRef);
});

test('an interrupted Goal publishes its new settlement scope as observation only across Stop ordering', async t => {
  for (const order of ['while Stop is pending', 'after Stop replies', 'native stop first', 'native stop only']) await t.test(order, async () => {
    const f = fixture();
    f.receive({ type: 'desktop_hook_ready' });
    const root = await f.start({ ...rootScope(), source: 'goal', unattended: true });
    await until(() => f.observes.length === 1);
    const nativeStopped = () => f.receive({ ...root, type: 'desktop_hook_event', event: 'run.settled', payload: { status: 'stopped' } });
    const stop = () => { f.worker.stopping = true; f.bridge.interrupt(f.worker); };
    if (order.startsWith('native stop')) {
      nativeStopped();
      await until(() => f.observes.length === 2);
      assert.equal(f.observes[1].owner.observationOnly, true);
      if (order === 'native stop first') stop();
    } else {
      stop();
      nativeStopped();
      if (order === 'after Stop replies') f.worker.stopping = false;
    }
    const activity = { ...root, runId: randomUUID(), parentRunId: root.runId, parentSessionId: root.sessionId };
    const paused = { ...activity, type: 'desktop_hook_event', event: 'goal.settled', payload: { status: 'paused', goalId: 'private-goal' } };
    f.receive({ ...paused, parentRunId: randomUUID() });
    f.receive(paused);
    f.receive(paused);
    await until(() => f.observes.length >= 3);
    assert.deepEqual(f.observes.map(row => row.event), ['run.started', 'run.settled', 'goal.settled']);
    const settled = f.observes.at(-1)!;
    assert.equal(settled.payload.status, 'paused');
    assert.equal(settled.owner.parentRunRef, f.observes[0].owner.runRef);
    assert.equal(settled.owner.observationOnly, true);
    assert.equal(settled.owner.current(), true);
    assert.equal(settled.owner.signal.aborted, false);
    f.worker.stopping = false;
    assert.deepEqual(await f.request(activity, { phase: 'before-prompt' }), { kind: 'block' });
    assert.equal(f.requests.length, 1);
  });
});

test('Stop does not turn an already completed run into an interrupted Goal parent', async () => {
  const f = fixture();
  f.receive({ type: 'desktop_hook_ready' });
  const root = await f.start();
  f.receive({ ...root, type: 'desktop_hook_event', event: 'run.settled', payload: { status: 'completed' } });
  await until(() => f.observes.length === 2);
  f.worker.stopping = true;
  f.bridge.interrupt(f.worker);
  f.receive({ ...root, type: 'desktop_hook_event', event: 'run.settled', payload: { status: 'stopped' } });
  const activity = { ...root, source: 'goal', runId: randomUUID(), parentRunId: root.runId, parentSessionId: root.sessionId,
    type: 'desktop_hook_event', event: 'goal.settled', payload: { status: 'paused' } };
  f.receive(activity);
  f.worker.stopping = false;
  f.receive(activity);
  await f.start();
  await until(() => f.observes.length >= 3);
  assert.deepEqual(f.observes.map(row => row.event), ['run.started', 'run.settled', 'run.started']);
});

test('authoritative child relations and mixed sources propagate without raw refs, arguments or text', async () => {
  const f = fixture();
  f.receive({ type: 'desktop_hook_ready' });
  const root = await f.start();
  const child = { source: 'subagent', sessionId: 'private-child-session', runId: randomUUID(), lane: 'private-agent-name',
    parentSessionId: root.sessionId, parentRunId: root.runId, relatedSources: ['cron', 'queue'], unattended: true };
  assert.deepEqual(await f.request({ ...child, parentRunId: randomUUID() }, { phase: 'before-prompt' }), { kind: 'block' });
  await f.start(child);
  const pending = await f.request(child, { phase: 'before-tool', callId, toolName: 'write_file', path: 'before.txt',
    args: { raw: 'secret-argument' }, prompt: 'secret-prompt' });
  assert.ok(pending?.ticket);
  f.receive({ ...child, type: 'desktop_hook_event', event: 'tool.progress', payload: { toolName: 'write_file',
    phase: 'ended', callId, status: 'completed', path: 'within.txt', raw: 'secret-raw' } });
  await delay(5);
  const delivery = f.observes.at(-1)!;
  assert.equal(delivery.owner.unattended, true);
  assert.equal(delivery.owner.parentRunRef, f.observes[0].owner.runRef);
  assert.deepEqual(delivery.owner.relatedOrigins, ['cron', 'queue']);
  assert.equal(delivery.payload.outcome, 'returned');
  assert.ok(delivery.payload.toolRef !== callId);
  assert.doesNotMatch(JSON.stringify({ ...delivery.payload, run: delivery.owner.runRef, session: delivery.owner.sessionRef }), /private-|secret-/u);
  f.bridge.cancel(f.worker);
  assert.equal(delivery.owner.signal.aborted, true);
  assert.deepEqual(await f.request(child, { phase: 'commit', callId, toolName: 'write_file', path: 'before.txt',
    ticket: pending!.ticket }), { kind: 'block' });
});

test('native Goal settlements retain root ancestry and their exact outcomes without authorizing more work', async () => {
  const f = fixture();
  f.receive({ type: 'desktop_hook_ready' });
  const root = await f.start();
  f.receive({ ...root, type: 'desktop_hook_event', event: 'run.settled', payload: { status: 'completed' } });
  await until(() => f.observes.length === 2);
  const parent = f.observes[0].owner;
  const activity = { source: 'goal', sessionId: root.sessionId, parentSessionId: root.sessionId,
    parentRunId: root.runId, unattended: false, relatedSources: ['local'], runId: randomUUID() };
  const nativeGoalId = 'private-goal-id';
  const statuses = ['complete', 'blocked', 'paused', 'usage_limited', 'budget_limited', 'cleared'];
  const settled = (scope: Scope, status: string) => f.receive({ ...scope, type: 'desktop_hook_event', event: 'goal.settled',
    payload: { status, goalId: nativeGoalId, durationMs: 123 } });
  settled(activity, 'completed');
  settled(activity, statuses[0]);
  for (const status of statuses.slice(1)) settled({ ...activity, runId: randomUUID() }, status);
  settled({ ...activity, runId: randomUUID() }, 'completed');
  settled({ ...activity, runId: randomUUID(), parentRunId: randomUUID() }, 'complete');
  f.receive({ ...activity, type: 'desktop_hook_event', event: 'turn.finished', payload: { turn: 4 } });
  assert.deepEqual(await f.request(activity, { phase: 'before-prompt' }), { kind: 'block' });
  assert.equal(f.requests.length, 1, 'Goal observation must not reach the policy admission callback');

  const child = { ...rootScope(), sessionId: 'private-child-session', source: 'subagent',
    parentSessionId: root.sessionId, parentRunId: root.runId, lane: 'private-lane' };
  await f.start(child);
  settled({ ...activity, sessionId: child.sessionId, parentSessionId: child.sessionId, parentRunId: child.runId,
    runId: randomUUID() }, 'complete');
  await until(() => f.observes.length >= statuses.length + 3);
  const outcomes = f.observes.filter(row => row.event === 'goal.settled');
  assert.deepEqual(outcomes.map(row => row.payload.status), statuses);
  assert.ok(!f.observes.some(row => row.event === 'turn.finished'));
  for (const { owner, payload } of outcomes) {
    assert.equal(owner.origin, 'goal');
    assert.equal(owner.unattended, true);
    assert.equal(owner.parentRunRef, parent.runRef);
    assert.equal(owner.sessionRef, parent.sessionRef);
    assert.notEqual(owner.runRef, parent.runRef);
    assert.deepEqual(owner.relatedOrigins, ['local']);
    assert.ok(payload.ref && payload.ref !== nativeGoalId);
    assert.equal(payload.elapsedMs, 123);
  }
});

test('Workflow node and final observations expose distinct native settlement status lists', async () => {
  const f = fixture();
  f.receive({ type: 'desktop_hook_ready' });
  const root = await f.start();
  const workflow = { ...rootScope(), source: 'workflow', parentSessionId: root.sessionId, parentRunId: root.runId };
  await f.start(workflow);
  const nodeStatuses = ['completed', 'cached', 'failed', 'aborted'];
  const workflowStatuses = ['completed', 'failed', 'partial_failed', 'aborted', 'budget_exceeded'];
  for (const status of [...nodeStatuses, 'budget_exceeded']) f.receive({ ...workflow, type: 'desktop_hook_event',
    event: 'workflow.nodeSettled', payload: { status, nodeId: 'private-node-id', workflowId: 'private-workflow-id' } });
  for (const status of [...workflowStatuses, 'cached']) f.receive({ ...workflow, type: 'desktop_hook_event',
    event: 'workflow.settled', payload: { status, workflowId: 'private-workflow-id' } });
  await until(() => f.observes.length >= nodeStatuses.length + workflowStatuses.length + 4);
  const nodes = f.observes.filter(row => row.event === 'workflow.nodeSettled');
  const ends = f.observes.filter(row => row.event === 'workflow.settled');
  assert.deepEqual(nodes.map(row => row.payload.status), [...nodeStatuses, undefined]);
  assert.deepEqual(ends.map(row => row.payload.status), [...workflowStatuses, undefined]);
  const workflowRun = f.observes.filter(row => row.event === 'run.started')[1].owner.runRef;
  assert.ok(nodes.every(row => row.owner.runRef === workflowRun && row.payload.ref && row.payload.ref !== 'private-node-id'));
  assert.ok(ends.every(row => row.owner.runRef === workflowRun && row.payload.ref && row.payload.ref !== 'private-workflow-id'));
});

test('long-lived children keep their settled ancestry, and repeated child runs share an opaque session ref', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 60_000 });
  const f = fixture();
  f.receive({ type: 'desktop_hook_ready' });
  const parent = await f.start();
  const unrelated = await f.start();
  const makeChild = (owner: Scope) => ({ source: 'subagent', sessionId: 'long-lived-child', runId: randomUUID(), lane: 'saved-lane',
    parentSessionId: owner.sessionId, parentRunId: owner.runId, unattended: true });
  const child = await f.start(makeChild(parent));
  const settle = (scope: Scope) => f.receive({ ...scope, type: 'desktop_hook_event', event: 'run.settled', payload: {} });
  settle(unrelated);
  settle(parent);

  t.mock.timers.tick(21 * 60_000);
  await f.start();
  assert.deepEqual(await f.request(makeChild(unrelated), { phase: 'before-prompt' }), { kind: 'block' });
  const candidate = { callId, toolName: 'write_file', path: 'before.txt' };
  const permit = await f.request(child, { phase: 'before-tool', ...candidate });
  assert.deepEqual(await f.request(child, { phase: 'commit', ...candidate, ticket: permit?.ticket }), { kind: 'continue' });
  settle(child);
  await f.start(makeChild(parent));
  await delay(5);
  const starts = f.observes.filter(row => row.event === 'run.started' && row.owner.parentRunRef).map(row => row.owner);
  assert.equal(starts.length, 2);
  assert.equal(starts[0].parentRunRef, starts[1].parentRunRef);
  assert.equal(starts[0].sessionRef, starts[1].sessionRef);
  assert.notEqual(starts[0].runRef, starts[1].runRef);
  assert.notEqual(starts[0].sessionRef, child.sessionId);
});

test('a worker opened before registration admits the first project run with the new project policy', async () => {
  const f = fixture();
  f.config.workspace(undefined);
  f.receive({ type: 'desktop_hook_ready' });
  f.bridge.sessionOpened(f.worker, 'local');
  await delay(1);
  assert.equal(f.observes.length, 0);
  f.bridge.suspendWorkspace(f.worker);
  f.config.workspace(projectRef);
  f.bridge.resumeWorkspace(f.worker);

  await f.start();
  await until(() => f.observes.length === 2);
  assert.deepEqual(f.observes.map(row => [row.event, row.owner.projectRef]),
    [['session.opened', projectRef], ['run.started', projectRef]]);
  assert.deepEqual(f.requests.map(row => [row.type, row.owner.projectRef]), [['prompt.beforeSubmit', projectRef]]);
});

test('registration opens the Hook scope before the first manual compaction without a prompt', async () => {
  const f = fixture();
  f.config.workspace(undefined);
  f.receive({ type: 'desktop_hook_ready' });
  f.bridge.sessionOpened(f.worker, 'local');
  f.bridge.suspendWorkspace(f.worker);
  f.config.workspace(projectRef);
  f.bridge.resumeWorkspace(f.worker);
  f.receive({ ...rootScope(), type: 'desktop_hook_event', event: 'context.compacted',
    payload: { status: 'completed', kind: 'manual' } });

  await until(() => f.observes.length === 2);
  assert.deepEqual(f.observes.map(row => [row.event, row.owner.projectRef, row.owner.sessionRef]),
    [['session.opened', projectRef, f.observes[0].owner.sessionRef],
      ['context.compacted', projectRef, f.observes[0].owner.sessionRef]]);
  assert.equal(f.observes[1].payload.kind, 'manual');
  assert.equal(f.requests.length, 0);
});

test('removing a project preserves a resident conversation but revokes old permits and observations', async () => {
  const f = fixture();
  f.receive({ type: 'desktop_hook_ready' });
  f.bridge.sessionOpened(f.worker, 'local');
  const scope = await f.start();
  await until(() => f.observes.length === 2);
  const owner = f.observes[1].owner;
  const candidate = { callId, toolName: 'write_file', path: 'before.txt' };
  const propose = (run = scope) => f.request(run, { phase: 'before-tool', ...candidate });
  const commit = (ticket: unknown) => f.request(scope, { phase: 'commit', ...candidate, ticket });
  f.config.policy = { requireConfirmation: true };
  const old = await propose();
  const id = randomUUID();
  f.receive({ type: 'extension_ui_request', id, method: 'confirm', title: 'Approve write', message: 'Target: before.txt',
    desktopHook: { version: 1, ...scope, ...candidate, ticket: old?.ticket, candidateDigest: beforeDigest } });
  await until(() => f.pending.length === 1);

  f.receive({ ...scope, type: 'desktop_hook_event', event: 'tool.finished', payload: { ...candidate, status: 'completed' } });
  f.bridge.suspendWorkspace(f.worker);
  assert.equal(owner.current(), false);
  assert.equal(f.pending[0].signal.aborted, true);
  f.pending[0].resolve(true);
  await until(() => f.nativeApprovalAnswers.length === 1);
  assert.deepEqual(f.nativeApprovalAnswers[0], { id, cancelled: true });
  assert.deepEqual(await propose(), { kind: 'block' }, 'a pending removal is not an independent conversation');
  f.config.revoke();
  f.config.workspace(undefined);
  f.bridge.resumeWorkspace(f.worker);
  assert.deepEqual(await commit(old?.ticket), { kind: 'block' });

  const independent = await propose();
  assert.equal(independent?.kind, 'continue');
  assert.deepEqual(await commit(independent?.ticket), { kind: 'continue' });
  const next = await f.start();
  assert.equal(owner.signal.aborted, true);
  assert.deepEqual(f.observes.map(row => row.event), ['session.opened', 'run.started']);
  assert.deepEqual(f.requests.map(row => row.type), ['prompt.beforeSubmit', 'tool.beforeExecute']);

  f.bridge.suspendWorkspace(f.worker);
  f.config.workspace(projectRef);
  f.bridge.resumeWorkspace(f.worker);
  f.config.policy = {};
  assert.deepEqual(await propose(next), { kind: 'block' }, 'a live independent run must not promote into a project');
  await f.start();
  await until(() => f.observes.length === 4);
  assert.deepEqual(f.observes.map(row => row.event), ['session.opened', 'run.started', 'session.opened', 'run.started']);
});

test('removing and re-registering the same project before another request severs the old parent and child runs', async () => {
  const f = fixture();
  f.receive({ type: 'desktop_hook_ready' });
  f.bridge.sessionOpened(f.worker, 'local');
  const parent = await f.start();
  const childScope = (owner: Scope): Scope => ({
    source: 'subagent', sessionId: 'private-child', runId: randomUUID(), lane: 'private-lane',
    parentSessionId: owner.sessionId, parentRunId: owner.runId, unattended: false,
  });
  const child = await f.start(childScope(parent));
  await until(() => f.observes.length === 3);
  const candidate = { callId, toolName: 'write_file', path: 'before.txt' };
  const propose = (scope: Scope) => f.request(scope, { phase: 'before-tool', ...candidate });
  const old = await propose(child);
  f.receive({ ...child, type: 'desktop_hook_event', event: 'tool.finished', payload: { ...candidate, status: 'completed' } });
  f.bridge.suspendWorkspace(f.worker);
  f.config.workspace(undefined);
  f.bridge.resumeWorkspace(f.worker);
  f.bridge.suspendWorkspace(f.worker);
  f.config.workspace(projectRef);
  f.bridge.resumeWorkspace(f.worker);

  assert.deepEqual(await f.request(child, { phase: 'commit', ...candidate, ticket: old?.ticket }), { kind: 'block' });
  assert.deepEqual(await propose(parent), { kind: 'block' });
  assert.deepEqual(await propose(child), { kind: 'block' });
  assert.deepEqual(await f.request(childScope(parent), { phase: 'before-prompt' }), { kind: 'block' });
  await f.start(childScope(await f.start()));
  await until(() => f.observes.length === 6);
  assert.deepEqual(f.observes.map(row => row.event),
    ['session.opened', 'run.started', 'run.started', 'session.opened', 'run.started', 'run.started']);
  assert.equal(f.observes[2].owner.current(), false);
  assert.equal(f.observes[2].owner.signal.aborted, true);
  assert.equal(f.observes[5].owner.parentRunRef, f.observes[4].owner.runRef);
});

test('a resident runtime using an alias may continue independently after explicit removal', async () => {
  const f = fixture();
  f.config.workspace(projectRef, false);
  f.receive({ type: 'desktop_hook_ready' });
  f.bridge.sessionOpened(f.worker, 'local');
  const scope = await f.start();
  await until(() => f.observes.length === 2);
  f.bridge.suspendWorkspace(f.worker);
  f.config.workspace(undefined);
  f.bridge.resumeWorkspace(f.worker);

  const candidate = { callId, toolName: 'write_file', path: 'before.txt' };
  const permit = await f.request(scope, { phase: 'before-tool', ...candidate });
  assert.equal(permit?.kind, 'continue');
  assert.deepEqual(await f.request(scope, { phase: 'commit', ...candidate, ticket: permit?.ticket }), { kind: 'continue' });
  assert.equal(f.observes[1].owner.signal.aborted, true);
  assert.deepEqual(f.requests.map(row => row.type), ['prompt.beforeSubmit']);
});

test('a preflight and queued observation do not move to a substituted registered directory', async () => {
  const f = fixture();
  f.receive({ type: 'desktop_hook_ready' });
  const scope = await f.start();
  await until(() => f.observes.length === 1);

  const held = deferred<void>();
  f.config.beforeWait = held.promise;
  const candidate = { callId, toolName: 'write_file', path: 'before.txt' };
  const propose = () => f.request(scope, { phase: 'before-tool', ...candidate });
  const issuing = propose();
  await until(() => f.requests.length === 2);
  const lookup = deferred<string | undefined>();
  let observedLookup = false;
  f.config.readWorkspace = () => { observedLookup = true; return lookup.promise; };
  f.receive({ ...scope, type: 'desktop_hook_event', event: 'tool.finished', payload: { ...candidate, status: 'completed' } });
  await until(() => observedLookup);

  const replacement = 'e'.repeat(64);
  f.config.workspace(replacement);
  f.config.readWorkspace = undefined;
  f.config.beforeWait = undefined;
  lookup.resolve(replacement);
  held.resolve();
  assert.deepEqual(await issuing, { kind: 'block' });
  assert.deepEqual(await propose(), { kind: 'block' });
  assert.deepEqual(f.observes.map(row => row.event), ['run.started']);
  assert.deepEqual(f.requests.map(row => row.owner.projectRef), [projectRef, projectRef]);
});
