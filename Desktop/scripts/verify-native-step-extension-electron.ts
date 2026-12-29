import assert from 'node:assert/strict';
import { execFile, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import { createNativeStepProfile, fingerprintNativeStepSource, nativeStepProfileVariable } from '../electron/native-step-extension.ts';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { launchNativeStepElectronDirect } from './launch-native-step-electron.ts';
import { installNativeStepFirstSendTrace } from './native-step-first-send.mjs';
import { defaultRuntimeBaseline, readRuntimeBaseline } from './runtime-baseline.mjs';
import { submitSessionFixture, waitForSessionFixtureSnapshot } from './session-fixture.mjs';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';
import { sha256File } from './verification-artifacts.mjs';
import { approvedWriteInput, durationInput, nextInput, ordinaryInput, rollbackDurationInput, startNativeStepProvider, writeInput } from './fixtures/native-step-provider.mjs';

const [originalArg, preparedArg] = process.argv.slice(2);
assert.ok(originalArg && preparedArg, 'Pass official with-deps source and its prepared local directory');
const [original, prepared] = await Promise.all([originalArg, preparedArg].map(path => realpath(resolve(path))));
for (const file of ['index.ts', 'package.json', 'package-lock.json'])
  assert.deepEqual(await readFile(join(prepared, file)), await readFile(join(original, file)), `${file} must be unchanged`);

const project = resolve(import.meta.dirname, '..');
const executable = process.env.DESKTOP_VERIFY_EXE && await realpath(resolve(process.env.DESKTOP_VERIFY_EXE));
const runtime = await realpath(executable
  ? join(dirname(executable), process.platform === 'darwin' ? '../Resources/runtime' : 'resources/runtime')
  : resolve(process.env.DFSC_NATIVE_STEP_RUNTIME ?? join(project, 'runtime')));
const runtimeManifest = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
const { manifest: pin } = await readRuntimeBaseline(defaultRuntimeBaseline);
assert.equal(runtimeManifest.commit, pin.commit, 'Smoke test requires the platform default Step Code pin');
assert.equal(runtimeManifest.platform, process.platform);
assert.equal(runtimeManifest.arch, process.arch);
assert.equal(runtimeManifest.entry, 'step/dist/bundle/step.js');
const evidence = process.env.DFSC_NATIVE_STEP_EVIDENCE;
assert.ok(evidence === undefined || isAbsolute(evidence), 'Use an absolute evidence file path');
const fixturePath = await realpath(await mkdtemp(join(tmpdir(), 'DFSC packaged 扩展 ')));
const profile = createNativeStepProfile(join(fixturePath, 'developer profile 设置'));
const workspace = join(fixturePath, 'workspace 项目');
await mkdir(workspace);
const sourceCwd = !executable && runtime !== join(project, 'runtime') ? join(fixturePath, 'source working directory') : project;
if (sourceCwd !== project) {
  await mkdir(sourceCwd);
  await symlink(runtime, join(sourceCwd, 'runtime'), process.platform === 'win32' ? 'junction' : 'dir');
  await symlink(join(project, 'build'), join(sourceCwd, 'build'), process.platform === 'win32' ? 'junction' : 'dir');
}
const fixture = await startNativeStepProvider();
const mcp = join(project, 'tests', 'fixtures', 'mcp-credential-server.mjs');
const engine = join(runtime, 'node', process.platform === 'win32' ? 'node.exe' : 'node');
await fixture.setup(join(profile.desktop, 'step-runtime'), `[mcp_servers.fixture]\ncommand = ${JSON.stringify(engine)}\nargs = ${JSON.stringify([mcp, join(fixturePath, 'mcp report.json')])}\n`);
await fixture.setup(profile.runtime);
await writeFile(join(profile.desktop, 'preferences.json'), JSON.stringify({ language: 'en', autoCheckUpdates: false,
  workspace, workspaces: [workspace], theme: 'light' }));
const confirmPackage = join(project, 'scripts', 'fixtures', 'native-step-package');
const bad = join(fixturePath, 'invalid fixture.mjs');
await writeFile(bad, 'export default 42;');

let app: ElectronApplication | undefined;
let appProcess: ChildProcess | undefined;
let page: Page;
let unlock: (() => void) | undefined;
let safeToClean = true;
let stage = 'ordinary-session';
let passed = false;
const timeout = 40000;
const target = executable ? 'packaged Electron' : 'source Electron';
const report = { target, platform: process.platform, arch: process.arch, electron: '', launches: 0,
  package: fingerprintNativeStepSource(prepared).sha256, runtimePin: runtimeManifest.commit,
  cliSha256: await sha256File(join(runtime, runtimeManifest.entry)),
  appAsarSha256: executable ? await sha256File(join(runtime, '../app.asar')) : undefined,
  checks: [] as string[], firstSendFailure: undefined as Record<string, unknown> | undefined };

const osEnvironment = /^(?:PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|LANG|LC_ALL|DISPLAY|XAUTHORITY|XDG_(?:RUNTIME_DIR|CURRENT_DESKTOP|DATA_HOME|CONFIG_HOME|CACHE_HOME)|DBUS_SESSION_BUS_ADDRESS)$/i;
const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => osEnvironment.test(name)));
type RuntimeStart = { launcherPid: number; cliPid?: number; native: boolean; job?: string };
const windowsJob = join(runtime, 'windows-hook-job.exe');
if (process.platform === 'win32') assert.equal(await sha256File(windowsJob), runtimeManifest.windowsHookJobSha256);
const execute = promisify(execFile);

