import type { GitHubBridge } from './github-contract';
import type { GitLabBridge } from './gitlab-contract';
import type { WorkflowState } from './workflow-state';
import type { SessionImportBridge } from './session-import';
import type { SkillMigrationBridge } from './skill-migration';
import type { BtwBridge } from './btw';
import type { LaunchState } from './launch-state';
import type { BackgroundAgentClient } from './background-agents';
import type { ComposerOwner, WindowConversationBridge, WindowPresentation } from './window-conversation';
import type { RemoteBridge } from './remote';
import type { SshWorkspaceBridge } from './ssh-workspace';
import type { WebRemoteBridge } from './web-remote';
import type { ExternalConnectorBridge } from './external-connectors';
import type { WorkerBridge } from './worker-management';
import type { SpeechBridge } from './speech';
import type { WebSearchBridge } from './web-search';
import type { PluginRemovalBridge, PluginUpdateBridge } from './plugin-update';
import type { PluginReloadBridge } from './plugin-reload';
import type { HooksBridge } from './hooks-contract';
import type { HookRuntimeBridge } from './hook-runtime-contract';
import type { ProjectMemoryBridge } from './project-memory';
export interface Snapshot { windowPresentation?: WindowPresentation; windowPresentationRevision?: number }
export interface Message { desktopWorkflow?: WorkflowState; desktopToolPending?: boolean }
export interface Message { desktopImported?: boolean }
export type SessionSignature = { name: string; preset: import('./worker-management').WorkerPreset }
  & Partial<import('./worker-management').WorkerAppearance>;
