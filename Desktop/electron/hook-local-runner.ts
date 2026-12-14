import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { extname, isAbsolute, normalize } from 'node:path';
import { HookRunnerError, hookScriptBytes } from './hook-runner-abi';

const maxInterpreter = 256 * 1024 * 1024;
const sha256 = /^[a-f0-9]{64}$/u;

export interface TrustedHookScript {
  path: string;
  sha256: string;
  bytes: number;
  args: string[];
  interpreter: { kind: 'node'; path: string; identity: string };
}

function localPath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 1024 && isAbsolute(value) && !value.includes('\0')
    && (process.platform !== 'win32' || /^[a-z]:[/\\][^:]*$/iu.test(value));
}

export function hookPathEqual(a: string, b: string) {
  const left = normalize(a), right = normalize(b);
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export function hookArgv(value: unknown) {
  if (!Array.isArray(value) || value.length > 16) throw new HookRunnerError('invalid-input');
  const argv = [...value];
  if (!argv.every((arg): arg is string => typeof arg === 'string' && arg.length <= 256
    && !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(arg)))
    throw new HookRunnerError('invalid-input');
  return argv;
}

export function parseTrustedHookScript(value: unknown): TrustedHookScript {
  const script = value as TrustedHookScript | undefined;
  if (!script || !localPath(script.path) || extname(script.path).toLowerCase() !== '.cjs'
    || typeof script.sha256 !== 'string' || !sha256.test(script.sha256)
    || !Number.isSafeInteger(script.bytes) || script.bytes < 1 || script.bytes > hookScriptBytes
    || script.interpreter?.kind !== 'node' || !localPath(script.interpreter.path)
    || typeof script.interpreter.identity !== 'string' || !sha256.test(script.interpreter.identity))
    throw new HookRunnerError('invalid-script');
  const { path, bytes, interpreter } = script;
  return { path, sha256: script.sha256, bytes, args: hookArgv(script.args),
    interpreter: { kind: 'node', path: interpreter.path, identity: interpreter.identity } };
}

async function regular(path: string, limit: number) {
  if (!localPath(path)) throw new Error('not local');
  const canonical = await realpath(path);
  const info = await lstat(path, { bigint: true });
  if (!hookPathEqual(canonical, path) || !info.isFile() || info.size < 1 || info.size > limit)
    throw new Error('not a bounded plain file');
  return { canonical, stamp: stamp(info), size: Number(info.size) };
}

const stamp = (info: { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }) =>
  `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
const openFlags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);

export async function readTrustedHookSource(path: string, signal: AbortSignal, stale = false) {
  try {
    if (extname(path).toLowerCase() !== '.cjs') throw new Error('unsupported extension');
    const initial = await regular(path, hookScriptBytes);
    signal.throwIfAborted();
    const handle = await open(initial.canonical, openFlags);
    try {
      if (stamp(await handle.stat({ bigint: true })) !== initial.stamp) throw new Error('script changed');
      const bytes = Buffer.alloc(initial.size + 1);
      let cursor = 0;
      while (cursor < bytes.length) {
        signal.throwIfAborted();
        const { bytesRead } = await handle.read(bytes, cursor, bytes.length - cursor, cursor);
        if (!bytesRead) break;
        cursor += bytesRead;
      }
      if (cursor !== initial.size || stamp(await handle.stat({ bigint: true })) !== initial.stamp
        || (await regular(path, hookScriptBytes)).stamp !== initial.stamp) throw new Error('script changed');
      const source = bytes.subarray(0, cursor);
      new TextDecoder('utf-8', { fatal: true }).decode(source);
      // Stored bytes, not a reread through the user's path, are executed.
      const digest = createHash('sha256').update(source).digest('hex');
      return { canonical: initial.canonical, source, digest };
    } finally { await handle.close(); }
  } catch {
    if (signal.aborted) throw new HookRunnerError('aborted');
    throw new HookRunnerError(stale ? 'stale-script' : 'invalid-script');
  }
}

export class HookExecutableIdentity {
  private verified?: { stamp: string; identity: string };
  constructor(private readonly path: string, private readonly expected?: string, private readonly maxBytes = maxInterpreter) {}

  async inspect(signal: AbortSignal): Promise<{ path: string; identity: string }> {
    try {
      const { canonical, stamp: before, size } = await regular(this.path, this.maxBytes);
      signal.throwIfAborted();
      const cached = this.verified;
      if (cached?.stamp === before) return { path: canonical, identity: cached.identity };
      const handle = await open(canonical, openFlags);
      try {
        if (stamp(await handle.stat({ bigint: true })) !== before) throw new Error('executable changed');
        const hash = createHash('sha256'), buffer = Buffer.alloc(Math.min(size, 1024 * 1024));
        let cursor = 0;
        while (cursor < size) {
          signal.throwIfAborted();
          const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - cursor), cursor);
          if (!bytesRead) throw new Error('executable changed');
          hash.update(buffer.subarray(0, bytesRead));
          cursor += bytesRead;
        }
        if (stamp(await handle.stat({ bigint: true })) !== before || (await regular(this.path, this.maxBytes)).stamp !== before)
          throw new Error('executable changed');
        const identity = hash.digest('hex');
        if (this.expected !== undefined && this.expected !== identity) throw new Error('executable not from staged manifest');
        this.verified = { stamp: before, identity };
        return { path: canonical, identity };
      } finally { await handle.close(); }
    } catch {
      throw new HookRunnerError(signal.aborted ? 'aborted' : 'unavailable');
    }
  }
}
