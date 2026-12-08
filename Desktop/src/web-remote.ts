import type { Model, PermissionPreset, SummaryPlan, SummaryTask } from './contracts';
import type { TurnChanges } from './turn-changes';
import type { ArtifactKind } from './turn-artifacts';

export interface WebRemoteNetwork {
  id: string;
  name: string;
  profileName: string;
  category: 'Private' | 'Public';
  address: string;
  prefixLength: number;
  signature: string;
}
export interface WebRemoteCertificate {
  fingerprint: string;
  validUntil: string;
}
export interface WebRemoteProject { workspace: string; name: string; canCreate?: true }
export interface WebRemoteCatalog {
  projects: { id: string; name: string; canCreate?: true; independent?: true }[];
  sessions: { id: string; projectId: string; name: string; modified?: string }[];
  truncated: boolean;
}
export type WebRemoteToolKind = 'read' | 'write' | 'edit' | 'command' | 'search' | 'folder' | 'web' | 'other';
export type WebRemoteTool = { kind: WebRemoteToolKind; state: 'running' | 'done' | 'failed' | 'unknown' };
export type WebRemoteMessagePart = { type: 'text'; text: string } | { type: 'tools'; items: WebRemoteTool[] };
export type WebRemoteQuote = { role: 'user' | 'assistant'; text: string; annotation?: string };
export type WebRemoteAsset = { id: string; name: string };
export type WebRemoteImage = WebRemoteAsset & { reference?: string };
export type WebRemoteOutput = { kind: ArtifactKind; label: string; file?: WebRemoteAsset; desktopOnly?: true };
export type WebRemoteImageData = { mime: string; data: string };
export const WEB_REMOTE_IMAGES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'] as const;
export const WEB_REMOTE_IMAGE_BYTES = 4 * 1024 * 1024;
export const WEB_REMOTE_OUTPUT_BYTES = 16 * 1024 * 1024;
export interface WebRemoteMessage {
  position: number;
  role: 'user' | 'assistant';
  text: string;
  truncated: boolean;
  timestamp?: number;
  parts?: WebRemoteMessagePart[];
  quotes?: WebRemoteQuote[];
  images?: WebRemoteImage[];
  outputs?: WebRemoteOutput[];
}
export interface WebRemoteTranscript {
  messages: WebRemoteMessage[];
  older?: string;
  sendReady?: boolean;
}
export type WebRemoteModelChoice = Pick<Model, 'provider' | 'id'> & { thinkingLevel?: string };
export interface WebRemoteModelOptions {
  models: Model[];
  current?: WebRemoteModelChoice;
}
export interface WebRemoteMobileCompose {
  permission: PermissionPreset;
  expectedPlan: boolean;
  model?: WebRemoteModelChoice;
  mode?: 'plan' | 'goal';
  ultracode?: true;
  review?: true;
  quotes?: WebRemoteQuote[];
}
export interface WebRemoteMobileState {
  ready: boolean;
  running: boolean;
  plan: boolean;
  permission?: PermissionPreset;
  permissionReady?: true;
  model?: WebRemoteModelChoice;
}
export interface WebRemoteMobileLive extends WebRemoteMobileState {
  transcript?: WebRemoteTranscript;
  controls?: WebRemoteControls;
}
export type WebRemoteAgentStatus = 'queued' | 'running' | 'completed' | 'failed' | 'aborted' | 'skipped' | 'cached' | 'unknown';
export interface WebRemoteAgentGroup {
  kind: 'subagent' | 'workflow';
  counts: Partial<Record<WebRemoteAgentStatus, number>>;
}
export interface WebRemoteTasks {
  plan?: string;
  tasks: SummaryTask[];
  history: SummaryPlan[];
  truncated: boolean;
  outcome: 'running' | 'completed' | 'unknown';
  agents?: WebRemoteAgentGroup[];
}
export interface WebRemoteInspector {
  tasks: WebRemoteTasks | null;
  changes: TurnChanges | null;
}
export type WebRemoteActivityStatus = 'running' | 'waiting' | 'failed' | 'interrupted';
export interface WebRemoteActivity { sessions: { id: string; status: WebRemoteActivityStatus }[] }
export interface WebRemotePermissionPrompt { token: string; remainingMs: number }
export type WebRemotePermissionChoice = 'session' | 'remember' | 'cancel';
export interface WebRemotePermissionAnswer {
  id: string;
  token?: string;
  choice: WebRemotePermissionChoice;
}
export interface WebRemotePermissionResult {
  status: 'pending' | 'applied' | 'cancelled' | 'not-ready';
  confirmation?: WebRemotePermissionPrompt;
}
export type WebRemoteSendStatus = 'pending' | 'accepted' | 'not-ready' | 'model-unavailable' | 'cancelled' | 'unknown';
export interface WebRemoteSendReceipt {
  status: WebRemoteSendStatus;
  session?: WebRemoteCatalog['sessions'][number];
  confirmation?: WebRemotePermissionPrompt;
}
export interface WebRemoteDecision {
  id: string;
  kind: 'permission' | 'question-permission' | 'question' | 'plan' | 'plan-feedback';
  title: string;
  text: string;
  options: string[];
  form?: { text: string; options: string[]; custom: boolean }[];
}
export interface WebRemoteControls {
  decisions: WebRemoteDecision[];
  localOnly: boolean;
  stop?: string;
}
export function isWebRemoteActivityStatus(value: unknown): value is WebRemoteActivityStatus {
  return value === 'running' || value === 'waiting' || value === 'failed' || value === 'interrupted';
}
export interface WebRemoteSnapshot {
  revision: number;
  status: 'off' | 'starting' | 'listening';
  networks: WebRemoteNetwork[];
  network?: WebRemoteNetwork;
  certificate?: WebRemoteCertificate;
  androidOnly?: true;
  url?: string;
  pairing?: { code: string; expiresAt: number; client?: 'android' };
  candidates: { id: string; name: string; address: string; expiresAt: number; approved?: true; client?: 'android'; workbench?: true;
    workspaceAccess?: true; scheduleGrantAvailable?: true }[];
  devices: { id: string; name: string; address: string; workspaces: string[]; expiresAt: number; workspaceAccess?: true;
    canSend?: true; canControl?: true; canAutoApprove?: true; canSchedule?: true }[];
  projects: WebRemoteProject[];
  error?: 'network-unavailable' | 'network-changed' | 'certificate-expired';
}
export type WebRemoteAction =
  | { type: 'chooseCertificate' | 'stop' }
  | { type: 'armPairing'; client?: 'android' }
  | { type: 'start'; networkId: string; networkSignature: string; client?: 'android' }
  | { type: 'approve'; candidateId: string; workspaces: string[]; tlsReviewed: true; canSend?: boolean; canControl?: boolean; canAutoApprove?: boolean; canSchedule?: boolean }
  | { type: 'approveAndroidWorkspace' | 'approveBrowserWorkspace'; candidateId: string }
  | { type: 'reject'; candidateId: string }
  | { type: 'revoke'; deviceId: string };
