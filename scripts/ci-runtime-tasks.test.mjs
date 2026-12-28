import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { checkTaskTap, taskCase } from './ci-runtime-tasks.mjs';

test('dedicated task matrix selects real CLI and completion notices without inheriting other modes', () => {
  const runtime = 'runtime';
  const standalone = taskCase('standalone', runtime);
  assert.equal(standalone.env.DFSC_TEST_BACKGROUND_COMMAND_ENTRY, join(runtime, 'step/dist/bundle/step.js'));
  assert.equal(standalone.env.DFSC_TEST_BACKGROUND_JOB_VERIFIER, join(runtime, 'windows-hook-job.exe'));
  assert.equal(standalone.env.DFSC_TEST_BACKGROUND_NOTICES, '1');
  assert.deepEqual(standalone.tests, ['tests/background-task-rpc.test.ts', 'tests/background-command-runtime.test.ts',
    'tests/background-task-macos-rpc.test.ts']);
  for (const name of ['cli', 'fallback', 'host', 'keeper']) {
    const { tests, env } = taskCase(name, runtime);
    assert.deepEqual(tests, ['tests/background-task-resources-rpc.test.ts']);
    assert.deepEqual(env, {
      DFSC_TEST_BACKGROUND_NOTICES: '1', DFSC_TEST_TASK_RESOURCES_RUNTIME: runtime,
      DFSC_TEST_BACKGROUND_JOB_VERIFIER: join(runtime, 'windows-hook-job.exe'),
      DFSC_TEST_TASK_RESOURCES_CLI: '1', DFSC_TEST_TASK_RESOURCES_FALLBACK: name === 'fallback' ? '1' : '0',
      DFSC_TEST_TASK_RESOURCES_CRASH: name === 'host' || name === 'keeper' ? name : '',
    });
  }
  assert.throws(() => taskCase('resident', runtime));
});

test('successful file status cannot replace task evidence or hide skipped cases', () => {
  const tap = '# reclaimed after host exit\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
  assert.equal(checkTaskTap('host', tap).passed, 1);
  assert.throws(() => checkTaskTap('keeper', tap), /missing task evidence/);
  assert.throws(() => checkTaskTap('standalone', tap), /unexpected tests/);
  for (const field of ['skipped', 'todo', 'fail', 'cancelled'])
    assert.throws(() => checkTaskTap('host', tap.replace(`${field} 0`, `${field} 1`)));
  assert.throws(() => checkTaskTap('host', tap.replace('# pass 1', '# pass 0')));
});

test('task gate runs before shared completion and task artifacts exclude profiles', () => {
  const read = name => readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const workflow = read('windows-integration');
  const protocol = workflow.split('\n      - name: ').find(block => block.includes('id: protocol\n'));
  assert.match(protocol, /ci-protocol\.mjs[\s\S]+ci-runtime-tasks\.mjs --ci\n +if \(\$LASTEXITCODE -ne 0\) \{ throw/);
  assert.ok(workflow.indexOf('ci-runtime-tasks.mjs --ci') < workflow.indexOf('id: shared\n'));
  const candidate = read('runtime-v030-candidate');
  assert.match(candidate, /DESKTOP_ACCEPTANCE_MODE: background\n +run: node scripts\/ci-runtime-tasks\.mjs --runtime-candidate .*dfsc-rehearsal\/package\/win-unpacked"/);
  const taskArtifacts = (yaml, path) => yaml.split('\n').filter(line => line.includes(path)).map(line => line.split(path)[1]);
  assert.deepEqual(taskArtifacts(workflow, 'Desktop/test-results/runtime-tasks/'), ['tasks.json', '*.tap']);
  assert.deepEqual(taskArtifacts(candidate, 'runner.temp }}/dfsc-tasks/'), ['tasks.json']);
});
