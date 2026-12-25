import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises';
import { freemem, totalmem } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { closeFixtureInputHelper } from './close-fixture-input-helper.mjs';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';
import { fixtureModel, readJson, seedFixtureSession, wait, writeJson } from './resident-executor-fixture.mjs';
import { sha256File as sha256, sha256Tree } from './verification-artifacts.mjs';

const [evidenceArg, baselineArg, candidateArg, ...options] = process.argv.slice(2);
const projectOptions = options.filter(option => ['--git', '--linked-worktree', '--worktree-config'].includes(option));
const domProbe = options.includes('--dom-probe');
const [pairArg, ...unexpected] = options.filter(option => !projectOptions.includes(option) && option !== '--dom-probe');
const pairs = Number(pairArg ?? 8);
assert.ok(evidenceArg && baselineArg && candidateArg && !unexpected.length && projectOptions.length <= 1
  && Number.isInteger(pairs) && pairs >= 7 && pairs <= 20,
  'Usage: node verify-resident-switch-performance.mjs <new evidence dir> <main Desktop build> <resident Desktop build> [7-20 pairs] [--git | --linked-worktree | --worktree-config] [--dom-probe]');
assert.equal(process.platform, 'win32');
const targetsPerPair = 3;
const worktreeConfig = projectOptions[0] === '--worktree-config';
const linkedProject = worktreeConfig || projectOptions[0] === '--linked-worktree';
const gitProject = projectOptions.length > 0;
const gitBranch = 'dfsc-switch-fixture';
const clockToleranceMs = 3;
const execute = promisify(execFile);
const packaged = /\.exe$/i.test(baselineArg);
const electronPath = await realpath(packaged ? baselineArg : fileURLToPath(new URL('../node_modules/electron/dist/electron.exe', import.meta.url)));
if (packaged) assert.equal(await realpath(candidateArg), electronPath, 'Compare the two saved modes in one package');
const builds = await Promise.all([baselineArg, candidateArg].map(async (arg, index) => {
  const root = packaged ? join(dirname(electronPath), 'resources') : await realpath(arg);
  const runtime = join(root, 'runtime');
  const git = (...args) => execute('git', args, { cwd: root, windowsHide: true }).then(({ stdout }) => stdout.trim());
  return {
    root, variant: index === 0 ? 'worker' : 'resident', pin: (await readJson(join(runtime, 'manifest.json'))).commit,
    ...(packaged ? { asarSha256: await sha256(join(root, 'app.asar')) } : {
      desktopHead: await git('rev-parse', 'HEAD'),
      trackedChanges: Boolean(await git('status', '--porcelain', '--untracked-files=no')),
      mainSha256: await sha256(join(root, 'dist', 'main.cjs')),
      desktopDistTreeSha256: await sha256Tree(join(root, 'dist')),
    }),
    nodeSha256: await sha256(join(runtime, 'node', 'node.exe')),
    runtimeManifestSha256: await sha256(join(runtime, 'manifest.json')),
    windowsLegacyJobSha256: await sha256(join(runtime, 'windows-runtime-job.ps1')),
    ...(index === 0 ? {} : { windowsResidentJobSha256: await sha256(join(runtime, 'windows-resident-job.exe')) }),
    bundleSha256: await sha256(join(runtime, 'step', 'dist', 'bundle', 'step.js')),
    stepBundleTreeSha256: await sha256Tree(join(runtime, 'step', 'dist', 'bundle')),
  };
}));
assert.ok(builds[0].pin && builds[0].pin === builds[1].pin, 'The upstream Step Code pin must match');
assert.equal(builds[0].nodeSha256, builds[1].nodeSha256, 'Both runs need the same staged Node binary');
assert.ok(builds.every(build => !build.trackedChanges), 'Benchmark both committed Desktop builds');
if (!packaged) assert.notEqual(builds[0].desktopHead, builds[1].desktopHead, 'The main build is the independent worker control');
if (!packaged) assert.equal(builds[0].desktopHead, (await execute('git', ['merge-base', builds[0].desktopHead, builds[1].desktopHead],
  { cwd: builds[1].root, windowsHide: true })).stdout.trim(), 'Worker build must be an ancestor of the candidate');
