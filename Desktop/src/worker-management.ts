export const workerPresets = ['Codex', 'Claude Code', 'Orca', 'Hermes', 'OpenClaw', 'custom'] as const;
export const workerBuiltins = ['default', 'explorer', 'reviewer', 'validator'] as const;
export type WorkerBuiltin = typeof workerBuiltins[number];
export type WorkerPreset = typeof workerPresets[number];
export const workerColors = ['#3679cf', '#168578', '#9955bd', '#ba5c25', '#b54266'] as const;
export type WorkerAppearance = {
  name: string; color: typeof workerColors[number]; border: 'solid' | 'dashed' | 'stripe';
  avatar?: string; // 32 x 32 RGBA, not a URL or an encoded document.
};
export type WorkerIdentitySnapshot = WorkerAppearance & { preset: WorkerPreset };
export type WorkerScope = 'task' | 'session' | 'persistent';
export const directoryModes = ['read', 'isolated', 'direct'] as const;
export type DirectoryMode = typeof directoryModes[number];
export interface WorkerAccess {
  id: string; key: string; cwd: string; reason: string;
  mode?: DirectoryMode;
  state: 'pending' | 'rejected' | 'revoked' | WorkerScope;
  check?: string;
}
export interface WorkerProposal {
  id: string; key: string; name: string; instructions: string; revision: string;
  state: 'pending' | 'approved' | 'rejected';
}
export interface WorkerAuthorizationRef { id: string; revision: string; authorizationRevision: string }
export interface WorkerTemplate {
  id: string; revision: string; name: string; instructions: string; affected: WorkerAuthorizationRef[];
}
export type WorkerProjectAuthorization = { path: string; alias: string; isolated?: boolean; repairs?: boolean };
export type WorkerProjectAccess = 'read' | 'isolated' | 'repair';
export type SessionGrant = {
  projects: string[]; sessions: string[]; send: boolean; history: boolean; results: boolean; native: boolean; control: boolean;
  attachments?: true;
};
export type WorkerAuthorization = {
  existing?: SessionGrant;
  model: string; routes?: string[]; poolDefault?: string; builtins?: WorkerBuiltin[];
  customTemplates?: string[]; templateRevisions?: Record<string, string>; disabledProposals?: string[];
  projects: WorkerProjectAuthorization[]; requestLimit?: number; dailyLimit?: number;
};
export const workerProjectLimit = 128;
export const workerCreationLimit = 16;
export interface WorkerCleanup { days: number; caller: boolean }
export interface CleanupSchedule { trashAt: number; purgeAt?: number; requested: boolean }
export interface WorkerInventoryFilter { caller?: string; trash?: boolean }
export type WorkerPolicy = { preset: import('./contracts').PermissionPreset; reviewer: 'local' | 'caller' };
export type WorkerLocation = { workspace: 'direct' | 'isolated' | 'caller'; readOnly: boolean };
export type ExecutionSettings = WorkerLocation & WorkerPolicy & { createProjects: boolean };
export function projectAccessFor({ workspace, readOnly }: WorkerLocation): WorkerProjectAccess {
  return workspace === 'direct' ? 'read' : readOnly ? 'isolated' : 'repair';
}
export function repairDescriptions(zh: boolean, reviewer: string) {
  return {
    ask: zh ? `每次修复交给${reviewer}审批` : `Each repair is reviewed by ${reviewer}`,
    'approve-for-me': zh ? `常规小改动自动写入，其余交给${reviewer}审批` : `Small routine edits run automatically; ${reviewer} reviews the rest`,
    'full-access': zh ? '授权范围内修复免审，不增加工具权限' : 'No review for authorized repairs. No extra tools',
  };
}
export type SessionPolicy = WorkerPolicy & { version: string };
export const workerPermissionNames = {
  ask: ['请求批准', 'Ask'], 'approve-for-me': ['代我批准', 'Approve for Me'], 'full-access': ['完全访问', 'Full Access'],
};
export function validWorkerPolicy(value: unknown): value is WorkerPolicy {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2) return false;
  const { preset, reviewer } = value as WorkerPolicy;
  return typeof preset === 'string' && Object.hasOwn(workerPermissionNames, preset)
    && (reviewer === 'caller' || reviewer === 'local');
}
export type WorkerAction =
  | { type: 'daily-notice'; taskId: string; attemptId: string; binding: string; dismissed: boolean }
  | { type: 'worker-policy'; taskId: string; attemptId: string; version: string; policy: WorkerPolicy; binding: string }
  | { type: 'retention-trust'; id: string; revision: string; binding: string; publicKey: string }
  | { type: 'convert'; binding: string; taskId: string; attemptId: string; generation: string; selected: string[] }
  | { type: 'appearance'; id: string; revision: string; binding: string; appearance: WorkerAppearance }
  | { type: 'clear-timeline'; taskId: string; attemptId: string; viewAttempt: string; binding: string }
  | { type: 'edit'; taskId: string; attemptId: string; digest: string; approve: boolean }
  | { type: 'access'; id: string; request: string; decision: 'inspect' | 'reject' | 'revoke' }
  | { type: 'grant'; id: string; request: string; scope: WorkerScope; mode?: DirectoryMode; check: string }
  | { type: 'decide'; taskId: string; attemptId: string; request: 'retain' | 'recycle'; approve: boolean }
  | { type: 'summaries'; enabled: boolean }
  | { type: 'stop'; taskId: string; attemptId: string }
  | { type: 'takeover'; taskId: string; attemptId: string; stop: boolean }
  | { type: 'handback'; taskId: string; attemptId: string; generation: string; summary: string }
  | { type: 'private'; taskId: string; attemptId: string; generation: string; message: string }
  | { type: 'stop-private'; taskId: string; attemptId: string; generation: string }
  | { type: 'label'; taskId: string; attemptId: string; label: string }
  | { type: 'profile'; id: string; proposal: string; approve: boolean }
  | { type: 'enable' | 'disable' }
  | { type: 'revoke-other-bindings'; confirmation: string }
  | ({ type: 'authorization'; binding: string; manual?: true; execution?: ExecutionSettings } & WorkerAuthorizationRef & WorkerAuthorization)
  | ({ type: 'session-grant'; binding: string; existing?: SessionGrant; follow?: true } & WorkerAuthorizationRef)
  | ({ type: 'project-scope'; binding: string; mode: 'current' | 'trusted'; access: WorkerProjectAccess;
    paths: string[]; follow: boolean; execution?: ExecutionSettings } & WorkerAuthorizationRef)
  | { type: 'template'; binding: string; id?: string; revision?: string; name: string; instructions: string; affected?: WorkerAuthorizationRef[] }
  | ({ type: 'pair'; trustedAccess?: WorkerProjectAccess; cleanup?: WorkerCleanup; createProjects?: boolean; policy?: WorkerPolicy; name: string; preset: WorkerPreset; background: boolean; scratch?: boolean; onDemand?: boolean; expireReplies?: boolean; recordConversation?: boolean; binding: string } & Omit<WorkerAuthorization, 'disabledProposals'>)
  | { type: 'protect-reply'; taskId: string; attemptId: string }
  | { type: 'revoke' | 'rotate' | 'test'; id: string };
