// Run from Desktop against a trusted local background package, never a daily installation.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp as createEvidence, readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { candidateRuntimeBaseline, evaluationRuntimeBaseline, readRuntimeBaseline } from '../../Desktop/scripts/runtime-baseline.mjs';
import { mkdtemp } from '../../Desktop/scripts/test-profile.mjs';
import { sha256File, sha256Tree } from '../../Desktop/scripts/verification-artifacts.mjs';
import { verifyUsageWorker } from '../../Desktop/scripts/verify-usage-worker.mjs';
import { verifyInputs, verifyUpgrade } from './verify-upgrade.mjs';

assert.equal(process.version, 'v24.16.0');
const [requested, ...args] = process.argv.slice(2);
const dedicated = args[0] === '--runtime-candidate';
const [mode, ...checks] = dedicated ? args.slice(1) : args;
const audit = dedicated && mode === '--audit';
const features = dedicated && mode === '--features';
assert.ok(requested && isAbsolute(requested) && (!mode || mode === '--regression'
  || dedicated && ['--compare', '--features'].includes(mode) && !checks.length || audit && checks.length === 4),
  'Pass the absolute package output directory [--runtime-candidate] [--regression [checks...] | --compare | --features | --audit acceptance-* comparison-* features-* regression-*]');
const desktop = fileURLToPath(new URL('../../Desktop/', import.meta.url));
const require = createRequire(join(desktop, 'package.json'));
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const output = await realpath(requested);
const receipt = await json(join(output, 'package-integrity.json'));
const candidate = await json(new URL('manifest.json', import.meta.url));
const { manifest: pin } = await readRuntimeBaseline(dedicated ? candidateRuntimeBaseline : evaluationRuntimeBaseline,
  { allowEvaluation: !dedicated, allowCandidate: dedicated });
const app = join(output, 'package/win-unpacked');
const exe = join(app, 'Desktop for Step Code.exe');
const archive = join(app, 'resources/app.asar');
const runtime = join(app, 'resources/runtime');
const manifest = await json(join(runtime, 'manifest.json'));
const { extractFile } = require('@electron/asar');
const checkPackage = async () => {
  assert.equal(await sha256File(exe), receipt.sha256);
  assert.equal(await sha256File(archive), receipt.appAsarSha256);
  assert.equal(await sha256Tree(runtime), receipt.runtimeTreeSha256);
  const manifestSha256 = await sha256File(join(runtime, 'manifest.json'));
  const metadata = JSON.parse(extractFile(archive, 'package.json'));
  const proof = dedicated ? { manifestSha256, entrySha256: await sha256File(join(runtime, 'step/dist/bundle/step.js')) } : undefined;
  assert.deepEqual(receipt.runtimeCandidate, proof);
  assert.deepEqual(metadata.dfscRuntimeCandidate, proof);
  assert.equal(receipt.evaluationManifestSha256, dedicated ? undefined : manifestSha256);
  assert.equal(metadata.dfscRuntimeEvaluation, dedicated ? undefined : manifestSha256);
  assert.equal(metadata.dfscResidentPreview, dedicated ? undefined : true);
  assert.equal(metadata.dfscResidentCandidate, undefined);
  assert.equal(metadata.dfscTaskPreview, undefined);
  assert.ok(extractFile(archive, metadata.main).equals(await readFile(join(desktop, 'dist/main.cjs'))));
};
await checkPackage();
assert.deepEqual(manifest.patchSha256, pin.patches);
assert.deepEqual(manifest.patchedSourceHashes, pin.patchedSources);
assert.deepEqual(manifest.patches, pin.patchIds);
assert.equal(manifest.commit, pin.commit);
assert.equal(manifest.tree, pin.tree);
assert.equal(manifest.evaluationOnly, dedicated ? undefined : true);
assert.equal(manifest.runtimeCandidate, dedicated ? candidateRuntimeBaseline : undefined);
assert.equal(manifest.lockfileSha256, pin.lockfileSha256);
assert.equal(manifest.payloadSha256, await sha256Tree(runtime, { excludeManifest: true }));
const previous = mode === '--regression' || features ? undefined : await verifyInputs(runtime, candidate, dedicated);
const files = ['long-session-runtime', 'compaction-settings-runtime', 'execution-outcomes-runtime',
  'summary-runtime', 'cron-owner-runtime'].map(name => join(desktop, `tests/${name}.test.ts`));
