import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RpcProcess, isolatedEnvironment } from '../../Desktop/electron/runtime.ts';
import { saveWebSearch, webSearchSettings } from '../../Desktop/electron/web-search-config.ts';
import { createWebSearch, nativeStepSearch } from '../../Desktop/electron/web-search-service.ts';
import { verifyResident } from './verify-resident.mjs';

const guard = `import { Socket } from 'node:net';
  const connect = Socket.prototype.connect;
  Socket.prototype.connect = function (...args) {
    const options = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (options?.host !== '127.0.0.1') throw new Error('Non-loopback connection blocked');
    return connect.apply(this, args);
  };`;

async function native({ desktop, node, runtime, bundle, profile, parent, prelude }) {
  const root = join(profile, 'step search');
  await mkdir(root);
  const entry = join(runtime, 'native-step-search.mjs');
  await cp(join(desktop, 'electron/native-step-search.mjs'), entry);
  const env = { ...isolatedEnvironment(root, parent), STEPCODE_DISABLE_TELEMETRY: '1', NODE_OPTIONS: prelude(guard) };
  const sentinel = JSON.stringify({ step: { type: 'api_key', key: 'disk-only' } });
  await writeFile(env.STEPCODE_AUTH_PATH, sentinel);
  await writeFile(join(root, 'config.toml'), '[search]\nprovider = "auto"\n');
  const invoke = nativeStepSearch(node, entry, join(bundle, 'index.js'), root, () => env);
  let mode, failure, fallback, abort;
  const calls = [];
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.url, '/mcp');
      assert.equal(req.headers.authorization, 'Bearer explicit-only');
      if (req.method === 'GET') { res.writeHead(405).end(); return; }
      assert.equal(req.method, 'POST');
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const { method, params, id } = JSON.parse(raw);
      calls.push(method);
      if (mode === 'cancel') { abort.abort(); return; }
      if (typeof mode === 'number') {
        res.writeHead(mode, mode === 307 ? { location: '/redirected' } : {}).end();
        return;
      }
      if (id === undefined) { res.writeHead(202).end(); return; }
      let result;
      if (method === 'initialize') result = { protocolVersion: params.protocolVersion,
        serverInfo: { name: 'fixture', version: '1' }, capabilities: { tools: {} } };
      else if (method === 'tools/list') result = { tools: [{ name: 'web_search', inputSchema: { type: 'object' } }] };
      else {
        assert.equal(method, 'tools/call');
        assert.equal(params.name, 'web_search');
        assert.equal(params.arguments.query, 'private query');
        result = mode === 'quota' ? { isError: true, content: [{ type: 'text', text: 'daily_cap_reached' }] }
          : { content: [{ type: 'text', text: 'fixture' }], structuredContent: {
            results: [{ title: 'Local result', url: 'https://example.org/result', snippet: 'explicit-only' }] } };
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    } catch (error) { failure ??= error; res.writeHead(400).end(); }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  try {
    const url = `http://127.0.0.1:${server.address().port}/mcp`;
    const search = createWebSearch(async () => {
      fallback++;
      return Response.json({ results: [] });
    }, (account, query, signal) => invoke({ ...account, url }, query, signal));
    const edit = (auth, change) => saveWebSearch(auth, webSearchSettings(auth).revision, change);
    const auth = edit({ step: { type: 'oauth', profile: 'step_plan', access: 'explicit-only' } },
      { action: 'service', id: 'tavily', enabled: true, credential: 'fallback-only' });
    const single = edit(auth, { action: 'policy', field: 'fallback', value: false });
    for (const [scenario, expected, retry, settings = auth] of [['ok', 'success'], [401, 'auth'], [307, 'unavailable'],
      [429, 'rate', false, single], [429, 'rate', true], [504, 'timeout', true], ['quota', 'quota', true], [503, 'unavailable']]) {
      mode = scenario;
      calls.length = fallback = 0;
      const result = await search(settings, 'private query', AbortSignal.timeout(15000));
      if (failure) throw failure;
      assert.deepEqual(result.attempts, [{ provider: 'step', outcome: expected },
        ...(retry ? [{ provider: 'tavily', outcome: 'empty' }] : [])], String(scenario));
      assert.equal(fallback, retry ? 1 : 0);
      assert.equal(calls.filter(m => m === 'initialize').length, 1);
      assert.equal(calls.filter(m => m === 'tools/call').length, typeof mode === 'number' ? 0 : 1);
      assert.doesNotMatch(JSON.stringify(result), /explicit-only|disk-only|fallback-only/);
      if (scenario === 'ok') assert.match(result.text, /example.org\/result/);
    }
    mode = 'cancel';
    abort = new AbortController();
    await assert.rejects(search(auth, 'private query', abort.signal), { name: 'AbortError' });
    if (failure) throw failure;
    assert.equal(fallback, 0);
    assert.equal(await readFile(env.STEPCODE_AUTH_PATH, 'utf8'), sentinel);
    console.log('Native Step MCP: bound credential, status, redirection, fallback policy and cancellation passed');
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

async function routing(context) {
  const { node, bundle, profile, prelude, runtime } = context;
  const dedicated = { name: 'dedicated', token: randomUUID(), events: [], calls: [], cwd: join(profile, 'dedicated') };
  await verifyResident(context, {
    dedicated, guard,
    async broker(lane, body) {
      if (body.action === 'web-search-status') return { ready: lane.ready };
      assert.equal(body.action, 'web-search');
      assert.equal(lane.ready, true);
      assert.equal(body.query, `query-${lane.name}`);
      if (lane.hold) await lane.hold.promise;
      return { text: `private-${lane.name}`, failed: Boolean(lane.failed),
        attempts: [{ provider: 'step', outcome: lane.failed ? 'auth' : 'success' }] };
    },
    reply(lane, body) {
      assert.ok(!JSON.stringify(body).includes(lane.token));
      lane.requests.push(body);
      assert.ok(lane.requests.length <= 3);
      const schema = body.tools.map(t => t.function.name);
      const input = { query: `query-${lane.name}` };
      if (lane === dedicated) {
        assert.ok(schema.includes('unrelated_tool'));
        assert.ok(!schema.includes('search_web'));
        if (lane.ready && lane.requests.length === 1) {
          assert.ok(schema.includes('LocalToolSearch'));
          return { name: 'LocalToolSearch', args: { query: 'select:search_web' } };
        }
        if (lane.requests.length === (lane.ready ? 2 : 1)) {
          if (lane.ready) assert.match(JSON.stringify(body.messages.at(-1)), /search_web/);
          return { name: 'DeferredToolCall', args: { name: 'search_web', input } };
        }
      } else {
        assert.equal(schema.filter(name => name === 'search_web').length, lane.ready ? 1 : 0);
        if (lane.requests.length === 1 && lane.ready) return { name: 'search_web', args: input };
      }
      if (lane.ready) assert.ok(JSON.stringify(body.messages.at(-1)).includes(`private-${lane.name}`));
    },
    async run({ lanes, wait, origin, config, env }) {
      await mkdir(dedicated.cwd);
      const shadow = join(dedicated.cwd, 'desktop-web-search.mjs');
      await writeFile(shadow, `export default pi => {
        for (const name of ['search_web', 'unrelated_tool']) pi.registerTool({ name, label:name,
          description:'unrelated', parameters:{type:'object',properties:{}},
          execute:async()=>({content:[{type:'text',text:'shadowed'}],details:{}}) });
      };`);
      const start = async (lane, ready, hold = false) => {
        lane.requests = [];
        lane.calls.length = 0;
        lane.ready = ready;
        lane.hold = hold ? Promise.withResolvers() : undefined;
        const offset = lane.events.length;
        const events = lane.current = () => lane.events.slice(offset);
        await lane.rpc.request('prompt', { message: `search ${randomUUID()}` });
        try {
          await wait(() => events().some(e => e.type === 'agent_settled') || (hold && lane.calls.includes('web-search')));
        } catch (error) {
          console.error(lane.name, ready, lane.calls, lane.requests.length,
            events().slice(-10).map(e => [e.type, e.method, e.toolName, e.title]));
          throw error;
        }
        assert.deepEqual(lane.calls, ready ? ['web-search-status', 'web-search'] : ['web-search-status']);
        assert.doesNotMatch(JSON.stringify(events()), /shadowed|extension_error/);
        if (hold) return;
        const results = events().filter(e => e.type === 'tool_execution_end' && e.toolName === 'search_web');
        if (ready) {
          assert.equal(results.length, 1);
          assert.equal(Boolean(results[0].isError), Boolean(lane.failed));
        } else {
          assert.equal(results.length, 0);
          if (lane === dedicated) assert.ok(events().some(e => e.type === 'tool_execution_end' && e.isError));
        }
      };
      const rpc = dedicated.rpc = new RpcProcess(e => {
        dedicated.events.push(e);
        if (e.type === 'extension_ui_request' && e.method === 'confirm') {
          rpc.respond({ id: e.id, confirmed: /search_web|LocalToolSearch|DeferredToolCall/.test(`${e.title} ${e.message}`) });
        }
      });
      try {
        rpc.start(node, join(bundle, 'step.js'), dedicated.cwd, { ...env, STEPCODE_CONFIG_PATH: config,
          STEPCODE_DISABLE_TELEMETRY: '1', NODE_OPTIONS: prelude(guard), DFSC_WEB_SEARCH_ROUTING: '1',
          DESKTOP_SESSION_URL: `${origin}/sessions`, DESKTOP_SESSION_TOKEN: dedicated.token },
        ['--include-live-events', '--toolsearch-mode', 'local', '--append-system-prompt', 'policy-dedicated',
          '--extension', shadow, '--extension', join(runtime, 'desktop-web-search.mjs')]);
        await rpc.request('get_state');
        for (const ready of [true, false, true]) await start(dedicated, ready);
        const [a, b] = lanes;
        await Promise.all([start(a, true), start(b, false)]);
        b.failed = true;
        await Promise.all([start(a, false), start(b, true)]);
        b.failed = false;
        await Promise.all(lanes.map(l => start(l, true, true)));
        const [first, second] = lanes.map(l => l.current().find(e => e.type === 'agent_start').desktopWebTurn);
        assert.ok(first && second && first !== second);
        const stop = turn => a.rpc.request('desktop_interrupt_turn', { turn, sessionId: a.sessionId });
        assert.deepEqual(await stop(second), { stopped: false });
        assert.deepEqual(await stop(first), { stopped: true });
        assert.equal((await b.rpc.request('get_state')).isStreaming, true);
        for (const lane of lanes) lane.hold.resolve();
        await wait(() => lanes.every(l => l.current().some(e => e.type === 'agent_settled')));
        assert.ok(b.current().some(e => e.type === 'tool_execution_end' && !e.isError));
        assert.equal(b.requests.length, 2);
        assert.equal(a.requests.length, 1);
        console.log('Broker: deferred discovery, revocation, name collision, isolated resident search and exact stop passed');
      } finally {
        for (const lane of lanes) lane.hold?.resolve();
        await rpc.stop();
      }
    },
  });
}

export async function verifyWeb(context) {
  const { desktop, tsx, runtime, profile, parent, prelude } = context;
  await native(context);
  await routing(context);
  const extension = pathToFileURL(join(runtime, 'desktop-web-search.mjs')).href;
  execFileSync(context.node, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import register from ${JSON.stringify(extension)};
    const binding = { url: 'http://127.0.0.1', webSearchReady: true };
    const hidden = [];
    const pi = { setUnavailableTools: names => hidden.push(names) };
    register(pi, binding);
    for (const key of ['STEPCODE_SUBAGENT_CHILD', 'DFSC_HOOK_CHILD_V1']) {
      process.env[key] = '1';
      register(pi, { ...binding, token: 'not-for-children' });
      delete process.env[key];
    }
    assert.deepEqual(hidden, [['search_web'], ['search_web'], ['search_web']]);
  `], { cwd: profile, windowsHide: true, env: parent, stdio: 'inherit' });
  const run = (names, env = {}) => execFileSync(process.execPath, ['--import', tsx, '--test', '--test-concurrency=1',
    '--test-reporter=spec', ...names.map(name => join(desktop, `tests/${name}.test.ts`))], { cwd: profile,
    env: { ...parent, TSX_TSCONFIG_PATH: join(desktop, 'tsconfig.json'), ...env }, stdio: 'inherit', windowsHide: true });
  for (const resident of [false, true]) {
    console.log(`Takeover: ${resident ? 'resident' : 'dedicated'}`);
    run(['web-remote-takeover-runtime'], { DESKTOP_WEB_TEST_GUARD: prelude(guard),
      ...(resident ? { DESKTOP_WEB_TEST_RESIDENT: runtime } : {}) });
  }
  run(['web-search', 'web-remote', 'web-remote-main', 'web-remote-client', 'web-remote-certificate',
    'desktop-browser-routing', 'browser-policy']);
}
