import type { TLSSocket } from 'node:tls';
import { parseWorkerOperation, workerProtocol, type WorkerOperation } from './worker-protocol';
import { connectWorker, listenWorkers, type WorkerIdentity } from './worker-transport';

const requestLimit = 128 * 1024;
const responseLimit = 256 * 1024;
const error = (code: string) => new Error(`worker:${code}`);
const publicErrors = new Set(['invalid-input', 'partial-result', 'unsupported-method', 'unsupported-version', 'control-command', 'isolation-unavailable',
  'unavailable', 'scope', 'busy', 'key-conflict', 'unconfirmed', 'stale', 'expired', 'limit', 'revoked', 'unsupported',
  'authorization-changed', 'session-changed', 'inspect-required', 'image-unsupported', 'attachment-unavailable']);

function encode(value: unknown, limit: number) {
  const frame = Buffer.from(JSON.stringify(value) + '\n');
  if (frame.length > limit) throw error('limit');
  return frame;
}

// One operation per authenticated stream. Do not buffer unbounded input or
// assume a close before the reply means the operation was not applied.
async function readFrame(socket: TLSSocket, limit: number) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const data of socket.iterator({ destroyOnReturn: false })) {
    const chunk: Buffer = data;
    size += chunk.length;
    if (size > limit) throw error('limit');
    parts.push(chunk);
    const end = chunk.indexOf(10);
    if (end === -1) continue;
    if (end !== chunk.length - 1) throw error('invalid-input');
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, size))) as unknown;
    } catch { throw error('invalid-input'); }
  }
  throw error('unconfirmed');
}

export interface WorkerConnection {
  readonly background?: boolean;
  readonly endpoint: string;
  readonly hostCert: string;
  readonly identity: WorkerIdentity;
}
export type WorkerHandler = (caller: string, operation: WorkerOperation, signal: AbortSignal) => Promise<unknown>;

export function serveWorkerChannel(endpoint: string, host: WorkerIdentity, clients: ReadonlyMap<string, string>,
  handle: WorkerHandler) {
  return listenWorkers(endpoint, host, clients, (caller, socket) => {
    const controller = new AbortController();
    const timer = setTimeout(() => socket.destroy(), 30_000);
    socket.once('close', () => { clearTimeout(timer); controller.abort(); });
    void readFrame(socket, requestLimit).then(async frame => {
      if (controller.signal.aborted || socket.destroyed) return;
      const result = await handle(caller, parseWorkerOperation(frame), controller.signal);
      if (!controller.signal.aborted) socket.end(encode({ protocol: workerProtocol, ok: true, result }, responseLimit));
    }).catch(reason => {
      const code = reason instanceof Error && reason.message.startsWith('worker:') ? reason.message.slice(7) : '';
      if (!socket.destroyed) socket.end(encode({ protocol: workerProtocol, ok: false,
        error: publicErrors.has(code) ? code : 'unconfirmed' }, responseLimit));
    });
  });
}

export async function requestWorker(connection: WorkerConnection, operation: WorkerOperation, signal?: AbortSignal) {
  if (signal?.aborted) throw error('unconfirmed');
  const { method, ...params } = operation;
  const frame = encode({ protocol: workerProtocol, method, params }, requestLimit);
  const socket = await connectWorker(connection.endpoint, connection.hostCert, connection.identity);
  const timer = setTimeout(() => socket.destroy(), 31000);
  const abort = () => socket.destroy();
  try {
    if (signal?.aborted) throw error('unconfirmed');
    signal?.addEventListener('abort', abort, { once: true });
    socket.write(frame);
    const response = await readFrame(socket, responseLimit).catch(() => { throw error('unconfirmed'); });
    if (response && typeof response === 'object' && 'protocol' in response && response.protocol === workerProtocol
      && 'ok' in response) {
      if (response.ok === true && 'result' in response) return response.result;
      if (response.ok === false && 'error' in response && typeof response.error === 'string'
        && publicErrors.has(response.error)) throw error(response.error);
    }
    throw error('unconfirmed');
  } finally {
    signal?.removeEventListener('abort', abort);
    clearTimeout(timer);
    socket.destroy();
  }
}
