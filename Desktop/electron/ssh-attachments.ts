import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { MAX_IMAGE_BATCH_BYTES } from '../src/attachment-limits';
import { sshId, type SshArgs, type SshDraftAttachment, type SshReference } from '../src/ssh-workspace';
import { decodeImageUrl, imageMime, MAX_ATTACHMENTS, MAX_FILE_BYTES, MAX_IMAGE_BYTES } from './attachment-utils';
import type { SshWorkspaceClient } from './ssh-client';

type Chunk = SshArgs<'attachment.write'>;
type Scope = Pick<Chunk, 'epoch' | 'projectId' | 'sessionId'>;
const chunkSize = 144 * 1024;
const invalid = (): never => { throw new Error('SSH_INVALID_ATTACHMENT'); };

// Only the main process resolves file capabilities. Never put a client path on the wire.
export async function uploadSshAttachments(client: SshWorkspaceClient, connection: string, scope: Scope,
  items: SshDraftAttachment[], files: ReadonlyMap<string, string>) {
  if (!Array.isArray(items) || items.length > MAX_ATTACHMENTS) return invalid();
  const refs: SshReference[] = [];
  let images = 0;
  try {
    for (const item of items) {
      if (item.kind === 'remote') { refs.push({ path: item.path }); continue; }
      let bytes: Buffer, name: string, mime: string | undefined;
      if (item.kind === 'image') {
        const image = decodeImageUrl(`data:${item.content.mimeType};base64,${item.content.data}`);
        bytes = image.bytes; mime = image.mimeType; name = item.name;
        if ((images += bytes.length) > MAX_IMAGE_BATCH_BYTES) return invalid();
      } else {
        const path = files.get(item.id);
        if (!path || await realpath(path) !== path || !(await lstat(path)).isFile()) return invalid();
        name = basename(path);
        const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        try {
          const info = await file.stat();
          if (!info.isFile() || info.size !== item.size || info.size > MAX_FILE_BYTES || await realpath(path) !== path) return invalid();
          bytes = Buffer.alloc(info.size);
          for (let offset = 0; offset < info.size;) {
            const { bytesRead } = await file.read(bytes, offset, info.size - offset, offset);
            if (!bytesRead) return invalid();
            offset += bytesRead;
          }
          const after = await file.stat();
          if (after.size !== info.size || after.mtimeMs !== info.mtimeMs) return invalid();
        } finally { await file.close(); }
      }
      const upload = randomUUID();
      refs.push({ upload });
      for (let offset = 0; offset < bytes.length || offset === 0; offset += chunkSize) {
        const part = bytes.subarray(offset, offset + chunkSize);
        const end = await client.call(connection, 'attachment.write', { ...scope, upload, offset, name, size: bytes.length,
          mime, data: part.toString('base64') });
        if (end !== offset + part.length) return invalid();
      }
    }
    return refs;
  } catch (error) {
    await Promise.allSettled(refs.flatMap(ref => 'upload' in ref
      ? [client.call(connection, 'attachment.cancel', { ...scope, upload: ref.upload })] : []));
    throw error;
  }
}

type Upload = {
  scope: string; owner?: AbortSignal; name: string; size: number; mime?: string; bytes: number;
  parts: Buffer[]; path?: string; image?: Buffer; busy: boolean; expire: () => void; timer: NodeJS.Timeout;
};

// Both native SSH and paired worker sessions stage caller-supplied bytes, never host paths.
export class AttachmentUploads {
  private pending = new Map<string, Upload>();
  private reserved = 0;
  constructor(private root: string, private partSize = chunkSize, private capacity = MAX_ATTACHMENTS * MAX_FILE_BYTES) {}

  private forget(id: string, file: Upload) {
    this.pending.delete(id);
    clearTimeout(file.timer);
    file.owner?.removeEventListener('abort', file.expire);
  }

  cancel(scope: string, owner: AbortSignal | undefined, id: string) {
    const file = this.pending.get(id);
    if (file?.scope === scope && file.owner === owner) file.expire();
    return null;
  }

