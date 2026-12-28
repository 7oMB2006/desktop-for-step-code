import { createHash, randomUUID } from 'node:crypto';
import { hookHash, hookUuid, safeHookText } from './hook-runtime-actions';
import { hookObject, hookObservations, hookOrigins } from './hook-runtime-schema.mjs';
import { hookProjectPath, type HookPolicyTicket, type HookRuntimeOwner, type HookRuntimeService } from './hook-runtime-service';
import type { SessionRuntime, WorkerTransport } from './session-runtimes';
import type { HookOrigin, HookObservation, HookRuntimePayload } from '../src/hook-runtime-contract';
import type { HookCategory } from '../src/hooks-contract';
import type { RuntimeEvent } from '../src/contracts';

const approvalDeadline = 120_000;
const requestDeadline = 4_750;
const limit = 192;
const settledLifetime = 20 * 60_000;
const hookControl = new Set(['desktop_hook_ready', 'desktop_hook_event', 'desktop_hook_request', 'desktop_hook_cancel',
  'desktop_hook_approval_cancel', 'desktop_hook_ticket_cancel', 'desktop_hook_unsupported']);
const stopObservations = new Set(['run.settled', 'subagent.settled', 'goal.settled', 'cron.settled', 'workflow.settled',
  'workflow.nodeSettled', 'approval.resolved', 'context.compactionFailed']);
const goalStatuses = ['complete', 'blocked', 'paused', 'usage_limited', 'budget_limited', 'cleared'];
const settlementStatuses: Partial<Record<HookObservation, readonly string[]>> = {
  'goal.settled': goalStatuses,
  'workflow.nodeSettled': ['completed', 'cached', 'failed', 'aborted'],
  'workflow.settled': ['completed', 'failed', 'partial_failed', 'aborted', 'budget_exceeded'],
};
type Reply = { kind: 'block'; rejected?: true } | { kind: 'continue'; ticket?: string }
  | { kind: 'require-confirmation'; ticket: string }
  | { kind: 'amend'; ticket: string; changes: { path: string }; requireConfirmation?: true };
const blocked: Reply = { kind: 'block' };
interface Scope {
  sessionId: string;
  runId: string;
  source: HookOrigin;
  unattended: boolean;
  relatedSources: HookOrigin[];
  parentRunId?: string;
  parentSessionId?: string;
  lane?: string;
  goalActivity?: true;
}
interface HookRequest extends Scope {
  id: string;
  phase: 'before-tool' | 'before-prompt' | 'commit';
  candidateDigest: string;
  callId?: string;
  toolName?: string;
  path?: string;
  ticket?: string;
}
interface WorkspaceSnapshot {
  project?: string;
  registered: boolean;
  taskWorktree?: string;
}
interface WorkspaceBinding {
  snapshot: Promise<WorkspaceSnapshot | undefined>;
  lifetime: AbortController;
  observing?: Promise<WorkspaceSnapshot | undefined>;
  opened?: true;
}
interface WorkspaceLease {
  binding: WorkspaceBinding;
  snapshot: WorkspaceSnapshot;
}
interface BridgeRun {
  created: number;
  ref: string;
  nativeSessionId: string;
  sessionRef: string;
  parentRunId?: string;
  parentRunRef?: string;
  lane?: string;
  seq: number;
  tools: Map<string, { ref: string; updated: number }>;
  refs: Map<string, string>;
  lifetime: AbortController;
  workspace: WorkspaceBinding;
  started: boolean;
  interrupted?: true;
  settled?: number;
  localSessionApproval?: string;
}
interface Permit {
  request: HookRequest;
  run: BridgeRun;
  workspace: WorkspaceLease;
  policy?: HookPolicyTicket;
  expires: number;
  approvedDigest?: string;
  localGoalApproval?: string;
  localSessionApproval?: string;
}
interface BridgeSession {
  ref: string;
  worker: SessionRuntime;
  transport: WorkerTransport;
  nativeSessionId: string;
  ownerKey: string;
  lifetime: AbortController;
  closed: boolean;
  seq: number;
  runs: Map<string, BridgeRun>;
  childSessionRefs: Map<string, string>;
  permits: Map<string, Permit>;
  active: Map<string, AbortController>;
  workspace: WorkspaceBinding;
  openedOrigin?: HookOrigin;
  taskOpened?: { project: string; checkout: string };
  localGoalApproval?: string;
  previewRun?: string;
}
interface Options {
  service: HookRuntimeService;
  current(worker: SessionRuntime, transport: WorkerTransport): boolean;
  ownership(worker: SessionRuntime): string;
  workspace(worker: SessionRuntime): Promise<string | undefined>;
  registered(worker: SessionRuntime): boolean;
  requiredWorkspace?(worker: SessionRuntime): boolean;
  interactive(worker: SessionRuntime): boolean;
  externalApprovalOwner(worker: SessionRuntime): boolean;
  localSessionApproval?(worker: SessionRuntime, submitting: boolean): string | undefined;
  approve(worker: SessionRuntime, request: {
    id: string; title: string; message: string; localOnly: boolean; preformatted: boolean;
  }, signal: AbortSignal): Promise<boolean>;
  category(name: string): HookCategory;
}

const isOrigin = (value: unknown): value is HookOrigin => hookOrigins.includes(value as HookOrigin);
const legitimate = (value: unknown): value is string => safeHookText(value, 200);
const toolName = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/u.test(value);
const isUnattended = (origin: HookOrigin) => origin === 'external' || origin === 'cron' || origin === 'goal';

