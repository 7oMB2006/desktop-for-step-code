import type { HookCategory, HookOutcome, HookPhase, HookProject } from './hooks-contract';

export type HookOrigin = 'local' | 'queue' | 'remote' | 'goal' | 'cron' | 'workflow' | 'subagent' | 'external';
export type HookIntervention = 'prompt.beforeSubmit' | 'tool.beforeExecute';
export type HookObservation =
  | 'session.opened' | 'session.closed'
  | 'run.started' | 'run.settled' | 'turn.started' | 'turn.finished'
  | 'context.compacted' | 'context.compactionFailed'
  | 'approval.requested' | 'approval.resolved' | 'tool.progress' | 'tool.finished'
  | 'subagent.started' | 'subagent.settled'
  | 'goal.settled' | 'cron.fired' | 'cron.settled' | 'workflow.nodeSettled' | 'workflow.settled';
export type HookRuntimeEventType = HookObservation | HookIntervention;
export type HookField = 'tool.name' | 'tool.projectPath';
export type HookScalar = string | number | boolean | null;
export type HookRecord = Record<string, HookScalar>;
export type HookActionKind = 'local.notify' | 'panel.publish' | 'artifact.emit' | 'command.runRecipe' | 'http.postProfile';

export interface HookRuntimeAction {
  id: string;
  kind: HookActionKind;
  fields: string[];
}
export interface HookRuntimeScope {
  id: string;
  on: HookRuntimeEventType;
  origins: HookOrigin[];
  match: { category?: HookCategory; phase?: HookPhase };
  fields: HookField[];
  amend: ('tool.projectPath')[];
  actions: HookRuntimeAction[];
}
export interface HookRuntimeHandler extends HookRuntimeScope {
  module: string;
}
export interface HookRuntimeDeclaration {
  apiVersion: 1;
  abi: 'wasm-json-v1';
  handlers: HookRuntimeHandler[];
}

export interface HookRuntimePayload {
  category?: HookCategory;
  phase?: HookPhase;
  outcome?: HookOutcome;
  toolRef?: string;
  toolName?: string;
  projectPath?: string;
  status?: string;
  kind?: string;
  elapsedMs?: number;
  turn?: number;
  stopped?: boolean;
  ref?: string;
}
export interface HookRuntimeEnvelope {
  v: 1;
  type: HookRuntimeEventType;
  at: number;
  eventId: string;
  projectRef: string;
  sessionRef: string;
  runRef?: string;
  parentRunRef?: string;
  origin: HookOrigin;
  unattended: boolean;
  seq: number;
  payload: HookRuntimePayload;
}
export interface HookRuntimeInput { event: HookRuntimeEnvelope; state: HookRecord }
export interface HookActionRequest { id: string; params: HookRecord }
export type HookPolicyDecision =
  | { kind: 'continue' }
  | { kind: 'block' | 'require-confirmation'; reason?: string }
  | { kind: 'amend'; changes: { path: string } };
export interface HookRuntimeOutput {
  decision?: HookPolicyDecision;
  actions?: HookActionRequest[];
  state?: HookRecord;
}

export type HookDeliveryStatus = 'ran' | 'blocked' | 'confirmation' | 'amended' | 'failed' | 'unsupported'
  | 'expired' | 'cancelled' | 'unavailable' | 'requested' | 'suppressed' | 'published' | 'emitted' | 'deduplicated';
export interface HookRuntimeRecord {
  at: number;
  eventId: string;
  type: HookRuntimeEventType;
  projectRef: string;
  origin?: HookOrigin;
  handlerId?: string;
  revision?: string;
  actionId?: string;
  status: HookDeliveryStatus;
  durationMs: number;
}
export interface HookRuntimeGrantView {
  key: string;
  projectRef: string;
  revision: string;
  protection: boolean;
  available: boolean;
  source: 'plugin' | 'local';
  name: string;
  scope: HookRuntimeScope;
  bindings?: Record<string, string>;
  script?: { path: string; sha256: string; interpreter: string; args: string[]; available?: boolean };
}
export interface HookRuntimeResourceView {
  id: string;
  projectRef: string;
  revision: string;
  name: string;
  kind: 'command.runRecipe' | 'http.postProfile';
  detail: string;
  fields?: string[];
  args?: string[];
}
export interface HookRuntimeSettings {
  supported: boolean;
  projects: HookProject[];
  grants: HookRuntimeGrantView[];
  resources: HookRuntimeResourceView[];
  history: HookRuntimeRecord[];
}
export interface HookRuntimePluginSettings extends HookRuntimeSettings {
  handlers: { scope: HookRuntimeScope; revision: string }[];
}
export interface HookRuntimeAuthorize {
  ref: string;
  projectRef: string;
  handlerId: string;
  revision: string;
  protection: boolean;
  bindings: Record<string, string>;
}
export interface HookLocalProposal {
  ticket: string;
  scope: HookRuntimeScope;
  script: NonNullable<HookRuntimeGrantView['script']>;
}
export interface HookLocalChoose {
  scope: HookRuntimeScope;
  args: string[];
}
export interface HookLocalAuthorize {
  ticket: string;
  projectRef: string;
  protection: boolean;
  bindings: Record<string, string>;
}
export type HookRuntimeResourceDraft =
  | { kind: 'command.runRecipe'; projectRef: string; name: string; args: string[] }
  | { kind: 'http.postProfile'; projectRef: string; name: string; url: string; fields: string[] };
export interface HookRuntimePanelEntry { id: string; at: number; handlerId: string; actionId: string; fields: HookRecord }

export interface HookRuntimeBridge {
  hookRuntimeSettings(): Promise<HookRuntimeSettings>;
  hookRuntimePluginSettings(ref: string): Promise<HookRuntimePluginSettings>;
  hookRuntimeAuthorize(input: HookRuntimeAuthorize): Promise<HookRuntimeSettings>;
  hookRuntimeDisable(key: string, revision: string): Promise<HookRuntimeSettings>;
  hookLocalChoose(input: HookLocalChoose): Promise<HookLocalProposal | null>;
  hookLocalAuthorize(input: HookLocalAuthorize): Promise<HookRuntimeSettings>;
  hookRuntimeAddResource(input: HookRuntimeResourceDraft): Promise<HookRuntimeSettings>;
  hookRuntimeRemoveResource(id: string, revision: string): Promise<HookRuntimeSettings>;
  hookRuntimePanel(ref: string, projectRef: string): Promise<HookRuntimePanelEntry[]>;
}
