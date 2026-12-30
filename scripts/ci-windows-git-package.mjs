import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGroup } from './ci-windows.mjs';

const [phase, output, commit] = process.argv.slice(2);
assert.equal(process.platform, 'win32', 'Expected native Windows');
assert.equal(process.arch, 'x64', 'Expected an x64 runner');
assert.ok(phase === 'smoke' || phase === 'seal', 'Choose the smoke or seal phase');
assert.ok(output && isAbsolute(output), 'Pass the candidate output directory');
assert.match(commit ?? '', /^[0-9a-f]{40}$/, 'Pass the exact PR head SHA');

const root = fileURLToPath(new URL('../', import.meta.url));
const desktop = join(root, 'Desktop');
const source = await readJson(join(output, 'source-receipt.json'));
const integrity = await readJson(join(output, 'package-integrity.json'));
const desktopPackage = await readJson(join(desktop, 'package.json'));
const installer = `Desktop.for.Step.Code.Setup.${desktopPackage.version}.exe`;
const installerPath = join(output, 'package', installer);
const app = join(output, 'package', 'win-unpacked', 'Desktop for Step Code.exe');
const asar = join(output, 'package', 'win-unpacked', 'resources', 'app.asar');
assert.equal(source.desktopBase, commit, 'Package source must match the PR head');
assert.equal(source.includesUncommittedChanges, false, 'Package source receipt must describe a clean checkout');
assert.equal(integrity.installer, installer, 'Expected the NSIS installer');
const checks = ['verify-git-workbench.mjs', 'verify-github-workspace.mjs'];
const smokePath = join(output, 'windows-git-package-smoke.json');
const identity = await candidateIdentity();
if (phase === 'smoke') {
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error('Packaged acceptance interrupted'));
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  process.env.DESKTOP_VERIFY_EXE = app;
  let results;
  try {
    results = await runGroup('interface', { scripts: checks, signal: controller.signal });
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
  }
  assert.deepEqual(await candidateIdentity(), identity, 'Candidate changed during packaged smoke');
  await copyFile(join(desktop, 'test-results', 'git-workbench.json'), join(output, 'git-workbench.json'));
  await writeJson(smokePath, { ...identity, results });
} else {
  const { results, ...smoke } = await readJson(smokePath);
  assert.deepEqual(smoke, identity, 'Candidate changed since packaged smoke');
  assert.deepEqual(results.map(row => [row.script, row.status]), checks.map(check => [check, 'success']),
    'Both packaged smoke checks must pass');
  const { GITHUB_MARKETPLACE_ORIGIN, GITHUB_MARKETPLACE_SHA } = await import('../.github/actions/verify-github-marketplace-https/verify.mjs');
  const marketPath = join(output, 'marketplace-https', 'verified-marketplace.json');
  const market = await readJson(marketPath);
  assert.equal(market.passed, true, 'Expected a passing HTTPS marketplace receipt');
  assert.equal(market.revision, commit, 'Marketplace receipt must match the checked-out PR head');
  assert.equal(market.platform, identity.platform);
  assert.equal(market.arch, identity.arch);
  assert.equal(market.marketRevision, GITHUB_MARKETPLACE_SHA);
  assert.equal(market.downloadedRevision, GITHUB_MARKETPLACE_SHA);
  assert.equal(market.packageIconDecoded, true);
  assert.equal(market.origin, GITHUB_MARKETPLACE_ORIGIN);
  assert.equal(market.gitTransport, 'https-canonical');
  assert.equal(market.realGitHubAccount, false);
  assert.equal(market.executablePath, await realpath(app));
  assert.equal(market.executableSha256, identity.smokeExecutableSha256);
  assert.equal(market.appArchiveSha256, identity.smokeAsarSha256);
  const receipt = {
    ...identity, results, marketplaceCommit: GITHUB_MARKETPLACE_SHA, marketplaceReceiptSha256: await sha256(marketPath),
    scope: 'Packaged Electron with disposable fixtures and anonymous HTTPS marketplace access',
  };
  await writeJson(join(output, 'windows-git-package-receipt.json'), receipt);
}

async function candidateIdentity() {
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  assert.equal(git(['rev-parse', 'HEAD']), commit, 'Checkout does not match the exact PR head');
  assert.equal(git(['status', '--porcelain=v1', '--untracked-files=all']), '', 'Candidate checkout is not clean');
  const installerSha256 = await sha256(installerPath);
  assert.equal(integrity.sha256, installerSha256, 'Installer hash differs from the package receipt');
  return {
    commit, cleanCheckout: true, platform: process.platform, arch: process.arch, installer, installerSha256,
    smokeExecutableSha256: await sha256(app), smokeAsarSha256: await sha256(asar),
  };
}

async function writeJson(path, contents) {
  await writeFile(path, `${JSON.stringify(contents, null, 2)}\n`, { flag: 'wx' });
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
