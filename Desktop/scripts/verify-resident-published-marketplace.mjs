import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';
import { packageFingerprint, readReceipts } from '../electron/plugin-files.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { installRuntimeFixturePreload } from './runtime-transport-fixture.mjs';
import { waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';

const legacy = process.argv[2] === '--legacy-control';
assert.equal(process.platform, 'win32', 'Windows process and Job membership checks are required');
assert.equal(process.argv.length, legacy ? 3 : 2, 'Optional argument: --legacy-control');
const absoluteEnv = name => {
  const path = process.env[name];
  assert.ok(path && isAbsolute(path), `Set ${name} to an absolute path`);
  return path;
};
const executablePath = await realpath(absoluteEnv('DESKTOP_VERIFY_EXE'));
const market = await realpath(absoluteEnv('DESKTOP_VERIFY_MARKET'));
const bvrRuntime = await realpath(absoluteEnv('DESKTOP_VERIFY_BVR_RUNTIME'));
const output = absoluteEnv('DESKTOP_VERIFY_OUTPUT');
const resources = join(dirname(executablePath), 'resources');
const node = await realpath(join(resources, 'runtime/node/node.exe'));
const helper = await realpath(join(resources, 'runtime/windows-resident-job.exe'));
const legacySupervisor = join(resources, 'runtime/windows-runtime-job.ps1');
const ps = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const execute = promisify(execFile);
const procOptions = { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 };
const sha256 = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const marketplace = 'dfsc-community';
const marketCommit = '650ad27ccb21105e6937e95f2c6abc8fbd669eed';
const bvrEntry = 'src/index.ts';
const bvrSource = {
  commit: '3624427c4c9da65dc634cba1a65ff021d11194d2',
  entrySha256: 'f2bbe098340fb76f6778a72e41581160b215f9ed5a87fe663e1c9196b50bf2f1',
  lockSha256: 'c48ebb0b0567a5968529bc5b5fe5a0b4d6844496f7d703e6f7c9e0c4c92e4d03',
};
const plugins = [
  { id: 'bilibili-video-research', consumer: 'bvr', version: '0.2.0', entry: 'server/start.mjs',
    fingerprint: '9070860058369ea50efc5fb3216b30106cc97195c1cc52974afd0e88d9b54d7c',
    models: { 'model.text': 'step-3.7-flash' },
    tools: ['analyze_bilibili_video', 'analyze_video', 'inspect_video_window'] },
  { id: 'dfsc-stepaudio', consumer: 'stepaudio', version: '0.4.0', entry: 'dist/index.mjs',
    fingerprint: 'db4ca9de39c54f4242f359188000f74567b56e5f9b53a27faf6c5ca077184fc6',
    models: { 'model.tts': 'stepaudio-2.5-tts' }, tools: ['clone_voice', 'list_voices', 'text_to_speech'] },
].map(plugin => ({ ...plugin, name: `${plugin.id}__${plugin.consumer}` }));
const manifest = join(market, '.step-plugin/marketplace.json');
const marketplaceSha256 = await sha256(manifest);
assert.equal(marketplaceSha256, '0fad0253714321987881cad911d138f3fcdffa696e2d7da71ae677770f06830c');
assert.equal((await readJson(manifest)).name, marketplace);
for (const plugin of plugins) {
  const source = join(market, 'plugins', plugin.id);
  assert.equal(await packageFingerprint(source), plugin.fingerprint, `Unexpected published payload: ${plugin.id}`);
  const declaration = await readJson(join(source, 'step.plugin.json'));
  assert.equal(declaration.version, plugin.version);
  assert.deepEqual(declaration.mcpServers[plugin.consumer].args, [plugin.entry]);
}
assert.equal(await sha256(join(bvrRuntime, bvrEntry)), bvrSource.entrySha256);
assert.equal(await sha256(join(bvrRuntime, 'package-lock.json')), bvrSource.lockSha256);
assert.equal((await readJson(join(bvrRuntime, 'package.json'))).dfscHostApiVersion, 1);
const git = options => execute('git', ['-C', bvrRuntime, ...options], procOptions).then(result => result.stdout.trim());
assert.equal(await git(['rev-parse', 'HEAD']), bvrSource.commit);
assert.equal(await git(['status', '--porcelain', '--untracked-files=no']), '', 'BVR source must match the pinned commit');
const nodeVersion = (await execute(node, ['--version'], procOptions)).stdout.trim();
assert.ok(Number(nodeVersion.split('.')[0].slice(1)) >= 24, 'Published BVR requires Node 24+');

await mkdir(output);
const scratch = await realpath(await mkdtemp(join(await realpath(output), 'fixture-')));
const profile = join(scratch, 'user-data'), home = join(scratch, 'home'), temp = join(scratch, 'temp');
const root = join(profile, 'step-runtime'), workspace = join(scratch, 'Published Marketplace Workspace');
const bvrConfig = join(root, 'bvr/config.json'), bvrEnv = join(root, 'bvr/fixture.env');
const oldConfig = `${JSON.stringify({ schemaVersion: 2, mode: 'dfsc', hostAccess: 'confirm', runtimeDirectory: bvrRuntime, envFile: bvrEnv })}\n`;
const oldEnv = 'CODEX_VIDEO_PROVIDER=stepfun\nBILIBILI_PREFER_CAPTIONS=true\n';
const key = 'isolated-published-marketplace-fixture';
const sessions = ['a', 'b'].map(tag => ({
  id: `published-marketplace-${tag}`, history: `Saved published Marketplace history ${tag}`,
  prompt: `Offline published Marketplace prompt ${tag}`, reply: `Offline published Marketplace reply ${tag}`,
}));
const processes = new Map(), jobs = new Set(), installed = new Map(), providerErrors = [], pageErrors = [], chats = new Map();
const report = { status: 'failed', expectedRoute: legacy ? 'dedicated-cli' : 'resident',
  executablePath, nodeVersion, marketplace: { commit: marketCommit, manifestSha256: marketplaceSha256 },
  bvrExternalRuntime: { ...bvrSource, scope: 'Node dependencies for MCP discovery; media binaries not exercised' },
  scope: 'Exact package install, startup, tool catalog and offline ordinary chat; no plugin tools, provider rights, billing or media tested',
  packages: [], sessions: [] };
let phase, launchAttempted = false, app, ownerPid, page, server, failure;
const progress = value => { phase = value; console.log(`[published-marketplace] ${value}`); };
const snapshot = () => page.evaluate(() => window.desktop.snapshot());
const jobName = command => command?.match(/(?:^|\s)"?(?:launch|hold)"?\s+"?(Local\\DFSC-[a-f0-9-]{36})(?="|\s|$)/i)?.[1];
const isPath = (actual, expected) => Boolean(actual && isAbsolute(actual) && relative(expected, actual) === '');
const hasArgument = (command, expected) => {
  const normalize = value => value.replaceAll('\\', '/').toLowerCase();
  return (command?.match(/"[^"]*"|[^\s"]+/g) ?? []).some(token => normalize(token.replace(/^"|"$/g, '')) === normalize(expected));
};
const creation = "@{n='Started';e={$_.CreationDate.ToUniversalTime().Ticks.ToString()}}";
async function queryProcesses(commands) {
  const { stdout } = await execute(ps, ['-NoProfile', '-NonInteractive', '-Command', [
    "$ErrorActionPreference = 'Stop'", ...commands,
  ].join('\n')], procOptions);
  return stdout.trim() ? [JSON.parse(stdout)].flat() : [];
}

