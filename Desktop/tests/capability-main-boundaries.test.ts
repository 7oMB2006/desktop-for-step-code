import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { CapabilityGate } from '../electron/capability-gate';
import type { CapabilityPolicy } from '../electron/capability-policy';
import { capabilityFailureCode, capabilityFailureDetails } from '../electron/capability-failure.mjs';
import { CapabilityService } from '../electron/capability-service';
import { PluginBackground } from '../electron/plugin-background';
import { nextHookWorkspaceGenerations } from '../electron/hook-projects';
import { RpcManagementStopError, type RpcProcess } from '../electron/runtime';
import { pluginWindowMethodAllowed } from '../electron/plugin-window-policy';
import { canonicalizeWorkspaceAliases, forgetSessionWorkspace, registeredWorkspace, removeWorkspace, sessionProject,
  workspaceKey } from '../electron/workspace-management';
import { projectSourceFolders } from '../src/project-source-folders';
import { DEFAULT_BACKGROUND_OPTIONS } from '../src/custom-background';
import { resolveTheme } from '../src/theme';
import { forgetSessionLabels, normalizeSessionLabels } from '../src/session-labels';

const file = ts.createSourceFile('main.ts', readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
function find(predicate: (node: ts.Node) => boolean): ts.Node {
  let result: ts.Node | undefined;
  const visit = (node: ts.Node) => { if (predicate(node)) result = node; else ts.forEachChild(node, visit); };
  visit(file);
  assert.ok(result);
  return result;
}
test('startup awaits the permission store before plugin recovery can revoke grants', () => {
  const startup = find(node => ts.isCallExpression(node) && node.expression.getText(file) === 'app.whenReady().then');
  const awaited = (name: string) => find(node => node.pos >= startup.pos && node.end <= startup.end
    && ts.isAwaitExpression(node) && node.expression.getText(file).startsWith(name));
  const load = awaited('pluginPolicies.load()');
  const recover = awaited('capabilityService.recover()');
  assert.ok(load.end < recover.pos);
});
const javascript = (source: string) => ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const mutationCase = find(node => ts.isCaseClause(node) && ts.isStringLiteral(node.expression)
  && node.expression.text === 'capabilityMutate') as ts.CaseClause;
const acquireMutation = find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'acquirePluginRuntimeMutation');

function mutationFixture(policy: CapabilityPolicy, unsafeFailure = false, mutationError?: Error, refreshError?: Error) {
  let refreshes = 0, idleChecks = 0, reconciliations = 0;
  const notifications: { type: string }[] = [];
  const service = {
    runtimeAvailable: true,
    async mutate(_input: unknown, guard: (policy: CapabilityPolicy) => Promise<() => void>) {
      const release = await guard(policy);
      try {
        if (unsafeFailure) {
          this.runtimeAvailable = false;
          throw new Error('capability:management-uncertain');
        }
        if (mutationError) throw mutationError;
        return { warnings: [] };
      } finally { release(); }
    },
  };
  const create = new Function('capabilityGate', 'capabilityService', 'guardIdle', 'assertPluginUnused', 'refreshThemePacks', 'syncCustomBackground', 'emit',
    javascript(`
      let settingsMutation = false;
      let watchChecks = 0;
      const localPluginWatch = { async reconcile() { watchChecks++; } };
      const transition = false, undoBusy = false, updateInstalling = false, quitting = false, quitPending = false;
      const cronWakeLaunches = { busy: false };
      const runtimes = { workers: new Map() }, preferences = {}, themePacks = { packs: [] };
      const window = { webContents: { send() {} } }, markCapabilityPhase = () => {};
      const flushBindingNotifications = () => {};
      ${acquireMutation.getText(file)}
      return { locked: () => settingsMutation, watchChecks: () => watchChecks,
        invoke: async args => { ${mutationCase.statements.map(node => node.getText(file)).join('\n')} } };
    `));
  return {
    ...create(new CapabilityGate(), service, async () => { idleChecks++; }, async () => {},
      async () => { refreshes++; if (refreshError) throw refreshError; }, async () => { reconciliations++; },
      (event: { type: string }) => notifications.push(event)),
    refreshes: () => refreshes, idleChecks: () => idleChecks, reconciliations: () => reconciliations, notifications,
  };
}

test('actual main discovery actions do not scan themes or persist appearance preferences', async () => {
  for (const action of ['marketplace-add', 'marketplace-update', 'marketplace-remove', 'marketplace-local', 'plugin-check-updates']) {
    const f = mutationFixture({ scope: 'discovery' });
    await f.invoke([action === 'marketplace-local' ? { action, mode: 'scan' } : { action }]);
    assert.equal(f.watchChecks(), ['marketplace-local', 'marketplace-remove'].includes(action) ? 1 : 0);
    assert.equal(f.refreshes(), 0);
    assert.equal(f.idleChecks(), 0);
    assert.equal(f.locked(), false);
    assert.equal(f.reconciliations(), 0);
    assert.deepEqual(f.notifications, [{ type: 'desktop_plugin_catalog_changed' }]);
  }
  const theme = mutationFixture({ scope: 'theme', pluginId: 'theme' });
  await theme.invoke([{ action: 'plugin-install' }]);
  assert.equal(theme.refreshes(), 1);
  assert.equal(theme.locked(), false);
  assert.equal(theme.reconciliations(), 0, 'Plugin mutation must not rebind built-in appearance');
  assert.deepEqual(theme.notifications, [{ type: 'desktop_plugin_catalog_changed' }]);
});

test('actual main preserves built-in appearance after partial plugin mutation and refresh failures', async () => {
  for (const action of ['plugin-install', 'plugin-update', 'plugin-remove']) {
    const failure = new Error(`partial ${action}`);
    const f = mutationFixture({ scope: 'runtime' }, false, failure);
    await assert.rejects(f.invoke([{ action }]), error => error === failure);
    assert.equal(f.refreshes(), 0);
    assert.equal(f.reconciliations(), 0);
    assert.equal(f.locked(), false);
    assert.deepEqual(f.notifications, [{ type: 'desktop_plugin_catalog_changed' }]);
  }
  const failure = new Error('theme refresh failed');
  const f = mutationFixture({ scope: 'theme' }, false, undefined, failure);
  await assert.rejects(f.invoke([{ action: 'plugin-remove' }]), error => error === failure);
  assert.equal(f.refreshes(), 1);
  assert.equal(f.reconciliations(), 0);
  assert.deepEqual(f.notifications, [{ type: 'desktop_plugin_catalog_changed' }]);
});

test('actual main retains its runtime barrier after an unconfirmed executable writer', async () => {
  const f = mutationFixture({ scope: 'runtime' }, true);
  await assert.rejects(f.invoke([{ action: 'skill-create' }]), /management-uncertain/);
  assert.equal(f.locked(), true);
  assert.equal(f.idleChecks(), 1);
  assert.equal(f.refreshes(), 0);
});

const ipcCall = find(node => ts.isCallExpression(node) && node.expression.getText(file) === 'ipcMain.handle'
  && node.arguments[0]?.getText(file) === "'desktop'") as ts.CallExpression;
const ipcSource = ipcCall.arguments[1].getText(file);
const miniMethods = find(node => ts.isVariableDeclaration(node) && node.name.getText(file) === 'miniMethods') as ts.VariableDeclaration;
const hookMethods = find(node => ts.isVariableDeclaration(node) && node.name.getText(file) === 'hookMethods') as ts.VariableDeclaration;
const hookWrites = find(node => ts.isVariableDeclaration(node) && node.name.getText(file) === 'hookWrites') as ts.VariableDeclaration;

const hookArguments: Record<string, unknown[]> = {
  hookSettings: [],
  hookSaveUser: [{ projectRef: 'project-ref', rule: { id: 'notify' } }],
  hookPreviewProject: ['project-ref'],
  hookImportProject: ['project-ref', 'revision'],
  hookSetEnabled: [{ key: 'rule-key', revision: 'revision', enabled: true }],
  hookPluginSettings: ['package-ref'],
  hookSetPluginEnabled: [{ ref: 'package-ref', projectRef: 'project-ref', ruleId: 'progress', revision: 'revision', enabled: false }],
  hookProgress: ['package-ref', 'progress', 'project-ref'],
  hookRuntimeSettings: [],
  hookRuntimePluginSettings: ['package-ref'],
  hookRuntimePanel: ['package-ref', 'project-ref'],
  hookRuntimeAuthorize: [{ ref: 'package-ref', projectRef: 'project-ref', handlerId: 'review', revision: 'revision', protection: true, bindings: {} }],
  hookRuntimeDisable: ['handler-key', 'revision'],
  hookLocalChoose: [{ scope: { id: 'review', on: 'prompt.beforeSubmit', origins: ['local'] }, args: [] }],
  hookLocalAuthorize: [{ ticket: 'ticket', projectRef: 'project-ref', protection: true, bindings: {} }],
  hookRuntimeAddResource: [{ kind: 'command.runRecipe', projectRef: 'project-ref', name: 'Test recipe', args: [] }],
  hookRuntimeRemoveResource: ['resource-id', 'revision'],
};

