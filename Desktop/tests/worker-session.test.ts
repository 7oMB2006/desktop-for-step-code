import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { SessionRuntime } from '../electron/session-runtimes';
import { directoryIdentity } from '../electron/external-connector-gateway';
import { WorkerSessions, type SessionAuthority } from '../electron/worker-session';
import { parseWorkerOperation, sessionChunkBytes, workerProtocol } from '../electron/worker-protocol';
import type { Content, Message } from '../src/contracts';
import { WorkerMcp } from '../electron/worker-mcp';
import { WorkerAcp } from '../electron/worker-acp';
import { attachmentPresentation } from '../src/attachment-references';
import { activityFor, sessionArtifacts, toolOutcome } from '../electron/worker-session-output';
import { RpcCommandError } from '../electron/runtime';
import { PendingMessages } from '../electron/pending-messages';

const send = { method: 'session', action: 'send', session: 'ordinary', key: 'once', message: 'Check this' } as const;
const result = { method: 'session', action: 'result', session: 'ordinary', key: 'once' } as const;
const link = 'stepcode-desktop://sessions/ordinary';
const inspect = { method: 'session', action: 'inspect', session: 'ordinary' } as const;
const wait = { ...result, action: 'wait' } as const;
const recent = { ...inspect, action: 'recent' } as const;
test('existing session references are exact, without sender, authority or control commands', () => {
  const parse = (extra: object) => parseWorkerOperation({ protocol: workerProtocol, method: 'session',
    params: { session: link, action: 'send', key: 'once', message: send.message, ...extra } });
  assert.deepEqual(parse({}), send);
  assert.deepEqual(parse({ reviewedKey: 'previous' }), { ...send, reviewedKey: 'previous' });
  assert.throws(() => parse({ reviewedKey: 'not a key' }));
  for (const extra of [{ sender: 'Codex' }, { native: true }, { session: link + '?share=1' }, { message: ' /permissions full-access' },
    { message: 'ultracode:\n\nrun' }, { action: 'delete' }]) assert.throws(() => parse(extra));
});
test('MCP only advertises with permission and ACP requires opt-in', async () => {
  let enabled = false;
  const mcp = new WorkerMcp(async () => ({ workers: [], existing: enabled ? {} : undefined }));
  const rpc = (method: string, params = {}) => mcp.receive({ jsonrpc: '2.0', id: 1, method, params }) as Promise<any>;
  await rpc('initialize', { protocolVersion: '2025-11-25' });
  await mcp.receive({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const offered = async () => (await rpc('tools/list')).result.tools.some((t: any) => t.name === 'dfsc_session');
  assert.equal(await offered(), false);
  enabled = true;
  assert.equal(await offered(), true);
  for (const negotiate of [false, true]) {
    const acp = new WorkerAcp({ existing: async op => op, run: async () => { throw Error(); }, checkDirectory: async () => '' }, () => {});
    const call = (method: string, params: object) => acp.receive({ jsonrpc: '2.0', id: 1, method, params }) as Promise<any>;
    await call('initialize', { protocolVersion: 1, _meta: negotiate ? { 'dfsc.dev/session': 1 } : {} });
    const response = await call('_dfsc/session', { action: 'inspect', session: link });
    if (negotiate) assert.equal(response.result.session, 'ordinary');
    else assert.equal(response.error.code, -32601);
  }
});

test('MCP and ACP cancel one wait, not another reader or an execution', async () => {
  const signals: AbortSignal[] = [];
  const read = (signal: AbortSignal) => new Promise<never>((_, reject) => {
    signals.push(signal);
    signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
  });
  const packet = (method: string, params: object, id?: number) => ({ jsonrpc: '2.0', method, params, id });
  const mcp = new WorkerMcp(async (op, signal) => {
    if (op.method === 'discover') {
      assert.equal(op.view, 'brief');
      return { workers: [], existing: { results: true }, batchStatus: 16 };
    }
    assert.ok(op.method === 'session' && op.action === 'wait' && signal);
    return read(signal);
  });
  await mcp.receive(packet('initialize', { protocolVersion: '2025-11-25' }, 1));
  await mcp.receive(packet('notifications/initialized', {}));
  const tools = (await mcp.receive(packet('tools/list', {}, 2)) as any).result.tools;
  assert.ok(tools.find((t: any) => t.name === 'dfsc_batch_status'));
  const params = { session: link, action: 'wait', key: 'own' };
  const tool = { name: 'dfsc_session', arguments: params };
  const a = mcp.receive(packet('tools/call', tool, 3));
  const b = mcp.receive(packet('tools/call', tool, 4));
  await mcp.receive(packet('notifications/cancelled', { requestId: 3 }));
  assert.equal(await a, undefined);
  assert.equal(signals[1].aborted, false);
  mcp.close();
  await b;
  assert.equal(signals[1].aborted, true);
  for (const existing of [false, true]) {
    const acp = new WorkerAcp({ existing: (_, signal) => read(signal), batchStatus: async op => op,
      run: async () => assert.fail(), checkDirectory: async () => '' }, () => {});
    const call = (method: string, params: object, id?: number) => acp.receive(packet(method, params, id)) as Promise<any>;
    await call('initialize', { protocolVersion: 1, _meta: { 'dfsc.dev/batch-status': 1, 'dfsc.dev/session': Number(existing) } }, 1);
    const reply = await call('_dfsc/batch_status', { items: [{ session: link, key: 'own' }] }, 2);
    if (!existing) { assert.equal(reply.error.code, -32602); continue; }
    assert.equal(reply.result.items[0].session, 'ordinary');
    const waiting = call('_dfsc/session', params, 3);
    await call('$/cancel_request', { requestId: 3 });
    assert.equal((await waiting).error.code, -32800);
    assert.equal(signals[2].aborted, true);
  }
});

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'worker-session-'));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const directory = await directoryIdentity(root);
  const worker = { messages: [], rpc: {}, state: { sessionId: 'ordinary' }, pendingUI: new Map(), mutating: false,
    status: 'connected', submissions: 0, operations: 0,
    cwd: directory.path, permissionPreset: 'ask' } as unknown as SessionRuntime;
  const auth: SessionAuthority = { caller: 'pair', revision: 'rev', signature: { name: 'Codex', preset: 'Codex' },
    projects: [{ directory, id: 'project', access: 'read', isolated: false }], current: () => true,
    grant: { projects: ['project'], sessions: ['ordinary'], history: false, send: true, control: true, results: true, native: false } };
  const inputs: string[] = [];
  const bridge: ConstructorParameters<typeof WorkerSessions>[1] = {
    encrypt: s => Buffer.from(s), decrypt: b => b.toString(), target: () => directory.path, open: async () => worker,
    eligible: () => true, idle: (_, reserved) => worker.mutating === reserved && !worker.runActive && !worker.queued && !worker.submissions, release() {},
    models: () => [], select: async () => {}, stop: async () => {},
    submit: async (_, text, original, valid, sent) => { assert.equal(original, send.message); valid(); sent(); inputs.push(text); },
  };
  const service = new WorkerSessions(root, bridge);
  const info = async (previousKey?: string) => service.handle({ ...inspect, previousKey }, auth) as Promise<any>;
  const version = async () => (await info()).version as string;
  const start = async () => {
    await service.handle({ ...send, version: await version() }, auth);
    service.event(worker, { type: 'agent_start' });
    worker.runActive = true;
    const message = { role: 'user', content: inputs[0], timestamp: 1 };
    worker.messages.push(service.event(worker, { type: 'message_start', message }).message!);
    return message;
  };
  const finish = (content: Message['content'] = 'report') => {
    const message = { role: 'assistant', content, stopReason: 'stop', timestamp: 2 };
    service.event(worker, { type: 'message_end', message });
    worker.messages.push(message);
    service.event(worker, { type: 'agent_end' });
    worker.runActive = false;
    return message;
  };
  return { root, bridge, service, inputs, worker, auth, start, finish, info, version };
}
test('inspect exposes only an occupancy band to authorized senders with results, not private stats', async t => {
  const { auth, bridge, worker, info, start } = await fixture(t);
  for (const [tokens, size] of [[undefined, 'unknown'], [15999, 'under-16k'], [16000, '16k-64k'],
    [64000, '64k-128k'], [165437, '128k-plus']] as const) {
    bridge.contextTokens = () => tokens;
    const snapshot = await info();
    assert.equal(snapshot.contextSize, size);
    assert.doesNotMatch(JSON.stringify(snapshot), /165437|contextUsage|totalMessages/);
  }
  bridge.contextTokens = () => assert.fail('must not request private stats');
  for (const flag of ['results', 'send'] as const) {
    auth.grant[flag] = false;
    assert.equal((await info()).contextSize, undefined);
    auth.grant[flag] = true;
  }
  worker.providerRecoveryPending = true;
  assert.equal((await info()).capabilities.canSend, false);
  worker.providerRecoveryPending = false;
  worker.permissionPreset = 'full-access';
  assert.equal((await info()).contextSize, undefined);
  worker.permissionPreset = 'ask';
  delete bridge.contextTokens;
  await start();
  assert.equal((await info()).contextSize, undefined);
});