function scopeFrom(value: Record<string, unknown>, goalSettlement = false): Scope | undefined {
  const { sessionId, runId, source, unattended, parentRunId, parentSessionId, lane, relatedSources } = value;
  if (!legitimate(sessionId) || !hookUuid(runId) || !isOrigin(source) || typeof unattended !== 'boolean') return;
  if (relatedSources !== undefined && (!Array.isArray(relatedSources) || relatedSources.length > hookOrigins.length
    || !relatedSources.every(isOrigin))) return;
  const related = [...new Set((relatedSources ?? []) as HookOrigin[])].sort();
  const child = parentRunId !== undefined || parentSessionId !== undefined || lane !== undefined;
  if (child) {
    const sameSessionActivity = lane === undefined && parentSessionId === sessionId;
    const goalActivity = goalSettlement && source === 'goal' && sameSessionActivity;
    if (!hookUuid(parentRunId) || !legitimate(parentSessionId)
      || (!legitimate(lane) && !(sameSessionActivity && source === 'workflow' || goalActivity))
      || source !== 'subagent' && source !== 'workflow' && !goalActivity
        && !related.some(origin => origin === 'subagent' || origin === 'workflow')) return;
    return { sessionId, runId, source, unattended: unattended || isUnattended(source) || related.some(isUnattended),
      parentRunId, parentSessionId, lane: typeof lane === 'string' ? lane : undefined, relatedSources: related,
      ...(goalActivity && { goalActivity: true }) };
  }
  if (source === 'subagent' || source === 'workflow') return;
  return { sessionId, runId, source, unattended: unattended || isUnattended(source) || related.some(isUnattended), relatedSources: related };
}

function requestFrom(value: RuntimeEvent): HookRequest | undefined {
  const scope = scopeFrom(value);
  const { id, phase, candidateDigest, callId, toolName: name, path: possiblePath, ticket } = value;
  if (!scope || !hookUuid(id) || !hookHash(candidateDigest)
    || phase !== 'before-tool' && phase !== 'before-prompt' && phase !== 'commit'
    || (phase === 'commit' ? !hookUuid(ticket) : ticket !== undefined)) return;
  const tool = callId !== undefined || name !== undefined || phase === 'before-tool';
  if (tool && (!legitimate(callId) || !toolName(name) || phase === 'before-prompt') || !tool && possiblePath !== undefined) return;
  return { ...scope, id, phase, candidateDigest, ...(tool && { callId, toolName: name }),
    path: hookProjectPath(possiblePath), ticket };
}

function sameScope(left: Scope, right: Scope) {
  return left.runId === right.runId && left.sessionId === right.sessionId && left.source === right.source
    && left.unattended === right.unattended && left.lane === right.lane && left.parentSessionId === right.parentSessionId
    && left.parentRunId === right.parentRunId && left.relatedSources.join(',') === right.relatedSources.join(',');
}

function smallNumber(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? Math.min(value, 604_800_000) : undefined;
}

function oneOf(value: unknown, values: readonly string[]) {
  return typeof value === 'string' && values.includes(value) ? value : undefined;
}

export class DesktopHookBridge {
  private readonly sessions = new WeakMap<SessionRuntime, BridgeSession>();
  private readonly opened = new WeakMap<SessionRuntime, BridgeSession>();
  private readonly ready = new WeakSet<WorkerTransport>();
  private readonly suspendedWorkspaces = new WeakSet<SessionRuntime>();
  private readonly sessionRefs = new Map<string, string>();

  constructor(private readonly options: Options) {}

  private runtimeCurrent(session: BridgeSession) {
    const { worker, transport, nativeSessionId } = session;
    return !session.closed && this.sessions.get(worker) === session && worker.state?.sessionId === nativeSessionId
      && worker.rpc === transport && this.options.current(worker, transport);
  }

  private current(session: BridgeSession) {
    return this.runtimeCurrent(session) && this.options.ownership(session.worker) === session.ownerKey;
  }

  private lease(worker: SessionRuntime, transport: WorkerTransport, rootSessionId: string) {
    if (worker.state?.sessionId !== rootSessionId || !this.options.current(worker, transport)) return;
    let session = this.sessions.get(worker);
    if (session && !this.current(session)) { this.cancel(worker); session = undefined; }
    if (!session) {
      let ref = this.sessionRefs.get(rootSessionId);
      if (!ref) { ref = randomUUID(); this.sessionRefs.set(rootSessionId, ref); }
      if (this.sessionRefs.size > 512) this.sessionRefs.delete(this.sessionRefs.keys().next().value!);
      session = { ref, worker, transport, nativeSessionId: rootSessionId, ownerKey: this.options.ownership(worker),
        lifetime: new AbortController(), closed: false, seq: 0, runs: new Map(), childSessionRefs: new Map(),
        permits: new Map(), active: new Map(),
        workspace: { snapshot: this.readWorkspace(worker), lifetime: new AbortController() } };
      this.sessions.set(worker, session);
    }
    return session;
  }

  private workspaceIdentityCurrent(worker: SessionRuntime, snapshot: WorkspaceSnapshot) {
    const required = this.options.requiredWorkspace?.(worker);
    return this.options.registered(worker) === snapshot.registered && (required
      ? snapshot.registered && !!snapshot.taskWorktree && worker.cwd === snapshot.taskWorktree
      : snapshot.taskWorktree === undefined);
  }

