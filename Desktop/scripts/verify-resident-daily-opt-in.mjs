import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import {
  challenge, fixtureMcpDeclaration, fixtureModel, readJson, seedFixtureSession, text, wait, within, writeJson,
} from './resident-executor-fixture.mjs';
import { waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';
import { sha256, sha256Tree } from './verification-artifacts.mjs';

const args = process.argv.slice(2);
assert.ok(args.length === 5 && args.every(isAbsolute),
  'Usage: node verify-resident-daily-opt-in.mjs <new absolute evidence dir> <stock EXE> <stock package-identity.json> <candidate EXE> <candidate package-integrity.json>');
assert.equal(process.platform, 'win32', 'Native Windows acceptance only');
const [evidenceArg, stockExe, stockReceipt, candidateExe, candidateReceipt] = args;
const { extractFile } = createRequire(import.meta.url)('@electron/asar');
const equalPath = (a, b) => assert.ok(typeof a === 'string' && relative(a, b) === '', `${a} must identify ${b}`);
const contains = (root, path) => {
  const suffix = relative(root, path);
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`);
};
const hashFile = async path => {
  const info = await lstat(path);
  assert.ok(info.isFile() && !info.isSymbolicLink(), `Expected packaged file: ${path}`);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
};
async function packageInfo(exeArg, receiptPath, candidate) {
  const exe = await realpath(exeArg);
  assert.equal(basename(exe).toLowerCase(), 'desktop for step code.exe');
  assert.equal(basename(dirname(exe)).toLowerCase(), 'win-unpacked');
  const resources = join(dirname(exe), 'resources');
  const runtime = join(resources, 'runtime');
  const asar = join(resources, 'app.asar');
  const files = { exe, asar, manifest: join(runtime, 'manifest.json'), node: join(runtime, 'node', 'node.exe'),
    entry: join(runtime, 'step', 'dist', 'bundle', 'step.js'), verifier: join(runtime, 'windows-runtime-job.ps1'),
    ...(candidate ? { helper: join(runtime, 'windows-resident-job.exe') } : {}) };
  for (const path of Object.values(files)) equalPath(await realpath(path), path);
  const hashes = Object.fromEntries(await Promise.all(Object.entries(files).map(async ([key, path]) => [key, await hashFile(path)])));
  const metadata = JSON.parse(extractFile(asar, 'package.json').toString('utf8'));
  const manifest = await readJson(files.manifest);
  const integrity = await readJson(receiptPath);
  assert.equal(manifest.platform, 'win32');
  assert.equal(manifest.arch, 'x64');
  assert.equal(manifest.entry, 'step/dist/bundle/step.js');
  assert.equal(manifest.nodeSha256, hashes.node);
  assert.equal(metadata.dfscResidentPreview, undefined, 'The separate preview package is not the daily candidate');
  assert.equal(manifest.patches.includes('desktop-resident-executor-v1'), candidate);
  if (candidate) {
    const proof = { manifestSha256: hashes.manifest, entrySha256: hashes.entry, windowsRuntimeJobSha256: hashes.verifier };
    assert.deepEqual(metadata.dfscResidentCandidate, proof);
    assert.deepEqual(integrity.residentCandidate, proof);
    assert.equal(integrity.sha256, hashes.exe);
    assert.equal(integrity.appAsarSha256, hashes.asar);
    assert.equal(integrity.stepBundleSha256, hashes.entry);
    assert.equal(integrity.runtimePin, manifest.commit);
    assert.equal(manifest.windowsResidentJobSha256, hashes.helper);
    hashes.runtimeTree = await sha256Tree(runtime);
    assert.equal(hashes.runtimeTree, integrity.runtimeTreeSha256, 'Packaged runtime tree must match its receipt');
    await assert.rejects(lstat(join(resources, 'app-update.yml')), { code: 'ENOENT' });
  } else {
    assert.equal(metadata.dfscResidentCandidate, undefined, 'Stock must run without the daily feature');
    assert.match(integrity.DesktopCommit, /^[a-f0-9]{40}$/);
    assert.equal(integrity.RuntimeCommit, manifest.commit);
    for (const key of ['exe', 'asar', 'manifest', 'node']) {
      const bound = integrity.Files.filter(row => typeof row.Path === 'string' && relative(files[key], row.Path) === '');
      assert.equal(bound.length, 1, `Stock receipt must identify this exact ${key}`);
      assert.equal(bound[0].SHA256.toLowerCase(), hashes[key], `Stock receipt hash for ${key}`);
    }
  }
  return { ...files, hashes, version: metadata.version, runtimeCommit: manifest.commit, desktopCommit: integrity.DesktopCommit };
}
const stock = await packageInfo(stockExe, stockReceipt, false);
const candidate = await packageInfo(candidateExe, candidateReceipt, true);
assert.notEqual(stock.hashes.asar, candidate.hashes.asar);
const evidence = resolve(evidenceArg);
equalPath(await realpath(dirname(evidence)), dirname(evidence));
for (const { exe } of [stock, candidate])
  assert.ok(!contains(dirname(exe), evidence), 'Evidence must be outside the exact package under test');
await mkdir(evidence);

const fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), 'desktop-resident-daily-')));
const profile = join(fixtureRoot, 'profile');
const storage = join(profile, 'step-runtime'), sessions = join(storage, 'sessions');
const workspace = join(fixtureRoot, 'project A and B'), unsupported = join(fixtureRoot, 'legacy extension project');
const tracks = join(fixtureRoot, 'process-tracks'), market = join(fixtureRoot, 'market');
const home = join(fixtureRoot, 'home'), appData = join(home, 'Roaming'), localAppData = join(home, 'Local');
const temporary = join(fixtureRoot, 'tmp'), gitConfig = join(fixtureRoot, 'gitconfig');
const modeFile = join(profile, 'runtime-execution.json'), preferencesFile = join(profile, 'preferences.json');
const extensionMarker = join(unsupported, 'legacy-extension-import.txt');
const pluginId = 'dfsc-config-example', service = `${pluginId}__notes`, tool = `${service}__identify`;
const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const invoke = promisify(execFile);
const exec = (program, values, env) => invoke(program, values, { windowsHide: true, timeout: 20_000, maxBuffer: 256 * 1024, env });
const ps = script => exec(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script]);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles(?:\(x86\))?|programw6432|processor_architecture|processor_architew6432)$/i.test(key)));
Object.assign(env, {
  DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
  DESKTOP_STEPPAGE_BUNDLE: join(fixtureRoot, 'absent-steppage.mjs'),
  HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData,
  TEMP: temporary, TMP: temporary, TMPDIR: temporary,
  GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
});
const git = (...values) => exec('git', ['-C', market, ...values], env);
const preferences = { theme: 'dark', language: 'en', autoCheckUpdates: false, autoGenerateSessionTitles: false,
  approvalNotifications: false, completionNotifications: false, completionSound: false,
  workspace, workspaces: [workspace, unsupported], network: { mode: 'direct', proxyUrl: '' } };
const pluginValues = { prefix: 'Daily opt-in fixture: ', uppercase: false, limit: 160 };
const report = { scope: 'Isolated synthetic Windows unpacked acceptance; not a real account or installer upgrade.',
  stock, candidate, profile, launches: [], turns: [], checks: [] };
const mark = label => { report.phase = label; console.log(`[resident-daily] ${label}`); };
const checked = () => report.checks.push(report.phase);
const ipc = (method, ...values) => page.evaluate(({ method, values }) => window.desktop[method](...values), { method, values });
const snapshot = () => ipc('snapshot');
const pidValid = pid => Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid;
function alive(pid) {
  assert.ok(pidValid(pid));
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

const launcherOpen = child => pidValid(child?.pid) && child.exitCode === null && child.signalCode === null && !child.killed;

// Playwright starts packaged Electron through cmd.exe on Windows. Bind the
// native main PID to its live launcher and exact executable independently of IPC.
async function ownedMain(launcher, build, stopPid) {
  assert.ok(launcherOpen(launcher), 'Playwright launcher is not live');
  if (stopPid !== undefined) assert.ok(pidValid(stopPid));
  const { stdout } = await ps([
    "$ErrorActionPreference = 'Stop'",
    `$rootPid = ${launcher.pid}`,
    `$exe = '${build.exe.replaceAll("'", "''")}'`,
    '$fields = "ProcessId", "ParentProcessId", "ExecutablePath", "CreationDate"',
    '$root = Get-CimInstance Win32_Process -Filter "ProcessId = $rootPid" -Property $fields',
    `if (!$root.CreationDate -or $root.ParentProcessId -ne ${process.pid}) { throw 'Launcher is not an owned process' }`,
    '$matches = if ($root.ExecutablePath -ieq $exe) { $root } else {',
    '  Get-CimInstance Win32_Process -Filter "ParentProcessId = $rootPid" -Property $fields | Where-Object {',
    '    $_.ExecutablePath -ieq $exe -and $_.CreationDate -and $_.CreationDate -ge $root.CreationDate',
    '  }',
    '}',
    "if (@($matches).Count -ne 1) { throw 'Expected one owned Electron main with the exact executable' }",
    '$main = @($matches)[0]',
    ...(stopPid === undefined ? [] : [
      `if ($main.ProcessId -ne ${stopPid}) { throw 'Electron main changed before cleanup' }`,
      '$target = [Diagnostics.Process]::GetProcessById([int]$main.ProcessId)',
      'try {',
      '  $null = $target.SafeHandle',
      '  $age = ($target.StartTime.ToUniversalTime() - $main.CreationDate.ToUniversalTime()).Ticks',
      "  if ([Math]::Abs($age) -ge 10) { throw 'Electron main creation time changed before cleanup' }",
      '  $target.Kill()',
      '} finally { $target.Dispose() }',
    ]),
    '[int]$main.ProcessId',
  ].join('\n'));
  const pid = Number(stdout.trim());
  assert.ok(pidValid(pid));
  if (stopPid === undefined) assert.ok(launcherOpen(launcher), 'Playwright launcher exited during ownership proof');
  return pid;
}

