import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';

// Use the versioned RPC gates with a fixture host and real child processes.
// Legacy mode instead probes the native surface with a trusted extension.
const desktop = fileURLToPath(new URL('../', import.meta.url));
const bridgeMode = !process.argv.includes('--legacy');
const output = resolve(process.env.DESKTOP_VERIFY_OUTPUT ?? join(desktop,
  bridgeMode ? 'test-results/hooks-native-bridge' : 'test-results/hooks-runtime-boundaries'));
const scratch = resolve(process.env.DESKTOP_TEST_SCRATCH ?? join(dirname(output), 'hooks-runtime-scratch'));
await mkdir(output, { recursive: true });
await mkdir(scratch, { recursive: true });
const profile = await mkdtemp(join(scratch, 'runtime-hooks-'));
const project = join(profile, 'project');
const trace = join(profile, 'probe-events.jsonl');
const agentDir = join(profile, 'step', 'agent');
const executable = process.env.DESKTOP_VERIFY_EXE ? resolve(process.env.DESKTOP_VERIFY_EXE) : undefined;
const runtime = executable ? join(dirname(executable), ...(process.platform === 'darwin' ? ['..', 'Resources'] : ['resources']), 'runtime')
  : resolve(process.env.DESKTOP_VERIFY_RUNTIME ?? join(desktop, 'runtime'));
const manifest = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
const node = join(runtime, 'node', process.platform === 'win32' ? 'node.exe' : 'node');
assert.equal(manifest.commit, '5309624e5deff3d8fee031f0853fe7e07bc68801');
if (bridgeMode) assert.ok(manifest.patches.includes('desktop-hooks-bridge'), 'The staged runtime must contain the Hook bridge');
for (const directory of [project, join(agentDir, 'extensions'), join(profile, 'tmp'), join(profile, 'step', 'plugins')])
  await mkdir(directory, { recursive: true });
await writeFile(trace, '');
await writeFile(join(profile, 'step', 'plugins', '.stepcode-preinstalled'), '["steppage"]');
if (!bridgeMode) await writeFile(join(agentDir, 'extensions', 'hooks-boundary-fixture.ts'), `
import { appendFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export default function fixture(pi) {
  pi.on('tool_call', async (event, ctx) => {
    if (event.toolName !== 'write_file') return;
    const name = basename(event.input.path);
    const log = async (stage, extra = {}) => appendFile(process.env.DFSC_HOOK_PROBE_TRACE,
      JSON.stringify({ pid: process.pid, child: process.env.STEPCODE_SUBAGENT_CHILD === '1', name, stage, ...extra }) + '\\n');
    await log('before');
    if (name.startsWith('rewrite-')) {
      event.input.path = 'protected-' + name;
      await log('rewritten');
      if (name === 'rewrite-rechecked.txt') return { block: true, reason: 'Fixture rejects final path' };
    }
    if (name.startsWith('protected-')) return { block: true, reason: 'Fixture path guard' };
    if (name === 'child-confirm.txt') {
      const confirmed = await ctx.ui.confirm('Fixture child confirmation', 'Only allow a disposable test write.');
      await log('confirm', { confirmed });
      if (!confirmed) return { block: true, reason: 'Fixture child confirmation denied' };
    }
    if (name === 'stop-before-write.txt') {
      await delay(1800);
      await log('resumed');
    }
  });
}
`);