export interface WebRemoteBridge {
  webRemoteState(): Promise<WebRemoteSnapshot>;
  webRemoteAction(action: WebRemoteAction): Promise<WebRemoteSnapshot>;
}

export function parseWebRemoteAction(value: unknown): WebRemoteAction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('web-remote:invalid-input');
  const input = value as Record<string, unknown>;
  const keys: Record<string, string[]> = {
    chooseCertificate: ['type'], stop: ['type'], armPairing: ['type', 'client'],
    start: ['type', 'networkId', 'networkSignature', 'client'], approve: ['type', 'candidateId', 'workspaces', 'tlsReviewed', 'canSend', 'canControl', 'canAutoApprove', 'canSchedule'],
    approveAndroidWorkspace: ['type', 'candidateId'], approveBrowserWorkspace: ['type', 'candidateId'],
    reject: ['type', 'candidateId'], revoke: ['type', 'deviceId'],
  };
  if (typeof input.type !== 'string' || !Object.hasOwn(keys, input.type)
    || Object.keys(input).some(key => !keys[input.type as string].includes(key)))
    throw new Error('web-remote:invalid-input');
  for (const key of ['networkId', 'candidateId', 'deviceId']) {
    if (keys[input.type].includes(key) && (typeof input[key] !== 'string' || !input[key] || input[key].length > 160))
      throw new Error('web-remote:invalid-input');
  }
  if (input.type === 'start' && (typeof input.networkSignature !== 'string'
    || !input.networkSignature || input.networkSignature.length > 1024))
    throw new Error('web-remote:invalid-input');
  if ((input.type === 'start' || input.type === 'armPairing') && input.client !== undefined && input.client !== 'android')
    throw new Error('web-remote:invalid-input');
  if (input.type === 'approve' && (input.tlsReviewed !== true || !Array.isArray(input.workspaces)
    || (input.canSend !== undefined && typeof input.canSend !== 'boolean')
    || (input.canControl !== undefined && typeof input.canControl !== 'boolean')
    || (input.canAutoApprove !== undefined && typeof input.canAutoApprove !== 'boolean')
    || (input.canSchedule !== undefined && typeof input.canSchedule !== 'boolean')
    || (input.canAutoApprove === true && input.canSend !== true)
    || !input.workspaces.length || input.workspaces.length > 20
    || input.workspaces.some(root => typeof root !== 'string' || !root || root.length > 4096)
    || new Set(input.workspaces).size !== input.workspaces.length))
    throw new Error('web-remote:invalid-input');
  return value as WebRemoteAction;
}
