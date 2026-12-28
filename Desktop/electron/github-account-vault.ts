import { randomUUID } from 'node:crypto';
import type { GitHubMode } from '../src/github-contract';
import type { GitHubGrant, GitHubRenewal } from './github-cli-login';
import { lstat, open, readFile, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

type Storage = {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
};
type Actor = { id: number; login: string };
export type GitHubAccount = Readonly<{ accountKey: string; accountId: number; login: string; label: string; revision: string; mode?: GitHubMode }>;
type Entry = GitHubAccount & { token: string; renewal?: GitHubRenewal };
type BeforeCommit = (actor: Actor) => Promise<void>;
type Code = 'BAD_INPUT' | 'UNAVAILABLE' | 'NOT_VERIFIED' | 'ACCOUNT_CHANGED' | 'ALREADY_LINKED' | 'ACCOUNT_LIMIT';

export class GitHubAccountError extends Error {
  readonly code: Code;
  constructor(code: Code) {
    super(code);
    this.code = code;
  }
}

function fail(code: Code): never { throw new GitHubAccountError(code); }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const loginPattern = /^[A-Za-z0-9-]{1,39}$/u;
const tokenPattern = /^[A-Za-z0-9_]{16,512}$/u;
const accountLimit = 20;
const bufferLimit = 64 * 1024;
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const validLabel = (value: unknown): value is string => typeof value === 'string' && value.length <= 80
  && !/[\u0000-\u001f\u007f]/u.test(value);
const metadata = ({ accountKey, accountId, login, label, revision, mode }: Entry): GitHubAccount =>
  ({ accountKey, accountId, login, label, revision, ...(mode && { mode }) });

function parse(source: string): Entry[] {
  const items: unknown = JSON.parse(source);
  if (!Array.isArray(items) || items.length > accountLimit) throw new Error('invalid storage');
  const keys = new Set<string>();
  const ids = new Set<string>();
  for (const e of items) {
    if (!e || typeof e !== 'object' || Object.keys(e).length !== 6 + Number(e.mode !== undefined) + Number(e.renewal !== undefined) ||
        (e.renewal !== undefined && (!e.renewal || Object.keys(e.renewal).length !== 3 ||
          typeof e.renewal.clientId !== 'string' || !/^[A-Za-z0-9_]{10,128}$/u.test(e.renewal.clientId) ||
          typeof e.renewal.refreshToken !== 'string' || !/^[A-Za-z0-9_-]{20,512}$/u.test(e.renewal.refreshToken) ||
          !Number.isSafeInteger(e.renewal.expiresAt) || e.renewal.expiresAt <= 0)) ||
        (e.mode !== undefined && !['read', 'development', 'custom'].includes(e.mode)) ||
        typeof e.accountKey !== 'string' || !uuid.test(e.accountKey) ||
        typeof e.revision !== 'string' || !uuid.test(e.revision) ||
        typeof e.accountId !== 'number' || !validId(e.accountId) || !validLabel(e.label) ||
        typeof e.login !== 'string' || !loginPattern.test(e.login) ||
        typeof e.token !== 'string' || !tokenPattern.test(e.token) ||
        keys.has(e.accountKey) || ids.has(JSON.stringify([e.accountId, e.label]))) throw new Error('invalid storage');
    keys.add(e.accountKey);
    ids.add(JSON.stringify([e.accountId, e.label]));
  }
  return items;
}

/** Candidate main-only GitHub credential lifecycle. Caller supplies a trusted app-owned directory.
 * Keep one instance per profile. This is not a cross-process file lock or OS sandbox.
 * The metadata methods are suitable for a future narrow IPC; resolveCredential is not. */
export function createGitHubAccountVault(options: {
  directory: string;
  storage: Storage;
  verifyActor(token: string): Promise<Actor>;
  refresh?(renewal: GitHubRenewal): Promise<GitHubGrant>;
}) {
  const { directory, storage, verifyActor } = options;
  if (!isAbsolute(directory)) fail('BAD_INPUT');
  const path = join(directory, 'github-accounts-v1.enc');
  let tail = Promise.resolve();
  async function serial<T>(action: () => Promise<T>): Promise<T> {
    const result = tail.then(action);
    tail = result.then(() => undefined, () => undefined);
    return result;
  }
  async function load(): Promise<Entry[]> {
    try {
      if (!storage.isEncryptionAvailable() || !(await lstat(directory)).isDirectory()) fail('UNAVAILABLE');
      let stat;
      try { stat = await lstat(path); }
      catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; else throw e; }
      if (!stat.isFile() || stat.size > bufferLimit) fail('UNAVAILABLE');
      const data = await readFile(path);
      if (data.length === 0 || data.length > bufferLimit) fail('UNAVAILABLE');
      return parse(storage.decryptString(data));
    } catch { return fail('UNAVAILABLE'); }
  }
  async function save(entries: Entry[], beforeCommit?: () => Promise<void>): Promise<void> {
    const temporary = join(directory, `.github-accounts-${randomUUID()}.tmp`);
    let owned = false;
    try {
      try {
        if (!storage.isEncryptionAvailable()) fail('UNAVAILABLE');
        const data = storage.encryptString(JSON.stringify(entries));
        if (data.length === 0 || data.length > bufferLimit) fail('UNAVAILABLE');
        const output = await open(temporary, 'wx', 0o600);
        owned = true;
        try { await output.writeFile(data); await output.sync(); }
        finally { await output.close(); }
      } catch { return fail('UNAVAILABLE'); }
      await beforeCommit?.();
      await rename(temporary, path).catch(() => fail('UNAVAILABLE'));
      owned = false;
    } finally { if (owned) await unlink(temporary).catch(() => undefined); }
  }
  async function checkedActor(input: string): Promise<Actor> {
    if (typeof input !== 'string' || !tokenPattern.test(input)) fail('BAD_INPUT');
    try {
      const actual = await verifyActor(input);
      if (!actual || !validId(actual.id) || typeof actual.login !== 'string' || !loginPattern.test(actual.login)) fail('NOT_VERIFIED');
      return actual;
    } catch (error) {
      if (error instanceof Error && /^github:[A-Z_]+$/u.test(error.message)) throw error;
      return fail('NOT_VERIFIED');
    }
  }
  function locate(entries: Entry[], key: string, revision: string) {
    const index = entries.findIndex(item => item.accountKey === key && item.revision === revision);
    if (index < 0) fail('ACCOUNT_CHANGED');
    return index;
  }
  return {
    list: () => serial(async () => (await load()).map(metadata)),
    async connect(token: string, label = '', beforeCommit?: BeforeCommit, mode?: GitHubMode, renewal?: GitHubRenewal) {
      if (!validLabel(label) || label.includes(token) || /(?:github_pat_|gh[pousr]_)[a-z0-9_]{16,}/iu.test(label)) fail('BAD_INPUT');
      const actor = await checkedActor(token);
      return serial(async () => {
        const entries = await load();
        if (entries.some(row => (row.accountId === actor.id && row.label === label) || row.token === token)) fail('ALREADY_LINKED');
        if (entries.length >= accountLimit) fail('ACCOUNT_LIMIT');
        const entry = { accountKey: randomUUID(), revision: randomUUID(), accountId: actor.id, login: actor.login, label, token, mode, renewal };
        await save([...entries, entry], beforeCommit && (() => beforeCommit(actor)));
        return metadata(entry);
      });
    },
    async reconnect(key: string, revision: string, token: string, beforeCommit?: BeforeCommit, mode?: GitHubMode, renewal?: GitHubRenewal) {
      const actor = await checkedActor(token);
      return serial(async () => {
        const entries = await load();
        const index = locate(entries, key, revision);
        const previous = entries[index];
        if (previous.accountId !== actor.id) fail('ACCOUNT_CHANGED');
        if (entries.some((entry, i) => i !== index && entry.token === token)) fail('ALREADY_LINKED');
        const entry = { ...previous, login: actor.login, token, renewal, revision: randomUUID(), mode: mode ?? previous.mode };
        entries[index] = entry;
        await save(entries, beforeCommit && (() => beforeCommit(actor)));
        return metadata(entry);
      });
    },
    disconnect: (key: string, revision: string) => serial(async () => {
      const entries = await load();
      entries.splice(locate(entries, key, revision), 1);
      await save(entries);
    }),
    resolveCredential: (key: string) => serial(async () => {
      const entries = await load();
      const entry = entries.find(item => item.accountKey === key);
      if (!entry) return undefined;
      // GitHub invalidates the old pair on refresh. Serialize rotation with reconnect and disconnect.
      if (entry.renewal && entry.renewal.expiresAt <= Date.now() + 60_000) {
        if (!options.refresh) return fail('UNAVAILABLE');
        const next = await options.refresh(entry.renewal);
        if (!tokenPattern.test(next.token) || next.renewal.clientId !== entry.renewal.clientId ||
            entries.some(other => other !== entry && other.token === next.token)) return fail('ACCOUNT_CHANGED');
        Object.assign(entry, next);
        await save(entries);
      }
      return { accountId: entry.accountId, label: entry.label, revision: entry.revision, token: entry.token, ...(entry.mode && { mode: entry.mode }) };
    }),
  };
}
