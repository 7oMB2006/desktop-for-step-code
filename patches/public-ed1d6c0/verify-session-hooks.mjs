import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { RpcProcess, isolatedEnvironment } from '../../Desktop/electron/runtime.ts';
import { runtimeStartup, startupBlocked } from '../../Desktop/src/runtime-startup.ts';

export async function verifySessionHooks({ node, bundle, parent, profile, prelude }) {
  const a = join(profile, 'hooks first'), b = join(profile, 'hooks second');
  const temp = join(profile, 'hooks temp');
  await Promise.all([a, b, temp].map(dir => mkdir(dir)));
  const absent = file => assert.rejects(readFile(file), { code: 'ENOENT' });
  const events = [], requests = [], grants = new Map();
  let scenario, wire, held, failure, release, goalStarted;
  const model = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push(body);
    if (scenario === 'queued' && !release) await new Promise(resolve => { release = resolve; });
    const tool = scenario !== 'queued' && body.messages.at(-1).role !== 'tool';
    const delta = tool ? { tool_calls: [{ index: 0, type: 'function', id: `call-${requests.length}`,
      function: { name: wire.name, arguments: JSON.stringify(wire.input) } }] }
      : { role: 'assistant', content: 'done' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: randomUUID(), object: 'chat.completion.chunk', model: 'fixture',
      choices: [{ index: 0, delta, finish_reason: tool ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(done => model.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${model.address().port}`;
  const wait = async predicate => {
    const deadline = Date.now() + 15000;
    while (!predicate()) {
      if (failure) throw failure;
      if (Date.now() > deadline) throw new Error(`${scenario}: timeout: ${events.map(e => e.event ?? e.type).join(', ')}`);
      await delay(25);
    }
    if (failure) throw failure;
  };
  const request = (phase, name) => events.find(e =>
    e.type === 'desktop_hook_request' && e.phase === phase && e.toolName === name);
  const observation = name => events.find(e => e.type === 'desktop_hook_event' && e.event === name)?.payload;
  const handler = frame => {
    events.push(frame);
    if (frame.type === 'desktop_hook_ticket_cancel') grants.delete(frame.ticket);
    if (frame.type === 'extension_ui_request' && frame.method === 'confirm') {
      if (scenario === 'hold-dialog') { held = frame; return; }
      rpc.respond({ id: frame.id, confirmed: scenario !== 'deny' });
    }
    if (frame.type !== 'desktop_hook_request') return;
    assert.equal(frame.version, 1);
    assert.match(frame.candidateDigest, /^[0-9a-f]{64}$/);
    let decision = { kind: 'continue' };
    if (frame.phase === 'commit') {
      const grant = grants.get(frame.ticket);
      assert.ok(grant, 'unknown or reused ticket');
      for (const key of ['sessionId', 'runId', 'source', 'unattended', 'toolName', 'callId']) {
        assert.equal(frame[key], grant[key], key);
      }
      if (scenario === 'amend' && frame.callId) {
        assert.notEqual(frame.candidateDigest, grant.candidateDigest);
        assert.equal(frame.path, 'approved.txt');
      } else {
        assert.equal(frame.candidateDigest, grant.candidateDigest);
        assert.equal(frame.path, grant.path);
      }
      if (frame.callId && ['hold-commit', 'change-policy'].includes(scenario)) { held = frame; return; }
      grants.delete(frame.ticket);
      if (frame.callId && scenario === 'veto') decision = { kind: 'block' };
    } else if (frame.phase === 'before-prompt' && frame.source === 'goal' && goalStarted) {
      decision = { kind: 'block' };
    } else if ((frame.source === 'queue' && events.filter(e =>
      e.phase === 'before-prompt' && e.source === 'queue').length === 1) || scenario === 'block-prompt') {
      decision = { kind: 'block', rejected: true };
    } else if (frame.toolName === 'run_command' || frame.toolName === 'cron_list') {
      decision = { kind: 'block' };
    } else {
      const ticket = randomUUID();
      if (frame.phase === 'before-prompt' && frame.source === 'goal') goalStarted = true;
      grants.set(ticket, frame);
      decision = frame.toolName && ['amend', 'escape'].includes(scenario)
        ? { kind: 'amend', ticket, changes: { path: scenario === 'amend' ? 'approved.txt' : '../escape.txt' },
          requireConfirmation: true }
        : { kind: 'continue', ticket };
    }
    rpc.hookDecision(frame.id, decision);
  };
  let rpc;
  const runtimeId = randomUUID();
  const bind = async state => {
    const startup = runtimeStartup(state.desktopStartup, runtimeId, state.sessionId);
    assert.ok(startup && startupBlocked(startup));
    const identity = { sessionId: state.sessionId, startupEpoch: startup.startupEpoch };
    await rpc.request('desktop_startup', { action: 'bind', ...identity });
    await rpc.request('desktop_startup', { action: 'model', ...identity });
    await wait(() => events.some(e => e.type === 'desktop_startup_changed' &&
      e.startup.startupEpoch === identity.startupEpoch && !startupBlocked(e.startup)));
    return identity;
  };
  const start = async mode => {
    const root = join(profile, `hooks-${mode}`);
    await mkdir(join(root, 'plugins'), { recursive: true });
    await writeFile(join(root, 'plugins/.stepcode-preinstalled'), '["steppage"]');
    await writeFile(join(root, 'config.toml'), '[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
    const config = join(root, 'models.json');
    await writeFile(config, JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'fixture', providers: {
      fixture: { baseUrl: `${origin}/v1`, api: 'openai-completions', apiKey: 'fixture-only',
        models: [{ id: 'fixture', name: 'Fixture', contextWindow: 65536, maxTokens: 2048 }] },
    } }));
    const env = isolatedEnvironment(root, { ...parent, TEMP: temp, TMP: temp, TMPDIR: temp });
    events.length = 0;
    rpc = new RpcProcess(frame => {
      try { handler(frame); } catch (error) { failure ??= error; }
    });
    rpc.start(node, join(bundle, 'step.js'), a, { ...env, STEPCODE_DESKTOP_AUTH_PATH: env.STEPCODE_AUTH_PATH,
      ...(mode === 'local' && { DFSC_ASYNC_STARTUP_V1: '1', DFSC_RUNTIME_ID: runtimeId, DFSC_CONFIGURATION_REVISION: randomUUID() }),
      STEPCODE_DESKTOP_AUTH_DATA: '{}', STEPCODE_CONFIG_PATH: config, DFSC_HOOK_BRIDGE_V1: '1',
      STEPCODE_DISABLE_TELEMETRY: '1', NODE_OPTIONS: prelude(`const send = globalThis.fetch;
        globalThis.fetch = async (input, init) => new URL(input.url ?? input).origin === '${origin}'
          ? send(input, init) : Response.json({data:[]});`) },
    ['--provider', 'fixture', '--model', 'fixture', '--include-live-events', '--toolsearch-mode', mode]);
    const state = await rpc.request('get_state');
    assert.equal(events.find(e => e.type === 'desktop_hook_ready')?.version, 1);
    return state;
  };
  const begin = async (name, tool, extra) => {
    scenario = name;
    wire = tool ?? { name: 'write_file', input: { path: `${name}.txt`, content: name } };
    events.length = 0;
    held = undefined;
    await rpc.request('prompt', { message: `Fixture ${name}`, desktopHookOrigin: 'local', ...extra });
  };
  const settle = async () => {
    await wait(() => observation('run.settled') && events.some(e => e.type === 'agent_settled'));
    assert.ok(observation('run.started'));
    assert.equal(grants.size, 0, `${scenario}: outstanding tickets`);
  };
  const turn = async (...args) => { await begin(...args); await settle(); };
  try {
    const state = await start('off');
    assert.equal((await rpc.request('get_desktop_summary')).sessionId, state.sessionId);
    assert.equal((await rpc.request('get_desktop_clm')).total, 0);
    await assert.rejects(rpc.request('bash', { command: 'echo forbidden' }), /Direct Bash/);
    await assert.rejects(begin('block-prompt'), /blocked/);
    assert.equal(requests.length, 0);
    await turn('amend');
    assert.equal(request('before-tool', 'write_file')?.path, 'amend.txt');
    assert.equal(events.find(e => e.desktopHook)?.desktopHook.candidateDigest, request('commit', 'write_file')?.candidateDigest);
    assert.equal(observation('tool.finished')?.path, 'approved.txt');
    assert.equal(await readFile(join(a, 'approved.txt'), 'utf8'), 'amend');
    await absent(join(a, 'amend.txt'));
    for (const name of ['escape', 'deny', 'veto']) {
      await turn(name);
      assert.ok(request('before-tool', 'write_file'));
      assert.equal(Boolean(request('commit', 'write_file')), name === 'veto');
      assert.equal(observation('tool.finished')?.status, 'blocked');
      await absent(join(a, `${name}.txt`));
    }
    await absent(join(profile, 'escape.txt'));
    for (const embedded of [false, true]) {
      const command = 'echo fixture';
      await turn(embedded ? 'embedded' : 'command', embedded
        ? { name: 'write_file', input: { path: 'embedded.txt', content: 'no', then_run: command } }
        : { name: 'run_command', input: { command } });
      assert.ok(request('before-tool', 'run_command'));
      assert.ok(!request('commit', 'run_command') && !request('commit', 'write_file'));
      await absent(join(a, 'embedded.txt'));
    }
    for (const dialog of [true, false]) {
      await begin(dialog ? 'hold-dialog' : 'hold-commit');
      await wait(() => held);
      await rpc.request('abort');
      await wait(() => events.some(e => e.id === held.id &&
        e.type === (dialog ? 'desktop_hook_approval_cancel' : 'desktop_hook_cancel')));
      if (dialog) rpc.respond({ id: held.id, confirmed: true });
      else rpc.hookDecision(held.id, { kind: 'continue' });
      await settle();
      assert.equal(observation('run.settled').status, 'stopped');
      await absent(join(a, `${scenario}.txt`));
    }
    console.log('Hooks: prompt veto, amendment, containment, native denial, commit veto, command gates and late replies passed');
    await begin('change-policy');
    await wait(() => held);
    await rpc.request('prompt', { message: '/permissions approve-for-me' });
    await rpc.request('prompt', { message: '/permissions ask' });
    rpc.hookDecision(held.id, { kind: 'continue' });
    await settle();
    assert.equal(observation('tool.finished')?.status, 'blocked');
    await absent(join(a, 'change-policy.txt'));
    console.log('Hooks: returning to Ask does not restore a permit issued under the previous policy');
    const receipt = randomUUID();
    await begin('queued');
    await wait(() => release);
    for (const message of ['refused-queue-marker', 'approved-queue-marker']) {
      await rpc.request('prompt', { message, streamingBehavior: 'steer', desktopHookOrigin: 'queue',
        desktopHookQueueReceipt: message.startsWith('refused') ? receipt : randomUUID() });
    }
    assert.ok(!events.some(e => e.source === 'queue'));
    release();
    await settle();
    assert.deepEqual(events.filter(e => e.type === 'desktop_hook_queue_rejected').map(e => e.receipt), [receipt]);
    assert.doesNotMatch(JSON.stringify(requests), /refused-queue-marker/);
    assert.match(JSON.stringify(requests.at(-1)), /approved-queue-marker/);
    console.log('Hooks: queue acknowledgment, dequeue veto, receipt and sibling admission passed');
    const { sessionFile } = await rpc.request('get_state');
    await rpc.request('new_session');
    const entries = (await readFile(sessionFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const revision = (id, text) => ({ type: 'custom', id, parentId: entries.at(-1).id,
      timestamp: new Date().toISOString(), customType: 'step-live-context',
      data: { revision: 1, messages: [{ role: 'user', content: text, timestamp: Date.now() }] } });
    await appendFile(sessionFile, [revision('feed0001', 'hidden'), revision('feed0002', 'visible')]
      .map(entry => JSON.stringify(entry) + '\n').join(''));
    await rpc.request('switch_session', { sessionPath: sessionFile, cwdOverride: b });
    const clm = await rpc.request('get_desktop_clm', { entryId: 'feed0002' });
    assert.equal(clm.total, 1);
    assert.match(clm.selected.blocks[0].text, /visible/);
    for (const entryId of ['feed0001', 'bogus', '']) {
      await assert.rejects(rpc.request('get_desktop_clm', { entryId }), /active branch/);
    }
    await turn('restored', undefined, { desktopHookOrigin: 'remote' });
    assert.equal(request('before-tool', 'write_file')?.source, 'remote');
    assert.equal(await readFile(join(b, 'restored.txt'), 'utf8'), 'restored');
    await absent(join(a, 'restored.txt'));
    console.log('Hooks: active CLM branch, remote source and restored workspace passed');
    await rpc.stop();
    const unbound = await start('local');
    await assert.rejects(rpc.request('prompt', { message: 'before bind' }), /STARTUP_NOT_READY/);
    assert.ok(!request('before-prompt'));
    const old = await bind(unbound);
    await turn('deferred', { name: 'DeferredToolCall', input: { name: 'cron_list', input: {} } });
    assert.ok(request('before-tool', 'cron_list'));
    assert.ok(!request('before-tool', 'DeferredToolCall'));
    assert.equal(observation('tool.finished')?.status, 'blocked');
    console.log('Hooks: progressive loading gates the resolved target passed');
    const token = randomUUID();
    await turn('goal', { name: 'update_goal', input: { status: 'complete' } },
      { message: '/goal start Finish the fixture', desktopHookGoalApproval: token });
    assert.equal(request('before-tool', 'update_goal')?.source, 'goal');
    assert.equal(events.find(e => e.desktopHook)?.desktopHook.localGoalApproval, token);
    assert.equal(observation('goal.settled')?.status, 'complete');
    assert.ok(!JSON.stringify(events.filter(e => e.type.startsWith('desktop_hook_'))).includes(token));
    await rpc.request('new_session');
    await assert.rejects(rpc.request('desktop_startup', { action: 'bind', ...old }), /STARTUP_NOT_READY/);
    await bind(await rpc.request('get_state'));
    goalStarted = false;
    await turn('remote-goal', { name: 'update_goal', input: { status: 'complete' } },
      { message: '/goal start Remote fixture', desktopHookOrigin: 'remote', desktopHookGoalApproval: token });
    assert.equal(events.find(e => e.type === 'tool_execution_end')?.notExecuted?.by, 'no_approver');
    assert.ok(!events.some(e => e.desktopHook) && !request('commit', 'update_goal'));
    console.log('Hooks: local Goal approval, private token and remote denial passed');
  } catch (error) {
    console.error(scenario, events.filter(e => ['tool_execution_end', 'desktop_hook_request', 'extension_ui_request'].includes(e.type))
      .map(e => [e.type, e.phase, e.toolName, e.notExecuted, e.result?.content?.[0]?.text?.slice(0, 200)]));
    throw failure ?? error;
  } finally {
    release?.();
    model.closeAllConnections();
    model.close();
    await rpc?.stop();
  }
}
