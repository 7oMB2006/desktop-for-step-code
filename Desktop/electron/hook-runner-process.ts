import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { HookRunnerError, hookOutputBytes, hookWorkerExit, type HookRunnerFailure } from './hook-runner-abi';

export function hookProcessEnv(cwd: string, trusted: boolean): NodeJS.ProcessEnv {
  if (process.platform === 'win32') {
    const system = process.env.SystemRoot ?? 'C:\\Windows';
    return { SystemRoot: system, WINDIR: system, TEMP: cwd, TMP: cwd,
      ...(trusted && { Path: `${join(system, 'System32')};${system}` }) };
  }
  return { TMPDIR: cwd, LANG: 'C', ...(trusted && { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }) };
}

type Mode = 'wasm' | 'local' | 'recipe';
export interface HookChild {
  mode: Mode;
  executable: string;
  args: string[];
  cwd: string;
  temp: string;
  windowsHookJobPath?: string;
  input?: Buffer;
  signal: AbortSignal;
}

const statuses = new Map<number, HookRunnerFailure>([
  [hookWorkerExit.invalidModule, 'invalid-module'], [hookWorkerExit.invalidInput, 'invalid-input'],
  [hookWorkerExit.invalidOutput, 'invalid-output'], [hookWorkerExit.failed, 'process-failed'],
  [hookWorkerExit.deadline, 'timed-out'],
]);

function windowsQuotedLength(value: string): number {
  // Match the job helper's CRT quoting, including doubled slashes before a quote.
  let length = 2, slashes = 0;
  for (const character of value) {
    length += character.length;
    if (character === '\\') { slashes++; continue; }
    if (character === '"') length += slashes + 1;
    slashes = 0;
  }
  return length + slashes;
}

export function windowsRecipeFits(executable: string, args: readonly string[], cwd: string): boolean {
  const command = args.reduce((size, arg) => size + 1 + windowsQuotedLength(arg), windowsQuotedLength(executable));
  return command + 1 <= 32_767 && cwd.length + 1 <= 32_767;
}

export function windowsHookFrame(job: string, executable: string, args: string[], cwd: string): Buffer {
  if (args.length > 24 || !windowsRecipeFits(executable, args, cwd)) throw new HookRunnerError('invalid-input');
  const fields = [job, executable, cwd, ...args].map(value => Buffer.from(value, 'utf16le'));
  const size = fields.reduce((bytes, field) => bytes + 2 + field.length, 3);
  const frame = Buffer.alloc(4 + size);
  frame.writeUInt32LE(size);
  frame.writeUInt8(1, 4);
  frame.writeUInt16LE(args.length, 5);
  let offset = 7;
  for (const field of fields) {
    frame.writeUInt16LE(field.length / 2, offset);
    offset += field.copy(frame, offset + 2) + 2;
  }
  return frame;
}

export function launchHookChild(spec: HookChild): Promise<unknown> {
  const { args, mode, cwd, temp, windowsHookJobPath, signal } = spec;
  if (signal.aborted) throw new HookRunnerError('aborted');
  const managed = mode === 'wasm';
  let executable = spec.executable;
  let launchArgs = args;
  let input = spec.input;
  let job: string | undefined;
  const group = !managed && process.platform !== 'win32';
  if (!managed && process.platform === 'win32') {
    // The staged helper assigns the job at creation and holds its kill-on-close handle.
    if (!windowsHookJobPath) throw new HookRunnerError('unavailable');
    job = `Local\\DFSC-${randomUUID()}`;
    executable = windowsHookJobPath;
    launchArgs = [];
    const frame = windowsHookFrame(job, spec.executable, args, cwd);
    input = input ? Buffer.concat([frame, input]) : frame;
  }
  return new Promise((resolve, reject) => {
    const child = spawn(executable, launchArgs, { cwd, env: hookProcessEnv(temp, !managed), shell: false,
      detached: group, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let failure: HookRunnerFailure | undefined;
    const chunks: Buffer[] = [];
    let stdout = 0, stderr = 0;
    let ready = !job;
    let header = Buffer.alloc(0);
    const cap = mode === 'recipe' ? 256 * 1024 : hookOutputBytes;
    const kill = (exited = false) => {
      if (group && child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      }
      if (!exited && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    };
    function rejectAndKill(code: HookRunnerFailure) {
      if (failure) return;
      failure = code;
      kill();
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    }
    const abort = () => rejectAndKill('aborted');
    signal.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', (chunk: Buffer) => {
      if (!ready) {
        const newline = chunk.indexOf(10);
        const head = newline === -1 ? chunk : chunk.subarray(0, newline);
        if (header.length + head.length > 256) { rejectAndKill('process-failed'); return; }
        header = Buffer.concat([header, head]);
        if (newline === -1) return;
        try {
          const record = JSON.parse(header.toString('utf8'));
          ready = record?.type === 'dfsc_runtime_job' && record.job === job && Number.isSafeInteger(record.pid) && record.pid > 0;
        } catch {}
        if (!ready) { rejectAndKill('process-failed'); return; }
        chunk = chunk.subarray(newline + 1);
      }
      stdout += chunk.length;
      if (stdout > cap) { rejectAndKill('resource-limit'); return; }
      if (mode !== 'recipe' && chunk.length > 0) chunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.length;
      if (stderr > cap) rejectAndKill('resource-limit');
    });
    child.stdin.on('error', () => {}); // An early exit may close stdin; use the exit status.
    child.once('error', () => { failure ??= 'unavailable'; });
    child.once('exit', () => { if (group) kill(true); });
    child.once('close', code => {
      signal.removeEventListener('abort', abort);
      if (failure || signal.aborted || !ready || code !== 0) {
        reject(new HookRunnerError(failure ?? (signal.aborted ? 'aborted' : managed && code !== null
          ? statuses.get(code) ?? 'process-failed' : 'process-failed')));
        return;
      }
      if (mode === 'recipe') { resolve(undefined); return; }
      try {
        resolve(JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks, stdout))));
      } catch { reject(new HookRunnerError('invalid-output')); }
    });
    if (signal.aborted) abort();
    else child.stdin.end(input);
  });
}
