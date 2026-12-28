import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { defaultRuntimeBaseline, readRuntimeBaseline, rollbackRuntimeBaseline, windowsReleaseBaseline } from './runtime-baseline.mjs';
import { sha256, sha256File, sha256Tree } from './verification-artifacts.mjs';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';

const require = createRequire(import.meta.url);

// A new shipping pin needs its own reviewed helper policy. A candidate is
// never promoted by merely removing its preview flags or changing the default.
export async function checkWindowsRuntime(runtime, baseline, { releaseRehearsal = false } = {}) {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  const release = baseline === windowsReleaseBaseline;
  assert.ok(release || baseline === rollbackRuntimeBaseline && !releaseRehearsal, 'No approved Windows installer policy for this baseline');
  const { manifest: pin } = await readRuntimeBaseline(baseline, { releaseRehearsal });
  const bytes = await readFile(join(runtime, 'manifest.json'));
  const staged = JSON.parse(bytes);
  for (const key of ['evaluationOnly', 'runtimeCandidate', 'dailyCandidate', 'patchedTree'])
    assert.ok(!Object.hasOwn(staged, key), `Unexpected ${key} in the Windows release runtime`);
  const taskHelpers = { 'windows-resident-job.exe': 'windowsResidentJobSha256', 'windows-task-resources.exe': 'taskResourceHelperSha256' };
  if (release) {
    assert.equal(staged.runtimeRelease, baseline);
    assert.equal(staged.releaseRehearsal, releaseRehearsal ? true : undefined);
    assert.equal(staged.node, 'v24.16.0');
    assert.equal(staged.tree, pin.tree);
    assert.equal(staged.lockfileSha256, pin.lockfileSha256);
    assert.deepEqual(staged.patchSha256, pin.patches);
  } else {
    for (const key of ['runtimeRelease', 'releaseRehearsal', 'tree', 'patchSha256', 'lockfileSha256', ...Object.values(taskHelpers)])
      assert.ok(!Object.hasOwn(staged, key), `Unexpected ${key} in the Windows release runtime`);
    for (const name of Object.keys(taskHelpers))
      await assert.rejects(lstat(join(runtime, name)), { code: 'ENOENT' }, `Unexpected Windows helper: ${name}`);
  }
  assert.equal(staged.commit, pin.commit);
  assert.deepEqual(staged.upstreamCommits, release ? [] : pin.upstream.commits.map(entry => entry.sha));
  assert.deepEqual(staged.patches, [...pin.patchIds, ...(pin.platforms?.win32?.patchIds ?? [])]);
  assert.deepEqual(staged.patchedSourceHashes, { ...pin.patchedSources, ...pin.platforms?.win32?.patchedSources });
  assert.equal(staged.platform, process.platform);
  assert.equal(staged.arch, process.arch);
  assert.equal(staged.node, process.version);
  assert.equal(staged.nodeSha256, await sha256File(process.execPath));
  assert.equal(staged.entry, 'step/dist/bundle/step.js');
  for (const file of [staged.entry, 'step/dist/bundle/index.js'])
    assert.ok((await lstat(join(runtime, file))).size > 0, `Empty runtime entry: ${file}`);
  for (const [file, field] of Object.entries({
    ...(release ? taskHelpers : {}),
    'node/node.exe': 'nodeSha256', 'windows-hook-job.exe': 'windowsHookJobSha256',
    'windows-worker-read.exe': 'windowsWorkerReadSha256', 'windows-worker-edit.exe': 'windowsWorkerEditSha256',
    'worker-restricted.mjs': 'workerRestrictedSha256', 'worker-cases.cjs': 'workerCasesSha256',
  })) assert.equal(await sha256File(join(runtime, file)), staged[field], `Unexpected runtime helper: ${file}`);
  assert.equal(await sha256Tree(runtime, { excludeManifest: true }), staged.payloadSha256, 'Restage the Windows runtime: payload changed');
  if (release) return { baseline, manifestSha256: sha256(bytes), entrySha256: await sha256File(join(runtime, staged.entry)),
    ...(releaseRehearsal ? { rehearsal: true } : {}) };
}

