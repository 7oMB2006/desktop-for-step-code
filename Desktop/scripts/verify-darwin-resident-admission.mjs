import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';
import { sha256File, sha256Tree } from './verification-artifacts.mjs';

const [app, integrityPath, evidence, ...extra] = process.argv.slice(2);
assert.equal(`${process.platform}-${process.arch}`, 'darwin-arm64');
assert.ok([app, integrityPath, evidence].every(path => path && isAbsolute(path)) && !extra.length);
const resources = join(await realpath(app), 'Contents/Resources');
const runtime = join(resources, 'runtime');
const desktop = join(app, 'Contents/MacOS/DFSC Public Image Evaluation');
const node = join(runtime, 'node/node');
const integrity = JSON.parse(await readFile(integrityPath, 'utf8'));
const manifest = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
assert.equal(manifest.platform, 'darwin');
assert.equal(manifest.arch, 'arm64');
assert.equal(manifest.evaluationOnly, true);
assert.deepEqual(manifest.patches, [], 'Do not advertise a Darwin resident executor');
assert.equal(manifest.commit, integrity.candidate.upstreamCommit);
assert.equal(manifest.patchedTree, integrity.candidate.patchedTree);
assert.equal(manifest.patchSha256, integrity.candidate.patchSha256);
assert.equal(integrity.carrier.platform, manifest.platform);
assert.equal(integrity.carrier.arch, manifest.arch);
assert.equal(manifest.entry, 'step/dist/bundle/step.js');
assert.equal(await sha256File(node), manifest.nodeSha256);
assert.equal(await sha256File(desktop), integrity.executableSha256);
assert.equal(await sha256File(join(resources, 'app.asar')), integrity.appAsarSha256);
assert.equal(await sha256Tree(runtime), integrity.runtimeSha256);
assert.equal(await sha256Tree(join(runtime, 'step/dist/bundle')), integrity.candidateBundleSha256);

await mkdir(evidence);
const fixture = await realpath(await mkdtemp(join(evidence, 'fixture-')));
const home = join(fixture, 'home');
const profile = join(fixture, 'profile');
const browser = join(fixture, 'chromium');
const storage = join(profile, 'step-runtime');
const project = join(fixture, 'project');
const sessions = join(storage, 'sessions');
const execute = promisify(execFile);
const cases = [];
try {
  await Promise.all([home, browser, project, sessions].map(path => mkdir(path, { recursive: true })));
  await writeFile(join(sessions, 'unchanged.jsonl'), '{"fixture":"no writer was admitted"}\n', { flag: 'wx' });
  await writeFile(join(project, 'unchanged.txt'), 'project belongs to the existing writer\n', { flag: 'wx' });
  const roots = [home, profile, project];
  const snapshot = () => Promise.all(roots.map(async path => ({
    entries: (await readdir(path, { recursive: true })).sort(), sha256: await sha256Tree(path),
  })));
  const before = await snapshot();
  const env = {
    PATH: '/usr/bin:/bin', LC_ALL: 'C', HOME: home, CFFIXED_USER_HOME: home,
    TMPDIR: fixture, DESKTOP_TEST_NO_FOCUS: '1',
  };
  const rejects = async (name, executable, args, overrides, expected) => {
    await assert.rejects(execute(executable, args,
      { cwd: project, env: { ...env, ...overrides }, timeout: 15000, maxBuffer: 64 * 1024 }),
    error => {
      assert.equal(error.code, 1, `${name} must refuse instead of starting a writer`);
      assert.equal(error.killed, false);
      assert.match(error.stderr, expected);
      assert.equal(error.stdout, '', 'No resident binding or legacy RPC acknowledgement');
      return true;
    });
    assert.deepEqual(await snapshot(), before, `${name} changed persisted data`);
    cases.push(name);
  };
  const args = [`--user-data-dir=${browser}`];
  const noRetirement = /Darwin resident execution refused: native writer retirement is unconfirmed/;
  await rejects('candidate without opt-in', desktop, args, {}, noRetirement);
  await rejects('candidate with isolated profile and opt-in', desktop, args,
    { DESKTOP_TEST_USER_DATA: profile, DFSC_RESIDENT_EXECUTOR: '1' }, noRetirement);
  await rejects('packaged CLI resident entry', node, [join(runtime, manifest.entry), '--desktop-resident-stdio'], {
    STEP_CLIENT: 'desktop-for-step-code',
    STEPCODE_STORAGE_ROOT_DIR: storage,
    STEP_CODING_AGENT_DIR: join(storage, 'agent'),
    STEP_CODING_AGENT_SESSION_DIR: sessions,
    STEPCODE_AUTH_PATH: join(storage, 'auth.json'),
    STEPCODE_LEGACY_AUTH_PATH: join(storage, 'legacy-auth.json'),
    DFSC_RESIDENT_JOB_EXE: join(runtime, 'windows-resident-job.exe'),
  }, /The Desktop resident host requires Windows and explicit isolated profile paths/);
} finally {
  await removeTestProfile(fixture);
}
await writeFile(join(evidence, 'result.json'), JSON.stringify({
  scope: 'darwin-arm64-packaged-resident-denial-not-lifecycle-acceptance',
  upstream: manifest.commit, patchedTree: manifest.patchedTree, runtimeSha256: integrity.runtimeSha256,
  desktopExecutableSha256: integrity.executableSha256, cases,
}, null, 2) + '\n', { flag: 'wx' });
