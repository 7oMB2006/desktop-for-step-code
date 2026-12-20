import { createHash, randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { redactApprovalText } from '../src/approval-presentation';
import type { RuntimeEvent, TerminalSnapshot, UIRequest } from '../src/contracts';
import {
  sshId, sshOperations, sshProtocolVersion, sshReplyLimit,
  type SshActionReceipt, type SshHello, type SshOperation, type SshSession, type SshSessionState, type SshTerminalSnapshot, type SshWireReply,
} from '../src/ssh-workspace';
import { LaunchControls } from './launch-controls';
import { RpcCommandError } from './runtime';
import { firstUserText, SessionRuntimes, type SessionRuntime, type WorkerTransport } from './session-runtimes';
import { SshHostHistory, type SshSessionRecord } from './ssh-host-history';
import { nativeSshAnswer, projectSshMessages, projectSshRequest } from './ssh-host-projection';
import { SshHostWorkspaces, type HostWorkspace } from './ssh-host-workspaces';
import { TerminalSessions } from './terminal-sessions';
import { terminalInput, terminalSize } from './terminal-policy';
import { taskOutcome } from './task-outcome';

type Fields = Record<string, unknown>;
type Status = SshSessionState['status'];
type Receipt = SshActionReceipt;
type Turn = {
  receipt: Receipt;
  cancelled: boolean;
  written: boolean;
  known: boolean;
  observed: boolean;
  preflight?: Promise<void>;
};
type Approval = { id: string; native: UIRequest; turnId: string; expiresAt: number; timer: NodeJS.Timeout };
type Resident = {
  worker: SessionRuntime; session: SshSession; turnId: string | null;
  phase: Exclude<Status, 'waiting' | 'starting'>; revision: number; approvals: Map<string, Approval>;
  sessionFile: string; persisted?: Status; submission?: Turn; command?: 'plan' | 'stop'; error?: string;
  lastViewed: number; releasing?: boolean;
};

export interface SshWorkspaceHostOptions {
  history: SshHostHistory;
  workspaces: SshHostWorkspaces;
  node: string;
  entry: string;
  environment: NodeJS.ProcessEnv;
  platform: SshHello['platform'];
  arch: SshHello['arch'];
  terminalHost?: string;
  onIdleStop?: () => void;
  transport?: (event: (value: RuntimeEvent) => void) => WorkerTransport;
}

class HostError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
const deny = (code: string, message: string): never => { throw new HostError(code, message); };
function object(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return deny('invalid', 'Invalid SSH host request');
  return value as Fields;
}
function string(value: unknown, max = 128, empty = false): string {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim()) || value.includes('\0'))
    return deny('invalid', 'Invalid SSH host request');
  return value;
}
function uuid(value: unknown) {
  const id = string(value);
  if (!sshId.test(id)) return deny('invalid', 'Invalid request identity');
  return id;
}
function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') return deny('invalid', 'Boolean required');
  return value;
}
function snapshotCursor(value: unknown): number | undefined {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return deny('invalid', 'Invalid snapshot cursor');
  return value;
}
const approvalRemaining = (request: UIRequest) => Number.isFinite(request.timeout) && request.timeout! > 0
  ? Math.min(request.timeout!, 15 * 60000) : 120000;
function askMode(worker: SessionRuntime) { return worker.permissionPreset === 'ask'; }
const unsavedTranscript = 'Step Code did not save a transcript for this session. Start a new session to continue.';
const liveSessionLimit = 32;

export class SshWorkspaceHost {
  private epoch = randomUUID();
  private nextRevision = 1;
  private nextView = 0;
  private closing = false;
  private inFlight = 0;
  private shuttingDown?: Promise<void>;
  private workersBySession = new Map<string, Resident>();
  private workersById = new Map<string, Resident>();
  private opening = new Map<string, Promise<Resident>>();
  private allocating = Promise.resolve();
  private actions = new Map<string, { fingerprint: string; receipt: Receipt; result: Promise<unknown> }>();
  private runtimes: SessionRuntimes;
  private launches: LaunchControls;
  private terminals?: TerminalSessions;
  private terminalInputSeq = new Map<string, number>();

