import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { acceptanceGroups, windowsGroups } from './ci-acceptance.mjs';
import { changedPaths } from './ci-policy.mjs';
import { compare, planShadow } from './ci-shadow.mjs';

const file = 'Desktop/src/composer-history.ts';
const plan = planShadow([file]);
const inventory = windowsGroups.flatMap(group => acceptanceGroups[group]);
const reports = () => Object.fromEntries(windowsGroups.map(group => [group, {
  group, expected: acceptanceGroups[group].length, active: null, complete: true,
  results: acceptanceGroups[group].map(script => ({ script, status: 'success', seconds: 1 })),
}]));
const jobs = windowsGroups.map(group => ({ name: `Windows ${group} / Build and acceptance`,
  started_at: '2026-01-01T00:00:00Z', completed_at: '2026-01-01T00:10:00Z' }));

test('only exact registered paths combine; shared, release and unknown changes stay full', () => {
  for (const other of ['Desktop/src/main.tsx', 'Desktop/electron/main.ts', 'Desktop/electron/github-ipc.ts',
    'Desktop/tests/session-history.test.ts', file + '.bak', 'Desktop/package.json', 'scripts/ci-policy.mjs']) {
    assert.deepEqual(planShadow([file, other]).selected, inventory);
  }
  assert.equal(planShadow(changedPaths(`R100\0unknown\0${file}\0`)).route, 'full');
  assert.equal(planShadow([]).route, 'full');
  assert.equal(planShadow(['README.md']).route, 'documentation');
  for (const paths of [[file], ['README.md']]) assert.equal(planShadow(paths, { release: true }).route, 'full');
  const combined = planShadow([file, 'README.md', 'Desktop/src/GitHistory.tsx',
    'Desktop/src/auto-resume-message.ts', 'Desktop/src/FilePreviewPdf.tsx']);
  assert.equal(combined.route, 'candidate');
  assert.equal(Object.keys(combined.domains).length, 4);
  for (const script of ['composer-editing', 'task-workspace-hooks', 'auto-resume-electron', 'visual-file-preview'])
    assert.ok(combined.selected.includes(`verify-${script}.mjs`));
  assert.deepEqual([...combined.selected, ...combined.omitted].sort(), [...inventory].sort());
});

test('complete comparison keeps fixed costs and distinguishes baselines from candidates', () => {
  const result = compare(plan, reports(), jobs, 'success');
  assert.equal(result.outcome, 'observed');
  assert.equal(result.estimate.runnerSecondsSaved, plan.omitted.length);
  assert.equal(result.estimate.waitSecondsSaved, Math.min(...windowsGroups.map(group =>
    acceptanceGroups[group].filter(script => plan.omitted.includes(script)).length)));
  assert.equal(compare(planShadow([]), reports(), jobs, 'success').outcome, 'baseline');
  assert.equal(compare(plan, reports(), null, 'success').estimate, null);
});

test('fail-fast retains misses even without other groups; missing evidence never earns savings', () => {
  const { interface: ui } = reports();
  const index = ui.results.findIndex(row => plan.omitted.includes(row.script));
  ui.complete = false;
  ui.results.length = index + 1;
  ui.results[index].status = 'failure';
  const result = compare(plan, { interface: ui }, jobs, 'failure');
  assert.equal(result.outcome, 'miss');
  assert.deepEqual(result.missed, [ui.results[index].script]);
  assert.equal(result.groups.interface.unknown.length, ui.expected - index - 1);
  assert.equal(result.groups.runtime.state, 'missing');
  assert.equal(result.estimate, null);
  ui.results[index].script = 'wrong';
  assert.equal(compare(plan, { interface: ui }, jobs, 'success').outcome, 'incomplete');
  assert.equal(compare(plan, reports(), jobs, 'cancelled').outcome, 'incomplete');
});

test('the observer is downstream of the unchanged required jobs', () => {
  const workflow = readFileSync(new URL('../.github/workflows/pr-ci.yml', import.meta.url), 'utf8');
  const [gates, observer] = workflow.split(/\n  shadow:\r?\n/);
  assert.doesNotMatch(gates, /shadow/);
  assert.match(observer, /needs: \[changes, result\]/);
  assert.match(observer, /continue-on-error: true/);
  assert.match(observer, /acceptance-timings-\*-\$\{\{ github.run_attempt \}\}/);
});
