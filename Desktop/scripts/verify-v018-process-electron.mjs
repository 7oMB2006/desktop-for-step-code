import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { readAcceptanceRuntime } from './acceptance-runtime-pin.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';
import {
  closeDesktopFixtureAndWait, fixtureBrowserPort, releaseExitedFixtureInspector, releaseExitedFixturePipes,
} from './close-desktop-fixture.mjs';
import { waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';
import { settleLayout } from './settle-layout.mjs';

const requested = process.env.DESKTOP_VERIFY_EXE;
const verifyRestart = process.argv.slice(2).includes('--restart');
const verifyResident = process.argv.slice(2).includes('--resident');
const verifyLegacy = process.argv.slice(2).includes('--legacy');
assert.ok(!verifyResident || !verifyLegacy, 'Choose only one expected execution route');
assert.ok(requested ? isAbsolute(requested) && /\.exe$/i.test(requested) : verifyRestart,
  'Set DESKTOP_VERIFY_EXE to an unpacked Windows candidate, or opt into the source restart check with --restart');
assert.equal(process.platform, 'win32', 'This acceptance requires real Windows');
const desktop = await realpath(resolve('.'));
const executablePath = await realpath(requested ?? fileURLToPath(new URL('../node_modules/electron/dist/electron.exe', import.meta.url)));
const resources = requested ? join(dirname(executablePath), 'resources') : desktop;
const appPath = requested ? join(resources, 'app.asar') : desktop;
const node = await realpath(join(resources, 'runtime', 'node', 'node.exe'));
const residentHelper = verifyResident ? await realpath(join(resources, 'runtime', 'windows-resident-job.exe')) : undefined;
const manifest = JSON.parse(await readFile(join(resources, 'runtime', 'manifest.json'), 'utf8'));
const releasePackage = Boolean(requested && manifest.runtimeRelease === 'v030');
const packagedResident = releasePackage && verifyResident;
const dedicatedPackage = manifest.runtimeCandidate === 'v030-candidate' || releasePackage && !verifyResident;
if (packagedResident) {
  await readAcceptanceRuntime(join(resources, 'runtime'), executablePath);
  for (const capability of ['desktop-resident-executor-v1', 'desktop-personal-policy'])
    assert.ok(manifest.patches?.includes(capability), `Missing packaged ${capability}`);
  assert.equal(process.env.DESKTOP_ACCEPTANCE_MODE ?? 'background', 'background');
}
if (dedicatedPackage) {
  assert.ok(verifyLegacy && !verifyResident, 'The dedicated runtime package requires --legacy');
  assert.equal(process.env.DESKTOP_ACCEPTANCE_MODE ?? 'background', 'background');
}
const verifyShellIsolation = dedicatedPackage || (verifyResident || verifyLegacy) && manifest.patches?.includes('desktop-resident-executor-v1');
for (const file of [executablePath, requested ? appPath : join(desktop, 'dist', 'main.cjs'), node]) {
  assert.ok((await stat(file)).isFile(), `Candidate file required: ${file}`);
}

const profile = await realpath(await mkdtemp(join(tmpdir(), 'desktop-v018-process-')));
const root = join(profile, 'step-runtime');
const workspace = join(profile, 'Shared process workspace');
const home = join(profile, 'home');
const appData = join(home, 'AppData', 'Roaming');
const localAppData = join(home, 'AppData', 'Local');
const temporary = join(profile, 'temp');
for (const path of [join(root, 'sessions'), workspace, appData, localAppData, temporary]) {
  await mkdir(path, { recursive: true });
}
if (packagedResident) await writeFile(join(profile, 'runtime-execution.json'), JSON.stringify({ mode: 'resident' }));
if (verifyResident && (manifest.evaluationOnly || packagedResident)) {
  // Initial plugin provisioning requires a dedicated CLI. Exercise an already provisioned offline profile.
  await mkdir(join(root, 'plugins'));
  await writeFile(join(root, 'plugins/.stepcode-preinstalled'), '["steppage"]');
}

const fixtureName = 'v018-command-tree.cjs';
const lifetimeMs = 10 * 60 * 1000;
// Both nodes must answer a new challenge at every transition. A stale PID
// marker or a PID recycled by Windows cannot make the two nodes appear alive.
await writeFile(join(workspace, fixtureName), `
const { spawn } = require('node:child_process');
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const [token, role = 'parent'] = process.argv.slice(2);
if (!/^[0-9a-f-]{36}$/.test(token) || !['parent', 'child'].includes(role)) process.exit(2);
const expiresAt = Date.now() + ${lifetimeMs};
const child = role === 'parent'
  ? spawn(process.execPath, [__filename, token, 'child'], { stdio: 'ignore', windowsHide: true })
  : undefined;
child?.on('error', () => process.exit(3));
writeFileSync(token + '.' + role + '.json',
  JSON.stringify({ token, pid: process.pid, ppid: process.ppid, child: child?.pid, expiresAt }), { flag: 'wx' });
let lastChallenge;
setInterval(() => {
  if (existsSync(token + '.stop')) process.exit(0);
  if (Date.now() >= expiresAt) process.exit(4);
  let challenge;
  try { challenge = readFileSync(token + '.challenge', 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (challenge !== lastChallenge && /^[0-9a-f-]{36}$/.test(challenge)) {
    writeFileSync(token + '.' + role + '.' + challenge, String(process.pid), { flag: 'wx' });
    lastChallenge = challenge;
  }
}, 100);
`);

const bashQuote = value => `'${value.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`;
const trees = ['a', 'b'].map((tag, index) => {
  const token = randomUUID();
  return {
    id: `v018-process-${tag}`, token, prompt: `Start isolated process fixture ${token}`,
    callId: `v018-process-call-${tag}`, done: `Process fixture ${tag} started`, requests: 0,
    // Keep a Bash PID distinct from the Node parent and its own child.
    command: `${bashQuote(node)} ./${fixtureName} ${token} & wait`,
    timestamp: new Date(Date.now() - (2 - index) * 1000).toISOString(),
  };
});
const [a, b] = trees;
const savedPath = tree => join(root, 'sessions', `${tree.id}.jsonl`);
for (const tree of trees) {
  const { id, timestamp } = tree;
  await writeFile(savedPath(tree), [
    { type: 'session', version: 3, id, cwd: workspace, timestamp },
    { type: 'message', id: 'user-1', parentId: null, timestamp,
      message: { role: 'user', content: `Saved process fixture ${id}`, timestamp: Date.parse(timestamp) } },
    { type: 'session_info', id: 'name-1', parentId: 'user-1', timestamp, name: id },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
}
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  theme: 'dark', language: 'en', workspace, workspaces: [workspace], autoCheckUpdates: false,
  network: { mode: 'direct', proxyUrl: '' },
}));
await writeFile(join(root, 'config.toml'), [
  'defaultProvider = "fixture"', 'defaultModel = "fixture"', 'permissionPreset = "approve-for-me"',
  '[telemetry]', 'enabled = false', '[mcp_servers.steppage__steppage]', 'enabled = false', '',
].join('\n'));

