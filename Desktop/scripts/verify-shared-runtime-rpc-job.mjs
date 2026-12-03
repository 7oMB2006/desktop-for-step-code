import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { defaultRuntimeBaseline, readRuntimeBaseline } from './runtime-baseline.mjs';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';

const self = fileURLToPath(import.meta.url);
const systemRoot = process.env.SystemRoot ?? 'C:/Windows';
const powershell = join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
const launcher = fileURLToPath(new URL('../electron/windows-runtime-job.ps1', import.meta.url));
const psArgs = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', launcher];
const exec = promisify(execFile);
const jsonl = (stream, value) => stream.write(`${JSON.stringify(value)}\n`);

function within(promise, label, ms = 30_000) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), ms);
  })]).finally(() => clearTimeout(timer));
}

function cliArgs(session) {
  return ['--mode', 'rpc', '--cwd', session.cwd, '--session-id', session.id, '--include-live-events',
    '--extension', session.extension];
}

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function verifyStage(runtime, node, entry) {
  assert.equal(await realpath(process.execPath), await realpath(node), 'Use the staged Windows Node executable');
  const manifestPath = join(runtime, 'manifest.json');
  const manifestText = await readFile(manifestPath);
  const manifest = JSON.parse(manifestText);
  const { name, manifest: pinned } = await readRuntimeBaseline(defaultRuntimeBaseline);
  const platform = pinned.platforms?.win32;
  assert.equal(manifest.platform, process.platform, 'Staged runtime platform mismatch');
  assert.equal(manifest.arch, process.arch, 'Staged runtime architecture mismatch');
  assert.equal(manifest.node, process.version, 'Staged Node version mismatch');
  assert.equal(manifest.entry, 'step/dist/bundle/step.js', 'Unexpected staged entry point');
  assert.equal(manifest.commit, pinned.commit, 'Stage must match the checkout runtime pin');
  assert.deepEqual(manifest.upstreamCommits, pinned.upstream.commits.map(item => item.sha), 'Stage upstream commits differ');
  assert.deepEqual(manifest.patches, [...pinned.patchIds, ...(platform?.patchIds ?? [])], 'Stage patch order differs');
  assert.deepEqual(manifest.patchedSourceHashes, { ...pinned.patchedSources, ...platform?.patchedSources },
    'Stage patched-source hashes differ');
  const [nodeSha256, bundleSha256, launcherSha256] = await Promise.all([node, entry, launcher].map(sha256));
  assert.equal(nodeSha256, manifest.nodeSha256, 'Staged Node binary hash mismatch');
  return {
    upstreamCommit: manifest.commit, node: process.version, platform: process.platform, arch: process.arch,
    stage: {
      baseline: name, patches: manifest.patches.length, patchedSources: Object.keys(manifest.patchedSourceHashes).length,
      manifestSha256: createHash('sha256').update(manifestText).digest('hex'), nodeSha256, bundleSha256, launcherSha256,
    },
  };
}

// Fixture only: preserve the official RPC mode and isolate its module globals.
// Threads still share one OS process, which is the boundary under test.
async function host(entry, sessions) {
  const lanes = new Map();
  const exits = [];
  for (const session of sessions) {
    const worker = new Worker(pathToFileURL(entry), {
      argv: cliArgs(session), env: { ...process.env, DFSC_RUNTIME_ID: session.runtimeId },
      stdin: true, stdout: true, stderr: true,
    });
    worker.stdin.on('error', () => {});
    worker.stderr.resume();
    worker.on('error', error => jsonl(process.stdout, { sessionId: session.id, error: error.code ?? error.name }));
    exits.push(new Promise(resolveExit => worker.once('exit', code => {
      lanes.delete(session.id);
      jsonl(process.stdout, { sessionId: session.id, exit: code });
      resolveExit(code);
    })));
    lanes.set(session.id, worker);
    const stdout = createInterface({ input: worker.stdout, terminal: false });
    stdout.on('line', line => {
      try { jsonl(process.stdout, { sessionId: session.id, record: JSON.parse(line) }); }
      catch { jsonl(process.stdout, { sessionId: session.id, error: 'invalid-rpc-line' }); }
    });
  }
  for await (const line of createInterface({ input: process.stdin, terminal: false })) {
    const { sessionId, close, record } = JSON.parse(line);
    const worker = lanes.get(sessionId);
    if (!worker) continue;
    if (close) worker.stdin.end();
    else jsonl(worker.stdin, record);
  }
  for (const worker of lanes.values()) worker.stdin.end();
  assert.deepEqual(await Promise.all(exits), sessions.map(() => 0));
}

