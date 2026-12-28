import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { installRuntimeFixturePreload } from './runtime-transport-fixture.mjs';
import { restartIdleSessionFixture, waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';

const mode = process.argv[2];
const staged = mode === '--staged', legacyControl = mode === '--legacy-control';
const requested = process.env.DESKTOP_VERIFY_EXE;
const evidence = process.env.DESKTOP_VERIFY_OUTPUT;
assert.equal(process.platform, 'win32', 'Native membership verification requires Windows');
assert.ok(process.argv.length <= 3 && [undefined, '--legacy-control', '--staged'].includes(mode)
  && (staged ? !requested : requested && isAbsolute(requested)),
  'Set DESKTOP_VERIFY_EXE to the daily resident candidate, or run with --staged against a built resident overlay');
assert.ok(evidence && isAbsolute(evidence), 'Set DESKTOP_VERIFY_OUTPUT to an absolute evidence directory');
const desktop = await realpath(resolve('.'));
const executablePath = await realpath(requested ?? join(desktop, 'node_modules/electron/dist/electron.exe'));
const resources = staged ? desktop : join(dirname(executablePath), 'resources');
const runtime = join(resources, 'runtime');
const node = await realpath(join(runtime, 'node/node.exe'));
const helper = await realpath(join(runtime, 'windows-resident-job.exe'));
const manifest = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
assert.ok(manifest.patches?.includes('desktop-resident-executor-v1') && manifest.patches?.includes('desktop-plugin-host-launch'));
await mkdir(evidence, { recursive: true });

const profile = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-resident-plugin-host-')));
const root = join(profile, 'step-runtime'), workspace = join(profile, 'Resident Plugin Workspace');
const market = join(profile, 'market'), signals = join(profile, 'fixture-signals');
const bvrRuntime = join(profile, 'legacy-bvr-runtime');
const bvrConfig = join(root, 'bvr/config.json');
const bvrEnv = join(bvrRuntime, '.env');
const marketplace = 'resident-host-fixture';
const key = 'isolated-resident-fixture-account';
const plugins = [
  { id: 'bilibili-video-research', consumer: 'bvr', capability: 'model.text', model: 'step-3.7-flash' },
  { id: 'dfsc-stepaudio', consumer: 'stepaudio', capability: 'model.tts', model: 'stepaudio-2.5-tts' },
];
const [bvr, audio] = plugins;
const sessions = ['a', 'b'].map(tag => ({
  id: `resident-broker-${tag}`, history: `Saved resident broker history ${tag}`,
  prompt: `Offline resident chat ${tag}`, reply: `Offline resident reply ${tag}`,
}));
const [a, b] = sessions;
const transcript = session => join(root, 'sessions', `${session.id}.jsonl`);
const proxy = join(desktop, 'tests/fixtures/host-sdk-proxy.mjs');
const sample = resolve('../examples/plugins/sdk-host-starter/plugins/dfsc-host-example');
const jobs = new Set(), generations = new Map();
const providerErrors = [], pageErrors = [], textCalls = [], chatCalls = [];
let phase = 'preparing disposable fixtures', app, page, server, held, sequence = 0;
let releaseInitializePath;
const progress = value => { phase = value; console.log(`[resident-plugin-host] ${value}`); };
const readJson = async file => {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return undefined;
    throw error;
  }
};
const waitFor = async (label, check, timeout = 30000) => {
  const deadline = performance.now() + timeout;
  do {
    assert.deepEqual(providerErrors, []);
    const found = await check();
    if (found) return found;
    await delay(40);
  } while (performance.now() < deadline);
  assert.fail(`Timed out waiting for ${label}`);
};
const snapshot = () => page.evaluate(() => window.desktop.snapshot());
const hostSettings = plugin => page.evaluate(async id => {
  const ref = (await window.desktop.capabilityCatalog()).plugins.find(item => item.id === id)?.package?.ref;
  if (!ref) throw new Error('Installed fixture package reference unavailable');
  return { ref, settings: await window.desktop.pluginHostSettings({ ref }) };
}, plugin.id);
const settings = async plugin => (await hostSettings(plugin)).settings;
const execute = promisify(execFile);
const ps = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const procOptions = { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 };
const validPid = value => Number.isSafeInteger(value) && value > 0 && value !== process.pid;
const alive = pid => {
  assert.ok(validPid(pid), 'Invalid owned fixture PID');
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
};
const capture = async (session, plugin, previousLaunch) => {
  const target = join(signals, session.id, plugin.id);
  const record = await waitFor(`${session.id}:${plugin.consumer} MCP process`, async () => {
    const value = await readJson(join(target, 'ready.json'));
    return value && value.launchId !== previousLaunch && value;
  });
  assert.match(record.launchId, /^[a-z0-9_-]+$/i);
  assert.ok(validPid(record.pid) && validPid(record.sdkPid) && record.pid !== record.sdkPid);
  return { ...record, data: join(target, record.launchId) };
};
const ask = async (record, name, args) => {
  const wanted = ++sequence;
  await writeFile(join(record.data, 'command.json'), JSON.stringify({ name, arguments: args, sequence: wanted }));
  return () => waitFor(`MCP result ${wanted}`, () => readJson(join(record.data, `result-${wanted}.json`)));
};
const authDialog = () => page.getByRole('dialog', { name: '\u5141\u8bb8\u63d2\u4ef6\u4f7f\u7528\u5df2\u9009\u989d\u5ea6\u8d26\u6237\uff1f', exact: true });
const approve = () => authDialog().getByRole('button', { name: '\u786e\u8ba4', exact: true }).click();
const restart = id => restartIdleSessionFixture(page, id, 60000);

