import assert from 'node:assert/strict';
import test from 'node:test';
import { fallbackLimits, observeUsage, workerModelLease, workerModelLimits } from '../electron/worker-model';
import { searchWorkerText, searchWorkerTree } from '../electron/worker-read';
import { activeWorkerSources, workerSources } from '../electron/worker-routes';
import { providerList, saveProviderAuth } from '../electron/custom-providers';
import { routingEditorSettings, saveModelServices } from '../electron/model-services';

test('a custom route is bound to its credential, model and declared efforts; only public metadata is shared', () => {
  const provider = { id: '', name: 'Fixture provider', baseUrl: 'https://example.test/v1', api: 'openai-completions',
    enabled: true, keyless: false, models: [{ id: 'fixture-model', name: '', reasoning: true, vision: false,
      thinkingLevels: ['low', 'high'], contextWindow: 128000, maxTokens: 16384 }] };
  const initial = saveProviderAuth({}, provider, 'test-key');
  assert.deepEqual(workerSources(initial, 'test-secret'), []);
  const configure = (auth: Record<string, unknown>, enabled: boolean) => {
    const { revision, policy, workerResources } = routingEditorSettings(auth);
    const ref = workerResources![0].ref;
    assert.doesNotMatch(JSON.stringify(workerResources), /test-key|other-key/);
    return saveModelServices(auth, { revision, policy: { ...policy, workerPool: enabled
      ? { members: [ref] }
      : { members: [] } } });
  };
  const saved = configure(initial, true);
  const { revision, policy } = routingEditorSettings(saved);
  const ref = policy.workerPool!.members[0];
  assert.deepEqual(policy.workerPool, { members: [ref] });
  const legacy = saveModelServices(saved, { revision, policy: { ...policy,
    workerPool: { ...policy.workerPool, default: ref, efforts: { [ref]: 'high' } } } });
  assert.deepEqual(routingEditorSettings(legacy).policy.workerPool, policy.workerPool);
  assert.deepEqual(routingEditorSettings(saved).policy.auxiliaryPool.members, []);
  assert.deepEqual(routingEditorSettings(saved).policy.decisionPool.members, []);
  const rotated = saveProviderAuth(saved, providerList(saved)[0], 'other-key');
  const source = workerSources(saved, 'test-secret')[0];
  assert.deepEqual(source.route.efforts, ['low', 'high']);
  assert.doesNotMatch(JSON.stringify(source.route), /example.test|test-key/);
  const catalog = activeWorkerSources();
  assert.equal('preferred' in source.route, false);
  assert.equal('defaultEffort' in workerSources(legacy, 'test-secret')[0].route, false);
  assert.deepEqual(catalog(rotated, rotated, 'test-secret'), []);
  assert.notEqual(workerSources(configure(rotated, true), 'test-secret')[0].route.id, source.route.id);
  const removed = configure(saved, false);
  assert.deepEqual(catalog(removed, saved, 'test-secret'), []);
  assert.notEqual(workerSources(configure(removed, true), 'test-secret')[0].route.id, source.route.id);
  assert.deepEqual(catalog(saved, rotated, 'test-secret'), []);
  assert.deepEqual(catalog(rotated, saved, 'test-secret'), []);
  assert.deepEqual(catalog(saved, structuredClone(saved), 'test-secret'), [source]);
  assert.equal(source.account.limits?.maxTokens, 16384);
});

test('tree search uses only the projected reader and distinguishes skipped files and revocation', async () => {
  const files: Record<string, string> = { '.': 'src/\nnode_modules/\n.git/\nunreadable\n...', src: 'index.ts', 'src/index.ts': 'a\nneedle' };
  const read = async (_mode: string, path: string) => {
    if (!(path in files)) throw Error();
    return files[path];
  };
  const result = await searchWorkerTree('.', 'needle', read, () => true);
  assert.deepEqual(result, { matches: [{ path: 'src/index.ts', line: 2, text: 'needle', clipped: false }],
    skipped: 3, scanned: 1, truncated: true });
  await assert.rejects(searchWorkerTree('.', 'needle', read, () => false), /revoked/);
});

