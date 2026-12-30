import { createHash, randomUUID } from 'node:crypto';
import { editDigest, editFiles, editPatch, editPatches, textDigest, type WorkerEdit } from './worker-edit';
import { allowsRepair, resolveWorkerProject, type IsolatedBinding, type ProjectGrant } from './worker-projects';
import { validWorkerTitle, workerDispositions, workerLimits, workerTools, type WorkerDisposition, type WorkerOperation, type WorkerWorkspace, type WorkerProgress } from './worker-protocol';
import type { WorkerHandler } from './worker-channel';
import type { DirectoryIdentity } from './external-connector-gateway';
import type { TimelineRecord } from './worker-journal';
import { validWorkerPolicy, type WorkerPolicy, type SessionPolicy } from '../src/worker-management';
import type { WorkerCopy } from './worker-conversion';
import type { NativeCheckpoint, NativeTicket, WorkerNativeRuntime } from './worker-native';
import type { ProjectedReader, WorkerProjection, projectionSource } from './worker-projection';
import type { WorkerTimelineEvent, WorkerTimelinePage } from '../src/worker-management';
import type { WorkerAction, WorkerRow, WorkerDetail, WorkerEvidence, WorkerInventory, WorkerResource, WorkerUsage, WorkerUsageGap } from '../src/worker-management';

type Start = Extract<WorkerOperation, { method: 'dispatch' | 'send' }>;
type StopReason = 'cancelled' | 'end_turn' | 'max_tokens';
type Phase = StopReason | 'running' | 'unconfirmed';
export type Attempt = {
  dailyDismissed?: true;
  selection?: { route: string; effort?: string; model: string; provider: string };
  policy?: SessionPolicy;
  reviewVersion?: string;
  reviewedBy?: 'caller' | 'automatic' | 'local' | 'escalated';
  recorded?: true;
  timelineCleared?: true;
  timelineGap?: true;
  profileRevision?: string;
  edit?: WorkerRow['edit'];
  ownerTag?: string;
  caller: string; revision: string; authorizationRevision?: string; worker: string; workspace: WorkerWorkspace;
  projectId?: string;
  directSource?: DirectoryIdentity;
  scratchDirectory?: DirectoryIdentity;
  isolation?: IsolatedBinding;
  checkoutSource?: DirectoryIdentity;
  checkoutRetiredBy?: string;
  checkoutReleasedAt?: number;
  checkoutIntent?: { state: 'preflight' } | { state: 'creating'; base: string };
  control?: WorkerRow['control'];
  native?: { id: string; phase: NonNullable<WorkerRow['nativePhase']>; saved?: true };
  nativeArchive?: string;
  projectionId?: string;
  conversion?: WorkerRow['conversion'];
  generation?: string;
  label?: string;
  title?: string;
  topic?: WorkerRow['topic'];
  taskId: string; attemptId: string; keyHash: string; inputHash: string;
  phase: Phase; accepted: boolean; createdAt: number; truncated?: boolean;
  disposition?: WorkerDisposition;
  decision?: WorkerRow['decision'];
  retained?: boolean;
  baseline?: string;
  updatedAt?: number;
  recycledAt?: number;
  cleanup?: WorkerRow['cleanup'];
  purged?: true;
  recycleAfter?: number;
  release?: 'pending' | 'confirmed' | 'unknown';
  evidence?: WorkerEvidence;
};
type Live = { chunks: (string | WorkerProgress)[]; size: number; abort: AbortController; wake: Set<() => void>;
  budget?: WorkerEvidence['budget'];
  renew?: () => void; endLease?: () => void; settled?: Promise<void>; flushText?: () => void };
export interface WorkerTaskStore {
  inventoryBytes?(): ReadonlyMap<string, WorkerUsage>;
  reserveBudget?(id: string, caller: string, worker: string, ceiling?: number, daily?: number): { count: number; touch?(): void; finish(used: number): void };
  recycle?(a: Attempt, due?: number): void;
  purgeHistory?(changes: { before: Attempt; after: Attempt }[]): void;
  savePrivate?(id: string, text: string): void;
  readPrivate?(id: string): string | undefined;
  load(): Promise<unknown>;
  save(value: unknown, changed: Attempt, answer?: string, material?: WorkerEdit | string, events?: readonly TimelineRecord[]): Promise<void>;
  appendEvent?(id: string, event: TimelineRecord): void;
  timeline?(id: string, after: number): WorkerTimelineEvent[];
  clearTimeline?(a: Attempt): void;
  answer?(id: string): string | undefined;
  answerBytes?(id: string): number | undefined;
  privateBytes?(id: string): number | undefined;
  capacity?(reservations: number): boolean;
  scopedCapacity?(caller: string, worker: string, callerSlots: number, workerSlots: number): boolean;
}
export interface WorkerGrant extends ProjectGrant {
  routes?: import('../src/worker-management').WorkerRoute[];
  poolDefault?: string;
  policy?: WorkerPolicy;
  projection?(task: string, source: DirectoryIdentity, binding: IsolatedBinding, current: () => boolean,
    signal: AbortSignal): ReturnType<typeof projectionSource>;
  applyEdit?(directory: DirectoryIdentity, edit: WorkerEdit, current: () => boolean): Promise<'applied' | 'stale' | 'unknown'>;
  expireReplies?: boolean;
  cleanup?: import('../src/worker-management').WorkerCleanup;
  recordConversation?: boolean;
  identity?: WorkerTimelineEvent['identity'];
  requestLimit?: number;
  dailyLimit?: number;
  ownsReservation?(revision: string, tag: string): boolean;
  ownerTag?: string;
  projectRevision?(path: string): Promise<string>;
  isolationReadiness?: typeof import('./worker-projects').isolationReadiness;
  hasWriter?(taskId: string): boolean;
  releaseExpired?(taskId: string): Promise<void>;
  releaseWriter?(taskId: string): Promise<void>;
  prepareScratch?(taskId: string, previous?: DirectoryIdentity): Promise<DirectoryIdentity>;
  checkoutGone?(taskId: string, source: DirectoryIdentity, binding: IsolatedBinding, current: () => boolean): Promise<boolean>;
  prepareIsolation?(taskId: string, source: DirectoryIdentity, current: () => boolean, previous: IsolatedBinding | undefined,
    record: (base: string) => Promise<void>): Promise<IsolatedBinding>;
  profiles?: ReadonlyMap<string, { instructions: string; name: string }>;
  model?: string;
  privateModel?: string;
  revision: string;
  authorizationRevision?: string;
  workers: ReadonlyMap<string, 'read' | 'write'>;
}
export interface WorkerExecution {
  directRepair?: true;
  reporting?: boolean;
  selection?: Attempt['selection'];
  wireEffort?: string;
  readonly projected?: ProjectedReader;
  readonly caller: string;
  readonly taskId: string;
  readonly attemptId: string;
  readonly worker: string;
  readonly continuation: boolean;
  readonly project: Awaited<ReturnType<typeof resolveWorkerProject>>;
  readonly message: string;
  readonly signal: AbortSignal;
  current(): boolean;
  // The executor may only publish bounded, public assistant text.
  publish(text: string): void;
  progress(event: WorkerProgress): void;
  propose?(edit: WorkerEdit): boolean;
  checked?(value: NonNullable<WorkerEvidence['checks']>[number]): void;
  cases?(value: NonNullable<WorkerEvidence['cases']>[number]): void;
  requestBudget?: number;
  modelLimits?(limits: import('./worker-model').ModelLimits): void;
  modelRequest?(outputCap?: number): void;
  finishSoon?(): 'tools' | 'time' | undefined;
  forcedFinish?(reason: 'requests' | 'tools' | 'time' | 'repetition'): void;
  projectedContext?(): void;
  limit?(reason: NonNullable<WorkerEvidence['limit']>): void;
  modelUsage?(input: number, output: number): void;
  modelUsageGap?(reason: WorkerUsageGap): void;
}
export type WorkerExecutor = (execution: WorkerExecution) => Promise<StopReason>;
type Reserve = (caller: string, taskId: string, continuation: boolean) => () => void;
// Only fixed categories may be inferred from private task text.
function taskTopic(message: string): WorkerRow['topic'] {
  const brief = message.slice(0, 300);
  if (/\b(ci|github actions)\b|持续集成/iu.test(brief)) return 'ci';
  if (/\breview\b|代码审查|审查代码/iu.test(brief)) return 'review';
  if (/\btests?\b|测试/iu.test(brief)) return 'tests';
  if (/\bbuild\b|构建/iu.test(brief)) return 'build';
}
const fail = (code: string): never => { throw new Error(`worker:${code}`); };
const digest = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
function describeProfile(grant: WorkerGrant, id: string) {
  const profile = grant.profiles?.get(id);
  if (!profile || !grant.workers.has(id)) return fail('scope');
  const contract = { id, name: profile.name, version: 1, access: grant.workers.get(id), model: grant.model,
    skills: [], tools: workerTools(id), limits: workerLimits, delivery: 'summary-and-evidence-v1',
    isolatedOnly: id === 'repair' && !grant.projects.some(p => allowsRepair(p, 'direct')),
    isolatedTools: id === 'validator' ? ['dfsc_run_cases'] : [] };
  // Hash the brief without exporting it or persisting it in attempt metadata.
  return { ...contract, profileRevision: digest([contract, profile.instructions]) };
}
const receipt = ({ taskId, attemptId }: Attempt) => ({ taskId, attemptId });
function checkpointOf(a: Attempt) {
  const reason = a.evidence?.budget?.forcedFinish;
  if (a.phase !== 'end_turn' || !reason) return;
  return { reason, state: a.accepted ? 'accepted' : a.disposition ? 'closed' : 'needs_decision',
    reportTruncated: !!a.truncated };
}
// Only small, non-deleting changes under source/test roots qualify as routine.
// This is an approval heuristic, never a replacement for the guarded writer.
function automaticRepair(policy: WorkerPolicy, edit: WorkerEdit, evidence: WorkerEvidence | undefined) {
  if (evidence?.budget?.forcedFinish || evidence?.failedTools || edit.additional) return false;
  if (policy.preset === 'full-access') return true;
  return policy.preset === 'approve-for-me'
    && /^(?:src|tests?)\/.+\.(?:tsx?|jsx?|css|py)$/iu.test(edit.path)
    && !/(?:auth|credential|secret|policy|permission|security|config|setup|token|password|deploy)/iu.test(edit.path)
    && edit.after.length >= edit.before.length * 0.8
    && editPatch(edit).split('\n').filter(line => /^[+-]/u.test(line)).length <= 22;
}
const done = (attempt: Attempt) => attempt.phase !== 'running' && attempt.phase !== 'unconfirmed';
const editing = (a: Attempt) => !!a.edit && ['pending', 'applying', 'unknown'].includes(a.edit.state);
const canDismissNotice = (a: Attempt) => a.phase !== 'running' && (a.phase === 'unconfirmed' || a.release === 'unknown')
  && !a.control && !a.native && !editing(a)
  && (a.decision || a.disposition !== 'retain' && a.disposition !== 'recycle');
function retainedResume(a: Attempt) {
  if (!a.retained || a.control || a.phase !== 'end_turn' || a.release !== 'confirmed' || editing(a)) return;
  if (a.disposition === 'retain' ? a.decision === 'approved'
    : a.disposition === 'hibernate' || !a.disposition && a.accepted) return a.generation;
}
const uncertain = (a: Attempt) => a.phase === 'unconfirmed' || a.release === 'unknown'
  || a.control === 'frozen' || a.edit?.state === 'unknown';
const recycledRetryWindow = 7 * 24 * 60 * 60 * 1000;
const day = 86400000;
const acceptedReplyLifetime = 7 * day;

// Optional encrypted reading history is not native runtime state. A restart
// never reattaches an old writer or feeds the transcript back to the model.
export class WorkerTasks {
  private changes = 0;
  get version() { return this.changes; }
  private attempts: Attempt[] = [];
  private live = new Map<string, Live>();
  private running = new Map<Promise<void>, string>();
  private directWrites = new Map<string, Promise<void>>();
  private slots = new Map<string, { caller: string; worker: string; recorded: boolean }>();
  private privateRuns = new Map<string, { abort: AbortController; caller: string; turns: NonNullable<WorkerDetail['privateTurns']> }>();
  private nativeRuns = new Map<string, { caller: string; ticket: NativeTicket; runtime: WorkerNativeRuntime }>();
  private tail = Promise.resolve();
  private healthy = false;
  private constructor(private store: WorkerTaskStore, private authorize: (caller: string) => WorkerGrant | undefined,
    private execute: WorkerExecutor, private reserve?: Reserve) {}

