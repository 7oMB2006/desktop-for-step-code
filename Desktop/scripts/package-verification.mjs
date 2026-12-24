import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, lstat, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { candidateRuntimeBaseline, defaultRuntimeBaseline, evaluationRuntimeBaseline, readRuntimeBaseline, residentRuntimeBaseline, windowsReleaseBaseline } from './runtime-baseline.mjs';
import { inventoryFiles, sha256 as hash, sha256Tree } from './verification-artifacts.mjs';
import { acceptanceContract } from '../electron/acceptance-mode.mjs';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repository = dirname(desktop);
const [requested, ...flags] = process.argv.slice(2);
const dirOnly = flags.includes('--dir');
const candidate = flags.includes('--resident-candidate');
const evaluation = flags.includes('--runtime-evaluation');
const dedicated = flags.includes('--runtime-candidate');
const releaseRehearsal = flags.includes('--rehearse-v030');
const sshPreview = flags.includes('--ssh-preview');
assert.equal(process.platform, 'win32', 'This verification package currently targets Windows');
assert.ok(requested && isAbsolute(requested), 'Pass a new absolute package output directory');
assert.ok(new Set(flags).size === flags.length && flags.every(flag => ['--dir', '--resident-candidate', '--runtime-evaluation', '--runtime-candidate', '--rehearse-v030', '--ssh-preview'].includes(flag)),
  'Expected an absolute output path followed by optional --dir and --resident-candidate, --runtime-evaluation, --runtime-candidate, --rehearse-v030 or --ssh-preview');
assert.ok(!releaseRehearsal || dirOnly && flags.length === 2, 'Release rehearsal requires --dir without any other package mode');
assert.ok(!dedicated || (dirOnly && !candidate && !evaluation), 'Runtime candidate requires --dir without any other package mode');
assert.ok(!evaluation || (dirOnly && !candidate), 'Runtime evaluation requires --dir without --resident-candidate');
assert.ok(!candidate || dirOnly, 'The resident candidate requires --dir and cannot produce an installer');
const output = resolve(requested);
const contains = (parent, child) => {
  const path = relative(parent, child);
  return !path || !path.startsWith('..') && !isAbsolute(path);
};
assert.ok(!contains(repository, output) && !contains(output, repository), 'Output must be outside the source checkout');
assert.equal(await realpath(dirname(output)), dirname(output), 'Output parent must be canonical and already exist');
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const { name: baseline, manifest: pin, patchFile } = await readRuntimeBaseline(releaseRehearsal ? windowsReleaseBaseline : undefined,
  { allowEvaluation: evaluation, allowCandidate: dedicated, releaseRehearsal });
