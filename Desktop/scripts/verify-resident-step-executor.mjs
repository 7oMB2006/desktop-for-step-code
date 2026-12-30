import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rename, stat, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';
import { challenge, fixtureMcpDeclaration, fixtureModel, readJson, readOptional, seedFixtureSession, text, wait, within, writeJson } from './resident-executor-fixture.mjs';
import { sha256File as sha256, sha256Tree } from './verification-artifacts.mjs';

const args = process.argv.slice(2);
const reviewedMcpOnly = args.includes('--reviewed-mcp');
const subagentsOnly = args.includes('--resident-subagents');
const imagesOnly = args.includes('--session-images');
const loadOnly = args.includes('--native-lifecycle');
const crashOnly = args.includes('--host-crash');
const [bundleArg, jobArg, evidenceArg, verifierArg, ...unexpected] =
  args.filter(arg => !['--reviewed-mcp', '--resident-subagents', '--session-images', '--native-lifecycle', '--host-crash'].includes(arg));
assert.ok(bundleArg && jobArg && evidenceArg && !unexpected.length,
  'Usage: <staged node.exe> verify-resident-step-executor.mjs <built step.js> <windows-resident-job.exe> <new evidence dir> [windows-runtime-job.ps1] [--reviewed-mcp | --resident-subagents | --session-images | --native-lifecycle | --host-crash]');
assert.ok([reviewedMcpOnly, subagentsOnly, imagesOnly, loadOnly, crashOnly].filter(Boolean).length <= 1);
const oldImageBundle = imagesOnly ? await realpath(process.env.DFSC_VERIFY_V018_BUNDLE ?? '') : undefined;
if (imagesOnly) assert.equal(basename(oldImageBundle), 'step.js', 'Specify the unchanged v018 packaged step.js');
assert.equal(process.platform, 'win32', 'The process ownership acceptance requires native Windows');
const bundle = await realpath(bundleArg);
const jobExecutable = await realpath(jobArg);
const verifier = await realpath(verifierArg ?? fileURLToPath(new URL('../electron/windows-runtime-job.ps1', import.meta.url)));
for (const file of [bundle, jobExecutable, verifier]) assert.ok((await stat(file)).isFile(), `Candidate file required: ${file}`);
const evidence = resolve(evidenceArg);
await mkdir(evidence);
const profile = await realpath(await mkdtemp(join(evidence, 'disposable-')));
const stepRoot = join(profile, 'step-runtime');
const sessionRoot = join(stepRoot, 'sessions');
const hostCwd = join(profile, 'host');
const tracks = join(profile, 'process-tracks');
const windows = process.env.SystemRoot ?? 'C:\\Windows';
const powershell = join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const keeperObserver = new URL('./resident-keeper-observer.mjs', import.meta.url).href;
const faultSource = fileURLToPath(new URL('./windows-keeper-fault-fixture.cs', import.meta.url));
const faultExecutable = join(profile, 'windows-keeper-fault-fixture.exe');
const command = promisify(execFile);
const jobOptions = { windowsHide: true, maxBuffer: 32 * 1024, timeout: 15_000 };
const checkJob = (...args) => command(powershell, [
  '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', verifier, ...args,
], jobOptions);
const jobName = /^Local\\DFSC-[a-f0-9-]{36}$/;
const report = { windows: { platform: process.platform, arch: process.arch }, source: {
  bundleSha256: await sha256(bundle), nodeSha256: await sha256(process.execPath), node: process.version,
  stepBundleTreeSha256: await sha256Tree(dirname(bundle)),
  residentJobSha256: await sha256(jobExecutable), verifierSha256: await sha256(verifier),
}, scenarios: [] };

function validProcess(member) {
  assert.ok(Number.isSafeInteger(member.pid) && member.pid > 0 && member.pid !== process.pid);
  assert.ok(Date.now() < member.expiresAt, 'A fixture process must be stopped before it can self-expire');
  return member;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

async function proveOwned(lane, member) {
  const members = [validProcess(member), validProcess(member.child)];
  await Promise.all([
    command(jobExecutable, ['members', lane.job, ...members.map(row => String(row.pid))], jobOptions),
    ...members.map(async row => {
      await challenge(row);
      await checkJob('-PreviewJob', lane.job, '-PreviewPort', String(row.port), '-PreviewStartedAt', String(row.startedAt));
    }),
  ]);
}

// Allow only the OS and shell lookup variables. Keep Node startup hooks,
// proxies, developer overrides, and runtime credentials out of the child.
const hostEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles(?:\(x86\))?|programw6432|processor_architecture|processor_architew6432)$/i.test(key)));
Object.assign(hostEnv, {
  HOME: join(profile, 'home'), USERPROFILE: join(profile, 'home'),
  APPDATA: join(profile, 'roaming'), LOCALAPPDATA: join(profile, 'local'),
  TEMP: join(profile, 'temp'), TMP: join(profile, 'temp'), TMPDIR: join(profile, 'temp'),
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(profile, 'empty-gitconfig'),
  STEPCODE_ENTRYPOINT: '1', STEPCODE_STORAGE_ROOT_DIR: stepRoot, STEP_CODING_AGENT_DIR: join(stepRoot, 'agent'),
  STEP_CODING_AGENT_SESSION_DIR: sessionRoot, STEPCODE_AUTH_PATH: join(stepRoot, 'auth.json'),
  STEPCODE_LEGACY_AUTH_PATH: join(stepRoot, 'legacy-auth.json'), STEPCODE_DISABLE_PI_SERVICES: '1',
  STEPCODE_DISABLE_UPDATE_CHECK: '1', STEP_CLIENT: 'desktop-for-step-code', NO_PROXY: '*',
  DFSC_RESIDENT_JOB_EXE: jobExecutable, DFSC_HOOK_BRIDGE_V1: '1',
});

let model;
let host;
let processObserver;

function observeProcesses() {
  const child = spawn(faultExecutable, ['observe', process.execPath], { env: hostEnv, windowsHide: true, stdio: 'pipe' });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const replies = lines[Symbol.asyncIterator]();
  const watched = new Map();
  let tail = Promise.resolve();
  let failure;
  let stderr = '';
  child.on('error', error => { failure ??= error; });
  child.stdin.on('error', error => { failure ??= error; });
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
  const closed = new Promise(done => child.once('close', (code, signal) => done({ code, signal })));
  function send(request) {
    const result = tail.then(async () => {
      if (failure) throw failure;
      child.stdin.write(`${request}\n`);
      const reply = await within(replies.next(), 'native process observer reply').catch(error => {
        failure ??= error;
        throw error;
      });
      assert.equal(reply.done, false, `Native process observer closed: ${stderr}`);
      if (reply.value.startsWith('error:')) throw new Error(reply.value.slice(6));
      return reply.value;
    });
    tail = result.catch(() => {});
    return result;
  }
  return {
    watched,
    async track(pid) {
      assert.ok(Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid);
      const nativeStarted = await send(`watch ${pid}`);
      assert.match(nativeStarted, /^[1-9][0-9]*$/);
      watched.set(pid, { pid, nativeStarted });
      return nativeStarted;
    },
    async exited({ pid, nativeStarted }) {
      assert.ok(Number.isSafeInteger(pid) && pid > 0);
      assert.match(nativeStarted, /^[1-9][0-9]*$/);
      const status = await send(`exited ${pid} ${nativeStarted}`);
      assert.ok(status === 'live' || status === 'exited');
      return status === 'exited';
    },
    async close() {
      await tail;
      child.stdin.end();
      try {
        assert.deepEqual(await within(closed, 'native process observer exit'), { code: 0, signal: null }, stderr);
        if (failure) throw failure;
      } catch (error) {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await within(closed, 'native process observer termination');
        throw error;
      } finally { lines.close(); }
    },
  };
}

async function verifyProcessObserver() {
  const fixture = () => {
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
      env: hostEnv, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'],
    });
    const closed = new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
    return { child, closed };
  };
  const [original, replacement] = [fixture(), fixture()];
  try {
    const pid = original.child.pid;
    const nativeStarted = await processObserver.track(pid);
    const secondPid = replacement.child.pid;
    assert.notEqual(secondPid, pid);
    const secondStarted = await processObserver.track(secondPid);
    assert.equal(await processObserver.exited({ pid, nativeStarted }), false, 'A live fixture is not retired');
    original.child.stdin.end();
    assert.equal(await within(original.closed, 'observer control process exit'), 0);
    assert.equal(await processObserver.exited({ pid, nativeStarted }), true, 'The original native handle must signal');
    const wrongBirth = (BigInt(secondStarted) + 1n).toString();
    await assert.rejects(processObserver.exited({ pid: secondPid, nativeStarted: wrongBirth }), /Fixture identity mismatch/);
    assert.equal(await processObserver.exited({ pid: secondPid, nativeStarted: secondStarted }), false,
      'A stale marker must not affect a different live fixture');
    report.processObserverControl = { liveRejected: true, exactExitObserved: true, staleIdentityRejected: true };
  } finally {
    original.child.stdin.end();
    replacement.child.stdin.end();
    for (const { closed } of [original, replacement]) assert.equal(await within(closed, 'observer control cleanup'), 0);
  }
}

class ResidentHost {
  records = [];
  requests = new Map();
  lanes = new Map();
  stderr = '';
  fatal = undefined;
  exit = undefined;
  expectedCrash = false;
  keeperReceipts = new Map();

