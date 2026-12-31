import { NativeStepMarket } from './NativeStepMarket';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowDownToLine, ArrowLeft, BookOpen, Check, Clock, ExternalLink, FolderOpen, FolderPlus, Link2, Globe, LoaderCircle, PanelRight, Plug, Plus, RefreshCw, RotateCcw, Save, Settings, Trash2, X } from 'lucide-react';
import type { McpServer, SessionSummary } from './contracts';
import type { CapabilityCatalog, CapabilityMutation, CapabilityPlugin, MarketplacePlugin, PluginFrontendInstance, PluginPackage, PluginStarSnapshot } from './capabilities';
import type { CapabilityTarget, PluginTab } from './capability-command';
import { capabilityNeedsIdle } from './capability-locks';
import { capabilityWarningText, pluginUpdateErrorText } from './capability-errors';
import { CapabilityDisclosure, CapabilityPluginIconView, capabilityErrorText, type CapabilityBridge } from './CapabilitySettings';
import { PluginConfigurationForm } from './PluginConfigurationForm';
import type { CustomBackgroundState } from './custom-background';
import { PluginHostSettingsForm } from './PluginHostSettingsForm';
import { PluginPermissionPanel } from './PluginPermissionPanel';
import { hasPluginPermissions, PluginAccess } from './PluginAccess';
import { ScrollThumb } from './ConversationScrollThumb';
import { WorkbenchHeading } from './WorkbenchHeading';
import { StepPageSettings } from './StepPageSettings';
import { PluginDocumentation, PluginDocumentReader, PluginStars } from './PluginDocumentation';
import { PluginAuthor, PluginCardRequirements, PluginExternalRequirementSummary, PluginRequirements, PluginVersionRequirement } from './PluginMarketplaceMetadata';
import { pluginMarketplaceSearchText, pluginVersionStatus } from './plugin-market-metadata';
import { PluginCompactCard } from './PluginCompactCard';
import { RuntimeStartupStatus } from './RuntimeStartupStatus';
import type { RuntimeStartup } from './runtime-startup';
import { pluginCategoryLabel, pluginClassificationText, pluginPresentation, pluginSourceLabel } from './plugin-presentation';
import { PluginUpdateAction, PluginUpdateBadge, PluginUpdateRow, pluginUpdatePending, type PluginUpdatesPresentation, type PluginUpdateState } from './PluginUpdatePresentation';
import { PluginUpdateDialog, pluginUpdateChangeText, type PluginUpdatePanel } from './PluginUpdateDialog';
import { pluginRemovalInProgress, type PluginRemovalBridge, type PluginUpdateBridge, type PluginUpdateOperation, type PluginUpdatePreflight } from './plugin-update';
import { PluginReloadControl } from './PluginReloadControl';
import { canConfigurePluginHooks, PluginHooksSettings, type PluginHooksSettingsBridge } from './PluginHooks';
import { canConfigurePluginRuntime, PluginRuntimeHooks, type PluginRuntimeSettingsBridge } from './PluginRuntimeHooks';
import { NoticeToast, type NoticeToastItem } from './NoticeToast';
import type { PluginReloadBridge } from './plugin-reload';
import './capability-settings.css';
import { PluginFrontendsPanel } from './PluginFrontendsPanel';
import { PluginCatalogMessages } from './PluginCatalogMessages';
import { WorkbenchSearch } from './WorkbenchSearch';
import { IconButton } from './IconButton';
import { PluginWebuiControls } from './PluginWebuiControls';
import { DisclosureChevron } from './DisclosureChevron';
import { useAnimatedDisclosure } from './useAnimatedDisclosure';
import './plugin-center.css';
import './text-tabs.css';

const communityMarketplaceSource = 'https://github.com/7oMB2006/dfsc-community-plugins.git';
const communityMarketplaceMark = new URL('../public/StepCode.svg', import.meta.url).href;
function isCommunityMarketplace(market: CapabilityCatalog['marketplaces'][number]) {
  return market.kind === 'git' && /^(?:(?:git\+)?https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)?7omb2006\/dfsc-community-plugins(?:\.git)?\/?$/iu.test(market.origin ?? '');
}

export type PluginCenterBridge = CapabilityBridge & Pick<import('./contracts').DesktopBridge,
  'pluginDocument' | 'pluginRepositoryInfo' | 'pluginConfiguration' | 'pluginSaveConfiguration' | 'pluginChoosePath'
  | 'pluginHostSettings' | 'pluginSaveHostSettings'>
  & Partial<PluginUpdateBridge & PluginRemovalBridge & PluginReloadBridge & PluginHooksSettingsBridge & PluginRuntimeSettingsBridge
    & Pick<import('./contracts').DesktopBridge, 'pluginFrontend' | 'onPluginFrontendsChanged' | 'pluginWebuiService' | 'pluginHostApprove' | 'pluginPermissions' | 'platform' | 'modelServicesSettings' | 'saveModelServices' | 'onEvent' | 'nativeStepMarket'>>;
type Entry = { key: string; name: string; description?: string; version?: string; repository?: string;
  icon?: CapabilityPlugin['icon']; source?: string; installed?: CapabilityPlugin; available?: MarketplacePlugin; package?: PluginPackage };
function FrontendDisclosure({ title, expanded, onToggle, children }: {
  title: string; expanded: boolean; onToggle(): void; children: ReactNode;
}) {
  const { details, body } = useAnimatedDisclosure(expanded);
  return <details className="pc-frontend-disclosure" ref={details} data-expanded={expanded}>
    <summary aria-expanded={expanded} onClick={event => { event.preventDefault(); onToggle(); }}>
      <DisclosureChevron/>{title}
    </summary>
    <div ref={body} inert={!expanded}>{children}</div>
  </details>;
}