export interface WorkerManagementState {
  firstUse?: boolean;
  routes?: WorkerRoute[];
  templates?: WorkerTemplate[];
  enabled: boolean;
  expiryFailure?: boolean;
  summaries: boolean;
  available: boolean;
  channel?: 'plan' | 'api' | 'fixture';
  binding?: string;
  otherBindings?: string;
  projects: string[];
  command: string;
  entry: string;
  launchFallback?: boolean;
  clients: {
    execution?: ExecutionSettings;
    trustedAccess?: WorkerProjectAccess;
    follow?: boolean;
    existing?: SessionGrant;
    id: string; name: string; preset: WorkerPreset; model: string; connection: string;
    routes?: WorkerRoute[];
    routeIds?: string[];
    poolDefault?: string;
    revision: string; authorizationRevision?: string; appearance?: WorkerAppearance; policy?: WorkerPolicy;
    customTemplates?: string[];
    disabledProposals?: string[];
    createProjects?: boolean;
    retentionKey?: string;
    projects: { id: string; alias?: string; path: string; isolated: boolean; repairs?: boolean; directRepairs?: true; created?: boolean }[];
    listening: boolean; connected: boolean; dispatched: boolean; background: boolean;
    scratch: boolean;
    expireReplies: boolean;
    cleanup?: WorkerCleanup;
    recordConversation?: boolean;
    requestLimit?: number; remainingRequests?: number; builtins?: WorkerBuiltin[];
    dailyLimit?: number; dailyRemaining?: number;
    onDemand: boolean;
    directoryModes?: DirectoryMode[];
    requests: WorkerAccess[];
    proposals: WorkerProposal[];
  }[];
}
export type WorkerSource = 'daily' | 'external' | 'all';
export interface WorkerRow {
  dailyNotice?: 'shown' | 'dismissed';
  directRepair?: true;
  authorizationStale?: true;
  connectionId?: string;
  avatarKey?: string;
  title?: string;
  topic?: 'ci' | 'tests' | 'review' | 'build';
  policy?: SessionPolicy;
  localReviewOnly?: boolean;
  preset?: WorkerPreset;
  edit?: { digest: string; path: string; paths?: string[]; before: string; after: string;
    state: 'pending' | 'applying' | 'applied' | 'rejected' | 'stale' | 'unknown' };
  taskId: string; attemptId: string; createdAt: number; caller: string; worker: string;
  project: string; cwd: string; model: string; accepted: boolean;
  provider?: string; effort?: string; privateModel?: string;
  phase: 'running' | 'unconfirmed' | 'end_turn' | 'cancelled' | 'max_tokens';
  disposition?: 'hibernate' | 'archive' | 'retain' | 'recycle';
  decision?: 'approved' | 'rejected';
  retained?: boolean;
  release?: 'pending' | 'confirmed' | 'unknown';
  recycleAfter?: number;
  cleanup?: CleanupSchedule;
  purged?: boolean;
  stopping: boolean;
  label?: string;
  branch?: string;
  base?: string;
  control?: 'taking' | 'local' | 'returning' | 'returned' | 'frozen' | 'converting' | 'converted';
  nativePhase?: 'reserved' | 'active' | 'draining' | 'review' | 'unconfirmed';
  conversion?: { id: string; time: number; selected: string[]; publishing?: true };
  generation?: string;
}
export interface WorkerIndex {
  avatars?: Record<string, string>;
  accountBinding?: string;
  storageBinding?: string;
  enabled: boolean; summaries: boolean; rows: WorkerRow[];
  pendingProfiles?: number;
  pendingAccess?: number;
}
export type WorkerTimelineEvent = { seq: number; time: number; kind: 'request' | 'reply' | 'tool' | 'state'; text: string; identity?: WorkerIdentitySnapshot };
export type WorkerReading = Pick<WorkerDetail, 'attemptId' | 'history' | 'createdAt' | 'phase' | 'summary' | 'tools'
  | 'control' | 'stopping' | 'accepted' | 'release' | 'decision' | 'disposition' | 'evidence'>;
