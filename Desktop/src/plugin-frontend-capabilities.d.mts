export const FRONTEND_API_VERSION: 1;
export function localFrontendPermission(value: unknown): value is 'agent.follow' | 'agent.sessions' | 'frontend.channel';
export const FRONTEND_PERMISSIONS: readonly [
  'account.voices', 'account.models', 'account.usage',
  'model.text', 'model.asr', 'model.tts', 'model.image',
  'model.audio', 'model.music', 'model.transcription', 'model.realtime', 'model.audiochat',
  'agent.message', 'agent.task', 'agent.files', 'agent.context', 'agent.frontend',
  'agent.activity', 'frontend.open', 'appearance.background.apply', 'agent.follow', 'agent.sessions', 'frontend.channel',
];
export type FrontendPermission = typeof FRONTEND_PERMISSIONS[number];
export type StorageScope = 'plugin' | 'workspace' | 'account';
export type FrontendCapabilities = { version: 1; permissions: FrontendPermission[]; storage?: StorageScope[]; bindings?: true };
export function frontendPermission(value: unknown): value is FrontendPermission;
export function parseFrontendCapabilities(value: unknown): FrontendCapabilities | undefined;
export type FrontendError = 'UNAVAILABLE' | 'UNDECLARED' | 'INVALID_REQUEST' | 'STALE_CONTEXT'
  | 'DENIED' | 'REPLAY' | 'BUSY' | 'CANCELLED' | 'TIMEOUT' | 'PROVIDER_FAILED' | 'CONFLICT' | 'QUOTA' | 'INCOMPLETE';
export type FrontendReply<T = unknown> = { ok: true; value: T } | { ok: false; error: FrontendError };
export type FrontendRequest = {
  version: 1; id: string; permission: FrontendPermission; input: unknown;
};
export type FrontendProgressEvent = {
  id: string; status: 'confirming' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'invalidated';
  phase?: 'agent-started' | 'agent-tool' | 'agent-returned';
  error?: FrontendError;
};
export type FrontendInstruction = {
  id: string; status: 'open' | 'update' | 'request';
  fields: Record<string, string | number | boolean>;
};
export type ActivityState = 'idle' | 'thinking' | 'working' | 'waiting' | 'success' | 'error';
export type ActivitySnapshot = { state: ActivityState; connected: boolean;
  sessions?: { key: string; active: boolean; state: ActivityState }[] };
export type FrontendPeer = { id: string; entry: string; surface: string };
export type FrontendEvent = FrontendProgressEvent | FrontendInstruction
  | { id: string; status: 'snapshot'; snapshot: ActivitySnapshot }
  | { id: string; status: 'joined' | 'left'; peer: FrontendPeer }
  | { id: string; status: 'message'; peer: FrontendPeer; text: string }
  | { id: string; status: 'activity'; state: ActivityState }
  | { id: string; status: 'storage-changed'; scope: StorageScope; revision: string }
  | { id: string; status: 'bindings-changed' | 'permissions-changed' };
