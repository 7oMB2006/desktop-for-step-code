import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { checkWindowsRuntime } from '../Desktop/scripts/release-runtime.mjs';
import { candidateRuntimeBaseline, evaluationPatchFile, rollbackRuntimeBaseline } from '../Desktop/scripts/runtime-baseline.mjs';
import { sha256Tree } from '../Desktop/scripts/verification-artifacts.mjs';

const args = process.argv.slice(2);
assert.ok(args.length === 3 && args.every(isAbsolute),
  'Pass absolute paths to the staged v018 runtime, staged candidate and fresh package output');
const [control, candidate] = await Promise.all(args.slice(0, 2).map(path => realpath(path)));
const output = resolve(args[2]);
assert.equal(basename(control), 'runtime');
assert.equal(await realpath(dirname(output)), dirname(output), 'Use a canonical package parent directory');
const fromControl = relative(control, output);
assert.ok(isAbsolute(fromControl) || fromControl.startsWith(`..${sep}`), 'Do not package into the v018 control');
await checkWindowsRuntime(control, rollbackRuntimeBaseline);
const controlHash = await sha256Tree(control);
const cwd = resolve(import.meta.dirname, '../Desktop');
const env = { ...process.env, DESKTOP_RUNTIME_BASELINE: candidateRuntimeBaseline, DESKTOP_VERIFY_RUNTIME: candidate,
  DFSC_VERIFY_V018_RUNTIME: control, DFSC_VERIFY_V018_SHA256: controlHash, DESKTOP_ACCEPTANCE_MODE: 'background' };
const run = (...argv) => execFileSync(process.execPath, argv, { cwd, env, stdio: 'inherit', windowsHide: true });
run('scripts/package-verification.mjs', output, '--dir', '--runtime-candidate');
const verify = (...flags) => run('--import', 'tsx', resolve(cwd, '..', dirname(evaluationPatchFile), 'verify-package.mjs'),
  output, '--runtime-candidate', ...flags);
const reports = [];
for (const [kind, flags] of [['acceptance', []], ['comparison', ['--compare']], ['features', ['--features']],
  ['regression', ['--regression']]]) {
  verify(...flags);
  // The packager created this output exclusively. Never combine attempts.
  const matches = (await readdir(output)).filter(name => name.startsWith(`${kind}-`));
  assert.equal(matches.length, 1, `Expected a single ${kind} report`);
  reports.push(matches[0]);
}
verify('--audit', ...reports);
assert.equal(await sha256Tree(control), controlHash, 'The v018 control changed during acceptance');
const receipt = JSON.parse(await readFile(join(output, 'source-receipt.json'), 'utf8'));
const background = JSON.parse(await readFile(join(output, reports[0], 'results.json'), 'utf8'));
assert.deepEqual(background.runtime, { commit: receipt.runtime.commit, baseline: 'v0.3.0-candidate' });
await writeFile(join(output, 'cutover.json'), JSON.stringify({
  desktop: receipt.desktopBase, controlHash, candidate: receipt.runtime.commit, tree: receipt.runtime.tree, about: background.runtime,
  runtimeTreeSha256: receipt.runtimeTreeSha256, reports, scope: 'Windows x64 background candidate only',
}, null, 2) + '\n', { flag: 'wx' });
