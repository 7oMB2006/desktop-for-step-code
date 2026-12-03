import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test, type TestContext } from 'node:test';
import { build } from 'esbuild';
import { HookRunners, parseTrustedHookScript } from '../electron/hook-runner';
import { inspectHookExecutable } from '../electron/hook-runtime-actions';
import { buildWindowsHookJob } from '../scripts/build-windows-hook-job.mjs';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';
import { hookFixtureWasm } from './fixtures/hook-runner-wasm.mjs';

const runtimeNode = resolve('runtime/node', process.platform === 'win32' ? 'node.exe' : 'node');
const node = await realpath(existsSync(runtimeNode) ? runtimeNode : process.execPath);
let job = resolve('runtime/windows-hook-job.exe');
let jobFixture: string | undefined;
let jobSha256: string | undefined;
before(async () => {
  if (process.platform !== 'win32') return;
  if (existsSync(job)) {
    job = await realpath(job);
    jobSha256 = createHash('sha256').update(await readFile(job)).digest('hex');
    assert.equal(JSON.parse(await readFile('runtime/manifest.json', 'utf8')).windowsHookJobSha256, jobSha256);
  }
  else {
    jobFixture = await mkdtemp(join(process.env.DESKTOP_TEST_SCRATCH ?? tmpdir(), 'dfsc-hook-job-build-'));
    job = join(jobFixture, 'windows-hook-job.exe');
    jobSha256 = await buildWindowsHookJob(job);
  }
});
after(async () => { if (jobFixture) await removeTestProfile(jobFixture); });

const builds = new Map<string, Promise<Uint8Array>>();
function compile(base: string) {
  let compiled = builds.get(base);
  if (!compiled) {
    compiled = build({ entryPoints: [`electron/${base}.ts`], platform: 'node', format: 'cjs',
      bundle: true, write: false }).then(result => result.outputFiles[0].contents);
    builds.set(base, compiled);
  }
  return compiled;
}
async function create(t: TestContext, interpreterSha256?: string,
  jobMode: 'staged' | 'missing' | 'undeclared' | 'copy' = 'staged') {
  const profile = await realpath(await mkdtemp(join(process.env.DESKTOP_TEST_SCRATCH ?? tmpdir(), 'dfsc-hook-runner-')));
  const workerPath = join(profile, 'worker.cjs');
  const localWorkerPath = join(profile, 'local-worker.cjs');
  await Promise.all([
    compile('hook-runner-worker').then(bytes => writeFile(workerPath, bytes)),
    compile('hook-local-worker').then(bytes => writeFile(localWorkerPath, bytes)),
  ]);
  const windowsHookJobPath = jobMode === 'missing' || jobMode === 'copy' ? join(profile, 'windows-hook-job.exe') : job;
  if (jobMode === 'copy') await copyFile(job, windowsHookJobPath);
  const options = { workerPath, localWorkerPath, interpreterSha256, windowsHookJobPath,
    windowsHookJobSha256: jobMode === 'undeclared' ? undefined : jobSha256 };
  const runners = new HookRunners(node, join(profile, 'work'), options);
  t.after(async () => { await runners.dispose(); await removeTestProfile(profile); });
  return { runners, profile, windowsHookJobPath };
}
const cases = { matching: { type: 'tool.finished' }, expected: { kind: 'block' } };
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('runs managed compute in a disposable child and reads only the explicit input', async t => {
  const { runners } = await create(t);
  const wasm = hookFixtureWasm(cases.expected);
  await runners.validateCommunity(wasm);
  assert.deepEqual(await runners.runCommunity(wasm, cases.matching), cases.expected);
  const echo = hookFixtureWasm(undefined, { mode: 'echo' });
  assert.deepEqual(await runners.runCommunity(echo, { text: 'only visible fields', items: [1, true] }),
    { text: 'only visible fields', items: [1, true] });
  const branch = hookFixtureWasm(cases.expected, { mode: 'branch' });
  assert.deepEqual(await runners.runCommunity(branch, { a: 'write' }), cases.expected);
  assert.equal(await runners.runCommunity(branch, { a: 'read' }), null);
});