const creation = "@{n='Started';e={$_.CreationDate.ToUniversalTime().Ticks.ToString()}}";
async function waitForExit(label, records) {
  // A replacement MCP process can reuse an old Windows PID before we observe shutdown.
  const expected = records.flatMap(record => {
    const children = generations.get(record);
    assert.ok(children, 'Missing verified MCP generation');
    return children;
  });
  let remaining = expected;
  try {
    await waitFor(label, async () => {
      const active = remaining.filter(child => alive(child.pid));
      if (!active.length) return true;
      const filter = active.map(child => `ProcessId = ${child.pid}`).join(' OR ');
      const { stdout } = await execute(ps, ['-NoProfile', '-NonInteractive', '-Command', [
        "$ErrorActionPreference = 'Stop'",
        `Get-CimInstance Win32_Process -Filter '${filter}' -Property ProcessId,CreationDate |`,
        `  Select-Object ProcessId,${creation} | ConvertTo-Json -Compress`,
      ].join('\n')], procOptions);
      const rows = stdout.trim() ? [JSON.parse(stdout)].flat() : [];
      for (const row of rows) assert.match(row.Started, /^\d+$/);
      remaining = active.filter(child => rows.some(row => row.ProcessId === child.pid && row.Started === child.started));
      return remaining.length === 0;
    });
  } catch (error) {
    console.error('Remaining MCP process identities:', remaining);
    throw error;
  }
}