  constructor(private options: SshWorkspaceHostOptions) {
    this.runtimes = new SessionRuntimes(event => this.event(event), options.transport, {
      launch: () => ({ env: {}, args: ['--desktop-plan-review', '--plan-review-surface', '--desktop-clarification'] }),
      backgroundCommandsAvailable: () => true,
    });
    this.launches = new LaunchControls(this.runtimes);
    if (options.terminalHost) this.terminals = new TerminalSessions(options.node, options.terminalHost, event => {
      // A detached client must not stall the PTY's bounded scrollback.
      if (event.type === 'data') this.terminals!.ack(event.id, event.seq);
      if (event.type === 'closed') this.terminalInputSeq.delete(event.id);
    }, undefined, { isolated: true });
  }

  hello(): SshHello {
    return { version: sshProtocolVersion, epoch: this.epoch, platform: this.options.platform, arch: this.options.arch,
      root: this.options.workspaces.items[0].path, catalog: true, managed: this.options.workspaces.managed };
  }

  async invoke(envelope: unknown): Promise<SshWireReply> {
    const request = object(envelope);
    const id = uuid(request.id);
    this.inFlight++;
    try {
      const op = string(request.op);
      if (!Object.hasOwn(sshOperations, op)) return deny('unsupported', 'Unsupported SSH host operation');
      if (this.closing) return deny('unavailable', 'SSH host is stopping');
      const value = await this.dispatch(op as SshOperation, object(request.args));
      const reply: SshWireReply = { id, ok: true, value };
      if (Buffer.byteLength(JSON.stringify(reply)) + 1 > sshReplyLimit) return deny('too-large', 'SSH host response is too large');
      return reply;
    } catch (error) {
      const safe = error instanceof HostError ? error : new HostError('host-failed', 'Operation could not be completed on the SSH host');
      return { id, ok: false, error: { code: safe.code, message: safe.message } };
    } finally { this.inFlight--; }
  }

  private action<T>(actionId: unknown, payload: unknown[], run: (receipt: Receipt) => Promise<T> | T) {
    const id = uuid(actionId);
    const fingerprint = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const previous = this.actions.get(id);
    if (previous) {
      if (previous.fingerprint !== fingerprint) return deny('action-conflict', 'This action ID already refers to a different operation');
      return previous.result as Promise<T>;
    }
    if (this.actions.size >= 16384) return deny('host-limit', 'SSH host action limit reached');
    const receipt: Receipt = { status: 'accepted' };
    const result = Promise.resolve().then(() => run(receipt)).catch(error => {
      if (receipt.status === 'accepted') receipt.status = 'rejected';
      else if (receipt.status === 'dispatched') receipt.status = 'unknown';
      throw error;
    });
    this.actions.set(id, { fingerprint, receipt, result });
    return result;
  }