export interface Message { desktopSender?: SessionSignature & { temporaryFiles?: string[] } }
export interface RuntimeSummary {
  sidebarSender?: Pick<SessionSignature, 'name' | 'preset' | 'avatar'> & { live: boolean };
  awaitingCallerInput?: boolean;
}
export interface Message { desktopInput?: { version: 1; text: string } }
export interface Message { skills?: { name: string; location: string; start: number; end: number; digest: string }[] }
export interface SessionImageSelection { id: string; index: number }
export interface Content { historical?: boolean; desktopImage?: SessionImageSelection }
export interface Snapshot { browserOwner?: string }
export interface Snapshot { suggestionRound?: number; suggestions?: { revision: number; next: boolean; draft: boolean } }
export interface Snapshot { startupWorkspaceIssue?: string }
export interface Snapshot { firstRun?: { required: boolean } }
export type RuntimeExecutionMode = 'legacy' | 'resident';
export interface RuntimeExecutionState {
  desired: RuntimeExecutionMode;
  active: RuntimeExecutionMode;
  available: boolean;
}
export interface Snapshot { runtimeExecution?: RuntimeExecutionState }
export interface NativeStepExtensionStatus { name: string; sha256: string; version?: string; market?: true }
export interface Snapshot { nativeStepExtension?: NativeStepExtensionStatus }
export interface RuntimeStartupTiming {
  processReadyMs: number;
  sessionRestoreMs: number;
  snapshotMs: number;
  modelRestoreMs: number;
  // Absent while native asynchronous host attachment has not settled.
  pluginAttachMs?: number;
  totalMs: number;
}
export interface Snapshot { runtimeStartupTiming?: RuntimeStartupTiming }
export interface StatusAccount { mode: 'plan' | 'api' | 'none' | 'unknown'; region?: 'cn' | 'global'; userId?: string }
export interface Snapshot { statusAccount?: StatusAccount }
export interface Snapshot { estimate?: import('./usage-estimates').SessionEstimate; quitReview?: import('./quit-confirmation').QuitReviewState }
export interface Session { id: string; path: string; cwd: string; workspacePath?: string; name?: string; automaticTitle?: string; firstMessage: string; created?: string; modified: string; messageCount: number; independent?: boolean }
export interface SessionReading { sessionId: string; version?: string; messages: Message[]; modelChanges?: ModelChange[] }
export interface SessionSelectionPreview { sessionId: string; model?: Pick<Model, 'id' | 'provider'>; modelName?: string; thinkingLevel?: string; thinkingServiceDefault?: boolean; permissionPreset?: PermissionPreset; contextUsage?: SessionStats['contextUsage']; unavailable?: boolean }
export type ColdSubmissionStatus = 'waiting' | 'submitting' | 'uncertain' | 'accepted' | 'cancelled' | 'restored' | 'discarded' | 'failed';
export type ColdSubmissionFailure = 'binding' | 'selection' | 'readiness' | 'admission' | 'full-access';
export interface ColdSubmissionUpdate { sessionId: string; status: ColdSubmissionStatus; reason?: ColdSubmissionFailure }
export interface SessionReadingUnavailable {
  sessionId: string;
  unavailable: 'source-limit' | 'response-limit' | 'node-limit' | 'future-format' | 'changed' | 'queue-timeout' | 'timeout' | 'unavailable'
    | 'attachment-format' | 'attachment-scope' | 'attachment-invalid' | 'attachment-missing' | 'attachment-corrupt' | 'attachment-limit';
}
export type SessionReadingResult = SessionReading | SessionReadingUnavailable | null;
export interface Model { id: string; provider: string; name: string; providerName?: string; reasoning?: boolean; thinkingLevels?: string[]; thinkingLevelMap?: Record<string, string | null>; thinkingServiceDefault?: boolean; catalogFallback?: boolean; input?: string[]; contextWindow?: number; maxTokens?: number; declaredInput?: string[]; declaredOutput?: string[]; metadataSource?: 'upstream' | 'manual' }
export interface Preferences { preferredModel?: Pick<Model, 'provider' | 'id' | 'name'> }
export interface Preferences { favoriteModels?: import('./model-favorites').ModelIdentity[] }
export interface Preferences { autoGenerateSessionTitles?: boolean; sessionTitleModel?: import('./model-favorites').ModelIdentity | null }
export interface Preferences extends Partial<import('./panel-preferences').PanelPreferences> {}
export interface Preferences { rightRail?: import('./right-rail-preferences').RightRailLayout }
export interface NotificationPreferences { approvalNotifications: boolean; completionNotifications: boolean; completionSound: boolean }
export interface Preferences extends Partial<NotificationPreferences> {}
export interface Preferences { sessionLabels?: import('./session-labels').SessionLabelState }
export interface Content { type: string; text?: string; thinking?: string; id?: string; name?: string; arguments?: unknown; data?: string; mimeType?: string }
export type ComposerFileAttachment = { kind: 'file'; id: string; name: string; size: number; source?: 'paste' };
export type PastedTextAttachment = ComposerFileAttachment & { source: 'paste' };
export type ComposerAttachment = { kind: 'image'; name: string; content: Content } | ComposerFileAttachment;
export interface PendingMessage { id: string; message: string; attachmentCount: number; version: number; sending?: boolean; steered?: boolean; retry?: 'unknown' | 'rejected' }
export interface Usage { input: number; output: number; cacheRead: number; cacheWrite: number; reasoning?: number; totalTokens?: number; cost?: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number } }
export interface SessionStats { toolCalls: number; assistantMessages: number; userMessages?: number; toolResults?: number; totalMessages?: number; cost?: number; tokens: Usage & { total: number }; contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null } }
export type PermissionPreset = 'ask' | 'approve-for-me' | 'full-access';
export interface ElapsedTiming { startedAt: number; endedAt?: number }
export interface MessageTiming { run: ElapsedTiming; thinking: Record<string, ElapsedTiming>; completed?: true }
export interface Message { role: string; content: string | Content[]; customType?: string; display?: boolean; timestamp?: number; desktopTiming?: MessageTiming; desktopSteered?: boolean; toolCallId?: string; toolName?: string; isError?: boolean; usage?: Usage; stopReason?: string; entryId?: string; provider?: string; model?: string; responseModel?: string; errorMessage?: string; summary?: string; command?: string; output?: string; excludeFromContext?: boolean; details?: { patch?: string; diff?: string; results?: unknown[]; [key: string]: unknown } }
export interface Message { incomplete?: 'no_visible_output' | 'missing_tool_call' }
export interface RuntimeState { desktopCompletionReview?: 1; isStreaming: boolean; isCompacting?: boolean; sessionId?: string; sessionName?: string; sessionFile?: string; model?: Model; thinkingLevel?: string; messageCount?: number; pendingMessageCount?: number }
export interface RuntimeState { desktopStartup?: import('./runtime-startup').RuntimeStartup }
export interface RuntimeState { desktopPromptUndo?: 1 }
export interface ModelAvailabilityIssue {
  model: Pick<Model, 'provider' | 'id' | 'name'>;
  reason: 'not-listed' | 'not-confirmed';
}
export interface RuntimeState { modelAvailabilityIssue?: ModelAvailabilityIssue | null }
export interface ModelSelection { model: Model; thinkingLevel?: string }
export type DraftModelUpdate = { draftId: string; state: Pick<RuntimeState, 'model' | 'thinkingLevel'> };
export interface ModelChange { id: string; userTimestamp: number; from: Pick<Model, 'id' | 'provider' | 'name'>; to: Pick<Model, 'id' | 'provider' | 'name'> }
export interface UIRequest { type: 'extension_ui_request'; id: string; runtimeId?: string; method: string; title?: string; message?: string; messageStyle?: 'preformatted'; notifyType?: 'info' | 'warning' | 'error'; options?: string[]; placeholder?: string; prefill?: string; timeout?: number; text?: string; projectTrust?: { cwd: string }; desktopLocalOnly?: true }
export type RuntimeEvent = { type: string; [key: string]: any };
export interface Preferences { interfaceSettings?: import('./interface-presets').InterfacePreferences; appearance?: import('./appearance').Appearance; theme: import('./theme').ThemePreference; accentColor?: string | null; language: 'zh' | 'en'; workspaces: string[]; workspace?: string; workspaceNames?: Record<string, string>; workspaceSessionRedirects?: Record<string, string>; archivedSessionIds?: string[]; sessionSort?: 'manual' | 'updated'; sessionOrder?: string[]; pinnedWorkspaces?: string[]; collapsedWorkspaces?: string[]; fileOpeningApps?: Record<string, string>; filePreviewWidth?: 'standard' | 'wide'; updateChannel?: UpdateChannel; autoCheckUpdates?: boolean }
export type BackgroundLaneSummary = { id: string; status: 'running' | 'settling' };
export type BackgroundLaneActivity = { status: 'known'; lanes: BackgroundLaneSummary[] } | { status: 'unavailable' };
export type GuardStopReason = 'single_turn_loop' | 'repeated_reasoning_no_progress' | 'repeated_tool_calls';
export interface Message { desktopGuardRequest?: { version: 1; source: 'local-guard-action' } }
export interface RuntimeSummary {
  runtimeId: string; sessionId: string; cwd: string; name?: string; automaticTitle?: string; firstMessage?: string;
  backgroundCount?: number; background?: BackgroundLaneActivity;
  guardStop?: { id: string; reason: GuardStopReason; toolIndex?: number; unconfirmed?: boolean; sideQuestionActive?: boolean };
  status: 'idle' | 'running' | 'waiting' | 'failed' | 'completed' | 'interrupted';
}
export interface Preferences { themeMotion?: boolean; themeBrightness?: number; stellarTaskMap?: boolean }
export interface Snapshot { themePacks?: import('./theme-packs').ThemePack[] }
export interface Snapshot { customBackground?: import('./custom-background').CustomBackgroundState }
export interface Snapshot { providerApplyFailed?: boolean; providerUpdate?: import('./runtime-tasks').ProviderUpdate }
export interface Snapshot { restartRemoteNotRestored?: boolean }
export interface ProjectTaskWorktree extends Pick<TaskWorkspaceInfo, 'path' | 'branch'> {
  sessionId: string;
  title?: string;
  session: 'available' | 'missing' | 'unknown';
  activity: 'running' | 'waiting' | 'idle' | 'not-open' | 'unknown';
  git: { state: 'ready'; dirty: boolean; uniqueCommits: number } | { state: 'unavailable' };
}
export interface TaskWorkspaceInfo { project: string; path: string; branch: string }
export interface Preferences {
  workspaceSourceFolders?: Record<string, import('./project-source-folders').ProjectSourceFolders>;
  workspaceSessionProjects?: Record<string, string | null>;
  workspaceSessionAcknowledgements?: Record<string, string>;
  workspaceSessionWorktrees?: Record<string, { project: string; path: string; identity: string }>;
}
export type DraftWorkspaceChoices = {
  branches: { name: string; sha: string }[];
  worktrees: { path: string; branch: string; identity: string }[];
};
export type DraftWorkspaceTarget = ({ kind: 'existing' } & DraftWorkspaceChoices['worktrees'][number])
  | ({ kind: 'base' } & DraftWorkspaceChoices['branches'][number]);
export interface Snapshot { draftTaskWorkspace?: boolean; draftWorkspaceTarget?: DraftWorkspaceTarget; taskWorkspace?: TaskWorkspaceInfo; projectPath?: string }
export interface Snapshot { residentPermissionPresets?: { sessionId: string; preset: PermissionPreset }[] }
export interface Snapshot { preferences: Preferences; status: string; providerSettingsPending?: boolean; draftId?: string; runtimeId?: string; runtimeRevision?: number; runtimes?: RuntimeSummary[]; unreadSessionIds?: string[]; requests?: UIRequest[]; state?: RuntimeState; modelSelection?: ModelSelection; modelChanges?: ModelChange[]; permissionPreset?: PermissionPreset; launch?: LaunchState; messages: Message[]; models: Model[]; sessions: Session[]; independent?: boolean; stats?: SessionStats; pendingMessages?: PendingMessage[] }
export interface Profile { id: string; title: string; description: string; credentialSource: string }
export interface AccountIdentity {
  userId: string; profile: 'step_plan' | 'step_plan_oversea';
  nickname?: string; avatarDataUrl?: string;
}
export interface Account { loggedIn: boolean; validity: string; profile?: string; account?: string; userId?: string;
  identity?: AccountIdentity;
  savedChannel?: { profile: string; revision: string; userId?: string };
  sessionStatus?: 'missing' | 'present' | 'needs-refresh' }
