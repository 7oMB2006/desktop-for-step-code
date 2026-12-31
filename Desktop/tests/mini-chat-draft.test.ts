import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { ComposerStore } from '../electron/composer-store';
import { nextHookWorkspaceGenerations } from '../electron/hook-projects';
import { defaultModelPreference, modelPreference, preferredModel } from '../electron/model-preference';
import { defaultModelThinkingLevel } from '../electron/model-selection';
import { externalSessionCommandAllowed } from '../electron/external-connector-policy';
import { statusAccount } from '../electron/status-account';
import type { SessionRuntime } from '../electron/session-runtimes';
import { TaskWorkspaces, type TaskWorkspace } from '../electron/task-workspaces';
import { registeredWorkspace, sessionProject } from '../electron/workspace-management';
import type { Model, Preferences, Snapshot } from '../src/contracts';
import { draftLaunchChanges, emptyLaunch } from '../src/launch-state';
import { projectSourceFolders } from '../src/project-source-folders';
import { composerKey } from '../src/window-conversation';

type Surface = 'main' | 'mini';
const projectA = 'C:/mini-chat-fixture/project-A';
const projectB = 'C:/mini-chat-fixture/project-B';
const fixtureProfile = join(tmpdir(), 'dfsc-mini-chat-fixture-profile');

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

