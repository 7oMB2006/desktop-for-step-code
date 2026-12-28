import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { verifyCodex } from './worker-codex-fixture.mjs';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { ConnectorJsonStore } from '../electron/external-connector-gateway';
import { requestWorker, serveWorkerChannel } from '../electron/worker-channel';
import { bindWorkerProject } from '../electron/worker-projects';
import { workerProtocol } from '../electron/worker-protocol';
import { WorkerTasks } from '../electron/worker-tasks';
import { WorkerHost } from '../electron/worker-host';
import { createWorkerIdentity } from '../electron/worker-transport';
import { sealConnection } from '../electron/worker-key';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';
import { Client } from '../../Step-Code/packages/coding-agent/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';

const unpacked = process.env.DFSC_VERIFY_WORKER_PACKAGE;
const resources = resolve(unpacked || '.', 'resources');
const tools = unpacked ? join(resources, 'workers') : resolve('dist');
const entry = join(tools, 'dfsc.cjs');
const node = unpacked ? join(resources, 'runtime/node/node.exe') : process.execPath;
const helper = join(tools, 'windows-worker-key.exe');

async function verifyPackage() {
  const sha = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex');
  const manifest = JSON.parse(await readFile('runtime/manifest.json', 'utf8'));
  const files = new Map([
    [entry, await sha('dist/dfsc.cjs')], [helper, await sha('dist/windows-worker-key.exe')],
    [node, manifest.nodeSha256], [join(resources, 'runtime/manifest.json'), await sha('runtime/manifest.json')],
    [join(resources, 'runtime/worker-restricted.mjs'), manifest.workerRestrictedSha256],
    [join(resources, 'runtime/worker-cases.cjs'), manifest.workerCasesSha256],
    [join(resources, 'runtime/windows-worker-read.exe'), manifest.windowsWorkerReadSha256],
    [join(resources, 'runtime/windows-worker-edit.exe'), manifest.windowsWorkerEditSha256],
  ]);
  for (const [path, hash] of files) assert.equal(await sha(path), hash, path);
  console.log('Packaged worker files verified:', Object.fromEntries(files));
}