// Stock can register its production shortcut and toast activator by probing
// notification support. Keep notifications off there, and compare native shell state.
async function shellFingerprint() {
  const { stdout } = await ps([
    "$ErrorActionPreference = 'Stop'",
    "$name = 'Desktop for Step Code.lnk'",
    '$programs = [Environment]::GetFolderPath([Environment+SpecialFolder]::Programs)',
    '$desktop = [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)',
    "if (!$programs -or !$desktop) { throw 'Missing Windows shell folders' }",
    '$record = [ordered]@{ programs = $null; desktop = $null; activator = $null; appId = $null }',
    '$sha = [Security.Cryptography.SHA256]::Create()',
    'try {',
    "  foreach ($kind in @('programs', 'desktop')) {",
    '    $file = Join-Path (Get-Variable -Name $kind -ValueOnly) $name',
    '    if ([IO.File]::Exists($file)) {',
    '      $stream = [IO.File]::OpenRead($file)',
    '      try { $digest = [Convert]::ToBase64String($sha.ComputeHash($stream)) } finally { $stream.Dispose() }',
    '      $record[$kind] = @($digest, [IO.File]::GetLastWriteTimeUtc($file).Ticks)',
    '    }',
    '  }',
    '} finally { $sha.Dispose() }',
    'function Read-Registration($path) {',
    '  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($path)',
    '  if ($key) { try {',
    '    $values = [ordered]@{}',
    '    foreach ($value in @($key.GetValueNames() | Sort-Object)) { $values[$value] = $key.GetValue($value) }',
    '    $values',
    '  } finally { $key.Dispose() } }',
    '}',
    "$record.appId = Read-Registration 'Software\\Classes\\AppUserModelId\\community.stepcode.desktop'",
    'if ($record.programs) {',
    '  $shell = New-Object -ComObject Shell.Application',
    "  $id = [string]$shell.Namespace($programs).ParseName($name).ExtendedProperty('System.AppUserModel.ToastActivatorCLSID')",
    '  if ($id) {',
    "    $path = 'Software\\Classes\\CLSID\\' + ([Guid]::Parse($id)).ToString('B')",
    "    $record.activator = @($id, (Read-Registration $path), (Read-Registration ($path + '\\LocalServer32')))",
    '  }',
    '}',
    '$record | ConvertTo-Json -Compress -Depth 5',
  ].join('\n'));
  assert.ok(stdout.trim());
  return sha256(stdout.trim());
}

