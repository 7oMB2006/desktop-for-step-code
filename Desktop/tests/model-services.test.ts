import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { memoryCredentialMatches, memoryLearningRoute, memoryModels, modelServicesSettings, predictionScope, purposeRoute, resolveTextResource, saveModelServices, sharedStepAccount, suggestAfterReply } from '../electron/model-services';
import { deleteProviderAuth, mergeRuntimeAuth, runtimeAuth, saveProviderAuth } from '../electron/custom-providers';
import { pluginHostAccount, withPluginHostAccount } from '../electron/plugin-host-account';
import { MODEL_SERVICES_FIELD, defaultModelPolicy, type LegacyModelPolicy } from '../src/model-services';
import { invokeText, textBindingChanges, textChoices, serviceBinding } from '../electron/plugin-text-resources';
import { frontendAccountOperation } from '../electron/plugin-frontend-account';
import { frontendScope, PluginFrontendBroker, type FrontendBinding } from '../electron/plugin-frontend-broker';
import { permissionId } from '../electron/plugin-permissions';
import { StepPluginHostProvider } from '../electron/plugin-host-step';
import { newRequestId, parseContext, parseInvoke } from '../../examples/plugins/host-client/protocol.mjs';

const provider = {
  id: 'desktop-custom-00000000-0000-4000-8000-000000000001', enabled: true, keyless: false,
  api: 'openai-completions', name: 'Custom', baseUrl: 'https://example.test/v1',
  models: [{ id: 'text', name: 'Text', reasoning: false, vision: false, maxTokens: 128, contextWindow: 4096 }],
};
const login = { step: { type: 'oauth', access: 'fixture', profile: 'step_plan', uid: 'test', expires: Date.now() + 180000 } };
const exchange = { user: 'Review this patch', assistant: 'The patch is ready for a test.' };
const signal = new AbortController().signal;
test('memory verifies the final SDK credential, even at the same URL with the same model', () => {
  const auth = saveProviderAuth(withPluginHostAccount(login), provider, 'key-one');
  const [step, chat] = memoryModels(auth);
  const proof = (key: string) => createHmac('sha256', key).update('dfsc-memory-v1:turn').digest('hex');
  assert.ok(memoryCredentialMatches(auth, step, 'turn', proof('fixture')));
  assert.ok(memoryCredentialMatches(auth, chat, 'turn', proof('key-one')));
  assert.equal(memoryCredentialMatches(auth, chat, 'turn', proof('key-two')), false);
  assert.equal(memoryCredentialMatches(auth, chat, 'next-turn', proof('key-one')), false);
  assert.equal(memoryCredentialMatches(auth, chat, 'turn', undefined), false);
  const keyless = saveProviderAuth(auth, { ...provider, keyless: true });
  assert.equal(memoryCredentialMatches(keyless, chat, 'turn', proof('key-one')), false);
  assert.ok(memoryCredentialMatches(keyless, chat, 'turn', proof(`desktop-no-auth-${chat.provider}`)));
});
test('project memory cannot follow a replaced key before the routing editor has ever saved', () => {
  const initial = saveProviderAuth(withPluginHostAccount(login), provider, 'first-key');
  const settings = modelServicesSettings(initial);
  const [official, custom] = settings.resources;
  assert.equal(settings.revision, 0);
  assert.deepEqual(settings.policy.share, [official.source]);
  assert.equal(resolveTextResource(initial, custom.ref, 128)?.key, 'first-key');
  const renamed = saveProviderAuth(initial, { ...provider, name: 'New label' });
  assert.equal(resolveTextResource(renamed, custom.ref, 128)?.key, 'first-key');
  for (const auth of [saveProviderAuth(initial, provider, 'second-key'),
    saveProviderAuth(initial, { ...provider, keyless: true }),
    saveProviderAuth(saveProviderAuth(initial, { ...provider, keyless: true }), provider),
    saveProviderAuth(deleteProviderAuth(initial, provider.id), provider, 'first-key')]) {
    assert.equal(resolveTextResource(auth, custom.ref, 128), undefined);
    assert.equal(modelServicesSettings(auth).revision, 0);
    assert.deepEqual(modelServicesSettings(auth).policy, settings.policy);
  }
});

