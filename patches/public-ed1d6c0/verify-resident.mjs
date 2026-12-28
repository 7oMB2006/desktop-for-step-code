import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ResidentRuntime } from '../../Desktop/electron/resident-runtime.ts';
import { isolatedEnvironment } from '../../Desktop/electron/runtime.ts';
import { buildWindowsResidentJob } from '../../Desktop/scripts/build-windows-resident-job.mjs';
import { retainTestProfile } from '../../Desktop/scripts/test-profile.mjs';
import { startupBlocked } from '../../Desktop/src/runtime-startup.ts';

export async function stageResident(desktop, runtime) {
  const helper = join(runtime, 'windows-resident-job.exe');
  const verifier = join(runtime, 'windows-runtime-job.ps1');
  const windowsResidentJobSha256 = await buildWindowsResidentJob(helper);
  for (const file of ['runtime-compile-cache.mjs', 'desktop-sessions.mjs', 'desktop-remote.mjs',
    'desktop-web-search.mjs', 'windows-runtime-job.ps1']) {
    await cp(join(desktop, 'electron', file), join(runtime, file));
  }
  return { helper, verifier, windowsResidentJobSha256 };
}

export async function verifyResident({ desktop, runtime, node, bundle, profile, parent, prelude }, interactions) {
  const { helper, verifier } = await stageResident(desktop, runtime);
  const root = join(profile, 'resident');
  await mkdir(join(root, 'plugins'), { recursive: true });
  await writeFile(join(root, 'plugins/.stepcode-preinstalled'), '["steppage"]');
  await writeFile(join(root, 'config.toml'), `defaultProvider = "fixture"
defaultModel = "fixture"
permissionPreset = "ask"
[telemetry]
enabled = false
[mcp_servers.steppage__steppage]
enabled = false
`);
  const host = new ResidentRuntime(root, helper, verifier);
  const lanes = ['A', 'B'].map(name => ({
    name, token: randomBytes(32).toString('hex'), runtimeId: randomUUID(), revision: randomUUID(),
    cwd: join(profile, `resident ${name}`), events: [], calls: [], requests: [],
  }));
  let failure;
  const sse = (res, call, usage) => {
    const delta = call ? { tool_calls: [{ index: 0, type: 'function', id: call.id ?? randomUUID(),
      function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { role: 'assistant', content: 'ok' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: randomUUID(), object: 'chat.completion.chunk', model: usage ? 'fixture-response' : 'fixture', usage,
      choices: [{ index: 0, delta, finish_reason: call ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
  };
  const server = createServer(async (req, res) => {
    try {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      if (req.url === '/sessions') {
        const clients = interactions?.broker ? [...lanes, interactions.dedicated] : lanes;
        const lane = clients.find(l => req.headers.authorization === `Bearer ${l.token}`);
        assert.ok(lane);
        lane.calls.push(body.action);
        if (interactions?.broker) {
          const value = await interactions.broker(lane, body);
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
          return;
        }
        assert.ok(['list', 'web-search-status'].includes(body.action));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body.action === 'list' ? { name: `private-${lane.name}` } : { ready: false }));
        return;
      }
      assert.equal(req.url, '/v1/chat/completions');
      if (interactions && raw.includes('policy-dedicated'))
        return sse(res, await interactions.reply(interactions.dedicated, body), interactions.dedicated.usage);
      const parentLane = lanes.find(l => raw.includes(`policy-${l.name}`));
      const lane = parentLane ?? lanes.find(l => l.task && raw.includes(l.task));
      assert.ok(lane);
      const peer = lanes.find(l => l !== lane);
      assert.ok(!raw.includes(`policy-${peer.name}`) && !raw.includes(`private-${peer.name}`));
      assert.ok(lanes.every(l => !raw.includes(l.token)));
      if (interactions) return sse(res, await interactions.reply(lane, body), lane.usage);
      const tool = body.messages.at(-1).role !== 'tool';
      if (!parentLane) {
        assert.ok(!body.tools.some(t => ['desktop_sessions', 'subagent', 'workflow', 'agent_send',
          'cron_create', 'create_goal'].includes(t.function.name)));
        assert.ok(body.tools.some(t => t.function.name === 'write_file'));
        lane.childRequests.push(tool);
        if (!tool && lane.amend) assert.match(JSON.stringify(body.messages.at(-1)), /Workflow ACL blocked/);
        return sse(res, tool && { name: 'write_file', args: { path: lane.target, content: lane.task } });
      }
      assert.ok(body.tools.some(t => t.function.name === 'desktop_sessions'));
      assert.ok(!body.tools.some(t => t.function.name === 'search_web'));
      if (lane.task) {
        assert.ok(body.tools.some(t => t.function.name === 'workflow'));
        const script = `return await agent("${lane.task}", {toolProfile:"developer", writable:["allowed"]});`;
        return sse(res, tool && { name: 'workflow', args: { script } });
      }
      if (!tool) assert.ok(raw.includes(`private-${lane.name}`));
      lane.requests.push(tool);
      sse(res, tool && { name: 'desktop_sessions', args: {} });
    } catch (error) {
      failure ??= error;
      res.writeHead(400).end();
    }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const wait = async predicate => {
    for (let i = 0; i < 600; i++) {
      if (failure) throw failure;
      if (predicate()) return;
      await delay(50);
    }
    throw new Error('Timed out waiting for Desktop resident events');
  };
  try {
    const config = join(root, 'models.json');
    await writeFile(config, JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'fixture', providers: {
      fixture: { baseUrl: `${origin}/v1`, api: 'openai-completions', apiKey: 'fixture-only',
        models: [{ id: 'fixture', name: 'Fixture', contextWindow: 65536, maxTokens: 2048 }] },
    } }));
    const env = { ...isolatedEnvironment(root, parent), ...interactions?.usageEnv };
    for (const lane of lanes) {
      await mkdir(lane.cwd);
      const rpc = lane.rpc = host.create(event => {
        lane.events.push(event);
        if (event.type === 'desktop_hook_request') {
          const childWrite = event.phase === 'before-tool' && event.lane && event.toolName === 'write_file';
          const decision = childWrite && lane.amend
            ? { kind: 'amend', ticket: randomUUID(), changes: { path: 'outside.txt' }, requireConfirmation: true }
            : childWrite ? { kind: 'require-confirmation', ticket: randomUUID() }
              : event.phase === 'commit' ? { kind: 'continue' } : { kind: 'continue', ticket: randomUUID() };
          rpc.hookDecision(event.id, decision);
        }
        if (event.type === 'extension_ui_request' && event.method === 'confirm' && !event.desktopHook?.lane
          && !(interactions?.manualConfirmTool && event.title?.startsWith(`Approve ${interactions.manualConfirmTool} [`))) {
          rpc.respond({ id: event.id, confirmed: event.desktopHook?.source === 'local' });
        }
      });
      assert.equal(await rpc.openBound({
        node, entry: join(bundle, 'step.js'), cwd: lane.cwd, runtimeId: lane.runtimeId,
        systemPolicy: `policy-${lane.name}`, remote: false, subagentApproval: lane.name === 'A',
        env: { ...env, DFSC_CONFIGURATION_REVISION: lane.revision, DFSC_HOOK_BRIDGE_V1: '1',
          DFSC_WEB_SEARCH_ROUTING: '1', STEPCODE_DISABLE_TELEMETRY: '1',
          STEPCODE_DESKTOP_AUTH_PATH: env.STEPCODE_AUTH_PATH, STEPCODE_DESKTOP_AUTH_DATA: '{}',
          STEPCODE_CONFIG_PATH: config, DESKTOP_SESSION_URL: `${origin}/sessions`, DESKTOP_SESSION_TOKEN: lane.token,
          NODE_OPTIONS: prelude(`${interactions?.guard ?? ''}
            const send = globalThis.fetch;
            globalThis.fetch = async (input, init) => new URL(input.url ?? input).origin === '${origin}'
              ? send(input, init) : Response.json({data:[]});`) },
      }), true);
      assert.ok(rpc.isResident);
      const { sessionId, sessionFile, desktopStartup } = await rpc.request('get_state');
      lane.sessionId = sessionId;
      assert.equal(JSON.parse((await readFile(sessionFile, 'utf8')).split('\n')[0]).id, sessionId);
      assert.equal(desktopStartup.runtimeId, lane.runtimeId);
      assert.equal(desktopStartup.configurationRevision, lane.revision);
      const identity = { sessionId, startupEpoch: desktopStartup.startupEpoch };
      for (const action of ['bind', 'model']) await rpc.request('desktop_startup', { ...identity, action });
      await wait(() => lane.events.some(e => e.type === 'desktop_startup_changed' && !startupBlocked(e.startup)));
      for (const type of ['new_session', 'switch_session', 'fork', 'clone']) {
        await assert.rejects(rpc.request(type), /new runtime generation/);
      }
    }
    if (interactions) {
      return await interactions.run({ lanes, wait, origin, config, env });
    }
    const turn = async lane => {
      const start = lane.events.length;
      await lane.rpc.request('prompt', { message: 'List sessions' });
      await wait(() => lane.events.slice(start).some(e => e.type === 'agent_settled'));
      assert.deepEqual(lane.requests.splice(0), [true, false]);
      assert.deepEqual(lane.calls.splice(0), ['web-search-status', 'list']);
      assert.ok(!lane.events.some(e => e.type === 'extension_error'));
      assert.ok(lanes.every(l => !JSON.stringify(lane.events).includes(l.token)));
    };
    await Promise.all(lanes.map(turn));
    const workflow = async (lane, amend = false) => {
      await mkdir(join(lane.cwd, 'allowed'), { recursive: true });
      lane.task = `task-${randomUUID()}`;
      lane.target = `allowed/${lane.task}.txt`;
      lane.childRequests = [];
      lane.amend = amend;
      const start = lane.events.length;
      const events = () => lane.events.slice(start);
      const settled = () => events().some(e => e.type === 'agent_settled');
      const approval = () => events().find(e => e.type === 'extension_ui_request' && e.method === 'confirm' && e.desktopHook?.lane);
      const missing = file => assert.rejects(readFile(join(lane.cwd, file)), { code: 'ENOENT' });
      await lane.rpc.request('prompt', { message: `Run a workflow ${lane.task}`, desktopHookOrigin: 'local' });
      await wait(() => approval() || settled());
      const dialog = approval();
      if (lane.name === 'A' && !amend) {
        assert.ok(dialog, JSON.stringify(events().filter(e => e.type === 'tool_execution_end')
          .map(e => [e.toolName, e.result?.content?.[0]?.text?.slice(0, 280)])));
        assert.equal(dialog.desktopHook.source, 'workflow');
        assert.equal(dialog.desktopHook.parentSessionId, lane.sessionId);
        lanes[1].rpc.respond({ id: dialog.id, confirmed: true });
        await delay(100);
        await missing(lane.target);
        lane.rpc.respond({ id: dialog.id, confirmed: true });
        await wait(settled);
        assert.equal(await readFile(join(lane.cwd, lane.target), 'utf8'), lane.task);
      } else {
        assert.ok(!dialog);
        await missing(lane.target);
        await missing('outside.txt');
      }
      assert.deepEqual(lane.childRequests, [true, false]);
      assert.ok(events().some(e => e.type === 'desktop_hook_event' && e.event === 'workflow.nodeSettled'));
      lane.task = undefined;
      lane.calls.length = 0;
    };
    await Promise.all(lanes.map(lane => workflow(lane)));
    await workflow(lanes[0], true);
    console.log('Workflow: QuickJS, session-bound Ask, headless denial and amended path ACL passed');
    await lanes[0].rpc.stop();
    await turn(lanes[1]);
  } finally {
    try {
      await Promise.all(lanes.map(l => l.rpc?.stop()));
      await host.stopEmpty();
    } catch (error) {
      retainTestProfile(profile);
      throw error;
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }
  console.log('Desktop ResidentRuntime: per-lane policy, broker credentials, immutable binding and independent stop passed');
}