async function fixture(verifyTaskSession?: (id: string, cwd: string) => Promise<TaskWorkspace>) {
  const source = ts.createSourceFile('main.ts', await readFile(new URL('../electron/main.ts', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest, true);
  const names = ['handle', 'beginSession', 'connect', 'replaceMiniRuntime', 'performProviderSettings',
    'stepPlan', 'activeDefaultModel', 'externallyOwned', 'savedSessionEnvironment', 'restoreEnvironment',
    'parkedDrafts', 'draftModelWrites', 'setDraftModel', 'draftModelState',
    'selectedDraft', 'draftHasContent', 'parkDraft', 'selectDraft', 'selectedRuntime', 'selectRuntime',
    'editWorkspaceMembership', 'saveWorkspacePreferences', 'isTaskWorktreePath', 'validateRuntimeWorkspace',
    'isIndependentPath', 'primaryWorkspace', 'assignSessionProject'];
  const declarations = names.map(name => {
    const declaration = source.statements.find(node =>
      ts.isFunctionDeclaration(node) && node.name?.text === name
      || ts.isVariableStatement(node) && node.declarationList.declarations.some(item => item.name.getText(source) === name));
    assert.ok(declaration, `Missing main.ts declaration: ${name}`);
    return declaration.getText(source);
  });
  const javascript = ts.transpileModule(declarations.join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const model: Model = { provider: 'fixture', id: 'selected-model', name: 'Selected model' };
  let availableModels = [model];
  const draft = { id: 'shared-draft', workspace: projectA, model, models: [model],
    modelChanged: true, launch: emptyLaunch(),
    isolatedTask: undefined as boolean | undefined, taskCandidate: undefined as TaskWorkspace | undefined };
  type Draft = typeof draft;
  const worker = { id: 'worker-A', cwd: projectA, status: 'connected',
    state: { sessionId: 'session-A', isStreaming: false, model }, models: [model], messages: [],
    launch: emptyLaunch(), busy: false, submissions: 0, operations: 0, pendingUI: new Map(),
  } as unknown as SessionRuntime;
  const miniView: { draft?: Draft; runtimeId?: string; worker?: SessionRuntime } = { draft };
  const preferences: Preferences = { language: 'en', theme: 'system', workspaces: [projectA, projectB] };
  const workers = new Map<string, SessionRuntime>();
  const externalWorkers = new Set<SessionRuntime>();
  const wakingWorkspaces = new Set<string>();
  const creatingDrafts = new Set<string>();
  const createdDrafts = new Map<string, string>();
  const memory = { restricted: new Set<string>(), bound: [] as string[], failBind: false, failSave: false };
  const projectMemory = {
    hasDraft: (id: string) => memory.restricted.has(id),
    bindDraft(id: string, sessionId: string) {
      assert.ok(memory.restricted.has(id));
      if (memory.failBind) throw new Error('storage');
      memory.bound.push(sessionId);
    },
    finishDraft: (id: string) => memory.restricted.delete(id),
  };
  const composers = new ComposerStore(() => {});
  const setupStarted = deferred(), setup = deferred();
  const removalStarted = deferred(), removal = deferred();
  let pauseRemoval = false;
  const observedMainDrafts: (string | undefined)[] = [];
  const frontendChecks: (string | undefined)[] = [];
  const sessionOptions: string[] = [];
  const providerEffects: string[] = [];
  const removed: string[] = [];
  let sequence = 0;
  let api!: {
    handle: (method: string, args: unknown[], surface: Surface) => Promise<Snapshot>;
    selectedDraft: (surface: Surface) => Draft | undefined;
    selectedRuntime: (surface: Surface) => string | undefined;
    selectRuntime: (surface: Surface, value: SessionRuntime) => void;
    performProviderSettings: () => Promise<void>;
  };
  const prepare = async (_node: string, _entry: string, cwd: string, _env: unknown, _session: unknown,
    _branch: unknown, _recover: unknown, _task: unknown, _mobile: unknown, beforeConnect?: (id: string) => void) => {
    assert.equal(cwd, projectA);
    beforeConnect?.(worker.state!.sessionId!);
    workers.set(worker.id, worker);
    return worker;
  };
  const runtimes = {
    workers, activeId: undefined as string | undefined, unreadSessionIds: new Set<string>(),
    get active(): SessionRuntime | undefined { return workers.get(this.activeId ?? ''); },
    prepare, open: prepare,
    require(id?: string) {
      const value = workers.get(id ?? runtimes.activeId ?? '');
      assert.ok(value && value.status === 'connected', 'Expected a connected fixture runtime');
      return value;
    },
    activate(value: SessionRuntime) { this.activeId = value.id; this.publish(); },
    publish() { observedMainDrafts.push(api.selectedDraft('main')?.workspace); },
    recycle: async () => {},
    refresh: async () => {},
    suspend: async () => {},
    isBusy: () => false,
    remove: async (value: SessionRuntime) => {
      removed.push(value.id); workers.delete(value.id);
      if (runtimes.activeId === value.id) runtimes.activeId = undefined;
      if (pauseRemoval) { removalStarted.resolve(); await removal.promise; }
    },
  };
  const snapshot = async (_worker?: SessionRuntime, _refresh = true, ignoreDraft = false, surface: Surface = 'main'): Promise<Snapshot> => {
    const current = ignoreDraft ? undefined : api.selectedDraft(surface);
    const selected = current ? undefined : ignoreDraft ? _worker : surface === 'mini' ? miniView.worker : runtimes.active;
    return { preferences: { ...preferences, workspace: current?.workspace ?? selected?.cwd },
      status: current ? 'ready' : selected?.status ?? 'disconnected', draftId: current?.id,
      runtimeId: selected?.id, state: selected?.state, messages: selected?.messages ?? [],
      models: current?.models ?? selected?.models ?? [], sessions: [] };
  };
  const context = {
    frontendBroker: { refreshActivity() {} }, runtimeV030: true,
    readingSelections: new Map<string, { sessionId: string }>(),
    rendererGenerations: new Map([[1, 0], [2, 0]]),
    window: { webContents: { id: 1 } }, miniChat: { window: { webContents: { id: 2 } } },
    browser: undefined, pluginSidebar: undefined, composerKey,
    pluginFrontendIpc: { closeInvalid: () => frontendChecks.push(api.selectedDraft('main')?.id) },
    sessionDraft: draft as Draft | undefined, miniView, runtimes, preferences, process,
    creatingDrafts, createdDrafts, composers, projectMemory, snapshot, transition: false, deletingArchived: false,
    updateInstalling: false, status: 'ready', sessionNavigation: { busy: false }, miniNavigation: { busy: false },
    providerSettingsPending: true, canApplyProviders: () => true, guardIdle: async () => {},
    predictionScope: () => 'fixture-scope',
    predictedTurns: { reset: (scope: string) => assert.equal(scope, 'fixture-scope') },
    savedProviderVersion: 1, appliedProviderVersion: 0, providerWait: undefined, providerApplyFailed: false,
    projectedVersion: undefined, previousCatalogVersions: new WeakMap(), isAdditiveModelCatalog: () => false,
    additiveRecoveryVersion: undefined, providerProjectionUnsafe: false, runtimeManifest: { patches: ['desktop-background-command-state'] },
    projectProviders: async () => { providerEffects.push('projectProviders'); }, authData: {}, dataRoot: 'fixture-data',
    text: (value: string) => value, pathKey: (value: string) => value.toLowerCase(),
    workspaceDirectory: async (value: string) => value, projectSourceFolders, registeredWorkspace, sessionProject,
    workerProject: (value: SessionRuntime) => sessionProject(preferences, value.state?.sessionId, value.cwd),
    taskWorkspaces: new TaskWorkspaces(fixtureProfile),
    workerWorkspaces: new TaskWorkspaces(join(fixtureProfile, 'workers-v1')),
    verifyTaskSession: verifyTaskSession ?? (async () => undefined),
    cronWakeLaunches: { hasWorkspace: (workspace: string) => wakingWorkspaces.has(workspace) },
    samePath: async (a: string, b: string) => a === b,
    admin: { stop: async () => { providerEffects.push('admin.stop'); },
      start: () => { providerEffects.push('admin.start'); }, request: async (method: string, args: { cwd: string }) => {
      assert.equal(method, 'session_options'); sessionOptions.push(args.cwd);
      return { model: availableModels[0], models: availableModels, permissionPreset: 'ask' };
    } },
    app: { getPath: () => 'C:/mini-chat-fixture/documents' },
    randomUUID: () => `new-draft-${++sequence}`,
    preferredModel, modelPreference, defaultModelPreference, defaultModelThinkingLevel, statusAccount,
    emptyLaunch, draftLaunchChanges, emit: () => {}, savePreferences: async () => {
      if (memory.failSave) throw new Error('PREFERENCES_FAILED');
    },
    workspaceMembershipWrites: Promise.resolve(), hookWorkspaceGenerations: new Map(), nextHookWorkspaceGenerations,
    queuePreferenceWrite: (write: () => Promise<void>) => write(), persistPreferences: async () => {},
    nodePath: 'fixture-node', runtimeRoot: 'fixture-runtime', independentRoot: 'fixture-independent', join,
    authEnvironment: () => ({}), sessionEnvironment: () => ({}), movedSessionEnvironment: () => ({}), crashLog: { setPhase() {} },
    capabilityService: { recover: async () => {} },
    appliedAuthData: {},
    providerModelNames: (models: Model[]) => models,
    modelThinkingLevels: (value: Model) => value.thinkingLevels ?? [],
    modelSelections: {
      select(value: SessionRuntime, selected: Model) { value.pendingModel = { model: selected }; },
      async apply(value: SessionRuntime) {
        setupStarted.resolve();
        await setup.promise;
        value.state!.model = value.pendingModel!.model; value.pendingModel = undefined;
      },
    },
    rememberModel: async () => {}, promptNeedsQueue: () => false, isProjectTrustInput: () => false,
    sessionTitles: { register() {} },
    pendingMessages: { drain() {} },
    externalPreparing: new Set<SessionRuntime>(), externalTasks: { retains: (value: SessionRuntime) => externalWorkers.has(value) },
    externalSessionCommandAllowed,
  };
  api = runInNewContext(javascript + '\n({ handle, selectedDraft, selectedRuntime, selectRuntime, performProviderSettings })', context);
  const start = async (surface: Surface) => {
    const creation = api.handle('createDraftSession', [draft.id], surface);
    await Promise.race([setupStarted.promise, creation.then(() => assert.fail('Model setup was not held'))]);
    assert.equal(context.transition, false, 'Hold after connect releases the workspace lock');
    assert.equal(creatingDrafts.has(draft.id), true);
    return { creation };
  };
  const navigateAway = (surface: Surface) => {
    const newer = { ...worker, id: 'worker-B', cwd: projectB, pendingModel: undefined,
      state: { ...worker.state!, sessionId: 'session-B' } };
    workers.set(newer.id, newer); api.selectRuntime(surface, newer);
    return newer;
  };
  const holdRemoval = () => {
    pauseRemoval = true;
    return { started: removalStarted.promise, release: removal.resolve };
  };
  return { api, draft, worker, miniView, runtimes, setup, composers, creatingDrafts, createdDrafts, externalWorkers, memory,
    observedMainDrafts, frontendChecks, sessionOptions, providerEffects, removed, start, navigateAway, holdRemoval, wakingWorkspaces,
    readingSelections: context.readingSelections,
    setModels: (models: Model[]) => { availableModels = models; } };
}

test('global New restores the parked draft in its original project', async () => {
  const f = await fixture();
  f.composers.write({ owner: { draftId: f.draft.id }, revision: 0, value: { text: 'Unsent text' } });
  f.navigateAway('main');
  const resumed = await f.api.handle('beginSession', [projectB, true], 'main');
  assert.equal(resumed.draftId, f.draft.id);
  assert.equal(f.frontendChecks.at(-1), f.draft.id, 'Check bound frontends after restoring the main draft');
  assert.equal(resumed.preferences.workspace, projectA);
  assert.equal(f.composers.read({ draftId: resumed.draftId! }).value.text, 'Unsent text');
});

test('either window can resume a shared draft held only by pending paste recovery', async () => {
  const f = await fixture();
  f.composers.setPasteRecovery({ draftId: f.draft.id }, 1, true);
  f.navigateAway('main');
  f.navigateAway('mini');
  for (const surface of ['mini', 'main'] as const) {
    const resumed = await f.api.handle('beginSession', [projectB, true], surface);
    assert.equal(resumed.draftId, f.draft.id);
    assert.equal(resumed.preferences.workspace, projectA);
  }
  await assert.rejects(f.api.handle('createDraftSession', [f.draft.id], 'mini'), /Resolve the pending paste/);
});

test('ordinary draft creation refuses to connect directly to a managed task worktree', async () => {
  const f = await fixture();
  f.draft.workspace = join(fixtureProfile, 'task-worktrees', 'existing-task');
  await assert.rejects(f.api.handle('createDraftSession', [f.draft.id], 'main'), /Open this worktree from its original task/);
  assert.equal(f.api.selectedDraft('main'), f.draft);
  assert.equal(f.runtimes.workers.size, 0);
  assert.equal(f.createdDrafts.size, 0);
});

for (const surface of ['main', 'mini'] as const) test(`read-only ${surface} target rejects execution and old-runtime controls in the main process`, async () => {
  const f = await fixture();
  f.readingSelections.set(`${surface === 'main' ? 1 : 2}:0:${surface}`, { sessionId: 'unconnected-target' });
  for (const args of [['prompt', { message: 'MUST_NOT_PERSIST' }], ['abort'], ['extension_ui_response'], ['set_model'], ['queue_steer_first']])
    await assert.rejects(f.api.handle('command', args, surface), /read-only/);
  await assert.rejects(f.api.handle('branchSession', [], surface), /read-only/);
  await assert.rejects(f.api.handle('retryMessage', [], surface), /read-only/);
  assert.equal(f.runtimes.workers.size, 0);
});

for (const mode of ['mini-only', 'separate'] as const) {
  test(`workspace relocation rejects a ${mode} MiniChat project draft without losing input or options`, async () => {
    const f = await fixture();
    const owner = { draftId: f.draft.id };
    f.composers.write({ owner, revision: 0, value: {
      text: 'Keep this project question', quotes: [], attachments: [],
    } });
    f.draft.launch = { ...emptyLaunch(), reviewArmed: true };
    f.navigateAway('main');
    if (mode === 'separate') await f.api.handle('beginSession', [projectB], 'main');
    const mainDraft = f.api.selectedDraft('main');
    await assert.rejects(f.api.handle('relocateWorkspace', [projectA], 'main'), /MiniChat.*before relocating/i);
    assert.equal(f.api.selectedDraft('mini'), f.draft);
    assert.equal(f.draft.workspace, projectA);
    assert.equal(f.draft.launch.reviewArmed, true);
    assert.equal(f.api.selectedDraft('main'), mainDraft);
    assert.equal(f.composers.read(owner).value.text, 'Keep this project question');
    assert.deepEqual(f.sessionOptions, mode === 'separate' ? [projectB] : []);
  });
}

test('workspace relocation refuses a pending Cron wake without replacing a MiniChat draft', async () => {
  const f = await fixture();
  f.navigateAway('main');
  f.wakingWorkspaces.add(projectA);
  await assert.rejects(f.api.handle('relocateWorkspace', [projectA], 'main'), /project is preparing a scheduled task/i);
  assert.equal(f.api.selectedDraft('mini'), f.draft);
  assert.deepEqual(f.removed, []);
  assert.deepEqual(f.sessionOptions, []);
});

for (const mode of ['shared', 'mini-only', 'separate'] as const) {
  test(`provider refresh updates ${mode} drafts without losing composer input`, async () => {
    const f = await fixture();
    const owner = { draftId: f.draft.id };
    f.composers.write({ owner, revision: 0, value: {
      text: 'Keep this unsent question', quotes: [], attachments: [],
    } });
    f.draft.launch = { ...emptyLaunch(), reviewArmed: true };
    if (mode !== 'shared') f.navigateAway('main');
    if (mode === 'separate') await f.api.handle('beginSession', [projectB], 'main');
    const mainDraftId = f.api.selectedDraft('main')?.id;
    const alternative: Model = { provider: 'replacement', id: 'replacement-model', name: 'Replacement model' };
    f.setModels([alternative]);
    await f.api.performProviderSettings();
    const mini = f.api.selectedDraft('mini');
    assert.ok(mini);
    assert.equal(mini.id, f.draft.id);
    assert.equal(mini.model?.provider, 'fixture', 'provider edits cannot silently switch the selected model');
    assert.deepEqual(mini.models, [alternative]);
    assert.equal(mini.launch.reviewArmed, true);
    assert.equal(f.composers.read(owner).value.text, 'Keep this unsent question');
    if (mode === 'mini-only') {
      assert.equal(f.api.selectedDraft('main'), undefined);
      assert.equal(f.api.selectedRuntime('main'), 'worker-B');
    } else if (mode === 'separate') {
      const main = f.api.selectedDraft('main');
      assert.ok(main);
      assert.equal(main.id, mainDraftId);
      assert.notEqual(main.id, mini.id);
      assert.equal(main.workspace, projectB);
      assert.equal(main.model?.provider, 'replacement', 'an unselected default follows the refreshed catalog');
    } else {
      assert.equal(f.api.selectedDraft('main'), mini, 'both windows must share the refreshed draft object');
      assert.equal(f.sessionOptions.length, 1, 'one shared draft needs exactly one catalog refresh');
    }
    await f.api.handle('command', ['set_model', { provider: 'replacement', modelId: 'replacement-model' }], 'mini');
    assert.equal(f.api.selectedDraft('mini')?.model?.provider, 'replacement', 'the refreshed catalog permits an explicit replacement choice');
  });
}

test('provider refresh preserves the candidate of an unsent isolated project draft', async () => {
  const f = await fixture();
  const taskId = '00000000-0000-0000-0000-000000000001';
  const candidate: TaskWorkspace = { project: projectA, path: join(fixtureProfile, 'task-worktrees', taskId),
    branch: `dfsc-task-${taskId}`, gitDirectory: join(projectA, '.git', 'worktrees', taskId),
    directoryIdentity: '1:1', gitDirectoryIdentity: '1:2', projectGitIdentity: '1:3' };
  Object.assign(f.draft, { isolatedTask: true, taskCandidate: candidate });
  f.setModels([{ provider: 'replacement', id: 'replacement-model', name: 'Replacement model' }]);

  await f.api.performProviderSettings();

  const refreshed = f.api.selectedDraft('main');
  assert.ok(refreshed);
  assert.notEqual(refreshed, f.draft);
  assert.equal(refreshed.id, f.draft.id);
  assert.deepEqual(f.sessionOptions, [projectA]);
  assert.equal(refreshed.isolatedTask, true);
  assert.equal(refreshed.taskCandidate, candidate);
});

test('provider refresh rejects a broken task before changing shared providers or the admin runtime', async () => {
  const cwd = join(fixtureProfile, 'task-worktrees', 'existing-task');
  const failure = new Error('Task workspace checkout changed');
  const f = await fixture(async (sessionId, workspace) => {
    assert.equal(sessionId, 'session-B');
    assert.equal(workspace, cwd);
    throw failure;
  });
  const task = f.navigateAway('main');
  task.cwd = cwd;

  await assert.rejects(f.api.performProviderSettings(), error => error === failure);
  assert.deepEqual(f.providerEffects, []);
  assert.deepEqual(f.sessionOptions, []);
  assert.equal(f.runtimes.active, task);
  assert.equal(f.api.selectedDraft('mini'), f.draft);
});

test('shared draft project changes reject during post-connect setup and promote the original project', async () => {
  const f = await fixture();
  const { creation } = await f.start('mini');
  try {
    await assert.rejects(f.api.handle('beginSession', [projectB], 'main'), /draft.*being created/i);
    assert.equal(f.api.selectedDraft('main'), f.draft);
    assert.equal(f.draft.workspace, projectA);
    assert.deepEqual(f.sessionOptions, [], 'Rejected project changes must not load replacement options');
  } finally {
    f.setup.resolve(); await creation;
  }
  assert.equal(f.api.selectedDraft('main'), undefined);
  assert.equal(f.api.selectedDraft('mini'), undefined);
  assert.equal(f.api.selectedRuntime('main'), f.worker.id);
  assert.equal(f.api.selectedRuntime('mini'), f.worker.id);
  assert.equal(f.worker.cwd, projectA);
  assert.equal(f.observedMainDrafts.includes(projectB), false, 'Main must never switch to B and back to A');
  assert.equal(f.createdDrafts.get(f.draft.id), f.worker.id);
  assert.deepEqual(f.composers.owner({ draftId: f.draft.id }), { sessionId: 'session-A' });
  assert.equal(f.creatingDrafts.size, 0);
});

test('promotion preserves independent navigation away from the shared draft', async () => {
  const f = await fixture();
  const { creation } = await f.start('mini');
  const newer = f.navigateAway('main');
  f.setup.resolve(); await creation;
  assert.equal(f.api.selectedRuntime('main'), newer.id);
  assert.equal(f.api.selectedRuntime('mini'), f.worker.id);
  assert.equal(f.creatingDrafts.size, 0);
});

test('promoted MiniChat cannot change the model of an externally owned session', async () => {
  const f = await fixture();
  const { creation } = await f.start('mini');
  f.setup.resolve(); await creation;
  f.externalWorkers.add(f.worker);
  const model = f.worker.state!.model;
  await assert.rejects(f.api.handle('command', ['set_model', {
    provider: 'fixture', modelId: 'selected-model',
  }], 'mini'), /external task/);
  assert.equal(f.worker.state!.model, model);
  assert.equal(f.worker.pendingModel, undefined);
});

for (const surface of ['main', 'mini'] as const) {
  test(`a restricted ${surface} draft keeps its exception and input through failed binding and failed preference writes`, async () => {
    const f = await fixture();
    const id = f.draft.id;
    f.composers.write({ owner: { draftId: id }, revision: 0, value: { text: 'still private' } });
    f.memory.restricted.add(id);
    const create = () => f.api.handle('createDraftSession', [id], surface);
    f.memory.failBind = true;
    await assert.rejects(create(), /memory settings/);
    assert.equal(f.runtimes.workers.size, 0);
    assert.equal(f.api.selectedDraft(surface), f.draft);
    assert.ok(f.memory.restricted.has(id));
    f.memory.failBind = false;
    f.memory.failSave = true;
    await assert.rejects(create(), /PREFERENCES_FAILED/);
    assert.equal(f.api.selectedDraft('main'), f.draft);
    assert.equal(f.api.selectedDraft('mini'), f.draft);
    assert.equal(f.runtimes.workers.size, 0);
    assert.equal(f.composers.read({ draftId: id }).value.text, 'still private');
    assert.ok(f.memory.restricted.has(id));
    assert.deepEqual(f.memory.bound, ['session-A']);
    f.memory.failSave = false;
    f.worker.state!.sessionId = 'session-retry';
    f.setup.resolve();
    await create();
    assert.deepEqual(f.memory.bound, ['session-A', 'session-retry']);
    assert.equal(f.memory.restricted.has(id), false);
    assert.equal(f.composers.read({ sessionId: 'session-retry' }).value.text, 'still private');
  });

  test(`failed ${surface} creation does not restore an old draft over a newer view`, async () => {
    const f = await fixture();
    const { creation } = await f.start(surface);
    const failure = new Error('MODEL_SETUP_FAILED');
    const rejected = assert.rejects(creation, error => error === failure);
    let newerDraft: ReturnType<typeof f.api.selectedDraft>;
    try {
      f.navigateAway(surface);
      await f.api.handle('beginSession', [projectB], surface);
      newerDraft = f.api.selectedDraft(surface);
      assert.ok(newerDraft);
      assert.notEqual(newerDraft.id, f.draft.id);
      assert.equal(newerDraft.workspace, projectB);
    } finally {
      f.setup.reject(failure); await rejected;
    }
    const other = surface === 'main' ? 'mini' : 'main';
    assert.equal(f.api.selectedDraft(surface), newerDraft);
    assert.equal(f.api.selectedDraft(other), f.draft);
    assert.deepEqual(f.removed, [f.worker.id]);
    assert.equal(f.createdDrafts.size, 0);
    assert.equal(f.creatingDrafts.size, 0);
  });

  test(`failed ${surface} creation restores its draft when the view has not moved`, async () => {
    const f = await fixture();
    const { creation } = await f.start(surface);
    const failure = new Error('MODEL_SETUP_FAILED');
    const rejected = assert.rejects(creation, error => error === failure);
    f.setup.reject(failure); await rejected;
    assert.equal(f.api.selectedDraft('main'), f.draft);
    assert.equal(f.api.selectedDraft('mini'), f.draft);
    assert.equal(f.api.selectedRuntime(surface), undefined);
    assert.deepEqual(f.removed, [f.worker.id]);
    assert.equal(f.createdDrafts.size, 0);
    assert.equal(f.creatingDrafts.size, 0);
  });

  test(`failed ${surface} creation rechecks navigation after asynchronous runtime removal`, async () => {
    const f = await fixture();
    const { creation } = await f.start(surface);
    const cleanup = f.holdRemoval();
    const failure = new Error('MODEL_SETUP_FAILED');
    const rejected = assert.rejects(creation, error => error === failure);
    f.setup.reject(failure);
    let newer: SessionRuntime | undefined;
    try {
      await Promise.race([cleanup.started, rejected.then(() => assert.fail('Runtime removal was not held'))]);
      assert.equal(f.runtimes.workers.has(f.worker.id), false);
      if (surface === 'main') assert.equal(f.runtimes.activeId, undefined);
      newer = f.navigateAway(surface);
    } finally {
      cleanup.release(); await rejected;
    }
    assert.equal(f.api.selectedRuntime(surface), newer!.id);
    assert.equal(f.api.selectedDraft(surface), undefined);
    assert.equal(f.api.selectedDraft(surface === 'main' ? 'mini' : 'main'), f.draft);
    assert.deepEqual(f.removed, [f.worker.id]);
    assert.equal(f.createdDrafts.size, 0);
    assert.equal(f.creatingDrafts.size, 0);
  });
}