test('memory binds the complete chat operation and never offers an interactive-only plan for extraction', () => {
  for (const [api, suffix] of [['openai-completions', '/chat/completions'], ['openai-responses', '/responses'],
    ['anthropic-messages', '/messages']]) {
    const auth = saveProviderAuth({}, { ...provider, api, baseUrl: 'https://example.test/acme/v1' }, 'key');
    const [service] = memoryModels(auth);
    assert.equal(service.destination, `https://example.test/acme/v1${suffix}`);
    assert.equal(service.learningDestination, service.destination);
    assert.equal(memoryLearningRoute(auth, service.ref)?.api, api);
    const full = saveProviderAuth({}, { ...provider, api, baseUrl: service.destination }, 'key');
    const [resource] = memoryModels(full);
    assert.equal(resource.learningDestination, service.destination);
    assert.equal(memoryLearningRoute(full, resource.ref)?.endpoint, 'https://example.test/acme/v1');
    const other = saveProviderAuth(auth, { ...provider, api, baseUrl: 'https://example.test/other/v1' }, 'key');
    assert.notEqual(memoryModels(other)[0].destination, service.destination);
    assert.equal(memoryLearningRoute(other, service.ref), undefined);
  }
  const plan = saveProviderAuth({}, { ...provider, presetId: 'bailian-token-plan-cn',
    baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1' }, 'sk-sp-fixture');
  const [chat] = memoryModels(plan);
  assert.ok(chat.destination.endsWith('/compatible-mode/v1/chat/completions'));
  assert.equal(chat.learningDestination, undefined);
  assert.equal(memoryLearningRoute(plan, chat.ref), undefined);
  for (const [api, path] of [['openai-responses', '/compatible-mode/v1'], ['anthropic-messages', '/compatible-mode/v1'],
    ['openai-completions', '/compatible-mode/v1/chat/completions'], ['openai-completions', './compatible-mode/v1'],
    ['openai-completions', '/compatible-mode//v1']]) {
    const auth = saveProviderAuth({}, { ...provider, api,
      baseUrl: `https://token-plan.cn-beijing.maas.aliyuncs.com${path}` }, 'sk-sp-fixture');
    const [manual] = memoryModels(auth);
    assert.equal(manual.learningDestination, undefined, `${api} ${path}`);
    assert.equal(memoryLearningRoute(auth, manual.ref), undefined);
  }
  const usage = saveProviderAuth({}, { ...provider, presetId: 'bailian-api-cn',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }, 'sk-fixture');
  assert.ok(memoryLearningRoute(usage, memoryModels(usage)[0].ref));
});

test('official routing uses the chat catalog, keeps exact selections across restart and isolates accounts', async () => {
  const auth = withPluginHostAccount(login);
  const catalog = [
    { provider: 'step', id: 'step-5', name: 'Step 5', reasoning: true, input: ['text', 'image'] },
    { provider: 'step', id: 'future-large', name: 'Future', input: ['text'] },
    { provider: 'step', id: 'future-large', name: 'Future' },
    { provider: 'step', id: 'speech', name: 'Speech', declaredOutput: ['audio'] },
    { provider: 'other', id: 'other', name: 'Other' },
  ];
  const settings = modelServicesSettings(auth, catalog);
  assert.deepEqual(settings.resources.map(r => r.model), ['step-5', 'future-large']);
  assert.ok(settings.pluginAccount?.pluginModels?.includes('stepaudio-2.5-tts'));
  assert.deepEqual(modelServicesSettings(auth, [
    { provider: 'step', id: 'step-3.5-flash-2603', name: 'Audio', declaredOutput: ['audio'] },
    { provider: 'step', id: 'step-5-preview', name: 'Retired' },
  ]).resources, []);
  const [first, second] = settings.resources;
  const policy = { ...settings.policy, auxiliaryPool: { members: [first.ref, second.ref], default: second.ref },
    title: first.ref, next: 'inherit', completion: second.ref,
    decisionPool: { members: [first.ref], default: first.ref }, decision: 'inherit' };
  const input = { ...settings, policy, confirmDraftTarget: second.ref };
  assert.throws(() => saveModelServices(auth, input), /invalid/);
  const saved = JSON.parse(JSON.stringify(saveModelServices(auth, input, catalog)));
  assert.equal(purposeRoute(saved, 'title', 192)?.model, 'step-5');
  assert.equal(purposeRoute(saved, 'next', 192)?.model, 'future-large');
  assert.equal(purposeRoute(saved, 'completion', 192)?.model, 'future-large');
  assert.equal(purposeRoute(saved, 'completion', 192, catalog.slice(0, 1)), undefined);
  assert.equal(purposeRoute(saved, 'next', 192, [{ ...catalog[1], declaredOutput: ['audio'] }]), undefined);
  assert.equal(purposeRoute(saved, 'next', 192, [{ ...catalog[0], catalogFallback: true }])?.model, 'future-large');
  assert.equal(await suggestAfterReply(saved, exchange, async (_url, init) => {
    assert.equal(JSON.parse(String(init.body)).model, 'step-5');
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'no' } }] });
  }, signal), false);
  assert.ok(!textChoices(saved).some(c => c.target.model === 'future-large'));
  assert.equal(purposeRoute(withPluginHostAccount(saved), 'next', 192), undefined);
});