test('Explorer literal search bounds snippets, counts lines and distinguishes missing and truncated results', () => {
  const sample = 'hidden\r\n中文.*\rabc.*\n' + 'x'.repeat(400) + '.*';
  assert.deepEqual(searchWorkerText(sample, '.*'), { matches: [
    { line: 2, text: '中文.*', clipped: false }, { line: 3, text: 'abc.*', clipped: false },
    { line: 4, text: 'x'.repeat(64) + '.*', clipped: true },
  ], truncated: false });
  assert.deepEqual(searchWorkerText(sample, 'ABC'), { matches: [], truncated: false });
  assert.equal(searchWorkerText('x\n'.repeat(20), 'x').truncated, false);
  const many = searchWorkerText('x\n'.repeat(21), 'x');
  assert.equal(many.truncated, true);
  assert.equal(many.matches.length, 20);
  for (const query of [null, {}, '', ' ', 'a\nb', 'a\0b', 'x'.repeat(129)])
    assert.throws(() => searchWorkerText(sample, query), /scope/);
});

const frame = 'data: {"usage":{"prompt_tokens":23,"completion_tokens":0}}\r\n\r\n';
const done = 'data: [DONE]\n\n';
const stepFrame = (input: number | null, output: number, finish = '', extra: object = {}) =>
  'data: ' + JSON.stringify({ id: 'reply', model: 'step-5', object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { content: finish ? '' : '字' }, finish_reason: finish }],
    usage: input === null ? null : { prompt_tokens: input, completion_tokens: output, total_tokens: input + output },
    ...extra }) + '\n\n';
const progress = stepFrame(0, 0) + stepFrame(23, 1) + stepFrame(23, 2);
const finished = stepFrame(23, 5, 'stop');
const trailer = stepFrame(23, 5, '', { choices: [] });

test('only Step routes can settle cumulative top-level snapshots, once at the final total', () => {
  for (const channel of ['plan', 'api'] as const) {
    for (const [end, output] of [[finished, 5], [finished + trailer, 5], [stepFrame(null, 0, 'stop') + trailer, 5],
      [stepFrame(23, 2, 'length'), 2], [stepFrame(23, 5, 'tool_calls'), 5]] as const) {
      const meter = observeUsage(channel);
      for (const byte of Buffer.from(progress + end)) meter.push(Uint8Array.of(byte));
      assert.equal(meter.terminal, false);
      assert.equal(meter.result(), undefined);
      meter.push(Buffer.from(done + stepFrame(23, 99)));
      assert.equal(meter.terminal, true);
      assert.equal(meter.failure(), undefined);
      assert.deepEqual(meter.result(), { input: 23, output });
    }
  }
  for (const channel of ['custom', 'fixture'] as const) {
    const meter = observeUsage(channel);
    meter.push(Buffer.from(progress + finished + done));
    assert.equal(meter.failure(), 'ambiguous');
    assert.equal(meter.result(), undefined);
  }
});

test('Step single summaries remain valid, but a lone progress snapshot is never a total', () => {
  const nested = stepFrame(null, 0, '', { choices: [{ index: 0, finish_reason: 'stop',
    usage: { prompt_tokens: 23, completion_tokens: 5 } }] });
  for (const stream of [finished, trailer, nested, stepFrame(null, 0, 'stop') + trailer]) {
    const meter = observeUsage('plan');
    meter.push(Buffer.from(stream));
    assert.deepEqual(meter.result(), { input: 23, output: 5 });
  }
  const initialZero = observeUsage('api');
  initialZero.push(Buffer.from(stepFrame(0, 0) + stepFrame(null, 0, 'stop') + trailer + done));
  assert.deepEqual(initialZero.result(), { input: 23, output: 5 });
  const bare = observeUsage('api');
  bare.push(Buffer.from(frame));
  assert.deepEqual(bare.result(), { input: 23, output: 0 });
  for (const tail of ['', done, stepFrame(null, 0, 'stop') + done]) {
    const meter = observeUsage('plan');
    meter.push(Buffer.from(stepFrame(23, 2) + tail));
    assert.equal(meter.failure(), 'unsettled');
    assert.equal(meter.result(), undefined);
  }
});

