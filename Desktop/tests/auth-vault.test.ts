import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuthVault, CredentialStorageUnavailableError } from '../electron/auth-vault';
import { PLUGIN_HOST_ACCOUNT_FIELD, withPluginHostAccount } from '../electron/plugin-host-account';

// Plain node has no Electron safeStorage backend; a deterministic byte-wise
// stand-in keeps the ciphertext free of any readable credential text. These
// cases cover vault conflict and migration policy, while the real DPAPI round
// trip is exercised by scripts/verify-auth-vault.mjs.
const MASK = 0x5a;
const mask = (buffer: Buffer) => {
  const bytes = Buffer.from(buffer);
  for (let index = 0; index < bytes.length; index++) bytes[index] ^= MASK;
  return bytes;
};
const safeStorageMock = {
  isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret' as const,
  encryptString: (plain: string) => mask(Buffer.from(plain, 'utf8')),
  decryptString: (buffer: Buffer) => mask(buffer).toString('utf8'),
};
const vault = (root: string) => new AuthVault(root, safeStorageMock);

const marker = 'fixture-only-vault-key';
const credentials = { step: { type: 'oauth', access: marker, refresh: 'fixture', expires: Number.MAX_SAFE_INTEGER, profile: 'platform_cn' } };

test('dpapi credentials with an empty plaintext store keep the vault and drop the plaintext', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-empty-plain-'));
  await writeFile(join(root, 'auth.dpapi'), safeStorageMock.encryptString(JSON.stringify(credentials)));
  await writeFile(join(root, 'auth.json'), JSON.stringify({}));
  const data = await vault(root).load();
  assert.deepEqual(data, credentials);
  await assert.rejects(readFile(join(root, 'auth.json')), { code: 'ENOENT' }, 'the leftover plaintext must be removed');
  assert.equal((await readFile(join(root, 'auth.dpapi'))).toString('utf8').includes(marker), false, 'the vault stays encrypted');
});

test('dpapi credentials with different real plaintext credentials still fail closed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-conflict-'));
  await vault(root).save(withPluginHostAccount(credentials));
  await writeFile(join(root, 'auth.json'), JSON.stringify({ step: { type: 'oauth', access: 'fixture-only-other-key' } }));
  await assert.rejects(vault(root).load(), /Conflicting desktop credential files/);
});

test('equivalent reordered plaintext preserves the encrypted vault and its private Broker binding', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-reordered-'));
  const bound = withPluginHostAccount(credentials);
  const encrypted = safeStorageMock.encryptString(JSON.stringify(bound));
  await writeFile(join(root, 'auth.dpapi'), encrypted);
  await writeFile(join(root, 'auth.json'), JSON.stringify({
    step: { profile: 'platform_cn', expires: Number.MAX_SAFE_INTEGER, refresh: 'fixture', access: marker, type: 'oauth' },
  }));
  assert.deepEqual(await vault(root).load(), bound);
  assert.deepEqual(await readFile(join(root, 'auth.dpapi')), encrypted, 'the encrypted vault must not be rewritten');
  await assert.rejects(readFile(join(root, 'auth.json')), { code: 'ENOENT' });
});

test('plaintext credentials without a vault migrate into the vault and drop the plaintext', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-migrate-'));
  await writeFile(join(root, 'auth.json'), JSON.stringify(credentials));
  const data = await vault(root).load();
  assert.deepEqual(data, credentials);
  await assert.rejects(readFile(join(root, 'auth.json')), { code: 'ENOENT' }, 'the plaintext is removed after migration');
  const stored = safeStorageMock.decryptString(await readFile(join(root, 'auth.dpapi')));
  assert.deepEqual(JSON.parse(stored), credentials, 'the vault holds the same credentials');
});

test('legacy plaintext cannot mint or replace a private Broker binding', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-private-binding-'));
  const path = join(root, 'auth.json');
  const forged = withPluginHostAccount(credentials);
  await writeFile(path, JSON.stringify(forged));
  assert.deepEqual(await vault(root).load(), credentials);
  assert.deepEqual(await vault(root).load(), credentials, 'the forged binding was not encrypted');

  const bound = withPluginHostAccount(credentials);
  assert.notDeepEqual(bound[PLUGIN_HOST_ACCOUNT_FIELD], forged[PLUGIN_HOST_ACCOUNT_FIELD]);
  await vault(root).save(bound);
  await writeFile(path, JSON.stringify(forged));
  assert.deepEqual(await vault(root).load(), bound);
  assert.deepEqual(await vault(root).load(), bound, 'the encrypted binding was not replaced');
  await assert.rejects(readFile(path), { code: 'ENOENT' });
});