async function ownedProcessTree() {
  const owner = ownerPid ?? app.process().pid;
  assert.ok(Number.isSafeInteger(owner) && owner > 0 && owner !== process.pid);
  // Do not read command lines belonging to another instance or the daily client.
  const rows = await queryProcesses([
    `$owner = ${owner}`, '$owned = @{$owner = $true}',
    '$rows = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId)',
    'for ($i = 0; $i -lt 16; $i++) {',
    '  $before = $owned.Count',
    '  foreach ($row in $rows) { if ($owned.ContainsKey([int]$row.ParentProcessId)) { $owned[[int]$row.ProcessId] = $true } }',
    '  if ($owned.Count -eq $before) { break }',
    '}',
    '$filter = ($owned.Keys | ForEach-Object { "ProcessId = $_" }) -join " OR "',
    'Get-CimInstance Win32_Process -Filter $filter -Property ProcessId,ParentProcessId,ExecutablePath,CommandLine,CreationDate,Name |',
    `  Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine,Name,${creation} | ConvertTo-Json -Compress`,
  ]);
  const tree = new Map(rows.map(row => [row.ProcessId, row]));
  const runtimeRoots = new Set(rows.filter(row => isPath(row.ExecutablePath, node) || isPath(row.ExecutablePath, helper)
    || isPath(row.ExecutablePath, ps) && hasArgument(row.CommandLine, legacySupervisor)).map(row => row.ProcessId));
  // Track every runtime descendant. OS-owned helpers injected into Chromium (e.g. IMEs)
  // may outlive a renderer, but are not Electron, Step or plugin process ownership.
  const inRuntimeTree = row => {
    for (let current = row, i = 0; current && i < 16; i++, current = tree.get(current.ParentProcessId)) {
      if (runtimeRoots.has(current.ProcessId)) return true;
    }
    return false;
  };
  for (const row of rows) {
    assert.ok(Number.isSafeInteger(row.ProcessId) && row.ProcessId > 0 && row.ProcessId !== process.pid);
    if (isPath(row.ExecutablePath, executablePath) || inRuntimeTree(row)) {
      assert.match(row.Started, /^\d+$/u);
      processes.set(row.ProcessId, row.Started);
    }
    const job = isPath(row.ExecutablePath, helper) && jobName(row.CommandLine);
    if (job) jobs.add(job);
  }
  return tree;
}

