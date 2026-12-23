import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const sha256File = async path => sha256(await readFile(path));

export async function inventoryFiles(directory, prefix = '') {
  const files = Object.create(null);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name), key = `${prefix}${entry.name}`;
    const info = await lstat(path);
    assert.ok(!info.isSymbolicLink() && (info.isDirectory() || info.isFile()), `Unexpected artifact: ${key}`);
    if (info.isDirectory()) Object.assign(files, await inventoryFiles(path, `${key}/`));
    else files[key] = await sha256File(path);
  }
  return files;
}

export async function sha256Tree(directory, { excludeManifest = false } = {}) {
  const files = await inventoryFiles(directory);
  if (excludeManifest) delete files['manifest.json'];
  return sha256(JSON.stringify(Object.keys(files).sort().map(path => [path, files[path]])));
}