export interface WorkerTimelinePage {
  reading?: WorkerReading;
  taskId: string; attemptId: string; cursor: number; more: boolean;
  recorded: boolean; cleared: boolean; incomplete: boolean; recycled: boolean; events: WorkerTimelineEvent[];
}
export interface WorkerDetail extends WorkerRow {
  callerReview?: true;
  canClearTimeline?: boolean;
  history: { position: number; total: number; previous?: string; next?: string };
  patch?: string;
  patches?: { path: string; patch: string }[];
  resources: WorkerResource[];
  privateTurns?: { prompt: string; reply: string; phase: WorkerRow['phase'] }[];
  evidence?: WorkerEvidence;
  summary?: string; truncated: boolean;
  tools: { id: string; action: string; status: string }[];
}
export interface WorkerResource {
  id: string; kind: 'reply' | 'runtime' | 'workspace' | 'edit' | 'local' | 'handoff' | 'native';
  owner: 'desktop' | 'external'; taskId: string; attemptId: string;
  projectId?: string; directory?: { path: string; dev: string; ino: string };
  active: boolean; lastUsed: number; bytes?: number;
  accepted: boolean; expiry: 'never' | 'idle' | 'review-at'; reviewAt?: number;
  reason: 'external' | 'working' | 'unconfirmed' | 'retained' | 'review' | 'released' | 'recycled' | 'protected';
  action?: 'stop' | 'decide';
}
export interface WorkerCheck {
  path: string; sha256: string; command: `node --check --input-type=${'module' | 'commonjs'} -`;
  exitCode: 0 | 1; line?: number;
}
export type WorkerUsageGap = 'missing' | 'zero' | 'invalid' | 'ambiguous' | 'unsettled';
export interface WorkerEvidence {
  budget?: {
    contextWindow: number; maxTokens: number; source: 'catalog' | 'fallback' | 'mixed' | 'configured';
    forcedFinish?: 'requests' | 'tools' | 'time' | 'repetition';
    remainingRequests: number; lastOutputCap?: number; projected?: true;
  };
  limit?: 'requests' | 'tools' | 'context' | 'output' | 'timeout' | 'stream' | 'timeline';
  cases?: { path: string; sha256: string; casesSha256: string; engine: 'QuickJS/WASM'; total: number; failed: number[] }[];
  checks?: WorkerCheck[];
  requests: number;
  reported: number;
  usageGaps?: Partial<Record<WorkerUsageGap, number>>;
  inputTokens?: number;
  outputTokens?: number;
  reads: number;
  searches?: number;
  lists: number;
  failedTools: number;
  elapsedMs: number;
  access: 'restricted-read';
}
export type WorkerCheckoutReport = { checkedAt: number } & (
  | { state: 'binding' | 'git' | 'changed' }
  | { state: 'observed'; tracked: boolean; untracked: boolean; ignored: boolean;
    headChanged: boolean; beyondBase: boolean; sharedTip: boolean }
);
export interface WorkerUsage {
  history?: number;
  bytes: number; replies: number; privateBytes: number;
}
export interface WorkerInventory extends WorkerUsage {
  callers?: { id: string; name?: string; tasks: number; bytes: number }[];
  trashed?: number;
  scheduledBytes?: number;
  attempts: number; tasks: number; disconnected: number;
  next?: string;
  rows: {
    attemptId: string; taskId: string; caller: string; name?: string;
    connected: boolean; latest: boolean; lastUsed: number; bytes: number;
    recycleAfter?: number;
    cleanup?: CleanupSchedule;
    purged?: boolean;
    request?: 'recycle' | 'retain';
    mode: 'scratch' | 'direct' | 'isolated'; accepted: boolean;
    reason: 'unknown' | 'active' | 'recycled' | 'retained' | 'private' | 'review' | 'protected';
  }[];
}
export interface NativeReview {
  digest: string;
  ignored: number;
  changes: { path: string; after: string | null; before: string | null; patch: string; untracked: boolean }[];
}
export interface NativeReading {
  sideActive: boolean;
  compacting: boolean;
  runtimeId: string;
  sessionId: string;
  stats?: import('./contracts').SessionStats;
  revision: number;
  models: import('./contracts').Model[];
  selectedModel?: import('./contracts').Model;
  levels: string[];
  thinkingLevel?: string;
  permissionPreset?: import('./contracts').PermissionPreset;
  permissionSupported: boolean;
  configuring: boolean;
  instructionNames?: string[];
  queue: import('./contracts').PendingMessage[];
  queueError: boolean;
  model: string;
  busy: boolean;
  messages: import('./contracts').Message[];
  requests: import('./contracts').UIRequest[];
}
export type WorkerRoute = { id: string; model: string; provider: string; efforts: string[]; preferred?: boolean };
export type NativeRef = { binding: string; taskId: string; attemptId: string; generation: string };
export type PanelRequest =
  | { action: 'image'; sessionId: string; selection: import('./contracts').SessionImageSelection }
  | { action: 'context' | 'summary' | 'agents' }
  | { action: 'stopAgent'; laneId: string }
  | { action: 'diff'; base: string }
  | { action: 'patch'; base: string; path: string }
  | { action: 'menu'; kind: 'source' | 'base'; selected: string; x: number; y: number }
  | { action: 'file'; path: string }
  | { action: 'ask'; scopeId: string; requestId: string; question: string }
  | { action: 'cancel'; scopeId: string; requestId: string }
  | { action: 'clear'; scopeId: string };
