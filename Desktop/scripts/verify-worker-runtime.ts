import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ConnectorJsonStore, directoryIdentity } from '../electron/external-connector-gateway';
import { randomBytes } from 'node:crypto';
import { WorkerAcp } from '../electron/worker-acp';
import { serveWorkerChannel } from '../electron/worker-channel';
import { acpChannel } from '../electron/worker-client';
import { WorkerTasks } from '../electron/worker-tasks';
import { createWorkerIdentity } from '../electron/worker-transport';
import { startWorkerRuntime } from '../electron/worker-runtime';
import { checkWorkerSource, runWorkerCases } from '../electron/worker-check';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';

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
  await writeFile(join(profile, 'outside.txt'), 'forbidden-outside-content');
  for (const folder of [home, repo]) for (const name of ['AGENTS.md', 'SYSTEM.md', 'APPEND_SYSTEM.md'])
    await writeFile(join(folder, name), 'FORBIDDEN-AUTOCONTEXT');
  const directory = await directoryIdentity(repo);
  let n = 0;
  let validating = false, validatorRequests = 0;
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
    console.log('ACP: bounded Explorer search, denied traversal and direct Validator cases refusal with continuation passed');
    console.log('Step SDK: actual restricted tools, forbidden command, auto-context isolation, cancellation and follow-up passed (mock model)', runtime);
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
