import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const executableName = 'Desktop for Step Code.exe';
const launcherName = 'launch-resident-verification.ps1';
const hash = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const [evidenceArg, launcherArg, ...extra] = process.argv.slice(2);
const checkOnly = evidenceArg === '--check-controller' && launcherArg === undefined;
assert.equal(process.platform, 'win32');
assert.ok(checkOnly || (isAbsolute(evidenceArg ?? '') && isAbsolute(launcherArg ?? '') && !extra.length),
  'Usage: node verify-resident-launcher.mjs <absolute new evidence directory> <absolute packaged launcher>');

const controller = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class DfscLauncherSmoke {
    private delegate bool Visit(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumWindows(Visit visit, IntPtr data);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint owner);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int capacity);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    private static uint Owner(IntPtr window) {
        uint pid;
        return GetWindowThreadProcessId(window, out pid) != 0 ? pid : 0;
    }
    public static uint ForegroundOwner() { return Owner(GetForegroundWindow()); }
    public static IntPtr[] MainWindows(uint pid) {
        var windows = new List<IntPtr>();
        var caption = new StringBuilder(256);
        if (!EnumWindows(delegate(IntPtr window, IntPtr data) {
            if (Owner(window) == pid && GetWindow(window, 4) == IntPtr.Zero) {
                caption.Length = 0;
                GetWindowText(window, caption, caption.Capacity);
                if (caption.ToString() == "Desktop for Step Code") windows.Add(window);
            }
            return true;
        }, IntPtr.Zero)) throw new InvalidOperationException("Cannot enumerate fixture windows");
        return windows.ToArray();
    }
    public static bool EndFixtureSession(uint pid, IntPtr expected) {
        if (pid == 0 || expected == IntPtr.Zero) return false;
        var windows = MainWindows(pid);
        return windows.Length == 1 && windows[0] == expected && Owner(expected) == pid
            && PostMessage(expected, 0x16, new IntPtr(1), IntPtr.Zero);
    }
}
'@
if ($env:DFSC_LAUNCHER_SMOKE_CHECK -eq '1') {
    $null = [DfscLauncherSmoke]::MainWindows($PID)
    $null = [DfscLauncherSmoke]::ForegroundOwner()
    if ([DfscLauncherSmoke]::EndFixtureSession($PID, [IntPtr]::Zero)) { throw 'Controller accepted an invalid window' }
    return
}

function Sha256File([string]$path) {
    $stream = [IO.File]::OpenRead($path)
    try {
        $digest = [Security.Cryptography.SHA256]::Create()
        try { [BitConverter]::ToString($digest.ComputeHash($stream)).Replace('-', '') }
        finally { $digest.Dispose() }
    } finally { $stream.Dispose() }
}

function Descendants([int]$pidOfApp) {
    $rows = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate)
    $frontier = @($pidOfApp)
    while ($frontier.Count -gt 0) {
        $children = @($rows | Where-Object { $_.ParentProcessId -in $frontier -and $_.ProcessId -ne $pidOfApp })
        $children
        $rows = @($rows | Where-Object ProcessId -notin $children.ProcessId)
        $frontier = @($children | ForEach-Object ProcessId)
    }
}

