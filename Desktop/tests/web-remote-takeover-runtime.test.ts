import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import test from 'node:test';
import { isolatedEnvironment, RpcProcess } from '../electron/runtime';
import { ResidentRuntime } from '../electron/resident-runtime';
import { mkdtemp, removeTestProfile, retainTestProfile } from '../scripts/test-profile.mjs';
import { webRemoteDecision } from '../electron/web-remote-decisions';
import { permissionFromStatus } from '../electron/permission-status';
import type { SessionRuntime, WorkerTransport } from '../electron/session-runtimes';
import type { RuntimeEvent, UIRequest } from '../src/contracts';
import type { RuntimeStartup } from '../src/runtime-startup';
import { runtimeContextReminder } from './runtime-fixture-input';

test('native Web takeover answers a pending question and stops only the exact current turn', { timeout: 60000 }, async () => {
  const residentRoot = process.env.DESKTOP_WEB_TEST_RESIDENT;
  if (residentRoot) assert.ok(process.platform === 'win32' && isAbsolute(residentRoot), 'Expected an absolute staged Windows resident runtime');
  const root = await mkdtemp(join(tmpdir(), 'desktop-web-takeover-'));
  const workspace = join(root, 'workspace'); await mkdir(workspace);
  let stream: ServerResponse | undefined;
  const chunk = (delta: object, finish_reason: string | null = null) =>
    `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'fixture',
      choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  let questionMode = false;
  let questionResult = '';
  let calls = 0;
  const args = { questions: [{ id: 'scope', label: 'Scope', question: 'Choose a scope',
    options: [{ label: 'Tests', value: 'tests' }, { label: 'Both', value: 'both' }], allow_freeform: false }] };
  const provider = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') { response.writeHead(404).end(); return; }
    const parts = [];
    for await (const part of request) parts.push(part);
    const payload = JSON.parse(Buffer.concat(parts).toString());
    if (questionMode) {
      const current = payload.messages.slice(payload.messages.findLastIndex((m: { role: string }) =>
        m.role === 'user' && !runtimeContextReminder(m)) + 1);
      const result = current.find((m: { role: string }) => m.role === 'tool');
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (result) {
        questionResult = JSON.stringify(result.content);
        response.end(chunk({ role: 'assistant', content: 'Question received.' }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
      } else {
        response.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `web-question-${++calls}`,
          type: 'function', function: { name: 'clarify_user', arguments: JSON.stringify(args) } }] }, 'tool_calls') + 'data: [DONE]\n\n');
      }
      return;
    }
    stream = response;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(chunk({ role: 'assistant', content: 'Streaming.' }));
    response.once('close', () => { if (stream === response) stream = undefined; });
  });
  const events: (Partial<Omit<UIRequest, 'type'>> & { type: string; desktopWebTurn?: string })[] = [];
  const receive = (event: RuntimeEvent) => { events.push(event); };
  const resident = residentRoot ? new ResidentRuntime(root, join(residentRoot, 'windows-resident-job.exe'),
    join(residentRoot, 'windows-runtime-job.ps1')) : undefined;
  const rpc: WorkerTransport = resident?.create(receive) ?? new RpcProcess(receive);
  const count = (type: string) => events.filter(event => event.type === type).length;
  const requests = () => events.filter(event => event.type === 'extension_ui_request'
    && event.method === 'input' && event.title?.startsWith('Desktop clarification\n')) as UIRequest[];
  const permissions = () => events.filter(event => event.type === 'extension_ui_request'
    && event.method === 'confirm' && event.title?.startsWith('Approve clarify_user [')) as UIRequest[];
  const wait = async (condition: () => boolean | Promise<boolean>, label: string) => {
    const deadline = Date.now() + 12000;
    do {
      if (await condition()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (Date.now() < deadline);
    assert.fail(`${label}; calls=${calls}; result=${questionResult}; events=${JSON.stringify(events.slice(-8))}`);
  };
  try {
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
    // The fixture must not provision StepPage; first-run provisioning requires a dedicated CLI.
    await mkdir(join(root, 'plugins'));
    await writeFile(join(root, 'plugins', '.stepcode-preinstalled'), '["steppage"]');
    await writeFile(join(root, 'config.toml'), [
      'defaultProvider = "fixture"', 'defaultModel = "fixture"', 'permissionPreset = "ask"',
      '[telemetry]', 'enabled = false', '[mcp_servers.steppage__steppage]', 'enabled = false', '',
    ].join('\n'));
    const origin = `http://127.0.0.1:${(provider.address() as { port: number }).port}`;
    await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
      api: 'openai-completions', baseUrl: `${origin}/v1`,
      apiKey: 'fixture-only', models: [{ id: 'fixture', name: 'Web takeover fixture', contextWindow: 100000, maxTokens: 2048 }],
    } } }));
    const env = isolatedEnvironment(root, {
      Path: process.env.Path ?? process.env.PATH, PATHEXT: process.env.PATHEXT,
      SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec,
      HOME: root, USERPROFILE: root, APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local'),
      TEMP: root, TMP: root, TMPDIR: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'empty-gitconfig'),
      STEPCODE_DISABLE_UPDATE_CHECK: '1',
    });
    env.STEPCODE_DISABLE_TELEMETRY = '1';
    env.STEPCODE_CONFIG_PATH = join(root, 'models.json');
    if (process.env.DESKTOP_WEB_TEST_GUARD) env.NODE_OPTIONS = process.env.DESKTOP_WEB_TEST_GUARD;
    if (residentRoot) {
      assert.ok(rpc.openBound);
      assert.equal(await rpc.openBound({
        node: join(residentRoot, 'node/node.exe'), entry: join(residentRoot, 'step/dist/bundle/step.js'),
        cwd: workspace, runtimeId: randomUUID(), systemPolicy: '', remote: false,
        env: { ...env, DESKTOP_SESSION_URL: `${origin}/sessions`, DESKTOP_SESSION_TOKEN: randomBytes(32).toString('hex'),
          DFSC_CONFIGURATION_REVISION: randomUUID() },
      }), true, 'The resident case must not fall back to a dedicated CLI process');
      assert.equal(rpc.isResident, true);
    } else {
      rpc.start(process.env.DESKTOP_WEB_TEST_NODE || resolve('runtime/node', process.platform === 'win32' ? 'node.exe' : 'node'),
        process.env.DESKTOP_WEB_TEST_STEP || resolve('runtime/step/dist/bundle/step.js'), workspace,
        env, ['--include-live-events', '--desktop-clarification']);
    }
    const { sessionId, desktopStartup } = await rpc.request('get_state');
    if (residentRoot) {
      assert.equal(desktopStartup?.sessionId, sessionId, 'Resident startup must address the opened session');
      const identity = { sessionId, startupEpoch: desktopStartup.startupEpoch };
      await rpc.request('desktop_startup', { action: 'bind', ...identity });
      await rpc.request('desktop_startup', { action: 'model', ...identity });
      await wait(async () => {
        const startup: RuntimeStartup = await rpc.request('desktop_startup', { action: 'state' }, 2000);
        assert.equal(startup.cleanupConfirmed, true);
        assert.notEqual(startup.discovery, 'failed');
        return startup.targetBound && startup.modelReady && startup.discovery === 'ready'
          && startup.tools.every(tool => tool.status === 'connected' || tool.status === 'disabled');
      }, 'Resident startup admits the loopback fixture model');
    }
    await rpc.request('set_auto_retry', { enabled: false });
    await rpc.request('prompt', { message: '/permissions ask' });
    const permissionStatus = events.filter(event => permissionFromStatus(event)).at(-1);
    assert.ok(permissionStatus);
    assert.equal(permissionFromStatus(permissionStatus), 'ask');
    const interrupt = (turn: string, session = sessionId) => rpc.request('desktop_interrupt_turn', { turn, sessionId: session });

    await rpc.request('prompt', { message: 'First round' });
    await wait(() => !!stream && count('agent_start') === 1, 'First round begins streaming');
    const first = events.find(event => event.type === 'agent_start')?.desktopWebTurn;
    assert.ok(first);
    stream!.end(chunk({}, 'stop') + 'data: [DONE]\n\n');
    await wait(() => !stream && count('agent_settled') >= 1, 'First round settles naturally');
    assert.deepEqual(await interrupt(first), { stopped: false });

    await rpc.request('prompt', { message: 'Second round' });
    await wait(() => !!stream && count('agent_start') === 2, 'Replacement begins streaming');
    const second = events.filter(event => event.type === 'agent_start')[1]?.desktopWebTurn;
    assert.ok(second && first !== second);
    assert.deepEqual(await interrupt(first), { stopped: false });
    assert.deepEqual(await interrupt(second, 'wrong-session'), { stopped: false });
    await rpc.request('follow_up', { message: 'Queued text stays queued' });
    assert.equal((await rpc.request('get_state')).pendingMessageCount, 1);
    assert.deepEqual(await interrupt(second), { stopped: false });
    assert.equal(count('desktop_web_stopping'), 0);
    assert.equal((await rpc.request('get_state')).pendingMessageCount, 1);
    assert.deepEqual((await rpc.request('clear_queue')).followUp, ['Queued text stays queued']);
    assert.equal((await rpc.request('get_state')).isStreaming, true);
    const outcomes = await Promise.all([interrupt(second), interrupt(second)]);
    assert.deepEqual(outcomes.map(({ stopped }) => stopped).sort(), [false, true]);
    await wait(() => !stream && count('agent_settled') >= 2, 'Interrupted round actually settles');
    assert.equal((await rpc.request('get_state')).isStreaming, false);
    assert.deepEqual(events.filter(event => event.type === 'desktop_web_stopping').map(event => event.desktopWebTurn), [second]);

    const startQuestion = async (message: string, round: number) => {
      await rpc.request('prompt', { message });
      await wait(() => permissions().length === round, 'Native permission to ask reaches the desktop');
      assert.equal(requests().length, round - 1, 'No questionnaire is emitted before permission');
      const permission = { ...permissions()[round - 1], runtimeId: 'fixture' };
      const worker = { id: 'fixture', messages: [{ role: 'assistant', content: [{ type: 'toolCall', name: 'clarify_user',
        id: `web-question-${calls}`, arguments: args }] }] } as SessionRuntime;
      const approval = webRemoteDecision(permission, worker);
      assert.equal(approval?.view.kind, 'question-permission');
      assert.equal(approval?.view.form, undefined);
      const allow = approval?.answer(0, undefined);
      assert.deepEqual(allow, { id: permission.id, confirmed: true });
      assert.ok(allow);
      rpc.respond(allow);
      await wait(() => requests().length === round, 'Native clarification follows permission');
      const native = { ...requests()[round - 1], runtimeId: worker.id };
      assert.notEqual(native.id, permission.id, 'Answering is a distinct request');
      return webRemoteDecision(native, worker);
    };
    questionMode = true;
    const decision = await startQuestion('Question round', 1);
    assert.equal(decision?.view.kind, 'question');
    const answer = decision?.answer(0, { q0: '1' });
    assert.ok(answer);
    rpc.respond(answer);
    await wait(() => count('agent_settled') >= 3, 'Structured answer resumes and settles the native run');
    assert.match(questionResult, /answer: both/);

    assert.equal((await startQuestion('Unanswered question round', 2))?.view.kind, 'question');
    const fourth = events.filter(event => event.type === 'agent_start').at(-1)?.desktopWebTurn;
    assert.ok(fourth);
    assert.deepEqual(await interrupt(fourth), { stopped: true });
    await wait(() => count('agent_settled') >= 4, 'Stopping settles even while awaiting a structured answer');
    assert.equal((await rpc.request('get_state')).isStreaming, false);
  } finally {
    try {
      await rpc.stop();
      await resident?.stopEmpty();
    } catch (error) {
      retainTestProfile(root);
      throw error;
    }
    finally { provider.closeAllConnections(); provider.close(); await removeTestProfile(root); }
  }
});
