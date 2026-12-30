import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { RpcProcess, isolatedEnvironment } from '../electron/runtime.ts';
import { SessionRuntimes, type WorkerTransport } from '../electron/session-runtimes.ts';
import { createNativeStepProfile, fingerprintNativeStepSource } from '../electron/native-step-extension.ts';
import { defaultRuntimeBaseline, readRuntimeBaseline } from './runtime-baseline.mjs';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';
import { durationInput, ordinaryInput, startNativeStepProvider } from './fixtures/native-step-provider.mjs';

const [stockArg, desktopArg, originalArg, preparedArg, ...extra] = process.argv.slice(2);
assert.ok(stockArg && desktopArg && originalArg && preparedArg && extra.length === 0,
  'Pass either --packaged-runtime <runtime directory> or <stock step.js> <patched step.js>, then official with-deps source and its prepared copy');
const packaged = stockArg === '--packaged-runtime';
let engine = process.execPath;
let desktopEntry = await realpath(resolve(desktopArg));
if (packaged) {
  const runtime = desktopEntry;
  if (process.env.DESKTOP_VERIFY_EXE) {
    const executable = await realpath(resolve(process.env.DESKTOP_VERIFY_EXE));
    const sibling = await realpath(join(dirname(executable),
      process.platform === 'darwin' ? '../Resources/runtime' : 'resources/runtime'));
    assert.equal(relative(sibling, runtime), '', 'The CLI runtime must belong to the selected Electron executable');
  }
  const staged = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
  const { manifest } = await readRuntimeBaseline(defaultRuntimeBaseline);
  assert.equal(staged.commit, manifest.commit);
  assert.equal(staged.platform, process.platform);
  assert.equal(staged.arch, process.arch);
  assert.equal(staged.entry, 'step/dist/bundle/step.js');
  desktopEntry = await realpath(join(runtime, staged.entry));
  engine = await realpath(join(runtime, 'node', process.platform === 'win32' ? 'node.exe' : 'node'));
}
const directEntry = packaged ? desktopEntry : await realpath(resolve(stockArg));
const directName = packaged ? 'Packaged standalone Step CLI' : 'Stock CLI';
const [original, prepared] = await Promise.all([originalArg, preparedArg].map(path => realpath(resolve(path))));
for (const file of ['index.ts', 'package.json', 'package-lock.json'])
  assert.deepEqual(await readFile(join(prepared, file)), await readFile(join(original, file)), `${file} must match the official example`);

const root = await realpath(await mkdtemp(join(tmpdir(), 'DFSC dependencies 验收 ')));
const profile = createNativeStepProfile(join(root, 'developer profile'));
const workspace = join(root, 'project 项目');
await mkdir(workspace);
const fixture = await startNativeStepProvider();
const desktopConfig = join(profile.desktop, 'step-runtime');
const stockConfig = join(root, 'stock config');
const rejectedStockConfig = join(root, 'stock config without dependencies');
await Promise.all([desktopConfig, stockConfig, rejectedStockConfig, profile.runtime].map(path => fixture.setup(path)));
const env = (storage: string) => isolatedEnvironment(storage, { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot });
const options = ['--no-extensions', '--no-approve', '--no-update-check'];
const rpc = new RpcProcess(event => {
  if (event.type === 'extension_ui_request' && event.method === 'confirm' && /parse.duration/i.test(`${event.title} ${event.message}`))
    rpc.respond({ id: event.id, confirmed: true });
});
const pool = new SessionRuntimes(event => {
  if (event.type === 'extension_ui_request' && event.method === 'confirm' && /parse.duration/i.test(`${event.title} ${event.message}`)) {
    const worker = pool.workers.get(event.runtimeId);
    if (worker) pool.respondToRequest(worker, { id: event.id, confirmed: true });
  }
}, undefined, { launch: () => ({ env: {}, args: options }), nativeStepExtension: target => profile.launch(target) });

async function turn(transport: Pick<WorkerTransport, 'request'>, message: string) {
  fixture.observations.delete(message);
  await transport.request('prompt', { message }, 15000);
  const deadline = Date.now() + 18000;
  while (Date.now() < deadline) {
    const { messages } = await transport.request('get_messages', {}, 10000);
    const last = messages.at(-1);
    if (last?.role === 'assistant' && JSON.stringify(last.content).includes(`${message} done`)) {
      fixture.assertHealthy();
      return;
    }
    await delay(40);
  }
  assert.fail(`Turn did not settle for ${message}`);
}

function assertDuration() {
  const observed = fixture.observations.get(durationInput);
  assert.ok(observed?.available.includes('parse_duration'));
  assert.match(observed?.result ?? '', /1\.5s = 1500 milliseconds/);
}

try {
  const missing = join(root, 'package without dependencies');
  await mkdir(missing);
  for (const file of ['index.ts', 'package.json', 'package-lock.json']) await cp(join(original, file), join(missing, file));
  assert.throws(() => fingerprintNativeStepSource(missing), /node_modules|missing/);
  const rejected = spawn(engine, [directEntry, '--mode', 'rpc', ...options, '--extension', missing],
    { cwd: workspace, env: env(rejectedStockConfig), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], signal: AbortSignal.timeout(30000) });
  let diagnostic = '';
  rejected.stderr.setEncoding('utf8').on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-32768); });
  const [exitCode] = await once(rejected, 'close');
  assert.equal(exitCode, 1);
  assert.ok(/(?:failed to load extension|Cannot find module).*ms/is.test(diagnostic),
    'The direct CLI must explicitly report the missing ms dependency');
  rpc.start(engine, directEntry, workspace, env(stockConfig), [...options, '--extension', prepared]);
  await rpc.request('get_state', {}, 30000);
  await turn(rpc, durationInput);
  assertDuration();
  console.log(`${directName} loaded the unchanged package, resolved its local ms@2.1.3, and returned 1500 ms. Missing ms failed at startup.`);
  await rpc.stop();

  const ordinary = await pool.prepare(engine, desktopEntry, workspace, env(desktopConfig));
  await turn(ordinary.rpc, ordinaryInput);
  const { sessionFile, sessionId } = await ordinary.rpc.request('get_state');
  assert.ok(sessionFile && sessionId);
  await pool.remove(ordinary);
  const selection = fingerprintNativeStepSource(prepared);
  await profile.install(sessionFile, prepared, selection.sha256);
  const other = join(import.meta.dirname, 'fixtures', 'native-step-package');
  await profile.install(sessionFile, other, fingerprintNativeStepSource(other).sha256);
  profile.rollback();
  assert.equal(profile.status()?.current.sha256, selection.sha256);
  assert.equal(profile.status()?.enabled, false);
  profile.setEnabled(true);
  const native = await pool.prepareSaved(engine, desktopEntry, workspace, env(desktopConfig), { path: sessionFile, id: sessionId });
  assert.equal(native.nativeStepExtension?.sha256, selection.sha256);
  await turn(native.rpc, durationInput);
  assertDuration();
  await pool.remove(native);
  await writeFile(join(profile.root, 'revisions', selection.sha256, 'node_modules', 'ms', 'index.js'), '// changed after review');
  await assert.rejects(pool.prepareSaved(engine, desktopEntry, workspace, env(desktopConfig), { path: sessionFile, id: sessionId }), /content changed/);
  console.log('DFSC restored the exact dependency revision on rollback, returned 1500 ms, and refused changed dependency bytes on reopen.');
} finally {
  try { await Promise.all([rpc.stop(), pool.stopAll()]); }
  catch (error) { retainTestProfile(root); throw error; }
  finally { await fixture.close(); }
  await removeTestProfile(root);
}
