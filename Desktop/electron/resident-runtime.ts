import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { bvrRequiresDedicatedRuntime } from './bvr-settings';
import { JsonLines, RpcCommandError, RpcProcess } from './runtime';
import type { BoundRuntimeStart, WorkerTransport } from './session-runtimes';
import type { RuntimeEvent } from '../src/contracts';

const execute = promisify(execFile);
const recordLimit = 256 * 1024 * 1024;
const releaseUnconfirmed = () => new Error('capability:release-unconfirmed');
const offline = () => new Error('Resident execution host disconnected');
const powershell = () => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const generationEnv = new Set([
  'DESKTOP_SESSION_URL', 'DESKTOP_SESSION_TOKEN', 'DESKTOP_PROJECT_SOURCE_FOLDERS', 'DESKTOP_SESSION_ATTACHMENTS',
  'DESKTOP_BROWSER_PREVIEW', 'DESKTOP_PLAYWRIGHT_PREVIEW', 'DESKTOP_WEB_SEARCH_READY',
  'DFSC_RUNTIME_ID', 'DFSC_CONFIGURATION_REVISION', 'STEPCODE_DESKTOP_BRANCH_SOURCE',
  'DESKTOP_CRON_SCOPE_DIR', 'DESKTOP_DEFER_MODEL_READY',
]);
type Pending = { receive: (message: any) => void; fail: (error: Error) => void };
type Control = { ok: boolean; code?: string; message?: string; data?: any };
type ReleaseKind = 'native' | 'keeper-exit' | 'unopened';
const admissionReasons = new Map([
  ['Desktop plugin hosting requires a dedicated CLI', 'plugin'],
  ['Host-authorized or ambiguous MCP declarations require a dedicated CLI', 'plugin'],
  ['Initial plugin provisioning requires a dedicated CLI', 'plugin'],
  ['Managed StepPage provisioning requires a dedicated CLI', 'steppage'],
  ['MCP OAuth requires a dedicated CLI', 'oauth'],
  ['This command requires an interpreter, launcher, or shim unsupported by the resident runtime', 'launcher'],
  ['An MCP launcher could not be admitted as a native Windows executable', 'launcher'],
  ['Command-backed configuration requires a dedicated CLI', 'config'],
  ['Native extension code requires a dedicated CLI', 'extension'],
  ['Configured extension packages require a dedicated CLI', 'extension'],
  ['Explicit external extensions require a dedicated CLI', 'extension'],
  ['Repairing a saved transcript requires a dedicated CLI', 'history'],
  ['Initializing an empty saved transcript requires a dedicated CLI', 'history'],
  ['Migrating an older saved transcript requires a dedicated CLI', 'history'],
  ['Relocating a legacy transcript requires a dedicated CLI', 'history'],
]);

class ResidentEngine {
  readonly lanes = new Map<string, ResidentLane>();
  readonly child: ChildProcessWithoutNullStreams;
  readonly done: Promise<void>;
  private closed = false;
  private requests = new Map<string, Pending>();
  private shuttingDown = false;
  private failed = false;

  constructor(readonly identity: string, node: string, entry: string, cwd: string, env: NodeJS.ProcessEnv) {
    this.child = spawn(node, [entry, '--desktop-resident-stdio'], { cwd, env, windowsHide: true, stdio: 'pipe' });
    this.done = new Promise(resolve => this.child.once('close', () => {
      this.closed = true;
      this.fail();
      resolve();
    }));
    const decoder = new JsonLines((frame: unknown) => this.receive(frame), recordLimit);
    this.child.stdout.on('data', (chunk: Buffer) => {
      if (this.failed) return;
      try { decoder.push(chunk); }
      catch { this.fail(); this.child.stdin.end(); }
    });
    // Raw stderr can carry details from the profile or provider. It is not part of Desktop events.
    this.child.stderr.resume();
    this.child.stdin.on('error', () => this.fail());
    this.child.on('error', () => this.fail());
  }