export interface McpServer { command?: string; args?: string[]; url?: string; cwd?: string; enabled?: boolean; configuredSecrets?: string[] }
export type SiteIssue = 'setup' | 'disabled' | 'configuration' | 'authorization' | 'unavailable' | 'invalid-response' | 'not-found' | 'preview';
export type SiteResult<T> = { ok: true; value: T } | { ok: false; issue: SiteIssue };
export interface StepSite {
  id: string; name: string; slug: string; liveUrl?: string; liveVersionId?: string; updatedAt?: number;
  state: 'published' | 'unpublished' | 'offline';
}
export interface StepSiteVersion { id: string; label: string; live: boolean; revoked: boolean; createdAt?: number }
export interface StepSiteDetail { site: StepSite; versions: StepSiteVersion[] }
export interface SitePreviewBounds { x: number; y: number; width: number; height: number }
export interface StepPagePreparation {
  status: 'missing' | 'preparing' | 'ready' | 'failed';
  installed: boolean; version?: string;
  error?: 'download' | 'integrity' | 'validation' | 'storage' | 'configuration';
}
export type ProviderApi = 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai';
export interface Settings { runtimeV030?: boolean }
export type CapabilitySource = 'upstream' | 'official' | 'catalog' | 'manual' | 'default';
export type CapabilitySources = Partial<Record<'contextWindow' | 'maxTokens' | 'vision' | 'thinking', CapabilitySource>>;
export interface Model { capabilitySources?: CapabilitySources; officialDocumentation?: { url: string; verifiedAt: string }; providerBilling?: import('./provider-presets').ProviderBilling; providerBrand?: import('./provider-presets').ProviderBrandId }
export interface NetworkConfig { mode: 'system' | 'direct' | 'manual'; proxyUrl: string }
export interface NetworkProbe { outcome: 'reachable' | 'timeout' | 'network'; status?: number; route: 'direct' | 'proxy' | 'unknown'; elapsedMs: number }
export interface Preferences { network?: NetworkConfig }
export interface Preferences { git?: import('./git-preferences').GitPreferences }
export interface DesktopBridge {
  ssh: SshWorkspaceBridge;
  networkSettings(): Promise<NetworkConfig>;
  saveNetwork(config: NetworkConfig): Promise<NetworkConfig>;
  testNetwork(url: string): Promise<NetworkProbe>;
}
export interface DesktopBridge extends HooksBridge, HookRuntimeBridge, ProjectMemoryBridge {}
export interface ProviderThinkingControl { source: 'upstream' | 'official' | 'catalog' | 'manual'; levels: string[]; mapping?: Record<string, string>; adaptive?: boolean; defaultLevel?: string }
export interface CatalogMetadata { provider: import('./provider-catalog').CatalogProvider; modelId: string; retrievedAt: string; stale: boolean; thinkingMapping?: Record<string, string> }
export interface ProviderModel { id: string; name: string; reasoning: boolean; vision: boolean; contextWindow: number; maxTokens: number; thinkingLevels?: string[]; thinkingControl?: ProviderThinkingControl; declaredThinkingLevels?: string[]; declaredThinkingSource?: 'upstream' | 'official' | 'catalog'; declaredInput?: string[]; declaredOutput?: string[]; capabilitySources?: CapabilitySources; officialDocumentation?: { url: string; verifiedAt: string }; catalogMetadata?: CatalogMetadata; metadataSource?: 'upstream' | 'manual' }
export interface DiscoveredProviderModel { id: string; name: string; reasoning?: boolean; vision?: boolean; contextWindow?: number; maxTokens?: number; thinkingLevels?: string[]; thinkingDefaultLevel?: string; thinkingMapping?: Record<string, string>; declaredInput?: string[]; declaredOutput?: string[]; capabilitySources?: CapabilitySources; officialDocumentation?: { url: string; verifiedAt: string }; catalogMetadata?: CatalogMetadata; catalogMatch?: 'exact' | 'none' | 'unavailable' }
export interface CustomProvider { id: string; name: string; baseUrl: string; api: ProviderApi; enabled: boolean; keyless: boolean; presetId?: string; catalogProvider?: import('./provider-catalog').CatalogSelection; models: ProviderModel[] }
export interface ProviderInfo extends CustomProvider { hasKey: boolean }
export interface ProviderDiagnostic {
  ok: boolean; outcome: 'reply' | 'authentication' | 'not-found' | 'rate-limit' | 'http-error' | 'invalid-response' | 'timeout' | 'cancelled' | 'network' | 'invalid-config';
  elapsedMs: number; status?: number; model: string; api: ProviderApi; endpoint: string;
}
export interface Settings { account: Account; profiles: Profile[]; mcp: Record<string, McpServer>; skills: { name: string; description: string; source: string }[]; providers?: ProviderInfo[] }
export interface CronJobData {
  id: string; cron: string; prompt: string; recurring: boolean; durable: boolean;
  createdAt: number; nextFireAt: number; autoExpireAt?: number; desktopPausedAt?: number;
  intervalHours?: number; runAt?: number; revision?: string;
}
export interface CronHost {
  runtimeId: string; workspace: string; name: string; trusted: boolean; busy: boolean;
  sessionId?: string; model?: string; permission?: PermissionPreset;
}
export interface CronAssociation { sessionId: string; source: 'created' | 'recovered' | 'native'; at: number }
export interface CronAutomaticRecovery { state: 'enabled' | 'blocked' | 'disabled'; expires?: number }
export interface CronHistoryEntry {
  id: string; sessionId: string; jobId?: string; createdAt?: number; at: number; updatedAt: number;
  state: 'triggered' | 'running' | 'waiting' | 'completed' | 'failed' | 'interrupted' | 'unknown'
    | 'recovered' | 'recovery_failed' | 'recovery_blocked';
  reason?: 'startup' | 'host-exit';
  reviewedAt?: number;
}
export interface CronTask extends CronJobData {
  key: string; workspace: string; runtimeId?: string; hostName?: string; association?: CronAssociation;
  automatic?: CronAutomaticRecovery; history?: CronHistoryEntry[];
  scheduling?: 'parked' | 'paused' | 'expired' | 'completed' | 'missed' | 'session-missing';
  recoverable?: boolean;
}
export interface CronRecoveryPreview {
  token: string; expires: number; workspace: string; sessionId: string; sessionName: string;
  jobs: { id: string; prompt: string; nextFireAt: number }[];
  model: Pick<Model, 'id' | 'provider' | 'name'>; account: string; permission: 'ask';
  unconfirmed?: boolean;
  automaticUnavailable?: 'project-history' | 'in-progress' | 'history-unavailable';
}
export interface CronOverview {
  tasks: CronTask[]; hosts: CronHost[]; issues: { workspace: string; reason: 'unavailable' | 'untrusted' }[];
  history?: { workspace: string; entries: CronHistoryEntry[] }[];
  sessionOwned?: boolean;
}
export interface CronCreateInput {
  runtimeId: string; cron: string; prompt: string; recurring: boolean; durable: boolean;
  expectedSessionId?: string; intervalHours?: number; runAt?: number;
}
export interface CronUpdateInput {
  runtimeId: string; jobId: string; expected: string; cron?: string; prompt?: string; paused?: boolean;
}
export interface PluginWindowSnapshot {
  plugin: import('./capabilities').CapabilityPlugin;
  preferences: Pick<Preferences, 'language' | 'theme' | 'accentColor' | 'appearance'>;
  themeAppearance?: {
    colors: ReturnType<typeof import('./theme').resolveTheme>;
    material?: import('./theme-material').ThemeMaterial;
  };
}
export interface DesktopBridge extends SessionImportBridge, SkillMigrationBridge, BtwBridge, BackgroundAgentClient, WindowConversationBridge,
  RemoteBridge, WebRemoteBridge, ExternalConnectorBridge, WorkerBridge, SpeechBridge, WebSearchBridge, PluginUpdateBridge, PluginRemovalBridge, PluginReloadBridge, GitHubBridge, GitLabBridge {
  modelServicesSettings(): Promise<import('./model-services').ModelServicesSettings>;
  promptSuggestion(owner: string, prefix: string, requestId: string, round?: number): Promise<string | undefined>;
  cancelPromptSuggestion(requestId: string): Promise<void>;
  dismissReplyPrediction(owner: string, round: number): Promise<void>;
  saveModelServices(input: import('./model-services').ModelServicesSave): Promise<import('./model-services').ModelServicesSettings>;
  pluginWindowOpen(input: { ref: string }): Promise<void>;
  pluginFrontend?(input: import('./capabilities').PluginFrontendAction): Promise<import('./capabilities').PluginFrontendInstance[]>;
  pluginWebuiOpen?(input: { ref: string; context: number }): Promise<PluginSidebarSnapshot>;
  pluginWebuiService?(input: import('./capabilities').PluginWebuiServiceAction): Promise<import('./capabilities').PluginWebuiServiceState>;
  onPluginFrontendsChanged?(callback: () => void): () => void;
  pluginSidebarList?(): Promise<PluginSidebarSnapshot>;
  pluginSidebarPermissions?(id: string, context: number): Promise<void>;
  pluginSidebarDismissHost?(id: string, context: number): Promise<void>;
  pluginSidebarLayout?(bounds: BrowserBounds | null, context: number): Promise<void>;
  onPluginSidebarChanged?(callback: (snapshot: PluginSidebarSnapshot) => void): () => void;
  pluginWindowState(): Promise<PluginWindowSnapshot>;
  pluginWindowConfigure(): Promise<void>;
  globalInstructions(): Promise<import('./global-instructions').GlobalInstructions>;
  instructionModules(): Promise<import('./instruction-modules').InstructionDocument>;
  saveInstructionModules(modules: import('./instruction-modules').InstructionModule[], revision: string): Promise<import('./instruction-modules').InstructionDocument>;
  sessionInstructions(target: import('./instruction-modules').InstructionTarget, update?: { ids: string[] | null; revision: string }): Promise<import('./instruction-modules').InstructionStatus>;
  saveGlobalInstructions(content: string, revision: string): Promise<import('./global-instructions').GlobalInstructions>;
  projectInstructions(owner: import('./project-instructions').ProjectInstructionsOwner): Promise<import('./project-instructions').ProjectInstructionsStatus>;
  finishFirstRun(outcome: 'completed' | 'skipped'): Promise<Snapshot>;
  nativeStepMarket: import('./native-step-market').NativeStepMarketBridge['nativeStepMarket'];
  capabilityCatalog(): Promise<import('./capabilities').CapabilityCatalog>;
  draftSkills(): Promise<import('./composer-commands').ComposerCommand[]>;
  capabilitySkillDetail(id: string): Promise<import('./capabilities').CapabilitySkillDetail>;
  capabilitySkillFile(id: string, fileId: string): Promise<import('./capabilities').CapabilitySkillText>;
  pluginDesktopCatalog(): Promise<import('./capabilities').CapabilityCatalog>;
  pluginDocument(input: { ref: string; path: string }): Promise<import('./capabilities').PluginDocument>;
  pluginConnectionState(input: { ref: string }): Promise<import('./capabilities').PluginConnection>;
  pluginConnectionChooseProfile(input: { ref: string }): Promise<import('./capabilities').PluginConnection | null>;
  pluginConnectionForgetProfile(input: { ref: string }): Promise<import('./capabilities').PluginConnection>;
  pluginRepositoryInfo(input: { ref: string; refresh: boolean }): Promise<import('./capabilities').PluginStarSnapshot>;
  pluginConfiguration(input: { ref: string }): Promise<import('./capabilities').PluginConfiguration>;
  pluginSaveConfiguration(input: import('./capabilities').PluginConfigurationInput): Promise<import('./capabilities').PluginConfiguration>;
  pluginHostSettings(input: { ref: string }): Promise<import('./capabilities').PluginHostSettings>;
  pluginPermissions(input: import('./plugin-permissions').PluginPermissionRequest): Promise<import('./plugin-permissions').PluginPermissionSnapshot>;
  pluginHostApprove(input: import('./capabilities').PluginHostApprovalInput): Promise<'approved' | 'declined'>;
  pluginSaveHostSettings(input: import('./capabilities').PluginHostSettingsInput): Promise<import('./capabilities').PluginHostSettings>;
  pluginChoosePath(input: { ref: string; field: string }): Promise<string | null>;
  themeScene(id: string): Promise<import('./theme-packs').StellarScene>;
  themePoster(id: string): Promise<string | undefined>;
  themeImage(id: string): Promise<import('./theme-packs').ThemeImage>;
  customBackgroundState(): Promise<import('./custom-background').CustomBackgroundState>;
  customBackgroundImage(revision: string): Promise<import('./theme-packs').ThemeImage>;
  customBackgroundImport(): Promise<import('./custom-background').CustomBackgroundState | null>;
  customBackgroundSave(input: { patch: Partial<import('./custom-background').BackgroundOptions>; pluginRevision?: string }): Promise<import('./custom-background').CustomBackgroundState>;
  customBackgroundRemove(): Promise<import('./custom-background').CustomBackgroundState>;
  pluginBackgroundImage?(revision: string): Promise<import('./theme-packs').ThemeImage>;
  pluginBackgroundFailed?(revision: string): Promise<boolean>;
  pluginBackgroundRestore?(revision: string): Promise<import('./custom-background').CustomBackgroundState>;
  pluginBackgroundVisible?(): Promise<boolean>;
  capabilityMutate(input: import('./capabilities').CapabilityMutation): Promise<import('./capabilities').CapabilityResult>;
  capabilityImportSkill(): Promise<import('./capabilities').CapabilityResult | null>;
  stepPageState(): Promise<StepPagePreparation>;
  prepareStepPage(): Promise<StepPagePreparation>;
  cronList(): Promise<CronOverview>;
  cronCreate(input: CronCreateInput): Promise<void>;
  cronDelete(runtimeId: string, jobId: string, expected?: string): Promise<void>;
  cronUpdate(input: CronUpdateInput): Promise<void>;
  cronOpenHost(runtimeId: string): Promise<Snapshot>;
  cronRecoveryPreview(key: string, sessionId: string): Promise<CronRecoveryPreview>;
  cronRecover(token: string, automatic?: boolean, acknowledgeUnconfirmed?: boolean): Promise<{ sessionId: string; runtimeId: string }>;
  cronDisableAutomatic(key: string): Promise<void>;
  readonly platform?: string;
  removeWorkspace(path: string): Promise<Snapshot>;
  relocateWorkspace(path: string): Promise<Snapshot | null>;
  moveSessionToProject(sessionId: string, destination: string): Promise<Snapshot>;
  appBuildInfo(): Promise<AppBuildInfo>;
  updateState(): Promise<AppUpdateState>;
  checkUpdates(): Promise<AppUpdateState>;
  openUpdate(action: 'release' | 'download'): Promise<void>;
  downloadUpdate(): Promise<void>;
  cancelUpdateDownload(): Promise<void>;
  installUpdate(): Promise<void>;
  onUpdateEvent(callback: (state: AppUpdateState) => void): () => void;
  fileOpen(target?: FileTarget, destination?: string, browserContext?: number): Promise<FileOpenResult | null>;
  fileOpenOptions(target: FileTarget): Promise<FileOpeningOptions>;
  onFilePreviewDrop?(callback: (event: FilePreviewDropEvent) => void): () => void;
  releaseFilePreviewDrops?(ids: string[]): Promise<void>;
  browserOpenLink(address: string, context?: number): Promise<BrowserSnapshot>;
  artifactFiles(runtimeId: string, paths: string[]): Promise<ArtifactFile[]>;
  conversationImage(runtimeId: string, sessionId: string, reference: string | SessionImageSelection): Promise<string | null>;
  artifactAction(runtimeId: string, path: string, action: 'open' | 'reveal' | 'copy'): Promise<void>;
  linkPreview(url: string): Promise<LinkPreview>;
  summary(runtimeId: string): Promise<SessionSummary>;
  workflows(runtimeId: string, sessionId: string): Promise<import('./workflow-catalog').WorkflowCatalog>;
  clm(runtimeId: string, entryId?: string): Promise<import('./clm').ClmSnapshot>;
  clmAction(runtimeId: string, sessionId: string, action: import('./clm').ClmAction, guidance?: string): Promise<void>;
  runtimeTasks(): Promise<import('./runtime-tasks').RuntimeTaskReport>;
  managedTaskAction(taskId: string, action: 'stop' | 'restart'): Promise<void>;
  runtimeTaskAction(target: import('./runtime-tasks').RuntimeTaskTarget, action: import('./runtime-tasks').RuntimeTaskAction): Promise<{ logs?: string }>;
  retryProviderSettings(): Promise<Snapshot>;
  rightPanelWidthMenu(selected: 'standard' | 'wide' | 'fullscreen', position: { x: number; y: number }): Promise<'standard' | 'wide' | 'fullscreen' | undefined>;
  browserList(): Promise<BrowserSnapshot>;
  browserCreate(address?: string, context?: number): Promise<BrowserSnapshot>;
  browserSelect(id: string, context?: number): Promise<BrowserSnapshot>;
  browserMove(id: string, targetId: string, after: boolean, context: number): Promise<BrowserSnapshot>;
  browserHandoff(id: string, context: number): Promise<BrowserSnapshot>;
  browserProfiles(): Promise<BrowserProfileSnapshot>;
  browserProfileOpen(profile: BrowserProfile, target: BrowserProfileTarget, context: number): Promise<BrowserSnapshot>;
  browserProfileClear(profile: BrowserProfile, domain: string): Promise<BrowserProfileSnapshot>;
  browserPreset(domain: string, mode: BrowserPresetMode | null, previous?: string): Promise<BrowserProfileSnapshot>;
  browserClose(id: string, context?: number): Promise<BrowserSnapshot>;
  browserAction(id: string, action: BrowserAction, address?: string, context?: number): Promise<BrowserSnapshot>;
  browserLayout(bounds: BrowserBounds | null, context?: number): Promise<void>;
  onBrowserEvent(callback: (event: BrowserEvent) => void): () => void;
  terminalList(runtimeId?: string): Promise<TerminalSnapshot[]>;
  terminalCreate(runtimeId: string): Promise<TerminalSnapshot>;
  terminalWrite(id: string, data: string): Promise<void>;
  terminalResize(id: string, cols: number, rows: number): Promise<void>;
  terminalAck(id: string, seq: number): Promise<void>;
  terminalClose(id: string): Promise<void>;
  terminalPasteText(): Promise<string>;
  onTerminalEvent(callback: (event: TerminalEvent) => void): () => void;
  reviewMenu(runtimeId: string | undefined, kind: 'source' | 'base', selected: string, position: { x: number; y: number }): Promise<string | undefined>;
  repositoryStatus(scope: import('./git-workbench-scope').GitWorkbenchScope): Promise<RepositoryWorkbenchStatus>;
  repositoryUntrackedChildren(scope: import('./git-workbench-scope').GitWorkbenchScope, path: string, offset: number):
    Promise<{ entries: RepositoryStatusEntry[]; next?: number }>;
  repositoryGitGuidance(scope: import('./git-workbench-scope').GitWorkbenchScope): Promise<import('./git-workbench-scope').GitRepositoryGuidance>;
  repositoryGitDetails(scope: import('./git-workbench-scope').GitWorkbenchScope): Promise<import('./git-workbench-contracts').GitWorkbenchDetails>;
  repositoryGitDiff(scope: import('./git-workbench-scope').GitWorkbenchScope, group: RepositoryStatusGroup, path: string): Promise<import('./git-workbench-contracts').GitWorkbenchDiff>;
  repositoryGitPrepare(scope: import('./git-workbench-scope').GitWorkbenchScope, operation: import('./git-workbench-contracts').GitWorkbenchOperation): Promise<import('./git-workbench-contracts').GitWorkbenchApproval>;
  repositoryGitPreviewDiff(scope: import('./git-workbench-scope').GitWorkbenchScope, id: string, path: string): Promise<RepositoryFileDiff>;
  repositoryGitApply(scope: import('./git-workbench-scope').GitWorkbenchScope, id: string): Promise<import('./git-workbench-contracts').GitWorkbenchResult>;
  repositoryGitHistory(scope: import('./git-workbench-scope').GitWorkbenchScope, cursor?: import('./git-history').GitHistoryCursor): Promise<import('./git-history').GitHistoryPage>;
  repositoryGitCommit(scope: import('./git-workbench-scope').GitWorkbenchScope, sha: string, parent?: string, path?: string): Promise<import('./git-history').GitHistoryChanges>;
  saveGitTemplates(project: string | null, templates: import('./git-preferences').GitTemplateValues): Promise<Preferences>;
  repositoryDiff(runtimeId: string, base?: string): Promise<RepositoryDiff>;
  repositoryFileDiff(runtimeId: string, base: string, path: string): Promise<RepositoryFileDiff>;
  turnUndo(runtimeId: string, toolIds: string[], action: 'status' | 'prepare' | 'undo', token?: string): Promise<TurnUndoState>;
  windowControl(action: 'state' | 'minimize' | 'toggleMaximize' | 'close' | 'quit'): Promise<{ maximized: boolean; fullscreen: boolean; focused: boolean }>;
  quitRespond(id: string, confirmed: boolean): Promise<void>;
  systemTheme(): Promise<{ systemDark: boolean }>;
  snapshot(): Promise<Snapshot>;
  setRuntimeExecutionMode(mode: RuntimeExecutionMode): Promise<RuntimeExecutionState>;
  contextMessages(runtimeId: string, sessionId: string): Promise<Message[]>;
  beginSession(workspace?: string, resume?: boolean): Promise<Snapshot>;
  beginSiteDraft(siteId: string | undefined, workspace?: string, chooseFolder?: boolean): Promise<Snapshot | null>;
  siteList(): Promise<SiteResult<StepSite[]>>;
  siteFavicon(siteId: string): Promise<string | undefined>;
  siteSaveKey(key: string): Promise<SiteResult<null>>;
  siteDetail(siteId: string): Promise<SiteResult<StepSiteDetail>>;
  sitePreview(key: string, siteId: string, versionId?: string): Promise<SiteResult<null>>;
  sitePreviewLayout(key: string, bounds: SitePreviewBounds | null): Promise<void>;
  sitePreviewClose(key: string): Promise<void>;
  siteOpenExternal(siteId: string): Promise<SiteResult<null>>;
  chooseSessionProject(): Promise<Snapshot | null>;
  editProjectSources(project: string): Promise<import('./project-source-folders').ProjectSourceEditorState>;
  chooseProjectSourceFolder(editId: string): Promise<string | null>;
  saveProjectSources(editId: string, folders: import('./project-source-folders').ProjectSourceFolders): Promise<Preferences>;
  draftWorkspaceChoices(draftId: string): Promise<DraftWorkspaceChoices>;
  setDraftTaskWorkspace(draftId: string, isolated: boolean, target?: DraftWorkspaceTarget): Promise<Snapshot>;
  createDraftSession(draftId: string): Promise<Snapshot>;
  sessionStartup(runtimeId: string, sessionId: string): Promise<RuntimeState['desktopStartup']>;
  newIndependentSession(): Promise<Snapshot>;
  openSessionFolder(): Promise<void>;
  projectTaskWorktrees(project: string): Promise<ProjectTaskWorktree[]>;
  openProjectTaskWorktreeFolder(project: string, sessionId: string): Promise<void>;
  openTaskWorkspaceFolder(sessionId: string): Promise<void>;
  openWorkspaceFolder(path: string): Promise<void>;
  chooseWorkspace(): Promise<Snapshot | null>;
  workspace(path: string): Promise<Snapshot>;
  command(type: string, args?: Record<string, unknown>, runtimeId?: string): Promise<any>;
  sessions(): Promise<Session[]>;
  searchSessions(query: import('./fulltext-search').FulltextQuery): Promise<import('./fulltext-search').FulltextResult>;
  cancelSessionSearch(id: string): Promise<void>;
  switchSession(id: string): Promise<Snapshot>;
  renameSession(id: string, name: string): Promise<void>;
  changeSessionLabel(id: string | import('./session-labels').SshLabelTarget, action: import('./session-labels').SessionLabelAction): Promise<string>;
  navigateSession(id: string, selectionRevision?: number): Promise<Snapshot | null>;
  sessionSelectionPreview(id: string, revision: number): Promise<SessionSelectionPreview>;
  coldComposerTake(owner: import('./window-conversation').ComposerOwner, revision: number, navigation: number): Promise<{ snapshot: import('./window-conversation').ComposerSnapshot }>;
  coldCancel(sessionId: string): Promise<void>;
  coldSubmissionState(sessionId: string): Promise<ColdSubmissionUpdate | undefined>;
  coldResolve(sessionId: string, restore: boolean): Promise<void>;
  sessionReading(id: string): Promise<SessionReading | null>;
  sessionReading(id: string, selectionRevision: number): Promise<SessionReadingResult>;
  cancelSessionReading(selectionRevision: number): Promise<void>;
  branchSession(kind: 'clone' | 'fork', entryId: string, runtimeId: string): Promise<Snapshot>;
  cloneSession(id: string): Promise<Snapshot>;
  retryMessage(entryId: string, message: string, runtimeId: string): Promise<void>;
  undoPrompt(runtimeId: string, sessionId: string, entryId: string, slash: boolean): Promise<void>;
  deleteSession(id: string): Promise<boolean>;
  deleteArchivedSessions(ids: string[]): Promise<boolean>;
  restart(runtimeId?: string): Promise<Snapshot | null>;
  settings(): Promise<Settings>;
  compactionSettings(): Promise<import('./compaction-settings').CompactionSettings>;
  subagentRoleSettings(): Promise<import('./subagent-role-models').SubagentRoleSettings>;
  subagentDefinitions(): Promise<import('./subagent-definitions').SubagentDefinitionCatalog>;
  saveSubagentDefinition(input: import('./subagent-definitions').SubagentDefinitionDraft & { revision: string | null }): Promise<import('./subagent-definitions').PersonalSubagent>;
  removeSubagentDefinition(input: { slug: string; revision: string }): Promise<null>;
  revokePluginSubagentRole(runtimeId: string, sessionId: string, roleId: string): Promise<void>;
  saveSubagentRole(role: import('./subagent-role-models').SubagentRole, model: import('./subagent-role-models').SubagentRoleModel | null): Promise<import('./subagent-role-models').SubagentRoleModels>;
  saveCompactionSettings(update: import('./compaction-settings').CompactionSettingsUpdate | import('./compaction-settings').RuntimeOptionUpdate): Promise<import('./compaction-settings').CompactionSettings>;
  accountAllowance(refresh?: boolean, savedRevision?: string): Promise<import('./account-allowance').AccountAllowance>;
  cancelAccountAllowance(savedRevision?: string): Promise<void>;
  estimateSettings(): Promise<import('./usage-estimates').EstimateSettings>;
  usageOverview(): Promise<import('./usage-overview').UsageOverview>;
  setEstimateRules(rules: import('./usage-estimates').EstimateRules, accountRef: string): Promise<import('./usage-estimates').EstimateSettings>;
  saveProvider(provider: CustomProvider, key?: string): Promise<Snapshot>;
  discoverProviderModels(provider: CustomProvider, key?: string): Promise<DiscoveredProviderModel[]>;
  testProvider(provider: CustomProvider, modelId: string, key?: string): Promise<ProviderDiagnostic>;
  cancelProviderTest(): Promise<void>;
  deleteProvider(id: string): Promise<Snapshot>;
  login(profile: string, key?: string): Promise<import('./account-remote').AccountChangeResult>;
  savedChannel(action: 'activate' | 'forget', revision: string): Promise<import('./account-remote').AccountChangeResult>;
  cancelLogin(): Promise<void>;
  logout(): Promise<import('./account-remote').AccountChangeResult>;
  deviceStorage(): Promise<import('./device-storage').DeviceStorageSnapshot>;
  deviceStorageLocations(): Promise<import('./device-storage').StorageLocations>;
  openStorageLocation(id: import('./device-storage').StorageLocation): Promise<import('./device-storage').DeviceStorageFolderResult>;
  clearDeviceStorage(id: import('./device-storage').DeviceStorageCleanupId): Promise<import('./device-storage').DeviceStorageCleanupResult>;
  openDeviceStorageFolder(id: import('./device-storage').DeviceStorageFolderId): Promise<import('./device-storage').DeviceStorageFolderResult>;
  saveMcp(name: string, config: McpServer | null, secrets?: Record<string, string>): Promise<void>;
  preferences(patch: Partial<Preferences> & { modelFavorite?: import('./model-favorites').ModelFavoriteChange }): Promise<Preferences>;
  quickCommands(project?: string, update?: import('./quick-commands').QuickList): Promise<import('./quick-commands').QuickList>;
  images(): Promise<Content[]>;
  chooseAttachments(): Promise<ComposerAttachment[]>;
  importFile(file: File): Promise<ComposerAttachment>;
  importClipboardImage(data: string, mimeType: string, name: string): Promise<ComposerAttachment>;
  setPasteRecovery(owner: ComposerOwner, pending: boolean): Promise<void>;
  importPastedText(owner: ComposerOwner, text: string): Promise<PastedTextAttachment>;
  discardPastedText(owner: ComposerOwner, id: string): Promise<boolean>;
  imageAction(action: 'copy' | 'save' | 'reveal', src: string, name: string): Promise<boolean>;
  saveDiagramSvg(svg: string): Promise<boolean>;
  copyText(text: string): Promise<void>;
  listFeedbackTurns(runtimeId: string, sessionId: string): Promise<FeedbackTurn[]>;
  previewFeedback(runtimeId: string, sessionId: string, options: FeedbackOptions): Promise<{ token: string; content: string; defaultDirectory: string }>;
  saveFeedback(runtimeId: string, sessionId: string, token: string, destination: 'default' | 'choose'): Promise<boolean>;
  openFeedbackFolder(): Promise<void>;
  diagnostics(): Promise<boolean>;
  onEvent(callback: (event: RuntimeEvent) => void): () => void;
}
export interface AppBuildInfo {
  desktopVersion: string;
  platform: string;
  arch: string;
  runtime: { commit: string; baseline?: string } | null;
}
export type UpdateChannel = 'stable' | 'preview';
export interface AppRelease {
  version: string; tag: string; name: string; prerelease?: boolean; publishedAt?: string;
  notes: string; url: string; installer?: { name: string; url: string; size: number; inApp?: boolean };
}
export interface UpdateTransfer {
  supported: boolean;
  status: 'idle' | 'preparing' | 'downloading' | 'cancelled' | 'ready' | 'installing' | 'error';
  version?: string; percent?: number; transferred?: number; total?: number; bytesPerSecond?: number;
  error?: 'download' | 'metadata' | 'integrity' | 'busy' | 'install';
}
export interface AppUpdateState {
  currentVersion: string; channel: UpdateChannel;
  status: 'idle' | 'checking' | 'available' | 'current' | 'no-release' | 'error';
  checkedAt?: number; release?: AppRelease; source?: 'manifest' | 'release-feed'; updateAvailable?: boolean;
  error?: 'network' | 'rate-limit' | 'invalid-response' | 'unsupported-version' | 'feed-unavailable';
  retryAt?: number;
  transfer?: UpdateTransfer;
}
export interface TurnUndoState { state: 'available' | 'unavailable' | 'conflict' | 'undone' | 'failed'; token?: string }
export interface LinkPreview { url: string; title?: string; description?: string; icon?: string }
export interface ArtifactFile { path: string; exists: boolean; canOpen: boolean; size?: number; kind: import('./turn-artifacts').ArtifactKind }
export type FileTarget = { runtimeId: string; path: string } | { grantId: string } | { pastedTextId: string; owner: ComposerOwner };
export interface FileDestination { id: string; label: string; icon?: string }
export interface FileOpeningOptions { choices: FileDestination[]; selected: string }
export type DocxInline =
  | { kind: 'text'; text: string; bold?: boolean; italic?: boolean; underline?: boolean }
  | { kind: 'image'; resource?: string; alt: string };
