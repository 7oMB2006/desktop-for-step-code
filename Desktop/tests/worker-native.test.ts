import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { directoryIdentity } from '../electron/external-connector-gateway';
import { isolatedEnvironment } from '../electron/runtime';
import { WorkerNativeRuntime, nativeHistory } from '../electron/worker-native';
import { WorkerTasks, type Attempt, type WorkerGrant } from '../electron/worker-tasks';
import { WorkerJournal } from '../electron/worker-journal';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';

test('revoke during native startup waits for exit and never publishes a late writer', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-native-race-'));
  t.after(() => removeTestProfile(root));
  const directory = await directoryIdentity(root);
  const isolation = { directory, base: 'b'.repeat(40), branch: 'dfsc-task-race' };
  const seed: Attempt = { taskId: 'race', attemptId: 'turn', generation: randomUUID(), keyHash: 'one',
    inputHash: 'two', caller: 'fixture', revision: 'one', worker: 'repair', workspace: { mode: 'isolated', project: 'lab' },
    projectId: 'lab', isolation, phase: 'end_turn', accepted: false, control: 'local', release: 'confirmed', createdAt: 1 };
  const project = { id: 'lab', directory, access: 'read' as const, isolated: true, repairs: false };
  const grant: WorkerGrant = { projects: [project],
    workers: new Map([['repair', 'read']]), revision: 'one', scratch: false, current: () => true,
    hasWriter: () => false, prepareIsolation: async () => isolation };
  const tasks = await WorkerTasks.open({ load: async () => ({ version: 1, attempts: [seed] }), save: async () => {} },
    () => grant, async () => assert.fail('unexpected external writer'));
  await assert.rejects(tasks.reserveNative(seed.taskId, seed.attemptId, seed.generation!, () => true), /worker:scope/);
  project.repairs = true;
  let started!: () => void, release!: () => void;
  const launching = new Promise<void>(resolve => { started = resolve; });
  const stopped = new Promise<void>(resolve => { release = resolve; });
  class LateRuntime extends WorkerNativeRuntime {
    override async start() { started(); await stopped; }
    override stop() { return stopped; }
    override require(): never { return assert.fail('late startup became active'); }
  }
  const opening = assert.rejects(tasks.startNative(seed.taskId, seed.attemptId, seed.generation!, () => true,
    (ticket, current) => new LateRuntime(ticket, { root, node: '', entry: '', environment: () => ({}) }, current, () => {})),
  /unconfirmed/);
  await launching;
  let released = false;
  const closing = tasks.revoke(seed.caller).then(() => { released = true; });
  await tasks.flush();
  assert.equal(released, false);
  assert.equal(tasks.busy(), true);
  release();
  await Promise.all([opening, closing]);
  assert.equal(tasks.busy(), false);
  const row = tasks.localRows(() => ({ caller: 'fixture', project: 'lab', model: 'test', cwd: root }))[0];
  assert.equal(row.control, 'frozen');
  assert.equal(row.nativePhase, 'unconfirmed');
  await assert.rejects(tasks.transfer(seed.taskId, seed.attemptId, { generation: row.generation! }, () => true), /stale/);
});

