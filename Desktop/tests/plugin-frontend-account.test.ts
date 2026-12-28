import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { frontendAccountOperation } from '../electron/plugin-frontend-account';
import { pluginHostAccount, withPluginHostAccount } from '../electron/plugin-host-account';
import { StepPluginHostProvider } from '../electron/plugin-host-step';
import type { SessionRuntime } from '../electron/session-runtimes';
import type { AccountAllowance } from '../src/account-allowance';
import type { FrontendPermission } from '../src/plugin-frontend-capabilities.mjs';

const credential = 'synthetic-host-only';
const worker = { id: 'frontend-test' } as SessionRuntime;
const signal = new AbortController().signal;
const messages = [{ role: 'user', content: 'Describe this' }];

function fixture(profile = 'step_plan') {
  const login = () => withPluginHostAccount({ step: {
    type: 'oauth', access: credential, expires: Date.now() + 600_000, profile,
  } });
  let auth = login();
  const selection = pluginHostAccount(auth);
  assert.ok(selection);
  const requests: { url: string; init: RequestInit }[] = [];
  const source = {
    allowance: { status: 'ready', source: 'plan', meters: [] } as AccountAllowance,
    respond: () => Response.json({ data: [] }),
  };
  const transport: typeof fetch = async (url, init = {}) => {
    requests.push({ url: String(url), init });
    assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${credential}`);
    assert.equal(init.redirect, 'error');
    return source.respond();
  };
  const provider = new StepPluginHostProvider({ workers: new Map([[worker.id, worker]]) },
    () => auth, () => false, transport);
  const prepare = (permission: FrontendPermission, input: unknown = {}, language = 'en', pluginId?: string) => frontendAccountOperation(
    { version: 1, permission, input, id: randomUUID() }, selection, worker, provider,
    { query: async () => source.allowance }, transport, language, pluginId);
  return { requests, source, prepare, replaceAccount: () => { auth = login(); } };
}

test('voice discovery stays on the selected billing route and returns only voice IDs and labels', async () => {
  for (const [profile, endpoint] of [
    ['step_plan', 'https://api.stepfun.com/step_plan/v1'],
    ['step_plan_oversea', 'https://api.stepfun.ai/step_plan/v1'],
    ['platform_cn', 'https://api.stepfun.com/v1'],
    ['platform_oversea', 'https://api.stepfun.ai/v1'],
  ]) {
    const { source, prepare, requests } = fixture(profile);
    source.respond = () => Response.json({ data: [
      { id: 'first', name: '  First\u202e ', private: credential },
      { voice_id: 'second', voice_name: '' },
    ], token: credential });
    const result = await prepare('account.voices').invoke(signal, () => {});
    assert.deepEqual(result, {
      channel: profile.startsWith('step') ? 'plan' : 'api',
      region: profile.endsWith('oversea') ? 'oversea' : 'cn',
      voices: [{ id: 'first', name: 'First' }, { id: 'second', name: 'second' }],
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].init.method, 'GET');
    assert.equal(requests[0].init.credentials, 'omit');
    assert.equal(requests[0].url.split('?')[0], `${endpoint}/audio/voices`);
  }
});

test('local voice scopes are stable for the same grant account but isolated across plugins and accounts', async () => {
  const scope = async (host = fixture(), plugin = 'test-plugin') =>
    (await host.prepare('account.voices', {}, 'en', plugin).invoke(signal, () => {}) as { voiceScope: string }).voiceScope;
  const first = fixture();
  const initial = await scope(first);
  assert.match(initial, /^[a-f0-9]{64}$/u);
  assert.equal(await scope(first), initial);
  assert.notEqual(await scope(first, 'another-plugin'), initial);
  assert.notEqual(await scope(), initial);
});

test('catalog and allowance reads do not probe paid models or expose unrelated account data', async () => {
  const { source, prepare, requests } = fixture();
  source.respond = () => Response.json({ data: [{ id: 'step-5', owner: credential }, { id: 'step-5' }] });
  const catalog = await prepare('account.models').invoke(signal, () => {});
  assert.deepEqual((catalog as { accountModels: string[] }).accountModels, ['step-5']);
  assert.deepEqual((catalog as { capabilities: Array<{ capability: string; models: string[] }> }).capabilities
    .filter(item => item.models.includes('step-5')).map(item => item.capability), ['model.text', 'model.image']);
  assert.doesNotMatch(JSON.stringify(catalog), /synthetic-host-only/u);
  const capabilities = (catalog as { capabilities: Array<{ capability: string; models: string[] }> }).capabilities;
  assert.deepEqual(capabilities.find(item => item.capability === 'model.tts')?.models, ['stepaudio-3-tts', 'stepaudio-2.5-tts']);
  assert.deepEqual(capabilities.find(item => item.capability === 'model.asr')?.models, ['stepaudio-3-asr-max', 'stepaudio-2.5-asr']);
  source.allowance = { status: 'ready', source: 'plan', meters: [], quota: { allowed: false, reason: credential } };
  const usage = await prepare('account.usage').invoke(signal, () => {});
  assert.equal((usage as { allowed: boolean }).allowed, false);
  assert.doesNotMatch(JSON.stringify(usage), /synthetic-host-only/u);
  source.allowance = { status: 'ready', source: 'api', meters: [] };
  await assert.rejects(prepare('account.usage').invoke(signal, () => {}), { code: 'PROVIDER_FAILED' });
  source.allowance = { status: 'unsupported', meters: [] };
  await assert.rejects(prepare('account.usage').invoke(signal, () => {}), { code: 'UNAVAILABLE' });
  assert.deepEqual(requests.map(({ url }) => url), ['https://api.stepfun.com/step_plan/v1/models']);
});

test('frontend discovery separates listed IDs from Step 5 eligibility and never substitutes a completion', async () => {
  for (const [profile, endpoint] of [
    ['step_plan', 'https://api.stepfun.com/step_plan/v1'],
    ['step_plan_oversea', 'https://api.stepfun.ai/step_plan/v1'],
    ['platform_cn', 'https://api.stepfun.com/v1'],
    ['platform_oversea', 'https://api.stepfun.ai/v1'],
  ]) {
    const { source, prepare, requests } = fixture(profile);
    source.respond = () => Response.json({ data: [{ id: 'step-5' }, { id: 'unadapted-model' }] });
    const catalog = await prepare('account.models').invoke(signal, () => {}) as {
      accountModels: string[]; capabilities: Array<{ capability: string; models: string[] }>;
    };
    assert.deepEqual(catalog.accountModels, ['step-5', 'unadapted-model']);
    assert.ok(catalog.capabilities.some(item => item.models.includes('step-5')));
    assert.equal(catalog.capabilities.some(item => item.models.includes('step-5-preview')), profile.startsWith('platform_'));
    assert.ok(catalog.capabilities.every(item => !item.models.includes('unadapted-model')));
    const input = { model: 'step-5', parameters: { messages } };
    const operation = prepare('model.text', input);
    for (const [respond, code] of [
      [() => Response.json({ data: [{ id: 'step-5-preview' }] }), 'UNAVAILABLE'],
      [() => new Response(null, { status: 403 }), 'DENIED'],
      [() => new Response(null, { status: 503 }), 'PROVIDER_FAILED'],
    ] as const) {
      source.respond = respond;
      await assert.rejects(operation.invoke(signal, () => {}), { code });
    }
    assert.ok(requests.every(({ init }) => init.method === 'GET'));
    source.respond = () => requests.at(-1)?.init.method === 'GET' ? Response.json({ data: [{ id: 'step-5' }] })
      : Response.json({ choices: [{ message: { content: 'isolated result' } }] });
    assert.deepEqual(await operation.invoke(signal, () => {}), { type: 'text', text: 'isolated result' });
    const paid = requests.filter(({ init }) => init.method === 'POST');
    assert.equal(paid.length, 1);
    assert.equal(paid[0].url, `${endpoint}/chat/completions`);
    assert.ok(requests.filter(({ init }) => init.method === 'GET').every(({ url }) => url === `${endpoint}/models`));
    assert.deepEqual(JSON.parse(String(paid[0].init.body)), { model: 'step-5', messages });
  }
});

test('unsupported routes and malformed provider responses never retry on an independent API', async () => {
  const { source, prepare, requests } = fixture();
  assert.throws(() => prepare('account.voices', { endpoint: 'other' }), { code: 'INVALID_REQUEST' });
  assert.throws(() => prepare('model.tts', { model: 'step-tts-mini', parameters: {} }), { code: 'UNAVAILABLE' });
  assert.throws(() => prepare('model.asr', { model: 'stepaudio-3-asr', parameters: {} }), { code: 'UNAVAILABLE' });
  assert.throws(() => prepare('model.asr', { model: 'stepaudio-2.5-asr',
    parameters: { audio: { mimeType: 'audio/mpeg', data: 'AQID' } } }), { code: 'UNAVAILABLE' });
  assert.throws(() => prepare('model.text', { model: 'step-3.7-flash', parameters: { messages, key: 'other' } }),
    { code: 'INVALID_REQUEST' });
  assert.equal(requests.length, 0);
  source.respond = () => new Response(null, { status: 404 });
  await assert.rejects(prepare('account.voices').invoke(signal, () => {}), { code: 'UNAVAILABLE' });
  source.respond = () => Response.json({ data: [{ id: 'invalid id' }] });
  await assert.rejects(prepare('account.voices').invoke(signal, () => {}), { code: 'PROVIDER_FAILED' });
  source.respond = () => Response.json({ data: [], padding: 'x'.repeat(256 * 1024) });
  await assert.rejects(prepare('account.models').invoke(signal, () => {}), { code: 'PROVIDER_FAILED' });
  assert.equal(requests.length, 3);
});

test('frontend file transcription stays on Plan and does not accept foreign jobs or raw task IDs', async () => {
  const { source, prepare, requests } = fixture();
  const run = (parameters: unknown, plugin = 'alpha') => prepare('model.transcription', {
    model: 'stepaudio-3-asr', parameters }, 'en', plugin).invoke(signal, () => {});
  source.respond = () => Response.json({ task_id: 'provider-only' });
  const { job } = await run({ url: 'https://example.org/fixture.mp3', format: 'mp3' }) as { job: string };
  assert.throws(() => run({ job: 'provider-only' }));
  await assert.rejects(run({ job }, 'beta'), /STALE_CONTEXT/);
  source.respond = () => Response.json({ status: 'RUNNING' });
  assert.deepEqual(await run({ job }), { type: 'pending', job });
  source.respond = () => Response.json({ result: [{ text: 'first' }, { text: 'second' }] });
  assert.deepEqual(await run({ job }), { type: 'text', text: 'first\nsecond' });
  assert.deepEqual(requests.map(r => r.url), ['submit', 'query', 'query'].map(action =>
    `https://api.stepfun.com/step_plan/v1/audio/asr/file/${action}`));
  assert.equal(JSON.parse(String(requests[0].init.body)).request.model_name, 'stepaudio-3-asr');
});
test('paid confirmations identify the route, input size and output settings without copying raw media or text', () => {
  const { prepare, requests } = fixture('platform_oversea');
  const speech = prepare('model.tts', { model: 'stepaudio-2.5-tts',
    parameters: { text: 'private', voice: 'sample', format: 'wav' } }, 'zh');
  assert.match(speech.description, /Step API · oversea · stepaudio-2.5-tts\n音色 "sample" · 7 字符 · wav/u);
  assert.doesNotMatch(speech.description, /private|synthetic-host-only/u);
  const picture = prepare('model.image', { model: 'step-3.7-flash',
    parameters: { messages, image: { mimeType: 'image/png', data: 'AQID' }, maxTokens: 16 } });
  assert.match(picture.description, /image\/png · 3 B · Max output: 16 tokens/u);
  assert.doesNotMatch(picture.description, /AQID|Describe this|synthetic-host-only/u);
  assert.equal(requests.length, 0);
});

