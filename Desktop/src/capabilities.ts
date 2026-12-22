export type CapabilityPluginIcon = { kind: 'step' } | { kind: 'png'; dataUrl: string };
export interface PluginLocale {
  description?: string;
  documentation?: { readme?: string; changelog?: string };
}
export type PluginDesktopSymbol = 'plug' | 'bot' | 'book' | 'wrench' | 'sparkles';
export interface PluginDesktop {
  title: string;
  surface: 'main-view' | 'side-panel' | 'window';
  symbol?: PluginDesktopSymbol;
  icon?: { light: string; dark?: string };
  defaultPage?: string;
  connection?: {
    protocol: 'agent-bridge-v1';
    guides?: { setup?: string; firstTask?: string; troubleshooting?: string };
  };
  pages: { id: string; title: string; document: string }[];
}
export interface PluginConnection {
  status: 'unselected' | 'profile-missing' | 'companion-missing' | 'configuration-invalid'
    | 'pairing-required' | 'connection-unavailable' | 'identity-mismatch' | 'ready';
  profile?: string; agentId?: string; displayName?: string;
  roots: string[];
  tasks: { id: string; title: string; phase: string; cwd: string }[];
  checkedAt?: number;
}
export interface PluginRequirements {
  dfsc?: string;
  external?: { name: string; description?: string; url?: string; optional?: boolean }[];
}
export type PluginFrontendSurface = 'sidebar' | 'window' | 'floating';
export interface PluginFrontendEntry {
  id: string; title: string; entry: string; surfaces: PluginFrontendSurface[];
  host?: import('./plugin-frontend-capabilities.mjs').FrontendCapabilities;
  floating?: { width: number; height: number; movable: boolean; alwaysOnTop: boolean; shaped: boolean };
}
export interface PluginFrontendInstance {
  id: string; entry: string; surface: PluginFrontendSurface;
}
export type PluginFrontendAction = { ref: string } & (
  { action: 'list' | 'close-all' }
  | { action: 'close'; id: string }
  | { action: 'open'; entry: string; surface: PluginFrontendSurface; context?: number }
);
export type PluginWebuiServiceAction = { ref: string } & (
  { action: 'status' | 'stop' } | { action: 'save' | 'start' | 'restart'; port: number | null }
);
export type PluginWebuiServiceState = {
  customPort: number | null; state: 'stopped' | 'occupied'; activePort?: never;
} | { customPort: number | null; state: 'running'; activePort: number };
export interface PluginPackage {
  ref: string; provenance: 'recorded' | 'unknown' | 'conflict';
  installationId?: string;
  author?: string; maintainer?: string; license?: string;
  categories?: string[]; keywords?: string[];
  documentation: { readme?: string; changelog?: string };
  webui?: { port: number; path: string; guide: string; auth: 'local-ticket-v1'; managedEntry: string;
    storage?: 'directories-v1';
    host?: import('./plugin-frontend-capabilities.mjs').FrontendCapabilities };
  tutorials: { title: string; creator: string; source: string; url: string; kind: 'author' | 'community' }[];
  links: { title: string; url: string }[]; warnings: string[];
  stars?: PluginStarSnapshot;
  configurationAvailable?: boolean;
  hostConfiguration?: 'custom-background-v1';
  hostSettingsAvailable?: boolean;
  hooksAvailable?: boolean;
  hooksProgressAvailable?: boolean;
  hooksRuntimeAvailable?: boolean;
  hooksRuntimePanelAvailable?: boolean;
  hooksIssue?: 'unsupported' | 'invalid';
  dataOnlyTheme?: boolean;
  locales?: Partial<Record<'zh' | 'en', PluginLocale>>;
  desktop?: PluginDesktop;
  frontends?: PluginFrontendEntry[];
  requirements?: PluginRequirements;
  confirmations?: import('./plugin-confirmations').PluginConfirmation[];
}
export interface PluginConfigurationField {
  id: string; label: string; help?: string; type: 'text' | 'number' | 'enum' | 'boolean' | 'secret' | 'path';
  required: boolean; maxLength: number; min?: number; max?: number;
  default?: string | number | boolean; options?: { value: string; label: string }[];
  selection?: 'file' | 'directory';
}
export interface PluginConfigurationSchema {
  schemaVersion: 1; consumer: { kind: 'json-file-v1'; server: string };
  modelConnection?: 'independent';
  groups: { id: string; title: string; fields: PluginConfigurationField[] }[];
}
export interface PluginConfiguration {
  ref: string; revision: string; configured: boolean; schema: PluginConfigurationSchema;
  values: Record<string, string | number | boolean>; hasSecret: Record<string, boolean>;
}
export interface PluginConfigurationInput {
  ref: string; revision: string; values: Record<string, string | number | boolean>;
  secrets: Record<string, { action: 'keep' | 'replace' | 'delete'; value?: string }>;
}
export type PluginHostCapability = import('../../examples/plugins/host-client/protocol.mjs').Capability;
export type PluginHostModels = Partial<Record<PluginHostCapability, string>>;
export type PluginHostSource = import('./step-host-catalog').StepHostRoute | { channel: 'service'; region: 'provider' };
export type PluginHostSourceChoice = import('./step-host-catalog').StepHostRoute & { ticket: string;
  step5Catalog?: 'listed' | import('./step-host-catalog').Step5CatalogUnavailable };