  private async readWorkspace(worker: SessionRuntime): Promise<WorkspaceSnapshot | undefined> {
    if (this.suspendedWorkspaces.has(worker)) return;
    const required = this.options.requiredWorkspace?.(worker), registered = this.options.registered(worker);
    const taskWorktree = required ? worker.cwd : undefined;
    if (required && (!registered || !taskWorktree)) return;
    try {
      const project = await this.options.workspace(worker);
      const snapshot = { project, registered, taskWorktree };
      if (!this.suspendedWorkspaces.has(worker)
        && this.workspaceIdentityCurrent(worker, snapshot) && (!registered || project)) return snapshot;
    } catch { /* An unavailable registered directory is not an independent session. */ }
  }

  private workspaceCurrent(session: BridgeSession, workspace: WorkspaceLease, detached = false) {
    return (detached || this.current(session)) && session.workspace === workspace.binding
      && !workspace.binding.lifetime.signal.aborted
      && !this.suspendedWorkspaces.has(session.worker)
      && this.workspaceIdentityCurrent(session.worker, workspace.snapshot);
  }

  private bindWorkspace(session: BridgeSession, snapshot: WorkspaceBinding['snapshot']) {
    const previous = session.workspace;
    const binding: WorkspaceBinding = { snapshot, lifetime: new AbortController() };
    session.workspace = binding;
    previous.lifetime.abort();
    session.localGoalApproval = undefined;
    session.permits.clear();
    return binding;
  }

  suspendWorkspace(worker: SessionRuntime) {
    if (this.suspendedWorkspaces.has(worker)) return;
    this.suspendedWorkspaces.add(worker);
    const session = this.sessions.get(worker);
    if (session) this.bindWorkspace(session, Promise.resolve(undefined));
    const opened = this.opened.get(worker);
    if (opened && opened !== session) opened.workspace.lifetime.abort();
  }

  resumeWorkspace(worker: SessionRuntime) {
    if (!this.suspendedWorkspaces.delete(worker)) return;
    const session = this.sessions.get(worker);
    if (!session || !this.current(session)) return;
    this.bindWorkspace(session, this.readWorkspace(worker));
    this.observeOpened(session);
  }

  private async sameWorkspace(session: BridgeSession, workspace: WorkspaceLease, detached = false) {
    if (!this.workspaceCurrent(session, workspace, detached)) return false;
    const current = await this.readWorkspace(session.worker);
    return !!current && current.project === workspace.snapshot.project && this.workspaceCurrent(session, workspace, detached);
  }

  private async refreshWorkspace(session: BridgeSession, valid: () => boolean): Promise<WorkspaceLease | undefined> {
    const previous = session.workspace;
    const [known, snapshot] = await Promise.all([previous.snapshot, this.readWorkspace(session.worker)]);
    if (!snapshot || !valid() || previous !== session.workspace || !this.workspaceIdentityCurrent(session.worker, snapshot)) return;
    if (known && known.project === snapshot.project && known.taskWorktree === snapshot.taskWorktree) {
      if (known.registered !== snapshot.registered) previous.snapshot = Promise.resolve(snapshot);
      if (!previous.opened) this.observeOpened(session);
      return { binding: previous, snapshot };
    }
    // A normal registration/removal changes the scope on a still resident
    // worker. A replaced or unverifiable registered directory does not.
    if (known?.taskWorktree !== undefined || known?.project && (snapshot.project || !known.registered)) return;
    const binding = this.bindWorkspace(session, Promise.resolve(snapshot));
    this.observeOpened(session);
    return { binding, snapshot };
  }

  private withProject(session: BridgeSession, binding: WorkspaceBinding, call: (workspace: WorkspaceLease) => void) {
    const epoch = this.options.service.epoch;
    void binding.snapshot.then(async snapshot => {
      if (!snapshot?.project || epoch !== this.options.service.epoch) return;
      const workspace = { binding, snapshot };
      if (!this.workspaceCurrent(session, workspace)) return;
      // Events from one runtime burst share the same identity check and keep
      // their delivery order. Policy preflight and commit always read afresh.
      if (!binding.observing) {
        const pending = this.readWorkspace(session.worker);
        binding.observing = pending;
        void pending.then(() => { if (binding.observing === pending) binding.observing = undefined; });
      }
      const current = await binding.observing;
      if (current?.project === snapshot.project && epoch === this.options.service.epoch
        && this.workspaceCurrent(session, workspace)) call(workspace);
    }).catch(() => {});
  }

  private observeOpened(session: BridgeSession) {
    const origin = session.openedOrigin;
    if (!origin) return;
    this.withProject(session, session.workspace, workspace => {
      if (workspace.binding.opened) return;
      workspace.binding.opened = true;
      const { project, taskWorktree } = workspace.snapshot;
      if (taskWorktree !== undefined) {
        // A suspended workspace can resume unchanged after a failed membership write.
        if (session.taskOpened?.project === project && session.taskOpened?.checkout === taskWorktree) return;
        session.taskOpened = { project: project!, checkout: taskWorktree };
      }
      this.options.service.observe(this.owner(session, workspace, origin), 'session.opened', {});
    });
  }

  sessionOpened(worker: SessionRuntime, origin: HookOrigin) {
    const sessionId = worker.state?.sessionId;
    if (!sessionId) return;
    const session = this.lease(worker, worker.rpc, sessionId);
    if (!session || this.opened.get(worker) === session) return;
    this.opened.set(worker, session);
    session.openedOrigin = origin;
    this.observeOpened(session);
  }