const evidence = resolve(evidenceArg);
await mkdir(evidence);
if (!gitProject) {
  for (let dir = await realpath(evidence); ; dir = dirname(dir)) {
    const marker = await lstat(join(dir, '.git')).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    assert.ok(!marker, 'For the non-Git benchmark choose an evidence directory outside any repository');
    if (dirname(dir) === dir) break;
  }
}
const report = { builds, pairs, targetsPerPair, project: worktreeConfig ? 'worktree-config' : linkedProject ? 'linked-worktree' : gitProject ? 'git' : 'directory',
  machine: { arch: process.arch, totalBytes: totalmem(), freeAtStartBytes: freemem() },
  electronSha256: await sha256(electronPath),
  harnessSha256: await sha256(fileURLToPath(import.meta.url)),
  readinessObserver: domProbe ? 'diagnostic DOM polling, not a frame gate' : 'requestAnimationFrame',
  runs: [], gates: {}, measurements: {
    cold: 'Click to successful native prompt ACK for an unbound session after priming another session',
    warm: 'Click to successful native prompt ACK on the same open execution route',
    first: 'First session click to successful native prompt ACK (app already showing the session list)',
    history: 'Click to saved message in the visible transcript viewport',
    draftEditable: 'Click to editable draft; it can precede runtime binding and Send enablement',
    sendEnabled: 'Click to a controlled, filled composer with Send enabled, observed by the selected readiness observer',
    dispatch: 'Time from the renderer observing enabled Send to the fixture dispatching Enter',
    model: 'Send to fixture receiving the first matching model request',
    memory: 'Sum of Windows working sets of Electron main and all descendants, not unique physical memory',
    clock: 'Renderer and loopback model timestamps mapped to the main clock with bounded causal round trips outside timed samples',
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
    if (window.isVisible() || window.isFocusable()) throw new Error('Expected background fixture');
    window.setSize(1440, 960);
    // Keep Chromium producing real frames after the hidden window settles.
    // Count presentations without storing images or driving the renderer clock.
    const contents = window.webContents;
    globalThis.residentFrameCount = 0;
    contents.beginFrameSubscription(true, () => globalThis.residentFrameCount++);
    const { resolve, basename, join } = process.getBuiltinModule('node:path');
    const { StringDecoder } = process.getBuiltinModule('node:string_decoder');
    const childProcess = process.getBuiltinModule('node:child_process');
    const clock = () => performance.timeOrigin + performance.now();
    const spawn = childProcess.spawn;
    const root = app.isPackaged ? process.resourcesPath : app.getAppPath();
    const entry = resolve(root, 'runtime/step/dist/bundle/step.js');
    const oldHelper = resolve(root, 'runtime/windows-runtime-job.ps1');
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
            const route = type === 'worker' ? `worker:${processId}` : `${processId}:${frame.key}:${frame.generation}`;
            if (native?.type === 'desktop_hook_request' && native.phase === 'before-prompt') {
              const prompt = [...pending.values()].find(request => request.route === route && request.op === 'prompt');
              if (prompt) prompt.beforeHookAt ??= clock();
              continue;
            }
            if (frame.op !== 'result' && native?.type !== 'response') continue;
            const request = pending.get(native?.id);
            if (!request) continue;
            pending.delete(native.id);
            if (request.op === 'open' && frame.op === 'result' && frame.ok) {
              bind(frame.data?.sessionId, request.route, request.at);
              continue;
            }
            if (request.route !== route || native.command !== request.op) {
              trace.invalidRoute = true;
              continue;
            }
            if (request.op === 'get_state' && native.success) bind(native.data?.sessionId, route, request.at);
            if (request.op === 'prompt') trace.acknowledgements.push({
              sample: request.sample, route, type, success: native.success, sentAt: request.at, ackAt: clock(),
              beforeHookAt: request.beforeHookAt,
            });
          } catch { /* Other process output is not a receipt. */ }
        }
      });
      return child;
    };
    globalThis.restoreResidentSpawn = () => {
      childProcess.spawn = spawn;
      if (!contents.isDestroyed()) contents.endFrameSubscription();
    };
    return process.pid;
  }, sessionIds);
}

