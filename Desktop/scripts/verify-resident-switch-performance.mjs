import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { freemem, totalmem } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';
import { fixtureModel, readJson, seedFixtureSession, wait, writeJson } from './resident-executor-fixture.mjs';

const [evidenceArg, baselineArg, candidateArg, pairArg, ...unexpected] = process.argv.slice(2);
const pairs = Number(pairArg ?? 8);
assert.ok(evidenceArg && baselineArg && candidateArg && !unexpected.length && Number.isInteger(pairs) && pairs >= 7 && pairs <= 20,
  'Usage: node verify-resident-switch-performance.mjs <new evidence dir> <main Desktop build> <resident Desktop build> [7-20 matched pairs]');
assert.equal(process.platform, 'win32');
const targetsPerPair = 3;
const sha256 = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const execute = promisify(execFile);
const electronPath = await realpath(fileURLToPath(new URL('../node_modules/electron/dist/electron.exe', import.meta.url)));
const builds = await Promise.all([baselineArg, candidateArg].map(async (arg, index) => {
  const root = await realpath(arg);
  const runtime = join(root, 'runtime');
  const git = (...args) => execute('git', args, { cwd: root, windowsHide: true }).then(({ stdout }) => stdout.trim());
  return {
    root, variant: index === 0 ? 'worker' : 'resident', pin: (await readJson(join(runtime, 'manifest.json'))).commit,
    desktopHead: await git('rev-parse', 'HEAD'),
    trackedChanges: Boolean(await git('status', '--porcelain', '--untracked-files=no')),
    nodeSha256: await sha256(join(runtime, 'node', 'node.exe')),
    mainSha256: await sha256(join(root, 'dist', 'main.cjs')),
    bundleSha256: await sha256(join(runtime, 'step', 'dist', 'bundle', 'step.js')),
  };
}));
assert.ok(builds[0].pin && builds[0].pin === builds[1].pin, 'The upstream Step Code pin must match');
assert.equal(builds[0].nodeSha256, builds[1].nodeSha256, 'Both runs need the same staged Node binary');
assert.equal(builds[0].desktopHead, (await execute('git', ['merge-base', builds[0].desktopHead, builds[1].desktopHead],
  { cwd: builds[1].root, windowsHide: true })).stdout.trim(), 'Worker build must be an ancestor of the candidate');
const evidence = resolve(evidenceArg);
await mkdir(evidence);
const report = { builds, pairs, targetsPerPair, machine: { arch: process.arch, totalBytes: totalmem(), freeAtStartBytes: freemem() },
  electronSha256: await sha256(electronPath),
  runs: [], gates: {}, measurements: {
    cold: 'Click to successful native prompt ACK for an unbound session after priming another session',
    warm: 'Click to successful native prompt ACK on the same open execution route',
    first: 'First session click to successful native prompt ACK (app already showing the session list)',
    memory: 'Sum of Windows working sets of Electron main and all descendants, not unique physical memory',
  } };
const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

async function treeMemory(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  const { stdout } = await execute(powershell, ['-NoProfile', '-NonInteractive', '-Command', [
    '$rows = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize)',
    `$seen = @(${pid})`,
    'do { $owned = @($rows | Where-Object { $_.ParentProcessId -in $seen -and $_.ProcessId -notin $seen }); $seen += @($owned.ProcessId) } while ($owned.Count -gt 0)',
    '@($rows | Where-Object { $_.ProcessId -in $seen } | Select-Object ProcessId,WorkingSetSize) | ConvertTo-Json -Compress',
  ].join('\n')], { windowsHide: true, maxBuffer: 32 * 1024, timeout: 20_000 });
  const rows = [JSON.parse(stdout)].flat();
  assert.ok(rows.some(row => row.ProcessId === pid));
  return { processes: rows.length, sumWorkingSetBytes: rows.reduce((sum, row) => sum + Number(row.WorkingSetSize), 0) };
}