export type DocxBlock =
  | { kind: 'paragraph'; heading?: number; content: DocxInline[] }
  | { kind: 'table'; rows: { cells: { span: number; blocks: DocxBlock[] }[] }[] };
export interface DocxContent { blocks: DocxBlock[]; images: Record<string, string> }
export type FilePreviewContent = { path: string; name: string; size: number; pastedText?: true } & (
  | { mode: 'audio' | 'video'; format: string; revision: string; cover?: string; text?: never; language?: never }
  | { mode: 'markdown' | 'text'; text: string; language?: string }
  | { mode: 'table'; text: string; format: 'CSV' | 'TSV'; language?: never }
  | { mode: 'image'; image: string; format: string; text?: string; language?: string }
  | { mode: 'pdf'; bytes: Uint8Array; text?: never; language?: never }
  | ({ mode: 'docx'; text?: never; language?: never } &
    ({ document: DocxContent; reason?: never } | { document?: never; reason: 'size' | 'document' }))
);
export type FilePreviewData = FilePreviewContent & { id: string };
export type DroppedFilePreview = { id: string; path: string; name: string };
export type FilePreviewDropIssue = { name?: string; reason: 'native' | 'too-many' | 'regular' | 'unsupported' | 'sensitive' | 'unreadable' | 'context' };
export type FilePreviewDropEvent = { id: number; result?: { files: DroppedFilePreview[]; issues: FilePreviewDropIssue[] } };
export type FileOpenResult = { destination: 'preview'; file: FilePreviewData }
  | { destination: 'browser'; browser: BrowserSnapshot } | { destination: 'external' };
