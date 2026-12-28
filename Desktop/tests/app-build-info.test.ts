import assert from 'node:assert/strict';
import test from 'node:test';
import { bundledStepCode } from '../electron/app-build-info';
import { commit as v017 } from '../../patches/v017/manifest.json';
import { commit as v018 } from '../../patches/v018/manifest.json';
import { commit, tree, patchIds } from '../../patches/v030-candidate/manifest.json';
import release from '../../patches/v030/manifest.json';

test('the Windows integration label distinguishes rehearsals, releases and mixed identity', () => {
  const staged = { runtimeRelease: 'v030', commit: release.commit, tree: release.tree, patches: release.patchIds,
    platform: 'win32', arch: 'x64', node: 'v24.16.0' };
  assert.equal(bundledStepCode(staged)?.baseline, 'v0.3.0');
  assert.equal(bundledStepCode({ ...staged, releaseRehearsal: true })?.baseline, 'v0.3.0-rehearsal');
  for (const extra of [{ runtimeCandidate: 'v030-candidate' }, { evaluationOnly: true }, { tree: 'other' },
    { patches: [...release.patchIds].reverse() }, { releaseRehearsal: false }, { platform: 'darwin' }])
    assert.equal(bundledStepCode({ ...staged, ...extra })?.baseline, undefined);
});

test('the dedicated label is not inferred from the public commit or shared evaluation tree', () => {
  const staged = { commit, tree, runtimeCandidate: 'v030-candidate', patches: patchIds };
  assert.deepEqual(bundledStepCode(staged), { commit, baseline: 'v0.3.0-candidate' });
  for (const other of [{ commit }, { commit, tree, evaluationOnly: true }, { ...staged, tree: '0'.repeat(40) },
    { ...staged, evaluationOnly: true }, { ...staged, dailyCandidate: true }, { ...staged, runtimeCandidate: undefined },
    { ...staged, patches: [...patchIds, 'desktop-resident-executor-v1'] }, { ...staged, patches: patchIds.slice(1) }])
    assert.deepEqual(bundledStepCode(other), { commit, baseline: undefined });
});

test('labels only known bundled source commits as Desktop integration baselines', () => {
  assert.deepEqual(bundledStepCode({ commit: v017 }), { commit: v017, baseline: 'v0.1.7' });
  assert.deepEqual(bundledStepCode({ commit: v018 }), { commit: v018, baseline: 'v0.1.8' });
  const commit = 'e1f1f19b2c7196061e989a02bac79f3bef026e60';
  assert.deepEqual(bundledStepCode({ commit }), { commit, baseline: 'v0.2.0' });
  const unknown = commit.slice(0, -1) + '1';
  assert.deepEqual(bundledStepCode({ commit: unknown, baseline: 'v0.1.8' }), { commit: unknown, baseline: undefined });
  assert.equal(bundledStepCode({ commit: 'not-a-commit' }), null);
  assert.equal(bundledStepCode(null), null);
});
