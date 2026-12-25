import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { open, readFile, rename, rm } from 'node:fs/promises';
import type { RuntimeExecutionMode, RuntimeExecutionState } from '../src/contracts';

const sha256 = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function matchesResidentAsset(path: string, expected: unknown) {
  if (!sha256(expected)) return false;
  try { return createHash('sha256').update(readFileSync(path)).digest('hex') === expected; }
  catch { return false; }
}

export function residentCandidateProof(value: unknown, context: {
  platform: string; arch: string; overlay: boolean; preview: boolean; manifestSha256?: string;
}) {
  if (value === undefined) return;
  const proof = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
  if (context.platform !== 'win32' || context.arch !== 'x64' || !context.overlay || context.preview
    || !proof || !sha256(proof.manifestSha256) || proof.manifestSha256 !== context.manifestSha256
    || !sha256(proof.entrySha256) || !sha256(proof.windowsRuntimeJobSha256))
    throw new Error('The resident daily package does not match its staged Windows runtime');
  return { entrySha256: proof.entrySha256, windowsRuntimeJobSha256: proof.windowsRuntimeJobSha256 };
}

export class RuntimeExecutionPreference {
  private pending = Promise.resolve();
  private readonly active: RuntimeExecutionMode;

  private constructor(private readonly file: string, private readonly available: boolean,
    private desired: RuntimeExecutionMode) {
    this.active = available ? desired : 'legacy';
  }

  static async load(file: string, available: boolean, residentDefault = false) {
    let mode: RuntimeExecutionMode = 'legacy';
    try {
      if (JSON.parse(await readFile(file, 'utf8'))?.mode === 'resident') mode = 'resident';
    } catch (error) {
      if (residentDefault && available && (error as NodeJS.ErrnoException).code === 'ENOENT') mode = 'resident';
    }
    return new RuntimeExecutionPreference(file, available, mode);
  }

  snapshot(): RuntimeExecutionState { return { desired: this.desired, active: this.active, available: this.available }; }

  save(mode: unknown, current: () => boolean) {
    const operation = this.pending.then(async () => {
      if (mode !== 'legacy' && mode !== 'resident') throw new Error('Invalid runtime execution mode');
      if (!current() || mode === 'resident' && !this.available) throw new Error('Runtime execution setting unavailable');
      if (mode !== this.desired) {
        const tmp = `${this.file}.${randomUUID()}.tmp`;
        const handle = await open(tmp, 'wx');
        try {
          try { await handle.writeFile(JSON.stringify({ mode })); }
          finally { await handle.close(); }
          if (!current()) throw new Error('Runtime execution setting unavailable');
          await rename(tmp, this.file);
        } catch (error) {
          await rm(tmp, { force: true }).catch(() => {});
          throw error;
        }
        this.desired = mode;
      }
      return this.snapshot();
    });
    this.pending = operation.then(() => {}, () => {});
    return operation;
  }

  flush() { return this.pending; }
}
