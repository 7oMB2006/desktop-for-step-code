import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp as createEvidence, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { candidateRuntimeBaseline, readRuntimeBaseline } from '../Desktop/scripts/runtime-baseline.mjs';
import { mkdtemp } from '../Desktop/scripts/test-profile.mjs';
import { sha256File, sha256Tree } from '../Desktop/scripts/verification-artifacts.mjs';

assert.ok(process.argv.length === 3 && isAbsolute(process.argv[2]), 'Pass the audited candidate package directory');
const output = await realpath(process.argv[2]);
const json = async name => JSON.parse(await readFile(join(output, name), 'utf8'));
const audit = await json('cutover.json');
const receipt = await json('package-integrity.json');
const { manifest: pin } = await readRuntimeBaseline(candidateRuntimeBaseline, { allowCandidate: true });
assert.equal(audit.candidate, pin.commit);
assert.equal(audit.tree, pin.tree);
assert.equal(receipt.runtimePin, pin.commit);
assert.equal(audit.runtimeTreeSha256, receipt.runtimeTreeSha256);
assert.equal(receipt.executable, 'win-unpacked/Desktop for Step Code.exe');
const exe = join(output, 'package', receipt.executable);
const resources = join(output, 'package/win-unpacked/resources');
async function verifyPackage() {
  assert.equal(await sha256File(exe), receipt.sha256);
  assert.equal(await sha256File(join(resources, 'app.asar')), receipt.appAsarSha256);
  assert.equal(await sha256Tree(join(resources, 'runtime')), receipt.runtimeTreeSha256);
}

const cwd = resolve(import.meta.dirname, '../Desktop');
const results = [];
await verifyPackage();
const probes = await createEvidence(join(output, 'probes-'));
const home = await mkdtemp(join(output, 'probe-home-'));
const roaming = join(home, 'AppData/Roaming'), local = join(home, 'AppData/Local');
await mkdir(roaming, { recursive: true });
await mkdir(local);
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles.*|programw6432|processor_architecture)$/i.test(key))),
  HOME: home, APPDATA: roaming, LOCALAPPDATA: local,
  TEMP: probes, TMP: probes, TMPDIR: probes, DESKTOP_VERIFY_OUTPUT: join(probes, 'hooks'),
  DESKTOP_VERIFY_EXE: exe, DESKTOP_ACCEPTANCE_MODE: 'background', STEPCODE_DISABLE_TELEMETRY: '1',
  HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost' };
for (const name of ['verify-hooks-runtime-boundaries.mjs', 'verify-cron-v018-upgrade.mjs']) {
  const script = join(cwd, 'scripts', name);
  const scriptSha256 = await sha256File(script);
  execFileSync(process.execPath, [script, '--runtime-candidate'], { cwd, env, stdio: 'inherit', windowsHide: true });
  assert.equal(await sha256File(script), scriptSha256);
  await verifyPackage();
  results.push({ name, scriptSha256, status: 0 });
}
const hooks = await json(join(basename(probes), 'hooks/verification.json'));
assert.equal(hooks.status, 'passed');
assert.equal(hooks.runtime, pin.commit);
assert.ok(hooks.checks.length >= 17);
await writeFile(join(output, 'probes.json'), JSON.stringify({
  mode: 'background', evidence: basename(probes), exeSha256: receipt.sha256, appAsarSha256: receipt.appAsarSha256,
  runtimeTreeSha256: receipt.runtimeTreeSha256, hooks: hooks.checks.length, results,
}, null, 2) + '\n', { flag: 'wx' });