async function executionRoutes(owner, records) {
  assert.ok(validPid(owner) && records.every(item => validPid(item.pid) && validPid(item.sdkPid)));
  // Collect command lines only from the fixture's verified Electron descendants.
  const { stdout } = await execute(ps, ['-NoProfile', '-NonInteractive', '-Command', [
    "$ErrorActionPreference = 'Stop'",
    `$roots = @(${records.flatMap(item => [item.pid, item.sdkPid]).join(',')}); $owner = ${owner}`,
    '$parents = @{}; $selected = @{}',
    'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId | ForEach-Object {',
    '  $parents[[int]$_.ProcessId] = [int]$_.ParentProcessId',
    '}',
    'foreach ($root in $roots) {',
    '  $id = $root',
    '  for ($i = 0; $i -lt 12 -and $parents.ContainsKey($id) -and $id -ne $owner; $i++) {',
    '    $selected[$id] = $true; $id = $parents[$id]',
    '  }',
    '  if ($id -ne $owner) { throw "Fixture process is not owned by this Electron instance" }',
    '}',
    '$filter = ($selected.Keys | ForEach-Object { "ProcessId = $_" }) -join " OR "',
    'Get-CimInstance Win32_Process -Filter $filter -Property ProcessId,ParentProcessId,ExecutablePath,CommandLine,CreationDate |',
    `  Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine,${creation} | ConvertTo-Json -Compress`,
  ].join('\n')], procOptions);
  const rows = new Map([JSON.parse(stdout)].flat().map(row => [row.ProcessId, row]));
  return Promise.all(records.map(async record => {
    const { pid, sdkPid } = record;
    assert.equal(rows.get(sdkPid)?.ParentProcessId, pid);
    const children = [pid, sdkPid].map(pid => {
      const started = rows.get(pid)?.Started;
      assert.match(started, /^\d+$/);
      return { pid, started };
    });
    if (generations.has(record)) assert.deepEqual(children, generations.get(record), 'Peer MCP generation changed');
    else generations.set(record, children);
    const launcher = rows.get(rows.get(pid)?.ParentProcessId);
    if (legacyControl) {
      assert.ok(launcher?.ExecutablePath, 'Missing dedicated CLI');
      assert.equal(relative(node, await realpath(launcher.ExecutablePath)), '');
      assert.match(launcher.CommandLine, /(?:^|\s)"?--mode"?\s+"?rpc"?(?=\s|$)/);
      assert.doesNotMatch([rows.get(pid)?.CommandLine, launcher.CommandLine].join('\n'),
        /dfsc-launch-v1|DFSC_LAUNCH_CONTEXT|isolated-resident-fixture-account/);
      return { hostPid: launcher.ProcessId, pid, sdkPid };
    }
    const host = rows.get(launcher?.ParentProcessId);
    assert.ok(launcher?.ExecutablePath && host?.ExecutablePath, 'MCP must spawn through its lane Job launcher');
    assert.equal(relative(helper, await realpath(launcher.ExecutablePath)), '', 'MCP was not Job-owned');
    assert.equal(relative(node, await realpath(host.ExecutablePath)), '', 'MCP was not owned by the packaged Step Runtime');
    assert.match(host.CommandLine, /(?:^|\s)"?--desktop-resident-stdio"?(?=\s|$)/, 'MCP fell back to dedicated CLI');
    assert.doesNotMatch([rows.get(pid)?.CommandLine, launcher.CommandLine, host.CommandLine].join('\n'),
      /dfsc-launch-v1|DFSC_LAUNCH_CONTEXT|isolated-resident-fixture-account/, 'Private context cannot enter argv');
    const job = launcher.CommandLine?.match(/(?:^|\s)"?launch"?\s+"?(Local\\DFSC-[a-f0-9-]{36})(?="|\s)/)?.[1];
    assert.ok(job, 'No generation Job found');
    await execute(helper, ['members', job, String(pid), String(sdkPid)], procOptions);
    jobs.add(job);
    return { hostPid: host.ProcessId, job, pid, sdkPid };
  }));
}

async function disappeared(job) {
  try { await execute(helper, ['verify-empty', job], procOptions); return false; }
  catch (error) {
    if (error.code === 2) return true;
    if (error.code === 1) return false;
    throw error;
  }
}

async function open(session, observe = () => {}) {
  const sidebar = page.locator('.window-sidebar-toggle');
  if (await sidebar.getAttribute('aria-expanded') === 'false') await sidebar.click();
  const row = page.locator(`.session-row[data-reorder-id="${session.id}"] > button`).first();
  await row.waitFor();
  const clicked = Date.now();
  await row.click();
  await page.locator('#conversation-scroll').getByText(session.history, { exact: true }).waitFor();
  const historyVisibleMs = Date.now() - clicked;
  observe('history visible');
  await row.and(page.locator('[aria-current="page"]')).waitFor();
  const state = await waitForSessionFixtureSnapshot(page,
    value => value.status === 'connected' && value.state?.sessionId === session.id, `${session.id} Runtime`);
  const runtimeBoundMs = Date.now() - clicked;
  observe('Runtime bound');
  return { runtimeId: state.runtimeId, clicked, historyVisibleMs, runtimeBoundMs };
}

