import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

function contains(root: string, candidate: string) {
  const suffix = relative(root, candidate);
  return suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix);
}

function physicalLocation(path: string): string {
  try { return realpathSync.native(path); }
  catch (error) {
    const parent = dirname(path);
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === path) throw error;
    return join(physicalLocation(parent), basename(path));
  }
}

export function residentPreviewProfile(requested: string | undefined, protectedRoots: readonly string[],
  { allowParentAlias = false } = {}) {
  if (!requested || !isAbsolute(requested))
    throw new Error('Pass an absolute, separate test profile for the resident execution preview');
  let check = 'profile root';
  try {
    const path = resolve(requested);
    const root = realpathSync.native(path);
    const info = lstatSync(path);
    if (!info.isDirectory() || info.isSymbolicLink() || !allowParentAlias && relative(path, root)) throw new Error();
    check = 'protected roots';
    for (const protectedRoot of protectedRoots) {
      const canonical = physicalLocation(protectedRoot);
      if (contains(canonical, root) || contains(root, canonical)) throw new Error();
    }
    // Check every existing entry before starting Electron services or deriving Step paths.
    // Dirent and native resolution also catch junctions that lstat alone can miss.
    check = 'profile contents';
    const pending = [root];
    for (let directory = pending.pop(); directory; directory = pending.pop()) {
      for (const child of readdirSync(directory, { withFileTypes: true })) {
        const entry = join(directory, child.name);
        const stat = lstatSync(entry);
        if (child.isSymbolicLink() || stat.isSymbolicLink() || relative(entry, realpathSync.native(entry))) throw new Error();
        if (stat.isDirectory()) pending.push(entry);
        else if (!stat.isFile() || stat.nlink !== 1) throw new Error();
      }
    }
    return root;
  } catch {
    throw new Error(`Resident execution preview requires an existing, separate test profile directory without links (${check})`);
  }
}