test('rejects host imports, implicit start, unbounded or shared memories, and wrong ABI at validation', async t => {
  const { runners } = await create(t);
  const modules = [
    hookFixtureWasm(undefined, { imported: true }), hookFixtureWasm(undefined, { start: true }),
    hookFixtureWasm(undefined, { memoryFlags: 0 }), hookFixtureWasm(undefined, { memoryFlags: 3 }),
    hookFixtureWasm(undefined, { pages: 129 }), hookFixtureWasm(undefined, { resultType: 0x7f }),
    Buffer.alloc(256 * 1024 + 1),
  ];
  for (const module of modules) await assert.rejects(runners.validateCommunity(module), { code: 'invalid-module' });
});

test('rejects out-of-bounds pointer, excessive input/output, unsafe encoding, and a trapping handler', async t => {
  const { runners } = await create(t);
  for (const options of [{ pointer: 0xffffffff }, { length: 8193 }, { allocation: -1 }, { raw: Buffer.from([0xff]) },
    { raw: '{}\n{}' }])
    await assert.rejects(runners.runCommunity(hookFixtureWasm(undefined, options), {}), { code: 'invalid-output' });
  await assert.rejects(runners.runCommunity(hookFixtureWasm(undefined, { mode: 'trap' }), {}), { code: 'process-failed' });
  await assert.rejects(runners.runCommunity(hookFixtureWasm(), { huge: 'x'.repeat(16384) }), { code: 'invalid-input' });
});

test('non-cooperative compute cannot monopolize a lane, and synchronous slots are independent', async t => {
  const { runners } = await create(t);
  await runners.validateCommunity(hookFixtureWasm());
  const spin = hookFixtureWasm(undefined, { mode: 'spin' });
  const first = assert.rejects(runners.runCommunity(spin, {}), { code: 'timed-out' });
  const ctrl = new AbortController();
  const second = assert.rejects(runners.runCommunity(spin, {}, ctrl.signal), { code: 'aborted' });
  await assert.rejects(runners.runCommunity(spin, {}), { code: 'busy' });
  assert.deepEqual(await runners.runCommunity(hookFixtureWasm(), {}, undefined, 'sync'), { kind: 'continue' });
  ctrl.abort();
  await Promise.all([first, second]);
  // Timeout is reported independently of process-exit confirmation.
  await runners.dispose();
  await assert.rejects(runners.runCommunity(hookFixtureWasm(), {}), { code: 'unavailable' });
});

test('trusted local execution authenticates script and interpreter, strips environment, and preserves fixed argv', async t => {
  const { runners, profile } = await create(t);
  const path = join(profile, 'approved hook.cjs');
  const key = 'DFSC_TEST_HOOK_MARKER';
  const original = process.env[key];
  process.env[key] = 'not passed';
  t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
  await writeFile(path, "let text = ''; process.stdin.on('data', chunk => text += chunk).on('end', () => {"
    + "process.stdout.write(JSON.stringify({ body: JSON.parse(text), args: process.argv.slice(2), inherited: !!process.env.DFSC_TEST_HOOK_MARKER })); });");
  const args = ['two words', '--fixed', '', String.raw`quoted \"text" and trailing` + '\\\\',
    '\u8def\u5f84\u{1f642}'.repeat(64), ...Array(11).fill('x'.repeat(256))];
  const receipt = parseTrustedHookScript(JSON.parse(JSON.stringify(await runners.inspectLocalScript(path, args))));
  assert.equal(receipt.interpreter.kind, 'node');
  assert.equal(receipt.bytes, (await lstat(path)).size);
  const input = { ...cases.matching, text: '\u8def\u5f84\u{1f642}'.repeat(416) };
  assert.deepEqual(await runners.runLocal(receipt, input), { body: input, args, inherited: false });
  await assert.rejects(runners.runLocal({ ...receipt, interpreter: { ...receipt.interpreter, identity: '0'.repeat(64) } }, {}), { code: 'stale-script' });
  await writeFile(path, "process.stdout.write('{\"changed\": true}')");
  await assert.rejects(runners.runLocal(receipt, {}), { code: 'stale-script' });
  const fresh = await runners.inspectLocalScript(path);
  assert.deepEqual(await runners.runLocal(fresh, {}), { changed: true });
  await assert.rejects(runners.inspectLocalScript(path, ['bad\0value']), { code: 'invalid-input' });
  await assert.rejects(runners.inspectLocalScript(path, ['\ud800']), { code: 'invalid-input' });
  await assert.rejects(runners.inspectLocalScript(path, Array(1)), { code: 'invalid-input' });
  await assert.rejects(runners.inspectLocalScript(path, [...args, 'too many']), { code: 'invalid-input' });
});