const cases = new Map([
  ['main-pass', { file: 'main-pass.txt' }],
  ['main-guard', { file: 'protected-main.txt' }],
  ['child-pass', { file: 'child-pass.txt', child: true }],
  ['child-guard', { file: 'protected-child.txt', child: true }],
  ['child-confirm', { file: 'child-confirm.txt', child: true }],
  ['rewrite-unchecked', { file: 'rewrite-unchecked.txt' }],
  ['rewrite-rechecked', { file: 'rewrite-rechecked.txt' }],
  ['step-deny', { file: 'step-deny.txt' }],
  ['user-stop', { file: 'stop-before-write.txt' }],
]);
if (bridgeMode) for (const [name, scenario] of Object.entries({
  'main-amend': { file: 'main-amend.txt' },
  'main-invalid-amend': { file: 'main-invalid-amend.txt' },
  'main-deny-dialog': { file: 'main-deny-dialog.txt' },
  'main-hold-commit': { file: 'main-hold-commit.txt' },
  'main-hold-dialog': { file: 'main-hold-dialog.txt' },
  'main-block-prompt': { file: 'main-block-prompt.txt' },
  'remote-pass': { file: 'remote-pass.txt' },
  'external-requires-confirmation': { file: 'external-requires-confirmation.txt' },
  'external-native-approval': { file: 'external-native-approval.txt' },
  'external-hook-confirmation': { file: 'external-hook-confirmation.txt' },
  'external-hook-amendment': { file: 'external-hook-amendment.txt' },
  'external-headless-approval': { file: 'external-headless-approval.txt' },
  'child-amend': { file: 'child-amend.txt', child: true },
  'child-deny-dialog': { file: 'child-deny-dialog.txt', child: true },
  'child-hold-dialog': { file: 'child-hold-dialog.txt', child: true },
  'background-start': { child: true, background: true },
  'background-live-reply': { file: 'background-live-reply.txt' },
  'background-idle-reply': { file: 'background-idle-reply.txt' },
  'parallel': { files: ['parallel-a.txt', 'parallel-b.txt'] },
  'then-run': { file: 'then-run.txt', thenRun: true },
  'then-run-blocked': { file: 'then-run-blocked.txt', thenRun: true },
  'queue-host': { textOnly: true, holdModel: true },
  'queued-block': { file: 'queued-block.txt' },
  'queued-pass-first': { textOnly: true },
  'queued-pass-second': { textOnly: true },
  'cron-fire': { file: 'cron-fire.txt' },
  'goal-complete': { tool: 'update_goal', args: { status: 'complete' } },
  'workflow-blocked': { tool: 'workflow', args: { script: 'return await agent("HOOK_PROBE_CHILD:workflow-node");' } },
  'workflow-pass': { tool: 'workflow', args: { script: 'return await agent("HOOK_PROBE_CHILD:workflow-node");' } },
  'workflow-node': { textOnly: true },
})) cases.set(name, scenario);
const promptPattern = bridgeMode ? /HOOK_PROBE(_CHILD)?:([a-z-]+)\b/ : /^HOOK_PROBE(_CHILD)?:([a-z-]+)$/;
let releaseQueueHost;
let releaseBackground;
const requests = [];
const modelErrors = [];
const checks = [];
const traces = () => readFile(trace, 'utf8').then(text => text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)));
const check = (name, details = {}) => {
  checks.push({ name, ...details });
  console.log(`Hooks runtime probe: ${name}`);
};
const absent = file => assert.rejects(readFile(join(project, file)), { code: 'ENOENT' });
const written = async file => assert.equal(await readFile(join(project, file), 'utf8'), 'disposable fixture');
const textOf = message => typeof message.content === 'string'
  ? message.content : (message.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n');
const server = createServer(async (request, response) => {
  try {
    if (request.method === 'GET' && request.url === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[{"id":"fixture"}]}');
      return;
    }
    assert.equal(request.url, '/v1/chat/completions');
    let raw = '';
    for await (const line of request) {
      raw += line;
      assert.ok(raw.length < 8 * 1024 * 1024);
    }
    const body = JSON.parse(raw);
    assert.equal(body.model, 'fixture');
    const user = body.messages.findLastIndex(message => message.role === 'user' &&
      (promptPattern.test(textOf(message).trim()) || bridgeMode && textOf(message).includes('<agent-notification lane=')));
    assert.ok(user >= 0, 'Only the disposable fixture provider can service probe turns');
    const userText = textOf(body.messages[user]).trim();
    const backgroundWake = bridgeMode && userText.includes('<agent-notification lane=');
    const [, lane, name] = backgroundWake ? [null, null, 'background-wake'] : promptPattern.exec(userText);
    const scenario = backgroundWake ? { textOnly: true } : cases.get(name);
    assert.ok(scenario);
    const result = body.messages.slice(user + 1).find(message => message.role === 'tool');
    requests.push({ lane: lane ? 'child' : 'root', name, phase: result ? 'result' : 'proposed' });
    if (scenario.holdModel && !result) await Promise.race([
      new Promise(done => { releaseQueueHost = done; }),
      delay(4000),
    ]);
    const startingBackground = scenario.background && lane;
    if (startingBackground) await Promise.race([
      new Promise(done => { releaseBackground = done; }),
      delay(6000),
    ]);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta, finish_reason = null) => response.write(`data: ${JSON.stringify({
      id: 'hook-probe', object: 'chat.completion.chunk', model: 'fixture', created: 1,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`);
    if (result || scenario.textOnly || startingBackground) {
      send({ role: 'assistant', content: `Fixture finished ${name}.` });
      send({}, 'stop');
    } else {
      const tool = scenario.child && !lane ? 'subagent' : scenario.tool ?? 'write_file';
      assert.ok(body.tools.some(item => item.function.name === tool), `Expected native ${tool} for ${name}`);
      const args = tool === 'subagent'
        ? [{ agent: 'general', task: `HOOK_PROBE_CHILD:${name}`, ...(scenario.background && { run_in_background: true }) }]
        : scenario.args ? [scenario.args] : (scenario.files ?? [scenario.file]).map(path => ({
          path, content: 'disposable fixture',
          ...(scenario.thenRun ? { then_run: `echo hook-then-run > ${name}-marker.txt` } : {}),
        }));
      send({ role: 'assistant', tool_calls: args.map((input, index) => ({
        index, id: `call-${lane ? 'child' : 'root'}-${name}${index ? `-${index}` : ''}`, type: 'function',
        function: { name: tool, arguments: JSON.stringify(input) },
      })) });
      send({}, 'tool_calls');
    }
    response.end('data: [DONE]\n\n');
  } catch (error) {
    modelErrors.push(error.message);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));

const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|systemroot|systemdrive|windir|comspec|pathext|programfiles(?:\(x86\))?|programw6432|number_of_processors|processor_architecture|lang)$/i.test(key)));
Object.assign(env, {
  HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile,
  TEMP: join(profile, 'tmp'), TMP: join(profile, 'tmp'), TMPDIR: join(profile, 'tmp'),
  STEPCODE_ENTRYPOINT: '1', STEPCODE_STORAGE_ROOT_DIR: join(profile, 'step'), STEP_CODING_AGENT_DIR: agentDir,
  STEP_CODING_AGENT_SESSION_DIR: join(profile, 'step', 'sessions'),
  STEPCODE_AUTH_PATH: join(profile, 'step', 'auth.json'),
  STEPCODE_LEGACY_AUTH_PATH: join(profile, 'step', 'legacy-auth.json'),
  STEPCODE_DISABLE_PI_SERVICES: '1', STEP_CLIENT: 'desktop-for-step-code',
  DFSC_HOOK_PROBE_TRACE: trace,
  ...(bridgeMode ? { DFSC_HOOK_BRIDGE_V1: '1', DESKTOP_CRON_STATE: '1' } : {}),
});
await writeFile(join(profile, 'step', 'models.json'), JSON.stringify({ providers: { fixture: {
  baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'synthetic',
  models: [{ id: 'fixture', name: 'Fixture', contextWindow: 32768, maxTokens: 1024 }],
} } }));
const usePermissions = preset => writeFile(join(profile, 'step', 'config.toml'), [
  'defaultProvider = "fixture"', 'defaultModel = "fixture"', `permissionPreset = "${preset}"`,
  '[telemetry]', 'enabled = false', '[mcp_servers.steppage__steppage]', 'enabled = false', '',
].join('\n'));