function fixture(decision: 'off' | 'jev' = 'off') {
  const auth = saveProviderAuth(withPluginHostAccount(login), provider, 'fixture-custom');
  const [official, custom] = modelServicesSettings(auth).resources;
  const policy = { ...defaultModelPolicy(),
    auxiliaryPool: { members: [custom.ref, official.ref], default: custom.ref },
    decisionPool: { members: ['jev'], default: 'jev' },
    next: 'inherit', decision: decision === 'jev' ? 'inherit' : 'off',
    completion: official.ref, share: [custom.source] };
  return saveModelServices(auth, { revision: 0, policy, jevKey: 'fixture-jev', confirmDraftTarget: official.ref });
}

test('a disabled custom model cannot replay old predictions', () => {
  const auth = fixture();
  assert.ok(predictionScope(auth));
  assert.equal(predictionScope(saveProviderAuth(auth, { ...provider, enabled: false })), '');
});
test('decision diagnostics distinguish explicit decisions, invalid replies and transport failures', async () => {
  const auth = fixture('jev');
  const outcomes: string[] = [];
  for (const choice of ['yes', 'no', 'other', 'failure']) {
    assert.equal(await suggestAfterReply(auth, exchange, async () => {
      if (choice === 'failure') throw new Error('not a diagnostic');
      return Response.json({ answers: { suggest: { type: 'choice', choice } } });
    }, signal, value => outcomes.push(value)), choice !== 'no');
  }
  assert.deepEqual(outcomes, ['yes', 'no', 'invalid', 'error']);
});
test('shared text re-resolves each request; fixed targets survive route edits, never key rotation', async () => {
  let auth = fixture();
  const [fixed, follow] = textChoices(auth);
  assert.equal(follow.selector, 'dfsc-auxiliary');
  const invocation = parseInvoke({ requestId: newRequestId(), revision: '0'.repeat(64), capability: 'model.text',
    input: { messages: [{ role: 'user', content: 'test' }], maxTokens: 10 } });
  let calls = 0;
  const fetcher = async (url: string, init: RequestInit) => {
    calls++;
    assert.equal(url, 'https://example.test/v1/chat/completions');
    assert.equal(JSON.parse(String(init.body)).max_tokens, 10);
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] });
  };
  const worker = { id: 'fixture' } as import('../electron/session-runtimes').SessionRuntime;
  const service = new StepPluginHostProvider({ workers: new Map([[worker.id, worker]]) }, () => auth,
    () => false, fetcher as typeof fetch);
  assert.equal(service.choice(), undefined);
  const snapshot = await service.read(worker, { 'model.text': follow.selector }, serviceBinding(follow.selector));
  const context = parseContext({ version: 1, revision: snapshot.revision, capabilities: snapshot.capabilities
    .filter(c => c.id === 'model.text') }, ['model.text']);
  assert.equal(context.capabilities[0].channel, 'service');
  assert.deepEqual(await service.invoke(snapshot, invocation, signal), { type: 'text', text: 'ok' });
  const settings = modelServicesSettings(auth);
  auth = saveModelServices(auth, { ...settings, policy: { ...settings.policy,
    auxiliaryPool: { members: [settings.policy.completion], default: null } } });
  await assert.rejects(service.invoke(snapshot, invocation, signal), /STALE_CONTEXT/);
  await invokeText(auth, fixed, invocation, fetcher, signal);
  auth = saveProviderAuth(auth, provider, 'rotated');
  await assert.rejects(invokeText(auth, fixed, invocation, fetcher, signal), /STALE_CONTEXT/);
  assert.equal(calls, 2);
});

