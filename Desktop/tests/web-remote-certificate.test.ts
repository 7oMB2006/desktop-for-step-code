import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes, X509Certificate } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';
import { WebRemoteCertificateStore } from '../electron/web-remote-certificate';
import { inspectWebRemoteTLS, type WebRemoteTLS } from '../electron/web-remote-tls';

const address = '192.168.73.2';
const recordName = 'android-lan-certificate.v1.enc';

async function profile(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'dfsc-android-certificate-'));
  t.after(() => removeTestProfile(root));
  return root;
}

// Stand-in for Electron's user-bound encryption. Real Windows protection is
// exercised through Electron, including relaunch with the same profile.
function protection() {
  const key = randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret' as const,
    encryptString(value: string) {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    },
    decryptString(value: Buffer) {
      const cipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
      cipher.setAuthTag(value.subarray(-16));
      return Buffer.concat([cipher.update(value.subarray(12, -16)), cipher.final()]).toString('utf8');
    },
  };
}
const leaf = (tls: WebRemoteTLS) => new X509Certificate(tls.cert);

test('a fresh profile generates one protected server leaf on demand and reuses it across starts', async t => {
  const root = await profile(t), storage = protection();
  const store = new WebRemoteCertificateStore(root, storage);
  assert.deepEqual(await readdir(root), []);
  const [first, concurrent] = await Promise.all([store.forAddress(address), store.forAddress(address)]);
  const x509 = leaf(first), metadata = inspectWebRemoteTLS(first, address);
  assert.equal(x509.ca, false);
  assert.equal(x509.verify(x509.publicKey), true);
  assert.equal(x509.subjectAltName, `IP Address:${address}`);
  assert.equal(x509.checkIP('192.168.73.9'), undefined);
  assert.deepEqual(x509.keyUsage, ['1.3.6.1.5.5.7.3.1']);
  assert.deepEqual(await readdir(root), [recordName]);
  const saved = await readFile(join(root, recordName));
  assert.equal(saved.includes('PRIVATE KEY'), false);
  assert.ok(storage.decryptString(saved).includes('PRIVATE KEY'));
  assert.equal(leaf(concurrent).fingerprint256, metadata.fingerprint);
  assert.equal(leaf(await new WebRemoteCertificateStore(root, storage).forAddress(address)).fingerprint256, metadata.fingerprint);
  assert.deepEqual(await readFile(join(root, recordName)), saved, 'A reusable identity must not be rewritten');
  const other = await profile(t);
  assert.notEqual(leaf(await new WebRemoteCertificateStore(other, storage).forAddress(address)).fingerprint256, metadata.fingerprint);
});

test('new IP and near-expiry generate new leaves; an old pin never matches the replacement', async t => {
  const root = await profile(t), storage = protection();
  let now = Date.now();
  const store = new WebRemoteCertificateStore(root, storage, () => now);
  const original = leaf(await store.forAddress(address));
  const replacementAddress = '10.64.0.2';
  const moved = leaf(await store.forAddress(replacementAddress));
  assert.notEqual(moved.fingerprint256, original.fingerprint256);
  assert.equal(moved.checkIP(address), undefined);
  assert.equal(moved.checkIP(replacementAddress), replacementAddress);
  now = Date.parse(moved.validTo) - 23 * 60 * 60 * 1000;
  const renewed = leaf(await store.forAddress(replacementAddress));
  assert.notEqual(renewed.fingerprint256, moved.fingerprint256);
  assert.equal(renewed.checkIP(replacementAddress), replacementAddress);
  assert.ok(Date.parse(renewed.validTo) > Date.parse(moved.validTo));
  now = Date.parse(renewed.validTo) + 60_000;
  assert.notEqual(leaf(await store.forAddress(replacementAddress)).fingerprint256, renewed.fingerprint256);
});

test('corrupt and unreadable ciphertext can be replaced, never by trusting the old file contents', async t => {
  const root = await profile(t), storage = protection();
  const file = join(root, recordName), store = new WebRemoteCertificateStore(root, storage);
  const first = leaf(await store.forAddress(address)).fingerprint256;
  await writeFile(file, Buffer.alloc(17 * 1024));
  const next = leaf(await store.forAddress(address)).fingerprint256;
  assert.notEqual(next, first);
  await writeFile(file, Buffer.from('not authenticated'));
  const recovered = leaf(await store.forAddress(address)).fingerprint256;
  assert.notEqual(recovered, next);
  await writeFile(file, storage.encryptString('{"cert":"invalid","key":"invalid"}'));
  assert.notEqual(leaf(await store.forAddress(address)).fingerprint256, recovered);
  assert.deepEqual(await readdir(root), [recordName]);
});

test('invalid network, unavailable protection and failed writes never return an unsaved private key', async t => {
  const root = await profile(t), storage = protection();
  const store = new WebRemoteCertificateStore(root, { ...storage, isEncryptionAvailable: () => false });
  await assert.rejects(store.forAddress('127.0.0.1'), /network-unavailable/);
  await assert.rejects(store.forAddress(address), /certificate-protection-unavailable/);
  assert.deepEqual(await readdir(root), []);
  const failedEncryption = new WebRemoteCertificateStore(root, { ...storage, encryptString: () => { throw new Error('locked'); } });
  await assert.rejects(failedEncryption.forAddress(address), /certificate-protection-unavailable/);
  assert.deepEqual(await readdir(root), []);
  await mkdir(join(root, recordName));
  await assert.rejects(new WebRemoteCertificateStore(root, storage).forAddress(address), /certificate-storage-failed/);
  assert.deepEqual(await readdir(root), [recordName]);
});
