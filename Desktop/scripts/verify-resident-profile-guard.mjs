import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { link, mkdir, readFile, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';
import { requireVisibleDesktop } from './desktop-acceptance.mjs';

const [evidenceArg, buildArg, ...unexpected] = process.argv.slice(2);
assert.ok(evidenceArg && buildArg && !unexpected.length,
  'Usage: node verify-resident-profile-guard.mjs <new evidence dir> <built Desktop directory or win-unpacked EXE>');
assert.equal(process.platform, 'win32');
requireVisibleDesktop('Negative startup probes deliberately omit or invalidate the isolation profile');
const build = await realpath(buildArg);
const packaged = (await stat(build)).isFile();
assert.ok(!packaged || build.toLowerCase().endsWith('.exe'));
const cwd = packaged ? dirname(build) : build;
const executable = packaged ? build : fileURLToPath(new URL('../node_modules/electron/dist/electron.exe', import.meta.url));
const resources = packaged ? join(cwd, 'resources') : cwd;
const runtime = join(resources, 'runtime');
const app = packaged ? join(resources, 'app.asar') : join(cwd, 'dist', 'main.cjs');
const manifest = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
assert.ok(manifest.patches?.includes('desktop-resident-executor-v1'), 'Requires a staged resident overlay');
const evidence = resolve(evidenceArg);
await mkdir(evidence);
const isolated = await realpath(await mkdtemp(join(evidence, 'guard-')));
const home = join(isolated, 'home');
const appData = join(home, 'AppData', 'Roaming');
const localAppData = join(home, 'AppData', 'Local');
const fakeStep = join(home, '.stepcode');
const fakeSessions = join(fakeStep, 'sessions');
const browser = join(isolated, 'chromium');
const fakeTemp = join(isolated, 'temp');
const redirectedRoot = join(isolated, 'redirected-root');
const redirectedRuntime = join(isolated, 'redirected-runtime');
const redirectedSessions = join(isolated, 'redirected-sessions');
const linkedPreferences = join(isolated, 'linked-preferences');
const fixtureMarker = join(fakeStep, 'fixture-marker');
const fixtureValue = 'Guard must not alter this synthetic Step Code profile.\n';
const cases = {
  withoutFlagOrProfile: {},
  withFlagWithoutProfile: { DFSC_RESIDENT_EXECUTOR: '1' },
  relativeProfile: { DFSC_RESIDENT_EXECUTOR: '1', DESKTOP_TEST_USER_DATA: '.' },
  protectedProfileEvenWhenFlagOff: { DFSC_RESIDENT_EXECUTOR: '0', DESKTOP_TEST_USER_DATA: fakeStep },
  redirectedRoot: { DFSC_RESIDENT_EXECUTOR: '1', DESKTOP_TEST_USER_DATA: redirectedRoot },
  redirectedRuntime: { DFSC_RESIDENT_EXECUTOR: '1', DESKTOP_TEST_USER_DATA: redirectedRuntime },
  redirectedSessionsEvenWhenFlagOff: { DFSC_RESIDENT_EXECUTOR: '0', DESKTOP_TEST_USER_DATA: redirectedSessions },
  linkedPreferences: { DFSC_RESIDENT_EXECUTOR: '1', DESKTOP_TEST_USER_DATA: linkedPreferences },
};
const receipt = { packaged, appSha256: createHash('sha256').update(await readFile(app)).digest('hex'), cases: [] };
const execute = promisify(execFile);
try {
  await Promise.all([appData, localAppData, fakeSessions, browser, fakeTemp, redirectedRuntime,
    join(redirectedSessions, 'step-runtime'), linkedPreferences].map(path => mkdir(path, { recursive: true })));
  await writeFile(fixtureMarker, fixtureValue);
  await symlink(fakeTemp, redirectedRoot, 'junction');
  await symlink(fakeStep, join(redirectedRuntime, 'step-runtime'), 'junction');
  await symlink(fakeSessions, join(redirectedSessions, 'step-runtime', 'sessions'), 'junction');
  await link(fixtureMarker, join(linkedPreferences, 'preferences.json'));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(APPDATA|LOCALAPPDATA|HOME|USERPROFILE|TEMP|TMP|ELECTRON_RUN_AS_NODE|DESKTOP_DEV_URL|DESKTOP_TEST_|DESKTOP_ACCEPTANCE_|DFSC_RESIDENT_EXECUTOR|NODE_OPTIONS|STEP|PI_|AI_AGENT)/i.test(key)
    || /(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|COOKIE)$/i.test(key)) delete env[key];
  Object.assign(env, { APPDATA: appData, LOCALAPPDATA: localAppData, HOME: home, USERPROFILE: home,
    TEMP: fakeTemp, TMP: fakeTemp, DESKTOP_TEST_NO_FOCUS: '1' });
  const args = [...(packaged ? [] : [cwd]), `--user-data-dir=${browser}`];
  for (const [name, overrides] of Object.entries(cases)) {
    await assert.rejects(execute(executable, args, { cwd, env: { ...env, ...overrides },
      windowsHide: true, maxBuffer: 32 * 1024, timeout: 15_000 }), error => {
      assert.equal(error.code, 1, `${name} did not refuse startup promptly`);
      assert.match(`${error.stdout}\n${error.stderr}`, /separate test profile.*resident execution preview|resident execution preview.*separate test profile/i);
      return true;
    });
    receipt.cases.push(name);
  }
  const appProfile = join(appData, 'Desktop for Step Code');
  for (const path of [fakeStep, browser, appProfile, fakeTemp]) {
    await assert.rejects(stat(join(path, 'step-runtime')), { code: 'ENOENT' });
    await assert.rejects(stat(join(path, 'preferences.json')), { code: 'ENOENT' });
  }
  await assert.rejects(stat(join(fakeStep, 'config.toml')), { code: 'ENOENT' });
  await assert.rejects(stat(join(redirectedSessions, 'step-runtime', 'config.toml')), { code: 'ENOENT' });
  await assert.rejects(stat(join(linkedPreferences, 'step-runtime')), { code: 'ENOENT' });
  assert.equal(await readFile(fixtureMarker, 'utf8'), fixtureValue);
} catch (error) {
  receipt.error = error.stack ?? String(error);
} finally {
  try { await removeTestProfile(isolated); }
  catch (error) { receipt.cleanupError = error.message; }
  receipt.passed = !receipt.error && !receipt.cleanupError && receipt.cases.length === Object.keys(cases).length;
  await writeFile(join(evidence, 'acceptance.json'), `${JSON.stringify(receipt, null, 2)}\n`);
  if (!receipt.passed) console.error(receipt.error ?? receipt.cleanupError);
  console.log(`Evidence: ${evidence}`);
  process.exitCode = receipt.passed ? 0 : 1;
}