test('no vault and no plaintext returns an empty store', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-empty-'));
  assert.deepEqual(await vault(root).load(), {});
});

test('a whitespace-only plaintext file counts as an empty store', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-blank-'));
  await writeFile(join(root, 'auth.dpapi'), safeStorageMock.encryptString(JSON.stringify(credentials)));
  await writeFile(join(root, 'auth.json'), '\n  \n');
  const data = await vault(root).load();
  assert.deepEqual(data, credentials);
  await assert.rejects(readFile(join(root, 'auth.json')), { code: 'ENOENT' }, 'the blank plaintext is removed');
});

const blockedLinuxStorage = {
  ...safeStorageMock,
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'basic_text' as const,
  encryptString: () => { throw new Error('Must not use plaintext fallback'); },
  decryptString: () => { throw new Error('Must not use plaintext fallback'); },
};

test('Linux startup permits an explicitly empty vault without accessing the backend or touching the files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-linux-empty-'));
  try {
    const vault = new AuthVault(root, {
      ...blockedLinuxStorage,
      isEncryptionAvailable: () => { throw new Error('Startup must not query the keyring'); },
    }, 'linux');
    assert.deepEqual(await vault.load({ allowEmptyWithoutKeyring: true }), {});
    await writeFile(join(root, 'auth.json'), '  {}\n');
    await writeFile(join(root, 'legacy-auth.json'), '{}');
    assert.deepEqual(await vault.load({ allowEmptyWithoutKeyring: true }), {});
    assert.deepEqual((await readdir(root)).sort(), ['auth.json', 'legacy-auth.json']);
    assert.equal(await readFile(join(root, 'auth.json'), 'utf8'), '  {}\n');
    await assert.rejects(vault.load(), /Startup must not query the keyring/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Linux startup exception cannot hide saved, malformed or ambiguous credential entries', async () => {
  const fixtures = [
    { name: 'auth.dpapi', content: '' },
    { name: 'auth.json', content: JSON.stringify(credentials) },
    { name: 'auth.json', content: JSON.stringify({ [PLUGIN_HOST_ACCOUNT_FIELD]: 'unexpected-private-state' }) },
    { name: 'auth.json', content: '{broken' },
    { name: 'auth.json', content: ' '.repeat(65537) },
    { name: 'legacy-auth.json', content: JSON.stringify(credentials) },
  ];
  for (const { name, content } of fixtures) {
    const root = await mkdtemp(join(tmpdir(), 'auth-vault-linux-ambiguous-'));
    try {
      await writeFile(join(root, name), content);
      const vault = new AuthVault(root, blockedLinuxStorage, 'linux');
      await assert.rejects(vault.load({ allowEmptyWithoutKeyring: true }), CredentialStorageUnavailableError);
      assert.equal(await readFile(join(root, name), 'utf8'), content);
      await assert.rejects(vault.save(credentials), CredentialStorageUnavailableError);
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});

test('Linux startup exception rejects linked credentials without following the link', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-linux-link-'));
  try {
    const target = join(root, 'target');
    await writeFile(target, '{}');
    await symlink(target, join(root, 'auth.json'));
    const vault = new AuthVault(root, blockedLinuxStorage, 'linux');
    await assert.rejects(vault.load({ allowEmptyWithoutKeyring: true }), CredentialStorageUnavailableError);
    assert.equal(await readFile(target, 'utf8'), '{}');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Linux can explicitly remove the last credential while locked but cannot rewrite the vault', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-linux-clear-'));
  try {
    await new AuthVault(root, safeStorageMock, 'linux').save(credentials);
    const locked = new AuthVault(root, blockedLinuxStorage, 'linux');
    await assert.rejects(locked.save(credentials), CredentialStorageUnavailableError);
    await assert.rejects(locked.load({ allowEmptyWithoutKeyring: true }), CredentialStorageUnavailableError);
    await locked.save({});
    assert.deepEqual(await readdir(root), []);
    assert.deepEqual(await locked.load({ allowEmptyWithoutKeyring: true }), {});
  } finally { await rm(root, { recursive: true, force: true }); }
});
