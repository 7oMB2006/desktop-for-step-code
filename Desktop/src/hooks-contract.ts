import type { HookRuntimeDeclaration } from './hook-runtime-contract';

export const hookCategories = ['read', 'write', 'edit', 'command', 'search', 'other'] as const;
export const hookPhases = ['announced', 'updated', 'ended'] as const;
export const hookOutcomes = ['not_executed', 'reported_error', 'returned', 'unknown'] as const;

export type HookCategory = typeof hookCategories[number];
export type HookPhase = typeof hookPhases[number];
export type HookOutcome = typeof hookOutcomes[number];
export type HookPluginActionId = `plugin:${string}/${string}`;
export type HookView = 'progress';

export type HookRule =
  | { id: string; on: 'task.completed'; match: Record<string, never>;
      action: { id: 'local.notify'; params: { preset: 'task-finished' } } }
  | { id: string; on: 'tool.progress'; match: { category?: HookCategory; phase?: HookPhase };
      action: { id: HookPluginActionId; params: Record<string, never> } };

export interface HookFile {
  schemaVersion: 1;
  hooksApiVersion: 1;
  actions?: { id: string; kind: 'status-card'; view: HookView }[];
  rules: HookRule[];
  runtime?: HookRuntimeDeclaration;
}

export type HookEventType = HookRule['on'];
export type HookSource = 'user' | 'project' | 'plugin';
export type HookNotificationResult = 'requested' | 'suppressed' | 'unsupported' | 'failed' | 'deduplicated';
export type HookExecutionResult = HookNotificationResult | 'updated' | 'expired';
export interface HookProject { ref: string; label: string; trusted: boolean }
export interface HookInstallation {
  ref: string;
  id: string;
  instance: string;
  fingerprint: string;
  name?: string;
  file: HookFile;
  modules?: Map<string, Uint8Array>;
}

export interface HookRuleView {
  key: string;
  source: HookSource;
  projectRef: string;
  rule: HookRule;
  revision: string;
  approvalRevision?: string;
  enabled: boolean;
  available: boolean;
}
export interface HookActionOption {
  id: HookPluginActionId;
  label: string;
  pluginId: string;
  view: HookView;
}
export interface HookReceipt {
  at: number;
  eventId: string;
  event: HookEventType;
  source: HookSource;
  projectRef: string;
  ruleId: string;
  revision: string;
  actionId: HookRule['action']['id'];
  status: HookExecutionResult;
  durationMs: number;
}
export interface HookSettings {
  projects: HookProject[];
  rules: HookRuleView[];
  actions: HookActionOption[];
  history: HookReceipt[];
}
export interface HookPluginSettings extends HookSettings { ref: string }
export interface HookProjectPreview { projectRef: string; revision: string; rules: HookRule[] }
export interface HookUserSave { projectRef: string; rule: HookRule; revision?: string }
export interface HookEnable { key: string; revision: string; approvalRevision?: string; enabled: boolean }
export interface HookPluginEnable { ref: string; projectRef: string; ruleId: string; revision: string; enabled: boolean }
export interface HookProgressRow {
  at: number;
  sessionRef: string;
  runRef: string;
  toolRef: string;
  category: HookCategory;
  phase: HookPhase;
  outcome?: HookOutcome;
}
export interface HookProgress { rows: HookProgressRow[]; partial: boolean }

export type HookEvent = {
  v: 1;
  at: number;
  eventId: string;
  projectRef: string;
  sessionRef: string;
  runRef: string;
  seq: number;
} & (
  | { type: 'task.completed'; payload: Record<string, never> }
  | { type: 'tool.progress'; payload: Pick<HookProgressRow, 'toolRef' | 'category' | 'phase' | 'outcome'> }
);

export interface HooksBridge {
  hookSettings(): Promise<HookSettings>;
  hookSaveUser(input: HookUserSave): Promise<HookSettings>;
  hookPreviewProject(projectRef: string): Promise<HookProjectPreview>;
  hookImportProject(projectRef: string, revision: string): Promise<HookSettings>;
  hookSetEnabled(input: HookEnable): Promise<HookSettings>;
  hookPluginSettings(ref: string): Promise<HookPluginSettings>;
  hookSetPluginEnabled(input: HookPluginEnable): Promise<HookPluginSettings>;
  hookProgress(ref: string, view: HookView, projectRef: string): Promise<HookProgress>;
}
