// Isolated, unsigned evaluation only; never use this output for shipping.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, lstat, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as bundle } from 'esbuild';
import { Arch, Platform, build } from 'electron-builder';
import { sha256File, sha256Tree } from './verification-artifacts.mjs';
import { buildWindowsResidentJob } from './build-windows-resident-job.mjs';

const desktop = dirname(dirname(fileURLToPath(import.meta.url)));
const [source, control, output, ...extra] = process.argv.slice(2);
const cliJobsEnabled = extra.length === 1 && extra[0] === '--desktop-cli-task-jobs';
const resourceOverlayEnabled = cliJobsEnabled || extra.length === 1 && extra[0] === '--desktop-task-resources';
const taskOverlay = resourceOverlayEnabled || extra.length === 1 && extra[0] === '--desktop-tasks';
const windows = process.platform === 'win32' && process.arch === 'x64';
const darwin = process.platform === 'darwin' && process.arch === 'arm64';
assert.ok(windows || darwin, 'Build natively on Windows x64 or macOS arm64');
assert.ok((!extra.length || taskOverlay) && [source, control, output].every(path => path && isAbsolute(path)),
  'Usage: node scripts/package-public-image-evaluation.mjs <replayed built checkout> <v018 packaged resources/runtime> <new absolute output> [--desktop-tasks|--desktop-task-resources|--desktop-cli-task-jobs]');
const [checkout, v018] = await Promise.all([realpath(source), realpath(control)]);
const target = join(await realpath(dirname(resolve(output))), relative(dirname(resolve(output)), resolve(output)));
const contains = (root, path) => !relative(root, path).startsWith('..') && !isAbsolute(relative(root, path));
for (const path of [checkout, v018, await realpath(dirname(desktop))])
  assert.ok(!contains(path, target) && !contains(target, path), `Package output overlaps an input: ${path}`);
const manifest = JSON.parse(await readFile(join(desktop, '../patches/public-e1f1f19/manifest.json'), 'utf8'));
const overlay = taskOverlay
  ? JSON.parse(await readFile(join(desktop, '../patches/public-e1f1f19/desktop-tasks.json'), 'utf8')) : undefined;
const resources = resourceOverlayEnabled
  ? JSON.parse(await readFile(join(desktop, '../patches/public-e1f1f19/desktop-task-resources.json'), 'utf8')) : undefined;
const cliJobs = cliJobsEnabled
  ? JSON.parse(await readFile(join(desktop, '../patches/public-e1f1f19/desktop-cli-task-jobs.json'), 'utf8')) : undefined;
assert.ok(!resources || windows, 'Task resource overlay requires native Windows x64');
const macTaskStage = darwin && taskOverlay;
const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();
assert.equal(git('rev-parse', 'HEAD'), manifest.upstreamCommit);
assert.equal(git('write-tree'), cliJobs?.patchedTree ?? resources?.patchedTree ?? overlay?.patchedTree ?? manifest.patchedTree);
assert.equal(git('diff', '--name-only'), '');
if (overlay) {
  assert.equal(overlay.baseTree, manifest.patchedTree);
  assert.equal(await sha256File(join(desktop, '../patches/public-e1f1f19', overlay.patchFile)), overlay.patchSha256);
  if (resources) {
    assert.equal(resources.baseTree, overlay.patchedTree);
    assert.equal(await sha256File(join(desktop, '../patches/public-e1f1f19', resources.patchFile)), resources.patchSha256);
  }
  if (cliJobs) {
    assert.equal(cliJobs.baseTree, resources.patchedTree);
    assert.equal(await sha256File(join(desktop, '../patches/public-e1f1f19', cliJobs.patchFile)), cliJobs.patchSha256);
  }
  const npm = join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  execFileSync(windows ? process.execPath : 'npm', [...(windows ? [npm] : []), 'run', 'build'], {
    cwd: join(checkout, 'packages/coding-agent'), stdio: 'inherit', windowsHide: true,
  });
  assert.equal(git('write-tree'), cliJobs?.patchedTree ?? resources?.patchedTree ?? overlay.patchedTree);
  assert.equal(git('diff', '--name-only'), '');
}
const runtimeManifest = JSON.parse(await readFile(join(v018, 'manifest.json'), 'utf8'));
const carrierManifestSha256 = await sha256File(join(v018, 'manifest.json'));
const baseline = JSON.parse(await readFile(join(desktop, '../patches/v018/manifest.json'), 'utf8'));
assert.equal(runtimeManifest.commit, baseline.commit);
assert.equal(runtimeManifest.platform, process.platform);
assert.equal(runtimeManifest.arch, process.arch);
assert.equal(runtimeManifest.entry, 'step/dist/bundle/step.js');
assert.equal(await sha256File(join(v018, 'node', windows ? 'node.exe' : 'node')), runtimeManifest.nodeSha256);
if (windows)
  assert.equal(await sha256File(join(v018, 'windows-resident-job.exe')), runtimeManifest.windowsResidentJobSha256);
const candidateBundle = join(checkout, 'packages/coding-agent/dist/bundle');
const candidateBundleSha256 = await sha256Tree(candidateBundle);
const { name, version, author, license, type, main, description, build: config, devDependencies } =
  JSON.parse(await readFile(join(desktop, 'package.json'), 'utf8'));
await mkdir(target);
const stage = join(target, 'build-app');
await mkdir(stage);
for (const name of macTaskStage ? [] : ['dist', 'build', 'scripts'])
  await cp(join(desktop, name), join(stage, name), { recursive: true });