export type BrowserAction = 'navigate' | 'back' | 'forward' | 'reload' | 'stop' | 'stopTesting' | 'external' | 'zoomIn' | 'zoomOut' | 'zoomReset';
export interface BrowserBounds { x: number; y: number; width: number; height: number }
export interface PluginSidebarSnapshot {
  revision: number; owner?: string; context: number; activeId?: string;
  tabs: { id: string; installationId: string; entry: string; title: string; loading: boolean;
    error?: string; managed?: true; hostPermissions?: true }[];
}
export type BrowserProfile = 'personal' | 'agent';
export type BrowserPresetMode = 'anonymous' | 'agent';
export type BrowserHandoffMode = 'read' | 'control';
export interface BrowserSite { domain: string; favicon?: string }
export type BrowserProfileTarget = string | { origin: string };
export interface BrowserProfileSite extends BrowserSite { host?: string; openOrigin?: string }
export interface BrowserPreset extends BrowserSite { mode: BrowserPresetMode }
export interface BrowserProfileSnapshot { sites: Record<BrowserProfile, BrowserProfileSite[]>; presets: BrowserPreset[] }
export interface BrowserTab { id: string; title: string; url: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; zoom: number; error?: string; localFile?: string; testing?: boolean; playwrightBusy?: boolean; favicon?: string; handoff?: BrowserHandoffMode; handoffPersistent?: boolean; canHandoff?: boolean; profile?: BrowserProfile }
export interface BrowserSnapshot {
  revision: number; owner: string; context: number; canCreate: boolean; activeId?: string; tabs: BrowserTab[];
}
export type BrowserEvent = { type: 'snapshot'; snapshot: BrowserSnapshot } | { type: 'address'; context: number }
  | { type: 'open-preview'; owner: string };
