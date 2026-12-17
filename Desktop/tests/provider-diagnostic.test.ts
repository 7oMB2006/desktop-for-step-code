import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { testProvider } from '../electron/provider-diagnostic';
import { providerList, saveProviderAuth } from '../electron/custom-providers';
import type { CustomProvider } from '../src/contracts';

const provider = (baseUrl: string): CustomProvider => ({
  id: '', name: 'Fixture', baseUrl, api: 'openai-completions', enabled: true, keyless: false,
  models: [{ id: 'test-model', name: 'Test', reasoning: false, vision: false, contextWindow: 128000, maxTokens: 16384 }],
});
test('isolated diagnostics validate actual protocol replies, use literal keys and never expose response secrets', async () => {
  let status = 200;
  let malformed = false;
  let oversize = false;
  let redirect = false;
  let requests = 0;
  let expectedKey: string | undefined = '!literal$VALUE';
  const seen: Record<string, any>[] = [];
  const server = createServer(async (req, res) => {
    requests++;
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    seen.push(body);
    assert.equal(body.stream, false);
    assert.equal(body.model, 'test-model');
    assert.equal(req.headers.authorization ?? req.headers['x-api-key'], expectedKey ? (req.url?.endsWith('/messages') ? expectedKey : `Bearer ${expectedKey}`) : undefined);
    if (redirect) { res.writeHead(302, { location: '/target' }); res.end(); return; }
    res.writeHead(status, { 'content-type': 'application/json', 'set-cookie': 'private-cookie' });
    if (status !== 200) { res.end(JSON.stringify({ error: { message: `key=${expectedKey}; private-error` } })); return; }
    if (oversize) { res.end('x'.repeat(1024 * 1024 + 1)); return; }
    if (malformed) { res.end(JSON.stringify({ choices: [], error: null, private: expectedKey })); return; }
    const text = `${expectedKey ?? ''} private-output`;
    res.end(JSON.stringify(req.url?.endsWith('/responses')
      ? { object: 'response', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }] }
      : req.url?.endsWith('/messages')
        ? { type: 'message', role: 'assistant', content: [{ type: 'text', text }] }
        : { choices: [{ message: { role: 'assistant', content: text } }] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const p = provider(`http://127.0.0.1:${address.port}/v1`);
  try {
    const auth = saveProviderAuth({}, p, expectedKey);
    const saved = providerList(auth)[0];
    const original = JSON.stringify(auth);
    for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages'] as const) {
      const result = await testProvider(auth, { ...saved, api }, 'test-model', undefined);
      assert.equal(result.ok, true);
      assert.equal(result.status, 200);
      assert.ok(result.elapsedMs >= 0);
      assert.equal(result.api, api);
      for (const secret of [expectedKey!, 'private-output', 'private-cookie']) assert.equal(JSON.stringify(result).includes(secret), false);
    }
    assert.equal(seen[1].store, false);
    assert.equal(seen[1].max_output_tokens, 256);
    assert.equal(seen[2].max_tokens, 256);
    expectedKey = 'replacement';
    assert.equal((await testProvider(auth, saved, 'test-model', expectedKey)).ok, true);
    expectedKey = undefined;
    assert.equal((await testProvider({}, { ...p, keyless: true }, 'test-model', undefined)).ok, true);
    expectedKey = '!literal$VALUE';
    for (const [code, outcome] of [[401, 'authentication'], [403, 'authentication'], [404, 'not-found'], [429, 'rate-limit'], [500, 'http-error']] as const) {
      status = code;
      const result = await testProvider({}, p, 'test-model', expectedKey);
      assert.equal(result.outcome, outcome);
      assert.equal(result.ok, false);
      assert.equal(JSON.stringify(result).includes('private-error'), false);
    }
    status = 200; malformed = true;
    assert.equal((await testProvider({}, p, 'test-model', expectedKey)).outcome, 'invalid-response');
    malformed = false; oversize = true;
    assert.equal((await testProvider({}, p, 'test-model', expectedKey)).outcome, 'invalid-response');
    oversize = false; redirect = true;
    const before = requests;
    assert.equal((await testProvider({}, p, 'test-model', expectedKey)).outcome, 'network');
    assert.equal(requests, before + 1, 'redirect is not followed and test never retries');
    assert.equal(JSON.stringify(auth), original, 'testing does not save configuration');
    const count = requests;
    for (const invalid of [{ ...p, baseUrl: 'file:///C:/secret' }, { ...p, baseUrl: 'https://key@example.test' }, { ...p, baseUrl: `${p.baseUrl}?key=secret` }]) {
      assert.equal((await testProvider({}, invalid, 'test-model', expectedKey)).outcome, 'invalid-config');
    }
    assert.equal((await testProvider({}, p, 'unknown', expectedKey)).outcome, 'invalid-config');
    assert.equal((await testProvider({}, p, 'test-model', undefined)).outcome, 'invalid-config');
    assert.equal(requests, count);
    const cancelled = new AbortController();
    cancelled.abort();
    assert.equal((await testProvider({}, p, 'test-model', expectedKey, cancelled.signal)).outcome, 'cancelled');
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('OpenCode Go diagnostics use a fresh session on official Go routes only', async () => {
  const ids = new Set<string>();
  for (const [baseUrl, api, route, reply] of [
    ['https://opencode.ai/inference/go/openai/v1', 'openai-completions', 'chat/completions',
      { choices: [{ message: { role: 'assistant', content: 'OK' } }] }],
    ['https://opencode.ai/zen/go/v1/', 'openai-completions', 'chat/completions',
      { choices: [{ message: { role: 'assistant', content: 'OK' } }] }],
    ['https://opencode.ai/inference/go/openai/v1', 'openai-responses', 'responses',
      { object: 'response', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }] }],
    ['https://opencode.ai/inference/go/anthropic/v1', 'anthropic-messages', 'messages',
      { type: 'message', role: 'assistant', content: [{ type: 'text', text: 'OK' }] }],
  ] as const) {
    const result = await testProvider({}, { ...provider(baseUrl), api }, 'test-model', 'fixture-key', undefined, async (url, init) => {
      assert.equal(url, `${baseUrl.replace(/\/$/, '')}/${route}`);
      const headers = new Headers(init.headers);
      const id = headers.get('x-opencode-session');
      if (!id) return Response.json({ error: { type: 'MissingSessionID' } }, { status: 400 });
      assert.ok(!ids.has(id));
      ids.add(id);
      assert.equal(headers.get('user-agent'), 'Desktop-for-Step-Code');
      assert.equal(headers.get('authorization'), api === 'anthropic-messages' ? null : 'Bearer fixture-key');
      assert.equal(headers.get('x-api-key'), api === 'anthropic-messages' ? 'fixture-key' : null);
      return Response.json(reply);
    });
    assert.equal(result.outcome, 'reply');
    for (const id of ids) assert.ok(!JSON.stringify(result).includes(id));
  }

  for (const baseUrl of [
    'https://opencode.ai/inference/openai/v1',
    'https://opencode.ai/inference/go-extra/openai/v1',
    'https://opencode.ai.example.test/inference/go/openai/v1',
    'https://relay.example.test/zen/go/v1',
    'http://opencode.ai/zen/go/v1',
  ]) {
    const result = await testProvider({}, provider(baseUrl), 'test-model', 'fixture-key', undefined, async (_url, init) => {
      const headers = new Headers(init.headers);
      assert.equal(headers.has('x-opencode-session'), false);
      assert.equal(headers.has('user-agent'), false);
      return Response.json({ choices: [{ message: { role: 'assistant', content: 'OK' } }] });
    });
    assert.equal(result.outcome, 'reply');
  }
});