test('Step snapshots reject incomplete, conflicting, or mixed streams even on frames without usage', () => {
  const choice = { index: 0, delta: {}, finish_reason: '' };
  for (const stream of [
    progress + done, progress + finished, progress + stepFrame(null, 0, 'stop') + done,
    progress + stepFrame(24, 5, 'stop') + done, progress + stepFrame(23, 1, 'stop') + done,
    progress + stepFrame(0, 0) + finished + done, progress + trailer + done,
    progress + finished + stepFrame(23, 6, '', { choices: [] }) + done,
    progress + finished + stepFrame(null, 0) + done, progress + finished + finished + done,
    progress + finished + trailer + trailer + done, stepFrame(0, 0, 'stop') + stepFrame(23, 0, '', { choices: [] }) + done,
    progress + finished + 'data: {"error":{"message":"fake"}}\n\n' + done,
    progress + stepFrame(null, 0, '', { id: 'other' }) + finished + done,
    progress + stepFrame(null, 0, '', { model: 'other' }) + finished + done,
    progress + stepFrame(null, 0, '', { choices: [choice, { ...choice, index: 1 }] }) + finished + done,
    progress + stepFrame(null, 0, '', { choices: [{ ...choice, index: 1 }] }) + finished + done,
    progress + stepFrame(23, 5, 'stop', { usage: { prompt_tokens: 23, completion_tokens: 5, total_tokens: 99 } }) + done,
    progress + stepFrame(null, 0, '', { choices: [{ ...choice, finish_reason: 'stop',
      usage: { prompt_tokens: 23, completion_tokens: 5 } }] }) + done,
    frame + frame + done, frame.replace('{"usage"', '{"id":0,"object":null,"model":false,"usage"') + done,
  ]) {
    const meter = observeUsage('plan');
    meter.push(Buffer.from(stream));
    assert.equal(meter.result(), undefined, stream);
    assert.ok(meter.failure(), stream);
  }
});

test('worker budgets use the exact official model, keep safety ceilings, and never borrow preview limits', async () => {
  const account = { id: 'test', channel: 'plan' as const, endpoint: 'https://fixture.invalid/v1', key: 'fake' };
  const resolve = (data: object[]) => workerModelLimits('step-5', account, async (url, init) => {
    assert.equal(url, `${account.endpoint}/models`);
    assert.equal(init.redirect, 'error');
    return Response.json({ data });
  }, new AbortController().signal);
  const limits = { id: 'step-5', max_input_tokens: 128000, max_output_tokens: 32000 };
  assert.deepEqual(await resolve([limits]), { contextWindow: 128000, maxTokens: 32000, source: 'catalog' });
  assert.deepEqual(await resolve([{ ...limits, max_input_tokens: 2000000, max_output_tokens: 64000 }]),
    { contextWindow: 1048576, maxTokens: 32768, source: 'catalog' });
  assert.deepEqual(await resolve([{ id: 'step-5', max_input_tokens: 128000 }]),
    { contextWindow: 128000, maxTokens: 8192, source: 'mixed' });
  assert.deepEqual(await resolve([{ ...limits, padding: 'x'.repeat(1024 * 1024) }]), fallbackLimits);
  assert.deepEqual(await resolve([{ ...limits, id: 'step-5-preview' }]), fallbackLimits);
  assert.deepEqual(await resolve([limits, limits]), fallbackLimits);
  assert.deepEqual(await resolve([{ id: 'step-5', max_input_tokens: -1 }]), fallbackLimits);
});

test('three identical tool batches trigger a single final answer, not paging or changed results', async () => {
  const choices: unknown[] = [], forced: string[] = [];
  const lease = await workerModelLease('step-5',
    () => ({ id: 'fake', channel: 'fixture', endpoint: 'https://fixture.invalid', key: 'fake' }),
    async (_, init) => { choices.push(JSON.parse(String(init.body)).tool_choice); return new Response(frame); });
  const begin = () => lease.begin({ taskId: 'test', caller: 'fixture', attemptId: 'test', worker: 'default',
    project: { mode: 'scratch' }, continuation: false, message: 'test', publish() {}, progress() {},
    signal: new AbortController().signal, current: () => true, forcedFinish: reason => forced.push(reason) });
  const send = async (offset: number, content: string) => {
    const id = String(choices.length);
    const messages = [{ role: 'assistant', tool_calls: [{ id, function: { name: 'dfsc_read_file',
      arguments: JSON.stringify({ path: 'notes', offset }) } }] }, { role: 'tool', tool_call_id: id, content }];
    const response = await fetch(`${lease.model.baseUrl}/chat/completions`, { method: 'POST',
      headers: { authorization: `Bearer ${lease.model.token}` },
      body: JSON.stringify({ model: 'step-5', stream: true, messages, tools: [] }) });
    await response.text();
    return response.status;
  };
  try {
    const end = begin();
    for (const offset of [0, 1, 2, 2]) assert.equal(await send(offset, 'same'), 200);
    for (let i = 0; i < 3; i++) assert.equal(await send(2, 'changed'), 200);
    assert.deepEqual(forced, ['repetition']);
    assert.deepEqual(choices, [...Array(6).fill(undefined), 'none']);
    assert.equal(await send(2, 'changed'), 502);
    end();
    const next = begin();
    assert.equal(await send(2, 'changed'), 200);
    assert.equal(choices.at(-1), undefined);
    next();
  } finally { await lease.close(); }
});

