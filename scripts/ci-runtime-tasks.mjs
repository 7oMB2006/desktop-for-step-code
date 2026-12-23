import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readAcceptanceRuntime } from '../Desktop/scripts/acceptance-runtime-pin.mjs';
import { checkWindowsRuntime } from '../Desktop/scripts/release-runtime.mjs';
import { defaultRuntimeBaseline, rollbackRuntimeBaseline, windowsReleaseBaseline } from '../Desktop/scripts/runtime-baseline.mjs';
import { mkdtemp, retainTestProfile } from '../Desktop/scripts/test-profile.mjs';
import { sha256File, sha256Tree } from '../Desktop/scripts/verification-artifacts.mjs';

const desktop = resolve(import.meta.dirname, '../Desktop');
const resources = 'background-task-resources-rpc';
const cases = {
  standalone: ['background-task-rpc', 'background-command-runtime', 'background-task-macos-rpc'],
  cli: [resources], fallback: [resources], host: [resources], keeper: [resources],
};
const evidence = {
  standalone: 'both natural exits delivered one notice each',
  cli: 'dedicated CLI: selected stop, isolated peers, one notice, port reused',
  fallback: 'untrusted Job: logs only, stop refused',
  host: 'reclaimed after host exit',
  keeper: 'reclaimed after keeper exit',
};

export function taskCase(name, runtime) {
  assert.ok(Object.hasOwn(cases, name), 'Unknown task case');
  const env = { DFSC_TEST_BACKGROUND_NOTICES: '1' };
  if (name === 'standalone') Object.assign(env, {
    DFSC_TEST_BACKGROUND_COMMAND_ENTRY: join(runtime, 'step/dist/bundle/step.js'),
    DFSC_TEST_BACKGROUND_JOB_VERIFIER: join(runtime, 'windows-hook-job.exe'),
  });
  else Object.assign(env, {
    DFSC_TEST_TASK_RESOURCES_RUNTIME: runtime,
    DFSC_TEST_TASK_RESOURCES_CLI: '1',
    DFSC_TEST_TASK_RESOURCES_FALLBACK: name === 'fallback' ? '1' : '0',
    DFSC_TEST_TASK_RESOURCES_CRASH: ['host', 'keeper'].includes(name) ? name : '',
  });
  return { env, tests: cases[name].map(file => `tests/${file}.test.ts`) };
}

export function checkTaskTap(name, tap) {
  assert.ok(Object.hasOwn(cases, name));
  const passed = cases[name].length;
  for (const [key, count] of Object.entries({ tests: passed, pass: passed, fail: 0, cancelled: 0, skipped: 0, todo: 0 }))
    assert.match(tap, new RegExp(`^# ${key} ${count}$`, 'm'), `${name}: unexpected ${key}`);
  assert.ok(tap.split(/\r?\n/).includes(`# ${evidence[name]}`), `${name}: missing task evidence`);
  return { name, passed, evidence: evidence[name] };
}