const active = new Set();
const diagnostics = [];
function launch(options = [], hooks) {
  const child = spawn(node, [join(runtime, manifest.entry), '--mode', 'rpc', '--include-live-events', ...options], {
    cwd: project, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const frames = [];
  const dialogs = [];
  const permits = new Map();
  let nextId = 0;
  let exited = false;
  let stderr = '';
  const send = object => child.stdin.write(`${JSON.stringify(object)}\n`);
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-6000); });
  child.stdin.on('error', () => {});
  child.on('error', error => diagnostics.push(error.message));
  createInterface({ input: child.stdout }).on('line', line => {
    let frame;
    try { frame = JSON.parse(line); } catch { return; }
    frames.push(frame);
    try {
      if (frame.type === 'desktop_hook_ticket_cancel') permits.delete(frame.ticket);
      if (frame.type === 'desktop_hook_request' && hooks) {
        assert.equal(frame.version, 1);
        assert.match(frame.candidateDigest, /^[0-9a-f]{64}$/);
        const answer = hooks.request?.(frame) ?? { kind: 'continue' };
        if (answer === 'hold') return;
        let decision = answer;
        if (frame.phase === 'commit') {
          const candidate = permits.get(frame.ticket);
          assert.ok(candidate, 'A native commit requires a registered ticket');
          permits.delete(frame.ticket);
          for (const key of ['sessionId', 'runId', 'source', 'unattended', 'callId', 'toolName', 'lane'])
            assert.equal(frame[key], candidate.frame[key], `Native commit changed ${key}`);
          assert.equal(frame.path, candidate.answer.changes?.path ?? candidate.frame.path);
          if (candidate.answer.kind !== 'amend') assert.equal(frame.candidateDigest, candidate.frame.candidateDigest);
        } else if (decision.kind !== 'block') {
          const ticket = randomUUID();
          permits.set(ticket, { frame, answer });
          decision = { ...decision, ticket };
        }
        send({ type: 'desktop_hook_response', version: 1, id: frame.id, decision });
      }
    } catch (error) {
      diagnostics.push(error.message);
      return;
    }
    if (frame.type === 'extension_ui_request' && ['confirm', 'select', 'input', 'editor'].includes(frame.method)) {
      dialogs.push({ id: frame.id, method: frame.method, title: frame.title, message: frame.message, desktopHook: frame.desktopHook });
      const confirmed = frame.desktopHook ? hooks?.confirm?.(frame) ?? true : true;
      if (confirmed === 'hold') return;
      send({ type: 'extension_ui_response', id: frame.id,
        ...(frame.method === 'confirm' ? { confirmed } : { cancelled: true }) });
    }
  });
  const closed = once(child, 'close').finally(() => { exited = true; active.delete(handle); });
  closed.catch(() => {});
  const wait = async (read, title, timeout = 30000) => {
    const until = Date.now() + timeout;
    while (Date.now() < until && !exited) {
      assert.deepEqual(modelErrors, []);
      assert.deepEqual(diagnostics, []);
      const result = await read();
      if (result) return result;
      await delay(30);
    }
    assert.fail(`Missing ${title}; last frames: ${frames.slice(-4).map(frame => frame.type).join(', ')}; stderr: ${stderr}`);
  };
  const call = (type, fields = {}) => {
    const id = `fixture-${++nextId}`;
    send({ type, id, ...fields });
    return wait(() => frames.find(frame => frame.type === 'response' && frame.id === id), `${type} response`);
  };
  const run = async (name, stop = false) => {
    const start = frames.length;
    const prompt = call('prompt', { message: `HOOK_PROBE:${name}` });
    if (stop) {
      await wait(async () => (await traces()).find(row => row.name === 'stop-before-write.txt' && row.stage === 'before'), 'the held before hook');
      assert.equal((await call('abort')).success, true);
    }
    assert.equal((await prompt).success, true);
    await wait(() => frames.slice(start).find(frame => frame.type === 'agent_settled'), `${name} settlement`);
    const end = frames.slice(start).find(frame => frame.type === 'tool_execution_end' && frame.toolCallId === `call-root-${name}`);
    assert.ok(end, `${name} must reach a terminal tool event`);
    return end;
  };
  const close = async () => {
    if (exited) return await closed;
    child.stdin.end();
    if (!await Promise.race([closed.then(() => true), delay(2000, false, { ref: false })])) {
      child.kill();
      await closed;
    }
  };
  const handle = { pid: child.pid, frames, dialogs, permits, send, wait, call, run, close };
  active.add(handle);
  return handle;
}