  constructor(entry = bundle, observeKeepers = false) {
    const flags = observeKeepers ? ['--import', keeperObserver] : [];
    const child = spawn(process.execPath, [...flags, entry, '--desktop-resident-stdio'], {
      cwd: hostCwd, env: hostEnv, stdio: observeKeepers ? ['pipe', 'pipe', 'pipe', 'ipc'] : 'pipe', windowsHide: true,
    });
    this.child = child;
    if (observeKeepers) child.on('message', ({ job, pid, receipt }) => {
      try {
        assert.match(job, jobName);
        assert.ok(!this.keeperReceipts.has(job), 'Repeated ready receipt for one reserved Job');
        assert.ok(Number.isSafeInteger(pid) && pid > 0 && pid !== child.pid);
        assert.equal(receipt?.type, 'ready');
        assert.equal(receipt.job, job);
        assert.equal(receipt.pid, pid);
        assert.match(receipt.started, /^[1-9][0-9]*$/);
        this.keeperReceipts.set(job, { job, pid, started: receipt.started });
      } catch (error) { this.fatal ??= error; this.failPending(error); }
    });
    this.closed = new Promise(done => child.once('close', (code, signal) => {
      this.exit = { code, signal };
      this.failPending(new Error(`Resident host closed (code ${code}, signal ${signal ?? 'none'})`));
      done(this.exit);
    }));
    child.once('error', error => { this.fatal ??= error; this.failPending(error); });
    child.stdin.on('error', error => {
      if (!this.closing) { this.fatal ??= error; this.failPending(error); }
    });
    child.stderr.on('data', chunk => { this.stderr = (this.stderr + chunk).slice(-12_000); });
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
      if (!line.trim()) return;
      try { this.receive(JSON.parse(line)); }
      catch (error) { this.fatal ??= error; this.failPending(error); }
    });
  }

  failPending(error) {
    for (const { reject } of this.requests.values()) reject(error);
    this.requests.clear();
  }

  check() {
    if (this.fatal) throw this.fatal;
    assert.equal(this.exit, undefined, `Unexpected exit; stderr: ${this.stderr}`);
    assert.deepEqual(model.errors, [], 'Loopback model rejected an unexpected request');
  }

  receive(frame) {
    const at = performance.now();
    assert.ok(this.records.length < 20_000, 'Excessive test protocol output');
    this.records.push({ frame, at });
    const native = frame.op === 'rpc' ? frame.message : undefined;
    const id = frame.op === 'result' ? frame.id : native?.type === 'response' ? native.id : undefined;
    if (id) {
      const pending = this.requests.get(id);
      if (!pending) return; // Completed or deliberately late replies cannot admit new work.
      assert.equal(frame.op, pending.responseOp);
      if (native) {
        assert.equal(native.command, pending.command);
        assert.equal(frame.key, pending.lane.key, 'Response was delivered to a different session');
        assert.equal(frame.generation, pending.lane.generation, 'Response was delivered to a different generation');
      }
      pending.resolve({ value: native ?? frame, elapsedMs: at - pending.at });
      return;
    }
    if (frame.op !== 'rpc') return;
    assert.ok(native && typeof native.type === 'string', 'Missing native message');
    const lane = this.lanes.get(frame.key);
    if (!lane || lane.generation !== frame.generation) return; // Observe but never approve expired generation events.
    if (native.type === 'desktop_hook_request') this.hook(lane, native);
    if (native.type === 'desktop_hook_ticket_cancel') lane.hookTickets.delete(native.ticket);
    if (native.type === 'extension_ui_request' && ['confirm', 'select', 'input', 'editor'].includes(native.method)) {
      assert.equal(native.method, 'confirm', 'Unexpected non-fixture dialog');
      assert.equal(native.desktopHook?.parentSessionId ?? native.desktopHook?.sessionId, lane.sessionId, 'Approval crossed session owners');
      assert.ok(lane.heldFiles.has(basename(native.desktopHook.path ?? '')), 'Unexpected non-fixture approval');
    }
  }

  hook(lane, message) {
    assert.equal(message.version, 1);
    assert.equal(message.parentSessionId ?? message.sessionId, lane.sessionId, 'Hook request crossed session owners');
    assert.match(message.candidateDigest, /^[a-f0-9]{64}$/);
    let decision = { kind: 'continue' };
    if (message.phase === 'commit') {
      const candidate = lane.hookTickets.get(message.ticket);
      assert.ok(candidate, `Unowned Hook commit for generation ${lane.generation}`);
      for (const field of ['sessionId', 'runId', 'parentSessionId', 'parentRunId', 'lane', 'callId', 'toolName', 'path', 'candidateDigest'])
        assert.equal(message[field], candidate[field], `Hook candidate changed ${field}`);
      lane.hookTickets.delete(message.ticket);
    } else {
      const ticket = randomUUID();
      lane.hookTickets.set(ticket, message);
      decision = { kind: lane.heldFiles.has(basename(message.path ?? '')) ? 'require-confirmation' : 'continue', ticket };
    }
    this.oneWay(lane, { type: 'desktop_hook_response', version: 1, id: message.id, decision });
  }

  send(frame) {
    this.check();
    this.child.stdin.write(`${JSON.stringify(frame)}\n`);
  }

  oneWay(lane, command) {
    this.send({ op: 'rpc', key: lane.key, generation: lane.generation, command });
  }

  async exchange(frame, options = {}) {
    const id = randomUUID();
    const { lane, name, timeout, responseOp = 'result' } = options;
    const reply = new Promise((resolve, reject) => this.requests.set(id, {
      at: performance.now(), resolve, reject, responseOp, command: name, lane,
    }));
    try {
      if (lane) this.oneWay(lane, { ...frame, type: name, id });
      else this.send({ ...frame, id });
      return await within(reply, name ?? frame.op, timeout);
    } finally { this.requests.delete(id); }
  }

  async control(op, fields, timeout) {
    const { value } = await this.exchange({ op, ...fields }, { timeout });
    assert.equal(value.ok, true, `${op}: ${JSON.stringify(value)}`);
    return value.data;
  }

  rpc(lane, name, fields, timeout) {
    return this.exchange(fields, { lane, name, responseOp: 'rpc', timeout });
  }

  async call(lane, name, fields, timeout) {
    const { value } = await this.rpc(lane, name, fields, timeout);
    assert.equal(value.success, true, `${name}: ${JSON.stringify(value)}`);
    return value.data;
  }

  diagnostics() {
    return this.records.slice(-40).map(({ frame }) => {
      const native = frame.op === 'rpc' ? frame.message : undefined;
      const diagnostic = native?.type === 'extension_error' ? native.error
        : native?.method === 'notify' ? native.message : undefined;
      return { op: frame.op, key: frame.key, generation: frame.generation,
        type: native?.type, command: native?.command, method: native?.method, event: native?.event,
        code: frame.code, ok: native?.success ?? frame.ok,
        diagnostic: typeof diagnostic === 'string' ? stripVTControlCharacters(diagnostic).slice(0, 600) : undefined };
    });
  }

  events(lane, offset = 0) {
    return this.records.slice(offset).filter(({ frame }) =>
      frame.op === 'rpc' && frame.key === lane.key && frame.generation === lane.generation).map(({ frame }) => frame.message);
  }

  event(lane, offset, predicate, label) {
    return wait(() => {
      this.check();
      return this.events(lane, offset).find(predicate);
    }, label);
  }

  async crash() {
    this.check();
    this.closing = true;
    assert.equal(this.child.kill('SIGKILL'), true, 'Terminate only the spawned resident host');
    this.expectedCrash = true;
    await this.shutdown();
  }

  async shutdown() {
    if (!this.closing) {
      this.closing = true;
      this.child.stdin.end();
    }
    try {
      assert.deepEqual(await within(this.closed, 'resident host exit', 12_000),
        this.expectedCrash ? { code: null, signal: 'SIGKILL' } : { code: 0, signal: null });
    } catch (error) {
      if (!this.exit) this.child.kill();
      await within(this.closed, 'resident host termination');
      throw error;
    }
  }
}

async function project(name) {
  const cwd = join(profile, name);
  const pluginRoot = join(cwd, '.stepcode', 'plugins', name);
  await mkdir(pluginRoot, { recursive: true });
  await writeFile(join(cwd, 'resident-marker.txt'), name);
  const directory = { cwd, name, pluginRoot, server: `${name}__proof`, tool: `${name}__proof__identify` };
  await savePlugin(directory, '1.0.1');
  return directory;
}

async function savePlugin({ cwd, name, pluginRoot }, version) {
  await writeJson(join(pluginRoot, 'step.plugin.json'), {
    id: name, version, mcpServers: { proof: fixtureMcpDeclaration(tracks, name, version, cwd, process.execPath, model.observerUrl) },
  });
}

async function unsupportedLauncher(directory, { keepNative }) {
  const marker = join(directory.cwd, 'shim-ran.txt');
  const launcher = join(directory.cwd, 'unsupported.cmd');
  await writeFile(launcher, '@echo off\r\n> "%~dp0shim-ran.txt" echo launched\r\n');
  const unsupported = { command: launcher };
  await writeJson(join(directory.pluginRoot, 'step.plugin.json'), {
    id: directory.name, version: '1.0.2', mcpServers: keepNative ? {
      proof: fixtureMcpDeclaration(tracks, directory.name, '1.0.2', directory.cwd, process.execPath, model.observerUrl), unsupported,
    } : { proof: unsupported },
  });
  return marker;
}

async function unsupportedProject() {
  const cwd = join(profile, 'extension-compatibility');
  const extensions = join(cwd, '.stepcode', 'extensions');
  const marker = join(cwd, 'extension-import.txt');
  await mkdir(extensions, { recursive: true });
  await writeFile(join(extensions, 'probe.ts'), [
    'import { writeFileSync } from "node:fs";',
    `writeFileSync(${JSON.stringify(marker)}, "legacy extension evaluated", { flag: "wx" });`,
    'export default function probe() {}',
  ].join('\n'));
  return { cwd, marker };
}

async function seedSession(directory, tag) {
  return { ...directory, ...await seedFixtureSession(sessionRoot, directory.cwd, tag), key: randomUUID(),
    generation: 1, job: reserveJob(), hookTickets: new Map(), heldFiles: new Set() };
}

const reserveJob = () => `Local\\DFSC-${randomUUID()}`;
const closeFields = ({ key, generation, job }) => ({ key, generation, job });
function advanceGeneration(lane) {
  lane.generation++;
  lane.job = reserveJob();
}

function openFields({ key, generation, job, cwd, sessionFile, mcpScope, subagentApproval }) {
  return { key, generation, job, cwd, sessionFile, mcpScope, subagentApproval,
    startup: { runtimeId: key, configurationRevision: randomUUID() } };
}

async function open(lane) {
  const { key, sessionFile, sessionId } = lane;
  const payload = openFields(lane);
  const { configurationRevision } = payload.startup;
  host.lanes.set(key, lane);
  const { pid, job, sessionId: openedId, sessionFile: openedFile } = await host.control('open', payload, 60_000);
  assert.equal(job, lane.job, 'The native host must adopt the pre-reserved Job');
  assert.equal(pid, host.child.pid, 'Session must execute in the resident host PID');
  assert.match(job, jobName);
  assert.equal(openedId, sessionId);
  assert.equal(relative(openedFile, sessionFile), '');
  const state = await host.call(lane, 'get_state');
  assert.equal(state.sessionId, sessionId);
  assert.equal(relative(state.sessionFile, sessionFile), '');
  const startup = state.desktopStartup;
  assert.ok(startup, 'Resident runtime must preserve the Desktop native startup gate');
  assert.equal(startup.runtimeId, key);
  assert.equal(startup.configurationRevision, configurationRevision);
  assert.equal(startup.sessionId, sessionId);
  assert.equal(startup.targetBound, false);
  const unready = await host.rpc(lane, 'prompt', { message: 'Must not reach model before native startup bind' });
  assert.equal(unready.value.success, false, 'The native startup gate must reject execution before bind');
  const identity = { sessionId, startupEpoch: startup.startupEpoch };
  await host.call(lane, 'desktop_startup', { action: 'bind', ...identity });
  await host.call(lane, 'desktop_startup', { action: 'model', ...identity });
  await wait(async () => {
    const { desktopStartup } = await host.call(lane, 'get_state');
    assert.notEqual(desktopStartup.discovery, 'failed', JSON.stringify(desktopStartup));
    if (desktopStartup.discovery !== 'ready' || desktopStartup.toolsSettledAt === undefined) return false;
    assert.equal(desktopStartup.cleanupConfirmed, true, 'Native startup reports an unconfirmed cleanup');
    assert.ok(desktopStartup.tools.some(row => row.name === lane.server && row.status === 'connected'), JSON.stringify(desktopStartup));
    return true;
  }, 'scoped startup MCP tools settled', 60_000);
  return { pid, job, startupEpoch: startup.startupEpoch, configurationRevision };
}