test('concurrent authorized reads share preparation but still check each reader after opening', async t => {
  const { service, auth, bridge, worker, start, finish } = await fixture(t);
  await start();
  finish();
  await service.handle(result, auth);
  let opens = 0, valid = true;
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const first = new Promise<void>(resolve => { started = resolve; });
  bridge.open = async () => { opens++; started(); await gate; return worker; };
  const read = service.handle(result, auth);
  await first;
  let validated!: () => void;
  let validations = 0;
  const secondReader = new Promise<void>(resolve => { validated = resolve; });
  const checking = service.handle(inspect, { ...auth, current: () => {
    if (++validations === 2) validated();
    return valid;
  } });
  await secondReader;
  // A distinct caller must open separately. Hold both opens until the shared reader
  // has completed its directory check and joined the first promise.
  let separate!: () => void;
  const separateOpen = new Promise<void>(resolve => { separate = resolve; });
  bridge.open = async () => { opens++; separate(); await gate; return worker; };
  const other = service.handle(inspect, { ...auth, caller: 'different' });
  await separateOpen;
  valid = false;
  release();
  await assert.rejects(checking, /revoked/);
  assert.equal((await read as any).text, 'report');
  assert.equal((await other as any).changedSince, undefined);
  assert.equal(opens, 2);
  assert.ok(validations >= 3);
});