export interface PanelValues {
  image: string | undefined;
  context: import('./contracts').Message[];
  summary: import('./contracts').SessionSummary;
  agents: import('./background-agents').BackgroundAgentSnapshot;
  diff: import('./contracts').RepositoryDiff;
  patch: import('./contracts').RepositoryFileDiff;
  menu: string | undefined;
  file: import('./contracts').FilePreviewData | undefined;
  ask: void; cancel: void; clear: void; stopAgent: void;
}
export type NativeOperation = { type: 'intervene' | 'takePrivate'; taskId: string; attemptId: string; binding: string; generation: string | null; stop: boolean }
  | NativeRef & (
  | { type: 'panel'; request: PanelRequest }
  | { type: 'start' | 'resume' | 'read' | 'stop' | 'drain' | 'review' }
  | { type: 'configure'; field: 'model' | 'permission' | 'effort'; value: string }
  | { type: 'browser'; open: boolean; view: string }
  | { type: 'terminal_list' | 'terminal_create' }
  | { type: 'terminal_write'; id: string; data: string }
  | { type: 'terminal_ack'; id: string; seq: number }
  | { type: 'terminal_resize'; id: string; cols: number; rows: number }
  | { type: 'terminal_close'; id: string }
  | { type: 'queue_steer_first' | 'queue_recover' }
  | { type: 'queue_edit' | 'queue_remove' | 'queue_steer'; id: string; version: number; text: string }
  | { type: 'prompt'; message: string; model: string; files: string[]; images: import('./contracts').Content[] }
  | { type: 'answer'; id: string; response: string | boolean | null }
  | { type: 'return'; digest: string; paths: string[]; summary: string }
);
export type NativeResult = { type: 'done' } | { type: 'read'; value: NativeReading } | { type: 'review'; value: NativeReview }
  | { type: 'panel'; value: PanelValues[keyof PanelValues] }
  | { type: 'active'; generation: string; model: string }
  | { type: 'private'; generation: string }
  | { type: 'terminals'; value: import('./contracts').TerminalSnapshot[] };
