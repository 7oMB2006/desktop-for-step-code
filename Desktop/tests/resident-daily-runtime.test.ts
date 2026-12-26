import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { matchesResidentAsset, residentCandidateProof, RuntimeExecutionPreference } from '../electron/resident-daily-runtime';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const proof = { manifestSha256: sha('manifest'), entrySha256: sha('entry'), windowsRuntimeJobSha256: sha('job') };
const distribution = { platform: 'win32', arch: 'x64', overlay: true, preview: false, manifestSha256: proof.manifestSha256 };

test('daily authority requires explicit metadata tied to a Windows x64 overlay manifest', () => {
  assert.equal(residentCandidateProof(undefined, distribution), undefined);
  assert.deepEqual(residentCandidateProof(proof, distribution), {
    entrySha256: proof.entrySha256, windowsRuntimeJobSha256: proof.windowsRuntimeJobSha256,
  });
  for (const context of [
    { platform: 'darwin' }, { arch: 'arm64' }, { overlay: false }, { preview: true }, { manifestSha256: undefined },
    { manifestSha256: sha('unrelated manifest') },
  ]) assert.throws(() => residentCandidateProof(proof, { ...distribution, ...context }), /does not match/);
  for (const value of [true, false, null, [], {}, { ...proof, windowsRuntimeJobSha256: 'unverified' }])
    assert.throws(() => residentCandidateProof(value, distribution), /does not match/);
});

async function settingsFile(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'dfsc-runtime-mode-'));
  t.after(() => removeTestProfile(root));
  return join(root, 'runtime-execution.json');
}

test('first-run cohort cannot override explicit modes, malformed settings or missing helpers', async t => {
  const file = await settingsFile(t);
  assert.equal((await RuntimeExecutionPreference.load(file, false, true)).snapshot().active, 'legacy');
  const launch = await RuntimeExecutionPreference.load(file, true, true);
  assert.equal(launch.snapshot().active, 'resident');
  await launch.save('legacy', () => true);
  assert.equal((await RuntimeExecutionPreference.load(file, true, true)).snapshot().active, 'legacy');
  for (const bad of ['{', '{}', '{"mode":"unknown"}']) {
    await writeFile(file, bad);
    assert.equal((await RuntimeExecutionPreference.load(file, true, true)).snapshot().active, 'legacy');
    assert.equal(await readFile(file, 'utf8'), bad);
  }
});

test('missing or changed resident assets fail closed', async t => {
  const file = await settingsFile(t);
  assert.equal(matchesResidentAsset(file, sha('job')), false);
  await writeFile(file, 'job');
  assert.equal(matchesResidentAsset(file, true), false);
  assert.equal(matchesResidentAsset(file, sha('changed')), false);
  assert.equal(matchesResidentAsset(file, sha('job')), true);
});

test('saving changes desired mode only; relaunch reads it and rollback retains the current latched mode', async t => {
  const file = await settingsFile(t);
  const launch = await RuntimeExecutionPreference.load(file, true);
  assert.deepEqual(launch.snapshot(), { desired: 'legacy', active: 'legacy', available: true });
  assert.deepEqual(await launch.save('resident', () => true), { desired: 'resident', active: 'legacy', available: true });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { mode: 'resident' });

  const relaunched = await RuntimeExecutionPreference.load(file, true);
  assert.deepEqual(relaunched.snapshot(), { desired: 'resident', active: 'resident', available: true });
  assert.deepEqual(await relaunched.save('legacy', () => true), { desired: 'legacy', active: 'resident', available: true });
  assert.deepEqual((await RuntimeExecutionPreference.load(file, true)).snapshot(),
    { desired: 'legacy', active: 'legacy', available: true });
});

test('invalid persisted settings default to CLI; an unavailable helper still allows clearing an opt-in', async t => {
  const file = await settingsFile(t);
  for (const value of ['malformed', '{"mode":true}', 'null', '{"mode":"unknown"}']) {
    await writeFile(file, value);
    assert.deepEqual((await RuntimeExecutionPreference.load(file, true)).snapshot(),
      { desired: 'legacy', active: 'legacy', available: true });
  }
  await writeFile(file, '{"mode":"resident"}');
  const unavailable = await RuntimeExecutionPreference.load(file, false);
  assert.deepEqual(unavailable.snapshot(), { desired: 'resident', active: 'legacy', available: false });
  await assert.rejects(unavailable.save('resident', () => true), /unavailable/);
  assert.deepEqual(await unavailable.save('legacy', () => true), { desired: 'legacy', active: 'legacy', available: false });
});

test('queued or reloaded senders cannot commit stale or malformed settings', async t => {
  const file = await settingsFile(t);
  const policy = await RuntimeExecutionPreference.load(file, true);
  let checks = 0;
  await assert.rejects(policy.save('resident', () => ++checks === 1), /unavailable/);
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  assert.deepEqual(await readdir(dirname(file)), []);
  const enable = policy.save('resident', () => true);
  const invalid = policy.save({ mode: 'resident' }, () => true);
  const disable = policy.save('legacy', () => true);
  assert.equal((await enable).desired, 'resident');
  await assert.rejects(invalid, /Invalid/);
  assert.equal((await disable).desired, 'legacy');
  await policy.flush();
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { mode: 'legacy' });
});