test('native sender survives history reload, retries never dispatch twice and result cannot follow later user turns', async t => {
  const { service, auth, worker, start, inputs, root, bridge } = await fixture(t);
  const raw = await start();
  assert.equal(worker.messages[0].desktopSender?.name, 'Codex');
  assert.deepEqual(service.sidebarSender(worker), { name: 'Codex', preset: 'Codex', avatar: undefined, live: true });
  assert.equal(worker.messages[0].content, send.message);
  const message = { role: 'assistant', content: 'report', stopReason: 'stop', timestamp: 2 };
  service.event(worker, { type: 'message_end', message });
  worker.messages.push(message, { role: 'user', content: 'private' }, { role: 'assistant', content: 'private answer' });
  service.event(worker, { type: 'agent_end' });
  assert.equal(service.sidebarSender(worker), undefined, 'A newer local message replaces the caller');
  assert.deepEqual(await service.handle(result, auth), { phase: 'completed', text: 'report', truncated: false,
    evidence: { durationMs: (await service.handle(result, auth) as any).evidence.durationMs, tools: { started: 0, completed: 0, failed: 0 } } });
  await service.handle(send, auth);
  assert.equal(inputs.length, 1);
  await assert.rejects(service.handle({ ...send, message: 'different' }, auth), /key-conflict/);
  const restored = new WorkerSessions(root, bridge);
  const [real, fake] = await restored.decorate('ordinary', [{ ...raw, entryId: 'a' },
    { ...raw, entryId: 'b', desktopSender: auth.signature }]);
  assert.equal(real.desktopSender?.name, 'Codex');
  assert.equal(fake.desktopSender, undefined);
  worker.messages = [real, message];
  assert.deepEqual(restored.sidebarSender(worker), { name: 'Codex', preset: 'Codex', avatar: undefined, live: false });
  worker.messages.push(fake);
  assert.equal(restored.sidebarSender(worker), undefined);
  assert.equal((await restored.decorate('copy', [{ ...raw, entryId: 'a' }]))[0].desktopSender, undefined);
});
test('intervention closes reply and cancellation rights, even under the same agent run', async t => {
  const { service, auth, worker, start, bridge } = await fixture(t);
  await start();
  service.event(worker, { type: 'message_start', message: { role: 'user', content: 'private', timestamp: 3 } });
  service.event(worker, { type: 'agent_end' });
  assert.deepEqual(await service.handle(result, auth), { phase: 'intervened' });
  await assert.rejects(service.handle({ ...result, action: 'stop' }, auth), /stale/);
  bridge.open = async () => assert.fail('a receipt alone must not wake the native runtime');
  assert.deepEqual(await service.handle(result, auth), { phase: 'intervened' });
  await assert.rejects(service.handle({ ...result, key: 'absent' }, auth), /stale/);
  await assert.rejects(service.handle(result, { ...auth, grant: { ...auth.grant, results: false } }), /scope/);
});
test('authorization is narrow and rechecked at RPC admission', async t => {
  const { service, auth, worker, inputs, bridge, version } = await fixture(t);
  await assert.rejects(service.handle({ ...send, session: 'other' }, auth), /scope/);
  await assert.rejects(service.handle({ method: 'session', session: 'ordinary', action: 'history' }, auth), /scope/);
  worker.permissionPreset = 'full-access';
  await assert.rejects(service.handle({ ...send, version: await version() }, auth), /scope/);
  auth.grant.native = true;
  bridge.submit = async (_, text, _original, valid) => { auth.current = () => false; valid(); inputs.push(text); };
  await assert.rejects(service.handle({ ...send, version: await version() }, auth), /stale/);
  assert.equal(inputs.length, 0);
  assert.equal(worker.mutating, false);
});
test('stop never targets a queued user message, another pairing or a replacement transport', async t => {
  const { service, worker, start, bridge, auth } = await fixture(t);
  let stops = 0;
  bridge.stop = async () => { stops++; };
  const stop = { ...result, action: 'stop' } as const;
  await start();
  await assert.rejects(service.handle(stop, { ...auth, caller: 'other' }), /stale/);
  worker.queued = true;
  await assert.rejects(service.handle(stop, auth), /stale/);
  worker.queued = false;
  await service.handle(stop, auth);
  worker.rpc = {} as SessionRuntime['rpc'];
  await assert.rejects(service.handle(stop, auth), /stale/);
  assert.equal(stops, 1);
});
test('model selection must match the native catalog and requires control', async t => {
  const { service, auth, bridge } = await fixture(t);
  bridge.models = () => [{ id: 'local', provider: 'fixture', name: 'Fixture', thinkingLevels: ['high'] }];
  const info = await service.handle({ method: 'session', session: 'ordinary', action: 'inspect' }, auth) as any;
  const op = { method: 'session', session: 'ordinary', action: 'model', model: info.models[0].id, effort: 'high', version: info.version } as const;
  await assert.rejects(service.handle({ ...op, effort: 'unknown' }, auth), /scope/);
  assert.deepEqual(await service.handle(op, auth), { applied: true });
  auth.grant.control = false;
  await assert.rejects(service.handle(op, auth), /scope/);
});

test('strict attachment, wait and batch parameters never accept paths, caller ids or oversized frames', () => {
  const parse = (params: object) => parseWorkerOperation({ protocol: workerProtocol, method: 'session', params: { session: link, ...params } });
  const upload = { action: 'upload', key: 'once', upload: randomUUID(), offset: 0, size: 1, name: 'demo.txt', data: 'eA==' };
  assert.equal(parse(upload).method, 'session');
  for (const extra of [{ name: '../private' }, { name: 'keys.txt:ads' }, { name: 'NUL.exe' }, { name: 'a\\b' },
    { name: 'D:/private' }, { path: 'secret' }, { mime: 'image/svg+xml' }, { size: 5 }, { data: 'eA' }, { data: 'x'.repeat(90000) }])
    assert.throws(() => parse({ ...upload, ...extra }), /invalid-input/);
  for (const params of [{ action: 'wait', key: 'k', timeoutMs: 15001 }, { action: 'wait', key: 'k', cursor: '0' },
    { action: 'artifact', key: 'k', artifact: 'file.txt', offset: 0 }, { action: 'recent', caller: 'x' },
    { action: 'send', message: 'ok', key: 'k', attachments: [upload.upload, upload.upload] }])
    assert.throws(() => parse(params), /invalid-input/);
  const batch = (items: object[]) => parseWorkerOperation({ protocol: workerProtocol, method: 'batch_status', params: { items } });
  assert.deepEqual(batch([{ taskId: 't' }, { session: link, key: 'k' }]),
    { method: 'batch_status', items: [{ taskId: 't' }, { session: 'ordinary', key: 'k' }] });
  for (const items of [[], [{ taskId: 't', key: 'k' }], Array(17).fill({ taskId: 't' }), [{ session: link, key: 'k', action: 'stop' }]])
    assert.throws(() => batch(items), /invalid-input/);
});

test('stale inspect cannot override local messages, native model changes, stop ABA or another transport', async t => {
  const { service, auth, worker, version, inputs, bridge, start, finish, info } = await fixture(t);
  await assert.rejects(service.handle(send, auth), /inspect-required/);
  await start();
  finish();
  assert.equal((await info('once')).changedSince, false);
  const prior = await version();
  service.event(worker, { type: 'message_start', message: { role: 'user', timestamp: 5, content: 'secret' } });
  worker.messages.push({ role: 'user', timestamp: 5, content: 'secret' });
  assert.equal((await info('once')).changedSince, true);
  assert.equal((await info()).changedSince, true);
  assert.doesNotMatch(JSON.stringify(await info('once')), /secret/);
  const next = { ...send, key: 'next' };
  await assert.rejects(service.handle({ ...next, version: prior }, auth), /session-changed/);
  await assert.rejects(service.handle({ ...next, version: await version() }, auth), /session-changed/);
  const reviewed = { ...next, reviewedKey: 'once' };
  const before = (await info('once')).version;
  worker.rpc = {} as SessionRuntime['rpc'];
  await assert.rejects(service.handle({ ...reviewed, version: before }, auth), /session-changed/);
  const current = (await info('once')).version;
  worker.state!.thinkingLevel = 'high';
  await assert.rejects(service.handle({ ...reviewed, version: current }, auth), /session-changed/);
  bridge.submit = async (_, _text, _original, valid, sent) => {
    worker.stopRevision = (worker.stopRevision ?? 0) + 1;
    valid();
    sent();
    assert.fail('stale submit');
  };
  await assert.rejects(service.handle({ ...reviewed, version: (await info('once')).version }, auth), /session-changed/);
  assert.equal((await service.handle({ ...result, key: next.key }, auth) as any).evidence.failure, 'not-submitted');
  assert.equal(inputs.length, 1);
});