  private cancelActivity(session: BridgeSession) {
    session.localGoalApproval = undefined;
    session.lifetime.abort();
    for (const call of session.active.values()) call.abort();
    for (const run of session.runs.values()) run.lifetime.abort();
    session.active.clear();
    session.permits.clear();
  }

  interrupt(worker: SessionRuntime) {
    const session = this.sessions.get(worker);
    if (!session) return;
    for (const run of session.runs.values()) if (!run.settled) run.interrupted = true;
    this.cancelActivity(session);
    session.lifetime = new AbortController();
  }

  remoteOwnershipChanged(worker: SessionRuntime) {
    const previous = this.sessions.get(worker);
    if (!previous) return;
    const ownerKey = this.options.ownership(worker);
    if (!this.runtimeCurrent(previous) || previous.ownerKey === 'external' || ownerKey === 'external') {
      this.cancel(worker);
      return;
    }
    if (previous.ownerKey === ownerKey) return;
    // Remote attachment does not restart Step. Keep its run lineage but give
    // the new owner no pending approvals, permits or queued Hook effects.
    const runs = new Map([...previous.runs].map(([id, run]) => [id, { ...run,
      lifetime: run.lifetime.signal.aborted ? run.lifetime : new AbortController() }]));
    const session: BridgeSession = { ...previous, ownerKey, runs, lifetime: new AbortController(),
      active: new Map(), permits: new Map(), localGoalApproval: undefined };
    this.sessions.set(worker, session);
    if (this.opened.get(worker) === previous) this.opened.set(worker, session);
    previous.closed = true;
    this.cancelActivity(previous);
    if (!session.workspace.opened) this.observeOpened(session);
  }

  cancel(worker: SessionRuntime, terminal = false) {
    const session = this.sessions.get(worker);
    if (session) {
      this.sessions.delete(worker);
      session.closed = true;
      this.cancelActivity(session);
    }
    if (!terminal) return;
    const opened = this.opened.get(worker);
    if (!opened) return;
    this.opened.delete(worker);
    const ownerKey = (session ?? opened).ownerKey;
    const origin: HookOrigin = worker.cronGated ? 'cron' : ownerKey === 'external' ? 'external' : ownerKey === 'remote' ? 'remote' : 'local';
    const binding = opened.workspace, epoch = this.options.service.epoch;
    void binding.snapshot.then(async snapshot => {
      if (!snapshot?.project || !binding.opened) return;
      const workspace = { binding, snapshot };
      if (await this.sameWorkspace(opened, workspace, true) && epoch === this.options.service.epoch)
        this.options.service.observe(this.owner(opened, workspace, origin, undefined, undefined, true), 'session.closed', {});
    }).catch(() => {});
  }

  private owner(session: BridgeSession, workspace: WorkspaceLease, origin: HookOrigin, run?: BridgeRun, scope?: Scope,
    detached = false, signal?: AbortSignal, observationOnly = false): HookRuntimeOwner {
    const lifetime = detached ? new AbortController().signal : run && !observationOnly
      ? AbortSignal.any([run.lifetime.signal, session.lifetime.signal]) : session.lifetime.signal;
    const signals = [lifetime, workspace.binding.lifetime.signal, ...(signal ? [signal] : [])];
    const { project, taskWorktree } = workspace.snapshot;
    return { projectRef: project!, rawSessionId: session.nativeSessionId, sessionRef: run?.sessionRef ?? session.ref,
      runRef: run?.ref, parentRunRef: run?.parentRunRef, origin, unattended: scope?.unattended ?? isUnattended(origin),
      relatedOrigins: scope?.relatedSources, signal: AbortSignal.any(signals),
      ...(taskWorktree !== undefined && { taskWorktree, verifyTaskWorkspace: () => this.sameWorkspace(session, workspace, detached) }),
      ...(observationOnly && { observationOnly: true }),
      next: () => run ? ++run.seq : ++session.seq,
      current: () => this.workspaceCurrent(session, workspace, detached) && (!run || session.runs.get(scope!.runId) === run
        && (observationOnly ? run.interrupted === true : !run.lifetime.signal.aborted)) };
  }

  private scopeRun(session: BridgeSession, scope: Scope, create: boolean, terminalAfterStop = false) {
    let parent: BridgeRun | undefined;
    if (scope.parentSessionId) {
      parent = session.runs.get(scope.parentRunId!);
      const sameSessionActivity = scope.lane === undefined
        && (scope.source === 'workflow' || scope.goalActivity && scope.sessionId === session.nativeSessionId);
      if (!parent || parent.nativeSessionId !== scope.parentSessionId
        || parent.lifetime.signal.aborted && !(terminalAfterStop && parent.interrupted)
        || !parent.started || scope.sessionId === scope.parentSessionId && !sameSessionActivity
        || scope.runId === scope.parentRunId) return;
    } else if (scope.sessionId !== session.nativeSessionId) return;
    let run = session.runs.get(scope.runId);
    if (run && (run.nativeSessionId !== scope.sessionId || run.parentRunId !== scope.parentRunId || run.lane !== scope.lane)) return;
    if (!run && create) {
      const now = Date.now(), pinned = new Set<BridgeRun>();
      const pinAncestry = (candidate: BridgeRun | undefined) => {
        while (candidate && !pinned.has(candidate)) {
          pinned.add(candidate);
          candidate = candidate.parentRunId ? session.runs.get(candidate.parentRunId) : undefined;
        }
      };
      // A background run can outlive its settled parent. Keep its private
      // ancestry until the live work (or the incoming child admission) ends.
      pinAncestry(parent);
      for (const active of session.runs.values()) {
        if (!active.settled && !active.lifetime.signal.aborted
          && (active.started || active.created >= now - approvalDeadline - requestDeadline)) pinAncestry(active);
      }
      for (const [id, previous] of session.runs) {
        if (!pinned.has(previous) && previous.settled && previous.settled < now - settledLifetime) {
          previous.lifetime.abort();
          session.runs.delete(id);
        }
      }
      if (session.runs.size >= limit) {
        const stale = [...session.runs].find(([, candidate]) => !pinned.has(candidate)
          && (candidate.settled || !candidate.started && candidate.created < now - approvalDeadline - requestDeadline));
        if (!stale) return;
        stale[1].lifetime.abort(); session.runs.delete(stale[0]);
      }
      const sessionRef = !parent ? session.ref : scope.sessionId === parent.nativeSessionId ? parent.sessionRef
        : this.childSessionRef(session, scope.sessionId);
      run = { created: now, ref: randomUUID(), nativeSessionId: scope.sessionId, sessionRef,
        parentRunId: scope.parentRunId, parentRunRef: parent?.ref, lane: scope.lane, seq: 0, tools: new Map(),
        refs: new Map(), lifetime: new AbortController(), workspace: parent?.workspace ?? session.workspace, started: false };
      session.runs.set(scope.runId, run);
    }
    return run;
  }

