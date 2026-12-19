import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';
import { challenge, fixtureMcpDeclaration, fixtureModel, readJson, seedFixtureSession, text, wait, writeJson } from './resident-executor-fixture.mjs';
import { sha256Tree } from './verification-artifacts.mjs';

const [evidenceArg, buildArg, layout, crashArg, ...unexpected] = process.argv.slice(2);
const verifyCrash = crashArg === '--crash';
assert.ok(evidenceArg && buildArg && ['same', 'different'].includes(layout) && (!crashArg || verifyCrash) && !unexpected.length,
  'Usage: node verify-resident-desktop-update.mjs <new evidence dir> <built Desktop directory or win-unpacked EXE> <same|different> [--crash]');
assert.equal(process.platform, 'win32', 'This acceptance verifies native Windows Jobs');
const build = await realpath(buildArg);
const packaged = (await stat(build)).isFile();
assert.ok(!packaged || build.toLowerCase().endsWith('.exe'), 'The packaged entry must be an EXE');
const root = packaged ? dirname(build) : build;
const runtime = packaged ? join(root, 'resources', 'runtime') : join(root, 'runtime');
const node = await realpath(join(runtime, 'node', 'node.exe'));
const bundle = await realpath(join(runtime, 'step', 'dist', 'bundle', 'step.js'));
const helper = await realpath(join(runtime, 'windows-resident-job.exe'));
const verifier = await realpath(join(runtime, 'windows-runtime-job.ps1'));
const main = packaged ? join(root, 'resources', 'app.asar') : join(root, 'dist', 'main.cjs');
const sha256 = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const receipt = { layout, packaged, checks: [], source: {
  mainSha256: await sha256(main), nodeSha256: await sha256(node), bundleSha256: await sha256(bundle),
  stepBundleTreeSha256: await sha256Tree(dirname(bundle)),
  helperSha256: await sha256(helper), verifierSha256: await sha256(verifier),
} };
const evidence = resolve(evidenceArg);
await mkdir(evidence);
const profile = await realpath(await mkdtemp(join(evidence, 'profile-')));
const storage = join(profile, 'step-runtime');
const sessions = join(storage, 'sessions');
const tracks = join(profile, 'process-tracks');
const market = join(profile, 'market');
const gitConfig = join(profile, 'empty-gitconfig');
const projects = [join(profile, 'project-a'), join(profile, layout === 'same' ? 'project-a' : 'project-b')];
const unsupported = join(profile, 'extension-compatibility');
const extensionMarker = join(unsupported, 'legacy-extension-import.txt');
const id = 'dfsc-config-example';
const targetService = `${id}__notes`;
const controlService = 'resident_fixture_control';
const targetTool = `${targetService}__identify`, controlTool = `${controlService}__identify`;
const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const command = promisify(execFile);
const exec = (program, args, env) => command(program, args, { windowsHide: true, timeout: 20_000, maxBuffer: 32 * 1024, env });
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1' };
const git = (...args) => exec('git', ['-C', market, ...args], gitEnv);
const checkJob = (...args) => exec(powershell, [
  '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', verifier, ...args,
]);
const mark = phase => { receipt.phase = phase; console.log(`Resident Desktop update (${layout} project): ${phase}`); };
const done = () => receipt.checks.push(receipt.phase);

const alive = pid => {
  assert.ok(Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid);
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
};
const processInfo = async pid => {
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  const { stdout } = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' | Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress`]);
  const row = JSON.parse(stdout);
  assert.equal(row.ProcessId, pid);
  return row;
};
const proveMembers = async ({ job, process: member }) => {
  assert.equal(member.child.ppid, member.pid);
  assert.equal(member.child.nonce, member.nonce);
  await Promise.all([
    exec(helper, ['members', job, String(member.pid), String(member.child.pid)]),
    ...[member, member.child].map(async row => {
      assert.ok(Date.now() < row.expiresAt, 'A timed-out fixture cannot establish native ownership');
      await challenge(row);
      await checkJob('-PreviewJob', job, '-PreviewPort', String(row.port), '-PreviewStartedAt', String(row.startedAt));
    }),
  ]);
};
const identifyJob = async (member, ownerPid) => {
  const wrapper = await processInfo(member.ppid);
  assert.equal(relative(helper, await realpath(wrapper.ExecutablePath)), '', 'MCP was not launched by the candidate helper');
  const launch = wrapper.CommandLine.match(/(?:^|\s)"?launch"?\s+"?(Local\\DFSC-[a-f0-9-]{36})"?\s+"?([1-9]\d*)"?\s+"?([1-9]\d{0,18})"?(?=\s|$)/);
  assert.ok(launch, 'Missing resident generation Job or keeper identity');
  const [, job, pid, started] = launch;
  const host = await processInfo(wrapper.ParentProcessId);
  assert.equal(host.ParentProcessId, ownerPid, 'Fixture does not belong to this Electron main');
  assert.equal(relative(node, await realpath(host.ExecutablePath)), '');
  assert.match(host.CommandLine, /(?:^|\s)"?--desktop-resident-stdio"?(?:\s|$)/);
  const result = { job, host: host.ProcessId, keeper: { pid: Number(pid), started }, process: member };
  await proveMembers(result);
  return result;
};
const identifyLegacy = async (member, ownerPid) => {
  const worker = await processInfo(member.ppid);
  const wrapper = await processInfo(worker.ParentProcessId);
  assert.equal(relative(node, await realpath(worker.ExecutablePath)), '');
  assert.match(worker.CommandLine, /(?:^|\s)"?--mode"?\s+"?rpc"?(?:\s|$)/);
  assert.equal(wrapper.ParentProcessId, ownerPid);
  assert.equal(relative(powershell, await realpath(wrapper.ExecutablePath)), '');
  assert.match(wrapper.CommandLine, /(?:^|\s)-Spec(?:\s|$)/);
  for (const row of [member, member.child]) await challenge(row);
  return { workerPid: worker.ProcessId, wrapperPid: wrapper.ProcessId, process: member };
};
const proveReleased = async old => {
  await wait(() => !alive(old.process.pid) && !alive(old.process.child.pid), 'old MCP process tree retired');
  await checkJob('-Verify', old.job);
};
const jobStatus = job => exec(helper, ['verify-empty', job]).then(() => 0, error => error.code);
const waitForGoneJob = job => wait(async () => (await jobStatus(job)) === 2, 'old generation Job no longer exists');
const proveGone = async old => {
  await proveReleased(old);
  await waitForGoneJob(old.job);
};