async function settle(session, { runtimeId, clicked, historyVisibleMs, runtimeBoundMs }, sendPrompt, observe = () => {}) {
  if (sendPrompt) await page.locator('.composer > .composer-input').fill(session.prompt);
  await waitForSessionFixtureTools(page, runtimeId);
  const ready = await snapshot();
  assert.deepEqual(ready.state.desktopStartup.tools.filter(tool => tool.hosted)
    .map(tool => [tool.name, tool.status]).sort(), plugins.map(plugin => [`${plugin.id}__${plugin.consumer}`, 'connected']).sort());
  const executionReadyMs = Date.now() - clicked;
  observe('own tools connected');
  if (!sendPrompt) return { runtimeId, historyVisibleMs, runtimeBoundMs, executionReadyMs };
  const send = page.locator('.composer-action-button[data-action="send"]:enabled');
  await send.waitFor();
  observe('Send enabled');
  const sending = Date.now();
  await send.click();
  const replied = await waitForSessionFixtureSnapshot(page, value => {
    assert.equal(value.runtimeId, runtimeId);
    return !value.state?.isStreaming && value.messages.some(message => message.role === 'assistant'
      && message.content?.some(block => block.type === 'text' && block.text === session.reply));
  }, `${session.id} first fixture reply`);
  const accepted = replied.state.desktopStartup.firstPromptAcceptedAt;
  assert.ok(Number.isSafeInteger(accepted) && accepted >= sending, 'Native prompt admission was not observed');
  observe('native prompt accepted and loopback reply complete');
  return { runtimeId, historyVisibleMs, runtimeBoundMs, executionReadyMs,
    sendButtonEnabledMs: sending - clicked, sendClickToNativeAcceptanceMs: accepted - sending,
    clickToNativeAcceptanceMs: accepted - clicked };
}

const select = async (session, sendPrompt = false) => settle(session, await open(session), sendPrompt);

async function releaseInitialize() {
  if (!releaseInitializePath) return;
  await writeFile(releaseInitializePath, '');
  releaseInitializePath = undefined;
}

async function selectWithPeerHandshakeHeld() {
  progress('holding A SDK initialize while the other saved conversation is still cold');
  const openedA = await open(a);
  const record = await capture(a, bvr);
  releaseInitializePath = join(record.data, 'initialize-release');
  const marker = await waitFor('A SDK produced an initialize response not yet forwarded',
    () => readJson(join(record.data, 'initialize-held.json')));
  assert.equal(marker.launchId, record.launchId);
  // Bound the negative control before the production 30s start RPC can time out.
  // The assertion is progress before release, not a speed target for healthy switching.
  const deadline = openedA.clicked + 25000;
  const timer = new AbortController();
  let observation = 'no B history yet';
  const observe = value => {
    assert.ok(Date.now() < deadline, `B could not send while A SDK initialize was held; last observed: ${observation}`);
    observation = value;
  };
  const assertAStillConnecting = value => {
    assert.equal(value.runtimeId, openedA.runtimeId);
    assert.equal(value.state?.sessionId, a.id);
    assert.equal(value.state?.desktopStartup?.tools.find(tool =>
      tool.name === `${bvr.id}__${bvr.consumer}`)?.status, 'connecting');
    assert.ok(alive(record.pid) && alive(record.sdkPid), 'Held A generation exited before the peer completed');
  };
  let initialB;
  try {
    initialB = await Promise.race([
      (async () => {
        const beforeB = await snapshot();
        assertAStillConnecting(beforeB);
        assert.ok(!beforeB.runtimes?.some(runtime => runtime.sessionId === b.id), 'B must start cold');
        assert.deepEqual(chatCalls, []);
        observe('B confirmed cold; no history yet');
        const openedB = await open(b, observe);
        const readyB = await settle(b, openedB, true, observe);
        assert.deepEqual(chatCalls, [b.id], 'B should send exactly once before A is released');
        await open(a, stage => observe(`B sent, returning to A (${stage})`));
        assertAStillConnecting(await snapshot());
        return readyB;
      })(),
      delay(Math.max(0, deadline - Date.now()), undefined, { signal: timer.signal }).then(() =>
        assert.fail(`B could not finish independently while A SDK initialize was held; last observed: ${observation}`)),
    ]);
  } finally { timer.abort(); }
  progress('releasing A and verifying that its original Runtime connects and sends');
  await releaseInitialize();
  const initialA = await settle(a, openedA, true);
  assert.equal((await capture(a, bvr)).launchId, record.launchId, 'A must recover without replacing the held generation');
  return { initialA, initialB };
}