  private childSessionRef(session: BridgeSession, nativeId: string) {
    const refs = session.childSessionRefs;
    const ref = refs.get(nativeId) ?? randomUUID();
    refs.delete(nativeId);
    refs.set(nativeId, ref);
    if (refs.size > limit) refs.delete(refs.keys().next().value!);
    return ref;
  }

  private prune(session: BridgeSession) {
    const time = Date.now();
    for (const [key, permit] of session.permits) if (permit.expires <= time || permit.run.lifetime.signal.aborted)
      session.permits.delete(key);
  }

  private send(transport: WorkerTransport, id: string, decision: Reply) {
    try { transport.hookDecision?.(id, decision); } catch { /* Transport already left this generation. */ }
  }

  receive(worker: SessionRuntime, transport: WorkerTransport, value: RuntimeEvent) {
    if (value.type === 'extension_ui_request' && Object.hasOwn(value, 'desktopHook')) {
      if (this.ready.has(transport)) this.nativeApproval(worker, transport, value);
      else if (legitimate(value.id)) try { transport.respond({ id: value.id, cancelled: true }); } catch {}
      return true;
    }
    if (!hookControl.has(value.type) && !value.type.startsWith('desktop_hook_')) return false;
    if (value.version !== 1 || !transport.hookDecision) return true;
    if (value.type === 'desktop_hook_ready') { this.ready.add(transport); return true; }
    if (!this.ready.has(transport)) {
      if (value.type === 'desktop_hook_request' && hookUuid(value.id)) this.send(transport, value.id, blocked);
      return true;
    }
    const root = worker.state?.sessionId;
    const session = root && this.lease(worker, transport, root);
    if (!session) {
      if (value.type === 'desktop_hook_request' && hookUuid(value.id)) this.send(transport, value.id, blocked);
      return true;
    }
    if (session.previewRun && value.runId === session.previewRun
      && (value.source !== 'goal' || value.relatedSources?.length || value.parentRunId))
      session.previewRun = undefined;
    if (value.type === 'desktop_hook_request') {
      if (!hookUuid(value.id)) return true;
      const request = requestFrom(value);
      if (!request || session.active.size >= limit || session.active.has(value.id)) this.send(transport, value.id, blocked);
      else this.startRequest(session, request);
    } else if (value.type === 'desktop_hook_event') this.observe(session, value);
    else if (value.type === 'desktop_hook_unsupported') this.unsupported(session, value);
    else if (value.type === 'desktop_hook_ticket_cancel' && hookUuid(value.ticket)) session.permits.delete(value.ticket);
    else if (hookUuid(value.id)) session.active.get(value.id)?.abort();
    return true;
  }

  async ensureAdmission(worker: SessionRuntime, origin: HookOrigin) {
    if (worker.stopping) throw new Error('hooks:unavailable');
    const required = this.options.requiredWorkspace?.(worker) === true;
    const ready = this.ready.has(worker.rpc);
    if (ready && !required) return;
    const unavailable = required ? 'hooks:unavailable' : 'hooks:unsupported';
    const root = worker.state?.sessionId;
    const session = root && this.lease(worker, worker.rpc, root);
    if (!session) throw new Error(unavailable);
    const epoch = this.options.service.epoch;
    const valid = () => !worker.stopping && this.current(session) && epoch === this.options.service.epoch;
    const workspace = await this.refreshWorkspace(session, valid);
    if (!workspace || !valid() || !this.workspaceCurrent(session, workspace)
      || required && workspace.snapshot.taskWorktree === undefined) throw new Error(unavailable);
    if (ready || !workspace.snapshot.project) return;
    const owner = this.owner(session, workspace, origin);
    if (!await this.options.service.before(owner, 'prompt.beforeSubmit', {}, false)
      || !await this.options.service.before(owner, 'tool.beforeExecute', {}, false)
      || !await this.sameWorkspace(session, workspace) || !valid()) throw new Error('hooks:unsupported');
  }

