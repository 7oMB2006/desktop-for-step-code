import { FeedbackExport } from './FeedbackExport';
import { normalizedWorkspaceKey } from './workspace-key';
import { canMoveToProject, projectSourceFolders } from './project-source-folders';
import { ProjectSourcesDialog } from './ProjectSourcesDialog';
import { UsageOverviewPanel } from './UsageOverviewPanel';
import { DeviceStoragePanel } from './DeviceStoragePanel';
import { RuntimeTasksView } from './RuntimeTasksView';
import { runtimeExecutionSetting, searchSettings } from './settings-search';
import { DiagramPreviewActions } from './DiagramPreviewActions';
import { clampDiagramPan, diagramFitZoom, diagramPanLimits } from './diagram-view';
import { captureDiagramQuote, findQuotedDiagram, type OpenConversationImage } from './ConversationMedia';
import { revealFocusedTextField } from './form-focus';
import { RemoteAccessPanel } from './RemoteAccessPanel';
import { SshSettings, SshSettingsIcon, SshWorkspace, sshSidebarRows } from './SshWorkspace';
import { projectLayout } from './ssh-sidebar';
import { AppMenu } from './AppMenu';
import { sshRailTools, useSshWorkbench, type SshSettingsTarget } from './ssh-workbench';
import { SshWorkspaceTools } from './SshWorkspaceTools';
import { sshTurnBusy } from './ssh-workspace-state';
import { Link2 } from 'lucide-react';
import { capabilityErrorText } from './capability-errors';
import { RemoteNavigationEntry } from './RemoteNavigationEntry';
import { WorkerHubIcon, WorkerNavigationEntry, WorkerWorkbench } from './WorkerWorkbench';
import { remoteNavigationWait, type RemoteNavigationWait } from './remote-navigation';
import { BarChart3, Blocks, Brain, GitPullRequest, HardDrive, MessageCircleQuestion, Plug, Route, Zap } from 'lucide-react';
import { ModelRoutingSettings } from './ModelRoutingSettings';
import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNativePanelOverlap } from './native-viewport';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Plus, Folder, FolderInput, FolderMinus, FolderOpen, FolderSearch, MessageSquare, CircleHelp, Settings as SettingsIcon, PanelLeft, X, Search, ChevronDown, ChevronRight, Terminal, Copy, Check, RotateCcw, Pencil, Cpu, AlertCircle, TriangleAlert, ShieldAlert, Info, Download, ArrowUp, ArrowRightLeft, BookOpen, LogOut, Palette, ExternalLink, FileCode2, Archive, ArchiveRestore, GitBranch, MoreHorizontal, ListOrdered, Layers3, FileText, ZoomIn, ZoomOut, Maximize, Pin, PinOff, ScanLine, FileDiff, Globe, Bot } from 'lucide-react';
import { McpIcon } from './McpIcon';
import { WorldSearchIcon } from './WorldSearchIcon';
import type { Snapshot, Settings, Message, Content, UIRequest, McpServer, Session, ComposerAttachment, RuntimeSummary, RuntimeEvent, Model, DraftModelUpdate, RuntimeExecutionMode, RuntimeExecutionState, SessionSelectionPreview, ColdSubmissionStatus, ColdSubmissionUpdate } from './contracts';
import { fullAccessRiskPresentation } from './full-access-risk';
import { pendingPlanReview, planReview } from './plan-review';
import { conversationEntries } from './conversation-presentation';
import { reviewActive, reviewErrorText } from './completion-review';
import { planExecutionResponses } from './plan-execution';
import { PlanExecution } from './PlanExecution';
import { PlanReview } from './PlanReview';
import { ClipboardCheck, GitFork, SlidersHorizontal } from 'lucide-react';
import { TaskWorktreeManager } from './TaskWorktreeManager';
import { QuestionReview } from './QuestionReview';
import { QuestionContext } from './QuestionTool';
import { questionnaire, type QuestionDraft } from './questionnaire';
import 'katex/dist/katex.min.css';
import './style.css';
import './layout.css';
import './text-tabs.css';
import './model-picker-list.css';
import { applyMessageEvent, applyToolResult, awaitingTurnMessage } from './message-events';
import { MessageRevision } from './message-revision';
import { SessionReadingCache, captureReadingPosition, captureVisibleReadingPosition, restoreReadingPosition,
  type ReadingPosition, type SessionReading, type VisibleReadingPosition } from './session-reading';
import { ScrollToBottomButton } from './ScrollToBottomButton';
import { MiniChatFrame } from './MiniChatFrame';
import { appShortcut, shortcutLabel } from './app-shortcuts';
import { MINI_INDEPENDENT_PROJECT, miniChatCatalog } from './mini-chat-sessions';
import { ConversationDisclosureMemory, type ConversationDisclosureState } from './ConversationDisclosureState';
import { useWindowComposer } from './use-window-composer';
import { captureGlide, MessageGlide } from './message-glide';
import { usePastedText } from './use-pasted-text';
import { pasteExceedsPromptLimit, savePasteOriginal } from './composer-paste';
import { PastedTextAttachment, pastedTextName } from './PastedTextAttachment';
import { composerErrorText, composerKey, composerOwner, type ComposerOwner, type ComposerReceipt, type WindowPresentation } from './window-conversation';
import { imageBatchTooLarge, MAX_ATTACHMENTS, MAX_CLIPBOARD_TEXT_LENGTH } from './attachment-limits';
import { importComposerFiles } from './import-composer-files';
import { accountRemoteError, type AccountRemoteReason } from './account-remote';
import './session-navigation.css';
import { startupBlocked, startupNeedsAttention, startupWaiting } from './runtime-startup';
import { WindowBar, type WindowMenu } from './WindowBar';
import { NoticeToast, type NoticeToastItem } from './NoticeToast';
import { unavailableDirectory } from './workspace-directory-error';
import { PerformanceBar } from './PerformanceBar';
import { WorkingIndicator } from './WorkingIndicator';
import { ModelEffortPicker, type ModelEffortPreview } from './ModelEffortPicker';
import { unconfirmedModelName } from './model-display-name';
import { PermissionPicker } from './PermissionPicker';
import { AttentionHighlight } from './AttentionHighlight';
import { LaunchStatus } from './LaunchStatus';
import { TurnStatusTrigger } from './TurnStatusTrigger';
import { goalCompletionResponse } from './launch-state';
import { isUserMessage } from './user-message';
import { PermissionApproval } from './PermissionApproval';
import { permissionApprovalPresentation } from './approval-presentation';
import { ContextRing } from './ContextRing';
import { ImageContextMenu, type ImageMenuTarget, type ImageMenuAction } from './ImageContextMenu';
import { AppTooltip } from './AppTooltip';
import { ConversationMarkers, ConversationNavigationPanel, createConversationTurnsReader, scrollToTurn } from './ConversationNavigation';
import { ArchivedSessions } from './ArchivedSessions';
import { ConversationScrollThumb } from './ConversationScrollThumb';
import { followAfterScroll, scrollKeyIntent, type ScrollIntent } from './conversation-scroll';
import { afterConversationLayout, followConversationTail, observeConversationLayout, releaseConversationLayout } from './conversation-layout';
import { cancelProcessCollapse } from './ProcessCollapseButton';
import { updateRunMetrics, type RunMetrics } from './performance';
import { BrowserConversation, ConversationMessages, PendingUserMessages } from './ConversationMessages';
import { mountTranscriptMessage } from './transcript-window';
import { prepareHistoryMarkdown } from './markdown-preparation';
import type { PreparedMarkdown } from './markdown-parser';
import { messageBlocks, messageText } from './conversation-presentation';
import { ComposerAction } from './ConversationFrame';
import { CodingAttachments, CodingComposer, CodingViewport } from './CodingSurface';
import { ComposerMenu } from './ComposerMenu';
import { CommandCatalog } from './CommandReference';
import { CommandContextUsage } from './ContextCommandIcon';
import { ComposerInput } from './ComposerInput';
import { clmNotice } from './clm-notice';
import { desktopCommand, desktopCommands } from './composer-commands';
import { composerAction } from './composer-action';
import { SelectionToolbar } from './SelectionToolbar';
import { QuotePreview } from './QuotePreview';
import { QuoteAnnotations, quoteSourceRange } from './QuoteAnnotations';
import { MAX_QUOTES, MAX_QUOTE_LENGTH, MAX_PROMPT_LENGTH, MAX_ANNOTATION_LENGTH, quotePrompt, restoreQuotes, sameQuoteSelection, type ChatQuote } from './chat-quotes';
import { playCompletionSound, prepareCompletionSound } from './completion-sound';
import { sessionReference } from './session-reference';
import { SessionReferenceTitles } from './SessionReferenceLabel';
import { moveSession, reconcileSessionOrder } from './sidebar-order';
import { SidebarTree, type SidebarContextMenu, type SidebarPreferences } from './SidebarTree';
import { useWorkerIndex, WorkerInspector, WorkerSidebar } from './WorkerSidebar';
import { sidebarCallerMarks } from './WorkerIdentity';
import { WorkerConversation } from './WorkerConversation';
import { localText, useNativeDrafts, useNativeReading } from './WorkerNative';
import { CodingPanelServices, takeoverServices } from './CodingPanelServices';
import { TakeoverFiles } from './TakeoverFiles';
import { WorkerLedger } from './WorkerPanel';
import type { WorkerSource } from './worker-management';
import { createActivityHintsReader, createSidebarActivityReader, updateSidebarSessionNames } from './sidebar-state';
import { GuardRecovery } from './GuardRecovery';
import { SessionSearchPanel } from './SessionSearchPanel';
import { ConversationSearchLocation } from './ConversationSearchLocation';
import type { SearchLocation } from './fulltext-search';
import { scrollSearchMessage } from './search-location';
import './session-search.css';
import { useSidebarReorder } from './use-sidebar-reorder';
import { ProjectRemoval } from './ProjectRemoval';
import { SessionMoveDialog } from './SessionMoveDialog';
import { ContextPanel } from './ContextPanel';
import { LiveTurnChanges } from './LiveTurnChanges';
import { QueuePreview } from './QueuePreview';
import { ComposerContextBar, ComposerPreparationStatus } from './ComposerContextBar';
import { ReviewPanel } from './ReviewPanel';
import { GitWorkbenchPanel } from './GitWorkbenchPanel';
import { GitHistory, GitHistoryGitHubLabel } from './GitHistory';
import { GitPreferencesSettings } from './GitPreferencesSettings';
import { gitTemplateDefaults, gitTemplatesFor } from './git-preferences';
import { GitHubMark, useGitHubStatus } from './github-workspace-ui';
import { Collaboration, IntegrationSettings } from './Collaboration';
import type { GitHubWorkspaceTarget } from './GitHubWorkspace';
import { GitHubBranchPanel } from './GitHubBranchPanel';
import type { GitHubScope } from './github-contract';
import type { GitRepositoryGuidance, GitWorkbenchScope } from './git-workbench-scope';
import type { DraftWorkspaceTarget, RepositoryWorkbenchStatus } from './contracts';
import { SummaryBoard } from './SummaryBoard';
import { AccountSettings, ProviderIcon, StepPlatformIcon } from './AccountSettings';
import { ProviderSettings } from './ProviderSettings';
import { WebSearchSettings } from './WebSearchSettings';
import { NetworkSettings } from './NetworkSettings';
import { DisclosureSelect } from './DisclosureSelect';
import { CapabilitySettings } from './CapabilitySettings';
import { SkillsSettings } from './SkillsSettings';
import { PluginCenter } from './PluginCenter';
import { PluginActionGroup, PluginShortcutIcon } from './PluginActionGroup';
import { PluginSidebarPanel } from './PluginSidebarPanel';
import { RightRailCustomization, type RightRailCustomizationItem } from './RightRailCustomization';
import { moveRightRailItem, normalizeRightRailLayout, rightRailPluginEntries, rightRailPluginKey, toggleRightRailItem, visibleRightRailItems, workerRailItem,
  resetBuiltins, type RightRailBuiltin, type RightRailLayout, type RightRailPluginEntry } from './right-rail-preferences';
import { PluginWorkspace } from './PluginWorkspace';
import { PluginWindowApp } from './PluginWindowApp';
import { getPluginDesktopEntries, type PluginDesktopEntry } from './plugin-desktop';
import type { CapabilityPlugin } from './capabilities';
import './plugin-surfaces.css';
import { capabilityCommand, type CapabilityTarget } from './capability-command';
import { MigrationSettings } from './MigrationSettings';
import { NewSession } from './NewSession';
import { ComposerWorkspace } from './ComposerWorkspace';
import { TaskWorkspaceDetails } from './TaskWorkspaceDetails';
import { FirstRun } from './FirstRun';
import { useAppUpdates } from './AppUpdates';
import { AboutSettings } from './AboutSettings';
import { AppearanceSettings } from './AppearanceSettings';
import { CompactionSettings } from './CompactionSettings';
import { LegacySubagentRoleSettings } from './SubagentRoleSettings';
import { SubagentDefinitionsSettings } from './SubagentDefinitionsSettings';
import { SpeechInput } from './SpeechInput';
import { SpeechSettings } from './SpeechSettings';
import { appendSpeechText } from './speech-segments';
import { NotificationSettings } from './NotificationSettings';
import { HooksSettings } from './HooksSettings';
import { SessionTitleSetting } from './SessionTitleSetting';
import { GlobalInstructionsSettings, useGlobalInstructionsEditor } from './GlobalInstructionsSettings';
import { ProjectMemorySettings } from './ProjectMemorySettings';
import { InterfaceSettings } from './InterfaceSettings';
import { normalizeInterfaceSettings } from './interface-presets';
import { applyAppearance } from './appearance';
import { applyTheme, registerPluginThemes } from './theme';
import { StellarWorkspace } from './StellarWorkspace';
import { hasStellarUi } from './theme-packs';
import { StellarEmblem } from './StellarEmblem';
import { StellarLettering } from './StellarLettering';
import { StellarBrand } from './StellarBrand';
import { ThemeSettings } from './ThemeSettings';
import { BackgroundStatus } from './BackgroundStatus';
import { CustomBackgroundSettings } from './CustomBackgroundSettings';
import { TerminalPanel } from './TerminalPanel';
import { normalizePanelPreferences, type TerminalDock } from './panel-preferences';
import { BrowserPanel } from './BrowserPanel';
import { BrowserSettings } from './BrowserSettings';
import type { BrowserProfile, BrowserProfileTarget, PluginSidebarSnapshot } from './contracts';
import { FilePreviewPanel } from './FilePreviewPanel';
import { FileOpeningContext } from './FileOpening';
import { RightPanelHandle } from './RightPanelHandle';
import type { RightPanelWidth } from './RightPanelWidthControl';
import type { FilePreviewData, FilePreviewDropIssue, FileTarget } from './contracts';
import { MAX_FILE_PREVIEW_TABS, type FilePreviewTab } from './file-preview-interaction';
import { SubagentPanel } from './SubagentPanel';
import { backgroundAgentPresentation } from './BackgroundAgentPresentation';
import type { BackgroundAgentSelection } from './background-agents';
import type { SubagentDisplayTask, SubagentTaskKey } from './conversation-presentation';
import { findSubagentTask } from './conversation-presentation';
import { currentTurnWorkflows, workflowsFromMessages, workflowIsActive } from './workflow-state';
import { WorkflowCatalogPanel } from './WorkflowCatalogPanel';
import { BtwPanel, type BtwOpenRequest } from './BtwPanel';
import { btwPrompt, MAX_BTW_PROMPT_LENGTH } from './btw';
import { WorkflowTrigger } from './WorkflowView';
import './appearance.css';
import './theme.css';
import './settings-dialog.css';
import { AccountAllowancePanel } from './AccountAllowancePanel';
import { CronManager } from './CronManager';
import { SidebarTaskActions } from './ScheduledTasks';
import { SitesWorkbench } from './SitesWorkbench';
import { IconButton } from './IconButton';
import { useQuickCommands } from './QuickCommands';
import { SessionLabelContext } from './SessionLabelContext';
import { allSessionLabels, EMPTY_SESSION_LABELS, sessionLabelIds, sshLabelState } from './session-labels';
import { EstimateRules } from './EstimateRules';
import { QuitConfirmation } from './QuitConfirmation';
import type { QuitReviewState } from './quit-confirmation';

const bridge = window.desktop;
const isMini = bridge?.surface === 'mini';
const sshBridge = !isMini && typeof bridge?.ssh?.onDisconnected === 'function' ? bridge.ssh : undefined;
document.documentElement.dataset.windowSurface = bridge?.surface ?? 'main';
type UtilityView = 'usage' | 'tasks' | 'device-storage' | { project: string; trigger?: HTMLElement };
registerPluginThemes(window.desktopTheme?.themePacks ?? []);
// Seed the placeholder with the main-process-resolved theme so the first React
// write matches the bootstrap instead of flipping to a system guess before the
// real snapshot arrives.
const initial: Snapshot = { preferences: { theme: window.desktopTheme?.preference ?? window.desktopTheme?.resolved ?? 'system', themeMotion: window.desktopTheme?.themeMotion, themeBrightness: window.desktopTheme?.themeBrightness, accentColor: window.desktopTheme?.accentColor, language: 'zh', workspaces: [] }, themePacks: window.desktopTheme?.themePacks, customBackground: window.desktopTheme?.customBackground, status: 'disconnected', messages: [], models: [], sessions: [] };
const basename = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;
const workspaceKey = (path: string) => normalizedWorkspaceKey(path, window.desktop?.platform ?? 'win32');
const sessionTitle = (session: Pick<Session, 'name' | 'firstMessage'> | undefined, fallback: string) => session?.name || session?.firstMessage || fallback;
const mcpFailureName = (message: string) => /^MCP server '([^']+)' could not start:/u.exec(message)?.[1];
function ExtensionSelectOptions({ options, labels, requestId, language, onSelect }: {
  options: string[]; labels?: string[]; requestId: string; language: 'zh' | 'en'; onSelect(value: string): void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const id = useId();
  return <div className="extension-select-wrap">
    <div ref={scroll} id={id} className="extension-select-options">
      <div className="extension-select-content">{options.map((option, index) =>
        <button type="button" className="option" key={`${index}:${option}`} onClick={() => onSelect(option)}>
          {labels?.[index] ?? option}
        </button>)}</div>
    </div>
    <ConversationScrollThumb scrollRef={scroll} scrollId={id} sessionId={requestId}
      language={language} messageCount={options.length} contentSelector=".extension-select-content"
      label={language === 'zh' ? '滚动选项' : 'Scroll options'} className="extension-select-scroll-track" compact/>
  </div>;
}
function ConversationErrorBanner({ message, path, error, actions, onDismiss, dismissLabel, panel }: {
  panel: string | null;
  message: string; path?: string; error?: string; actions: React.ReactNode; onDismiss: () => void; dismissLabel: string;
}) {
  const banner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = banner.current;
    const app = element?.closest<HTMLElement>('.app');
    if (!element || !app) return;
    const surface = app.querySelector<HTMLElement>('.right-inspector-surface:not([aria-hidden="true"]):not(.is-closing)');
    const reserveSpace = () => {
      const overlaps = !surface || element.getBoundingClientRect().right > surface.getBoundingClientRect().left;
      const space = overlaps && element.offsetHeight ? `${element.offsetTop + element.offsetHeight + 4}px` : '0px';
      if (app.style.getPropertyValue('--conversation-alert-space') !== space)
        app.style.setProperty('--conversation-alert-space', space);
    };
    const observer = new ResizeObserver(reserveSpace);
    reserveSpace();
    observer.observe(element);
    if (surface) observer.observe(surface);
    if (element.parentElement) observer.observe(element.parentElement);
    observer.observe(app);
    return () => { observer.disconnect(); app.style.removeProperty('--conversation-alert-space'); };
  }, [panel]);
  return <div ref={banner} className="app-error-banner" data-kind={path ? 'workspace' : 'error'} role="alert">
    {path ? <TriangleAlert size={16} aria-hidden="true"/> : <AlertCircle size={16} aria-hidden="true"/>}
    <div className="app-error-content">
      <div className="app-error-message">
        {path ? <><strong>{message}</strong><span className="app-error-path" title={path}>{path}</span></> : <span>{message}</span>}
        {error && <span>{error}</span>}
      </div>
      {actions && <div className="app-error-actions">{actions}</div>}
    </div>
    <IconButton title={dismissLabel} onClick={onDismiss}><X size={15}/></IconButton>
  </div>;
}
function FirstRunShell({ snapshot, onSnapshot }: { snapshot: Snapshot; onSnapshot: (value: Snapshot) => void }) {
  const [systemDark, setSystemDark] = useState(() => window.desktopTheme?.systemDark ?? false);
  const [quitReview, setQuitReview] = useState<QuitReviewState>(snapshot.quitReview ?? { revision: -1 });
  const [notice, setNotice] = useState<NoticeToastItem | null>(null);
  const acceptQuitReview = (next: QuitReviewState | undefined) => {
    if (next) setQuitReview(previous => next.revision >= previous.revision ? next : previous);
  };
  useEffect(() => { acceptQuitReview(snapshot.quitReview); }, [snapshot.quitReview]);
  useEffect(() => {
    const unsubscribe = bridge!.onEvent(event => {
      if (event.type === 'desktop_system_theme') setSystemDark(Boolean(event.dark));
      if (event.type === 'desktop_quit_review') acceptQuitReview(event.state);
      if (event.type === 'desktop_error') setNotice({ id: Date.now(), type: 'warning', message: event.message });
    });
    let mounted = true;
    void bridge!.systemTheme().then(value => { if (mounted) setSystemDark(value.systemDark); }).catch(() => {});
    // Recover a quit request published between Bootstrap's snapshot and this subscription.
    void bridge!.snapshot().then(value => { if (mounted) acceptQuitReview(value.quitReview); }).catch(() => {});
    window.dispatchEvent(new Event('desktop-shell-ready'));
    return () => { mounted = false; unsubscribe(); };
  }, []);
  useEffect(() => {
    applyTheme(snapshot.preferences.theme, systemDark, snapshot.preferences.accentColor);
    applyAppearance(snapshot.preferences.appearance);
    document.documentElement.lang = snapshot.preferences.language === 'zh' ? 'zh-CN' : 'en';
  }, [snapshot.preferences, systemDark]);
  return <div className={`first-run-shell${bridge!.platform === 'darwin' ? ' platform-macos' : ''}`}>
    <WindowBar language={snapshot.preferences.language} sidebarVisible={false} toggleSidebar={() => {}} menus={[]}/>
    <FirstRun bridge={bridge!} snapshot={snapshot} onSnapshot={onSnapshot}/>
    {quitReview.request && <QuitConfirmation key={quitReview.request.id}
      reasons={quitReview.request.reasons} language={snapshot.preferences.language}
      stopping={quitReview.request.phase === 'stopping'}
      onCancel={() => bridge!.quitRespond(quitReview.request!.id, false)}
      onConfirm={() => bridge!.quitRespond(quitReview.request!.id, true)}/>}
    <NoticeToast notice={notice} language={snapshot.preferences.language}
      onDismiss={() => setNotice(null)} onDetails={() => {}}/>
    <AppTooltip/>
  </div>;
}
function Bootstrap() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!bridge) return;
    let mounted = true;
    void bridge.snapshot().then(value => { if (mounted) setSnapshot(value); }).catch(() => {
      if (mounted) { setFailed(true); window.dispatchEvent(new Event('desktop-shell-ready')); }
    });
    return () => { mounted = false; };
  }, []);
  if (!bridge) return <App/>;
  if (snapshot) return snapshot.firstRun?.required
    ? <FirstRunShell snapshot={snapshot} onSnapshot={setSnapshot}/>
    : <App/>;
  return <div className="first-run-shell">
    <WindowBar language="zh" sidebarVisible={false} toggleSidebar={() => {}} menus={[]}/>
    <div className="first-run-bootstrap" role={failed ? 'alert' : 'status'}>
      {failed ? <><p>无法读取启动设置 / Could not load startup settings</p><button onClick={() => location.reload()}>重新加载 / Reload</button></>
        : <p>正在启动 / Starting</p>}
    </div>
  </div>;
}
function RuntimeExecutionSetting({ state, phase, language, onSave }: {
  state: RuntimeExecutionState;
  phase?: 'saving' | 'failed';
  language: 'zh' | 'en';
  onSave: (mode: RuntimeExecutionMode) => void;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const name = (mode: RuntimeExecutionMode) => mode === 'resident'
    ? t('常驻 Runtime', 'Resident runtime') : t('每会话独立 CLI', 'Per-session CLI');
  return <>
    <div className="settings-session-title-row">
      <label id="settings-runtime-execution" className="checkbox" data-settings-anchor={runtimeExecutionSetting.anchor}>
        <input type="checkbox" role="switch" checked={state.desired === 'resident'}
          disabled={!state.available && state.desired === 'legacy'} aria-disabled={phase === 'saving' || undefined}
          aria-describedby="settings-runtime-execution-status"
          onChange={event => onSave(event.target.checked ? 'resident' : 'legacy')}/>
        {runtimeExecutionSetting[language]}
      </label>
    </div>
    <p id="settings-runtime-execution-status" className="muted" role="status">
      {t(`本次启动：${name(state.active)}。`, `Current launch: ${name(state.active)}.`)}
      {state.available && state.desired !== state.active && <><br/>
        {t(`下次启动：${name(state.desired)}。`, `Next launch: ${name(state.desired)}.`)}
      </>}
      <br/>{state.available
        ? t('常驻模式下，普通会话不兼容时会提示原因，不会自动改用独立 CLI。定时任务等仍独立运行。', 'In resident mode, incompatible conversations show an error instead of automatically switching to a separate CLI. Scheduled tasks still run separately.')
        : t('当前安装无法使用常驻 Runtime。', 'Resident runtime is unavailable in this installation.')}
      {phase === 'saving' && <><br/>{t('正在保存…', 'Saving…')}</>}
    </p>
    {phase === 'failed' && <small role="alert">{t('未能保存执行模式，请重试。', 'Could not save the execution mode. Try again.')}</small>}
  </>;
}
function App() {
  const appUpdate = useAppUpdates(bridge);
  const updateAvailable = appUpdate?.updateAvailable === true;
  const [data, setData] = useState(initial);
  // Conversation snapshots already in flight must not replace a confirmed setting write.
  const [runtimeExecutionSave, setRuntimeExecutionSave] = useState<{
    state?: RuntimeExecutionState;
    phase?: 'saving' | 'failed';
  }>({});
  const runtimeExecution = bridge && !isMini ? runtimeExecutionSave.state ?? data.runtimeExecution : undefined;
  const saveRuntimeExecution = (mode: RuntimeExecutionMode) => {
    if (!bridge || !runtimeExecution || runtimeExecutionSave.phase === 'saving'
      || mode === runtimeExecution.desired || mode === 'resident' && !runtimeExecution.available) return;
    setRuntimeExecutionSave(current => ({ ...current, phase: 'saving' }));
    void bridge.setRuntimeExecutionMode(mode).then(state => setRuntimeExecutionSave({ state }),
      () => setRuntimeExecutionSave(current => ({ ...current, phase: 'failed' })));
  };
  const [quitReview, setQuitReview] = useState<QuitReviewState>({ revision: -1 });
  const acceptQuitReview = (next: QuitReviewState | undefined) => {
    if (next) setQuitReview(previous => next.revision >= previous.revision ? next : previous);
  };
  const interfaceSettings = useMemo(() => normalizeInterfaceSettings(data.preferences.interfaceSettings), [data.preferences.interfaceSettings]);
  const [interfaceRevision, setInterfaceRevision] = useState(0);
  useEffect(() => { applyAppearance(data.preferences.appearance); }, [data.preferences.appearance]);
  const messageRevision = useRef(new MessageRevision());
  const latestData = useRef(data);
  latestData.current = data;
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<NoticeToastItem | null>(null);
  const [mcpFailures, setMcpFailures] = useState<Record<string, { message: string; count: number }>>({});
  const notifiedMcp = useRef(new Set<string>());
  const sessionActivity = useRef(new Map<string, RuntimeSummary['status']>());
  const nextNoticeId = useRef(0);
  const composer = useWindowComposer(bridge, message => setError(composerErrorText(message, data.preferences.language)));
  const pastedText = usePastedText(bridge, composer.client);
  const { text: draft, quotes, attachments } = composer.value;
  const { setDraft, setQuotes, setAttachments } = composer;
  const [speechActive, setSpeechActive] = useState(false);
  const [speechStatusTarget, setSpeechStatusTarget] = useState<HTMLDivElement | null>(null);
  const [speechConsentOpen, setSpeechConsentOpen] = useState(false);
  const [miniState, setMiniState] = useState({ open: false, pinned: false });
  const savePresentationRef = useRef<() => void>(() => {});
  const disclosuresByOwner = useRef(new Map<string, ConversationDisclosureState>());
  const [disclosures, setDisclosures] = useState<ConversationDisclosureState>(() => new Map());
  const [workflowCatalogRequest, setWorkflowCatalogRequest] = useState<{ runtimeId?: string; sessionId?: string; id: number } | null>(null);
  const workflowCatalogSequence = useRef(0);
  const [btwRequest, setBtwRequest] = useState<BtwOpenRequest & { runtimeId: string; sessionId: string }>();
  const btwSequence = useRef(0);
  useEffect(() => { setBtwRequest(undefined); }, [data.runtimeId, data.state?.sessionId]);
  const [referencesOpen, setReferencesOpen] = useState(false);
  const [focusedQuoteId, setFocusedQuoteId] = useState<string | null>(null);
  const quoteScope = `${data.preferences.workspace ?? ''}:${data.state?.sessionId ?? ''}`;
  const quoteScopeRef = useRef(quoteScope);
  const attachmentsRef = useRef<ComposerAttachment[]>([]);
  attachmentsRef.current = attachments;
  const queueSend = useRef<Promise<{ queued?: boolean; id?: string; version?: number }> | null>(null);
  const modelRequests = useRef(new Map<string, Promise<unknown>>());
  const [preview, setPreview] = useState<{ name: string; src: string; kind?: 'diagram' } | null>(null);
  const previewComposerFocus = useRef<string | undefined>(undefined);
  const [imageMenu, setImageMenu] = useState<ImageMenuTarget | null>(null);
  const previewPanel = useRef<HTMLDivElement>(null);
  const previewClosing = useRef(false);
  const previewAnchorRect = useRef<DOMRect | null>(null);
  const previewAnimation = useRef<Animation | null>(null);
  const [previewZoom, setPreviewZoom] = useState(1);
  const [previewPan, setPreviewPan] = useState({ x: 0, y: 0 });
  const [previewDragging, setPreviewDragging] = useState(false);
  const previewTrigger = useRef<HTMLElement | null>(null);
  const previewViewport = useRef<HTMLDivElement>(null);
  const previewImage = useRef<HTMLImageElement>(null);
  const previewPlacement = useRef<'fit' | 'actual' | 'manual'>('manual');
  const previewZoomRef = useRef(1);
  const previewDrag = useRef<{ pointerId: number; startX: number; startY: number; panX: number; panY: number } | null>(null);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const dragDepth = useRef(0);
  const [busy, setBusy] = useState(false);
  const [waitingForTurn, setWaitingForTurn] = useState(false);
  const [arrivingUser, setArrivingUser] = useState<Message | null>(null);
  const [messageGlide] = useState(() => new MessageGlide());
  const [stopping, setStopping] = useState(false);
  const stoppingRef = useRef(false);
  const [runMetrics, setRunMetrics] = useState<RunMetrics | null>(null);
  const [clock, setClock] = useState(() => performance.now());
  const [loading, setLoading] = useState(true);
  useEffect(() => { window.dispatchEvent(new Event('desktop-shell-ready')); }, []);
  const [navigationTarget, setNavigationTarget] = useState<{
    session: Session; reading?: SessionReading; failed?: boolean; readingUnavailable?: boolean; attachmentIssue?: string;
    selection?: SessionSelectionPreview; local?: boolean;
  } | null>(null);
  const [navigationSummary, setNavigationSummary] = useState(false);
  const previewSummary = useRef(false);
  const previewSummaryChanged = useRef(false);
  const coldRequests = useRef(new Map<string, AbortController>());
  const [coldStates, setColdStates] = useState<Record<string, ColdSubmissionStatus | 'manual-send'>>({});
  const coldUpdates = useRef(0);
  const coldUpdate = (update: ColdSubmissionUpdate) => setColdStates(previous => {
    const values = { ...previous };
    if (['accepted', 'cancelled', 'restored', 'discarded'].includes(update.status)) delete values[update.sessionId];
    else values[update.sessionId] = update.status === 'failed' && update.reason === 'full-access' ? 'manual-send' : update.status;
    return values;
  });
  useEffect(() => bridge?.onEvent(event => {
    if (event.type === 'desktop_cold_submission' && event.update) { coldUpdates.current++; coldUpdate(event.update); }
  }), [bridge]);
  const [remoteWait, setRemoteWait] = useState<RemoteNavigationWait>();
  const [preparedMarkdown, setPreparedMarkdown] = useState<{ sessionId: string; trees?: PreparedMarkdown }>();
  const markdownPreparation = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => markdownPreparation.current?.abort(), []);
  const [navigationSlow, setNavigationSlow] = useState(false);
  const navigationSequence = useRef(0);
  const navigationPending = useRef<{ sequence: number; session: Session; reading?: SessionReading } | null>(null);
  useEffect(() => () => {
    const pending = navigationPending.current;
    if (pending) void bridge?.cancelSessionReading?.(pending.sequence).catch(() => {});
  }, []);
  const readingCache = useRef(new SessionReadingCache());
  const previewPosition = useRef<VisibleReadingPosition | undefined>(undefined);
  const readingRestore = useRef<{ runtimeId?: string; position: ReadingPosition; expectedTop?: number; handoffTop?: number } | undefined>(undefined);
  const pendingPresentationRestores = useRef(0);
  const presentationRevision = useRef(data.windowPresentationRevision ?? 0);
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const [workspaceDisclosure, setWorkspaceDisclosure] = useState(new Map<string, { open: boolean }>());
  const workspaceDisclosureRef = useRef(workspaceDisclosure);
  const workspaceDisclosureSave = useRef<Promise<void>>(Promise.resolve());
  const [sidebar, setSidebar] = useState(true);
  const [sessionQuery, setSessionQuery] = useState('');
  const [sessionLabelFilter, setSessionLabelFilter] = useState('');
  const [workerSource, setWorkerSource] = useState<WorkerSource>('daily');
  const workerIndex = useWorkerIndex(!isMini && bridge?.platform === 'win32' ? bridge : undefined);
  const nativeDrafts = useNativeDrafts(workerIndex);
  useEffect(() => { if (!workerIndex.enabled) setWorkerSource('daily'); }, [workerIndex.enabled]);
  const sessionLabels = data.preferences.sessionLabels ?? EMPTY_SESSION_LABELS;
  const sshLabels = useMemo(() => sshLabelState(sessionLabels), [sessionLabels]);
  const availableLabels = useMemo(() => allSessionLabels(sessionLabels), [sessionLabels.custom]);
  const searchingSessions = Boolean(sessionQuery.trim() || sessionLabelFilter);
  const stellarSearchQuery = data.themePacks?.some(pack => pack.id === data.preferences.theme && hasStellarUi(pack))
    ? sessionQuery : '';
  const [compactSidebar, setCompactSidebar] = useState(() => window.innerWidth <= 760);
  const [compactSidebarOpen, setCompactSidebarOpen] = useState(false);
  const compactSidebarRef = useRef(compactSidebar);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [accountRemoteFeedback, setAccountRemoteFeedback] = useState<{ reason: AccountRemoteReason | 'completed'; name?: string }>();
  const [loggingOut, setLoggingOut] = useState(false);
  // The renderer cannot read the Windows dark mode itself: prefers-color-scheme
  // stays light in this packaged renderer, so the main process owns it and
  // pushes changes here.
  const [systemDark, setSystemDark] = useState(() => window.desktopTheme?.systemDark ?? false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [scheduledOpen, setScheduledOpen] = useState(false);
  const [settingsClosing, setSettingsClosing] = useState(false);
  const [utilityView, setUtilityView] = useState<UtilityView | null>(null);
  const [storageFocusRequest, setStorageFocusRequest] = useState(0);
  const [storageLedger, setStorageLedger] = useState(false);
  const utilityViewOpen = utilityView !== null;
  const worktreeView = utilityView && typeof utilityView === 'object' ? utilityView : null;
  useEffect(() => {
    if (worktreeView && !data.preferences.workspaces.some(path => workspaceKey(path) === workspaceKey(worktreeView.project)))
      setUtilityView(null);
  }, [worktreeView, data.preferences.workspaces]);
  const [sitesOpen, setSitesOpen] = useState(false);
  const [remoteView, setRemoteOpen] = useState<boolean | 'workers' | { taskId: string; binding: string }>(false);
  const remoteOpen = Boolean(remoteView);
  const collaboration = typeof remoteView === 'object' ? remoteView : undefined;
  const [workerTitleHost, setWorkerTitleHost] = useState<HTMLDivElement | null>(null);
  const workerRow = collaboration && workerIndex.accountBinding === collaboration.binding
    ? workerIndex.rows.find(row => row.taskId === collaboration.taskId) : undefined;
  const nativeRef = useMemo(() => workerRow?.nativePhase === 'active' && workerRow.control === 'local'
    && workerRow.generation && collaboration && bridge ? { binding: collaboration.binding, taskId: workerRow.taskId,
      attemptId: workerRow.attemptId, generation: workerRow.generation } : undefined,
  [workerRow?.nativePhase, workerRow?.control, workerRow?.generation, collaboration?.binding, workerRow?.taskId, workerRow?.attemptId]);
  const nativeReading = useNativeReading(nativeRef);
  const coding = nativeReading?.value;
  const services = useMemo(() => nativeRef && takeoverServices(bridge!, nativeRef), [nativeRef]);
  const workerOwner = nativeRef && `worker:${nativeRef.taskId}:${nativeRef.generation}`;
  const [tool, selectTool] = useState<{ owner: typeof nativeRef; id: RightRailBuiltin }>();
  const workerTool = nativeRef && tool?.owner === nativeRef ? tool.id : undefined;
  const workerBrowserOpen = workerTool === 'browser';
  const workerTerminalOpen = workerTool === 'terminal';
  const workerScroll = useRef<HTMLDivElement>(null);
  const [agentSelection, selectAgent] = useState<{
    task?: SubagentTaskKey; workflow?: string; agent?: string; lane?: string;
    background?: BackgroundAgentSelection; view: 'background' | 'agent' | 'overview';
  }>({ view: 'background' });
  const [dispatchTurns, setDispatchTurns] = useState<import('./ConversationNavigation').ConversationTurn[]>([]);
  const openWorkerTool = useCallback((id?: RightRailBuiltin) => {
    selectTool(id ? { owner: nativeRef, id } : undefined);
    setExpandedRightPanel(null);
  }, [nativeRef]);
  useLayoutEffect(() => {
    setDispatchTurns([]); selectTool(undefined); selectAgent({ view: 'background' });
    setBtwRequest(undefined);
  }, [nativeRef]);
  const workerAgent = ({ agent, task, toolCallId, taskIndex }: SubagentDisplayTask) => {
    selectAgent({ task: { agent, task, toolCallId, taskIndex }, view: 'agent' }); openWorkerTool('subagent');
  };
  const workerWorkflow = (workflow: string) => { selectAgent({ workflow, view: 'overview' }); openWorkerTool('subagent'); };
  const workerFlows = useMemo(() => coding ? workflowsFromMessages(coding.messages, coding.busy) : [], [coding]);
  useEffect(() => {
    if (!workerBrowserOpen || !workerRow?.generation || !collaboration || !bridge) {
      return;
    }
    const ref = { binding: collaboration.binding, taskId: workerRow.taskId, attemptId: workerRow.attemptId,
      generation: workerRow.generation, view: crypto.randomUUID(), type: 'browser' as const };
    let live = true;
    void bridge.workerNative({ ...ref, open: true }).catch(() => { if (live) selectTool(undefined); });
    return () => { live = false; void bridge.workerNative({ ...ref, open: false }).catch(() => {}); };
  }, [workerBrowserOpen, workerOwner, collaboration?.binding, workerRow?.attemptId, bridge]);
  const [sshOpen, setSshOpen] = useState(false);
  const [sshSettingsTarget, setSshSettingsTarget] = useState<SshSettingsTarget>();
  const [remotePluginSession, setRemotePluginSession] = useState<string>();
  const [pluginPage, setPluginsOpen] = useState<boolean | GitHubWorkspaceTarget>(false);
  const pluginsOpen = Boolean(pluginPage);
  const githubTarget = typeof pluginPage === 'object' ? pluginPage : undefined;
  const workersAvailable = !isMini && bridge?.platform === 'win32';
  const [workerReviewRequest, setWorkerReviewRequest] = useState(0);
  const [workerReviewKind, setWorkerReviewKind] = useState<'access' | 'profiles'>();
  const [workerApprovalVisit, setWorkerApprovalVisit] = useState(0);
  const [pluginsVisited, setPluginsVisited] = useState(false);
  const [pluginEntries, setPluginEntries] = useState<PluginDesktopEntry[]>([]);
  const [githubWorkbenchRemote, setGitHubWorkbenchRemote] = useState<GitHubScope>();
  const [githubWorkbenchVersion, setGitHubWorkbenchVersion] = useState(0);
  const [railPlugins, setRailPlugins] = useState<RightRailPluginEntry[]>([]);
  const [railConfigOpen, setRailConfigOpen] = useState(false);
  const [editedRailLayout, setEditedRailLayout] = useState<RightRailLayout>();
  const railWrites = useRef<{ confirmed?: RightRailLayout; pending?: RightRailLayout; completed: Promise<void> }>({
    completed: Promise.resolve(),
  });
  const openingPins = useRef(new Set<string>());
  const [desktopMainId, setDesktopMainId] = useState<string>();
  const [desktopSideId, setDesktopSideId] = useState<string>();
  const [desktopVisited, setDesktopVisited] = useState<Set<string>>(() => new Set());
  const [pluginMenuOpen, setPluginMenuOpen] = useState(false);
  const pluginOpener = useRef<HTMLElement | null>(null);
  const openedPluginId = useRef('');
  const [fulltextOpen, setFulltextOpen] = useState(false);
  const [fulltextRequest, setFulltextRequest] = useState<{ id: number; text: string }>();
  const fulltextAnchor = useRef<HTMLButtonElement>(null);
  const [fulltextReturnRequest, setFulltextReturnRequest] = useState(0);
  const [searchLocation, setSearchLocation] = useState<SearchLocation>();
  const [searchLocateRequest, setSearchLocateRequest] = useState(0);
  const [tab, setTab] = useState('account');
  const [settingsQuery, setSettingsQuery] = useState('');
  const [settingsLocation, setSettingsLocation] = useState<{ category: string; anchor: string }>();
  const settingsDialog = useRef<HTMLElement>(null);
  const settingsSearchInput = useRef<HTMLInputElement>(null);
  const settingsContent = useRef<HTMLDivElement>(null);
  const settingsReady = Boolean(settings);
  useLayoutEffect(() => {
    if (settingsOpen && tab === 'ssh')
      settingsDialog.current?.querySelector('nav [aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [settingsOpen, tab, data.preferences.language]);
  const [routeReady, setRouteReady] = useState(false);
  useLayoutEffect(() => {
    if (!settingsOpen || settingsClosing || !settingsReady || settingsLocation?.category !== tab) return;
    const { anchor } = settingsLocation;
    const target = anchor
      ? settingsContent.current?.querySelector<HTMLElement>(`[data-settings-anchor="${anchor}"]`)
      : settingsDialog.current?.querySelector<HTMLElement>('nav [aria-current="page"]');
    if (!target) return;
    const focusTarget = target.matches('label')
      ? target.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled)') ?? target : target;
    if (focusTarget === target && !target.matches('button, input, select')) target.tabIndex = -1;
    focusTarget.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
    if (!anchor) return;
    target.dataset.settingsLocated = '';
    const timer = window.setTimeout(() => { delete target.dataset.settingsLocated; }, 1900);
    return () => { window.clearTimeout(timer); delete target.dataset.settingsLocated; };
  }, [settingsLocation, settingsOpen, settingsClosing, settingsReady, tab, routeReady]);
  const globalInstructionsEditor = useGlobalInstructionsEditor(bridge, settingsOpen && tab === 'instructions');
  const [capabilityTarget, setCapabilityTarget] = useState<CapabilityTarget>();
  const [capabilityRevision, setCapabilityRevision] = useState(0);
  const { status: githubStatus, refresh: refreshGitHubStatus, revision: githubCatalogRevision } = useGitHubStatus(bridge, !isMini, capabilityRevision);
  const githubWorkbenchKey = `${githubCatalogRevision}:${githubWorkbenchVersion}:${data.runtimeId}`;
  const [details, setDetails] = useState('');
  const [windowMenuOpen, setWindowMenuOpen] = useState(false);
  const [feedbackTarget, setFeedbackTarget] = useState<{ runtimeId: string; sessionId: string } | null>(null);
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const firstSend = useRef(false);
  const pendingFirstSend = useRef<object | null>(null);
  const [preparingFirstSend, setPreparingFirstSend] = useState(false);
  const cancelFirstSend = () => {
    pendingFirstSend.current = null;
    setPreparingFirstSend(false);
  };
  const [queuePreviewOpen, setQueuePreviewOpen] = useState(false);
  const [liveChangesOpen, setLiveChangesOpen] = useState(false);
  type ContextView = 'context' | 'status' | 'clm';
  type RememberedRightPanel = 'auto' | 'turns' | 'summary' | 'browser' | 'plugin-sidebar' | ContextView | null;
  type RightPanel = RememberedRightPanel | 'git' | 'review' | 'terminal' | 'file' | 'subagent' | 'btw';
  const panelOwner = composerKey(composerOwner(data));
  const [gitProject, setGitProject] = useState<string>();
  const [gitGuidance, setGitGuidance] = useState<{ key: string; value: GitRepositoryGuidance }>();
  const [collaborationProvider, setCollaborationProvider] = useState<'github' | 'gitlab'>();
  const [collaborationBusy, setCollaborationBusy] = useState(false);
  const [gitBadges, setGitBadges] = useState<Map<string, { branch: string | null; count: number; grouped?: boolean; hosting?: 'github' | 'gitlab' }>>(() => new Map());
  const [gitWidth, setGitWidth] = useState<'standard' | 'wide'>('standard');
  const selectedProject = data.taskWorkspace?.project ?? data.projectPath ?? data.preferences.workspace;
  const activeGitProject = !data.independent && selectedProject
    ? data.preferences.workspaces.find(path => workspaceKey(path) === workspaceKey(selectedProject))
    : undefined;
  const linkedDraft = data.draftWorkspaceTarget?.kind === 'existing' ? data.draftWorkspaceTarget : undefined;
  const linkedSession = data.state?.sessionId ? data.preferences.workspaceSessionWorktrees?.[data.state.sessionId] : undefined;
  const sessionGitPath = data.taskWorkspace?.path ?? linkedSession?.path;
  const railGitPath = linkedDraft ? undefined : sessionGitPath ?? activeGitProject;
  const railGitScope = useMemo<GitWorkbenchScope | undefined>(() => linkedDraft ? undefined : sessionGitPath
    ? data.runtimeId && !data.draftId ? { kind: 'session', runtimeId: data.runtimeId } : undefined
    : activeGitProject ? { kind: 'project', path: activeGitProject } : undefined,
  [activeGitProject, sessionGitPath, linkedDraft, data.runtimeId, data.draftId]);
  const gitPath = gitProject ?? railGitPath;
  const gitTemplateProject = gitProject ?? activeGitProject;
  const gitScope = useMemo<GitWorkbenchScope | undefined>(() => gitProject ? { kind: 'project', path: gitProject }
    : railGitScope, [gitProject, railGitScope]);
  const githubWorkbenchScope = useMemo<GitHubScope | undefined>(() => {
    if (!gitScope || !gitTemplateProject) return;
    // A conversation may share the primary checkout and still override the project's account.
    const sessionId = !gitProject && !data.draftId ? data.state?.sessionId : undefined;
    if (gitScope.kind === 'session' && !sessionId) return;
    const remote = githubWorkbenchRemote?.workspace === gitTemplateProject && githubWorkbenchRemote.sessionId === sessionId
      ? githubWorkbenchRemote.remote : undefined;
    return { workspace: gitTemplateProject, sessionId, remote };
  }, [gitTemplateProject, gitScope, gitProject, data.draftId, data.state?.sessionId, githubWorkbenchRemote]);
  const updateGitBadge = useCallback((path: string, status: RepositoryWorkbenchStatus) => {
    setGitBadges(current => {
      const next = new Map(current);
      if (status.state === 'ready') next.set(path, { branch: status.branch, count: status.changedCount, grouped: status.grouped, hosting: status.hosting });
      else next.delete(path);
      return next;
    });
  }, []);
  useEffect(() => {
    if (!bridge?.repositoryStatus || isMini || !railGitPath || !railGitScope) return;
    let valid = true;
    let revision = 0;
    const read = () => {
      const request = ++revision;
      void bridge.repositoryStatus(railGitScope).then(status => {
        if (valid && request === revision) updateGitBadge(railGitPath, status);
      }).catch(() => {
        if (valid && request === revision) setGitBadges(current => {
          const next = new Map(current);
          next.delete(railGitPath);
          return next;
        });
      });
    };
    read();
    window.addEventListener('focus', read);
    return () => { valid = false; window.removeEventListener('focus', read); };
  }, [railGitPath, railGitScope, bridge, data.messages.length, isMini, updateGitBadge]);
  const [panelState, setPanelState] = useState<{ owner?: string; selected: RightPanel; remembered: Map<string, RememberedRightPanel> }>(
    () => ({ selected: 'auto', remembered: new Map() }));
  const panelSelection = panelState.owner === panelOwner ? panelState.selected
    : panelState.remembered.has(panelOwner) ? panelState.remembered.get(panelOwner)! : 'auto';
  const contextView = panelSelection === 'status' || panelSelection === 'clm' ? panelSelection : 'context';
  const rightPanel = panelSelection === 'status' || panelSelection === 'clm' ? 'context' : panelSelection;
  const openingSequence = useRef(0);
  const setRightPanel = useCallback((action: RightPanel | ((value: RightPanel) => RightPanel)) => {
    openingSequence.current++;
    const owner = composerKey(composerOwner(latestData.current));
    setDesktopSideId(undefined);
    setPanelState(previous => {
      const current = previous.owner === owner ? previous.selected
        : previous.remembered.has(owner) ? previous.remembered.get(owner)! : 'auto';
      const selected = typeof action === 'function' ? action(current) : action;
      const remembered = new Map(previous.remembered);
      remembered.delete(owner);
      // Resource-specific panels need their own restoration contract.
      remembered.set(owner, selected === 'summary' || selected === 'browser' || selected === 'turns' || selected === 'auto'
        || selected === 'plugin-sidebar' || selected === 'context' || selected === 'status' || selected === 'clm' ? selected : null);
      while (remembered.size > 64) remembered.delete(remembered.keys().next().value!);
      return { owner, selected, remembered };
    });
  }, []);
  useEffect(() => {
    if (!bridge || isMini) return;
    return bridge.onBrowserEvent(event => {
      if (event.type !== 'open-preview' || event.owner.startsWith('ssh:')) return;
      const { owner } = event;
      if (owner.startsWith('worker:')) {
        if (owner === workerOwner) openWorkerTool('browser');
        return;
      }
      const visibleOwner = composerKey(composerOwner(latestData.current));
      if (visibleOwner === owner && !navigationPending.current && !switching.current) {
        setDetails('');
        setRightPanel('browser');
        return;
      }
      setPanelState(previous => {
        const remembered = new Map(previous.remembered);
        remembered.delete(owner);
        remembered.set(owner, 'browser');
        while (remembered.size > 64) remembered.delete(remembered.keys().next().value!);
        return { ...previous, remembered, selected: previous.owner === owner ? 'browser' : previous.selected };
      });
    });
  }, [setRightPanel, workerOwner]);
  const promoteDraftPanel = (draftId: string, sessionId: string) => {
    const draftOwner = composerKey({ draftId });
    const newOwner = composerKey({ sessionId });
    setPanelState(previous => {
      const panel = previous.remembered.get(draftOwner);
      if ((panel !== 'browser' && panel !== 'plugin-sidebar') || previous.remembered.has(newOwner)) return previous;
      const remembered = new Map(previous.remembered);
      remembered.delete(draftOwner);
      remembered.set(newOwner, panel);
      return { ...previous, remembered };
    });
  };
  useLayoutEffect(() => {
    setPanelState(previous => previous.owner === panelOwner ? previous : {
      ...previous, owner: panelOwner, selected: previous.remembered.has(panelOwner) ? previous.remembered.get(panelOwner)! : 'auto',
    });
  }, [panelOwner]);
  const [statusRevision, setStatusRevision] = useState(0);
  type ExpandableRightPanel = 'context' | 'git' | 'review' | 'terminal' | 'browser' | 'plugin-sidebar' | 'file' | 'subagent' | 'btw';
  const [expandedRightPanel, setExpandedRightPanel] = useState<ExpandableRightPanel | null>(null);
  const previewOwnerFor = (snapshot: Snapshot) => JSON.stringify([composerKey(composerOwner(snapshot)),
    workspaceKey(snapshot.projectPath ?? snapshot.preferences.workspace ?? '')]);
  const previewOwner = previewOwnerFor(data);
  type FileTabs = { owner: string; tabs: FilePreviewTab[]; active?: string; file?: FilePreviewData; loading?: boolean; error?: string };
  const [fileTabs, setFileTabs] = useState<FileTabs>(() => ({ owner: previewOwner, tabs: [] }));
  const fileTabsRef = useRef(fileTabs);
  const tabReadSequence = useRef(0);
  const saveFileTabs = useCallback((state: FileTabs) => {
    fileTabsRef.current = state;
    setFileTabs(state);
  }, []);
  const releaseDrops = useCallback((ids: string[]) => {
    if (ids.length) void bridge?.releaseFilePreviewDrops?.(ids).catch(() => {});
  }, []);
  useLayoutEffect(() => {
    if (fileTabsRef.current.owner === previewOwner) return;
    releaseDrops(fileTabsRef.current.tabs.flatMap(tab => tab.dropId ? [tab.dropId] : []));
    saveFileTabs({ owner: previewOwner, tabs: [] });
  }, [previewOwner, releaseDrops, saveFileTabs]);
  const currentFileTabs = !navigationTarget && fileTabs.owner === previewOwner ? fileTabs : undefined;
  const previewFile = currentFileTabs?.file;
  const [browserWidth, setBrowserWidth] = useState<'standard' | 'wide'>('standard');
  const [pluginSidebarWidth, setPluginSidebarWidth] = useState<'standard' | 'wide'>('standard');
  const [receivedPluginSidebar, setPluginSidebar] = useState<PluginSidebarSnapshot>();
  const pluginSidebar = receivedPluginSidebar?.owner === panelOwner ? receivedPluginSidebar : undefined;
  const selectedPluginSidebar = pluginSidebar?.tabs.find(tab => tab.id === pluginSidebar.activeId);
  const activePluginRailId = selectedPluginSidebar && rightRailPluginKey(selectedPluginSidebar.installationId,
    selectedPluginSidebar.entry, selectedPluginSidebar.managed);
  const acceptPluginSidebar = useCallback((value: PluginSidebarSnapshot) => {
    setPluginSidebar(previous => !previous || value.revision >= previous.revision ? value : previous);
  }, []);
  useEffect(() => {
    if (isMini || !bridge?.pluginSidebarList || !bridge.onPluginSidebarChanged) return;
    let alive = true;
    const unsubscribe = bridge.onPluginSidebarChanged(acceptPluginSidebar);
    void bridge.pluginSidebarList().then(value => { if (alive) acceptPluginSidebar(value); }).catch(() => {});
    return () => { alive = false; unsubscribe(); };
  }, [acceptPluginSidebar]);
  useEffect(() => {
    if (isMini || !bridge?.pluginSidebarList) return;
    return bridge.onEvent(event => {
      if (event.type !== 'desktop_plugin_frontend_reveal' || typeof event.id !== 'string') return;
      const owner = composerKey(composerOwner(latestData.current));
      if (owner !== event.owner || navigationPending.current || switching.current) return;
      void bridge.pluginSidebarList!().then(state => {
        if (state.owner !== owner || state.activeId !== event.id || navigationPending.current || switching.current
          || composerKey(composerOwner(latestData.current)) !== owner) return;
        acceptPluginSidebar(state);
        setPluginsOpen(false); setDetails(''); setRightPanel('plugin-sidebar');
      }).catch(() => {});
    });
  }, [acceptPluginSidebar, setRightPanel]);
  const [btwWidth, setBtwWidth] = useState<'standard' | 'wide'>('standard');
  const [terminalWidth, setTerminalWidth] = useState<'standard' | 'wide'>('standard');
  const [contextWidth, setContextWidth] = useState<'standard' | 'wide'>('standard');
  const [reviewWidth, setReviewWidth] = useState<'standard' | 'wide'>('standard');
  const [bottomTerminalOpen, setBottomTerminalOpen] = useState(false);
  const terminalBottomHost = useRef<HTMLDivElement>(null);
  const terminalRightHost = useRef<HTMLDivElement>(null);
  const panelPreferences = normalizePanelPreferences(data.preferences);
  const terminalDock = panelPreferences.terminalDock;
  const [handleBlocked, setHandleBlocked] = useState(false);
  useEffect(() => {
    if (!bridge || isMini) return;
    let alive = true;
    let generation = 0;
    const refresh = () => {
      const request = ++generation;
      void bridge.pluginDesktopCatalog().then(catalog => {
        if (!alive || request !== generation) return;
        const entries = getPluginDesktopEntries(catalog, bridge.pluginFrontend ? bridge.platform : undefined);
        setPluginEntries(entries);
        setRailPlugins(bridge.pluginSidebarList && bridge.pluginFrontend ? rightRailPluginEntries(catalog, !!bridge.pluginWebuiOpen) : []);
        setDesktopMainId(id => entries.some(entry => entry.id === id && entry.desktop.surface === 'main-view') ? id : undefined);
        setDesktopSideId(id => entries.some(entry => entry.id === id && entry.desktop.surface === 'side-panel') ? id : undefined);
        setDesktopVisited(ids => new Set([...ids].filter(id => entries.some(entry => entry.id === id))));
      }).catch(() => {
        if (!alive || request !== generation) return;
        // Never leave old package documents visible after a failed catalog refresh.
        setPluginEntries([]);
        setRailPlugins([]);
        setDesktopMainId(undefined);
        setDesktopSideId(undefined);
        setDesktopVisited(new Set());
      });
    };
    const unsubscribe = bridge.onEvent(event => { if (event.type === 'desktop_plugin_catalog_changed') refresh(); });
    refresh();
    return () => { alive = false; generation++; unsubscribe(); };
  }, [capabilityRevision]);
  const openFrontendSidebar = async (resolveEntry: () => Promise<{ ref: string; entry: string; managed?: true }>) => {
    if (navigationPending.current || switching.current || !bridge?.pluginSidebarList || !bridge.pluginFrontend)
      throw new Error('capability:frontend-context');
    const sequence = ++openingSequence.current;
    const owner = composerKey(composerOwner(latestData.current));
    const current = () => !navigationPending.current && !switching.current && sequence === openingSequence.current
      && owner === composerKey(composerOwner(latestData.current));
    const target = await resolveEntry();
    const snapshot = await bridge.pluginSidebarList();
    if (!current() || snapshot.owner !== owner) throw new Error('capability:frontend-context');
    if (target.managed && !bridge.pluginWebuiOpen) throw new Error('capability:frontend-unsupported');
    const opened = target.managed
      ? await bridge.pluginWebuiOpen!({ ref: target.ref, context: snapshot.context })
      : await bridge.pluginFrontend({ action: 'open', ref: target.ref, entry: target.entry, surface: 'sidebar', context: snapshot.context });
    if (current()) {
      const active = await bridge.pluginSidebarList();
      if (current() && active.owner === owner) {
        acceptPluginSidebar(active);
        setPluginsOpen(false); setDetails(''); setRightPanel('plugin-sidebar');
      }
    }
    return opened;
  };
  const selectFilePreviewTab = useCallback(async (tab?: FilePreviewTab) => {
    const before = fileTabsRef.current;
    if (!bridge || !tab || !before.tabs.includes(tab) || navigationPending.current
      || before.owner !== previewOwnerFor(latestData.current) || (before.active === tab.key && before.file)) return;
    const sequence = ++tabReadSequence.current;
    const current = () => !navigationPending.current && before.owner === previewOwnerFor(latestData.current)
      && sequence === tabReadSequence.current && fileTabsRef.current.active === tab.key && fileTabsRef.current.loading;
    saveFileTabs({ ...before, active: tab.key, file: undefined, loading: true, error: undefined });
    try {
      const result = await bridge.fileOpen(tab.target, 'preview');
      if (current() && result?.destination === 'preview') saveFileTabs({ ...fileTabsRef.current, file: result.file, loading: false });
    } catch (error) {
      if (current()) saveFileTabs({ ...fileTabsRef.current, loading: false, error: error instanceof Error ? error.message : String(error) });
    }
  }, [saveFileTabs]);
  const closeFilePreviewTab = useCallback((key: string) => {
    const state = fileTabsRef.current;
    const index = state.tabs.findIndex(tab => tab.key === key);
    if (index < 0) return;
    const removed = state.tabs[index];
    const tabs = state.tabs.filter(tab => tab !== removed);
    const active = state.active === key;
    if (active) tabReadSequence.current++;
    saveFileTabs(active ? { owner: state.owner, tabs } : { ...state, tabs });
    if (removed.dropId) releaseDrops([removed.dropId]);
    if (active) void selectFilePreviewTab(tabs[index] ?? tabs[index - 1]);
  }, [saveFileTabs, selectFilePreviewTab, releaseDrops]);
  const [fileDropFeedback, setFileDropFeedback] = useState<{ owner: string; issues: FilePreviewDropIssue[] }>();
  const acceptFileDrop = useRef<(event: import('./contracts').FilePreviewDropEvent) => void>(() => {});
  const pendingFileDrops = useRef(new Map<number, string>());
  useLayoutEffect(() => {
    pendingFileDrops.current.clear();
  }, [previewOwner, navigationTarget, rightPanel, details]);
  acceptFileDrop.current = ({ id, result }) => {
    if (!result) {
      if (!navigationPending.current && rightPanel === 'file' && !details)
        pendingFileDrops.current.set(id, previewOwnerFor(latestData.current));
      setFileDropFeedback(undefined);
      return;
    }
    const owner = pendingFileDrops.current.get(id);
    pendingFileDrops.current.delete(id);
    const state = fileTabsRef.current;
    const discarded = new Set(result.files.map(file => file.id));
    if (!owner || navigationPending.current || owner !== previewOwnerFor(latestData.current)
      || state.owner !== owner || rightPanel !== 'file' || details) {
      releaseDrops([...discarded].filter(id => !state.tabs.some(tab => tab.dropId === id)));
      return;
    }
    const tabs = [...state.tabs];
    const issues = [...result.issues];
    let next: FilePreviewTab | undefined;
    for (const file of result.files) {
      const key = workspaceKey(file.path);
      const existing = tabs.find(tab => tab.key === key);
      if (existing) {
        if (existing.dropId === file.id) discarded.delete(file.id);
        next = existing;
      } else if (tabs.length < MAX_FILE_PREVIEW_TABS) {
        next = { key, name: file.name, path: file.path, target: { grantId: file.id }, dropId: file.id };
        tabs.push(next);
        discarded.delete(file.id);
      } else issues.push({ name: file.name, reason: 'too-many' });
    }
    releaseDrops([...discarded]);
    if (issues.length) setFileDropFeedback({ owner, issues });
    if (next) {
      saveFileTabs({ ...state, tabs });
      void selectFilePreviewTab(next);
    }
  };
  useEffect(() => bridge?.onFilePreviewDrop?.(event => acceptFileDrop.current(event)), []);
  const openFile = useCallback(async (target?: FileTarget, destination?: string, toggle = true) => {
    if (navigationPending.current) return;
    if (isMini) { await handoff('file', { target, destination }); return; }
    if (!bridge) throw new Error('Desktop unavailable');
    const sequence = ++openingSequence.current;
    const source = latestData.current;
    const owner = source.browserOwner ?? composerKey(composerOwner(source));
    const stillCurrent = () => !navigationPending.current && sequence === openingSequence.current
      && owner === (latestData.current.browserOwner ?? composerKey(composerOwner(latestData.current)));
    const before = source.browserOwner !== undefined || rightPanel === 'browser' ? await bridge.browserList() : undefined;
    if (!stillCurrent() || (source.browserOwner !== undefined && before?.owner !== source.browserOwner)) return;
    const result = await bridge.fileOpen(target, destination, before?.context);
    if (!stillCurrent() || !result || result.destination === 'external') return;
    setDetails('');
    if (result.destination === 'preview') {
      const state = fileTabsRef.current;
      if (state.owner !== previewOwnerFor(source) || state.owner !== previewOwnerFor(latestData.current)) return;
      const file = result.file;
      const key = file.pastedText ? `paste:${file.id}` : workspaceKey(file.path);
      const existing = state.tabs.find(tab => tab.key === key);
      if (!existing && state.tabs.length === MAX_FILE_PREVIEW_TABS)
        throw new Error(source.preferences.language === 'zh' ? '文件标签已满，请先关闭一个标签。' : 'File tabs are full. Close a tab first.');
      if (file.pastedText && toggle && existing && state.active === key && rightPanel === 'file' && !details) { setRightPanel(null); return; }
      const tab: FilePreviewTab = { key, name: file.name, path: file.pastedText ? undefined : file.path,
        target: file.pastedText ? target! : { grantId: file.id }, dropId: existing?.dropId === file.id ? file.id : undefined };
      if (existing?.dropId && existing.dropId !== tab.dropId) releaseDrops([existing.dropId]);
      tabReadSequence.current++;
      saveFileTabs({ owner: state.owner, tabs: existing ? state.tabs.map(item => item === existing ? tab : item) : [...state.tabs, tab], active: key, file });
      setRightPanel('file');
    } else {
      const same = before?.activeId === result.browser.activeId;
      setRightPanel(toggle && same && rightPanel === 'browser' && !details ? null : 'browser');
    }
  }, [rightPanel, details, releaseDrops, saveFileTabs]);
  const openWeb = useCallback(async (address: string, toggle = true) => {
    if (navigationPending.current) return;
    if (isMini) { await handoff('web', { address }); return; }
    if (!bridge) throw new Error('Desktop unavailable');
    const sequence = ++openingSequence.current;
    const source = latestData.current;
    const owner = source.browserOwner ?? composerKey(composerOwner(source));
    const stillCurrent = () => !navigationPending.current && sequence === openingSequence.current
      && owner === (latestData.current.browserOwner ?? composerKey(composerOwner(latestData.current)));
    const before = await bridge.browserList();
    if (!stillCurrent() || (source.browserOwner !== undefined && before.owner !== source.browserOwner)) return;
    if (toggle && rightPanel === 'browser' && !details && before.tabs.find(tab => tab.id === before.activeId)?.url === address) {
      setRightPanel(null); return;
    }
    await bridge.browserOpenLink(address, before.context);
    if (!stillCurrent()) return;
    setDetails(''); setRightPanel('browser');
  }, [rightPanel, details]);
  const [selectedSubagent, setSelectedSubagent] = useState<SubagentTaskKey | null>(null);
  const [subagentView, setSubagentView] = useState<'overview' | 'agent' | 'background'>('agent');
  const [selectedBackgroundLane, setSelectedBackgroundLane] = useState<string>();
  const [selectedBackgroundAgent, setSelectedBackgroundAgent] = useState<BackgroundAgentSelection>();
  const [selectedWorkflow, setSelectedWorkflow] = useState<string | null>(null);
  const [selectedWorkflowAgent, setSelectedWorkflowAgent] = useState<string | null>(null);
  useEffect(() => { setSelectedBackgroundAgent(undefined); }, [data.runtimeId, data.state?.sessionId]);
  const liveTurn = busy && !waitingForTurn;
  const workflows = useMemo(() => workflowsFromMessages(data.messages, liveTurn), [data.messages, liveTurn]);
  const turnWorkflows = useMemo(() => currentTurnWorkflows(data.messages, liveTurn), [data.messages, liveTurn]);
  const runningWorkflow = liveTurn ? [...turnWorkflows].reverse().find(flow => workflowIsActive(flow.status)) : undefined;
  const latestWorkflow = runningWorkflow ?? workflows.at(-1);
  const currentTurnWorkflow = runningWorkflow ?? turnWorkflows.at(-1);
  const currentGoal = data.launch?.goal?.status === 'complete' ? undefined : data.launch?.goal;
  const completedGoalResponse = useMemo(() => goalCompletionResponse(data.messages, data.launch?.goal), [data.messages, data.launch?.goal]);
  const hasTaskStatus = Boolean(currentGoal || data.launch?.plan && !data.launch.planArmed || data.launch?.ultracode || currentTurnWorkflow);
  const [taskStatusOpen, setTaskStatusOpen] = useState(false);
  useEffect(() => { setTaskStatusOpen(false); }, [data.runtimeId]);
  const turnUltracode = Boolean(liveTurn && (data.launch?.ultracodeTurn || currentGoal?.status === 'active' && currentGoal.ultracode));
  const openWorkflow = useCallback((id: string, toggle = true) => {
    if (isMini) { void handoff('workflows', id); return; }
    const same = rightPanel === 'subagent' && !details && subagentView === 'overview' && selectedWorkflow === id;
    if (selectedWorkflow !== id) setSelectedWorkflowAgent(null);
    setSelectedBackgroundAgent(undefined);
    setSelectedWorkflow(id); setSubagentView('overview'); setDetails(''); setRightPanel(toggle && same ? null : 'subagent');
  }, [rightPanel, details, subagentView, selectedWorkflow]);
  const [repositoryRequest, setRepositoryRequest] = useState<{ runtimeId?: string; sequence: number }>();
  const [tasksRequest, setTasksRequest] = useState<{ runtimeId?: string; sessionId?: string; draftId?: string; sequence: number }>();
  const tasksSequence = useRef(0);
  const activeRuntime = data.runtimes?.find(runtime => runtime.runtimeId === data.runtimeId && runtime.sessionId === data.state?.sessionId);
  const guardStop = !navigationTarget && !isMini ? activeRuntime?.guardStop : undefined;
  const backgroundActivity = useMemo(() => activeRuntime?.background ?? { status: 'unavailable' as const }, [activeRuntime?.background]);
  // The panel reads from live messages and the runtime-owned lane snapshot, so a selected record
  // cannot keep spinning after its host is replaced or miss an agent_send follow-up.
  const openSubagentTask = useMemo(() => findSubagentTask(data.messages, selectedSubagent, backgroundActivity), [data.messages, selectedSubagent, backgroundActivity]);
  const openSubagent = useCallback((task: SubagentDisplayTask, toggle = true) => {
    if (isMini) { void handoff('subagent', task); return; }
    const alreadyOpen = rightPanel === 'subagent' && !details && subagentView === 'agent' && !selectedWorkflowAgent && !selectedBackgroundAgent
      && selectedSubagent?.toolCallId === task.toolCallId && selectedSubagent?.taskIndex === task.taskIndex
      && selectedSubagent?.agent === task.agent && selectedSubagent.task === task.task;
    setSelectedSubagent({ agent: task.agent, task: task.task, toolCallId: task.toolCallId, taskIndex: task.taskIndex });
    setSubagentView('agent'); setSelectedWorkflowAgent(null); setSelectedBackgroundAgent(undefined);
    setDetails('');
    setRightPanel(toggle && alreadyOpen ? null : 'subagent');
  }, [rightPanel, details, selectedSubagent, subagentView, selectedWorkflowAgent, selectedBackgroundAgent]);
  const [summarySpace, setSummarySpace] = useState(false);
  const [workerTerminalSpace, setWorkerTerminalSpace] = useState(false);
  const appLayout = useRef<HTMLDivElement>(null);
  const rightRail = useRef<HTMLElement>(null);
  const railLayout = useMemo(() => editedRailLayout ?? normalizeRightRailLayout(data.preferences.rightRail),
    [editedRailLayout, data.preferences.rightRail]);
  const pluginsByRailId = useMemo(() => new Map(railPlugins.map(item => [item.id, item])), [railPlugins]);
  const railOrder = useMemo(() => visibleRightRailItems(railLayout, pluginsByRailId), [railLayout, pluginsByRailId]);
  const [requests, setRequests] = useState<UIRequest[]>([]);
  const [approvalOpen, setApprovalOpen] = useState(true);
  const questionDrafts = useRef(new Map<string, QuestionDraft>());
  const [resubmittingPlan, setResubmittingPlan] = useState(false);
  const resubmitPlanLock = useRef(false);
  const [answer, setAnswer] = useState('');
  const [levels, setLevels] = useState<string[]>([]);
  const [commands, setCommands] = useState<{ name: string; description?: string; source?: string }[]>(desktopCommands([]));
  const [renaming, setRenaming] = useState(false);
  const [renameTarget, setRenameTarget] = useState<{ type: 'session' | 'workspace'; id: string } | null>(null);
  const [renameError, setRenameError] = useState('');
  const [renameSaving, setRenameSaving] = useState(false);
  const renameLock = useRef(false);
  const [contextMenu, setContextMenu] = useState<SidebarContextMenu | null>(null);
  const projectMenu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = projectMenu.current;
    if (!menu || contextMenu?.type !== 'workspace') return;
    menu.style.left = `${Math.max(8, Math.min(contextMenu.x, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(contextMenu.y, innerHeight - menu.offsetHeight - 8))}px`;
    menu.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
  }, [contextMenu]);
  const closeSessionContext = (restoreFocus: boolean) => {
    const trigger = contextMenu?.trigger;
    setContextMenu(null);
    if (restoreFocus) {
      const target = trigger?.isConnected ? trigger : document.querySelector<HTMLElement>('.sidebar-label-filter-trigger');
      target?.focus({ preventScroll: true });
    }
  };
  useEffect(() => {
    if (contextMenu && contextMenu.type !== 'workspace' && sessionLabelFilter &&
      !sessionLabelIds(contextMenu.type === 'ssh-session' ? sshLabels : sessionLabels, contextMenu.id)?.includes(sessionLabelFilter)) {
      setContextMenu(null);
      document.querySelector<HTMLElement>('.sidebar-label-filter-trigger')?.focus({ preventScroll: true });
    }
  }, [contextMenu, sessionLabelFilter, sessionLabels, sshLabels]);
  const [removeProject, setRemoveProject] = useState<string | null>(null);
  const sshActive = sshOpen && !settingsOpen && !removeProject;
  const ssh = useSshWorkbench(sshBridge, sshOpen, sshActive, data.preferences.language, summarySpace);
  const remote = ssh.workspace;
  const sshMenu = contextMenu?.type === 'ssh-session' ? contextMenu : undefined;
  const sshMenuDevice = sshMenu && remote.devices.get(sshMenu.target.hostId);
  const sshMenuSession = sshMenu && sshMenuDevice?.catalog?.find(project => project.id === sshMenu.target.projectId)
    ?.sessions.find(item => item.id === sshMenu.target.sessionId);
  const canOrganizeSsh = sshMenuDevice?.connection?.organize && !sshMenuDevice.stale && !sshMenuDevice.error;
  useLayoutEffect(() => {
    if (sshMenu && (!sshMenuSession || !sshMenu.trigger?.isConnected)) closeSessionContext(true);
  });
  const layout = useMemo(() => projectLayout([...new Set(data.preferences.workspaces.map(workspaceKey))],
    data.preferences.pinnedWorkspaces ?? [], remote.sidebar.projects),
  [data.preferences.workspaces, data.preferences.pinnedWorkspaces, remote.sidebar.projects]);
  useEffect(() => {
    if (remote.sidebar.storageFailed) setError(t('远端项目的侧栏更改仅在本次运行中有效。', 'Remote sidebar changes could not be saved for the next launch.'));
  }, [remote.sidebar.storageFailed]);
  const stellarGreeting = bridge && data.themePacks?.some(pack => pack.id === data.preferences.theme && hasStellarUi(pack));
  const greeting = (active: boolean) => stellarGreeting ? {
    emblem: <StellarEmblem motion={data.preferences.themeMotion !== false} paused={!active}/>,
    renderGreeting: (text: string) => <StellarLettering text={text} motion={data.preferences.themeMotion !== false} paused={!active}/>,
  } : {};
  const [editProject, setEditProject] = useState<{ path: string; trigger?: HTMLElement } | null>(null);
  const [sessionMove, setSessionMove] = useState<{ session: Session; destination?: string } | null>(null);
  const [workspaceAttemptIssue, setWorkspaceAttemptIssue] = useState<string | null>(null);
  const [dismissedStartupIssue, setDismissedStartupIssue] = useState<string>();
  const unavailableWorkspace = workspaceAttemptIssue ?? (!navigationTarget && data.startupWorkspaceIssue !== dismissedStartupIssue
    ? data.startupWorkspaceIssue : undefined);
  const projectDirectory = (path: string) => projectSourceFolders(data.preferences, path, bridge?.platform ?? 'win32').primary;
  const unavailableProject = !isMini && unavailableWorkspace
    ? data.preferences.workspaces.find(path => workspaceKey(projectDirectory(path)) === workspaceKey(unavailableWorkspace)) : undefined;
  const manualOrder = data.preferences.sessionSort !== 'updated';
  const reorderSession = (id: string, target: string, after: boolean) => {
    const order = reconcileSessionOrder(data.preferences.sessionOrder ?? [], data.sessions);
    void setPreference({ sessionOrder: moveSession(order, id, target, after) });
  };
  const saveProjectOrder = (moved: ReturnType<typeof layout.move>) => {
    if (!moved) return;
    const paths = new Map(data.preferences.workspaces.map(path => [workspaceKey(path), path]));
    const before = moved.pinned ? data.preferences.pinnedWorkspaces ?? [] : [...paths.keys()];
    if (moved.local.length !== before.length || moved.local.some((key, index) => key !== before[index]))
      void setPreference(moved.pinned ? { pinnedWorkspaces: moved.local } : { workspaces: moved.local.map(key => paths.get(key)!) });
    if (remote.sidebar.projects.length) remote.sidebar.reorder(moved.order, moved.pinned);
  };
  const reorderWorkspace = (id: string, target: string, after: boolean) => saveProjectOrder(layout.move(id, target, after));
  const toggleProjectPin = (id: string) => saveProjectOrder(layout.togglePin(id));
  const sessionDrag = useSidebarReorder(!searchingSessions && !loading && !sessionMove && (compactSidebar ? compactSidebarOpen : sidebar), manualOrder,
    (id, target, after, kind) => kind === 'session' ? reorderSession(id, target, after) : reorderWorkspace(id, target, after),
    (id, destination) => {
      const session = data.sessions.find(session => session.id === id);
      if (session?.path) { setContextMenu(null); setSessionMove({ session, destination }); }
    });
  const sidebarDrag = useMemo(() => sessionDrag ? { id: sessionDrag.id, target: sessionDrag.target,
    after: sessionDrag.after, workspaceTarget: sessionDrag.workspaceTarget } : null,
  [sessionDrag?.id, sessionDrag?.target, sessionDrag?.after, sessionDrag?.workspaceTarget]);
  const sidebarPreferences = useMemo<SidebarPreferences>(() => ({
    language: data.preferences.language, workspace: sshOpen ? undefined : data.projectPath ?? (data.independent ? undefined : data.preferences.workspace),
    workspaces: data.preferences.workspaces,
    workspaceNames: data.preferences.workspaceNames, archivedSessionIds: data.preferences.archivedSessionIds,
    sessionSort: data.preferences.sessionSort, sessionOrder: data.preferences.sessionOrder,
    pinnedWorkspaces: data.preferences.pinnedWorkspaces, collapsedWorkspaces: data.preferences.collapsedWorkspaces,
    sessionLabels: data.preferences.sessionLabels,
  }), [sshOpen, data.preferences.language, data.preferences.workspace, data.projectPath, data.independent, data.preferences.workspaces, data.preferences.workspaceNames,
    data.preferences.archivedSessionIds, data.preferences.sessionSort, data.preferences.sessionOrder,
    data.preferences.pinnedWorkspaces, data.preferences.collapsedWorkspaces, data.preferences.sessionLabels]);
  const readSidebarActivities = useMemo(createSidebarActivityReader, []);
  const sidebarCallers = useMemo(() => sidebarCallerMarks(data.runtimes ?? []), [data.runtimes]);
  const readActivityHints = useMemo(createActivityHintsReader, []);
  const activityHints = useMemo(() => readActivityHints(data.runtimes ?? [], data.preferences.language === 'zh'),
    [data.runtimes, data.preferences.language, readActivityHints]);
  const sidebarActivities = useMemo(() => readSidebarActivities(data.runtimes ?? [], sessionActivity.current, data.unreadSessionIds ?? []),
    [data.runtimes, data.unreadSessionIds, readSidebarActivities]);
  const [name, setName] = useState('');
  const [loginProfile, setLoginProfile] = useState('step_plan');
  const [key, setKey] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [mcpEdit, setMcpEdit] = useState<{ name: string; original?: string; config: McpServer; args: string; secrets: string } | null>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const followedLayout = useRef<{ viewport: HTMLDivElement; top: number; height: number } | undefined>(undefined);
  const scrollIntent = useRef<ScrollIntent | undefined>(undefined);
  const touchY = useRef<number | undefined>(undefined);
  const followLayoutFrame = useRef(0);
  const handleScrollIntent = useCallback((intent: ScrollIntent) => {
    cancelProcessCollapse(scroll.current);
    cancelAnimationFrame(followLayoutFrame.current);
    followLayoutFrame.current = 0;
    releaseConversationLayout(scroll.current);
    readingRestore.current = undefined;
    followedLayout.current = undefined;
    scrollIntent.current = intent;
    const viewport = scroll.current;
    if (intent === 'backward') {
      follow.current = false;
      setAwayFromBottom(Boolean(viewport && viewport.scrollHeight > viewport.clientHeight));
    } else if (viewport && viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 1) {
      follow.current = true;
      setAwayFromBottom(false);
    }
  }, []);
  const returnToBottom = () => {
    cancelProcessCollapse(scroll.current);
    cancelAnimationFrame(followLayoutFrame.current);
    followLayoutFrame.current = 0;
    const viewport = scroll.current;
    releaseConversationLayout(viewport);
    readingRestore.current = undefined;
    followedLayout.current = undefined;
    scrollIntent.current = viewport && viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight > 1 ? 'tail' : undefined;
    follow.current = true;
    setAwayFromBottom(false);
    viewport?.scrollTo({ top: viewport.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    document.querySelector<HTMLElement>('main[data-coding] .composer-input')?.focus({ preventScroll: true });
  };
  const viewId = useRef<string | undefined>(undefined);
  const switching = useRef(false);
  const metricsBySession = useRef(new Map<string, RunMetrics | null>());
  const composerBySession = useRef(new Map<string, { draft: string; quotes: ChatQuote[]; attachments: ComposerAttachment[] } & VisibleReadingPosition>());
  const navigationOwner = navigationTarget ? { sessionId: navigationTarget.session.id } : undefined;
  const navigationInput = navigationOwner ? composer.client.peek(navigationOwner) : undefined;
  const navigationDraft = navigationInput?.text ?? '';
  const visibleSessionId = navigationOwner?.sessionId ?? data.state?.sessionId;
  const coldStatus = visibleSessionId ? coldStates[visibleSessionId] : undefined;
  const coldWaiting = coldStatus === 'waiting' || coldStatus === 'submitting';
  const coldBlocked = coldWaiting || coldStatus === 'uncertain';
  useEffect(() => {
    if (!visibleSessionId || !bridge?.coldSubmissionState) return;
    let current = true;
    const revision = coldUpdates.current;
    void bridge.coldSubmissionState(visibleSessionId).then(value => {
      if (current && value && revision === coldUpdates.current) coldUpdate(value);
    }).catch(() => {});
    return () => { current = false; };
  }, [visibleSessionId]);
  const changeComposerDraft = (text: string) => {
    const pending = navigationPending.current;
    if (!pending) {
      if (pendingFirstSend.current && text !== composer.client.active?.value.text) cancelFirstSend();
      if (visibleSessionId && coldStatus === 'manual-send') coldUpdate({ sessionId: visibleSessionId, status: 'restored' });
      setDraft(text);
      return;
    }
    composer.client.update({ sessionId: pending.session.id }, value => ({ ...value, text }));
    const saved = composerBySession.current.get(pending.session.id);
    composerBySession.current.set(pending.session.id, {
      quotes: [], attachments: [], follow: true, top: 0, ...saved, draft: text,
    });
    if (coldStates[pending.session.id] === 'failed' || coldStates[pending.session.id] === 'manual-send')
      coldUpdate({ sessionId: pending.session.id, status: 'restored' });
  };
  const errorsBySession = useRef(new Map<string, string>());
  const view = useRef({ runtimeId: data.runtimeId, sessionId: data.state?.sessionId, draftId: data.draftId, draft, quotes, attachments });
  view.current = { runtimeId: data.runtimeId, sessionId: data.state?.sessionId, draftId: data.draftId, draft, quotes, attachments };
  useLayoutEffect(() => { quoteScopeRef.current = quoteScope; }, [quoteScope]);
  const prepareProcessCollapse = useCallback(() => {
    const viewport = scroll.current;
    if (viewport && viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight > 1) {
      scrollIntent.current = 'backward';
      follow.current = false;
    }
    releaseConversationLayout(viewport);
    readingRestore.current = undefined;
    followedLayout.current = undefined;
  }, []);
  const followLayout = useCallback(() => {
    cancelAnimationFrame(followLayoutFrame.current);
    followLayoutFrame.current = 0;
    const viewport = scroll.current;
    if (viewport?.hasAttribute('data-process-collapse-scroll')) return;
    if (viewport && navigationPending.current) {
      const pending = navigationPending.current;
      const position = previewPosition.current;
      if (pending.reading && position) restoreReadingPosition(viewport, pending.reading.messages, position, position.viewportTop);
      return;
    }
    if (viewport && readingRestore.current?.runtimeId === viewId.current && readingRestore.current) {
      restoreReadingPosition(viewport, latestData.current.messages, readingRestore.current.position, readingRestore.current.handoffTop);
      readingRestore.current.expectedTop = viewport.scrollTop;
      return;
    }
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.anchorNode && transcript.current?.contains(selection.anchorNode)) return;
    if (viewport && viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 1) {
      follow.current = followAfterScroll(follow.current, 0, scrollIntent.current);
    }
    if (follow.current && viewport) {
      followConversationTail(viewport);
      followedLayout.current = { viewport, top: viewport.scrollTop, height: viewport.scrollHeight };
    } else if (viewport) setAwayFromBottom(viewport.scrollHeight > viewport.clientHeight);
  }, []);
  // A history mount can notify once per disclosure. Restore the viewport once
  // before paint instead of interleaving full-document reads with each child.
  const scheduleFollowLayout = useCallback(() => {
    if (!followLayoutFrame.current) followLayoutFrame.current = requestAnimationFrame(followLayout);
  }, [followLayout]);
  useLayoutEffect(() => () => cancelAnimationFrame(followLayoutFrame.current), []);
  const locateSearchMessage = useCallback((target: HTMLElement, match?: DOMRect) => {
    const viewport = scroll.current;
    if (!viewport) return;
    follow.current = false;
    scrollIntent.current = 'backward';
    readingRestore.current = undefined;
    scrollSearchMessage(viewport, target, match);
    readingRestore.current = { runtimeId: viewId.current,
      position: captureReadingPosition(viewport, latestData.current.messages, false), expectedTop: viewport.scrollTop };
    setAwayFromBottom(viewport.scrollHeight > viewport.clientHeight);
  }, []);
  useEffect(() => {
    setNavigationSlow(false);
    if (!navigationTarget || navigationTarget.failed) return;
    const timer = setTimeout(() => setNavigationSlow(true), 180);
    return () => clearTimeout(timer);
  }, [navigationTarget?.session.id, navigationTarget?.failed]);
  useLayoutEffect(followLayout, [navigationTarget, followLayout]);
  const sidebarVisible = compactSidebar ? compactSidebarOpen : sidebar;
  const bottomTerminalExpanded = !sshOpen && terminalDock === 'bottom' && bottomTerminalOpen && expandedRightPanel === 'terminal'
    && !sitesOpen && !utilityViewOpen && !remoteOpen && !scheduledOpen && !pluginsOpen && !fulltextOpen && !details;
  const desktopSideOpen = Boolean(desktopSideId) && !isMini && !sitesOpen && !utilityViewOpen && !remoteOpen && !sshOpen && !scheduledOpen && !pluginsOpen && !fulltextOpen && !details;
  const visibleRightPanel = workerOwner ? workerTool ?? null : isMini || desktopSideOpen && !navigationTarget || sitesOpen || utilityViewOpen || remoteOpen || sshOpen || scheduledOpen || pluginsOpen || fulltextOpen || bottomTerminalExpanded
    ? null : navigationTarget ? navigationSummary ? 'summary' : null
      : rightPanel === 'plugin-sidebar' && !selectedPluginSidebar ? null : rightPanel === 'auto' ? (summarySpace ? 'summary' : null) : rightPanel;
  const guidanceScope = useMemo<GitWorkbenchScope | undefined>(() => {
    if (!githubTarget) return visibleRightPanel === 'git' ? gitScope : undefined;
    const { workspace, sessionId } = githubTarget.scope;
    if (!workspace) return;
    if (!sessionId) return { kind: 'project', path: workspace };
    if (!data.draftId && data.runtimeId && data.state?.sessionId === sessionId && activeGitProject === workspace)
      return { kind: 'session', runtimeId: data.runtimeId };
  }, [githubTarget, visibleRightPanel, gitScope, data.draftId, data.runtimeId, data.state?.sessionId, activeGitProject]);
  const guidanceKey = JSON.stringify(guidanceScope);
  useEffect(() => {
    if (!bridge?.repositoryGitGuidance || !guidanceScope) return;
    let active = true;
    void bridge.repositoryGitGuidance(guidanceScope).then(value => {
      if (active) setGitGuidance({ key: guidanceKey, value });
    }).catch(() => { if (active) setGitGuidance(undefined); });
    return () => { active = false; };
  }, [bridge, guidanceScope, guidanceKey]);
  const inspectionOpen = visibleRightPanel === 'summary' || visibleRightPanel === 'context' || ssh.panel === 'summary';
  const summaryOverlay = inspectionOpen && !summarySpace;
  const inspectorExpanded = ssh.expanded || bottomTerminalExpanded || expandedRightPanel === visibleRightPanel && !details &&
    (visibleRightPanel === 'context' || visibleRightPanel === 'git' || visibleRightPanel === 'review' || visibleRightPanel === 'terminal' || visibleRightPanel === 'browser'
      || visibleRightPanel === 'plugin-sidebar' || visibleRightPanel === 'file' || visibleRightPanel === 'subagent' || visibleRightPanel === 'btw');
  const terminalOpen = !isMini && !navigationTarget && !desktopSideOpen && !utilityViewOpen && !remoteOpen && !sshOpen && !scheduledOpen && !pluginsOpen && !fulltextOpen && (terminalDock === 'bottom'
    ? !sitesOpen && bottomTerminalOpen && (!inspectorExpanded || bottomTerminalExpanded)
    : visibleRightPanel === 'terminal' && !details);
  useEffect(() => {
    if (workflowCatalogRequest && (workflowCatalogRequest.runtimeId !== data.runtimeId
      || workflowCatalogRequest.sessionId !== data.state?.sessionId || navigationTarget || settingsOpen
      || utilityViewOpen || remoteOpen || sshOpen || scheduledOpen || pluginsOpen || fulltextOpen || inspectorExpanded || removeProject || requests.length)) {
      setWorkflowCatalogRequest(null);
    }
  }, [workflowCatalogRequest, data.runtimeId, data.state?.sessionId, navigationTarget, settingsOpen,
    utilityViewOpen, remoteOpen, sshOpen, scheduledOpen, pluginsOpen, fulltextOpen, inspectorExpanded, removeProject, requests.length]);
  useEffect(() => {
    if (bottomTerminalExpanded || sshOpen) return;
    if (!utilityViewOpen && expandedRightPanel && (expandedRightPanel !== visibleRightPanel || details)) setExpandedRightPanel(null);
  }, [expandedRightPanel, visibleRightPanel, details, utilityViewOpen, bottomTerminalExpanded, sshOpen]);
  useLayoutEffect(() => {
    const app = appLayout.current;
    if (!app) return;
    const measure = () => {
      const sidebarTrack = parseFloat(getComputedStyle(app).getPropertyValue('--sidebar-track')) || 0;
      // Leave a readable conversation column beside the board and its open gutter.
      setSummarySpace(app.clientWidth - sidebarTrack - 44 >= 1120);
      setWorkerTerminalSpace(app.clientWidth - sidebarTrack - 44 >= 960);
    };
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let motions: Animation[] = [];
    const resize = () => {
      const elements = [...app.querySelectorAll<HTMLElement>('.conversation-shell, .composer-wrap, .main-content > .conversation-scroll-track')];
      const centers = elements.map(element => {
        const rect = element.getBoundingClientRect();
        return rect.x + rect.width / 2;
      });
      motions.forEach(animation => animation.cancel());
      motions = [];
      // Native resizing already changes the viewport. Rewrap once, then animate
      // only the reading column's displacement instead of its layout width.
      app.dataset.nativeResize = '';
      flushSync(measure);
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const offsets = elements.map((element, index) => {
          const rect = element.getBoundingClientRect();
          return centers[index] - rect.x - rect.width / 2;
        });
        motions = elements.flatMap((element, index) => Math.abs(offsets[index]) < .5 ? [] : [
          element.animate([{ transform: `translateX(${offsets[index]}px)` }, { transform: 'translateX(0px)' }],
            { duration: 320, easing: 'cubic-bezier(.25, .46, .45, .94)' }),
        ]);
      }
      clearTimeout(quiet);
      quiet = setTimeout(() => { delete app.dataset.nativeResize; }, 180);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(app);
    window.addEventListener('resize', resize);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', resize);
      clearTimeout(quiet);
      motions.forEach(animation => animation.cancel());
      delete app.dataset.nativeResize;
    };
  }, [sidebarVisible, compactSidebar]);
  const closeRightPanel = useCallback(() => {
    if (nativeRef) {
      openWorkerTool();
      rightRail.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
      return;
    }
    const closingPlugin = document.getElementById('plugin-sidebar-panel')?.getAttribute('aria-hidden') === 'false';
    const selector = closingPlugin ? '[aria-controls="plugin-sidebar-panel"][aria-pressed="true"]' : '[aria-pressed="true"]';
    if (closingPlugin && selectedPluginSidebar?.hostPermissions && pluginSidebar?.context !== undefined)
      void window.desktop?.pluginSidebarDismissHost?.(selectedPluginSidebar.id, pluginSidebar.context).catch(() => {});
    setExpandedRightPanel(null);
    if (navigationPending.current) { previewSummaryChanged.current = true; previewSummary.current = false; setNavigationSummary(false); }
    else setRightPanel(null);
    (rightRail.current?.querySelector<HTMLButtonElement>(selector)
      ?? rightRail.current?.querySelector<HTMLButtonElement>('.right-rail-config-trigger'))?.focus();
  }, [setRightPanel, selectedPluginSidebar, pluginSidebar?.context, nativeRef, openWorkerTool]);
  const restorePluginOpener = useCallback(() => {
    requestAnimationFrame(() => {
      const opener = pluginOpener.current;
      const visible = opener?.isConnected && !opener.closest('[hidden], [inert]') && opener.getClientRects().length;
      const fallback = document.querySelector<HTMLButtonElement>(`[data-plugin-action="${CSS.escape(openedPluginId.current)}"]`)
        ?? document.querySelector<HTMLButtonElement>('.plugin-action-overflow, .plugin-action-group button, .window-sidebar-toggle');
      (visible ? opener : fallback)?.focus();
    });
  }, []);
  const closePluginSide = useCallback(() => {
    setDesktopSideId(undefined);
    restorePluginOpener();
  }, [restorePluginOpener]);
  const closePluginMain = () => {
    setPluginsOpen(false);
    restorePluginOpener();
  };
  const closeTerminal = useCallback(() => {
    if (terminalDock === 'right') { closeRightPanel(); return; }
    setBottomTerminalOpen(false);
    setExpandedRightPanel(value => value === 'terminal' ? null : value);
    rightRail.current?.querySelector<HTMLButtonElement>('[aria-controls="terminal-panel"]')?.focus();
  }, [terminalDock, closeRightPanel]);
  useEffect(() => {
    if (!desktopSideOpen || settingsOpen || preview || requests.length || renaming || pluginMenuOpen || windowMenuOpen) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault(); closePluginSide();
      }
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [desktopSideOpen, settingsOpen, preview, requests.length, renaming, pluginMenuOpen, windowMenuOpen, closePluginSide]);
  useEffect(() => {
    if ((!visibleRightPanel && !terminalOpen) || details || settingsOpen || preview || requests.length || renaming) return;
    const escape = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest('.xterm')) return;
      if (event.key === 'Escape' && !event.defaultPrevented) {
        // Let the topmost native popover dismiss even before its first focus frame.
        if (document.querySelector('.app-menu:popover-open')) return;
        const inTerminal = event.target instanceof Element && event.target.closest('#terminal-panel');
        if (terminalDock === 'bottom' && terminalOpen && (inTerminal || !visibleRightPanel)) {
          event.preventDefault();
          if (bottomTerminalExpanded) {
            setExpandedRightPanel(null);
            document.querySelector<HTMLButtonElement>('#terminal-panel .right-panel-header button[aria-pressed]')?.focus();
          } else closeTerminal();
          return;
        }
        if (inspectorExpanded) {
          event.preventDefault();
          setExpandedRightPanel(null);
          document.getElementById(`${visibleRightPanel}-panel`)
            ?.querySelector<HTMLButtonElement>('.right-panel-header button[aria-pressed]')?.focus();
        } else closeRightPanel();
      }
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [visibleRightPanel, details, settingsOpen, preview, requests.length, renaming, closeRightPanel, inspectorExpanded,
    terminalDock, terminalOpen, bottomTerminalExpanded, closeTerminal]);
  const zh = data.preferences.language === 'zh';
  const t = (cn: string, en: string) => zh ? cn : en;
  const sshConnecting = remote.connecting || remote.retry || remote.devices.get(remote.route.hostId)?.stale;
  const sshStatus = sshConnecting ? t('连接中', 'Connecting') : remote.connection ? t('已连接', 'Connected') : t('未连接', 'Disconnected');
  const connected = data.status === 'connected' || data.status === 'ready';
  const composerOwnerBlocked = Boolean(navigationTarget || !connected || loading);
  const startup = data.state?.desktopStartup;
  const composerToolsBlocked = composerOwnerBlocked || (!data.draftId && startupWaiting(startup));
  const awaitingRuntime = navigationTarget ? !navigationTarget.failed
    : connected && !data.state?.modelAvailabilityIssue && (coldWaiting || !data.draftId && startupWaiting(startup));
  const selection = navigationTarget?.selection;
  const previewUnavailable = navigationTarget?.failed || selection?.unavailable;
  const modelPreview: ModelEffortPreview | undefined = navigationTarget ? {
    name: navigationTarget.failed ? t('模型未就绪', 'Model unavailable') : selection?.unavailable
      ? t('模型不可用', 'Model unavailable') : selection?.modelName ?? unconfirmedModelName(data.preferences.language),
    stage: previewUnavailable ? 'unavailable' : selection?.modelName ? 'saved'
      : navigationTarget.local && !selection ? 'reading' : 'unconfirmed',
    thinkingServiceDefault: selection?.thinkingServiceDefault,
  } : undefined;
  const previewPermission = navigationTarget?.local && !navigationTarget.failed
    ? data.residentPermissionPresets?.find(value => value.sessionId === navigationTarget.session.id)?.preset
    : undefined;
  const manualColdWaiting = coldStatus === 'manual-send' && awaitingRuntime;
  // Recovery supplies the missing model before startup can resume. It is not send readiness.
  const canRecoverModel = Boolean(data.status === 'connected' && !data.draftId && data.runtimeId
    && data.state?.sessionId && data.state.modelAvailabilityIssue
    && (!startup || (startup.targetBound && startup.runtimeId === data.runtimeId
      && startup.sessionId === data.state.sessionId && startup.discovery !== 'failed')));
  const anyBusy = data.runtimes?.some(runtime => runtime.status === 'running' || runtime.status === 'waiting') ?? busy;
  const composerBusy = busy || Boolean(data.state?.isCompacting || data.runtimes?.some(runtime =>
    runtime.runtimeId === data.runtimeId && runtime.sessionId === data.state?.sessionId && runtime.awaitingCallerInput));
  const action = composerAction(composerBusy, draft, attachments.length + quotes.length, speechActive);
  const pasteOwner: ComposerOwner | undefined = navigationTarget ? { sessionId: navigationTarget.session.id } : composer.client.active?.owner;
  const pasteRecovery = pastedText.find(pasteOwner);
  const canSavePaste = () => !navigationPending.current && !switching.current && !composerToolsBlocked && !firstSend.current
    && !composer.client.active?.conflict;
  const hasUnresolvedPaste = () => Boolean(pastedText.find(composer.client.active?.owner));
  const preparationLabel = t('正在准备会话', 'Preparing session');
  const coldPreparationLabel = coldStatus === 'submitting' ? t('正在提交，尚未确认', 'Submitting, awaiting confirmation')
    : t('等待会话就绪，尚未发送', 'Waiting for conversation · Not sent');
  const current = data.sessions.find(s => s.id === data.state?.sessionId);
  const sessionReferenceTitles = useMemo(() => new Map(data.sessions.flatMap(session => {
    const name = sessionTitle(session, '').trim().replace(/\s+/g, ' ');
    return name ? [[session.id, name.length > 100 ? `${name.slice(0, 100)}\u2026` : name] as const] : [];
  })), [data.sessions]);
  const queuedMessages = useMemo(() => data.pendingMessages?.filter(item => !item.sending) ?? [], [data.pendingMessages]);
  const hasPendingReceipt = data.pendingMessages?.some(item => item.sending);
  const activeTitle = sessionTitle(navigationTarget?.session ?? current ?? (data.state?.sessionName ? { name: data.state.sessionName, firstMessage: '' } : undefined), t('新会话', 'New session'));
  const readTurns = useMemo(createConversationTurnsReader, [data.runtimeId, data.state?.sessionId, data.draftId]);
  const turns = useMemo(() => readTurns(data.messages, data.preferences.language), [data.messages, data.preferences.language, readTurns]);
  const nativeTurns = useMemo(() => coding && workerTool === 'turns' ? [...dispatchTurns,
    ...createConversationTurnsReader()(coding.messages, data.preferences.language).map(turn => ({
      ...turn, preview: localText(turn.preview),
    }))] : [], [coding, dispatchTurns, workerTool, data.preferences.language]);
  const contextUsage = navigationTarget ? navigationTarget.selection?.contextUsage : data.stats?.contextUsage;
  const commandContext = useMemo(() => ({ usage: contextUsage, language: data.preferences.language }),
    [contextUsage, data.preferences.language]);
  const workspaceTitle = (path: string) => data.preferences.workspaceNames?.[workspaceKey(path)] || basename(path);
  const githubContextSession = contextMenu?.type === 'session' ? data.sessions.find(session => session.id === contextMenu.id && session.path && !session.independent) : undefined;
  const githubContextPath = contextMenu?.type === 'workspace' ? contextMenu.id : githubContextSession?.workspacePath ?? githubContextSession?.cwd;
  const githubContextProject = githubContextPath && data.preferences.workspaces.find(path => workspaceKey(path) === workspaceKey(githubContextPath));
  const openGitHubWorkspace = (scope: GitHubScope, pull?: GitHubWorkspaceTarget['pull'], session?: Session) => {
    session ??= scope.sessionId ? data.sessions.find(item => item.id === scope.sessionId) : undefined;
    pluginOpener.current = contextMenu?.trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setSshOpen(false); setSitesOpen(false); setFulltextOpen(false); setScheduledOpen(false); setUtilityView(null); setRemoteOpen(false);
    setDetails(''); setExpandedRightPanel(null); setCompactSidebarOpen(false);
    setDesktopMainId(undefined); setDesktopSideId(undefined);
    setPluginsOpen({ scope, pull, workspaceName: workspaceTitle(scope.workspace), sessionName: session ? sessionTitle(session, t('会话', 'Conversation')) : undefined });
  };
  const closeGitHubWorkspace = () => { closePluginMain(); setGitHubWorkbenchVersion(value => value + 1); };
  function openGitWorkbench(path?: string) {
    setSshOpen(false);
    setGitProject(path);
    setCompactSidebarOpen(false);
    setSitesOpen(false); setUtilityView(null); setRemoteOpen(false); setScheduledOpen(false); setPluginsOpen(false); setFulltextOpen(false);
    setDesktopSideId(undefined);
    setDetails('');
    setRightPanel('git');
  }
  const showOperationError = (error: unknown, path = unavailableDirectory(error)) => {
    if (path) { setWorkspaceAttemptIssue(path); setError(''); }
    else setError(composerErrorText(error, latestData.current.preferences.language));
  };
  const run = async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    const revision = presentationRevision.current;
    const sequence = navigationSequence.current;
    const owner = composerKey(composerOwner(latestData.current));
    try { setError(''); return await action(); } catch (error) {
      const path = unavailableDirectory(error);
      if (!path || revision === presentationRevision.current && sequence === navigationSequence.current
        && owner === composerKey(composerOwner(latestData.current))) showOperationError(error, path);
    }
  };
  const changeOfficialAccount = (action: 'login' | 'logout' | 'activate' | 'forget') => void run(async () => {
    const saved = settings?.account.savedChannel;
    const setChanging = action === 'login' ? setLoggingIn : setLoggingOut;
    setChanging(true);
    setAccountRemoteFeedback(undefined);
    try {
      const result = action === 'login' ? await bridge!.login(loginProfile, loginProfile.startsWith('platform_') ? key : undefined)
        : action === 'logout' ? await bridge!.logout() : await bridge!.savedChannel(action, saved!.revision);
      setKey('');
      if (action === 'logout') chooseLoginProfile(loginProfile.endsWith('oversea') ? 'step_plan_oversea' : 'step_plan');
      if (action === 'activate') chooseLoginProfile(saved!.profile);
      if (result?.remotePaused) setAccountRemoteFeedback({ reason: 'completed' });
      setSettings(await bridge!.settings());
      await applySnapshot(() => bridge!.snapshot());
    } catch (error) {
      const detail = accountRemoteError(error);
      if (!detail) throw error;
      setAccountRemoteFeedback(detail);
      if (detail.reason === 'remote-paused') {
        setSettings(await bridge!.settings());
        await applySnapshot(() => bridge!.snapshot());
      }
    } finally { setChanging(false); }
  });
  const rememberView = (persist = true) => {
    const previous = view.current;
    if (previous.sessionId) composerBySession.current.set(previous.sessionId, {
      draft: previous.draft, quotes: previous.quotes, attachments: previous.attachments,
      ...captureVisibleReadingPosition(scroll.current, latestData.current.messages, follow.current),
    });
    const session = latestData.current.sessions.find(session => session.id === previous.sessionId);
    if (session) readingCache.current.set(session, latestData.current.messages, latestData.current.modelChanges);
    if (persist) saveWindowPresentation();
  };
  const currentPresentation = (): WindowPresentation => ({
    position: captureReadingPosition(scroll.current, latestData.current.messages, follow.current),
    disclosures: [...(disclosuresByOwner.current.get(composerKey(composerOwner(latestData.current))) ?? disclosures)].slice(-512),
  });
  const saveWindowPresentation = () => {
    if (navigationPending.current || switching.current || pendingPresentationRestores.current
      || readingRestore.current && readingRestore.current.expectedTop === undefined) return;
    const owner = composerOwner(latestData.current);
    if (owner && bridge?.windowPresentation)
      void bridge.windowPresentation(owner, currentPresentation(), latestData.current.windowPresentationRevision ?? 0).catch(() => {});
  };
  savePresentationRef.current = saveWindowPresentation;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const save = () => savePresentationRef.current();
    const schedule = () => { clearTimeout(timer); timer = setTimeout(save, 180); };
    window.addEventListener('blur', save);
    window.addEventListener('pagehide', save);
    document.addEventListener('scroll', schedule, true);
    document.addEventListener('click', schedule, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('blur', save); window.removeEventListener('pagehide', save);
      document.removeEventListener('scroll', schedule, true); document.removeEventListener('click', schedule, true);
    };
  }, []);
  const handoff = async (action?: string, payload?: unknown) => {
    await composer.client.flush();
    const owner = composerOwner(latestData.current);
    if (owner) await bridge!.windowPresentation(owner, currentPresentation(), latestData.current.windowPresentationRevision ?? 0);
    if (action) await bridge!.miniChatMainAction(action, payload);
    else await bridge!.miniChatReturn(currentPresentation());
  };
  const restoreWindowPresentation = (value: Snapshot, navigationPosition?: ReadingPosition, handoffTop?: number) => {
    const key = composerKey(composerOwner(value));
    let memory = disclosuresByOwner.current.get(key);
    if (value.windowPresentation) memory = new Map(value.windowPresentation.disclosures);
    if (!memory) memory = new Map();
    disclosuresByOwner.current.delete(key); disclosuresByOwner.current.set(key, memory);
    while (disclosuresByOwner.current.size > 64) disclosuresByOwner.current.delete(disclosuresByOwner.current.keys().next().value!);
    setDisclosures(memory);
    const position = navigationPosition ?? value.windowPresentation?.position;
    if (position) {
      follow.current = position.follow;
      scrollIntent.current = position.follow ? undefined : 'backward';
      readingRestore.current = { runtimeId: value.runtimeId, position, handoffTop };
      setAwayFromBottom(!position.follow);
    }
  };
  const installSnapshot = (value: Snapshot) => {
    const revision = value.windowPresentationRevision ?? 0;
    if (revision < presentationRevision.current) return false;
    acceptQuitReview(value.quitReview);
    if (!messageRevision.current.acceptSnapshot(value)) return false;
    registerPluginThemes(value.themePacks ?? []);
    // Consecutive snapshots can arrive before the rendered view ref advances.
    const changedOwner = composerKey(composerOwner(value)) !== composerKey(composer.client.active?.owner);
    if (viewId.current !== value.runtimeId || changedOwner || navigationPending.current
      || revision !== presentationRevision.current) {
      setWorkspaceAttemptIssue(null);
      if (!navigationPending.current) rememberView();
      const sessionId = value.state?.sessionId;
      const saved = sessionId ? composerBySession.current.get(sessionId) : undefined;
      const pending = navigationPending.current;
      const viewport = scroll.current;
      const painted = pending?.session.id === sessionId && pending?.reading && viewport
        && transcript.current?.dataset.transcriptSession === sessionId;
      const handoff = painted ? captureReadingPosition(viewport, pending.reading!.messages, follow.current) : undefined;
      composer.client.select(composerOwner(value));
      setArrivingUser(null);
      setError(composerErrorText(value.state?.sessionId ? errorsBySession.current.get(value.state.sessionId) ?? '' : '', value.preferences.language));
      setNotice(value => value?.icon ? value : null); setDetails('');
      if (value.state?.sessionId) errorsBySession.current.delete(value.state.sessionId);
      stoppingRef.current = false; setStopping(false);
      follow.current = saved?.follow ?? true;
      followedLayout.current = undefined;
      scrollIntent.current = follow.current ? undefined : 'backward';
      touchY.current = undefined;
      setAwayFromBottom(!follow.current);
      readingRestore.current = saved && !saved.follow ? { runtimeId: value.runtimeId, position: saved } : undefined;
      restoreWindowPresentation(value, handoff ?? (pending?.session.id === sessionId && pending?.reading ? saved : undefined),
        handoff?.anchor ? viewport?.getBoundingClientRect().top : undefined);
    }
    if (!value.state?.isStreaming || changedOwner || viewId.current !== value.runtimeId
      || value.messages.length !== latestData.current.messages.length
      || value.messages.at(-1)?.timestamp !== latestData.current.messages.at(-1)?.timestamp) setWaitingForTurn(false);
    viewId.current = value.runtimeId;
    setPreparedMarkdown(previous => previous?.sessionId === value.state?.sessionId ? previous : undefined);
    presentationRevision.current = revision;
    composer.client.select(composerOwner(value));
    readingCache.current.retain(value.sessions);
    latestData.current = value;
    setData(value); setBusy(Boolean(value.state?.isStreaming));
    setRequests(value.requests ?? []);
    setRunMetrics(value.state?.sessionId ? metricsBySession.current.get(value.state.sessionId) ?? null : null);
    if (value.restartRemoteNotRestored) setError(t('运行时已重启，远程回传未恢复。请在远程访问中重新选择此会话。',
      'Runtime restarted, but Remote forwarding did not resume. Reselect this session in Remote Access.'));
    return true;
  };
  const refresh = async () => {
    if (!bridge) return;
    const id = viewId.current;
    const value = await bridge.snapshot();
    if (!switching.current && !navigationPending.current && id === viewId.current && (!id || value.runtimeId === id)) installSnapshot(value);
  };
  const leaveReading = () => {
    const pending = navigationPending.current;
    if (!pending) return;
    coldRequests.current.get(pending.session.id)?.abort();
    if (bridge?.coldCancel) void bridge.coldCancel(pending.session.id).catch(() => {});
    if (pending.reading && previewPosition.current) {
      const saved = composerBySession.current.get(pending.session.id);
      composerBySession.current.set(pending.session.id, {
        draft: '', quotes: [], attachments: [], ...saved, ...previewPosition.current,
      });
    }
    void bridge?.cancelSessionReading?.(pending.sequence).catch(() => {});
    markdownPreparation.current?.abort();
    setPreparedMarkdown(undefined);
    navigationPending.current = null;
    previewPosition.current = undefined;
    setNavigationTarget(null);
  };
  const applySnapshot = async (action: () => Promise<Snapshot | null>) => {
    setSitesOpen(false);
    setFulltextOpen(false);
    setSearchLocation(undefined);
    // A subagent record belongs to the session that spawned it; switching must not leave it open.
    setSelectedSubagent(null);
    setSelectedBackgroundLane(undefined);
    setSelectedBackgroundAgent(undefined);
    setSelectedWorkflow(null); setSelectedWorkflowAgent(null); setSubagentView('agent');
    if (switching.current) return;
    cancelFirstSend();
    leaveReading();
    setWorkspaceAttemptIssue(null);
    switching.current = true; setLoading(true);
    let succeeded = false;
    await run(async () => { const result = await action(); if (result) installSnapshot(result); succeeded = true; });
    switching.current = false; setLoading(false);
    // Include events that arrived between the navigation snapshot and its paint.
    if (succeeded) void run(refresh);
  };
  const navigateSession = async (session: Session, cronRuntimeId?: string, keepUtility = false) => {
    setSshOpen(false); setSitesOpen(false);
    setRemoteOpen(false);
    setPluginsOpen(false);
    setFulltextOpen(false);
    setSearchLocation(undefined);
    if (!keepUtility) setUtilityView(null);
    if (!cronRuntimeId) setScheduledOpen(false);
    if (!bridge || switching.current && !navigationPending.current) return false;
    if (!cronRuntimeId && !navigationPending.current && session.id === view.current.sessionId && data.status === 'connected') return true;
    cancelFirstSend();
    if (!navigationPending.current) rememberView();
    else leaveReading();
    markdownPreparation.current?.abort();
    const preparation = new AbortController();
    markdownPreparation.current = preparation;
    const sequence = ++navigationSequence.current;
    const reading = readingCache.current.get(session);
    // Parse cold history alongside runtime startup; cached readings stay immediate.
    let parsing: Promise<PreparedMarkdown | undefined> | undefined = reading ? Promise.resolve(undefined) : undefined;
    const prepare = (messages: Message[]) => parsing ??= prepareHistoryMarkdown(messages, preparation.signal);
    navigationPending.current = { sequence, session, reading };
    if (cronRuntimeId) setRemoteWait(undefined);
    composer.client.track({ sessionId: session.id });
    const targetPanelOwner = composerKey({ sessionId: session.id });
    const targetPanel = panelState.remembered.has(targetPanelOwner) ? panelState.remembered.get(targetPanelOwner) : 'auto';
    previewSummary.current = targetPanel === 'summary' || targetPanel === 'auto' && summarySpace;
    previewSummaryChanged.current = false;
    setNavigationSummary(previewSummary.current);
    previewPosition.current = composerBySession.current.get(session.id) ?? { follow: true, top: 0 };
    follow.current = previewPosition.current.follow;
    followedLayout.current = undefined;
    scrollIntent.current = follow.current ? undefined : 'backward';
    setAwayFromBottom(!follow.current);
    readingRestore.current = undefined;
    switching.current = true; setLoading(true);
    setNavigationTarget({ session, reading, local: !cronRuntimeId && Boolean(session.path) });
    setError(''); setDetails(''); setDesktopSideId(undefined); setExpandedRightPanel(null); setWorkspaceAttemptIssue(null); setRequests([]);
    setReferencesOpen(false);
    setSelectedSubagent(null); setSelectedBackgroundLane(undefined); setSelectedBackgroundAgent(undefined); setSelectedWorkflow(null); setSelectedWorkflowAgent(null); setSubagentView('agent'); setContextMenu(null);
    setQueuePreviewOpen(false); setLiveChangesOpen(false);
    if (!reading && !cronRuntimeId && bridge.sessionReading) void bridge.sessionReading(session.id, sequence).then(async value => {
      const pending = navigationPending.current;
      if (pending?.sequence !== sequence) return;
      if (!value) {
        setNavigationTarget(current => current?.session.id === session.id ? { ...current, readingUnavailable: true } : current);
        return;
      }
      if (value.sessionId !== session.id) return;
      if ('unavailable' in value) {
        setNavigationTarget(current => current?.session.id === session.id ? { ...current, readingUnavailable: true,
          attachmentIssue: value.unavailable.startsWith('attachment-') ? value.unavailable : undefined } : current);
        return;
      }
      const trees = await prepare(value.messages);
      if (navigationPending.current?.sequence !== sequence) return;
      pending.reading = value;
      setPreparedMarkdown({ sessionId: session.id, trees });
      setNavigationTarget(current => current?.session.id === session.id ? { ...current, reading: value } : current);
    }).catch(() => {
      if (navigationPending.current?.sequence === sequence)
        setNavigationTarget(current => current?.session.id === session.id ? { ...current, readingUnavailable: true } : current);
    });
    let failed = false;
    try {
      const navigation = cronRuntimeId ? bridge.cronOpenHost(cronRuntimeId) : bridge.navigateSession(session.id, sequence);
      if (!cronRuntimeId && bridge.sessionSelectionPreview) {
        const installSelection = (selection: SessionSelectionPreview) => {
          if (navigationPending.current?.sequence !== sequence || selection.sessionId !== session.id) return;
          setNavigationTarget(current => current?.session.id === session.id && navigationPending.current?.sequence === sequence
            ? { ...current, selection } : current);
        };
        void bridge.sessionSelectionPreview(session.id, sequence).then(installSelection, () => installSelection({ sessionId: session.id }));
      }
      const result = await navigation;
      if (navigationPending.current?.sequence !== sequence) return false;
      if (!result) throw new Error(t('会话切换已取消', 'Session navigation was cancelled'));
      const trees = await prepare(result.messages);
      if (navigationPending.current?.sequence !== sequence) return false;
      setPreparedMarkdown({ sessionId: session.id, trees });
      const saved = composerBySession.current.get(session.id);
      if (navigationPending.current.reading && previewPosition.current) composerBySession.current.set(session.id, {
        draft: saved?.draft ?? '', quotes: saved?.quotes ?? [], attachments: saved?.attachments ?? [], ...previewPosition.current,
      });
      if (result.state?.sessionId !== session.id || !installSnapshot(result)) {
        const latest = await bridge.snapshot();
        if (navigationPending.current?.sequence !== sequence) return false;
        if (latest.state?.sessionId !== session.id || !installSnapshot(latest)) throw new Error(t('会话状态已变化，请重试', 'Conversation state changed; try again'));
      }
      if (cronRuntimeId) setScheduledOpen(false);
      if (previewSummaryChanged.current) setRightPanel(previewSummary.current ? 'summary' : null);
    } catch (error) {
      if (navigationPending.current?.sequence !== sequence) return false;
      failed = true;
      // Preview is inert: a failed runtime must not replace it with the prior
      // active conversation. Reading may still complete after startup failed.
      setNavigationTarget(current => current?.session.id === session.id ? { ...current, failed: true } : current);
      showOperationError(error);
    } finally {
      if (navigationPending.current?.sequence === sequence) {
        switching.current = false; setLoading(false); setRemoteWait(undefined);
        if (!failed) {
          preparation.abort();
          void bridge.cancelSessionReading?.(sequence).catch(() => {});
          navigationPending.current = null; previewPosition.current = undefined;
          setNavigationTarget(null);
          void run(refresh);
        }
      }
    }
    return !failed;
  };
  const rawCommand = async (type: string, args?: Record<string, unknown>) => {
    if (navigationPending.current) throw new Error(t('请等待会话打开', 'Wait for the conversation to open'));
    const id = viewId.current;
    if (type === 'set_model' || type === 'set_thinking_level') {
      const draftId = latestData.current.draftId;
      const key = id ?? draftId;
      if (!key) return;
      const submit = () => bridge!.command(type, { ...args, draftId }, id);
      const pending = modelRequests.current.get(key);
      const request = pending ? pending.catch(() => {}).then(submit) : submit();
      modelRequests.current.set(key, request);
      try { await request; }
      finally { if (modelRequests.current.get(key) === request) modelRequests.current.delete(key); }
      return;
    }
    const result = await bridge!.command(type, args, id);
    if (type === 'new_session') installSnapshot(result);
    else if (!['prompt', 'abort', 'extension_ui_response'].includes(type) && id === viewId.current) await refresh();
    return result;
  };
  const command = async (type: string, args?: Record<string, unknown>) => run(() => rawCommand(type, args));
  const mainActionRef = useRef<(event: RuntimeEvent) => Promise<void>>(async () => {});
  const notificationOpenRef = useRef<(event: RuntimeEvent) => Promise<void>>(async () => {});
  useEffect(() => {
    void run(refresh).finally(() => setLoading(false));
    if (!bridge) return;
    if (!isMini) prepareCompletionSound();
    void bridge.miniChatState?.().then(value => { if (value?.open !== undefined) setMiniState(value); }).catch(() => {});
    const unsubscribe = bridge.onEvent(event => {
      if (event.type === 'desktop_navigation_wait') {
        if (navigationPending.current?.sequence === event.requestId) setRemoteWait(remoteNavigationWait(event.waiting));
        return;
      }
      if (event.type === 'desktop_capture_presentation') { saveWindowPresentation(); return; }
      if (event.type === 'desktop_mini_chat') { setMiniState(event.state); return; }
      if (event.type === 'desktop_suggestions') { setData(value => ({ ...value, suggestions: event.flags, suggestionRound: undefined })); return; }
      if (event.type === 'desktop_preferences') {
        setData(value => ({ ...value, preferences: { ...event.preferences, workspace: value.preferences.workspace } })); return;
      }
      if (event.type === 'desktop_custom_background') {
        setData(value => ({ ...value, customBackground: event.state })); return;
      }
      if (event.type === 'desktop_view_changed' && event.surface === (isMini ? 'mini' : 'main')) {
        cancelFirstSend();
        const wasReading = Boolean(navigationPending.current);
        if (wasReading) {
          leaveReading();
          switching.current = false;
          setLoading(false);
        }
        // Revealing the old view can emit scroll/blur before the transferred snapshot arrives.
        if (event.restorePresentation) pendingPresentationRestores.current++;
        if (!isMini && event.restorePresentation) {
          finishSettingsClose();
          setSshOpen(false); setSitesOpen(false); setRemoteOpen(false); setUtilityView(null); setScheduledOpen(false);
          setPluginsOpen(false); setFulltextOpen(false); setDetails(''); setExpandedRightPanel(null);
        }
        void run(async () => {
          try {
            if (!wasReading) rememberView(false);
            const value = await bridge.snapshot();
            if (event.restorePresentation) {
              // Do not persist the previous viewport while the handoff is in flight.
              flushSync(() => { if (installSnapshot(value)) restoreWindowPresentation(value); });
              followLayout();
            } else installSnapshot(value);
          } finally {
            if (event.restorePresentation) pendingPresentationRestores.current--;
          }
        }); return;
      }
      if (event.type === 'desktop_draft_created' && event.draftId === view.current.draftId && !switching.current) {
        if (event.sessionId) promoteDraftPanel(event.draftId, event.sessionId);
        void run(refresh); return;
      }
      if (event.type === 'desktop_draft_changed' && event.draftId === view.current.draftId && !switching.current) {
        void run(refresh); return;
      }
      if (event.type === 'desktop_draft_model') {
        const update = event as RuntimeEvent & DraftModelUpdate;
        setData(d => d.draftId === update.draftId && d.state ? { ...d, state: { ...d.state, ...update.state } } : d);
        return;
      }
      if (event.type === 'desktop_main_action' && !isMini) {
        void run(() => mainActionRef.current(event)); return;
      }
      if (event.type === 'desktop_notification_open') {
        if (!isMini) void run(() => notificationOpenRef.current(event));
        return;
      }
      if (event.type === 'desktop_quit_review') { acceptQuitReview(event.state); return; }
      if (event.type === 'desktop_task_completed') {
        if (!isMini) playCompletionSound({ runtimeId: event.runtimeId, sessionId: event.sessionId }, event.playSound === true);
        return;
      }
      if (event.type === 'desktop_runtime_replaced') {
        const previousId = viewId.current;
        if (switching.current || !event.sessionId || previousId !== event.previousRuntimeId
          || view.current.sessionId !== event.sessionId) return;
        cancelFirstSend();
        void run(async () => {
          const value = await bridge.snapshot();
          if (!switching.current && viewId.current === previousId && view.current.sessionId === event.sessionId
            && value.runtimeId === event.runtimeId && value.state?.sessionId === event.sessionId) installSnapshot(value);
        });
        return;
      }
      if (event.type === 'desktop_sessions_changed') {
        void run(async () => {
          await refresh();
          setStatusRevision(value => value + 1);
        });
        return;
      }
      if (event.sessionId && ['desktop_model_selection', 'desktop_history', 'message_start', 'message_update', 'message_end', 'tool_execution_update', 'tool_execution_end'].includes(event.type)) {
        readingCache.current.delete(event.sessionId);
      }
      if (event.type === 'desktop_runtimes') {
        const runtimes: RuntimeSummary[] = event.runtimes;
        for (const runtime of runtimes) sessionActivity.current.set(runtime.sessionId, runtime.status);
        setData(previous => ({ ...previous, runtimes, unreadSessionIds: event.unreadSessionIds ?? [],
          residentPermissionPresets: event.residentPermissionPresets ?? previous.residentPermissionPresets,
          sessions: updateSidebarSessionNames(previous.sessions, runtimes) }));
        return;
      }
      if (event.type === 'desktop_permission' && event.residentPermissionPresets)
        setData(previous => ({ ...previous, residentPermissionPresets: event.residentPermissionPresets }));
      if (!event.desktopReviewPending && !event.desktopReviewContinuation && ['agent_start', 'turn_start', 'tool_execution_start', 'tool_execution_end', 'message_update', 'message_end', 'agent_end', 'agent_settled'].includes(event.type)
        || event.type === 'desktop_completion_review' && !reviewActive(event.review)) {
        const receivedAt = performance.now();
        const id = event.sessionId ?? view.current.sessionId;
        if (id) metricsBySession.current.set(id, updateRunMetrics(metricsBySession.current.get(id) ?? null,
          event.type === 'desktop_completion_review' ? { ...event, type: 'agent_end' } : event, receivedAt));
        if (!switching.current && !navigationPending.current && (!event.runtimeId || event.runtimeId === viewId.current)) {
          if (event.type === 'agent_start' && !event.desktopRecoveryContinuation) setClock(receivedAt);
          setRunMetrics(id ? metricsBySession.current.get(id) ?? null : null);
        }
      }
      if (event.type === 'extension_ui_request' && event.method === 'set_editor_text') {
        if (isMini) return;
        if (!switching.current && !navigationPending.current && (!event.runtimeId || event.runtimeId === viewId.current)) {
          view.current = { ...view.current, draft: event.text };
          setDraft(event.text);
        } else if (event.sessionId) {
          if (!isMini) composer.client.update({ sessionId: event.sessionId }, value => ({ ...value, text: event.text }));
        }
        return;
      }
      if (event.runtimeId && (event.runtimeId !== viewId.current || switching.current || navigationPending.current)) return;
      if (['extension_ui_request', 'desktop_ui_expired', 'desktop_model_selection', 'desktop_queue', 'desktop_history', 'desktop_startup_changed', 'message_start', 'message_update', 'message_end', 'tool_execution_update', 'tool_execution_end'].includes(event.type)
        && !messageRevision.current.acceptEvent(event)) return;
      if (event.type === 'agent_end' || event.type === 'tool_execution_end'
        && ['enter_plan_mode', 'exit_plan_mode'].includes(event.toolName)) setStatusRevision(value => value + 1);
      if (event.type === 'desktop_model_selection') setData(d => d.runtimeId === event.runtimeId && d.state?.sessionId === event.sessionId ? ({
        ...d, modelSelection: event.modelSelection, modelChanges: event.modelChanges,
        state: d.state && event.state ? { ...d.state, ...event.state } : d.state,
      }) : d);
      if (event.type === 'desktop_queue') setData(d => ({ ...d, pendingMessages: event.pendingMessages }));
      if (event.type === 'desktop_stats') setData(d => ({ ...d, stats: event.stats }));
      if (event.desktopEstimate) setData(d => ({ ...d, estimate: event.desktopEstimate }));
      if (event.type === 'desktop_history') setData(d => ({ ...d, messages: event.messages }));
      if (event.type === 'desktop_startup_changed')
        setData(d => d.runtimeId === event.runtimeId && d.state && d.state.sessionId === event.startup?.sessionId
          ? { ...d, state: { ...d.state, desktopStartup: event.startup } } : d);
      if (event.type === 'desktop_ui_expired') {
        questionDrafts.current.delete(event.id);
        setRequests(previous => previous.filter(request => request.id !== event.id));
      }
      const waiting = awaitingTurnMessage(event);
      if (waiting !== undefined) setWaitingForTurn(waiting);
      if (event.type === 'agent_start') {
        setData(value => ({ ...value, suggestionRound: undefined }));
        setBusy(true);
      }
      if (['live_context', 'compaction_end', 'auto_compaction_end', 'auto_clm_end', 'agent_end', 'agent_settled', 'desktop_history'].includes(event.type)) setStatusRevision(value => value + 1);
      if (['compaction_start', 'compaction_end', 'auto_compaction_start', 'auto_clm_start', 'auto_compaction_end', 'auto_clm_end'].includes(event.type))
        setData(d => ({ ...d, state: d.state ? { ...d.state, isCompacting: event.type.endsWith('_start') } : d.state }));
      if ((event.type === 'agent_end' && !event.desktopRecoveryPending || event.desktopRecoverySettled) && !event.desktopReviewPending
        || event.type === 'desktop_completion_review' && !reviewActive(event.review)) {
        setBusy(false);
        // A manual stop refreshes after abort and clear_queue have both settled.
        if (!stoppingRef.current) void run(refresh);
      } else if (event.type === 'agent_settled' && !event.desktopReviewPending
        && !reviewActive(latestData.current.launch?.review) && !stoppingRef.current) {
        // agent_end can precede persistence, or its read can be invalidated by
        // settlement itself. Refresh the saved entries without replaying completion.
        void run(refresh);
      }
      if (event.type === 'desktop_completion_review' && reviewActive(event.review)) setBusy(true);
      if (event.type === 'desktop_exit') { setBusy(false); stoppingRef.current = false; setStopping(false); setRunMetrics(null); setNotice(null); setData(d => ({ ...d, status: 'disconnected', stats: undefined, permissionPreset: undefined })); setRequests([]); }
      if (event.type === 'desktop_permission') setData(d => ({ ...d, permissionPreset: event.preset }));
      if (event.type === 'desktop_launch') setData(d => ({ ...d, launch: event.launch }));
      if (event.type === 'desktop_status') {
        if (event.status === 'connecting') notifiedMcp.current.clear();
        setData(d => ({ ...d, status: event.status }));
      }
      if (event.type === 'desktop_error') setError(event.message);
      if (event.type === 'desktop_theme_packs') {
        registerPluginThemes(event.packs);
        setData(d => ({ ...d, themePacks: event.packs, preferences: event.preferences }));
      }
      if (event.type === 'desktop_system_theme') setSystemDark(Boolean(event.dark));
      if (['message_start', 'message_end'].includes(event.type) && event.message && isUserMessage(event.message)) setArrivingUser(event.message);
      if (['desktop_completion_review', 'message_start', 'message_update', 'message_end', 'agent_end', 'agent_settled', 'desktop_exit'].includes(event.type)) setData(d => ({ ...d, messages: applyMessageEvent(d.messages, event) }));
      if (event.type === 'tool_execution_update' || event.type === 'tool_execution_end') {
        setData(d => ({ ...d, messages: applyToolResult(d.messages, event) }));
      }
      if (event.type === 'extension_ui_request') {
        if (['select', 'input', 'editor', 'confirm'].includes(event.method)) setRequests(r => [...r.filter(v => v.id !== event.id), event as UIRequest]);
        if (event.method === 'notify' && event.message) {
          if (event.notifyType === 'info' && /^Permission mode: (Ask|Approve for Me|Full Access)$/.test(event.message)) return;
          if (event.notifyType === 'info' && /^(?:Goal commands:|Goal set:|Goal (?:resumed|updated|cleared)\.|Goal paused[.;]|Goal token budget:|Plan mode (?:enabled|disabled)\.|Ultra(?:code|loop) (?:is on for the session\.|session mode))/.test(event.message)) return;
          if (event.notifyType === 'warning' || event.notifyType === 'info') {
            const mcpServer = event.notifyType === 'warning' ? mcpFailureName(event.message) : undefined;
            if (mcpServer) {
              setMcpFailures(previous => ({
                ...previous,
                [mcpServer]: { message: event.message, count: (previous[mcpServer]?.count ?? 0) + 1 },
              }));
            }
            if (!mcpServer || !notifiedMcp.current.has(mcpServer)) {
              if (mcpServer) notifiedMcp.current.add(mcpServer);
              setNotice({ id: ++nextNoticeId.current, message: clmNotice(event.message, latestData.current.preferences.language), type: event.notifyType, mcpServer });
            }
          }
          else setError(event.message);
        }
      }
    });
    // The preload snapshot can be stale by the time this runs: a system theme
    // change that landed before the subscription had no listener and was
    // dropped. Subscribe first, then re-read the authoritative value so the
    // dropped change is corrected here and later ones arrive as events.
    void (async () => {
      try { setSystemDark((await bridge.systemTheme()).systemDark); }
      catch (error) { /* keep the preload snapshot */ }
    })();
    return unsubscribe;
  }, []);
  useEffect(() => {
    if (!runMetrics || runMetrics.finishedAt !== undefined) return;
    const timer = setInterval(() => setClock(performance.now()), 1000);
    return () => clearInterval(timer);
  }, [runMetrics?.startedAt, runMetrics?.finishedAt]);
  useEffect(() => {
    if (!connected || !data.runtimeId) {
      setLevels(data.state?.model?.thinkingLevels ?? []);
      setCommands(desktopCommands([]).filter(command => command.name === 'status' || data.draftId && command.source === 'desktop'));
      return;
    }
    const id = data.runtimeId;
    void run(async () => {
      const [effort, available] = await Promise.all([bridge!.command('get_available_thinking_levels', undefined, id), bridge!.command('get_commands', undefined, id)]);
      if (viewId.current === id) {
        setLevels((data.modelSelection?.model ?? data.state?.model)?.thinkingServiceDefault ? [] : effort.levels);
        const catalog = desktopCommands(available.commands).filter(command => command.name !== 'undo');
        if (!isMini && data.state?.desktopPromptUndo === 1)
          catalog.push({ name: 'undo', source: 'desktop', description: t('撤回最后一轮并恢复草稿', 'Undo the last turn and restore the draft') });
        setCommands(catalog);
      }
    });
  }, [connected, data.runtimeId, data.draftId, data.state?.model?.id, data.state?.model?.provider, data.state?.model?.thinkingLevels, data.state?.model?.thinkingServiceDefault, data.modelSelection?.model]);
  useLayoutEffect(followLayout, [data.messages, data.pendingMessages, data.windowPresentationRevision, busy, followLayout]);
  useLayoutEffect(() => () => messageGlide.cancel(), [messageGlide, data.runtimeId, data.state?.sessionId, navigationTarget?.session.id]);
  useLayoutEffect(() => {
    if (arrivingUser && follow.current) messageGlide.arrive(transcript.current, data.messages, arrivingUser);
  }, [arrivingUser, messageGlide]);
  useLayoutEffect(() => {
    const viewport = scroll.current;
    const content = transcript.current;
    if (!viewport || !content) return;
    // ResizeObserver runs before paint, including disclosure and Markdown reflows.
    const observer = new ResizeObserver(followLayout);
    observer.observe(content);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [data.runtimeId, data.state?.sessionId, data.messages.length > 0, navigationTarget?.session.id,
    Boolean(navigationTarget?.reading), hasPendingReceipt, followLayout]);
  useLayoutEffect(() => {
    const viewport = scroll.current, content = transcript.current;
    if (viewport && content) return observeConversationLayout(viewport, content, () => follow.current);
  }, [data.runtimeId, data.state?.sessionId, data.messages.length > 0, navigationTarget?.session.id,
    Boolean(navigationTarget?.reading), hasPendingReceipt]);
  useEffect(() => { attachmentsRef.current = attachments; }, [attachments]);
  const openImage = useCallback<OpenConversationImage>((src, name, anchor, kind) => {
    previewTrigger.current = anchor;
    previewComposerFocus.current = undefined;
    previewAnchorRect.current = (kind === 'diagram' ? anchor.closest('.message-mermaid')?.querySelector('img') ?? anchor
      : anchor.querySelector('img') ?? anchor).getBoundingClientRect();
    previewClosing.current = false;
    previewDrag.current = null;
    previewPlacement.current = kind === 'diagram' ? 'fit' : 'manual';
    previewZoomRef.current = 1;
    setPreviewZoom(1); setPreviewPan({ x: 0, y: 0 }); setPreviewDragging(false);
    setPreview({ src, name, kind });
  }, []);
  const anchorTransform = () => {
    const panel = previewPanel.current;
    const anchor = previewTrigger.current;
    if (!panel) return 'none';
    const rect = anchor?.isConnected ? ((preview?.kind === 'diagram' ? anchor.closest('.message-mermaid') : anchor)
      ?.querySelector('img') ?? anchor).getBoundingClientRect() : previewAnchorRect.current;
    if (!rect || rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth) return 'scale(.96)';
    // Layout coordinates stay stable even while the panel is mid-animation.
    return `translate(${rect.left - panel.offsetLeft}px, ${rect.top - panel.offsetTop}px) scale(${rect.width / panel.offsetWidth}, ${rect.height / panel.offsetHeight})`;
  };
  const closePreview = (focusComposer = false) => {
    const panel = previewPanel.current;
    if (!panel || previewClosing.current) return;
    previewClosing.current = true;
    if (focusComposer) previewComposerFocus.current = quoteScopeRef.current;
    setImageMenu(null);
    previewDrag.current = null; setPreviewDragging(false);
    const from = getComputedStyle(panel).transform;
    previewAnimation.current?.cancel();
    const duration = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 260;
    const animation = panel.animate([{ transform: from, opacity: 1 }, { transform: anchorTransform(), opacity: 0 }], { duration, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'forwards' });
    previewAnimation.current = animation;
    panel.parentElement?.getAnimations().forEach(value => value.cancel());
    panel.parentElement?.animate([{ backgroundColor: 'rgba(0,0,0,.8)' }, { backgroundColor: 'rgba(0,0,0,0)' }], { duration, fill: 'forwards' });
    void animation.finished.then(() => setPreview(null)).catch(() => {});
  };
  useEffect(() => {
    if (!preview) return;
    const panel = previewPanel.current!;
    const duration = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 280;
    previewAnimation.current = panel.animate([{ transform: anchorTransform(), opacity: 0 }, { transform: 'none', opacity: 1 }], { duration, easing: 'cubic-bezier(.22, 1, .36, 1)' });
    panel.parentElement?.animate([{ backgroundColor: 'rgba(0,0,0,0)' }, { backgroundColor: 'rgba(0,0,0,.8)' }], { duration });
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('.image-context')) return;
      if (event.key === 'Escape') { event.preventDefault(); closePreview(); }
      if (event.key === 'Tab') {
        const controls = [...panel.querySelectorAll<HTMLElement>(
          '.attachment-preview-toolbar button:not(:disabled), .attachment-preview-image[tabindex="0"]',
        )];
        if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
        else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
      }
    };
    document.querySelector<HTMLButtonElement>('.attachment-preview-toolbar button:last-child')?.focus();
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown); previewAnimation.current?.cancel();
      previewDrag.current = null; setPreviewDragging(false);
      const target = previewComposerFocus.current === quoteScopeRef.current
        ? document.querySelector<HTMLElement>('main[data-coding] .composer-input') : previewTrigger.current;
      previewComposerFocus.current = undefined;
      if (target?.isConnected) target.focus({ preventScroll: true });
    };
  }, [preview]);
  useEffect(() => {
    applyTheme(data.preferences.theme, systemDark, data.preferences.accentColor);
    document.documentElement.lang = zh ? 'zh-CN' : 'en';
  }, [data.preferences.theme, data.preferences.accentColor, systemDark, zh]);
  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth <= 760 && !compactSidebarRef.current) {
        compactSidebarRef.current = true;
        setCompactSidebar(true);
        setCompactSidebarOpen(false);
      } else if (window.innerWidth >= 840 && compactSidebarRef.current) {
        compactSidebarRef.current = false;
        setCompactSidebar(false);
        setCompactSidebarOpen(false);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useEffect(() => { setAnswer(requests[0]?.prefill ?? ''); setApprovalOpen(true); }, [requests[0]?.id, data.runtimeId]);
  useEffect(() => {
    if (!contextMenu) return;
    const dismiss = () => setContextMenu(null);
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss(); };
    const scroll = (event: Event) => { if (event.target instanceof Element && event.target.matches('.workspace-tree')) dismiss(); };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    document.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    return () => {
      window.removeEventListener('blur', dismiss);
      document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape);
      document.removeEventListener('scroll', scroll, true); window.removeEventListener('resize', dismiss);
    };
  }, [contextMenu]);
  useEffect(() => {
    if (quitReview.request) return;
    if (!settingsOpen && !mcpEdit && !(!sshOpen && requests.length && approvalOpen && !questionnaire(requests[0]) && !planReview(requests[0]) && requests[0]?.title !== 'Desktop Plan refinements' && !permissionApprovalPresentation(requests[0], data.messages, data.preferences.language, data.runtimeId)) && !renaming) return;
    const previous = document.activeElement as HTMLElement | null;
    const dialog = document.querySelector<HTMLElement>('.extension-select-dialog')
      ?? [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1);
    const controls = () => [...(dialog?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]') ?? [])];
    const risk = renaming || sshOpen ? undefined : fullAccessRiskPresentation(requests[0], data.preferences.language);
    const plan = renaming || sshOpen ? undefined : planReview(requests[0]);
    (plan ? dialog?.querySelector<HTMLElement>('button') : risk ? controls().at(-1) : controls()[0])?.focus();
    const handler = (e: KeyboardEvent) => {
      if ((risk || dialog?.classList.contains('extension-select-dialog')) && e.key === 'Escape'
        && !e.isComposing && e.keyCode !== 229 && !e.repeat) {
        e.preventDefault();
        const request = requests[0];
        void run(async () => {
          await bridge!.command('extension_ui_response', { id: request.id, cancelled: true }, request.runtimeId ?? viewId.current);
          setRequests(previous => previous.filter(item => item.id !== request.id));
        });
        return;
      }
      if (e.key !== 'Tab') return;
      const items = controls(); if (!items.length) return;
      if (e.shiftKey && document.activeElement === items[0]) { e.preventDefault(); items.at(-1)?.focus(); }
      else if (!e.shiftKey && document.activeElement === items.at(-1)) { e.preventDefault(); items[0].focus(); }
    };
    document.addEventListener('keydown', handler);
    return () => { document.removeEventListener('keydown', handler); previous?.focus(); };
  }, [settingsOpen, Boolean(mcpEdit), requests[0]?.id, approvalOpen, renaming, quitReview.request?.id, sshOpen]);
  const respond = async (value: Record<string, unknown>) => {
    if (navigationPending.current) return;
    const r = requests[0]; if (!r) return;
    await run(async () => { await bridge!.command('extension_ui_response', { id: r.id, ...value }, r.runtimeId ?? viewId.current); setRequests(q => q.filter(v => v.id !== r.id)); });
  };
  const loginProfileRevision = useRef(0);
  const settingsRequestRevision = useRef(0);
  const mcpEditRequestRevision = useRef(0);
  const chooseLoginProfile = (profile: string) => {
    loginProfileRevision.current++;
    setLoginProfile(profile);
  };
  const editLoginKey = (value: string) => {
    // A delayed settings response must not redirect a key to another region.
    loginProfileRevision.current++;
    setKey(value);
  };
  const closeMcpEdit = useCallback(() => {
    mcpEditRequestRevision.current++;
    setMcpEdit(null);
  }, []);
  const finishSettingsClose = useCallback(() => {
    closeMcpEdit();
    setSettingsOpen(false);
    setSshSettingsTarget(undefined);
    setSettingsClosing(false);
    setSettingsQuery('');
    setSettingsLocation(undefined);
    setAccountRemoteFeedback(undefined);
    setKey('');
    setCapabilityRevision(value => value + 1);
  }, [closeMcpEdit]);
  const closeSettings = () => {
    closeMcpEdit();
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) finishSettingsClose();
    else setSettingsClosing(true);
  };
  const openBrowserProfile = async (profile: BrowserProfile, target: BrowserProfileTarget) => {
    if (!bridge || isMini || sshOpen || navigationPending.current) throw new Error('Browser conversation is unavailable');
    const sequence = ++openingSequence.current;
    const owner = latestData.current.browserOwner;
    const current = () => !navigationPending.current && openingSequence.current === sequence
      && latestData.current.browserOwner === owner;
    const before = await bridge.browserList();
    if (!owner || before.owner !== owner || !current()) throw new Error('Browser conversation changed');
    await bridge.browserProfileOpen(profile, target, before.context);
    if (!current()) return;
    closeSettings();
    setDetails('');
    setRightPanel('browser');
  };
  const openUtilityView = (target: UtilityView) => {
    if (isMini) {
      if (target === 'usage') void run(() => handoff('usage'));
      return;
    }
    setSshOpen(false);
    setRemoteOpen(false);
    setSitesOpen(false);
    setFulltextOpen(false);
    finishSettingsClose();
    setPluginsOpen(false);
    setScheduledOpen(false);
    setUtilityView(target);
    setCompactSidebarOpen(false);
  };
  const openUsage = () => openUtilityView('usage');
  const openRuntimeTasks = () => { if (bridge) openUtilityView('tasks'); };
  const openDeviceStorage = (ledger = false) => {
    setStorageLedger(ledger);
    setStorageFocusRequest(n => n + 1);
    openUtilityView('device-storage');
  };
  const openSites = () => {
    if (!bridge || isMini || navigationPending.current || switching.current) return;
    setSshOpen(false); finishSettingsClose(); setFulltextOpen(false); setUtilityView(null); setScheduledOpen(false); setPluginsOpen(false); setRemoteOpen(false);
    setExpandedRightPanel(null); setCompactSidebarOpen(false); setSitesOpen(true);
  };
  const openScheduled = () => {
    if (isMini) { void run(() => handoff('cron')); return; }
    if (!bridge) return;
    setSshOpen(false); setRemoteOpen(false); setSitesOpen(false);
    setFulltextOpen(false); setUtilityView(null); setPluginsOpen(false); setDetails(''); setExpandedRightPanel(null);
    setScheduledOpen(true); setCompactSidebarOpen(false);
  };
  const openRemote = (pluginSessionId?: string, workers = false, taskId?: string, target?: 'access' | 'profiles' | 'task') => {
    setWorkerReviewKind(target === 'task' ? undefined : target);
    setWorkerApprovalVisit(n => target === 'task' ? n + 1 : 0);
    setSshOpen(false); setSitesOpen(false);
    finishSettingsClose(); setFulltextOpen(false); setUtilityView(null); setScheduledOpen(false); setPluginsOpen(false);
    setDetails(''); setExpandedRightPanel(null); setCompactSidebarOpen(false); setRemotePluginSession(pluginSessionId);
    setRemoteOpen(taskId && workerIndex.accountBinding ? { taskId, binding: workerIndex.accountBinding }
      : workers && workersAvailable ? 'workers' : true);
  };
  const openSsh = () => {
    if (!sshBridge) return;
    finishSettingsClose(); setFulltextOpen(false); setUtilityView(null); setScheduledOpen(false);
    setPluginsOpen(false); setRemoteOpen(false); setSitesOpen(false); setCompactSidebarOpen(false); setContextMenu(null);
    setDetails(''); setSshOpen(true);
  };
  const manageSsh = (target?: SshSettingsTarget) => {
    if (!sshBridge) return;
    setCompactSidebarOpen(false);
    selectSettingsTab('ssh');
    setSshSettingsTarget(target);
    void openSettings();
  };
  // Keep the tree stable while typing or streaming, but invoke the latest shell actions.
  const sshNavigation = useRef({ openSsh, manageSsh });
  useLayoutEffect(() => { sshNavigation.current = { openSsh, manageSsh }; });
  const remoteRows = useMemo(() => {
    if (!sshBridge || !remote.hosts.length) return;
    return { normal: layout.normal, top: layout.top,
      ...sshSidebarRows(ssh, sshActive, data.preferences.language, sessionQuery, sshLabels, sessionLabelFilter, setContextMenu,
        () => sshNavigation.current.openSsh(), target => sshNavigation.current.manageSsh(target)) };
  }, [layout, sshActive, data.preferences.language, sessionQuery, sshLabels, sessionLabelFilter, ssh.projectMenu,
    remote.hosts, remote.devices, remote.route, remote.opening]);
  const addSshProject = () => manageSsh(sshOpen && remote.host ? {
    hostId: remote.host.id, browseConnection: remote.connection?.managed ? remote.connection.id : undefined,
  } : undefined);
  const closeSsh = () => {
    setSshOpen(false);
    requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>('main[data-environment="local"] .composer-input:not([aria-disabled="true"])');
      if (target?.getClientRects().length && !target.closest('[inert]')) target.focus();
      else document.querySelector<HTMLButtonElement>('.window-sidebar-toggle')?.focus();
    });
  };
  const openPlugins = (target?: CapabilityTarget) => {
    if (isMini) { void run(() => handoff('plugins', target)); return; }
    if (!bridge) return;
    setSshOpen(false); setSitesOpen(false);
    finishSettingsClose(); setFulltextOpen(false); setScheduledOpen(false); setUtilityView(null); setRemoteOpen(false);
    setDetails(''); setExpandedRightPanel(null); setCompactSidebarOpen(false);
    setDesktopMainId(undefined); setDesktopSideId(undefined);
    setCapabilityTarget(target); setPluginsVisited(true); setPluginsOpen(true);
    void bridge.settings().then(setSettings).catch(() => setError(t('无法读取插件设置', 'Could not read plugin settings')));
  };
  const settingsCategories = [
    ['account', StepPlatformIcon, '账户', 'Account'], ['providers', ProviderIcon, '供应商', 'Providers'],
    ['model-routing', Route, '模型路由', 'Model routing'],
    ['web-search', WorldSearchIcon, '联网搜索', 'Web search'],
    ...(!isMini ? [['browser', Globe, '内置浏览器', 'Built-in browser'] as const] : []),
    ...(sshBridge ? [['ssh', SshSettingsIcon, 'SSH 连接', 'SSH connections'] as const] : []),
    ...(!isMini ? [['integrations', Blocks, '集成', 'Integrations'] as const] : []),
    ['plugins', Plug, '插件', 'Plugins'], ['mcp', McpIcon, 'MCP', 'MCP'], ['skills', BookOpen, 'Skills', 'Skills'],
    ...(!isMini ? [['hooks', Zap, 'Hooks', 'Hooks'] as const] : []),
    ['subagents', Bot, '子代理', 'Subagents'],
    ...(workersAvailable ? [['workers', WorkerHubIcon, '天工·百工', 'Workers'] as const] : []),
    ['instructions', FileText, '全局指令', 'Global instructions'],
    ...(!isMini ? [['memory', Brain, '记忆', 'Memory'] as const] : []),
    ['git', GitBranch, 'Git', 'Git'], ['general', SettingsIcon, '通用', 'General'],
    ['interface', SlidersHorizontal, '界面复杂度', 'Interface complexity'], ['appearance', Palette, '外观', 'Appearance'],
    ...(!isMini ? [['device-storage', HardDrive, '设备存储', 'Device storage'] as const] : []),
    ['import', ArrowRightLeft, '迁移中心', 'Migration center'],
    ['archived', Archive, '已归档', 'Archived'],
    ['about', Info, '关于', 'About'],
  ] as const;
  const searchingSettings = Boolean(settingsQuery.trim());
  const settingsResults = searchingSettings ? searchSettings(settingsQuery,
    settingsCategories.map(([id, , zh, en]) => [id, t(zh, en), t(en, zh)]), data.preferences.language,
    { runtimeExecution: Boolean(runtimeExecution), runtimeV030: settings?.runtimeV030, workerLedger: Boolean(workerIndex.storageBinding) }) : [];
  const selectSettingsTab = (id: string, anchor?: string) => {
    setSettingsQuery('');
    if (id === 'plugins') { openPlugins(); return; }
    if (id === 'workers' && workersAvailable) { openRemote(undefined, true); return; }
    if (id === 'device-storage') { openDeviceStorage(anchor === 'ledger'); return; }
    if (id !== 'ssh') setSshSettingsTarget(undefined);
    mcpEditRequestRevision.current++;
    setCapabilityTarget(undefined);
    setTab(id);
    setSettingsLocation(anchor === undefined ? undefined : { category: id, anchor });
  };
  const openPluginDesktop = (entry: PluginDesktopEntry, toggle = true) => {
    if (!bridge) return;
    pluginOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openedPluginId.current = entry.id;
    if (entry.frontend && bridge.pluginFrontend) {
      const target = entry.frontend;
      void run(() => bridge.pluginFrontend!({ action: 'open', ref: entry.plugin.package!.ref, ...target }));
      return;
    }
    if (entry.desktop.surface === 'window') {
      void run(() => bridge.pluginWindowOpen({ ref: entry.plugin.package!.ref }));
      return;
    }
    if (entry.desktop.surface === 'main-view' && pluginsOpen && desktopMainId === entry.id) {
      if (toggle) closePluginMain();
      else requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(
        `[data-plugin-workspace="${CSS.escape(entry.id)}"] [role="tab"][aria-selected="true"]`)?.focus({ preventScroll: true }));
      return;
    }
    setSshOpen(false);
    setDesktopVisited(ids => new Set([...ids, entry.id]));
    setPluginsVisited(true);
    setSitesOpen(false);
    finishSettingsClose(); setFulltextOpen(false); setScheduledOpen(false); setUtilityView(null); setRemoteOpen(false);
    setDetails(''); setExpandedRightPanel(null); setCompactSidebarOpen(false);
    if (entry.desktop.surface === 'side-panel') {
      if (desktopSideId === entry.id && desktopSideOpen) { closePluginSide(); return; }
      setPluginsOpen(false); setDesktopSideId(entry.id);
    } else {
      setDesktopSideId(undefined); setDesktopMainId(entry.id); setPluginsOpen(true);
    }
  };
  const openInstalledDesktop = (plugin: CapabilityPlugin) => {
    const desktop = plugin.package?.desktop;
    if (desktop && plugin.package?.provenance === 'recorded') openPluginDesktop({ id: plugin.id, plugin, desktop });
  };
  const configurePluginDesktop = (entry: PluginDesktopEntry) =>
    openPlugins({ page: 'plugins', pluginId: entry.id, detail: 'config' });
  const closeFulltext = () => {
    setFulltextOpen(false);
    // Restored tools can schedule focus of their own during this frame.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const anchor = fulltextAnchor.current;
      const fallback = document.querySelector<HTMLButtonElement>('.window-sidebar-toggle');
      (anchor?.isConnected && !anchor.closest('[inert]') ? anchor : fallback)?.focus();
    }));
  };
  useEffect(() => {
    if (!settingsClosing) return;
    // Keep dismissal reliable if an animation is cancelled or motion preferences change.
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const reduce = () => { if (motion.matches) finishSettingsClose(); };
    const timer = window.setTimeout(finishSettingsClose, 260);
    const containKeyboard = (event: KeyboardEvent) => {
      if ((event.target as Element)?.closest?.('.quit-confirmation')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    document.addEventListener('keydown', containKeyboard, true);
    motion.addEventListener('change', reduce);
    return () => { window.clearTimeout(timer); motion.removeEventListener('change', reduce); document.removeEventListener('keydown', containKeyboard, true); };
  }, [settingsClosing, finishSettingsClose]);
  const openSettings = async () => {
    if (isMini) { await run(() => handoff('settings', tab)); return; }
    mcpEditRequestRevision.current++;
    const request = ++settingsRequestRevision.current;
    const selection = loginProfileRevision.current;
    setSettingsClosing(false); setSettingsOpen(true); await run(async () => {
    const next = await bridge!.settings();
    if (request !== settingsRequestRevision.current) return;
    setSettings(next);
    if (selection === loginProfileRevision.current && next.account.profile && next.profiles.some(profile => profile.id === next.account.profile)) setLoginProfile(next.account.profile);
  }); };
  const openSiteDraft = async (id: string | undefined, choice: { workspace?: string; chooseFolder?: boolean }) => {
    if (!bridge || switching.current || navigationPending.current || preparingFirstSend || pendingFirstSend.current) return false;
    switching.current = true; setLoading(true);
    try {
      await composer.client.flush();
      if (composer.client.active?.conflict) throw new Error('Resolve draft conflict first');
      const next = await bridge.beginSiteDraft(id, choice.workspace, choice.chooseFolder);
      if (!next) return false;
      leaveReading();
      if (!installSnapshot(next)) throw new Error('Could not open the draft');
      setDetails(''); setSitesOpen(false);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.composer-contenteditable, [contenteditable="true"][aria-label]')?.focus());
      return true;
    } finally { switching.current = false; setLoading(false); }
  };
  const addAttachments = (added: ComposerAttachment[], id = view.current.sessionId ?? view.current.draftId) => {
    const background = id && id !== (view.current.sessionId ?? view.current.draftId);
    if (background && !latestData.current.sessions.some(session => session.id === id)) return;
    const owner: ComposerOwner | undefined = id ? latestData.current.sessions.some(session => session.id === id)
      ? { sessionId: id } : { draftId: id } : undefined;
    const previous = owner ? composer.client.peek(owner)?.attachments ?? [] : attachmentsRef.current;
    const next = [...previous, ...added];
    if (next.length > MAX_ATTACHMENTS) throw new Error(t('最多添加 10 个附件', 'Maximum 10 attachments'));
    if (imageBatchTooLarge(next.flatMap(item => item.kind === 'image' ? [item.content] : [])))
      throw new Error(t('图片合计不能超过 20 MiB', 'Total image size exceeds 20 MiB'));
    if (background && owner) composer.client.update(owner, value => ({ ...value, attachments: [...value.attachments, ...added] }));
    else { attachmentsRef.current = next; setAttachments(next); }
  };
  const handleTextPaste = (original: string, text: string, { start, end }: { start: number; end: number }) => {
    if (!pasteOwner || !pasteExceedsPromptLimit(text, start, end, original,
      composer.client.peek(pasteOwner)?.quotes ?? [], data.preferences.language)) return false;
    if (pendingFirstSend.current) cancelFirstSend();
    if (!pastedText.accept(pasteOwner, original, canSavePaste())) {
      setNotice({ id: ++nextNoticeId.current, type: 'info', message: t('请先处理上一次长粘贴', 'Resolve the previous long paste first') });
    }
    return true;
  };
  const removeAttachment = (item: ComposerAttachment, index: number) => {
    setAttachments(value => value.filter((entry, n) => item.kind === 'file' ? entry.kind !== 'file' || entry.id !== item.id : n !== index));
    if (item.kind === 'file' && item.source === 'paste' && pasteOwner) {
      closeFilePreviewTab(`paste:${item.id}`);
      void pastedText.release(pasteOwner, item.id).catch(() => {});
    }
  };
  const importFiles = async (files: File[]) => run(async () => {
    const id = view.current.sessionId ?? view.current.draftId;
    if (!files.length) return;
    const added = await importComposerFiles(bridge!, files, attachmentsRef.current.length, data.preferences.language);
    addAttachments(added, id);
  });
  const canDropFiles = !composerToolsBlocked && !settingsOpen && !preview
    && !(approvalOpen && requests.length);
  useEffect(() => {
    dragDepth.current = 0;
    setDraggingFiles(false);
  }, [canDropFiles, data.state?.sessionId, data.draftId]);
  const fileDropHandlers: React.DOMAttributes<HTMLDivElement> = {
    onDragEnter: e => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      if (canDropFiles) { dragDepth.current++; setDraggingFiles(true); }
    },
    onDragOver: e => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = canDropFiles ? 'copy' : 'none';
    },
    onDragLeave: () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDraggingFiles(false);
    },
    onDrop: e => {
      if (!e.dataTransfer.types.includes('Files') && !e.dataTransfer.files.length) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDraggingFiles(false);
      if (canDropFiles && !navigationPending.current) void importFiles(Array.from(e.dataTransfer.files));
    },
  };
  const stop = async () => {
    if (navigationPending.current) return;
    if (!composerBusy || !connected || stoppingRef.current) return;
    stoppingRef.current = true;
    setStopping(true);
    const id = viewId.current;
    await run(async () => {
      try { await bridge!.command('abort', undefined, id); }
      catch (error) { if (viewId.current === id) throw error; }
      finally {
        try {
          // An agent_end snapshot can still be streaming or invalidated by the queue
          // revision, leaving the live user message without its saved edit point.
          if (viewId.current === id && !switching.current && !navigationPending.current) await run(refresh);
        } finally {
          if (viewId.current === id) {
            stoppingRef.current = false;
            setStopping(false);
          }
        }
      }
    });
  };
  const earlyInput = navigationInput && (navigationInput.text.trim() || navigationInput.attachments.length || navigationInput.quotes.length);
  const canSendCold = Boolean(bridge?.coldComposerTake && navigationOwner && navigationTarget?.local && !navigationTarget.failed
    && !navigationTarget.selection?.unavailable && !remoteWait && !speechActive && !pasteRecovery
    && !composer.client.conflict(navigationOwner) && !coldBlocked && coldStatus !== 'manual-send'
    && earlyInput && !navigationDraft.trimStart().startsWith('/'));
  const cancelCold = (sessionId: string) => {
    coldRequests.current.get(sessionId)?.abort();
    void bridge?.coldCancel?.(sessionId).catch(() => {});
  };
  const sendCold = async () => {
    const pending = navigationPending.current;
    if (!pending || !canSendCold || !navigationInput || coldRequests.current.has(pending.session.id)) return;
    if (navigationTarget?.selection?.permissionPreset === 'full-access') {
      coldUpdate({ sessionId: pending.session.id, status: 'failed', reason: 'full-access' });
      return;
    }
    const id = pending.session.id, attempt = new AbortController();
    const updateRevision = coldUpdates.current;
    coldRequests.current.set(id, attempt);
    coldUpdate({ sessionId: id, status: 'waiting' });
    const current = () => !attempt.signal.aborted && (navigationPending.current?.sequence === pending.sequence
      || !navigationPending.current && navigationSequence.current === pending.sequence && latestData.current.state?.sessionId === id);
    try {
      await composer.client.takeCold({ sessionId: id }, pending.sequence, navigationInput, current);
      if (attempt.signal.aborted) {
        // Cancel could arrive before the reserve IPC replied. The host fences
        // it independently; this covers an attempt still flushing its draft.
        await bridge!.coldCancel(id);
        if (coldUpdates.current === updateRevision) coldUpdate({ sessionId: id, status: 'cancelled' });
      } else if (!current() && coldUpdates.current === updateRevision) coldUpdate({ sessionId: id, status: 'failed' });
    } catch (error) {
      coldUpdate({ sessionId: id, status: attempt.signal.aborted ? 'cancelled' : 'failed' });
      if (current()) setError(composerErrorText(error, data.preferences.language));
    } finally { if (coldRequests.current.get(id) === attempt) coldRequests.current.delete(id); }
  };
  const send = async () => {
    if (navigationPending.current) { await sendCold(); return; }
    if (coldBlocked) return;
    if (visibleSessionId && (coldStatus === 'failed' || coldStatus === 'manual-send' && !manualColdWaiting))
      coldUpdate({ sessionId: visibleSessionId, status: 'restored' });
    if (speechActive || firstSend.current || pendingFirstSend.current || hasUnresolvedPaste()) return;
    const capability = capabilityCommand(draft, attachments.length, quotes.length);
    if (!navigationPending.current && !loading && capability) {
      setDraft(value => value === draft ? '' : value);
      if (isMini) { await run(() => handoff(capability.page === 'plugins' ? 'plugins' : 'settings', capability.page === 'plugins' ? capability : capability.page)); return; }
      if (capability.page === 'plugins') openPlugins(capability);
      else { setCapabilityTarget(capability); setTab(capability.page); void openSettings(); }
      return;
    }
    if (/^\/undo(?:\s|$)/.test(draft.trim())) {
      const latest = [...data.messages].reverse().find(m => m.role === 'user' && m.display !== false);
      if (!latest || draft.trim() !== '/undo' || attachments.length || quotes.length || isMini || data.state?.desktopPromptUndo !== 1)
        setError(t('请在支持撤回的主会话中单独使用 /undo。', 'Use /undo alone in a supported main session.'));
      else await run(() => undoPrompt(latest, true));
      return;
    }
    const local = desktopCommand(draft, attachments.length, quotes.length);
    if (!navigationPending.current && !loading && local) {
      if (local.name === 'btw') {
        if (!connected || !data.runtimeId || !data.state?.sessionId || data.state.isCompacting || firstSend.current
          || settingsOpen || utilityViewOpen || scheduledOpen || fulltextOpen || inspectorExpanded || requests.length) {
          setError(t('请在已连接的会话中发起旁问，整理上下文时暂不可用。', 'Open a connected conversation first. Side questions are unavailable during context maintenance.'));
          return;
        }
        if (local.args.length > MAX_BTW_PROMPT_LENGTH) {
          setError(t('旁问内容不能超过 8000 字符。', 'Side questions are limited to 8,000 characters.'));
          return;
        }
        setDraft(value => value === draft ? '' : value);
        if (isMini) { await run(() => handoff('btw', { question: local.args })); return; }
        setDetails(''); setRightPanel('btw');
        setBtwRequest({ runtimeId: data.runtimeId, sessionId: data.state.sessionId, id: ++btwSequence.current, question: local.args });
        return;
      }
      if (isMini && local.name !== 'compact') {
        setDraft(value => value === draft ? '' : value);
        await run(() => handoff(local.name === 'usage' && local.args === 'account' ? 'settings' : local.name));
        return;
      }
      if (local.name === 'compact') {
        if (!connected || !data.runtimeId || composerBusy || data.state?.isCompacting || firstSend.current) {
          setError(t('请等待当前任务结束，并在已有会话中压缩上下文', 'Wait for the current task to finish and compact an existing conversation'));
          return;
        }
        const message = draft;
        const owner = viewId.current;
        setLoading(true);
        try {
          await run(async () => {
            await rawCommand('compact', { customInstructions: local.args || undefined });
            if (viewId.current === owner) setDraft(value => value === message ? '' : value);
          });
        } finally { setLoading(false); }
        return;
      }
      setDraft(value => value === draft ? '' : value);
      if (local.name === 'usage') {
        if (local.args === 'account') { setTab('account'); await openSettings(); }
        else openUsage();
      } else if (local.name === 'cron') openScheduled();
      else if (local.name === 'todos') {
        setDetails(''); setExpandedRightPanel(null); setWorkflowCatalogRequest(null); setRightPanel('summary');
        setTasksRequest({ runtimeId: data.runtimeId, sessionId: data.state?.sessionId, draftId: data.draftId,
          sequence: ++tasksSequence.current });
      }
      else if (local.name === 'workflows') setWorkflowCatalogRequest({
        runtimeId: data.runtimeId, sessionId: data.state?.sessionId, id: ++workflowCatalogSequence.current,
      });
      else { setDetails(''); setRightPanel(local.name === 'clm' ? 'clm' : 'status'); }
      return;
    }
    if (navigationPending.current || latestData.current.state?.modelAvailabilityIssue || startupBlocked(data.state?.desktopStartup)
      || (!draft.trim() && !attachments.length && !quotes.length) || !connected || loading || firstSend.current) return;
    const message = draft; const attached = attachments; const sentQuotes = quotes; const scope = quoteScope;
    let id = viewId.current;
    let sessionId = data.state?.sessionId;
    let deliveryScope = scope;
    if (sessionId) errorsBySession.current.delete(sessionId);
    const prompt = quotePrompt(message, sentQuotes, data.preferences.language);
    if (prompt.length > MAX_PROMPT_LENGTH) {
      setError(t('消息与引用合计过长，请减少引用或分次发送', 'Message and quotes are too long; remove quotes or send in smaller parts'));
      return;
    }
    let receipt: ComposerReceipt | undefined;
    let inputTaken = false;
    let submittedReceipt = false;
    const input = { text: message, quotes: sentQuotes, attachments: attached };
    firstSend.current = true;
    try {
      const key = id ?? data.draftId;
      if (key) {
        let pending = modelRequests.current.get(key);
        while (pending) {
          await pending;
          const next = modelRequests.current.get(key);
          if (next === pending) break;
          pending = next;
        }
      }
      if (navigationPending.current || switching.current || id !== viewId.current || data.draftId !== latestData.current.draftId
        || hasUnresolvedPaste()) return;
    }
    catch (error) { setError(composerErrorText(error, data.preferences.language)); return; }
    finally { firstSend.current = false; }
    const restoreInput = async (error?: unknown) => {
      if (!inputTaken) return true;
      if (receipt) {
        if (!submittedReceipt) await composer.client.restore(receipt);
        if (error !== undefined && sessionId) errorsBySession.current.set(sessionId, String(error instanceof Error ? error.message : error));
        return quoteScopeRef.current === deliveryScope;
      }
      if (quoteScopeRef.current !== deliveryScope) {
        if (sessionId) {
          const saved = composerBySession.current.get(sessionId);
          if (error !== undefined) errorsBySession.current.set(sessionId, String(error instanceof Error ? error.message : error));
          composerBySession.current.set(sessionId, {
            draft: saved?.draft ? `${message}\n${saved.draft}` : message,
            quotes: restoreQuotes(sentQuotes, saved?.quotes ?? []),
            attachments: [...attached, ...saved?.attachments ?? []],
            follow: saved?.follow ?? true, top: saved?.top ?? 0,
          });
        }
        return false;
      }
      setDraft(value => value ? `${message}\n${value}` : message);
      setQuotes(value => restoreQuotes(sentQuotes, value));
      setAttachments(value => { const restored = [...attached, ...value]; attachmentsRef.current = restored; return restored; });
      return true;
    };
    const attempt = data.draftId ? {} : undefined;
    const originalRecord = composer.client.active;
    const version = originalRecord?.version ?? 0;
    let preparedStartupEpoch: string | undefined;
    const stillCurrent = () => pendingFirstSend.current === attempt && composer.client.active === originalRecord
      && !navigationPending.current && !hasUnresolvedPaste() && viewId.current === id && latestData.current.state?.sessionId === sessionId;
    if (attempt) {
      pendingFirstSend.current = attempt;
      setPreparingFirstSend(true);
    }
    await run(async () => {
      let origin: ReturnType<typeof captureGlide>;
      try {
        if (data.draftId) {
          firstSend.current = true; switching.current = true;
          let created: Snapshot;
          try {
            created = await bridge!.createDraftSession(data.draftId);
            // The creation reply can precede its separately published promotion event.
            if (created.state?.sessionId) {
              composer.client.promote(data.draftId, created.state.sessionId);
              promoteDraftPanel(data.draftId, created.state.sessionId);
            }
            id = created.runtimeId;
            sessionId = created.state?.sessionId;
            if (!id || !sessionId || !installSnapshot(created))
              throw new Error('STARTUP_NOT_READY: session creation changed');
            deliveryScope = `${created.preferences.workspace ?? ''}:${sessionId ?? ''}`;
            quoteScopeRef.current = deliveryScope;
          } finally {
            firstSend.current = false; switching.current = false;
          }
          // Recover events that landed while the new runtime was being adopted.
          void refresh().catch(() => {});
          const unchanged = () => stillCurrent() && composer.client.matches(input, version);
          if (!unchanged()) return;
          if (data.permissionPreset === 'full-access') {
            const permission = await bridge!.command('set_permission_preset', { preset: 'full-access' }, id);
            if (permission?.cancelled || !unchanged()) return;
          }
          const startup = created.state?.desktopStartup;
          if (startup) {
            const deadline = Date.now() + 190000;
            while (unchanged()) {
              const state = await bridge!.sessionStartup(id, sessionId);
              if (!unchanged()) return;
              if (!state || state.startupEpoch !== startup.startupEpoch || state.configurationRevision !== startup.configurationRevision
                || !state.cleanupConfirmed || state.discovery === 'failed' || state.tools.some(tool => tool.cleanupConfirmed === false))
                throw new Error('STARTUP_NOT_READY: runtime recovery requires reconnection');
              if (!startupWaiting(state)) { preparedStartupEpoch = state.startupEpoch; break; }
              if (Date.now() >= deadline) throw new Error('STARTUP_NOT_READY: tool initialization deadline exceeded');
              await new Promise(resolve => setTimeout(resolve, 200));
            }
          }
          if (!unchanged()) return;
        }
        firstSend.current = true;
        try {
          if (!composerBusy && !sentQuotes.length && follow.current && attached.every(item => item.kind === 'image'))
            origin = captureGlide(scroll.current, sessionId, message, attached.map(item => item.content));
          receipt = await composer.client.take(input);
          inputTaken = true;
        } finally {
          firstSend.current = false;
        }
        if (attempt && (!stillCurrent() || originalRecord?.version !== version)) {
          await restoreInput();
          return;
        }
        if (attempt) cancelFirstSend();
        readingRestore.current = undefined;
        attachmentsRef.current = []; scrollIntent.current = undefined; follow.current = true; setAwayFromBottom(false);
        const clears = !attached.length && !sentQuotes.length && prompt.trim() === '/clear';
        if (clears) {
          if (switching.current || navigationPending.current || id !== viewId.current)
            throw new Error(t('会话状态已变化，请重试', 'Conversation state changed; try again'));
          switching.current = true;
          setLoading(true);
        }
        try {
          submittedReceipt = Boolean(receipt);
          messageGlide.arm(origin);
          const submission = bridge!.command('prompt', { message: prompt, composerReceipt: receipt?.token, preparedStartupEpoch,
            images: attached.filter(item => item.kind === 'image').map(item => item.content), files: attached.filter(item => item.kind === 'file').map(item => item.id) }, id);
          if (composerBusy) queueSend.current = submission;
          try {
            const result = await submission;
            if (result?.queued) messageGlide.discard(origin);
            const freshSession: Snapshot | undefined = clears ? result?.freshSession : undefined;
            if (freshSession && id === viewId.current && !installSnapshot(freshSession)) {
              const current = await bridge!.snapshot();
              if (id === viewId.current && current.runtimeId === freshSession.runtimeId) installSnapshot(current);
            }
          } finally { if (queueSend.current === submission) queueSend.current = null; }
        } finally {
          if (clears) {
            switching.current = false;
            setLoading(false);
            void refresh().catch(() => {});
          }
        }
      } catch (e) {
        messageGlide.discard(origin);
        const showError = !attempt || inputTaken || pendingFirstSend.current === attempt;
        if (await restoreInput(e) && showError) throw e;
      } finally {
        if (attempt && pendingFirstSend.current === attempt) cancelFirstSend();
      }
    });
  };
  const queueAction = async (type: 'queue_edit' | 'queue_remove' | 'queue_steer', item: import('./contracts').PendingMessage, message?: string) => {
    if (!bridge || !viewId.current || loading || navigationPending.current) return;
    try { await bridge.command(type, { id: item.id, version: item.version, ...(message === undefined ? {} : { message }) }, viewId.current); }
    catch (error) { setError(String(error instanceof Error ? error.message : error)); throw error; }
  };
  const shortcutSteer = async () => {
    if (navigationPending.current || hasUnresolvedPaste()) return;
    const runtimeId = viewId.current;
    try {
      const pendingSend = queueSend.current;
      if (pendingSend) await pendingSend;
      if (!runtimeId || runtimeId !== viewId.current || hasUnresolvedPaste() || view.current.draft.trim()
        || view.current.attachments.length || view.current.quotes.length) return;
      const result = await bridge!.command('queue_steer_first', undefined, runtimeId);
      if (runtimeId === viewId.current && result?.requiresManualResend)
        setError(t('重发需在队列中选定具体消息。', 'Select the specific queued message to resend it.'));
    } catch (error) { if (runtimeId === viewId.current) setError(String(error instanceof Error ? error.message : error)); }
  };
  const branchMessage = async (message: Message) => {
    if (!bridge || !message.entryId || !viewId.current || !connected || busy || loading || navigationPending.current) return;
    const id = viewId.current;
    await createBranch(() => bridge.branchSession('clone', message.entryId!, id));
  };
  const createBranch = async (action: () => Promise<Snapshot | null>) => {
    await applySnapshot(async () => {
      const result = await action();
      if (result) {
        setSshOpen(false);
        setNotice({ id: ++nextNoticeId.current, message: t('已创建分支会话', 'Branch session created'), type: 'info', icon: 'branch' });
      }
      return result;
    });
  };
  const undoPrompt = async (message: Message, slash = false) => {
    const id = data.runtimeId, sessionId = data.state?.sessionId;
    if (!bridge || !message.entryId || !id || !sessionId || busy || loading || !connected || isMini || navigationPending.current) return;
    await composer.client.flush();
    if (composer.client.active?.conflict || id !== viewId.current || navigationPending.current) throw new Error(t('请先处理草稿冲突。', 'Resolve draft conflicts first.'));
    await bridge.undoPrompt(id, sessionId, message.entryId, slash);
    if (viewId.current === id) await refresh();
  };
  const editMessage = async (message: Message, text: string) => {
    if (!bridge || !message.entryId || !viewId.current || !connected || busy || stoppingRef.current || loading || navigationPending.current) throw new Error(t('会话暂时无法编辑', 'This conversation cannot be edited right now'));
    const id = viewId.current;
    setError('');
    await bridge.retryMessage(message.entryId, text, id);
    if (viewId.current === id) await refresh();
  };
  const diagramFit = useCallback(() => {
    const viewport = previewViewport.current, image = previewImage.current;
    return viewport && image ? diagramFitZoom(viewport.clientWidth, viewport.clientHeight, image.naturalWidth, image.naturalHeight) : 1;
  }, []);
  const constrainDiagramPan = useCallback((pan: { x: number; y: number }, zoom: number) => {
    const viewport = previewViewport.current, image = previewImage.current;
    return viewport && image ? clampDiagramPan(pan, viewport.clientWidth, viewport.clientHeight,
      image.naturalWidth * zoom, image.naturalHeight * zoom) : pan;
  }, []);
  const placeDiagramPreview = useCallback((placement: 'fit' | 'actual') => {
    previewPlacement.current = placement;
    const viewport = previewViewport.current, image = previewImage.current;
    previewZoomRef.current = placement === 'fit' ? diagramFit() : 1;
    setPreviewZoom(previewZoomRef.current);
    setPreviewPan(placement === 'actual' && viewport && image
      ? diagramPanLimits(viewport.clientWidth, viewport.clientHeight, image.naturalWidth, image.naturalHeight)
      : { x: 0, y: 0 });
  }, [diagramFit]);
  const syncDiagramPlacement = useCallback(() => {
    if (previewClosing.current) return;
    const placement = previewPlacement.current;
    if (placement === 'manual') {
      const zoom = previewZoomRef.current;
      setPreviewPan(pan => constrainDiagramPan(pan, zoom));
    } else placeDiagramPreview(placement);
  }, [constrainDiagramPan, placeDiagramPreview]);
  useLayoutEffect(() => {
    const viewport = previewViewport.current;
    if (preview?.kind !== 'diagram' || !viewport) return;
    syncDiagramPlacement();
    const observer = new ResizeObserver(syncDiagramPlacement);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [preview, syncDiagramPlacement]);
  const diagramMinZoom = useCallback(() => Math.min(.1, diagramFit()), [diagramFit]);
  const changePreviewZoom = useCallback((next: number, anchor?: { x: number; y: number }) => {
    const previous = previewZoomRef.current;
    const diagram = preview?.kind === 'diagram';
    const zoom = Math.max(diagram ? diagramMinZoom() : .5, Math.min(5, next));
    if (zoom === previous) return;
    previewPlacement.current = 'manual';
    previewZoomRef.current = zoom;
    if (anchor && previewViewport.current) {
      const rect = previewViewport.current.getBoundingClientRect();
      const x = anchor.x - rect.left - rect.width / 2;
      const y = anchor.y - rect.top - rect.height / 2;
      setPreviewPan(pan => {
        const anchored = { x: x - (x - pan.x) * zoom / previous, y: y - (y - pan.y) * zoom / previous };
        return diagram ? constrainDiagramPan(anchored, zoom) : anchored;
      });
    } else if (diagram) setPreviewPan(pan => constrainDiagramPan(pan, zoom));
    setPreviewZoom(zoom);
  }, [constrainDiagramPan, preview?.kind, diagramMinZoom]);
  const panDiagramByKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || previewClosing.current || previewDrag.current) return;
    const step = 64;
    const x = event.key === 'ArrowLeft' ? step : event.key === 'ArrowRight' ? -step : 0;
    const y = event.key === 'ArrowUp' ? step : event.key === 'ArrowDown' ? -step : 0;
    if (!x && !y) return;
    event.preventDefault();
    event.stopPropagation();
    const pan = constrainDiagramPan({ x: previewPan.x + x, y: previewPan.y + y }, previewZoomRef.current);
    if (pan.x === previewPan.x && pan.y === previewPan.y) return;
    previewPlacement.current = 'manual';
    setPreviewPan(pan);
  };
  useLayoutEffect(() => {
    const viewport = previewViewport.current;
    if (!preview || !viewport) return;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY || previewClosing.current || previewDrag.current) return;
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.16 : 1 / 1.16;
      changePreviewZoom(previewZoomRef.current * factor, { x: event.clientX, y: event.clientY });
    };
    viewport.addEventListener('wheel', wheel, { passive: false });
    return () => viewport.removeEventListener('wheel', wheel);
  }, [preview, changePreviewZoom]);
  const setPreference = async (patch: any) => run(async () => {
    const p = await bridge!.preferences(patch);
    setData(d => ({ ...d, preferences: p }));
    if (patch.interfaceSettings !== undefined) setInterfaceRevision(value => value + 1);
  });
  const saveRightRail = (edit: (layout: RightRailLayout) => RightRailLayout) => {
    if (!bridge) return;
    const writes = railWrites.current;
    const current = writes.pending ?? writes.confirmed ?? normalizeRightRailLayout(latestData.current.preferences.rightRail);
    const layout = edit(current);
    if (layout === current) return;
    // Session snapshots can arrive with older preferences after our save.
    writes.confirmed ??= current;
    writes.pending = layout;
    setEditedRailLayout(layout);
    writes.completed = writes.completed.then(async () => {
      try {
        const saved = await bridge.preferences({ rightRail: layout });
        writes.confirmed = normalizeRightRailLayout(saved.rightRail);
      } catch {
        if (writes.pending === layout) setError(t('无法保存右栏配置，请重试。', 'Could not save the right rail layout. Retry.'));
      } finally {
        if (writes.pending === layout) {
          writes.pending = undefined;
          setEditedRailLayout(writes.confirmed);
        }
      }
    });
  };
  const changeModelFavorite = async (model: Model, favorite: boolean) => {
    const preferences = await bridge!.preferences({ modelFavorite: { provider: model.provider, id: model.id, favorite } });
    setData(value => ({ ...value, preferences }));
  };
  const changeTerminalDock = (next: TerminalDock) => void run(async () => {
    const preferences = await bridge!.preferences({ terminalDock: next });
    setData(value => ({ ...value, preferences }));
    setExpandedRightPanel(null);
    setBottomTerminalOpen(next === 'bottom');
    setRightPanel(value => next === 'right' ? 'terminal' : value === 'terminal' ? null : value);
  });
  const saveMcp = async () => run(async () => {
    if (!mcpEdit) return;
    const parsed = JSON.parse(mcpEdit.args || '[]'); const secrets = JSON.parse(mcpEdit.secrets || '{}');
    await bridge!.saveMcp(mcpEdit.name, { ...mcpEdit.config, args: parsed }, secrets);
    closeMcpEdit(); setSettings(await bridge!.settings()); setCapabilityRevision(value => value + 1);
  });
  const restartCapabilitySession = async () => {
    const next = await bridge!.restart(viewId.current);
    if (!next || !installSnapshot(next)) return false;
    setSelectedSubagent(null); setSelectedBackgroundLane(undefined); setSelectedBackgroundAgent(undefined);
    setSelectedWorkflow(null); setSelectedWorkflowAgent(null); setSubagentView('agent');
    return true;
  };
  const archived = new Set(data.preferences.archivedSessionIds ?? []);
  const archivedSessions = data.sessions.filter(session => archived.has(session.id));
  const miniCatalog = useMemo(() => isMini ? miniChatCatalog(data.sessions, data.preferences, bridge?.platform) : undefined,
    [data.sessions, data.preferences]);
  const miniProjectId = miniCatalog?.sessions.find(session => session.id === data.state?.sessionId)?.projectId
    ?? (data.independent ? MINI_INDEPENDENT_PROJECT : workspaceKey(current?.workspacePath ?? data.preferences.workspace ?? ''));
  const miniProject = miniCatalog?.projects.find(project => project.id === miniProjectId);
  const beginRename = (type: 'session' | 'workspace', id: string) => {
    const session = data.sessions.find(s => s.id === id);
    setRenameTarget({ type, id });
    setName(type === 'session' ? sessionTitle(session, '') : workspaceTitle(id));
    setRenameError('');
    setRenaming(true);
    setContextMenu(null);
  };
  const closeRename = () => {
    if (renameLock.current) return;
    setRenaming(false);
    setRenameTarget(null);
  };
  const updateArchive = async (id: string, restore: boolean, transitionFrom?: number) => {
    setContextMenu(null);
    await run(async () => {
      const ids = latestData.current.preferences.archivedSessionIds ?? [];
      const next = restore ? ids.filter(value => value !== id) : [...new Set([...ids, id])];
      const preferences = await bridge!.preferences({ archivedSessionIds: next });
      latestData.current = { ...latestData.current, preferences };
      setData(previous => ({ ...previous, preferences }));
      const noticeId = ++nextNoticeId.current;
      setNotice({
        id: noticeId, message: restore ? t('会话已恢复', 'Session restored') : t('已归档会话', 'Session archived'),
        type: restore ? 'success' : 'info', icon: restore ? 'restored' : 'archive', transitionFrom,
        actions: restore ? undefined : [
          { label: t('查看', 'View'), onClick: () => { setNotice(null); setTab('archived'); return openSettings(); } },
          { label: t('撤销', 'Undo'), primary: true, onClick: () => updateArchive(id, true, noticeId) },
        ],
      });
    });
  };
  const deleteArchived = async (ids: string[]) => {
    await run(async () => {
      if (!await bridge!.deleteArchivedSessions(ids)) return;
      for (const id of ids) {
        composerBySession.current.delete(id);
        errorsBySession.current.delete(id);
        metricsBySession.current.delete(id);
        sessionActivity.current.delete(id);
      }
      await refresh();
    });
  };
  const saveRename = async () => {
    const next = name.trim();
    if (!bridge || !renameTarget || !next || loading || renameLock.current) return;
    renameLock.current = true;
    setRenameSaving(true);
    setRenameError('');
    try {
      if (renameTarget.type === 'workspace') {
        const names = { ...latestData.current.preferences.workspaceNames, [workspaceKey(renameTarget.id)]: next };
        const preferences = await bridge.preferences({ workspaceNames: names });
        setData(previous => ({ ...previous, preferences }));
      } else {
        await bridge.renameSession(renameTarget.id, next);
      }
      setRenaming(false);
      setRenameTarget(null);
    } catch (error) {
      setRenameError(composerErrorText(error, latestData.current.preferences.language));
    } finally {
      renameLock.current = false;
      setRenameSaving(false);
    }
  };
  const pinnedWorkspaces = new Set(data.preferences.pinnedWorkspaces ?? []);
  const setWorkspaceExpanded = (key: string, expanded?: boolean) => {
    const savedClosed = latestData.current.preferences.collapsedWorkspaces?.includes(key) ?? false;
    const current = workspaceDisclosureRef.current.get(key)?.open ?? !savedClosed;
    const operation = { open: expanded ?? !current };
    workspaceDisclosureRef.current.set(key, operation);
    setWorkspaceDisclosure(new Map(workspaceDisclosureRef.current));
    // Reflect intent immediately, while serializing writes and rolling back only
    // the failed intent, never a newer click on the same group.
    const pending = workspaceDisclosureSave.current.then(async () => {
      const next = new Set(latestData.current.preferences.collapsedWorkspaces ?? []);
      if (operation.open) next.delete(key); else next.add(key);
      const saved = await bridge!.preferences({ collapsedWorkspaces: [...next] });
      latestData.current = { ...latestData.current, preferences: { ...latestData.current.preferences, collapsedWorkspaces: saved.collapsedWorkspaces } };
      setData(previous => ({ ...previous, preferences: { ...previous.preferences, collapsedWorkspaces: saved.collapsedWorkspaces } }));
    }).finally(() => {
      if (workspaceDisclosureRef.current.get(key) === operation) {
        workspaceDisclosureRef.current.delete(key);
        setWorkspaceDisclosure(new Map(workspaceDisclosureRef.current));
      }
    });
    workspaceDisclosureSave.current = pending.catch(() => {});
    return pending;
  };
  const toggleWorkspace = (key: string) => {
    const localKey = data.independent ? '__independent__' : workspaceKey(data.projectPath ?? current?.workspacePath ?? data.preferences.workspace ?? '');
    if (sshOpen && key === localKey) {
      closeSsh();
      setCompactSidebarOpen(false);
      if (workspaceDisclosureRef.current.get(key)?.open ?? !data.preferences.collapsedWorkspaces?.includes(key)) return;
    }
    void run(() => setWorkspaceExpanded(key));
  };
  const createInWorkspace = async (path: string) => {
    setSshOpen(false);
    setRemoteOpen(false);
    setPluginsOpen(false);
    setUtilityView(null);
    setScheduledOpen(false);
    await run(() => setWorkspaceExpanded(workspaceKey(path), true));
    await applySnapshot(() => bridge!.beginSession(path));
  };
  const newSession = () => {
    if (sshOpen) {
      setCompactSidebarOpen(false);
      if (ssh.canCreate) return remote.open();
      manageSsh();
      return;
    }
    setSshOpen(false);
    setRemoteOpen(false); setPluginsOpen(false); setUtilityView(null); setScheduledOpen(false);
    const project = data.projectPath ?? data.taskWorkspace?.project;
    const workspace = project ? data.preferences.workspaces.find(path => workspaceKey(path) === workspaceKey(project))
      : data.independent ? undefined : current?.workspacePath ?? data.preferences.workspace;
    return applySnapshot(() => bridge!.beginSession(workspace, true));
  };
  const openIndependentDraft = () => {
    if (!bridge || loading || switching.current) return;
    setSshOpen(false);
    setRemoteOpen(false); setPluginsOpen(false); setUtilityView(null); setScheduledOpen(false);
    setCompactSidebarOpen(false);
    return applySnapshot(() => bridge.beginSession());
  };
  const openRepositoryChanges = () => {
    if (navigationPending.current || data.runtimeId !== latestData.current.runtimeId) return;
    setRepositoryRequest(value => ({ runtimeId: data.runtimeId, sequence: (value?.sequence ?? 0) + 1 }));
    setDetails('');
    setRightPanel('review');
  };
  const taskWorkspaceSessionId = data.state?.sessionId;
  const taskWorkspaceDraftId = data.draftId;
  const taskWorkspaceOption = bridge && !isMini && taskWorkspaceDraftId && data.draftTaskWorkspace !== undefined
    ? { isolated: data.draftTaskWorkspace, target: data.draftWorkspaceTarget,
      choices: () => bridge.draftWorkspaceChoices(taskWorkspaceDraftId), onError: setError,
      onChange: (isolated: boolean, target?: DraftWorkspaceTarget) =>
        void applySnapshot(() => bridge.setDraftTaskWorkspace(taskWorkspaceDraftId, isolated, target)) }
    : undefined;
  const openLocalProject = () => {
    setRemoteOpen(false); setPluginsOpen(false); setUtilityView(null); setScheduledOpen(false);
    return applySnapshot(async () => {
      const result = await bridge!.chooseSessionProject();
      if (result) setSshOpen(false);
      return result;
    });
  };
  const openProject = () => sshOpen ? addSshProject() : openLocalProject();
  const repairProject = async (path: string) => {
    if (loading) return;
    setLoading(true);
    try {
      await run(async () => {
        const value = await bridge!.relocateWorkspace(path);
        if (!value) return;
        installSnapshot(value); setWorkspaceAttemptIssue(null); setError('');
      });
    } finally { setLoading(false); }
  };
  const confirmRemoveProject = (path: string) => { setError(''); setRemoveProject(path); };
  const toggleSidebar = () => compactSidebar ? setCompactSidebarOpen(open => !open) : setSidebar(open => !open);
  const toggleTerminal = () => {
    if (sshOpen) { ssh.toggle('terminal'); return; }
    if (navigationPending.current) return;
    setSitesOpen(false);
    setRemoteOpen(false); setPluginsOpen(false); setUtilityView(null); setScheduledOpen(false); setFulltextOpen(false);
    setDetails('');
    if (terminalDock === 'bottom') {
      setBottomTerminalOpen(value => !value);
      setExpandedRightPanel(null);
    } else setRightPanel(!details && visibleRightPanel === 'terminal' ? null : 'terminal');
  };
  const openSearch = (text = '', anchor?: HTMLButtonElement) => {
    setSshOpen(false); setSitesOpen(false);
    fulltextAnchor.current = anchor ?? document.querySelector<HTMLButtonElement>('.window-sidebar-toggle');
    setFulltextRequest(previous => ({ id: (previous?.id ?? 0) + 1, text }));
    setRemoteOpen(false); setPluginsOpen(false); setUtilityView(null); setScheduledOpen(false);
    setFulltextOpen(true); setCompactSidebarOpen(false);
  };
  const keyLabel = (action: Parameters<typeof shortcutLabel>[0]) => shortcutLabel(action, bridge?.platform);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const action = appShortcut(event, bridge?.platform);
      if (!action || !bridge || event.target instanceof Element && event.target.closest('.xterm, .user-message-editor, .session-label-context, [role="dialog"], [role="menu"]')
        || feedbackTarget || settingsOpen || preview || renaming || removeProject || editProject || imageMenu || windowMenuOpen
        || !sshOpen && requests.length && approvalOpen || speechConsentOpen || projectPickerOpen) return;
      if (isMini && !['new-session', 'settings'].includes(action)) return;
      if (loading && action !== 'sidebar') return;
      event.preventDefault();
      if (action === 'sidebar') toggleSidebar();
      if (action === 'new-session') void newSession();
      if (action === 'open-project') void openProject();
      if (action === 'settings') void openSettings();
      if (action === 'search' && !sshOpen) openSearch();
      if (action === 'terminal' && !collaboration) toggleTerminal();
    };
    // The plain-text composer suppresses native Mod+B even without bold marks.
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  });
  const feedbackAvailable = Boolean(bridge && data.runtimeId && data.state?.sessionId && !data.draftId
    && !navigationTarget && !loading && !utilityViewOpen && !pluginsOpen && !scheduledOpen && !remoteOpen && !sshOpen && !fulltextOpen);
  const feedbackOpen = Boolean(feedbackAvailable && feedbackTarget
    && feedbackTarget.runtimeId === data.runtimeId && feedbackTarget.sessionId === data.state?.sessionId);
  useEffect(() => { if (!feedbackOpen) setFeedbackTarget(null); }, [feedbackOpen]);

  const menus: WindowMenu[] = [
    { id: 'file', label: t('文件', 'File'), items: [
      { label: t('新建会话', 'New session'), shortcut: keyLabel('new-session'), disabled: !bridge || loading, action: () => void newSession() },
      { label: t('新建独立会话', 'New independent session'), disabled: !bridge || loading, action: () => void openIndependentDraft() },
      { label: t('打开项目…', 'Open project...'), shortcut: keyLabel('open-project'), disabled: !bridge || loading, action: () => void openProject() },
      { label: t('SSH 连接…', 'SSH connections...'), disabled: !sshBridge, action: () => manageSsh() },
      ...(sshOpen ? [{ label: t('返回本机会话', 'Return to local conversation'), action: closeSsh }] : []),
      { label: t('打开会话文件夹', 'Open session folder'), disabled: !!collaboration || sshOpen || !bridge || !data.runtimeId || loading || Boolean(navigationTarget), action: () => void run(() => bridge!.openSessionFolder()) },
      { label: t('退出应用', 'Quit application'), disabled: !bridge, action: () => void run(() => bridge!.windowControl('quit')) },
    ] },
    { id: 'edit', label: t('编辑', 'Edit'), items: [
      { label: t('重命名会话', 'Rename session'), disabled: !!collaboration || sshOpen || !connected || loading || !data.state?.sessionId || Boolean(navigationTarget), action: () => beginRename('session', data.state!.sessionId!) },
      { label: t('停止生成', 'Stop response'), disabled: sshOpen ? !ssh.canStop : !!collaboration || !busy || stopping || Boolean(navigationTarget),
        action: () => sshOpen ? void remote.run({ kind: 'stop' }) : void stop() },
    ] },
    { id: 'view', label: t('视图', 'View'), items: [
      { label: sidebarVisible ? t('隐藏侧栏', 'Hide sidebar') : t('显示侧栏', 'Show sidebar'), shortcut: keyLabel('sidebar'), action: toggleSidebar },
      { label: t('全文搜索', 'Full-text search'), shortcut: keyLabel('search'), disabled: sshOpen, action: openSearch },
      { label: t('终端', 'Terminal'), shortcut: keyLabel('terminal'), disabled: !!collaboration || sshOpen && !ssh.enabled('terminal'), action: toggleTerminal },
      { label: t('会话统计', 'Session statistics'), disabled: !!collaboration || sshOpen || !data.runtimeId || Boolean(navigationTarget), action: () => void run(async () => setDetails(JSON.stringify(await bridge!.command('get_session_stats', undefined, viewId.current), null, 2))) },
      { label: t('重启运行时', 'Restart runtime'), disabled: !!collaboration || sshOpen || !data.runtimeId || busy || loading || Boolean(navigationTarget),
        action: () => void run(async () => {
          if (switching.current) return;
          switching.current = true; setLoading(true);
          try {
            if (!await restartCapabilitySession()) return;
            setFulltextOpen(false); setSearchLocation(undefined);
          } catch (error) {
            if (/capability:[a-z-]+/u.test(String(error)))
              throw new Error(capabilityErrorText(error, data.preferences.language === 'zh'));
            throw error;
          } finally { switching.current = false; setLoading(false); }
          void refresh().catch(() => {});
        }) },
    ] },
    { id: 'help', label: t('帮助', 'Help'), items: [
      { label: t('设置', 'Settings'), shortcut: keyLabel('settings'), disabled: !bridge, action: () => void openSettings() },
      { label: t('导出当前会话反馈包', 'Export current conversation feedback bundle'), disabled: !feedbackAvailable, action: () => {
        if (!feedbackAvailable || navigationPending.current || switching.current || !data.runtimeId || !data.state?.sessionId) return;
        setFeedbackTarget({ runtimeId: data.runtimeId, sessionId: data.state.sessionId });
      } },
    ] },
  ];
  const railHidden = sitesOpen || scheduledOpen || utilityViewOpen || remoteOpen && !workerOwner || (pluginsOpen && !githubTarget) || fulltextOpen;
  const railInert = railHidden || collaborationBusy || Boolean(removeProject) || settingsOpen || Boolean(quitReview.request);
  const floatingPanelOpen = projectPickerOpen || queuePreviewOpen || liveChangesOpen || windowMenuOpen || pluginMenuOpen
    || Boolean(contextMenu) || Boolean(imageMenu);
  const panelOverlap = useNativePanelOverlap(floatingPanelOpen && !details
    && (Boolean(ssh.browserOwner) || visibleRightPanel === 'browser' || visibleRightPanel === 'plugin-sidebar'));
  const nativePanelBlocked = railConfigOpen || speechConsentOpen || Boolean(coding?.requests.length) || Boolean(quitReview.request) || handleBlocked
    || panelOverlap || feedbackOpen
    || settingsOpen || Boolean(removeProject) || Boolean(editProject) || Boolean(sessionMove) || Boolean(preview) || renaming
    || Boolean(githubTarget || ssh.projectMenu || ssh.editTarget || ssh.projectDialog) || (!sshOpen && approvalOpen && requests.length > 0)
    || (compactSidebar && compactSidebarOpen);
  const railTool = (id: Exclude<RightRailBuiltin, 'collaboration'>, title: string, panel: string, icon: React.ReactNode) => ({
    title, panel, icon, pressed: !details && visibleRightPanel === id,
    action: () => { setDetails(''); setRightPanel(!details && visibleRightPanel === id ? null : id); },
  });
  const gitOpen = !details && visibleRightPanel === 'git';
  const composerBadge = railGitPath && railGitScope ? gitBadges.get(railGitPath) : undefined;
  const railBadge = gitOpen && gitPath ? gitBadges.get(gitPath) : composerBadge;
  const hosting = githubTarget ? collaborationProvider : railBadge?.hosting;
  const collaborationTitle = t('代码协作', 'Code collaboration');
  const collaborationHint = `${collaborationTitle} · ${hosting === 'github' ? 'GitHub' : hosting === 'gitlab' ? 'GitLab' : 'GitHub / GitLab'}`;
  const gitTitle = t('Git 工作台', 'Git workbench');
  const gitHint = railBadge ? `${gitTitle} · ${railBadge.branch ?? 'HEAD'} · ${railBadge.grouped
    ? t(`${railBadge.count} 项改动`, `${railBadge.count} changes`) : t(`${railBadge.count} 个文件有改动`,
    `${railBadge.count} ${railBadge.count === 1 ? 'file' : 'files'} changed`)}` : gitTitle;
  const railTools = {
    summary: { ...railTool('summary', t('摘要', 'Summary'), 'summary-board', <Layers3 size={18}/>), action: () => {
      if (navigationPending.current) {
        previewSummaryChanged.current = true;
        previewSummary.current = !previewSummary.current; setNavigationSummary(previewSummary.current);
      }
      else { setDetails(''); setRightPanel(!details && visibleRightPanel === 'summary' ? null : 'summary'); }
    } },
    context: { ...railTool('context', t('上下文', 'Context'), 'context-panel', <ScanLine size={18}/>),
      action: () => { setDetails(''); setRightPanel(!details && visibleRightPanel === 'context' && contextView === 'context' ? null : 'context'); } },
    btw: { ...railTool('btw', t('旁问', 'Side question'), 'btw-panel', <MessageCircleQuestion size={18}/>),
      disabled: !connected || loading || Boolean(data.state?.isCompacting) },
    review: railTool('review', t('变更', 'Changes'), 'review-panel', <FileDiff size={18} strokeWidth={1.5}/>),
    git: { ...railTool('git', gitTitle, 'git-panel', <GitBranch size={18}/>),
      disabled: !gitOpen && (!railGitScope || loading || !bridge),
      action: () => { if (gitOpen) closeRightPanel(); else if (railGitScope) openGitWorkbench(); } },
    collaboration: {
      title: collaborationTitle, panel: 'collaboration-workspace', pressed: Boolean(githubTarget),
      icon: hosting === 'github' ? <GitHubMark size={18}/> : hosting === 'gitlab'
        ? <span className="gitlab-mark" aria-hidden="true"/> : <GitPullRequest size={18}/>,
      disabled: !bridge || (loading && !githubTarget),
      action: () => {
        if (githubTarget) return closeGitHubWorkspace();
        if (gitOpen && gitProject) return openGitHubWorkspace({ workspace: gitProject });
        const workspace = activeGitProject ?? (data.preferences.workspaces.length === 1 ? data.preferences.workspaces[0] : '');
        openGitHubWorkspace({ workspace, sessionId: activeGitProject && !data.draftId ? data.state?.sessionId : undefined });
      },
    },
    terminal: { ...railTool('terminal', t('终端', 'Terminal'), 'terminal-panel', <Terminal size={18}/>),
      pressed: terminalOpen, action: toggleTerminal },
    browser: railTool('browser', t('浏览器', 'Browser'), 'browser-panel', <Globe size={18}/>),
    file: railTool('file', t('文件预览', 'File preview'), 'file-panel', <FileText size={18}/>),
    subagent: { ...railTool('subagent', t('子代理', 'Subagents'), 'subagent-panel', <Bot size={18}/>),
      disabled: !selectedSubagent && !latestWorkflow && !connected,
      action: () => {
        if (!details && visibleRightPanel === 'subagent') { setRightPanel(null); return; }
        setSelectedBackgroundAgent(undefined);
        if (data.runtimes?.some(runtime => runtime.runtimeId === data.runtimeId && runtime.backgroundCount)) { setSelectedBackgroundLane(undefined); setSubagentView('background'); }
        else if (latestWorkflow) { setSelectedWorkflow(latestWorkflow.toolCallId); setSubagentView('overview'); setSelectedWorkflowAgent(null); }
        else { setSelectedBackgroundLane(undefined); setSubagentView('background'); }
        setDetails(''); setRightPanel('subagent');
      } },
    turns: railTool('turns', t('会话导航', 'Conversation navigation'), 'conversation-navigation-panel', <ListOrdered size={18}/>),
  } satisfies Record<RightRailBuiltin, { title: string; panel: string; icon: React.ReactNode; pressed: boolean; action(): void; disabled?: boolean }>;
  const visibleRail = new Set(railOrder);
  const configItems = [...new Set([...railOrder, ...railLayout.hidden, ...pluginsByRailId.keys()])].flatMap<RightRailCustomizationItem>(id => {
    const plugin = pluginsByRailId.get(id);
    if (plugin) return [{
      id, kind: 'plugin', label: plugin.title, icon: <PluginShortcutIcon icon={plugin.icon} size={16}/>, visible: visibleRail.has(id),
    }];
    const builtin = railTools[id as RightRailBuiltin];
    return builtin ? [{ id, kind: 'builtin', label: builtin.title, icon: builtin.icon, visible: visibleRail.has(id) }] : [];
  });
  const openPinnedFrontend = async (id: string) => {
    const key = JSON.stringify([composerKey(composerOwner(latestData.current)), id]);
    if (openingPins.current.has(key)) return;
    if (!details && visibleRightPanel === 'plugin-sidebar' && id === activePluginRailId) { closeRightPanel(); return; }
    openingPins.current.add(key);
    try {
      await openFrontendSidebar(async () => {
        const catalog = await bridge!.pluginDesktopCatalog();
        const target = rightRailPluginEntries(catalog, !!bridge!.pluginWebuiOpen).find(entry => entry.id === id);
        if (!target) throw new Error('capability:stale');
        return target;
      });
    } catch (error) { setError(capabilityErrorText(error, zh)); }
    finally { openingPins.current.delete(key); }
  };
  const imageAction = (action: ImageMenuAction) => {
    if (!imageMenu || !bridge) return;
    const target = imageMenu;
    setImageMenu(null);
    void run(async () => {
      if (action === 'add') {
        const match = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(target.src);
        if (!match) throw new Error(t('不支持的图片', 'Unsupported image'));
        addAttachments([await bridge.importClipboardImage(match[2], match[1], target.name)]);
        document.querySelector<HTMLElement>('.composer > .composer-input')?.focus();
      } else await bridge.imageAction(action, target.src, target.name);
    });
  };
  const permissionApproval = !renaming ? permissionApprovalPresentation(requests[0], data.messages, data.preferences.language, data.runtimeId) : undefined;
  const accessRisk = !renaming ? fullAccessRiskPresentation(requests[0], data.preferences.language) : undefined;
  const reviewPlan = !renaming ? planReview(requests[0]) : undefined;
  const reviewQuestion = !renaming ? questionnaire(requests[0]) : undefined;
  const openQuestion = useCallback((callId: string) => {
    if (questionnaire(requests[0])?.callId === callId && !navigationPending.current) setApprovalOpen(true);
  }, [requests]);
  const questionContext = useMemo(() => ({
    pending: requests.flatMap(request => { const value = questionnaire(request); return value ? [value] : []; }),
    open: openQuestion,
  }), [requests, openQuestion]);
  const readingQuestionContext = useMemo(() => ({ pending: [], open: () => {} }), []);
  const savedReading = navigationTarget?.reading;
  const transcriptSession = navigationTarget?.session.id ?? data.state?.sessionId ?? data.runtimeId;
  const respondQuestion = async (value: { value: string } | { cancelled: true }) => {
    const request = requests[0], owner = data.runtimeId;
    if (!request || !questionnaire(request) || !owner || navigationPending.current
      || viewId.current !== owner) throw new Error('Question is no longer active');
    await bridge!.command('extension_ui_response', { id: request.id, ...value }, owner);
    setRequests(previous => previous.filter(item => item.id !== request.id));
  };
  const canResubmitPlan = pendingPlanReview(data.messages, Boolean(data.launch?.plan));
  const resubmitPlan = async () => {
    if (resubmitPlanLock.current || busy || requests.length || !canResubmitPlan) return;
    resubmitPlanLock.current = true; setResubmittingPlan(true);
    try {
      await command('prompt', { message: t('请重新调用 exit_plan_mode 提交当前计划供我批阅。重新读取当前计划文件；在我批准前不要实施，也不要把这条请求视为批准。', 'Call exit_plan_mode again to submit the current proposal for review. Re-read the current plan file. Do not implement before my approval; this request is not approval.') });
    } finally { resubmitPlanLock.current = false; setResubmittingPlan(false); }
  };
  const planFeedback = !renaming && requests[0]?.method === 'input' && requests[0].title === 'Desktop Plan refinements';
  const taskStatusControls = <>
    <LaunchStatus key={`task-${data.runtimeId}`} placement="pulse" align={liveTurn ? 'start' : 'end'}
      expanded={taskStatusOpen} onExpandedChange={setTaskStatusOpen}
      state={{ plan: Boolean(data.launch?.plan && !data.launch.planArmed), ultracode: Boolean(data.launch?.ultracode), goalArmed: false, goal: currentGoal,
        review: data.launch?.review }}
      turnUltracode={turnUltracode && !currentTurnWorkflow} language={data.preferences.language} disabled={!connected || loading}
      onMode={(mode, enabled) => rawCommand('set_launch_mode', { mode, enabled })}
      onAction={(action, value) => rawCommand('goal_action', { action, value })}
      onDisableStanding={() => rawCommand('disable_standing_ultracode')}/>
    {currentTurnWorkflow && <WorkflowTrigger flow={currentTurnWorkflow} language={data.preferences.language} onOpen={openWorkflow} settled={!liveTurn}/>}
    {reviewQuestion && <AttentionHighlight variant="content"><TurnStatusTrigger className="launch-status-trigger launch-status-pulse question-review-trigger permission-trigger"
      icon={<CircleHelp size={14}/>} label={t('回答问题', 'Answer questions')} detail={<small className="question-beta">Beta</small>}
      aria-label={t('回答问题', 'Answer questions')} aria-haspopup="dialog" aria-expanded={approvalOpen}
      onClick={() => setApprovalOpen(v => !v)}/></AttentionHighlight>}
  </>;
  const lastConversationEntry = conversationEntries(data.messages).at(-1);
  const activePlanExecution = liveTurn && lastConversationEntry?.type === 'response'
    ? planExecutionResponses(data.messages, liveTurn).get(lastConversationEntry.index) : undefined;
  const completedStatus = completedGoalResponse === undefined ? undefined : { responseIndex: completedGoalResponse,
    content: <LaunchStatus key={`completed-${data.launch?.goal?.id}`} placement="pulse" align="end"
      state={{ plan: false, ultracode: false, goalArmed: false, goal: data.launch?.goal }}
      language={data.preferences.language} disabled={!connected || loading}
      onMode={(mode, enabled) => rawCommand('set_launch_mode', { mode, enabled })}
      onAction={(action, value) => rawCommand('goal_action', { action, value })}/> };
  const fileActions = useRef({ openFile, openWeb });
  useLayoutEffect(() => { fileActions.current = { openFile, openWeb }; }, [openFile, openWeb]);
  // This context carries actions, not panel state. Keep historical file/output
  // controls subscribed to the current actions without rerendering their text.
  const fileOpening = useMemo(() => ({
    openFile: (...args: Parameters<typeof openFile>) => fileActions.current.openFile(...args),
    openWeb: (url: string) => fileActions.current.openWeb(url), onError: setError,
  }), []);
  mainActionRef.current = async event => {
    const value = await bridge!.snapshot();
    if (installSnapshot(value)) restoreWindowPresentation(value);
    if (event.action === 'settings') { setTab(typeof event.payload === 'string' ? event.payload : 'account'); await openSettings(); }
    else if (event.action === 'usage') openUsage();
    else if (event.action === 'cron') openScheduled();
    else if (event.action === 'plugins') openPlugins(event.payload);
    else if (event.action === 'file') await openFile(event.payload?.target, event.payload?.destination, false);
    else if (event.action === 'web') await openWeb(event.payload?.address, false);
    else if (event.action === 'subagent') openSubagent(event.payload, false);
    else if (event.action === 'workflows') {
      if (typeof event.payload === 'string') { setWorkflowCatalogRequest(null); openWorkflow(event.payload, false); }
      else setWorkflowCatalogRequest({ runtimeId: value.runtimeId, sessionId: value.state?.sessionId, id: ++workflowCatalogSequence.current });
    }
    else if (event.action === 'todos') {
      setRightPanel('summary'); setTasksRequest({ runtimeId: value.runtimeId, sessionId: value.state?.sessionId,
        draftId: value.draftId, sequence: ++tasksSequence.current });
    } else if (event.action === 'btw') {
      if (!value.runtimeId || !value.state?.sessionId) return;
      setRightPanel('btw');
      setBtwRequest({ runtimeId: value.runtimeId, sessionId: value.state.sessionId, id: ++btwSequence.current,
        question: event.payload?.question ?? '', quote: event.payload?.quote });
    } else { setRightPanel(event.action === 'clm' ? 'clm' : 'status'); }
  };
  notificationOpenRef.current = async event => {
    const session = (await bridge!.sessions()).find(session => session.id === event.sessionId);
    if (!session) throw new Error(t('会话已不可用', 'Conversation is no longer available'));
    finishSettingsClose();
    if (await navigateSession(session) && view.current.sessionId === session.id) {
      await refresh();
      if (view.current.sessionId === session.id && event.kind === 'approval') setApprovalOpen(true);
    }
  };
  const canQuoteDiagram = connected && !loading && !navigationTarget && !composer.conflict
    && !scheduledOpen && !utilityViewOpen && !remoteOpen && !pluginsOpen && !fulltextOpen && !settingsOpen && !requests.length && !renaming;
  const addDiagramQuote = (anchor: HTMLElement) => {
    const quote = canQuoteDiagram && !navigationPending.current && captureDiagramQuote(transcript.current, anchor);
    if (!quote) return t('\u56fe\u8868\u5df2\u4e0d\u53ef\u5f15\u7528', 'This diagram is no longer available to quote');
    if (quotes.some(item => sameQuoteSelection(item, quote))) return;
    if (quotes.length >= MAX_QUOTES) return t('\u6700\u591a\u6dfb\u52a0 8 \u6bb5\u5f15\u7528', 'Maximum 8 quotes');
    if (quote.text.length > MAX_QUOTE_LENGTH || quotePrompt(draft, [...quotes, quote], data.preferences.language).length > MAX_PROMPT_LENGTH)
      return t('\u56fe\u8868\u5f15\u7528\u8fc7\u957f\uff0c\u8bf7\u9009\u53d6\u90e8\u5206\u6e90\u7801\u6216\u51cf\u5c11\u5176\u4ed6\u5f15\u7528',
        'Diagram quote is too long. Select part of its source or remove other quotes.');
    handleScrollIntent('backward');
    setQuotes(value => value.some(item => sameQuoteSelection(item, quote)) ? value : [...value, quote]);
  };
  const quick = useQuickCommands(isMini || navigationTarget ? undefined : bridge, data.projectPath,
    data.draftId ?? data.state?.sessionId ?? '', zh, composerToolsBlocked || preparingFirstSend || speechActive || !!composer.conflict,
    draft, changeComposerDraft, setError);
  const workflowCatalogOpen = Boolean(workflowCatalogRequest && workflowCatalogRequest.runtimeId === data.runtimeId
    && workflowCatalogRequest.sessionId === data.state?.sessionId && !navigationTarget && !settingsOpen
    && !utilityViewOpen && !remoteOpen && !scheduledOpen && !pluginsOpen && !fulltextOpen && !inspectorExpanded && !removeProject && !requests.length);
  return <CommandContextUsage.Provider value={commandContext}><CommandCatalog.Provider value={commands}><SessionReferenceTitles.Provider value={sessionReferenceTitles}><FileOpeningContext.Provider value={fileOpening}><div ref={appLayout} data-settings-open={settingsOpen || undefined} className={`app ${bridge?.platform === 'darwin' ? 'platform-macos' : ''} ${sidebarVisible ? '' : 'sidebar-hidden'} ${compactSidebar ? 'sidebar-compact' : ''} ${inspectionOpen && !details ? 'summary-open' : ''} ${summaryOverlay ? 'summary-overlay' : ''} ${inspectorExpanded ? 'inspector-expanded' : ''} ${terminalDock === 'bottom' && terminalOpen && !bottomTerminalExpanded ? 'has-bottom-terminal' : ''}`} onContextMenu={e => {
    const element = e.target as HTMLElement;
    const image = element.closest<HTMLImageElement>('img') ?? element.closest('.attachment-preview-image')?.querySelector('img');
    if (!image || !image.closest('.attachment-open, .attachment-preview-image, .messages')) return;
    const src = image.getAttribute('src') ?? '';
    if (!/^data:image\/(?:png|jpeg|webp);base64,/.test(src)) return;
    e.preventDefault(); e.stopPropagation();
    setContextMenu(null);
    const rect = image.getBoundingClientRect();
    setImageMenu({ src, name: image.alt || t('图片', 'Image'), transcript: Boolean(image.closest('.messages')),
      anchor: image.closest<HTMLButtonElement>('button') ?? image,
      x: e.clientX || rect.left + rect.width / 2, y: e.clientY || rect.top + rect.height / 2 });
  }}>
    <StellarWorkspace pack={data.themePacks?.find(pack => pack.id === data.preferences.theme)}
      preferences={data.preferences} bridge={bridge} paused={settingsOpen} customBackground={data.customBackground}
      activity={navigationTarget ? 'navigating' : requests.length ? 'waiting' : busy ? 'running' : 'idle'}
      reading={Boolean(data.messages.length || navigationTarget || hasPendingReceipt)}/>
    <AppTooltip/>
    {!isMini && quitReview.request && <QuitConfirmation key={quitReview.request.id}
      reasons={quitReview.request.reasons} language={data.preferences.language}
      stopping={quitReview.request.phase === 'stopping'}
      onCancel={() => bridge!.quitRespond(quitReview.request!.id, false)}
      onConfirm={() => bridge!.quitRespond(quitReview.request!.id, true)}/>}
    {isMini ? <MiniChatFrame language={data.preferences.language}
      session={{ id: data.state?.sessionId ?? data.draftId ?? '', title: activeTitle, projectId: miniProject?.id ?? MINI_INDEPENDENT_PROJECT,
        project: miniProject?.name }}
      projects={miniCatalog!.projects} sessions={miniCatalog!.sessions}
      pinned={miniState.pinned} onPinned={pinned => void run(async () => setMiniState(await bridge!.miniChatPin(pinned)))}
      onSession={id => { const session = latestData.current.sessions.find(item => item.id === id); if (session) void navigateSession(session); }}
      onNewSession={id => {
        const project = miniCatalog?.projects.find(item => item.id === id);
        if (project && bridge && !loading && !navigationPending.current) void applySnapshot(() => bridge.beginSession(project.path));
      }}
      onReturn={() => void run(() => handoff())}
      onMinimize={() => void run(() => bridge!.windowControl('minimize'))}
      onClose={() => { saveWindowPresentation(); void run(() => bridge!.windowControl('close')); }}>{null}</MiniChatFrame>
      : <WindowBar language={data.preferences.language} sidebarVisible={sidebarVisible} toggleSidebar={toggleSidebar} menus={menus}
        sessionSlot={collaboration && workerRow ? <div className="worker-title-host" ref={setWorkerTitleHost}/> : undefined}
        sessionTitle={sshOpen ? ssh.title || t('SSH 工作区', 'SSH workspace') : activeTitle} sessionId={navigationTarget || sshOpen ? undefined : current?.id}
        automaticTitle={navigationTarget || sshOpen ? undefined : current?.automaticTitle} onMenuOpenChange={setWindowMenuOpen} inert={settingsOpen || Boolean(removeProject)}
        pluginActions={<PluginActionGroup entries={pluginEntries} language={data.preferences.language}
          activeId={pluginsOpen ? desktopMainId : desktopSideOpen ? desktopSideId : undefined}
          bridge={bridge ?? undefined} disabled={sshOpen || settingsOpen || Boolean(removeProject)}
          onOpen={openPluginDesktop} onMenuOpenChange={setPluginMenuOpen}/>}
        miniChat={{ open: miniState.open, disabled: sshOpen || loading || Boolean(navigationTarget), onOpen: () => void run(async () => {
          if (navigationPending.current || switching.current) return;
          await composer.client.flush(); saveWindowPresentation();
          setMiniState(await bridge!.miniChatOpen());
        }) }}/>}
    {feedbackOpen && bridge && feedbackTarget && <FeedbackExport bridge={bridge} {...feedbackTarget}
      onSaved={destination => setNotice({ id: ++nextNoticeId.current, type: 'info',
        message: t('反馈包已保存，未发送', 'Feedback bundle saved locally. Nothing sent.'),
        actions: destination === 'default'
          ? [{ label: t('打开目录', 'Open folder'), onClick: () => run(() => bridge.openFeedbackFolder()) }] : undefined })}
      sessionTitle={activeTitle} zh={zh} onClose={() => {
        setFeedbackTarget(null);
        document.querySelector<HTMLButtonElement>(bridge.platform === 'darwin' ? '[data-menu="application"]' : '[data-menu="help"]')?.focus();
      }}/>}
    {quick.panel}
    {sessionMove && <SessionMoveDialog session={sessionMove.session} preferences={data.preferences} platform={bridge?.platform}
      initialDestination={sessionMove.destination} onCancel={() => setSessionMove(null)}
      onConfirm={async destination => {
        if (!bridge || switching.current) throw new Error(t('请等待会话切换完成', 'Wait for session navigation to finish'));
        switching.current = true; setLoading(true);
        try {
          const activeMove = latestData.current.state?.sessionId === sessionMove.session.id && !latestData.current.draftId;
          const value = await bridge.moveSessionToProject(sessionMove.session.id, destination);
          readingCache.current.delete(sessionMove.session.id);
          installSnapshot(value); setSessionMove(null);
          if (activeMove) { setDetails(''); setRightPanel(null); setSelectedSubagent(null); setSelectedBackgroundLane(undefined); setSelectedBackgroundAgent(undefined); setSelectedWorkflow(null); setSelectedWorkflowAgent(null); }
          setNotice({ id: ++nextNoticeId.current, message: t('会话已移至目标项目', 'Conversation moved to the destination project'), type: 'info' });
          const id = sessionMove.session.id;
          requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`.session-row[data-reorder-id="${CSS.escape(id)}"] > button`)?.focus());
        } finally { switching.current = false; setLoading(false); }
      }}/>}
    {editProject && bridge && <ProjectSourcesDialog project={editProject.path} name={workspaceTitle(editProject.path)}
      trigger={editProject.trigger} language={data.preferences.language} bridge={bridge}
      onClose={() => setEditProject(null)} onSaved={preferences => {
        setData(value => ({ ...value, preferences: { ...preferences, workspace: value.preferences.workspace } }));
        if (unavailableWorkspace && workspaceKey(unavailableWorkspace) === workspaceKey(projectDirectory(editProject.path))
          && workspaceKey(projectSourceFolders(preferences, editProject.path, bridge.platform ?? 'win32').primary) !== workspaceKey(unavailableWorkspace)) {
          setWorkspaceAttemptIssue(null); setDismissedStartupIssue(unavailableWorkspace); setError('');
        }
        setEditProject(null);
        setNotice({ id: ++nextNoticeId.current, message: t('源文件夹已保存', 'Source folders saved'), type: 'info' });
      }}/>}
    {removeProject && <ProjectRemoval title={workspaceTitle(removeProject)} path={projectDirectory(removeProject)} language={data.preferences.language}
      onCancel={() => setRemoveProject(null)} onConfirm={async () => {
        const result = await run(() => bridge!.removeWorkspace(removeProject));
        if (!result) return false;
        installSnapshot(result); setWorkspaceAttemptIssue(null); setError(''); return true;
      }}/>}
    {imageMenu && <ImageContextMenu target={imageMenu} language={data.preferences.language}
      canAdd={Boolean(bridge) && attachments.length < MAX_ATTACHMENTS}
      onAction={imageAction} onClose={() => setImageMenu(null)}/>}
    {contextMenu?.type === 'workspace' && <div ref={projectMenu} className="sidebar-context project-context" role="menu" onPointerDown={e => e.stopPropagation()}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') {
          event.preventDefault(); event.stopPropagation(); setContextMenu(null); contextMenu.trigger?.focus({ preventScroll: true });
          return;
        }
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')];
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        event.preventDefault();
        items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length]?.focus();
      }}>
      <button role="menuitem" disabled={!bridge || loading || Boolean(navigationTarget)} onClick={() => {
        setEditProject({ path: contextMenu.id, trigger: contextMenu.trigger });
        setContextMenu(null);
      }}><SettingsIcon size={15}/>{t('编辑项目…', 'Edit project...')}</button>
      <button role="menuitem" onClick={() => beginRename(contextMenu.type, contextMenu.id)} disabled={!bridge || loading}><Pencil size={15}/>{t('重命名', 'Rename')}</button>
      {githubContextProject && <button role="menuitem" disabled={loading} onClick={() => {
        setContextMenu(null);
        openGitHubWorkspace({ workspace: githubContextProject });
      }}><GitPullRequest size={15}/>{t('代码协作', 'Code collaboration')}</button>}
      <button role="menuitem" disabled={!bridge || loading} onClick={() => {
        openGitWorkbench(contextMenu.id); setContextMenu(null);
      }}><GitBranch size={15}/>{t('打开 Git 工作台', 'Open Git workbench')}</button>
        <button role="menuitem" onClick={() => {
          const key = workspaceKey(contextMenu.id);
          setContextMenu(null); toggleProjectPin(key);
        }}>{pinnedWorkspaces.has(workspaceKey(contextMenu.id)) ? <PinOff size={15}/> : <Pin size={15}/>}
          {pinnedWorkspaces.has(workspaceKey(contextMenu.id)) ? t('取消置顶', 'Unpin project') : t('置顶项目', 'Pin project')}</button>
        <button role="menuitem" disabled={!bridge || loading || isMini} onClick={() => {
          setContextMenu(null); openUtilityView({ project: contextMenu.id, trigger: contextMenu.trigger });
        }}><GitFork size={15}/>{t('工作树', 'Worktrees')}</button>
        <button role="menuitem" onClick={() => { const path = contextMenu.id; setContextMenu(null); void run(() => bridge!.openWorkspaceFolder(path)); }}><FolderOpen size={15}/>{t('在资源管理器中打开', 'Open in Explorer')}</button>
        <button role="menuitem" disabled={!bridge || loading} onClick={() => { const path = contextMenu.id; setContextMenu(null); void repairProject(path); }}><FolderSearch size={15}/>{t('重新定位目录…', 'Locate folder...')}</button>
        <div className="context-separator"/>
        <button role="menuitem" className="project-remove-menu" disabled={!bridge || loading} onClick={() => { confirmRemoveProject(contextMenu.id); setContextMenu(null); }}><FolderMinus size={15}/>{t('移除项目…', 'Remove project...')}</button>
    </div>}
    {sshMenu && sshMenuSession && bridge && <SessionLabelContext key={sshMenu.id} x={sshMenu.x} y={sshMenu.y}
      id={sshMenu.id} language={data.preferences.language} state={sshLabels}
      close={closeSessionContext} onAction={action => bridge.changeSessionLabel(sshMenu.target, action)}>
      <button role="menuitem" disabled={!canOrganizeSsh} onClick={() => {
        closeSessionContext(true); sshMenu.rename();
      }}><Pencil size={15}/>{t('重命名', 'Rename')}</button>
      <button role="menuitem" disabled={!canOrganizeSsh || !!sshMenuSession.activity} onClick={() => {
        closeSessionContext(true); void remote.organize(sshMenu.target, { archived: !sshMenuSession.archived });
      }}>{sshMenuSession.archived ? <><ArchiveRestore size={15}/>{t('取消归档', 'Unarchive')}</> : <><Archive size={15}/>{t('归档会话', 'Archive session')}</>}</button>
    </SessionLabelContext>}
    {contextMenu?.type === 'session' && bridge && <SessionLabelContext key={contextMenu.id} x={contextMenu.x} y={contextMenu.y}
      id={contextMenu.id} language={data.preferences.language} state={sessionLabels}
      close={closeSessionContext} onAction={action => bridge.changeSessionLabel(contextMenu.id, action)}>
        <button role="menuitem" onClick={() => beginRename(contextMenu.type, contextMenu.id)} disabled={loading}><Pencil size={15}/>{t('重命名', 'Rename')}</button>
        {githubContextProject && githubContextSession && <button role="menuitem" disabled={loading} onClick={async () => {
          closeSessionContext(false);
          if (!await navigateSession(githubContextSession)) return;
          openGitHubWorkspace({ workspace: githubContextProject, sessionId: githubContextSession.id }, undefined, githubContextSession);
        }}><GitPullRequest size={15}/>{t('代码协作', 'Code collaboration')}</button>}
        <button role="menuitem" disabled={!bridge || loading || !data.sessions.some(session => session.id === contextMenu.id && session.path
          && !archived.has(session.id) && data.preferences.workspaces.some(path =>
            canMoveToProject(session, data.preferences, path, bridge.platform ?? 'win32'))) ||
          data.runtimes?.some(runtime => runtime.sessionId === contextMenu.id && ['running', 'waiting'].includes(runtime.status))}
          onClick={() => {
            const session = data.sessions.find(session => session.id === contextMenu.id);
            setContextMenu(null); if (session) setSessionMove({ session });
          }}><FolderInput size={15}/>{t('移至项目…', 'Move to project...')}</button>
        <button role="menuitem" onClick={() => void updateArchive(contextMenu.id, archived.has(contextMenu.id))}>
          {archived.has(contextMenu.id) ? <><ArchiveRestore size={15}/>{t('恢复会话', 'Restore session')}</> : <><Archive size={15}/>{t('归档会话', 'Archive session')}</>}
        </button>
        <div className="context-separator"/>
        <button role="menuitem" disabled={!bridge} onClick={() => {
          const id = contextMenu.id;
          setContextMenu(null);
          void run(async () => {
            await bridge!.copyText(sessionReference(id));
            setNotice({ id: ++nextNoticeId.current, message: t('已复制会话引用', 'Session reference copied'), type: 'info', icon: 'copy' });
          });
        }}><Copy size={15}/>{t('复制会话引用', 'Copy session reference')}</button>
        <button role="menuitem" disabled={!bridge || loading || !data.sessions.some(session => session.id === contextMenu.id && session.path && session.messageCount > 0) ||
          data.runtimes?.some(runtime => runtime.sessionId === contextMenu.id && ['running', 'waiting'].includes(runtime.status))}
          onClick={() => { const id = contextMenu.id; setContextMenu(null); void createBranch(() => bridge!.cloneSession(id)); }}>
          <GitBranch size={15}/>{t('分支', 'Branch')}
        </button>
    </SessionLabelContext>}
    {error && (settingsOpen || removeProject || mcpEdit || !sshOpen && requests.length > 0) && <div className="modal-error" role="alert"><AlertCircle size={16}/><span>{reviewErrorText(error, zh)}</span><IconButton title="Dismiss" onClick={() => setError('')}><X size={16}/></IconButton></div>}
    {!isMini && compactSidebar && <button type="button" className="sidebar-backdrop" aria-label={t('关闭侧栏', 'Close sidebar')} aria-hidden={!compactSidebarOpen} inert={!compactSidebarOpen} onClick={() => setCompactSidebarOpen(false)}/>}
    {!isMini && <aside className="sidebar" inert={collaborationBusy || settingsOpen || Boolean(removeProject) || !sidebarVisible}>
      <div className="sidebar-identity"><img src="./StepCode.svg" width="26" height="26" alt=""/><span className="sidebar-wordmark"><img className="wordmark-light" src="./wordmark-light.png" alt="Desktop for Step Code"/><img className="wordmark-dark" src="./wordmark-dark.png" alt="Desktop for Step Code"/></span>
        {bridge && data.themePacks?.some(pack => pack.id === data.preferences.theme && hasStellarUi(pack)) &&
          <StellarBrand motion={data.preferences.themeMotion !== false} paused={!sidebarVisible || settingsOpen || scheduledOpen || utilityViewOpen}/>}
      </div>
      <SidebarTaskActions selected={scheduledOpen} pluginsSelected={pluginPage === true && !desktopMainId} language={data.preferences.language} disabled={!bridge || loading} onNewSession={() => { if (bridge && !loading) void newSession(); }}
        pluginsAttention={!navigationTarget && startupNeedsAttention(data.state?.desktopStartup)}
        onSearchChange={setSessionQuery}
        sessionLabels={availableLabels} labelFilter={sessionLabelFilter} onLabelFilterChange={setSessionLabelFilter}
        source={workerIndex.enabled ? workerSource : undefined} onSource={setWorkerSource}
        fulltextOpen={fulltextOpen}
        onFulltextSearch={openSearch}
        usageSelected={utilityView === 'usage'} runtimeTasksSelected={utilityView === 'tasks'}
        sitesSelected={sitesOpen} onSites={() => { if (sitesOpen) { setSitesOpen(false); setCompactSidebarOpen(false); } else openSites(); }}
        onUsage={() => { if (utilityView === 'usage') { setUtilityView(null); setCompactSidebarOpen(false); } else openUsage(); }}
        onRuntimeTasks={() => { if (utilityView === 'tasks') setUtilityView(null); else openRuntimeTasks(); }}
        onScheduledTasks={() => { if (scheduledOpen) setScheduledOpen(false); else openScheduled(); }}
        onPlugins={() => { if (pluginPage === true && !desktopMainId) setPluginsOpen(false); else openPlugins(); }}/>
      <SidebarTree sessions={data.sessions} preferences={sidebarPreferences} platform={bridge?.platform ?? 'win32'}
        workerRows={workerIndex.enabled && bridge ? <WorkerSidebar index={workerIndex}
          source={workerSource} onSource={setWorkerSource} language={data.preferences.language}
          selected={workerRow?.taskId} open={(taskId, approval) => openRemote(undefined, false, taskId, approval ? 'task' : undefined)} query={sessionQuery} label={sessionLabelFilter}
          review={kind => {
            // A sidebar request can arrive while the previous management snapshot is still open.
            setWorkerReviewRequest(value => value + 1);
            openRemote(undefined, true, undefined, kind);
          }}/> : undefined}
        externalOnly={workerIndex.enabled && workerSource === 'external'}
        sshEnabled={!!sshBridge} remote={remoteRows} callers={sidebarCallers}
        activities={sidebarActivities} activityHints={activityHints} disclosure={workspaceDisclosure} query={sessionQuery} labelFilter={sessionLabelFilter} highlightQuery={stellarSearchQuery}
        selected={sitesOpen || scheduledOpen || pluginsOpen || remoteOpen || sshOpen || utilityViewOpen || fulltextOpen ? undefined : navigationTarget?.session.id ?? data.state?.sessionId}
        slow={navigationSlow ? navigationTarget?.session.id : undefined} available={Boolean(bridge)}
        loading={loading} navigating={Boolean(navigationTarget)} drag={sidebarDrag} actions={{
          navigate: id => { const session = data.sessions.find(item => item.id === id); if (session) { setSshOpen(false); void navigateSession(session); } },
          context: setContextMenu, toggle: toggleWorkspace, moveSession: reorderSession, moveWorkspace: reorderWorkspace,
          create: path => { void createInWorkspace(path); }, createIndependent: () => { void openIndependentDraft(); },
          openProject: trigger => trigger && sshBridge ? ssh.setProjectMenu({ trigger }) : void openLocalProject(),
        }}/>
      {ssh.projectMenu && !ssh.projectMenu.target && <AppMenu open commands anchor={ssh.menuAnchor}
        label={t('添加工作区', 'Add workspace')} onClose={ssh.closeProjectMenu}
        items={[{ id: 'local', label: t('添加本机项目', 'Add local project'), icon: <Folder size={15}/> },
          { id: 'remote', label: t('添加远端项目', 'Add remote project'), icon: <Globe size={15}/> },
          ...remote.sidebar.projects.filter(row => row.hidden).map((row, index) => ({
            id: row.key, icon: <ArchiveRestore size={15}/>, separatorBefore: index === 0,
            label: `${t('恢复', 'Restore')} ${row.alias ?? row.name} · ${remote.hosts.find(host => host.id === row.hostId)?.label} · ${row.cwd}`,
          }))]}
        onSelect={id => {
          if (id === 'local') void openLocalProject();
          else if (id === 'remote') addSshProject();
          else remote.sidebar.change(id, { hidden: false });
        }}/>}
      <div className="sidebar-bottom"><div className="sidebar-remote-utilities">
        <button className="icon-button sidebar-settings" aria-label={t('设置', 'Settings')}
          data-tooltip={t('设置', 'Settings')} onClick={() => void openSettings()} disabled={!bridge}><SettingsIcon size={17}/></button>
        <RemoteNavigationEntry waiting={navigationTarget ? remoteWait : undefined}
          target={navigationTarget ? sessionTitle(navigationTarget.session, t('会话', 'Conversation')) : ''}
          language={data.preferences.language} hidden={settingsOpen || Boolean(removeProject) || !sidebarVisible}
          disabled={!bridge} open={remoteView === true} onClick={() => remoteView === true ? setRemoteOpen(false) : openRemote()}/>
        {workersAvailable && <WorkerNavigationEntry index={workerIndex} language={data.preferences.language}
          open={remoteView === 'workers'} onClick={() => remoteView === 'workers' ? setRemoteOpen(false) : openRemote(undefined, true)}/>}
        {updateAvailable && <button type="button" className="update-indicator" disabled={!bridge}
          data-tooltip={t('查看版本更新', 'View app update')} onClick={() => { setTab('about'); void openSettings(); }}>
          <ArrowUp size={14} aria-hidden="true"/>{t('更新', 'Update')}</button>}
      </div><div className="connection remote-footer-status">{sshOpen && remote.host ?
        <button type="button" className="ssh-footer-status" data-connected={!!remote.connection && !sshConnecting}
          data-tooltip={`${remote.host.label} · ${sshStatus}`} aria-haspopup="menu"
          aria-expanded={!!ssh.projectMenu?.target && !ssh.projectMenu.target.projectId}
          onClick={event => ssh.setProjectMenu({ trigger: event.currentTarget, target: {
            hostId: remote.route.hostId, connectionId: remote.connection?.id,
          } })}>
          <i className={remote.connection && !sshConnecting ? 'online' : ''}/>
          <span>{remote.host.label}</span>{sshStatus}</button>
        : <span><i className={connected ? 'online' : ''}/>{sshOpen
          ? connected ? t('本机已连接', 'Local: connected') : loading ? t('本机连接中', 'Local: connecting') : t('本机未连接', 'Local: offline')
          : connected ? t('Step Code 已连接', 'Step Code connected') : loading ? t('连接中', 'Connecting') : t('未连接', 'Disconnected')}</span>}
        <small>{appUpdate?.currentVersion ? `v${appUpdate.currentVersion}` : ''}</small></div></div>
    </aside>}
    {sessionDrag && <div className="session-drag-preview" aria-hidden="true" style={{ left: sessionDrag.x + 12, top: sessionDrag.y + 10 }}>{sessionDrag.title}</div>}
    {sitesOpen && bridge && <main inert={settingsOpen || Boolean(removeProject)}>
      <SitesWorkbench bridge={bridge} language={data.preferences.language} busy={anyBusy || busy || loading}
        blocked={settingsOpen || Boolean(removeProject || editProject || sessionMove || preview || renaming || contextMenu || ssh.projectMenu || ssh.editTarget || ssh.projectDialog || imageMenu
          || quitReview.request || mcpEdit || feedbackTarget) || windowMenuOpen || compactSidebar && compactSidebarOpen || approvalOpen && requests.length > 0}
        workspaces={data.preferences.workspaces.map(path => ({ path, label: workspaceTitle(path) }))}
        onClose={() => setSitesOpen(false)} onMcp={() => { setTab('mcp'); void openSettings(); }} onDraft={openSiteDraft}
        onReview={requests.length ? () => { setSitesOpen(false); setApprovalOpen(true); } : undefined}/>
    </main>}
    {scheduledOpen && bridge && <main inert={settingsOpen || Boolean(removeProject)}>
      {!!requests.length && <div className="approval-notice"><TriangleAlert size={16}/><span>{t('当前会话有待确认的操作', 'The current session is awaiting approval')}</span>
        <button onClick={() => { setScheduledOpen(false); setApprovalOpen(true); }}>{t('查看', 'Review')}</button></div>}
      <CronManager bridge={bridge} onReturnToConversation={() => setScheduledOpen(false)} onOpenHost={async (session, runtimeId) => {
        if (!await navigateSession(session, runtimeId)) throw new Error('Cron host changed; refresh before opening');
      }}/></main>}
    {bridge && githubTarget && <main id="collaboration-workspace" inert={settingsOpen || Boolean(removeProject)}>
      {!!requests.length && <div className="approval-notice"><TriangleAlert size={16}/><span>{t('当前会话有待确认的操作', 'The current session is awaiting approval')}</span>
        <button disabled={collaborationBusy} onClick={() => { setPluginsOpen(false); setApprovalOpen(true); }}>{t('查看', 'Review')}</button></div>}
      <Collaboration bridge={bridge} target={githubTarget} language={data.preferences.language}
        busy={collaborationBusy} onBusy={setCollaborationBusy}
        onProvider={setCollaborationProvider}
        projects={data.preferences.workspaces.map(path => ({ path, label: workspaceTitle(path) }))}
        onProject={workspace => setPluginsOpen({ scope: { workspace }, workspaceName: workspaceTitle(workspace) })}
        revision={githubWorkbenchVersion}
        key={JSON.stringify(githubTarget.scope)}
        resolvePullTemplate={({ issueNumber, branch }) => {
          const defaults = gitTemplateDefaults(data.preferences.git, workspaceKey(githubTarget.scope.workspace), {
            project: githubTarget.workspaceName, branch, issue: issueNumber ? String(issueNumber) : undefined,
            title: githubTarget.sessionName, slug: githubTarget.sessionName?.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
          });
          const template = gitGuidance && gitGuidance.key === guidanceKey ? gitGuidance.value.pullTemplate : undefined;
          return template ? { ...defaults, prBody: template.body, source: template.path } : defaults;
        }}
        onClose={closeGitHubWorkspace} onSettings={provider => { selectSettingsTab('integrations', `${provider}-accounts`); void openSettings(); }}/>
    </main>}
    {pluginsVisited && bridge && <main hidden={pluginPage !== true || Boolean(desktopMainId)} inert={pluginPage !== true || Boolean(desktopMainId) || settingsOpen || Boolean(removeProject)}>
      {!!requests.length && <div className="approval-notice"><TriangleAlert size={16}/><span>{t('当前会话有待确认的操作', 'The current session is awaiting approval')}</span>
        <button onClick={() => { setPluginsOpen(false); setApprovalOpen(true); }}>{t('查看', 'Review')}</button></div>}
      <PluginCenter bridge={bridge} language={data.preferences.language} currentVersion={appUpdate?.currentVersion} active={pluginPage === true && !desktopMainId} busy={anyBusy || busy || loading}
        startup={navigationTarget ? undefined : data.state?.desktopStartup}
        startupDisabled={busy || loading || Boolean(data.pendingMessages?.length) || requests.length > 0}
        runtimeId={data.runtimeId} settings={settings ?? undefined} target={capabilityTarget?.page === 'plugins' ? capabilityTarget : undefined}
        customBackgroundState={data.customBackground}
        onOpenFrontendSidebar={bridge.pluginSidebarList && bridge.pluginFrontend
          ? async (ref, entry) => {
            const opened = await openFrontendSidebar(async () => ({ ref, entry }));
            if (!Array.isArray(opened)) throw new Error('capability:frontend-context');
            return opened;
          } : undefined}
        onOpenWebui={bridge.pluginWebuiOpen && bridge.pluginSidebarList
          ? async ref => { await openFrontendSidebar(async () => ({ ref, entry: 'webui', managed: true })); } : undefined}
        onAppearance={() => { setPluginsOpen(false); setTab('appearance'); void openSettings(); }}
        onBack={() => setPluginsOpen(false)} onOpenDesktop={openInstalledDesktop} onOpenRemote={openRemote}
        onOpenSession={async id => {
          const session = data.sessions.find(item => item.id === id);
          if (!session || !await navigateSession(session)) throw new Error('capability:runtime-unavailable');
          setPluginsOpen(false);
        }}
        onChanged={async () => { setSettings(await bridge.settings()); setCapabilityRevision(value => value + 1); }}
        onManageMcp={name => {
          setCapabilityTarget(undefined); setTab('mcp');
          const opening = openSettings();
          const request = mcpEditRequestRevision.current;
          void opening.then(() => {
            if (!name || request !== mcpEditRequestRevision.current) return;
            void bridge.settings().then(next => {
              if (request !== mcpEditRequestRevision.current) return;
              const config = next.mcp[name];
              setMcpEdit({ name, original: config ? name : undefined, config: config ?? { command: '', args: [], enabled: true },
                args: JSON.stringify(config?.args ?? []), secrets: '{}' });
            }).catch(() => {
              if (request === mcpEditRequestRevision.current) setError(t('无法读取 MCP 配置', 'Could not read MCP configuration'));
            });
          });
        }}
        onRestart={restartCapabilitySession}/>
    </main>}
    {bridge && pluginEntries.filter(entry => entry.desktop.surface === 'main-view' && desktopVisited.has(entry.id)).map(entry =>
      <main key={`${entry.id}:${entry.plugin.package!.ref}`} hidden={!pluginsOpen || desktopMainId !== entry.id}
        inert={!pluginsOpen || desktopMainId !== entry.id || settingsOpen || Boolean(removeProject)}>
        {!!requests.length && <div className="approval-notice"><TriangleAlert size={16}/><span>{t('当前会话有待确认的操作', 'The current session is awaiting approval')}</span>
          <button onClick={() => { setPluginsOpen(false); setApprovalOpen(true); }}>{t('查看', 'Review')}</button></div>}
        <PluginWorkspace entry={entry} bridge={bridge} language={data.preferences.language} active={pluginsOpen && desktopMainId === entry.id}
          onBack={closePluginMain} onConfigure={() => configurePluginDesktop(entry)}/>
      </main>)}
    {fulltextRequest && bridge && <main hidden={!fulltextOpen} inert={!fulltextOpen || settingsOpen || Boolean(removeProject)}>
      {!!requests.length && <div className="approval-notice"><TriangleAlert size={16}/><span>{t('当前会话有待确认的操作', 'The current session is awaiting approval')}</span>
        <button onClick={() => { setFulltextOpen(false); setApprovalOpen(true); }}>{t('查看', 'Review')}</button></div>}
      <SessionSearchPanel active={fulltextOpen} request={fulltextRequest} bridge={bridge} sessions={data.sessions}
        preferences={data.preferences} returnRequest={fulltextReturnRequest} onClose={closeFulltext} onOpen={async (session, location) => {
          const pending = navigateSession(session);
          const sequence = navigationSequence.current;
          const opened = await pending;
          if (sequence !== navigationSequence.current) return false;
          if (!opened && !navigationPending.current) setFulltextOpen(true);
          if (opened) { setSearchLocation(location); setSearchLocateRequest(value => value + 1); }
          return opened;
        }} openImage={openImage}/>
    </main>}
    {remoteOpen && bridge && <main inert={settingsOpen || Boolean(removeProject) || inspectorExpanded}>
      {!!requests.length && <div className="approval-notice"><TriangleAlert size={16}/><span>{t('当前会话有待确认的操作', 'The current session is awaiting approval')}</span>
        <button onClick={() => { setRemoteOpen(false); setApprovalOpen(true); }}>{t('查看', 'Review')}</button></div>}
      {collaboration ? workerRow ? <WorkerConversation approvalVisit={workerApprovalVisit} key={`${collaboration.binding}:${workerRow.taskId}`}
        callerAvatar={workerRow.avatarKey ? workerIndex.avatars?.[workerRow.avatarKey] : undefined}
        titleHost={workerTitleHost}
        composerOptions={{ models: data.models, preferred: data.models.find(model =>
          model.provider === data.preferences.preferredModel?.provider && model.id === data.preferences.preferredModel.id)
          ?? data.preferences.preferredModel, blocked: settingsOpen || pluginsOpen || inspectorExpanded || !!quitReview.request || !!removeProject,
          onConsent: setSpeechConsentOpen, onConfigure: () => { setTab('general'); void openSettings(); } }}
        nativeDrafts={nativeDrafts}
        native={nativeReading} transcript={workerScroll} navigation={setDispatchTurns}
        tool={workerTool} closeTool={() => openWorkerTool()}
        sideQuestion={question => {
          if (!coding) return;
          openWorkerTool('btw');
          setBtwRequest({ runtimeId: coding.runtimeId, sessionId: coding.sessionId, id: ++btwSequence.current, question });
        }}
        onOpenSubagent={workerAgent} onOpenWorkflow={workerWorkflow}
        settings={interfaceSettings} revision={interfaceRevision}
        binding={collaboration.binding} row={workerRow} bridge={bridge} labels={availableLabels}
        language={data.preferences.language} close={() => setRemoteOpen(false)}/>
        : <div className="approval-notice" role="alert"><span>{t('任务或授权已变化', 'Task or access changed')}</span>
          <button onClick={() => setRemoteOpen(false)}>{t('返回', 'Back')}</button></div>
        : remoteView === 'workers' ? <WorkerWorkbench reviewKind={workerReviewKind} key={`${workerReviewRequest}:${workerReviewKind}`} bridge={bridge} language={data.preferences.language}
          settingsOpen={settingsOpen} onModels={() => { selectSettingsTab('model-routing', 'routing-worker'); void openSettings(); }}
          index={workerIndex} onStorage={workerIndex.storageBinding ? () => openDeviceStorage(true) : undefined} onBack={() => setRemoteOpen(false)}/>
        : <RemoteAccessPanel
        bridge={bridge} language={data.preferences.language} focusSessionId={remotePluginSession}
        onBack={() => { setRemoteOpen(false); if (remotePluginSession) setPluginsOpen(true); }}/>}
    </main>}
    <main data-coding="" hidden={sitesOpen || scheduledOpen || pluginsOpen || fulltextOpen || remoteOpen} inert={sitesOpen || scheduledOpen || pluginsOpen || fulltextOpen || remoteOpen || settingsOpen || Boolean(removeProject)}
      data-environment={sshOpen ? 'ssh' : 'local'}>
    <ConversationDisclosureMemory.Provider value={navigationTarget ? undefined : disclosures}>
    <div className="conversation-environment" hidden={sshOpen} inert={sshOpen}
      onPointerDownCapture={() => { readingRestore.current = undefined; }}
      onWheelCapture={() => { readingRestore.current = undefined; }}
      onKeyDownCapture={() => { readingRestore.current = undefined; }}>
      {!navigationTarget && composer.conflict && <div className="composer-conflict" role="alert">
        <span>{t('另一窗口也修改了这份输入，请选择要保留的版本。', 'This draft changed in another window. Choose which version to keep.')}</span>
        <button onClick={() => void run(() => composer.client.resolveConflict(true))}>{t('保留本窗草稿', 'Keep this draft')}</button>
        <button onClick={() => void run(() => composer.client.resolveConflict(false))}>{t('采用另一窗口', 'Use other window')}</button>
      </div>}
      {!sshOpen && (error || unavailableWorkspace) && !settingsOpen && !removeProject && !mcpEdit && !requests.length && <ConversationErrorBanner
        panel={details ? null : visibleRightPanel}
        message={unavailableWorkspace ? t('项目目录不可用', 'Project directory unavailable')
          : reviewErrorText(error, zh)}
        path={unavailableWorkspace} error={unavailableWorkspace && error ? reviewErrorText(error, zh) : undefined}
        actions={(unavailableProject || navigationTarget?.failed) ? <>
          {unavailableProject && <>
            <button type="button" disabled={loading} onClick={() => void repairProject(unavailableProject)}><FolderSearch size={14}/>{t('重新定位', 'Locate folder')}</button>
            <button type="button" disabled={loading} onClick={() => confirmRemoveProject(unavailableProject)}>{t('移除项目', 'Remove project')}</button>
          </>}
          {navigationTarget?.failed && <IconButton title={t('重新连接会话', 'Reconnect conversation')}
            onClick={() => void navigateSession(navigationTarget.session)}><RotateCcw size={14}/></IconButton>}
        </> : null}
        dismissLabel={t('关闭', 'Dismiss')} onDismiss={() => {
          setError(''); setWorkspaceAttemptIssue(null);
          if (unavailableWorkspace === data.startupWorkspaceIssue) setDismissedStartupIssue(data.startupWorkspaceIssue);
        }}/>}
      <ConversationSearchLocation active={!navigationTarget && !sitesOpen && !utilityViewOpen && !remoteOpen && !sshOpen && !scheduledOpen && !pluginsOpen && !fulltextOpen}
        location={searchLocation} requestId={searchLocateRequest} sessionId={data.state?.sessionId}
        messages={data.messages} root={transcript} language={data.preferences.language}
        onLocate={locateSearchMessage} onRetry={() => setSearchLocateRequest(value => value + 1)}
        onReturn={() => {
          rememberView(); setFulltextReturnRequest(value => value + 1);
          setFulltextOpen(true); setCompactSidebarOpen(false);
        }} onDismiss={() => setSearchLocation(undefined)}/>
      {utilityView === 'tasks' && <RuntimeTasksView language={data.preferences.language} onBack={() => setUtilityView(null)} currentRuntimeId={data.runtimeId}
        onRestartSession={async () => { const next = await bridge!.restart(data.runtimeId); if (next) installSnapshot(next); }}/>}
      {utilityView === 'usage' && <UsageOverviewPanel language={data.preferences.language} onBack={() => setUtilityView(null)}/>}
      {worktreeView && bridge && <TaskWorktreeManager key={worktreeView.project} project={worktreeView.project}
        projectName={workspaceTitle(worktreeView.project)} language={data.preferences.language}
        onClose={() => {
          setUtilityView(null);
          const opener = worktreeView.trigger;
          (opener?.isConnected && !opener.closest('[inert], [hidden]') && opener.getClientRects().length
            ? opener : document.querySelector<HTMLButtonElement>('.window-sidebar-toggle'))?.focus({ preventScroll: true });
        }}
        onOpen={async (id, path, current) => {
          const matches = (session: Session) => session.id === id && workspaceKey(session.cwd) === workspaceKey(path);
          const session = latestData.current.sessions.find(matches) ?? (await bridge.sessions()).find(matches);
          if (!current()) return;
          if (!session || !await navigateSession(session, undefined, true)) throw new Error('Task session unavailable');
          if (!current()) return;
          setUtilityView(null);
          requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(
            `.session-row[data-reorder-id="${CSS.escape(id)}"] > button`)?.focus({ preventScroll: true }));
        }}/>}
      {utilityView === 'device-storage' && <DeviceStoragePanel language={data.preferences.language}
        ledgerOpen={storageLedger} onLedger={setStorageLedger}
        ledger={bridge && workerIndex.storageBinding && <WorkerLedger key={workerIndex.storageBinding} bridge={bridge}
          zh={zh} binding={workerIndex.storageBinding} index={workerIndex}/>}
        focusRequest={storageFocusRequest} onBack={() => setUtilityView(null)} onManagePlugins={() => openPlugins()}/>}
      <div className="main-content" style={utilityViewOpen ? { display: 'none' } : undefined} inert={inspectorExpanded || utilityViewOpen}>
      <WorkflowCatalogPanel key={`${data.runtimeId ?? data.draftId}:${data.state?.sessionId}`}
        open={workflowCatalogOpen}
        requestId={workflowCatalogRequest?.id ?? 0} runtimeId={data.runtimeId} sessionId={data.state?.sessionId}
        language={data.preferences.language} bridge={bridge} onClose={() => setWorkflowCatalogRequest(null)}/>
      <NoticeToast notice={notice} language={data.preferences.language} onDismiss={() => setNotice(null)}
        onDetails={() => { setNotice(null); setTab('mcp'); void openSettings(); }}/>
      {!!requests.length && !approvalOpen && !reviewPlan && !planFeedback && !reviewQuestion && <div className="approval-notice"><TriangleAlert size={16}/><span>{t('此会话有待确认的操作', 'This session is awaiting approval')}</span><button onClick={() => setApprovalOpen(true)}>{t('查看', 'Review')}</button></div>}
      {!bridge && <div className="error-banner">{t('请从 Electron 桌面窗口打开此应用。', 'Open this application in the Electron desktop window.')}</div>}
      {bridge && !isMini && !navigationTarget && taskWorkspaceSessionId && data.taskWorkspace && <TaskWorkspaceDetails
        key={taskWorkspaceSessionId} workspace={data.taskWorkspace} language={data.preferences.language}
        disabled={loading || !data.runtimeId}
        onOpenFolder={() => void run(() => bridge.openTaskWorkspaceFolder(taskWorkspaceSessionId))}
        onOpenChanges={openRepositoryChanges}/>}
      {navigationTarget && <div className="session-reading-status" role="status" data-connecting={!navigationTarget.failed}>
        {navigationTarget.failed ? t('运行时未连接 · 模型未就绪', 'Runtime disconnected · Model unavailable')
          : t('运行时连接中', 'Connecting runtime')}
        {navigationTarget.readingUnavailable && !navigationTarget.reading
          ? t(' · 历史预览不可用', ' · History preview unavailable') : ''}
      </div>}
      <CodingViewport {...fileDropHandlers}
          onWheelCapture={event => {
            if ((event.target as HTMLElement).closest('.thinking-scroll')) return;
            readingRestore.current = undefined;
            if (!event.ctrlKey && event.deltaY) handleScrollIntent(event.deltaY < 0 ? 'backward' : 'forward');
          }}
          onKeyDown={event => {
            if ((event.target as HTMLElement).closest('.thinking-scroll')) return;
            readingRestore.current = undefined;
            if (event.defaultPrevented || (event.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) return;
            if (event.key === ' ' && (event.target as HTMLElement).closest('button, summary, a')) return;
            const intent = scrollKeyIntent(event);
            if (intent) handleScrollIntent(intent);
          }}
          onTouchStart={event => { touchY.current = event.touches[0]?.clientY; }}
          onTouchMove={event => {
            if ((event.target as HTMLElement).closest('.thinking-scroll')) return;
            const y = event.touches[0]?.clientY;
            if (y !== undefined && touchY.current !== undefined && Math.abs(y - touchY.current) > 2) {
              handleScrollIntent(y > touchY.current ? 'backward' : 'forward');
              touchY.current = y;
            }
          }}
          onTouchEnd={() => { touchY.current = undefined; }}
          onTouchCancel={() => { touchY.current = undefined; }}>
        <div className="conversation" id="conversation-scroll" ref={scroll}
          aria-busy={Boolean(navigationTarget && !navigationTarget.failed)}
          onPointerDown={() => { readingRestore.current = undefined; }}
          onScroll={() => {
            const viewport = scroll.current;
            if (!viewport) return;
            const { scrollTop: top, scrollHeight: height, clientHeight } = viewport;
            const distance = height - top - clientHeight;
            const previousTail = followedLayout.current;
            const pending = navigationPending.current;
            const collapsing = viewport.hasAttribute('data-process-collapse-scroll');
            if (pending) {
              if (!collapsing) follow.current = followAfterScroll(follow.current, distance, scrollIntent.current);
              if (pending.reading) previewPosition.current = captureVisibleReadingPosition(viewport, pending.reading.messages, follow.current);
              return;
            }
            if (collapsing) return;
            if (readingRestore.current?.expectedTop !== undefined &&
              Math.abs(top - readingRestore.current.expectedTop) > 2) readingRestore.current = undefined;
            if (!readingRestore.current) {
              // Native anchoring can scroll forward when media grows, before ResizeObserver follows the new tail.
              if (follow.current && scrollIntent.current !== 'backward' && previousTail?.viewport === viewport
                && height > previousTail.height && top >= previousTail.top && distance > 1) {
                scheduleFollowLayout();
                return;
              }
              follow.current = followAfterScroll(follow.current, distance, scrollIntent.current);
              if (!follow.current) followedLayout.current = undefined;
              if (scrollIntent.current === 'tail' && distance <= 1) scrollIntent.current = undefined;
              setAwayFromBottom(!follow.current && height > clientHeight);
            }
          }}>
          {navigationTarget && !savedReading ? navigationTarget.readingUnavailable
            ? <div className="session-reading-unavailable">{navigationTarget.attachmentIssue === 'attachment-missing'
              ? t('历史图片缺失', 'A saved image is missing')
              : navigationTarget.attachmentIssue === 'attachment-corrupt' || navigationTarget.attachmentIssue === 'attachment-invalid'
                ? t('历史图片校验失败', 'A saved image failed verification')
                : navigationTarget.attachmentIssue
                  ? t('无法读取历史图片', 'Could not read a saved image')
                  : t('未能读取历史', 'Could not read history')}</div>
            : <div className="session-reading-placeholder" aria-hidden="true"><span/><span/><span/></div>
          : !savedReading && !data.messages.length && !hasPendingReceipt ? <NewSession language={data.preferences.language}
            active={!sshOpen && !settingsOpen && !scheduledOpen} {...greeting(!sshOpen && !settingsOpen && !scheduledOpen)}
            workspace={data.projectPath ?? data.taskWorkspace?.project ?? (data.independent ? undefined : data.preferences.workspace)}
            workspaces={data.preferences.workspaces} directory={projectDirectory}
            title={workspaceTitle} disabled={!bridge || loading} composing={!!draft || !!attachments.length || !!quotes.length}
            shortcuts={quick.home}
            onSelect={path => void applySnapshot(() => bridge!.beginSession(path))}
            onOpenProject={() => void openProject()} onOpenChange={setProjectPickerOpen}/> : <div
              key={transcriptSession} className={`messages${savedReading ? ' session-reading-preview' : ''}`} ref={transcript}
              data-transcript-session={transcriptSession}>
            <QuestionContext.Provider value={savedReading ? readingQuestionContext : questionContext}>
              <ConversationMessages runtimeId={savedReading ? undefined : data.runtimeId} messages={savedReading?.messages ?? data.messages}
                backgroundActivity={savedReading ? undefined : backgroundActivity} modelChanges={savedReading ? savedReading.modelChanges : data.modelChanges}
                awaitingToolCalls={savedReading ? undefined : requests.flatMap(request => { const p = permissionApprovalPresentation(request, data.messages, data.preferences.language, data.runtimeId); return p ? [p.callId] : []; })}
                language={data.preferences.language} busy={!savedReading && liveTurn} canEdit={!savedReading && connected && !busy && !stopping && !loading}
                openImage={openImage} edit={editMessage} branch={branchMessage} onError={setError} onLayoutChange={scheduleFollowLayout}
                undoPrompt={!isMini && data.state?.desktopPromptUndo === 1 ? message => void run(() => undoPrompt(message)) : undefined}
                arrivingUser={savedReading ? null : arrivingUser}
                onOpenSubagent={savedReading ? () => setError(t('请等待会话打开', 'Wait for the conversation to open')) : openSubagent}
                onOpenWorkflow={savedReading ? undefined : openWorkflow}
                onProcessCollapse={prepareProcessCollapse}
                transcriptViewport={scroll} readingAnchor={savedReading ? previewPosition.current?.anchor : readingRestore.current?.position.anchor}
                preparedMarkdown={preparedMarkdown?.sessionId === transcriptSession ? preparedMarkdown?.trees : undefined}
                mediaSessionId={!savedReading && connected ? data.state?.sessionId : undefined}
                onQuoteDiagram={!savedReading && canQuoteDiagram ? anchor => {
                  const error = addDiagramQuote(anchor);
                  if (error) setError(error);
                  else document.querySelector<HTMLElement>('main[data-coding] .composer-input')?.focus({ preventScroll: true });
                } : undefined}
                searchTarget={!savedReading && searchLocation && searchLocation.sessionId === data.state?.sessionId ? { ...searchLocation, requestId: searchLocateRequest } : undefined}
                interfaceSettings={interfaceSettings} interfaceRevision={interfaceRevision}
                settledStatus={!savedReading && !liveTurn && hasTaskStatus ? taskStatusControls : undefined}
                completedStatus={savedReading ? undefined : completedStatus}/>
            </QuestionContext.Provider>
            {!savedReading && (busy || data.state?.isCompacting) && <div className="working">
              <WorkingIndicator language={data.preferences.language} mode={requests.length || reviewPlan || planFeedback ? 'waiting' : data.state?.isCompacting ? 'compacting' : runMetrics?.phase ?? 'executing'}
                elapsedMs={runMetrics && runMetrics.finishedAt === undefined ? clock - runMetrics.startedAt : undefined}>
                {reviewPlan || planFeedback ? <button className="plan-review-trigger" onClick={() => setApprovalOpen(v => !v)}>{t('等待批阅', 'Awaiting plan review')}</button> : <span className="working-label">{reviewQuestion ? t('等待回答', 'Awaiting answers') : requests.length ? t('等待你的确认', 'Awaiting your decision') : data.state?.isCompacting ? t('正在整理上下文', 'Organizing context') : runMetrics?.phase === 'responding' ? t('等待响应', 'Awaiting response') : runMetrics?.phase === 'thinking' ? t('正在思考', 'Thinking') : t('正在阶跃', 'Working')}</span>}
              </WorkingIndicator>
              {(liveTurn || reviewQuestion && !hasTaskStatus) && taskStatusControls}
              {activePlanExecution && <PlanExecution key={lastConversationEntry?.type === 'response' ? lastConversationEntry.index : undefined}
                plan={activePlanExecution.plan} state="running" language={data.preferences.language}/>}
            </div>}
            {!savedReading && <PendingUserMessages messages={data.pendingMessages ?? []} connected={connected} busy={busy}
              pastedTextSessionId={connected ? data.state?.sessionId : undefined}
              onRecover={() => bridge!.command('queue_recover', undefined, data.runtimeId)}
              language={data.preferences.language} openImage={openImage} onError={setError} onLayoutChange={scheduleFollowLayout}/>}
          </div>}
        </div>
        {!navigationTarget && <ConversationMarkers scrollRef={scroll} turns={turns} language={data.preferences.language}
          onNavigate={() => handleScrollIntent('backward')}/>}
        {isMini && <ConversationScrollThumb scrollRef={scroll} language={data.preferences.language}
          sessionId={data.state?.sessionId} messageCount={data.messages.length} onScrollIntent={handleScrollIntent}/>}
      </CodingViewport>
      <div className={`composer-wrap${navigationTarget ? ' session-navigation-pending' : ''}`} aria-busy={Boolean(navigationTarget && !navigationTarget.failed)}>
        <div className="composer-underlay" inert={Boolean(permissionApproval && approvalOpen)}>
        {(navigationTarget || coldWaiting || coldStatus === 'uncertain' || coldStatus === 'failed' || coldStatus === 'manual-send') && <div className="cold-submission-row">
          {(coldWaiting || manualColdWaiting) && <><span className="composer-prepare-announcement" role="status">{coldPreparationLabel}</span>
            <ComposerPreparationStatus active label={coldPreparationLabel}/>
            {coldStatus === 'waiting' && visibleSessionId && <IconButton title={t('取消待发送消息', 'Cancel pending send')}
              onClick={() => cancelCold(visibleSessionId)}><X size={14}/></IconButton>}</>}
          {coldStatus === 'manual-send' && !manualColdWaiting && <span role="status">{t('完全访问：草稿已保留，需手动发送。', 'Full Access: draft retained. Send it manually.')}</span>}
          {coldStatus === 'failed' && <span role="status">{t('未发送，草稿已保留。请核对会话后重试。', 'Not sent. Draft retained; review the conversation before retrying.')}</span>}
          {coldStatus === 'uncertain' && <><span role="status">{t('发送结果未知。请先检查会话是否已收到消息。', 'Send unconfirmed. Check the conversation for the message first.')}</span>
            {!navigationTarget && visibleSessionId && <div>
              <button type="button" onClick={() => void run(() => bridge!.coldResolve(visibleSessionId, true))}>{t('恢复为草稿', 'Restore as draft')}</button>
              <button type="button" onClick={() => void run(() => bridge!.coldResolve(visibleSessionId, false))}>{t('不恢复', 'Discard receipt')}</button>
            </div>}</>}
          {navigationTarget && !coldBlocked && (navigationDraft.trimStart().startsWith('/') || pasteRecovery) && <span>
            {t('连接后可提交命令或处理粘贴恢复。', 'Commands and paste recovery require a connected conversation.')}</span>}
          {navigationTarget && Boolean(navigationInput?.quotes.length || navigationInput?.attachments.length) && <span>
            {t(`此草稿包含 ${navigationInput?.quotes.length ?? 0} 条引用及 ${navigationInput?.attachments.length ?? 0} 个附件`,
              `Draft includes ${navigationInput?.quotes.length ?? 0} quotes and ${navigationInput?.attachments.length ?? 0} attachments`)}</span>}
        </div>}
        {!navigationTarget && taskWorkspaceOption?.isolated && <p id="composer-worktree-note" role="status">
          {taskWorkspaceOption.target?.kind === 'base'
            ? t(`发送时从 ${taskWorkspaceOption.target.sha.slice(0, 8)} 创建独立工作区，未提交的改动不会带入。工具访问权限不变。`,
              `Sending creates a worktree from ${taskWorkspaceOption.target.sha.slice(0, 8)} without uncommitted changes. Tool permissions stay the same.`)
            : t('发送时从当前提交创建独立工作区，未提交的改动不会带入。工具访问权限不变。',
              'Sending creates a worktree from the current commit without uncommitted changes. Tool permissions stay the same.')}
        </p>}
        {!navigationTarget && <ComposerContextBar queued={queuedMessages.length > 0}>
        {!savedReading && !queuedMessages.length && taskWorkspaceOption &&
          <ComposerWorkspace key={`${panelOwner}:${activeGitProject}`} language={data.preferences.language} branch={composerBadge?.branch}
            option={taskWorkspaceOption} disabled={!bridge || loading || preparingFirstSend}
            onInspect={() => openGitWorkbench()}/>}
        <span className="composer-prepare-announcement" role="status">{preparingFirstSend ? preparationLabel : ''}</span>
        <QuotePreview quotes={quotes} language={data.preferences.language}
          onHighlight={setFocusedQuoteId}
          annotate={(id, annotation) => setQuotes(value => value.map(quote => quote.id === id ? { ...quote, annotation } : quote))}
          clear={() => setQuotes([])}
          remove={id => setQuotes(value => value.filter(quote => quote.id !== id))}
          reveal={quote => {
            readingRestore.current = undefined;
            const index = quote.entryId ? data.messages.findIndex(message => message.entryId === quote.entryId) : quote.messageIndex;
            const scope = quoteScope;
            handleScrollIntent('backward');
            afterConversationLayout(transcript.current, () => {
              if (scope !== quoteScopeRef.current || navigationPending.current) return;
              const wasOffscreen = mountTranscriptMessage(scroll.current, index);
              const selector = `[data-message-index="${index}"]`;
              const message = transcript.current?.querySelector<HTMLElement>(selector);
              const diagram = quote.diagramIndex === undefined ? undefined
                : [...(transcript.current?.querySelectorAll<HTMLElement>(`.response-text${selector}, .message.user${selector}`) ?? [])]
                  .map(source => findQuotedDiagram(source, quote)).find(Boolean);
              (diagram ?? message)?.scrollIntoView({ block: 'center',
                behavior: wasOffscreen || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
              diagram?.querySelector<HTMLElement>('[data-quote-diagram]')?.focus({ preventScroll: true });
            });
          }}/>
        <QueuePreview key={`queue-${data.runtimeId}`} messages={queuedMessages} language={data.preferences.language}
          onOpenChange={setQueuePreviewOpen}
          connected={connected} disabled={loading || stopping || settingsOpen || Boolean(preview) || requests.length > 0} onAction={queueAction}/>
        <div ref={setSpeechStatusTarget} className="composer-context-center">
          <ComposerPreparationStatus active={preparingFirstSend} label={preparationLabel}/>
          <LiveTurnChanges key={`changes-${data.runtimeId}`} messages={data.messages} busy={liveTurn} language={data.preferences.language}
            docked={queuedMessages.length > 0} onOpenChange={setLiveChangesOpen}/>
        </div>
        {awayFromBottom && <ScrollToBottomButton language={data.preferences.language} onClick={returnToBottom}/>}
        </ComposerContextBar>}
        {guardStop && activeRuntime && !requests.length && !sshOpen && !unavailableWorkspace && !busy &&
          <GuardRecovery key={`${activeRuntime.runtimeId}:${guardStop.id}`} stop={guardStop} zh={zh} messages={data.messages}
            blocked={queuedMessages.length || coldStatus ? t('请先处理待发送消息。', 'Resolve pending messages first.')
              : activeRuntime.status === 'running' ? t('请等待后台任务结束。', 'Wait for background work to finish.')
              : data.launch?.goalArmed || data.launch?.planArmed || data.launch?.ultracodeArmed || data.launch?.reviewArmed || data.launch?.goal?.status === 'active'
                ? t('请先退出当前任务模式。', 'Leave the current task mode first.')
              : data.state?.modelAvailabilityIssue ? t('请先选择可用模型。', 'Select an available model first.')
              : data.modelSelection ? t('请等待模型设置生效。', 'Wait for the model settings to take effect.')
              : !bridge || composerToolsBlocked || stopping || preparingFirstSend || data.state?.isCompacting
                ? t('等待会话就绪。', 'Waiting for this session to be ready.') : undefined}
            action={type => bridge!.command(type, { sessionId: activeRuntime.sessionId, stopId: guardStop.id }, activeRuntime.runtimeId)}
            reveal={index => {
              handleScrollIntent('backward');
              afterConversationLayout(transcript.current, () => {
                if (viewId.current !== activeRuntime.runtimeId || navigationPending.current) return;
                mountTranscriptMessage(scroll.current, index);
                transcript.current?.querySelector(`.process-tool[data-message-index="${index}"], .process-tool-group[data-message-index="${index}"]`)
                  ?.scrollIntoView({ block: 'nearest' });
              });
            }}/>}
        <ComposerMenu favorites={quick.favorites} draft={navigationTarget ? navigationDraft : draft} setDraft={changeComposerDraft} commands={commands} language={data.preferences.language}
          capabilityRevision={capabilityRevision}
          draftSkills={data.draftId ? bridge?.draftSkills : undefined}
          scope={visibleSessionId ?? data.draftId ?? ''} disabled={composerToolsBlocked}
          referencesOpen={referencesOpen} setReferencesOpen={setReferencesOpen} messages={data.messages}
          canAddFiles={attachments.length < MAX_ATTACHMENTS}
          inspectProjectInstructions={() => bridge!.projectInstructions(data.draftId ? { draftId: data.draftId }
            : { runtimeId: data.runtimeId, sessionId: data.state?.sessionId })}
          permissionsSupported={Boolean(data.draftId) || commands.some(c => c.name === 'permissions' && c.source === 'extension')}
          onFiles={async () => {
            const scope = view.current.sessionId ?? view.current.draftId;
            try { const added = await bridge!.chooseAttachments(); addAttachments(added, scope); return added.length > 0 && scope === (view.current.sessionId ?? view.current.draftId); }
            catch (error) { setError(error instanceof Error ? error.message : String(error)); return false; }
          }}
          onQuote={index => {
            const message = data.messages[index]; const text = messageText(message);
            if (quotes.some(quote => quote.messageIndex === index && quote.text === text)) return true;
            if (quotes.length >= MAX_QUOTES || text.length > MAX_QUOTE_LENGTH || text.length + draft.length + quotes.reduce((sum, quote) => sum + quote.markdown.length, 0) > MAX_PROMPT_LENGTH - 1000) {
              setError(t('引用过多或内容过长，请选取较短的片段', 'Too many quotes or too much content; select a shorter excerpt')); return false;
            }
            setQuotes(value => [...value, { id: crypto.randomUUID(), entryId: message.entryId, messageIndex: index, role: message.role === 'user' ? 'user' : 'assistant', text, markdown: text, startOffset: 0, endOffset: text.length }]); return true;
          }}
          onAction={action => {
            if (action === 'mcp') { if (isMini) void run(() => handoff('settings', 'mcp')); else { setTab('mcp'); void openSettings(); } }
            else requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(action === 'model' ? '.model-effort-trigger' : '.permission-trigger')?.click());
          }}>
        <CodingComposer className={`main-conversation-composer${draggingFiles ? ' composer-file-drop' : ''}`} {...fileDropHandlers}>
          {!navigationTarget && <CodingAttachments items={attachments} zh={zh} remove={removeAttachment} preview={openImage}
            disabled={item => item.kind === 'file' && pasteRecovery?.phase === 'saving' && pasteRecovery.file?.id === item.id}
            paste={item => <PastedTextAttachment id={item.id} owner={pasteOwner} language={data.preferences.language} size={item.size}/>}/>}
          {pasteRecovery && <div className="composer-paste-recovery">
            <span role="status">{pasteRecovery.phase === 'saving' ? t('正在保存粘贴文本…', 'Saving pasted text\u2026')
              : pasteRecovery.phase === 'size' ? t('粘贴文本超过 1 MiB，未添加附件', 'Pasted text exceeds the 1 MiB attachment limit')
              : pasteRecovery.phase === 'discarding' ? t('正在移除粘贴文本', 'Removing pasted text')
              : pasteRecovery.phase === 'full' ? t('附件已满，移除一个后可重试', 'Remove an attachment to retry')
              : pasteRecovery.phase === 'waiting' ? t('会话就绪后可重试添加', 'Retry when the conversation is ready')
              : t('未能添加文本附件，原文仍可复制', 'Could not add the text attachment. The original is available to copy.')}</span>
            {!pastedText.processing(pasteRecovery) && <div>
              {pasteRecovery.original.length <= MAX_CLIPBOARD_TEXT_LENGTH
                ? <button type="button" onClick={() => void run(() => bridge!.copyText(pasteRecovery.original))}>
                  <Copy size={13}/>{t('复制原文', 'Copy original')}</button>
                : <button type="button" onClick={() => savePasteOriginal(pasteRecovery.original, pastedTextName(data.preferences.language))}>
                  <Download size={13}/>{t('保存原文', 'Save original')}</button>}
              {pasteRecovery.phase !== 'size' && <button type="button"
                disabled={!canSavePaste() || (attachments.length >= MAX_ATTACHMENTS && !attachments.some(item => item.kind === 'file' && item.id === pasteRecovery.file?.id))}
                onClick={() => void pastedText.save(pasteRecovery)}><RotateCcw size={13}/>{t('重试', 'Retry')}</button>}
              <IconButton title={t('放弃粘贴', 'Discard paste')} onClick={() => {
                void pastedText.discard(pasteRecovery);
                document.querySelector<HTMLElement>('main[data-coding] .composer-input')?.focus({ preventScroll: true });
              }}><X size={14}/></IconButton>
            </div>}
          </div>}
          <ComposerInput key={visibleSessionId ?? data.draftId ?? 'empty'}
            historyMessages={!navigationTarget && !data.draftId && visibleSessionId && !composerOwnerBlocked
              && !speechActive && !pasteRecovery && !composer.conflict && !referencesOpen && !workflowCatalogOpen
              ? data.messages : undefined}
            suggestion={bridge && !composerToolsBlocked && !settingsOpen && !workflowCatalogOpen && !speechActive
              && !attachments.length && !quotes.length && !requests.length && !referencesOpen && !pasteRecovery
              && data.suggestions && (draft ? data.suggestions.draft : data.suggestions.next && !busy && !data.draftId
                && !navigationTarget && !!data.suggestionRound && data.state?.sessionId === visibleSessionId)
              ? { bridge, owner: data.draftId ?? visibleSessionId, revision: data.suggestions.revision, turn: data.suggestionRound ?? 0 }
              : undefined}
            label={t('消息', 'Message')} language={data.preferences.language} placeholder={navigationTarget || connected ? t('你想做什么？', 'What would you like to work on?') : t('打开项目以开始', 'Open a project to begin')} value={navigationTarget ? navigationDraft : draft} disabled={!navigationTarget && (!connected || loading)} onChange={changeComposerDraft} onTextPaste={handleTextPaste} onPaste={e => { const files = Array.from(e.clipboardData.files); if (files.length) { e.preventDefault(); e.stopPropagation(); if (!composerToolsBlocked && !navigationPending.current) void importFiles(files); } }} onKeyDown={e => {
            // ProseMirror consumes Escape before the workflow panel's document listener.
            if (e.key === 'Escape' && workflowCatalogOpen && !e.defaultPrevented
              && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && !e.repeat) {
              e.preventDefault();
              setWorkflowCatalogRequest(null);
              return;
            }
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.repeat) return;
            e.preventDefault();
            if (navigationPending.current) { void sendCold(); return; }
            if (coldBlocked || speechActive || pendingFirstSend.current || hasUnresolvedPaste()) return;
            if (!draft.trim() && !attachments.length && !quotes.length && !loading && connected && !stopping) {
              void shortcutSteer();
            } else void send();
          }}/>
          <div className="composer-tools" data-awaiting-runtime={awaitingRuntime || undefined}>
            <IconButton title={t('添加附件', 'Add attachments')} aria-expanded={referencesOpen && !composerToolsBlocked} disabled={composerToolsBlocked} onClick={() => setReferencesOpen(value => !value)}><Plus size={17}/></IconButton>
            <PermissionPicker preset={navigationTarget ? previewPermission : data.permissionPreset} language={data.preferences.language}
              disabled={composerToolsBlocked || preparingFirstSend || coldWaiting || Boolean(data.state?.modelAvailabilityIssue)} preparing={Boolean(navigationTarget && !navigationTarget.failed)}
              supported={!navigationTarget && (Boolean(data.draftId) || commands.some(c => c.name === 'permissions' && c.source === 'extension'))} onSelect={preset => command('set_permission_preset', { preset })}
              launch={navigationTarget ? undefined : data.launch} busy={!navigationTarget && busy} launchSupported={{
                plan: Boolean(data.draftId) || commands.some(c => c.name === 'plan' && c.source === 'extension'),
                goal: Boolean(data.draftId) || commands.some(c => c.name === 'goal' && c.source === 'extension'),
                ultracode: Boolean(data.draftId) || commands.some(c => c.name === 'ultraloop' && c.source === 'extension'),
                review: Boolean(data.draftId) || data.state?.desktopCompletionReview === 1,
              }} onLaunch={(mode, enabled) => command('set_launch_mode', { mode, enabled })}
              onReview={!navigationTarget && requests.length && !approvalOpen && !renaming && !reviewPlan && !planFeedback && !reviewQuestion ? () => setApprovalOpen(true) : undefined}/>
            {!navigationTarget && (reviewPlan || planFeedback) && <AttentionHighlight variant="content">
              <button className="permission-trigger plan-review-trigger" aria-expanded={approvalOpen} onClick={() => setApprovalOpen(v => !v)}><ClipboardCheck size={16}/><span>{t('批阅计划', 'Review plan')}</span></button>
            </AttentionHighlight>}
            {!navigationTarget && !requests.length && canResubmitPlan && <AttentionHighlight variant="content">
              <button className="permission-trigger plan-review-trigger" disabled={composerToolsBlocked || busy || resubmittingPlan} onClick={() => void resubmitPlan()}><ClipboardCheck size={16}/><span>{t('重新批阅计划', 'Review plan again')}</span></button>
            </AttentionHighlight>}
            {!navigationTarget && <LaunchStatus key={data.runtimeId ?? data.draftId}
              state={{ plan: Boolean(data.launch?.planArmed), ultracode: Boolean(data.launch?.ultracodeArmed), goalArmed: Boolean(data.launch?.goalArmed),
                reviewArmed: data.launch?.reviewArmed }}
              language={data.preferences.language} disabled={composerToolsBlocked || preparingFirstSend || Boolean(data.state?.modelAvailabilityIssue)}
              onMode={(mode, enabled) => rawCommand('set_launch_mode', { mode, enabled })}
              onAction={(action, value) => rawCommand('goal_action', { action, value })}/>}
            <div className="spacer"/>
            <ContextRing usage={contextUsage} language={data.preferences.language}/>
            {!isMini && bridge && <SpeechInput key={`speech-${visibleSessionId ?? data.draftId ?? data.runtimeId ?? 'none'}`} bridge={bridge}
              statusTarget={navigationTarget ? null : speechStatusTarget}
              language={data.preferences.language} disabled={remoteOpen || composerToolsBlocked || preparingFirstSend || composer.conflict || settingsOpen || pluginsOpen || projectPickerOpen || Boolean(quitReview.request)}
              onActiveChange={setSpeechActive} onConsentChange={setSpeechConsentOpen} onText={(text, continuation) => {
                const latest = latestData.current;
                if (navigationPending.current || (latest.draftId ?? latest.state?.sessionId ?? latest.runtimeId) !== (data.draftId ?? data.state?.sessionId ?? data.runtimeId)) return;
                setDraft(value => appendSpeechText(value, text, continuation));
              }}
              onConfigure={() => { setTab('general'); void openSettings(); }}/>}
            <ModelEffortPicker model={navigationTarget ? undefined : data.modelSelection?.model ?? data.state?.model} models={navigationTarget ? [] : data.models} favoriteModels={data.preferences.favoriteModels} onFavorite={changeModelFavorite} level={navigationTarget ? selection?.thinkingLevel : data.modelSelection?.thinkingLevel ?? data.state?.thinkingLevel} levels={navigationTarget ? [] : levels} pending={!navigationTarget && Boolean(data.modelSelection)}
              preview={modelPreview}
              language={data.preferences.language} disabled={composerOwnerBlocked || (data.state?.modelAvailabilityIssue ? !canRecoverModel : composerToolsBlocked) || preparingFirstSend || coldWaiting} availabilityIssue={navigationTarget ? undefined : data.state?.modelAvailabilityIssue} onModel={m => (data.state?.modelAvailabilityIssue ? rawCommand : command)('set_model', { provider: m.provider, modelId: m.id })} onEffort={level => command('set_thinking_level', { level })} onConfigure={() => {
              if (isMini) void run(() => handoff('settings', 'providers'));
              else { setTab('providers'); void openSettings(); }
            }}/>
            <ComposerAction title={navigationTarget ? t('发送', 'Send') : preparingFirstSend ? t('取消首次发送', 'Cancel first send') : action.mode === 'stop' ? stopping ? t('正在停止此轮', 'Stopping response') : t('停止此轮', 'Stop response') : data.state?.modelAvailabilityIssue ? t('请先选择可用模型', 'Select an available model first') : composerBusy ? t('加入队列', 'Queue message') : t('发送', 'Send')}
              mode={navigationTarget ? 'send' : preparingFirstSend ? 'cancel' : action.mode}
              disabled={navigationTarget ? !canSendCold : (coldBlocked && action.mode !== 'stop') || !preparingFirstSend && (!connected || loading || composer.conflict && action.mode !== 'stop'
                || (action.mode === 'stop' ? stopping : Boolean(pasteRecovery) || Boolean(data.state?.modelAvailabilityIssue) || startupBlocked(data.state?.desktopStartup) || speechActive || !action.hasContent))}
              onClick={event => {
                if (!navigationTarget && pendingFirstSend.current) { cancelFirstSend(); return; }
                if (!navigationTarget && action.mode === 'stop') { void stop(); return; }
                // The same button can become Stop when the draft clears. Do not leave it focused.
                if (document.activeElement === event.currentTarget)
                  event.currentTarget.closest('.composer')?.querySelector<HTMLElement>('.composer-input')?.focus({ preventScroll: true });
                if (navigationTarget) void sendCold(); else void send();
              }}/>
          </div>
        </CodingComposer></ComposerMenu>{!isMini && interfaceSettings.performanceVisible && <PerformanceBar run={runMetrics} stats={data.stats} connected={connected} language={data.preferences.language} now={clock}/>}
        </div>
        <PermissionApproval key={data.runtimeId ?? 'empty'} requestId={requests[0]?.id} presentation={permissionApproval} open={Boolean(permissionApproval && approvalOpen && !navigationTarget && !sshOpen)}
          language={data.preferences.language} onLater={() => setApprovalOpen(false)} onRespond={respond}/>
        <PlanReview key={`plan-${data.runtimeId ?? 'empty'}`} plan={reviewPlan} feedback={Boolean(planFeedback)} requestId={requests[0]?.id}
          open={Boolean((reviewPlan || planFeedback) && approvalOpen && !navigationTarget && !sshOpen)} zh={data.preferences.language === 'zh'} onLater={() => setApprovalOpen(false)} onRespond={respond}/>
        <QuestionReview key={`question-${data.runtimeId ?? 'empty'}`} question={reviewQuestion} requestId={reviewQuestion ? requests[0]?.id : undefined}
          open={Boolean(reviewQuestion && approvalOpen && !navigationTarget && !sshOpen)} zh={data.preferences.language === 'zh'}
          drafts={questionDrafts.current} onLater={() => setApprovalOpen(false)} onRespond={respondQuestion}/>
      </div>
      {!isMini && <ConversationScrollThumb scrollRef={scroll} language={data.preferences.language}
        sessionId={data.state?.sessionId} messageCount={data.messages.length} onScrollIntent={handleScrollIntent}/>}
      <div ref={terminalBottomHost} className="terminal-bottom-slot"/>
      </div>
    </div></ConversationDisclosureMemory.Provider>
    {sshActive && remote.issue && <ConversationErrorBanner panel={ssh.panel} message={remote.issue}
      actions={null} dismissLabel={t('关闭错误提示', 'Dismiss error')} onDismiss={remote.clearIssue}/>}
    {sshBridge && <div className="conversation-environment" hidden={!sshOpen} inert={!sshOpen || ssh.expanded}>
      {!!requests.length && <div className="approval-notice"><TriangleAlert size={16}/><span>{t('本机会话有待确认的操作', 'A local conversation is awaiting approval')}</span>
        <button onClick={() => { closeSsh(); setApprovalOpen(true); }}>{t('返回本机会话', 'Return to local conversation')}</button></div>}
      <SshWorkspace onManage={manageSsh} workbench={ssh} active={sshActive} language={data.preferences.language} openImage={openImage}
        newSession={<NewSession remote active={sshActive && !ssh.expanded} {...greeting(sshActive)} language={data.preferences.language}
          workspace={remote.project?.id} workspaces={remote.projects.map(item => item.id)}
          title={id => remote.projects.find(item => item.id === id)?.name ?? id}
          directory={id => remote.projects.find(item => item.id === id)?.cwd ?? id}
          disabled={!ssh.canCreate} composing={!!remote.draft || !!remote.files.length || !!remote.quotes.length} onOpenChange={setProjectPickerOpen}
          onSelect={projectId => {
            if (projectId && projectId !== remote.route.projectId && ssh.canCreate)
              void remote.open(undefined, { hostId: remote.route.hostId, projectId });
          }} onOpenProject={addSshProject}/>}
        onPin={toggleProjectPin} onShow={openSsh} onCopy={path => void run(async () => {
          await bridge!.copyText(path);
          setNotice({ id: ++nextNoticeId.current, message: t('已复制远端路径', 'Remote path copied'), type: 'info', icon: 'copy' });
        })}
        interfaceSettings={interfaceSettings} onBack={closeSsh}/>
    </div>}
    </main>
    <QuoteAnnotations root={transcript} scope={quoteScope} language={data.preferences.language}
      remove={id => setQuotes(value => value.filter(item => item.id !== id))}
      focusedId={focusedQuoteId}
      quotes={navigationTarget || settingsOpen || preview || requests.length || scheduledOpen || utilityViewOpen || remoteOpen || sshOpen || pluginsOpen || fulltextOpen ? [] : quotes}
      annotate={(id, annotation) => setQuotes(value => value.map(item => item.id === id ? { ...item, annotation } : item))}/>
    <SelectionToolbar root={transcript} scope={quoteScope} language={data.preferences.language}
      enabled={!scheduledOpen && !utilityViewOpen && !remoteOpen && !sshOpen && !pluginsOpen && !fulltextOpen && connected && !loading && !settingsOpen && !preview && !requests.length && !renaming}
      btwDisabled={!data.state?.sessionId || Boolean(data.state?.isCompacting) || Boolean(navigationTarget)}
      onBtw={quote => {
        if (navigationPending.current || !connected || !data.runtimeId || !data.state?.sessionId || data.state.isCompacting || firstSend.current) return false;
        if (btwPrompt('', [quote], data.preferences.language).length > MAX_BTW_PROMPT_LENGTH) {
          setError(t('这段引用超过旁问的 8000 字符限制，请选择较短的片段。',
            'This quote exceeds the 8,000-character side-question limit. Select a shorter excerpt.'));
          return false;
        }
        if (isMini) { void run(() => handoff('btw', { quote })); return true; }
        setDetails(''); setRightPanel('btw');
        setBtwRequest({ runtimeId: data.runtimeId, sessionId: data.state.sessionId,
          id: ++btwSequence.current, question: '', quote });
        return true;
      }}
      onError={setError} onQuote={quote => {
        const existing = quotes.find(item => sameQuoteSelection(item, quote));
        if (existing) {
          if (quote.annotation) {
            const annotation = [existing.annotation, quote.annotation].filter(Boolean).join('\n');
            if (annotation.length > MAX_ANNOTATION_LENGTH) {
              setError(t('这段引用的批注过长，请在引用预览中编辑', 'This annotation is too long; edit it in the quote preview'));
              return false;
            }
            setQuotes(value => value.map(item => item.id === existing.id ? { ...item, annotation } : item));
          }
          return true;
        }
        if (quotes.length >= MAX_QUOTES) { setError(t('最多添加 8 段引用', 'Maximum 8 quotes')); return false; }
        handleScrollIntent('backward');
        setQuotes(value => [...value, quote]); return true;
      }}/>
    {details && !utilityViewOpen && !remoteOpen && !sshOpen && !pluginsOpen && <aside className="details-panel"><header><FileCode2 size={16}/>{t('详情', 'Details')}<IconButton title={t('关闭', 'Close')} onClick={() => setDetails('')}><X size={17}/></IconButton></header><pre>{details}</pre></aside>}
    {!isMini && <><CodingPanelServices.Provider value={services}>
    {sshOpen ? <ConversationNavigationPanel key={remote.scope} open={ssh.panel === 'turns'}
      replaced={!!ssh.panel && ssh.panel !== 'turns'} overlay={!summarySpace} turns={ssh.turns} scrollRef={ssh.scroll}
      language={data.preferences.language} onClose={ssh.close} onSelect={ssh.navigateTurn}/> :
    <ConversationNavigationPanel key={`turns:${workerOwner}`} open={visibleRightPanel === 'turns' && !details} replaced={inspectionOpen || visibleRightPanel === 'git' || visibleRightPanel === 'review' || visibleRightPanel === 'terminal' || visibleRightPanel === 'browser' || visibleRightPanel === 'file' || visibleRightPanel === 'subagent' || visibleRightPanel === 'btw' || Boolean(details)}
      overlay={!summarySpace} turns={workerOwner ? nativeTurns : turns} scrollRef={workerOwner ? workerScroll : scroll} language={data.preferences.language} onClose={closeRightPanel}
      onSelect={index => {
        if (workerOwner) scrollToTurn(workerScroll.current, index);
        else { handleScrollIntent('backward'); scrollToTurn(scroll.current, index); }
        if (window.innerWidth <= 900) closeRightPanel();
      }}/>}
    <div ref={ssh.rightHost} className="terminal-right-slot"/>
    {sshOpen && sshBridge && remote.connection && remote.project && ssh.panel && ssh.panel !== 'turns' && ssh.panel !== 'summary' && ssh.panel !== 'browser' &&
      <FileOpeningContext.Provider value={ssh.files}>
        <SshWorkspaceTools key={`${remote.connection.id}:${remote.connection.epoch}:${remote.scope}:${ssh.panel}`} bridge={sshBridge} tool={ssh.panel}
          fileMemory={ssh.fileMemory}
          connection={remote.connection} project={remote.project} live={remote.isProjectCurrent} report={remote.report}
          openBrowser={async id => {
            const connection = remote.connection!;
            await sshBridge.previewInPanel(connection.id, remote.scope, id);
            if (remote.isSelected(connection.hostId, connection.id)) ssh.choose('browser');
          }}
          messages={remote.state?.messages ?? []} busy={sshTurnBusy(remote.state)} language={data.preferences.language}
          overlay={!summarySpace} expanded={ssh.expanded} setExpanded={value => ssh.choose(ssh.panel, value)}
          bottomHost={ssh.bottomHost} rightHost={ssh.rightHost} onClose={ssh.close} onBlocked={setHandleBlocked}
          preferences={panelPreferences} onPreference={patch => void setPreference(patch)}
          width={ssh.panel === 'terminal' ? terminalWidth : ssh.panel === 'changes' ? reviewWidth : data.preferences.filePreviewWidth === 'wide' ? 'wide' : 'standard'}
          onWidthChange={value => {
            if (ssh.panel === 'terminal') setTerminalWidth(value);
            if (ssh.panel === 'changes') setReviewWidth(value);
            if (ssh.panel === 'file') void setPreference({ filePreviewWidth: value });
          }}/>
      </FileOpeningContext.Provider>}
    <ReviewPanel key={`review:${workerOwner}`} open={visibleRightPanel === 'review' && !details} replaced={inspectionOpen || visibleRightPanel === 'git' || visibleRightPanel === 'turns' || visibleRightPanel === 'terminal' || visibleRightPanel === 'browser' || visibleRightPanel === 'file' || visibleRightPanel === 'subagent' || visibleRightPanel === 'btw' || Boolean(details)}
      repositoryRequest={workerOwner ? 1 : repositoryRequest?.runtimeId === data.runtimeId ? repositoryRequest?.sequence : undefined}
      onRepositoryRequestHandled={workerOwner ? undefined : sequence => setRepositoryRequest(value =>
        value && value.runtimeId === data.runtimeId && value.sequence === sequence ? undefined : value)}
      expanded={inspectorExpanded && visibleRightPanel === 'review'}
      layout={panelPreferences.diffLayout} onLayoutChange={diffLayout => void setPreference({ diffLayout })}
      width={reviewWidth} onWidthChange={value => {
        if (value !== 'fullscreen') setReviewWidth(value);
        setExpandedRightPanel(value === 'fullscreen' ? 'review' : null);
      }}
      onToggleExpanded={() => setExpandedRightPanel(inspectorExpanded ? null : 'review')}
      overlay={!summarySpace} runtimeId={workerOwner ? coding?.runtimeId : data.runtimeId} messages={workerOwner ? coding?.messages ?? [] : data.messages} busy={workerOwner ? !!coding?.busy : busy} language={data.preferences.language}
      onClose={closeRightPanel} onError={setError}/>
    {visibleRightPanel === 'git' && !details && gitScope && <GitWorkbenchPanel
      key={`${panelOwner}:${gitScope.kind}:${gitPath}`} scope={gitScope}
      busy={gitPath ? Boolean(data.runtimes?.some(runtime => (runtime.status === 'running' || runtime.status === 'waiting')
        && workspaceKey(runtime.cwd) === workspaceKey(gitPath)))
        || (gitPath === railGitPath && busy) : busy}
      overlay={!summarySpace} expanded={inspectorExpanded} width={gitWidth} layout={panelPreferences.diffLayout}
      onToggleExpanded={() => setExpandedRightPanel(inspectorExpanded ? null : 'git')}
      onWidthChange={value => { if (value !== 'fullscreen') setGitWidth(value); setExpandedRightPanel(value === 'fullscreen' ? 'git' : null); }}
      onStatus={status => { if (gitPath) updateGitBadge(gitPath, status); }}
      preferences={gitTemplatesFor(data.preferences.git, gitTemplateProject ? workspaceKey(gitTemplateProject) : undefined)}
      guidance={gitGuidance && gitGuidance.key === JSON.stringify(gitScope) ? gitGuidance.value.documents : undefined}
      templateContext={gitPath ? { project: workspaceTitle(gitProject ?? activeGitProject ?? gitPath),
        ...(gitPath === railGitPath && (current || data.state?.sessionName) ? {
          title: activeTitle, slug: activeTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
        } : {}) } : undefined}
      identityScope={githubStatus?.enabled ? githubWorkbenchScope : undefined} identityRevision={githubWorkbenchKey}
      onIdentityChanged={() => setGitHubWorkbenchVersion(value => value + 1)}
      onManageIdentity={() => { selectSettingsTab('integrations', 'github-accounts'); void openSettings(); }}
      github={githubWorkbenchScope && githubStatus?.enabled && bridge ? status => <GitHubBranchPanel key={githubWorkbenchKey}
        bridge={bridge} scope={githubWorkbenchScope} headSha={status.head} branch={status.branch} language={data.preferences.language}
        onRemote={remote => setGitHubWorkbenchRemote({ ...githubWorkbenchScope, remote })} onOpen={openGitHubWorkspace}/> : undefined}
      history={(status, refresh) => <GitHistory scope={gitScope} currentHead={status?.head ?? null} currentBranch={status?.branch}
        changedCount={status?.changedCount} refresh={refresh} layout={panelPreferences.diffLayout}
        language={data.preferences.language} onError={setError}
        commitLabel={bridge && githubWorkbenchScope && githubStatus?.enabled ? commit =>
          <GitHistoryGitHubLabel key={`${commit.sha}:${githubWorkbenchKey}`} bridge={bridge} scope={githubWorkbenchScope} commitSha={commit.sha}/> : undefined}/>}
      language={data.preferences.language} onClose={closeRightPanel} onError={setError}/>}
    <div ref={terminalRightHost} className="terminal-right-slot"/>
    <TerminalPanel open={terminalOpen} replaced={terminalDock === 'right' && (inspectionOpen || visibleRightPanel === 'git' || visibleRightPanel === 'turns' || visibleRightPanel === 'review' || visibleRightPanel === 'browser' || visibleRightPanel === 'file' || visibleRightPanel === 'subagent' || visibleRightPanel === 'btw' || Boolean(details))}
      dock={terminalDock} onDockChange={changeTerminalDock} height={panelPreferences.terminalHeight}
      onHeightChange={terminalHeight => void setPreference({ terminalHeight })}
      bottomHost={terminalBottomHost} rightHost={terminalRightHost} onResizeActive={setHandleBlocked}
      width={terminalWidth} onWidthChange={setTerminalWidth}
      expanded={bottomTerminalExpanded || inspectorExpanded && visibleRightPanel === 'terminal'}
      onToggleExpanded={() => setExpandedRightPanel(expandedRightPanel === 'terminal' ? null : 'terminal')}
      overlay={!summarySpace} runtimeId={data.runtimeId} cwd={data.preferences.workspace} language={data.preferences.language}
      onClose={closeTerminal} onError={setError}/>
    {workerTerminalOpen && collaboration && workerRow?.generation && <TerminalPanel key={`terminal:${workerOwner}`}
      native={{ binding: collaboration.binding, taskId: workerRow.taskId, attemptId: workerRow.attemptId, generation: workerRow.generation }}
      open replaced={false} rightHost={terminalRightHost} width={terminalWidth} onWidthChange={setTerminalWidth}
      expanded={inspectorExpanded} onToggleExpanded={() => setExpandedRightPanel(inspectorExpanded ? null : 'terminal')}
      overlay={terminalWidth === 'wide' ? !summarySpace : !workerTerminalSpace}
      runtimeId={workerOwner} cwd={workerRow.cwd} language={data.preferences.language}
      onClose={closeRightPanel} onError={setError}/>}
    <BrowserPanel owner={ssh.browserOwner ?? (workerBrowserOpen ? workerOwner : data.browserOwner)} open={sshOpen ? !!ssh.browserOwner : workerBrowserOpen || visibleRightPanel === 'browser' && !details}
      width={browserWidth} onWidthChange={setBrowserWidth}
      replaced={sshOpen ? !ssh.browserOwner : !workerBrowserOpen && (desktopSideOpen || Boolean(details) || (visibleRightPanel !== null && visibleRightPanel !== 'browser'))}
      expanded={sshOpen ? ssh.expanded : inspectorExpanded && visibleRightPanel === 'browser'}
      onToggleExpanded={() => sshOpen ? ssh.choose('browser', !ssh.expanded) : setExpandedRightPanel(inspectorExpanded ? null : 'browser')}
      blocked={nativePanelBlocked || !!(sshOpen && remote.state?.approvals.length)}
      overlay={!summarySpace} language={data.preferences.language} onClose={sshOpen ? ssh.close : closeRightPanel}/>
    {ssh.browserOwner && <RightPanelHandle panel="browser" language={data.preferences.language} onClose={ssh.close}
      onBlocked={setHandleBlocked} standard={620} wide value={ssh.expanded ? 'fullscreen' : browserWidth}
      onChange={value => { if (value !== 'fullscreen') setBrowserWidth(value); ssh.choose('browser', value === 'fullscreen'); }}/>}
    <PluginSidebarPanel snapshot={pluginSidebar} open={visibleRightPanel === 'plugin-sidebar' && !details}
      replaced={desktopSideOpen || Boolean(details) || (visibleRightPanel !== null && visibleRightPanel !== 'plugin-sidebar')}
      expanded={inspectorExpanded && visibleRightPanel === 'plugin-sidebar'} overlay={!summarySpace} blocked={nativePanelBlocked}
      width={pluginSidebarWidth} language={data.preferences.language} onClose={closeRightPanel}
      onToggleExpanded={() => setExpandedRightPanel(inspectorExpanded ? null : 'plugin-sidebar')}
      onWidthChange={value => {
        if (value !== 'fullscreen') setPluginSidebarWidth(value);
        setExpandedRightPanel(value === 'fullscreen' ? 'plugin-sidebar' : null);
      }}/>
    {services && workerOwner ? <TakeoverFiles key={`files:${workerOwner}`} owner={workerOwner} preview={services.preview}
      open={workerTool === 'file'} replaced={!!workerTool && workerTool !== 'file'}
      overlay={!summarySpace} expanded={inspectorExpanded && workerTool === 'file'} language={data.preferences.language}
      width={data.preferences.filePreviewWidth === 'wide' ? 'wide' : 'standard'}
      onWidthChange={value => void setPreference({ filePreviewWidth: value })}
      onToggleExpanded={() => setExpandedRightPanel(inspectorExpanded ? null : 'file')} onClose={closeRightPanel} onError={setError}/>
    : <FilePreviewPanel file={previewFile} tabs={currentFileTabs?.tabs ?? []} active={currentFileTabs?.active} owner={previewOwner}
      loading={currentFileTabs?.loading} loadError={currentFileTabs?.error} onSelectTab={selectFilePreviewTab} onCloseTab={closeFilePreviewTab}
      dropIssues={fileDropFeedback?.owner === previewOwner ? fileDropFeedback.issues : undefined}
      clearDropIssues={() => setFileDropFeedback(undefined)} open={visibleRightPanel === 'file' && !details}
      replaced={Boolean(details) || (visibleRightPanel !== null && visibleRightPanel !== 'file')}
      overlay={!summarySpace} expanded={inspectorExpanded && visibleRightPanel === 'file'} language={data.preferences.language}
      width={data.preferences.filePreviewWidth === 'wide' ? 'wide' : 'standard'}
      onWidthChange={value => void setPreference({ filePreviewWidth: value })}
      onToggleExpanded={() => setExpandedRightPanel(inspectorExpanded ? null : 'file')} onClose={closeRightPanel} onError={setError}/>}
    <BrowserConversation.Provider value={!!workerOwner}>
    <BtwPanel key={`btw-${workerOwner ?? `${data.runtimeId}:${data.state?.sessionId}`}`} runtimeId={workerOwner ? coding?.runtimeId : data.runtimeId} sessionId={workerOwner ? coding?.sessionId : data.state?.sessionId}
      open={visibleRightPanel === 'btw' && !details} replaced={Boolean(details) || Boolean(visibleRightPanel && visibleRightPanel !== 'btw')}
      overlay={!summarySpace} expanded={inspectorExpanded && visibleRightPanel === 'btw'}
      width={btwWidth} onWidthChange={value => {
        if (value !== 'fullscreen') setBtwWidth(value);
        setExpandedRightPanel(value === 'fullscreen' ? 'btw' : null);
      }} onToggleExpanded={() => setExpandedRightPanel(inspectorExpanded ? null : 'btw')} onClose={closeRightPanel}
      language={data.preferences.language} modelName={workerOwner ? coding?.selectedModel?.name : data.state?.model?.name} bridge={services ?? bridge}
      disabled={workerOwner ? !coding || coding.compacting || coding.configuring || !!coding.requests.length || settingsOpen : !connected || loading || Boolean(navigationTarget) || settingsOpen || utilityViewOpen || scheduledOpen || fulltextOpen
        || Boolean(removeProject) || Boolean(preview) || requests.length > 0 || Boolean(data.state?.isCompacting)}
      request={btwRequest && btwRequest.runtimeId === (workerOwner ? coding?.runtimeId : data.runtimeId)
        && btwRequest.sessionId === (workerOwner ? coding?.sessionId : data.state?.sessionId) ? btwRequest : undefined}
      onRevealQuote={workerOwner ? undefined : quote => {
        const index = quote.entryId ? data.messages.findIndex(message => message.entryId === quote.entryId) : quote.messageIndex;
        const wasOffscreen = mountTranscriptMessage(scroll.current, index);
        const range = transcript.current && quoteSourceRange(transcript.current, quote);
        if (!range) return false;
        readingRestore.current = undefined;
        handleScrollIntent('backward');
        setExpandedRightPanel(null);
        range.startContainer.parentElement?.scrollIntoView({ block: 'center',
          behavior: wasOffscreen || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
        return true;
      }}
      openImage={openImage}/>
    {!details && visibleRightPanel && ['file', 'browser', 'plugin-sidebar', 'terminal', 'context', 'git', 'review', 'subagent', 'btw'].includes(visibleRightPanel) && <RightPanelHandle key={visibleRightPanel}
      panel={visibleRightPanel} language={data.preferences.language} onClose={closeRightPanel} onBlocked={setHandleBlocked}
      standard={visibleRightPanel === 'browser' || visibleRightPanel === 'plugin-sidebar' ? 620 : visibleRightPanel === 'file' ? 540 : visibleRightPanel === 'btw' ? 440 : ['terminal', 'git', 'review'].includes(visibleRightPanel) ? 500 : 344}
      wide={['file', 'browser', 'plugin-sidebar', 'terminal', 'context', 'git', 'review', 'btw'].includes(visibleRightPanel)}
      value={inspectorExpanded ? 'fullscreen' : visibleRightPanel === 'browser' ? browserWidth : visibleRightPanel === 'plugin-sidebar' ? pluginSidebarWidth : visibleRightPanel === 'btw' ? btwWidth : visibleRightPanel === 'terminal' ? terminalWidth : visibleRightPanel === 'context' ? contextWidth : visibleRightPanel === 'git' ? gitWidth : visibleRightPanel === 'review' ? reviewWidth : visibleRightPanel === 'file' && data.preferences.filePreviewWidth === 'wide' ? 'wide' : 'standard'}
      onChange={(value: RightPanelWidth) => {
        if (value !== 'fullscreen') {
          if (visibleRightPanel === 'browser') setBrowserWidth(value);
          if (visibleRightPanel === 'plugin-sidebar') setPluginSidebarWidth(value);
          if (visibleRightPanel === 'btw') setBtwWidth(value);
          if (visibleRightPanel === 'terminal') setTerminalWidth(value);
          if (visibleRightPanel === 'context') setContextWidth(value);
          if (visibleRightPanel === 'git') setGitWidth(value);
          if (visibleRightPanel === 'review') setReviewWidth(value);
          if (visibleRightPanel === 'file') void setPreference({ filePreviewWidth: value });
        }
        setExpandedRightPanel(value === 'fullscreen' ? visibleRightPanel as ExpandableRightPanel : null);
      }}/>}
    <SubagentPanel key={`agents:${workerOwner}`} open={visibleRightPanel === 'subagent' && !details}
      replaced={inspectionOpen || visibleRightPanel === 'git' || visibleRightPanel === 'turns' || visibleRightPanel === 'review' || visibleRightPanel === 'terminal' || visibleRightPanel === 'browser' || visibleRightPanel === 'file' || visibleRightPanel === 'btw' || Boolean(details)}
      expanded={inspectorExpanded && visibleRightPanel === 'subagent'} onToggleExpanded={() => setExpandedRightPanel(inspectorExpanded ? null : 'subagent')}
      overlay={!summarySpace} language={data.preferences.language}
      {...(workerOwner ? {
        task: findSubagentTask(coding?.messages ?? [], agentSelection.task ?? null),
        runtimeId: coding?.runtimeId, sessionId: coding?.sessionId, connected: !!coding, backgroundClient: services,
        selectedLaneId: agentSelection.lane, onBackground: (lane: string) => selectAgent({ lane, view: 'background' }),
        backgroundAgent: agentSelection.background, onBackgroundAgent: (background: BackgroundAgentSelection) => selectAgent({ background, view: 'agent' }),
        workflows: workerFlows, workflowId: agentSelection.workflow ?? workerFlows.at(-1)?.toolCallId,
        view: agentSelection.view, agentId: agentSelection.agent,
        onView: (view: typeof agentSelection.view) => selectAgent({ ...agentSelection, view }),
        onWorkflow: workerWorkflow, onAgent: (agent: string) => selectAgent({ workflow: agentSelection.workflow, agent, view: 'agent' }),
      } : {
      task: openSubagentTask, backgroundPresentation: backgroundAgentPresentation,
      runtimeId: data.runtimeId, sessionId: data.state?.sessionId, connected,
      selectedLaneId: selectedBackgroundLane, onBackground: (id: string) => { setSelectedBackgroundLane(id); setSelectedBackgroundAgent(undefined); setSubagentView('background'); },
      backgroundAgent: selectedBackgroundAgent, onBackgroundAgent: (selection: BackgroundAgentSelection) => { setSelectedBackgroundAgent(selection); setSubagentView('agent'); },
      workflows, workflowId: selectedWorkflow, view: subagentView, agentId: selectedWorkflowAgent,
      onView: (view: typeof subagentView) => { if (view === 'overview' && !selectedWorkflow && latestWorkflow) setSelectedWorkflow(latestWorkflow.toolCallId); setSubagentView(view); },
      onWorkflow: (id: string) => { setSelectedWorkflow(id); setSelectedWorkflowAgent(null); setSelectedBackgroundAgent(undefined); },
      onAgent: (id: string) => { setSelectedWorkflowAgent(id); setSelectedBackgroundAgent(undefined); setSubagentView('agent'); },
      })}
      openImage={openImage} onClose={closeRightPanel} onError={setError}/>
    <div className={`summary-track ${visibleRightPanel === 'context' && contextWidth === 'wide' ? 'is-context-wide' : ''} ${inspectionOpen && summarySpace && !details ? 'is-docked' : ''} ${visibleRightPanel === 'turns' || visibleRightPanel === 'git' || visibleRightPanel === 'review' || visibleRightPanel === 'terminal' || visibleRightPanel === 'browser' || visibleRightPanel === 'file' || visibleRightPanel === 'subagent' || visibleRightPanel === 'btw' || details ? 'is-replaced' : ''}`}>
      {ssh.panel === 'summary' && <div className="summary-region">
        <aside className="summary-board" aria-label={t('摘要', 'Summary')} id="summary-board">
          <SummaryBoard key={`ssh:${remote.connection?.id}:${remote.scope}`} sessionId={remote.route.sessionId}
            remoteSummary={ssh.summary} remoteState={remote.state} remoteSection={ssh.section}
            language={data.preferences.language} reading={remote.state ? 'available' : remote.readIssue ? 'unavailable' : 'loading'}
            remoteRepository={ssh.repository} messages={remote.state?.messages} busy={remote.fresh && sshTurnBusy(remote.state)}
            onClose={ssh.close} onOpenChanges={() => ssh.choose('changes')}/>
        </aside>
      </div>}
      {visibleRightPanel === 'summary' && !details && <div className="summary-region">
        <aside className="summary-board" aria-label={t('摘要', 'Summary')} id="summary-board">
          {workerOwner ? <SummaryBoard key={workerOwner} runtimeId={coding?.runtimeId} sessionId={coding?.sessionId}
            messages={coding?.messages} busy={coding?.busy} onClose={closeRightPanel} language={data.preferences.language}
            onOpenSubagent={workerAgent} onOpenWorkflow={workerWorkflow} onOpenChanges={() => openWorkerTool('review')}/>
          : <SummaryBoard key={navigationTarget ? `reading:${navigationTarget.session.id}` : `${data.runtimeId ?? 'empty'}:${data.state?.sessionId ?? ''}`}
            runtimeId={navigationTarget ? undefined : data.runtimeId} sessionId={navigationTarget?.session.id ?? data.state?.sessionId}
            reading={navigationTarget ? navigationTarget.reading ? 'available' : navigationTarget.readingUnavailable || navigationTarget.failed ? 'unavailable' : 'loading' : undefined}
            tasksRequest={tasksRequest?.runtimeId === data.runtimeId && tasksRequest?.sessionId === data.state?.sessionId
              && tasksRequest?.draftId === data.draftId ? tasksRequest?.sequence : undefined}
            onTasksRequestHandled={sequence => setTasksRequest(value => value?.sequence === sequence ? undefined : value)}
            showTaskMap={data.preferences.stellarTaskMap !== false
              && hasStellarUi(data.themePacks?.find(pack => pack.id === data.preferences.theme))}
            messages={navigationTarget ? navigationTarget.reading?.messages : data.messages}
            backgroundActivity={navigationTarget ? undefined : backgroundActivity} busy={!navigationTarget && busy}
            onOpenSubagent={navigationTarget ? undefined : openSubagent} onOpenWorkflow={navigationTarget ? undefined : openWorkflow} onClose={closeRightPanel}
            mcpBusy={anyBusy || busy || loading || !connected} capabilityRevision={capabilityRevision}
            onMcpChanged={async () => { setSettings(await bridge!.settings()); setCapabilityRevision(value => value + 1); }}
            onManageMcp={() => { setCapabilityTarget(undefined); setTab('mcp'); void openSettings(); }}
            onManageSkills={() => { selectSettingsTab('skills'); void openSettings(); }}
            onRestart={restartCapabilitySession}
            language={data.preferences.language} onOpenChanges={openRepositoryChanges}/>}
        </aside>
      </div>}
      {visibleRightPanel === 'context' && !details && <div className={`summary-region context-region right-inspector-surface${inspectorExpanded ? ' is-expanded' : ''}`}>
        <ContextPanel key={workerOwner ?? data.state?.sessionId ?? data.runtimeId ?? 'empty'} language={data.preferences.language} onClose={closeRightPanel}
          {...(workerOwner ? { owner: coding?.runtimeId, stats: coding?.stats, runtimeRevision: coding?.revision,
            state: { sessionId: coding?.sessionId, model: coding?.selectedModel, isStreaming: !!coding?.busy },
            title: workerRow?.label || workerRow?.project || 'DFSC', busy: !!coding?.busy, connected: !!coding,
          } : { stats: data.stats, state: data.state, estimate: data.estimate, snapshot: { ...data, requests },
            runtimeRevision: statusRevision, view: contextView, onView: setRightPanel, title: activeTitle, busy, connected })}
          expanded={inspectorExpanded} onToggleExpanded={() => setExpandedRightPanel(inspectorExpanded ? null : 'context')}
          width={contextWidth} onWidthChange={value => {
            if (value !== 'fullscreen') setContextWidth(value);
            setExpandedRightPanel(value === 'fullscreen' ? 'context' : null);
          }}
          onRefresh={async () => { if (!workerOwner && bridge) await applySnapshot(() => bridge.snapshot()); }} onError={setError}/>
      </div>}
    </div>
    </BrowserConversation.Provider></CodingPanelServices.Provider>
    {bridge && pluginEntries.filter(entry => entry.desktop.surface === 'side-panel' && desktopVisited.has(entry.id)).map(entry =>
      <aside key={`${entry.id}:${entry.plugin.package!.ref}`} className={`plugin-side-surface${summarySpace ? ' is-docked' : ' is-overlay'}`}
        aria-label={entry.desktop.title} hidden={!desktopSideOpen || desktopSideId !== entry.id}
        inert={!desktopSideOpen || desktopSideId !== entry.id || settingsOpen || Boolean(removeProject)}>
        <PluginWorkspace entry={entry} bridge={bridge} language={data.preferences.language} active={desktopSideOpen && desktopSideId === entry.id}
          onClose={closePluginSide} onConfigure={() => configurePluginDesktop(entry)}/>
      </aside>)}
    <nav hidden={railHidden} ref={rightRail} className="right-tool-rail" aria-label={t('右侧工具', 'Right tools')} inert={railInert}>
      <div className="right-tool-rail-list" onClickCapture={() => { if (bottomTerminalExpanded) setExpandedRightPanel(null); }}>
        {railOrder.map(id => {
          if (sshOpen) {
            const target = sshRailTools.get(id);
            const item = railTools[id as RightRailBuiltin];
            if (!target || !item) return null;
            return <IconButton key={id} title={item.title} data-tooltip-side="left" aria-controls={ssh.panelIds[target]}
              aria-pressed={ssh.panel === target} disabled={!ssh.enabled(target)}
              onClick={() => ssh.toggle(target)}>{item.icon}</IconButton>;
          }
          if (workerOwner) {
            if (!workerRailItem(id)) return null;
            const tool = railTools[id as RightRailBuiltin], pressed = id === workerTool;
            if (!tool) return null;
            return <IconButton key={id} title={tool.title} data-tooltip-side="left" aria-controls={id === 'terminal' ? 'worker-terminal-panel' : tool.panel}
              disabled={!coding && !pressed} aria-pressed={pressed}
              onClick={() => openWorkerTool(pressed ? undefined : id as RightRailBuiltin)}>{tool.icon}</IconButton>;
          }
          const plugin = pluginsByRailId.get(id);
          if (plugin) return <IconButton key={id} title={plugin.title} data-tooltip-side="left" disabled={Boolean(navigationTarget)}
            aria-controls="plugin-sidebar-panel" aria-pressed={!details && visibleRightPanel === 'plugin-sidebar' && activePluginRailId === id}
            onClick={() => { if (githubTarget) setPluginsOpen(false); void openPinnedFrontend(id); }}><PluginShortcutIcon icon={plugin.icon} size={18}/></IconButton>;
          const tool = railTools[id as RightRailBuiltin];
          if (!tool) return null;
          return <IconButton key={id} title={tool.title} data-tooltip={id === 'git' ? gitHint : id === 'collaboration' ? collaborationHint : tool.title} data-tooltip-side="left" aria-controls={tool.panel} aria-pressed={tool.pressed}
            disabled={Boolean(navigationTarget) && id !== 'summary' || 'disabled' in tool && tool.disabled}
            data-workflow-running={(id === 'subagent' && Boolean(runningWorkflow || data.runtimes?.some(runtime => runtime.runtimeId === data.runtimeId && runtime.backgroundCount))) || undefined}
            onClick={() => { if (githubTarget && id !== 'collaboration') setPluginsOpen(false); tool.action(); }}>{tool.icon}</IconButton>;
        })}
        {sshOpen && <IconButton title={t('端口转发', 'Port forwarding')} data-tooltip-side="left" aria-controls={ssh.panelIds.preview}
          aria-pressed={ssh.panel === 'preview'} disabled={!ssh.enabled('preview')} onClick={() => ssh.toggle('preview')}><Link2 size={18}/></IconButton>}
      </div>
      {<RightRailCustomization key={sshOpen ? "ssh" : workerOwner || "local"} language={data.preferences.language} items={sshOpen ? configItems.filter(item => sshRailTools.has(item.id)) : workerOwner ? configItems.filter(item => workerRailItem(item.id)) : configItems} active={!railInert && !navigationTarget}
        disabled={!bridge || Boolean(navigationTarget)} onOpenChange={setRailConfigOpen}
        onToggle={id => saveRightRail(layout => toggleRightRailItem(layout, id))}
        onMove={(id, target, after) => saveRightRail(layout =>
          moveRightRailItem(layout, id, workerOwner ? visibleRightRailItems(layout, new Map()).filter(workerRailItem) : visibleRightRailItems(layout, pluginsByRailId).filter(item => !sshOpen || sshRailTools.has(item)), target, after))}
        onReset={sshOpen ? undefined : () => saveRightRail(layout => workerOwner ? resetBuiltins(layout) : normalizeRightRailLayout())}/>}
    </nav></>}
    {preview && <div className="attachment-preview-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) closePreview(); }}>
      <div className={`attachment-preview${preview.kind === 'diagram' ? ' attachment-preview-diagram' : ''}`} ref={previewPanel} role="dialog" aria-modal="true" aria-label={t(`预览 ${preview.name}`, `Preview ${preview.name}`)}>
        <div className="attachment-preview-toolbar">
          <span>{preview.name}</span>
          {preview.kind === 'diagram' && <>
            <DiagramPreviewActions src={preview.src} language={data.preferences.language} image={previewImage}
              quote={canQuoteDiagram && previewTrigger.current && transcript.current?.contains(previewTrigger.current) ? () => {
                if (previewClosing.current) return;
                const error = addDiagramQuote(previewTrigger.current!);
                if (!error) closePreview(true);
                return error;
              } : undefined}/>
            <IconButton title={t('\u9002\u5e94\u7a97\u53e3', 'Fit to window')} onClick={() => placeDiagramPreview('fit')}><Maximize size={17}/></IconButton>
          </>}
          <IconButton title={t('缩小', 'Zoom out')} tooltip={false}
            disabled={previewZoom <= (preview.kind === 'diagram' ? diagramMinZoom() : .5)}
            onClick={() => changePreviewZoom(preview.kind === 'diagram' ? previewZoom / 1.25 : previewZoom - .25)}><ZoomOut size={17}/></IconButton>
          <span className="attachment-preview-zoom">{Math.round(previewZoom * 100)}%</span>
          <IconButton title={t('放大', 'Zoom in')} tooltip={false} disabled={previewZoom >= 5}
            onClick={() => changePreviewZoom(preview.kind === 'diagram' ? previewZoom * 1.25 : previewZoom + .25)}><ZoomIn size={17}/></IconButton>
          {preview.kind === 'diagram' && <IconButton title={t('\u5b9e\u9645\u5927\u5c0f\uff08100%\uff09', 'Actual size (100%)')}
            onClick={() => placeDiagramPreview('actual')}><RotateCcw size={17}/></IconButton>}
          <IconButton title={t('关闭预览', 'Close preview')} tooltip={false} onClick={() => closePreview()}><X size={19}/></IconButton>
        </div>
        <div className={`attachment-preview-image ${previewDragging ? 'dragging' : ''}`} ref={previewViewport}
          tabIndex={preview.kind === 'diagram' ? 0 : undefined}
          role={preview.kind === 'diagram' ? 'group' : undefined}
          aria-label={preview.kind === 'diagram' ? t('\u56fe\u8868\u89c6\u56fe', 'Diagram view') : undefined}
          aria-keyshortcuts={preview.kind === 'diagram' ? 'ArrowLeft ArrowRight ArrowUp ArrowDown' : undefined}
          onKeyDown={preview.kind === 'diagram' ? panDiagramByKey : undefined}
          onPointerDown={e => {
            if (e.button !== 0 || previewClosing.current) return;
            previewDrag.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, panX: previewPan.x, panY: previewPan.y };
            e.currentTarget.setPointerCapture(e.pointerId);
            setPreviewDragging(true);
            e.preventDefault();
          }}
          onPointerMove={e => {
            const drag = previewDrag.current;
            if (!drag || drag.pointerId !== e.pointerId) return;
            const dx = e.clientX - drag.startX, dy = e.clientY - drag.startY;
            if (preview.kind === 'diagram') {
              const zoom = previewZoomRef.current;
              const origin = constrainDiagramPan({ x: drag.panX, y: drag.panY }, zoom);
              const pan = constrainDiagramPan({ x: origin.x + dx, y: origin.y + dy }, zoom);
              // Rebase even at an edge so reversing direction moves immediately.
              drag.startX = e.clientX; drag.startY = e.clientY; drag.panX = pan.x; drag.panY = pan.y;
              if (pan.x === origin.x && pan.y === origin.y) return;
              previewPlacement.current = 'manual';
              setPreviewPan(pan);
              return;
            }
            previewPlacement.current = 'manual';
            setPreviewPan({ x: drag.panX + dx, y: drag.panY + dy });
          }}
          onPointerUp={e => {
            if (previewDrag.current?.pointerId !== e.pointerId) return;
            if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
            previewDrag.current = null;
            setPreviewDragging(false);
          }}
          onPointerCancel={() => { previewDrag.current = null; setPreviewDragging(false); }}>
          <img ref={previewImage} draggable={false} src={preview.src} alt={preview.name}
            onLoad={preview.kind === 'diagram' ? syncDiagramPlacement : undefined}
            style={{ transform: `${preview.kind === 'diagram' ? 'translate(-50%, -50%) ' : ''}translate3d(${previewPan.x}px, ${previewPan.y}px, 0) scale(${previewZoom})` }}/>
        </div>
      </div>
    </div>}
    {settingsOpen && <div className={`modal-backdrop settings-backdrop${settingsClosing ? ' is-closing' : ''}`} onAnimationEnd={event => { if (event.target === event.currentTarget && event.animationName === 'settings-backdrop-exit') finishSettingsClose(); }}>
      <section ref={settingsDialog} className="settings-dialog" inert={settingsClosing} role="dialog" aria-modal="true" aria-label={t('设置', 'Settings')} onKeyDown={event => {
        if (event.key !== 'Escape' || !settingsQuery || event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        setSettingsQuery('');
        settingsSearchInput.current?.focus();
      }}>
        <header>
          <h2>{t('设置', 'Settings')}</h2>
          <div className="settings-search">
            <Search size={15} aria-hidden="true"/>
            <input ref={settingsSearchInput} type="search" maxLength={120}
              aria-label={t('搜索设置', 'Search settings')} placeholder={t('搜索设置…', 'Search settings…')} value={settingsQuery}
              onChange={event => { setSettingsQuery(event.target.value); setSettingsLocation(undefined); }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229 || !settingsResults.length) return;
                if (event.key === 'Enter' || event.key === 'ArrowDown') {
                  event.preventDefault();
                  if (event.key === 'Enter') selectSettingsTab(settingsResults[0].category, settingsResults[0].anchor);
                  else settingsDialog.current?.querySelector<HTMLButtonElement>('.settings-search-results button')?.focus();
                }
              }}/>
            {settingsQuery && <button type="button" className="icon-button" aria-label={t('清除搜索', 'Clear search')} data-tooltip={t('清除搜索', 'Clear search')} onClick={() => {
              setSettingsQuery(''); settingsSearchInput.current?.focus();
            }}><X size={14}/></button>}
          </div>
          <IconButton title={t('关闭', 'Close')} onClick={closeSettings}><X size={19}/></IconButton>
        </header>
        <div className="settings-layout">
          <nav aria-label={t('设置分类', 'Settings categories')}>{settingsCategories.map(([id, Icon, zh, en]) =>
            <button key={id} type="button" aria-label={t(zh, en)} aria-current={tab === id ? 'page' : undefined}
              className={`${tab === id ? 'selected' : ''}${id === 'device-storage' ? ' settings-group-start' : id === 'about' ? ' settings-about-tab' : ''}`}
              data-tooltip={(id === 'device-storage' || id === 'ssh') && compactSidebar ? t(zh, en) : undefined}
              onClick={() => selectSettingsTab(id)}><Icon size={17}/>{t(zh, en)}</button>
          )}</nav>
          {searchingSettings && <div className="settings-content settings-search-results">
            <h3 role="status">{settingsResults.length ? t(`搜索结果（${settingsResults.length}）`, `Search results (${settingsResults.length})`) : t('没有匹配的设置', 'No matching settings')}</h3>
            <ul>{settingsResults.map(({ category, categoryLabel, anchor, label }) => <li key={`${category}:${anchor}`}>
              <button type="button" onClick={() => selectSettingsTab(category, anchor)} onKeyDown={event => {
                if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                event.preventDefault();
                const row = event.currentTarget.parentElement;
                const next = event.key === 'ArrowDown' ? row?.nextElementSibling : row?.previousElementSibling;
                if (next) next.querySelector('button')?.focus();
                else if (event.key === 'ArrowUp') settingsSearchInput.current?.focus();
              }}>
                <span>{label}</span>
                {anchor && <small>{categoryLabel}</small>}
                <ChevronRight size={14} aria-hidden="true"/>
              </button>
            </li>)}</ul>
          </div>}
      <div key={tab} ref={settingsContent} hidden={searchingSettings} className={`settings-content${tab === 'skills' ? ' is-skills' : tab === 'subagents' ? ' is-subagents' : ''}`}
        onFocusCapture={revealFocusedTextField}>
      {tab === 'ssh' && sshBridge ? <SshSettings workspace={remote} bridge={sshBridge} language={data.preferences.language} target={sshSettingsTarget}/>
        : tab === 'model-routing' && bridge ? <ModelRoutingSettings bridge={bridge} language={data.preferences.language}
        favoriteModels={data.preferences.favoriteModels} onFavorite={changeModelFavorite}
        location={settingsLocation} onReady={setRouteReady} onProviders={() => selectSettingsTab('providers')}/>
        : tab === 'web-search' && bridge ? <WebSearchSettings bridge={bridge} language={data.preferences.language} onAccount={() => selectSettingsTab('account')}/>
        : tab === 'integrations' && bridge ? <IntegrationSettings bridge={bridge} status={githubStatus}
          key={settingsLocation?.anchor} initial={settingsLocation?.anchor === 'gitlab-accounts' ? 'gitlab' : 'github'}
          language={data.preferences.language} onChanged={async () => {
            setGitHubWorkbenchVersion(value => value + 1);
            await refreshGitHubStatus();
          }}/>
        : tab === 'git' && bridge ? <GitPreferencesSettings language={data.preferences.language} value={data.preferences.git}
          projects={data.preferences.workspaces.map(path => ({ id: workspaceKey(path), name: workspaceTitle(path) }))}
          save={async (project, templates) => {
            const path = project === null ? null : data.preferences.workspaces.find(item => workspaceKey(item) === project);
            if (path === undefined) throw new Error('Project is no longer registered');
            const preferences = await bridge.saveGitTemplates(path, templates);
            setData(current => ({ ...current, preferences }));
          }}/>
        : tab === 'hooks' && bridge && !isMini ? <HooksSettings bridge={bridge} language={data.preferences.language}/>
        : tab === 'subagents' && bridge ? <SubagentDefinitionsSettings bridge={bridge} language={data.preferences.language} models={data.models}
          favoriteModels={data.preferences.favoriteModels} onFavorite={changeModelFavorite}
          currentSession={!navigationTarget && !loading && !data.draftId && data.status === 'connected' && data.runtimeId && data.state?.sessionId
            ? { runtimeId: data.runtimeId, sessionId: data.state.sessionId, name: data.state.sessionName,
              model: data.modelSelection || data.state.modelAvailabilityIssue ? undefined : data.state.model } : undefined}/>
        : tab === 'browser' && bridge && !isMini ? <BrowserSettings bridge={bridge} language={data.preferences.language} onOpen={sshOpen ? undefined : openBrowserProfile}/>
        : tab === 'memory' && bridge && !isMini ? <ProjectMemorySettings bridge={bridge} language={data.preferences.language}
          location={settingsLocation} favoriteModels={data.preferences.favoriteModels} onFavorite={changeModelFavorite}
          key={JSON.stringify([data.runtimeId, data.state?.sessionId, data.draftId, data.statusAccount])} onReady={setRouteReady}/>
        : tab === 'instructions' ? <GlobalInstructionsSettings editor={globalInstructionsEditor} language={data.preferences.language}/> : tab === 'interface' ? <InterfaceSettings value={interfaceSettings} language={data.preferences.language} quickCommands={quick.visibility} onChange={interfaceSettings => setPreference({ interfaceSettings })}/> : tab === 'appearance' ? <>
        <ThemeSettings preferences={data.preferences} systemDark={systemDark} language={data.preferences.language} packs={data.themePacks}
          loadScene={bridge?.themeScene} loadPoster={bridge?.themePoster} onChange={patch => void setPreference(patch)}/>
        {!isMini && bridge && <>
          <BackgroundStatus state={data.customBackground} language={data.preferences.language}
            pack={data.themePacks?.find(pack => pack.id === data.preferences.theme)}/>
          <CustomBackgroundSettings bridge={bridge} language={data.preferences.language} visible={!settingsClosing}
            themePack={data.themePacks?.find(pack => pack.id === data.preferences.theme)}/>
        </>}
        <AppearanceSettings value={data.preferences.appearance} language={data.preferences.language} onChange={appearance => void setPreference({ appearance })}/>
      </> : tab === 'archived' ? <ArchivedSessions sessions={archivedSessions} preferences={data.preferences}
        workerIndex={workerIndex} renderWorker={(row, close) => bridge &&
          <WorkerInspector binding={workerIndex.accountBinding} bridge={bridge} row={row}
            language={data.preferences.language} close={close}/>}
        runtimes={data.runtimes ?? []} activeId={data.state?.sessionId}
        onOpen={id => { closeSettings(); const session = data.sessions.find(session => session.id === id); if (session) void navigateSession(session); }}
        onRestore={id => run(() => updateArchive(id, true)).then(() => {})} onDelete={deleteArchived}/> : <>
      {settings && tab === 'mcp' && Object.keys(mcpFailures).length > 0 && <section className="mcp-failures" aria-label={t('本次窗口的 MCP 警告', 'MCP warnings in this window')}>
        <h3>{t('本次窗口的连接警告', 'Connection warnings')}</h3>
        {Object.entries(mcpFailures).map(([name, failure]) => <div className="resource-row" key={name}>
          <TriangleAlert size={17}/><div><strong>{name}</strong><small>{failure.message}</small>{failure.count > 1 && <small>{t(`出现 ${failure.count} 次`, `Occurred ${failure.count} times`)}</small>}</div>
        </div>)}
      </section>}
      {settings && tab === 'general' && <>
        {bridge && <LegacySubagentRoleSettings bridge={bridge} language={data.preferences.language} models={data.models}/>}
        <NotificationSettings preferences={data.preferences} onChange={setPreference}/>
        <h3>{t('会话', 'Sessions')}</h3>
        <label data-settings-anchor="session-order">{t('会话排序', 'Session order')}
          <DisclosureSelect aria-label={t('会话排序', 'Session order')} value={data.preferences.sessionSort ?? 'manual'} onChange={e => void setPreference({ sessionSort: e.target.value })}>
            <option value="manual">{t('固定顺序', 'Manual order')}</option>
            <option value="updated">{t('最新在前', 'Recently updated first')}</option>
          </DisclosureSelect>
        </label>
        <SessionTitleSetting preferences={data.preferences} providers={settings.providers ?? []}
          readRoutes={bridge?.modelServicesSettings} openRoutes={() => selectSettingsTab('model-routing', 'routing-title')} onChange={async patch => {
          const preferences = await bridge!.preferences(patch);
          setData(current => ({ ...current, preferences }));
        }}/>
        {runtimeExecution && <RuntimeExecutionSetting state={runtimeExecution} phase={runtimeExecutionSave.phase}
          language={data.preferences.language} onSave={saveRuntimeExecution}/>}
      </>}
      {tab === 'import' && bridge ? <MigrationSettings bridge={bridge} language={data.preferences.language}
        onOpen={async id => { const session = (await bridge.sessions()).find(item => item.id === id); if (!session) throw new Error('Imported session is unavailable'); finishSettingsClose(); await navigateSession(session); }}/>
      : tab === 'about' ? <AboutSettings bridge={bridge} state={appUpdate} preferences={data.preferences} onPreferences={setPreference}/>
      : tab === 'general' ? <>{bridge && <><CompactionSettings bridge={bridge} favoriteModels={data.preferences.favoriteModels} onFavorite={changeModelFavorite} language={data.preferences.language} models={data.models} model={data.state?.model}/><SpeechSettings bridge={bridge} language={data.preferences.language}/><NetworkSettings bridge={bridge} language={data.preferences.language} busy={anyBusy || busy}/></>}<h3>{t('语言', 'Language')}</h3><label data-settings-anchor="language">{t('语言', 'Language')}<DisclosureSelect aria-label={t('语言', 'Language')} value={data.preferences.language} onChange={e => void setPreference({ language: e.target.value })}><option value="zh">简体中文</option><option value="en">English</option></DisclosureSelect></label><h3>{t('诊断', 'Diagnostics')}</h3><button data-settings-anchor="diagnostics" onClick={() => void run(() => bridge!.diagnostics())}><Download size={15}/>{t('导出脱敏诊断', 'Export diagnostics')}</button></> : !settings ? <p>{t('加载中…', 'Loading…')}</p> : tab === 'providers' ? <ProviderSettings language={data.preferences.language} providers={settings.providers ?? []} pending={data.providerSettingsPending}
        runtimeV030={settings.runtimeV030} applyFailed={data.providerApplyFailed} providerUpdate={data.providerUpdate} currentRuntimeId={data.runtimeId}
        onRestartSession={async () => { const next = await bridge!.restart(data.runtimeId); if (next) installSnapshot(next); }}
        onRetryApply={async () => { const next = await bridge!.retryProviderSettings(); installSnapshot(next); }}
        onDiscover={(provider, key) => bridge!.discoverProviderModels(provider, key)}
        onTest={(provider, modelId, key) => bridge!.testProvider(provider, modelId, key)}
        onCancelTest={() => bridge!.cancelProviderTest()}
        onCopyDiagnostic={text => bridge!.copyText(text)}
        activeModel={data.state?.model}
        onSave={async (provider, key) => { installSnapshot(await bridge!.saveProvider(provider, key)); const next = await bridge!.settings(); setSettings(next); return next.providers ?? []; }}
        onDelete={async id => { installSnapshot(await bridge!.deleteProvider(id)); const next = await bridge!.settings(); setSettings(next); return next.providers ?? []; }}/>
      : tab === 'account' ? <><AccountSettings settings={settings} profile={loginProfile} onProfile={chooseLoginProfile} apiKey={key} onKey={editLoginKey} loggingIn={loggingIn} busy={loggingOut} language={data.preferences.language} onLogin={() => changeOfficialAccount('login')} onCancel={() => void run(() => bridge!.cancelLogin())} onLogout={() => changeOfficialAccount('logout')} onSavedChannel={changeOfficialAccount}
        remoteFeedback={accountRemoteFeedback} onOpenRemote={() => openRemote()}
        allowance={<><AccountAllowancePanel bridge={bridge!} account={settings.account} language={data.preferences.language} active={!settingsClosing}/>
          <EstimateRules key={`${settings.account.profile}:${settings.account.userId ?? ''}`} bridge={bridge!} account={settings.account}
            language={data.preferences.language} disabled={loggingIn || anyBusy} onChanged={async () => { await applySnapshot(() => bridge!.snapshot()); }}/></>}/>
          <button data-settings-anchor="usage" onClick={openUsage}><BarChart3 size={15}/>{t('用量统计', 'Usage overview')}</button></>
      : tab === 'skills' ? <SkillsSettings bridge={bridge!} language={data.preferences.language}
        busy={anyBusy || busy} runtimeId={data.runtimeId} revision={capabilityRevision}
        target={capabilityTarget?.page === 'skills' ? capabilityTarget : undefined} commands={commands}
        onRestart={restartCapabilitySession}/>
      : (tab === 'plugins' || tab === 'mcp') ? <CapabilitySettings
        key={`${tab}:${capabilityRevision}`} page={tab} bridge={bridge!} language={data.preferences.language}
        busy={anyBusy || busy} runtimeId={data.runtimeId} settings={settings} target={capabilityTarget?.page === tab ? capabilityTarget : undefined}
        onEditMcp={name => {
          mcpEditRequestRevision.current++;
          const config = name ? settings.mcp[name] : undefined;
          setMcpEdit({ name: name ?? '', original: name, config: config ?? { command: '', args: [], enabled: true },
            args: JSON.stringify(config?.args ?? []), secrets: '{}' });
        }}
        onChanged={async () => { setSettings(await bridge!.settings()); }}
        onRestart={restartCapabilitySession}/> : null}
      </>}
    </div></div></section></div>}
    {mcpEdit && <div className="modal-backdrop higher">
      <section className="small-dialog form-text-focus" role="dialog" aria-modal="true" aria-label="MCP"
        onFocusCapture={revealFocusedTextField}>
        <header><h2>MCP server</h2><IconButton title="Close" onClick={closeMcpEdit}><X size={18}/></IconButton></header>
        <label>{t('名称', 'Name')}<input value={mcpEdit.name} disabled={Boolean(mcpEdit.original)} onChange={e => setMcpEdit({ ...mcpEdit, name: e.target.value })}/></label>
        <label>{t('传输', 'Transport')}<DisclosureSelect value={mcpEdit.config.url !== undefined ? 'http' : 'stdio'} onChange={e => setMcpEdit({ ...mcpEdit, config: e.target.value === 'http' ? { url: '', enabled: true } : { command: '', args: [], enabled: true } })}>
          <option value="stdio">stdio</option><option value="http">HTTP</option>
        </DisclosureSelect></label>
        {mcpEdit.config.url !== undefined ? <label>URL<input value={mcpEdit.config.url} onChange={e => setMcpEdit({ ...mcpEdit, config: { ...mcpEdit.config, url: e.target.value } })}/></label> : <>
          <label>{t('可执行文件', 'Executable')}<input value={mcpEdit.config.command ?? ''} onChange={e => setMcpEdit({ ...mcpEdit, config: { ...mcpEdit.config, command: e.target.value } })}/></label>
          <label>{t('参数（JSON 数组）', 'Arguments (JSON array)')}<textarea value={mcpEdit.args} onChange={e => setMcpEdit({ ...mcpEdit, args: e.target.value })}/></label>
        </>}
        <label>{t('新增或替换环境变量（JSON）', 'Add or replace environment variables (JSON)')}<textarea value={mcpEdit.secrets} onChange={e => setMcpEdit({ ...mcpEdit, secrets: e.target.value })}/></label>
        <label className="checkbox"><input type="checkbox" role="switch" checked={mcpEdit.config.enabled !== false} onChange={e => setMcpEdit({ ...mcpEdit, config: { ...mcpEdit.config, enabled: e.target.checked } })}/>{t('启用', 'Enabled')}</label>
        <button className="primary" onClick={() => void saveMcp()}>{t('保存', 'Save')}</button>
      </section>
    </div>}
    {renaming && <div className="modal-backdrop higher">
      <form className="small-dialog form-text-focus" role="dialog" aria-modal="true" aria-labelledby="rename-title"
        onKeyDown={event => {
          if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault(); event.stopPropagation(); closeRename();
        }}
        onSubmit={event => { event.preventDefault(); void saveRename(); }}>
        <h2 id="rename-title">{renameTarget?.type === 'workspace' ? t('重命名项目', 'Rename project') : t('重命名会话', 'Rename session')}</h2>
        <input autoFocus aria-labelledby="rename-title" value={name} readOnly={renameSaving}
          maxLength={renameTarget?.type === 'workspace' ? 100 : 200} onChange={event => setName(event.target.value)}/>
        {renameError && <p className="muted" role="alert">{renameError}</p>}
        <div className="button-row">
          <button type="button" disabled={renameSaving} onClick={closeRename}>{t('取消', 'Cancel')}</button>
          <button type="submit" className="primary" disabled={!name.trim() || renameSaving || loading}>{t('确认', 'Confirm')}</button>
        </div>
      </form>
    </div>}
    {!sshOpen && !renaming && requests[0] && approvalOpen && !permissionApproval && !reviewPlan && !planFeedback && !reviewQuestion && <div className="modal-backdrop higher"><section className={`small-dialog${requests[0].method === 'select' ? ' extension-select-dialog' : ''}`} role="dialog" aria-modal="true" aria-label={accessRisk?.title ?? requests[0].title ?? 'Approval'}><h2>{accessRisk?.title ?? requests[0].title}</h2>{accessRisk ? <p className="full-access-risk-message"><ShieldAlert size={20}/>{accessRisk.message}</p> : requests[0].message && <p className={requests[0].messageStyle === 'preformatted' || requests[0].message.includes('\n') ? 'request-message' : undefined}>{requests[0].messageStyle === 'preformatted' ? requests[0].message : requests[0].message.split('\n').filter(line => !/^Call: \S+$/.test(line)).join('\n')}</p>}{requests[0].method === 'select' ? <ExtensionSelectOptions options={requests[0].options ?? []} labels={accessRisk?.labels}
      requestId={requests[0].id} language={data.preferences.language} onSelect={value => void respond({ value })}/>
      : requests[0].method !== 'confirm' ? <textarea autoFocus placeholder={requests[0].placeholder} value={answer} onChange={e => setAnswer(e.target.value)}/> : null}<div className="button-row">{!accessRisk && <button onClick={() => setApprovalOpen(false)}>{t('稍后处理', 'Review later')}</button>}{!accessRisk && <button onClick={() => void respond({ cancelled: true })}>{t('取消', 'Cancel')}</button>}{requests[0].method !== 'select' && <button className="primary" onClick={() => void respond(requests[0].method === 'confirm' ? { confirmed: true } : { value: answer })}>{t('确认', 'Confirm')}</button>}</div></section></div>}
  </div></FileOpeningContext.Provider></SessionReferenceTitles.Provider></CommandCatalog.Provider></CommandContextUsage.Provider>;
}
class RenderBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { window.dispatchEvent(new Event('desktop-shell-ready')); }
  render() {
    if (this.state.failed) return <><WindowBar language="zh" sidebarVisible={false} toggleSidebar={() => {}} menus={[]}/><div className="empty-state" role="alert"><h1>界面暂时无法显示 / Display error</h1><p>重新加载界面不会重新发送任务。 / Reloading does not resend your task.</p><button onClick={() => location.reload()}>重新加载 / Reload</button></div></>;
    return this.props.children;
  }
}
createRoot(document.getElementById('root')!).render(<RenderBoundary>{bridge?.surface === 'plugin' ? <PluginWindowApp/> : <Bootstrap/>}</RenderBoundary>);