$mode = @{ NoFocus = $true; PassThru = $true; Legacy = ($env:DFSC_LAUNCHER_SMOKE_LEGACY -eq '1') }
$root = Split-Path -Parent $env:DFSC_LAUNCHER_SMOKE_SCRIPT
$receipt = Join-Path $root 'resident-verification-profile\profile.json'
function RegisteredProfile {
    $registration = Get-Content -LiteralPath $receipt -Raw | ConvertFrom-Json
    if ($registration.version -ne 1 -or $registration.name -notmatch '\Atest-profile-[a-zA-Z0-9]{6}\z') {
        throw 'The launcher did not register a profile under its fixture root'
    }
    Join-Path $root $registration.name
}
$previousProfile = $null
$previousBridgeHash = $null
if ([IO.File]::Exists($receipt)) {
    $previousProfile = RegisteredProfile
    $previousBridge = Join-Path $previousProfile 'step-runtime\bvr\host.json'
    if ([IO.File]::Exists($previousBridge)) {
        $previousBridgeHash = Sha256File $previousBridge
    }
}
$process = & $env:DFSC_LAUNCHER_SMOKE_SCRIPT @mode
if ($process -isnot [Diagnostics.Process]) { throw 'Launcher did not return one owned process' }
[Console]::Error.WriteLine("Owned launcher process $($process.Id)")
$trusted = $false
$window = [IntPtr]::Zero
$record = @{ pid = $process.Id; legacy = $mode.Legacy; stayedHidden = $true; exited = $false }
try {
    $actual = $process.MainModule.FileName
    if ($actual -notin @($env:DFSC_LAUNCHER_SMOKE_EXE, $env:DFSC_LAUNCHER_SMOKE_ALIAS) -or
        (Sha256File $actual) -ne $env:DFSC_LAUNCHER_SMOKE_HASH) {
        throw 'Launcher child did not match the packaged executable'
    }
    $trusted = $true
    $profile = RegisteredProfile
    $bridge = Join-Path $profile 'step-runtime\bvr\host.json'
    $config = Join-Path $profile 'step-runtime\config.toml'
    $record.profileName = Split-Path -Leaf $profile
    if ($previousProfile -and $profile -ne $previousProfile) { throw 'The launcher did not reuse its registered profile' }
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        if ($process.HasExited) { throw "Preview exited during startup ($($process.ExitCode))" }
        $windows = @([DfscLauncherSmoke]::MainWindows($process.Id))
        if ($windows.Count -gt 1) { throw 'Fixture ownership ambiguous: multiple candidate windows' }
        if ([DfscLauncherSmoke]::ForegroundOwner() -eq $process.Id) { $record.stayedHidden = $false }
        if ($windows.Count -eq 1) {
            $window = $windows[0]
            if ([DfscLauncherSmoke]::IsWindowVisible($window)) { $record.stayedHidden = $false }
            if ((Test-Path -LiteralPath $config -PathType Leaf) -and (Test-Path -LiteralPath $bridge -PathType Leaf)) {
                $bridgeHash = Sha256File $bridge
                if ($bridgeHash -ne $previousBridgeHash) {
                    try {
                        $descriptor = Get-Content -LiteralPath $bridge -Raw | ConvertFrom-Json
                        $address = [regex]::Match([string]$descriptor.url, '\Ahttp://127[.]0[.]0[.]1:([1-9][0-9]{0,4})\z')
                        if ($descriptor.version -ne 1 -or [string]$descriptor.token -cnotmatch '\A[a-f0-9]{64}\z' -or
                            -not $address.Success -or [int]$address.Groups[1].Value -gt 65535) { throw 'Invalid bridge descriptor' }
                        $port = [int]$address.Groups[1].Value
                    } catch { throw 'Fresh fixture bridge descriptor is invalid' }
                    $listenerQuery = @{ LocalAddress = '127.0.0.1'; LocalPort = $port; State = 'Listen'; OwningProcess = $process.Id }
                    $listeners = @(Get-NetTCPConnection @listenerQuery -ErrorAction SilentlyContinue)
                    if ($listeners.Count -ne 1) { throw 'Fresh fixture bridge must belong to the launcher-owned process' }
                    $record.bridgeListenerOwned = $true
                    $record.profileInitialized = $true
                    break
                }
            }
        } else { $window = [IntPtr]::Zero }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    if (-not $record.profileInitialized) { throw 'The isolated profile, fresh bridge and hidden main window did not become ready' }
    if (-not $record.stayedHidden) { throw 'The background launch exposed or focused the fixture window' }
    $launchEnv = $process.StartInfo.EnvironmentVariables
    $record.environmentMatches = $launchEnv['DESKTOP_TEST_USER_DATA'] -eq $profile -and
        $launchEnv['DFSC_RESIDENT_EXECUTOR'] -eq $(if ($mode.Legacy) { '0' } else { '1' }) -and
        $launchEnv['DESKTOP_TEST_NO_FOCUS'] -eq '1'
    if (-not $record.environmentMatches) { throw 'Launcher did not set the requested profile, route and focus variables' }
} catch { $record.error = $_.Exception.Message }
finally {
    if ($trusted -and -not $process.HasExited -and $window -ne [IntPtr]::Zero) {
        try {
            $children = @(Descendants $process.Id)
            if (-not [DfscLauncherSmoke]::EndFixtureSession($process.Id, $window)) { throw 'Cannot confirm the owned window for exit' }
            $record.sessionEndMessagePosted = $true
            if (-not $process.WaitForExit(30000)) { throw 'Fixture did not exit after the directed session-end message' }
            $record.exitCode = $process.ExitCode
            $record.childProcesses = $children.Count
            # A signaled app process does not mean its renderer and utility processes have exited yet.
            $deadline = [DateTime]::UtcNow.AddSeconds(5)
            do {
                $remaining = @(Get-CimInstance Win32_Process -Property ProcessId,CreationDate | Where-Object {
                    $row = $_
                    $children | Where-Object { $_.ProcessId -eq $row.ProcessId -and $_.CreationDate -eq $row.CreationDate }
                })
                if (!$remaining.Count) { break }
                if ([DateTime]::UtcNow -ge $deadline) {
                    $record.remainingChildPids = @($remaining.ProcessId)
                    throw 'Owned child processes remained after the session-end deadline'
                }
                Start-Sleep -Milliseconds 100
            } while ($true)
            $record.exited = $true
            # Session-end is not the normal app quit path; observe file retirement separately.
            $record.bridgeDescriptorLeftAfterSessionEnd = Test-Path -LiteralPath $bridge -PathType Leaf
        } catch { $record.cleanupError = $_.Exception.Message }
    }
    $record | ConvertTo-Json -Compress
    $process.Dispose()
}
`;
const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(controller, 'utf16le').toString('base64')];
const invoke = env => run(powershell, args, { env, windowsHide: true, timeout: 110_000 });

async function verify() {
  const launcher = await realpath(launcherArg);
  assert.equal(basename(launcher), launcherName);
  const output = dirname(launcher);
  const pkg = await realpath(join(output, 'package'));
  const exe = await realpath(join(pkg, 'win-unpacked', executableName));
  const integrity = JSON.parse(await readFile(join(output, 'package-integrity.json'), 'utf8'));
  assert.equal(integrity.acceptanceContract, 'dfsc-desktop-acceptance-v1', 'Do not run an old resident launcher on a work desktop');
  const asar = join(dirname(exe), 'resources', 'app.asar');
  assert.equal(await hash(exe), integrity.sha256);
  assert.equal(await hash(asar), integrity.appAsarSha256);
  const launcherFiles = [launcherName, 'allocate-resident-verification-profile.mjs', 'test-profile.mjs'];
  for (const name of launcherFiles) assert.equal(await hash(join(output, name)), integrity.launcherFiles[name], name);
  await mkdir(evidenceArg);
  const evidence = await realpath(evidenceArg);
  // An uncertain window must leave its profile intact. Create the fixture with
  // explicit retention; remove our exact root only after observed orderly exit.
  const allocate = `import { mkdtemp } from ${JSON.stringify(new URL('./test-profile.mjs', import.meta.url).href)};
    console.log(await mkdtemp(process.argv[1]));`;
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', allocate, join(evidence, 'fixture-')], {
    env: { ...process.env, DESKTOP_KEEP_TEST_PROFILES: '1' }, windowsHide: true, timeout: 10_000,
  });
  const fixture = await realpath(stdout.trim());
  assert.match(relative(evidence, fixture), /^fixture-[a-z0-9]+$/i);
  const linkedPackage = join(fixture, 'package');
  const fixtureLauncher = join(fixture, launcherName);
  const receipt = { exe, exeSha256: integrity.sha256, appAsarSha256: integrity.appAsarSha256,
    launcherFiles: integrity.launcherFiles, cases: [] };
  let uncertain = false, linked = false;
  try {
    for (const name of launcherFiles) {
      const target = join(fixture, name);
      await copyFile(join(output, name), target);
      assert.equal(await hash(target), integrity.launcherFiles[name]);
    }
    await symlink(pkg, linkedPackage, 'junction');
    linked = true;
    const alias = join(linkedPackage, 'win-unpacked', executableName);
    assert.equal(relative(exe, await realpath(alias)), '');
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(path|pathext|windir|systemroot|systemdrive|comspec|userprofile|programfiles(?:\(x86\))?|programw6432|processor_architecture)$/i.test(key)));
    Object.assign(env, {
      HOME: join(fixture, 'home'), APPDATA: join(fixture, 'roaming'), LOCALAPPDATA: join(fixture, 'local'),
      TEMP: join(fixture, 'temp'), TMP: join(fixture, 'temp'),
      DFSC_LAUNCHER_SMOKE_SCRIPT: fixtureLauncher, DFSC_LAUNCHER_SMOKE_EXE: exe,
      DFSC_LAUNCHER_SMOKE_ALIAS: alias, DFSC_LAUNCHER_SMOKE_HASH: integrity.sha256,
    });
    for (const key of ['HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP']) await mkdir(env[key]);
    for (const legacy of [false, true]) {
      uncertain = true;
      const { stdout, stderr } = await invoke({ ...env, DFSC_LAUNCHER_SMOKE_LEGACY: legacy ? '1' : '0' });
      const result = JSON.parse(stdout.trim());
      receipt.cases.push(result);
      uncertain = !result.exited;
      assert.ok(result.exited && !result.cleanupError, result.cleanupError ?? stderr.trim());
      assert.ok(!result.error && result.legacy === legacy && result.stayedHidden && result.profileInitialized
        && result.environmentMatches && result.bridgeListenerOwned && result.sessionEndMessagePosted
        && typeof result.bridgeDescriptorLeftAfterSessionEnd === 'boolean' && result.exitCode === 0,
        result.error ?? 'Fixture did not demonstrate hidden startup and owned Windows session-end');
      const registration = JSON.parse(await readFile(join(fixture, 'resident-verification-profile', 'profile.json'), 'utf8'));
      assert.equal(result.profileName, registration.name);
      assert.ok(stderr.includes(`Retained verification profile: ${join(fixture, registration.name)}`));
    }
    assert.equal(receipt.cases[0].profileName, receipt.cases[1].profileName);
    assert.equal(await hash(exe), integrity.sha256);
    assert.equal(await hash(asar), integrity.appAsarSha256);
  } catch (error) {
    receipt.error = error.message;
    if (uncertain && error.stderr?.trim()) receipt.controllerError = error.stderr.trim();
  } finally {
    if (!uncertain) {
      try {
        assert.equal(await realpath(fixture), fixture);
        if (linked) {
          assert.ok((await lstat(linkedPackage)).isSymbolicLink());
          assert.equal(relative(pkg, await realpath(linkedPackage)), '');
          await unlink(linkedPackage);
        }
        if (process.env.DESKTOP_KEEP_TEST_PROFILES !== '1')
          await rm(fixture, { recursive: true, maxRetries: 10, retryDelay: 100 });
        else receipt.retainedFixture = fixture;
      } catch (error) { receipt.cleanupError = error.message; receipt.retainedFixture = fixture; }
    } else receipt.retainedFixture = fixture;
    receipt.passed = !receipt.error && !receipt.cleanupError && receipt.cases.length === 2;
    await writeFile(join(evidence, 'acceptance.json'), `${JSON.stringify(receipt, null, 2)}\n`);
    console.log(`Evidence: ${evidence}`);
    if (!receipt.passed) console.error(receipt.error ?? receipt.cleanupError, receipt.retainedFixture ?? '');
    process.exitCode = receipt.passed ? 0 : 1;
  }
}

if (checkOnly) {
  await invoke({ ...process.env, DFSC_LAUNCHER_SMOKE_CHECK: '1' });
  console.log('Launcher smoke PowerShell and native window controller parsed successfully.');
} else await verify();
