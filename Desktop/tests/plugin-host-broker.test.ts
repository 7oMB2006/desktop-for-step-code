import assert from 'node:assert/strict';
import test from 'node:test';
import { withPluginHostAccount } from '../electron/plugin-host-account';
import { modelServicesSettings, saveModelServices } from '../electron/model-services';
import { serviceBinding, textBindingChanges } from '../electron/plugin-text-resources';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { hostService } from './fixtures/plugin-host-service';
import { PluginConfigurationStore } from '../electron/plugin-configuration.mjs';
import { HOST_ENV, LIMITS, HostClientError, newRequestId } from '../../examples/plugins/host-client/protocol.mjs';
import { createHostClient } from '../../examples/plugins/host-client/client.mjs';
import type { FollowLaunch, Invocation } from '../../examples/plugins/host-client/protocol.mjs';

const input = (revision: string): Invocation<'model.text'> => ({ revision, requestId: newRequestId(),
  capability: 'model.text', input: { messages: [{ role: 'user', content: 'fixture prompt' }] } });
async function clientFor(t: test.TestContext, fixture: Awaited<ReturnType<typeof hostService>>) {
  const launch = await fixture.broker.issue(fixture.descriptor, fixture.worker) as FollowLaunch;
  const client = createHostClient({ pluginId: fixture.descriptor.id, consumer: 'example',
    environment: { [HOST_ENV]: JSON.stringify(launch) } });
  t.after(() => client.close());
  return { launch, client };
}
const post = async (launch: FollowLaunch, route: string, value: unknown = {}, headers: Record<string, string> = {}) => {
  const response = await fetch(`${launch.broker.origin}/v1/${route}`, { method: 'POST',
    headers: { authorization: `Bearer ${launch.broker.token}`, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(value) });
  return { status: response.status, value: await response.json() as Record<string, any> };
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}
test('decision pool MCP binding cancels pending approval on removal and does not fall back to direct text', async t => {
  const f = await hostService(t, { configured: false, policies: true });
  const settings = modelServicesSettings(f.state.auth);
  const ref = settings.resources[0].ref;
  const selector = 'dfsc-decision';
  f.state.auth = saveModelServices(f.state.auth, { ...settings, policy: { ...settings.policy,
    decisionPool: { members: [ref], default: ref } } });
  await f.store.select(f.descriptor, { revision: 'unconfigured', mode: 'follow',
    account: serviceBinding(selector), models: { 'model.text': selector } });
  const { client } = await clientFor(t, f);
  const context = await client.context();
  assert.equal(context.capabilities[0].model, settings.resources[0].model);
  const confirming = deferred<void>(), release = deferred<boolean>();
  f.state.confirm = () => { confirming.resolve(); return release.promise; };
  const pending = client.invoke(input(context.revision));
  await confirming.promise;
  const before = f.state.auth;
  f.state.auth = saveModelServices(before, { revision: 1, policy: settings.policy });
  f.broker.invalidateTextBindings(textBindingChanges(before, f.state.auth).lost);
  release.resolve(true);
  await assert.rejects(pending, /STALE_CONTEXT|CANCELLED/);
  await assert.rejects(client.context(), /STALE_CONTEXT/);
  assert.equal(f.calls.length, 0);
});

test('Step 5 discovers and submits exact CN Step Plan text, image and video requests only after consent', async t => {
  const submitted: Array<{ path?: string; body: Record<string, unknown>; authorization?: string }> = [];
  const backend = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.method === 'GET') return response.end(JSON.stringify({ data: [{ id: 'step-5' }, { id: 'step-5-preview' }] }));
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    submitted.push({ path: request.url, body: JSON.parse(Buffer.concat(chunks).toString()),
      authorization: request.headers.authorization });
    response.end(JSON.stringify({ choices: [{ message: { content: 'isolated result' } }] }));
  });
  await new Promise<void>(resolve => backend.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { backend.close(() => resolve()); backend.closeAllConnections(); }));
  const address = backend.address();
  assert.ok(address && typeof address === 'object');
  const base = 'https://api.stepfun.com/step_plan/v1';
  const f = await hostService(t, { model: 'step-5', capabilities: ['model.text', 'model.image', 'model.video'],
    request: async (url, init) => {
      assert.ok([`${base}/models`, `${base}/chat/completions`].includes(String(url)));
      assert.equal(init?.redirect, 'error');
      return fetch(`http://127.0.0.1:${address.port}${new URL(String(url)).pathname}`, init);
    } });
  const { client, launch } = await clientFor(t, f);
  const context = await client.context();
  const media = { data: 'AQID', mimeType: 'image/webp' };
  const requests: Invocation[] = [input(context.revision),
    { ...input(context.revision), capability: 'model.image', input: { ...input(context.revision).input, image: media } },
    { ...input(context.revision), capability: 'model.video',
      input: { ...input(context.revision).input, video: { ...media, mimeType: 'video/mp4' } } }];
  const seen = await f.broker.status(launch);
  assert.ok(seen.capabilities?.every(item => item.authorization === 'required' && item.model === 'step-5'));
  assert.ok(context.capabilities.every(item => item.available && item.model === 'step-5'
    && item.channel === 'plan' && item.region === 'cn'));
  for (const [index, request] of requests.entries()) {
    const confirming = deferred<void>(), approve = deferred<boolean>();
    f.state.confirm = () => { confirming.resolve(); return approve.promise; };
    const pending = client.invoke(request);
    await Promise.race([confirming.promise, pending.then(() => assert.fail('Invoked before confirmation'))]);
    assert.equal(submitted.length, index);
    assert.match(f.state.confirmations[index], /模型 step-5。.*Step Plan 套餐.*cn/su);
    approve.resolve(true);
    assert.deepEqual(await pending, { type: 'text', text: 'isolated result' });
    assert.equal(submitted.length, index + 1);
    const messages = input(context.revision).input.messages;
    const content = request.capability === 'model.text' ? messages[0].content : [
      request.capability === 'model.image' ? { type: 'image_url', image_url: { url: 'data:image/webp;base64,AQID' } }
        : { type: 'video_url', video_url: { url: 'data:video/mp4;base64,AQID' } },
      { type: 'text', text: messages[0].content },
    ];
    assert.deepEqual(submitted[index], { path: '/step_plan/v1/chat/completions', authorization: 'Bearer fixture-main-private-key',
      body: { model: 'step-5', messages: [{ role: 'user', content }] } });
  }
  await assert.rejects(client.invoke({ ...input(context.revision), capability: 'model.video',
    input: { ...input(context.revision).input, video: { ...media, mimeType: 'video/webm' } } }), { code: 'INVALID_REQUEST' });
  assert.equal(submitted.length, 3);
});

