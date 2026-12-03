import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { redactDiffText, sensitiveDiffPath } from '../src/review-source';
import { createBoundedSecretRedactor } from './feedback-upstream/secret-redaction';
import { repositoryDiff, repositoryFileDiff, type RepositoryDiffGit } from './repository-diff';
import { terminalEnvironment } from './terminal-policy';

const exec = promisify(execFile);
const maxEntries = 500;
const maxFileBytes = 256 * 1024;
export interface HostWorkspace { id: string; name: string; path: string }

export function beneath(root: string, target: string) {
  const path = relative(root, target);
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
}

function visibleName(name: string) {
  return name !== '.' && name !== '..' && !/[\u0000-\u001f\u007f\\]/.test(name)
    && !/^\.(?:git|ssh|gnupg)$/i.test(name) && !sensitiveDiffPath(name);
}

function pathParts(path: string) {
  if (!path) return [];
  if (path.length > 4096 || isAbsolute(path)) throw new Error('Invalid workspace path');
  const parts = path.split('/');
  if (parts.some(part => !part || !visibleName(part))) throw new Error('Invalid workspace path');
  return parts;
}

export class SshHostWorkspaces {
  private constructor(readonly items: readonly HostWorkspace[]) {}

  static async create(roots: readonly string[], privateProfile: string) {
    if (!roots.length || roots.length > 32) throw new Error('Configure 1 to 32 workspaces on the host');
    const items: HostWorkspace[] = [];
    for (const input of roots) {
      if (!isAbsolute(input)) throw new Error('Host workspace requires an absolute path');
      const path = await realpath(input);
      if (!(await stat(path)).isDirectory() || beneath(path, privateProfile) || beneath(privateProfile, path))
        throw new Error('Workspace must be a directory separate from the private host profile');
      const id = createHash('sha256').update(process.platform === 'win32' ? path.toLowerCase() : path).digest('hex').slice(0, 32);
      if (!items.some(item => item.id === id)) items.push({ id, name: basename(path), path });
    }
    return new SshHostWorkspaces(items);
  }

  async require(id: string) {
    const workspace = this.items.find(item => item.id === id);
    if (!workspace) throw new Error('Unknown workspace');
    if (await realpath(workspace.path) !== workspace.path || !(await lstat(workspace.path)).isDirectory())
      throw new Error('Workspace root changed on the host');
    return workspace;
  }

  private async locate(id: string, path: string) {
    const root = (await this.require(id)).path;
    let target = root;
    for (const part of pathParts(path)) {
      target = join(target, part);
      if ((await lstat(target)).isSymbolicLink()) throw new Error('Workspace links are not available');
    }
    if (!beneath(root, target) || await realpath(target) !== target) throw new Error('Workspace path changed on the host');
    return target;
  }

  async list(id: string, path: string) {
    const directory = await opendir(await this.locate(id, path));
    const entries: { name: string; kind: 'directory' | 'file' }[] = [];
    let examined = 0;
    let truncated = false;
    for await (const entry of directory) {
      if (examined++ >= maxEntries) { truncated = true; break; }
      if (visibleName(entry.name) && (entry.isDirectory() || entry.isFile()))
        entries.push({ name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file' });
    }
    entries.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    return { path, entries, truncated };
  }

  async read(id: string, path: string) {
    if (!path) throw new Error('Choose a regular workspace file');
    const target = await this.locate(id, path);
    const identity = await lstat(target);
    if (!identity.isFile() || identity.size > maxFileBytes) throw new Error('Choose a regular text file up to 256 KiB');
    const file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await file.stat();
      if (!info.isFile() || info.ino !== identity.ino || info.dev !== identity.dev || await this.locate(id, path) !== target)
        throw new Error('Workspace file changed on the host');
      const bytes = Buffer.alloc(maxFileBytes + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset > maxFileBytes) throw new Error('Workspace file exceeds 256 KiB');
      const data = bytes.subarray(0, offset);
      const text = data.toString('utf8');
      if (text.includes('\0') || !Buffer.from(text).equals(data) || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text))
        throw new Error('Workspace file is not previewable text');
      // A match can cover only part of a multiline credential, so withhold the entire preview.
      const scanned = createBoundedSecretRedactor().redact(text);
      if (scanned.status !== 'ready' || scanned.value !== text || redactDiffText(text) !== text)
        throw new Error('Workspace file is not previewable text');
      return { path, text };
    } finally { await file.close(); }
  }

  private scopedGit(workspace: HostWorkspace): RepositoryDiffGit {
    return async (cwd, args, maxBuffer = 2 * 1024 * 1024) => {
      if (!beneath(workspace.path, await realpath(cwd))) throw new Error('Git root is outside this workspace');
      const { stdout } = await exec('git', ['--literal-pathspecs', '-c', 'core.fsmonitor=false',
        '-c', 'core.pager=cat', ...args], {
        cwd, maxBuffer, timeout: 10000, windowsHide: true,
        env: { ...terminalEnvironment(process.env), GIT_OPTIONAL_LOCKS: '0' },
      });
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel'
        && !beneath(workspace.path, await realpath(resolve(cwd, stdout.trim()))))
        throw new Error('Git root is outside this workspace');
      return stdout;
    };
  }

  async diff(id: string, base?: string) {
    const workspace = await this.require(id);
    return repositoryDiff(workspace.path, base, this.scopedGit(workspace));
  }

  async fileDiff(id: string, base: string, path: string) {
    pathParts(path);
    const workspace = await this.require(id);
    return repositoryFileDiff(workspace.path, base, path, this.scopedGit(workspace));
  }
}