async function calibrateClocks(app) {
  const intervals = { renderer: [], fixture: [] };
  const now = () => performance.timeOrigin + performance.now();
  for (let i = 0; i < 9; i++) {
    const fixtureBefore = now();
    const clocks = await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      const now = () => performance.timeOrigin + performance.now();
      const before = now();
      const renderer = await window.webContents.executeJavaScript('performance.timeOrigin + performance.now()');
      return { before, renderer, after: now() };
    });
    const fixtureAfter = now();
    intervals.renderer.push([clocks.before - clocks.renderer, clocks.after - clocks.renderer]);
    intervals.fixture.push([clocks.after - fixtureAfter, clocks.before - fixtureBefore]);
  }
  return Object.fromEntries(Object.entries(intervals).map(([name, samples]) => {
    // Causality bounds the offset on each round trip. Intersect the bounds,
    // allowing for rounding in the browser's timestamp.
    const roundingMs = 0.2;
    const lowerMs = Math.max(...samples.map(([lower]) => lower - roundingMs));
    const upperMs = Math.min(...samples.map(([, upper]) => upper + roundingMs));
    assert.ok(lowerMs <= upperMs && upperMs - lowerMs <= clockToleranceMs,
      `Uncertain ${name} clock offset: ${lowerMs} to ${upperMs} ms`);
    return [name, { lowerMs, upperMs, offsetMs: (lowerMs + upperMs) / 2 }];
  }));
}

const setSample = (app, id, prompt, sessionId) => app.evaluate((_, { id, prompt, sessionId }) => {
  const trace = globalThis.residentPerformanceTrace;
  trace.sample = { id, prompt };
  return trace.bindings.some(binding => binding.sessionId === sessionId);
}, { id, prompt, sessionId });
const snapshot = page => page.evaluate(() => window.desktop.snapshot());
const active = (page, lane, plan) => wait(async () => {
  const state = await snapshot(page);
  if (state.state?.sessionId !== lane.sessionId || state.status !== 'connected' || state.state.isStreaming) return;
  if (plan && !state.messages.some(message => message.role === 'assistant' && (typeof message.content === 'string'
    ? message.content : (message.content ?? []).map(part => part.text ?? '').join('')).includes(plan.token.trim()))) return;
  return state;
}, 'selected conversation connected and idle', 60_000);