for (const crash of ['idle', 'streaming', 'refresh', ''] as const) test(crash === 'refresh'
  ? 'private Step exit during account renewal freezes control without forwarding the event'
  : crash === 'streaming'
  ? 'private Step exit during a turn never drains the pending message into another runtime'
  : crash
  ? 'unexpected private Step exit freezes control, drains views and stays frozen on restart'
  : 'native handoff uses private Step RPC history, rejects stale prompts and drains its Windows Job', {
  skip: process.platform !== 'win32' || process.env.DFSC_TEST_NATIVE_RPC !== '1', timeout: 90000,
}, async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-native-rpc-'));
  const cwd = join(root, 'checkout');
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push(raw);
    if (req.headers.authorization !== 'Bearer dfsc-native-fixture') { res.writeHead(403); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta: object, finish_reason: string | null) => res.write(`data: ${JSON.stringify({
      id: 'reply', object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`);
    send({ role: 'assistant', content: '' }, null);
    if (crash === 'streaming') return;
    send({ content: 'NATIVE-REPLY' }, 'stop');
    res.end('data: [DONE]\n\n');
  });
  let runtime: WorkerNativeRuntime | undefined;
  const openJournal = () => WorkerJournal.open(root, { encrypt: s => Buffer.from(s), decrypt: b => b.toString() });
  let journal = await openJournal();
  t.after(async () => {
    try { await runtime?.stop(); journal.close(); await removeTestProfile(root); }
    finally { server.closeAllConnections(); server.close(); }
  });
  await mkdir(cwd);
  await new Promise<void>((ok, reject) => server.once('error', reject).listen(0, '127.0.0.1', ok));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  await writeFile(join(root, 'config.toml'),
    'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "ask"\n[telemetry]\nenabled = false\n');
  await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
    api: 'openai-completions', baseUrl: origin, apiKey: 'dfsc-native-fixture',
    models: ['fixture', 'other'].map(id => ({ id, name: id, contextWindow: 100000, maxTokens: 2048 })),
  } } }));
  const isolation = { directory: await directoryIdentity(cwd), base: 'a'.repeat(40), branch: 'dfsc-task-test' };
  const seed: Attempt = { taskId: randomUUID(), attemptId: randomUUID(), generation: randomUUID(),
    caller: 'local-fixture', revision: 'revision', worker: 'repair', keyHash: 'one', inputHash: 'two',
    workspace: { mode: 'isolated', project: 'lab' }, projectId: 'lab', isolation, control: 'local',
    release: 'confirmed', phase: 'end_turn', accepted: false, createdAt: Date.now() };
  await journal.save(undefined, seed);
  let current = true;
  const grant: WorkerGrant = { revision: seed.revision, scratch: false, current: () => current,
    workers: new Map([['repair', 'read']]), hasWriter: () => false, prepareIsolation: async () => isolation,
    projects: [{ id: 'lab', directory: await directoryIdentity(root), access: 'read', isolated: true, repairs: true }] };
  const openTasks = () => WorkerTasks.open(journal, () => grant, async () => assert.fail('external execution'));
  let tasks = await openTasks();
  const events: string[] = [];
  const marker = join(root, 'exit-request');
  const preload = join(root, 'exit-fixture.cjs');
  if (crash) await writeFile(preload, `
    if (process.argv.includes('--mode') && process.argv.includes('rpc')) {
      const fs = require('node:fs');
      setInterval(() => { if (fs.existsSync(${JSON.stringify(marker)})) process.exit(37); }, 50).unref();
    }`);
  let viewsClosed = 0, invalidated = 0;
  let privateId = '';
  await tasks.startNative(seed.taskId, seed.attemptId, seed.generation!, () => true, (ticket, authorized) => {
    privateId = ticket.id;
    const staged = process.env.DESKTOP_TEST_RUNTIME ?? 'runtime';
    return runtime = new WorkerNativeRuntime(ticket, { root, node: resolve(staged, 'node/node.exe'),
      entry: resolve(staged, 'step/dist/bundle/step.js'), environment: () => ({ ...isolatedEnvironment(root),
        ...(crash && { NODE_OPTIONS: `--require="${preload.replaceAll('\\', '/')}"` }) }) },
    authorized, event => events.push(event.type), () => { viewsClosed++; });
  }, false, () => { invalidated++; });
  const row = () => tasks.localRows(() => ({ caller: 'test', project: 'lab', model: 'fixture', cwd }))[0];
  assert.equal(row().nativePhase, 'active');
  assert.equal(tasks.inventory(() => ({ connected: true })).rows[0].reason, 'active');
  assert.equal(tasks.busy(), true);
  const generation = row().generation!;
  const active = tasks.nativeRuntime(seed.taskId, seed.attemptId, generation);
  assert.throws(() => tasks.nativeRuntime(seed.taskId, seed.attemptId, seed.generation!), /stale/);
  const worker = active.require(generation);
  const pid = worker.rpc.pid!;
  assert.ok(pid > 0);
  assert.equal(requests.length, 0);
  const ready = () => true;
  const snapshot = active.read(generation);
  assert.equal(snapshot.model, 'fixture/fixture');
  assert.equal(snapshot.busy, false);
  assert.deepEqual(snapshot.messages, []);
  if (!crash) {
    assert.equal(snapshot.runtimeId, worker.id);
    assert.equal(snapshot.sessionId, worker.state?.sessionId);
    const selection = { id: 'example', index: 0 };
    const request = { action: 'image' as const, sessionId: snapshot.sessionId!, selection };
    const messages = worker.messages, original = worker.rpc.request;
    try {
      const image = { type: 'image' as const, mimeType: 'image/png' };
      worker.messages = [{ role: 'user', entryId: selection.id, content: [{ ...image, desktopImage: selection }] }];
      worker.rpc.request = (async (type: string, args: unknown) => {
        assert.equal(type, 'get_entries');
        assert.deepEqual(args, { desktopImage: selection });
        return { entries: [{ id: selection.id, type: 'message', message: { content: [{ ...image, data: 'AA==' }] } }] };
      }) as typeof original;
      assert.equal(await active.panel(generation, request, ready), 'data:image/png;base64,AA==');
      await assert.rejects(active.panel(generation, { ...request, sessionId: 'other' }, ready), /stale/);
      await assert.rejects(active.panel(generation, { ...request, selection: { ...selection, index: 1 } }, ready), /stale/);
      let valid = true;
      await assert.rejects(active.panel(generation, request, () => { const result = valid; valid = false; return result; }), /stale/);
    } finally { worker.messages = messages; worker.rpc.request = original; }
    await assert.rejects(active.panel(randomUUID(), { action: 'context' }, ready), /stale/);
    let checks = 0;
    await assert.rejects(active.panel(generation, { action: 'context' }, () => ++checks === 1), /stale/);
    assert.equal(checks, 2);
    await assert.rejects(active.panel(generation, { action: 'file', path: '../outside.txt' }, ready), /stale/);
    await assert.rejects(active.panel(generation, { action: 'file', path: '.git/config' }, ready), /stale/);
    await assert.rejects(active.panel(generation, { action: 'file', path: 'file.txt:stream' }, ready), /stale/);
    assert.equal(requests.length, 0);
    await assert.rejects(active.configure(generation, 'model', 'fixture/unknown', ready), /stale/);
    await assert.rejects(active.configure(generation, 'permission', 'full-access', () => false), /stale/);
    await active.configure(generation, 'model', 'fixture/other', ready);
    assert.equal(active.read(generation).model, 'fixture/other');
    await assert.rejects(active.prompt(generation, 'wrong model', snapshot.model, ready), /stale/);
    await active.configure(generation, 'model', snapshot.model, ready);
    assert.ok(snapshot.permissionSupported);
    await active.configure(generation, 'permission', 'approve-for-me', ready);
    assert.equal(active.read(generation).permissionPreset, 'approve-for-me');
    await active.configure(generation, 'permission', 'ask', ready);
    const change = active.configure(generation, 'permission', 'full-access', ready);
    for (let i = 0; i < 100 && !active.read(generation).requests.length; i++) await delay(10);
    active.answer(generation, active.read(generation).requests[0].id, false);
    await change;
    assert.equal(active.read(generation).permissionPreset, 'ask');
    assert.equal(requests.length, 0);
  }
  await assert.rejects(active.prompt(randomUUID(), 'rejected', snapshot.model, ready), /stale/);
  await assert.rejects(active.prompt(generation, 'rejected', 'different', ready), /stale/);
  await assert.rejects(active.prompt(generation, ' /goal unwanted', snapshot.model, ready), /stale/);
  await assert.rejects(active.prompt(generation, 'rejected', snapshot.model, () => false), /stale/);
  assert.throws(() => active.answer(generation, 'expired', true), /stale/);
  await active.prompt(generation, 'NATIVE-USER', snapshot.model, ready);
  if (crash === 'streaming') {
    for (let i = 0; i < 200 && !requests.length; i++) await delay(50);
    await active.prompt(generation, 'never-redeliver', snapshot.model, ready);
    assert.equal(active.read(generation).queue.length, 1);
    await assert.rejects(active.configure(generation, 'model', 'fixture/other', ready), /stale/);
  } else {
    for (let i = 0; i < 200 && !events.includes('agent_end'); i++) await delay(50);
    assert.ok(events.includes('agent_end'));
  }
  assert.equal(requests.length, 1);
  assert.match(requests[0], /NATIVE-USER/);
  const file = worker.state!.sessionFile!;
  assert.ok(file.startsWith(join(root, 'native-sessions', privateId) + '\\'));
  if (crash !== 'streaming') assert.match(await readFile(file, 'utf8'), /NATIVE-REPLY/);
  if (crash) {
    if (crash === 'refresh') current = false;
    await writeFile(marker, 'exit');
    for (let i = 0; i < 300 && !invalidated; i++) await delay(50);
    current = true;
    assert.equal(events.includes('desktop_exit'), crash !== 'refresh');
    assert.equal(invalidated, 1);
    assert.equal(viewsClosed, 1);
    assert.equal(tasks.busy(), false);
    assert.equal(row().control, 'frozen');
    assert.equal(row().nativePhase, 'unconfirmed');
    assert.throws(() => active.read(generation), /stale/);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    journal.close();
    journal = await openJournal();
    tasks = await openTasks();
    assert.equal(row().control, 'frozen');
    await assert.rejects(tasks.transfer(seed.taskId, seed.attemptId, { generation }, ready), /stale/);
    await assert.rejects(tasks.reserveNative(seed.taskId, seed.attemptId, generation, ready, true), /stale/);
    assert.equal(requests.length, 1);
    return;
  }
  await tasks.drainNative(seed.taskId, seed.attemptId, generation, ready, async () => {});
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  journal.close();
  journal = await openJournal();
  tasks = await openTasks();
  assert.equal(row().nativePhase, 'review');
  const archive = tasks.localArchive(row(), seed.attemptId).archive!;
  assert.match(JSON.stringify(await nativeHistory(root, archive.id, archive.saved)), /NATIVE-REPLY/);
  await assert.rejects(nativeHistory(root, randomUUID(), archive.saved), /stale/);
  await assert.rejects(nativeHistory(root, archive.id, { ...archive.saved, digest: 'changed' }), /stale/);
  const checkpointBytes = journal.privateBytes(`native:${privateId}`);
  assert.ok(checkpointBytes && checkpointBytes > 0);
  assert.equal(tasks.inventory(() => ({ connected: true })).privateBytes, checkpointBytes);
  const staged = process.env.DESKTOP_TEST_RUNTIME ?? 'runtime';
  await tasks.startNative(seed.taskId, seed.attemptId, generation, ready, (ticket, authorized) =>
    runtime = new WorkerNativeRuntime(ticket, { root, node: resolve(staged, 'node/node.exe'),
      entry: resolve(staged, 'step/dist/bundle/step.js'), environment: () => isolatedEnvironment(root) },
    authorized, event => events.push(event.type)), true);
  const fresh = row().generation!;
  assert.notEqual(fresh, generation);
  assert.throws(() => tasks.nativeRuntime(seed.taskId, seed.attemptId, generation), /stale/);
  const restored = tasks.nativeRuntime(seed.taskId, seed.attemptId, fresh);
  const resumedPid = restored.require(fresh).rpc.pid!;
  assert.equal(restored.require(fresh).state?.sessionFile, file);
  assert.match(JSON.stringify(restored.read(fresh).messages), /NATIVE-REPLY/);
  assert.equal(requests.length, 1);
  current = false;
  assert.throws(() => restored.read(fresh), /stale/);
  await assert.rejects(restored.prompt(fresh, 'revoked', snapshot.model, ready), /stale/);
  await Promise.all([tasks.revoke(seed.caller), tasks.revoke(seed.caller)]);
  assert.equal(tasks.busy(), false);
  assert.equal(row().control, 'frozen');
  assert.throws(() => process.kill(resumedPid, 0), { code: 'ESRCH' });
  assert.equal(requests.length, 1);
});
