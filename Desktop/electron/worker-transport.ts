import { randomBytes, X509Certificate } from 'node:crypto';
import { connect, createServer, type TLSSocket } from 'node:tls';
import type { Socket } from 'node:net';

export interface WorkerIdentity { cert: string; key: string }

export async function createWorkerIdentity(role: 'host' | 'client'): Promise<WorkerIdentity> {
  await import('reflect-metadata');
  const { X509CertificateGenerator, BasicConstraintsExtension, SubjectAlternativeNameExtension,
    PemConverter, ExtendedKeyUsageExtension, ExtendedKeyUsage, KeyUsagesExtension, KeyUsageFlags } = await import('@peculiar/x509');
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
  const keys = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40;
  const now = Date.now();
  // Electron's TLS verifier needs an issuing CA, not a self-signed client
  // leaf in the trust store. Its signing key never leaves this function.
  const issuerKeys = await crypto.subtle.generateKey(algorithm, false, ['sign', 'verify']);
  const issuer = `CN=DFSC Worker issuer ${serial.toString('hex')}`;
  const authority = await X509CertificateGenerator.createSelfSigned({
    name: issuer, signingAlgorithm: algorithm, keys: issuerKeys, serialNumber: '01',
    notBefore: new Date(now - 60_000), notAfter: new Date(now + 90 * 86400_000),
    extensions: [new BasicConstraintsExtension(true, 0, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign, true)],
  });
  const certificate = await X509CertificateGenerator.create({
    subject: `CN=DFSC Worker ${role} ${serial.toString('hex')}`, signingAlgorithm: algorithm,
    publicKey: keys.publicKey, signingKey: issuerKeys.privateKey, issuer, serialNumber: serial.toString('hex'),
    notBefore: new Date(now - 60_000), notAfter: new Date(now + 90 * 86400_000),
    extensions: [
      new BasicConstraintsExtension(false, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
      new ExtendedKeyUsageExtension([role === 'host' ? ExtendedKeyUsage.serverAuth : ExtendedKeyUsage.clientAuth]),
      ...(role === 'host' ? [new SubjectAlternativeNameExtension([{ type: 'dns', value: 'dfsc.localhost' }])] : []),
    ],
  });
  return { cert: `${certificate.toString('pem')}\n${authority.toString('pem')}`,
    key: PemConverter.encode(await crypto.subtle.exportKey('pkcs8', keys.privateKey), 'PRIVATE KEY') };
}

function issuerCertificate(chain: string) {
  const certificates = chain.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/gu);
  if (certificates?.length !== 2 || !new X509Certificate(certificates[1]).ca) throw new Error('worker:invalid-binding');
  return certificates[1];
}

export function workerPipe(id: string) {
  if (process.platform !== 'win32' || !/^[a-f0-9]{32}$/u.test(id)) throw new Error('worker:invalid-endpoint');
  return `\\\\.\\pipe\\dfsc-workers-${id}`;
}

// Only public client certificates belong in the host trust list. Always check
// the exact leaf too, including on resumed TLS connections.
export async function listenWorkers(id: string, host: WorkerIdentity, clients: ReadonlyMap<string, string>,
  onClient: (caller: string, socket: TLSSocket) => void) {
  const path = workerPipe(id);
  const trust = new Map<string, string>();
  for (const [caller, cert] of clients) {
    const fingerprint = new X509Certificate(cert).fingerprint256;
    if (!caller || trust.has(fingerprint)) throw new Error('worker:invalid-binding');
    trust.set(fingerprint, caller);
  }
  if (!trust.size) throw new Error('worker:no-clients');
  const sockets = new Set<Socket>();
  const connected = new Map<TLSSocket, string>();
  const server = createServer({ key: host.key, cert: host.cert, ca: [...clients.values()].map(issuerCertificate), minVersion: 'TLSv1.3',
    requestCert: true, rejectUnauthorized: true, handshakeTimeout: 5000 }, socket => {
    socket.on('error', () => socket.destroy());
    const caller = trust.get(socket.getPeerCertificate().fingerprint256);
    if (!socket.authorized || !caller) return socket.destroy();
    connected.set(socket, caller);
    socket.once('close', () => connected.delete(socket));
    onClient(caller, socket);
  });
  server.maxConnections = 32;
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => { server.off('error', reject); resolve(); });
  });
  return {
    revoke(caller: string) {
      for (const [key, name] of trust) if (name === caller) trust.delete(key);
      for (const [socket, name] of connected) if (name === caller) socket.destroy();
    },
    close() {
      trust.clear();
      return new Promise<void>(resolve => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      });
    },
  };
}

export function connectWorker(id: string, hostCert: string, client: WorkerIdentity): Promise<TLSSocket> {
  const expected = new X509Certificate(hostCert).fingerprint256;
  const path = workerPipe(id);
  return new Promise((resolve, reject) => {
    const socket = connect({ path, key: client.key, cert: client.cert, ca: [issuerCertificate(hostCert)], servername: 'dfsc.localhost',
      minVersion: 'TLSv1.3', rejectUnauthorized: true });
    const timer = setTimeout(() => socket.destroy(), 5000);
    const fail = (reason?: unknown) => {
      clearTimeout(timer);
      const missing = reason instanceof Error && 'code' in reason && reason.code === 'ENOENT';
      reject(new Error(missing ? 'worker:offline' : 'worker:connection-failed'));
    };
    socket.once('error', fail);
    socket.once('close', fail);
    socket.once('secureConnect', () => {
      if (!socket.authorized || socket.getPeerCertificate().fingerprint256 !== expected) return socket.destroy();
      clearTimeout(timer);
      socket.off('close', fail);
      resolve(socket);
    });
  });
}