async function survivingProcesses() {
  const alive = [...processes.keys()].filter(pid => {
    try { process.kill(pid, 0); return true; }
    catch (error) { if (error.code === 'ESRCH') return false; throw error; }
  });
  if (!alive.length) return [];
  const rows = await queryProcesses([
    `Get-CimInstance Win32_Process -Filter '${alive.map(pid => `ProcessId = ${pid}`).join(' OR ')}' -Property ProcessId,Name,CreationDate |`,
    `  Select-Object ProcessId,Name,${creation} | ConvertTo-Json -Compress`,
  ]);
  return rows.filter(row => processes.get(row.ProcessId) === row.Started).map(row => ({ pid: row.ProcessId, name: row.Name }));
}

async function captureRoute(priorPids) {
  const rows = await ownedProcessTree();
  const newProcesses = [...rows.values()].filter(row => !priorPids.has(row.ProcessId) && isPath(row.ExecutablePath, node));
  const members = [];
  for (const plugin of plugins) {
    const entry = join(installed.get(plugin.id), plugin.entry);
    const wrappers = newProcesses.filter(row => hasArgument(row.CommandLine, entry) || hasArgument(row.CommandLine, plugin.entry));
    assert.equal(wrappers.length, 1, `Exactly one new pinned MCP wrapper is required for ${plugin.id}`);
    const wrapper = wrappers[0], parent = rows.get(wrapper.ParentProcessId);
    const runtime = legacy ? parent : rows.get(parent?.ParentProcessId);
    const job = !legacy && isPath(parent?.ExecutablePath, helper) && jobName(parent.CommandLine);
    if (!legacy) assert.ok(job, `${plugin.id} MCP was not generation Job-owned`);
    assert.ok(isPath(runtime?.ExecutablePath, node), `Missing packaged Step Runtime for ${plugin.id}`);
    assert.ok(legacy ? /(?:^|\s)"?--mode"?\s+"?rpc"?(?=\s|$)/.test(runtime.CommandLine)
      : hasArgument(runtime.CommandLine, '--desktop-resident-stdio'), `Unexpected ${plugin.id} runtime route`);
    assert.ok(![wrapper, parent, runtime].some(row => /dfsc-launch-v1|DFSC_LAUNCH_CONTEXT|isolated-published-marketplace-fixture/.test(row?.CommandLine)),
      'Private launch context must not enter argv');
    const child = plugin.consumer === 'bvr'
      ? newProcesses.find(row => row.ParentProcessId === wrapper.ProcessId && hasArgument(row.CommandLine, join(bvrRuntime, bvrEntry)))
      : undefined;
    if (plugin.consumer === 'bvr') assert.ok(child, 'The published BVR wrapper must start the pinned external runtime');
    if (job) await execute(helper, ['members', job, String(wrapper.ProcessId), ...(child ? [String(child.ProcessId)] : [])], procOptions);
    members.push({ plugin: plugin.id, hostPid: runtime.ProcessId, pid: wrapper.ProcessId,
      ...(child ? { externalRuntimePid: child.ProcessId } : {}), ...(job ? { job } : {}) });
  }
  assert.equal(new Set(members.map(item => item.hostPid)).size, 1);
  if (!legacy) assert.equal(new Set(members.map(item => item.job)).size, 1);
  return members;
}