if (windows) await symlink(await realpath(join(desktop, 'terminal-runtime')), join(stage, 'terminal-runtime'), 'junction');
else if (!macTaskStage) await cp(join(desktop, 'terminal-runtime'), join(stage, 'terminal-runtime'), { recursive: true });
const runtime = join(stage, 'runtime');
await cp(v018, runtime, { recursive: true, filter: path => !contains(join(v018, 'step/dist/bundle'), path)
  && (!resources || path !== join(v018, 'windows-resident-job.exe')) });
await cp(candidateBundle, join(runtime, 'step/dist/bundle'), { recursive: true });
const residentJobHash = resources ? await buildWindowsResidentJob(join(runtime, 'windows-resident-job.exe'))
  : runtimeManifest.windowsResidentJobSha256;
const samplerHash = resources ? await buildWindowsResidentJob(join(runtime, 'windows-task-resources.exe'),
  join(desktop, 'electron/windows-task-resources.cs')) : undefined;
for (const name of ['admin.mjs', 'session-history.mjs'])
  await cp(join(desktop, 'electron', name), join(runtime, name));
for (const [entry, outfile, extra] of [
  ['session-reading-worker.ts', 'session-reading-worker.mjs', { external: ['./session-history.mjs'] }],
  ['session-import-sources.mjs', 'session-import-sources.mjs', {
    banner: { js: "import { createRequire as desktopCreateRequire } from 'node:module'; const require = desktopCreateRequire(import.meta.url);" },
  }],
]) {
  await bundle({ entryPoints: [join(desktop, 'electron', entry)], outfile: join(runtime, outfile),
    bundle: true, platform: 'node', format: 'esm', target: 'node24', ...extra });
}
await writeFile(join(runtime, 'manifest.json'), JSON.stringify({
  commit: manifest.upstreamCommit, patchedTree: cliJobs?.patchedTree ?? resources?.patchedTree ?? overlay?.patchedTree ?? manifest.patchedTree, patchSha256: manifest.patchSha256,
  platform: process.platform, arch: process.arch, entry: runtimeManifest.entry, nodeSha256: runtimeManifest.nodeSha256,
  // Expose only the evaluation features proven by this package, not v018's
  // entire feature manifest. Keep the preview guard on any launch.
  ...(windows ? {
    windowsResidentJobSha256: residentJobHash,
    patches: ['desktop-resident-executor-v1', 'desktop-async-startup', 'desktop-plugin-host-launch',
      ...(overlay ? ['desktop-background-command-state', overlay.feature] : []), ...(resources ? [resources.feature] : []), ...(cliJobs ? [cliJobs.feature] : [])],
  } : { patches: overlay ? ['desktop-background-command-state', overlay.feature] : [] }),
  ...(overlay ? { taskOverlayTree: overlay.patchedTree, taskOverlaySha256: overlay.patchSha256 } : {}),
  ...(macTaskStage ? { candidateBundleSha256 } : {}),
  ...(resources ? { taskResourceHelperSha256: samplerHash, taskResourceOverlaySha256: resources.patchSha256 } : {}),
  ...(cliJobs ? { cliTaskJobsOverlaySha256: cliJobs.patchSha256 } : {}),
  evaluationOnly: true,
}));
// Darwin must not launch the resident preview. Stage CLI assets for isolated source acceptance only.
if (macTaskStage) {
  assert.equal(await sha256Tree(join(runtime, 'step/dist/bundle')), candidateBundleSha256);
  assert.equal(await sha256File(join(runtime, 'node/node')), runtimeManifest.nodeSha256);
  console.log(JSON.stringify({ stage, candidateBundleSha256, manifestSha256: await sha256File(join(runtime, 'manifest.json')) }));
} else await packagePreview();

async function packagePreview() {
await writeFile(join(stage, 'package.json'), JSON.stringify({
  name: `${name}-public-image-evaluation`, version, author, license, type, main, description, dfscResidentPreview: true,
}));
const packageOutput = join(target, 'package');
const productName = 'DFSC Public Image Evaluation';
await build({
  projectDir: stage, targets: windows ? Platform.WINDOWS.createTarget('dir', Arch.x64) : Platform.MAC.createTarget('dir', Arch.arm64),
  publish: 'never',
  config: { ...config, productName, appId: 'community.stepcode.desktop.public-image-evaluation',
    publish: null, npmRebuild: false, electronDist: join(desktop, 'node_modules/electron/dist'),
    electronVersion: devDependencies.electron, directories: { output: packageOutput } },
});
const unpacked = windows ? join(packageOutput, 'win-unpacked') : join(packageOutput, 'mac-arm64', `${productName}.app`);
const packageResources = join(unpacked, windows ? 'resources' : 'Contents/Resources');
const executable = join(unpacked, windows ? `${productName}.exe` : `Contents/MacOS/${productName}`);
await assert.rejects(lstat(join(packageResources, 'app-update.yml')), { code: 'ENOENT' });
assert.equal(await sha256Tree(join(packageResources, 'runtime/step/dist/bundle')), candidateBundleSha256);
await writeFile(join(target, 'package-integrity.json'), JSON.stringify({
  candidate: manifest, ...(overlay ? { taskOverlay: overlay } : {}), ...(resources ? { resourceOverlay: resources } : {}),
  ...(cliJobs ? { cliJobsOverlay: cliJobs } : {}),
  candidateBundleSha256, electron: devDependencies.electron,
  carrier: { commit: runtimeManifest.commit, platform: runtimeManifest.platform, arch: runtimeManifest.arch,
    manifestSha256: carrierManifestSha256 },
  appAsarSha256: await sha256File(join(packageResources, 'app.asar')),
  executableSha256: await sha256File(executable),
  runtimeSha256: await sha256Tree(join(packageResources, 'runtime')),
}, null, 2) + '\n');
console.log(executable);
}