test('pool selectors require shared compatible members; pinned, direct and default routes have distinct lifetimes', async () => {
  const initial = fixture('jev');
  const settings = modelServicesSettings(initial);
  const [official, custom] = settings.resources;
  assert.ok(!textChoices(initial).some(c => c.pool === 'decision' || c.ref === official.ref));
  const policy = { ...settings.policy, share: [official.source, custom.source], decision: official.ref,
    decisionPool: { members: [custom.ref, official.ref, 'jev'], default: custom.ref } };
  let auth = saveModelServices(initial, { ...settings, policy });
  const choices = textChoices(auth);
  const follow = choices.find(c => c.selector === 'dfsc-decision')!;
  const pinned = choices.find(c => c.pool === 'decision' && c.selection === 'member' && c.ref === custom.ref)!;
  assert.equal(follow.ref, custom.ref); // The host's per-purpose override is not a plugin default.
  assert.equal(pinned.target.accountId, custom.source);
  assert.ok(!choices.some(c => c.ref === 'jev'));
  const broker = new PluginFrontendBroker(async () => false, () => assert.fail('no invocation'));
  const id = newRequestId();
  const binding: FrontendBinding = { viewId: id, pluginId: 'example', instance: 'a', fingerprint: 'b', entry: 'webui',
    label: 'test', current: () => true, emit: () => {}, textChoices: () => textChoices(auth),
    declaration: { version: 1, permissions: ['model.text'] } };
  broker.bind(id, binding);
  const context = broker.context(id);
  assert.ok(context.ok);
  const option = context.value.textChoices?.find(c => c.selector === follow.selector);
  assert.deepEqual(option, { selector: 'dfsc-decision', model: custom.model, pool: 'decision', selection: 'default' });
  const scope = (selector: string) => permissionId(frontendScope(binding, 'model.text', selector)!);
  const first = scope(follow.selector);
  assert.equal(first, scope(pinned.selector));
  const worker = { id: 'fixture' } as import('../electron/session-runtimes').SessionRuntime;
  const service = new StepPluginHostProvider({ workers: new Map([[worker.id, worker]]) }, () => auth,
    () => false, async () => assert.fail('stale selector must not send'));
  const read = (selector: string) => service.read(worker, { 'model.text': selector }, serviceBinding(selector));
  const previous = await read(follow.selector);
  const stable = await read(pinned.selector);
  const changed = saveModelServices(auth, { ...modelServicesSettings(auth), policy: { ...policy,
    decisionPool: { ...policy.decisionPool, default: official.ref } } });
  assert.deepEqual([...textBindingChanges(auth, changed).lost], [follow.selector]);
  auth = changed;
  assert.notEqual(scope(follow.selector), first);
  assert.equal(scope(pinned.selector), first);
  assert.equal((await read(pinned.selector)).revision, stable.revision);
  assert.notEqual((await read(follow.selector)).revision, previous.revision);
  const invocation = parseInvoke({ requestId: newRequestId(), revision: previous.revision, capability: 'model.text',
    input: { messages: [{ role: 'user', content: 'test' }] } });
  await assert.rejects(service.invoke(previous, invocation, signal), /STALE_CONTEXT/);
  auth = saveModelServices(changed, { ...modelServicesSettings(changed), policy: { ...policy,
    decisionPool: { members: ['jev', official.ref], default: 'jev' } } });
  assert.deepEqual(textBindingChanges(changed, auth).lost, new Set([pinned.selector, follow.selector]));
  await assert.rejects(service.invoke(stable, invocation, signal), /STALE_CONTEXT/);
  await assert.rejects(read(follow.selector), /CAPABILITY_UNAVAILABLE/);
  assert.ok(textChoices(auth).some(c => c.selector === `dfsc-${custom.ref}`));
  assert.ok(textChoices(auth).some(c => c.selector === `dfsc-auxiliary-${custom.ref}`));
});

test('stored single-model policy migrates without widening sharing or requesting consent again', async () => {
  const auth = saveProviderAuth(withPluginHostAccount(login), provider, 'fixture-custom');
  const previous: { revision: number; policy: LegacyModelPolicy; jevKey: string; bindings: Record<string, string> } = {
    revision: 4, policy: { auxiliary: null, title: 'legacy', next: 'off', completion: 'off',
      history: true, decision: 'jev', share: [] },
    jevKey: 'fixture-jev', bindings: { [provider.id]: 'legacy-binding-id' },
  };
  auth[MODEL_SERVICES_FIELD] = previous;
  const [official, custom] = modelServicesSettings(auth).resources;
  previous.policy = { ...previous.policy, auxiliary: custom.ref, title: official.ref, next: 'inherit',
    completion: 'inherit', share: [custom.source] };
  const settings = modelServicesSettings(auth);
  assert.equal(settings.revision, 4);
  assert.deepEqual(settings.policy, { auxiliaryPool: { members: [custom.ref, official.ref], default: custom.ref },
    decisionPool: { members: ['jev'], default: 'jev' }, decision: 'inherit',
    title: official.ref, next: 'inherit', completion: 'inherit', history: true, share: [custom.source] });
  assert.equal(purposeRoute(auth, 'title', 64)?.billing, 'plan');
  assert.equal(purposeRoute(auth, 'next', 64)?.billing, 'custom');
  assert.equal(purposeRoute(auth, 'completion', 64)?.billing, 'custom');
  assert.equal(await suggestAfterReply(auth, exchange, async (url, init) => {
    assert.equal(url, 'https://api.typesafe.ai/v1/systemone');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture-jev');
    return Response.json({ answers: { suggest: { type: 'choice', choice: 'no' } } });
  }, signal), false);
  const saved = saveModelServices(auth, settings);
  assert.deepEqual(modelServicesSettings(saved), { ...settings, revision: 5 });
  assert.deepEqual(saved[MODEL_SERVICES_FIELD], { ...previous, revision: 5, policy: settings.policy });
  assert.equal(previous.policy.auxiliary, custom.ref);
});