export interface PluginHostRuntime {
  status: 'unsupported' | 'no-session' | 'unconfigured' | 'disabled' | 'restart-required' | 'connected' | 'unavailable'
    | 'source-paused' | 'choose-account' | 'account-unavailable' | 'account-expired' | 'account-changed';
  source?: PluginHostSource;
  approvalRef?: string;
  independentCapabilities?: PluginHostCapability[];
  capabilities?: { id: PluginHostCapability; available: boolean; model?: string; channel?: PluginHostSource['channel'];
    region?: PluginHostSource['region']; unavailable?: import('./step-host-catalog').StepHostUnavailable;
    authorization: 'required' | 'approved' | 'unavailable' }[];
}
export interface PluginHostApprovalInput {
  ref: string;
  approvalRef: string;
  capability: PluginHostCapability;
}
export interface PluginHostSettings {
  textChoices?: (import('./model-services').PluginTextOption & { label: string })[];
  routing?: import('../../examples/plugins/host-client/protocol.mjs').HostRouting;
  previousSelection?: { mode: 'follow' | 'routed' | 'independent' | 'paused'; models: PluginHostModels;
    independentCapabilities?: PluginHostCapability[] };
  ref: string; revision: string; mode: 'account' | 'independent' | 'paused' | 'routed' | null; consumer: string;
  capabilities: PluginHostCapability[]; models: PluginHostModels; configurationCurrent: boolean;
  account?: PluginHostSourceChoice; source?: PluginHostSource; legacyFollow?: boolean; accountMatches?: boolean;
  independent?: PluginConfiguration; independentError?: string; runtime: PluginHostRuntime;
  independentTools?: true;
  supportedIndependentCapabilities?: PluginHostCapability[];
  independentCapabilities?: PluginHostCapability[];
}
export interface PluginHostSettingsInput {
  ref: string; revision: string; mode: 'account' | 'independent' | 'paused' | 'routed'; models?: PluginHostModels;
  accountTicket?: string;
  configuration?: PluginConfigurationInput;
  independentCapabilities?: PluginHostCapability[];
}
export interface PluginDocument {
  path: string; text: string; images: Record<string, string>; links: Record<string, string>;
}
export interface PluginStarSnapshot {
  count?: number; checkedAt?: string;
  status: 'unknown' | 'fresh' | 'stale' | 'unavailable' | 'limited';
}
export interface CapabilityPlugin {
  id: string; name: string; version?: string; description?: string;
  mcpServers: string[]; warnings: string[]; icon?: CapabilityPluginIcon; repository?: string; marketplace?: string; package?: PluginPackage;
  installationSource?: { status: 'recorded' | 'matched' | 'unknown' | 'conflict'; marketplaces: string[] };
  update?: { status: 'available' | 'current' | 'unavailable'; version?: string; ref?: string;
    reason?: 'source' | 'version' | 'conflict' };
}
export interface MarketplacePlugin {
  localSource?: string;
  localSnapshot?: boolean;
  name: string; marketplace: string; description?: string; installed: boolean; icon?: CapabilityPluginIcon;
  id?: string; displayName?: string; version?: string; repository?: string; installedId?: string;
  blocked?: boolean; runtimePreinstalled?: true; package?: PluginPackage;
}
export interface CapabilityMarketplace {
  name: string; kind: 'builtin' | 'git' | 'local'; origin: string | null;
  localType?: 'market' | 'folder' | 'default'; watching?: boolean;
}
export interface CapabilityMcp {
  name: string; source: 'user' | 'plugin'; pluginId?: string; pluginName?: string;
  transport: 'stdio' | 'http'; enabled: boolean; configurable: boolean;
}
export interface CapabilitySkill {
  id: string; name: string; description: string; location: string;
  source: 'user' | 'plugin'; pluginName?: string;
  enabled: boolean; toggleable: boolean; deletable: boolean; manualOnly?: boolean;
}
export type CapabilitySkillMode = 'auto' | 'manual' | 'off';
export interface CapabilitySkillText { text?: string; revision: string }
export interface CapabilitySkillDetail {
  document?: CapabilitySkillText & { body?: string; description?: string };
  files: { id: string; path: string }[];
  editable: boolean;
  manageFiles: boolean;
}
export interface CapabilityCatalog {
  plugins: CapabilityPlugin[]; available: MarketplacePlugin[]; marketplaces: CapabilityMarketplace[];
  mcp: CapabilityMcp[]; skills: CapabilitySkill[]; warnings: string[];
  pluginUpdates?: boolean;
  recovery?: { required: true; pluginId?: string };
}
export type CapabilityMutation =
  | { action: 'plugin-install'; name: string; marketplace: string; ref?: string }
  | { action: 'plugin-check-updates' }
  | { action: 'plugin-update'; id: string; ref: string; candidate: string }
  | { action: 'plugin-remove'; id: string }
  | { action: 'plugin-toggle'; id: string; enabled: boolean }
  | { action: 'marketplace-add'; source: string }
  | { action: 'marketplace-local'; mode: 'folder' | 'bind' | 'open' | 'scan' | 'watch' | 'reload' | 'choose-directory' | 'reset-directory'; name?: string; enabled?: boolean }
  | { action: 'marketplace-update' | 'marketplace-remove'; name: string }
  | { action: 'mcp-toggle'; name: string; enabled: boolean }
  | { action: 'skill-create'; name: string; description: string; instructions: string }
  | { action: 'skill-toggle'; id: string; enabled: boolean }
  | { action: 'skill-save'; id: string; revision: string; description: string; instructions: string }
  | { action: 'skill-mode'; id: string; mode: CapabilitySkillMode; revision?: string }
  | { action: 'skill-file-save'; id: string; fileId?: string; revision?: string; path: string; text: string }
  | { action: 'skill-file-remove'; id: string; fileId: string; revision: string }
  | { action: 'skill-remove'; id: string; revision?: string };
export interface CapabilityResult { warnings: string[]; skillId?: string }