const key = 'v018-loopback-fixture-only';
const text = content => typeof content === 'string' ? content
  : content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? '';
const providerErrors = [];
// Step can append a user-role runtime snapshot after the actual prompt in this non-Git workspace.
const runtimeSnapshot = /^<system-reminder>\nCurrent runtime context\. This snapshot supersedes earlier runtime-context snapshots\.\n(?:Git: the working directory is not inside a git repository\.\n)?Today's date: \d{4}-\d{2}-\d{2}\. Use this date over any earlier date in the system prompt\.\n<\/system-reminder>$/u;
const server = createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'fixture' }] }));
      return;
    }
    assert.ok(req.method === 'POST' && req.url === '/v1/chat/completions', 'Unexpected fixture endpoint');
    assert.ok(req.headers.authorization === `Bearer ${key}`, 'Only the synthetic credential may reach the provider');
    let raw = '';
    for await (const part of req) { raw += part; assert.ok(raw.length < 8 * 1024 * 1024); }
    const { messages, model, tools } = JSON.parse(raw);
    assert.equal(model, 'fixture');
    const user = messages.findLastIndex(message => message.role === 'user' && !runtimeSnapshot.test(text(message.content)));
    const tree = trees.find(candidate => candidate.prompt === text(messages[user]?.content));
    assert.ok(tree, 'Only the two explicit process fixture prompts may call the model');
    const results = messages.slice(user + 1).filter(message => message.role === 'tool');
    assert.equal(++tree.requests, results.length + 1);
    assert.ok(tree.requests <= 2, 'Only one command and one completion per fixture prompt');
    if (results.length) assert.equal(results[0].tool_call_id, tree.callId);
    else assert.ok(tools.some(tool => tool.function?.name === 'run_command'));
    const delta = results.length ? { content: tree.done } : { tool_calls: [{
      index: 0, id: tree.callId, type: 'function', function: { name: 'run_command',
        arguments: JSON.stringify({ command: tree.command, cwd: workspace, run_in_background: true }) },
    }] };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: tree.callId, object: 'chat.completion.chunk', model,
      choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason: results.length ? 'stop' : 'tool_calls' }],
    })}\n\ndata: [DONE]\n\n`);
  } catch (error) {
    providerErrors.push(error);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

// Do not inherit provider credentials, runtime or dev overrides, user config,
// proxy settings, Electron flags, or Node startup hooks from the caller.
// Leave Windows to resolve its native profile: redirecting USERPROFILE lets
// system input methods create and lock LocalLow directories in the fixture.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles(?:\(x86\))?|programw6432|processor_architecture|processor_architew6432)$/i.test(name)));
Object.assign(env, {
  DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
  HOME: home, APPDATA: appData, LOCALAPPDATA: localAppData,
  TEMP: temporary, TMP: temporary, TMPDIR: temporary,
});
if (verifyResident && !packagedResident) env.DFSC_RESIDENT_EXECUTOR = '1';
if (verifyResident || dedicatedPackage) {
  // Use the real Windows protected path for the preview profile boundary test.
  delete env.APPDATA;
}

const pidValid = pid => Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid;
const alive = pid => {
  assert.ok(pidValid(pid), 'Invalid fixture PID');
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
};
const absentOK = (error, otherwise) => {
  if (error.code === 'ENOENT') return otherwise;
  throw error;
};
const readOptional = path => readFile(path, 'utf8').catch(error => absentOK(error, ''));
const waitFor = async (label, condition, timeout = 15000) => {
  const end = Date.now() + timeout;
  do {
    const result = await condition();
    if (result) return result;
    await delay(50);
  } while (Date.now() < end);
  assert.fail(`Timed out waiting for ${label}`);
};
const bounded = async (label, promise, timeout = 30000) => {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), timeout);
    })]);
  } finally { clearTimeout(timer); }
};
const assertAlive = async tree => {
  assert.ok(tree.pids.every(alive), `${tree.id} lost an original process: ${tree.pids.join(', ')}`);
  const challenge = randomUUID();
  await writeFile(join(workspace, `${tree.token}.challenge`), challenge);
  await waitFor(`${tree.id}'s original parent and child to answer`, async () => {
    const parent = await readOptional(join(workspace, `${tree.token}.parent.${challenge}`));
    const child = await readOptional(join(workspace, `${tree.token}.child.${challenge}`));
    return parent === String(tree.pids[1]) && child === String(tree.pids[2]);
  });
  assert.ok(tree.pids.every(alive), `${tree.id} lost a process after answering`);
};
const assertDead = async tree => {
  await waitFor(`${tree.id} processes (${tree.pids.join(', ')}) to exit`, () => tree.pids.every(pid => !alive(pid)));
  assert.ok(Date.now() < tree.expiresAt, `${tree.id} must be stopped before any fixture can self-expire`);
};

