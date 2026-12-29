import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import { createNativeStepProfile, fingerprintNativeStepSource, nativeStepProfileVariable } from '../electron/native-step-extension.ts';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { submitSessionFixture, waitForSessionFixtureSnapshot } from './session-fixture.mjs';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';
import { durationInput, nextInput, ordinaryInput, startNativeStepProvider, writeInput } from './fixtures/native-step-provider.mjs';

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
let failed = false;
const timeout = 40000;
const target = executable ? 'packaged Electron' : 'source Electron';
const report = { target, platform: process.platform, launches: 0, package: fingerprintNativeStepSource(prepared).sha256,
  versions: JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8')).commit };

async function launch() {
  unlock = profile.lock();
  try {
    app = await launchDesktopAcceptance(electron, { cwd: sourceCwd, executablePath: executable || undefined,
      args: [...(executable ? [] : [project]), '--disable-background-networking',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'], timeout: 60000,
      env: { ...process.env, [nativeStepProfileVariable]: profile.root, DESKTOP_TEST_USER_DATA: profile.desktop,
        DESKTOP_TEST_OFFLINE_STEP_CATALOG: '1' } }, { controller: {} });
    appProcess = app.process();
  } catch (error) {
    if (error instanceof AggregateError) safeToClean = false;
    throw error;
  }
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), Boolean(executable));
  report.launches++;
  page = await app.firstWindow();
  await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor({ timeout });
  await app.evaluate(({ app }, cwd) => {
    const cp = process.getBuiltinModule('node:child_process')!;
    const spawn = cp.spawn;
    const starts: Array<{ pid: number; native: boolean }> = [];
    Reflect.set(app, Symbol.for('native-step-smoke-processes'), starts);
    cp.spawn = function (...args: Parameters<typeof spawn>) {
      const child = Reflect.apply(spawn, this, args) as ReturnType<typeof spawn>;
      if (!Array.isArray(args[1]) || args[2]?.cwd !== cwd || !child.pid) return child;
      let command = args[1] as string[];
      const spec = command.indexOf('-Spec');
      if (spec !== -1) {
        const frame = JSON.parse(Buffer.from(command[spec + 1], 'base64').toString('utf8'));
        command = frame.args ?? [];
      }
      if (command.includes('--mode') && command.some(arg => /[\\/]step[\\/]dist[\\/]bundle[\\/]step\.js$/.test(arg)))
        starts.push({ pid: child.pid, native: command.some(arg => /[\\/]revisions[\\/]/.test(arg)) });
      return child;
    } as typeof spawn;
  }, workspace);
}

function starts() {
  return app!.evaluate(({ app }) => Reflect.get(app, Symbol.for('native-step-smoke-processes')) as Array<{ pid: number; native: boolean }>);
}

async function close() {
  try {
    if (app && appProcess) {
      const closing = app;
      const child = appProcess;
      const owned = await starts().catch(error => {
        if (child.exitCode !== null || child.signalCode !== null) return [];
        throw error;
      }) ?? [];
      app = undefined;
      appProcess = undefined;
      if (child.exitCode === null && child.signalCode === null) await closeDesktopFixtureAndWait(closing);
      for (const { pid } of owned) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, `CLI ${pid} must exit with Desktop`);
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
function select(sessionFile: string, source: string) {
  return profile.install(sessionFile, source, fingerprintNativeStepSource(source).sha256).then(() => profile.setEnabled(true));
}

try {
  await launch();
  await send(ordinaryInput);
  const seeded = await settled(ordinaryInput);
  const id = seeded.state?.sessionId, file = seeded.state?.sessionFile;
  assert.ok(id && file && seeded.runtimeId);
  assert.equal(seeded.nativeStepExtension, undefined);
  const legacy = await page.evaluate(async runtimeId => ({ mcp: (await window.desktop.summary(runtimeId)).mcp,
    clm: await window.desktop.clm(runtimeId) }), seeded.runtimeId);
  assert.ok(legacy.mcp.some(server => server.name === 'fixture' && server.status === 'connected'));
  assert.equal(legacy.clm.sessionId, id);
  await send(writeInput);
  await page.getByRole('button', { name: 'Deny this call' }).click({ timeout });
  await settled(writeInput);
  await assert.rejects(readFile(join(workspace, 'approval.txt')), { code: 'ENOENT' });
  console.log('Ordinary Desktop session, MCP handshake, Ask denial and CLM snapshot passed.');
  await close();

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
  await send(durationInput);
  const tool = await waitForSessionFixtureSnapshot(page, value => value.requests?.some(request => /parse_duration/.test(request.title ?? ''))
    || fixture.observations.get(durationInput)?.result !== undefined, 'duration tool result or its local approval', timeout);
  if (tool.requests?.some(request => /parse_duration/.test(request.title ?? '')))
    await page.getByRole('button', { name: 'Approve this call' }).click({ timeout });
  await settled(durationInput);
  assert.match(fixture.observations.get(durationInput)?.result ?? '', /1\.5s = 1500 milliseconds/);
  assert.equal((await starts()).filter(start => start.native).length, 1);
  await close();
  console.log('Desktop rendered native extension ownership and the official package returned 1500 ms. Its CLI exited.');

  profile.setEnabled(false);
  await launch();
  assert.equal((await openSession(id)).nativeStepExtension, undefined);
  await send(ordinaryInput);
  await settled(ordinaryInput);
  assert.equal(fixture.observations.get(ordinaryInput)?.available.includes('parse_duration'), false);
  assert.ok((await starts()).every(start => !start.native));
  await close();
  console.log('Disable and restart restored the ordinary tool catalog.');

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
  await close();
  console.log('Native RPC confirmation accepted and cancelled through Desktop dialogs. The next prompt completed.');

  await select(file, bad);
  await launch();
  const launchCount = (await starts()).length;
  await sessionButton(id).click({ timeout });
  await page.getByRole('alert').filter({ hasText: /runtime exited|extension|could not open|could not reconnect/i }).first().waitFor({ timeout });
  await delay(500);
  assert.notEqual((await snapshot()).status === 'connected' && (await snapshot()).state?.sessionId, id);
  assert.deepEqual((await starts()).slice(launchCount).map(start => start.native), [true], 'Refused native startup must have no ordinary replay');
  await close();
  fixture.assertHealthy();
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  failed = true;
  throw error;
} finally {
  try { await close(); }
  finally {
    await fixture.close();
    if (safeToClean && !failed) await removeTestProfile(fixturePath);
    else retainTestProfile(fixturePath);
  }
}