test('a changed staged binary hash and aliases do not become local script approvals', async t => {
  const { runners, profile } = await create(t, '0'.repeat(64));
  const path = join(profile, 'local.cjs');
  await writeFile(path, "process.stdout.write('null')");
  await assert.rejects(runners.inspectLocalScript(path), { code: 'unavailable' });
  const source = join(profile, 'source');
  await mkdir(source);
  await writeFile(join(source, 'local.cjs'), "process.stdout.write('null')");
  const alias = join(profile, 'alias');
  await symlink(source, alias, 'junction');
  await assert.rejects(runners.inspectLocalScript(join(alias, 'local.cjs')), { code: 'invalid-script' });
});

test('approved recipe is executed in selected directory with no plugin-provided shell or host environment', async t => {
  const { runners, profile } = await create(t);
  const program = "require('node:fs').writeFileSync('recipe.txt',JSON.stringify([process.cwd(), process.execPath, process.argv.slice(1)]));";
  const values = ['literal ; %TEMP% $() & fixed', '', String.raw`quoted \"text" and trailing` + '\\\\',
    '/Date(0)/', '2026-01-01T12:30:00Z', ...Array(16).fill('\u8def\u5f84\u{1f642}'.repeat(256))];
  const args = ['-e', program, '--', ...values];
  assert.equal(args.length, 24);
  await runners.runRecipe({ ...await inspectHookExecutable(node), args }, profile);
  const [cwd, launched, received] = JSON.parse(await readFile(join(profile, 'recipe.txt'), 'utf8'));
  assert.equal(cwd.toLowerCase(), profile.toLowerCase());
  assert.equal(dirname(dirname(launched)).toLowerCase(), join(profile, 'work').toLowerCase());
  assert.equal(basename(launched), basename(node));
  assert.deepEqual(received, values);
  assert.deepEqual(await readdir(join(profile, 'work')), []);
});

test('a recipe starts the reviewed snapshot after its source is changed, and refuses later runs of the changed source', async t => {
  const { runners, profile } = await create(t);
  const executable = join(profile, 'reviewed.exe');
  await copyFile(node, executable);
  const reviewed = await inspectHookExecutable(executable);
  const marker = join(profile, 'reviewed.txt');
  const args = ['-e', "require('node:fs').appendFileSync('reviewed.txt','reviewed\\n');"];
  let checks = 0;
  await runners.runRecipe({ ...reviewed, args }, profile, undefined, async () => {
    checks++;
    await writeFile(executable, 'A changed fixture, never executed.');
    return true;
  });
  assert.equal(await readFile(marker, 'utf8'), 'reviewed\n');
  await assert.rejects(runners.runRecipe({ ...reviewed, args }, profile, undefined, () => { checks++; return true; }),
    { code: 'unavailable' });
  assert.equal(checks, 1, 'a digest mismatch must fail before launch authorization');
  assert.equal(await readFile(marker, 'utf8'), 'reviewed\n');
  assert.deepEqual(await readdir(join(profile, 'work')), []);
});

test('a recipe revoked at the launch boundary is not started and the snapshot is removed', async t => {
  const { runners, profile } = await create(t);
  const args = ['-e', "require('node:fs').writeFileSync('unapproved.txt','unexpected');"];
  const controller = new AbortController();
  await assert.rejects(runners.runRecipe({ ...await inspectHookExecutable(node), args }, profile, controller.signal, () => {
    controller.abort();
    return true;
  }), { code: 'aborted' });
  await runners.dispose();
  assert.equal(existsSync(join(profile, 'unapproved.txt')), false);
  assert.deepEqual(await readdir(join(profile, 'work')), []);
});

