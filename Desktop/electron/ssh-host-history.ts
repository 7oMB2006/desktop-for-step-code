import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { SshSession, SshSessionState } from '../src/ssh-workspace';
import { beneath } from './ssh-host-workspaces';

type Status = SshSessionState['status'];
const statuses = new Set<Status>(['starting', 'idle', 'running', 'waiting', 'failed', 'interrupted']);
const capacity = 1024;

export interface SshSessionRecord {
  session: SshSession;
  sessionFile: string;
  modifiedAt: number;
  status: Status;
}

function record(value: unknown): value is SshSessionRecord {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<SshSessionRecord>;
  return typeof item.session?.id === 'string' && item.session.id.length > 0 && item.session.id.length <= 128
    && typeof item.session.projectId === 'string' && /^[a-f0-9]{32}$/.test(item.session.projectId)
    && typeof item.session.name === 'string' && item.session.name.length <= 256
    && (item.session.untitled === undefined || typeof item.session.untitled === 'boolean')
    && (item.session.customName === undefined || typeof item.session.customName === 'string' && item.session.customName.length <= 200)
    && (item.session.archived === undefined || typeof item.session.archived === 'boolean')
    && typeof item.sessionFile === 'string' && item.sessionFile.length <= 4096 && isAbsolute(item.sessionFile)
    && typeof item.modifiedAt === 'number' && Number.isSafeInteger(item.modifiedAt)
    && item.status !== undefined && statuses.has(item.status);
}

export class SshHostHistory {
  private sessions = new Map<string, SshSessionRecord>();
  private tail: Promise<void> = Promise.resolve();

  private constructor(private readonly catalog: string, readonly sessionRoot: string) {}

  static async create(profile: string, storageRoot: string) {
    const sessionRoot = join(storageRoot, 'sessions');
    await mkdir(sessionRoot, { recursive: true, mode: 0o700 });
    if (!await lstat(sessionRoot).then(info => info.isDirectory()) || await realpath(sessionRoot) !== sessionRoot)
      throw new Error('SSH host session storage cannot be a redirected path');
    const catalog = join(profile, 'ssh-sessions.json');
    const result = new SshHostHistory(catalog, sessionRoot);
    const info = await lstat(catalog).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return undefined;
    });
    if (info) {
      if (!info.isFile() || info.size > 8 * 1024 * 1024) throw new Error('Invalid SSH host session catalog');
      const contents = JSON.parse(await readFile(catalog, 'utf8'));
      if (contents.version !== 1 || !Array.isArray(contents.sessions) || contents.sessions.length > capacity
        || !contents.sessions.every(record)) throw new Error('Invalid SSH host session catalog');
      for (const item of contents.sessions as SshSessionRecord[]) {
        if (result.sessions.has(item.session.id) || !result.owns(item.sessionFile))
          throw new Error('Invalid SSH host session catalog');
        result.sessions.set(item.session.id, ['starting', 'running', 'waiting'].includes(item.status)
          ? { ...item, status: 'interrupted' } : item);
      }
    }
    return result;
  }

  get(id: string) { return this.sessions.get(id); }

  list(projectId: string) {
    return [...this.sessions.values()].filter(item => item.session.projectId === projectId)
      .sort((left, right) => right.modifiedAt - left.modifiedAt).map(item => item.session);
  }

  checkCapacity() {
    if (this.sessions.size >= capacity) throw new Error('SSH host session catalog is full');
  }

  private owns(path: string) {
    return isAbsolute(path) && path.endsWith('.jsonl') && beneath(this.sessionRoot, path);
  }

  async pathFor(item: SshSessionRecord) {
    const path = item.sessionFile;
    if (!this.owns(path)) throw new Error('Saved SSH session is unavailable');
    const file = await lstat(path).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    });
    if (!file) return undefined;
    if (!file.isFile() || await realpath(path) !== path)
      throw new Error('Saved SSH session is unavailable');
    return path;
  }

  write(item: SshSessionRecord) {
    if (!record(item) || !this.owns(item.sessionFile)) throw new Error('Step Code session is outside SSH host storage');
    const old = this.sessions.get(item.session.id);
    if (old && (old.session.projectId !== item.session.projectId || old.sessionFile !== item.sessionFile))
      throw new Error('Step Code session identity changed');
    if (!old) this.checkCapacity();
    this.sessions.set(item.session.id, item);
    const write = this.tail.catch(() => {}).then(async () => {
      const contents = JSON.stringify({ version: 1, sessions: [...this.sessions.values()] }) + '\n';
      if (Buffer.byteLength(contents) > 8 * 1024 * 1024) throw new Error('SSH host session catalog is full');
      const temp = `${this.catalog}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, contents, { encoding: 'utf8', mode: 0o600, flag: 'wx', flush: true });
        await rename(temp, this.catalog);
      } catch (error) {
        await unlink(temp).catch(() => {});
        throw error;
      }
    });
    this.tail = write;
    return write;
  }

  flush() { return this.tail; }
}