// Limit command line inspection to descendants of this fixture's Electron PID.
async function ownedProcesses(owner) {
  assert.ok(pidValid(owner));
  const { stdout } = await ps([
    "$ErrorActionPreference = 'Stop'",
    `$owner = ${owner}`,
    '$all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId)',
    "if (!($all | Where-Object { $_.ProcessId -eq $owner })) { throw 'Fixture owner exited' }",
    '$owned = @{}; $owned[[int]$owner] = $true',
    'do {',
    '  $count = $owned.Count',
    '  foreach ($row in $all) {',
    '    if ($owned.ContainsKey([int]$row.ParentProcessId)) { $owned[[int]$row.ProcessId] = $true }',
    '  }',
    '} while ($owned.Count -gt $count)',
    '$owned.Remove([int]$owner)',
    '$filter = ($owned.Keys | ForEach-Object { "ProcessId = $_" }) -join " OR "',
    '$rows = @()',
    'if ($filter) { $rows = @(Get-CimInstance Win32_Process -Filter $filter -Property ProcessId,ParentProcessId,ExecutablePath,CommandLine) }',
    'ConvertTo-Json -InputObject @($rows | Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine) -Compress',
  ].join('\n'));
  return JSON.parse(stdout);
}
const residentArgs = /(?:^|\s)"?--desktop-resident-stdio"?(?=\s|$)/;
const legacyArgs = /(?:^|\s)"?--mode"?\s+"?rpc"?(?=\s|$)/;
const jobArgs = /(?:^|\s)"?launch"?\s+"?(Local\\DFSC-[a-f0-9-]{36})"?\s+"?([1-9]\d*)"?\s+"?[1-9]\d{0,18}"?(?=\s|$)/;
let app, page, launcher, current, currentBuild, closingPids, model, shellBefore, baselinePlugin;
let profileVerified = false, launching = false;
const pageErrors = [];

