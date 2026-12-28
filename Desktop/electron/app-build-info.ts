import type { AppBuildInfo } from '../src/contracts';
import { commit as v017 } from '../../patches/v017/manifest.json';
import { commit as v018 } from '../../patches/v018/manifest.json';
import { upstreamCommit as v020 } from '../../patches/public-e1f1f19/manifest.json';
import candidate from '../../patches/v030-candidate/manifest.json';
import release from '../../patches/v030/manifest.json';

const baselines = new Map([
  [v017, 'v0.1.7'],
  [v018, 'v0.1.8'],
  [v020, 'v0.2.0'],
]);

function matchesRuntimePin(manifest: unknown, pin: Pick<typeof release, 'commit' | 'tree' | 'patchIds'>): boolean {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return false;
  const value = manifest as Record<string, unknown>;
  const patches = value.patches;
  return value.commit === pin.commit && value.tree === pin.tree
    && value.evaluationOnly === undefined && value.dailyCandidate === undefined && value.patchedTree === undefined
    && Array.isArray(patches) && patches.length === pin.patchIds.length && pin.patchIds.every((id, index) => patches[index] === id);
}

export function isDedicatedRuntimeCandidate(manifest: unknown): boolean {
  const value = manifest as Record<string, unknown>;
  return matchesRuntimePin(value, candidate) && value.runtimeCandidate === 'v030-candidate'
    && value.runtimeRelease === undefined && value.releaseRehearsal === undefined;
}

export function isWindowsRuntimeRelease(manifest: unknown): boolean {
  const value = manifest as Record<string, unknown>;
  return matchesRuntimePin(value, release) && value.runtimeRelease === 'v030' && value.runtimeCandidate === undefined
    && value.platform === 'win32' && value.arch === 'x64' && value.node === 'v24.16.0'
    && (value.releaseRehearsal === undefined || value.releaseRehearsal === true);
}

export function bundledStepCode(manifest: unknown): AppBuildInfo['runtime'] {
  const commit = (manifest as { commit?: unknown } | null)?.commit;
  if (typeof commit !== 'string' || !/^[a-f0-9]{40}$/.test(commit)) return null;
  // These are Desktop integration baselines, not assertions about upstream release tags.
  if (isWindowsRuntimeRelease(manifest))
    return { commit, baseline: (manifest as { releaseRehearsal?: boolean }).releaseRehearsal ? 'v0.3.0-rehearsal' : 'v0.3.0' };
  return { commit, baseline: isDedicatedRuntimeCandidate(manifest) ? 'v0.3.0-candidate' : baselines.get(commit) };
}
