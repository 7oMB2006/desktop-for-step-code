import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { windowsUpstreamGroups, checkReport } from './ci-runtime-upstream.mjs';
import inventory from './ci-windows-upstream.json' with { type: 'json' };

test('required Windows jobs keep native unconditional and seven runtime-only groups', () => {
  const workflow = readFileSync(new URL('../.github/workflows/windows-integration.yml', import.meta.url), 'utf8')
    .replaceAll('\r\n', '\n');
  const blocks = workflow.split('\n      - name: ').filter(block => block.includes('ci-runtime-upstream.mjs --ci'));
  assert.equal(blocks.length, 8);
  for (const stage of Object.keys(inventory)) {
    const matching = blocks.filter(block => block.includes(`\n        id: ${stage}\n`));
    assert.equal(matching.length, 1);
    const lines = matching[0].split('\n').map(line => line.trim());
    assert.deepEqual(lines.filter(line => line.startsWith('run:')),
      [`run: node scripts/ci-runtime-upstream.mjs --ci ${stage}`]);
    assert.deepEqual(lines.filter(line => line.startsWith('if:')), stage === 'native' ? [] : ["if: inputs.group == 'runtime'"]);
  }
  assert.ok(workflow.includes('steps.native.outcome'));
  assert.ok(workflow.includes('Desktop/test-results/upstream/*/upstream.json'));
  const stage = workflow.indexOf('corepack pnpm stage:runtime --ci-default');
  assert.ok(stage > 0 && workflow.indexOf('corepack pnpm build --ci-source') > stage,
    'The source build must bind the runtime staged for this job');
});

test('public runtimes replace legacy Ultra and only the Windows release adds compatibility regressions', () => {
  const control = windowsUpstreamGroups('v018');
  assert.equal(control.flatMap(group => group.files).length, 54);
  const candidate = windowsUpstreamGroups('v030-candidate');
  assert.equal(candidate.flatMap(group => group.files).length, 55);
  assert.deepEqual(candidate.at(-1), { name: 'providers', pkg: 'providers', files: ['test/max-thinking.test.ts'] });
  const groups = windowsUpstreamGroups('v030');
  assert.equal(groups.flatMap(group => group.files).length, 62);
  assert.deepEqual(groups.find(group => group.name === 'native').files,
    ['test/desktop-plugin-host.test.ts', 'src/step/mcp.test.ts', 'test/max-thinking.test.ts']);
  assert.deepEqual(groups.at(-1), { name: 'providers', pkg: 'providers', files: [
    'test/max-thinking.test.ts', 'test/step-model-catalog.test.ts', 'test/step-plan-deepseek.test.ts'] });
  for (const group of control) {
    const selected = windowsUpstreamGroups('v030', group.name);
    if (group.name === 'native') assert.deepEqual(selected, [groups.find(g => g.name === 'native'), groups.at(-1)]);
    else if (group.name === 'upstream_compatibility') assert.deepEqual(selected, [{ ...group, files: [
      ...group.files, 'test/desktop-subagent-display-names.test.ts', 'test/resident-desktop-hooks.test.ts',
      'test/step-subagent-description.test.ts', 'test/step-runtime-context.test.ts',
      'test/step-runtime-git-observation.test.ts'] }]);
    else assert.deepEqual(selected, [group]);
    if (group.name !== 'native') assert.deepEqual(windowsUpstreamGroups('v030-candidate', group.name), [group]);
    assert.deepEqual(windowsUpstreamGroups('v018', group.name), [group]);
  }
  assert.ok(inventory.native.includes('test/desktop-ultra.test.ts'));
});

test('refuse missing groups, duplicate paths, unreviewed syntax and stale migrations', () => {
  assert.throws(() => windowsUpstreamGroups('v018-resident'));
  assert.throws(() => windowsUpstreamGroups('v030', 'providers'));
  const missing = structuredClone(inventory);
  delete missing.upstream_shell;
  assert.throws(() => windowsUpstreamGroups('v030', undefined, missing));
  const short = structuredClone(inventory);
  short.upstream_plan.pop();
  assert.throws(() => windowsUpstreamGroups('v018', undefined, short));
  for (const replacement of ['', 'test/desktop-plugin-host.test.ts', '--passWithNoTests', '../suite.test.ts',
    'test/max-thinking.test.ts', 'test/../a.test.ts', ['test/a.test.ts'], 'test/a.test.ts\ncorepack pnpm exec vitest run test/b.test.ts']) {
    const input = structuredClone(inventory);
    input.upstream_plan[0] = replacement;
    assert.throws(() => windowsUpstreamGroups('v030', undefined, input));
  }
  const input = structuredClone(inventory);
  input.native[2] = 'test/other.test.ts';
  assert.throws(() => windowsUpstreamGroups('v030', undefined, input), /Ultra migration/);
});

test('the two Windows MCP skips are not permitted on the old control', () => {
  const cwd = process.cwd();
  const files = ['src/step/mcp.test.ts'];
  const report = { success: true, numFailedTests: 0, numFailedTestSuites: 0, numPassedTests: 0, numTotalTests: 1,
    testResults: [{ name: join(cwd, files[0]), assertionResults: [
      { fullName: 'the installer override is honoured in the guidance', status: 'pending' },
    ] }] };
  assert.throws(() => checkReport({ files }, cwd, report, 'v018'), /Unreviewed skip/);
  assert.equal(checkReport({ files }, cwd, report, 'v030').skipped.length, 1);
});

test('reject missing or empty suites, inconsistent totals, failures and unreviewed skips', () => {
  const cwd = process.cwd();
  const files = ['test/compaction.test.ts'];
  const testName = 'LLM summarization should produce valid session after compaction';
  const report = { success: true, numFailedTests: 0, numFailedTestSuites: 0, numPassedTests: 1, numTotalTests: 2,
    testResults: [{ name: join(cwd, files[0]), assertionResults: [
      { fullName: 'local', status: 'passed' }, { fullName: testName, status: 'pending' },
    ] }] };
  assert.deepEqual(checkReport({ files }, cwd, report), { passed: 1, skipped: [{ file: files[0], test: testName }] });
  assert.throws(() => checkReport({ files: [...files, 'test/other.test.ts'] }, cwd, report), /different file set/);
  for (const patch of [{ numFailedTests: 1 }, { numTotalTests: 3 }, { numFailedTestSuites: 1 }, { success: false }])
    assert.throws(() => checkReport({ files }, cwd, { ...report, ...patch }));
  report.testResults[0].assertionResults[1].fullName = 'unknown';
  assert.throws(() => checkReport({ files }, cwd, report), /Unreviewed skip/);
  report.testResults[0].assertionResults = [];
  assert.throws(() => checkReport({ files }, cwd, report), /Empty suite/);
});