async function assertExecutionRoutes(ownerPid) {
  const execute = promisify(execFile);
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const options = { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 };
  const roots = trees.map(tree => tree.pids[1]);
  assert.ok(roots.every(pidValid) && pidValid(ownerPid));
  const { stdout } = await execute(powershell, ['-NoProfile', '-NonInteractive', '-Command', [
    `$roots = @(${roots.join(',')}); $owner = ${ownerPid}`,
    '$parents = @{}; $selected = @{}',
    'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId | ForEach-Object {',
    '  $parents[[int]$_.ProcessId] = [int]$_.ParentProcessId',
    '}',
    'foreach ($root in $roots) {',
    '  $id = $root',
    '  for ($i = 0; $i -lt 16 -and $parents.ContainsKey($id) -and $id -ne $owner; $i++) {',
    '    $selected[$id] = $true; $id = $parents[$id]',
    '  }',
    '  if ($id -ne $owner) { throw "Fixture tree did not reach its Electron owner" }',
    '}',
    // The owner's presence was verified in the chain; do not collect its or unrelated command lines.
    '$filter = ($selected.Keys | ForEach-Object { "ProcessId = $_" }) -join " OR "',
    '$rows = @(Get-CimInstance Win32_Process -Filter $filter -Property ProcessId,ParentProcessId,ExecutablePath,CommandLine)',
    "if ($parents.ContainsKey($owner)) { $rows += [pscustomobject]@{ ProcessId = $owner } }",
    '@($rows | Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine) | ConvertTo-Json -Compress',
  ].join('\n')], options);
  const processes = new Map([JSON.parse(stdout)].flat().map(row => [row.ProcessId, row]));
  const ancestors = pid => {
    const results = [];
    while (processes.has(pid) && !results.some(row => row.ProcessId === pid)) {
      const row = processes.get(pid);
      results.push(row);
      if (pid === ownerPid) break;
      pid = row.ParentProcessId;
    }
    assert.equal(results.at(-1)?.ProcessId, ownerPid, 'Process must descend from this Electron instance');
    return results;
  };
  const routes = await Promise.all(trees.map(async tree => {
    const lineage = ancestors(tree.pids[1]);
    // The legacy native launcher quotes each command argument independently.
    const runtime = lineage.find(row => /(?:^|\s)(?:"?--desktop-resident-stdio"?|"?--mode"?\s+"?rpc"?)(?=\s|$)/.test(row.CommandLine ?? '')
      && row.ExecutablePath?.toLowerCase().endsWith('\\node.exe'));
    assert.ok(runtime, 'Missing Step Code execution process');
    assert.equal(relative(node, await realpath(runtime.ExecutablePath)), '');
    const resident = runtime.CommandLine.includes('--desktop-resident-stdio');
    assert.equal(resident, verifyResident, 'Unexpected execution route');
    if (!resident) return { pid: runtime.ProcessId };
    const launcher = lineage.find(row => row.ExecutablePath?.toLowerCase().endsWith('\\windows-resident-job.exe'));
    assert.ok(launcher, 'Missing native Job launcher for run_command');
    assert.equal(relative(residentHelper, await realpath(launcher.ExecutablePath)), '');
    const job = launcher.CommandLine?.match(/(?:^|\s)"?launch"?\s+"?(Local\\DFSC-[a-f0-9-]{36})(?="|\s)/)?.[1];
    assert.ok(job, 'Missing native Job for run_command');
    assert.equal(launcher.ParentProcessId, runtime.ProcessId);
    await execute(residentHelper, ['members', job, ...tree.pids.slice(1).map(String)], options);
    return { pid: runtime.ProcessId, job };
  }));
  assert.equal(routes.length, 2);
  if (verifyResident) {
    assert.equal(routes[0].pid, routes[1].pid, 'Both commands must execute through one resident host');
    assert.notEqual(routes[0].job, routes[1].job, 'The native command trees must be separately owned');
  } else assert.notEqual(routes[0].pid, routes[1].pid, 'Default Desktop must keep separate execution workers');
  console.log(`[v018-process] verified ${verifyResident ? 'resident' : 'default legacy'} execution routes`);
  return routes;
}