async function launch(label, build, active) {
  mark(label);
  assert.equal(app, undefined, 'Close the previous fixture before relaunching its profile');
  currentBuild = build;
  launching = true;
  app = await launchDesktopAcceptance(electron, { executablePath: build.exe, cwd: workspace, env, timeout: 60_000 });
  launching = false;
  launcher = app.process();
  current = { label, active: active ?? 'stock', launcherPid: launcher.pid, routes: [] };
  report.launches.push(current);
  const identity = await app.evaluate(({ app }) => ({
    pid: process.pid, executable: process.execPath, asar: app.getAppPath(), profile: app.getPath('userData'), packaged: app.isPackaged,
  }));
  current.pid = identity.pid;
  assert.equal(identity.packaged, true);
  equalPath(await realpath(identity.profile), profile);
  equalPath(await realpath(identity.executable), build.exe);
  equalPath(await realpath(identity.asar), build.asar);
  assert.equal(identity.pid, await ownedMain(launcher, build), 'Playwright must control this exact Windows Electron main process');
  profileVerified = true;
  page = await app.firstWindow({ timeout: 60_000 });
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.waitForURL(url => url.protocol === 'file:' && url.pathname.endsWith('/app.asar/dist/renderer/index.html'),
    { timeout: 60_000 });
  const view = await app.browserWindow(page);
  try {
    await view.evaluate(window => {
      window.setOpacity(0);
      window.setIgnoreMouseEvents(true);
      if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') window.showInactive();
      if (window.isFocused()) throw new Error('Fixture unexpectedly gained native focus');
    });
  } finally { await view.dispose(); }
  await page.waitForFunction(() => Boolean(window.desktop?.snapshot), undefined, { timeout: 60_000 });
  const initial = await snapshot();
  assert.equal(initial.firstRun.required, false);
  for (const key of ['approvalNotifications', 'completionNotifications', 'completionSound', 'autoCheckUpdates'])
    assert.equal(initial.preferences[key], false, `Fixture must not enable ${key}`);
  assert.deepEqual(initial.runtimeExecution, active ? { active, desired: active, available: true } : undefined);
  for (const lane of lanes)
    equalPath(initial.sessions.find(row => row.id === lane.sessionId)?.cwd, lane.cwd);
}

async function proveRoute(build, member, mode) {
  const rows = await ownedProcesses(current.pid);
  const byPid = new Map(rows.map(row => [row.ProcessId, row]));
  const start = byPid.get(member.pid);
  assert.ok(start && byPid.has(member.child.pid), 'Both fixture nodes must descend from this exact Electron process');
  assert.equal(member.ppid, start.ParentProcessId);
  assert.equal(byPid.get(member.child.pid).ParentProcessId, member.pid);
  assert.equal(member.child.ppid, member.pid);
  const launcher = byPid.get(start.ParentProcessId);
  assert.ok(launcher, 'MCP launcher is missing from fixture ancestry');
  const runtime = mode === 'resident' ? byPid.get(launcher.ParentProcessId) : launcher;
  assert.ok(runtime?.ExecutablePath);
  equalPath(await realpath(runtime.ExecutablePath), build.node);
  assert.match(runtime.CommandLine, mode === 'resident' ? residentArgs : legacyArgs);
  let job, keeper, wrapper = launcher.ProcessId;
  if (mode === 'resident') {
    assert.equal(runtime.ParentProcessId, current.pid);
    equalPath(await realpath(launcher.ExecutablePath), build.helper);
    const found = launcher.CommandLine.match(jobArgs);
    assert.ok(found, 'Expected a resident generation Job and keeper');
    job = found[1];
    keeper = Number(found[2]);
    equalPath(await realpath(byPid.get(keeper).ExecutablePath), build.helper);
    await exec(build.helper, ['members', job, String(member.pid), String(member.child.pid)]);
  } else {
    const owner = byPid.get(runtime.ParentProcessId);
    assert.equal(owner?.ParentProcessId, current.pid);
    equalPath(await realpath(owner.ExecutablePath), powershell);
    assert.match(owner.CommandLine, /(?:^|\s)-Spec(?:\s|$)/);
    wrapper = owner.ProcessId;
  }
  const result = { mode, runtime: runtime.ProcessId, wrapper, job, keeper, member };
  await challengeRoute(result);
  current.routes.push(result);
  return result;
}