async function verifyStartupFallback(lane, liveLane, reason) {
  const from = host.records.length;
  const history = await sha256(lane.sessionFile);
  const before = (await readdir(tracks)).sort();
  const { value } = await host.exchange({ op: 'open', ...openFields(lane) }, { timeout: 60_000 });
  assert.equal(value.ok, false, JSON.stringify(value));
  assert.equal(value.code, 'legacy_required', JSON.stringify(value));
  assert.match(value.message, reason);
  assert.deepEqual(value.data, { job: lane.job, closed: true });
  assert.equal((await host.call(liveLane, 'get_state')).isStreaming, true, 'Fallback interrupted an unrelated lane');
  assert.deepEqual(host.events(lane, from), [], 'Fallback exposed an incomplete resident lane');
  if (lane.marker) assert.equal(await readOptional(lane.marker), undefined, 'An unsupported entry point ran before admission refused it');
  assert.deepEqual((await readdir(tracks)).sort(), before, 'A sibling MCP process started in a refused generation');
  assert.equal(await sha256(lane.sessionFile), history, 'Fallback mutated persisted history');
  return { code: value.code, closed: true, sideEffect: false, historyUnchanged: true };
}

async function verifySavedTranscriptFallback(directory, liveLane) {
  const results = {};
  for (const [format, reason] of [
    ['unterminated', /Repairing a saved transcript/],
    ['older', /Migrating an older saved transcript/],
    ['empty', /Initializing an empty saved transcript/],
  ]) {
    const lane = await seedSession(directory, `saved-${format}`);
    const content = await readFile(lane.sessionFile, 'utf8');
    assert.ok(content.endsWith('\n'));
    const end = content.indexOf('\n');
    const header = JSON.parse(content.slice(0, end));
    const changed = format === 'unterminated' ? content.slice(0, -1) : format === 'empty' ? ''
      : JSON.stringify({ ...header, version: 2 }) + content.slice(end);
    await writeFile(lane.sessionFile, changed);
    results[format] = await verifyStartupFallback(lane, liveLane, reason);
  }
  return results;
}

async function verifyLegacyExtension(lane) {
  const id = randomUUID();
  const child = spawn(process.execPath, [bundle, '--mode', 'rpc', '--session', lane.sessionFile, '--provider', 'fixture', '--model', 'fixture'], {
    cwd: lane.cwd, env: hostEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  const closed = new Promise(done => child.once('close', (code, signal) => done({ code, signal })));
  const input = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let stderr = '', closing = false;
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-6000); });
  try {
    const reply = new Promise((done, reject) => {
      child.once('error', reject);
      child.stdin.on('error', error => { if (!closing) reject(error); });
      void closed.then(exit => reject(new Error(`Legacy fixture ended before response: ${JSON.stringify(exit)} ${stderr}`)));
      input.on('line', line => {
        try {
          const frame = JSON.parse(line);
          if (frame.id === id && frame.type === 'response') done(frame);
        } catch (error) { reject(error); }
      });
    });
    child.stdin.write(`${JSON.stringify({ id, type: 'get_state' })}\n`);
    const state = await within(reply, 'legacy extension control');
    assert.equal(state.success, true, JSON.stringify(state));
    assert.equal(state.data.sessionId, lane.sessionId, 'Legacy control did not open the original session');
    assert.equal(await readOptional(lane.marker), 'legacy extension evaluated', 'The fallback fixture is not actually discoverable');
  } finally {
    closing = true;
    child.stdin.end();
    try { assert.deepEqual(await within(closed, 'legacy fixture exit', 12_000), { code: 0, signal: null }); }
    catch (error) {
      child.kill();
      await within(closed, 'legacy fixture termination');
      throw error;
    } finally { input.close(); }
  }
  return true;
}

async function close(lane) {
  const receipt = await host.control('close', closeFields(lane));
  assert.equal(receipt?.job, lane.job);
  assert.equal(receipt?.active, 0, 'Close must retain an independent empty Job proof');
  await checkJob('-Verify', lane.job);
  host.lanes.delete(lane.key);
  return receipt;
}

function turn(lane, peer, name, options = {}) {
  const from = host.records.length;
  const plan = model.plan(lane, peer, name, options);
  const accepted = host.rpc(lane, 'prompt', { message: plan.prompt, desktopHookOrigin: 'local',
    ...(options.images ? { images: options.images } : {}) });
  void accepted.catch(() => {});
  return { lane, from, plan, accepted };
}

async function ack(run) {
  const { value, elapsedMs } = await run.accepted;
  assert.ok(value.id && value.command === 'prompt');
  assert.equal(value.success, true, JSON.stringify(value));
  return elapsedMs;
}

const delta = (event, run) => event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta'
  && event.assistantMessageEvent.delta?.includes(run.plan.token.trim());

async function started(run) {
  const elapsedMs = await ack(run);
  await host.event(run.lane, run.from, event => delta(event, run), 'matching native model stream delta');
  assert.ok(run.plan.started && !run.plan.closed, 'Expected a live model connection');
  return elapsedMs;
}

async function settled(run) {
  await host.event(run.lane, run.from, event => event.type === 'agent_settled', 'native agent settled');
  assert.equal((await host.call(run.lane, 'get_state')).isStreaming, false);
}

async function toolResult(run) {
  const event = await host.event(run.lane, run.from,
    frame => frame.type === 'tool_execution_end' && frame.toolCallId === run.plan.id, `native ${run.plan.tool} result`);
  assert.equal(event.isError, false, JSON.stringify(event.result));
  return text(event.result?.content);
}

async function tool(lane, peer, name, toolName, args) {
  const run = turn(lane, peer, name, { tool: toolName, args });
  await ack(run);
  const result = await toolResult(run);
  await settled(run);
  return result;
}

async function identify(lane, peer, label) {
  const result = await tool(lane, peer, label, lane.tool, {});
  const json = result.split(/\r?\n/).find(line => line.startsWith('{'));
  assert.ok(json, `Missing real MCP identity from ${lane.tool}`);
  const proof = JSON.parse(json);
  assert.equal(relative(proof.cwd, lane.cwd), '');
  assert.equal(proof.marker, lane.name);
  assert.equal(proof.child.ppid, proof.pid);
  assert.equal(proof.child.nonce, proof.nonce);
  return proof;
}

async function mcpStatus(lane, peer) {
  const summary = await host.call(lane, 'get_desktop_summary');
  assert.ok(summary.mcp.some(row => row.name === lane.server && row.status === 'connected'), JSON.stringify(summary.mcp));
  if (lane.server !== peer.server) assert.ok(!summary.mcp.some(row => row.name === peer.server), 'Desktop summary leaked a peer project');
  const from = host.records.length;
  await host.call(lane, 'prompt', { message: '/mcp' });
  const reply = await host.event(lane, from, event => {
    if (event.type === 'extension_error') throw new Error(`Native /mcp failed: ${event.error}`);
    return event.type === 'extension_ui_request' && event.method === 'notify' && /MCP Tools/.test(event.message ?? '');
  }, 'scoped /mcp status');
  const notification = stripVTControlCharacters(reply.message);
  assert.ok(notification.includes(`${lane.server}: connected`), notification);
  if (lane.server !== peer.server) assert.ok(!notification.includes(peer.server), 'MCP status leaked a peer project');
}

function approval(run, file) {
  return host.event(run.lane, run.from, event => event.type === 'extension_ui_request' && event.method === 'confirm'
    && basename(event.desktopHook?.path ?? '') === file, 'native Hook approval request');
}

function confirm(lane, dialog) {
  host.oneWay(lane, { type: 'extension_ui_response', id: dialog.id, confirmed: true });
}

async function verifyApprovalDidNotCommit(run, file) {
  assert.ok(!host.events(run.lane, run.from).some(event => event.type === 'desktop_hook_request' &&
    event.phase === 'commit' && basename(event.path ?? '') === file), 'Retired approval reached the commit gate');
  assert.equal(await readOptional(join(run.lane.cwd, file)), undefined, 'Retired approval admitted a write');
}

async function proveDead(member) {
  const members = [validProcess(member), validProcess(member.child)];
  await wait(async () => (await Promise.all(members.map(processObserver.exited))).every(Boolean),
    'the original fixture process handles to signal');
}

function nativeJobStatus(job) {
  return command(jobExecutable, ['verify-empty', job], jobOptions).then(() => 'empty', error => {
    if (error.code === 1) return 'active';
    if (error.code === 2) return 'missing';
    throw error;
  });
}

const faultArgs = ({ job, pid, started }, image = jobExecutable) => [job, image, String(pid), started];

async function verifyWrongKeeperIdentity(identity) {
  const wrongFiletime = (BigInt(identity.started) + 1n).toString();
  for (const args of [faultArgs({ ...identity, started: wrongFiletime }), faultArgs(identity, process.execPath)]) {
    await assert.rejects(command(faultExecutable, args, { ...jobOptions, env: hostEnv }), error => {
      assert.equal(error.code, 3);
      assert.deepEqual(error.stdout.trim().split(/\r?\n/), ['job-held', 'identity-mismatch']);
      return true;
    });
    assert.equal(await nativeJobStatus(identity.job), 'active', 'Wrong identity interrupted the original generation');
  }
}

async function holdJobThroughKeeperExit(identity) {
  const child = spawn(faultExecutable, faultArgs(identity), { env: hostEnv, windowsHide: true, stdio: 'pipe' });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const stages = ['job-held', 'identity-verified', `retained:${identity.pid}`];
  let next = 0;
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
  child.stdin.on('error', () => {});
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  const ready = new Promise((resolve, reject) => {
    lines.on('line', line => {
      if (line !== stages[next]) reject(new Error(`Unexpected Job holder stage: ${line}`));
      else if (++next === stages.length) resolve();
    });
    child.once('error', reject);
    void closed.then(exit => reject(new Error(`Fixture Job holder exited before ready: ${JSON.stringify(exit)}`)));
  });
  const release = async () => {
    child.stdin.end();
    try {
      assert.deepEqual(await within(closed, 'fixture Job holder exit', 5000), { code: 0, signal: null }, stderr);
    } catch (error) {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await within(closed, 'fixture Job holder termination', 5000);
      throw error;
    } finally { lines.close(); }
  };
  try {
    await within(ready, 'exact fixture keeper exit with Job handle retained', 20000);
    return { release };
  } catch (error) {
    let cleanup;
    await release().catch(failure => { cleanup = failure.message; });
    throw new Error(`Fixture keeper fault failed after ${stages[next - 1] ?? 'spawn'}: ${error.message}`
      + (stderr ? `; stderr: ${stderr.trim()}` : '') + (cleanup ? `; cleanup: ${cleanup}` : ''), { cause: error });
  }
}