test('a progressing worker can use 64 requests, with the last reserved for reporting', async () => {
  let forwarded = 0;
  const finishes: number[] = [];
  const lease = await workerModelLease('step-5',
    () => ({ id: 'fake', channel: 'fixture', endpoint: 'https://fixture.invalid', key: 'fake' }),
    async (_, init) => {
      forwarded++;
      if (JSON.parse(String(init.body)).tool_choice === 'none') finishes.push(forwarded);
      return new Response(frame);
    });
  const end = lease.begin({ taskId: 'test', caller: 'fixture', attemptId: 'test', worker: 'default',
    project: { mode: 'scratch' }, continuation: false, message: 'test', publish() {}, progress() {},
    signal: new AbortController().signal, current: () => true });
  try {
    for (let i = 1; i <= 65; i++) {
      const messages = [{ role: 'assistant', tool_calls: [{ function: { name: 'dfsc_read_file',
        arguments: JSON.stringify({ path: 'notes', offset: i }) } }] }, { role: 'tool', content: 'same' }];
      const response = await fetch(`${lease.model.baseUrl}/chat/completions`, { method: 'POST',
        headers: { authorization: `Bearer ${lease.model.token}` },
        body: JSON.stringify({ model: 'step-5', stream: true, messages, tools: [] }) });
      await response.text();
      assert.equal(response.status, i <= 64 ? 200 : 403);
    }
    assert.equal(forwarded, 64);
    assert.deepEqual(finishes, [64]);
  } finally { end(); await lease.close(); }
});

test('proxy rejects a one-token request and reserves the last admitted call for an answer', async () => {
  const bodies: any[] = [], limits: string[] = [];
  const lease = await workerModelLease('step-5',
    () => ({ id: 'fake', channel: 'fixture', endpoint: 'https://fixture.invalid', key: 'fake' }),
    async (_, init) => { bodies.push(JSON.parse(String(init.body))); return new Response(frame); });
  try {
    for (const cap of [1, 4096]) {
      const end = lease.begin({ taskId: 'a', caller: 'fixture', attemptId: 'b', worker: 'default', project: { mode: 'scratch' },
        continuation: false, message: 'test', publish() {}, progress() {}, signal: new AbortController().signal,
        requestBudget: 1, current: () => true, limit: value => limits.push(value) });
      const result = await fetch(`${lease.model.baseUrl}/chat/completions`, { method: 'POST',
        headers: { authorization: `Bearer ${lease.model.token}` },
        body: JSON.stringify({ model: 'step-5', stream: true, messages: [], tools: [], max_completion_tokens: cap }) });
      await result.text();
      end();
    }
    assert.deepEqual(limits, ['context']);
    assert.equal(bodies.length, 1);
    assert.equal(bodies[0].tool_choice, 'none');
  } finally { await lease.close(); }
});
test('model proxy enforces the admitted profile on every turn before forwarding tools', async () => {
  let forwarded = 0;
  const lease = await workerModelLease('step-5',
    () => ({ id: 'fake', channel: 'fixture', endpoint: 'https://fixture.invalid', key: 'fake' }),
    async () => { forwarded++; return new Response(frame); });
  try {
    const call = async (worker: string, name: string) => {
      const end = lease.begin({ taskId: 'test', caller: 'fixture', attemptId: 'test', worker, project: { mode: 'scratch' },
        continuation: false, message: 'test', publish() {}, progress() {}, signal: new AbortController().signal, current: () => true });
      try {
        const result = await fetch(`${lease.model.baseUrl}/chat/completions`, {
          method: 'POST', headers: { authorization: `Bearer ${lease.model.token}` },
          body: JSON.stringify({ model: 'step-5', stream: true, messages: [], tools: [{ function: { name } }] }),
        });
        await result.text();
        return result.status;
      } finally { end(); }
    };
    assert.equal(await call('default', 'dfsc_read_file'), 200);
    assert.equal(await call('default', 'dfsc_check_syntax'), 502);
    assert.equal(await call('validator', 'dfsc_check_syntax'), 200);
    assert.equal(await call('default', 'dfsc_run_cases'), 502);
    assert.equal(await call('repair', 'dfsc_run_cases'), 502);
    assert.equal(await call('profile-1', 'dfsc_run_cases'), 502);
    assert.equal(await call('validator', 'run_command'), 502);
    assert.equal(await call('profile-1', 'dfsc_check_syntax'), 502);
    assert.equal(await call('explorer', 'dfsc_search_file'), 200);
    for (const id of ['default', 'profile-1', 'reviewer', 'validator', 'repair'])
      assert.equal(await call(id, 'dfsc_search_file'), 502);
    assert.equal(forwarded, 3);
  } finally { await lease.close(); }
});

