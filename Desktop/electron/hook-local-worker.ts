import { createHash } from 'node:crypto';
import Module from 'node:module';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { hookInputBytes, hookScriptBytes } from './hook-runner-abi';

async function launch() {
  const [expected, ...args] = process.argv.slice(1);
  if (!/^[a-f0-9]{64}$/u.test(expected)) throw new Error('invalid-receipt');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 4 + hookScriptBytes + hookInputBytes) throw new Error('invalid-input');
    chunks.push(chunk);
  }
  if (size < 5) throw new Error('invalid-input');
  const bytes = Buffer.concat(chunks, size);
  const length = bytes.readUInt32LE();
  if (length < 1 || length > hookScriptBytes || length > size - 4 || size - 4 - length > hookInputBytes)
    throw new Error('invalid-input');
  const script = bytes.subarray(4, 4 + length);
  if (createHash('sha256').update(script).digest('hex') !== expected) throw new Error('invalid-receipt');
  const source = new TextDecoder('utf-8', { fatal: true }).decode(script);
  const input = bytes.subarray(4 + length);
  const filename = resolve(process.cwd(), 'hook.cjs');
  const entry = new Module(filename) as Module & { _compile(source: string, filename: string): void };
  entry.filename = filename;
  // The explicitly trusted script runs as CommonJS, without rereading a path
  // or implicitly inheriting project/host node_modules. Stdin is one event.
  entry.paths = [];
  process.argv = [process.execPath, filename, ...args];
  Object.defineProperty(process, 'stdin', { configurable: true, enumerable: true, value: Readable.from([input]) });
  entry._compile(source, filename);
}

void launch().catch(() => { process.exitCode = 1; });