  private async dispatch(op: SshOperation, args: Fields): Promise<unknown> {
    if (op === 'hello') return this.hello();
    if (args.epoch !== this.epoch) return deny('stale-host', 'SSH host restarted; reconnect before making changes');
    if (op === 'host.stop') {
      if (!this.options.workspaces.managed || !this.options.onIdleStop) return deny('unsupported', 'Manual host');
      if (this.inFlight !== 1 || this.opening.size || [...this.workersBySession.values()].some(entry => !this.quiet(entry))
        || this.options.workspaces.items.some(item => this.terminals?.list(item.path).length))
        return deny('host-busy', 'The host is busy');
      this.closing = true;
      setTimeout(this.options.onIdleStop, 200);
      return null;
    }
    if (op === 'operation.status') {
      const action = this.actions.get(uuid(args.actionId));
      return action ? { ...action.receipt } : null;
    }
    if (op === 'project.list') return this.options.workspaces.items.map(({ id, name, path }) => ({ id, name, cwd: path }));
    if (op === 'project.catalog') return this.options.workspaces.items.map(({ id, name, path }) => ({
      id, name, cwd: path, sessions: this.options.history.list(id).map(session => {
        const entry = this.workersBySession.get(session.id);
        const activity = entry?.worker.status !== 'connected' ? undefined : entry.approvals.size ? 'waiting'
          : entry.phase === 'running' || entry.submission ? 'running' : undefined;
        return { ...session, activity };
      }),
    }));
    if (op === 'project.browse') return this.options.workspaces.browse(string(args.path, 4096, true));
    if (op === 'project.register') {
      const path = string(args.path, 4096);
      return this.action(args.actionId, [op, path], async receipt => {
        const item = await this.options.workspaces.register(path);
        receipt.status = 'completed';
        return { id: item.id, name: item.name, cwd: item.path };
      });
    }
    const project = await this.options.workspaces.require(string(args.projectId));
    if (this.closing) return deny('unavailable', 'SSH host is stopping');
    switch (op) {
      case 'session.list': return this.options.history.list(project.id);
      case 'session.open': {
        const sessionId = args.sessionId === undefined ? undefined : string(args.sessionId);
        const openedId = await this.action(args.actionId, [op, project.id, sessionId], async receipt => {
          const result = await this.open(project, sessionId);
          receipt.sessionId = result.session.id;
          receipt.status = 'completed';
          return result.session.id;
        });
        return this.readSession(project.id, openedId);
      }
      case 'session.state': return this.readSession(project.id, string(args.sessionId), snapshotCursor(args.afterRevision));
      case 'session.submit':
      case 'session.stop':
      case 'session.plan':
      case 'session.approve': return this.taskAction(op, project, args);
      case 'file.list': {
        const { path, entries } = await this.options.workspaces.list(project.id, string(args.path, 4096, true));
        return entries.map(entry => ({ ...entry, path: path ? `${path}/${entry.name}` : entry.name }));
      }
      case 'file.read': {
        const file = await this.options.workspaces.read(project.id, string(args.path, 4096));
        return { ...file, name: basename(file.path), size: Buffer.byteLength(file.text) };
      }
      case 'git.diff': return this.options.workspaces.diff(project.id, args.base === undefined ? undefined : string(args.base, 512));
      case 'git.fileDiff': return this.options.workspaces.fileDiff(project.id, string(args.base, 512), string(args.path, 4096));
      case 'terminal.list': return this.terminals?.list(project.path).map(terminal => this.terminalState(terminal)) ?? [];
      case 'terminal.create': {
        const size = terminalSize(args.cols, args.rows);
        const terminals = this.terminalPool();
        const createdId = await this.action(args.actionId, [op, project.id, size], async receipt => {
          const terminal = await terminals.create(project.path, size.cols, size.rows);
          receipt.terminalId = terminal.id;
          receipt.status = 'completed';
          return terminal.id;
        });
        const terminal = terminals.list(project.path).find(item => item.id === createdId);
        return terminal ? this.terminalState(terminal) : deny('unknown-terminal', 'This terminal is already closed');
      }
      case 'terminal.write': {
        const id = uuid(args.terminalId);
        const data = terminalInput(args.data);
        const pool = this.terminalFor(project, id);
        const seq = args.seq;
        if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1)
          return deny('invalid', 'Invalid terminal input sequence');
        if (seq !== (this.terminalInputSeq.get(id) ?? 0) + 1)
          return deny('stale-input', 'Terminal input changed; check the latest terminal state');
        // A failed or lost reply must never permit replay of the same input.
        this.terminalInputSeq.set(id, seq);
        pool.write(id, data);
        return null;
      }
      case 'terminal.resize': {
        const id = uuid(args.terminalId), size = terminalSize(args.cols, args.rows);
        this.terminalFor(project, id).resize(id, size.cols, size.rows);
        return null;
      }
      case 'terminal.close': {
        const id = uuid(args.terminalId);
        await this.terminalFor(project, id).close(id);
        return null;
      }
      default: return deny('unsupported', 'Unsupported SSH host operation');
    }
  }

  private terminalPool() { return this.terminals ?? deny('unavailable', 'No terminal runtime is installed on this host'); }

  private terminalState(terminal: TerminalSnapshot): SshTerminalSnapshot {
    return { ...terminal, inputSeq: this.terminalInputSeq.get(terminal.id) ?? 0 };
  }

  private terminalFor(project: HostWorkspace, id: string) {
    const terminals = this.terminalPool();
    if (!terminals.owns(project.path, id)) return deny('unknown-terminal', 'Unknown project terminal');
    return terminals;
  }

  private taskAction(op: 'session.submit' | 'session.stop' | 'session.plan' | 'session.approve', project: HostWorkspace, args: Fields) {
    const session = string(args.sessionId);
    const turn = args.turnId === null ? null : uuid(args.turnId);
    const scoped = [op, project.id, session, turn];
    const require = () => {
      this.session(project.id, session);
      const entry = this.workersBySession.get(session);
      if (entry?.releasing) return deny('busy', 'This SSH session is being released; reopen it to continue');
      if (!entry || entry.worker.status !== 'connected') return deny('unmounted', 'Open this session on the SSH host first');
      if (entry.turnId !== turn) return deny('stale-turn', 'This session has moved to a different turn');
      if (entry.worker.permissionPreset !== 'ask' && op !== 'session.stop') return deny('permission', 'Host requires Step Code Ask mode');
      return entry;
    };
    if (op === 'session.submit') {
      const message = string(args.message, 32000);
      if (message.trimStart().startsWith('/')) return deny('invalid', 'Use the supported SSH session controls for commands');
      return this.action(args.actionId, [...scoped, message], receipt => this.submit(require(), message, receipt));
    }
    if (op === 'session.plan') {
      const enabled = bool(args.enabled);
      return this.action(args.actionId, [...scoped, enabled], receipt => this.plan(require(), enabled, receipt));
    }
    if (op === 'session.stop') return this.action(args.actionId, scoped, receipt => this.stop(require(), receipt));
    const requestId = uuid(args.requestId);
    const answer = object(args.answer);
    return this.action(args.actionId, [...scoped, requestId, answer.confirmed, answer.cancelled, answer.value,
      Object.keys(answer).sort()], receipt => this.approve(require(), requestId, answer, receipt));
  }

  private session(projectId: string, sessionId: string) {
    const record = this.options.history.get(sessionId);
    if (!record || record.session.projectId !== projectId) return deny('unknown-session', 'Unknown project session');
    return record;
  }

  private async readSession(projectId: string, sessionId: string, cursor?: number): Promise<SshSessionState | null> {
    const record = this.session(projectId, sessionId);
    const saved = this.workersBySession.has(sessionId) || Boolean(await this.options.history.pathFor(record));
    const entry = this.workersBySession.get(sessionId);
    if (entry) entry.lastViewed = ++this.nextView;
    const revision = entry?.revision ?? this.nextRevision;
    if (revision === cursor) return null;
    return entry ? this.snapshot(entry) : {
      revision, session: record.session, status: saved ? record.status : 'interrupted',
      turnId: null, messages: [], approvals: [], mounted: false,
      ...(!saved ? { error: unsavedTranscript } : {}),
    };
  }

  private open(project: HostWorkspace, sessionId?: string): Promise<Resident> {
    const saved = sessionId ? this.session(project.id, sessionId) : undefined;
    const current = saved && this.workersBySession.get(saved.session.id);
    if (current?.releasing) return deny('busy', 'This SSH session is being released; reopen it to continue');
    if (current?.worker.status === 'connected') return Promise.resolve(current);
    const key = sessionId ?? randomUUID();
    const previous = this.opening.get(key);
    if (previous) return previous;
    const operation = this.allocate(project, saved).finally(() => this.opening.delete(key));
    this.opening.set(key, operation);
    return operation;
  }

  private async allocate(project: HostWorkspace, saved?: SshSessionRecord) {
    const path = saved ? await this.options.history.pathFor(saved) : undefined;
    if (saved && !path) return deny('unsaved-session', unsavedTranscript);
    const reservation = this.allocating.then(async () => {
      if (this.closing) return deny('unavailable', 'SSH host is stopping');
      if (!saved) this.options.history.checkCapacity();
      const previous = saved && this.workersBySession.get(saved.session.id);
      if (previous?.worker.status === 'disconnected') {
        previous.releasing = true;
        try { await this.release(previous); }
        finally { previous.releasing = false; }
      }
      if (this.runtimes.workers.size >= liveSessionLimit) await this.releaseIdle();
      if (this.closing) return deny('unavailable', 'SSH host is stopping');
      if (this.runtimes.workers.size >= liveSessionLimit)
        return deny('host-limit', 'Too many live SSH sessions; no saved idle session can be released');
      // prepare registers the connecting worker before its first await. Release
      // the allocation lock after registration, without waiting for startup.
      return { pending: this.openWorker(project, saved, path) };
    });
    this.allocating = reservation.then(() => {}, () => {});
    return (await reservation).pending;
  }

  private canRelease(entry: Resident) {
    return !this.closing && this.workersBySession.get(entry.session.id) === entry && entry.worker.status === 'connected'
      && entry.phase === 'idle' && this.quiet(entry);
  }

  private quiet(entry: Resident) {
    const { worker } = entry;
    return entry.phase !== 'running' && !entry.submission && !entry.command && !entry.approvals.size && !worker.operations
      && !worker.mutating && !worker.pendingModel && !worker.stopping && !worker.runActive && !worker.state?.isStreaming
      && !this.runtimes.isBusy(worker);
  }

  private async releaseIdle() {
    const candidates = [...this.workersBySession.values()].sort((a, b) => a.lastViewed - b.lastViewed);
    for (const entry of candidates) {
      const id = entry.session.id;
      if (!this.canRelease(entry) || entry.releasing || this.opening.has(id)) continue;
      const revision = entry.revision;
      entry.releasing = true;
      try {
        try {
          await this.options.history.flush();
          const record = this.options.history.get(id);
          if (record?.status !== 'idle' || !await this.options.history.pathFor(record)) continue;
          await this.runtimes.assertIdle(entry.worker, { verifyState: true, stopHost: true, stateTimeout: 1500 });
        } catch { continue; }
        if (!this.canRelease(entry) || revision !== entry.revision) continue;
        await this.release(entry);
        return;
      } finally { entry.releasing = false; }
    }
  }

  private async release(entry: Resident) {
    try { await this.runtimes.remove(entry.worker); }
    catch {
      entry.error = 'SSH session shutdown could not be confirmed. Reopen the session to retry cleanup.';
      this.advance(entry);
      return deny('cleanup-unconfirmed', 'The previous SSH session worker could not be stopped');
    }
    this.workersBySession.delete(entry.session.id);
    this.workersById.delete(entry.worker.id);
    ++this.nextRevision;
  }

  private async openWorker(project: HostWorkspace, saved: SshSessionRecord | undefined, path: string | undefined) {
    const worker = await this.runtimes.prepare(this.options.node, this.options.entry, project.path, this.options.environment, path);
    try {
      const id = worker.state?.sessionId, sessionFile = worker.state?.sessionFile;
      if (!id || !sessionFile || saved && (saved.session.id !== id || saved.sessionFile !== sessionFile)
        || !saved && this.options.history.get(id)) return deny('session-identity', 'Step Code did not confirm the expected session identity');
      if (!askMode(worker)) {
        const { commands } = await worker.rpc.request('get_commands');
        if (!Array.isArray(commands) || !commands.some(command => command?.name === 'permissions' && command.source === 'extension'))
          return deny('permission', 'This Step Code runtime does not support Ask mode');
        await worker.rpc.request('prompt', { message: '/permissions ask' }, 30000);
        if (!askMode(worker)) return deny('permission', 'Step Code did not confirm Ask mode');
      }
      if (this.closing || worker.status !== 'connected') return deny('unavailable', 'SSH host stopped while opening this session');
      if (this.workersBySession.has(id) || !saved && this.options.history.get(id))
        return deny('session-identity', 'Step Code did not confirm the expected session identity');
      const entry: Resident = { worker, session: saved?.session ?? { id, projectId: project.id, name: 'New session' },
        turnId: saved ? randomUUID() : null, phase: saved?.status === 'interrupted' ? 'interrupted' : 'idle',
        revision: ++this.nextRevision, approvals: new Map(), sessionFile, lastViewed: ++this.nextView };
      await this.persist(entry);
      if (this.closing || worker.status !== 'connected') return deny('unavailable', 'SSH host stopped while opening this session');
      this.workersBySession.set(id, entry);
      this.workersById.set(worker.id, entry);
      this.syncApprovals(entry);
      return entry;
    } catch (error) { await this.runtimes.remove(worker).catch(() => {}); throw error; }
  }

  private assertIdle(entry: Resident) {
    if (entry.command || entry.phase === 'running' || entry.submission || this.runtimes.isBusy(entry.worker))
      return deny('busy', 'Wait until this SSH session is idle');
  }

  private async submit(entry: Resident, message: string, receipt: Receipt) {
    this.assertIdle(entry);
    const { worker } = entry, turnId = randomUUID();
    const previous = { turnId: entry.turnId, phase: entry.phase, error: entry.error };
    const turn: Turn = { receipt, cancelled: false, written: false, known: false, observed: false };
    receipt.turnId = turnId;
    entry.turnId = turnId;
    entry.phase = 'running';
    entry.error = undefined;
    entry.submission = turn;
    worker.submissions++;
    this.advance(entry);
    try { await this.persist(entry); }
    catch {
      if (entry.submission === turn) {
        Object.assign(entry, previous, { submission: undefined });
        this.advance(entry);
      }
      worker.submissions--;
      return deny('storage', 'Could not record this turn on the SSH host');
    }
    if (turn.cancelled || this.closing || worker.status !== 'connected') {
      if (entry.submission === turn) entry.submission = undefined;
      turn.known = true;
      worker.submissions--;
      receipt.status = 'rejected';
      return { turnId };
    }
    turn.preflight = this.runtimes.submitPrompt(worker, { message }, true, 30000, () =>
      !turn.cancelled && !this.closing && entry.submission === turn && worker.permissionPreset === 'ask', () => {
      turn.written = true;
      receipt.status = 'dispatched';
    }).then(() => {
      turn.known = true;
      if (receipt.status === 'dispatched') receipt.status = 'delivered';
    }, error => {
      if (entry.submission !== turn || entry.turnId !== turnId) return;
      if (turn.observed) return;
      const rejected = !turn.written || error instanceof RpcCommandError;
      turn.known = rejected;
      receipt.status = rejected ? 'rejected' : 'unknown';
      if (rejected) entry.submission = undefined;
      entry.phase = turn.cancelled ? 'interrupted' : rejected ? 'failed' : 'interrupted';
      entry.error = turn.cancelled ? undefined : rejected
        ? 'Step Code could not accept the prompt. Check the host model configuration.'
        : 'Delivery was not confirmed. Check this turn before sending again.';
      this.changed(entry);
    }).finally(() => { worker.submissions--; this.advance(entry); });
    return { turnId };
  }

  private async plan(entry: Resident, enabled: boolean, receipt: Receipt) {
    this.assertIdle(entry);
    entry.command = 'plan';
    if (entry.turnId) receipt.turnId = entry.turnId;
    try {
      receipt.status = 'dispatched';
      await this.launches.set(entry.worker, 'plan', enabled);
      if (entry.worker.status !== 'connected' || entry.worker.launch?.plan !== enabled)
        return deny('unconfirmed', 'Plan mode change was not confirmed by the SSH host');
      receipt.status = 'completed';
      return null;
    } finally { entry.command = undefined; this.advance(entry); }
  }

  private async stop(entry: Resident, receipt: Receipt) {
    if (entry.command) return deny('busy', 'Wait for the previous session action');
    const { worker, submission, turnId } = entry;
    if (turnId) receipt.turnId = turnId;
    if (!submission && entry.phase !== 'running') { receipt.status = 'completed'; return null; }
    entry.command = 'stop';
    worker.stopping = true;
    try {
      if (submission) {
        submission.cancelled = true;
        if (!submission.known) await submission.preflight;
      }
      if (this.closing || worker.status !== 'connected' || entry.turnId !== turnId)
        return deny('unconfirmed', 'Stop was not confirmed by the SSH host');
      if (!entry.submission && entry.phase !== 'running') {
        receipt.status = 'completed';
        return null;
      }
      if (worker.runActive || submission?.written) {
        worker.interrupted = true;
        receipt.status = 'dispatched';
        await worker.rpc.request('abort');
        await worker.rpc.request('clear_queue');
        const native = await worker.rpc.request('get_state');
        if (worker.status !== 'connected' || entry.turnId !== turnId || native?.sessionId !== entry.session.id
          || native.isStreaming !== false || native.isCompacting !== false || native.pendingMessageCount !== 0 || worker.runActive
          || submission && !submission.known)
          return deny('unconfirmed', 'Stop was not confirmed by the SSH host');
      }
      if (submission && submission.receipt.status !== 'rejected') submission.receipt.status = submission.written ? 'completed' : 'rejected';
      entry.submission = undefined;
      entry.phase = 'interrupted';
      entry.error = undefined;
      this.clearApprovals(entry, true);
      this.changed(entry);
      receipt.status = 'completed';
      return null;
    } finally {
      entry.command = undefined;
      worker.stopping = false;
      this.advance(entry);
    }
  }

  private approve(entry: Resident, id: string, answer: Fields, receipt: Receipt) {
    if (entry.command === 'stop') return deny('busy', 'This session is stopping');
    const request = [...entry.approvals.values()].find(item => item.id === id);
    if (!request || entry.turnId !== request.turnId || request.expiresAt <= Date.now()
      || entry.worker.pendingUI.get(request.native.id) !== request.native)
      return deny('expired', 'This approval is no longer pending');
    const projected = projectSshRequest(request.native, request.id, request.expiresAt);
    const response = projected && nativeSshAnswer(request.native, projected, answer);
    if (!response) return deny('invalid', 'Invalid answer for this approval');
    receipt.turnId = request.turnId;
    receipt.status = 'dispatched';
    this.removeApproval(entry, request);
    try { this.runtimes.respondToRequest(entry.worker, response); }
    finally {
      if (entry.worker.pendingUI.get(request.native.id) === request.native)
        this.runtimes.clearRequest(entry.worker, request.native.id);
      this.changed(entry);
    }
    return null;
  }

  private event(event: RuntimeEvent) {
    const entry = this.workersById.get(event.runtimeId);
    if (!entry) return;
    const { worker } = entry;
    this.advance(entry);
    if (event.type === 'desktop_exit') {
      if (entry.submission) entry.submission.receipt.status = entry.submission.written ? 'unknown' : 'rejected';
      entry.phase = entry.phase === 'running' || entry.submission ? 'interrupted' : 'failed';
      entry.error = 'Step Code stopped on the host. Reopen the session to continue.';
      entry.submission = undefined;
      this.clearApprovals(entry);
      this.changed(entry);
      return;
    }
    if (event.type === 'agent_start') {
      if (entry.phase !== 'running' && !entry.submission) entry.turnId = randomUUID();
      entry.phase = 'running';
      entry.error = undefined;
    }
    if (entry.submission?.written && event.sessionId === entry.session.id && (event.type === 'agent_start'
      || event.type === 'message_start' && event.message?.role === 'user' && event.message.display !== false)) {
      // The headless host admits one prompt at a time and has no other sender.
      entry.submission.known = entry.submission.observed = true;
      entry.submission.receipt.status = 'delivered';
      entry.phase = 'running';
      entry.error = undefined;
    }
    // Only native settlement ends a turn; agent_end can precede retry/compaction.
    if (event.type === 'agent_settled' && !worker.runActive && !worker.busy
      && (entry.submission ? entry.submission.observed : entry.phase === 'running')) {
      if (entry.submission) {
        entry.submission.known = true;
        entry.submission.receipt.status = 'completed';
      }
      entry.submission = undefined;
      entry.phase = worker.interrupted ? 'interrupted'
        : worker.failed || event.failure ? 'failed' : taskOutcome(worker.messages) === 'interrupted' ? 'interrupted' : 'idle';
      entry.error = entry.phase === 'failed' ? 'Step Code reported a task failure on the host.' : undefined;
      this.clearApprovals(entry, true);
    }
    if (event.type === 'extension_ui_request' || event.type === 'desktop_ui_expired') this.syncApprovals(entry);
    if (event.type === 'message_start' && event.message?.role === 'user'
      || ['agent_start', 'agent_end', 'agent_settled', 'desktop_completion_review', 'extension_ui_request', 'desktop_ui_expired'].includes(event.type))
      this.changed(entry);
  }

  private removeApproval(entry: Resident, request: Approval) {
    clearTimeout(request.timer);
    if (entry.approvals.get(request.native.id) === request) entry.approvals.delete(request.native.id);
  }

  private clearApprovals(entry: Resident, clearNative = false) {
    for (const request of entry.approvals.values()) this.removeApproval(entry, request);
    if (clearNative) for (const id of entry.worker.pendingUI.keys()) this.runtimes.clearRequest(entry.worker, id);
  }

  private syncApprovals(entry: Resident) {
    const { worker, turnId } = entry;
    if (worker.status !== 'connected') { this.clearApprovals(entry); return; }
    for (const request of entry.approvals.values())
      if (worker.pendingUI.get(request.native.id) !== request.native || request.turnId !== turnId) this.removeApproval(entry, request);
    for (const [nativeId, native] of worker.pendingUI) {
      if (entry.approvals.has(nativeId)) continue;
      const id = randomUUID();
      const expiresAt = Date.now() + approvalRemaining(native);
      if (!turnId || entry.phase !== 'running' || !projectSshRequest(native, id, expiresAt)) {
        try { this.runtimes.respondToRequest(worker, { id: nativeId, cancelled: true }); } catch {}
        continue;
      }
      const lease: Approval = { id, native, turnId, expiresAt, timer: setTimeout(() => {
        if (entry.approvals.get(nativeId) !== lease) return;
        this.removeApproval(entry, lease);
        if (worker.pendingUI.get(nativeId) === native) {
          try { this.runtimes.respondToRequest(worker, { id: nativeId, cancelled: true }); } catch {}
        }
        this.changed(entry);
      }, expiresAt - Date.now()).unref() };
      entry.approvals.set(nativeId, lease);
    }
  }

  private snapshot(entry: Resident): SshSessionState {
    const { worker } = entry;
    const mounted = worker.status === 'connected';
    const approvals = mounted ? [...entry.approvals.values()].flatMap(item => {
      if (item.expiresAt <= Date.now() || item.native !== worker.pendingUI.get(item.native.id)) return [];
      const request = projectSshRequest(item.native, item.id, item.expiresAt);
      return request ? [{ request, turnId: item.turnId }] : [];
    }) : [];
    const { messages, truncated } = projectSshMessages(worker.messages);
    const model = worker.state?.model;
    return { revision: entry.revision, session: { ...entry.session }, turnId: entry.turnId,
      ...(model && [model.id, model.provider].every(value => typeof value === 'string' && /^[\w./:-]{1,128}$/.test(value))
        ? { model: { id: model.id, provider: model.provider } } : {}),
      status: approvals.length ? 'waiting' : entry.phase, messages, approvals, mounted, ...(truncated ? { truncated } : {}),
      ...(worker.launch ? { launch: { ...worker.launch, goal: undefined, review: undefined } } : {}),
      ...(entry.error ? { error: entry.error } : {}),
    };
  }

  private advance(entry: Resident) { entry.revision = ++this.nextRevision; }
  private changed(entry: Resident) {
    this.advance(entry);
    void this.persist(entry).catch(() => {});
  }

  private persist(entry: Resident) {
    const status = entry.approvals.size ? 'waiting' : entry.phase;
    const name = redactApprovalText(entry.worker.state?.sessionName || firstUserText(entry.worker.messages) || entry.session.name).slice(0, 256);
    if (entry.persisted === status && entry.session.name === name) return this.options.history.flush();
    entry.session.name = name;
    entry.persisted = status;
    return this.options.history.write({
      session: { ...entry.session }, sessionFile: entry.sessionFile, status, modifiedAt: Date.now(),
    }).catch(error => { if (entry.persisted === status) entry.persisted = undefined; throw error; });
  }

  shutdown() { return this.shuttingDown ??= this.drain(); }

  private async drain() {
    this.closing = true;
    for (const entry of this.workersBySession.values()) {
      this.clearApprovals(entry);
      if (entry.phase === 'running' || entry.submission) {
        entry.phase = 'interrupted';
        if (entry.submission) entry.submission.receipt.status = entry.submission.written ? 'unknown' : 'rejected';
        this.changed(entry);
      }
    }
    const results = await Promise.allSettled([
      this.runtimes.stopAll(), this.terminals?.stopAll(), this.options.history.flush(), ...this.opening.values(),
    ]);
    if (results.slice(0, 3).some(result => result.status === 'rejected')) throw new Error('SSH host cleanup could not be confirmed');
  }
}