async function verifyMcp(path: string, requestDirectory?: string) {
  const client = new Client({ name: 'dfsc-test', version: '1' });
  const child = spawn(node, [entry, 'mcp', '--connection', path], { windowsHide: true });
  const closed = once(child, 'close');
  const timer = setTimeout(() => child.kill(), 20000);
  const lines = createInterface({ input: child.stdout });
  try {
    await client.connect({
      async start() { lines.on('line', line => this.onmessage?.(JSON.parse(line))); },
      async send(packet) { child.stdin.write(JSON.stringify(packet) + '\n'); },
      async close() { child.stdin.end(); await closed; this.onclose?.(); },
    });
    const names = (await client.listTools()).tools.map(t => t.name);
    const expected = ['accept', 'cancel', 'discover', 'dispatch', 'dispose', 'propose', 'result', 'send', 'status', 'wait'];
    // WorkerHost advertises batch status; the bare WorkerTasks test server does not.
    if (requestDirectory) expected.push('request_access', 'batch_status');
    assert.deepEqual(names.sort(), expected.sort().map(n => `dfsc_${n}`));
    const call = async (name: string, args: object) => {
      const reply = await client.callTool({ name: `dfsc_${name}`, arguments: { ...args } });
      assert.ok(!reply.isError && Array.isArray(reply.content));
      return JSON.parse(reply.content[0].text);
    };
    if (requestDirectory) {
      const brief = await call('discover', { view: 'brief' });
      assert.equal(brief.batchStatus, 16);
      assert.equal(brief.profiles, undefined);
      assert.deepEqual(await call('batch_status', { items: [{ taskId: 'missing' }] }),
        { items: [{ taskId: 'missing', phase: 'unavailable' }] });
      const request = { key: 'request', reason: 'Inspect fixture', cwd: requestDirectory };
      const result = await call('request_access', request);
      assert.equal(result.state, 'pending');
      assert.deepEqual(await call('request_access', request), result);
      assert.deepEqual((await call('discover', {})).projects, []);
      console.log('MCP SDK: opt-in directory request reached WorkerHost without a model or implicit access');
      return;
    }
    const { profiles, workers } = await call('discover', {});
    assert.deepEqual(workers, ['explorer']);
    const { profileRevision, id: worker } = profiles[0];
    assert.deepEqual((await call('discover', { afterInstance: 'task-1' })).instances, []);
    assert.match(profileRevision, /^[a-f0-9]{64}$/u);
    const params = { key: 'sample', worker, workspace: { mode: 'direct', project: 'repo' }, message: 'locate', profileRevision };
    const denied = await client.callTool({ name: 'dfsc_dispatch', arguments: { ...params, worker: 'default' } });
    assert.equal(denied.isError, true);
    assert.match(JSON.stringify(denied.content), /worker:scope/u);
    const stale = await client.callTool({ name: 'dfsc_dispatch', arguments: { ...params, profileRevision: '0'.repeat(64) } });
    assert.equal(stale.isError, true);
    assert.match(JSON.stringify(stale.content), /worker:stale/u);
    const ref = await call('dispatch', params);
    assert.deepEqual(await call('dispatch', params), ref);
    const cli = spawn(node, [entry, 'run', '--json', '--connection', path], { windowsHide: true });
    const exit = once(cli, 'close');
    cli.stdin.end(JSON.stringify({ protocol: workerProtocol, method: 'result', params: { taskId: ref.taskId } }));
    let output = '';
    for await (const chunk of cli.stdout) output += chunk;
    assert.deepEqual(await exit, [0, null]);
    const answer = JSON.parse(output);
    assert.equal(answer.protocol, workerProtocol);
    assert.equal(answer.result.attemptId, ref.attemptId);
    assert.equal(answer.result.profileRevision, profileRevision);
    assert.equal(answer.result.summary, 'reply:locate');
    const next = await call('send', { key: 'rework', taskId: ref.taskId, previousAttempt: ref.attemptId, message: 'verify' });
    assert.equal(next.taskId, ref.taskId);
    assert.notEqual(next.attemptId, ref.attemptId);
    assert.equal((await call('result', ref)).summary, 'reply:locate');
    assert.equal((await call('accept', next)).accepted, true);
    assert.equal((await call('dispose', { ...next, action: 'recycle' })).approval, 'pending');
    console.log('MCP SDK + CLI: discovery, dispatch, replay, result, rework and acceptance passed (mock executor)');
  } finally {
    await client.close();
    child.stdin.end();
    const status = await closed;
    clearTimeout(timer);
    assert.deepEqual(status, [0, null]);
  }
}