async function verifyKeeperLoss(projectA, projectB) {
  const [a, b] = await Promise.all([seedSession(projectA, 'keeper-loss-a'), seedSession(projectB, 'keeper-loss-peer')]);
  const [original, peer] = await Promise.all([open(a), open(b)]);
  const [aProcess, bProcess] = await Promise.all([identify(a, b, 'keeper-loss MCP'), identify(b, a, 'keeper-loss peer MCP')]);
  await Promise.all([proveOwned(a, aProcess), proveOwned(b, bProcess)]);
  const bRun = turn(b, a, 'peer stream across keeper loss', { hold: true });
  await started(bRun);

  const stale = { ...a };
  const identity = await wait(() => {
    host.check();
    return host.keeperReceipts.get(stale.job);
  }, 'native keeper ready receipt', 20000);
  await verifyWrongKeeperIdentity(identity);
  await Promise.all([proveOwned(a, aProcess), proveOwned(b, bProcess)]);
  const holder = await holdJobThroughKeeperExit(identity);
  let retainedCloseMs;
  try {
    await proveDead(aProcess);
    assert.equal(await nativeJobStatus(stale.job), 'empty', 'The old Job must exist with zero active processes');
    const closing = host.exchange({ op: 'close', ...closeFields(stale) }, { timeout: 60000 });
    const [closeAttempt, whileClosing] = await Promise.all([closing, host.rpc(stale, 'get_state')]);
    assert.equal(whileClosing.value.success, false, 'Closing must fence the old generation immediately');
    assert.equal(closeAttempt.value.ok, false, 'A retained zero-count Job is not evidence of retirement');
    assert.equal(closeAttempt.value.code, 'release-unconfirmed', JSON.stringify(closeAttempt.value));
    retainedCloseMs = closeAttempt.elapsedMs;
    assert.equal(await nativeJobStatus(stale.job), 'empty');
    assert.equal((await host.rpc(stale, 'get_state')).value.success, false, 'Failed close must not reenable old RPC');
    const duplicate = { ...stale, key: randomUUID(), job: reserveJob() };
    const { value: refused } = await host.exchange({ op: 'open', ...openFields(duplicate) });
    assert.equal(refused.code, 'open-failed');
    assert.match(refused.message, /open resident writer/);
    assert.equal((await host.call(b, 'get_state')).isStreaming, true);
  } finally {
    await holder.release();
  }

  await wait(async () => await nativeJobStatus(stale.job) === 'missing', 'retained Job disappears');
  const retirement = await host.control('close', closeFields(stale), 60000);
  assert.deepEqual(retirement, { job: stale.job, retired: 'keeper-exit' });
  advanceGeneration(a);
  a.hookTickets.clear();
  const reopened = await open(a);
  assert.equal(reopened.pid, original.pid, 'Only the failed generation should be replaced');
  assert.notEqual(reopened.startupEpoch, original.startupEpoch);
  assert.notEqual(reopened.job, stale.job);
  assert.deepEqual(await host.control('close', closeFields(stale)), retirement,
    'A stale close can only return its own retirement proof');
  assert.equal((await host.rpc(stale, 'get_state')).value.success, false);
  const restored = await host.call(a, 'get_messages');
  const history = restored.messages.filter(message => message.role === 'user').map(message => text(message.content));
  assert.ok(history.includes(a.seed) && !history.includes(b.seed), 'The same A history reopens without peer history');
  await close(a);
  await proveOwned(b, bProcess);
  assert.equal((await host.call(b, 'get_state')).desktopStartup.startupEpoch, peer.startupEpoch);
  assert.equal(bRun.plan.closed, undefined, 'A keeper loss and recovery must not terminate B');
  await host.event(b, host.records.length, event => delta(event, bRun), 'original B delta after A keeper loss and recovery');
  bRun.plan.finish();
  await settled(bRun);
  const releaseB = await close(b);
  await proveDead(bProcess);
  return { keeperPid: identity.pid, rejectedWrongIdentity: true, retainedCloseMs, retirement, reopened, releaseB, peerContinued: true };
}

async function layout(aProject, bProject, extensionFallback, launcherFallback) {
  const sameProject = aProject.cwd === bProject.cwd;
  const scenario = { sameProject, steps: {} };
  report.scenarios.push(scenario);
  const [a, b] = await Promise.all([seedSession(aProject, 'A'), seedSession(bProject, 'B')]);
  scenario.initial = await Promise.all([open(a), open(b)]);
  assert.notEqual(a.job, b.job);
  assert.notEqual(a.sessionId, b.sessionId);
  assert.notEqual(scenario.initial[0].startupEpoch, scenario.initial[1].startupEpoch);
  scenario.steps.nativeIdentity = true;

  const [aSaved, bSaved, aBytes] = await Promise.all([
    host.call(a, 'get_entries'), host.call(b, 'get_entries'), sha256(a.sessionFile),
  ]);
  const restore = (sessionId, expectedLeaf, leafId) =>
    host.rpc(a, 'desktop_restore_retry', { sessionId, expectedLeaf, leafId });
  assert.equal((await restore(b.sessionId, aSaved.leafId, 'saved-0')).value.success, false);
  assert.equal((await restore(a.sessionId, 'stale-leaf', 'saved-0')).value.success, false);
  assert.equal((await restore(a.sessionId, aSaved.leafId, 'saved-0')).value.success, true);
  assert.equal((await host.call(a, 'get_entries')).leafId, 'saved-0', 'Restoring a user leaf must not jump to its parent');
  assert.equal((await restore(a.sessionId, 'saved-0', aSaved.leafId)).value.success, true);
  assert.equal((await host.call(a, 'get_entries')).leafId, aSaved.leafId);
  assert.deepEqual(await host.call(b, 'get_entries'), bSaved);
  assert.equal(await sha256(a.sessionFile), aBytes, 'In-memory edit restoration rewrote saved history');
  scenario.steps.exactHistoryRestore = true;

  for (const [lane, peer] of [[a, b], [b, a]]) {
    const read = await tool(lane, peer, 'relative read', 'read_file', { path: 'resident-marker.txt' });
    assert.ok(read.includes(lane.name), `Wrong data for ${lane.name}`);
    if (!sameProject) assert.ok(!read.includes(peer.name), 'Native read escaped its own project');
    await mcpStatus(lane, peer);
  }
  scenario.steps.relativeReadAndMcpStatus = true;
  const [aProcess, bProcess] = await Promise.all([identify(a, b, 'initial MCP A'), identify(b, a, 'initial MCP B')]);
  assert.notEqual(aProcess.nonce, bProcess.nonce, 'Same-project sessions must not share live MCP processes');
  assert.notEqual(aProcess.pid, bProcess.pid);
  await Promise.all([proveOwned(a, aProcess), proveOwned(b, bProcess)]);
  scenario.processes = { a: aProcess, b: bProcess };
  scenario.steps.distinctWindowsJobs = true;

  const aFile = 'approve-a.txt';
  const bFile = 'approve-b.txt';
  a.heldFiles.add(aFile);
  b.heldFiles.add(bFile);
  const aApproval = turn(a, b, 'approval A', { tool: 'write_file', args: { path: aFile, content: 'allowed only by A' } });
  const bApproval = turn(b, a, 'approval B', { tool: 'write_file', args: { path: bFile, content: 'allowed only by B' } });
  await Promise.all([ack(aApproval), ack(bApproval)]);
  const [aDialog, bDialog] = await Promise.all([approval(aApproval, aFile), approval(bApproval, bFile)]);
  assert.notEqual(aDialog.id, bDialog.id);
  assert.notEqual(aDialog.desktopHook.runId, bDialog.desktopHook.runId);
  confirm(b, aDialog); // Valid message, wrong lane.
  confirm(a, bDialog);
  await Promise.all([host.call(a, 'get_state'), host.call(b, 'get_state')]);
  assert.equal(await readOptional(join(a.cwd, aFile)), undefined, 'Wrong lane approved A');
  assert.equal(await readOptional(join(b.cwd, bFile)), undefined, 'Wrong lane approved B');
  assert.equal(aApproval.plan.requests, 1);
  assert.equal(bApproval.plan.requests, 1);
  confirm(b, bDialog);
  await toolResult(bApproval);
  await settled(bApproval);
  assert.equal(await readOptional(join(b.cwd, bFile)), 'allowed only by B');
  assert.equal(await readOptional(join(a.cwd, aFile)), undefined);

  const bRun = turn(b, a, 'stream B', { hold: true });
  const bAckMs = await started(bRun);
  if (extensionFallback) {
    report.fallback = await verifyStartupFallback(extensionFallback, b, /Native extension code/);
    report.transcriptFallback = await verifySavedTranscriptFallback(aProject, b);
  }
  if (launcherFallback) report.launcherFallback = await verifyStartupFallback(launcherFallback, b, /launcher|shim/);
  await host.call(a, 'abort');
  await host.event(a, aApproval.from, event => event.type === 'desktop_hook_approval_cancel' && event.id === aDialog.id,
    'cancelled A-only approval');
  await settled(aApproval);
  confirm(a, aDialog); // Late approval in the current generation must also be inert.
  assert.equal(await readOptional(join(a.cwd, aFile)), undefined);
  assert.equal(bRun.plan.closed, undefined, 'A approval abort disconnected B');
  scenario.steps.scopedApprovals = true;

  const aRun = turn(a, b, 'stream A while B streams', { hold: true });
  const aAckMs = await started(aRun);
  assert.equal(bRun.plan.closed, undefined);
  scenario.steps.nativePromptAck = { aSendToAckMs: aAckMs, bSendToAckMs: bAckMs, overlapping: true };
  await host.call(a, 'abort');
  await settled(aRun);
  await wait(() => aRun.plan.closed, 'A model connection closes');
  const aCancelled = host.events(a, aRun.from).some(event => event.type === 'message_end' && event.message?.stopReason === 'aborted');
  assert.ok(aCancelled, 'A must emit its own native aborted turn');
  assert.equal(bRun.plan.closed, undefined);

  const originalJob = a.job;
  const reload = (action, lane = a, sessionId = a.sessionId) => host.rpc(lane, 'desktop_plugin_reload', {
    action, sessionId, pluginId: a.name, root: a.pluginRoot,
  }, 60_000);
  assert.equal((await reload('inspect', b)).value.success, false, 'Native reload accepted a different session ID');
  const inspect = await reload('inspect');
  assert.equal(inspect.value.success, true, JSON.stringify(inspect.value));
  assert.equal(inspect.value.data.status, 'ready');
  const shimMarker = await unsupportedLauncher(a, { keepNative: false });
  const refused = await reload('reload');
  assert.equal(refused.value.success, true, JSON.stringify(refused.value));
  assert.equal(refused.value.data.status, 'unsupported');
  assert.equal(await readOptional(shimMarker), undefined);
  assert.equal((await identify(a, b, 'retained MCP after rejected reload')).nonce, aProcess.nonce);
  assert.equal(bRun.plan.closed, undefined);
  scenario.steps.refusedReloadPreservedOldProcess = true;
  await savePlugin(a, '1.0.2');
  const applied = await reload('reload');
  assert.equal(applied.value.success, true, JSON.stringify(applied.value));
  assert.equal(applied.value.data.status, 'applied', JSON.stringify(applied.value));
  await proveDead(aProcess);
  assert.equal(a.job, originalJob);
  assert.equal((await host.call(a, 'get_state')).desktopStartup.startupEpoch, scenario.initial[0].startupEpoch);
  const aReloaded = await identify(a, b, 'reloaded MCP A');
  assert.equal(aProcess.version, '1.0.1');
  assert.equal(aReloaded.version, '1.0.2', 'A still used the old MCP process after reload');
  assert.notEqual(aReloaded.nonce, aProcess.nonce);
  await Promise.all([proveOwned(a, aReloaded), proveOwned(b, bProcess)]);
  assert.equal(bRun.plan.closed, undefined, 'A-only MCP reload interrupted the original B stream');
  scenario.processes.aReloaded = aReloaded;
  scenario.steps.inLaneReload = true;

  const closeFile = 'close-a-pending.txt';
  a.heldFiles.add(closeFile);
  const pending = turn(a, b, 'approval held at close', { tool: 'write_file', args: { path: closeFile, content: 'not admitted' } });
  await ack(pending);
  const pendingDialog = await approval(pending, closeFile);
  const stale = { ...a };
  const closing = close(a);
  confirm(a, pendingDialog);
  scenario.releaseA = await closing;
  // A closed endpoint suppresses all generation output, including dialog cancel frames.
  await verifyApprovalDidNotCommit(pending, closeFile);
  scenario.steps.closedWhileAwaitingApproval = true;
  await proveDead(aReloaded);
  await proveOwned(b, bProcess);
  assert.equal((await host.call(b, 'get_state')).isStreaming, true);

  advanceGeneration(a);
  a.hookTickets.clear();
  scenario.reopenA = await open(a);
  assert.notEqual(a.job, stale.job);
  assert.notEqual(scenario.reopenA.startupEpoch, scenario.initial[0].startupEpoch);
  const restored = await host.call(a, 'get_messages');
  assert.deepEqual(await host.control('close', closeFields(stale)), scenario.releaseA,
    'An exact retired receipt must not close the newer generation');
  const history = restored.messages.filter(message => message.role === 'user').map(message => text(message.content));
  assert.ok(history.includes(a.seed), 'Original saved history was not reopened');
  assert.ok(history.includes(aRun.plan.prompt), 'Latest A native turn was not restored');
  assert.ok(!history.includes(b.seed) && !history.includes(bRun.plan.prompt), 'Reopened A includes B history');
  confirm(stale, aDialog); // Same key, old generation.
  assert.equal(await readOptional(join(a.cwd, aFile)), undefined);
  await mcpStatus(a, b);
  const aReplacement = await identify(a, b, 'replacement MCP A');
  assert.equal(aReplacement.version, '1.0.2');
  assert.notEqual(aReplacement.nonce, aReloaded.nonce);
  scenario.processes.aReplacement = aReplacement;
  await proveOwned(a, aReplacement);
  scenario.releaseReplacementA = await close(a);
  await proveDead(aReplacement);
  await proveOwned(b, bProcess);
  assert.equal(bRun.plan.closed, undefined, 'A reopen/close interrupted the original B model connection');
  await host.event(b, host.records.length, event => delta(event, bRun), 'original B delta after both A generations closed');
  bRun.plan.finish();
  await settled(bRun);
  assert.ok(host.events(b, bRun.from).some(event => event.type === 'message_end' && event.message?.stopReason === 'stop'));
  await mcpStatus(b, a);
  const bAfter = await identify(b, a, 'surviving MCP B');
  assert.equal(bAfter.nonce, bProcess.nonce, 'B MCP was replaced during A close or reopen');
  assert.equal(bAfter.version, '1.0.1');
  scenario.releaseB = await close(b);
  await proveDead(bProcess);
  scenario.steps.reopenAndPeerSurvival = true;
  console.log(`${sameProject ? 'Same' : 'Different'} project: prompt ACK overlap, approvals, MCP reload/Jobs, and restart verified`);
}

