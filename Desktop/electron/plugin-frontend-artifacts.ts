import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { FrontendFailure } from './plugin-frontend-broker';

const namePattern = /^speech-[a-f0-9-]{36}\.wav$/u;
const capacity = 128 * 1024 * 1024;
type Export = { path: string; name: string; mimeType: 'audio/wav'; size: number };

export class PluginFrontendArtifacts {
  private size = 0;
  private readonly ready: Promise<void>;
  constructor(private directory: string) {
    this.ready = this.clearStale().catch(() => {});
  }
  private async clearStale() {
    if (!(await lstat(this.directory).catch(() => undefined))?.isDirectory()) return;
    const entries = await readdir(this.directory, { withFileTypes: true });
    await Promise.all(entries.filter(item => item.isFile() && namePattern.test(item.name))
      .map(item => unlink(join(this.directory, item.name)).catch(() => {})));
  }
  async deliver(bytes: Buffer, current: () => boolean, receive: (file: Export) => void) {
    if (!current()) throw new FrontendFailure('STALE_CONTEXT');
    if (this.size + bytes.length > capacity) throw new FrontendFailure('BUSY');
    this.size += bytes.length;
    const name = `speech-${randomUUID()}.wav`, path = join(this.directory, name);
    let created = false, delivered = false;
    try {
      await this.ready;
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      if (!(await lstat(this.directory)).isDirectory()) throw new FrontendFailure('UNAVAILABLE');
      if (!current()) throw new FrontendFailure('STALE_CONTEXT');
      const file = await open(path, 'wx', 0o600);
      created = true;
      try { await file.writeFile(bytes); } finally { await file.close(); }
      if (!current()) throw new FrontendFailure('STALE_CONTEXT');
      receive({ path, name, mimeType: 'audio/wav', size: bytes.length });
      delivered = true;
    } finally {
      // An aborted or stale write never becomes a retained file.
      if (!delivered && (!created || await unlink(path).then(() => true, error => error.code === 'ENOENT')))
        this.size -= bytes.length;
    }
  }
}