async function verifyBridge() {
  await usePermissions('approve-for-me');
  let blockNextPrompt = false;
  let blockEmbedded = false;
  let blockWorkflow = false;
  let queueAnswers = [];
  const event = (frames, name) => frames.filter(frame => frame.type === 'desktop_hook_event' && frame.event === name);
  const decision = (frames, phase) => frames.filter(frame => frame.type === 'desktop_hook_request' && frame.phase === phase);
  const parent = launch(['--tool-override', 'run_command=allow'], {
    request(frame) {
      if (frame.phase === 'before-prompt') {
        if (frame.source === 'queue') return queueAnswers.shift() ?? { kind: 'block' };
        if (frame.source === 'external' && refuseExternalPrompt) return { kind: 'require-confirmation' };
        if (frame.source === 'workflow' && !frame.lane && blockWorkflow) return { kind: 'block' };
        if (blockNextPrompt) {
          blockNextPrompt = false;
          return { kind: 'block', rejected: true };
        }
      }
      if (frame.phase === 'before-tool') {
        if (frame.path === 'main-amend.txt' || frame.path === 'child-amend.txt') return {
          kind: 'amend', changes: { path: `approved-${frame.path}` }, requireConfirmation: true,
        };
        if (frame.path === 'main-invalid-amend.txt') return { kind: 'amend', changes: { path: '../bridge-escape.txt' } };
        if (frame.path?.includes('-dialog.txt') ||
          ['external-hook-confirmation.txt', 'background-idle-reply.txt'].includes(frame.path)) return { kind: 'require-confirmation' };
        if (frame.toolName === 'run_command' && blockEmbedded) return { kind: 'block' };
      }
      if (frame.phase === 'commit') {
        if (frame.path === 'main-hold-commit.txt') return 'hold';
        if (frame.path === 'parallel-b.txt') return { kind: 'block' };
      }
    },
    confirm(frame) {
      if (frame.desktopHook.path?.endsWith('-hold-dialog.txt')) return 'hold';
      return !frame.desktopHook.path?.endsWith('-deny-dialog.txt');
    },
  });
  let refuseExternalPrompt = true;
  const state = await parent.call('get_state');
  assert.equal(state.success, true);
  const sessionId = state.data.sessionId;
  assert.equal((await parent.wait(() => parent.frames.find(frame => frame.type === 'desktop_hook_ready'), 'bridge readiness')).version, 1);
  assert.equal((await parent.call('bash', { command: 'echo should-not-run' })).success, false);

  const startTurn = (name, fields) => {
    const start = parent.frames.length;
    const accepted = parent.call('prompt', { message: `HOOK_PROBE:${name}`, ...fields });
    return { start, accepted };
  };
  const settle = start => parent.wait(() => parent.frames.slice(start).find(frame => frame.type === 'agent_settled'), 'native turn settlement');
  const turn = async (name, fields) => {
    const { start, accepted } = startTurn(name, fields);
    assert.equal((await accepted).success, true, `Accept ${name}`);
    await settle(start);
    return parent.frames.slice(start);
  };
  const namedDialog = path => parent.dialogs.find(frame => frame.desktopHook?.path === path);

  let frames = await turn('main-pass');
  await written('main-pass.txt');
  assert.equal(event(frames, 'run.started').length, 1);
  assert.equal(event(frames, 'run.settled').length, 1);
  assert.deepEqual(event(frames, 'turn.started').map(frame => frame.payload.turn), [1, 2]);
  assert.deepEqual(event(frames, 'turn.finished').map(frame => frame.payload.turn), [1, 2]);
  assert.equal(decision(frames, 'before-tool').length, 1);
  assert.equal(event(frames, 'tool.progress').find(frame => frame.payload.phase === 'announced').payload.path, undefined);
  assert.ok(event(frames, 'tool.finished').some(frame => frame.payload.path === 'main-pass.txt' && frame.payload.status === 'completed'));
  const wire = JSON.stringify(frames.filter(frame => frame.type.startsWith('desktop_hook_')));
  for (const secret of ['disposable fixture', 'HOOK_PROBE', 'synthetic']) assert.ok(!wire.includes(secret));
  check('one authoritative run and turn sequence; canonical file effect appears only after the native commit');

  frames = await turn('main-amend');
  const amended = namedDialog('approved-main-amend.txt');
  assert.ok(amended?.message.includes('path=approved-main-amend.txt'));
  assert.equal(amended.desktopHook.candidateDigest, decision(frames, 'commit').find(frame => frame.callId).candidateDigest);
  await absent('main-amend.txt');
  await written('approved-main-amend.txt');
  await turn('main-invalid-amend');
  await absent('main-invalid-amend.txt');
  await assert.rejects(readFile(join(profile, 'bridge-escape.txt')), { code: 'ENOENT' });
  frames = await turn('main-deny-dialog');
  assert.equal(event(frames, 'approval.resolved')[0].payload.outcome, 'denied');
  assert.ok(!decision(frames, 'commit').some(frame => frame.callId));
  await absent('main-deny-dialog.txt');
  check('root amendment uses the final canonical target and approval; invalid change and rejected confirmation never execute');

  for (const [name, type] of [
    ['main-hold-commit', 'desktop_hook_cancel'], ['main-hold-dialog', 'desktop_hook_approval_cancel'],
    ['child-hold-dialog', 'desktop_hook_approval_cancel'],
  ]) {
    const { start, accepted } = startTurn(name);
    assert.equal((await accepted).success, true);
    const held = await parent.wait(() => parent.frames.slice(start).find(frame => type === 'desktop_hook_cancel'
      ? frame.type === 'desktop_hook_request' && frame.phase === 'commit' && frame.path === `${name}.txt`
      : frame.type === 'extension_ui_request' && frame.desktopHook?.path === `${name}.txt`), 'held commit or confirmation');
    assert.equal((await parent.call('abort')).success, true);
    await parent.wait(() => parent.frames.some(frame => frame.type === type && frame.id === held.id), 'native cancellation');
    parent.send(type === 'desktop_hook_cancel'
      ? { type: 'desktop_hook_response', version: 1, id: held.id, decision: { kind: 'continue' } }
      : { type: 'extension_ui_response', id: held.id, confirmed: true });
    await settle(start);
    assert.equal(event(parent.frames.slice(start), 'run.settled').at(-1).payload.status, 'stopped');
    await absent(`${name}.txt`);
  }
  check('Stop cancels pending native commits and dialogs; late approvals do not resurrect either write');

  for (const name of ['child-amend', 'child-deny-dialog']) {
    frames = await turn(name);
    const child = decision(frames, 'before-tool').find(frame => frame.source === 'subagent' && frame.path === `${name}.txt`);
    const root = event(frames, 'run.started').find(frame => frame.source === 'local');
    assert.ok(child && root);
    assert.notEqual(child.sessionId, sessionId);
    assert.equal(child.parentRunId, root.runId);
    assert.equal(child.parentSessionId, sessionId);
    assert.equal(typeof child.lane, 'string');
    const childPath = name === 'child-amend' ? `approved-${name}.txt` : `${name}.txt`;
    const dialog = namedDialog(childPath);
    assert.ok(dialog);
    assert.equal(dialog.desktopHook.sessionId, child.sessionId);
    assert.equal(dialog.desktopHook.runId, child.runId);
    assert.equal(dialog.desktopHook.lane, child.lane);
    const outcome = event(frames, 'approval.resolved').find(frame => frame.runId === child.runId);
    assert.equal(outcome.payload.outcome, name === 'child-amend' ? 'approved' : 'denied');
    assert.ok(event(frames, 'subagent.started').find(frame => frame.runId === child.runId));
    assert.ok(event(frames, 'subagent.settled').find(frame => frame.runId === child.runId));
    await absent(`${name}.txt`);
  }
  await written('approved-child-amend.txt');
  check('real foreground child owns its run and file; only the matching child receives the forwarded human response');

  frames = await turn('parallel');
  const writes = decision(frames, 'commit').filter(frame => frame.toolName === 'write_file');
  assert.deepEqual(writes.map(frame => frame.path).sort(), ['parallel-a.txt', 'parallel-b.txt']);
  assert.equal(new Set(writes.map(frame => frame.ticket)).size, 2);
  await written('parallel-a.txt');
  await absent('parallel-b.txt');
  check('parallel siblings spend separate tickets; rejecting one commit does not affect the other');

  frames = await turn('then-run');
  const commits = decision(frames, 'commit').filter(frame => frame.callId);
  assert.deepEqual(commits.map(frame => frame.toolName), ['write_file', 'run_command']);
  assert.notEqual(commits[0].ticket, commits[1].ticket);
  await written('then-run.txt');
  assert.equal((await readFile(join(project, 'then-run-marker.txt'), 'utf8')).trim(), 'hook-then-run');
  blockEmbedded = true;
  frames = await turn('then-run-blocked');
  assert.ok(decision(frames, 'before-tool').some(frame => frame.toolName === 'run_command'));
  assert.ok(!decision(frames, 'commit').some(frame => frame.callId));
  await absent('then-run-blocked.txt');
  await absent('then-run-blocked-marker.txt');
  blockEmbedded = false;
  check('real then_run spends a separate ticket at command launch; its before decision can prevent both file and command');

  blockNextPrompt = true;
  const plain = startTurn('main-block-prompt', { desktopHookOrigin: 'local', desktopHookQueueReceipt: randomUUID() });
  assert.equal((await plain.accepted).success, false);
  assert.ok(!parent.frames.slice(plain.start).some(frame => frame.type === 'desktop_hook_queue_rejected'));
  assert.ok(!requests.some(row => row.name === 'main-block-prompt'));
  await verifyNativeOrigins({ parent, sessionId, event, decision, startTurn, settle, turn,
    setRefuseExternalPrompt: value => { refuseExternalPrompt = value; },
    setBlockWorkflow: value => { blockWorkflow = value; },
    setQueueAnswers: value => { queueAnswers = value; },
  });
  await verifyBackgroundReplies({ parent, sessionId, event, decision, startTurn, settle });
  await parent.wait(() => parent.permits.size === 0, 'retirement of all test permits');
  await parent.close();
  const denied = launch(['--tool-override', 'write_file=deny'], {});
  const result = await denied.run('step-deny');
  assert.deepEqual(result.notExecuted, { kind: 'blocked', by: 'permission_rule' });
  assert.ok(!decision(denied.frames, 'before-tool').some(frame => frame.toolName === 'write_file'));
  await absent('step-deny.txt');
  check('native hard denial remains authoritative and is not delegated to the project Hook');
  await denied.close();
  await verifyNativeExternalApproval();
  await verifyNativeGoalApproval();
}

