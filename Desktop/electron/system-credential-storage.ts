import type { safeStorage } from 'electron';
export type SystemCredentialStorage = Pick<typeof safeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'>
  & Partial<Pick<typeof safeStorage, 'getSelectedStorageBackend'>>;

export class CredentialStorageUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CredentialStorageUnavailableError';
  }
}

export function assertSystemCredentialStorage(storage: SystemCredentialStorage | undefined, platform = process.platform): asserts storage is SystemCredentialStorage {
  if (!storage?.isEncryptionAvailable()) throw new CredentialStorageUnavailableError('System credential protection is unavailable');
  // basic_text uses a hardcoded password, not a system keyring. Fail closed,
  // including unknown future backends, before reading/migrating/writing secrets.
  if (platform === 'linux' && !['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(storage.getSelectedStorageBackend?.() ?? ''))
    throw new CredentialStorageUnavailableError('System credential protection requires an available Linux system keyring');
}