const previewFields = ['dfscResidentPreview', 'dfscResidentCandidate', 'dfscSshPreview', 'dfscTaskPreview', 'dfscRuntimeEvaluation', 'dfscRuntimeCandidate'];
export async function checkInstallerRuntime(runtime, metadata) {
  assert.equal(process.env.DESKTOP_RUNTIME_BASELINE ?? defaultRuntimeBaseline, defaultRuntimeBaseline);
  for (const key of [...previewFields, 'dfscRuntimeRelease'])
    assert.ok(!Object.hasOwn(metadata, key), `Unexpected installer metadata: ${key}`);
  return checkWindowsRuntime(runtime, defaultRuntimeBaseline);
}

// Read only a locally built NSIS artifact. The minimal 7za bundled by electron-builder cannot read NSIS.
async function checkEmbeddedPayload(installer, output, sevenZip, expected) {
  const scratch = await mkdtemp(join(output, '.nsis-check-'));
  try {
    const extract = (...args) => execFileSync(sevenZip, args, { cwd: scratch, windowsHide: true, timeout: 300_000 });
    extract('e', '-tNsis', '-y', installer, '$PLUGINSDIR\\app-64.7z');
    extract('x', '-t7z', '-y', 'app-64.7z', 'resources\\runtime', 'resources\\app.asar', 'Desktop for Step Code.exe');
    assert.deepEqual(await packageHashes(scratch), expected, 'Embedded installer payload differs from win-unpacked');
  } finally { await removeTestProfile(scratch); }
}

async function packageHashes(app) {
  return {
    executableSha256: await sha256File(join(app, 'Desktop for Step Code.exe')),
    appAsarSha256: await sha256File(join(app, 'resources/app.asar')),
    runtimeTreeSha256: await sha256Tree(join(app, 'resources/runtime')),
  };
}

export function checkPackagedRuntimeProof(runtime, proof) {
  const { extractFile } = require('@electron/asar');
  const metadata = JSON.parse(extractFile(join(runtime, '../app.asar'), 'package.json'));
  for (const key of previewFields) assert.ok(!Object.hasOwn(metadata, key), `Unexpected packaged metadata: ${key}`);
  assert.deepEqual(metadata.dfscRuntimeRelease, proof);
}

async function checkProcessIsolation(app, proof, hashes) {
  const runtime = join(app, 'resources/runtime');
  checkPackagedRuntimeProof(runtime, proof);
  assert.deepEqual(await checkWindowsRuntime(runtime, windowsReleaseBaseline,
    { releaseRehearsal: proof.rehearsal === true }), proof);
  const executable = join(app, 'Desktop for Step Code.exe');
  assert.equal(await realpath(executable), executable, 'Expected a local unpacked executable');
  assert.deepEqual(await packageHashes(app), hashes);
  for (const args of [['--restart'], []]) {
    execFileSync(process.execPath, [join(import.meta.dirname, 'verify-v018-process-electron.mjs'), '--legacy', ...args], {
      cwd: resolve(import.meta.dirname, '..'), windowsHide: true, stdio: 'inherit',
      env: { ...process.env, DESKTOP_ACCEPTANCE_MODE: 'background', DESKTOP_VERIFY_EXE: executable },
    });
    assert.deepEqual(await packageHashes(app), hashes, 'Unpacked package changed during process acceptance');
  }
  return { mode: 'background', route: 'independent-cli', restart: true, deletion: true, quit: true, shellUnchanged: true };
}