export interface WorkerBridge {
  onWorkerDrop?(owner: string, callback: (paths: string[]) => void): () => void;
  onWorkerBtw?(generation: string, callback: (event: import('./btw').BtwEvent) => void): () => void;
  workerLocalHistory(binding: string, taskId: string, attemptId: string, view: string): Promise<{
    turns: NonNullable<WorkerDetail['privateTurns']>; messages: import('./contracts').Message[];
  }>;
  onWorkerTerminal?(generation: string, callback: (event: import('./contracts').TerminalEvent) => void): () => void;
  workerNative(operation: NativeOperation): Promise<NativeResult>;
  onWorkerInvalidated?(callback: (task?: string) => void): () => void;
  workerInventory(binding: string, before?: string, filter?: WorkerInventoryFilter): Promise<WorkerInventory>;
  workerCheckout(taskId: string, attemptId: string): Promise<WorkerCheckoutReport>;
  workerIndex(version?: string): Promise<(WorkerIndex & { version: string }) | undefined>;
  workerDetail(taskId: string, attemptId: string, viewAttempt?: string): Promise<WorkerDetail>;
  workerTimeline(binding: string, taskId: string, attemptId: string, viewAttempt: string, cursor: number): Promise<WorkerTimelinePage>;
  workerState(): Promise<WorkerManagementState>;
  workerAction(action: WorkerAction): Promise<WorkerManagementState>;
}
