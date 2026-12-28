import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, link, mkdir, readFile, realpath, rmdir, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { residentPreviewProfile } from '../electron/resident-preview-profile';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';

test('resident preview requires an independent physical profile and rejects links at any depth', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-resident-profile-')));
  try {
    const protectedRoot = join(root, 'daily');
    const profile = join(root, 'daily-preview');
    const nested = join(profile, 'step-runtime', 'sessions');
    const marker = join(protectedRoot, 'marker');
    await mkdir(protectedRoot);
    await mkdir(nested, { recursive: true });
    await writeFile(marker, 'daily');
    await writeFile(join(nested, 'test.jsonl'), 'fixture');
    const protectedRoots = [protectedRoot, join(root, 'not-created', 'future-profile')];
    const refused = /separate test profile/;

    assert.equal(residentPreviewProfile(profile, protectedRoots), profile);
    for (const bad of [undefined, '.', marker, root, protectedRoot])
      assert.throws(() => residentPreviewProfile(bad, protectedRoots), refused);
    assert.throws(() => residentPreviewProfile(profile, [join(nested, 'not-created')]), refused);

    const rootAlias = join(root, 'alias');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await symlink(profile, rootAlias, linkType);
    assert.throws(() => residentPreviewProfile(rootAlias, protectedRoots), refused);
    assert.throws(() => residentPreviewProfile(rootAlias, protectedRoots, { allowParentAlias: true }), refused);
    const parentAlias = join(root, 'parent-alias');
    await symlink(root, parentAlias, linkType);
    const aliasedProfile = join(parentAlias, 'daily-preview');
    assert.throws(() => residentPreviewProfile(aliasedProfile, protectedRoots), refused);
    assert.equal(residentPreviewProfile(aliasedProfile, protectedRoots, { allowParentAlias: true }), profile);
    assert.throws(() => residentPreviewProfile(join(parentAlias, 'daily'), protectedRoots, { allowParentAlias: true }), refused);
    await symlink(protectedRoot, join(nested, 'aliased-session-dir'), linkType);
    assert.throws(() => residentPreviewProfile(profile, protectedRoots), refused);

    const fileAliasProfile = join(root, 'file-alias-profile');
    await mkdir(fileAliasProfile);
    await link(marker, join(fileAliasProfile, 'preferences.json'));
    assert.throws(() => residentPreviewProfile(fileAliasProfile, protectedRoots), refused);
  } finally { await removeTestProfile(root); }
});

const registry = 'resident-verification-profile';
const profileReceipt = (root: string) => join(root, registry, 'profile.json');
const allocator = 'allocate-resident-verification-profile.mjs';
async function prepareLauncherFixture(root: string) {
  for (const name of [allocator, 'test-profile.mjs'])
    await copyFile(new URL(`../scripts/${name}`, import.meta.url), join(root, name));
  return () => promisify(execFile)(process.execPath, [join(root, allocator)], {
    env: { ...process.env, DESKTOP_KEEP_TEST_PROFILES: '0' }, windowsHide: true, timeout: 5000,
  });
}

test('preview launcher retains a registered profile and reuses it without adopting existing data', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-resident-launch-')));
  try {
    const unmanaged = join(root, 'test-profile');
    const interrupted = join(root, 'test-profile-AbC123', 'pending-registration');
    await mkdir(unmanaged);
    await mkdir(interrupted, { recursive: true });
    await writeFile(join(interrupted, 'profile.json'), '');
    const allocate = await prepareLauncherFixture(root);
    const launches = await Promise.all([allocate(), allocate()]);
    const name = launches[0].stdout.trim();
    assert.match(name, /^test-profile-[a-z0-9]{6}$/i);
    assert.equal(launches[1].stdout.trim(), name);
    const profile = join(root, name);
    assert.ok(launches.some(({ stderr }) => stderr.includes(`Retained test profile: ${profile}`)));
    assert.deepEqual(JSON.parse(await readFile(profileReceipt(root), 'utf8')), { version: 1, name });
    const marker = join(profile, 'owned-marker.txt');
    await writeFile(marker, 'preserve between launches');
    assert.equal((await allocate()).stdout.trim(), name);
    assert.equal(await readFile(marker, 'utf8'), 'preserve between launches');
    assert.ok((await stat(unmanaged)).isDirectory());
    assert.ok((await stat(interrupted)).isDirectory());
  } finally { await removeTestProfile(root); }
});

test('preview allocator rejects invalid receipts and a dangling profile link without creating its target', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-resident-launch-')));
  try {
    const allocate = await prepareLauncherFixture(root);
    await mkdir(join(root, registry));
    const receipt = profileReceipt(root);
    await writeFile(receipt, '{"version":1,"name":"../outside"}');
    await assert.rejects(allocate(), /Invalid verification profile receipt/);
    const missing = join(root, 'unused-target');
    const leaf = 'test-profile-AbC123';
    await writeFile(receipt, JSON.stringify({ version: 1, name: leaf }));
    await mkdir(missing);
    await symlink(missing, join(root, leaf), process.platform === 'win32' ? 'junction' : 'dir');
    await rmdir(missing);
    await assert.rejects(allocate(), /not a redirected path/);
    await assert.rejects(stat(missing), { code: 'ENOENT' });
  } finally { await removeTestProfile(root); }
});
