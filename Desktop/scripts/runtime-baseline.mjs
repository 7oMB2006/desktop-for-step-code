import { readFile } from 'node:fs/promises';

const baselines = new Map([
  ['v017', new URL('../../patches/v017/manifest.json', import.meta.url)],
  ['v018', new URL('../../patches/v018/manifest.json', import.meta.url)],
]);

export const defaultRuntimeBaseline = 'v018';
export const residentRuntimeBaseline = 'v018-resident';
export const residentRuntimePatchId = 'desktop-resident-executor-v1';
export const residentRuntimePatchFile = 'patches/v018/step-code-desktop-resident.patch';

export async function readRuntimeBaseline(name = process.env.DESKTOP_RUNTIME_BASELINE ?? defaultRuntimeBaseline) {
  const resident = name === residentRuntimeBaseline;
  const base = resident ? 'v018' : name;
  const file = baselines.get(base);
  if (!file) throw new Error(`Unknown Desktop runtime baseline: ${name}`);
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  if (!resident) return { name, manifest, patchFile: `patches/${base}/step-code-desktop.patch` };
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('The resident executor preview requires Windows x64');
  const overlay = JSON.parse(await readFile(new URL('../../patches/v018/resident-executor.json', import.meta.url), 'utf8'));
  if (overlay.commit !== manifest.commit) throw new Error('Resident executor overlay does not match the pinned Step Code commit');
  return {
    name, patchFile: residentRuntimePatchFile,
    manifest: {
      ...manifest,
      patches: { ...manifest.patches, 'step-code-desktop-resident.patch': overlay.patch },
      patchIds: [...manifest.patchIds, residentRuntimePatchId],
      patchedSources: { ...manifest.patchedSources, ...overlay.patchedSources },
    },
  };
}