async function exitOwnedKeeper(lane, peer, ownerPid) {
  const { keeper: { pid, started }, host, job } = lane;
  assert.equal(host, peer.host);
  assert.notEqual(job, peer.job);
  assert.ok(![ownerPid, host, peer.keeper.pid, process.pid].includes(pid), 'Only the fixture A keeper may be stopped');
  const row = await processInfo(pid);
  assert.equal(row.ParentProcessId, host, 'Keeper is not a direct child of the fixture resident host');
  assert.equal(relative(helper, await realpath(row.ExecutablePath)), '', 'Keeper is not the candidate helper');
  assert.equal(row.CommandLine.match(/(?:^|\s)"?hold"?\s+"?(Local\\DFSC-[a-f0-9-]{36})"?\s*$/)?.[1], job);
  // The wrapper records the keeper's exact birth FILETIME. Check it and
  // terminate through a single native process handle, never a bare PID.
  const code = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class FixtureKeeperExit {
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessTimes(IntPtr process, out long birth, out long exit, out long kernel, out long user);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
  public static void Stop(uint pid, long expectedBirth) {
    var handle = OpenProcess(0x101001, false, pid);
    if (handle == IntPtr.Zero) throw new Win32Exception();
    try {
      long birth, exit, kernel, user;
      if (!GetProcessTimes(handle, out birth, out exit, out kernel, out user)) throw new Win32Exception();
      if (birth != expectedBirth || WaitForSingleObject(handle, 0) != 258)
        throw new InvalidOperationException("Fixture keeper identity is no longer live");
      if (!TerminateProcess(handle, 1)) throw new Win32Exception();
      if (WaitForSingleObject(handle, 5000) != 0) throw new InvalidOperationException("Fixture keeper did not exit");
    } finally { CloseHandle(handle); }
  }
}
'@
[FixtureKeeperExit]::Stop([uint32]$env:DFSC_VERIFY_KEEPER_PID, [long]$env:DFSC_VERIFY_KEEPER_START)
`;
  await exec(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(code, 'utf16le').toString('base64')], {
    ...process.env, DFSC_VERIFY_KEEPER_PID: String(pid), DFSC_VERIFY_KEEPER_START: started,
  });
}

// Keep a query-only handle alive across a real host exit. An empty named Job
// is distinguishable from a released one, even without any live payload.
async function holdJobQuery(job) {
  assert.match(job, /^Local\\DFSC-[a-f0-9-]{36}$/);
  const code = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FixtureJobQuery {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr OpenJobObject(uint access, bool inherit, string name);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr job);
}
'@
$handle = [FixtureJobQuery]::OpenJobObject(4, $false, $env:DFSC_VERIFY_GENERATION_JOB)
if ($handle -eq [IntPtr]::Zero) { throw 'Could not acquire JOB_OBJECT_QUERY' }
try {
  [Console]::WriteLine('held')
  $null = [Console]::ReadLine()
} finally {
  if (-not [FixtureJobQuery]::CloseHandle($handle)) { throw 'Could not release query handle' }
}`;
  const child = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(code, 'utf16le').toString('base64')], {
    windowsHide: true, env: { ...process.env, DFSC_VERIFY_GENERATION_JOB: job }, stdio: 'pipe',
  });
  let stdout = '', stderr = '', exit;
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.stdin.on('error', () => {});
  child.once('error', error => { stderr += String(error); });
  child.once('close', (code, signal) => { exit = { code, signal }; });
  const release = async () => {
    child.stdin.end();
    await wait(() => exit, 'Job query observer exits', 5000).catch(async error => {
      // The fixture may terminate only the observer process it just spawned.
      if (!exit) child.kill();
      await wait(() => exit, 'terminated Job query observer exits', 5000);
      throw error;
    });
    assert.equal(exit.code, 0, stderr);
  };
  try {
    await wait(() => {
      if (exit) throw new Error(`Job query observer exited: ${stderr}`);
      return stdout.trim() === 'held';
    }, 'Job query observer holds the reserved name', 10_000);
    return release;
  } catch (error) {
    await release().catch(() => {});
    throw error;
  }
}

// Observe the exact mutation in the short-lived capability admin, not after
// the Desktop request returns. The admin and runtime binaries stay unchanged.
function observePublication(data) {
  const fs = require('node:fs/promises');
  const { execFileSync } = require('node:child_process');
  const { basename, relative, join } = require('node:path');
  const { appendFileSync, readFileSync } = require('node:fs');
  const rename = fs.rename;
  const isAlive = pid => {
    try { process.kill(pid, 0); return true; }
    catch (error) { if (error.code === 'ESRCH') return false; throw error; }
  };
  fs.rename = function (...args) {
    const [from, to] = args;
    if (typeof from === 'string' && typeof to === 'string') {
      const relocation = relative(data.target, from) === '' && basename(to) === 'previous';
      const publication = relative(data.target, to) === '' && basename(from) === 'candidate';
      if (relocation || publication) {
        const row = { phase: relocation ? 'retire-P1' : 'publish-P2',
          version: JSON.parse(readFileSync(join(from, 'step.plugin.json'), 'utf8')).version,
          oldExited: data.oldPids.every(pid => !isAlive(pid)),
          peerLive: data.peerPids.every(isAlive) };
        try {
          if (!row.oldExited || !row.peerLive) throw new Error('Live package write preceded its target-only process release');
          execFileSync(data.powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
            '-File', data.verifier, '-Verify', data.oldJob], { windowsHide: true, timeout: 15_000, maxBuffer: 32 * 1024 });
          row.oldJobReleased = true;
        } finally { appendFileSync(data.receipt, `${JSON.stringify(row)}\n`); }
      }
    }
    return rename.apply(this, args);
  };
  require('node:module').syncBuiltinESMExports();
}

