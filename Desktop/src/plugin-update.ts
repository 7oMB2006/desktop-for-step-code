export interface PluginUpdateRequest { id: string; ref: string; candidate: string }
export interface PluginUpdateCompatibility {
  status: 'compatible' | 'needs-input' | 'unsupported';
  changes: { code: string; field?: string }[];
}
export const pluginUpdateSessionReasons = [
  'cleanup-unconfirmed', 'ownership-unknown', 'plugin-starting', 'remote-attached', 'external',
  'shared-runtime-busy', 'target-runtime-busy', 'runtime-state-unknown', 'history-unavailable', 'release-unsupported',
  'pending-approval', 'queued-input', 'remote-input-pending', 'remote-task-active', 'remote-unavailable',
  'background-commands-running',
] as const;
export type PluginUpdateSessionReason = typeof pluginUpdateSessionReasons[number];
export const pluginUpdateRestorationFailures = [
  'release-unconfirmed', 'runtime-open', 'session-identity', 'history', 'model', 'permission', 'unconfirmed',
] as const;
export type PluginUpdateRestorationFailure = typeof pluginUpdateRestorationFailures[number];
export interface PluginUpdateSession {
  runtimeId: string; sessionId?: string; name: string;
  status: 'idle' | 'busy' | 'unknown';
  reason?: PluginUpdateSessionReason;
  remotePause?: true;
}
export interface PluginUpdatePreflight extends PluginUpdateCompatibility {
  token: string; pluginId: string; version: string;
  readiness: 'ready' | 'needs-release' | 'blocked';
  frontendRunning?: true;
  canClearStorage?: true;
  canWaitForIdle?: true;
  sessions: PluginUpdateSession[];
  blockers: string[];
}
export interface PluginUpdateOperation {
  id: string; pluginId: string; version: string;
  phase: 'waiting' | 'cancelled' | 'releasing' | 'applying' | 'restoring' | 'done' | 'attention';
  installation: 'unchanged' | 'committed' | 'unknown';
  sessions: (PluginUpdateSession & { restoration: 'pending' | 'restored' | 'reconnected' | 'failed' | 'unknown' | 'untouched';
    restorationFailure?: PluginUpdateRestorationFailure;
    remote?: 'paused' | 'restored' | 'not-restored' })[];
  warnings: string[];
  frontendStopped?: true;
  clearStorage?: true;
  error?: string;
}
export const pluginUpdateSessionRecovered = (item: { restoration: unknown }) =>
  item.restoration === 'restored' || item.restoration === 'reconnected';
export const pluginRemovalInProgress = (operation?: PluginUpdateOperation) =>
  operation?.phase === 'waiting' || operation?.phase === 'releasing'
  || operation?.phase === 'applying' || operation?.phase === 'restoring';
export interface PluginUpdateBridge {
  pluginUpdatePreflight(input: PluginUpdateRequest): Promise<PluginUpdatePreflight>;
  pluginUpdateApply(input: { token: string; release: boolean; closeFrontend?: true }): Promise<PluginUpdateOperation>;
  pluginUpdateOperation(input: { pluginId: string }): Promise<PluginUpdateOperation | null>;
}
export interface PluginRemovalRequest { id: string; ref: string }
export interface PluginRemovalBridge {
  pluginRemovalPreflight(input: PluginRemovalRequest): Promise<PluginUpdatePreflight>;
  pluginRemovalApply(input: { token: string; release: boolean; closeFrontend?: true; clearStorage?: true }): Promise<PluginUpdateOperation>;
  pluginRemovalOperation(input: { pluginId: string }): Promise<PluginUpdateOperation | null>;
  pluginRemovalWait(input: { token: string; clearStorage?: true }): Promise<PluginUpdateOperation>;
  pluginRemovalCancelWait(input: { token: string }): Promise<PluginUpdateOperation>;
}
