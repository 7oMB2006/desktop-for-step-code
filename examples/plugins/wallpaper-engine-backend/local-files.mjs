import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

const windows = process.platform === 'win32';
const comparable = value => windows ? value.toLowerCase() : value;

export function pathKey(path) {
  return comparable(path);
}

export function localAbsolutePath(path) {
  return typeof path === 'string' && isAbsolute(path) && !path.includes('\0')
    && (!windows || /^[a-z]:[/\\]/i.test(path));
}

export function relativeParts(path) {
  if (typeof path !== 'string' || path.length > 512) return null;
  const parts = path.split(/[/\\]/);
  return parts.every(part => part && !/[<>:"|?*\u0000-\u001f\u007f]/u.test(part)
    && !/[. ]$/.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))
    ? parts : null;
}

export function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

export async function canonicalRoot(path) {
  if (!localAbsolutePath(path)) return null;
  try {
    const root = await realpath(path);
    return localAbsolutePath(root) && (await lstat(root)).isDirectory() ? root : null;
  } catch {
    return null;
  }
}

export async function containedDirectory(root, relative) {
  const parts = relativeParts(relative);
  if (!parts) return null;
  const path = join(root, ...parts);
  try {
    const stat = await lstat(path);
    return stat.isDirectory() && !stat.isSymbolicLink() && pathKey(await realpath(path)) === pathKey(path) ? path : null;
  } catch {
    return null;
  }
}

export async function openContainedFile(root, relative, maxBytes) {
  const parts = relativeParts(relative);
  if (!parts) return null;
  const path = join(root, ...parts);
  let handle;
  try {
    const before = await lstat(path);
    if (!before.isFile() || before.isSymbolicLink() || before.size < 1 || before.size > maxBytes
      || pathKey(await realpath(path)) !== pathKey(path)) return null;
    handle = await open(path, 'r');
    const stat = await handle.stat();
    const after = await lstat(path);
    if (stat.isFile() && after.isFile() && !after.isSymbolicLink() && sameFile(before, stat) && sameFile(stat, after)
      && pathKey(await realpath(path)) === pathKey(path)) return { handle, stat };
  } catch {
    // Items can disappear while Steam updates the library.
  }
  await handle?.close().catch(() => {});
  return null;
}

export async function readPrefix(handle, size) {
  const buffer = Buffer.alloc(size);
  let length = 0;
  while (length < size) {
    const { bytesRead } = await handle.read(buffer, length, size - length, length);
    if (!bytesRead) break;
    length += bytesRead;
  }
  return buffer.subarray(0, length);
}

export async function readContainedText(root, relative, limit) {
  const file = await openContainedFile(root, relative, limit);
  if (!file) return null;
  try {
    const bytes = await readPrefix(file.handle, file.stat.size);
    if (bytes.length !== file.stat.size || !sameFile(file.stat, await file.handle.stat())) return null;
    return bytes.toString('utf8').replace(/^\uFEFF/, '');
  } catch {
    return null;
  } finally {
    await file.handle.close();
  }
}