test('settings reject defaults and explicit overrides outside their own pool', () => {
  const auth = fixture(), settings = modelServicesSettings(auth);
  const [official, custom] = settings.resources;
  const policy = { ...settings.policy, auxiliaryPool: { members: [official.ref], default: official.ref },
    decisionPool: { members: [custom.ref], default: custom.ref } };
  const invalidEdits = [
    { auxiliaryPool: { ...policy.auxiliaryPool, default: custom.ref } },
    { decisionPool: { ...policy.decisionPool, default: official.ref } },
    { auxiliaryPool: { ...policy.auxiliaryPool, members: [official.ref, 'jev'] } },
    { title: custom.ref }, { next: custom.ref }, { completion: custom.ref }, { decision: official.ref },
  ];
  for (const edit of invalidEdits)
    assert.throws(() => saveModelServices(auth, { ...settings, policy: { ...policy, ...edit },
      confirmDraftTarget: custom.ref }), /model-services:invalid/);
  assert.doesNotThrow(() => saveModelServices(auth, { ...settings, policy }));
});

test('the same model can serve both pools without granting plugin sharing', async () => {
  const auth = fixture(), settings = modelServicesSettings(auth);
  const [official, custom] = settings.resources;
  const policy = { ...settings.policy, share: [],
    decisionPool: { members: [official.ref, custom.ref], default: official.ref }, decision: custom.ref };
  const configured = saveModelServices(auth, { ...settings, policy });
  assert.equal(purposeRoute(configured, 'next', 64)?.billing, 'custom');
  assert.deepEqual(textChoices(configured), []);
  const account = pluginHostAccount(configured)!.binding;
  assert.equal(sharedStepAccount(configured, { ...account, accountId: account.id }), false);
  let calls = 0;
  assert.equal(await suggestAfterReply(configured, exchange, async url => {
    calls++;
    assert.equal(url, 'https://example.test/v1/chat/completions');
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'no' } }] });
  }, signal), false);
  assert.equal(calls, 1);
});

test('editing history while a provider is disabled preserves only its original credential binding', () => {
  const auth = fixture();
  const disabled = saveProviderAuth(auth, { ...provider, enabled: false });
  const settings = modelServicesSettings(disabled);
  assert.deepEqual(settings.policy.share, []);
  const saved = saveModelServices(disabled, { ...settings, policy: { ...settings.policy, history: !settings.policy.history } });
  assert.deepEqual(textChoices(saved), []);
  assert.deepEqual(textChoices(saveProviderAuth(saved, provider)), textChoices(auth));
  assert.deepEqual(textChoices(saveProviderAuth(saved, provider, 'replacement')), []);
});

test('routed frontend reservations use the same capped output as the provider', async () => {
  const auth = fixture(), [choice] = textChoices(auth);
  for (const maxTokens of [undefined, 4096, 32]) {
    const expected = maxTokens === 32 ? 32 : 128;
    const operation = frontendAccountOperation({ version: 1, id: newRequestId(), permission: 'model.text',
      input: { model: choice.selector, parameters: { messages: [{ role: 'user', content: 'test' }], maxTokens } } },
      undefined, {} as never, {} as never, {} as never, async (_, init) => {
        assert.equal(JSON.parse(String(init.body)).max_tokens, expected);
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] });
      }, 'en', 'test', () => auth);
    assert.equal(operation.target?.reservation.outputTokens, expected);
    await operation.invoke(signal, () => {});
  }
});

test('retired model pins do not keep account sharing open', () => {
  const auth = fixture();
  const [official] = modelServicesSettings(auth).resources;
  const binding = pluginHostAccount(auth)!.binding;
  const scope = { ...binding, accountId: binding.id };
  const stored = auth[MODEL_SERVICES_FIELD] as { policy: { share: string[] } };
  stored.policy.share = [`${official.source}:retired`];
  assert.deepEqual(modelServicesSettings(auth).policy.share, []);
  assert.equal(sharedStepAccount(auth, scope), false);
  assert.equal(sharedStepAccount(auth, { ...scope, model: 'retired' }), false);
  stored.policy.share = [`${official.source}:${official.model}`];
  assert.equal(sharedStepAccount(auth, scope), true);
});