async function challengeRoute(route) {
  assert.ok([route.runtime, route.wrapper, ...(route.keeper ? [route.keeper] : [])].every(alive));
  for (const member of [route.member, route.member.child]) {
    assert.ok(Date.now() < member.expiresAt, 'A self-expired fixture cannot prove runtime liveness');
    await challenge(member);
  }
}

function routePids() {
  return current.routes.flatMap(route => [route.runtime, route.wrapper, route.keeper, route.member.pid, route.member.child.pid].filter(Boolean));
}

function fixtureProcessPids(rows, build) {
  // A system input method can start under the Electron PID. Only processes
  // from our packages or with our fixture path are under this runner's control.
  return rows.filter(row => row.ExecutablePath && contains(dirname(build.exe), row.ExecutablePath)
    || row.CommandLine?.toLowerCase().includes(fixtureRoot.toLowerCase())).map(row => row.ProcessId);
}

async function closeFailedLaunch() {
  if (launcherOpen(launcher)) {
    const main = await ownedMain(launcher, currentBuild);
    const rows = await ownedProcesses(main);
    closingPids = new Set([...(closingPids ?? []), launcher.pid, main, ...fixtureProcessPids(rows, currentBuild), ...routePids()]);
    if (profileVerified && main === current.pid) {
      try { await closeDesktopFixtureAndWait(app); }
      catch (error) {
        report.gracefulCleanupError = error.message;
        if (launcherOpen(launcher)) await ownedMain(launcher, currentBuild, main);
      }
    } else {
      // Do not send quit IPC to a connection whose package and profile failed validation.
      await ownedMain(launcher, currentBuild, main);
    }
  }
  assert.ok(closingPids, 'No verified process tree was captured before the launcher exited');
  await waitForProcessExit('failed launch process tree');
}

async function waitForProcessExit(label) {
  const timeout = 45_000;
  await wait(() => [...closingPids].every(pid => !alive(pid)), `${label} to retire`, timeout).catch(error => {
    throw new Error(`${error.message}; remaining PIDs: ${[...closingPids].filter(alive).join(', ')}`, { cause: error });
  });
}

async function quit(build) {
  const rows = await ownedProcesses(current.pid);
  if (current.active !== 'resident')
    assert.ok(!rows.some(row => residentArgs.test(row.CommandLine ?? '')), 'Legacy launch started a resident host');
  closingPids = new Set([current.launcherPid, current.pid, ...fixtureProcessPids(rows, build), ...routePids()]);
  const jobs = new Set(current.routes.map(route => route.job).filter(Boolean));
  await closeDesktopFixtureAndWait(app, 60_000);
  assert.equal(launcher.exitCode, 0, 'Electron must quit normally');
  await waitForProcessExit('the launcher and all owned fixture processes');
  for (const job of jobs)
    await wait(async () => await exec(build.helper, ['verify-empty', job]).then(() => false, error => {
      if (error.code === 2) return true;
      if (error.code === 1) return false;
      throw error;
    }), 'generation Job name to retire');
  await assert.rejects(lstat(join(storage, 'bvr', 'host.json')), { code: 'ENOENT' });
  current.normalQuit = { pids: [...closingPids], jobs: [...jobs] };
  app = page = launcher = currentBuild = closingPids = undefined;
  profileVerified = false;
  assert.equal(await shellFingerprint(), shellBefore, 'Fixture changed production Windows shortcut or toast registration');
  assert.deepEqual(pageErrors, []);
}

const lanes = [];
const plainMessages = messages => messages.filter(message => ['assistant', 'user'].includes(message.role))
  .map(message => ({ role: message.role, text: text(message.content).trim() })).filter(message => message.text);
async function open(lane) {
  await within(ipc('navigateSession', lane.sessionId), `navigation to ${lane.name}`, 60_000);
  const state = await waitForSessionFixtureSnapshot(page, value => value.status === 'connected'
    && value.state?.sessionId === lane.sessionId, lane.name, 60_000);
  assert.ok(state.runtimeId);
  equalPath(state.runtimes.find(row => row.runtimeId === state.runtimeId)?.cwd, lane.cwd);
  assert.deepEqual(plainMessages(state.messages), lane.transcript, `Saved conversation changed in ${lane.name}`);
  await waitForSessionFixtureTools(page, state.runtimeId, 60_000);
  return state.runtimeId;
}

