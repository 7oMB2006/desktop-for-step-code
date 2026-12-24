import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { projectProviders, providerInfos, runtimeAuth, saveProviderAuth } from '../../Desktop/electron/custom-providers.ts';
import { RpcProcess, isolatedEnvironment } from '../../Desktop/electron/runtime.ts';
import { providerPresets } from '../../Desktop/src/provider-presets.ts';

export async function verifyModels({ desktop, upstream, node, bundle, parent, profile, prelude, tsx }) {
  const run = (...args) => execFileSync(process.execPath, args, {
    cwd: profile, env: { ...parent, TSX_TSCONFIG_PATH: join(desktop, 'tsconfig.json') },
    windowsHide: true, stdio: 'inherit', timeout: 120000,
  });
  const root = join(profile, 'managed');
  const workspace = join(profile, 'model workspace');
  const log = join(profile, 'requests.jsonl');
  await mkdir(join(root, 'plugins'), { recursive: true });
  await mkdir(workspace);
  await writeFile(join(workspace, 'proof.txt'), 'read-proof-42');
  await writeFile(join(root, 'plugins/.stepcode-preinstalled'), '["steppage"]');
  await writeFile(join(root, 'config.toml'), '[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
  await writeFile(log, '');
  const requests = async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  const preset = providerPresets.find(p => p.id === 'gemini-api');
  assert.equal(preset.api, 'openai-completions');
  assert.equal(preset.baseUrl, 'https://generativelanguage.googleapis.com/v1beta/openai');
  // Deliberately synthetic mappings, not a claim about Google's model catalog.
  const model = (id, mapping) => ({ id, name: id, reasoning: true, vision: false, contextWindow: 128000, maxTokens: 4096,
    thinkingLevels: Object.keys(mapping), thinkingControl: { source: 'manual', levels: Object.keys(mapping), mapping } });
  const auth = saveProviderAuth({}, { id: '', name: 'Fixture', api: preset.api, presetId: preset.id,
    baseUrl: preset.baseUrl, enabled: true, keyless: false,
    models: [model('fixture-a', { low: 'low', max: 'max', ultra: 'wire-ultra' }), model('fixture-b', { low: 'low', max: 'max' })],
  }, 'fixture-only-key');
  await projectProviders(root, auth);
  const provider = providerInfos(auth)[0].id;
  // CLI startup installs undici globals. Keep the fixture in place and fail closed below fetch.
  const offline = `import { Socket } from 'node:net';
    Socket.prototype.connect = function () { throw new Error('Network disabled for model verification'); };`;
  const mock = `${offline}
    import { appendFileSync, statSync } from 'node:fs';
    const log = ${JSON.stringify(log)};
    const fixtureFetch = async (input, init) => {
      const request = new Request(input, init);
      if (request.url !== '${preset.baseUrl}/chat/completions') {
        if (request.url.includes('/chat/completions')) throw new Error('Unexpected chat path: ' + new URL(request.url).pathname);
        return Response.json({ data: [] });
      }
      const body = await request.json();
      const first = statSync(log).size === 0;
      appendFileSync(log, JSON.stringify({
        authenticated: request.headers.get('authorization') === 'Bearer fixture-only-key',
        model: body.model, effort: body.reasoning_effort, system: body.messages[0].role,
        usage: body.stream_options?.include_usage, tools: body.tools?.some(t => t.function?.name === 'read_file'),
        unsupported: ['store', 'prompt_cache_key', 'prompt_cache_retention', 'max_completion_tokens'].filter(k => k in body),
        strict: body.tools?.some(t => 'strict' in t.function),
        calls: body.messages.flatMap(m => m.tool_calls ?? []),
        read: body.messages.some(m => m.role === 'tool' && m.tool_call_id === 'proof-call' && JSON.stringify(m.content).includes('read-proof-42')),
        signed: JSON.stringify(body).includes('proof-signature')
      }) + '\\n');
      const delta = first ? { tool_calls: [{ index: 0, id: 'proof-call', type: 'function',
        function: { name: 'read_file', arguments: JSON.stringify({ path: 'proof.txt' }) },
        extra_content: { google: { thought_signature: 'proof-signature' } } }] } : { content: 'OK' };
      const chunks = [{ choices: [{ index: 0, delta, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 11, completion_tokens: 8, total_tokens: 19,
          prompt_tokens_details: { cached_tokens: 2, cache_write_tokens: 1 }, completion_tokens_details: { reasoning_tokens: 3 } } }];
      const data = chunks.map(chunk => 'data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: body.model, ...chunk }) + '\\n\\n');
      return new Response(data.join('') + 'data: [DONE]\\n\\n', { headers: { 'content-type': 'text/event-stream' } });
    };
    Object.defineProperty(globalThis, 'fetch', { get: () => fixtureFetch, set() {} });`;
  const base = isolatedEnvironment(root, parent);
  const env = { ...base, STEPCODE_DISABLE_TELEMETRY: '1', STEPCODE_CONFIG_PATH: join(root, 'models.json'),
    STEPCODE_DESKTOP_AUTH_PATH: base.STEPCODE_AUTH_PATH, STEPCODE_DESKTOP_AUTH_DATA: JSON.stringify(runtimeAuth(auth)),
    NODE_OPTIONS: prelude(mock) };
  async function withSession(fn) {
    const events = [];
    const rpc = new RpcProcess(event => events.push(event));
    try {
      rpc.start(node, join(bundle, 'step.js'), workspace, env, ['--provider', provider, '--model', 'fixture-a', '--include-live-events']);
      await rpc.request('get_state');
      return await fn(rpc, async message => {
        const start = events.length;
        await rpc.request('prompt', { message });
        const deadline = Date.now() + 20000;
        while (!events.slice(start).some(e => e.type === 'agent_settled')) {
          assert.ok(Date.now() < deadline, 'Model turn did not settle');
          await delay(50);
        }
        assert.doesNotMatch(JSON.stringify(events), /fixture-only-key/);
        const failures = events.slice(start).filter(e => e.type === 'message_end' && e.message?.errorMessage);
        assert.deepEqual(failures.map(e => e.message.errorMessage), []);
      });
    } finally { await rpc.stop(); }
  }
  const sessionPath = await withSession(async (rpc, prompt) => {
    assert.deepEqual((await rpc.request('get_available_thinking_levels')).levels, ['low', 'max', 'ultra']);
    await rpc.request('set_thinking_level', { level: 'max' });
    assert.equal((await rpc.request('cycle_thinking_level')).level, 'ultra');
    assert.equal((await rpc.request('get_state')).thinkingLevel, 'ultra');
    await prompt('Read proof.txt');
    assert.equal((await requests()).length, 2);
    assert.deepEqual((await rpc.request('get_session_stats')).tokens, { input: 16, output: 16, cacheRead: 4, cacheWrite: 2, total: 38 });
    return (await rpc.request('get_state')).sessionFile;
  });
  assert.ok(sessionPath);
  await withSession(async (rpc, prompt) => {
    await rpc.request('switch_session', { sessionPath });
    assert.equal((await rpc.request('get_state')).thinkingLevel, 'ultra');
    await prompt('Continue on the same model.');
    await rpc.request('set_model', { provider, modelId: 'fixture-b' });
    assert.deepEqual((await rpc.request('get_available_thinking_levels')).levels, ['low', 'max']);
    await rpc.request('set_thinking_level', { level: 'ultra' });
    assert.equal((await rpc.request('get_state')).thinkingLevel, 'max');
    await prompt('Continue on the second model.');
  });
  const sent = await requests();
  assert.deepEqual(sent.map(r => [r.model, r.effort, r.signed]), [
    ['fixture-a', 'wire-ultra', false], ['fixture-a', 'wire-ultra', true],
    ['fixture-a', 'wire-ultra', true], ['fixture-b', 'max', false],
  ]);
  for (const r of sent) {
    assert.ok(r.authenticated && r.usage && r.tools && !r.strict);
    assert.equal(r.system, 'system');
    assert.deepEqual(r.unsupported, []);
  }
  for (const r of sent.slice(1)) {
    assert.ok(r.read, 'Tool result did not survive replay');
    assert.deepEqual(r.calls.map(c => c.id), ['proof-call']);
    assert.deepEqual(r.calls[0].extra_content, r.signed ? { google: { thought_signature: 'proof-signature' } } : undefined);
  }
  console.log('PASS Desktop model projection, effort cycle, signed tool replay, 38 tokens, process restart and model switch');
  run(prelude(offline), join(desktop, 'scripts/verify-official-provider-runtime.mjs'), upstream);
  run('--import', tsx, '--test', '--test-concurrency=1', '--test-reporter=spec',
    ...['model-selection', 'custom-providers', 'provider-presets', 'model-effort', 'model-catalog']
      .map(name => join(desktop, `tests/${name}.test.ts`)));
}
