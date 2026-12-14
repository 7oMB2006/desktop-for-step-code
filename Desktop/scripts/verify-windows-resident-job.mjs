import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { buildWindowsResidentJob } from './build-windows-resident-job.mjs';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';

const script = fileURLToPath(import.meta.url);
const [mode, ...args] = process.argv.slice(2);

if (mode === '--leaf') {
  process.stdout.write(`${process.pid}\n`);
  setInterval(() => {}, 1000);
} else if (mode === '--tree') {
  const leaf = spawn(process.execPath, [script, '--leaf'], {
    stdio: ['ignore', 'pipe', 'ignore'], detached: true, windowsHide: true,
  });
  leaf.stdout.once('data', chunk => {
    process.stdout.write(`${JSON.stringify({ pid: process.pid, leaf: Number(chunk) })}\n`);
  });
  process.stdin.pipe(process.stdout, { end: false });
} else if (mode === '--echo') {
  process.stderr.write(`${JSON.stringify({ argv: args, cwd: process.cwd(), value: process.env.DFSC_RESIDENT_JOB_TEST })}\n`);
  process.stdin.pipe(process.stdout);
  process.exitCode = 125;
} else if (mode === '--marker') {
  await writeFile(args[0], 'started', { flag: 'wx' });
} else {
  await verify(mode, args[0]);
}

function within(promise, label, ms = 15_000) {
  const timeout = new AbortController();
  return Promise.race([
    promise,
    delay(ms, undefined, { signal: timeout.signal }).then(() => { throw new Error(`Timed out: ${label}`); }),
  ]).finally(() => timeout.abort());
}

