import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DesktopBridge, DesktopTheme, FilePreviewDropEvent, FilePreviewDropIssue } from '../src/contracts';
import { MAX_FILE_PREVIEW_TABS } from '../src/file-preview-interaction';

window.addEventListener('desktop-shell-ready', () => ipcRenderer.send('desktop:shell-ready'), { once: true });

// The main process owns the resolved theme. Asking synchronously here, while the
// preload runs before every page script, is what makes the first frame correct:
// the inline bootstrap in index.html reads window.desktopTheme.resolved before
// the React module executes. The renderer cannot resolve the system value
// itself, because prefers-color-scheme stays light in this packaged renderer.
let resolvedTheme: Omit<DesktopTheme, 'resolved' | 'firstFrame'> & { theme: 'light' | 'dark' } = { theme: 'light', systemDark: false };
try {
  const answer = ipcRenderer.sendSync('desktop:resolved-theme');
  if (answer?.theme === 'dark' || answer?.theme === 'light') resolvedTheme = { ...answer, systemDark: Boolean(answer.systemDark) };
} catch (error) {
  resolvedTheme = { theme: 'light', systemDark: false };
}

// Records the first data-theme write in document order. This observer is
// installed before any page script runs, so the value it captures is the inline
// bootstrap's write, never the React effect; readyState stays 'loading' then.
const firstFrame: ReturnType<DesktopTheme['firstFrame']> = { readyState: '' };
new MutationObserver(() => {
  if (firstFrame.theme) return;
  const value = document.documentElement?.getAttribute('data-theme');
  if (!value) return;
  firstFrame.theme = value;
  firstFrame.palette = document.documentElement.dataset.palette;
  firstFrame.background = document.documentElement.style.getPropertyValue(`--theme-${value}-bg`);
  firstFrame.primary = document.documentElement.style.getPropertyValue(`--theme-${value}-primary`);
  firstFrame.readyState = document.readyState;
}).observe(document, { attributes: true, attributeFilter: ['data-theme'], subtree: true });