  async write(scope: string, owner: AbortSignal | undefined, chunk: Omit<Chunk, keyof Scope>) {
    const { upload, name, size, mime, offset, data } = chunk;
    if (owner?.aborted || typeof upload !== 'string' || !sshId.test(upload) || typeof name !== 'string'
      || !name.trim() || name === '.' || name === '..' || /[\\/\x00-\x1f\x7f]/.test(name) || Buffer.byteLength(name) > 255
      || !Number.isSafeInteger(size) || size < 0 || size > (mime ? MAX_IMAGE_BYTES : MAX_FILE_BYTES)
      || mime !== undefined && !['image/png', 'image/jpeg', 'image/webp'].includes(mime)
      || typeof data !== 'string' || data.length > this.partSize * 4 / 3) return invalid();
    const bytes = Buffer.from(data, 'base64');
    if (bytes.toString('base64') !== data || offset + bytes.length > size || !bytes.length && size) return invalid();
    let file = this.pending.get(upload);
    if (!file) {
      const occupied = [...this.pending.values()].reduce((sum, item) => sum + item.size, 0);
      if (offset !== 0 || this.pending.size >= 32 || this.reserved + occupied + size > this.capacity) return invalid();
      const expire = () => {
        if (!file || this.pending.get(upload) !== file) return;
        this.forget(upload, file);
        if (file.path) {
          const path = file.path;
          void unlink(path).then(() => rmdir(dirname(path))).catch(() => {});
        }
      };
      file = { owner, scope, name, size, mime, bytes: 0, parts: [], busy: false, expire,
        timer: setTimeout(expire, 10 * 60000).unref() };
      this.pending.set(upload, file);
      owner?.addEventListener('abort', expire, { once: true });
    }
    if (file.owner !== owner || file.scope !== scope || file.busy || file.image || file.path || file.name !== name ||
        file.mime !== mime || file.size !== size || file.bytes !== offset || bytes.length !== Math.min(this.partSize, size - offset)) return invalid();
    file.timer.refresh();
    file.parts.push(bytes);
    file.bytes += bytes.length;
    if (file.bytes < size) return file.bytes;
    file.busy = true;
    try {
      const body = Buffer.concat(file.parts);
      file.parts = [];
      if (mime) {
        if (imageMime(body) !== mime) return invalid();
        file.image = body;
      } else {
        await mkdir(this.root, { recursive: true, mode: 0o700 });
        if (await realpath(this.root) !== this.root) return invalid();
        const folder = join(this.root, randomUUID());
        await mkdir(folder, { mode: 0o700 });
        const path = join(folder, name);
        try {
          const handle = await open(path, 'wx', 0o600);
          try { await handle.writeFile(body); } finally { await handle.close(); }
          if (this.pending.get(upload) !== file) return invalid();
        } catch (error) {
          await unlink(path).then(() => rmdir(folder)).catch(() => {});
          throw error;
        }
        file.path = path;
      }
      return file.bytes;
    } catch (error) { file.expire(); throw error; }
    finally { file.busy = false; }
  }

  take(scope: string, owner: AbortSignal | undefined, ids: string[]) {
    if (owner?.aborted || ids.length > MAX_ATTACHMENTS || new Set(ids).size !== ids.length) return invalid();
    const files = ids.map(id => {
      const file = this.pending.get(id);
      if (!file || file.scope !== scope || file.owner !== owner || file.busy || !file.image && !file.path) return invalid();
      return file;
    });
    if (files.reduce((total, file) => total + (file.image?.length ?? 0), 0) > MAX_IMAGE_BATCH_BYTES) return invalid();
    files.forEach((file, index) => this.forget(ids[index], file));
    const size = files.reduce((sum, file) => sum + file.size, 0);
    this.reserved += size;
    let released = false;
    return {
      paths: files.flatMap(file => file.path ? [file.path] : []),
      images: () => files.flatMap(file => file.image ? [{ type: 'image' as const, mimeType: file.mime!, data: file.image.toString('base64') }] : []),
      release: (discard: boolean) => {
        if (released) return;
        released = true;
        this.reserved -= size;
        for (const file of files) {
          file.image = undefined;
          const path = file.path;
          if (discard && path) void unlink(path).then(() => rmdir(dirname(path))).catch(() => {});
        }
      },
    };
  }
}

export { AttachmentUploads as SshUploads };
