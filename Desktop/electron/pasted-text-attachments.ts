import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, opendir, realpath, rename, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_PASTED_TEXT_BYTES } from '../src/attachment-limits';
import type { ComposerFileAttachment, FilePreviewData, PastedTextAttachment } from '../src/contracts';
import type { ComposerOwner } from '../src/window-conversation';

const attachmentId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const filename = 'pasted-text.txt';
const ownershipFile = 'owner.json';
const maxStaged = 64;
const unavailable = () => new Error('Pasted text attachment is unavailable');
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;

type Paste = {
  owner: ComposerOwner;
  size: number;
  state: 'writing' | 'staged' | 'publishing' | 'published' | 'discarding';
};

async function childDirectory(parent: string, name: string, create = false) {
  const path = join(parent, name);
  if (create) await mkdir(path, { mode: 0o700 }).catch(error => {
    if (errorCode(error) !== 'EEXIST') throw error;
  });
  if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) throw unavailable();
  return path;
}

async function managedFile(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || await realpath(path) !== path) throw unavailable();
  return info;
}

async function readManaged(path: string, limit: number) {
  const info = await managedFile(path);
  if (info.size > limit) throw unavailable();
  const file = await open(path, 'r');
  try {
    const opened = await file.stat();
    if (opened.ino !== info.ino || opened.dev !== info.dev || opened.size !== info.size
      || !opened.isFile() || opened.nlink !== 1 || await realpath(path) !== path) throw unavailable();
    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw unavailable();
    return bytes.subarray(0, offset);
  } finally { await file.close(); }
}

async function writeManaged(path: string, bytes: Buffer | string) {
  const file = await open(path, 'wx', 0o600);
  try {
    try { await file.writeFile(bytes); await file.sync(); }
    finally { await file.close(); }
  } catch (error) {
    await unlink(path).catch(() => {});
    throw error;
  }
}

/** Unsent pastes follow the in-memory composer. Published paths can outlive it. */
export class PastedTextAttachments {
  private records = new Map<string, Paste>();
  constructor(private userData: string, private ownerKey: (owner: ComposerOwner) => string) {}

  private async directory(create = false) {
    const root = await realpath(this.userData);
    const attachments = await childDirectory(root, 'attachments', create);
    return childDirectory(attachments, 'pasted-text', create);
  }

  private owned(owner: ComposerOwner, id: string) {
    const record = this.records.get(id);
    return record && this.ownerKey(record.owner) === this.ownerKey(owner) ? record : undefined;
  }

  accepts(owner: ComposerOwner, item: ComposerFileAttachment) {
    const record = this.owned(owner, item.id);
    return Boolean(record && record.state !== 'writing' && record.state !== 'discarding'
      && record.size === item.size && item.name === filename);
  }

  importing(owner: ComposerOwner) {
    const key = this.ownerKey(owner);
    return [...this.records.values()].some(record => record.state === 'writing' && this.ownerKey(record.owner) === key);
  }

  async import(owner: ComposerOwner, value: unknown): Promise<PastedTextAttachment> {
    if (typeof value !== 'string' || !value.length) throw new Error('Pasted text is empty');
    if (Buffer.byteLength(value, 'utf8') > MAX_PASTED_TEXT_BYTES) throw new Error('Pasted text exceeds 1 MiB');
    const bytes = Buffer.from(value, 'utf8');
    if (bytes.toString('utf8') !== value) throw new Error('Pasted text contains invalid Unicode');
    if (this.records.size >= maxStaged) throw new Error('Too many unsent pasted text attachments');
    const id = randomUUID(), record: Paste = { owner, size: bytes.length, state: 'writing' };
    this.records.set(id, record);
    let createdIn: string | undefined;
    try {
      const staging = await childDirectory(await this.directory(true), 'staging', true);
      await mkdir(join(staging, id), { mode: 0o700 });
      createdIn = staging;
      const bucket = await childDirectory(staging, id);
      await writeManaged(join(bucket, filename), bytes);
      record.state = 'staged';
      return { kind: 'file', source: 'paste', id, name: filename, size: bytes.length };
    } catch {
      if (createdIn) await this.removeStaged(createdIn, id).catch(() => {});
      this.records.delete(id);
      throw new Error('Could not store pasted text');
    }
  }