test('rejects recipes beyond their approved argv or Windows quoted command limit', async t => {
  const { runners, profile } = await create(t);
  const sha256 = 'a'.repeat(64);
  await assert.rejects(runners.runRecipe({ executable: 'node', sha256, args: ['-v'] }, profile), { code: 'invalid-input' });
  assert.throws(() => runners.validateRecipe(node, Array(25).fill('arg'), profile), { code: 'invalid-input' });
  assert.throws(() => runners.validateRecipe(node, ['x'.repeat(1025)], profile), { code: 'invalid-input' });
  assert.throws(() => runners.validateRecipe(node, ['\ud800'], profile), { code: 'invalid-input' });
  const slashHeavy = Array(16).fill('\\'.repeat(1023) + '"');
  if (process.platform === 'win32') {
    assert.doesNotThrow(() => runners.validateRecipe(node, slashHeavy.slice(1), profile));
    await assert.rejects(runners.runRecipe({ executable: node, sha256, args: slashHeavy }, profile), { code: 'invalid-input' });
  } else {
    assert.doesNotThrow(() => runners.validateRecipe(node, slashHeavy, profile));
  }
});

const windowsOnly = { skip: process.platform !== 'win32' };
for (const mode of ['missing', 'undeclared', 'copy'] as const) {
  test(`Windows native hooks refuse the ${mode === 'copy' ? 'changed' : mode} launcher without disabling managed hooks`, windowsOnly, async t => {
    const trusted = await create(t);
    const { runners, profile, windowsHookJobPath } = await create(t, undefined, mode);
    const path = join(profile, 'local.cjs');
    const marker = join(profile, 'uncontained.txt');
    await writeFile(path, "require('node:fs').writeFileSync(process.argv[2], 'unexpected'); process.stdout.write('null');");
    const receipt = await trusted.runners.inspectLocalScript(path, [marker]);
    if (mode === 'copy') {
      assert.deepEqual(await runners.inspectLocalScript(path, [marker]), receipt);
      await writeFile(windowsHookJobPath, Buffer.concat([await readFile(windowsHookJobPath), Buffer.of(1)]));
    }
    await assert.rejects(runners.inspectLocalScript(path), { code: 'unavailable' });
    await assert.rejects(runners.runLocal(receipt, {}), { code: 'unavailable' });
    const args = ['-e', "require('node:fs').writeFileSync('uncontained.txt', 'unexpected')"];
    await assert.rejects(runners.runRecipe({ ...await inspectHookExecutable(node), args }, profile), { code: 'unavailable' });
    assert.equal(existsSync(marker), false);
    assert.deepEqual(await runners.runCommunity(hookFixtureWasm(cases.expected), cases.matching), cases.expected);
  });
}

async function startLocalProcessTree(t: TestContext, runners: HookRunners, profile: string) {
  const invocation = await mkdtemp(join(profile, 'tree-'));
  const path = join(invocation, 'local.cjs');
  const pids = join(invocation, 'pids.txt');
  const child = `
    const fs = require('node:fs'), ready = process.argv[1];
    const grandchild = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 99999)'],
      { stdio: 'ignore', windowsHide: true });
    fs.writeFileSync(ready + '.part', JSON.stringify({ supervisor: Number(process.argv[2]),
      children: [process.ppid, process.pid, grandchild.pid] }));
    fs.renameSync(ready + '.part', ready);
    setInterval(() => {}, 99999);
  `;
  await writeFile(path, `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)},
    '--', process.argv[2], String(process.ppid)], { stdio: 'ignore', windowsHide: true });
    setInterval(() => {}, 99999);`);
  const receipt = await runners.inspectLocalScript(path, [pids]);
  const ctrl = new AbortController();
  const run = runners.runLocal(receipt, {}, ctrl.signal);
  const settled = run.then(
    () => new Error('Local script completed before publishing its process IDs'),
    cause => new Error('Local script failed before publishing its process IDs', { cause }),
  );
  t.after(() => ctrl.abort());
  let report: { supervisor: number; children: number[] };
  for (;;) {
    try { report = JSON.parse(await readFile(pids, 'utf8')); break; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const early = await Promise.race([settled, delay(25)]);
    if (early) throw early;
  }
  const { supervisor, children } = report;
  assert.equal(children.length, 3);
  assert.ok(children.every(pid => Number.isSafeInteger(pid) && pid > 0));
  for (const pid of children) process.kill(pid, 0);
  return { ctrl, run, children, supervisor };
}

async function watchWindowsHookMembers(t: TestContext, children: number[]) {
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const script = `
    $ErrorActionPreference = 'Stop'
    $handles = @([Console]::ReadLine().Split(' ') | ForEach-Object { [Diagnostics.Process]::GetProcessById([int]$_) })
    foreach ($member in $handles) {
      $null = $member.Handle
      if ($member.WaitForExit(0)) { throw 'Hook member exited before cancellation' }
    }
    [Console]::WriteLine('ready')
    if ([Console]::ReadLine() -ne 'check') { exit 3 }
    foreach ($member in $handles) {
      if (-not $member.WaitForExit(0)) { throw 'Hook member still running at release' }
    }
  `;
  const probe = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: probe.stdout });
  const ready = once(lines, 'line');
  const closed = once(probe, 'close');
  t.after(async () => {
    probe.stdin.destroy();
    if (probe.exitCode === null && probe.signalCode === null) probe.kill();
    await closed;
  });
  let errors = '';
  probe.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  probe.stdin.write(`${children.join(' ')}\n`);
  assert.equal(await Promise.race([ready.then(([line]) => line), closed.then(() => errors)]), 'ready');
  return async () => {
    probe.stdin.end('check\n');
    assert.equal((await closed)[0], 0, errors);
  };
}