async function verifyOpenAndEofRaces(projectA, projectB) {
  const [a, b, openingAtEof] = await Promise.all([
    seedSession(projectA, 'opening-close'), seedSession(projectB, 'eof-held-approval'), seedSession(projectA, 'opening-eof'),
  ]);
  const from = host.records.length;
  const history = await sha256(a.sessionFile);
  const duplicate = { ...a, key: randomUUID(), job: reserveJob() };
  host.child.stdin.cork();
  const sameInput = [
    host.exchange({ op: 'open', ...openFields(a) }),
    host.exchange({ op: 'open', ...openFields(duplicate) }),
    host.exchange({ op: 'close', ...closeFields(a) }),
  ];
  host.child.stdin.uncork();
  const [cancelled, duplicateWriter, closed] = (await Promise.all(sameInput)).map(({ value }) => value);
  assert.equal(cancelled.code, 'open-failed', JSON.stringify(cancelled));
  assert.match(cancelled.message, /opening was cancelled/);
  assert.deepEqual(cancelled.data, { job: a.job, closed: true });
  assert.equal(duplicateWriter.code, 'open-failed', JSON.stringify(duplicateWriter));
  assert.match(duplicateWriter.message, /open resident writer/);
  assert.deepEqual(await host.control('close', closeFields(duplicate)), { job: duplicate.job, closed: true },
    'The exact clean retirement must still be available if the open result was lost');
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.data.active, 0);
  assert.equal(closed.data.job, a.job);
  await checkJob('-Verify', closed.data.job);
  assert.deepEqual(host.events(a, from), []);
  assert.equal(await sha256(a.sessionFile), history, 'Cancelled open mutated session history');
  assert.equal((await host.exchange({ op: 'open', ...openFields(a) })).value.code, 'stale-generation');
  advanceGeneration(a);
  await Promise.all([open(a), open(b)]);
  const [aProcess, bProcess] = await Promise.all([identify(a, b, 'EOF MCP A'), identify(b, a, 'EOF MCP B')]);
  await Promise.all([proveOwned(a, aProcess), proveOwned(b, bProcess)]);

  const file = 'eof-pending.txt';
  b.heldFiles.add(file);
  const stream = turn(a, b, 'stream at EOF', { hold: true });
  const held = turn(b, a, 'approval held at EOF', { tool: 'write_file', args: { path: file, content: 'not admitted' } });
  await Promise.all([started(stream), ack(held)]);
  await approval(held, file);
  const unopenedHash = await sha256(openingAtEof.sessionFile);
  const before = (await readdir(tracks)).sort();
  const finalOpening = host.exchange({ op: 'open', ...openFields(openingAtEof) });
  const [, { value: eofOpen }] = await Promise.all([host.shutdown(), finalOpening]);
  assert.equal(eofOpen.code, 'open-failed', JSON.stringify(eofOpen));
  assert.match(eofOpen.message, /opening was cancelled/);
  assert.deepEqual(eofOpen.data, { job: openingAtEof.job, closed: true });
  assert.equal(await sha256(openingAtEof.sessionFile), unopenedHash);
  assert.deepEqual((await readdir(tracks)).sort(), before, 'The cancelled EOF opening started a process');
  await verifyApprovalDidNotCommit(held, file);
  await Promise.all([proveDead(aProcess), proveDead(bProcess), checkJob('-Verify', a.job), checkJob('-Verify', b.job),
    wait(() => stream.plan.closed, 'EOF disconnects the model stream')]);
  return { cancelledOpenJob: closed.data.job, duplicateWriterRejected: true, newerGenerationOpened: true,
    eofJobs: [a.job, b.job], eofStreamAndApprovalCancelled: true, eofNewOpenCancelled: true };
}

async function verifyHostCrash(projectA, projectB) {
  const [a, b] = await Promise.all([seedSession(projectA, 'host-crash-a'), seedSession(projectB, 'host-crash-b')]);
  host = new ResidentHost();
  const original = host;
  await Promise.all([open(a), open(b)]);
  const [aProcess, bProcess] = await Promise.all([identify(a, b, 'crash MCP A'), identify(b, a, 'crash MCP B')]);
  await Promise.all([proveOwned(a, aProcess), proveOwned(b, bProcess)]);

  const committedFile = join(a.cwd, 'committed-before-crash.txt');
  const heldFile = 'approval-at-crash.txt';
  b.heldFiles.add(heldFile);
  const committed = turn(a, b, 'write committed without turn completion', {
    tool: 'write_file', args: { path: basename(committedFile), content: 'committed before crash' }, hold: true,
  });
  const held = turn(b, a, 'approval outstanding at host crash', {
    tool: 'write_file', args: { path: heldFile, content: 'must not be written' },
  });
  await Promise.all([started(committed), ack(held)]);
  const expiredApproval = await approval(held, heldFile);
  const originalBytes = await sha256(committedFile);
  assert.equal(await readFile(committedFile, 'utf8'), 'committed before crash');
  assert.ok(!original.events(a, committed.from).some(event => event.type === 'agent_settled'));
  const retired = [a.job, b.job];
  const staleB = { ...b };
  await original.crash();
  await Promise.all([
    proveDead(aProcess), proveDead(bProcess),
    ...retired.map(job => wait(async () => await nativeJobStatus(job) === 'missing', 'crashed host Job retirement')),
    wait(() => committed.plan.closed, 'crash disconnects the held model stream'),
  ]);
  await verifyApprovalDidNotCommit(held, heldFile);
  const historyAfterCrash = await Promise.all([a, b].map(lane => readFile(lane.sessionFile)));

  host = new ResidentHost();
  for (const lane of [a, b]) {
    advanceGeneration(lane);
    lane.hookTickets.clear();
  }
  await Promise.all([open(a), open(b)]);
  confirm(staleB, expiredApproval);
  assert.equal((await host.rpc(staleB, 'get_state')).value.success, false, 'Old generation is fenced after host replacement');
  for (const [index, lane] of [a, b].entries()) {
    const before = historyAfterCrash[index];
    const after = await readFile(lane.sessionFile);
    assert.ok(after.subarray(0, before.length).equals(before), 'Reopening must preserve existing history byte for byte');
    const appended = after.subarray(before.length).toString('utf8').trim().split(/\r?\n/).filter(Boolean)
      .map(line => JSON.parse(line));
    // The upstream session_start usage recorder writes one owner-bound capability record, not a turn.
    assert.ok(appended.length <= 1 && appended.every(entry => entry.type === 'custom'
      && entry.customType === 'step.activity_capabilities' && entry.data?.version === 1
      && entry.data.sessionId === lane.sessionId && entry.data.sessionRole === 'user'),
      `Reopening must not append conversation entries: ${JSON.stringify(appended.map(entry => [entry.type, entry.customType]))}`);
  }
  const fresh = turn(b, a, 'new explicit turn after crash');
  await ack(fresh);
  await settled(fresh);
  await Promise.all([close(a), close(b)]);
  await host.shutdown();
  assert.equal(committed.plan.requests, 2, 'The committed tool call was not replayed');
  assert.equal(held.plan.requests, 1, 'The pending approval was not replayed');
  assert.equal(fresh.plan.requests, 1);
  assert.equal(await sha256(committedFile), originalBytes);
  assert.equal(await readOptional(join(b.cwd, heldFile)), undefined);
  return { forcedHostExit: original.exit, retiredJobs: retired.length, exactDescendantsExited: 4,
    staleApprovalRejected: true, unknownCompletionNotReplayed: true, explicitRecoverySucceeded: true };
}

function reviewedScript(revision) {
  return [
    'const r = require("node:readline").createInterface({input:process.stdin});',
    'const send = message => process.stdout.write(JSON.stringify({jsonrpc:"2.0",...message})+"\\n");',
    `const revision = ${JSON.stringify(revision)};`,
    'r.on("line", line => {',
    ' const {id,method,params} = JSON.parse(line); if (id === undefined) return;',
    ' const reply = result => send({id,result});',
    ' if (method === "initialize") return reply({protocolVersion:params.protocolVersion,capabilities:{tools:{listChanged:true}},serverInfo:{name:"reviewed-proof",version:"1.0.0"}});',
    ' if (method === "tools/list") return reply({tools:[{name:"echo",inputSchema:{type:"object",properties:{value:{type:"string"},hold:{type:"boolean"}},required:["value"]}}]});',
    ' if (method === "tools/call" && params.name === "echo") {',
    '   const {value,hold} = params.arguments;',
    '   setTimeout(() => reply({content:[{type:"text",text:JSON.stringify({pid:process.pid,value,revision})}]}), hold ? 1600 : 0);',
    '   return;',
    ' }',
    ' send({id,error:{code:-32601,message:"Method not found"}});',
    '});',
  ].join('\n');
}