  get live() { return !this.failed && !this.closed && !this.shuttingDown && this.child.exitCode === null; }

  private receive(frame: unknown) {
    if (!frame || typeof frame !== 'object') throw new Error('Invalid resident frame');
    const value = frame as Record<string, unknown>;
    if (value.op === 'result' && typeof value.id === 'string' && typeof value.ok === 'boolean') {
      this.requests.get(value.id)?.receive(value);
    } else if (value.op === 'rpc' && typeof value.key === 'string' && typeof value.generation === 'number'
      && value.message && typeof value.message === 'object') {
      const lane = this.lanes.get(value.key);
      if (lane?.generation === value.generation) lane.receive(value.message as RuntimeEvent);
    } else throw new Error('Invalid resident frame');
  }

  private fail() {
    if (this.failed) return;
    this.failed = true;
    for (const request of this.requests.values()) request.fail(offline());
    for (const lane of this.lanes.values()) lane.disconnected();
  }

  write(frame: object, reject: (error: Error) => void = () => {}) {
    if (!this.live || !this.child.stdin.writable) throw offline();
    this.child.stdin.write(`${JSON.stringify(frame)}\n`, error => { if (error) reject(offline()); });
  }

  control(frame: object, timeout?: number): Promise<Control> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const fail = (error: Error) => { clearTimeout(timer); this.requests.delete(id); reject(error); };
      const timer = timeout === undefined ? undefined
        : setTimeout(() => fail(new Error('Resident control request timed out')), timeout);
      this.requests.set(id, {
        fail, receive: value => { clearTimeout(timer); this.requests.delete(id); resolve(value); },
      });
      try { this.write({ ...frame, id }, fail); }
      catch (error) { fail(error as Error); }
    });
  }

  async stopEmpty() {
    if (this.lanes.size) throw releaseUnconfirmed();
    if (!this.closed && !this.shuttingDown) {
      this.shuttingDown = true;
      this.child.stdin.end();
    }
    await bounded(this.done, 10000, 'Resident execution host did not exit');
  }
}

function bounded<T>(operation: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    void operation.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}

class ResidentLane {
  private pending = new Map<string, Pending>();
  private released = false;
  private unavailable = false;
  private closeRequested = false;
  private closing?: Promise<ReleaseKind>;
  private exitRecovery?: Promise<void>;
  private readonly job = `Local\\DFSC-${randomUUID()}`;
  private opened = false;
  private confirmRetired!: () => void;
  readonly retired = new Promise<void>(resolve => { this.confirmRetired = resolve; });
  constructor(private host: ResidentEngine, readonly key: string, readonly generation: number,
    private emit: (event: RuntimeEvent) => void, private helper: string, private previewVerifier: string) {}

  private get live() { return this.opened && this.host.live && !this.closeRequested && !this.released && !this.unavailable; }
  private get addressing() { return { key: this.key, generation: this.generation }; }

