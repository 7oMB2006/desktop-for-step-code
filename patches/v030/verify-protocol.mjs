import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkWindowsRuntime } from '../../Desktop/scripts/release-runtime.mjs';
import { defaultRuntimeBaseline, rollbackRuntimeBaseline, windowsReleaseBaseline } from '../../Desktop/scripts/runtime-baseline.mjs';
import { mkdtemp, retainTestProfile } from '../../Desktop/scripts/test-profile.mjs';
import { sha256File, sha256Tree } from '../../Desktop/scripts/verification-artifacts.mjs';

const [mode, input, destination, ...extra] = process.argv.slice(2);
assert.ok(['--rollback-v018', '--rehearse-v030', '--default-v030'].includes(mode) && !extra.length
  && isAbsolute(input) && isAbsolute(destination), 'Pass mode, absolute runtime and fresh evidence directory');
const rehearsal = mode === '--rehearse-v030';
const rollback = mode === '--rollback-v018';
const baseline = rollback ? rollbackRuntimeBaseline : windowsReleaseBaseline;
if (mode === '--default-v030') assert.equal(defaultRuntimeBaseline, baseline, 'v030 must be the compiled default');
const runtime = await realpath(input);
assert.equal(basename(runtime), 'runtime');
const output = join(await realpath(dirname(destination)), basename(destination));
const child = relative(runtime, output);
assert.ok(isAbsolute(child) || child.startsWith(`..${sep}`), 'Keep evidence outside the runtime');
const desktop = fileURLToPath(new URL('../../Desktop/', import.meta.url));
const tsx = pathToFileURL(createRequire(join(desktop, 'package.json')).resolve('tsx')).href;
const tests = ['clm', 'compaction-settings', 'cron-owner', 'execution-outcomes', 'long-session',
  'project-instructions', 'slash', 'steppage', 'summary'].map(name => join(desktop, `tests/${name}-runtime.test.ts`));
const hashes = () => Promise.all([...tests, join(desktop, 'tests/fixtures/public-evaluation.ts')]
  .map(async file => ({ name: basename(file), sha256: await sha256File(file) })));
const files = await hashes();
await checkWindowsRuntime(runtime, baseline, { releaseRehearsal: rehearsal });
const runtimeTreeSha256 = await sha256Tree(runtime);
await mkdir(output);
const home = await mkdtemp(join(output, 'profile-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles.*|programw6432|processor_architecture)$/i.test(key)));
const result = spawnSync(process.execPath, ['--import', tsx, '--test', '--test-reporter=tap', '--test-concurrency=1', ...tests], {
  cwd: dirname(runtime), windowsHide: true, encoding: 'utf8',
  env: { ...env, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home, TMPDIR: home,
    STEPCODE_DISABLE_TELEMETRY: '1', HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9',
    NO_PROXY: 'localhost,127.0.0.1', ...(rehearsal ? { DFSC_TEST_RELEASE_REHEARSAL: '1' }
      : rollback ? { DFSC_TEST_ROLLBACK_V018: '1' } : {}) },
});
if (result.error || result.signal) retainTestProfile(home);
if (result.error) throw result.error;
const tap = result.stdout;
const report = join(output, 'protocol.tap');
await writeFile(report, tap, { flag: 'wx' });
assert.equal(result.status, 0, `Protocol tests failed: ${report}`);
const names = [...tap.matchAll(/^ok \d+ - (.+)$/gm)].map(match => match[1]);
const skipped = names.filter(name => name.includes(' # SKIP'));
assert.deepEqual(skipped, ['fresh macOS StepPage uses only the Desktop transport while personal PATH and HOME remain untouched # SKIP']);
assert.ok(names.length >= 21 && new Set(names).size === names.length);
const passed = names.length - skipped.length;
for (const [field, count] of Object.entries({ tests: names.length, pass: passed, skipped: 1, fail: 0, cancelled: 0, todo: 0 }))
  assert.match(tap, new RegExp(`^# ${field} ${count}$`, 'm'));
assert.deepEqual(await hashes(), files);
assert.equal(await sha256Tree(runtime), runtimeTreeSha256);
await writeFile(join(output, 'protocol.json'), JSON.stringify({
  mode, baseline, node: process.version, runtimeTreeSha256, files, passed, skipped, names, tapSha256: await sha256File(report),
}, null, 2) + '\n', { flag: 'wx' });
console.log(`${baseline}: ${passed} passed, one macOS-only skip. ${report}`);