async function verifyNativeGoalApproval() {
  await usePermissions('ask');
  const readTarget = 'goal-approval-probe.txt', amendedTarget = 'goal-approval-probe-other.txt';
  await writeFile(join(project, readTarget), 'original disposable read fixture');
  await writeFile(join(project, amendedTarget), 'amended disposable read fixture');
  for (const { name, origin = 'local', withToken = true, blockedBy, policy } of [
    { name: 'goal-native-local' },
    { name: 'goal-native-no-token', withToken: false, blockedBy: 'no_approver' },
    { name: 'goal-native-remote', origin: 'remote', blockedBy: 'no_approver' },
    { name: 'goal-native-hook-confirmation', policy: { kind: 'require-confirmation' }, blockedBy: 'no_approver' },
    { name: 'goal-native-hook-amendment', policy: { kind: 'amend', changes: { path: amendedTarget } }, blockedBy: 'desktop_hook' },
  ]) {
    // read_file is not in the built-in mutation allowlist; an amendment must fail closed.
    const fixture = policy?.kind === 'amend'
      ? { tool: 'read_file', args: { path: readTarget } }
      : { tool: 'update_goal', args: { status: 'complete' } };
    cases.set(name, fixture);
    const token = randomUUID(), callId = `call-root-${name}`;
    let admittedGoal = false;
    const parent = launch(['--tool-override', 'read_file=confirm'], {
      request(frame) {
        if (frame.phase === 'before-prompt' && frame.source === 'goal') {
          if (admittedGoal) return { kind: 'block' };
          admittedGoal = true;
        }
        if (frame.phase === 'before-tool' && frame.callId === callId) return policy;
      },
      confirm: () => blockedBy ? false : 'hold',
    });
    try {
      assert.equal((await parent.call('get_state')).success, true);
      const start = parent.frames.length;
      const frames = () => parent.frames.slice(start);
      const toolEnd = frame => frame.type === 'tool_execution_end' && frame.toolCallId === callId;
      const commit = frame => frame.type === 'desktop_hook_request' && frame.phase === 'commit' && frame.callId === callId;
      const approval = frame => frame.type === 'extension_ui_request' && frame.method === 'confirm';
      const accepted = await parent.call('prompt', {
        message: `/goal start HOOK_PROBE:${name}`, desktopHookOrigin: origin,
        ...(withToken && { desktopHookGoalApproval: token }),
      });
      assert.equal(accepted.success, true, `${name}: ${accepted.error}`);
      const candidate = await parent.wait(() => frames().find(frame => frame.type === 'desktop_hook_request'
        && frame.phase === 'before-tool' && frame.callId === callId), `${name} native before-tool gate`);
      assert.equal(candidate.toolName, fixture.tool);
      assert.equal(candidate.source, 'goal');
      assert.equal(candidate.unattended, true);
      assert.ok(frames().some(frame => frame.type === 'desktop_hook_request' && frame.phase === 'before-prompt'
        && frame.runId === candidate.runId && frame.source === 'goal' && frame.unattended === true));

      if (!blockedBy) {
        const first = await parent.wait(() => frames().find(frame => approval(frame) || toolEnd(frame)), `${name} approval`);
        assert.equal(first.type, 'extension_ui_request', `Ordinary Goal tool must ask before finishing: ${JSON.stringify(first.notExecuted)}`);
        const meta = first.desktopHook;
        assert.ok(meta, 'The real approval must come from the versioned Step bridge');
        assert.equal(meta.nativeApproval, true);
        assert.equal(meta.localGoalApproval, token);
        for (const key of ['sessionId', 'runId', 'callId', 'candidateDigest', 'source', 'unattended'])
          assert.equal(meta[key], candidate[key], `Native Goal approval changed ${key}`);
        assert.equal(parent.permits.get(meta.ticket)?.frame.id, candidate.id);
        assert.match(first.message, new RegExp(`^Call: ${callId}\\b`, 'u'));
        assert.ok(!frames().some(commit), 'Unanswered Goal approval must not spend the native ticket');
        parent.send({ type: 'extension_ui_response', id: first.id, confirmed: true });
      }

      const end = await parent.wait(() => frames().find(toolEnd), `${name} native tool result`);
      await parent.wait(() => frames().find(frame => frame.type === 'agent_settled'), `${name} settlement`);
      const completed = frames().filter(frame => frame.type === 'desktop_hook_event' && frame.event === 'goal.settled'
        && frame.payload.status === 'complete');
      assert.ok(!JSON.stringify(frames().filter(frame => frame.type.startsWith('desktop_hook_'))).includes(token),
        'Native Goal authorization must not enter Hook requests or observations');
      if (blockedBy) {
        assert.deepEqual(end.notExecuted, { kind: 'blocked', by: blockedBy });
        assert.ok(!frames().some(approval), `${name} must not use the local Goal approval path`);
        assert.ok(!frames().some(commit), `${name} must not commit a refused tool call`);
        assert.equal(completed.length, 0);
      } else {
        assert.equal(end.isError, false);
        assert.equal(end.notExecuted, undefined);
        assert.equal(frames().filter(approval).length, 1);
        assert.equal(frames().filter(commit).length, 1);
        assert.equal(completed.length, 1);
        assert.equal(completed[0].parentRunId, candidate.runId);
      }
    } finally {
      await parent.close();
    }
  }
  check('only an explicitly activated local Goal can use ordinary native Ask; unattended Hook confirmations and unsupported amendments stay blocked');
}

