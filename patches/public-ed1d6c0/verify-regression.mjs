import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256File } from '../../Desktop/scripts/verification-artifacts.mjs';
import { mkdtemp } from '../../Desktop/scripts/test-profile.mjs';

export const inventory = [
  'runtime-tasks-ui', 'cron-transcript-electron', 'session-branching', 'session-attachments',
  'session-import', 'import-large-electron', 'question-review', 'plan-review',
  'plugin-host-authorization-electron', 'plugin-host-settings-electron', 'plugin-reload-electron',
  'session-plugin-cold-start', 'profile-lifecycle',
];

export async function verifyRegression({ checks, desktop, exe, evidence, parent, receipt, checkPackage, dedicated = false }) {
  const selected = checks.length ? checks : inventory;
  assert.ok(selected.every(name => inventory.includes(name)) && new Set(selected).size === selected.length);
  const results = [];
  const report = { exeSha256: receipt.sha256, appAsarSha256: receipt.appAsarSha256,
    runtimeTreeSha256: receipt.runtimeTreeSha256, runtimeCandidate: receipt.runtimeCandidate,
    mode: 'background', inventory, selected, results,
    packageRechecked: false, complete: false };
  const save = () => writeFile(join(evidence, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`Evidence: ${evidence}`);
  await save();
  for (const name of selected) {
    const cwd = join(evidence, name);
    const script = join(desktop, `scripts/verify-${name}.mjs`);
    const output = join(cwd, 'results');
    await mkdir(cwd);
    // Like the Windows process fixture, don't redirect USERPROFILE into a temporary IME lock directory.
    const home = await mkdtemp(join(parent.TEMP, 'reg-home-'));
    const roaming = join(home, 'AppData/Roaming'), local = join(home, 'AppData/Local');
    await mkdir(roaming, { recursive: true });
    await mkdir(local);
    const env = { ...parent, HOME: home, APPDATA: roaming, LOCALAPPDATA: local,
      DESKTOP_VERIFY_EXE: exe, DESKTOP_ACCEPTANCE_MODE: 'background', DFSC_TEST_PUBLIC_EVALUATION: '1',
      DESKTOP_VERIFY_OUTPUT: output, DESKTOP_PLUGIN_RELOAD_OUTPUT: output, DESKTOP_VERIFY_CWD: cwd,
      HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_TERMINAL_PROMPT: '0' };
    if (!dedicated && name === 'plugin-host-authorization-electron') env.DFSC_RESIDENT_EXECUTOR = '1';
    const scriptSha256 = await sha256File(script);
    console.log(`Starting ${name}`);
    const result = spawnSync(process.execPath, [script], { cwd, env, windowsHide: true, stdio: 'inherit' });
    if (result.error) throw result.error;
    results.push({ name, scriptSha256, status: result.status, signal: result.signal });
    await save();
    if (result.signal) throw new Error(`Interrupted: ${name}`);
  }
  await checkPackage();
  report.packageRechecked = true;
  const failures = results.filter(item => item.status !== 0).map(item => item.name);
  report.complete = !failures.length && selected.length === inventory.length;
  await save();
  assert.deepEqual(failures, [], 'Packaged regression failures');
}