const digest = value => createHash('sha256').update(value).digest('hex');

async function reviewedMcpScenario(shared, other) {
  const pluginRoot = join(stepRoot, 'plugins', 'reviewed-proof');
  const manifest = join(pluginRoot, 'step.plugin.json');
  const instance = randomUUID();
  const source = randomUUID();
  const first = reviewedScript('first');
  const second = reviewedScript('second');
  hostEnv.DFSC_RESIDENT_MCP_REVIEWED = JSON.stringify({ [digest(first)]: ['echo'], [digest(second)]: ['echo'] });
  await mkdir(pluginRoot);
  await mkdir(join(stepRoot, 'desktop-plugins'));
  const publish = async (script, version) => {
    await writeJson(manifest, { id: 'reviewed-proof', version,
      mcpServers: { proof: { command: process.execPath, args: ['-e', script], enabled_tools: ['echo'] } } });
    const bytes = await readFile(manifest);
    const fingerprint = createHash('sha256').update(JSON.stringify(['step.plugin.json', bytes.length])).update(bytes).digest('hex');
    await writeJson(join(stepRoot, 'desktop-plugins', 'installations.json'), { version: 1, installations: [{
      id: 'reviewed-proof', folder: 'reviewed-proof', source, instance, state: 'installed', fingerprint,
    }] });
  };
  await publish(first, '1.0.0');
  host = new ResidentHost();
  report.hostPid = host.child.pid;
  const account = digest('synthetic A');
  const authorization = digest('synthetic grant');
  const lane = async (directory, tag, scope = { account, authorization }) => ({
    ...await seedSession(directory, tag), mcpScope: scope, server: 'reviewed-proof__proof', tool: 'reviewed-proof__proof__echo',
  });
  const [a, b, c, d, e] = await Promise.all([
    lane(shared, 'MCP holder A'), lane(shared, 'MCP holder B'),
    lane(shared, 'MCP different account', { account: digest('synthetic B'), authorization }),
    lane(other, 'MCP different project'),
    lane(shared, 'MCP different grant', { account, authorization: digest('rotated grant') }),
  ]);
  await Promise.all([a, b, c, d, e].map(open));
  const echo = async (target, value) => {
    const result = await tool(target, target === a ? b : a, value, target.tool, { value });
    const line = result.split(/\r?\n/).find(row => row.startsWith('{'));
    assert.ok(line, result);
    const reply = JSON.parse(line);
    assert.equal(reply.value, value);
    assert.ok(alive(reply.pid));
    return reply;
  };
  const [one, two, differentAccount, differentProject, differentGrant] = await Promise.all(
    [a, b, c, d, e].map((target, index) => echo(target, `private message ${index}`)));
  assert.equal(one.pid, two.pid, 'Compatible leases must use the same underlying process');
  assert.equal(new Set([one.pid, differentAccount.pid, differentProject.pid, differentGrant.pid]).size, 4);
  for (const lane of [a, b]) {
    await assert.rejects(command(jobExecutable, ['members', lane.job, String(one.pid)], jobOptions),
      error => Number.isInteger(error.code) && error.code !== 0, 'A shared payload must not belong to a consumer Job');
  }
  const stale = await host.exchange({ op: 'revoke-mcp', ...closeFields(a), generation: a.generation + 1 });
  assert.equal(stale.value.code, 'stale-generation');
  const reload = target => host.call(target, 'desktop_plugin_reload', {
    action: 'reload', sessionId: target.sessionId, pluginId: 'reviewed-proof', root: pluginRoot,
  });
  assert.equal((await reload(a)).status, 'applied');
  assert.equal((await echo(a, 'A renewed lease')).pid, one.pid);
  const inflight = turn(a, b, 'MCP cancellation', { tool: a.tool, args: { value: 'late A only', hold: true } });
  await ack(inflight);
  await host.event(a, inflight.from, event => event.type === 'tool_execution_start' && event.toolCallId === inflight.plan.id,
    'MCP call admitted');
  await new Promise(resolve => setTimeout(resolve, 200));
  const revoke = await host.control('revoke-mcp', closeFields(a));
  assert.deepEqual(revoke, { ...closeFields(a), fenced: true });
  assert.equal((await echo(b, 'B survives A revoke')).pid, one.pid);
  await settled(inflight);
  const ended = host.events(a, inflight.from).find(event => event.type === 'tool_execution_end' && event.toolCallId === inflight.plan.id);
  assert.ok(!ended || ended.isError, 'A late success escaped the revoked lease');
  await close(a);
  assert.equal((await echo(b, 'B survives A close')).pid, one.pid);
  advanceGeneration(a);
  a.mcpScope = c.mcpScope;
  await open(a);
  assert.equal((await echo(a, 'A switched account')).pid, differentAccount.pid);
  assert.equal((await echo(b, 'B remains in its own account')).pid, one.pid);
  await close(a);
  const lost = turn(b, c, 'unexpected MCP exit', { tool: b.tool, args: { value: 'not replayed', hold: true } });
  await ack(lost);
  await host.event(b, lost.from, event => event.type === 'tool_execution_start' && event.toolCallId === lost.plan.id,
    'MCP call before fault');
  await new Promise(resolve => setTimeout(resolve, 200));
  process.kill(one.pid);
  await settled(lost);
  const failed = host.events(b, lost.from).find(event => event.type === 'tool_execution_end' && event.toolCallId === lost.plan.id);
  assert.ok(!failed || failed.isError, 'Unexpected transport exit must not return success');
  assert.equal((await echo(c, 'Different account survives transport loss')).pid, differentAccount.pid);
  assert.ok(lost.plan.requests <= 2, 'Lost call was not replayed');
  await publish(second, '1.0.1');
  assert.equal((await reload(b)).status, 'applied');
  await wait(() => !alive(one.pid), 'last original lease retired its separate native process');
  const replacement = await echo(b, 'new declaration');
  assert.notEqual(replacement.pid, one.pid);
  assert.equal(replacement.revision, 'second');
  await close(b);
  await wait(() => !alive(replacement.pid), 'last replacement lease retired its native process');
  await Promise.all([c, d, e].map(close));
  await wait(() => [differentAccount, differentProject, differentGrant].every(entry => !alive(entry.pid)), 'isolated leases retired');
  await host.shutdown();
  return { sameConnection: true, accountGrantAndWorkspaceIsolation: true, staleRevokeRejected: true,
    independentRevokeAndPeerSurvival: true, sameDeclarationRenewal: true, declarationReplacement: true,
    accountSwitch: true, faultNoReplay: true, lastLeaseRetired: true };
}