async function shellRegistrationFingerprint() {
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', [
    "$ErrorActionPreference = 'Stop'",
    '$programs = [Environment]::GetFolderPath([Environment+SpecialFolder]::Programs)',
    '$desktop = [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)',
    "if (!$programs -or !$desktop) { throw 'Cannot resolve the Windows shell folders' }",
    "$name = 'Desktop for Step Code.lnk'",
    '$record = [ordered]@{ programs = $null; desktop = $null; activator = $null; appId = $null; appServer = $null }',
    '$sha = [Security.Cryptography.SHA256]::Create()',
    'try {',
    "  foreach ($kind in @('programs', 'desktop')) {",
    '    $file = Join-Path (Get-Variable -Name $kind -ValueOnly) $name',
    '    if ([IO.File]::Exists($file)) {',
    '      $digest = [Convert]::ToBase64String($sha.ComputeHash([IO.File]::ReadAllBytes($file)))',
    '      $record[$kind] = @($digest, [IO.File]::GetLastWriteTimeUtc($file).Ticks)',
    '    }',
    '  }',
    '} finally { $sha.Dispose() }',
    'function Read-Activator($id) {',
    '  if ($id) {',
    "    $path = 'Software\\Classes\\CLSID\\' + ([Guid]::Parse($id)).ToString('B')",
    '    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($path)',
    '    if ($key) {',
    "      $server = $key.OpenSubKey('LocalServer32')",
    "      try { return @($id, $key.GetValue(''), $key.GetValue('CustomActivator'), $(if ($server) { $server.GetValue('') })) }",
    '      finally { if ($server) { $server.Dispose() }; $key.Dispose() }',
    '    }',
    '  }',
    '}',
    'if ($record.programs) {',
    '  $shell = New-Object -ComObject Shell.Application',
    "  $id = [string]$shell.Namespace($programs).ParseName($name).ExtendedProperty('System.AppUserModel.ToastActivatorCLSID')",
    '  $record.activator = Read-Activator $id',
    '}',
    "$app = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\Classes\\AppUserModelId\\community.stepcode.desktop')",
    'if ($app) {',
    '  try {',
    "    $id = $app.GetValue('CustomActivator')",
    "    $record.appId = @($id, $app.GetValue('DisplayName'), $app.GetValue('IconUri'), $app.GetValue('IconBackgroundColor'))",
    '    $record.appServer = Read-Activator $id',
    '  } finally { $app.Dispose() }',
    '}',
    '$record | ConvertTo-Json -Compress -Depth 5',
  ].join('\n')], { windowsHide: true, timeout: 15000, maxBuffer: 32 * 1024 });
  assert.ok(stdout.trim(), 'Expected a read-only Windows shell registration snapshot');
  return createHash('sha256').update(stdout.trim()).digest('hex');
}

