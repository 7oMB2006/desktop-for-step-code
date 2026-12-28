import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { WorkerHost } from '../electron/worker-host';
import { requestWorker } from '../electron/worker-channel';
import { unsealConnection } from '../electron/worker-key';
import { ConnectorJsonStore } from '../electron/external-connector-gateway';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';

const unpacked = process.env.DFSC_VERIFY_WORKER_PACKAGE;
const helper = unpacked ? resolve(unpacked, 'resources/workers/windows-worker-key.exe') : resolve('dist/windows-worker-key.exe');
const runtime = unpacked ? resolve(unpacked, 'resources/runtime') : resolve('runtime');
const output = resolve(process.env.DESKTOP_VERIFY_OUTPUT || (unpacked ? 'test-results/workers-package-crash' : 'test-results/workers-crash'));

function owner(root: string, port: number, identity: { id: string; channel: 'api' | 'fixture' } = { id: 'fixture', channel: 'fixture' }) {
  return new WorkerHost({
    root, runtime, keyHelper: helper, allowed: () => false, available: () => true,
    account: () => ({ ...identity, endpoint: `http://127.0.0.1:${port}/v1`, key: 'fixture' }),
    request: (url, options) => {
      assert.equal(url, `http://127.0.0.1:${port}/v1/chat/completions`);
      return fetch(url, options);
    },
    encrypt: text => Buffer.from(text).reverse(), decrypt: bytes => Buffer.from(bytes).reverse().toString(),
  });
}

async function childMain() {
  const [root, port] = process.argv.slice(2);
  assert.ok(process.send && root.startsWith(join(output, 'fixture-')) && /^\d+$/u.test(port));
  process.once('disconnect', () => process.exit(1));
  const host = owner(root, Number(port));
  await host.initialize();
  await host.action({ type: 'enable' });
  const [client] = (await host.action({ type: 'pair', binding: host.snapshot().binding, name: 'Crash fixture',
    preset: 'custom', projects: [], scratch: true, background: false, model: 'step-5', recordConversation: true, requestLimit: 65 })).clients;
  process.send({ connection: client.connection });
}

function ownedSdkPid(parent: number) {
  assert.ok(Number.isSafeInteger(parent) && parent > 0);
  const query = `Get-CimInstance Win32_Process -Filter "ParentProcessId = ${parent}" -Property ProcessId,ExecutablePath |
    Where-Object { $_.ExecutablePath -eq $env:DFSC_TEST_SDK_NODE } | Select-Object -ExpandProperty ProcessId`;
  const pid = Number(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query],
    { encoding: 'utf8', windowsHide: true, timeout: 15000,
      env: { ...process.env, DFSC_TEST_SDK_NODE: join(runtime, 'node/node.exe') } }).trim());
  assert.ok(Number.isSafeInteger(pid) && pid > 0, 'Expected one staged SDK child of the owned test host');
  return pid;
}