const release = baseline === windowsReleaseBaseline;
const layered = evaluation || dedicated || release;
const isolated = candidate || evaluation || dedicated || releaseRehearsal || sshPreview;
assert.equal(baseline === candidateRuntimeBaseline, dedicated, 'Select the dedicated runtime candidate for --runtime-candidate');
assert.equal(baseline === evaluationRuntimeBaseline, evaluation, 'Select the public runtime for --runtime-evaluation');
const resident = baseline === residentRuntimeBaseline;
const preview = resident && !candidate;
assert.ok(!sshPreview || dirOnly && !resident && flags.length === 2, 'The SSH preview requires --dir and a non-resident runtime');
assert.ok(!candidate || resident, `The resident candidate requires the ${residentRuntimeBaseline} runtime baseline`);
const git = (...args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim();
if (resident) {
  assert.ok(dirOnly, 'The resident preview must be packaged as an unpacked app, not an installer');
  assert.equal(git('status', '--porcelain', '--untracked-files=no'), '', 'Build the resident package from a committed source tree');
}
const requestedRuntime = process.env.DESKTOP_VERIFY_RUNTIME;
if (releaseRehearsal || baseline !== defaultRuntimeBaseline) assert.ok(requestedRuntime, 'Pass DESKTOP_VERIFY_RUNTIME for the non-default staged runtime');
if (requestedRuntime) assert.ok(isAbsolute(requestedRuntime), 'Pass an absolute DESKTOP_VERIFY_RUNTIME directory');
const runtime = await realpath(requestedRuntime ?? join(desktop, 'runtime'));
if (layered && isolated) assert.ok(!contains(repository, runtime), 'Layered runtime requires external staging');
const terminalRuntime = await realpath(join(desktop, 'terminal-runtime'));
const electronDist = await realpath(join(desktop, 'node_modules/electron/dist'));
for (const input of [runtime, terminalRuntime, electronDist])
  assert.ok(!contains(input, output) && !contains(output, input), 'Output must not overlap shared package inputs');
const manifestBytes = await readFile(join(runtime, 'manifest.json'));
const manifest = JSON.parse(manifestBytes.toString('utf8'));
assert.equal(manifest.evaluationOnly, evaluation ? true : undefined, 'Unexpected runtime evaluation status');
assert.equal(manifest.runtimeCandidate, dedicated ? baseline : undefined, 'Unexpected runtime candidate status');
assert.equal(manifest.runtimeRelease, release ? baseline : undefined, 'Unexpected Windows release status');
assert.equal(manifest.releaseRehearsal, releaseRehearsal ? true : undefined, 'Unexpected release rehearsal status');
if (layered) {
  assert.equal(manifest.dailyCandidate, undefined);
  assert.deepEqual(manifest.upstreamCommits, []);
  assert.equal(manifest.entry, 'step/dist/bundle/step.js');
  assert.equal(manifest.node, 'v24.16.0');
  assert.equal(manifest.tree, pin.tree);
  assert.equal(manifest.lockfileSha256, pin.lockfileSha256);
  assert.deepEqual(manifest.patchSha256, pin.patches);
  assert.equal(await sha256Tree(runtime, { excludeManifest: true }), manifest.payloadSha256,
    release ? 'Staged release payload changed' : dedicated ? 'Staged candidate payload changed' : 'Staged evaluation payload changed');
}
assert.equal(manifest.commit, pin.commit);
assert.deepEqual(manifest.patchedSourceHashes, { ...pin.patchedSources, ...pin.platforms?.win32?.patchedSources });
if (pin.patchIds) assert.deepEqual(manifest.patches, [...pin.patchIds, ...(pin.platforms?.win32?.patchIds ?? [])]);
assert.equal(manifest.platform, 'win32');
assert.equal(manifest.arch, 'x64');
assert.equal(hash(await readFile(join(runtime, 'node/node.exe'))), manifest.nodeSha256);
const helpers = {};
const copiedHelpers = ['admin.mjs', 'windows-runtime-job.ps1', 'capability-admin.mjs', 'capability-failure.mjs',
  'marketplace-refresh.mjs', 'capability-settings.mjs', 'plugin-files.mjs', 'plugin-read-scope.mjs', 'plugin-release.mjs',
  'plugin-hooks.mjs', 'hooks-schema.mjs', 'hook-runtime-schema.mjs',
  'theme-composition.mjs', 'plugin-update.mjs', 'plugin-schema-update.mjs', 'plugin-configuration.mjs',
  'session-import.mjs', 'session-history.mjs', 'session-search.mjs', 'steppage-config.mjs', 'usage-overview.mjs',
  'usage-ledger.cjs', 'usage-ledger-overview.mjs',
  'desktop-sessions.mjs', 'desktop-remote.mjs', 'desktop-web-search.mjs', 'native-step-search.mjs', 'subagent-definitions.mjs',
  'runtime-compile-cache.mjs', 'remote-channel.mjs',
  'remote-channel-core.mjs', 'remote-media-channel.mjs', 'remote-card.mjs', 'remote-form.mjs'];
for (const name of copiedHelpers) {
  const bytes = await readFile(join(runtime, name));
  assert.equal(hash(bytes), hash(await readFile(join(desktop, 'electron', name))),
    `Runtime helper must match this checkout: ${name}`);
  helpers[name] = hash(bytes);
}
for (const name of [...(baseline === 'v017' ? [] : ['account-refresh.mjs']),
  'compaction-configuration.mjs', 'project-instructions.mjs', 'remote-markdown.mjs',
  'session-reading-worker.mjs', 'session-import-sources.mjs']) {
  const bytes = await readFile(join(runtime, name));
  assert.ok(bytes.length > 0, `Missing bundled runtime helper: ${name}`);
  helpers[name] = hash(bytes);
}
const windowsHookJob = 'windows-hook-job.exe';
const hookJobHash = hash(await readFile(join(runtime, windowsHookJob)));
assert.equal(hookJobHash, manifest.windowsHookJobSha256, 'Staged Windows hook job must match its runtime manifest');
helpers[windowsHookJob] = hookJobHash;
if (resident || layered) {
  const helper = 'windows-resident-job.exe';
  helpers[helper] = hash(await readFile(join(runtime, helper)));
  assert.equal(helpers[helper], manifest.windowsResidentJobSha256, 'Staged resident Job helper must match its runtime manifest');
}
if (layered) {
  for (const [file, field] of Object.entries({
    'windows-task-resources.exe': 'taskResourceHelperSha256', 'windows-worker-read.exe': 'windowsWorkerReadSha256',
    'windows-worker-edit.exe': 'windowsWorkerEditSha256', 'worker-restricted.mjs': 'workerRestrictedSha256',
    'worker-cases.cjs': 'workerCasesSha256',
  })) {
    helpers[file] = hash(await readFile(join(runtime, file)));
    assert.equal(helpers[file], manifest[field], `Staged runtime helper: ${file}`);
  }
}
let candidateMetadata;
const evaluationHash = evaluation ? hash(manifestBytes) : undefined;
const runtimeProof = dedicated ? {
  manifestSha256: hash(manifestBytes), entrySha256: hash(await readFile(join(runtime, manifest.entry))),
} : undefined;
const runtimeTreeSha256 = !dirOnly || candidate || layered ? await sha256Tree(runtime) : undefined;
if (candidate) {
  assert.equal(manifest.entry, 'step/dist/bundle/step.js', 'The resident candidate requires the staged Step Code entry');
  candidateMetadata = {
    manifestSha256: hash(manifestBytes),
    entrySha256: hash(await readFile(join(runtime, manifest.entry))),
    windowsRuntimeJobSha256: helpers['windows-runtime-job.ps1'],
  };
}
const stepBundleTreeSha256 = resident || layered ? await sha256Tree(dirname(join(runtime, manifest.entry))) : undefined;
const sourcePackage = await json(join(desktop, 'package.json'));
const { dependencies, devDependencies, pnpm, packageManager, scripts, build: config, ...metadata } = sourcePackage;
assert.ok(!Object.hasOwn(metadata, 'dfscSshPreview'), 'SSH preview metadata must be generated by the packager');
assert.ok(!Object.hasOwn(metadata, 'dfscResidentPreview') && !Object.hasOwn(metadata, 'dfscResidentCandidate'),
  'Resident package metadata must be generated by the packager');
assert.ok(!Object.hasOwn(metadata, 'dfscRuntimeEvaluation') && !Object.hasOwn(metadata, 'dfscTaskPreview')
  && !Object.hasOwn(metadata, 'dfscRuntimeCandidate') && !Object.hasOwn(metadata, 'dfscRuntimeRelease'),
  'Evaluation metadata must be generated by the packager');
if (dedicated) assert.ok((await readFile(join(desktop, metadata.main))).includes(Buffer.from('dfscRuntimeCandidate')),
  'Rebuild Desktop with the dedicated runtime candidate guard');
if (evaluation) assert.ok((await readFile(join(desktop, metadata.main))).includes(Buffer.from('dfscRuntimeEvaluation')),
  'Rebuild Desktop with the background evaluation guard');
let releaseProof;
if (!dirOnly || release) {
  const { checkInstallerRuntime, checkWindowsRuntime } = await import('./release-runtime.mjs');
  releaseProof = releaseRehearsal ? await checkWindowsRuntime(runtime, baseline, { releaseRehearsal })
    : await checkInstallerRuntime(runtime, metadata);
  if (release) assert.ok((await readFile(join(desktop, metadata.main))).includes(Buffer.from('dfscRuntimeRelease')),
    'Rebuild Desktop with the Windows release guard');
}

await mkdir(output);
const stage = join(output, 'build-app');
await mkdir(stage);
for (const name of ['dist', 'build', 'scripts'])
  await cp(join(desktop, name), join(stage, name), { recursive: true, errorOnExist: true, force: false });
for (const [name, source] of [['runtime', runtime], ['terminal-runtime', terminalRuntime]])
  await symlink(source, join(stage, name), 'junction');
await writeFile(join(stage, 'package.json'), JSON.stringify({
  ...metadata, ...(preview || evaluation ? { dfscResidentPreview: true } : candidate ? { dfscResidentCandidate: candidateMetadata } : {}),
  dfscRuntimeEvaluation: evaluationHash, dfscRuntimeCandidate: runtimeProof,
  dfscRuntimeRelease: dirOnly ? releaseProof : undefined,
  ...(sshPreview ? { dfscSshPreview: true } : {}),
}, null, 2) + '\n');

const built = await inventoryFiles(join(stage, 'dist'));
const files = execFileSync('git', ['ls-files', '--cached', ...(resident ? [] : ['--others', '--exclude-standard']), '-z', 'Desktop',
  ...(layered ? [dirname(patchFile), `patches/${baseline}`, 'scripts/apply-step-code-desktop-patch.mjs'] : [])],
  { cwd: repository, encoding: 'utf8' }).split('\0').filter(Boolean);
const sourceHashes = {};
for (const path of [...new Set(files)]) sourceHashes[path] = hash(await readFile(join(repository, path)));
const receipt = {
  kind: releaseRehearsal ? 'local-background-release-rehearsal' : dedicated ? 'local-background-runtime-candidate' : evaluation ? 'local-background-runtime-evaluation' :
    candidate ? 'local-unpublished-unsigned-resident-candidate' : 'local-unpublished-unsigned-verification',
  builtAt: new Date().toISOString(),
  desktopBase: git('rev-parse', 'HEAD'),
  includesUncommittedChanges: git('status', '--porcelain=v1', resident ? '--untracked-files=no' : '--untracked-files=all') !== '',
  ...(sshPreview ? { sshPreview: true } : {}),
  runtime: manifest, desktopRuntimeHelpers: helpers, stepBundleTreeSha256, runtimeTreeSha256,
  ...(candidate ? { residentCandidate: candidateMetadata } : {}), runtimeCandidate: runtimeProof, runtimeRelease: releaseProof,
  sourceHashes, distHashes: built,
  scope: 'Pinned staged runtime with current Desktop helpers. No real-account acceptance.',
};
await writeFile(join(output, 'source-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
const require = createRequire(join(desktop, 'package.json'));
const { build, Platform, Arch } = require('electron-builder');
const packageOutput = join(output, 'package');
const buildConfig = { ...config, ...(isolated ? { publish: null } : {}), npmRebuild: false, electronVersion: devDependencies.electron,
  ...(sshPreview ? { appId: 'community.stepcode.desktop.ssh-preview' } : {}),
  electronDist, directories: { output: packageOutput } };
let installerReport;
if (dirOnly) {
  await build({ projectDir: stage, targets: Platform.WINDOWS.createTarget('dir', Arch.x64), publish: 'never', config: buildConfig });
} else {
  const { buildWindowsInstaller } = await import('./release-runtime.mjs');
  installerReport = await buildWindowsInstaller({ runtime, metadata, projectDir: stage, output: packageOutput, config: buildConfig });
}
const resources = join(packageOutput, 'win-unpacked/resources');
const appAsar = join(resources, 'app.asar');
const { extractFile } = require('@electron/asar');
const packagedMetadata = JSON.parse(extractFile(appAsar, 'package.json').toString());
assert.equal(packagedMetadata.dfscSshPreview, sshPreview ? true : undefined);
assert.ok(extractFile(appAsar, packagedMetadata.main).includes(Buffer.from(`"${acceptanceContract}"`)),
  'Packaged app must implement the desktop acceptance launch contract');
assert.equal(packagedMetadata.dfscResidentPreview, preview || evaluation ? true : undefined,
  'Packaged preview profile guard must not depend on the staged runtime');
assert.equal(packagedMetadata.dfscRuntimeEvaluation, evaluationHash);
assert.deepEqual(packagedMetadata.dfscRuntimeCandidate, runtimeProof);
assert.deepEqual(packagedMetadata.dfscRuntimeRelease, releaseProof);
assert.equal(packagedMetadata.dfscTaskPreview, undefined);
assert.deepEqual(packagedMetadata.dfscResidentCandidate, candidateMetadata, 'Packaged resident candidate authorization');
for (const [key, expected] of Object.entries(built)) {
  const resource = config.extraResources.find(item =>
    `dist/${key}` === item.from || `dist/${key}`.startsWith(`${item.from}/`));
  const bytes = resource
    ? await readFile(join(resources, resource.to, relative(resource.from, `dist/${key}`)))
    : extractFile(appAsar, join('dist', ...key.split('/')));
  assert.equal(hash(bytes), expected, `Packaged Desktop artifact: ${key}`);
}
const packagedRuntime = join(resources, 'runtime');
for (const [name, expected] of Object.entries(helpers))
  assert.equal(hash(await readFile(join(packagedRuntime, name))), expected, `Packaged helper: ${name}`);
assert.deepEqual(await json(join(packagedRuntime, 'manifest.json')), manifest);
assert.equal(hash(await readFile(join(packagedRuntime, 'node/node.exe'))), manifest.nodeSha256);
const stepBundleSha256 = hash(await readFile(join(packagedRuntime, manifest.entry)));
assert.equal(stepBundleSha256, hash(await readFile(join(runtime, manifest.entry))));
if (resident || layered) assert.equal(await sha256Tree(dirname(join(packagedRuntime, manifest.entry))), stepBundleTreeSha256);
if (dedicated) {
  assert.equal(hash(await readFile(join(packagedRuntime, 'manifest.json'))), runtimeProof.manifestSha256);
  assert.equal(stepBundleSha256, runtimeProof.entrySha256);
}
if (candidate) {
  assert.equal(hash(await readFile(join(packagedRuntime, 'manifest.json'))), candidateMetadata.manifestSha256);
  assert.equal(stepBundleSha256, candidateMetadata.entrySha256);
}
if (runtimeTreeSha256) {
  assert.equal(await sha256Tree(packagedRuntime), runtimeTreeSha256,
    dirOnly ? 'Packaged resident runtime must match the staged files' : 'Installer runtime must match the staged files');
}
if (isolated) {
  await assert.rejects(lstat(join(resources, 'app-update.yml')), { code: 'ENOENT' },
    'The isolated package must not include an update feed configuration');
}
const artifact = dirOnly ? 'win-unpacked/Desktop for Step Code.exe' : `Desktop.for.Step.Code.Setup.${metadata.version}.exe`;
const sha256 = hash(await readFile(join(packageOutput, artifact)));
if (!dirOnly) assert.equal(sha256, installerReport.installerSha256);
const artifactRecord = dirOnly ? { executable: artifact } : { installer: artifact };
const launcherFiles = {};
if (preview) {
  for (const name of ['launch-resident-verification.ps1', 'allocate-resident-verification-profile.mjs', 'test-profile.mjs']) {
    const source = join(stage, 'scripts', name);
    const target = join(output, name);
    await cp(source, target);
    launcherFiles[name] = hash(await readFile(target));
    assert.equal(launcherFiles[name], sourceHashes[`Desktop/scripts/${name}`], `Packaged launcher must match tracked source: ${name}`);
  }
}
await writeFile(join(output, 'package-integrity.json'), JSON.stringify({
  ...artifactRecord, sha256, appAsarSha256: hash(await readFile(appAsar)), stepBundleSha256, stepBundleTreeSha256, runtimeTreeSha256,
  acceptanceContract, evaluationManifestSha256: evaluationHash, runtimeCandidate: runtimeProof, runtimeRelease: releaseProof,
  desktopFiles: Object.keys(built).length, helpers: Object.keys(helpers).length,
  ...(preview ? { launcherFiles } : candidate ? { residentCandidate: candidateMetadata } : {}),
  runtimePin: manifest.commit, scope: 'File integrity only; application behavior is verified separately.',
}, null, 2) + '\n');
await writeFile(join(output, 'SHA256SUMS.txt'), `${sha256}  package/${artifact}\n`);
console.log(JSON.stringify({ output, ...artifactRecord, sha256 }));
