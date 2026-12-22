import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { GitLabConnection } from '../src/gitlab-contract';
import { fail, gitlabId, GitLabError, gitlabOrigin, gitlabText, gitlabToken } from './gitlab-rest';

export type GitLabStorage = {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
};
export type GitLabCredential = GitLabConnection & { token: string };
export interface GitLabState {
  enabled: boolean;
  accounts: GitLabCredential[];
  selections: { key: string; account: string }[];
  unresolved: string[];
}
const maxBytes = 192 * 1024;
export const gitlabUuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(value);
export const gitlabLabel = (value: unknown): value is string => typeof value === 'string'
  && value.length <= 80 && !/[\u0000-\u001f\u007f]/u.test(value) && gitlabText(value) === value;
export const gitlabLogin = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$/u.test(value);
export const gitlabDigest = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
export function publicAccount({ id, revision, origin, accountId, login, label }: GitLabCredential): GitLabConnection {
  return { id, revision, origin, accountId, login, label };
}
function parse(text: string): GitLabState {
  const state: GitLabState = JSON.parse(text);
  if (!state || typeof state.enabled !== 'boolean' || !Array.isArray(state.accounts) || state.accounts.length > 20
    || !Array.isArray(state.selections) || state.selections.length > 128
    || !Array.isArray(state.unresolved) || state.unresolved.length > 128 || state.unresolved.some(value => !gitlabDigest(value))
    || state.accounts.some(account => !account || !gitlabUuid(account.id) || !gitlabUuid(account.revision)
      || !gitlabId(account.accountId) || !gitlabLogin(account.login) || !gitlabLabel(account.label)
      || !gitlabToken(account.token) || typeof account.origin !== 'string' || gitlabOrigin(account.origin) !== account.origin)
    || state.selections.some(row => !row || !gitlabUuid(row.account) || typeof row.key !== 'string' || row.key.length > 2500)
    || new Set(state.accounts.map(row => row.id)).size !== state.accounts.length
    || new Set(state.selections.map(row => row.key)).size !== state.selections.length) return fail('UNAVAILABLE');
  return state;
}
export function createGitLabVault(directory: string, storage: GitLabStorage) {
  const filename = join(directory, 'gitlab-state-v1.enc');
  let tail = Promise.resolve();
  let generation = 0;
  function serial<T>(action: () => Promise<T>) {
    const result = tail.then(action);
    tail = result.then(() => undefined, () => undefined);
    return result;
  }
  async function read() {
    try {
      if (!storage.isEncryptionAvailable()) return fail('UNAVAILABLE');
      let stat;
      try { stat = await lstat(filename); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { enabled: false, accounts: [], selections: [], unresolved: [] };
        throw error;
      }
      if (!(await lstat(directory)).isDirectory() || !stat.isFile() || !stat.size || stat.size > maxBytes) return fail('UNAVAILABLE');
      const encrypted = await readFile(filename);
      if (encrypted.length > maxBytes) return fail('UNAVAILABLE');
      return parse(storage.decryptString(encrypted));
    } catch { return fail('UNAVAILABLE'); }
  }
  async function write(state: GitLabState, guard: () => void, configChange: boolean) {
    let temporary: string | undefined;
    try {
      if (!storage.isEncryptionAvailable()) return fail('UNAVAILABLE');
      const payload = JSON.stringify(state);
      parse(payload);
      const encrypted = storage.encryptString(payload);
      if (!encrypted.length || encrypted.length > maxBytes) return fail('UNAVAILABLE');
      await mkdir(directory, { recursive: true, mode: 0o700 });
      if (!(await lstat(directory)).isDirectory()) return fail('UNAVAILABLE');
      const candidate = join(directory, `.gitlab-${randomUUID()}.tmp`);
      const out = await open(candidate, 'wx', 0o600);
      temporary = candidate;
      try { await out.writeFile(encrypted); await out.sync(); }
      finally { await out.close(); }
      guard();
      // Invalidate pending network operations as soon as a state change is committed.
      if (configChange) generation++;
      await rename(candidate, filename);
      temporary = undefined;
    } catch (error) { if (error instanceof GitLabError) throw error; return fail('UNAVAILABLE'); }
    finally { if (temporary) await unlink(temporary).catch(() => undefined); }
  }
  return {
    generation: () => generation,
    read: () => serial(async () => ({ state: await read(), generation })),
    update: <T>(change: (state: GitLabState) => T, guard: () => void, configChange = true) => serial(async () => {
      const state = await read();
      const result = change(state);
      await write(state, guard, configChange);
      return result;
    }),
  };
}