async function verify() {
  assert.equal(process.platform, 'win32');
  await mkdir(output, { recursive: true });
  const root = await mkdtemp(join(output, 'fixture-'));
  let calls = 0;
  const model = createServer((req, response) => {
    calls++;
    req.resume();
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1,
      model: 'step-5', choices: [{ index: 0, delta: { role: 'assistant', content: 'checkpoint-only' }, finish_reason: null }] })}\n\n`);
  });
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  const address = model.address();
  assert.ok(address && typeof address !== 'string');
  const child = fork(process.argv[1], [root, String(address.port)], {
    execArgv: ['--import', 'tsx'], windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const closed = once(child, 'close');
  const deadline = AbortSignal.timeout(45000);
  let verifiedExit = false;
  let recovered: WorkerHost | undefined;
  try {
    const [{ connection }] = await once(child, 'message', { signal: deadline });
    const sealed = await new ConnectorJsonStore(root, `clients/${basename(connection)}`).load();
    const credentials = await unsealConnection(helper, sealed);
    const dispatch = { method: 'dispatch', key: 'lost-receipt', workspace: { mode: 'scratch' },
      worker: 'default', message: 'hold' } as const;
    const ref = await requestWorker(credentials, dispatch) as { taskId: string; attemptId: string };
    if (!calls) await once(model, 'request', { signal: deadline });
    const status = { method: 'status', taskId: ref.taskId } as const;
    assert.equal((await requestWorker(credentials, status) as any).phase, 'running');
    const sdk = ownedSdkPid(child.pid!);
    const staged = new DatabaseSync(join(root, 'tasks.sqlite'), { readOnly: true });
    try {
      const count = () => staged.prepare("SELECT count(*) AS n FROM worker_timeline WHERE attempt=? AND kind='reply'").get(ref.attemptId)?.n;
      for (let i = 0; i < 100 && !count(); i++) await delay(100);
      assert.equal(count(), 1);
    } finally { staged.close(); }
    const before = performance.now();
    assert.ok(child.kill('SIGKILL'));
    await closed;
    for (let i = 0; i < 100; i++) {
      try { process.kill(sdk, 0); }
      catch (error: any) { if (error.code === 'ESRCH') { verifiedExit = true; break; } throw error; }
      await delay(100);
    }
    assert.ok(verifiedExit, 'SDK exit unconfirmed');
    const exitMs = Math.round(performance.now() - before);
    const identity: { id: string; channel: 'fixture' | 'api' } = { id: 'fixture', channel: 'fixture' };
    recovered = owner(root, address.port, identity);
    await recovered.initialize();
    assert.deepEqual(await requestWorker(credentials, dispatch), ref);
    assert.equal(recovered.snapshot().clients[0].remainingRequests, 1);
    const after = await requestWorker(credentials, status) as any;
    assert.equal(after.phase, 'unconfirmed');
    assert.equal(after.release, 'unknown');
    assert.equal(after.resultAvailable, false);
    const observed = recovered.timeline(recovered.snapshot().binding, ref.taskId, ref.attemptId, ref.attemptId, 0);
    assert.equal(observed.incomplete, true);
    assert.deepEqual(observed.events.map(e => [e.kind, e.text]),
      [['request', 'hold'], ['reply', 'checkpoint-only'], ['state', 'unconfirmed']]);
    await assert.rejects(requestWorker(credentials, { method: 'accept', ...ref }), /stale/);
    await assert.rejects(requestWorker(credentials, { method: 'send', taskId: ref.taskId, key: 'next',
      previousAttempt: ref.attemptId, message: 'retry' }), /stale/);
    await assert.rejects(requestWorker(credentials, { method: 'dispose', ...ref, action: 'recycle' }), /stale/);
    const db = new DatabaseSync(join(root, 'tasks.sqlite'), { readOnly: true });
    try {
      const rows = db.prepare('SELECT metadata FROM attempts').all();
      assert.equal(rows.length, 1);
      const row = JSON.parse(String(rows[0].metadata));
      assert.equal(row.phase, 'unconfirmed');
      assert.equal(row.release, 'unknown');
      assert.equal(db.prepare('SELECT sum(requests) AS reserved FROM request_budget').get()?.reserved, 64);
    } finally { db.close(); }
    assert.equal(calls, 1);
    const leaseStart = performance.now();
    const leased = await requestWorker(credentials, { ...dispatch, key: 'abandoned', lease: 'wait' }) as typeof ref;
    if (calls === 1) await once(model, 'request', { signal: AbortSignal.timeout(20000) });
    const leasedPid = ownedSdkPid(process.pid);
    const query = { method: 'status', taskId: leased.taskId } as const;
    let result = await requestWorker(credentials, query) as any;
    while (result.phase === 'running' && performance.now() - leaseStart < 60000) {
      await delay(500);
      recovered.timeline(recovered.snapshot().binding, leased.taskId, leased.attemptId, leased.attemptId, 0);
      result = await requestWorker(credentials, query);
    }
    const expiryMs = Math.round(performance.now() - leaseStart);
    assert.ok(expiryMs >= 45000);
    assert.equal(result.phase, 'cancelled');
    assert.equal(result.disposition, 'hibernate');
    assert.equal(result.release, 'confirmed');
    assert.equal(recovered.snapshot().clients[0].remainingRequests, 0);
    await assert.rejects(requestWorker(credentials, { ...dispatch, key: 'over-limit' }), /worker:limit/);
    assert.deepEqual(await requestWorker(credentials, dispatch), ref);
    assert.throws(() => process.kill(leasedPid, 0), { code: 'ESRCH' });
    const activeBinding = recovered.snapshot().binding!;
    assert.equal(recovered.inventory(activeBinding, undefined).attempts, 2);
    await recovered.action({ type: 'disable' });
    await recovered.shutdown();
    recovered = owner(root, address.port, identity);
    await recovered.initialize();
    const bound = recovered.snapshot().binding!;
    assert.throws(() => recovered!.inventory(activeBinding, undefined), /stale/);
    const ledger = recovered.inventory(bound, undefined);
    const originalIndex = recovered.index();
    assert.equal(originalIndex.storageBinding, bound);
    assert.equal(ledger.disconnected, 2);
    assert.equal(ledger.rows.find(row => row.taskId === ref.taskId)?.reason, 'unknown');
    assert.ok(!JSON.stringify(ledger).includes('Crash fixture'));
    for (const other of [{ id: 'other', channel: 'fixture' }, { id: 'fixture', channel: 'api' }] as const) {
      Object.assign(identity, other);
      assert.notEqual(recovered.index().version, originalIndex.version);
      assert.equal(recovered.index().storageBinding, recovered.snapshot().binding);
      assert.throws(() => recovered!.inventory(bound, undefined), /stale/);
      const empty = recovered.inventory(recovered.snapshot().binding, undefined);
      assert.equal(empty.attempts + empty.bytes + empty.replies + empty.privateBytes, 0);
      assert.throws(() => recovered!.inventory(recovered!.snapshot().binding, ref.attemptId), /stale/);
    }
    identity.channel = 'fixture';
    assert.deepEqual(recovered.inventory(bound, undefined), ledger);
    assert.equal(calls, 2);
    const proof = { passed: true, owner: 'Node WorkerHost', simulatedModel: true, realAccount: false, runtime,
      inventory: { disconnected: ledger.disconnected, isolatedAccountAndChannel: true },
      calls, sdkExitMs: exitMs, phase: after.phase, release: after.release, reservedRequests: 64,
      lifetime: { ceiling: 65, afterCrash: 1, afterExpiry: 0, blockedNewDispatch: true },
      partialCheckpointRecovered: true, lease: { observed: true, expiryMs, phase: result.phase, release: result.release } };
    await writeFile(join(output, 'verification.json'), JSON.stringify(proof, null, 2) + '\n');
    console.log(proof);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
    model.closeAllConnections();
    model.close();
    if (!verifiedExit) retainTestProfile(root);
    await recovered?.shutdown();
    if (verifiedExit) await removeTestProfile(root);
  }
}

void (process.send ? childMain() : verify()).catch(error => { console.error(error); process.exitCode = 1; });