test('a shared sibling does not expose a private default through a pool', () => {
  const auth = saveProviderAuth(withPluginHostAccount(login), { ...provider,
    models: [...provider.models, { ...provider.models[0], id: 'private', name: 'Private' }] }, 'fixture-custom');
  const settings = modelServicesSettings(auth);
  const visible = settings.resources.find(r => r.model === 'text')!;
  const hidden = settings.resources.find(r => r.model === 'private')!;
  const saved = saveModelServices(auth, { revision: settings.revision, policy: { ...settings.policy,
    auxiliaryPool: { members: [visible.ref, hidden.ref], default: hidden.ref },
    share: [`${visible.source}:${visible.model}`] } });
  assert.deepEqual(textChoices(saved).map(c => c.selector), [`dfsc-${visible.ref}`, `dfsc-auxiliary-${visible.ref}`]);
});

test('pinned plugin sharing gates official adapters, fixed models and pools without affecting host routing', async () => {
  const original = fixture(), settings = modelServicesSettings(original);
  const [official, custom] = settings.resources;
  const binding = pluginHostAccount(original)!.binding;
  const scope = { ...binding, accountId: binding.id };
  const save = (share: string[]) => saveModelServices(original, { ...settings, policy: { ...settings.policy, share } });
  const voice = `${official.source}:stepaudio-2.5-tts`;
  const auth = save([voice]);
  assert.equal(sharedStepAccount(auth, { ...scope, model: 'stepaudio-2.5-tts' }), true);
  assert.equal(sharedStepAccount(auth, { ...scope, model: 'step-5' }), false);
  const worker = { id: 'fixture' } as import('../electron/session-runtimes').SessionRuntime;
  const service = new StepPluginHostProvider({ workers: new Map([[worker.id, worker]]) }, () => auth, () => false);
  assert.deepEqual(service.choice()?.allowedModels, ['stepaudio-2.5-tts']);
  const snapshot = await service.read(worker, { 'model.text': 'step-5', 'model.tts': 'stepaudio-2.5-tts' }, binding);
  assert.deepEqual(snapshot.capabilities.filter(row => row.available).map(row => row.id), ['model.tts']);
  assert.deepEqual(textChoices(auth), []);
  assert.equal(purposeRoute(auth, 'next', 64)?.model, custom.model);
  const pinned = save([`${custom.source}:${custom.model}`]);
  assert.ok(textChoices(pinned).some(choice => choice.selector === 'dfsc-auxiliary'));
  assert.equal(sharedStepAccount(pinned, scope), false);
  assert.throws(() => save([official.source, voice]), /invalid/);
  assert.throws(() => save([`${custom.source}:step-5`]), /invalid/);
  assert.throws(() => save([`${official.source}:unknown`]), /invalid/);
});

test('legacy Step accounts remain eligible to ask while explicit sharing is pinned and revocable', () => {
  const auth = saveProviderAuth(withPluginHostAccount(login), provider, 'fixture-custom');
  const settings = modelServicesSettings(auth), account = pluginHostAccount(auth)!.binding;
  const scope = { ...account, accountId: account.id };
  assert.deepEqual(settings.policy.share, [settings.resources[0].source]);
  assert.equal(sharedStepAccount(auth, scope), true);
  const pinned = saveModelServices(auth, settings);
  assert.equal(sharedStepAccount(pinned, scope), true);
  const replacement = withPluginHostAccount(pinned);
  const next = pluginHostAccount(replacement)!.binding;
  assert.equal(sharedStepAccount(replacement, { ...next, accountId: next.id }), false);
  const disabled = saveModelServices(pinned, { revision: 1, policy: defaultModelPolicy() });
  assert.equal(sharedStepAccount(disabled, scope), false);
});
test('changing the inherited draft destination requires consent for that exact resource', () => {
  const auth = fixture(), settings = modelServicesSettings(auth);
  const input = { ...settings, policy: { ...settings.policy, completion: 'inherit' } };
  assert.throws(() => saveModelServices(auth, input), /draft-consent/);
  assert.throws(() => saveModelServices(auth, { ...input, confirmDraftTarget: settings.policy.completion }), /draft-consent/);
  const updated = saveModelServices(auth, { ...input, confirmDraftTarget: settings.policy.auxiliaryPool.default });
  assert.equal(purposeRoute(updated, 'completion', 128)?.billing, 'custom');
  const current = modelServicesSettings(updated);
  const switched = { ...current, policy: { ...current.policy,
    auxiliaryPool: { ...current.policy.auxiliaryPool, default: current.resources[0].ref } } };
  assert.throws(() => saveModelServices(updated, switched), /draft-consent/);
  assert.throws(() => saveModelServices(updated, { ...switched, confirmDraftTarget: current.resources[1].ref }), /draft-consent/);
  const confirmed = saveModelServices(updated, { ...switched, confirmDraftTarget: current.resources[0].ref });
  assert.equal(purposeRoute(confirmed, 'completion', 128)?.billing, 'plan');
  const unrelated = { ...current.policy, decisionPool: { members: [current.resources[0].ref],
    default: current.resources[0].ref }, decision: 'inherit' };
  assert.equal(purposeRoute(saveModelServices(updated, { ...current, policy: unrelated }), 'completion', 128)?.billing, 'custom');
});

