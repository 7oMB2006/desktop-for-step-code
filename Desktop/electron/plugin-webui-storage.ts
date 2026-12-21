import { lstat, mkdir, opendir, realpath, rmdir, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';

type Area = 'data' | 'cache';
const invalid = () => new Error('capability:invalid-path');

async function directory(root: string, instance: string, area: Area, create: boolean) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(instance)
    || (area !== 'data' && area !== 'cache')) throw invalid();
  let path = resolve(root);
  for (const part of ['', 'desktop-plugins', 'webui-storage', instance, area]) {
    path = join(path, part);
    if (create && part) await mkdir(path, { mode: 0o700 }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    const stat = await lstat(path).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (!stat && !create) return;
    if (!stat?.isDirectory() || stat.isSymbolicLink() || await realpath(path) !== path) throw invalid();
  }
  return path;
}

export async function webuiDirectories(root: string, instance: string) {
  const dataDirectory = await directory(root, instance, 'data', true);
  const cacheDirectory = await directory(root, instance, 'cache', true);
  if (!dataDirectory || !cacheDirectory) throw invalid();
  return { dataDirectory, cacheDirectory };
}

// Inventory before deleting. Never follow links or recursively remove unreviewed children.
export async function webuiStorage(root: string, instance: string, area: Area, clear?: () => boolean) {
  const base = await directory(root, instance, area, false);
  if (!base) return 0;
  let bytes = 0, remaining = 20000;
  const inventory: { path: string; dev: number; ino: number; folder: boolean; modified: number; size: number }[] = [];
  async function visit(path: string, depth: number) {
    if (clear ? depth > 128 : depth > 32 || --remaining < 0) throw new Error('capability:storage');
    if (clear && !clear()) throw new Error('capability:stale');
    const info = await lstat(path);
    if (info.isSymbolicLink() || await realpath(path) !== path) throw invalid();
    if (info.isDirectory()) {
      for await (const item of await opendir(path)) await visit(join(path, item.name), depth + 1);
    } else if (!info.isFile() || info.nlink !== 1) throw invalid();
    else bytes += info.size;
    if (clear) inventory.push({ path, dev: info.dev, ino: info.ino, folder: info.isDirectory(),
      modified: info.mtimeMs, size: info.size });
  }
  await visit(base, 0);
  if (clear) for (const { path, dev, ino, folder, modified, size } of inventory) {
    const now = await lstat(path);
    if (now.isSymbolicLink() || now.dev !== dev || now.ino !== ino || await realpath(path) !== path
      || (folder ? !now.isDirectory() : !now.isFile() || now.nlink !== 1 || now.mtimeMs !== modified || now.size !== size))
      throw invalid();
    if (!clear()) throw new Error('capability:stale');
    if (folder) await rmdir(path);
    else await unlink(path);
  }
  return bytes;
}
