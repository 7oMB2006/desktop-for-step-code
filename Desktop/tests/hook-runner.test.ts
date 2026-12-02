import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { build } from 'esbuild';
import { HookRunners, parseTrustedHookScript } from '../electron/hook-runner';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';
import { hookFixtureWasm } from './fixtures/hook-runner-wasm.mjs';

const runtimeNode = resolve('runtime/node', process.platform === 'win32' ? 'node.exe' : 'node');
const node = await realpath(existsSync(runtimeNode) ? runtimeNode : process.execPath);
const job = resolve('electron/windows-runtime-job.ps1');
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
async function create(t: TestContext, interpreterSha256?: string) {
  const profile = await realpath(await mkdtemp(join(process.env.DESKTOP_TEST_SCRATCH ?? tmpdir(), 'dfsc-hook-runner-')));
  const workerPath = join(profile, 'worker.cjs');
  const localWorkerPath = join(profile, 'local-worker.cjs');
  await Promise.all([
    compile('hook-runner-worker').then(bytes => writeFile(workerPath, bytes)),
    compile('hook-local-worker').then(bytes => writeFile(localWorkerPath, bytes)),
  ]);
  const runners = new HookRunners(node, join(profile, 'work'), { workerPath, localWorkerPath, windowsJobPath: job, interpreterSha256 });
  t.after(async () => { await runners.dispose(); await removeTestProfile(profile); });
  return { runners, profile };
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
  const receipt = parseTrustedHookScript(JSON.parse(JSON.stringify(await runners.inspectLocalScript(path, ['two words', '--fixed']))));
  assert.equal(receipt.interpreter.kind, 'node');
  assert.equal(receipt.bytes, (await lstat(path)).size);
  assert.deepEqual(await runners.runLocal(receipt, cases.matching), { body: cases.matching, args: ['two words', '--fixed'], inherited: false });
  await assert.rejects(runners.runLocal({ ...receipt, interpreter: { ...receipt.interpreter, identity: '0'.repeat(64) } }, {}), { code: 'stale-script' });
  await writeFile(path, "process.stdout.write('{\"changed\": true}')");
  await assert.rejects(runners.runLocal(receipt, {}), { code: 'stale-script' });
  const fresh = await runners.inspectLocalScript(path);
  assert.deepEqual(await runners.runLocal(fresh, {}), { changed: true });
  await assert.rejects(runners.inspectLocalScript(path, ['bad\0value']), { code: 'invalid-input' });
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
  const program = "require('node:fs').writeFileSync('recipe.txt',JSON.stringify([process.cwd(), process.argv.slice(1)]));";
  const values = ['literal ; %TEMP% $() & fixed', '', String.raw`quoted \"text" and trailing` + '\\\\',
    '/Date(0)/', '2026-01-01T12:30:00Z', ...Array(16).fill('\u8def\u5f84\u{1f642}'.repeat(256))];
  const args = ['-e', program, '--', ...values];
  assert.equal(args.length, 24);
  await runners.runRecipe(node, args, profile);
  const [cwd, received] = JSON.parse(await readFile(join(profile, 'recipe.txt'), 'utf8'));
  assert.equal(cwd.toLowerCase(), profile.toLowerCase());
  assert.deepEqual(received, values);
});

test('rejects recipes beyond their approved argv or Windows quoted command limit', async t => {
  const { runners, profile } = await create(t);
  await assert.rejects(runners.runRecipe('node', ['-v'], profile), { code: 'invalid-input' });
  assert.throws(() => runners.validateRecipe(node, Array(25).fill('arg'), profile), { code: 'invalid-input' });
  assert.throws(() => runners.validateRecipe(node, ['x'.repeat(1025)], profile), { code: 'invalid-input' });
  assert.throws(() => runners.validateRecipe(node, ['\ud800'], profile), { code: 'invalid-input' });
  const slashHeavy = Array(16).fill('\\'.repeat(1023) + '"');
  if (process.platform === 'win32') {
    assert.doesNotThrow(() => runners.validateRecipe(node, slashHeavy.slice(1), profile));
    await assert.rejects(runners.runRecipe(node, slashHeavy, profile), { code: 'invalid-input' });
  } else {
    assert.doesNotThrow(() => runners.validateRecipe(node, slashHeavy, profile));
  }
});

test('cancelled local script cannot leave its cooperating child process running', async t => {
  const { runners, profile } = await create(t);
  const path = join(profile, 'local.cjs');
  const pids = join(profile, 'pids.txt');
  await writeFile(path, "const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 99999)'],"
    + " { stdio: 'ignore', windowsHide: true });"
    + " require('node:fs').writeFileSync(process.argv[2], JSON.stringify([process.pid, child.pid])); setInterval(() => {}, 99999);");
  const receipt = await runners.inspectLocalScript(path, [pids]);
  const ctrl = new AbortController();
  const run = assert.rejects(runners.runLocal(receipt, {}, ctrl.signal), { code: 'aborted' });
  t.after(() => ctrl.abort());
  const until = Date.now() + 2600;
  while (!existsSync(pids) && Date.now() < until) await delay(25);
  let children: number[];
  try {
    children = JSON.parse(await readFile(pids, 'utf8'));
  } finally { ctrl.abort(); }
  assert.equal(children.length, 2);
  assert.ok(children.every(pid => Number.isSafeInteger(pid) && pid > 0));
  await run;
  await runners.dispose();
  for (const pid of children) {
    const expires = Date.now() + 1500;
    for (;;) {
      try { process.kill(pid, 0); }
      catch (error: any) { assert.equal(error.code, 'ESRCH'); break; }
      assert.ok(Date.now() < expires, 'owned child did not exit');
      await delay(30);
    }
  }
});