  issueLocalGoalApproval(worker: SessionRuntime, transport: WorkerTransport) {
    const id = worker.state?.sessionId;
    if (!id || worker.stopping || worker.cronGated || !this.ready.has(transport)
      || this.options.ownership(worker) !== 'local') return;
    const session = this.lease(worker, transport, id);
    if (session) {
      session.previewRun = undefined;
      return session.localGoalApproval = randomUUID();
    }
  }

  localGoalPreviewRun(worker: SessionRuntime) {
    const session = this.sessions.get(worker);
    if (!session?.previewRun || !session.localGoalApproval || session.ownerKey !== 'local'
      || worker.stopping || worker.cronGated || !this.current(session)) return;
    const run = session.runs.get(session.previewRun);
    if (run?.started && !run.settled && !run.lifetime.signal.aborted && run.workspace === session.workspace)
      return run.ref;
  }

  private localGoalApprovalCurrent(session: BridgeSession, token: unknown) {
    return hookUuid(token) && token === session.localGoalApproval && session.ownerKey === 'local'
      && !session.worker.cronGated && this.options.interactive(session.worker);
  }

  private startRequest(session: BridgeSession, request: HookRequest) {
    const active = new AbortController();
    session.active.set(request.id, active);
    const signal = AbortSignal.any([session.lifetime.signal, active.signal, AbortSignal.timeout(requestDeadline)]);
    const send = (decision: Reply) => {
      if (session.active.get(request.id) !== active) return;
      session.active.delete(request.id);
      if (!active.signal.aborted) this.send(session.transport, request.id, decision);
    };
    const expired = () => send(blocked);
    signal.addEventListener('abort', expired, { once: true });
    void this.request(session, request, signal).then(send, () => send(blocked))
      .finally(() => signal.removeEventListener('abort', expired));
  }

  private async request(session: BridgeSession, request: HookRequest, signal: AbortSignal): Promise<Reply> {
    if (signal.aborted || session.worker.stopping || !this.current(session)) return blocked;
    const epoch = this.options.service.epoch;
    const active = () => !signal.aborted && !session.worker.stopping && this.current(session)
      && epoch === this.options.service.epoch;
    const workspace = await this.refreshWorkspace(session, active);
    if (!workspace || !active() || !this.workspaceCurrent(session, workspace)) return blocked;
    const { binding, snapshot: { project } } = workspace;
    const run = this.scopeRun(session, request, request.phase === 'before-prompt');
    // An ordinary run may finish independently after explicit removal, but
    // neither it nor a managed task can inherit another workspace's policy.
    if (!run || run.settled || project && run.workspace !== binding || request.phase === 'before-tool' && !run.started) return blocked;
    if (request.phase === 'before-prompt' && !run.started && session.ownerKey === 'local'
      && request.source === 'external' && request.unattended && !request.parentRunId && !request.relatedSources.length)
      run.localSessionApproval ??= this.options.localSessionApproval?.(session.worker, true);
    const valid = () => active() && this.workspaceCurrent(session, workspace) && !run.settled
      && session.runs.get(request.runId) === run && !run.lifetime.signal.aborted;
    const stillBound = async () => valid() && await this.sameWorkspace(session, workspace) && valid();
    if (!valid()) return blocked;
    const owner = project && this.owner(session, workspace, request.source, run, request, false, signal);
    this.prune(session);
    if (request.phase === 'commit') {
      const permit = session.permits.get(request.ticket!);
      if (!permit || permit.run !== run || permit.workspace.binding !== binding || permit.workspace.snapshot.project !== project
        || !sameScope(permit.request, request)
        || permit.request.callId !== request.callId || permit.request.toolName !== request.toolName) return blocked;
      session.permits.delete(request.ticket!);
      const localApprovalCurrent = () => !permit.localGoalApproval && !permit.localSessionApproval
        || !!permit.approvedDigest && permit.expires > Date.now() && valid()
          && (permit.localSessionApproval ? this.options.localSessionApproval?.(session.worker, false) === permit.localSessionApproval
            : this.localGoalApprovalCurrent(session, permit.localGoalApproval));
      const expectedDigest = permit.approvedDigest ?? (permit.policy?.path ? undefined : permit.request.candidateDigest);
      if (permit.policy?.requireConfirmation && !permit.approvedDigest
        || !localApprovalCurrent()
        || request.path !== (permit.policy?.path ?? permit.request.path)
        || expectedDigest && request.candidateDigest !== expectedDigest) return blocked;
      if (owner && (!permit.policy || !await this.options.service.revalidate(owner, permit.policy))) return blocked;
      if (!localApprovalCurrent() || !await stillBound() || !localApprovalCurrent()) return blocked;
      return { kind: 'continue' };
    }
    if (session.permits.size >= limit) return blocked;
    const rawName = request.toolName;
    const payload: HookRuntimePayload = rawName ? {
      category: this.options.category(rawName), toolName: rawName,
      ...(request.callId && { toolRef: this.toolRef(run, request.callId) }),
      ...(request.path && { projectPath: request.path }),
    } : {};
    let rejected = false;
    const policy = owner ? await this.options.service.before(owner,
      request.phase === 'before-tool' ? 'tool.beforeExecute' : 'prompt.beforeSubmit', payload, undefined,
      request.phase === 'before-prompt' ? () => { rejected = true; } : undefined) : undefined;
    if ((owner ? !policy || !await stillBound() : !valid()) || session.permits.size >= limit) {
      // Cancellation, timeout and stale ownership deny execution without parking a draft as explicitly rejected.
      const confirmedRejection = rejected && await stillBound();
      if (request.phase === 'before-prompt' && !run.started) run.settled = Date.now();
      return confirmedRejection ? { kind: 'block', rejected: true } : blocked;
    }
    const ticket = randomUUID();
    session.permits.set(ticket, { request, run, workspace, policy, expires: Date.now() + approvalDeadline + 3_000 });
    if (policy?.path) return { kind: 'amend', ticket, changes: { path: policy.path },
      ...(policy.requireConfirmation && { requireConfirmation: true }) };
    return policy?.requireConfirmation ? { kind: 'require-confirmation', ticket } : { kind: 'continue', ticket };
  }

