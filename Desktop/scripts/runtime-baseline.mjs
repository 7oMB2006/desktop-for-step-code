import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const baselines = new Map([
  ['v017', new URL('../../patches/v017/manifest.json', import.meta.url)],
  ['v018', new URL('../../patches/v018/manifest.json', import.meta.url)],
]);

// The Windows patch chain has no reviewed Darwin equivalent yet.
export const windowsDefaultRuntimeBaseline = 'v030';
export const rollbackRuntimeBaseline = 'v018';
export const defaultRuntimeBaseline = process.platform === 'win32' && process.arch === 'x64'
  ? windowsDefaultRuntimeBaseline : rollbackRuntimeBaseline;
export const evaluationRuntimeBaseline = 'public-ed1d6c0';
export const candidateRuntimeBaseline = 'v030-candidate';
export const windowsReleaseBaseline = 'v030';
export const evaluationPatchFile = `patches/${evaluationRuntimeBaseline}/manifest.json`;
export const windowsReleasePatchFile = `patches/${windowsReleaseBaseline}/manifest.json`;
export const residentRuntimeBaseline = 'v018-resident';
export const residentRuntimePatchId = 'desktop-resident-executor-v1';
export const residentRuntimePatchFile = 'patches/v018/step-code-desktop-resident.patch';

export async function readRuntimeBaseline(name = process.env.DESKTOP_RUNTIME_BASELINE ?? defaultRuntimeBaseline,
  { allowEvaluation = false, allowCandidate = false, releaseRehearsal = false } = {}) {
  const candidate = name === candidateRuntimeBaseline;
  const release = name === windowsReleaseBaseline;
  if (candidate || release || name === evaluationRuntimeBaseline) {
    const allowed = release ? name === defaultRuntimeBaseline || releaseRehearsal : candidate ? allowCandidate : allowEvaluation;
    if (!allowed || process.platform !== 'win32' || process.arch !== 'x64')
      throw new Error(`Public runtime requires explicit Windows x64 ${release ? 'release rehearsal' : candidate ? 'candidate' : 'evaluation'} staging or packaging`);
    const file = new URL(`../../${evaluationPatchFile}`, import.meta.url);
    const pinBytes = await readFile(file);
    const sourceBytes = await readFile(new URL('sources.json', file));
    const pin = JSON.parse(pinBytes.toString('utf8'));
    const { sources, patchedSources } = JSON.parse(sourceBytes.toString('utf8'));
    let patchIds = pin.evaluationPatchIds;
    const overlays = [];
    let tree = pin.pluginBridge.patchedTree;
    if (candidate || release) {
      const reviewed = JSON.parse(await readFile(new URL(`../../patches/${name}/manifest.json`, import.meta.url), 'utf8'));
      if (reviewed.commit !== pin.upstreamCommit || (release ? reviewed.baseTree : reviewed.tree) !== pin.pluginBridge.patchedTree
        || createHash('sha256').update(pinBytes).digest('hex') !== reviewed.sourceManifestSha256
        || createHash('sha256').update(sourceBytes).digest('hex') !== reviewed.sourcesSha256)
        throw new Error(`Public source inputs differ from the reviewed runtime ${release ? 'release' : 'candidate'}`);
      patchIds = reviewed.patchIds;
      if (!Array.isArray(patchIds) || new Set(patchIds).size !== patchIds.length
        || patchIds.includes(residentRuntimePatchId) !== release || patchIds.includes('desktop-personal-policy') !== release
        || patchIds.includes('desktop-project-memory') !== release
        || patchIds.some(id => !['desktop-personal-policy', 'desktop-project-memory'].includes(id) && !pin.evaluationPatchIds.includes(id))
        || !['desktop-background-task-rpc-v1', 'desktop-task-resources-v1', 'desktop-cli-task-jobs-v1'].every(id => patchIds.includes(id)))
        throw new Error(`Invalid ${release ? 'runtime release' : 'dedicated runtime candidate'} capabilities`);
      if (release) {
        overlays.push(reviewed.personalPolicy, reviewed.projectMemory, reviewed.sessionImages, reviewed.promptUndo, reviewed.childCwd);
        tree = reviewed.tree;
      }
    }
    const patches = {};
    for (const layer of [pin, ...Object.values(pin).filter(value => value?.patchFile)]) {
      const bytes = await readFile(new URL(layer.patchFile, file));
      if (createHash('sha256').update(bytes).digest('hex') !== layer.patchSha256)
        throw new Error(`Unexpected bytes: ${layer.patchFile}`);
      patches[layer.patchFile] = layer.patchSha256;
    }
    for (const overlay of overlays) {
      const bytes = await readFile(new URL(`../../patches/${name}/${overlay.patchFile}`, import.meta.url));
      if (createHash('sha256').update(bytes).digest('hex') !== overlay.patchSha256)
        throw new Error(`Unexpected bytes: ${overlay.patchFile}`);
      patches[overlay.patchFile] = overlay.patchSha256;
    }
    return { name, patchFile: release ? windowsReleasePatchFile : evaluationPatchFile, manifest: {
      commit: pin.upstreamCommit, tree, lockfileSha256: pin.lockfileSha256,
      patches, patchIds, sources, patchedSources: Object.assign({}, patchedSources, ...overlays.map(layer => layer.patchedSources)),
    } };
  }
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