  async open(input: BoundRuntimeStart) {
    const { env } = input;
    const ack = await this.host.control({
      op: 'open', ...this.addressing, job: this.job, cwd: input.cwd, sessionFile: input.sessionFile,
      ...(input.subagentApproval === true && !input.remote && env.DFSC_HOOK_BRIDGE_V1 === '1'
        ? { subagentApproval: true } : {}),
      sessionId: input.sessionFile ? undefined : input.sessionId,
      startup: { runtimeId: input.runtimeId, configurationRevision: env.DFSC_CONFIGURATION_REVISION },
      launch: {
        url: env.DESKTOP_SESSION_URL, token: env.DESKTOP_SESSION_TOKEN, systemPolicy: input.systemPolicy,
        projectSources: env.DESKTOP_PROJECT_SOURCE_FOLDERS === '1', attachments: env.DESKTOP_SESSION_ATTACHMENTS === '1',
        browserPreview: env.DESKTOP_BROWSER_PREVIEW === '1', playwrightPreview: env.DESKTOP_PLAYWRIGHT_PREVIEW === '1',
        webSearchReady: env.DESKTOP_WEB_SEARCH_READY === '1', remote: input.remote,
      },
    }, 60000);
    if (!ack.ok) {
      const release = this.releaseKind(ack.data);
      if (release) this.retire();
      if (ack.code === 'legacy_required') {
        if (release !== 'unopened' || this.closeRequested)
          throw new RpcCommandError('RESIDENT_ADMISSION:unconfirmed', { code: ack.code });
        return admissionReasons.get(ack.message ?? '') ?? 'unknown';
      }
      throw new RpcCommandError(ack.message ?? 'Resident execution failed to open the session', { code: ack.code });
    }
    const data = ack.data;
    if (data?.pid !== this.host.child.pid || data?.job !== this.job || typeof data.sessionId !== 'string'
      || input.sessionId && input.sessionId !== data.sessionId) {
      throw new Error('Resident session identity was not confirmed');
    }
    this.opened = true;
    if (this.closeRequested || !this.host.live || this.released || this.unavailable) throw offline();
    return true;
  }

  receive(event: RuntimeEvent) {
    if (this.released) return;
    if (event.type === 'desktop_exit') {
      const release = this.releaseKind(event.release);
      if (release === 'native' || release === 'keeper-exit') this.retire();
      this.disconnected();
      return;
    }
    if (this.closeRequested || this.unavailable) return;
    if (event.type === 'response') this.pending.get(event.id)?.receive(event);
    else this.emit(event);
  }

  private releaseKind(proof: unknown): ReleaseKind | undefined {
    if (!proof || typeof proof !== 'object' || !('job' in proof) || proof.job !== this.job) return;
    if ('retired' in proof) {
      if (proof.retired === 'keeper-exit' && !('active' in proof) && !('closed' in proof)) return 'keeper-exit';
      return;
    }
    if ('active' in proof) return proof.active === 0 && !('closed' in proof) ? 'native' : undefined;
    if (!this.opened && 'closed' in proof && proof.closed === true) return 'unopened';
  }