  private nativeApproval(worker: SessionRuntime, transport: WorkerTransport, event: RuntimeEvent) {
    if (!hookUuid(event.id)) return;
    const id = event.id;
    const respond = (confirmed: boolean) => {
      try { transport.respond({ id, ...(confirmed ? { confirmed: true } : { cancelled: true }) }); } catch {}
    };
    const raw = event.desktopHook;
    const sessionId = worker.state?.sessionId;
    const session = sessionId && this.lease(worker, transport, sessionId);
    if (!session || !hookObject(raw) || raw.version !== 1 || !hookUuid(raw.ticket) || !hookHash(raw.candidateDigest)
      || event.method !== 'confirm' || !safeHookText(event.title, 160) || typeof event.message !== 'string'
      || event.message.length > 12_000 || /[\x00-\x08\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(event.message)) {
      respond(false); return;
    }
    this.prune(session);
    const scope = scopeFrom(raw), permit = session.permits.get(raw.ticket), path = hookProjectPath(raw.path);
    const hookChanged = !!(permit?.policy?.requireConfirmation || permit?.policy?.path);
    const nativeExternal = () => !hookChanged && raw.nativeApproval === true && scope?.source === 'external'
      && !scope.parentRunId && !scope.relatedSources.some(source => source === 'cron' || source === 'goal')
      && session.ownerKey === 'external' && this.options.externalApprovalOwner(worker);
    const nativeSession = () => !hookChanged && raw.nativeApproval === true && scope?.source === 'external'
      && !scope.parentRunId && !scope.relatedSources.length && session.ownerKey === 'local'
      && permit?.request.phase === 'before-tool' && !!permit.run.localSessionApproval
      && permit.run.localSessionApproval === this.options.localSessionApproval?.(worker, false);
    const nativeGoal = () => !hookChanged && raw.nativeApproval === true && scope?.source === 'goal'
      && !scope.parentRunId && scope.relatedSources.length === 0 && permit?.request.phase === 'before-tool'
      && this.localGoalApprovalCurrent(session, raw.localGoalApproval);
    const localGoal = nativeGoal();
    const localOnly = hookChanged || localGoal || nativeSession();
    const valid = () => !!scope && !!permit && (!scope.unattended || nativeExternal() || nativeGoal() || nativeSession()) && !worker.stopping
      && !permit.run.settled && !permit.run.lifetime.signal.aborted
      && session.permits.get(raw.ticket as string) === permit && permit.expires > Date.now() && this.current(session)
      && this.workspaceCurrent(session, permit.workspace)
      && (permit.policy === undefined || permit.policy.epoch === this.options.service.epoch) && (!hookChanged || this.options.interactive(worker));
    if (!scope || !permit || !valid() || !sameScope(permit.request, scope) || raw.callId !== permit.request.callId
      || path !== (permit.policy?.path ?? permit.request.path)
      || !permit.policy?.path && raw.candidateDigest !== permit.request.candidateDigest
      || permit.approvedDigest || permit.localGoalApproval || permit.localSessionApproval || session.active.has(id) || session.active.size >= limit) { respond(false); return; }
    if (localGoal) permit.localGoalApproval = raw.localGoalApproval as string;
    if (nativeSession()) permit.localSessionApproval = permit.run.localSessionApproval;
    const active = new AbortController();
    session.active.set(id, active);
    const signal = AbortSignal.any([active.signal, permit.run.lifetime.signal, session.lifetime.signal, this.options.service.signal,
      permit.workspace.binding.lifetime.signal, AbortSignal.timeout(approvalDeadline)]);
    const pulse = setInterval(() => { if (!valid()) active.abort(); }, 300);
    pulse.unref();
    const { title, message } = event;
    void (async () => {
      const current = async () => !signal.aborted && valid() && await this.sameWorkspace(session, permit.workspace)
        && !signal.aborted && valid();
      const approved = await current() && await this.options.approve(worker, { id, title, message, localOnly, preformatted: hookChanged }, signal);
      const ok = approved && await current();
      if (ok) permit.approvedDigest = raw.candidateDigest as string;
      else session.permits.delete(raw.ticket as string);
      respond(ok);
    })().catch(() => { session.permits.delete(raw.ticket as string); respond(false); })
      .finally(() => { clearInterval(pulse); session.active.delete(id); });
  }

  private toolRef(run: BridgeRun, id: string) {
    const existing = run.tools.get(id);
    if (existing) return existing.ref;
    if (run.tools.size >= 256) return;
    const ref = randomUUID();
    run.tools.set(id, { ref, updated: 0 });
    return ref;
  }

  private eventRef(run: BridgeRun, id: string) {
    const previous = run.refs.get(id);
    if (previous) return previous;
    if (run.refs.size >= 128) return;
    const ref = randomUUID();
    run.refs.set(id, ref);
    return ref;
  }

  private projectPayload(type: HookObservation, raw: Record<string, unknown>, run: BridgeRun): HookRuntimePayload | undefined {
    const { callId, toolName: name, status, path, turn, durationMs, kind, outcome } = raw;
    const elapsedMs = smallNumber(durationMs);
    if (type === 'tool.finished' || type === 'tool.progress') {
      if (!legitimate(callId) || !toolName(name)) return;
      const toolRef = this.toolRef(run, callId);
      const phase = type === 'tool.progress' ? oneOf(raw.phase, ['announced', 'updated', 'ended', 'finished']) : undefined;
      if (!toolRef || type === 'tool.progress' && !phase) return;
      if (phase === 'updated') {
        const handle = run.tools.get(callId)!;
        const now = Date.now();
        if (now - handle.updated < 250) return;
        handle.updated = now;
      }
      return { toolRef, toolName: name, category: this.options.category(name),
        ...(phase && { phase: phase === 'finished' ? 'ended' : phase as 'announced' | 'updated' | 'ended' }),
        ...(hookProjectPath(path) && { projectPath: hookProjectPath(path) }),
        ...(oneOf(status, ['blocked', 'failed', 'completed']) && {
          outcome: status === 'blocked' ? 'not_executed' : status === 'failed' ? 'reported_error' : 'returned',
        }) };
    }
    if (type === 'approval.requested' || type === 'approval.resolved') return {
      ...(legitimate(callId) && { toolRef: this.toolRef(run, callId) }),
      status: type === 'approval.requested' ? oneOf(kind, ['tool', 'prompt']) : oneOf(outcome, ['approved', 'denied', 'cancelled']),
    };
    if (type === 'turn.started' || type === 'turn.finished') return { turn: smallNumber(turn), elapsedMs };
    if (type === 'context.compacted' || type === 'context.compactionFailed') return {
      status: oneOf(status, ['completed', 'failed', 'cancelled']),
      kind: oneOf(kind, ['manual', 'overflow', 'threshold']), elapsedMs,
    };
    const ref = raw.ref ?? raw.laneId ?? raw.nodeId ?? raw.jobId ?? raw.goalId ?? raw.workflowId;
    const projectedStatus = oneOf(status, settlementStatuses[type]
      ?? ['queued', 'active', 'started', 'completed', 'failed', 'cancelled', 'stopped', 'blocked', 'skipped']);
    return {
      status: projectedStatus,
      kind: oneOf(kind, ['foreground', 'background', 'workflow']), elapsedMs,
      ...(legitimate(ref) && { ref: this.eventRef(run, ref) }),
      ...(projectedStatus === 'stopped' && { stopped: true }),
    };
  }

  private observe(session: BridgeSession, value: RuntimeEvent) {
    const type: HookObservation = value.event;
    const goalSettlement = type === 'goal.settled';
    const scope = scopeFrom(value, goalSettlement);
    if (!scope || !hookObservations.includes(type) || type === 'session.opened' || type === 'session.closed' || !hookObject(value.payload)) return;
    if (goalSettlement && (!oneOf(value.payload.status, goalStatuses)
      || scope.source !== 'goal' || scope.parentRunId && !scope.goalActivity)) return;
    const existing = session.runs.get(scope.runId);
    if (goalSettlement && existing) return;
    // Step allocates the Goal activity ID only when the interrupted native
    // Goal publishes its new status. Accept it only under that known parent.
    const stoppedGoalActivity = scope.goalActivity === true && scope.sessionId === session.nativeSessionId
      && session.runs.get(scope.parentRunId!)?.interrupted === true;
    const nativeStop = type === 'run.settled' && value.payload.status === 'stopped' && existing?.started === true;
    const interrupted = existing?.interrupted === true || stoppedGoalActivity || nativeStop;
    if ((session.worker.stopping || interrupted) && (!interrupted || !stopObservations.has(type))) return;
    const create = stoppedGoalActivity || !interrupted && ['run.started', 'context.compacted', 'context.compactionFailed',
      'subagent.started', 'goal.settled', 'workflow.settled', 'workflow.nodeSettled', 'cron.fired', 'cron.settled'].includes(type);
    const run = this.scopeRun(session, scope, create, interrupted);
    if (!run) return;
    if (type === 'run.started') {
      if (run.started || run.settled) return;
      run.started = true;
      if (!scope.parentRunId) {
        const token = session.localGoalApproval;
        session.previewRun = token && scope.source === 'goal' && !scope.relatedSources.length
          && value.goalRunProof === createHash('sha256').update(`${token}:${scope.runId}`).digest('hex')
          ? scope.runId : undefined;
      }
    }
    if (type === 'run.settled' || goalSettlement) {
      if (run.settled) return;
      run.settled = Date.now();
      for (const [id, permit] of session.permits) if (permit.run === run) session.permits.delete(id);
      if (stoppedGoalActivity || nativeStop) {
        run.interrupted = true;
        run.lifetime.abort();
      }
    }
    const payload = this.projectPayload(type, value.payload, run);
    if (!payload) return;
    this.withProject(session, run.workspace, workspace => this.options.service.observe(
      this.owner(session, workspace, scope.source, run, scope, false, undefined, interrupted), type, payload));
  }

  private unsupported(session: BridgeSession, value: RuntimeEvent) {
    const scope = scopeFrom(value);
    if (!scope) return;
    const binding = session.runs.get(scope.runId)?.workspace ?? session.workspace;
    this.withProject(session, binding, workspace => {
      void this.options.service.before(this.owner(session, workspace, scope.source),
        'tool.beforeExecute', {}, false).catch(() => {});
    });
  }
}
