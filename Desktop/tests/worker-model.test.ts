import assert from 'node:assert/strict';
import test from 'node:test';
import { observeUsage, workerModelLease } from '../electron/worker-model';
import { searchWorkerText } from '../electron/worker-read';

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