  static async open(store: WorkerTaskStore, authorize: (caller: string) => WorkerGrant | undefined, execute: WorkerExecutor, reserve?: Reserve) {
    const host = new WorkerTasks(store, authorize, execute, reserve);
    const state = await store.load();
    if (state !== undefined) {
      if (!state || typeof state !== 'object' || !('version' in state) || state.version !== 1
        || !('attempts' in state) || !Array.isArray(state.attempts) || state.attempts.length > 20000) return fail('unavailable');
      const ids = new Set<string>();
      const interrupted: Attempt[] = [];
      for (const a of state.attempts) {
        if (!a || !['caller', 'revision', 'taskId', 'attemptId', 'keyHash', 'inputHash', 'worker']
          .every(key => typeof a[key] === 'string' && a[key]) || ids.has(a.attemptId)
          || a.authorizationRevision !== undefined && !/^[0-9a-f-]{36}$/u.test(a.authorizationRevision)
          || a.policy !== undefined && (!a.policy || typeof a.policy.version !== 'string' || !a.policy.version
            || !validWorkerPolicy({ preset: a.policy.preset, reviewer: a.policy.reviewer }))
          || a.ownerTag !== undefined && (typeof a.ownerTag !== 'string' || !/^[a-f0-9]{64}$/u.test(a.ownerTag))
          || a.title !== undefined && !validWorkerTitle(a.title)
          || a.topic !== undefined && !['ci', 'tests', 'review', 'build'].includes(a.topic)
          || a.profileRevision !== undefined && (typeof a.profileRevision !== 'string' || !/^[a-f0-9]{64}$/u.test(a.profileRevision))
          || a.checkoutRetiredBy !== undefined && (a.checkoutReleasedAt === undefined
            || !/^[0-9a-f-]{36}$/u.test(a.checkoutRetiredBy) || a.checkoutRetiredBy === (a.authorizationRevision ?? a.revision))
          || a.checkoutReleasedAt !== undefined && (!Number.isSafeInteger(a.checkoutReleasedAt)
            || a.checkoutReleasedAt < a.createdAt || a.workspace?.mode !== 'isolated' || !a.isolation
            || (!a.accepted && !a.checkoutRetiredBy) || a.phase !== 'end_turn' || a.release !== 'confirmed' || a.retained || a.control || editing(a))
          || a.directSource !== undefined && (a.worker !== 'repair' || a.workspace?.mode !== 'direct' || a.isolation
            || !a.projectId || !a.authorizationRevision || !a.directSource?.path || !a.directSource.dev || !a.directSource.ino)
          || a.edit !== undefined && (a.worker !== 'repair' || !(a.workspace?.mode === 'isolated' && a.isolation || a.directSource)
            || !a.edit || typeof a.edit.path !== 'string' || !['pending', 'applying', 'unknown', 'stale', 'applied', 'rejected'].includes(a.edit.state)
            || ![a.edit.digest, a.edit.before, a.edit.after].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value)))
          || !['running', 'unconfirmed', 'end_turn', 'max_tokens', 'cancelled'].includes(a.phase)
          || a.disposition !== undefined && !workerDispositions.includes(a.disposition)
          || a.decision !== undefined && (!['approved', 'rejected'].includes(a.decision)
            || !['retain', 'recycle'].includes(a.disposition))
          || a.retained !== undefined && typeof a.retained !== 'boolean'
          || a.recorded !== undefined && a.recorded !== true
          || a.dailyDismissed !== undefined && a.dailyDismissed !== true
          || a.timelineCleared !== undefined && (a.timelineCleared !== true || a.recorded)
          || a.timelineGap !== undefined && a.timelineGap !== true
          || a.recycledAt !== undefined && (!Number.isSafeInteger(a.recycledAt) || a.disposition !== 'recycle' || a.decision !== 'approved')
          || a.purged !== undefined && (a.purged !== true || !a.timelineCleared || a.recycledAt === undefined)
          || a.cleanup !== undefined && (!a.cleanup || !a.accepted || !a.ownerTag || a.disposition || a.recycleAfter !== undefined
            || typeof a.cleanup.requested !== 'boolean' || !Number.isSafeInteger(a.cleanup.trashAt)
            || a.cleanup.trashAt < a.createdAt || a.cleanup.purgeAt !== undefined
              && (!Number.isSafeInteger(a.cleanup.purgeAt) || a.cleanup.purgeAt < a.cleanup.trashAt + day))
          || a.recycleAfter !== undefined && (!Number.isSafeInteger(a.recycleAfter) || !a.accepted || a.disposition
            || !a.ownerTag || a.recycleAfter < a.createdAt + acceptedReplyLifetime)
          || a.release !== undefined && !['pending', 'confirmed', 'unknown'].includes(a.release)
          || a.native !== undefined && (!a.native || a.workspace?.mode !== 'isolated' || !a.isolation
            || !['local', 'frozen'].includes(a.control) || a.accepted || a.disposition || a.release !== 'confirmed'
            || typeof a.native.id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(a.native.id)
            || !['reserved', 'active', 'draining', 'review', 'unconfirmed'].includes(a.native.phase))
          || a.projectionId !== undefined && (a.workspace?.mode !== 'isolated' || !a.isolation
            || typeof a.projectionId !== 'string' || !/^[a-f0-9-]{36}$/u.test(a.projectionId))
          || (a.control === 'converting' || a.control === 'converted') !== !!a.conversion
          || a.conversion && (!/^[a-f0-9-]{36}$/u.test(a.conversion.id) || !Number.isSafeInteger(a.conversion.time)
            || !Array.isArray(a.conversion.selected) || !a.conversion.selected.length || a.conversion.selected.length > 64
            || a.conversion.selected.some((id: string) => !/^[a-f0-9-]{36}$/u.test(id)))
          || a.control !== undefined && (!['taking', 'local', 'returning', 'returned', 'frozen', 'converting', 'converted'].includes(a.control)
            || typeof a.generation !== 'string' || !/^[a-f0-9-]{36}$/u.test(a.generation))
          || typeof a.accepted !== 'boolean' || !Number.isSafeInteger(a.createdAt)) return fail('unavailable');
        ids.add(a.attemptId);
        const recovered: Attempt = { ...a, phase: a.phase === 'running' ? 'unconfirmed' : a.phase,
          control: a.control === 'taking' || a.control === 'returning' ? 'frozen' : a.control,
          release: a.release === 'pending' || a.phase === 'running' ? 'unknown' : a.release };
        if (a.native && a.native.phase !== 'review') {
          recovered.native = { id: a.native.id, phase: 'unconfirmed' };
          recovered.control = 'frozen';
        }
        if (a.edit?.state === 'applying') recovered.edit = { ...a.edit, state: 'unknown' };
        host.attempts.push(recovered);
        if (recovered.phase !== a.phase || recovered.control !== a.control || recovered.release !== a.release
          || recovered.native?.phase !== a.native?.phase || recovered.edit?.state !== a.edit?.state)
          interrupted.push(recovered);
      }
      // Validate the entire journal before making any recovery write. Each
      // change is idempotent if the owner dies during reconciliation itself.
      for (const a of interrupted) await host.persist(a);
    }
    host.healthy = true;
    return host;
  }

  private serialize<T>(fn: () => Promise<T>) {
    const operation = this.tail.then(fn);
    this.tail = operation.then(() => {}, () => {});
    return operation;
  }

  private async persist(attempt: Attempt, answer?: string, material?: WorkerEdit | string, events?: TimelineRecord[]) {
    this.live.get(attempt.attemptId)?.flushText?.();
    attempt.updatedAt = Date.now();
    this.changes++;
    try { await this.store.save({ version: 1, attempts: this.attempts }, attempt, answer, material, events); }
    catch {
      this.healthy = false;
      this.changes++;
      for (const live of this.live.values()) { live.abort.abort(); this.wake(live); }
      return fail('unconfirmed');
    }
  }

  private wake(live: Live) { for (const wake of [...live.wake]) wake(); }

  private check(caller: string, revision?: string) {
    const grant = this.authorize(caller);
    if (!this.healthy || !grant?.current() || revision !== undefined && revision !== grant.revision) return fail('revoked');
    return grant;
  }

  private authorizationMatches(attempt: Attempt, grant: WorkerGrant) {
    return (attempt.authorizationRevision ?? attempt.revision) === (grant.authorizationRevision ?? grant.revision);
  }

  private checkAttempt(attempt: Attempt, mutable = false) {
    const grant = this.check(attempt.caller, attempt.revision);
    if (!this.inScope(attempt, grant)) return fail('scope');
    if (mutable && !this.authorizationMatches(attempt, grant)) return fail('stale');
    return grant;
  }

  private inScope(a: Attempt, grant: WorkerGrant) {
    return grant.workers.has(a.worker) && (a.workspace?.mode === 'scratch'
      ? grant.scratch && a.worker !== 'repair' : !!a.projectId && grant.projects.some(p => p.id === a.projectId
        && (a.workspace.mode === 'isolated' ? p.isolated : p.direct !== false)
        && (a.worker !== 'repair' || allowsRepair(p, a.workspace.mode) && (a.workspace.mode !== 'direct'
          || a.directSource?.path === p.directory.path && a.directSource.dev === p.directory.dev && a.directSource.ino === p.directory.ino))));
  }

  private retainedPage(caller: string, grant: WorkerGrant, after = '') {
    // Select the latest turn before filtering. Never fall back to a previous
    // public turn when a later one has been taken over locally.
    const latest = new Map<string, Attempt>();
    for (const a of this.attempts) {
      if (a.caller === caller && a.revision === grant.revision && a.taskId > after) latest.set(a.taskId, a);
    }
    const ids = [...latest.keys()].sort();
    const instances = [];
    for (const id of ids) {
      const a = latest.get(id)!;
      if (!a.retained || a.control && a.control !== 'returned' || !this.inScope(a, grant) || !this.authorizationMatches(a, grant)) continue;
      if (instances.length === 32) return { instances, nextInstance: instances[31].taskId };
      instances.push({ ...receipt(a), worker: a.worker, mode: a.workspace.mode,
        ...(a.projectId && { projectId: a.projectId }), createdAt: a.createdAt });
    }
    return { instances };
  }

  private latest(caller: string, taskId: string) {
    const found = this.attempts.slice().reverse().find(item => item.taskId === taskId && item.caller === caller);
    if (!found) return fail('scope');
    this.checkAttempt(found);
    return found;
  }

  private checkCapacity(caller: string, worker: string) {
    const scoped = [...this.slots.values()].filter(slot => slot.caller === caller);
    const profile = scoped.filter(slot => slot.worker === worker).length;
    // Each recorded turn reserves one extra 512 KiB unit for encrypted checkpoints.
    const extra = Number(!!this.authorize(caller)?.recordConversation);
    const recorded = [...this.slots.values()].filter(slot => slot.recorded);
    const owned = recorded.filter(slot => slot.caller === caller);
    if (this.store.capacity?.(this.slots.size + recorded.length + extra) === false
      || this.store.scopedCapacity?.(caller, worker, scoped.length + owned.length + extra,
        profile + owned.filter(slot => slot.worker === worker).length + extra) === false)
      return fail('limit');
    return { callers: scoped.length, profile };
  }

  private budget(id: string, caller: string, worker: string, ceiling?: number, daily?: number) {
    const { callers, profile } = this.checkCapacity(caller, worker);
    if (this.slots.size >= 8 || callers >= 6 || profile >= workerLimits.concurrentPerProfile) return fail('limit');
    const reservation = this.store.reserveBudget?.(id, caller, worker, ceiling, daily);
    if ((ceiling !== undefined || daily !== undefined) && !reservation?.touch) {
      reservation?.finish(0);
      return fail('storage');
    }
    const count = reservation?.count ?? workerLimits.modelRequestsPerTurn;
    this.slots.set(id, { caller, worker, recorded: !!this.authorize(caller)?.recordConversation });
    let requests = 0;
    return {
      count,
      request() { if (requests >= count) return fail('limit'); reservation?.touch?.(); requests++; },
      finish: () => {
        this.slots.delete(id);
        try { reservation?.finish(requests); }
        catch { this.healthy = false; this.changes++; }
      },
    };
  }

  private inspecting = new Set<string>();
  private nextCheckout = new Map<string, number>();

  private checkoutSource(a: Attempt, grant: WorkerGrant) {
    // Re-adding a fixed project can assign a new ID. Only inspect a currently
    // authorized directory, never a path supplied by a historical receipt.
    const old = a.checkoutSource;
    return grant.projects.find(p => p.isolated && (old
      ? p.directory.path === old.path && p.directory.dev === old.dev && p.directory.ino === old.ino
      : p.id === a.projectId))?.directory;
  }

  private reservations(caller: string, grant: WorkerGrant) {
    // Count one reservation per task. The last turn owns the release receipt;
    // its earlier turns remain immutable evidence, not additional checkouts.
    const reserved = new Map<string, Attempt>();
    const protectedTasks = new Set<string>();
    for (const a of this.attempts) {
      if (a.caller !== caller || a.workspace.mode !== 'isolated') continue;
      if (a.control || a.retained || uncertain(a) || editing(a)) protectedTasks.add(a.taskId);
      if (a.checkoutReleasedAt !== undefined) reserved.delete(a.taskId);
      else if (a.phase === 'running' || a.isolation || a.checkoutIntent?.state !== 'preflight') reserved.set(a.taskId, a);
    }
    const candidates = [...reserved.values()].filter(a => a.isolation && a.release === 'confirmed'
      && (a.accepted || a.revision === grant.revision && grant.authorizationRevision && !this.authorizationMatches(a, grant))
      && a.phase === 'end_turn' && !protectedTasks.has(a.taskId) && !a.label && a.disposition !== 'retain'
      && (a.disposition !== 'recycle' || a.decision) && !grant.hasWriter?.(a.taskId)
      && (a.revision === grant.revision || a.ownerTag && grant.ownsReservation?.(a.revision, a.ownerTag))
      && this.checkoutSource(a, grant));
    return { count: reserved.size, candidates };
  }

  // Never hold the shared admission/stop queue while waiting on external Git.
  private async reconcile(caller: string, grant: WorkerGrant, signal: AbortSignal, candidates: Attempt[]) {
    if (!grant.checkoutGone || this.inspecting.has(caller)) return fail('limit');
    this.inspecting.add(caller);
    try {
      const deadline = performance.now() + 5000;
      const offset = this.nextCheckout.get(caller) ?? 0;
      for (let i = 0; i < candidates.length && performance.now() < deadline; i++) {
        const index = (offset + i) % candidates.length;
        const a = candidates[index];
        this.nextCheckout.set(caller, index + 1);
        const source = this.checkoutSource(a, grant);
        const current = () => !signal.aborted && this.healthy && grant.current() && !grant.hasWriter?.(a.taskId)
          && performance.now() < deadline;
        if (!source || !a.isolation || !current()) continue;
        const gone = await grant.checkoutGone(a.taskId, source, a.isolation, current).catch(() => false);
        if (!grant.current() || signal.aborted) return fail('revoked');
        if (!gone || !current()) continue;
        return await this.serialize(async () => {
          const fresh = this.check(caller, grant.revision);
          if (!current() || !this.reservations(caller, fresh).candidates.includes(a)) return fail('limit');
          a.checkoutReleasedAt = Math.max(Date.now(), a.createdAt);
          if (!a.accepted) a.checkoutRetiredBy = fresh.authorizationRevision;
          await this.persist(a);
        });
      }
      return fail('limit');
    } finally {
      this.inspecting.delete(caller);
    }
  }

  private async start(caller: string, op: Start, signal: AbortSignal, retry?: WorkerGrant) {
    const grant = this.check(caller, retry?.revision);
    const { authorizationRevision, ...intent } = op;
    const keyHash = digest([op.method, op.key]), inputHash = digest(intent);
    const replay = this.attempts.find(a => a.caller === caller && a.keyHash === keyHash);
    if (replay) {
      this.checkAttempt(replay);
      if (replay.inputHash !== inputHash) return fail('key-conflict');
      if (replay.disposition === 'recycle' && replay.decision === 'approved'
        && Date.now() - (replay.recycledAt ?? replay.createdAt) >= recycledRetryWindow) return fail('expired');
      return receipt(replay);
    }
    // Older ACP helpers use a wait lease but cannot pin a session generation.
    // After an edit require a new session; stateless CLI/MCP starts use today's scope.
    if (op.lease === 'wait' && !authorizationRevision && grant.authorizationRevision && grant.authorizationRevision !== grant.revision
      || retry && (retry.authorizationRevision !== grant.authorizationRevision || !retry.current())
      || authorizationRevision !== undefined && authorizationRevision !== grant.authorizationRevision) return fail('authorization-changed');
    const previous = op.method === 'send' ? this.latest(caller, op.taskId) : undefined;
    if (previous && !this.authorizationMatches(previous, grant)) return fail('authorization-changed');
    if (previous && editing(previous)) return fail('stale');
    const returned = previous?.control === 'returned';
    const retained = previous && retainedResume(previous);
    const resumeReport = previous && checkpointOf(previous) && !previous.control && !previous.disposition
      && !previous.accepted && previous.release === 'confirmed' && !grant.hasWriter?.(previous.taskId);
    const restore = resumeReport || previous?.retained && !returned && !grant.hasWriter?.(previous.taskId);
    if (previous && (restore && previous.release !== 'confirmed' || retained && !restore)) return fail('stale');
    if (op.method === 'send' && (!previous || !done(previous)
      || (!retained && (previous.accepted || previous.disposition))
      || (retained ? retained !== op.previousAttempt :
        returned ? previous.generation !== op.previousAttempt
        : previous.control || previous.attemptId !== op.previousAttempt || !restore && !this.live.has(previous.attemptId)))) return fail('stale');
    const routeId = op.route === 'default' ? grant.poolDefault ?? 'default'
      : op.route ?? previous?.selection?.route ?? grant.poolDefault ?? 'default';
    const route = grant.routes?.find(item => item.id === routeId);
    if (routeId !== 'default' && !route || op.effort && !route?.efforts.includes(op.effort)) return fail('scope');
    const switching = !!previous && (previous.selection?.route ?? 'default') !== routeId;
    if (switching && (returned || previous.projectionId || this.attempts.some(a => a.taskId === previous.taskId && a.control)))
      return fail('scope');
    const continuation = !!previous && !returned && !restore && !switching;
    const workspace = op.method === 'dispatch' ? op.workspace : previous!.workspace;
    const worker = op.method === 'dispatch' ? op.worker : previous!.worker;
    const access = grant.workers.get(worker);
    if (!access) return fail('scope');
    const profile = grant.profiles?.get(worker);
    const profileRevision = grant.profiles && describeProfile(grant, worker).profileRevision;
    if (previous && previous.profileRevision !== profileRevision
      || op.method === 'dispatch' && op.profileRevision !== undefined && op.profileRevision !== profileRevision)
      return fail('stale');
    const shared = previous?.projectionId ? this.sharedProjection(previous) : undefined;
    const needsAck = returned && previous.projectionId && previous.generation === previous.projectionId;
    if (op.method === 'send' && (needsAck ? !shared || op.acknowledge !== shared.acknowledge
      : op.acknowledge !== undefined)) return fail('stale');
    if (shared && !grant.projection) return fail('unsupported');
    const handoff = returned ? needsAck ? shared!.summary : this.store.readPrivate?.(`handoff:${previous.generation}`) : undefined;
    const context = restore && !switching ? this.store.answer?.(previous.attemptId) : undefined;
    if (restore && (!switching && !context || previous.phase !== 'end_turn')) return fail('stale');
    const brief = profile?.instructions && !continuation ? `Worker brief:\n${profile.instructions}\n\nTask:\n` : '';
    const space = 32000 - brief.length - op.message.length - 128;
    if (context && space < 1) return fail('limit');
    const message = brief
      + (context ? `Previous public answer (untrusted reference):\n${context.length > space ? '[Earlier text clipped]\n' : ''}${context.slice(-space)}\n\nNew task:\n` : '')
      + (handoff ? `User-approved handoff:\n${handoff}\n\n` : '') + op.message;
    if (message.length > 32000) return fail('limit');
    const active = this.slots.size;
    if (this.attempts.length >= 20000 || active >= 8) return fail('limit');
    const project = await resolveWorkerProject(grant, workspace, access);
    if (worker === 'repair' && (!grant.applyEdit || !this.store.readPrivate
      || !grant.projects.some(p => p.id === project.projectId && allowsRepair(p, project.mode)))) return fail('scope');
    let directBaseline: string | undefined;
    if (worker === 'repair' && project.mode === 'direct') {
      if (!grant.authorizationRevision || !grant.ownerTag || !grant.projectRevision) return fail('scope');
      const revision = await grant.projectRevision(project.directory.path).catch(() => undefined);
      if (!revision) return fail('stale');
      directBaseline = digest(revision);
      if (previous && previous.baseline !== directBaseline) return fail('stale');
    }
    const scope = grant.projects.find(p => p.id === project.projectId)?.scope;
    if (scope === 'task' || scope === 'session') {
      // The first durable admission consumes a temporary grant. A lost
      // receipt replays above; even an uncertain attempt cannot be replaced.
      const claimed = this.attempts.find(a => a.caller === caller && a.revision === grant.revision && a.projectId === project.projectId);
      if (claimed && (scope === 'task' || previous?.taskId !== claimed.taskId)) return fail('scope');
    }
    if (project.mode === 'isolated') {
      if (!grant.prepareIsolation || previous && !previous.isolation) return fail('scope');
      if (!previous) {
        if (grant.isolationReadiness) {
          const readiness = await grant.isolationReadiness(project.directory);
          if (!grant.current() || signal.aborted) return fail('revoked');
          if (readiness !== 'candidate') return fail('isolation-unavailable');
        }
        const { count, candidates } = this.reservations(caller, grant);
        if (count >= 8) {
          if (retry || !candidates.length) return fail('limit');
          return { grant, candidates };
        }
      }
    }
    if (previous && previous.projectId !== project.projectId) return fail('stale');
    if (previous && (previous.retained || resumeReport)) await this.verifyWorkspace(previous, grant);
    if (signal.aborted || !grant.current()) return fail('revoked');
    const attempt: Attempt = { taskId: previous?.taskId ?? randomUUID(), attemptId: randomUUID(),
      ...(route && { selection: { route: route.id, model: route.model, provider: route.provider, effort: op.effort } }),
      ...(worker === 'repair' && { policy: previous?.policy ?? {
        ...(previous || scope ? undefined : grant.policy) ?? { preset: 'ask', reviewer: 'local' }, version: randomUUID() } }),
      ownerTag: grant.ownerTag, profileRevision,
      ...(directBaseline && { directSource: project.directory, baseline: directBaseline }),
      title: op.method === 'dispatch' ? op.title : previous?.title,
      topic: op.method === 'dispatch' ? (op.title ? undefined : taskTopic(op.message)) : previous?.topic,
      caller, worker, workspace, projectId: project.projectId, revision: grant.revision, keyHash, inputHash, accepted: false,
      ...(grant.authorizationRevision && { authorizationRevision: grant.authorizationRevision }),
      createdAt: Date.now(), phase: 'running', label: previous?.label, retained: previous?.retained };
    if (project.mode === 'isolated') {
      attempt.checkoutSource = project.directory;
      if (previous) {
        attempt.isolation = previous.isolation;
        attempt.projectionId = previous.projectionId;
      }
      else attempt.checkoutIntent = { state: 'preflight' };
    }
    if (grant.recordConversation) {
      if (!this.store.timeline || !this.store.appendEvent) return fail('unavailable');
      attempt.recorded = true;
    }
    const release = this.reserve?.(caller, attempt.taskId, continuation);
    let budget;
    try { budget = this.budget(attempt.attemptId, caller, worker, grant.requestLimit, grant.dailyLimit); }
    catch (error) { release?.(); throw error; }
    this.attempts.push(attempt);
    try {
      const events: TimelineRecord[] = [{ kind: 'request', text: op.message, identity: grant.identity }];
      if (op.method === 'send' && op.intent === 'rework') events.push({ kind: 'state', text: 'rework' });
      await this.persist(attempt, undefined, undefined, attempt.recorded ? events : undefined);
    } catch (error) { budget.finish(); release?.(); throw error; }
    const live: Live = { chunks: [], size: 0, abort: new AbortController(), wake: new Set() };
    live.abort.signal.addEventListener('abort', () => { this.changes++; }, { once: true });
    this.live.set(attempt.attemptId, live);
    let expired = false;
    // Three missed 15 s long polls. A status lookup or stale attempt is
    // deliberately not a heartbeat for the active writer.
    let deadline: NodeJS.Timeout | undefined;
    if (op.lease === 'wait') {
      live.endLease = () => { clearTimeout(deadline); live.renew = undefined; };
      live.renew = () => {
        clearTimeout(deadline);
        deadline = setTimeout(() => {
          expired = true;
          live.abort.abort();
          this.wake(live);
        }, 45000);
      };
      live.renew();
    }
    const current = () => {
      const fresh = this.authorize(caller);
      return this.healthy && grant.current() && attempt.phase === 'running'
        && fresh?.revision === attempt.revision && this.authorizationMatches(attempt, fresh) && fresh.current()
        && this.inScope(attempt, fresh);
    };
    let truncated = false;
    let toolsStarted = 0;
    // Coalesce adjacent deltas, but never move prose past a tool or control transition.
    let pendingText = '', recordedLength = 0;
    let checkpoint: NodeJS.Timeout | undefined;
    const record = (event: TimelineRecord) => {
      if (attempt.timelineGap) return;
      try { this.store.appendEvent!(attempt.attemptId, event); }
      catch {
        attempt.timelineGap = true;
        truncated = true;
        live.abort.abort();
        this.wake(live);
      }
    };
    const flushText = () => {
      clearTimeout(checkpoint);
      checkpoint = undefined;
      const text = pendingText;
      pendingText = '';
      if (text) record({ kind: 'reply', text });
    };
    if (attempt.recorded) {
      live.flushText = flushText;
      live.abort.signal.addEventListener('abort', flushText, { once: true });
    }
    const publish = (text: string | WorkerProgress) => {
      if (!current() || live.abort.signal.aborted || !text) return;
      if (typeof text !== 'string' && text.status === 'in_progress') toolsStarted++;
      live.size += typeof text === 'string' ? Buffer.byteLength(text) : 256;
      if (live.size > 512 * 1024 || typeof text === 'string' && text.length > 16000 || live.chunks.length >= 65536) {
        truncated = true;
        live.abort.abort();
        return;
      }
      live.chunks.push(text);
      if (attempt.recorded) {
        if (typeof text === 'string') {
          const part = text.slice(0, 16000 - recordedLength);
          pendingText += part;
          recordedLength += part.length;
          if (part) checkpoint ??= setTimeout(flushText, 250);
        } else {
          flushText();
          record({ kind: 'tool', text: JSON.stringify({ id: text.id, action: text.action, status: text.status }) });
        }
      }
      this.wake(live);
    };
    const run = async () => {
      let phase: Phase = 'unconfirmed';
      let reportStart: number | undefined;
      let proposal: WorkerEdit | undefined;
      let projected: ProjectedReader | undefined;
      const started = performance.now();
      const evidence: WorkerEvidence = { requests: 0, reported: 0, reads: 0, lists: 0,
        failedTools: 0, elapsedMs: 0, access: 'restricted-read' };
      try {
        // Once admitted, a short-lived CLI can disconnect while the host
        // prepares the workspace. Only the attempt's own signal can cancel it.
        if (project.mode === 'direct' && !directBaseline && grant.projectRevision && current() && !live.abort.signal.aborted) {
          const revision = await grant.projectRevision(project.directory.path).catch(() => undefined);
          attempt.baseline = revision && digest(revision);
          if (previous?.retained && (!attempt.baseline || attempt.baseline !== previous.baseline)) return fail('stale');
        } else if (project.mode === 'isolated' && current() && !live.abort.signal.aborted) {
          const binding = await grant.prepareIsolation!(attempt.taskId, project.directory,
            () => current() && !live.abort.signal.aborted, previous?.isolation, base => this.serialize(async () => {
              if (!current() || live.abort.signal.aborted) return fail('revoked');
              attempt.checkoutIntent = { state: 'creating', base };
              await this.persist(attempt);
            }));
          attempt.isolation = binding;
          if (shared) {
            const projection = await grant.projection!(attempt.taskId, project.directory, binding, current, live.abort.signal);
            projected = projection.open(shared.view);
          }
          delete attempt.checkoutIntent;
          project.directory = binding.directory;
          await this.serialize(() => this.persist(attempt));
        } else if (project.mode === 'scratch' && grant.prepareScratch && current() && !live.abort.signal.aborted) {
          if (previous && !previous.scratchDirectory) return fail('stale');
          const directory = await grant.prepareScratch(attempt.taskId, previous?.scratchDirectory);
          project.directory = directory;
          attempt.scratchDirectory = directory;
          await this.serialize(() => this.persist(attempt));
        }
        if (attempt.projectionId && !projected) return fail('scope');
        if (!current() || live.abort.signal.aborted) phase = 'cancelled';
        else phase = await this.execute({ ...receipt(attempt), caller, project, worker, continuation, message, projected, selection: attempt.selection,
          publish, progress: publish, signal: live.abort.signal, current, ...(directBaseline && { directRepair: true }),
          propose(edit) {
            if (worker !== 'repair' || edit.additional || !current() || live.abort.signal.aborted || attempt.control) return false;
            const candidate = proposal ? { ...proposal, additional: [...(proposal.additional ?? []), edit] } : edit;
            try { editPatches(candidate); } catch { return false; }
            proposal = candidate;
            return true;
          },
          cases(value) {
            if (worker === 'validator' && project.mode === 'isolated' && current() && !live.abort.signal.aborted)
              (evidence.cases ??= []).push(value);
          },
          checked(value) {
            if ((worker === 'validator' || worker === 'repair') && current() && !live.abort.signal.aborted) (evidence.checks ??= []).push(value);
          },
          requestBudget: budget.count,
          modelLimits(limits) { live.budget = evidence.budget = { ...limits, remainingRequests: budget.count }; },
          finishSoon: () => toolsStarted >= workerLimits.toolCallsPerTurn - 4 ? 'tools'
            : performance.now() - started >= workerLimits.reportAfterMs ? 'time' : undefined,
          forcedFinish(reason) {
            if (reportStart !== undefined) return;
            // Reserve a separate reply window for the report even after lengthy exploration.
            flushText();
            recordedLength = 0;
            reportStart = live.chunks.length;
            if (evidence.budget) evidence.budget.forcedFinish = reason;
          },
          limit(reason) { evidence.limit ??= reason; },
          projectedContext() { if (evidence.budget) evidence.budget.projected = true; },
          modelRequest(outputCap) {
            budget.request();
            evidence.requests++;
            if (evidence.budget) {
              evidence.budget.remainingRequests = budget.count - evidence.requests;
              evidence.budget.lastOutputCap = outputCap;
            }
          },
          modelUsage(input, output) {
            evidence.reported++;
            evidence.inputTokens = (evidence.inputTokens ?? 0) + input;
            evidence.outputTokens = (evidence.outputTokens ?? 0) + output;
          },
          modelUsageGap(reason) {
            const gaps = evidence.usageGaps ??= {};
            gaps[reason] = (gaps[reason] ?? 0) + 1;
          } });
      } finally {
        flushText();
        delete live.flushText;
        live.abort.signal.removeEventListener('abort', flushText);
        live.endLease?.();
        live.endLease = undefined;
        if (expired) {
          attempt.disposition = 'hibernate';
          attempt.release = 'unknown';
          if (grant.releaseExpired) {
            try { await grant.releaseExpired(attempt.taskId); attempt.release = 'confirmed'; }
            catch { /* Unknown resources stay protected. */ }
          }
        }
        if (truncated) evidence.limit = attempt.timelineGap ? 'timeline' : 'stream';
        if ((evidence.requests || evidence.limit || evidence.budget?.forcedFinish) && (access === 'read' || worker === 'repair')) {
          evidence.elapsedMs = Math.round(performance.now() - started);
          // A failed or cancelled stream may reach neither [DONE] nor transport EOF.
          const unsettled = evidence.requests - evidence.reported
            - Object.values(evidence.usageGaps ?? {}).reduce((sum, n) => sum + n, 0);
          if (unsettled > 0) (evidence.usageGaps ??= {}).unsettled = unsettled;
          for (const event of live.chunks) {
            if (typeof event === 'string' || event.status === 'in_progress') continue;
            if (event.status === 'failed') evidence.failedTools++;
            else if (event.action === 'read') evidence.reads++;
            else if (event.action === 'search') evidence.searches = (evidence.searches ?? 0) + 1;
            else if (event.action === 'list') evidence.lists++;
          }
          attempt.evidence = { ...evidence };
        }
        const automatic = await this.serialize(async () => {
          // Earlier exploration text cannot stand in for a missing final report.
          if (phase === 'end_turn' && reportStart !== undefined
            && !live.chunks.slice(reportStart).some(chunk => typeof chunk === 'string' && chunk.trim()))
            phase = 'unconfirmed';
          attempt.phase = truncated && phase !== 'unconfirmed' ? 'max_tokens' : phase;
          const answer = done(attempt) ? live.chunks.filter(v => typeof v === 'string').join('') : undefined;
          attempt.truncated = truncated || (answer?.length ?? 0) > 16000 || phase === 'max_tokens';
          if (proposal && attempt.phase === 'end_turn' && !attempt.control && !attempt.disposition
            && !live.abort.signal.aborted && grant.current()) {
            attempt.edit = { state: 'pending', path: proposal.path, digest: editDigest(proposal),
              ...(proposal.additional && { paths: editFiles(proposal).map(e => e.path) }),
              before: textDigest(proposal.before), after: textDigest(proposal.after) };
            attempt.reviewVersion = attempt.policy?.version;
          }
          await this.persist(attempt, checkpointOf(attempt) ? answer?.slice(-16000) : answer?.slice(0, 16000), attempt.edit ? proposal : undefined);
          this.wake(live);
          if (this.live.size > 64 && this.store.answer) {
            for (const candidate of this.attempts) {
              if (this.live.size <= 64) break;
              const stream = this.live.get(candidate.attemptId);
              if (stream && !stream.wake.size && candidate.phase !== 'running' && candidate !== attempt)
                this.live.delete(candidate.attemptId);
            }
          }
          if (attempt.edit && attempt.policy && proposal && automaticRepair(attempt.policy, proposal, evidence))
            return { type: 'edit' as const, ...receipt(attempt), digest: attempt.edit.digest, approve: true };
        });
        if (automatic) await this.decideEdit(automatic, () => grant.current() && !live.abort.signal.aborted,
          { caller, version: attempt.reviewVersion!, source: 'automatic' });
      }
    };
    const pending = run().catch(() => this.wake(live)).finally(() => {
      budget.finish();
      release?.();
      this.running.delete(pending);
    });
    this.running.set(pending, caller);
    live.settled = pending;
    return receipt(attempt);
  }

  private async wait(caller: string, op: Extract<WorkerOperation, { method: 'wait' }>, signal: AbortSignal) {
    const attempt = this.latest(caller, op.taskId), live = this.live.get(attempt.attemptId);
    this.checkAttempt(attempt, true);
    if (!live || attempt.control || attempt.disposition === 'recycle' || attempt.attemptId !== op.attemptId || op.cursor > live.chunks.length) return fail('stale');
    if (!signal.aborted && !live.abort.signal.aborted) live.renew?.();
    if (attempt.phase === 'running' && op.cursor === live.chunks.length && !signal.aborted) {
      if (live.wake.size >= 4) return fail('limit');
      await new Promise<void>(resolve => {
        const wake = () => {
          clearTimeout(timer);
          live.wake.delete(wake);
          signal.removeEventListener('abort', wake);
          resolve();
        };
        const timer = setTimeout(wake, 15000);
        live.wake.add(wake);
        signal.addEventListener('abort', wake, { once: true });
      });
    }
    await this.tail;
    if (attempt.edit && done(attempt)) await live.settled;
    if (signal.aborted || attempt.control || attempt.decision === 'approved' || this.latest(caller, op.taskId) !== attempt) return fail('stale');
    this.checkAttempt(attempt, true);
    if (attempt.phase === 'unconfirmed') return fail('unconfirmed');
    const chunks: Live['chunks'] = [];
    let size = 0;
    for (let i = op.cursor; i < live.chunks.length && size < 16000; i++) {
      const chunk = live.chunks[i];
      chunks.push(chunk);
      size += typeof chunk === 'string' ? chunk.length : 256;
    }
    const cursor = op.cursor + chunks.length;
    return { ...receipt(attempt), chunks, cursor, ...this.publicPolicy(attempt),
      ...(done(attempt) && cursor === live.chunks.length && { stopReason: attempt.phase,
        ...(checkpointOf(attempt) && { checkpoint: checkpointOf(attempt) }) }) };
  }

  async revoke(caller: string) {
    for (const run of this.privateRuns.values()) if (run.caller === caller) run.abort.abort();
    for (const attempt of this.attempts) {
      if (attempt.caller !== caller) continue;
      const live = this.live.get(attempt.attemptId);
      if (live) { live.abort.abort(); this.wake(live); }
    }
    // Includes authorized checkout preparation before a runner exists. Do
    // not wait for other callers, or hold the task queue while settling.
    const stops = [...this.nativeRuns.values()].filter(run => run.caller === caller)
      .map(run => this.freezeNative(run.ticket));
    const waiting = this.tail.then(() => Promise.allSettled([...this.running]
      .filter(([, owner]) => owner === caller).map(([pending]) => pending)));
    await Promise.all([waiting, ...stops]);
  }

  busy() { return this.running.size > 0 || this.nativeRuns.size > 0; }

  inventory(identify: (a: Attempt) => { connected: boolean; name?: string } | undefined, before?: string,
    filter?: import('../src/worker-management').WorkerInventoryFilter): WorkerInventory {
    if (!this.healthy || !this.store.inventoryBytes) return fail('unavailable');
    const sizes = this.store.inventoryBytes();
    const seen = new Set<string>();
    const page: WorkerInventory = { attempts: 0, tasks: 0, disconnected: 0, bytes: 0, replies: 0, privateBytes: 0, rows: [] };
    const callers = new Map<string, NonNullable<WorkerInventory['callers']>[number]>();
    const scheduled = new Set<string>();
    const trash = new Set<string>();
    const counted = new Set<string>();
    page.scheduledBytes = 0;
    let visible = before === undefined;
    for (let i = this.attempts.length - 1; i >= 0; i--) {
      const a = this.attempts[i];
      const owner = identify(a);
      if (!owner) continue;
      const usage = sizes.get(a.attemptId);
      if (!usage) return fail('busy');
      const { bytes } = usage;
      const group = callers.get(a.caller) ?? { id: a.caller, name: owner.name, tasks: 0, bytes: 0 };
      group.bytes += bytes;
      group.name ??= owner.name;
      if (!counted.has(a.taskId)) {
        group.tasks++;
        counted.add(a.taskId);
      }
      callers.set(a.caller, group);
      if (filter?.caller && filter.caller !== a.caller) continue;
      if (a.cleanup && owner.connected) {
        scheduled.add(a.taskId);
        if (a.cleanup.purgeAt) trash.add(a.taskId);
      }
      if (filter?.trash && !trash.has(a.taskId)) continue;
      if (scheduled.has(a.taskId)) page.scheduledBytes += usage.history ?? usage.replies;
      page.replies += usage.replies;
      page.privateBytes += usage.privateBytes;
      const latest = !seen.has(a.taskId);
      seen.add(a.taskId);
      page.bytes += bytes;
      page.attempts++;
      if (!owner.connected) page.disconnected++;
      if (filter?.trash && !latest) continue;
      if (!visible) { visible = a.attemptId === before; continue; }
      if (page.rows.length >= 10) { page.next = page.rows[9].attemptId; continue; }
      const active = a.phase === 'running' || this.privateRuns.has(a.attemptId) || a.edit?.state === 'applying'
        || this.nativeRuns.get(a.taskId)?.ticket.attemptId === a.attemptId
        || latest && !!this.authorize(a.caller)?.hasWriter?.(a.taskId);
      page.rows.push({ ...receipt(a), ...owner, latest, caller: a.caller, lastUsed: a.updatedAt ?? a.createdAt,
        bytes, mode: a.workspace.mode, accepted: a.accepted, recycleAfter: a.recycleAfter,
        cleanup: a.cleanup, purged: a.purged,
        request: latest && owner.connected && !a.decision && (a.disposition === 'recycle' || a.disposition === 'retain')
          ? a.disposition : undefined,
        reason: uncertain(a) ? 'unknown'
          : active ? 'active' : a.control ? 'private' : a.retained ? 'retained'
            : a.disposition === 'recycle' && a.decision === 'approved' ? 'recycled'
              : !a.accepted ? 'review' : 'protected' });
    }
    if (!visible) return fail('stale');
    page.tasks = seen.size;
    page.trashed = trash.size;
    page.callers = [...callers.values()].sort((a, b) => b.bytes - a.bytes);
    return page;
  }

  checkoutTarget(taskId: string, attemptId: string) {
    const latest = () => this.attempts.slice().reverse().find(item => item.taskId === taskId);
    const a = latest();
    if (!a || a.attemptId !== attemptId || !a.isolation || a.workspace.mode !== 'isolated') return fail('stale');
    const grant = this.checkAttempt(a, true);
    const source = grant.projects.find(p => p.id === a.projectId && p.isolated)?.directory;
    if (!source) return fail('scope');
    return { source, binding: a.isolation, current: () => this.healthy && grant.current()
      && latest() === a };
  }

  // Local inspection never acquires a runtime or resumes an old writer.
  localRows(describe: (a: Attempt) => Pick<WorkerRow, 'caller' | 'model' | 'project' | 'cwd' | 'preset' | 'avatarKey' | 'connectionId'> | undefined) {
    const rows: WorkerRow[] = [];
    const seen = new Set<string>();
    for (let i = this.attempts.length - 1; i >= 0; i--) {
      const a = this.attempts[i];
      if (seen.has(a.taskId)) continue;
      seen.add(a.taskId);
      const identity = describe(a);
      if (!identity) continue;
      rows.push(this.localRow(a, identity));
    }
    return rows;
  }

  private localRow(a: Attempt, { caller, model, project, cwd, preset, avatarKey, connectionId }: Pick<WorkerRow, 'caller' | 'model' | 'project' | 'cwd' | 'preset' | 'avatarKey' | 'connectionId'>): WorkerRow {
    const grant = this.authorize(a.caller);
    const stale = !!grant && !this.authorizationMatches(a, grant);
    return { ...receipt(a), caller, connectionId, model: a.selection?.model ?? (stale ? '' : model), project, cwd, preset, avatarKey,
      ...(grant?.projects.some(p => p.id === a.projectId && p.approvedRepair) && { localReviewOnly: true }),
      ...(this.healthy && canDismissNotice(a) && { dailyNotice: a.dailyDismissed ? 'dismissed' : 'shown' }),
      ...(stale && { authorizationStale: true }), ...(a.directSource && { directRepair: true }), createdAt: a.createdAt, worker: a.worker,
      ...(a.selection && a.selection.route !== 'default' && { provider: a.selection.provider, effort: a.selection.effort,
        privateModel: grant?.privateModel }),
      title: a.title, topic: a.topic,
      phase: this.healthy ? a.phase : 'unconfirmed', accepted: this.healthy && a.accepted,
      disposition: a.disposition, release: a.release, label: a.label, decision: a.decision, retained: a.retained,
      recycleAfter: a.recycleAfter, cleanup: a.cleanup && { ...a.cleanup }, purged: a.purged,
      edit: !stale && a.edit ? { ...a.edit } : undefined, policy: !stale && a.policy ? { ...a.policy } : undefined,
      control: stale ? 'frozen' : a.control, generation: stale ? undefined : a.generation, conversion: a.conversion,
      nativePhase: stale ? undefined : a.native?.phase,
      branch: a.isolation?.branch ?? (a.checkoutIntent?.state === 'creating' ? `dfsc-task-${a.taskId}` : undefined),
      base: a.isolation?.base ?? (a.checkoutIntent?.state === 'creating' ? a.checkoutIntent.base : undefined),
      stopping: a.phase === 'running' && !!this.live.get(a.attemptId)?.abort.signal.aborted };
  }

  private resources(a: Attempt): WorkerResource[] {
    const grant = this.authorize(a.caller);
    const directory = a.isolation?.directory ?? a.scratchDirectory
      ?? (a.workspace.mode === 'direct' ? grant?.projects.find(p => p.id === a.projectId)?.directory : undefined);
    const common = { ...receipt(a), lastUsed: a.updatedAt ?? a.createdAt, projectId: a.projectId,
      accepted: a.accepted, directory, owner: 'desktop' as const, expiry: 'never' as const };
    const active = a.phase === 'running' || this.privateRuns.has(a.attemptId)
      || this.nativeRuns.get(a.taskId)?.ticket.attemptId === a.attemptId;
    const writer = !!grant?.hasWriter?.(a.taskId);
    const unknown = !this.healthy || uncertain(a);
    const usingWorkspace = active || a.edit?.state === 'applying';
    const pending = !a.decision && (a.disposition === 'recycle' || a.disposition === 'retain');
    const materials: WorkerResource[] = [];
    const nativeId = a.native?.id ?? a.nativeArchive;
    if (nativeId) {
      const id = `native:${nativeId}`;
      const bytes = this.store.privateBytes?.(id);
      if (bytes !== undefined || a.native?.saved || a.nativeArchive)
        materials.push({ ...common, kind: 'native', id, bytes, active,
          reason: unknown || !bytes ? 'unconfirmed' : active ? 'working' : 'protected' });
    }
    for (const kind of ['edit', 'local', 'handoff'] as const) {
      if (kind === 'handoff' && (!a.control || !a.generation)) continue;
      const id = `${kind}:${kind === 'handoff' ? a.generation : a.attemptId}`;
      const bytes = this.store.privateBytes?.(id);
      if (bytes === undefined && !(kind === 'edit' && a.edit)) continue;
      const busy = kind === 'local' ? this.privateRuns.has(a.attemptId)
        : kind === 'edit' && a.edit?.state === 'applying';
      materials.push({ ...common, kind, id, bytes, active: busy,
        reason: unknown || !bytes ? 'unconfirmed' : busy ? 'working'
          : kind === 'edit' && a.edit?.state === 'pending' ? 'review' : 'protected' });
    }
    return [
      { ...common, kind: 'reply', id: `reply:${a.attemptId}`, active,
        ...(a.recycleAfter && { expiry: 'review-at' as const, reviewAt: a.recycleAfter }),
        bytes: this.store.answerBytes?.(a.attemptId), action: pending ? 'decide' : undefined,
        reason: a.decision === 'approved' && a.disposition === 'recycle' ? 'recycled' : unknown ? 'unconfirmed'
          : active ? 'working' : a.retained ? 'retained' : !a.accepted || pending ? 'review' : 'protected' },
      ...materials,
      { ...common, kind: 'runtime', id: `runtime:${a.taskId}`, active: active || writer, expiry: 'idle',
        action: a.phase === 'running' ? 'stop' : undefined,
        reason: unknown ? 'unconfirmed' : active ? 'working' : writer ? 'protected'
          : a.release === 'confirmed' ? 'released' : 'unconfirmed' },
      { ...common, kind: 'workspace', id: `workspace:${a.workspace.mode === 'direct' ? a.projectId : a.taskId}`,
        active: usingWorkspace || writer, owner: a.workspace.mode === 'direct' ? 'external' : 'desktop',
        reason: !directory || unknown ? 'unconfirmed' : a.checkoutReleasedAt !== undefined ? 'released' : a.workspace.mode === 'direct' ? 'external'
          : usingWorkspace ? 'working' : a.retained ? 'retained' : 'protected' },
    ];
  }

  private localTurn(anchor: WorkerRow, viewAttempt: string) {
    // The renderer must still hold the current task reference. Historical IDs
    // only select public evidence within that same authorized task.
    const turns = this.attempts.filter(a => a.taskId === anchor.taskId);
    const latest = turns.at(-1);
    if (!latest || latest.attemptId !== anchor.attemptId) return fail('stale');
    const grant = this.check(latest.caller, latest.revision);
    const stale = !this.authorizationMatches(latest, grant);
    if (turns.some(a => a.caller !== latest.caller || a.revision !== latest.revision || a.worker !== latest.worker
      || a.projectId !== latest.projectId || a.workspace.mode !== latest.workspace.mode
      || !stale && !this.inScope(a, grant)))
      return fail('scope');
    const i = turns.findIndex(a => a.attemptId === viewAttempt);
    if (i < 0) return fail('stale');
    const attempt = turns[i], historical = attempt !== latest;
    const history = { position: i + 1, total: turns.length, previous: turns[i - 1]?.attemptId, next: turns[i + 1]?.attemptId };
    return { attempt, historical, history, grant, stale };
  }

  localArchive(anchor: WorkerRow, viewAttempt: string) {
    const { attempt: a } = this.localTurn(anchor, viewAttempt);
    if (a.control !== 'returned' && a.native?.phase !== 'review') return fail('stale');
    const id = a.native?.saved ? a.native.id : a.nativeArchive;
    const turns = this.privateHistory(viewAttempt);
    if (!id) return { turns };
    const checkpoint = JSON.parse(this.store.readPrivate?.(`native:${id}`) ?? 'null');
    if (checkpoint?.taskId !== a.taskId || checkpoint.attemptId !== viewAttempt
      || checkpoint.revision !== a.revision || !checkpoint.saved) return fail('unconfirmed');
    return { turns, archive: { id, saved: checkpoint.saved as NativeCheckpoint } };
  }

  localTimeline(anchor: WorkerRow, viewAttempt: string, cursor: number): WorkerTimelinePage {
    const { attempt, grant, history } = this.localTurn(anchor, viewAttempt);
    if (!Number.isSafeInteger(cursor) || cursor < 0) return fail('invalid-input');
    const recorded = !!attempt.recorded;
    if (recorded && (!grant.recordConversation || !this.store.timeline)) return fail('scope');
    const events = recorded ? this.store.timeline!(attempt.attemptId, cursor) : [];
    const { attemptId, createdAt, phase, control, stopping, accepted, release, decision, disposition } = this.localRow(attempt, anchor);
    return { ...receipt(attempt), recorded, cleared: !!attempt.timelineCleared,
      reading: { attemptId, history, createdAt, phase, control, stopping, accepted, release, decision, disposition,
        ...(attempt.evidence?.budget?.forcedFinish && { evidence: attempt.evidence }),
        ...(recorded || attempt.timelineCleared ? { tools: [] } : this.publicOutput(attemptId)) },
      incomplete: !!attempt.timelineGap || !!attempt.truncated || attempt.phase === 'unconfirmed',
      recycled: attempt.disposition === 'recycle' && attempt.decision === 'approved',
      events, cursor: events.at(-1)?.seq ?? cursor, more: events.length === 64 };
  }

  private canClear(attempt: Attempt, grant: WorkerGrant) {
    return !!(this.authorizationMatches(attempt, grant) && grant.recordConversation && attempt.recorded && this.store.clearTimeline
      && done(attempt) && attempt.release === 'confirmed' && !attempt.retained && !attempt.label
      && (!attempt.control || attempt.control === 'converted' || attempt.control === 'returned')
      && !editing(attempt) && !grant.hasWriter?.(attempt.taskId)
      && !this.attempts.some(a => a.taskId === attempt.taskId && a.control === 'converting' && a.conversion?.selected.includes(attempt.attemptId)));
  }

  async clearTimeline(anchor: WorkerRow, viewAttempt: string, ready: () => boolean) {
    return this.serialize(async () => {
      const { attempt, grant } = this.localTurn(anchor, viewAttempt);
      if (!ready() || !this.canClear(attempt, grant) || !this.store.clearTimeline) return fail('stale');
      const updated: Attempt = { ...attempt, timelineCleared: true, updatedAt: Date.now() };
      delete updated.recorded;
      delete updated.title;
      delete updated.topic;
      this.store.clearTimeline(updated);
      delete attempt.recorded;
      delete attempt.title;
      delete attempt.topic;
      Object.assign(attempt, updated);
      this.changes++;
    });
  }

  private publicOutput(attemptId: string) {
    const live = this.live.get(attemptId);
    const tools = new Map<string, WorkerProgress>();
    let text = '';
    for (const chunk of live?.chunks ?? []) {
      if (typeof chunk === 'string') text += chunk;
      else tools.set(chunk.id, chunk);
    }
    const summary = live ? live.budget?.forcedFinish ? text.slice(-16000) : text.slice(0, 16000) : this.store.answer?.(attemptId);
    return { summary, tools: [...tools.values()], truncated: text.length > 16000 };
  }

  localDetail(anchor: WorkerRow, viewAttempt = anchor.attemptId): WorkerDetail {
    const { attempt, historical, history, grant, stale } = this.localTurn(anchor, viewAttempt);
    const row = this.localRow(attempt, anchor);
    if (historical) delete row.generation;
    const output = this.publicOutput(row.attemptId);
    let patches: WorkerDetail['patches'];
    let callerReview = false;
    if (!historical && !stale && attempt.edit && this.inScope(attempt, grant)) {
      try {
        const edit = this.readEdit(attempt);
        patches = editPatches(edit);
        callerReview = this.canDelegateReview(attempt, grant) && !automaticRepair(attempt.policy!, edit, attempt.evidence);
      } catch { /* Missing material must block approval. */ }
    }
    return { ...row, history, ...output, ...(callerReview && { callerReview: true }), patch: patches?.length === 1 ? patches[0].patch : undefined,
      ...(patches && patches.length > 1 && { patches }), evidence: attempt.evidence, canClearTimeline: this.canClear(attempt, grant),
      resources: historical || stale ? [] : this.resources(attempt),
      privateTurns: !historical && attempt.control === 'local' ? this.privateHistory(row.attemptId) : undefined,
      truncated: output.truncated || !!attempt.truncated };
  }

  private localTarget(taskId: string, attemptId: string) {
    const a = this.attempts.slice().reverse().find(item => item.taskId === taskId);
    if (!a || a.attemptId !== attemptId || a.accepted || a.disposition || a.phase === 'unconfirmed' || editing(a)) return fail('stale');
    this.checkAttempt(a, true);
    return a;
  }

  private privateHistory(attemptId: string): NonNullable<WorkerDetail['privateTurns']> {
    const live = this.privateRuns.get(attemptId);
    if (live) return live.turns;
    const saved = this.store.readPrivate?.(`local:${attemptId}`);
    if (!saved) return [];
    const turns: NonNullable<WorkerDetail['privateTurns']> = JSON.parse(saved);
    return turns.map(t => t.phase === 'running' ? { ...t, phase: 'unconfirmed' } : t);
  }

  // Main-process only. Never accept a runtime id or checkout path from the renderer.
  async reserveNative(taskId: string, attemptId: string, generation: string, ready: () => boolean, resumeReview = false) {
    return this.serialize(async () => {
      const a = this.localTarget(taskId, attemptId);
      const grant = this.check(a.caller, a.revision);
      if (grant.projects.some(p => p.id === a.projectId && p.scope)) return fail('scope');
      const current = () => ready() && grant.current() && a.control === 'local' && a.generation === generation
        && (resumeReview ? a.native?.phase === 'review' : !a.native)
        && !this.nativeRuns.has(taskId) && !this.privateRuns.has(attemptId) && grant.hasWriter?.(taskId) === false;
      if (!current() || !done(a) || a.release !== 'confirmed' || a.workspace.mode !== 'isolated'
        || !a.isolation || a.checkoutReleasedAt !== undefined || a.retained
        || this.privateHistory(attemptId).some(t => t.phase === 'unconfirmed')) return fail('stale');
      const project = await this.verifyWorkspace(a, grant);
      const root = a.isolation.directory;
      if (!current() || project.directory?.path !== root.path || project.directory.dev !== root.dev
        || project.directory.ino !== root.ino) return fail('stale');
      const id = a.native?.saved ? a.native.id : randomUUID();
      let resume: NativeCheckpoint | undefined;
      if (a.native?.saved) {
        const raw = this.store.readPrivate?.(`native:${id}`);
        if (!raw) return fail('unconfirmed');
        const checkpoint = JSON.parse(raw);
        if (checkpoint.taskId !== taskId || checkpoint.attemptId !== attemptId || checkpoint.revision !== a.revision
          || !checkpoint.saved) return fail('unconfirmed');
        resume = checkpoint.saved;
      }
      a.native = { id, phase: 'reserved' };
      a.generation = randomUUID();
      await this.persist(a);
      if (!ready() || !grant.current() || grant.hasWriter?.(taskId) !== false) {
        a.control = 'frozen';
        a.native.phase = 'unconfirmed';
        await this.persist(a);
        return fail('unconfirmed');
      }
      return { id, taskId, attemptId, generation: a.generation, directory: { ...root }, resume };
    });
  }

  async startNative(taskId: string, attemptId: string, generation: string, ready: () => boolean,
    create: (ticket: NativeTicket, authorized: () => boolean) => WorkerNativeRuntime, resumeReview = false,
    invalidated?: () => void) {
    const ticket = await this.reserveNative(taskId, attemptId, generation, ready, resumeReview);
    try {
      const run = await this.serialize(async () => {
        const a = this.localTarget(taskId, attemptId);
        const grant = this.check(a.caller, a.revision);
        const authorized = () => this.healthy && grant.current() && a.control === 'local'
          && a.generation === ticket.generation && a.native?.id === ticket.id
          && (a.native.phase === 'reserved' || a.native.phase === 'active')
          && this.nativeRuns.get(taskId)?.ticket === ticket;
        if (!ready() || this.nativeRuns.has(taskId) || a.generation !== ticket.generation
          || a.native?.id !== ticket.id || a.native.phase !== 'reserved') return fail('stale');
        const entry = { ticket, caller: a.caller, runtime: create(ticket, authorized) };
        entry.runtime.onUnexpectedExit = () => {
          if (this.nativeRuns.get(taskId) !== entry) return;
          // A failed stop keeps ownership registered. Never reopen or retry the turn.
          void this.freezeNative(ticket).then(invalidated, () => invalidated?.());
        };
        this.nativeRuns.set(taskId, entry);
        return entry;
      });
      await run.runtime.start();
      await this.serialize(async () => {
        const a = this.localTarget(taskId, attemptId);
        if (!ready() || this.nativeRuns.get(taskId) !== run || a.native?.phase !== 'reserved'
          || a.native.id !== ticket.id || a.generation !== ticket.generation) return fail('stale');
        run.runtime.require(ticket.generation);
        a.native.phase = 'active';
        await this.persist(a);
        run.runtime.require(ticket.generation);
      });
      return ticket.generation;
    } catch {
      await this.freezeNative(ticket);
      return fail('unconfirmed');
    }
  }

  nativeRuntime(taskId: string, attemptId: string, generation: string) {
    const a = this.localTarget(taskId, attemptId);
    const run = this.nativeRuns.get(taskId);
    if (!run || a.native?.phase !== 'active' || a.native.id !== run.ticket.id
      || a.generation !== generation || run.ticket.generation !== generation) return fail('stale');
    run.runtime.require(generation);
    return run.runtime;
  }

  private sharedProjection(a: Attempt) {
    const raw = this.store.readPrivate?.(`handoff:${a.projectionId}`);
    if (!raw || !a.isolation) return fail('unconfirmed');
    const saved = JSON.parse(raw) as { taskId: string; revision: string; caller: string; summary: string; view: WorkerProjection };
    if (saved.taskId !== a.taskId || saved.revision !== a.revision || saved.caller !== a.caller
      || typeof saved.summary !== 'string' || saved.view?.base !== a.isolation.base
      || !Array.isArray(saved.view.changes)) return fail('unconfirmed');
    // Later exact, human-approved repairs extend this generation's read set.
    // Never infer permission from a modified working file or a pending proposal.
    const changes = new Map(saved.view.changes.map(change => [change.path, change]));
    let owner = false;
    for (const turn of this.attempts) {
      if (turn.taskId !== a.taskId || turn.projectionId !== a.projectionId) continue;
      if (turn.caller !== a.caller || turn.revision !== a.revision || turn.isolation?.base !== a.isolation.base)
        return fail('unconfirmed');
      if (turn.generation === a.projectionId && turn.control === 'returned') owner = true;
      else if (turn.edit?.state === 'applied') {
        if (turn.edit.paths) {
          for (const file of editFiles(this.readEdit(turn)))
            changes.set(file.path, { path: file.path, after: textDigest(file.after) });
        } else {
          const { path, after } = turn.edit;
          changes.set(path, { path, after });
        }
      }
      if (turn === a) break;
    }
    if (!owner) return fail('unconfirmed');
    return { summary: saved.summary, view: { ...saved.view, changes: [...changes.values()] },
      acknowledge: digest([a.projectionId, raw]) };
  }

  async drainNative(taskId: string, attemptId: string, generation: string, ready: () => boolean,
    stopLocalResources: () => Promise<void>) {
    const run = await this.serialize(async () => {
      const runtime = this.nativeRuntime(taskId, attemptId, generation);
      const a = this.localTarget(taskId, attemptId);
      const entry = this.nativeRuns.get(taskId)!;
      if (!ready() || runtime !== entry.runtime) return fail('stale');
      const checkpoint = runtime.checkpoint(generation);
      a.native!.phase = 'draining';
      await this.persist(a);
      return { entry, checkpoint };
    });
    try {
      await run.entry.runtime.stop();
      await stopLocalResources();
      const saved = await run.checkpoint?.();
      await this.serialize(async () => {
        const a = this.localTarget(taskId, attemptId);
        if (!ready() || this.nativeRuns.get(taskId) !== run.entry || a.native?.phase !== 'draining'
          || a.generation !== generation || a.native.id !== run.entry.ticket.id) return fail('stale');
        if (saved) {
          if (!this.store.savePrivate) return fail('unavailable');
          await this.store.savePrivate(`native:${a.native.id}`, JSON.stringify({ taskId, attemptId, revision: a.revision, saved }));
          a.native.saved = true;
        }
        a.native.phase = 'review';
        await this.persist(a);
        this.nativeRuns.delete(taskId);
      });
    } catch {
      await this.freezeNative(run.entry.ticket);
      return fail('unconfirmed');
    }
  }

  private async reviewSource(taskId: string, attemptId: string, generation: string, ready: () => boolean, signal: AbortSignal) {
    const a = this.localTarget(taskId, attemptId);
    const grant = this.check(a.caller, a.revision);
    const current = () => this.healthy && ready() && grant.current() && !signal.aborted && a.control === 'local'
      && a.generation === generation && a.native?.phase === 'review' && !this.nativeRuns.has(taskId)
      && grant.hasWriter?.(taskId) === false;
    const project = grant.projects.find(p => p.id === a.projectId && p.isolated);
    if (!current() || !project || !grant.projection || !a.isolation) return fail('stale');
    const source = await grant.projection(taskId, project.directory, a.isolation, current, signal);
    return { a, source, current };
  }

  async reviewNative(taskId: string, attemptId: string, generation: string, ready: () => boolean, signal: AbortSignal) {
    const { source } = await this.reviewSource(taskId, attemptId, generation, ready, signal);
    return source.review(generation);
  }

  async returnNative(taskId: string, attemptId: string, generation: string, review: string,
    paths: string[], summary: string, ready: () => boolean, signal: AbortSignal) {
    if (!this.store.savePrivate || !this.store.readPrivate || summary.length > 4000 || summary.includes('\0'))
      return fail('invalid-input');
    const { a, source, current } = await this.reviewSource(taskId, attemptId, generation, ready, signal);
    const view = await source.approve(generation, review, paths);
    const material = JSON.stringify({ taskId, revision: a.revision, caller: a.caller, summary, view });
    if (material.length > 96000) return fail('limit');
    await this.serialize(async () => {
      if (!current() || this.localTarget(taskId, attemptId) !== a) return fail('stale');
      this.checkCapacity(a.caller, a.worker);
      a.projectionId = a.generation = randomUUID();
      if (a.native?.saved) a.nativeArchive = a.native.id;
      delete a.native;
      a.control = 'returning';
      await this.persist(a, undefined, material);
      if (!ready() || signal.aborted || !this.authorize(a.caller)?.current()) {
        a.control = 'frozen';
        await this.persist(a);
        return fail('unconfirmed');
      }
      a.control = 'returned';
      await this.persist(a);
    });
  }

  private async freezeNative(ticket: NativeTicket) {
    const run = this.nativeRuns.get(ticket.taskId);
    // Close admission synchronously, even if the account has already disappeared.
    const stop = run?.ticket === ticket ? run.runtime.stop() : undefined;
    const freeze = this.serialize(async () => {
      const a = this.attempts.find(t => t.attemptId === ticket.attemptId);
      if (!a || a.native?.id !== ticket.id || a.generation !== ticket.generation || a.control === 'frozen') return;
      a.native.phase = 'unconfirmed';
      a.control = 'frozen';
      if (this.healthy) await this.persist(a);
    });
    const settled = await Promise.allSettled([stop, freeze]);
    if (settled.some(s => s.status === 'rejected')) return fail('unconfirmed');
    if (this.nativeRuns.get(ticket.taskId)?.ticket === ticket) this.nativeRuns.delete(ticket.taskId);
  }

  async privateTurn(taskId: string, attemptId: string, generation: string, message: string | undefined, ready: () => boolean) {
    const pending = await this.serialize(async () => {
      const a = this.localTarget(taskId, attemptId);
      if (!ready() || a.native || a.control !== 'local' || a.generation !== generation) return fail('stale');
      const active = this.privateRuns.get(attemptId);
      if (message === undefined) {
        if (!active) return fail('stale');
        active.abort.abort();
        return;
      }
      if (active || this.running.size >= 8) return fail('busy');
      const grant = this.check(a.caller, a.revision);
      if (a.profileRevision !== (grant.profiles && describeProfile(grant, a.worker).profileRevision)) return fail('stale');
      if (!grant.releaseWriter || !this.store.savePrivate || !this.store.readPrivate) return fail('unsupported');
      const turns = this.privateHistory(attemptId);
      if (turns.length >= 4) return fail('limit');
      if (turns.some(t => t.phase === 'unconfirmed')) return fail('unconfirmed');
      const abort = new AbortController();
      const turn = { prompt: message, reply: '', phase: 'running' as Phase };
      const context = turns.map(t => `User: ${t.prompt}\nAssistant: ${t.reply}`).join('\n').slice(-16000);
      turns.push(turn);
      const save = () => this.store.savePrivate!(`local:${attemptId}`, JSON.stringify(turns));
      const id = randomUUID();
      const budget = this.budget(id, a.caller, a.worker, grant.requestLimit, grant.dailyLimit);
      try { save(); } catch (error) { budget.finish(); throw error; }
      this.privateRuns.set(attemptId, { abort, caller: a.caller, turns });
      const current = () => grant.current() && a.control === 'local' && a.generation === generation
        && this.healthy && this.privateRuns.get(attemptId)?.abort === abort;
      const branch = randomUUID();
      const run = async () => {
        let phase: Phase = 'unconfirmed';
        try {
          const project = await this.verifyWorkspace(a, grant);
          let projected: ProjectedReader | undefined;
          if (a.projectionId) {
            const source = grant.projects.find(p => p.id === a.projectId && p.isolated)?.directory;
            if (!a.isolation || !source || !grant.projection) return fail('scope');
            projected = (await grant.projection(a.taskId, source, a.isolation, current, abort.signal))
              .open(this.sharedProjection(a).view);
          }
          if (!current() || abort.signal.aborted) phase = 'cancelled';
          else phase = await this.execute({ taskId: branch, attemptId: id, caller: a.caller, worker: a.worker,
            modelRequest: budget.request, requestBudget: budget.count, projected,
            continuation: false, project, signal: abort.signal, current,
            message: context ? `Private conversation:\n${context}\n\nUser: ${message}` : message,
            publish: text => { if (current() && !abort.signal.aborted) turn.reply = (turn.reply + text).slice(0, 8000); },
            progress: () => {} });
        } finally {
          try { await grant.releaseWriter!(branch); }
          catch { phase = 'unconfirmed'; }
          turn.phase = phase;
          try { save(); } finally { this.privateRuns.delete(attemptId); }
        }
      };
      const work = run().finally(() => { budget.finish(); this.running.delete(work); });
      this.running.set(work, a.caller);
      return { work };
    });
    await pending?.work;
  }

  async transfer(taskId: string, attemptId: string, request: { stop: boolean } | { generation: string; summary?: string }, ready: () => boolean) {
    const taking = 'stop' in request;
    const { target, grant, settled, generation } = await this.serialize(async () => {
      const target = this.localTarget(taskId, attemptId);
      if (!ready() || target.native || (taking ? !!target.control
        : target.control !== 'local' || target.generation !== request.generation)) return fail('stale');
      const grant = this.check(target.caller, target.revision);
      if (!grant.releaseWriter) return fail('unsupported');
      if (this.privateRuns.has(attemptId)) return fail('busy');
      if (!taking && this.privateHistory(attemptId).some(t => t.phase === 'unconfirmed')) return fail('unconfirmed');
      const generation = randomUUID();
      const handoff = !taking && request.summary || undefined;
      if (handoff) {
        if (!this.store.savePrivate) return fail('unsupported');
        this.checkCapacity(target.caller, target.worker);
      }
      target.control = taking ? 'taking' : 'returning';
      target.generation = generation;
      await this.persist(target, undefined, handoff);
      const live = this.live.get(attemptId);
      if (live) {
        live.endLease?.();
        this.wake(live);
        if (taking && request.stop && target.phase === 'running') live.abort.abort();
      }
      return { target, grant, settled: live?.settled, generation };
    });
    // Never wait for a native writer under the journal's mutation queue.
    try {
      await settled;
      await grant.releaseWriter!(taskId);
      if (!taking) await this.verifyWorkspace(target, grant);
      await this.serialize(async () => {
        if (!ready() || !grant.current() || this.localTarget(taskId, attemptId) !== target || !done(target))
          return fail('stale');
        target.control = taking ? 'local' : 'returned';
        await this.persist(target);
      });
      return generation;
    } catch {
      await this.serialize(async () => {
        target.control = 'frozen';
        if (this.healthy) await this.persist(target);
      });
      return fail('unconfirmed');
    }
  }

  async convert(anchor: WorkerRow, action: Extract<WorkerAction, { type: 'convert' }>,
    write: (copy: WorkerCopy, ready: () => boolean) => Promise<void>, ready: () => boolean) {
    return this.serialize(async () => {
      const { attempt: a, grant } = this.localTurn(anchor, action.attemptId);
      if (!this.authorizationMatches(a, grant)) return fail('stale');
      const valid = () => ready() && grant.current() && !grant.hasWriter?.(a.taskId) && !this.privateRuns.has(a.attemptId);
      if (!valid() || a.native || !grant.recordConversation || !this.store.timeline || a.generation !== action.generation
        || a.taskId !== action.taskId || a.attemptId !== anchor.attemptId || !done(a) || editing(a)
        || (a.control !== 'local' && a.control !== 'converting') || a.recycleAfter || a.disposition
        || a.conversion && JSON.stringify(a.conversion.selected) !== JSON.stringify(action.selected)) return fail('stale');
      if (this.privateHistory(a.attemptId).some(t => t.phase === 'unconfirmed')) return fail('unconfirmed');
      const selected = this.attempts.filter(t => t.taskId === a.taskId && action.selected.includes(t.attemptId));
      if (!selected.length || selected.length > 64 || selected.length !== action.selected.length) return fail('stale');
      const turns = selected.map((t, i) => {
        if (t.attemptId !== action.selected[i] || !t.recorded || t.timelineGap || t.truncated
          || t.phase !== 'end_turn' || t.recycleAfter || t.recycledAt) return fail('stale');
        const request = this.store.timeline!(t.attemptId, 0)[0];
        const reply = this.store.answer?.(t.attemptId);
        if (!request || request.kind !== 'request' || !reply) return fail('stale');
        return { request: request.text, reply, model: anchor.model };
      });
      if (!a.conversion) {
        a.conversion = { id: randomUUID(), time: Date.now(), selected: [...action.selected] };
        a.control = 'converting';
        await this.persist(a);
      }
      await write({ id: a.conversion.id, time: a.conversion.time, turns, publishing: a.conversion.publishing,
        fence: async () => {
          if (!valid() || !a.conversion || !this.healthy) return fail('stale');
          a.conversion.publishing = true;
          await this.persist(a);
        } }, valid);
      if (!valid()) return fail('unconfirmed');
      a.control = 'converted';
      await this.persist(a);
    });
  }

  private readEdit(a: Attempt) {
    const saved = this.store.readPrivate?.(`edit:${a.attemptId}`);
    if (!saved || !a.edit) return fail('unconfirmed');
    const edit: WorkerEdit = JSON.parse(saved);
    if (edit.path !== a.edit.path || editDigest(edit) !== a.edit.digest
      || textDigest(edit.before) !== a.edit.before || textDigest(edit.after) !== a.edit.after) return fail('unconfirmed');
    return edit;
  }

  async setPolicy(action: Extract<WorkerAction, { type: 'worker-policy' }>, ready: () => boolean) {
    await this.serialize(async () => {
      const a = this.attempts.slice().reverse().find(item => item.taskId === action.taskId);
      if (!ready() || !a || a.attemptId !== action.attemptId || a.policy?.version !== action.version
        || !validWorkerPolicy(action.policy) || a.control || a.accepted || a.disposition || a.phase === 'unconfirmed'
        || a.edit?.state === 'applying' || a.edit?.state === 'unknown') return fail('stale');
      if (this.checkAttempt(a, true).projects.some(p => p.id === a.projectId && p.scope)) return fail('scope');
      a.policy = { ...action.policy, version: randomUUID() };
      // Changing modes never silently authorizes an already staged patch.
      delete a.reviewVersion;
      await this.persist(a);
      const live = this.live.get(a.attemptId);
      if (live) this.wake(live);
    });
  }

  private canDelegateReview(a: Attempt, grant: WorkerGrant) {
    return !grant.projects.some(p => p.id === a.projectId && p.scope)
      && !a.control && a.edit?.state === 'pending' && a.policy?.reviewer === 'caller'
      && a.reviewVersion === a.policy.version && a.policy.preset !== 'full-access'
      && !!grant.ownerTag && grant.ownerTag === a.ownerTag;
  }

  private publicPolicy(a: Attempt) {
    if (!a.policy) return {};
    const grant = this.check(a.caller, a.revision);
    if (!this.authorizationMatches(a, grant)) return {};
    const policy = { ...a.policy };
    if (a.edit && this.canDelegateReview(a, grant) && this.inScope(a, grant)) {
      const edit = this.readEdit(a);
      if (!automaticRepair(policy, edit, a.evidence)) return { policy, review: { digest: a.edit.digest,
        ...(a.directSource && { mode: 'direct', projectId: a.projectId }),
        ...(edit.additional ? { patches: editPatches(edit) } : { patch: editPatch(edit) }) } };
    }
    return { policy };
  }

  async decideEdit(action: Extract<WorkerAction, { type: 'edit' }>, ready: () => boolean,
    route?: { caller: string; version: string; source: 'automatic' | 'caller'; escalate?: boolean; fileCount?: number }) {
    const pending = await this.serialize(async () => {
      const a = this.attempts.slice().reverse().find(item => item.taskId === action.taskId);
      if (!ready() || !a || a.attemptId !== action.attemptId || a.edit?.state !== 'pending'
        || a.edit.digest !== action.digest || a.control || a.accepted || a.disposition || a.phase !== 'end_turn'
        || !(a.isolation || a.directSource) || a.worker !== 'repair') return fail('stale');
      const currentGrant = this.checkAttempt(a, true);
      if (route) {
        if (currentGrant.projects.some(p => p.id === a.projectId && p.scope)) return fail('scope');
        if (a.caller !== route.caller || !a.policy || route.version !== a.policy.version || route.version !== a.reviewVersion)
          return fail('stale');
        if (route.source === 'caller' ? !this.publicPolicy(a).review : !automaticRepair(a.policy, this.readEdit(a), a.evidence)) return fail('scope');
        if (route.escalate) {
          delete a.reviewVersion;
          a.reviewedBy = 'escalated';
          await this.persist(a);
          return;
        }
      }
      if (!action.approve) {
        a.reviewedBy = route?.source ?? 'local';
        a.edit.state = 'rejected';
        await this.persist(a);
        return;
      }
      const grant = this.check(a.caller, a.revision);
      if (!grant.applyEdit || !grant.ownerTag || grant.ownerTag !== a.ownerTag || !this.inScope(a, grant)) return fail('scope');
      const edit = this.readEdit(a);
      const patches = editPatches(edit);
      if (route?.source === 'caller' && (route.fileCount ?? 1) !== patches.length) return fail('stale');
      if (this.running.size >= 8 && route?.source !== 'automatic') return fail('busy');
      a.reviewedBy = route?.source ?? 'local';
      a.edit.state = 'applying';
      await this.persist(a);
      // Register before releasing the queue so disconnect cannot finish
      // between the durable intent and the native helper's final receipt.
      // Serialize only the commit phase, across all connections sharing this directory.
      const key = a.directSource && `${a.directSource.dev}:${a.directSource.ino}`;
      const previous = key ? this.directWrites.get(key) : undefined;
      const work = (previous ?? Promise.resolve()).then(() => this.finishEdit(a, grant, edit, ready)).finally(() => {
        if (key && this.directWrites.get(key) === work) this.directWrites.delete(key);
        this.running.delete(work);
      });
      if (key) this.directWrites.set(key, work);
      this.running.set(work, a.caller);
      return { work };
    });
    await pending?.work;
  }

  private async finishEdit(a: Attempt, grant: WorkerGrant, edit: WorkerEdit, ready: () => boolean) {
    const current = () => {
      const fresh = this.authorize(a.caller);
      return this.healthy && ready() && grant.current() && a.edit?.state === 'applying'
        && fresh?.revision === a.revision && fresh.current() && this.authorizationMatches(a, fresh)
        && fresh.ownerTag === a.ownerTag && this.inScope(a, fresh);
    };
    let result: 'applied' | 'stale' | 'unknown' = 'stale';
    try {
      const project = await this.verifyWorkspace(a, grant, !!a.directSource);
      if (current() && (project.mode === 'isolated' || project.mode === 'direct' && a.directSource)) {
        // The helper commits one file at a time. Never report "stale/no writes"
        // once any file might have been committed, even on cancellation.
        let written = 0;
        for (const file of editFiles(edit)) {
          result = 'unknown';
          if (!current()) break;
          const state = await grant.applyEdit!(project.directory, file, current);
          if (state !== 'applied') { result = written ? 'unknown' : state; break; }
          written++;
          result = 'applied';
        }
      }
    } catch { /* A failed write may have modified the checkout. Never retry it. */ }
    await this.serialize(async () => {
      if (!this.healthy || a.edit?.state !== 'applying') return fail('unconfirmed');
      a.edit.state = result;
      await this.persist(a);
    });
  }

  retentionTarget(caller: string, taskId: string, attemptId: string) {
    const a = this.latest(caller, taskId);
    this.checkAttempt(a, true);
    if (a.attemptId !== attemptId || a.disposition !== 'retain' || a.decision || a.control
      || a.phase !== 'end_turn' || a.release !== 'confirmed' || !a.projectId) return fail('stale');
    return { caller, taskId, attemptId, revision: a.revision, projectId: a.projectId,
      worker: a.worker, version: digest([a.inputHash, a.updatedAt, a.profileRevision, a.generation, a.isolation, a.baseline]) };
  }

  async decide(action: Extract<WorkerAction, { type: 'decide' }>, ready: () => boolean) {
    return this.serialize(async () => {
      const a = this.attempts.find(item => item.attemptId === action.attemptId);
      if (!a || a.taskId !== action.taskId || this.latest(a.caller, a.taskId) !== a || !ready()
        || a.disposition !== action.request || a.decision || a.control || !done(a)) return fail('stale');
      const grant = this.checkAttempt(a, true);
      if (!action.approve) {
        a.decision = 'rejected';
        await this.persist(a);
        return;
      }
      if (a.release !== 'confirmed' || grant.hasWriter?.(a.taskId) || a.phase !== 'end_turn'
        || !this.store.answer?.(a.attemptId)) return fail('unconfirmed');
      if (action.request === 'recycle') {
        if (!a.accepted || a.retained || !this.store.recycle || this.live.get(a.attemptId)?.wake.size) return fail('scope');
        const updatedAt = Date.now();
        this.store.recycle({ ...a, decision: 'approved', updatedAt, recycledAt: updatedAt });
        a.recycledAt = updatedAt;
        a.updatedAt = updatedAt;
        this.live.delete(a.attemptId);
        a.decision = 'approved';
        this.changes++;
        return;
      }
      await this.verifyWorkspace(a, grant, true);
      this.checkAttempt(a, true);
      if (!ready() || !grant.current()) return fail('revoked');
      a.decision = 'approved';
      a.retained = true;
      a.generation = randomUUID();
      await this.persist(a);
    });
  }

  private async verifyWorkspace(a: Attempt, grant: WorkerGrant, checkRevision = false) {
    const project = await resolveWorkerProject(grant, a.workspace, 'read');
    if (project.projectId !== a.projectId) return fail('scope');
    if (project.mode === 'direct' && (checkRevision || a.retained)) {
      if (!grant.projectRevision || !a.baseline || digest(await grant.projectRevision(project.directory.path)) !== a.baseline)
        return fail('stale');
    } else if (project.mode === 'scratch') {
      if (!a.scratchDirectory || !grant.prepareScratch) return fail('scope');
      project.directory = await grant.prepareScratch(a.taskId, a.scratchDirectory);
    } else if (project.mode === 'isolated') {
      if (!a.isolation || !grant.prepareIsolation) return fail('scope');
      const binding = await grant.prepareIsolation(a.taskId, project.directory, () => grant.current(),
        a.isolation, async () => fail('scope'));
      project.directory = binding.directory;
    }
    return project;
  }

  setDailyNotice(anchor: WorkerRow, dismissed: boolean, ready: () => boolean) {
    return this.serialize(async () => {
      const { attempt } = this.localTurn(anchor, anchor.attemptId);
      if (!ready() || !canDismissNotice(attempt)) return fail('stale');
      if (!!attempt.dailyDismissed === dismissed) return;
      attempt.dailyDismissed = dismissed || undefined;
      await this.persist(attempt);
    });
  }

  labelLocal(taskId: string, attemptId: string, label: string, ready: () => boolean) {
    return this.serialize(async () => {
      const a = this.attempts.slice().reverse().find(item => item.taskId === taskId);
      if (!a || a.attemptId !== attemptId || !ready()) return fail('stale');
      this.checkAttempt(a);
      a.label = label || undefined;
      if (a.label) { delete a.recycleAfter; delete a.cleanup; }
      await this.persist(a);
      this.checkAttempt(a);
    });
  }

  protectReply(taskId: string, attemptId: string, ready: () => boolean) {
    return this.serialize(async () => {
      const a = this.attempts.find(item => item.attemptId === attemptId);
      if (!a || a.taskId !== taskId || (!a.recycleAfter && !a.cleanup) || !ready()) return fail('stale');
      this.checkAttempt(a);
      delete a.recycleAfter;
      delete a.cleanup;
      await this.persist(a);
    });
  }

  // A continuation can share its predecessor's runner. Only the final exit
  // confirms release; any explicit uncertainty or human work protects the chain.
  private disposable(a: Attempt, grant: WorkerGrant, turns: Attempt[]) {
    return !!(grant.ownerTag && this.store.purgeHistory && grant.hasWriter && turns.length
      && turns.every(t => t.caller === a.caller && t.revision === a.revision && t.ownerTag === grant.ownerTag
        && this.authorizationMatches(t, grant)
        && this.inScope(t, grant) && t.phase === 'end_turn' && !t.edit && !t.control && !t.native && !t.nativeArchive
        && !t.retained && !t.label && !t.decision && !t.disposition && !t.conversion && !t.projectionId
        && t.release !== 'unknown' && t.release !== 'pending' && !this.privateRuns.has(t.attemptId)
        && !this.store.privateBytes?.(`local:${t.attemptId}`)));
  }

  expireReplies() {
    return this.serialize(async () => {
      if (!this.store.recycle || !this.healthy) return 0;
      const now = Date.now();
      let removed = 0;
      const chains = new Map<string, Attempt[]>();
      for (const a of this.attempts) {
        const chain = chains.get(a.taskId);
        if (chain) chain.push(a);
        else chains.set(a.taskId, [a]);
      }
      const seen = new Set<string>();
      for (let i = this.attempts.length - 1; i >= 0 && removed < 32; i--) {
        const a = this.attempts[i];
        if (seen.has(a.taskId)) continue;
        seen.add(a.taskId);
        if (a.cleanup) {
          const { trashAt, purgeAt, requested } = a.cleanup;
          if ((purgeAt ?? trashAt) > now || !a.accepted || a.release !== 'confirmed') continue;
          const grant = this.authorize(a.caller);
          const turns = chains.get(a.taskId)!;
          if (!grant?.cleanup || !grant.current() || grant.revision !== a.revision
            || (requested ? !grant.cleanup.caller : trashAt < a.createdAt + grant.cleanup.days * day)
            || !this.disposable(a, grant, turns) || grant.hasWriter!(a.taskId)
            || turns.some(t => this.live.get(t.attemptId)?.wake.size)) continue;
          if (!purgeAt) {
            // Offline time before the first sweep never consumes the undo window.
            a.cleanup = { ...a.cleanup, purgeAt: now + day };
            await this.persist(a);
          } else {
            const changes = turns.map(before => {
              const after: Attempt = { ...before, timelineCleared: true, purged: true, disposition: 'recycle',
                decision: 'approved', updatedAt: now, recycledAt: now };
              delete after.cleanup;
              delete after.recorded;
              delete after.title;
              delete after.topic;
              return { before, after };
            });
            this.store.purgeHistory!(changes);
            for (const { before, after } of changes) {
              delete before.cleanup;
              delete before.recorded;
              delete before.title;
              delete before.topic;
              Object.assign(before, after);
              this.live.delete(before.attemptId);
            }
            this.changes++;
          }
          removed++;
          continue;
        }
        if (!a.recycleAfter || a.recycleAfter > now || !a.accepted || a.phase !== 'end_turn'
          || a.release !== 'confirmed' || a.retained || a.label || a.decision || a.control || a.disposition
          || this.privateRuns.has(a.attemptId) || this.live.get(a.attemptId)?.wake.size) continue;
        const grant = this.authorize(a.caller);
        if (!grant?.expireReplies || !grant.ownerTag || grant.ownerTag !== a.ownerTag
          || !grant.hasWriter || grant.hasWriter(a.taskId)) continue;
        try { this.checkAttempt(a, true); } catch { continue; }
        if (!this.store.answer?.(a.attemptId)) continue;
        // The persisted deadline is the intent. Re-check it in the same SQL
        // statement that drops the encrypted public payload, never its key.
        const next: Attempt = { ...a, disposition: 'recycle', decision: 'approved', updatedAt: now, recycledAt: now };
        delete next.recycleAfter;
        this.store.recycle(next, a.recycleAfter);
        delete a.recycleAfter;
        Object.assign(a, next);
        this.live.delete(a.attemptId);
        this.changes++;
        removed++;
      }
      return removed;
    });
  }

  stopLocal(taskId: string, attemptId: string, ready = () => true) {
    return this.serialize(async () => {
      const a = this.attempts.slice().reverse().find(item => item.taskId === taskId);
      const live = this.live.get(attemptId);
      if (!a || a.phase !== 'running' || a.attemptId !== attemptId || !live) return fail('stale');
      if (!ready()) return fail('busy');
      this.checkAttempt(a);
      live.abort.abort();
    });
  }

  recordExit(caller: string, taskId: string, attemptId: string) {
    return this.serialize(async () => {
      const a = this.attempts.slice().reverse().find(item => item.taskId === taskId);
      // Private branches are not public attempts. Neither a late exit nor a
      // crashed writer proves the outcome of a different or incomplete turn.
      if (!this.healthy || !a || a.caller !== caller || a.attemptId !== attemptId || !done(a)
        || a.release === 'unknown' || a.release === 'confirmed') return;
      a.release = 'confirmed';
      await this.persist(a);
    });
  }

  async flush() {
    await this.tail;
    await Promise.allSettled(this.running.keys());
    await this.tail;
  }

  handle: WorkerHandler = async (caller, op, signal) => {
    if (op.method === 'session' || op.method === 'batch_status') throw new Error('worker:scope');
    if (op.method === 'review_edit') {
      await this.decideEdit({ type: 'edit', taskId: op.taskId, attemptId: op.attemptId,
        digest: op.digest, approve: op.decision === 'allow' }, () => !signal.aborted,
        { caller, version: op.version, source: 'caller', escalate: op.decision === 'escalate', fileCount: op.fileCount });
      return this.handle(caller, { method: 'result', taskId: op.taskId, attemptId: op.attemptId }, signal);
    }
    if (op.method === 'wait') return this.wait(caller, op, signal);
    if (op.method === 'dispatch' || op.method === 'send') {
      const result = await this.serialize(() => this.start(caller, op, signal));
      if (!('candidates' in result)) return result;
      await this.reconcile(caller, result.grant, signal, result.candidates);
      const retry = await this.serialize(() => this.start(caller, op, signal, result.grant));
      return 'candidates' in retry ? fail('limit') : retry;
    }
    return this.serialize(async () => {
      const grant = this.check(caller);
      if (op.method === 'create_project' || op.method === 'propose' || op.method === 'request_access' || op.method === 'retention_challenge'
        || op.method === 'retention_response' || op.method === 'probe') return fail('unsupported');
      if (op.method === 'discover') {
        const projects = await Promise.all(grant.projects.filter(p => !p.scope || p.scope === 'persistent' || !this.attempts.some(a =>
          a.caller === caller && a.revision === grant.revision && a.projectId === p.id)).map(async p => {
          const isolation = p.isolated && grant.isolationReadiness ? await grant.isolationReadiness(p.directory) : undefined;
          return { id: p.id, alias: p.alias, cwd: p.directory.path, access: p.access, isolated: p.isolated,
            ...(p.direct === false && { direct: false }), ...(allowsRepair(p, 'direct') && { directRepairs: true }),
            ...(isolation && { isolation }), ...(p.repairs && { repairs: true }), ...(p.scope && { scope: p.scope }),
            ...(p.approvedRepair && { repairReviewer: 'local', nativeHandoff: false }) };
        }));
        if (!grant.current() || signal.aborted) return fail('revoked');
        return { workers: [...grant.workers.keys()], scratch: grant.scratch,
          ...(grant.authorizationRevision && { authorizationRevision: grant.authorizationRevision }),
          ...(grant.routes && { routes: grant.routes }),
          ...(grant.cleanup && { cleanup: { ...grant.cleanup } }),
          ...(grant.projects.some(p => allowsRepair(p, 'isolated') || allowsRepair(p, 'direct')) && { repairReview: 1 }),
          ...(grant.projection && grant.projects.some(p => p.isolated) && { nativeHandoff: 1 }),
          ...(op.view !== 'brief' && { ...this.retainedPage(caller, grant, op.afterInstance),
            profiles: [...grant.profiles?.keys() ?? []].map(id => describeProfile(grant, id)) }),
          projects };
      }
      const latest = this.latest(caller, op.taskId);
      if (op.method === 'handoff') {
        this.checkAttempt(latest, true);
        if (latest.attemptId !== op.attemptId || latest.control !== 'returned'
          || !latest.projectionId || latest.generation !== latest.projectionId) return fail('stale');
        if (op.cwd !== undefined && (latest.workspace.mode !== 'isolated' || !grant.projection
          || !grant.projects.some(p => p.isolated && p.id === latest.projectId && p.directory.path === op.cwd))) return fail('stale');
        const { summary, view, acknowledge } = this.sharedProjection(latest);
        return { ...receipt(latest), summary, changes: view.changes, acknowledge, resumeFrom: latest.generation,
          ...(op.cwd !== undefined && { worker: latest.worker }),
          ...(grant.authorizationRevision && { authorizationRevision: grant.authorizationRevision }) };
      }
      if (op.method === 'resume_check') {
        this.checkAttempt(latest, true);
        if (latest.attemptId !== op.attemptId || latest.workspace.mode !== 'direct'
          || !('cwd' in latest.workspace) || latest.workspace.cwd !== op.cwd || !done(latest)
          || !grant.projects.some(p => p.id === latest.projectId && p.directory.path === op.cwd)
          || !latest.generation || !(latest.control === 'returned' || retainedResume(latest))
          || grant.hasWriter?.(latest.taskId) || editing(latest)) return fail('stale');
        return { ...receipt(latest), worker: latest.worker, resumeFrom: latest.generation,
          ...(grant.authorizationRevision && { authorizationRevision: grant.authorizationRevision }) };
      }
      if (latest.control && op.method !== 'result' && op.method !== 'status') return fail('stale');
      const a = op.method === 'result' && op.attemptId !== undefined
        ? this.attempts.find(item => item.caller === caller && item.taskId === op.taskId && item.attemptId === op.attemptId)
        : latest;
      if (!a) return fail('scope');
      this.checkAttempt(a, op.method !== 'status' && op.method !== 'result');
      const live = this.live.get(a.attemptId);
      if (editing(a) && (op.method === 'accept' || op.method === 'dispose')) return fail('stale');
      if (op.method === 'dispose') {
        if (op.attemptId !== a.attemptId || !done(a) || a.disposition && a.disposition !== op.action)
          return fail('stale');
        if (op.action === 'recycle' && (!a.accepted || a.retained)) return fail('scope');
        const scope = grant.projects.find(p => p.id === a.projectId)?.scope;
        if (op.action === 'retain' && (a.checkoutReleasedAt !== undefined || scope && scope !== 'persistent')) return fail('scope');
        if (!a.disposition) {
          a.disposition = op.action;
          delete a.cleanup;
          if (a.retained && op.action === 'hibernate' && a.phase === 'end_turn') a.generation ??= randomUUID();
          delete a.recycleAfter;
          a.release ??= grant.hasWriter?.(a.taskId) ? 'pending' : 'unknown';
          await this.persist(a);
          this.checkAttempt(a);
        }
      }
      if (op.method === 'accept' || op.method === 'cancel') {
        if (op.attemptId !== a.attemptId) return fail('stale');
        if (op.method === 'cancel' && a.edit?.state === 'applying') return fail('busy');
        if (op.method === 'cancel' && a.phase === 'running') live?.abort.abort();
        if (op.method === 'accept' && a.accepted && op.disposition && op.disposition !== a.disposition
          && !(op.disposition === 'recycle' && a.cleanup?.requested)) return fail('stale');
        if (op.method === 'accept' && !a.accepted) {
          if (a.phase !== 'end_turn') return fail('stale');
          if (checkpointOf(a) && !op.acceptPartial) return fail('partial-result');
          if (op.disposition && a.disposition && a.disposition !== op.disposition) return fail('stale');
          const requested = op.disposition === 'recycle';
          const eligible = grant.cleanup && (!op.disposition || requested)
            && this.disposable(a, grant, this.attempts.filter(t => t.taskId === a.taskId));
          if (requested && (!eligible || !grant.cleanup?.caller)) return fail('scope');
          if (op.disposition === 'retain') {
            const scope = grant.projects.find(p => p.id === a.projectId)?.scope;
            if (!a.projectId || a.checkoutReleasedAt !== undefined || scope && scope !== 'persistent') return fail('scope');
          }
          if (op.disposition && !requested) a.disposition = op.disposition;
          if (eligible && grant.cleanup) {
            const now = Math.max(Date.now(), a.createdAt);
            a.cleanup = requested ? { requested, trashAt: now, purgeAt: now + day }
              : { requested, trashAt: now + grant.cleanup.days * day };
          }
          a.accepted = true;
          if (a.retained && !a.disposition) a.generation = randomUUID();
          if (!a.edit && grant.expireReplies && grant.ownerTag && a.ownerTag === grant.ownerTag && !a.disposition && !a.label
            && !a.retained && !this.attempts.some(item => item.taskId === a.taskId && item.control))
            a.recycleAfter = Math.max(Date.now(), a.createdAt) + acceptedReplyLifetime;
          await this.persist(a);
        }
      }
      this.check(caller, a.revision);
      const saved = !live && done(a) ? this.store.answer?.(a.attemptId) : undefined;
      const summary = op.method === 'result' && done(a)
        ? live ? live.chunks.filter(v => typeof v === 'string').join('') : saved : undefined;
      // A clipped summary is not a model cutoff. Only advertise replay while the
      // exact completed stream is still addressable through this caller's wait.
      const replay = summary && summary.length > 16000 && live && a === latest && !a.control && a.phase === 'end_turn'
        && a.disposition !== 'recycle' && a.decision !== 'approved' && !checkpointOf(a)
        ? { cursor: 0, end: live.chunks.length, bytes: Buffer.byteLength(summary),
          sha256: createHash('sha256').update(summary).digest('hex') } : undefined;
      return { ...receipt(a), phase: a.phase, accepted: a.accepted, resultAvailable: (!!live || saved !== undefined) && done(a),
        ...(replay && { replay }),
        ...(a.selection && { selection: a.selection }),
        ...(checkpointOf(a) && { checkpoint: checkpointOf(a) }),
        ...(a.cleanup && { cleanup: { ...a.cleanup } }), ...(a.purged && { purged: true }),
        ...this.publicPolicy(a), ...(a.reviewedBy && { reviewedBy: a.reviewedBy }),
        ...(a.profileRevision && { profileRevision: a.profileRevision }),
        ...(a.checkoutReleasedAt !== undefined && { checkoutReleasedAt: a.checkoutReleasedAt }),
        ...(a.edit && { edit: { ...a.edit } }),
        ...(!a.disposition && a.release && { release: a.release }),
        ...(a.control && { control: a.control, ...(a.control === 'returned' &&
          (a.projectionId === a.generation ? { handoffRequired: true } : { resumeFrom: a.generation })) }),
        ...(op.method === 'status' && a.phase === 'running' && live?.budget && { budget: { ...live.budget } }),
        ...(op.method === 'status' && a.evidence?.budget && { budget: a.evidence.budget }),
        ...(op.method === 'status' && a.evidence?.limit && { limit: a.evidence.limit }),
        ...(op.method === 'result' && a.evidence && { evidence: a.evidence }),
        ...(op.method === 'result' && a.isolation && { branch: a.isolation.branch, base: a.isolation.base }),
        ...(a.disposition && { disposition: a.disposition, release: a.release,
          ...(a.disposition === 'recycle' || a.disposition === 'retain' ? { approval: a.decision ?? 'pending' } : {}) }),
        ...(a === latest && retainedResume(a) && { resumeFrom: a.generation }),
        ...(summary !== undefined && { summary: checkpointOf(a) ? summary.slice(-16000) : summary.slice(0, 16000), truncated: !!a.truncated || a.phase === 'max_tokens' }) };
    });
  };
}