// A promise returning in Electron or a spinner disappearing is not a prompt ACK.
// Observe read-only timing receipts on the existing native stdio streams in this fixture.
async function observeNative(app, sessionIds) {
  return app.evaluate(({ app, BrowserWindow }, ids) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive(); window.setSize(1440, 960);
    const { resolve, basename, join } = process.getBuiltinModule('node:path');
    const { StringDecoder } = process.getBuiltinModule('node:string_decoder');
    const childProcess = process.getBuiltinModule('node:child_process');
    const clock = () => performance.timeOrigin + performance.now();
    const spawn = childProcess.spawn;
    const entry = resolve(app.getAppPath(), 'runtime/step/dist/bundle/step.js');
    const oldHelper = resolve(app.getAppPath(), 'runtime/windows-runtime-job.ps1');
    const trackedSessions = new Set(ids);
    const trace = globalThis.residentPerformanceTrace = { spawns: [], bindings: [], acknowledgements: [], sample: null };
    const bind = (sessionId, route, at) => {
      if (trackedSessions.has(sessionId) && !trace.bindings.some(row => row.route === route && row.sessionId === sessionId))
        trace.bindings.push({ sessionId, route, at });
    };
    childProcess.spawn = function (...args) {
      const child = spawn.apply(this, args);
      let argv = args[1];
      if (!Array.isArray(argv)) return child;
      const script = argv[argv.indexOf('-File') + 1];
      const spec = argv[argv.indexOf('-Spec') + 1];
      if (argv.includes('-File') && argv.includes('-Spec') && script && join(script) === oldHelper) {
        try { argv = JSON.parse(Buffer.from(spec, 'base64').toString('utf8')).args; }
        catch { return child; }
      }
      if (argv?.[0] === undefined || resolve(argv[0]) !== entry) return child;
      const type = argv.includes('--desktop-resident-stdio') ? 'resident'
        : argv.includes('--mode') && argv.includes('rpc') ? 'worker' : undefined;
      if (!type || !child.stdin || !child.stdout) return child;
      const processId = trace.spawns.length;
      trace.spawns.push({ type, pid: child.pid, at: clock() });
      const pending = new Map();
      const write = child.stdin.write;
      child.stdin.write = function (...values) {
        // Both clients write one encoded JSON command per call.
        try {
          const frame = JSON.parse(String(values[0]));
          const op = frame.op;
          const native = op === 'rpc' ? frame.command : frame;
          const route = type === 'worker' ? `worker:${processId}` : `${processId}:${frame.key}:${frame.generation}`;
          const at = clock();
          if (op === 'open') {
            const sessionId = frame.sessionFile ? basename(frame.sessionFile, '.jsonl') : undefined;
            bind(sessionId, route, at);
            pending.set(frame.id, { route, op, at });
          } else if (native?.type === 'switch_session' && native.sessionPath) {
            bind(basename(native.sessionPath, '.jsonl'), route, at);
          } else if (native?.id && native.type === 'get_state') {
            pending.set(native.id, { route, op: native.type, at });
          } else if (native?.id && native.type === 'prompt' && native.message === trace.sample?.prompt) {
            pending.set(native.id, { route, op: native.type, at, sample: trace.sample.id });
          }
        } catch { /* Diagnostic observer does not alter production input. */ }
        return write.apply(this, values);
      };
      const utf8 = new StringDecoder('utf8');
      let buffered = '';
      child.stdout.on('data', chunk => {
        buffered += utf8.write(chunk);
        let newline;
        while ((newline = buffered.indexOf('\n')) >= 0) {
          const line = buffered.slice(0, newline);
          buffered = buffered.slice(newline + 1);
          try {
            const frame = JSON.parse(line);
            const native = frame.op === 'rpc' ? frame.message : frame;
            if (frame.op !== 'result' && native?.type !== 'response') continue;
            const request = pending.get(native?.id);
            if (!request) continue;
            pending.delete(native.id);
            if (request.op === 'open' && frame.op === 'result' && frame.ok) {
              bind(frame.data?.sessionId, request.route, request.at);
              continue;
            }
            const route = type === 'worker' ? `worker:${processId}` : `${processId}:${frame.key}:${frame.generation}`;
            if (request.route !== route || native.command !== request.op) {
              trace.invalidRoute = true;
              continue;
            }
            if (request.op === 'get_state' && native.success) bind(native.data?.sessionId, route, request.at);
            if (request.op === 'prompt') trace.acknowledgements.push({
              sample: request.sample, route, type, success: native.success, sentAt: request.at, ackAt: clock(),
            });
          } catch { /* Other process output is not a receipt. */ }
        }
      });
      return child;
    };
    globalThis.restoreResidentSpawn = () => { childProcess.spawn = spawn; };
    return process.pid;
  }, sessionIds);
}