export interface TerminalInfo {
  id: string; cwd: string; title: string; status: 'starting' | 'running' | 'exited' | 'failed';
  cols: number; rows: number; exitCode?: number;
}
export interface TerminalSnapshot extends TerminalInfo { chunks: { seq: number; data: string }[] }
export type TerminalEvent = { type: 'state'; terminal: TerminalInfo } | { type: 'data'; id: string; seq: number; data: string } | { type: 'closed'; id: string };
export interface RepositoryFile {
  path: string; status: 'M' | 'A' | 'D' | '?'; added: number; removed: number; binary: boolean; unavailable?: boolean;
}
export interface RepositoryStatusEntry {
  path: string;
  code: string;
  originalPath?: string;
}

export interface RepositoryStatusSnapshot {
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  staged: RepositoryStatusEntry[];
  unstaged: RepositoryStatusEntry[];
  untracked: RepositoryStatusEntry[];
  conflicts: RepositoryStatusEntry[];
}

export type RepositoryStatusGroup = 'staged' | 'unstaged' | 'untracked' | 'conflicts';
export type RepositoryWorkbenchStatus =
  | { state: 'ready'; worktreeName: string; linkedWorktree: boolean; hosting?: 'github' | 'gitlab'; grouped?: boolean; changedCount: number; totals: Record<RepositoryStatusGroup, number> } & RepositoryStatusSnapshot
  | { state: 'not-git' | 'unavailable' | 'failed' };

