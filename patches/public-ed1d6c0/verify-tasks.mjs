import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildWindowsResidentJob } from '../../Desktop/scripts/build-windows-resident-job.mjs';
import { retainTestProfile } from '../../Desktop/scripts/test-profile.mjs';
import { stageResident } from './verify-resident.mjs';

export async function verifyTasks({ desktop, upstream, runtime, candidate, parent, profile, tsx }) {
  const { windowsResidentJobSha256 } = await stageResident(desktop, runtime);
  const taskResourceHelperSha256 = await buildWindowsResidentJob(join(runtime, 'windows-task-resources.exe'),
    join(desktop, 'electron/windows-task-resources.cs'));
  const entry = 'step/dist/bundle/step.js';
  await writeFile(join(runtime, 'manifest.json'), JSON.stringify({
    candidate: true, evaluationOnly: true, commit: candidate.upstreamCommit, tree: candidate.pluginBridge.patchedTree,
    entry, windowsResidentJobSha256, taskResourceHelperSha256,
    patches: ['desktop-async-startup', 'desktop-background-command-state', 'desktop-background-task-rpc-v1',
      'desktop-task-resources-v1', 'desktop-cli-task-jobs-v1', 'desktop-cron-state',
      'desktop-cron-session-ownership-v1', 'desktop-cron-recovery'],
  }));
  const run = (label, tests, env) => {
    console.log(`Running ${label}`);
    const result = spawnSync(process.execPath, ['--import', tsx, '--test', '--test-reporter=tap',
      '--test-concurrency=1', ...tests.map(name => `tests/${name}.test.ts`)], {
      cwd: desktop, windowsHide: true, env: { ...parent, DFSC_TEST_BACKGROUND_NOTICES: '1', ...env }, encoding: 'utf8',
    });
    if (result.error || result.signal) retainTestProfile(profile);
    if (result.error) throw result.error;
    if (result.status !== 0) console.error(result.stdout, result.stderr);
    assert.equal(result.status, 0, label);
    for (const name of ['fail', 'cancelled', 'skipped', 'todo']) {
      assert.match(result.stdout, new RegExp(`^# ${name} 0$`, 'm'), label);
    }
    const passed = Number(result.stdout.match(/^# pass (\d+)$/m)?.[1]);
    assert.ok(passed >= tests.length, label);
    console.log(`${label}: ${passed} passed`);
  };
  run('Cron and task contracts', ['cron-auto-recovery', 'cron-recovery', 'cron-legacy-migration',
    'cron-legacy-native-store', 'cron-history', 'cron-management', 'cron-message', 'cron-state',
    'cron-session-wake', 'runtime-tasks', 'provider-background-lifecycle', 'background-work',
    'background-move-guard', 'background-liveness', 'background-live-summary', 'cron-owner-runtime'],
  { DFSC_CRON_OWNER_RUNTIME: runtime, DFSC_CRON_CANDIDATE_SOURCE: upstream });
  run('Background RPC', ['background-task-rpc', 'background-task-macos-rpc', 'background-command-runtime'],
    { DFSC_TEST_BACKGROUND_COMMAND_ENTRY: join(runtime, entry) });
  for (const mode of ['resident', 'cli', 'fallback', 'host', 'keeper']) {
    run(`Task resources: ${mode}`, ['background-task-resources-rpc'], {
      DFSC_TEST_TASK_RESOURCES_RUNTIME: runtime,
      DFSC_TEST_TASK_RESOURCES_CLI: mode === 'resident' ? '0' : '1',
      DFSC_TEST_TASK_RESOURCES_FALLBACK: mode === 'fallback' ? '1' : '0',
      DFSC_TEST_TASK_RESOURCES_CRASH: ['host', 'keeper'].includes(mode) ? mode : '',
    });
  }
}
