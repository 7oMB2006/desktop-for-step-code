import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import type { WebRemoteProject } from '../src/web-remote';

export const webPathKey = (path: string) => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);
export interface WebRemoteRoot { path: string; dev: string; ino: string; id: string; name: string }
export async function webDirectory(path: string) {
  if (!isAbsolute(path) || path.length > 4096 || /^[/\\]{2}/u.test(path) || /[\u0000-\u001f\u007f]/u.test(path))
    throw new Error('web-remote:invalid-scope');
  const canonical = await realpath(path), info = await lstat(path, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink() || webPathKey(canonical) !== webPathKey(path))
    throw new Error('web-remote:invalid-scope');
  return { path: canonical, dev: String(info.dev), ino: String(info.ino) };
}
export async function assertWebRoots(roots: WebRemoteRoot[], projects: WebRemoteProject[]) {
  for (const root of roots) {
    if (!projects.some(project => webPathKey(project.workspace) === webPathKey(root.path)))
      throw new Error('web-remote:scope-changed');
    const now = await webDirectory(root.path);
    if (now.dev !== root.dev || now.ino !== root.ino) throw new Error('web-remote:scope-changed');
  }
}
