import { randomBytes, randomUUID } from 'node:crypto';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { safeStorage } from 'electron';
import { privateIPv4 } from './web-remote-network';
import { inspectWebRemoteTLS, readWebRemoteTLSFile, type WebRemoteTLS } from './web-remote-tls';

const day = 24 * 60 * 60 * 1000;
const protectionError = 'web-remote:certificate-protection-unavailable';
const storageError = 'web-remote:certificate-storage-failed';
type Protection = Pick<typeof safeStorage, 'isEncryptionAvailable' | 'getSelectedStorageBackend' | 'encryptString' | 'decryptString'>;

async function createCertificate(address: string, now: number): Promise<WebRemoteTLS> {
  try {
    await import('reflect-metadata');
    const { X509CertificateGenerator, BasicConstraintsExtension, SubjectAlternativeNameExtension, PemConverter,
      ExtendedKeyUsageExtension, ExtendedKeyUsage, KeyUsagesExtension, KeyUsageFlags } = await import('@peculiar/x509');
    const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
    const keys = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
    const serial = randomBytes(16);
    serial[0] = (serial[0] & 0x7f) | 0x40;
    const leaf = await X509CertificateGenerator.createSelfSigned({
      name: 'CN=DFSC Android LAN', keys, signingAlgorithm: algorithm, serialNumber: serial.toString('hex'),
      notBefore: new Date(now - 5 * 60_000), notAfter: new Date(now + 90 * day),
      extensions: [
        new BasicConstraintsExtension(false, undefined, true),
        new SubjectAlternativeNameExtension([{ type: 'ip', value: address }]),
        new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
        new ExtendedKeyUsageExtension([ExtendedKeyUsage.serverAuth]),
      ],
    });
    const tls = { cert: Buffer.from(leaf.toString('pem')),
      key: Buffer.from(PemConverter.encode(await crypto.subtle.exportKey('pkcs8', keys.privateKey), 'PRIVATE KEY')) };
    inspectWebRemoteTLS(tls, address, now);
    return tls;
  } catch { throw new Error('web-remote:certificate-generation-failed'); }
}

function reusableCertificate(value: string, address: string, now: number) {
  try {
    const stored: unknown = JSON.parse(value);
    if (!stored || typeof stored !== 'object' || !('cert' in stored) || typeof stored.cert !== 'string'
      || !('key' in stored) || typeof stored.key !== 'string') return;
    const tls = { cert: Buffer.from(stored.cert), key: Buffer.from(stored.key) };
    if (Date.parse(inspectWebRemoteTLS(tls, address, now).validUntil) > now + day) return tls;
  } catch { /* Replace an unusable app-generated pair on explicit enable. */ }
}

export class WebRemoteCertificateStore {
  private readonly path: string;
  private pending = Promise.resolve();
  constructor(profile: string, private storage: Protection, private now = Date.now) {
    this.path = join(profile, 'android-lan-certificate.v1.enc');
  }

  forAddress(address: string): Promise<WebRemoteTLS> {
    const result = this.pending.then(() => this.loadOrCreate(address));
    this.pending = result.then(() => {}, () => {});
    return result;
  }

  private async loadOrCreate(address: string) {
    if (!privateIPv4(address)) throw new Error('web-remote:network-unavailable');
    try {
      if (!this.storage.isEncryptionAvailable()
        || process.platform === 'linux' && ['basic_text', 'unknown'].includes(this.storage.getSelectedStorageBackend()))
        throw new Error();
    } catch { throw new Error(protectionError); }
    let encrypted: Buffer | undefined;
    try { encrypted = await readWebRemoteTLSFile(this.path, 16 * 1024); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT'
        && !(error instanceof Error && error.message === 'web-remote:invalid-certificate')) throw new Error(storageError);
    }
    if (encrypted) {
      let decrypted: string | undefined;
      try { decrypted = this.storage.decryptString(encrypted); }
      catch { /* The generated identity may be corrupt or from another machine. */ }
      const tls = decrypted !== undefined && reusableCertificate(decrypted, address, this.now());
      if (tls) return tls;
    }
    const tls = await createCertificate(address, this.now());
    await this.save(tls);
    return tls;
  }

  private async save(tls: WebRemoteTLS) {
    let encrypted: Buffer;
    try {
      encrypted = this.storage.encryptString(JSON.stringify({ cert: tls.cert.toString(), key: tls.key.toString() }));
      if (!encrypted.length || encrypted.length > 16 * 1024) throw new Error();
    } catch { throw new Error(protectionError); }
    const temp = `${this.path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, encrypted, { flag: 'wx', mode: 0o600, flush: true });
      await rename(temp, this.path);
    } catch {
      await unlink(temp).catch(() => {});
      throw new Error(storageError);
    }
  }
}