async function verifyJob(job: string, live: boolean) {
  assert.match(job, /^Local\\DFSC-[0-9a-f-]{36}$/i);
  const probe = execute(windowsJob, ['--verify', job], { windowsHide: true, timeout: 15000, maxBuffer: 4096 });
  if (live) await assert.rejects(probe, { code: 30 }, 'The native Job must be nonempty before closing the app');
  else await probe;
}

function alive(pid: number) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid);
  try { process.kill(pid, 0); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false; throw error; }
}

async function waitForFixture<T>(label: string, check: () => T | undefined | Promise<T | undefined>, wait = 15000) {
  const deadline = Date.now() + wait;
  do {
    const result = await check();
    if (result !== undefined) return result;
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${label}`);
}

async function launch() {
  unlock = profile.lock();
  try {
    const launcher = process.platform === 'win32'
      ? { launch: (options: NonNullable<Parameters<typeof electron.launch>[0]>) => launchNativeStepElectronDirect(electron, options) }
      : electron;
    app = await launchDesktopAcceptance(launcher, { cwd: sourceCwd, executablePath: executable || undefined,
      args: [...(executable ? [] : [project]), '--disable-background-networking',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'], timeout: 60000,
      env: { ...environment, [nativeStepProfileVariable]: profile.root, DESKTOP_TEST_USER_DATA: profile.desktop,
        DESKTOP_TEST_OFFLINE_STEP_CATALOG: '1' } }, { controller: {} });
    appProcess = app.process();
  } catch (error) {
    if (error instanceof AggregateError) safeToClean = false;
    throw error;
  }
  const identity = await app.evaluate(({ app }) => ({
    packaged: app.isPackaged, executable: process.execPath, electron: process.versions.electron,
    pid: process.pid, parentPid: process.ppid,
  }));
  assert.equal(identity.pid, appProcess.pid, 'Playwright must own the Electron process itself');
  assert.equal(identity.parentPid, process.pid, 'Electron must be a direct child of the fixture profile lock owner');
  assert.equal(identity.packaged, Boolean(executable));
  if (executable) assert.equal(await realpath(identity.executable), executable);
  report.electron = identity.electron;
  report.launches++;
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor({ timeout });
  await app.evaluate(({ app }, cwd) => {
    const cp = process.getBuiltinModule('node:child_process')!;
    const path = process.getBuiltinModule('node:path')!;
    const spawn = cp.spawn;
    const starts: RuntimeStart[] = [];
    Reflect.set(app, Symbol.for('native-step-smoke-processes'), starts);
    const routeStarts = { resident: 0, workspaceCLI: 0 };
    Reflect.set(app, Symbol.for('native-step-smoke-route-starts'), routeStarts);
    cp.spawn = function (...args: Parameters<typeof spawn>) {
      const child = Reflect.apply(spawn, this, args) as ReturnType<typeof spawn>;
      if (child.pid && Array.isArray(args[1]) && args[1].includes('--desktop-resident-stdio')) routeStarts.resident++;
      if (!Array.isArray(args[1]) || typeof args[2]?.cwd !== 'string' || path.relative(cwd, args[2].cwd) !== '' || !child.pid) return child;
      let command = args[1] as string[];
      let job: string | undefined;
      const spec = command.indexOf('-Spec');
      if (spec !== -1) {
        const frame = JSON.parse(Buffer.from(command[spec + 1], 'base64').toString('utf8'));
        command = frame.args ?? [];
        job = frame.job;
      }
      if (!command.includes('--mode') || !command.some(arg => /[\\/]step[\\/]dist[\\/]bundle[\\/]step\.js$/.test(arg))) return child;
      routeStarts.workspaceCLI++;
      const start: RuntimeStart = { launcherPid: child.pid, cliPid: job ? undefined : child.pid, job,
        native: command.some(arg => /[\\/]revisions[\\/]/.test(arg)) };
      starts.push(start);
      try { Reflect.get(app, Symbol.for('native-step-first-send-worker'))?.(child, job); } catch {}
      // Observe the launcher's first JSONL line without replacing, pausing or consuming the RPC stream.
      if (job && child.stdout) {
        const stdout = child.stdout;
        let prefix = '';
        const onData = (chunk: Buffer) => {
          prefix += chunk.toString('utf8');
          const end = prefix.indexOf('\n');
          if (end < 0 && prefix.length < 512) return;
          stdout.off('data', onData);
          if (end < 0 || end >= 512) return;
          try {
            const value = JSON.parse(prefix.slice(0, end));
            if (value.type === 'dfsc_runtime_job' && value.job === job && Number.isSafeInteger(value.pid) && value.pid > 0)
              start.cliPid = value.pid;
          } catch { /* Failed launch diagnostics are handled by the Desktop transport. */ }
        };
        stdout.on('data', onData);
      }
      return child;
    } as typeof spawn;
  }, workspace);
}

function starts() {
  return app!.evaluate(({ app }) => Reflect.get(app, Symbol.for('native-step-smoke-processes')) as RuntimeStart[] | undefined);
}

let fixtureChild: number | undefined;
async function close() {
  try {
    if (app && appProcess) {
      const closing = app;
      const child = appProcess;
      let owned: RuntimeStart[] | undefined;
      try { owned = await starts(); }
      finally {
        app = undefined;
        appProcess = undefined;
        if (child.exitCode === null && child.signalCode === null) await closeDesktopFixtureAndWait(closing);
      }
      assert.ok(owned, 'Unable to certify the owned runtime processes before shutdown');
      const pids = new Set(owned.flatMap(({ launcherPid, cliPid }) => cliPid ? [launcherPid, cliPid] : [launcherPid]));
      if (fixtureChild) pids.add(fixtureChild);
      await waitForFixture('owned runtime and child exit', () => [...pids].every(pid => !alive(pid)) ? true : undefined);
      for (const { job } of owned) if (job) await verifyJob(job, false);
      fixtureChild = undefined;
    }
  } catch (error) { safeToClean = false; throw error; }
  finally { if (safeToClean) { unlock?.(); unlock = undefined; } }
}

function snapshot() { return page.evaluate(() => window.desktop.snapshot()); }
async function send(input: string) {
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill(input, { timeout });
  await submitSessionFixture(page, () => page.getByRole('button', { name: 'Send', exact: true }).click({ timeout }));
}
async function sendFirstOrdinary() {
  const before = await snapshot();
  const ipcAvailable = await app!.evaluate(installNativeStepFirstSendTrace).catch(() => false);
  await page.evaluate(() => {
    const click = { seen: false, trusted: false, inputPresent: false };
    Reflect.set(window, Symbol.for('native-step-first-send-click'), click);
    document.addEventListener('click', event => {
      if (click.seen || !(event.target instanceof Element) || !event.target.closest('.composer-action-button')) return;
      click.seen = true;
      click.trusted = event.isTrusted;
      click.inputPresent = Boolean(document.querySelector<HTMLTextAreaElement>('.composer > .composer-input')?.value.trim());
    }, { capture: true });
  }).catch(() => {});
  const stopTrace = () => app!.evaluate(({ app }) => ({
    ipc: Reflect.get(app, Symbol.for('native-step-first-send-trace'))?.(),
    routes: Reflect.get(app, Symbol.for('native-step-smoke-route-starts')),
  })).catch(() => undefined);
  try { await send(ordinaryInput); }
  catch (error) {
    const after = await snapshot().catch(() => undefined);
    const ui = await page.evaluate(() => {
      const banner = document.querySelector('.app-error-banner[role="alert"]');
      const menu = document.querySelector<HTMLButtonElement>('.composer .composer-action-button');
      return {
        click: Reflect.get(window, Symbol.for('native-step-first-send-click')),
        banner: !banner ? 'none' : banner.getAttribute('data-kind') === 'workspace' ? 'workspace' : 'error',
        button: !menu ? 'missing' : menu.disabled ? 'disabled' : 'enabled',
        preparing: menu?.getAttribute('data-action') === 'cancel',
      };
    }).catch(() => undefined);
    const trace = await stopTrace();
    report.firstSendFailure = {
      ipcAvailable, ...trace, ui,
      draftInitiallyPresent: Boolean(before.draftId),
      draftUnchanged: Boolean(before.draftId && before.draftId === after?.draftId),
      workspaceMatchesFixture: Boolean(before.preferences.workspace && relative(workspace, before.preferences.workspace) === ''),
      workspaceIssue: Boolean(before.startupWorkspaceIssue),
      isolatedTask: Boolean(before.draftTaskWorkspace),
      residentSelected: before.runtimeExecution?.active === 'resident',
      askSelected: before.permissionPreset === 'ask',
      fixtureModelAvailable: before.models.some(model => model.provider === 'fixture' && model.id === 'fixture'),
      fixtureModelSelected: before.state?.model?.provider === 'fixture' && before.state.model.id === 'fixture',
      modelIssue: Boolean(after?.state?.modelAvailabilityIssue),
      runtimeBound: Boolean(after?.runtimeId && after.state?.sessionId),
      startupModelReady: after?.state?.desktopStartup?.modelReady,
      startupTargetBound: after?.state?.desktopStartup?.targetBound,
      startupDiscovery: after?.state?.desktopStartup?.discovery,
      startupCleanupConfirmed: after?.state?.desktopStartup?.cleanupConfirmed,
      providerRequests: fixture.counts(),
      providerObservedTurn: fixture.observations.has(ordinaryInput),
    };
    console.error('Ordinary cold-send diagnostic:', JSON.stringify(report.firstSendFailure));
    throw error;
  }
  await stopTrace();
}
function settled(input: string) {
  return waitForSessionFixtureSnapshot(page, value => !value.state?.isStreaming
    && value.messages.some(message => message.role === 'assistant' && JSON.stringify(message.content).includes(`${input} done`)),
  `completed ${input}`, timeout);
}
function sessionButton(id: string) { return page.locator(`[data-reorder-id="${id}"]`).getByRole('button').first(); }
async function openSession(id: string) {
  await sessionButton(id).click({ timeout });
  return waitForSessionFixtureSnapshot(page, value => value.state?.sessionId === id && value.status === 'connected', 'bound fixture conversation', timeout);
}
async function select(sessionFile: string, source: string) {
  await profile.install(sessionFile, source, fingerprintNativeStepSource(source).sha256);
  assert.equal(profile.status()?.enabled, false, 'New revisions must start disabled');
  profile.setEnabled(true);
}

async function duration(input: string) {
  await send(input);
  const tool = await waitForSessionFixtureSnapshot(page, value => value.requests?.some(request => /parse_duration/.test(request.title ?? ''))
    || fixture.observations.get(input)?.result !== undefined, 'duration tool result or its local approval', timeout);
  if (tool.requests?.some(request => /parse_duration/.test(request.title ?? '')))
    await page.getByRole('button', { name: 'Approve this call' }).click({ timeout });
  await settled(input);
  assert.match(fixture.observations.get(input)?.result ?? '', /1\.5s = 1500 milliseconds/);
}

async function assertRejectedReopen(id: string, message: RegExp, nativeAttempts: boolean[]) {
  const count = (await starts())!.length;
  await sessionButton(id).click({ timeout });
  await page.getByRole('alert').filter({ hasText: message }).first().waitFor({ timeout });
  await delay(500);
  const current = await snapshot();
  assert.notEqual(current.status === 'connected' && current.state?.sessionId, id);
  assert.deepEqual((await starts())!.slice(count).map(start => start.native), nativeAttempts, 'Rejected startup must have no ordinary replay');
}

function checked(...checks: string[]) {
  report.checks.push(...checks);
  console.log(checks.join(', '));
}

try {
  await launch();
  await sendFirstOrdinary();
  const seeded = await settled(ordinaryInput);
  const id = seeded.state?.sessionId, file = seeded.state?.sessionFile;
  assert.ok(id && file && seeded.runtimeId);
  assert.equal(seeded.nativeStepExtension, undefined);
  await waitForFixture('ordinary session MCP handshake', async () => {
    const mcp = await page.evaluate(async runtimeId => (await window.desktop.summary(runtimeId)).mcp, seeded.runtimeId);
    return mcp.some(server => server.name === 'fixture' && server.status === 'connected') ? true : undefined;
  });
  assert.equal((await page.evaluate(runtimeId => window.desktop.clm(runtimeId), seeded.runtimeId)).sessionId, id);
  await send(writeInput);
  await page.getByRole('button', { name: 'Deny this call' }).click({ timeout });
  await settled(writeInput);
  await assert.rejects(readFile(join(workspace, 'approval.txt')), { code: 'ENOENT' });
  await send(approvedWriteInput);
  await page.getByRole('button', { name: 'Approve this call' }).click({ timeout });
  await settled(approvedWriteInput);
  assert.equal(await readFile(join(workspace, 'approval.txt'), 'utf8'), 'fixture only');
  await close();
  checked('ordinary-session', 'MCP-handshake', 'Ask-deny', 'Ask-approve', 'CLM-session');

  stage = 'official-package';
  await select(file, prepared);
  await launch();
  const native = await openSession(id);
  assert.equal(native.nativeStepExtension?.sha256, report.package);
  await page.getByRole('button', { name: 'Context', exact: true }).click({ timeout });
  await page.getByRole('tab', { name: 'Status', exact: true }).click({ timeout });
  const ownership = page.locator('.session-status-row').filter({ hasText: 'Native extension' });
  await ownership.getByText(native.nativeStepExtension!.name, { exact: true }).waitFor({ timeout });
  assert.match(await ownership.innerText(), new RegExp(report.package.slice(0, 12)));
  await page.getByRole('button', { name: 'Close context' }).click({ timeout });
  await duration(durationInput);
  const [nativeStart, ...others] = (await starts())!.filter(start => start.native);
  assert.equal(others.length, 0);
  assert.ok(nativeStart?.cliPid && alive(nativeStart.cliPid), 'The actual dedicated Step CLI must be live');
  await close();
  checked('extension-ownership', 'duration-1500ms', 'native-CLI-exit');

  stage = 'disabled-restart';
  profile.setEnabled(false);
  await launch();
  assert.equal((await openSession(id)).nativeStepExtension, undefined);
  await send(ordinaryInput);
  await settled(ordinaryInput);
  assert.equal(fixture.observations.get(ordinaryInput)?.available.includes('parse_duration'), false);
  assert.ok((await starts())!.every(start => !start.native));
  await close();
  checked('disabled-restart');

  stage = 'native-confirmation';
  await select(file, confirmPackage);
  await launch();
  await openSession(id);
  await page.evaluate(() => {
    const results: string[] = [];
    Reflect.set(window, '__nativeStepConfirmationResults', results);
    window.desktop.onEvent(event => {
      if (typeof event.message === 'string' && /^NATIVE_STEP_CONFIRM_/.test(event.message)) results.push(event.message);
    });
  });
  for (const decision of ['Confirm', 'Cancel']) {
    await send('/native-step-fixture-confirm');
    const dialog = page.getByRole('dialog', { name: 'Native fixture confirmation' });
    await dialog.getByRole('button', { name: decision, exact: true }).click({ timeout });
    await dialog.waitFor({ state: 'hidden', timeout });
  }
  await page.waitForFunction(() => Reflect.get(window, '__nativeStepConfirmationResults').length === 2);
  assert.deepEqual(await page.evaluate(() => Reflect.get(window, '__nativeStepConfirmationResults')),
    ['NATIVE_STEP_CONFIRM_ACCEPTED', 'NATIVE_STEP_CONFIRM_DECLINED']);
  await send(nextInput);
  await settled(nextInput);
  checked('RPC-confirm', 'RPC-cancel', 'next-prompt');

  if (process.platform === 'win32') {
    stage = 'windows-job-retirement';
    const [owner] = (await starts())!.filter(start => start.native);
    assert.ok(owner?.job && owner.cliPid && owner.cliPid !== owner.launcherPid, 'Expected an identified Windows runtime Job and CLI');
    await send('/native-step-fixture-child');
    const child = await waitForFixture('synthetic CLI child to write its PID', async () => {
      try { return JSON.parse(await readFile(join(workspace, 'fixture Windows child.json'), 'utf8')); }
      catch (error) { if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    });
    assert.equal(child.parent, owner.cliPid);
    assert.ok(alive(child.pid), 'The owned child must be alive before Desktop quits');
    fixtureChild = child.pid;
    await verifyJob(owner.job, true);
    assert.ok(alive(child.pid));
  }
  await close();
  if (process.platform === 'win32') checked('windows-job-and-child-retired');

  stage = 'rollback';
  profile.rollback();
  assert.equal(profile.status()?.current.sha256, report.package);
  assert.equal(profile.status()?.enabled, false);
  profile.setEnabled(true);
  await launch();
  assert.equal((await openSession(id)).nativeStepExtension?.sha256, report.package);
  await duration(rollbackDurationInput);
  await close();
  checked('rollback-digest', 'rollback-disabled-by-default', 'rollback-duration-1500ms');

  stage = 'tampered-dependency';
  await writeFile(join(profile.root, 'revisions', report.package, 'node_modules', 'ms', 'index.js'), '\n// fixture change after review\n', { flag: 'a' });
  await launch();
  await assertRejectedReopen(id, /native extension content changed/i, []);
  await close();
  checked('tamper-refused-before-CLI');

  stage = 'invalid-extension-startup';
  await select(file, bad);
  await launch();
  await assertRejectedReopen(id, /runtime exited|extension|could not open|could not reconnect/i, [true]);
  await close();
  checked('refused-extension-no-fallback');
  fixture.assertHealthy();
  passed = true;
} finally {
  try { await close(); }
  finally {
    await fixture.close();
    if (safeToClean) await removeTestProfile(fixturePath);
    else retainTestProfile(fixturePath);
    const result = JSON.stringify({ ...report, passed: passed && safeToClean, ...(passed ? {} : { failedStage: stage }) }, null, 2);
    if (evidence) await writeFile(evidence, result + '\n', { flag: 'wx' });
    console.log(result);
  }
}
