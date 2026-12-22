// Local daily candidate only. Keep the default v018 staging and installer gates independent.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256File, sha256Tree } from './verification-artifacts.mjs';

const require = createRequire(import.meta.url);
const { build, Platform, Arch } = require('electron-builder');
const desktop = dirname(dirname(fileURLToPath(import.meta.url)));
const [input, output, ...extra] = process.argv.slice(2);
assert.ok(process.platform === 'win32' && process.arch === 'x64');
assert.ok(input && output && isAbsolute(input) && isAbsolute(output) && !extra.length,
  'Expected absolute paths to the verified runtime and a new output directory');
const git = (...args) => execFileSync('git', args, { cwd: desktop, windowsHide: true, encoding: 'utf8' }).trim();
assert.equal(git('status', '--porcelain'), '', 'Build from a clean worktree');
const commit = git('rev-parse', 'HEAD');
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const { build: config, devDependencies, scripts, dependencies, packageManager, pnpm, ...metadata } =
  await json(join(desktop, 'package.json'));
assert.equal(metadata.version, '2.0.0-preview.2');
assert.equal(metadata.name, 'desktop-for-step-code');
assert.equal(config.appId, 'community.stepcode.desktop');
assert.ok(!metadata.dfscResidentPreview && !metadata.dfscTaskPreview && !metadata.dfscResidentCandidate);
const source = await realpath(input);
// Pin the entire tested input, including Node, the bundle, helpers and adapter scripts.
const sourceHash = '945a505c578b3f473ba69a10af2ad9331d1cf6f2eddecfbc8fcbca5ea4bcddfa';
assert.equal(await sha256Tree(source), sourceHash);
const patches = resolve(desktop, '../patches/public-e1f1f19');
const base = await json(join(patches, 'manifest.json'));
let tree = base.patchedTree;
for (const name of ['desktop-tasks', 'desktop-task-resources', 'desktop-cli-task-jobs']) {
  const overlay = await json(join(patches, `${name}.json`));
  assert.equal(overlay.baseTree, tree);
  assert.equal(await sha256File(join(patches, overlay.patchFile)), overlay.patchSha256);
  tree = overlay.patchedTree;
}
await mkdir(output);
const stage = join(output, 'build-app');
const runtime = join(stage, 'runtime');
await mkdir(stage);
await cp(source, runtime, { recursive: true });
assert.equal(await sha256Tree(runtime), sourceHash);
const manifest = join(runtime, 'manifest.json');
const { evaluationOnly, ...pin } = await json(manifest);
assert.equal(evaluationOnly, true);
assert.equal(pin.commit, base.upstreamCommit);
assert.equal(pin.patchSha256, base.patchSha256);
assert.equal(pin.patchedTree, tree);
await writeFile(manifest, JSON.stringify({ ...pin, dailyCandidate: metadata.version }, null, 2));
metadata.dfscResidentCandidate = {
  manifestSha256: await sha256File(manifest),
  entrySha256: await sha256File(join(runtime, pin.entry)),
  windowsRuntimeJobSha256: await sha256File(join(runtime, 'windows-runtime-job.ps1')),
};
const runtimeSha256 = await sha256Tree(runtime);
for (const dir of ['dist', 'build', 'scripts'])
  await cp(join(desktop, dir), join(stage, dir), { recursive: true });
await symlink(await realpath(join(desktop, 'terminal-runtime')), join(stage, 'terminal-runtime'), 'junction');
await writeFile(join(stage, 'package.json'), JSON.stringify(metadata, null, 2));
await build({ projectDir: stage, targets: Platform.WINDOWS.createTarget('dir', Arch.x64), publish: 'never',
  config: { ...config, publish: null, npmRebuild: false, electronVersion: devDependencies.electron,
    electronDist: await realpath(join(desktop, 'node_modules/electron/dist')), directories: { output: join(output, 'package') } } });
const dir = join(output, 'package/win-unpacked');
const exe = join(dir, `${config.productName}.exe`);
const asar = join(dir, 'resources/app.asar');
const { extractFile } = require('@electron/asar');
const app = JSON.parse(extractFile(asar, 'package.json'));
assert.equal(app.name, metadata.name);
assert.equal(app.version, metadata.version);
assert.deepEqual(app.dfscResidentCandidate, metadata.dfscResidentCandidate);
assert.ok(extractFile(asar, app.main).equals(await readFile(join(desktop, app.main))));
assert.equal(await sha256Tree(join(dir, 'resources/runtime')), runtimeSha256);
assert.equal(git('rev-parse', 'HEAD'), commit);
assert.equal(git('status', '--porcelain'), '');
const receipt = { exe, commit, version: app.version, sourceHash, runtimeSha256, patchedTree: tree,
  proof: app.dfscResidentCandidate, exeSha256: await sha256File(exe), appSha256: await sha256File(asar) };
await writeFile(join(output, 'receipt.json'), JSON.stringify(receipt, null, 2), { flag: 'wx' });
console.log(receipt);