const testHashes = () => Promise.all(files.map(async file => ({ name: basename(file), sha256: await sha256File(file) })));

if (audit) {
  const { auditEvidence } = await import('../v030-candidate/audit-evidence.mjs');
  await auditEvidence({ output, checks, desktop, receipt, manifest, previous, tests: await testHashes() });
} else await runChecks();

async function runChecks() {
  const prefix = features ? 'features-' : mode === '--compare' ? 'comparison-' : mode ? 'regression-' : 'acceptance-';
  const evidence = await createEvidence(join(output, prefix));
  const profile = await mkdtemp(join(output, 'control-'));
  const parent = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles.*|programw6432|processor_architecture)$/i.test(key))),
    HOME: profile, APPDATA: profile, LOCALAPPDATA: profile, STEPCODE_DISABLE_TELEMETRY: '1',
    TEMP: output, TMP: output, TMPDIR: output,
  };
  if (mode === '--compare') return compare(evidence, parent);
  if (features) {
    const script = new URL('../v030-candidate/verify-features.mjs', import.meta.url);
    const scriptSha256 = await sha256File(script);
    const { verifyFeatures } = await import(script.href);
    const results = await verifyFeatures({ runtime, profile, parent });
    await checkPackage();
    assert.equal(await sha256File(script), scriptSha256);
    await writeFile(join(evidence, 'features.json'), JSON.stringify({
      runtimeTreeSha256: receipt.runtimeTreeSha256, runtimeCandidate: receipt.runtimeCandidate, scriptSha256, results,
    }, null, 2) + '\n', { flag: 'wx' });
    console.log(`Passed: ${evidence}`);
    return;
  }
  if (mode === '--regression') {
    const { verifyRegression } = await import('./verify-regression.mjs');
    return verifyRegression({ checks, desktop, exe, evidence, parent, receipt, checkPackage, dedicated });
  }
  await verifyCore(evidence, profile, parent);
}

async function compare(evidence, parent) {
  const { passedChecks } = await import('../v030-candidate/audit-evidence.mjs');
  // These tests resolve runtime/ relative to cwd. Never stage either side over Desktop/runtime.
  assert.equal(basename(previous), 'runtime', 'For --compare use a separate v018 control directory named runtime');
  const controlHash = await sha256Tree(previous);
  const tests = await testHashes();
  const reports = {};
  const names = {};
  for (const [side, dir] of [['v018', previous], ['candidate', runtime]]) {
    const home = await mkdtemp(join(output, `protocol-${side}-`));
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href,
      '--test', '--test-reporter=tap', '--test-concurrency=1', ...files], {
      cwd: dirname(dir), windowsHide: true, encoding: 'utf8',
      env: { ...parent, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMPDIR: home, TMP: home, TEMP: home,
        DFSC_TEST_RUNTIME_CANDIDATE: side === 'candidate' ? '1' : '0', DFSC_TEST_ROLLBACK_V018: side === 'v018' ? '1' : '0' },
    });
    if (result.error) throw result.error;
    const tap = result.stdout;
    const report = join(evidence, `${side}.tap`);
    await writeFile(report, tap, { flag: 'wx' });
    assert.equal(result.status, 0, `${side} failed; see ${report}\n${result.stderr}`);
    names[side] = passedChecks(tap, tests.length);
    const passed = names[side].length;
    reports[side] = { passed, sha256: await sha256File(report) };
    console.log(`${side}: ${passed} protocol checks passed`);
  }
  assert.deepEqual(names.candidate, names.v018, 'The two sides did not run the same checks');
  assert.deepEqual(await testHashes(), tests, 'Protocol tests changed during comparison');
  assert.equal(await sha256Tree(previous), controlHash);
  await checkPackage();
  await writeFile(join(evidence, 'comparison.json'), JSON.stringify({
    controlHash, runtimeTreeSha256: receipt.runtimeTreeSha256, tree: manifest.tree, reports,
    tests,
  }, null, 2) + '\n', { flag: 'wx' });
  console.log(`Passed: ${evidence}`);
}