async function measure(app, page, model, lane, peer, variant, phase, clocks) {
  const plan = model.plan(lane, peer, phase, gitProject ? { gitBranch } : { outsideRepository: true });
  assert.equal(await setSample(app, plan.id, plan.prompt, lane.sessionId), phase === 'warm',
    'Target attachment did not match the requested warm or cold state before the click');
  await page.evaluate(({ sessionId, seed, domProbe }) => {
    const selector = `.session-row[data-reorder-id="${CSS.escape(sessionId)}"]`;
    const input = '.composer > .composer-input';
    const target = document.querySelector(`${selector} > button`);
    if (!(target instanceof HTMLButtonElement)) throw new Error('Target conversation is missing');
    if (document.querySelector(selector).classList.contains('selected')) throw new Error('Target is already selected');
    const now = () => performance.timeOrigin + performance.now();
    const timing = window.residentSwitchTiming = {};
    const observeReadiness = () => {
      if (window.residentSwitchTiming !== timing) return;
      if (!timing.historyAt) {
        const scroll = document.querySelector('#conversation-scroll');
        const message = [...(scroll?.querySelectorAll('.messages .message-body') ?? [])]
          .find(element => element.textContent.includes(seed));
        if (message?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
          const box = message.getBoundingClientRect(), viewport = scroll.getBoundingClientRect();
          if (box.height > 0 && box.width > 0 && box.bottom > viewport.top && box.top < viewport.bottom
            && box.right > viewport.left && box.left < viewport.right) timing.historyAt = now();
        }
      }
      const composer = document.querySelector(input);
      if (!timing.draftEditableAt && document.querySelector(selector)?.classList.contains('selected')
        && composer instanceof HTMLElement && composer.isContentEditable
        && composer.getAttribute('aria-disabled') === 'false') timing.draftEditableAt = now();
      if (!timing.historyAt || !timing.draftEditableAt) {
        if (domProbe) setTimeout(observeReadiness, 16);
        else requestAnimationFrame(observeReadiness);
      }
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
  }, { ...lane, domProbe });
  const polling = domProbe ? 16 : 'raf';
  await page.waitForFunction(() => Boolean(window.residentSwitchTiming?.draftEditableAt),
    undefined, { timeout: 60_000, polling });
  const composer = page.locator('.composer > .composer-input');
  await composer.fill(plan.prompt);
  await page.waitForFunction(prompt => {
    const timing = window.residentSwitchTiming;
    const composer = document.querySelector('.composer > .composer-input');
    const send = document.querySelector('.composer .composer-action-button[data-action="send"]:enabled');
    if (!timing?.draftEditableAt || !send || composer?.textContent !== prompt) return false;
    timing.sendEnabledAt ??= performance.timeOrigin + performance.now();
    return true;
  }, plan.prompt, { timeout: 60_000, polling });
  await composer.press('Enter');
  await page.waitForFunction(() => window.residentSwitchTiming?.sendAt && window.residentSwitchTiming?.historyAt,
    undefined, { timeout: 60_000, polling });
  const rendererTiming = await page.evaluate(() => window.residentSwitchTiming);
  const timing = Object.fromEntries(Object.entries(rendererTiming)
    .map(([key, stamp]) => [key, stamp + clocks.renderer.offsetMs]));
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
  assert.ok(ack.ackAt >= ack.sentAt && ack.sentAt >= timing.sendAt - clockToleranceMs && timing.sendAt >= timing.clickAt,
    `Inconsistent renderer and native receipt clocks: send to native ${ack.sentAt - timing.sendAt} ms `
    + `(${ack.sentAt - rendererTiming.sendAt} ms unaligned), native RPC ${ack.ackAt - ack.sentAt} ms, `
    + `click to send ${timing.sendAt - timing.clickAt} ms`);
  assert.ok(timing.sendAt >= timing.sendEnabledAt && timing.sendEnabledAt >= timing.draftEditableAt,
    'Enter was dispatched before the filled draft became sendable');
  if (phase === 'warm') assert.ok(binding.at < timing.clickAt, 'Warm target was reopened');
  else assert.ok(bindings.every(row => row.sessionId !== lane.sessionId || row.at >= timing.clickAt - clockToleranceMs),
    'Cold target was bound before the measured click');
  await wait(() => {
    assert.deepEqual(model.errors, []);
    return plan.requests === 1;
  }, 'loopback model saw exactly the selected session');
  const state = await active(page, lane, plan);
  assert.equal(state.state.sessionId, lane.sessionId);
  const modelAt = plan.firstRequestAt + clocks.fixture.offsetMs;
  assert.ok(modelAt >= ack.sentAt - clockToleranceMs, 'Fixture model receipt preceded the native prompt');
  assert.ok(ack.beforeHookAt === undefined || ack.beforeHookAt >= ack.sentAt && ack.beforeHookAt <= ack.ackAt);
  return { phase, sessionId: lane.sessionId, route: ack.route,
    clickToBindingMs: binding.at - timing.clickAt, clickToDraftEditableMs: timing.draftEditableAt - timing.clickAt,
    clickToSendEnabledMs: timing.sendEnabledAt - timing.clickAt, dispatchMs: timing.sendAt - timing.sendEnabledAt,
    clickToAckMs: ack.ackAt - timing.clickAt, sendToAckMs: ack.ackAt - timing.sendAt, nativeRpcMs: ack.ackAt - ack.sentAt,
    ...(ack.beforeHookAt === undefined ? {} : { nativeBeforeHookMs: ack.beforeHookAt - ack.sentAt,
      nativeHookToAckMs: ack.ackAt - ack.beforeHookAt }),
    sendToModelMs: modelAt - timing.sendAt, clickToReadableMs: timing.historyAt - timing.clickAt };
}

async function run(build, pair) {
  const sandbox = await realpath(await mkdtemp(join(evidence, `pair-${pair}-${build.variant}-`)));
  const profile = join(sandbox, 'electron-profile');
  const home = join(sandbox, 'git-home');
  const chromium = join(sandbox, 'chromium');
  const storage = join(profile, 'step-runtime');
  const sessions = join(storage, 'sessions');
  const checkout = join(profile, 'project');
  const cwd = worktreeConfig ? join(checkout, 'nested', 'workspace') : checkout;
  const record = { pair, variant: build.variant, samples: [], freeBeforeBytes: freemem() };
  report.runs.push(record);
  let app, model;
  try {
    await Promise.all([sessions, checkout, home, chromium, join(storage, 'plugins')]
      .map(path => mkdir(path, { recursive: true })));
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
    if (packaged) await writeJson(join(profile, 'runtime-execution.json'), { mode: build.variant === 'resident' ? 'resident' : 'legacy' });
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles(?:\(x86\))?|programw6432|processor_architecture)$/i.test(key))),
      DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
      DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-steppage-bundle.mjs'),
      ...(!packaged ? { DFSC_RESIDENT_EXECUTOR: build.variant === 'resident' ? '1' : '0' } : {}),
      USERPROFILE: home, LOCALAPPDATA: join(home, 'AppData/Local'), APPDATA: join(home, 'AppData/Roaming'), TEMP: chromium, TMP: chromium,
      HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1',
    };
    await Promise.all([env.LOCALAPPDATA, env.APPDATA, join(home, 'Documents')].map(path => mkdir(path, { recursive: true })));
    Object.assign(env, { HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1' });
    if (gitProject) {
      const repository = linkedProject ? join(sandbox, 'source-repository') : cwd;
      if (linkedProject) await mkdir(repository);
      const git = args => execute('git', args, { env, cwd: repository, windowsHide: true, timeout: 15_000 });
      await git(['init', '--quiet', '--template=', `--initial-branch=${linkedProject ? 'dfsc-fixture-base' : gitBranch}`]);
      await git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
        'commit', '--quiet', '--allow-empty', '-m', 'Fixture']);
      if (linkedProject)
        await git(['worktree', 'add', '--quiet', '--no-checkout', '--no-guess-remote', '--no-track', '-b', gitBranch, checkout, 'HEAD']);
      if (worktreeConfig) {
        await git(['config', '--local', 'extensions.worktreeConfig', 'true']);
        await mkdir(cwd, { recursive: true });
        assert.equal((await git(['-C', cwd, 'config', '--bool', 'extensions.worktreeConfig'])).stdout.trim(), 'true');
      }
    }
    app = await launchDesktopAcceptance(electron, { executablePath: electronPath,
      args: [...(packaged ? [] : [build.root]), '--disable-background-networking', '--proxy-server=http://127.0.0.1:9',
        '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion'],
      cwd: packaged ? cwd : build.root, env, timeout: 60_000 },
    { controller: { ...process.env, DESKTOP_ACCEPTANCE_MODE: 'background' } });
    const page = await app.firstWindow();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    assert.equal(relative(profile, await app.evaluate(({ app }) => app.getPath('userData'))), '');
    const pid = await observeNative(app, lanes.map(lane => lane.sessionId));
    await page.waitForFunction(count => document.querySelectorAll('.session-row').length === count,
      lanes.length, { timeout: 60_000 });
    assert.equal((await snapshot(page)).runtimes.length, 0, 'Auto-opened runtime invalidates the first session sample');
    const frameIntervals = () => page.evaluate(async () => {
      const frames = [];
      for (let i = 0; i < 4; i++) frames.push(await new Promise(resolve => requestAnimationFrame(resolve)));
      return frames.slice(1).map((stamp, index) => stamp - frames[index]);
    });
    // Retain resize/startup jitter separately. Never open or prewarm a lane here.
    record.startupFrameIntervalsMs = await frameIntervals();
    await page.waitForTimeout(500);
    assert.equal((await snapshot(page)).runtimes.length, 0);
    record.frameIntervalsMs = await frameIntervals();
    record.clocks = { start: await calibrateClocks(app) };
    const clocks = record.clocks.start;
    record.samples.push(await measure(app, page, model, anchor, targets[0], build.variant, 'first', clocks));
    const selectAnchor = async () => {
      await page.evaluate(sessionId => document.querySelector(`[data-reorder-id="${CSS.escape(sessionId)}"] > button`).click(),
        anchor.sessionId);
      await active(page, anchor);
    };
    for (const target of targets) {
      const cold = await measure(app, page, model, target, anchor, build.variant, 'cold', clocks);
      record.samples.push(cold);
      await selectAnchor();
      const warm = await measure(app, page, model, target, anchor, build.variant, 'warm', clocks);
      assert.equal(warm.route, cold.route, 'Warm sample used a different execution lane');
      record.samples.push(warm);
      await selectAnchor();
    }
    record.clocks.end = await calibrateClocks(app);
    record.endFrameIntervalsMs = await frameIntervals();
    record.presentations = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (window.isVisible() || window.isFocusable()) throw new Error('Expected background fixture');
      return globalThis.residentFrameCount;
    });
    console.log(`Frames ${pair} ${build.variant}: ${record.presentations} presentations, intervals ${
      [...record.frameIntervalsMs, ...record.endFrameIntervalsMs].map(Math.round).join(',')} ms`);
    for (const [name, { lowerMs, upperMs }] of Object.entries(record.clocks.end)) {
      const start = clocks[name];
      assert.ok(lowerMs <= start.upperMs && upperMs >= start.lowerMs
        && lowerMs >= start.offsetMs - clockToleranceMs && upperMs <= start.offsetMs + clockToleranceMs,
      `Unstable ${name} clock offset: ${start.lowerMs} to ${start.upperMs} ms at start, ${lowerMs} to ${upperMs} ms at end`);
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
        const parents = await app.evaluate(({ app }) => [process.pid, ...app.getAppMetrics().map(item => item.pid)]);
        await closeDesktopFixtureAndWait(app);
        await closeFixtureInputHelper(home, parents);
      }
    } finally {
      await model?.close();
      await removeTestProfile(sandbox);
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
  const metric = (variant, phase, name) => {
    const values = report.runs.filter(row => row.variant === variant)
      .flatMap(row => row.samples.filter(row => row.phase === phase).map(row => row[name]))
      .filter(Number.isFinite);
    return values.length ? distribution(values) : { n: 0 };
  };
  report.metrics = Object.fromEntries(builds.map(({ variant }) => [variant, Object.fromEntries(['first', 'cold', 'warm']
    .map(phase => [phase, Object.fromEntries(['clickToAckMs', 'sendToAckMs', 'nativeRpcMs', 'nativeBeforeHookMs', 'nativeHookToAckMs',
      'sendToModelMs', 'clickToReadableMs', 'clickToDraftEditableMs', 'clickToSendEnabledMs', 'dispatchMs']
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
    unthrottledFrames: report.runs.every(run => run.presentations > 0 &&
      [...run.frameIntervalsMs, ...run.endFrameIntervalsMs].every(ms => ms > 0 && ms < 100)),
    coldP95AtLeast30PercentBetter: report.coldP95Improvement >= 0.30,
    warmAckP95NonRegression: nonRegression(worker.warm.clickToAckMs, resident.warm.clickToAckMs),
    coldHistoryP95NonRegression: nonRegression(worker.cold.clickToReadableMs, resident.cold.clickToReadableMs),
    warmHistoryP95NonRegression: nonRegression(worker.warm.clickToReadableMs, resident.warm.clickToReadableMs),
  };
} catch (error) {
  report.error = error.stack ?? String(error);
  console.error(report.error);
} finally {
  report.passed = !domProbe && !report.error && Object.keys(report.gates).length > 0 && Object.values(report.gates).every(Boolean);
  await writeJson(join(evidence, 'comparison.json'), report);
  console.log(`Evidence: ${evidence}`);
  process.exitCode = report.passed || (domProbe && !report.error) ? 0 : 1;
}
