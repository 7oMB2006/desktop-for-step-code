import { lstat, mkdir, readlink, realpath, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';

async function inspect(path: string) {
  return lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
}

// One profile-local junction keeps the bundled node, entry and key helper together.
// Node resolves the real entry path, so background launch still uses the adjacent EXE.
export async function bindWorkerLaunch(profile: string, resources: string) {
  const target = await realpath(resources);
  if (basename(target) !== 'resources' || target.startsWith('\\\\')) throw new Error('worker:invalid-config');
  for (const file of ['runtime/node/node.exe', 'workers/dfsc.cjs', 'workers/windows-worker-key.exe']) {
    const path = join(target, file);
    if (!(await lstat(path)).isFile() || relative(path, await realpath(path))) throw new Error('worker:invalid-config');
  }
  const root = join(profile, 'worker-launch-v1');
  const created = await mkdir(root, { recursive: true });
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('worker:invalid-config');
  const marker = join(root, '.dfsc-worker-launch-v1');
  if (created) await writeFile(marker, '', { flag: 'wx' });
  if (!(await lstat(marker)).isFile()) throw new Error('worker:invalid-config');
  const link = join(root, 'resources');
  const backup = join(root, 'previous');
  // Recover if the desktop stopped between the two directory operations.
  const pending = await inspect(backup);
  if (pending) {
    if (!pending.isSymbolicLink() || basename(await readlink(backup)) !== 'resources') throw new Error('worker:invalid-config');
    const current = await inspect(link);
    if (!current) await rename(backup, link);
    else if (current.isSymbolicLink() && !relative(await readlink(link), target)) await unlink(backup);
    else throw new Error('worker:invalid-config');
  }
  const existing = await inspect(link);
  if (existing) {
    if (!existing.isSymbolicLink()) throw new Error('worker:invalid-config');
    const previous = resolve(await readlink(link));
    if (basename(previous) !== 'resources') throw new Error('worker:invalid-config');
    if (!relative(previous, target)) return link;
    await rename(link, backup);
  }
  try {
    await symlink(target, link, 'junction');
  } catch (error) {
    if (existing) await rename(backup, link);
    throw error;
  }
  if (existing) await unlink(backup);
  return link;
}