const invoke = (method: string, ...args: unknown[]) => ipcRenderer.invoke('desktop', method, ...args);
const github = (method: string, value?: unknown) => ipcRenderer.invoke('desktop-github', method, value);
const gitlab = (method: keyof import('../src/gitlab-contract').GitLabBridge, value?: unknown) => ipcRenderer.invoke('desktop-gitlab', method, value);
const invokeSsh = (method: string, ...args: unknown[]) => ipcRenderer.invoke('desktop-ssh', method, ...args);
const previewDropListeners = new Set<(event: FilePreviewDropEvent) => void>();
let previewDropId = 0;
const bridge: DesktopBridge = {
  ssh: {
    hosts: () => invokeSsh('hosts'),
    candidates: () => invokeSsh('candidates'),
    deployment: id => invokeSsh('deployment', id),
    install: (id, digest, previous, path) => invokeSsh('install', id, digest, previous, path),
    chooseIdentity: () => invokeSsh('chooseIdentity'),
    inspectHost: input => invokeSsh('inspectHost', input),
    testHost: (probeId, fingerprint) => invokeSsh('testHost', probeId, fingerprint),
    saveHost: (probeId, fingerprint, replaceId) => invokeSsh('saveHost', probeId, fingerprint, replaceId),
    removeHost: id => invokeSsh('removeHost', id),
    connect: (id, attachOnly) => invokeSsh('connect', id, attachOnly),
    disconnect: id => invokeSsh('disconnect', id),
    loginStep: (id, args) => invokeSsh('loginStep', id, args),
    chooseAttachments: (id, scope) => invokeSsh('chooseAttachments', id, scope),
    importFile: (id, scope, file) => {
      const path = webUtils.getPathForFile(file);
      if (!path) return Promise.reject(new Error('This file has no local path'));
      return invokeSsh('importFile', id, scope, path);
    },
    upload: (id, args, files) => invokeSsh('upload', id, args, files),
    onDisconnected: receive => {
      const listener = (_event: Electron.IpcRendererEvent, id: string, reason: string) => receive(id, reason);
      ipcRenderer.on('desktop-ssh:disconnected', listener);
      return () => { ipcRenderer.off('desktop-ssh:disconnected', listener); };
    },
    call: (id, op, args) => invokeSsh('call', id, op, args),
    forwards: id => invokeSsh('forwards', id),
    forward: (id, port) => invokeSsh('forward', id, port),
    unforward: (id, forwardId) => invokeSsh('unforward', id, forwardId),
    openPreview: (id, forwardId) => invokeSsh('openPreview', id, forwardId),
    browserScope: (id, scope) => invokeSsh('browserScope', id, scope),
    previewInPanel: (id, scope, forwardId) => invokeSsh('previewInPanel', id, scope, forwardId),
  },
  networkSettings: () => invoke('networkSettings'),
  saveNetwork: config => invoke('saveNetwork', config),
  testNetwork: url => invoke('testNetwork', url),
  speechSettings: () => invoke('speechSettings'),
  webSearchSettings: () => invoke('webSearchSettings'),
  modelServicesSettings: () => invoke('modelServicesSettings'),
  promptSuggestion: (owner, prefix, requestId, round) => invoke('promptSuggestion', owner, prefix, requestId, round),
  cancelPromptSuggestion: requestId => invoke('cancelPromptSuggestion', requestId),
  dismissReplyPrediction: (owner, round) => invoke('dismissReplyPrediction', owner, round),
  saveModelServices: input => invoke('saveModelServices', input),
  saveWebSearch: (revision, edit) => invoke('saveWebSearch', revision, edit),
  saveSpeech: (config, revision, key) => invoke('saveSpeech', config, revision, key),
  acknowledgeSpeech: revision => invoke('acknowledgeSpeech', revision),
  beginSpeech: owner => owner === undefined ? invoke('beginSpeech') : invoke('beginSpeech', owner),
  transcribeSpeech: (id, audio, sequence) => invoke('transcribeSpeech', id, audio, sequence),
  finishSpeech: id => invoke('finishSpeech', id),
  cancelSpeech: id => invoke('cancelSpeech', id),
  surface: process.argv.includes('--desktop-plugin-window') ? 'plugin' : process.argv.includes('--desktop-mini-chat') ? 'mini' : 'main',
  pluginWindowOpen: input => invoke('pluginWindowOpen', input),
  pluginFrontend: input => invoke('pluginFrontend', input),
  pluginWebuiOpen: input => invoke('pluginWebuiOpen', input),
  pluginWebuiService: input => invoke('pluginWebuiService', input),
  pluginSidebarList: () => invoke('pluginSidebarList'),
  pluginSidebarPermissions: (id, context) => invoke('pluginSidebarPermissions', id, context),
  pluginSidebarDismissHost: (id, context) => invoke('pluginSidebarDismissHost', id, context),
  pluginSidebarLayout: (bounds, context) => invoke('pluginSidebarLayout', bounds, context),
  onPluginSidebarChanged: callback => {
    const listener = (_event: unknown, snapshot: import('../src/contracts').PluginSidebarSnapshot) => callback(snapshot);
    ipcRenderer.on('plugin-sidebar-changed', listener);
    return () => ipcRenderer.removeListener('plugin-sidebar-changed', listener);
  },
  onPluginFrontendsChanged: callback => {
    const listener = () => callback();
    ipcRenderer.on('plugin-frontends-changed', listener);
    return () => ipcRenderer.removeListener('plugin-frontends-changed', listener);
  },
  pluginWindowState: () => invoke('pluginWindowState'),
  pluginWindowConfigure: () => invoke('pluginWindowConfigure'),
  hookSettings: () => invoke('hookSettings'),
  hookSaveUser: input => invoke('hookSaveUser', input),
  hookSetEnabled: input => invoke('hookSetEnabled', input),
  hookPreviewProject: projectRef => invoke('hookPreviewProject', projectRef),
  hookImportProject: (projectRef, revision) => invoke('hookImportProject', projectRef, revision),
  hookPluginSettings: ref => invoke('hookPluginSettings', ref),
  hookSetPluginEnabled: input => invoke('hookSetPluginEnabled', input),
  hookProgress: (ref, view, projectRef) => invoke('hookProgress', ref, view, projectRef),
  hookRuntimeSettings: () => invoke('hookRuntimeSettings'),
  hookRuntimePluginSettings: ref => invoke('hookRuntimePluginSettings', ref),
  hookRuntimeAuthorize: input => invoke('hookRuntimeAuthorize', input),
  hookRuntimeDisable: (key, revision) => invoke('hookRuntimeDisable', key, revision),
  hookLocalChoose: input => invoke('hookLocalChoose', input),
  hookLocalAuthorize: input => invoke('hookLocalAuthorize', input),
  hookRuntimeAddResource: input => invoke('hookRuntimeAddResource', input),
  hookRuntimeRemoveResource: (id, revision) => invoke('hookRuntimeRemoveResource', id, revision),
  hookRuntimePanel: (ref, projectRef) => invoke('hookRuntimePanel', ref, projectRef),
  globalInstructions: () => invoke('globalInstructions'),
  instructionModules: () => invoke('instructionModules'),
  saveInstructionModules: (modules, revision) => invoke('saveInstructionModules', modules, revision),
  sessionInstructions: (target, update) => invoke('sessionInstructions', target, update),
  saveGlobalInstructions: (content, revision) => invoke('saveGlobalInstructions', content, revision),
  miniChatOpen: () => invoke('miniChatOpen'),
  miniChatState: () => invoke('miniChatState'),
  miniChatPin: pinned => invoke('miniChatPin', pinned),
  miniChatReturn: presentation => invoke('miniChatReturn', presentation),
  miniChatMainAction: (action, payload) => invoke('miniChatMainAction', action, payload),
  windowPresentation: (owner, value, revision) => invoke('windowPresentation', owner, value, revision),
  composerRead: owner => invoke('composerRead', owner),
  composerWrite: input => invoke('composerWrite', input),
  composerTake: (owner, revision) => invoke('composerTake', owner, revision),
  composerRestore: receipt => invoke('composerRestore', receipt),
  remoteState: () => invoke('remoteState'),
  remoteAction: action => invoke('remoteAction', action),
  webRemoteState: () => invoke('webRemoteState'),
  webRemoteAction: action => invoke('webRemoteAction', action),
  externalConnectorState: () => invoke('externalConnectorState'),
  workerState: () => invoke('workerState'),
  workerIndex: version => invoke('workerIndex', version),
  onWorkerInvalidated: callback => {
    const handler = (_: unknown, task?: string) => callback(task);
    ipcRenderer.on('worker-invalidated', handler);
    return () => ipcRenderer.removeListener('worker-invalidated', handler);
  },
  workerDetail: (taskId, attemptId, viewAttempt) => invoke('workerDetail', taskId, attemptId, viewAttempt),
  workerNative: operation => invoke('workerNative', operation),
  onWorkerDrop: (owner, callback) => {
    const listener = (key: string, paths: string[]) => { if (key === owner) callback(paths); };
    workerDrops.add(listener);
    return () => { workerDrops.delete(listener); };
  },
  workerLocalHistory: (binding, task, attempt, view) => invoke('workerLocalHistory', binding, task, attempt, view),
  workerTimeline: (binding, taskId, attemptId, viewAttempt, cursor) =>
    invoke('workerTimeline', binding, taskId, attemptId, viewAttempt, cursor),
  workerCheckout: (taskId, attemptId) => invoke('workerCheckout', taskId, attemptId),
  workerInventory: (binding, before, filter) => invoke('workerInventory', binding, before, filter),
  workerAction: action => invoke('workerAction', action),
  externalConnectorAction: action => invoke('externalConnectorAction', action),
  projectInstructions: owner => invoke('projectInstructions', owner),
  quickCommands: (project, update) => invoke('quickCommands', project, update),
  finishFirstRun: outcome => invoke('finishFirstRun', outcome),
  btwAsk: input => invoke('btwAsk', input),
  btwCancel: input => invoke('btwCancel', input),
  btwClear: input => invoke('btwClear', input),
  capabilityCatalog: () => invoke('capabilityCatalog'),
  draftSkills: () => invoke('draftSkills'),
  capabilitySkillDetail: id => invoke('capabilitySkillDetail', id),
  capabilitySkillFile: (id, fileId) => invoke('capabilitySkillFile', id, fileId),
  pluginDesktopCatalog: () => invoke('pluginDesktopCatalog'),
  pluginUpdatePreflight: input => invoke('pluginUpdatePreflight', input),
  pluginUpdateApply: input => invoke('pluginUpdateApply', input),
  pluginUpdateOperation: input => invoke('pluginUpdateOperation', input),
  pluginRemovalPreflight: input => invoke('pluginRemovalPreflight', input),
  pluginRemovalApply: input => invoke('pluginRemovalApply', input),
  pluginRemovalOperation: input => invoke('pluginRemovalOperation', input),
  pluginRemovalWait: input => invoke('pluginRemovalWait', input),
  pluginRemovalCancelWait: input => invoke('pluginRemovalCancelWait', input),
  pluginReloadStart: input => invoke('pluginReloadStart', input),
  pluginReloadPreview: input => invoke('pluginReloadPreview', input),
  pluginReloadApply: input => invoke('pluginReloadApply', input),
  pluginReloadState: input => invoke('pluginReloadState', input),
  pluginReloadCancel: input => invoke('pluginReloadCancel', input),
  pluginDocument: input => invoke('pluginDocument', input),
  pluginConnectionState: input => invoke('pluginConnectionState', input),
  pluginConnectionChooseProfile: input => invoke('pluginConnectionChooseProfile', input),
  pluginConnectionForgetProfile: input => invoke('pluginConnectionForgetProfile', input),
  githubStatus: scope => github('githubStatus', scope),
  githubAccess: input => github('githubAccess', input),
  githubPublish: input => github('githubPublish', input),
  githubSetEnabled: enabled => github('githubSetEnabled', enabled),
  githubConnect: input => github('githubConnect', input),
  githubAuthor: input => github('githubAuthor', input),
  githubDisconnect: input => github('githubDisconnect', input),
  githubSelect: input => github('githubSelect', input),
  githubRead: input => github('githubRead', input),
  githubChooseAsset: scope => github('githubChooseAsset', scope),
  githubPrepare: input => github('githubPrepare', input),
  githubCreateRepository: input => github('githubCreateRepository', input),
  githubConfirm: input => github('githubConfirm', input),
  githubReceipts: scope => github('githubReceipts', scope),
  githubVerify: input => github('githubVerify', input),
  gitlabStatus: scope => gitlab('gitlabStatus', scope),
  gitlabSetEnabled: enabled => gitlab('gitlabSetEnabled', enabled),
  gitlabConnect: input => gitlab('gitlabConnect', input),
  gitlabDisconnect: input => gitlab('gitlabDisconnect', input),
  gitlabSelect: input => gitlab('gitlabSelect', input),
  gitlabRead: input => gitlab('gitlabRead', input),
  gitlabPrepare: input => gitlab('gitlabPrepare', input),
  gitlabConfirm: input => gitlab('gitlabConfirm', input),
  pluginRepositoryInfo: input => invoke('pluginRepositoryInfo', input),
  pluginConfiguration: input => invoke('pluginConfiguration', input),
  pluginSaveConfiguration: input => invoke('pluginSaveConfiguration', input),
  pluginHostSettings: input => invoke('pluginHostSettings', input),
  pluginPermissions: input => invoke('pluginPermissions', input),
  pluginHostApprove: input => invoke('pluginHostApprove', input),
  pluginSaveHostSettings: input => invoke('pluginSaveHostSettings', input),
  pluginChoosePath: input => invoke('pluginChoosePath', input),
  themeScene: id => invoke('themeScene', id),
  themePoster: id => invoke('themePoster', id),
  themeImage: id => invoke('themeImage', id),
  customBackgroundState: () => invoke('customBackgroundState'),
  customBackgroundImage: revision => invoke('customBackgroundImage', revision),
  customBackgroundImport: () => invoke('customBackgroundImport'),
  customBackgroundSave: input => invoke('customBackgroundSave', input),
  pluginBackgroundImage: revision => invoke('pluginBackgroundImage', revision),
  pluginBackgroundFailed: revision => invoke('pluginBackgroundFailed', revision),
  pluginBackgroundRestore: revision => invoke('pluginBackgroundRestore', revision),
  pluginBackgroundVisible: () => invoke('pluginBackgroundVisible'),
  customBackgroundRemove: () => invoke('customBackgroundRemove'),
  capabilityMutate: input => invoke('capabilityMutate', input),
  capabilityImportSkill: () => invoke('capabilityImportSkill'),
  skillMigrationScan: source => source === undefined ? invoke('skillMigrationScan') : invoke('skillMigrationScan', source),
  skillMigrationPreview: id => invoke('skillMigrationPreview', id),
  skillMigrationFile: (id, fingerprint, path) => invoke('skillMigrationFile', id, fingerprint, path),
  skillMigrationApply: items => invoke('skillMigrationApply', items),
  bvrConfiguration: () => invoke('bvrConfiguration'),
  bvrSaveConfiguration: input => invoke('bvrSaveConfiguration', input),
  bvrCheckEnvironment: input => invoke('bvrCheckEnvironment', input),
  bvrChoosePath: kind => invoke('bvrChoosePath', kind),
  importScan: options => invoke('importScan', options),
  importPreview: id => invoke('importPreview', id),
  importStart: (selections, options) => invoke('importStart', selections, options),
  importJobs: () => invoke('importJobs'),
  importCancel: id => invoke('importCancel', id),
  importChooseDirectory: () => invoke('importChooseDirectory'),
  importChooseSource: kind => invoke('importChooseSource', kind),
  stepPageState: () => invoke('stepPageState'),
  prepareStepPage: () => invoke('prepareStepPage'),
  cronList: () => invoke('cronList'),
  cronCreate: input => invoke('cronCreate', input),
  cronDelete: (runtimeId, jobId, expected) => invoke('cronDelete', runtimeId, jobId, expected),
  cronUpdate: input => invoke('cronUpdate', input),
  cronOpenHost: runtimeId => invoke('cronOpenHost', runtimeId),
  cronRecoveryPreview: (key, sessionId) => invoke('cronRecoveryPreview', key, sessionId),
  cronRecover: (token, automatic, acknowledgeUnconfirmed) => invoke('cronRecover', token, automatic, acknowledgeUnconfirmed),
  cronDisableAutomatic: key => invoke('cronDisableAutomatic', key),
  platform: process.platform,
  appBuildInfo: () => invoke('appBuildInfo'),
  updateState: () => invoke('updateState'),
  checkUpdates: () => invoke('checkUpdates'),
  openUpdate: action => invoke('openUpdate', action),
  downloadUpdate: () => invoke('downloadUpdate'),
  cancelUpdateDownload: () => invoke('cancelUpdateDownload'),
  installUpdate: () => invoke('installUpdate'),
  onUpdateEvent: callback => {
    const listener = (_: unknown, state: import('../src/contracts').AppUpdateState) => callback(state);
    ipcRenderer.on('app-update', listener);
    return () => ipcRenderer.removeListener('app-update', listener);
  },
  fileOpen: (target, destination, browserContext) => invoke('fileOpen', target, destination, browserContext),
  fileOpenOptions: target => invoke('fileOpenOptions', target),
  onFilePreviewDrop: callback => {
    previewDropListeners.add(callback);
    return () => { previewDropListeners.delete(callback); };
  },
  releaseFilePreviewDrops: ids => ipcRenderer.invoke('desktop:file-preview-release', ids),
  browserOpenLink: (address, context) => invoke('browserOpenLink', address, context),
  artifactFiles: (runtimeId, paths) => invoke('artifactFiles', runtimeId, paths),
  conversationImage: (runtimeId, sessionId, reference) => invoke('conversationImage', runtimeId, sessionId, reference),
  artifactAction: (runtimeId, path, action) => invoke('artifactAction', runtimeId, path, action),
  linkPreview: url => invoke('linkPreview', url),
  rightPanelWidthMenu: (selected, position) => invoke('rightPanelWidthMenu', selected, position),
  browserList: () => invoke('browserList'),
  browserCreate: (address, context) => invoke('browserCreate', address, context),
  browserSelect: (id, context) => invoke('browserSelect', id, context),
  browserMove: (id, targetId, after, context) => invoke('browserMove', id, targetId, after, context),
  browserHandoff: (id, context) => invoke('browserHandoff', id, context),
  browserProfiles: () => invoke('browserProfiles'),
  browserProfileOpen: (profile, target, context) => invoke('browserProfileOpen', profile, target, context),
  browserProfileClear: (profile, domain) => invoke('browserProfileClear', profile, domain),
  browserPreset: (domain, mode, previous) => invoke('browserPreset', domain, mode, previous),
  browserClose: (id, context) => invoke('browserClose', id, context),
  browserAction: (id, action, address, context) => invoke('browserAction', id, action, address, context),
  browserLayout: (bounds, context) => invoke('browserLayout', bounds, context),
  onBrowserEvent: callback => {
    const listener = (_: unknown, event: import('../src/contracts').BrowserEvent) => callback(event);
    ipcRenderer.on('browser-event', listener);
    return () => ipcRenderer.removeListener('browser-event', listener);
  },
  terminalList: runtimeId => invoke('terminalList', runtimeId),
  onWorkerBtw: (generation, callback) => {
    const listener = (_: unknown, owner: string, event: import('../src/btw').BtwEvent) => {
      if (owner === generation) callback(event);
    };
    ipcRenderer.on('worker-btw-event', listener);
    return () => ipcRenderer.removeListener('worker-btw-event', listener);
  },
  onWorkerTerminal: (generation, callback) => {
    const listener = (_: unknown, owner: string, event: import('../src/contracts').TerminalEvent) => {
      if (owner === generation) callback(event);
    };
    ipcRenderer.on('worker-terminal-event', listener);
    return () => ipcRenderer.removeListener('worker-terminal-event', listener);
  },
  terminalCreate: runtimeId => invoke('terminalCreate', runtimeId),
  terminalWrite: (id, data) => invoke('terminalWrite', id, data),
  terminalResize: (id, cols, rows) => invoke('terminalResize', id, cols, rows),
  terminalAck: (id, seq) => invoke('terminalAck', id, seq),
  terminalClose: id => invoke('terminalClose', id),
  terminalPasteText: () => invoke('terminalPasteText'),
  onTerminalEvent: callback => {
    const listener = (_: unknown, event: import('../src/contracts').TerminalEvent) => callback(event);
    ipcRenderer.on('terminal-event', listener);
    return () => ipcRenderer.removeListener('terminal-event', listener);
  },
  reviewMenu: (runtimeId, kind, selected, position) => invoke('reviewMenu', runtimeId, kind, selected, position),
  repositoryStatus: scope => invoke('repositoryStatus', scope),
  repositoryUntrackedChildren: (scope, path, offset) => invoke('repositoryUntrackedChildren', scope, path, offset),
  repositoryGitGuidance: scope => invoke('repositoryGitGuidance', scope),
  repositoryGitDetails: scope => invoke('repositoryGitDetails', scope),
  repositoryGitDiff: (scope, group, path) => invoke('repositoryGitDiff', scope, group, path),
  repositoryGitPrepare: (scope, operation) => invoke('repositoryGitPrepare', scope, operation),
  repositoryGitPreviewDiff: (scope, id, path) => invoke('repositoryGitPreviewDiff', scope, id, path),
  repositoryGitApply: (scope, id) => invoke('repositoryGitApply', scope, id),
  repositoryGitHistory: (scope, cursor) => invoke('repositoryGitHistory', scope, cursor),
  repositoryGitCommit: (scope, sha, parent, path) => invoke('repositoryGitCommit', scope, sha, parent, path),
  saveGitTemplates: (project, templates) => invoke('saveGitTemplates', project, templates),
  repositoryDiff: (runtimeId, base) => invoke('repositoryDiff', runtimeId, base),
  summary: runtimeId => invoke('summary', runtimeId),
  backgroundAgents: (runtimeId, sessionId) => invoke('backgroundAgents', runtimeId, sessionId),
  stopBackgroundAgent: (runtimeId, sessionId, laneId) => invoke('stopBackgroundAgent', runtimeId, sessionId, laneId),
  replyBackgroundAgent: request => invoke('replyBackgroundAgent', request),
  workflows: (runtimeId, sessionId) => invoke('workflows', runtimeId, sessionId),
  clm: (runtimeId, entryId) => invoke('clm', runtimeId, entryId),
  clmAction: (runtimeId, sessionId, action, guidance) => invoke('clmAction', runtimeId, sessionId, action, guidance),
  runtimeTasks: () => invoke('runtimeTasks'),
  managedTaskAction: (taskId, action) => invoke('managedTaskAction', taskId, action),
  runtimeTaskAction: (target, action) => invoke('runtimeTaskAction', target, action),
  retryProviderSettings: () => invoke('retryProviderSettings'),
  repositoryFileDiff: (runtimeId, base, path) => invoke('repositoryFileDiff', runtimeId, base, path),
  turnUndo: (runtimeId, toolIds, action, token) => invoke('turnUndo', runtimeId, toolIds, action, token),
  windowControl: action => invoke('windowControl', action),
  quitRespond: (id, confirmed) => invoke('quitRespond', id, confirmed),
  systemTheme: () => ipcRenderer.invoke('desktop-system-theme'),
  newIndependentSession: () => invoke('newIndependentSession'), openSessionFolder: () => invoke('openSessionFolder'), openWorkspaceFolder: path => invoke('openWorkspaceFolder', path),
  snapshot: () => invoke('snapshot'), chooseWorkspace: () => invoke('chooseWorkspace'), workspace: path => invoke('workspace', path),
  setRuntimeExecutionMode: mode => ipcRenderer.invoke('desktop-runtime-execution-mode', mode),
  contextMessages: (runtimeId, sessionId) => invoke('contextMessages', runtimeId, sessionId),
  removeWorkspace: path => invoke('removeWorkspace', path), relocateWorkspace: path => invoke('relocateWorkspace', path),
  moveSessionToProject: (id, destination) => invoke('moveSessionToProject', id, destination),
  beginSession: (workspace, resume) => invoke('beginSession', workspace, resume),
  beginSiteDraft: (id, workspace, chooseFolder) => invoke('beginSiteDraft', id, workspace, chooseFolder),
  siteList: () => invoke('siteList'),
  siteFavicon: id => invoke('siteFavicon', id),
  siteSaveKey: key => invoke('siteSaveKey', key),
  siteDetail: id => invoke('siteDetail', id),
  sitePreview: (key, id, version) => invoke('sitePreview', key, id, version),
  sitePreviewLayout: (key, bounds) => invoke('sitePreviewLayout', key, bounds),
  sitePreviewClose: key => invoke('sitePreviewClose', key),
  siteOpenExternal: id => invoke('siteOpenExternal', id),
  draftWorkspaceChoices: draftId => invoke('draftWorkspaceChoices', draftId),
  setDraftTaskWorkspace: (draftId, isolated, target) => invoke('setDraftTaskWorkspace', draftId, isolated, target),
  openTaskWorkspaceFolder: sessionId => invoke('openTaskWorkspaceFolder', sessionId),
  projectTaskWorktrees: project => invoke('projectTaskWorktrees', project),
  openProjectTaskWorktreeFolder: (project, sessionId) => invoke('openProjectTaskWorktreeFolder', project, sessionId),
  chooseSessionProject: () => invoke('chooseSessionProject'),
  editProjectSources: project => invoke('editProjectSources', project),
  chooseProjectSourceFolder: editId => invoke('chooseProjectSourceFolder', editId),
  saveProjectSources: (editId, folders) => invoke('saveProjectSources', editId, folders),
  createDraftSession: draftId => invoke('createDraftSession', draftId),
  sessionStartup: (runtimeId, sessionId) => invoke('sessionStartup', runtimeId, sessionId),
  command: (type, args, runtimeId) => invoke('command', type, args, runtimeId), sessions: () => invoke('sessions'), switchSession: id => invoke('switchSession', id),
  renameSession: (id, name) => invoke('renameSession', id, name),
  changeSessionLabel: (id, action) => invoke('changeSessionLabel', id, action),
  navigateSession: (id, revision) => invoke('navigateSession', id, revision),
  sessionReading: (id: string, revision?: number) => invoke('sessionReading', id, revision),
  sessionSelectionPreview: (id, revision) => invoke('sessionSelectionPreview', id, revision),
  coldComposerTake: (owner, revision, navigation) => invoke('coldComposerTake', owner, revision, navigation),
  coldCancel: id => invoke('coldCancel', id),
  coldSubmissionState: id => invoke('coldSubmissionState', id),
  coldResolve: (id, restore) => invoke('coldResolve', id, restore),
  cancelSessionReading: revision => invoke('cancelSessionReading', revision),
  branchSession: (kind, entryId, runtimeId) => invoke('branchSession', kind, entryId, runtimeId),
  cloneSession: id => invoke('cloneSession', id),
  retryMessage: (entryId, message, runtimeId) => invoke('retryMessage', entryId, message, runtimeId),
  deleteSession: id => invoke('deleteSession', id), restart: runtimeId => invoke('restart', runtimeId), settings: () => invoke('settings'),
  compactionSettings: () => invoke('compactionSettings'),
  subagentRoleSettings: () => invoke('subagentRoleSettings'),
  subagentDefinitions: () => invoke('subagentDefinitions'),
  saveSubagentDefinition: input => invoke('saveSubagentDefinition', input),
  removeSubagentDefinition: input => invoke('removeSubagentDefinition', input),
  revokePluginSubagentRole: (runtimeId, sessionId, roleId) => invoke('revokePluginSubagentRole', runtimeId, sessionId, roleId),
  saveSubagentRole: (role, model) => invoke('saveSubagentRole', role, model),
  saveCompactionSettings: update => invoke('saveCompactionSettings', update),
  accountAllowance: (refresh, savedRevision) => invoke('accountAllowance', refresh, savedRevision),
  cancelAccountAllowance: savedRevision => invoke('cancelAccountAllowance', savedRevision),
  estimateSettings: () => invoke('estimateSettings'),
  usageOverview: () => invoke('usageOverview'),
  searchSessions: query => invoke('searchSessions', query),
  cancelSessionSearch: id => invoke('cancelSessionSearch', id),
  projectMemory: view => invoke('projectMemory', view),
  changeProjectMemory: (change, view) => invoke('changeProjectMemory', change, view),
  deviceStorage: () => invoke('deviceStorage'),
  deviceStorageLocations: () => invoke('deviceStorageLocations'),
  openStorageLocation: id => invoke('openStorageLocation', id),
  clearDeviceStorage: id => invoke('clearDeviceStorage', id),
  openDeviceStorageFolder: id => invoke('openDeviceStorageFolder', id),
  setEstimateRules: (rules, accountRef) => invoke('setEstimateRules', rules, accountRef),
  deleteArchivedSessions: ids => invoke('deleteArchivedSessions', ids),
  login: (profile, key) => invoke('login', profile, key), cancelLogin: () => invoke('cancelLogin'), logout: () => invoke('logout'),
  savedChannel: (action, revision) => invoke('savedChannel', action, revision),
  saveProvider: (provider, key) => invoke('saveProvider', provider, key),
  discoverProviderModels: (provider, key) => invoke('discoverProviderModels', provider, key),
  testProvider: (provider, modelId, key) => invoke('testProvider', provider, modelId, key),
  cancelProviderTest: () => invoke('cancelProviderTest'),
  deleteProvider: id => invoke('deleteProvider', id),
  saveMcp: (name, config, secrets) => invoke('saveMcp', name, config, secrets), preferences: patch => invoke('preferences', patch),
  listFeedbackTurns: (runtimeId, sessionId) => invoke('listFeedbackTurns', runtimeId, sessionId),
  previewFeedback: (runtimeId, sessionId, options) => invoke('previewFeedback', runtimeId, sessionId, options),
  saveFeedback: (runtimeId, sessionId, token, destination) => invoke('saveFeedback', runtimeId, sessionId, token, destination),
  openFeedbackFolder: () => invoke('openFeedbackFolder'),
  images: () => invoke('images'), diagnostics: () => invoke('diagnostics'),
  chooseAttachments: () => invoke('chooseAttachments'),
  importFile: file => {
    const path = webUtils.getPathForFile(file);
    if (!path) return Promise.reject(new Error('This file has no local path'));
    return invoke('importFile', path);
  },
  importClipboardImage: (data, mimeType, name) => invoke('importClipboardImage', data, mimeType, name),
  setPasteRecovery: (owner, pending) => invoke('setPasteRecovery', owner, pending),
  importPastedText: (owner, text) => invoke('importPastedText', owner, text),
  discardPastedText: (owner, id) => invoke('discardPastedText', owner, id),
  imageAction: (action, src, name) => invoke('imageAction', action, src, name),
  saveDiagramSvg: svg => invoke('saveDiagramSvg', svg),
  copyText: text => invoke('copyText', text),
  onEvent: callback => { const handler = (_: unknown, event: any) => callback(event); ipcRenderer.on('runtime-event', handler); return () => ipcRenderer.removeListener('runtime-event', handler); },
};
const workerDrops = new Set<(key: string, paths: string[]) => void>();
contextBridge.exposeInMainWorld('desktop', bridge);
if (bridge.surface === 'main' && process.isMainFrame) {
  const panel = (target: EventTarget | null) => target instanceof Element
    ? target.closest('#file-panel[aria-hidden="false"]:not([inert])') : null;
  window.addEventListener('drop', event => {
    if (!event.isTrusted || !panel(event.target) || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    const privateOwner = panel(event.target)?.getAttribute('data-private-owner');
    if (privateOwner) {
      const paths = Array.from(event.dataTransfer.files).slice(0, MAX_FILE_PREVIEW_TABS)
        .map(file => webUtils.getPathForFile(file)).filter(Boolean);
      for (const listener of workerDrops) listener(privateOwner, paths);
      return;
    }
    const listeners = [...previewDropListeners];
    if (!listeners.length) return;
    const id = ++previewDropId;
    const issues: FilePreviewDropIssue[] = [];
    const paths: string[] = [];
    const files = event.dataTransfer.files;
    for (const file of Array.from(files).slice(0, MAX_FILE_PREVIEW_TABS)) {
      const path = webUtils.getPathForFile(file);
      if (path) paths.push(path);
      else issues.push({ name: file.name, reason: 'native' });
    }
    if (!files.length) issues.push({ reason: 'native' });
    if (files.length > MAX_FILE_PREVIEW_TABS) issues.push({ reason: 'too-many' });
    for (const listener of listeners) listener({ id });
    // The path-bearing channel is private to this trusted event handler, never on the bridge.
    void (paths.length ? ipcRenderer.invoke('desktop:file-preview-drop', paths) : Promise.resolve({ files: [], issues: [] }))
      .then(result => ({ files: result.files, issues: [...issues, ...result.issues] }),
        () => ({ files: [], issues: [...issues, { reason: 'context' as const }] }))
      .then(result => { for (const listener of listeners) if (previewDropListeners.has(listener)) listener({ id, result }); });
  }, true);

  // Menu accelerators are dispatched above the DOM. Report actual preview focus
  // so the host can bypass only those accelerators without swallowing the DOM key.
  let zoomFocus = false;
  const updateZoomFocus = () => {
    const next = Boolean(panel(document.activeElement)?.hasAttribute('data-preview-text-zoom'));
    if (next === zoomFocus) return;
    zoomFocus = next;
    ipcRenderer.send('desktop:file-preview-zoom-focus', next);
  };
  window.addEventListener('focusin', updateZoomFocus);
  window.addEventListener('focusout', () => queueMicrotask(updateZoomFocus));
  new MutationObserver(updateZoomFocus).observe(document, {
    subtree: true, attributes: true, attributeFilter: ['data-preview-text-zoom', 'inert'],
  });
}
const theme: DesktopTheme = {
  themePacks: resolvedTheme.themePacks,
  customBackground: resolvedTheme.customBackground,
  themeMotion: resolvedTheme.themeMotion,
  themeBrightness: resolvedTheme.themeBrightness,
  preference: resolvedTheme.preference,
  accentColor: resolvedTheme.accentColor,
  palette: resolvedTheme.palette,
  tokens: resolvedTheme.tokens,
  resolved: resolvedTheme.theme,
  systemDark: resolvedTheme.systemDark,
  firstFrame: () => ({ ...firstFrame }),
};
contextBridge.exposeInMainWorld('desktopTheme', theme);
