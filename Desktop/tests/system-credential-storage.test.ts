import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSystemCredentialStorage } from '../electron/system-credential-storage';
const storage = (backend: string, available = true) => ({ isEncryptionAvailable: () => available,
  getSelectedStorageBackend: () => backend as any, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() });
test('Linux rejects plaintext, absent, unknown and unavailable keyrings', () => {
  for (const backend of ['basic_text', 'unknown', 'new-unknown-backend', ''])
    assert.throws(() => assertSystemCredentialStorage(storage(backend), 'linux'), /keyring/);
  assert.throws(() => assertSystemCredentialStorage(storage('gnome_libsecret', false), 'linux'), /unavailable/);
  const { getSelectedStorageBackend, ...missing } = storage('gnome_libsecret');
  assert.throws(() => assertSystemCredentialStorage(missing, 'linux'), /keyring/);
});
test('Linux accepts supported system keyrings and other OS behavior is preserved', () => {
  for (const backend of ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']) assertSystemCredentialStorage(storage(backend), 'linux');
  for (const platform of ['win32', 'darwin'] as const) assertSystemCredentialStorage(storage(''), platform);
});
