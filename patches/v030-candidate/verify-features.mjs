import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isolatedEnvironment, RpcProcess } from '../../Desktop/electron/runtime.ts';
import { checkFeatures, featureModes } from './audit-evidence.mjs';

const repeated = 'fixture-repetition '.repeat(20);

// Drive the packaged CLI through the same transport as Desktop, with no provider credentials.
export async function verifyFeatures({ runtime, profile, parent }) {
  const results = {};
  for (const mode of featureModes) {
    const local = mode === 'local';
    const progress = mode === 'progress';
    const stops = mode === 'guard' || mode === 'json-guard';
    const root = join(profile, mode);
    const workspace = join(root, 'workspace');
    await mkdir(workspace, { recursive: true });
    await mkdir(join(root, 'plugins'));
    await writeFile(join(root, 'plugins/.stepcode-preinstalled'), '["steppage"]');
    await writeFile(join(workspace, 'probe.txt'), 'fixture-read-ok');
    if (progress) for (let i = 1; i <= 4; i++) await writeFile(join(workspace, `probe-${i}.txt`), `fixture-read-ok-${i}`);
    const settings = mode === 'guard' || progress ? '[tools]\nrepeat_reasoning_guard = true\n'
      : local ? '[tools]\ntool_search_mode = "local"\n' : '';
    await writeFile(join(root, 'config.toml'), `${settings}[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n`);
    const events = [];
    const notices = [];
    let calls = 0, failure, initialTools;
    const rpc = new RpcProcess(event => events.push(event));
    const model = createServer(async (req, res) => {
      try {
        assert.equal(req.url, '/v1/chat/completions');
        assert.equal(req.headers.authorization, 'Bearer fixture-only');
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const { tools, messages } = JSON.parse(raw);
        const names = tools.map(tool => tool.function.name);
        const turn = ++calls;
        if (JSON.stringify(messages).includes('repeated the same exposed reasoning')) notices.push(turn);
        assert.ok(turn <= (local ? 3 : 5), 'Unexpected additional model turn');
        assert.ok(names.includes('read_file'));
        if (turn === 1) {
          initialTools = names.length;
          assert.equal(names.includes('cron_list'), !local);
          assert.equal(names.includes('LocalToolSearch'), local);
          assert.equal(names.includes('DeferredToolCall'), local);
        }
        if (local && turn === 2) assert.match(JSON.stringify(messages), /Loaded: cron_list/);
        const delta = { role: 'assistant' };
        if (turn === (local ? 3 : 5)) delta.content = 'fixture-complete';
        else {
          // Alternate equivalent paths so the independent same-tool guard cannot decide this case.
          const path = progress ? `probe-${turn}.txt` : turn % 2 ? 'probe.txt' : './probe.txt';
          const [name, args] = !local ? ['read_file', { path }]
            : turn === 1 ? ['LocalToolSearch', { query: 'select:cron_list' }]
            : ['DeferredToolCall', { name: 'cron_list', input: {} }];
          if (!local) delta.reasoning_content = repeated;
          delta.tool_calls = [{ index: 0, id: `call-${turn}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }];
        }
        const data = { id: `fixture-${turn}`, object: 'chat.completion.chunk', model: 'fixture',
          choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] };
        res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`data: ${JSON.stringify(data)}\n\ndata: [DONE]\n\n`);
      } catch (error) { failure ??= error; res.writeHead(400).end(); }
    });
    await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve));
    try {
      const port = model.address().port;
      const config = join(root, 'models.json');
      // STEPCODE_CONFIG_PATH selects JSON settings instead of the ordinary TOML store.
      await writeFile(config, JSON.stringify({
        ...(mode === 'json-guard' ? { tools: { repeatReasoningGuard: true } } : {}),
        providers: { fixture: {
          baseUrl: `http://127.0.0.1:${port}/v1`, api: 'openai-completions', apiKey: 'fixture-only',
          models: [{ id: 'fixture', name: 'Fixture', reasoning: true, contextWindow: 65536, maxTokens: 2048 }],
        } },
      }));
      const guard = `import { Socket } from 'node:net';
        const connect = Socket.prototype.connect;
        Socket.prototype.connect = function (...args) {
          const opts = Array.isArray(args[0]) ? args[0][0] : args[0];
          if (opts?.host !== '127.0.0.1' || Number(opts.port) !== ${port}) throw new Error('Only the fixture model is available');
          return connect.apply(this, args);
        };`;
      rpc.start(join(runtime, 'node/node.exe'), join(runtime, 'step/dist/bundle/step.js'), workspace, {
        ...isolatedEnvironment(root, parent), USERPROFILE: root, HOME: root,
        ...(mode === 'json-guard' ? { STEPCODE_CONFIG_PATH: config } : {}),
        STEPCODE_DESKTOP_AUTH_PATH: join(root, 'auth.json'), STEPCODE_DESKTOP_AUTH_DATA: '{}',
        NODE_OPTIONS: `--import=data:text/javascript;base64,${Buffer.from(guard).toString('base64')}`,
      }, ['--no-skills', '--no-context-files', '--include-live-events', '--desktop-clarification',
        '--provider', 'fixture', '--model', 'fixture']);
      await rpc.request('get_state');
      await rpc.request('prompt', { message: local ? 'List scheduled jobs.' : 'Read the fixture four times.' });
      const deadline = Date.now() + 30000;
      const answered = new Set();
      while (!events.some(event => event.type === 'agent_settled')) {
        if (failure) throw failure;
        const request = events.find(event => event.type === 'extension_ui_request' && event.method === 'confirm' && !answered.has(event.id));
        if (request) {
          assert.match(request.title, /^Approve (read_file|LocalToolSearch|cron_list|DeferredToolCall) \[/);
          rpc.respond({ id: request.id, confirmed: true });
          answered.add(request.id);
        }
        assert.ok(Date.now() < deadline, `${mode} did not settle`);
        await delay(40);
      }
      if (failure) throw failure;
      const settled = events.find(event => event.type === 'agent_settled');
      const executed = events.filter(event => event.type === 'tool_execution_end' && event.executed !== false && !event.isError);
      const repeats = events.filter(event => event.type === 'message_end' && event.message?.role === 'assistant'
        && event.message.content.some(part => part.type === 'thinking' && part.thinking === repeated));
      assert.equal(repeats.length, local ? 0 : 4);
      if (!local) for (const [index, event] of executed.entries())
        assert.ok(JSON.stringify(event.result).includes(progress ? `fixture-read-ok-${index + 1}` : 'fixture-read-ok'));
      if (stops) assert.equal(settled.failure?.reason, 'repeated_reasoning_no_progress');
      else {
        assert.equal(settled.failure, undefined);
        assert.match(JSON.stringify((await rpc.request('get_messages')).messages.at(-1)), /fixture-complete/);
      }
      results[mode] = { calls, initialTools, notices, executed: executed.map(event => event.toolName),
        outcome: settled.failure?.reason ?? 'completed' };
      console.log(mode, results[mode]);
    } finally {
      model.closeAllConnections();
      model.close();
      await rpc.stop();
    }
  }
  checkFeatures(results);
  return results;
}
