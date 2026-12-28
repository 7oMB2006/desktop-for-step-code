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

test('absent, malformed, duplicate and incomplete usage never imply free requests', () => {
  for (const stream of ['', frame + frame, frame + 'data: {', frame.replace('23', '-1'),
    frame.replace('23', '"1"'), 'data: {"choices":[{"usage":{}}]}\n\n', frame + 'data: malformed\n\n']) {
    const meter = observeUsage();
    meter.push(Buffer.from(stream));
    assert.equal(meter.result(), undefined);
  }
});
