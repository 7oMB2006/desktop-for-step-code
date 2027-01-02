import { normalizedWorkspaceKey } from '../src/workspace-key';
import { WorkspaceDirectoryError } from '../src/workspace-directory-error';
import { statusAccount } from './status-account';
import { statusBuild } from './session-status';
import { defaultFeedbackPath, feedbackDirectory, FeedbackPreview, feedbackReport, feedbackTurnKeys, listFeedbackTurns, prepareFeedbackDirectory } from './feedback-export';
import { bundledStepCode, isDedicatedRuntimeCandidate, isWindowsRuntimeRelease } from './app-build-info';
import { app, BrowserWindow, WebContentsView, dialog, ipcMain, shell, session, net, clipboard, ClipboardItem, nativeImage, nativeTheme, Menu, Notification, safeStorage } from 'electron';
import { join, resolve, extname, basename, dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { LocalPluginWatch, localPluginDirectory } from './local-plugin-watch';
import { storageLocations } from '../src/device-storage';
import { appendFile, mkdir, readFile, writeFile, rename, realpath, rmdir, stat } from 'node:fs/promises';
import { freemem, homedir, hostname } from 'node:os';
import { acceptanceContract, desktopAcceptanceMode } from './acceptance-mode.mjs';
import { installBackgroundDesktopGuards } from './background-desktop';
import { setTimeout as delay } from 'node:timers/promises';
import { RpcProcess, isolatedEnvironment } from './runtime';
import { matchesResidentAsset, residentCandidateProof, RuntimeExecutionPreference } from './resident-daily-runtime';
import { residentPreviewProfile } from './resident-preview-profile';
import { ResidentRuntime } from './resident-runtime';
import { SessionImports, importedProjectDirectory, localSkillRoots } from './session-import';
import { hasLocalSkills } from '../src/skill-migration';
import { BackgroundCommandsRunningError, BackgroundCommandStateError, SessionRuntimes, firstUserText, hookToolCategory, taskOutcome,
  runtimeUpdateTarget, type DesktopHookRuntimeEvent, type RuntimeRestartApproval, type SessionRuntime } from './session-runtimes';
import { SessionTitles } from './session-title';
import { titleModelIdentity, titleModelProviders } from '../src/session-title-model';
import { GlobalInstructionsStore } from './global-instructions';
import { InstructionModules } from './instruction-modules';
import { inspectProjectInstructions, projectInstructionsMessage } from './project-instructions';
import { isProjectInstructionsCommand, projectInstructionsInput } from '../src/project-instructions';
import { hasBackgroundWork } from './background-work';
import { RuntimeTasks, runtimeBlockers } from './runtime-tasks';
import { analyzeProviderImpact, isAdditiveModelCatalog, needIdleBeforeProviderSave } from './provider-impact';
import type { ProviderUpdate, RuntimeBlocker } from '../src/runtime-tasks';
import { BtwRequests } from './btw';
import { BtwUsageLedger } from './btw-usage';
import { questionnaire, serializeAnswers } from '../src/questionnaire';
import { LaunchControls } from './launch-controls';
import { draftLaunchChanges, emptyLaunch, type LaunchState } from '../src/launch-state';
import { reserveReview, reviewPayload } from './completion-review';
import { reviewActive } from '../src/completion-review';
import { isChildSession } from './session-visibility';
import { SessionNavigation } from './session-navigation';
import { ComposerStore, parseComposerOwner } from './composer-store';
import { UndoDrafts } from './undo-draft';
import { ColdSubmissions } from './cold-submission';
import { readSessionSelection } from './session-selection-preview';
import { quotePrompt, MAX_PROMPT_LENGTH } from '../src/chat-quotes';
import { startupBlocked, startupWaiting } from '../src/runtime-startup';
import { PastedTextAttachments } from './pasted-text-attachments';
import { MiniChatWindow } from './mini-chat-window';
import { PluginWindows } from './plugin-windows';
import { PluginConnections } from './plugin-connection';
import { registerGitHubIpc } from './github-ipc';
import { registerGitLabIpc } from './gitlab-ipc';
import { resolveGitHubScope } from './github-scope';
import { pluginWindowMethodAllowed } from './plugin-window-policy';
import { parseWindowPresentation } from './window-presentation';
import { composerKey, type ComposerOwner, type WindowPresentation } from '../src/window-conversation';
import { sessionTranscript } from './session-transcript';
import { SessionCollaboration } from './session-collaboration';
import { SessionAudio } from './session-audio';
import { StepAudio } from './step-audio';
import { RealtimeVoice } from './realtime-voice';
import { MemoryScopes, appliedMemoryOwner } from './memory-scopes';
import { ProjectMemory } from './project-memory';
import { ProjectMemoryStore } from './project-memory-store';
import { saveWebSearch, webSearchSettings } from './web-search-config';
import { modelServicesSettings, memoryCredentialMatches, memoryLearningRoute, memoryModels, routingEditorSettings, predictionScope, purposeRoute, saveModelServices, sharedStepAccount, sharedStepRoute, suggestionFlags,
  type DecisionOutcome } from './model-services';
import { ReplyCache } from './reply-cache';
import { textBindingChanges, textChoices } from './plugin-text-resources';
import { promptSuggestion, ReplyPredictions, suggestionTurn, type PredictionOutcome, type PredictionUsage } from './prompt-suggestions';
import { MODEL_SERVICES_FIELD, textOptionLabel } from '../src/model-services';
import { createWebSearch, nativeStepSearch } from './web-search-service';
import { PluginHostLauncher } from './plugin-host-launcher';
import { PluginPermissions } from './plugin-permissions';
import { permissionPanel } from './plugin-permission-panel';
import { webuiStorage } from './plugin-webui-storage';
import { bindingProjection, bindingProposal } from './plugin-binding-projection';
import { CAPABILITIES, HostClientError } from '../../examples/plugins/host-client/protocol.mjs';
import { StepPluginHostProvider } from './plugin-host-step';
import { PLUGIN_HOST_ACCOUNT_FIELD, pluginHostAccount, withPluginHostAccount } from './plugin-host-account';
import { WorkerHost } from './worker-host';
import { WorkerSessions } from './worker-session';
import { SpeechService, SPEECH_FIELD, speechSettings, saveSpeech, acknowledgeSpeech } from './speech';
import { isProjectTrustInput, trustProject } from './project-trust';
import { HookProjects, nextHookWorkspaceGenerations, restoreHookWorkspaceGenerations,
  type HookWorkspaceGenerationChange, type HookWorkspaceGenerations } from './hook-projects';
import { HooksService } from './hooks-service';
import { DesktopHookBridge } from './desktop-hook-bridge';
import { HookRuntimeService } from './hook-runtime-service';
import { HookRunners } from './hook-runner';
import { hookFail, hookHash, inspectHookExecutable, parseHookResourceDraft, type HookResource } from './hook-runtime-actions';
import type { RuntimeScopeRow } from './hook-runtime-store';
import { hookObject } from './hook-runtime-schema.mjs';
import { TaskWorkspaces, type TaskWorkspace } from './task-workspaces';
import { TaskHookWorkspaces } from './task-hook-workspaces';
import { CronManagement, cronJobs, cronScheduling, type CronRuntimeJob, type SavedCronJobs } from './cron-management';
import { hasScheduledCron, pendingCronJob } from './cron-state';
import { CronBindings } from './cron-bindings';
import { CronRecovery, assertCronRecoveryAccount, assertOwnedRecoveryJobs, assertRecoveryJobs, assertRecoveryQueues,
  inspectOwnedCronJobs, resumeCronHost, type CronRecoveryPlan } from './cron-recovery';
import { CronAutoRecovery } from './cron-auto-recovery';
import { CronSessionWake, CronWakeLaunches, cronWakeFingerprint, cronWakeLeadMs, matchesCronWake, nextCronWake } from './cron-session-wake';
import { CronHistory } from './cron-history';
import { PendingMessages, promptNeedsQueue } from './pending-messages';
import { normalizeAppearance } from '../src/appearance';
import { normalizePanelPreferences, panelPreferencePatch } from '../src/panel-preferences';
import { normalizeRightRailLayout, validateRightRailLayout } from '../src/right-rail-preferences';
import { normalizeInterfaceSettings, validateInterfaceSettings } from '../src/interface-presets';
import { normalizeAccent, normalizeTheme, resolveTheme, themePreferencePatch, registerPluginThemes } from '../src/theme';
import { ThemePacks } from './theme-packs';
import { CustomBackgroundStore } from './custom-background';
import { validateBackgroundPatch, type CustomBackgroundState } from '../src/custom-background';
import { resolveThemeBackground, themeBrightnessPatch } from '../src/theme-packs';
import { backgroundIntent, backgroundPermission, backgroundScheme, PluginBackground, recoverBackgroundSnapshots, snapshotBackground,
  type BackgroundSource } from './plugin-background';
import { ConversationTiming } from './conversation-timing';
import { defaultModelThinkingLevel, ModelSelections, modelThinkingLevels } from './model-selection';
import { subagentModelCatalog, subagentModelLevels } from '../src/subagent-role-models';
import { defaultModelPreference, modelPreference, preferredModel, restoreSelectedModel, savedSessionModel, unavailableModel } from './model-preference';
import { changeFavoriteModel, modelKey, normalizeFavoriteModels } from '../src/model-favorites';
import { isStepPreview } from '../src/step-host-catalog';
import { AuthVault } from './auth-vault';
import { AccountVault, accountRefresh, type AccountWrite } from './account-session';
import { RemoteStore } from './remote-store';
import { SshWorkspaceClient, stepLoginUrl } from './ssh-client';
import { uploadSshAttachments } from './ssh-attachments';
import { readSshCandidates } from './ssh-hosts';
import { AccountAllowanceService } from './account-allowance';
import { StepPagePreparer } from './steppage-prepare';
import { CapabilityService } from './capability-service';
import { assertPluginUnused } from './plugin-ownership';
import { CapabilityGate } from './capability-gate';
import { PluginUpdateCoordinator } from './plugin-update-coordinator';
import { PluginReloadCoordinator } from './plugin-reload-coordinator';
import type { PluginRemovalRequest } from '../src/plugin-update';
import { diagnoseCapabilityMutation, type CapabilityPhaseMarker } from './capability-diagnostics';
import { capabilityFailureCode, capabilityFailureDetails } from './capability-failure.mjs';
import { UsageEstimates } from './usage-estimates';
import { providerInfos, providerModelNames, runtimeAuth, mergeRuntimeAuth, saveProviderAuth, deleteProviderAuth, projectProviders, discoverProviderModels, keylessEnvironment } from './custom-providers';
import { activeWorkerSources } from './worker-routes';
import { SubagentRoleStore } from './subagent-role-store';
import { DesktopNetwork, validateNetwork } from './network';
import { ModelCatalog } from './model-catalog';
import { friendlyModelName } from '../src/model-display-name';
import { testProvider } from './provider-diagnostic';
let providerTestController: AbortController | undefined;
import { installCrashLog } from './crash-log';
import { isPermissionPreset } from './permission-status';
import { TurnUndoStore } from './turn-undo';
import { repositoryDiff, repositoryFileDiff } from './repository-diff';
import { repositoryStatusForWorkbench, untrackedChildren } from './repository-status';
import { GitWorkbenchService } from './git-workbench';
import { gitHistory, gitHistoryCommit } from './git-history';
import { readGitGuidance } from './git-guidance';
import { normalizeGitPreferences, parseGitTemplates } from '../src/git-preferences';
import { sessionGitTemplates } from './git-template-tool';
import { sessionSummary } from './session-summary';
import { submittedInputContent } from '../src/template-input';
import { clmSnapshot } from './clm';
import { BackgroundAgents } from './background-agents';
import { RemoteManager, parseRemoteAction } from './remote-manager';
import { pauseRemoteForAccountChange } from './account-remote';
import { WebRemoteCertificateStore } from './web-remote-certificate';
import { WebRemoteServer } from './web-remote-server';
import { webDirectory } from './web-remote-scope';
import { webRemoteNetworks } from './web-remote-network';
import { readWebRemoteTLSFile, webRemoteAssets } from './web-remote-tls';
import { webRemoteDecision } from './web-remote-decisions';
import { assertRemoteCronStorage, remoteCronRevision, schedulePermission, type RemoteCronOverview } from './web-remote-schedules';
import type { RemoteScheduleWrite } from '../src/web-remote-project-tools';
import type { CronHost, CronTask } from '../src/contracts';
import { mobileLaunch, mobileModelChoice, mobileModelSelection, mobilePrompt } from './web-remote-compose';
import type { MobilePermissionInteraction } from './web-remote-permission';
import { webTaskAgentActivity, webTasks } from './web-remote-inspector';
import { parseWebRemoteAction, type WebRemoteMobileCompose, type WebRemotePermissionResult, type WebRemoteSendStatus } from '../src/web-remote';
import type { RemoteNavigationWait, RemotePreparationSource } from '../src/remote-navigation';
import { ExternalConnectorTasks } from './external-connector-tasks';
import { ConnectorJsonStore, ExternalConnectorGateway } from './external-connector-gateway';
import { PluginConfirmations } from './plugin-confirmations';
import { externalSessionCommandAllowed, parseExternalConnectorAction } from './external-connector-policy';
import { receiveRemoteImages, sendRemoteImage } from './remote-images';
import { hydrateWorkflowHistory, WorkflowBindings } from './workflow-history';
import { readWorkflowCatalog } from './workflow-catalog';
import { workflowsFromMessages, workflowIsActive } from '../src/workflow-state';
import { TerminalSessions } from './terminal-sessions';
import { BrowserTabs, type BrowserHandoff } from './browser-tabs';
import { sshBrowserKey } from '../src/ssh-workspace';
import { PluginFrontends, registerPluginFrontendScheme } from './plugin-frontends';
import { FrontendFailure, PluginFrontendBroker, type FrontendBinding } from './plugin-frontend-broker';
import { activityState, pluginActivity } from './plugin-activity';
import { PluginFrontendIpc, type FrontendAttachment } from './plugin-frontend-ipc';
import { frontendAccountOperation } from './plugin-frontend-account';
import { frontendFields, frontendRecord, frontendResult, PluginFrontendAgent } from './plugin-frontend-agent';
import { PluginFrontendArtifacts } from './plugin-frontend-artifacts';
import { localFrontendPermission, type FrontendCapabilities } from '../src/plugin-frontend-capabilities.mjs';
import { PluginSidebarDock } from './plugin-sidebar-dock';
import type { PluginFrontendAction } from '../src/capabilities';
import { SiteService, siteId, withSiteMcp } from './site-service';
import { SitePreview } from './site-preview';
import { publicBrowserEndpoint } from './public-browser-proxy';
import { browserProfile, partitions, profileSite } from './browser-profiles';
import { autoApprovePublicSite, browserAutomationTarget, previewControl, previewTurnEnded } from './browser-policy';
import { previewInput, previewRequest } from './playwright-preview';
import { linkPreview } from './link-preview';
import { artifactFile } from './artifact-files';
import { FilePreviews, fileMode, canOpenExternally, inlineFileExtensions, readPreview } from './file-previews';
import { MAX_FILE_PREVIEW_TABS, previewZoomAction } from '../src/file-preview-interaction';
import { readConversationImage } from './conversation-images';
import { readSessionImage, selectedImage } from './session-image-read';
import { exportableDiagramSvg } from '../src/passive-svg';
import { LocalPagePreview } from './local-page-preview';
import { associationRequest, fileApplications, macApplicationPath } from './file-applications';
import { AppUpdates, updatePreferences } from './app-updates';
import { UpdateInstaller, InstallerFailure } from './update-installer';
import { MacUpdateDriver, macUpdateVersion, acknowledgeMacUpdate } from './macos-update-driver';
import { NativeUpdateDriver } from './native-update-driver';
import { cleanInstalledUpdate } from './update-cache';
import { DeviceStorage } from './device-storage';
import { DesktopTray } from './desktop-tray';
import { DesktopNotifications } from './desktop-notifications';
import { TaskbarBadge, completionBadgeText } from './taskbar-badge';
import { notificationPreferences, notificationPreferencePatch } from '../src/notification-preferences';
import { resolveThemeMaterial } from '../src/theme-material';
import { QuitReview, quitReasons, needsQuitReview } from './quit-review';
import { quitConfirmation } from '../src/quit-confirmation';
import { StartupWindow } from './startup-window';
import type { StartupFailure } from '../src/startup-recovery-contract';
import { startupPluginUpdateRecoveryNotice } from '../src/startup-recovery-copy';
import { FirstRun } from './first-run';
import type { FileTarget, FileDestination, FileOpenResult, FileOpeningOptions } from '../src/contracts';
import type { BrowserAction, DraftWorkspaceChoices, DraftWorkspaceTarget } from '../src/contracts';
import { conversationEntries } from '../src/conversation-presentation';
import { turnChanges } from '../src/turn-changes';
import type { DraftModelUpdate, Message, Model, PermissionPreset, Preferences, ProjectTaskWorktree, RuntimeSummary, Session, SessionReadingResult, SessionSelectionPreview, Snapshot } from '../src/contracts';
import { SessionHistoryReaders, historyProcessRunner } from './session-history-readers';
import { assertReadingBudget, readingTail } from './session-reading-budget';
import { validateSidebarPreferences } from '../src/sidebar-order';
import { canonicalizeWorkspaceAliases, forgetSessionWorkspace, migrateWorkspaceIdentity, relocatedWorkspace, relocateWorkspace,
  removeWorkspace, moveSessionToWorkspace, registeredWorkspace, sessionProject, acknowledgeMove, needsMoveApproval } from './workspace-management';
import { MAX_PROJECT_SOURCE_FOLDERS, projectSourceFolders } from '../src/project-source-folders';
import { foldersOutsideCwd, isAvailableSourceFolder, otherProjectUsesPrimary, sourceFolderOnDisk, sourceFoldersInput } from './project-source-folders';
import { archivedDeletionTargets, deleteManagedSessionFile, managedSessionFile } from './session-deletion';
import { prepareSessionMove, recoverSessionMove } from './session-move-files';
import { QuickCommandStore } from './quick-commands';
import { allSessionLabels, changeSessionLabel, EMPTY_SESSION_LABELS, forgetSessionLabels, isSshLabelTarget, normalizeSessionLabels } from '../src/session-labels';
import { parseFulltextQuery, projectFulltextResult } from './session-search';
import { decodeImageUrl, imageFileName, fileReferenceMessage, imageMime, MAX_ATTACHMENTS, MAX_FILE_BYTES, MAX_IMAGE_BYTES, MAX_IMAGES } from './attachment-utils';
import { imageBatchTooLarge, MAX_CLIPBOARD_TEXT_LENGTH } from '../src/attachment-limits';
import { attachmentPresentation } from '../src/attachment-references';
import { isUserMessage } from '../src/user-message';
import { visibleInputBlocks } from '../src/ultracode-input';
import { SessionAttachmentExports } from './session-attachment-exports';
import { NativeStepProfile, nativeStepProfileVariable } from './native-step-extension';
import { NativeStepMarket } from './native-step-market';
import type { NativeStepMarketAction } from '../src/native-step-market';

const runtimeRoot = app.isPackaged ? join(process.resourcesPath, 'runtime') : resolve('runtime');
const packageMetadata = app.isPackaged ? JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')) : {};
const packagedResidentPreview = packageMetadata.dfscResidentPreview === true;
const taskPreview = packageMetadata.dfscTaskPreview === true;
const sshPreview = packageMetadata.dfscSshPreview === true;
const refuseResidentPackage = (message: string): never => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};
// An explicit resident request must not fall back to a dedicated writer.
if (process.platform === 'darwin' && (packagedResidentPreview || process.env.DFSC_RESIDENT_EXECUTOR === '1'))
  refuseResidentPackage('Darwin resident execution refused: native writer retirement is unconfirmed');

const acceptanceMode = (() => {
  try { return desktopAcceptanceMode(process.env, hostname()); }
  catch (error) { return refuseResidentPackage((error as Error).message); }
})();
const backgroundAcceptance = acceptanceMode === 'background';
const legacyNoFocus = (acceptanceMode === 'isolated-ci' || acceptanceMode === 'foreground')
  && process.env.DESKTOP_TEST_NO_FOCUS === '1';
const noAcceptanceFocus = backgroundAcceptance || legacyNoFocus;
const traceFixtureQuit = noAcceptanceFocus && process.env.CI_DFSC_QUIT_TRACE === '1';
if (backgroundAcceptance) {
  installBackgroundDesktopGuards();
  if (process.platform === 'darwin') app.once('will-finish-launching', () => app.setActivationPolicy('prohibited'));
}

app.setName('Desktop for Step Code');
registerPluginFrontendScheme(...[backgroundScheme, 'dfsc-media'].map(scheme => ({
  scheme, privileges: { standard: true, secure: true, stream: true },
})));
if (process.platform === 'darwin') Menu.setApplicationMenu(Menu.buildFromTemplate([
  { role: 'appMenu' }, { role: 'editMenu' },
  { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
    { type: 'separator' }, { role: 'togglefullscreen' }] },
  { role: 'windowMenu' },
]));
const runtimeSetup = (() => {
  try {
    const bytes = readFileSync(join(runtimeRoot, 'manifest.json'));
    const manifest = JSON.parse(bytes.toString('utf8'));
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)
      || manifest.patches !== undefined && !Array.isArray(manifest.patches)) throw new Error('Invalid Step Code runtime manifest');
    return { manifest, sha256: createHash('sha256').update(bytes).digest('hex') };
  } catch (error) { return { error }; }
})();
const residentPatch = runtimeSetup.manifest?.patches?.includes('desktop-resident-executor-v1') === true;
const runtimeV030 = runtimeSetup.manifest?.commit === 'ed1d6c0a8b6323ec6b0053acafe8b02e1b7e7239';
const evaluationHash = packageMetadata.dfscRuntimeEvaluation;
declare const DFSC_WINDOWS_RELEASE_BASELINE: string;
declare const DFSC_WINDOWS_SOURCE_PROOF: { baseline: string; manifestSha256: string; entrySha256: string; devUrl?: string };
const dedicatedCandidate = packageMetadata.dfscRuntimeCandidate !== undefined;
const sourceRelease = !app.isPackaged && typeof DFSC_WINDOWS_SOURCE_PROOF !== 'undefined';
const releaseBound = sourceRelease || packageMetadata.dfscRuntimeRelease !== undefined;
const runtimeProof = sourceRelease ? DFSC_WINDOWS_SOURCE_PROOF
  : releaseBound ? packageMetadata.dfscRuntimeRelease : packageMetadata.dfscRuntimeCandidate;
const releaseRehearsal = releaseBound && runtimeProof?.rehearsal === true;
const developmentSource = sourceRelease && DFSC_WINDOWS_SOURCE_PROOF.devUrl !== undefined;
if (sourceRelease && (releaseRehearsal || (developmentSource
  ? acceptanceMode !== 'gui' || process.env.DESKTOP_TEST_USER_DATA !== undefined
    || !/^http:\/\/127\.0\.0\.1:\d+\/$/.test(DFSC_WINDOWS_SOURCE_PROOF.devUrl!)
    || process.env.DESKTOP_DEV_URL !== DFSC_WINDOWS_SOURCE_PROOF.devUrl
  : process.env.DESKTOP_DEV_URL !== undefined || !backgroundAcceptance && acceptanceMode !== 'isolated-ci')))
  refuseResidentPackage('Source runtime release requires the matching development server or isolated Windows acceptance');
// The older public-image carrier uses patchedTree and its own preview metadata.
if (evaluationHash === undefined && !dedicatedCandidate && !releaseBound && (runtimeSetup.manifest?.tree !== undefined
    || runtimeSetup.manifest?.evaluationOnly === true && !runtimeSetup.manifest.patchedTree && !taskPreview))
  refuseResidentPackage('Runtime evaluation is missing its package binding');
if (releaseBound || dedicatedCandidate || runtimeSetup.manifest?.runtimeCandidate !== undefined
    || runtimeSetup.manifest?.runtimeRelease !== undefined || runtimeSetup.manifest?.releaseRehearsal !== undefined) {
  const staged = runtimeSetup.manifest;
  // Packaging a rehearsal cannot promote it: the installed route also requires a matching build-time default.
  const admitted = releaseBound
    ? !dedicatedCandidate && isWindowsRuntimeRelease(staged) && runtimeProof?.baseline === staged.runtimeRelease
      && (releaseRehearsal ? backgroundAcceptance && staged.releaseRehearsal === true
        : runtimeProof.rehearsal === undefined && staged.releaseRehearsal === undefined
          && typeof DFSC_WINDOWS_RELEASE_BASELINE !== 'undefined' && DFSC_WINDOWS_RELEASE_BASELINE === staged.runtimeRelease)
    : backgroundAcceptance && isDedicatedRuntimeCandidate(staged);
  if (!admitted || process.platform !== 'win32' || process.arch !== 'x64'
      || packagedResidentPreview || taskPreview || (residentPatch && !releaseBound) || process.env.DFSC_RESIDENT_EXECUTOR === '1'
      || evaluationHash !== undefined || packageMetadata.dfscResidentCandidate !== undefined
      || staged.platform !== 'win32' || staged.arch !== 'x64'
      || !runtimeProof || runtimeProof.manifestSha256 !== runtimeSetup.sha256 || staged.entry !== 'step/dist/bundle/step.js'
      || !matchesResidentAsset(join(runtimeRoot, staged.entry), runtimeProof.entrySha256)
      || !matchesResidentAsset(join(runtimeRoot, 'node/node.exe'), staged.nodeSha256)
      || !matchesResidentAsset(join(runtimeRoot, 'windows-resident-job.exe'), staged.windowsResidentJobSha256)
      || !matchesResidentAsset(join(runtimeRoot, 'windows-task-resources.exe'), staged.taskResourceHelperSha256))
    refuseResidentPackage(releaseBound ? 'Runtime release requires its matching Windows package'
      : 'Runtime candidate requires its matching dedicated Windows background package');
}
if (evaluationHash !== undefined && (!backgroundAcceptance || !packagedResidentPreview || taskPreview
    || process.platform !== 'win32' || process.arch !== 'x64' || !residentPatch
    || packageMetadata.dfscResidentCandidate !== undefined || runtimeSetup.manifest?.evaluationOnly !== true
    || evaluationHash !== runtimeSetup.sha256))
  refuseResidentPackage('Runtime evaluation requires its matching isolated Windows background package');
let moveRecoveryBlocked = false;
if (taskPreview && (!packagedResidentPreview || process.platform !== 'win32' || !residentPatch
    || runtimeSetup.manifest?.evaluationOnly !== true || !runtimeSetup.manifest.patches.includes('desktop-cli-task-jobs-v1')))
  refuseResidentPackage('The task preview requires its isolated Windows runtime');
const residentJobVerifier = join(runtimeRoot, 'windows-runtime-job.ps1');
declare const DFSC_NATIVE_JOB_HASH: string;
declare const DFSC_NATIVE_TERMINAL_HASH: string;
const terminalHostPath = app.isPackaged ? join(process.resourcesPath, 'terminal-runtime/host.cjs') : resolve('terminal-runtime/host.cjs');
function verifyNativeAssets() {
  if (!matchesResidentAsset(residentJobVerifier, DFSC_NATIVE_JOB_HASH)
    || !matchesResidentAsset(terminalHostPath, DFSC_NATIVE_TERMINAL_HASH)) throw new Error('worker:unconfirmed');
}
const residentDaily = (() => {
  try {
    const proof = residentCandidateProof(packageMetadata.dfscResidentCandidate, {
      platform: process.platform, arch: process.arch, overlay: residentPatch, preview: packagedResidentPreview,
      manifestSha256: runtimeSetup.sha256,
    });
    if (proof && (!matchesResidentAsset(join(runtimeRoot, runtimeSetup.manifest.entry), proof.entrySha256)
      || !matchesResidentAsset(residentJobVerifier, proof.windowsRuntimeJobSha256)))
      throw new Error('The resident daily package is missing verified runtime files');
    return Boolean(proof);
  } catch (error) { return refuseResidentPackage((error as Error).message); }
})();
const shippingResident = releaseBound && !releaseRehearsal && residentPatch;
const residentConfigurable = residentDaily || shippingResident;
const residentPreview = !residentConfigurable && !releaseBound && (packagedResidentPreview || residentPatch);
const residentRequested = process.platform === 'win32' && process.env.DFSC_RESIDENT_EXECUTOR === '1';
if (residentDaily && residentRequested)
  refuseResidentPackage('This package selects resident execution in Desktop Settings, not with DFSC_RESIDENT_EXECUTOR');
if (sshPreview && (process.platform !== 'win32' || residentDaily || residentPreview || residentRequested))
  refuseResidentPackage('The SSH preview requires a non-resident Windows runtime');
const requestedProfile = process.env.DESKTOP_TEST_USER_DATA;
const isolatedPreview = residentPreview || residentRequested || sshPreview || dedicatedCandidate || releaseRehearsal || sourceRelease
  || releaseBound && requestedProfile !== undefined;
const workerEndpoint = process.platform === 'win32' ? process.env.DFSC_WORKER_BACKGROUND : undefined;
delete process.env.DFSC_WORKER_BACKGROUND;
let workerOnly = workerEndpoint !== undefined;
let attachDesktop!: () => void;
const desktopRequested = new Promise<void>(resolve => { attachDesktop = resolve; });
let workerNetworkStarted = false;
const nativeStepProfile = (() => {
  const path = process.env[nativeStepProfileVariable];
  if (path === undefined) return;
  try {
    const profile = new NativeStepProfile(path);
    if (workerOnly || !app.isPackaged && !process.env.DESKTOP_DEV_URL && !backgroundAcceptance
      || requestedProfile !== undefined && (!backgroundAcceptance || realpathSync.native(requestedProfile) !== profile.desktop))
      throw new Error('Native Step extensions require their separate developer profile');
    profile.assertLauncher(process.ppid);
    return profile;
  } catch (error) { return refuseResidentPackage((error as Error).message); }
})();
const nativeStepSelection = nativeStepProfile?.status();
const nativeStepSession = nativeStepSelection?.enabled ? nativeStepSelection.sessionId : undefined;
const testUserData = (() => {
  if (!nativeStepProfile && !isolatedPreview && !(residentDaily && requestedProfile))
    return requestedProfile ? realpathSync.native(resolve(requestedProfile)) : undefined;
  try {
    const automatic = !nativeStepProfile && (taskPreview || developmentSource || sshPreview) && requestedProfile === undefined;
    const profile = automatic ? join(app.getPath('appData'),
      sshPreview ? 'DFSC SSH Preview Data' : developmentSource ? 'DFSC Windows Development Data' : 'DFSC Runtime Tasks Preview Data')
      : nativeStepProfile?.desktop ?? requestedProfile;
    if (automatic && profile && !existsSync(profile)) mkdirSync(profile);
    // Electron creates its default userData directory when queried. Check the
    // same protected path without creating it before applying the test override.
    return residentPreviewProfile(profile, [
      join(app.getPath('appData'), app.getName()), join(homedir(), '.stepcode'),
    ], { allowParentAlias: releaseBound && !releaseRehearsal && !developmentSource });
  } catch (error) { return refuseResidentPackage((error as Error).message); }
})();
if (testUserData) app.setPath('userData', testUserData);
const isolatedWindowsShell = process.platform === 'win32' && (nativeStepProfile || isolatedPreview || residentDaily && Boolean(testUserData));
app.setAppUserModelId(taskPreview ? 'community.stepcode.desktop.runtime-tasks-preview'
  : sshPreview ? 'community.stepcode.desktop.ssh-preview'
  : isolatedWindowsShell ? 'community.stepcode.desktop.resident-preview' : 'community.stepcode.desktop');
if (testUserData) Object.defineProperty(app, Symbol.for(acceptanceContract), { value: acceptanceMode });
const crashLog = installCrashLog();
if (!runtimeSetup.manifest || packagedResidentPreview && !residentPatch) {
  crashLog.setPhase('reading runtime manifest');
  throw runtimeSetup.error ?? new Error('The resident preview is missing its staged Step Code overlay');
}
const runtimeManifest = runtimeSetup.manifest;
const workflowBindings = new WorkflowBindings(join(app.getPath('userData'), 'workflow-bindings'));
const cronHistory = new CronHistory(join(app.getPath('userData'), 'cron-history'));
let cronHistoryFailed = false;
const failedCronHistoryProjects = new Set<string>();
const cronWakeLaunches = new CronWakeLaunches();
const cronWorkspaceKey = (workspace: string) => normalizedWorkspaceKey(workspace, process.platform);
const cronHistoryUnavailable = (workspace: string) =>
  sessionOwnedCron ? failedCronHistoryProjects.has(cronWorkspaceKey(workspace)) : cronHistoryFailed;
const conversationTiming = new ConversationTiming(join(app.getPath('userData'), 'conversation-timing'),
  error => { void crashLog.record('conversation-timing', error); });
const modelSelections = new ModelSelections(join(app.getPath('userData'), 'model-changes'),
  worker => publishModelSelection(worker), error => { void crashLog.record('model-changes', error); },
  worker => projectMemory.dispose(worker));
let window: BrowserWindow;
let sshBrowserOwner: string | undefined;
const sshWorkspace = new SshWorkspaceClient(join(app.getPath('userData'), 'ssh-workspace'), (id, reason) => {
  if (sshBrowserOwner?.startsWith(`ssh:${id}:`)) sshBrowserOwner = undefined;
  browser?.discardSsh(id);
  browser?.sync();
  if (window && !window.isDestroyed() && !window.webContents.isCrashed())
    window.webContents.send('desktop-ssh:disconnected', id, reason);
});
let startupWindow: StartupWindow | undefined;
let browser: BrowserTabs | undefined;
let nativeBrowser: { owner: string; view: string } | undefined;
function leaveNativeBrowser() {
  nativeBrowser = undefined;
  browser?.sync();
}
let pluginFrontends: PluginFrontends | undefined;
let pluginFrontendIpc: PluginFrontendIpc | undefined;
let pluginSidebar: PluginSidebarDock | undefined;
type LocalPreviewRun = {
  turnId?: string;
  githubAllowed?: boolean;
  previewRun?: string;
  children?: Map<string, { tabId?: string; released?: boolean }>;
  playwrightRevealed: boolean; stoppedByUser?: boolean; stopRevision?: number;
  publicSite?: { site: string; signedIn: boolean }; handoff?: BrowserHandoff;
  handoffAttempted?: boolean;
  goal?: { ref: string; tabId?: string };
};
const localPreviewRuns = new WeakMap<SessionRuntime, LocalPreviewRun>();
const goalPreviewRuns = new WeakMap<SessionRuntime, LocalPreviewRun>();
const filePreviews = new FilePreviews(id => runtimes.require(id).cwd);
const localPages = new LocalPagePreview();
const localFileGrants = new Map<string, string>();
const fileAssociationScript = () => join(app.isPackaged ? join(process.resourcesPath, 'file-opening') : join(__dirname, 'file-opening'), process.platform === 'darwin' ? 'file-applications-macos' : 'file-associations.ps1');
let preferences: Preferences = { theme: 'system', language: 'zh', workspaces: [], autoGenerateSessionTitles: true };
let hookWorkspaceGenerations: HookWorkspaceGenerations = new Map();
// Provider requests share Chromium's selected proxy/PAC policy.
const workerSources = activeWorkerSources();
const providerFetch = (url: string, options: RequestInit) => net.fetch(url, options);
const modelCatalog = new ModelCatalog(providerFetch);
const network = new DesktopNetwork({
  setProxy: config => session.defaultSession.setProxy(config),
  closeAllConnections: () => session.defaultSession.closeAllConnections(),
  resolveProxy: url => session.defaultSession.resolveProxy(url),
  fetch: providerFetch,
});
let discoveringProviders = 0;
const updateVersion = process.platform === 'darwin' && app.isPackaged ? macUpdateVersion(process.resourcesPath, app.getVersion()) : app.getVersion();
const updates = new AppUpdates(updateVersion, (url, options) => net.fetch(url, options),
  state => { installer.reconcile(state.release); publishUpdate(); }, () => Date.now(), 15_000, process.platform === 'darwin' ? 'darwin' : 'win32');
const updateRoot = join(app.getPath('userData'), 'app-updates');
let updateInstalling = false;
let updateCleanup: Promise<void> | undefined;
function maintainUpdateCache() {
  if (residentDaily) return Promise.resolve();
  return updateCleanup ??= cleanInstalledUpdate(updateRoot, app.getVersion())
    .catch(error => { void crashLog.record('update-cache', error); });
}
const macAppTarget = () => resolve(app.getPath('exe'), '../../..');
const deviceStorage = new DeviceStorage({
  profileRoot: app.getPath('userData'),
  installRoot: app.isPackaged ? (process.platform === 'darwin' ? macAppTarget() : dirname(process.execPath)) : undefined,
  runtimeRoot,
  browserCache: profile => session.fromPartition(partitions[profile]),
});
const installer = new UpdateInstaller(updateVersion, !isolatedPreview && !residentDaily && app.isPackaged && (process.platform === 'darwin'
  || process.platform === 'win32' && existsSync(join(app.getPath('exe'), '..', 'Uninstall Desktop for Step Code.exe'))
    && existsSync(join(process.resourcesPath, 'app-update.yml'))),
  () => process.platform === 'darwin' ? new MacUpdateDriver(updateRoot, { resources: process.resourcesPath, target: macAppTarget(),
    request: (url, options) => net.fetch(url, options), quit: () => { quitting = true; app.quit(); } })
    : new NativeUpdateDriver(updateRoot), publishUpdate);
function publishUpdate() {
  if (window && !window.isDestroyed()) window.webContents.send('app-update', { ...updates.snapshot(), transfer: installer.snapshot() });
}
let status = 'disconnected';
let transition = false;
let restartPending = false;
let remotePreparation: (RemoteNavigationWait & { done: Promise<void> }) | undefined;
let remotePreparationSequence = 0;
let settingsMutation = false;
let speechSaving = false;
const speech = new SpeechService((input, init) => net.fetch(input instanceof URL ? input.href : String(input), init));
const mobileSpeech = new SpeechService((input, init) => net.fetch(input instanceof URL ? input.href : String(input), init));
const realtimeVoice = new RealtimeVoice();
const capabilityGate = new CapabilityGate();
let deletingArchived = false;
let quitting = false;
let quitPending = false;
let startupCancelled = false;
let restartAfterStartupQuit = false;
function stopStartup(restart: boolean) {
  if (quitting || quitPending) return;
  startupCancelled = true;
  restartAfterStartupQuit = restart;
  app.quit();
}
function startupCheckpoint(stage: string) {
  if (startupCancelled || quitting || quitPending) throw new Error('Startup cancelled');
  startupWindow?.setStage(stage);
}
let tray: DesktopTray | undefined;
let sessionEnding = false;
let restoreRequested = false;
function showMainWindow() {
  if (backgroundAcceptance) return;
  if (startupCancelled) return;
  if (startupWindow?.active && !quitPending) { restoreRequested = true; return; }
  if (!window || window.isDestroyed()) { restoreRequested = true; return; }
  startupWindow?.destroy();
  if (window.isMinimized()) window.restore();
  window.show();
  if (!noAcceptanceFocus) window.focus();
}
let startup: Promise<void> = Promise.resolve();
let externalReady: Promise<void> = Promise.resolve();
let startupError: string | undefined;
let startupFailure: StartupFailure = 'INIT_FAILED';
let startupWorkspaceIssue: string | undefined;
let sessionDraft: { id: string; workspace?: string; model?: Model; models?: Model[]; thinkingLevel?: string;
  permissionPreset?: PermissionPreset; launch?: LaunchState; modelChanged?: boolean; permissionChanged?: boolean; thinkingChanged?: boolean;
  isolatedTask?: boolean; taskCandidate?: TaskWorkspace; workspaceTarget?: DraftWorkspaceTarget;
  targetProject?: string } | undefined = { id: randomUUID() };
const draftChoices = new WeakMap<NonNullable<typeof sessionDraft>, { project: string; options: DraftWorkspaceChoices }>();
const draftModelWrites = new WeakMap<NonNullable<typeof sessionDraft>, Promise<DraftModelUpdate>>();
type Surface = 'main' | 'mini';
const suggestionRequests = new Map<Surface, { id: string; senderId: number; controller: AbortController }>();
const replyPredictions: { outcome: PredictionOutcome; elapsedMs: number; usage?: PredictionUsage; decision?: DecisionOutcome }[] = [];
const draftCompletions: typeof replyPredictions = [];
const miniView: { draft?: typeof sessionDraft; runtimeId?: string; worker?: SessionRuntime } = {};
const parkedDrafts = new Map<string, { surfaces: Set<Surface>; draft: NonNullable<typeof sessionDraft> }>();
let miniChat: MiniChatWindow | undefined;
let pluginWindows: PluginWindows | undefined;
let resumeMini = false;
const presentations = { main: new Map<string, WindowPresentation>(), mini: new Map<string, WindowPresentation>() };
const presentationRevisions = { main: 0, mini: 0 };
const selectedDraft = (surface: Surface) => surface === 'mini' ? miniView.draft : sessionDraft;
const draftHasContent = (id: string) => {
  const owner = { draftId: id };
  const key = composerKey(owner);
  return composers.hasInput(owner) || composers.hasPasteRecovery(owner) || browser?.hasTabs(key) || pluginSidebar?.hasTabs(key)
    || projectMemory.hasDraft(id);
};
const parkDraft = (surface: Surface, draft: NonNullable<typeof sessionDraft>) => {
  if (creatingDrafts.has(draft.id) || createdDrafts.has(draft.id)) return;
  for (const [id, parked] of parkedDrafts) {
    if (!parked.surfaces.has(surface) || draftHasContent(id)) continue;
    parked.surfaces.delete(surface);
    if (parked.surfaces.size) continue;
    parkedDrafts.delete(id);
    browser?.discard(composerKey({ draftId: id }));
    pluginSidebar?.discard(composerKey({ draftId: id }));
  }
  const parked = parkedDrafts.get(draft.id);
  if (parked) {
    parked.surfaces.add(surface);
    parked.draft = draft;
  } else parkedDrafts.set(draft.id, { surfaces: new Set([surface]), draft });
};
const selectDraft = (surface: Surface, draft: typeof sessionDraft) => {
  const previous = selectedDraft(surface);
  if (previous && previous.id !== draft?.id && draftHasContent(previous.id)) parkDraft(surface, previous);
  const parked = draft && parkedDrafts.get(draft.id);
  if (draft && parked) {
    parked.surfaces.delete(surface);
    if (parked.surfaces.size) parked.draft = draft;
    else parkedDrafts.delete(draft.id);
  }
  if (draft && sessionDraft?.id === draft.id) sessionDraft = draft;
  if (draft && miniView.draft?.id === draft.id) miniView.draft = draft;
  if (surface === 'mini') { miniView.draft = draft; miniView.runtimeId = undefined; miniView.worker = undefined; }
  else { sessionDraft = draft; runtimes.activeId = undefined; startupWorkspaceIssue = undefined; }
  browser?.sync();
  pluginSidebar?.sync();
  pluginFrontendIpc?.closeInvalid();
  frontendBroker.refreshActivity();
};
const selectedRuntime = (surface: Surface) => surface === 'mini' ? miniView.runtimeId : runtimes.activeId;
const repositoryStatusReads = new Map<string, ReturnType<typeof repositoryStatusForWorkbench>>();
const gitWorkbench = new GitWorkbenchService();
let resolveGitIdentity: ReturnType<typeof registerGitHubIpc>;
const gitApprovalOwners = new Map<string, { owner: string; deadline: number }>();
let gitTemplateWrites: Promise<unknown> = Promise.resolve();
function replaceMiniRuntime(worker: SessionRuntime) {
  const previous = miniView.worker;
  if (!previous || previous === worker || previous.state?.sessionId !== worker.state?.sessionId) return;
  miniView.worker = worker; miniView.runtimeId = worker.id;
  emit({ type: 'desktop_runtime_replaced', previousRuntimeId: previous.id, runtimeId: worker.id, sessionId: worker.state?.sessionId });
}
const selectRuntime = (surface: Surface, worker: SessionRuntime) => {
  const draft = selectedDraft(surface);
  if (draft) parkDraft(surface, draft);
  if (surface === 'mini') {
    miniView.draft = undefined; miniView.runtimeId = worker.id; miniView.worker = worker; worker.touched = Date.now();
    if (worker.state?.sessionId) runtimes.unreadSessionIds.delete(worker.state.sessionId);
    runtimes.publish();
  } else {
    sessionDraft = undefined; startupWorkspaceIssue = undefined; runtimes.activate(worker);
    const previous = miniView.worker;
    if (previous && previous !== worker && previous.state?.sessionId === worker.state?.sessionId
      && (!runtimes.workers.has(previous.id) || previous.status === 'disconnected')) replaceMiniRuntime(worker);
  }
};
let undoBusy = false;
const undoStore = new TurnUndoStore(join(app.getPath('userData'), 'turn-undo'));
// One agent_end can cover SEVERAL response entries: the runtime drains its queued
// prompts before emitting it, so a prompt submitted while a turn is running lands in
// the same batch. Recording only the batch's last entry silently loses the undo record
// for every earlier turn in it, and status() then reports 'unavailable' forever, so the
// UI can never offer undo for those turns. Each entry in the batch is captured, and the
// in-flight work is aggregated per worker so `turnUndo` waits for the WHOLE batch.
const undoCaptures = new Map<string, Promise<void>>();
const attachedFiles = new Map<string, string>();
const sshAttachedFiles = new Map<string, { path: string; scope: string }>();
async function importAttachment(path: string, sshScope?: string) {
  const canonical = await realpath(path);
  const info = await stat(canonical);
  if (!info.isFile()) throw new Error('Only regular files can be attached');
  if (info.size > MAX_FILE_BYTES) throw new Error('File exceeds 50 MiB');
  const extension = extname(canonical).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.webp'].includes(extension)) {
    if (info.size > MAX_IMAGE_BYTES) throw new Error('Image exceeds 10 MiB');
    const bytes = await readFile(canonical);
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error('Image exceeds 10 MiB');
    const mimeType = imageMime(bytes);
    if (!mimeType) throw new Error('Unsupported image');
    return { kind: 'image' as const, name: basename(canonical), content: { type: 'image', mimeType, data: bytes.toString('base64') } };
  }
  const id = randomUUID();
  if (sshScope) {
    if (sshAttachedFiles.size >= 100) sshAttachedFiles.delete(sshAttachedFiles.keys().next().value!);
    sshAttachedFiles.set(id, { path: canonical, scope: sshScope });
  } else {
    if (attachedFiles.size >= 100) attachedFiles.delete(attachedFiles.keys().next().value!);
    attachedFiles.set(id, canonical);
  }
  return { kind: 'file' as const, id, name: basename(canonical), size: info.size };
}
async function importSelectedAttachments(paths: string[], sshScope?: string) {
  const items: Awaited<ReturnType<typeof importAttachment>>[] = [];
  const images: { data: string }[] = [];
  for (const path of paths) {
    const item = await importAttachment(path, sshScope);
    if (item.kind === 'image') {
      images.push(item.content);
      if (imageBatchTooLarge(images)) throw new Error('Total image size exceeds 20 MiB');
    }
    items.push(item);
  }
  return items;
}
const hookExecutionAvailable = runtimeManifest.patches?.includes('desktop-hooks-bridge') === true && hookHash(runtimeManifest.nodeSha256);
const dataRoot = join(app.getPath('userData'), 'step-runtime');
const predictedTurns = new ReplyPredictions(new ReplyCache(join(app.getPath('userData'), 'reply-predictions.enc'), safeStorage));
const residentJobPath = join(runtimeRoot, 'windows-resident-job.exe');
const windowsJobVerifier = releaseBound || dedicatedCandidate ? () => {
  const path = join(runtimeRoot, 'windows-hook-job.exe');
  if (!matchesResidentAsset(path, runtimeManifest.windowsHookJobSha256)) throw new Error('capability:release-unconfirmed');
  return path;
} : undefined;
const residentPlaywrightMcp = join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'dist'),
  'playwright-preview', 'node_modules', '@playwright', 'mcp', 'cli.js');
if (residentRequested && (!residentPreview || !matchesResidentAsset(residentJobPath, runtimeManifest.windowsResidentJobSha256)))
  refuseResidentPackage('Resident preview requires the matching staged runtime and Windows Job helper');
let residentRuntime = residentRequested ? new ResidentRuntime(dataRoot, residentJobPath, residentJobVerifier, residentPlaywrightMcp) : undefined;
let runtimeExecution: RuntimeExecutionPreference | undefined;
const subagentRoleStore = new SubagentRoleStore(join(dataRoot, 'desktop-subagent-models.json'));
const pluginConnections = new PluginConnections(dataRoot);
const externalPreparing = new Set<SessionRuntime>();
let preparingExternal = false;
let externalBootError = false;
const globalInstructions = new GlobalInstructionsStore(join(dataRoot, 'agent'));
const instructionModules = new InstructionModules(dataRoot);
async function codingInstructions(local?: string, store = globalInstructions) {
  const modules = await instructionModules.resolve({ local });
  const personal = await store.read().catch(() => undefined);
  return { prompt: modules.prompt, names: [...(personal?.content.trim() ? ['personal'] : []), ...modules.names] };
}
const outdatedInstructions = new WeakSet<SessionRuntime>();
const independentRoot = join(app.getPath('userData'), 'workspaces', 'independent');
const taskWorkspaces = new TaskWorkspaces(app.getPath('userData'));
const taskHookWorkspaces = new TaskHookWorkspaces(taskWorkspaces);
const workerRoot = join(app.getPath('userData'), 'workers-v1');
const workerWorkspaces = new TaskWorkspaces(workerRoot);
function showReviewMenu(kind: string, selected: string, position: { x: number; y: number }, bases: string[]) {
  if (!window) throw new Error('Missing window');
  const options = kind === 'source'
    ? [{ value: 'turn', label: preferences.language === 'zh' ? '上一轮' : 'Last turn' },
      { value: 'branch', label: preferences.language === 'zh' ? '分支' : 'Branch' }]
    : bases.map(value => ({ value, label: value }));
  if (!options.some(option => option.value === selected)) throw new Error('Invalid review selection');
  const [width, height] = window.getContentSize();
  return new Promise<string | undefined>(resolve => {
    let choice: string | undefined;
    const menu = Menu.buildFromTemplate(options.map(option => ({
      label: option.label, type: 'radio' as const, checked: option.value === selected,
      click: () => { choice = option.value; },
    })));
    menu.popup({ window, x: Math.max(0, Math.min(width - 1, Math.round(position.x))),
      y: Math.max(0, Math.min(height - 1, Math.round(position.y))), callback: () => resolve(choice) });
  });
}
const isTaskWorktreePath = (path: string) => taskWorkspaces.ownsPath(path) || workerWorkspaces.ownsPath(path);
const pathKey = (path: string) => normalizedWorkspaceKey(resolve(path), process.platform);
const hookProjects = new HookProjects({
  registered: () => preferences.workspaces,
  directory: path => primaryWorkspace(path),
  generation: path => hookWorkspaceGenerations.get(normalizedWorkspaceKey(path, process.platform)),
  name: path => preferences.workspaceNames?.[pathKey(path)],
  trusted: async cwd => await admin.request('project_trust_state', { cwd }, 1500) === true,
});
function browserOwner(draft: typeof sessionDraft, worker?: SessionRuntime) {
  return composerKey(draft ? { draftId: draft.id } : worker?.state?.sessionId ? { sessionId: worker.state.sessionId } : undefined);
}
function currentFileDropOwner() {
  const contents = window.webContents;
  const reading = readingSelections.get(`${contents.id}:${rendererGenerations.get(contents.id)}:main`)?.sessionId;
  const project = sessionDraft?.workspace ?? runtimes.active?.cwd ?? preferences.workspace;
  const owner = JSON.stringify([contents.id, rendererGenerations.get(contents.id), browser?.assertContext(), reading, project]);
  filePreviews.selectDropOwner(owner);
  return owner;
}
async function samePath(a: string, b: string) {
  if (pathKey(a) === pathKey(b)) return true;
  try {
    const [left, right] = await Promise.all([stat(a, { bigint: true }), stat(b, { bigint: true })]);
    if (left.dev === right.dev && left.ino !== 0n && left.ino === right.ino) return true;
  } catch {}
  try { return pathKey(await realpath(a)) === pathKey(await realpath(b)); }
  catch { return false; }
}
async function workspaceDirectory(path: string, signal?: AbortSignal) {
  try {
    signal?.throwIfAborted();
    const canonical = await realpath(path);
    if (workerWorkspaces.ownsPath(path) || workerWorkspaces.ownsPath(canonical))
      throw new Error('Managed worker worktree');
    if (!(await stat(canonical)).isDirectory()) throw new Error('Not a directory');
    signal?.throwIfAborted();
    return canonical;
  } catch {
    signal?.throwIfAborted();
    throw new WorkspaceDirectoryError(path, preferences.language);
  }
}
const isIndependentPath = (path: string) => pathKey(path).startsWith(`${pathKey(independentRoot)}/`);
const primaryWorkspace = (project: string) => projectSourceFolders(preferences, project, process.platform).primary;
async function sessionWorkspacePath(path: string, id?: string): Promise<string | undefined> {
  if (isIndependentPath(path)) return undefined;
  const owner = sessionProject(preferences, id, path);
  if (owner || id && preferences.workspaceSessionProjects?.[id] !== undefined) return owner;
  const canonicalPath = await realpath(path).catch(() => undefined);
  if (canonicalPath && isIndependentPath(canonicalPath)) return undefined;
  const matches = await Promise.all(preferences.workspaces.map(async workspace => ({ workspace, same: await samePath(workspace, path) })));
  return matches.find(match => match.same)?.workspace;
}
async function projectForDirectory(canonical: string) {
  return await sessionWorkspacePath(canonical) ?? preferences.workspaces.find(project => pathKey(primaryWorkspace(project)) === pathKey(canonical));
}
let projectSourceEdit: { id: string; project: string; saved?: ReturnType<typeof projectSourceFolders>; picks: Set<string>; saving?: boolean } | undefined;
function requireProjectSourceEdit(id: unknown) {
  const edit = projectSourceEdit;
  if (!edit || edit.id !== id || edit.saving || !registeredWorkspace(preferences, edit.project)
    || preferences.workspaceSourceFolders?.[pathKey(edit.project)] !== edit.saved) throw new Error('project-folders:changed');
  return edit;
}
function isPrivateSourceFolder(path: string) {
  const profile = pathKey(app.getPath('userData')), key = pathKey(path);
  return key === profile || key.startsWith(`${profile}/`) || isTaskWorktreePath(path);
}
function assignSessionProject(id: string | undefined, project: string | null | undefined, cwd: string) {
  if (id && project !== undefined && !isIndependentPath(cwd) && (project === null || pathKey(project) !== pathKey(cwd)
    || preferences.workspaceSessionProjects?.[id] !== undefined))
    preferences.workspaceSessionProjects = { ...preferences.workspaceSessionProjects, [id]: project };
}
function workerProject(worker: SessionRuntime) {
  if (isIndependentPath(worker.cwd)) return undefined;
  const id = worker.state?.sessionId;
  const previous = id ? sessionCatalog.find(session => session.id === id)?.workspacePath : undefined;
  return sessionProject(preferences, id, previous ?? worker.cwd);
}
async function localSessionSources(worker: SessionRuntime, allowed = () => true) {
  const id = worker.state?.sessionId;
  const project = workerProject(worker);
  const current = () => allowed() && id && project && worker.state?.sessionId === id && workerProject(worker) === project
    && runtimes.workers.get(worker.id) === worker && worker.status === 'connected'
    && !worker.remoteAttached && !externallyOwned(worker) && !worker.cronGated && !worker.stopping
    && (sessionOwnedCron || !hasScheduledCron(worker.cron));
  if (!id || !project || !current()) return [];
  const task = isTaskWorktreePath(worker.cwd) ? await taskWorkspaces.find(id, worker.cwd).catch(() => undefined) : undefined;
  if (isTaskWorktreePath(worker.cwd) && !task) return [];
  const settings = preferences.workspaceSourceFolders?.[pathKey(project)];
  const original = task?.project ?? preferences.workspaceSessionWorktrees?.[id]?.project;
  const paths = foldersOutsideCwd(settings ?? projectSourceFolders(preferences, project, process.platform), worker.cwd, original);
  const available = (await Promise.all(paths.map(async path => !isPrivateSourceFolder(path) && await isAvailableSourceFolder(path)
    ? path : undefined))).filter((path): path is string => Boolean(path));
  return current() && settings === preferences.workspaceSourceFolders?.[pathKey(project)] ? available : [];
}
async function authorizedTaskProject(project: string, directory = primaryWorkspace(project)) {
  if (!registeredWorkspace(preferences, project)) throw new Error('Unknown workspace');
  const canonical = await workspaceDirectory(directory);
  if (pathKey(canonical) !== pathKey(directory)) throw new Error('Project folder changed; reopen the registered project');
  if (await admin.request('project_is_trusted', { cwd: canonical }) !== true)
    throw new Error(preferences.language === 'zh' ? '请先通过 /trust 信任此项目，再创建独立工作区。'
      : 'Trust this project with /trust before creating an isolated worktree.');
  return canonical;
}
async function verifyTaskSession(id: string, cwd: string, requireProject = false) {
  const linked = preferences.workspaceSessionWorktrees?.[id];
  if (linked) {
    if (pathKey(cwd) !== pathKey(linked.path) || isPrivateSourceFolder(cwd)) throw new Error('Worktree directory changed');
    await taskWorkspaces.verifyChoice(linked.project, linked);
  }
  const record = await taskWorkspaces.find(id).catch(error => {
    if (isTaskWorktreePath(cwd)) throw error;
    return undefined;
  });
  if (!record) {
    if (isTaskWorktreePath(cwd)) throw new Error('No task is bound to this worktree');
    return undefined;
  }
  if (pathKey(record.path) !== pathKey(cwd)) throw new Error('Task worktree does not match this session');
  if (requireProject) await authorizedTaskProject(sessionProject(preferences, id, record.project) ?? '', record.project);
  await taskWorkspaces.verify(record);
  return record;
}
function validateRuntimeWorkspace(cwd: string, sessionPath: string | undefined, sessionId: string | undefined, candidate?: TaskWorkspace) {
  if (workerWorkspaces.ownsPath(cwd)) throw new Error('Open this worktree from its worker task');
  // Only a locally prepared draft can start a worktree without a durable owner.
  if (candidate) {
    if (sessionPath || sessionId || pathKey(candidate.path) !== pathKey(cwd))
      throw new Error('Task worktree does not match this draft');
    return taskWorkspaces.verify(candidate).then(() => candidate);
  }
  if (sessionId) return verifyTaskSession(sessionId, cwd);
  if (isTaskWorktreePath(cwd)) throw new Error('Open this worktree from its original task');
}
async function taskRepositoryGit(worker: SessionRuntime) {
  const task = worker.state?.sessionId ? await verifyTaskSession(worker.state.sessionId, worker.cwd) : undefined;
  return task ? taskWorkspaces.diffGit(task) : undefined;
}
const preferencesFile = join(app.getPath('userData'), 'preferences.json');
const quickCommands = new QuickCommandStore(join(app.getPath('userData'), 'quick-commands.json'));
const firstRun = new FirstRun(app.getPath('userData'));
const nodePath = join(runtimeRoot, 'node', process.platform === 'win32' ? 'node.exe' : 'node');
const decodeThemeImage = (bytes: Buffer) => {
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) throw new Error('Invalid theme image');
  const { width, height } = image.getSize();
  return { bytes: image.toPNG(), width, height };
};
const themePacks = new ThemePacks(join(dataRoot, 'plugins'), decodeThemeImage);
const customBackground = new CustomBackgroundStore(app.getPath('userData'), decodeThemeImage);
const pluginBackground = new PluginBackground(() => publishCustomBackground(), customBackground);
let backgroundState: CustomBackgroundState = { ...customBackground.state(), available: false };
function permitsPluginBackground(kind: 'image' | 'video') {
  const selected = preferences.theme;
  const pack = themePacks.packs.find(pack => pack.id === selected);
  if (kind === 'video') return !pack && !selected?.startsWith('plugin:');
  return (!selected?.startsWith('plugin:') || Boolean(pack)) && resolveThemeBackground(pack, 'image-v1').overridden;
}
async function refreshThemePacks() {
  await themePacks.refresh();
  registerPluginThemes(themePacks.packs);
  if (typeof preferences.theme === 'string' && preferences.theme.startsWith('plugin:') && normalizeTheme(preferences.theme) === 'system') {
    preferences.theme = 'original-dark';
    preferences.accentColor = null;
    await savePreferences();
  }
  pluginBackground.clear(state => !permitsPluginBackground(state.kind));
}
const pendingBindingNotifications = new Map<string, boolean>();
function flushBindingNotifications() {
  if (settingsMutation || quitting || quitPending) return;
  for (const [instance, guest] of pendingBindingNotifications) {
    pendingBindingNotifications.delete(instance);
    frontendBroker.changed(instance, 'bindings-changed');
    if (guest && window && !window.isDestroyed()) window.webContents.send('plugin-frontends-changed');
  }
}
const capabilityService: CapabilityService = new CapabilityService({ root: dataRoot, runtime: runtimeRoot, node: nodePath,
  clearPluginStorage: async (pluginId, instance) => {
    await pluginFrontendIpc!.preferences.clear({ pluginId, instance }, () => true);
    await webuiStorage(dataRoot, instance, 'cache', () => true);
    await webuiStorage(dataRoot, instance, 'data', () => true);
  },
  beforeFrontendReplacement: (id, update) => {
    pluginBackground.clear((_state, owner) => owner.pluginId === id);
    pluginFrontendIpc?.replacement(id);
    pluginFrontends?.invalidate(id);
    return update ? pluginPolicies.beginUpdate(id, update.permissions) : pluginPolicies.revoke(id);
  },
  onBindingsChanged: (instance, guest) => {
    pendingBindingNotifications.set(instance, guest || !!pendingBindingNotifications.get(instance));
    setImmediate(flushBindingNotifications);
  },
  onWebuiExit: (instance, port, source) => {
    if (source) pluginBackground.clear((_state, owner) => owner === source);
    pluginSidebar?.closeWebui(instance, port);
  },
  beforeHookPluginChange: id => { hooks.invalidatePlugin(id); hookRuntime.invalidatePlugin(id); },
  afterHookPluginChange: () => { hookRuntime.pluginsChanged(); void hooks.refreshPlugins().catch(() => {}); },
  beforePluginMutation: instance => {
    if (instance) pluginHosts.invalidateInstance(instance);
    else { pluginHosts.invalidate(); pluginConfirmations.invalidate(); }
  },
  hostAvailable: () => runtimeManifest.patches?.includes('desktop-plugin-host-launch') === true,
  hostAccountChoice: () => pluginHostProvider.choice(),
  textChoices: () => textChoices(appliedAuthData),
  hostStep5Status: ticket => pluginHostProvider.step5Status(ticket),
  selectHostAccount: ticket => pluginHostProvider.select(ticket),
  hostStatus: (descriptor, binding, localOnly) => pluginHosts.status(descriptor, binding, localOnly),
  guardRecovery: (id, recover) => capabilityGate.run(async () => {
    if (quitting || quitPending || updateInstalling) throw new Error('capability:busy');
    if (cronWakeLaunches.busy) throw new Error('capability:scheduled-work');
    const alreadyMutating = settingsMutation;
    settingsMutation = true;
    try {
      if ([...runtimes.workers.values()].some(externallyOwned)) throw new Error('Stop external tasks before reloading plugins');
      await runtimes.assertUpdateIdle([]);
      await assertPluginUnused(id, runtimes);
      await runtimes.assertUpdateIdle([]);
      await recover();
    } finally { settingsMutation = alreadyMutating || !capabilityService.runtimeAvailable; }
  }),
  fetchRepository: (url, options) => net.fetch(url instanceof URL ? url.href : url, { ...options, credentials: 'omit' }),
  environment: () => isolatedEnvironment(dataRoot), validateImage: (bytes, maxDimension = 4096) => {
    const image = nativeImage.createFromBuffer(bytes), size = image.getSize();
    return !image.isEmpty() && size.width <= maxDimension && size.height <= maxDimension;
  } });
function publishCustomBackground(issue?: 'storage') {
  const stored = customBackground.state();
  const plugin = pluginBackground.state();
  const next: CustomBackgroundState = { ...stored, available: true,
    ...(plugin && { plugin }),
    ...(issue ? { options: { ...stored.options, enabled: false }, issue } : {}) };
  if (JSON.stringify(next) !== JSON.stringify(backgroundState)) {
    backgroundState = next;
    emit({ type: 'desktop_custom_background', state: next });
  }
  return next;
}
async function syncCustomBackground() {
  try {
    await customBackground.initialize();
    return publishCustomBackground();
  } catch {
    // Optional appearance storage must never prevent the workspace from opening.
    return publishCustomBackground('storage');
  }
}
function assertCustomBackgroundWritable() {
  if (settingsMutation || undoBusy || transition || updateInstalling || quitting || quitPending)
    throw new Error('Shared settings operation in progress');
}
async function changeCustomBackground(change: () => Promise<unknown>) {
  return capabilityGate.run(async () => {
    assertCustomBackgroundWritable();
    try {
      await change();
      return publishCustomBackground();
    } catch (error) {
      await syncCustomBackground();
      throw error;
    }
  });
}
const sessionImports = new SessionImports(nodePath, join(runtimeRoot, 'session-import.mjs'), dataRoot,
  () => emit({ type: 'desktop_sessions_changed' }), async sessionIds => {
    const independent = pathKey(await realpath(independentRoot).catch(() => independentRoot));
    const candidates = new Map<string, string>();
    for (const sessionId of sessionIds) {
      const directory = await importedProjectDirectory(dataRoot, sessionId);
      const canonical = await realpath(directory).catch(() => undefined);
      if (!canonical || !(await stat(canonical).catch(() => undefined))?.isDirectory()) continue;
      if (isTaskWorktreePath(canonical)) continue;
      if (pathKey(canonical) === independent || pathKey(canonical).startsWith(`${independent}/`)) continue;
      candidates.set(sessionId, canonical);
    }
    await editWorkspaceMembership(async () => {
      const added = new Map<string, string>();
      const owners: Record<string, string> = {};
      for (const [id, canonical] of candidates) {
        const project = await projectForDirectory(canonical);
        if (!project) added.set(pathKey(canonical), canonical);
        else if (pathKey(project) !== pathKey(canonical)) owners[id] = project;
      }
      if (!added.size && !Object.keys(owners).length) return;
      await withHookWorkspaceChange([...added.values()], publish => saveWorkspacePreferences(current => ({
        ...current, workspaces: [...current.workspaces, ...added.values()],
        workspaceSessionProjects: { ...current.workspaceSessionProjects, ...owners },
      }), undefined, publish));
    });
  });
const stepPage = new StepPagePreparer(dataRoot, nodePath, (url, options) => net.fetch(url, options));
const sites = new SiteService(async () => (await stepPage.snapshot()).installed,
  () => admin.request('steppage_workbench_access', { bundlePath: stepPage.bundlePath }),
  (key, work) => withSiteMcp({ node: nodePath, bundle: stepPage.bundlePath, home: stepPage.homePath, key }, work));
let sitePreview: SitePreview | undefined;
const terminals = new TerminalSessions(nodePath,
  terminalHostPath,
  event => { if (window && !window.isDestroyed()) window.webContents.send('terminal-event', event); });
crashLog.setPhase('runtime staged');
const env: NodeJS.ProcessEnv = { ...isolatedEnvironment(dataRoot), NODE_COMPILE_CACHE: join(dataRoot, 'compile-cache'),
  ...(testUserData && process.env.DESKTOP_TEST_OFFLINE_STEP_CATALOG === '1'
    ? { STEP_PROVIDER_API_URL: 'http://127.0.0.1:1/v1' } : {}),
  ...(runtimeManifest.patches?.includes('desktop-usage-ledger') ? {
    STEPCODE_DESKTOP_USAGE_ROOT: join(app.getPath('userData'), 'usage-ledger'),
    STEPCODE_DESKTOP_USAGE_MODULE: join(runtimeRoot, 'usage-ledger.cjs'),
  } : {}),
};
const vault = new AccountVault(new AuthVault(dataRoot), accountRefresh(runtimeRoot,
  (input, init) => net.fetch(input instanceof URL ? input.href : input, { ...init, credentials: 'omit' })));
// One-shot, main-process-only acceptance probe. No renderer command or credential export.
if (!app.isPackaged && testUserData && acceptanceMode === 'foreground'
    && process.env.DESKTOP_TEST_ACCOUNT_RENEWAL === '1') {
  const probe = Symbol.for('dfsc-account-renewal-check');
  Object.defineProperty(app, probe, { configurable: true, value: async () => {
    Reflect.deleteProperty(app, probe);
    return !settingsMutation && !officialAccountChanging && await vault.renew(true);
  } });
}
let authData: Record<string, unknown> = {};
let appliedAuthData: Record<string, unknown> = {};
const stepPlan = () => statusAccount(appliedAuthData).mode === 'plan'
  || (appliedAuthData.step as { profile?: string } | undefined)?.profile === 'step';
const activeDefaultModel = () => defaultModelPreference(preferences.preferredModel, stepPlan());
let officialAccountChanging = false;
const usageEstimates = new UsageEstimates(join(app.getPath('userData'), 'usage-estimates'), () => appliedAuthData,
  error => { void crashLog.record('usage-estimates', error); });
const btwUsageLedger = new BtwUsageLedger(join(app.getPath('userData'), 'btw-usage'),
  () => { void crashLog.record('btw-usage', new Error('Side question usage could not be saved')); });
let usageOverviewPending: Promise<import('../src/usage-overview').UsageOverview> | undefined;
const prepareUsageHistory = () => env.STEPCODE_DESKTOP_USAGE_ROOT
  ? admin.request('prepare_usage', {}, 120000) : Promise.resolve();
const allowanceFetch: typeof fetch = (input, init) => net.fetch(input instanceof URL ? input.href : input, init);
const savedAllowance = new AccountAllowanceService(() => {
  const saved = vault.savedChannel();
  return saved ? { step: vault.requireSaved(saved.revision) } : {};
}, allowanceFetch, Date.now, () => performance.now(), 12000, async signal => {
  const saved = vault.savedChannel();
  if (!saved) throw new Error('No saved Plan');
  const credential = vault.requireSaved(saved.revision);
  const next = await admin.request('refresh_allowance_credential', { credential }, 11000);
  if (settingsMutation || officialAccountChanging) throw new Error('Account changing');
  await vault.refreshSavedPlan(saved.revision, next, signal);
});
const accountAllowance = new AccountAllowanceService(() => appliedAuthData, allowanceFetch,
  Date.now, () => performance.now(), 12000, async signal => {
    const credential = appliedAuthData.step;
    const next = await admin.request('refresh_allowance_credential', { credential }, 11000);
    if (signal.aborted || speechSaving || settingsMutation || capabilityGate.active || !capabilityService.available
      || appliedAuthData.step !== credential || authData.step !== credential)
      throw new Error('Allowance credential changed');
    if (!next || next.type !== 'oauth' || typeof next.access !== 'string' || !next.access.trim()
      || typeof next.expires !== 'number' || next.expires <= Date.now() + 60000
      || next.profile !== (credential as Record<string, unknown>).profile
      || next.uid !== (credential as Record<string, unknown>).uid) throw new Error('Invalid refreshed credential');
    settingsMutation = true;
    officialAccountChanging = true;
    projectMemory.revoke();
    try {
      const refreshed = withPluginHostAccount({ ...authData, step: next }, authData, true);
      await persistAuth(refreshed);
      appliedAuthData = { ...appliedAuthData, step: next,
        [PLUGIN_HOST_ACCOUNT_FIELD]: refreshed[PLUGIN_HOST_ACCOUNT_FIELD] };
      predictedTurns.reset(predictionScope(appliedAuthData));
    } finally {
      officialAccountChanging = false;
      settingsMutation = !capabilityService.runtimeAvailable;
      await resumeWorkerAccount();
      await pluginHosts.resumeDeferred();
    }
  });
let providerSettingsPending = false;
let providerApplyFailed = false;
let savedProviderVersion = 0, appliedProviderVersion = 0;
let projectedVersion: number | undefined;
let additiveRecoveryVersion: number | undefined;
let providerProjectionUnsafe = false;
const previousCatalogVersions = new WeakMap<SessionRuntime['rpc'], number>();
let providerImpact: ProviderUpdate['impact'] = 'none';
let providerWait: RuntimeBlocker[] = [];
let providerApplication: Promise<void> | undefined;
const authEnvironment = () => {
  if (providerProjectionUnsafe) throw new Error('provider:failed');
  return {
    ...network.environment(env),
    DESKTOP_CRON_STATE: '1',
    DESKTOP_CRON_SCOPE_DIR: undefined,
    STEPCODE_DESKTOP_AUTH_PATH: env.STEPCODE_AUTH_PATH,
    STEPCODE_DESKTOP_AUTH_DATA: JSON.stringify(runtimeAuth(appliedAuthData)),
    ...keylessEnvironment(appliedAuthData, app.isPackaged ? join(process.resourcesPath, 'runtime-adapters/keyless-fetch.cjs') : join(__dirname, 'keyless-fetch.cjs')),
  };
};
// New worktrees receive a session ID only after launch. Use the verified owner at the call site.
const sessionEnvironment = (cwd: string, owner?: string | null) => ({
  ...authEnvironment(), ...sessionGitTemplates(preferences, cwd, owner),
});
const searchWeb = createWebSearch(providerFetch, nativeStepSearch(nodePath, join(runtimeRoot, 'native-step-search.mjs'),
  join(runtimeRoot, 'step/dist/bundle/index.js'), dataRoot, () => ({ ...network.environment(env), DFSC_WEB_SEARCH_ROUTING: undefined })));
const webSearchRuntimeReady = () => runtimeManifest.patches?.includes('desktop-web-search') === true;
const webSearchReady = () => {
  const settings = webSearchSettings(authData);
  return webSearchRuntimeReady() && settings.enabled && settings.order.length > 0;
};
const movedSessionEnvironment = () => ({
  STEP_PERMISSION_PRESET: 'ask',
  DESKTOP_CRON_SCOPE_DIR: join(app.getPath('userData'), 'cron-bindings'),
});
function savedSessionEnvironment(cwd: string, project: string | null | undefined, id?: string) {
  const base = sessionEnvironment(cwd, project);
  if (!id || !preferences.workspaceSessionRedirects?.[id]) return base;
  if (needsMoveApproval(preferences, id, cwd)) return { ...base, ...movedSessionEnvironment() };
  // Native session ownership binds schedules to the project, file and session.
  // Older runtimes still need the dedicated cron binding directory.
  return runtimeManifest.patches?.includes('desktop-cron-session-ownership-v1') ? base
    : { ...base, DESKTOP_CRON_SCOPE_DIR: movedSessionEnvironment().DESKTOP_CRON_SCOPE_DIR };
}
const restoreEnvironment = (worker: SessionRuntime) =>
  savedSessionEnvironment(worker.cwd, workerProject(worker), worker.state?.sessionId);
async function persistAuth(next: Record<string, unknown>, login?: AccountWrite) {
  speech.cancel();
  mobileSpeech.cancel();
  if (next.step !== authData.step || next[PLUGIN_HOST_ACCOUNT_FIELD] !== authData[PLUGIN_HOST_ACCOUNT_FIELD]) {
    const previous = pluginHostAccount(authData), incoming = pluginHostAccount(next);
    if (incoming?.binding.id !== previous?.binding.id || incoming?.account.channel !== previous?.account.channel)
      await workerHost.invalidate();
    pluginHostProvider.invalidateAccount();
    pluginHosts.invalidateAccount();
    frontendAllowance.cancel();
    frontendBroker.forgetReads();
    frontendBroker.invalidate();
    pluginFrontendIpc?.closeInvalid();
  }
  try { await vault.save(next, login); }
  catch (error) {
    await admin.stop();
    admin.start(nodePath, join(runtimeRoot, 'admin.mjs'), dataRoot, authEnvironment());
    throw error;
  }
  authData = next;
}
// Keep caller identities on the desktop, out of plugin broadcasts and peer session listings.
function sidebarRuntimes(rows: RuntimeSummary[]) {
  return rows.map(row => {
    const worker = runtimes.workers.get(row.runtimeId);
    if (!worker || worker.state?.sessionId !== row.sessionId) return row;
    const sidebarSender = workerSessions.sidebarSender(worker);
    const awaitingCallerInput = workerSessions.awaitingInput(worker);
    return sidebarSender || awaitingCallerInput ? { ...row, sidebarSender, awaitingCallerInput } : row;
  });
}
const emit = (event: unknown) => {
  const message = event as { type: string; [key: string]: unknown };
  const rendererEvent = message.type === 'desktop_runtimes' || message.type === 'desktop_permission'
    ? { ...message, residentPermissionPresets: residentPermissionPresets(),
      ...(message.type === 'desktop_runtimes' && { runtimes: sidebarRuntimes(message.runtimes as RuntimeSummary[]) }) } : message;
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('runtime-event', rendererEvent);
  if (miniChat?.window && !miniChat.window.isDestroyed() && !miniChat.window.webContents.isDestroyed()) miniChat.window.webContents.send('runtime-event', rendererEvent);
  pluginWindows?.broadcast(message);
};
const localPluginWatch = new LocalPluginWatch(dataRoot, async (name, failed, current) => {
  if (quitting || quitPending) return;
  try {
    if (!failed) {
      while (capabilityGate.active) await capabilityGate.whenIdle();
      if (!current() || quitting || quitPending || updateInstalling) return;
      await capabilityGate.run(() => capabilityService.mutate({ action: 'marketplace-local', mode: 'reload', name }));
    }
  } catch { failed = true; }
  if (current() && window && !window.isDestroyed()) window.webContents.send('runtime-event', { type: 'desktop_local_source_changed', name, failed });
});
const pastedText = new PastedTextAttachments(app.getPath('userData'), owner => composerKey(composers.owner(owner)));
const undoDrafts = new UndoDrafts(join(app.getPath('userData'), 'undo-drafts'), safeStorage);
const composers: ComposerStore = new ComposerStore(snapshot => emit({ type: 'desktop_composer', snapshot }),
  (owner, attachment) => pastedText.accepts(owner, attachment), owner => {
    try { undoDrafts.discard(owner); } catch { console.warn('Could not discard undo recovery'); }
  });
const coldSubmissions = new ColdSubmissions(composers, update => emit({ type: 'desktop_cold_submission', update }));
type ColdNavigation = { sessionId: string; revision: number; issuer: string; result: Promise<Snapshot | null>;
  intent: ReturnType<typeof savedSelection>; previewAbort: AbortController };
const coldNavigations = new Map<Surface, ColdNavigation>();
function detachColdNavigation(surface: Surface) {
  const current = coldNavigations.get(surface);
  if (current) {
    current.previewAbort.abort();
    coldSubmissions.detach(current.issuer);
  }
  coldNavigations.delete(surface);
}
const residentSelection = (worker: SessionRuntime) => worker.status === 'connected' && !worker.cronGated && !worker.mobileProposal;
// Presentation only. Cold admission still checks the bound runtime independently.
function residentPermissionPresets(): NonNullable<Snapshot['residentPermissionPresets']> {
  return [...runtimes.workers.values()].flatMap(worker => {
    const sessionId = worker.state?.sessionId, preset = worker.permissionPreset;
    return sessionId && residentSelection(worker) && !worker.stopping && isPermissionPreset(preset) ? [{ sessionId, preset }] : [];
  });
}
async function savedSelection(id: string, signal: AbortSignal): Promise<SessionSelectionPreview> {
  const target = cachedSessions().find(value => value.id === id);
  const worker = [...runtimes.workers.values()].find(value => value.state?.sessionId === id && residentSelection(value));
  if (worker) {
    const model = worker.modelUnavailable?.model ?? worker.state?.model;
    return { sessionId: id, model: model && { id: model.id, provider: model.provider }, ...previewModelPresentation(model),
      thinkingLevel: worker.modelUnavailable ? undefined : worker.state?.thinkingLevel, unavailable: Boolean(worker.modelUnavailable),
      permissionPreset: worker.permissionPreset, contextUsage: worker.stats?.contextUsage };
  }
  return target?.path && !isChildSession(id) ? readSessionSelection(join(dataRoot, 'sessions'), target.path, id, signal) : { sessionId: id };
}
function previewModelPresentation(model?: Model) {
  const display = model && providerModelNames([model], appliedAuthData)[0];
  return { modelName: friendlyModelName(display), thinkingServiceDefault: display?.thinkingServiceDefault };
}
async function savedModelPresentation(model: NonNullable<SessionSelectionPreview['model']>, sessionId: string, signal: AbortSignal) {
  const auth = appliedAuthData;
  const matching = (item: Pick<Model, 'id' | 'provider'>) => item.provider === model.provider && item.id === model.id;
  const configured = providerInfos(auth).find(provider => provider.enabled && provider.id === model.provider)
    ?.models.find(item => item.id === model.id);
  if (configured) return previewModelPresentation({ ...model, name: configured.name });
  const target = cachedSessions().find(value => value.id === sessionId);
  if (!target || signal.aborted || providerApplyFailed) return;
  try {
    const { models } = await admin.request('session_options', { cwd: target.cwd }, 1000);
    if (signal.aborted || auth !== appliedAuthData || providerApplyFailed) return;
    return previewModelPresentation((models as Model[]).find(matching));
  } catch { return undefined; }
}
const rendererGenerations = new Map<number, number>();
const readColdHistory = historyProcessRunner(nodePath, join(runtimeRoot, 'session-reading-worker.mjs'), dataRoot);
// Only the main process can verify the sender's encrypted receipt. Large
// transcripts and web history use a separate reader without that capability.
const readSignedHistory: typeof readColdHistory = async (request, signal) => {
  const value = await readColdHistory(request, signal);
  if ('unavailable' in value) return value;
  if (signal.aborted) return { unavailable: 'unavailable' };
  const messages = await workerSessions.decorate(request.sessionId, value.messages);
  if (messages.every((message, index) => message === value.messages[index])) return value;
  const result = { ...value, messages };
  try { assertReadingBudget(result); return result; }
  catch (error) { return { unavailable: (error as { reason: 'response-limit' | 'node-limit' }).reason }; }
};
const historyReaders = new SessionHistoryReaders(readSignedHistory);
const historyReadingOwners = new Map<string, { serial: number; revision?: number }>();
const readingSelections = new Map<string, { sessionId: string; revision?: number }>();
let historyReadingSerial = 0;
function cancelHistoryReading(owner: string, revision?: number) {
  const current = historyReadingOwners.get(owner);
  if (revision !== undefined && current?.revision !== revision) return;
  historyReadingOwners.delete(owner);
  historyReaders.cancel(owner);
}
function watchComposerWindow(view: BrowserWindow) {
  const contents = view.webContents, id = contents.id;
  rendererGenerations.set(id, 0);
  const cancelSuggestion = () => {
    for (const request of suggestionRequests.values()) if (request.senderId === id) request.controller.abort();
  };
  view.on('hide', cancelSuggestion);
  view.on('minimize', cancelSuggestion);
  const reset = () => {
    cancelSuggestion();
    const surface = view === window ? 'main' : 'mini';
    if (coldNavigations.get(surface)?.issuer.startsWith(`${id}:`)) detachColdNavigation(surface);
    if (view === window) { speech.cancel(); realtimeVoice.cancel(); filePreviews.selectDropOwner(); }
    for (const owner of historyReadingOwners.keys()) if (owner.startsWith(`${id}:`)) {
      cancelHistoryReading(owner);
    }
    for (const owner of readingSelections.keys()) if (owner.startsWith(`${id}:`)) readingSelections.delete(owner);
    historyReaders.forgetWindow(`${id}:`);
    rendererGenerations.set(id, (rendererGenerations.get(id) ?? 0) + 1);
    composers.recover(id);
  };
  contents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) reset(); });
  contents.on('render-process-gone', reset);
  contents.once('destroyed', () => { reset(); rendererGenerations.delete(id); });
  view.on('close', () => {
    const surface = view === window ? 'main' : 'mini';
    if (coldNavigations.get(surface)?.issuer.startsWith(`${id}:`)) detachColdNavigation(surface);
  });
}
const createdDrafts = new Map<string, string>();
const creatingDrafts = new Set<string>();
const miniMethods = new Set([
  'promptSuggestion', 'cancelPromptSuggestion', 'dismissReplyPrediction',
  'snapshot', 'windowControl', 'miniChatState', 'miniChatPin', 'miniChatReturn', 'miniChatMainAction',
  'windowPresentation', 'composerRead', 'composerWrite', 'composerTake', 'composerRestore', 'setPasteRecovery',
  'beginSession', 'chooseSessionProject', 'createDraftSession', 'sessionStartup', 'navigateSession', 'sessionReading', 'cancelSessionReading', 'renameSession',
  'sessionSelectionPreview', 'coldComposerTake', 'coldCancel', 'coldSubmissionState', 'coldResolve',
  'command', 'projectInstructions', 'branchSession', 'retryMessage', 'preferences',
  'chooseAttachments', 'importFile', 'importClipboardImage', 'importPastedText', 'discardPastedText', 'imageAction', 'saveDiagramSvg', 'copyText', 'linkPreview',
  'fileOpen', 'fileOpenOptions', 'browserOpenLink', 'artifactFiles', 'conversationImage', 'artifactAction', 'backgroundAgents',
  'updateState', 'summary', 'workflows', 'themeScene', 'themePoster', 'themeImage',
  'customBackgroundState', 'customBackgroundImage', 'pluginBackgroundImage', 'pluginBackgroundFailed', 'pluginBackgroundVisible',
]);
const hookMethods = new Set(['hookSettings', 'hookSaveUser', 'hookPreviewProject', 'hookImportProject', 'hookSetEnabled',
  'hookPluginSettings', 'hookSetPluginEnabled', 'hookProgress', 'hookRuntimeSettings', 'hookRuntimePluginSettings', 'hookRuntimePanel',
  'hookRuntimeAuthorize', 'hookRuntimeDisable', 'hookLocalChoose', 'hookLocalAuthorize', 'hookRuntimeAddResource', 'hookRuntimeRemoveResource']);
const hookWrites = new Set(['hookSaveUser', 'hookImportProject', 'hookSetEnabled', 'hookSetPluginEnabled', 'hookRuntimeAuthorize',
  'hookRuntimeDisable', 'hookLocalChoose', 'hookLocalAuthorize', 'hookRuntimeAddResource', 'hookRuntimeRemoveResource']);
function requireComposerOwner(input: unknown): ComposerOwner {
  const owner = composers.owner(parseComposerOwner(input));
  if ('draftId' in owner) {
    if (sessionDraft?.id !== owner.draftId && miniView.draft?.id !== owner.draftId && !parkedDrafts.has(owner.draftId))
      throw new Error('Unknown session draft');
  } else if (!cachedSessions().some(session => session.id === owner.sessionId)
    && miniView.worker?.state?.sessionId !== owner.sessionId) throw new Error('Unknown conversation');
  return owner;
}
function savePresentation(surface: Surface, owner: ComposerOwner, value: WindowPresentation) {
  const key = composerKey(owner), cache = presentations[surface];
  cache.delete(key); cache.set(key, value);
  while (cache.size > 64) cache.delete(cache.keys().next().value!);
}
const quitReview = new QuitReview(state => emit({ type: 'desktop_quit_review', state }));
function publishModelSelection(worker: import('./session-runtimes').SessionRuntime) {
  emit({ type: 'desktop_model_selection', runtimeId: worker.id, sessionId: worker.state?.sessionId,
    runtimeRevision: ++worker.revision, modelSelection: modelSelections.selection(worker),
    modelChanges: modelSelections.changes(worker),
    state: worker.state ? {
      model: !worker.modelUnavailable && worker.state.model ? providerModelNames([worker.state.model], appliedAuthData)[0] : undefined,
      thinkingLevel: worker.modelUnavailable ? undefined : worker.state.thinkingLevel,
      modelAvailabilityIssue: worker.modelUnavailable ?? null,
    } : undefined });
}
const sessionTitles = new SessionTitles({
  enabled: () => preferences.autoGenerateSessionTitles !== false,
  model: () => preferences.sessionTitleModel,
  auth: () => !officialAccountChanging && !settingsMutation && !providerSettingsPending && !providerApplyFailed
    && !quitting && !quitPending && !updateInstalling
    ? appliedAuthData : undefined,
  live: worker => runtimes.workers.get(worker.id) === worker,
  save: (worker, title) => saveLiveSessionName(worker, title, 'automatic'),
  fetch: providerFetch,
  diagnostic: details => { void crashLog.record('session-title', new Error('Automatic session title failed'), details); },
});
const hookWorkspace = new WeakMap<SessionRuntime, Promise<string | undefined>>();
const hookRun = new WeakMap<SessionRuntime, { runId: string; sessionId: string; project: Promise<string | undefined> }>();
const hookWorkspaceSuspended = new WeakSet<SessionRuntime>();
const hookProjectRegistered = (cwd: string) => preferences.workspaces.some(path => pathKey(primaryWorkspace(path)) === pathKey(cwd));
function runtimeHookRegistered(worker: SessionRuntime) {
  if (!taskHookWorkspaces.required(worker)) return hookProjectRegistered(worker.cwd);
  const binding = taskHookWorkspaces.current(worker);
  return !!binding && hookProjectRegistered(binding.workspace.project);
}
async function runtimeHookWorkspace(worker: SessionRuntime) {
  if (!taskHookWorkspaces.required(worker)) return hookProjects.workspace(worker.cwd);
  const binding = await taskHookWorkspaces.verify(worker);
  const parent = binding.workspace.project;
  if (!hookProjectRegistered(parent)) return;
  const ref = await hookProjects.workspace(parent);
  if (ref && await hookProjects.trusted(ref)
    && taskHookWorkspaces.current(worker) === binding && hookProjectRegistered(parent)) return ref;
}
function declarativeHookWorkspace(worker: SessionRuntime) {
  return !hookWorkspaceSuspended.has(worker)
    && (taskHookWorkspaces.required(worker) ? runtimeHookRegistered(worker) : hookWorkspace.has(worker));
}
function refreshDeclarativeHookWorkspace(worker: SessionRuntime) {
  if (!taskHookWorkspaces.required(worker) && preferences.workspaces.length && !hookWorkspaceSuspended.has(worker))
    hookWorkspace.set(worker, hookProjects.workspace(worker.cwd).catch(() => undefined));
  else hookWorkspace.delete(worker);
}
function openRuntimeHooks(worker: SessionRuntime) {
  if (taskHookWorkspaces.required(worker) && !runtimeHookRegistered(worker)) return;
  desktopHookBridge.sessionOpened(worker, worker.cronGated ? 'cron'
    : externallyOwned(worker) ? 'external' : worker.remoteAttached ? 'remote' : 'local');
}
function runtimeHookEvent(worker: SessionRuntime, event: DesktopHookRuntimeEvent) {
  if (event.type === 'run.started') {
    const project = taskHookWorkspaces.required(worker)
      ? (declarativeHookWorkspace(worker) ? runtimeHookWorkspace(worker).catch(() => undefined) : undefined)
      : hookWorkspace.get(worker);
    if (project) hookRun.set(worker, { runId: event.runId, sessionId: event.sessionId, project });
    return;
  }
  const target = hookRun.get(worker);
  if (!target || target.runId !== event.runId) return;
  if (event.type === 'run.closed') {
    void target.project.then(ref => { if (ref) hooks.clearRun(ref, target.sessionId, target.runId); });
    return;
  }
  const epoch = event.epoch;
  const current = () => !quitting && !quitPending && !updateInstalling && hooks.epoch === epoch
    && hookRun.get(worker) === target && runtimes.ownsDesktopHookRun(worker, target.runId, event.type === 'task.completed');
  void target.project.then(ref => {
    if (!ref || !current()) return;
    if (event.type === 'task.completed') hooks.publish(ref, target.sessionId, target.runId, { type: event.type }, current);
    if (event.type === 'tool.phase') hooks.publish(ref, target.sessionId, target.runId, {
      type: 'tool.progress', callId: event.callId, category: event.category, phase: event.phase, outcome: event.outcome,
    }, current);
  }).catch(() => {});
}
const memoryScopes = new MemoryScopes({
  projects: () => {
    const draft = sessionDraft?.workspace && registeredWorkspace(preferences, sessionDraft.workspace);
    return draft ? [draft, ...preferences.workspaces.filter(path => path !== draft)] : preferences.workspaces;
  },
  project: path => {
    const registered = registeredWorkspace(preferences, path);
    if (!registered || isIndependentPath(registered)) return;
    const generation = hookWorkspaceGenerations.get(normalizedWorkspaceKey(registered, process.platform));
    if (generation === undefined) return;
    return { registered, generation, primary: primaryWorkspace(registered), name: preferences.workspaceNames?.[pathKey(registered)] };
  },
  current: worker => runtimes.workers.get(worker.id) === worker && worker.status === 'connected' && !worker.stopping,
  registered: workerProject,
  independent: worker => isIndependentPath(worker.cwd) && pathKey(dirname(worker.cwd)) === pathKey(independentRoot)
    && !taskHookWorkspaces.required(worker) && !preferences.workspaceSessionWorktrees?.[worker.state?.sessionId ?? ''],
  checkout: async worker => {
    const id = worker.state?.sessionId;
    const linked = id && preferences.workspaceSessionWorktrees?.[id];
    if (taskHookWorkspaces.required(worker)) {
      if (linked) throw new Error('memory:changed');
      return (await taskHookWorkspaces.verify(worker)).workspace;
    }
    if (!linked) return;
    await taskWorkspaces.verifyChoiceBinding(linked.project, linked);
    if (preferences.workspaceSessionWorktrees?.[id] !== linked) throw new Error('memory:changed');
    return linked;
  },
});
const projectMemory: ProjectMemory = new ProjectMemory(new ProjectMemoryStore(app.getPath('userData')), memoryScopes, {
  owner: () => {
    if (officialAccountChanging || quitting || quitPending || updateInstalling) return;
    return appliedMemoryOwner(appliedAuthData);
  },
  active: () => sessionDraft ? undefined : runtimes.active,
  draft: () => sessionDraft && !creatingDrafts.has(sessionDraft.id) ? sessionDraft.id : undefined,
  allowed: worker => runtimeManifest.patches?.includes('desktop-project-memory') === true
    && !worker.nativeStepExtension?.market && !worker.mobileProposal && !worker.stopping && !worker.remoteAttached && !externallyOwned(worker)
    && !worker.cronGated && !hasScheduledCron(worker.cron) && worker.launch?.goal?.status !== 'active'
    && !frontendAgent.fromFrontend(worker) && !providerSettingsPending && !providerApplyFailed && !settingsMutation,
  models: worker => memoryModels(appliedAuthData, memoryCatalog(worker ? worker.models : sessionDraft?.models ?? runtimes.active?.models)),
  chat: worker => {
    const selected = worker ? worker.state?.model : sessionDraft ? sessionDraft.model : runtimes.active?.state?.model;
    if (!selected || selected.catalogFallback) return;
    const catalog = memoryCatalog(worker ? worker.models : sessionDraft?.models ?? runtimes.active?.models);
    return memoryModels(appliedAuthData, catalog).find(resource =>
      resource.provider === selected.provider && resource.model === selected.id);
  },
  classify: async (worker, directory, name) => {
    const branch = await taskWorkspaces.hasLocalBranch(directory, name);
    const model = worker.models.some(m => m.id === name || m.name === name);
    if (branch && !model) return 'branch';
    if (model && !branch) return 'model';
  },
  route: (ref, worker) => memoryLearningRoute(appliedAuthData, ref, memoryCatalog(worker.models)),
  credentialMatches: (chat, nonce, proof) => memoryCredentialMatches(appliedAuthData, chat, nonce, proof),
  fetch: providerFetch,
});
const nativeStepMarket = nativeStepProfile ? undefined
  : new NativeStepMarket(app.getPath('userData'), join(dataRoot, 'sessions'), assertNativeMarketReleased);
const runtimes: SessionRuntimes = new SessionRuntimes(event => {
  const queueWorker = runtimes.workers.get(event.runtimeId);
  if (queueWorker?.mobileProposal) return;
  if (queueWorker && !queueWorker.nativeStepExtension?.market) {
    try { projectMemory.event(queueWorker, event); }
    catch { projectMemory.cancel(queueWorker); }
  }
  if (queueWorker && (event.type === 'agent_start' || event.type === 'desktop_exit'
    || event.type === 'message_start' && event.message?.role === 'user')) predictedTurns.clear(queueWorker);
  if (queueWorker?.state?.sessionId && !queueWorker.nativeStepExtension?.market && !queueWorker.failed && !queueWorker.interrupted && !queueWorker.stopping
    && ((event.type === 'agent_end' && !event.desktopRecoveryPending || event.desktopRecoverySettled) && !event.desktopReviewPending
      || event.type === 'desktop_completion_review' && event.completed === true && !reviewActive(event.review))
    && suggestionFlags(appliedAuthData).next) {
    predictedTurns.finish(queueWorker, queueWorker.state.sessionId, suggestionTurn(queueWorker.messages));
  }
  if (event.type === 'desktop_runtimes') { browser?.sync(); pluginSidebar?.sync(); pluginFrontendIpc?.closeInvalid(); }
  if (queueWorker && !queueWorker.nativeStepExtension?.market) frontendAgent.event(queueWorker, event);
  if (queueWorker && !queueWorker.nativeStepExtension?.market && !queueWorker.remoteAttached) {
    const state = pluginActivity(queueWorker, event);
    if (state && queueWorker === runtimes.active && !sessionDraft) frontendBroker.activity(state);
    if (state) frontendBroker.refreshActivity();
  }
  if (event.type === 'desktop_runtimes') {
    const selected = runtimes.active;
    if (selected && !selected.nativeStepExtension?.market && !sessionDraft && !selected.remoteAttached) frontendBroker.activity(activityState(selected));
    frontendBroker.refreshActivity();
  }
  notifications.handle(event);
  if (event.desktopHookRunId) {
    const { desktopHookRunId: _runId, ...publicEvent } = event;
    event = publicEvent;
  }
  if (taskbarBadge) {
    if (event.type === 'desktop_task_completed' && event.sessionId) taskbarBadge.complete(event.sessionId);
    else if (event.type === 'agent_start') {
      const sessionId = runtimes.workers.get(event.runtimeId)?.state?.sessionId;
      if (sessionId) taskbarBadge.clear(sessionId);
    } else if (event.type === 'desktop_runtimes') taskbarBadge.sync();
  }
  if (event.type === 'desktop_task_completed') event = { ...event, playSound: preferences.completionSound === true };
  if (queueWorker && event.type === 'desktop_permission' && queueWorker.permissionPreset !== 'full-access')
    browser?.revokePersistentHandoff(queueWorker.id);
  if (queueWorker && previewTurnEnded(event)) {
    localPreviewRuns.delete(queueWorker);
    goalPreviewRuns.delete(queueWorker);
    browser?.stopPlaywright(queueWorker.id, event.type !== 'desktop_exit' && queueWorker.permissionPreset === 'full-access');
  }
  if (event.type === 'desktop_btw') {
    if (queueWorker) btw.event(queueWorker, event);
    return;
  }
  if (queueWorker) {
    remote.runtimeEvent(queueWorker, event);
    externalTasks.event(queueWorker, event);
  }
  const modelChanged = queueWorker && event.type === 'message_start' && event.message?.role === 'user'
    && modelSelections.delivered(queueWorker, submittedInputContent(event.message), event.message.timestamp);
  const consumed = queueWorker && event.type === 'message_start' && event.message?.role === 'user'
    && pendingMessages.delivered(queueWorker, submittedInputContent(event.message), event.message.timestamp, false);
  if (queueWorker && event.message?.role === 'user') {
    event.message = pendingMessages.decorate(queueWorker, event.message);
    queueWorker.messages = queueWorker.messages.map(message => pendingMessages.decorate(queueWorker, message));
  }
  if (event.type === 'agent_end' && !event.desktopRecoveryPending || event.desktopRecoverySettled) {
    const worker = runtimes.workers.get(event.runtimeId);
    if (worker?.state?.sessionId && !worker.failed && !worker.interrupted) {
      const sessionId = worker.state.sessionId;
      const entries = conversationEntries(worker.messages).filter(entry => entry.type === 'response');
      if (!entries.length) return;
      // Start every capture in this batch immediately, then aggregate them into one
      // promise so `turnUndo` keeps awaiting the whole batch rather than one entry.
      const batch = Promise.all(entries.map(entry => undoStore.capture(sessionId, worker.cwd, entry.items).catch(() => {})))
        .then(() => undefined);
      undoCaptures.set(worker.id, batch);
      void batch.finally(() => {
        if (undoCaptures.get(worker.id) === batch) undoCaptures.delete(worker.id);
        emit({ type: 'desktop_undo_ready', runtimeId: worker.id });
      });
    }
  }
  if (event.type === 'desktop_exit') void crashLog.record('runtime-exit', new Error('Step Code runtime exited unexpectedly'), event.details ?? {});
  emit(event);
  if (modelChanged) publishModelSelection(queueWorker!);
  // Deliver the authoritative message before publishing the newer queue revision.
  if (consumed) pendingMessages.publish(queueWorker!);
  if (queueWorker) pendingMessages.runtimeEvent(queueWorker, event);
}, residentConfigurable || residentRequested ? receive => residentRuntime?.create(receive)
  ?? new RpcProcess(receive, 256 * 1024 * 1024, true, windowsJobVerifier) : undefined, {
  windowsJobVerifier,
  nativeStepMarket: nativeStepMarket ? target => nativeStepMarket.launch({ ...target, local: target.local && !preparingExternal }) : undefined,
  nativeStepExtension: nativeStepProfile ? target => nativeStepProfile.launch(target) : undefined,
  stopResident: async () => { await residentRuntime?.stopEmpty(); },
  desktopHookAllowed: worker => !worker.nativeStepExtension && !externallyOwned(worker) && !quitting && !quitPending && !updateInstalling,
  desktopHookEpoch: () => hooks.epoch,
  desktopHookEvent: runtimeHookEvent,
  desktopHookPacket: (worker, transport, event) => !worker.nativeStepExtension && desktopHookBridge.receive(worker, transport, event),
  desktopHookQueueRejected: (worker, receipt) => { pendingMessages.rejected(worker, receipt); },
  desktopHookOpened: worker => { if (!worker.nativeStepExtension) openRuntimeHooks(worker); },
  desktopHookBeforeSubmit: async (worker, origin) => {
    if (!worker.nativeStepExtension) await desktopHookBridge.ensureAdmission(worker, origin);
  },
  desktopHookExternalApproval: worker => externalTasks.retains(worker) || !!workerSessions.approvalOwner(worker, true),
  desktopHookLocalGoalApproval: (worker, transport) => desktopHookBridge.issueLocalGoalApproval(worker, transport),
  backgroundAvailable: () => runtimeManifest.patches?.includes('desktop-subagent-redaction') === true,
  backgroundCommandsAvailable: () => runtimeManifest.patches?.includes('desktop-background-command-state') === true,
  retain: worker => worker.mobileProposal || worker.cronGated || worker.id === miniView.runtimeId || openingSessions.has(worker.state?.sessionId ?? '')
    || miniNavigation.pending(worker.state?.sessionId) || externalPreparing.has(worker) || externalTasks.retains(worker)
    || workerSessions.retains(worker) || projectMemory.learningFrom(worker),
  event: (worker, event) => {
    if (worker.nativeStepExtension?.market) return conversationTiming.event(worker, event);
    event = workerSessions.event(worker, event);
    try {
      cronHistory.event(worker, event, sessionOwnedCron);
      if (['agent_end', 'desktop_exit'].includes(event.type)) emit({ type: 'desktop_cron_changed' });
    } catch (error) {
      if (sessionOwnedCron) failedCronHistoryProjects.add(cronWorkspaceKey(worker.cwd));
      else cronHistoryFailed = true;
      void crashLog.record('cron-history', error);
    }
    if (!sessionOwnedCron && event.type === 'desktop_exit' && !worker.stopping) {
      if (runtimes.isBusy(worker) || hasBackgroundWork(worker) || worker.queued || worker.launch?.goal?.status === 'active')
        void cronAutomatic.block(worker.cwd).then(() => emit({ type: 'desktop_cron_changed' }))
          .catch(error => crashLog.record('cron-auto-recovery', error));
      else setTimeout(() => void tryAutomaticCron(worker.cwd), 1000).unref();
    }
    if (event.type === 'tool_execution_end' && event.toolName === 'cron_create') {
      if (sessionOwnedCron) emit({ type: 'desktop_cron_changed' });
      else void cronBindings.created(worker.cwd, worker.state?.sessionId, event).then(changed => {
        if (changed) emit({ type: 'desktop_cron_changed' });
      }).catch(error => { void crashLog.record('cron-association', error); });
    }
    usageEstimates.event(worker, event);
    if (['message_end', 'agent_end'].includes(event.type)) event = { ...event, desktopEstimate: usageEstimates.summary(worker) };
    workflowBindings.event(worker.state?.sessionId, event);
    return conversationTiming.event(worker, event);
  },
  messages: async (worker, messages) => {
    if (!worker.state?.sessionId) return messages;
    await modelSelections.load(worker.state.sessionId);
    await usageEstimates.load(worker.state.sessionId);
    return decorateSessionMessages(worker.state.sessionId, worker.cwd, messages);
  },
  beforePrompt: (worker, message) => modelSelections.prepare(worker, message),
  hasRememberedFullAccess: async (cwd, projectTrusted) =>
    await admin.request('has_remembered_full_access', { cwd, projectTrusted }, 3000) === true,
  pluginsReady: async worker => { if (!worker.nativeStepExtension) await pluginHosts.attach(worker); },
  pluginsReset: worker => pluginHosts.invalidate(worker),
  language: () => preferences.language,
  validateWorkspace: validateRuntimeWorkspace,
  instructions: id => preparingExternal ? Promise.resolve({ names: [], prompt: '' }) : codingInstructions(id && `coding:${id}`),
  taskWorkspaceRestored: (worker, task, pending) => taskHookWorkspaces.stage(worker, task, pending),
  canReuseEmpty: worker => !isTaskWorktreePath(worker.cwd) && !outdatedInstructions.has(worker)
    && (!worker.state?.sessionId || !composers.hasInput({ sessionId: worker.state.sessionId }) && projectMemory.canReuse(worker.state.sessionId)),
  // Keep at most two extra idle children when Windows has ample free memory.
  // This is a retention budget, never permission to speculatively start agents.
  idleLimit: () => process.platform === 'win32' && freemem() >= 3 * 1024 ** 3 ? 4 : 2,
  snapshotSettled: recycleSessionRuntimes,
  recoverUndo: async (worker, check) => {
    try { return await undoDrafts.recover(worker, composers, check); }
    catch { void crashLog.record('undo-recovery', new Error('Could not recover undo draft')); }
  },
  stepPlan,
  initializeModel: async (worker, restoring) => {
    const history = restoring ? await worker.rpc.request('get_entries') : undefined;
    if (worker.nativeStepExtension?.market) return;
    let expected = history ? savedSessionModel(history.entries ?? [], history.leafId ?? null) : activeDefaultModel();
    const current = worker.state?.model;
    if (!expected && current && stepPlan() && isStepPreview(current))
      expected = history ? current : defaultModelPreference(current, true);
    await restoreSelectedModel(worker, expected, preferences.language);
  },
  launch: worker => {
    refreshDeclarativeHookWorkspace(worker);
    if (preparingExternal) externalPreparing.add(worker);
    usageEstimates.attach(worker);
    const launch = collaboration.attach(worker);
    return { ...launch, env: { ...launch.env,
      DFSC_WEB_SEARCH_ROUTING: '1',
      DESKTOP_WEB_SEARCH_READY: webSearchReady() ? '1' : '0',
      DFSC_HOOK_BRIDGE_V1: hookExecutionAvailable ? '1' : '0',
      ...(runtimeManifest.patches?.includes('desktop-async-startup') ? { DFSC_ASYNC_STARTUP_V1: '1' } : {}),
      ...(runtimeManifest.patches?.includes('desktop-plugin-host-launch') ? { DFSC_RUNTIME_HOST_V1: '1' } : {}) },
      args: [...launch.args, ...(nativeStepProfile ? ['--no-extensions'] : []), '--extension', join(runtimeRoot, 'project-instructions.mjs'),
        '--extension', join(runtimeRoot, 'runtime-compile-cache.mjs'),
        '--extension', join(runtimeRoot, 'desktop-web-search.mjs')] };
  },
  memoryBind: async worker => { if (!worker.nativeStepExtension) await memoryScopes.bind(worker); },
  memorySubmit: (worker, input) => worker.nativeStepExtension ? undefined : projectMemory.submit(worker, input),
  dispose: worker => {
    projectMemory.dispose(worker);
    desktopHookBridge.cancel(worker, true);
    const target = hookRun.get(worker);
    hookRun.delete(worker);
    hookWorkspace.delete(worker);
    if (target) void target.project.then(ref => { if (ref) hooks.clearRun(ref, target.sessionId, target.runId); });
    localPreviewRuns.delete(worker);
    goalPreviewRuns.delete(worker);
    browser?.stopPlaywright(worker.id);
    sessionTitles.cancel(worker);
    externalPreparing.delete(worker);
    externalTasks.dispose(worker);
    workerSessions.dispose(worker);
    remote.dispose(worker);
    pluginHosts.invalidate(worker);
    btw.dispose(worker);
    conversationTiming.event(worker, { type: 'desktop_exit' });
    usageEstimates.detach(worker);
    collaboration.detach(worker);
    if (worker.status === 'disconnected' && worker.queued) pendingMessages.recover(worker);
    else pendingMessages.clear(worker);
  },
});
function isForegroundSession(sessionId: string) {
  const focused = (view?: BrowserWindow) => Boolean(view && !view.isDestroyed()
    && view.isVisible() && !view.isMinimized() && view.isFocused());
  return !sessionDraft && runtimes.active?.state?.sessionId === sessionId && focused(window)
    || !miniView.draft && miniView.worker?.state?.sessionId === sessionId && focused(miniChat?.window);
}
const taskbarBadge = process.platform === 'darwin' ? new TaskbarBadge({
  foreground: isForegroundSession,
  archived: id => preferences.archivedSessionIds?.includes(id) ?? false,
  apply: count => {
    try {
      if (backgroundAcceptance || !app.isReady() || !app.dock) return false;
      app.dock.setBadge(completionBadgeText(count));
      return true;
    } catch { return false; }
  },
}) : undefined;
const notifications = new DesktopNotifications({
  preferences: () => preferences,
  workers: () => runtimes.workers,
  foreground: isForegroundSession,
  create: options => {
    // Probing Windows toasts registers shell state. Only hosted source CI exercises
    // it from an isolated profile, using the isolated shell identity above.
    const hostedSourceAcceptance = sourceRelease && acceptanceMode === 'isolated-ci';
    if (backgroundAcceptance || (isolatedWindowsShell && !hostedSourceAcceptance) || residentDaily
      || !Notification.isSupported()) return undefined;
    return new Notification(process.platform === 'win32' ? options : {
      ...options, icon: app.isPackaged ? join(process.resourcesPath, 'icon.png') : resolve('build/icon.png'),
    });
  },
  open: (sessionId, kind) => {
    if (quitting || quitPending) return;
    showMainWindow();
    const contents = window?.webContents;
    if (!contents || contents.isDestroyed()) return;
    const send = () => {
      if (!quitting && !contents.isDestroyed())
        contents.send('runtime-event', { type: 'desktop_notification_open', sessionId, kind });
    };
    if (contents.isLoadingMainFrame()) contents.once('did-finish-load', send);
    else send();
  },
});
const hooks = new HooksService({
  root: app.getPath('userData'),
  projects: () => hookProjects.list(),
  projectTrusted: ref => hookProjects.trusted(ref),
  plugins: instances => capabilityService.hookInstallations(instances),
  notify: ({ sessionId, runId, isCurrent }) => {
    const owner = [...runtimes.workers.values()].find(worker => worker.state?.sessionId === sessionId
      && runtimes.ownsDesktopHookRun(worker, runId, true));
    return owner && isCurrent() ? notifications.hookCompletion(owner.id, sessionId, runId) : 'suppressed';
  },
});
const hookRunners = new HookRunners(nodePath, join(app.getPath('userData'), 'desktop-plugins', 'hook-execution'),
  { interpreterSha256: hookExecutionAvailable ? runtimeManifest.nodeSha256 : undefined,
    windowsHookJobSha256: runtimeManifest.windowsHookJobSha256 });
const hookRuntime = new HookRuntimeService({
  root: app.getPath('userData'), supported: hookExecutionAvailable, runners: hookRunners,
  projects: () => hookProjects.list(), projectRoot: ref => hookProjects.authorizedRoot(ref),
  plugins: instances => capabilityService.hookInstallations(instances),
  notify: (owner, eventId) => {
    const worker = [...runtimes.workers.values()].find(value => value.state?.sessionId === owner.rawSessionId);
    return worker && owner.current() ? notifications.hookActivity(worker.id, owner.rawSessionId, eventId) : 'suppressed';
  },
});
const desktopHookBridge = new DesktopHookBridge({
  service: hookRuntime,
  current: (worker, transport) => !quitting && !quitPending && !updateInstalling
    && worker.status === 'connected' && worker.rpc === transport && runtimes.workers.get(worker.id) === worker
    && (!taskHookWorkspaces.required(worker) || !!taskHookWorkspaces.current(worker)),
  ownership: worker => externallyOwned(worker) ? 'external' : worker.remoteAttached ? 'remote' : 'local',
  externalApprovalOwner: worker => externalTasks.retains(worker),
  localSessionApproval: (worker, submitting) => workerSessions.approvalOwner(worker, submitting),
  workspace: runtimeHookWorkspace,
  registered: runtimeHookRegistered,
  requiredWorkspace: worker => taskHookWorkspaces.required(worker),
  interactive: worker => {
    const visible = (view?: BrowserWindow) => Boolean(view && !view.isDestroyed() && view.isVisible() && !view.isMinimized());
    return !externallyOwned(worker) && ((!sessionDraft && runtimes.active === worker && visible(window))
      || (!miniView.draft && miniView.worker === worker && visible(miniChat?.window)));
  },
  approve: (worker, request, signal) => runtimes.confirm(worker, request.title, request.message, signal, undefined, request),
  category: hookToolCategory,
});
async function hookPluginRef(input: unknown) {
  const ref = text(input, 80);
  let installed = capabilityService.hookPluginRef(ref);
  if (!installed) {
    await hooks.refreshPlugins();
    installed = capabilityService.hookPluginRef(ref);
  }
  if (!installed) throw new Error('hooks:stale-plugin');
  return installed;
}

function hookAdminDialog(current: () => boolean) {
  const active = () => {
    if (!current() || !window || window.isDestroyed() || quitting || quitPending || updateInstalling || transition) hookFail('unavailable');
  };
  const zh = preferences.language === 'zh';
  return {
    active,
    pick: async (kind: 'script' | 'executable') => {
      active();
      const value = await dialog.showOpenDialog(window, {
        title: kind === 'script' ? (zh ? '选择可信本地 Hook 脚本' : 'Choose a trusted local Hook script')
          : (zh ? '选择配方可执行文件' : 'Choose the recipe executable'),
        properties: ['openFile'],
        ...(kind === 'script' ? { filters: [{ name: 'CommonJS', extensions: ['cjs'] }] }
          : process.platform === 'win32' ? { filters: [{ name: 'Executable', extensions: ['exe'] }] } : {}),
      });
      active();
      return value.canceled ? undefined : value.filePaths[0];
    },
    confirm: async (message: string, detail: string) => {
      active();
      const answer = await dialog.showMessageBox(window, { type: 'warning', title: zh ? 'Desktop Hooks 授权' : 'Desktop Hooks authorization',
        message, detail, buttons: zh ? ['取消', '确认'] : ['Cancel', 'Confirm'], defaultId: 0, cancelId: 0, noLink: true });
      active();
      if (answer.response !== 1) hookFail('cancelled');
    },
    zh,
  };
}

async function hookProjectLabel(ref: string) {
  const project = (await hookProjects.list()).find(item => item.ref === ref && item.trusted);
  if (!project) hookFail('untrusted-project');
  return project.label;
}

function hookGrantAuthority(current: () => boolean) {
  const ui = hookAdminDialog(current);
  const confirm = async (row: RuntimeScopeRow, protection: boolean, resources: HookResource[], weakening: boolean) => {
    const { zh } = ui, { scope, target } = row;
    const project = await hookProjectLabel(row.projectRef);
    const lines = [
      `${zh ? '项目' : 'Project'}: ${JSON.stringify(project)}`,
      `${zh ? '处理器' : 'Handler'}: ${JSON.stringify(row.name)} / ${scope.id}`,
      `${zh ? '事件与入口' : 'Event and origins'}: ${scope.on} / ${scope.origins.join(', ')}`,
      `${zh ? '匹配、可读字段及可改字段' : 'Match, visible fields and editable fields'}: ${JSON.stringify([scope.match, scope.fields, scope.amend])}`,
      `${zh ? '允许请求的动作' : 'Actions it may request'}: ${JSON.stringify(scope.actions)}`,
      ...resources.map(resource => resource.kind === 'http.postProfile'
        ? `${resource.name}: ${resource.url} ${JSON.stringify(resource.fields)}`
        : `${resource.name}: ${JSON.stringify([resource.executable, ...resource.args])}`),
      protection ? (zh ? '强制保护：处理器失效时，匹配的操作仍会被阻止。' : 'Required protection: matching operations stay blocked if the handler becomes unavailable.') : '',
      weakening ? (zh ? '确认后会关闭此范围原来的强制保护。' : 'This confirmation removes the existing required protection for this scope.') : '',
    ];
    if (target.source === 'local') {
      const { script } = target;
      lines.push(zh ? '不是系统沙箱。代码以当前用户运行，可以访问此用户能访问的文件和网络。'
        : 'This is not an OS sandbox. The script runs as your user and can access files and networks available to that user.',
      `Script: ${JSON.stringify(script.path)}`, `SHA-256: ${script.sha256}`,
      `Node: ${JSON.stringify(script.interpreter.path)}\nSHA-256: ${script.interpreter.identity}`, `Arguments: ${JSON.stringify(script.args)}`);
    } else lines.push(`Package SHA-256: ${target.fingerprint}`);
    await ui.confirm(zh ? '允许此处理器在该项目运行？' : 'Authorize this handler for this project?', lines.filter(Boolean).join('\n'));
  };
  return { confirm, assertActive: ui.active };
}
function acquirePluginRuntimeMutation() {
  if (cronWakeLaunches.busy) throw new Error('capability:scheduled-work');
  settingsMutation = true;
  return () => { settingsMutation = !capabilityService.runtimeAvailable; flushBindingNotifications(); };
}
const remoteMaintenance = {
  maintenanceBlocker: (worker: SessionRuntime) => remote.maintenanceBlocker(worker),
  pauseForMaintenance: (worker: SessionRuntime) => remote.pauseForMaintenance(worker),
};
const pluginUpdates = new PluginUpdateCoordinator({
  root: dataRoot, pool: runtimes, gate: capabilityGate,
  check: input => capabilityService.preflightUpdate(input),
  mutate: (input, guard, checked, frontendProgress) =>
    capabilityService.mutate({ action: 'plugin-update', ...input }, guard, { ...checked, frontendProgress }),
  assertAvailable: () => {
    if (settingsMutation || speechSaving || undoBusy || transition || updateInstalling || quitting || quitPending
      || providerSettingsPending || providerApplyFailed || miniNavigation.busy) throw new Error('capability:busy');
    if (!capabilityService.available || !capabilityService.runtimeAvailable) throw new Error('capability:management-unavailable');
  },
  acquire: acquirePluginRuntimeMutation,
  external: worker => externallyOwned(worker),
  remote: remoteMaintenance,
  canRestore: () => capabilityService.runtimeAvailable,
  restore: lease => runtimes.restoreAfterUpdate(lease, nodePath, join(runtimeRoot, 'step/dist/bundle/step.js'), restoreEnvironment(lease.worker)),
  refreshed: async () => {
    await refreshThemePacks();
    emit({ type: 'desktop_plugin_catalog_changed' });
    window.webContents.send('runtime-event', { type: 'desktop_theme_packs', packs: themePacks.packs, preferences });
  },
});
const pluginRemovals = new PluginUpdateCoordinator<PluginRemovalRequest>({
  root: dataRoot, pool: runtimes, gate: capabilityGate,
  recordName: 'removal-operation.json', mutationFailureUncertain: true,
  check: input => capabilityService.preflightRemoval(input),
  mutate: (input, guard, checked, frontendProgress) => capabilityService.remove(input, guard, checked, frontendProgress),
  assertAvailable: () => {
    if (settingsMutation || speechSaving || undoBusy || transition || updateInstalling || quitting || quitPending
      || providerSettingsPending || providerApplyFailed || miniNavigation.busy) throw new Error('capability:busy');
    if (!capabilityService.available || !capabilityService.runtimeAvailable) throw new Error('capability:management-unavailable');
  },
  acquire: acquirePluginRuntimeMutation,
  external: worker => externallyOwned(worker),
  remote: remoteMaintenance,
  canRestore: () => capabilityService.runtimeAvailable,
  restore: lease => runtimes.restoreAfterUpdate(lease, nodePath, join(runtimeRoot, 'step/dist/bundle/step.js'), restoreEnvironment(lease.worker)),
  refreshed: async () => {
    await refreshThemePacks();
    emit({ type: 'desktop_plugin_catalog_changed' });
    window.webContents.send('runtime-event', { type: 'desktop_theme_packs', packs: themePacks.packs, preferences });
  },
});
const pluginHostProvider = new StepPluginHostProvider(runtimes, () => appliedAuthData,
    () => officialAccountChanging || quitting || quitPending,
    (input, init) => net.fetch(input instanceof URL ? input.href : String(input), init),
    details => crashLog.record('plugin-host-image-provider', new Error('Plugin host image provider failed'), details));
const frontendAllowance = new AccountAllowanceService(() => appliedAuthData,
  (input, init) => net.fetch(input instanceof URL ? input.href : String(input), init));
const frontendAgent = new PluginFrontendAgent(runtimes);
const frontendArtifacts = new PluginFrontendArtifacts(join(app.getPath('userData'), 'plugin-frontend-artifacts'));
let frontendConsentPending = false;
const pluginPolicies = new PluginPermissions(dataRoot, undefined, scope => localFrontendPermission(scope.capability)
  || sharedStepAccount(appliedAuthData, scope)
  || scope.capability === 'model.text' && textChoices(appliedAuthData).some(({ target }) => target.accountId === scope.accountId
    && target.channel === scope.channel && target.region === scope.region && target.model === scope.model));
let backgroundOfferPending = false;
const backgroundPresentation = (viewId: string) =>
  !quitting && !quitPending && !settingsMutation && !updateInstalling && !capabilityGate.active
    && window && !window.isDestroyed() && window.isVisible() && !window.isMinimized()
    ? pluginSidebar?.visiblePresentation(viewId) : undefined;
const frontendBroker: PluginFrontendBroker = new PluginFrontendBroker(async (binding, permission, description, signal, scope, advance) => {
  if (!binding.current() || window.isDestroyed() || !backgroundAcceptance && !window.isVisible()) return false;
  if (permission === backgroundPermission && !backgroundPresentation(binding.viewId)) throw new FrontendFailure('STALE_CONTEXT');
  if (frontendConsentPending) throw new FrontendFailure('BUSY');
  const zh = preferences.language === 'zh';
  const local = localFrontendPermission(permission);
  const usage = local ? (zh ? '本机插件权限，不调用模型。' : 'Local plugin access. No model calls.') : permission.startsWith('model.')
    ? zh ? '这次调用可能计费；不会自动切换账号或渠道。' : 'This request may incur charges. The account and billing route will not change.'
    : permission.startsWith('account.')
      ? zh ? '只读授权，不允许调用模型。' : 'Read only; no model calls.'
      : zh ? '仅允许执行下方这一次操作。' : 'Allow only the operation shown below.';
  frontendConsentPending = true;
  try {
    const remember = local ? (zh ? '仅本次指本次连接，直到取消或关闭页面。持续允许后，此入口可以自动重新连接。'
      : 'Once lasts until cancellation or page close. Remembered access allows this entry to reconnect automatically.') : scope && (zh
      ? `来源：${scope.caller === 'agent' ? 'Agent 交接' : '插件前端'}。持续允许覆盖此安装、工作区和账户下相同能力及模型的后续请求，包括页面自动发起的请求。`
      : `Source: ${scope.caller === 'agent' ? 'Agent handoff' : 'plugin frontend'}. Continuing access includes automatic page requests for this installation, workspace, account, capability and model.`);
    const result = await dialog.showMessageBox(window, {
      type: 'question', title: zh ? '插件前端授权' : 'Plugin frontend permission',
      message: `${binding.label} (${binding.pluginId}/${binding.entry}) · ${permission}`,
      detail: `${advance ? zh ? '仅申请权限。后续请求可能消耗额度。' : 'Permission only. Future requests may incur charges.' : usage}\n${remember ?? ''}\n${description}`,
      buttons: advance ? zh ? ['取消', '本次运行允许', '允许并记住', '禁止'] : ['Cancel', 'Until quit', 'Always allow', 'Block']
        : scope ? zh ? ['取消', '仅本次', '本次运行允许', '允许并记住', '禁止']
        : ['Cancel', 'Allow once', 'Until quit', 'Always allow', 'Block']
        : zh ? ['拒绝', '允许'] : ['Deny', 'Allow'], defaultId: 0, cancelId: 0, signal,
    });
    if (advance) return (['cancel', 'session', 'allow', 'deny'] as const)[result.response] ?? 'cancel';
    if (scope) return (['cancel', 'once', 'session', 'allow', 'deny'] as const)[result.response] ?? 'cancel';
    return result.response === 1;
  } finally { frontendConsentPending = false; }
}, (binding, request, agentRequest) => {
  if (request.permission === backgroundPermission) {
    const source = binding.backgroundSource;
    if (!source || source.pluginId !== binding.pluginId || source.instance !== binding.instance
      || !source.current()) throw new FrontendFailure('UNAVAILABLE');
    const input = backgroundIntent(request.input);
    const presentation = backgroundPresentation(binding.viewId);
    const current = () => presentation && binding.current() && source.current()
      && backgroundPresentation(binding.viewId) === presentation;
    if (!current()) throw new FrontendFailure('STALE_CONTEXT');
    const zh = preferences.language === 'zh';
    if (input.operation === 'restore') {
      if (!pluginBackground.owned(input.revision, source)) throw new FrontendFailure('STALE_CONTEXT');
      return {
        description: '',
        prepareDescription: async () => {
          if (!current() || !pluginBackground.owned(input.revision, source)) throw new FrontendFailure('STALE_CONTEXT');
          return zh ? '停止此插件背景，恢复个人或主题背景。' : 'Stop this plugin background and restore your personal or theme background.';
        },
        invoke: async signal => {
          signal.throwIfAborted();
          if (!current() || !pluginBackground.owned(input.revision, source)) throw new FrontendFailure('STALE_CONTEXT');
          pluginBackground.clear(state => state.revision === input.revision);
          return { restored: true };
        },
      };
    }
    const kind = input.format === 'mp4' ? 'video' : 'image';
    if (!permitsPluginBackground(kind)) throw new FrontendFailure('UNAVAILABLE');
    if (backgroundOfferPending) throw new FrontendFailure('BUSY');
    const previous = backgroundState, theme = preferences.theme;
    const unchanged = () => current() && backgroundState === previous && preferences.theme === theme && permitsPluginBackground(kind);
    let candidate: Awaited<ReturnType<typeof snapshotBackground>> | undefined;
    let disposed = false;
    backgroundOfferPending = true;
    return {
      description: '',
      prepareDescription: signal => pluginBackground.track((async () => {
        const captured = await snapshotBackground(source.claim(input.offer), input, app.getPath('userData'), decodeThemeImage, signal);
        if (disposed || signal.aborted || !unchanged()) {
          await captured.dispose();
          throw new FrontendFailure('STALE_CONTEXT');
        }
        candidate = captured;
        const details = `${input.title}\n${input.format.toUpperCase()} · ${(captured.size / 1048576).toFixed(2)} MiB`;
        return zh ? `将以下插件素材暂时设为工作区和 MiniChat 背景？\n${details}\n原有个人背景不会修改。`
          : `Use this plugin asset as the temporary workspace and MiniChat background?\n${details}\nYour personal background will not be changed.`;
      })()),
      invoke: async signal => {
        signal.throwIfAborted();
        if (!candidate || !unchanged()) throw new FrontendFailure('STALE_CONTEXT');
        const accepted = candidate;
        candidate = undefined;
        return { revision: pluginBackground.set(source, input.title, accepted, previous.options) };
      },
      dispose: () => {
        disposed = true;
        backgroundOfferPending = false;
        if (candidate) pluginBackground.track(candidate.dispose());
      },
    };
  }
  if (localFrontendPermission(request.permission)) {
    const zh = preferences.language === 'zh';
    const description = request.permission === 'frontend.channel'
      ? zh ? '与此安装中其他已授权页面互发文本，获知其连接和断开。' : 'Exchange text and connection events with consenting pages of this installation.'
      : request.permission === 'agent.sessions'
        ? zh ? '跨工作区共享所有已连接本地会话的匿名状态和当前选择，不含正文、路径或会话 ID。'
          : 'Share anonymous states and selection across connected local sessions in all workspaces. No text, paths or session IDs.'
        : zh ? '跨工作区跟随当前本地会话，仅共享运行状态。关闭插件工作台后，独立页面仍可接收状态。'
          : 'Follow the selected local session across workspaces. A separate window can keep receiving states after the plugin workbench closes.';
    return { description, invoke: async () => true };
  }
  if (request.permission === 'agent.activity') {
    if (!frontendRecord(request.input) || Object.keys(request.input).length) throw new FrontendFailure('INVALID_REQUEST');
    return {
      description: preferences.language === 'zh'
        ? '共享当前本地会话的运行状态，直到取消、切换会话或关闭页面。不包含正文、参数和路径。'
        : 'Share activity until cancelled, switched or closed. No conversation text, arguments or paths.',
      invoke: async () => ({ subscribed: true }),
    };
  }
  if (request.permission === 'frontend.open') {
    const input = request.input, ref = binding.ref;
    if (!frontendRecord(input) || Object.keys(input).length !== 2 || typeof input.entry !== 'string'
      || !/^[a-zA-Z0-9_-]{1,64}$/u.test(input.entry) || `static:${input.entry}` === binding.entry
      || input.surface !== 'window' && input.surface !== 'floating') throw new FrontendFailure('INVALID_REQUEST');
    const { entry, surface } = input;
    const fronts = pluginFrontends, parent = window;
    if (!ref || !fronts) throw new FrontendFailure('UNAVAILABLE');
    const revision = fronts.revision;
    return {
      description: preferences.language === 'zh' ? `打开此插件的${surface === 'floating' ? '浮窗' : '窗口'}：${entry}`
        : `Open this plugin's ${surface}: ${entry}`,
      invoke: async signal => {
        const current = () => !signal.aborted && binding.current() && !settingsMutation && !updateInstalling
          && !capabilityGate.active && !parent.isDestroyed() && fronts.revision === revision;
        if (!current()) throw new FrontendFailure('STALE_CONTEXT');
        const target = await capabilityService.frontendTarget(ref, entry);
        if (!current() || target.instance !== binding.instance || target.fingerprint !== binding.fingerprint
          || target.pluginId !== binding.pluginId) throw new FrontendFailure('STALE_CONTEXT');
        if (!target.entry.surfaces.includes(surface)) throw new FrontendFailure('UNDECLARED');
        await fronts.open(target, surface, parent, current, undefined,
          frontendAttachment(ref, target, `static:${entry}`, `${target.plugin} · ${target.entry.title}`, target.entry.host, surface));
        return { opened: true };
      },
    };
  }
  if (request.permission === 'agent.frontend') {
    const result = frontendResult(request.input);
    const respond = frontendBroker.response(binding.viewId, result.job, result.artifact);
    const { job: _job, artifact: _artifact, ...value } = result;
    const description = JSON.stringify({ ...value, ...(respond.bytes && { generatedWavBytes: respond.bytes.length }) });
    return {
      description: `Return this result to the Agent operation in the current conversation:\n${description}`,
      invoke: async signal => {
        if (respond.bytes) {
          await frontendArtifacts.deliver(respond.bytes, () => !signal.aborted && respond.current(),
            file => respond({ ...value, attachments: [file] }));
        } else respond(value);
        return { delivered: true };
      },
    };
  }
  if (request.permission.startsWith('agent.'))
    return frontendAgent.operation(request, runtimes.active, binding.current,
      `${binding.label} (${binding.pluginId}/${binding.entry})`, async signal => {
      const result = await dialog.showOpenDialog(window, {
        title: preferences.language === 'zh' ? '选取交给当前 Agent 的文件' : 'Select files for the current Agent',
        properties: ['openFile', 'multiSelections'],
      });
      signal.throwIfAborted();
      if (result.filePaths.length > 8 || result.filePaths.some(path => path.length > 1024))
        throw new FrontendFailure('INVALID_REQUEST');
      return result.canceled ? [] : result.filePaths;
    });
  return frontendAccountOperation(request, pluginHostAccount(appliedAuthData), runtimes.active,
    pluginHostProvider, frontendAllowance, providerFetch, preferences.language, binding.pluginId, () => appliedAuthData,
    JSON.stringify([binding.instance, binding.fingerprint, binding.entry, binding.workspace, binding.viewId, agentRequest]));
}, pluginPolicies, () => emit({ type: 'desktop_plugin_permissions_changed' }));

async function frontendBindings(binding: FrontendBinding, input: unknown, current: () => boolean):
  Promise<import('../src/plugin-frontend-capabilities.mjs').FrontendReply> {
  const ref = binding.ref;
  const available = () => current() && !quitting && !quitPending && !settingsMutation && !speechSaving
    && !capabilityGate.active && !updateInstalling && !transition && !undoBusy && !officialAccountChanging;
  if (!ref || !available()) return { ok: false, error: 'STALE_CONTEXT' };
  try {
    const owner = capabilityService.frontendOwner(ref);
    if (owner.instance !== binding.instance || owner.fingerprint !== binding.fingerprint
      || owner.pluginId !== binding.pluginId) return { ok: false, error: 'STALE_CONTEXT' };
    const settings = await capabilityService.hostSettings({ ref }, undefined, true);
    if (!available()) return { ok: false, error: 'STALE_CONTEXT' };
    if (input === undefined) return { ok: true, value: bindingProjection(settings, owner.pluginId) };
    const proposal = bindingProposal(settings, input);
    if (frontendConsentPending || window.isDestroyed() || !backgroundAcceptance && !window.isVisible()) return { ok: false, error: 'BUSY' };
    const zh = preferences.language === 'zh';
    frontendConsentPending = true;
    try {
      const result = await dialog.showMessageBox(window, {
        type: 'question', message: zh ? '允许插件更改模型来源？' : 'Allow plugin to change model sources?',
        detail: [`${binding.pluginId} / ${binding.entry}`, proposal.mode,
          ...(proposal.accountTicket ? [`Step ${settings.account?.channel} · ${settings.account?.region}`] : []),
          ...Object.entries(proposal.models ?? {}).map(([capability, model]) => {
            const option = settings.textChoices?.find(c => c.selector === model);
            return `${capability}: ${option ? textOptionLabel(option, zh) : model}`;
          }),
          ...(proposal.independentCapabilities ?? []).map(id => `${id}: ${zh ? '独立配置' : 'Independent'}`),
          zh ? '可能改变后续数据去向与计费。仅保存配置，不授予权限，不自动重启。'
            : 'Future data destinations and billing may change. Saves only, without granting access or restarting.'].join('\n'),
        buttons: zh ? ['取消', '保存配置'] : ['Cancel', 'Save settings'], defaultId: 0, cancelId: 0,
      });
      if (result.response !== 1) return { ok: false, error: 'DENIED' };
    } finally { frontendConsentPending = false; }
    if (!available()) return { ok: false, error: 'STALE_CONTEXT' };
    const release = acquirePluginRuntimeMutation();
    try {
      await guardIdle({ stopHost: false });
      if (!current()) return { ok: false, error: 'STALE_CONTEXT' };
      const saved = await capabilityService.hostSettings({ ref }, proposal, true, current);
      return current() ? { ok: true, value: bindingProjection(saved, owner.pluginId) } : { ok: false, error: 'STALE_CONTEXT' };
    } finally { release(); await pluginHosts.resumeDeferred(); }
  } catch (error) {
    const message = String(error);
    return { ok: false, error: message.includes('stale-configuration') ? 'CONFLICT'
      : message.includes('invalid') || message.includes('INVALID_REQUEST') ? 'INVALID_REQUEST'
      : message.includes('incomplete') || message.includes('committed-unverified') ? 'INCOMPLETE' : 'UNAVAILABLE' };
  }
}

function frontendAttachment(ref: string, target: { pluginId: string; instance: string; fingerprint: string; backgroundSource?: BackgroundSource },
  entry: string, label: string, declaration: FrontendCapabilities | undefined, surface = 'sidebar'): FrontendAttachment | undefined {
  const bridge = pluginFrontendIpc;
  if (!bridge || !declaration) return;
  const worker = runtimes.active, rpc = worker?.rpc, sessionId = worker?.state?.sessionId;
  const owner = browserOwner(sessionDraft, worker);
  const cwd = sessionDraft?.workspace ?? worker?.cwd ?? preferences.workspace;
  const account = pluginHostAccount(appliedAuthData);
  const credential = appliedAuthData.step;
  const independent = surface !== 'sidebar' && entry.startsWith('static:')
    && declaration.permissions.some(localFrontendPermission)
    && !declaration.bindings && !declaration.storage
    && declaration.permissions.every(p => localFrontendPermission(p) || p === 'frontend.open');
  const current = () => !quitting && !quitPending && !officialAccountChanging
    && (independent || owner === browserOwner(sessionDraft, runtimes.active)
    && cwd === (sessionDraft?.workspace ?? runtimes.active?.cwd ?? preferences.workspace)
    && worker === runtimes.active && rpc === worker?.rpc && sessionId === worker?.state?.sessionId
    && (!worker || worker.status === 'connected' && !worker.stopping))
    && credential === appliedAuthData.step && (!account || !!pluginHostAccount(appliedAuthData));
  return (id, contents, address) => {
    if (!current()) throw new Error('capability:stale');
    const keys = new WeakMap<SessionRuntime, { session: string; key: string }>();
    const eligible = (w: SessionRuntime) => !!w.state?.sessionId && w.status === 'connected' && !w.stopping
      && !w.nativeStepExtension?.market && !w.remoteAttached && !w.mobileProposal && !w.mutating && !w.cronGated && !hasScheduledCron(w.cron) && !externallyOwned(w);
    const binding: FrontendBinding = { pluginId: target.pluginId, instance: target.instance, fingerprint: target.fingerprint,
      surface, snapshot: multi => {
        const selected = !sessionDraft && runtimes.active && eligible(runtimes.active) ? runtimes.active : undefined;
        return { connected: !!selected, state: selected ? activityState(selected) : 'idle',
          ...(multi && { sessions: [...runtimes.workers.values()].filter(eligible).map(w => {
            const session = w.state!.sessionId!;
            if (keys.get(w)?.session !== session) keys.set(w, { session, key: randomUUID() });
            return { key: keys.get(w)!.key, active: w === selected, state: activityState(w) };
          }) }) };
      },
      activityCurrent: () => current() && !!worker && !!rpc && !!sessionId && !!cwd && !sessionDraft
        && !worker.nativeStepExtension?.market && !worker.remoteAttached && !worker.mutating && worker.cwd === cwd,
      backgroundSource: target.backgroundSource, ref, viewId: id, entry, label, declaration, current, emit: () => {},
      textChoices: () => textChoices(appliedAuthData),
      workspace: cwd ? pathKey(cwd) : undefined,
      ...(account && { readScope: { accountId: account.binding.id,
        channel: account.binding.channel, region: account.binding.region, workspace: cwd ? pathKey(cwd) : '' } }) };
    bridge.attach(id, contents, address, binding);
  };
}

async function openFrontendForAgent(source: SessionRuntime, data: Record<string, unknown>,
  parentSignal: AbortSignal | undefined, authorized: () => boolean) {
  const sessionId = source.state?.sessionId, rpc = source.rpc, cwd = source.cwd, dock = pluginSidebar;
  if (data.operation === 'respond') {
    if (!frontendRecord(data) || Object.keys(data).some(key => !['action', 'operation', 'result'].includes(key))
      || !sessionId || !authorized() || source !== runtimes.active || !source.runActive || source.stopping
      || source.mutating || source.remoteAttached || quitting || quitPending)
      throw new Error('No active plugin frontend delivery');
    return frontendAgent.respond(source, data.result, parentSignal ?? AbortSignal.timeout(60_000), async (plugin, value, lifetime) => {
      if (!authorized() || !window.isVisible() || frontendConsentPending) throw new FrontendFailure('BUSY');
      const zh = preferences.language === 'zh';
      frontendConsentPending = true;
      try {
        const answer = await dialog.showMessageBox(window, {
          type: 'question', title: zh ? '允许将此结果返回插件？' : 'Allow returning this result to the plugin?',
          message: plugin,
          detail: JSON.stringify(value, null, 2),
          buttons: zh ? ['拒绝', '允许'] : ['Deny', 'Allow'], defaultId: 0, cancelId: 0,
          signal: AbortSignal.any([lifetime, AbortSignal.timeout(60_000)]),
        });
        return authorized() && answer.response === 1;
      } finally { frontendConsentPending = false; }
    });
  }
  if (!dock || !sessionId || !frontendRecord(data) || Object.keys(data).some(key => !['action', 'operation', 'pluginId', 'entry', 'fields'].includes(key))
    || typeof data.pluginId !== 'string' || !/^[\w-]{1,100}$/u.test(data.pluginId)
    || typeof data.entry !== 'string' || !/^[\w-]{1,64}$/u.test(data.entry)
    || (data.operation !== 'open' && data.operation !== 'update' && data.operation !== 'request'))
    throw new Error('Invalid plugin frontend request');
  const signal = AbortSignal.any([AbortSignal.timeout(120_000), ...(parentSignal ? [parentSignal] : [])]);
  const context = dock.snapshot().context;
  const current = () => !signal.aborted && authorized()
    && !quitting && !quitPending && !updateInstalling && !settingsMutation && !capabilityGate.active
    && pluginSidebar === dock && dock.snapshot().context === context && runtimes.active === source
    && source.rpc === rpc && source.cwd === cwd && source.state?.sessionId === sessionId
    && source.status === 'connected' && source.runActive && !source.remoteAttached
    && !source.stopping && !source.mutating && !source.cronGated && !hasScheduledCron(source.cron)
    && !frontendAgent.fromFrontend(source);
  if (!current()) throw new Error('The frontend tool requires a local foreground Agent turn');
  const fields = frontendFields(data.fields ?? {});
  const catalog = await capabilityService.desktopCatalog();
  const plugin = catalog.plugins.find(plugin => plugin.id === data.pluginId);
  const pkg = plugin?.package;
  const webui = data.entry === 'webui', entry = pkg?.frontends?.find(entry => entry.id === data.entry);
  const host = webui ? pkg?.webui?.host : entry?.host;
  if (!plugin || !pkg || pkg.provenance !== 'recorded' || !host?.permissions.includes('agent.frontend')
    || !webui && !entry?.surfaces.includes('sidebar')) throw new Error('The verified plugin does not declare this frontend operation');
  const label = `${plugin.name} · ${data.entry}`;
  const zh = preferences.language === 'zh';
  if (!current() || frontendConsentPending) throw new Error('The frontend operation is no longer available');
  frontendConsentPending = true;
  try {
    const answer = await dialog.showMessageBox(window, {
      type: 'question', title: zh ? '允许 Agent 操作插件页面？' : 'Allow Agent to use this plugin frontend?',
      message: `${label} (${plugin.id}/${data.entry})`, detail: `${data.operation}\n${JSON.stringify(fields, null, 2)}`,
      buttons: zh ? ['拒绝', '允许'] : ['Deny', 'Allow'], defaultId: 0, cancelId: 0, signal,
    });
    if (answer.response !== 1) return { delivered: false, reason: 'denied' };
  } finally { frontendConsentPending = false; }
  if (!current()) throw new Error('The session changed while awaiting permission');
  let id: string | undefined;
  if (webui) {
    const target = await capabilityService.webuiOpen(pkg.ref);
    const attach = frontendAttachment(pkg.ref, target, 'managed:webui', label, target.host);
    if (!current() || !attach) throw new Error('The managed frontend changed');
    id = (await dock.openWebui(context, target, current, WebContentsView,
      { preload: join(__dirname, 'plugin-frontend-preload.cjs'), attach })).activeId;
  } else {
    const target = await capabilityService.frontendTarget(pkg.ref, data.entry);
    const attach = frontendAttachment(pkg.ref, target, `static:${data.entry}`, label, target.entry.host);
    if (!current() || !attach || !pluginFrontends) throw new Error('The package frontend changed');
    await pluginFrontends.open(target, 'sidebar', window, current, dock.sidebar(context), attach);
    id = dock.snapshot().activeId;
  }
  const view = id && frontendBroker.lookup(id);
  if (!id || !current() || !view || view.binding.pluginId !== plugin.id
    || view.binding.entry !== (webui ? 'managed:webui' : `static:${data.entry}`) || view.binding.instance !== pkg.installationId)
    throw new Error('The bound frontend is no longer available');
  emit({ type: 'desktop_plugin_frontend_reveal', owner: dock.snapshot().owner, id });
  return frontendBroker.present(id, { id: randomUUID(), status: data.operation, fields }, signal);
}
const pluginHosts = new PluginHostLauncher({ root: dataRoot, pool: runtimes, capabilities: capabilityService,
  policies: pluginPolicies,
  background: worker => !!(worker.cronGated || hasScheduledCron(worker.cron) || worker.backgroundActive
    || worker.remoteAttached || externallyOwned(worker) || worker.launch?.goal?.status === 'active'),
  provider: pluginHostProvider,
  language: () => preferences.language,
  available: () => runtimeManifest.patches?.includes('desktop-plugin-host-launch') === true
    && capabilityService.available && capabilityService.runtimeAvailable
    && !settingsMutation && !providerSettingsPending && !providerApplyFailed && !quitting && !quitPending });
const pluginReloads = new PluginReloadCoordinator({
  pool: runtimes, gate: capabilityGate,
  check: input => capabilityService.reloadTarget(input),
  assertAvailable: () => {
    if (settingsMutation || speechSaving || undoBusy || transition || updateInstalling || quitting || quitPending
      || providerSettingsPending || providerApplyFailed || miniNavigation.busy)
      throw new Error('capability:busy');
    if (!runtimeManifest.patches?.includes('desktop-plugin-mcp-reload'))
      throw new Error('capability:reload-unsupported');
    if (!capabilityService.available || !capabilityService.runtimeAvailable)
      throw new Error('capability:management-unavailable');
  },
  external: worker => externallyOwned(worker),
});
setInterval(() => { void pluginReloads.tick().catch(() => {}); }, 1000).unref();
setInterval(() => {
  void pluginRemovals.tickRemovalWait().then(ran => ran ? pluginHosts.resumeDeferred() : undefined).catch(() => {});
}, 2000).unref();
const btw = new BtwRequests(runtimes, emit, record => btwUsageLedger.record(record));
const pendingMessages = new PendingMessages(worker => {
  worker.revision++;
  emit({ type: 'desktop_queue', runtimeId: worker.id, runtimeRevision: worker.revision, pendingMessages: pendingMessages.list(worker) });
  runtimes.publish();
}, (worker, error) => {
  remote.queueFailed(worker);
  externalTasks.queueFailed(worker);
  emit({ type: 'desktop_error', runtimeId: worker.id, message: String(error instanceof Error ? error.message : error) });
},
  (message, files) => files.length ? fileReferenceMessage(message, files, preferences.language) : message,
  (worker, message) => runtimes.preparePrompt(worker, message),
  (worker, id, event) => {
    remote.queueEvent(worker, id, event);
    externalTasks.queueEvent(worker, id, event);
  }, (worker, payload, valid, dispatched, source, attempt, localInput) =>
    runtimes.submitPrompt(worker, payload, false, 600000, valid, dispatched, false, source, attempt, localInput),
  worker => workerSessions.awaitingInput(worker));
const remote: RemoteManager = new RemoteManager({
  language: () => preferences.language,
  sessions: remoteSessions,
  projects: remoteProjects,
  refresh: async () => { await listSessions(); },
  validateWorkspaces: async workspaces => {
    for (const workspace of workspaces) {
      if (!remoteProjects().some(project => project.workspace === workspace)
        || pathKey(await workspaceDirectory(workspace)) !== pathKey(workspace))
        throw new Error('Saved Remote project is no longer available');
    }
  },
  prepare: (sessionId, recovering) => prepareRemoteSession(sessionId, undefined, recovering ? 'feishu-recovery' : 'feishu-session'),
  createSession: workspace => prepareRemoteSession(undefined, workspace, 'feishu-session'),
  worker: (runtimeId, sessionId) => {
    const worker = runtimes.require(runtimeId);
    if (worker.nativeStepExtension) throw new Error('Native Step extension sessions require local Desktop navigation');
    if (isTaskWorktreePath(worker.cwd)) throw new Error('Task worktrees are available in the local Desktop window');
    if (externallyOwned(worker)) throw new Error('This session belongs to an external task');
    if (worker.state?.sessionId !== sessionId) throw new Error('Remote session identity changed');
    return worker;
  },
  submit: async (worker, message, accepted, images, valid) => {
    const rpc = worker.rpc, sessionId = worker.state?.sessionId;
    const validate = () => {
      if (!valid() || runtimes.workers.get(worker.id) !== worker || worker.status !== 'connected'
        || worker.rpc !== rpc || worker.state?.sessionId !== sessionId) throw new Error('Remote session identity changed');
      if (externalTasks.retains(worker)) throw new Error('This session belongs to an external task');
      if (transition || sessionNavigation.busy || settingsMutation || undoBusy || quitting || quitPending || updateInstalling
        || providerSettingsPending || worker.mutating || worker.stopping || worker.pendingUI.size
        || worker.failed || worker.interrupted || worker.launch?.goalArmed || worker.launch?.goal?.status === 'active')
        throw new Error('Review the session on Desktop before sending');
    };
    validate();
    await runtimes.assertExecutionReady(worker);
    validate();
    const id = pendingMessages.enqueue(worker, message, { message, ...(images?.length ? { images } : {}) }, [], 'remote');
    accepted(id);
    pendingMessages.resumed(worker);
    void pendingMessages.drain(worker);
  },
  withdraw: (worker, queueId) => pendingMessages.withdraw(worker, queueId),
  queued: worker => pendingMessages.list(worker).filter(entry => !entry.sending).length,
  loadImages: receiveRemoteImages,
  sendImage: (channel, bindingId, sessionId, worker, path, valid, signal) =>
    sendRemoteImage(channel, bindingId, sessionId, worker.cwd, path, valid, signal),
  stop: async worker => { await handle('command', ['abort', {}, worker.id]); },
  ownershipChanged: worker => {
    frontendBroker.refreshActivity();
    return desktopHookBridge.remoteOwnershipChanged(worker);
  },
  respond: (worker, answer) => {
    if (externalTasks.retains(worker)) throw new Error('Review external task approvals locally');
    if (quitting || quitPending || updateInstalling || settingsMutation) throw new Error('Desktop is unavailable');
    runtimes.respondToRequest(worker, answer);
    remote.runtimeEvent(worker, { type: 'desktop_ui_expired' });
  },
  open: url => shell.openExternal(url),
}, receive => {
  const channel = new RpcProcess(receive, 65536);
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (/^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|HTTP_PROXY|HTTPS_PROXY|NO_PROXY)$/i.test(key)) env[key] = value;
  env.NODE_USE_ENV_PROXY = '1';
  channel.start(nodePath, join(runtimeRoot, 'remote-channel.mjs'), dataRoot, env);
  return channel;
}, state => emit({ type: 'desktop_remote', state }), Date.now, new RemoteStore(join(app.getPath('userData'), 'remote')));
const webEnvironmentReady = () => !(sessionNavigation.busy || settingsMutation || undoBusy || deletingArchived
  || quitting || quitPending || updateInstalling || providerSettingsPending || providerApplication)
  && externalTasks.sessionIndexAvailable;
const webAvailable = () => !transition && webEnvironmentReady();
const webWorker = (id: string, cwd: string) => [...runtimes.workers.values()].find(worker =>
  worker.state?.sessionId === id && pathKey(worker.cwd) === pathKey(cwd) && worker.status === 'connected' && !worker.cronGated);
const webCanSend = (worker: SessionRuntime) => {
  const status = runtimes.activityStatus(worker), launch = worker.launch;
  return runtimes.workers.get(worker.id) === worker && worker.status === 'connected'
    && worker.permissionPreset === 'ask' && !worker.remoteAttached && !externallyOwned(worker)
    && !worker.queued && !worker.operations && !worker.mutating && !worker.stopping && !worker.state?.isStreaming
    && !worker.pendingModel && !launch?.plan && !launch?.planArmed && !launch?.ultracode && !launch?.ultracodeArmed
    && !launch?.reviewArmed && !['pending', 'reviewing'].includes(launch?.review?.status ?? '')
    && !launch?.goalArmed && (!launch?.goal || launch.goal.status === 'complete')
    && (status === 'idle' || status === 'completed');
};
function mobileIdle(worker: SessionRuntime, reserved = false, allowSettled = false) {
  const launch = worker.launch, status = runtimes.activityStatus(worker);
  return runtimes.workers.get(worker.id) === worker && worker.status === 'connected'
    && !worker.remoteAttached && !externallyOwned(worker) && !runtimes.isBusy(worker) && !worker.runActive && !worker.btwActive
    && !worker.queued && !worker.operations && worker.mutating === reserved && !worker.stopping
    && !hasBackgroundWork(worker) && !hasScheduledCron(worker.cron)
    && !worker.state?.isStreaming && !worker.pendingModel && !launch?.planArmed && !launch?.goalArmed
    && !launch?.ultracode && !launch?.ultracodeArmed && !launch?.ultracodeTurn
    && (!launch?.goal || launch.goal.status === 'complete')
    && !launch?.reviewArmed && !['pending', 'reviewing'].includes(launch?.review?.status ?? '')
    && (status === 'idle' || status === 'completed' || allowSettled && (status === 'interrupted' || status === 'failed'));
}
const mobilePermissionReady = (worker: SessionRuntime, reserved = false) =>
  worker.status === 'connected' && !worker.remoteAttached && !externallyOwned(worker)
  && worker.mutating === reserved && !worker.stopping && isPermissionPreset(worker.permissionPreset);

async function setMobilePermission(worker: SessionRuntime, id: string, cwd: string, expected: PermissionPreset, preset: PermissionPreset,
  recheck: () => Promise<void>, valid: () => void, consent?: MobilePermissionInteraction): Promise<Exclude<WebRemotePermissionResult['status'], 'pending'>> {
  if (!mobilePermissionReady(worker) || worker.permissionPreset !== expected || preset === 'full-access' && !consent) return 'not-ready';
  const rpc = worker.rpc;
  const owner = () => {
    valid();
    if (!webAvailable() || webWorker(id, cwd) !== worker || worker.rpc !== rpc || !mobilePermissionReady(worker, true))
      throw new Error('Mobile permission target changed');
  };
  const beforeChange = async () => {
    await recheck(); owner();
    if (worker.permissionPreset !== expected) throw new Error('Mobile permission preset changed');
  };
  worker.mutating = true;
  try {
    await beforeChange();
    if (expected !== preset) {
      const result = await runtimes.setPermissionPreset(worker, preset, { consent, recheck: beforeChange });
      if (result?.cancelled) return 'cancelled';
    }
    owner();
    return 'applied';
  } catch { return consent?.signal.aborted ? 'cancelled' : 'not-ready'; }
  finally {
    worker.mutating = false;
    runtimes.publish();
    void pendingMessages.drain(worker);
  }
}

async function submitMobileTurn(worker: SessionRuntime, id: string, cwd: string, message: string, options: WebRemoteMobileCompose,
  recheck: () => Promise<void>, valid: () => void, onDispatch?: () => void): Promise<Exclude<WebRemoteSendStatus, 'pending'>> {
  if (!mobileIdle(worker) || worker.permissionPreset !== options.permission) return 'not-ready';
  const rpc = worker.rpc, selected = mobileLaunch(options);
  const validate = (plan?: boolean) => {
    valid();
    if (!webAvailable() || webWorker(id, cwd) !== worker || worker.rpc !== rpc
      || !mobileIdle(worker, true) || worker.permissionPreset !== options.permission
      || plan !== undefined && !!worker.launch?.plan !== plan) throw new Error('Mobile target changed');
  };
  let wrote = false;
  worker.mutating = true;
  try {
    validate();
    await runtimes.assertExecutionReady(worker);
    await runtimes.assertDesktopHookAdmission(worker, 'remote');
    if (selected.goalArmed) await runtimes.assertDesktopHookAdmission(worker, 'goal');
    await runtimes.readLaunch(worker);
    validate(options.expectedPlan);
    const setPlan = options.expectedPlan !== selected.plan;
    const commands = setPlan || selected.goalArmed || selected.ultracodeArmed
      ? (await rpc.request('get_commands')).commands : [];
    const has = (name: string) => Array.isArray(commands) && commands.some(item => item?.name === name && item.source === 'extension');
    if (setPlan && !has('plan') || selected.goalArmed && (!has('goal') || !has('_desktop_goal_input'))
      || selected.ultracodeArmed && !has('ultraloop')) return 'not-ready';
    let payload = { message: mobilePrompt(message, options, preferences.language) };
    if (selected.goalArmed && payload.message.length + (selected.ultracodeArmed ? 11 : 0) > 16000) return 'not-ready';
    payload = reviewPayload(worker, payload, selected) as typeof payload;
    await recheck(); validate(options.expectedPlan);
    if (options.model) {
      try {
        const { models } = await rpc.request('get_available_models', {}, 5000);
        await recheck(); validate(options.expectedPlan);
        if (providerApplyFailed) return 'model-unavailable';
        const available = providerModelNames(models, appliedAuthData);
        const choice = mobileModelSelection(stepPlan() ? available.filter(model => !isStepPreview(model)) : available, options.model);
        if (!choice) return 'model-unavailable';
        await modelSelections.applyForTurn(worker, choice, () => validate(options.expectedPlan));
      } catch {
        validate(options.expectedPlan);
        return 'model-unavailable';
      }
      await recheck(); validate(options.expectedPlan);
    }
    if (setPlan) {
      wrote = true;
      await rpc.request('prompt', { message: selected.plan ? '/plan on' : '/plan off' }, 7000);
      await runtimes.readLaunch(worker);
      if (!!worker.launch?.plan !== selected.plan) return 'unknown';
      await recheck(); validate(selected.plan);
    }
    if (selected.goalArmed) {
      return await launchControls.startGoal(worker, payload, selected, {
        recheck, beforeWrite: () => {
          validate(false);
          modelSelections.observePrompt(worker, payload.message);
          onDispatch?.();
          wrote = true;
        },
      })
        ? 'accepted' : wrote ? 'unknown' : 'not-ready';
    }
    validate(selected.plan);
    const input = launchControls.input(worker, payload, selected);
    if (typeof input.message === 'string') modelSelections.observePrompt(worker, input.message);
    onDispatch?.();
    wrote = true;
    return await dispatchWebText(worker, input);
  } catch { return wrote ? 'unknown' : 'not-ready'; }
  finally {
    worker.mutating = false;
    runtimes.publish();
    void pendingMessages.drain(worker);
  }
}
async function dispatchWebText(worker: SessionRuntime, input: string | Record<string, unknown>) {
  worker.submissions++;
  try {
    const submitted = worker.rpc.request('prompt', {
      ...(typeof input === 'string' ? { message: input } : input), desktopHookOrigin: 'remote',
    }, 30000);
    runtimes.publish();
    await submitted;
    return 'accepted' as const;
  } catch { return 'unknown' as const; }
  finally { worker.submissions--; runtimes.publish(); void pendingMessages.drain(worker); }
}
let webSendJournal = Promise.resolve(), webSendIntents = 0;
const androidLanCertificate = new WebRemoteCertificateStore(app.getPath('userData'), safeStorage);
const webRemote = new WebRemoteServer({
  acceptanceHostname: !app.isPackaged && process.env.DESKTOP_TEST_USER_DATA
    ? process.env.DESKTOP_TEST_WEB_REMOTE_HOSTNAME : undefined,
  androidCertificate: address => androidLanCertificate.forAddress(address),
  networks: webRemoteNetworks, projects: webProjects, registeredProjects: webRegisteredProjects, available: webAvailable,
  confirmPublicNetwork: async (network, client) => {
    if (!window || window.isDestroyed()) return false;
    const zh = preferences.language === 'zh';
    const detail = client === 'android'
      ? zh ? 'Windows 将此网络标记为公用。Android 设备扫码后仍需本机确认，确认后可访问整个工作台。请勿在陌生或不可信的共享网络上启用。'
        : 'Windows marks this network as Public. An Android device can access the entire workspace only after you confirm it on this computer. Do not enable this on an unfamiliar or untrusted shared network.'
      : zh ? 'Windows 将此网络标记为公用。此网络上的浏览器可以申请配对，经本机确认后可访问整个工作台。请勿在陌生或不可信的共享网络上启用。'
        : 'Windows marks this network as Public. Browsers on this network can request pairing and access the entire workspace only after you confirm on this computer. Do not enable this on an unfamiliar or untrusted shared network.';
    const result = await dialog.showMessageBox(window, {
      type: 'warning', title: zh ? '确认公用网络访问' : 'Confirm public network access',
      message: client === 'android' ? zh ? '仅在你信任的网络上启用局域网访问。' : 'Enable LAN access only on a network you trust.'
        : zh ? '仅在你信任的网络上启用浏览器访问。' : 'Enable browser access only on a network you trust.',
      detail: `${network.profileName} · ${network.name}\n${network.address}/${network.prefixLength}\n\n${detail}\n\n` +
        (zh ? '此次不修改 Windows 网络类别或防火墙规则。关闭入口或网络变化后需重新确认。'
          : 'This does not change Windows network categories or firewall rules. Stopping access or changing networks requires a new confirmation.'),
      buttons: zh ? ['取消', '仅本次启用'] : ['Cancel', 'Enable this time'],
      defaultId: 0, cancelId: 0, noLink: true,
    });
    return result.response === 1;
  },
  refreshSessions: async signal => { await externalTasks.initialize(); await listSessions(signal); },
  sessions: webSessions,
  projectUsage: cwd => admin.request('project_usage', { cwd }, 35000),
  schedules: webCronOverview,
  writeSchedule: webCronWrite,
  activity: function* () {
    const archived = new Set(preferences.archivedSessionIds);
    const workers = [...runtimes.workers.values()];
    const excluded = new Set(workers.filter(externallyOwned).map(worker => worker.state?.sessionId));
    for (const worker of workers) {
      const id = worker.state?.sessionId;
      if (!id || worker.mobileProposal || worker.cronGated || archived.has(id) || isChildSession(id) || excluded.has(id) || externalTasks.ownsSession(id)
        || !['connected', 'disconnected'].includes(worker.status)) continue;
      yield { id, cwd: worker.cwd, status: runtimes.activityStatus(worker) };
    }
  },
  liveTranscripts: function* () {
    for (const worker of runtimes.workers.values()) {
      const id = worker.state?.sessionId;
      if (id && !worker.mobileProposal && !worker.cronGated && worker.status === 'connected' && !externallyOwned(worker))
        yield { id, cwd: worker.cwd, messages: worker.messages, running: worker.runActive && !worker.stopping, sendReady: webCanSend(worker) };
    }
  },
  mobileState: (id, cwd) => {
    const worker = webWorker(id, cwd);
    if (!worker) {
      const opening = [...runtimes.workers.values()].some(item => item.state?.sessionId === id && item.status !== 'disconnected');
      return { ready: !opening, running: false, plan: false, permission: 'ask', ...(!opening ? { permissionReady: true } : {}) };
    }
    const permission = worker.permissionPreset;
    return { ready: mobileIdle(worker) && isPermissionPreset(permission),
      running: worker.runActive && !worker.stopping, plan: !!worker.launch?.plan, permission,
      ...(mobilePermissionReady(worker) ? { permissionReady: true } : {}),
      model: mobileModelChoice(worker.state?.model, worker.state?.thinkingLevel) };
  },
  mobilePermission: async (id, cwd, expected, preset, recheck, valid, consent) => {
    try {
      let worker = webWorker(id, cwd);
      if (!worker && expected === 'ask') worker = await withRemotePreparation('web-session', async () => {
        await recheck(); valid();
        return webWorker(id, cwd) ?? prepareRemoteWorker(id, cwd);
      });
      return worker ? await setMobilePermission(worker, id, cwd, expected, preset, recheck, valid, consent) : 'not-ready';
    } catch { return consent.signal.aborted ? 'cancelled' : 'not-ready'; }
  },
  mobileSpeech: async (wav, signal, current) => {
    const configuration = authData[SPEECH_FIELD], credential = appliedAuthData.step;
    const { id } = mobileSpeech.begin(authData, appliedAuthData, () => current() && !signal.aborted
      && configuration === authData[SPEECH_FIELD] && credential === appliedAuthData.step
      && !speechSaving && !settingsMutation && !capabilityGate.active && !transition && !providerSettingsPending
      && !providerApplyFailed && !quitting && !quitPending && !updateInstalling, false);
    const cancel = () => mobileSpeech.cancel(id);
    signal.addEventListener('abort', cancel, { once: true });
    try { return await mobileSpeech.transcribe(id, wav); }
    finally { signal.removeEventListener('abort', cancel); cancel(); }
  },
  mobileModels: async (id, cwd) => {
    const auth = appliedAuthData;
    if (providerApplyFailed) throw new Error('Provider configuration unavailable');
    const resident = () => {
      const worker = id && cwd ? webWorker(id, cwd) : undefined;
      return worker && { models: providerModelNames(worker.models, auth),
        current: mobileModelChoice(worker.state?.model, worker.state?.thinkingLevel) };
    };
    const live = resident();
    if (live) return live;
    // Cold chats and proposals only read the management catalog, never start a worker.
    const options = await admin.request('session_options', { cwd: cwd ?? app.getPath('documents') }, 9500);
    if (auth !== appliedAuthData || providerApplyFailed) throw new Error('Provider configuration changed');
    const models = providerModelNames(options.models, auth);
    const defaultModel = id ? undefined : preferredModel(models, activeDefaultModel(), options.model);
    const model = models.find(item => item.provider === defaultModel?.provider && item.id === defaultModel.id);
    const current = mobileModelChoice(model, model?.thinkingServiceDefault ? undefined : options.thinkingLevel);
    return resident() ?? { models, current };
  },
  tasks: async (id, cwd, signal, includeAgentActivity) => {
    const worker = webWorker(id, cwd);
    if (!worker || externallyOwned(worker)) return null;
    const rpc = worker.rpc;
    const result = await rpc.request('get_desktop_summary', {}, 4200);
    signal.throwIfAborted();
    if (webWorker(id, cwd) !== worker || worker.rpc !== rpc || externallyOwned(worker)) return null;
    const status = runtimes.activityStatus(worker);
    const outcome = ['running', 'waiting'].includes(status) ? 'running'
      : ['idle', 'completed'].includes(status) && taskOutcome(worker.messages) === 'completed' ? 'completed' : 'unknown';
    const tasks = webTasks(sessionSummary(result, id), worker.messages, outcome);
    if (includeAgentActivity) tasks.agents = webTaskAgentActivity(worker.messages, outcome === 'running',
      worker.backgroundLanes && { status: 'known', lanes: worker.backgroundLanes });
    return tasks;
  },
  controls: function* (matching) {
    for (const worker of runtimes.workers.values()) {
      const id = worker.state?.sessionId, cwd = worker.cwd, rpc = worker.rpc;
      if (!id || !matching(id, cwd) || worker.status !== 'connected' || worker.mobileProposal
        || worker.cronGated || worker.remoteAttached || externallyOwned(worker)) continue;
      const current = () => webAvailable() && webWorker(id, cwd) === worker && worker.rpc === rpc
        && !worker.mobileProposal && !worker.remoteAttached && !externallyOwned(worker);
      const canStop = () => current() && worker.runActive && worker.webTurn && !worker.stopping
        && !hasBackgroundWork(worker) && ![...worker.pendingUI.values()].some(request => request.method === 'editor')
        && !worker.queued && !worker.mutating && !worker.state?.isCompacting && !worker.state?.pendingMessageCount
        && worker.launch?.goal?.status !== 'active' && !worker.launch?.ultracode && !worker.launch?.ultracodeTurn
        && !['pending', 'reviewing'].includes(worker.launch?.review?.status ?? '');
      const decisions = (worker.runActive && !worker.stopping ? [...worker.pendingUI.values()].slice(0, 4) : []).flatMap(request => {
        const decision = webRemoteDecision(request, worker);
        return decision ? [{ request, ...decision }] : [];
      });
      yield { id, cwd, decisions: decisions.map(decision => decision.view),
        localOnly: worker.pendingUI.size > decisions.length,
        stop: canStop() ? worker.webTurn : undefined,
        interrupt: async turn => {
          if (!canStop() || worker.webTurn !== turn) return false;
          worker.stopping = true;
          worker.operations++;
          try {
            const result = await rpc.request('desktop_interrupt_turn', { sessionId: id, turn }, 9000);
            if (typeof result?.stopped !== 'boolean') throw new Error('Unconfirmed interruption');
            return result.stopped;
          } finally {
            worker.stopping = false;
            worker.operations--;
            runtimes.publish();
          }
        },
        decide: (token, option, form) => {
          const decision = decisions.find(item => item.view.id === token);
          if (!decision || !current() || !worker.runActive || worker.stopping
            || worker.pendingUI.get(decision.request.id) !== decision.request) return false;
          const answer = decision.answer(option, form);
          if (!answer) return false;
          runtimes.respondToRequest(worker, answer);
          remote.runtimeEvent(worker, { type: 'desktop_ui_expired' });
          externalTasks.event(worker, { type: 'desktop_ui_expired', runtimeId: worker.id });
          return true;
        },
      };
    }
  },
  recordSend: (id, status) => {
    if (status === 'pending' && webSendIntents >= 256) return Promise.reject(new Error('web-remote:send-limit'));
    const first = status === 'pending' && webSendIntents++ === 0;
    const path = join(app.getPath('userData'), 'web-send-receipts.jsonl');
    const line = JSON.stringify({ id, status }) + '\n';
    // A new process has no authorized device or reusable browser receipt. Keep only its bounded journal.
    const write = webSendJournal.then(() => (first ? writeFile : appendFile)(path, line, { flush: true, mode: 0o600 }));
    webSendJournal = write.catch(() => {});
    return write;
  },
  sendText: async (id, cwd, message, recheck, valid) => {
    const worker = webWorker(id, cwd);
    if (!worker) return 'not-ready';
    const rpc = worker.rpc, launch = worker.launch;
    const ready = () => webAvailable() && webSessions().some(session => session.id === id && pathKey(session.cwd) === pathKey(cwd))
      && webWorker(id, cwd) === worker && worker.rpc === rpc && worker.launch === launch && webCanSend(worker);
    // Keep dispatch on the current existing Ask runtime. Do not activate a cold session
    // or consume local composer options. All asynchronous checks precede the final gate.
    try {
      if (!ready()) return 'not-ready';
      await runtimes.assertExecutionReady(worker);
      await runtimes.assertDesktopHookAdmission(worker, 'remote');
      await recheck();
      valid();
      if (!ready()) return 'not-ready';
    } catch { return 'not-ready'; }
    return dispatchWebText(worker, message);
  },
  createText: async (cwd, message, recheck, valid) => {
    let submission: ReturnType<typeof dispatchWebText> | undefined;
    let session: { id: string; cwd: string; name?: string } | undefined;
    try {
      await withRemotePreparation('web-session', async () => {
        await recheck(); valid();
        const worker = await prepareRemoteWorker(undefined, cwd);
        const id = worker.state?.sessionId, rpc = worker.rpc;
        try {
          await runtimes.waitForTools(worker, 6500);
          await runtimes.assertDesktopHookAdmission(worker, 'remote');
          await recheck(); valid();
          if (!id || !webEnvironmentReady() || webWorker(id, cwd) !== worker || worker.rpc !== rpc
            || !webCanSend(worker) || worker.messages.length) throw new Error('New session not ready');
          session = { id, cwd, name: worker.state?.sessionName };
          submission = dispatchWebText(worker, message);
          emit({ type: 'desktop_sessions_changed' });
        } catch (error) {
          if (!submission) await runtimes.remove(worker);
          throw error;
        }
      });
    } catch { /* A request that has reached the runtime must not be retried. */ }
    return submission ? { status: await submission, session } : { status: 'not-ready' };
  },
  sendMobile: async (id, workspace, message, options, checkAccess, valid, consent) => {
    if (id) {
      if (!workspace) return { status: 'not-ready' };
      const existing = webWorker(id, workspace);
      if (existing) return { status: await submitMobileTurn(existing, id, workspace, message, options, checkAccess, valid) };
      if (options.permission !== 'ask') return { status: 'not-ready' };
    }
    let prepared: SessionRuntime | undefined;
    let independent: Awaited<ReturnType<typeof webDirectory>> | undefined;
    const checkIndependent = async () => {
      if (!independent) return;
      const current = await webDirectory(independent.path);
      if (current.dev !== independent.dev || current.ino !== independent.ino)
        throw new Error('Independent Remote workspace changed');
    };
    const recheck = async () => { await checkAccess(); await checkIndependent(); valid(); };
    try {
      await withRemotePreparation('web-session', async () => {
        await recheck();
        // A worker opened since the original check is not ours to discard or reconfigure.
        if (id && workspace && webWorker(id, workspace)) throw new Error('Session was opened');
        if (workspace === undefined) {
          const parent = dirname(independentRoot);
          await webDirectory(app.getPath('userData'));
          await mkdir(parent, { recursive: true });
          await webDirectory(parent);
          await mkdir(independentRoot, { recursive: true });
          await webDirectory(independentRoot);
          valid();
          const cwd = join(independentRoot, randomUUID());
          await mkdir(cwd);
          independent = await webDirectory(cwd);
          await recheck();
        }
        prepared = await prepareRemoteWorker(id, workspace ?? independent?.path, 'ask', !id ? true : undefined,
          independent ? true : undefined);
        await runtimes.waitForTools(prepared, 6500);
      });
      const worker = prepared, workerId = worker?.state?.sessionId, cwd = workspace ?? independent?.path;
      await recheck(); valid();
      if (!worker || !workerId || !cwd || !webAvailable() || webWorker(workerId, cwd) !== worker
        || !mobileIdle(worker) || !id && worker.messages.length) return { status: 'not-ready' };
      if (!id && options.permission !== 'ask') {
        const switched = await setMobilePermission(worker, workerId, cwd, 'ask', options.permission, recheck, valid, consent);
        if (switched !== 'applied') return { status: switched === 'cancelled' ? 'cancelled' : 'not-ready' };
      }
      const session = { id: workerId, cwd, name: worker.state?.sessionName };
      const status = await submitMobileTurn(worker, workerId, cwd, message, options, recheck, valid, () => {
        worker.mobileProposal = undefined;
        emit({ type: 'desktop_sessions_changed' });
      });
      return { status: status === 'not-ready' && consent?.signal.aborted ? 'cancelled' : status, session };
    } catch { return { status: consent?.signal.aborted ? 'cancelled' : 'not-ready' }; }
    finally {
      if (prepared?.mobileProposal && runtimes.workers.get(prepared.id) === prepared)
        await runtimes.remove(prepared).catch(() => {});
      if (independent && (!prepared || prepared.mobileProposal)) {
        const { path } = independent;
        if (![...runtimes.workers.values()].some(worker => pathKey(worker.cwd) === pathKey(path))) {
          // Failed proposals can drop the empty directory, never any files left in it.
          await checkIndependent().then(() => rmdir(path)).catch(() => {});
        }
      }
    }
  },
  sessionVisible: (id, cwd) => webSessions().some(session => session.id === id && pathKey(session.cwd) === pathKey(cwd)),
  transcript: async (sessionId, cwd, signal) => {
    const session = cachedSessions().find(row => row.id === sessionId && pathKey(row.cwd) === pathKey(cwd));
    if (!session?.path) return { sessionId, unavailable: 'unavailable' };
    const result = await readSignedHistory({ root: join(dataRoot, 'sessions'), profile: app.getPath('userData'),
      file: session.path, sessionId, cwd }, signal);
    if (!cachedSessions().some(row => row.id === sessionId && row.path === session.path && pathKey(row.cwd) === pathKey(cwd)))
      return null;
    return 'unavailable' in result ? { sessionId, unavailable: result.unavailable } : result;
  },
  assets: () => webRemoteAssets(join(__dirname, 'web-remote')),
}, state => {
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
    window.webContents.send('runtime-event', { type: 'desktop_web_remote', state });
});
const externalRoot = join(app.getPath('userData'), 'external-connectors');
function workerDirectoryEligible(path: string) {
  const root = resolve(path).toLowerCase() + '\\';
  const privateRoot = resolve(app.getPath('userData')).toLowerCase() + '\\';
  return root.length > 4 && !privateRoot.startsWith(root) && !root.startsWith(privateRoot);
}
function workerFixtureAccount() {
  const port = process.env.DESKTOP_TEST_WORKER_PORT;
  if (!testUserData || app.isPackaged || !port || !/^[1-9]\d{0,4}$/u.test(port) || Number(port) > 65535) return;
  return { id: 'fixture', channel: 'fixture' as const, endpoint: `http://127.0.0.1:${port}/v1`, key: 'worker-test' };
}
const workerSessions = new WorkerSessions(join(workerRoot, 'session-receipts'), {
  encrypt: value => safeStorage.encryptString(value),
  decrypt: value => safeStorage.decryptString(value),
  target: id => webSessions().find(s => s.id === id)?.cwd,
  open: async (id, cwd, valid) => {
    if (!webAvailable() || !valid()) throw new Error('worker:busy');
    const hot = webWorker(id, cwd);
    if (hot) return hot;
    return withRemotePreparation('external-agent', async () => {
      if (!valid() || !webEnvironmentReady()) throw new Error('worker:revoked');
      const worker = await prepareRemoteWorker(id, cwd);
      await runtimes.waitForTools(worker, 6500);
      emit({ type: 'desktop_sessions_changed' });
      return worker;
    });
  },
  eligible: worker => webAvailable() && runtimes.workers.get(worker.id) === worker && worker.status === 'connected'
    && !worker.mobileProposal && !worker.remoteAttached && !worker.cronGated && !hasScheduledCron(worker.cron)
    && !externalPreparing.has(worker) && !externallyOwned(worker) && !externalTasks.retains(worker),
  idle: (worker, reserved) => mobileIdle(worker, reserved, true) && !worker.launch?.plan,
  contextTokens: worker => runtimes.contextTokens(worker),
  release: worker => { runtimes.publish(); void pendingMessages.drain(worker); },
  language: () => preferences.language,
  submit: async (worker, message, original, valid, dispatched, images) => {
    await runtimes.assertExecutionReady(worker);
    await runtimes.readLaunch(worker);
    valid();
    await runtimes.preparePrompt(worker, original);
    return runtimes.submitPrompt(worker, { message, ...(images.length && { images }) }, false, 15000, valid, () => {
      dispatched();
      // Admission requires an empty queue. A prior stop must not strand the
      // next local message behind this newly issued external turn.
      pendingMessages.resumed(worker);
    }, false, 'external');
  },
  stop: async worker => {
    // The local abort command also clears the queue. External callers never own that queue.
    worker.stopping = true; worker.interrupted = true;
    worker.stopRevision = (worker.stopRevision ?? 0) + 1;
    desktopHookBridge.interrupt(worker);
    try { await worker.rpc.request('abort', {}, 10000); }
    finally { worker.stopping = false; runtimes.publish(); void pendingMessages.drain(worker); }
  },
  models: worker => providerModelNames(worker.models, appliedAuthData),
  select: (worker, model, thinkingLevel, guard) => modelSelections.applyForTurn(worker, { model, thinkingLevel }, guard),
});
const workerHost = new WorkerHost({
  existing: (op, auth) => workerSessions.handle(op, auth),
  instructions: worker => instructionModules.resolve({ worker }),
  files: ids => Promise.all(ids.map(async id => {
    const path = attachedFiles.get(id);
    if (!path || await realpath(path) !== path) throw new Error('worker:stale');
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_FILE_BYTES || attachedFiles.get(id) !== path) throw new Error('worker:stale');
    return path;
  })),
  browser: (owner, view, open) => {
    if (open) {
      nativeBrowser = { owner, view };
      browser?.sync();
    } else if (nativeBrowser?.view === view && nativeBrowser.owner === owner) leaveNativeBrowser();
  },
  closeNativeViews: (taskId, generation) => {
    const owner = `worker:${taskId}:${generation}`;
    if (nativeBrowser?.owner === owner) leaveNativeBrowser();
    browser?.discard(owner);
    if (browser?.hasTabs(owner)) throw new Error('worker:unconfirmed');
  },
  drainLocal: async (_taskId, _generation, cwd) => {
    verifyNativeAssets();
    const inside = (path: string) => pathKey(path) === pathKey(cwd) || pathKey(path).startsWith(`${pathKey(cwd)}/`);
    if (terminals.list().some(tab => inside(tab.cwd)) || [...runtimes.workers.values()].some(other => inside(other.cwd)))
      throw new Error('worker:unconfirmed');
  },
  native: {
    stepPlan,
    workspaces: workerWorkspaces,
    safeAgents: runtimeManifest.patches?.includes('desktop-subagent-redaction') === true,
    menu: (request, bases) => showReviewMenu(request.kind, request.selected, request, bases),
    pickFile: async defaultPath => {
      if (!window || window.isDestroyed()) throw new Error('worker:stale');
      const result = await dialog.showOpenDialog(window, { defaultPath, properties: ['openFile'] });
      return result.canceled ? undefined : result.filePaths[0];
    },
    emitBtw: (generation, event) => {
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send('worker-btw-event', generation, event);
    },
    preview: { path: join(runtimeRoot, 'desktop-sessions.mjs'), open: (owner, url, onUserStop) => {
      if (!browser) throw new Error('worker:unconfirmed');
      return browser.openPreview(owner, url, onUserStop);
    } },
    instructions: taskId => codingInstructions(`native:${taskId}`, testUserData
      ? new GlobalInstructionsStore(join(testUserData, 'native-fixture', 'agent')) : globalInstructions),
    verifyAssets: verifyNativeAssets,
    terminal: {
      host: terminalHostPath,
      script: residentJobVerifier,
      helper: () => {
        const path = join(runtimeRoot, 'windows-hook-job.exe');
        if (!matchesResidentAsset(path, runtimeManifest.windowsHookJobSha256)) throw new Error('worker:unconfirmed');
        return path;
      },
      home: testUserData || undefined,
      emit: (generation, event) => {
        if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
          window.webContents.send('worker-terminal-event', generation, event);
      },
    },
    language: () => preferences.language,
    node: nodePath, entry: join(runtimeRoot, 'step/dist/bundle/step.js'),
    environment: () => testUserData ? isolatedEnvironment(join(testUserData, 'native-fixture')) : authEnvironment(),
  },
  invalidated: task => {
    if (nativeBrowser && (!task || nativeBrowser.owner.startsWith(`worker:${task}:`))) leaveNativeBrowser();
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('worker-invalidated', task);
  },
  convert: async (copy, ready) => {
    const { writeWorkerCopy } = await import('./worker-conversion');
    await writeWorkerCopy(join(dataRoot, 'sessions'), independentRoot, copy, ready);
  },
  converted: () => emit({ type: 'desktop_sessions_changed' }),
  labelAllowed: id => allSessionLabels(preferences.sessionLabels ?? EMPTY_SESSION_LABELS).some(label => label.id === id),
  root: workerRoot, runtime: runtimeRoot,
  packagedResources: app.isPackaged ? process.resourcesPath : undefined,
  keyHelper: join(app.isPackaged ? join(process.resourcesPath, 'workers') : __dirname, 'windows-worker-key.exe'),
  projects: () => preferences.workspaces,
  changingWorkspace: () => !!transition,
  available: () => process.platform === 'win32' && safeStorage.isEncryptionAvailable()
    && matchesResidentAsset(join(runtimeRoot, 'windows-worker-read.exe'), runtimeManifest.windowsWorkerReadSha256)
    && matchesResidentAsset(join(runtimeRoot, 'windows-worker-edit.exe'), runtimeManifest.windowsWorkerEditSha256)
    && matchesResidentAsset(join(runtimeRoot, 'worker-cases.cjs'), runtimeManifest.workerCasesSha256)
    && matchesResidentAsset(join(runtimeRoot, 'worker-restricted.mjs'), runtimeManifest.workerRestrictedSha256),
  allowed: path => preferences.workspaces.some(p => pathKey(p) === pathKey(path)) && workerDirectoryEligible(path),
  eligible: path => workerDirectoryEligible(path) && !/(?:^|\\)(?:\.ssh|\.codex|\.stepcode|\.aws|appdata|windows)(?:\\|$)/iu.test(path)
    && !(resolve(homedir()).toLowerCase() + '\\').startsWith(resolve(path).toLowerCase() + '\\'),
  encrypt: value => safeStorage.encryptString(value),
  decrypt: value => safeStorage.decryptString(value),
  account: () => {
    if (officialAccountChanging || quitting || quitPending || updateInstalling || providerApplyFailed) return;
    if (testUserData) return workerFixtureAccount();
    const active = pluginHostAccount(appliedAuthData), saved = pluginHostAccount(authData);
    if (!active || active.binding.id !== saved?.binding.id || active.account.channel !== saved.account.channel) return;
    return { id: active.binding.id, channel: active.account.channel, endpoint: active.account.endpoint, key: active.account.key };
  },
  sources: secret => {
    if (providerApplyFailed || officialAccountChanging) return [];
    if (testUserData) {
      const account = workerFixtureAccount();
      const id = 'a'.repeat(64);
      return account ? [{ route: { id, model: 'fixture-chat', provider: 'Local fixture', efforts: ['high'] },
        account: { ...account, id }, mapping: { high: 'high' } },
        { route: { id: 'b'.repeat(64), model: 'fixture-alternative', provider: 'Local fixture', efforts: [] },
          account: { ...account, id: 'b'.repeat(64) }, mapping: {} }] : [];
    }
    return workerSources(authData, appliedAuthData, secret);
  },
  request: providerFetch,
});
let workerReady: Promise<void> = Promise.resolve();
async function resumeWorkerAccount() {
  await workerHost.resumeAccount().catch(() => console.warn('Worker listeners could not resume after account change'));
}
const pluginConfirmations = new PluginConfirmations(externalRoot, {
  resolve: binding => capabilityService.confirmationSource(binding),
  confirm: async ({ source, notice, summary }) => {
    if (!window || window.isDestroyed() || quitting || quitPending) throw new Error('connector:unavailable');
    const zh = preferences.language === 'zh';
    const identity = source.name.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, '').slice(0, 160);
    const answer = await dialog.showMessageBox(window, {
      type: 'warning', title: zh ? '插件风险确认' : 'Plugin risk confirmation',
      message: `${identity} (${source.binding.id}) · ${notice.title}`,
      detail: `${zh ? '插件声明的风险' : 'Plugin-declared risk'}\n${notice.message}\n\n${summary}\n\n${
        zh ? '确认仅表示知晓风险，不会授予额外权限。撤销不能恢复已经修改或删除的数据。'
          : 'Acknowledgement grants no extra permissions. Revocation cannot undo changes or deletions.'}`,
      buttons: [zh ? '取消' : 'Cancel', notice.confirmLabel], defaultId: 0, cancelId: 0, noLink: true,
      ...(notice.policy === 'remember' ? { checkboxLabel: zh ? '记住此插件版本及本次授权范围的风险确认'
        : 'Remember for this package version and exact authorization scope', checkboxChecked: false } : {}),
    });
    return { confirmed: answer.response === 1, remember: answer.checkboxChecked === true };
  },
});
const externalTasks: ExternalConnectorTasks = new ExternalConnectorTasks({
  validate: (cwd, roots) => externalConnectors.validate(cwd, roots),
  ready: worker => runtimes.waitForTools(worker, 6500),
  create: async (cwd, valid, preset = 'ask') => {
    if (!valid() || preparingExternal) throw new Error('connector:unavailable');
    preparingExternal = true;
    let worker: SessionRuntime | undefined;
    try {
      worker = await prepareRemoteSession(undefined, cwd, 'external-agent', preset);
      if (!valid()) { await runtimes.remove(worker); throw new Error('connector:revoked'); }
      return worker;
    } finally {
      preparingExternal = false;
      // Core attaches ownership in the resolved create continuation.
      if (worker) { const created = worker; setImmediate(() => externalPreparing.delete(created)); }
    }
  },
  submit: async (worker, message, accepted, valid) => {
    const rpc = worker.rpc, sessionId = worker.state?.sessionId;
    const validate = () => {
    if (!valid() || runtimes.workers.get(worker.id) !== worker || worker.status !== 'connected'
      || worker.rpc !== rpc || worker.state?.sessionId !== sessionId
      || !['ask', 'approve-for-me'].includes(worker.permissionPreset ?? '') || transition || sessionNavigation.busy || settingsMutation || undoBusy
      || quitting || quitPending || updateInstalling || providerSettingsPending || worker.mutating || worker.stopping
      || worker.pendingUI.size || worker.failed || worker.interrupted || worker.busy || worker.submissions
      || worker.launch?.goalArmed || worker.launch?.goal?.status === 'active')
      throw new Error('connector:unavailable');
    };
    validate();
    await runtimes.assertExecutionReady(worker);
    validate();
    const id = pendingMessages.enqueue(worker, message, { message }, [], 'external');
    accepted(id);
    pendingMessages.resumed(worker);
    void pendingMessages.drain(worker);
  },
  withdraw: (worker, id) => pendingMessages.withdraw(worker, id),
  discard: async worker => {
    if (runtimes.workers.get(worker.id) === worker && worker.status === 'connected' && !worker.messages.length
      && !worker.busy && !worker.operations && !worker.btwActive && !worker.submissions && !worker.runActive && !worker.pendingUI.size)
      await runtimes.remove(worker);
  },
  stop: async worker => { await handle('command', ['abort', {}, worker.id]); },
  respond: (worker, request, answer) => {
    if (runtimes.workers.get(worker.id) !== worker || worker.status !== 'connected'
      || !['ask', 'approve-for-me'].includes(worker.permissionPreset ?? '') || worker.pendingUI.get(request.id) !== request
      || quitting || quitPending || updateInstalling || settingsMutation)
      throw new Error('connector:unavailable');
    runtimes.respondToRequest(worker, { id: request.id, ...(typeof answer === 'boolean' ? { confirmed: answer }
      : answer === '' ? { cancelled: true } : { value: answer }) });
    externalTasks.event(worker, { type: 'desktop_ui_expired', runtimeId: worker.id });
  },
  restrict: async (worker, stop = true) => {
    if (runtimes.workers.get(worker.id) !== worker || worker.status !== 'connected') return;
    try {
      if (stop) await handle('command', ['abort', {}, worker.id]);
      await worker.rpc.request('prompt', { message: '/permissions ask' }, 10000);
      if (worker.permissionPreset !== 'ask') throw new Error('connector:unavailable');
    } catch {
      // A failed downgrade must not leave an automatic process running without authority.
      await runtimes.remove(worker);
    }
  },
}, new ConnectorJsonStore(externalRoot, 'tasks.json'));
const externalConnectors = new ExternalConnectorGateway(externalRoot, {
  dispatch: async (grant, method, params, valid) => { await startup; return externalTasks.call(grant, method, params, valid); },
  invalidated: (agentId, shutdown) => {
    pluginConfirmations.invalidate(agentId);
    return externalTasks.invalidate(agentId, shutdown);
  },
});
function externallyOwned(worker: SessionRuntime) {
  return externalPreparing.has(worker) || externalTasks.retains(worker);
}
const runtimeTasks = new RuntimeTasks(runtimes, externallyOwned,
  () => runtimeManifest.patches?.includes('desktop-background-task-rpc-v1') === true,
  () => transition || settingsMutation || undoBusy || quitting || quitPending || updateInstalling || capabilityGate.active,
  () => process.platform === 'win32' && runtimeManifest.patches?.includes('desktop-cli-task-jobs-v1') === true);
function providerUpdate(): ProviderUpdate {
  const status = providerApplyFailed ? 'failed' : !providerSettingsPending ? 'applied'
    : providerApplication ? 'applying' : 'waiting';
  const blockers: RuntimeBlocker[] = status === 'failed' ? [{ reason: 'failed' }] : [];
  if (status === 'waiting') {
    for (const worker of runtimes.workers.values())
      blockers.push(...runtimeBlockers(runtimes, worker, externallyOwned(worker)));
    for (const blocker of providerWait) {
      const worker = blocker.runtimeId && runtimes.workers.get(blocker.runtimeId);
      if (!blocker.runtimeId || (worker && worker.state?.sessionId === blocker.sessionId)) blockers.push(blocker);
    }
    if (!blockers.length) blockers.push({ reason: 'operation' });
  }
  return { status, savedVersion: savedProviderVersion, appliedVersion: appliedProviderVersion, projectedVersion, impact: providerImpact, blockers };
}
const sessionOwnedCron = runtimeManifest.patches?.includes('desktop-cron-session-ownership-v1') === true;
const backgroundAgents = new BackgroundAgents(runtimes.workers,
  () => transition || sessionNavigation.busy || settingsMutation || undoBusy || quitting || quitPending,
  runtimeManifest.patches?.includes('desktop-subagent-redaction') === true,
  runtimeManifest.patches?.includes('desktop-background-reply') === true);
const launchControls = new LaunchControls(runtimes);
const cronBindings = new CronBindings(join(app.getPath('userData'), 'cron-bindings'));
const savedCronJobs = (cwd: string): Promise<SavedCronJobs> => admin.request('cron_saved',
  sessionOwnedCron ? { cwd, sessionOwned: true } : { cwd });
async function sameCronSessionFile(actual: string, expected: string) {
  try {
    const root = join(dataRoot, 'sessions');
    const [left, right] = await Promise.all([managedSessionFile(root, actual), managedSessionFile(root, expected)]);
    return pathKey(left) === pathKey(right);
  } catch { return false; }
}
const cronManagement: CronManagement = new CronManagement(runtimes, savedCronJobs, () => emit({ type: 'desktop_cron_changed' }),
  cronBindings, (workspace, sessionId) => sessionOwnedCron ? cronWake.block(workspace, sessionId!) : cronAutomatic.block(workspace),
  sessionOwnedCron ? { sameSessionFile: sameCronSessionFile } : undefined);
const ownedCronKey = (workspace: string, job: { id: string; createdAt: number }) =>
  JSON.stringify([normalizedWorkspaceKey(workspace, process.platform), job.id, job.createdAt]);
const cronOwnerResident = (sessionId: string) => [...runtimes.workers.values()].find(worker =>
  worker.status !== 'disconnected' && worker.state?.sessionId === sessionId);
// Inspect registered execution roots and roots of real project sessions, never
// directories merely listed as sources. Recovery still validates the exact owner.
const cronWorkspaces = () => [...new Map([...preferences.workspaces, ...cachedSessions()
  .filter(session => !isTaskWorktreePath(session.cwd) && sessionProject(preferences, session.id, session.workspacePath))
  .map(session => session.cwd)]
  .map(cwd => [cronWorkspaceKey(cwd), cwd])).values()];
const cronProjectRegistered = (workspace: string, sessionId?: string) =>
  preferences.workspaces.some(cwd => cronWorkspaceKey(cwd) === cronWorkspaceKey(workspace))
  || Boolean(sessionId && sessionCatalog.some(session => session.id === sessionId && !isTaskWorktreePath(session.cwd)
    && cronWorkspaceKey(session.cwd) === cronWorkspaceKey(workspace) && sessionProject(preferences, sessionId, session.workspacePath)));
const assertCronOwnerNotOpening = (sessionId: string) => {
  if (cronWakeLaunches.has(sessionId)) throw new Error('This conversation is preparing a scheduled task; try again shortly');
};
const inspectCronOwnerHistory = (workspace: string, sessionId: string): Pick<CronRecoveryPlan, 'unconfirmed' | 'automaticUnavailable'> => {
  if (!cronHistoryUnavailable(workspace)) {
    try { return cronHistory.ownerReview(workspace, sessionId); }
    catch (error) { void crashLog.record('cron-history', error); }
  }
  return { automaticUnavailable: 'history-unavailable' };
};
function remoteCronHost(worker: SessionRuntime) {
  const id = worker.state?.sessionId;
  return !!id && worker.status === 'connected' && !worker.stopping && !worker.mobileProposal && !worker.cronGated
    && !isTaskWorktreePath(worker.cwd) && !worker.remoteAttached && !externallyOwned(worker)
    && !isChildSession(id) && !preferences.archivedSessionIds?.includes(id) && !externalTasks.ownsSession(id);
}
async function webCronOverview(cwd: string): Promise<RemoteCronOverview> {
  await assertRemoteCronStorage(cwd);
  const overview = await cronManagement.list([cwd], remoteCronHost);
  await assertRemoteCronStorage(cwd);
  const visible = new Set(webSessions().filter(session => pathKey(session.cwd) === pathKey(cwd)).map(session => session.id));
  if (overview.sessionOwned) overview.tasks = overview.tasks
    .filter(task => !task.association || visible.has(task.association.sessionId));
  let entries: ReturnType<CronHistory['list']> = [];
  try { entries = cronHistory.list(cwd).filter(entry => visible.has(entry.sessionId)).slice(-30).reverse(); }
  catch { overview.issues.push({ workspace: cwd, reason: 'unavailable' }); }
  return { ...overview, entries };
}
async function webCronWrite(cwd: string, host: CronHost, task: CronTask | undefined, input: RemoteScheduleWrite,
  autoApprove: boolean, recheck: () => Promise<void>, valid: () => void) {
  const worker = cronManagement.host(host.runtimeId), rpc = worker.rpc;
  const assertHost = (current: SessionRuntime) => {
    valid();
    if (current !== worker || worker.rpc !== rpc || worker.state?.sessionId !== host.sessionId
      || pathKey(worker.cwd) !== pathKey(cwd) || !remoteCronHost(worker) || !schedulePermission({ permission: worker.permissionPreset }, autoApprove)
      || host.permission !== worker.permissionPreset || host.model !== (worker.state?.model?.name ?? worker.state?.model?.id)
      || worker.queued || runtimes.isBusy(worker) || worker.launch?.goal?.status === 'active')
      throw new Error('Cron host changed');
  };
  const expected = task && remoteCronRevision(task);
  const gate = { assertHost, expected, recheck: async () => { await assertRemoteCronStorage(cwd); await recheck(); } };
  if (input.kind === 'create') return cronManagement.create({ ...input, runtimeId: host.runtimeId, expectedSessionId: host.sessionId }, gate);
  if (!task || !expected || task.runtimeId !== host.runtimeId) throw new Error('Cron task changed');
  if (input.kind === 'delete') return cronManagement.delete(host.runtimeId, task.id, expected, gate);
  if (!runtimeManifest.patches?.includes('desktop-cron-management-beta')) throw new Error('Cron editing is not supported');
  return cronManagement.update({ runtimeId: host.runtimeId, jobId: task.id, expected,
    cron: input.cron, prompt: input.prompt, paused: input.paused }, gate);
}
const inspectCronRecovery = async (key: string, sessionId: string, wakeWorkspace?: string): Promise<CronRecoveryPlan> => {
  if (!wakeWorkspace) assertCronOwnerNotOpening(sessionId);
  assertRecoveryQueues(runtimes.workers.values(), sessionId);
  const manifest = JSON.parse(await readFile(join(runtimeRoot, 'manifest.json'), 'utf8'));
  if (!manifest.patches?.includes('desktop-cron-recovery')) throw new Error('This runtime does not support gated Cron recovery');
  const task = wakeWorkspace ? undefined : (await cronManagement.list(cronWorkspaces())).tasks.find(task => task.key === key);
  if (!wakeWorkspace && (!task?.durable || !sessionOwnedCron && task.runtimeId)) throw new Error('Select an offline durable task');
  if (sessionOwnedCron && task && (task.scheduling || task.association?.source !== 'native' || task.association.sessionId !== sessionId))
    throw new Error('Select a task owned by this conversation with a future schedule');
  const requestedWorkspace = wakeWorkspace ?? task!.workspace;
  if (isTaskWorktreePath(requestedWorkspace)) throw new Error('Open this worktree from its original task');
  const workspace = await workspaceDirectory(requestedWorkspace);
  if (isTaskWorktreePath(workspace)) throw new Error('Open this worktree from its original task');
  const resident = sessionOwnedCron ? cronOwnerResident(sessionId) : undefined;
  if (resident && (wakeWorkspace || resident.status !== 'connected' || resident.stopping || resident.mutating || task?.runtimeId !== resident.id))
    throw new Error('This conversation already has a host; refresh its state');
  if (!sessionOwnedCron) for (const worker of runtimes.workers.values()) {
    if (worker.status === 'disconnected') continue;
    if (await samePath(worker.cwd, workspace)) throw new Error('This project already has a host; refresh its state');
  }
  const targets = (await listSessions()).filter(session => session.id === sessionId);
  const [target] = targets;
  if (!target?.path || isTaskWorktreePath(target.cwd) || sessionOwnedCron && targets.length !== 1 || preferences.archivedSessionIds?.includes(sessionId)
    || !(await samePath(target.cwd, workspace)))
    throw new Error('Select an available conversation in this project');
  const sessionPath = await managedSessionFile(join(dataRoot, 'sessions'), target.path);
  const sessionInfo = await stat(sessionPath);
  const saved = await savedCronJobs(workspace);
  if (!saved.trusted) throw new Error('Project trust is required for recovery');
  if (saved.incomplete) throw new Error('Cron storage is unavailable');
  const rows = cronJobs(saved.jobs, sessionOwnedCron, sessionOwnedCron ? 500 : 50);
  const selected = wakeWorkspace ? rows.find(row => ownedCronKey(workspace, row) === key) : task;
  if (!selected) throw new Error('Cron task changed; refresh');
  const owned = sessionOwnedCron ? await inspectOwnedCronJobs(rows, selected, sessionId, sessionPath, sameCronSessionFile) : undefined;
  const jobs = owned?.jobs ?? rows.filter(job => job.durable).sort((a, b) => a.id.localeCompare(b.id));
  if (!sessionOwnedCron && !jobs.some(job => job.id === selected.id && job.createdAt === selected.createdAt))
    throw new Error('Cron task changed; refresh');
  const options = await admin.request('session_options', { cwd: workspace });
  const model = options.models?.find((model: Model) => model.provider === options.model?.provider && model.id === options.model?.id);
  if (!model) throw new Error('No configured model is available for recovery');
  const settings = await admin.request('settings', { cwd: workspace });
  const official = options.officialModel === true;
  if (official) assertCronRecoveryAccount(settings.account);
  const profile = settings.profiles?.find((profile: { id: string }) => profile.id === settings.account?.profile);
  const account = official ? `${profile?.title ?? settings.account?.profile ?? 'Step'}${settings.account?.userId ? ` · ${settings.account.userId}` : ''}`
    : `${providerModelNames([model], appliedAuthData)[0]?.providerName ?? model.provider} · 当前供应商配置`;
  return { workspace, jobs, sessionId, sessionName: target.name || target.firstMessage.slice(0, 80) || sessionId.slice(0, 8),
    sessionPath, sessionStamp: JSON.stringify([sessionInfo.size, sessionInfo.mtimeMs, sessionInfo.ino]),
    configurationRef: createHash('sha256').update(JSON.stringify(appliedAuthData)).digest('hex'), account, model,
    ...(sessionOwnedCron ? inspectCronOwnerHistory(workspace, sessionId)
      : { unconfirmed: cronHistoryFailed || cronHistory.uncertain(workspace) }),
    ...(owned ? { owner: owned.owner } : {}), ...(resident ? { onlineRuntimeId: resident.id } : {}) };
};
const launchCronRecovery = async (plan: CronRecoveryPlan, authorized: () => boolean = () => true) => {
  assertRecoveryQueues(runtimes.workers.values(), plan.sessionId);
  const manifest = JSON.parse(await readFile(join(runtimeRoot, 'manifest.json'), 'utf8'));
  if (plan.automaticBefore !== undefined && !manifest.patches?.includes('desktop-cron-recovery-guard'))
    throw new Error('This runtime does not support safe automatic Cron recovery');
  if (sessionOwnedCron !== Boolean(plan.owner) || plan.owner && Date.now() >= plan.owner.before)
    throw new Error('The reviewed Cron schedule is no longer available');
  if (settingsMutation) throw new Error('capability:busy');
  // Recovery is explicitly confirmed and starts gated, without changing the viewed chat.
  const worker = await runtimes.prepareSaved(nodePath, join(runtimeRoot, 'step/dist/bundle/step.js'), plan.workspace,
    { ...sessionEnvironment(plan.workspace, sessionProject(preferences, plan.sessionId, plan.workspace)), DESKTOP_CRON_RECOVERY: '1', STEP_PERMISSION_PRESET: 'ask' }, { id: plan.sessionId, path: plan.sessionPath });
  const rpc = worker.rpc;
  let activated = false;
  try {
    if (worker.state?.sessionId !== plan.sessionId) throw new Error('Recovery conversation identity changed');
    await rpc.request('set_model', { provider: plan.model.provider, modelId: plan.model.id });
    await runtimes.read(worker);
    if (worker.permissionPreset !== 'ask' || worker.state?.model?.provider !== plan.model.provider || worker.state?.model?.id !== plan.model.id
      || runtimes.isBusy(worker)) throw new Error('Could not verify the recovery model and approval policy');
    const loaded = await rpc.request('desktop_cron', { action: 'list', ...(plan.owner ? { sessionId: plan.sessionId } : {}) });
    if (loaded.trusted !== true) throw new Error('Project trust changed while opening the host');
    const jobs = cronJobs(loaded.jobs, sessionOwnedCron);
    if (plan.owner) assertOwnedRecoveryJobs(plan.sessionId, plan.owner.revisions, jobs);
    else assertRecoveryJobs(plan.jobs, jobs);
    if (createHash('sha256').update(JSON.stringify(appliedAuthData)).digest('hex') !== plan.configurationRef)
      throw new Error('Recovery account changed while opening the host');
    if (!plan.owner) await cronBindings.set(plan.workspace, plan.jobs, plan.sessionId, 'recovered');
    assertRecoveryQueues(runtimes.workers.values(), plan.sessionId);
    await runtimes.modelReady(worker);
    await pluginHosts.attach(worker);
    await runtimes.waitForTools(worker, plan.automaticBefore === undefined ? undefined : Math.max(0, plan.automaticBefore - Date.now()));
    if (worker.rpc !== rpc || worker.status !== 'connected' || worker.stopping || worker.mutating
      || worker.state?.sessionId !== plan.sessionId || !worker.cronGated || runtimes.workers.get(worker.id) !== worker)
      throw new Error('Recovery host changed before opening the Cron gate');
    if (plan.automaticBefore !== undefined && (quitting || quitPending || updateInstalling || settingsMutation
      || providerSettingsPending || providerApplyFailed || undoBusy || deletingArchived || preferences.archivedSessionIds?.includes(plan.sessionId)
      || !cronProjectRegistered(plan.workspace, plan.sessionId) || cronHistoryUnavailable(plan.workspace)
      || cronHistory.uncertain(plan.workspace, plan.sessionId)
      || Date.now() >= plan.automaticBefore || !authorized()
      || createHash('sha256').update(JSON.stringify(appliedAuthData)).digest('hex') !== plan.configurationRef))
      throw new Error('Automatic Cron recovery is no longer available');
    assertRecoveryQueues(runtimes.workers.values(), plan.sessionId);
    await desktopHookBridge.ensureAdmission(worker, 'cron');
    // The resume helper removes explicit rejections; uncertain delivery must retain the host.
    activated = true;
    await resumeCronHost(rpc, () => runtimes.remove(worker), plan.owner?.before ?? plan.automaticBefore,
      plan.owner ? { sessionId: plan.sessionId, revisions: plan.owner.revisions } : undefined);
    worker.cronGated = false;
    runtimes.publish();
    const retired = [...runtimes.workers.values()].filter(previous => previous !== worker
      && previous.status === 'disconnected' && previous.state?.sessionId === plan.sessionId);
    const viewedRuntime = retired.find(previous => previous.id === runtimes.activeId);
    const restoreViewed = !sessionDraft && Boolean(viewedRuntime);
    if (restoreViewed) {
      selectRuntime('main', worker);
      emit({ type: 'desktop_runtime_replaced', previousRuntimeId: viewedRuntime!.id, runtimeId: worker.id, sessionId: plan.sessionId });
    }
    if (retired.some(previous => previous.id === miniView.runtimeId)) replaceMiniRuntime(worker);
    for (const previous of retired) await runtimes.remove(previous);
    recordCronRecovery(plan, 'recovered');
    emit({ type: 'desktop_cron_changed' });
    emit({ type: 'desktop_sessions_changed' });
    return { sessionId: plan.sessionId, runtimeId: worker.id };
  } catch (error) {
    if (!activated) {
      if (worker.rpc === rpc && runtimes.workers.get(worker.id) === worker) await runtimes.remove(worker);
    }
    else {
      worker.cronGated = false;
      runtimes.publish();
      emit({ type: 'desktop_cron_changed' });
    }
    recordCronRecovery(plan, activated ? 'recovery_blocked' : 'recovery_failed');
    throw error;
  }
};
function recordCronRecovery(plan: CronRecoveryPlan, state: 'recovered' | 'recovery_failed' | 'recovery_blocked') {
  if (!sessionOwnedCron) return cronHistory.record(plan.workspace, plan.sessionId, state);
  try { cronHistory.record(plan.workspace, plan.sessionId, state); }
  catch (error) {
    failedCronHistoryProjects.add(cronWorkspaceKey(plan.workspace));
    void crashLog.record('cron-history', error);
  }
}
const cronAutomatic = new CronAutoRecovery(join(app.getPath('userData'), 'cron-recovery-authorizations'),
  inspectCronRecovery, launchCronRecovery, workspace => !cronHistoryFailed && !cronHistory.uncertain(workspace), Date.now,
  (workspace, sessionId) => cronHistory.record(workspace, sessionId, 'recovery_blocked'),
  error => { void crashLog.record('cron-auto-recovery', error); }, undefined, !sessionOwnedCron);
const cronWake = new CronSessionWake(join(app.getPath('userData'), 'cron-session-wake'));
const cronRecovery = new CronRecovery(inspectCronRecovery, launchCronRecovery, Date.now, async (key, plan) => {
  if (cronHistoryUnavailable(plan.workspace)) throw new Error('Cron history is unavailable; automatic recovery remains off');
  if (sessionOwnedCron) {
    const review = cronHistory.ownerReview(plan.workspace, plan.sessionId);
    if (review.automaticUnavailable || review.unconfirmed && !plan.unconfirmed)
      throw new Error('Cron execution history changed; automatic wake remains off');
    if (plan.unconfirmed) cronHistory.acknowledge(plan.workspace, plan.sessionId);
    await cronWake.enable(plan);
    emit({ type: 'desktop_cron_changed' });
  } else {
    cronHistory.acknowledge(plan.workspace);
    await cronAutomatic.enable(key, plan);
  }
});
let scanningCronWake = false;
const cronWakeAvailable = () => !transition && !sessionNavigation.busy && !miniNavigation.busy
  && !settingsMutation && !providerSettingsPending && !providerApplyFailed
  && !undoBusy && !deletingArchived && !quitting && !quitPending && !updateInstalling;
async function trySessionCronWake() {
  if (!sessionOwnedCron || scanningCronWake || !cronWakeAvailable()) return;
  scanningCronWake = true;
  const report = (error: unknown) => { void crashLog.record('cron-session-wake', error); };
  const inventories = new Map<string, CronRuntimeJob[]>();
  try {
    await cronWakeLaunches.scan(cronWake.grants(report), async grant => {
      const { workspace, sessionId } = grant;
      if (cronOwnerResident(sessionId) || openingSessions.has(sessionId) || preferences.archivedSessionIds?.includes(sessionId)
        || !cronProjectRegistered(workspace, sessionId) || cronHistoryUnavailable(workspace) || cronHistory.uncertain(workspace, sessionId)) return;
      const inventoryKey = cronWorkspaceKey(workspace);
      let rows = inventories.get(inventoryKey);
      if (!rows) {
        const saved = await savedCronJobs(workspace);
        if (!saved.trusted || saved.incomplete) return;
        rows = cronJobs(saved.jobs, true, 500);
        inventories.set(inventoryKey, rows);
      }
      const next = nextCronWake(grant, rows, Date.now());
      if (!next || openingSessions.has(sessionId) || cronOwnerResident(sessionId)) return;
      return async () => {
        const current = await cronWake.get(workspace, sessionId);
        if (!current || current.blocked) return;
        const plan = await inspectCronRecovery(ownedCronKey(workspace, next), sessionId, workspace);
        if (plan.unconfirmed || plan.automaticUnavailable || !matchesCronWake(current, plan) || !plan.owner
          || plan.owner.before <= Date.now() || Math.min(...plan.jobs.map(job => job.nextFireAt)) - Date.now() > cronWakeLeadMs) return;
        const automaticBefore = plan.owner.before;
        try { await cronWake.activate(current, authorized => launchCronRecovery({ ...plan, automaticBefore }, authorized)); }
        finally { emit({ type: 'desktop_cron_changed' }); }
      };
    }, cronWakeAvailable, report);
  } catch (error) { report(error); }
  finally { scanningCronWake = false; }
}
async function tryAutomaticCron(workspace?: string) {
  if (sessionOwnedCron || transition || settingsMutation || providerSettingsPending || undoBusy || deletingArchived || quitting || quitPending) return;
  transition = true;
  try { await cronAutomatic.run(workspace); }
  catch (error) { void crashLog.record('cron-auto-recovery', error); }
  finally { transition = false; emit({ type: 'desktop_cron_changed' }); }
}
function sharedTabOnly(run?: LocalPreviewRun) {
  return Boolean(run?.handoff && (!run.handoff.persistentWorker || run.handoffAttempted));
}
function stopPreviewRun(run: LocalPreviewRun) {
  run.stoppedByUser = true;
  run.stopRevision = (run.stopRevision ?? 0) + 1;
}
const collaboration: SessionCollaboration = new SessionCollaboration(runtimes, join(runtimeRoot, 'desktop-sessions.mjs'), () => preferences.language,
  (worker, message) => { pendingMessages.enqueue(worker, message, { message }); },
  { extensionPath: join(runtimeRoot, 'desktop-remote.mjs'),
    sendImage: (worker, path, caption, signal) => remote.deliverImage(worker, path, caption, signal) },
  new SessionAttachmentExports(join(app.getPath('userData'), 'cache', 'session-attachment-exports')),
  (worker, url) => {
    if (quitting || !browser) throw new Error('Desktop browser is unavailable');
    const run = localPreviewRuns.get(worker);
    if (sharedTabOnly(run)) throw new Error('This turn was authorized for the shared tab only. Do not open a replacement page.');
    return browser.openPreview(browserOwner(undefined, worker), url, run ? () => stopPreviewRun(run) : undefined);
  }, async (worker, raw, signal) => {
    const owner = browserOwner(undefined, worker);
    const goalRef = desktopHookBridge.localGoalPreviewRun(worker);
    const runs = goalRef ? goalPreviewRuns : localPreviewRuns;
    let run = runs.get(worker);
    if (raw.operation === 'shared-context' && Object.keys(raw).length === 2)
      return { mode: browser && !quitting && run?.handoff ? browser.sharedMode(owner, run.handoff) : null,
        turnId: run && (run.turnId ??= randomUUID()),
        ...(!goalRef && run && !run.handoff && !run.stoppedByUser ? { previewRun: run.previewRun ??= randomUUID() } : {}),
        persistent: Boolean(run?.handoff?.persistentWorker) };
    if (goalRef && run?.goal?.ref !== goalRef && worker.runActive && !hasScheduledCron(worker.cron)) {
      run = { playwrightRevealed: false, goal: { ref: goalRef } };
      runs.set(worker, run);
    }
    const transport = worker.rpc;
    const stopRevision = run?.stopRevision;
    const localRunCurrent = () => Boolean(browser && !quitting && !quitPending && owner && run && runs.get(worker) === run
      && worker.rpc === transport && worker.status === 'connected' && run.stopRevision === stopRevision
      && run.goal?.ref === desktopHookBridge.localGoalPreviewRun(worker)
      && worker.runActive && !worker.stopping && !worker.mutating && !worker.remoteAttached && !worker.cronGated
      && !hasScheduledCron(worker.cron)
      && runtimes.workers.get(worker.id) === worker && browserOwner(undefined, worker) === owner);
    const requireLocalRun = () => {
      if (!browser || !localRunCurrent() || signal?.aborted)
        throw new Error('Built-in Playwright requires an active local Desktop conversation');
      return browser;
    };
    const tabs = requireLocalRun();
    const { lane, previewRun, childId, request } = previewRequest(raw);
    if (!run) throw new Error('Preview turn expired');
    const children = run.children ??= new Map<string, { tabId?: string; released?: boolean }>();
    const childKey = (id: string) => `${worker.id}:preview:${id}`;
    if (request.operation === 'list_children')
      return { content: [{ type: 'text', text: JSON.stringify([...children].filter(([id, child]) =>
        child.tabId && !child.released && tabs.hasPreview(childKey(id), child.tabId)).map(([id]) => id)) }] };
    if (childId !== undefined) {
      const child = typeof childId === 'string' && children.get(childId);
      if (!child || child.released || !child.tabId || lane !== undefined || previewRun !== undefined ||
          !['snapshot', 'screenshot'].includes(String(raw.operation))) throw new Error('Child preview unavailable or read-only');
      return tabs.controlPlaywright(childKey(childId as string), owner, previewInput(request), signal, child.tabId);
    }
    let child: { tabId?: string; released?: boolean } | undefined;
    let controller = worker.id;
    if (lane !== undefined || previewRun !== undefined) {
      if (typeof lane !== 'string' || !/^[a-f0-9-]{36}$/.test(lane) || !run.previewRun || previewRun !== run.previewRun ||
          run.goal || run.handoff || raw.operation === 'attach') throw new Error('Invalid child preview authority');
      controller = childKey(lane);
      child = children.get(lane);
      if (!child) {
        if (children.size >= 128) throw new Error('Child preview limit reached');
        children.set(lane, child = {});
      }
      if (raw.operation === 'release-child') {
        child.released = true;
        tabs.stopPlaywright(controller);
        return { released: true };
      }
      if (child.released || run.stoppedByUser) throw new Error('Child preview stopped');
    }
    const input = previewInput(request);
    if (input.action === 'attach') {
      const grant = run?.handoff;
      if (!run || !grant || run.stoppedByUser || run.handoffAttempted)
        throw new Error('No tab is available to attach for this turn. Ask the user to share the intended tab from Browser.');
      run.handoffAttempted = true;
      const grantAuthorized = () => localRunCurrent() && !run.stoppedByUser
        && (grant.mode === 'read' || (grant.persistentWorker === worker.id && worker.permissionPreset === 'full-access'));
      if (!grantAuthorized())
        throw new Error('The shared tab is no longer available');
      await tabs.attachPlaywright(owner, worker.id, grant, grantAuthorized, signal, () => stopPreviewRun(run));
      return { content: [{ type: 'text', text: grant.mode === 'control'
        ? 'Attached to the original shared page with Full Access tab control, without navigating. Inspect it before acting. Navigation stays on this origin. Submit only when the user’s task authorizes it; if the user will submit, fill only.'
        : 'Attached to the original shared page in view-only mode, without navigating. Use snapshot or screenshot.' }] };
    }
    if (input.action !== 'start') {
      if (run?.goal && !run.goal.tabId) throw new Error('No approved Playwright preview in this conversation');
      return tabs.controlPlaywright(controller, owner, input, signal, child?.tabId ?? run?.goal?.tabId);
    }
    if (sharedTabOnly(run)) throw new Error('This turn was authorized for the shared tab only. Do not open a replacement page.');
    const target = browserAutomationTarget(input.url);
    const scope = target.scope;
    if (child && scope.kind !== 'local') throw new Error('Subagents require a local HTTP preview');
    if (scope.kind === 'public') {
      if (run?.goal) throw new Error('Goal automation is limited to local previews');
      await tabs.profilesReady;
      scope.signedIn = tabs.profiles.usesAgentProfile(scope.site);
    }
    requireLocalRun();
    const zh = preferences.language === 'zh';
    const preset = worker.permissionPreset;
    const current = () => localRunCurrent() && !child?.released && worker.permissionPreset === preset
      && (scope.kind !== 'public' || scope.signedIn === tabs.profiles.usesAgentProfile(scope.site));
    const confirmLocal = (abort?: AbortSignal) => runtimes.confirm(worker,
      zh ? '允许 Playwright 验收本地预览？' : 'Allow Playwright to test this local preview?',
      zh ? `仅可操作当前连接的 ${new URL(target.url).origin} 隔离预览，包括填写和提交测试表单。不会读取其他标签的登录状态。断开后授权失效。`
        : `Control only this isolated ${new URL(target.url).origin} preview, including filling and submitting test forms. Other tabs and their sign-ins are not accessible. Permission ends on disconnect.`,
      abort, undefined, run.goal ? { id: randomUUID(), localOnly: true, preformatted: true } : undefined);
    // User Stop requires a new explicit grant, even in Full Access.
    const resumed = scope.kind === 'local' && run.stoppedByUser;
    if (resumed && !await confirmLocal(signal)) throw new Error('Playwright preview was not approved');
    if (scope.kind === 'public' && !autoApprovePublicSite(preset, run, scope)) {
      const approved = await runtimes.confirm(worker, zh ? '允许 Agent 浏览此网站？' : 'Allow the agent to browse this site?',
        scope.signedIn
          ? (zh ? `本轮按站点预设使用 Agent 专用资料查看 ${scope.site}。不会使用「我的浏览器」，也不会代你填写或提交。`
            : `This turn may view ${scope.site} with the Agent profile configured in Settings. My browser is not used. Fields and submissions are unavailable.`)
          : (zh ? `本轮可在隔离的内置标签页浏览 ${scope.site}，不使用你的登录状态，不上传文件，也不会切到前台。你可以随时停止。`
            : `This turn may browse ${scope.site} in an isolated built-in tab without using your sign-ins, uploading files or taking foreground focus. You can stop it at any time.`), signal);
      if (!approved) throw new Error('Browser site was not approved');
    }
    const control = previewControl(() => worker.permissionPreset, abort => {
      if (resumed) return Promise.resolve(true);
      if (scope.kind !== 'public') return confirmLocal(abort);
      return runtimes.confirm(worker, zh ? '允许操作这个匿名网页？' : 'Allow interaction with this anonymous page?',
        zh ? `仅可在当前 ${scope.site} 匿名标签中点击、输入和按键。不会使用你的登录状态。断开后授权失效。`
          : `Click, type and press keys in this anonymous ${scope.site} tab only. Your sign-ins are not used. Permission ends on disconnect.`, abort);
    });
    const preview = await requireLocalRun().startPlaywright(owner, controller, target, signal, () => {
      requireLocalRun();
      if (!run || scope.kind === 'public' || run.playwrightRevealed) return false;
      run.playwrightRevealed = true;
      return true;
    }, () => {
      if (child) child.released = true;
      else stopPreviewRun(run);
    }, current, Boolean(child || run.goal), control);
    if (!current() || signal?.aborted) throw new Error('Preview turn expired');
    if (child) child.tabId = preview.tabId;
    if (run?.goal) run.goal.tabId = preview.tabId;
    if (scope.kind === 'public' && run) {
      run.publicSite = { site: scope.site, signedIn: scope.signedIn === true };
      if (scope.signedIn) return { content: [{ type: 'text', text: `Opened ${scope.site} in the configured Agent profile. This is view-only; use snapshot or screenshot.` }] };
      return { content: [{ type: 'text', text: `Playwright connected to an isolated built-in tab for ${scope.site}. The Browser panel stays as the user left it. Use snapshot before clicking.` }] };
    }
    return { content: [{ type: 'text', text: `Playwright connected to the original preview tab at ${new URL(preview.url).origin}. The Browser panel reveals it once per turn in this conversation. Use snapshot before clicking.` }] };
  },
  { ready: webSearchReady, search: (query, signal) => searchWeb(webSearchRuntimeReady() ? authData : {}, query, signal) },
  localSessionSources, openFrontendForAgent, worker => localPreviewRuns.get(worker), async (worker, data, authorized, signal) => {
    const sessionId = worker.state?.sessionId, workspace = workerProject(worker), cwd = worker.cwd;
    const turn = localPreviewRuns.get(worker);
    // The UI may inspect a project's new primary, but an agent's authority
    // stays with its executing shell or its verified worktree.
    const primary = workspace && primaryWorkspace(workspace);
    const linked = sessionId ? preferences.workspaceSessionWorktrees?.[sessionId] : undefined;
    const current = () => Boolean(turn?.githubAllowed && localPreviewRuns.get(worker) === turn && authorized() && !sessionDraft
      && !worker.stopping && !worker.mutating && worker.runActive && worker.status === 'connected'
      && !worker.remoteAttached && !externallyOwned(worker) && !worker.cronGated && !hasScheduledCron(worker.cron)
      && !desktopHookBridge.localGoalPreviewRun(worker) && !frontendAgent.fromFrontend(worker)
      && workerProject(worker) === workspace && worker.cwd === cwd && worker.state?.sessionId === sessionId
      && workspace && primaryWorkspace(workspace) === primary && sessionId && preferences.workspaceSessionWorktrees?.[sessionId] === linked);
    if (!sessionId || !workspace || !resolveGitIdentity || !current()) return { error: 'LOCAL_CONVERSATION_REQUIRED' };
    if (!linked && !isTaskWorktreePath(cwd) && (!primary || !await samePath(cwd, primary))) return { error: 'SESSION_CHANGED' };
    return resolveGitIdentity.agent({ workspace, sessionId }, data, current, () => worker.permissionPreset === 'full-access', signal);
  }, (worker, data, current) => projectMemory.request(worker, data, current),
  new SessionAudio(new StepAudio((url, init) => net.fetch(String(url), init)), runtimes,
    () => quitting || settingsMutation || providerSettingsPending || providerApplyFailed ? {} : appliedAuthData,
    () => preferences.language === 'zh'));
function recycleSessionRuntimes() {
  if (settingsMutation || transition && !sessionNavigation.busy) return;
  void runtimes.recycle(worker => settingsMutation || sessionNavigation.pending(worker.state?.sessionId))
    .catch(error => crashLog.record('runtime-recycle', error));
}
setInterval(recycleSessionRuntimes, 60000).unref();
const admin = new RpcProcess(event => {
  if (event.type === 'auth_url') {
    try {
      const url = new URL(event.url);
      if (url.protocol !== 'https:' || !['platform.stepfun.com', 'platform.stepfun.ai'].includes(url.hostname)) throw new Error('Untrusted login URL');
      void shell.openExternal(url.href);
      emit({ type: 'desktop_auth', status: 'waiting' });
    } catch { emit({ type: 'desktop_error', message: 'Login URL rejected' }); }
  }
});
let preferenceWrites: Promise<void> = Promise.resolve();
let workspaceMembershipWrites: Promise<unknown> = Promise.resolve();
let sessionLabelWrites: Promise<unknown> = Promise.resolve();
function queuePreferenceWrite(commit: () => Promise<void>) {
  const write = preferenceWrites.catch(() => {}).then(commit);
  preferenceWrites = write;
  return write;
}
async function persistPreferences(next: Preferences, generations: HookWorkspaceGenerations) {
  const contents = JSON.stringify({ ...next, hookWorkspaceGenerations: Object.fromEntries(generations) }, null, 2);
  const tmp = `${preferencesFile}.tmp`;
  await writeFile(tmp, contents);
  await rename(tmp, preferencesFile);
}
function savePreferences() {
  return queuePreferenceWrite(() => persistPreferences(preferences, hookWorkspaceGenerations));
}
function editWorkspaceMembership<T>(edit: () => Promise<T>): Promise<T> {
  const pending = workspaceMembershipWrites.catch(() => {}).then(edit);
  workspaceMembershipWrites = pending;
  return pending;
}
type PublishHookWorkspace = (commit: () => void) => Promise<void>;
function saveWorkspacePreferences(update: (preferences: Preferences) => Preferences, change?: HookWorkspaceGenerationChange,
  publish?: PublishHookWorkspace) {
  return queuePreferenceWrite(async () => {
    const next = update(preferences);
    const generations = nextHookWorkspaceGenerations(hookWorkspaceGenerations, next.workspaces, change);
    await persistPreferences(next, generations);
    // Retain UI preference edits that arrived while the file was writing.
    const commit = () => { preferences = update(preferences); hookWorkspaceGenerations = generations; };
    if (publish) await publish(commit);
    else commit();
  });
}
const saveWorkspaceList = (workspaces: Preferences['workspaces'], publish: PublishHookWorkspace) =>
  saveWorkspacePreferences(current => ({ ...current, workspaces }), undefined, publish);
async function withHookWorkspaceChange<T>(paths: readonly string[], change: (publish: PublishHookWorkspace) => Promise<T>): Promise<T> {
  if (!paths.length) return change(async commit => { commit(); });
  const peers = new Set<SessionRuntime>();
  const checked = new Map<SessionRuntime, string>();
  const authorityPath = (worker: SessionRuntime) => taskHookWorkspaces.parent(worker) ?? worker.cwd;
  const suspendPeers = async (commit?: () => void) => {
    const unchecked = () => [...runtimes.workers.values()].filter(worker => checked.get(worker) !== authorityPath(worker));
    let candidates = unchecked();
    while (candidates.length) {
      await Promise.all(candidates.map(async worker => {
        const authority = authorityPath(worker);
        checked.set(worker, authority);
        if (!(await Promise.all(paths.map(path => samePath(authority, path)))).some(Boolean)
          || runtimes.workers.get(worker.id) !== worker || authorityPath(worker) !== authority || peers.has(worker)) return;
        peers.add(worker);
        hookWorkspaceSuspended.add(worker);
        desktopHookBridge.suspendWorkspace(worker);
        refreshDeclarativeHookWorkspace(worker);
        const target = hookRun.get(worker);
        hookRun.delete(worker);
        if (target) void target.project.then(ref => { if (ref) hooks.clearRun(ref, target.sessionId, target.runId); });
      }));
      candidates = unchecked();
    }
    // Cover workers opened during the write, including background imports
    // that do not take the global navigation lock.
    commit?.();
  };
  await suspendPeers();
  try { return await change(suspendPeers); }
  finally {
    for (const worker of peers) {
      hookWorkspaceSuspended.delete(worker);
      desktopHookBridge.resumeWorkspace(worker);
      if (runtimes.workers.get(worker.id) !== worker) continue;
      refreshDeclarativeHookWorkspace(worker);
      openRuntimeHooks(worker);
    }
  }
}
async function retireHookWorkspace(path: string, update: (preferences: Preferences) => Preferences, destination?: string,
  registration = destination) {
  update(preferences); // Validate before cancelling any resident work.
  await withHookWorkspaceChange(destination === undefined ? [path] : [path, destination], async publish => {
    const projectRef = await hookProjects.workspace(path);
    await saveWorkspacePreferences(update, { relocate: registration }, publish);
    if (!projectRef) return;
    const result = await Promise.allSettled([hooks.forgetProject(projectRef), hookRuntime.forgetProject(projectRef)]);
    if (result.some(item => item.status === 'rejected'))
      await crashLog.record('hook-project-revocation', new Error('Could not purge retired Hook settings')).catch(() => {});
  });
}
async function saveLiveSessionName(worker: SessionRuntime, name: string, source: 'manual' | 'automatic' = 'manual') {
  const rpc = worker.rpc, sessionId = worker.state?.sessionId;
  if (!sessionId) throw new Error('Session identity is unavailable');
  worker.operations++;
  try {
    await rpc.request('set_session_name', { name }, source === 'automatic' ? 5000 : undefined);
    if (worker.rpc !== rpc || worker.state?.sessionId !== sessionId) throw new Error('Conversation state changed');
    worker.revision++;
    worker.state = { ...worker.state, sessionName: name };
    worker.automaticTitle = source === 'automatic' ? { sessionId, name } : undefined;
    runtimes.publish();
    emit({ type: 'desktop_sessions_changed' });
  } finally { worker.operations--; }
}
async function rememberModel(model: Model) {
  const previous = preferences.preferredModel;
  const selected = modelPreference(model)!;
  preferences.preferredModel = selected;
  try { await savePreferences(); }
  catch (error) {
    if (preferences.preferredModel === selected) preferences.preferredModel = previous;
    throw error;
  }
}
function draftModelState(draft: NonNullable<typeof sessionDraft>) {
  return { model: draft.model ? providerModelNames([draft.model], appliedAuthData)[0] : undefined,
    thinkingLevel: draft.thinkingLevel };
}
async function setDraftModel(draft: NonNullable<typeof sessionDraft>, type: 'set_model' | 'set_thinking_level',
  data: Record<string, unknown>) {
  const previous = draftModelWrites.get(draft);
  const write = (async () => {
    if (previous) await previous.catch(() => {});
    if (type === 'set_model') {
      const model = draft.models?.find(model => model.id === data.modelId && model.provider === data.provider);
      if (!model) throw new Error('Unknown model');
      await rememberModel(model);
      draft.model = model; draft.modelChanged = true;
      if (!model.thinkingLevels?.includes(draft.thinkingLevel!)) draft.thinkingLevel = defaultModelThinkingLevel(model);
      draft.thinkingChanged = Boolean(draft.thinkingLevel);
    } else {
      const level = text(data.level, 30);
      if (!draft.model?.thinkingLevels?.includes(level)) throw new Error('Unsupported thinking level');
      draft.thinkingLevel = level; draft.thinkingChanged = true;
    }
    const update = { draftId: draft.id, state: draftModelState(draft) };
    emit({ type: 'desktop_draft_model', ...update });
    return update;
  })();
  draftModelWrites.set(draft, write);
  try { return await write; }
  finally { if (draftModelWrites.get(draft) === write) draftModelWrites.delete(draft); }
}
let sessionCatalog: Session[] = [];
async function projectPrimaryHasTaskSessions(primary: string) {
  const key = pathKey(primary);
  const bindings = await taskWorkspaces.associations();
  if (![...bindings.values()].some(workspace => pathKey(workspace.project) === key)) return false;
  const usesPrimary = (id: string | undefined, cwd: string) => {
    const workspace = id && !isChildSession(id) ? bindings.get(id) : undefined;
    return workspace && pathKey(workspace.project) === key && pathKey(workspace.path) === pathKey(cwd);
  };
  if ([...runtimes.workers.values()].some(worker => usesPrimary(worker.state?.sessionId, worker.cwd))) return true;
  // Worktree bindings survive deletion. A binding without a conversation must not block an edit.
  const history: Session[] = await admin.request('sessions');
  return history.some(session => usesPrimary(session.id, session.cwd));
}
// Upstream spawns one real session per subagent so it can resume the child transcript.
// Those are an implementation detail of the subagent feature, not sessions the user opened,
// so they are kept out of the Desktop session list. The files stay on disk.
async function listSessions(signal?: AbortSignal): Promise<Session[]> {
  signal?.throwIfAborted();
  const upstream: Session[] = await admin.request('sessions', {}, signal ? 5000 : undefined);
  signal?.throwIfAborted();
  const taskBindings = await taskWorkspaces.associations().catch(() => undefined);
  const proposals = new Set([...runtimes.workers.values()].filter(worker => worker.mobileProposal).map(worker => worker.state?.sessionId));
  const visible = (id: string, cwd: string) => {
    const workspace = taskBindings?.get(id);
    return !proposals.has(id) && !isChildSession(id) && (workspace ? pathKey(workspace.path) === pathKey(cwd) : !isTaskWorktreePath(cwd));
  };
  const sessions: Session[] = upstream
    .filter(session => visible(String(session.id ?? ''), session.cwd))
    .map(session => ({ ...session, firstMessage: projectInstructionsInput(session.firstMessage) ?? session.firstMessage }));
  // Empty upstream sessions are persisted lazily, but must remain navigable.
  for (const worker of runtimes.workers.values()) {
    const id = worker.state?.sessionId;
    if (id && !worker.mobileProposal && visible(id, worker.cwd) && !sessions.some(session => session.id === id)) sessions.unshift({
      id, path: worker.state?.sessionFile ?? '', cwd: worker.cwd,
      name: worker.state?.sessionName, firstMessage: firstUserText(worker.messages), created: new Date(worker.createdAt ?? worker.touched).toISOString(),
      modified: new Date(worker.touched).toISOString(), messageCount: worker.messages.length,
    });
  }
  const catalog = await Promise.all(sessions.map(async s => {
    const task = taskBindings?.get(s.id);
    const cwd = task || isTaskWorktreePath(s.cwd) ? s.cwd : relocatedWorkspace(s.cwd, preferences, s.id);
    const workspacePath = task && pathKey(task.path) === pathKey(cwd)
      ? sessionProject(preferences, s.id, task.project) : await sessionWorkspacePath(cwd, s.id);
    return { ...s, cwd, workspacePath, independent: !workspacePath };
  }));
  signal?.throwIfAborted();
  sessionCatalog = catalog;
  return sessionCatalog;
}
function cachedSessions(): Session[] {
  const sessions = new Map(sessionCatalog.map(session => [session.id, { ...session }]));
  for (const worker of runtimes.workers.values()) {
    const id = worker.state?.sessionId;
    if (!id || worker.mobileProposal || isChildSession(id)) continue;
    const previous = sessions.get(id);
    if (!previous && isTaskWorktreePath(worker.cwd) && !preferences.workspaceSessionProjects?.[id]) continue;
    const workspacePath = workerProject(worker);
    sessions.set(id, {
      ...previous, id, path: worker.state?.sessionFile ?? previous?.path ?? '', cwd: worker.cwd,
      firstMessage: firstUserText(worker.messages) || previous?.firstMessage || '',
      name: worker.state?.sessionName ?? previous?.name,
      messageCount: worker.messages.length, created: previous?.created ?? new Date(worker.createdAt ?? worker.touched).toISOString(),
      modified: previous?.modified ?? new Date(worker.touched).toISOString(),
      independent: !workspacePath, workspacePath,
    });
  }
  for (const worker of runtimes.workers.values())
    if (worker.mobileProposal && worker.state?.sessionId) sessions.delete(worker.state.sessionId);
  return [...sessions.values()];
}
function registeredTaskWorktreeProject(project: string) {
  const registered = preferences.workspaces.find(path => pathKey(path) === pathKey(project));
  if (!registered) throw new Error('Unknown workspace');
  return registered;
}
const taskWorktreeReads = new Map<string, Promise<ProjectTaskWorktree[]>>();
function projectTaskWorktrees(project: string) {
  const key = pathKey(project);
  const current = taskWorktreeReads.get(key);
  if (current) return current;
  const pending = readProjectTaskWorktrees(project).finally(() => taskWorktreeReads.delete(key));
  taskWorktreeReads.set(key, pending);
  return pending;
}
async function readProjectTaskWorktrees(project: string): Promise<ProjectTaskWorktree[]> {
  const entries = await taskWorkspaces.inventory(project);
  registeredTaskWorktreeProject(project);
  if (!entries.length) return [];
  const cached = new Map(cachedSessions().map(session => [session.id, session]));
  const needsHistory = entries.some(({ sessionId }) => !cached.has(sessionId));
  const list = needsHistory ? await listSessions().catch(() => undefined) : undefined;
  registeredTaskWorktreeProject(project);
  const sessions = list ? new Map(list.map(session => [session.id, session])) : cached;
  const workers = new Map([...runtimes.workers.values()].filter(worker => worker.state?.sessionId)
    .map(worker => [worker.state!.sessionId!, worker]));
  return entries.map(({ sessionId, workspace, git }) => {
    const record = sessions.get(sessionId);
    const session = record && pathKey(record.cwd) === pathKey(workspace.path) ? record : undefined;
    const runtime = workers.get(sessionId);
    const worker = runtime && pathKey(runtime.cwd) === pathKey(workspace.path) ? runtime : undefined;
    const connected = worker?.status === 'connected';
    const activity = !worker ? 'not-open' : !connected ? 'unknown' : worker.pendingUI.size ? 'waiting'
      : runtimes.isBusy(worker) || hasBackgroundWork(worker) || worker.btwActive ? 'running' : 'idle';
    return {
      sessionId, path: workspace.path, branch: workspace.branch, activity, git,
      session: connected || session?.path && existsSync(session.path) ? 'available' : !needsHistory || list ? 'missing' : 'unknown',
      title: worker?.state?.sessionName || session?.name || (worker && firstUserText(worker.messages)) || session?.firstMessage || undefined,
    };
  });
}
function nativeExtensionSessions() {
  try {
    const ids = new Set(nativeStepMarket?.list().flatMap(pkg => pkg.enabled && pkg.sessionId ? [pkg.sessionId] : []));
    if (nativeStepSession) ids.add(nativeStepSession);
    return ids;
  } catch { return; } // Unreadable assignments cannot be authorized remotely.
}
function remoteSessions() {
  const native = nativeExtensionSessions();
  if (!native) return [];
  return cachedSessions().filter(session => !isChildSession(session.id) && !isTaskWorktreePath(session.cwd)
    && !native.has(session.id) && !preferences.archivedSessionIds?.includes(session.id))
    .map(session => {
      const worker = [...runtimes.workers.values()].find(worker => worker.state?.sessionId === session.id && worker.status === 'connected' && !worker.cronGated);
      const workspace = worker?.cwd ?? session.cwd;
      return { runtimeId: worker?.id, sessionId: session.id, name: session.name || session.firstMessage || 'Step Code',
        workspace, workspaceName: preferences.workspaceNames?.[pathKey(session.workspacePath ?? workspace)] || basename(workspace) };
    });
}
function remoteProjects() {
  const sessions = remoteSessions();
  return [...new Set([...preferences.workspaces.filter(path => !isTaskWorktreePath(path)),
    ...sessions.filter(session => !preferences.workspaceSessionWorktrees?.[session.sessionId]).map(session => session.workspace)])].map(workspace => ({
    workspace, name: preferences.workspaceNames?.[pathKey(workspace)]
      || sessions.find(session => session.workspace === workspace)?.workspaceName || basename(workspace),
  }));
}
function webSessions() {
  const native = nativeExtensionSessions();
  if (!native || !externalTasks.sessionIndexAvailable) return [];
  return cachedSessions().filter(session => !isChildSession(session.id) && !isTaskWorktreePath(session.cwd)
    && !native.has(session.id) && !preferences.archivedSessionIds?.includes(session.id) && !externalTasks.ownsSession(session.id)
    && ![...runtimes.workers.values()].some(worker => worker.state?.sessionId === session.id && externallyOwned(worker)))
    .map(({ id, cwd, name, modified }) => ({ id, cwd, name, modified }));
}
function webProjects() {
  return [...new Set([...preferences.workspaces.filter(path => !isTaskWorktreePath(path)), ...webSessions().map(session => session.cwd)])].map(workspace => ({
    workspace, name: preferences.workspaceNames?.[pathKey(workspace)] || basename(workspace),
    ...(preferences.workspaces.some(root => pathKey(root) === pathKey(workspace)) ? { canCreate: true as const } : {}),
  }));
}
function webRegisteredProjects() {
  return preferences.workspaces.filter(path => !isTaskWorktreePath(path)).map(workspace => ({ workspace,
    name: preferences.workspaceNames?.[pathKey(workspace)] || basename(workspace), canCreate: true as const }));
}
async function prepareRemoteSession(sessionId: string | undefined, workspace: string | undefined, source: RemotePreparationSource,
  externalPreset: 'ask' | 'approve-for-me' = 'ask'): Promise<SessionRuntime> {
  return withRemotePreparation(source, async () => {
    const worker = await prepareRemoteWorker(sessionId, workspace, externalPreset);
    emit({ type: 'desktop_sessions_changed' });
    return worker;
  });
}
async function withRemotePreparation<T>(source: RemotePreparationSource, prepare: () => Promise<T>): Promise<T> {
  if (transition || sessionNavigation.busy || settingsMutation || undoBusy || deletingArchived || quitting || quitPending
    || updateInstalling || providerSettingsPending) throw new Error('Desktop operation in progress');
  transition = true;
  let release!: () => void;
  remotePreparation = { id: ++remotePreparationSequence, source,
    done: new Promise<void>(resolve => { release = resolve; }) };
  try { return await prepare(); }
  finally { transition = false; remotePreparation = undefined; release(); }
}
async function prepareRemoteWorker(sessionId: string | undefined, workspace: string | undefined,
  externalPreset: 'ask' | 'approve-for-me' = 'ask', mobileProposal?: true, independentProposal?: true): Promise<SessionRuntime> {
    if (sessionId) assertCronOwnerNotOpening(sessionId);
    const target = sessionId ? remoteSessions().find(session => session.sessionId === sessionId) : undefined;
    if (sessionId && !target) throw new Error('Session is unavailable');
    const pending = sessionId ? openingSessions.get(sessionId) : undefined;
    if (sessionId && runtimes.hasSessionRetirement(sessionId)) throw new Error('Reopen this session locally before connecting Remote');
    if (target?.runtimeId) {
      const worker = runtimes.require(target.runtimeId);
      if (externalTasks.retains(worker)) throw new Error('This session belongs to an external task');
      return worker;
    }
    if (sessionId) {
      const worker = [...runtimes.workers.values()].find(worker => worker.state?.sessionId === sessionId);
      if (worker?.rpc.isResident && worker.status === 'disconnected')
        throw new Error('Reopen this session locally before connecting Remote');
      if (pending || miniNavigation.pending(sessionId) || worker?.status === 'connecting') throw new Error('Session is opening');
    }
    const saved = sessionId ? cachedSessions().find(session => session.id === sessionId) : undefined;
    if (sessionId && !saved?.path) throw new Error('Session history is unavailable');
    const cwd = target?.workspace ?? workspace;
    const newIndependent = cwd && !sessionId && mobileProposal && independentProposal
      && pathKey(dirname(cwd)) === pathKey(independentRoot);
    if (!cwd || !newIndependent && !remoteProjects().some(project => project.workspace === cwd)) throw new Error('Unknown Remote workspace');
    const canonical = await workspaceDirectory(cwd);
    if (pathKey(canonical) !== pathKey(cwd)) throw new Error('Open the canonical project locally before authorizing Remote');
    const sessionPath = saved?.path ? await managedSessionFile(join(dataRoot, 'sessions'), saved.path) : undefined;
    if (runtimes.hasSessionRetirement(sessionId, sessionPath)) throw new Error('Reopen this session locally before connecting Remote');
    // Preparing never activates the worker or consumes the local composer draft.
    // Cold/new remote hosts start in Ask; project trust remains a separate local decision.
    // Preserve the exact granted spelling after verifying its canonical identity.
    const entry = join(runtimeRoot, 'step/dist/bundle/step.js');
    const environment = { ...sessionEnvironment(cwd, sessionProject(preferences, sessionId, saved?.workspacePath ?? cwd)), ...movedSessionEnvironment() };
    const worker = sessionId && sessionPath
      ? await runtimes.prepareSaved(nodePath, entry, cwd, environment, { id: sessionId, path: sessionPath }, false, mobileProposal)
      : await runtimes.prepare(nodePath, entry, cwd, environment, undefined, undefined, false, undefined, mobileProposal);
    if ((sessionId && worker.state?.sessionId !== sessionId) || worker.permissionPreset !== 'ask') {
      await runtimes.remove(worker);
      throw new Error('Could not verify the Remote session identity and Ask policy');
    }
    if (externalPreset === 'approve-for-me') {
      try {
        await worker.rpc.request('prompt', { message: '/permissions approve-for-me' }, 125000);
        if ((worker.permissionPreset as string) !== externalPreset) throw new Error('connector:unavailable');
      } catch (error) { await runtimes.remove(worker); throw error; }
    }
    return worker;
}
async function snapshot(worker = runtimes.active, refresh = true, ignoreDraft = false, surface: Surface = 'main'): Promise<Snapshot> {
  const draft = ignoreDraft ? undefined : selectedDraft(surface);
  if (surface === 'mini' && !ignoreDraft) {
    worker = miniView.runtimeId ? runtimes.workers.get(miniView.runtimeId) : undefined;
    // Account changes may retire the transport. Keep the viewed history/draft,
    // but never expose that retired process as runnable.
    if (!worker && miniView.worker) worker = { ...miniView.worker, status: 'disconnected',
      state: miniView.worker.state ? { ...miniView.worker.state, isStreaming: false, isCompacting: false } : undefined,
      pendingUI: new Map() };
  }
  if (draft) worker = undefined;
  if (refresh && worker?.status === 'connected' && !worker.mutating) await runtimes.read(worker);
  const sessions = refresh && !providerProjectionUnsafe ? await listSessions() : cachedSessions();
  const runtimeSummaries = runtimes.summaries();
  const task = worker?.state?.sessionId ? await taskWorkspaces.find(worker.state.sessionId, worker.cwd).catch(() => undefined) : undefined;
  const projectPath = draft ? draft.workspace : worker
    ? task ? sessionProject(preferences, worker.state?.sessionId, task.project) : workerProject(worker) : undefined;
  const automaticTitles = new Map(runtimeSummaries.flatMap(runtime => runtime.automaticTitle
    ? [[runtime.sessionId, runtime.automaticTitle] as const] : []));
  return {
    windowPresentation: presentations[surface].get(composerKey(draft ? { draftId: draft.id } : worker?.state?.sessionId ? { sessionId: worker.state.sessionId } : undefined)),
    windowPresentationRevision: presentationRevisions[surface],
    residentPermissionPresets: residentPermissionPresets(),
    firstRun: { required: firstRun.required },
    nativeStepExtension: worker?.status === 'connected' ? worker.nativeStepExtension : undefined,
    quitReview: quitReview.state,
    runtimeExecution: surface === 'main' ? runtimeExecution?.snapshot() : undefined,
    statusAccount: statusAccount(appliedAuthData), suggestions: suggestionFlags(appliedAuthData),
    suggestionRound: worker?.state?.sessionId && !worker.state.isStreaming
      ? predictedTurns.snapshot(worker, worker.state.sessionId, worker.messages,
        selectedRuntime(surface) === worker.id && !selectedDraft(surface) && worker.status === 'connected'
        && !worker.failed && !worker.interrupted && !worker.stopping && !worker.runActive && !worker.busy
        && !worker.mobileProposal && !worker.state.isCompacting && !reviewActive(worker.launch?.review)) : undefined,
    browserOwner: surface === 'main' ? browserOwner(draft, worker) : undefined,
    startupWorkspaceIssue: surface === 'main' && !draft && !worker ? startupWorkspaceIssue : undefined,
    preferences: { ...preferences, workspace: draft ? draft.workspace : worker?.cwd ?? preferences.workspace }, projectPath, themePacks: themePacks.packs,
    draftTaskWorkspace: surface === 'main' && draft?.workspace ? Boolean(draft.isolatedTask) : undefined,
    draftWorkspaceTarget: surface === 'main' ? draft?.workspaceTarget : undefined,
    taskWorkspace: surface === 'main' && task ? { project: task.project, path: task.path, branch: task.branch } : undefined,
    customBackground: backgroundState, providerSettingsPending, providerApplyFailed, providerUpdate: providerUpdate(),
    status: draft ? 'ready' : worker?.status ?? status, draftId: draft?.id, runtimeId: worker?.id, runtimeStartupTiming: draft ? undefined : worker?.startupTiming, runtimes: sidebarRuntimes(runtimeSummaries), unreadSessionIds: [...runtimes.unreadSessionIds],
    state: draft ? { isStreaming: false, ...draftModelState(draft) }
      : worker?.state ? { ...worker.state, desktopStartup: worker.startup, modelAvailabilityIssue: worker.modelUnavailable,
        thinkingLevel: worker.modelUnavailable ? undefined : worker.state.thinkingLevel,
        model: !worker.modelUnavailable && worker.state.model ? providerModelNames([worker.state.model], appliedAuthData)[0] : undefined } : undefined,
    modelSelection: worker ? modelSelections.selection(worker) : undefined,
    modelChanges: worker ? modelSelections.changes(worker) : [],
    estimate: usageEstimates.summary(worker),
    permissionPreset: draft?.permissionPreset ?? worker?.permissionPreset, runtimeRevision: worker?.revision,
    launch: draft?.launch ?? worker?.launch ?? emptyLaunch(),
    messages: worker ? worker.messages.map(message => pendingMessages.decorate(worker, message)) : [], models: providerModelNames(draft?.models ?? worker?.models ?? [], appliedAuthData), stats: worker?.stats,
    pendingMessages: worker ? pendingMessages.list(worker) : [],
    requests: worker ? [...worker.pendingUI.values()] : [],
    sessions: automaticTitles.size ? sessions.map(session => session.name && automaticTitles.get(session.id) === session.name
      ? { ...session, automaticTitle: session.name } : session) : sessions,
    independent: !projectPath,
  };
}
async function guardIdle(options: { stopHost?: boolean; resources?: boolean; allowWaitingCron?: boolean; stateTimeout?: number; verifyState?: boolean; verifyConnectedState?: boolean; previewRemotePause?: boolean } = {}) {
  if (transition) throw new Error('Workspace operation in progress');
  if ([...runtimes.workers.values()].some(externallyOwned)) throw new Error('Stop external tasks before changing shared settings');
  if (options.verifyState) return runtimes.assertUpdateIdle([]);
  // Saving resources keeps session ownership, but resident Cron can still use them.
  await runtimes.assertAllIdle({ ...options,
    ...(options.stopHost === false ? { allowRemote: true, resources: true } : {}) });
}
function canApplyProviders(retry = false) {
  return !quitting && !quitPending && !updateInstalling && !miniNavigation.busy && !deletingArchived
    && !speechSaving && capabilityService.available && !capabilityGate.active && (!providerApplyFailed || retry) && !transition && !undoBusy && !runtimes.running && !admin.hasPendingRequests
    && !providerTestController && !discoveringProviders && !runtimes.hasUnreleasedTransports
    && [...runtimes.workers.values()].every(worker => worker.status !== 'connecting'
      && !worker.operations && !worker.mutating && !worker.stopping && !worker.remoteAttached && !externallyOwned(worker));
}
function applyProviderSettings(commitSensitive?: () => Promise<void>, retry = false): Promise<void> {
  if (providerApplication) return providerApplication;
  if ((!providerSettingsPending && !commitSensitive) || !canApplyProviders(retry)) return Promise.resolve();
  const alreadyMutating = settingsMutation;
  settingsMutation = true;
  let committed = !commitSensitive;
  providerApplication = performProviderSettings(commitSensitive && (async () => {
    await commitSensitive();
    committed = true;
  }), retry).catch(error => {
    if (!committed) throw error;
    providerApplyFailed = true;
    void crashLog.record('provider-settings-apply', error);
    emit({ type: 'desktop_sessions_changed' });
    emit({ type: 'desktop_error', message: preferences.language === 'en'
      ? 'Provider settings were saved, but could not be applied. Retry in Background Tasks.'
      : '供应商配置已保存，但应用失败，请在后台任务中重试。' });
  }).finally(async () => {
    settingsMutation = alreadyMutating || !capabilityService.runtimeAvailable; providerApplication = undefined;
    await pluginHosts.resumeDeferred();
  });
  return providerApplication;
}
async function performProviderSettings(commitSensitive?: () => Promise<void>, retry = false) {
  if ((!providerSettingsPending && !commitSensitive) || !canApplyProviders(retry)) return;
  const continuing = !commitSensitive && projectedVersion === savedProviderVersion;
  const additive = continuing || (!commitSensitive && (additiveRecoveryVersion === savedProviderVersion
    || isAdditiveModelCatalog(appliedAuthData, authData)));
  const deferred = new Map<SessionRuntime, RuntimeBlocker>();
  const hosts = [...runtimes.workers.values()].map(worker => ({ worker, rpc: worker.rpc, sessionId: worker.state?.sessionId }));
  const current = () => hosts.length === runtimes.workers.size && hosts.every(({ worker, rpc, sessionId }) =>
    runtimes.workers.get(worker.id) === worker && worker.rpc === rpc && worker.state?.sessionId === sessionId);
  // Native state can still report background commands even when Desktop
  // observes an idle turn. A failed preflight leaves the saved change pending.
  try {
    if (hosts.some(({ worker }) => worker.status === 'connected')
      && !runtimeManifest.patches?.includes('desktop-background-command-state'))
      throw new BackgroundCommandStateError('Background command state unavailable');
    await guardIdle({ stateTimeout: 2000, stopHost: !additive, verifyConnectedState: true });
    if (additive) {
      for (const worker of runtimes.workers.values()) {
        if (continuing && !previousCatalogVersions.has(worker.rpc) && !worker.providerRecoveryPending) continue;
        try { await runtimes.assertIdle(worker, { stopHost: true, stateTimeout: 2000, verifyState: worker.status === 'connected' }); }
        catch (error) {
          if (!(error instanceof BackgroundCommandsRunningError)) throw error;
          deferred.set(worker, { runtimeId: worker.id, sessionId: worker.state?.sessionId, reason: 'command', count: error.count });
        }
      }
    }
  }
  catch (error) {
    if (commitSensitive) throw new Error('provider:requires-idle');
    const blocker: RuntimeBlocker = error instanceof BackgroundCommandsRunningError
      ? { ...error.owner, reason: 'command', count: error.count }
      : { ...(error instanceof BackgroundCommandStateError ? error.owner : {}), reason: 'unknown' };
    const changed = JSON.stringify(providerWait) !== JSON.stringify([blocker]);
    providerWait = [blocker];
    if (changed) emit({ type: 'desktop_sessions_changed' });
    return;
  }
  if (!current() || !canApplyProviders(retry)) return;
  const workers = [...runtimes.workers.values()].filter(worker =>
    !deferred.has(worker) && (!continuing || previousCatalogVersions.has(worker.rpc) || worker.providerRecoveryPending)
    && (worker.status === 'connected' || worker.modelUnavailable || worker.providerRecoveryPending));
  if (continuing && !workers.length && deferred.size) {
    const waiting = [...deferred.values()];
    if (JSON.stringify(providerWait) !== JSON.stringify(waiting)) {
      providerWait = waiting;
      emit({ type: 'desktop_sessions_changed' });
    }
    return;
  }
  await capabilityService.recover();
  for (const worker of workers) {
    const validation = validateRuntimeWorkspace(worker.cwd, worker.state?.sessionFile, worker.state?.sessionId);
    if (validation) await validation;
  }
  if (!current() || !canApplyProviders(retry)) return;
  const drafts = new Map<string, { surface: Surface; draft: NonNullable<typeof sessionDraft> }>();
  for (const surface of continuing ? [] : ['main', 'mini'] as const) {
    const draft = selectedDraft(surface);
    if (draft && !drafts.has(draft.id)) drafts.set(draft.id, { surface, draft });
  }
  // Revocations cannot join the deferred queue: commit only after every
  // preflight, under the same exclusion as projection and host replacement.
  if (commitSensitive) {
    try { await guardIdle({ stateTimeout: 2000, verifyConnectedState: true }); }
    catch { throw new Error('provider:requires-idle'); }
    if (!current() || !canApplyProviders(retry)) throw new Error('provider:requires-idle');
    await commitSensitive();
    providerProjectionUnsafe = true;
  }
  try {
  if (!continuing) {
    if (additive) additiveRecoveryVersion = savedProviderVersion;
    await projectProviders(dataRoot, authData, runtimeV030);
    predictedTurns.reset(predictionScope(authData));
    appliedAuthData = authData;
    providerProjectionUnsafe = false;
    await admin.stop();
    admin.start(nodePath, join(runtimeRoot, 'admin.mjs'), dataRoot, authEnvironment());
    for (const worker of deferred.keys()) {
      if (!previousCatalogVersions.has(worker.rpc))
        previousCatalogVersions.set(worker.rpc, projectedVersion ?? appliedProviderVersion);
    }
  }
  for (const worker of workers) {
    const oldTransport = worker.rpc;
    await runtimes.refresh(worker, nodePath, join(runtimeRoot, 'step/dist/bundle/step.js'), restoreEnvironment(worker),
      { allowUnavailableModel: true });
    previousCatalogVersions.delete(oldTransport);
    if (worker.pendingModel && !worker.models.some(m => m.provider === worker.pendingModel?.model.provider && m.id === worker.pendingModel?.model.id))
      worker.pendingModel = undefined;
  }
  for (const { surface, draft } of drafts.values()) {
    await beginSession(draft.workspace, surface);
    const refreshed = selectedDraft(surface);
    if (refreshed) {
      refreshed.id = draft.id;
      const selected = refreshed.models?.find(model => model.id === draft.model?.id && model.provider === draft.model?.provider);
      if (selected) {
        refreshed.model = selected; refreshed.modelChanged = draft.modelChanged;
        refreshed.thinkingLevel = draft.thinkingLevel; refreshed.thinkingChanged = draft.thinkingChanged;
      }
      refreshed.permissionPreset = draft.permissionPreset; refreshed.permissionChanged = draft.permissionChanged;
      refreshed.launch = draft.launch;
      selectDraft(surface, refreshed);
    }
  }
  for (const worker of workers) worker.providerRecoveryPending = false;
  additiveRecoveryVersion = undefined;
  providerApplyFailed = false;
  providerSettingsPending = deferred.size > 0;
  providerWait = [...deferred.values()];
  projectedVersion = deferred.size ? savedProviderVersion : undefined;
  if (!deferred.size) appliedProviderVersion = savedProviderVersion;
  emit({ type: 'desktop_sessions_changed' });
  } catch (error) {
    // A partial refresh must never leave old and new configurations runnable together.
    for (const { surface, draft } of drafts.values()) selectDraft(surface, draft);
    for (const worker of workers) {
      if (runtimes.workers.get(worker.id) !== worker) continue;
      worker.providerRecoveryPending = true;
      if (worker.status !== 'connected' || worker.operations || worker.mutating || externallyOwned(worker)) continue;
      // A late command or an unverifiable host must survive even a failed rollout.
      try { await runtimes.assertIdle(worker, { stopHost: true, verifyState: true, stateTimeout: 2000 }); }
      catch { continue; }
      if (!worker.operations && !worker.mutating && !externallyOwned(worker)) await runtimes.suspend([worker]);
    }
    await admin.stop();
    if (!providerProjectionUnsafe) admin.start(nodePath, join(runtimeRoot, 'admin.mjs'), dataRoot, authEnvironment());
    emit({ type: 'desktop_sessions_changed' });
    throw error;
  }
}
setInterval(() => {
  if (quitting || settingsMutation || !providerSettingsPending || !canApplyProviders()) return;
  void applyProviderSettings().catch(error => crashLog.record('provider-settings-apply', error));
}, 1000).unref();
function commitSessionNavigation(worker: SessionRuntime, value: Snapshot, surface: Surface = 'main'): Snapshot {
  if (runtimes.workers.get(worker.id) !== worker || worker.status !== 'connected' || worker.stopping)
    throw new Error('Session runtime disconnected while opening');
  selectRuntime(surface, worker);
  const contents = readingSelections.size ? (surface === 'mini' ? miniChat?.window : window)?.webContents : undefined;
  if (contents) {
    const owner = `${contents.id}:${rendererGenerations.get(contents.id)}:${surface}`;
    if (readingSelections.get(owner)?.sessionId === worker.state?.sessionId) readingSelections.delete(owner);
  }
  if (surface === 'main') {
    preferences.workspace = value.projectPath ?? worker.cwd;
    void savePreferences().catch(() => emit({ type: 'desktop_error', message: 'Could not save the selected workspace' }));
  }
  return { ...value, windowPresentation: presentations[surface].get(composerKey({ sessionId: worker.state!.sessionId! })),
    windowPresentationRevision: presentationRevisions[surface],
    runtimes: sidebarRuntimes(runtimes.summaries()), unreadSessionIds: [...runtimes.unreadSessionIds], residentPermissionPresets: residentPermissionPresets() };
}
async function decorateSessionMessages(id: string, cwd: string, messages: Message[]) {
  return hydrateWorkflowHistory(cwd, await conversationTiming.decorate(id, await workerSessions.decorate(id, messages)), await workflowBindings.load(id));
}
async function sessionReading(id: string, owner: string, revision?: number): Promise<SessionReadingResult> {
  cancelHistoryReading(owner);
  const token = { serial: ++historyReadingSerial, revision };
  historyReadingOwners.set(owner, token);
  if (isChildSession(id)) throw new Error('Child sessions belong to their parent task');
  const target = cachedSessions().find(session => session.id === id);
  if (!target) return null;
  const worker = [...runtimes.workers.values()].find(worker => worker.state?.sessionId === id && worker.status === 'connected' && !worker.cronGated);
  if (worker) return {
    sessionId: id, version: `${worker.id}:${worker.revision}`,
    messages: worker.messages, modelChanges: modelSelections.changes(worker),
  };
  if (!target.path) return null;
  const file = await stat(target.path).catch(() => undefined);
  if (historyReadingOwners.get(owner) !== token) return null;
  if (!file) return { sessionId: id, unavailable: 'unavailable' };
  if (file.size > 12 * 1024 * 1024) {
    const value = await historyReaders.read(owner, token.serial, {
      root: join(dataRoot, 'sessions'), profile: app.getPath('userData'), file: target.path, sessionId: id, cwd: target.cwd,
    }, JSON.stringify([file.dev, file.ino, file.size, file.mtimeMs, file.ctimeMs]));
    return historyReadingOwners.get(owner) === token ? value : null;
  }
  const history = await admin.request('session_history', { sessionId: id, sessionPath: target.path, cwd: target.cwd });
  if (historyReadingOwners.get(owner) !== token) return null;
  if (!history || history.sessionId !== id) return null;
  if (history.unavailable) return { sessionId: id, unavailable: history.unavailable };
  const messages = readingTail(sessionTranscript(history.entries, history.leafId));
  const [decorated, record] = await Promise.all([
    decorateSessionMessages(id, target.cwd, messages), modelSelections.load(id),
  ]);
  if (historyReadingOwners.get(owner) !== token) return null;
  const result = { sessionId: id, version: history.version, messages: decorated, modelChanges: record.changes };
  try { assertReadingBudget(result); return result; }
  catch (error) { return { sessionId: id, unavailable: (error as { reason: 'response-limit' | 'node-limit' }).reason }; }
}
async function pastedTextInHistory(sessionId: string, path: string, windowOwner: string) {
  // Copies and branches share the durable attachment only if their actual user transcript references it.
  const reader = `${windowOwner}:pasted-text`, revision = ++historyReadingSerial;
  try {
    const reading = await sessionReading(sessionId, reader, revision);
    return Boolean(reading && !('unavailable' in reading) && reading.messages.some(message =>
      !message.desktopImported && !message.desktopSender && isUserMessage(message) && visibleInputBlocks(message).some(block =>
        block.type === 'text' && block.text?.includes('pasted-text.txt')
        && attachmentPresentation(block.text)?.files.some(file => file.path === path))));
  } finally {
    if (historyReadingOwners.get(reader)?.revision === revision) {
      cancelHistoryReading(reader, revision);
      historyReaders.forget(reader);
    }
  }
}
async function navigationSnapshot(worker: SessionRuntime) {
  worker.operations++;
  try { return { worker, value: await snapshot(worker, false, true) }; }
  finally { worker.operations--; }
}
async function startTaskWorker(task: TaskWorkspace, history?: { id: string; file: string }, signal?: AbortSignal,
  project = sessionProject(preferences, history?.id, task.project) ?? '', beforeConnect?: (sessionId: string) => void) {
  await capabilityService.recover();
  await authorizedTaskProject(project, task.project);
  // Pass the recorded path directly. Resolving a replacement link after the
  // identity check would turn a rejected directory into a new valid cwd.
  signal?.throwIfAborted();
  const worker = await runtimes.prepare(nodePath, join(runtimeRoot, 'step/dist/bundle/step.js'), task.path,
    sessionEnvironment(task.path, project), history?.file, undefined, true, history ? { sessionId: history.id, workspace: task, signal } : { candidate: task, signal },
    undefined, beforeConnect);
  try {
    if (!worker.state?.sessionId || history && (worker.state.sessionId !== history.id || !taskHookWorkspaces.current(worker))
      || pathKey(worker.cwd) !== pathKey(task.path))
      throw new Error('Task session or working directory changed during startup');
    return worker;
  } catch (error) {
    await runtimes.remove(worker).catch(error => crashLog.record('task-worktree-startup-stop', error));
    throw error;
  }
}
const openingSessions = new Map<string, Promise<SessionRuntime>>();
let managingNativeStepMarket = false;
function assertNativeMarketReleased(target: { id: string; path: string }) {
  assertCronOwnerNotOpening(target.id);
  runtimes.assertSessionReleased(target.id, target.path);
  if (openingSessions.has(target.id) || sessionNavigation.pending(target.id) || miniNavigation.pending(target.id)
    || externalTasks.ownsSession(target.id) || runtimes.workerForSavedSession(target.id, target.path))
    throw new Error(preferences.language === 'zh' ? '请先关闭此会话的运行时。' : 'Close the runtime for this conversation first.');
}
async function manageNativeStepMarket(market: NativeStepMarket, action: NativeStepMarketAction, current: () => boolean) {
  const zh = preferences.language === 'zh';
  const t = (cn: string, en: string) => zh ? cn : en;
  const assertCurrent = (mutation = true) => {
    if (!current() || mutation && (transition || settingsMutation || undoBusy || deletingArchived || capabilityGate.active))
      throw new Error(t('请等待当前桌面操作完成，然后重试。', 'Wait for the current Desktop operation to finish and try again.'));
  };
  if (!action || typeof action !== 'object' || !['list', 'install', 'enable', 'disable', 'select', 'uninstall', 'release', 'runtimeFolder'].includes(action.type))
    throw new Error('Invalid native Step marketplace operation');
  assertCurrent(action.type !== 'list');
  const sessions = (await listSessions()).filter(session => session.path && !isTaskWorktreePath(session.cwd) && !preferences.workspaceSessionRedirects?.[session.id]
    && !preferences.archivedSessionIds?.includes(session.id) && !externalTasks.ownsSession(session.id));
  assertCurrent(action.type !== 'list');
  if (action.type === 'install') {
    const choice = await dialog.showOpenDialog(window, { properties: ['openDirectory'],
      title: t('选择本地 Step 扩展包', 'Select a local Step extension package') });
    if (choice.canceled || choice.filePaths.length !== 1) return null;
    assertCurrent();
    market.install(choice.filePaths[0]);
  } else if (action.type === 'release' || action.type === 'enable') {
    const session = sessions.find(item => item.id === text(action.sessionId, 80));
    if (!session || await verifyTaskSession(session.id, session.cwd, true))
      throw new Error(t('请选择已保存的本机会话。', 'Choose a saved local conversation.'));
    assertCurrent();
    if (action.type === 'release') {
      assertCronOwnerNotOpening(session.id);
      runtimes.assertSessionReleased(session.id, session.path);
      const worker = runtimes.workerForSavedSession(session.id, session.path);
      if (worker) {
        const check = () => {
          assertCurrent();
          if (sessionNavigation.pending(session.id) || miniNavigation.pending(session.id) || openingSessions.has(session.id)
            || worker === runtimes.active || worker === miniView.worker || worker.status !== 'connected'
            || worker.state?.sessionId !== session.id || worker.operations || externallyOwned(worker)
            || externalTasks.ownsSession(session.id) || pendingMessages.list(worker).length)
            throw new Error(t('请先在主窗口和小窗切换到其他会话，并等待此会话完成。',
              'Switch to another conversation in both windows and let this conversation finish first.'));
        };
        check();
        if (worker.mutating) throw new Error('Session operation in progress');
        worker.mutating = true;
        try {
          await runtimes.assertIdle(worker, { stopHost: true, verifyState: true });
          check();
          await runtimes.remove(worker);
        } finally { worker.mutating = false; }
      }
    } else {
      const name = text(action.name, 214);
      const trust = market.prepareEnable(name, text(action.sha256, 64), session);
      const visible = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, '�');
      const answer = await dialog.showMessageBox(window, {
        type: 'warning', defaultId: 0, cancelId: 0,
        message: t('允许此版本运行本地代码？', 'Allow this revision to run local code?'),
        detail: [name + '@' + trust.revision.version, 'SHA-256 ' + trust.revision.sha256, visible(trust.revision.source),
          visible((session.name || session.firstMessage || session.id).slice(0, 100)) + '\n' + session.id + '\n' + visible(session.cwd),
          t('此扩展拥有当前操作系统用户的文件和网络权限。独立进程不提供安全沙箱。仅信任你已审查的代码和依赖。',
            'This extension runs with your OS user’s file and network permissions. The separate process is not a security sandbox. Trust only code and dependencies you have reviewed.')].join('\n\n'),
        buttons: [t('取消', 'Cancel'), t('信任此版本并启用', 'Trust this revision and enable')],
        noLink: true,
      });
      if (answer.response !== 1) return null;
      assertCurrent();
      trust.enable();
    }
  } else if (action.type !== 'list') {
    if (!('name' in action)) throw new Error('Invalid native Step marketplace operation');
    const name = text(action.name, 214), sha256 = text(action.sha256, 64);
    if (action.type === 'runtimeFolder') {
      const error = await shell.openPath(market.settingsFolder(name, sha256));
      if (error) throw new Error(t('无法打开独立 Step 配置目录。', 'Could not open the separate Step configuration folder.'));
    } else {
      if (action.type === 'uninstall') {
        const answer = await dialog.showMessageBox(window, {
          type: 'warning', defaultId: 0, cancelId: 0, noLink: true,
          message: t(`卸载 ${name} 及其本地版本历史？`, `Uninstall ${name} and its local revision history?`),
          detail: t('原始包、会话和独立 Step 配置将保留。', 'The original package, conversations and separate Step configuration are kept.'),
          buttons: [t('取消', 'Cancel'), t('卸载', 'Uninstall')],
        });
        if (answer.response !== 1) return null;
        assertCurrent();
      }
      market.change(name, sha256, action.type, action.type === 'select' ? text(action.revision, 64) : undefined);
    }
  }
  return {
    packages: market.list(),
    sessions: sessions.map(session => ({
      id: session.id, label: (session.name || session.firstMessage || session.id).slice(0, 100), cwd: session.cwd,
      open: Boolean(runtimes.workerForSavedSession(session.id, session.path)
        || runtimes.hasSessionRetirement(session.id, session.path) || openingSessions.has(session.id)),
    })),
  };
}

function trackSessionOpening(id: string, pending: Promise<SessionRuntime>) {
  openingSessions.set(id, pending);
  void pending.finally(() => { if (openingSessions.get(id) === pending) openingSessions.delete(id); }).catch(() => {});
}
async function prepareSession(id: string, signal: AbortSignal): ReturnType<typeof navigationSnapshot> {
  assertCronOwnerNotOpening(id);
  const retiring = runtimes.finishSessionRetirement(id);
  if (retiring) {
    await retiring;
    signal.throwIfAborted();
    return prepareSession(id, signal);
  }
  const pending = openingSessions.get(id);
  if (pending) return navigationSnapshot(await pending);
  let worker = [...runtimes.workers.values()].find(worker => !worker.mobileProposal && worker.state?.sessionId === id);
  if (worker?.status === 'disconnected') {
    if (worker.mutating || worker.stopping) throw new Error('Session operation in progress');
    await runtimes.remove(worker);
    signal.throwIfAborted();
    return prepareSession(id, signal);
  }
  if (!worker) {
    const target = cachedSessions().find(session => session.id === id) ?? (await listSessions()).find(session => session.id === id);
    if (!target?.path) throw new Error('This session history is unavailable');
    // Coalesce rapid clicks before spawning. Once started, let the worker finish:
    // session_start can restore background work which must not be force-stopped.
    await delay(60, undefined, { signal });
    const task = await verifyTaskSession(id, target.cwd, true);
    const canonical = task?.path ?? await workspaceDirectory(target.cwd, signal);
    signal.throwIfAborted();
    if (!task) await capabilityService.recover('session-navigation');
    signal.throwIfAborted();
    assertCronOwnerNotOpening(id);
    const retiring = runtimes.finishSessionRetirement(id, target.path);
    if (retiring) {
      await retiring;
      signal.throwIfAborted();
      return prepareSession(id, signal);
    }
    let opening = openingSessions.get(id);
    const resident = [...runtimes.workers.values()].find(item => !item.mobileProposal && item.state?.sessionId === id);
    if (!opening && resident?.status === 'disconnected') return prepareSession(id, signal);
    if (!opening && resident?.status === 'connected') {
      if (task) await verifyTaskSession(id, resident.cwd, true);
      return navigationSnapshot(resident);
    }
    if (!opening) {
      opening = (task ? startTaskWorker(task, { id, file: target.path }, signal)
        : runtimes.prepareSaved(nodePath, join(runtimeRoot, 'step/dist/bundle/step.js'), canonical,
          savedSessionEnvironment(canonical, sessionProject(preferences, id, target.workspacePath ?? canonical), id),
          { id, path: target.path }, true))
        .then(async worker => {
          if (worker.state?.sessionId !== id) { await runtimes.remove(worker); throw new Error('Session history identity changed'); }
          return worker;
        });
      trackSessionOpening(id, opening);
    }
    worker = await opening;
    if (worker.state?.sessionId !== id) {
      await runtimes.remove(worker);
      throw new Error('Session history identity changed');
    }
  } else await verifyTaskSession(id, worker.cwd, true);
  return navigationSnapshot(worker);
}
const sessionNavigation = new SessionNavigation(prepareSession, ({ worker, value }) => commitSessionNavigation(worker, value), busy => {
  transition = busy;
}, {
  reuse: id => {
    if (cronWakeLaunches.has(id) || runtimes.hasSessionRetirement(id)) return;
    const worker = [...runtimes.workers.values()].find(worker => !worker.mobileProposal && worker.state?.sessionId === id && worker.status === 'connected');
    return worker ? verifyTaskSession(id, worker.cwd, true).then(() => navigationSnapshot(worker)) : undefined;
  },
  settled: recycleSessionRuntimes,
});
const miniNavigation = new SessionNavigation(prepareSession,
  ({ worker, value }) => commitSessionNavigation(worker, value, 'mini'), () => {}, { settled: recycleSessionRuntimes });
async function connect(cwd: string, sessionPath?: string, rememberProject = true, resetPermission = false, surface: Surface = 'main',
  taskId?: string, projectPath?: string | null, savedId?: string, linked?: Extract<DraftWorkspaceTarget, { kind: 'existing' }>,
  beforeConnect?: (sessionId: string) => void) {
  if (transition) throw new Error('Workspace operation in progress');
  const draft = beforeConnect && selectedDraft(surface);
  transition = true;
  let connectingDraft: SessionRuntime | undefined;
  try {
    const task = taskId ? await verifyTaskSession(taskId, cwd, true) : undefined;
    const canonical = task?.path ?? await workspaceDirectory(cwd);
    if ((taskId || isTaskWorktreePath(cwd) || isTaskWorktreePath(canonical)) && (!task || !sessionPath))
      throw new Error('Open this worktree from its original task');
    let project = projectPath !== undefined ? projectPath : task ? sessionProject(preferences, taskId, task.project) ?? null
      : isIndependentPath(canonical) ? null
      : rememberProject ? await projectForDirectory(canonical) ?? canonical : await sessionWorkspacePath(canonical) ?? null;
    if (!sessionPath && project && preferences.workspaceSourceFolders?.[pathKey(project)]
      && pathKey(cwd) !== pathKey(canonical)) throw new WorkspaceDirectoryError(cwd, preferences.language);
    status = 'connecting';
    if (!task) await capabilityService.recover();
    const entry = join(runtimeRoot, 'step/dist/bundle/step.js');
    const environment = resetPermission && !savedId ? { ...sessionEnvironment(canonical, project), ...movedSessionEnvironment() }
      : savedSessionEnvironment(canonical, project, savedId);
    if (linked) {
      if (!project || sessionPath || surface !== 'main' || isPrivateSourceFolder(canonical) || pathKey(canonical) !== pathKey(linked.path))
        throw new Error('Invalid worktree selection');
      await taskWorkspaces.verifyChoice(await authorizedTaskProject(project), linked);
    }
    const worker = task && taskId && sessionPath ? await startTaskWorker(task, { id: taskId, file: sessionPath })
      : savedId && sessionPath ? await runtimes.prepareSaved(nodePath, entry, canonical, environment, { id: savedId, path: sessionPath }, true)
      : surface === 'mini' || beforeConnect
        ? await runtimes.prepare(nodePath, entry, canonical, environment, sessionPath, undefined, true, undefined, undefined, beforeConnect)
      : await runtimes.open(nodePath, entry, canonical, environment, sessionPath, undefined, true,
        peer => !linked && (workerProject(peer) ?? null) === project);
    if (beforeConnect && draft && creatingDrafts.has(draft.id) && !sessionPath) connectingDraft = worker;
    if (linked && project) {
      const id = worker.state?.sessionId;
      if (!id || pathKey(worker.cwd) !== pathKey(linked.path)) {
        await runtimes.remove(worker);
        throw new Error('Worktree session changed during startup');
      }
      preferences.workspaceSessionWorktrees = { ...preferences.workspaceSessionWorktrees,
        [id]: { project: primaryWorkspace(project), path: linked.path, identity: linked.identity } };
    }
    const requestedProject = project;
    if (!task && requestedProject && rememberProject && (requestedProject !== canonical || !registeredWorkspace(preferences, requestedProject))) {
      project = await editWorkspaceMembership(async () => {
        const registered = registeredWorkspace(preferences, requestedProject);
        if (!registered) {
          await withHookWorkspaceChange([canonical], publish => saveWorkspaceList([requestedProject, ...preferences.workspaces], publish));
          return requestedProject;
        }
        const configured = (path: string) => preferences.workspaceSourceFolders?.[pathKey(path)] !== undefined;
        // A configured project's registration key is independent of its primary.
        if (registered === canonical || configured(registered) || configured(canonical)) return registered;
        const aliases = (await Promise.all(preferences.workspaces.map(async path =>
          !configured(path) && await samePath(path, canonical) ? path : undefined))).filter((path): path is string => path !== undefined);
        if (!aliases.includes(registered)) return registered;
        await saveWorkspacePreferences(current => canonicalizeWorkspaceAliases(current, aliases, canonical),
          { alias: { from: aliases[0]!, to: canonical } });
        return canonical;
      });
    }
    assignSessionProject(worker.state?.sessionId, project, worker.cwd);
    selectRuntime(surface, worker);
    if (surface === 'main') preferences.workspace = project ?? canonical;
    await savePreferences();
    crashLog.setPhase('rpc started');
    status = 'connected';
    await runtimes.recycle();
    return await snapshot(worker, true, false, surface);
  } catch (error) {
    // The caller cannot recover a worker when connect fails before returning
    // its snapshot. Keep the original draft and its exception available.
    if (draft && connectingDraft && !connectingDraft.messages.length && !runtimes.isBusy(connectingDraft)) {
      const restore = selectedRuntime(surface) === connectingDraft.id && !selectedDraft(surface);
      await runtimes.remove(connectingDraft);
      if (restore && !selectedDraft(surface) && (!selectedRuntime(surface) || selectedRuntime(surface) === connectingDraft.id))
        selectDraft(surface, draft);
    }
    status = runtimes.active?.status ?? 'disconnected';
    throw error;
  }
  finally { transition = false; }
}
async function newIndependentSession(surface: Surface = 'main', beforeConnect?: (sessionId: string) => void) {
  const cwd = join(independentRoot, randomUUID());
  await mkdir(cwd, { recursive: true });
  return connect(cwd, undefined, false, false, surface, undefined, undefined, undefined, undefined, beforeConnect);
}
async function beginSession(workspace?: string, surface: Surface = 'main', resume = false, freshPrompt?: string) {
  if (transition || deletingArchived) throw new Error('Workspace operation in progress');
  const active = selectedDraft(surface);
  const parked = active || freshPrompt ? undefined : [...parkedDrafts.values()].reverse().find(({ surfaces, draft }) =>
    surfaces.has(surface) && draftHasContent(draft.id)
    && (resume || pathKey(draft.workspace ?? '') === pathKey(workspace ?? ''))
    && (!draft.workspace || preferences.workspaces.some(path => pathKey(path) === pathKey(draft.workspace!))));
  if (active && creatingDrafts.has(active.id)) throw new Error('This draft is being created; wait before changing its project');
  const previous = freshPrompt ? undefined : active ?? parked?.draft;
  if (previous && creatingDrafts.has(previous.id)) throw new Error('This draft is being created; wait before changing its project');
  if (parked) workspace = parked.draft.workspace;
  const selected = workspace === undefined ? undefined
    : preferences.workspaces.find(path => pathKey(path) === pathKey(workspace));
  if (workspace !== undefined && !selected) throw new Error('Unknown workspace');
  transition = true;
  try {
    if (previous) await draftModelWrites.get(previous)?.catch(() => {});
    const directory = selected && primaryWorkspace(selected);
    const cwd = directory ? await workspaceDirectory(directory) : app.getPath('documents');
    if (directory && preferences.workspaceSourceFolders?.[pathKey(selected!)] && pathKey(cwd) !== pathKey(directory))
      throw new WorkspaceDirectoryError(directory, preferences.language);
    const options = await admin.request('session_options', { cwd });
    options.model = preferredModel(options.models, activeDefaultModel(), options.model);
    if (!options.model?.thinkingLevels?.includes(options.thinkingLevel))
      options.thinkingLevel = defaultModelThinkingLevel(options.model);
    const next: NonNullable<typeof sessionDraft> = { id: previous?.id ?? randomUUID(), workspace: selected, ...options,
      permissionPreset: previous?.permissionPreset ?? options.permissionPreset, permissionChanged: previous?.permissionChanged,
      launch: previous?.launch ?? emptyLaunch() };
    if (selected && previous?.workspace && pathKey(selected) === pathKey(previous.workspace)) {
      next.isolatedTask = previous.isolatedTask;
      next.workspaceTarget = previous.workspaceTarget;
      next.targetProject = previous.targetProject;
      next.taskCandidate = previous.taskCandidate;
    }
    const selectedModel = previous?.modelChanged
      ? preferredModel(options.models, defaultModelPreference(modelPreference(previous.model), stepPlan())) : undefined;
    if (selectedModel) {
      Object.assign(next, { model: selectedModel, modelChanged: true });
      if (!selectedModel.thinkingLevels?.includes(next.thinkingLevel!))
        next.thinkingLevel = defaultModelThinkingLevel(selectedModel);
      next.thinkingChanged = Boolean(next.thinkingLevel);
    }
    if (previous?.thinkingChanged && next.model?.thinkingLevels?.includes(previous.thinkingLevel!))
      Object.assign(next, { thinkingLevel: previous.thinkingLevel, thinkingChanged: true });
    if (freshPrompt) composers.write({ owner: { draftId: next.id }, revision: 0, value: { text: freshPrompt } });
    selectDraft(surface, next);
    emit({ type: 'desktop_draft_changed', draftId: next.id });
    // Keep existing workers running, but none is being viewed on the draft page.
    runtimes.publish();
    if (!freshPrompt) await runtimes.recycle();
    return await snapshot(undefined, false, false, surface);
  } finally { transition = false; }
}
async function chooseSessionProject(owner: BrowserWindow, surface: Surface, freshPrompt?: string) {
  if (transition || deletingArchived) throw new Error('Workspace operation in progress');
  const result = await dialog.showOpenDialog(owner, { properties: ['openDirectory'] });
  if (result.canceled) return null;
  if (transition || deletingArchived) throw new Error('Workspace operation in progress');
  const canonical = await realpath(result.filePaths[0]);
  if (isTaskWorktreePath(canonical)) throw new Error('Open this worktree from its original task');
  if (!(await stat(canonical)).isDirectory()) throw new Error('Workspace is not a directory');
  const selected = await editWorkspaceMembership(async () => {
    if (transition || deletingArchived) throw new Error('Workspace operation in progress');
    transition = true;
    try {
      const existing = await projectForDirectory(canonical);
      if (!existing) await withHookWorkspaceChange([canonical], publish => saveWorkspaceList([...preferences.workspaces, canonical], publish));
      return existing ?? canonical;
    } finally { transition = false; }
  });
  return beginSession(selected, surface, false, freshPrompt);
}
function requestedSiteId(value: unknown) {
  if (typeof value !== 'string' || !siteId(value)) throw new Error('Invalid StepPage identifier');
  return value;
}
function sitePreviewKey(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/.test(value)) throw new Error('Invalid preview request');
  return value;
}
const text = (value: unknown, max = 100000): string => { if (typeof value !== 'string' || value.length > max) throw new Error('Invalid text'); return value; };
async function projectGitDirectory(project: string) {
  const directory = primaryWorkspace(project);
  const cwd = await workspaceDirectory(directory);
  return { cwd, isCurrent: async () => preferences.workspaces.includes(project)
    && primaryWorkspace(project) === directory
    && await realpath(directory).then(value => pathKey(value) === pathKey(cwd), () => false)
    && preferences.workspaces.includes(project) && primaryWorkspace(project) === directory };
}

async function gitTarget(raw: unknown, surface: Surface) {
  if (surface !== 'main' || !raw || typeof raw !== 'object') throw new Error('Git workbench is unavailable in this window');
  const scope = raw as { kind?: unknown; path?: unknown; runtimeId?: unknown };
  const sender = window.webContents;
  const generation = rendererGenerations.get(sender.id);
  const windowCurrent = () => !sender.isDestroyed() && window.webContents === sender
    && rendererGenerations.get(sender.id) === generation && !quitting && !quitPending && !updateInstalling;
  if (scope.kind === 'project') {
    const requested = text(scope.path, 4096);
    const project = preferences.workspaces.find(path => path === requested);
    if (!project) throw new Error('Project is no longer registered');
    const target = await projectGitDirectory(project);
    return { cwd: target.cwd, owner: JSON.stringify([generation, 'project', project, target.cwd]),
      isCurrent: async () => windowCurrent() && await target.isCurrent() && windowCurrent() };
  }
  if (scope.kind !== 'session') throw new Error('Invalid Git workbench selection');
  const runtimeId = text(scope.runtimeId, 80);
  const worker = runtimes.require(runtimeId);
  const cwd = worker.cwd;
  const sessionId = worker.state?.sessionId;
  const rpc = worker.rpc;
  if (!sessionId) throw new Error('Git workbench requires a saved session');
  const current = () => windowCurrent() && runtimeId === selectedRuntime(surface) && !selectedDraft(surface)
    && runtimes.workers.get(runtimeId) === worker && worker.status === 'connected'
    && worker.cwd === cwd && worker.rpc === rpc && worker.state?.sessionId === sessionId;
  const linked = preferences.workspaceSessionWorktrees?.[sessionId];
  const project = workerProject(worker);
  return {
    cwd, owner: JSON.stringify([generation, 'session', runtimeId, sessionId]),
    isCurrent: async () => {
      if (!project || !current() || preferences.workspaceSessionWorktrees?.[sessionId] !== linked) return false;
      const managed = await verifyTaskSession(sessionId, cwd, true);
      if (linked && managed) return false;
      const target = await projectGitDirectory(project);
      // Ordinary sessions can also request project guidance from the GitHub workspace.
      if (!await samePath(target.cwd, linked?.project ?? managed?.project ?? cwd)) return false;
      return await target.isCurrent() && current() && workerProject(worker) === project
        && preferences.workspaceSessionWorktrees?.[sessionId] === linked;
    },
  };
}

async function gitTargetIdle(cwd: string) {
  if (transition || undoBusy || settingsMutation) return false;
  const active = [...runtimes.workers.values()].filter(worker => worker.busy || worker.submissions || worker.runActive
    || worker.stopping || worker.mutating || worker.operations || worker.state?.isCompacting);
  const same = await Promise.all(active.map(worker => samePath(worker.cwd, cwd)));
  return !same.some(Boolean);
}
let feedbackPreview: { file: FeedbackPreview; leafId: string } | undefined;
let routingCatalog: { account: string; models: Model[] } | undefined;
function currentRoutingModels() {
  return routingCatalog?.account === pluginHostAccount(authData)?.binding.id ? routingCatalog?.models : undefined;
}
function memoryCatalog(models?: Model[]) {
  return models?.some(m => m.provider === 'step' && !m.catalogFallback) ? models : currentRoutingModels();
}
async function readRoutingSettings() {
  const account = pluginHostAccount(authData)?.binding.id;
  if (!account || officialAccountChanging || account !== pluginHostAccount(appliedAuthData)?.binding.id)
    return routingEditorSettings(authData);
  let models = sessionDraft?.models ?? runtimes.active?.models ?? [];
  if (!models.some(m => m.provider === 'step' && !m.catalogFallback)) {
    try {
      const cwd = sessionDraft?.workspace ?? runtimes.active?.cwd ?? app.getPath('documents');
      models = (await admin.request('session_options', { cwd }, 9500)).models;
    } catch { /* Keep any catalog already loaded for this account. */ }
  }
  if (officialAccountChanging || account !== pluginHostAccount(authData)?.binding.id)
    throw new Error('model-services:stale');
  const step = models.filter(m => m.provider === 'step' && !m.catalogFallback);
  if (step.length) routingCatalog = { account, models: step };
  return routingEditorSettings(authData, currentRoutingModels());
}
async function handle(method: string, args: any[], surface: Surface = 'main', markCapabilityPhase?: CapabilityPhaseMarker,
  { hookAdminCurrent = () => true, taskCurrent = () => false, configuringTask, cold }: {
    taskCurrent?: () => boolean;
    hookAdminCurrent?: () => boolean; configuringTask?: SessionRuntime;
    cold?: { valid: () => boolean; dispatched: () => void };
  } = {}) {
  const originWindow = () => surface === 'mini' ? miniChat!.window! : window;
  const readingOwner = () => {
    const id = originWindow().webContents.id;
    return `${id}:${rendererGenerations.get(id)}:${surface}`;
  };
  if (['command', 'branchSession', 'retryMessage', 'undoPrompt'].includes(method) && readingSelections.size && readingSelections.has(readingOwner()))
    throw new Error('Conversation is read-only until its runtime connects');
  const viewSnapshot = (worker?: SessionRuntime, refresh = true, ignoreDraft = false) => snapshot(worker, refresh, ignoreDraft, surface);
  if (surface === 'mini' && method === 'preferences'
    && (!args[0] || Object.keys(args[0]).some(key => key !== 'modelFavorite')))
    throw new Error('Shared preferences are edited in the main window');
  if (method === 'remoteState') { await listSessions(); return remote.snapshot(); }
  if (method === 'webRemoteState' || method === 'webRemoteAction') {
    if (surface !== 'main') throw new Error('web-remote:unavailable');
    if (method === 'webRemoteAction') {
      const action = parseWebRemoteAction(args[0]);
      if (action.type === 'stop') return webRemote.stop();
      if (action.type === 'revoke') return webRemote.revoke(action.deviceId);
      if (action.type === 'reject') return webRemote.reject(action.candidateId);
      if (!webAvailable()) throw new Error('web-remote:busy');
      if (action.type === 'chooseCertificate') {
        if (webRemote.snapshot().status !== 'off') throw new Error('web-remote:busy');
        const zh = preferences.language === 'zh';
        const certificate = await dialog.showOpenDialog(window, { title: zh ? '选择 HTTPS 证书 (PEM)' : 'Choose HTTPS certificate (PEM)',
          properties: ['openFile'], filters: [{ name: 'PEM', extensions: ['pem', 'crt', 'cer'] }] });
        if (certificate.canceled || !certificate.filePaths.length) return webRemote.snapshot();
        const key = await dialog.showOpenDialog(window, { title: zh ? '选择对应私钥 (PEM)' : 'Choose matching private key (PEM)',
          properties: ['openFile'], filters: [{ name: 'PEM', extensions: ['pem', 'key'] }] });
        if (key.canceled || !key.filePaths.length) return webRemote.snapshot();
        const [cert, privateKey] = await Promise.all([readWebRemoteTLSFile(certificate.filePaths[0], 256 * 1024),
          readWebRemoteTLSFile(key.filePaths[0], 64 * 1024)]);
        if (!webAvailable()) throw new Error('web-remote:busy');
        webRemote.setCertificate({ cert, key: privateKey });
      } else if (action.type === 'start') return webRemote.start(action.networkId, action.networkSignature, action.client);
      else if (action.type === 'armPairing') return webRemote.armPairing(action.client);
      else if (action.type === 'approve') return webRemote.approve(action.candidateId, action.workspaces, action.canSend, action.canControl, action.canAutoApprove, action.canSchedule);
      else if (action.type === 'approveAndroidWorkspace') return webRemote.approveAndroidWorkspace(action.candidateId);
      else if (action.type === 'approveBrowserWorkspace') return webRemote.approveBrowserWorkspace(action.candidateId);
    }
    // The listener and device grants do not depend on the admin session catalog.
    if (webAvailable()) await listSessions(AbortSignal.timeout(5000)).catch(() => {});
    return webRemote.refresh();
  }
  if (method === 'workerState' || method === 'workerAction' || method === 'workerIndex' || method === 'workerDetail'
    || method === 'workerCheckout' || method === 'workerInventory' || method === 'workerTimeline' || method === 'workerNative'
    || method === 'workerLocalHistory') {
    if (surface !== 'main' || quitting || quitPending || updateInstalling) throw new Error('worker:unavailable');
    await workerReady;
    if (method === 'workerState') return workerHost.managementState();
    if (method === 'workerIndex') {
      const index = workerHost.index();
      return index.version === args[0] ? undefined : index;
    }
    if (method === 'workerTimeline') {
      if (officialAccountChanging || transition || providerSettingsPending) throw new Error('worker:busy');
      return workerHost.timeline(args[0], args[1], args[2], args[3], args[4]);
    }
    if (method === 'workerDetail') {
      if (officialAccountChanging) throw new Error('worker:busy');
      return workerHost.detail(args[0], args[1], args[2]);
    }
    if (transition || settingsMutation || providerSettingsPending || officialAccountChanging) throw new Error('worker:busy');
    if (method === 'workerCheckout') return workerHost.checkout(args[0], args[1]);
    if (method === 'workerInventory') return workerHost.inventory(args[0], args[1], args[2]);
    const ready = () => !transition && !settingsMutation && !providerSettingsPending
      && !officialAccountChanging && !quitting && !quitPending && !updateInstalling;
    try { return method === 'workerLocalHistory' ? await workerHost.localArchive(args[0], args[1], args[2], args[3], () => ready() && taskCurrent())
      : method === 'workerNative' ? await workerHost.nativeOperation(args[0], ready)
      : await workerHost.action(args[0], ready); }
    catch (error) {
      if (error instanceof Error && /^worker:(?:[a-z-]+|project-(?:changed|removed)-\d{1,3})$/u.test(error.message)) throw error;
      throw new Error('worker:unavailable');
    }
  }
  if (method === 'externalConnectorState' || method === 'externalConnectorAction') {
    if (surface !== 'main') throw new Error('connector:unavailable');
    await externalReady;
    if (method === 'externalConnectorAction') {
      const action = parseExternalConnectorAction(args[0]);
      if (!['disable', 'revoke', 'undelegate', 'unpolicy'].includes(action.type)
        && (transition || settingsMutation || undoBusy || quitting || quitPending || updateInstalling || providerSettingsPending))
        throw new Error('connector:unavailable');
      const validate = async () => {
        if (transition || settingsMutation || undoBusy || quitting || quitPending || updateInstalling || providerSettingsPending)
          throw new Error('connector:unavailable');
      };
      const guarded = async (agentId: string, cwd: string, execute: (valid: () => boolean) => Promise<unknown>) => {
        const grant = await externalConnectors.authorization(agentId);
        const zh = preferences.language === 'zh';
        const scope = action.type === 'policy' ? { cwd, days: action.days, permissionPreset: action.permissionPreset,
          categories: [...action.categories].sort() } : action.type === 'delegate'
          ? { taskId: action.taskId, cwd, minutes: action.minutes, categories: [...action.categories].sort() } : {};
        const tier = action.type === 'delegate'
          ? zh ? '仅委托剩余审批，不更改 DFSC 权限档位；已有自动执行策略仍独立生效。' : 'Delegates remaining requests without changing the DFSC permission tier; any existing automatic policy remains independent.'
          : action.type === 'policy' && action.permissionPreset === 'approve-for-me'
          ? zh ? '代我批准：常规命令与文件写入由 DFSC 自动执行，并非逐次经外部 Agent 审阅。' : 'Approve for me: DFSC runs ordinary commands and writes automatically; the external agent does not review each operation.'
          : zh ? 'Ask：所选类型的审批可交由 Agent 判断。' : 'Ask: selected request types may be reviewed by the agent.';
        const duration = action.type === 'policy' ? action.days === null
          ? zh ? '直到手动撤销，跨任务及重启保留。' : 'Until manually revoked, across tasks and restarts.'
          : `${action.days} ${zh ? '天，跨任务及重启保留。' : 'days, across tasks and restarts.'}`
          : action.type === 'delegate' ? action.minutes === 0 ? zh ? '本次任务有效。' : 'This task only.'
            : `${action.minutes} ${zh ? '分钟。' : 'minutes.'}` : '';
        const names = { command: zh ? '普通命令' : 'Ordinary commands', file: zh ? '文件修改' : 'File changes',
          risk: zh ? '高风险工具操作' : 'High-risk tools', question: zh ? '代答问题' : 'Answer questions' };
        const categories = action.type === 'policy' || action.type === 'delegate' ? action.categories.map(c => names[c]).join(', ') : '';
        return pluginConfirmations.run({ binding: grant.plugin, authorization: grant.binding!, agentId,
          action: action.type === 'policy' ? 'external.policy' : 'external.delegate', scope,
          summary: `${zh ? '本次实际授权' : 'Actual authorization'}\n${agentId}\n${cwd}\n${tier}\n${duration}\n${categories}`,
          validate: async () => {
            await validate(); await grant.validate?.(); await validate();
            if (action.type === 'delegate' && !externalTasks.localApprovals().tasks.some(task =>
              task.taskId === action.taskId && task.agentId === agentId && task.cwd === cwd))
              throw new Error('connector:task-unavailable');
          }, execute });
      };
      if (action.type === 'undelegate') {
        const task = externalTasks.localApprovals().tasks.find(task => task.taskId === action.taskId);
        if (task) pluginConfirmations.invalidate(task.agentId);
      } else if (action.type === 'unpolicy') pluginConfirmations.invalidate(action.agentId);
      if (action.type === 'enable') await externalConnectors.enable();
      else if (action.type === 'disable') await externalConnectors.disable();
      else if (action.type === 'revoke') await externalConnectors.revoke(action.agentId);
      else if (action.type === 'policy' || action.type === 'unpolicy') {
        if (action.type === 'unpolicy') await externalTasks.configurePolicy(action);
        else await guarded(action.agentId, action.cwd, async valid => externalTasks.configurePolicy(action,
          await externalConnectors.authorization(action.agentId), valid));
      }
      else if (action.type === 'delegate' || action.type === 'undelegate') {
        if (action.type === 'delegate' && !externalConnectors.snapshot().listening) throw new Error('connector:disabled');
        if (action.type === 'undelegate') await externalTasks.delegate(action);
        else {
          const task = externalTasks.localApprovals().tasks.find(task => task.taskId === action.taskId);
          if (!task) throw new Error('connector:task-unavailable');
          await guarded(task.agentId, task.cwd, valid => externalTasks.delegate(action, valid));
        }
      }
      else if (action.type === 'bind-plugin') {
        const approvals = externalTasks.localApprovals();
        if (approvals.tasks.some(task => task.agentId === action.agentId)
          || approvals.policies?.some(policy => policy.agentId === action.agentId)) throw new Error('connector:busy');
        const source = await capabilityService.confirmationSource(action.pluginRef);
        await validate();
        await externalConnectors.bindPlugin(action.agentId, source.binding);
      }
      else if (action.type === 'pair') {
        await listSessions();
        if (action.roots.some(root => !remoteProjects().some(project => project.workspace === root)))
          throw new Error('connector:invalid-input');
        const plugin = action.pluginRef ? await capabilityService.confirmationSource(action.pluginRef) : undefined;
        await validate();
        await externalConnectors.pair(action.displayName, action.roots, plugin?.binding);
      }
    }
    await listSessions();
    const plugins = await capabilityService.confirmationPlugins().catch(() => undefined);
    return { ...externalConnectors.snapshot(), ...(externalBootError ? { error: 'connector:storage' } : {}),
      projects: remoteProjects(), approvals: externalTasks.localApprovals(),
      plugins: plugins ?? [], ...(!plugins ? { pluginDiscoveryUnavailable: true } : {}) };
  }
  if (method === 'remoteAction') {
    const action = parseRemoteAction(args[0]);
    if (!['disconnect', 'unbind', 'detach'].includes(action.type)
      && (transition || settingsMutation || undoBusy || quitting || quitPending || updateInstalling || providerSettingsPending))
      throw new Error('Desktop operation in progress');
    return remote.action(action);
  }
  if (updateInstalling && !['updateState', 'snapshot', 'systemTheme'].includes(method)) throw new Error('Update installation in progress');
  if (method === 'linkPreview') return linkPreview(args[0]);
  async function personalRoleContext() {
    if (!runtimeManifest.patches?.includes('desktop-personal-policy')) return undefined;
    const worker = runtimes.workers.get(selectedRuntime(surface) ?? '');
    const rpc = worker?.rpc;
    const sessionId = worker?.state?.sessionId;
    const live = () => worker && !selectedDraft(surface) && !readingSelections.has(readingOwner())
      && worker.id === selectedRuntime(surface) && runtimes.workers.get(worker.id) === worker
      && worker.status === 'connected' && !worker.mutating && !worker.stopping
      && worker.rpc === rpc && sessionId && worker.state?.sessionId === sessionId;
    const summary = live() ? await rpc?.request('get_desktop_summary', {}, 5000).catch(() => undefined) : undefined;
    const project = (await viewSnapshot(undefined, false)).projectPath ?? undefined;
    const roleTools = live() && summary?.sessionId === sessionId && Array.isArray(summary?.roleTools)
      ? summary.roleTools.map(({ name, server }: { name: string; server: string }) => ({ name, server })) : [];
    return { policyAvailable: true, project, roleTools };
  }
  switch (method) {
    case 'miniChatState': return miniChat!.state();
    case 'miniChatOpen': {
      if (surface !== 'main') throw new Error('Open MiniChat from the main window');
      if (quitting || quitPending) throw new Error('Application is closing');
      if (transition && !(sessionNavigation.busy && !sessionNavigation.selecting))
        throw new Error('Wait for the workspace operation to finish');
      if (miniNavigation.busy) throw new Error('Wait for MiniChat conversation navigation');
      await startup;
      if (!resumeMini) {
        if (sessionDraft) selectDraft('mini', sessionDraft);
        else if (runtimes.active) selectRuntime('mini', runtimes.active);
        else throw new Error('No conversation is available');
      }
      await miniChat!.open();
      resumeMini = true;
      miniChat!.window!.webContents.send('runtime-event', { type: 'desktop_view_changed', surface: 'mini' });
      return miniChat!.state();
    }
    case 'miniChatPin': return miniChat!.pin(args[0]);
    case 'miniChatReturn': {
      if (surface !== 'mini' || transition || miniNavigation.busy || quitting || quitPending)
        throw new Error('Window operation in progress');
      const presentation = parseWindowPresentation(args[0]);
      const draft = miniView.draft;
      const worker = miniView.runtimeId ? runtimes.require(miniView.runtimeId) : undefined;
      const owner = draft ? { draftId: draft.id } : worker?.state?.sessionId ? { sessionId: worker.state.sessionId } : undefined;
      if (!owner) throw new Error('No conversation to return to');
      transition = true;
      try {
        const value = worker ? await snapshot(worker, false, true) : undefined;
        // Fence saves sent by the old main view before it receives the transfer event.
        presentationRevisions.main++;
        savePresentation('main', owner, presentation);
        if (draft) selectDraft('main', draft);
        else commitSessionNavigation(worker!, value!);
        const mainReadingOwner = `${window.webContents.id}:${rendererGenerations.get(window.webContents.id)}:main`;
        cancelHistoryReading(mainReadingOwner);
        readingSelections.delete(mainReadingOwner);
        window.webContents.send('runtime-event', { type: 'desktop_view_changed', surface: 'main', restorePresentation: true });
        showMainWindow();
        miniChat!.hide();
        resumeMini = false;
      } finally { transition = false; }
      return;
    }
    case 'miniChatMainAction': {
      if (surface !== 'mini' || !['settings', 'usage', 'cron', 'todos', 'workflows', 'status', 'clm', 'btw', 'plugins', 'file', 'web', 'subagent'].includes(args[0]))
        throw new Error('Unsupported main-window action');
      // Transfer the viewed conversation before opening a larger tool.
      const owner = miniView.draft ? { draftId: miniView.draft.id }
        : { sessionId: runtimes.require(miniView.runtimeId).state!.sessionId! };
      const presentation = presentations.mini.get(composerKey(owner)) ?? { position: { follow: true, top: 0 }, disclosures: [] };
      await handle('miniChatReturn', [presentation], 'mini');
      window.webContents.send('runtime-event', { type: 'desktop_main_action', action: args[0], payload: args[1] });
      return;
    }
    case 'windowPresentation': {
      const owner = requireComposerOwner(args[0]);
      if (!Number.isSafeInteger(args[2]) || args[2] !== presentationRevisions[surface]) return false;
      savePresentation(surface, owner, parseWindowPresentation(args[1]));
      return true;
    }
    case 'composerRead': return composers.read(requireComposerOwner(args[0]));
    case 'composerWrite': return composers.write({ ...args[0], owner: requireComposerOwner(args[0]?.owner) });
    case 'composerTake': {
      const owner = requireComposerOwner(args[0]);
      if ('sessionId' in owner && coldSubmissions.state(owner.sessionId)) throw new Error('Resolve the pending submission first');
      if (pastedText.importing(owner)) throw new Error('Pasted text is still being attached');
      return composers.take(owner, args[1], originWindow().webContents.id);
    }
    case 'composerRestore': return composers.restore(args[0]);
    case 'importScan':
    case 'importPreview':
    case 'importStart':
    case 'importJobs':
    case 'importCancel':
    case 'importChooseSource':
    case 'importChooseDirectory': {
      if (quitting || quitPending) throw new Error('Application is closing');
      if (method === 'importScan') return sessionImports.scan(args[0]);
      if (method === 'importPreview') return sessionImports.preview(text(args[0], 80));
      if (method === 'importStart') return sessionImports.start(args[0], args[1]);
      if (method === 'importJobs') return sessionImports.jobs();
      if (method === 'importCancel') return sessionImports.cancel(text(args[0], 80));
      const file = method === 'importChooseSource' && args[0] === 'file';
      const selected = await dialog.showOpenDialog(window, { properties: [file ? 'openFile' : 'openDirectory'],
        ...(file ? { filters: [{ name: 'Session exports', extensions: ['jsonl', 'json', 'zip', 'sqlite', 'db'] }] } : {}) });
      return selected.canceled ? null : selected.filePaths[0] ?? null;
    }
    case 'cronOpenHost': {
      if (transition || sessionNavigation.busy || settingsMutation || undoBusy || deletingArchived || quitting || quitPending)
        throw new Error('Wait for account and workspace changes to finish');
      const worker = cronManagement.host(args[0]), rpc = worker.rpc, sessionId = worker.state!.sessionId;
      transition = true;
      worker.operations++;
      try {
        const value = await snapshot(worker, false, true);
        // This shortcut must never fall back to loading history or starting another runtime.
        if (cronManagement.host(args[0]) !== worker || worker.rpc !== rpc || worker.state?.sessionId !== sessionId)
          throw new Error('Cron host changed; refresh before opening');
        return commitSessionNavigation(worker, value);
      } finally { worker.operations--; transition = false; }
    }
    case 'cronList': {
      if (transition || settingsMutation) throw new Error('Wait for account and workspace changes to finish');
      const roots = cronWorkspaces();
      const overview = await cronManagement.list(roots);
      overview.history = [];
      for (const workspace of new Set([...roots, ...overview.tasks.map(task => task.workspace)])) {
        try {
          const entries = cronHistory.list(workspace).slice(-30).reverse();
          if (entries.length) overview.history.push({ workspace, entries });
        } catch { overview.issues.push({ workspace, reason: 'unavailable' }); }
      }
      for (const task of overview.tasks) {
        try {
          const owner = task.association?.source === 'native' ? task.association.sessionId : undefined;
          if (!sessionOwnedCron) task.automatic = await cronAutomatic.status(task.workspace);
          else if (owner && task.durable) {
            const grant = await cronWake.get(task.workspace, owner);
            if (grant) {
              const changed = overview.tasks.some(row => row.workspace === task.workspace && !row.scheduling
                && row.association?.source === 'native' && row.association.sessionId === owner
                && !grant.jobs.includes(cronWakeFingerprint(row)));
              task.automatic = { state: grant.blocked || changed || preferences.archivedSessionIds?.includes(owner)
                || grant.configurationRef !== createHash('sha256').update(JSON.stringify(appliedAuthData)).digest('hex')
                || cronHistoryUnavailable(task.workspace) || cronHistory.uncertain(task.workspace, owner)
                || !task.runtimeId && task.nextFireAt <= Date.now() ? 'blocked' : 'enabled' };
            }
          }
          task.history = overview.history.find(project => project.workspace === task.workspace)?.entries.filter(row =>
            (!owner || row.sessionId === owner) && (!row.jobId || row.jobId === task.id
              && (row.createdAt === undefined || row.createdAt === task.createdAt)));
        } catch { overview.issues.push({ workspace: task.workspace, reason: 'unavailable' }); }
      }
      if (transition || settingsMutation) throw new Error('Wait for account and workspace changes to finish');
      return overview;
    }
    case 'cronDisableAutomatic': {
      if (transition || settingsMutation || quitting || quitPending) throw new Error('Wait for changes to finish');
      transition = true;
      try {
        const task = (await cronManagement.list(cronWorkspaces())).tasks.find(task => task.key === args[0]);
        if (!task) throw new Error('Cron task changed; refresh');
        if (sessionOwnedCron) {
          if (task.association?.source !== 'native') throw new Error('No verified Cron owner');
          await cronWake.disable(task.workspace, task.association.sessionId);
        } else await cronAutomatic.disable(task.workspace);
        emit({ type: 'desktop_cron_changed' });
      } finally { transition = false; }
      return;
    }
    case 'cronCreate':
    case 'cronUpdate':
    case 'cronDelete': {
      if (transition || settingsMutation || undoBusy) throw new Error('Wait for account and workspace changes to finish');
      const runtimeId = method === 'cronDelete' ? args[0] : args[0]?.runtimeId;
      if (typeof runtimeId === 'string') {
        const worker = runtimes.workers.get(runtimeId);
        if (worker && externallyOwned(worker)) throw new Error('Stop the external task before changing scheduled work');
      }
      if (method === 'cronUpdate') {
        const manifest = JSON.parse(await readFile(join(runtimeRoot, 'manifest.json'), 'utf8'));
        if (!manifest.patches?.includes('desktop-cron-management-beta')) throw new Error('This runtime does not support task editing');
        if (transition || settingsMutation || undoBusy)
          throw new Error('Wait for account and workspace changes to finish');
        return cronManagement.update(args[0]);
      }
      return method === 'cronCreate' ? cronManagement.create(args[0]) : cronManagement.delete(args[0], args[1], args[2]);
    }
    case 'cronRecoveryPreview':
    case 'cronRecover': {
      if (transition || sessionNavigation.busy || settingsMutation || providerSettingsPending || undoBusy || deletingArchived || quitting || quitPending)
        throw new Error('Wait for account and workspace changes to finish');
      transition = true;
      try {
        return method === 'cronRecoveryPreview' ? await cronRecovery.prepare(args[0], args[1]) : await cronRecovery.recover(args[0], args[1], args[2]);
      } finally { transition = false; }
    }
    case 'appBuildInfo': return {
      desktopVersion: updateVersion, platform: process.platform, arch: process.arch,
      runtime: bundledStepCode(runtimeManifest),
    };
    case 'updateState': return { ...updates.snapshot(), transfer: installer.snapshot() };
    case 'checkUpdates': await updates.check(); return { ...updates.snapshot(), transfer: installer.snapshot() };
    case 'openUpdate': return shell.openExternal(updates.openTarget(args[0]));
    case 'downloadUpdate': {
      await maintainUpdateCache();
      const state = updates.snapshot();
      if (!state.updateAvailable || !state.release) throw new Error('No available update');
      return installer.download(state.release);
    }
    case 'cancelUpdateDownload': return installer.cancel();
    case 'installUpdate': {
      if (!window || window.isDestroyed() || quitPending) throw new Error('Window unavailable');
      const zh = preferences.language === 'zh';
      const confirmation = await dialog.showMessageBox(window, {
        type: 'question', message: zh ? '重启并安装更新？' : 'Restart and install the update?',
        detail: zh ? '未发送的消息和附件不会保留。请先确认所有会话中的草稿已处理。登录、会话历史和设置会保留。'
          : 'Unsent messages and attachments will not be retained. Check drafts in all sessions first. Sign-in, history and settings will be preserved.',
        buttons: zh ? ['稍后', '重启并安装'] : ['Later', 'Restart and install'], defaultId: 0, cancelId: 0,
      });
      if (confirmation.response !== 1) return;
      const busy = () => capabilityGate.active || sessionImports.busy || cronWakeLaunches.busy || runtimes.running || transition || settingsMutation || deletingArchived || quitPending || providerTestController || providerApplication || undoBusy
        || terminals.list().some(terminal => terminal.status === 'running' || terminal.status === 'starting')
        || [...runtimes.workers.values()].some(worker => runtimes.isBusy(worker) || worker.operations || worker.mutating
          || worker.stopping || worker.queued || worker.status === 'connecting' || pendingMessages.list(worker).length);
      if (updateInstalling) throw new Error('Update installation in progress');
      if (workerHost.busy()) throw new InstallerFailure('busy');
      updateInstalling = true;
      let success = false;
      try {
        await installer.install(async () => {
          if (busy()) throw new InstallerFailure('busy');
          await workerHost.prepareUpdate();
          await conversationTiming.flush(); await modelSelections.flush(); await workflowBindings.flush();
          await usageEstimates.flush();
          await terminals.stopAll();
          await sessionImports.close();
          await remote.shutdown();
          await webRemote.stop();
          await externalConnectors.shutdown();
          await pluginReloads.close();
          pluginFrontends?.invalidate();
          await Promise.all([runtimes.stopAll(), admin.stop(), capabilityService.stop(), collaboration.stop(), pluginHosts.close()]);
          await btwUsageLedger.flush();
          await externalTasks.flush().catch(() => crashLog.record('external-connectors', new Error('External task state could not be saved')));
        });
        success = true;
      } finally {
        if (!success) {
          updateInstalling = false;
          pluginReloads.resume();
          await workerHost.resumeAfterUpdateFailure().catch(() =>
            crashLog.record('workers', new Error('Worker recovery after update failed')));
        }
      }
      return;
    }
    case 'browserOpenLink':
      browser!.assertContext(args[1]);
      return browser!.open(text(args[0], 4096));
    case 'fileOpen': {
      let target: FileTarget = args[0];
      if (target && typeof target === 'object' && 'pastedTextId' in target) {
        if (args[1] !== 'preview' || Object.keys(target).length !== 2)
          throw new Error('Pasted text only supports the attachment preview');
        const owner = requireComposerOwner(target.owner);
        const windowOwner = readingOwner();
        const assertSelection = () => {
          const active = readingSelections.get(windowOwner)?.sessionId
            ?? runtimes.workers.get(selectedRuntime(surface) ?? '')?.state?.sessionId;
          const draft = selectedDraft(surface);
          const selected = active ? { sessionId: active } : draft ? { draftId: draft.id } : undefined;
          if (readingOwner() !== windowOwner || composerKey(selected) !== composerKey(composers.owner(owner)))
            throw new Error('Open the selected conversation to preview its pasted text');
        };
        assertSelection();
        const file = await pastedText.preview(owner, target.pastedTextId,
          path => 'sessionId' in owner ? pastedTextInHistory(owner.sessionId, path, windowOwner) : Promise.resolve(false));
        assertSelection();
        return { destination: 'preview', file } satisfies FileOpenResult;
      }
      const browserContext = browser!.assertContext();
      const fromPicker = target === undefined;
      if (fromPicker) {
        const selected = await dialog.showOpenDialog(window, {
          title: preferences.language === 'zh' ? '打开文件' : 'Open file', properties: ['openFile'],
          defaultPath: runtimes.active?.cwd ?? preferences.workspace,
          filters: [{ name: preferences.language === 'zh' ? '可预览文件' : 'Previewable files', extensions: inlineFileExtensions }],
        });
        if (selected.canceled || !selected.filePaths.length) return null;
        target = { grantId: (await filePreviews.grant(selected.filePaths[0])).id };
      }
      const dropOwner = surface === 'main' ? currentFileDropOwner() : undefined;
      const file = await filePreviews.resolve(target, dropOwner);
      const destination = args[1] === undefined ? 'internal' : text(args[1], 4200);
      if (file.dropped) {
        if (destination !== 'preview' && destination !== 'internal') throw new Error('Dropped files only support read-only preview');
        const contents = await readPreview(file.path);
        if (currentFileDropOwner() !== dropOwner) throw new Error('File preview context changed');
        await filePreviews.resolve(target, dropOwner);
        return { destination: 'preview', file: { ...contents, id: file.id } } satisfies FileOpenResult;
      }
      const mode = fileMode(file.path);
      if (fromPicker && (destination !== 'internal' || mode === 'external')) {
        throw new Error(preferences.language === 'zh' ? '此文件格式不支持应用内预览' : 'This file type cannot be previewed in the app');
      }
      const remember = async () => {
        if (args[1] === undefined || destination === 'preview' || destination === 'other') return;
        preferences.fileOpeningApps = { ...preferences.fileOpeningApps, [extname(file.path).toLowerCase()]: destination };
        await savePreferences();
      };
      if (destination === 'internal' && mode === 'browser') {
        browser!.assertContext(args[2] ?? browserContext);
        const page = await localPages.open(file.path);
        browser!.assertContext(browserContext);
        localFileGrants.set(file.path, file.id);
        const result = { destination: 'browser', browser: browser!.openLocal(page.url, file.path, page.origin) } satisfies FileOpenResult;
        await remember();
        return result;
      }
      if ((destination === 'internal' || destination === 'preview') && mode !== 'external' && mode !== 'browser') {
        const result = { destination: 'preview', file: { ...await readPreview(file.path), id: file.id } } satisfies FileOpenResult;
        await remember();
        return result;
      }
      if (destination === 'preview') throw new Error('This file type has no inline preview');
      if (!canOpenExternally(file.path)) throw new Error('This file type cannot be opened in an external application');
      if (destination === 'internal' || destination === 'system') {
        const error = await shell.openPath(file.path);
        if (error) throw new Error(error);
      } else if (destination === 'other') {
        if (process.platform === 'darwin') {
          const selected = await dialog.showOpenDialog(window, { properties: ['openFile'], defaultPath: '/Applications',
            filters: [{ name: 'Applications', extensions: ['app'] }] });
          if (selected.canceled || !selected.filePaths.length) return null;
          await associationRequest(fileAssociationScript(), { action: 'open', path: file.path, id: selected.filePaths[0] });
        } else {
          await associationRequest(fileAssociationScript(), { action: 'other', path: file.path,
            window: window.getNativeWindowHandle().readBigUInt64LE().toString() }, 300000);
        }
      } else if (destination.startsWith('app:')) {
        const apps = await fileApplications(fileAssociationScript(), extname(file.path), file.path);
        if (!apps.some(item => item.id === destination)) throw new Error('Unknown associated application');
        await associationRequest(fileAssociationScript(), { action: 'open', path: file.path, id: process.platform === 'darwin' ? macApplicationPath(destination) : destination.slice(4) });
      } else throw new Error('Invalid file destination');
      await remember();
      return { destination: 'external' } satisfies FileOpenResult;
    }
    case 'fileOpenOptions': {
      const file = await filePreviews.resolve(args[0], surface === 'main' ? currentFileDropOwner() : undefined);
      const mode = fileMode(file.path);
      const zh = preferences.language === 'zh';
      const choices: FileDestination[] = [];
      if (mode !== 'external') choices.push({ id: 'internal', label: mode === 'browser' ? (zh ? '内置浏览器' : 'Built-in browser') : (zh ? '文件预览' : 'File preview') });
      if (file.dropped) return { choices, selected: 'internal' } satisfies FileOpeningOptions;
      if (canOpenExternally(file.path)) {
        choices.push({ id: 'system', label: zh ? '系统默认应用' : 'System default app' });
        choices.push(...await fileApplications(fileAssociationScript(), extname(file.path), file.path));
        if (process.platform === 'win32' || process.platform === 'darwin') choices.push({ id: 'other', label: zh ? '选择其他应用…' : 'Choose another app…' });
      }
      if (!choices.length) throw new Error('No opening options for this file type');
      const saved = preferences.fileOpeningApps?.[extname(file.path).toLowerCase()];
      return { choices, selected: choices.find(item => item.id === saved && item.id !== 'other')?.id ?? choices[0].id } satisfies FileOpeningOptions;
    }
    case 'artifactFiles': {
      const worker = runtimes.require(text(args[0], 80));
      if (!Array.isArray(args[1]) || args[1].length > 12) throw new Error('Invalid artifacts');
      return Promise.all(args[1].map(async (path: unknown) => {
        try { return await artifactFile(worker.cwd, path); }
        catch { return { path: text(path, 4096), exists: false, canOpen: false, kind: 'file' }; }
      }));
    }
    case 'conversationImage': {
      const runtimeId = text(args[0], 80), sessionId = text(args[1], 300);
      const worker = runtimes.workers.get(runtimeId);
      if (!worker) return null;
      const rpc = worker.rpc;
      const current = () => !selectedDraft(surface) && selectedRuntime(surface) === runtimeId
        && runtimes.workers.get(runtimeId) === worker && worker.status === 'connected'
        && worker.rpc === rpc && worker.state?.sessionId === sessionId;
      if (!current()) return null;
      if (args[2] && typeof args[2] === 'object') {
        const selection = args[2] as import('../src/contracts').SessionImageSelection;
        const find = () => selectedImage(worker.messages.find(m => m.entryId === selection.id)?.content, selection);
        const block = find();
        if (!block) return null;
        const image = await readSessionImage(rpc, block);
        return current() && find() && image.data ? `data:${image.mimeType};base64,${image.data}` : null;
      }
      const image = await readConversationImage(worker.cwd, args[2]);
      return current() ? image : null;
    }
    case 'artifactAction': {
      const worker = runtimes.require(text(args[0], 80));
      const file = await artifactFile(worker.cwd, args[1]);
      if (args[2] === 'copy') { clipboard.writeText(file.path); return; }
      if (!file.exists) throw new Error('File no longer exists');
      if (args[2] === 'reveal') { shell.showItemInFolder(file.path); return; }
      if (args[2] !== 'open' || !file.canOpen) throw new Error('Unsupported file type');
      const error = await shell.openPath(file.path);
      if (error) throw new Error(error);
      return;
    }
    case 'beginSession': return beginSession(args[0] === undefined ? undefined : text(args[0], 2048), surface, args[1] === true);
    case 'beginSiteDraft': {
      if (surface !== 'main' || quitting || quitPending || updateInstalling) throw new Error('Site workbench unavailable');
      const id = args[0] === undefined ? undefined : requestedSiteId(args[0]);
      const workspace = args[1] === undefined ? undefined : text(args[1], 2048);
      const choose = args[2] === true;
      if (id && !workspace && !choose) throw new Error('Choose the project containing this site');
      const zh = preferences.language === 'zh';
      const prompt = id ? zh
        ? `请修改现有 StepPage 站点 ID ${id}。先核对站点 ID 和此项目中的源文件；如果无法确认，请停下来问我，不要新建替代站点。先在本地修改，不要发布或更改线上版本。\n\n修改需求：`
        : `Update the existing StepPage site ID ${id}. Verify the ID and the source files in this project first. If you cannot verify them, stop and ask me; do not create a replacement site. Make changes locally without publishing or changing the live version.\n\nChanges:`
        : zh ? '请先在本地构建一个新的 StepPage 站点，暂不发布。\n\n站点需求：'
          : 'Build a new StepPage site locally without publishing it yet.\n\nSite requirements:';
      return choose ? chooseSessionProject(window, surface, prompt) : beginSession(workspace, surface, false, prompt);
    }
    case 'draftWorkspaceChoices':
    case 'setDraftTaskWorkspace': {
      const id = text(args[0], 80), isolated = args[1];
      const draft = selectedDraft(surface);
      if (surface !== 'main' || transition || deletingArchived || !draft?.workspace || draft.id !== id
        || creatingDrafts.has(id)) throw new Error('This project draft is no longer active');
      const project = primaryWorkspace(draft.workspace);
      const current = () => !transition && !deletingArchived && selectedDraft(surface) === draft && !creatingDrafts.has(id)
        && draft.workspace && registeredWorkspace(preferences, draft.workspace) && primaryWorkspace(draft.workspace) === project;
      if (method === 'draftWorkspaceChoices') {
        await authorizedTaskProject(draft.workspace);
        if (!current()) throw new Error('This project draft changed');
        const options = await taskWorkspaces.choices(project);
        options.worktrees = options.worktrees.filter(tree => !isPrivateSourceFolder(tree.path));
        if (!current()) throw new Error('This project draft changed');
        draftChoices.set(draft, { project, options });
        return options;
      }
      if (typeof isolated !== 'boolean') throw new Error('Invalid workspace mode');
      const requested = args[2] as DraftWorkspaceTarget | undefined;
      let target: DraftWorkspaceTarget | undefined;
      if (requested !== undefined) {
        const offered = draftChoices.get(draft);
        if (offered?.project !== project) throw new Error('Refresh the workspace choices');
        if (isolated && requested?.kind === 'base') {
          const branch = offered.options.branches.find(item => item.name === requested.name && item.sha === requested.sha);
          if (branch) target = { kind: 'base', ...branch };
        } else if (!isolated && requested?.kind === 'existing') {
          const tree = offered.options.worktrees.find(item => item.identity === requested.identity
            && item.path === requested.path && item.branch === requested.branch);
          if (tree) target = { kind: 'existing', ...tree };
        }
        if (!target) throw new Error('Invalid workspace selection');
      }
      if (isolated || target) await authorizedTaskProject(draft.workspace);
      if (target?.kind === 'existing') await taskWorkspaces.verifyChoice(project, target);
      if (!current()) throw new Error('This project draft changed');
      if (draft.workspaceTarget?.kind === 'base' || target?.kind === 'base') {
        if (draft.workspaceTarget?.kind !== 'base' || target?.kind !== 'base'
          || target.name !== draft.workspaceTarget.name || target.sha !== draft.workspaceTarget.sha) draft.taskCandidate = undefined;
      }
      draft.isolatedTask = isolated;
      draft.workspaceTarget = target;
      draft.targetProject = target ? project : undefined;
      return viewSnapshot(undefined, false);
    }
    case 'chooseSessionProject': return chooseSessionProject(originWindow(), surface);
    case 'editProjectSources': {
      const project = registeredWorkspace(preferences, text(args[0], 2048));
      if (!project) throw new Error('project-folders:changed');
      const edit = projectSourceEdit = { id: randomUUID(), project, saved: preferences.workspaceSourceFolders?.[pathKey(project)],
        picks: new Set() };
      const folders = projectSourceFolders(preferences, project, process.platform);
      const unavailable = (await Promise.all([folders.primary, ...folders.additional]
        .map(async path => !await isAvailableSourceFolder(path) ? path : undefined))).filter((path): path is string => Boolean(path));
      requireProjectSourceEdit(edit.id);
      return { editId: edit.id, folders, unavailable };
    }
    case 'chooseProjectSourceFolder': {
      const edit = requireProjectSourceEdit(args[0]);
      const result = await dialog.showOpenDialog(originWindow(), { properties: ['openDirectory'] });
      if (result.canceled) return null;
      const path = await sourceFolderOnDisk(result.filePaths[0]).catch(() => { throw new Error('project-folders:unavailable'); });
      if (isPrivateSourceFolder(path)) throw new Error('project-folders:managed');
      requireProjectSourceEdit(edit.id);
      if (edit.picks.size >= MAX_PROJECT_SOURCE_FOLDERS * 8) throw new Error('project-folders:changed');
      edit.picks.add(path);
      return path;
    }
    case 'saveProjectSources': {
      const edit = requireProjectSourceEdit(args[0]);
      const folders = sourceFoldersInput(args[1]);
      const previous = projectSourceFolders(preferences, edit.project, process.platform);
      const original = new Set([previous.primary, ...previous.additional]);
      const paths = [folders.primary, ...folders.additional];
      if (paths.some(path => !original.has(path) && !edit.picks.has(path))) throw new Error('project-folders:unselected');
      const changedPrimary = pathKey(folders.primary) !== pathKey(previous.primary);
      const changedPaths = paths.filter(path => !original.has(path) || (changedPrimary && path === folders.primary));
      if ((await Promise.all(changedPaths.map(isAvailableSourceFolder))).includes(false)) throw new Error('project-folders:unavailable');
      if (changedPaths.some(isPrivateSourceFolder)) throw new Error('project-folders:managed');
      requireProjectSourceEdit(edit.id);
      if (transition || deletingArchived || settingsMutation || creatingDrafts.size || quitting || quitPending)
        throw new Error('project-folders:busy');
      if (changedPrimary && otherProjectUsesPrimary(preferences, edit.project, folders.primary))
        throw new Error('project-folders:primary-in-use');
      edit.saving = true;
      transition = true;
      const key = pathKey(edit.project);
      try {
        await editWorkspaceMembership(async () => {
          if (changedPrimary && otherProjectUsesPrimary(preferences, edit.project, folders.primary))
            throw new Error('project-folders:primary-in-use');
          if (changedPrimary && await projectPrimaryHasTaskSessions(previous.primary))
            throw new Error('project-folders:task-workspaces');
          const update = (current: Preferences): Preferences => {
            const next = { ...current.workspaceSourceFolders };
            if (!folders.additional.length && pathKey(folders.primary) === key) delete next[key];
            else next[key] = folders;
            return { ...current, workspaceSourceFolders: next };
          };
          if (changedPrimary) await retireHookWorkspace(previous.primary, update, folders.primary, edit.project);
          else await saveWorkspacePreferences(update);
        });
      } finally { edit.saving = false; transition = false; }
      if (projectSourceEdit === edit) projectSourceEdit = undefined;
      if (startupWorkspaceIssue && pathKey(startupWorkspaceIssue) === pathKey(previous.primary) && changedPrimary)
        startupWorkspaceIssue = undefined;
      emit({ type: 'desktop_preferences', preferences });
      return preferences;
    }
    case 'sessionStartup': {
      const runtimeId = text(args[0], 80), sessionId = text(args[1], 300);
      const worker = runtimes.workers.get(runtimeId);
      const current = () => worker?.status === 'connected' && worker.state?.sessionId === sessionId
        && runtimes.workers.get(runtimeId) === worker && selectedRuntime(surface) === runtimeId;
      if (!worker || !current()) throw new Error('STARTUP_NOT_READY: submission context changed');
      const state = await runtimes.readStartup(worker);
      if (!current()) throw new Error('STARTUP_NOT_READY: submission context changed');
      return state;
    }
    case 'createDraftSession': {
      const draftId = text(args[0], 80);
      composers.assertNoPasteRecovery({ draftId });
      const existing = createdDrafts.get(draftId);
      if (existing) {
        const worker = runtimes.require(existing);
        if (worker.state?.sessionId) await verifyTaskSession(worker.state.sessionId, worker.cwd, true);
        selectRuntime(surface, worker);
        return viewSnapshot(worker);
      }
      const draft = selectedDraft(surface);
      if (!draft || draft.id !== draftId) throw new Error('This session draft is no longer active');
      if (draft.workspace && isTaskWorktreePath(draft.workspace)) throw new Error('Open this worktree from its original task');
      if (draft.workspace && !registeredWorkspace(preferences, draft.workspace)) throw new Error('Unknown workspace');
      if (creatingDrafts.has(draftId)) throw new Error('This draft is already being created in another window');
      const isolated = draft.isolatedTask === true;
      const target = draft.workspaceTarget;
      if ((isolated || target) && (surface !== 'main' || !draft.workspace || transition || deletingArchived))
        throw new Error('Create this isolated task in the main project window');
      if (isolated) transition = true;
      creatingDrafts.add(draftId);
      let created: Snapshot | undefined;
      let worker: SessionRuntime | undefined;
      let candidate: TaskWorkspace | undefined;
      let boundTask = false;
      try {
        const modelWrite = draftModelWrites.get(draft);
        if (modelWrite) await modelWrite;
        if (selectedDraft(surface) !== draft) throw new Error('This session draft is no longer active');
        if (draft.model && !draft.models?.some(model => model.provider === draft.model!.provider && model.id === draft.model!.id))
          throw unavailableModel(draft.model, preferences.language);
        if (target && (!draft.workspace || primaryWorkspace(draft.workspace) !== draft.targetProject))
          throw new Error('Project directory changed. Select a worktree again.');
        if (isolated) {
          const project = await authorizedTaskProject(draft.workspace!);
          if (draft.taskCandidate?.project !== project) draft.taskCandidate = undefined;
          candidate = draft.taskCandidate ??= await taskWorkspaces.create(project, target?.kind === 'base' ? target : undefined);
        }
        const bindMemory = projectMemory.hasDraft(draftId) ? (sessionId: string) => {
          try { projectMemory.bindDraft(draftId, sessionId); }
          catch {
            throw new Error(preferences.language === 'en'
              ? 'Could not apply the memory settings for this draft. Check the current account and try again.'
              : '未能保存新会话的记忆设置，请核对当前账号后重试。');
          }
        } : undefined;
        if (candidate) {
          worker = await startTaskWorker(candidate, undefined, undefined, draft.workspace, bindMemory);
        } else {
          created = await (target?.kind === 'existing' ? connect(target.path, undefined, false, false, surface, undefined, draft.workspace, undefined, target, bindMemory)
            : draft.workspace ? connect(primaryWorkspace(draft.workspace), undefined, true, false, surface, undefined, draft.workspace, undefined, undefined, bindMemory)
            : newIndependentSession(surface, bindMemory));
          worker = runtimes.require(created.runtimeId);
        }
        const sessionId = worker.state?.sessionId;
        if (!sessionId) throw new Error('Could not establish the new session identity');
        const preparedWorker = worker;
        const configure = (command: string, value: object) =>
          handle('command', [command, value, preparedWorker.id], surface, undefined, { configuringTask: candidate ? preparedWorker : undefined });
        if (draft.model && (draft.modelChanged || draft.model.provider !== worker.state?.model?.provider || draft.model.id !== worker.state?.model?.id))
          await configure('set_model', { provider: draft.model.provider, modelId: draft.model.id });
        if (draft.thinkingChanged) await configure('set_thinking_level', { level: draft.thinkingLevel });
        // Risk acknowledgment needs the renderer to own the new runtime first.
        if (draft.permissionChanged && draft.permissionPreset !== 'full-access')
          await configure('set_permission_preset', { preset: draft.permissionPreset });
        for (const change of draftLaunchChanges(worker.launch, draft.launch)) await configure('set_launch_mode', change);
        if (candidate) {
          const transport = worker.rpc;
          const current = () => selectedDraft(surface) === draft && runtimes.workers.get(preparedWorker.id) === preparedWorker
            && preparedWorker.rpc === transport && preparedWorker.state?.sessionId === sessionId && preparedWorker.status === 'connected';
          await authorizedTaskProject(draft.workspace!, candidate.project);
          if (!current()) throw new Error('Task session changed during startup');
          await taskWorkspaces.bind(sessionId, candidate, worker.cwd);
          boundTask = true;
          if (!current()) throw new Error('Task session changed during startup');
          await taskHookWorkspaces.activate(worker, sessionId);
          if (!current()) throw new Error('Task session changed during startup');
          preferences.workspace = draft.workspace;
          assignSessionProject(sessionId, draft.workspace, candidate.project);
          await savePreferences();
          if (!current()) throw new Error('Task session changed during startup');
        }
        browser?.promoteDraft(browserOwner(draft), browserOwner(undefined, worker));
        pluginSidebar?.promoteDraft(browserOwner(draft), browserOwner(undefined, worker));
        createdDrafts.set(draftId, worker.id);
        projectMemory.finishDraft(draftId);
        sessionTitles.register(worker);
        parkedDrafts.delete(draftId);
        while (createdDrafts.size > 128) createdDrafts.delete(createdDrafts.keys().next().value!);
        composers.promote(draftId, sessionId);
        if (sessionDraft === draft) selectRuntime('main', worker);
        if (miniView.draft === draft) selectRuntime('mini', worker);
        if (boundTask) openRuntimeHooks(worker);
        // A promoted task must be catalogued before the renderer reads its new composer owner.
        const taskSnapshot = boundTask ? await viewSnapshot(worker) : undefined;
        emit({ type: 'desktop_draft_created', draftId, runtimeId: worker.id, sessionId: worker.state?.sessionId });
        return taskSnapshot ?? await viewSnapshot(worker);
      } catch (error) {
        worker ??= created?.runtimeId ? runtimes.workers.get(created.runtimeId) : undefined;
        const unpublishedTask = isolated && !createdDrafts.has(draftId);
        if (worker && (unpublishedTask || !isolated && !worker.messages.length && !runtimes.isBusy(worker))) {
          const restoreDraft = selectedRuntime(surface) === worker.id && !selectedDraft(surface);
          if (isolated) await runtimes.remove(worker).catch(error => crashLog.record('task-worktree-startup-stop', error));
          else await runtimes.remove(worker);
          if (restoreDraft && !selectedDraft(surface) && (!selectedRuntime(surface) || selectedRuntime(surface) === worker.id))
            selectDraft(surface, draft);
        }
        if (candidate && unpublishedTask) {
          if (boundTask) draft.taskCandidate = undefined; // A retry cannot claim another session's worktree.
          const reason = error instanceof Error ? error.message : 'Could not start the task';
          const retained = boundTask
            ? preferences.language === 'zh' ? '工作区已保留，重试时会创建另一工作区' : 'Worktree retained. Retrying will create a different worktree'
            : preferences.language === 'zh' ? '工作区已保留，可在当前草稿重试' : 'Worktree retained. Retry from this draft';
          throw new Error(`${reason}\n${retained} · ${candidate.path}`, { cause: error });
        }
        throw error;
      } finally {
        if (isolated) transition = false;
        creatingDrafts.delete(draftId);
      }
    }
    case 'browserList':
      browser!.sync();
      return browser!.snapshot();
    case 'browserCreate':
      browser!.assertContext(args[1]);
      return browser!.create(args[0] === undefined ? undefined : text(args[0], 8192));
    case 'browserSelect':
      browser!.assertContext(args[1]);
      return browser!.select(text(args[0], 80));
    case 'browserMove':
      if (typeof args[2] !== 'boolean' || typeof args[3] !== 'number') throw new Error('Invalid browser tab move');
      browser!.assertContext(args[3]);
      return browser!.move(text(args[0], 80), text(args[1], 80), args[2]);
    case 'browserHandoff':
      if (nativeBrowser) throw new Error('worker:unavailable');
      if (typeof args[1] !== 'number') throw new Error('Invalid browser context');
      return browser!.chooseHandoff(text(args[0], 80), browser!.assertContext(args[1]), () => {
        const worker = runtimes.active;
        return !sessionDraft && worker?.state?.sessionId && worker.permissionPreset === 'full-access' ? worker.id : undefined;
      });
    case 'browserProfiles':
      await browser!.profilesReady;
      return browser!.profiles.snapshot();
    case 'browserProfileOpen': {
      if (nativeBrowser) throw new Error('worker:unavailable');
      if (typeof args[2] !== 'number') throw new Error('Invalid browser context');
      await browser!.profilesReady;
      browser!.assertContext(args[2]);
      const profile = browserProfile(args[0]);
      return browser!.openProfile(profile, browser!.profiles.openAddress(profile, args[1]));
    }
    case 'browserProfileClear':
      await browser!.profilesReady;
      return browser!.profiles.clear(browserProfile(args[0]), profileSite(args[1]));
    case 'browserPreset':
      await browser!.profilesReady;
      return browser!.profiles.setPreset(profileSite(args[0]), args[1], args[2] === undefined ? undefined : profileSite(args[2]));
    case 'browserClose':
      browser!.assertContext(args[1]);
      return browser!.close(text(args[0], 80));
    case 'browserAction': {
      const browserContext = browser!.assertContext(args[3]);
      const id = text(args[0], 80);
      const action = text(args[1], 20) as BrowserAction;
      const tab = browser!.snapshot().tabs.find(tab => tab.id === id);
      if (tab?.localFile && (action === 'external' || action === 'reload')) {
        const grantId = localFileGrants.get(tab.localFile);
        if (!grantId) throw new Error('Unknown local file permission');
        const file = await filePreviews.resolve({ grantId });
        browser!.assertContext(browserContext);
        if (action === 'external') {
          const error = await shell.openPath(file.path);
          if (error) throw new Error(error);
          return browser!.snapshot();
        }
        const page = await localPages.open(file.path);
        browser!.assertContext(browserContext);
        return browser!.reloadLocal(id, page.url);
      }
      return browser!.action(id, action, args[2] === undefined ? undefined : text(args[2], 8192));
    }
    case 'browserLayout': browser!.layout(args[0], args[1], () => pluginSidebar?.hide()); return;
    case 'pluginSidebarList':
      if (surface !== 'main' || !pluginSidebar) throw new Error('capability:frontend-context');
      pluginSidebar.sync();
      return pluginSidebar.snapshot();
    case 'pluginSidebarPermissions': {
      if (surface !== 'main' || !pluginSidebar || !pluginFrontendIpc || typeof args[0] !== 'string'
        || !Number.isSafeInteger(args[1]) || quitting || quitPending)
        throw new Error('capability:frontend-context');
      pluginSidebar.assertContext(args[1]);
      const snapshot = pluginSidebar.snapshot();
      if (snapshot.activeId !== args[0] || !snapshot.tabs.some(tab => tab.id === args[0] && tab.hostPermissions))
        throw new Error('capability:frontend-context');
      pluginFrontendIpc.permissionsMenu(args[0], window);
      return;
    }
    case 'pluginSidebarDismissHost':
      if (surface !== 'main' || !pluginSidebar || typeof args[0] !== 'string' || !Number.isSafeInteger(args[1]))
        throw new Error('capability:frontend-context');
      return pluginSidebar.dismissHost(args[0], args[1], () => frontendBroker.revoke(args[0]));
    case 'pluginSidebarLayout':
      if (surface !== 'main' || !pluginSidebar || !Number.isSafeInteger(args[1]))
        throw new Error('capability:frontend-context');
      pluginSidebar.layout(args[0], args[1], () => browser?.layout(null));
      return;
    case 'terminalList': return args[0] === undefined ? terminals.list() : terminals.list(runtimes.require(text(args[0], 80)).cwd);
    case 'terminalCreate': return terminals.create(runtimes.require(text(args[0], 80)).cwd);
    case 'terminalWrite': terminals.write(text(args[0], 80), args[1]); return;
    case 'terminalResize': terminals.resize(text(args[0], 80), args[1], args[2]); return;
    case 'terminalAck': terminals.ack(text(args[0], 80), args[1]); return;
    case 'terminalClose': return terminals.close(text(args[0], 80));
    case 'terminalPasteText': return (await clipboard.readText()).slice(0, 65536);
    case 'rightPanelWidthMenu': {
      const selected = text(args[0], 16);
      const position = args[1];
      if (!window || !['standard', 'wide', 'fullscreen'].includes(selected) ||
        ![position?.x, position?.y].every(value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 100000))
        throw new Error('Invalid right panel width menu');
      const options = [
        { value: 'standard', label: preferences.language === 'zh' ? '标准' : 'Standard' },
        { value: 'wide', label: preferences.language === 'zh' ? '宽幅' : 'Wide' },
        { value: 'fullscreen', label: preferences.language === 'zh' ? '全屏' : 'Fullscreen' },
      ];
      const [width, height] = window.getContentSize();
      return new Promise<string | undefined>(resolve => {
        let choice: string | undefined;
        const menu = Menu.buildFromTemplate(options.map(option => ({
          label: option.label, type: 'radio' as const, checked: option.value === selected,
          click: () => { choice = option.value; },
        })));
        menu.popup({ window, x: Math.max(0, Math.min(width - 1, Math.round(position.x))),
          y: Math.max(0, Math.min(height - 1, Math.round(position.y))), callback: () => resolve(choice) });
      });
    }
    case 'reviewMenu': {
      const kind = text(args[1], 10);
      const selected = text(args[2], 512);
      const position = args[3];
      if (!window || !['source', 'base'].includes(kind) ||
        !Number.isFinite(position?.x) || !Number.isFinite(position?.y)) throw new Error('Invalid review menu');
      const worker = args[0] === undefined ? undefined : runtimes.require(text(args[0], 80));
      return showReviewMenu(kind, selected, position, kind === 'base' && worker
        ? (await repositoryDiff(worker.cwd, undefined, await taskRepositoryGit(worker))).bases : []);
    }
    case 'workflows': {
      const worker = runtimes.require(text(args[0], 80));
      const sessionId = text(args[1], 200);
      if (!sessionId || worker.state?.sessionId !== sessionId || transition || worker.mutating)
        throw new Error('Session is not ready');
      const cwd = worker.cwd;
      const liveRuns = [...runtimes.workers.values()].filter(peer => peer.cwd === cwd && peer.status === 'connected')
        .flatMap(peer => workflowsFromMessages(peer.messages, runtimes.isBusy(peer)))
        .filter(flow => flow.runId && flow.startedAt !== undefined && workflowIsActive(flow.status))
        .map(flow => ({ runId: flow.runId!, startedAt: flow.startedAt! }));
      const result = await readWorkflowCatalog(cwd, dataRoot, liveRuns);
      if (runtimes.workers.get(worker.id) !== worker || worker.state?.sessionId !== sessionId || worker.cwd !== cwd || transition || worker.mutating)
        throw new Error('Session changed');
      return result;
    }
    case 'runtimeTasks': {
      if (surface !== 'main') throw new Error('task:unavailable');
      const sessions = await runtimeTasks.sessions();
      for (const session of sessions) {
        const worker = runtimes.workers.get(session.runtimeId);
        if (worker?.status === 'connected' && worker.state?.sessionId === session.sessionId && !providerApplyFailed)
          session.providerVersion = previousCatalogVersions.get(worker.rpc) ?? projectedVersion ?? appliedProviderVersion;
      }
      return { sessions, provider: providerUpdate(), services: capabilityService.managedTasks() };
    }
    case 'managedTaskAction': {
      if (surface !== 'main' || quitting || quitPending || settingsMutation || updateInstalling || capabilityGate.active
        || args.length !== 2 || typeof args[0] !== 'string' || !/^[0-9a-f-]{36}$/.test(args[0])
        || !['stop', 'restart'].includes(args[1])) throw new Error('task:unavailable');
      try { await capabilityService.managedTaskAction(args[0], args[1], taskCurrent); }
      catch { throw new Error('task:unavailable'); }
      return;
    }
    case 'runtimeTaskAction': {
      if (surface !== 'main') throw new Error('task:unavailable');
      return runtimeTasks.act(args[0], args[1], taskCurrent);
    }
    case 'retryProviderSettings': {
      if (surface !== 'main' || settingsMutation || transition || quitting || quitPending || undoBusy || capabilityGate.active)
        throw new Error('provider:pending');
      if (providerSettingsPending) {
        await applyProviderSettings(undefined, true);
      }
      return snapshot();
    }
    case 'clm': {
      const worker = runtimes.require(text(args[0], 80));
      const rpc = worker.rpc;
      const sessionId = worker.state?.sessionId;
      if (!sessionId || transition || worker.mutating) throw new Error('Session is not ready');
      const result = await rpc.request('get_desktop_clm', { entryId: args[1] === undefined ? undefined : text(args[1], 200) });
      if (runtimes.workers.get(worker.id) !== worker || worker.rpc !== rpc || worker.status !== 'connected'
        || worker.stopping || worker.state?.sessionId !== sessionId) throw new Error('Session changed');
      return clmSnapshot(result, sessionId);
    }
    case 'clmAction': {
      if (providerApplyFailed) throw new Error('provider:failed');
      if (providerSettingsPending && args[2] === 'compact') throw new Error('provider:pending');
      if (transition || sessionNavigation.busy || settingsMutation || undoBusy || quitting || quitPending)
        throw new Error('Wait for account and workspace changes to finish');
      const worker = runtimes.require(text(args[0], 80));
      if (externallyOwned(worker)) throw new Error('Stop the external task before changing context');
      const sessionId = text(args[1], 200), action = text(args[2], 20);
      if (!['on', 'off', 'compact'].includes(action) || worker.state?.sessionId !== sessionId) throw new Error('Invalid CLM action or session changed');
      const rpc = worker.rpc;
      const assertOwner = () => {
        if (runtimes.workers.get(worker.id) !== worker || worker.rpc !== rpc || worker.status !== 'connected'
          || worker.state?.sessionId !== sessionId || worker.remoteAttached || externallyOwned(worker)
          || worker.stopping || worker.providerRecoveryPending) throw new Error('Session changed');
      };
      const assertReady = (owned: number) => {
        assertOwner();
        if (transition || sessionNavigation.busy || settingsMutation || undoBusy || quitting || quitPending || providerApplyFailed
          || runtimes.isBusy(worker) || hasBackgroundWork(worker) || worker.btwActive || worker.queued
          || worker.launch?.goal?.status === 'active' || runtimes.hasNonSnapshotOperations(worker, owned)
          || (action === 'compact' && (providerSettingsPending || worker.pendingModel)))
          throw new Error('Wait for this session to become idle');
      };
      if (worker.mutating) throw new Error('Wait for this session to become idle');
      if (action === 'compact' && worker.pendingModel) throw new Error('Apply the pending model change before organizing context');
      assertReady(0);
      const guidance = args[3] === undefined ? '' : text(args[3], 4000).trim();
      worker.mutating = true;
      worker.operations++;
      try {
        const state = await rpc.request('get_state');
        assertReady(1);
        if (state?.sessionId !== sessionId || state.isStreaming !== false || state.isCompacting !== false || state.pendingMessageCount !== 0)
          throw new Error('Session changed or is running');
        await rpc.request('prompt', { message: action === 'compact' ? `/clm-compact${guidance ? ` ${guidance}` : ''}` : `/clm ${action}` }, 600000);
        assertOwner();
        if (action !== 'compact') {
          const result = await rpc.request('get_desktop_clm');
          assertOwner();
          if (result?.sessionId !== sessionId || result.enabled !== (action === 'on'))
            throw new Error('Working context mode did not change');
          worker.clmOverride = { sessionId, enabled: result.enabled };
        }
        await runtimes.read(worker);
      } finally { worker.mutating = false; worker.operations--; runtimes.publish(); }
      return;
    }
    case 'backgroundAgents':
      return backgroundAgents.read(text(args[0], 80), text(args[1], 200));
    case 'stopBackgroundAgent':
      return backgroundAgents.stop(text(args[0], 80), text(args[1], 200), text(args[2], 40));
    case 'replyBackgroundAgent': {
      if (args[0]?.runtimeId !== runtimes.activeId) throw new Error('Session is not selected');
      const worker = runtimes.require(text(args[0]?.runtimeId, 80));
      if (externallyOwned(worker)) throw new Error('Stop the external task before sending a local reply');
      return runtimes.withBackgroundAction(worker, () => backgroundAgents.reply(args[0]));
    }
    case 'contextMessages': {
      const runtimeId = text(args[0], 80);
      const sessionId = text(args[1], 300);
      const worker = runtimes.require(runtimeId);
      const rpc = worker.rpc;
      const isCurrent = () => runtimeId === selectedRuntime(surface) && !selectedDraft(surface)
        && runtimes.workers.get(runtimeId) === worker && worker.status === 'connected'
        && worker.rpc === rpc && worker.state?.sessionId === sessionId;
      if (!isCurrent()) throw new Error('Session changed');
      const { messages } = await rpc.request('get_messages');
      if (!isCurrent()) throw new Error('Session changed');
      if (!Array.isArray(messages)) throw new Error('Invalid runtime context');
      return messages;
    }
    case 'summary': {
      const worker = runtimes.require(text(args[0], 80));
      const sessionId = worker.state?.sessionId;
      if (!sessionId) throw new Error('Session is not ready');
      const result = await worker.rpc.request('get_desktop_summary');
      let build = {};
      try { build = statusBuild(JSON.parse(await readFile(join(runtimeRoot, 'manifest.json'), 'utf8'))); }
      catch { /* Source and older runtimes may not have a build manifest. */ }
      if (runtimes.workers.get(worker.id) !== worker || worker.state?.sessionId !== sessionId) throw new Error('Session changed');
      const summary = sessionSummary(result, sessionId);
      const sourceFolders = await localSessionSources(worker);
      if (runtimes.workers.get(worker.id) !== worker || worker.state?.sessionId !== sessionId) throw new Error('Session changed');
      summary.status = { ...summary.status, ...build, sourceFolders };
      return summary;
    }
    case 'repositoryStatus':
    case 'repositoryUntrackedChildren':
    case 'repositoryGitDetails':
    case 'repositoryGitGuidance':
    case 'repositoryGitDiff':
    case 'repositoryGitPrepare':
    case 'repositoryGitPreviewDiff':
    case 'repositoryGitApply':
    case 'repositoryGitHistory':
    case 'repositoryGitCommit': {
      const target = await gitTarget(args[0], surface);
      const { cwd, owner, isCurrent } = target;
      if (!await isCurrent()) throw new Error('Git workbench target changed');
      let result: unknown;
      switch (method) {
        case 'repositoryStatus': {
          let pending = repositoryStatusReads.get(cwd);
          if (!pending) {
            pending = repositoryStatusForWorkbench(cwd);
            repositoryStatusReads.set(cwd, pending);
            const captured = pending;
            void pending.finally(() => {
              if (repositoryStatusReads.get(cwd) === captured) repositoryStatusReads.delete(cwd);
            }).catch(() => {});
          }
          result = await pending;
          break;
        }
        case 'repositoryGitGuidance':
          result = await readGitGuidance(cwd);
          break;
        case 'repositoryUntrackedChildren':
          result = await untrackedChildren(cwd, text(args[1], 4096), args[2]);
          break;
        case 'repositoryGitDetails':
          result = await gitWorkbench.details(cwd);
          break;
        case 'repositoryGitDiff':
          result = await gitWorkbench.diff(cwd, args[1], text(args[2], 4096));
          break;
        case 'repositoryGitHistory':
          result = await gitHistory(cwd, args[1]);
          break;
        case 'repositoryGitCommit':
          result = await gitHistoryCommit(cwd, text(args[1], 64),
            args[2] === undefined ? undefined : text(args[2], 64), args[3] === undefined ? undefined : text(args[3], 4096));
          break;
        case 'repositoryGitPrepare': {
          if (!await gitTargetIdle(cwd)) throw new Error('The project is busy. Wait before changing Git state.');
          const approval = await gitWorkbench.prepare(cwd, args[1], () => resolveGitIdentity(args[1].identity, cwd));
          if (!await isCurrent()) throw new Error('Git workbench target changed');
          const now = Date.now();
          for (const [id, entry] of gitApprovalOwners) {
            if (entry.deadline <= now || gitApprovalOwners.size >= 128) gitApprovalOwners.delete(id);
          }
          gitApprovalOwners.set(approval.id, { owner, deadline: now + 5 * 60_000 });
          return approval;
        }
        case 'repositoryGitPreviewDiff':
        case 'repositoryGitApply': {
          const id = text(args[1], 128);
          const approvalOwner = gitApprovalOwners.get(id);
          if (approvalOwner?.owner !== owner || approvalOwner.deadline <= Date.now()) throw new Error('Git preview expired. Review the operation again.');
          if (method === 'repositoryGitPreviewDiff') {
            result = await gitWorkbench.previewDiff(cwd, id, text(args[2], 4096));
            break;
          }
          gitApprovalOwners.delete(id);
          const validate = async () => await isCurrent() && await gitTargetIdle(cwd);
          if (!await validate()) throw new Error('The project changed or is busy. Review the operation again.');
          return gitWorkbench.apply(cwd, id, async approval => {
            if (approval.operation.kind.startsWith('stage-') || approval.operation.kind.startsWith('unstage-')) return true;
            if (!await validate()) return false;
            const zh = preferences.language === 'zh';
            const answer = await dialog.showMessageBox(window, {
              type: 'warning', title: approval.title, message: approval.message,
              detail: approval.detail, buttons: [zh ? '取消' : 'Cancel', zh ? '确认执行' : 'Confirm'],
              defaultId: 0, cancelId: 0, noLink: true,
            });
            return answer.response === 1;
          }, validate);
        }
      }
      if (!await isCurrent()) throw new Error('Git workbench target changed');
      return result;
    }
    case 'saveGitTemplates': {
      if (surface !== 'main') throw new Error('Git settings are available in the main window');
      const path = args[0] === null ? null : text(args[0], 4096);
      const templates = parseGitTemplates(args[1]);
      const operation = gitTemplateWrites.catch(() => {}).then(async () => {
        if (path !== null && !preferences.workspaces.includes(path)) throw new Error('Project is no longer registered');
        const previous = preferences.git;
        const next = normalizeGitPreferences(previous);
        if (path === null) next.defaults = templates;
        else if (Object.keys(templates).length) next.projects[pathKey(path)] = templates;
        else delete next.projects[pathKey(path)];
        preferences.git = next;
        try { await savePreferences(); }
        catch (error) {
          preferences.git = previous;
          throw error;
        }
        emit({ type: 'desktop_preferences', preferences });
        return preferences;
      });
      gitTemplateWrites = operation;
      return operation;
    }
    case 'repositoryDiff': {
      const worker = runtimes.require(text(args[0], 80));
      const git = await taskRepositoryGit(worker);
      const base = args[1] === undefined ? undefined : text(args[1], 512);
      return repositoryDiff(worker.cwd, base ?? (git ? 'HEAD' : undefined), git);
    }
    case 'repositoryFileDiff': {
      const worker = runtimes.require(text(args[0], 80));
      return repositoryFileDiff(worker.cwd, text(args[1], 512), text(args[2], 4096), await taskRepositoryGit(worker));
    }
    case 'turnUndo': {
      if (transition || undoBusy) throw new Error('Workspace operation in progress');
      const worker = runtimes.require(text(args[0], 80));
      if (!Array.isArray(args[1]) || !args[1].length || args[1].length > 100 ||
        args[1].some((id: unknown) => typeof id !== 'string' || id.length > 200)) throw new Error('Invalid edit identifiers');
      const action = args[2];
      if (!['status', 'prepare', 'undo'].includes(action)) throw new Error('Invalid undo action');
      await undoCaptures.get(worker.id);
      const entry = conversationEntries(worker.messages).find(entry => entry.type === 'response' &&
        JSON.stringify(turnChanges(entry.items, process.platform).files.flatMap(file => file.edits.map(edit => edit.id))) === JSON.stringify(args[1]));
      if (entry?.type !== 'response' || !worker.state?.sessionId) throw new Error('Turn not found');
      const sessionId = worker.state.sessionId;
      if (action === 'status') return undoStore.status(sessionId, worker.cwd, entry.items);
      if (action === 'prepare') return undoStore.prepare(sessionId, worker.cwd, entry.items);
      const token = text(args[3], 80);
      undoBusy = true;
      const lockedPeers: import('./session-runtimes').SessionRuntime[] = [];
      try {
        // Prevent Desktop workers sharing this directory from racing the write.
        for (const peer of runtimes.workers.values()) {
          if (!(await samePath(peer.cwd, worker.cwd))) continue;
          if (peer.mutating || runtimes.isBusy(peer) || externallyOwned(peer)) throw new Error('Stop tasks using this workspace before undo');
          peer.mutating = true;
          lockedPeers.push(peer);
          await runtimes.assertIdle(peer);
        }
        const result = await undoStore.undo(sessionId, worker.cwd, entry.items, token);
        emit({ type: 'desktop_undo_ready', runtimeId: worker.id });
        return result;
      } finally { for (const peer of lockedPeers) peer.mutating = false; undoBusy = false; }
    }
    case 'quitRespond': {
      if (args[1] === true) quitReview.refresh({ ...quitReasons(runtimes, transition), coldSubmissions: coldSubmissions.count });
      quitReview.respond(args[0], args[1]);
      return;
    }
    case 'windowControl': {
      const target = originWindow();
      switch (args[0]) {
        case 'state': break;
        case 'minimize': target.minimize(); break;
        case 'toggleMaximize': target.isMaximized() ? target.unmaximize() : target.maximize(); break;
        case 'close': target.close(); break;
        case 'quit': if (surface === 'mini') throw new Error('Return to the main window to quit'); app.quit(); break;
        default: throw new Error('Unsupported window action');
      }
      return { maximized: target.isMaximized(), fullscreen: target.isFullScreen(), focused: target.isFocused() };
    }
    case 'snapshot': {
      await startup;
      if (!startupError && !startupWorkspaceIssue) await maintainUpdateCache();
      if (startupError) { emit({ type: 'desktop_error', message: startupError }); startupError = undefined; }
      return viewSnapshot();
    }
    case 'finishFirstRun': {
      await startup;
      if (args[0] !== 'completed' && args[0] !== 'skipped') throw new Error('Invalid first-run outcome');
      if (args[0] === 'completed' && (!sessionDraft?.model || !sessionDraft.models?.some(
        model => model.id === sessionDraft!.model!.id && model.provider === sessionDraft!.model!.provider)))
        throw new Error('Choose an available model before completing setup');
      await firstRun.finish(args[0]);
      return snapshot();
    }
    case 'sessions': return listSessions();
    case 'newIndependentSession': await startup; return newIndependentSession(surface);
    case 'openSessionFolder': {
      const worker = runtimes.workers.get(selectedRuntime(surface) ?? '');
      if (worker?.state?.sessionId && !selectedDraft(surface) && isTaskWorktreePath(worker.cwd))
        return handle('openTaskWorkspaceFolder', [worker.state.sessionId], surface);
      const draft = selectedDraft(surface);
      const linked = draft?.workspaceTarget?.kind === 'existing' ? draft.workspaceTarget : undefined;
      if (linked && draft?.workspace) await taskWorkspaces.verifyChoice(primaryWorkspace(draft.workspace), linked);
      const directory = linked?.path ?? (draft ? (draft.workspace && primaryWorkspace(draft.workspace)) : worker?.cwd);
      if (!directory) throw new Error('No active working directory');
      const error = await shell.openPath(directory);
      if (error) throw new Error(error);
      return null;
    }
    case 'projectTaskWorktrees': {
      if (surface !== 'main' || args.length !== 1 || !taskCurrent()) throw new Error('task:unavailable');
      await startup;
      if (!taskCurrent()) throw new Error('task:unavailable');
      const entries = await projectTaskWorktrees(registeredTaskWorktreeProject(text(args[0], 2048)));
      if (!taskCurrent()) throw new Error('task:unavailable');
      return entries;
    }
    case 'openProjectTaskWorktreeFolder': {
      if (surface !== 'main' || args.length !== 2 || !taskCurrent()) throw new Error('task:unavailable');
      await startup;
      if (!taskCurrent()) throw new Error('task:unavailable');
      const project = registeredTaskWorktreeProject(text(args[0], 2048));
      const task = await taskWorkspaces.find(text(args[1], 300));
      if (!task || pathKey(task.project) !== pathKey(project)) throw new Error('Task worktree does not belong to this project');
      await taskWorkspaces.verify(task);
      registeredTaskWorktreeProject(project);
      if (!taskCurrent()) throw new Error('task:unavailable');
      const error = await shell.openPath(task.path);
      if (error) throw new Error(error);
      return;
    }
    case 'openTaskWorkspaceFolder': {
      const id = text(args[0], 300);
      const worker = runtimes.require(selectedRuntime(surface));
      const current = () => surface === 'main' && !selectedDraft(surface) && !transition
        && selectedRuntime(surface) === worker.id && worker.state?.sessionId === id;
      if (!current()) throw new Error('Task session changed');
      const task = await verifyTaskSession(id, worker.cwd);
      if (!task || !current()) throw new Error('Task worktree is unavailable');
      const error = await shell.openPath(task.path);
      if (error) throw new Error(error);
      return;
    }
    case 'openWorkspaceFolder': {
      const target = text(args[0], 2048);
      const project = registeredWorkspace(preferences, target);
      if (!project) throw new Error('Unknown workspace');
      const directory = primaryWorkspace(project);
      const canonical = await workspaceDirectory(directory);
      if (preferences.workspaceSourceFolders?.[pathKey(project)] && pathKey(directory) !== pathKey(canonical))
        throw new WorkspaceDirectoryError(directory, preferences.language);
      const error = await shell.openPath(canonical);
      if (error) throw new Error(error);
      return null;
    }
    case 'removeWorkspace': {
      if (transition || deletingArchived || sessionNavigation.busy || miniNavigation.busy) throw new Error('Workspace operation in progress');
      const path = text(args[0], 2048);
      const primary = primaryWorkspace(path);
      if (cronWakeLaunches.hasWorkspace(path) || primary !== path && cronWakeLaunches.hasWorkspace(primary)
        || cachedSessions().some(session => session.workspacePath && pathKey(session.workspacePath) === pathKey(path)
          && cronWakeLaunches.has(session.id)))
        throw new Error('This project is preparing a scheduled task; try again shortly');
      transition = true;
      try {
        await workerHost.retireProject([path, primary]);
        await editWorkspaceMembership(() => retireHookWorkspace(primary, current => removeWorkspace(current, path)));
        if (startupWorkspaceIssue && pathKey(startupWorkspaceIssue) === pathKey(primary)) startupWorkspaceIssue = undefined;
        startupError = undefined;
      } finally { transition = false; }
      if (sessionDraft?.workspace && pathKey(sessionDraft.workspace) === pathKey(path)) await beginSession();
      return snapshot();
    }
    case 'relocateWorkspace': {
      if (transition || deletingArchived || sessionNavigation.busy || miniNavigation.busy) throw new Error('Workspace operation in progress');
      const path = registeredWorkspace(preferences, text(args[0], 2048));
      if (!path) throw new Error('Unknown workspace');
      const primary = primaryWorkspace(path);
      if (cronWakeLaunches.hasWorkspace(primary)) throw new Error('This project is preparing a scheduled task; try again shortly');
      if (miniView.worker && pathKey(miniView.worker.cwd) === pathKey(primary) && miniView.runtimeId !== runtimes.activeId
        || miniView.draft?.workspace && pathKey(miniView.draft.workspace) === pathKey(path) && miniView.draft !== sessionDraft)
        throw new Error(preferences.language === 'zh' ? '请先将该项目的小窗会话返回主窗口，再重新定位项目' : 'Return this project’s MiniChat conversation to main before relocating it');
      const peers = () => [...runtimes.workers.values()].filter(worker => pathKey(worker.cwd) === pathKey(primary)
        && workerProject(worker) && pathKey(workerProject(worker)!) === pathKey(path));
      const assertRelocationIdle = async () => {
        for (const worker of peers()) {
          if (externallyOwned(worker)) throw new Error('Stop external tasks before relocating this project');
          if (worker.operations || worker.mutating || worker.submissions || worker.stopping) throw new Error('Session operation in progress');
          await runtimes.assertIdle(worker, { stopHost: true, recheckChangedCommandState: true });
        }
      };
      transition = true;
      try {
        await assertRelocationIdle();
        const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
        if (result.canceled) return null;
        const destination = await workspaceDirectory(result.filePaths[0]);
        const nextProject = pathKey(primary) === pathKey(path) ? destination : path;
        const affected = peers();
        const sessions = await listSessions();
        const active = affected.find(worker => worker.id === runtimes.activeId);
        const activeFile = active?.state?.sessionFile;
        const draftSelected = sessionDraft?.workspace && pathKey(sessionDraft.workspace) === pathKey(path);
        const recoverStartup = !sessionDraft && !runtimes.active && preferences.workspace &&
          pathKey(preferences.workspace) === pathKey(path);
        await assertRelocationIdle();
        await workerHost.retireProject([path, primary]);
        await editWorkspaceMembership(async () => {
          const update = (current: Preferences) => relocateWorkspace(current, path, destination, sessions);
          const commit = () => retireHookWorkspace(primary, update, destination, nextProject);
          if (!residentPatch || pathKey(primary) === pathKey(destination)) return commit();
          if (moveRecoveryBlocked) throw new Error('attachment-recovery');
          const redirects = update(preferences).workspaceSessionRedirects;
          // Authorize the old scope from the registered primary, never from a
          // transcript or the directory picked as the replacement.
          const moves = sessions.filter(s => s.path && pathKey(s.cwd) === pathKey(primary)
            && redirects?.[s.id] === destination && (s.messageCount !== 0 || existsSync(s.path))).map(s => {
            assertCronOwnerNotOpening(s.id);
            runtimes.assertSessionReleased(s.id, s.path);
            if (openingSessions.has(s.id)) throw new Error('Session is opening');
            return { file: s.path, sessionId: s.id, cwd: primary, destination };
          });
          await assertRelocationIdle();
          const locked = peers();
          for (const worker of locked) worker.mutating = true;
          try {
            const finish = await prepareSessionMove(dataRoot, moves,
              input => admin.request('stage_session_move', { ...input, relocation: true }, 60000));
            try { await commit(); }
            finally {
              if (finish) {
                const committed = moves.every(move => preferences.workspaceSessionRedirects?.[move.sessionId] === destination);
                try { await finish(committed); }
                catch { throw new Error('attachment-recovery'); }
              }
            }
          } catch (error) {
            if (error instanceof Error && error.message === 'attachment-recovery') moveRecoveryBlocked = true;
            throw error;
          } finally {
            for (const worker of locked) worker.mutating = false;
          }
        });
        for (const worker of new Set([...affected, ...peers()])) await runtimes.remove(worker);
        if (sessionDraft?.workspace && pathKey(sessionDraft.workspace) === pathKey(path)) {
          sessionDraft.workspace = nextProject;
          sessionDraft.isolatedTask = undefined;
          sessionDraft.workspaceTarget = undefined;
          sessionDraft.targetProject = undefined;
          sessionDraft.taskCandidate = undefined;
        }
        startupError = undefined;
        if (startupWorkspaceIssue && pathKey(startupWorkspaceIssue) === pathKey(primary)) startupWorkspaceIssue = undefined;
        if (draftSelected || active || recoverStartup) {
          transition = false;
          if (draftSelected || recoverStartup) {
            await listSessions();
            return await beginSession(nextProject);
          }
          return await connect(destination, activeFile, false, false, surface, undefined, nextProject);
        }
        return await snapshot();
      } finally { transition = false; }
    }
    case 'chooseWorkspace': {
      const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
      if (result.canceled) return null;
      const canonical = await workspaceDirectory(result.filePaths[0]);
      const project = await projectForDirectory(canonical);
      return connect(project ? primaryWorkspace(project) : canonical, undefined, true, false, surface, undefined, project);
    }
    case 'workspace': {
      const cwd = text(args[0]);
      const project = await projectForDirectory(cwd);
      if (!project) throw new Error('Unknown workspace');
      return connect(primaryWorkspace(project), undefined, true, false, surface, undefined, project);
    }
    case 'restart': {
      const worker = runtimes.active;
      if (args[0] !== undefined && args[0] !== worker?.id) throw new Error('capability:restart-state-changed');
      if (!worker) return null;
      if (restartPending) throw new Error('Session operation in progress');
      const owner = window, senderId = owner.webContents.id, generation = rendererGenerations.get(senderId);
      const presentation = presentationRevisions.main;
      const target = runtimeUpdateTarget(worker);
      const { cwd, revision } = worker, sessionFile = worker.state?.sessionFile;
      const wasRemote = Boolean(worker.remoteAttached);
      let approval: RuntimeRestartApproval | undefined;
      const validate = (remotePaused = false, locked = false) => {
        if (window !== owner || owner.isDestroyed() || rendererGenerations.get(senderId) !== generation
          || presentationRevisions.main !== presentation || runtimes.active !== worker || !runtimes.isUpdateTargetCurrent(target)
          || worker.state?.sessionFile !== sessionFile || worker.cwd !== cwd
          || Boolean(worker.remoteAttached) !== (wasRemote && !remotePaused)
          || (approval && worker.revision !== approval.revision)) throw new Error('capability:restart-state-changed');
        if (!locked && transition) throw new Error('Workspace operation in progress');
        if (settingsMutation || undoBusy || deletingArchived || miniNavigation.busy || updateInstalling || quitting || quitPending
          || worker.mutating || runtimes.hasNonSnapshotOperations(worker) || worker.stopping || worker.cronGated)
          throw new Error('Session operation in progress');
        if (target.sessionId) assertCronOwnerNotOpening(target.sessionId);
        if (externallyOwned(worker)) throw new Error('Stop the external task before restarting');
        if (worker.runActive || runtimes.isBusy(worker)) throw new Error('Stop this session task first');
      };
      restartPending = true;
      try {
        validate();
        const task = target.sessionId ? await verifyTaskSession(target.sessionId, cwd, true) : undefined;
        if (task && (!sessionFile || !existsSync(sessionFile))) throw new Error('Send a message to save this task before restarting');
        if (target.sessionId && (!sessionFile || !existsSync(sessionFile)) && !projectMemory.canReuse(target.sessionId))
          throw new Error(preferences.language === 'zh' ? '请先发送消息保存此会话，以便重启后保留记忆设置。'
            : 'Send a message to save this conversation and its memory settings before restarting.');
        validate();
        try {
          await runtimes.assertIdle(worker, { stopHost: true, previewRemotePause: wasRemote,
            verifyState: wasRemote || worker.status === 'connected', stateTimeout: 5000 });
        } catch (error) {
          if (!(error instanceof BackgroundCommandsRunningError)) {
            if (error instanceof BackgroundCommandStateError
              || error instanceof Error && error.message === 'capability:runtime-state-unknown')
              throw new Error('capability:restart-state-unknown');
            throw error;
          }
          approval = { ...target, revision, count: error.count };
          validate();
          runtimes.assertUpdateRestorable(worker);
          if (wasRemote && remote.maintenanceBlocker(worker)) throw new Error('capability:remote-maintenance-unavailable');
          const zh = preferences.language === 'zh';
          const detail = zh
            ? `将停止此会话的 ${error.count} 个后台命令，再重启运行时。聊天记录和草稿会保留。这些命令不会自动恢复。`
            : `${error.count === 1 ? 'One background command' : `${error.count} background commands`} in this session will stop and won't resume automatically. Chat history and drafts are kept.`;
          const remoteDetail = zh
            ? '远程回传将暂时暂停。暂停期间不接收此会话的远程消息，重启后会尝试恢复回传。'
            : 'Remote forwarding will pause. No remote messages are accepted for this session until forwarding resumes.';
          const answer = await dialog.showMessageBox(owner, {
            type: 'warning', title: zh ? '重启运行时' : 'Restart runtime',
            message: zh ? '此会话还有后台命令在运行' : 'Background commands are still running',
            detail: wasRemote ? `${detail}\n\n${remoteDetail}` : detail,
            buttons: zh ? ['取消', '停止后台命令并重启'] : ['Cancel', 'Stop commands and restart'],
            defaultId: 0, cancelId: 0, noLink: true,
          });
          if (answer.response !== 1) return null;
        }
        validate();
        transition = true;
        let project: string | undefined;
        let savedFile: string | undefined;
        try {
          if (task && target.sessionId) await verifyTaskSession(target.sessionId, cwd, true);
          if (approval) {
            await workspaceDirectory(cwd);
            await runtimes.assertConfirmedRestartIdle(approval, wasRemote);
          } else await runtimes.assertIdle(worker, { stopHost: true, previewRemotePause: wasRemote,
            verifyState: wasRemote || worker.status === 'connected', stateTimeout: 5000 });
          validate(false, true);
          if (approval || wasRemote) runtimes.assertUpdateRestorable(worker);
          if (wasRemote) {
            const handoff = remote.pauseForMaintenance(worker);
            let restored = false, remoteRestored = false;
            try {
              await handoff.ready;
              const validatePaused = () => { validate(true, true); runtimes.assertUpdateRestorable(worker); };
              validatePaused();
              await runtimes.refresh(worker, nodePath, join(runtimeRoot, 'step/dist/bundle/step.js'), {
                ...sessionEnvironment(worker.cwd, workerProject(worker)), ...(target.sessionId && preferences.workspaceSessionRedirects?.[target.sessionId] ? movedSessionEnvironment() : {}),
              }, { manualRestart: { approval, validate: validatePaused } });
              restored = true;
            } finally {
              remoteRestored = await handoff.finish(restored || runtimes.isUpdateTargetCurrent(target) ? worker : undefined);
            }
            return { ...await snapshot(worker), ...(remoteRestored ? {} : { restartRemoteNotRestored: true }) };
          }
          savedFile = sessionFile && existsSync(sessionFile) ? sessionFile : undefined;
          if (!savedFile && (approval || task || target.sessionId && !projectMemory.canReuse(target.sessionId)))
            throw new Error('capability:runtime-history-unavailable');
          project = task ? sessionProject(preferences, target.sessionId, task.project) : workerProject(worker);
          await runtimes.remove(worker);
        } finally { transition = false; }
        const result = await connect(cwd, savedFile, false,
          Boolean(target.sessionId && preferences.workspaceSessionRedirects?.[target.sessionId]),
          surface, task ? target.sessionId : undefined, project ?? null, target.sessionId);
        if (approval && result.state?.sessionId !== target.sessionId) throw new Error('capability:restart-session-unconfirmed');
        return result;
      } finally { restartPending = false; }
    }
    case 'moveSessionToProject': {
      if (moveRecoveryBlocked) throw new Error('attachment-recovery');
      if (transition || deletingArchived || sessionNavigation.busy || quitting || quitPending)
        throw new Error('Wait for the current workspace operation to finish');
      const id = text(args[0], 200), destination = registeredWorkspace(preferences, text(args[1], 4096));
      assertCronOwnerNotOpening(id);
      if (openingSessions.has(id) || miniNavigation.pending(id)) throw new Error('Session is opening');
      if (isChildSession(id)) throw new Error('Child sessions belong to their parent task');
      if (!destination) throw new Error('Unknown destination project');
      transition = true;
      const sources = [...runtimes.workers.values()].filter(worker => worker.state?.sessionId === id);
      let finishMove: Awaited<ReturnType<typeof prepareSessionMove>>;
      let prepared: typeof runtimes.active;
      let committed = false;
      let locked = false;
      try {
        if (await taskWorkspaces.find(id)) throw new Error(preferences.language === 'zh' ? '独立任务的工作区不能移动。' : 'An isolated task keeps its original worktree.');
        if (preferences.archivedSessionIds?.includes(id)) throw new Error('Restore this conversation before moving it');
        for (const worker of sources) {
          if (externallyOwned(worker)) throw new Error('Stop the external task before moving its session');
          if (worker.operations || worker.mutating || worker.submissions || worker.stopping || worker.pendingModel)
            throw new Error('Session operation in progress');
        }
        for (const worker of sources) worker.mutating = true;
        locked = true;
        for (const worker of sources) {
          if (worker.cron?.status === 'unavailable') throw new Error('MOVE_CRON_UNAVAILABLE');
          if (hasScheduledCron(worker.cron))
            throw new Error(`MOVE_CRON_HOST: ${worker.cron?.jobs.filter(job => pendingCronJob(job)).map(job => job.id).join(', ') || 'unavailable'}`);
          await runtimes.assertBackgroundIdle(worker, { allowDisconnected: true });
          await runtimes.assertBackgroundCommandsMayStop(worker);
        }
        const target = (await listSessions()).find(session => session.id === id);
        if (!target?.path) throw new Error('Save this conversation before moving it');
        const primary = primaryWorkspace(destination);
        const canonical = await workspaceDirectory(primary);
        if (pathKey(primary) !== pathKey(canonical)) throw new WorkspaceDirectoryError(primary, preferences.language);
        if (target.workspacePath && pathKey(target.workspacePath) === pathKey(destination)
          && (preferences.workspaceSessionWorktrees?.[id] || pathKey(target.cwd) === pathKey(canonical)))
          throw new Error('Conversation is already in this project');
        const associated: string[] = [];
        try {
          for (const cwd of new Set([target.cwd, canonical])) {
            const saved = await savedCronJobs(cwd);
            if (saved.incomplete) throw new Error('Cron storage is unavailable');
            if (sessionOwnedCron && !saved.trusted) {
              // A known store in an untrusted project is not proof of no ownership.
              await stat(join(cwd, '.stepcode', 'cron', 'tasks.json')).then(
                () => { throw new Error('Cron storage is untrusted'); },
                error => { if (error.code !== 'ENOENT') throw error; });
            }
            for (const job of cronJobs(saved.jobs, sessionOwnedCron, sessionOwnedCron ? 500 : 50)) {
              if (sessionOwnedCron ? job.sessionId === id && !['completed', 'missed', 'expired'].includes(cronScheduling(job) ?? '')
                : (await cronBindings.get(cwd, job))?.sessionId === id) associated.push(job.id);
            }
          }
        } catch {
          throw new Error('MOVE_CRON_UNAVAILABLE');
        }
        if (associated.length) throw new Error(`MOVE_CRON_ASSOCIATED: ${associated.join(', ')}`);
        const runtimeManifest = JSON.parse(await readFile(join(runtimeRoot, 'manifest.json'), 'utf8'));
        if (!sessionOwnedCron && !runtimeManifest.patches?.includes('desktop-session-cron-scope'))
          throw new Error('MOVE_CRON_UNAVAILABLE: runtime');
        const path = await managedSessionFile(join(dataRoot, 'sessions'), target.path);
        const source = sources[0];
        const wasActive = sources.some(worker => worker.id === runtimes.activeId) && !sessionDraft;
        // Validate a new cwd-bound transport before changing the durable association.
        // Permissions and project trust from the source are not carried into it.
        await capabilityService.recover();
        if (residentPatch) {
          finishMove = await prepareSessionMove(dataRoot, { file: path, sessionId: id, cwd: target.cwd, destination: canonical },
            input => admin.request('stage_session_move', input, 60000));
        }
        prepared = await runtimes.prepareSaved(nodePath, join(runtimeRoot, 'step/dist/bundle/step.js'), canonical,
          { ...sessionEnvironment(canonical, destination), ...movedSessionEnvironment(), DESKTOP_DEFER_MODEL_READY: '1' }, { id, path });
        prepared.mutating = true;
        if (prepared.state?.sessionId !== id || prepared.permissionPreset !== 'ask')
          throw new Error('Could not verify the destination conversation and approval policy');
        // A startup notification can race the first read of this unpublished host.
        await runtimes.assertBackgroundIdle(prepared, { recheckChangedCommandState: true });
        pluginHosts.invalidate(prepared);
        await restoreSelectedModel(prepared, source?.state?.model, preferences.language);
        if (source?.state?.thinkingLevel) {
          const { levels } = await prepared.rpc.request('get_available_thinking_levels');
          if (levels?.includes(source.state.thinkingLevel))
            await prepared.rpc.request('set_thinking_level', { level: source.state.thinkingLevel });
        }
        await runtimes.read(prepared);
        await runtimes.modelReady(prepared);
        for (const worker of sources) await runtimes.assertBackgroundCommandsMayStop(worker);
        const previous = preferences;
        preferences = moveSessionToWorkspace(preferences, target, destination);
        if (wasActive) preferences.workspace = destination;
        try { await savePreferences(); } catch (error) { preferences = previous; throw error; }
        committed = true;
        if (wasActive) selectRuntime('main', prepared);
        for (const worker of sources) await runtimes.remove(worker);
        if (sources.some(worker => worker.id === miniView.runtimeId)) replaceMiniRuntime(prepared);
        startupError = undefined;
        emit({ type: 'desktop_sessions_changed' });
        return await snapshot();
      } finally {
        try {
          if (prepared) {
            prepared.mutating = false;
            if (!committed) await runtimes.remove(prepared);
            else if (prepared.startup) void pluginHosts.attach(prepared).catch(() => {});
            else await pluginHosts.attach(prepared);
          }
        } finally {
          try { await finishMove?.(committed); }
          catch {
            moveRecoveryBlocked = true;
            if (!committed) throw new Error('attachment-recovery');
          }
          finally {
            if (locked) for (const worker of sources) worker.mutating = false;
            transition = false;
          }
        }
      }
    }
    case 'sessionReading':
    case 'cancelSessionReading': {
      const owner = readingOwner();
      const revision = method === 'sessionReading' ? args[1] : args[0];
      if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0)) throw new Error('Invalid reading revision');
      if (method === 'cancelSessionReading') {
        cancelHistoryReading(owner, revision);
        if (readingSelections.get(owner)?.revision === revision) readingSelections.delete(owner);
        return;
      }
      const value = await sessionReading(text(args[0], 300), owner, revision);
      return revision === undefined && value && 'unavailable' in value ? null : value;
    }
    case 'navigateSession': {
      if (deletingArchived || transition && !sessionNavigation.busy) throw new Error('Workspace operation in progress');
      const id = text(args[0], 300);
      if (isChildSession(id)) throw new Error('Child sessions belong to their parent task');
      if (args[1] !== undefined && (!Number.isSafeInteger(args[1]) || args[1] < 0)) throw new Error('Invalid reading revision');
      readingSelections.set(readingOwner(), { sessionId: id, revision: args[1] });
      return (surface === 'mini' ? miniNavigation : sessionNavigation).select(id);
    }
    case 'renameSession': {
      if (transition || sessionNavigation.busy || miniNavigation.busy || settingsMutation
        || deletingArchived || undoBusy || quitting || quitPending || updateInstalling)
        throw new Error('Wait for the current Desktop operation to finish');
      const id = text(args[0], 200);
      const name = text(args[1], 200).replace(/[\r\n]+/g, ' ').trim();
      if (!name || !id || isChildSession(id)) throw new Error('Invalid session name or identity');
      runtimes.assertSessionReleased(id);
      const worker = [...runtimes.workers.values()].find(value => value.state?.sessionId === id);
      if (worker) {
        if (worker.status !== 'connected' || worker.mutating || worker.stopping) throw new Error('Session operation in progress');
        sessionTitles.cancel(worker);
        await saveLiveSessionName(worker, name);
        return;
      } else {
        // Do not allow a runtime to open this history while the admin owns its writer.
        transition = true;
        try {
          const target = (await listSessions()).find(session => session.id === id);
          if (!target?.path || [...runtimes.workers.values()].some(value => value.state?.sessionId === id))
            throw new Error('Conversation is unavailable or opening');
          const sessionPath = await managedSessionFile(join(dataRoot, 'sessions'), target.path);
          runtimes.assertSessionReleased(id, sessionPath);
          const result = await admin.request('rename_session', { sessionPath, sessionId: id, name });
          if (result.name !== name) throw new Error('Could not verify the saved session name');
          sessionCatalog = sessionCatalog.map(session => session.id === id ? { ...session, name } : session);
        } finally { transition = false; }
      }
      emit({ type: 'desktop_sessions_changed' });
      return;
    }
    case 'switchSession': {
      if (transition || deletingArchived) throw new Error('Workspace operation in progress');
      const id = text(args[0], 300);
      if (isChildSession(id)) throw new Error('Child sessions belong to their parent task');
      assertCronOwnerNotOpening(id);
      if (openingSessions.has(id) || miniNavigation.pending(id)) throw new Error('Session is opening');
      const resident = [...runtimes.workers.values()].find(worker => !worker.mobileProposal && worker.state?.sessionId === id);
      if (resident) {
        const task = await verifyTaskSession(id, resident.cwd, true);
        selectRuntime(surface, resident);
        preferences.workspace = (task ? sessionProject(preferences, id, task.project) : workerProject(resident)) ?? resident.cwd;
        void savePreferences().catch(() => emit({ type: 'desktop_error', message: 'Could not save the selected workspace' }));
        return snapshot(resident, false);
      }
      const target = (await listSessions()).find(s => s.id === id);
      assertCronOwnerNotOpening(id);
      if (!target) throw new Error('Unknown session');
      if (!target.path) throw new Error('This empty session runtime is unavailable');
      const task = await verifyTaskSession(id, target.cwd, true);
      if (openingSessions.has(id) || miniNavigation.pending(id)) throw new Error('Session is opening');
      return connect(target.cwd, target.path, false, Boolean(preferences.workspaceSessionRedirects?.[target.id]), surface,
        task ? id : undefined, target.workspacePath ?? null, id);
    }
    case 'cloneSession': {
      if (transition || deletingArchived) throw new Error('Workspace operation in progress');
      const sessionId = text(args[0], 200);
      transition = true;
      let source: typeof runtimes.active;
      let sourceLocked = false;
      let copyPath: string | undefined;
      let copyOpened = false;
      try {
        const target = (await listSessions()).find(session => session.id === sessionId);
        if (!target?.path || !target.messageCount) throw new Error('Only saved, nonempty sessions can be branched');
        if (isTaskWorktreePath(target.cwd)) throw new Error('Create a new task from the project to get a separate worktree');
        runtimes.assertSessionReleased(sessionId, target.path);
        source = [...runtimes.workers.values()].find(worker => worker.state?.sessionId === sessionId);
        if (source && externallyOwned(source)) throw new Error('Stop the external task before copying its session');
        if (source) {
          if (source.mutating || source.operations) throw new Error('Session operation in progress');
          source.mutating = true;
          sourceLocked = true;
          await runtimes.assertIdle(source);
          await runtimes.read(source);
        }
        const path = await managedSessionFile(join(dataRoot, 'sessions'), target.path);
        const stem = `${(source?.state?.sessionName || target.name || target.firstMessage || (preferences.language === 'zh' ? '新会话' : 'New session')).slice(0, 180)} · ${preferences.language === 'zh' ? '分支' : 'branch'}`;
        const names = new Set(cachedSessions().map(session => session.name));
        let name = stem;
        for (let number = 2; names.has(name); number++) name = `${stem} ${number}`;
        const cwd = source?.cwd ?? await realpath(target.cwd);
        runtimes.assertSessionReleased(sessionId, path);
        const copy = await admin.request('copy_session', { sessionPath: path, cwd });
        copyPath = await managedSessionFile(join(dataRoot, 'sessions'), copy.path);
        if (!copy.id || copy.id === target.id || source?.leafId && copy.sourceLeafId !== source.leafId) throw new Error('Session history changed; try again');
        await capabilityService.recover();
        const worker = await runtimes.open(nodePath, join(runtimeRoot, 'step/dist/bundle/step.js'), cwd, sessionEnvironment(cwd, target.workspacePath),
          copyPath, { kind: 'open-copy', sessionId: copy.id, permissionPreset: source?.permissionPreset, name });
        copyOpened = true;
        await modelSelections.copyHistory(sessionId, worker.state!.sessionId!);
        // A startup event can invalidate the UI snapshot; copy from authoritative history.
        const copiedHistory = await worker.rpc.request('get_messages');
        await workflowBindings.copyHistory(sessionId, worker.state!.sessionId!, copiedHistory.messages);
        await runtimes.read(worker);
        assignSessionProject(worker.state?.sessionId, target.workspacePath ?? null, cwd);
        preferences.workspace = target.workspacePath ?? worker.cwd;
        await savePreferences();
        return await snapshot(worker);
      } catch (error) {
        if (copyPath && !copyOpened && !runtimes.hasSessionRetirement(undefined, copyPath))
          await deleteManagedSessionFile(join(dataRoot, 'sessions'), copyPath);
        throw error;
      } finally { if (source && sourceLocked) source.mutating = false; transition = false; }
    }
    case 'branchSession': {
      const kind = text(args[0], 20);
      if (kind !== 'clone' && kind !== 'fork') throw new Error('Unsupported branch operation');
      if (transition) throw new Error('Workspace operation in progress');
      const source = runtimes.require(text(args[2], 80));
      if (isTaskWorktreePath(source.cwd)) throw new Error('Create a new task from the project to get a separate worktree');
      if (externalTasks.retains(source)) throw new Error('Stop the external task before branching');
      if (source.id !== selectedRuntime(surface) || source.mutating || source.operations) throw new Error('Session operation in progress');
      const entryId = text(args[1], 80);
      transition = true; source.mutating = true;
      let copyPath: string | undefined;
      let copyOpened = false;
      try {
        await runtimes.assertIdle(source);
        await runtimes.read(source);
        const selected = source.messages.find(message => message.entryId === entryId);
        if (!selected || selected.role !== (kind === 'fork' ? 'user' : 'assistant')) throw new Error('This message is no longer a branch point');
        if (kind === 'clone' && source.messages.at(-1)?.entryId !== entryId) throw new Error('Only the latest reply can be branched');
        const sessionPath = source.state?.sessionFile, sessionId = source.state?.sessionId, leafId = source.leafId;
        if (!sessionPath || !sessionId || !existsSync(sessionPath) || !leafId) throw new Error('Wait for this session to be saved before branching');
        const stem = `${(source.state?.sessionName || firstUserText(source.messages) || (preferences.language === 'zh' ? '新会话' : 'New session')).slice(0, 180)} · ${preferences.language === 'zh' ? '分支' : 'branch'}`;
        const names = new Set(cachedSessions().map(session => session.name));
        let name = stem;
        for (let number = 2; names.has(name); number++) name = `${stem} ${number}`;
        await capabilityService.recover();
        const branch = { kind, entryId, leafId, permissionPreset: source.permissionPreset, name } as const;
        const sourceRpc = source.rpc;
        const sessionRoot = join(dataRoot, 'sessions');
        const copySource = sourceRpc.isResident ? await managedSessionFile(sessionRoot, sessionPath) : undefined;
        const copy = copySource ? await admin.request('copy_selected_session', {
          sessionPath: copySource, sessionId, cwd: source.cwd, kind, entryId, leafId,
        }) : null;
        if (copy) {
          if (!copy.id || copy.id === sessionId) throw new Error('Runtime did not create a new session');
          const written = await managedSessionFile(sessionRoot, copy.path);
          if (pathKey(written) === pathKey(copySource!)) throw new Error('Runtime did not create a new session file');
          copyPath = written;
        }
        if (source.rpc !== sourceRpc || source.status !== 'connected') throw new Error('Source runtime stopped during branching');
        const worker = await (surface === 'mini' ? runtimes.prepare.bind(runtimes) : runtimes.open.bind(runtimes))(nodePath, join(runtimeRoot, 'step/dist/bundle/step.js'), source.cwd, sessionEnvironment(source.cwd, workerProject(source)),
          copyPath ?? sessionPath, copy ? { kind: 'open-copy', sessionId: copy.id, permissionPreset: branch.permissionPreset, name } : branch);
        copyOpened = true;
        await modelSelections.copyHistory(sessionId, worker.state!.sessionId!);
        const copiedHistory = await worker.rpc.request('get_messages');
        await workflowBindings.copyHistory(sessionId, worker.state!.sessionId!, copiedHistory.messages);
        await runtimes.read(worker);
        const project = workerProject(source);
        assignSessionProject(worker.state?.sessionId, project ?? null, worker.cwd);
        if (surface === 'main') preferences.workspace = project ?? worker.cwd;
        await savePreferences();
        selectRuntime(surface, worker);
        return await viewSnapshot(worker);
      } catch (error) {
        if (copyPath && !copyOpened && !runtimes.hasSessionRetirement(undefined, copyPath))
          await deleteManagedSessionFile(join(dataRoot, 'sessions'), copyPath);
        throw error;
      } finally { source.mutating = false; transition = false; }
    }
    case 'undoPrompt': {
      const zh = preferences.language === 'zh';
      const unavailable = () => new Error(zh ? '会话状态已变化或任务未结束，暂时无法撤回。' : 'Session changed or still busy. Cannot undo.');
      if (surface !== 'main' || !runtimeV030 || transition || undoBusy || settingsMutation || sessionNavigation.busy
        || quitting || quitPending || updateInstalling || capabilityGate.active || !window || window.isDestroyed()) throw unavailable();
      const worker = runtimes.require(text(args[0], 80));
      const sessionId = text(args[1], 300), entryId = text(args[2], 80), owner = { sessionId };
      const rpc = worker.rpc, generation = readingOwner(), stopRevision = worker.stopRevision;
      const check = () => {
        if (worker.id !== selectedRuntime(surface) || worker.rpc !== rpc || worker.state?.sessionId !== sessionId
          || worker.state?.desktopPromptUndo !== 1 || worker.stopRevision !== stopRevision || worker.status !== 'connected'
          || worker.operations || externallyOwned(worker) || pendingMessages.list(worker).length || worker.remoteAttached
          || window.isDestroyed() || generation !== readingOwner() || readingSelections.has(generation)
          || worker.stopping || runtimes.isBusy(worker) || quitting || quitPending || sessionNavigation.busy) throw unavailable();
      };
      check();
      if (worker.mutating) throw unavailable();
      const draft = composers.read(owner);
      composers.assertNoPasteRecovery(owner);
      if (draft.value.attachments.length || draft.value.quotes.length ||
        (draft.value.text && !(args[3] === true && draft.value.text.trim() === '/undo')))
        throw new Error(zh ? '请先保留或清空当前草稿。' : 'Save or clear your current draft first.');
      const locked = [worker];
      worker.mutating = true;
      undoBusy = true;
      let filesRestored = false;
      try {
        await runtimes.assertExecutionReady(worker);
        await runtimes.assertIdle(worker, { verifyState: true });
        await runtimes.read(worker);
        check();
        const entries = conversationEntries(worker.messages);
        const last = entries.at(-1);
        const user = last?.type === 'response' ? entries.at(-2) : last;
        const latest = user?.type === 'user' ? user.item.message : undefined;
        if (!latest || latest.role !== 'user' || latest.desktopImported || latest.desktopSender || latest.entryId !== entryId
          || !worker.leafId || !worker.state?.sessionFile) throw unavailable();
        const target = { sessionId, entryId, expectedLeaf: worker.leafId };
        const preview = await rpc.request('desktop_prompt_undo', { ...target, action: 'preview' });
        if (preview.entryId !== entryId) throw unavailable();
        const items = last?.type === 'response' ? last.items : [];
        const changes = turnChanges(items, process.platform);
        await undoCaptures.get(worker.id);
        const ticket = !preview.blocked && !changes.incomplete && changes.files.length && Array.isArray(preview.files)
          && changes.files.length === preview.files.length && changes.files.every(f => preview.files.includes(f.path))
          ? (await undoStore.prepare(sessionId, worker.cwd, items)).token : undefined;
        check();
        const answer = await dialog.showMessageBox(window, {
          type: 'warning', defaultId: 0, cancelId: 0,
          message: zh ? '撤回最后一轮对话？' : 'Undo the last turn?',
          detail: (zh ? '原消息和图片将回到输入框，不会自动发送。仅撤回对话不会更改文件。'
            : 'Restore the message and images as a draft without sending. Conversation-only undo keeps files unchanged.')
            + (ticket ? `\n\n${changes.files.map(f => f.path).join('\n')}` : ''),
          buttons: [zh ? '取消' : 'Cancel', zh ? '仅撤回对话' : 'Conversation only',
            ...(ticket ? [zh ? '同时还原文件' : 'Also restore files'] : [])],
        });
        if (answer.response !== 1 && !(ticket && answer.response === 2)) return;
        if (answer.response === 2) for (const peer of runtimes.workers.values()) {
          if (peer === worker || !(await samePath(peer.cwd, worker.cwd))) continue;
          if (peer.mutating || peer.operations || externallyOwned(peer)) throw unavailable();
          peer.mutating = true; locked.push(peer);
          await runtimes.assertIdle(peer);
        }
        const attachments: import('../src/contracts').ComposerAttachment[] = [];
        if (Array.isArray(latest.content)) for (const [index, block] of latest.content.entries()) {
          if (block.type !== 'image') continue;
          if (block.desktopImage && !selectedImage(latest.content, { id: entryId, index })) throw unavailable();
          const content = await readSessionImage(rpc, block);
          attachments.push({ kind: 'image', name: `image-${attachments.length + 1}.${content.mimeType?.split('/')[1]}`, content });
        }
        const original = visibleInputBlocks(latest).filter(b => b.type === 'text').map(b => b.text).join('\n\n');
        if (!original && !attachments.length) throw unavailable();
        await runtimes.assertIdle(worker, { verifyState: true });
        await rpc.request('desktop_prompt_undo', { ...target, action: 'preview' });
        check();
        composers.assertNoPasteRecovery(owner);
        const value = { text: original, attachments, quotes: [] };
        const reserved = composers.reserveUndo({ owner, revision: draft.revision, value });
        try {
          const recovery = await undoDrafts.prepare({ ...target, sessionFile: worker.state.sessionFile }, value);
          try {
            check();
            if (answer.response === 2 && ticket) {
              const result = await undoStore.undo(sessionId, worker.cwd, items, ticket);
              if (result.state !== 'undone') throw new Error(zh ? '文件已变化，未撤回对话。' : 'Files changed. Conversation kept.');
              filesRestored = true;
              emit({ type: 'desktop_undo_ready', runtimeId: worker.id });
            }
            check();
          } catch (error) { await recovery.cancel(); throw error; }
          // Once submitted, an RPC timeout is ambiguous. Keep recovery until history confirms the result.
          await rpc.request('desktop_prompt_undo', { ...target, action: 'commit' }, 60000);
          reserved.publish();
          recovery.published();
        } finally { reserved.cancel(); }
        await runtimes.read(worker);
        check();
        emit({ type: 'desktop_history', runtimeId: worker.id, runtimeRevision: ++worker.revision, sessionId, messages: worker.messages });
      } catch (error) {
        if (filesRestored) throw new Error(zh ? '文件已还原，对话撤回结果待核对。请重新打开会话。' : 'Files restored. Reopen the conversation to verify undo.');
        throw error;
      } finally {
        for (const peer of locked) peer.mutating = false;
        undoBusy = false;
      }
      return;
    }
    case 'retryMessage': {
      if (transition) throw new Error('Workspace operation in progress');
      const worker = runtimes.require(text(args[2], 80));
      if (externalTasks.retains(worker)) throw new Error('Stop the external task before retrying');
      if (worker.id !== selectedRuntime(surface) || worker.mutating || worker.operations) throw new Error('Session operation in progress');
      const entryId = text(args[0], 80);
      const message = text(args[1]);
      if (/^\s*\/_desktop_(?:retry|goal_input|init)\b/.test(message)) throw new Error('Reserved Desktop command');
      const rpc = worker.rpc, sessionId = worker.state?.sessionId;
      worker.mutating = true;
      try { await runtimes.retryLatest(worker, entryId, message); }
      finally {
        worker.mutating = false;
        if (runtimes.workers.get(worker.id) === worker && worker.rpc === rpc && worker.state?.sessionId === sessionId
          && worker.status === 'connected') void pluginHosts.attach(worker).catch(() => {});
      }
      return null;
    }
    case 'changeSessionLabel': {
      const [id, action] = args;
      const write = sessionLabelWrites.catch(() => {}).then(async () => {
        if (transition || deletingArchived || quitting || quitPending || updateInstalling)
          throw new Error('session-label:unavailable');
        const available = typeof id === 'string'
          ? !isChildSession(id) && !preferences.archivedSessionIds?.includes(id) &&
            (sessionCatalog.some(session => session.id === id) || [...runtimes.workers.values()].some(worker => worker.state?.sessionId === id))
          : surface === 'main' && isSshLabelTarget(id) && sshWorkspace.hasLabelTarget(id);
        if (!available) throw new Error('session-label:unavailable');
        const previous = preferences.sessionLabels;
        const change = changeSessionLabel(previous ?? EMPTY_SESSION_LABELS, id, action, randomUUID);
        preferences.sessionLabels = change.state;
        try { await savePreferences(); }
        catch (error) {
          if (preferences.sessionLabels === change.state) preferences.sessionLabels = previous;
          throw error;
        }
        emit({ type: 'desktop_preferences', preferences });
        return change.id;
      });
      sessionLabelWrites = write;
      return write;
    }
    case 'deleteArchivedSessions': {
      if (transition || settingsMutation || deletingArchived) throw new Error('Session operation in progress');
      deletingArchived = true;
      const locked: NonNullable<typeof runtimes.active>[] = [];
      try {
        await sessionLabelWrites.catch(() => {});
        const targets = archivedDeletionTargets(args[0], await listSessions(), preferences.archivedSessionIds ?? []);
        const assertTargetsIdle = () => {
          for (const target of targets) {
            runtimes.assertSessionReleased(target.id, target.path);
            if (target.id === runtimes.active?.state?.sessionId || target.id === miniView.worker?.state?.sessionId)
              throw new Error(preferences.language === 'zh' ? '请先在主窗口和小窗切换到其他会话，再删除当前会话' : 'Open a different session in both windows before deleting this one');
            const worker = [...runtimes.workers.values()].find(worker => worker.state?.sessionId === target.id);
            if (worker && (externallyOwned(worker) || runtimes.isBusy(worker) || worker.operations || worker.mutating && !locked.includes(worker))) {
              throw new Error(preferences.language === 'zh' ? '请先停止要删除的会话任务' : 'Stop the selected session tasks first');
            }
          }
        };
        assertTargetsIdle();
        for (const target of targets) {
          const worker = [...runtimes.workers.values()].find(worker => worker.state?.sessionId === target.id);
          if (worker) { worker.mutating = true; locked.push(worker); }
        }
        for (const target of targets) {
          const worker = locked.find(worker => worker.state?.sessionId === target.id);
          if (worker) await runtimes.assertIdle(worker, { stopHost: true, allowStoppingBackgroundCommands: true });
          await managedSessionFile(join(dataRoot, 'sessions'), target.path);
        }
        archivedDeletionTargets(args[0], await listSessions(), preferences.archivedSessionIds ?? []);
        assertTargetsIdle();
        if (transition || settingsMutation) throw new Error('Session operation in progress');
        transition = true;
        try {
          await prepareUsageHistory();
          for (const target of targets) {
            const worker = [...runtimes.workers.values()].find(worker => worker.state?.sessionId === target.id);
            if (worker) await runtimes.remove(worker);
            runtimes.assertSessionReleased(target.id, target.path);
            await deleteManagedSessionFile(join(dataRoot, 'sessions'), target.path);
            undoDrafts.remove(target.id);
            browser?.discard(composerKey({ sessionId: target.id }));
            pluginSidebar?.discard(composerKey({ sessionId: target.id }));
            await conversationTiming.remove(target.id);
            usageEstimates.evict(target.id);
            await modelSelections.remove(target.id);
            await workflowBindings.remove(target.id);
            sessionCatalog = sessionCatalog.filter(session => session.id !== target.id);
            runtimes.unreadSessionIds.delete(target.id);
            taskbarBadge?.clear(target.id);
            preferences.archivedSessionIds = preferences.archivedSessionIds?.filter(id => id !== target.id);
            preferences.sessionOrder = preferences.sessionOrder?.filter(id => id !== target.id);
            preferences.sessionLabels = forgetSessionLabels(preferences.sessionLabels, target.id);
            forgetSessionWorkspace(preferences, target.id);
            await savePreferences();
          }
        } finally { transition = false; }
        return true;
      } finally {
        for (const worker of locked) if (worker) worker.mutating = false;
        deletingArchived = false;
        // Also refresh the catalog if a later file in a batch could not be deleted.
        emit({ type: 'desktop_sessions_changed' });
      }
    }
    case 'deleteSession': {
      if (transition || settingsMutation || deletingArchived) throw new Error('Session operation in progress');
      const target = (await listSessions()).find(s => s.id === text(args[0]));
      if (!target) throw new Error('Unknown session');
      assertCronOwnerNotOpening(target.id);
      runtimes.assertSessionReleased(target.id, target.path);
      if (target.id === runtimes.active?.state?.sessionId || target.id === miniView.worker?.state?.sessionId)
        throw new Error(preferences.language === 'zh' ? '请先在主窗口和小窗切换到其他会话，再删除当前会话' : 'Open a different session in both windows before deleting this one');
      const worker = [...runtimes.workers.values()].find(worker => worker.state?.sessionId === target.id);
      if (worker && externallyOwned(worker)) throw new Error('Stop the external task before deleting its session');
      if (worker?.mutating || worker?.operations || worker?.stopping) throw new Error('Session operation in progress');
      if (worker) await runtimes.assertIdle(worker, { stopHost: true, allowStoppingBackgroundCommands: true });
      const response = await dialog.showMessageBox(window, { type: 'question', message: preferences.language === 'zh' ? '将此会话移到回收站？' : 'Move this session to the Recycle Bin?', buttons: ['Cancel', 'Move to Recycle Bin'], defaultId: 0, cancelId: 0 });
      if (response.response !== 1) return false;
      assertCronOwnerNotOpening(target.id);
      runtimes.assertSessionReleased(target.id, target.path);
      if (transition || settingsMutation || deletingArchived || worker?.mutating || worker?.operations || worker?.stopping
        || [...runtimes.workers.values()].find(item => item.state?.sessionId === target.id) !== worker)
        throw new Error('Session operation in progress');
      if (target.id === runtimes.active?.state?.sessionId || target.id === miniView.worker?.state?.sessionId)
        throw new Error(preferences.language === 'zh' ? '会话已在窗口中打开，请先切换到其他会话' : 'The conversation was opened in a window; select a different one first');
      transition = true;
      try {
        await sessionLabelWrites.catch(() => {});
        await prepareUsageHistory();
        if (worker) {
          await runtimes.assertIdle(worker, { stopHost: true, allowStoppingBackgroundCommands: true });
          await runtimes.remove(worker);
        }
        runtimes.assertSessionReleased(target.id, target.path);
        if (target.path) await shell.trashItem(target.path);
        undoDrafts.remove(target.id);
        browser?.discard(composerKey({ sessionId: target.id }));
        pluginSidebar?.discard(composerKey({ sessionId: target.id }));
        await workflowBindings.remove(target.id);
        usageEstimates.evict(target.id);
        sessionCatalog = sessionCatalog.filter(session => session.id !== target.id);
        const labels = forgetSessionLabels(preferences.sessionLabels, target.id);
        const forgotWorkspace = forgetSessionWorkspace(preferences, target.id);
        if (labels !== preferences.sessionLabels || forgotWorkspace) {
          preferences.sessionLabels = labels;
          await savePreferences();
        }
        return true;
      } finally { transition = false; }
    }
    case 'quickCommands': {
      const draft = selectedDraft(surface), worker = draft ? undefined : runtimes.active;
      const task = worker?.state?.sessionId ? await taskWorkspaces.find(worker.state.sessionId, worker.cwd) : undefined;
      const project = draft ? draft.workspace : worker
        ? task ? sessionProject(preferences, worker.state?.sessionId, task.project) : workerProject(worker) : undefined;
      if (args[0] !== project || draft !== selectedDraft(surface) || !draft && worker !== runtimes.active)
        throw new Error('Project changed');
      return quickCommands.request(project && pathKey(project), args[1]);
    }
    case 'projectInstructions': {
      const owner = args[0];
      if (transition || sessionNavigation.busy || !owner || typeof owner !== 'object') throw new Error('Project selection is changing');
      if (owner.draftId !== undefined) {
        const draft = selectedDraft(surface);
        if (!draft || draft.id !== text(owner.draftId, 80) || owner.runtimeId !== undefined || owner.sessionId !== undefined)
          throw new Error('This session draft is no longer active');
        if (!draft.workspace) return { mode: 'choose-project' };
        const { mode } = await inspectProjectInstructions(primaryWorkspace(draft.workspace));
        if (selectedDraft(surface) !== draft) throw new Error('Project selection changed');
        return { mode };
      }
      const worker = runtimes.require(text(owner.runtimeId, 80));
      if (worker.state?.sessionId !== text(owner.sessionId, 256)) throw new Error('Session selection changed');
      const sessionId = worker.state.sessionId;
      const { mode } = await inspectProjectInstructions(worker.cwd);
      if (runtimes.require(worker.id) !== worker || worker.state?.sessionId !== sessionId) throw new Error('Session selection changed');
      return { mode };
    }
    case 'command': {
      const type = text(args[0], 80); const data = args[1] ?? {};
      if (type === 'prompt' && typeof data.message === 'string' && /^\/undo(?:\s|$)/.test(data.message.trim()))
        throw new Error('Use the Desktop undo action');
      const modelCommand = type === 'set_model' || type === 'set_thinking_level';
      const sessionDraft = selectedDraft(surface);
      // Obsolete navigation preparation still locks shared account/settings
      // changes, but cannot block commands on the latest confirmed runtime.
      if (transition && (!configuringTask || configuringTask.id !== args[2]) && !(sessionNavigation.busy && !sessionNavigation.selecting))
        throw new Error('Workspace is changing');
      if (modelCommand && data.draftId !== undefined && (args[2] !== undefined || sessionDraft?.id !== data.draftId))
        throw new Error('This session draft is no longer active');
      if (sessionDraft && args[2] === undefined) {
        if (creatingDrafts.has(sessionDraft.id)) throw new Error('This draft is being created; wait before changing its options');
        if (modelCommand) return setDraftModel(sessionDraft, type, data);
        if (type === 'set_permission_preset') {
          if (!isPermissionPreset(data.preset)) throw new Error('Unknown permission preset');
          sessionDraft.permissionPreset = data.preset; sessionDraft.permissionChanged = true;
          emit({ type: 'desktop_draft_changed', draftId: sessionDraft.id });
          return;
        }
        if (type === 'set_launch_mode') {
          if (!['plan', 'goal', 'ultracode', 'review'].includes(data.mode) || typeof data.enabled !== 'boolean') throw new Error('Invalid launch state');
          const launch = sessionDraft.launch ??= emptyLaunch();
          if (data.mode === 'review') {
            if (data.enabled && (launch.plan || launch.goalArmed || launch.ultracodeArmed))
              throw new Error('Completion review is only available for ordinary main tasks');
            launch.reviewArmed = data.enabled;
          } else if (data.enabled && launch.reviewArmed) throw new Error('Disable completion review before selecting another task mode');
          else if (data.mode === 'ultracode') launch.ultracodeArmed = data.enabled;
          else if (data.mode === 'plan') { launch.plan = data.enabled; launch.planArmed = data.enabled; if (data.enabled) launch.goalArmed = false; }
          else { launch.goalArmed = data.enabled; if (data.enabled) { launch.plan = false; launch.planArmed = false; } }
          emit({ type: 'desktop_draft_changed', draftId: sessionDraft.id });
          return;
        }
        throw new Error('Send a message to create this session first');
      }
      const runtimeId = args[2] === undefined ? selectedRuntime(surface) : text(args[2], 80);
      if (surface === 'mini' && runtimeId !== miniView.runtimeId) throw new Error('MiniChat conversation changed');
      const worker = ['queue_edit', 'queue_remove'].includes(type) ? runtimes.workers.get(runtimeId!) : runtimes.require(runtimeId);
      if (!worker) throw new Error('This session runtime is unavailable');
      const localInput = type === 'prompt' && typeof data.message === 'string' && !data.message.trimStart().startsWith('/');
      // Before RPC submission the user's Enter supersedes the external prompt.
      // Resume through normal local admission, even after a failed or stopped turn.
      const yielding = localInput && workerSessions.yieldToLocalInput(worker);
      if (yielding) {
        const rpc = worker.rpc, session = worker.state?.sessionId, stopped = worker.stopRevision;
        await yielding;
        if (transition || runtimes.require(worker.id) !== worker || worker.rpc !== rpc || worker.state?.sessionId !== session
          || stopped !== worker.stopRevision || surface === 'mini' && miniView.runtimeId !== worker.id)
          throw new Error('Session selection changed');
      }
      if (type === 'ignore_guard' || type === 'resume_guard') {
        const sessionId = text(data.sessionId, 200), id = text(data.stopId, 200);
        const owner = readingOwner();
        const selected = () => surface === 'main' && readingOwner() === owner && !readingSelections.has(owner)
          && !selectedDraft(surface) && selectedRuntime(surface) === worker.id && worker.state?.sessionId === sessionId
          && !transition && !sessionNavigation.selecting && !quitting && !quitPending && !updateInstalling;
        if (!selected()) throw new Error('Session selection changed');
        if (type === 'ignore_guard') return runtimes.ignoreGuard(worker, id);
        const current = () => selected() && !settingsMutation && !undoBusy && !deletingArchived && !coldSubmissions.state(sessionId)
          && !externallyOwned(worker) && !pendingMessages.list(worker).length;
        let dispatched: LocalPreviewRun | undefined;
        try {
          const result = await runtimes.resumeGuard(worker, id, preferences.language === 'zh', current, () => {
            pendingMessages.resumed(worker);
            if (worker.nativeStepExtension?.market) return;
            dispatched = { playwrightRevealed: false,
              githubAllowed: !worker.launch?.plan && !worker.launch?.ultracode
                && (!worker.launch?.goal || worker.launch.goal.status === 'complete'),
              handoff: browser?.reserveHandoff(browserOwner(undefined, worker), worker.id, worker.permissionPreset === 'full-access') };
            localPreviewRuns.set(worker, dispatched);
          }, !worker.launch?.ultracode && declarativeHookWorkspace(worker));
          if (result?.unconfirmed && !worker.runActive && dispatched && localPreviewRuns.get(worker) === dispatched) {
            localPreviewRuns.delete(worker);
            browser?.stopPlaywright(worker.id, worker.permissionPreset === 'full-access');
          }
          return result;
        } finally { if (dispatched) void pendingMessages.drain(worker); }
      }
      if (type === 'prompt' && worker.state?.sessionId && coldSubmissions.state(worker.state.sessionId) && !cold)
        throw new Error('Resolve the pending submission first');
      if (worker.modelUnavailable && ['prompt', 'queue_steer', 'queue_steer_first', 'queue_recover', 'compact',
        'set_launch_mode', 'goal_action', 'disable_standing_ultracode', 'set_thinking_level', 'set_permission_preset'].includes(type))
        await runtimes.assertExecutionReady(worker);
      const preparedEpoch = type === 'prompt' && data.preparedStartupEpoch !== undefined
        ? text(data.preparedStartupEpoch, 80) : undefined;
      const preparationCurrent = () => (!cold || cold.valid()) && (preparedEpoch === undefined || (selectedRuntime(surface) === worker.id
        && runtimes.workers.get(worker.id) === worker && worker.startup?.startupEpoch === preparedEpoch));
      if (!preparationCurrent()) throw new Error('STARTUP_NOT_READY: submission context changed');
      if (externalTasks.retains(worker) && !externalSessionCommandAllowed(type))
        throw new Error(preferences.language === 'zh'
          ? '此会话正在处理外部委托，请先停止委托再接管。审批仍可在本机完成。'
          : 'This session has an external task. Stop it before taking over; local approvals remain available.');
      const projectRules = type === 'prompt' && typeof data.message === 'string'
        && isProjectInstructionsCommand(data.message, (data.files?.length ?? 0) + (data.images?.length ?? 0));
      if (worker.stopping && ['prompt', 'queue_steer', 'queue_steer_first', 'abort'].includes(type))
        throw new Error('Wait for this session to stop');
      // An ordinary local message can join the native queue even during the
      // external submission handshake. Commands must still respect its lock.
      const queueBehindCaller = localInput
        && (workerSessions.preparing(worker) || workerSessions.awaitingInput(worker));
      if (worker.mutating && !(queueBehindCaller && workerSessions.preparing(worker))
        && !['abort', 'extension_ui_response', 'get_commands', 'get_available_thinking_levels', 'get_session_stats'].includes(type)) throw new Error('Session operation in progress');
      if (type === 'prompt' && isProjectTrustInput(data)) {
        const result = await trustProject(runtimes, worker, cwd => admin.request('trust_project', { cwd }), preferences.language);
        if (result.saved) emit({ type: 'extension_ui_request', method: 'notify', notifyType: 'info',
          runtimeId: worker.id, sessionId: worker.state?.sessionId,
          message: preferences.language === 'zh'
            ? '项目信任已保存。重启运行时后生效；当前及其他已打开会话未自动重启。'
            : 'Project trust saved. Restart the runtime to apply; existing sessions were not restarted.' });
        return result;
      }
      const clearsBoundSession = type === 'prompt' && (worker.rpc.isResident || worker.nativeStepExtension) && typeof data.message === 'string'
        && data.message.trim() === '/clear'
        && (data.files === undefined || Array.isArray(data.files) && !data.files.length)
        && (data.images === undefined || Array.isArray(data.images) && !data.images.length);
      if (type === 'new_session' || clearsBoundSession) {
        const openFresh = () => {
          const project = workerProject(worker);
          return connect(project ? primaryWorkspace(project) : worker.cwd, undefined, false, false, surface, undefined, project ?? null);
        };
        if (!clearsBoundSession) return openFresh();
        // Only the local composer can turn this alias into navigation on its own surface.
        const owner = readingOwner();
        const sessionId = worker.state?.sessionId, rpc = worker.rpc;
        const assertSelected = () => {
          if (readingOwner() !== owner || readingSelections.has(owner) || selectedRuntime(surface) !== worker.id
            || !sessionId || worker.state?.sessionId !== sessionId || worker.rpc !== rpc
            || runtimes.require(worker.id) !== worker || !preparationCurrent())
            throw new Error('Session selection changed');
          if (transition || settingsMutation || undoBusy || deletingArchived || quitting || quitPending || updateInstalling)
            throw new Error('Workspace operation in progress');
        };
        assertSelected();
        worker.mutating = true;
        try {
          await runtimes.assertIdle(worker, { verifyState: true });
          assertSelected();
          return { freshSession: await openFresh() };
        } finally { worker.mutating = false; }
      }
      const mutating = projectRules || ['set_permission_preset', 'set_launch_mode', 'goal_action', 'disable_standing_ultracode', 'compact', 'queue_recover', 'clear_queue'].includes(type);
      if (mutating) worker.mutating = true;
      let submitted = false;
      let restoreReview: (() => void) | undefined;
      let restoreLaunch: (() => void) | undefined;
      try {
        if (projectRules) await runtimes.assertIdle(worker);
        const wasStreaming = queueBehindCaller || promptNeedsQueue(worker);
        if (type === 'prompt') { worker.submissions++; submitted = true; }
        const rpc = worker.rpc;
        const pendingUI = worker.pendingUI;
        if (type === 'set_launch_mode') {
          if (!['plan', 'goal', 'ultracode', 'review'].includes(data.mode) || typeof data.enabled !== 'boolean') throw new Error('Invalid launch state');
          return await launchControls.set(worker, data.mode, data.enabled);
        }
        if (type === 'goal_action') return await launchControls.goal(worker, text(data.action, 20), data.value);
        if (type === 'disable_standing_ultracode') return await launchControls.disableStandingUltracode(worker);
        if (type === 'set_model' || type === 'set_thinking_level') {
          if (type === 'set_model') {
            const provider = text(data.provider, 200), modelId = text(data.modelId, 300);
            const model = worker.models.find(model => model.provider === provider && model.id === modelId);
            if (!model) throw new Error('Unknown model');
            const configured = worker.nativeStepExtension?.market ? model : providerModelNames([model], appliedAuthData)[0];
            if (worker.modelUnavailable) {
              projectMemory.dispose(worker);
              await runtimes.recoverModel(worker, configured);
              publishModelSelection(worker);
              if (!worker.nativeStepExtension?.market) await rememberModel(configured).catch(error => crashLog.record('remember-model', error));
              return;
            }
            modelSelections.select(worker, { ...configured, thinkingLevels: modelThinkingLevels(configured) });
          } else modelSelections.selectEffort(worker, text(data.level, 30));
          if (!runtimes.isBusy(worker)) await modelSelections.apply(worker);
          if (type === 'set_model') {
            const selected = worker.pendingModel?.model ?? worker.state?.model;
            if (selected && !worker.nativeStepExtension?.market) await rememberModel(selected);
          }
          return;
        }
        if (type === 'get_available_thinking_levels') {
          const selected = worker.pendingModel?.model ?? worker.state?.model;
          const configured = selected ? providerModelNames([selected], appliedAuthData)[0] : undefined;
          if (configured?.thinkingServiceDefault) return { levels: [] };
          if (worker.pendingModel) return { levels: modelThinkingLevels(worker.pendingModel.model) };
        }
        if (type === 'extension_ui_response') {
          const request = pendingUI.get(text(data.id));
          if (!request) throw new Error('This request has expired');
          const answer: Record<string, unknown> = { id: request.id };
          if (data.cancelled === true) answer.cancelled = true;
          else if (request.method === 'confirm') { if (typeof data.confirmed !== 'boolean') throw new Error('Confirmation required'); answer.confirmed = data.confirmed; }
          else {
            const value = text(data.value);
            const question = questionnaire(request);
            answer.value = question ? serializeAnswers(question, JSON.parse(value)) : value;
            if (request.method === 'select' && !request.options?.includes(data.value)) throw new Error('Invalid selection');
          }
          runtimes.respondToRequest(worker, answer, true);
          remote.runtimeEvent(worker, { type: 'desktop_ui_expired' });
          externalTasks.event(worker, { type: 'desktop_ui_expired', runtimeId: worker.id });
          return null;
        }
        const allowed = ['prompt', 'abort', 'set_model', 'set_thinking_level', 'set_session_name', 'set_permission_preset', 'get_commands', 'get_available_thinking_levels', 'get_session_stats', 'compact'];
        const registered = () => runtimes.workers.get(worker.id) === worker;
        if (type === 'queue_recover' || type === 'clear_queue') {
          if (worker.busy || worker.submissions || worker.stopping || worker.state?.isCompacting || worker.pendingUI.size)
            throw new Error('Wait for this session to stop');
          await pendingMessages.recoverConnected(worker, registered);
          return;
        }
        if (type === 'queue_steer_first') {
          const first = pendingMessages.firstSendable(worker);
          if (first) {
            if (worker.state?.sessionId) composers.assertNoPasteRecovery({ sessionId: worker.state.sessionId });
            await pendingMessages.steer(worker, first.id, first.version);
          } else if (pendingMessages.list(worker).some(item => !item.sending && item.retry))
            return { requiresManualResend: true };
          return;
        }
        if (['queue_edit', 'queue_remove', 'queue_steer'].includes(type)) {
          const id = text(data.id, 80);
          if (!Number.isInteger(data.version) || data.version < 0) throw new Error('Invalid queued message version');
          if (type === 'queue_edit') {
            const message = text(data.message);
            if (/^\s*\/_desktop_(?:retry|goal_input|init)\b/.test(message)) throw new Error('Reserved Desktop command');
            if (isProjectInstructionsCommand(message,
              pendingMessages.list(worker).find(entry => entry.id === id)?.attachmentCount ?? 0)) throw new Error(preferences.language === 'zh'
              ? '请等待当前任务结束后单独运行 /init，不能将排队消息改成此指令。'
              : 'Run /init separately after the current task finishes; it cannot replace a queued message.');
            pendingMessages.edit(worker, id, data.version, message);
          } else if (type === 'queue_remove') pendingMessages.remove(worker, id, data.version);
          else await pendingMessages.steer(worker, id, data.version);
          return;
        }
        if (!allowed.includes(type)) throw new Error('Unsupported command');
        if (type === 'set_permission_preset') {
          const preset = text(data.preset, 30);
          if (!isPermissionPreset(preset)) throw new Error('Unknown permission preset');
          const id = worker.state?.sessionId, cwd = worker.cwd;
          if (id && preferences.workspaceSessionRedirects?.[id]) {
            const check = () => {
              if (!registered() || worker.rpc !== rpc || worker.state?.sessionId !== id || worker.cwd !== cwd
                || worker.stopping || worker.status !== 'connected' || worker.remoteAttached
                || pathKey(preferences.workspaceSessionRedirects?.[id] ?? '') !== pathKey(cwd))
                throw new Error('Session destination changed');
            };
            if (preset === 'full-access' && needsMoveApproval(preferences, id, cwd)) {
              check();
              const choice = await runtimes.setMovedFullAccess(worker, async () => { check(); });
              if (choice === 'cancel') return { cancelled: true };
              if (choice === 'remember') await saveWorkspacePreferences(current => {
                check();
                if (worker.permissionPreset !== 'full-access') throw new Error('Permission changed');
                return acknowledgeMove(current, id, cwd, true);
              });
              return;
            }
            if (preset !== 'full-access' && preferences.workspaceSessionAcknowledgements?.[id])
              await saveWorkspacePreferences(current => acknowledgeMove(current, id, cwd, false));
          }
          return await runtimes.setPermissionPreset(worker, preset);
        }
        let payload: Record<string, unknown> = {};
        let promptLaunch: LaunchState | undefined;
        let filePaths: string[] = [];
        if (type === 'prompt') {
          payload.message = text(data.message);
          if (/^\s*\/_desktop_(?:retry|goal_input|init)\b/.test(payload.message as string)) throw new Error('Reserved Desktop command');
          promptLaunch = { ...worker.launch ?? emptyLaunch() };
          if (!projectRules) {
            payload = reviewPayload(worker, payload, promptLaunch);
            restoreReview = reserveReview(worker, payload);
            if (restoreReview) runtimes.publishLaunch(worker);
          }
          if (data.files !== undefined
            && (!Array.isArray(data.files) || data.files.length > MAX_ATTACHMENTS || new Set(data.files).size !== data.files.length))
            throw new Error('Invalid attachments');
          if (data.images) {
            if (!Array.isArray(data.images) || data.images.length > MAX_IMAGES || data.images.length + (data.files?.length ?? 0) > MAX_ATTACHMENTS) throw new Error('Too many attachments');
            const images = data.images.map((i: any) => {
              if (i.type !== 'image' || !['image/png', 'image/jpeg', 'image/webp'].includes(i.mimeType)) throw new Error('Unsupported image');
              return { type: 'image', mimeType: i.mimeType, data: text(i.data, 14000000) };
            });
            if (imageBatchTooLarge(images)) throw new Error('Total image size exceeds 20 MiB');
            payload.images = images;
          }
          if (data.files !== undefined) {
            const sessionId = worker.state?.sessionId;
            const owned = sessionId ? { sessionId } : undefined;
            filePaths = await Promise.all(data.files.map(async (value: unknown) => {
              const id = text(value, 80), path = attachedFiles.get(id);
              if (!path) {
                if (owned && typeof data.composerReceipt === 'string' && composers.submittingPastedText(data.composerReceipt, owned, id))
                  return pastedText.publish(owned, id);
                throw new Error('Attachment has expired; add it again');
              }
              const info = await stat(path);
              if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new Error('Attached file is unavailable or too large');
              return path;
            }));
            payload.message = fileReferenceMessage(payload.message as string, filePaths, preferences.language);
          }
          if (wasStreaming || worker.state?.isCompacting) {
            if (preparedEpoch !== undefined || cold) throw new Error('STARTUP_NOT_READY: submission context changed');
            await runtimes.assertExecutionReady(worker);
            if (worker.launch?.goalArmed) throw new Error('Finish the current task before starting a new goal');
            if (worker.state?.desktopCompletionReview === 1)
              await rpc.request('desktop_completion_review_skip');
            const id = pendingMessages.enqueue(worker, text(data.message), launchControls.input(worker, payload), filePaths,
              'queue', surface === 'main' && !projectRules);
            restoreReview = undefined;
            launchControls.consume(worker);
            if (Array.isArray(data.files)) for (const id of data.files) attachedFiles.delete(id);
            return { queued: true, id, version: 0 };
          }
          pendingMessages.resumed(worker);
        }
        if (type === 'set_model') payload = { provider: text(data.provider, 200), modelId: text(data.modelId, 300) };
        if (type === 'set_thinking_level') payload = { level: text(data.level, 30) };
        if (type === 'set_session_name') {
          payload = { name: text(data.name, 200) };
          sessionTitles.cancel(worker);
          worker.automaticTitle = undefined;
        }
        if (type === 'compact') await runtimes.assertIdle(worker);
        if (type === 'abort' || type === 'compact') projectMemory.dispose(worker);
        if (type === 'abort') {
          worker.stopping = true; worker.interrupted = true; worker.stopRevision = (worker.stopRevision ?? 0) + 1;
          pendingMessages.pause(worker);
          desktopHookBridge.interrupt(worker);
          localPreviewRuns.delete(worker);
          goalPreviewRuns.delete(worker);
          browser?.stopPlaywright(worker.id);
        }
        worker.operations++;
        if (type === 'prompt') runtimes.publish();
        try {
          let response;
          if (type === 'prompt' && promptLaunch?.goalArmed && !projectRules) {
            await runtimes.assertExecutionReady(worker);
            await desktopHookBridge.ensureAdmission(worker, 'goal');
            restoreLaunch = launchControls.consume(worker);
            await runtimes.preparePrompt(worker, payload.message as string);
            if (!preparationCurrent()) throw new Error('STARTUP_NOT_READY: submission context changed');
            if (!await launchControls.startGoal(worker, payload, promptLaunch)) throw new Error('Goal state changed before submission');
            response = { goal: true };
          } else {
            if (type === 'prompt' && !(payload.message as string).trimStart().startsWith('/')) {
              payload = launchControls.input(worker, payload, promptLaunch);
              restoreLaunch = launchControls.consume(worker);
              await runtimes.preparePrompt(worker, payload.message as string);
            }
            if (projectRules) {
              await runtimes.preparePrompt(worker, '/init');
              payload.message = await projectInstructionsMessage(worker.cwd, '/init');
            }
            if (type === 'prompt' && surface === 'main' && !projectRules && !worker.nativeStepExtension?.market
              && !(payload.message as string).trimStart().startsWith('/'))
              localPreviewRuns.set(worker, { playwrightRevealed: false,
                githubAllowed: !promptLaunch?.plan && !promptLaunch?.planArmed && !promptLaunch?.ultracode && !promptLaunch?.ultracodeArmed
                  && !promptLaunch?.goalArmed && (!promptLaunch?.goal || promptLaunch.goal.status === 'complete'),
                handoff: browser?.reserveHandoff(browserOwner(undefined, worker), worker.id, worker.permissionPreset === 'full-access') });
            const hookLocal = type === 'prompt' && !projectRules && !(payload.message as string).trimStart().startsWith('/')
              && !promptLaunch?.ultracode && !externallyOwned(worker) && declarativeHookWorkspace(worker);
            // Confirm both commands on the same session and transport before releasing drafts.
            const submission = type === 'abort' ? pendingMessages.recoverConnected(worker, registered, true, () => {
              externalTasks.locallyStopped(worker);
              workerSessions.locallyStopped(worker);
            })
              : type === 'prompt' ? runtimes.submitPrompt(worker, payload, true, undefined, preparationCurrent, cold?.dispatched,
                hookLocal, 'local', undefined, surface === 'main' && !projectRules && !filePaths.length)
              : rpc.request(type, payload, type === 'compact' ? 600000 : 30000);
            response = await submission;
            if (type === 'prompt') { restoreReview = undefined; runtimes.publishLaunch(worker); }
          }
          if (type === 'prompt' && Array.isArray(data.files)) for (const id of data.files) attachedFiles.delete(id);
          if (type === 'prompt') sessionTitles.accepted(worker, data.message);
          return response;
        } catch (error) {
          if (type === 'prompt') {
            localPreviewRuns.delete(worker);
            browser?.stopPlaywright(worker.id, worker.permissionPreset === 'full-access');
            if (error instanceof Error && error.message.startsWith('STARTUP_NOT_READY:')) restoreLaunch?.();
            else { worker.failed = true; pendingMessages.pause(worker); }
          }
          throw error;
        } finally {
          worker.operations--;
          runtimes.publish();
        }
      } finally {
        if (restoreReview) { restoreReview(); runtimes.publishLaunch(worker); }
        if (mutating) worker.mutating = false;
        if (type === 'abort') worker.stopping = false;
        if (submitted) { worker.submissions--; runtimes.publish(); void pendingMessages.drain(worker); }
        if (type === 'set_model' || type === 'set_thinking_level') void pendingMessages.drain(worker);
      }
    }
    case 'btwAsk': {
      if (transition || sessionNavigation.busy || settingsMutation || providerSettingsPending || undoBusy || quitting || quitPending)
        throw new Error('Wait for account and workspace changes to finish');
      const worker = runtimes.workers.get(args[0]?.runtimeId);
      if (worker && externallyOwned(worker)) throw new Error('Stop the external task before asking a local side question');
      return btw.ask(args[0]);
    }
    case 'btwCancel': return btw.cancel(args[0]);
    case 'btwClear': return btw.clear(args[0]);
    case 'accountAllowance': {
      if (args[0] !== undefined && typeof args[0] !== 'boolean') throw new Error('Invalid allowance refresh');
      if (args[1] !== undefined) {
        if (surface !== 'main' || officialAccountChanging) throw new Error('Saved channel unavailable');
        const revision = text(args[1], 64);
        vault.requireSaved(revision);
        const result = await savedAllowance.query(args[0] === true);
        vault.requireSaved(revision);
        return result;
      }
      if (!settingsMutation && !officialAccountChanging) void vault.renew();
      return accountAllowance.query(args[0] === true);
    }
    case 'estimateSettings': return usageEstimates.settings();
    case 'usageOverview': {
      // Coalesce scans across windows. The admin worker is local-only and bounded.
      // The native scan has a 28s deadline; allow bounded cache/projection/IPC headroom.
      usageOverviewPending ??= admin.request('usage_overview', {}, 60000)
        .then(result => usageEstimates.overview(result as import('../src/usage-overview').UsageOverview))
        .then(result => btwUsageLedger.overview(result))
        .finally(() => { usageOverviewPending = undefined; });
      return usageOverviewPending;
    }
    case 'searchSessions': {
      const query = parseFulltextQuery(args[0]);
      const result = await admin.request('session_search', { query }, 60000);
      const sessions = cachedSessions();
      const projected = projectFulltextResult(result, query, sessions, preferences);
      const known = new Map(sessions.map(session => [session.id, session]));
      projected.hits = (await Promise.all(projected.hits.map(async hit => {
        try { await managedSessionFile(join(dataRoot, 'sessions'), known.get(hit.sessionId)!.path!); return hit; }
        catch { return null; }
      }))).filter((hit): hit is NonNullable<typeof hit> => hit !== null);
      return projected;
    }
    case 'cancelSessionSearch':
      return admin.request('cancel_session_search', { queryId: text(args[0], 80) });
    case 'setEstimateRules': {
      if (settingsMutation) throw new Error('Account change in progress');
      return usageEstimates.setRules(args[0], args[1]);
    }
    case 'cancelAccountAllowance':
      if (args[0] === undefined) accountAllowance.cancel();
      else if (surface === 'main' && args[0] === vault.savedChannel()?.revision) savedAllowance.cancel();
      return null;
    case 'stepPageState': {
      return stepPage.snapshot();
    }
    case 'prepareStepPage': {
      // Pinned preparation does not replace resident MCP clients; known waiting Cron stays safe.
      await guardIdle({ stopHost: false, allowWaitingCron: true });
      return stepPage.prepare((bundlePath, homePath) => admin.request('prepare_steppage', { bundlePath, homePath }));
    }
    case 'compactionSettings': {
      const result = await admin.request('compaction_settings');
      if (!runtimeV030) delete result.runtimeOptions;
      return result;
    }
    case 'subagentRoleSettings': {
      const available = runtimeManifest.patches?.includes('desktop-subagent-role-models') === true;
      const modelOnly = runtimeManifest.patches?.includes('desktop-subagent-model-only') === true;
      return { available, ...(modelOnly ? { modelOnly } : {}), values: available ? await subagentRoleStore.read() : {} };
    }
    case 'subagentDefinitions': {
      const available = runtimeManifest.patches?.includes('desktop-custom-subagents') === true;
      const nameMappingAvailable = available && runtimeManifest.patches?.includes('desktop-subagent-display-names') === true;
      const pluginAuthorityAvailable = available && runtimeManifest.patches?.includes('desktop-plugin-subagent-authority') === true;
      const personal = available && runtimeManifest.patches?.includes('desktop-personal-policy') ? await personalRoleContext() : undefined;
      return { available, nameMappingAvailable, pluginAuthorityAvailable, ...personal,
        roles: available ? await admin.request('subagent_definitions') : [] };
    }
    case 'saveSubagentDefinition': {
      if (!runtimeManifest.patches?.includes('desktop-custom-subagents')) throw new Error('Unsupported subagent definitions');
      const current = await viewSnapshot(undefined, false);
      const models = subagentModelCatalog(current.models);
      const model = models.get(args[0]?.model);
      const context = args[0]?.profile === 'selected' ? await personalRoleContext() : undefined;
      if (args[0]?.profile === 'selected' && !context) throw new Error('Unsupported personal role policy');
      return admin.request('save_subagent_definition', { input: args[0], models: [...models.keys()],
        context: context && { ...context, levels: model ? subagentModelLevels(model) : [] } });
    }
    case 'removeSubagentDefinition': {
      if (!runtimeManifest.patches?.includes('desktop-custom-subagents')) throw new Error('Unsupported subagent definitions');
      return admin.request('remove_subagent_definition', { input: args[0] });
    }
    case 'revokePluginSubagentRole': {
      if (!runtimeManifest.patches?.includes('desktop-plugin-subagent-authority')) throw new Error('Unsupported plugin role authority');
      const runtimeId = text(args[0], 80), sessionId = text(args[1], 300), roleId = text(args[2], 168);
      if (!sessionId || !/^plugin:[a-z0-9][a-z0-9._-]{0,79}:[a-z0-9][a-z0-9._-]{0,79}$/u.test(roleId))
        throw new Error('Invalid plugin role or session');
      const worker = runtimes.require(runtimeId), rpc = worker.rpc;
      const current = () => surface === 'main' && !selectedDraft(surface) && !readingSelections.has(readingOwner())
        && selectedRuntime(surface) === runtimeId && runtimes.workers.get(runtimeId) === worker
        && worker.status === 'connected' && !worker.mutating && !worker.stopping
        && worker.rpc === rpc && worker.state?.sessionId === sessionId;
      if (!current()) throw new Error('Session changed');
      worker.operations++;
      try {
        const result = await rpc.request('desktop_plugin_role_revoke', { roleId, sessionId }, 10000);
        if (!current() || result?.revoked !== true) throw new Error('Plugin role revocation was not confirmed');
      } finally { worker.operations--; }
      return;
    }
    case 'saveSubagentRole': {
      if (!runtimeManifest.patches?.includes('desktop-subagent-role-models')) throw new Error('Unsupported subagent role settings');
      const current = await viewSnapshot(undefined, false);
      return subagentRoleStore.save(args[0], args[1], current.models, runtimeManifest.patches?.includes('desktop-subagent-model-only'));
    }
    case 'saveCompactionSettings': {
      if (!runtimeV030 && args[0]?.option) throw new Error('Unsupported runtime setting');
      const result = await admin.request('save_compaction_settings', { update: args[0] });
      if (!runtimeV030) delete result.runtimeOptions;
      return result;
    }
    case 'webSearchSettings': return webSearchSettings(authData);
    case 'modelServicesSettings': return readRoutingSettings();
    case 'saveModelServices': {
      if (transition || undoBusy || quitting || quitPending || updateInstalling || providerSettingsPending
        || providerApplyFailed || officialAccountChanging || providerApplication) throw new Error('model-services:busy');
      const next = saveModelServices(authData, args[0], currentRoutingModels());
      const previousPolicy = modelServicesSettings(authData).policy;
      const nextPolicy = modelServicesSettings(next).policy;
      const sharingRemoved = previousPolicy.share.some(source => !nextPolicy.share.includes(source));
      const changes = textBindingChanges(authData, next);
      await vault.save(next);
      sessionTitles.cancelPending();
      authData = next;
      for (const request of suggestionRequests.values()) request.controller.abort();
      appliedAuthData = { ...appliedAuthData, [MODEL_SERVICES_FIELD]: next[MODEL_SERVICES_FIELD] };
      predictedTurns.reset(predictionScope(appliedAuthData));
      if (sharingRemoved) {
        frontendBroker.invalidate();
        pluginFrontends?.invalidate();
        pluginHosts.invalidateAccount();
      } else if (changes.changed) {
        frontendBroker.textBindingsChanged(changes.lost);
        pluginHosts.invalidateTextBindings(changes.lost);
      }
      emit({ type: 'desktop_suggestions', flags: suggestionFlags(appliedAuthData) });
      return routingEditorSettings(authData, currentRoutingModels());
    }
    case 'saveWebSearch': {
      if (transition || undoBusy || quitting || quitPending || updateInstalling) throw new Error('web-search:busy');
      const next = saveWebSearch(authData, args[0], args[1]);
      await vault.save(next);
      authData = next;
      return webSearchSettings(authData);
    }
    case 'speechSettings':
      return speechSettings(authData, appliedAuthData, settingsMutation || providerSettingsPending || providerApplyFailed);
    case 'saveSpeech':
    case 'acknowledgeSpeech': {
      if (speechSaving || settingsMutation || capabilityGate.active || transition || undoBusy || quitting || quitPending || updateInstalling)
        throw new Error('Settings operation in progress');
      speechSaving = true;
      try {
        speech.cancel();
        mobileSpeech.cancel();
        const next = method === 'saveSpeech' ? saveSpeech(authData, args[0], args[1], args[2]) : acknowledgeSpeech(authData, args[0]);
        await vault.save(next);
        authData = next;
        return speechSettings(authData, appliedAuthData, providerSettingsPending || providerApplyFailed);
      } finally { speechSaving = false; }
    }
    case 'realtimeVoice': {
      if (surface !== 'main') throw new Error('Unavailable');
      const credential = appliedAuthData.step, generation = rendererGenerations.get(window.webContents.id);
      return realtimeVoice.invoke(args[0], appliedAuthData, () => Boolean(credential === appliedAuthData.step
        && rendererGenerations.get(window.webContents.id) === generation && window.isVisible()
        && !settingsMutation && !transition && !providerSettingsPending && !providerApplyFailed
        && !quitting && !quitPending && !updateInstalling));
    }
    case 'beginSpeech': {
      const owner = args[0];
      const currentScope = () => {
        if (owner !== undefined) {
          if (surface !== 'main' || !owner || ![owner.binding, owner.taskId, owner.attemptId, owner.generation]
            .every(v => typeof v === 'string' && v.length)) return undefined;
          try { return workerHost.nativeRuntime(owner.binding, owner.taskId, owner.attemptId, owner.generation); }
          catch { return undefined; }
        }
        return sessionDraft ? `draft:${sessionDraft.id}`
        : runtimes.active?.state?.sessionId ? `runtime:${runtimes.active.id}:${runtimes.active.state.sessionId}` : undefined;
      };
      const scope = currentScope();
      const configuration = authData[SPEECH_FIELD], credential = appliedAuthData.step;
      const generation = rendererGenerations.get(window.webContents.id);
      const current = () => Boolean(scope && scope === currentScope()
        && configuration === authData[SPEECH_FIELD] && credential === appliedAuthData.step
        && rendererGenerations.get(window.webContents.id) === generation && window.isVisible()
        && !speechSaving && !settingsMutation && !capabilityGate.active && !transition && !providerSettingsPending
        && !providerApplyFailed && !quitting && !quitPending && !updateInstalling);
      return speech.begin(authData, appliedAuthData, current);
    }
    case 'transcribeSpeech': return speech.transcribe(args[0], args[1], args[2]);
    case 'finishSpeech': return speech.finish(args[0]);
    case 'cancelSpeech':
      speech.cancel(text(args[0], 80)); return;
    case 'sessionInstructions': {
      if (surface !== 'main') throw new Error('Unavailable');
      const [target, update] = args;
      let local: string, loaded: string[] | undefined;
      let current: () => boolean;
      if (typeof target?.taskId === 'string') {
        const index = workerHost.index();
        const row = index.rows.find(r => r.taskId === target.taskId && r.attemptId === target.attemptId);
        current = () => {
          const latest = workerHost.index();
          return !!latest.accountBinding && latest.accountBinding === target.binding && latest.rows.some(r =>
            r.taskId === target.taskId && r.attemptId === target.attemptId && r.generation === target.generation);
        };
        if (!row || !current()) throw new Error('worker:stale');
        local = `native:${row.taskId}`;
        loaded = row.nativePhase === 'active' && row.generation
          ? workerHost.nativeRuntime(target.binding, row.taskId, row.attemptId, row.generation).read(row.generation).instructionNames
          : workerHost.loadedInstructions(row.taskId);
      } else {
        const w = runtimes.active;
        if (!w || w.id !== target?.runtimeId || !w.state?.sessionId || w.state.sessionId !== target.sessionId)
          throw new Error('Session changed');
        local = `coding:${w.state.sessionId}`;
        current = () => runtimes.active === w && w.state?.sessionId === target.sessionId;
        loaded = w.instructionNames;
        if (update) outdatedInstructions.add(w);
      }
      if (update) await instructionModules.select(local, update.ids, update.revision, current);
      const { choices, revision, automatic } = await instructionModules.resolve({ local });
      if (!current()) throw new Error('Session changed');
      return { loaded, choices, revision, automatic };
    }
    case 'instructionModules':
    case 'saveInstructionModules': {
      if (surface !== 'main') throw new Error('Unavailable');
      if (method === 'instructionModules') return instructionModules.read();
      const saved = await instructionModules.save(args[0], args[1]);
      for (const worker of runtimes.workers.values()) outdatedInstructions.add(worker);
      return saved;
    }
    case 'globalInstructions': return globalInstructions.read();
    case 'saveGlobalInstructions': {
      const saved = await globalInstructions.save(args[0], args[1]);
      // Resident conversations keep their context; new sessions must not reuse older empty workers.
      if (saved.revision !== args[1]) for (const worker of runtimes.workers.values()) outdatedInstructions.add(worker);
      return saved;
    }
    case 'settings': {
      const cwd = sessionDraft ? sessionDraft.workspace && primaryWorkspace(sessionDraft.workspace)
        : runtimes.active?.cwd ?? (preferences.workspace && primaryWorkspace(preferences.workspace));
      const settings = await admin.request('settings', { cwd: cwd ?? app.getPath('documents') });
      return { ...settings, runtimeV030, account: { ...settings.account, sessionStatus: vault.status(), savedChannel: vault.savedChannel() }, providers: providerInfos(authData) };
    }
    case 'networkSettings': return network.settings();
    case 'testNetwork': return network.probe(args[0]);
    case 'saveNetwork': {
      await guardIdle();
      if (providerTestController || discoveringProviders) throw new Error('Provider request in progress');
      const next = validateNetwork(args[0]);
      const previous = network.settings();
      await network.apply(next);
      const previousPreference = preferences.network;
      preferences.network = next;
      try { await savePreferences(); }
      catch (error) {
        preferences.network = previousPreference;
        await network.apply(previous);
        throw error;
      }
      return network.settings();
    }
    case 'discoverProviderModels': {
      if (!runtimeV030 && args[0]?.api === 'google-generative-ai') throw new Error('Unsupported runtime API');
      discoveringProviders++;
      try { return await discoverProviderModels(authData, args[0], args[1], providerFetch, modelCatalog); }
      finally { discoveringProviders--; }
    }
    case 'cancelProviderTest': providerTestController?.abort(); return;
    case 'testProvider': {
      if (!runtimeV030 && args[0]?.api === 'google-generative-ai') throw new Error('Unsupported runtime API');
      if (providerTestController) throw new Error('Provider test already in progress');
      const controller = new AbortController();
      providerTestController = controller;
      try { return await testProvider(authData, args[0], args[1], args[2], controller.signal, providerFetch); }
      finally { if (providerTestController === controller) providerTestController = undefined; }
    }
    case 'saveProvider':
    case 'deleteProvider': {
      const previous = authData;
      if (!runtimeV030 && method === 'saveProvider' && args[0]?.api === 'google-generative-ai') throw new Error('Unsupported runtime API');
      const next = method === 'saveProvider' ? saveProviderAuth(previous, args[0], args[1]) : deleteProviderAuth(previous, args[0]);
      if (providerApplyFailed) throw new Error('provider:failed');
      const changes = analyzeProviderImpact(appliedAuthData, next);
      const sensitive = needIdleBeforeProviderSave(appliedAuthData, next);
      const impact = sensitive ? 'routing' : changes.some(change => change.kinds.some(kind => kind !== 'display'))
        ? 'catalog' : changes.length ? 'display' : 'none';
      const commit = async () => {
        await vault.save(next);
        authData = next;
        savedProviderVersion++;
        providerImpact = impact;
        if (impact === 'catalog' || sensitive || projectedVersion === undefined) providerWait = [];
        providerSettingsPending = true;
      };
      if (sensitive) {
        await applyProviderSettings(commit);
        if (authData !== next) throw new Error('provider:requires-idle');
        return snapshot();
      }
      await commit();
      if (impact === 'display' || impact === 'none') {
        appliedAuthData = next;
        if (projectedVersion !== undefined) projectedVersion = savedProviderVersion;
        else {
          appliedProviderVersion = savedProviderVersion;
          providerSettingsPending = false;
        }
        emit({ type: 'desktop_sessions_changed' });
        return snapshot();
      }
      await applyProviderSettings();
      return snapshot();
    }
    case 'cancelLogin': return admin.request('cancel_login');
    case 'savedChannel':
    case 'login':
    case 'logout': {
      const login = method !== 'logout';
      const revision = method === 'savedChannel' ? text(args[1], 64) : undefined;
      if (revision !== undefined) {
        if (surface !== 'main') throw new Error('Account settings require the main window');
        vault.requireSaved(revision);
        if (args[0] === 'forget') {
          savedAllowance.cancel();
          await vault.forget(revision);
          savedAllowance.cached();
          return { remotePaused: false };
        }
        if (args[0] !== 'activate') throw new Error('Invalid channel action');
      }
      const credentials = method === 'login' ? { profile: text(args[0], 40), key: args[1] === undefined ? undefined : text(args[1], 4096) } : undefined;
      const targets = [...runtimes.workers.values()].filter(worker => worker.remoteAttached).map(worker => ({
        worker, name: worker.state?.sessionName || basename(worker.cwd),
      }));
      const maintenance = await pauseRemoteForAccountChange(targets, remote,
        () => guardIdle({ previewRemotePause: targets.length > 0 }), () => guardIdle());
      let remotePaused = false, enteredAccountChange = false;
      try {
        remotePaused = await maintenance.requireReselection();
        accountAllowance.cancel();
        savedAllowance.cancel();
        // Applying pending provider settings can already replace workers and routes.
        enteredAccountChange = providerSettingsPending;
        await applyProviderSettings();
        if (providerSettingsPending) throw new Error('Provider changes have not been applied');
        enteredAccountChange = true;
        officialAccountChanging = true;
        projectMemory.revoke();
        try {
          if (revision !== undefined) {
            await persistAuth(vault.activation(revision), { activate: revision });
          } else {
            const next = login ? await admin.request('login', { ...credentials, includeSession: true }, 300000)
              : { credentials: await admin.request('logout') };
            // Older staged helpers return the provider map directly.
            const providers = next.credentials ?? next;
            await persistAuth(withPluginHostAccount(mergeRuntimeAuth(authData, providers)),
              { session: login && next.credentials ? next.accountSession : undefined, retainOther: login });
          }
          routingCatalog = undefined;
          predictedTurns.reset(predictionScope(authData));
          appliedAuthData = authData;
        } finally {
          officialAccountChanging = false;
          await resumeWorkerAccount();
        }
        await admin.stop();
        admin.start(nodePath, join(runtimeRoot, 'admin.mjs'), dataRoot, authEnvironment());
        const current = runtimes.active;
        const draft = sessionDraft;
        await runtimes.stopAll();
        if (draft) await beginSession(draft.workspace);
        else if (current) {
          // Empty runtimes advertise a future history path before the first persisted turn.
          const sessionPath = login && current.state?.sessionFile && existsSync(current.state.sessionFile)
            ? current.state.sessionFile : undefined;
          if (!sessionPath && (isTaskWorktreePath(current.cwd) || preferences.workspaceSessionWorktrees?.[current.state?.sessionId ?? '']))
            await beginSession(preferences.workspace);
          else await connect(current.cwd, sessionPath, false, false, 'main',
            isTaskWorktreePath(current.cwd) ? current.state?.sessionId : undefined, workerProject(current) ?? null, current.state?.sessionId);
        }
        emit({ type: 'desktop_view_changed', surface: 'mini', restorePresentation: true });
        return { remotePaused };
      } catch (error) {
        if (remotePaused && enteredAccountChange) {
          void crashLog.record('account-remote-change', new Error('Account change did not finish; Remote remains paused'));
          throw new Error('account-remote:remote-paused:');
        }
        throw error;
      } finally { await maintenance.finish(!remotePaused && !enteredAccountChange); }
    }
    case 'capabilityCatalog': {
      if (settingsMutation || updateInstalling || quitting || quitPending) throw new Error('Shared settings operation in progress');
      const catalog = await capabilityService.catalog();
      await localPluginWatch.reconcile(catalog.marketplaces);
      return catalog;
    }
    case 'draftSkills': {
      if (settingsMutation || updateInstalling || quitting || quitPending) throw new Error('Shared settings operation in progress');
      return capabilityService.draftSkills();
    }
    case 'hookSettings': return hooks.settings();
    case 'hookSaveUser': return hooks.saveUser(args[0]);
    case 'hookSetEnabled': return hooks.setEnabled(args[0]);
    case 'hookPreviewProject': {
      const project = text(args[0], 64);
      return hooks.previewProject(project, await hookProjects.proposal(project));
    }
    case 'hookImportProject': {
      const project = text(args[0], 64), revision = text(args[1], 64);
      return hooks.importProject(project, await hookProjects.proposal(project), revision);
    }
    case 'hookPluginSettings': return hooks.pluginSettings(await hookPluginRef(args[0]));
    case 'hookSetPluginEnabled': {
      const input = args[0];
      return hooks.setPluginEnabled({ ref: await hookPluginRef(input?.ref),
        projectRef: input?.projectRef, ruleId: input?.ruleId, revision: input?.revision, enabled: input?.enabled });
    }
    case 'hookProgress': {
      if (args[1] !== 'progress') throw new Error('hooks:invalid-view');
      return hooks.progress(await hookPluginRef(args[0]), args[1], text(args[2], 64));
    }
    case 'hookRuntimeSettings': return hookRuntime.settings();
    case 'hookRuntimePluginSettings': return hookRuntime.pluginSettings(await hookPluginRef(args[0]));
    case 'hookRuntimePanel': return hookRuntime.panel(await hookPluginRef(args[0]), text(args[1], 64));
    case 'hookRuntimeAuthorize': {
      const input = args[0];
      if (!hookObject(input)) hookFail('invalid-input');
      return hookRuntime.authorizePlugin(input, await hookPluginRef(input.ref), hookGrantAuthority(hookAdminCurrent));
    }
    case 'hookRuntimeDisable': {
      const [key, revision] = args, ui = hookAdminDialog(hookAdminCurrent);
      ui.active();
      const settings = await hookRuntime.settings();
      const row = settings.grants.find(item => item.key === key && item.revision === revision);
      if (!row) hookFail('stale');
      if (row.protection) {
        const project = settings.projects.find(item => item.ref === row.projectRef);
        const label = project ? JSON.stringify(project.label) : ui.zh ? '项目已不可用' : 'Project unavailable';
        await ui.confirm(ui.zh ? '关闭此项目的强制保护？' : 'Disable required protection for this project?',
          `${label}\n${ui.zh ? '项目引用' : 'Project reference'}: ${row.projectRef}\n${JSON.stringify(row.name)} / ${row.scope.id}\n${row.scope.on}`);
      }
      ui.active();
      return hookRuntime.disable(key, revision, ui.active);
    }
    case 'hookLocalChoose': {
      if (!hookExecutionAvailable) hookFail('unavailable');
      const path = await hookAdminDialog(hookAdminCurrent).pick('script');
      return path ? hookRuntime.chooseLocal(path, args[0]) : null;
    }
    case 'hookLocalAuthorize': return hookRuntime.authorizeLocal(args[0], hookGrantAuthority(hookAdminCurrent));
    case 'hookRuntimeAddResource': {
      if (!hookExecutionAvailable) hookFail('unavailable');
      const draft = parseHookResourceDraft(args[0]), ui = hookAdminDialog(hookAdminCurrent), epoch = hookRuntime.epoch;
      const project = await hookProjectLabel(draft.projectRef);
      const root = await hookProjects.authorizedRoot(draft.projectRef);
      if (!root) hookFail('untrusted-project');
      const identity = { id: randomUUID(), revision: randomUUID() };
      let resource: HookResource;
      if (draft.kind === 'command.runRecipe') {
        const path = await ui.pick('executable');
        if (!path) hookFail('cancelled');
        const receipt = await inspectHookExecutable(path, AbortSignal.timeout(4_000)).catch(() => hookFail('invalid-executable'));
        try { hookRunners.validateRecipe(receipt.executable, draft.args, root); }
        catch { hookFail('invalid-arguments'); }
        resource = { ...draft, ...identity, ...receipt };
        await ui.confirm(ui.zh ? '保存此固定命令配方？' : 'Save this fixed command recipe?',
          [ui.zh ? '命令以本机用户运行，可能运行此项目的代码；它不在系统沙箱内。'
            : 'The command runs as your user and may execute project code. It is not an OS sandbox.',
          `${JSON.stringify(project)}\n${JSON.stringify(root)}`, JSON.stringify([resource.executable, ...resource.args]),
          `SHA-256: ${receipt.sha256}`].join('\n\n'));
      } else {
        resource = { ...draft, ...identity };
        await ui.confirm(ui.zh ? '保存此固定 HTTP 接收地址？' : 'Save this fixed HTTP destination?',
          `${JSON.stringify(project)}\nPOST ${resource.url}\n${JSON.stringify(resource.fields)}\n\n${ui.zh
            ? '只发送已批准的结构化字段；不跟随重定向。' : 'Only approved structured fields are sent. Redirects are not followed.'}`);
      }
      return hookRuntime.addResource(resource, epoch);
    }
    case 'hookRuntimeRemoveResource': {
      hookAdminDialog(hookAdminCurrent).active();
      return hookRuntime.removeResource(args[0], args[1]);
    }
    case 'capabilitySkillDetail':
    case 'capabilitySkillFile': {
      if (settingsMutation || updateInstalling || quitting || quitPending) throw new Error('capability:busy');
      try {
        return await (method === 'capabilitySkillDetail'
          ? capabilityService.skillDetail(args[0])
          : capabilityService.skillFile(args[0], args[1]));
      } catch (error) { throw new Error(`capability:${capabilityFailureCode(error)}`); }
    }
    case 'pluginDesktopCatalog': {
      if (settingsMutation || updateInstalling || quitting || quitPending) throw new Error('Shared settings operation in progress');
      return capabilityService.desktopCatalog();
    }
    case 'pluginUpdatePreflight': return pluginUpdates.preflight(args[0]);
    case 'pluginUpdateOperation': return pluginUpdates.latest(args[0]?.pluginId);
    case 'pluginUpdateApply': return pluginUpdates.apply(args[0]);
    case 'pluginRemovalPreflight': return pluginRemovals.preflight(args[0]);
    case 'pluginRemovalOperation': return pluginRemovals.latest(args[0]?.pluginId);
    case 'pluginRemovalApply': return pluginRemovals.apply(args[0]);
    case 'pluginRemovalWait': return pluginRemovals.waitForRemoval(args[0]);
    case 'pluginRemovalCancelWait': return pluginRemovals.cancelRemovalWait(args[0]);
    case 'pluginReloadStart': return pluginReloads.start(args[0]);
    case 'pluginReloadPreview': return pluginReloads.preview(args[0]);
    case 'pluginReloadApply': return pluginReloads.apply(args[0]);
    case 'pluginReloadState': return pluginReloads.state(args[0]);
    case 'pluginReloadCancel': return pluginReloads.cancel(args[0]);
    case 'pluginWindowOpen': {
      if (quitting || quitPending || settingsMutation) throw new Error('capability:busy');
      const plugin = await capabilityService.desktop(args[0]?.ref);
      await pluginWindows!.open(plugin);
      return;
    }
    case 'pluginWebuiService':
    case 'pluginWebuiOpen': {
      if (surface !== 'main') throw new Error('capability:invalid-input');
      const blocked = () => quitting || quitPending || settingsMutation || updateInstalling || capabilityGate.active;
      if (blocked()) throw new Error('capability:busy');
      try {
        if (method === 'pluginWebuiService') return await capabilityService.webuiControl(args[0]);
        const input = args[0];
        if (!input || typeof input.ref !== 'string' || !Number.isSafeInteger(input.context)
          || Object.keys(input).some(key => key !== 'ref' && key !== 'context'))
          throw new Error('capability:invalid-input');
        const dock = pluginSidebar;
        if (!dock) throw new Error('capability:webui-panel-failed');
        const parent = window, generation = rendererGenerations.get(parent.webContents.id);
        const context = input.context;
        dock.assertContext(context);
        const target = await capabilityService.webuiOpen(input.ref);
        if (blocked()) throw new Error('capability:busy');
        const current = () => !blocked() && pluginSidebar === dock && !parent.isDestroyed()
          && rendererGenerations.get(parent.webContents.id) === generation;
        const attach = frontendAttachment(input.ref, target, 'managed:webui', target.title, target.host);
        return await dock.openWebui(context, target, current, WebContentsView,
          attach && { preload: join(__dirname, 'plugin-frontend-preload.cjs'), attach });
      } catch (error) { throw new Error(`capability:${capabilityFailureCode(error)}`); }
    }
    case 'pluginFrontend': {
      if (surface !== 'main' || !pluginFrontends) throw new Error('capability:invalid-input');
      const input = args[0] as PluginFrontendAction | undefined;
      if (!input || typeof input !== 'object' || Array.isArray(input)
        || typeof input.ref !== 'string' || !input.ref || input.ref.length > 80)
        throw new Error('capability:invalid-input');
      const only = (...keys: string[]) => Object.keys(input).every(key => key === 'ref' || key === 'action' || keys.includes(key));
      const frontends = pluginFrontends;
      try {
        if (input.action === 'list' && only()) return frontends.list(capabilityService.frontendOwner(input.ref));
        if (input.action === 'close-all' && only()) return frontends.close(capabilityService.frontendOwner(input.ref));
        if (input.action === 'close' && only('id') && typeof input.id === 'string' && input.id.length <= 80)
          return frontends.close(capabilityService.frontendOwner(input.ref), input.id);
        if (input.action !== 'open' || !only('entry', 'surface', 'context')
          || typeof input.entry !== 'string' || !input.entry || input.entry.length > 64
          || !['sidebar', 'window', 'floating'].includes(input.surface)
          || (input.surface === 'sidebar' ? !Number.isSafeInteger(input.context) : input.context !== undefined))
          throw new Error('capability:invalid-input');
        const blocked = () => quitting || quitPending || settingsMutation || updateInstalling || capabilityGate.active;
        if (blocked()) throw new Error('capability:busy');
        const parent = window, generation = rendererGenerations.get(parent.webContents.id);
        const revision = frontends.revision;
        const context = input.context;
        const dock = pluginSidebar;
        const assertContext = () => {
          if (context === undefined) return;
          if (!dock) throw new Error('capability:frontend-context');
          dock.assertContext(context);
        };
        assertContext();
        const target = await capabilityService.frontendTarget(input.ref, input.entry);
        const current = () => {
          if (blocked() || parent.isDestroyed() || frontends.revision !== revision
            || rendererGenerations.get(parent.webContents.id) !== generation) return false;
          assertContext();
          return true;
        };
        if (!current()) throw new Error('capability:stale');
        const sidebar = context === undefined ? undefined : dock!.sidebar(context);
        return await frontends.open(target, input.surface, parent, current, sidebar,
          frontendAttachment(input.ref, target, `static:${target.entry.id}`, `${target.plugin} · ${target.entry.title}`, target.entry.host, input.surface));
      } catch (error) { throw new Error(`capability:${capabilityFailureCode(error)}`); }
    }
    case 'pluginDocument': {
      if (settingsMutation) throw new Error('capability:busy');
      try { return await capabilityService.document(args[0]); }
      catch (error) { throw new Error(error instanceof Error && /^capability:[a-z-]+$/u.test(error.message) ? error.message : 'capability:operation-failed'); }
    }
    case 'pluginConnectionState':
    case 'pluginConnectionChooseProfile':
    case 'pluginConnectionForgetProfile': {
      if (settingsMutation || quitting || quitPending) throw new Error('capability:busy');
      const ref = args[0]?.ref;
      try {
        const key = await capabilityService.connection(ref);
        if (method === 'pluginConnectionChooseProfile') {
          const selected = await dialog.showOpenDialog(window, {
            title: preferences.language === 'zh' ? '选择 Agent profile 目录' : 'Choose an agent profile directory',
            properties: ['openDirectory'],
          });
          if (selected.canceled || !selected.filePaths[0]) return null;
          if (settingsMutation || quitting || quitPending) throw new Error('capability:busy');
          if (await capabilityService.connection(ref) !== key) throw new Error('capability:stale');
          await pluginConnections.choose(key, selected.filePaths[0]);
        } else if (method === 'pluginConnectionForgetProfile') {
          await pluginConnections.choose(key, null);
        }
        const state = await pluginConnections.snapshot(key);
        if (await capabilityService.connection(ref) !== key) throw new Error('capability:stale');
        return state;
      } catch (error) {
        throw new Error(error instanceof Error && /^capability:[a-z-]+$/u.test(error.message)
          ? error.message : 'capability:operation-failed');
      }
    }
    case 'pluginRepositoryInfo': {
      if (settingsMutation) throw new Error('capability:busy');
      try { return await capabilityService.repositoryInfo(args[0]); }
      catch (error) { throw new Error(error instanceof Error && /^capability:[a-z-]+$/u.test(error.message) ? error.message : 'capability:operation-failed'); }
    }
    case 'pluginConfiguration':
    case 'pluginSaveConfiguration': {
      if (method === 'pluginConfiguration' && settingsMutation) throw new Error('capability:busy');
      try { return await capabilityService.configuration(args[0], method === 'pluginSaveConfiguration' ? args[0] : undefined); }
      catch (error) { throw new Error(error instanceof Error && /^capability:[a-z-]+$/u.test(error.message) ? error.message : 'capability:operation-failed'); }
    }
    case 'pluginChoosePath': {
      if (settingsMutation) throw new Error('capability:busy');
      const input = args[0];
      if (!input || typeof input.ref !== 'string' || typeof input.field !== 'string') throw new Error('capability:invalid-input');
      const config = await capabilityService.configuration(input);
      const field = config.schema.groups.flatMap(group => group.fields).find(field => field.id === input.field && field.type === 'path');
      if (!field) throw new Error('capability:invalid-input');
      const result = await dialog.showOpenDialog(window, { title: field.label,
        properties: [field.selection === 'file' ? 'openFile' : 'openDirectory'] });
      if (result.canceled) return null;
      await capabilityService.configuration(input);
      return result.filePaths[0] ?? null;
    }
    case 'pluginPermissions': {
      const input = args[0];
      if (surface !== 'main' || typeof input?.ref !== 'string' || !input.ref || input.ref.length > 80)
        throw new Error('capability:invalid-input');
      const parent = window, generation = rendererGenerations.get(parent.webContents.id);
      const auth = appliedAuthData, worker = runtimes.active, cwd = worker?.cwd;
      const frontendWorkspace = sessionDraft?.workspace ?? cwd ?? preferences.workspace;
      const current = () => !quitting && !quitPending && !settingsMutation && !updateInstalling
        && !capabilityGate.active && !parent.isDestroyed() && rendererGenerations.get(parent.webContents.id) === generation
        && auth === appliedAuthData && worker === runtimes.active && cwd === worker?.cwd
        && frontendWorkspace === (sessionDraft?.workspace ?? cwd ?? preferences.workspace);
      if (!current()) throw new Error('capability:busy');
      try {
        return await capabilityService.withPermissionTarget(input.ref, input.action !== 'read', (owner, pkg, binding) => {
          const account = pluginHostAccount(auth)?.binding;
          return permissionPanel(input, owner, pkg, binding, pluginPolicies, {
            textChoices: textChoices(auth),
            current, account: account && { ...account, ...sharedStepRoute(auth, account) },
            agentWorkspace: cwd, workspace: frontendWorkspace ? pathKey(frontendWorkspace) : '',
            shared: !!account && sharedStepAccount(auth, { ...account, accountId: account.id }),
            invalidate: () => pluginFrontendIpc?.replacement(owner.pluginId),
            clear: () => pluginFrontendIpc!.preferences.clear(owner, current),
            clearBackground: () => pluginBackground.track(customBackground.clearPluginAdjustments(owner, current)),
            clearFiles: async area => {
              capabilityService.assertWebuiStopped(owner.pluginId);
              await webuiStorage(dataRoot, owner.instance, area, current);
            },
          }).then(async result => {
            if (input.action !== 'read') frontendBroker.changed(owner.instance, 'permissions-changed');
            if ((input.action !== 'read' || input.measure === true) && (pkg.webui?.storage || result.storage)) {
              const preferences = await pluginFrontendIpc!.preferences.usage(owner).catch(() => null);
              const running = capabilityService.managedTasks().some(task => task.pluginId === owner.pluginId);
              const measure = (area: 'data' | 'cache') => webuiStorage(dataRoot, owner.instance, area).catch(() => null);
              result.localStorage = { preferences, running,
                ...(pkg.webui?.storage && { data: await measure('data'), cache: await measure('cache') }) };
            }
            return result;
          });
        });
      } catch (error) {
        throw new Error(error instanceof Error && /^capability:[a-z-]+$/u.test(error.message) ? error.message : 'capability:operation-failed');
      }
    }
    case 'pluginHostSettings':
    case 'pluginSaveHostSettings': {
      if (method === 'pluginHostSettings' && settingsMutation) throw new Error('capability:busy');
      if (method === 'pluginSaveHostSettings') await guardIdle({ stopHost: false });
      try { return await capabilityService.hostSettings(args[0], method === 'pluginSaveHostSettings' ? args[0] : undefined); }
      catch (error) { throw new Error(error instanceof Error && /^capability:[a-z-]+$/u.test(error.message) ? error.message : 'capability:operation-failed'); }
    }
    case 'pluginHostApprove': {
      const input = args[0];
      if (surface !== 'main' || !input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => key !== 'ref' && key !== 'approvalRef' && key !== 'capability')
        || typeof input.ref !== 'string' || !input.ref || input.ref.length > 80
        || typeof input.approvalRef !== 'string' || !/^[a-f0-9]{64}$/u.test(input.approvalRef)
        || !CAPABILITIES.includes(input.capability)) throw new Error('capability:invalid-input');
      const parent = window, generation = rendererGenerations.get(parent.webContents.id);
      const current = () => !quitting && !quitPending && !settingsMutation && !updateInstalling
        && !capabilityGate.active && !parent.isDestroyed() && rendererGenerations.get(parent.webContents.id) === generation;
      if (!current()) throw new Error('capability:busy');
      try {
        const { binding } = await capabilityService.hostApprovalTarget(input.ref);
        return await pluginHosts.approve(binding, input.approvalRef, input.capability, current);
      } catch (error) {
        if (error instanceof HostClientError) {
          if (error.code === 'BUSY') throw new Error('capability:busy');
          if (error.code === 'STALE_CONTEXT' || error.code === 'CAPABILITY_UNAVAILABLE' || error.code === 'AUTHORIZATION_REQUIRED')
            throw new Error('capability:host-approval-stale');
          if (error.code === 'TIMEOUT' || error.code === 'CANCELLED') throw new Error('capability:host-approval-expired');
        }
        throw new Error(error instanceof Error && /^capability:[a-z-]+$/u.test(error.message) ? error.message : 'capability:operation-failed');
      }
    }
    case 'themeScene': {
      // Installed, validated scenes are also available for read-only appearance previews.
      return themePacks.scene(args[0]);
    }
    case 'themePoster': return themePacks.poster(args[0]);
    case 'themeImage': return themePacks.image(args[0]);
    case 'customBackgroundState': return backgroundState;
    case 'pluginBackgroundVisible': {
      const view = surface === 'mini' ? miniChat?.window : window;
      return !!view && !view.isDestroyed() && view.isVisible() && !view.isMinimized();
    }
    case 'pluginBackgroundImage': {
      const image = pluginBackground.image(args[0]);
      if (!image) throw new Error('custom-background:stale-image');
      return image;
    }
    case 'pluginBackgroundFailed':
      return surface === 'main' && pluginBackground.clear(state => state.revision === args[0]);
    case 'pluginBackgroundRestore': {
      if (surface !== 'main') throw new Error('custom-background:invalid-input');
      pluginBackground.clear(state => state.revision === args[0]);
      return backgroundState;
    }
    case 'customBackgroundImage': {
      try { return await customBackground.image(args[0]); }
      catch (error) {
        if (!capabilityGate.active) publishCustomBackground();
        throw error;
      }
    }
    case 'customBackgroundImport': {
      assertCustomBackgroundWritable();
      const selected = await dialog.showOpenDialog(window, {
        title: preferences.language === 'zh' ? '选择背景图片' : 'Choose background image',
        properties: ['openFile'], filters: [{ name: 'PNG / JPEG', extensions: ['png', 'jpg', 'jpeg'] }],
      });
      if (selected.canceled || !selected.filePaths[0]) return null;
      if (selected.filePaths.length !== 1) throw new Error('Invalid background selection');
      return changeCustomBackground(() => customBackground.importFile(selected.filePaths[0]));
    }
    case 'customBackgroundSave': {
      const input = args[0];
      if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => key !== 'patch' && key !== 'pluginRevision')) throw new Error('Invalid background settings');
      if (input.pluginRevision !== undefined) {
        assertCustomBackgroundWritable();
        const patch = validateBackgroundPatch(input.patch);
        if (patch.enabled === false) pluginBackground.clear(state => state.revision === input.pluginRevision);
        else await pluginBackground.update(input.pluginRevision, patch);
        return backgroundState;
      }
      return changeCustomBackground(() => customBackground.save(input.patch));
    }
    case 'customBackgroundRemove': return changeCustomBackground(() => customBackground.remove());
    case 'capabilityMutate': {
      let mutation = args[0];
      if (mutation?.action === 'marketplace-local') {
        const { mode, name, enabled } = mutation;
        mutation = { action: 'marketplace-local', mode, name, enabled };
        if (mode === 'open') {
          const folder = await localPluginDirectory(dataRoot);
          if (folder === join(app.getPath('userData'), 'local-plugins')) await mkdir(folder, { recursive: true });
          if (pathKey(await realpath(folder)) !== pathKey(folder) || !(await stat(folder)).isDirectory())
            throw new Error('capability:invalid-path');
          if (await shell.openPath(folder)) throw new Error('capability:operation-failed');
          return { warnings: [] };
        }
        if (mode === 'bind' || mode === 'folder' || mode === 'choose-directory') {
          const result = await dialog.showOpenDialog(originWindow(), { properties: ['openDirectory'] });
          if (result.canceled || !result.filePaths[0]) return { warnings: [] };
          mutation.path = result.filePaths[0];
        }
      }
      try { return await capabilityGate.run(async () => {
        markCapabilityPhase?.('idle-check');
        let refreshThemes = false;
        const result = await capabilityService.mutate(mutation, async policy => {
          refreshThemes = policy.scope === 'theme'
            || ['plugin-install', 'plugin-remove', 'plugin-update'].includes(args[0]?.action);
          const release = await capabilityGate.guard(policy, {
            assertAvailable: () => {
              if (settingsMutation || undoBusy || transition || updateInstalling || quitting || quitPending)
                throw new Error('Shared settings operation in progress');
            },
            acquireRuntime: acquirePluginRuntimeMutation,
            assertIdle: () => guardIdle({ stopHost: false, resources: true,
              verifyState: policy.pluginId !== undefined }),
            assertResource: async id => {
              markCapabilityPhase?.('resource-check');
              await assertPluginUnused(id, runtimes);
            },
          });
          markCapabilityPhase?.('mutation');
          return release;
        });
        if (mutation.action === 'marketplace-local' || mutation.action === 'marketplace-remove')
          await localPluginWatch.reconcile();
        if (refreshThemes) {
          markCapabilityPhase?.('theme-refresh');
          await refreshThemePacks();
          window.webContents.send('runtime-event', { type: 'desktop_theme_packs', packs: themePacks.packs, preferences });
        }
        return result;
      }); } finally {
        emit({ type: 'desktop_plugin_catalog_changed' });
      }
    }
    case 'skillMigrationScan': {
      if (quitting || quitPending) throw new Error('Application is closing');
      if (args[0] !== undefined) {
        if (!hasLocalSkills(args[0])) throw new Error('Invalid Skills source');
        return capabilityService.scanSkillMigration(localSkillRoots(args[0]));
      }
      const selection = await dialog.showOpenDialog(window, { properties: ['openDirectory'],
        title: preferences.language === 'zh' ? '选择 Skills 来源目录' : 'Choose a Skills source directory' });
      if (selection.canceled || !selection.filePaths[0]) return null;
      return capabilityService.scanSkillMigration(selection.filePaths[0]);
    }
    case 'skillMigrationPreview': return capabilityService.previewSkillMigration(args[0]);
    case 'skillMigrationFile': return capabilityService.fileSkillMigration(args[0], args[1], args[2]);
    case 'skillMigrationApply': {
      await guardIdle({ stopHost: false });
      const result = await capabilityService.applySkillMigration(args[0]);
      if (result.some(item => item.status === 'imported')) emit({ type: 'desktop_plugin_catalog_changed' });
      return result;
    }
    case 'capabilityImportSkill': {
      await guardIdle({ stopHost: false });
      const selected = await dialog.showOpenDialog(window, { properties: ['openDirectory'],
        title: preferences.language === 'zh' ? '导入 Skill 文件夹' : 'Import Skill folder' });
      if (selected.canceled || !selected.filePaths[0]) return null;
      await guardIdle({ stopHost: false });
      return capabilityService.importSkill(selected.filePaths[0]);
    }
    case 'saveMcp': {
      await guardIdle({ stopHost: false }); const name = text(args[0], 80);
      if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error('Use letters, numbers, underscores or hyphens for the server name');
      const raw = args[1]; let config: Record<string, unknown> | null = null;
      if (raw !== null) {
        config = { enabled: raw.enabled !== false };
        if (raw.url) { const url = new URL(text(raw.url, 2048)); if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid HTTP server URL'); config.url = url.href; config.command = undefined; config.args = undefined; }
        else { config.command = text(raw.command, 2048); if (!config.command) throw new Error('Command required'); if (!Array.isArray(raw.args) || raw.args.length > 100) throw new Error('Arguments must be an array'); config.args = raw.args.map((a: unknown) => text(a, 4096)); config.url = undefined; }
        if (raw.cwd) config.cwd = text(raw.cwd, 2048);
      }
      const secrets: Record<string, string> = {};
      if (args[2]) for (const [k, v] of Object.entries(args[2])) { if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error('Invalid environment name'); secrets[k] = text(v, 8192); }
      pluginHosts.invalidate();
      await admin.request('mcp', { name, config, secrets }); return null;
    }
    case 'preferences': {
      const patch = args[0] ?? {};
      if (patch.autoGenerateSessionTitles !== undefined && typeof patch.autoGenerateSessionTitles !== 'boolean')
        throw new Error('Invalid automatic session title preference');
      const titleModel = patch.sessionTitleModel === null ? null : titleModelIdentity(patch.sessionTitleModel);
      if (patch.sessionTitleModel !== undefined && titleModel !== null
        && (!titleModel || !titleModelProviders(providerInfos(authData))
          .some(provider => provider.id === titleModel.provider && provider.models.some(model => model.id === titleModel.id))))
        throw new Error('Session title model unavailable');
      const notificationPatch = notificationPreferencePatch(patch);
      const panelPatch = panelPreferencePatch(patch);
      const rightRail = patch.rightRail === undefined ? undefined : validateRightRailLayout(patch.rightRail);
      const interfaceSettings = patch.interfaceSettings === undefined ? undefined : validateInterfaceSettings(patch.interfaceSettings);
      const colorPatch = themePreferencePatch(patch);
      const favoriteModels = patch.modelFavorite === undefined ? undefined
        : changeFavoriteModel(preferences.favoriteModels, patch.modelFavorite);
      const themeBrightness = themeBrightnessPatch(patch.themeBrightness);
      if (patch.themeMotion !== undefined && typeof patch.themeMotion !== 'boolean') throw new Error('Invalid theme motion');
      if (patch.stellarTaskMap !== undefined && typeof patch.stellarTaskMap !== 'boolean') throw new Error('Invalid task map preference');
      if (patch.appearance !== undefined) {
        if (!patch.appearance || typeof patch.appearance !== 'object' || Array.isArray(patch.appearance)) throw new Error('Invalid appearance settings');
        preferences.appearance = normalizeAppearance({ ...preferences.appearance, ...patch.appearance });
      }
      const updatePatch = updatePreferences(patch);
      if (patch.filePreviewWidth !== undefined) {
        if (patch.filePreviewWidth !== 'standard' && patch.filePreviewWidth !== 'wide') throw new Error('Invalid file preview width');
        preferences.filePreviewWidth = patch.filePreviewWidth;
      }
      const sidebarPatch = validateSidebarPreferences(patch, cachedSessions(), preferences.workspaces, pathKey);
      Object.assign(preferences, colorPatch);
      if (patch.themeMotion !== undefined) preferences.themeMotion = patch.themeMotion;
      const previousTaskMap = preferences.stellarTaskMap;
      if (patch.stellarTaskMap !== undefined) preferences.stellarTaskMap = patch.stellarTaskMap;
      if (themeBrightness !== undefined) preferences.themeBrightness = themeBrightness;
      if (['zh', 'en'].includes(patch.language)) preferences.language = patch.language;
      if (patch.workspaceNames !== undefined) {
        if (!patch.workspaceNames || typeof patch.workspaceNames !== 'object' || Array.isArray(patch.workspaceNames)) throw new Error('Invalid workspace names');
        const names: Record<string, string> = {};
        for (const [path, name] of Object.entries(patch.workspaceNames)) {
          if (!preferences.workspaces.some(workspace => pathKey(workspace) === pathKey(path))) throw new Error('Unknown workspace');
          names[pathKey(path)] = text(name, 100).trim();
        }
        preferences.workspaceNames = names;
      }
      if (patch.archivedSessionIds !== undefined) {
        if (!Array.isArray(patch.archivedSessionIds) || patch.archivedSessionIds.length > 10000) throw new Error('Invalid archive list');
        const known = new Set((await listSessions()).map(s => s.id));
        preferences.archivedSessionIds = patch.archivedSessionIds.map((id: unknown) => text(id, 200)).filter((id: string) => known.has(id));
      }
      Object.assign(preferences, sidebarPatch, updatePatch, panelPatch);
      if (interfaceSettings) preferences.interfaceSettings = interfaceSettings;
      const previousFavorites = preferences.favoriteModels;
      const previousNotifications = notificationPreferences(preferences);
      const previousRightRail = preferences.rightRail;
      const previousAutoTitles = preferences.autoGenerateSessionTitles;
      const previousTitleModel = preferences.sessionTitleModel;
      if (patch.autoGenerateSessionTitles !== undefined) {
        preferences.autoGenerateSessionTitles = patch.autoGenerateSessionTitles;
        if (!patch.autoGenerateSessionTitles) sessionTitles.cancelPending();
      }
      if (titleModel !== undefined) {
        preferences.sessionTitleModel = titleModel;
        if ((titleModel && modelKey(titleModel)) !== (previousTitleModel ? modelKey(previousTitleModel) : null))
          sessionTitles.cancelPending();
      }
      Object.assign(preferences, notificationPatch);
      if (rightRail) preferences.rightRail = rightRail;
      if (favoriteModels) preferences.favoriteModels = favoriteModels;
      try { await savePreferences(); } catch (error) {
        if (favoriteModels && preferences.favoriteModels === favoriteModels) preferences.favoriteModels = previousFavorites;
        if (rightRail && preferences.rightRail === rightRail) preferences.rightRail = previousRightRail;
        if (patch.stellarTaskMap !== undefined && preferences.stellarTaskMap === patch.stellarTaskMap)
          preferences.stellarTaskMap = previousTaskMap;
        if (patch.autoGenerateSessionTitles !== undefined && preferences.autoGenerateSessionTitles === patch.autoGenerateSessionTitles)
          preferences.autoGenerateSessionTitles = previousAutoTitles;
        if (titleModel !== undefined && preferences.sessionTitleModel === titleModel) preferences.sessionTitleModel = previousTitleModel;
        for (const key of Object.keys(notificationPatch) as (keyof typeof notificationPatch)[]) {
          if (preferences[key] === notificationPatch[key]) preferences[key] = previousNotifications[key];
        }
        throw error;
      }
      notifications.sync();
      taskbarBadge?.sync();
      pluginBackground.clear(state => !permitsPluginBackground(state.kind));
      window.setBackgroundColor(resolveTheme(preferences.theme, nativeTheme.shouldUseDarkColors, preferences.accentColor).tokens['--bg']);
      miniChat?.window?.setBackgroundColor(resolveTheme(preferences.theme, nativeTheme.shouldUseDarkColors, preferences.accentColor).tokens['--bg']);
      pluginWindows?.setBackground(resolveTheme(preferences.theme, nativeTheme.shouldUseDarkColors, preferences.accentColor).tokens['--bg']);
      emit({ type: 'desktop_preferences', preferences });
      updates.setChannel(preferences.updateChannel ?? 'preview');
      tray?.relabel();
      return preferences;
    }
    case 'copyText': {
      await clipboard.writeText(text(args[0], MAX_CLIPBOARD_TEXT_LENGTH));
      return null;
    }
    case 'images': {
      const result = await dialog.showOpenDialog(window, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] });
      if (result.canceled) return [];
      if (result.filePaths.length > MAX_IMAGES) throw new Error('Maximum 10 images');
      const images = await importSelectedAttachments(result.filePaths);
      if (images.some(item => item.kind !== 'image')) throw new Error('Unsupported image');
      return images.flatMap(item => item.kind === 'image' ? [item.content] : []);
    }
    case 'chooseAttachments': {
      const result = await dialog.showOpenDialog(originWindow(), { properties: ['openFile', 'multiSelections'] });
      if (result.canceled) return [];
      if (result.filePaths.length > MAX_ATTACHMENTS) throw new Error('Maximum 10 attachments');
      return importSelectedAttachments(result.filePaths);
    }
    case 'importFile': return importAttachment(text(args[0], 4096));
    case 'importPastedText': return pastedText.import(requireComposerOwner(args[0]), args[1]);
    case 'discardPastedText': {
      const owner = requireComposerOwner(args[0]), id = text(args[1], 80);
      return pastedText.discard(owner, id, () => composers.hasPastedText(owner, id));
    }
    case 'importClipboardImage': {
      const data = text(args[0], 14000000);
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error('Invalid image');
      const bytes = Buffer.from(data, 'base64');
      if (bytes.length > MAX_IMAGE_BYTES) throw new Error('Image exceeds 10 MiB');
      const mimeType = imageMime(bytes);
      if (!mimeType || mimeType !== args[1]) throw new Error('Unsupported image');
      return { kind: 'image', name: text(args[2], 255), content: { type: 'image', mimeType, data } };
    }
    case 'saveDiagramSvg': {
      const svg = exportableDiagramSvg(args[0]);
      const zh = preferences.language === 'zh';
      const result = await dialog.showSaveDialog(originWindow(), {
        title: zh ? '\u5bfc\u51fa SVG' : 'Export SVG',
        defaultPath: 'diagram.svg',
        filters: [{ name: 'SVG', extensions: ['svg'] }],
      });
      if (result.canceled || !result.filePath) return false;
      if (extname(result.filePath).toLowerCase() !== '.svg') throw new Error('Expected an SVG file');
      await writeFile(result.filePath, svg, 'utf8');
      return true;
    }
    case 'imageAction': {
      const action = args[0];
      if (!['copy', 'save', 'reveal'].includes(action)) throw new Error('Invalid image action');
      const { bytes, mimeType } = decodeImageUrl(args[1]);
      const image = nativeImage.createFromBuffer(bytes);
      if (image.isEmpty()) throw new Error('Invalid image');
      const name = imageFileName(text(args[2], 255), mimeType);
      if (action === 'copy') {
        await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' }) })]);
        return true;
      }
      if (action === 'save') {
        const result = await dialog.showSaveDialog(originWindow(), {
          title: preferences.language === 'zh' ? '另存为' : 'Save As',
          defaultPath: name,
          filters: [{ name: preferences.language === 'zh' ? '图片' : 'Image', extensions: [mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/webp' ? 'webp' : 'png'] }],
        });
        if (result.canceled || !result.filePath) return false;
        await writeFile(result.filePath, bytes);
      } else await deviceStorage.withImagePreviews(async () => {
        // One reusable cache file per format, rather than an unbounded export archive.
        const cacheRoot = join(app.getPath('userData'), 'cache', 'image-previews');
        await mkdir(cacheRoot, { recursive: true });
        const path = join(cacheRoot, imageFileName('image-preview', mimeType));
        await writeFile(path, bytes);
        shell.showItemInFolder(path);
      });
      return true;
    }
    case 'openFeedbackFolder': {
      const error = await shell.openPath(await prepareFeedbackDirectory(app.getPath('downloads')));
      if (error) throw new Error(error);
      return;
    }
    case 'listFeedbackTurns':
    case 'previewFeedback':
    case 'saveFeedback': {
      const runtimeId = text(args[0], 80), sessionId = text(args[1], 128);
      const owner = readingOwner();
      const selected = () => {
        const worker = runtimes.workers.get(runtimeId);
        if (!worker || !sessionId || worker.state?.sessionId !== sessionId || selectedRuntime(surface) !== runtimeId
          || selectedDraft(surface) || readingSelections.has(owner) || readingOwner() !== owner)
          throw new Error('Preview the selected conversation again');
        return worker;
      };
      const worker = selected();
      if (method === 'listFeedbackTurns') {
        const snapshot = runtimes.feedbackSnapshot(worker);
        return snapshot ? listFeedbackTurns(snapshot.messages, snapshot.history) : [];
      }
      if (method === 'saveFeedback') {
        const preview = feedbackPreview;
        if (!preview) throw new Error('Preview the conversation first');
        const destination = args[3];
        if (destination !== 'default' && destination !== 'choose') throw new Error('Invalid feedback destination');
        const saved = await preview.file.save(owner, sessionId, text(args[2], 80), async () => {
          if (destination === 'default') return defaultFeedbackPath(app.getPath('downloads'));
          const result = await dialog.showSaveDialog(originWindow(), { defaultPath: 'dfsc-feedback.json.gz' });
          return result.canceled ? undefined : result.filePath;
        }, () => {
          const snapshot = runtimes.feedbackSnapshot(selected());
          if (feedbackPreview !== preview || !snapshot?.history.positions.has(preview.leafId))
            throw new Error('Preview the conversation again');
        });
        if (saved && feedbackPreview === preview) feedbackPreview = undefined;
        return saved;
      }
      const input = args[2];
      if (typeof input?.conversation !== 'boolean' || typeof input.tools !== 'boolean') throw new Error('Invalid feedback scope');
      const focus = input.focus;
      if (focus !== undefined && focus !== 'failure' && focus !== 'current' && focus !== 'turn' && focus !== 'history')
        throw new Error('Invalid feedback event');
      const turnKey = focus === 'turn' ? text(input.turnKey, 64) : undefined;
      if (turnKey !== undefined && !/^[a-f0-9]{64}$/.test(turnKey)) throw new Error('Invalid feedback turn');
      const turnKeys = focus === 'history' ? feedbackTurnKeys(input.turnKeys) : undefined;
      const options = { errorAt: input.errorAt ? text(input.errorAt, 30) : undefined,
        expected: text(input.expected, 1000), actual: text(input.actual, 1000),
        conversation: input.conversation, tools: input.tools, focus, turnKey, turnKeys, includeBetween: input.includeBetween === true };
      const snapshot = runtimes.feedbackSnapshot(worker);
      const leafId = snapshot?.history.entryIds.at(-1);
      if (!snapshot || !leafId) throw new Error('No committed feedback history is available yet');
      const content = feedbackReport(options, snapshot.messages, { desktop: app.getVersion(),
        stepCode: bundledStepCode(runtimeManifest), platform: process.platform, arch: process.arch }, snapshot.history);
      const file = new FeedbackPreview(owner, sessionId, content);
      feedbackPreview = { file, leafId };
      return { token: file.token, content, defaultDirectory: feedbackDirectory(app.getPath('downloads')) };
    }
    case 'diagnostics': {
      const result = await dialog.showSaveDialog(window, { defaultPath: 'step-desktop-diagnostics.json' });
      if (result.canceled || !result.filePath) return false;
      const manifest = JSON.parse(await readFile(join(runtimeRoot, 'manifest.json'), 'utf8'));
      await writeFile(result.filePath, JSON.stringify({ desktop: app.getVersion(), platform: process.platform, arch: process.arch,
        runtime: manifest, status: runtimes.active?.status ?? status, replyPredictions, draftCompletions }, null, 2)); return true;
    }
    default: throw new Error('Unknown desktop operation');
  }
}
app.on('will-quit', () => {
  projectMemory.close();
  // Schedule a relaunch only after the existing shutdown flow has succeeded.
  if (restartAfterStartupQuit) { restartAfterStartupQuit = false; app.relaunch(); }
  sshWorkspace.detachAll();
  notifications.dispose(); startupWindow?.destroy(); tray?.dispose(); tray = undefined;
  localPages.dispose(); updates.dispose(); installer.dispose();
});
app.on('before-quit', event => {
  speech.cancel();
  if (quitting) return;
  event.preventDefault();
  if (quitPending) return;
  quitPending = true;
  if (workerOnly) {
    void workerHost.shutdown().then(() => network.stop()).finally(() => { quitting = true; app.quit(); });
    return;
  }
  void (async () => {
    let quitStage = 'review';
    const advanceQuit = (stage: string) => {
      quitStage = stage;
      if (traceFixtureQuit) console.error(`DFSC fixture quit stage: ${stage}`);
    };
    advanceQuit(quitStage);
    try {
      const reasons = { ...quitReasons(runtimes, transition), coldSubmissions: coldSubmissions.count };
      if (!sessionEnding && needsQuitReview(reasons) && window && !window.isDestroyed()) {
        showMainWindow();
        if (window.webContents.isCrashed() || startupCancelled) {
          const presentation = quitConfirmation(reasons, preferences.language);
          const options = {
            type: 'warning' as const, message: presentation.title,
            detail: [...presentation.items.map(item => `${item.title}\n${item.description}`), ...presentation.notes].join('\n\n'),
            buttons: [preferences.language === 'zh' ? '取消退出' : 'Cancel quit', presentation.confirm],
            defaultId: 0, cancelId: 0, noLink: true,
          };
          const result = startupCancelled ? await dialog.showMessageBox(options) : await dialog.showMessageBox(window, options);
          if (result.response !== 1) {
            quitPending = false; restartAfterStartupQuit = false;
            if (startupCancelled) startupWindow?.fail('STOP_FAILED');
            return;
          }
        } else if (!await quitReview.ask(reasons)) { quitPending = false; restartAfterStartupQuit = false; return; }
      }
      advanceQuit('capability-writer');
      detachColdNavigation('main'); detachColdNavigation('mini');
      await capabilityGate.whenIdle();
      advanceQuit('terminals');
      await terminals.stopAll();
      advanceQuit('windows');
      pluginBackground.clear();
      frontendBroker.invalidate();
      await pluginBackground.drain();
      await miniChat?.dispose();
      pluginWindows?.dispose();
      pluginFrontends?.invalidate();
      advanceQuit('session-imports');
      await sessionImports.close();
      advanceQuit('remote');
      await remote.shutdown();
      await webRemote.stop();
      advanceQuit('external-connectors');
      await workerHost.shutdown(!sessionEnding);
      await externalConnectors.shutdown();
      advanceQuit('services');
      await pluginReloads.close();
      await Promise.all([historyReaders.close(), runtimes.stopAll(), admin.stop(), capabilityService.stop(), collaboration.stop(), pluginHosts.close()]);
      await network.stop();
      advanceQuit('persistence');
      await runtimeExecution?.flush();
      await externalTasks.flush().catch(() => crashLog.record('external-connectors', new Error('External task state could not be saved')));
      await conversationTiming.flush();
      await modelSelections.flush();
      await usageEstimates.flush();
      await btwUsageLedger.flush();
      await workflowBindings.flush();
      await browser?.finishPlaywright();
      browser?.dispose();
      pluginSidebar?.dispose();
      await Promise.all([hooks.dispose(), hookRuntime.dispose()]);
      quitting = true;
      advanceQuit('app-quit');
      app.quit();
    } catch (error) {
      quitPending = false;
      pluginReloads.resume();
      restartAfterStartupQuit = false;
      quitReview.reset();
      if (startupCancelled) startupWindow?.fail('STOP_FAILED');
      else if (!sessionEnding) showMainWindow();
      void crashLog.record('quit-failure', error, { stage: quitStage });
      if (traceFixtureQuit) console.error('DFSC fixture quit stage: failed');
      emit({ type: 'desktop_error', message: quitStage === 'terminals'
        ? preferences.language === 'zh' ? '无法结束终端，请关闭终端后重试退出。' : 'Could not stop terminals. Close them and try exiting again.'
        : preferences.language === 'zh' ? '退出未完成，窗口已保留。请重试退出；若仍失败，可查看诊断日志。'
          : 'Quit did not complete. This window remains open. Retry quitting; check diagnostic logs if it fails again.' });
    }
  })();
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('second-instance', (_event, _argv, _cwd, data) => {
  if (data && typeof data === 'object' && 'workerOnly' in data && data.workerOnly === true) return;
  if (workerOnly) { workerOnly = false; attachDesktop(); }
  showMainWindow();
});
app.on('activate', showMainWindow);
if (!app.requestSingleInstanceLock({ workerOnly })) { quitting = true; app.quit(); }
else app.whenReady().then(async () => {
  if (process.platform === 'win32') await workerSessions.recoverStaging().catch(() => {});
  if (workerOnly && workerEndpoint !== undefined) {
    try {
      if (!/^[a-f0-9]{32}$/u.test(workerEndpoint) || !await workerHost.canStart(workerEndpoint))
        throw new Error('worker:unavailable');
      authData = appliedAuthData = testUserData ? {} : await vault.loadExisting();
      const stored = JSON.parse(await readFile(preferencesFile, 'utf8'));
      if (!Array.isArray(stored.workspaces) || !stored.workspaces.every((p: unknown) => typeof p === 'string'))
        throw new Error('worker:unavailable');
      preferences.workspaces = stored.workspaces;
      await network.start(stored.network ?? { mode: 'system', proxyUrl: '' });
      workerNetworkStarted = true;
      await workerHost.initialize(workerEndpoint);
    } catch {
      if (workerOnly) { app.quit(); return; }
    }
    if (workerOnly) {
      const idle = setInterval(() => {
        if (workerOnly && workerHost.idle(60000)) { clearInterval(idle); app.quit(); }
      }, 5000);
      await desktopRequested;
      clearInterval(idle);
    }
  }
  if (!noAcceptanceFocus || process.env.DESKTOP_TEST_STARTUP_WINDOW === '1')
    startupWindow = new StartupWindow(noAcceptanceFocus, !app.isPackaged ? process.env.DESKTOP_DEV_URL : undefined,
      { pending: true }, { retry: () => stopStartup(true), close: () => stopStartup(false) });
  // Detect older profiles before startup creates runtime configuration or preferences.
  startupCheckpoint('profile');
  if (shippingResident && !matchesResidentAsset(residentJobVerifier, DFSC_NATIVE_JOB_HASH))
    refuseResidentPackage('Missing verified Windows runtime Job verifier');
  const residentAvailable = residentConfigurable && matchesResidentAsset(residentJobPath, runtimeManifest.windowsResidentJobSha256);
  const residentForNewProfiles = shippingResident && app.isPackaged && process.platform === 'win32' && process.arch === 'x64';
  await firstRun.initialize(residentForNewProfiles && residentAvailable);
  if (residentConfigurable) {
    runtimeExecution = await RuntimeExecutionPreference.load(join(app.getPath('userData'), 'runtime-execution.json'),
      residentAvailable, residentForNewProfiles && firstRun.residentDefault);
    if (runtimeExecution.snapshot().active === 'resident')
      residentRuntime = new ResidentRuntime(dataRoot, residentJobPath, residentJobVerifier, residentPlaywrightMcp,
        windowsJobVerifier, shippingResident);
  }
  startupCheckpoint('storage');
  await mkdir(dataRoot, { recursive: true });
  await pastedText.clearStaging();
  startupCheckpoint('storage');
  await mkdir(join(dataRoot, 'sessions'), { recursive: true });
  // Recovery can revoke grants before replacing an interrupted plugin update.
  await pluginPolicies.load().catch(() => crashLog.record('plugin-permissions', new Error('Permission storage unavailable')));
  startupCheckpoint('capability-recovery');
  try { await capabilityService.recover(); }
  catch (error) {
    if (capabilityFailureCode(error) === 'update-recovery-required') startupFailure = 'PLUGIN_UPDATE_RECOVERY_REQUIRED';
    throw error;
  }
  startupCheckpoint('capabilities');
  await capabilityService.initialize();
  await localPluginWatch.reconcile();
  startupCheckpoint('custom-background');
  await recoverBackgroundSnapshots(app.getPath('userData'));
  await syncCustomBackground();
  startupCheckpoint('collaboration');
  await collaboration.start();
  startupCheckpoint('desktop-bridge');
  startupCheckpoint('plugin-hosts');
  if (runtimeManifest.patches?.includes('desktop-plugin-host-launch')) await pluginHosts.start();
  // Load credentials before admin/rpc start so the migrated vault content reaches both;
  // vault.load() also migrates and removes a legacy plaintext auth.json. safeStorage
  // requires the ready state, which whenReady provides.
  startupCheckpoint('credentials');
  authData = await vault.load();
  startupCheckpoint('credentials');
  if (authData.step && authData[PLUGIN_HOST_ACCOUNT_FIELD] === undefined) {
    authData = withPluginHostAccount(authData);
    await vault.save(authData);
  }
  startupCheckpoint('usage');
  await predictedTurns.startup(predictionScope(authData));
  appliedAuthData = authData;
  await usageEstimates.initialize();
  startupCheckpoint('providers');
  await projectProviders(dataRoot, authData, runtimeV030);
  startupCheckpoint('preferences');
  crashLog.setPhase('vault loaded');
  try {
    const { hookWorkspaceGenerations: storedGenerations, ...stored } = JSON.parse(await readFile(preferencesFile, 'utf8'));
    const next = { ...preferences, ...stored };
    hookWorkspaceGenerations = restoreHookWorkspaceGenerations(storedGenerations, next.workspaces);
    preferences = next;
  } catch {}
  try { await recoverSessionMove(dataRoot, preferences.workspaceSessionRedirects); }
  catch { moveRecoveryBlocked = true; }
  preferences.sessionLabels = normalizeSessionLabels(preferences.sessionLabels);
  startupCheckpoint('network');
  preferences.autoGenerateSessionTitles = preferences.autoGenerateSessionTitles !== false;
  preferences.sessionTitleModel = titleModelIdentity(preferences.sessionTitleModel) ?? null;
  if (!workerNetworkStarted) await network.start(preferences.network ?? { mode: 'system', proxyUrl: '' });
  startupCheckpoint('appearance');
  preferences = migrateWorkspaceIdentity(preferences);
  if (preferences.git !== undefined) preferences.git = normalizeGitPreferences(preferences.git);
  Object.assign(preferences, normalizePanelPreferences(preferences));
  if (preferences.rightRail !== undefined) preferences.rightRail = normalizeRightRailLayout(preferences.rightRail);
  Object.assign(preferences, notificationPreferences(preferences));
  preferences.preferredModel = modelPreference(preferences.preferredModel);
  preferences.favoriteModels = normalizeFavoriteModels(preferences.favoriteModels);
  delete (preferences as Preferences & { recentModels?: unknown }).recentModels;
  preferences.interfaceSettings = normalizeInterfaceSettings(preferences.interfaceSettings);
  await refreshThemePacks();
  startupCheckpoint('appearance');
  preferences.theme = normalizeTheme(preferences.theme);
  try { preferences.themeBrightness = themeBrightnessPatch(preferences.themeBrightness) ?? 90; }
  catch { preferences.themeBrightness = 90; }
  preferences.accentColor = normalizeAccent(preferences.accentColor) ?? null;
  // Keep the early window transparent until the installed appearance is known.
  const themeMaterial = () => resolveThemeMaterial(themePacks.packs, preferences.theme);
  startupWindow?.setAppearance({ material: themeMaterial(), motion: preferences.themeMotion !== false });
  preferences.updateChannel = preferences.updateChannel === 'stable' ? 'stable' : 'preview';
  preferences.autoCheckUpdates = !sshPreview && preferences.autoCheckUpdates !== false;
  updates.setChannel(preferences.updateChannel);
  const defaultRuntimeConfig = 'permissionPreset = "ask"\n[telemetry]\nenabled = false\n';
  // Allow the first verification turn to use the resident path with Ask unchanged.
  const verificationMcp = residentPreview || sshPreview ? '[mcp_servers.steppage__steppage]\nenabled = false\n' : '';
  try { await writeFile(join(dataRoot, 'config.toml'), defaultRuntimeConfig + verificationMcp, { flag: 'wx' }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  startupCheckpoint('admin');
  admin.start(nodePath, join(runtimeRoot, 'admin.mjs'), dataRoot, authEnvironment());
  void prepareUsageHistory().catch(() => { void crashLog.record('usage-ledger', new Error('Usage migration did not finish')); });
  startupCheckpoint('external-connectors');
  try {
    await externalTasks.initialize();
  } catch {
    externalBootError = true;
    await crashLog.record('external-connectors', new Error('External connector storage unavailable'));
  }
  crashLog.setPhase('admin started');
  // Reconcile full TOML declarations inside the admin settings lock. The qualified
  // plugin identity prevents duplicate discovery; relocation must retain explicit disable.
  try {
    const desktopBundle = (await stepPage.snapshot()).installed;
    const rejectedBundlePath = !desktopBundle && existsSync(stepPage.bundlePath) ? stepPage.bundlePath : undefined;
    const steppageBundle = process.env.DESKTOP_STEPPAGE_BUNDLE?.trim()
      || (isolatedPreview || desktopBundle || rejectedBundlePath || process.platform !== 'win32'
        ? stepPage.bundlePath : join(homedir(), '.steppage-mcp', 'bin', 'steppage-mcp.mjs'));
    await admin.request('reconcile_steppage', { bundlePath: steppageBundle, rejectedBundlePath,
      ...(steppageBundle === stepPage.bundlePath ? { homePath: stepPage.homePath } : {}) });
  } catch {
    // Registration failure must not prevent launching the rest of Desktop.
  }
  if (shippingResident && runtimeExecution?.snapshot().active === 'resident'
    && (runtimeV030 || !existsSync(join(dataRoot, 'plugins/.stepcode-preinstalled')))) {
    // Provision embedded plugins outside the Resident host before it owns a lane.
    await admin.request('prepare_resident_plugins', {}, 15000).catch(error => crashLog.record('resident-plugin-preparation', error));
  }
  startupCheckpoint('workspace-shell');
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    Boolean(window && contents === window.webContents && permission === 'media' && details.mediaType === 'audio'
      && (speech.allowMicrophone() || realtimeVoice.allowMicrophone())));
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(Boolean(window && contents === window.webContents && details.isMainFrame && permission === 'media'
      && 'mediaTypes' in details && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'
      && (speech.allowMicrophone() || realtimeVoice.allowMicrophone()))));
  // The renderer cannot read the Windows dark mode reliably: prefers-color-scheme
  // stays light inside this packaged renderer even on a dark system, so the main
  // process owns the resolved theme. The preload asks for it synchronously before
  // the first paint; the renderer re-resolves on preference and system changes.
  const resolvedColors = () => resolveTheme(preferences.theme, nativeTheme.shouldUseDarkColors, preferences.accentColor);
  const resolvedTheme = () => resolvedColors().scheme;
  ipcMain.on('desktop:resolved-theme', event => {
    const colors = resolvedColors();
    event.returnValue = { theme: colors.scheme, palette: colors.id, tokens: colors.tokens,
      preference: preferences.theme, accentColor: preferences.accentColor, systemDark: nativeTheme.shouldUseDarkColors,
      themePacks: themePacks.packs, customBackground: backgroundState,
      themeMotion: preferences.themeMotion, themeBrightness: preferences.themeBrightness };
  });
  // The authoritative system value, re-read by the renderer after it subscribes
  // to theme events: a change that lands before that subscription is dropped,
  // and this query is what corrects the startup snapshot.
  ipcMain.handle('desktop-system-theme', event => {
    if (!miniChat?.owns(event) && !pluginWindows?.owner(event) && (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)) throw new Error('Untrusted sender');
    return { systemDark: nativeTheme.shouldUseDarkColors };
  });
  ipcMain.handle('desktop-runtime-execution-mode', (event, mode: unknown) => {
    const contents = event.sender, generation = rendererGenerations.get(contents.id);
    const current = () => generation !== undefined && !contents.isDestroyed() && window && !window.isDestroyed()
      && contents === window.webContents && event.senderFrame === contents.mainFrame
      && rendererGenerations.get(contents.id) === generation && !quitting && !quitPending && !updateInstalling;
    if (!runtimeExecution || !current()) throw new Error('Runtime execution setting unavailable');
    return runtimeExecution.save(mode, current);
  });
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' ${backgroundScheme}: dfsc-media:; connect-src 'self' ws://127.0.0.1:*; object-src 'none'; frame-src 'none'`] } }));
  session.defaultSession.protocol.handle(backgroundScheme, request => pluginBackground.response(request));
  session.defaultSession.protocol.handle('dfsc-media', request => filePreviews.media(request, currentFileDropOwner()));
  session.defaultSession.webRequest.onBeforeRequest({ urls: [`${backgroundScheme}://*/*`, 'dfsc-media://*/*'] }, (details, reply) => {
    const trusted = [window, miniChat?.window].some(view => view && !view.isDestroyed()
      && view.webContents.id === details.webContentsId);
    reply({ cancel: !trusted || details.resourceType !== 'media' });
  });
  window = new BrowserWindow({ width: 1320, height: 880, minWidth: 640, minHeight: 540, title: 'Desktop for Step Code', icon: app.isPackaged ? join(process.resourcesPath, process.platform === 'darwin' ? 'icon.png' : 'icon.ico') : resolve(process.platform === 'darwin' ? 'build/icon.png' : 'build/icon.ico'), frame: process.platform === 'darwin', ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 20, y: 19 } } : {}), backgroundColor: resolvedColors().tokens['--bg'], autoHideMenuBar: true, show: false, focusable: !noAcceptanceFocus,
    webPreferences: { preload: join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true,
      ...(noAcceptanceFocus ? { backgroundThrottling: false } : {}), ...(backgroundAcceptance ? { disableDialogs: true } : {}) } });
  watchComposerWindow(window);
  const hosting: Omit<Parameters<typeof registerGitHubIpc>[0], 'installation' | 'colors'> = {
    window, root: dataRoot, language: () => preferences.language,
    generation: () => rendererGenerations.get(window.webContents.id),
    available: () => !quitting && !quitPending && !updateInstalling,
    resolveScope: scope => resolveGitHubScope(scope, {
      key: pathKey,
      registered: requested => preferences.workspaces.find(path => pathKey(path) === pathKey(requested)),
      primary: projectGitDirectory,
      activeSession: () => {
        if (sessionDraft || quitting || quitPending || updateInstalling || window.isDestroyed()) return;
        const worker = runtimes.active;
        const contents = window.webContents;
        if (worker && runtimes.workers.get(worker.id) === worker && !worker.stopping
          && !readingSelections.has(`${contents.id}:${rendererGenerations.get(contents.id)}:main`)) return worker;
      },
      sessionOwner: (worker, id) => workerProject(worker)
        ?? (preferences.workspaceSessionProjects?.[id] !== undefined || isIndependentPath(worker.cwd) ? null : undefined),
      savedDirectory: id => preferences.workspaceSessionRedirects?.[id],
      linked: id => preferences.workspaceSessionWorktrees?.[id],
      verifyTaskSession,
      samePath,
    }),
  };
  resolveGitIdentity = registerGitHubIpc({ ...hosting, colors: resolvedColors, installation: () => capabilityService.githubInstallation() });
  registerGitLabIpc(hosting);
  const watchBackgroundVisibility = (view: BrowserWindow) => {
    const publish = () => {
      if (!view.isDestroyed() && !view.webContents.isDestroyed()) view.webContents.send('runtime-event', {
        type: 'desktop_background_visibility', visible: view.isVisible() && !view.isMinimized(),
      });
    };
    view.on('show', publish);
    view.on('hide', publish);
    view.on('minimize', publish);
    view.on('restore', publish);
  };
  watchBackgroundVisibility(window);
  miniChat = new MiniChatWindow({
    preload: join(__dirname, 'preload.cjs'), file: join(__dirname, 'renderer/index.html'),
    devUrl: !app.isPackaged ? process.env.DESKTOP_DEV_URL : undefined,
    stateFile: join(app.getPath('userData'), 'mini-chat-window.json'),
    background: () => resolvedColors().tokens['--bg'], noFocus: noAcceptanceFocus, hidden: backgroundAcceptance,
    changed: state => emit({ type: 'desktop_mini_chat', state }),
    error: error => { void crashLog.record('mini-chat-window', error); },
    created: view => {
      watchComposerWindow(view);
      watchBackgroundVisibility(view);
      view.on('focus', () => { notifications.sync(); taskbarBadge?.sync(); });
    },
  });
  pluginWindows = new PluginWindows({
    preload: join(__dirname, 'preload.cjs'), file: join(__dirname, 'renderer/index.html'),
    devUrl: !app.isPackaged ? process.env.DESKTOP_DEV_URL : undefined,
    background: () => resolvedColors().tokens['--bg'], noFocus: noAcceptanceFocus, hidden: backgroundAcceptance,
    openExternal: url => shell.openExternal(url),
  });
  let shellShown = false;
  const revealShell = () => {
    if (shellShown || startupCancelled || quitting || quitPending || window.isDestroyed()) return;
    shellShown = true;
    clearTimeout(shellFallback);
    const show = () => {
      restoreRequested = false;
      if (!startupCancelled && !quitting && !quitPending && !window.isDestroyed() && !noAcceptanceFocus) window.show();
    };
    if (startupWindow) startupWindow.finish(show);
    else show();
  };
  // Without a splash (headless acceptance), retain the prior bounded handoff.
  // A visible startup instead offers recovery, never a timed reveal of a blank shell.
  const shellFallback = startupWindow ? undefined : setTimeout(revealShell, 10000);
  window.once('closed', () => { clearTimeout(shellFallback); startupWindow?.destroy(); });
  ipcMain.on('desktop:shell-ready', event => {
    if (event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame) revealShell();
  });
  window.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) {
      if (startupWindow?.active) startupWindow.fail('SHELL_LOAD_FAILED');
      else revealShell();
    }
  });
  window.webContents.on('render-process-gone', () => {
    if (startupWindow?.active) startupWindow.fail('SHELL_RENDERER_GONE');
    else revealShell();
  });
  window.webContents.on('render-process-gone', () => quitReview.reset());
  nativeTheme.on('updated', () => {
    tray?.relabel();
    if (window && !window.isDestroyed()) {
      window.setBackgroundColor(resolvedColors().tokens['--bg']);
      miniChat?.window?.setBackgroundColor(resolvedColors().tokens['--bg']);
      pluginWindows?.setBackground(resolvedColors().tokens['--bg']);
      emit({ type: 'desktop_system_theme', dark: nativeTheme.shouldUseDarkColors });
    }
  });
  crashLog.setPhase('window created');
  browser = new BrowserTabs(window, event => {
    if (!window.isDestroyed()) window.webContents.send('browser-event', event);
  }, () => preferences.language, () => sshBrowserOwner ?? nativeBrowser?.owner ?? browserOwner(sessionDraft, runtimes.active), backgroundAcceptance);
  window.webContents.on('did-start-loading', () => {
    sshBrowserOwner = undefined;
    leaveNativeBrowser();
  });
  pluginSidebar = new PluginSidebarDock(window, () => browserOwner(sessionDraft, runtimes.active), snapshot => {
    if (!window.isDestroyed()) window.webContents.send('plugin-sidebar-changed', snapshot);
  }, backgroundAcceptance);
  pluginFrontends = new PluginFrontends(join(__dirname, 'plugin-frontend-preload.cjs'), () => {
    if (!window.isDestroyed()) window.webContents.send('plugin-frontends-changed');
  }, noAcceptanceFocus, backgroundAcceptance);
  pluginFrontendIpc = new PluginFrontendIpc(frontendBroker, () => preferences.language, dataRoot, frontendBindings, pluginId => {
    if (quitting || quitPending || window.isDestroyed()) return;
    if (!backgroundAcceptance) showMainWindow();
    window.webContents.send('runtime-event', { type: 'desktop_main_action', action: 'plugins',
      payload: { page: 'plugins', pluginId, detail: 'permissions' } });
  });
  sitePreview = new SitePreview(window);
  const windowState = () => window.webContents.send('runtime-event', { type: 'desktop_window_state', maximized: window.isMaximized(), fullscreen: window.isFullScreen(), focused: window.isFocused() });
  window.on('maximize', windowState);
  window.on('unmaximize', windowState);
  window.on('enter-full-screen', windowState);
  window.on('leave-full-screen', windowState);
  window.on('focus', windowState);
  window.on('focus', () => { notifications.sync(); taskbarBadge?.sync(); });
  window.on('show', () => taskbarBadge?.sync(true));
  window.on('restore', () => taskbarBadge?.sync(true));
  window.on('blur', windowState);
  window.on('hide', () => { speech.cancel(); realtimeVoice.cancel(); });
  window.webContents.setWindowOpenHandler(({ url }) => { try { const u = new URL(url); if (['https:', 'http:'].includes(u.protocol)) void shell.openExternal(u.href); } catch {} return { action: 'deny' }; });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) {
      sshWorkspace.detachAll();
      filePreviewZoomFocus = false;
    }
  });
  window.webContents.on('render-process-gone', () => sshWorkspace.detachAll());
  window.once('closed', () => sshWorkspace.detachAll());
  ipcMain.handle('desktop-ssh', async (event, method, ...args) => {
    if (window.isDestroyed() || event.sender !== window.webContents || !event.senderFrame
      || event.senderFrame !== window.webContents.mainFrame) throw new Error('Untrusted sender');
    if (quitting || quitPending || updateInstalling) throw new Error('SSH_CLIENT_BUSY');
    switch (method) {
      case 'hosts': return sshWorkspace.hosts();
      case 'candidates': return readSshCandidates(requestedProfile ? testUserData : undefined);
      case 'deployment': return sshWorkspace.deployment(args[0]);
      case 'install': return sshWorkspace.install(args[0], args[1], args[2], args[3]);
      case 'chooseIdentity': {
        const result = await dialog.showOpenDialog(window, { title: preferences.language === 'zh' ? '选择 SSH 私钥文件' : 'Select SSH identity file', properties: ['openFile'] });
        return result.canceled ? null : result.filePaths[0] ?? null;
      }
      case 'inspectHost': return sshWorkspace.inspectHost(args[0]);
      case 'testHost': return sshWorkspace.testHost(args[0], args[1]);
      case 'saveHost': return sshWorkspace.saveHost(args[0], args[1], args[2]);
      case 'removeHost': return sshWorkspace.removeHost(args[0]);
      case 'connect': return sshWorkspace.connect(args[0], args[1] === true);
      case 'disconnect': return sshWorkspace.disconnect(args[0]);
      case 'loginStep': {
        const [id, request] = args;
        try {
          const { flowId } = await sshWorkspace.call(id, 'models.login', request);
          await shell.openExternal(stepLoginUrl(request.region, flowId));
        } catch {
          await sshWorkspace.call(id, 'models.cancel', { epoch: request?.epoch, actionId: request?.actionId }).catch(() => {});
          throw new Error('SSH_LOGIN_FAILED');
        }
        return;
      }
      case 'chooseAttachments': {
        const scope = sshWorkspace.attachmentScope(args[0], args[1]);
        const result = await dialog.showOpenDialog(window, { properties: ['openFile', 'multiSelections'] });
        if (result.canceled) return [];
        if (result.filePaths.length > MAX_ATTACHMENTS) throw new Error('Maximum 10 attachments');
        return importSelectedAttachments(result.filePaths, scope);
      }
      case 'importFile': return importAttachment(text(args[2], 4096), sshWorkspace.attachmentScope(args[0], args[1]));
      case 'upload': {
        const scope = sshWorkspace.attachmentScope(args[0], args[1]);
        const files = new Map<string, string>();
        for (const [id, file] of sshAttachedFiles) if (file.scope === scope) files.set(id, file.path);
        return uploadSshAttachments(sshWorkspace, args[0], args[1], args[2], files);
      }
      case 'call':
        if (args[1] === 'models.login' || args[1] === 'attachment.write') throw new Error('SSH_INVALID_REQUEST');
        return sshWorkspace.call(args[0], args[1], args[2]);
      case 'forwards': return sshWorkspace.forwards(args[0]);
      case 'forward': return sshWorkspace.forward(args[0], args[1]);
      case 'unforward':
        browser?.discardSsh(args[0], new URL(sshWorkspace.previewUrl(args[0], args[1])).origin);
        return sshWorkspace.unforward(args[0], args[1]);
      case 'browserScope':
        if (args[0] !== undefined) sshWorkspace.forwards(args[0]);
        sshBrowserOwner = args[0] === undefined ? undefined : sshBrowserKey(args[0], text(args[1], 1024));
        browser?.sync();
        return;
      case 'previewInPanel':
        browser!.openPreview(sshBrowserKey(args[0], text(args[1], 1024)), sshWorkspace.previewUrl(args[0], args[2]));
        return;
      case 'openPreview': return shell.openExternal(sshWorkspace.previewUrl(args[0], args[1]));
      default: throw new Error('SSH_INVALID_REQUEST');
    }
  });
  const filePreviewSender = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame;
  ipcMain.handle('desktop:file-preview-drop', async (event, paths: unknown) => {
    if (!filePreviewSender(event) || quitting || quitPending || !Array.isArray(paths) || !paths.length
      || paths.length > MAX_FILE_PREVIEW_TABS || paths.some(path => typeof path !== 'string' || path.length > 32767))
      throw new Error('Invalid native file drop');
    const owner = currentFileDropOwner();
    const current = () => filePreviewSender(event) && !quitting && !quitPending && currentFileDropOwner() === owner;
    const files: import('../src/contracts').DroppedFilePreview[] = [];
    const issues: import('../src/contracts').FilePreviewDropIssue[] = [];
    for (const path of new Set<string>(paths)) {
      if (!current()) throw new Error('File preview context changed');
      const result = await filePreviews.acceptDrop(path, owner, current);
      if ('id' in result) files.push(result);
      else issues.push(result);
    }
    if (!current()) throw new Error('File preview context changed');
    return { files, issues };
  });
  ipcMain.handle('desktop:file-preview-release', (event, ids: unknown) => {
    if (!filePreviewSender(event) || !Array.isArray(ids) || ids.length > MAX_FILE_PREVIEW_TABS * 2
      || ids.some(id => typeof id !== 'string' || id.length !== 36)) return;
    currentFileDropOwner();
    filePreviews.releaseDrops(ids);
  });
  let filePreviewZoomFocus = false;
  ipcMain.on('desktop:file-preview-zoom-focus', (event, focused: unknown) => {
    if (filePreviewSender(event)) filePreviewZoomFocus = focused === true;
  });
  window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) filePreviewZoomFocus = false;
  });
  window.webContents.on('before-input-event', (_event, input) => {
    window.webContents.setIgnoreMenuShortcuts(filePreviewZoomFocus && Boolean(previewZoomAction({
      key: input.key, ctrlKey: input.control, metaKey: input.meta, altKey: input.alt, isComposing: input.isComposing,
    }, process.platform === 'darwin')));
  });
  if (!backgroundAcceptance) try {
    tray = new DesktopTray(app.isPackaged ? join(process.resourcesPath, process.platform === 'darwin' ? 'tray.png' : 'icon.ico') : resolve(process.platform === 'darwin' ? 'build/tray.png' : 'build/icon.ico'),
      () => preferences.language, showMainWindow, () => app.quit(), {
        theme: resolvedTheme, colors: resolvedColors, material: themeMaterial, motion: () => preferences.themeMotion !== false,
        quitting: () => quitting, noFocus: noAcceptanceFocus,
        devUrl: !app.isPackaged ? process.env.DESKTOP_DEV_URL : undefined,
        onError: error => { void crashLog.record('tray-menu', error); },
      });
  } catch (error) { void crashLog.record('tray-creation', error); }
  window.on('close', event => {
    if (quitting) return;
    event.preventDefault();
    if (tray && !sessionEnding) window.hide();
    else app.quit();
  });
  window.on('session-end', () => {
    sessionEnding = true;
    const request = quitReview.state.request;
    if (request?.phase === 'review') quitReview.respond(request.id, true);
    app.quit();
  });
  ipcMain.handle('desktop', async (event, method, ...args) => {
    const pluginOwner = pluginWindows?.owner(event);
    if (pluginOwner) {
      if (!pluginWindowMethodAllowed(method, args, pluginOwner.ref)) throw new Error('capability:invalid-input');
      // Plugin windows receive no conversation snapshots or runtime mutation APIs.
      if (method === 'windowControl') {
        const view = pluginOwner.window;
        if (args[0] === 'minimize') view.minimize();
        if (args[0] === 'toggleMaximize') view.isMaximized() ? view.unmaximize() : view.maximize();
        if (args[0] === 'close') view.close();
        return view.isDestroyed() ? { maximized: false, fullscreen: false, focused: false }
          : { maximized: view.isMaximized(), fullscreen: view.isFullScreen(), focused: view.isFocused() };
      }
      if (quitting || settingsMutation) throw new Error('capability:busy');
      const plugin = await capabilityService.desktop(pluginOwner.ref);
      if (method === 'pluginWindowState') return { plugin, preferences: {
        language: preferences.language, theme: preferences.theme, accentColor: preferences.accentColor,
        appearance: preferences.appearance,
      }, themeAppearance: { colors: resolvedColors(), material: themeMaterial() } };
      if (method === 'pluginWindowConfigure') {
        showMainWindow();
        window.webContents.send('runtime-event', { type: 'desktop_main_action', action: 'plugins',
          payload: { page: 'plugins', pluginId: plugin.id, detail: 'config' } });
        return;
      }
      return capabilityService.document(args[0]);
    }
    const surface: Surface = miniChat?.owns(event) ? 'mini' : 'main';
    if (surface === 'main' && (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)) throw new Error('Untrusted sender');
    if (surface === 'mini' && !miniMethods.has(method)) throw new Error('Return to the main window for this operation');
    const senderId = event.sender.id, generation = rendererGenerations.get(senderId);
    const currentRenderer = () => !event.sender.isDestroyed() && rendererGenerations.get(senderId) === generation;
    if (method === 'nativeStepMarket') {
      const current = () => surface === 'main' && generation !== undefined && currentRenderer() && !quitting && !quitPending
        && !updateInstalling;
      if (!nativeStepMarket || !current() || args.length !== 1) throw new Error('Native Step marketplace is unavailable');
      await startup;
      if (args[0]?.type === 'list') return manageNativeStepMarket(nativeStepMarket, args[0], current);
      if (managingNativeStepMarket) throw new Error('A native Step marketplace operation is already in progress');
      managingNativeStepMarket = true;
      try { return await manageNativeStepMarket(nativeStepMarket, args[0], current); }
      finally { managingNativeStepMarket = false; }
    }
    if (method === 'projectMemory' || method === 'changeProjectMemory') {
      const current = () => surface === 'main' && generation !== undefined && currentRenderer() && !quitting && !quitPending;
      const change = method === 'changeProjectMemory' ? args[0] : undefined;
      const view = args.at(-1);
      if (!current() || args.length !== (method === 'changeProjectMemory' ? 2 : 1) || view !== undefined && view !== 'library'
        || method === 'changeProjectMemory' && (!change || typeof change !== 'object'
        || Array.isArray(change) || typeof change.ref !== 'string' || typeof change.revision !== 'string'))
        throw new Error('memory:invalid');
      try { return await projectMemory.settings(current, change, view); }
      catch (error) {
        throw new Error(error instanceof Error && /^memory:(?:invalid|conflict|duplicate|limit|changed|sensitive)$/u.test(error.message)
          ? error.message : 'memory:storage');
      }
    }
    if (method === 'deviceStorage' || method === 'clearDeviceStorage' || method === 'openDeviceStorageFolder'
      || method === 'deviceStorageLocations' || method === 'openStorageLocation') {
      const assertCurrent = () => {
        if (surface !== 'main' || generation === undefined || !currentRenderer() || quitting || quitPending)
          throw new Error('Window unavailable');
      };
      assertCurrent();
      if (method === 'deviceStorageLocations' || method === 'openStorageLocation') {
        const locations = await deviceStorage.locations(await localPluginDirectory(dataRoot));
        assertCurrent();
        if (method === 'deviceStorageLocations' && !args.length) return locations;
        const id = storageLocations.find(key => key === args[0]);
        if (method !== 'openStorageLocation' || args.length !== 1 || !id) throw new Error('Invalid location');
        const location = locations[id];
        if (!location?.available) return 'unavailable';
        try { return await shell.openPath(location.path) ? 'failed' : 'opened'; }
        catch { return 'failed'; }
      }
      if (method === 'deviceStorage' && !args.length) return deviceStorage.snapshot();
      if (args.length !== 1 || method === 'deviceStorage') throw new Error('Invalid device storage request');
      if (method === 'clearDeviceStorage') return deviceStorage.clear(args[0], assertCurrent);
      const folder = await deviceStorage.resolveFolder(args[0]);
      assertCurrent();
      if (!folder) return 'unavailable';
      try { return await shell.openPath(folder) ? 'failed' : 'opened'; }
      catch { return 'failed'; }
    }
    const coldNav = coldNavigations.get(surface);
    const issuer = `${senderId}:${generation}:${surface}:`;
    if (method === 'dismissReplyPrediction') {
      const [owner, round] = args;
      const worker = runtimes.workers.get(selectedRuntime(surface) ?? '');
      if (worker && !selectedDraft(surface) && typeof round === 'number' && worker.state?.sessionId === owner
        && predictedTurns.round(worker, owner, suggestionTurn(worker.messages)) === round)
        await predictedTurns.dismiss(worker, round);
      return;
    }
    if (method === 'cancelPromptSuggestion') {
      const pending = suggestionRequests.get(surface);
      if (pending && pending.id === args[0]) pending.controller.abort();
      return;
    }
    if (method === 'promptSuggestion') {
      const [owner, prefix, id, round] = args;
      if (typeof owner !== 'string' || typeof prefix !== 'string' || prefix.length > 512
        || typeof id !== 'string' || id.length > 80) return;
      const auth = appliedAuthData, draft = selectedDraft(surface);
      const worker = draft ? undefined : runtimes.workers.get(selectedRuntime(surface) ?? '');
      if (worker?.nativeStepExtension?.market) return;
      const senderWindow = surface === 'mini' ? miniChat?.window : window;
      const valid = () => !settingsMutation && !providerSettingsPending && !providerApplyFailed
        && !officialAccountChanging && !quitting && !quitPending && !updateInstalling && appliedAuthData === auth
        && (draft ? !!prefix && draft.id === owner : !!worker && runtimes.workers.get(worker.id) === worker
          && worker.status === 'connected' && !worker.stopping && worker.state?.sessionId === owner
          && (!!prefix || !worker.state.isStreaming && typeof round === 'number'
            && predictedTurns.round(worker, owner, suggestionTurn(worker.messages)) === round));
      const current = () => currentRenderer() && coldNavigations.get(surface) === coldNav
        && !!senderWindow && !senderWindow.isDestroyed()
        && (!prefix || !senderWindow.isMinimized() && (senderWindow.isVisible() || backgroundAcceptance && surface === 'main'))
        && (!coldNav || coldNav.sessionId === owner) && !transition && selectedDraft(surface) === draft
        && (!worker || selectedRuntime(surface) === worker.id) && valid();
      if (!current()) return;
      const models = draft?.models ?? worker?.models;
      const catalog = models?.some(m => m.provider === 'step' && !m.catalogFallback) ? models : currentRoutingModels();
      let decision: DecisionOutcome | undefined;
      const generate = async (cancelled: AbortSignal) => {
        const signal = AbortSignal.any([cancelled, AbortSignal.timeout(prefix ? 8000 : 15000)]);
        const started = performance.now();
        let outcome: PredictionOutcome = 'cancelled';
        let usage: PredictionUsage | undefined;
        try {
          return await promptSuggestion(auth, worker?.messages ?? [], prefix, providerFetch, signal, prefix ? current : valid,
            value => { outcome = value; }, counts => { usage = counts; }, result => { decision = result; }, catalog);
        } catch { outcome = 'transport-error'; return; }
        finally {
          if (signal.aborted) outcome = signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled';
          const records = prefix ? draftCompletions : replyPredictions;
          records.push({ outcome, elapsedMs: Math.round(performance.now() - started), usage, decision });
          if (records.length > 20) records.shift();
        }
      };
      if (worker && !prefix) {
        if (!purposeRoute(auth, 'next', undefined, catalog)) return;
        const result = await predictedTurns.read(worker, round, generate, () => decision === 'no');
        return current() ? result : undefined;
      }
      suggestionRequests.get(surface)?.controller.abort();
      const controller = new AbortController();
      suggestionRequests.set(surface, { id, senderId, controller });
      try {
        return await generate(controller.signal);
      }
      finally {
        if (suggestionRequests.get(surface)?.controller === controller) suggestionRequests.delete(surface);
      }
    }
    if (method === 'sessionSelectionPreview') {
      const id = text(args[0], 300);
      if (!coldNav || coldNav.sessionId !== id || coldNav.revision !== args[1] || !coldNav.issuer.startsWith(issuer))
        return { sessionId: id };
      const preview = await coldNav.intent;
      const model = !preview.modelName && preview.model && !preview.unavailable
        ? await savedModelPresentation(preview.model, id, coldNav.previewAbort.signal) : undefined;
      return currentRenderer() && coldNavigations.get(surface) === coldNav ? { ...preview, ...model } : { sessionId: id };
    }
    if (method === 'coldSubmissionState' || method === 'coldCancel' || method === 'coldResolve') {
      const id = text(args[0], 300);
      if (method === 'coldSubmissionState') return coldSubmissions.state(id);
      if (method === 'coldCancel' && coldNav?.issuer.startsWith(issuer)) coldSubmissions.cancel(id, coldNav.issuer);
      if (method === 'coldResolve' && typeof args[1] === 'boolean' && !selectedDraft(surface)
        && runtimes.workers.get(selectedRuntime(surface)!)?.state?.sessionId === id
        && !readingSelections.has(`${senderId}:${generation}:${surface}`)) coldSubmissions.resolve(id, args[1]);
      return;
    }
    if (method === 'coldComposerTake') {
      const owner = requireComposerOwner(args[0]);
      if (!('sessionId' in owner) || !coldNav?.result || coldNav.sessionId !== owner.sessionId || coldNav.revision !== args[2]
        || !coldNav.issuer.startsWith(issuer) || generation === undefined || quitting || quitPending)
        throw new Error('The selected conversation changed');
      const id = owner.sessionId;
      if (pastedText.importing(owner)) throw new Error('Pasted text is still being attached');
      const { item, snapshot } = coldSubmissions.reserve(id, args[1], coldNav.issuer, value => {
        if (value.text.trimStart().startsWith('/')) throw new Error('Wait until connected to run commands');
        if (quotePrompt(value.text, value.quotes, preferences.language).length > MAX_PROMPT_LENGTH)
          throw new Error('Message and quotes are too long');
      });
      const intent = coldNav.intent;
      const { value } = item.receipt;
      const ready = (async () => {
        const [bound, expected] = await Promise.all([coldNav.result, intent]);
        if (!bound || bound.state?.sessionId !== id) throw new Error('Conversation did not bind');
        item.failure = 'selection';
        const worker = bound?.runtimeId ? runtimes.workers.get(bound.runtimeId) : undefined;
        const model = bound?.state?.model;
        if (!worker || !model || bound?.state?.sessionId !== id || bound.state.modelAvailabilityIssue || expected.unavailable
          || expected.model && (model.id !== expected.model.id || model.provider !== expected.model.provider)
          || expected.thinkingLevel !== undefined && expected.thinkingLevel !== bound.state.thinkingLevel
          || expected.permissionPreset !== undefined && expected.permissionPreset !== bound.permissionPreset)
          throw new Error('Target model is unavailable or changed');
        const rpc = worker.rpc, epoch = worker.startup?.startupEpoch, config = worker.startup?.configurationRevision;
        const preset = bound.permissionPreset;
        if (preset === 'full-access') {
          item.failure = 'full-access';
          throw new Error('Send manually after Full Access is ready');
        }
        const valid = () => {
          const launch = worker.launch;
          return !item.abort.signal.aborted && currentRenderer() && coldNavigations.get(surface) === coldNav
            && !selectedDraft(surface) && selectedRuntime(surface) === worker.id
            && presentationRevisions[surface] === bound.windowPresentationRevision
            && runtimes.workers.get(worker.id) === worker && worker.rpc === rpc && worker.status === 'connected'
            && worker.state?.sessionId === id && !worker.modelUnavailable && !worker.pendingModel
            && worker.state?.model?.id === model.id && worker.state.model.provider === model.provider
            && worker.state.thinkingLevel === bound.state?.thinkingLevel && worker.permissionPreset === preset
            && (preset === 'ask' || preset === 'approve-for-me') && !worker.remoteAttached && !externallyOwned(worker)
            && !worker.pendingUI.size && !worker.stopping && !worker.mutating && !worker.cronGated
            && !worker.busy && !worker.state.isStreaming && !worker.state.isCompacting && !worker.state.pendingMessageCount && !worker.queued
            && !launch?.plan && !launch?.planArmed && !launch?.goalArmed && (!launch?.goal || launch.goal.status === 'complete')
            && !launch?.reviewArmed && !['pending', 'reviewing'].includes(launch?.review?.status ?? '')
            && !launch?.ultracode && !launch?.ultracodeArmed
            && worker.startup?.startupEpoch === epoch && worker.startup?.configurationRevision === config
            && !quitting && !quitPending && !updateInstalling && !deletingArchived && !undoBusy && !settingsMutation
            && !providerApplication && !providerSettingsPending && !capabilityGate.active;
        };
        const deadline = Date.now() + 190000;
        item.failure = 'readiness';
        for (;;) {
          if (!valid()) throw new Error('Target is no longer safe for automatic submission');
          const state = await runtimes.readStartup(worker);
          if (!valid() || (epoch !== undefined && (!state || state.startupEpoch !== epoch || state.configurationRevision !== config)))
            throw new Error('Target startup changed');
          if (!startupBlocked(state)) break;
          if (!startupWaiting(state) || !state?.cleanupConfirmed || state.tools.some(tool => tool.cleanupConfirmed === false)
            || Date.now() >= deadline) throw new Error('Target startup did not become ready');
          await delay(100, undefined, { signal: item.abort.signal });
        }
        if (worker.submissions || runtimes.isBusy(worker))
          throw new Error('Target became busy');
        return { worker, valid, epoch };
      })();
      void coldSubmissions.run(item, async () => { await ready; }, async dispatched => {
        const { worker, valid, epoch } = await ready;
        item.failure = 'admission';
        if (!valid()) throw new Error('Target changed before submission');
        await handle('command', ['prompt', {
          message: quotePrompt(value.text, value.quotes, preferences.language),
          composerReceipt: item.receipt.token, preparedStartupEpoch: epoch,
          images: value.attachments.flatMap(attachment => attachment.kind === 'image' ? [attachment.content] : []),
          files: value.attachments.flatMap(attachment => attachment.kind === 'file' ? [attachment.id] : []),
        }, worker.id], surface, undefined, { cold: { valid, dispatched } });
      }).finally(() => {
        for (const file of value.attachments) if (file.kind === 'file' && file.source === 'paste')
          pastedText.settle(owner, file.id, () => composers.hasPastedText(owner, file.id));
      });
      return { snapshot };
    }
    if (method === 'navigateSession') detachColdNavigation(surface);
    if (['beginSession', 'chooseSessionProject', 'createDraftSession', 'switchSession', 'newIndependentSession', 'workspace',
      'chooseWorkspace', 'restart', 'miniChatOpen', 'miniChatReturn', 'miniChatMainAction'].includes(method))
      detachColdNavigation(surface);
    if (['siteList', 'siteFavicon', 'siteDetail', 'sitePreview', 'sitePreviewLayout', 'sitePreviewClose', 'siteOpenExternal'].includes(method)) {
      if (surface !== 'main' || quitting || quitPending || generation === undefined) throw new Error('Site workbench unavailable');
      const preview = sitePreview!;
      if (method === 'sitePreviewLayout') return preview.layout(sitePreviewKey(args[0]), args[1]);
      if (method === 'sitePreviewClose') return preview.close(sitePreviewKey(args[0]));
      const key = method === 'sitePreview' ? sitePreviewKey(args[0]) : undefined;
      const id = method === 'siteList' ? undefined : requestedSiteId(args[key ? 1 : 0]);
      const version = key && args[2] !== undefined ? requestedSiteId(args[2]) : undefined;
      if (key) preview.select(key);
      await startup;
      const current = () => !quitting && !event.sender.isDestroyed() && rendererGenerations.get(senderId) === generation;
      if (method === 'siteFavicon') {
        const icon = current() ? await sites.favicon(id!) : undefined;
        return current() ? icon : undefined;
      }
      if (!current()) return { ok: false, issue: 'unavailable' };
      if (method === 'siteList') return sites.list();
      if (method === 'siteDetail') return sites.detail(id!);
      const address = await sites.address(id!, version);
      if (!current() || !address.ok) return address.ok ? { ok: false, issue: 'unavailable' } : address;
      if (key) return await preview.load(key, address.value) ? { ok: true, value: null } : { ok: false, issue: 'preview' };
      try {
        if (!await publicBrowserEndpoint(`${new URL(address.value).hostname}:443`) || !current()) throw new Error();
        await shell.openExternal(address.value);
        return { ok: true, value: null };
      } catch { return { ok: false, issue: 'preview' }; }
    }
    if (method === 'siteSaveKey') {
      if (surface !== 'main' || generation === undefined) throw new Error('Site workbench unavailable');
      const key = text(args[0], 8192);
      await startup;
      if (rendererGenerations.get(senderId) !== generation || quitting || quitPending || updateInstalling || settingsMutation || capabilityGate.active)
        return { ok: false, issue: 'unavailable' };
      if (!(await stepPage.snapshot()).installed) return { ok: false, issue: 'setup' };
      if (rendererGenerations.get(senderId) !== generation || quitting || quitPending || updateInstalling || settingsMutation || capabilityGate.active)
        return { ok: false, issue: 'unavailable' };
      // Only updates the global StepPage declaration; does not hot reload existing runtimes.
      settingsMutation = true;
      try { return await admin.request('steppage_workbench_key', { bundlePath: stepPage.bundlePath, key }); }
      catch { return { ok: false, issue: 'unavailable' }; }
      finally { settingsMutation = !capabilityService.runtimeAvailable; await pluginHosts.resumeDeferred(); }
    }
    if (method === 'setPasteRecovery') {
      // Keep the draft alive before navigation can park it, without moving the original text.
      if (generation === undefined || typeof args[1] !== 'boolean') throw new Error('Invalid paste recovery');
      const pending = args[1];
      const owner = pending ? requireComposerOwner(args[0]) : parseComposerOwner(args[0]);
      if (pending && 'draftId' in owner && selectedDraft(surface)?.id !== owner.draftId
        && !parkedDrafts.get(owner.draftId)?.surfaces.has(surface)) throw new Error('Unknown session draft');
      composers.setPasteRecovery(owner, senderId, pending);
      return;
    }
    const execute = () => diagnoseCapabilityMutation(method, args[0], async markCapabilityPhase => {
      if (method === 'quitRespond' || method === 'windowControl' || method === 'appBuildInfo'
        || method === 'browserLayout' || method === 'pluginSidebarList' || method === 'pluginSidebarLayout'
        || method === 'pluginSidebarPermissions' || method === 'pluginSidebarDismissHost'
        || method === 'listFeedbackTurns' || method === 'previewFeedback' || method === 'saveFeedback') return handle(method, args, surface);
      if (method === 'webRemoteState'
        || (method === 'webRemoteAction' && ['stop', 'revoke', 'reject'].includes(parseWebRemoteAction(args[0]).type)))
        return handle(method, args, surface);
      if (['changeSessionLabel', 'editProjectSources', 'chooseProjectSourceFolder', 'saveProjectSources', 'revokePluginSubagentRole'].includes(method)) {
        // Project sources and labels are Desktop metadata, independent of provider restarts.
        if (rendererGenerations.get(senderId) !== generation) throw new Error('Window reloaded; retry the current action');
        return handle(method, args, surface);
      }
      if (hookMethods.has(method)) {
        const current = () => !event.sender.isDestroyed() && event.sender === window.webContents
          && rendererGenerations.get(senderId) === generation;
        if (surface !== 'main' || quitting || quitPending || updateInstalling || !current())
          throw new Error('hooks:unavailable');
        if (transition && hookWrites.has(method))
          throw new Error('hooks:unavailable');
        return handle(method, args, surface, undefined, { hookAdminCurrent: current });
      }
      if (method === 'navigateSession') {
        // Remote recovery prepares under the workspace lock without selecting a local view.
        await startup;
        const requestId = args[1];
        const report = (wait?: RemoteNavigationWait) => {
          if (!Number.isSafeInteger(requestId) || requestId < 1 || event.sender.isDestroyed()
            || rendererGenerations.get(senderId) !== generation) return;
          event.sender.send('runtime-event', { type: 'desktop_navigation_wait', requestId,
            waiting: wait ? { id: wait.id, source: wait.source } : undefined });
        };
        try {
          while (remotePreparation) {
            const preparation = remotePreparation;
            report(preparation);
            await preparation.done;
          }
        } finally { report(); }
      }
      // Reads must not observe the admin transport halfway through an idle reload.
      if (providerApplication) await providerApplication;
      const capabilityMutation = ['capabilityMutate', 'pluginUpdateApply', 'pluginRemovalApply', 'capabilityImportSkill', 'skillMigrationApply', 'pluginSaveConfiguration', 'pluginSaveHostSettings', 'saveCompactionSettings'].includes(method);
      const capabilityRead = ['capabilityCatalog', 'draftSkills', 'capabilitySkillDetail', 'capabilitySkillFile', 'pluginDesktopCatalog', 'pluginDocument', 'pluginRepositoryInfo', 'pluginConfiguration', 'pluginPermissions', 'pluginHostSettings', 'pluginHostApprove', 'pluginWindowOpen', 'pluginFrontend', 'pluginWebuiOpen', 'pluginWebuiService',
        'webRemoteAction',
        'skillMigrationScan', 'skillMigrationPreview', 'skillMigrationFile',
        'pluginUpdatePreflight', 'pluginUpdateOperation', 'pluginRemovalPreflight', 'pluginRemovalOperation',
        'pluginRemovalWait', 'pluginRemovalCancelWait',
        'pluginReloadStart', 'pluginReloadPreview', 'pluginReloadApply', 'pluginReloadState', 'pluginReloadCancel',
        'pluginConnectionState', 'pluginConnectionChooseProfile', 'pluginConnectionForgetProfile',
        'pluginChoosePath', 'themeScene', 'themePoster', 'themeImage', 'customBackgroundState', 'customBackgroundImage',
        'customBackgroundImport', 'customBackgroundSave', 'customBackgroundRemove',
        'pluginBackgroundImage', 'pluginBackgroundFailed', 'pluginBackgroundVisible', 'pluginBackgroundRestore'].includes(method);
      // CapabilityService selects its trusted scope after freezing the package.
      // Discovery network work and data-only themes must not block Remote I/O.
      const shared = capabilityMutation && !['capabilityMutate', 'pluginUpdateApply', 'pluginRemovalApply'].includes(method)
        || ['login', 'logout', 'savedChannel', 'saveMcp', 'saveProvider', 'deleteProvider', 'saveNetwork', 'saveWebSearch', 'saveModelServices', 'prepareStepPage', 'finishFirstRun'].includes(method);
      if (method === 'saveModelServices' && settingsMutation) throw new Error('model-services:busy');
      if ((shared || method === 'capabilityMutate' || method === 'pluginUpdateApply' || method === 'pluginRemovalApply') && speechSaving) throw new Error('Speech settings operation in progress');
      if ((shared || method === 'capabilityMutate' || method === 'pluginUpdateApply' || method === 'pluginRemovalApply') && capabilityGate.active)
        throw new Error('Shared settings operation in progress');
      if ((shared || method === 'capabilityMutate' || method === 'pluginUpdateApply' || method === 'pluginRemovalApply') && !capabilityService.available)
        throw new Error('capability:management-unavailable');
      if (capabilityMutation && (settingsMutation || undoBusy || transition || updateInstalling || quitting || quitPending))
        throw new Error('Shared settings operation in progress');
      if (undoBusy && ['moveSessionToProject', 'prepareStepPage', 'removeWorkspace', 'relocateWorkspace', 'beginSession', 'chooseSessionProject', 'createDraftSession', 'command', 'branchSession', 'cloneSession', 'retryMessage', 'restart', 'workspace', 'chooseWorkspace',
        'switchSession', 'navigateSession', 'newIndependentSession', 'deleteSession', 'deleteArchivedSessions', 'login', 'logout', 'saveMcp', 'saveProvider', 'deleteProvider', 'saveNetwork'].includes(method))
        throw new Error('Undo in progress');
      if (settingsMutation && ['moveSessionToProject', 'prepareStepPage', 'removeWorkspace', 'relocateWorkspace', 'beginSession', 'chooseSessionProject', 'createDraftSession', 'command', 'branchSession', 'cloneSession', 'retryMessage', 'restart', 'workspace', 'chooseWorkspace', 'switchSession', 'navigateSession', 'newIndependentSession', 'deleteSession', 'deleteArchivedSessions', 'login', 'logout', 'saveMcp', 'saveProvider', 'deleteProvider', 'saveNetwork', 'saveWebSearch', 'discoverProviderModels', 'testProvider', 'testNetwork', 'finishFirstRun'].includes(method)) throw new Error('Shared settings operation in progress');
      const speechOperation = ['speechSettings', 'saveSpeech', 'acknowledgeSpeech', 'beginSpeech', 'transcribeSpeech', 'finishSpeech', 'cancelSpeech', 'realtimeVoice'].includes(method);
      if (method === 'beginSiteDraft' && (settingsMutation || undoBusy || providerApplication)) throw new Error('Shared settings operation in progress');
      if (!capabilityRead && !speechOperation && !['capabilityMutate', 'pluginUpdateApply', 'pluginRemovalApply', 'webSearchSettings', 'saveWebSearch', 'beginSiteDraft', 'stepPageState', 'prepareStepPage',
        'projectTaskWorktrees', 'openProjectTaskWorktreeFolder',
        'runtimeTasks', 'runtimeTaskAction', 'managedTaskAction', 'retryProviderSettings', 'clm', 'clmAction', 'saveProvider', 'deleteProvider'].includes(method) && !updateInstalling && providerSettingsPending && !settingsMutation && canApplyProviders()) {
        await applyProviderSettings();
        if (shared && (settingsMutation || speechSaving || capabilityGate.active || !capabilityService.available))
          throw new Error(method === 'saveModelServices' ? 'model-services:busy' : 'Shared settings operation in progress');
      }
      if (rendererGenerations.get(senderId) !== generation) throw new Error('Window reloaded; retry the current action');
      if (surface === 'main' && (shared || ['settings', 'beginSession', 'chooseSessionProject', 'createDraftSession',
        'navigateSession', 'switchSession', 'newIndependentSession', 'workspace', 'chooseWorkspace', 'restart',
        'miniChatOpen', 'miniChatReturn'].includes(method))) { speech.cancel(); realtimeVoice.cancel(); }
      if (shared && miniNavigation.busy) throw new Error('MiniChat conversation is opening');
      if (shared && (settingsMutation || capabilityGate.active || speechSaving || undoBusy || !capabilityService.available))
        throw new Error('Shared settings operation in progress');
      if (shared) settingsMutation = true;
      try { return await handle(method, args, surface, markCapabilityPhase, {
        taskCurrent: () => !event.sender.isDestroyed() && event.sender === window.webContents
          && rendererGenerations.get(senderId) === generation && !quitting && !quitPending && !updateInstalling,
      }); }
      catch (error) {
        const failure = new Error(error instanceof Error ? error.message : 'Desktop operation failed');
        if (method === 'capabilityMutate') Object.assign(failure, { details: capabilityFailureDetails(error) });
        throw failure;
      }
      finally {
        if (shared) { settingsMutation = !capabilityService.runtimeAvailable; flushBindingNotifications(); }
        if (shared || method === 'capabilityMutate' || method === 'pluginUpdateApply' || method === 'pluginRemovalApply') await pluginHosts.resumeDeferred();
      }
    }, (error, details) => crashLog.record('capability-operation', error, details));
    if (method === 'command' && args[0] === 'prompt' && args[1]?.composerReceipt !== undefined) {
      const worker = runtimes.workers.get(args[2] ?? selectedRuntime(surface)!);
      const owner = worker?.state?.sessionId ? { sessionId: worker.state.sessionId } : undefined;
      const result = await composers.submit(text(args[1].composerReceipt, 80), owner, execute);
      if (owner && Array.isArray(args[1].files)) for (const id of args[1].files) {
        if (typeof id === 'string') pastedText.settle(owner, id, () => composers.hasPastedText(owner, id));
      }
      return result;
    }
    const result = execute();
    if (method === 'navigateSession' && typeof args[0] === 'string' && Number.isSafeInteger(args[1]) && args[1] > 0) {
      const previewAbort = new AbortController();
      coldNavigations.set(surface, { sessionId: args[0], revision: args[1], issuer: issuer + args[1], result,
        intent: savedSelection(args[0], previewAbort.signal), previewAbort });
    }
    return result;
  });
  {
    startup = (async () => {
      const initialDraft = sessionDraft;
      try {
        await beginSession(preferences.workspaces.find(path => pathKey(path) === pathKey(preferences.workspace ?? '')));
      } catch (error) {
        if (sessionDraft === initialDraft) sessionDraft = undefined;
        status = 'disconnected';
        await runtimes.stopAll();
        if (error instanceof WorkspaceDirectoryError) startupWorkspaceIssue = error.path;
        else startupError = error instanceof Error ? error.message : 'Could not start an independent session';
        await crashLog.record('startup-failure', error, (error as { details?: Record<string, unknown> }).details ?? {});
      }
    })();
  }
  workerReady = workerHost.initialize().catch(async () => {
    await crashLog.record('workers', new Error('Worker startup unavailable'));
  });
  externalReady = startup.then(async () => {
    if (externalBootError || quitting || quitPending || updateInstalling) return;
    try { await externalConnectors.initialize(); }
    catch {
      externalBootError = true;
      await crashLog.record('external-connectors', new Error('External connector storage unavailable'));
    }
  });
  void startup.then(async () => {
    if (!quitting && !quitPending && !updateInstalling) { await listSessions(); await remote.resume(); }
  }).catch(() => {});
  void startup.then(() => tryAutomaticCron());
  if (sessionOwnedCron) void startup.then(() => {
    setInterval(() => void trySessionCronWake(), 15_000).unref();
    void trySessionCronWake();
  });
  if (process.env.DESKTOP_DEV_URL && !app.isPackaged) await window.loadURL(process.env.DESKTOP_DEV_URL);
  else await window.loadFile(join(__dirname, 'renderer/index.html'));
  if (restoreRequested) { restoreRequested = false; showMainWindow(); }
  if (process.platform === 'darwin' && app.isPackaged) {
    const updateResult = await acknowledgeMacUpdate(updateRoot, macAppTarget(), updateVersion);
    if (updateResult === 'rolled-back' || updateResult === 'recovery-required') void dialog.showMessageBox(window, {
      type: 'warning', message: preferences.language === 'zh' ? '更新未完成' : 'Update did not complete',
      detail: preferences.language === 'zh' ? '新版本未能启动，已尝试恢复原版本。请在发布页下载安装；系统安全提示和应用目录权限可能阻止替换。会话和设置保留。'
        : 'The new version did not start. Recovery was attempted. Download from Releases and check system security prompts and application-folder permissions. Sessions and settings are retained.',
    });
  }

  // Update checks are independent of runtime/model startup and never block first paint.
  if (['win32', 'darwin'].includes(process.platform) && app.isPackaged && !noAcceptanceFocus && !isolatedPreview && !residentDaily) {
    const check = () => { if (!quitting && preferences.autoCheckUpdates !== false) void updates.check(); };
    setTimeout(check, 10_000).unref();
    setInterval(check, 6 * 60 * 60 * 1000).unref();
  }
}).catch(async error => {
  if (startupCancelled || quitting || quitPending) return;
  await crashLog.record('startup-failure', error, (error as { details?: Record<string, unknown> }).details ?? {});
  if (startupWindow?.active) { startupWindow.fail(startupFailure); return; }
  if (!noAcceptanceFocus) dialog.showErrorBox('Desktop for Step Code',
    startupFailure === 'PLUGIN_UPDATE_RECOVERY_REQUIRED' ? startupPluginUpdateRecoveryNotice : String(error));
  pluginFrontends?.invalidate();
  quitting = true; void pluginReloads.close().then(() => Promise.all([historyReaders.close(), remote.shutdown(), webRemote.stop(), workerHost.shutdown(), externalConnectors.shutdown(), sessionImports.close(), runtimes.stopAll(), admin.stop(), capabilityService.stop(), collaboration.stop(), terminals.stopAll(), pluginHosts.close(), hookRuntime.dispose()])).finally(() => app.quit());
});