function present(pid) {
  try { return process.kill(pid, 0); }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

async function gone(...pids) {
  for (let i = 0; i < 150; i++) {
    if (pids.every(pid => !present(pid))) return;
    await delay(20);
  }
  throw new Error('The released Job left fixture processes alive');
}

async function verify(scratch, existingHelper) {
  if (process.platform !== 'win32' || !scratch || !isAbsolute(scratch)) {
    throw new Error('Usage (Windows): node verify-windows-resident-job.mjs <absolute-scratch-dir> [helper-exe]');
  }
  const profile = await mkdtemp(join(scratch, 'resident-job-verify-'));
  const children = new Set();
  const jobs = new Set();
  const servers = new Set();
  const openedSockets = new Set();
  const helper = existingHelper ? resolve(existingHelper) : join(profile, 'windows-resident-job.exe');
  function start(argv, options = {}) {
    const child = spawn(helper, argv, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], ...options });
    let stdout = Buffer.alloc(0);
    let stderr = '';
    child.stdout?.on('data', chunk => { stdout = Buffer.concat([stdout, chunk]); });
    child.stderr?.on('data', chunk => { stderr += chunk.toString(); });
    child.stdin?.on('error', () => {}); // Failed/stale launches may close before receiving EOF.
    children.add(child);
    const closed = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
    }).finally(() => children.delete(child));
    closed.catch(() => {}); // Await at each assertion; also permit cleanup after a different assertion fails.
    return { child, closed };
  }
  async function line(stream) {
    const reader = createInterface({ input: stream });
    try {
      const [value] = await within(once(reader, 'line'), 'fixture stdout');
      return value;
    } finally { reader.close(); }
  }
  async function hold() {
    const job = `Local\\DFSC-${randomUUID()}`;
    const owner = start(['hold', job]);
    jobs.add(owner);
    const ready = JSON.parse(await line(owner.child.stdout));
    assert.deepEqual(ready, { type: 'ready', job, pid: owner.child.pid, started: ready.started });
    assert.match(ready.started, /^\d+$/);
    return { job, owner, ready };
  }
  async function launch(keeper, mode, payloadArgs, options = {}) {
    let status;
    let statusName;
    if (options.report) {
      statusName = `dfsc-resident-launch-${randomUUID()}`;
      const server = createServer();
      servers.add(server);
      status = once(server, 'connection').then(async ([socket]) => {
        openedSockets.add(socket);
        socket.once('close', () => openedSockets.delete(socket));
        const result = JSON.parse(await line(socket));
        socket.destroy();
        return result;
      });
      status.catch(() => {});
      server.listen(`\\\\.\\pipe\\${statusName}`);
      await within(once(server, 'listening'), 'status pipe');
    }
    const started = options.started ?? keeper.ready.started;
    const invocation = options.invocation;
    const command = ['launch', keeper.job, String(keeper.ready.pid), started,
      ...(statusName ? ['--status', statusName] : []),
      ...(invocation ? ['--invocation', invocation] : []), '--',
      options.executable ?? process.execPath, script, mode, ...payloadArgs];
    return { ...start(command, options.spawn), status };
  }
  async function members(keeper, expected, ...pids) {
    const probe = start(['members', keeper.job, ...pids.map(String)]);
    probe.child.stdin.end();
    const result = await within(probe.closed, 'kernel Job membership');
    assert.equal(result.code === 0, expected, result.stderr);
  }
  async function verifyEmpty(job, expected) {
    const probe = start(['verify-empty', job]);
    probe.child.stdin.end();
    const result = await within(probe.closed, 'native Job active-count query');
    assert.equal(result.code, expected, result.stderr);
  }
  async function release(keeper, request = 'release\n', expected = true) {
    keeper.owner.child.stdin.end(request);
    const result = await within(keeper.owner.closed, 'keeper process exit');
    jobs.delete(keeper.owner);
    const frames = result.stdout.toString().trim().split('\n').map(value => JSON.parse(value));
    assert.deepEqual(frames, [
      keeper.ready,
      ...(expected ? [{ type: 'released', job: keeper.job, active: 0 }] : []),
    ]);
    assert.equal(result.code === 0, expected, result.stderr);
  }
  async function tree(keeper) {
    const invocation = `Local\\DFSC-${randomUUID()}`;
    const launched = await launch(keeper, '--tree', [], { report: true, invocation });
    const [info, startup] = await Promise.all([
      line(launched.child.stdout).then(JSON.parse),
      within(launched.status, 'native creation report'),
    ]);
    assert.deepEqual(startup, { type: 'started', pid: info.pid });
    await members(keeper, true, info.pid, info.leaf);
    await members({ job: invocation }, true, info.pid, info.leaf);
    return { ...launched, ...info, invocation };
  }
  async function ping(process, tag) {
    const response = line(process.child.stdout);
    process.child.stdin.write(`${tag}\n`);
    assert.equal(await response, tag);
  }
  try {
    if (!existingHelper) await buildWindowsResidentJob(helper);
    const [a, b] = await Promise.all([hold(), hold()]);
    await verifyEmpty(a.job, 0);
    const [a1, b1] = await Promise.all([tree(a), tree(b)]);
    await Promise.all([verifyEmpty(a.job, 1), verifyEmpty(a1.invocation, 1)]);
    await Promise.all([members(a, false, b1.pid), members(b, false, a1.leaf)]);
    const duplicateKeeper = start(['hold', a.job]);
    duplicateKeeper.child.stdin.end();
    assert.notEqual((await within(duplicateKeeper.closed, 'duplicate keeper refusal')).code, 0);

    const cwd = join(profile, 'cwd with space');
    await mkdir(cwd);
    const argv = ['', 'literal "quote"', 'drive with space\\', 'unicode-\u4e2d'];
    const echo = await launch(a, '--echo', argv, {
      report: true, spawn: { cwd, env: { ...process.env, DFSC_RESIDENT_JOB_TEST: 'isolated' } },
    });
    const bytes = Buffer.from([0, 255, 13, 10, 128, 1]);
    echo.child.stdin.end(bytes);
    assert.equal((await within(echo.status, 'echo creation report')).type, 'started');
    const result = await within(echo.closed, 'echo EOF and exit');
    assert.equal(result.code, 125);
    assert.deepEqual(result.stdout, bytes);
    assert.deepEqual(JSON.parse(result.stderr), { argv, cwd, value: 'isolated' });

    const failedExec = await launch(a, '--marker', [join(profile, 'unexpected')], {
      report: true, executable: join(profile, 'no executable.exe'),
    });
    failedExec.child.stdin.end();
    assert.deepEqual(await within(failedExec.status, 'native CreateProcess refusal'), { type: 'failed' });
    assert.equal((await within(failedExec.closed, 'native CreateProcess exit')).code, 125);
    const wrongKeeper = await launch(a, '--marker', [join(profile, 'wrong-keeper')], { report: true, started: '1' });
    wrongKeeper.child.stdin.end();
    assert.deepEqual(await within(wrongKeeper.status, 'stale keeper identity refusal'), { type: 'failed' });
    assert.equal((await within(wrongKeeper.closed, 'stale keeper exit')).code, 125);

    const temp = await tree(a);
    assert.equal(temp.child.kill(), true);
    await within(temp.closed, 'cancelled wrapper exit');
    await gone(temp.pid, temp.leaf);
    await verifyEmpty(temp.invocation, 2);
    await verifyEmpty(a.job, 1);
    await ping(a1, 'original A survives another A invocation exit and cancellation');
    await ping(b1, 'original B survives both A invocation exits');

    const racers = await Promise.all(Array.from({ length: 12 }, (_, index) =>
      launch(a, '--marker', [join(profile, `race-${index}`)], { report: true })));
    const ending = release(a);
    await Promise.all(racers.map(async racer => {
      racer.child.stdin.end();
      const result = await within(racer.status, 'racing launch report');
      assert.ok(result.type === 'started' || result.type === 'failed');
      await within(racer.closed, 'racing launch exit');
      if (result.type === 'started') await gone(result.pid);
    }));
    await ending;
    await within(a1.closed, 'released A process wrapper');
    await gone(a1.pid, a1.leaf);
    await Promise.all([verifyEmpty(a.job, 2), verifyEmpty(a1.invocation, 2), verifyEmpty(b1.invocation, 1)]);
    await members(b, true, b1.pid, b1.leaf);
    await ping(b1, 'original B survives generation A release');

    const staleMarker = join(profile, 'stale');
    const stale = await launch(a, '--marker', [staleMarker], { report: true });
    stale.child.stdin.end();
    assert.deepEqual(await within(stale.status, 'stale launch report'), { type: 'failed' });
    assert.equal((await within(stale.closed, 'stale launch exit')).code, 125);
    await assert.rejects(readFile(staleMarker), { code: 'ENOENT' });
    await assert.rejects(readFile(join(profile, 'wrong-keeper')), { code: 'ENOENT' });
    await release(b, '');
    await within(b1.closed, 'EOF-released B process wrapper');
    await gone(b1.pid, b1.leaf);

    const malformed = await hold();
    const malformedChild = await tree(malformed);
    await release(malformed, 'invalid\n', false);
    await within(malformedChild.closed, 'malformed-control wrapper exit');
    await gone(malformedChild.pid, malformedChild.leaf);

    const crash = await hold();
    const crashChild = await tree(crash);
    assert.equal(crash.owner.child.kill(), true);
    await within(crash.owner.closed, 'forced keeper exit');
    await within(crashChild.closed, 'wrapper observes keeper death');
    await gone(crashChild.pid, crashChild.leaf);
    console.log('Windows resident Job qualification passed: native membership, child cancellation, generation revocation, stale and racing launches, keeper loss, and binary stdio.');
  } finally {
    const remaining = [...children];
    for (const { child } of jobs) child.stdin.end();
    for (const child of remaining) if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.allSettled(remaining.map(child => within(once(child, 'close'), 'owned fixture cleanup', 5000)));
    for (const socket of openedSockets) socket.destroy();
    await Promise.all([...servers].map(server => new Promise(resolve => server.close(resolve))));
    await removeTestProfile(profile);
  }
}