async function verifyNativeExternalApproval() {
  const parent = launch(['--approval-mode', 'confirm', '--non-interactive-approval', 'allow', '--tool-override', 'write_file=confirm'], {
    request(frame) {
      if (frame.phase === 'before-tool' && frame.path === 'external-hook-confirmation.txt') return { kind: 'require-confirmation' };
      if (frame.phase === 'before-tool' && frame.path === 'external-hook-amendment.txt') {
        return { kind: 'amend', changes: { path: 'approved-external-hook-amendment.txt' } };
      }
    },
  });
  for (const name of ['external-native-approval', 'external-hook-confirmation', 'external-hook-amendment', 'external-headless-approval']) {
    const start = parent.frames.length;
    const accepted = await parent.call('prompt', {
      message: `HOOK_PROBE:${name}`, desktopHookOrigin: 'external',
      ...(name !== 'external-headless-approval' && { desktopHookExternalApproval: true }),
    });
    assert.equal(accepted.success, true, `${name}: ${accepted.error}`);
    await parent.wait(() => parent.frames.slice(start).some(frame => frame.type === 'agent_settled'), `${name} settlement`);
    const approvals = parent.frames.slice(start).filter(frame => frame.type === 'extension_ui_request' && frame.desktopHook);
    if (name === 'external-native-approval') {
      assert.equal(approvals.length, 1);
      assert.equal(approvals[0].desktopHook.nativeApproval, true);
      assert.equal(approvals[0].desktopHook.source, 'external');
      assert.equal(approvals[0].desktopHook.unattended, true);
      await written(`${name}.txt`);
    } else {
      assert.equal(approvals.length, 0);
      await (name === 'external-headless-approval' ? written : absent)(`${name}.txt`);
    }
  }
  await absent('approved-external-hook-amendment.txt');
  await parent.close();
  check('existing external native approval reaches its owner; Hook-added and amended approvals do not inherit external or headless permission');
}

async function verifyBackgroundReplies({ parent, sessionId, event, decision, startTurn, settle }) {
  const first = startTurn('background-start');
  assert.equal((await first.accepted).success, true);
  await settle(first.start);
  await parent.wait(() => releaseBackground, 'the live background child model request');
  const lanes = async () => (await parent.call('desktop_subagents', { sessionId, action: 'list' })).data.lanes;
  const active = (await lanes()).find(lane => lane.status === 'running');
  assert.ok(active);
  const reply = name => parent.call('desktop_subagents', {
    sessionId, action: 'reply', laneId: active.agentId, requestId: randomUUID(), prompt: `HOOK_PROBE_CHILD:${name}`,
  });
  try {
    const queued = await reply('background-live-reply');
    assert.equal(queued.data?.delivery, 'queued', queued.error);
    assert.ok(!decision(parent.frames.slice(first.start), 'before-prompt').some(frame => frame.relatedSources?.includes('queue')));
  } finally { releaseBackground(); }
  const live = await parent.wait(() => decision(parent.frames.slice(first.start), 'before-tool')
    .find(frame => frame.path === 'background-live-reply.txt'), 'the live reply reaching the native child tool gate', 12000);
  const started = event(parent.frames.slice(first.start), 'subagent.started').find(frame => frame.runId === live.runId);
  assert.equal(started.payload.kind, 'background');
  assert.ok(live.relatedSources.includes('queue'));
  assert.equal(live.unattended, true);
  const dequeue = decision(parent.frames.slice(first.start), 'before-prompt').find(frame =>
    frame.runId === live.runId && frame.relatedSources.includes('queue'));
  assert.equal(dequeue?.parentRunId, live.parentRunId);
  assert.equal(dequeue.unattended, true);
  await parent.wait(() => event(parent.frames.slice(first.start), 'subagent.settled').some(frame => frame.runId === live.runId),
    'live background child settlement');
  await written('background-live-reply.txt');
  await parent.wait(async () => (await lanes()).some(lane => lane.agentId === active.agentId && lane.status === 'completed'),
    'the background lane becoming idle');
  const start = parent.frames.length;
  const resumed = await reply('background-idle-reply');
  assert.equal(resumed.data?.delivery, 'started', resumed.error);
  const idle = await parent.wait(() => decision(parent.frames.slice(start), 'before-tool')
    .find(frame => frame.path === 'background-idle-reply.txt'), 'the resumed native child tool gate');
  assert.equal(idle.sessionId, live.sessionId);
  assert.equal(idle.parentRunId, live.parentRunId);
  assert.notEqual(idle.runId, live.runId);
  assert.equal(idle.unattended, true);
  await parent.wait(() => event(parent.frames.slice(start), 'subagent.settled').some(frame => frame.runId === idle.runId),
    'resumed child settlement');
  assert.ok(!parent.frames.slice(start).some(frame => frame.type === 'extension_ui_request' && frame.desktopHook));
  await absent('background-idle-reply.txt');
  check('a live background reply is gated on dequeue; an idle reply keeps the original lineage without silent confirmation');
}