async function turn(build, lane, peer, mode, name) {
  const runtimeId = await open(lane);
  const plan = model.plan(lane, peer, name, { tool, args: {} });
  await within(ipc('command', 'prompt', { message: plan.prompt }, runtimeId), `send ${name}`, 45_000);
  const final = await waitForSessionFixtureSnapshot(page, value => {
    assert.deepEqual(model.errors, []);
    assert.equal(value.runtimeId, runtimeId);
    return !value.state?.isStreaming && plainMessages(value.messages).at(-1)?.text === plan.token.trim();
  }, `${name} settles`, 60_000);
  const result = final.messages.find(row => row.role === 'toolResult' && row.toolCallId === plan.id);
  assert.ok(result && result.isError === false, `Plugin MCP did not complete ${name}`);
  const body = text(result.content).split(/\r?\n/).find(value => value.startsWith('{'));
  assert.ok(body, 'Missing plugin process proof');
  const member = JSON.parse(body);
  assert.equal(member.name, pluginId);
  assert.equal(member.marker, 'daily opt-in fixture');
  equalPath(member.cwd, workspace);
  lane.transcript.push({ role: 'user', text: plan.prompt }, { role: 'assistant', text: plan.token.trim() });
  assert.deepEqual(plainMessages(final.messages), lane.transcript);
  current.turns ??= [];
  current.turns.push(name);
  report.turns.push({ name, sessionId: lane.sessionId, prompt: plan.prompt, plan });
  return { runtimeId, route: await proveRoute(build, member, mode) };
}

async function assertPersisted() {
  for (const lane of lanes) {
    const [header, ...entries] = (await readFile(lane.sessionFile, 'utf8')).trimEnd().split(/\r?\n/).map(JSON.parse);
    assert.equal(header.id, lane.sessionId);
    equalPath(header.cwd, lane.cwd);
    assert.deepEqual(plainMessages(entries.filter(row => row.type === 'message').map(row => row.message)), lane.transcript);
  }
}

async function pluginState() {
  const installed = (await ipc('capabilityCatalog')).plugins.find(row => row.id === pluginId);
  assert.ok(installed?.package?.ref && installed.package.provenance === 'recorded');
  const configuration = await ipc('pluginConfiguration', { ref: installed.package.ref });
  assert.deepEqual(configuration.values, pluginValues);
  const installations = await readJson(join(storage, 'desktop-plugins', 'installations.json'));
  const receipt = installations.installations.find(row => row.id === pluginId);
  const { folder, instance } = receipt ?? {};
  assert.ok(folder && basename(folder) === folder && folder !== '.' && folder !== '..');
  assert.match(instance, /^[a-f0-9-]{36}$/);
  return { version: installed.version, instance, folder, values: configuration.values,
    payloadSha256: await sha256Tree(join(storage, 'plugins', folder)) };
}

async function assertProfile() {
  const state = await snapshot();
  const saved = await readJson(preferencesFile);
  for (const [key, value] of Object.entries(preferences)) {
    assert.deepEqual(state.preferences[key], value, `Profile preference ${key}`);
    assert.deepEqual(saved[key], value, `Persisted preference ${key}`);
  }
  assert.deepEqual(await pluginState(), baselinePlugin, 'The installed plugin, payload or configuration changed');
}

const modeName = { legacy: 'Per-session CLI', resident: 'Resident runtime' };
async function toggle(active, desired, before) {
  const input = page.locator('.composer > .composer-input');
  const draft = `Unsent daily runtime fixture: ${desired}`;
  assert.equal(await input.evaluate(element => element.value), '');
  await input.evaluate((element, value) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', value);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, draft);
  assert.equal(await input.evaluate(element => element.value), draft);
  await page.locator('.sidebar-settings').click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'General', exact: true }).click();
  const control = settings.getByRole('switch', { name: 'Resident runtime (Beta)', exact: true });
  const status = settings.locator('#settings-runtime-execution-status');
  const lines = async () => (await status.innerText()).split(/\r?\n/);
  const activeLine = `Current launch: ${modeName[active]}.`;
  const desiredLine = `Next launch: ${modeName[desired]}.`;
  assert.equal(await control.isChecked(), active === 'resident');
  assert.equal((await lines())[0], activeLine);
  assert.ok(!(await lines()).slice(1).some(line => line.startsWith('Next launch:')));
  await control.click();
  await waitForSessionFixtureSnapshot(page, value => value.runtimeExecution?.desired === desired, `Settings saves ${desired}`);
  await wait(async () => (await lines()).includes(desiredLine), `Settings displays ${desiredLine}`);
  assert.equal((await lines())[0], activeLine);
  assert.equal(await control.isChecked(), desired === 'resident');
  await page.screenshot({ path: join(evidence, `next-${desired}.png`) });
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await settings.waitFor({ state: 'hidden' });
  assert.equal(await input.evaluate(element => element.value), draft, 'Changing the next-launch mode must preserve the live draft');
  assert.deepEqual(await readJson(modeFile), { mode: desired });
  const after = await snapshot();
  assert.deepEqual(after.runtimeExecution, { available: true, active, desired });
  for (const { route, runtimeId } of before) {
    const summary = after.runtimes.find(row => row.runtimeId === runtimeId);
    assert.ok(summary && ['idle', 'completed'].includes(summary.status),
      'A settled session must keep its original runtime after changing the preference');
    await challengeRoute(route);
  }
  current.next = { mode: desired, unsentDraftPreserved: true };
}

