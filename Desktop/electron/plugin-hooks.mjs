import { lstat, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseHookFile } from './hooks-schema.mjs';
import { object, optionalFile, packageFingerprint, plainFile, PluginFileError, readReceipts, scanInstalled } from './plugin-files.mjs';

const declarationName = 'dfsc.hooks.json';
const manifestMetadata = new Set(['id', 'name', 'version', 'description', 'icon', 'repository']);
const nativeResources = ['skills', 'commands', 'agents'];
const rootFiles = new Set(['step.plugin.json', 'dfsc.plugin.json', declarationName, 'dfsc.release.json']);
const portableName = /^[a-z0-9_-][a-z0-9._-]{0,79}$/iu;
const directionOrControl = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const documentation = /\.(?:md|png|jpe?g|webp)$/iu;
const license = /^(?:LICENSE|NOTICE)(?:\.txt)?$/iu;
const invalid = () => { throw new PluginFileError('invalid-hooks'); };

async function validateInventory(root, modules) {
  const directories = [''];
  const visited = new Set();
  let bytes = 0;
  while (directories.length) {
    const path = directories.pop();
    for (const entry of await readdir(join(root, path), { withFileTypes: true })) {
      const relative = path ? `${path}/${entry.name}` : entry.name;
      const key = relative.toLowerCase();
      if (visited.size >= 128 || relative.length > 256 || visited.has(key) || !portableName.test(entry.name)
        || entry.name.endsWith('.') || entry.isSymbolicLink()) invalid();
      visited.add(key);
      if (entry.isDirectory()) {
        if ((!path && !['docs', 'assets'].includes(relative) && !(relative === 'hooks' && modules.size))
          || path === 'hooks') invalid();
        directories.push(relative);
      } else {
        if (!entry.isFile() || !(modules.has(relative) || path !== 'hooks' && documentation.test(relative)
          || !path && (rootFiles.has(relative) || license.test(relative))))
          invalid();
        const info = await lstat(join(root, relative));
        bytes += info.size;
        if (!info.isFile() || info.size > 1024 * 1024 || bytes > 8 * 1024 * 1024) invalid();
      }
    }
  }
}

export async function hasPluginHooks(root) {
  try { await lstat(join(root, declarationName)); return true; }
  catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
}

// Both the staged management worker and main use this contract. Check the raw
// native manifest: omitted resource arrays permit Step Code convention discovery.
export async function readPluginHooks(root, expectedId) {
  if (!await hasPluginHooks(root)) return;
  try {
    const value = JSON.parse((await plainFile(root, declarationName, 65536)).toString('utf8'));
    const manifest = JSON.parse((await plainFile(root, 'step.plugin.json', 32768)).toString('utf8'));
    if (!object(manifest) || typeof manifest.id !== 'string'
      || (expectedId !== undefined && manifest.id !== expectedId)
      || typeof manifest.name !== 'string' || !manifest.name.trim() || manifest.name.length > 128 || directionOrControl.test(manifest.name)
      || typeof manifest.version !== 'string' || !manifest.version.trim()
      || nativeResources.some(key => !Array.isArray(manifest[key]) || manifest[key].length !== 0)
      || Object.entries(manifest).some(([key, item]) => manifestMetadata.has(key) ? typeof item !== 'string'
        : !nativeResources.includes(key))) invalid();
    const metadataBytes = await optionalFile(root, 'dfsc.plugin.json', 65536);
    if (metadataBytes) {
      const metadata = JSON.parse(metadataBytes.toString('utf8'));
      if (!object(metadata) || metadata.schemaVersion !== 1 || metadata.desktop?.connection !== undefined
        || metadata.confirmations !== undefined) invalid();
    }
    const file = parseHookFile(value, manifest.id);
    const modules = new Map();
    for (const handler of file.runtime?.handlers ?? []) {
      const bytes = await plainFile(root, handler.module, 256 * 1024);
      if (bytes.length < 8 || bytes.readUInt32LE(0) !== 0x6d736100 || bytes.readUInt32LE(4) !== 1) invalid();
      modules.set(handler.module, bytes);
    }
    await validateInventory(root, modules);
    return { id: manifest.id, name: manifest.name.trim(), file, modules };
  } catch (error) {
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
      if (!await hasPluginHooks(directory) || await packageFingerprint(directory) !== receipt.fingerprint) continue;
      const declaration = await readPluginHooks(directory, receipt.id);
      if (!declaration || await packageFingerprint(directory) !== receipt.fingerprint) continue;
      result.push({ ref: receipt.instance, id: receipt.id, instance: receipt.instance,
        fingerprint: receipt.fingerprint, name: declaration.name, file: declaration.file, modules: declaration.modules });
    } catch { /* An invalid contribution does not block unrelated plugins or chat. */ }
  }
  if (await pending() || !isDeepStrictEqual(await readReceipts(profile), receipts)
    || (installed && !isDeepStrictEqual(await scanInstalled(profile), installed))) throw new PluginFileError('stale');
  return result;
}
