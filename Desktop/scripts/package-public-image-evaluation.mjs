// Isolated, unsigned evaluation only; never use this output for shipping.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, lstat, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as bundle } from 'esbuild';
import { Arch, Platform, build } from 'electron-builder';
import { sha256File, sha256Tree } from './verification-artifacts.mjs';

const desktop = dirname(dirname(fileURLToPath(import.meta.url)));
const [source, control, output, ...extra] = process.argv.slice(2);
const windows = process.platform === 'win32' && process.arch === 'x64';
const darwin = process.platform === 'darwin' && process.arch === 'arm64';
assert.ok(windows || darwin, 'Build natively on Windows x64 or macOS arm64');
assert.ok(!extra.length && [source, control, output].every(path => path && isAbsolute(path)),
  'Usage: node scripts/package-public-image-evaluation.mjs <replayed built checkout> <v018 packaged resources/runtime> <new absolute output>');
const [checkout, v018] = await Promise.all([realpath(source), realpath(control)]);
const target = join(await realpath(dirname(resolve(output))), relative(dirname(resolve(output)), resolve(output)));
const contains = (root, path) => !relative(root, path).startsWith('..') && !isAbsolute(relative(root, path));
for (const path of [checkout, v018, await realpath(dirname(desktop))])
  assert.ok(!contains(path, target) && !contains(target, path), `Package output overlaps an input: ${path}`);
const manifest = JSON.parse(await readFile(join(desktop, '../patches/public-e1f1f19/manifest.json'), 'utf8'));
const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();
assert.equal(git('rev-parse', 'HEAD'), manifest.upstreamCommit);
assert.equal(git('write-tree'), manifest.patchedTree);
assert.equal(git('diff', '--name-only'), '');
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
for (const name of ['dist', 'build', 'scripts'])
  await cp(join(desktop, name), join(stage, name), { recursive: true });
if (windows) await symlink(await realpath(join(desktop, 'terminal-runtime')), join(stage, 'terminal-runtime'), 'junction');
else await cp(join(desktop, 'terminal-runtime'), join(stage, 'terminal-runtime'), { recursive: true });
const runtime = join(stage, 'runtime');
await cp(v018, runtime, { recursive: true, filter: path => !contains(join(v018, 'step/dist/bundle'), path) });
await cp(candidateBundle, join(runtime, 'step/dist/bundle'), { recursive: true });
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
  commit: manifest.upstreamCommit, patchedTree: manifest.patchedTree, patchSha256: manifest.patchSha256,
  platform: process.platform, arch: process.arch, entry: runtimeManifest.entry, nodeSha256: runtimeManifest.nodeSha256,
  // Expose only the evaluation features proven by this package, not v018's
  // entire feature manifest. Keep the preview guard on any launch.
  ...(windows ? {
    windowsResidentJobSha256: runtimeManifest.windowsResidentJobSha256,
    patches: ['desktop-resident-executor-v1', 'desktop-async-startup', 'desktop-plugin-host-launch'],
  } : { patches: [] }),
  evaluationOnly: true,
}));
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
const resources = join(unpacked, windows ? 'resources' : 'Contents/Resources');
const executable = join(unpacked, windows ? `${productName}.exe` : `Contents/MacOS/${productName}`);
await assert.rejects(lstat(join(resources, 'app-update.yml')), { code: 'ENOENT' });
assert.equal(await sha256Tree(join(resources, 'runtime/step/dist/bundle')), candidateBundleSha256);
await writeFile(join(target, 'package-integrity.json'), JSON.stringify({
  candidate: manifest, candidateBundleSha256, electron: devDependencies.electron,
  carrier: { commit: runtimeManifest.commit, platform: runtimeManifest.platform, arch: runtimeManifest.arch,
    manifestSha256: carrierManifestSha256 },
  appAsarSha256: await sha256File(join(resources, 'app.asar')),
  executableSha256: await sha256File(executable),
  runtimeSha256: await sha256Tree(join(resources, 'runtime')),
}, null, 2) + '\n');
console.log(executable);
