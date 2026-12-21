import { randomUUID } from 'node:crypto';
import { digest, object, optionalFile, writePrivateData } from './plugin-files.mjs';
import type { FrontendBinding } from './plugin-frontend-broker';
import type { FrontendReply, StorageScope } from '../src/plugin-frontend-capabilities.mjs';

type Identity = Pick<FrontendBinding, 'pluginId' | 'instance'>;
type Scalar = string | number | boolean | null;
type Value = Scalar | Value[] | { [key: string]: Value };
type Data = Record<string, Value>;
type Row = { revision: string; data: Data; structured?: Data };
type Store = { version: 1; rows: Record<string, Row> };
const total = 512 * 1024;
const key = (s: Identity) => digest(JSON.stringify([s.pluginId, s.instance]));
const deny = (error: Extract<FrontendReply, { ok: false }>['error']): FrontendReply => ({ ok: false, error });
const success = (value: unknown): FrontendReply => ({ ok: true, value });
const plain = (v: unknown): v is Record<string, unknown> =>
  object(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));
function preferences(value: unknown): value is Data {
  let remaining = 1024;
  const valid = (field: unknown, depth: number): boolean => {
    if (--remaining < 0) return false;
    if (field === null || typeof field === 'boolean' || Number.isFinite(field)) return true;
    if (typeof field === 'string') return field.length <= 4096 && !/^(Bearer\s|sk-[\w-]{16,})/i.test(field);
    if (depth >= 6) return false;
    if (Array.isArray(field)) return field.length <= 128 && Object.keys(field).length === field.length
      && Array.from(field).every(item => valid(item, depth + 1));
    return plain(field) && Object.keys(field).length <= 128 && Object.entries(field).every(([name, item]) =>
      /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(name)
      && !/password|secret|token|api[-_.]?key|authorization|credential|cookie|^constructor$|^prototype$/i.test(name)
      && valid(item, depth + 1));
  };
  return plain(value) && valid(value, 0);
}
export function preferencePartition(binding: FrontendBinding, scope: StorageScope) {
  if (!binding.declaration.storage?.includes(scope)) return;
  const identity = scope === 'plugin' ? 'plugin' : scope === 'workspace' ? binding.workspace : binding.readScope?.accountId;
  return identity ? digest(JSON.stringify([key(binding), scope, identity])) : undefined;
}

export class PluginPreferences {
  private tails = new Map<string, Promise<unknown>>();
  private buckets = new Map<string, { count: number; pending: number; start: number }>();
  constructor(private root: string, private notify: (partition: string, scope: StorageScope, revision: string) => void,
    private now = Date.now) {}
  private serial<T>(identity: Identity, task: (file: string) => Promise<T>): Promise<T> {
    const id = key(identity);
    const next = (this.tails.get(id) ?? Promise.resolve()).then(() => task(`desktop-plugins/preferences/${id}.json`));
    const tail = next.catch(() => {}).finally(() => {
      if (this.tails.get(id) === tail) this.tails.delete(id);
    });
    this.tails.set(id, tail);
    return next;
  }
  private async read(file: string): Promise<Store> {
    const bytes = await optionalFile(this.root, file, total);
    if (!bytes) return { version: 1, rows: {} };
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (!plain(value) || value.version !== 1 || !plain(value.rows) || Object.keys(value.rows).length > 128
      || !Object.entries(value.rows).every(([id, row]) => /^[a-f0-9]{64}$/.test(id) && plain(row)
        && typeof row.revision === 'string' && /^[a-f0-9-]{36}$/.test(row.revision) && plain(row.data)
        && (row.structured === undefined || plain(row.structured))
        && preferences({ ...row.data, ...row.structured })))
      throw new Error('preferences:invalid');
    return value as Store;
  }
  usage(identity: Identity) {
    return this.serial(identity, async file => {
      const store = await this.read(file);
      return Object.keys(store.rows).length ? Buffer.byteLength(JSON.stringify(store)) + 1 : 0;
    });
  }
  // Only the trusted desktop can reset all partitions, independently of permission decisions.
  clear(identity: Identity, current: () => boolean) {
    return this.serial(identity, file => writePrivateData(this.root, file, { version: 1, rows: {} },
      { beforeCommit: () => { if (!current()) throw new Error('preferences:stale'); } }));
  }
  async request(binding: FrontendBinding, input: unknown, current: () => boolean): Promise<FrontendReply> {
    if (!current()) return deny('STALE_CONTEXT');
    if (!plain(input) || !Object.hasOwn(input, 'scope')) return deny('INVALID_REQUEST');
    const { scope, revision, data } = input;
    if (scope !== 'plugin' && scope !== 'account' && scope !== 'workspace') return deny('INVALID_REQUEST');
    if (!binding.declaration.storage?.includes(scope)) return deny('UNDECLARED');
    const partition = preferencePartition(binding, scope);
    if (!partition) return deny('UNAVAILABLE');
    const writing = Object.hasOwn(input, 'revision');
    const deleting = Object.hasOwn(input, 'delete') && input.delete === true;
    if (Object.keys(input).length !== (writing ? 3 : 1) || writing && (typeof revision !== 'string'
      || !deleting && (!Object.hasOwn(input, 'data') || !preferences(data)))) return deny('INVALID_REQUEST');
    const id = key(binding), now = this.now();
    const bucket = this.buckets.get(id) ?? { count: 0, pending: 0, start: now };
    if (now - bucket.start >= 1000) { bucket.count = 0; bucket.start = now; }
    if (bucket.pending >= 4 || bucket.count >= 24) return deny('BUSY');
    this.buckets.set(id, bucket);
    bucket.pending++;
    bucket.count++;
    try {
      return await this.serial(binding, async file => {
        if (!current()) return deny('STALE_CONTEXT');
        const store = await this.read(file);
        if (!current()) return deny('STALE_CONTEXT');
        const row = store.rows[partition] ?? { revision: 'empty', data: {} };
        if (!writing) return success({ revision: row.revision, data: { ...row.data, ...row.structured } });
        if (revision !== row.revision) return deny('CONFLICT');
        // Keep a revision even for deleted data so a stale first writer cannot resurrect it.
        const updated = { revision: randomUUID(), data: deleting ? {} : data as Data };
        if (deleting) store.rows[partition] = updated;
        else {
          // Older hosts validate every row as scalar-only. Keep their projection readable.
          const stored: Row = { revision: updated.revision, data: {} };
          for (const [name, value] of Object.entries(updated.data)) {
            if (value !== null && typeof value === 'object') (stored.structured ??= {})[name] = value;
            else stored.data[name] = value;
          }
          store.rows[partition] = stored;
        }
        if (Object.keys(store.rows).length > 128 || Buffer.byteLength(JSON.stringify(updated)) > 32768
          || Buffer.byteLength(JSON.stringify(store, null, 2)) + 1 > total) return deny('QUOTA');
        await writePrivateData(this.root, file, store, { beforeCommit: () => {
          if (!current()) throw new Error('preferences:stale');
        } });
        this.notify(partition, scope, updated.revision);
        return current() ? success(updated) : deny('STALE_CONTEXT');
      });
    } catch { return deny(current() ? 'UNAVAILABLE' : 'STALE_CONTEXT'); }
    finally { bucket.pending--; }
  }
}
