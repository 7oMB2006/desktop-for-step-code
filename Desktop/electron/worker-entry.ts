import { WorkerAcp } from './worker-acp';
import { acpChannel, probeConnections, readWorkerConnection } from './worker-client';
import { requestWorker } from './worker-channel';
import { WorkerMcp, workerError } from './worker-mcp';
import { parseWorkerOperation, workerProtocol } from './worker-protocol';

const maxFrame = 128 * 1024;

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === 'run' && args.shift() !== '--json') throw new Error('worker:usage');
  const [option, path, ...extra] = args;
  const write = (packet: object) => {
    if (process.stdout.writableLength > 1024 * 1024) throw new Error('worker:slow-peer');
    process.stdout.write(JSON.stringify(packet) + '\n');
  };
  const decode = new TextDecoder('utf-8', { fatal: true });
  if (mode === 'probe' && option === '--json' && path) {
    const result = await probeConnections([path, ...extra]);
    write({ protocol: workerProtocol, ok: true, result });
    return;
  }
  if (!['acp', 'mcp', 'run'].includes(mode) || option !== '--connection' || !path || extra.length)
    throw new Error('worker:usage');
  if (mode === 'run') {
    try {
      const connection = await readWorkerConnection(path);
      const parts: Buffer[] = [];
      let size = 0;
      for await (const chunk of process.stdin) {
        if ((size += chunk.length) > maxFrame) throw new Error('worker:limit');
        parts.push(chunk);
      }
      let input;
      try { input = JSON.parse(decode.decode(Buffer.concat(parts))); }
      catch { throw new Error('worker:invalid-input'); }
      const result = await requestWorker(connection, parseWorkerOperation(input));
      write({ protocol: workerProtocol, ok: true, result });
    } catch (reason) {
      write({ protocol: workerProtocol, ok: false, error: workerError(reason) });
      process.exitCode = 1;
    }
    return;
  }
  const connection = await readWorkerConnection(path);
  const agent = mode === 'mcp' ? new WorkerMcp((op, signal) => requestWorker(connection, op, signal))
    : new WorkerAcp(acpChannel(connection), write);
  const active = new Set<Promise<void>>();
  const receive = async (line: Buffer) => {
    let packet: unknown;
    try { packet = JSON.parse(decode.decode(line)); }
    catch { return write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    const reply = await agent.receive(packet);
    if (reply) write(reply);
  };
  process.stdout.on('error', () => { agent.close(); process.stdin.destroy(); });
  let rest = Buffer.alloc(0);
  try {
    for await (const chunk of process.stdin) {
      const data = Buffer.concat([rest, chunk]);
      let start = 0;
      for (;;) {
        const newline = data.indexOf(10, start);
        if (newline === -1) break;
        if (newline - start > maxFrame || active.size >= 32) throw new Error('worker:limit');
        // Never serialize cancellation behind the pending prompt.
        const pending = receive(data.subarray(start, newline)).catch(() => {
          agent.close();
          process.stdin.destroy();
        }).finally(() => active.delete(pending));
        active.add(pending);
        start = newline + 1;
      }
      rest = data.subarray(start);
      if (rest.length > maxFrame) throw new Error('worker:limit');
    }
  } finally {
    agent.close();
    await Promise.allSettled(active);
  }
}

void main().catch(() => {
  process.stderr.write('DFSC Worker cannot start or continue. Check the local connection and protocol.\n');
  process.exitCode = 1;
});