const setSample = (app, id, prompt) => app.evaluate((_, sample) => {
  globalThis.residentPerformanceTrace.sample = sample;
}, { id, prompt });
const snapshot = page => page.evaluate(() => window.desktop.snapshot());
const active = (page, lane) => wait(async () => {
  const state = await snapshot(page);
  return state.state?.sessionId === lane.sessionId && state.status === 'connected' && !state.state.isStreaming && state;
}, 'selected conversation connected and idle', 60_000);

async function measure(app, page, model, lane, peer, variant, phase) {
  const plan = model.plan(lane, peer, phase, {});
  await setSample(app, plan.id, plan.prompt);
  await page.evaluate(({ sessionId, seed }) => {
    const selector = `.session-row[data-reorder-id="${CSS.escape(sessionId)}"]`;
    const input = '.composer > .composer-input';
    const target = document.querySelector(`${selector} > button`);
    if (!(target instanceof HTMLButtonElement)) throw new Error('Target conversation is missing');
    if (document.querySelector(selector).classList.contains('selected')) throw new Error('Target is already selected');
    const now = () => performance.timeOrigin + performance.now();
    const timing = window.residentSwitchTiming = {};
    const observeReadiness = () => {
      if (window.residentSwitchTiming !== timing) return;
      if (!timing.historyAt && document.querySelector('#conversation-scroll .messages')?.textContent.includes(seed))
        timing.historyAt = now();
      if (!timing.composerReadyAt && document.querySelector(selector).classList.contains('selected')
        && document.querySelector(`${input}:enabled`)) timing.composerReadyAt = now();
      if (!timing.historyAt || !timing.composerReadyAt) requestAnimationFrame(observeReadiness);
    };
    const observeSend = event => {
      if (window.residentSwitchTiming !== timing || timing.sendAt !== undefined) return;
      if (event.key !== 'Enter' || !event.target.closest(input)) return;
      timing.sendAt = now();
      document.removeEventListener('keydown', observeSend, true);
    };
    document.addEventListener('keydown', observeSend, true);
    // No pointer hover: we test a genuinely cold target, not speculative warmup.
    timing.clickAt = now();
    target.click();
    observeReadiness();
  }, lane);
  await page.waitForFunction(() => Boolean(window.residentSwitchTiming?.composerReadyAt),
    undefined, { timeout: 60_000, polling: 'raf' });
  const composer = page.locator('.composer > .composer-input');
  await composer.fill(plan.prompt);
  await page.locator('.composer .composer-action-button[data-action="send"]:enabled').waitFor();
  await composer.press('Enter');
  await page.waitForFunction(() => window.residentSwitchTiming?.sendAt && window.residentSwitchTiming?.historyAt,
    undefined, { timeout: 60_000 });
  const timing = await page.evaluate(() => window.residentSwitchTiming);
  const observed = await wait(async () => {
    assert.deepEqual(model.errors, []);
    return app.evaluate((_, sample) => {
      const trace = globalThis.residentPerformanceTrace;
      const ack = trace.acknowledgements.find(item => item.sample === sample);
      return ack && { ack, bindings: trace.bindings, invalidRoute: trace.invalidRoute };
    }, plan.id);
  }, `matching native prompt ACK on ${variant}`, 60_000);
  assert.ok(!observed.invalidRoute, 'Native response did not match the exact send route');
  const { ack, bindings } = observed;
  const binding = bindings.find(row => row.sessionId === lane.sessionId && row.route === ack.route);
  assert.ok(binding, 'Native ACK did not originate from the requested conversation');
  assert.equal(ack.type, variant, `Unexpected transport on ${variant}`);
  assert.equal(ack.success, true);
  assert.ok(ack.ackAt >= ack.sentAt && ack.sentAt >= timing.sendAt - 3 && timing.sendAt >= timing.clickAt,
    'Inconsistent renderer and native receipt clocks');
  if (phase === 'warm') assert.ok(binding.at < timing.clickAt, 'Warm target was reopened');
  else assert.ok(bindings.every(row => row.sessionId !== lane.sessionId || row.at >= timing.clickAt - 3),
    'Cold target was bound before the measured click');
  await wait(() => plan.requests === 1, 'loopback model saw exactly the selected session');
  const state = await active(page, lane);
  assert.equal(state.state.sessionId, lane.sessionId);
  return { phase, sessionId: lane.sessionId, route: ack.route,
    clickToBindingMs: binding.at - timing.clickAt, clickToComposerReadyMs: timing.composerReadyAt - timing.clickAt,
    clickToAckMs: ack.ackAt - timing.clickAt, sendToAckMs: ack.ackAt - timing.sendAt, nativeRpcMs: ack.ackAt - ack.sentAt,
    clickToReadableMs: timing.historyAt - timing.clickAt };
}