async function verifyAcpSdk(prefix: string, cwd: string, connection: string) {
  const sdk = createRequire(resolve(prefix, 'package.json')).resolve('@agentclientprotocol/sdk');
  const acp = await import(pathToFileURL(sdk).href);
  const child = spawn(node, [entry, 'acp', '--connection', connection],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(child, 'close');
  const timer = setTimeout(() => child.kill(), 20000);
  try {
    const stream = acp.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
    const client = acp.client().connect(stream);
    const agent = client.agent;
    const hello = await agent.request('initialize', { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
    assert.equal(hello.protocolVersion, 1);
    assert.equal(hello.agentCapabilities.loadSession, false);
    await assert.rejects(agent.buildSession(cwd).withAdditionalDirectories([prefix]).start(), { code: -32602 });
    const session = await agent.buildSession(cwd).start();
    try {
      for (const text of ['sdk-tools', 'hold', 'continue']) {
        const [turn] = await Promise.all([session.prompt(text), (async () => {
          if (text === 'sdk-tools') {
            for (const kind of ['read', 'search']) {
              const started = await session.nextUpdate(), finished = await session.nextUpdate();
              assert.equal(started.update.sessionUpdate, 'tool_call');
              assert.equal(started.update.status, 'in_progress');
              assert.equal(started.update.kind, kind);
              assert.equal(finished.update.sessionUpdate, 'tool_call_update');
              assert.equal(finished.update.toolCallId, started.update.toolCallId);
              assert.equal(finished.update.status, 'completed');
            }
          }
          const update = await session.nextUpdate();
          assert.equal(update.kind, 'session_update');
          assert.equal(update.update.content.text, `reply:${text}`);
          if (text === 'hold') await agent.notify('session/cancel', { sessionId: session.sessionId });
        })()]);
        assert.equal(turn.stopReason, text === 'hold' ? 'cancelled' : 'end_turn');
        assert.equal((await session.nextUpdate()).kind, 'stop');
      }
    } finally { session.dispose(); }
    child.stdin.end();
    await client.closed;
    assert.deepEqual(await closed, [0, null]);
    console.log('ACP SDK: extra directory refused, session, tool progress, streaming, cancel, continuation and EOF passed (mock executor)');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
    clearTimeout(timer);
  }
}

async function verify() {
  if (unpacked) await verifyPackage();
  const profile = await mkdtemp(join(tmpdir(), 'dfsc-worker-acp-'));
  const root = join(profile, 'repo');
  await mkdir(root);
  const project = await bindWorkerProject(root, { id: 'repo', access: 'read', isolated: false });
  const [host, a, b] = await Promise.all([
    createWorkerIdentity('host'), createWorkerIdentity('client'), createWorkerIdentity('client'),
  ]);
  const endpoint = randomBytes(16).toString('hex');
  const config = { endpoint, identity: a, hostCert: host.cert, protocol: workerProtocol };
  const sealed = await sealConnection(helper, config);
  assert.doesNotMatch(JSON.stringify(sealed), /PRIVATE KEY|CERTIFICATE/);
  await new ConnectorJsonStore(profile, 'connection.json').save(sealed);
  const calls: string[] = [];
  const tasks = await WorkerTasks.open(new ConnectorJsonStore(profile, 'journal.json'), () => ({
    model: 'step-5', profiles: new Map([['explorer', { name: 'Explorer', instructions: '' }]]),
    projects: [project], workers: new Map([['explorer', 'read']]), revision: 'one', scratch: false, current: () => true,
    releaseWriter: async () => {}, hasWriter: () => false,
  }), async execution => {
    assert.equal(execution.caller, 'a');
    assert.equal(execution.worker, 'explorer');
    calls.push(execution.taskId);
    if (execution.message === 'sdk-tools') {
      for (const action of ['read', 'search'] as const) {
        const id = randomUUID();
        execution.progress({ id, action, status: 'in_progress' });
        execution.progress({ id, action, status: 'completed' });
      }
    }
    execution.publish(`reply:${execution.message}`);
    if (execution.message === 'hold') {
      await once(execution.signal, 'abort');
      return 'cancelled';
    }
    return 'end_turn';
  });
  const server = await serveWorkerChannel(endpoint, host, new Map([['a', a.cert], ['b', b.cert]]), tasks.handle);
  const child = spawn(node, [entry, 'acp', '--connection', join(profile, 'connection.json')],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(child, 'close');
  const timer = setTimeout(() => child.kill(), 20000);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const read = async () => {
    const line = await lines.next();
    assert.ok(!line.done, 'unexpected ACP EOF');
    return JSON.parse(line.value);
  };
  const send = (method: string, params: object, id?: number) =>
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params, id }) + '\n');
  try {
    const extension = 'dfsc.dev/worker-resume';
    send('initialize', { protocolVersion: 1, clientCapabilities: {}, _meta: { [extension]: 1 } }, 0);
    const initialized = (await read()).result;
    assert.equal(initialized.protocolVersion, 1);
    assert.equal(initialized._meta[extension], 1);
    send('session/new', { cwd: project.directory.path, mcpServers: [] }, 1);
    const { sessionId } = (await read()).result;
    assert.ok(sessionId);
    let receipt;
    for (const [id, text] of ['inspect', 'hold', 'continue'].entries()) {
      send('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }, id + 2);
      const update = await read();
      assert.equal(update.method, 'session/update');
      assert.equal(update.params.sessionId, sessionId);
      assert.equal(update.params.update.content.text, `reply:${text}`);
      if (text === 'hold') send('session/cancel', { sessionId });
      const reply = await read();
      receipt = reply.result._meta[extension];
      assert.equal(receipt.taskId, calls[0]);
      assert.deepEqual(reply, { jsonrpc: '2.0', id: id + 2,
        result: { stopReason: text === 'hold' ? 'cancelled' : 'end_turn', _meta: { [extension]: receipt } } });
    }
    assert.equal(calls.length, 3);
    assert.equal(new Set(calls).size, 1);
    await assert.rejects(requestWorker({ ...config, identity: b }, { method: 'result', taskId: calls[0] }), /worker:scope/);
    await tasks.transfer(receipt.taskId, receipt.attemptId, { stop: false }, () => true);
    const generation = tasks.localRows(() => ({ caller: 'a', model: 'step-5', project: 'repo', cwd: root }))[0].generation!;
    send('_dfsc/resume', { ...receipt, cwd: root }, 6);
    assert.equal((await read()).error.code, -32000);
    await tasks.transfer(receipt.taskId, receipt.attemptId, { generation }, () => true);
    send('_dfsc/resume', { ...receipt, cwd: root }, 7);
    const resumed = (await read()).result.sessionId;
    assert.ok(resumed && resumed !== sessionId);
    send('_dfsc/resume', { ...receipt, cwd: root }, 8);
    assert.equal((await read()).result.sessionId, resumed);
    assert.equal(calls.length, 3);
    send('session/prompt', { sessionId: resumed, prompt: [{ type: 'text', text: 'after-return' }] }, 9);
    assert.equal((await read()).params.update.content.text, 'reply:after-return');
    assert.equal((await read()).result._meta[extension].taskId, receipt.taskId);
    assert.equal(calls.length, 4);
    child.stdin.end();
    assert.deepEqual(await closed, [0, null]);
    console.log('ACP stdio: 4 turns, cancellation, caller isolation, takeover, negotiated handback and EOF passed (mock executor)');
    await verifyMcp(join(profile, 'connection.json'));
    assert.equal(calls.length, 6);
    if (process.env.DFSC_VERIFY_CODEX_EXE) {
      await verifyCodex({ exe: process.env.DFSC_VERIFY_CODEX_EXE, profile, cwd: root, node, entry,
        connection: join(profile, 'connection.json'), expected: 'reply:probe' });
      assert.equal(calls.length, 7);
    }
    if (process.env.DFSC_VERIFY_ACP_SDK) {
      const start = calls.length;
      await verifyAcpSdk(process.env.DFSC_VERIFY_ACP_SDK, root, join(profile, 'connection.json'));
      assert.equal(calls.length - start, 3);
      assert.equal(new Set(calls.slice(start)).size, 1);
      assert.ok(!calls.slice(0, start).includes(calls[start]));
    }
    const owner = new WorkerHost({ root: join(profile, 'owner'), keyHelper: helper, runtime: '', available: () => true,
      allowed: () => false, eligible: value => value === root,
      account: () => ({ id: 'fixture', channel: 'fixture', endpoint: '', key: '' }),
      request: async () => assert.fail('unexpected model request'),
      encrypt: value => Buffer.from(value).reverse(), decrypt: value => Buffer.from(value).reverse().toString() });
    try {
      await owner.initialize();
      await owner.action({ type: 'enable' });
      const [client] = (await owner.action({ type: 'pair', binding: owner.snapshot().binding, name: 'MCP fixture',
        preset: 'custom', projects: [], onDemand: true, background: false, model: 'step-5' })).clients;
      await verifyMcp(client.connection, root);
      assert.equal(owner.index().pendingAccess, 1);
    } finally { await owner.shutdown(); }
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
    await server.close();
    await removeTestProfile(profile);
  }
}

void verify().catch(error => { console.error(error); process.exitCode = 1; });