test('Step 5 reports catalog refusal reasons without showing consent or making a completion request', async t => {
  for (const [response, reason, code] of [
    [() => Response.json({ data: [{ id: 'step-5-preview' }, { id: 'step/step-5' }] }), 'model-not-listed', 'CAPABILITY_UNAVAILABLE'],
    [() => new Response(null, { status: 401 }), 'account-catalog-denied', 'AUTHORIZATION_REQUIRED'],
    [() => new Response(null, { status: 404 }), 'account-catalog-missing', 'CAPABILITY_UNAVAILABLE'],
    [() => new Response(null, { status: 503 }), 'account-catalog-failed', 'PROVIDER_FAILED'],
    [() => Response.json({ models: [{ id: 'step-5' }] }), 'account-catalog-failed', 'PROVIDER_FAILED'],
    [() => { throw new Error('fixture network failure'); }, 'account-catalog-failed', 'PROVIDER_FAILED'],
  ] as const) {
    const f = await hostService(t, { model: 'step-5', request: async () => response() });
    const { client, launch } = await clientFor(t, f);
    const context = await client.context();
    assert.deepEqual(context.capabilities, [{ id: 'model.text', available: false, reason: code }]);
    assert.equal((await f.broker.status(launch)).capabilities?.[0].unavailable, reason);
    await assert.rejects(client.invoke(input(context.revision)), { code });
    assert.equal(f.state.confirmations.length, 0);
    assert.equal(f.calls.length, 3);
    assert.ok(f.calls.every(call => call.url === 'https://api.stepfun.com/step_plan/v1/models' && call.init?.method === 'GET'));
  }
});

test('saved Preview bindings cannot invoke or silently transfer consent to Step 5', async t => {
  const f = await hostService(t, { model: 'step-5-preview' });
  const { client } = await clientFor(t, f);
  const context = await client.context();
  assert.equal(context.capabilities[0].available, false);
  await assert.rejects(client.invoke(input(context.revision)), { code: 'CAPABILITY_UNAVAILABLE' });
  assert.equal(f.calls.length + f.state.confirmations.length, 0);
});

test('Step 5 cannot be enabled by a catalog for audio', async t => {
  for (const [profile, capability, reason] of [
    ['step_plan', 'model.asr', 'model-not-adapted'],
    ['step_plan', 'model.tts', 'model-not-adapted'],
  ] as const) {
    const f = await hostService(t, { configured: false, profile, capabilities: [capability] });
    await f.store.select(f.descriptor, { revision: 'unconfigured', mode: 'follow', account: f.account,
      models: { [capability]: 'step-5' } });
    const { client, launch } = await clientFor(t, f);
    const context = await client.context();
    assert.equal(context.capabilities[0].available, false);
    assert.equal((await f.broker.status(launch)).capabilities?.[0].unavailable, reason);
    const request = capability === 'model.asr'
      ? { ...input(context.revision), capability, input: { audio: { mimeType: 'audio/wav', data: 'AQID' } } } as const
      : capability === 'model.tts'
        ? { ...input(context.revision), capability, input: { text: 'fixture', format: 'wav', voice: 'fixture' } } as const
        : input(context.revision);
    await assert.rejects(client.invoke(request), { code: 'CAPABILITY_UNAVAILABLE' });
    assert.equal(f.calls.length + f.state.confirmations.length, 0);
  }
});

test('Step 5 rechecks eligibility after consent and never falls back when the completion is denied or fails', async t => {
  for (const [listedAtSubmission, status, code] of [
    [false, 200, 'CAPABILITY_UNAVAILABLE'], [true, 403, 'DENIED'], [true, 402, 'DENIED'],
    [true, 429, 'BUSY'], [true, 503, 'PROVIDER_FAILED'],
  ] as const) {
    let visible = true;
    const f = await hostService(t, { model: 'step-5', request: async (_url, init) =>
      init?.method === 'GET' ? Response.json({ data: [{ id: visible ? 'step-5' : 'step-3.7-flash' }] })
        : new Response(null, { status }) });
    f.state.confirm = async () => { visible = listedAtSubmission; return true; };
    const { client } = await clientFor(t, f);
    await assert.rejects(client.invoke(input((await client.context()).revision)), { code });
    const calls = f.calls.filter(call => call.init?.method === 'POST');
    assert.equal(calls.length, listedAtSubmission ? 1 : 0);
    if (calls.length) {
      assert.equal(calls[0].url, 'https://api.stepfun.com/step_plan/v1/chat/completions');
      assert.equal(JSON.parse(String(calls[0].init?.body)).model, 'step-5');
    }
    assert.equal(f.state.confirmations.length, 1);
  }
});
test('a failed native startup releases only its own lease', async t => {
  const fixture = await hostService(t);
  const first = await clientFor(t, fixture), second = await clientFor(t, fixture);
  fixture.broker.release(first.launch);
  await assert.rejects(first.client.context(), /STALE_CONTEXT/);
  assert.equal((await second.client.context()).capabilities[0].model, 'step-3.7-flash');
});

test('foreground advance authorization shares the launch grant without calling the model', async t => {
  const fixture = await hostService(t);
  const { launch, client } = await clientFor(t, fixture);
  const state = await fixture.broker.status(launch);
  const active = () => true;
  assert.ok(state.approvalRef);
  assert.equal((await post(launch, 'approve', { approvalRef: state.approvalRef })).status, 403);
  assert.equal((await post(launch, 'context')).value.approvalRef, undefined);
  await assert.rejects(fixture.broker.approveFromSettings(launch, state.approvalRef, 'model.tts', active), /CAPABILITY_UNAVAILABLE/);
  await assert.rejects(fixture.broker.approveFromSettings(launch, 'wrong-ref', 'model.text', active), /STALE_CONTEXT/);
  await assert.rejects(fixture.broker.approveFromSettings(launch, state.approvalRef, 'model.text', () => false), /STALE_CONTEXT/);
  assert.equal(fixture.state.confirmations.length, 0);
  assert.equal(await fixture.broker.approveFromSettings(launch, state.approvalRef, 'model.text', active), 'approved');
  assert.equal(fixture.calls.length, 0);
  assert.equal((await fixture.broker.status(launch)).capabilities?.[0].authorization, 'approved');
  await client.invoke(input((await client.context()).revision));
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.state.confirmations.length, 1);
  assert.match(fixture.state.confirmations[0], /does not start a model request|不发起模型请求/);
  fixture.broker.release(launch);
  await assert.rejects(fixture.broker.approveFromSettings(launch, state.approvalRef, 'model.text', active), /STALE_CONTEXT/);
});

test('a declined advance authorization blocks first use until the user explicitly retries', async t => {
  const fixture = await hostService(t);
  const { launch, client } = await clientFor(t, fixture);
  const state = await fixture.broker.status(launch);
  assert.ok(state.approvalRef);
  fixture.state.approved = false;
  assert.equal(await fixture.broker.approveFromSettings(launch, state.approvalRef, 'model.text', () => true), 'declined');
  await assert.rejects(client.invoke(input((await client.context()).revision)), /DENIED/);
  assert.equal(fixture.calls.length, 0);
  assert.equal(fixture.state.confirmations.length, 1);
  fixture.state.approved = true;
  assert.equal(await fixture.broker.approveFromSettings(launch, state.approvalRef, 'model.text', () => true), 'approved');
  assert.equal(fixture.state.confirmations.length, 2);
});

test('only an explicit retry can reopen an expired first-use confirmation', async t => {
  const fixture = await hostService(t, { budgets: { confirmation: 600 } });
  const { launch, client } = await clientFor(t, fixture);
  const { approvalRef } = await fixture.broker.status(launch);
  const { revision } = await client.context();
  assert.ok(approvalRef);
  fixture.state.confirm = () => new Promise(() => {});
  await assert.rejects(client.invoke(input(revision)), /TIMEOUT/);
  fixture.state.confirm = undefined;
  await assert.rejects(client.invoke(input(revision)), /TIMEOUT/);
  assert.equal(fixture.state.confirmations.length, 1);
  assert.equal(fixture.calls.length, 0);

  assert.equal(await fixture.broker.approveFromSettings(launch, approvalRef, 'model.text', () => true), 'approved');
  assert.equal(fixture.state.confirmations.length, 2);
  assert.equal(fixture.calls.length, 0);
  await client.invoke(input(revision));
  assert.equal(fixture.state.confirmations.length, 2);
  assert.equal(fixture.calls.length, 1);
});