async function subagentScenario(projectA, projectB) {
  host = new ResidentHost();
  const a = await seedSession(projectA, 'subagent-parent-a');
  const b = await seedSession(projectB, 'subagent-parent-b');
  a.subagentApproval = true;
  await Promise.all([open(a), open(b)]);
  const child = (parent, peer, file, { hold = false, dropAfterTool = false } = {}) => {
    parent.heldFiles.add(file);
    return model.plan({ key: parent.key }, peer, file, {
      prompt: `Synthetic independent task ${file}`,
      dropAfterTool,
      ...(hold ? { hold } : { tool: 'write_file', args: { path: file, content: file } }),
      checkHistory(history, tools) {
        assert.ok(!history.some(entry => entry.includes(parent.seed)), 'Child saw parent history');
        for (const name of ['subagent', 'agent_send', 'cron', 'workflow', 'goal'])
          assert.ok(!tools?.some(tool => tool.function?.name === name), `Child has scheduling tool ${name}`);
      },
    });
  };
  const start = (parent, peer, plan, cwd) => turn(parent, peer, plan.prompt, {
    tool: 'subagent', args: { agent: 'general', task: plan.prompt, cwd },
  });
  const approved = child(a, b, 'approved-child.txt');
  const denied = child(b, a, 'headless-child.txt');
  const ar = start(a, b, approved);
  const br = start(b, a, denied);
  await Promise.all([ack(ar), ack(br)]);
  const dialog = await approval(ar, approved.args.path);
  assert.ok(dialog.desktopHook.parentRunId && dialog.desktopHook.runId && dialog.desktopHook.callId);
  assert.notEqual(dialog.desktopHook.sessionId, a.sessionId);
  assert.equal(dialog.desktopHook.lane, dialog.desktopHook.sessionId);
  confirm(b, dialog);
  await settled(br);
  await verifyApprovalDidNotCommit(br, denied.args.path);
  await verifyApprovalDidNotCommit(ar, approved.args.path);
  assert.equal(denied.requests, 2);
  assert.ok(!host.events(b, br.from).some(frame => frame.type === 'extension_ui_request' && frame.method === 'confirm'));
  confirm(a, dialog);
  await settled(ar);
  assert.equal(await readFile(join(a.cwd, approved.args.path), 'utf8'), approved.args.content);
  assert.equal(await readOptional(join(b.cwd, approved.args.path)), undefined);
  assert.equal(approved.requests, 2);
  const file = (await readdir(sessionRoot, { recursive: true }))
    .find(path => path.endsWith(`_${dialog.desktopHook.sessionId}.jsonl`));
  assert.ok(file);
  const childFile = join(sessionRoot, file);
  const entries = (await readFile(childFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(entries[0].parentSessionId, a.sessionId);
  assert.equal(entries[0].parentToolCallId, ar.plan.id);
  assert.equal(entries[0].origin, 'subagent');
  assert.equal(entries.find(entry => entry.type === 'session_info')?.name, approved.prompt);
  assert.ok(entries.some(entry => entry.type === 'message' && entry.message?.role === 'toolResult'));
  assert.ok(!entries.some(entry => JSON.stringify(entry).includes(a.seed)));
  const forged = await host.exchange({ op: 'open', key: randomUUID(), generation: 1, job: reserveJob(),
    cwd: b.cwd, sessionFile: childFile });
  assert.equal(forged.value.ok, false);

  // The historical public image evaluation predates the v030 child cwd overlay.
  const legacy = JSON.parse(await readFile(new URL('../../patches/public-e1f1f19/manifest.json', import.meta.url), 'utf8'));
  const staged = JSON.parse(await readOptional(join(dirname(bundle), '../../../manifest.json')) ?? '{}');
  if (staged.commit !== legacy.upstreamCommit || staged.patchSha256 !== legacy.patchSha256) {
    const nested = join(a.cwd, '项目 nested');
    await mkdir(nested);
    const scoped = child(a, b, 'nested-child.txt');
    const nestedRun = start(a, b, scoped, nested);
    await ack(nestedRun);
    const nestedDialog = await approval(nestedRun, scoped.args.path);
    assert.equal(nestedDialog.desktopHook.path, `项目 nested/${scoped.args.path}`);
    assert.equal(await readOptional(join(nested, scoped.args.path)), undefined);
    confirm(a, nestedDialog);
    await settled(nestedRun);
    assert.equal(await readFile(join(nested, scoped.args.path), 'utf8'), scoped.args.content);
    assert.equal(await readOptional(join(a.cwd, scoped.args.path)), undefined);
    const redirect = join(a.cwd, 'redirect');
    await symlink(b.cwd, redirect, 'junction');
    for (const [i, cwd] of [b.cwd, redirect, join(a.cwd, 'missing'), join(nested, scoped.args.path)].entries()) {
      const rejected = turn(a, b, `reject-child-cwd-${i}`, {
        tool: 'subagent', args: { agent: 'general', task: `never-start-${i}`, cwd },
      });
      await ack(rejected);
      await settled(rejected);
      const event = host.events(a, rejected.from).find(e => e.type === 'tool_execution_end' && e.toolCallId === rejected.plan.id);
      assert.ok(event?.isError);
      assert.match(text(event.result.content), /Resident subagent cwd/);
    }
  }

  const list = owner => host.call(owner, 'desktop_subagents', { action: 'list', sessionId: owner.sessionId });
  const beginBackground = async (plan) => {
    const run = turn(a, b, plan.prompt, {
      tool: 'subagent', args: { agent: 'general', task: plan.prompt, run_in_background: true, subscribe: 'final' },
    });
    await ack(run);
    await wait(() => plan.started && !plan.closed, 'background child model reached');
    await settled(run);
    const lane = (await list(a)).lanes.find(lane => lane.results.some(row => row.task === plan.prompt));
    assert.ok(lane && lane.status === 'running', 'Child status stream is available under its parent');
    return lane.agentId;
  };
  const first = child(a, b, 'stop-only-first', { hold: true });
  const sibling = child(a, b, 'sibling-survives', { hold: true });
  const firstId = await beginBackground(first);
  const secondId = await beginBackground(sibling);
  assert.notEqual(firstId, secondId);
  const foreignStop = await host.rpc(b, 'desktop_subagents', { action: 'stop', sessionId: b.sessionId, laneId: firstId });
  assert.equal(foreignStop.value.success, false);
  assert.equal(first.closed, undefined);
  assert.equal((await host.call(a, 'desktop_subagents', {
    action: 'stop', sessionId: a.sessionId, laneId: firstId,
  })).requested, true);
  await wait(() => first.closed, 'selected child model transport retired');
  assert.equal(sibling.closed, undefined, 'Stopping one child interrupted its sibling');
  sibling.finish();
  await wait(async () => (await list(a)).lanes.some(lane => lane.agentId === secondId && lane.status === 'completed'),
    'unrelated sibling settled successfully');
  await wait(async () => !(await host.call(a, 'get_state')).isStreaming, 'background notifications settled');
  assert.equal(first.requests, 1);
  assert.equal(sibling.requests, 1);
  const cleared = child(a, b, 'parent-clear', { hold: true });
  const clearedId = await beginBackground(cleared);
  await host.call(a, 'clear_queue');
  await wait(() => cleared.closed, 'parent clear retired its child');
  const afterClear = (await list(a)).lanes;
  assert.ok(!afterClear.some(lane => lane.status === 'running'));
  assert.equal(afterClear.find(lane => lane.agentId === clearedId)?.status, 'aborted');
  assert.equal(cleared.requests, 1);
  const resume = model.plan({ key: a.key, seed: sibling.prompt }, { seed: first.prompt }, 'explicit child resume');
  const oldRequestCount = sibling.requests;
  const resumed = await host.call(a, 'desktop_subagents', {
    action: 'reply', sessionId: a.sessionId, laneId: secondId, requestId: randomUUID(), prompt: resume.prompt,
  });
  assert.equal(resumed.delivery, 'started');
  await wait(() => resume.requests === 1, 'explicit reply after child retirement restores only its own history');
  await wait(async () => (await list(a)).lanes.some(lane => lane.agentId === secondId && lane.status === 'completed'),
    'resumed child settled without replay');
  assert.equal(sibling.requests, oldRequestCount);
  await wait(async () => !(await host.call(a, 'get_state')).isStreaming, 'resume notification settled');

  const lost = child(a, b, 'write-before-lost-receipt.txt', { dropAfterTool: true });
  const lostRun = start(a, b, lost);
  await ack(lostRun);
  confirm(a, await approval(lostRun, lost.args.path));
  await settled(lostRun);
  assert.equal(lost.dropped, true);
  assert.equal(lost.requests, 2, 'Child replayed a request after its tool had already committed');
  assert.equal(await readFile(join(a.cwd, lost.args.path), 'utf8'), lost.args.content);
  await close(a);
  advanceGeneration(a);
  await open(a);
  const recovered = turn(a, b, 'explicit fresh turn after prior tool result loss');
  await ack(recovered);
  await settled(recovered);
  assert.equal(lost.requests, 2, 'Reopening the parent repeated a child dispatch');
  assert.equal(recovered.plan.requests, 1);

  const revoked = child(a, b, 'revoked-child.txt');
  const rr = start(a, b, revoked);
  await ack(rr);
  const stale = await approval(rr, revoked.args.path);
  const wrong = await host.exchange({ op: 'revoke-subagents', ...closeFields(a), job: b.job });
  assert.equal(wrong.value.ok, false);
  assert.equal((await host.control('revoke-subagents', closeFields(a))).fenced, true);
  confirm(a, stale);
  await settled(rr);
  await verifyApprovalDidNotCommit(rr, revoked.args.path);
  assert.equal(revoked.requests, 1);
  await Promise.all([close(a), close(b)]);
  await host.shutdown();
  return { sameHost: true, scopedApproval: true, noApprovalSurfaceDenied: true, lateRevokeDenied: true,
    privateChildHistory: true, childTitle: true, siblingStopIsolation: true, parentClear: true,
    explicitChildResumeIsolation: true, lostProviderReceiptNoReplayAfterReopen: true, scopedStopAndCleanup: true };
}

async function sessionImageScenario(projectA, projectB) {
  const upstream = await import(pathToFileURL(join(dirname(bundle), 'index.js')).href);
  const { readHistorySource } = await import('../electron/session-history.mjs');
  const { discoverExternalSessions, parseNativeSession } = await import('../electron/session-import-sources.mjs');
  const a = await seedSession(projectA, 'images-a');
  const b = await seedSession(projectB, 'images-b');
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/tUAAAAASUVORK5CYII=';
  const image = { type: 'image', mimeType: 'image/png', data: png };
  const expectImage = messages => {
    const actual = messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
      .filter(block => block.type === 'image');
    assert.ok(actual.some(block => Buffer.from(block.data, 'base64').equals(Buffer.from(png, 'base64'))));
  };
  const providerImages = messages => messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
    .filter(block => block.type === 'image_url').map(block => block.image_url.url);
  const expectProviderImage = messages => assert.ok(providerImages(messages).includes(`data:image/png;base64,${png}`));
  const options = lane => ({ root: sessionRoot, file: lane.sessionFile, cwd: lane.cwd, sessionId: lane.sessionId });
  const readEntries = bytes => bytes.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  host = new ResidentHost();
  await Promise.all([open(a), open(b)]);
  const first = turn(a, b, 'new-image', { images: [image], checkMessages: expectProviderImage });
  await ack(first);
  await settled(first);
  assert.equal(first.plan.requests, 1);
  const peer = turn(b, a, 'image-isolation', { checkMessages: messages => assert.deepEqual(providerImages(messages), []) });
  await ack(peer);
  await settled(peer);
  await Promise.all([close(a), close(b)]);
  await host.shutdown();
  const raw = await readFile(a.sessionFile);
  const rows = readEntries(raw);
  const refs = rows.flatMap(entry => Array.isArray(entry.message?.content) ? entry.message.content : [])
    .filter(block => block.type === 'dfsc_image_ref');
  assert.equal(refs.length, 1);
  const [ref] = refs;
  const blob = join(sessionRoot, '.dfsc-images-v1', ref.scope, ref.sha256);
  const bytes = await readFile(blob);
  assert.deepEqual(bytes, Buffer.from(png, 'base64'));
  assert.equal(ref.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.ok(!raw.includes(png), 'Candidate transcript stored inline image data');
  const preview = await readHistorySource(upstream, sessionRoot, a.sessionFile, a.sessionId, undefined, true, a.cwd);
  expectImage(preview.messages);
  await assert.rejects(readHistorySource(upstream, sessionRoot, a.sessionFile, a.sessionId, undefined, true, b.cwd),
    /attachment-scope/);
  assert.throws(() => parseNativeSession('step-code', raw), /verified inline export/);

  const output = join(sessionRoot, 'rollback-copy.jsonl');
  const exportCopy = () => upstream.exportInlineSessionImages(options(a), output);
  const moved = `${blob}.preserved`;
  await rename(blob, moved);
  try {
    assert.throws(exportCopy, /attachment-missing/);
    await assert.rejects(readHistorySource(upstream, sessionRoot, a.sessionFile, a.sessionId), /attachment-missing/);
    await writeFile(blob, Buffer.alloc(bytes.length), { flag: 'wx' });
    try { assert.throws(exportCopy, /attachment-corrupt/); }
    finally { await rename(blob, `${blob}.corrupt-fixture`); }
    await assert.rejects(stat(output), { code: 'ENOENT' });
    const redirected = join(sessionRoot, '.dfsc-images-v1', ref.scope);
    await rename(redirected, `${redirected}.preserved`);
    try {
      await symlink(`${redirected}.preserved`, redirected, 'junction');
      assert.throws(exportCopy, /attachment-scope/);
    } finally {
      const { rmdir } = await import('node:fs/promises');
      await rmdir(redirected);
      await rename(`${redirected}.preserved`, redirected);
    }
  } finally { await rename(moved, blob); }
  exportCopy();
  assert.throws(exportCopy, { code: 'EEXIST' });
  assert.throws(() => upstream.exportInlineSessionImages(options(a), a.sessionFile), { code: 'EEXIST' });
  assert.deepEqual(await readFile(a.sessionFile), raw);
  const exported = await readFile(output);
  const exportedRows = readEntries(exported);
  assert.deepEqual(exportedRows, rows.map(row => ({ ...row,
    ...(Array.isArray(row.message?.content) ? { message: { ...row.message,
      content: row.message.content.map(block => block.type === 'dfsc_image_ref' ? image : block) } } : {}),
  })));
  expectImage(parseNativeSession('step-code', exported).entries.map(entry => entry.message));
  const portable = join(profile, 'portable-inline.jsonl');
  await writeFile(portable, exported, { flag: 'wx' });
  const importer = new upstream.SessionImportService({
    agentDir: hostEnv.STEP_CODING_AGENT_DIR, sessionRoot, discoverExternal: discoverExternalSessions,
  });
  try {
    const scanned = await importer.scan({ selectedSource: 'step-cli', sourcePath: portable });
    assert.deepEqual(scanned.errors, []);
    assert.equal(scanned.candidates.length, 1);
    const item = await importer.preview(scanned.candidates[0].id);
    const job = await importer.start([{ candidateId: item.id, fingerprint: item.fingerprint, cwd: b.cwd }]);
    await wait(async () => (await importer.getJob(job.id)).status === 'completed', 'portable import completed');
    const { results } = await importer.getJob(job.id);
    assert.equal(results[0]?.status, 'imported');
    expectImage(upstream.SessionManager.open(results[0].path).buildSessionContext().messages);
    assert.deepEqual(await readFile(portable), exported);
  } finally { await importer.close(); }

  // An ordinary, supported branch copies data into its new scoped reference.
  const prior = { client: process.env.STEP_CLIENT, root: process.env.STEP_CODING_AGENT_SESSION_DIR };
  process.env.STEP_CLIENT = 'desktop-for-step-code';
  process.env.STEP_CODING_AGENT_SESSION_DIR = sessionRoot;
  let branched;
  try {
    assert.throws(() => upstream.SessionManager.forkFrom(a.sessionFile, b.cwd, sessionRoot), /attachment-scope/);
    branched = upstream.SessionManager.forkFrom(a.sessionFile, a.cwd, sessionRoot);
    expectImage(branched.buildSessionContext().messages);
    const branchBlob = readEntries(await readFile(branched.getSessionFile()))
      .flatMap(row => row.message?.content ?? []).find(block => block.type === 'dfsc_image_ref');
    assert.notEqual(branchBlob.scope, ref.scope);
    assert.equal(branchBlob.sha256, ref.sha256);
  } finally {
    for (const [key, value] of [['STEP_CLIENT', prior.client], ['STEP_CODING_AGENT_SESSION_DIR', prior.root]])
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }

  host = new ResidentHost();
  advanceGeneration(a);
  await open(a);
  expectImage((await host.call(a, 'get_messages')).messages);
  const replay = turn(a, b, 'image-after-restart', { checkMessages: expectProviderImage });
  await ack(replay);
  await settled(replay);
  assert.equal(replay.plan.requests, 1);
  await close(a);
  await host.shutdown();

  // This is the deployed v018 runtime, not an emulator or parser fixture.
  host = new ResidentHost(oldImageBundle);
  advanceGeneration(a);
  const restored = { ...a, sessionFile: output };
  await open(restored);
  expectImage((await host.call(restored, 'get_messages')).messages);
  const legacy = turn(restored, b, 'v018-replay-export', { checkMessages: expectProviderImage });
  await ack(legacy);
  await settled(legacy);
  assert.equal(legacy.plan.requests, 1);
  await close(restored);
  await host.shutdown();
  return { restart: true, branch: true, rawImportRejected: true, portableImport: true, crossProjectDenied: true,
    missingCorruptRedirectDenied: true, immutableFailedExport: true, v018Replay: true,
    v018BundleSha256: await sha256(oldImageBundle), imageSha256: ref.sha256, imageBytes: bytes.length };
}

async function nativeLifecycles(projectA, projectB) {
  const groups = [[1, 20], [5, 16], [10, 10], [20, 15]];
  const result = report.nativeLifecycles = { batches: [], completed: 0 };
  host = new ResidentHost();
  report.hostPid = host.child.pid;
  for (const [concurrency, batches] of groups) {
    for (let batch = 0; batch < batches; batch++) {
      const tag = `${concurrency}-${batch + 1}`;
      result.activeBatch = tag;
      const began = performance.now();
      const lanes = await Promise.all(Array.from({ length: concurrency }, (_, i) =>
        seedSession(i % 2 ? projectB : projectA, `load-${tag}-${i}`)));
      await Promise.all(lanes.map(open));
      assert.equal(new Set(lanes.map(lane => lane.job)).size, concurrency, 'Native ownership must be distinct per lane');
      const runs = lanes.map((lane, i) => turn(lane, concurrency > 1 ? lanes[(i + 1) % concurrency] : {},
        `load ${tag}`, {
          hold: true,
          checkHistory: history => assert.deepEqual(history.filter(item => item.startsWith('SAVED_HISTORY_')), [lane.seed]),
        }));
      const ackMs = await Promise.all(runs.map(started));
      assert.ok(runs.every(run => run.plan.started && !run.plan.closed), 'Every lane must stream concurrently');
      for (const run of runs) run.plan.finish();
      await Promise.all(runs.map(settled));
      assert.ok(runs.every(run => run.plan.requests === 1), 'No provider retry or replay is permitted under load');
      await Promise.all(lanes.map(async lane => {
        const receipt = await host.control('close', closeFields(lane));
        assert.equal(receipt?.job, lane.job);
        assert.equal(receipt?.active, 0);
        assert.equal(await nativeJobStatus(lane.job), 'missing', 'A closed generation must release its native Job');
        host.lanes.delete(lane.key);
      }));
      assert.equal(host.requests.size, 0);
      assert.equal(host.lanes.size, 0);
      assert.ok(lanes.every(lane => lane.hookTickets.size === 0), 'No pending approvals may survive a closed generation');
      const stale = await host.rpc(lanes[0], 'get_state');
      assert.equal(stale.value.success, false, 'A retired lane must reject RPC');
      host.check();
      result.completed += concurrency;
      result.batches.push({ concurrency, batch: batch + 1, ackMs, elapsedMs: performance.now() - began });
      // All lanes are retired before the next batch; keep fixture memory bounded.
      host.records.length = 0;
    }
    console.log(`Native lifecycle group ${concurrency}: ${batches} batches passed (${result.completed} cumulative)`);
  }
  delete result.activeBatch;
  assert.equal(result.completed, 500);
  await host.shutdown();
}

try {
  for (const path of [hostCwd, sessionRoot, tracks, hostEnv.HOME, hostEnv.APPDATA, hostEnv.LOCALAPPDATA,
    hostEnv.TEMP, join(stepRoot, 'plugins'), hostEnv.STEP_CODING_AGENT_DIR])
    await mkdir(path, { recursive: true });
  await writeFile(hostEnv.GIT_CONFIG_GLOBAL, '');
  await writeJson(join(stepRoot, 'plugins', '.stepcode-preinstalled'), ['steppage']);
  await writeFile(join(stepRoot, 'config.toml'), [
    'defaultProvider = "fixture"', 'defaultModel = "fixture"', 'permissionPreset = "approve-for-me"',
    '[telemetry]', 'enabled = false', '[mcp_servers.steppage__steppage]', 'enabled = false', '',
  ].join('\n'));
  await command(join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    ['/nologo', '/target:exe', '/platform:x64', '/optimize+', `/out:${faultExecutable}`, faultSource],
    { ...jobOptions, timeout: 120_000, env: hostEnv });
  processObserver = observeProcesses();
  if (loadOnly) await verifyProcessObserver();
  model = await fixtureModel(stepRoot, { subagentNotifications: subagentsOnly, imageInput: imagesOnly,
    observeProcess: pid => processObserver.track(pid) });
  const [projectA, projectB, shared, unsupported, shim] = await Promise.all([
    project('project-a'), project('project-b'), project('shared-project'), unsupportedProject(), project('launch-admission'),
  ]);
  shim.marker = await unsupportedLauncher(shim, { keepNative: true });
  const trusted = await Promise.all([projectA, projectB, shared, unsupported, shim].map(({ cwd }) => realpath(cwd)));
  await writeJson(join(hostEnv.STEP_CODING_AGENT_DIR, 'trust.json'), Object.fromEntries(trusted.map(cwd => [cwd, true])));
  const fallback = await seedSession(unsupported, 'fallback');
  if (imagesOnly) report.sessionImages = await sessionImageScenario(projectA, projectB);
  else if (reviewedMcpOnly) report.reviewedMcp = await reviewedMcpScenario(shared, projectB);
  else if (subagentsOnly) report.residentSubagents = await subagentScenario(projectA, projectB);
  else if (loadOnly) await nativeLifecycles(projectA, projectB);
  else if (crashOnly) report.hostCrash = await verifyHostCrash(projectA, projectB);
  else {
    host = new ResidentHost(bundle, true);
    report.hostPid = host.child.pid;
    await layout(projectA, projectB, fallback, await seedSession(shim, 'launcher-fallback'));
    await layout(shared, shared);
    host.check();
    report.fallback.legacyControl = await verifyLegacyExtension(fallback);
    report.keeperLoss = await verifyKeeperLoss(projectA, projectB);
    report.openAndEofRaces = await verifyOpenAndEofRaces(projectA, projectB);
  }
} catch (error) {
  report.error = error.stack ?? String(error);
  console.error(report.error);
} finally {
  const cleanup = async (label, action) => {
    try { return await action(); }
    catch (error) {
      (report.cleanupErrors ??= []).push(`${label}: ${error.message}`);
      console.error(report.cleanupErrors.at(-1));
    }
  };
  await cleanup('close resident host', async () => { await host?.shutdown(); });
  await cleanup('close loopback model', async () => { await model?.close(); });
  const runDirs = await cleanup('list disposable process markers', () => readdir(tracks, { withFileTypes: true }));
  if (runDirs) {
    for (const entry of runDirs.filter(entry => entry.isDirectory())) {
      const folder = join(tracks, entry.name);
      for (const name of ['mcp.json', 'child.json']) await cleanup(`check ${name} ${entry.name}`, async () => {
        const member = await readJson(join(folder, name));
        if (!member) return;
        validProcess(member);
        assert.deepEqual({ pid: member.pid, nativeStarted: member.nativeStarted }, processObserver?.watched.get(member.pid),
          'A fixture marker must match a process observed while live');
      });
    }
  }
  if (processObserver) {
    const pending = new Map(processObserver.watched);
    await cleanup('verify fixture process exits', async () => {
      try {
        await wait(async () => {
          for (const member of pending.values()) if (await processObserver.exited(member)) pending.delete(member.pid);
          return pending.size === 0;
        }, 'registered fixture process handles to signal');
      } catch (error) {
        throw new Error(`${error.message}; unconfirmed identities: ${JSON.stringify([...pending.values()])}`);
      }
    });
    report.fixtureProcesses = { observed: processObserver.watched.size, unconfirmed: pending.size };
    if (pending.size && runDirs) {
      // Emergency cleanup is not evidence of native retirement.
      for (const entry of runDirs.filter(entry => entry.isDirectory()))
        await cleanup('unblock a disposable fixture', () => writeFile(join(tracks, entry.name, 'release'), ''));
    }
    await cleanup('close native process observer', () => processObserver.close());
  }
  if (report.cleanupErrors) retainTestProfile(profile);
  else await cleanup('remove disposable profile', () => removeTestProfile(profile));
  const modelErrors = model?.errors ?? [];
  report.hostExit = host?.exit;
  report.modelErrors = modelErrors;
  const verified = imagesOnly ? report.sessionImages?.v018Replay === true
    : subagentsOnly ? report.residentSubagents?.scopedStopAndCleanup === true
    : loadOnly ? report.nativeLifecycles?.completed === 500 && report.processObserverControl?.staleIdentityRejected === true
    && report.fixtureProcesses?.observed >= 502 // One MCP per lane plus the two observer controls.
    : crashOnly ? report.hostCrash?.unknownCompletionNotReplayed === true
    && report.hostCrash?.explicitRecoverySucceeded === true
    : reviewedMcpOnly ? report.reviewedMcp?.lastLeaseRetired === true : report.scenarios.length === 2
    && report.fallback?.legacyControl === true && report.launcherFallback?.sideEffect === false
    && Object.keys(report.transcriptFallback ?? {}).length === 3
    && report.keeperLoss?.peerContinued === true
    && report.keeperLoss?.rejectedWrongIdentity === true
    && report.openAndEofRaces?.eofNewOpenCancelled === true;
  report.passed = !report.error && !report.cleanupErrors && !modelErrors.length && verified;
  // Compatibility evidence is local fixture behavior, not model/packaging or
  // click-to-ACK performance acceptance for Desktop.
  if (!report.passed && host?.stderr) report.hostStderr = host.stderr;
  if (!report.passed && host) report.recentFrames = host.diagnostics();
  await writeJson(join(evidence, 'result.json'), report);
  console.log(`Evidence: ${evidence}`);
  process.exitCode = report.passed ? 0 : 1;
}