async function main([mode, input, destination, ...extra]) {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  const ci = mode === '--ci';
  const candidate = mode === '--runtime-candidate';
  assert.ok(!extra.length && (ci ? input === undefined : (candidate || mode === '--rehearse-v030')
    && isAbsolute(input) && isAbsolute(destination)), 'Use --ci or an explicit Windows runtime mode and fresh output');
  const root = ci ? desktop : await realpath(input);
  const exe = candidate ? join(root, 'Desktop for Step Code.exe') : undefined;
  const runtime = await realpath(ci ? join(root, 'runtime') : candidate ? join(root, 'resources/runtime') : root);
  if (ci && defaultRuntimeBaseline === rollbackRuntimeBaseline) {
    await readAcceptanceRuntime(runtime);
    console.log('v018 control verified; dedicated v030 task gate not applicable.');
    return;
  }
  if (candidate) await readAcceptanceRuntime(runtime, exe);
  else await checkWindowsRuntime(runtime, windowsReleaseBaseline, { releaseRehearsal: !ci });
  const manifest = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
  const node = join(runtime, 'node/node.exe');
  assert.equal(await sha256File(node), await sha256File(process.execPath));
  for (const [file, key] of [['windows-hook-job.exe', 'windowsHookJobSha256'], ['windows-resident-job.exe', 'windowsResidentJobSha256'],
    ['windows-task-resources.exe', 'taskResourceHelperSha256']])
    assert.equal(await sha256File(join(runtime, file)), manifest[key]);
  const runtimeTreeSha256 = await sha256Tree(runtime);
  const receipt = candidate ? JSON.parse(await readFile(join(root, '../../package-integrity.json'), 'utf8')) : undefined;
  const checkPackage = async () => {
    if (!candidate) return;
    assert.equal(receipt.executable, 'win-unpacked/Desktop for Step Code.exe');
    assert.equal(receipt.runtimePin, manifest.commit);
    assert.equal(receipt.runtimeTreeSha256, runtimeTreeSha256);
    assert.equal(receipt.runtimeCandidate.manifestSha256, await sha256File(join(runtime, 'manifest.json')));
    assert.equal(receipt.sha256, await sha256File(exe));
    assert.equal(receipt.appAsarSha256, await sha256File(join(root, 'resources/app.asar')));
  };
  await checkPackage();
  if (ci) {
    destination = join(desktop, 'test-results/runtime-tasks');
    await mkdir(dirname(destination), { recursive: true });
  }
  const output = join(await realpath(dirname(destination)), basename(destination));
  const child = relative(runtime, output);
  assert.ok(isAbsolute(child) || child.startsWith(`..${sep}`), 'Keep evidence outside the runtime');
  await mkdir(output);
  const tsx = pathToFileURL(createRequire(join(desktop, 'package.json')).resolve('tsx')).href;
  const parent = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles.*|programw6432|processor_architecture)$/i.test(key)));
  const results = [];
  const inputs = [...new Set(Object.values(cases).flat())].map(file => `tests/${file}.test.ts`);
  inputs.push('tests/fixtures/background-environment.ts');
  const hashes = () => Promise.all(inputs.map(async file => ({ file, sha256: await sha256File(join(desktop, file)) })));
  const files = await hashes();
  for (const name of Object.keys(cases)) {
    const { env, tests } = taskCase(name, runtime);
    const home = await mkdtemp(join(tmpdir(), 'dfsc-tasks-'));
    console.log(`Windows tasks: ${name}`);
    const result = spawnSync(node, ['--import', tsx, '--test', '--test-reporter=tap', '--test-concurrency=1', ...tests], {
      cwd: desktop, windowsHide: true, encoding: 'utf8',
      env: { ...parent, ...env, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
        TMP: home, TEMP: home, TMPDIR: home, STEPCODE_DISABLE_TELEMETRY: '1',
        HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: 'localhost,127.0.0.1' },
    });
    if (result.error || result.signal) retainTestProfile(home);
    if (result.error) throw result.error;
    const report = join(output, `${name}.tap`);
    await writeFile(report, result.stdout, { flag: 'wx' });
    if (result.status !== 0) {
      for (const line of result.stderr.split(/\r?\n/)) {
        if (/^Windows runtime Job release unconfirmed \((?:timeout|job-not-empty|invalid-job-name|job-query-failed|helper-compile-failed|helper-failed)\)$/.test(line))
          console.error(line);
      }
    }
    assert.equal(result.status, 0, `Task case failed: ${report}`);
    results.push({ ...checkTaskTap(name, result.stdout), tests, tapSha256: await sha256File(report) });
  }
  await checkPackage();
  assert.deepEqual(await hashes(), files, 'Task fixtures changed during acceptance');
  assert.equal(await sha256Tree(runtime), runtimeTreeSha256, 'Runtime changed during task acceptance');
  await writeFile(join(output, 'tasks.json'), JSON.stringify({ mode, commit: manifest.commit, tree: manifest.tree,
    runtimeTreeSha256, appAsarSha256: receipt?.appAsarSha256, exeSha256: receipt?.sha256, files, results },
  null, 2) + '\n', { flag: 'wx' });
  console.log(`All Windows task cases passed: ${output}`);
}

if (import.meta.main) await main(process.argv.slice(2));