export interface RepositoryDiff {
  state: 'ready' | 'not-git' | 'unborn' | 'unavailable';
  root?: string; branch?: string; bases: string[]; base?: string; revision?: string;
  files: RepositoryFile[]; added: number; removed: number; truncated: boolean;
}
export interface RepositoryFileDiff {
  path: string; added: number; removed: number;
  rows: import('./turn-changes').DiffRow[];
  reason?: 'binary' | 'too-large' | 'unsupported' | 'no-text-change' | 'changed' | 'sensitive';
}
export interface DesktopTheme {
  customBackground?: import('./custom-background').CustomBackgroundState;
  themePacks?: import('./theme-packs').ThemePack[];
  themeMotion?: boolean;
  themeBrightness?: number;
  resolved: 'light' | 'dark';
  preference?: import('./theme').ThemePreference;
  accentColor?: string | null;
  palette?: string;
  tokens?: Record<string, string>;
  systemDark: boolean;
  firstFrame: () => { theme?: string; palette?: string; background?: string; primary?: string; readyState: string };
}
export interface SummaryTask {
  id: string; subject: string; description: string; status: 'pending' | 'in_progress' | 'completed' | 'failed';
  createdAt?: number; updatedAt?: number;
}
export interface SummaryPlan { id: string; title: string; tasks: SummaryTask[] }
export interface SessionSummary {
  sessionId: string; plan?: { id: string; title: string }; tasks: SummaryTask[];
  archivedPlans?: SummaryPlan[];
  mcp: { name: string; status: 'connecting' | 'connected' | 'failed' | 'disabled'; toolCount: number }[];
  skillCount: number;
  status?: SessionStatusDetails;
}
export interface SessionStatusDetails {
  trusted?: boolean; agents?: string[]; agentsTruncated?: boolean;
  sourceFolders?: string[];
  collaboration?: 'Plan' | 'Default'; version?: string;
  versionSource?: 'override' | 'embedded' | 'fallback'; endpoint?: string;
  provider?: string; model?: string; commit?: string; node?: string;
}
declare global { interface Window { desktop?: DesktopBridge; desktopTheme?: DesktopTheme } }