  async publish(owner: { sessionId: string }, id: string): Promise<string> {
    const record = this.owned(owner, id);
    if (!record || record.state !== 'staged' && record.state !== 'published') throw unavailable();
    const alreadyPublished = record.state === 'published';
    record.state = 'publishing';
    try {
      const directory = await this.directory();
      const parent = alreadyPublished ? directory : await childDirectory(directory, 'staging');
      const bucket = await childDirectory(parent, id);
      if ((await managedFile(join(bucket, filename))).size !== record.size) throw unavailable();
      if (!alreadyPublished) {
        const marker = join(bucket, ownershipFile), value = JSON.stringify(owner.sessionId);
        // If a prior rename failed, reuse only its exact, still private ownership marker.
        try { await writeManaged(marker, value); }
        catch (error) {
          if (errorCode(error) !== 'EEXIST' || (await readManaged(marker, 4096)).toString('utf8') !== value) throw error;
        }
        const published = join(directory, id);
        const exists = await lstat(published).then(() => true, (error: unknown) => {
          if (errorCode(error) !== 'ENOENT') throw error;
          return false;
        });
        if (exists) throw unavailable();
        await rename(bucket, published);
      }
      record.state = 'published';
      return join(directory, id, filename);
    } catch (error) {
      record.state = alreadyPublished ? 'published' : 'staged';
      throw new Error('Could not prepare pasted text for sending', { cause: error });
    }
  }

  async preview(owner: ComposerOwner, id: unknown, inHistory: (path: string) => Promise<boolean>): Promise<FilePreviewData> {
    if (typeof id !== 'string' || !attachmentId.test(id)) throw unavailable();
    try {
      const directory = await this.directory();
      const record = this.owned(owner, id);
      if (record && record.state !== 'staged' && record.state !== 'published') throw unavailable();
      if (!record && !('sessionId' in owner)) throw unavailable();
      const parent = record?.state === 'staged' ? await childDirectory(directory, 'staging') : directory;
      const bucket = await childDirectory(parent, id), file = join(bucket, filename);
      if (!record) {
        const originalOwner: unknown = JSON.parse((await readManaged(join(bucket, ownershipFile), 4096)).toString('utf8'));
        if (!('sessionId' in owner) || typeof originalOwner !== 'string'
          || originalOwner !== owner.sessionId && !await inHistory(file)) throw unavailable();
      }
      const bytes = await readManaged(file, MAX_PASTED_TEXT_BYTES);
      if (record && bytes.length !== record.size) throw unavailable();
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      return { id, name: filename, path: filename, size: bytes.length, mode: 'text', text, pastedText: true };
    } catch { throw unavailable(); }
  }

  async discard(owner: ComposerOwner, id: string, retained: () => boolean) {
    const record = this.owned(owner, id);
    if (!record || record.state !== 'staged' && record.state !== 'published' || retained()) return false;
    if (record.state === 'staged') {
      record.state = 'discarding';
      try { await this.removeStaged(await childDirectory(await this.directory(), 'staging'), id); }
      catch { record.state = 'staged'; return false; }
    }
    this.records.delete(id);
    return true;
  }

  settle(owner: ComposerOwner, id: string, retained: () => boolean) {
    if (this.owned(owner, id)?.state === 'published' && !retained()) this.records.delete(id);
  }

  private async removeStaged(staging: string, id: string) {
    const bucket = await childDirectory(staging, id);
    for (const name of [ownershipFile, filename]) {
      const path = join(bucket, name);
      try { await managedFile(path); await unlink(path); }
      catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
    }
    await rmdir(bucket).catch(error => { if (errorCode(error) !== 'ENOTEMPTY') throw error; });
  }

  async clearStaging() {
    // Only at single-instance startup, when no composer or receipt can still own these files.
    try {
      const staging = await childDirectory(await this.directory(), 'staging');
      let visited = 0;
      for await (const item of await opendir(staging)) {
        if (++visited > maxStaged * 2) break;
        if (item.isDirectory() && attachmentId.test(item.name)) await this.removeStaged(staging, item.name).catch(() => {});
      }
    } catch { /* An invalid/missing scratch directory must not block startup. */ }
  }
}
