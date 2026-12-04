import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, link, mkdir, realpath, rmdir, stat, symlink, writeFile } from 'node:fs/promises';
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
    await symlink(protectedRoot, join(nested, 'aliased-session-dir'), linkType);
    assert.throws(() => residentPreviewProfile(profile, protectedRoots), refused);

    const fileAliasProfile = join(root, 'file-alias-profile');
    await mkdir(fileAliasProfile);
    await link(marker, join(fileAliasProfile, 'preferences.json'));
    assert.throws(() => residentPreviewProfile(fileAliasProfile, protectedRoots), refused);
  } finally { await removeTestProfile(root); }
});

test('Windows preview launcher rejects a dangling profile junction without touching the target',
  { skip: process.platform !== 'win32' }, async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-resident-launch-')));
    try {
      const candidate = join(root, 'package', 'win-unpacked');
      const runtime = join(candidate, 'resources', 'runtime');
      const launcher = join(root, 'launch-resident-verification.ps1');
      const missing = join(root, 'unused-target');
      await mkdir(runtime, { recursive: true });
      await writeFile(join(runtime, 'manifest.json'), '{"patches":["desktop-resident-executor-v1"]}');
      await writeFile(join(candidate, 'Desktop for Step Code.exe'), '');
      await copyFile(new URL('../scripts/launch-resident-verification.ps1', import.meta.url), launcher);
      await mkdir(missing);
      await symlink(missing, join(root, 'test-profile'), 'junction');
      await rmdir(missing);

      const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      await assert.rejects(promisify(execFile)(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy',
        'Bypass', '-File', launcher], { windowsHide: true, timeout: 5000 }), /not a redirected path/);
      await assert.rejects(stat(missing), { code: 'ENOENT' });
    } finally { await removeTestProfile(root); }
  });