test('an advance confirmation cannot approve after losing the current settings context', async t => {
  const fixture = await hostService(t);
  const { launch, client } = await clientFor(t, fixture);
  const state = await fixture.broker.status(launch);
  assert.ok(state.approvalRef);
  const entered = deferred<void>(), answer = deferred<boolean>();
  fixture.state.confirm = () => { entered.resolve(); return answer.promise; };
  let current = true;
  const approval = fixture.broker.approveFromSettings(launch, state.approvalRef, 'model.text', () => current);
  await entered.promise;
  current = false;
  answer.resolve(true);
  await assert.rejects(approval, /STALE_CONTEXT/);
  assert.equal((await fixture.broker.status(launch)).capabilities?.[0].authorization, 'required');
  fixture.state.confirm = undefined;
  await client.invoke(input((await client.context()).revision));
  assert.equal(fixture.state.confirmations.length, 2);
});

test('a temporary identity-check interruption does not revoke the lease or its grant', async t => {
  const fixture = await hostService(t);
  const { launch, client } = await clientFor(t, fixture);
  const context = await client.context();
  await client.invoke(input(context.revision));
  const read = fixture.provider.read.bind(fixture.provider);
  fixture.provider.read = async () => { throw new HostClientError('BUSY'); };
  assert.equal((await post(launch, 'context')).value.error.code, 'BUSY');
  await assert.rejects(client.invoke(input(context.revision)), /BUSY/);
  assert.equal(fixture.calls.length, 1);
  fixture.provider.read = read;
  assert.equal((await client.context()).revision, context.revision);
  await client.invoke(input(context.revision));
  assert.equal(fixture.calls.length, 2);
  assert.equal(fixture.state.confirmations.length, 1);
});