function PluginCategoryTags({ pkg, language, compact = false }: { pkg?: PluginPackage; language: string; compact?: boolean }) {
  const categories = (pkg?.categories ?? []).map(id => ({ id, label: pluginCategoryLabel(id, language) }));
  const visible = compact ? categories.filter(category => category.label) : categories;
  if (!visible.length) return null;
  return <span className="pc-category-tags" role="list" aria-label={language === 'zh' ? '插件分类' : 'Plugin categories'}>
    {(compact ? visible.slice(0, 2) : visible).map(category =>
      <span className="pc-category-tag" role="listitem" key={category.id}>{category.label ?? category.id}</span>)}
    {compact && visible.length > 2 && <span className="pc-category-tag pc-category-more" role="listitem"
      aria-label={language === 'zh' ? `另有 ${visible.length - 2} 个分类` : `${visible.length - 2} more categories`}>+{visible.length - 2}</span>}
  </span>;
}
function projectUrl(entry: Entry) {
  return entry.repository && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/u.test(entry.repository) ? entry.repository : undefined;
}
function ProjectLink({ entry, language }: { entry: Entry; language: string }) {
  const url = projectUrl(entry);
  if (!url) return null;
  return <a className="icon-button pc-project-link" href={url} target="_blank" rel="noopener noreferrer"
    aria-label={language === 'zh' ? `打开 ${entry.name} GitHub 项目` : `Open ${entry.name} on GitHub`}>
    <span className="pc-github-mark" aria-hidden="true"/></a>;
}
export function PluginCenter({ bridge, language, busy, active, runtimeId, currentVersion, settings, target, updates: previewUpdates, startup, startupDisabled,
  customBackgroundState, onAppearance, onChanged, onRestart, onManageMcp, onBack, onOpenDesktop, onOpenSession, onOpenRemote,
  onOpenFrontendSidebar, onOpenWebui, installedCardLayout = 'compact' }: {
  bridge: PluginCenterBridge; language: string; busy: boolean; active: boolean; runtimeId?: string;
  onOpenFrontendSidebar?(ref: string, entry: string): Promise<PluginFrontendInstance[]>;
  onOpenWebui?(ref: string): Promise<void>;
  currentVersion?: string;
  settings?: { mcp: Record<string, McpServer> }; target?: CapabilityTarget;
  updates?: PluginUpdatesPresentation;
  installedCardLayout?: 'compact' | 'original';
  startup?: RuntimeStartup; startupDisabled?: boolean;
  customBackgroundState?: CustomBackgroundState; onAppearance?(): void;
  onChanged(): Promise<void>; onRestart(): Promise<boolean>; onManageMcp(name?: string): void; onBack(): void;
  onOpenDesktop?(plugin: CapabilityPlugin): void;
  onOpenSession?(id: string): Promise<void>;
  onOpenRemote?(sessionId?: string): void;
}) {
  const t = (cn: string, en: string) => language === 'zh' ? cn : en;
  const [catalog, setCatalog] = useState<CapabilityCatalog>();
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [openingWebui, setOpeningWebui] = useState(false);
  const [frontendFailure, setFrontendFailure] = useState<{ ref: string; message: string }>();
  const [webuiSettingsFor, setWebuiSettingsFor] = useState<string>();
  const [webuiGuideFor, setWebuiGuideFor] = useState<string>();
  const [error, setCurrentError] = useState('');
  const [messageError, setMessageError] = useState('');
  const [warnings, setMessageWarnings] = useState<string[]>([]);
  const [messageRevision, setMessageRevision] = useState(0);
  const lastError = useRef('');
  const lastWarnings = useRef(new Set<string>());
  const newIssue = () => setMessageRevision(value => value + 1);
  const setError = (message: string, explicit = true) => {
    setCurrentError(message);
    if (!message) return;
    if (explicit || message !== lastError.current) newIssue();
    lastError.current = message;
    setMessageError(message);
  };
  const setWarnings = (messages: string[], live = true) => {
    if (live && messages.some(message => !lastWarnings.current.has(message))) newIssue();
    lastWarnings.current = new Set(messages);
    setMessageWarnings(messages);
  };
  const [tab, setTab] = useState<PluginTab | 'access' | 'native-step'>('installed');
  const [query, setQuery] = useState('');
  const [source, setSource] = useState('');
  const [localRevision, setLocalRevision] = useState(0);
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [detailTab, setDetailTab] = useState('config');
  const [changed, setChanged] = useState(false);
  const [pluginNotice, setPluginNotice] = useState<NoticeToastItem | null>(null);
  const [observationRevision, setObservationRevision] = useState(0);
  useEffect(() => bridge.onPluginFrontendsChanged?.(() => setObservationRevision(value => value + 1)), [bridge]);
  const [configurationRevision, setConfigurationRevision] = useState(0);
  const [mcpRevision, setMcpRevision] = useState(0);
  const [repositoryPending, setRepositoryPending] = useState(false);
  const [repositoryRevision, setRepositoryRevision] = useState(0);
  const [formState, setFormState] = useState({ dirty: false, pending: false, ready: false });
  const backgroundState = customBackgroundState;
  const [confirmation, setConfirmation] = useState<{
    title: string; description?: string; source?: string; confirmLabel?: string; install?: boolean; action(): void;
  }>();
  const [live, setLive] = useState<{ runtimeId: string; servers: SessionSummary['mcp'] }>();
  const [updateStates, setUpdateStates] = useState<Record<string, PluginUpdateState>>({});
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updatePanels, setUpdatePanels] = useState<Record<string, PluginUpdatePanel>>({});
  const [updatePanelId, setUpdatePanelId] = useState<string>();
  const [removalPanel, setRemovalPanel] = useState<PluginUpdatePanel>();
  const [removalOpen, setRemovalOpen] = useState(false);
  const nativeRemovals = Boolean(bridge.pluginRemovalPreflight && bridge.pluginRemovalApply && bridge.pluginRemovalOperation);
  const canWaitForRemoval = Boolean(bridge.pluginRemovalWait && bridge.pluginRemovalCancelWait);
  const watchingRemoval = removalPanel?.automatic && pluginRemovalInProgress(removalPanel.operation) ? removalPanel.operation : undefined;
  const nativeUpdates = Boolean(bridge.pluginUpdatePreflight && bridge.pluginUpdateApply && bridge.pluginUpdateOperation);
  const operation = useRef(false);
  const activationRefresh = useRef<Promise<void> | undefined>(undefined);
  const observedMcp = useRef<{ active: boolean; bridge: PluginCenterBridge; key?: string } | undefined>(undefined);
  const updateOperation = useRef(false);
  const updateRequests = useRef(new Map<string, symbol>());
  const latestCatalog = useRef<CapabilityCatalog | undefined>(undefined);
  const alive = useRef(true);
  const dialog = useRef<HTMLDialogElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const listTrigger = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const catalogScroll = useRef<HTMLDivElement>(null);
  const repositoryQueries = useRef(new Map<string, Promise<PluginStarSnapshot>>());
  const repositorySnapshots = useRef(new Map<string, PluginStarSnapshot>());
  const id = useId();
  const formId = `${id}-configuration`;
  const mcpKey = settings && JSON.stringify(Object.entries(settings.mcp).sort(([a], [b]) => a.localeCompare(b))
    .map(([name, server]) => [name, server.command, server.args, server.url, server.cwd,
      server.enabled !== false, [...server.configuredSecrets ?? []].sort()]));
  const installed: Entry[] = (catalog?.plugins ?? []).map(raw => {
    const plugin = pluginPresentation(raw, language);
    return { ...plugin, key: `i:${plugin.id}`, source: pluginSourceLabel(plugin, language), installed: plugin };
  });
  const available: Entry[] = (catalog?.available ?? []).map(raw => {
    const plugin = pluginPresentation(raw, language);
    const owner = catalog?.plugins.find(item => item.id === plugin.installedId);
    return { key: `m:${plugin.marketplace}/${plugin.name}`, name: plugin.displayName ?? plugin.name,
      description: plugin.description, version: plugin.version, repository: plugin.repository,
      icon: plugin.icon, source: `${t('市场', 'Marketplace')} · ${plugin.marketplace}`, installed: owner, available: plugin,
      package: plugin.package };
  });
  const entry = [...installed, ...available].find(item => item.key === selected);
  const preinstalledStepPage = available.find(item => item.available?.runtimePreinstalled);
  const acceptCatalog = (value: CapabilityCatalog) => {
    latestCatalog.current = value;
    const withSnapshot = <T extends CapabilityCatalog['plugins'][number] | MarketplacePlugin>(plugin: T): T => {
      const cached = plugin.repository && repositorySnapshots.current.get(plugin.repository);
      return cached && plugin.package && (!plugin.package.stars || plugin.package.stars.status === 'unknown')
        ? { ...plugin, package: { ...plugin.package, stars: cached } } : plugin;
    };
    setCatalog({ ...value, plugins: value.plugins.map(withSnapshot), available: value.available.map(withSnapshot) });
  };
  const refreshRepository = async () => {
    if (!entry?.package || repositoryPending) return;
    const ref = entry.package.ref;
    const repository = entry.repository;
    setRepositoryPending(true);
    try {
      const stars = await bridge.pluginRepositoryInfo({ ref, refresh: true });
      if (repository) {
        repositorySnapshots.current.set(repository, stars);
        repositoryQueries.current.set(repository, Promise.resolve(stars));
      }
      if (alive.current) setCatalog(current => current && ({ ...current,
        plugins: current.plugins.map(plugin => plugin.package && plugin.repository === repository ? { ...plugin, package: { ...plugin.package, stars } } : plugin),
        available: current.available.map(plugin => plugin.package && plugin.repository === repository ? { ...plugin, package: { ...plugin.package, stars } } : plugin),
      }));
    } catch (error) { if (alive.current) setError(capabilityErrorText(error, language === 'zh')); }
    finally { if (alive.current) setRepositoryPending(false); }
  };
  const acceptOperation = async (pluginId: string, name: string, result: PluginUpdateOperation) => {
    if (alive.current) {
      setUpdatePanels(current => ({ ...current, [pluginId]: { pluginId, name, operation: result, running: false } }));
      setWarnings(result.warnings);
      setUpdateStates(current => ({ ...current, [pluginId]: { phase: result.installation === 'committed' ? 'updated' : 'assistance',
        version: result.version, detailsAvailable: result.phase === 'attention',
        summary: result.error ? pluginUpdateErrorText(result.error, language === 'zh') : undefined } }));
      if (result.phase === 'attention') setUpdatePanelId(pluginId);
    }
    if (result.installation !== 'unknown') {
      try { const next = await bridge.capabilityCatalog(); if (alive.current) acceptCatalog(next); }
      catch (error) { if (alive.current) setError(capabilityErrorText(error, language === 'zh')); }
    }
    return result.installation === 'committed';
  };
  const requestRemoval = async (plugin: CapabilityPlugin) => {
    if (operation.current || updateOperation.current || formState.pending) return;
    if (removalPanel?.automatic && pluginRemovalInProgress(removalPanel.operation)) {
      if (removalPanel.pluginId === plugin.id) setRemovalOpen(true);
      else setError(capabilityErrorText('capability:removal-already-waiting', language === 'zh'));
      return;
    }
    if (removalPanel?.pluginId === plugin.id && removalPanel.operation?.installation === 'unknown') {
      setRemovalOpen(true);
      return;
    }
    if (!nativeRemovals) {
      setConfirmation({ title: t(`卸载 ${plugin.name}？`, `Uninstall ${plugin.name}?`),
        action: () => void perform({ action: 'plugin-remove', id: plugin.id }) });
      return;
    }
    operation.current = true; setPending(true); setError('');
    try {
      if (!plugin.package?.ref) throw new Error('capability:stale');
      const previous = await bridge.pluginRemovalOperation!({ pluginId: plugin.id });
      if (previous && (previous.installation === 'unknown' || pluginRemovalInProgress(previous))) {
        if (alive.current) {
          setRemovalPanel({ intent: 'remove', pluginId: plugin.id, name: plugin.name, operation: previous, running: false,
            automatic: pluginRemovalInProgress(previous) });
          setRemovalOpen(true);
        }
        return;
      }
      const preflight = await bridge.pluginRemovalPreflight!({ id: plugin.id, ref: plugin.package.ref });
      if (alive.current) {
        setRemovalPanel({ intent: 'remove', pluginId: plugin.id, name: plugin.name, preflight, running: false });
        setRemovalOpen(true);
      }
    } catch (error) { if (alive.current) setError(capabilityErrorText(error, language === 'zh')); }
    finally { operation.current = false; if (alive.current) setPending(false); }
  };
  const applyRemoval = async (clearStorage = false) => {
    const panel = removalPanel, preflight = panel?.preflight;
    if (!panel || !preflight || preflight.readiness === 'blocked' || operation.current || updateOperation.current
      || !bridge.pluginRemovalApply) return;
    operation.current = true; setPending(true);
    setRemovalPanel({ ...panel, running: true });
    const accept = (result: PluginUpdateOperation) => {
      if (!alive.current) return;
      setRemovalPanel({ ...panel, preflight: undefined, operation: result, running: false });
      if (result.phase === 'attention') setRemovalOpen(true);
      setWarnings(result.warnings);
      if (result.installation === 'committed') setSelected(undefined);
    };
    try {
      try { accept(await bridge.pluginRemovalApply({ token: preflight.token, release: preflight.readiness === 'needs-release',
        ...(clearStorage && { clearStorage: true }),
        ...(preflight.frontendRunning && { closeFrontend: true }) })); }
      catch (error) {
        let result: PluginUpdateOperation | null | undefined;
        try { result = await bridge.pluginRemovalOperation?.({ pluginId: panel.pluginId }); } catch {}
        if (result?.id === preflight.token) accept(result);
        else if (/capability:(?:stale|operation-denied|busy|removal-already-waiting|removal-review-required)(?![a-z-])/u.test(String(error))) {
          if (alive.current) setRemovalPanel({ ...panel, preflight: undefined, running: false,
            error: capabilityErrorText(error, language === 'zh') });
        } else if (alive.current) {
          setRemovalPanel({ ...panel, preflight: undefined, running: false,
            operation: { id: preflight.token, pluginId: panel.pluginId, version: preflight.version,
              phase: 'attention', installation: 'unknown', warnings: [],
              sessions: preflight.sessions.map(session => ({ ...session, restoration: 'unknown' })) },
            error: capabilityErrorText(error, language === 'zh') });
          setRemovalOpen(true);
        }
      }
      const next = await bridge.capabilityCatalog();
      if (alive.current) acceptCatalog(next);
      await onChanged();
    } catch (error) { if (alive.current) setError(capabilityErrorText(error, language === 'zh')); }
    finally { operation.current = false; if (alive.current) { setPending(false); setObservationRevision(value => value + 1); } }
  };
  const waitForRemoval = async (clearStorage = false) => {
    const panel = removalPanel, preflight = panel?.preflight;
    if (!panel || !preflight?.canWaitForIdle || operation.current || updateOperation.current || !bridge.pluginRemovalWait) return;
    operation.current = true; setPending(true);
    setRemovalPanel({ ...panel, running: true, error: undefined });
    const accept = (result: PluginUpdateOperation) => {
      if (alive.current) setRemovalPanel({ ...panel, preflight: undefined, running: false, operation: result, automatic: true });
    };
    try { accept(await bridge.pluginRemovalWait({ token: preflight.token, ...(clearStorage && { clearStorage: true }) })); }
    catch (error) {
      try {
        const result = await bridge.pluginRemovalOperation?.({ pluginId: panel.pluginId });
        if (result?.id === preflight.token) { accept(result); return; }
      } catch {}
      if (alive.current) setRemovalPanel({ ...panel, preflight: undefined, running: false,
        error: capabilityErrorText(error, language === 'zh') });
    } finally { operation.current = false; if (alive.current) setPending(false); }
  };
  const cancelRemovalWait = async () => {
    const current = removalPanel?.operation;
    if (current?.phase !== 'waiting' || operation.current || !bridge.pluginRemovalCancelWait) return;
    operation.current = true;
    try {
      const result = await bridge.pluginRemovalCancelWait({ token: current.id });
      if (alive.current) setRemovalPanel(panel => panel?.operation?.id === current.id ? { ...panel, operation: result } : panel);
    } catch (error) {
      if (alive.current) setRemovalPanel(panel => panel?.operation?.id === current.id
        ? { ...panel, error: capabilityErrorText(error, language === 'zh') } : panel);
    } finally { operation.current = false; }
  };
  const watchRemovalId = watchingRemoval?.id, watchPluginId = watchingRemoval?.pluginId, watchPluginName = removalPanel?.name;
  useEffect(() => {
    if (!watchRemovalId || !watchPluginId || !bridge.pluginRemovalOperation) return;
    let listening = true, reading = false;
    const refresh = async () => {
      if (reading) return;
      reading = true;
      try {
        const result = await bridge.pluginRemovalOperation!({ pluginId: watchPluginId });
        if (!listening || result?.id !== watchRemovalId) return;
        setRemovalPanel(panel => panel?.operation?.id === watchRemovalId
          ? { ...panel, operation: result, error: result.phase === 'waiting' ? panel.error : undefined } : panel);
        if (pluginRemovalInProgress(result) || result.phase === 'cancelled') return;
        listening = false;
        setWarnings(result.warnings);
        if (result.installation === 'committed') {
          setSelected(key => key === `i:${watchPluginId}` ? undefined : key);
        }
        const review = result.phase === 'attention';
        setPluginNotice({ id: Date.now(), type: review ? 'warning' : 'success',
          message: result.warnings.includes('capability:plugin-storage-incomplete')
            ? t(`已卸载 ${watchPluginName}，但存储清理未完成`, `${watchPluginName} uninstalled, but storage cleanup is incomplete`)
            : review ? t(`${watchPluginName} 的卸载需要检查`, `Review removal of ${watchPluginName}`)
            : t(`已卸载 ${watchPluginName}`, `${watchPluginName} uninstalled`),
          ...(review ? { actions: [{ label: t('查看', 'View'), onClick: () => { setPluginNotice(null); setRemovalOpen(true); } }] } : {}),
        });
        if (result.installation !== 'unchanged') {
          try { const next = await bridge.capabilityCatalog(); if (alive.current) acceptCatalog(next); await onChanged(); }
          catch (error) { if (alive.current) setError(capabilityErrorText(error, language === 'zh')); }
        }
      } catch {} finally { reading = false; }
    };
    const timer = window.setInterval(() => { if (listening) void refresh(); }, 1000);
    void refresh();
    return () => { listening = false; window.clearInterval(timer); };
  }, [bridge, watchRemovalId, watchPluginId, watchPluginName, language]);
  const applyPreflight = async (pluginId: string, name: string, preflight: PluginUpdatePreflight) => {
    if (!bridge.pluginUpdateApply) return false;
    if (alive.current) {
      setUpdatePanels(current => ({ ...current, [pluginId]: { pluginId, name, preflight, running: true } }));
      setUpdateStates(current => ({ ...current, [pluginId]: { phase: 'assistance', version: preflight.version, detailsAvailable: true } }));
    }
    try {
      const result = await bridge.pluginUpdateApply({ token: preflight.token, release: preflight.readiness === 'needs-release',
        ...(preflight.frontendRunning && { closeFrontend: true }) });
      return acceptOperation(pluginId, name, result);
    } catch (error) {
      // A lost IPC reply is not proof that installation failed. Only accept the
      // operation belonging to this consumed, host-issued preview.
      try {
        const result = await bridge.pluginUpdateOperation?.({ pluginId });
        if (result?.id === preflight.token) return acceptOperation(pluginId, name, result);
      } catch {}
      if (alive.current) {
        const message = pluginUpdateErrorText(error, language === 'zh');
        setUpdatePanels(current => ({ ...current, [pluginId]: { pluginId, name, running: false, error: message } }));
        setUpdateStates(current => ({ ...current, [pluginId]: {
          phase: 'assistance', version: preflight.version, detailsAvailable: true, summary: message,
        } }));
        setUpdatePanelId(pluginId);
      }
      try { const next = await bridge.capabilityCatalog(); if (alive.current) acceptCatalog(next); } catch {}
      return false;
    }
  };
  const updates: PluginUpdatesPresentation | undefined = previewUpdates ?? (catalog?.pluginUpdates ? {
    items: Object.fromEntries(catalog.plugins.map(plugin => {
      const state = plugin.update;
      const saved = updateStates[plugin.id];
      const applicable = saved?.phase === 'updated' ? saved.version === plugin.version && state?.status !== 'available'
        : saved && (saved.version === state?.version || state?.status !== 'available' && saved.version === plugin.version
          && updatePanels[plugin.id]?.operation?.phase === 'attention');
      const reason = state?.reason === 'version'
        ? t('版本号不是有效的语义化版本，不能自动比较。', 'Versions cannot be compared as semantic versions.')
        : state?.reason === 'conflict' ? t('包名或来源有冲突，请先核对市场。', 'Package or source conflicts; review the marketplaces.')
          : t('无法确认原安装来源。请核对市场来源，旧版保持不变。', 'Original source is unconfirmed. Review marketplaces; the installed version is unchanged.');
      return [plugin.id, applicable ? saved : { phase: state?.status ?? 'unavailable',
        version: state?.version ?? plugin.version ?? '', error: state?.status === 'unavailable' ? reason : undefined }];
    })),
    checking: checkingUpdates,
    onCheck: async () => {
      if (operation.current || updateOperation.current || formState.pending) return;
      operation.current = true; setCheckingUpdates(true); setError('');
      try {
        const result = await bridge.capabilityMutate({ action: 'plugin-check-updates' });
        const next = await bridge.capabilityCatalog();
        if (alive.current) {
          setWarnings(result.warnings); acceptCatalog(next);
          setUpdateStates(current => Object.fromEntries(Object.entries(current).filter(([id, state]) =>
            state.phase === 'updated' || state.detailsAvailable && updatePanels[id]?.operation?.phase === 'attention')));
          repositoryQueries.current.clear(); setRepositoryRevision(value => value + 1);
        }
      } finally { operation.current = false; if (alive.current) setCheckingUpdates(false); }
    },
    onUpdate: async pluginId => {
      const plugin = catalog.plugins.find(item => item.id === pluginId), candidate = plugin?.update;
      if (!plugin?.package || candidate?.status !== 'available' || !candidate.ref || !candidate.version) return false;
      const version = candidate.version;
      setUpdateStates(current => ({ ...current, [pluginId]: { phase: nativeUpdates ? 'checking' : 'applying', version } }));
      try {
        if (nativeUpdates) {
          const preflight = await bridge.pluginUpdatePreflight!({ id: pluginId, ref: plugin.package.ref, candidate: candidate.ref });
          const setup = preflight.changes.some(change => ['configuration-added', 'host-reconfigure', 'host-retained', 'capability-added'].includes(change.code));
          const local = catalog.available.some(item => item.localSource && item.package?.ref === candidate.ref);
          if (preflight.readiness === 'ready' && !preflight.frontendRunning && !setup && !local)
            return await applyPreflight(pluginId, plugin.name, preflight);
          if (alive.current) {
            setUpdatePanels(current => ({ ...current, [pluginId]: { pluginId, name: plugin.name, preflight, running: false } }));
            setUpdateStates(current => ({ ...current, [pluginId]: { phase: preflight.readiness === 'blocked' ? 'blocked' : 'assistance',
              version, detailsAvailable: true, summary: preflight.frontendRunning && preflight.readiness !== 'blocked'
                ? t('更新前需要关闭此插件的后台服务', 'This plugin’s background service must stop before updating')
                : local && preflight.readiness === 'ready' && !setup
                ? t('确认安装本地变更', 'Confirm local changes') : preflight.status === 'compatible' && !setup
                ? t('查看阻塞原因与处理方式', 'Review blockers and next steps')
                : preflight.changes.map(change => pluginUpdateChangeText(change.code, language === 'zh', change.field)).join('; ') } }));
            setUpdatePanelId(pluginId);
          }
          return false;
        }
        const result = await bridge.capabilityMutate({ action: 'plugin-update', id: pluginId,
          ref: plugin.package.ref, candidate: candidate.ref });
        try { const next = await bridge.capabilityCatalog(); if (alive.current) acceptCatalog(next); }
        catch (error) { if (alive.current) setError(capabilityErrorText(error, language === 'zh')); }
        if (alive.current) {
          setWarnings(result.warnings);
          const restartRequired = Boolean(runtimeId) && capabilityNeedsIdle({
            action: 'plugin-update', id: pluginId, ref: plugin.package!.ref, candidate: candidate.ref!,
          }, catalog);
          setUpdateStates(current => ({ ...current, [pluginId]: { phase: 'updated', version, restartRequired } }));
        }
        return true;
      } catch (error) {
        if (alive.current) {
          const configurationMismatch = nativeUpdates && /capability:update-configuration-mismatch(?![a-z-])/u.test(String(error));
          const message = pluginUpdateErrorText(error, language === 'zh');
          if (configurationMismatch) {
            setUpdatePanels(current => ({ ...current, [pluginId]: { pluginId, name: plugin.name, version,
              running: false, error: message, checkUnavailable: true } }));
            setUpdatePanelId(pluginId);
            setUpdateStates(current => ({ ...current, [pluginId]: { phase: 'assistance', version,
              detailsAvailable: true, summary: message } }));
          } else setUpdateStates(current => ({ ...current, [pluginId]: { phase: 'failed', version, error: message } }));
        }
        // A rejected native operation may invalidate opaque package references.
        // Rebind retry to a fresh catalog without discarding the failure message.
        try { const next = await bridge.capabilityCatalog(); if (alive.current) acceptCatalog(next); } catch {}
        return false;
      }
    },
  } : undefined);
  const isPreinstalledMarketEntry = entry?.available?.runtimePreinstalled === true;
  const isInstalledStepPage = entry?.installed?.id === 'steppage';
  const isStepPage = isPreinstalledMarketEntry || isInstalledStepPage;
  const isPreinstalledStepPage = isPreinstalledMarketEntry || Boolean(isInstalledStepPage && preinstalledStepPage);
  const isCustomBackground = entry?.installed?.package?.hostConfiguration === 'custom-background-v1';
  const updating = Boolean(updates && Object.values(updates.items).some(pluginUpdatePending));
  const operationLocked = pending || loading || formState.pending || updating || updateBusy || Boolean(updates?.checking);
  const locked = busy || operationLocked;
  const mutationLocked = (input: CapabilityMutation) => operationLocked || busy && capabilityNeedsIdle(input, catalog);
  const installLocked = (item: Entry) => !item.available || mutationLocked({ action: 'plugin-install',
    name: item.available.name, marketplace: item.available.marketplace, ref: item.package?.ref });
  const updateLocked = (plugin: CapabilityPlugin) => nativeUpdates
    ? Boolean(!updatePanels[plugin.id] && operationLocked)
    : mutationLocked({
    action: 'plugin-update', id: plugin.id, ref: plugin.package?.ref ?? '', candidate: plugin.update?.ref ?? '',
  });
  const configurationPackage = entry?.installed?.package;
  const webui = !entry?.available?.blocked && configurationPackage?.provenance === 'recorded'
    && bridge.pluginWebuiService && onOpenWebui ? configurationPackage.webui : undefined;
  const frontendPackage = bridge.pluginFrontend && !entry?.available?.blocked && configurationPackage?.provenance === 'recorded'
    && configurationPackage.frontends?.length ? configurationPackage : undefined;
  const packagedEntries = frontendPackage?.frontends ?? [];
  const frontendCount = packagedEntries.length + (webui ? 1 : 0);
  const singleStatic = frontendCount === 1 && packagedEntries.length === 1 ? packagedEntries[0] : undefined;
  const destinations = singleStatic?.surfaces.filter(surface =>
    surface === 'sidebar' ? Boolean(onOpenFrontendSidebar) : surface !== 'floating' || bridge.platform === 'win32');
  const openFrontendShortcut = async (web: boolean) => {
    if (!configurationPackage || openingWebui || operationLocked) return;
    if (!web && (!singleStatic || destinations?.length !== 1)) { setDetailTab('frontends'); return; }
    setFrontendFailure(undefined);
    setOpeningWebui(true);
    try {
      const ref = configurationPackage.ref;
      const surface = destinations?.[0];
      if (web && onOpenWebui) await onOpenWebui(ref);
      else if (surface === 'sidebar' && singleStatic) await onOpenFrontendSidebar?.(ref, singleStatic.id);
      else if (surface && singleStatic) await bridge.pluginFrontend?.({ action: 'open', ref, entry: singleStatic.id, surface });
    }
    catch (failure) {
      setFrontendFailure({ ref: configurationPackage.ref, message: capabilityErrorText(failure, language === 'zh') });
      setDetailTab('frontends');
    } finally { setOpeningWebui(false); }
  };
  const configurationLocked = operationLocked || busy && Boolean(configurationPackage?.hostSettingsAvailable);
  const hasConfigurationForm = Boolean(configurationPackage?.configurationAvailable || configurationPackage?.hostSettingsAvailable);
  const canEditConfiguration = Boolean(hasConfigurationForm && formState.ready);
  const refresh = async (refreshRepositories = false) => {
    if (operation.current) return;
    operation.current = true; setLoading(true); setError('');
    try {
      const value = await bridge.capabilityCatalog();
      if (alive.current) {
        acceptCatalog(value);
        if (refreshRepositories) { repositoryQueries.current.clear(); setRepositoryRevision(value => value + 1); }
      }
    }
    catch (error) { if (alive.current) setError(capabilityErrorText(error, language === 'zh'), refreshRepositories); }
    finally { operation.current = false; if (alive.current) setLoading(false); }
  };
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, [bridge]);
  useEffect(() => bridge.onEvent?.(event => {
    if (event.type !== 'desktop_local_source_changed') return;
    if (event.failed) setError(t(`本地来源 ${event.name} 刷新失败，请检查目录后重试。`, `Could not refresh ${event.name}. Check the folder and retry.`));
    else setLocalRevision(value => value + 1);
  }), [bridge, language]);
  useEffect(() => {
    if (!active || !localRevision || operationLocked || formState.dirty || confirmation || updatePanelId) return;
    setLocalRevision(0);
    void refresh();
  }, [active, localRevision, operationLocked, formState.dirty, confirmation, updatePanelId]);
  useEffect(() => {
    const previous = observedMcp.current;
    observedMcp.current = { active, bridge, key: mcpKey };
    // The first settings snapshot hydrates props; catalog reads already use current main-process settings.
    if (active && previous?.active && previous.bridge === bridge && previous.key !== undefined
      && mcpKey !== undefined && previous.key !== mcpKey) setMcpRevision(value => value + 1);
  }, [active, bridge, mcpKey]);
  useEffect(() => {
    if (!nativeUpdates || !catalog) return;
    let valid = true;
    for (const plugin of catalog.plugins) {
      if (updateRequests.current.has(plugin.id)) continue;
      const request = Symbol(plugin.id);
      updateRequests.current.set(plugin.id, request);
      void bridge.pluginUpdateOperation!({ pluginId: plugin.id }).then(result => {
        if (!valid || !alive.current || updateRequests.current.get(plugin.id) !== request || !result
          || result.pluginId !== plugin.id || result.phase === 'done') return;
        const current = latestCatalog.current?.plugins.find(item => item.id === plugin.id);
        if (!current || result.version !== current.version && result.version !== current.update?.version) return;
        const running = result.phase !== 'attention';
        setUpdatePanels(panels => updateRequests.current.get(plugin.id) !== request || panels[plugin.id] ? panels
          : { ...panels, [plugin.id]: { pluginId: plugin.id, name: current.name, operation: result, running } });
        setUpdateStates(states => ({ ...states, [plugin.id]: {
          phase: result.installation === 'committed' ? 'updated' : 'assistance', version: result.version,
          detailsAvailable: true, summary: result.error ? pluginUpdateErrorText(result.error, language === 'zh') : undefined,
        } }));
        setWarnings(result.warnings, false);
        if (running) setUpdateBusy(true);
        if (running || result.installation !== 'committed') setUpdatePanelId(plugin.id);
      }).catch(() => {});
    }
    return () => { valid = false; };
  }, [bridge, nativeUpdates, Boolean(catalog)]);
  useEffect(() => {
    // MCP edits can happen in Settings while this view retains its local draft.
    if (!active) return;
    let valid = true;
    const read = async () => { if (valid && alive.current) await refresh(); };
    // Wait for the previous activation read; cancel queued work once hidden.
    const previous = activationRefresh.current;
    const request = previous ? previous.then(read, read) : read();
    activationRefresh.current = request;
    const settled = () => { if (activationRefresh.current === request) activationRefresh.current = undefined; };
    void request.then(settled, settled);
    return () => { valid = false; };
  }, [active, bridge, mcpRevision]);
  useEffect(() => {
    if (!target || target.page !== 'plugins') return;
    if (target.pluginId && !catalog) return;
    navigate(() => {
      setSelected(target.pluginId && catalog?.plugins.some(plugin => plugin.id === target.pluginId) ? `i:${target.pluginId}` : undefined);
      setDetailTab(target.detail ?? 'config');
      setFormState({ dirty: false, pending: false, ready: false });
      setTab(target.tab ?? 'installed'); setQuery(target.query ?? ''); setAdding(Boolean(target.source)); setSource(target.source ?? '');
    });
  }, [target, Boolean(catalog)]);
  useEffect(() => {
    if (!active || !runtimeId || !entry?.installed) { setLive(undefined); return; }
    let valid = true, running = false;
    const poll = async () => {
      if (running) return; running = true;
      try { const summary = await bridge.summary(runtimeId); if (valid) setLive({ runtimeId, servers: summary.mcp }); }
      catch { if (valid) setLive(undefined); }
      finally { running = false; }
    };
    void poll(); const timer = setInterval(() => void poll(), 3000);
    return () => { valid = false; clearInterval(timer); };
  }, [active, runtimeId, entry?.installed?.id, bridge]);
  useEffect(() => {
    if (!active) return;
    if (selected) heading.current?.focus({ preventScroll: true });
    else listTrigger.current?.focus({ preventScroll: true });
  }, [selected, active]);
  useEffect(() => {
    if (confirmation) {
      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.current?.showModal();
    } else if (dialog.current?.open) {
      dialog.current.close(); returnFocus.current?.focus({ preventScroll: true });
    }
  }, [confirmation]);
  useEffect(() => { if (!active) setConfirmation(undefined); }, [active]);
  useEffect(() => {
    if (!nativeUpdates || !updateBusy) return;
    let valid = true;
    const running = Object.values(updatePanels).find(panel => panel.running);
    if (!running) return;
    const token = running.preflight?.token ?? running.operation?.id;
    const version = running.preflight?.version ?? running.operation?.version;
    const request = updateRequests.current.get(running.pluginId);
    const poll = () => void bridge.pluginUpdateOperation!({ pluginId: running.pluginId }).then(result => {
      if (!valid || !result || result.id !== token || result.pluginId !== running.pluginId || result.version !== version
        || updateRequests.current.get(running.pluginId) !== request) return;
      setUpdatePanels(current => {
        const panel = current[running.pluginId];
        return panel?.running && (panel.preflight?.token ?? panel.operation?.id) === token
          ? { ...current, [running.pluginId]: { ...panel, operation: result } } : current;
      });
      if (!running.preflight && ['done', 'attention'].includes(result.phase)) {
        void acceptOperation(running.pluginId, running.name, result).then(async committed => {
          if (committed && alive.current) await onChanged();
        }).catch(error => { if (alive.current) setError(capabilityErrorText(error, language === 'zh')); })
          .finally(() => {
            if (alive.current && updateRequests.current.get(running.pluginId) === request) setUpdateBusy(false);
          });
      }
    }).catch(() => {});
    poll(); const timer = setInterval(poll, 500);
    return () => { valid = false; clearInterval(timer); };
  }, [bridge, nativeUpdates, updateBusy, Object.values(updatePanels).find(panel => panel.running)?.pluginId]);
  const detailOperation = updatePanelId ? updatePanels[updatePanelId]?.operation : undefined;
  const attentionOperationId = detailOperation?.phase === 'attention' && detailOperation.installation === 'committed'
    ? detailOperation.id : undefined;
  useEffect(() => {
    if (!active || !nativeUpdates || !updatePanelId || !attentionOperationId) return;
    const pluginId = updatePanelId, request = updateRequests.current.get(pluginId);
    let current = true;
    void bridge.pluginUpdateOperation!({ pluginId }).then(result => {
      if (!current || result?.id !== attentionOperationId || result.pluginId !== pluginId
        || updateRequests.current.get(pluginId) !== request) return;
      setUpdatePanels(panels => {
        const panel = panels[pluginId];
        return panel?.operation?.id === result.id && panel.operation.version === result.version
          ? { ...panels, [pluginId]: { ...panel, operation: result } } : panels;
      });
    }).catch(() => {});
    return () => { current = false; };
  }, [active, nativeUpdates, bridge, updatePanelId, attentionOperationId]);
  const navigate = (action: () => void) => {
    if (pending || formState.pending || updating || updateBusy || checkingUpdates) return;
    if (hasConfigurationForm && formState.dirty) setConfirmation({ title: t('放弃未保存的插件配置？', 'Discard unsaved plugin configuration?'), action });
    else action();
  };
  const choose = (item: Entry, trigger?: HTMLButtonElement, page = 'config') => navigate(() => {
    if (trigger) listTrigger.current = trigger;
    setSelected(item.key); setDetailTab(page);
    setFormState({ dirty: false, pending: false, ready: false });
  });
  const perform = async (input: CapabilityMutation) => {
    if (operation.current || mutationLocked(input)) return;
    operation.current = true; setPending(true); setError('');
    setObservationRevision(value => value + 1);
    try {
      const result = await bridge.capabilityMutate(input);
      if (!alive.current) return;
      setWarnings(result.warnings);
      if (capabilityNeedsIdle(input, catalog) || input.action === 'plugin-install'
        || input.action === 'plugin-toggle' || input.action === 'mcp-toggle') setChanged(true);
      if (input.action === 'plugin-remove') { setSelected(undefined); setFormState({ dirty: false, pending: false, ready: false }); }
      if (input.action === 'marketplace-add') { setAdding(false); setSource(''); }
      const next = await bridge.capabilityCatalog();
      if (alive.current) {
        acceptCatalog(next);
        if (input.action === 'marketplace-local' && ['scan', 'folder'].includes(input.mode)
          && next.available.some(item => item.localSource && !item.installed)) {
          setTab('discover'); setQuery('');
        }
        if (input.action === 'plugin-install') {
          const added = next.available.find(item => item.name === input.name && item.marketplace === input.marketplace);
          if (added?.installedId) { setSelected(`i:${added.installedId}`);
            setDetailTab(next.plugins.find(plugin => plugin.id === added.installedId)?.package?.desktop ? 'about' : 'config'); }
        }
      }
      await onChanged();
    } catch (error) {
      if (alive.current) setError(capabilityErrorText(error, language === 'zh'));
      // Even a failed worker mutation can retire document references.
      try { const next = await bridge.capabilityCatalog(); if (alive.current) acceptCatalog(next); } catch {}
    }
    finally { operation.current = false; if (alive.current) { setPending(false); setObservationRevision(value => value + 1); } }
  };
  const restart = async () => {
    if (operation.current || locked || !runtimeId) throw new Error('Session restart unavailable');
    operation.current = true; setPending(true); setError('');
    try {
      const restarted = await onRestart();
      if (restarted && alive.current) {
        setChanged(false); setLive(undefined); setUpdateStates({}); setObservationRevision(value => value + 1);
      }
      return restarted;
    } finally { operation.current = false; if (alive.current) setPending(false); }
  };
  const stepPagePrepared = async () => {
    setChanged(true); await onChanged();
    const next = await bridge.capabilityCatalog();
    if (!alive.current) return;
    acceptCatalog(next);
  };
  const servers = (plugin: CapabilityPlugin) => catalog?.mcp.filter(server => server.pluginId === plugin.id) ?? [];
  const nativeReloads = Boolean(bridge.pluginReloadStart && bridge.pluginReloadState && bridge.pluginReloadCancel);
  const canReload = (plugin: CapabilityPlugin) => nativeReloads && plugin.package?.provenance === 'recorded' && servers(plugin).length > 0;
  const reloadControl = (plugin: CapabilityPlugin) => canReload(plugin) && plugin.package
    ? <PluginReloadControl bridge={bridge as PluginCenterBridge & PluginReloadBridge}
      plugin={{ id: plugin.id, name: plugin.name, ref: plugin.package.ref }} language={language} active={active}
      disabled={operationLocked || formState.dirty}
      disabledReason={formState.dirty ? t('请先保存或放弃配置更改', 'Save or discard configuration edits first')
        : operationLocked ? t('插件操作处理中，请稍候', 'A plugin operation is in progress') : undefined}
      onFinished={state => {
        const failed = state.sessions.filter(item => item.phase === 'failed').length;
        const loaded = state.sessions.filter(item => item.phase === 'applied').length;
        const skipped = state.sessions.filter(item => item.phase === 'cancelled'
          && (item.reason === 'external' || item.reason === 'remote-attached')).length;
        if (failed) setPluginNotice({ id: Date.now(), type: 'warning',
          message: t(`${plugin.name} 有 ${failed} 个实例重载失败`, `${plugin.name}: ${failed} instance${failed === 1 ? '' : 's'} failed to reload`) });
        else if (skipped) setPluginNotice({ id: Date.now(), type: 'warning',
          message: t(`${plugin.name} 已跳过 ${skipped} 个受保护的会话`, `${plugin.name}: skipped ${skipped} protected session${skipped === 1 ? '' : 's'}`) });
        else if (loaded && loaded === state.sessions.length)
          setPluginNotice({ id: Date.now(), type: 'success', message: t(`${plugin.name} 已重载`, `${plugin.name} reloaded`) });
        if (!failed && !loaded) return;
        setLive(undefined); setObservationRevision(value => value + 1);
        void onChanged().catch(error => setError(capabilityErrorText(error, language === 'zh')));
      }} onError={message => setPluginNotice({ id: Date.now(), type: 'warning', message })}
      onSession={onOpenSession ? sessionId => navigate(() => { void onOpenSession(sessionId); }) : undefined}
      onRemote={onOpenRemote ? () => navigate(onOpenRemote) : undefined}/>
    : null;
  const toggle = (plugin: CapabilityPlugin) => {
    if (plugin.package?.hostConfiguration === 'custom-background-v1') return null;
    const owned = servers(plugin);
    if (!owned.length) return null;
    return <button type="button" role="switch" className={`cap-switch${owned.length && owned.every(server => server.enabled) ? ' on' : ''}`}
      aria-label={t(`启用 ${plugin.name} 服务`, `Enable ${plugin.name} services`)}
      aria-checked={owned.length > 0 && owned.every(server => server.enabled)}
      disabled={operationLocked || !owned.length || owned.some(server => !server.configurable)}
      onClick={() => void perform({ action: 'plugin-toggle', id: plugin.id, enabled: !owned.every(server => server.enabled) })}><span/></button>;
  };
  const statusLabel = (plugin: CapabilityPlugin, hideToggleLabel: boolean, compactCard: boolean) => {
    if (plugin.package?.hostConfiguration === 'custom-background-v1')
      return !backgroundState?.available ? t('本机外观', 'Local appearance') : backgroundState.issue ? t('图片不可用', 'Image unavailable')
        : !backgroundState.image ? t('尚未选择图片', 'No image selected')
          : backgroundState.options.enabled ? t('背景已启用', 'Background enabled') : t('跟随主题', 'Following theme');
    const owned = servers(plugin);
    const observed = startup && startup.runtimeId === runtimeId
      ? startup.tools.filter(tool => owned.some(server => server.name === tool.name)) : [];
    if (observed.some(tool => tool.cleanupConfirmed === false)) return t('当前会话清理未确认', 'Current session cleanup unconfirmed');
    if (observed.some(tool => tool.status === 'failed')) return t('当前会话不可用', 'Unavailable in current session');
    if (!owned.length) return compactCard ? undefined : t('无 MCP 服务', 'No MCP services');
    if (owned.every(server => server.enabled)) return hideToggleLabel || compactCard ? undefined : { toggle: t('服务已启用', 'Services enabled') };
    if (owned.every(server => !server.enabled)) return hideToggleLabel ? undefined : { toggle: t('服务已停用', 'Services disabled') };
    return t('部分服务启用', 'Some services enabled');
  };
  const renderStatus = (plugin: CapabilityPlugin, inCard = false, compactCard = false) => {
    const update = inCard ? updates?.items[plugin.id] : undefined;
    const hideToggleLabel = Boolean(update && !['current', 'unavailable', 'updated'].includes(update.phase));
    const label = statusLabel(plugin, hideToggleLabel, compactCard);
    if (!label) return null;
    const failed = startup?.runtimeId === runtimeId
      && startup?.tools.some(tool => tool.status === 'failed' && servers(plugin).some(server => server.name === tool.name));
    if (typeof label !== 'string') return <span className="pc-status" lang={language} data-toggle-label>{label.toggle}</span>;
    return <span className={failed ? 'pc-status pc-status-unavailable' : 'pc-status'}>{label}</span>;
  };
  const confirmInstall = (item: Entry) => {
    if (!item.available || installLocked(item) || item.available.installed || item.available.blocked) return;
    const available = item.available;
    setConfirmation({
      title: t(`安装 ${item.name}？`, `Install ${item.name}?`),
      source: t(`市场：${available.marketplace} · 包：${available.name}${item.version ? ` · v${item.version}` : ''}`,
        `Marketplace: ${available.marketplace} · Package: ${available.name}${item.version ? ` · v${item.version}` : ''}`),
      description: t(
        '第三方插件可能运行本机程序、访问文件与网络，并使用收费服务。市场收录和完整性校验不代表安全认证，DFSC 不提供恶意插件沙箱。仅安装你信任的插件。',
        'Third-party plugins may run local programs, access files and networks, and use paid services. Marketplace listing and integrity checks are not security certification. DFSC does not sandbox malicious plugins. Install only plugins you trust.'),
      confirmLabel: t('安装插件', 'Install plugin'), install: true,
      action: () => void perform({ action: 'plugin-install', name: available.name,
        marketplace: available.marketplace, ref: item.package?.ref }),
    });
  };
  const matches = (item: Entry) => `${item.name} ${item.description ?? ''} ${item.installed?.id ?? item.available?.name ?? ''} ${item.source ?? ''} ${pluginClassificationText(item.package)} ${pluginMarketplaceSearchText(item.package)}`.toLocaleLowerCase().includes(query.toLocaleLowerCase());
  const shown = (tab === 'installed' || tab === 'access' ? installed : available).filter(matches);
  const compact = installedCardLayout === 'compact' && tab === 'installed';
  const repositoryEntries = entry ? [entry] : tab === 'sources' || tab === 'access' ? [] : shown;
  const repositoryKey = JSON.stringify(repositoryEntries.filter(item => item.repository && item.package)
    .map(item => [item.repository, item.package!.ref]));
  useEffect(() => {
    if (!active) return;
    let valid = true;
    const queue = [...new Map(repositoryEntries.filter(item => item.repository && item.package)
      .map(item => [item.repository!, item])).values()];
    const worker = async () => {
      while (valid && queue.length) {
        const item = queue.shift()!, repository = item.repository!;
        if (item.package?.stars?.status === 'fresh') continue;
        let request = repositoryQueries.current.get(repository);
        if (!request) {
          request = bridge.pluginRepositoryInfo({ ref: item.package!.ref, refresh: true }).catch(() =>
            item.package?.stars?.count !== undefined ? { ...item.package.stars, status: 'stale' as const } : { status: 'unavailable' as const })
            .then(stars => { repositorySnapshots.current.set(repository, stars); return stars; });
          repositoryQueries.current.set(repository, request);
        }
        const stars = await request;
        if (valid && alive.current) setCatalog(current => current && ({ ...current,
          plugins: current.plugins.map(plugin => plugin.repository === repository && plugin.package ? { ...plugin, package: { ...plugin.package, stars } } : plugin),
          available: current.available.map(plugin => plugin.repository === repository && plugin.package ? { ...plugin, package: { ...plugin.package, stars } } : plugin),
        }));
      }
    };
    // Opening the plugin view opts into public repository metadata, never a model request.
    void worker(); void worker();
    return () => { valid = false; };
  }, [active, bridge, repositoryKey, repositoryRevision]);
  const back = () => navigate(() => { setSelected(undefined); setFormState({ dirty: false, pending: false, ready: false }); });
  const navigateUpdate = (action: () => void) => navigate(() => {
    if (hasConfigurationForm && formState.dirty) {
      setFormState({ dirty: false, pending: false, ready: false });
      setConfigurationRevision(value => value + 1);
    }
    action();
  });
  const updatePlugin = (pluginId: string) => {
    const panel = updatePanels[pluginId];
    const candidate = catalog?.plugins.find(item => item.id === pluginId)?.update;
    if (panel && (panel.running || panel.operation?.installation === 'unknown'
      || updates?.items[pluginId]?.detailsAvailable
      || panel.operation?.installation === 'committed' && candidate?.status !== 'available')) {
      setUpdatePanelId(pluginId); return;
    }
    navigateUpdate(() => {
    const plugin = catalog?.plugins.find(item => item.id === pluginId);
    if (!updates || !plugin || updateLocked(plugin) || updateOperation.current) return;
    updateRequests.current.set(pluginId, Symbol(pluginId));
    setUpdatePanels(current => { const next = { ...current }; delete next[pluginId]; return next; });
    updateOperation.current = true; setUpdateBusy(true);
    void updates.onUpdate(pluginId).then(async success => {
      if (!success || !alive.current) return;
      if (!nativeUpdates) setChanged(true);
      if (previewUpdates) await refresh();
      await onChanged();
    }).catch(error => { if (alive.current) setError(capabilityErrorText(error, language === 'zh')); })
      .finally(() => { updateOperation.current = false; if (alive.current) setUpdateBusy(false); });
    });
  };
  const continueUpdate = () => navigateUpdate(() => {
    const panel = updatePanelId ? updatePanels[updatePanelId] : undefined;
    if (!panel?.preflight || panel.preflight.readiness === 'blocked' || updateOperation.current) return;
    updateRequests.current.set(panel.pluginId, Symbol(panel.pluginId));
    updateOperation.current = true; setUpdateBusy(true);
    void applyPreflight(panel.pluginId, panel.name, panel.preflight).then(async success => {
      if (success) await onChanged();
    }).catch(error => {
      if (alive.current) {
        setError(capabilityErrorText(error, language === 'zh'));
        setUpdatePanels(current => ({ ...current, [panel.pluginId]: { ...current[panel.pluginId], running: false } }));
      }
    }).finally(() => { updateOperation.current = false; if (alive.current) setUpdateBusy(false); });
  });
  const recheckUpdate = () => navigateUpdate(() => {
    if (!updatePanelId || updateOperation.current) return;
    const pluginId = updatePanelId;
    updateRequests.current.set(pluginId, Symbol(pluginId));
    setUpdatePanelId(undefined);
    setUpdatePanels(current => { const next = { ...current }; delete next[pluginId]; return next; });
    updateOperation.current = true; setUpdateBusy(true);
    void updates?.onUpdate(pluginId).then(async success => { if (success) await onChanged(); })
      .catch(error => setError(capabilityErrorText(error, language === 'zh')))
      .finally(() => { updateOperation.current = false; if (alive.current) setUpdateBusy(false); });
  });
  const tabs: [PluginTab | 'access' | 'native-step', string][] = [['installed', t('已安装', 'Installed')], ['discover', t('发现', 'Discover')], ['sources', t('市场来源', 'Marketplaces')]];
  if (bridge.nativeStepMarket) tabs.push(['native-step', t('原生 Step 扩展', 'Native Step extensions')]);
  if (bridge.pluginPermissions && bridge.modelServicesSettings && bridge.saveModelServices)
    tabs.push(['access', t('权限与额度', 'Permissions & usage')]);
  const communityMarketplace = catalog?.marketplaces.find(isCommunityMarketplace);
  const marketplaceRows = [{ market: communityMarketplace, community: true },
    ...(catalog?.marketplaces ?? [])
      .filter(market => market !== communityMarketplace && `${market.name} ${market.origin ?? ''}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
      .map(market => ({ market, community: false }))];
  const hooksPackage = entry?.installed?.package;
  const showHooksTab = Boolean(hooksPackage?.hooksAvailable || hooksPackage?.hooksRuntimeAvailable || hooksPackage?.hooksIssue);
  const showPermissions = Boolean(bridge.pluginPermissions && (hasPluginPermissions(configurationPackage)
    || configurationPackage?.provenance === 'recorded' && configurationPackage.webui?.storage));
  const detailTabs = [['about', t('使用说明', 'Guide')], ['config', t('配置', 'Configuration')],
    ...(!isCustomBackground ? [['capabilities', t('能力', 'Capabilities')]] : []),
    ...(showHooksTab ? [['hooks', 'Hooks']] : []),
    ...(frontendCount ? [['frontends', t('前端', 'Frontends')]] : []),
    ...(showPermissions ? [['permissions', t('权限', 'Permissions')]] : []),
    ...(entry?.package?.documentation.changelog ? [['updates', t('更新记录', 'Changelog')]] : [])];
  useEffect(() => {
    if (detailTab === 'updates' && !entry?.package?.documentation.changelog) setDetailTab('about');
    if (detailTab === 'capabilities' && isCustomBackground) setDetailTab('config');
    if (detailTab === 'hooks' && !showHooksTab) setDetailTab('config');
    if (detailTab === 'frontends' && !frontendCount) setDetailTab('about');
    if (detailTab === 'permissions' && !showPermissions) setDetailTab('about');
  }, [entry?.package?.documentation.changelog, detailTab, isCustomBackground, showHooksTab, frontendCount, showPermissions]);
  const tabKeyboard = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]'));
    const current = buttons.findIndex(button => button === document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : (current + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
    event.preventDefault(); buttons[next]?.click(); buttons[next]?.focus();
  };
  const messages = active && <PluginCatalogMessages language={language} error={messageError} warnings={warnings}
    catalogWarnings={catalog?.warnings} revision={messageRevision}/>;
  return <section className="plugin-center pc-center workbench-surface" aria-label={t('插件中心', 'Plugin center')} data-level={entry ? 'detail' : 'catalog'} hidden={!active}>
    {!entry && <WorkbenchHeading className="pc-page-header" icon={Plug} title={t('插件', 'Plugins')}
      backLabel={t('返回会话', 'Back to conversation')} onBack={onBack}
      badge={catalog && <span className="workbench-count">{installed.length}</span>}>
      <div className="workbench-filters pc-catalog-toolbar">
        <div className="workbench-segmented pc-catalog-tabs" role="tablist" aria-label={t('插件目录', 'Plugin catalog')} onKeyDown={tabKeyboard}>
          {tabs.map(([value, label]) => <button type="button" key={value} role="tab" id={`${id}-${value}`} aria-selected={tab === value}
            tabIndex={tab === value ? 0 : -1} aria-controls={`${id}-catalog`} onClick={() => setTab(value)}>{label}</button>)}
        </div>
        {messages}
      </div>
      {tab !== 'native-step' && <div className="workbench-actions">
        <WorkbenchSearch label={t('搜索插件', 'Search plugins')} clearLabel={t('清空搜索', 'Clear search')} value={query} onChange={setQuery}/>
        {updates ? <button type="button" className="pc-check-updates" disabled={operationLocked || updates.checking}
          aria-label={t('检查插件更新', 'Check plugin updates')} data-tooltip={t('检查插件更新', 'Check plugin updates')}
          onClick={() => navigate(() => void updates.onCheck()
            .catch(error => { if (alive.current) setError(capabilityErrorText(error, language === 'zh')); }))}>
          <RefreshCw size={14} className={updates.checking || pending ? 'pc-spin' : undefined}/>
          <span>{updates.checking ? t('正在检查', 'Checking') : t('检查更新', 'Check updates')}</span></button>
          : <IconButton title={t('刷新插件目录', 'Refresh plugins')} disabled={pending || loading}
            onClick={() => void refresh(true)}><RefreshCw size={16} className={loading || pending ? 'pc-spin' : undefined}/></IconButton>}
      </div>}
    </WorkbenchHeading>}
    {entry && <>
      {pending && <p className="cap-pending" role="status"><LoaderCircle size={14} className="pc-spin"/>{t('正在处理', 'Working')}</p>}
      {error && <div className="cap-error" role="alert">{error}</div>}
      {!!warnings.length && <ul className="cap-notes">{warnings.map((value, index) => <li key={index}>{capabilityWarningText(value, language === 'zh')}</li>)}</ul>}
    </>}
    {!entry ? <div className="pc-catalog-page workbench-scroll-frame">
      <div ref={catalogScroll} id={`${id}-catalog-scroll`} className="workbench-scroll pc-catalog-scroll" aria-busy={pending || undefined}>
        <div className="workbench-column pc-catalog-content">
      {active && <RuntimeStartupStatus key={`${startup?.runtimeId}:${startup?.sessionId}:${startup?.startupEpoch}`}
        state={startup} language={language} disabled={locked || Boolean(startupDisabled)}
        settings={() => onManageMcp()}
        onStepPageSetup={preinstalledStepPage ? trigger => choose(preinstalledStepPage, trigger) : undefined}
        reconnect={runtimeId ? () => { void restart().catch(error => setError(capabilityErrorText(error, language === 'zh'))); } : undefined}/>}
      <div className="pc-catalog-body" data-tab={tab} id={`${id}-catalog`} role="tabpanel" aria-labelledby={`${id}-${tab}`}>
        {tab === 'native-step' ? active && bridge.nativeStepMarket &&
          <NativeStepMarket invoke={bridge.nativeStepMarket} language={language} openSession={onOpenSession}/>
          : !catalog ? <div className="pc-list-empty">{loading ? t('加载中', 'Loading') : <button onClick={() => void refresh()}>{t('重试', 'Retry')}</button>}</div>
          : tab === 'access' ? active && <PluginAccess key={runtimeId} language={language} bridge={bridge} locked={operationLocked}
            plugins={shown.flatMap(item => item.installed ? [item.installed] : [])}
            open={(plugin, trigger) => choose(installed.find(item => item.installed === plugin)!, trigger, 'permissions')}/>
          : tab === 'sources' ? <div className="pc-sources">
            <div className="pc-section-title pc-local-actions">
              <h3>{t('本地插件', 'Local plugins')}</h3>
              <button disabled={operationLocked} onClick={() => void perform({ action: 'marketplace-local', mode: 'open' })}><FolderOpen size={15}/>{t('打开目录', 'Open folder')}</button>
              <button disabled={operationLocked} onClick={() => void perform({ action: 'marketplace-local', mode: 'scan' })}><RefreshCw size={15}/>{t('扫描目录', 'Scan folder')}</button>
              <button disabled={operationLocked} onClick={() => void perform({ action: 'marketplace-local', mode: 'folder' })}><FolderPlus size={15}/>{t('从文件夹添加', 'Add from folder')}</button>
            </div>
            <div className="pc-section-title"><h3>{t('市场来源', 'Marketplaces')}</h3><button disabled={operationLocked} onClick={() => setAdding(!adding)}><Plus size={15}/>{t('添加市场', 'Add marketplace')}</button></div>
            {adding && <form className="pc-source-form" onSubmit={event => { event.preventDefault(); void perform({ action: 'marketplace-add', source }); }}>
              <label>{t('市场来源', 'Marketplace source')}<input autoFocus required value={source} disabled={operationLocked} placeholder="owner/repo" onChange={event => setSource(event.target.value)}/></label>
              <button type="button" disabled={pending} onClick={() => setAdding(false)}>{t('取消', 'Cancel')}</button><button className="primary" disabled={operationLocked || !source.trim()}><Plus size={14}/>{t('添加', 'Add')}</button></form>}
            {marketplaceRows.map(({ market, community }) => {
              const title = community ? t('DFSC 社区市场', 'DFSC Community Marketplace') : market?.name;
              return <div className={`pc-source-row${community ? ' pc-community-source' : ''}`} key={community ? 'community' : `market:${market?.name}`}>
                {community ? <img className="pc-community-mark" src={communityMarketplaceMark} alt="" width="20" height="20"/> : market?.kind === 'local' ? <FolderOpen size={20}/> : <Globe size={20}/>}
                <div><strong>{title}</strong><small>{community ? communityMarketplaceSource.slice('https://'.length, -'.git'.length)
                  : market?.kind === 'local' ? !market.localType ? t('尚未关联原目录', 'Original folder not linked')
                    : market.localType === 'default' ? t('默认插件目录', 'Default plugin folder')
                    : market.localType === 'folder' ? t('本地插件', 'Local plugin') : t('本地市场', 'Local marketplace')
                  : market?.origin ?? t('随运行时提供', 'Provided by runtime')}</small></div>
                {!market ? <button type="button" className="primary pc-community-add" disabled={operationLocked}
                  onClick={() => void perform({ action: 'marketplace-add', source: communityMarketplaceSource })}>
                  <Plus size={14}/>{t('添加社区市场', 'Add community marketplace')}</button>
                  : market.kind === 'builtin' ? <span className="pc-status">{t('内置', 'Built-in')}</span> : <>
                    {community && <span className="pc-community-added" role="status"><Check size={14}/>{t('已添加', 'Added')}</span>}
                    {market.localType && <label className="pc-local-watch"><input type="checkbox" role="switch" checked={Boolean(market.watching)} disabled={operationLocked}
                      onChange={event => void perform({ action: 'marketplace-local', mode: 'watch', name: market.name, enabled: event.target.checked })}/>
                      {t('开发模式 · 自动刷新来源', 'Dev mode · Auto-refresh source')}</label>}
                    {market.kind === 'local' && market.localType !== 'default' &&
                      <button disabled={operationLocked} title={t('关联本地来源目录', 'Link local source folder')}
                        onClick={() => void perform({ action: 'marketplace-local', mode: 'bind', name: market.name })}><Link2 size={15}/>
                        {market.localType ? t('重新关联', 'Relink') : t('关联目录', 'Link folder')}</button>}
                    {(market.kind !== 'local' || market.localType) && <button className="icon-button" disabled={operationLocked} aria-label={t(`更新市场 ${title}`, `Update marketplace ${title}`)}
                      title={t('刷新来源', 'Refresh source')}
                      onClick={() => void perform({ action: 'marketplace-update', name: market.name })}><RefreshCw size={15}/></button>}
                    <button className="icon-button pc-danger-button" disabled={operationLocked} aria-label={t(`移除市场 ${title}`, `Remove marketplace ${title}`)}
                      onClick={() => setConfirmation({ title: t(`移除市场 ${title}？已安装插件将保留。`, `Remove marketplace ${title}? Installed plugins are kept.`),
                        action: () => void perform({ action: 'marketplace-remove', name: market.name }) })}><Trash2 size={15}/></button></>}
              </div>;
            })}
          </div> : <div className="pc-plugin-list">
            <div className={`pc-plugin-grid${compact ? ' pc-compact-grid' : ''}`}>{shown.map(item => {
              const plugin = item.installed;
              if (!compact || !plugin) return <article className="pc-plugin-row" key={item.key}>
              <button className="pc-card-open" aria-label={t(`查看 ${item.name} 使用说明`, `Read ${item.name} guide`)} onClick={event => choose(item, event.currentTarget, 'about')}>
                <span className="pc-card-heading"><CapabilityPluginIconView icon={item.icon}/><span><strong>{item.name}</strong>
                  <span className="pc-card-version">{item.version ? `v${item.version}` : item.installed?.id ?? item.available?.name}
                    {item.available && item.installed?.version && <span className="pc-installed-version">{t('已安装', 'Installed')} v{item.installed.version}</span>}
                    <PluginUpdateBadge state={!item.available && item.installed ? updates?.items[item.installed.id] : undefined} language={language}/></span>
                  <PluginAuthor pkg={item.package} language={language}/></span></span>
                <span className="pc-card-description">{item.description}</span>
              </button>
              <PluginCardRequirements pkg={item.package} currentVersion={currentVersion} language={language} active={active}/>
              <PluginCategoryTags pkg={item.package} language={language} compact/>
              <span className="pc-card-meta"><span>{item.source}</span>
                <PluginStars value={item.repository && item.package ? item.package.stars ?? { status: 'unknown' } : undefined} language={language}/></span>
              <footer className="pc-card-footer"><div className="pc-card-state">{item.available?.runtimePreinstalled
                ? <span className="pc-status">{t('已预置', 'Preinstalled')}</span>
                : item.installed ? <>{toggle(item.installed)}{renderStatus(item.installed, true)}</>
                : <button disabled={installLocked(item) || item.available?.installed || item.available?.blocked} onClick={() => confirmInstall(item)}>
                  {item.available?.installed ? <Check size={14}/> : <ArrowDownToLine size={14}/>} {item.available?.installed ? t('已安装', 'Installed') : t('安装', 'Install')}</button>}</div>
                <div className="pc-card-actions">
                  {item.installed && <PluginUpdateAction state={updates?.items[item.installed.id]} name={item.name}
                    language={language} disabled={updateLocked(item.installed)} onUpdate={() => updatePlugin(item.installed!.id)}
                    onRestart={runtimeId && !locked ? () => void restart().catch(error => setError(capabilityErrorText(error, language === 'zh'))) : undefined}/>}
                  {item.installed && reloadControl(item.installed)}
                  <ProjectLink entry={item} language={language}/>
                  {item.installed && <button className={`icon-button${watchPluginId === item.installed.id ? '' : ' pc-danger-button'}`}
                    disabled={nativeRemovals ? operationLocked : mutationLocked({ action: 'plugin-remove', id: item.installed.id })}
                    aria-label={watchPluginId === item.installed.id ? t(`查看 ${item.name} 的卸载进度`, `View removal progress for ${item.name}`)
                      : t(`卸载 ${item.name}`, `Uninstall ${item.name}`)}
                    data-tooltip={watchPluginId === item.installed.id ? t('查看卸载进度', 'View removal progress') : t('卸载插件', 'Uninstall plugin')}
                    onClick={() => navigate(() => void requestRemoval(item.installed!))}>
                    {watchPluginId === item.installed.id ? <Clock size={15}/> : <Trash2 size={15}/>}</button>}
                  <button className="icon-button pc-card-settings" aria-label={t(`配置 ${item.name}`, `Configure ${item.name}`)} onClick={event => choose(item, event.currentTarget)}><Settings size={16}/></button></div></footer>
              </article>;
              const serviceSwitch = toggle(plugin);
              const serviceStatus = renderStatus(plugin, true, true);
              const versionStatus = pluginVersionStatus(item.package?.requirements?.dfsc, currentVersion);
              const versionWarning = versionStatus === 'mismatch' || versionStatus === 'invalid';
              const extra = item.package?.requirements?.external?.some(requirement => !requirement.optional);
              const update = updates?.items[plugin.id];
              const actionableUpdate = update && !['current', 'unavailable'].includes(update.phase)
                && (update.phase !== 'updated' || update.restartRequired || update.detailsAvailable) ? update : undefined;
              const hasFrontend = !item.available?.blocked && item.package?.provenance === 'recorded'
                && (bridge.pluginFrontend && item.package.frontends?.length || bridge.pluginWebuiService && onOpenWebui && item.package.webui);
              const repository = projectUrl(item);
              const removalPending = watchPluginId === plugin.id;
              const cannotRemove = nativeRemovals ? operationLocked : mutationLocked({ action: 'plugin-remove', id: plugin.id });
              return <PluginCompactCard key={item.key} name={item.name} icon={item.icon} description={item.description} source={item.source}
                identityMeta={<><span>{item.version ? `v${item.version}` : plugin.id}</span>
                  <PluginCategoryTags pkg={item.package} language={language} compact/></>}
                state={serviceSwitch && <div className="pc-compact-mcp"><span aria-hidden="true">MCP</span>{serviceSwitch}</div>}
                stars={repository && item.package && <PluginStars value={item.package.stars ?? { status: 'unknown' }} language={language}/>}
                warnings={(versionWarning || extra || serviceStatus || actionableUpdate) && <>
                  {serviceStatus}
                  {versionWarning && <PluginVersionRequirement pkg={item.package} currentVersion={currentVersion} language={language}/>}
                  {extra && <PluginExternalRequirementSummary pkg={item.package} language={language} active={active}/>}
                  {actionableUpdate && <span className="pc-compact-update"><PluginUpdateBadge state={actionableUpdate} language={language}/>
                    <PluginUpdateAction state={actionableUpdate} name={item.name} language={language}
                      disabled={updateLocked(plugin)} onUpdate={() => updatePlugin(plugin.id)}
                      onRestart={runtimeId && !locked ? () => void restart().catch(error => setError(capabilityErrorText(error, language === 'zh'))) : undefined}/>
                  </span>}
                </>}
                actions={<>
                  {hasFrontend ? <button className="pc-compact-open" type="button" onClick={event => choose(item, event.currentTarget, 'frontends')}>
                    <PanelRight size={14}/>{t('界面入口', 'Open UI options')}</button> : null}
                  {reloadControl(plugin)}
                  <button className="icon-button pc-card-settings" aria-label={t(`配置 ${item.name}`, `Configure ${item.name}`)}
                    data-tooltip={t('插件配置', 'Plugin settings')} onClick={event => choose(item, event.currentTarget)}><Settings size={16}/></button>
                </>}
                moreLabel={t(`${item.name} 更多操作`, `More actions for ${item.name}`)}
                guideLabel={t(`查看 ${item.name} 使用说明`, `Read ${item.name} guide`)}
                onGuide={event => choose(item, event.currentTarget, 'about')}
                menu={[
                  { id: 'guide', label: t('使用说明', 'View guide'), icon: <BookOpen/>, run: trigger => choose(item, trigger, 'about') },
                  ...(repository ? [{ id: 'repository', label: t('打开 GitHub 项目', 'Open on GitHub'), icon: <span className="pc-github-mark" aria-hidden="true"/>,
                    accessibleLabel: t(`打开 ${item.name} GitHub 项目`, `Open ${item.name} on GitHub`), href: repository }] : []),
                  { id: 'remove', label: removalPending ? t('查看卸载进度', 'View removal progress') : t('卸载插件', 'Uninstall plugin'),
                    accessibleLabel: removalPending ? t(`查看 ${item.name} 的卸载进度`, `View removal progress for ${item.name}`)
                      : t(`卸载 ${item.name}`, `Uninstall ${item.name}`),
                    disabled: cannotRemove, destructive: !removalPending, icon: removalPending ? <Clock/> : <Trash2/>,
                    run: () => navigate(() => void requestRemoval(plugin)) },
                ]}/>;
            })}</div>
            {!shown.length && <div className="pc-list-empty">{t('没有匹配的插件', 'No matching plugins')}{tab === 'installed' && <button onClick={() => { setTab('discover'); setQuery(''); }}>{t('浏览插件', 'Browse plugins')}</button>}</div>}
            <p className="pc-list-footer">{t('开关控制插件 MCP 服务；技能与指令仍由运行时加载。更改已保存，现有实例待应用。', 'Switches control plugin MCP services; skills and commands remain runtime-managed. Saved changes await application to live instances.')}</p>
            {tab === 'installed' && !catalog.plugins.some(plugin => plugin.id === 'steppage') && <CapabilityDisclosure className="cap-preparation" label={<>StepPage · {t('内置准备', 'Built-in setup')}</>}>
              <StepPageSettings bridge={bridge} language={language} config={settings?.mcp.steppage__steppage} busy={locked}
                onPrepared={stepPagePrepared} onRestart={restart}/>
            </CapabilityDisclosure>}
          </div>}
      </div>
        </div>
      </div>
      <ScrollThumb scrollRef={catalogScroll} scrollId={`${id}-catalog-scroll`} language={language === 'zh' ? 'zh' : 'en'}
        label={t('插件目录滚动', 'Plugin catalog scroll')} className="workbench-scroll-thumb" contentSelector=".pc-catalog-content" messageCount={shown.length}/>
    </div> : <section className="pc-detail">
      <div className="pc-detail-navigation"><button onClick={back} disabled={pending || formState.pending}><ArrowLeft size={15}/>{t('全部插件', 'All plugins')}</button><span>/</span><span>{entry.name}</span>
        {messages}
        <button className="icon-button" aria-label={t('返回会话', 'Back to conversation')} onClick={onBack}><X size={16}/></button></div>
      <div className="pc-detail-workspace"><div ref={scroll} id={`${id}-scroll`} className="pc-detail-scroll"><div className="pc-detail-document">
        <header className="pc-plugin-header"><div className="pc-plugin-identity"><CapabilityPluginIconView icon={entry.icon}/><div className="pc-plugin-title">
          <h2 ref={heading} tabIndex={-1}>{entry.name}</h2><p><span>{entry.version ? `v${entry.version}` : ''}</span>
            {isPreinstalledStepPage ? <span className="pc-installed-version">{t('已预置', 'Preinstalled')}</span>
              : entry.available && entry.installed?.version && <span className="pc-installed-version">{t('已安装', 'Installed')} v{entry.installed.version}</span>}
            <PluginUpdateBadge state={!entry.available && entry.installed ? updates?.items[entry.installed.id] : undefined} language={language}/><span>{entry.source}</span></p>
          <p className="pc-plugin-byline"><PluginAuthor pkg={entry.package} language={language}/></p></div></div>
          <div className="pc-plugin-summary"><p>{entry.description}</p><PluginCategoryTags pkg={entry.package} language={language}/>
            {(entry.installed?.id ?? entry.available?.id ?? entry.available?.name) === 'dfsc-github' &&
              <p>{t('GitHub 已内置，请前往「设置 → 集成」。安装或卸载此包不会更改内置连接。',
                'GitHub is built in under Settings → Integrations. Installing or removing this package does not change built-in connections.')}</p>}
            {entry.installed && renderStatus(entry.installed)}</div>
          <div className="pc-header-actions"><span className="pc-repository"><ProjectLink entry={entry} language={language}/><PluginStars value={entry.repository && entry.package ? entry.package.stars ?? { status: 'unknown' } : undefined} language={language}/>
            {entry.repository && entry.package && <button className="icon-button" disabled={repositoryPending} aria-label={t('刷新仓库信息', 'Refresh repository information')}
              onClick={() => void refreshRepository()}><RefreshCw size={13} className={repositoryPending ? 'pc-spin' : undefined}/></button>}</span>{entry.installed ? <>
            {onOpenDesktop && entry.installed.package?.provenance === 'recorded' && entry.installed.package.desktop &&
              <button type="button" disabled={operationLocked} onClick={() => navigate(() => onOpenDesktop(entry.installed!))}>
                <ExternalLink size={15}/>{t('打开', 'Open')} {entry.installed.package.desktop.title}</button>}
            {frontendCount > 0 && <button type="button" disabled={operationLocked} aria-disabled={openingWebui}
              onClick={() => void openFrontendShortcut(frontendCount === 1 && Boolean(webui))}>
              <PanelRight size={15}/>{openingWebui ? t('正在打开', 'Opening')
                : frontendCount === 1 && webui ? t('打开工作台', 'Open workbench')
                  : singleStatic && destinations?.length === 1 ? `${t('打开', 'Open')} ${singleStatic.title}` : t('选择前端', 'Choose frontend')}</button>}
            {toggle(entry.installed)}{reloadControl(entry.installed)}<button className={`icon-button${watchPluginId === entry.installed.id ? '' : ' pc-danger-button'}`}
              disabled={nativeRemovals ? operationLocked : mutationLocked({ action: 'plugin-remove', id: entry.installed.id })}
              aria-label={watchPluginId === entry.installed.id ? t('查看卸载进度', 'View removal progress') : t('卸载插件', 'Uninstall plugin')}
              onClick={() => navigate(() => void requestRemoval(entry.installed!))}>
              {watchPluginId === entry.installed.id ? <Clock size={16}/> : <Trash2 size={16}/>}</button></>
            : isPreinstalledMarketEntry ? detailTab !== 'config' && <button type="button" className="primary" onClick={() => {
                setDetailTab('config');
                document.getElementById(`${id}-detail-config`)?.focus();
              }}><Settings size={15}/>{t('配置 StepPage', 'Configure StepPage')}</button>
            : <button className="primary" disabled={installLocked(entry) || entry.available?.installed || entry.available?.blocked} onClick={() => confirmInstall(entry)}>
              <ArrowDownToLine size={15}/>{entry.available?.installed ? t('已安装', 'Installed') : t('安装', 'Install')}</button>}</div></header>
        {entry.installed && !isPreinstalledStepPage && <PluginUpdateRow state={updates?.items[entry.installed.id]} name={entry.name} currentVersion={entry.installed.version}
          language={language} disabled={updateLocked(entry.installed)} onUpdate={() => updatePlugin(entry.installed!.id)}
          onRestart={runtimeId && !locked ? () => void restart().catch(error => setError(capabilityErrorText(error, language === 'zh'))) : undefined}/>}
        {entry.package?.stars && ['stale', 'limited', 'unavailable'].includes(entry.package.stars.status) && <p className="pc-hint" role="status">
          {entry.package.stars.status === 'stale' ? t('仓库信息为旧快照，查询时间见 Star。', 'Repository information is a previous snapshot; see its timestamp.')
            : entry.package.stars.status === 'limited' ? t('GitHub 查询受限，请稍后重试。', 'GitHub requests are limited. Retry later.')
              : t('仓库信息暂不可用，不影响插件使用。', 'Repository information is unavailable. Plugin use is unaffected.')}</p>}
        {!isPreinstalledMarketEntry && (entry.available?.blocked || entry.package?.provenance === 'conflict') && <p className="cap-error" role="status">
          {t('存在重复的包名、运行时 ID 或不同来源的安装。请先核对市场和已安装副本，相关操作已阻止。',
            'A package name, runtime ID or installation source conflicts. Review the marketplaces and installed copies; ambiguous actions are blocked.')}</p>}
        <div className="text-tabs pc-detail-tabs" role="tablist" aria-label={t('插件详情', 'Plugin details')} onKeyDown={tabKeyboard}>
          {detailTabs.map(([value, title]) =>
            <button key={value} role="tab" id={`${id}-detail-${value}`} aria-selected={detailTab === value} tabIndex={detailTab === value ? 0 : -1}
              aria-controls={`${id}-${value}-panel`} onClick={() => setDetailTab(value)}>{title}</button>)}
        </div>
        <div className="pc-detail-content" key={entry.key}>
          <div id={`${id}-config-panel`} role="tabpanel" aria-labelledby={`${id}-detail-config`} hidden={detailTab !== 'config'}>
            {isCustomBackground ? <section className="pc-form-section">
              <h3>{t('自定义背景', 'Custom background')}</h3>
              <p className="pc-body-copy">{t('已内置于外观设置。卸载此兼容插件不会删除或停用个人背景。',
                'Now built into Appearance. Removing this legacy plugin will not delete or disable your background.')}</p>
              {onAppearance && <button type="button" disabled={operationLocked} onClick={onAppearance}><Settings size={15}/>{t('外观设置', 'Appearance settings')}</button>}
            </section>
              : configurationPackage?.hostSettingsAvailable ? <PluginHostSettingsForm pluginId={entry.installed?.id} key={`${configurationPackage.ref}:${configurationRevision}`} bridge={bridge} pkg={configurationPackage}
              language={language} busy={operationLocked} formId={formId} runtimeKey={`${runtimeId ?? ''}:${observationRevision}`} visible={active && detailTab === 'config'}
              onState={setFormState} onSaved={async () => { setChanged(true); await onChanged(); }}/>
              : isStepPage ? <StepPageSettings bridge={bridge} language={language} config={settings?.mcp.steppage__steppage} busy={locked}
                preinstalled={isPreinstalledStepPage} onPrepared={stepPagePrepared} onRestart={runtimeId ? restart : undefined}/>
                : configurationPackage?.configurationAvailable ? <PluginConfigurationForm key={`${configurationPackage.ref}:${configurationRevision}`} bridge={bridge} pkg={configurationPackage}
                  language={language} busy={operationLocked} formId={formId} visible={active && detailTab === 'config'}
                  onState={setFormState} onSaved={async () => { setChanged(true); await onChanged(); }}/>
                : <section className="pc-form-section"><h3>{t('服务配置', 'Service configuration')}</h3><p className="pc-body-copy">
                  {entry.installed ? servers(entry.installed).length
                    ? t('此插件暂未提供专用配置表单。MCP 启动参数与环境变量可在 MCP 设置中管理。', 'This plugin has no dedicated form. Manage MCP launch options and environment variables in MCP settings.')
                    : t('未声明可配置的 MCP 服务。', 'No configurable MCP services declared.')
                    : t('安装后可查看服务配置。', 'Install to view service configuration.')}</p>{entry.installed && servers(entry.installed).length > 0 && <button onClick={() => onManageMcp()}><Settings size={15}/>{t('MCP 设置', 'MCP settings')}</button>}</section>}
          </div>
          <div id={`${id}-capabilities-panel`} role="tabpanel" aria-labelledby={`${id}-detail-capabilities`} hidden={detailTab !== 'capabilities'}>
            {entry.installed ? <>
              <section className="pc-form-section"><h3>MCP</h3>{servers(entry.installed).map(server => {
                const state = live && live.runtimeId === runtimeId ? live.servers.find(value => value.name === server.name) : undefined;
                return <div className="pc-capability-row" key={server.name}><Plug size={18}/><div><strong>{server.name}</strong><p>{server.transport} · {server.enabled ? t('配置已启用', 'Enabled in configuration') : t('配置已停用', 'Disabled in configuration')}</p>
                  <p>{state ? state.status === 'connected' ? t(`已连接 · ${state.toolCount} 个工具`, `Connected · ${state.toolCount} tools`) : state.status
                    : t('当前会话连接状态未确认', 'Current session connection unconfirmed')}</p></div>{server.source === 'user' && <button className="icon-button" aria-label={t(`编辑 ${server.name}`, `Edit ${server.name}`)} onClick={() => onManageMcp(server.name)}><Settings size={15}/></button>}</div>;
              })}{!servers(entry.installed).length && <p className="pc-body-copy">{t('未声明 MCP 服务', 'No declared MCP services')}</p>}</section>
              <section className="pc-form-section"><h3>{t('技能', 'Skills')}</h3>{catalog?.skills.filter(skill => skill.pluginName === entry.installed!.name).map(skill =>
                <div className="pc-capability-row" key={skill.id}><BookOpen size={18}/><div><strong>{skill.name}</strong><p>{skill.description}</p></div></div>)}</section>
            </> : <p className="pc-body-copy">{t('安装后查看运行时发现的能力。', 'Install to view runtime-discovered capabilities.')}</p>}
          </div>
          <div id={`${id}-about-panel`} role="tabpanel" aria-labelledby={`${id}-detail-about`} hidden={detailTab !== 'about'}>
            <PluginRequirements pkg={entry.package} currentVersion={currentVersion} language={language}/>
            {!!entry.package?.keywords?.length && <dl className="pc-plugin-keywords"><dt>{t('关键词', 'Keywords')}</dt>
              <dd>{entry.package.keywords.join(' · ')}</dd></dl>}
            <PluginDocumentation presentation={entry.package} description={entry.description} version={entry.version} language={language}
              fileName={entry.package?.documentation.readme}
              reader={active && !pending && !checkingUpdates && detailTab === 'about' && entry.package?.documentation.readme
                ? <PluginDocumentReader key={`${entry.package.ref}-${entry.package.documentation.readme}`} bridge={bridge} pkg={entry.package} kind="readme" language={language}/> : undefined}/>
            {entry.package?.provenance === 'unknown' && <p className="cap-notes">{t('安装来源未确认', 'Installation source unconfirmed')}</p>}
            {!!entry.package?.warnings.length && <ul className="cap-notes">{entry.package.warnings.map((value, index) => <li key={index}>{value}</li>)}</ul>}
            {!entry.package && <dl className="pc-info-list"><div><dt>ID</dt><dd>{entry.installed?.id ?? entry.available?.id ?? entry.available?.name}</dd></div>
              <div><dt>{t('配置范围', 'Configuration scope')}</dt><dd>{t('本机 Desktop 独立配置', 'Local Desktop profile')}</dd></div></dl>}
            {!!entry.installed?.warnings.length && <ul className="cap-notes">{entry.installed.warnings.map((value, index) => <li key={index}>{value}</li>)}</ul>}
          </div>
          {showHooksTab && <div id={`${id}-hooks-panel`} role="tabpanel" aria-labelledby={`${id}-detail-hooks`} hidden={detailTab !== 'hooks'}>
            {active && detailTab === 'hooks' && hooksPackage && <div className="hooks-config-stack">
              {hooksPackage.hooksIssue && <p className="pc-body-copy" role="status">{hooksPackage.hooksIssue === 'unsupported'
                ? t('此插件声明的 Hooks API 版本不受支持。', 'This plugin declares an unsupported Hooks API version.')
                : t('此插件的 Hook 声明无效。', 'This plugin’s Hook declaration is invalid.')}</p>}
              {hooksPackage.hooksRuntimeAvailable && (canConfigurePluginRuntime(bridge)
                ? <PluginRuntimeHooks key={hooksPackage.ref} bridge={bridge} packageRef={hooksPackage.ref}
                  language={language === 'zh' ? 'zh' : 'en'} busy={operationLocked}/>
                : <p className="pc-body-copy" role="status">{t('当前视图无法配置处理器。', 'Event handlers cannot be configured from this view.')}</p>)}
              {hooksPackage.hooksAvailable && (canConfigurePluginHooks(bridge)
                ? <PluginHooksSettings key={`${hooksPackage.ref}/legacy`} bridge={bridge} packageRef={hooksPackage.ref}
                  language={language === 'zh' ? 'zh' : 'en'} busy={operationLocked}/>
                : <p className="pc-body-copy" role="status">{t('当前视图无法配置声明式规则。', 'Declarative rules cannot be configured from this view.')}</p>)}
            </div>}
          </div>}
          {frontendCount > 0 && configurationPackage && <div id={`${id}-frontends-panel`} role="tabpanel" aria-labelledby={`${id}-detail-frontends`}
            hidden={detailTab !== 'frontends'}>
            {frontendFailure?.ref === configurationPackage.ref && <p className="cap-error" role="alert">{frontendFailure.message}</p>}
            <PluginFrontendsPanel key={configurationPackage.ref} pkg={configurationPackage} control={frontendPackage ? bridge.pluginFrontend : undefined}
              subscribe={bridge.onPluginFrontendsChanged} openSidebar={onOpenFrontendSidebar}
              active={active && detailTab === 'frontends'} locked={operationLocked} windows={bridge.platform === 'win32'} language={language}>
              {webui && bridge.pluginWebuiService && <section className="pc-frontend-row" aria-label={`${entry.name} ${t('工作台', 'workbench')}`}>
                <h4>{entry.name} {t('工作台', 'workbench')}</h4>
                <div className="pc-capability-row pc-frontend-placement">
                  <PanelRight size={16} aria-hidden="true"/>
                  <div><strong>{t('右栏', 'Right panel')}</strong><p>{t('托管 WebUI', 'Managed WebUI')}</p></div>
                  <div className="pc-frontend-actions"><button type="button" disabled={operationLocked} aria-disabled={openingWebui}
                    onClick={() => void openFrontendShortcut(true)}><PanelRight size={14}/><span>{t('在右栏打开', 'Open in right panel')}</span></button></div>
                </div>
                <FrontendDisclosure title={t('服务设置', 'Service settings')} expanded={webuiSettingsFor === entry.key}
                  onToggle={() => setWebuiSettingsFor(previous => previous === entry.key ? undefined : entry.key)}>
                  <PluginWebuiControls pkg={{ ...configurationPackage, webui }} control={bridge.pluginWebuiService}
                    active={active && detailTab === 'frontends'} locked={operationLocked || openingWebui} language={language}
                    onSuccess={() => setFrontendFailure(undefined)}/>
                </FrontendDisclosure>
                <FrontendDisclosure title={t('工作台使用说明', 'Workbench guide')} expanded={webuiGuideFor === entry.key}
                  onToggle={() => setWebuiGuideFor(previous => previous === entry.key ? undefined : entry.key)}>
                  {active && detailTab === 'frontends' && <PluginDocumentReader bridge={bridge} pkg={configurationPackage} kind="webui" language={language}/>}
                </FrontendDisclosure>
              </section>}
            </PluginFrontendsPanel>
          </div>}
          {showPermissions && configurationPackage && bridge.pluginPermissions && <div id={`${id}-permissions-panel`}
            role="tabpanel" aria-labelledby={`${id}-detail-permissions`} hidden={detailTab !== 'permissions'}>
            {active && detailTab === 'permissions' && <PluginPermissionPanel key={`${configurationPackage.ref}:${runtimeId}`}
              pkgRef={configurationPackage.ref} pluginName={entry.name} language={language} request={bridge.pluginPermissions}/>}
          </div>}
          {entry.package?.documentation.changelog && <div id={`${id}-updates-panel`} role="tabpanel" aria-labelledby={`${id}-detail-updates`} hidden={detailTab !== 'updates'}>
            <div className="pc-document-heading"><span>{t('更新记录', 'Changelog')}</span><span>{entry.package.documentation.changelog}</span></div>
            {active && !pending && !checkingUpdates && detailTab === 'updates' && <PluginDocumentReader key={`${entry.package.ref}-${entry.package.documentation.changelog}`} bridge={bridge} pkg={entry.package} kind="changelog" language={language}/>}
          </div>}
        </div>
      </div></div><ScrollThumb scrollRef={scroll} language={language === 'zh' ? 'zh' : 'en'} sessionId={`${entry.key}-${detailTab}`} messageCount={1}
        scrollId={`${id}-scroll`} label={t('插件详情滚动', 'Scroll plugin details')} className="pc-detail-scroll-track" contentSelector=".pc-detail-document" compact/></div>
      <footer className="pc-detail-footer" hidden={isCustomBackground || ['hooks', 'frontends', 'permissions'].includes(detailTab) || ['about', 'updates'].includes(detailTab) && !formState.dirty && !changed}><span className="pc-save-state" role="status">{hasConfigurationForm && formState.dirty ? t('有未保存的更改', 'Unsaved changes')
        : changed ? t('已保存，运行实例待应用', 'Saved; live instances await application') : t('Desktop 独立配置', 'Desktop profile')}</span>
        <div>{hasConfigurationForm && detailTab === 'config' && <button className="primary" type="submit" form={formId}
          disabled={!canEditConfiguration || !formState.dirty || configurationLocked}
          title={busy && (configurationPackage?.hostSettingsAvailable)
            ? t('宿主授权变更需等待任务结束，未保存内容会保留', 'Wait for the task to finish before changing host authorization; edits are preserved') : undefined}><Save size={14}/>{t('保存配置', 'Save configuration')}</button>}
          {(changed || !(entry.installed && canReload(entry.installed))) &&
            <button disabled={locked || !runtimeId || formState.dirty} onClick={() => void restart().catch(error => setError(capabilityErrorText(error, language === 'zh')))}><RotateCcw size={14}/>{t('重启当前会话', 'Restart current session')}</button>}</div></footer>
    </section>}
    {active && pluginNotice && <div className="pc-reload-notice"><NoticeToast notice={pluginNotice}
      language={language === 'zh' ? 'zh' : 'en'} onDismiss={() => setPluginNotice(null)} onDetails={() => {}}/></div>}
    <PluginUpdateDialog panel={removalPanel} open={active && removalOpen} language={language} busy={pending}
      onClose={() => setRemovalOpen(false)} onApply={clear => void applyRemoval(clear)}
      onWait={canWaitForRemoval ? clear => void waitForRemoval(clear) : undefined}
      onCancelWait={canWaitForRemoval ? () => void cancelRemovalWait() : undefined}
      onRemote={onOpenRemote ? sessionId => navigate(() => { if (!sessionId) setRemovalOpen(false); onOpenRemote(sessionId); }) : undefined}
      onCheck={() => {
        const plugin = catalog?.plugins.find(item => item.id === removalPanel?.pluginId);
        if (plugin) void requestRemoval(plugin);
      }}
      onSession={onOpenSession ? sessionId => navigate(() => {
        setRemovalOpen(false);
        void onOpenSession(sessionId).catch(error => setError(capabilityErrorText(error, language === 'zh')));
      }) : undefined}/>
    <PluginUpdateDialog panel={updatePanelId ? updatePanels[updatePanelId] : undefined} open={active && Boolean(updatePanelId)}
      language={language} onClose={() => setUpdatePanelId(undefined)} onApply={continueUpdate} onCheck={recheckUpdate}
      onRemote={onOpenRemote ? sessionId => navigate(() => { if (!sessionId) setUpdatePanelId(undefined); onOpenRemote(sessionId); }) : undefined}
      onSession={onOpenSession ? sessionId => navigate(() => {
        setUpdatePanelId(undefined);
        void onOpenSession(sessionId).catch(error => setError(capabilityErrorText(error, language === 'zh')));
      }) : undefined}/>
    <dialog ref={dialog} className="pc-dialog" aria-label={confirmation?.title} onCancel={event => { event.preventDefault(); setConfirmation(undefined); }}>
      <header><h2>{confirmation?.title}</h2></header>
      {confirmation?.source && <p>{confirmation.source}</p>}
      {confirmation?.description && <p>{confirmation.description}</p>}
      <footer><button autoFocus onClick={() => setConfirmation(undefined)}>{t('取消', 'Cancel')}</button>
        <button className={confirmation?.install ? 'primary' : 'pc-danger-button'} disabled={operationLocked}
          onClick={() => { const action = confirmation?.action; setConfirmation(undefined); action?.(); }}>{confirmation?.confirmLabel ?? t('确认', 'Confirm')}</button></footer>
    </dialog>
  </section>;
}