test('stale pool members stay unavailable instead of rebinding or falling back', async () => {
  const auth = fixture(), settings = modelServicesSettings(auth);
  const [official, custom] = settings.resources;
  const policy = { ...settings.policy, title: 'inherit', next: custom.ref,
    decisionPool: { members: ['jev', custom.ref], default: 'jev' }, decision: custom.ref };
  const configured = saveModelServices(auth, { ...settings, policy });
  const stale = saveProviderAuth(configured, provider, 'rotated-custom');
  const current = modelServicesSettings(stale);
  assert.equal(current.policy.auxiliaryPool.default, custom.ref);
  assert.equal(current.policy.decision, custom.ref);
  assert.ok(!current.resources.some(r => r.ref === custom.ref));
  assert.equal(purposeRoute(stale, 'title', 64), undefined);
  assert.equal(purposeRoute(stale, 'next', 64), undefined);
  assert.equal(purposeRoute(stale, 'completion', 64)?.model, official.model);
  assert.equal(textChoices(stale).some(choice => choice.selector === 'dfsc-auxiliary'), false);
  let calls = 0;
  const fetch = async () => {
    calls++;
    return Response.json({});
  };
  assert.equal(await suggestAfterReply(stale, exchange, fetch, signal), false);
  const retained = saveModelServices(stale, current);
  assert.deepEqual(modelServicesSettings(retained).policy, current.policy);
  const viableGeneration = saveModelServices(stale, { ...current, policy: { ...current.policy, next: official.ref } });
  assert.equal(await suggestAfterReply(viableGeneration, exchange, fetch, signal), true);
  assert.equal(calls, 0);
});

test('resource identity survives a verified refresh, never rebinds a new login, endpoint or key', () => {
  const auth = fixture();
  assert.equal(purposeRoute(auth, 'next', 512)?.maxTokens, 128);
  assert.equal(purposeRoute(auth, 'completion', 64)?.billing, 'plan');
  assert.equal(purposeRoute(auth, 'title', 64), undefined);
  const refreshed = { ...auth, step: { ...login.step, access: 'refreshed' } };
  assert.equal(purposeRoute(withPluginHostAccount(refreshed, auth, true), 'completion', 64)?.key, 'refreshed');
  assert.equal(purposeRoute(withPluginHostAccount(refreshed, auth), 'completion', 64), undefined);
  assert.equal(purposeRoute(saveProviderAuth(auth, provider, 'different'), 'next', 64), undefined);
  assert.equal(purposeRoute(saveProviderAuth(auth, { ...provider, baseUrl: 'https://other.test/v1' }, 'key'), 'next', 64), undefined);
});

test('settings contain no credentials; runtime cannot read or replace the decision key', () => {
  const auth = fixture('jev'), settings = modelServicesSettings(auth);
  assert.equal(settings.hasJevKey, true);
  assert.doesNotMatch(JSON.stringify(settings), /fixture/);
  assert.ok(!(MODEL_SERVICES_FIELD in runtimeAuth(auth)));
  assert.equal(mergeRuntimeAuth(auth, { [MODEL_SERVICES_FIELD]: 'overwrite' })[MODEL_SERVICES_FIELD], auth[MODEL_SERVICES_FIELD]);
  assert.throws(() => saveModelServices(auth, { ...settings, revision: 0 }), /stale/);
  assert.throws(() => saveModelServices(auth, { ...settings, policy: { ...settings.policy, decision: 'off' },
    jevKey: null }), /invalid/);
  const cleared = saveModelServices(auth, { ...settings, policy: { ...settings.policy, decision: 'off',
    decisionPool: { members: [], default: null } }, jevKey: null });
  assert.equal(modelServicesSettings(cleared).hasJevKey, false);
  assert.throws(() => saveModelServices(auth, { ...settings, policy: { ...settings.policy, next: 'fake' } }), /invalid/);
});

test('no decision provider means no classification; a disabled feature does not generate', async () => {
  let calls = 0;
  const fetch = async () => { calls++; return Response.json({}); };
  assert.equal(await suggestAfterReply({}, exchange, fetch, signal), false);
  assert.equal(await suggestAfterReply(fixture(), exchange, fetch, signal), true);
  assert.equal(calls, 0);
});