test('frontend model operations use the bound provider for text, image understanding, ASR and TTS', async () => {
  const { source, prepare, requests } = fixture();
  const text = { type: 'text', text: 'example' };
  const audio = { mimeType: 'audio/wav', data: 'AQID' };
  source.respond = () => Response.json({ choices: [{ message: { content: text.text } }] });
  for (const permission of ['model.text', 'model.image'] as const) {
    const parameters = permission === 'model.text' ? { messages }
      : { messages, image: { mimeType: 'image/png', data: 'AQID' } };
    const operation = prepare(permission, { model: 'step-3.7-flash', parameters });
    assert.deepEqual(await operation.invoke(signal, () => {}), text);
  }
  source.respond = () => new Response('data: {"type":"transcript.text.done","text":"example"}\n\n');
  assert.deepEqual(await prepare('model.asr', { model: 'stepaudio-2.5-asr', parameters: { audio } })
    .invoke(signal, () => {}), text);
  source.respond = () => new Response(Uint8Array.of(1, 2, 3), { headers: { 'content-type': 'audio/wav' } });
  const speech = prepare('model.tts', {
    model: 'stepaudio-2.5-tts', parameters: { voice: 'first', text: 'Example', format: 'wav' },
  });
  assert.deepEqual(await speech.invoke(signal, () => {}), { type: 'audio', ...audio });
  assert.deepEqual(requests.map(({ url }) => url), [
    'chat/completions', 'chat/completions', 'audio/asr/sse', 'audio/speech',
  ].map(path => `https://api.stepfun.com/step_plan/v1/${path}`));
  assert.ok(requests.every(({ init }) => init.method === 'POST'));
  const bodies = requests.map(({ init }) => JSON.parse(String(init.body)));
  assert.deepEqual(bodies[0].messages, messages);
  assert.equal(bodies[1].messages[0].content[0].image_url.url, 'data:image/png;base64,AQID');
  assert.equal(bodies[2].audio.input.transcription.model, 'stepaudio-2.5-asr');
  assert.equal(bodies[3].voice, 'first');
});

test('a cancelled request or replaced account cannot start a paid operation after preparation', async () => {
  const { prepare, requests, replaceAccount } = fixture();
  const operation = prepare('model.text', { model: 'step-3.7-flash', parameters: { messages } });
  await assert.rejects(operation.invoke(AbortSignal.abort(), () => {}), { name: 'AbortError' });
  replaceAccount();
  await assert.rejects(operation.invoke(signal, () => {}), { code: 'CAPABILITY_UNAVAILABLE' });
  assert.equal(requests.length, 0);
});
