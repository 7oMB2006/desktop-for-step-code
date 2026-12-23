import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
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

type Registry = { home: string; config: string; profile: string; runtime: string };
export async function managedPath(home: string, input: string, allowHome = false) {
  const path = await realpath(input);
  if (path !== input || !isAbsolute(input) || path.length > 4096 || !beneath(home, path) || (!allowHome && path === home)
    || relative(home, path).split(sep).filter(Boolean).some(part => part.startsWith('.') || !visibleName(part))
    || !(await lstat(path)).isDirectory()) throw new Error('Choose an ordinary directory inside the remote home');
  return path;
}

export class SshHostWorkspaces {
  private writing = Promise.resolve();
  private constructor(private roots: HostWorkspace[], private registry?: Registry) {}
  get items(): readonly HostWorkspace[] { return this.roots; }
  get managed() { return Boolean(this.registry); }

  static async create(roots: readonly string[], privateProfile: string, registry?: Registry) {
    if (!roots.length || roots.length > 32) throw new Error('Configure 1 to 32 workspaces on the host');
    const items: HostWorkspace[] = [];
    for (const input of roots) {
      if (registry) await managedPath(registry.home, input);
      if (!isAbsolute(input)) throw new Error('Host workspace requires an absolute path');
      const path = await realpath(input);
      if (!(await stat(path)).isDirectory() || beneath(path, privateProfile) || beneath(privateProfile, path))
        throw new Error('Workspace must be a directory separate from the private host profile');
      const id = createHash('sha256').update(process.platform === 'win32' ? path.toLowerCase() : path).digest('hex').slice(0, 32);
      if (!items.some(item => item.id === id)) items.push({ id, name: basename(path), path });
    }
    return new SshHostWorkspaces(items, registry);
  }

  async browse(input: string) {
    if (!this.registry) throw new Error('Manual host');
    const { home } = this.registry;
    const cwd = await managedPath(home, input || home, true);
    const folders: string[] = [];
    let examined = 0, truncated = false;
    for await (const entry of await opendir(cwd)) {
      if (++examined > maxEntries) { truncated = true; break; }
      if (entry.isDirectory() && !entry.name.startsWith('.') && visibleName(entry.name)) folders.push(join(cwd, entry.name));
    }
    return { cwd, folders: folders.sort(), parent: cwd === home ? undefined : dirname(cwd), truncated };
  }

  register(input: string) {
    const operation = this.writing.then(async () => {
      if (!this.registry) throw new Error('Manual host');
      const { home, profile, runtime, config } = this.registry;
      const path = await managedPath(home, input);
      const existing = this.items.find(item => item.path === path);
      if (existing) return existing;
      const workspaces = [...this.items.map(item => item.path), path];
      const next = await SshHostWorkspaces.create(workspaces, profile, this.registry);
      const data = JSON.stringify({ managed: true, profile, runtime, workspaces });
      if (Buffer.byteLength(data) > 65536) throw new Error('SSH config is full');
      const tmp = `${config}.${randomUUID()}`;
      await writeFile(tmp, data, { flag: 'wx', mode: 0o600 });
      await rename(tmp, config);
      this.roots = next.roots;
      return this.roots.at(-1)!;
    });
    this.writing = operation.then(() => {}, () => {});
    return operation;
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

  async reference(id: string, path: string) {
    const target = await this.locate(id, path);
    if (!path || !(await lstat(target)).isFile()) throw new Error('Choose a regular project file');
    return target;
  }

  async search(id: string, query: string) {
    const pending = [''], matches: string[] = [];
    const needle = query.toLowerCase();
    for (let i = 0; i < pending.length && i < 128 && matches.length < 32; i++) {
      const result = await this.list(id, pending[i]).catch(() => undefined);
      for (const entry of result?.entries ?? []) {
        const path = pending[i] ? `${pending[i]}/${entry.name}` : entry.name;
        if (entry.kind === 'directory') {
          if (pending.length < 128 && !['node_modules', '.git'].includes(entry.name)) pending.push(path);
        } else if (path.toLowerCase().includes(needle)) {
          matches.push(path);
          if (matches.length === 32) break;
        }
      }
    }
    return matches;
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
