import type { safeStorage } from 'electron';
import { randomUUID } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';

type Storage = Pick<typeof safeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'>;
const limit = 64;

// Keys are digests, values are short suggestions or null for a handled turn.
// This is disposable: never fall back to plaintext or block chat on a storage failure.
export class ReplyCache {
  private entries = new Map<string, string | null>();
  private writes = Promise.resolve();
  constructor(private file: string, private storage: Storage) {}

  async load() {
    try {
      if (!this.storage.isEncryptionAvailable()) return;
      const rows = JSON.parse(this.storage.decryptString(await readFile(this.file)));
      if (!Array.isArray(rows) || rows.length > limit) return;
      for (const row of rows) {
        if (Array.isArray(row) && typeof row[0] === 'string' && /^[a-f0-9]{64}$/.test(row[0])
          && (row[1] === null || typeof row[1] === 'string' && row[1].length <= 192))
          this.entries.set(row[0], row[1]);
      }
    } catch { /* Missing, corrupt or locked cache. */ }
  }

  get(key: string) { return this.entries.get(key); }

  set(key: string, value: string | null) {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > limit) this.entries.delete(this.entries.keys().next().value!);
    return this.persist();
  }

  clear() {
    this.entries.clear();
    return this.persist();
  }

  private persist() {
    this.writes = this.writes.then(async () => {
      if (!this.entries.size) return unlink(this.file);
      if (!this.storage.isEncryptionAvailable()) return;
      const bytes = this.storage.encryptString(JSON.stringify([...this.entries]));
      const temp = `${this.file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
        await rename(temp, this.file);
      } catch { await unlink(temp).catch(() => {}); }
    }).catch(() => {});
    return this.writes;
  }
}
