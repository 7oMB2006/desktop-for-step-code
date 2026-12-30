import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PluginFrontendBroker, type FrontendBinding } from '../electron/plugin-frontend-broker';
import { activityState, pluginActivity } from '../electron/plugin-activity';
import { parseFrontendCapabilities, type FrontendEvent, type FrontendPermission } from '../src/plugin-frontend-capabilities.mjs';

function defer<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
const request = (permission: FrontendPermission, id = randomUUID(), input: unknown = {}) =>
  ({ version: 1, permission, id, input });
const permissions = ['account.voices', 'model.tts', 'agent.message', 'agent.frontend'] as const;

test('activity is local, prompt-bound, deduplicated and cancellable without account access', async () => {
  let prompts = 0, current = false;
  const broker = new PluginFrontendBroker(async () => { prompts++; return true; },
    () => ({ description: 'activity', invoke: async () => ({ subscribed: true }) }));
  const events: FrontendEvent[] = [], id = randomUUID();
  broker.bind(id, { viewId: id, pluginId: 'example', instance: 'one', fingerprint: 'a', entry: 'static:pet', label: 'pet',
    declaration: { version: 1, permissions: ['agent.activity'] }, current: () => true,
    activityCurrent: () => current, emit: event => events.push(event) });
  assert.deepEqual(await broker.invoke(id, request('agent.activity')), { ok: false, error: 'UNAVAILABLE' });
  current = true;
  const first = request('agent.activity');
  assert.equal((await broker.invoke(id, first)).ok, true);
  assert.deepEqual(await broker.invoke(id, request('agent.activity')), { ok: false, error: 'BUSY' });
  broker.activity('waiting'); broker.activity('waiting');
  assert.deepEqual(broker.cancel(id, first.id), { ok: true, value: true });
  broker.activity('success');
  assert.equal((await broker.invoke(id, request('agent.activity'))).ok, true);
  assert.equal(prompts, 2);
  current = false;
  broker.activity('working');
  assert.equal(broker.lookup(id), undefined);
  assert.deepEqual(events.filter(e => e.status === 'activity'), [{ id: first.id, status: 'activity', state: 'waiting' }]);
});

test('parallel tools and approvals settle only on the bound completion event', () => {
  const worker = { runActive: true, pendingUI: new Map(), state: { sessionId: 'local' } } as Parameters<typeof pluginActivity>[0];
  const event = (type: string, toolCallId?: string) => pluginActivity(worker, { type, toolCallId });
  assert.equal(event('agent_start'), 'thinking');
  assert.equal(activityState(worker), 'thinking');
  assert.equal(event('tool_execution_start', 'one'), 'working');
  assert.equal(event('tool_execution_start', 'two'), 'working');
  assert.equal(event('tool_execution_end', 'one'), 'working');
  assert.equal(activityState(worker), 'working');
  worker.pendingUI.set('approval', {} as never);
  assert.equal(event('extension_ui_request'), 'waiting');
  assert.equal(activityState(worker), 'waiting');
  worker.pendingUI.clear();
  assert.equal(event('desktop_ui_expired'), 'working');
  assert.equal(event('tool_execution_end', 'two'), 'thinking');
  worker.runActive = false;
  assert.equal(pluginActivity(worker, { type: 'desktop_task_completed', sessionId: 'other' }), undefined);
  assert.equal(pluginActivity(worker, { type: 'desktop_task_completed', sessionId: 'local' }), 'success');
  assert.equal(event('agent_end'), undefined);
  assert.equal(activityState(worker), 'success');
  worker.rpc = {} as typeof worker.rpc;
  assert.equal(activityState(worker), 'idle');
  worker.pendingUI.set('idle approval', {} as never);
  assert.equal(event('extension_ui_request'), 'waiting');
  worker.pendingUI.clear();
  assert.equal(event('desktop_ui_expired'), 'idle');
  worker.failed = true;
  assert.equal(event('agent_end'), 'error');
  assert.equal(activityState(worker), 'error');
  worker.interrupted = true;
  assert.equal(event('agent_end'), 'idle');
});

