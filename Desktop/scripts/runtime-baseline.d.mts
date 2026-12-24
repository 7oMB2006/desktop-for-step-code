export const windowsDefaultRuntimeBaseline: typeof rollbackRuntimeBaseline | typeof windowsReleaseBaseline;
export const defaultRuntimeBaseline: typeof rollbackRuntimeBaseline | typeof windowsReleaseBaseline;
export const rollbackRuntimeBaseline: 'v018';

export const evaluationRuntimeBaseline: 'public-ed1d6c0';
export const windowsReleasePatchFile: string;
export const candidateRuntimeBaseline: 'v030-candidate';
export const windowsReleaseBaseline: 'v030';
export const evaluationPatchFile: string;
export const residentRuntimeBaseline: 'v018-resident';
export const residentRuntimePatchId: 'desktop-resident-executor-v1';
export const residentRuntimePatchFile: string;
export function readRuntimeBaseline(name?: string, options?: { allowEvaluation?: boolean; allowCandidate?: boolean; releaseRehearsal?: boolean }): Promise<{
  name: 'v017' | 'v018' | typeof residentRuntimeBaseline | typeof evaluationRuntimeBaseline | typeof candidateRuntimeBaseline | typeof windowsReleaseBaseline;
  patchFile: string;
  manifest: {
    commit: string;
    tree?: string;
    lockfileSha256?: string;
    patchIds?: string[];
    platforms?: Partial<Record<NodeJS.Platform, { patchIds?: string[]; patchedSources?: Record<string, string> }>>;
    patches: Record<string, string>;
    sources: Record<string, string>;
    patchedSources: Record<string, string>;
  };
}>;
