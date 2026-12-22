import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { WorkerCheck, WorkerEvidence } from '../src/worker-management';

const scalar = (v: unknown) => v === null || typeof v === 'boolean' || Number.isFinite(v)
  || typeof v === 'string' && v.length <= 1024 && !/[\0\p{Cs}]/u.test(v);

export async function runWorkerCases(runtime: string, home: string, path: string, source: string, raw: string,
  current: () => boolean, signal: AbortSignal): Promise<NonNullable<WorkerEvidence['cases']>[number]> {
  const unavailable = () => new Error('worker:unavailable');
  if (!current() || signal.aborted || path.length > 500 || !path.endsWith('.mjs') || /[\p{Cc}\p{Cf}]/u.test(path)
    || Buffer.byteLength(source) > 65536 || source.includes('\0') || Buffer.byteLength(raw) > 16384) throw unavailable();
  let cases;
  try { cases = JSON.parse(raw); } catch { throw unavailable(); }
  if (!Array.isArray(cases) || !cases.length || cases.length > 32 || !cases.every(c =>
    c && Object.keys(c).length === 3 && typeof c.name === 'string' && /^[a-zA-Z_$][\w$]{0,63}$/u.test(c.name)
    && Array.isArray(c.args) && c.args.length <= 8 && c.args.every(scalar) && scalar(c.expected))) throw unavailable();
  const digest = (s: string) => createHash('sha256').update(s).digest('hex');
  return new Promise((resolve, reject) => {
    const child = spawn(join(runtime, 'node', 'node.exe'), ['--max-old-space-size=48', join(runtime, 'worker-cases.cjs')], {
      cwd: home, windowsHide: true, timeout: 4000, signal, stdio: ['pipe', 'pipe', 'ignore'],
      env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR },
    });
    let invalid = false, output = '';
    child.once('error', () => { invalid = true; });
    child.stdin.once('error', () => { invalid = true; });
    child.stdout.on('data', chunk => {
      if (output.length + chunk.length > 256) invalid = true;
      else output += chunk;
    });
    child.once('close', code => {
      if (invalid || code !== 0 || !current() || signal.aborted) return reject(unavailable());
      let results;
      try { results = JSON.parse(output); } catch { return reject(unavailable()); }
      if (!Array.isArray(results) || results.length !== cases.length || !results.every(v => typeof v === 'boolean'))
        return reject(unavailable());
      resolve({ path, sha256: digest(source), casesSha256: digest(raw), engine: 'QuickJS/WASM',
        total: results.length, failed: results.flatMap((ok, i) => ok ? [] : [i + 1]) });
    });
    child.stdin.end(JSON.stringify({ source, cases }));
  });
}

// Only the pinned reader supplies the bytes. Neither the filename nor any
// model input is used as an argument, working directory or environment value.
export async function checkWorkerSource(runtime: string, home: string, path: string, source: string,
  current: () => boolean, signal: AbortSignal): Promise<WorkerCheck> {
  const unavailable = () => new Error('worker:unavailable');
  if (!current() || signal.aborted || path.length > 512 || !/\.[cm]?js$/iu.test(path)
    || /[\p{Cc}\p{Cf}]/u.test(path) || Buffer.byteLength(source) > 65536 || source.includes('\0')) throw unavailable();
  const format = /\.cjs$/iu.test(path) ? 'commonjs' : 'module';
  const command = `node --check --input-type=${format} -` as const;
  const sha256 = createHash('sha256').update(source).digest('hex');
  return new Promise((resolve, reject) => {
    const child = spawn(join(runtime, 'node', 'node.exe'), ['--check', `--input-type=${format}`, '-'], {
      cwd: home, windowsHide: true, timeout: 5000, signal, stdio: ['pipe', 'ignore', 'pipe'],
      env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR },
    });
    let failed = false, diagnostics = '';
    child.once('error', () => { failed = true; });
    child.stdin.once('error', () => { failed = true; });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      if (diagnostics.length < 131072) diagnostics += chunk;
      else failed = true;
    });
    child.once('close', (code, stopped) => {
      if (failed || stopped || !current() || signal.aborted || code !== 0 && code !== 1) return reject(unavailable());
      const line = /^\[stdin\]:(\d+)\r?\n/u.exec(diagnostics)?.[1];
      if (code === 1 && (!line || !diagnostics.includes('SyntaxError:'))) return reject(unavailable());
      resolve({ path, sha256, command, exitCode: code, ...(code === 1 && { line: Number(line) }) });
    });
    child.stdin.end(source);
  });
}