export const MAX_FEEDBACK_TURNS = 32;
export interface FeedbackOptions {
  errorAt?: string; expected: string; actual: string; conversation: boolean; tools: boolean;
  focus?: 'failure' | 'current' | 'turn' | 'history'; turnKey?: string;
  turnKeys?: string[]; includeBetween?: boolean;
}
export interface FeedbackTurn {
  key: string;
  number: number;
  startedAt: string | null;
  status: 'interrupted' | 'errors' | 'not_run' | null;
  evidence: FeedbackTurnEvidence;
}
export interface FeedbackTurnEvidence {
  outcome: 'completed' | 'aborted' | 'error' | null;
  modelErrors: number;
  toolErrors: number;
  toolsNotRun: number;
}
export interface FeedbackExcerpt { text: string; truncated: boolean }
export type FeedbackToolResult = 'ok' | 'error' | 'timeout' | 'aborted' | 'denied' | 'blocked' | 'not_run';
export type FeedbackNotRunReason = 'aborted_before_start' | 'invalid_arguments' | 'output_truncated' | 'skipped_after_stop' | 'tool_not_found';
export interface FeedbackToolIssueGroup {
  turn?: number;
  toolName: string | null;
  result: Exclude<FeedbackToolResult, 'ok'>;
  notRunReason?: FeedbackNotRunReason;
  count: number;
}
export type FeedbackEvent = {
  at: string | null;
  turn?: number;
} & ({
  kind: 'model';
  result: 'reply' | 'error' | 'aborted' | 'request';
  requestId: string | null;
  provider: string | null;
  model: string | null;
  modelSource: 'response' | 'requested' | null;
  statusCode: number | null;
  statusSource: 'request' | 'error_text' | null;
  outcome: 'ok' | 'http_error' | 'transport_error' | null;
  transportAttempts: number | null;
  errorDetail: FeedbackExcerpt | null;
} | {
  kind: 'tool';
  call: number;
  toolName: string | null;
  source: 'execution_trace' | 'tool_result';
  result: FeedbackToolResult | 'started';
  notRunReason?: FeedbackNotRunReason;
});
export interface FeedbackReport {
  format: 'dfsc-local-feedback-v3' | 'dfsc-local-feedback-v4';
  at: string;
  context: { desktop: string; stepCode: AppBuildInfo['runtime']; platform: string; arch: string };
  expected: FeedbackExcerpt;
  actual: FeedbackExcerpt;
  reportedAt: string | null;
  scope: 'latest_failed_turn' | 'latest_interrupted_turn' | 'current_turn' | 'selected_turn' | 'selected_turns';
  turn: { startedAt: string | null; interrupted: boolean; outcome?: FeedbackTurnEvidence['outcome'] } | null;
  turns?: (FeedbackTurnEvidence & {
    turn: number; startedAt: string | null; interrupted: boolean; omittedEvents: number;
  })[];
  gaps?: {
    after: number; before: number; count: number;
    overview: (Omit<FeedbackTurnEvidence, 'outcome'> & {
      completed: number; aborted: number; failed: number; unknown: number;
    }) | null;
  }[];
  summary: {
    modelErrors: number;
    toolErrors: number;
    toolsNotRun: number;
    notRunReasons: Partial<Record<FeedbackNotRunReason, number>>;
    toolIssueGroups?: FeedbackToolIssueGroup[];
    toolsWithOnlyFinalResult: number[];
    toolsWithNoResult: number[];
    omittedEvents: number;
    redactionLimited?: true;
    optionalText: 'excluded' | 'included' | 'not_recorded' | 'redaction_limit';
  };
  events: FeedbackEvent[];
  excerpts: (FeedbackExcerpt & { role: string; turn?: number })[];
  omittedEligibleMessages: number;
  exclusions: string[];
}