function view(broker: PluginFrontendBroker, entry = 'package', instance = 'original', account = 'account-a', pluginId = 'real-plugin') {
  const events: FrontendEvent[] = [], id = randomUUID();
  let active = true;
  const binding: FrontendBinding = {
    viewId: id, pluginId, instance, fingerprint: `package-${instance}`, entry, label: 'Example',
    declaration: { version: 1, permissions: [...permissions] },
    current: () => active, readScope: { accountId: account, channel: 'coding', region: 'cn', workspace: 'workspace' },
    emit: event => events.push(event),
  };
  broker.bind(id, binding);
  return { id, events, leave: () => { active = false; } };
}

test('a changed pool cancels only affected in-flight frontend requests and ignores late replies', async () => {
  const ready = defer<void>(), release = defer<string>();
  let started = 0;
  const broker = new PluginFrontendBroker(async () => true, (_binding, req) => ({
    description: 'text', target: { model: String(req.input), reservation: {} },
    invoke: async () => { if (++started === 2) ready.resolve(); return release.promise; },
  }));
  const id = randomUUID();
  broker.bind(id, { viewId: id, pluginId: 'example', instance: 'one', fingerprint: 'fixture', entry: 'webui',
    label: 'plugin', declaration: { version: 1, permissions: ['model.text'] }, current: () => true, emit: () => {} });
  const follow = broker.invoke(id, request('model.text', randomUUID(), 'dfsc-decision'));
  const pinned = broker.invoke(id, request('model.text', randomUUID(), 'dfsc-decision-member'));
  await ready.promise;
  broker.textBindingsChanged(new Set(['dfsc-decision']));
  release.resolve('reply');
  assert.deepEqual(await follow, { ok: false, error: 'STALE_CONTEXT' });
  assert.deepEqual(await pinned, { ok: true, value: 'reply' });
});

test('versioned declarations are strict; unknown and repeated permissions cannot obtain partial grants', () => {
  assert.deepEqual(parseFrontendCapabilities({ version: 1, permissions: ['account.voices'] }),
    { version: 1, permissions: ['account.voices'] });
  for (const input of [
    { version: 2, permissions: ['account.voices'] },
    { version: 1, permissions: ['account.voices', 'account.voices'] },
    { version: 1, permissions: ['account.voices', 'account.secret'] },
    { version: 1, permissions: ['account.voices'], token: 'not a declaration' },
  ]) assert.equal(parseFrontendCapabilities(input), undefined);
});

test('plugin-scoped revocation clears only its own saved reads across both entries', async () => {
  const prompts: string[] = [];
  const broker = new PluginFrontendBroker(async binding => {
    prompts.push(`${binding.pluginId}/${binding.entry}`);
    return true;
  }, () => ({ description: '', invoke: async () => 'voices' }));
  const open = (pluginId: string, entry: string) => view(broker, entry, `${pluginId}-installation`, 'account-a', pluginId);
  const entries = ['package', 'webui'];
  const read = async (pluginId: string, entry: string) => {
    const { id } = open(pluginId, entry);
    assert.deepEqual(await broker.invoke(id, request('account.voices')), { ok: true, value: 'voices' });
    broker.revoke(id);
  };
  for (const entry of entries) {
    await read('audio', entry);
    await read('catalyst', entry);
  }
  broker.forgetReads(undefined, undefined, 'audio');
  for (const entry of entries) {
    await read('audio', entry);
    await read('catalyst', entry);
  }
  assert.deepEqual(prompts, ['audio/package', 'catalyst/package', 'audio/webui', 'catalyst/webui', 'audio/package', 'audio/webui']);
});

