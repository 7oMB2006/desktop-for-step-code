import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ConnectorJsonStore, directoryIdentity } from '../electron/external-connector-gateway';
import { randomBytes } from 'node:crypto';
import { WorkerAcp } from '../electron/worker-acp';
import { requestWorker, serveWorkerChannel } from '../electron/worker-channel';
import { WorkerHost } from '../electron/worker-host';
import { unsealConnection } from '../electron/worker-key';
import { buildWindowsWorkerKey } from './build-windows-resident-job.mjs';
import { acpChannel } from '../electron/worker-client';
import { WorkerTasks } from '../electron/worker-tasks';
import { createWorkerIdentity } from '../electron/worker-transport';
import { startWorkerRuntime } from '../electron/worker-runtime';
import { checkWorkerSource, runWorkerCases } from '../electron/worker-check';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';

async function verifyRoutes(runtime: string, profile: string) {
  const keyHelper = join(profile, 'windows-worker-key.exe');
  await buildWindowsWorkerKey(keyHelper);
  const route = { id: 'f'.repeat(64), model: 'fixture-custom', provider: 'Fixture provider', efforts: ['high'] };
  const requests: { model: string; effort?: string; text: string; url: string }[] = [];
  const host = new WorkerHost({
    root: join(profile, 'route-host'), keyHelper, runtime, available: () => true, allowed: () => false,
    encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString(),
    account: () => ({ id: 'fixture', channel: 'plan', endpoint: 'https://fixture.invalid/v1', key: 'fake',
      limits: { source: 'configured', contextWindow: 65536, maxTokens: 8192 } }),
    sources: () => [{ route, mapping: { high: 'medium' }, account: {
      id: route.id, channel: 'custom', endpoint: 'https://custom.invalid/v1', key: 'other',
      limits: { source: 'configured', contextWindow: 65536, maxTokens: 8192 },
    } }],
    request: async (url, init) => {
      const body = JSON.parse(String(init.body));
      assert.equal(body.stream_options?.include_usage, true);
      requests.push({ model: body.model, effort: body.reasoning_effort, text: JSON.stringify(body.messages), url });
      const usage = { prompt_tokens: 21, completion_tokens: 3, total_tokens: 24 };
      const chunk = { id: 'answer', object: 'chat.completion.chunk', created: 1, model: body.model,
        ...(requests.length === 1 && { usage }),
        choices: [{ index: 0, delta: { role: 'assistant', content: `answer-${requests.length}` }, finish_reason: 'stop',
          ...(requests.length === 2 && { usage }) }] };
      const snapshots = requests.length === 1 ? [0, 1, 3].map(output => {
        const input = output ? usage.prompt_tokens : 0;
        return { ...chunk, choices: [{ index: 0, delta: { content: '' }, finish_reason: '' }],
          usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output } };
      }) : [];
      const stream = [...snapshots, chunk].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('');
      return new Response(stream + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  try {
    await host.initialize();
    await host.action({ type: 'enable' });
    const pair = { type: 'pair', binding: host.snapshot().binding, name: 'test', preset: 'custom',
      model: 'step-5', projects: [], scratch: true, background: false, dailyLimit: 3 };
    await assert.rejects(host.action({ ...pair, routes: ['a'.repeat(64)] }), /stale/);
    const [client] = (await host.action({ ...pair, routes: [route.id] })).clients;
    const conn = await unsealConnection(keyHelper, JSON.parse(await readFile(client.connection, 'utf8')));
    const call = (op: Parameters<typeof requestWorker>[1]) => requestWorker(conn, op) as Promise<any>;
    assert.deepEqual((await call({ method: 'discover' })).routes[1], route);
    const run = async (op: Parameters<typeof requestWorker>[1]) => {
      const ref = await call(op);
      let cursor = 0;
      const deadline = Date.now() + 60000;
      for (;;) {
        assert.ok(Date.now() < deadline, 'route fixture timed out');
        const update = await call({ method: 'wait', ...ref, cursor });
        if (update.stopReason) { assert.equal(update.stopReason, 'end_turn'); break; }
        cursor = update.cursor;
      }
      return ref;
    };
    const one = await run({ method: 'dispatch', key: 'route1', workspace: { mode: 'scratch' }, worker: 'default', message: 'first-only' });
    const first = await call({ method: 'result', ...one });
    assert.equal(first.summary, 'answer-1');
    assert.equal(first.evidence.requests, 1);
    assert.equal(first.evidence.reported, 1);
    assert.equal(first.evidence.inputTokens, 21);
    assert.equal(first.evidence.outputTokens, 3);
    assert.equal(first.evidence.usageGaps, undefined);
    const two = await run({ method: 'send', taskId: one.taskId, previousAttempt: one.attemptId, key: 'route2',
      message: 'second-only', route: route.id, effort: 'high' });
    const second = await call({ method: 'result', ...two });
    assert.equal(second.evidence.reported, 1);
    assert.equal(second.evidence.outputTokens, 3);
    const three = await run({ method: 'send', taskId: one.taskId, previousAttempt: two.attemptId, key: 'route3', message: 'follow-up' });
    assert.deepEqual(requests.map(r => [r.model, r.effort]), [['step-5', undefined], [route.model, 'medium'], [route.model, undefined]]);
    assert.equal(requests[1].url, 'https://custom.invalid/v1/chat/completions');
    assert.doesNotMatch(requests[1].text, /first-only|answer-1/u);
    assert.match(requests[2].text, /answer-2/u);
    const result = await call({ method: 'result', ...three });
    assert.equal(result.evidence.requests, 1);
    assert.deepEqual(result.evidence.usageGaps, { missing: 1 });
    assert.equal(result.evidence.reported, 0);
    assert.equal(result.evidence.inputTokens, undefined);
    assert.equal(result.checkpoint.reason, 'requests');
    await assert.rejects(call({ method: 'accept', ...three }), /partial-result/);
    assert.ok((await call({ method: 'accept', ...three, acceptPartial: true })).accepted);
    assert.equal((await call({ method: 'discover' })).dailyRemaining, 0);
    const scoped = (await host.action({ ...pair, name: 'pool', routes: [route.id], poolDefault: route.id })).clients
      .find(item => item.name === 'pool')!;
    const scopedConn = await unsealConnection(keyHelper, JSON.parse(await readFile(scoped.connection, 'utf8')));
    const scopedCall = (op: Parameters<typeof requestWorker>[1]) => requestWorker(scopedConn, op) as Promise<any>;
    assert.deepEqual((await scopedCall({ method: 'discover' })).routes, [{ ...route, preferred: true }]);
    const receipt = await scopedCall({ method: 'dispatch', key: 'pool', worker: 'default', workspace: { mode: 'scratch' }, message: 'pool-default' });
    const update = await scopedCall({ method: 'wait', ...receipt, cursor: 0 });
    assert.ok(update.stopReason || update.cursor > 0);
    assert.equal(requests.at(-1)?.model, route.model);
    assert.match(requests.at(-1)!.text, /pool-default/);
    console.log('Worker routes: pairing, switched SDK context, effort mapping, daily cap and checkpoint passed (mock providers)');
  } finally { await host.shutdown(); }
}

async function verify() {
  const unpacked = process.env.DFSC_VERIFY_WORKER_PACKAGE;
  const runtime = unpacked ? resolve(unpacked, 'resources/runtime') : resolve('runtime');
  const profile = await mkdtemp(join(tmpdir(), 'dfsc-worker-sdk-'));
  const home = join(profile, 'home'), repo = join(profile, 'repo');
  await mkdir(home);
  await mkdir(repo);
  const check = (path: string, source: string, current = () => true, signal = new AbortController().signal) =>
    checkWorkerSource(runtime, home, path, source, current, signal);
  const valid = await check('--eval.mjs', 'throw new Error("not executed"); export default 1');
  assert.equal(valid.exitCode, 0);
  assert.equal(valid.command, 'node --check --input-type=module -');
  const invalid = await check('broken.cjs', 'const example = 1;\nconst secretSource = ;');
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.line, 2);
  assert.doesNotMatch(JSON.stringify(invalid), /secretSource|SyntaxError/u);
  for (const path of ['task.cmd', 'x.cjs\n', 'bad\u202E.js', 'job.js.txt', 'x'.repeat(510) + '.js'])
    await assert.rejects(check(path, 'true'), /unavailable/);
  await assert.rejects(check('x.js', 'x'.repeat(65537)), /unavailable/);
  let calls = 0;
  await assert.rejects(check('x.js', 'true', () => ++calls === 1), /unavailable/);
  const abort = new AbortController();
  const interrupted = check('x.js', 'true', () => true, abort.signal);
  abort.abort();
  await assert.rejects(interrupted, /unavailable/);
  console.log('Validator: fixed stdin, syntax status, bounded diagnostics, revocation and cancellation passed');
  const subject = await readFile('src/plugin-frontend-capabilities.mjs', 'utf8');
  const cases = JSON.stringify(['agent.task', 'account.voices', 'agent.shell', null].map((v, i) =>
    ({ name: 'frontendPermission', args: [v], expected: i < 2 })));
  const run = (source: string, raw = cases, current = () => true, signal = new AbortController().signal) =>
    runWorkerCases(runtime, home, 'subject.mjs', source, raw, current, signal);
  assert.deepEqual((await run(subject)).failed, []);
  assert.deepEqual((await run('export function frontendPermission(){return false}')).failed, [1, 2]);
  for (const raw of ['[]', '{}', 'not-json', '[{"name":"x","args":[{}],"expected":true}]'])
    await assert.rejects(run(subject, raw), /unavailable/);
  for (const source of ['import "node:fs";', 'throw Error("private");', 'while(true){}',
    'new ArrayBuffer(32*1024*1024);', 'process.exit(0);', 'fetch("no-host");', 'require("fs");'])
    await assert.rejects(run(source + subject), /unavailable/);
  let checks = 0;
  await assert.rejects(run(subject, cases, () => ++checks === 1), /unavailable/);
  const cancelCases = new AbortController();
  const pending = run('while(true){}' + subject, cases, () => true, cancelCases.signal);
  cancelCases.abort();
  await assert.rejects(pending, /unavailable/);
  console.log('QuickJS: DFSC frontendPermission 4/4, mutation, invalid data, imports, host APIs, limits, stale and aborted runs passed');
  await writeFile(join(repo, 'note.txt'), 'unmatched-private-line\r\nknown-file-content');
  await writeFile(join(repo, 'read.txt'), 'regular-read-content');
  await writeFile(join(repo, 'long.txt'), 'excluded-first\n' + '测试材料'.repeat(35).concat('\n').repeat(120));
  await writeFile(join(profile, 'outside.txt'), 'forbidden-outside-content');
  for (const folder of [home, repo]) for (const name of ['AGENTS.md', 'SYSTEM.md', 'APPEND_SYSTEM.md'])
    await writeFile(join(folder, name), 'FORBIDDEN-AUTOCONTEXT');
  const directory = await directoryIdentity(repo);
  let n = 0;
  let validating = false, validatorRequests = 0;
  let pressure = false, pressureRequests = 0;
  const errors: unknown[] = [];
  const cancel = new AbortController();
  const model = createServer(async (request, response) => {
    try {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      assert.ok(!raw.includes('FORBIDDEN-AUTOCONTEXT'));
      assert.ok(body.messages.some((m: any) => ['system', 'developer'].includes(m.role) && m.content.includes('WORKER-MODULE')));
      assert.ok(!body.messages.some((m: any) => m.role === 'user' && JSON.stringify(m).includes('WORKER-MODULE')));
      assert.deepEqual(body.tools.map((t: any) => t.function.name).sort(), validating
        ? ['dfsc_check_syntax', 'dfsc_list_files', 'dfsc_read_file', 'dfsc_run_cases']
        : ['dfsc_list_files', 'dfsc_read_file', 'dfsc_search_file']);
      assert.doesNotMatch(raw, /unmatched-private-line|forbidden-outside-content/);
      const messages = body.messages;
      const tool = messages.filter((m: any) => m.role === 'tool').at(-1);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (delta: object, finish_reason: string | null = null) => response.write(`data: ${JSON.stringify({
        id: 'test', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`);
      send({ role: 'assistant', content: '' });
      if (pressure) {
        pressureRequests++;
        assert.equal(body.max_completion_tokens ?? body.max_tokens, 8192);
        assert.doesNotMatch(raw, /excluded-first/);
        if (pressureRequests === 2) assert.match(JSON.stringify(tool), /More available: offset=41/);
        if (pressureRequests <= 6) {
          send({ tool_calls: [{ index: 0, id: `read-${pressureRequests}`, type: 'function',
            function: { name: 'dfsc_read_file', arguments: JSON.stringify({ path: 'long.txt', offset: 1, limit: 40 }) } }] }, 'tool_calls');
        } else {
          assert.match(raw, /Earlier tool output clipped/);
          assert.match(raw, /测试材料/);
          if (pressureRequests === 8) assert.match(raw, /first-summary/);
          send({ content: pressureRequests === 7 ? 'first-summary' : 'reworked' }, 'stop');
        }
        response.write('data: {"choices":[],"usage":{"prompt_tokens":62000,"completion_tokens":20,"total_tokens":62020}}\n\n');
        response.end('data: [DONE]\n\n');
        return;
      }
      if (validating) {
        validatorRequests++;
        if (validatorRequests === 1) {
          send({ tool_calls: [{ index: 0, id: 'direct-cases', type: 'function',
            function: { name: 'dfsc_run_cases', arguments: JSON.stringify({ path: 'test.mjs' }) } }] }, 'tool_calls');
        } else {
          if (validatorRequests === 2) assert.match(JSON.stringify(tool), /File unavailable/);
          send({ content: validatorRequests === 2 ? 'denied' : 'still-active' }, 'stop');
        }
        response.end('data: [DONE]\n\n');
        return;
      }
      n++;
      if (n <= 4) {
        if (n === 2) {
          assert.match(JSON.stringify(tool), /known-file-content/);
          assert.match(JSON.stringify(tool), /line\\":2/);
        }
        if (n === 3) assert.match(JSON.stringify(tool), /File unavailable/);
        if (n === 4) assert.match(JSON.stringify(tool), /regular-read-content/);
        const [name, args] = [
          ['dfsc_search_file', { path: 'note.txt', query: 'known-file' }],
          ['dfsc_search_file', { path: '../outside.txt', query: 'outside' }],
          ['dfsc_read_file', { path: 'read.txt' }],
          ['run_command', { command: 'echo forbidden' }],
        ][n - 1];
        send({ tool_calls: [{ index: 0, id: `tool-${n}`, type: 'function',
          function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls');
      } else if (n === 5) {
        assert.match(JSON.stringify(tool), /not found|unknown|not available|does not exist/i);
        send({ content: 'verified' }, 'stop');
      } else if (n === 6) {
        assert.match(raw, /verified/);
        cancel.abort();
        return;
      } else send({ content: 'continued' }, 'stop');
      response.end('data: [DONE]\n\n');
    } catch (error) { errors.push(error); response.destroy(); }
  });
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  const address = model.address();
  assert.ok(address && typeof address !== 'string');
  let worker: ReturnType<typeof startWorkerRuntime> | undefined;
  const tasks = await WorkerTasks.open(new ConnectorJsonStore(profile, 'tasks.json'), () => ({
    current: () => true, revision: '1', projects: [{ directory, id: 'repo', access: 'read', isolated: false }],
    scratch: false, workers: new Map([[validating ? 'validator' : 'explorer', 'read']]),
  }), async execution => {
    worker ??= startWorkerRuntime(runtime, home, { model: 'fixture', token: 'isolated-fixture',
      baseUrl: `http://127.0.0.1:${address.port}/v1` }, execution.taskId, execution.worker, 'WORKER-MODULE');
    return worker.execute(execution);
  });
  const endpoint = randomBytes(16).toString('hex');
  const host = await createWorkerIdentity('host'), identity = await createWorkerIdentity('client');
  const server = await serveWorkerChannel(endpoint, host, new Map([['client', identity.cert]]), tasks.handle);
  const updates: any[] = [];
  const open = () => new WorkerAcp(acpChannel({ endpoint, hostCert: host.cert, identity }), (e: any) => updates.push(e.params.update));
  let agent = open();
  const timer = setTimeout(() => void worker?.dispose(), 35000);
  try {
    const rpc = (method: string, params: object, id?: string) => agent.receive({ jsonrpc: '2.0', method, params, id });
    await rpc('initialize', { protocolVersion: 1 }, 'init');
    const start = async () => (await rpc('session/new', { cwd: directory.path, mcpServers: [] }, 'new') as any).result.sessionId;
    let sessionId = await start();
    assert.equal(worker, undefined);
    cancel.signal.addEventListener('abort', () => void rpc('session/cancel', { sessionId }));
    const run = async (text: string, stopReason: string) => assert.deepEqual(
      await rpc('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }, text),
      { jsonrpc: '2.0', id: text, result: { stopReason } });
    await run('inspect', 'end_turn');
    assert.deepEqual(updates.slice(0, 2).map(u => [u.sessionUpdate, u.status]),
      [['tool_call', 'in_progress'], ['tool_call_update', 'completed']]);
    assert.equal(updates[0].toolCallId, updates[1].toolCallId);
    assert.equal(updates[0].kind, 'search');
    assert.equal(updates[3].status, 'failed');
    assert.equal(updates[5].status, 'completed');
    assert.doesNotMatch(JSON.stringify(updates), /known-file|note\.txt/);
    await run('hold', 'cancelled');
    await run('continue', 'end_turn');
    assert.equal(updates.map(u => u.content?.text).join(''), 'verifiedcontinued');
    assert.equal(n, 7);
    agent.close();
    await worker?.dispose();
    worker = undefined;
    validating = true;
    updates.length = 0;
    agent = open();
    await rpc('initialize', { protocolVersion: 1 }, 'init');
    sessionId = await start();
    await run('check-direct', 'end_turn');
    assert.equal(updates[0].kind, 'other');
    assert.equal(updates[1].status, 'failed');
    await run('follow-up', 'end_turn');
    assert.equal(updates.map(u => u.content?.text).join(''), 'deniedstill-active');
    assert.equal(validatorRequests, 3);
    pressure = true;
    await run('read pages', 'end_turn');
    await run('summarize earlier evidence', 'end_turn');
    assert.equal(pressureRequests, 8);
    assert.match(updates.map(u => u.content?.text).join(''), /first-summaryreworked/);
    const overflow = await rpc('session/prompt', { sessionId, prompt: [{ type: 'text', text: '测'.repeat(25000) }] }, 'overflow') as any;
    assert.equal(overflow.result?.stopReason, 'max_tokens');
    assert.equal(pressureRequests, 8);
    console.log('Worker: bounded pages, projected tool history and follow-up answer room with stale usage passed');
    console.log('ACP: bounded Explorer search, denied traversal and direct Validator cases refusal with continuation passed');
    console.log('Step SDK: actual restricted tools, forbidden command, auto-context isolation, cancellation and follow-up passed (mock model)', runtime);
    clearTimeout(timer);
    await verifyRoutes(runtime, profile);
  } finally {
    clearTimeout(timer);
    agent.close();
    await server.close();
    await worker?.dispose();
    model.closeAllConnections();
    model.close();
    await removeTestProfile(profile);
    if (errors.length) throw errors[0];
  }
}
void verify().catch(error => { console.error(error); process.exitCode = 1; });