test('the model proxy checks the remaining reservation before each upstream request, including concurrent calls', async () => {
  let forwarded = 0, credits = 1;
  const lease = await workerModelLease('step-5',
    () => ({ id: 'fake', channel: 'fixture', endpoint: 'https://fixture.invalid', key: 'fake' }),
    async () => { forwarded++; return new Response(frame); });
  const end = lease.begin({ taskId: 'test', caller: 'fixture', attemptId: 'test', worker: 'default',
    project: { mode: 'scratch' }, continuation: false, message: 'test', publish() {}, progress() {},
    signal: new AbortController().signal, current: () => true,
    modelRequest() { if (!credits) throw new Error('worker:limit'); credits--; } });
  try {
    const send = async () => {
      const response = await fetch(`${lease.model.baseUrl}/chat/completions`, {
        method: 'POST', headers: { authorization: `Bearer ${lease.model.token}` },
        body: JSON.stringify({ model: 'step-5', stream: true, messages: [], tools: [] }),
      });
      await response.text();
      return response.status;
    };
    assert.deepEqual((await Promise.all([send(), send()])).sort(), [200, 502]);
    assert.equal(await send(), 502);
    assert.equal(forwarded, 1);
  } finally { end(); await lease.close(); }
});

test('usage is read only from a complete top-level event, across arbitrary chunk boundaries', () => {
  const meter = observeUsage();
  const stream = `data: {"choices":[{"text":"中文"}],"usage":null}\n\n${frame}data: [DONE]\n\n`;
  for (const byte of Buffer.from(stream)) meter.push(Uint8Array.of(byte));
  assert.deepEqual(meter.result(), { input: 23, output: 0 });
});

test('usage recognizes CR, LF, CRLF and mixed SSE delimiters without splitting a CRLF twice', () => {
  for (const boundary of ['\r\r', '\r\n\r', '\n\r', '\r\n\n', '\n\r\n', '\r\n\r\n']) {
    const meter = observeUsage();
    const stream = 'data: {"usage":\r\ndata: {"prompt_tokens":23,"completion_tokens":0}}' + boundary;
    for (const byte of Buffer.from(stream)) meter.push(Uint8Array.of(byte));
    assert.deepEqual(meter.result(), { input: 23, output: 0 }, JSON.stringify(boundary));
  }
  const partial = observeUsage();
  for (const byte of Buffer.from(frame.trimEnd() + '\r\n')) partial.push(Uint8Array.of(byte));
  assert.equal(partial.result(), undefined);
});