async function run(build, pair) {
  const profile = await realpath(await mkdtemp(join(evidence, `pair-${pair}-${build.variant}-`)));
  const storage = join(profile, 'step-runtime');
  const sessions = join(storage, 'sessions');
  const cwd = join(profile, 'project');
  const record = { pair, variant: build.variant, samples: [], freeBeforeBytes: freemem() };
  report.runs.push(record);
  let app, model;
  try {
    await Promise.all([sessions, cwd, join(storage, 'plugins')].map(path => mkdir(path, { recursive: true })));
    await writeJson(join(profile, 'preferences.json'), {
      language: 'en', theme: 'light', workspaces: [cwd], workspace: cwd,
      autoCheckUpdates: false, autoGenerateSessionTitles: false,
    });
    await writeJson(join(storage, 'plugins', '.stepcode-preinstalled'), ['steppage']);
    await writeFile(join(storage, 'config.toml'), [
      'defaultProvider = "fixture"', 'defaultModel = "fixture"', 'permissionPreset = "approve-for-me"',
      '[telemetry]', 'enabled = false', '[mcp_servers.steppage__steppage]', 'enabled = false', '',
    ].join('\n'));
    const lanes = await Promise.all(Array.from({ length: targetsPerPair + 1 }, (_, index) =>
      seedFixtureSession(sessions, cwd, `Switch-${index}`)));
    const [anchor, ...targets] = lanes;
    model = await fixtureModel(storage);
    const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
      DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-steppage-bundle.mjs'),
      DFSC_RESIDENT_EXECUTOR: build.variant === 'resident' ? '1' : '0',
    };
    for (const key of Object.keys(env)) if (/^(ELECTRON_RUN_AS_NODE|DESKTOP_DEV_URL|NODE_OPTIONS|STEP|PI_|AI_AGENT)/i.test(key)
      || /(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|COOKIE)$/i.test(key)) delete env[key];
    app = await electron.launch({ executablePath: electronPath, args: [build.root], cwd: build.root, env, timeout: 60_000 });
    const page = await app.firstWindow();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    assert.equal(relative(profile, await app.evaluate(({ app }) => app.getPath('userData'))), '');
    const pid = await observeNative(app, lanes.map(lane => lane.sessionId));
    await page.waitForFunction(count => document.querySelectorAll('.session-row').length === count,
      lanes.length, { timeout: 60_000 });
    assert.equal((await snapshot(page)).runtimes.length, 0, 'Auto-opened runtime invalidates the first session sample');
    record.samples.push(await measure(app, page, model, anchor, targets[0], build.variant, 'first'));
    const selectAnchor = async () => {
      await page.evaluate(sessionId => document.querySelector(`[data-reorder-id="${CSS.escape(sessionId)}"] > button`).click(),
        anchor.sessionId);
      await active(page, anchor);
    };
    for (const target of targets) {
      const cold = await measure(app, page, model, target, anchor, build.variant, 'cold');
      record.samples.push(cold);
      await selectAnchor();
      const warm = await measure(app, page, model, target, anchor, build.variant, 'warm');
      assert.equal(warm.route, cold.route, 'Warm sample used a different execution lane');
      record.samples.push(warm);
      await selectAnchor();
    }
    const native = await app.evaluate(() => globalThis.residentPerformanceTrace.spawns);
    if (build.variant === 'resident') assert.equal(native.filter(row => row.type === 'resident').length, 1,
      'Multiple or no shared hosts observed');
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(model.errors, []);
    record.runtimeCount = (await snapshot(page)).runtimes.length;
    record.memory = await treeMemory(pid);
    console.log(`Pair ${pair} ${build.variant}: cold ${record.samples.filter(row => row.phase === 'cold')
      .map(row => Math.round(row.clickToAckMs)).join(', ')} ms`);
  } finally {
    try {
      if (app) {
        await app.evaluate(() => globalThis.restoreResidentSpawn?.()).catch(() => {});
        await closeDesktopFixtureAndWait(app);
      }
    } finally {
      await model?.close();
      await removeTestProfile(profile);
    }
  }
}