test('review of a fresh, explicit own key is required after local input, with no access to that input', async t => {
  const { service, worker, auth, start, finish, info, inputs } = await fixture(t);
  await start();
  finish();
  worker.messages.push({ role: 'user', content: 'private local correction', timestamp: 5 });
  const implicit = await info(), explicit = await info('once');
  assert.equal(explicit.reviewRequired, true);
  assert.equal(implicit.capabilities.canSend, false);
  assert.equal(explicit.capabilities.canSend, true);
  assert.equal(explicit.previousPhase, 'completed');
  assert.equal((await info('nonexistent')).capabilities.canSend, false);
  assert.doesNotMatch(JSON.stringify(explicit), /private local/);
  const next = { ...send, key: 'next', version: explicit.version };
  for (const invalid of [next, { ...next, reviewedKey: 'absent' },
    { ...next, version: implicit.version }, { ...next, version: implicit.version, reviewedKey: 'once' }])
    await assert.rejects(service.handle(invalid, auth), /session-changed/);
  await assert.rejects(service.handle({ ...inspect, action: 'model', model: 'a'.repeat(64), version: implicit.version }, auth), /session-changed/);
  assert.equal(inputs.length, 1);
  await service.handle({ ...next, reviewedKey: 'once' }, auth);
  assert.equal(inputs.length, 2);
  assert.equal((await info('once')).capabilities.canSend, false);
  assert.equal((await service.handle(result, auth) as any).text, 'report');
});

test('send-only grants respect local intervention without access to the previous result or context', async t => {
  const { service, worker, auth, start, finish, info, inputs } = await fixture(t);
  auth.grant.results = false;
  await start();
  finish('private reply');
  await assert.rejects(service.handle(send, auth), /key-conflict/);
  const settled = await info('once'), unknown = await info('other');
  assert.equal(settled.capabilities.canSend, true);
  assert.equal(settled.reviewRequired, false);
  assert.equal(unknown.capabilities.canSend, false);
  assert.equal(unknown.reviewRequired, undefined);
  assert.doesNotMatch(JSON.stringify([settled, unknown]), /previousPhase|changedSince|contextSize|private reply/);
  worker.messages.push({ role: 'user', content: 'local correction', timestamp: 4 });
  const fresh = await info(), reviewed = await info('once');
  assert.equal(fresh.capabilities.canSend, false);
  assert.equal(reviewed.capabilities.canSend, true);
  assert.equal(reviewed.reviewRequired, true);
  assert.doesNotMatch(JSON.stringify([fresh, reviewed]), /previousPhase|changedSince|contextSize|private reply|local correction/);
  const next = { ...send, key: 'next' };
  await assert.rejects(service.handle({ ...next, version: fresh.version }, auth), /session-changed/);
  await assert.rejects(service.handle({ ...next, version: reviewed.version }, auth), /session-changed/);
  await assert.rejects(service.handle(result, auth), /scope/);
  assert.equal(inputs.length, 1);
  await service.handle({ ...next, version: reviewed.version, reviewedKey: 'once' }, auth);
  assert.equal(inputs.length, 2);
});