async function openAndSend(session) {
  const sidebar = page.locator('.window-sidebar-toggle');
  if (await sidebar.getAttribute('aria-expanded') === 'false') await sidebar.click();
  const row = page.locator(`.session-row[data-reorder-id="${session.id}"] > button`).first();
  await row.waitFor();
  const clicked = Date.now();
  await row.click();
  await row.and(page.locator('[aria-current="page"]')).waitFor();
  await page.getByText(session.history, { exact: true }).waitFor();
  const historyVisibleMs = Date.now() - clicked;
  const active = await waitForSessionFixtureSnapshot(page, value => value.status === 'connected'
    && value.state?.sessionId === session.id, `${session.id} Runtime`, 60000);
  const ready = await waitForSessionFixtureTools(page, active.runtimeId, 60000);
  const startup = ready.state.desktopStartup;
  for (const plugin of plugins) {
    const tools = startup?.tools.filter(tool => tool.name === plugin.name);
    assert.equal(tools?.length, 1);
    assert.equal(tools[0].status, 'connected', plugin.name);
    assert.equal(tools[0].hosted, true, plugin.name);
    assert.equal(tools[0].toolCount, plugin.tools.length, plugin.name);
  }
  const executionReadyMs = Date.now() - clicked;
  const sending = Date.now();
  // Submit through the same guarded preload command without invoking the host IME.
  await page.evaluate(({ message, runtimeId }) => window.desktop.command('prompt', { message }, runtimeId),
    { message: session.prompt, runtimeId: active.runtimeId });
  const replied = await waitForSessionFixtureSnapshot(page, value => {
    assert.equal(value.runtimeId, active.runtimeId);
    return !value.state?.isStreaming && value.messages.some(message => message.role === 'assistant'
      && message.content?.some(block => block.type === 'text' && block.text === session.reply));
  }, `${session.id} first offline reply`, 60000);
  const accepted = replied.state.desktopStartup.firstPromptAcceptedAt;
  assert.ok(Number.isSafeInteger(accepted) && accepted >= sending);
  assert.deepEqual(providerErrors, []);
  const catalogs = chats.get(session.id);
  assert.ok(catalogs, 'The offline provider must receive this session prompt and tool catalog');
  return { id: session.id, runtimeId: active.runtimeId, historyVisibleMs, executionReadyMs,
    clickToNativeAcceptanceMs: accepted - clicked, catalogs };
}