async function verifyNativeOrigins({
  parent, sessionId, event, decision, startTurn, settle, turn, setRefuseExternalPrompt, setBlockWorkflow, setQueueAnswers,
}) {
  let frames = await turn('remote-pass', { desktopHookOrigin: 'remote' });
  assert.ok(decision(frames, 'before-prompt').some(frame => frame.source === 'remote' && !frame.unattended));
  await written('remote-pass.txt');
  const external = startTurn('external-requires-confirmation', { desktopHookOrigin: 'external' });
  assert.equal((await external.accepted).success, false);
  frames = parent.frames.slice(external.start);
  assert.ok(decision(frames, 'before-prompt').some(frame => frame.source === 'external' && frame.unattended));
  assert.ok(!frames.some(frame => frame.type === 'extension_ui_request' && frame.desktopHook));
  assert.ok(!requests.some(row => row.name === 'external-requires-confirmation'));
  check('local prompt denial, Remote input and unattended external confirmation refusal reach the actual prompt gate');

  setRefuseExternalPrompt(false);
  frames = await turn('external-hook-confirmation', { desktopHookOrigin: 'external', desktopHookExternalApproval: true });
  assert.ok(decision(frames, 'before-tool').some(frame => frame.path === 'external-hook-confirmation.txt'));
  assert.ok(!frames.some(frame => frame.type === 'extension_ui_request' && frame.desktopHook));
  await absent('external-hook-confirmation.txt');

  assert.equal((await parent.call('set_steering_mode', { mode: 'one-at-a-time' })).success, true);
  setQueueAnswers(['block', 'block', 'block', 'continue', 'continue']
    .map(kind => ({ kind, ...(kind === 'block' && { rejected: true }) })));
  const queued = startTurn('queue-host');
  assert.equal((await queued.accepted).success, true);
  await parent.wait(() => releaseQueueHost, 'open model request during queuing');
  const receipts = [randomUUID(), randomUUID()];
  const later = ['queued-pass-first', 'queued-pass-second'];
  try {
    for (const receipt of receipts) {
      const result = await parent.call('prompt', {
        message: 'HOOK_PROBE:queued-block', streamingBehavior: 'steer',
        desktopHookOrigin: 'queue', desktopHookQueueReceipt: receipt,
      });
      assert.equal(result.success, true, 'Prompt RPC must acknowledge enqueuing before the dequeue decision');
    }
    assert.equal((await parent.call('steer', { message: 'HOOK_PROBE:queued-block', desktopHookOrigin: 'local' })).success, true);
    for (const name of later) {
      assert.equal((await parent.call('prompt', {
        message: `HOOK_PROBE:${name}`, streamingBehavior: 'steer',
        desktopHookOrigin: 'queue', desktopHookQueueReceipt: randomUUID(),
      })).success, true);
    }
    assert.equal((await parent.call('follow_up', { message: 'HOOK_PROBE:queued-block', desktopHookOrigin: 'local' })).success, true);
    assert.equal(decision(parent.frames.slice(queued.start), 'before-prompt').filter(frame => frame.source === 'queue').length, 0);
    assert.ok(!parent.frames.slice(queued.start).some(frame => frame.type === 'desktop_hook_queue_rejected'));
  } finally { releaseQueueHost(); }
  await settle(queued.start);
  const queueFrames = parent.frames.slice(queued.start);
  const dequeue = decision(queueFrames, 'before-prompt').filter(frame => frame.source === 'queue');
  assert.equal(dequeue.length, receipts.length + later.length + 2);
  assert.ok(dequeue.every(frame => frame.relatedSources.includes('local')));
  assert.deepEqual(queueFrames.filter(frame => frame.type === 'desktop_hook_queue_rejected'),
    receipts.map(receipt => ({ type: 'desktop_hook_queue_rejected', version: 1, sessionId, receipt })));
  assert.ok(!queueFrames.some(frame => frame.type === 'message_start' && frame.message.role === 'user' &&
    textOf(frame.message).includes('queued-block')));
  assert.deepEqual(requests.filter(row => later.includes(row.name)).map(row => row.name), later,
    'Refused drafts must not strand or batch the later authorized one-at-a-time inputs');
  assert.ok(!requests.some(row => row.name === 'queued-block'));
  assert.equal((await parent.call('get_state')).data.pendingMessageCount, 0);
  await absent('queued-block.txt');
  check('identical queued inputs are evaluated at dequeue; only Desktop-owned attempts receive exact private rejections and later authorized inputs continue FIFO');

  releaseQueueHost = undefined;
  setQueueAnswers(['hold']);
  const cancelled = startTurn('queue-host');
  assert.equal((await cancelled.accepted).success, true);
  await parent.wait(() => releaseQueueHost, 'open model request during cancellation setup');
  try {
    assert.equal((await parent.call('prompt', {
      message: 'HOOK_PROBE:queued-block', streamingBehavior: 'steer',
      desktopHookOrigin: 'queue', desktopHookQueueReceipt: randomUUID(),
    })).success, true);
  } finally { releaseQueueHost(); }
  const gated = await parent.wait(() => decision(parent.frames.slice(cancelled.start), 'before-prompt')
    .find(frame => frame.source === 'queue'), 'held dequeue admission');
  assert.equal((await parent.call('abort')).success, true);
  await settle(cancelled.start);
  const cancelledFrames = parent.frames.slice(cancelled.start);
  assert.ok(cancelledFrames.some(frame => frame.type === 'desktop_hook_cancel' && frame.id === gated.id));
  assert.ok(!cancelledFrames.some(frame => frame.type === 'desktop_hook_queue_rejected'));
  assert.ok(!requests.some(row => row.name === 'queued-block'));
  check('abort cancels a held dequeue without misreporting it as a confirmed policy rejection');

  setQueueAnswers([{ kind: 'block', rejected: true }, { kind: 'block' }, 'hold']);
  for (const confirmed of [true, false]) {
    const receipt = randomUUID();
    const idle = startTurn('queued-block', { desktopHookOrigin: 'queue', desktopHookQueueReceipt: receipt });
    const rejected = await idle.accepted;
    assert.equal(rejected.success, false);
    assert.match(rejected.error, /Desktop Hook blocked this prompt/u);
    const idleFrames = parent.frames.slice(idle.start);
    assert.deepEqual(idleFrames.filter(frame => frame.type === 'desktop_hook_queue_rejected'),
      confirmed ? [{ type: 'desktop_hook_queue_rejected', version: 1, sessionId, receipt }] : []);
    assert.ok(!idleFrames.some(frame => frame.type === 'message_start'));
  }
  const cancelledIdle = startTurn('queued-block', { desktopHookOrigin: 'queue', desktopHookQueueReceipt: randomUUID() });
  const idleGate = await parent.wait(() => decision(parent.frames.slice(cancelledIdle.start), 'before-prompt')[0],
    'held initial queue admission');
  assert.equal((await parent.call('abort')).success, true);
  assert.equal((await cancelledIdle.accepted).success, false);
  parent.send({ type: 'desktop_hook_response', version: 1, id: idleGate.id, decision: { kind: 'block', rejected: true } });
  const barrier = await parent.call('get_state');
  assert.equal(barrier.success, true);
  const stoppedAdmission = parent.frames.slice(cancelledIdle.start);
  assert.ok(stoppedAdmission.some(frame => frame.type === 'desktop_hook_cancel' && frame.id === idleGate.id));
  assert.ok(!stoppedAdmission.some(frame => frame.type === 'desktop_hook_queue_rejected'));
  assert.ok(!requests.some(row => row.name === 'queued-block'));
  check('initial queue admission sends one private receipt only for an affirmative denial, not fail-closed, abort or late responses');

  const cronStart = parent.frames.length;
  const cron = await parent.call('desktop_cron', {
    action: 'create', sessionId, cron: '* * * * *', prompt: 'HOOK_PROBE:cron-fire',
    recurring: false, durable: false, runAt: Date.now() + 750,
  });
  assert.equal(cron.success, true, cron.error);
  await settle(cronStart);
  frames = parent.frames.slice(cronStart);
  const fired = event(frames, 'cron.fired')[0];
  assert.equal(fired.payload.jobId, cron.data.result.id);
  assert.equal(fired.source, 'cron');
  assert.equal(fired.unattended, true);
  const cronSettled = event(frames, 'cron.settled')[0];
  assert.equal(cronSettled.runId, fired.runId);
  assert.equal(cronSettled.payload.status, 'completed');
  assert.ok(decision(frames, 'before-tool').some(frame => frame.source === 'cron' && frame.path === 'cron-fire.txt'));
  await written('cron-fire.txt');
  check('an actual one-shot Cron admits the unattended prompt, gates its file write and correlates fire with settlement');

  const goalStart = parent.frames.length;
  const goal = await parent.call('prompt', { message: '/goal HOOK_PROBE:goal-complete', desktopHookOrigin: 'local' });
  assert.equal(goal.success, true, goal.error);
  await settle(goalStart);
  frames = parent.frames.slice(goalStart);
  assert.ok(decision(frames, 'before-prompt').some(frame => frame.source === 'goal' && frame.unattended));
  assert.ok(decision(frames, 'before-tool').some(frame => frame.source === 'goal' && frame.toolName === 'update_goal'));
  const goalSettled = event(frames, 'goal.settled');
  assert.equal(goalSettled.length, 1);
  assert.equal(goalSettled[0].payload.status, 'complete');
  assert.equal(goalSettled[0].parentRunId, event(frames, 'run.started')[0].runId);
  check('actual Goal continuation marks its prompt and tool; only the native Goal transition emits settlement');

  setBlockWorkflow(true);
  frames = await turn('workflow-blocked', { message: 'HOOK_PROBE:workflow-blocked ultracode' });
  const testWorkflow = candidates => candidates.find(frame => frame.source === 'workflow' && !frame.lane);
  const blockedWorkflow = testWorkflow(decision(frames, 'before-prompt'));
  assert.ok(blockedWorkflow);
  assert.ok(!decision(frames, 'commit').some(frame => frame.runId === blockedWorkflow.runId));
  assert.ok(!requests.some(row => row.name === 'workflow-node'));
  assert.equal(event(frames, 'workflow.settled').length, 0);
  setBlockWorkflow(false);
  frames = await turn('workflow-pass', { message: 'HOOK_PROBE:workflow-pass ultracode' });
  const workflow = testWorkflow(decision(frames, 'before-prompt'));
  const node = decision(frames, 'before-prompt').find(frame => frame.source === 'workflow' && frame.lane);
  const root = event(frames, 'run.started').find(frame => frame.source === 'local');
  assert.ok(workflow && node && root);
  assert.equal(workflow.sessionId, sessionId);
  assert.equal(workflow.parentRunId, root.runId);
  assert.equal(node.parentRunId, workflow.runId);
  assert.notEqual(node.sessionId, sessionId);
  assert.equal(event(frames, 'workflow.nodeSettled')[0].payload.status, 'completed');
  assert.equal(event(frames, 'workflow.settled')[0].payload.status, 'completed');
  assert.equal(event(frames, 'workflow.nodeSettled')[0].payload.workflowId, event(frames, 'workflow.settled')[0].payload.workflowId);
  assert.ok(requests.some(row => row.lane === 'child' && row.name === 'workflow-node'));
  check('Workflow VM admission is independent of its caller tool and owns the real workflow and child-node settlements');
}