for (const status of ['idle', 'failed', 'interrupted'] as const) {
  test(`local Enter wins before issue, even on a previously ${status} runtime`, async t => {
    const { service, worker, auth, inputs, bridge, version } = await fixture(t);
    worker.failed = status === 'failed';
    worker.interrupted = status === 'interrupted';
    let preparing!: () => void, resume!: () => void;
    const ready = new Promise<void>(resolve => { preparing = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    bridge.submit = async (_, text, _original, valid, sent) => {
      preparing();
      await gate;
      valid();
      sent();
      inputs.push(text);
    };
    const submission = service.handle({ ...send, version: await version() }, auth);
    await ready;
    const released = service.yieldToLocalInput(worker);
    assert.ok(released && worker.mutating);
    resume();
    await Promise.all([released, assert.rejects(submission, /session-changed/)]);
    assert.equal(worker.mutating, false);
    assert.equal(service.preparing(worker), false);
    assert.equal(service.retains(worker), false);
    assert.deepEqual(inputs, []);
    assert.equal((await service.handle(result, auth) as any).evidence.failure, 'not-submitted');
  });
}

for (const stage of ['preparing', 'issued', 'acknowledged'] as const) {
  test(`local input stays deliverable exactly once when the external RPC is ${stage}`, async t => {
    const { service, bridge, auth, worker, inputs, version, finish } = await fixture(t);
    const local: string[] = [];
    const queue = new PendingMessages(() => {}, (_, e) => assert.fail(String(e)), undefined, undefined, undefined,
      async (_, payload, valid, issued) => {
        assert.ok(valid());
        issued();
        local.push(String(payload.message));
      }, w => service.awaitingInput(w));
    let ready!: () => void, release!: () => void;
    const waiting = new Promise<void>(resolve => { ready = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    bridge.submit = async (_, text, _original, valid, sent) => {
      if (stage === 'preparing') { ready(); await gate; }
      valid();
      sent();
      inputs.push(text);
      if (stage === 'issued') { ready(); await gate; }
    };
    const submitting = service.handle({ ...send, version: await version() }, auth);
    if (stage === 'acknowledged') await submitting;
    else await waiting;
    assert.equal(service.preparing(worker), stage !== 'acknowledged');
    assert.equal(service.awaitingInput(worker), stage !== 'preparing');
    if (stage !== 'preparing') assert.equal(service.yieldToLocalInput(worker), undefined);
    const key = queue.enqueue(worker, 'private', { message: 'private' });
    await queue.drain(worker);
    assert.deepEqual(local, []);
    release();
    if (stage === 'preparing') {
      await assert.rejects(submitting, /stale/);
      assert.equal((await service.handle(result, auth) as any).evidence.failure, 'not-submitted');
      assert.equal(inputs.length, 0);
    } else {
      await submitting;
      await queue.drain(worker);
      await assert.rejects(queue.steer(worker, key, 0), /cannot send/);
      assert.equal(local.length, 0);
      const pending = await service.handle(wait, auth) as any;
      assert.equal(pending.queued, true);
      assert.doesNotMatch(JSON.stringify(pending), /private/);
      assert.equal(inputs.length, 1);
      service.event(worker, { type: 'agent_start' });
      worker.runActive = worker.busy = true;
      const message = { role: 'user', timestamp: 1, content: inputs[0] };
      worker.messages.push(service.event(worker, { type: 'message_start', message }).message!);
      assert.equal(service.awaitingInput(worker), false);
      await queue.drain(worker);
      assert.equal(local.length, 0);
      finish();
      worker.busy = false;
      assert.equal((await service.handle(result, auth) as any).text, 'report');
    }
    await queue.drain(worker);
    await queue.drain(worker);
    assert.deepEqual(local, ['private']);
    assert.equal(queue.delivered(worker, 'private'), true);
    assert.equal(queue.list(worker).length, 0);
  });
}

test('an acknowledged or timed-out submission reserves the gap before agent_start and never resubmits', async t => {
  const { service, worker, auth, bridge, version, inputs } = await fixture(t);
  bridge.submit = async (_, text, _original, _valid, sent) => { sent(); inputs.push(text); throw new Error('timeout'); };
  const op = { ...send, version: await version() };
  assert.deepEqual(await service.handle(op, auth), { phase: 'unknown' });
  await assert.rejects(service.handle({ ...op, key: 'next' }, auth), /busy/);
  assert.equal((await service.handle(wait, auth) as any).phase, 'submitted');
  assert.equal(service.retains(worker), true);
  service.dispose(worker);
  assert.equal(service.retains(worker), false);
  assert.equal((await service.handle(wait, auth) as any).phase, 'unknown');
  assert.deepEqual(await service.handle(op, auth), { phase: 'unknown' });
  const uncertain = await service.handle({ ...inspect, previousKey: op.key }, auth) as any;
  assert.equal(uncertain.capabilities.canSend, false);
  assert.equal(uncertain.reviewRequired, undefined);
  await assert.rejects(service.handle({ ...send, key: 'fresh', reviewedKey: op.key, version: uncertain.version }, auth), /session-changed/);
  await assert.rejects(service.handle({ ...send, key: 'fresh', version: uncertain.version }, auth), /session-changed/);
  assert.equal(inputs.length, 1);
});

test('only confirmed local stop frees the native queue after an unconfirmed RPC; it never replays the caller', async t => {
  const { service, worker, auth, version, inputs, info } = await fixture(t);
  const local: string[] = [];
  const queue = new PendingMessages(() => {}, (_, err) => assert.fail(String(err)), undefined, undefined, undefined,
    async (_, payload, valid, issued) => { assert.ok(valid()); issued(); local.push(String(payload.message)); },
    w => service.awaitingInput(w));
  let clear = false;
  worker.rpc.request = async type => {
    if (type === 'clear_queue' && !clear) throw new Error('not cleared');
    return {};
  };
  const op = { ...send, version: await version() };
  await service.handle(op, auth);
  const entry = queue.enqueue(worker, 'local', { message: 'local' });
  const stop = () => queue.recoverConnected(worker, () => true, true, () => service.locallyStopped(worker));
  await assert.rejects(stop(), /not cleared/);
  assert.ok(service.awaitingInput(worker));
  await assert.rejects(queue.steer(worker, entry, 0), /cannot send/);
  clear = true;
  await stop();
  assert.equal(service.awaitingInput(worker), false);
  assert.equal((await service.handle(wait, auth) as any).phase, 'unknown');
  assert.equal((await info('once')).capabilities.canSend, false);
  await queue.drain(worker);
  assert.deepEqual(local, []);
  await queue.steer(worker, entry, 0);
  assert.equal(queue.delivered(worker, 'local'), true);
  assert.deepEqual(local, ['local']);
  assert.deepEqual(await service.handle(op, auth), { phase: 'unknown' });
  assert.equal(inputs.length, 1);
});

test('RPC refusals release the runtime but never retry the same key or expose runtime errors', async t => {
  const { service, auth, worker, bridge, version, info } = await fixture(t);
  let calls = 0;
  bridge.submit = async (_, _text, _original, _valid, sent) => { calls++; sent(); throw new RpcCommandError('private'); };
  assert.deepEqual(await service.handle({ ...send, version: await version() }, auth), { phase: 'failed' });
  assert.equal(service.retains(worker), false);
  const response = await service.handle(result, auth) as any;
  assert.equal(response.evidence.failure, 'rejected');
  assert.doesNotMatch(JSON.stringify(response), /private/);
  assert.equal((await info()).idle, true);
  assert.equal((await info()).capabilities.canSend, false);
  assert.equal((await info('once')).capabilities.canSend, true);
  assert.deepEqual(await service.handle(send, auth), { phase: 'failed' });
  assert.equal(calls, 1);
});

test('a late signed prompt resolves the very same uncertain receipt after an RPC timeout', async t => {
  const { service, worker, auth, bridge, version, finish, info } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  let content = '';
  bridge.submit = async (_, text, _original, _valid, sent) => { content = text; sent(); throw new Error('timeout'); };
  await service.handle({ ...send, version: await version() }, auth);
  t.mock.timers.tick(31000);
  assert.equal((await service.handle(wait, auth) as any).phase, 'unknown');
  assert.equal((await info()).capabilities.canSend, false);
  assert.ok(service.retains(worker));
  service.event(worker, { type: 'agent_start' });
  worker.messages.push(service.event(worker, { type: 'message_start', message: { role: 'user', content, timestamp: 1 } }).message!);
  const running = await service.handle(wait, auth) as any;
  assert.equal(running.phase, 'running');
  assert.equal(running.elapsedMs, 31000);
  finish();
  assert.equal((await service.handle(result, auth) as any).text, 'report');
});

test('recovery only discloses a coarse failure, not an error message, partial text or history', async t => {
  const { worker, start, auth, info, service } = await fixture(t);
  await start();
  const message = { role: 'assistant', content: 'partial private', timestamp: 2, stopReason: 'length', errorMessage: 'secret' };
  service.event(worker, { type: 'message_end', message });
  worker.messages.push(message);
  service.event(worker, { type: 'agent_end', desktopRecoveryPending: true });
  assert.equal((await service.handle(wait, auth) as any).activity, 'recovering');
  worker.failed = true;
  service.event(worker, { type: 'agent_settled', desktopRecoverySettled: true });
  worker.runActive = false;
  const response = await service.handle(result, auth) as any;
  assert.equal(response.phase, 'failed');
  assert.equal(response.evidence.failure, 'length');
  assert.equal(response.evidence.usage, undefined);
  assert.doesNotMatch(JSON.stringify(response), /partial|private|secret/);
  const after = await info('once');
  assert.equal(after.previousPhase, 'failed');
  assert.equal(after.changedSince, false);
  assert.equal(after.capabilities.canSend, true);
  worker.permissionPreset = 'full-access';
  assert.equal((await info()).capabilities.canSend, false);
});

test('automatic native recovery binds its final answer to the same key without counting placeholder usage', async t => {
  const { worker, start, auth, finish, service, inputs } = await fixture(t);
  await start();
  const first = { role: 'assistant', content: 'internal partial', timestamp: 1, stopReason: 'length',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  service.event(worker, { type: 'message_end', message: first });
  worker.messages.push(first);
  service.event(worker, { type: 'agent_end', desktopRecoveryPending: true });
  service.event(worker, { type: 'agent_start', desktopRecoveryContinuation: true });
  finish('complete after recovery');
  const response = await service.handle(result, auth) as any;
  assert.equal(response.phase, 'completed');
  assert.equal(response.text, 'complete after recovery');
  assert.equal(response.evidence.usage, undefined);
  assert.equal(response.evidence.failure, undefined);
  assert.equal(inputs.length, 1);
});

test('progress is scoped and coarse, waits skip cold opens, stop and disconnect do not contend with reads', async t => {
  const { service, auth, worker, bridge, start, finish, root } = await fixture(t);
  await start();
  const watch = async (cursor?: string, timeoutMs = 1000) => service.handle({ ...wait, cursor, timeoutMs }, auth) as Promise<any>;
  const first = await watch();
  assert.equal(first.activity, 'model');
  bridge.eligible = () => false;
  assert.equal((await watch()).cursor, first.cursor, 'navigating elsewhere must not lose a live turn');
  bridge.eligible = () => true;
  const change = watch(first.cursor);
  service.event(worker, { type: 'tool_execution_start', toolName: 'secret-tool', toolCallId: 'secret', args: { secret: 1 } });
  const working = await change;
  assert.deepEqual(working.tool, { category: 'other', status: 'in_progress' });
  const pause = watch(working.cursor);
  worker.pendingUI.set('secret', { type: 'extension_ui_request', id: 'secret', method: 'confirm', title: 'secret' });
  const pending = await pause;
  assert.deepEqual(pending.waiting, { owner: 'user', reason: 'confirmation' });
  assert.doesNotMatch(JSON.stringify([first, working, pending]), /secret/);
  worker.pendingUI.clear();
  service.event(worker, { type: 'tool_execution_end', toolCallId: 'secret', isError: true });
  const update = await watch(pending.cursor);
  assert.equal(update.lastTool.status, 'failed');
  assert.equal((await watch(update.cursor, 10)).cursor, update.cursor);
  const controller = new AbortController();
  const aborted = service.handle({ ...wait, cursor: update.cursor }, { ...auth, signal: controller.signal });
  controller.abort();
  await assert.rejects(aborted, /revoked/);
  assert.ok(service.retains(worker));
  const watching = watch(update.cursor);
  let stops = 0;
  bridge.stop = async () => { stops++; };
  await service.handle({ ...result, action: 'stop' }, auth);
  assert.equal(stops, 1);
  finish();
  const done = await watching;
  assert.equal(done.phase, 'completed');
  assert.equal(done.evidence.tools.failed, 1);
  assert.deepEqual(done.evidence.byCategory, { other: { completed: 0, failed: 1 } });
  assert.doesNotMatch(JSON.stringify(done), /secret/);
  assert.equal(done.evidence.usage, undefined);
  bridge.open = async () => assert.fail('must not open a historical session');
  const restored = new WorkerSessions(root, bridge);
  assert.deepEqual(await restored.handle(recent, auth), { session: 'ordinary', items: [{ key: 'once', phase: 'completed' }] });
  assert.equal((await restored.handle(wait, auth) as any).phase, 'completed');
  assert.deepEqual(await restored.handle(recent, { ...auth, caller: 'other' }), { session: 'ordinary', items: [] });
  await assert.rejects(restored.handle(wait, { ...auth, caller: 'other' }), /stale/);
  auth.grant.results = false;
  await assert.rejects(restored.handle(recent, auth), /scope/);
  await assert.rejects(restored.handle(wait, auth), /scope/);
});

test('session progress follows native tool categories, exit codes and follow-up checks', () => {
  assert.deepEqual(['exec_command', 'run_command', 'list_directory', 'search_files', 'fetch_url'].map(activityFor),
    ['command', 'command', 'list', 'search', 'search']);
  const ended = { type: 'tool_execution_end', isError: false };
  const execution = { status: 'exited', exitCode: 1 };
  assert.equal(toolOutcome('command', { ...ended, result: { details: { execution } } }), 'failed');
  assert.equal(toolOutcome('write', { ...ended, result: { details: { thenRun: { command: 'check', execution } } } }), 'failed');
  assert.equal(toolOutcome('command', { ...ended, result: { details: { execution: { status: 'unknown' } } } }), 'unknown');
  assert.equal(toolOutcome('command', { ...ended, notExecuted: { kind: 'blocked' } }), 'failed');
  assert.equal(toolOutcome('read', { type: 'tool_execution_end' }), 'unknown');
});

test('tool evidence reports only paired outcomes by category, not arguments, output or inferred tests', async t => {
  const { service, worker, auth, start, finish } = await fixture(t);
  await start();
  for (const [toolCallId, toolName] of [['a', 'read_file'], ['b', 'bash'], ['c', 'shell'], ['d', 'edit_file']])
    service.event(worker, { type: 'tool_execution_start', toolCallId, toolName, args: { command: 'private command' } });
  for (const toolCallId of ['b', 'a', 'b', 'missing', 'c'])
    service.event(worker, { type: 'tool_execution_end', toolCallId, result: { isError: toolCallId === 'b', output: 'private output' } });
  finish();
  const { evidence } = await service.handle(result, auth) as any;
  assert.deepEqual(evidence.tools, { started: 4, completed: 2, failed: 1 });
  assert.deepEqual(evidence.byCategory, { read: { completed: 1, failed: 0 }, command: { completed: 1, failed: 1 } });
  assert.doesNotMatch(JSON.stringify(evidence), /private|bash|test/i);
});

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const picture = () => ({ ...result, action: 'upload' as const, upload: randomUUID(), name: 'view.png',
  offset: 0, size: png.length, data: png.toString('base64'), mime: 'image/png' });

test('restart recovers abandoned file uploads but preserves unrelated and unexpected entries', async t => {
  const { root, service, bridge, auth } = await fixture(t);
  auth.grant.attachments = true;
  await service.handle({ ...picture(), name: 'pending.txt', mime: undefined }, auth);
  const staging = join(root, 'staging');
  assert.equal((await readdir(staging)).length, 1);
  const other = randomUUID();
  await mkdir(join(staging, other));
  await writeFile(join(staging, other, 'a'), 'a');
  await writeFile(join(staging, other, 'b'), 'b');
  await writeFile(join(staging, 'keep'), 'keep');
  await new WorkerSessions(root, bridge).recoverStaging();
  assert.deepEqual((await readdir(staging)).sort(), [other, 'keep'].sort());
  assert.equal((await readdir(join(staging, other))).length, 2);
});

test('rebound trusted projects do not inherit inspected versions, staged uploads or recent receipts', async t => {
  const { service, auth, worker, start, finish, version, inputs } = await fixture(t);
  auth.grant.attachments = true;
  worker.state!.model = { id: 'vision', name: 'Vision', provider: 'fixture', input: ['image', 'text'] };
  await start();
  finish();
  const before = await version();
  const staged = { ...picture(), key: 'new' };
  await service.handle(staged, auth);
  const rebound = { ...auth, projects: [{ ...auth.projects[0], id: 'replacement' }],
    grant: { ...auth.grant, projects: ['replacement'] } };
  const next = { ...send, key: staged.key, attachments: [staged.upload] };
  await assert.rejects(service.handle({ ...next, version: before }, rebound), /session-changed/);
  const current = await service.handle(inspect, rebound) as any;
  await assert.rejects(service.handle({ ...next, version: current.version }, rebound), /attachment-unavailable/);
  await assert.rejects(service.handle(result, rebound), /stale/);
  assert.deepEqual((await service.handle(recent, rebound) as any).items, []);
  assert.equal(inputs.length, 1);
});

const write = (path: string, content: string, id = 'write1'): Message => ({ role: 'assistant',
  content: [{ type: 'toolCall', id, name: 'write_file', arguments: { path, content } }], stopReason: 'toolUse' });
const confirmation: Message = { role: 'toolResult', toolName: 'write_file', toolCallId: 'write1', content: 'private', isError: false };

test('only paired successful writes, final images and closed top-level code cross the attachment grant', async t => {
  const { service, auth, worker, start, finish, info, root, bridge } = await fixture(t);
  auth.grant.attachments = true;
  await start();
  const file = 'a'.repeat(sessionChunkBytes - 1) + '测试';
  const usage = { input: 10, output: 8, cacheRead: 1, cacheWrite: 2 };
  const tool = { ...write('web/output.html', file), usage };
  service.event(worker, { type: 'message_end', message: tool });
  worker.messages.push(tool, confirmation);
  const code = '<main>Hi</main>';
  const output = finish([{ type: 'text', text: `\`\`\`html\n${code}\n\`\`\`` }, { type: 'thinking', thinking: 'private' },
    { type: 'image', mimeType: 'image/png', data: png.toString('base64') }]);
  const response = await service.handle(result, auth) as any;
  assert.deepEqual(response.evidence.usage, { ...usage, reports: 1 });
  assert.doesNotMatch(JSON.stringify(response), /private|web\/|base64/);
  assert.deepEqual(response.artifacts.map((a: any) => a.source), ['write-input', 'assistant-image', 'code-block']);
  const restored = new WorkerSessions(root, bridge);
  for (const [i, expected] of [Buffer.from(file), png, Buffer.from(code)].entries()) {
    const descriptor = response.artifacts[i];
    const parts: Buffer[] = [];
    for (let offset = 0; offset < descriptor.size;) {
      const part = await restored.handle({ ...result, action: 'artifact', artifact: descriptor.id, offset }, auth) as any;
      assert.equal(part.offset, offset);
      assert.ok(part.next > offset);
      parts.push(Buffer.from(part.data, 'base64'));
      offset = part.next;
    }
    assert.deepEqual(Buffer.concat(parts), expected);
    assert.equal(createHash('sha256').update(expected).digest('hex'), descriptor.sha256);
  }
  const op = { ...result, action: 'artifact', artifact: response.artifacts[0].id, offset: 0 } as const;
  await assert.rejects(service.handle({ ...op, offset: 1 }, auth), /invalid-input/);
  await assert.rejects(service.handle(op, { ...auth, caller: 'other' }), /stale/);
  await assert.rejects(service.handle(op, { ...auth, revision: 'revoked' }), /stale/);
  delete auth.grant.attachments;
  assert.equal((await info()).capabilities.artifacts, false);
  assert.equal((await service.handle(result, auth) as any).artifacts, undefined);
  await assert.rejects(service.handle(op, auth), /scope/);
  auth.grant.attachments = true;
  worker.messages[1] = write('web/output.html', 'changed');
  await assert.rejects(service.handle(op, auth), /unconfirmed/);
  output.content = 'different';
  await assert.rejects(service.handle(result, auth), /unconfirmed/);
});

test('unpaired, hidden, ambiguous, sensitive and partial content cannot become deliverables', () => {
  const end = { role: 'assistant', content: '[file](local.html)\n![image](https://example.test/image)\n```js\npartial', stopReason: 'stop' };
  const call = write('project.html', 'ok');
  const no = (...messages: Message[]) => assert.deepEqual(sessionArtifacts(process.cwd(), 'id', [...messages, end]), []);
  no();
  no(call, { ...confirmation, isError: true });
  no(call, { ...confirmation, isError: undefined });
  no({ ...call, display: false }, confirmation);
  no({ ...call, desktopImported: true }, confirmation);
  no(call, confirmation, call);
  no(call, confirmation, confirmation);
  no(confirmation, call);
  no(call, confirmation, { role: 'user', content: 'local' });
  for (const path of ['../outside.txt', 'auth.json', '.git/config', '.env.local', 'vault.pem']) no(write(path, 'ok'), confirmation);
  no(write('public.json', 'password="not public"'), confirmation);
  no({ ...end, content: '```js\ninternal\n```' });
  const code = 'a'.repeat(50000);
  const large = sessionArtifacts(process.cwd(), 'id', [{ ...end, content: `~~~js\n${code}\n~~~` }]);
  assert.equal(large[0].bytes.toString(), code);
  assert.equal(large[0].descriptor.name, 'code-1.js');
});

test('attachments need a grant, complete scoped chunks and image support before native RPC', async t => {
  const { service, worker, info, auth, version, inputs } = await fixture(t);
  const upload = picture();
  assert.equal((await info()).capabilities.files, false);
  await assert.rejects(service.handle(upload, auth), /scope/);
  auth.grant.attachments = true;
  assert.equal((await info()).capabilities.images, false);
  await assert.rejects(service.handle({ ...upload, mime: 'image/jpeg' }, auth), /attachment-unavailable/);
  assert.deepEqual(await service.handle(upload, auth), { upload: upload.upload, complete: true, offset: png.length });
  await assert.rejects(service.handle(upload, auth), /attachment-unavailable/);
  for (const other of [{ ...auth, caller: 'other' }, { ...auth, revision: 'rotated' }]) {
    const inspected = await service.handle(inspect, other) as any;
    await assert.rejects(service.handle({ ...send, version: inspected.version, attachments: [upload.upload] }, other), /attachment-unavailable/);
  }
  await assert.rejects(service.handle({ ...send, key: 'other', version: await version(), attachments: [upload.upload] }, auth), /attachment-unavailable/);
  await assert.rejects(service.handle({ ...send, version: await version(), attachments: [upload.upload] }, auth), /image-unsupported/);
  assert.equal(worker.mutating, false);
  assert.deepEqual(inputs, []);
});

test('temporary files, native images and signatures remain bound to the original sender and bytes', async t => {
  const { service, bridge, worker, auth, root, version, info, finish } = await fixture(t);
  auth.grant.attachments = true;
  worker.state!.model = { id: 'vision', provider: 'local', name: 'Vision', input: ['text', 'image'] };
  assert.equal((await info()).capabilities.images, true);
  const upload = picture(), file = { ...upload, name: '报告.txt', mime: undefined, upload: randomUUID() };
  const bytes = Buffer.alloc(sessionChunkBytes + 32, 'a');
  const chunk = (offset: number) => ({ ...file, size: bytes.length, offset, data: bytes.subarray(offset, offset + sessionChunkBytes).toString('base64') });
  await service.handle(upload, auth);
  assert.equal((await service.handle(chunk(0), auth) as any).complete, false);
  const op = { ...send, version: await version(), attachments: [upload.upload, file.upload] };
  await assert.rejects(service.handle(op, auth), /attachment-unavailable/);
  await assert.rejects(service.handle({ ...chunk(sessionChunkBytes), name: 'other.txt' }, auth), /attachment-unavailable/);
  await service.handle(chunk(sessionChunkBytes), auth);
  let text = '', blocks: Content[] = [], submissions = 0;
  bridge.submit = async (_, raw, original, valid, sent, images) => {
    assert.equal(original, send.message);
    valid(); sent(); submissions++;
    text = raw; blocks = images;
  };
  await service.handle(op, auth);
  assert.equal(attachmentPresentation(text), undefined);
  const fileBlock = attachmentPresentation(text, 'worker')!;
  assert.equal(fileBlock.files[0].name, file.name);
  assert.deepEqual(await readFile(fileBlock.files[0].path), bytes);
  assert.deepEqual(blocks, [{ type: 'image', mimeType: upload.mime, data: upload.data }]);
  const raw = { role: 'user', timestamp: 10, entryId: 'entry-1', content: [{ type: 'text', text }, ...blocks] };
  service.event(worker, { type: 'agent_start' });
  const message = service.event(worker, { type: 'message_start', message: raw }).message!;
  assert.equal(message.desktopSender?.name, 'Codex');
  assert.deepEqual(message.desktopSender?.temporaryFiles, [file.name]);
  assert.deepEqual(message.content, [{ type: 'text', text: send.message }, ...blocks]);
  assert.ok(!JSON.stringify(message).includes('staging'));
  worker.messages.push(message);
  finish();
  assert.equal((await service.handle(op, auth) as any).phase, 'completed');
  assert.equal(submissions, 1);
  await assert.rejects(service.handle({ ...op, attachments: [file.upload] }, auth), /key-conflict/);
  await assert.rejects(service.handle(upload, auth), /key-conflict/);
  const restored = new WorkerSessions(root, bridge);
  const [valid] = await restored.decorate('ordinary', [raw]);
  assert.deepEqual(valid.content, message.content);
  assert.deepEqual(valid.desktopSender?.temporaryFiles, [file.name]);
  assert.equal((await info(send.key)).changedSince, false);
  auth.grant.history = true;
  const history = await restored.handle({ ...inspect, action: 'history' }, auth) as any;
  assert.equal(history.messages[0].text, send.message);
  const changed = { ...raw, content: [raw.content[0], { ...blocks[0], data: 'eA==' }] };
  assert.equal((await restored.decorate('ordinary', [changed]))[0].desktopSender, undefined);
  await assert.rejects(readFile(fileBlock.files[0].path), { code: 'ENOENT' });
});
