import { once } from 'node:events';
import { chmod, lstat, mkdir, realpath } from 'node:fs/promises';
import { createConnection, createServer, type Socket } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { type Readable, type Writable } from 'node:stream';
import { sshRequestLimit } from '../src/ssh-workspace';
import { JsonLines } from './runtime';

const maxPending = 24;
const maxConnections = 16;

export async function privateProfile(input: string, create = false) {
  if (typeof process.getuid !== 'function' || !isAbsolute(input))
    throw new Error('SSH host needs a private absolute profile on Linux or macOS');
  if (create) await mkdir(input, { recursive: true, mode: 0o700 });
  const directory = await lstat(input);
  if (!directory.isDirectory() || directory.uid !== process.getuid() || (directory.mode & 0o077) !== 0)
    throw new Error('SSH host profile must belong to this user and have mode 0700');
  const profile = await realpath(input);
  // sockaddr_un has a small platform-specific pathname limit.
  if (Buffer.byteLength(socketPath(profile)) > 103) throw new Error('SSH host profile path is too long for its Unix socket');
  return profile;
}

export const socketPath = (profile: string) => join(profile, 'dfsc.sock');

export class HostSocketUnavailable extends Error {}

export async function connectHostSocket(profile: string) {
  const path = socketPath(profile);
  const info = await lstat(path).catch(() => undefined);
  if (typeof process.getuid !== 'function' || !info?.isSocket() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid())
    throw new HostSocketUnavailable('No private SSH host socket');
  const socket = createConnection(path);
  // Retain a listener for a peer closing between connect and relay wiring.
  socket.on('error', () => {});
  try { await once(socket, 'connect'); }
  catch (error) {
    if (['ENOENT', 'ECONNREFUSED', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? ''))
      throw new HostSocketUnavailable('SSH host socket is not accepting connections');
    throw error;
  }
  return socket;
}

export async function bridgeHostSocket(profile: string, input: Readable, output: Writable) {
  const socket = await connectHostSocket(profile);
  const closed = new Promise<void>(done => socket.once('close', () => done()));
  const relayError = () => socket.destroy();
  input.on('error', relayError);
  output.on('error', relayError);
  socket.pipe(output, { end: false });
  input.pipe(socket);
  try { await closed; }
  finally {
    input.unpipe(socket);
    input.pause();
    socket.unpipe(output);
    input.off('error', relayError);
    output.off('error', relayError);
  }
}

export async function listenHostSocket(profile: string, receive: (envelope: unknown, lifetime: AbortSignal) => Promise<unknown>, maxResponse: number) {
  const clients = new Set<Socket>();
  const server = createServer(socket => {
    socket.on('error', () => {});
    if (clients.size >= maxConnections) { socket.destroy(); return; }
    clients.add(socket);
    const lifetime = new AbortController();
    socket.once('close', () => { clients.delete(socket); lifetime.abort(); });
    let pending = 0;
    const decoder = new JsonLines(envelope => {
      if (pending >= maxPending) throw new Error('Too many simultaneous SSH host requests');
      pending++;
      void receive(envelope, lifetime.signal).then(response => {
        if (socket.destroyed || !socket.writable) return;
        const data = JSON.stringify(response) + '\n';
        if (Buffer.byteLength(data) > maxResponse || socket.writableLength > maxResponse) {
          socket.destroy();
          return;
        }
        socket.write(data);
      }).catch(() => socket.destroy()).finally(() => pending--);
    }, sshRequestLimit);
    socket.on('data', chunk => {
      try { decoder.push(chunk); } catch { socket.destroy(); }
    });
  });
  const path = socketPath(profile);
  server.listen({ path, readableAll: false, writableAll: false });
  try { await once(server, 'listening'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE')
      throw new Error('SSH host socket is in use; stop the original supervisor before replacing it');
    throw error;
  }
  try { await chmod(path, 0o600); }
  catch (error) { server.close(); throw error; }
  return {
    close() {
      for (const socket of clients) socket.destroy();
      return new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
    },
  };
}
