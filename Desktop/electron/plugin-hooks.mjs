import { lstat } from 'node:fs/promises';
import { join, posix, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseHookFile } from './hooks-schema.mjs';
import { object, optionalFile, packageSnapshot, PluginFileError, readReceipts, scanInstalled } from './plugin-files.mjs';

const declarationName = 'dfsc.hooks.json';
const manifestMetadata = new Set(['id', 'name', 'version', 'description', 'icon', 'repository']);
const nativeResources = ['skills', 'commands', 'agents'];
const rootFiles = new Set(['step.plugin.json', 'dfsc.plugin.json', declarationName, 'dfsc.release.json']);
const portableName = /^[a-z0-9_-][a-z0-9._-]{0,79}$/iu;
const directionOrControl = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const documentation = /\.(?:md|png|jpe?g|webp)$/iu;
const license = /^(?:LICENSE|NOTICE)(?:\.txt)?$/iu;
const manifestLimits = new Map([['step.plugin.json', 32768], ['dfsc.plugin.json', 65536], [declarationName, 65536]]);
const hookLimits = { entryLimit: 128, byteLimit: 8 * 1024 * 1024,
  fileLimit: path => manifestLimits.get(path) ?? (path.startsWith('hooks/') ? 256 * 1024 : 1024 * 1024) };
const invalid = () => { throw new PluginFileError('invalid-hooks'); };

function validateInventory({ directories, files }, modules) {
  const visited = new Set();
  const parent = relative => {
    const key = relative.toLowerCase(), name = posix.basename(relative);
    if (visited.has(key) || !portableName.test(name) || name.endsWith('.')) invalid();
    visited.add(key);
    return posix.dirname(relative);
  };
  for (const relative of directories) {
    const path = parent(relative);
    if ((path === '.' && !['docs', 'assets'].includes(relative) && !(relative === 'hooks' && modules.size))
      || path === 'hooks') invalid();
  }
  for (const relative of files.keys()) {
    const path = parent(relative);
    if (!(modules.has(relative) || path !== 'hooks' && documentation.test(relative)
      || path === '.' && (rootFiles.has(relative) || license.test(relative)))) invalid();
  }
}

export async function hasPluginHooks(root) {
  try { await lstat(join(root, declarationName)); return true; }
  catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
}

function readHookSnapshot(snapshot, expectedId) {
  const json = path => {
    const bytes = snapshot.files.get(path);
    if (!bytes) invalid();
    return JSON.parse(bytes.toString('utf8'));
  };
  const value = json(declarationName);
  const manifest = json('step.plugin.json');
  // Omitted native resource arrays permit Step Code convention discovery.
  if (!object(manifest) || typeof manifest.id !== 'string'
    || (expectedId !== undefined && manifest.id !== expectedId)
    || typeof manifest.name !== 'string' || !manifest.name.trim() || manifest.name.length > 128 || directionOrControl.test(manifest.name)
    || typeof manifest.version !== 'string' || !manifest.version.trim()
    || nativeResources.some(key => !Array.isArray(manifest[key]) || manifest[key].length !== 0)
    || Object.entries(manifest).some(([key, item]) => manifestMetadata.has(key) ? typeof item !== 'string'
      : !nativeResources.includes(key))) invalid();
  if (snapshot.files.has('dfsc.plugin.json')) {
    const metadata = json('dfsc.plugin.json');
    if (!object(metadata) || metadata.schemaVersion !== 1 || metadata.desktop?.connection !== undefined
      || metadata.confirmations !== undefined) invalid();
  }
  const file = parseHookFile(value, manifest.id);
  const modules = new Map();
  for (const handler of file.runtime?.handlers ?? []) {
    const bytes = snapshot.files.get(handler.module);
    if (!bytes || bytes.length < 8 || bytes.readUInt32LE(0) !== 0x6d736100 || bytes.readUInt32LE(4) !== 1) invalid();
    modules.set(handler.module, bytes);
  }
  validateInventory(snapshot, modules);
  return { id: manifest.id, name: manifest.name.trim(), file, modules };
}

// Both the staged management worker and main use this contract.
export async function readPluginHooks(root, expectedId) {
  if (!await hasPluginHooks(root)) return;
  try { return readHookSnapshot(await packageSnapshot(root, hookLimits), expectedId); }
  catch (error) {
    if (error.message === 'hooks:unsupported-version') throw new PluginFileError('unsupported-hooks');
    return invalid();
  }
}

// A catalog/marketplace reference alone grants no access. Resolve only complete,
// unique installed receipts, and parse sidecar bytes only after checking the package.
export async function readInstalledPluginHooks(root, instances) {
  const profile = resolve(root);
  const requested = instances === undefined ? undefined : new Set(instances);
  if (requested?.size === 0) return [];
  const pending = () => optionalFile(profile, 'desktop-plugins/update-transaction.json', 65536);
  if (await pending()) return [];
  // Discovery checks for coincident unrecorded packages. Dispatch and polling
  // revalidate the exact already resolved receipt without walking unrelated trees.
  const [receipts, installed] = await Promise.all([
    readReceipts(profile), requested ? undefined : scanInstalled(profile),
  ]);
  const seen = new Map();
  for (const item of installed ?? receipts.installations) {
    const id = item.id.toLowerCase();
    seen.set(id, seen.has(id) ? null : item);
  }
  const result = [];
  for (const receipt of receipts.installations) {
    const item = seen.get(receipt.id.toLowerCase());
    if ((requested && !requested.has(receipt.instance)) || receipt.state !== 'installed'
      || item?.id !== receipt.id || item.folder !== receipt.folder
      || !receipt.source || !receipt.marketplace) continue;
    const directory = join(profile, 'plugins', receipt.folder);
    try {
      if (!await hasPluginHooks(directory)) continue;
      // The receipt covers the very buffers parsed and handed to the runner.
      const snapshot = await packageSnapshot(directory, hookLimits);
      if (snapshot.fingerprint !== receipt.fingerprint) continue;
      const declaration = readHookSnapshot(snapshot, receipt.id);
      result.push({ ref: receipt.instance, id: receipt.id, instance: receipt.instance,
        fingerprint: receipt.fingerprint, name: declaration.name, file: declaration.file, modules: declaration.modules });
    } catch { /* An invalid contribution does not block unrelated plugins or chat. */ }
  }
  if (await pending() || !isDeepStrictEqual(await readReceipts(profile), receipts)
    || (installed && !isDeepStrictEqual(await scanInstalled(profile), installed))) throw new PluginFileError('stale');
  return result;
}