// Both NSIS paths use the same policy. There is deliberately no caller-selectable baseline.
export async function buildWindowsInstaller({ runtime, metadata, projectDir, output, config = {} }) {
  const proof = await checkInstallerRuntime(runtime, metadata);
  const runtimeTreeSha256 = await sha256Tree(runtime);
  const sevenZip = join(process.env.ProgramFiles, '7-Zip/7z.exe');
  assert.ok((await lstat(sevenZip)).isFile(), 'Install full 7-Zip to verify the Windows installer');
  const main = await readFile(join(projectDir, metadata.main));
  if (proof) assert.ok(main.includes(Buffer.from('dfscRuntimeRelease')), 'Rebuild Desktop with the Windows release guard');
  const { build, Platform, Arch } = require('electron-builder');
  const installer = join(output, `Desktop.for.Step.Code.Setup.${metadata.version}.exe`);
  const artifacts = await build({ projectDir, targets: Platform.WINDOWS.createTarget('nsis', Arch.x64), publish: 'never',
    config: { ...config, ...(proof ? { extraMetadata: { dfscRuntimeRelease: proof } } : {}) } });
  assert.ok(artifacts.some(file => resolve(file) === installer), 'Missing newly built NSIS installer');
  const app = join(output, 'win-unpacked');
  const archive = join(app, 'resources/app.asar');
  const { extractFile } = require('@electron/asar');
  const packaged = JSON.parse(extractFile(archive, 'package.json'));
  assert.equal(packaged.version, metadata.version);
  assert.equal(packaged.main, metadata.main);
  assert.ok(extractFile(archive, packaged.main).equals(main), 'Packaged main process changed');
  for (const key of previewFields) assert.ok(!Object.hasOwn(packaged, key), `Unexpected packaged metadata: ${key}`);
  assert.deepEqual(packaged.dfscRuntimeRelease, proof);
  const hashes = await packageHashes(app);
  assert.equal(hashes.runtimeTreeSha256, runtimeTreeSha256, 'Installer runtime must match the staged files');
  assert.equal(await sha256Tree(runtime), runtimeTreeSha256, 'Staged runtime changed during packaging');
  const installerSha256 = await sha256File(installer);
  await checkEmbeddedPayload(installer, output, sevenZip, hashes);
  const processIsolation = proof ? await checkProcessIsolation(app, proof, hashes) : undefined;
  assert.equal(await sha256File(installer), installerSha256, 'Installer changed during verification');
  const report = { baseline: defaultRuntimeBaseline, version: metadata.version, installerSha256, ...hashes, embeddedPayload: true, processIsolation };
  await writeFile(join(output, 'installer-runtime.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}

if (import.meta.main && process.argv[2] === '--check-rehearsal') {
  assert.equal(process.argv.length, 4, 'Expected a rehearsal verification directory');
  const root = await realpath(process.argv[3]);
  const receipt = JSON.parse(await readFile(join(root, 'package-integrity.json'), 'utf8'));
  assert.equal(receipt.runtimeRelease?.rehearsal, true, 'Expected a rehearsal receipt');
  assert.equal(receipt.executable, 'win-unpacked/Desktop for Step Code.exe');
  const hashes = { executableSha256: receipt.sha256, appAsarSha256: receipt.appAsarSha256, runtimeTreeSha256: receipt.runtimeTreeSha256 };
  const processIsolation = await checkProcessIsolation(join(root, 'package/win-unpacked'), receipt.runtimeRelease, hashes);
  const report = { runtimeRelease: receipt.runtimeRelease, ...hashes, processIsolation };
  await writeFile(join(root, 'process-isolation.json'), JSON.stringify(report, null, 2) + '\n');
} else if (import.meta.main) {
  assert.equal(process.argv.length, 2, 'The installer always packages Desktop/runtime');
  const runtime = resolve('runtime');
  assert.equal(await realpath(runtime), runtime, 'The installer requires a local staged runtime');
  const metadata = JSON.parse(await readFile('package.json', 'utf8'));
  await buildWindowsInstaller({ runtime, metadata, projectDir: resolve('.'), output: resolve(metadata.build.directories.output) });
}