const watchPublication = async (target, old, peer, name = 'publication') => {
  const observer = join(profile, 'observe-plugin-publication.cjs');
  const path = join(evidence, `${name}.ndjson`);
  const args = { target, oldPids: [old.process.pid, old.process.child.pid], peerPids: [peer.process.pid, peer.process.child.pid],
    oldJob: old.job, powershell, verifier, receipt: path };
  await writeFile(observer, `(${observePublication.toString()})(${JSON.stringify(args)});\n`);
  await app.evaluate((_, { observer, admin, node }) => {
    const childProcess = process.getBuiltinModule('node:child_process');
    const { relative } = process.getBuiltinModule('node:path');
    const realpath = process.getBuiltinModule('node:fs').realpathSync.native;
    const spawn = childProcess.spawn;
    childProcess.spawn = function (...args) {
      if (Array.isArray(args[1]) && typeof args[1][0] === 'string'
        && /\.mjs$/i.test(args[1][0]) && relative(admin, realpath(args[1][0])) === ''
        && relative(node, realpath(args[0])) === '') {
        args[1] = ['--require', observer, ...args[1]];
      }
      return spawn.apply(this, args);
    };
    globalThis.stopObservingResidentPublication = () => {
      childProcess.spawn = spawn;
      delete globalThis.stopObservingResidentPublication;
    };
  }, { observer, admin: await realpath(join(runtime, 'capability-admin.mjs')), node });
  return async () => {
    await app.evaluate(() => globalThis.stopObservingResidentPublication());
    const log = await readFile(path, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
    return log.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  };
};

// Exercise negative and delayed acknowledgments on the real JSONL pipe. The
// fixture never synthesizes a native release receipt.
const observeRetryWire = () => app.evaluate(() => {
  const childProcess = process.getBuiltinModule('node:child_process');
  const { basename } = process.getBuiltinModule('node:path');
  const spawn = childProcess.spawn;
  const setTimeout = globalThis.setTimeout;
  const hosts = new Map();
  const trace = globalThis.residentRetryTrace = {
    rejectedPrompts: 0, restoredLeaves: [], hostPids: [], ambiguousSends: 0, lostAcks: 0,
    openWrites: [], closeWrites: [], shortenedCloseWaits: 0,
  };
  let deliverClose, forwardKeeperClose;
  globalThis.setTimeout = function (fn, ms, ...args) {
    if (trace.holdCloseJob && ms === 75_000) {
      trace.shortenedCloseWaits++;
      ms = 1_500;
    }
    return setTimeout.call(this, fn, ms, ...args);
  };
  childProcess.spawn = function (...args) {
    const child = spawn.apply(this, args);
    if (!Array.isArray(args[1]) || !args[1].includes('--desktop-resident-stdio')) return child;
    hosts.set(child.pid, child);
    child.once('close', () => { hosts.delete(child.pid); });
    trace.hostPids.push(child.pid);
    let lostAckId, lostOpen, heldClose, keeperClose;
    const write = child.stdin.write;
    child.stdin.write = function (...values) {
      try {
        const frame = JSON.parse(String(values[0]));
        const command = frame.op === 'rpc' && frame.command;
        if (frame.op === 'close') {
          trace.closeWrites.push({ id: frame.id, job: frame.job });
          if (frame.job === trace.holdCloseJob) heldClose = { id: frame.id, job: frame.job };
          if (frame.job === trace.keeperExitJob) {
            if (!forwardKeeperClose) {
              keeperClose = trace.keeperExitClose = { id: frame.id, job: frame.job };
              forwardKeeperClose = () => write.apply(this, values);
            }
            return true;
          }
        } else if (frame.op === 'open') {
          const sessionId = frame.sessionFile ? basename(frame.sessionFile, '.jsonl') : frame.sessionId;
          trace.openWrites.push({ id: frame.id, sessionId, job: frame.job });
          if (sessionId && sessionId === trace.withholdOpenSessionId)
            lostOpen = { id: frame.id, reservedJob: frame.job };
        } else if (command?.type === 'desktop_restore_retry') {
          trace.restoredLeaves.push({ sessionId: command.sessionId, leafId: command.leafId, expectedLeaf: command.expectedLeaf });
        } else if (command?.type === 'prompt' && command.message === trace.refusedPrompt) {
          command.completionReview = false;
          values[0] = `${JSON.stringify(frame)}\n`;
          trace.rejectedPrompts++;
        } else if (command?.type === 'prompt' && command.message === trace.ambiguousPrompt) {
          lostAckId = command.id;
          trace.ambiguousSends++;
        }
      } catch { /* Not a matching test command. */ }
      return write.apply(this, values);
    };
    // Lose only the selected real prompt/open responses at the receive
    // boundary. The actual runtime still executes both requests.
    let buffered = Buffer.alloc(0);
    const emit = child.stdout.emit;
    child.stdout.emit = function (event, chunk, ...rest) {
      if (event !== 'data' || !Buffer.isBuffer(chunk)) return emit.call(this, event, chunk, ...rest);
      buffered = Buffer.concat([buffered, chunk]);
      let newline;
      while ((newline = buffered.indexOf(10)) >= 0) {
        const line = buffered.subarray(0, newline + 1);
        buffered = buffered.subarray(newline + 1);
        if (lostAckId || lostOpen || heldClose || keeperClose) {
          try {
            const frame = JSON.parse(line.toString('utf8'));
            if (frame.op === 'rpc' && frame.message?.type === 'response' && frame.message?.id === lostAckId) {
              if (frame.message.success === true) trace.lostAcks++;
              continue;
            }
            if (frame.op === 'result' && frame.id === lostOpen?.id && frame.ok) {
              trace.withheldOpen = { ...lostOpen, acknowledgement: frame.data };
              continue;
            }
            if (frame.op === 'result' && frame.id === heldClose?.id && heldClose.job === trace.holdCloseJob) {
              trace.heldClose = { ...heldClose, ok: frame.ok, proof: frame.data };
              deliverClose = () => emit.call(this, event, line, ...rest);
              continue;
            }
            if (frame.op === 'result' && frame.id === keeperClose?.id) {
              trace.keeperExitResult = { ...keeperClose, ok: frame.ok, proof: frame.data };
              keeperClose = undefined;
            }
          } catch { /* Forward all unrelated output. */ }
        }
        emit.call(this, event, line, ...rest);
      }
      return true;
    };
    return child;
  };
  globalThis.crashOwnedResidentHost = pid => {
    const child = hosts.get(pid);
    if (!child || child.exitCode !== null || child.signalCode !== null || child.killed) throw new Error('Not an owned live fixture host');
    return child.kill();
  };
  const resumeClose = () => {
    delete trace.holdCloseJob;
    if (deliverClose) {
      deliverClose();
      deliverClose = undefined;
      trace.closeDelivered = true;
    }
  };
  globalThis.deliverResidentClose = resumeClose;
  const resumeKeeperClose = () => {
    delete trace.keeperExitJob;
    const send = forwardKeeperClose;
    forwardKeeperClose = undefined;
    send?.();
  };
  globalThis.forwardResidentKeeperClose = resumeKeeperClose;
  globalThis.restoreResidentRetrySpawn = () => {
    resumeClose();
    resumeKeeperClose();
    childProcess.spawn = spawn;
    globalThis.setTimeout = setTimeout;
    delete globalThis.crashOwnedResidentHost;
    delete globalThis.deliverResidentClose;
    delete globalThis.forwardResidentKeeperClose;
  };
});

const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
  DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-steppage-bundle.mjs'), DFSC_RESIDENT_EXECUTOR: '1',
  GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1' };
for (const key of Object.keys(env)) if (/^(ELECTRON_RUN_AS_NODE|DESKTOP_DEV_URL|NODE_OPTIONS|STEP|PI_|AI_AGENT)/i.test(key)
  || /(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|COOKIE)$/i.test(key)) delete env[key];

let app, page, model;
const errors = [];
const ipc = (method, ...args) => page.evaluate(({ method, args }) => window.desktop[method](...args), { method, args });
const mutate = input => ipc('capabilityMutate', input);
const catalog = () => ipc('capabilityCatalog');
const snapshot = () => ipc('snapshot');
const plugin = async () => {
  const target = (await catalog()).plugins.find(row => row.id === id);
  assert.ok(target?.package?.ref, 'Fixture plugin is not a receipt-backed installation');
  return target;
};
const update = async () => {
  const current = await plugin();
  assert.equal(current.update?.status, 'available');
  return { id, ref: current.package.ref, candidate: current.update.ref };
};
const preflight = async () => ipc('pluginUpdatePreflight', await update());
const apply = token => ipc('pluginUpdateApply', { token, release: true });
const navigate = async lane => {
  await ipc('navigateSession', lane.sessionId);
  return wait(async () => {
    const value = await snapshot();
    return value.status === 'connected' && value.state?.sessionId === lane.sessionId && value;
  }, 'native conversation binding', 60_000);
};
const loaded = (runtimeId, service) => wait(async () => {
  const current = await snapshot();
  assert.equal(current.runtimeId, runtimeId, 'Readiness must belong to the selected test lane');
  const startup = current.state?.desktopStartup;
  receipt.lastToolStartup = startup;
  if (!startup?.targetBound || !startup.modelReady || startup.discovery !== 'ready' || !startup.cleanupConfirmed
    || startup.tools.some(tool => ['pending', 'connecting'].includes(tool.status) || tool.cleanupConfirmed === false)) return false;
  const summary = await ipc('summary', runtimeId);
  return summary.mcp?.some(item => item.name === service && item.status === 'connected');
}, `execution ready with MCP ${service}`, 60_000);
const event = (match, label) => wait(async () => {
  assert.deepEqual(model.errors, []);
  return (await page.evaluate(() => window.residentFixtureEvents)).find(match);
}, label);

async function useTool(lane, peer, runtimeId, tool, name) {
  const plan = model.plan(lane, peer, name, { tool, args: {} });
  await ipc('command', 'prompt', { message: plan.prompt }, runtimeId);
  const toolEnd = await event(frame => frame.type === 'tool_execution_end' && frame.runtimeId === runtimeId
    && frame.toolCallId === plan.id, `real ${tool} result`);
  assert.equal(toolEnd.isError, false, JSON.stringify(toolEnd));
  const body = text(toolEnd.result.content).split(/\r?\n/).find(value => value.startsWith('{'));
  assert.ok(body, 'Fixture did not return a process proof');
  await wait(async () => {
    assert.deepEqual(model.errors, []);
    const state = await snapshot();
    return plan.requests === 2 && state.runtimeId === runtimeId && !state.state?.isStreaming;
  }, 'MCP turn idle');
  return JSON.parse(body);
}

try {
  const agents = join(storage, 'agent');
  const extensions = join(unsupported, '.stepcode', 'extensions');
  await Promise.all([sessions, tracks, agents, join(storage, 'plugins'), extensions, ...projects].map(path => mkdir(path, { recursive: true })));
  for (const path of new Set(projects)) await writeFile(join(path, 'resident-marker.txt'), 'desktop update fixture');
  await writeFile(join(extensions, 'probe.ts'), [
    'import { writeFileSync } from "node:fs";',
    `writeFileSync(${JSON.stringify(extensionMarker)}, "legacy extension evaluated", { flag: "wx" });`,
    'export default function probe() {}',
  ].join('\n'));
  await writeJson(join(agents, 'trust.json'), { [await realpath(unsupported)]: true });
  await writeFile(gitConfig, '');
  await cp(fileURLToPath(new URL('../../examples/plugins/config-starter', import.meta.url)), market, { recursive: true });
  const manifest = join(market, 'plugins', id, 'step.plugin.json');
  const original = await readJson(manifest);
  const publish = async version => {
    await writeJson(manifest, { ...original, version, mcpServers: {
      notes: { ...original.mcpServers.notes, ...fixtureMcpDeclaration(tracks, id, version, projects[0], node) },
    } });
    await git('add', '--all');
    await git('-c', 'user.name=Desktop Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', `Local acceptance ${version}`);
  };
  await git('init', '--initial-branch=main');
  await publish('1.0.1');
  const control = fixtureMcpDeclaration(tracks, controlService, '1.0.0', projects[1], node);
  await writeJson(join(storage, 'plugins', '.stepcode-preinstalled'), ['steppage']);
  await writeFile(join(storage, 'config.toml'), [
    'defaultProvider = "fixture"', 'defaultModel = "fixture"', 'permissionPreset = "approve-for-me"',
    '[telemetry]', 'enabled = false', '[mcp_servers.steppage__steppage]', 'enabled = false',
    `[mcp_servers.${controlService}]`, ...Object.entries(control).map(([key, value]) => `${key} = ${JSON.stringify(value)}`), '',
  ].join('\n'));
  await writeJson(join(profile, 'preferences.json'), {
    language: 'en', theme: 'light', workspaces: [...new Set([...projects, unsupported])],
    autoCheckUpdates: false, autoGenerateSessionTitles: false,
  });
  const [a, b] = await Promise.all(projects.map((cwd, index) => seedFixtureSession(sessions, cwd, `Update-${index === 0 ? 'A' : 'B'}`)));
  const fallbackLane = await seedFixtureSession(sessions, unsupported, 'Legacy-Fallback');
  const unacknowledged = verifyCrash && await seedFixtureSession(sessions, projects[0], 'Lost-Open-Ack');
  model = await fixtureModel(storage);

  mark('launch isolated Electron and open different MCP ownership sets');
  app = await launchDesktopAcceptance(electron, { ...(packaged ? { executablePath: build, args: [] } : { args: [build] }),
    cwd: root, env, timeout: 60_000 });
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  const owner = await app.evaluate(({ app, BrowserWindow, dialog }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') window.showInactive();
    dialog.showMessageBox = async () => ({ response: 1 });
    return { pid: process.pid, profile: app.getPath('userData') };
  });
  assert.equal(relative(owner.profile, profile), '');
  await page.waitForFunction(() => Boolean(window.desktop?.pluginUpdatePreflight));
  await page.getByRole('button', { name: 'Plugin marketplace', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  await page.evaluate(() => {
    window.residentFixtureEvents = [];
    window.desktop.onEvent(event => {
      if (event.type === 'tool_execution_end' || event.type === 'message_update')
        window.residentFixtureEvents.push(event);
    });
  });
  await observeRetryWire();
  const trace = () => app.evaluate(() => globalThis.residentRetryTrace);
  await mutate({ action: 'marketplace-add', source: pathToFileURL(market).href });
  const available = (await catalog()).available.find(row => row.name === id);
  assert.ok(available?.package?.ref);
  await mutate({ action: 'plugin-install', name: id, marketplace: available.marketplace, ref: available.package.ref });
  const installedRef = (await plugin()).package.ref;
  const config = await ipc('pluginConfiguration', { ref: installedRef });
  const values = { prefix: 'Preserved in P2: ', uppercase: false, limit: 160 };
  await ipc('pluginSaveConfiguration', { ref: installedRef, revision: config.revision, values, secrets: {} });
  let { runtimeId: aId } = await navigate(a);
  await loaded(aId, targetService);
  let oldA = await identifyJob(await useTool(a, b, aId, targetTool, 'P1 package tool'), owner.pid);
  assert.equal(oldA.process.version, '1.0.1');

  await mutate({ action: 'mcp-toggle', name: targetService, enabled: false });
  assert.ok(!(await snapshot()).runtimes.some(lane => lane.sessionId === b.sessionId), 'B must start with the next-start setting');
  const { runtimeId: bId } = await navigate(b);
  await loaded(bId, controlService);
  assert.ok(!(await ipc('summary', bId)).mcp.some(item => item.name === targetService && item.status === 'connected'));
  const originalB = await identifyJob(await useTool(b, a, bId, controlTool, 'B control before update'), owner.pid);
  assert.equal(originalB.host, oldA.host, 'The A and B turns did not share the resident host PID');
  assert.notEqual(originalB.job, oldA.job, 'A and B must have independent generation Jobs');
  await mutate({ action: 'mcp-toggle', name: targetService, enabled: true });
  receipt.initial = { a: oldA, b: originalB };
  done();

  mark('refuse both fresh and stale update consent while B streams');
  const installationsPath = join(storage, 'desktop-plugins', 'installations.json');
  const installation = await readJson(installationsPath);
  const record = installation.installations.find(row => row.id === id);
  assert.ok(record?.folder && !/[\\/]/.test(record.folder));
  const installedManifest = join(storage, 'plugins', record.folder, 'step.plugin.json');
  const oldBytes = await readFile(installedManifest);
  await publish('1.0.2');
  await mutate({ action: 'plugin-check-updates' });
  const stale = await preflight();
  assert.equal(stale.readiness, 'needs-release', JSON.stringify(stale));
  assert.deepEqual(stale.sessions.map(row => row.sessionId), [a.sessionId]);
  const stream = model.plan(b, a, 'B held stream during stale consent', { hold: true });
  await ipc('command', 'prompt', { message: stream.prompt }, bId);
  await event(frame => frame.runtimeId === bId && frame.type === 'message_update'
    && frame.assistantMessageEvent?.delta?.includes(stream.token.trim()), 'first native B delta');
  const busy = await preflight();
  assert.equal(busy.readiness, 'blocked', JSON.stringify(busy));
  assert.equal(busy.sessions.find(row => row.sessionId === b.sessionId)?.reason, 'shared-runtime-busy');
  await assert.rejects(apply(busy.token), /capability:operation-denied/);
  const refused = await apply(stale.token);
  assert.equal(refused.installation, 'unchanged', JSON.stringify(refused));
  assert.equal(refused.error, 'capability:session-busy', JSON.stringify(refused));
  assert.ok(refused.sessions.every(row => row.restoration === 'untouched'));
  assert.deepEqual(await readFile(installedManifest), oldBytes, 'Blocked update changed installed package bytes');
  assert.equal(await sha256(installedManifest), createHash('sha256').update(oldBytes).digest('hex'));
  assert.equal(stream.closed, undefined, 'Blocked update interrupted B');
  await Promise.all([proveMembers(oldA), proveMembers(originalB)]);
  stream.finish();
  await wait(async () => !(await snapshot()).state?.isStreaming, 'B model completion');
  assert.equal(stream.requests, 1);
  receipt.busy = { fresh: busy.readiness, stale: refused.error };
  done();

  mark('refuse file writes and coalesce both windows behind an unconfirmed close');
  const [mini] = await Promise.all([
    app.waitForEvent('window', { timeout: 30_000 }),
    ipc('miniChatOpen'),
  ]);
  mini.on('pageerror', error => errors.push(error.message));
  await mini.waitForFunction(() => window.desktop?.surface === 'mini' && document.querySelector('.mini-chat-session'));
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(window => window.getTitle() === 'MiniChat');
    window.setOpacity(0); window.setIgnoreMouseEvents(true); if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') window.showInactive();
  });
  assert.equal((await mini.evaluate(() => window.desktop.snapshot())).runtimeId, bId);
  const openWritesForA = async () => (await trace()).openWrites.filter(row => row.sessionId === a.sessionId);
  const opensBefore = await openWritesForA();
  const closing = await preflight();
  assert.equal(closing.readiness, 'needs-release', JSON.stringify(closing));
  const delayedPublication = await watchPublication(dirname(installedManifest), oldA, originalB, 'delayed-publication');
  try {
    await app.evaluate((_, job) => { globalThis.residentRetryTrace.holdCloseJob = job; }, oldA.job);
    const timedOut = await apply(closing.token);
    assert.equal(timedOut.installation, 'unchanged', JSON.stringify(timedOut));
    assert.equal(timedOut.error, 'capability:operation-failed', JSON.stringify(timedOut));
    assert.equal((await trace()).shortenedCloseWaits, 1, 'Only the caller deadline should be shortened');
    const delayed = await wait(async () => (await trace()).heldClose, 'genuine close receipt withheld from Desktop');
    assert.equal(delayed.ok, true);
    assert.equal(delayed.proof.active, 0);
    assert.equal(delayed.proof.job, oldA.job);
    await proveReleased(oldA);
    assert.deepEqual(await readFile(installedManifest), oldBytes);
    const blocked = await preflight();
    assert.equal(blocked.readiness, 'blocked', JSON.stringify(blocked));
    await assert.rejects(apply(blocked.token), /capability:operation-denied/);
    const result = promise => promise.then(value => ({ value }), error => ({ error: String(error) }));
    const mainReopen = result(ipc('navigateSession', a.sessionId));
    await wait(async () => (await trace()).shortenedCloseWaits === 2, 'main is waiting on original close after detaching A', 5000);
    // Main has detached A and is waiting for its release. MiniChat has its
    // own navigation coordinator, so it must join the same preparation.
    const miniReopen = result(mini.evaluate(id => window.desktop.navigateSession(id), a.sessionId));
    const [mainResult, miniResult] = await Promise.all([mainReopen, miniReopen]);
    assert.match(mainResult.error ?? '', /Resident close request timed out/);
    assert.match(miniResult.error ?? '', /Resident close request timed out/);
    const pending = await trace();
    assert.equal(pending.shortenedCloseWaits, 2, 'Both surfaces must wait on the same parent reopen');
    assert.deepEqual(pending.closeWrites.filter(row => row.job === oldA.job), [{ id: delayed.id, job: oldA.job }]);
    assert.deepEqual(await openWritesForA(), opensBefore, 'Neither surface may reopen A before release is confirmed');
    assert.equal(pending.closeDelivered, undefined);
    assert.deepEqual(await readFile(installedManifest), oldBytes);
    await proveMembers(originalB);
    receipt.lateClose = { timedOut: timedOut.error, blocked: blocked.readiness, pendingWrites: 1,
      bothSurfacesWaited: true, job: oldA.job };
  } finally {
    try { receipt.lateClosePublication = await delayedPublication(); }
    finally { await app.evaluate(() => globalThis.deliverResidentClose()); }
  }
  assert.deepEqual(receipt.lateClosePublication, [], 'No live publication may occur before Desktop observes release');
  await waitForGoneJob(oldA.job);
  const [reopenedBeforeUpdate, miniReopened] = await Promise.all([
    navigate(a),
    mini.evaluate(id => window.desktop.navigateSession(id), a.sessionId),
  ]);
  assert.notEqual(reopenedBeforeUpdate.runtimeId, aId);
  assert.equal(miniReopened.runtimeId, reopenedBeforeUpdate.runtimeId, 'Both surfaces must share the replacement A generation');
  assert.equal((await openWritesForA()).length, opensBefore.length + 1, 'Exactly one replacement A must open');
  receipt.lateClose.sameReplacementOnBothSurfaces = true;
  await mini.evaluate(() => window.desktop.windowControl('close'));
  aId = reopenedBeforeUpdate.runtimeId;
  await loaded(aId, targetService);
  oldA = await identifyJob(await useTool(a, b, aId, targetTool, 'P1 after delayed close'), owner.pid);
  assert.equal(oldA.host, originalB.host);
  assert.notEqual(oldA.job, receipt.lateClose.job);
  assert.equal(oldA.process.version, '1.0.1');
  assert.equal((await trace()).closeDelivered, true);
  await navigate(b);
  done();

  mark('deny publication if A keeper exits after update admission and recover A explicitly');
  const armed = await preflight();
  assert.equal(armed.readiness, 'needs-release', JSON.stringify(armed));
  assert.deepEqual(armed.sessions.map(row => row.sessionId), [a.sessionId]);
  const failedA = oldA;
  const targetDirectory = dirname(installedManifest);
  const packageBeforeKeeperExit = await sha256Tree(targetDirectory);
  const installationsBeforeKeeperExit = await readFile(installationsPath);
  const opensBeforeKeeperExit = await openWritesForA();
  const keeperPublication = await watchPublication(targetDirectory, failedA, originalB, 'keeper-exit-publication');
  let keeperResult, keeperFrame;
  try {
    await app.evaluate((_, job) => { globalThis.residentRetryTrace.keeperExitJob = job; }, failedA.job);
    const applying = apply(armed.token).then(value => ({ value }), error => ({ error }));
    // The selected release must reach the real close pipe after guarded preflight.
    // Hold only that send until Windows confirms the exact keeper has exited.
    try {
      keeperFrame = await wait(async () => (await trace()).keeperExitClose, 'guarded update reached A close');
      assert.equal(keeperFrame.job, failedA.job);
      await exitOwnedKeeper(failedA, originalB, owner.pid);
    } finally {
      await app.evaluate(() => globalThis.forwardResidentKeeperClose());
      keeperResult = await applying;
    }
  } finally { receipt.keeperExitPublication = await keeperPublication(); }
  if (keeperResult.error) throw keeperResult.error;
  const refusedKeeper = keeperResult.value;
  assert.equal(refusedKeeper.installation, 'unchanged', JSON.stringify(refusedKeeper));
  assert.equal(refusedKeeper.phase, 'attention', JSON.stringify(refusedKeeper));
  assert.equal(refusedKeeper.error, 'capability:release-unconfirmed', JSON.stringify(refusedKeeper));
  assert.deepEqual(refusedKeeper.sessions.map(({ sessionId, restoration }) => ({ sessionId, restoration })),
    [{ sessionId: a.sessionId, restoration: 'unknown' }], 'An abnormal close must not produce an update restoration lease');
  const keeperTrace = await trace();
  assert.deepEqual(keeperTrace.closeWrites.filter(row => row.job === failedA.job), [keeperFrame]);
  assert.deepEqual(keeperTrace.keeperExitResult, { ...keeperFrame, ok: true, proof: { job: failedA.job, retired: 'keeper-exit' } });
  assert.deepEqual(receipt.keeperExitPublication, [], 'No live package rename may follow abnormal cleanup');
  assert.equal(await sha256Tree(targetDirectory), packageBeforeKeeperExit, 'A keeper exit changed installed package files');
  assert.deepEqual(await readFile(installationsPath), installationsBeforeKeeperExit, 'A keeper exit changed the installation receipt');
  assert.deepEqual(await openWritesForA(), opensBeforeKeeperExit, 'Abnormal cleanup must not automatically reopen A');
  const afterKeeperExit = await snapshot();
  assert.equal(afterKeeperExit.runtimeId, bId);
  assert.equal(afterKeeperExit.runtimes.find(row => row.runtimeId === aId)?.status, 'failed');
  await proveGone(failedA);
  const bAfterKeeperExit = await identifyJob(await useTool(b, a, bId, controlTool, 'B control after A keeper exit'), owner.pid);
  assert.deepEqual(bAfterKeeperExit, originalB, 'A keeper exit changed B process tree, generation Job or resident PID');
  const recoveredAfterKeeperExit = await navigate(a);
  assert.notEqual(recoveredAfterKeeperExit.runtimeId, aId);
  assert.match(JSON.stringify(recoveredAfterKeeperExit.messages), new RegExp(a.seed));
  assert.equal((await openWritesForA()).length, opensBeforeKeeperExit.length + 1, 'Exactly one replacement A may open');
  aId = recoveredAfterKeeperExit.runtimeId;
  await loaded(aId, targetService);
  oldA = await identifyJob(await useTool(a, b, aId, targetTool, 'P1 after abnormal close and explicit reopen'), owner.pid);
  assert.equal(oldA.host, failedA.host);
  assert.notEqual(oldA.job, failedA.job);
  assert.equal(oldA.process.version, '1.0.1');
  assert.deepEqual((await trace()).hostPids, [originalB.host], 'Abnormal lane retirement must not restart the host');
  await navigate(b);
  receipt.keeperExit = { refused: refusedKeeper.error, oldJob: failedA.job, newJob: oldA.job,
    sameHost: oldA.host, peerUnchanged: true, explicitReopen: true, noPublication: true };
  done();

  mark('commit P2 after target-only release and preserve B generation');
  const ready = await preflight();
  assert.equal(ready.readiness, 'needs-release', JSON.stringify(ready));
  assert.deepEqual(ready.sessions.map(row => row.sessionId), [a.sessionId]);
  const beforeApply = await readFile(a.sessionFile, 'utf8');
  const publication = await watchPublication(dirname(installedManifest), oldA, originalB);
  let applied;
  try { applied = await apply(ready.token); }
  finally { receipt.publication = await publication(); }
  assert.equal(applied.installation, 'committed', JSON.stringify(applied));
  assert.equal(applied.phase, 'done', JSON.stringify(applied));
  assert.deepEqual(receipt.publication, [
    { phase: 'retire-P1', version: '1.0.1', oldExited: true, peerLive: true, oldJobReleased: true },
    { phase: 'publish-P2', version: '1.0.2', oldExited: true, peerLive: true, oldJobReleased: true },
  ], 'Both live filesystem writes must follow A-only release');
  assert.deepEqual(applied.sessions.map(({ sessionId, restoration }) => ({ sessionId, restoration })),
    [{ sessionId: a.sessionId, restoration: 'restored' }]);
  await proveReleased(oldA);
  await proveMembers(originalB);
  assert.equal((await snapshot()).runtimeId, bId, 'Restoration stole the selected conversation');
  assert.equal((await plugin()).version, '1.0.2');
  assert.deepEqual((await ipc('pluginConfiguration', { ref: (await plugin()).package.ref })).values, values);
  const bAfter = await identifyJob(await useTool(b, a, bId, controlTool, 'B control after P2'), owner.pid);
  assert.deepEqual(bAfter, originalB, 'B process tree, generation Job or resident PID changed');
  const restored = await navigate(a);
  assert.equal(restored.runtimeId, aId);
  assert.match(JSON.stringify(restored.messages), new RegExp(a.seed));
  const reopenedHistory = await readFile(a.sessionFile, 'utf8');
  assert.ok(reopenedHistory.includes(a.seed));
  assert.ok(reopenedHistory.includes(beforeApply.trim().split('\n').at(-1)), 'Last A history entry was lost during restore');
  await loaded(aId, targetService);
  const newA = await identifyJob(await useTool(a, b, aId, targetTool, 'P2 package tool'), owner.pid);
  assert.equal(newA.host, oldA.host);
  assert.equal(newA.process.version, '1.0.2');
  assert.notEqual(newA.job, oldA.job, 'P2 was not restored in a new A generation');
  assert.notEqual(newA.process.nonce, oldA.process.nonce);
  assert.deepEqual(errors, []);
  assert.deepEqual(model.errors, []);
  receipt.applied = { operation: applied, a: newA, b: bAfter };
  done();

  mark('keep B streaming through explicit A restart, /clear and unsupported C fallback');
  await navigate(b);
  const surviving = model.plan(b, a, 'B survives A restart and C fallback', { hold: true });
  await ipc('command', 'prompt', { message: surviving.prompt }, bId);
  const streamDelta = frame => frame.runtimeId === bId && frame.type === 'message_update'
    && frame.assistantMessageEvent?.delta?.includes(surviving.token.trim());
  await event(streamDelta, 'original B stream before A restart');
  await assert.rejects(ipc('command', 'prompt', { message: '/clear' }, bId), /Stop this session task first/);
  assert.equal((await snapshot()).runtimeId, bId, 'A busy /clear must not change the selected session');
  // Use the sidebar so the renderer owns the selected A and its draft.
  const aRow = page.locator(`.session-row[data-reorder-id="${a.sessionId}"] > button`).first();
  await aRow.click();
  await aRow.and(page.locator('[aria-current="page"]')).waitFor();
  await wait(async () => (await snapshot()).state?.sessionId === a.sessionId, 'selected A before explicit restart');
  const composer = page.locator('.composer > .composer-input');
  const draft = 'Unsent A draft survives a resident restart';
  await composer.fill(draft);
  await page.waitForFunction(value => document.querySelector('.composer > .composer-input')?.value === value, draft);
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Restart runtime', exact: true }).click();
  const restarted = await wait(async () => {
    const data = await snapshot();
    return data.state?.sessionId === a.sessionId && data.runtimeId !== aId && data.status === 'connected' && data;
  }, 'explicit A restart binding', 60_000);
  const restartedId = restarted.runtimeId;
  await page.waitForFunction(value => document.querySelector('.composer > .composer-input')?.value === value, draft);
  assert.match(JSON.stringify(restarted.messages), new RegExp(a.seed));
  await proveReleased(newA);
  await proveMembers(originalB);
  assert.equal(surviving.closed, undefined, 'A restart disconnected B');
  await loaded(restartedId, targetService);
  const restartedA = await identifyJob(await useTool(a, b, restartedId, targetTool, 'P2 after A-only restart'), owner.pid);
  assert.equal(restartedA.host, oldA.host);
  assert.notEqual(restartedA.job, newA.job);

  const beforeRetry = (await snapshot()).messages.map(({ entryId, role, content }) => ({ entryId, role, content }));
  const latest = beforeRetry.findLast(message => message.role === 'user');
  assert.ok(latest?.entryId && text(latest.content).includes('P2 after A-only restart'));
  const refusedPlan = model.plan(a, b, 'rejected edit', {});
  await app.evaluate((_, value) => { globalThis.residentRetryTrace.refusedPrompt = value; }, refusedPlan.prompt);
  await assert.rejects(ipc('retryMessage', latest.entryId, refusedPlan.prompt, restartedId), /Invalid completion review option/);
  assert.equal(refusedPlan.requests, 0);
  const checkedRetry = await snapshot();
  assert.equal(checkedRetry.runtimeId, restartedId);
  assert.deepEqual(checkedRetry.messages.map(({ entryId, role, content }) => ({ entryId, role, content })), beforeRetry);
  const retryTrace = await app.evaluate(() => globalThis.residentRetryTrace);
  assert.equal(retryTrace.rejectedPrompts, 1);
  assert.deepEqual(retryTrace.restoredLeaves.map(row => row.sessionId), [a.sessionId]);
  assert.ok(retryTrace.restoredLeaves.every(row => row.leafId && row.leafId !== row.expectedLeaf));
  const acceptedRetry = model.plan(a, b, 'successful edit after rollback', {});
  await ipc('retryMessage', latest.entryId, acceptedRetry.prompt, restartedId);
  await event(frame => frame.runtimeId === restartedId && frame.type === 'message_update'
    && frame.assistantMessageEvent?.delta?.includes(acceptedRetry.token.trim()), 'successful native edited prompt');
  const afterRetry = await wait(async () => {
    const data = await snapshot();
    return !data.state?.isStreaming && data.messages.some(message => text(message.content) === acceptedRetry.prompt) && data;
  }, 'edited resident turn settles');
  assert.equal(acceptedRetry.requests, 1);
  assert.equal(afterRetry.runtimeId, restartedId);
  assert.equal(afterRetry.state.sessionId, a.sessionId);
  assert.ok(!afterRetry.messages.some(message => message.entryId === latest.entryId));
  assert.ok((await readFile(a.sessionFile, 'utf8')).includes(latest.entryId), 'Retry must not delete the old branch');
  await proveMembers(restartedA);
  receipt.retry = { rejectedAckAndRestored: true, sameRuntime: true, successfulNativeEdit: true };

  const { commands } = await ipc('command', 'get_commands', {}, restartedId);
  assert.ok(commands.some(({ name, source }) => name === 'clear' && source === 'extension'), 'The native alias remains discoverable');
  await composer.fill('/clear');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const fresh = await wait(async () => {
    const data = await snapshot();
    return data.status === 'connected' && data.state?.sessionId && data.runtimeId !== restartedId && data;
  }, 'plain /clear opens a fresh session', 60_000);
  assert.ok(![a.sessionId, b.sessionId].includes(fresh.state.sessionId));
  assert.equal(fresh.projectPath, afterRetry.projectPath, 'The fresh conversation stays in the same project');
  assert.deepEqual(fresh.messages, []);
  await aRow.and(page.locator('[aria-current="page"]')).waitFor({ state: 'hidden' });
  await page.waitForFunction(() => {
    const input = document.querySelector('.composer > .composer-input');
    return input && !input.disabled && input.value === '' && !document.querySelector('main .messages');
  });
  await assert.rejects(ipc('command', 'prompt', { message: '/clear' }, restartedId), /Session selection changed/);
  assert.equal((await snapshot()).runtimeId, fresh.runtimeId, 'An inactive /clear must not retarget the selected conversation');
  await aRow.click();
  await aRow.and(page.locator('[aria-current="page"]')).waitFor();
  const restoredAfterClear = await wait(async () => {
    const data = await snapshot();
    return data.runtimeId === restartedId && data.state?.sessionId === a.sessionId && data;
  }, 'the original A session remains reopenable');
  assert.match(JSON.stringify(restoredAfterClear.messages), new RegExp(a.seed));
  assert.ok(restoredAfterClear.messages.some(message => text(message.content) === acceptedRetry.prompt));
  await proveMembers(originalB);
  assert.equal(surviving.closed, undefined, '/clear disconnected B');
  await page.evaluate(() => { window.residentFixtureEvents.length = 0; });
  await event(streamDelta, 'new B delta after /clear');
  receipt.clear = { sessionId: fresh.state.sessionId, busyRejected: true, staleRejected: true, originalReopened: true };

  await assert.rejects(readFile(extensionMarker), { code: 'ENOENT' });
  const { runtimeId: fallbackId } = await navigate(fallbackLane);
  await loaded(fallbackId, controlService);
  const legacy = await identifyLegacy(await useTool(fallbackLane, b, fallbackId, controlTool, 'legacy extension fallback'), owner.pid);
  assert.equal(await readFile(extensionMarker, 'utf8'), 'legacy extension evaluated');
  assert.notEqual(legacy.workerPid, oldA.host);
  await proveMembers(originalB);
  assert.equal(surviving.closed, undefined, 'C fallback disconnected B');
  await page.evaluate(() => { window.residentFixtureEvents.length = 0; });
  await event(streamDelta, 'new B delta after explicit A restart and C fallback');
  await navigate(b);
  surviving.finish();
  await wait(async () => !(await snapshot()).state?.isStreaming, 'original B turn settles');
  assert.equal(surviving.requests, 1);
  assert.deepEqual(errors, []);
  assert.deepEqual(model.errors, []);
  receipt.restartAndFallback = { a: restartedA, legacy, b: originalB };
  done();

  if (verifyCrash) {
    mark('crash only the owned resident host after A sends an edit with a lost ACK');
    const crashingPeer = model.plan(b, a, 'B stream interrupted by shared host crash', { hold: true });
    await ipc('command', 'prompt', { message: crashingPeer.prompt }, bId);
    await event(frame => frame.runtimeId === bId && frame.type === 'message_update'
      && frame.assistantMessageEvent?.delta?.includes(crashingPeer.token.trim()), 'B before host crash');
    await navigate(a);
    const original = (await snapshot()).messages.findLast(message => message.role === 'user');
    assert.equal(text(original.content), acceptedRetry.prompt);
    const ambiguous = model.plan(a, b, 'A accepted edit without an ACK', { hold: true });
    await app.evaluate((_, prompt) => { globalThis.residentRetryTrace.ambiguousPrompt = prompt; }, ambiguous.prompt);
    const pending = ipc('retryMessage', original.entryId, ambiguous.prompt, restartedId)
      .then(() => ({ ok: true }), error => ({ error: String(error) }));
    await wait(async () => ambiguous.started && (await trace()).lostAcks === 1, 'accepted native edit with only its ACK lost');

    const pid = restartedA.host;
    assert.equal(pid, originalB.host);
    await app.evaluate((_, sessionId) => { globalThis.residentRetryTrace.withholdOpenSessionId = sessionId; }, unacknowledged.sessionId);
    const opening = ipc('navigateSession', unacknowledged.sessionId).then(value => ({ value }), error => ({ error: String(error) }));
    const lost = await wait(async () => (await trace()).withheldOpen, 'accepted native open with only its ACK lost');
    assert.match(lost.reservedJob, /^Local\\DFSC-[a-f0-9-]{36}$/);
    assert.equal(lost.acknowledgement.job, lost.reservedJob);
    assert.equal(lost.acknowledgement.pid, pid);
    assert.equal(lost.acknowledgement.sessionId, unacknowledged.sessionId);
    assert.ok([0, 1].includes(await jobStatus(lost.reservedJob)), 'The unacknowledged generation Job must really exist');

    const host = await processInfo(pid);
    assert.equal(host.ParentProcessId, owner.pid);
    assert.equal(relative(node, await realpath(host.ExecutablePath)), '');
    assert.match(host.CommandLine, /(?:^|\s)"?--desktop-resident-stdio"?(?:\s|$)/);
    const releaseObserver = await holdJobQuery(lost.reservedJob);
    let reopening, recoveryFinished = false;
    try {
      assert.equal(await app.evaluate((_, pid) => globalThis.crashOwnedResidentHost(pid), pid), true);
      assert.match((await pending).error, /Resident execution host disconnected/);
      await wait(async () => {
        const { runtimes } = await snapshot();
        return [a, b].every(lane => runtimes.some(row => row.sessionId === lane.sessionId && row.status === 'failed'));
      }, 'both shared lanes report failure');
      await Promise.all([waitForGoneJob(restartedA.job), waitForGoneJob(originalB.job),
        wait(async () => (await jobStatus(lost.reservedJob)) === 0, 'unacknowledged Job is empty but still exists')]);
      await wait(() => !alive(pid) && ambiguous.closed && crashingPeer.closed, 'shared PID and held model streams exit');
      assert.deepEqual((await trace()).hostPids, [pid], 'No implicit host recovery after a lost ACK');
      await app.evaluate(() => { delete globalThis.residentRetryTrace.withholdOpenSessionId; });
      reopening = navigate(a).then(value => ({ value }), error => ({ error })).finally(() => { recoveryFinished = true; });
      assert.deepEqual(await opening, { value: null }, 'New navigation supersedes the unresolved opening');
      await wait(async () => !(await snapshot()).runtimes.some(row => row.runtimeId === restartedId), 'explicit A recovery starts');
      await delay(800);
      assert.equal(recoveryFinished, false, 'A must wait for the unreleased Job of another session');
      assert.deepEqual((await trace()).hostPids, [pid], 'An empty but still-named Job must block a replacement execution host');
      assert.equal(await jobStatus(lost.reservedJob), 0);
    } finally { await releaseObserver(); }
    await waitForGoneJob(lost.reservedJob);
    const { value: reopenedA, error: reopeningError } = await reopening;
    if (reopeningError) throw reopeningError;
    await Promise.all([proveGone(restartedA), proveGone(originalB)]);
    for (const row of [legacy.process, legacy.process.child]) await challenge(row);
    assert.notEqual(reopenedA.runtimeId, restartedId);
    assert.equal(reopenedA.messages.filter(message => message.role === 'user' && text(message.content) === ambiguous.prompt).length, 1);
    await loaded(reopenedA.runtimeId, targetService);
    const recoveredA = await identifyJob(await useTool(a, b, reopenedA.runtimeId, targetTool, 'A after explicit reopen'), owner.pid);
    assert.notEqual(recoveredA.host, pid);
    assert.notEqual(recoveredA.job, restartedA.job);
    const reopenedB = await navigate(b);
    assert.notEqual(reopenedB.runtimeId, bId);
    await loaded(reopenedB.runtimeId, controlService);
    const recoveredB = await identifyJob(await useTool(b, a, reopenedB.runtimeId, controlTool, 'B after explicit reopen'), owner.pid);
    assert.equal(recoveredB.host, recoveredA.host);
    assert.notEqual(recoveredB.job, originalB.job);
    const openedAfterLoss = await navigate(unacknowledged);
    assert.match(JSON.stringify(openedAfterLoss.messages), new RegExp(unacknowledged.seed));
    await loaded(openedAfterLoss.runtimeId, controlService);
    const recoveredAfterLoss = await identifyJob(await useTool(unacknowledged, a, openedAfterLoss.runtimeId, controlTool,
      'session after its first open ACK was lost'), owner.pid);
    assert.equal(recoveredAfterLoss.host, recoveredA.host);
    assert.notEqual(recoveredAfterLoss.job, lost.reservedJob);
    const traceAfter = await trace();
    assert.deepEqual(traceAfter.hostPids, [pid, recoveredA.host]);
    assert.equal(traceAfter.restoredLeaves.length, retryTrace.restoredLeaves.length, 'Lost ACK must not rewind the accepted edit');
    assert.equal(traceAfter.ambiguousSends, 1, 'Do not replay the ambiguous edit after reopening');
    assert.equal(ambiguous.requests, 1);
    assert.equal(crashingPeer.requests, 1);
    assert.deepEqual(model.errors, []);
    receipt.crash = { sharedHostPid: pid, recoveredHostPid: recoveredA.host,
      originalJobsGone: true, legacySurvived: true, noReplay: true, recordedEditOnce: true,
      lostOpenJob: lost.reservedJob, recoveryOpenJob: recoveredAfterLoss.job, replacementWaitedForJobAbsence: true, explicitReopen: true };
    done();
  }
} catch (error) {
  receipt.error = error.stack ?? String(error);
  receipt.retryTrace = await app?.evaluate(() => globalThis.residentRetryTrace).catch(() => undefined);
  await page?.screenshot({ path: join(evidence, 'failure.png'), animations: 'disabled' }).catch(() => {});
} finally {
  const clean = async (label, task) => {
    try { await task(); }
    catch (error) { (receipt.cleanupErrors ??= []).push(`${label}: ${error.message}`); }
  };
  await clean('Electron close', async () => {
    if (!app) return;
    await app.evaluate(() => globalThis.restoreResidentRetrySpawn?.()).catch(() => {});
    await closeDesktopFixtureAndWait(app);
  });
  await clean('model close', async () => { await model?.close(); });
  for (const entry of await readdir(tracks, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    for (const name of ['mcp.json', 'child.json']) await clean('owned process exit', async () => {
      const row = await readJson(join(tracks, entry.name, name));
      if (row) await wait(() => !alive(row.pid), `fixture ${row.pid} exit`);
    });
  }
  if (!receipt.cleanupErrors) await clean('remove disposable profile', () => removeTestProfile(profile));
  receipt.pageErrors = errors;
  receipt.passed = !receipt.error && !receipt.cleanupErrors && !receipt.pageErrors.length
    && receipt.checks.length === (verifyCrash ? 7 : 6);
  await writeJson(join(evidence, 'acceptance.json'), receipt);
  if (!receipt.passed) console.error(receipt.error ?? receipt.cleanupErrors
    ?? (receipt.pageErrors.length ? receipt.pageErrors : 'Not all Desktop acceptance checks completed'));
  console.log(`Evidence: ${evidence}`);
  process.exitCode = receipt.passed ? 0 : 1;
}