function ipcFixture(handler: (method: string, args: unknown[], surface: 'main' | 'mini',
  mark?: (phase: string) => void, options?: { hookAdminCurrent?: () => boolean }) => unknown = method => method) {
  const state = { applications: 0, submissions: 0, resumes: 0, generation: 1, reloadOnApply: false,
    reloadBeforeDispatch: false, miniBusy: false, destroyed: false, transition: false };
  const webContents = { id: 1, mainFrame: {}, isDestroyed: () => state.destroyed };
  const miniContents = { id: 2, mainFrame: {}, isDestroyed: () => false };
  const create = new Function('window', 'miniContents', 'state', 'applyProviderSettings', 'handle', 'capabilityFailureDetails', javascript(`
    let settingsMutation = false, transition = false;
    const providerApplication = undefined, providerSettingsPending = true, undoBusy = false;
    const speechSaving = false, speech = { cancel() {} }, realtimeVoice = { cancel() {} };
    const updateInstalling = false, quitting = false, quitPending = false;
    const capabilityGate = { active: false }, capabilityService = { available: true, runtimeAvailable: true };
    const pluginHosts = { async resumeDeferred() { state.resumes++; } };
    const flushBindingNotifications = () => {
      if (settingsMutation) throw new Error('Notifying before releasing settings');
    };
    const miniChat = { owns: event => event.sender === miniContents && event.senderFrame === miniContents.mainFrame };
    const pluginWindows = undefined;
    const miniMethods = ${miniMethods.initializer!.getText(file)};
    const hookMethods = ${hookMethods.initializer!.getText(file)};
    const hookWrites = ${hookWrites.initializer!.getText(file)};
    const rendererGenerations = { get: () => state.generation };
    const miniNavigation = { get busy() { return state.miniBusy; } };
    const runtimes = { workers: new Map() }, selectedRuntime = () => undefined, text = value => value;
    const coldNavigations = new Map();
    const detachColdNavigation = surface => coldNavigations.delete(surface);
    const composers = { submit: async (_receipt, _owner, execute) => { state.submissions++; return execute(); } };
    const canApplyProviders = () => true;
    const diagnoseCapabilityMutation = async (_method, _input, action) => {
      if (state.reloadBeforeDispatch) state.generation++;
      return action(() => {});
    };
    const crashLog = { record: async () => {} };
    const invoke = ${ipcSource};
    return (...args) => { transition = state.transition; return invoke(...args); };
  `));
  const invoke = create({ webContents }, miniContents, state, async () => {
    state.applications++;
    if (state.reloadOnApply) state.generation++;
  }, handler, capabilityFailureDetails);
  return {
    state,
    read: (method: string, ...args: unknown[]) => invoke({ sender: webContents, senderFrame: webContents.mainFrame }, method, ...args),
    miniRead: (method: string, ...args: unknown[]) => invoke({ sender: miniContents, senderFrame: miniContents.mainFrame }, method, ...args),
    untrustedRead: (method: string) => invoke({ sender: miniContents, senderFrame: {} }, method),
  };
}

