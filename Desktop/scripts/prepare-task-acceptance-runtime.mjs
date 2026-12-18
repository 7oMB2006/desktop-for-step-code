// Isolated source acceptance only. Never replace an existing runtime.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inventoryFiles, sha256File, sha256Tree } from './verification-artifacts.mjs';
import { buildWindowsResidentJob } from './build-windows-resident-job.mjs';

const desktop = dirname(dirname(fileURLToPath(import.meta.url)));
const [carrierPath, checkoutPath, ...extra] = process.argv.slice(2);
const cliJobs = (extra.length === 1 || extra.length === 2) && extra[0] === '--cli-jobs'
  && (extra.length === 1 || /^[a-z0-9][a-z0-9-]{0,63}$/.test(extra[1]));
const resources = cliJobs || extra.length === 1 && extra[0] === '--resources';
assert.ok(process.platform === 'win32' && process.arch === 'x64');
assert.ok((!extra.length || resources) && [carrierPath, checkoutPath].every(path => path && isAbsolute(path)),
  'Usage: node scripts/prepare-task-acceptance-runtime.mjs <r3 package root> <replayed checkout> [--resources|--cli-jobs [new-output-name]]');
const carrier = await realpath(carrierPath);
const checkout = await realpath(checkoutPath);
const outputParent = resources ? (cliJobs
  ? join(await realpath(desktop), 'test-results', extra[1] ?? 'acceptance-cli-task-jobs')
  : join(await realpath(desktop), 'acceptance-task-resources')) : await realpath(desktop);
if (resources) await assert.rejects(lstat(outputParent), { code: 'ENOENT' });
const target = join(outputParent, 'runtime');
await assert.rejects(lstat(target), { code: 'ENOENT' });
const runtime = join(carrier, 'package/win-unpacked/resources/runtime');
const receipt = JSON.parse(await readFile(join(carrier, 'receipt.json'), 'utf8'));
const source = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
const base = JSON.parse(await readFile(join(desktop, '../patches/public-e1f1f19/manifest.json'), 'utf8'));
const overlay = JSON.parse(await readFile(join(desktop, '../patches/public-e1f1f19/desktop-tasks.json'), 'utf8'));
const resourceOverlay = resources
  ? JSON.parse(await readFile(join(desktop, '../patches/public-e1f1f19/desktop-task-resources.json'), 'utf8')) : undefined;
const cliOverlay = cliJobs
  ? JSON.parse(await readFile(join(desktop, '../patches/public-e1f1f19/desktop-cli-task-jobs.json'), 'utf8')) : undefined;
const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8', windowsHide: true }).trim();
assert.equal(receipt.desktopBase, '5c82a61a896a333a3e667e17b2be48a5f7f37fa8');
assert.equal(receipt.version, '1.1.0-preview.1');
assert.deepEqual(source, receipt.pin);
assert.equal(source.commit, base.upstreamCommit);
assert.equal(source.patchedTree, base.patchedTree);
assert.equal(source.patchSha256, base.patchSha256);
assert.equal(source.platform, 'win32');
assert.equal(source.arch, 'x64');
assert.equal(source.node, 'v24.16.0');
assert.equal(source.entry, 'step/dist/bundle/step.js');
assert.equal(await sha256File(join(runtime, 'manifest.json')), receipt.proof.manifestSha256);
assert.equal(await sha256File(join(runtime, source.entry)), receipt.proof.entrySha256);
assert.equal(await sha256Tree(join(runtime, 'step/dist/bundle')), receipt.bundle);
assert.equal(await sha256File(join(runtime, 'node/node.exe')), source.nodeSha256);
assert.equal(await sha256File(join(runtime, 'windows-resident-job.exe')), source.windowsResidentJobSha256);
assert.equal(await sha256File(join(runtime, 'windows-hook-job.exe')), source.windowsHookJobSha256);
assert.equal(await sha256File(join(runtime, 'windows-runtime-job.ps1')), receipt.proof.windowsRuntimeJobSha256);
assert.equal(execFileSync(join(runtime, 'node/node.exe'), ['--version'], { encoding: 'utf8', windowsHide: true }).trim(), source.node);
assert.equal(await sha256File(join(desktop, '../patches/public-e1f1f19', overlay.patchFile)), overlay.patchSha256);
assert.equal(overlay.baseTree, base.patchedTree);
assert.equal(git('rev-parse', 'HEAD'), base.upstreamCommit);
if (resourceOverlay) {
  assert.equal(resourceOverlay.baseTree, overlay.patchedTree);
  assert.equal(await sha256File(join(desktop, '../patches/public-e1f1f19', resourceOverlay.patchFile)), resourceOverlay.patchSha256);
}
if (cliOverlay) {
  assert.equal(cliOverlay.baseTree, resourceOverlay.patchedTree);
  assert.equal(await sha256File(join(desktop, '../patches/public-e1f1f19', cliOverlay.patchFile)), cliOverlay.patchSha256);
}
assert.equal(git('write-tree'), cliOverlay?.patchedTree ?? resourceOverlay?.patchedTree ?? overlay.patchedTree);
assert.equal(git('diff', '--name-only'), '');
const bundle = join(checkout, 'packages/coding-agent/dist/bundle');
const bundleHash = await sha256Tree(bundle);
await inventoryFiles(runtime);
const oldBundle = join(runtime, 'step/dist/bundle');
const contains = (root, path) => {
  const suffix = relative(root, path);
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`);
};
if (resources) await mkdir(outputParent, { recursive: cliJobs });
await mkdir(target);
await cp(runtime, target, { recursive: true, filter: path => !contains(oldBundle, path) && path !== join(runtime, 'manifest.json')
  && (!resources || path !== join(runtime, 'windows-resident-job.exe')) });
await cp(bundle, join(target, 'step/dist/bundle'), { recursive: true });
const residentHash = resources ? await buildWindowsResidentJob(join(target, 'windows-resident-job.exe')) : source.windowsResidentJobSha256;
const samplerHash = resources ? await buildWindowsResidentJob(join(target, 'windows-task-resources.exe'),
  join(desktop, 'electron/windows-task-resources.cs')) : undefined;
const manifest = {
  ...source,
  patchedTree: cliOverlay?.patchedTree ?? resourceOverlay?.patchedTree ?? overlay.patchedTree,
  patches: [...source.patches, overlay.feature, ...(resourceOverlay ? [resourceOverlay.feature] : []), ...(cliOverlay ? [cliOverlay.feature] : [])],
  windowsResidentJobSha256: residentHash,
  ...(resourceOverlay ? { taskResourceHelperSha256: samplerHash, taskResourceOverlaySha256: resourceOverlay.patchSha256 } : {}),
  ...(cliOverlay ? { cliTaskJobsOverlaySha256: cliOverlay.patchSha256 } : {}),
  taskOverlayTree: overlay.patchedTree,
  taskOverlaySha256: overlay.patchSha256,
  evaluationOnly: true,
};
await writeFile(join(target, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
assert.equal(await sha256Tree(join(target, 'step/dist/bundle')), bundleHash);
assert.equal(await sha256File(join(target, 'node/node.exe')), source.nodeSha256);
await inventoryFiles(target);
console.log(JSON.stringify({ runtime: target, bundleSha256: bundleHash, manifestSha256: await sha256File(join(target, 'manifest.json')),
  node: source.node, nodeSha256: source.nodeSha256, overlayTree: cliOverlay?.patchedTree ?? resourceOverlay?.patchedTree ?? overlay.patchedTree }, null, 2));
