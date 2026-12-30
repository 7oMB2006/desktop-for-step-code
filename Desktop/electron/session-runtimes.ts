import { createHash, randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { RpcCommandError, RpcProcess } from './runtime';
import { permissionFromStatus } from './permission-status';
import { projectLaunch, ultracodeNotification } from './launch-state';
import { emptyLaunch, type LaunchState } from '../src/launch-state';
import { isUltracodeInput, visibleInputBlocks } from '../src/ultracode-input';
import { isUserMessage } from '../src/user-message';
import { projectInstructionsMessage } from './project-instructions';
import { desktopSystemPolicy } from './workspace-policy';
import { applyMessageEvent } from '../src/message-events';
import { activeHistory, type BranchOperation } from './session-branching';
import { readSessionImage, selectedImage } from './session-image-read';
import { feedbackHistory, type FeedbackHistory } from './feedback-history';
import { guardStopReason, lastGuardTool, sessionTranscript, sessionTranscriptState } from './session-transcript';
import { canResumeGuard, guardPrompt } from './guard-recovery';
import type { BackgroundLaneActivity, Message, Model, ModelSelection, NativeStepExtensionStatus, PermissionPreset, RuntimeEvent, RuntimeState, RuntimeStartupTiming, RuntimeSummary, SessionStats, UIRequest } from '../src/contracts';
import { backgroundAgentsSnapshot } from './background-agents';
import type { BackgroundAgentSnapshot } from '../src/background-agents';
import { backgroundSubagentStates, toolPresentation } from '../src/conversation-presentation';
import { isFullAccessRisk, isSessionAccessRisk, movedAccessRequest } from '../src/full-access-risk';
import { questionnaire } from '../src/questionnaire';
import { cronState, hasScheduledCron, type CronState } from './cron-state';
import { restoreSelectedModel, UnavailableModelError } from './model-preference';
import { isStepPreview } from '../src/step-host-catalog';
import { backgroundLaneStates, backgroundState, hasBackgroundWork, type BackgroundLaneState } from './background-work';
import { taskOutcome } from './task-outcome';
export { taskOutcome } from './task-outcome';
import { completionReview, reviewActive } from '../src/completion-review';
import { runtimeStartup, startupBlocked, type RuntimeStartup } from '../src/runtime-startup';
import type { NativeStepLaunch, SessionTarget } from './native-step-extension';
import type { HookOrigin } from '../src/hook-runtime-contract';
import { normalizedWorkspaceKey } from '../src/workspace-key';
import type { TaskWorkspace } from './task-workspaces';
import type { PluginUpdateRestorationFailure } from '../src/plugin-update';
import type { MobilePermissionInteraction } from './web-remote-permission';

export interface BoundRuntimeStart {
  /** Explicit host capability, never inferred from a model request or project config. */
  subagentApproval?: boolean;
  node: string;
  entry: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  runtimeId: string;
  sessionFile?: string;
  sessionId?: string;
  systemPolicy: string;
  remote: boolean;
}

const fullAccessTimeout = (timeout?: number) => Math.min(Number.isFinite(timeout) && timeout! > 0 ? timeout! : 120000, 120000);
export interface WorkerTransport {
  // Only a process dedicated to this session can expose its PID here.
  readonly pid?: number;
  readonly isResident?: boolean;
  readonly residentRetired?: Promise<void>;
  ownsPreviewListener?(port: number, startedAt: number, signal?: AbortSignal, darwinHelper?: string): Promise<boolean>;
  start(node: string, entry: string, cwd: string, env: NodeJS.ProcessEnv, args?: string[]): void;
  openBound?(input: BoundRuntimeStart): Promise<boolean>;
  request(type: string, args?: Record<string, unknown>, timeout?: number): Promise<any>;
  respond(value: Record<string, unknown>): void;
  hookDecision?(id: string, decision: object): void;
  stop(): Promise<void>;
  stopForUpdate?(): Promise<void>;
  hasNoJobPayload?(): Promise<boolean>;
}
type HookToolCategory = 'read' | 'write' | 'edit' | 'command' | 'search' | 'other';
type HookToolPhase = 'announced' | 'updated' | 'ended';
type HookToolOutcome = 'not_executed' | 'reported_error' | 'returned' | 'unknown';
type HookRunSignal = { type: 'run.started' | 'task.completed' | 'run.closed' } | {
  type: 'tool.phase'; callId: string; category: HookToolCategory; phase: HookToolPhase; outcome?: HookToolOutcome;
};
export type DesktopHookRuntimeEvent = HookRunSignal & { runId: string; epoch: number; sessionId: string };

interface HookSubmission {
  transport: WorkerTransport;
  sessionId: string;
  epoch: number;
  digest: string;
  acceptedAt?: number;
}
interface HookRun {
  id: string;
  generation: number;
  submission: HookSubmission;
  firstMessageAt?: number;
  state: 'unverified' | 'running' | 'completed' | 'closed';
  pending: { signal: HookRunSignal; epoch: number }[];
  flushQueued?: boolean;
}
const hookToolPhases = new Map<string, HookToolPhase>([
  ['tool_execution_start', 'announced'], ['tool_execution_update', 'updated'], ['tool_execution_end', 'ended'],
]);
const hookOriginMaxWait = 60_000;
export function hookToolCategory(name: unknown): HookToolCategory {
  if (typeof name !== 'string' || name.length > 128) return 'other';
  const { kind } = toolPresentation(name, undefined, true, 'en');
  if (kind === 'folder') return 'read';
  if (kind === 'web') return 'search';
  return ['read', 'write', 'edit', 'command', 'search'].includes(kind) ? kind as HookToolCategory : 'other';
}
function hookDigest(value: string) { return createHash('sha256').update(value).digest('hex'); }
function goalCommandExecution(message: unknown): 'run' | 'edit' | 'manage' | undefined {
  if (typeof message !== 'string' || message !== '/goal' && !message.startsWith('/goal ')) return;
  const args = message.slice('/goal'.length).trim().toLowerCase();
  if (!args || ['stop', 'off', 'reset', 'none', 'cancel'].includes(args)) return 'manage';
  const [action, argument] = args.split(/\s+/u, 2);
  if (['status', 'pause', 'clear', 'budget'].includes(action) || action === 'start' && !argument) return 'manage';
  return action === 'edit' ? 'edit' : 'run';
}
export function goalEditMayRun(status?: string) {
  return status === 'active' || status === 'complete' || status === 'budget_limited';
}
export interface RuntimeUpdateTarget {
  readonly worker: SessionRuntime;
  readonly rpc: WorkerTransport;
  readonly sessionId: string | undefined;
  readonly epoch: string | undefined;
}
export function runtimeUpdateTarget(worker: SessionRuntime): RuntimeUpdateTarget {
  return { worker, rpc: worker.rpc, sessionId: worker.state?.sessionId, epoch: worker.startup?.startupEpoch };
}
export function sameRuntimeUpdateTarget(left: RuntimeUpdateTarget, right: RuntimeUpdateTarget) {
  return left.worker === right.worker && left.rpc === right.rpc && left.sessionId === right.sessionId && left.epoch === right.epoch;
}
export interface RuntimeRestartApproval extends RuntimeUpdateTarget {
  readonly revision: number;
  readonly count: number;
}
export interface RuntimeUpdateLease {
  readonly worker: SessionRuntime;
  readonly rpc: WorkerTransport;
  readonly sessionId: string;
  readonly sessionFile?: string;
  readonly state: RuntimeState;
  readonly model: RuntimeState['model'];
  readonly thinkingLevel: RuntimeState['thinkingLevel'];
  readonly permissionPreset?: PermissionPreset;
  readonly pendingModel?: ModelSelection;
  readonly touched: number;
  readonly messages: Message[];
  readonly leafId?: string;
  readonly models: Model[];
  readonly stats?: SessionStats;
  readonly launch?: LaunchState;
}
export class RuntimeUpdateRestoreError extends Error {
  constructor(readonly code: PluginUpdateRestorationFailure, options?: ErrorOptions) {
    super(`Runtime update restoration failed: ${code}`, options);
    this.name = 'RuntimeUpdateRestoreError';
  }
}
export interface RuntimeStartupDiagnostic {
  runtimeId: string;
  phase: 'launch' | 'process' | 'session' | 'snapshot' | 'model' | 'plugins';
  status: 'starting' | 'ready' | 'failed';
  pid?: number;
  elapsedMs: number;
  phaseMs: number;
}
export interface SessionRuntime {
  nativeStepExtension?: NativeStepExtensionStatus;
  instructionNames?: string[];
  id: string;
  cwd: string;
  rpc: WorkerTransport;
  status: string;
  busy: boolean;
  submissions: number;
  operations: number;
  mutating: boolean;
  cronGated?: boolean;
  state?: RuntimeState;
  automaticTitle?: { sessionId: string; name: string };
  leafId?: string;
  permissionPreset?: PermissionPreset;
  fullAccessCancellationRevision?: number;
  mobileProposal?: true;
  launch?: LaunchState;
  messages: Message[];
  models: Model[];
  pendingModel?: ModelSelection;
  modelUnavailable?: import('../src/contracts').ModelAvailabilityIssue;
  clmOverride?: { sessionId: string; enabled: boolean };
  providerRecoveryPending?: boolean;
  stats?: SessionStats;
  pendingUI: Map<string, UIRequest>;
  uiTimers: Map<string, NodeJS.Timeout>;
  failed: boolean;
  interrupted: boolean;
  guardStop?: RuntimeSummary['guardStop'];
  liveGuardId?: string;
  guardInput?: { text: string; timestamp?: number };
  runActive: boolean;
  webTurn?: string;
  revision: number;
  touched: number;
  createdAt?: number;
  queued?: boolean;
  stopping?: boolean;
  stopRevision?: number;
  cron?: CronState;
  backgroundActive?: boolean;
  btwActive?: boolean;
  backgroundLanes?: BackgroundLaneState[];
  cronScopeDirectory?: string;
  startupTiming?: RuntimeStartupTiming;
  remoteAttached?: boolean;
  startup?: RuntimeStartup;
  startupConfigurationRevision?: string;
}
export function firstUserText(messages: Message[]) {
  const message = messages.find(isUserMessage);
  return message ? visibleInputBlocks({ ...message, role: 'user' }).filter(block => block.type === 'text').map(block => block.text ?? '').join('\n').slice(0, 200) : '';
}
function workspaceKey(cwd: string) {
  const path = resolve(cwd);
  return process.platform === 'win32' ? path.toLowerCase() : path;
}
interface RuntimeIdleOptions {
  verifyConnectedState?: boolean;
  stopHost?: boolean;
  stateTimeout?: number;
  allowStoppingBackgroundCommands?: boolean;
  recheckChangedCommandState?: boolean;
  allowRemote?: boolean;
  previewRemotePause?: boolean;
  resources?: boolean;
  allowWaitingCron?: boolean;
  verifyState?: boolean;
}
type TaskWorkspaceStart = ({ candidate: TaskWorkspace; sessionId?: never; workspace?: never }
  | { sessionId: string; workspace: TaskWorkspace; candidate?: never })
  & { signal?: AbortSignal };
export class RuntimeIdleError extends Error {}
export class BackgroundCommandStateError extends RuntimeIdleError {
  owner?: { runtimeId: string; sessionId?: string };
}
export class BackgroundCommandsRunningError extends BackgroundCommandStateError {
  constructor(readonly count: number) { super('Stop background commands in this session before changing its runtime'); }
}
const backgroundCommandsUnverified = () => new BackgroundCommandStateError(
  'Cannot verify background commands for this session; try again once the session is connected');
const marketNativeEvents = new Set([
  'agent_start', 'agent_end', 'agent_settled', 'turn_start', 'turn_end',
  'message_start', 'message_update', 'message_end', 'tool_execution_start', 'tool_execution_update', 'tool_execution_end',
  'compaction_start', 'compaction_end', 'auto_compaction_start', 'auto_compaction_end', 'auto_clm_start', 'auto_clm_end',
  'desktop_exit', 'desktop_permission', 'desktop_startup_changed', 'task_stop', 'extension_ui_cancel',
]);
function marketNativeEvent(event: RuntimeEvent) {
  if (marketNativeEvents.has(event.type)) return true;
  if (event.type !== 'extension_ui_request') return false;
  if (event.method === 'setStatus') return !String(event.statusKey).startsWith('desktop-');
  return ['confirm', 'input', 'select', 'notify'].includes(event.method);
}

const sessionFileKey = (path?: string) => path ? normalizedWorkspaceKey(resolve(path), process.platform) : undefined;
type TransportRetirement = { worker: SessionRuntime; sessionId?: string; file?: string;
  startup?: { file: string; sessionId?: string }; pending?: Promise<void> };
export function backgroundCommandCount(state: unknown, sessionId: string | undefined): number | undefined {
  if (!sessionId || !state || typeof state !== 'object' || !('sessionId' in state) || state.sessionId !== sessionId
    || !('desktopBackgroundCommands' in state)) return;
  const snapshot = state.desktopBackgroundCommands;
  if (!snapshot || typeof snapshot !== 'object' || !('version' in snapshot) || snapshot.version !== 1
    || !('count' in snapshot) || typeof snapshot.count !== 'number' || !Number.isSafeInteger(snapshot.count)
    || snapshot.count < 0) return;
  return snapshot.count;
}
function cronBlocksResourceWrite(state: CronState | undefined, options: RuntimeIdleOptions) {
  if (!options.resources) return false;
  return options.allowWaitingCron && state
    ? cronState(JSON.stringify(state))?.status !== 'ready'
    : hasScheduledCron(state);
}

// A worker owns one session identity until disposal; edits move its history leaf.
export class SessionRuntimes {
  private guardActions = new Map<string, { id: string; action: 'ignored' | 'dispatched' }>();
  private updateLeases = new WeakSet<RuntimeUpdateLease>();
  private drainingTransports = new Map<WorkerTransport, TransportRetirement>();
  private startupTargets = new WeakMap<WorkerTransport, { file: string; sessionId?: string }>();
  readonly workers = new Map<string, SessionRuntime>();
  readonly unreadSessionIds = new Set<string>();
  private hookSubmissions = new WeakMap<SessionRuntime, HookSubmission>();
  private hookRuns = new WeakMap<SessionRuntime, HookRun>();
  activeId?: string;
  private openingEmpty = new Map<string, Promise<SessionRuntime>>();
  private reads = new Map<SessionRuntime, Set<Promise<void>>>();
  private snapshotEpochs = new WeakMap<SessionRuntime, number>();
  private transcriptMetadataRevisions = new WeakMap<SessionRuntime, number>();
  private statsVersions = new WeakMap<SessionRuntime, number>();
  private contextSamples = new WeakMap<SessionRuntime, {
    rpc: SessionRuntime['rpc']; sessionId: string; model: string; provider: string; version: number; tokens: number;
  }>();
  private statsReads = new WeakMap<SessionRuntime, {
    rpc: WorkerTransport; sessionId: string; dirty: boolean; reading?: Promise<void>;
  }>();
  private launchReads = new Map<SessionRuntime, Promise<void>>();
  private launchDirty = new Set<SessionRuntime>();
  private confirmations = new Map<string, { worker: SessionRuntime; resolve: (approved: boolean) => void }>();
  private movedAccess = new Map<UIRequest, (choice: 'session' | 'remember' | 'cancel') => void>();
  private nativeUIOwners = new WeakMap<UIRequest, WorkerTransport>();
  private restoringUpdates = new WeakSet<SessionRuntime>();
  private mobilePermissionPrompts = new WeakMap<SessionRuntime, { rpc: WorkerTransport; sessionOnly?: boolean; receive(request: UIRequest): void }>();
  private backgroundVersions = new WeakMap<SessionRuntime, number>();
  private backgroundObservations = new WeakMap<SessionRuntime, { rpc: WorkerTransport; sessionId: string;
    version: number; activity: BackgroundLaneActivity }>();
  private backgroundReads = new WeakMap<SessionRuntime, { rpc: WorkerTransport; sessionId: string;
    version: number; promise: Promise<BackgroundAgentSnapshot> }>();
  constructor(
    private emit: (event: RuntimeEvent) => void,
    // Reviewed imports can contain 128 MiB of source history plus embedded
    // images. Keep history RPC bounded without disconnecting at 32 MiB.
    private create: (receive: (event: RuntimeEvent) => void) => WorkerTransport = receive => this.dedicated(receive),
    private hooks: { launch?: (worker: SessionRuntime) => { env: Record<string, string>; args: string[] }; dispose?: (worker: SessionRuntime) => void;
      instructions?: (sessionId?: string) => Promise<{ names: string[]; prompt: string }>;
      canReuseEmpty?: (worker: SessionRuntime) => boolean;
      validateWorkspace?: (cwd: string, sessionPath: string | undefined, sessionId: string | undefined,
        candidate?: TaskWorkspace) => Promise<TaskWorkspace | void> | undefined;
      taskWorkspaceRestored?: (worker: SessionRuntime, task: TaskWorkspace, pending: boolean) => Promise<void>;
      event?: (worker: SessionRuntime, event: RuntimeEvent) => RuntimeEvent;
      messages?: (worker: SessionRuntime, messages: Message[]) => Promise<Message[]>;
      initializeModel?: (worker: SessionRuntime, restoring: boolean) => Promise<void>;
      stepPlan?: () => boolean;
      hasRememberedFullAccess?: (cwd: string, projectTrusted: boolean) => Promise<boolean>;
      pluginsReady?: (worker: SessionRuntime) => Promise<void>;
      pluginsReset?: (worker: SessionRuntime) => void;
      snapshotSettled?: () => void;
      recoverUndo?: (worker: SessionRuntime, check: () => void) => Promise<boolean | undefined>;
      language?: () => 'zh' | 'en';
      startup?: (diagnostic: RuntimeStartupDiagnostic) => void;
      desktopHookEpoch?: (worker: SessionRuntime) => number | undefined;
      desktopHookAllowed?: (worker: SessionRuntime) => boolean;
      desktopHookEvent?: (worker: SessionRuntime, event: DesktopHookRuntimeEvent) => void;
      desktopHookPacket?: (worker: SessionRuntime, transport: WorkerTransport, event: RuntimeEvent) => boolean;
      desktopHookQueueRejected?: (worker: SessionRuntime, receipt: string) => void;
      desktopHookOpened?: (worker: SessionRuntime) => void;
      desktopHookBeforeSubmit?: (worker: SessionRuntime, origin: HookOrigin) => Promise<void>;
      memoryBind?: (worker: SessionRuntime) => Promise<void>;
      memorySubmit?: (worker: SessionRuntime, input?: string) => { probe?: string; cancel(): void } | undefined;
      desktopHookExternalApproval?: (worker: SessionRuntime) => boolean;
      desktopHookLocalGoalApproval?: (worker: SessionRuntime, rpc: WorkerTransport) => string | undefined;
      idleLimit?: () => number; backgroundAvailable?: () => boolean; backgroundCommandsAvailable?: () => boolean;
      retain?: (worker: SessionRuntime) => boolean;
      windowsJobVerifier?: () => string | undefined;
      nativeStepMarket?: (target: SessionTarget) => NativeStepLaunch | undefined;
      nativeStepExtension?: (target: SessionTarget) => Promise<NativeStepLaunch | undefined>;
      beforePrompt?: (worker: SessionRuntime, message: string) => Promise<void>;
      stopResident?: () => Promise<void> } = {},
  ) {}
  private dedicated(receive: (event: RuntimeEvent) => void) {
    return new RpcProcess(receive, 256 * 1024 * 1024, true, this.hooks.windowsJobVerifier);
  }
  get active() { return this.activeId ? this.workers.get(this.activeId) : undefined; }
  get hasUnreleasedTransports() { return this.drainingTransports.size > 0; }
  private sessionRetirement(sessionId?: string, sessionFile?: string) {
    const file = sessionFileKey(sessionFile);
    for (const entry of this.drainingTransports) {
      const [, retiring] = entry;
      if (sessionId && (retiring.sessionId === sessionId || retiring.startup?.sessionId === sessionId)
        || file && (retiring.file === file || retiring.startup?.file === file)) return entry;
    }
  }
  workerForSavedSession(id: string, path: string) {
    const file = sessionFileKey(path);
    return [...this.workers.values()].find(worker => {
      const startup = this.startupTargets.get(worker.rpc);
      return worker.state?.sessionId === id || startup?.sessionId === id ||
        file && (sessionFileKey(worker.state?.sessionFile) === file || startup?.file === file);
    });
  }
  hasSessionRetirement(sessionId?: string, sessionFile?: string) {
    return Boolean(this.sessionRetirement(sessionId, sessionFile));
  }
  assertSessionReleased(sessionId?: string, sessionFile?: string) {
    if (this.hasSessionRetirement(sessionId, sessionFile)) throw new Error('capability:runtime-cleanup-unconfirmed');
  }
  finishSessionRetirement(sessionId: string, sessionFile?: string) {
    const entry = this.sessionRetirement(sessionId, sessionFile);
    if (!entry) return;
    const [transport, { worker, pending }] = entry;
    if (pending) return pending;
    // An explicit local reopen may retry a failed exact transport. Do not
    // detach a worker that has already changed transport.
    return worker.rpc === transport && this.workers.get(worker.id) === worker
      ? this.remove(worker) : this.stopTracked(worker, transport);
  }
  private stopTracked(worker: SessionRuntime, transport = worker.rpc, stopTransport = () => transport.stop()) {
    const previous = this.drainingTransports.get(transport);
    if (previous?.pending) return previous.pending;
    const retiring: TransportRetirement = previous ?? { worker, sessionId: worker.state?.sessionId,
      file: sessionFileKey(worker.state?.sessionFile), startup: this.startupTargets.get(transport) };
    const stop = Promise.resolve().then(stopTransport).then(
      () => { this.drainingTransports.delete(transport); },
      error => { retiring.pending = undefined; throw error; },
    );
    retiring.pending = stop;
    this.drainingTransports.set(transport, retiring);
    return stop;
  }
  isUpdateTargetCurrent(target: RuntimeUpdateTarget) {
    return this.workers.get(target.worker.id) === target.worker && sameRuntimeUpdateTarget(runtimeUpdateTarget(target.worker), target);
  }
  get running() { return [...this.workers.values()].some(worker => this.isBusy(worker) || hasBackgroundWork(worker) || worker.btwActive || worker.queued
    || worker.status === 'connected' && (worker.launch?.goal?.status === 'active' || hasScheduledCron(worker.cron))); }
  isBusy(worker: SessionRuntime) { return worker.busy || worker.submissions > 0 || Boolean(worker.state?.isCompacting || worker.state?.pendingMessageCount) || worker.pendingUI.size > 0; }
  async preparePrompt(worker: SessionRuntime, message: string) {
    this.assertModelAvailable(worker);
    await this.hooks.beforePrompt?.(worker, message);
  }
  private assertModelAvailable(worker: SessionRuntime) {
    if (worker.providerRecoveryPending) throw new Error('provider:failed');
    if (worker.modelUnavailable || (this.hooks.stepPlan?.() && isStepPreview(worker.state?.model)))
      throw new Error('STARTUP_NOT_READY: select an available model first');
  }
  private observeStartup(worker: SessionRuntime, state: RuntimeStartup) {
    const current = worker.startup;
    // A newer event can arrive in the same stdout batch as an older RPC response.
    // Within one epoch, catalogs advance and bind/model/acceptance only move forward.
    if (current && current.runtimeId === state.runtimeId && current.sessionId === state.sessionId
      && current.startupEpoch === state.startupEpoch && current.configurationRevision === state.configurationRevision
      && (current.catalogRevision > state.catalogRevision
        || current.catalogRevision === state.catalogRevision && (
          current.targetBound && !state.targetBound || current.modelReady && !state.modelReady
          || !current.cleanupConfirmed && state.cleanupConfirmed
          || current.firstPromptAcceptedAt !== undefined && state.firstPromptAcceptedAt === undefined))) {
      state = current;
    }
    worker.startup = state;
    if (worker.state) worker.state = { ...worker.state, desktopStartup: state };
    return state;
  }
  async readStartup(worker: SessionRuntime) {
    if (!worker.startup) return;
    const rpc = worker.rpc, sessionId = worker.state?.sessionId, epoch = worker.startup.startupEpoch;
    const state = runtimeStartup(await rpc.request('desktop_startup', { action: 'state' }, 10000), worker.id, sessionId);
    if (!state || this.workers.get(worker.id) !== worker || rpc !== worker.rpc
      || worker.state?.sessionId !== sessionId || state.startupEpoch !== epoch
      || worker.startup?.startupEpoch !== epoch
      || state.configurationRevision !== worker.startupConfigurationRevision)
      throw new Error('STARTUP_NOT_READY: startup identity changed');
    return this.observeStartup(worker, state);
  }
  async waitForTools(worker: SessionRuntime, timeout = 190000) {
    if (!worker.startup) return;
    const deadline = Date.now() + timeout;
    for (;;) {
      const state = await this.readStartup(worker);
      if (!state || !state.cleanupConfirmed || state.discovery === 'failed' || state.tools.some(tool => tool.cleanupConfirmed === false))
        throw new Error('STARTUP_NOT_READY: runtime recovery requires reconnection');
      if (state.discovery === 'ready' && state.tools.every(tool => !['pending', 'connecting'].includes(tool.status))) break;
      if (Date.now() >= deadline) throw new Error('STARTUP_NOT_READY: tool initialization deadline exceeded');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    await this.assertExecutionReady(worker);
  }
  async assertExecutionReady(worker: SessionRuntime) {
    this.assertModelAvailable(worker);
    const startup = await this.readStartup(worker);
    if (startup && startupBlocked(startup))
      throw new Error('STARTUP_NOT_READY: wait for tools or reconnect this runtime');
  }
  async assertDesktopHookAdmission(worker: SessionRuntime, source: HookOrigin) {
    await this.hooks.desktopHookBeforeSubmit?.(worker, source);
  }
  localGoalApproval(worker: SessionRuntime, rpc = worker.rpc) {
    return this.hooks.desktopHookLocalGoalApproval?.(worker, rpc);
  }
  async submitPrompt(worker: SessionRuntime, payload: Record<string, unknown>, interactive = false, timeout = 600000,
    valid: () => boolean = () => true, dispatched: () => void = () => {}, desktopHookLocal = false,
    source: HookOrigin = 'local', queueAttempt?: string, localInput = false) {
    const rpc = worker.rpc, sessionId = worker.state?.sessionId;
    const state = await this.readStartup(worker);
    this.assertModelAvailable(worker);
    if (worker.status !== 'connected' || rpc !== worker.rpc || sessionId !== worker.state?.sessionId
      || this.workers.get(worker.id) !== worker) throw new Error('Session runtime is not connected');
    if (state && startupBlocked(state)) throw new Error('STARTUP_NOT_READY: wait for tools or reconnect this runtime');
    // A slash command can start a native Goal continuation without an input run.
    const goalAction = this.hooks.desktopHookBeforeSubmit && source !== 'goal' && goalCommandExecution(payload.message);
    if (goalAction !== 'manage') await this.assertDesktopHookAdmission(worker, source);
    if (goalAction === 'edit') await this.readLaunch(worker);
    const startsGoal = goalAction === 'run' || goalAction === 'edit' && goalEditMayRun(worker.launch?.goal?.status);
    if (startsGoal) await this.assertDesktopHookAdmission(worker, 'goal');
    if (!valid() || worker.status !== 'connected' || rpc !== worker.rpc
      || sessionId !== worker.state?.sessionId || this.workers.get(worker.id) !== worker
      || state && (worker.startup?.startupEpoch !== state.startupEpoch
        || worker.startup.catalogRevision !== state.catalogRevision || startupBlocked(worker.startup)))
      throw new Error('STARTUP_NOT_READY: submission context changed');
    this.assertSessionReleased(sessionId, worker.state?.sessionFile);
    // A later, ordinary send must never inherit a previous unconfirmed action.
    worker.guardInput = undefined;
    dispatched();
    const previous = this.hookSubmissions.get(worker);
    this.hookSubmissions.delete(worker);
    const previousPending = previous && (previous.acceptedAt === undefined || performance.now() - previous.acceptedAt <= hookOriginMaxWait);
    const origin = !previousPending && desktopHookLocal && sessionId && typeof payload.message === 'string'
      && !payload.message.trimStart().startsWith('/') && !payload.streamingBehavior
      && !worker.busy && !worker.runActive && !worker.queued && !worker.state?.pendingMessageCount
      && this.hookWorkerAllowed(worker)
      ? this.hookOrigin(worker, rpc, sessionId, payload.message) : undefined;
    // Never accept receipt IDs or memory permits from the general RPC payload.
    const { desktopHookQueueReceipt: _payloadReceipt, desktopMemoryProbe: _payloadProbe, ...input } = payload;
    const request = this.hooks.desktopHookPacket ? { ...input, desktopHookOrigin: source,
      ...(sessionId && queueAttempt && { desktopHookQueueReceipt: queueAttempt }),
      desktopHookUnattended: source === 'cron' || source === 'goal' || source === 'external' ? true : undefined,
      desktopHookExternalApproval: source === 'external' && this.hooks.desktopHookExternalApproval?.(worker) ? true : undefined,
      desktopHookGoalApproval: interactive && source === 'local' && startsGoal ? this.localGoalApproval(worker, rpc) : undefined,
      desktopHookParent: undefined,
    } : input;
    let memory;
    try {
      const eligible = localInput && (source === 'local' && interactive || source === 'queue' && queueAttempt)
        && !worker.busy && !worker.runActive && !payload.streamingBehavior && !payload.completionReview
        && typeof payload.message === 'string' && !isUltracodeInput(payload.message)
        && !(Array.isArray(payload.images) && payload.images.length);
      memory = this.hooks.memorySubmit?.(worker, eligible ? payload.message as string : undefined);
    } catch { /* Memory is optional; never prevent a prompt from running. */ }
    if (origin) this.hookSubmissions.set(worker, origin);
    try {
      const result = await rpc.request('prompt', memory?.probe ? { ...request, desktopMemoryProbe: memory.probe } : request, timeout);
      if (!origin) return result;
      origin.acceptedAt = performance.now();
      const run = this.hookRuns.get(worker);
      if (run?.submission === origin) this.flushHookSignals(worker, run);
      return result;
    } catch (error) {
      memory?.cancel();
      if (!origin) throw error;
      if (this.hookSubmissions.get(worker) === origin) this.hookSubmissions.delete(worker);
      const run = this.hookRuns.get(worker);
      if (run?.submission === origin) this.hookRuns.delete(worker);
      throw error;
    }
  }
  private hookWorkerAllowed(worker: SessionRuntime) {
    if (this.workers.get(worker.id) !== worker || worker.status !== 'connected' || worker.remoteAttached
      || worker.cronGated || hasScheduledCron(worker.cron) || worker.stopping || worker.launch?.goal?.status === 'active') return false;
    try { return this.hooks.desktopHookAllowed?.(worker) ?? true; }
    catch { return false; }
  }
  private currentHookEpoch(worker: SessionRuntime) {
    try {
      const epoch = this.hooks.desktopHookEpoch?.(worker);
      if (epoch !== undefined && Number.isSafeInteger(epoch)) return epoch;
    } catch { /* Hook configuration cannot change prompt availability. */ }
  }
  private hookOrigin(worker: SessionRuntime, transport: WorkerTransport, sessionId: string, message: string): HookSubmission | undefined {
    if (!this.hooks.desktopHookEvent) return;
    const epoch = this.currentHookEpoch(worker);
    if (epoch !== undefined) return { transport, sessionId, epoch, digest: hookDigest(message) };
  }
  private startHookRun(worker: SessionRuntime, transport: WorkerTransport, generation: number) {
    const previous = this.hookRuns.get(worker);
    if (previous) this.closeHookRun(worker, previous);
    this.hookRuns.delete(worker);
    const submission = this.hookSubmissions.get(worker);
    this.hookSubmissions.delete(worker);
    // An accepted input can be handled by a project extension without starting a run.
    if (submission?.transport === transport && submission.sessionId === worker.state?.sessionId && this.hookWorkerAllowed(worker)
      && (submission.acceptedAt === undefined || performance.now() - submission.acceptedAt <= hookOriginMaxWait))
      this.hookRuns.set(worker, { id: randomUUID(), generation, submission, state: 'unverified', pending: [] });
  }
  private hookSignal(worker: SessionRuntime, run: HookRun, signal: HookRunSignal) {
    // A response and early events can occupy the same JSONL chunk. Keep only
    // bounded projected metadata and its original grant epoch until acceptance.
    const epoch = signal.type === 'run.closed' ? run.submission.epoch : this.currentHookEpoch(worker);
    if (epoch === undefined) return;
    if (run.pending.length >= 64 && signal.type === 'tool.phase') {
      if (signal.phase === 'updated') return;
      const update = run.pending.findIndex(item => item.signal.type === 'tool.phase' && item.signal.phase === 'updated');
      if (update < 0) return;
      run.pending.splice(update, 1);
    }
    run.pending.push({ signal, epoch });
    if (run.submission.acceptedAt !== undefined) this.flushHookSignals(worker, run);
  }
  private flushHookSignals(worker: SessionRuntime, run: HookRun) {
    if (!run.pending.length || run.flushQueued) return;
    run.flushQueued = true;
    queueMicrotask(() => {
      run.flushQueued = false;
      for (const { signal, epoch } of run.pending.splice(0)) {
        if (signal.type !== 'run.closed' && (this.hookRuns.get(worker) !== run || !this.hookWorkerAllowed(worker)
          || worker.rpc !== run.submission.transport || worker.state?.sessionId !== run.submission.sessionId)) continue;
        try {
          this.hooks.desktopHookEvent?.(worker, { ...signal, runId: run.id, epoch, sessionId: run.submission.sessionId });
        } catch { /* Observers cannot interrupt the runtime or suppress other notifications. */ }
      }
    });
  }
  private closeHookRun(worker: SessionRuntime, run: HookRun) {
    if (run.state === 'running') this.hookSignal(worker, run, { type: 'run.closed' });
    if (run.state !== 'completed') run.state = 'closed';
  }
  private clearHookState(worker: SessionRuntime) {
    this.hookSubmissions.delete(worker);
    const run = this.hookRuns.get(worker);
    if (run) this.closeHookRun(worker, run);
    this.hookRuns.delete(worker);
  }
  private observeHookEvent(worker: SessionRuntime, event: RuntimeEvent) {
    const run = this.hookRuns.get(worker);
    if (!run || run.state === 'closed' || run.state === 'completed') return;
    if (!this.hookWorkerAllowed(worker) || worker.rpc !== run.submission.transport
      || worker.state?.sessionId !== run.submission.sessionId) {
      this.closeHookRun(worker, run);
      return;
    }
    if (event.type === 'message_start' && event.message?.role === 'user') {
      const { content, timestamp } = event.message;
      const text = typeof content === 'string' ? content : Array.isArray(content) && content.length <= 32
        ? content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n') : undefined;
      const match = text !== undefined && text.length <= 256 * 1024 && hookDigest(text) === run.submission.digest;
      if (run.state === 'unverified' && match && Number.isSafeInteger(timestamp)) {
        run.state = 'running';
        run.firstMessageAt = timestamp;
        this.hookSignal(worker, run, { type: 'run.started' });
      } else if (run.state === 'unverified' || !match || timestamp !== run.firstMessageAt) this.closeHookRun(worker, run);
      return;
    }
    const phase = hookToolPhases.get(event.type);
    if (run.state === 'unverified' && (phase || event.type === 'message_start' && event.message?.role === 'assistant')) {
      this.closeHookRun(worker, run);
      return;
    }
    const callId = event.toolCallId;
    if (run.state !== 'running' || !phase || typeof callId !== 'string' || !callId || callId.length > 256) return;
    const notExecuted = event.notExecuted?.kind;
    const outcome = event.executed === false || notExecuted === 'not_run' || notExecuted === 'blocked'
      ? 'not_executed' : event.isError === true ? 'reported_error'
      : event.isError === false ? 'returned' : 'unknown';
    const opaqueCallId = hookDigest(`${run.id}:${callId}`);
    this.hookSignal(worker, run, { type: 'tool.phase', callId: opaqueCallId, category: hookToolCategory(event.toolName), phase,
      ...(phase === 'ended' ? { outcome } : {}) });
  }
  private completeHookRun(worker: SessionRuntime, generation: number) {
    const run = this.hookRuns.get(worker);
    if (!run || run.state !== 'running' || run.generation !== generation || !this.hookWorkerAllowed(worker)
      || worker.state?.sessionId !== run.submission.sessionId || worker.rpc !== run.submission.transport) return;
    run.state = 'completed';
    this.hookSignal(worker, run, { type: 'task.completed' });
    return run.id;
  }
  private emitTaskCompletion(worker: SessionRuntime, sessionId: string | undefined, generation: number) {
    const desktopHookRunId = this.completeHookRun(worker, generation);
    this.emit({ type: 'desktop_task_completed', runtimeId: worker.id, sessionId,
      ...(desktopHookRunId ? { desktopHookRunId } : {}) });
  }
  ownsDesktopHookRun(worker: SessionRuntime, runId: string, completed = false) {
    const run = this.hookRuns.get(worker);
    return run?.id === runId && (completed ? run.state === 'completed' && !worker.runActive
      : run.state === 'running' || run.state === 'completed') && run.submission.acceptedAt !== undefined
      && this.hookWorkerAllowed(worker) && worker.state?.sessionId === run.submission.sessionId && worker.rpc === run.submission.transport;
  }
  private invalidateBackground(worker: SessionRuntime) {
    this.backgroundVersions.set(worker, (this.backgroundVersions.get(worker) ?? 0) + 1);
    this.backgroundObservations.delete(worker);
  }
  async withBackgroundAction<T>(worker: SessionRuntime, action: () => Promise<T>): Promise<T> {
    this.invalidateBackground(worker);
    this.publish();
    try { return await action(); }
    finally { this.invalidateBackground(worker); this.publish(); }
  }
  private observeBackground(worker: SessionRuntime, snapshot: BackgroundAgentSnapshot, revision: number) {
    if (this.workers.get(worker.id) !== worker || worker.status !== 'connected'
      || worker.state?.sessionId !== snapshot.sessionId || worker.revision !== revision) return;
    const lanes = snapshot.lanes.filter(lane => lane.status === 'running' || lane.status === 'queued' || lane.settling)
      .map(lane => ({ id: lane.id, status: lane.settling ? 'settling' as const : 'running' as const }));
    this.backgroundObservations.set(worker, { rpc: worker.rpc, sessionId: snapshot.sessionId,
      version: this.backgroundVersions.get(worker) ?? 0, activity: { status: 'known', lanes } });
    this.publish();
  }
  private backgroundActivity(worker: SessionRuntime): BackgroundLaneActivity {
    if (worker.status !== 'connected') return { status: 'unavailable' };
    if (worker.backgroundLanes) return { status: 'known', lanes: worker.backgroundLanes.map(({ id, status }) => ({ id, status })) };
    if (worker.backgroundActive) return { status: 'unavailable' };
    const observed = this.backgroundObservations.get(worker);
    return observed?.rpc === worker.rpc && observed.sessionId === worker.state?.sessionId
      && observed.version === (this.backgroundVersions.get(worker) ?? 0) ? observed.activity : { status: 'unavailable' };
  }
  readBackground(worker: SessionRuntime): Promise<BackgroundAgentSnapshot> {
    if (this.hooks.backgroundAvailable?.() === false)
      return Promise.reject(new Error('Background agent output safety is unavailable'));
    if (this.workers.get(worker.id) !== worker || worker.status !== 'connected' || !worker.state?.sessionId)
      return Promise.reject(new Error('This session runtime is not connected'));
    const rpc = worker.rpc, sessionId = worker.state.sessionId, revision = worker.revision;
    const version = this.backgroundVersions.get(worker) ?? 0;
    const pending = this.backgroundReads.get(worker);
    if (pending?.rpc === rpc && pending.sessionId === sessionId && pending.version === version) return pending.promise;
    worker.operations++;
    const read = (async () => {
      try {
        const raw = await rpc.request('desktop_subagents', { sessionId, action: 'list' }, 10000);
        if (this.workers.get(worker.id) !== worker || worker.rpc !== rpc || worker.status !== 'connected'
          || worker.state?.sessionId !== sessionId || (this.backgroundVersions.get(worker) ?? 0) !== version)
          throw new Error('Background ownership changed; try again');
        if (!Array.isArray(raw?.lanes) || raw.lanes.length > 24) throw new Error('Background agent snapshot unavailable');
        const snapshot = backgroundAgentsSnapshot(raw, sessionId,
          new Set(worker.backgroundLanes?.filter(lane => lane.status === 'settling').map(lane => lane.id)));
        this.observeBackground(worker, snapshot, revision);
        return snapshot;
      } finally { worker.operations--; }
    })();
    this.backgroundReads.set(worker, { rpc, sessionId, version, promise: read });
    void read.finally(() => {
      if (this.backgroundReads.get(worker)?.promise === read) this.backgroundReads.delete(worker);
    }).catch(() => {});
    return read;
  }
  async assertBackgroundIdle(worker: SessionRuntime, options: { allowDisconnected?: boolean; recheckChangedCommandState?: boolean } = {}) {
    const idle = { stopHost: true, recheckChangedCommandState: options.recheckChangedCommandState };
    await this.assertIdle(worker, idle);
    if (options.allowDisconnected && worker.status === 'disconnected') return;
    const snapshot = await this.readBackground(worker);
    if (snapshot.lanes.some(lane => lane.status === 'running' || lane.status === 'queued' || lane.settling))
      throw new Error('Stop background agents before changing this session runtime');
    await this.assertIdle(worker, idle);
  }
  activityStatus(worker: SessionRuntime): RuntimeSummary['status'] {
    if (worker.status === 'disconnected') return 'failed';
    if (worker.pendingUI.size) return 'waiting';
    if (this.isBusy(worker) || hasBackgroundWork(worker)) return 'running';
    if (worker.failed) return 'failed';
    if (worker.interrupted || taskOutcome(worker.messages) === 'interrupted') return 'interrupted';
    return worker.state?.sessionId && this.unreadSessionIds.has(worker.state.sessionId) ? 'completed' : 'idle';
  }
  private guardAction(worker: SessionRuntime) {
    const action = this.guardActions.get(worker.state?.sessionId ?? '');
    return action && action.id === worker.guardStop?.id ? action.action : undefined;
  }
  private visibleStop(worker: SessionRuntime) {
    if (worker.status !== 'connected' || worker.runActive || !worker.guardStop) return;
    const action = this.guardAction(worker);
    if (action === 'ignored') return;
    if (action === 'dispatched') return { ...worker.guardStop, unconfirmed: true };
    // Side questions block recovery, but do not change main-task activity or the stop identity.
    return worker.btwActive ? { ...worker.guardStop, sideQuestionActive: true } : worker.guardStop;
  }
  ignoreGuard(worker: SessionRuntime, id: string) {
    if (!worker.state?.sessionId || this.visibleStop(worker)?.id !== id || worker.mutating) throw new Error('Stop changed');
    this.guardActions.set(worker.state.sessionId, { id, action: 'ignored' });
    this.publish();
  }
  async resumeGuard(worker: SessionRuntime, id: string, zh: boolean, current: () => boolean,
    onDispatch: () => void, hookLocal: boolean) {
    const { rpc, guardStop: stop, permissionPreset, stopRevision } = worker;
    const model = worker.state?.model;
    const sessionId = worker.state?.sessionId;
    const valid = (submissions: number) => current() && this.workers.get(worker.id) === worker
      && worker.rpc === rpc && worker.state?.sessionId === sessionId && worker.permissionPreset === permissionPreset
      && worker.stopRevision === stopRevision && worker.state?.model?.id === model?.id && worker.state?.model?.provider === model?.provider
      && worker.guardStop === stop && !this.guardAction(worker) && canResumeGuard(worker, submissions);
    if (!sessionId || !stop || stop.id !== id) throw new Error('Stop changed');
    if (worker.btwActive) throw new Error('guard:side-question');
    if (worker.remoteAttached) throw new Error('guard:remote');
    if (worker.mutating) throw new Error('guard:busy');
    if (!valid(0)) throw new Error('Stop changed');
    const message = guardPrompt(stop.reason, zh, stop.toolIndex === undefined ? undefined : worker.messages[stop.toolIndex]);
    worker.mutating = true;
    try {
      await this.assertIdle(worker, { verifyState: true });
      if (!valid(0)) throw new Error('Stop changed');
      await this.preparePrompt(worker, message);
      if (!valid(0)) throw new Error('Stop changed');
      worker.submissions++;
      try {
        await this.submitPrompt(worker, { message }, true, 30000, () => valid(1), () => {
          onDispatch();
          this.guardActions.set(sessionId, { id: stop.id, action: 'dispatched' });
          worker.guardInput = { text: message };
        }, hookLocal);
      } catch (error) {
        if (this.guardAction(worker) !== 'dispatched') throw error;
        // A transport failure after dispatch is not evidence of non-delivery.
        return { unconfirmed: true };
      } finally { worker.submissions--; }
    } finally { worker.mutating = false; this.publish(); }
  }
  private displayStatus(worker: SessionRuntime): RuntimeSummary['status'] {
    // Web and mobile admission also use activityStatus. A historical stop is presentation only.
    const status = this.activityStatus(worker);
    if (this.guardAction(worker) === 'ignored' && status === 'interrupted' && !worker.interrupted) return 'idle';
    return this.visibleStop(worker) && (status === 'idle' || status === 'completed') ? 'interrupted' : status;
  }
  summaries() {
    return [...this.workers.values()].filter(worker => worker.state?.sessionId && !worker.cronGated && !worker.mobileProposal).map(worker => ({
      runtimeId: worker.id, sessionId: worker.state!.sessionId!, cwd: worker.cwd,
      firstMessage: firstUserText(worker.messages), name: worker.state?.sessionName,
      automaticTitle: worker.automaticTitle && worker.automaticTitle.sessionId === worker.state?.sessionId
        && worker.automaticTitle.name === worker.state.sessionName ? worker.automaticTitle.name : undefined,
      backgroundCount: worker.status === 'connected' ? worker.backgroundLanes?.length : undefined,
      background: this.backgroundActivity(worker),
      guardStop: this.visibleStop(worker),
      status: this.displayStatus(worker),
    }));
  }
  publish() { this.emit({ type: 'desktop_runtimes', runtimes: this.summaries(), unreadSessionIds: [...this.unreadSessionIds] }); }
  activate(worker: SessionRuntime) {
    if (worker.mobileProposal) throw new Error('This mobile draft has not been sent');
    this.activeId = worker.id;
    if (worker.state?.sessionId) this.unreadSessionIds.delete(worker.state.sessionId);
    worker.touched = Date.now();
    this.publish();
  }
  require(id = this.activeId) {
    const worker = id && this.workers.get(id);
    if (worker && worker.providerRecoveryPending) throw new Error('provider:failed');
    if (!worker || worker.status !== 'connected' || worker.cronGated || worker.mobileProposal) throw new Error('This session runtime is not connected');
    this.assertSessionReleased(worker.state?.sessionId, worker.state?.sessionFile);
    return worker;
  }
  async open(node: string, entry: string, cwd: string, env: NodeJS.ProcessEnv, sessionPath?: string, branch?: BranchOperation,
    recoverModel = false, canReuse: (worker: SessionRuntime) => boolean = () => true) {
    if (sessionPath || branch) return this.openWorker(node, entry, cwd, env, sessionPath, branch, true, undefined, recoverModel);
    const key = workspaceKey(cwd);
    for (;;) {
      // Wait only for startup or snapshot reads, then recheck all live state.
      while (this.openingEmpty.has(key)) await this.openingEmpty.get(key);
      const candidates = [...this.workers.values()].filter(worker =>
        workspaceKey(worker.cwd) === key && worker.status === 'connected' && worker.state?.sessionId &&
        !worker.messages.length && !worker.state.isStreaming && !this.isBusy(worker) && !hasBackgroundWork(worker) && !worker.mutating &&
        !worker.mobileProposal && !worker.nativeStepExtension && !worker.failed && !worker.modelUnavailable && !worker.interrupted && !worker.remoteAttached && !this.hooks.retain?.(worker) &&
        (this.hooks.canReuseEmpty?.(worker) ?? true) && canReuse(worker));
      const empty = candidates.find(worker => !worker.operations);
      if (empty) {
        const transport = empty.rpc;
        if (!this.hooks.backgroundCommandsAvailable?.() || await this.canRecycleBackgroundCommands(empty)) {
          if (this.hooks.backgroundCommandsAvailable?.() && (empty.messages.length || empty.operations || empty.mutating || this.isBusy(empty))) break;
          await this.hooks.initializeModel?.(empty, false);
          this.assertStartupOwner(empty, transport);
          this.activate(empty);
          return empty;
        }
        break;
      }
      const refreshing = candidates.find(worker => worker.operations === this.reads.get(worker)?.size);
      if (!refreshing) break;
      await Promise.all(this.reads.get(refreshing)!);
    }
    const opening = this.openWorker(node, entry, cwd, env);
    this.openingEmpty.set(key, opening);
    try { return await opening; }
    finally { if (this.openingEmpty.get(key) === opening) this.openingEmpty.delete(key); }
  }
  prepare(node: string, entry: string, cwd: string, env: NodeJS.ProcessEnv, sessionPath?: string, branch?: BranchOperation,
    recoverModel = false, task?: TaskWorkspaceStart, mobileProposal?: true, beforeConnect?: (sessionId: string) => void) {
    return this.openWorker(node, entry, cwd, env, sessionPath, branch, false, undefined, recoverModel, task, mobileProposal,
      undefined, beforeConnect);
  }
  prepareSaved(node: string, entry: string, cwd: string, env: NodeJS.ProcessEnv, target: { id: string; path: string },
    recoverModel = false, mobileProposal?: true) {
    return this.openWorker(node, entry, cwd, env, target.path, undefined, false, undefined, recoverModel, undefined, mobileProposal, target.id);
  }
  private assertStartupOwner(worker: SessionRuntime, transport: WorkerTransport) {
    if (this.workers.get(worker.id) !== worker || worker.rpc !== transport || worker.status === 'disconnected')
      throw new Error('Session runtime stopped during startup');
  }
  private async openWorker(node: string, entry: string, cwd: string, env: NodeJS.ProcessEnv, sessionPath?: string, branch?: BranchOperation,
    activate = true, existing?: SessionRuntime, recoverModel = false, task?: TaskWorkspaceStart, mobileProposal?: true,
    savedSessionId?: string, beforeConnect?: (sessionId: string) => void) {
    const copy = branch?.kind === 'open-copy' ? branch : undefined;
    const savedId = savedSessionId ?? copy?.sessionId;
    const targetSessionId = savedId ?? task?.sessionId ?? existing?.state?.sessionId;
    const assertTargetReleased = () => this.assertSessionReleased(targetSessionId, sessionPath);
    assertTargetReleased();
    const nativeTarget = { cwd, sessionPath, sessionId: targetSessionId,
      local: !branch && !task && !mobileProposal && !existing?.remoteAttached
        && env.DESKTOP_CRON_RECOVERY !== '1' && !env.STEP_PERMISSION_PRESET && !env.DESKTOP_DEFER_MODEL_READY };
    const developerExtension = this.hooks.nativeStepExtension && await this.hooks.nativeStepExtension(nativeTarget);
    if (this.hooks.nativeStepExtension) assertTargetReleased();
    // Resolve marketplace admission synchronously with worker registration so a
    // package cannot change between admission and claiming the saved session.
    const nativeStep = developerExtension ?? this.hooks.nativeStepMarket?.(nativeTarget);
    const expectedSavedId = savedId ?? nativeStep?.sessionId;
    const worker: SessionRuntime = existing ?? {
      id: randomUUID(), cwd, rpc: undefined!, status: 'connecting', busy: false,
      submissions: 0, operations: 0, mutating: false, messages: [], models: [], pendingUI: new Map(), uiTimers: new Map(), fullAccessCancellationRevision: 0, failed: false, interrupted: false, runActive: false, revision: 0, touched: Date.now(), createdAt: Date.now(),
      mobileProposal,
    };
    if (existing) this.clearHookState(worker);
    worker.nativeStepExtension = nativeStep?.extension;
    worker.cronScopeDirectory = env.DESKTOP_CRON_SCOPE_DIR ?? existing?.cronScopeDirectory;
    worker.cronGated = env.DESKTOP_CRON_RECOVERY === '1';
    worker.status = 'connecting';
    worker.guardInput = undefined;
    worker.startupTiming = undefined;
    worker.startup = undefined;
    worker.startupConfigurationRevision = randomUUID();
    this.invalidateBackground(worker);
    this.backgroundReads.delete(worker);
    worker.cron = undefined;
    worker.backgroundActive = false;
    worker.backgroundLanes = undefined;
    // A transport-local Full Access grant must not survive process replacement.
    if (existing?.permissionPreset === 'full-access') worker.permissionPreset = undefined;
    worker.launch = { ...worker.launch ?? emptyLaunch(), ultracode: false, ultracodeTurn: false,
      ...(existing ? { reviewArmed: false, review: undefined } : {}) };
    let runGeneration = 0;
    let notifiedGeneration = 0;
    let recoveryPending = false;
    const receive = (event: RuntimeEvent) => {
      if (this.workers.get(worker.id) !== worker || worker.rpc !== transport || worker.status === 'disconnected') return;
      if (nativeStep?.extension.market && !marketNativeEvent(event)) return;
      if (event.type === 'desktop_hook_queue_rejected') {
        if (worker.status === 'connected' && event.version === 1 && worker.state?.sessionId
          && event.sessionId === worker.state.sessionId && typeof event.receipt === 'string' && event.receipt.length === 36
          && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(event.receipt))
          this.hooks.desktopHookQueueRejected?.(worker, event.receipt);
        return;
      }
      if (this.hooks.desktopHookPacket?.(worker, transport, event) || event.type.startsWith('desktop_hook_')
        || event.type === 'extension_ui_request' && Object.hasOwn(event, 'desktopHook')) return;
      if (event.type === 'extension_ui_cancel') {
        const request = typeof event.id === 'string' && event.id ? worker.pendingUI.get(event.id) : undefined;
        if (event.version !== 1 || !request || !['select', 'confirm', 'input'].includes(request.method)
          || this.nativeUIOwners.get(request) !== transport) return;
        this.clearRequest(worker, event.id);
        this.emit({ type: 'desktop_ui_expired', id: event.id, runtimeId: worker.id, runtimeRevision: ++worker.revision });
        this.publish();
        return;
      }
      if (event.type === 'desktop_task_completed') return;
      if ('desktopHookRunId' in event) {
        const { desktopHookRunId: _desktopHookRunId, ...nativeEvent } = event;
        event = nativeEvent;
      }
      if (event.type === 'desktop_startup_changed') {
        const state = runtimeStartup(event.startup, worker.id, worker.status === 'connected' ? worker.state?.sessionId : undefined);
        if (!state || state.configurationRevision !== worker.startupConfigurationRevision) return;
        event = { ...event, startup: this.observeStartup(worker, state) };
      }
      // Overflow compaction can follow an unsuccessful attempt even when
      // willRetry is false (that flag only covers provider retries).
      if (event.type === 'message_end' && event.message?.role === 'assistant' && event.message.incomplete)
        recoveryPending = true;
      if (event.type === 'agent_end' && worker.runActive) {
        const last = worker.messages.at(-1);
        if (event.willRetry === true || last?.role === 'assistant' && ['error', 'length'].includes(last.stopReason ?? ''))
          recoveryPending = true;
      }
      if (event.type === 'agent_end' && recoveryPending) event = { ...event, desktopRecoveryPending: true };
      if (event.type === 'agent_start' && recoveryPending && worker.runActive)
        event = { ...event, desktopRecoveryContinuation: true };
      if (event.type === 'agent_settled' && recoveryPending) {
        event = { ...event, desktopRecoverySettled: true };
        if (!worker.interrupted && (event.failure || taskOutcome(worker.messages) === 'interrupted'))
          worker.failed = true;
      }
      if ((event.type === 'agent_end' || event.desktopRecoverySettled) && reviewActive(worker.launch?.review))
        event = { ...event, desktopReviewPending: true };
      if (event.type === 'agent_start' && worker.runActive && reviewActive(worker.launch?.review))
        event = { ...event, desktopReviewContinuation: true };
      event = this.hooks.event?.(worker, event) ?? event;
      if (event.type === 'desktop_startup_changed'
        || event.type === 'extension_ui_request' && event.method === 'setStatus')
        this.transcriptMetadataRevisions.set(worker, (this.transcriptMetadataRevisions.get(worker) ?? 0) + 1);
      worker.revision++;
      if (event.type === 'agent_start' || event.type === 'desktop_exit'
        || event.type === 'tool_execution_start' && ['subagent', 'agent_send'].includes(event.toolName)
        || ['message_start', 'message_end'].includes(event.type) && (event.message?.role === 'toolResult' && ['subagent', 'agent_send'].includes(event.message.toolName)
          || event.message?.role === 'custom' && event.message.customType === 'agent-notification')
        || event.type === 'extension_ui_request' && event.method === 'setStatus' && event.statusKey === 'desktop-subagents')
        this.invalidateBackground(worker);
      if (event.type === 'desktop_completion_review') {
        const review = completionReview(event.review);
        if (!review || review.sessionId !== worker.state?.sessionId) return;
        worker.launch = { ...worker.launch ?? emptyLaunch(), review };
        if (reviewActive(review)) {
          worker.busy = true;
          if (worker.state) worker.state = { ...worker.state, isStreaming: true };
        } else {
          worker.busy = false; worker.runActive = false; worker.touched = Date.now();
          if (worker.state) worker.state = { ...worker.state, isStreaming: false };
          if (review.status === 'failed') worker.failed = true;
          if (review.status === 'cancelled') worker.interrupted = true;
          if (event.completed && !worker.failed && !worker.interrupted && !worker.guardStop && !worker.queued && !hasBackgroundWork(worker)
            && notifiedGeneration !== runGeneration && runGeneration > 0) {
            notifiedGeneration = runGeneration;
            if (worker.id !== this.activeId) this.unreadSessionIds.add(review.sessionId);
            this.emitTaskCompletion(worker, review.sessionId, runGeneration);
          }
        }
        this.publishLaunch(worker);
      }
      const reviewing = reviewActive(worker.launch?.review);
      if (event.type === 'desktop_web_stopping' && worker.webTurn && worker.webTurn === event.desktopWebTurn) {
        worker.webTurn = undefined;
        worker.interrupted = true;
      }
      if (event.type === 'agent_end' || event.type === 'desktop_exit') worker.webTurn = undefined;
      if (event.type === 'agent_start') {
        worker.webTurn = typeof event.desktopWebTurn === 'string' ? event.desktopWebTurn : undefined;
        worker.guardStop = undefined;
        if (!worker.runActive) this.startHookRun(worker, transport, ++runGeneration);
        worker.busy = true; worker.runActive = true; worker.failed = false;
        if (!event.desktopRecoveryContinuation) worker.interrupted = false;
        if (worker.state) { this.unreadSessionIds.delete(worker.state.sessionId!); worker.state = { ...worker.state, isStreaming: true }; }
      }
      // A loop guard can stop on a tool result, without a final assistant message.
      if (event.type === 'task_stop' || event.type === 'agent_settled' && event.failure?.kind === 'guard_stop') {
        const reason = guardStopReason(event.type === 'task_stop' ? event.reason : event.failure.reason);
        if (reason && worker.guardStop?.reason !== reason) {
          worker.liveGuardId = randomUUID();
          worker.guardStop = { id: worker.liveGuardId, reason,
            ...(reason === 'repeated_tool_calls' && { toolIndex: lastGuardTool(worker.messages) }) };
        }
      }
      if (event.type === 'agent_settled' && !worker.runActive && !reviewing) {
        worker.busy = false;
        if (worker.state) worker.state = { ...worker.state, isStreaming: false };
      }
      if (event.type === 'message_start' && event.message?.role === 'user') {
        worker.guardStop = undefined;
        const content = event.message.content;
        const text = typeof content === 'string' ? content : content?.find((block: any) => block.type === 'text')?.text ?? '';
        if (isUltracodeInput(text)) {
          worker.launch = { ...worker.launch ?? emptyLaunch(), ultracodeTurn: true };
          this.publishLaunch(worker);
        }
      }
      if (['compaction_start', 'auto_compaction_start', 'auto_clm_start'].includes(event.type) && worker.state) worker.state = { ...worker.state, isCompacting: true };
      if (['compaction_end', 'auto_compaction_end', 'auto_clm_end'].includes(event.type) && worker.state) worker.state = { ...worker.state, isCompacting: false };
      if ((event.type === 'agent_end' && !event.desktopRecoveryPending || event.desktopRecoverySettled) && !reviewing) {
        const completedGeneration = runGeneration;
        const completed = worker.runActive && !worker.failed && !worker.interrupted && !worker.guardStop && taskOutcome(worker.messages) === 'completed';
        worker.runActive = false; worker.busy = false; worker.touched = Date.now();
        if (worker.state) worker.state = { ...worker.state, isStreaming: false, pendingMessageCount: 0 };
        if (worker.launch?.ultracodeTurn) { worker.launch.ultracodeTurn = false; this.publishLaunch(worker); }
        const notifyCompleted = () => {
          // A shared launch read can settle after several runs; only its latest owner may notify.
          if (this.workers.get(worker.id) !== worker || worker.rpc !== transport || worker.status !== 'connected'
            || worker.runActive || hasBackgroundWork(worker) || completedGeneration !== runGeneration || notifiedGeneration === completedGeneration) return;
          notifiedGeneration = completedGeneration;
          if (worker.id !== this.activeId && worker.state?.sessionId) this.unreadSessionIds.add(worker.state.sessionId);
          this.emitTaskCompletion(worker, worker.state?.sessionId, completedGeneration);
        };
        if (completed && worker.launch?.goal?.status !== 'active') notifyCompleted();
        else if (completed) {
          const goalId = worker.launch?.goal?.id;
          void this.readLaunch(worker).then(() => {
            if (this.workers.get(worker.id) === worker && worker.rpc === transport
              && !worker.runActive && worker.launch?.goal?.id === goalId
              && ['complete', 'blocked', 'usage_limited', 'budget_limited'].includes(worker.launch?.goal?.status ?? '')) { notifyCompleted(); this.publish(); }
          }).catch(() => {});
        }
      }
      this.observeHookEvent(worker, event);
      if (event.type === 'agent_settled' && !reviewing || event.type === 'desktop_completion_review' && !reviewing) {
        this.hookSubmissions.delete(worker);
        const run = this.hookRuns.get(worker);
        if (run) this.closeHookRun(worker, run);
      }
      if (event.type === 'agent_settled' || event.type === 'desktop_exit') recoveryPending = false;
      if (event.type === 'tool_execution_end' || event.type === 'agent_end') {
        for (const [id, request] of worker.pendingUI) {
          const question = questionnaire(request);
          if (question && (event.type === 'agent_end' || question.callId === event.toolCallId)) {
            this.clearRequest(worker, id);
            // Reserve a newer revision for the original completion emitted below.
            this.emit({ type: 'desktop_ui_expired', id, runtimeId: worker.id, runtimeRevision: worker.revision++ });
          }
        }
      }
      if (['desktop_completion_review', 'message_start', 'message_update', 'message_end', 'agent_end', 'agent_settled', 'desktop_exit'].includes(event.type)) worker.messages = applyMessageEvent(worker.messages, event);
      if (event.type === 'message_end' && event.message?.stopReason === 'error') worker.failed = true;
      if (event.type === 'desktop_exit') {
        this.clearHookState(worker);
        worker.status = 'disconnected'; worker.busy = false; worker.runActive = false;
        worker.cron = undefined;
        worker.backgroundActive = false;
        worker.backgroundLanes = undefined;
        this.hooks.dispose?.(worker);
        if (worker.state) worker.state = { ...worker.state, isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
        for (const id of worker.pendingUI.keys()) this.clearRequest(worker, id);
      }
      if (event.type === 'extension_ui_request') {
        if (event.method === 'setStatus' && event.statusKey === 'desktop-subagents') {
          const background = backgroundState(event.statusText);
          worker.backgroundActive = background.active;
          worker.backgroundLanes = backgroundLaneStates(event.statusText)?.lanes;
          // The native wake-up can run CLM before emitting agent_start.
          if (background.parentActive) {
            worker.busy = true;
            if (worker.state) worker.state = { ...worker.state, isStreaming: true };
          }
          this.publish();
          this.emit({ type: 'desktop_background_changed', runtimeId: worker.id, sessionId: worker.state?.sessionId });
          return;
        }
        // Only Desktop's explicit confirmation can carry project-trust UI metadata.
        if ('projectTrust' in event) {
          const { projectTrust: _projectTrust, ...nativeEvent } = event;
          event = nativeEvent;
        }
        if (event.method === 'setStatus' && event.statusKey === 'desktop-cron') {
          // A malformed or newer snapshot must not silently release a live host.
          worker.cron = cronState(event.statusText) ?? { version: 1, status: 'unavailable', jobs: worker.cron?.jobs ?? [] };
          this.publish();
          this.emit({ type: 'desktop_cron_changed', runtimeId: worker.id });
          return;
        }
        const ultra = ultracodeNotification({ method: event.method, message: event.message, statusKey: event.statusKey, statusText: event.statusText });
        if (ultra !== undefined) {
          worker.launch = { ...worker.launch ?? emptyLaunch(), ultracode: ultra };
          this.publishLaunch(worker);
        }
        // Preparing a branch is not an active chat. Decline hidden extension prompts.
        if (branch && worker.status === 'connecting' && ['select', 'confirm', 'input', 'editor'].includes(event.method)) {
          worker.rpc.respond({ id: event.id, cancelled: true });
          return;
        }
        const preset = permissionFromStatus({ method: event.method, statusKey: event.statusKey, statusText: event.statusText });
        if (preset) {
          worker.permissionPreset = preset;
          this.emit({ type: 'desktop_permission', preset, runtimeId: worker.id, sessionId: worker.state?.sessionId });
        }
        if (['select', 'confirm', 'input', 'editor'].includes(event.method)) {
          if (typeof event.id !== 'string' || !event.id) return;
          // Plugin maintenance is not consent to a new Full Access grant.
          if (this.restoringUpdates.has(worker)
            && isFullAccessRisk({ method: event.method, title: event.title, options: event.options })) {
            try { transport.respond({ id: event.id, cancelled: true }); } catch { /* Transport already stopping. */ }
            return;
          }
          const existingRequest = worker.pendingUI.get(event.id);
          if (existingRequest && !this.nativeUIOwners.has(existingRequest)) {
            try { transport.respond({ id: event.id, cancelled: true }); } catch { /* The transport may already be stopping. */ }
            return;
          }
          const request = { ...event, runtimeId: worker.id } as UIRequest;
          const risk = isFullAccessRisk(request);
          const mobile = this.mobilePermissionPrompts.get(worker);
          if (mobile && mobile.rpc === transport && (risk || mobile.sessionOnly && isSessionAccessRisk(request))) {
            mobile.receive(request);
            return;
          }
          this.clearRequest(worker, event.id);
          worker.pendingUI.set(event.id, request);
          this.nativeUIOwners.set(request, transport);
          const timeout = risk ? fullAccessTimeout(event.timeout) : event.timeout;
          if (Number.isFinite(timeout) && timeout > 0) worker.uiTimers.set(event.id, setTimeout(() => {
            if (this.workers.get(worker.id) !== worker || worker.rpc !== transport || worker.status === 'disconnected'
              || worker.pendingUI.get(event.id) !== request || this.nativeUIOwners.get(request) !== transport) return;
            try { transport.respond({ id: event.id, cancelled: true }); } catch { /* The transport may already be stopping. */ }
            this.clearRequest(worker, event.id);
            this.emit({ type: 'desktop_ui_expired', id: event.id, runtimeId: worker.id, runtimeRevision: ++worker.revision });
            this.publish();
          }, Math.min(timeout, 2147483647)).unref());
        }
      }
      this.emit({ ...event, runtimeId: worker.id, runtimeRevision: worker.revision, sessionId: worker.state?.sessionId });
      // Long-running turns may contain many model/tool messages before agent_end.
      if (['message_end', 'agent_end', 'compaction_end', 'auto_compaction_end', 'auto_clm_end'].includes(event.type))
        void this.refreshStats(worker).catch(() => {});
      if (worker.state?.sessionId && (event.type === 'agent_end'
        || event.type === 'tool_execution_end' && ['create_goal', 'get_goal', 'update_goal', 'enter_plan_mode', 'exit_plan_mode'].includes(event.toolName)
        || event.type === 'extension_ui_request' && (event.method === 'setStatus' && ['step-goal', 'plan-mode'].includes(event.statusKey)
          || event.method === 'notify' && /^(?:Goal|Plan mode|Ultraloop)/.test(event.message ?? ''))))
        void this.readLaunch(worker).catch(() => {});
      if (['desktop_completion_review', 'agent_start', 'agent_end', 'agent_settled', 'desktop_exit', 'extension_ui_request', 'compaction_start', 'compaction_end', 'auto_compaction_start', 'auto_compaction_end', 'auto_clm_start', 'auto_clm_end'].includes(event.type) || event.type === 'message_start' && event.message?.role === 'user') this.publish();
    };
    const transport: WorkerTransport = nativeStep ? this.dedicated(receive) : this.create(receive);
    const send = transport.request.bind(transport);
    transport.request = async (type, args, timeout) => {
      if (nativeStep) {
        const slash = type === 'prompt' && typeof args?.message === 'string' && args.message.trimStart().split(/\s+/, 1)[0]?.toLowerCase();
        if (['new_session', 'fork', 'clone', 'desktop_plugin_reload'].includes(type)
          || type === 'switch_session' && (args?.sessionPath !== sessionPath || args?.cwdOverride !== cwd)
          || slash && ['/clear', '/new', '/resume', '/fork', '/clone', '/reload', '/plugin'].includes(slash))
          throw new Error('Use Desktop navigation or close the native extension profile before changing its runtime');
      }
      // Legacy workers do not have the native model-ready gate.
      if (type === 'prompt' || type === 'compact' || type === 'desktop_btw' && args?.action === 'ask')
        this.assertModelAvailable(worker);
      return send(type, args, timeout);
    };
    worker.rpc = transport;
    this.workers.set(worker.id, worker);
    const startupFile = sessionFileKey(sessionPath);
    if (startupFile) this.startupTargets.set(transport, { file: startupFile, sessionId: targetSessionId });
    const startedAt = performance.now();
    let phase: RuntimeStartupDiagnostic['phase'] = 'launch', phaseStartedAt = startedAt;
    const progress = (next: RuntimeStartupDiagnostic['phase'], status: RuntimeStartupDiagnostic['status'] = 'starting') => {
      const now = performance.now();
      if (phase !== next) { phase = next; phaseStartedAt = now; }
      // Observers receive only lifecycle fields, never errors, paths or RPC data.
      // A diagnostic sink must not turn a healthy startup into a failed one.
      try {
        this.hooks.startup?.({ runtimeId: worker.id, phase, status,
          pid: Number.isSafeInteger(transport.pid) && transport.pid! > 0 ? transport.pid : undefined,
          elapsedMs: now - startedAt, phaseMs: now - phaseStartedAt });
      } catch {}
    };
    progress('launch');
    try {
      const expectedTaskSession = task?.sessionId ?? existing?.state?.sessionId;
      const validation = this.hooks.validateWorkspace?.(cwd, sessionPath, expectedTaskSession, task?.candidate);
      const verifiedTask = validation ? await validation : undefined;
      this.assertStartupOwner(worker, transport);
      if (task && !isDeepStrictEqual(verifiedTask, task.candidate ?? task.workspace))
        throw new Error('Task workspace association changed during startup');
      task?.signal?.throwIfAborted();
      const launch = nativeStep ?? this.hooks.launch?.(worker);
      const request = async (type: string, args?: Record<string, unknown>, timeout?: number) => {
        this.assertStartupOwner(worker, transport);
        const result = await transport.request(type, args, timeout);
        this.assertStartupOwner(worker, transport);
        return result;
      };
      this.assertStartupOwner(worker, transport);
      const startupEnv = { ...(nativeStep ? nativeStep.env : { ...env, ...launch?.env }), DESKTOP_CRON_SCOPE_DIR: nativeStep?.extension.market ? undefined : worker.cronScopeDirectory,
        DFSC_RUNTIME_ID: worker.id, DFSC_CONFIGURATION_REVISION: worker.startupConfigurationRevision,
        STEPCODE_DESKTOP_BRANCH_SOURCE: branch && branch.kind !== 'open-copy' && sessionPath ? resolve(sessionPath) : undefined,
      };
      const modules = this.hooks.instructions && await this.hooks.instructions(branch && !copy ? undefined : targetSessionId);
      this.assertStartupOwner(worker, transport);
      const systemPolicy = desktopSystemPolicy(cwd) + (modules?.prompt ? `\n\n# Local instructions\n${modules.prompt}` : '');
      void this.hooks.memoryBind?.(worker).catch(() => {});
      assertTargetReleased();
      // A prepared copy has its own saved identity. A branch operation on the
      // source must not open a second resident writer for that source.
      const bound = !nativeStep && (!branch || copy) && transport.openBound && await transport.openBound({
        node, entry, cwd, env: startupEnv, runtimeId: worker.id, sessionFile: sessionPath,
        sessionId: expectedSavedId ?? existing?.state?.sessionId, systemPolicy,
        remote: launch?.args.some(value => /[\\/]desktop-remote\.mjs$/.test(value)) ?? false,
      });
      this.assertStartupOwner(worker, transport);
      if (!bound) {
        assertTargetReleased();
        worker.rpc.start(node, entry, cwd, startupEnv, ['--include-live-events', '--append-system-prompt', systemPolicy,
          ...(existing && !sessionPath && worker.state?.sessionId ? ['--session-id', worker.state.sessionId] : []), ...(launch?.args ?? [])]);
      }
      progress('process');
      const core = await request('get_state', {}, 60000);
      if (nativeStep && sessionFileKey(core.sessionFile) !== startupFile)
        throw new Error('Native extension runtime opened a different session file');
      const asynchronous = runtimeStartup(core.desktopStartup, worker.id);
      const processReadyAt = performance.now();
      progress('session');
      if (!bound) assertTargetReleased();
      const result = bound || nativeStep || existing && !sessionPath ? { cancelled: false }
        : await request(sessionPath ? 'switch_session' : 'new_session', sessionPath ? { sessionPath, cwdOverride: cwd } : {}, 60000);
      if (result.cancelled) throw new Error('Session operation cancelled');
      // A path is not proof of the history's identity. Do not bind tools or run
      // the opened hook on behalf of a substituted history.
      const assertSavedSession = (state?: RuntimeState) => {
        if (expectedSavedId !== undefined && state?.sessionId !== expectedSavedId)
          throw new Error(copy ? 'Copied session identity changed' : 'Session history identity changed');
      };
      if (expectedSavedId !== undefined) assertSavedSession(bound || nativeStep ? core : await request('get_state'));
      if (branch) {
        if (branch.kind !== 'open-copy') {
          const sourceState = await request('get_state');
          const history = await request('get_entries');
          if (history.leafId !== branch.leafId) throw new Error('Session history changed; reopen it and try again');
          const selected = activeHistory(history.entries, history.leafId).find(item => item.id === branch.entryId);
          if (selected?.type !== 'message' || selected.message?.role !== (branch.kind === 'fork' ? 'user' : 'assistant')) throw new Error('Invalid branch point');
          const response = await request(branch.kind, branch.kind === 'fork' ? { entryId: branch.entryId } : {}, 60000);
          if (response.cancelled) throw new Error('Session operation cancelled');
          const nextState = await request('get_state');
          if (!nextState.sessionId || nextState.sessionId === sourceState.sessionId) throw new Error('Runtime did not create a new session');
        }
        const permissionPreset = branch.permissionPreset ?? worker.permissionPreset;
        if (permissionPreset && permissionPreset !== 'full-access') {
          const { commands } = await request('get_commands');
          if (!commands?.some((command: { name: string; source: string }) => command.name === 'permissions' && command.source === 'extension')) throw new Error('Cannot preserve session permissions');
          await request('prompt', { message: `/permissions ${permissionPreset} --session` });
        }
        if (branch.name) await request('set_session_name', { name: branch.name });
      }
      if (asynchronous) {
        await this.bindStartup(worker);
      }
      this.assertStartupOwner(worker, transport);
      const sessionRestoredAt = performance.now();
      progress('snapshot');
      if (expectedSavedId === undefined && !beforeConnect) worker.status = 'connected';
      const state = await request('get_state');
      assertSavedSession(state);
      // A restricted draft must never publish a permissive empty runtime.
      if (beforeConnect) {
        this.assertStartupOwner(worker, transport);
        if (!state.sessionId) throw new Error('Could not establish the new session identity');
        beforeConnect(state.sessionId);
      }
      worker.status = 'connected';
      worker.state = state;
      await this.read(worker);
      this.assertStartupOwner(worker, transport);
      assertSavedSession(worker.state);
      if (sessionPath && this.hooks.recoverUndo) {
        if (await this.hooks.recoverUndo(worker, () => this.assertStartupOwner(worker, transport))) await this.read(worker);
        this.assertStartupOwner(worker, transport);
      }
      if (beforeConnect && worker.state?.sessionId !== state.sessionId) throw new Error('Session changed during startup');
      worker.instructionNames = modules?.names;
      if (verifiedTask) {
        const sessionId = worker.state?.sessionId;
        if (!sessionId || !task?.candidate && sessionId !== expectedTaskSession)
          throw new Error('Task session identity changed during startup');
        await this.hooks.taskWorkspaceRestored?.(worker, verifiedTask, Boolean(task?.candidate));
        this.assertStartupOwner(worker, transport);
        if (worker.state?.sessionId !== sessionId) throw new Error('Task session identity changed during startup');
      }
      // A new task is only observable once its association has been written.
      if (!task?.candidate) this.hooks.desktopHookOpened?.(worker);
      const snapshotAt = performance.now();
      progress('model');
      // Recovery is already explicitly confirmed with its own model, and refresh
      // below restores the captured live selection rather than a global default.
      const deferredModel = env.DESKTOP_CRON_RECOVERY === '1' || env.DESKTOP_DEFER_MODEL_READY === '1';
      if (!existing && !deferredModel) {
        try { await this.hooks.initializeModel?.(worker, Boolean(sessionPath || branch)); }
        catch (error) {
          if (!recoverModel || !sessionPath || branch || !(error instanceof UnavailableModelError)) throw error;
          worker.modelUnavailable = error.issue;
        }
      }
      this.assertStartupOwner(worker, transport);
      if (worker.modelUnavailable) {
        progress('model', 'failed');
        if (activate) this.activate(worker);
        else this.publish();
        return worker;
      }
      if (!existing && !deferredModel) await this.modelReady(worker);
      const modelRestoredAt = performance.now();
      progress('plugins');
      let attachment: Promise<void> | undefined;
      if (!existing && !deferredModel) {
        attachment = this.hooks.pluginsReady?.(worker);
        if (!worker.startup) await attachment;
        this.assertStartupOwner(worker, transport);
      }
      const pluginsReadyAt = performance.now();
      const deferredAttachment = worker.startup ? attachment : undefined;
      const timing: RuntimeStartupTiming = {
        processReadyMs: processReadyAt - startedAt,
        sessionRestoreMs: sessionRestoredAt - processReadyAt,
        snapshotMs: snapshotAt - sessionRestoredAt,
        modelRestoreMs: modelRestoredAt - snapshotAt,
        ...(!deferredAttachment ? { pluginAttachMs: pluginsReadyAt - modelRestoredAt } : {}),
        totalMs: pluginsReadyAt - startedAt,
      };
      worker.startupTiming = timing;
      if (deferredAttachment) {
        const epoch = worker.startup!.startupEpoch;
        const ownsTiming = () => this.workers.get(worker.id) === worker && worker.rpc === transport
          && worker.status === 'connected' && worker.startup?.startupEpoch === epoch && worker.startupTiming === timing;
        progress('model', 'ready');
        void deferredAttachment.then(() => {
          if (!ownsTiming()) return;
          const finishedAt = performance.now();
          worker.startupTiming = { ...timing, pluginAttachMs: finishedAt - modelRestoredAt, totalMs: finishedAt - startedAt };
          progress('plugins', 'ready');
          this.publish();
        }, () => {
          if (ownsTiming()) progress('plugins', 'failed');
        });
      } else progress('plugins', 'ready');
      if (activate) this.activate(worker);
      else this.publish();
      return worker;
    } catch (error) {
      progress(phase, 'failed');
      if (this.workers.get(worker.id) === worker && worker.rpc === transport) {
        worker.status = 'disconnected';
        this.hooks.dispose?.(worker);
        for (const id of worker.pendingUI.keys()) this.clearRequest(worker, id);
      }
      try { await this.stopTracked(worker, transport); }
      catch (stopError) {
        this.retainFailedStop(worker, transport);
        // An unbound failed start has no session row to retry. Keep the drain
        // until its exact generation retires without creating an update lease.
        if (!worker.state?.sessionId) void transport.residentRetired?.then(() => {
          if (!this.drainingTransports.get(transport)?.pending) this.drainingTransports.delete(transport);
          if (this.workers.get(worker.id) !== worker || worker.rpc !== transport || worker.state?.sessionId) return;
          this.workers.delete(worker.id);
          if (this.activeId === worker.id) this.activeId = undefined;
          this.publish();
        });
        throw stopError;
      }
      if (this.workers.get(worker.id) === worker && worker.rpc === transport) this.workers.delete(worker.id);
      throw error;
    } finally { this.startupTargets.delete(transport); }
  }
  private async bindStartup(worker: SessionRuntime) {
    const rpc = worker.rpc;
    const state = await rpc.request('get_state');
    this.assertStartupOwner(worker, rpc);
    const startup = runtimeStartup(state.desktopStartup, worker.id, state.sessionId);
    if (!startup || startup.configurationRevision !== worker.startupConfigurationRevision)
      throw new Error('Desktop startup protocol acknowledgment missing');
    const previous = worker.startup;
    const bound = runtimeStartup(await rpc.request('desktop_startup', { action: 'bind',
      sessionId: state.sessionId, startupEpoch: startup.startupEpoch }), worker.id, state.sessionId);
    this.assertStartupOwner(worker, rpc);
    if (!bound || bound.configurationRevision !== worker.startupConfigurationRevision
      || bound.startupEpoch !== startup.startupEpoch
      || worker.startup !== previous && worker.startup?.startupEpoch !== startup.startupEpoch)
      throw new Error('Desktop startup target binding failed');
    this.observeStartup(worker, bound);
  }
  async modelReady(worker: SessionRuntime) {
    if (!worker.startup) return;
    const rpc = worker.rpc, sessionId = worker.state?.sessionId, epoch = worker.startup.startupEpoch;
    const state = runtimeStartup(await rpc.request('desktop_startup', { action: 'model',
      sessionId, startupEpoch: epoch }), worker.id, sessionId);
    this.assertStartupOwner(worker, rpc);
    if (!state?.modelReady || state.startupEpoch !== epoch || worker.state?.sessionId !== sessionId
      || worker.startup?.startupEpoch !== epoch || state.configurationRevision !== worker.startupConfigurationRevision)
      throw new Error('Desktop startup model restoration failed');
    this.observeStartup(worker, state);
  }
  private async restoreClm(worker: SessionRuntime, rpc: WorkerTransport, clm: SessionRuntime['clmOverride']) {
    if (!clm || clm.sessionId !== worker.state?.sessionId) return;
    const assertCurrent = () => {
      this.assertStartupOwner(worker, rpc);
      if (worker.state?.sessionId !== clm.sessionId) throw new Error('Session changed during working context restoration');
    };
    assertCurrent();
    await rpc.request('prompt', { message: clm.enabled ? '/clm on' : '/clm off' });
    assertCurrent();
    const restored = await rpc.request('get_desktop_clm');
    assertCurrent();
    if (restored?.sessionId !== clm.sessionId || restored.enabled !== clm.enabled)
      throw new Error('Could not restore working context mode');
    worker.clmOverride = clm;
  }
  async recoverModel(worker: SessionRuntime, model: import('./model-preference').ModelPreference) {
    if (!worker.modelUnavailable || worker.mutating || worker.stopping || this.isBusy(worker))
      throw new Error('Session model cannot be changed right now');
    const rpc = worker.rpc;
    worker.mutating = true;
    try {
      this.assertStartupOwner(worker, rpc);
      // Even a match with the runtime's provisional default needs an explicit,
      // persisted model_change in this conversation.
      await restoreSelectedModel(worker, model, 'en', true);
      this.assertStartupOwner(worker, rpc);
      await this.modelReady(worker);
      const issue = worker.modelUnavailable;
      worker.pendingModel = undefined;
      worker.modelUnavailable = undefined;
      try { await this.restoreClm(worker, rpc, worker.clmOverride); }
      catch (error) {
        if (worker.rpc === rpc) worker.modelUnavailable = issue;
        throw error;
      }
    } finally { worker.mutating = false; this.publish(); }
    void this.hooks.pluginsReady?.(worker).catch(() => {});
  }
  hasNonSnapshotOperations(worker: SessionRuntime, ownedOperations = 0): boolean {
    return worker.operations > ownedOperations + (this.reads.get(worker)?.size ?? 0);
  }
  read(worker: SessionRuntime): Promise<void> {
    if (worker.status !== 'connected' || this.workers.get(worker.id) !== worker) return Promise.resolve();
    const reads = this.reads.get(worker) ?? new Set<Promise<void>>();
    this.reads.set(worker, reads);
    worker.operations++;
    const reading = this.readSnapshot(worker).finally(() => {
      worker.operations--;
      reads.delete(reading);
      if (!reads.size) this.reads.delete(worker);
      // Navigation may have skipped this resident while its snapshot was in flight.
      if (!worker.operations) this.hooks.snapshotSettled?.();
    });
    reads.add(reading);
    return reading;
  }
  // Keep committed evidence available while the next turn is streaming.
  private readonly feedbackHistories = new WeakMap<SessionRuntime, {
    leafId?: string; rpc: SessionRuntime['rpc']; messages: Message[]; history: FeedbackHistory;
  }>();
  feedbackSnapshot(worker: SessionRuntime) {
    const saved = this.feedbackHistories.get(worker);
    if (saved && !worker.mutating && saved.rpc === worker.rpc && saved.leafId === worker.leafId
      && saved.history.sessionId === worker.state?.sessionId) return saved;
  }
  feedbackEvidence(worker: SessionRuntime) {
    const saved = this.feedbackSnapshot(worker);
    if (saved?.messages === worker.messages) return saved.history;
  }
  private transcriptRevision(worker: SessionRuntime) {
    return worker.revision - (this.transcriptMetadataRevisions.get(worker) ?? 0);
  }
  private async readSnapshot(worker: SessionRuntime) {
    const revision = worker.revision;
    const transcriptRevision = this.transcriptRevision(worker);
    const epoch = this.snapshotEpochs.get(worker);
    const rpc = worker.rpc;
    const statsVersion = this.nextStatsVersion(worker);
    const ownsRead = () => worker.rpc === rpc && this.workers.get(worker.id) === worker
      && this.snapshotEpochs.get(worker) === epoch;
    const data = await Promise.all([
      rpc.request('get_state'),
      rpc.request('get_available_models'), rpc.request('get_session_stats'),
      rpc.request('get_entries'),
    ]).catch(error => {
      // Retiring a transport rejects pending RPCs. Reports from an obsolete read cannot affect the current view.
      if (ownsRead()) throw error;
      return null;
    });
    if (!data || worker.status !== 'connected' || !ownsRead()) return;
    const [state, { models }, stats, history] = data;
    const { messages: savedMessages, stop: marker, stopOffset } = sessionTranscriptState(history.entries ?? [], history.leafId ?? null);
    if (revision === worker.revision && state.sessionId)
      worker.launch = projectLaunch(history.entries ?? [], history.leafId ?? null, state.sessionId, worker.launch);
    const receiptSession = worker.state?.sessionId;
    const decorated = this.hooks.messages ? await this.hooks.messages(worker, savedMessages) : savedMessages;
    if (worker.status !== 'connected' || !ownsRead()) return;
    // Never replace newly received deltas with an older asynchronous snapshot.
    if (revision === worker.revision) {
      worker.state = worker.runActive ? { ...state, isStreaming: true } : state;
      worker.busy = worker.runActive || Boolean(state.isStreaming) || reviewActive(worker.launch?.review);
    }
    // Startup/status metadata can advance state without invalidating saved history.
    // Saved entries do not contain the in-flight assistant.
    if (transcriptRevision === this.transcriptRevision(worker) && !state.isStreaming && !worker.runActive) {
      worker.messages = decorated;
      // Older runtimes can persist the retry without a step-task-resume marker.
      // Only the Desktop receipt decorator can confirm a local retry on this branch.
      const confirmedRetry = marker && this.hooks.messages && receiptSession && receiptSession === state.sessionId
        && worker.state?.sessionId === receiptSession
        && decorated.some((message, index) => index >= stopOffset && message.role === 'user' && !message.desktopImported
          && message.desktopGuardRequest?.source === 'local-guard-action'
          && message.entryId && message.entryId === savedMessages[index]?.entryId);
      const stop = confirmedRetry ? undefined : marker;
      // The native event has no entry ID. Carry a click across its first saved snapshot only.
      if (worker.liveGuardId && worker.guardStop?.id === worker.liveGuardId && stop?.reason === worker.guardStop.reason && state.sessionId) {
        const action = this.guardActions.get(state.sessionId);
        if (action?.id === worker.liveGuardId) action.id = stop.id;
      }
      worker.liveGuardId = undefined;
      if (worker.guardStop?.id !== stop?.id || worker.guardStop?.reason !== stop?.reason) worker.guardStop = stop;
      worker.leafId = history.leafId ?? undefined;
      if (state.sessionId) this.feedbackHistories.set(worker, { leafId: worker.leafId, rpc, messages: decorated,
        history: feedbackHistory(history.entries ?? [], history.leafId ?? null, state.sessionId, decorated) });
    }
    worker.models = this.hooks.stepPlan?.() ? models.filter((model: Model) => !isStepPreview(model)) : models;
    if (this.statsVersions.get(worker) === statsVersion) {
      worker.stats = stats;
      if (transcriptRevision === this.transcriptRevision(worker))
        this.recordContext(worker, statsVersion, state, stats);
    }
    worker.touched = Date.now();
    if (!worker.backgroundActive && !worker.backgroundLanes && !this.backgroundObservations.has(worker)
      && !this.isBusy(worker) && this.hooks.backgroundAvailable?.() !== false
      && [...backgroundSubagentStates(worker.messages).values()].some(status => status === 'running' || status === 'queued')) {
      await this.readBackground(worker).catch(() => {});
    }
  }
  private nextStatsVersion(worker: SessionRuntime) {
    const version = (this.statsVersions.get(worker) ?? 0) + 1;
    this.statsVersions.set(worker, version);
    return version;
  }
  // Sharing an occupancy estimate must not cause another RPC or fall back to
  // cumulative usage. A pending/failed refresh invalidates the previous sample.
  private recordContext(worker: SessionRuntime, version: number, state: SessionRuntime['state'], stats: SessionStats) {
    const model = state?.model, usage = stats?.contextUsage;
    if (!state?.sessionId || !model || !usage || usage.tokens == null || !Number.isSafeInteger(usage.tokens)
      || usage.tokens < 0 || !Number.isSafeInteger(usage.contextWindow) || usage.contextWindow <= 0
      || model.contextWindow !== undefined && model.contextWindow !== usage.contextWindow) return;
    this.contextSamples.set(worker, { rpc: worker.rpc, sessionId: state.sessionId, model: model.id,
      provider: model.provider, version, tokens: usage.tokens });
  }
  contextTokens(worker: SessionRuntime) {
    const sample = this.contextSamples.get(worker), model = worker.state?.model;
    if (sample && sample.rpc === worker.rpc && sample.sessionId === worker.state?.sessionId
      && sample.version === this.statsVersions.get(worker) && model && sample.model === model.id
      && sample.provider === model.provider && worker.status === 'connected' && !this.isBusy(worker)
      && !worker.runActive && !worker.pendingModel) return sample.tokens;
  }
  private async refreshStats(worker: SessionRuntime) {
    if (worker.status !== 'connected' || !worker.state?.sessionId) return;
    const rpc = worker.rpc;
    const sessionId = worker.state.sessionId;
    this.nextStatsVersion(worker);
    const existing = this.statsReads.get(worker);
    if (existing?.rpc === rpc && existing.sessionId === sessionId) {
      existing.dirty = true;
      return existing.reading;
    }
    const pending = { rpc, sessionId, dirty: true, reading: undefined as Promise<void> | undefined };
    this.statsReads.set(worker, pending);
    pending.reading = (async () => {
      worker.operations++;
      try {
        while (pending.dirty) {
          if (this.workers.get(worker.id) !== worker || worker.rpc !== rpc || worker.status !== 'connected'
            || worker.state?.sessionId !== sessionId) return;
          pending.dirty = false;
          const version = this.nextStatsVersion(worker);
          const state = worker.state;
          let stats: SessionStats;
          try {
            // Upstream owns both its working-context estimate and cumulative usage.
            stats = await rpc.request('get_session_stats');
          } catch (error) {
            if (pending.dirty) continue;
            throw error;
          }
          if (this.workers.get(worker.id) !== worker || worker.rpc !== rpc || worker.status !== 'connected'
            || worker.state?.sessionId !== sessionId) return;
          if (this.statsVersions.get(worker) !== version) continue;
          worker.stats = stats;
          this.recordContext(worker, version, state, stats);
          this.emit({ type: 'desktop_stats', runtimeId: worker.id, sessionId, stats });
        }
      } finally {
        worker.operations--;
        if (this.statsReads.get(worker) === pending) this.statsReads.delete(worker);
      }
    })();
    return pending.reading;
  }
  publishLaunch(worker: SessionRuntime) {
    this.emit({ type: 'desktop_launch', runtimeId: worker.id, sessionId: worker.state?.sessionId, launch: worker.launch });
  }
  readLaunch(worker: SessionRuntime): Promise<void> {
    this.launchDirty.add(worker);
    const existing = this.launchReads.get(worker);
    if (existing) return existing;
    const rpc = worker.rpc;
    const sessionId = worker.state?.sessionId;
    const read = (async () => {
      while (this.launchDirty.delete(worker)) {
        if (!sessionId || this.workers.get(worker.id) !== worker || worker.rpc !== rpc || worker.status !== 'connected') return;
        const history = await rpc.request('get_entries');
        if (this.workers.get(worker.id) !== worker || worker.rpc !== rpc || worker.state?.sessionId !== sessionId) return;
        const next = projectLaunch(history.entries ?? [], history.leafId ?? null, sessionId, worker.launch);
        if (JSON.stringify(next) !== JSON.stringify(worker.launch)) { worker.launch = next; this.publishLaunch(worker); }
      }
    })().finally(() => { this.launchReads.delete(worker); this.launchDirty.delete(worker); });
    this.launchReads.set(worker, read);
    return read;
  }
  async assertIdle(worker: SessionRuntime, options: RuntimeIdleOptions = {}) {
    const rpc = worker.rpc, sessionId = worker.state?.sessionId;
    const protectCommands = options.stopHost && !options.allowStoppingBackgroundCommands && this.hooks.backgroundCommandsAvailable?.();
    const requireConnected = options.verifyState || options.allowRemote && worker.remoteAttached;
    const assertHost = () => {
      if (this.workers.get(worker.id) !== worker || worker.rpc !== rpc || worker.state?.sessionId !== sessionId)
        throw new RuntimeIdleError('Session operation in progress');
      if (worker.remoteAttached && !(options.stopHost === false && options.allowRemote) && !options.previewRemotePause)
        throw new RuntimeIdleError('Unbind Remote before changing this session runtime');
      if ((requireConnected || worker.remoteAttached && options.allowRemote) && worker.status !== 'connected')
        throw new Error('Runtime is not connected');
      if (worker.btwActive) throw new RuntimeIdleError('Finish or cancel the side question first');
      if (hasBackgroundWork(worker)) throw new RuntimeIdleError('Stop background agents before changing this session runtime');
      if (options.stopHost && hasScheduledCron(worker.cron)) throw new RuntimeIdleError('Delete scheduled Cron jobs before restarting or changing this runtime; Cron state must be available');
      if (cronBlocksResourceWrite(worker.cron, options)) throw new RuntimeIdleError('capability:scheduled-work');
      if (worker.launch?.goal?.status === 'active') throw new RuntimeIdleError('Pause the active goal first');
      if (worker.queued) throw new RuntimeIdleError('Send or withdraw the pending messages first');
      if (worker.stopping) throw new RuntimeIdleError('Session operation in progress');
      if (this.isBusy(worker)) throw new RuntimeIdleError('Stop this session task first');
    };
    assertHost();
    if (protectCommands && worker.status === 'connecting') throw backgroundCommandsUnverified();
    for (let attempt = 0; worker.status === 'connected'; attempt++) {
      const revision = worker.revision;
      const state = await rpc.request('get_state', {}, options.stateTimeout).catch(error => {
        if (protectCommands) throw backgroundCommandsUnverified();
        throw error;
      });
      assertHost();
      if ((requireConnected || worker.remoteAttached && options.allowRemote)
        && (!sessionId || state?.sessionId !== sessionId || typeof state?.isStreaming !== 'boolean')) {
        if (protectCommands) throw backgroundCommandsUnverified();
        throw new Error('Runtime is not connected');
      }
      if (options.verifyState && (typeof state.isCompacting !== 'boolean'
        || !Number.isSafeInteger(state.pendingMessageCount) || state.pendingMessageCount < 0))
        throw new Error('capability:runtime-state-unknown');
      if (state?.isStreaming || state?.isCompacting || state?.pendingMessageCount) throw new RuntimeIdleError('Stop this session task first');
      if (!protectCommands) return;
      if (worker.status !== 'connected') throw backgroundCommandsUnverified();
      if (worker.revision === revision) return this.assertNoBackgroundCommands(state, sessionId);
      if (attempt || !options.recheckChangedCommandState) throw backgroundCommandsUnverified();
    }
  }
  async assertConfirmedRestartIdle(approval: RuntimeRestartApproval, previewRemotePause = false) {
    const { worker, count, revision } = approval;
    const assertCurrent = () => {
      if (!this.isUpdateTargetCurrent(approval) || worker.revision !== revision || worker.status !== 'connected')
        throw new Error('capability:restart-state-changed');
    };
    assertCurrent();
    try {
      await this.assertIdle(worker, { stopHost: true, verifyState: true, previewRemotePause, stateTimeout: 5000 });
    } catch (error) {
      assertCurrent();
      if (error instanceof BackgroundCommandsRunningError) {
        if (error.count === count) return;
      } else {
        if (error instanceof BackgroundCommandStateError
          || error instanceof Error && error.message === 'capability:runtime-state-unknown')
          throw new Error('capability:restart-state-unknown');
        throw error;
      }
    }
    throw new Error('capability:restart-state-changed');
  }
  async assertBackgroundCommandsMayStop(worker: SessionRuntime) {
    if (!this.hooks.backgroundCommandsAvailable?.() || worker.status === 'disconnected') return;
    if (this.isBusy(worker)) throw new BackgroundCommandStateError('Wait for the current session task to finish before changing its runtime');
    const { rpc, revision } = worker;
    const sessionId = worker.state?.sessionId;
    const state = await rpc.request('get_state', {}, 2000).catch(() => undefined);
    if (this.workers.get(worker.id) !== worker || worker.rpc !== rpc || worker.revision !== revision
      || worker.state?.sessionId !== sessionId || worker.status !== 'connected' || typeof state?.isStreaming !== 'boolean')
      throw backgroundCommandsUnverified();
    if (state.isStreaming || state.isCompacting || state.pendingMessageCount || this.isBusy(worker))
      throw new BackgroundCommandStateError('Wait for the current session task to finish before changing its runtime');
    this.assertNoBackgroundCommands(state, sessionId);
  }
  private assertNoBackgroundCommands(state: unknown, sessionId: string | undefined) {
    const count = backgroundCommandCount(state, sessionId);
    if (count === undefined) throw backgroundCommandsUnverified();
    if (count > 0) throw new BackgroundCommandsRunningError(count);
  }
  private async canRecycleBackgroundCommands(worker: SessionRuntime) {
    try { await this.assertBackgroundCommandsMayStop(worker); return true; }
    catch (error) {
      if (error instanceof BackgroundCommandStateError) return false;
      throw error;
    }
  }
  async retryLatest(worker: SessionRuntime, entryId: string, message: string) {
    const rpc = worker.rpc, sessionId = worker.state?.sessionId, sessionFile = worker.state?.sessionFile;
    const stopRevision = worker.stopRevision;
    const current = () => this.workers.get(worker.id) === worker && worker.rpc === rpc
      && worker.state?.sessionId === sessionId && worker.status === 'connected'
      && !worker.stopping && worker.stopRevision === stopRevision;
    const assertCurrent = () => { if (!current()) throw new Error('Session runtime changed while preparing the edit'); };
    await this.assertExecutionReady(worker);
    assertCurrent();
    await this.assertIdle(worker);
    assertCurrent();
    await this.read(worker);
    assertCurrent();
    const latest = [...worker.messages].reverse().find(item => item.role === 'user');
    if (!latest?.entryId || latest.entryId !== entryId) throw new Error('Only the most recent saved message can be edited');
    const images = [];
    if (Array.isArray(latest.content)) for (const [index, block] of latest.content.entries()) {
      if (block.type !== 'image') continue;
      if (block.desktopImage && !selectedImage(latest.content, { id: entryId, index })) throw new Error('Invalid session image');
      images.push(block.desktopImage ? await readSessionImage(rpc, block) : block);
      assertCurrent();
    }
    if (!message.trim() && !images.length) throw new Error('Message is empty');
    const { commands } = await rpc.request('get_commands');
    assertCurrent();
    if (!commands?.some((command: { name: string; source: string }) => command.name === '_desktop_retry' && command.source === 'extension')) {
      throw new Error('This runtime does not support editing messages');
    }
    const history = await rpc.request('get_entries');
    assertCurrent();
    if (history.leafId !== worker.leafId) throw new Error('Session history changed; try again');
    const selected = activeHistory(history.entries, history.leafId).find(item => item.id === entryId);
    if (!selected || selected.type !== 'message' || selected.message?.role !== 'user') throw new Error('Invalid edit point');
    const permissionPreset = worker.permissionPreset;
    this.feedbackHistories.delete(worker);
    await rpc.request('prompt', { message: `/_desktop_retry ${entryId}` }, 60000);
    assertCurrent();
    await this.read(worker);
    assertCurrent();
    if ((worker.leafId ?? null) !== selected.parentId) {
      throw new Error('Runtime did not restore the edit point');
    }
    this.emit({ type: 'desktop_history', runtimeId: worker.id, runtimeRevision: ++worker.revision, sessionId, messages: worker.messages });
    worker.submissions++;
    this.publish();
    let dispatched = false;
    try {
      await this.preparePrompt(worker, message);
      assertCurrent();
      const input = await projectInstructionsMessage(worker.cwd, message, images.length);
      assertCurrent();
      await this.submitPrompt(worker, { message: input,
        ...(images.length ? { images } : {}) }, true, undefined, current, () => { dispatched = true; });
    } catch (error) {
      // A missing reply cannot prove the edited prompt never ran.
      if (dispatched && !(error instanceof RpcCommandError)) throw error;
      if (!current() || worker.permissionPreset !== permissionPreset) throw error;
      const observed = await rpc.request('get_entries');
      if (!current() || worker.permissionPreset !== permissionPreset) throw error;
      // A rejected submission may not append anything. Restore the saved leaf
      // so the original question remains editable instead of stranding its draft.
      if ((observed.leafId ?? null) === selected.parentId && sessionFile) {
        this.feedbackHistories.delete(worker);
        if (rpc.isResident) {
          await rpc.request('desktop_restore_retry', { sessionId, expectedLeaf: selected.parentId, leafId: history.leafId });
        } else {
          this.hooks.pluginsReset?.(worker);
          const restored = await rpc.request('switch_session', { sessionPath: sessionFile, cwdOverride: worker.cwd }, 60000);
          assertCurrent();
          if (restored.cancelled) throw new Error('Submission failed and history restoration was cancelled');
          if (permissionPreset && permissionPreset !== 'full-access') await rpc.request('prompt', { message: `/permissions ${permissionPreset} --session` });
          assertCurrent();
          if (worker.startup) await this.bindStartup(worker);
        }
        assertCurrent();
        await this.read(worker);
        assertCurrent();
        if (worker.leafId !== history.leafId) throw new Error('Submission failed and history could not be restored');
        if (!rpc.isResident) {
          await this.modelReady(worker);
          assertCurrent();
          if (worker.startup) void this.hooks.pluginsReady?.(worker).catch(() => {});
          else await this.hooks.pluginsReady?.(worker);
        }
        assertCurrent();
        this.emit({ type: 'desktop_history', runtimeId: worker.id, runtimeRevision: ++worker.revision, sessionId, messages: worker.messages });
      }
      throw error;
    } finally { worker.submissions--; this.publish(); }
  }
  async assertAllIdle(options: RuntimeIdleOptions = {}) {
    const workers = [...this.workers.values()];
    const owners = workers.map(worker => ({ worker, rpc: worker.rpc, sessionId: worker.state?.sessionId,
      requireConnected: options.verifyConnectedState && worker.status === 'connected' || options.allowRemote && worker.remoteAttached }));
    for (const worker of workers) {
      if (worker.mutating) throw new Error('Session operation in progress');
      try { await this.assertIdle(worker, { ...options, stopHost: options.stopHost !== false,
        verifyState: options.verifyState || options.verifyConnectedState && worker.status === 'connected' }); }
      catch (error) {
        if (error instanceof BackgroundCommandStateError)
          error.owner = { runtimeId: worker.id, sessionId: worker.state?.sessionId };
        throw error;
      }
    }
    if (workers.length !== this.workers.size || owners.some(({ worker, rpc, sessionId, requireConnected }) => this.workers.get(worker.id) !== worker
      || worker.rpc !== rpc || worker.state?.sessionId !== sessionId
      || worker.mutating || worker.stopping || worker.queued || this.isBusy(worker)
      || worker.btwActive || hasBackgroundWork(worker) || worker.launch?.goal?.status === 'active'
      || worker.remoteAttached && !(options.stopHost === false && options.allowRemote) && !options.previewRemotePause
      || (requireConnected || worker.remoteAttached && options.allowRemote) && worker.status !== 'connected'
      || options.stopHost !== false && hasScheduledCron(worker.cron)
      || cronBlocksResourceWrite(worker.cron, options)))
      throw new Error('Session operation in progress');
  }
  async refresh(worker: SessionRuntime, node: string, entry: string, env: NodeJS.ProcessEnv,
    options: { allowUnavailableModel?: boolean; manualRestart?: { approval?: RuntimeRestartApproval; validate(): void } } = {}) {
    const restart = options.manualRestart;
    let clm = worker.clmOverride;
    const recovering = worker.providerRecoveryPending;
    if (clm && clm.sessionId === worker.state?.sessionId && worker.status === 'connected' && !recovering && !worker.modelUnavailable) {
      const rpc = worker.rpc, revision = worker.revision;
      const mode = await rpc.request('get_desktop_clm', {}, 3000);
      if (this.workers.get(worker.id) !== worker || worker.rpc !== rpc || worker.revision !== revision
        || worker.state?.sessionId !== clm.sessionId || worker.status !== 'connected'
        || mode?.sessionId !== clm.sessionId || typeof mode.enabled !== 'boolean')
        throw new Error('Session changed before restoring working context mode');
      worker.clmOverride = clm = { sessionId: clm.sessionId, enabled: mode.enabled };
    }
    if (restart?.approval) {
      if (restart.approval.worker !== worker) throw new Error('capability:restart-state-changed');
      await this.assertConfirmedRestartIdle(restart.approval);
    } else await this.assertIdle(worker, { stopHost: true, verifyState: Boolean(restart) });
    restart?.validate();
    const operationsInProgress = restart ? this.hasNonSnapshotOperations(worker) : worker.operations > 0;
    if (operationsInProgress || worker.mutating || worker.stopping) throw new Error('Session operation in progress');
    const sessionFile = worker.state?.sessionFile && existsSync(worker.state.sessionFile) ? worker.state.sessionFile : undefined;
    const sessionId = worker.state?.sessionId;
    const model = worker.modelUnavailable?.model ?? worker.state?.model;
    const thinkingLevel = worker.modelUnavailable ? undefined : worker.state?.thinkingLevel;
    const permissionPreset = worker.permissionPreset;
    const previousState = worker.state;
    worker.modelUnavailable = undefined;
    worker.mutating = true;
    // Ignore late exit events from the old transport without changing the UI identity.
    const stop = this.stopTracked(worker);
    this.workers.delete(worker.id);
    try {
      this.hooks.dispose?.(worker);
      await stop;
      await this.openWorker(node, entry, worker.cwd, env, sessionFile, undefined, false, worker);
      if (worker.state?.sessionId !== sessionId) throw new Error('Runtime changed session identity');
      // Only the replacement transport may issue local setup prompts during recovery.
      worker.providerRecoveryPending = false;
      try { await restoreSelectedModel(worker, model); }
      catch (error) {
        if (!options.allowUnavailableModel || !(error instanceof UnavailableModelError)) throw error;
        if (permissionPreset && permissionPreset !== 'full-access') {
          const { commands } = await worker.rpc.request('get_commands');
          if (!commands?.some((command: { name: string; source: string }) => command.name === 'permissions' && command.source === 'extension'))
            throw new Error('Cannot preserve session permissions');
          await worker.rpc.request('prompt', { message: `/permissions ${permissionPreset} --session` });
        }
        worker.pendingModel = undefined;
        worker.modelUnavailable = error.issue;
        return;
      }
      if (model && thinkingLevel) {
        const { levels } = await worker.rpc.request('get_available_thinking_levels');
        if (levels?.includes(thinkingLevel)) await worker.rpc.request('set_thinking_level', { level: thinkingLevel });
      }
      if (permissionPreset && permissionPreset !== 'full-access') await worker.rpc.request('prompt', { message: `/permissions ${permissionPreset} --session` });
      await this.read(worker);
      await this.modelReady(worker);
      await this.restoreClm(worker, worker.rpc, clm);
    } catch (error) {
      worker.providerRecoveryPending = recovering;
      worker.state = previousState;
      await this.suspend([worker]);
      if (error instanceof UnavailableModelError) {
        worker.modelUnavailable = error.issue;
      }
      throw error;
    } finally { worker.mutating = false; this.publish(); }
    await this.hooks.pluginsReady?.(worker);
  }
  isReleasedForUpdate(lease: RuntimeUpdateLease) {
    const { worker, rpc, sessionId } = lease;
    return this.updateLeases.has(lease) && this.workers.get(worker.id) === worker && worker.rpc === rpc
      && worker.state?.sessionId === sessionId && worker.status === 'disconnected' && worker.mutating;
  }
  assertUpdateRestorable(worker: SessionRuntime) {
    const file = worker.state?.sessionFile;
    try {
      if (file) {
        const saved = statSync(file);
        if (saved.isFile() && saved.size > 0) return;
      }
    } catch {}
    throw new Error('capability:runtime-history-unavailable');
  }
  async assertUpdateIdle(leases: readonly RuntimeUpdateLease[]) {
    if (this.hasUnreleasedTransports) throw new Error('capability:runtime-cleanup-unconfirmed');
    const workers = [...this.workers.values()];
    const released = new Set(leases.map(lease => {
      if (!this.isReleasedForUpdate(lease)) throw new Error('capability:release-unconfirmed');
      return lease.worker;
    }));
    const owners = workers.map(worker => ({ worker, rpc: worker.rpc, sessionId: worker.state?.sessionId }));
    for (const worker of workers) {
      if (released.has(worker)) continue;
      if (worker.operations || worker.mutating || worker.stopping) throw new RuntimeIdleError('Session operation in progress');
      await this.assertIdle(worker, { stopHost: false, allowRemote: true, resources: true, verifyState: true });
    }
    if (this.hasUnreleasedTransports) throw new Error('capability:runtime-cleanup-unconfirmed');
    if (workers.length !== this.workers.size || owners.some(({ worker, rpc, sessionId }) =>
      this.workers.get(worker.id) !== worker || worker.rpc !== rpc || worker.state?.sessionId !== sessionId
      || !released.has(worker) && (worker.status !== 'connected' || worker.operations || worker.mutating || worker.stopping || worker.queued || this.isBusy(worker)
        || worker.btwActive || hasBackgroundWork(worker) || worker.launch?.goal?.status === 'active'
        || cronBlocksResourceWrite(worker.cron, { resources: true })))
      || leases.some(lease => !this.isReleasedForUpdate(lease))) throw new RuntimeIdleError('Session operation in progress');
  }
  private async readUpdateTranscript(target: RuntimeUpdateTarget) {
    const { worker, rpc } = target;
    const history = await rpc.request('get_entries').catch(() => undefined);
    if (!this.isUpdateTargetCurrent(target)) throw new Error('capability:runtime-changed');
    const rawLeafId: unknown = history?.leafId;
    const leafId = typeof rawLeafId === 'string' && rawLeafId ? rawLeafId : undefined;
    if (!Array.isArray(history?.entries) || !leafId && (rawLeafId != null || worker.leafId || worker.messages.length))
      throw new Error('capability:runtime-history-unavailable');
    try {
      const saved = sessionTranscript(history.entries, leafId ?? null);
      return { leafId, messages: this.hooks.messages ? await this.hooks.messages(worker, saved) : saved };
    } catch { throw new Error('capability:runtime-history-unavailable'); }
  }
  async releaseForUpdate(targets: readonly RuntimeUpdateTarget[], released: RuntimeUpdateLease[], beforeStop?: (target: RuntimeUpdateTarget) => Promise<void>) {
    for (const target of targets) {
      await this.assertUpdateIdle(released);
      const { worker } = target;
      if (!this.isUpdateTargetCurrent(target)) throw new Error('capability:runtime-changed');
      if (beforeStop) await beforeStop(target);
      if (!this.isUpdateTargetCurrent(target)) throw new Error('capability:runtime-changed');
      // A finished turn can be saved before Desktop's live view catches up to its new leaf.
      const transcriptRevision = this.transcriptRevision(worker);
      const { leafId, messages } = await this.readUpdateTranscript(target);
      await this.assertIdle(worker, { stopHost: true, resources: true, verifyState: true });
      if (!this.isUpdateTargetCurrent(target)) throw new Error('capability:runtime-changed');
      if (this.transcriptRevision(worker) !== transcriptRevision) throw new Error('capability:session-busy');
      if (worker.remoteAttached || worker.status !== 'connected' || !worker.state?.sessionId || !worker.rpc.stopForUpdate
        || worker.operations || worker.mutating || worker.stopping) throw new Error('capability:release-unconfirmed');
      this.assertUpdateRestorable(worker);
      const lease: RuntimeUpdateLease = { worker, rpc: worker.rpc, sessionId: worker.state.sessionId,
        sessionFile: worker.state.sessionFile && existsSync(worker.state.sessionFile) ? worker.state.sessionFile : undefined,
        state: worker.state, model: worker.modelUnavailable?.model ?? worker.state.model,
        thinkingLevel: worker.modelUnavailable ? undefined : worker.state.thinkingLevel,
        permissionPreset: worker.permissionPreset, pendingModel: worker.pendingModel, touched: worker.touched,
        messages, leafId, models: worker.models, stats: worker.stats, launch: worker.launch };
      worker.mutating = true;
      this.snapshotEpochs.set(worker, (this.snapshotEpochs.get(worker) ?? 0) + 1);
      worker.status = 'disconnected';
      this.hooks.dispose?.(worker);
      try {
        await this.stopTracked(worker, lease.rpc, () => lease.rpc.stopForUpdate!());
        this.updateLeases.add(lease);
        released.push(lease);
      } catch (error) {
        worker.mutating = false; worker.failed = true;
        throw error;
      } finally { this.publish(); }
    }
  }
  private async assertUpdateHistory(lease: RuntimeUpdateLease) {
    const { worker } = lease;
    if (worker.leafId === lease.leafId) return;
    const history = await worker.rpc.request('get_entries');
    if (!lease.leafId || history.leafId !== worker.leafId || !Array.isArray(history.entries))
      throw new Error('Runtime history restoration is unconfirmed');
    const branch = activeHistory(history.entries, history.leafId);
    const previous = branch.findIndex(entry => entry.id === lease.leafId);
    // The pinned runtime records capabilities and skill discovery on session_start.
    // These may extend the same branch, but no conversation or arbitrary custom entry may.
    const metadata = branch.slice(previous + 1);
    if (previous < 0 || !metadata.length || metadata.some(entry => {
      const row = entry as typeof entry & { customType?: string; data?: {
        version?: number; sessionId?: string; kind?: string; stage?: string;
      } };
      return row.type !== 'custom' || row.data?.version !== 1 || row.data.sessionId !== lease.sessionId
        || !(row.customType === 'step.activity_capabilities'
          || row.customType === 'step.activity' && row.data.kind === 'skill' && row.data.stage === 'discovered');
    })) throw new Error('Runtime history restoration is unconfirmed');
  }
  private async verifyUpdatePermission(lease: RuntimeUpdateLease, replacement: RuntimeUpdateTarget, initial?: PermissionPreset) {
    const { worker, rpc } = replacement;
    const expected = lease.permissionPreset;
    if (expected && expected !== 'full-access') {
      if (worker.permissionPreset !== expected) throw new Error('Session permission was not restored');
      return;
    }
    if (worker.permissionPreset !== 'full-access') return;
    // A fresh lane may use its own remembered default. An old live grant and
    // the new footer alone do not prove that Full Access was remembered.
    if (expected !== 'full-access' || initial !== 'full-access' || !this.hooks.hasRememberedFullAccess)
      throw new Error('Unexpected Full Access');
    const summary = await rpc.request('get_desktop_summary', {}, 3000);
    const trusted: unknown = summary?.status?.trusted;
    if (summary?.sessionId !== lease.sessionId || typeof trusted !== 'boolean'
      || !this.isUpdateTargetCurrent(replacement)
      || await this.hooks.hasRememberedFullAccess(worker.cwd, trusted) !== true
      || !this.isUpdateTargetCurrent(replacement) || worker.permissionPreset !== initial)
      throw new Error('Remembered Full Access could not be verified');
  }
  async restoreAfterUpdate(lease: RuntimeUpdateLease, node: string, entry: string, env: NodeJS.ProcessEnv) {
    if (!this.isReleasedForUpdate(lease)) throw new RuntimeUpdateRestoreError('release-unconfirmed');
    const { worker } = lease;
    const unavailable = worker.modelUnavailable;
    this.updateLeases.delete(lease);
    this.restoringUpdates.add(worker);
    this.snapshotEpochs.set(worker, (this.snapshotEpochs.get(worker) ?? 0) + 1);
    let failure: PluginUpdateRestorationFailure = 'runtime-open';
    try {
      worker.modelUnavailable = undefined;
      worker.permissionPreset = undefined;
      await this.openWorker(node, entry, worker.cwd, env, lease.sessionFile, undefined, false, worker);
      const replacement = runtimeUpdateTarget(worker);
      const { rpc } = replacement;
      const initial = worker.permissionPreset;
      const assertIdentity = () => {
        if (!this.isUpdateTargetCurrent(replacement) || worker.status !== 'connected' || worker.state?.sessionId !== lease.sessionId)
          throw new RuntimeUpdateRestoreError('session-identity');
      };
      assertIdentity();
      failure = 'model';
      await restoreSelectedModel(worker, lease.model);
      if (lease.model && lease.thinkingLevel) {
        const { levels } = await rpc.request('get_available_thinking_levels');
        if (!levels?.includes(lease.thinkingLevel)) throw new Error('Runtime effort is unavailable');
        await rpc.request('set_thinking_level', { level: lease.thinkingLevel });
      }
      assertIdentity();
      failure = 'permission';
      if (lease.permissionPreset && lease.permissionPreset !== 'full-access' && worker.permissionPreset !== lease.permissionPreset) {
        const { commands } = await rpc.request('get_commands');
        if (!Array.isArray(commands) || !commands.some(command => command?.name === 'permissions' && command.source === 'extension'))
          throw new Error('Session permission command is unavailable');
        assertIdentity();
        await rpc.request('prompt', { message: `/permissions ${lease.permissionPreset} --session` });
      }
      failure = 'runtime-open';
      this.snapshotEpochs.set(worker, (this.snapshotEpochs.get(worker) ?? 0) + 1);
      await this.read(worker);
      assertIdentity();
      failure = 'history';
      await this.assertUpdateHistory(lease);
      if (worker.messages.length !== lease.messages.length) throw new Error('Runtime history restoration is unconfirmed');
      failure = 'model';
      if (lease.model && (worker.state?.model?.provider !== lease.model.provider || worker.state?.model?.id !== lease.model.id)
        || lease.thinkingLevel && worker.state?.thinkingLevel !== lease.thinkingLevel) throw new Error('Runtime model restoration is unconfirmed');
      failure = 'permission';
      const verifiedPermission = worker.permissionPreset;
      await this.verifyUpdatePermission(lease, replacement, initial);
      assertIdentity();
      failure = 'model';
      await this.modelReady(worker);
      assertIdentity();
      failure = 'permission';
      if (worker.permissionPreset !== verifiedPermission) throw new Error('Runtime permission changed after verification');
    } catch (error) {
      worker.state = lease.state;
      worker.modelUnavailable = error instanceof UnavailableModelError ? error.issue : unavailable;
      worker.messages = lease.messages; worker.leafId = lease.leafId;
      worker.models = lease.models; worker.stats = lease.stats; worker.launch = lease.launch;
      worker.permissionPreset = lease.permissionPreset === 'full-access' ? undefined : lease.permissionPreset;
      // stopTracked retains an unconfirmed cleanup; report the original failure.
      await this.suspend([worker]).catch(() => {});
      throw error instanceof RuntimeUpdateRestoreError ? error : new RuntimeUpdateRestoreError(failure, { cause: error });
    } finally {
      this.restoringUpdates.delete(worker);
      this.snapshotEpochs.set(worker, (this.snapshotEpochs.get(worker) ?? 0) + 1);
      worker.pendingModel = lease.pendingModel;
      worker.touched = lease.touched;
      worker.mutating = false;
      this.publish();
    }
    await this.hooks.pluginsReady?.(worker);
  }
  async suspend(workers: SessionRuntime[] = [...this.workers.values()]) {
    // Keep history and navigation identities, but expose no usable mixed-config transport.
    for (const worker of workers) {
      this.clearHookState(worker);
      worker.status = 'disconnected'; worker.busy = false; worker.runActive = false;
      this.invalidateBackground(worker);
      this.backgroundReads.delete(worker);
      worker.cron = undefined;
      worker.backgroundActive = false;
      worker.backgroundLanes = undefined;
      worker.failed = true;
      if (worker.state) worker.state = { ...worker.state, isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
      this.workers.set(worker.id, worker);
      this.hooks.dispose?.(worker);
      for (const id of worker.pendingUI.keys()) this.clearRequest(worker, id);
    }
    const stopped = await Promise.allSettled(workers.map(worker => this.stopTracked(worker)));
    this.publish();
    const failed = stopped.find(result => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
  }
  clearRequest(worker: SessionRuntime, id: string) {
    const request = worker.pendingUI.get(id);
    if (request && this.movedAccess.has(request)) {
      this.movedAccess.get(request)!('cancel');
      this.movedAccess.delete(request);
    }
    if (request) this.nativeUIOwners.delete(request);
    const confirmation = this.confirmations.get(id);
    if (confirmation?.worker === worker) { this.confirmations.delete(id); confirmation.resolve(false); }
    clearTimeout(worker.uiTimers.get(id));
    worker.uiTimers.delete(id); worker.pendingUI.delete(id);
  }
  confirm(worker: SessionRuntime, title: string, message: string, signal?: AbortSignal, projectTrust?: UIRequest['projectTrust'],
    native?: { id: string; localOnly: boolean; preformatted: boolean }): Promise<boolean> {
    if (signal?.aborted || this.workers.get(worker.id) !== worker) return Promise.resolve(false);
    const id = native?.id ?? randomUUID();
    if (worker.pendingUI.has(id)) return Promise.resolve(false);
    return new Promise(resolve => {
      const cancel = () => {
        this.clearRequest(worker, id);
        this.emit({ type: 'desktop_ui_expired', id, runtimeId: worker.id, runtimeRevision: ++worker.revision });
        this.publish();
      };
      this.confirmations.set(id, { worker, resolve: approved => { signal?.removeEventListener('abort', cancel); resolve(approved); } });
      const request: UIRequest = { type: 'extension_ui_request', method: 'confirm', id, runtimeId: worker.id, title, message, timeout: 120000,
        ...((!native || native.preformatted) && { messageStyle: 'preformatted' }),
        ...(projectTrust ? { projectTrust } : {}), ...(native?.localOnly && { desktopLocalOnly: true }) };
      worker.pendingUI.set(id, request);
      worker.uiTimers.set(id, setTimeout(cancel, 120000).unref());
      signal?.addEventListener('abort', cancel, { once: true });
      this.emit({ ...request, sessionId: worker.state?.sessionId, runtimeRevision: ++worker.revision });
      this.publish();
    });
  }
  async setMovedFullAccess(worker: SessionRuntime, recheck: () => Promise<void>) {
    // A global acknowledgement can suppress the native dialog. Require a fresh
    // local choice for this destination even when the native prompt is skipped.
    if ([...worker.pendingUI.values()].some(isFullAccessRisk)) throw new Error('Permission confirmation pending');
    const id = randomUUID(), request = movedAccessRequest(id, worker.id);
    const choice = await new Promise<'session' | 'remember' | 'cancel'>(resolve => {
      this.movedAccess.set(request, resolve);
      worker.pendingUI.set(id, request);
      worker.uiTimers.set(id, setTimeout(() => {
        this.clearRequest(worker, id);
        this.emit({ type: 'desktop_ui_expired', id, runtimeId: worker.id, runtimeRevision: ++worker.revision });
        this.publish();
      }, 120000).unref());
      this.emit({ ...request, sessionId: worker.state?.sessionId, runtimeRevision: ++worker.revision });
      this.publish();
    });
    if (choice === 'cancel') return 'cancel';
    await recheck();
    const result = await this.setPermissionPreset(worker, 'full-access', {
      recheck, sessionOnly: choice === 'session',
      consent: { signal: AbortSignal.timeout(125000), prompt: async () => choice },
    });
    if (result?.cancelled) return 'cancel';
    await recheck();
    if (choice === 'remember') {
      const summary = await worker.rpc.request('get_desktop_summary', {}, 3000);
      const trusted = summary?.status?.trusted;
      if (summary?.sessionId !== worker.state?.sessionId || typeof trusted !== 'boolean'
        || !await this.hooks.hasRememberedFullAccess?.(worker.cwd, trusted))
        throw new Error('Remembered Full Access could not be verified');
      await recheck();
    }
    return choice;
  }
  respondToRequest(worker: SessionRuntime, answer: Record<string, unknown>, local = false) {
    const id = String(answer.id);
    const request = worker.pendingUI.get(id);
    if (!request) throw new Error('This request has expired');
    const confirmation = this.confirmations.get(id);
    const moved = this.movedAccess.get(request);
    if (moved) {
      if (!local) throw new Error('Local permission confirmation required');
      this.movedAccess.delete(request);
      moved(answer.cancelled ? 'cancel' : answer.value === request.options![1] ? 'remember'
        : answer.value === request.options![0] ? 'session' : 'cancel');
    } else if (confirmation?.worker === worker) {
      this.confirmations.delete(id);
      confirmation.resolve(answer.confirmed === true && answer.cancelled !== true);
    } else {
      worker.rpc.respond(answer);
      if (isFullAccessRisk(request) && (answer.cancelled === true || answer.value === request.options?.[2]))
        worker.fullAccessCancellationRevision = (worker.fullAccessCancellationRevision ?? 0) + 1;
    }
    this.clearRequest(worker, id);
    worker.revision++;
    this.publish();
  }
  async setPermissionPreset(worker: SessionRuntime, preset: PermissionPreset, mobile?: {
    sessionOnly?: boolean;
    consent?: MobilePermissionInteraction;
    recheck(): Promise<void>;
  }) {
    const zh = this.hooks.language?.() === 'zh';
    if (this.mobilePermissionPrompts.has(worker) || [...worker.pendingUI.values()].some(isFullAccessRisk))
      throw new Error(zh ? '请先完成已有的权限风险确认，再重新发送。' : 'Resolve the existing permission acknowledgment before sending again.');
    const rpc = worker.rpc, sessionId = worker.state?.sessionId;
    const current = () => this.workers.get(worker.id) === worker && worker.rpc === rpc
      && worker.status === 'connected' && worker.state?.sessionId === sessionId;
    const cancellationRevision = worker.fullAccessCancellationRevision ?? 0;
    // Switching affects later approvals, including during an active turn.
    const { commands } = await rpc.request('get_commands');
    if (!Array.isArray(commands) || !commands.some((command: { name?: string; source?: string }) => command.name === 'permissions' && command.source === 'extension'))
      throw new Error('This Step Code runtime does not support permission switching');
    if (mobile) {
      await mobile.recheck();
      if (!current()) throw new Error('Permission target changed');
    }
    const lifetime = new AbortController();
    let cancelled = false, requestId: string | undefined;
    if (mobile && preset === 'full-access') {
      const consent = mobile.consent;
      this.mobilePermissionPrompts.set(worker, { rpc, sessionOnly: mobile.sessionOnly, receive: request => {
        if (request.id === requestId) return;
        const alreadyRequested = requestId !== undefined;
        requestId ??= request.id;
        // Keep the native request private to the transport that initiated this change.
        void (async () => {
          let choice = 'cancel';
          try {
            if (consent && !alreadyRequested) {
              choice = await consent.prompt(fullAccessTimeout(request.timeout), lifetime.signal);
              if (choice !== 'cancel') {
                await mobile.recheck();
                consent.signal.throwIfAborted();
              }
            }
          } catch { choice = 'cancel'; }
          if (mobile.sessionOnly && choice !== 'session') choice = 'cancel';
          if (choice === 'cancel') cancelled = true;
          if (current() && !lifetime.signal.aborted)
            rpc.respond({ id: request.id, value: choice === 'cancel' ? request.options!.at(-1) : request.options![choice === 'session' ? 0 : 1] });
        })().catch(() => {});
      } });
    }
    try {
      await rpc.request('prompt', { message: `/permissions ${preset}${mobile?.sessionOnly ? ' --session' : ''}` }, 125000);
      if (preset === 'full-access' && (cancelled || (worker.fullAccessCancellationRevision ?? 0) !== cancellationRevision))
        return { cancelled: true as const };
      if (!current() || worker.permissionPreset !== preset)
        throw new Error(zh ? '未启用所选权限。' : 'The selected permission tier was not enabled.');
    } finally {
      lifetime.abort();
      if (this.mobilePermissionPrompts.get(worker)?.rpc === rpc) this.mobilePermissionPrompts.delete(worker);
    }
  }
  async remove(worker: SessionRuntime) {
    const transport = worker.rpc;
    if (this.workers.get(worker.id) !== worker) return this.drainingTransports.get(transport)?.pending;
    // The previous writer stays reserved while it is absent from the worker list.
    const stop = this.stopTracked(worker, transport);
    this.clearHookState(worker);
    this.hooks.dispose?.(worker);
    this.workers.delete(worker.id);
    if (this.activeId === worker.id) this.activeId = undefined;
    for (const id of worker.pendingUI.keys()) this.clearRequest(worker, id);
    try { await stop; }
    catch (error) { this.retainFailedStop(worker, transport); throw error; }
    finally { this.publish(); }
  }
  private retainFailedStop(worker: SessionRuntime, transport: WorkerTransport) {
    // Retain cleanup ownership, never activity or a newer worker's identity.
    const current = this.workers.get(worker.id);
    if (current && current !== worker || worker.rpc !== transport) return;
    worker.status = 'disconnected'; worker.busy = false; worker.runActive = false; worker.failed = true;
    worker.cron = undefined; worker.backgroundActive = false; worker.backgroundLanes = undefined;
    if (worker.state) worker.state = { ...worker.state, isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
    this.workers.set(worker.id, worker);
  }
  async recycle(retain: (worker: SessionRuntime) => boolean = () => false) {
    const recyclable = (worker: SessionRuntime) => this.workers.get(worker.id) === worker &&
      !retain(worker) && !this.hooks.retain?.(worker) && !worker.remoteAttached && worker.id !== this.activeId && worker.status === 'connected' && !this.isBusy(worker) &&
      !hasBackgroundWork(worker) &&
      worker.launch?.goal?.status !== 'active' &&
      !hasScheduledCron(worker.cron) &&
      !worker.operations && !worker.mutating && !worker.pendingModel && !worker.queued && worker.messages.length > 0;
    const idle = [...this.workers.values()].filter(recyclable);
    const requestedLimit = this.hooks.idleLimit?.() ?? 2;
    const idleLimit = Number.isFinite(requestedLimit) ? Math.max(0, Math.min(4, Math.floor(requestedLimit))) : 2;
    idle.sort((a, b) => b.touched - a.touched);
    for (const [index, worker] of idle.entries()) {
      const due = () => index >= idleLimit || Date.now() - worker.touched > 5 * 60000;
      if (!recyclable(worker) || !due()) continue;
      // A read failure or a change while awaiting the reply does not release ownership.
      if (this.hooks.backgroundCommandsAvailable?.()
        && (!await this.canRecycleBackgroundCommands(worker) || !recyclable(worker) || !due())) continue;
      await this.remove(worker);
    }
  }
  async stopAll() {
    const workers = [...this.workers.values()];
    const transports = new Map(workers.map(worker => [worker.rpc, worker]));
    for (const [transport, { worker }] of this.drainingTransports) if (!transports.has(transport)) transports.set(transport, worker);
    const stopping = [...transports].map(([transport, worker]) => this.stopTracked(worker, transport));
    this.workers.clear(); this.activeId = undefined;
    for (const worker of workers) {
      this.clearHookState(worker);
      this.hooks.dispose?.(worker);
      for (const id of worker.pendingUI.keys()) this.clearRequest(worker, id);
    }
    const owners = [...transports];
    const stopped = await Promise.allSettled(stopping);
    stopped.forEach((result, index) => {
      if (result.status !== 'rejected') return;
      const [transport, worker] = owners[index];
      this.retainFailedStop(worker, transport);
    });
    const failed = stopped.find(result => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
    await this.hooks.stopResident?.();
  }
}
