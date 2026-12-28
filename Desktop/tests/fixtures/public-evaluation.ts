import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { candidateRuntimeBaseline, defaultRuntimeBaseline, evaluationRuntimeBaseline, readRuntimeBaseline,
  rollbackRuntimeBaseline, windowsReleaseBaseline } from '../../scripts/runtime-baseline.mjs';

// Protocol shape follows the verified pin. Only non-shipping identities need opt-in.
export async function usesPublicProtocol(runtime = 'runtime', env = process.env) {
  const dedicated = env.DFSC_TEST_RUNTIME_CANDIDATE === '1';
  const evaluation = env.DFSC_TEST_PUBLIC_EVALUATION === '1';
  const rehearsal = env.DFSC_TEST_RELEASE_REHEARSAL === '1';
  const control = env.DFSC_TEST_ROLLBACK_V018 === '1';
  assert.ok([dedicated, evaluation, rehearsal, control].filter(Boolean).length <= 1, 'Conflicting runtime test modes');
  const baseline = dedicated ? candidateRuntimeBaseline : evaluation ? evaluationRuntimeBaseline
    : rehearsal ? windowsReleaseBaseline : control ? rollbackRuntimeBaseline : defaultRuntimeBaseline;
  // Legacy tests also accept a loose upstream bundle without a staged manifest.
  if (!control && baseline === rollbackRuntimeBaseline) return false;
  const { manifest } = await readRuntimeBaseline(baseline,
    { allowCandidate: dedicated, allowEvaluation: evaluation, releaseRehearsal: rehearsal });
  const staged = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
  assert.equal(staged.evaluationOnly, evaluation ? true : undefined);
  assert.equal(staged.runtimeCandidate, dedicated ? candidateRuntimeBaseline : undefined);
  assert.equal(staged.runtimeRelease, baseline === windowsReleaseBaseline ? baseline : undefined);
  assert.equal(staged.releaseRehearsal, rehearsal ? true : undefined);
  assert.equal(staged.commit, manifest.commit);
  if (!manifest.tree) {
    assert.equal(staged.tree, undefined);
    return false;
  }
  assert.equal(staged.platform, process.platform);
  assert.equal(staged.arch, process.arch);
  assert.equal(staged.dailyCandidate, undefined);
  assert.equal(staged.patchedTree, undefined);
  assert.equal(staged.tree, manifest.tree);
  assert.equal(staged.lockfileSha256, manifest.lockfileSha256);
  assert.deepEqual(staged.patchedSourceHashes, manifest.patchedSources);
  assert.deepEqual(staged.patchSha256, manifest.patches);
  assert.deepEqual(staged.patches, manifest.patchIds);
  return true;
}