async function verify(runtime) {
  assert.equal(process.platform, 'win32', 'Run this probe on Windows');
  const node = join(runtime, 'node/node.exe');
  const entry = join(runtime, 'step/dist/bundle/step.js');
  const report = await verifyStage(runtime, node, entry);
  const profile = await mkdtemp(join(tmpdir(), 'dfsc-shared-rpc-job-'));
  const root = join(profile, 'step-runtime');
  const jobs = [];
  const errors = [];
  const background = { held: undefined, waiters: new Map() };
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.url, '/v1/chat/completions');
      let body = '';
      for await (const part of request) body += part;
      const payload = JSON.parse(body);
      const user = payload.messages.findLast(message => message.role === 'user');
      const text = typeof user.content === 'string' ? user.content : user.content.map(item => item.text).join('');
      const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({
        id: 'job-fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`;
      const complete = () => response.end(chunk({ role: 'assistant', content: 'Fixture completed.' }, 'stop') + 'data: [DONE]\n\n');
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (text === 'DFSC job proof A') {
        assert.equal(background.held, undefined);
        background.held = complete;
        response.write(chunk({ role: 'assistant' }));
        background.waiters.get('A')?.();
      } else if (text === 'DFSC job proof B' && !payload.messages.some(message => message.tool_call_id === 'job-fixture-call')) {
        assert.ok(payload.tools.some(item => item.function.name === 'run_command'));
        response.end(chunk({ role: 'assistant', tool_calls: [{
          index: 0, id: 'job-fixture-call', type: 'function', function: {
            name: 'run_command', arguments: JSON.stringify({ command: 'node job-listener.cjs', run_in_background: true }),
          },
        }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
      } else {
        assert.equal(text, 'DFSC job proof B');
        complete();
      }
    } catch (error) {
      errors.push(error.message);
      response.destroy();
    }
  });

  const env = {
    SystemRoot: systemRoot, WINDIR: systemRoot, COMSPEC: join(systemRoot, 'System32/cmd.exe'),
    ProgramFiles: process.env.ProgramFiles ?? 'C:/Program Files',
    PATH: `${dirname(node)};${join(systemRoot, 'System32')}`, PATHEXT: '.COM;.EXE;.BAT;.CMD',
    HOME: profile, USERPROFILE: profile, APPDATA: join(profile, 'roaming'), LOCALAPPDATA: join(profile, 'local'),
    TEMP: join(profile, 'tmp'), TMP: join(profile, 'tmp'), NO_PROXY: '*',
    STEPCODE_ENTRYPOINT: '1', STEPCODE_STORAGE_ROOT_DIR: root, STEP_CODING_AGENT_DIR: join(root, 'agent'),
    STEP_CODING_AGENT_SESSION_DIR: join(root, 'sessions'), STEPCODE_AUTH_PATH: join(root, 'auth.json'),
    STEPCODE_DISABLE_PI_SERVICES: '1', STEP_PERMISSION_PRESET: 'full-access',
    DFSC_ASYNC_STARTUP_V1: '1', DFSC_RUNTIME_HOST_V1: '1', DFSC_CONFIGURATION_REVISION: 'job-fixture',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(profile, 'gitconfig'),
  };
  function launch(args, cwd, runtimeId) {
    const job = `Local\\DFSC-${randomUUID()}`;
    const spec = Buffer.from(JSON.stringify({ job, node, args, cwd })).toString('base64');
    const child = spawn(powershell, [...psArgs, '-Spec', spec], {
      cwd, env: { ...env, ...(runtimeId && { DFSC_RUNTIME_ID: runtimeId }) }, stdio: 'pipe', windowsHide: true,
    });
    child.stdin.on('error', () => {});
    child.stderr.resume();
    const exited = once(child, 'close');
    void exited.catch(() => {});
    const state = { job, child, exited, pid: 0, records: [], stopping: undefined };
    const lines = createInterface({ input: child.stdout, terminal: false });
    lines.on('line', line => {
      try {
        const value = JSON.parse(line);
        if (value.type === 'dfsc_runtime_job' && value.job === job) state.pid = value.pid;
        else state.records.push(value);
      } catch { errors.push('Invalid runtime JSONL'); }
    });
    jobs.push(state);
    return state;
  }
  async function until(check, label, state) {
    const deadline = performance.now() + 30_000;
    do {
      if (errors.length) throw new Error(errors.join('; '));
      const result = await check();
      if (result) return result;
      if (state && state.child.exitCode !== null) throw new Error(`Runtime exited: ${label} (${state.child.exitCode})`);
      await sleep(15);
    } while (performance.now() < deadline);
    throw new Error(`Timed out: ${label}`);
  }
  async function command(state, session, type, args = {}) {
    const record = { ...args, type, id: randomUUID() };
    jsonl(state.child.stdin, session ? { sessionId: session.id, record } : record);
    return until(() => {
      for (const item of state.records) {
        if (session && item.sessionId !== session.id) continue;
        if (session && 'error' in item) throw new Error(`Thread RPC failed: ${item.error}`);
        if (session && 'exit' in item) throw new Error(`Thread RPC exited: ${item.exit}`);
        const response = session ? item.record : item;
        if (response?.id === record.id && response.type === 'response') return response;
      }
    }, type, state);
  }
  async function jobQuery(...args) {
    try {
      await exec(powershell, [...psArgs, ...args], { cwd: profile, env, windowsHide: true, timeout: 15_000 });
      return true;
    } catch (error) {
      if (error.code === 1 && !error.killed && !error.signal && !error.stdout?.trim() && !error.stderr?.trim()) return false;
      throw new Error(`Windows Job query failed: ${args[0]} (${error.code})`);
    }
  }
  function stop(state) {
    return state.stopping ??= (async () => {
      state.child.stdin.end();
      try {
        const [code] = await within(state.exited, 'graceful Windows Job shutdown', 12_000);
        assert.equal(code, 0);
      } catch (error) {
        state.child.kill();
        await within(state.exited, 'forced fixture exit', 10_000);
        throw error;
      } finally {
        assert.equal(await jobQuery('-Verify', state.job), true, 'Fixture Job did not release');
      }
    })();
  }
  function checkResponse(response) {
    assert.equal(response.success, true, `${response.command}: ${response.error ?? 'failed'}`);
    return response.data;
  }
  try {
    await Promise.all([join(root, 'plugins'), join(root, 'sessions'), env.APPDATA, env.LOCALAPPDATA, env.TEMP]
      .map(path => mkdir(path, { recursive: true })));
    await writeFile(join(root, 'plugins/.stepcode-preinstalled'), '["steppage"]');
    const extension = join(profile, 'cwd-observer.mjs');
    await writeFile(extension, `import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export default function observe(pi) {
  pi.on('session_start', (_event, ctx) => {
    let marker;
    try { marker = readFileSync('cwd-marker.txt', 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    writeFileSync(join(ctx.cwd, 'extension-cwd.json'), JSON.stringify({ pid: process.pid, cwd: process.cwd(), marker }));
  });
}
`);
    await writeFile(join(root, 'config.toml'), [
      'defaultProvider = "fixture"', 'defaultModel = "fixture"', '[telemetry]', 'enabled = false',
      '[mcp_servers.steppage__steppage]', 'enabled = false',
    ].join('\n') + '\n');
    await new Promise((resolveListen, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolveListen));
    await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
      api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'fixture-only',
      models: [{ id: 'fixture', name: 'Job fixture', input: ['text'], contextWindow: 32_768, maxTokens: 1024 }],
    } } }));
    for (const shared of [false, true]) {
      const sessions = await Promise.all(['a', 'b'].map(async name => {
        const cwd = join(profile, `${shared ? 'shared' : 'separate'}-${name}`);
        await mkdir(cwd);
        const session = { id: randomUUID(), runtimeId: randomUUID(), cwd, extension };
        await writeFile(join(cwd, 'cwd-marker.txt'), session.id);
        return session;
      }));
      const [a, b] = sessions;
      const readyFile = join(b.cwd, 'listener.json');
      await writeFile(join(b.cwd, 'job-listener.cjs'), `const { renameSync, writeFileSync } = require('node:fs');
const server = require('node:net').createServer(socket => socket.destroy());
server.listen(0, '127.0.0.1', () => {
  writeFileSync('listener.json.tmp', JSON.stringify({ port: server.address().port, cwd: process.cwd() }));
  renameSync('listener.json.tmp', 'listener.json');
});
setTimeout(() => server.close(), 90000).unref();
`);
      const jobA = shared ? launch([self, '--fixture-host', entry, JSON.stringify(sessions)], profile)
        : launch([entry, ...cliArgs(a)], a.cwd, a.runtimeId);
      const jobB = shared ? jobA : launch([entry, ...cliArgs(b)], b.cwd, b.runtimeId);
      const requestA = (type, args) => command(jobA, shared ? a : undefined, type, args);
      const requestB = (type, args) => command(jobB, shared ? b : undefined, type, args);
      await Promise.all([[a, requestA], [b, requestB]].map(async ([session, request]) => {
        const state = checkResponse(await request('get_state'));
        assert.equal(state.sessionId, session.id);
        assert.equal(state.desktopStartup?.runtimeId, session.runtimeId);
        const rejected = await request('prompt', { message: 'Must be rejected before startup binding' });
        assert.equal(rejected.success, false);
        const args = { sessionId: session.id, startupEpoch: state.desktopStartup.startupEpoch };
        checkResponse(await request('desktop_startup', { action: 'bind', ...args }));
        assert.equal(state.model?.id, 'fixture');
        checkResponse(await request('desktop_startup', { action: 'model', ...args }));
        await until(async () => checkResponse(await request('desktop_startup', { action: 'state' })).toolsSettledAt,
          'native startup tools');
      }));
      const aStartedAt = Date.now();
      const aEnteredModel = new Promise(resolveEntered => background.waiters.set('A', resolveEntered));
      checkResponse(await requestA('prompt', { message: 'DFSC job proof A' }));
      await within(aEnteredModel, 'A model start');
      const bStartedAt = Date.now();
      checkResponse(await requestB('prompt', { message: 'DFSC job proof B' }));
      const listener = await until(async () => {
        const execution = jobB.records.map(item => shared ? item.sessionId === b.id && item.record : item)
          .find(item => item?.type === 'tool_execution_end' && item.toolName === 'run_command');
        if (execution?.isError) {
          const text = execution.result?.content?.find(item => item.type === 'text')?.text;
          throw new Error(`Fixture run_command failed: ${text ?? 'no error detail'}`);
        }
        const file = await readFile(readyFile, 'utf8').catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        return file ? JSON.parse(file) : undefined;
      }, 'native run_command loopback listener');
      assert.equal(listener.cwd.toLowerCase(), b.cwd.toLowerCase());
      assert.equal(checkResponse(await requestA('get_state')).isStreaming, true);
      assert.ok([jobA, jobB].every(job => Number.isSafeInteger(job.pid) && job.pid > 0), 'Missing runtime Job acknowledgement');
      const owns = (job, startedAt) => jobQuery('-PreviewJob', job.job, '-PreviewPort', `${listener.port}`,
        '-PreviewStartedAt', `${startedAt}`);
      const extensionObservations = await Promise.all(sessions.map(async (session, index) => {
        const observed = JSON.parse(await readFile(join(session.cwd, 'extension-cwd.json'), 'utf8'));
        assert.equal(observed.pid, (index === 0 ? jobA : jobB).pid, 'Extension ran outside the expected worker process');
        return {
          pid: observed.pid, cwdMatches: observed.cwd.toLowerCase() === session.cwd.toLowerCase(),
          markerMatches: observed.marker === session.id,
        };
      }));
      const result = {
        sameRuntimeProcess: extensionObservations[0].pid === extensionObservations[1].pid,
        nativeExtensionsSeeTheirOwnProcessCwd: extensionObservations.every(item => item.cwdMatches),
        nativeExtensionRelativeReadsStayInProject: extensionObservations.every(item => item.markerMatches),
        peerListenerAttributedToA: await owns(jobA, aStartedAt),
        peerListenerAttributedToB: await owns(jobB, bStartedAt),
        aCanProveNoPayloadWhileBListens: await jobQuery('-CheckNoPayload', jobA.job, '-RootPid', `${jobA.pid}`),
      };
      background.held();
      background.held = undefined;
      background.waiters.delete('A');
      await until(async () => !checkResponse(await requestA('get_state')).isStreaming, 'A settled');
      if (shared) {
        jsonl(jobA.child.stdin, { sessionId: a.id, close: true });
        const exit = await until(() => jobA.records.find(item => item.sessionId === a.id && 'exit' in item), 'A thread exit');
        assert.equal(exit.exit, 0);
      } else await stop(jobA);
      result.bStillRoutedAfterClosingA = checkResponse(await requestB('get_state')).sessionId === b.id;
      result.bStillOwnsListenerAfterClosingA = await owns(jobB, bStartedAt);
      assert.ok(extensionObservations.every(({ cwdMatches, markerMatches }) =>
        cwdMatches === !shared && markerMatches === !shared), 'Unexpected native extension working-directory observations');
      await stop(jobB);
      report[shared ? 'shared' : 'separate'] = result;
    }
    assert.deepEqual(report.separate, {
      sameRuntimeProcess: false, nativeExtensionsSeeTheirOwnProcessCwd: true,
      nativeExtensionRelativeReadsStayInProject: true,
      peerListenerAttributedToA: false, peerListenerAttributedToB: true,
      aCanProveNoPayloadWhileBListens: true,
      bStillRoutedAfterClosingA: true, bStillOwnsListenerAfterClosingA: true,
    });
    assert.deepEqual(report.shared, {
      sameRuntimeProcess: true, nativeExtensionsSeeTheirOwnProcessCwd: false,
      nativeExtensionRelativeReadsStayInProject: false,
      peerListenerAttributedToA: true, peerListenerAttributedToB: true,
      aCanProveNoPayloadWhileBListens: false,
      bStillRoutedAfterClosingA: true, bStillOwnsListenerAfterClosingA: true,
    });
    report.canReuseCurrentJobProofForSharedHost =
      !report.shared.peerListenerAttributedToA && report.shared.aCanProveNoPayloadWhileBListens;
    assert.deepEqual(errors, []);
  } finally {
    background.held?.();
    await new Promise(resolveClose => {
      server.close(resolveClose);
      server.closeAllConnections();
    });
    const stopped = await Promise.allSettled(jobs.map(stop));
    const failure = stopped.find(result => result.status === 'rejected');
    if (failure) {
      retainTestProfile(profile);
      throw failure.reason;
    }
    await removeTestProfile(profile);
  }
  const profileRemoved = await lstat(profile).then(() => false, error => {
    if (error.code !== 'ENOENT') throw error;
    return true;
  });
  assert.ok(profileRemoved || process.env.DESKTOP_KEEP_TEST_PROFILES === '1', 'Fixture profile was not removed');
  report.cleanup = { releasedJobs: jobs.length, profileRemoved };
  console.log(JSON.stringify(report, null, 2));
}

const args = process.argv.slice(2);
if (args[0] === '--fixture-host') {
  assert.equal(args.length, 3);
  assert.equal(process.env.DFSC_CONFIGURATION_REVISION, 'job-fixture', 'Internal fixture mode');
  await host(args[1], JSON.parse(args[2]));
} else {
  assert.equal(args.length, 1, 'Usage: <staged-node> verify-shared-runtime-rpc-job.mjs <staged-runtime>');
  await verify(resolve(args[0]));
}