let failure;
try {
  const extensions = join(unsupported, '.stepcode', 'extensions');
  await Promise.all([sessions, tracks, join(storage, 'agent'), join(storage, 'plugins'), extensions,
    workspace, appData, localAppData, temporary].map(path => mkdir(path, { recursive: true })));
  await writeFile(join(workspace, 'resident-marker.txt'), 'daily opt-in fixture');
  await writeFile(join(extensions, 'probe.ts'), [
    'import { writeFileSync } from "node:fs";',
    `writeFileSync(${JSON.stringify(extensionMarker)}, "legacy extension evaluated");`,
    'export default function probe() {}',
  ].join('\n'));
  await writeJson(join(storage, 'agent', 'trust.json'), { [await realpath(unsupported)]: true });
  await writeJson(join(storage, 'plugins', '.stepcode-preinstalled'), ['steppage']);
  await writeFile(join(storage, 'config.toml'), [
    'defaultProvider = "fixture"', 'defaultModel = "fixture"', 'permissionPreset = "approve-for-me"',
    '[telemetry]', 'enabled = false', '[mcp_servers.steppage__steppage]', 'enabled = false', '',
  ].join('\n'));
  await writeJson(preferencesFile, { ...preferences, theme: 'light' });
  await writeFile(gitConfig, '');
  await cp(fileURLToPath(new URL('../../examples/plugins/config-starter', import.meta.url)), market, { recursive: true });
  const pluginManifest = join(market, 'plugins', pluginId, 'step.plugin.json');
  const original = await readJson(pluginManifest);
  await writeJson(pluginManifest, { ...original, mcpServers: { notes: {
    ...original.mcpServers.notes, ...fixtureMcpDeclaration(tracks, pluginId, original.version, workspace, stock.node),
  } } });
  await git('init', '--initial-branch=main');
  await git('add', '--all');
  await git('-c', 'user.name=Desktop Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '--quiet', '-m', 'Daily runtime acceptance plugin');
  for (const [cwd, name] of [[workspace, 'Daily-A'], [workspace, 'Daily-B'], [unsupported, 'Daily-Legacy-Fallback']]) {
    const lane = await seedFixtureSession(sessions, cwd, name);
    lanes.push({ ...lane, name, transcript: [{ role: 'user', text: lane.seed }, { role: 'assistant', text: 'Saved fixture answer.' }] });
  }
  const [a, b, fallback] = lanes;
  model = await fixtureModel(storage);
  shellBefore = await shellFingerprint();
  report.shellBefore = shellBefore;
  await launch('stock: save a real turn, a preference change and an installed plugin', stock);
  await assert.rejects(lstat(modeFile), { code: 'ENOENT' });
  await ipc('preferences', { theme: preferences.theme });
  await ipc('capabilityMutate', { action: 'marketplace-add', source: pathToFileURL(market).href });
  const available = (await ipc('capabilityCatalog')).available.find(row => row.name === pluginId);
  assert.ok(available?.package?.ref);
  await ipc('capabilityMutate', { action: 'plugin-install', name: pluginId, marketplace: available.marketplace, ref: available.package.ref });
  const ref = (await ipc('capabilityCatalog')).plugins.find(row => row.id === pluginId)?.package?.ref;
  assert.ok(ref);
  const config = await ipc('pluginConfiguration', { ref });
  await ipc('pluginSaveConfiguration', { ref, revision: config.revision, values: pluginValues, secrets: {} });
  baselinePlugin = await pluginState();
  report.plugin = baselinePlugin;
  await turn(stock, a, b, 'legacy', 'stock A turn');
  await assertProfile();
  await quit(stock);
  await assertPersisted();
  checked();

  await launch('candidate: defaults to separate CLI workers; opt-in does not replace them live', candidate, 'legacy');
  await assert.rejects(lstat(modeFile), { code: 'ENOENT' });
  await assertProfile();
  const legacyA = await turn(candidate, a, b, 'legacy', 'candidate default A turn');
  const legacyB = await turn(candidate, b, a, 'legacy', 'candidate default B turn');
  assert.notEqual(legacyA.route.runtime, legacyB.route.runtime);
  await toggle('legacy', 'resident', [legacyA, legacyB]);
  await quit(candidate);
  await assertPersisted();
  checked();

  await launch('candidate: two sessions share one resident PID, but each owns a separate Windows Job', candidate, 'resident');
  await assertProfile();
  const residentA = await turn(candidate, a, b, 'resident', 'resident A turn');
  const residentB = await turn(candidate, b, a, 'resident', 'resident B turn');
  assert.notEqual(residentA.runtimeId, residentB.runtimeId);
  assert.equal(residentA.route.runtime, residentB.route.runtime);
  assert.notEqual(residentA.route.job, residentB.route.job);
  assert.notEqual(residentA.route.keeper, residentB.route.keeper);
  assert.deepEqual((await ownedProcesses(current.pid)).filter(row => residentArgs.test(row.CommandLine ?? ''))
    .map(row => row.ProcessId), [residentA.route.runtime]);
  await assert.rejects(lstat(extensionMarker), { code: 'ENOENT' });
  const legacyFallback = await turn(candidate, fallback, a, 'legacy', 'unsupported extension runs in a dedicated CLI');
  assert.equal(await readFile(extensionMarker, 'utf8'), 'legacy extension evaluated');
  assert.notEqual(legacyFallback.route.runtime, residentA.route.runtime);
  assert.equal(await open(a), residentA.runtimeId, 'Returning from the fallback workspace must reuse the resident session');
  await toggle('resident', 'legacy', [residentA, residentB, legacyFallback]);
  await quit(candidate);
  await assertPersisted();
  checked();

  await launch('candidate: rollback reopens resident-era history under separate CLI workers', candidate, 'legacy');
  await assertProfile();
  const restoredA = await turn(candidate, a, b, 'legacy', 'rolled back A turn');
  const restoredB = await turn(candidate, b, a, 'legacy', 'rolled back B turn');
  assert.notEqual(restoredA.route.runtime, restoredB.route.runtime);
  await quit(candidate);
  await assertPersisted();
  assert.deepEqual(await readJson(modeFile), { mode: 'legacy' });
  assert.deepEqual(model.errors, []);
  assert.ok(report.turns.every(({ plan }) => plan.requests === 2), 'Only the requested turns and their tool continuations may reach the model');
  for (const [build, receiptPath, daily] of [[stock, stockReceipt, false], [candidate, candidateReceipt, true]])
    assert.deepEqual(await packageInfo(build.exe, receiptPath, daily), build);
  report.shellAfter = await shellFingerprint();
  assert.equal(report.shellAfter, shellBefore);
  checked();
  report.passed = true;
} catch (error) {
  failure = error;
  report.error = String(error.stack ?? error);
  console.error(`[resident-daily] failed during ${report.phase ?? 'fixture setup'}`, error);
} finally {
  if (app) {
    await page?.screenshot({ path: join(evidence, 'failed.png'), timeout: 5_000 }).catch(() => {});
    // Only our nonce-bearing fixture scripts read these markers. Do not kill
    // raw runtime PIDs after an error; Windows could have reused them.
    for (const nonce of await readdir(tracks).catch(() => [])) {
      if (/^[a-f0-9-]{36}$/.test(nonce)) await writeFile(join(tracks, nonce, 'release'), '').catch(() => {});
    }
    await closeFailedLaunch().catch(error => {
      report.cleanupError = error.message;
      report.retainedProfile = retainTestProfile(fixtureRoot);
    });
  } else if (launching) {
    report.cleanupError = 'Playwright launch failed before returning an owned process handle';
    report.retainedProfile = retainTestProfile(fixtureRoot);
  }
  if (failure && shellBefore) {
    try {
      report.shellAfter = await shellFingerprint();
      if (report.shellAfter !== shellBefore) report.shellError = 'Production Windows shell registration changed';
    } catch (error) { report.shellError = error.message; }
  }
  await model?.close();
  await writeFile(join(evidence, 'resident-daily-opt-in.json'), `${JSON.stringify(report, null, 2)}\n`);
  if (!report.retainedProfile) await removeTestProfile(fixtureRoot);
}
if (failure) throw failure;
// Windows Playwright may retain a controller handle after the browser and
// its launcher have exited. Finish only after the receipt and cleanup above.
await new Promise((done, reject) => {
  process.stdout.write('[resident-daily] passed: same-profile update, restart-only opt-in, native session ownership, compatible fallback, rollback and clean quit\n',
    error => error ? reject(error) : done());
});
process.exit(0);
