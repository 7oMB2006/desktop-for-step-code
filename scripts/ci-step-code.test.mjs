import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { mkdtemp, removeTestProfile } from '../Desktop/scripts/test-profile.mjs';
import { windowsDefaultRuntimeBaseline } from '../Desktop/scripts/runtime-baseline.mjs';

test('only Windows x64 uses the Windows default; the rollback pin stays independent', () => {
  const selector = new URL('../Desktop/scripts/runtime-baseline.mjs', import.meta.url).href;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    for (const [platform, arch, expected] of [
      ['win32', 'x64', '${windowsDefaultRuntimeBaseline}'], ['win32', 'arm64', 'v018'],
      ['darwin', 'arm64', 'v018'], ['darwin', 'x64', 'v018'], ['linux', 'x64', 'v018'],
    ]) {
      Object.defineProperties(process, { platform: { value: platform }, arch: { value: arch } });
      const pin = await import(${JSON.stringify(selector)} + '?' + platform + arch);
      assert.equal(pin.defaultRuntimeBaseline, expected);
      assert.equal(pin.rollbackRuntimeBaseline, 'v018');
      assert.equal((await pin.readRuntimeBaseline()).name, expected);
      if (platform !== 'win32' || arch !== 'x64')
        await assert.rejects(pin.readRuntimeBaseline('v030'), /Windows x64/);
    }
  `], { encoding: 'utf8', windowsHide: true, env: { ...process.env, DESKTOP_RUNTIME_BASELINE: undefined } });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
});

test('CI checkout refuses unreviewed selectors and unsafe destinations before fetching', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ci-step-checkout-'));
  try {
    const checkout = join(cwd, 'Step-Code');
    await mkdir(checkout);
    for (const [args, message] of [
      [['all', 'public-ed1d6c0'], /Expected an explicit/],
      [['all', '../v018'], /Expected an explicit/],
      [['all', 'v030-candidate'], /fresh absolute destination/],
      [['all', 'v030-candidate', 'relative'], /fresh absolute destination/],
      [['patch', 'v030-candidate', checkout], /fresh absolute destination/],
      [['fetch', 'v018', checkout], /fresh absolute destination/],
      [['all', 'v018', checkout], /CI requires a new/],
      [['fetch'], /CI requires a new/],
    ]) {
      const run = spawnSync(process.execPath, [join(import.meta.dirname, 'ci-step-code.mjs'), ...args], {
        cwd, encoding: 'utf8', windowsHide: true, timeout: 10000,
        env: { ...process.env, GIT_ALLOW_PROTOCOL: 'file', DESKTOP_RUNTIME_BASELINE: 'v030-candidate' },
      });
      assert.ifError(run.error);
      assert.equal(run.status, 1, args.join(' '));
      assert.match(run.stderr, message);
    }
    assert.deepEqual(await readdir(cwd), ['Step-Code']);
    assert.deepEqual(await readdir(checkout), []);
    // Patch reaches pin selection even when fetch would reject the existing directory.
    const run = spawnSync(process.execPath, [join(import.meta.dirname, 'ci-step-code.mjs'), 'patch'], {
      cwd, encoding: 'utf8', windowsHide: true, timeout: 10000,
      env: { ...process.env, GIT_CEILING_DIRECTORIES: cwd, DESKTOP_RUNTIME_BASELINE: 'invalid-staging-selector' },
    });
    assert.ifError(run.error);
    assert.equal(run.status, 1);
    assert.doesNotMatch(run.stderr, /Unknown Desktop runtime baseline/);
    assert.match(run.stderr, /rev-parse HEAD/);
  } finally { await removeTestProfile(cwd); }
});