test('Decisions uses the selected provider path and credentials, never a plugin text selector', async () => {
  const initial = fixture(), settings = modelServicesSettings(initial);
  const [step, custom] = settings.resources;
  const ref = custom.decisionsRef!;
  assert.ok(ref && !step.decisionsRef);
  const policy = { ...settings.policy, decision: 'inherit', decisionPool: { members: [ref], default: ref } };
  const auth = saveModelServices(initial, { ...settings, policy });
  assert.ok(!textChoices(auth).some(r => r.pool === 'decision' || r.ref === ref));
  assert.ok(textChoices(auth).some(r => r.ref === custom.ref));
  assert.throws(() => saveModelServices(initial, { ...settings, policy: { ...policy,
    auxiliaryPool: { members: [ref], default: ref } } }), /invalid/);
  for (const members of [[ref, custom.ref], [`decisions:${step.ref}`], ['decisions:fake']])
    assert.throws(() => saveModelServices(initial, { ...settings, policy: { ...policy,
      decisionPool: { members, default: members[0] } } }), /invalid/);
  const no = { type: 'choice', name: 'suggest', choice: 'no' };
  let calls = 0;
  const run = (answers: unknown[]) => suggestAfterReply(auth, { ...exchange, assistant: 'x'.repeat(2000) }, async (url, init) => {
    calls++;
    assert.equal(url, 'https://example.test/v1/decisions');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture-custom');
    assert.equal(init.redirect, 'error');
    const body = JSON.parse(String(init.body));
    assert.equal(body.model, 'text');
    assert.equal(JSON.parse(body.input).assistant.length, 1024);
    assert.ok(body.questions[0].instructions);
    assert.deepEqual(body.questions[0].choices.map((v: { value: string }) => v.value), ['yes', 'no']);
    return Response.json({ answers });
  }, signal);
  assert.equal(await run([no]), false);
  for (const answers of [[{ ...no, name: 'other' }], [{ ...no, type: 'refusal' }], [no, no], [], [{ ...no, choice: 'yes' }]])
    assert.equal(await run(answers), true);
  assert.equal(calls, 6);
});

test('OpenAI Decisions is opt-in for Luna and never follows a replacement key', async () => {
  const openai = { ...provider, baseUrl: 'https://api.openai.com/v1', api: 'openai-responses',
    models: ['gpt-6-luna', 'gpt-4.1-mini'].map(id => ({ ...provider.models[0], id, name: id })) };
  const original = saveProviderAuth(withPluginHostAccount(login), openai, 'fixture-openai');
  const settings = modelServicesSettings(original);
  const [step, luna, other] = settings.resources;
  const ref = luna.decisionsRef!;
  assert.ok(ref && !other.decisionsRef);
  const auth = saveModelServices(original, { ...settings, policy: { ...settings.policy,
    auxiliaryPool: { members: [step.ref], default: step.ref }, next: 'inherit',
    decisionPool: { members: [ref], default: ref }, decision: ref } });
  const calls: string[] = [];
  const fetcher = async (url: string) => { calls.push(url); return new Response(null, { status: 429 }); };
  assert.equal(await suggestAfterReply(auth, exchange, fetcher, signal), true);
  assert.equal(await suggestAfterReply(saveProviderAuth(auth, openai, 'new-key'), exchange, fetcher, signal), true);
  assert.deepEqual(calls, ['https://api.openai.com/v1/decisions']);
});

test('Jev receives bounded prose at one fixed endpoint; only a valid negative suppresses generation', async () => {
  const auth = fixture('jev');
  let request: RequestInit | undefined;
  const result = await suggestAfterReply(auth, { ...exchange, assistant: 'a'.repeat(3000) }, async (url, init) => {
    request = init;
    assert.equal(url, 'https://api.typesafe.ai/v1/systemone');
    return Response.json({ answers: { suggest: { type: 'choice', choice: 'no' } } });
  }, signal);
  assert.equal(result, false);
  assert.equal(request?.redirect, 'error');
  const body = JSON.parse(String(request?.body));
  assert.equal(body.state.assistant.length, 1024);
  assert.equal(body.questions.suggest.type, 'choice');
  assert.equal(new Headers(request?.headers).get('authorization'), 'Bearer fixture-jev');
  for (const fetch of [async () => Response.json({ answers: { suggest: { choice: 'no' } } }),
    async () => new Response('x'.repeat(20000)), async () => new Response(null, { status: 429 }),
    async () => { throw new Error('offline'); }])
    assert.equal(await suggestAfterReply(auth, exchange, fetch, signal), true);
});

test('timeout permits local policy but user cancellation stops generation', async t => {
  const auth = fixture('jev');
  const controller = new AbortController();
  assert.equal(await suggestAfterReply(auth, exchange, async () => {
    controller.abort();
    throw new Error('cancelled');
  }, controller.signal), false);
  t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort());
  assert.equal(await suggestAfterReply(auth, exchange, async () => {
    return Response.json({ answers: { suggest: { type: 'choice', choice: 'no' } } });
  }, signal), true);
});