test('default denial, shape validation, replay and read grant reuse never start a paid action', async () => {
  const queried: FrontendPermission[] = [], prompt: FrontendPermission[] = [];
  const broker = new PluginFrontendBroker(async (_binding, permission) => {
    prompt.push(permission);
    return permission === 'account.voices';
  }, (_binding, value) => ({ description: '', invoke: async () => { queried.push(value.permission); return 1; } }));
  const a = view(broker);
  const voices = request('account.voices');
  assert.deepEqual(await broker.invoke(a.id, request('account.models')), { ok: false, error: 'UNDECLARED' });
  assert.deepEqual(await broker.invoke(a.id, { ...voices, version: 2 }), { ok: false, error: 'INVALID_REQUEST' });
  assert.deepEqual(queried, []);
  assert.equal((await broker.invoke(a.id, voices)).ok, true);
  assert.deepEqual(await broker.invoke(a.id, voices), { ok: false, error: 'REPLAY' });
  assert.deepEqual(await broker.invoke(a.id, request('model.tts')), { ok: false, error: 'DENIED' });
  assert.deepEqual(await broker.invoke(a.id, request('model.tts')), { ok: false, error: 'DENIED' });
  assert.deepEqual(queried, ['account.voices']);
  broker.revoke(a.id);
  const b = view(broker);
  assert.equal((await broker.invoke(b.id, request('account.voices'))).ok, true);
  assert.deepEqual(prompt, ['account.voices', 'model.tts']);
  broker.revokePermission(b.id, 'account.voices');
  const c = view(broker);
  assert.equal((await broker.invoke(c.id, request('account.voices'))).ok, true);
  assert.deepEqual(prompt, ['account.voices', 'model.tts', 'account.voices']);
});

for (const entry of ['package', 'webui']) test(`${entry}: replacement fences pending allowance and stale paid confirmations`, async () => {
  const oldRead = defer<string>(), oldApproval = defer<boolean>(), oldAgentApproval = defer<boolean>();
  let runningRead = false;
  const billable: string[] = [], deliveries: string[] = [];
  const broker = new PluginFrontendBroker(async (binding, permission) => {
    if (binding.instance === 'original' && permission === 'model.tts') return oldApproval.promise;
    if (binding.instance === 'original' && permission === 'agent.message') return oldAgentApproval.promise;
    return true;
  }, (binding, req) => ({ description: '', invoke: async () => {
    if (req.permission === 'model.tts') billable.push(binding.instance);
    if (req.permission === 'agent.message') deliveries.push(binding.instance);
    if (runningRead && req.permission === 'account.voices' && binding.instance === 'original') return oldRead.promise;
    return binding.instance;
  } }));
  const a = view(broker, entry), otherOldPage = view(broker, entry);
  await broker.invoke(a.id, request('account.voices'));
  runningRead = true;
  const read = broker.invoke(a.id, request('account.voices'));
  const tts = broker.invoke(a.id, request('model.tts'));
  const send = broker.invoke(otherOldPage.id, request('agent.message'));
  await turn();
  broker.forgetReads('original');
  broker.invalidate(binding => binding.instance === 'original');
  const b = view(broker, entry, 'replacement');
  assert.equal((await broker.invoke(b.id, request('account.voices'))).ok, true);
  assert.equal((await broker.invoke(b.id, request('model.tts'))).ok, true);
  assert.equal((await broker.invoke(b.id, request('agent.message'))).ok, true);
  oldRead.resolve('old-private-voice'); oldApproval.resolve(true); oldAgentApproval.resolve(true);
  for (const result of await Promise.all([read, tts, send])) assert.deepEqual(result, { ok: false, error: 'STALE_CONTEXT' });
  assert.deepEqual(billable, ['replacement']);
  assert.deepEqual(deliveries, ['replacement']);
  assert.equal(a.events.filter(event => event.status === 'succeeded').length, 1);
});