let shellBefore;
async function checkShell(stage) {
  if (shellBefore) assert.equal(await shellRegistrationFingerprint(), shellBefore,
    `Production shortcuts or toast registration changed after ${stage}`);
}
let app;
let verifiedProfile = false;
let passed = false;
let phase;
const progress = label => { phase = label; console.log(`[v018-process] ${label}`); };
let releasePipes = () => {};
let releaseInspector = () => {};
try {
  shellBefore = verifyShellIsolation ? await shellRegistrationFingerprint() : undefined;
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
    api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: key,
    models: [{ id: 'fixture', name: 'Process fixture', contextWindow: 32768, maxTokens: 2048 }],
  } } }));
  progress(`launching isolated ${requested ? 'packaged' : 'source'} Electron`);
  app = await launchDesktopAcceptance(electron, { executablePath, ...(requested ? {} : { args: [desktop] }),
    cwd: requested ? workspace : desktop, env, timeout: 60000 });
  const electronProcess = app.process();
  const exit = new Promise(resolve => electronProcess.once('exit', (code, signal) => resolve({ code, signal })));
  const contextClosed = new Promise(resolve => app.context().once('close', resolve));
  const identity = await app.evaluate(({ app }) => ({
    pid: process.pid, debugPort: process.debugPort, executable: process.execPath,
    userData: app.getPath('userData'), appPath: app.getAppPath(), packaged: app.isPackaged,
  }));
  assert.equal(await realpath(identity.userData), profile, 'Electron must use the newly created profile');
  verifiedProfile = true;
  assert.equal(identity.packaged, Boolean(requested));
  assert.equal(await realpath(identity.executable), executablePath);
  assert.equal(await realpath(identity.appPath), await realpath(appPath));
  const page = await app.firstWindow({ timeout: 60000 });
  // The restart fixture tests the persistent desktop sidebar, not the responsive drawer.
  if (verifyRestart) await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForFunction(() => Boolean(window.desktop), undefined, { timeout: 60000 });
  const initial = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(initial.preferences.autoCheckUpdates, false);
  if (packagedResident) assert.equal(initial.runtimeExecution?.active, 'resident');
  for (const tree of trees) assert.equal(initial.sessions.find(session => session.id === tree.id)?.cwd, workspace);

  if ((dedicatedPackage || packagedResident) && !verifyRestart) {
    // Exercise session removal without putting fixture data in the user's Recycle Bin.
    await app.evaluate(({ shell }, expected) => {
      shell.trashItem = async file => {
        if (file !== expected) throw new Error('Unexpected session trash target');
        await process.getBuiltinModule('node:fs').promises.rename(file, `${expected}.fixture-trash`);
      };
    }, savedPath(a));
  }
  await app.evaluate(({ BrowserWindow, dialog }, verifyRestart) => {
    if (verifyRestart) {
      const window = BrowserWindow.getAllWindows()[0];
      window.setOpacity(0);
      window.setIgnoreMouseEvents(true);
      if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') window.showInactive();
    }
    const original = dialog.showMessageBox.bind(dialog);
    globalThis.v018FixtureDeleteCount = 0;
    globalThis.v018FixtureRestart = { prompts: [] };
    dialog.showMessageBox = async (...args) => {
      if (args[1]?.message === 'Background commands are still running') {
        if (args[0]?.isDestroyed?.() !== false) throw new Error('Restart confirmation requires a live owner window');
        globalThis.v018FixtureRestart.prompts.push(args[1]);
        return new Promise(resolve => {
          globalThis.v018FixtureRestart.answer = response => {
            delete globalThis.v018FixtureRestart.answer;
            resolve({ response });
          };
        });
      }
      if (args[1]?.message !== 'Move this session to the Recycle Bin?') return original(...args);
      globalThis.v018FixtureDeleteCount++;
      return { response: 1 };
    };
  }, verifyRestart);
  if (verifyShellIsolation) {
    assert.notEqual(initial.preferences.approvalNotifications, false, 'Exercise approvals with external notifications enabled');
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isFocused())),
      false, 'Exercise approvals while the preview is not in the foreground');
  }

  const opened = new Set();
  const select = async tree => {
    const started = performance.now();
    const coldNavigation = verifyRestart && !opened.has(tree.id);
    if (verifyRestart) {
      const sidebar = page.locator('.window-sidebar-toggle');
      await page.locator('.app:not(.sidebar-compact)').waitFor();
      if (await sidebar.getAttribute('aria-expanded') === 'false') await sidebar.click();
      await page.locator('.window-sidebar-toggle[aria-expanded="true"]').waitFor();
      const row = page.locator(`.session-row[data-reorder-id="${tree.id}"] > button`).first();
      await settleLayout(row);
      await row.click();
      await row.and(page.locator('[aria-current="page"]')).waitFor();
    } else await page.evaluate(id => window.desktop.navigateSession(id), tree.id);
    const selected = await (async () => {
      // The host separately allows 60s for process readiness and session restore.
      // Avoid polling full host snapshots while a cold navigation is still preparing.
      if (coldNavigation) await page.locator('.session-navigation-pending[aria-busy="true"]')
        .waitFor({ state: 'hidden', timeout: 120000 });
      return waitForSessionFixtureSnapshot(page, state =>
        state.status === 'connected' && state.state?.sessionId === tree.id, `${tree.id} selected`);
    })().catch(async error => {
      if (verifyRestart && !page.isClosed()) {
        const navigation = await page.evaluate(async targetId => {
          const status = document.querySelector('.session-reading-status')?.textContent ?? '';
          const banner = document.querySelector('.app-error-banner');
          const message = banner?.querySelector('.app-error-message')?.textContent ?? '';
          const knownErrors = [
            'Workspace operation in progress', 'Shared settings operation in progress', 'Undo in progress',
            'Session navigation was cancelled', 'Conversation state changed; try again',
            'This session history is unavailable', 'Session history identity changed',
            'Window reloaded; retry the current action', 'Runtime timed out:', 'Runtime exited',
            'Session runtime stopped during startup', 'Session operation cancelled',
          ];
          const snapshot = await window.desktop.snapshot();
          return {
            status: status.startsWith('Runtime disconnected') ? 'disconnected'
              : status.startsWith('Connecting runtime') ? 'connecting' : status ? 'other' : 'absent',
            busy: Boolean(document.querySelector('.session-navigation-pending[aria-busy="true"]')),
            history: Boolean(document.querySelector('.session-reading-preview')),
            unavailable: Boolean(document.querySelector('.session-reading-unavailable')),
            runtimeCount: snapshot.runtimes.length,
            targetPresent: snapshot.runtimes.some(runtime => runtime.sessionId === targetId),
            targetSelected: snapshot.state?.sessionId === targetId,
            error: banner?.getAttribute('data-kind') === 'workspace' ? 'workspace'
              : banner ? knownErrors.find(known => message.includes(known)) ?? 'other' : 'absent',
          };
        }, tree.id).catch(() => ({ status: 'page-unavailable' }));
        console.error('[v018-process] navigation diagnostic:', JSON.stringify({
          elapsedMs: Math.round(performance.now() - started), coldNavigation, ...navigation,
        }));
      }
      throw error;
    });
    assert.ok(selected.runtimeId);
    assert.equal(selected.runtimes.find(runtime => runtime.runtimeId === selected.runtimeId)?.cwd, workspace);
    opened.add(tree.id);
    if (coldNavigation) progress(`connected ${tree.id} in ${Math.round(performance.now() - started)}ms`);
    return selected.runtimeId;
  };
  const start = async (tree, runtimeId, otherRuntimeId) => {
    progress(`starting nested background command in ${tree.id}`);
    const ready = await waitForSessionFixtureTools(page, runtimeId);
    assert.ok(ready.state.desktopStartup?.tools.every(tool => tool.status === 'disabled') ?? true,
      'No optional MCP tools should start');
    if (verifyResident || verifyLegacy) await page.evaluate(id =>
      window.desktop.command('set_permission_preset', { preset: 'ask' }, id), runtimeId);
    await page.evaluate(({ prompt, runtimeId }) => window.desktop.command('prompt', { message: prompt }, runtimeId),
      { prompt: tree.prompt, runtimeId });
    const seen = new Set();
    const final = await waitForSessionFixtureSnapshot(page, async state => {
      if (providerErrors.length) throw providerErrors[0];
      assert.equal(state.runtimeId, runtimeId);
      for (const request of state.requests ?? []) {
        if (seen.has(request.id)) continue;
        assert.equal(request.runtimeId, runtimeId);
        assert.equal(request.method, 'confirm');
        assert.match(request.title ?? '', /^Approve run_command\b/i);
        assert.ok(request.message?.includes(tree.token), 'Do not approve any command other than this fixture');
        if (otherRuntimeId && (verifyResident || verifyLegacy)) {
          await assert.rejects(page.evaluate(({ id, runtimeId }) =>
            window.desktop.command('extension_ui_response', { id, confirmed: true }, runtimeId),
          { id: request.id, runtimeId: otherRuntimeId }), /request has expired|runtime.*changed|different session/i);
          assert.ok((await page.evaluate(() => window.desktop.snapshot())).requests.some(item => item.id === request.id),
            'A response routed to the peer affected the current approval');
        }
        await page.evaluate(({ id, runtimeId }) =>
          window.desktop.command('extension_ui_response', { id, confirmed: true }, runtimeId),
        { id: request.id, runtimeId });
        seen.add(request.id);
      }
      return !state.state?.isStreaming && state.messages.some(message =>
        message.role === 'assistant' && text(message.content) === tree.done);
    }, `${tree.id} tool result and settled turn`, 45000);
    if (verifyResident || verifyLegacy) assert.ok(seen.size > 0, 'The explicit ask preset must require the native approval');
    const result = final.messages.find(message => message.role === 'toolResult' && message.toolCallId === tree.callId);
    assert.ok(result && result.toolName === 'run_command' && result.isError === false,
      `Expected a successful background tool result for ${tree.id}: ${text(result?.content)}`);
    const { pid: shell, logPath, background } = result.details;
    assert.equal(background, true);
    assert.ok(pidValid(shell) && isAbsolute(logPath));
    const log = relative(profile, await realpath(logPath));
    assert.ok(log && log !== '..' && !isAbsolute(log) && !log.startsWith(`..${sep}`), 'Log must belong to the fixture');
    const marker = role => waitFor(`${tree.id} ${role} PID marker`, async () => {
      const raw = await readOptional(join(workspace, `${tree.token}.${role}.json`));
      if (!raw.endsWith('}')) return undefined;
      return JSON.parse(raw);
    });
    const [parent, child] = await Promise.all([marker('parent'), marker('child')]);
    assert.equal(parent.token, tree.token);
    assert.equal(child.token, tree.token);
    assert.equal(child.ppid, parent.pid);
    assert.equal(parent.child, child.pid);
    tree.pids = [shell, parent.pid, child.pid];
    assert.equal(new Set(tree.pids).size, 3);
    assert.ok(tree.pids.every(pidValid));
    tree.expiresAt = Math.min(parent.expiresAt, child.expiresAt);
    await assertAlive(tree);
    console.log(`[v018-process] ${tree.id} OS PIDs (shell, parent, child): ${tree.pids.join(', ')}`);
  };

  const runtimeA = await select(a);
  await start(a, runtimeA);
  const runtimeB = await select(b);
  assert.notEqual(runtimeA, runtimeB, 'The same workspace must not share the two workers');
  await assertAlive(a);
  await start(b, runtimeB, runtimeA);
  assert.equal(new Set([...a.pids, ...b.pids]).size, 6);
  const routes = verifyResident || verifyLegacy ? await assertExecutionRoutes(identity.pid) : [];
  await checkShell('approvals');
  for (const [tree, runtimeId] of [[a, runtimeA], [b, runtimeB]]) {
    progress(`switching back to ${tree.id}; both original trees must still run`);
    assert.equal(await select(tree), runtimeId);
    await Promise.all(trees.map(assertAlive));
  }

  if (verifyRestart) {
    const draft = 'Keep this unsent draft when restarting A.';
    const input = page.locator('.composer > .composer-input');
    const draftVisible = () => page.waitForFunction(wanted => document.querySelector('.composer > .composer-input')?.value === wanted, draft);
    const promptAt = index => waitFor('the main-process restart confirmation', () => app.evaluate((_, index) => {
      const state = globalThis.v018FixtureRestart;
      return state.answer ? state.prompts[index] : undefined;
    }, index));
    const answer = response => app.evaluate((_, response) => globalThis.v018FixtureRestart.answer(response), response);
    const promptCount = () => app.evaluate(() => globalThis.v018FixtureRestart.prompts.length);
    const restartFromView = async () => {
      await page.getByRole('button', { name: 'View', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Restart runtime', exact: true }).click();
    };
    const restartResult = oldId => waitForSessionFixtureSnapshot(page, async state => {
      const errors = await page.locator('.app-error-banner .app-error-message').allTextContents();
      assert.deepEqual(errors, [], 'The View menu must not report a restart error');
      return state.state?.sessionId === a.id && state.runtimeId !== oldId && state.status === 'connected';
    }, 'a new runtime restoring A');
    const restartRequest = id => page.evaluate(id => window.desktop.restart(id), id)
      .then(result => ({ result }), error => ({ error }));

    progress('cancelling restart preserves both original process trees, A history and draft');
    assert.equal(await select(a), runtimeA);
    await waitForSessionFixtureTools(page, runtimeA);
    await input.fill(draft);
    await draftVisible();
    const before = await page.evaluate(() => window.desktop.snapshot());
    const cancelled = restartRequest(runtimeA);
    const confirmation = await promptAt(0);
    assert.equal(confirmation.type, 'warning');
    assert.deepEqual(confirmation.buttons, ['Cancel', 'Stop commands and restart']);
    assert.equal(confirmation.defaultId, 0);
    assert.equal(confirmation.cancelId, 0);
    assert.match(confirmation.detail, /One background command.*won't resume automatically.*Chat history and drafts are kept/u);
    await answer(0);
    assert.deepEqual(await cancelled, { result: null });
    assert.equal((await page.evaluate(() => window.desktop.snapshot())).runtimeId, runtimeA);
    await draftVisible();
    await Promise.all(trees.map(assertAlive));

    progress('a change of selected session invalidates the open confirmation');
    const stale = restartRequest(runtimeA);
    await promptAt(1);
    assert.equal(await select(b), runtimeB);
    await answer(1);
    assert.match((await stale).error?.message ?? '', /capability:restart-state-changed/u);
    await Promise.all(trees.map(assertAlive));

    progress('View > Restart runtime stops only A and reopens its saved conversation');
    assert.equal(await select(a), runtimeA);
    await draftVisible();
    await restartFromView();
    await promptAt(2);
    await answer(1);
    const restarted = await restartResult(runtimeA);
    assert.deepEqual(restarted.messages.filter(message => message.role === 'user' || message.role === 'assistant')
      .map(message => text(message.content)), before.messages.filter(message => message.role === 'user' || message.role === 'assistant')
      .map(message => text(message.content)));
    assert.equal(restarted.runtimes.find(runtime => runtime.sessionId === b.id)?.runtimeId, runtimeB);
    await draftVisible();
    await stat(savedPath(a));
    await assertDead(a);
    await assertAlive(b);

    progress('an idle restart does not open a background-command confirmation');
    await waitForSessionFixtureTools(page, restarted.runtimeId);
    await restartFromView();
    await restartResult(restarted.runtimeId);
    assert.equal(await promptCount(), 3);
    await draftVisible();
    assert.equal(await select(b), runtimeB);
    await assertAlive(b);
  } else {
    progress('deleting inactive A while B stays active');
    assert.equal(await page.evaluate(id => window.desktop.deleteSession(id), a.id), true);
    assert.equal(await app.evaluate(() => globalThis.v018FixtureDeleteCount), 1);
    await assert.rejects(stat(savedPath(a)), { code: 'ENOENT' });
    if (dedicatedPackage || packagedResident) await stat(`${savedPath(a)}.fixture-trash`);
    await stat(savedPath(b));
    const afterDelete = await page.evaluate(() => window.desktop.snapshot());
    assert.equal(afterDelete.state.sessionId, b.id);
    assert.equal(afterDelete.runtimeId, runtimeB);
    assert.ok(!afterDelete.sessions.some(session => session.id === a.id));
    await assertDead(a);
    await assertAlive(b);
  }

  if (dedicatedPackage) {
    await waitFor('retirement of the original A CLI', () => !alive(routes[0].pid));
    assert.ok(alive(routes[1].pid), 'The original B CLI must survive');
  }
  await checkShell(verifyRestart ? 'restart' : 'deletion');
  progress('requesting normal app quit with B still running');
  const bridgeDescriptor = join(root, 'bvr', 'host.json');
  if (verifyRestart) assert.ok((await stat(bridgeDescriptor)).isFile(), 'Expected a BVR bridge descriptor before normal quit');
  const activePort = await readOptional(join(profile, 'DevToolsActivePort'));
  releasePipes = releaseExitedFixturePipes(app);
  releaseInspector = releaseExitedFixtureInspector(app, { ...identity, browserPort: fixtureBrowserPort(activePort) });
  await page.evaluate(() => {
    window.desktop.onEvent(event => {
      const request = event.type === 'desktop_quit_review' && event.state?.request;
      if (request?.phase === 'review') void window.desktop.quitRespond(request.id, true).catch(() => {});
    });
    return window.desktop.windowControl('quit');
  });
  assert.deepEqual(await bounded('normal Electron quit', exit, 45000), { code: 0, signal: null });
  assert.equal(alive(identity.pid), false, 'Electron main process must be gone');
  await assertDead(b);
  if (dedicatedPackage) await waitFor('retirement of the B CLI', () => !alive(routes[1].pid));
  if (packagedResident) await waitFor('retirement of the shared Resident host', () => !alive(routes[0].pid));
  await bounded('Playwright shutdown', contextClosed);
  if (verifyRestart) {
    await assert.rejects(stat(bridgeDescriptor), { code: 'ENOENT' }, 'Normal quit must retire the BVR bridge descriptor');
    progress('normal quit removed the BVR bridge descriptor');
  }
  if (verifyShellIsolation) {
    await checkShell('normal quit');
    progress('Start Menu, desktop link and toast registration were unchanged at all checkpoints');
  }
  assert.deepEqual(providerErrors, []);
  assert.deepEqual(trees.map(tree => tree.requests), [2, 2]);
  passed = true;
} catch (error) {
  console.error(`[v018-process] failed during ${phase ?? 'fixture setup'}`, error);
  throw error;
} finally {
  if (!passed) {
    // Only our own fixture code reads these unique markers. Never taskkill a
    // numeric PID from a failed run, which Windows may already have reused.
    await Promise.all(trees.map(tree => writeFile(join(workspace, `${tree.token}.stop`), '', { flag: 'wx' })
      .catch(error => console.error(`[v018-process] could not signal ${tree.id}: ${error.message}`))));
    if (app && app.process().exitCode === null && app.process().signalCode === null) {
      if (verifiedProfile) {
        await closeDesktopFixtureAndWait(app).catch(error => {
          console.error(`[v018-process] failure cleanup: ${error.message}`);
          app.process().kill();
        });
      } else {
        app.process().kill();
      }
    }
    for (const tree of trees.filter(tree => tree.pids?.every(pidValid))) {
      await waitFor(`failure cleanup of ${tree.id}`, () => tree.pids.every(pid => !alive(pid)))
        .catch(error => console.error(`[v018-process] ${error.message}`));
    }
  }
  releasePipes();
  releaseInspector();
  server.closeAllConnections();
  if (server.listening) await new Promise(resolve => server.close(resolve));
  if (!passed) await checkShell('failure cleanup');
}
await removeTestProfile(profile);
progress(verifyRestart
  ? 'passed: cancel and stale approval kept both trees; confirmed restart stopped only A; history and draft survived; idle restart needed no confirmation; quit stopped B'
  : 'passed: navigation preserved both process trees; deletion stopped A; normal quit stopped B');