try {
  progress('preparing disposable profile');
  report.asarSha256 = await sha256(join(resources, 'app.asar'));
  await Promise.all(['sessions', 'plugins', 'bvr'].map(part => mkdir(join(root, part), { recursive: true }))
    .concat([workspace, temp, join(home, 'AppData/Local'), join(home, 'AppData/Roaming')]
      .map(path => mkdir(path, { recursive: true }))));
  await writeFile(join(profile, 'runtime-execution.json'), '{"mode":"resident"}\n');
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({
    language: 'zh', theme: 'light', workspace, workspaces: [workspace], autoCheckUpdates: false,
    network: { mode: 'direct', proxyUrl: '' },
  }));
  await writeFile(join(root, 'config.toml'), [
    'defaultProvider = "step"', 'defaultModel = "step-3.7-flash"', '[telemetry]', 'enabled = false',
    '[mcp_servers.steppage__steppage]', 'enabled = false', '',
  ].join('\n'));
  await writeFile(join(root, 'plugins/.stepcode-preinstalled'), '["steppage"]');
  await writeFile(bvrConfig, oldConfig);
  await writeFile(bvrEnv, oldEnv);
  for (const [index, session] of sessions.entries()) {
    const timestamp = new Date(Date.now() - (2 - index) * 1000).toISOString();
    await writeFile(join(root, 'sessions', `${session.id}.jsonl`), [
      { type: 'session', version: 3, id: session.id, cwd: workspace, timestamp },
      { type: 'message', id: 'u', parentId: null, timestamp, message: { role: 'user', content: session.history, timestamp: Date.parse(timestamp) } },
      { type: 'session_info', id: 'n', parentId: 'u', timestamp, name: session.id },
    ].map(item => JSON.stringify(item)).join('\n') + '\n');
  }

  server = createServer(async (request, response) => {
    try {
      const url = new URL(new URL(request.url, 'http://fixture').searchParams.get('url'));
      assert.equal(url.hostname, 'api.stepfun.com');
      assert.equal(request.headers.authorization, `Bearer ${key}`);
      response.setHeader('content-type', 'application/json');
      if (url.pathname.endsWith('/models')) {
        response.end(JSON.stringify({ data: [{ id: 'step-3.7-flash', context_window: 256000 }] }));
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
        assert.equal(body.stream, true);
        const text = JSON.stringify(body.messages.at(-1).content);
        const session = sessions.find(item => text.includes(item.prompt));
        assert.ok(session && !chats.has(session.id), 'Unexpected or duplicate fixture chat');
        const names = body.tools.map(tool => tool.function?.name).filter(Boolean);
        const catalogs = {};
        for (const plugin of plugins) {
          const prefix = `${plugin.name}__`;
          catalogs[plugin.id] = names.filter(name => name.startsWith(prefix)).map(name => name.slice(prefix.length)).sort();
          assert.deepEqual(catalogs[plugin.id], plugin.tools);
        }
        chats.set(session.id, catalogs);
        response.setHeader('content-type', 'text/event-stream');
        const frame = (delta, finish_reason = null) => `data: ${JSON.stringify({
          id: `fixture-${session.id}`, object: 'chat.completion.chunk', created: 1, model: body.model,
          choices: [{ index: 0, delta, finish_reason }],
        })}\n\n`;
        response.end(frame({ role: 'assistant', content: session.reply }) + frame({}, 'stop') + 'data: [DONE]\n\n');
      }
    } catch {
      providerErrors.push('Unexpected fixture provider request or tool catalog');
      if (!response.headersSent) response.writeHead(500);
      response.end('{}');
    }
  });
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const preload = join(profile, 'provider-loopback.cjs');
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
    /^(pathext|windir|systemroot|systemdrive|comspec|programfiles(?:\(x86\))?|programw6432|processor_architecture|processor_architew6432)$/i.test(name)));
  Object.assign(env, {
    DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
    DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-personal-steppage.mjs'), HOME: home, USERPROFILE: home,
    APPDATA: join(home, 'AppData/Roaming'), LOCALAPPDATA: join(home, 'AppData/Local'), TEMP: temp, TMP: temp,
    PATH: [dirname(node), dirname(ps), join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')].join(';'),
  });

  progress('launching packaged app');
  app = await launchDesktopAcceptance(electron, { executablePath, cwd: workspace, env, timeout: 60000 },
    { onLaunch: () => { launchAttempted = true; } });
  const identity = await app.evaluate(({ app }) => ({
    pid: process.pid, exe: process.execPath, appPath: app.getAppPath(), packaged: app.isPackaged, profile: app.getPath('userData'),
  }));
  assert.equal(identity.packaged, true);
  assert.ok(isPath(await realpath(identity.exe), executablePath));
  assert.ok(isPath(await realpath(identity.appPath), join(resources, 'app.asar')));
  assert.ok(isPath(await realpath(identity.profile), profile), 'Disposable profile required');
  ownerPid = identity.pid;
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
  page.on('pageerror', () => pageErrors.push('Renderer error'));
  await page.waitForFunction(() => Boolean(window.desktop));
  const before = await snapshot();
  assert.deepEqual(before.runtimeExecution, { available: true, active: 'resident', desired: 'resident' });
  assert.ok(!before.runtimeId, 'Test must start without a bound session');
  for (const session of sessions) assert.equal(before.sessions.find(item => item.id === session.id)?.cwd, workspace);
  await page.evaluate(key => window.desktop.login('platform_cn', key), key);

  progress('installing and configuring pinned Marketplace packages');
  await page.evaluate(source => window.desktop.capabilityMutate({ action: 'marketplace-add', source }), market);
  const marketplaces = join(root, 'marketplaces');
  const copies = [];
  for (const entry of await readdir(marketplaces, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = join(marketplaces, entry.name);
    const hash = await sha256(join(candidate, '.step-plugin/marketplace.json')).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (hash === marketplaceSha256) copies.push(candidate);
  }
  assert.equal(copies.length, 1, 'Local Marketplace must have copied the pinned catalog into this profile');
  const [marketCopy] = copies;
  report.marketplace.copiedManifestVerified = true;
  for (const plugin of plugins) {
    assert.equal(await packageFingerprint(join(marketCopy, 'plugins', plugin.id)), plugin.fingerprint);
    await page.evaluate(({ marketplace, name }) => window.desktop.capabilityMutate({ action: 'plugin-install', marketplace, name }),
      { marketplace, name: plugin.id });
    const receipts = (await readReceipts(root)).installations.filter(receipt => receipt.id === plugin.id);
    assert.equal(receipts.length, 1);
    const [receipt] = receipts;
    assert.equal(receipt.marketplace, marketplace);
    assert.equal(receipt.state, 'installed');
    assert.equal(receipt.fingerprint, plugin.fingerprint);
    const directory = await realpath(join(root, 'plugins', receipt.folder));
    installed.set(plugin.id, directory);
    assert.equal(await packageFingerprint(directory), plugin.fingerprint);
    const settings = await page.evaluate(async id => {
      const ref = (await window.desktop.capabilityCatalog()).plugins.find(item => item.id === id)?.package?.ref;
      if (!ref) throw new Error('Recorded package reference unavailable');
      return window.desktop.pluginHostSettings({ ref });
    }, plugin.id);
    assert.ok(settings.account?.ticket, 'Synthetic account selection unavailable');
    const saved = await page.evaluate(input => window.desktop.pluginSaveHostSettings(input), {
      ref: settings.ref, revision: settings.revision, mode: 'account', accountTicket: settings.account.ticket, models: plugin.models,
    });
    assert.equal(saved.mode, 'account');
    assert.deepEqual(saved.models, plugin.models);
    report.packages.push({ id: plugin.id, version: plugin.version, fingerprint: plugin.fingerprint, installedFromVerifiedCopy: true,
      receiptVerified: true,
      launchEntrySha256: await sha256(join(directory, plugin.entry)) });
  }
  await page.reload();
  await page.waitForFunction(() => Boolean(window.desktop));
  for (const session of sessions) {
    progress(`opening cold conversation ${session.id}`);
    const priorPids = new Set((await ownedProcessTree()).keys());
    report.sessions.push(await openAndSend(session));
    report.sessions.at(-1).processes = await captureRoute(priorPids);
  }
  const [a, b] = report.sessions;
  assert.notEqual(a.runtimeId, b.runtimeId);
  if (legacy) assert.notEqual(a.processes[0].hostPid, b.processes[0].hostPid);
  else {
    assert.equal(a.processes[0].hostPid, b.processes[0].hostPid);
    assert.notEqual(a.processes[0].job, b.processes[0].job);
  }
  const current = await ownedProcessTree();
  for (const process of [...a.processes, ...b.processes]) {
    assert.ok(current.has(process.pid), 'Opening B must keep the A generation alive');
    if (process.externalRuntimePid) assert.ok(current.has(process.externalRuntimePid));
  }
  for (const plugin of plugins)
    assert.equal(await packageFingerprint(installed.get(plugin.id)), plugin.fingerprint, 'Installed bytes changed during startup');
  assert.equal(await readFile(bvrConfig, 'utf8'), oldConfig);
  assert.equal(await readFile(bvrEnv, 'utf8'), oldEnv);
  report.legacyBvrPreferenceUnchanged = true;
  assert.deepEqual(providerErrors, []);
  assert.deepEqual(pageErrors, []);
} catch (error) {
  failure = error;
  report.failedDuring = phase;
  if (page && !page.isClosed()) {
    const current = await snapshot().catch(() => undefined);
    const startup = current?.state?.desktopStartup;
    report.failedStartup = startup && { discovery: startup.discovery,
      tools: startup.tools.map(({ name, status, toolCount, hosted }) => ({ name, status, toolCount, hosted })) };
  }
} finally {
  try {
    if (app) {
      progress('proving orderly shutdown');
      try { await ownedProcessTree(); }
      finally { await closeDesktopFixtureAndWait(app); }
      const deadline = Date.now() + 30000;
      let surviving;
      do {
        surviving = await survivingProcesses();
        if (!surviving.length) break;
        await delay(250);
      } while (Date.now() < deadline);
      assert.deepEqual(surviving, [], 'Owned packaged fixture processes did not exit');
      for (const job of jobs) {
        await assert.rejects(() => execute(helper, ['verify-empty', job], procOptions),
          { code: 2 }, 'Owned generation Job did not retire');
      }
      assert.equal(await readFile(bvrConfig, 'utf8'), oldConfig);
      assert.equal(await readFile(bvrEnv, 'utf8'), oldEnv);
    } else assert.ok(!launchAttempted, 'Electron launch exit could not be certified');
    report.shutdownVerified = true;
    await removeTestProfile(scratch);
  } catch (error) {
    report.failedDuring ??= phase;
    if (Array.isArray(error.actual) && error.actual.every(item => Number.isSafeInteger(item?.pid)))
      report.survivingProcesses = error.actual;
    retainTestProfile(scratch);
    failure = failure ? new AggregateError([failure, error], 'Smoke and cleanup failed') : error;
  } finally {
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    if (!failure) report.status = 'passed';
    await writeFile(join(resolve(output), 'marketplace-smoke.json'), `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  }
}
if (failure) throw failure;
console.log(`Exact Marketplace packages passed via ${report.expectedRoute}.`);
