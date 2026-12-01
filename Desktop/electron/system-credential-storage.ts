import type { safeStorage } from 'electron';
export type SystemCredentialStorage = Pick<typeof safeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'>
  & Partial<Pick<typeof safeStorage, 'getSelectedStorageBackend'>>;

export function assertSystemCredentialStorage(storage: SystemCredentialStorage | undefined, platform = process.platform) {
  if (!storage?.isEncryptionAvailable()) throw new Error('System credential protection is unavailable');
  // basic_text uses a hardcoded password, not a system keyring. Fail closed,
  // including unknown future backends, before reading/migrating/writing secrets.
  if (platform === 'linux' && !['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(storage.getSelectedStorageBackend?.() ?? ''))
    throw new Error('System credential protection requires an available Linux system keyring');
}
