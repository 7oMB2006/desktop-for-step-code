import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { mkdtemp, removeTestProfile, retainTestProfile } from '../Desktop/scripts/test-profile.mjs';

const self = fileURLToPath(import.meta.url);
const launcher = fileURLToPath(new URL('../Desktop/electron/windows-runtime-job.ps1', import.meta.url));
const powershell = join(process.env.SystemRoot ?? 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const flags = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', launcher];
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP)$/i.test(name)));
const execute = promisify(execFile);
const jobName = () => `Local\\DFSC-${randomUUID()}`;
const ready = (data = {}) => console.log(JSON.stringify({ type: 'ready', pid: process.pid, ...data }));

async function within(promise, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), 20_000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function launch(args, cwd, job) {
  const node = process.execPath;
  const argv = [self, ...args];
  const spec = job && Buffer.from(JSON.stringify({ job, node, args: argv, cwd })).toString('base64');
  const child = spawn(job ? powershell : node, job ? [...flags, '-Spec', spec] : argv,
    { cwd, env, stdio: 'pipe', windowsHide: true });
  const exited = once(child, 'close');
  void exited.catch(() => {});
  child.stdin.on('error', () => {});
  child.stderr.pipe(process.stderr, { end: false });
  const started = within((async () => {
    let ack;
    for await (const line of createInterface({ input: child.stdout, terminal: false })) {
      const event = JSON.parse(line);
      if (event.type === 'dfsc_runtime_job') {
        ack = event;
        continue;
      }
      assert.equal(event.type, 'ready');
      assert.ok(Number.isSafeInteger(event.pid) && event.pid > 0);
      if (job) {
        assert.equal(ack?.job, job);
        assert.equal(ack?.pid, event.pid);
      }
      return event;
    }
    throw new Error(`Fixture closed before it was ready: ${args[0]}`);
  })(), `starting fixture ${args[0]}`);
  void started.catch(() => {});
  return { child, job, started, exited };
}

function stop(instance) {
  return instance.stopping ??= (async () => {
    const { child, exited } = instance;
    child.stdin.end();
    try {
      const [code] = await within(exited, 'closing fixture');
      assert.equal(code, 0, 'Fixture did not exit cleanly');
    } catch (error) {
      if (child.kill()) await within(exited, 'reaping failed fixture');
      throw error;
    }
  })();
}

async function finish(instances) {
  const results = await Promise.allSettled(instances.map(stop));
  const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
  if (errors.length) throw new AggregateError(errors, 'Could not close all test fixtures');
}

function untilInputEnds() {
  process.stdin.resume();
  return once(process.stdin, 'end');
}

async function listen() {
  const done = untilInputEnds();
  const server = createServer(socket => socket.destroy());
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  ready({ port: server.address().port });
  await done;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

async function host(mode, innerJob) {
  const done = untilInputEnds();
  const children = [];
  try {
    if (mode !== 'idle') children.push(launch(['listener'], process.cwd()));
    if (mode === 'shared') children.push(launch(['listener'], process.cwd(), innerJob));
    const [direct, supervised] = await Promise.all(children.map(child => child.started));
    ready({ direct, supervised });
    await done;
  } finally {
    await finish(children);
  }
}

async function probeWindowsBoundary() {
  assert.equal(process.platform, 'win32', 'Run this probe on Windows');
  const profile = await mkdtemp(join(tmpdir(), 'dfsc-session-job-'));
  const fixtures = [];
  const jobs = new Set();

  function startHost(mode, innerJob) {
    const job = jobName();
    jobs.add(job);
    const fixture = launch(innerJob ? ['host', mode, innerJob] : ['host', mode], profile, job);
    fixtures.push(fixture);
    return fixture;
  }

  async function query(...args) {
    try {
      await execute(powershell, [...flags, ...args], { cwd: profile, env, windowsHide: true, timeout: 15_000 });
      return true;
    } catch (error) {
      if (error.code === 1 && !error.killed && !error.signal && !error.stdout?.trim() && !error.stderr?.trim()) return false;
      throw new Error(`Windows Job query failed: ${args[0]}`, { cause: error });
    }
  }

  const owns = (job, port, startedAt) =>
    query('-PreviewJob', job, '-PreviewPort', String(port), '-PreviewStartedAt', String(startedAt));
  const empty = (job, pid) => query('-CheckNoPayload', job, '-RootPid', String(pid));
  const released = job => query('-Verify', job);

  try {
    const startedAt = Date.now();
    const a = startHost('idle');
    const b = startHost('peer');
    const [identityA, identityB] = await Promise.all([a.started, b.started]);
    assert.notEqual(identityA.pid, identityB.pid);
    assert.notEqual(identityB.direct.pid, identityB.pid);
    assert.equal(await owns(a.job, identityB.direct.port, startedAt), false, 'A must not own B listener');
    assert.equal(await empty(a.job, identityA.pid), true, 'Idle A must not have live payload');
    await stop(a);
    assert.equal(await released(a.job), true, 'A Job did not release');
    assert.equal(await owns(b.job, identityB.direct.port, startedAt), true, 'B must keep listening after A stops');

    const innerJob = jobName();
    jobs.add(innerJob);
    const sharedStartedAt = Date.now();
    const shared = startHost('shared', innerJob);
    const { pid, direct, supervised } = await shared.started;
    assert.notEqual(direct.pid, pid);
    assert.notEqual(supervised.pid, direct.pid);
    // An outer Job check succeeds for either lane's child, regardless of the session label.
    assert.equal(await owns(shared.job, direct.port, sharedStartedAt), true, 'Direct child must be visible to the outer Job');
    assert.equal(await empty(shared.job, pid), false, 'The outer Job cannot prove one lane has drained');
    assert.equal(await owns(innerJob, direct.port, sharedStartedAt), false, 'Direct child must not appear in the nested Job');
    assert.equal(await owns(innerJob, supervised.port, sharedStartedAt), true, 'Supervisor must assign the nested child');
  } finally {
    try {
      await finish(fixtures);
    } finally {
      const releaseChecks = await Promise.allSettled([...jobs].map(async job => {
        assert.equal(await released(job), true, `Test Job did not release: ${job}`);
      }));
      const errors = releaseChecks.filter(result => result.status === 'rejected').map(result => result.reason);
      if (errors.length) {
        retainTestProfile(profile);
        throw new AggregateError(errors, 'Could not prove release of all test Jobs');
      }
      await removeTestProfile(profile);
    }
  }
  console.log('Windows Job controls passed: independent release, shared attribution, and explicit nested assignment.');
}

const [mode, ...args] = process.argv.slice(2);
if (mode === 'listener' && args.length === 0) await listen();
else if (mode === 'host' && ['idle', 'peer', 'shared'].includes(args[0])
  && (args[0] === 'shared' ? args.length === 2 && /^Local\\DFSC-[a-f0-9-]{36}$/.test(args[1]) : args.length === 1)) {
  await host(...args);
} else {
  assert.equal(mode, undefined, 'Run without arguments');
  await probeWindowsBoundary();
}