test('cancelled local Hook Job and its descendants are gone before the release barrier opens', async t => {
  const { runners, profile } = await create(t);
  for (let attempt = 0; attempt < (process.platform === 'win32' ? 3 : 1); attempt++) {
    const { ctrl, run, children } = await startLocalProcessTree(t, runners, profile);
    const checkWindowsHandles = process.platform === 'win32' ? await watchWindowsHookMembers(t, children) : undefined;
    ctrl.abort();
    await assert.rejects(run, { code: 'aborted' });
    await runners.drainCancelled();
    if (checkWindowsHandles) await checkWindowsHandles();
    else for (const pid of children) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  }
  assert.deepEqual(await runners.runCommunity(hookFixtureWasm(cases.expected), cases.matching), cases.expected);
});

test('ordinary Windows recipes can run short-lived grandchildren without poisoning the release barrier', windowsOnly, async t => {
  const { runners, profile } = await create(t);
  const script = join(profile, 'short-lived.cjs');
  const child = `
    const spawnSync = require('node:child_process').spawnSync;
    const cmd = require('node:path').join(process.env.SystemRoot, 'System32', 'cmd.exe');
    for (let i = 0; i < 12; i++)
      if (spawnSync(cmd, ['/d', '/c', 'exit', '0'], { stdio: 'ignore', windowsHide: true }).status !== 0) process.exit(1);
  `;
  const program = `const child = require('node:child_process').spawnSync(process.execPath,
    ['-e', ${JSON.stringify(child)}], { stdio: 'ignore', windowsHide: true });
    if (child.status !== 0) process.exit(1);`;
  await writeFile(script, program);
  const recipe = { ...await inspectHookExecutable(node), args: [script] };
  for (let attempt = 0; attempt < 3; attempt++) await runners.runRecipe(recipe, profile);
  await runners.drainCancelled();
});

test('supervisor death does not open the plugin barrier, even if kill-on-close cleans up', windowsOnly, async t => {
  const { runners, profile } = await create(t);
  const { ctrl, run, children, supervisor } = await startLocalProcessTree(t, runners, profile);
  assert.ok(Number.isSafeInteger(supervisor) && supervisor > 0 && supervisor !== process.pid && !children.includes(supervisor));
  process.kill(supervisor, 'SIGKILL');
  ctrl.abort();
  await assert.rejects(run, { code: 'aborted' });
  await assert.rejects(runners.drainCancelled(), { code: 'release-unconfirmed' });
  // OS cleanup can succeed even when its verifier cannot run. Do not substitute fixture PID evidence in production.
  await assert.rejects(runners.drainCancelled(), { code: 'release-unconfirmed' });
  for (const pid of children) {
    const expires = Date.now() + 1500;
    for (;;) {
      try { process.kill(pid, 0); }
      catch (error: any) { assert.equal(error.code, 'ESRCH'); break; }
      assert.ok(Date.now() < expires, 'owned fixture child did not exit');
      await delay(30);
    }
  }
});
