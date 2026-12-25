import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { candidateRuntimeBaseline, defaultRuntimeBaseline, readRuntimeBaseline, windowsReleaseBaseline } from './runtime-baseline.mjs';
import { sha256, sha256File, sha256Tree } from './verification-artifacts.mjs';
import release from '../../patches/v030/manifest.json' with { type: 'json' };

// Inspect the running app, including when the executable is outside this checkout.
export async function usesPublicRuntime(page) {
  const { runtime } = await page.evaluate(() => window.desktop.appBuildInfo());
  const evaluation = process.env.DFSC_TEST_PUBLIC_EVALUATION === '1';
  if (evaluation || ['v0.3.0', 'v0.3.0-rehearsal', 'v0.3.0-candidate'].includes(runtime?.baseline)) {
    assert.equal(runtime?.commit, release.commit, 'Unexpected public runtime commit');
    return true;
  }
  assert.notEqual(runtime?.commit, release.commit, 'Unidentified public runtime requires explicit evaluation');
  return false;
}

export const usesPublicReviewProtocol = usesPublicRuntime;

// The ordinary pin and Resident overlay share a commit. Opt-in probes must exercise
// the dedicated package, not a loose CLI with a matching upstream commit.
export async function readAcceptanceRuntime(runtime, executable) {
  const bytes = await readFile(join(runtime, 'manifest.json'));
  const manifest = JSON.parse(bytes);
  if (!process.argv.includes('--runtime-candidate')) {
    const message = `Use the ordinary staged ${defaultRuntimeBaseline} runtime`;
    if (defaultRuntimeBaseline === windowsReleaseBaseline) {
      const { checkWindowsRuntime, checkPackagedRuntimeProof } = await import('./release-runtime.mjs');
      try {
        const proof = await checkWindowsRuntime(runtime, defaultRuntimeBaseline);
        assert.equal(proof.manifestSha256, sha256(bytes), 'Runtime manifest changed during verification');
        if (executable) checkPackagedRuntimeProof(runtime, proof);
      } catch (cause) { throw new Error(message, { cause }); }
      return manifest;
    }
    const { manifest: pin } = await readRuntimeBaseline(defaultRuntimeBaseline);
    const platform = pin.platforms?.[process.platform];
    assert.equal(manifest.commit, pin.commit, message);
    assert.equal(manifest.runtimeRelease, undefined, message);
    for (const key of ['evaluationOnly', 'dailyCandidate', 'runtimeCandidate', 'patchedTree', 'releaseRehearsal'])
      assert.ok(!Object.hasOwn(manifest, key), message);
    assert.deepEqual(manifest.patches, [...pin.patchIds, ...(platform?.patchIds ?? [])], message);
    assert.deepEqual(manifest.patchedSourceHashes, { ...pin.patchedSources, ...platform?.patchedSources }, message);
    return manifest;
  }
  assert.ok(executable && !process.env.DESKTOP_VERIFY_RUNTIME && process.env.DESKTOP_ACCEPTANCE_MODE === 'background',
    'Use the packaged background runtime candidate');
  const { manifest: pin } = await readRuntimeBaseline(candidateRuntimeBaseline, { allowCandidate: true });
  assert.equal(manifest.runtimeCandidate, candidateRuntimeBaseline);
  assert.equal(manifest.runtimeRelease, undefined);
  assert.equal(manifest.releaseRehearsal, undefined);
  assert.equal(manifest.evaluationOnly, undefined);
  assert.equal(manifest.dailyCandidate, undefined);
  assert.equal(manifest.commit, pin.commit);
  assert.equal(manifest.tree, pin.tree);
  assert.equal(manifest.entry, 'step/dist/bundle/step.js');
  assert.deepEqual(manifest.patches, pin.patchIds);
  assert.deepEqual(manifest.patchSha256, pin.patches);
  assert.deepEqual(manifest.patchedSourceHashes, pin.patchedSources);
  const { extractFile } = createRequire(import.meta.url)('@electron/asar');
  const metadata = JSON.parse(extractFile(join(runtime, '../app.asar'), 'package.json'));
  assert.deepEqual(metadata.dfscRuntimeCandidate, {
    manifestSha256: sha256(bytes), entrySha256: await sha256File(join(runtime, manifest.entry)),
  });
  assert.equal(await sha256Tree(runtime, { excludeManifest: true }), manifest.payloadSha256);
  return manifest;
}