function distribution(values) {
  assert.ok(values.length > 0);
  const sorted = [...values].sort((a, b) => a - b);
  const pct = percentile => sorted[Math.ceil(sorted.length * percentile) - 1];
  return { n: sorted.length, p50: pct(0.5), p95: pct(0.95) };
}

try {
  // Reverse each adjacent pair to balance filesystem/JIT conditions and background load drift.
  for (let pair = 1; pair <= pairs; pair++)
    for (const build of pair % 2 ? builds : [...builds].reverse()) await run(build, pair);
  const metric = (variant, phase, name) => distribution(report.runs.filter(row => row.variant === variant)
    .flatMap(row => row.samples.filter(row => row.phase === phase).map(row => row[name])));
  report.metrics = Object.fromEntries(builds.map(({ variant }) => [variant, Object.fromEntries(['first', 'cold', 'warm']
    .map(phase => [phase, Object.fromEntries(['clickToAckMs', 'sendToAckMs', 'nativeRpcMs', 'clickToReadableMs', 'clickToComposerReadyMs']
      .map(name => [name, metric(variant, phase, name)]))]))]));
  const { worker, resident } = report.metrics;
  report.processTreeMemory = Object.fromEntries(builds.map(({ variant }) => {
    const rows = report.runs.filter(row => row.variant === variant);
    assert.ok(rows.every(row => row.runtimeCount === targetsPerPair + 1), 'Memory needs the same number of attached sessions');
    return [variant, { processes: distribution(rows.map(row => row.memory.processes)),
      workingSetBytes: distribution(rows.map(row => row.memory.sumWorkingSetBytes)) }];
  }));
  const acceptableNoiseMs = baseline => Math.max(20, baseline * 0.1);
  const nonRegression = (baseline, candidate) => candidate.p95 <= baseline.p95 + acceptableNoiseMs(baseline.p95);
  report.coldP95Improvement = 1 - resident.cold.clickToAckMs.p95 / worker.cold.clickToAckMs.p95;
  report.gates = {
    coldP95AtLeast30PercentBetter: report.coldP95Improvement >= 0.30,
    warmAckP95NonRegression: nonRegression(worker.warm.clickToAckMs, resident.warm.clickToAckMs),
    coldHistoryP95NonRegression: nonRegression(worker.cold.clickToReadableMs, resident.cold.clickToReadableMs),
    warmHistoryP95NonRegression: nonRegression(worker.warm.clickToReadableMs, resident.warm.clickToReadableMs),
  };
} catch (error) {
  report.error = error.stack ?? String(error);
  console.error(report.error);
} finally {
  report.passed = !report.error && Object.keys(report.gates).length > 0 && Object.values(report.gates).every(Boolean);
  await writeJson(join(evidence, 'comparison.json'), report);
  console.log(`Evidence: ${evidence}`);
  process.exitCode = report.passed ? 0 : 1;
}
