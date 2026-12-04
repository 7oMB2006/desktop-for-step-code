import assert from 'node:assert/strict';
import { lstat, mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
assert.equal(relative(root, await realpath(root)), '', 'Use a physical verification package directory');
const registry = join(root, 'resident-verification-profile');
const receipt = join(registry, 'profile.json');
const prefix = 'test-profile-';

async function physicalDirectory(path, info) {
  return info.isDirectory() && !info.isSymbolicLink() && !relative(path, await realpath(path));
}

async function publishedProfile() {
  let registryInfo;
  try { registryInfo = await lstat(registry); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  assert.ok(await physicalDirectory(registry, registryInfo), 'The verification profile registry must not be redirected');
  const info = await lstat(receipt);
  assert.ok(info.isFile() && !info.isSymbolicLink() && info.nlink === 1 &&
    !relative(receipt, await realpath(receipt)), 'The verification profile receipt must be a local file, not a redirected path');
  const registration = JSON.parse(await readFile(receipt, 'utf8'));
  assert.ok(registration.version === 1 && typeof registration.name === 'string' &&
    /^test-profile-[a-z0-9]{6}$/i.test(registration.name), 'Invalid verification profile receipt');
  const profile = join(root, registration.name);
  assert.ok(await physicalDirectory(profile, await lstat(profile)),
    'The verification profile must be a local directory, not a redirected path');
  return registration.name;
}

async function allocateProfile() {
  const existing = await publishedProfile();
  if (existing) return existing;
  // The launcher stays independent of the app process. Preserve its test data
  // across both modes, and never remove a directory it could still be using.
  process.env.DESKTOP_KEEP_TEST_PROFILES = '1';
  const { mkdtemp } = await import('./test-profile.mjs');
  const profile = await mkdtemp(join(root, prefix));
  const name = basename(profile);
  const pending = join(profile, 'pending-registration');
  await mkdir(pending);
  await writeFile(join(pending, 'profile.json'), `${JSON.stringify({ version: 1, name })}\n`, { flag: 'wx' });
  // Publish a complete directory at once. A concurrent launch cannot replace
  // the winner's nonempty registry or observe a partially written receipt.
  try { await rename(pending, registry); }
  catch (error) {
    const winner = await publishedProfile();
    if (!winner) throw error;
    return winner;
  }
  return name;
}

try {
  console.log(await allocateProfile());
} catch (error) {
  console.error(`Cannot open the registered verification profile: ${error.message}`);
  process.exitCode = 1;
}
