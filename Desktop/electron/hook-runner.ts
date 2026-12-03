import { lstat, mkdir, mkdtemp, open, readFile, realpath, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { hookArgv, HookExecutableIdentity, hookPathEqual, parseTrustedHookScript, readTrustedHookSource, type TrustedHookScript } from './hook-local-runner';
import {
  HookRunnerError, hookInputBytes, hookManagedDeadlineMs, hookMemoryPages, hookModuleBytes, hookTableEntries,
} from './hook-runner-abi';
import { launchHookChild, windowsRecipeFits } from './hook-runner-process';
import { copyHookExecutable, hookArgs, hookHash, type HookRecipeExecutable } from './hook-runtime-actions';

export { HookRunnerError, type HookRunnerFailure, managedHookAbi } from './hook-runner-abi';
export { parseTrustedHookScript, type TrustedHookScript } from './hook-local-runner';

type Lane = 'sync' | 'async' | 'recipe';
type Active = { controller: AbortController; done: Promise<void> };
interface Options {
  workerPath?: string; localWorkerPath?: string; interpreterSha256?: string;
  windowsHookJobPath?: string; windowsHookJobSha256?: string;
}
const limits: Record<Lane, number> = { sync: 2, async: 2, recipe: 2 };
const localDeadlineMs = 4_000;
const recipeDeadlineMs = 60_000;
const recipeDirectory = 'recipe-';
const managedOptions = [
  '--permission', '--allow-worker', '--no-addons', '--no-global-search-paths', '--max-old-space-size=32',
  '--max-semi-space-size=4', '--wasm-num-compilation-tasks=1', '--no-wasm-tier-up', '--max-wasm-functions=4096',
  `--wasm-max-mem-pages=${hookMemoryPages}`, `--wasm-max-table-size=${hookTableEntries}`, `--wasm-max-module-size=${hookModuleBytes}`,
  '--wasm-max-code-space-size-mb=8', '--wasm-max-committed-code-mb=16',
];

function inputBytes(value: unknown): Buffer {
  try {
    const json = JSON.stringify(value);
    if (typeof json === 'string' && Buffer.byteLength(json) <= hookInputBytes) return Buffer.from(json, 'utf8');
  } catch {}
  throw new HookRunnerError('invalid-input');
}

function packet(module: Uint8Array, input: Buffer | undefined) {
  if (!(module instanceof Uint8Array) || module.byteLength < 8 || module.byteLength > hookModuleBytes)
    throw new HookRunnerError('invalid-module');
  const flags = Buffer.alloc(5);
  flags[0] = input === undefined ? 0 : 1;
  flags.writeUInt32LE(module.byteLength, 1);
  // Snapshot the exact bytes verified by the host even if its caller later drops the grant.
  return Buffer.concat([flags, module, ...(input ? [input] : [])]);
}

/** Managed WASM and deliberately trusted local code share quotas, not capabilities. */
export class HookRunners {
  private readonly active = new Map<Active, Lane>();
  private readonly interpreter: HookExecutableIdentity;
  private readonly workerPath: string;
  private readonly localWorkerPath: string;
  private readonly windowsHookJob?: HookExecutableIdentity;
  private source?: string;
  private localSource?: string;
  private disposed = false;
  private releaseUnconfirmed = false;
  constructor(node: string, private readonly scratch: string, options: Options = {}) {
    this.interpreter = new HookExecutableIdentity(node, options.interpreterSha256);
    this.workerPath = options.workerPath ?? join(__dirname, 'hook-runner-worker.cjs');
    this.localWorkerPath = options.localWorkerPath ?? join(__dirname, 'hook-local-worker.cjs');
    if (process.platform === 'win32' && hookHash(options.windowsHookJobSha256)) {
      const jobPath = options.windowsHookJobPath ?? join(dirname(dirname(node)), 'windows-hook-job.exe');
      this.windowsHookJob = new HookExecutableIdentity(jobPath, options.windowsHookJobSha256, 1024 * 1024);
    }
  }

  private invoke<T>(lane: Lane, deadline: number, outer: AbortSignal | undefined,
    work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.disposed) return Promise.reject(new HookRunnerError('unavailable'));
    if (outer?.aborted) return Promise.reject(new HookRunnerError('aborted'));
    if ([...this.active.values()].filter(value => value === lane).length >= limits[lane])
      return Promise.reject(new HookRunnerError('busy'));
    const controller = new AbortController();
    const aborted = () => controller.abort(new HookRunnerError('aborted'));
    outer?.addEventListener('abort', aborted, { once: true });
    const timer = setTimeout(() => controller.abort(new HookRunnerError('timed-out')), deadline);
    const operation = Promise.resolve().then(() => work(controller.signal)).catch(error => {
      if (error instanceof HookRunnerError && error.code === 'release-unconfirmed') this.releaseUnconfirmed = true;
      if (controller.signal.aborted) throw controller.signal.reason;
      throw error instanceof HookRunnerError ? error : new HookRunnerError('unavailable');
    });
    const entry = { controller, done: Promise.resolve() };
    this.active.set(entry, lane);
    const release = () => {
      clearTimeout(timer);
      outer?.removeEventListener('abort', aborted);
      this.active.delete(entry);
    };
    entry.done = operation.then(release, release);
    if (outer?.aborted) aborted();
    // Callers can fail closed immediately without recycling an occupied slot.
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(controller.signal.reason);
      controller.signal.addEventListener('abort', onAbort, { once: true });
      if (controller.signal.aborted) onAbort();
      void operation.then(value => {
        if (controller.signal.aborted) onAbort();
        else resolve(value);
      }, reject).finally(() => controller.signal.removeEventListener('abort', onAbort));
    });
  }

  private async scratchDirectory() {
    await mkdir(this.scratch, { recursive: true, mode: 0o700 });
    const path = await realpath(this.scratch);
    const info = await lstat(this.scratch);
    if (!hookPathEqual(path, this.scratch) || !info.isDirectory() || info.isSymbolicLink()
      || (process.platform !== 'win32' && (info.mode & 0o077) !== 0))
      throw new HookRunnerError('unavailable');
    return path;
  }

  private async managed(packetBytes: Buffer, signal: AbortSignal) {
    const cwd = await this.scratchDirectory();
    const node = await this.interpreter.inspect(signal);
    const source = this.source ??= await trustedWorkerSource(this.workerPath);
    return launchHookChild({ mode: 'wasm', executable: node.path, args: [...managedOptions, '-e', source], cwd, temp: cwd,
      input: packetBytes, signal });
  }

  private async trustedWindowsHookJob(signal: AbortSignal): Promise<string | undefined> {
    if (process.platform !== 'win32') return;
    if (!this.windowsHookJob) throw new HookRunnerError('unavailable');
    return (await this.windowsHookJob.inspect(signal)).path;
  }

  async validateCommunity(bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
    const request = packet(bytes, undefined);
    await this.invoke('async', hookManagedDeadlineMs, signal, current => this.managed(request, current));
  }

  async runCommunity(bytes: Uint8Array, input: unknown, signal?: AbortSignal, lane: 'sync' | 'async' = 'async'): Promise<unknown> {
    const request = packet(bytes, inputBytes(input));
    return this.invoke(lane, hookManagedDeadlineMs, signal, current => this.managed(request, current));
  }

  async inspectLocalScript(path: string, args: readonly string[] = [], signal?: AbortSignal): Promise<TrustedHookScript> {
    const argv = hookArgv(args);
    return this.invoke('async', localDeadlineMs, signal, async current => {
      await this.trustedWindowsHookJob(current);
      const { canonical, source, digest } = await readTrustedHookSource(path, current);
      const interpreter = await this.interpreter.inspect(current);
      return { path: canonical, sha256: digest, bytes: source.length, args: argv, interpreter: { kind: 'node', ...interpreter } };
    });
  }

  async runLocal(approval: TrustedHookScript, input: unknown, signal?: AbortSignal, lane: 'sync' | 'async' = 'async'): Promise<unknown> {
    const trusted = parseTrustedHookScript(approval), json = inputBytes(input);
    return this.invoke(lane, localDeadlineMs, signal, async current => {
      const { source, digest } = await readTrustedHookSource(trusted.path, current, true);
      const node = await this.interpreter.inspect(current);
      if (digest !== trusted.sha256 || source.length !== trusted.bytes || node.identity !== trusted.interpreter.identity
        || !hookPathEqual(node.path, trusted.interpreter.path)) throw new HookRunnerError('stale-script');
      const worker = this.localSource ??= await trustedWorkerSource(this.localWorkerPath);
      const directory = await mkdtemp(join(await this.scratchDirectory(), 'local-'));
      try {
        const windowsHookJobPath = await this.trustedWindowsHookJob(current);
        const size = Buffer.alloc(4);
        size.writeUInt32LE(source.byteLength, 0);
        return await launchHookChild({ mode: 'local', executable: node.path,
          args: ['--no-global-search-paths', '--input-type=commonjs', '-e', worker, '--', digest, ...trusted.args],
          cwd: directory, temp: directory, windowsHookJobPath, input: Buffer.concat([size, source, json]), signal: current });
      } finally {
        // Never recursively delete content trusted local code could have created.
        await rmdir(directory).catch(() => {});
      }
    });
  }

  validateRecipe(executable: string, args: readonly string[], cwd: string): string[] {
    let argv: string[];
    try { argv = hookArgs(args); }
    catch { throw new HookRunnerError('invalid-input'); }
    if (!isAbsolute(executable) || !isAbsolute(cwd) || /[\0\ud800-\udfff]/u.test(executable)
      || /[\0\ud800-\udfff]/u.test(cwd) || argv.some(arg => /[\ud800-\udfff]/u.test(arg))
      || process.platform === 'win32' && !windowsRecipeFits(join(this.scratch, `${recipeDirectory}XXXXXX`, basename(executable)), argv, cwd))
      throw new HookRunnerError('invalid-input');
    return argv;
  }

  async runRecipe(approved: HookRecipeExecutable & { args: readonly string[] }, cwd: string, signal?: AbortSignal,
    canLaunch?: () => boolean | Promise<boolean>): Promise<void> {
    const { executable, sha256 } = approved;
    const argv = this.validateRecipe(executable, approved.args, cwd);
    if (!hookHash(sha256)) throw new HookRunnerError('invalid-input');
    await this.invoke('recipe', recipeDeadlineMs, signal, async current => {
      const temp = await this.scratchDirectory();
      const windowsHookJobPath = await this.trustedWindowsHookJob(current);
      current.throwIfAborted();
      const directory = await mkdtemp(join(temp, recipeDirectory));
      const identity = await lstat(directory, { bigint: true });
      const ownsDirectory = async () => {
        const actual = await lstat(directory, { bigint: true });
        return actual.isDirectory() && actual.dev === identity.dev && actual.ino === identity.ino
          && (process.platform === 'win32' || (actual.mode & 0o077n) === 0n)
          && hookPathEqual(await realpath(directory), directory);
      };
      const snapshot = join(directory, basename(executable));
      let created = false;
      try {
        if (!await ownsDirectory()) throw new HookRunnerError('unavailable');
        current.throwIfAborted();
        const file = await open(snapshot, 'wx', 0o700);
        created = true;
        try { await copyHookExecutable({ executable, sha256 }, file, current); }
        finally { await file.close(); }
        if (!await ownsDirectory()) throw new HookRunnerError('unavailable');
        if (canLaunch && !await canLaunch()) throw new HookRunnerError('aborted');
        await launchHookChild({ mode: 'recipe', executable: snapshot, args: argv, cwd, temp, windowsHookJobPath, signal: current });
      } finally {
        // The running recipe can create other files. Never recursively remove its directory.
        if (await ownsDirectory().catch(() => false)) {
          if (created) await unlink(snapshot).catch(() => {});
          await rmdir(directory).catch(() => {});
        }
      }
    });
  }

  async drainCancelled() {
    // Policy cancellation is synchronous; only wait on runner work it already invalidated.
    const cancelled = [...this.active.keys()].filter(({ controller }) => controller.signal.aborted);
    if (cancelled.length) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([Promise.all(cancelled.map(({ done }) => done)), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new HookRunnerError('release-unconfirmed')), 20_000);
        })]);
      } finally { clearTimeout(timer); }
    }
    // A completed request with unknown OS cleanup must not be mistaken for a released job.
    if (this.releaseUnconfirmed) throw new HookRunnerError('release-unconfirmed');
  }

  async dispose() {
    this.disposed = true;
    const current = [...this.active.keys()];
    for (const { controller } of current) controller.abort(new HookRunnerError('aborted'));
    await Promise.all(current.map(entry => entry.done));
  }
}

async function trustedWorkerSource(path: string) {
  const source = await readFile(path, 'utf8');
  // The Windows command line limit is 32K UTF-16 units, including quoting.
  if (source.length === 0 || source.length > 12_000) throw new HookRunnerError('unavailable');
  return source;
}
