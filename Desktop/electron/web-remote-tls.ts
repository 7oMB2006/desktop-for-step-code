import { createPrivateKey, X509Certificate } from 'node:crypto';
import { createSecureContext } from 'node:tls';
import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isIP } from 'node:net';
import type { WebRemoteCertificate } from '../src/web-remote';

export interface WebRemoteTLS { cert: Buffer; key: Buffer }
export function inspectWebRemoteTLS(tls: WebRemoteTLS, identity?: string, now = Date.now()): WebRemoteCertificate {
  try {
    if (!tls.cert.length || tls.cert.length > 256 * 1024 || !tls.key.length || tls.key.length > 64 * 1024) throw new Error();
    const certificate = new X509Certificate(tls.cert), key = createPrivateKey(tls.key);
    const publicKey = certificate.publicKey;
    if (certificate.ca || certificate.keyUsage && !certificate.keyUsage.includes('1.3.6.1.5.5.7.3.1')
      || !certificate.checkPrivateKey(key) || !Number.isFinite(Date.parse(certificate.validFrom))
      || Date.parse(certificate.validFrom) > now || Date.parse(certificate.validTo) <= now
      || identity && !(isIP(identity) ? certificate.checkIP(identity)
        : certificate.checkHost(identity, { subject: 'never', wildcards: false }))) throw new Error();
    if (publicKey.asymmetricKeyType === 'rsa') {
      if ((publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new Error();
    } else if (publicKey.asymmetricKeyType !== 'ec'
      || !['prime256v1', 'secp384r1', 'secp521r1'].includes(publicKey.asymmetricKeyDetails?.namedCurve ?? '')) throw new Error();
    createSecureContext({ ...tls, minVersion: 'TLSv1.2' });
    return { fingerprint: certificate.fingerprint256, validUntil: new Date(certificate.validTo).toISOString() };
  } catch { throw new Error('web-remote:invalid-certificate'); }
}
export async function readWebRemoteTLSFile(path: string, limit: number) {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit) throw new Error('web-remote:invalid-certificate');
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (!length || length > limit) throw new Error('web-remote:invalid-certificate');
    return Buffer.from(buffer.subarray(0, length));
  } finally { await file.close(); }
}
export type WebRemoteAssets = Map<string, { type: string; body: Buffer }>;
const maxAssetCount = 192;
const maxAssetBytes = 12 * 1024 * 1024;

export async function webRemoteAssets(root: string): Promise<WebRemoteAssets> {
  const assets: WebRemoteAssets = new Map();
  const types: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8',
    css: 'text/css; charset=utf-8', svg: 'image/svg+xml', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf' };
  // The packaged workbench includes shared Markdown chunks and three KaTeX font formats.
  let remaining = maxAssetBytes;
  async function collect(directory: string, prefix: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!/^[\w.-]+$/.test(entry.name) || entry.name.startsWith('.')) continue;
      const path = join(directory, entry.name), url = `${prefix}/${entry.name}`;
      if (entry.isDirectory() && prefix === '') { await collect(path, url); continue; }
      const extension = entry.name.split('.').at(-1)!;
      if (!entry.isFile() || !Object.hasOwn(types, extension)) continue;
      if (assets.size >= maxAssetCount) throw new Error('web-remote:assets-unavailable');
      const file = await open(path, 'r');
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > remaining) throw new Error('web-remote:assets-unavailable');
        const body = Buffer.alloc(info.size);
        for (let offset = 0; offset < body.length;) {
          const { bytesRead } = await file.read(body, offset, body.length - offset, offset);
          if (!bytesRead) throw new Error('web-remote:assets-unavailable');
          offset += bytesRead;
        }
        remaining -= body.length;
        assets.set(url === '/index.html' ? '/' : url, { type: types[extension], body });
      } finally { await file.close(); }
    }
  }
  await collect(root, '');
  if (!assets.has('/')) throw new Error('web-remote:assets-unavailable');
  return assets;
}
