import assert from 'node:assert/strict';
import test from 'node:test';
import { bundledStepCode } from '../electron/app-build-info';
import { commit as v017 } from '../../patches/v017/manifest.json';
import { commit as v018 } from '../../patches/v018/manifest.json';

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