test('only main can issue a receipt-bound lease; missing choice and conflicting transports never gain access', async t => {
  const fixture = await hostService(t, { configured: false });
  await assert.rejects(fixture.broker.issue(fixture.descriptor, fixture.worker), /AUTHORIZATION_REQUIRED/);
  await fixture.store.select(fixture.descriptor, { revision: 'unconfigured', mode: 'follow', account: fixture.account, models: fixture.models });
  fixture.state.transportAllowed = false;
  await assert.rejects(fixture.broker.issue(fixture.descriptor, fixture.worker), /DENIED/);
  fixture.state.transportAllowed = true;
  await assert.rejects(fixture.broker.issue({ ...fixture.descriptor, instance: randomUUID() }, fixture.worker));
  const { launch, client } = await clientFor(t, fixture);
  assert.equal((await post(launch, 'issue', { pluginId: 'dfsc-host-example' })).status, 403);
  assert.equal((await client.context()).capabilities[0].model, 'step-3.7-flash');
  assert.equal(fixture.calls.length, 0);
  assert.equal(fixture.state.confirmations.length, 0);
  assert.doesNotMatch(JSON.stringify(await client.context()), /fixture-main-private-key|Bearer|endpoint/);
});
test('independent mode receives no broker and never reads or requires a host account', async t => {
  const fixture = await hostService(t, { configured: false, settings: true });
  const configurations = new PluginConfigurationStore(fixture.root);
  const saved = await configurations.save(fixture.descriptor, { ref: fixture.descriptor.ref,
    revision: 'unconfigured', values: {}, secrets: { key: { action: 'replace', value: 'fixture-independent-key' } } });
  await fixture.store.select(fixture.descriptor, { revision: 'unconfigured',
    mode: 'independent', configurationRevision: saved.revision });
  fixture.state.auth = {};
  fixture.provider.read = async () => { assert.fail('independent mode must not read host accounts'); };
  const launch = await fixture.broker.issue(fixture.descriptor, fixture.worker);
  assert.equal(launch.mode, 'independent');
  assert.equal(launch.broker, undefined);
  assert.equal(launch.configurationRevision, saved.revision);
  assert.doesNotMatch(JSON.stringify(launch), /fixture-independent-key|fixture-main-private-key/);
  assert.equal(fixture.state.confirmations.length, 0);
  assert.equal(fixture.calls.length, 0);
});
test('only explicitly assigned model rows enter the lease, and tools work without a lease or account', async t => {
  const f = await hostService(t, { settings: true, configured: false, independentTools: true,
    capabilities: ['model.text', 'model.asr'], independentCapabilities: ['model.text'] });
  const configured = await new PluginConfigurationStore(f.root).save(f.descriptor, { ref: f.descriptor.ref,
    revision: 'unconfigured', values: {}, secrets: { key: { action: 'replace', value: 'fixture-tools-key' } } });
  const draft = await f.store.select(f.descriptor, { revision: 'unconfigured', mode: 'follow', account: f.account });
  await assert.rejects(f.broker.issue(f.descriptor, f.worker), /AUTHORIZATION_REQUIRED/);
  const official = await f.store.select(f.descriptor, { revision: draft.revision, mode: 'routed', account: f.account,
    models: { 'model.text': 'step-3.7-flash' }, independentCapabilities: [], configurationRevision: configured.revision });
  const { launch, client } = await clientFor(t, f);
  assert.deepEqual(launch.capabilities, ['model.text']);
  assert.deepEqual(client.independentCapabilities, []);
  const context = await client.context();
  assert.deepEqual(context.capabilities.map(item => item.id), ['model.text']);
  const denied = await post(launch, 'invoke', { revision: context.revision, requestId: newRequestId(),
    capability: 'model.asr', input: { audio: { mimeType: 'audio/wav', data: 'YQ==' } } });
  assert.equal(denied.value.error.code, 'DENIED');
  const direct = await f.store.select(f.descriptor, { revision: official.revision, mode: 'routed',
    independentCapabilities: ['model.text'], configurationRevision: configured.revision });
  await assert.rejects(client.context(), /STALE_CONTEXT/);
  f.state.auth = {};
  f.provider.read = async () => assert.fail('No official routes; must not read the account');
  assert.deepEqual((await f.broker.issue(f.descriptor, f.worker)).capabilities, ['model.text']);
  await f.store.select(f.descriptor, { revision: direct.revision, mode: 'routed', account: f.account,
    independentCapabilities: [], configurationRevision: configured.revision });
  const tools = await f.broker.issue(f.descriptor, f.worker);
  assert.equal(tools.mode, 'independent');
  assert.equal(tools.broker, undefined);
  assert.deepEqual(tools.capabilities, []);
  assert.deepEqual(tools.independentCapabilities, []);
  assert.equal(tools.configurationRevision, configured.revision);
  assert.equal(f.calls.length, 0);
  assert.equal(f.state.confirmations.length, 0);
});
test('pausing rejects old Broker grants and reopening does not restore them', async t => {
  const fixture = await hostService(t);
  const { client, launch } = await clientFor(t, fixture);
  await client.invoke(input((await client.context()).revision));
  const paused = await fixture.store.select(fixture.descriptor, { revision: launch.revision, mode: 'paused' });
  assert.deepEqual(paused.models, fixture.models);
  await assert.rejects(client.context(), /STALE_CONTEXT/);
  await assert.rejects(fixture.broker.issue(fixture.descriptor, fixture.worker), /AUTHORIZATION_REQUIRED/);
  assert.equal(fixture.calls.length, 1);
  await fixture.store.select(fixture.descriptor, { revision: paused.revision, mode: 'follow',
    account: fixture.account, models: paused.models });
  const resumed = await clientFor(t, fixture);
  fixture.state.approved = false;
  await assert.rejects(resumed.client.invoke(input((await resumed.client.context()).revision)), /DENIED/);
  assert.equal(fixture.state.confirmations.length, 2);
  assert.equal(fixture.calls.length, 1);
});
test('RPC replacement during an awaited account read cannot issue or use a lease', async t => {
  const fixture = await hostService(t);
  const read = fixture.provider.read.bind(fixture.provider);
  fixture.provider.read = async (...args) => {
    const snapshot = await read(...args);
    fixture.worker.rpc = { ...fixture.worker.rpc };
    return snapshot;
  };
  await assert.rejects(fixture.broker.issue(fixture.descriptor, fixture.worker), /STALE_CONTEXT/);
  fixture.provider.read = read;
  const { client } = await clientFor(t, fixture);
  const context = await client.context();
  fixture.provider.read = async (...args) => {
    const snapshot = await read(...args);
    fixture.worker.rpc = { ...fixture.worker.rpc };
    return snapshot;
  };
  await assert.rejects(client.invoke(input(context.revision)), /STALE_CONTEXT/);
  assert.equal(fixture.calls.length, 0);
});
test('HTTP rejects origin even when empty, wrong host, authentication, query paths and extra context fields', async t => {
  const fixture = await hostService(t);
  const { launch } = await clientFor(t, fixture);
  const invalidHeaders: Array<Record<string, string>> = [{ origin: 'https://example.invalid' }, { origin: '' },
    { authorization: 'Bearer wrong' }];
  for (const headers of invalidHeaders) {
    assert.ok((await post(launch, 'context', {}, headers)).status >= 400, JSON.stringify(headers));
  }
  const wrongHost = await new Promise<number>((resolve, reject) => {
    const request = httpRequest(`${launch.broker.origin}/v1/context`, { method: 'POST',
      headers: { host: 'localhost', authorization: `Bearer ${launch.broker.token}`, 'content-type': 'application/json' } },
    response => { response.resume(); response.on('end', () => resolve(response.statusCode!)); });
    request.on('error', reject); request.end('{}');
  });
  assert.equal(wrongHost, 403);
  assert.equal((await post(launch, 'context?other=true')).status, 403);
  assert.equal((await post(launch, 'context', { authorized: true })).status, 400);
  assert.equal(fixture.calls.length, 0);
});
test('the selected model and four official routes stay paired with no independent-Key or billing fallback', async t => {
  for (const [profile, endpoint, channel, region] of [
    ['step_plan', 'https://api.stepfun.com/step_plan/v1', 'plan', 'cn'],
    ['step_plan_oversea', 'https://api.stepfun.ai/step_plan/v1', 'plan', 'oversea'],
    ['platform_cn', 'https://api.stepfun.com/v1', 'api', 'cn'],
    ['platform_oversea', 'https://api.stepfun.ai/v1', 'api', 'oversea'],
  ]) {
    const fixture = await hostService(t, { profile });
    const { client } = await clientFor(t, fixture);
    const context = await client.context();
    assert.equal(context.capabilities[0].channel, channel);
    assert.equal(context.capabilities[0].region, region);
    assert.equal((await client.invoke(input(context.revision))).text, 'host result');
    assert.equal(fixture.calls[0].url, `${endpoint}/chat/completions`);
    assert.equal(fixture.calls[0].init?.redirect, 'error');
    assert.equal(new Headers(fixture.calls[0].init?.headers).get('authorization'), 'Bearer fixture-main-private-key');
    assert.equal(JSON.parse(String(fixture.calls[0].init?.body)).model, 'step-3.7-flash');
    assert.equal(fixture.state.confirmations.length, 1);
    assert.match(fixture.state.confirmations[0], /dfsc-host-example.*model.text/su);
    assert.match(fixture.state.confirmations[0], channel === 'plan' ? /可能消耗套餐额度/u : /可能产生按量费用/u);
    assert.doesNotMatch(fixture.state.confirmations[0], /fixture-main-private-key|Bearer/);
  }
});
test('declined and background approvals do not call a provider; approval is scoped per launch and capability', async t => {
  const fixture = await hostService(t, { capabilities: ['model.text', 'model.video'] });
  const { client } = await clientFor(t, fixture);
  const context = await client.context();
  fixture.pool.activeId = undefined;
  await assert.rejects(client.invoke(input(context.revision)), /AUTHORIZATION_REQUIRED/);
  assert.equal(fixture.state.confirmations.length, 0);
  fixture.pool.activeId = fixture.worker.id;
  fixture.state.approved = false;
  await assert.rejects(client.invoke(input(context.revision)), /DENIED/);
  fixture.state.approved = true;
  await assert.rejects(client.invoke(input(context.revision)), /DENIED/);
  const { client: fresh } = await clientFor(t, fixture);
  const selected = await fresh.context();
  await fresh.invoke(input(selected.revision));
  await fresh.invoke(input(selected.revision));
  assert.equal(fixture.state.confirmations.length, 2);
  await fresh.invoke({ ...input(selected.revision), capability: 'model.video',
    input: { messages: [{ role: 'user', content: 'inspect' }], video: { mimeType: 'video/mp4', data: 'YWJjZA==' } } });
  assert.equal(fixture.state.confirmations.length, 3);
  assert.equal(fixture.calls.length, 3);
});
test('resetting the agent grant while a cron runs requires fresh consent when returning', async t => {
  let background = false;
  const f = await hostService(t, { policies: true, background: () => background });
  const { client } = await clientFor(t, f);
  const { revision } = await client.context();
  await client.invoke(input(revision));
  background = true;
  const target = { pluginId: f.descriptor.id, instance: f.descriptor.instance, fingerprint: f.descriptor.fingerprint,
    workspace: f.root, entry: 'mcp:example', capability: 'model.text', model: f.models['model.text']!,
    accountId: f.account.id, channel: f.account.channel, region: f.account.region, caller: 'agent' as const };
  await f.policies.change(target, 'allow');
  await f.policies.change(target, undefined);
  background = false;
  await client.invoke(input(revision));
  assert.equal(f.state.confirmations.length, 2);
});
test('an agent lease cannot authorize background requests or bypass a shared installation budget', async t => {
  let background = false;
  const f = await hostService(t, { policies: true, background: () => background });
  const { client } = await clientFor(t, f);
  const { revision } = await client.context();
  const target = { pluginId: f.descriptor.id, instance: f.descriptor.instance, fingerprint: f.descriptor.fingerprint,
    workspace: f.root, entry: 'mcp:example', capability: 'model.text', model: f.models['model.text']!,
    accountId: f.account.id, channel: f.account.channel, region: f.account.region, caller: 'background' as const };
  await f.policies.setLimits(target, { requests: 2 });
  await client.invoke(input(revision));
  background = true;
  await assert.rejects(client.invoke(input(revision)), /AUTHORIZATION_REQUIRED/);
  await f.policies.change(target, 'allow');
  await client.invoke(input(revision));
  background = false;
  await assert.rejects(client.invoke(input(revision)), /DENIED/);
  assert.equal(f.state.confirmations.length, 1);
  assert.equal(f.calls.length, 2);
});
test('unknown plugin models are explicitly unavailable without provider calls', async t => {
  const fixture = await hostService(t, { capabilities: ['model.video', 'model.asr', 'model.tts'] });
  fixture.worker.state!.model!.id = 'image-only-unknown';
  const current = await fixture.store.current(fixture.descriptor);
  await fixture.store.select(fixture.descriptor, { revision: current.revision, mode: 'follow',
    account: fixture.account, models: { 'model.asr': 'not-verified', 'model.tts': 'not-verified', 'model.video': 'not-verified' } });
  const { client } = await clientFor(t, fixture);
  const context = await client.context();
  assert.ok(context.capabilities.every(item => !item.available && item.reason === 'CAPABILITY_UNAVAILABLE'));
  await assert.rejects(client.invoke({ revision: context.revision, requestId: newRequestId(), capability: 'model.tts',
    input: { text: 'fixture', voice: 'fixture', format: 'wav' } }), /CAPABILITY_UNAVAILABLE/);
  assert.equal(fixture.state.confirmations.length, 0);
  assert.equal(fixture.calls.length, 0);
});
test('an independent host client can only poll its own approved music job', async t => {
  const fixture = await hostService(t, { capabilities: ['model.music'], model: 'stepaudio-3-music', request: async url =>
    String(url).endsWith('/submit') ? Response.json({ task_id: 'private-provider-id' })
      : Response.json({ status: 'SUCCESS', audio: 'SUQzAA==' }) });
  const { client } = await clientFor(t, fixture);
  const { revision } = await client.context();
  const response = await client.invoke({ requestId: newRequestId(), revision, capability: 'model.music',
    input: { caption: 'offline fixture', instrumental: true } });
  assert.equal(response.type, 'pending');
  assert.notEqual(response.job, 'private-provider-id');
  const other = (await clientFor(t, fixture)).client;
  await assert.rejects(other.invoke({ requestId: newRequestId(), revision: (await other.context()).revision,
    capability: 'model.music', input: { job: response.job } }), /STALE_CONTEXT/);
  const result = await client.invoke({ requestId: newRequestId(), revision, capability: 'model.music', input: { job: response.job } });
  assert.equal(result.type, 'audio');
  assert.deepEqual(fixture.calls.map(call => call.url), ['submit', 'query'].map(action =>
    `https://api.stepfun.com/step_plan/v1/audio/music/${action}`));
  assert.equal(JSON.parse(String(fixture.calls[0].init?.body)).model_id, 'stepaudio-3-music');
  assert.deepEqual(JSON.parse(String(fixture.calls[1].init?.body)), { task_id: 'private-provider-id' });
});
test('Catalyst transcribes through the approved China Plan SSE route with standard ASR 3', async t => {
  const fixture = await hostService(t, { pluginId: 'catalyst', capabilities: ['model.asr'], asrModel: 'stepaudio-3-asr',
    request: async () => new Response('data: {"type":"transcript.text.done","text":"captions"}\n\n') });
  const { client } = await clientFor(t, fixture);
  const { revision } = await client.context();
  const result = await client.invoke({ requestId: newRequestId(), revision, capability: 'model.asr',
    input: { audio: { mimeType: 'audio/wav', data: 'YWJjZA==' } } });
  assert.equal(result.text, 'captions');
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.calls[0].url, 'https://api.stepfun.com/step_plan/v1/audio/asr/sse');
  assert.equal(JSON.parse(String(fixture.calls[0].init?.body)).audio.input.transcription.model, 'stepaudio-3-asr');
  assert.match(fixture.state.confirmations[0], /catalyst.*stepaudio-3-asr\b/u);
});
test('ASR keeps the dedicated model on each selected account channel, not the chat model', async t => {
  for (const profile of ['step_plan', 'step_plan_oversea', 'platform_cn', 'platform_oversea']) {
    const fixture = await hostService(t, { profile, capabilities: ['model.asr'], request: async () =>
      new Response('data: {"type":"transcript.text.done","text":"fixture transcript"}\n\n') });
    const { client } = await clientFor(t, fixture);
    const context = await client.context();
    const result = await client.invoke({ requestId: newRequestId(), revision: context.revision, capability: 'model.asr',
      input: { audio: { mimeType: 'audio/wav', data: 'YWJjZA==' } } });
    assert.equal(result.text, 'fixture transcript');
    assert.match(fixture.calls[0].url, /\/audio\/asr\/sse$/u);
    assert.equal(fixture.calls[0].url.includes('/step_plan/'), profile.startsWith('step_plan'));
    assert.equal(JSON.parse(String(fixture.calls[0].init?.body)).audio.input.transcription.model, 'stepaudio-2.5-asr');
  }
});
test('TTS crosses the real broker and client on all four account routes with a dedicated model and inline audio', async t => {
  const bytes = Buffer.from('RIFF fixture WAVE audio');
  for (const profile of ['step_plan', 'step_plan_oversea', 'platform_cn', 'platform_oversea']) {
    const fixture = await hostService(t, { profile, capabilities: ['model.tts'], request: async () =>
      new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } }) });
    const { client } = await clientFor(t, fixture);
    const context = await client.context();
    assert.equal(context.capabilities[0].model, 'stepaudio-2.5-tts');
    assert.equal(context.capabilities[0].available, true);
    assert.equal(fixture.calls.length, 0, 'Context lookup cannot spend quota');
    for (const format of ['mp3', 'wav', 'pcm'] as const) {
      const result = await client.invoke({ requestId: newRequestId(), revision: context.revision, capability: 'model.tts',
        input: { text: 'fixture speech', voice: 'cixingnansheng', format } });
      assert.deepEqual(result, { type: 'audio',
        mimeType: { mp3: 'audio/mpeg', wav: 'audio/wav', pcm: 'audio/pcm' }[format], data: bytes.toString('base64') });
    }
    assert.equal(fixture.calls.length, 3);
    assert.equal(fixture.state.confirmations.length, 1, 'One approval per capability and launch, not per audio format');
    assert.match(fixture.state.confirmations[0], /model.tts.*stepaudio-2.5-tts/su);
    for (const call of fixture.calls) {
      const url = new URL(call.url);
      assert.equal(url.hostname, profile.endsWith('oversea') ? 'api.stepfun.ai' : 'api.stepfun.com');
      assert.equal(url.pathname, `${profile.startsWith('step_plan') ? '/step_plan' : ''}/v1/audio/speech`);
      assert.equal(JSON.parse(String(call.init?.body)).model, 'stepaudio-2.5-tts');
      assert.equal(call.init?.redirect, 'error');
    }
    assert.doesNotMatch(JSON.stringify([context, await fixture.broker.status((await fixture.broker.issue(
      fixture.descriptor, fixture.worker)) as FollowLaunch)]), /fixture-main-private-key|Bearer/);
  }
});
test('TTS model selection is channel- and region-bound and revokes earlier grants', async t => {
  for (const [profile, model, available] of [
    ['step_plan', 'stepaudio-3-tts', true], ['platform_oversea', 'stepaudio-3-tts', true],
    ['step_plan_oversea', 'stepaudio-3-tts', false],
    ['platform_cn', 'step-tts-2', true], ['step_plan', 'step-tts-mini', false],
    ['step_plan_oversea', 'step-tts-2', false], ['platform_oversea', 'step-tts-mini', false],
    ['platform_cn', 'step-3.7-flash', false],
  ] as const) {
    const fixture = await hostService(t, { profile, capabilities: ['model.tts'], request: async () =>
      new Response('fixture bytes', { headers: { 'content-type': 'audio/wav' } }) });
    const { client: old } = await clientFor(t, fixture);
    const previous = await old.context(), binding = await fixture.store.current(fixture.descriptor);
    await fixture.store.select(fixture.descriptor, { revision: binding.revision, mode: 'follow', account: fixture.account, models: { 'model.tts': model } });
    await assert.rejects(old.invoke({ requestId: newRequestId(), revision: previous.revision, capability: 'model.tts',
      input: { text: 'not sent', voice: 'fixture', format: 'wav' } }), /STALE_CONTEXT/);
    const { client } = await clientFor(t, fixture);
    const context = await client.context();
    assert.equal(context.capabilities[0].available, available);
    const pending = client.invoke({ requestId: newRequestId(), revision: context.revision, capability: 'model.tts',
      input: { text: 'fixture', voice: 'fixture', format: 'wav' } });
    if (available) {
      await pending;
      assert.equal(JSON.parse(String(fixture.calls[0].init?.body)).model, model);
    } else await assert.rejects(pending, /CAPABILITY_UNAVAILABLE/);
    assert.equal(fixture.calls.length, available ? 1 : 0);
    assert.equal(fixture.state.confirmations.length, available ? 1 : 0);
  }
});
test('image understanding uses the selected account route and gets separate consent from video', async t => {
  for (const [model, profile, endpoint] of [
    ['step-3.7-flash', 'step_plan', 'https://api.stepfun.com/step_plan/v1'],
    ['step-3.7-flash', 'step_plan_oversea', 'https://api.stepfun.ai/step_plan/v1'],
  ]) {
    const fixture = await hostService(t, { model, profile, capabilities: ['model.video', 'model.image'] });
    const { client, launch } = await clientFor(t, fixture);
    const context = await client.context();
    const messages = [{ role: 'user' as const, content: 'inspect' }];
    const data = 'aW1hZ2U=';
    await client.invoke({ requestId: newRequestId(), revision: context.revision, capability: 'model.video',
      input: { messages, video: { mimeType: 'video/mp4', data } } });
    assert.equal((await fixture.broker.status(launch)).capabilities?.find(item => item.id === 'model.image')?.authorization, 'required');
    const result = await client.invoke({ requestId: newRequestId(), revision: context.revision, capability: 'model.image',
      input: { messages, image: { mimeType: 'image/png', data } } });
    assert.equal(result.text, 'host result');
    assert.equal(fixture.calls[1].url, `${endpoint}/chat/completions`);
    assert.deepEqual(JSON.parse(String(fixture.calls[1].init?.body)), { model, messages: [{
      role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${data}` } }, { type: 'text', text: 'inspect' }],
    }] });
    assert.match(fixture.state.confirmations[1], /model\.image/);
    assert.equal(fixture.state.confirmations.length, 2);
  }
});
test('image handling rejects unlisted plugin models without authorizing, calling or choosing another model', async t => {
  const fixture = await hostService(t, { model: 'step-3.5-flash', capabilities: ['model.image'] });
  const { client, launch } = await clientFor(t, fixture);
  const context = await client.context();
  assert.equal(context.capabilities[0].available, false);
  assert.equal((await fixture.broker.status(launch)).capabilities?.[0].unavailable, 'model-not-adapted');
  await assert.rejects(client.invoke({ requestId: newRequestId(), revision: context.revision, capability: 'model.image',
    input: { messages: [{ role: 'user', content: 'inspect' }], image: { mimeType: 'image/png', data: 'aW1hZ2U=' } } }), /CAPABILITY_UNAVAILABLE/);
  assert.equal(fixture.calls.length + fixture.state.confirmations.length, 0);
});
test('image provider failures keep the public error and record only bounded diagnostic metadata', async t => {
  const upstreamRequestId = '4bd4da31-9ecf-42a3-879a-5196f4de8df4';
  const cases = [
    { stage: 'network', request: async () => { throw new Error('private network diagnostic'); } },
    { stage: 'http', status: 400, upstreamRequestId, request: async () =>
      new Response('private upstream response', { status: 400, headers: { 'x-request-id': upstreamRequestId } }) },
    { stage: 'response-body', status: 200, request: async () =>
      new Response(new ReadableStream({ start(controller) { controller.error(new Error('private body diagnostic')); } })) },
    { stage: 'response-json', status: 200, request: async () =>
      new Response('private non-JSON response', { headers: { 'x-request-id': 'Bearer private-request-header' } }) },
    { stage: 'response-content', status: 200, request: async () =>
      Response.json({ choices: [{ message: { content: '', reasoning_content: 'private reasoning' } }] }) },
  ];
  for (const scenario of cases) await t.test(scenario.stage, async subtest => {
    const diagnostics: unknown[] = [];
    const fixture = await hostService(subtest, { capabilities: ['model.image'], request: scenario.request,
      recordImageFailure: async details => {
        diagnostics.push(details);
        throw new Error('diagnostic writer unavailable');
      } });
    const { client } = await clientFor(subtest, fixture);
    const context = await client.context();
    const requestId = newRequestId();
    await assert.rejects(client.invoke({ requestId, revision: context.revision, capability: 'model.image',
      input: { messages: [{ role: 'user', content: 'private prompt' }],
        image: { mimeType: 'image/png', data: 'aW1hZ2U=' } } }),
    { message: 'dfsc-host:PROVIDER_FAILED' });
    assert.deepEqual(diagnostics, [{ capability: 'model.image', model: 'step-3.7-flash', requestId,
      channel: 'plan', region: 'cn', stage: scenario.stage,
      ...(scenario.status === undefined ? {} : { httpStatus: scenario.status }),
      ...(scenario.upstreamRequestId ? { upstreamRequestId: scenario.upstreamRequestId } : {}) }]);
    assert.equal(fixture.calls.length, 1);
  });
});
test('TTS needs its own foreground consent and never falls back after a provider failure', async t => {
  const fixture = await hostService(t, { capabilities: ['model.text', 'model.tts'], request: async url =>
    String(url).endsWith('/audio/speech') ? new Response('private billing diagnostic', { status: 403 })
      : Response.json({ choices: [{ message: { content: 'fixture' } }] }) });
  const { client } = await clientFor(t, fixture);
  const context = await client.context();
  const speech = () => ({ requestId: newRequestId(), revision: context.revision, capability: 'model.tts' as const,
    input: { text: 'fixture', voice: 'fixture', format: 'wav' as const } });
  await client.invoke(input(context.revision));
  fixture.pool.activeId = undefined;
  await assert.rejects(client.invoke(speech()), /AUTHORIZATION_REQUIRED/);
  assert.equal(fixture.calls.length, 1, 'A text grant cannot authorize TTS in the background');
  fixture.pool.activeId = fixture.worker.id;
  fixture.state.approved = false;
  await assert.rejects(client.invoke(speech()), /DENIED/);
  assert.equal(fixture.calls.length, 1);
  const { client: fresh } = await clientFor(t, fixture);
  fixture.state.approved = true;
  const current = await fresh.context();
  await assert.rejects(fresh.invoke({ ...speech(), revision: current.revision }), error =>
    error instanceof Error && error.message === 'dfsc-host:PROVIDER_FAILED');
  assert.equal(fixture.calls.length, 2, 'No retry, model switch, Key or Plan-to-API fallback');
  assert.equal(fixture.calls[1].url, 'https://api.stepfun.com/step_plan/v1/audio/speech');
  assert.equal(fixture.state.confirmations.length, 3);
});
test('TTS cancellation, revocation and provider deadlines abort synthesis without returning late audio', async t => {
  for (const stop of ['cancel', 'revoke', 'timeout'] as const) {
    const entered = deferred<void>(), stopped = deferred<void>();
    const fixture = await hostService(t, { capabilities: ['model.tts'],
      budgets: stop === 'timeout' ? { provider: 150 } : undefined,
      request: async (_url, init) => {
        entered.resolve();
        return new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener('abort', () => {
          stopped.resolve(); reject(new Error('private-TTS-diagnostic'));
        }, { once: true }));
      } });
    const { client } = await clientFor(t, fixture);
    const context = await client.context(), requestId = newRequestId();
    const pending = client.invoke({ requestId, revision: context.revision, capability: 'model.tts',
      input: { text: 'fixture', voice: 'fixture', format: 'wav' } });
    const rejected = assert.rejects(pending, stop === 'cancel' ? /CANCELLED/ : stop === 'revoke' ? /STALE_CONTEXT/ : /TIMEOUT/);
    await entered.promise;
    if (stop === 'cancel') assert.equal(await client.cancel(requestId), true);
    if (stop === 'revoke') fixture.broker.invalidate();
    await Promise.all([rejected, stopped.promise]);
    assert.equal(fixture.calls.length, 1);
  }
});
test('multi-megabyte media reaches the provider unchanged through client and broker validation', async t => {
  const fixture = await hostService(t, { capabilities: ['model.asr', 'model.video'], request: async url =>
    String(url).endsWith('/audio/asr/sse')
      ? new Response('data: {"type":"transcript.text.done","text":"large audio transcript"}\n\n')
      : Response.json({ choices: [{ message: { content: 'large video result' } }] }) });
  const { client } = await clientFor(t, fixture);
  const context = await client.context(), data = Buffer.alloc(4 * 1024 * 1024, 0xa5).toString('base64');
  const audio = await client.invoke({ requestId: newRequestId(), revision: context.revision, capability: 'model.asr',
    input: { audio: { mimeType: 'audio/wav', data } } });
  assert.equal(audio.text, 'large audio transcript');
  assert.equal(JSON.parse(String(fixture.calls[0].init?.body)).audio.data, data);
  const video = await client.invoke({ requestId: newRequestId(), revision: context.revision, capability: 'model.video',
    input: { messages: [{ role: 'user', content: 'inspect' }], video: { mimeType: 'video/mp4', data } } });
  assert.equal(video.text, 'large video result');
  assert.equal(JSON.parse(String(fixture.calls[1].init?.body)).messages[0].content[0].video_url.url,
    `data:video/mp4;base64,${data}`);
  assert.equal(fixture.state.confirmations.length, 2);
  assert.equal(fixture.calls.length, 2);
});
test('account, mode, package, session, runtime and transport changes revoke old leases', async t => {
  const changes: Array<(fixture: Awaited<ReturnType<typeof hostService>>) => unknown> = [
    fixture => { fixture.state.auth.step.access = 'changed-private-key'; },
    async fixture => {
      const current = await fixture.store.current(fixture.descriptor);
      await fixture.store.select(fixture.descriptor, { revision: current.revision, mode: 'follow', account: fixture.account, models: fixture.models });
    },
    fixture => writeFile(join(fixture.directory, 'changed.txt'), 'changed'),
    fixture => { fixture.worker.state!.sessionId = randomUUID(); },
    fixture => { fixture.pool.workers.delete(fixture.worker.id); },
    fixture => { fixture.state.transportAllowed = false; },
  ];
  for (const change of changes) {
    const fixture = await hostService(t);
    const { client } = await clientFor(t, fixture);
    const context = await client.context();
    await change(fixture);
    await assert.rejects(client.invoke(input(context.revision)), /STALE_CONTEXT/);
    assert.equal(fixture.calls.length, 0);
  }
});
test('late confirmation after a changed account cannot grant access', async t => {
  const fixture = await hostService(t);
  const gate = deferred<boolean>(), entered = deferred<void>();
  fixture.state.confirm = async () => { entered.resolve(); return gate.promise; };
  const { client } = await clientFor(t, fixture);
  const context = await client.context();
  const request = client.invoke(input(context.revision));
  await entered.promise;
  fixture.state.auth = withPluginHostAccount({ step: { ...fixture.state.auth.step, access: 'different-account-same-route' } });
  gate.resolve(true);
  await assert.rejects(request, /STALE_CONTEXT/);
  await assert.rejects(fixture.broker.issue(fixture.descriptor, fixture.worker), /CAPABILITY_UNAVAILABLE/);
  assert.equal(fixture.calls.length, 0);
});
test('chat provider and model changes preserve the selected Plan route and live grant, even across first-use confirmation', async t => {
  const confirmed = deferred<boolean>(), asked = deferred<void>();
  const f = await hostService(t);
  f.worker.state!.model = { ...f.worker.state!.model!, provider: 'desktop-custom-alpha', id: 'custom-alpha' };
  f.worker.rpc.request = async () => assert.fail('Broker must not read model state from the chat transport');
  f.state.confirm = async () => { asked.resolve(); return confirmed.promise; };
  const { client } = await clientFor(t, f);
  const context = await client.context();
  const request = client.invoke(input(context.revision));
  await asked.promise;
  f.worker.mutating = true;
  f.worker.state!.model = { ...f.worker.state!.model!, provider: 'other-provider', id: 'other-model' };
  confirmed.resolve(true);
  await request;
  f.worker.mutating = false;
  await client.invoke(input(context.revision));
  assert.equal(f.state.confirmations.length, 1);
  assert.equal(f.calls.length, 2);
  for (const call of f.calls) {
    assert.equal(call.url, 'https://api.stepfun.com/step_plan/v1/chat/completions');
    assert.equal(JSON.parse(String(call.init?.body)).model, 'step-3.7-flash');
  }
});
test('per-plugin/session slots span multiple leases and cancelled queued requests never invoke a provider', async t => {
  const gate = deferred<void>(), two = deferred<void>();
  let active = 0;
  const fixture = await hostService(t, { request: async () => {
    if (++active === 2) two.resolve();
    await gate.promise;
    return Response.json({ choices: [{ message: { content: 'done' } }] });
  } });
  const { client: a } = await clientFor(t, fixture), { client: b } = await clientFor(t, fixture);
  const ca = await a.context(), cb = await b.context();
  const first = a.invoke(input(ca.revision)), second = b.invoke(input(cb.revision));
  await two.promise;
  const controller = new AbortController(), queued = a.invoke(input(ca.revision), { signal: controller.signal });
  controller.abort();
  await assert.rejects(queued, /CANCELLED/);
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal(active, 2);
});
test('cancellation belongs to its lease, aborts active provider work and does not stop another lease', async t => {
  const entered = deferred<void>();
  let stopped = false;
  const fixture = await hostService(t, { request: async (_url, init) => {
    entered.resolve();
    return new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => {
      stopped = true; reject(new Error('private-provider-error'));
    }, { once: true }));
  } });
  const { client: a, launch } = await clientFor(t, fixture), { client: b } = await clientFor(t, fixture);
  const context = await a.context(), value = input(context.revision);
  const request = a.invoke(value);
  await entered.promise;
  assert.equal(await b.cancel(value.requestId), false);
  assert.equal(await a.cancel(value.requestId), true);
  await assert.rejects(request, /CANCELLED/);
  assert.equal(stopped, true);
  assert.ok(await b.context());
  await assert.rejects(a.invoke(value), /INVALID_REQUEST/);
  assert.equal((await post(launch, 'cancel', { requestId: newRequestId() })).value.cancelled, false);
});
test('the global eight-slot budget spans sessions and another session can cancel its queued ninth request', async t => {
  let blocked = false, active = 0, peak = 0;
  const gate = deferred<void>(), eight = deferred<void>();
  const fixture = await hostService(t, { request: async () => {
    if (blocked) {
      peak = Math.max(peak, ++active);
      if (active === 8) eight.resolve();
      await gate.promise;
      active--;
    }
    return Response.json({ choices: [{ message: { content: 'fixture' } }] });
  } });
  const clients = [];
  for (let index = 0; index < 5; index++) {
    const source = { ...fixture.worker, id: randomUUID(),
      state: { ...fixture.worker.state!, sessionId: randomUUID() }, rpc: { ...fixture.worker.rpc } };
    source.rpc.request = async () => source.state;
    fixture.pool.workers.set(source.id, source);
    fixture.pool.activeId = source.id;
    const launch = await fixture.broker.issue(fixture.descriptor, source);
    const client = createHostClient({ pluginId: 'dfsc-host-example', consumer: 'example',
      environment: { [HOST_ENV]: JSON.stringify(launch) } });
    t.after(() => client.close());
    const context = await client.context();
    await client.invoke(input(context.revision));
    clients.push({ client, context });
  }
  blocked = true;
  const running = clients.slice(0, 4).flatMap(({ client, context }) =>
    [client.invoke(input(context.revision)), client.invoke(input(context.revision))]);
  await eight.promise;
  const ninthInput = input(clients[4].context.revision);
  const ninth = clients[4].client.invoke(ninthInput);
  let cancelled = false;
  for (let attempt = 0; attempt < 100 && !cancelled; attempt++) {
    cancelled = await clients[4].client.cancel(ninthInput.requestId);
    if (!cancelled) await delay(10);
  }
  assert.equal(cancelled, true);
  await assert.rejects(ninth, /CANCELLED/);
  assert.equal(active, 8);
  gate.resolve();
  await Promise.all(running);
  assert.equal(peak, 8);
  assert.ok(await clients[4].client.context());
});
test('revocation aborts pending requests and removes usable leases', async t => {
  const gate = deferred<Response>(), entered = deferred<void>();
  const fixture = await hostService(t, { request: async () => { entered.resolve(); return gate.promise; } });
  const { client } = await clientFor(t, fixture);
  const context = await client.context(), request = client.invoke(input(context.revision));
  await entered.promise;
  fixture.broker.invalidate(fixture.worker);
  await assert.rejects(request, /STALE_CONTEXT/);
  gate.resolve(Response.json({ choices: [{ message: { content: 'must not escape' } }] }));
  await assert.rejects(client.context(), /STALE_CONTEXT/);
});
test('lease expiry aborts work even when the provider ignores cancellation', async t => {
  const entered = deferred<void>();
  const fixture = await hostService(t, { budgets: { lease: 1000 },
    request: async () => { entered.resolve(); return new Promise(() => {}); } });
  const { client } = await clientFor(t, fixture);
  const context = await client.context(), request = client.invoke(input(context.revision));
  await entered.promise;
  await assert.rejects(request, /STALE_CONTEXT/);
});
test('confirmation, queue and provider deadlines are enforced even if an adapter ignores cancellation', async t => {
  for (const phase of ['confirmation', 'provider', 'queue'] as const) {
    const entered = deferred<void>();
    const fixture = await hostService(t, { budgets: { [phase]: 150 },
      request: async () => { entered.resolve(); return new Promise(() => {}); } });
    if (phase === 'confirmation') fixture.state.confirm = async () => new Promise(() => {});
    const { client } = await clientFor(t, fixture);
    const context = await client.context();
    if (phase === 'queue') {
      const first = client.invoke(input(context.revision)), second = client.invoke(input(context.revision));
      await entered.promise;
      const queued = client.invoke(input(context.revision));
      await assert.rejects(queued, /TIMEOUT/);
      fixture.broker.invalidate();
      await Promise.all([assert.rejects(first, /STALE_CONTEXT/), assert.rejects(second, /STALE_CONTEXT/)]);
    } else await assert.rejects(client.invoke(input(context.revision)), /TIMEOUT/);
  }
});
test('provider failures are normalized without raw bodies, repeated calls or Plan-to-API fallback', async t => {
  const fixture = await hostService(t, { request: async () => new Response('fixture-main-private-key raw diagnostic', { status: 401 }) });
  const { client } = await clientFor(t, fixture);
  const context = await client.context();
  await assert.rejects(client.invoke(input(context.revision)), error =>
    error instanceof Error && error.message === 'dfsc-host:PROVIDER_FAILED');
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.calls[0].url, 'https://api.stepfun.com/step_plan/v1/chat/completions');
  await assert.rejects(client.invoke({ ...input(context.revision), input: {
    messages: [{ role: 'user', content: 'fixture' }], url: 'https://example.invalid',
  } } as never), /INVALID_REQUEST/);
  assert.equal(fixture.calls.length, 1);
});
test('HTTP request sizes and streamed provider output are bounded before results reach a plugin', async t => {
  const fixture = await hostService(t, { request: async () => new Response('x'.repeat(LIMITS.text + 1)) });
  const { client, launch } = await clientFor(t, fixture);
  const oversized = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = httpRequest(`${launch.broker.origin}/v1/invoke`, { method: 'POST',
      headers: { authorization: `Bearer ${launch.broker.token}`, 'content-type': 'application/json',
        'content-length': LIMITS.request + 1 } }, response => {
      let body = '';
      response.on('data', bytes => { body += bytes.toString(); });
      response.on('end', () => resolve({ status: response.statusCode!, body }));
    });
    request.on('error', reject); request.end('{}');
  });
  assert.equal(oversized.status, 413);
  assert.equal(JSON.parse(oversized.body).error.code, 'TOO_LARGE');
  assert.equal(fixture.calls.length, 0);
  const context = await client.context();
  await assert.rejects(client.invoke(input(context.revision)), /TOO_LARGE/);
  assert.equal(fixture.calls.length, 1);
});
test('service shutdown aborts owned work and unsafe resource budget overrides are rejected', async t => {
  const entered = deferred<void>(), stopped = deferred<void>();
  const fixture = await hostService(t, { request: async (_url, init) => {
    entered.resolve();
    return new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => {
      stopped.resolve(); reject(new Error('private shutdown diagnostic'));
    }, { once: true }));
  } });
  const { client } = await clientFor(t, fixture);
  const context = await client.context();
  const request = client.invoke(input(context.revision));
  const rejected = assert.rejects(request, /STALE_CONTEXT|HOST_UNAVAILABLE/);
  await entered.promise;
  await fixture.broker.close();
  await Promise.all([stopped.promise, rejected]);
  await assert.rejects(client.context(), /HOST_UNAVAILABLE/);
  await assert.rejects(fixture.broker.issue(fixture.descriptor, fixture.worker), /HOST_UNAVAILABLE/);
  await assert.rejects(hostService(t, { budgets: { provider: LIMITS.provider + 1 } }), /INVALID_REQUEST/);
});