for (const [kind, data, expected, channel] of [
  ['valid', frame, { input: 23, output: 0 }, 'fixture'],
  ['missing', '', 'missing', 'fixture'],
  ['invalid', frame.replace('23', '-1'), 'invalid', 'fixture'],
  ['ambiguous', frame + frame, 'ambiguous', 'fixture'],
  ['Step Plan', progress + finished + trailer, { input: 23, output: 5 }, 'plan'],
  ['Step API', stepFrame(83, 1) + stepFrame(83, 3) + stepFrame(83, 150, 'stop'), { input: 83, output: 150 }, 'api'],
  ['incomplete Step', progress + stepFrame(null, 0, 'stop'), 'unsettled', 'plan'],
  ['conflicting Step', progress + stepFrame(24, 5, 'stop'), 'ambiguous', 'api'],
  ['custom', progress + finished, 'ambiguous', 'custom'],
] as const) test(`${kind} usage settles once before the SDK can end its turn at [DONE] even if upstream EOF is late`, async () => {
  const reports: unknown[] = [];
  let upstream!: ReadableStreamDefaultController<Uint8Array>;
  const body = data + 'data: [DONE]\n\n';
  const lease = await workerModelLease('step-5',
    () => ({ id: 'fake', channel, endpoint: 'https://fixture.invalid', key: 'fake' }),
    async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { upstream = controller; controller.enqueue(Buffer.from(body)); },
    })));
  const end = lease.begin({ taskId: 'a', caller: 'fixture', attemptId: 'b', worker: 'default', project: { mode: 'scratch' },
    continuation: false, message: 'test', publish() {}, progress() {}, signal: new AbortController().signal,
    current: () => true, modelUsage: (input, output) => reports.push({ input, output }),
    modelUsageGap: gap => reports.push(gap) });
  let closed = false;
  try {
    const response = await fetch(`${lease.model.baseUrl}/chat/completions`, { method: 'POST',
      headers: { authorization: `Bearer ${lease.model.token}` }, signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ model: 'step-5', stream: true, messages: [], tools: [] }) });
    const reader = response.body!.getReader();
    let received = '';
    while (!received.includes('[DONE]')) {
      const chunk = await reader.read();
      assert.ok(!chunk.done);
      received += Buffer.from(chunk.value).toString();
    }
    assert.deepEqual(reports, [expected]);
    upstream.close(); closed = true;
    assert.equal((await reader.read()).done, true);
    assert.equal(received, body);
    assert.equal(reports.length, 1);
  } finally {
    end();
    if (!closed) upstream?.close();
    await lease.close();
  }
});

test('absent, malformed, duplicate and incomplete usage never imply free requests', () => {
  for (const stream of ['', frame + frame, frame + 'data: {', frame.replace('23', '-1'),
    frame.replace('23', '"1"'), 'data: {"choices":[{"usage":{}}]}\n\n', frame + 'data: malformed\n\n']) {
    const meter = observeUsage();
    meter.push(Buffer.from(stream));
    assert.equal(meter.result(), undefined);
  }
});

test('one nonempty SDK choice report counts once, never from text or past the stream sentinel', () => {
  const usage = { prompt_tokens: 133, completion_tokens: 21, prompt_tokens_details: { cached_tokens: 100 } };
  const data = (event: object) => `data: ${JSON.stringify(event)}\n\n`;
  const choice = data({ usage: null, choices: [{ index: 0, usage, finish_reason: 'stop' }] });
  for (const tail of ['', 'data: [DONE]', 'data: [DONE]\r\n', `data: [DONE]\n\n${frame}`]) {
    const meter = observeUsage();
    for (const byte of Buffer.from(choice + tail)) meter.push(Uint8Array.of(byte));
    assert.deepEqual(meter.result(), { input: 133, output: 21 });
    assert.equal(meter.failure(), undefined);
  }
  for (const [stream, reason] of [
    [data({ choices: [{ delta: { content: choice } }] }), 'missing'],
    ['data: [DONE]\n\n' + choice, 'missing'],
    [data({ usage: { prompt_tokens: 0, completion_tokens: 0 } }), 'zero'],
    [data({ choices: [{ usage: { prompt_tokens: 43 } }] }), 'invalid'],
    [data({ choices: [{ usage }, {}] }), 'ambiguous'],
    [data({ usage, choices: [{ usage }] }), 'ambiguous'],
    [choice + frame, 'ambiguous'], [choice + 'data: {', 'invalid'],
    [data({ usage: { ...usage, completion_tokens: 1.2 } }), 'invalid'],
  ]) {
    const meter = observeUsage();
    meter.push(Buffer.from(stream));
    assert.equal(meter.result(), undefined);
    assert.equal(meter.failure(), reason);
  }
});
