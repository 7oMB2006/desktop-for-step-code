import { createHash, randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import { redactApprovalText } from '../src/approval-presentation';
import type { Message, Model, PendingMessage, PermissionPreset, RuntimeEvent, TerminalSnapshot, UIRequest } from '../src/contracts';
import { isSessionFullAccessRisk } from '../src/full-access-risk';
import { reviewActive } from '../src/completion-review';
import { displayedUsage, updateRunMetrics, type RunMetrics } from '../src/performance';
import { emptyLaunch } from '../src/launch-state';
import { isPermissionPreset } from './permission-status';
import { reserveReview, reviewPayload } from './completion-review';
import { fileReferenceMessage, MAX_ATTACHMENTS } from './attachment-utils';
import { SshUploads } from './ssh-attachments';
import type { SshArgs } from '../src/ssh-workspace';
import {
  sshId, sshOperations, sshPromptCommand, sshProtocolVersion, sshReplyLimit, unsavedTranscript,
  type SshActionReceipt, type SshHello, type SshOperation, type SshSession, type SshSessionState, type SshTerminalSnapshot, type SshWireReply,
} from '../src/ssh-workspace';
import { LaunchControls } from './launch-controls';
import { runModelAdmin } from './ssh-model-process';
import { ModelSelections, modelThinkingLevels } from './model-selection';
import { RpcCommandError } from './runtime';
import { firstUserText, SessionRuntimes, type SessionRuntime, type WorkerTransport } from './session-runtimes';
import { SshHostHistory, type SshSessionRecord } from './ssh-host-history';
import { nativeSshAnswer, projectSshCommands, projectSshMessages, projectSshRequest, projectSshSummary } from './ssh-host-projection';
import { inspectProjectInstructions, projectInstructionsMessage } from './project-instructions';
import { SshHostWorkspaces, type HostWorkspace } from './ssh-host-workspaces';
import { TerminalSessions } from './terminal-sessions';
import { terminalInput, terminalSize } from './terminal-policy';
import { taskOutcome } from './task-outcome';

type Fields = Record<string, unknown>;
type Status = SshSessionState['status'];
type Receipt = SshActionReceipt;
type Payload = { message: string; images?: { type: 'image'; data: string; mimeType: string }[] };
type Files = ReturnType<SshUploads['take']>;
type Queued = { row: PendingMessage; files: Files; paths: string[]; language: 'zh' | 'en'; preset: PermissionPreset;
  attempt?: string; issued?: boolean };
function queuedPayload(item: Queued): Payload {
  const images = item.files.images();
  return { message: fileReferenceMessage(item.row.message, item.paths, item.language), ...(images.length ? { images } : {}) };
}
type Turn = {
  files: Files; item?: Queued;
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
  metrics?: RunMetrics | null;
  phase: Exclude<Status, 'waiting' | 'starting'>; revision: number; approvals: Map<string, Approval>;
  sessionFile: string; persisted?: Status; submission?: Turn; command?: 'plan' | 'stop' | 'model' | 'configure'; error?: string;
  controls: NonNullable<SshSessionState['controls']>; preset: PermissionPreset; queue: Queued[];
  risk?: { owner?: AbortSignal; expires: number; used: boolean };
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
  modelAdmin?: string;
  goalInput?: string;
  projectRules?: string;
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
const liveSessionLimit = 32;
const modelPart = (value: unknown): value is string => typeof value === 'string' && /^[\w./:-]{1,128}$/.test(value);
function publicModels(worker: SessionRuntime): Model[] {
  // Native model objects may carry headers and endpoints. Only send picker fields.
  return worker.models.filter(m => modelPart(m.provider) && modelPart(m.id)).slice(0, 512).map(m => ({
    id: m.id, provider: m.provider, name: m.id,
    thinkingLevels: modelThinkingLevels(m).filter(level => /^(off|minimal|low|medium|high|xhigh|max|ultra)$/.test(level)),
    ...(m.contextWindow && Number.isSafeInteger(m.contextWindow) ? { contextWindow: m.contextWindow } : {}),
    ...(m.maxTokens && Number.isSafeInteger(m.maxTokens) ? { maxTokens: m.maxTokens } : {}),
    input: m.input?.filter(kind => ['text', 'image', 'audio', 'video', 'file'].includes(kind)),
  }));
}

export class SshWorkspaceHost {
  private epoch = randomUUID();
  private nextRevision = 1;
  private nextView = 0;
  private closing = false;
  private inFlight = 0;
  private shuttingDown?: Promise<void>;
  private workersBySession = new Map<string, Resident>();
  private workersById = new Map<string, Resident>();
  private recovered = new Map<string, Queued[]>();
  private opening = new Map<string, Promise<Resident>>();
  private allocating = Promise.resolve();
  private actions = new Map<string, { fingerprint: string; receipt: Receipt; result: Promise<unknown> }>();
  private runtimes: SessionRuntimes;
  private launches: LaunchControls;
  private selections: ModelSelections;
  private uploads: SshUploads;
  private terminals?: TerminalSessions;
  private terminalInputSeq = new Map<string, number>();
  private configuring?: { id: string; owner?: AbortSignal; controller?: AbortController; done: Promise<void> };
  private readingModels?: ReturnType<typeof runModelAdmin>;

  constructor(private options: SshWorkspaceHostOptions) {
    this.uploads = new SshUploads(join(options.history.sessionRoot, '..', 'ssh-attachments'));
    this.selections = new ModelSelections(join(options.history.sessionRoot, '..', 'model-changes'), worker => {
      const entry = this.workersById.get(worker.id);
      if (entry) this.advance(entry);
    });
    this.runtimes = new SessionRuntimes(event => this.event(event), options.transport, {
      launch: () => ({ env: {}, args: ['--desktop-plan-review', '--plan-review-surface', '--desktop-clarification',
        ...(options.projectRules ? ['--extension', options.projectRules] : []),
        ...(options.goalInput ? ['--extension', options.goalInput] : [])] }),
      backgroundCommandsAvailable: () => true,
      desktopHookQueueRejected: (worker, receipt) => {
        const entry = this.workersById.get(worker.id);
        const item = entry?.queue.find(q => q.attempt === receipt);
        if (entry && item) this.hold(entry, item, 'rejected');
      },
    });
    this.launches = new LaunchControls(this.runtimes);
    if (options.terminalHost) this.terminals = new TerminalSessions(options.node, options.terminalHost, event => {
      // A detached client must not stall the PTY's bounded scrollback.
      if (event.type === 'data') this.terminals!.ack(event.id, event.seq);
      if (event.type === 'closed') this.terminalInputSeq.delete(event.id);
    }, undefined, undefined, true);
  }

  hello(): SshHello {
    return { version: sshProtocolVersion, epoch: this.epoch, platform: this.options.platform, arch: this.options.arch,
      root: this.options.workspaces.items[0].path, catalog: true, guardedPreview: true, organize: true, managed: this.options.workspaces.managed,
      ...(this.options.modelAdmin ? { modelServices: true } : {}) };
  }

  async invoke(envelope: unknown, lifetime?: AbortSignal): Promise<SshWireReply> {
    const request = object(envelope);
    const id = uuid(request.id);
    this.inFlight++;
    try {
      const op = string(request.op);
      if (!Object.hasOwn(sshOperations, op)) return deny('unsupported', 'Unsupported SSH host operation');
      if (this.closing) return deny('unavailable', 'SSH host is stopping');
      const value = await this.dispatch(op as SshOperation, object(request.args), lifetime);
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

  private models(op: SshOperation, args: Fields, owner?: AbortSignal) {
    const script = this.options.modelAdmin;
    if (!script || !this.options.workspaces.managed) return deny('unsupported', 'Unmanaged profile');
    if (op === 'models.cancel') {
      const pending = this.configuring;
      if (pending?.controller && pending.id === uuid(args.actionId) && pending.owner === owner) {
        pending.controller.abort();
        return pending.done.then(() => null);
      }
      return null;
    }
    if (op === 'models.status') {
      if (this.configuring) return deny('busy', 'Model settings are changing');
      this.readingModels ??= runModelAdmin(this.options, script, { op }).finally(() => { this.readingModels = undefined; });
      return this.readingModels.then(value => ({ ...value, locked: Boolean(this.opening.size || this.workersBySession.size) }));
    }
    const id = uuid(args.actionId);
    if (op === 'models.login' && args.region !== 'step_plan' && args.region !== 'step_plan_oversea')
      return deny('invalid', 'Invalid region');
    if (op === 'models.login' && this.actions.has(id)) return deny('action-conflict', 'Login already requested');
    return this.action(id, [op, args], receipt => {
      if (owner?.aborted || this.closing || this.configuring || this.readingModels || this.opening.size || this.workersBySession.size)
        return deny('busy', 'Stop idle session workers before changing credentials');
      const controller = op === 'models.login' ? new AbortController() : undefined;
      const cancel = () => controller?.abort();
      if (controller) owner?.addEventListener('abort', cancel, { once: true });
      let started!: (value: { flowId: string } | null) => void;
      let fail!: (error: Error) => void;
      const response = new Promise<{ flowId: string } | null>((resolve, reject) => { started = resolve; fail = reject; });
      const finish = () => {
        owner?.removeEventListener('abort', cancel);
        this.configuring = undefined;
      };
      const done = runModelAdmin(this.options, script, { ...args, op }, controller && {
        signal: controller.signal, ready: flowId => { receipt.status = 'dispatched'; started({ flowId }); },
      }).then(() => {
        finish();
        receipt.status = 'completed';
        started(null);
      }, () => {
        finish();
        receipt.status = 'rejected';
        fail(new HostError('model-config', 'Check remote model settings'));
      });
      this.configuring = { id, owner, controller, done };
      return response;
    });
  }

  private async dispatch(op: SshOperation, args: Fields, lifetime?: AbortSignal): Promise<unknown> {
    if (op === 'hello') return this.hello();
    if (args.epoch !== this.epoch) return deny('stale-host', 'SSH host restarted; reconnect before making changes');
    if (op === 'host.stop') {
      if (!this.options.workspaces.managed || !this.options.onIdleStop) return deny('unsupported', 'Manual host');
      if (this.inFlight !== 1 || this.configuring || this.opening.size || [...this.workersBySession.values()].some(entry => !this.quiet(entry, true))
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
    if (op.startsWith('models.')) return this.models(op, args, lifetime);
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
      case 'session.commands':
      case 'session.summary': {
        const id = string(args.sessionId);
        this.session(project.id, id);
        const entry = this.workersBySession.get(id);
        if (!entry || entry.releasing || entry.worker.status !== 'connected') return deny('unmounted', 'Session unavailable');
        const { worker } = entry;
        const current = () => this.workersBySession.get(id) === entry && !entry.releasing && worker.status === 'connected';
        if (op === 'session.summary') {
          const summary = await worker.rpc.request('get_desktop_summary', {}, 5000);
          if (!current()) return deny('unmounted', 'Session changed');
          return projectSshSummary(summary, id, worker.stats?.tokens?.total);
        }
        const { commands } = await worker.rpc.request('get_commands', {}, 5000);
        const next = projectSshCommands(commands, !!this.options.projectRules);
        if (!current()) return deny('unmounted', 'Session changed');
        if (JSON.stringify(next) !== JSON.stringify(entry.controls.commands)) {
          entry.controls.commands = next;
          this.advance(entry);
        }
        if (!this.options.projectRules) return { mode: 'unavailable' };
        const { mode } = await inspectProjectInstructions(project.path);
        return { mode };
      }
      case 'attachment.write':
      case 'attachment.cancel': {
        const session = string(args.sessionId);
        this.session(project.id, session);
        const scope = JSON.stringify([project.id, session]);
        if (op === 'attachment.cancel') return this.uploads.cancel(scope, lifetime, uuid(args.upload));
        if (this.workersBySession.get(session)?.worker.status !== 'connected') return deny('unmounted', 'Session is not mounted');
        return this.uploads.write(scope, lifetime, args as SshArgs<'attachment.write'>);
      }
      case 'session.organize': {
        const id = string(args.sessionId);
        const change = args.name === undefined ? { archived: bool(args.archived) } : { customName: string(args.name, 200).trim() };
        return this.action(args.actionId, [op, project.id, id, change], async receipt => {
          const record = this.session(project.id, id);
          const live = this.workersBySession.get(id);
          if (this.opening.has(id) || live?.releasing || live?.command || change.archived && live && !this.quiet(live))
            return deny('busy', 'Wait until the session is idle');
          const session = { ...record.session, ...change };
          if (change.customName) {
            session.name = session.customName = redactApprovalText(change.customName);
            delete session.untitled;
          }
          if (live) { live.session = session; this.advance(live); }
          await this.options.history.write({ ...record, session, modifiedAt: Date.now() });
          receipt.status = 'completed';
          return null;
        });
      }
      case 'session.submit':
      case 'session.configure':
      case 'session.model':
      case 'session.stop':
      case 'session.plan':
      case 'session.approve': return this.taskAction(op, project, args, lifetime);
      case 'file.search': return this.options.workspaces.search(project.id, string(args.query, 256, true));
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

  private taskAction(op: 'session.submit' | 'session.stop' | 'session.plan' | 'session.approve' | 'session.model' | 'session.configure', project: HostWorkspace, args: Fields, owner?: AbortSignal) {
    const session = string(args.sessionId);
    const turn = args.turnId === null ? null : uuid(args.turnId);
    const scoped = [op, project.id, session, turn];
    const require = (reset = false) => {
      this.session(project.id, session);
      const entry = this.workersBySession.get(session);
      if (entry?.releasing) return deny('busy', 'This SSH session is being released; reopen it to continue');
      if (!entry || entry.worker.status !== 'connected') return deny('unmounted', 'Open this session on the SSH host first');
      if (entry.turnId !== turn) return deny('stale-turn', 'This session has moved to a different turn');
      if (op !== 'session.stop' && (!reset && entry.worker.permissionPreset !== entry.preset || entry.session.archived))
        return deny('permission', 'Check session permissions and archive state');
      return entry;
    };
    if (op === 'session.submit') {
      const refs = args.attachments ?? [];
      if (!Array.isArray(refs) || refs.length > MAX_ATTACHMENTS) return deny('invalid', 'Invalid attachments');
      const message = string(args.message, 32000, refs.length > 0);
      const queue = args.queue === true;
      const language = args.language === 'zh' ? 'zh' : 'en';
      const expected = args.permission ?? 'ask';
      return this.action(args.actionId, [...scoped, message, refs, queue, expected, language], async receipt => {
        const slash = message.trimStart().startsWith('/');
        if (slash) {
          const entry = require();
          const command = sshPromptCommand(entry.controls.commands, message);
          if (!command || queue || command.name === 'init' && refs.length)
            return deny('invalid', 'Unsupported SSH command or arguments');
          if (command.name !== 'init' && (entry.worker.launch?.goalArmed || entry.worker.launch?.reviewArmed || entry.worker.launch?.ultracodeArmed))
            return deny('invalid', 'Clear pending task modes before running a command');
        }
        const paths: string[] = [], uploads: string[] = [];
        for (const ref of refs) {
          const item = object(ref);
          if ('upload' in item) uploads.push(uuid(item.upload));
          else paths.push(await this.options.workspaces.reference(project.id, string(item.path, 4096)));
        }
        const entry = require();
        if (expected !== entry.preset) return deny('permission', 'Permission changed before dispatch');
        if (!queue) this.assertIdle(entry);
        else if (!turn || entry.phase !== 'running' || entry.command || entry.queue.length >= 16 || !entry.submission?.observed)
          return deny('busy', 'This turn no longer accepts queued messages');
        const files = this.uploads.take(JSON.stringify([project.id, session]), owner, uploads);
        paths.push(...files.paths);
        const row = { id: randomUUID(), message, version: 0, attachmentCount: refs.length };
        const item: Queued = { row, files, paths, language, preset: entry.preset };
        if (!queue) return this.submit(entry, item, receipt, false);
        entry.queue.push(item);
        receipt.status = 'completed'; receipt.turnId = turn!;
        this.advance(entry);
        if (entry.worker.launch?.review?.status === 'pending')
          void entry.worker.rpc.request('desktop_completion_review_skip').catch(() => {});
        return { turnId: turn! };
      });
    }
    if (op === 'session.configure') {
      const setting = object(args.setting);
      return this.action(args.actionId, [...scoped, args.expected, setting], async receipt => {
        const reset = setting.type === 'permission' && setting.preset === 'ask';
        const entry = require(reset);
        if ((!reset && entry.preset !== args.expected) || owner?.aborted) return deny('permission', 'Permission changed');
        return this.configure(entry, setting, receipt, owner);
      });
    }
    if (op === 'session.model') {
      const provider = string(args.provider), id = string(args.modelId);
      const level = args.level === undefined ? undefined : string(args.level, 16);
      return this.action(args.actionId, [...scoped, provider, id, level], async receipt => {
        const entry = require(), { worker } = entry;
        if (entry.command || worker.mutating || worker.stopping || entry.submission && !entry.submission.observed)
          return deny('busy', 'Session is changing');
        const model = publicModels(worker).find(m => m.provider === provider && m.id === id);
        if (!model || level !== undefined && !model.thinkingLevels?.includes(level)) return deny('invalid', 'Unknown remote model or effort');
        entry.command = 'model';
        try {
          this.selections.select(worker, model, level);
          if (!entry.submission && entry.phase !== 'running' && !this.runtimes.isBusy(worker)) {
            receipt.status = 'dispatched';
            await this.selections.apply(worker);
          }
          receipt.status = 'completed';
          return null;
        } catch {
          // Keep the selection pending: a later send must confirm it before dispatch.
          return deny('unconfirmed', 'Model selection could not be confirmed');
        } finally { entry.command = undefined; this.advance(entry); }
      });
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
    if (this.configuring) return deny('busy', 'Model settings are changing');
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

  private quiet(entry: Resident, stoppingHost = false) {
    const { worker } = entry;
    return !entry.queue.length && worker.launch?.goal?.status !== 'active' && entry.phase !== 'running' && !entry.submission && !entry.command && !entry.approvals.size && !worker.operations
      && !worker.mutating && (stoppingHost || !worker.pendingModel) && !worker.stopping && !worker.runActive && !worker.state?.isStreaming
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
    if (entry.queue.length) this.recovered.set(entry.session.id, entry.queue);
    this.workersBySession.delete(entry.session.id);
    this.workersById.delete(entry.worker.id);
    ++this.nextRevision;
  }

  private async openWorker(project: HostWorkspace, saved: SshSessionRecord | undefined, path: string | undefined) {
    // Never let a restored native Goal dispatch from session_start before the resident is registered.
    const environment = !path && this.options.goalInput ? this.options.environment : { ...this.options.environment, STEP_DISABLE_GOAL: '1' };
    const worker = await this.runtimes.prepare(this.options.node, this.options.entry, project.path, environment, path);
    try {
      if (this.options.modelAdmin && !worker.models.length)
        return deny('models-required', 'Configure a model on the remote host first');
      const id = worker.state?.sessionId, sessionFile = worker.state?.sessionFile;
      if (!id || !sessionFile || saved && (saved.session.id !== id || saved.sessionFile !== sessionFile)
        || !saved && this.options.history.get(id)) return deny('session-identity', 'Step Code did not confirm the expected session identity');
      const { commands } = await worker.rpc.request('get_commands');
      const supports = (name: string) => Array.isArray(commands) && commands.some(c => c.name === name && c.source === 'extension');
      if (!askMode(worker)) {
        if (!supports('permissions'))
          return deny('permission', 'This Step Code runtime does not support Ask mode');
        await worker.rpc.request('prompt', { message: '/permissions ask --session' }, 30000);
        if (!askMode(worker)) return deny('permission', 'Step Code did not confirm Ask mode');
      }
      if (this.closing || worker.status !== 'connected') return deny('unavailable', 'SSH host stopped while opening this session');
      if (this.workersBySession.has(id) || !saved && this.options.history.get(id))
        return deny('session-identity', 'Step Code did not confirm the expected session identity');
      const entry: Resident = { worker, session: saved?.session ?? { id, projectId: project.id, name: 'New session', untitled: true },
        preset: 'ask', queue: this.recovered.get(id) ?? [], controls: { permissions: supports('permissions'),
          commands: projectSshCommands(commands, !!this.options.projectRules), modes: {
          plan: supports('plan'), goal: !path && supports('goal') && supports('_desktop_goal_input'),
          ultracode: supports('ultraloop'), review: worker.state?.desktopCompletionReview === 1,
        } },
        turnId: saved ? randomUUID() : null, phase: saved?.status === 'interrupted' ? 'interrupted' : 'idle',
        revision: ++this.nextRevision, approvals: new Map(), sessionFile, lastViewed: ++this.nextView };
      await this.persist(entry);
      if (this.closing || worker.status !== 'connected') return deny('unavailable', 'SSH host stopped while opening this session');
      this.workersBySession.set(id, entry);
      this.recovered.delete(id);
      this.workersById.set(worker.id, entry);
      this.syncApprovals(entry);
      return entry;
    } catch (error) { await this.runtimes.remove(worker).catch(() => {}); throw error; }
  }

  private assertIdle(entry: Resident) {
    if (entry.command || entry.phase === 'running' || entry.submission || this.runtimes.isBusy(entry.worker))
      return deny('busy', 'Wait until this SSH session is idle');
  }

  private async configure(entry: Resident, setting: Fields, receipt: Receipt, owner?: AbortSignal) {
    const { worker } = entry;
    if (entry.command || worker.stopping || worker.mutating) return deny('busy', 'Session is changing');
    if (setting.type === 'queue') {
      const item = entry.queue.find(q => q.row.id === uuid(setting.id));
      if (!item || item.row.version !== setting.version || item.row.sending) return deny('busy', 'Queue changed');
      if (setting.action === 'queue_edit') {
        const text = string(setting.text, 32000);
        if (text.trimStart().startsWith('/')) return deny('invalid', 'Commands cannot be queued');
        item.row.message = text; item.row.version++;
      } else if (setting.action === 'queue_remove') {
        entry.queue.splice(entry.queue.indexOf(item), 1);
        item.files.release(item.row.retry !== 'unknown');
      }
      else if (setting.action === 'queue_steer') {
        if (item.preset !== entry.preset || (item.row.retry === 'unknown' && setting.retryUnknown !== true) || reviewActive(worker.launch?.review))
          return deny('permission', 'Cannot steer this message');
        if (entry.phase !== 'running') {
          this.assertIdle(entry);
          await this.submit(entry, item, receipt, true);
          return null;
        }
        if (!entry.submission?.observed || worker.pendingModel || entry.approvals.size || entry.queue.some(q => q.row.sending))
          return deny('busy', 'Cannot steer now');
        const payload = queuedPayload(item);
        if (payload.images && !worker.state?.model?.input?.includes('image')) return deny('unsupported', 'Image input unavailable');
        entry.command = 'configure'; item.row.sending = item.row.steered = true;
        item.attempt = randomUUID();
        item.row.retry = undefined;
        const turn = entry.turnId;
        try {
          await this.runtimes.submitPrompt(worker, { ...payload, streamingBehavior: 'steer' }, false, 20000,
            () => entry.turnId === turn && entry.phase === 'running' && worker.permissionPreset === item.preset && !owner?.aborted,
            () => { item.issued = true; receipt.status = 'dispatched'; }, false, 'queue', item.attempt);
        } catch (error) {
          if (item.row.sending) this.hold(entry, item, !item.issued || error instanceof RpcCommandError ? 'rejected' : 'unknown');
          throw error;
        } finally { entry.command = undefined; this.advance(entry); this.drainQueue(entry); }
      } else return deny('invalid', 'Invalid queue action');
      this.advance(entry); receipt.status = 'completed';
      return null;
    }
    if (setting.type !== 'goal' || setting.action !== 'pause') this.assertIdle(entry);
    if (entry.queue.length || entry.approvals.size) return deny('busy', 'Resolve pending messages first');
    entry.command = 'configure';
    try {
      if (setting.type === 'compact') {
        const customInstructions = string(setting.instructions, 32000, true);
        if (!entry.controls.commands?.some(c => c.name === 'compact') || worker.pendingModel)
          return deny('unsupported', 'Compaction unavailable');
        await this.runtimes.assertIdle(worker, { verifyState: true });
        if (owner?.aborted || worker.status !== 'connected' || worker.permissionPreset !== entry.preset)
          return deny('unavailable', 'Session changed');
        receipt.status = 'dispatched';
        try { await worker.rpc.request('compact', { customInstructions }, 600000); }
        catch (error) {
          if (error instanceof RpcCommandError) receipt.status = 'rejected';
          throw error;
        }
      } else if (setting.type === 'permission') {
        const preset = setting.preset;
        if (!entry.controls.permissions || !isPermissionPreset(preset) || preset === 'full-access' && setting.confirmed !== true)
          return deny('permission', 'Permission consent required');
        if (preset === 'full-access') entry.risk = { owner, expires: Date.now() + 20000, used: false };
        receipt.status = 'dispatched';
        await worker.rpc.request('prompt', { message: `/permissions ${preset} --session` }, 20000);
        if (worker.permissionPreset !== preset || worker.status !== 'connected')
          return deny('unconfirmed', 'Permission change was not confirmed');
        entry.preset = preset;
      } else if (setting.type === 'launch') {
        const mode = setting.mode, enabled = bool(setting.enabled);
        if ((mode !== 'plan' && mode !== 'ultracode' && mode !== 'review' && mode !== 'goal') || !entry.controls.modes[mode])
          return deny('unsupported', 'Task mode unavailable');
        receipt.status = 'dispatched';
        await this.launches.set(worker, mode, enabled);
      } else if (setting.type === 'goal' && entry.controls.modes.goal && worker.launch?.goal && worker.launch.goal.id === setting.goalId) {
        receipt.status = 'dispatched';
        await this.launches.goal(worker, string(setting.action), setting.value);
      } else return deny('invalid', 'Invalid control');
      receipt.status = 'completed';
      return null;
    } finally {
      entry.risk = undefined; entry.command = undefined; this.advance(entry);
    }
  }

  private hold(entry: Resident, item: Queued, retry: 'unknown' | 'rejected') {
    item.issued = item.row.steered = item.row.sending = false;
    item.attempt = undefined;
    item.row.retry = retry;
    item.row.version++;
    this.advance(entry);
  }

  private consume(entry: Resident, item: Queued) {
    const index = entry.queue.indexOf(item);
    if (index !== -1) entry.queue.splice(index, 1);
    item.row.sending = false;
    item.files.release(false);
  }

  private settleInput(entry: Resident, turn: Turn, result: 'delivered' | 'rejected' | 'unknown') {
    if (turn.observed) return;
    if (!turn.item) turn.files.release(result === 'rejected');
    else if (result === 'delivered') this.consume(entry, turn.item);
    else if (turn.item.row.sending) this.hold(entry, turn.item, result);
  }

  private drainQueue(entry: Resident) {
    const item = entry.queue[0];
    if (!item || this.closing || entry.command || entry.phase !== 'idle' || entry.submission || item.row.retry || item.row.sending
      || entry.worker.status !== 'connected' || entry.worker.launch?.goal?.status === 'active'
      || entry.worker.permissionPreset !== item.preset || this.runtimes.isBusy(entry.worker)) return;
    if (entry.queue.some(q => q.row.sending)) return;
    void this.submit(entry, item, { status: 'accepted' }, true).catch(() => {});
  }

  private async submit(entry: Resident, item: Queued, receipt: Receipt, queued: boolean) {
    this.assertIdle(entry);
    const payload = queuedPayload(item);
    const { worker } = entry, turnId = randomUUID();
    const projectRules = item.row.message === '/init';
    const selected = projectRules ? emptyLaunch() : worker.launch && { ...worker.launch };
    let input: Record<string, unknown>;
    try { input = reviewPayload(worker, payload, selected); }
    catch {
      if (queued) this.hold(entry, item, 'rejected');
      else item.files.release(true);
      return deny('invalid', 'Review requires an ordinary task');
    }
    const previous = { turnId: entry.turnId, phase: entry.phase, error: entry.error, metrics: entry.metrics };
    if (queued) { item.row.sending = true; item.row.retry = undefined; }
    const turn: Turn = { receipt, files: item.files, item: queued ? item : undefined,
      cancelled: false, written: false, known: false, observed: false };
    receipt.turnId = turnId;
    entry.turnId = turnId;
    entry.metrics = null;
    entry.phase = 'running';
    entry.error = undefined;
    entry.submission = turn;
    worker.submissions++;
    this.advance(entry);
    try { await this.persist(entry); }
    catch {
      this.settleInput(entry, turn, 'rejected');
      if (entry.submission === turn) {
        Object.assign(entry, previous, { submission: undefined });
        this.advance(entry);
      }
      worker.submissions--;
      return deny('storage', 'Could not record this turn on the SSH host');
    }
    if (turn.cancelled || this.closing || worker.status !== 'connected') {
      this.settleInput(entry, turn, 'rejected');
      if (entry.submission === turn) entry.submission = undefined;
      turn.known = true;
      worker.submissions--;
      receipt.status = 'rejected';
      return { turnId };
    }
    let undoLaunch: (() => void) | undefined, undoReview: (() => void) | undefined;
    turn.preflight = this.selections.apply(worker).then(async () => {
      if (worker.pendingModel || turn.cancelled) throw new Error('Model selection pending');
      if (payload.images?.length && !worker.state?.model?.input?.includes('image')) throw new Error('Image input unavailable');
      const valid = () => !turn.cancelled && !this.closing && entry.submission === turn && worker.permissionPreset === entry.preset;
      const dispatched = () => { turn.written = true; receipt.status = 'dispatched'; };
      if (item.row.message.startsWith('/')) {
        // The catalog shown by the client may be stale. Recheck the live worker
        // before dispatch, never forwarding arbitrary extension handlers.
        const { commands } = await worker.rpc.request('get_commands', {}, 5000);
        const command = sshPromptCommand(projectSshCommands(commands, !!this.options.projectRules), item.row.message);
        if (!command || selected?.goalArmed || selected?.reviewArmed || selected?.ultracodeArmed)
          throw new Error('Command unavailable');
        if (command.name === 'init') input.message = await projectInstructionsMessage(worker.cwd, '/init');
      }
      undoReview = reserveReview(worker, input);
      if (!projectRules) undoLaunch = this.launches.consume(worker);
      if (selected?.goalArmed) {
        await this.runtimes.assertExecutionReady(worker);
        await this.launches.startGoal(worker, input, selected, {
          recheck: async () => { if (!valid()) throw new Error('Stale goal'); }, beforeWrite: dispatched,
        });
      } else await this.runtimes.submitPrompt(worker, this.launches.input(worker, input, selected), true, 30000, valid, dispatched);
    }).then(() => {
      turn.known = true;
      if (receipt.status === 'dispatched' && !item.row.message.startsWith('/')) receipt.status = 'delivered';
    }, error => {
      if (entry.submission !== turn || entry.turnId !== turnId) return;
      if (turn.observed) return;
      const rejected = !turn.written || error instanceof RpcCommandError;
      this.settleInput(entry, turn, rejected ? 'rejected' : 'unknown');
      if (!turn.written) { undoLaunch?.(); undoReview?.(); }
      turn.known = rejected;
      receipt.status = rejected ? 'rejected' : 'unknown';
      if (rejected) entry.submission = undefined;
      entry.phase = turn.cancelled ? 'interrupted' : rejected ? 'failed' : 'interrupted';
      entry.error = turn.cancelled ? undefined : rejected
        ? 'Step Code could not accept the prompt. Check the host model configuration.'
        : 'Delivery was not confirmed. Check this turn before sending again.';
      this.changed(entry);
    }).finally(() => { worker.submissions--; this.advance(entry); this.drainQueue(entry); });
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
      if (submission) this.settleInput(entry, submission, submission.written ? 'unknown' : 'rejected');
      for (const item of entry.queue) if (item.row.sending) this.hold(entry, item, item.issued ? 'unknown' : 'rejected');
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
    if (!event.desktopReviewPending && !event.desktopReviewContinuation) {
      const end = event.type === 'desktop_exit' || event.type === 'desktop_completion_review' && !reviewActive(worker.launch?.review);
      entry.metrics = updateRunMetrics(entry.metrics ?? null, end ? { type: 'agent_end' } : event, performance.now());
    }
    if (event.type === 'desktop_exit') {
      if (entry.submission) this.settleInput(entry, entry.submission, entry.submission.written ? 'unknown' : 'rejected');
      for (const item of entry.queue) if (!item.row.retry) this.hold(entry, item, item.issued ? 'unknown' : 'rejected');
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
    if (event.type === 'message_start' && event.sessionId === entry.session.id && event.message?.role === 'user' && event.message.display !== false) {
      const content: Message['content'] = event.message.content;
      const text = typeof content === 'string' ? content : content?.filter(b => b.type === 'text').map(b => b.text).join('\n');
      const steer = entry.queue.find(q => q.issued && q.row.steered && fileReferenceMessage(q.row.message, q.paths, q.language) === text);
      if (steer) this.consume(entry, steer);
    }
    if (entry.submission?.written && event.sessionId === entry.session.id && (event.type === 'agent_start'
      || event.type === 'message_start' && event.message?.role === 'user' && event.message.display !== false)) {
      // The headless host admits one prompt at a time and has no other sender.
      this.settleInput(entry, entry.submission, 'delivered');
      entry.submission.known = entry.submission.observed = true;
      entry.submission.receipt.status = 'delivered';
      entry.phase = 'running';
      entry.error = undefined;
    }
    // Only native settlement ends a turn; agent_end can precede retry/compaction.
    if ((event.type === 'agent_settled' || event.type === 'desktop_completion_review' && !reviewActive(worker.launch?.review))
      && !worker.runActive && !worker.busy
      && (entry.submission ? entry.submission.observed : entry.phase === 'running')) {
      if (entry.submission) {
        entry.submission.known = true;
        entry.submission.receipt.status = 'completed';
      }
      entry.submission = undefined;
      for (const item of entry.queue) if (item.row.steered) this.hold(entry, item, item.issued ? 'unknown' : 'rejected');
      entry.phase = worker.interrupted ? 'interrupted'
        : worker.failed || event.failure ? 'failed' : taskOutcome(worker.messages) === 'interrupted' ? 'interrupted' : 'idle';
      entry.error = entry.phase === 'failed' ? 'Step Code reported a task failure on the host.' : undefined;
      this.clearApprovals(entry, true);
      queueMicrotask(() => this.drainQueue(entry));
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
      if (isSessionFullAccessRisk(native)) {
        // Map only the session choice from this connection's explicit confirmation.
        const risk = entry.risk;
        const allow = risk && !risk.used && !risk.owner?.aborted && risk.expires > Date.now() && entry.command === 'configure';
        if (risk) risk.used = true;
        this.runtimes.respondToRequest(worker, allow ? { id: nativeId, value: native.options![0] } : { id: nativeId, cancelled: true });
        continue;
      }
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
    const usage = worker.stats?.contextUsage;
    const run = entry.metrics;
    const totals = run && displayedUsage(run);
    // Host and desktop clocks are unrelated. Send elapsed time and totals, never raw tool IDs or provider usage objects.
    const metrics = run && totals && (run.finishedAt !== undefined || entry.phase === 'running') ? {
      phase: run.phase, finished: run.finishedAt !== undefined,
      elapsedMs: Math.max(0, (run.finishedAt ?? performance.now()) - run.startedAt),
      usage: totals, usageReported: Object.values(totals).some(count => count > 0),
      measuredOutputTokens: run.measuredOutputTokens, measuredOutputMs: run.measuredOutputMs,
    } : undefined;
    const next = worker.pendingModel;
    return { revision: entry.revision, session: { ...entry.session }, turnId: entry.turnId,
      permission: worker.permissionPreset, controls: entry.controls, performance: metrics,
      ...(usage && Number.isFinite(usage.contextWindow) ? { contextUsage: { contextWindow: usage.contextWindow,
        percent: Number.isFinite(usage.percent) ? usage.percent : null, tokens: Number.isFinite(usage.tokens) ? usage.tokens : null } } : {}),
      queue: entry.queue.map(({ row }) => ({ ...row, message: redactApprovalText(row.message) })),
      models: publicModels(worker),
      ...(modelPart(worker.state?.thinkingLevel) ? { thinkingLevel: worker.state.thinkingLevel } : {}),
      ...(next ? { nextModel: { id: next.model.id, provider: next.model.provider, level: next.thinkingLevel } } : {}),
      ...(model && modelPart(model.id) && modelPart(model.provider)
        ? { model: { id: model.id, provider: model.provider } } : {}),
      status: approvals.length ? 'waiting' : entry.phase, messages, approvals, mounted, ...(truncated ? { truncated } : {}),
      ...(worker.launch ? { launch: { ...worker.launch,
        goal: entry.controls.modes.goal && worker.launch.goal
          ? { ...worker.launch.goal, objective: redactApprovalText(worker.launch.goal.objective) } : undefined } } : {}),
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
    const title = entry.session.customName || entry.worker.state?.sessionName || firstUserText(entry.worker.messages);
    const name = redactApprovalText(title || entry.session.name).slice(0, 256);
    if (entry.persisted === status && entry.session.name === name && !(entry.session.untitled && title)) return this.options.history.flush();
    if (title) delete entry.session.untitled;
    entry.session.name = name;
    entry.persisted = status;
    return this.options.history.write({
      session: { ...entry.session }, sessionFile: entry.sessionFile, status, modifiedAt: Date.now(),
    }).catch(error => { if (entry.persisted === status) entry.persisted = undefined; throw error; });
  }

  shutdown() { return this.shuttingDown ??= this.drain(); }

  private async drain() {
    this.closing = true;
    this.configuring?.controller?.abort();
    await Promise.allSettled([this.configuring?.done, this.readingModels]);
    for (const entry of this.workersBySession.values()) {
      this.clearApprovals(entry);
      if (entry.phase === 'running' || entry.submission) {
        entry.phase = 'interrupted';
        if (entry.submission) entry.submission.receipt.status = entry.submission.written ? 'unknown' : 'rejected';
        this.changed(entry);
      }
    }
    const results = await Promise.allSettled([
      this.runtimes.stopAll(), this.terminals?.stopAll(), this.options.history.flush(), this.selections.flush(), ...this.opening.values(),
    ]);
    if (results.slice(0, 4).some(result => result.status === 'rejected')) throw new Error('SSH host cleanup could not be confirmed');
  }
}