test('retired BVR has no dedicated IPC or host lifecycle', () => {
  for (const name of ['main', 'preload']) {
    const source = readFileSync(new URL(`../electron/${name}.ts`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /bvr(?:Bridge|Settings|Configuration|SaveConfiguration|CheckEnvironment|ChoosePath)/i);
  }
});

test('actual main passive capability reads never trigger pending provider application or recovery', async () => {
  const f = ipcFixture();
  for (const method of [
    'capabilityCatalog', 'draftSkills', 'capabilitySkillDetail', 'capabilitySkillFile', 'pluginDesktopCatalog', 'pluginDocument', 'pluginRepositoryInfo', 'pluginConfiguration', 'pluginHostSettings', 'pluginChoosePath', 'pluginWindowOpen',
    'pluginFrontend', 'browserLayout', 'pluginSidebarList', 'pluginSidebarLayout',
    'pluginConnectionState', 'pluginConnectionChooseProfile', 'pluginConnectionForgetProfile',
    'themeScene', 'themePoster', 'themeImage',
    'customBackgroundState', 'customBackgroundImage', 'customBackgroundImport', 'customBackgroundSave', 'customBackgroundRemove',
    'capabilityMutate',
    'pluginUpdatePreflight', 'pluginUpdateOperation', 'pluginUpdateApply',
    'pluginRemovalPreflight', 'pluginRemovalOperation', 'pluginRemovalApply',
    'pluginReloadStart', 'pluginReloadPreview', 'pluginReloadApply', 'pluginReloadState', 'pluginReloadCancel',
  ]) assert.equal(await f.read(method), method);
  assert.equal(f.state.applications, 0);
  await f.read('beginSession');
  assert.equal(f.state.applications, 1);
});

test('Hook preload forwards only to current main IPC and blocks writes during transitions', async () => {
  const preload = ts.createSourceFile('preload.ts', readFileSync(new URL('../electron/preload.ts', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const bridge = preload.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : [])
    .find(node => node.name.getText(preload) === 'bridge');
  assert.ok(bridge?.initializer && ts.isObjectLiteralExpression(bridge.initializer));
  const properties = bridge.initializer.properties.filter(node => node.name && Object.hasOwn(hookArguments, node.name.getText(preload)));
  assert.equal(properties.length, Object.keys(hookArguments).length);
  const create = new Function('invoke', javascript(`return { ${properties.map(node => node.getText(preload)).join(',\n')} };`));
  const calls: unknown[] = [];
  let currentRenderer: (() => boolean) | undefined;
  const f = ipcFixture((method, args, surface, mark, { hookAdminCurrent: current } = {}) => {
    assert.equal(mark, undefined);
    assert.equal(current?.(), true);
    currentRenderer = current;
    calls.push([method, args, surface]);
    return method;
  });
  const api = create(f.read);
  const methods = Object.entries(hookArguments);
  for (const [method, args] of methods) {
    assert.equal(await api[method](...args), method);
    await assert.rejects(f.miniRead(method, ...args), /Return to the main window/);
    await assert.rejects(f.untrustedRead(method), /Untrusted sender/);
  }
  assert.deepEqual(calls, methods.map(([method, args]) => [method, args, 'main']));
  calls.length = 0;
  f.state.transition = true;
  const reads = new Set(['hookSettings', 'hookPreviewProject', 'hookPluginSettings', 'hookProgress',
    'hookRuntimeSettings', 'hookRuntimePluginSettings', 'hookRuntimePanel']);
  for (const [method, args] of methods) {
    if (reads.has(method)) assert.equal(await api[method](...args), method);
    else await assert.rejects(api[method](...args), /hooks:unavailable/);
  }
  assert.deepEqual(calls, methods.filter(([method]) => reads.has(method)).map(([method, args]) => [method, args, 'main']));
  calls.length = 0;
  f.state.transition = false;
  f.state.reloadBeforeDispatch = true;
  await assert.rejects(api.hookRuntimeAuthorize(...hookArguments.hookRuntimeAuthorize), /hooks:unavailable/);
  assert.equal(currentRenderer?.(), false);
  f.state.reloadBeforeDispatch = false;
  f.state.destroyed = true;
  await assert.rejects(api.hookRuntimeSettings(), /hooks:unavailable/);
  assert.deepEqual(calls, []);
  assert.equal(f.state.applications, 0);
  assert.equal(f.state.resumes, 0);
});

test('project source editing stays main-only and does not apply pending provider settings', async () => {
  const f = ipcFixture();
  for (const method of ['editProjectSources', 'chooseProjectSourceFolder', 'saveProjectSources']) {
    assert.equal(await f.read(method), method);
    await assert.rejects(f.miniRead(method), /Return to the main window/);
    await assert.rejects(f.untrustedRead(method), /Untrusted sender/);
  }
  assert.equal(f.state.applications, 0);
  assert.equal(f.state.resumes, 0);
});

function hookWorkspaceWriteFixture() {
  const functions = ['queuePreferenceWrite', 'persistPreferences', 'savePreferences', 'editWorkspaceMembership',
    'saveWorkspacePreferences', 'withHookWorkspaceChange', 'retireHookWorkspace',
    'refreshDeclarativeHookWorkspace', 'openRuntimeHooks'].map(name =>
    find(node => ts.isFunctionDeclaration(node) && node.name?.text === name).getText(file)).join('\n');
  const removal = find(node => ts.isCaseClause(node) && ts.isStringLiteral(node.expression)
    && node.expression.text === 'removeWorkspace') as ts.CaseClause;
  let signalRename!: () => void, releaseRename!: () => void, failRename!: (error: Error) => void;
  const renameStarted = new Promise<void>(resolve => { signalRename = resolve; });
  const firstRename = new Promise<void>((resolve, reject) => { releaseRename = resolve; failRename = reject; });
  const workers = new Map<string, { id: string; cwd: string; project?: string }>([['resident', { id: 'resident', cwd: 'project' }]]);
  const initial = { theme: 'light', workspaces: ['project', 'other-project'],
    hookWorkspaceGenerations: { project: null, 'other-project': null } };
  const state = { disk: initial, writes: 0, events: [] as unknown[][], retired: [] as string[][] };
  let pending = '';
  const writeFile = async (path: string, contents: string) => {
    assert.equal(path, 'preferences.json.tmp');
    state.writes++;
    pending = contents;
  };
  const rename = async (from: string, to: string) => {
    assert.deepEqual([from, to], ['preferences.json.tmp', 'preferences.json']);
    if (state.writes === 1) { signalRename(); await firstRename; }
    state.disk = JSON.parse(pending);
  };
  const create = new Function('state', 'initial', 'workers', 'writeFile', 'rename',
    'nextHookWorkspaceGenerations', 'removeWorkspace', javascript(`
    let preferences = { theme: initial.theme, workspaces: [...initial.workspaces] };
    let hookWorkspaceGenerations = new Map(Object.entries(initial.hookWorkspaceGenerations));
    let preferenceWrites = Promise.resolve(), workspaceMembershipWrites = Promise.resolve();
    let transition = false, startupWorkspaceIssue, startupError;
    const deletingArchived = false, sessionDraft = undefined, sessionNavigation = { busy: false }, miniNavigation = { busy: false };
    const cronWakeLaunches = { hasWorkspace: () => false }, text = value => value, pathKey = value => value;
    const primaryWorkspace = value => value, cachedSessions = () => [];
    const preferencesFile = 'preferences.json', runtimes = { workers };
    const workerHost = { async retireProject(paths) { state.retired.push(paths); } };
    const samePath = async (left, right) => left === right, externallyOwned = () => false;
    const taskHookWorkspaces = { required: worker => worker.cwd.startsWith('task/'), parent: worker => worker.project };
    const runtimeHookRegistered = worker => preferences.workspaces.includes(worker.project ?? worker.cwd);
    const hookWorkspace = new WeakMap(), hookWorkspaceSuspended = new WeakSet(), hookRun = new WeakMap();
    const hookProjects = { async workspace(path) {
      return preferences.workspaces.includes(path) ? path + '-ref' : undefined;
    } };
    const desktopHookBridge = {
      suspendWorkspace(worker) { state.events.push(['suspend', worker.id]); },
      resumeWorkspace(worker) { state.events.push(['resume', worker.id]); },
      sessionOpened(worker) { state.events.push(['opened', worker.id, preferences.workspaces.includes(worker.cwd)]); },
    };
    const hooks = { async forgetProject(ref) { state.events.push(['forget-declarative', ref, snapshot().workspaces]); } };
    const hookRuntime = { async forgetProject(ref) { state.events.push(['forget-runtime', ref, snapshot().workspaces]); } };
    const crashLog = { async record(kind) { state.events.push(['diagnostic', kind]); } };
    const snapshot = () => ({ ...preferences, hookWorkspaceGenerations: Object.fromEntries(hookWorkspaceGenerations) });
    ${functions}
    return {
      snapshot,
      remove: async (...args) => { ${removal.statements.map(statement => statement.getText(file)).join('\n')} },
      saveTheme: theme => { preferences.theme = theme; return savePreferences(); },
    };
  `));
  return { ...create(state, initial, workers, writeFile, rename, nextHookWorkspaceGenerations, removeWorkspace),
    initial, state, workers, renameStarted, releaseRename, failRename };
}

test('actual workspace removal preserves Hook settings and queues regular preferences on a failed write', { timeout: 5000 }, async () => {
  const f = hookWorkspaceWriteFixture();
  const failed = assert.rejects(f.remove('project'), /simulated preference rename failure/);
  await f.renameStarted;
  assert.deepEqual(f.state.retired, [['project', 'project']]);
  const saved = f.saveTheme('dark');
  assert.equal(f.state.writes, 1);
  assert.deepEqual(f.state.disk, f.initial);
  assert.deepEqual(f.snapshot(), { ...f.initial, theme: 'dark' });
  assert.deepEqual(f.state.events, [['suspend', 'resident']]);
  f.failRename(new Error('simulated preference rename failure'));
  await Promise.all([failed, saved]);
  assert.equal(f.state.writes, 2);
  assert.deepEqual(f.state.disk, { ...f.initial, theme: 'dark' });
  assert.deepEqual(f.snapshot(), f.state.disk);
  assert.deepEqual(f.state.events, [['suspend', 'resident'], ['resume', 'resident'], ['opened', 'resident', true]]);
});

test('actual workspace removal rebinds a late resident before publishing and revokes only after commit', { timeout: 5000 }, async () => {
  const f = hookWorkspaceWriteFixture();
  const task = { id: 'late-task', cwd: 'task/working-tree', project: undefined as string | undefined };
  f.workers.set(task.id, task);
  const removed = f.remove('project');
  await f.renameStarted;
  assert.deepEqual(f.state.retired, [['project', 'project']]);
  task.project = 'project';
  f.workers.set('late', { id: 'late', cwd: 'project' });
  f.workers.set('unrelated', { id: 'unrelated', cwd: 'other-project' });
  const saved = f.saveTheme('dark');
  assert.deepEqual(f.state.events, [['suspend', 'resident']]);
  assert.deepEqual(f.state.disk, f.initial);
  f.releaseRename();
  await Promise.all([removed, saved]);
  assert.equal(f.state.writes, 2);
  assert.deepEqual(f.state.disk, { theme: 'dark', workspaces: ['other-project'],
    workspaceNames: {}, workspaceSessionAcknowledgements: {}, hookWorkspaceGenerations: { 'other-project': null } });
  assert.deepEqual(JSON.parse(JSON.stringify(f.snapshot())), f.state.disk);
  assert.deepEqual(f.state.events, [
    ['suspend', 'resident'], ['suspend', 'late-task'], ['suspend', 'late'],
    ['forget-declarative', 'project-ref', ['other-project']], ['forget-runtime', 'project-ref', ['other-project']],
    ['resume', 'resident'], ['opened', 'resident', false], ['resume', 'late-task'], ['resume', 'late'], ['opened', 'late', false],
  ]);
});

test('actual source-folder save protects the original primary only for surviving isolated conversations', async () => {
  const guard = find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'projectPrimaryHasTaskSessions');
  const save = find(node => ts.isCaseClause(node) && ts.isStringLiteral(node.expression)
    && node.expression.text === 'saveProjectSources') as ts.CaseClause;
  const create = new Function('bindings', 'workers', 'history', 'events', javascript(`
    const original = { primary: 'project', additional: ['extra'] };
    const edit = { project: 'project' };
    let projectSourceEdit = edit, startupWorkspaceIssue, transition = false;
    let preferences = { workspaces: ['project'], workspaceSourceFolders: { project: original } };
    const quitting = false, quitPending = false, deletingArchived = false, settingsMutation = false;
    const creatingDrafts = new Set(), pathKey = value => value, isChildSession = id => id.startsWith('child');
    const requireProjectSourceEdit = () => edit, sourceFoldersInput = value => value, projectSourceFolders = () => original;
    const otherProjectUsesPrimary = () => false, isPrivateSourceFolder = () => false, isAvailableSourceFolder = async () => true;
    const taskWorkspaces = { async associations() { events.push('bindings'); return bindings; } };
    const admin = { async request(method) { events.push(method); return history; } };
    const runtimes = { workers };
    const editWorkspaceMembership = async action => { events.push('locked'); return action(); };
    const saveWorkspacePreferences = async update => { events.push('save'); preferences = update(preferences); };
    const retireHookWorkspace = async (_path, update) => { events.push('retire'); await saveWorkspacePreferences(update); };
    const emit = event => events.push(event.type);
    ${guard.getText(file)}
    return async (...args) => { ${save.statements.map(statement => statement.getText(file)).join('\n')} };
  `));
  const bindings = new Map([
    ['bound-task', { project: 'project', path: 'managed/task' }],
    ['child-task', { project: 'project', path: 'managed/child' }],
    ['other-task', { project: 'another', path: 'managed/other' }],
  ]);
  const promote = { primary: 'extra', additional: ['project'] };
  const live = { state: { sessionId: 'bound-task' }, cwd: 'managed/task' };
  for (const [workers, history, readsHistory] of [
    [[live], [], false],
    [[], [{ id: 'bound-task', cwd: 'managed/task' }], true],
  ] as const) {
    const events: string[] = [];
    await assert.rejects(create(bindings, workers, history, events)('editor', promote), /project-folders:task-workspaces/);
    assert.deepEqual(events, ['locked', 'bindings', ...(readsHistory ? ['sessions'] : [])]);
  }

  const events: string[] = [];
  const ordinary = { id: 'bound-task', cwd: 'project' }; // An unrelated history must not revive a stale binding.
  const child = { id: 'child-task', cwd: 'managed/child' };
  const other = { id: 'other-task', cwd: 'managed/other' };
  const allowed = await create(bindings, [], [ordinary, child, other], events)('editor', promote);
  assert.deepEqual(allowed.workspaceSourceFolders.project, promote);
  assert.deepEqual(events, ['locked', 'bindings', 'sessions', 'retire', 'save', 'desktop_preferences']);

  events.length = 0;
  const removeExtra = await create(bindings, [live], [], events)('editor', { primary: 'project', additional: [] });
  assert.deepEqual(removeExtra.workspaceSourceFolders, {});
  assert.deepEqual(events, ['locked', 'save', 'desktop_preferences']);
});

test('opening a legacy workspace alias normalizes registration while configured project keys stay stable', async () => {
  const methods = ['connect', 'projectForDirectory', 'sessionWorkspacePath', 'savedSessionEnvironment', 'assignSessionProject']
    .map(name => find(node => ts.isFunctionDeclaration(node) && node.name?.text === name).getText(file));
  const open = find(node => ts.isCaseClause(node) && ts.isStringLiteral(node.expression)
    && node.expression.text === 'workspace') as ts.CaseClause;
  const create = new Function('preferences', 'alias', 'duplicate', 'canonical', 'helpers', javascript(`
    const { canonicalizeWorkspaceAliases, registeredWorkspace, sessionProject, nextHookWorkspaceGenerations,
      projectSourceFolders, workspaceKey: pathKey } = helpers;
    const primaryWorkspace = path => projectSourceFolders(preferences, path, process.platform).primary;
    const workspaceDirectory = async path => path === alias || path === duplicate ? canonical : path;
    const realpath = workspaceDirectory;
    const samePath = async (a, b) => await realpath(a) === await realpath(b);
    const isTaskWorktreePath = () => false, isIndependentPath = () => false, text = value => value;
    let generations = new Map([[pathKey(alias), 'original-generation']]), transition = false, status;
    const runtimes = { open: async (_node, _entry, cwd, env) => ({ cwd, env, state: { sessionId: 'new' } }), recycle: async () => {} };
    const capabilityService = { recover: async () => {} }, selectRuntime = () => {}, savePreferences = async () => {};
    const editWorkspaceMembership = action => action();
    const saveWorkspacePreferences = async (update, change) => {
      preferences = update(preferences);
      generations = nextHookWorkspaceGenerations(generations, preferences.workspaces, change);
    };
    const sessionEnvironment = (cwd, owner) => ({ cwd, owner }), join = () => '', nodePath = '', runtimeRoot = '', crashLog = { setPhase() {} };
    const snapshot = async worker => ({
      launch: worker.env,
      preferences: { ...preferences, workspace: worker.cwd },
      projectPath: sessionProject(preferences, worker.state.sessionId, worker.cwd),
      generations,
    });
    ${methods.join('\n')}
    return async (args, surface = 'main') => { ${open.statements.map(statement => statement.getText(file)).join('\n')} };
  `));
  const alias = '/project-link', duplicate = '/another-project-link', canonical = '/real-project', other = '/other';
  const initial = { workspaces: [alias, other, duplicate], workspace: alias, workspaceNames: { [alias]: 'My project' },
    pinnedWorkspaces: [alias, duplicate], collapsedWorkspaces: [duplicate, '__independent__'],
    workspaceSessionProjects: { old: duplicate, independent: null }, workspaceSessionRedirects: { moved: alias } };
  const helpers = { canonicalizeWorkspaceAliases, registeredWorkspace, sessionProject, nextHookWorkspaceGenerations,
    projectSourceFolders, workspaceKey };
  const opened = await create(initial, alias, duplicate, canonical, helpers)([alias]);
  assert.equal(opened.preferences.workspace, canonical);
  assert.deepEqual(opened.preferences.workspaces, [canonical, other]);
  assert.deepEqual(opened.preferences.workspaceNames, { [canonical]: 'My project' });
  assert.deepEqual(opened.preferences.pinnedWorkspaces, [canonical]);
  assert.deepEqual(opened.preferences.collapsedWorkspaces, [canonical, '__independent__']);
  assert.deepEqual(opened.preferences.workspaceSessionProjects, { old: canonical, independent: null });
  assert.deepEqual(opened.preferences.workspaceSessionRedirects, { moved: canonical });
  assert.equal(opened.projectPath, canonical);
  assert.equal(opened.generations.get(canonical), 'original-generation');

  const configured = { ...initial, workspaceSourceFolders: { [alias]: { primary: canonical, additional: [other] } } };
  const withSources = await create(configured, alias, duplicate, canonical, helpers)([alias]);
  assert.deepEqual(withSources.preferences.workspaces, initial.workspaces);
  assert.deepEqual(withSources.preferences.workspaceSourceFolders, configured.workspaceSourceFolders);
  assert.equal(withSources.preferences.workspace, canonical);
  assert.equal(withSources.projectPath, alias);
  assert.deepEqual(withSources.launch, { cwd: canonical, owner: alias });
  assert.equal(withSources.generations.get(alias), 'original-generation');
});

test('skill read IPC stays passive and inaccessible to MiniChat and untrusted frames', async () => {
  const id = 'a'.repeat(64), fileId = 'b'.repeat(64);
  const calls: unknown[] = [];
  const f = ipcFixture((method, args, surface) => { calls.push([method, args, surface]); return method; });
  await f.read('capabilitySkillDetail', id);
  await f.read('capabilitySkillFile', id, fileId);
  for (const method of ['capabilitySkillDetail', 'capabilitySkillFile']) {
    await assert.rejects(f.miniRead(method, id, fileId), /main window/);
    await assert.rejects(f.untrustedRead(method), /Untrusted sender/);
    assert.equal(pluginWindowMethodAllowed(method, [id, fileId], 'plugin-ref'), false);
  }
  assert.deepEqual(calls, [
    ['capabilitySkillDetail', [id], 'main'],
    ['capabilitySkillFile', [id, fileId], 'main'],
  ]);
  assert.equal(f.state.applications, 0);
  assert.equal(f.state.resumes, 0);
});

test('actual main skill read handler refuses during mutations and sanitizes errors', async () => {
  const node = find(node => ts.isCaseClause(node) && ts.isStringLiteral(node.expression)
    && node.expression.text === 'capabilitySkillFile') as ts.CaseClause;
  const create = new Function('capabilityService', 'capabilityFailureCode', 'settingsMutation', javascript(`
    const updateInstalling = false, quitting = false, quitPending = false;
    return async (method, args) => { ${node.statements.map(statement => statement.getText(file)).join('\n')} };
  `));
  const calls: unknown[] = [];
  const service = {
    async skillDetail(id: string) { calls.push([id]); return { files: [] }; },
    async skillFile(id: string, fileId: string) { calls.push([id, fileId]); throw new Error('C:\\private\\skill.md'); },
  };
  const invoke = create(service, capabilityFailureCode, false);
  assert.deepEqual(await invoke('capabilitySkillDetail', ['skill-id']), { files: [] });
  await assert.rejects(invoke('capabilitySkillFile', ['skill-id', 'file-id']), /^Error: capability:operation-failed$/u);
  await assert.rejects(create(service, capabilityFailureCode, true)('capabilitySkillDetail', ['skill-id']), /capability:busy/u);
  assert.deepEqual(calls, [['skill-id'], ['skill-id', 'file-id']]);
});

test('skill data service forwards only validated opaque IDs through passive management RPC', async () => {
  const id = 'a'.repeat(64), fileId = 'b'.repeat(64);
  const calls: unknown[] = [];
  const service = new CapabilityService({
    root: 'unused', node: 'unused', runtime: 'unused', environment: () => ({}),
    createWorker: () => ({
      start() {},
      async request(type: string, args: unknown, timeout: number) {
        calls.push([type, args, timeout]);
        return type === 'skill-detail' ? { files: [] } : { text: 'sample', revision: 'r' };
      },
      async stopManagement() {},
    }) as unknown as RpcProcess,
  });
  await assert.rejects(service.skillDetail('C:\\private\\skill.md'), /capability:invalid-input/u);
  await assert.rejects(service.skillFile(id, '../other'), /capability:invalid-input/u);
  assert.deepEqual(await service.skillDetail(id), { files: [] });
  assert.deepEqual(await service.skillFile(id, fileId), { text: 'sample', revision: 'r' });
  assert.deepEqual(calls, [
    ['skill-detail', { skillId: id }, 30000],
    ['skill-file', { skillId: id, fileId }, 30000],
  ]);
});

test('plugin reload IPC stays main-only and does not dispatch from MiniChat or untrusted frames', async () => {
  const calls: string[] = [];
  const f = ipcFixture(method => { calls.push(method); return method; });
  for (const method of ['pluginReloadStart', 'pluginReloadPreview', 'pluginReloadApply', 'pluginReloadState', 'pluginReloadCancel']) {
    await assert.rejects(f.miniRead(method), /main window/);
    await assert.rejects(f.untrustedRead(method), /Untrusted sender/);
    assert.equal(await f.read(method), method);
  }
  assert.equal(f.state.applications, 0);
  assert.equal(calls.length, 5);
});

test('plugin frontend and dock IPC are only dispatched from the trusted main frame', async () => {
  const calls: unknown[] = [];
  const f = ipcFixture((method, args, surface) => { calls.push([method, args, surface]); });
  const request = { action: 'list', ref: 'installed-plugin' };
  const methods: [string, unknown[]][] = [
    ['pluginFrontend', [request]], ['pluginSidebarList', []], ['pluginSidebarLayout', [null, 0]],
    ['pluginSidebarPermissions', ['guest', 1]], ['pluginSidebarDismissHost', ['guest', 1]],
  ];
  for (const [method, args] of methods) {
    await assert.rejects(f.miniRead(method, ...args), /main window/);
    await assert.rejects(f.untrustedRead(method), /Untrusted sender/);
    assert.equal(pluginWindowMethodAllowed(method, args, 'plugin-ref'), false);
    await f.read(method, ...args);
  }
  assert.deepEqual(calls, methods.map(([method, args]) => [method, args, 'main']));
  assert.equal(f.state.applications, 0);
  assert.equal(f.state.resumes, 0);
});

test('actual frontend launcher rechecks replacement, renderer, and conversation ownership after verification', async () => {
  const clause = find(node => ts.isCaseClause(node) && ts.isStringLiteral(node.expression)
    && node.expression.text === 'pluginFrontend') as ts.CaseClause;
  const replacement = find(node => ts.isPropertyAssignment(node)
    && node.name.getText(file) === 'beforeFrontendReplacement') as ts.PropertyAssignment;
  const create = new Function('capabilityService', 'capabilityFailureCode', 'pluginFrontends', 'window', 'pluginSidebar', 'state',
    'pluginBackground', javascript(`
    const quitting = false, quitPending = false, settingsMutation = false, updateInstalling = false;
    const rendererGenerations = { get: () => state.generation };
    const capabilityGate = { get active() { return state.busy; } };
    const frontendAttachment = () => undefined;
    const pluginFrontendIpc = { replacement: id => state.retired.push(id) };
    const pluginPolicies = { revoke: async id => state.revoked.push(id) };
    return {
      invoke: async (surface, args) => { ${clause.statements.map(statement => statement.getText(file)).join('\n')} },
      replace: ${replacement.initializer.getText(file)},
    };
  `));
  const request = { action: 'open', ref: 'installed-plugin', entry: 'workbench', surface: 'sidebar', context: 7 };
  for (const change of ['none', 'replacement', 'navigation', 'renderer', 'mutation']) {
    const state = { generation: 1, context: 7, busy: false, retired: [] as string[], revoked: [] as string[] };
    const target = { pluginId: 'sample', instance: 'installation', fingerprint: 'verified',
      plugin: 'Sample', entry: { id: request.entry, title: 'Workbench' } };
    const pluginBackground = new PluginBackground(() => {});
    pluginBackground.set({ pluginId: target.pluginId, instance: target.instance, current: () => true, claim: () => assert.fail('Unexpected offer claim') },
      'Sample background', { size: 1, digest: 'a'.repeat(64), async dispose() {} }, DEFAULT_BACKGROUND_OPTIONS);
    let release!: (value: typeof target) => void;
    const verified = new Promise<typeof target>(resolve => { release = resolve; });
    const window = { webContents: { id: 1 }, isDestroyed: () => false }, sidebar = {};
    let reads = 0, launches = 0, recheck: (() => boolean) | undefined;
    const runtime = {
      revision: 0,
      invalidate(id: string) {
        assert.equal(id, target.pluginId);
        this.revision++;
      },
      open(result: unknown, surface: string, parent: unknown, current: () => boolean, destination: unknown) {
        assert.equal(result, target);
        assert.equal(surface, 'sidebar');
        assert.equal(parent, window);
        assert.equal(destination, sidebar);
        launches++;
        recheck = current;
        return 'opened';
      },
    };
    const f = create({ async frontendTarget(ref: string, entry: string) {
      assert.equal(ref, request.ref);
      assert.equal(entry, request.entry);
      reads++;
      return verified;
    } }, capabilityFailureCode, runtime, window, {
      assertContext(context: number) { if (context !== state.context) throw new Error('capability:frontend-context'); },
      sidebar: () => sidebar,
    }, state, pluginBackground);
    const opening = f.invoke('main', [request]);
    assert.equal(reads, 1, change);
    if (change === 'replacement') await f.replace(target.pluginId);
    if (change === 'navigation') state.context++;
    if (change === 'renderer') state.generation++;
    if (change === 'mutation') state.busy = true;
    release(target);
    if (change === 'none') {
      assert.equal(await opening, 'opened');
      assert.equal(launches, 1);
      assert.equal(recheck?.(), true);
      await f.replace(target.pluginId);
      assert.deepEqual(state.revoked, [target.pluginId]);
      assert.deepEqual(state.retired, [target.pluginId], 'Broker retirement is part of the replacement boundary');
      assert.equal(recheck?.(), false, 'native launch must also be able to detect a late replacement');
    } else {
      await assert.rejects(opening, change === 'navigation' ? /capability:frontend-context/ : /capability:stale/);
      assert.equal(launches, 0, change);
    }
    assert.equal(Boolean(pluginBackground.state()), change !== 'none' && change !== 'replacement');
    pluginBackground.clear();
    await pluginBackground.drain();
  }
});

function deleteSessionFixture() {
  const clause = find(node => ts.isCaseClause(node) && ts.isStringLiteral(node.expression)
    && node.expression.text === 'deleteSession') as ts.CaseClause;
  const cronGuard = find(node => ts.isVariableDeclaration(node) && node.name.getText(file) === 'assertCronOwnerNotOpening');
  assert.ok(cronGuard);
  let entered!: () => void, confirm!: () => void;
  const dialogEntered = new Promise<void>(resolve => { entered = resolve; });
  const confirmation = new Promise<void>(resolve => { confirm = resolve; });
  const state = { dialogs: 0, removes: 0, trashed: 0, discardedBrowserOwners: [] as string[], discardedDockOwners: [] as string[],
    usagePrepared: false, usageEvicted: [] as string[], undoRemoved: [] as string[] };
  const create = new Function('state', 'confirmation', 'entered', 'sessionLabels', 'forgetSessionLabels', 'forgetSessionWorkspace', javascript(`
    let settingsMutation = false, transition = false;
    const deletingArchived = false, miniView = {}, window = {};
    const preferences = { language: 'en', sessionLabels,
      workspaceSessionProjects: { saved: '/shop', other: '/another-project' },
      workspaceSessionRedirects: { saved: '/shop-client', other: '/another-folder' } };
    const worker = { id: 'background', state: { sessionId: 'saved' }, mutating: false, operations: 0 };
    let retiring = false;
    const runtimes = { workers: new Map([[worker.id, worker]]),
      assertSessionReleased() { if (retiring) throw new Error('capability:runtime-cleanup-unconfirmed'); },
      async assertIdle() {}, async remove() { state.removes++; } };
    const text = value => value, listSessions = async () => [{ id: 'saved', path: 'saved.jsonl' }];
    let sessionCatalog = [{ id: 'saved' }], savedPreferences;
    const sessionLabelWrites = Promise.resolve();
    const savePreferences = async () => { savedPreferences = structuredClone(preferences); };
    const externallyOwned = () => false;
    const cronWakeLaunches = new Set();
    const ${cronGuard.getText(file)};
    const dialog = { async showMessageBox() { state.dialogs++; entered(); await confirmation; return { response: 1 }; } };
    let usageError = false;
    const prepareUsageHistory = async () => {
      if (usageError) throw new Error('Usage migration failed');
      state.usagePrepared = true;
    };
    const shell = { async trashItem() {
      if (!transition) throw new Error('missing transition lock');
      if (!state.usagePrepared) throw new Error('usage history must be prepared before deletion');
      state.trashed++;
    } };
    const undoDrafts = { remove(id) {
      if (!state.trashed) throw new Error('undo draft removed before session deletion');
      state.undoRemoved.push(id);
    } };
    const composerKey = owner => 'session:' + owner.sessionId;
    const browser = { discard(owner) {
      if (!state.trashed) throw new Error('browser owner discarded before session deletion');
      state.discardedBrowserOwners.push(owner);
    } };
    const pluginSidebar = { discard(owner) {
      if (!state.trashed) throw new Error('dock owner discarded before session deletion');
      state.discardedDockOwners.push(owner);
    } };
    const workflowBindings = { async remove() {} }, usageEstimates = { evict(id) { state.usageEvicted.push(id); } };
    return { worker, lock: () => { settingsMutation = true; }, replace: () => runtimes.workers.set(worker.id, { ...worker }),
      retire: () => { runtimes.workers.delete(worker.id); retiring = true; },
      reserveCronOwner: () => cronWakeLaunches.add('saved'),
      failUsage: () => { usageError = true; },
      savedLabels: () => savedPreferences?.sessionLabels,
      savedPreferences: () => savedPreferences,
      invoke: async () => { const args = ['saved']; ${clause.statements.map(node => node.getText(file)).join('\n')} } };
  `));
  const labels = normalizeSessionLabels({ bySession: { saved: ['resume'], other: ['status-red'] } });
  return { ...create(state, confirmation, entered, labels, forgetSessionLabels, forgetSessionWorkspace), state, confirm, dialogEntered };
}

test('actual deletion refuses the update lock before prompting and rechecks it after confirmation', async () => {
  const initial = deleteSessionFixture();
  initial.lock();
  await assert.rejects(initial.invoke(), /operation in progress/);
  assert.equal(initial.state.dialogs, 0);
  for (const changed of ['lock', 'mutation', 'identity']) {
    const f = deleteSessionFixture();
    const pending = f.invoke();
    await f.dialogEntered;
    if (changed === 'lock') f.lock();
    if (changed === 'mutation') f.worker.mutating = true;
    if (changed === 'identity') f.replace();
    f.confirm();
    await assert.rejects(pending, /operation in progress/);
    assert.equal(f.state.removes, 0);
    assert.equal(f.state.trashed, 0);
  }
  const ready = deleteSessionFixture();
  const pending = ready.invoke();
  await ready.dialogEntered;
  ready.confirm();
  assert.equal(await pending, true);
  assert.equal(ready.state.removes, 1);
  assert.equal(ready.state.trashed, 1);
  assert.deepEqual(ready.state.usageEvicted, ['saved']);
  assert.deepEqual(ready.state.undoRemoved, ['saved']);
  assert.deepEqual(ready.state.discardedBrowserOwners, ['session:saved']);
  assert.deepEqual(ready.state.discardedDockOwners, ['session:saved']);
  assert.deepEqual(ready.savedLabels().bySession, { other: ['status-red'] });
  assert.deepEqual(ready.savedPreferences().workspaceSessionProjects, { other: '/another-project' });
  assert.deepEqual(ready.savedPreferences().workspaceSessionRedirects, { other: '/another-folder' });
});

test('actual deletion preserves the conversation when usage history cannot be prepared', async () => {
  const f = deleteSessionFixture();
  f.failUsage();
  const pending = f.invoke();
  await f.dialogEntered;
  f.confirm();
  await assert.rejects(pending, /Usage migration failed/);
  assert.equal(f.state.removes, 0);
  assert.equal(f.state.trashed, 0);
  assert.deepEqual(f.state.usageEvicted, []);
  assert.deepEqual(f.state.undoRemoved, []);
  assert.deepEqual(f.state.discardedDockOwners, []);
  assert.equal(f.savedLabels(), undefined);
});

test('actual deletion checks a Cron wake reservation before and after asking for confirmation', async () => {
  const initial = deleteSessionFixture();
  initial.reserveCronOwner();
  await assert.rejects(initial.invoke(), /preparing a scheduled task/);
  assert.deepEqual(initial.state, { dialogs: 0, removes: 0, trashed: 0, discardedBrowserOwners: [], discardedDockOwners: [],
    usagePrepared: false, usageEvicted: [], undoRemoved: [] });

  const during = deleteSessionFixture();
  const pending = during.invoke();
  await during.dialogEntered;
  during.reserveCronOwner();
  during.confirm();
  await assert.rejects(pending, /preparing a scheduled task/);
  assert.deepEqual(during.state, { dialogs: 1, removes: 0, trashed: 0, discardedBrowserOwners: [], discardedDockOwners: [],
    usagePrepared: false, usageEvicted: [], undoRemoved: [] });
});

test('actual deletion cannot trash history while a hidden runtime is retiring', async () => {
  const initial = deleteSessionFixture();
  initial.retire();
  await assert.rejects(initial.invoke(), /runtime-cleanup-unconfirmed/);
  assert.equal(initial.state.dialogs, 0);

  const during = deleteSessionFixture();
  const pending = during.invoke();
  await during.dialogEntered;
  during.retire();
  during.confirm();
  await assert.rejects(pending, /runtime-cleanup-unconfirmed/);
  assert.equal(during.state.trashed, 0);
});

test('actual snapshot does not query a transport while an update owns its mutation', async () => {
  const declaration = find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'snapshot') as ts.FunctionDeclaration;
  const refresh = declaration.body!.statements.find(node => ts.isIfStatement(node)
    && node.thenStatement.getText(file).includes('runtimes.read(worker)'))!;
  let reads = 0;
  const invoke = new Function('worker', 'runtimes', javascript(`return (async () => {
    const refresh = true; ${refresh.getText(file)}
  })();`));
  await invoke({ status: 'connected', mutating: true }, { read: async () => { reads++; } });
  assert.equal(reads, 0);
  await invoke({ status: 'connected', mutating: false }, { read: async () => { reads++; } });
  assert.equal(reads, 1);
});
test('actual connection IPC accepts only the native profile choice and rechecks package identity after asynchronous work', async () => {
  const clause = find(node => ts.isCaseClause(node) && ts.isStringLiteral(node.expression)
    && node.expression.text === 'pluginConnectionForgetProfile') as ts.CaseClause;
  const state = { key: 'original', canceled: false, changed: false, busy: false, fail: false,
    writes: [] as unknown[], picks: 0, probes: 0 };
  const create = new Function('state', javascript(`
    let settingsMutation = false;
    const quitting = false, quitPending = false, preferences = { language: 'en' }, window = {};
    const capabilityService = { async connection(ref) {
      if (ref !== 'installed-ref') throw new Error('capability:stale');
      return state.key;
    } };
    const dialog = { async showOpenDialog() {
      state.picks++;
      if (state.changed) state.key = 'updated';
      settingsMutation = state.busy;
      return { canceled: state.canceled, filePaths: ['/native/selected-profile'] };
    } };
    const pluginConnections = {
      async choose(...args) { state.writes.push(args); },
      async snapshot() {
        state.probes++;
        if (state.fail) throw new Error('PRIVATE transport error');
        return { status: 'unselected', roots: [], tasks: [] };
      },
    };
    return async (method, ...args) => { ${clause.statements.map(node => node.getText(file)).join('\n')} };
  `));
  let invoke = create(state);
  assert.equal((await invoke('pluginConnectionState', { ref: 'installed-ref' })).status, 'unselected');
  assert.equal(state.picks, 0);
  state.canceled = true;
  assert.equal(await invoke('pluginConnectionChooseProfile', { ref: 'installed-ref', path: '/renderer/private' }), null);
  assert.deepEqual(state.writes, []);
  state.canceled = false;
  await invoke('pluginConnectionChooseProfile', { ref: 'installed-ref', path: '/renderer/private' });
  assert.deepEqual(state.writes, [['original', '/native/selected-profile']]);
  await invoke('pluginConnectionForgetProfile', { ref: 'installed-ref' });
  assert.deepEqual(state.writes.at(-1), ['original', null]);
  state.changed = true;
  await assert.rejects(invoke('pluginConnectionChooseProfile', { ref: 'installed-ref' }), /capability:stale/);
  assert.equal(state.writes.length, 2, 'package changed during picker: no binding written');
  state.changed = false; state.busy = true;
  await assert.rejects(invoke('pluginConnectionChooseProfile', { ref: 'installed-ref' }), /capability:busy/);
  assert.equal(state.writes.length, 2);
  state.busy = false; state.fail = true;
  invoke = create(state);
  await assert.rejects(invoke('pluginConnectionState', { ref: 'installed-ref' }), /capability:operation-failed/);
});

test('actual dictation IPC never applies pending providers and MiniChat has no speech access', async () => {
  const f = ipcFixture();
  for (const method of ['speechSettings', 'saveSpeech', 'acknowledgeSpeech', 'beginSpeech', 'transcribeSpeech', 'finishSpeech', 'cancelSpeech']) {
    assert.equal(await f.read(method), method);
    await assert.rejects(f.miniRead(method), /main window/);
  }
  assert.equal(f.state.applications, 0);
});

test('merged IPC preserves MiniChat theme reads and refuses management or untrusted frames before dispatch', async () => {
  const calls: string[] = [];
  const f = ipcFixture((method, _args, surface, mark) => {
    assert.equal(typeof mark, 'function');
    calls.push(`${surface}:${method}`);
    return method;
  });
  for (const method of ['themeScene', 'themePoster', 'themeImage'])
    assert.equal(await f.miniRead(method), method);
  assert.equal(f.state.applications, 0);
  for (const method of ['capabilityMutate', 'saveMcp', 'pluginSaveConfiguration', 'pluginHostSettings', 'pluginSaveHostSettings', 'pluginWindowOpen',
    'pluginConnectionState', 'pluginConnectionChooseProfile', 'pluginConnectionForgetProfile'])
    await assert.rejects(f.miniRead(method), /Return to the main window/);
  for (const method of ['themeScene', 'themePoster', 'themeImage'])
    await assert.rejects(f.untrustedRead(method), /Untrusted sender/);
  assert.deepEqual(calls, ['mini:themeScene', 'mini:themePoster', 'mini:themeImage']);
  assert.equal(f.state.applications, 0);
});

test('merged IPC restricts MiniChat background access to passive reads and refuses untrusted frames', async () => {
  const calls: string[] = [];
  const f = ipcFixture((method, _args, surface) => {
    calls.push(`${surface}:${method}`);
    return method;
  });
  const reads = ['customBackgroundState', 'customBackgroundImage'];
  const writes = ['customBackgroundImport', 'customBackgroundSave', 'customBackgroundRemove'];
  for (const method of reads) assert.equal(await f.miniRead(method), method);
  for (const method of writes) await assert.rejects(f.miniRead(method), /Return to the main window/);
  for (const method of [...reads, ...writes]) await assert.rejects(f.untrustedRead(method), /Untrusted sender/);
  assert.deepEqual(calls, reads.map(method => `mini:${method}`));
  assert.equal(f.state.applications, 0);
});

test('merged IPC retains surface and phase marker through exactly one composer submission', async () => {
  const calls: string[] = [];
  const f = ipcFixture((method, args, surface, mark) => {
    assert.equal(method, 'command');
    assert.equal(args[0], 'prompt');
    assert.equal(typeof mark, 'function');
    calls.push(surface);
    return surface;
  });
  assert.equal(await f.read('command', 'prompt', { composerReceipt: 'main-receipt' }), 'main');
  assert.equal(await f.miniRead('command', 'prompt', { composerReceipt: 'mini-receipt' }), 'mini');
  assert.deepEqual(calls, ['main', 'mini']);
  assert.equal(f.state.submissions, 2);
});

test('shared IPC releases deferred host launches without changing passive reads or MiniChat restrictions', async () => {
  const f = ipcFixture();
  await f.read('pluginConfiguration');
  await f.read('pluginHostSettings');
  await f.miniRead('themeScene');
  assert.equal(f.state.resumes, 0);
  await f.read('saveMcp');
  assert.equal(f.state.resumes, 1);
  await f.read('pluginSaveHostSettings');
  assert.equal(f.state.resumes, 2);
  await f.read('capabilityMutate');
  assert.equal(f.state.resumes, 3);
  await assert.rejects(f.miniRead('capabilityMutate'), /Return to the main window/);
  assert.equal(f.state.resumes, 3);
});

test('merged IPC rechecks renderer generation and keeps MiniChat navigation guards for shared settings', async () => {
  let calls = 0;
  const f = ipcFixture(method => { calls++; return method; });
  f.state.reloadOnApply = true;
  await assert.rejects(f.read('beginSession'), /Window reloaded/);
  assert.equal(calls, 0);
  f.state.reloadOnApply = false;
  f.state.miniBusy = true;
  await assert.rejects(f.read('saveMcp'), /MiniChat conversation is opening/);
  assert.equal(calls, 0);
  assert.equal(await f.read('capabilityMutate'), 'capabilityMutate');
  assert.equal(calls, 1);
});

test('actual main IPC rewrap retains only allowlisted Git failure metadata for capability mutations', async () => {
  const error = Object.assign(new Error('capability:marketplace-network'), { details: {
    operation: 'marketplace-refresh', elapsedMs: 80, gitExitCode: 128, gitSystemCode: null, gitSignal: null,
    stderr: 'private-output', environment: { TOKEN: 'private-token' }, source: 'private-source',
  } });
  const f = ipcFixture(async () => { throw error; });
  await assert.rejects(f.read('capabilityMutate'), failure => {
    assert.notEqual(failure, error);
    assert.deepEqual(capabilityFailureDetails(failure), {
      operation: 'marketplace-refresh', elapsedMs: 80, gitExitCode: 128, gitSystemCode: null, gitSignal: null,
    });
    assert.doesNotMatch(JSON.stringify(failure), /private|stderr|environment|source/);
    return true;
  });
  await assert.rejects(f.read('beginSession'), failure => {
    assert.equal(capabilityFailureDetails(failure), undefined);
    return true;
  });
});

test('actual plugin-window IPC is scoped, revalidates stale refs and never dispatches conversation operations', async () => {
  const sender = { mainFrame: {} };
  const state = { stale: false, busy: false, reads: 0, minimized: false, closed: false, shown: false, events: [] as unknown[] };
  const create = new Function('sender', 'state', 'pluginWindowMethodAllowed', 'resolveTheme', javascript(`
    const quitting = false, miniChat = undefined;
    let settingsMutation = false;
    const owner = { ref: 'own-package', window: {
      minimize() { state.minimized = true; }, isMaximized: () => false, isFullScreen: () => false,
      isFocused: () => true, isDestroyed: () => state.closed, close() { state.closed = true; },
    } };
    const pluginWindows = { owner: event => event.sender === sender && event.senderFrame === sender.mainFrame ? owner : undefined };
    const capabilityService = {
      async desktop(ref) {
        state.reads++;
        if (state.stale || ref !== owner.ref) throw new Error('capability:stale');
        return { id: 'example', package: { ref } };
      },
      async document(input) { return { text: input.path }; },
    };
    const preferences = { language: 'en', theme: 'light', accentColor: 'green', appearance: { density: 'compact' },
      workspaces: ['private-path'], privateField: 'never-project' };
    const resolvedColors = () => resolveTheme(preferences.theme, false, preferences.accentColor);
    const themeMaterial = () => undefined;
    const window = { webContents: { id: 100, mainFrame: {}, send(_channel, event) { state.events.push(event); } } };
    const showMainWindow = () => { state.shown = true; };
    const handle = () => { throw new Error('Must not dispatch to the main conversation'); };
    const handler = ${ipcSource};
    return (...args) => { settingsMutation = state.busy; return handler(...args); };
  `));
  const invoke = create(sender, state, pluginWindowMethodAllowed, resolveTheme);
  const read = (method: string, ...args: unknown[]) => invoke({ sender, senderFrame: sender.mainFrame }, method, ...args);
  const snapshot = await read('pluginWindowState');
  assert.deepEqual(snapshot.preferences, { language: 'en', theme: 'light', accentColor: 'green', appearance: { density: 'compact' } });
  assert.deepEqual(snapshot.themeAppearance, { colors: resolveTheme('light', false, 'green'), material: undefined });
  assert.doesNotMatch(JSON.stringify(snapshot), /private-path|never-project/);
  assert.deepEqual(await read('pluginDocument', { ref: 'own-package', path: 'start.md' }), { text: 'start.md' });
  for (const method of ['snapshot', 'command', 'preferences', 'pluginDesktopCatalog', 'pluginWindowOpen', 'capabilityMutate',
    'pluginConnectionState', 'pluginConnectionChooseProfile', 'pluginConnectionForgetProfile',
    'themeScene', 'themePoster', 'themeImage', 'customBackgroundState', 'customBackgroundImage',
    'customBackgroundImport', 'customBackgroundSave', 'customBackgroundRemove'])
    await assert.rejects(read(method), /capability:invalid-input/);
  for (const [method, args] of Object.entries(hookArguments))
    await assert.rejects(read(method, ...args), /capability:invalid-input/);
  await assert.rejects(read('pluginDocument', { ref: 'foreign', path: 'start.md' }), /capability:invalid-input/);
  await assert.rejects(invoke({ sender, senderFrame: {} }, 'pluginWindowState'), /Untrusted sender/);
  await read('pluginWindowConfigure');
  assert.equal(state.shown, true);
  assert.deepEqual(state.events, [{ type: 'desktop_main_action', action: 'plugins',
    payload: { page: 'plugins', pluginId: 'example', detail: 'config' } }]);
  state.stale = true;
  for (const method of ['pluginWindowState', 'pluginWindowConfigure', 'pluginDocument'])
    await assert.rejects(read(method, ...(method === 'pluginDocument' ? [{ ref: 'own-package', path: 'start.md' }] : [])), /capability:stale/);
  const reads = state.reads;
  state.busy = true;
  await assert.rejects(read('pluginWindowState'), /capability:busy/);
  await read('windowControl', 'minimize');
  await read('windowControl', 'close');
  assert.equal(state.reads, reads, 'Stale windows can still close without reviving their package');
  assert.equal(state.minimized, true);
  assert.equal(state.closed, true);
  await assert.rejects(read('windowControl', 'quit'), /capability:invalid-input/);
});

test('actual main recovery rechecks idle after asynchronous resource observation', async () => {
  const constructor = find(node => ts.isNewExpression(node) && node.expression.getText(file) === 'CapabilityService') as ts.NewExpression;
  const options = constructor.arguments![0] as ts.ObjectLiteralExpression;
  const guard = options.properties.find(node => ts.isPropertyAssignment(node) && node.name.getText(file) === 'guardRecovery') as ts.PropertyAssignment;
  let observations = 0, changed = false;
  const create = new Function('runtimes', 'assertPluginUnused', 'externallyOwned', 'capabilityGate', javascript(`
    let settingsMutation = false;
    const capabilityService = { runtimeAvailable: true };
    const quitting = false, quitPending = false, updateInstalling = false, cronWakeLaunches = { busy: false };
    const guard = ${guard.initializer.getText(file)};
    return { guard, locked: () => settingsMutation };
  `));
  const workers = new Map<string, object>(), externalWorkers = new Set<object>();
  const value = create({
    workers,
    async assertUpdateIdle(leases: unknown) {
      assert.deepEqual(leases, []);
      observations++;
      if (changed) throw new Error('late task');
    },
  }, async (id: string) => { assert.equal(id, 'journal-owner'); changed = true; },
  (worker: object) => externalWorkers.has(worker), new CapabilityGate());
  await assert.rejects(value.guard('journal-owner', () => assert.fail('Recovery must not write')), /late task/);
  assert.equal(observations, 2);
  assert.equal(value.locked(), false);
  observations = 0;
  changed = false;
  const external = {};
  workers.set('external', external);
  externalWorkers.add(external);
  await assert.rejects(value.guard('journal-owner', () => assert.fail('Recovery must not write')), /Stop external tasks before reloading plugins/);
  assert.equal(observations, 0, 'An external-owned task blocks recovery before idle or resource observation');
  assert.equal(changed, false);
  assert.equal(value.locked(), false);
});

test('actual host launcher remains unavailable while management or runtime safety is quarantined', () => {
  const constructor = find(node => ts.isNewExpression(node) && node.expression.getText(file) === 'PluginHostLauncher') as ts.NewExpression;
  const options = constructor.arguments![0] as ts.ObjectLiteralExpression;
  const property = options.properties.find(node => ts.isPropertyAssignment(node)
    && node.name.getText(file) === 'available') as ts.PropertyAssignment;
  const state = { available: true, runtimeAvailable: true };
  const create = new Function('capabilityService', javascript(`
    const runtimeManifest = { patches: ['desktop-plugin-host-launch'] };
    const settingsMutation = false, providerSettingsPending = false, providerApplyFailed = false;
    const quitting = false, quitPending = false;
    return ${property.initializer.getText(file)};
  `));
  const available = create(state);
  assert.equal(available(), true);
  state.available = false;
  assert.equal(available(), false);
  state.available = true;
  state.runtimeAvailable = false;
  assert.equal(available(), false);
});

const beforeQuit = find(node => ts.isCallExpression(node) && node.expression.getText(file) === 'app.on'
  && node.arguments[0]?.getText(file) === "'before-quit'") as ts.CallExpression;

for (const exitConfirmed of [true, false]) {
  test(`actual before-quit ${exitConfirmed ? 'quits after exited' : 'retains live'} quarantined management worker`, { timeout: 10000 }, async () => {
    const service = new CapabilityService({
      root: 'unused-fixture', runtime: 'unused-fixture', node: 'never-spawn', environment: () => ({}),
      createWorker: () => ({
        start() {},
        async request() { return {}; },
        async stopManagement() {
          throw new RpcManagementStopError('Management shutdown unconfirmed', false, exitConfirmed);
        },
      }) as unknown as RpcProcess,
    });
    await assert.rejects(service.initialize(), /management-committed/);
    let settle!: () => void;
    const settled = new Promise<void>(resolve => { settle = resolve; });
    const create = new Function('capabilityService', 'settle', 'pluginBackground', 'traceFixtureQuit', 'console', javascript(`
      let quitting = false, quitPending = false, restartAfterStartupQuit = false;
      const workerOnly = false;
      const startupCancelled = false;
      const sessionEnding = false, transition = false, window = undefined;
      const speech = { cancel() {} };
      const state = { quits: 0, errors: 0, prevented: 0, diagnostics: [], messages: [], detached: [], externalShutdowns: 0,
        externalFlushes: 0, hooksDisposals: 0, hookRuntimeDisposals: 0, frontendsClosed: 0 };
      const coldSubmissions = { count: 0 };
      const detachColdNavigation = surface => state.detached.push(surface);
      const stop = { async stopAll() {}, async stop() {}, async close() {}, async shutdown() {}, async flush() {}, resume() {} };
      const runtimes = stop, terminals = stop, sessionImports = stop, remote = stop, webRemote = stop, admin = stop, network = stop;
      const workerHost = stop;
      const historyReaders = stop, collaboration = stop, pluginHosts = stop, conversationTiming = stop, modelSelections = stop;
      const usageEstimates = stop, workflowBindings = stop, pluginReloads = stop, miniChat = undefined, pluginWindows = undefined, browser = undefined;
      const pluginFrontends = { invalidate() { state.frontendsClosed++; } }, pluginSidebar = undefined;
      const frontendBroker = { invalidate() {} };
      const capabilityGate = { async whenIdle() {} };
      const runtimeExecution = undefined;
      const btwUsageLedger = stop;
      const externalConnectors = { async shutdown() { state.externalShutdowns++; } };
      const externalTasks = { async flush() { state.externalFlushes++; } };
      const hooks = { async dispose() { state.hooksDisposals++; } };
      const hookRuntime = { async dispose() { state.hookRuntimeDisposals++; } };
      const quitReasons = () => ({}), needsQuitReview = () => false, showMainWindow = () => {};
      const preferences = { language: 'zh' }, quitReview = { reset() {} };
      const crashLog = { async record(kind, error, details) { state.diagnostics.push({ kind, stage: details.stage }); } };
      const emit = event => { state.errors++; state.messages.push(event.message); settle(); };
      const app = { quit() { state.quits++; settle(); } };
      const handler = ${beforeQuit.arguments[1].getText(file)};
      return {
        state, start: () => handler({ preventDefault() { state.prevented++; } }),
        quitting: () => quitting, pending: () => quitPending,
      };
    `));
    const quitTrace: string[] = [];
    const f = create(service, settle, new PluginBackground(() => {}), true, { error: (message: string) => quitTrace.push(message) });
    f.start();
    await settled;
    assert.equal(f.state.prevented, 1);
    assert.deepEqual(f.state.detached, ['main', 'mini']);
    assert.equal(f.state.quits, exitConfirmed ? 1 : 0);
    assert.equal(f.state.errors, exitConfirmed ? 0 : 1);
    assert.deepEqual(f.state.diagnostics, exitConfirmed ? [] : [{ kind: 'quit-failure', stage: 'services' }]);
    assert.equal(quitTrace[0], 'DFSC fixture quit stage: review');
    assert.ok(quitTrace.includes('DFSC fixture quit stage: services'));
    assert.equal(quitTrace.at(-1), `DFSC fixture quit stage: ${exitConfirmed ? 'app-quit' : 'failed'}`);
    if (!exitConfirmed) assert.match(f.state.messages[0], /退出未完成/);
    assert.equal(f.state.externalShutdowns, 1);
    assert.equal(f.state.externalFlushes, exitConfirmed ? 1 : 0);
    assert.equal(f.state.frontendsClosed, 1);
    assert.equal(f.state.hooksDisposals, exitConfirmed ? 1 : 0);
    assert.equal(f.state.hookRuntimeDisposals, exitConfirmed ? 1 : 0);
    assert.equal(f.quitting(), exitConfirmed);
    assert.equal(f.pending(), exitConfirmed);
    assert.equal(service.available, false);
    await assert.rejects(service.initialize(), /management-unavailable/);
  });
}

for (const duringStartup of [false, true]) for (const failExternalShutdown of [false, true]) {
  test(`actual before-quit ${duringStartup ? 'during startup' : 'in workspace'} waits for the capability writer before ${failExternalShutdown ? 'reporting external shutdown failure' : 'stopping services'}`, { timeout: 10000 }, async () => {
    const gate = new CapabilityGate(), events: string[] = [];
    let release!: () => void, finished!: () => void, disposeStarted!: () => void, finishDisposal!: () => void;
    let startFlush!: () => void, finishFlush!: () => void, finishBackground!: () => void, startBackground!: () => void;
    const writing = new Promise<void>(resolve => { release = resolve; });
    const settled = new Promise<void>(resolve => { finished = resolve; });
    const disposing = new Promise<void>(resolve => { disposeStarted = resolve; });
    const disposal = new Promise<void>(resolve => { finishDisposal = resolve; });
    const flushStarted = new Promise<void>(resolve => { startFlush = resolve; });
    const flushFinished = new Promise<void>(resolve => { finishFlush = resolve; });
    const backgroundCleanupStarted = new Promise<void>(resolve => { startBackground = resolve; });
    const backgroundCleanup = new Promise<void>(resolve => { finishBackground = resolve; });
    const pluginBackground = new PluginBackground(() => {});
    pluginBackground.set({ pluginId: 'sample', instance: 'installation', current: () => true, claim: () => assert.fail('Unexpected offer claim') },
      'Sample background', { size: 1, digest: 'a'.repeat(64), async dispose() {
        events.push('background-cleanup-started');
        startBackground();
        await backgroundCleanup;
        events.push('background-cleanup-finished');
      } }, DEFAULT_BACKGROUND_OPTIONS);
    const runtimeExecution = { async flush() {
      events.push('runtime-execution-flushing');
      startFlush();
      await flushFinished;
      events.push('runtime-execution-flushed');
    } };
    const operation = gate.run(async () => { await writing; events.push('write-finished'); });
    const create = new Function('capabilityGate', 'events', 'finished', 'failExternalShutdown', 'startupCancelled',
      'disposeStarted', 'disposal', 'runtimeExecution', 'pluginBackground', 'traceFixtureQuit', 'console', javascript(`
      let quitting = false, quitPending = false, restartAfterStartupQuit = true;
      const workerOnly = false;
      const sessionEnding = false, transition = false, window = undefined;
      const speech = { cancel() {} };
      const detached = [], coldSubmissions = { count: 0 };
      const detachColdNavigation = surface => detached.push(surface);
      const stop = { async stopAll() {}, async stop() {}, async close() {}, async shutdown() {}, async flush() {}, resume() {} };
      const runtimes = stop, terminals = stop, sessionImports = stop, remote = stop, webRemote = stop, admin = stop;
      const workerHost = stop;
      const network = { async stop() { events.push('network-stopped'); } };
      const historyReaders = stop, collaboration = stop, pluginHosts = stop, conversationTiming = stop, modelSelections = stop;
      const usageEstimates = stop, workflowBindings = stop, pluginReloads = stop, miniChat = undefined, pluginWindows = undefined, browser = undefined;
      const pluginFrontends = { invalidate() { events.push('frontends-closed'); } }, pluginSidebar = undefined;
      const frontendBroker = { invalidate() { events.push('frontend-requests-invalidated'); } };
      const btwUsageLedger = { async flush() { events.push('btw-usage-flushed'); } };
      const capabilityService = { async stop() { events.push('service-stopped'); } };
      const externalConnectors = { async shutdown() {
        events.push('external-stopped');
        if (failExternalShutdown) throw new Error('External shutdown failed');
      } };
      const externalTasks = { async flush() { events.push('external-flushed'); } };
      const hooks = { async dispose() { await Promise.resolve(); events.push('hooks-disposed'); } };
      const hookRuntime = { async dispose() {
        events.push('hook-runtime-disposing');
        disposeStarted();
        await disposal;
        events.push('hook-runtime-disposed');
      } };
      const quitReasons = () => ({}), needsQuitReview = () => false, showMainWindow = () => {};
      const preferences = { language: 'zh' }, quitReview = { reset() {} };
      const startupWindow = { fail(code) { events.push('startup-failed:' + code); } };
      const crashLog = { async record(kind, error, details) { events.push(kind + ':' + details.stage); } };
      const emit = () => { events.push('error'); finished(); };
      const app = { quit() { events.push('quit'); finished(); } };
      const handler = ${beforeQuit.arguments[1].getText(file)};
      return { detached, start: () => handler({ preventDefault() {} }), pending: () => quitPending, quitting: () => quitting,
        restarting: () => restartAfterStartupQuit };
    `));
    const f = create(gate, events, finished, failExternalShutdown, duringStartup, disposeStarted, disposal, runtimeExecution, pluginBackground,
      false, { error: (message: string) => events.push(message) });
    f.start();
    assert.equal(f.pending(), true);
    assert.deepEqual(f.detached, ['main', 'mini'], 'Close cold navigation on both surfaces before draining the writer');
    await Promise.resolve();
    assert.equal(events.length, 0, 'No service may stop while a capability write is pending');
    release();
    try {
      await Promise.race([backgroundCleanupStarted, settled]);
      assert.equal(pluginBackground.state(), undefined);
      assert.deepEqual(events, ['write-finished', 'background-cleanup-started', 'frontend-requests-invalidated'],
        'Window and service shutdown must wait for the revoked background to finish cleaning up');
    } finally { finishBackground(); }
    if (!failExternalShutdown) {
      try {
        await Promise.race([flushStarted, disposing, settled]);
        assert.ok(events.includes('runtime-execution-flushing'));
        assert.equal(events.includes('external-flushed'), false, 'Persistence must wait for the runtime execution setting');
      } finally { finishFlush(); }
      await Promise.race([disposing, settled]);
      assert.ok(events.includes('hook-runtime-disposing'));
      assert.equal(events.includes('quit'), false, 'Hook runtime disposal must finish before quit');
      finishDisposal();
    }
    await Promise.all([operation, settled]);
    const backgroundEvents = ['write-finished', 'background-cleanup-started', 'frontend-requests-invalidated', 'background-cleanup-finished'];
    assert.deepEqual(events, failExternalShutdown
      ? [...backgroundEvents, 'frontends-closed', 'external-stopped', ...(duringStartup ? ['startup-failed:STOP_FAILED'] : []),
        'quit-failure:external-connectors', 'error']
      : [...backgroundEvents, 'frontends-closed', 'external-stopped', 'service-stopped', 'network-stopped', 'runtime-execution-flushing',
        'runtime-execution-flushed', 'external-flushed', 'btw-usage-flushed',
        'hook-runtime-disposing', 'hooks-disposed', 'hook-runtime-disposed', 'quit']);
    assert.equal(f.pending(), !failExternalShutdown);
    assert.equal(f.quitting(), !failExternalShutdown);
    assert.equal(f.restarting(), !failExternalShutdown, 'Failed shutdown never schedules a startup relaunch');
  });
}