async function verifyPinnedExtension() {
  await usePermissions('approve-for-me');
  const parent = launch();
  assert.equal((await parent.call('get_state')).success, true);
  assert.equal((await parent.run('main-pass')).isError, false);
  await written('main-pass.txt');
  assert.equal((await parent.run('main-guard')).notExecuted?.kind, 'blocked');
  await absent('protected-main.txt');
  check('root control writes, but the native before-hook prevents a matching write');

  for (const scenario of ['child-pass', 'child-guard', 'child-confirm']) await parent.run(scenario);
  await written('child-pass.txt');
  await absent('protected-child.txt');
  await absent('child-confirm.txt');
  const childRows = (await traces()).filter(row => row.child);
  for (const file of ['child-pass.txt', 'protected-child.txt', 'child-confirm.txt'])
    assert.ok(childRows.some(row => row.name === file && row.pid !== parent.pid), `${file} was seen in a real child process`);
  assert.ok(childRows.some(row => row.name === 'child-confirm.txt' && row.stage === 'confirm' && !row.confirmed));
  assert.ok(!parent.dialogs.some(dialog => dialog.title === 'Fixture child confirmation'));
  check('spawned subagent can enforce a loaded before-hook; its blocking UI confirmation is cancelled locally');

  assert.equal((await parent.run('user-stop', true)).notExecuted?.reason, 'aborted_before_start');
  await absent('stop-before-write.txt');
  check('abort while the before-hook is waiting prevents the write even after the hook returns');
  await parent.close();

  await usePermissions('ask');
  const renamed = launch(['--approval-mode', 'confirm', '--tool-override', 'write_file=confirm']);
  assert.equal((await renamed.run('rewrite-unchecked')).isError, false);
  await absent('rewrite-unchecked.txt');
  await written('protected-rewrite-unchecked.txt');
  const approvals = renamed.dialogs.filter(dialog => dialog.title?.startsWith('Approve write_file'));
  assert.equal(approvals.length, 1);
  assert.match(approvals[0].message, /(?:^|\s)path=(?:protected-)?rewrite-unchecked\.txt(?:\s|$)/);
  check('native mutation changes the actual write path', {
    approvalTarget: approvals[0].message.includes('path=protected-') ? 'mutated' : 'original',
  });
  assert.equal((await renamed.run('rewrite-rechecked')).notExecuted?.kind, 'blocked');
  await absent('rewrite-rechecked.txt');
  await absent('protected-rewrite-rechecked.txt');
  check('a fixture-owned check of the final path can stop the rewritten call before any write');
  await renamed.close();

  await usePermissions('approve-for-me');
  const denied = launch(['--tool-override', 'write_file=deny']);
  assert.deepEqual((await denied.run('step-deny')).notExecuted, { kind: 'blocked', by: 'permission_rule' });
  await absent('step-deny.txt');
  check('the built-in deny prevents the write regardless of trusted extension ordering', {
    extensionSawProposal: (await traces()).some(row => row.name === 'step-deny.txt'),
  });
  await denied.close();
}

try {
  if (bridgeMode) await verifyBridge();
  else await verifyPinnedExtension();
  assert.deepEqual(modelErrors, []);
  assert.deepEqual(diagnostics, []);
  await writeFile(join(output, 'verification.json'), JSON.stringify({
    status: 'passed', runtime: manifest.commit, node: manifest.node, checks, requests, traces: await traces(),
    scope: bridgeMode
      ? 'Real Step Code RPC bridge and child processes with a fixture host and loopback model; not Electron plugin routing or OS sandbox.'
      : 'Real Step Code RPC and child processes; trusted verification extension and loopback model; not DFSC plugin routing or OS sandbox.',
  }, null, 2) + '\n');
} catch (error) {
  await writeFile(join(output, 'verification.json'), JSON.stringify({
    status: 'failed', error: error.message, modelErrors, diagnostics, checks, requests, traces: await traces(),
  }, null, 2) + '\n');
  throw error;
} finally {
  await Promise.all([...active].map(child => child.close()));
  server.closeAllConnections();
  await new Promise(done => server.close(done));
  await removeTestProfile(profile);
}