async function verifyCore(evidence, profile, parent) {
  const run = (node, args, env, cwd) => execFileSync(node, args, { cwd, env, windowsHide: true, stdio: 'inherit' });
  const node = join(runtime, 'node/node.exe');
  const offline = { ...parent, USERPROFILE: profile };
  // Exercise the worker directly: the SDK can silently fall back to in-process resizing.
  run(node, ['--input-type=module', '-e', `
  import assert from 'node:assert/strict';
  import { once } from 'node:events';
  import { readFileSync } from 'node:fs';
  import { Worker } from 'node:worker_threads';
  import { createRequire } from 'node:module';
  const worker = new Worker('./step/dist/bundle/chunks/image-resize-worker.js', { execArgv: [] });
  const exit = once(worker, 'exit');
  worker.postMessage({ inputBytes: readFileSync('../icon.png'), mimeType: 'image/png',
    options: { maxWidth: 32, maxHeight: 32 } });
  const [reply] = await once(worker, 'message', { signal: AbortSignal.timeout(15000) });
  assert.deepEqual(await exit, [0]);
  assert.ok(reply.result?.wasResized && reply.result.width === 32 && reply.result.height === 32, reply.error);
  const adapter = createRequire(import.meta.url)('./remote/lark-adapter.cjs');
  for (const key of ['Client', 'LarkRegistration', 'LarkApi', 'LarkInboundGate', 'WSClient', 'EventDispatcher'])
    assert.equal(typeof adapter[key], 'function', key);
  const gate = new adapter.LarkInboundGate('bot');
  const event = { sender: { sender_id: { open_id: 'local' } }, message: { chat_type: 'p2p', message_type: 'text',
    message_id: 'one', chat_id: 'chat', create_time: Date.now(), content: '{"text":"fixture"}' } };
  assert.equal(gate.accept(event).action, 'accept');
  assert.equal(gate.accept(event).action, 'ignore');
  gate.close();
  console.log('Packaged image worker and offline Lark adapter passed');
  `], offline, runtime);
  await verifyUsageWorker(runtime, true);
  await verifyUpgrade({ runtime, profile, parent: offline, candidate, dedicated,
    prelude: code => `--import=data:text/javascript;base64,${Buffer.from(code).toString('base64')}` });
  const env = { ...parent, DESKTOP_ACCEPTANCE_MODE: 'background', DESKTOP_VERIFY_EXE: exe, DESKTOP_VERIFY_OUTPUT: evidence };
  run(process.execPath, ['scripts/verify-background-desktop.mjs', ...(dedicated ? ['--runtime-candidate'] : [])], env, desktop);
  const routes = [];
  for (const route of dedicated ? ['--legacy'] : ['--legacy', '--resident']) {
    run(process.execPath, ['scripts/verify-v018-process-electron.mjs', '--restart', route], env, desktop);
    routes.push(route);
  }
  await checkPackage();
  await writeFile(join(evidence, 'acceptance.json'), JSON.stringify({
    exeSha256: receipt.sha256, appAsarSha256: receipt.appAsarSha256, runtimeTreeSha256: receipt.runtimeTreeSha256,
    tree: manifest.tree, runtimeCandidate: manifest.runtimeCandidate,
    background: await json(join(evidence, 'results.json')), restart: routes,
    workers: ['usage', 'sqlite', 'image'], lark: 'offline', rollback: 'frozen v018 profile', provider: 'loopback fixture',
  }, null, 2) + '\n', { flag: 'wx' });
  console.log(`Passed: ${evidence}`);
}