test('switching account while a read is pending drops late results and requires a fresh grant', async () => {
  const upstream = defer<string>();
  let prompts = 0, reads = 0;
  const broker = new PluginFrontendBroker(async () => { prompts++; return true; },
    () => ({ description: '', invoke: async () => ++reads === 1 ? upstream.promise : 'new list' }));
  const a = view(broker);
  const read = broker.invoke(a.id, request('account.voices'));
  await turn();
  a.leave();
  broker.forgetReads();
  broker.invalidate();
  const b = view(broker, 'package', 'original', 'account-b');
  assert.deepEqual(await broker.invoke(b.id, request('account.voices')), { ok: true, value: 'new list' });
  upstream.resolve('old list');
  assert.deepEqual(await read, { ok: false, error: 'STALE_CONTEXT' });
  assert.equal(prompts, 2);
});

test('cannot cancel or complete another page job; one exact Agent continuation receives the result', async () => {
  let broker: PluginFrontendBroker;
  broker = new PluginFrontendBroker(async () => true, (binding, req) => {
    const input = req.input as { job: string; text: string };
    const deliver = broker.response(binding.viewId, input.job);
    return { description: '', invoke: async () => { deliver(input.text); return true; } };
  });
  const a = view(broker), b = view(broker, 'webui');
  const event = { id: randomUUID(), status: 'request' as const, fields: { action: 'render' } };
  const controller = new AbortController();
  const completion = broker.present(a.id, event, controller.signal);
  await assert.rejects(broker.present(a.id, { ...event, id: randomUUID() }, controller.signal), /BUSY/u);
  await turn();
  assert.deepEqual(a.events, [event]);
  const input = { job: event.id, text: 'deliver to A only' };
  assert.deepEqual(await broker.invoke(b.id, request('agent.frontend', undefined, input)), { ok: false, error: 'STALE_CONTEXT' });
  assert.equal((await broker.invoke(a.id, request('agent.frontend', undefined, input))).ok, true);
  assert.equal(await completion, input.text);
  assert.deepEqual(await broker.invoke(a.id, request('agent.frontend', undefined, input)), { ok: false, error: 'STALE_CONTEXT' });
  const late = broker.present(a.id, { ...event, id: randomUUID() }, controller.signal);
  broker.revoke(a.id);
  await assert.rejects(late, /STALE_CONTEXT/u);
});

test('WAV artifact handles belong to an active request and can only complete it once', async () => {
  const wav = Buffer.alloc(44);
  wav.write('RIFF'); wav.write('WAVE', 8);
  const broker = new PluginFrontendBroker(async () => true,
    () => ({ description: '', invoke: async () => ({ mimeType: 'audio/wav', data: wav.toString('base64') }) }));
  const a = view(broker), b = view(broker, 'webui');
  const synth = () => broker.invoke(a.id, request('model.tts'));
  const before = await synth();
  assert.equal(before.ok && Object.hasOwn(before.value as object, 'artifact'), false);
  const id = randomUUID(), cancel = new AbortController();
  const response = broker.present(a.id, { id, status: 'request', fields: {} }, cancel.signal);
  await turn();
  const result = await synth();
  const artifact = result.ok && (result.value as { artifact: string }).artifact;
  assert.ok(artifact);
  assert.throws(() => broker.response(b.id, id, artifact), /STALE_CONTEXT/u);
  assert.throws(() => broker.response(a.id, randomUUID(), artifact), /STALE_CONTEXT/u);
  const deliver = broker.response(a.id, id, artifact);
  assert.deepEqual(deliver.bytes, wav);
  deliver('exact saved WAV');
  assert.equal(await response, 'exact saved WAV');
  assert.throws(() => deliver('duplicate'), /STALE_CONTEXT/u);
  const next = randomUUID();
  const aborted = broker.present(a.id, { id: next, status: 'request', fields: {} }, cancel.signal);
  await turn();
  const later = await synth();
  const secondArtifact = later.ok && (later.value as { artifact: string }).artifact;
  assert.ok(secondArtifact);
  const expired = broker.response(a.id, next, secondArtifact);
  cancel.abort(new Error('expired'));
  assert.throws(() => expired('too late'), /STALE_CONTEXT/u);
  await assert.rejects(aborted, /expired/u);
});