  request(type: string, args: Record<string, unknown> = {}, timeout = 30000): Promise<any> {
    if (!this.opened || this.closeRequested || this.released || this.unavailable) return Promise.reject(offline());
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const fail = (error: Error) => { this.pending.delete(id); clearTimeout(timer); reject(error); };
      const timer = setTimeout(() => fail(new Error(`Runtime timed out: ${type}`)), timeout);
      this.pending.set(id, {
        fail,
        receive: value => {
          this.pending.delete(id); clearTimeout(timer);
          if (value.success === true) resolve(value.data);
          else reject(new RpcCommandError(value.error || 'Runtime command failed', value.details));
        },
      });
      try { this.send({ ...args, type, id }, fail); }
      catch (error) { fail(error as Error); }
    });
  }

  send(command: Record<string, unknown>, reject?: (error: Error) => void) {
    if (this.closeRequested || this.released || this.unavailable) throw offline();
    this.host.write({ op: 'rpc', ...this.addressing, command }, reject);
  }

  private retire() {
    this.released = true;
    if (this.host.lanes.get(this.key) === this) this.host.lanes.delete(this.key);
    this.confirmRetired();
  }

  disconnected() {
    if (this.unavailable) return;
    this.unavailable = true;
    for (const pending of this.pending.values()) pending.fail(offline());
    if (!this.closeRequested) this.emit({ type: 'desktop_exit', details: { kind: 'resident-exit' } });
  }

  async stop() {
    if (this.released) return;
    if (this.host.live) {
      try { await this.closeWithReceipt(); return; }
      catch (error) {
        if (this.released) return;
        if (this.host.live) throw error;
      }
    }
    await this.recoverAfterHostExit();
  }

  private closeWithReceipt() {
    this.closeRequested = true;
    const closing = this.closing ??= Promise.resolve().then(async () => {
      for (const pending of this.pending.values()) pending.fail(offline());
      const ack = await this.host.control({ op: 'close', ...this.addressing, job: this.job });
      const release = ack.ok ? this.releaseKind(ack.data) : undefined;
      if (!release) throw releaseUnconfirmed();
      this.retire();
      return release;
    }).catch(error => {
      this.closing = undefined;
      throw error;
    });
    // A caller can time out without losing the one correlated release receipt.
    return bounded(closing, 75000, 'Resident close request timed out');
  }

  recoverAfterHostExit() {
    if (this.released) return Promise.resolve();
    if (this.host.live) return Promise.reject(releaseUnconfirmed());
    return this.exitRecovery ??= bounded(this.host.done, 10000, 'Resident execution host did not exit')
      .then(() => this.verifyRetiredJob()).then(() => this.retire())
      .catch(() => { throw releaseUnconfirmed(); }).finally(() => { this.exitRecovery = undefined; });
  }

  private async verifyRetiredJob() {
    // The reserved name is never reused. After host exit require the name to
    // disappear, not just an empty Job that a queued wrapper could still enter.
    const deadline = performance.now() + 10000;
    while (performance.now() < deadline) {
      try {
        await execute(this.helper, ['verify-empty', this.job], { windowsHide: true, timeout: 2000 });
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        if (code === 2) return;
        if (code !== 1) throw error;
      }
      await delay(50);
    }
    throw releaseUnconfirmed();
  }

  private async verifyRelease(job: string) {
    try {
      await execute(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', this.previewVerifier, '-Verify', job], { windowsHide: true, timeout: 15000 });
    } catch { throw releaseUnconfirmed(); }
  }

  async stopForUpdate() {
    const job = this.job;
    if (!this.opened || this.closeRequested || this.released || this.unavailable || !this.host.live) throw releaseUnconfirmed();
    if (await this.closeWithReceipt() !== 'native') throw releaseUnconfirmed();
    // A transport receipt does not authorize a file write until the existing
    // native verifier independently confirms that this named Job drained.
    await this.verifyRelease(job);
  }

  async hasNoJobPayload() {
    const job = this.job;
    if (!this.live) return false;
    try {
      await execute(this.helper, ['verify-empty', job], { windowsHide: true, timeout: 5000 });
      return this.live;
    } catch { return false; }
  }

  async ownsPreviewListener(port: number, startedAt: number, signal?: AbortSignal) {
    const job = this.job;
    if (!this.live || signal?.aborted || !Number.isInteger(port) || port < 1 || port > 65535
      || !Number.isSafeInteger(startedAt) || startedAt <= 0) return false;
    try {
      await execute(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', this.previewVerifier, '-PreviewJob', job, '-PreviewPort', String(port), '-PreviewStartedAt', String(startedAt)],
      { windowsHide: true, timeout: 4500, maxBuffer: 256 * 1024, signal });
      return this.live && !signal?.aborted;
    } catch { return false; }
  }
}

export class ResidentRuntime {
  private engine?: ResidentEngine;
  private generation = 0;
  constructor(private profileRoot: string, private helper: string, private previewVerifier: string, private playwrightMcp?: string,
    private windowsJobVerifier?: () => string, private requireResident = false) {}