try {
  const home = join(profile, 'home');
  await Promise.all([join(root, 'sessions'), join(root, 'plugins'), dirname(bvrConfig), bvrRuntime,
    workspace, join(market, '.step-plugin'), join(home, 'AppData/Local'), join(home, 'AppData/Roaming'), join(profile, 'temp')]
    .map(path => mkdir(path, { recursive: true })));
  const execution = legacyControl ? 'legacy' : 'resident';
  await writeFile(join(profile, 'runtime-execution.json'), JSON.stringify({ mode: execution }));
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({
    language: 'zh', theme: 'light', workspace, workspaces: [workspace], autoCheckUpdates: false,
    network: { mode: 'direct', proxyUrl: '' },
  }));
  await writeFile(join(root, 'config.toml'), [
    'defaultProvider = "step"', 'defaultModel = "step-3.7-flash"', '[telemetry]', 'enabled = false',
    '[mcp_servers.steppage__steppage]', 'enabled = false', '',
  ].join('\n'));
  await writeFile(join(root, 'plugins/.stepcode-preinstalled'), '["steppage"]');
  const dailyBvr = { schemaVersion: 2, mode: 'dfsc', hostAccess: 'confirm', runtimeDirectory: bvrRuntime, envFile: bvrEnv };
  await writeFile(bvrConfig, JSON.stringify(dailyBvr));
  await writeFile(bvrEnv, 'CODEX_VIDEO_PROVIDER=stepfun\nBILIBILI_PREFER_CAPTIONS=true\n');
  for (const [index, session] of sessions.entries()) {
    const timestamp = new Date(Date.now() - (2 - index) * 1000).toISOString();
    await writeFile(transcript(session), [
      { type: 'session', version: 3, id: session.id, cwd: workspace, timestamp },
      { type: 'message', id: 'user-1', parentId: null, timestamp,
        message: { role: 'user', content: session.history, timestamp: Date.parse(timestamp) } },
      { type: 'session_info', id: 'name-1', parentId: 'user-1', timestamp, name: session.id },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
  }
  await writeFile(join(market, '.step-plugin/marketplace.json'), JSON.stringify({
    name: marketplace, plugins: plugins.map(plugin => ({ name: plugin.id, source: `./${plugin.id}` })),
  }));
  for (const plugin of plugins) {
    const directory = join(market, plugin.id);
    await cp(sample, directory, { recursive: true });
    const pluginManifest = await readJson(join(directory, 'step.plugin.json'));
    await writeFile(join(directory, 'step.plugin.json'), JSON.stringify({
      ...pluginManifest, id: plugin.id, name: `Offline fixture ${plugin.id}`,
      mcpServers: { [plugin.consumer]: { command: node, args: [proxy, 'dist/server.mjs'],
        env: { DFSC_TEST_SIGNAL_ROOT: signals, DFSC_TEST_RETAIN_LAUNCH: '1',
          ...(!legacyControl && plugin === bvr ? { DFSC_TEST_HOLD_INITIALIZE_SESSION: a.id } : {}) } } },
    }));
    await writeFile(join(directory, 'dfsc.host.json'), JSON.stringify({
      schemaVersion: 1, hostApiVersion: 1, consumer: { kind: 'mcp-stdio', server: plugin.consumer },
      capabilities: [plugin.capability],
    }));
    const entry = join(directory, 'dist/server.mjs');
    const bundled = await readFile(entry, 'utf8');
    const sampleIdentity = 'pluginId: "dfsc-host-example", consumer: "example"';
    assert.ok(bundled.includes(sampleIdentity), 'SDK sample fixture identity changed');
    await writeFile(entry, bundled.replace(sampleIdentity, `pluginId: "${plugin.id}", consumer: "${plugin.consumer}"`));
  }

  server = createServer(async (request, response) => {
    try {
      const url = new URL(new URL(request.url, 'http://fixture').searchParams.get('url'));
      assert.equal(url.hostname, 'api.stepfun.com');
      assert.equal(request.headers.authorization, `Bearer ${key}`);
      response.setHeader('content-type', 'application/json');
      if (url.pathname.endsWith('/models')) {
        response.end(JSON.stringify({ data: [{ id: 'step-3.7-flash', name: 'Offline fixture model', context_window: 256000 }] }));
      } else if (url.pathname.includes('/models/')) {
        response.end(JSON.stringify({ id: 'step-3.7-flash', enable_reason: false, reasoning_effort_support_list: ['off'] }));
      } else if (url.pathname.endsWith('/accounts')) {
        response.end(JSON.stringify({ object: 'account', type: 'prepaid', balance: 12 }));
      } else {
        assert.equal(url.pathname, '/v1/chat/completions');
        let raw = '';
        for await (const chunk of request) { raw += chunk; assert.ok(raw.length < 512 * 1024); }
        const body = JSON.parse(raw);
        assert.equal(body.model, 'step-3.7-flash');
        if (body.stream === true) {
          const users = body.messages.filter(message => message.role === 'user').map(message => JSON.stringify(message.content));
          const matches = sessions.filter(item => users.some(text => text.includes(item.prompt)));
          assert.equal(matches.length, 1, 'Expected one conversation in the chat request');
          const [session] = matches;
          assert.equal(users.filter(text => text.includes(session.prompt)).length, 1);
          assert.ok(users.some(text => text.includes(session.history)));
          assert.ok(!sessions.some(peer => peer !== session && users.some(text => text.includes(peer.history))));
          for (const plugin of plugins) assert.ok(body.tools?.some(tool => tool.function?.name.startsWith(`${plugin.id}__${plugin.consumer}__`)));
          chatCalls.push(session.id);
          response.setHeader('content-type', 'text/event-stream');
          const frame = (delta, finish_reason = null) => `data: ${JSON.stringify({
            id: `fixture-${session.id}`, object: 'chat.completion.chunk', created: 1, model: body.model,
            choices: [{ index: 0, delta, finish_reason }],
          })}\n\n`;
          response.end(frame({ role: 'assistant', content: session.reply }) + frame({}, 'stop') + 'data: [DONE]\n\n');
        } else {
          assert.equal(body.messages[0].content, 'Summarize the supplied text concisely.');
          const text = body.messages.at(-1).content;
          assert.ok(['approve-a', 'approve-b', 'hold-b'].includes(text), 'Unexpected hosted fixture request');
          textCalls.push(text);
          if (text === 'hold-b') held = response;
          else response.end(JSON.stringify({ choices: [{ message: { content: `Fixture summary ${text}` } }] }));
        }
      }
    } catch (error) {
      console.error('Loopback assertion:', error.stack?.split('\n').find(line => line.includes('at Server.')));
      providerErrors.push('Unexpected isolated provider route, synthetic account, or payload');
      if (!response.headersSent) response.writeHead(500);
      response.end('{}');
    }
  });
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const preload = join(profile, 'resident-provider-loopback.cjs');
  await writeFile(preload, `
let transport = globalThis.fetch;
const routed = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname === '127.0.0.1') return transport(input, init);
  if (url.hostname !== 'api.stepfun.com') throw new Error('External fixture fetch blocked');
  return transport(${JSON.stringify(base)} + '/?url=' + encodeURIComponent(url.href), init);
};
Object.defineProperty(globalThis, 'fetch', { configurable: true, get: () => routed,
  set: value => { if (value !== routed) transport = value; } });
`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles(?:\(x86\))?|programw6432|processor_architecture|processor_architew6432)$/i.test(name)));
  Object.assign(env, {
    DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
    DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-personal-steppage.mjs'), HOME: home,
    HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1',
    LOCALAPPDATA: join(home, 'AppData/Local'), TEMP: join(profile, 'temp'), TMP: join(profile, 'temp'),
    ...(staged ? { DFSC_RESIDENT_EXECUTOR: '1' } : { APPDATA: join(home, 'AppData/Roaming') }),
  });

  progress(staged ? 'launching staged overlay' : 'launching verified-path packaged app');
  app = await launchDesktopAcceptance(electron, { executablePath, ...(staged ? { args: [desktop] } : {}), cwd: staged ? desktop : workspace, env, timeout: 60000 });
  const identity = await app.evaluate(({ app }) => ({
    pid: process.pid, exe: process.execPath, appPath: app.getAppPath(), packaged: app.isPackaged, profile: app.getPath('userData'),
  }));
  assert.equal(identity.packaged, !staged);
  assert.equal(relative(executablePath, await realpath(identity.exe)), '');
  assert.equal(relative(profile, await realpath(identity.profile)), '', 'Profile must be the disposable test profile');
  if (!staged) assert.equal(relative(join(resources, 'app.asar'), await realpath(identity.appPath)), '');
  await app.evaluate(installRuntimeFixturePreload, { preload });
  await app.evaluate(({ BrowserWindow, net }, base) => {
    const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('index.html'));
    if (window) { window.setOpacity(0); window.setIgnoreMouseEvents(true); if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') window.showInactive(); }
    net.fetch = (input, init) => {
      const url = new URL(String(input));
      if (url.hostname !== 'api.stepfun.com') throw new Error('External fixture net.fetch blocked');
      return fetch(base + '/?url=' + encodeURIComponent(url.href), init);
    };
  }, base);
  page = await app.firstWindow({ timeout: 60000 });
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.waitForFunction(() => Boolean(window.desktop));
  const before = await snapshot();
  if (!staged) assert.deepEqual(before.runtimeExecution, { available: true, active: execution, desired: execution });
  for (const session of sessions) assert.equal(before.sessions.find(item => item.id === session.id)?.cwd, workspace);
  await page.evaluate(key => window.desktop.login('platform_cn', key), key);
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  progress('installing two SDK fixture packages through the local Marketplace');
  await page.evaluate(source => window.desktop.capabilityMutate({ action: 'marketplace-add', source }), market);
  for (const plugin of plugins) {
    await page.evaluate(({ marketplace, name }) => window.desktop.capabilityMutate({ action: 'plugin-install', marketplace, name }),
      { marketplace, name: plugin.id });
    const { ref, settings: initial } = await hostSettings(plugin);
    assert.ok(initial.account?.ticket);
    await page.evaluate(input => window.desktop.pluginSaveHostSettings(input), {
      ref, revision: initial.revision, mode: 'account', accountTicket: initial.account.ticket,
      models: { [plugin.capability]: plugin.model },
    });
  }
  await page.reload();
  await page.waitForFunction(() => Boolean(window.desktop));
  progress('opening two saved conversations and sending their first ordinary messages');
  const { initialA, initialB } = legacyControl
    ? { initialA: await select(a, true), initialB: await select(b, true) }
    : await selectWithPeerHandshakeHeld();
  assert.notEqual(initialA.runtimeId, initialB.runtimeId);
  const aRecords = await Promise.all(plugins.map(plugin => capture(a, plugin)));
  const bRecords = await Promise.all(plugins.map(plugin => capture(b, plugin)));
  const [aBvr, aAudio, bBvr, bAudio] = await executionRoutes(identity.pid, [...aRecords, ...bRecords]);
  assert.equal(aBvr.hostPid, aAudio.hostPid);
  assert.equal(bBvr.hostPid, bAudio.hostPid);
  if (legacyControl) assert.notEqual(aBvr.hostPid, bBvr.hostPid);
  else {
    assert.equal(aBvr.hostPid, bBvr.hostPid);
    assert.equal(aBvr.job, aAudio.job);
    assert.equal(bBvr.job, bAudio.job);
    assert.notEqual(aBvr.job, bBvr.job);
  }
  assert.deepEqual(chatCalls, legacyControl ? [a.id, b.id] : [b.id, a.id]);
  assert.deepEqual(textCalls, [], 'Tool discovery and chat must not spend a plugin approval');
  const speech = await (await ask(bRecords[1], 'host_context', {}))();
  assert.match(JSON.stringify(speech), /model\.tts/);
  assert.match(JSON.stringify(speech), /stepaudio-2\.5-tts/);

  const allowText = async (record, text) => {
    const before = textCalls.length;
    const result = await ask(record, 'summarize_text', { text });
    await authDialog().waitFor();
    assert.equal(textCalls.length, before, 'A separate launch must receive its own confirmation');
    await approve();
    assert.match(JSON.stringify(await result()), new RegExp(`Fixture summary ${text}`));
  };
  progress('approving two distinct launches');
  if (!legacyControl) assert.equal((await select(b)).runtimeId, initialB.runtimeId);
  await allowText(bRecords[0], 'approve-b');
  assert.equal((await select(a)).runtimeId, initialA.runtimeId);
  await allowText(aRecords[0], 'approve-a');
  const warmB = await select(b);
  assert.equal(warmB.runtimeId, initialB.runtimeId);
  const heldResult = await ask(bRecords[0], 'summarize_text', { text: 'hold-b' });
  await waitFor('approved B provider call', () => held);
  const revoked = await readJson(join(aRecords[0].data, 'test-launch.json'));
  assert.equal(revoked.sessionId, a.id);
  assert.match(revoked.broker.origin, /^http:\/\/127\.0\.0\.1:\d+$/);

  progress('restarting only A while the approved B invocation remains in progress');
  assert.equal((await select(a)).runtimeId, initialA.runtimeId);
  await restart(initialA.runtimeId);
  const replacedA = await select(a);
  assert.notEqual(replacedA.runtimeId, initialA.runtimeId);
  const replacement = await Promise.all(plugins.map((plugin, index) => capture(a, plugin, aRecords[index].launchId)));
  const [replacementBvr, replacementAudio, survivingBvr, survivingAudio] =
    await executionRoutes(identity.pid, [...replacement, ...bRecords]);
  assert.equal(replacementBvr.hostPid, replacementAudio.hostPid);
  if (legacyControl) assert.notEqual(replacementBvr.hostPid, aBvr.hostPid);
  else {
    assert.equal(replacementBvr.hostPid, aBvr.hostPid);
    assert.equal(replacementBvr.job, replacementAudio.job);
    assert.notEqual(replacementBvr.job, aBvr.job);
  }
  assert.deepEqual(survivingBvr, bBvr);
  assert.deepEqual(survivingAudio, bAudio);
  await waitForExit('A original MCP children to exit', aRecords);
  if (legacyControl) await waitFor('A original dedicated CLI to exit', () => !alive(aBvr.hostPid));
  else await waitFor('A original Job to retire', () => disappeared(aBvr.job));
  assert.equal(held.destroyed, false, 'Restarting A interrupted the still-running B request');
  const stale = await fetch(`${revoked.broker.origin}/v1/context`, { method: 'POST', redirect: 'error',
    headers: { authorization: `Bearer ${revoked.broker.token}`, 'content-type': 'application/json' },
    body: '{}', signal: AbortSignal.timeout(10000) });
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { version: 1, error: { code: 'STALE_CONTEXT' } });
  assert.equal((await settings(bvr)).runtime.capabilities[0].authorization, 'required');
  held.end(JSON.stringify({ choices: [{ message: { content: 'Fixture summary hold-b' } }] }));
  assert.match(JSON.stringify(await heldResult()), /Fixture summary hold-b/);
  assert.equal((await select(b)).runtimeId, initialB.runtimeId);
  assert.equal((await settings(bvr)).runtime.capabilities[0].authorization, 'approved');
  assert.deepEqual(textCalls, ['approve-b', 'approve-a', 'hold-b']);
  assert.deepEqual(await readJson(bvrConfig), dailyBvr, 'Generic BVR support must not rewrite the old preference');
  assert.deepEqual(providerErrors, []);
  assert.deepEqual(pageErrors, []);
  assert.doesNotMatch(JSON.stringify([await snapshot(), await settings(bvr), await settings(audio)]),
    /isolated-resident-fixture-account|DFSC_LAUNCH_CONTEXT|dfsc-launch-v1|executionHash|declarationHash/);

  progress('checking shutdown and writing evidence');
  await closeDesktopFixtureAndWait(app);
  app = undefined;
  await waitForExit('all fixture MCP children to exit', [...generations.keys()]);
  await Promise.all([...jobs].map(job => waitFor('fixture Jobs to retire', () => disappeared(job))));
  await writeFile(join(evidence, legacyControl ? 'legacy-plugin-host-control.json' : 'resident-plugin-host.json'), JSON.stringify({
    status: 'passed', execution: legacyControl ? 'dedicated CLI control' : 'resident (Job-owned)', packaged: !staged, executablePath,
    ...(!staged ? { asarSha256: createHash('sha256').update(await readFile(join(resources, 'app.asar'))).digest('hex') } : {}),
    profile: 'disposable', provider: 'offline-loopback-only', fixtures: 'Marketplace-installed SDK text and speech-context fixtures, not released BVR or StepAudio packages',
    legacyBvrPreference: { schemaVersion: 2, mode: 'dfsc', hostAccess: 'confirm', unchanged: true },
    sessions: [{ id: a.id, before: initialA, after: replacedA, intentionallyHeldInitialize: !legacyControl },
      { id: b.id, before: initialB, warm: warmB }],
    routes: { aBvr, aAudio, bBvr, bAudio, replacementBvr, replacementAudio },
    ...(legacyControl ? {} : { peerSentBeforeInitializeRelease: true, heldGenerationRecovered: true }),
    separateApprovals: true, staleLeaseRejected: true, peerRequestSurvived: true, jobsRetired: !legacyControl,
  }, null, 2) + '\n', { flag: 'wx' });
} catch (error) {
  console.error(`Resident Broker fixture failed during ${phase}`);
  if (page && !page.isClosed()) await page.screenshot({ path: join(evidence, 'failure.png'), timeout: 5000 }).catch(() => {});
  throw error;
} finally {
  if (held && !held.writableEnded) held.end('{}');
  try {
    try { await releaseInitialize(); }
    finally { if (app) await closeDesktopFixtureAndWait(app); }
    await removeTestProfile(profile);
  } catch (error) {
    retainTestProfile(profile);
    throw error;
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }
}
