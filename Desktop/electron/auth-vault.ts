import { assertSystemCredentialStorage, CredentialStorageUnavailableError, type SystemCredentialStorage } from './system-credential-storage';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { PLUGIN_HOST_ACCOUNT_FIELD } from './plugin-host-account';
import { WEB_SEARCH_FIELD } from './web-search-config';

export { CredentialStorageUnavailableError } from './system-credential-storage';

type AuthData = Record<string, unknown>;
type SafeStorageLike = SystemCredentialStorage;

async function optionalFile(path: string): Promise<Buffer | undefined> {
  try { return await readFile(path); }
  catch (error: any) { if (error.code === 'ENOENT') return undefined; throw error; }
}

function parseAuth(value: string): AuthData {
  const data = JSON.parse(value);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid desktop credentials');
  return data;
}

// A store counts as empty when no key holds a real value: {}, null values,
// blank strings, whitespace-only files and nested empty objects/arrays all
// qualify. This is what a failed child process leaves behind, and it must
// never be mistaken for a second credential set.
function isEmptyAuthValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.every(isEmptyAuthValue);
  if (typeof value === 'object') return Object.values(value as Record<string, unknown>).every(isEmptyAuthValue);
  return false;
}
function isEmptyAuthData(data: AuthData): boolean {
  return Object.values(data).every(isEmptyAuthValue);
}
function legacyCredentials(data: AuthData): AuthData {
  const { [PLUGIN_HOST_ACCOUNT_FIELD]: _, [WEB_SEARCH_FIELD]: _webSearch, ...credentials } = data;
  return credentials;
}

async function optionalAuthData(path: string): Promise<{ data: AuthData; empty: boolean } | undefined> {
  return parseOptionalAuthData(await optionalFile(path));
}

function parseOptionalAuthData(raw: Buffer | undefined, stripPrivate = true): { data: AuthData; empty: boolean } | undefined {
  if (!raw) return undefined;
  const text = raw.toString('utf8');
  if (text.trim().length === 0) return { data: {}, empty: true };
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch { throw new Error('Invalid desktop credentials'); }
  if (parsed === null) return { data: {}, empty: true };
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid desktop credentials');
  const data = stripPrivate ? legacyCredentials(parsed as AuthData) : parsed as AuthData;
  return { data, empty: isEmptyAuthData(data) };
}

export class AuthVault {
  private readonly path: string;
  private readonly legacyPath: string;
  private readonly retiredPath: string;
  private readonly storage?: SafeStorageLike;

  // The optional storage parameter keeps the vault unit-testable outside
  // Electron; production always passes Electron safeStorage resolved here.
  constructor(root: string, storage?: SafeStorageLike, private readonly platform: NodeJS.Platform = process.platform) {
    this.path = join(root, 'auth.dpapi');
    this.legacyPath = join(root, 'auth.json');
    this.retiredPath = join(root, 'legacy-auth.json');
    this.storage = storage;
  }

  private async backend(): Promise<SafeStorageLike | undefined> {
    if (this.storage) return this.storage;
    const electron = await import('electron');
    const safeStorage = (electron as { safeStorage?: SafeStorageLike }).safeStorage;
    return safeStorage;
  }

  private async secureBackend(): Promise<SafeStorageLike> {
    const storage = await this.backend();
    assertSystemCredentialStorage(storage, this.platform);
    return storage;
  }

  // Explicitly requested by the user. The native keyring may show an unlock
  // dialog, so neither startup of an empty profile nor status polling calls this.
  async availability(): Promise<boolean> {
    try { await this.assertAvailable(); return true; }
    catch { return false; }
  }

  async assertAvailable(): Promise<void> {
    await this.secureBackend();
  }

  private async entryExists(path: string): Promise<boolean> {
    try { await lstat(path); return true; }
    catch (error: any) { if (error.code === 'ENOENT') return false; throw error; }
  }

  private async emptyPlaintext(path: string, test: (bytes: Buffer) => boolean): Promise<boolean> {
    // Only inspect bounded, regular files. Linked, malformed or ambiguous
    // entries never qualify for Linux's read-only startup exception.
    try {
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > 64 * 1024) return false;
        const bytes = Buffer.alloc(info.size + 1);
        const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
        return bytesRead === info.size && test(bytes.subarray(0, bytesRead));
      } finally { await file.close(); }
    } catch (error: any) { return error.code === 'ENOENT'; }
  }

  async load({ allowEmptyWithoutKeyring = false }: { allowEmptyWithoutKeyring?: boolean } = {}): Promise<AuthData> {
    if (this.platform === 'linux' && allowEmptyWithoutKeyring && !await this.entryExists(this.path)
      && await this.emptyPlaintext(this.retiredPath, bytes => Object.keys(parseAuth(bytes.toString('utf8'))).length === 0)
      && await this.emptyPlaintext(this.legacyPath, bytes => parseOptionalAuthData(bytes, false)?.empty === true)) {
      return {};
    }
    const safeStorage = await this.secureBackend();
    const retired = await optionalFile(this.retiredPath);
    if (retired) {
      if (Object.keys(parseAuth(retired.toString('utf8'))).length !== 0) {
        throw new Error('Legacy desktop credentials require migration before launch');
      }
      await unlink(this.retiredPath);
    }
    const encrypted = await optionalFile(this.path);
    const legacy = await optionalAuthData(this.legacyPath);
    if (encrypted) {
      let data: AuthData;
      try { data = parseAuth(safeStorage.decryptString(encrypted)); }
      catch { throw new Error('Could not unlock saved desktop credentials'); }
      if (legacy) {
        // An empty plaintext store is leftover damage from a failed child
        // process, not a competing credential set: remove it and keep the
        // vault. Real plaintext credentials that disagree with the vault
        // still fail closed.
        // Broker identity belongs only to the encrypted vault.
        if (!legacy.empty && !isDeepStrictEqual(legacy.data, legacyCredentials(data))) {
          throw new Error('Conflicting desktop credential files; migration requires manual review');
        }
        await unlink(this.legacyPath);
      }
      return data;
    }
    if (!legacy) return {};
    const data = legacy.data;
    await this.save(data);
    await unlink(this.legacyPath);
    return data;
  }

  async save(data: AuthData): Promise<void> {
    // An explicit removal of the last credential does not open the vault.
    // Keeping an encrypted empty file would require a keyring on next launch.
    if (this.platform === 'linux' && isEmptyAuthData(data)) {
      try { await unlink(this.path); }
      catch (error: any) { if (error.code !== 'ENOENT') throw error; }
      return;
    }
    const safeStorage = await this.secureBackend();
    const encrypted = safeStorage.encryptString(JSON.stringify(data));
    const temp = `${this.path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, encrypted, { flag: 'wx', mode: 0o600 });
      await rename(temp, this.path);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }
}