  create(receive: (event: RuntimeEvent) => void): WorkerTransport {
    const legacy = new RpcProcess(receive, recordLimit, true, this.windowsJobVerifier);
    let lane: ResidentLane | undefined;
    let stopped = false;
    let routeClaimed = false;
    const claimRoute = () => {
      if (stopped || routeClaimed) throw offline();
      routeClaimed = true;
    };
    return {
      get pid() { return lane ? undefined : legacy.pid; },
      get isResident() { return Boolean(lane); },
      get residentRetired() { return lane?.retired; },
      start: (...args) => { claimRoute(); legacy.start(...args); },
      openBound: async input => {
        claimRoute();
        // Only an explicit decline permits the caller to start a dedicated CLI.
        const decline = (reason?: string) => {
          if (this.requireResident && reason)
            throw new Error(`${reason} Restart in independent execution mode to use this session.`);
          routeClaimed = false;
          return false;
        };
        if (input.env.DESKTOP_CRON_RECOVERY === '1' || input.env.STEP_PERMISSION_PRESET || input.env.DESKTOP_CRON_SCOPE_DIR)
          return decline();
        if (!input.env.DESKTOP_SESSION_URL || !input.env.DESKTOP_SESSION_TOKEN)
          return decline('Resident is missing its Desktop session binding.');
        const dedicated = await bvrRequiresDedicatedRuntime(this.profileRoot);
        if (stopped) throw offline();
        if (dedicated) return decline('This plugin setup requires an independent runtime.');
        const env = Object.fromEntries(Object.entries(input.env).filter(([key, value]) =>
          value !== undefined && !generationEnv.has(key),
        ));
        env.DFSC_RESIDENT_JOB_EXE = this.helper;
        env.DFSC_RESIDENT_DESKTOP_ADDONS = '1';
        if (this.playwrightMcp) env.DFSC_RUNTIME_HOST_PLAYWRIGHT_MCP = this.playwrightMcp;
        const identity = createHash('sha256').update(JSON.stringify([input.node, input.entry, Object.entries(env).sort()])).digest('hex');
        for (;;) {
          const current = this.engine;
          if (current && (current.identity !== identity || !current.live)) {
            if (current.lanes.size) {
              if (current.live) return decline('The running Resident host uses different session settings.');
              // A crashed engine cannot acknowledge close. Only its actual
              // exit plus proof for every reserved Job lets it yield ownership.
              await Promise.all([...current.lanes.values()].map(lane => lane.recoverAfterHostExit()));
            }
            await current.stopEmpty();
            if (this.engine === current) this.engine = undefined;
            if (stopped) throw offline();
            continue;
          }
          if (!current) mkdirSync(join(this.profileRoot, 'sessions'), { recursive: true });
          const engine = this.engine ??= new ResidentEngine(identity, input.node, input.entry, this.profileRoot, env);
          if (engine.lanes.has(input.runtimeId)) throw releaseUnconfirmed();
          const next = lane = new ResidentLane(engine, input.runtimeId, ++this.generation, receive, this.helper, this.previewVerifier);
          engine.lanes.set(input.runtimeId, next);
          const opened = await next.open(input);
          if (stopped) throw offline();
          if (opened === true) return true;
          lane = undefined;
          return decline(`RESIDENT_ADMISSION:${opened}`);
        }
      },
      request: (...args) => lane ? lane.request(...args) : legacy.request(...args),
      respond: value => lane ? lane.send({ ...value, type: 'extension_ui_response' }) : legacy.respond(value),
      hookDecision: (id, decision) => lane ? lane.send({ type: 'desktop_hook_response', version: 1, id, decision })
        : legacy.hookDecision(id, decision),
      stop: () => { stopped = true; return lane ? lane.stop() : legacy.stop(); },
      stopForUpdate: () => { stopped = true; return lane ? lane.stopForUpdate() : legacy.stopForUpdate(); },
      hasNoJobPayload: () => lane ? lane.hasNoJobPayload() : legacy.hasNoJobPayload(),
      ownsPreviewListener: (...args) => lane ? lane.ownsPreviewListener(args[0], args[1], args[2])
        : legacy.ownsPreviewListener(...args),
    };
  }

  async stopEmpty() {
    const engine = this.engine;
    if (!engine) return;
    await engine.stopEmpty();
    if (this.engine === engine) this.engine = undefined;
  }
}
