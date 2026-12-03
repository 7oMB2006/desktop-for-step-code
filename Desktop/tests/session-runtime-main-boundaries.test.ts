import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import ts from 'typescript';
import { browserUrl, MAX_BROWSER_TABS } from '../electron/browser-policy';
import * as runtime from '../electron/session-runtimes';

function source(name: string) {
  return ts.createSourceFile(name, readFileSync(new URL(`../electron/${name}`, import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest, true);
}
const main = source('main.ts');
const browser = source('browser-tabs.ts');
function find<T extends ts.Node>(file: ts.SourceFile, predicate: (node: ts.Node) => node is T) {
  let match: T | undefined;
  const visit = (node: ts.Node) => { if (predicate(node)) match = node; else ts.forEachChild(node, visit); };
  visit(file);
  assert.ok(match);
  return match.getText(file);
}
const js = (code: string) => ts.transpileModule(code, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const mainCase = (method: string) => find(main, (node): node is ts.CaseClause => ts.isCaseClause(node)
  && ts.isStringLiteral(node.expression) && node.expression.text === method);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function readFixture(method: 'summary' | 'clm') {
  const code = mainCase(method);
  const response = deferred<{ value: string }>();
  const manifest = deferred<string>(), readingManifest = deferred<void>();
  const folders = deferred<string[]>(), readingFolders = deferred<void>();
  const calls: string[] = [];
  const worker = { id: 'runtime', status: 'connected', mutating: false, state: { sessionId: 'same-session' }, startup: { startupEpoch: 'first' },
    rpc: { request: (command: string) => { calls.push(command); return response.promise; } } };
  const runtimes = new runtime.SessionRuntimes(() => {});
  runtimes.workers.set(worker.id, worker as unknown as runtime.SessionRuntime);
  const invoke = new Function('runtimes', 'runtime', 'readFile', 'localSessionSources', js(`
    const { runtimeBinding } = runtime;
    const text = value => value, transition = false;
    const join = () => 'manifest.json', runtimeRoot = '', statusBuild = value => value;
    const sessionSummary = result => ({ result }), clmSnapshot = result => result;
    return async args => { switch (${JSON.stringify(method)}) { ${code} } };
  `))(runtimes, runtime, () => { readingManifest.resolve(); return manifest.promise; },
    () => { readingFolders.resolve(); return folders.promise; });
  return { invoke, calls, worker, response, manifest, readingManifest, folders, readingFolders,
    restart: () => { worker.rpc = { request: () => assert.fail('read must not be replayed') }; } };
}

for (const [method, command] of [['summary', 'get_desktop_summary'], ['clm', 'get_desktop_clm']] as const) {
  test(`${method} does not return a snapshot from a replaced transport with the same session ID`, async () => {
    const f = readFixture(method);
    const read = f.invoke(['runtime']);
    f.restart();
    f.response.resolve({ value: 'old' });
    f.manifest.resolve('{}');
    await assert.rejects(read, /Session changed/);
    assert.deepEqual(f.calls, [command]);
  });

  test(`${method} still returns a snapshot from the current transport`, async () => {
    const f = readFixture(method);
    const read = f.invoke(['runtime']);
    f.response.resolve({ value: 'current' });
    f.manifest.resolve('{"runtimeVersion":"fixture"}');
    f.folders.resolve(['source-folder']);
    assert.deepEqual(await read, method === 'summary'
      ? { result: { value: 'current' }, status: { runtimeVersion: 'fixture', sourceFolders: ['source-folder'] } } : { value: 'current' });
    assert.deepEqual(f.calls, [command]);
  });

  test(`${method} cannot return after a startup epoch changes on the same transport`, async () => {
    const f = readFixture(method);
    const read = f.invoke(['runtime']);
    f.worker.startup = { startupEpoch: 'second' };
    f.response.resolve({ value: 'old' });
    f.manifest.resolve('{}');
    await assert.rejects(read, /Session changed/);
    assert.deepEqual(f.calls, [command]);
  });
}

test('summary also checks its transport after manifest I/O', async () => {
  const f = readFixture('summary');
  const read = f.invoke(['runtime']);
  f.response.resolve({ value: 'old' });
  await f.readingManifest.promise;
  f.restart();
  f.manifest.resolve('{}');
  await assert.rejects(read, /Session changed/);
});

test('summary also checks its startup epoch after project source folder I/O', async () => {
  const f = readFixture('summary');
  const read = f.invoke(['runtime']);
  f.response.resolve({ value: 'old' });
  f.manifest.resolve('{}');
  await f.readingFolders.promise;
  f.worker.startup = { startupEpoch: 'second' };
  f.folders.resolve(['stale-folder']);
  await assert.rejects(read, /Session changed/);
});

function restartFixture({ remoteAttached = false, backgroundCommands = 0 } = {}) {
  type Task = { path: string; project: string };
  const validations = Array.from({ length: 2 }, () => ({
    started: deferred<void>(), result: deferred<Task | Error>(),
  }));
  const confirmation = deferred<{ response: number }>(), waitingForConfirmation = deferred<void>();
  const remoteReady = deferred<void>(), waitingForRemote = deferred<void>();
  const calls: string[] = [], restored: Array<runtime.RuntimeBinding | undefined> = [];
  const completed: Array<{ binding: runtime.RuntimeBinding; announce: boolean }> = [];
  const connectArgs: unknown[][] = [];
  const worker = { id: 'runtime', cwd: 'task-worktree', rpc: {}, remoteAttached, revision: 1,
    status: 'connected', pendingUI: new Map(), busy: false, operations: 0, submissions: 0,
    state: { sessionId: 'same-session', sessionFile: 'history.jsonl' }, startup: { startupEpoch: 'first' } };
  const opened = { state: { sessionId: worker.state.sessionId } };
  const fixtureWorker = worker as unknown as runtime.SessionRuntime;
  const original = runtime.runtimeBinding(fixtureWorker);
  let verification = 0;
  const runtimes = Object.assign(new runtime.SessionRuntimes(() => {}), {
    assertIdle: async (owner: runtime.SessionRuntime) => {
      assert.equal(owner, worker);
      calls.push('assertIdle');
      if (backgroundCommands) throw new runtime.BackgroundCommandsRunningError(backgroundCommands);
    },
    assertConfirmedRestartIdle: async (approval: runtime.RuntimeRestartApproval, previewRemotePause: boolean) => {
      calls.push('assertConfirmedRestartIdle');
      assert.deepEqual(approval, { ...original, revision: worker.revision, count: backgroundCommands });
      assert.equal(previewRemotePause, remoteAttached);
    },
    assertUpdateRestorable: () => { calls.push('assertUpdateRestorable'); },
    remove: async () => { calls.push('remove'); },
    refresh: async (owner: runtime.SessionRuntime, _node: string, _entry: string, _env: unknown,
      options: { deferHookOpen: boolean; manualRestart: { validate(): void } }) => {
      assert.equal(owner, worker);
      assert.equal(options.deferHookOpen, true);
      options.manualRestart.validate();
      calls.push('refresh');
      worker.rpc = {};
      worker.startup = { startupEpoch: 'replacement' };
      return runtime.runtimeBinding(owner);
    },
    finishRuntimeReplacement: (binding: runtime.RuntimeBinding, announce: boolean) => {
      calls.push('finishRuntimeReplacement');
      completed.push({ binding, announce });
    },
  });
  runtimes.activeId = worker.id;
  runtimes.workers.set(worker.id, fixtureWorker);
  const fixtures = {
    verifyTaskSession: async (...args: unknown[]) => {
      calls.push('verifyTaskSession');
      assert.deepEqual(args, ['same-session', 'task-worktree', true]);
      const validation = validations[verification++];
      assert.ok(validation, 'Unexpected task workspace validation');
      validation.started.resolve();
      const result = await validation.result.promise;
      if (result instanceof Error) throw result;
      return result;
    },
    connect: (...args: unknown[]) => { calls.push('connect'); connectArgs.push(args); return opened; },
    snapshot: () => opened,
    dialog: { showMessageBox: () => {
      calls.push('confirm');
      waitingForConfirmation.resolve();
      return confirmation.promise;
    } },
    remote: {
      maintenanceBlocker: () => false,
      pauseForMaintenance: (owner: runtime.SessionRuntime) => {
        assert.equal(owner, worker);
        calls.push('pauseForMaintenance');
        worker.remoteAttached = false;
        waitingForRemote.resolve();
        return { ready: remoteReady.promise, finish: async (replacement?: runtime.RuntimeBinding) => {
          calls.push('finishRemote');
          restored.push(replacement);
          worker.remoteAttached = Boolean(replacement);
          return Boolean(replacement);
        } };
      },
    },
  };
  const handler = new Function('runtimes', 'runtime', 'fixtures', js(`
    const { runtimeBinding, BackgroundCommandsRunningError, BackgroundCommandStateError } = runtime;
    const { verifyTaskSession, connect, remote, snapshot, dialog } = fixtures;
    const quitting = false, quitPending = false, updateInstalling = false, undoBusy = false, deletingArchived = false;
    const miniNavigation = { busy: false };
    const window = { webContents: { id: 1 }, isDestroyed: () => false };
    const rendererGenerations = new Map([[1, 0]]);
    const presentationRevisions = { main: 0 };
    const nodePath = '', runtimeRoot = '', surface = 'main', preferences = {};
    const externallyOwned = () => false, existsSync = () => true, assertCronOwnerNotOpening = () => {};
    const workspaceDirectory = async cwd => cwd, sessionProject = (_prefs, _id, project) => project;
    const join = () => '', authEnvironment = () => ({});
    let transition = false, settingsMutation = false, restartPending = false;
    return {
      invoke: async (args = ['runtime']) => { switch ('restart') { ${mainCase('restart')} } },
      startWriter: () => { settingsMutation = true; },
      reloadRenderer: () => { rendererGenerations.set(1, 1); },
      changePresentation: () => { presentationRevisions.main++; },
    };
  `))(runtimes, runtime, fixtures);
  return { ...handler, validations, waitingForConfirmation, confirmation, remoteReady, waitingForRemote,
    calls, restored, completed, connectArgs, original, opened,
    validate: (step: number) => validations[step].result.resolve({ path: worker.cwd, project: 'task-project' }),
    replaceTransport: () => { worker.rpc = {}; },
    changeEpoch: () => { worker.startup = { startupEpoch: 'changed' }; },
    changeRevision: () => { worker.revision++; },
    binding: () => runtime.runtimeBinding(fixtureWorker),
  };
}

test('restart rejects an expected runtime ID that is no longer selected', async () => {
  const f = restartFixture();
  await assert.rejects(f.invoke(['previous-runtime']), /capability:restart-state-changed/);
  assert.deepEqual(f.calls, []);
});

test('restart does not stop the task when a settings writer starts during workspace validation', async () => {
  const f = restartFixture();
  const request = f.invoke();
  await f.validations[0].started.promise;
  f.startWriter();
  f.validate(0);
  await assert.rejects(request, /Session operation in progress/);
  assert.deepEqual(f.calls, ['verifyTaskSession']);
});

for (const [change, mutate] of [['transport', 'replaceTransport'], ['startup epoch', 'changeEpoch']] as const) {
  test(`restart cannot act on a changed ${change} after workspace validation`, async () => {
    const f = restartFixture({ remoteAttached: true });
    const request = f.invoke();
    await f.validations[0].started.promise;
    f[mutate]();
    f.validate(0);
    await assert.rejects(request, /capability:restart-state-changed/);
    assert.deepEqual(f.calls, ['verifyTaskSession']);
  });
}

test('restart leaves the task running when the final workspace validation fails', async () => {
  const f = restartFixture();
  const request = f.invoke();
  f.validate(0);
  await f.validations[1].started.promise;
  f.validations[1].result.resolve(new Error('Task worktree changed'));
  await assert.rejects(request, /Task worktree changed/);
  assert.deepEqual(f.calls, ['verifyTaskSession', 'assertIdle', 'verifyTaskSession']);
});

test('restart does not refresh or restore Remote onto a replacement transport during handoff', async () => {
  const f = restartFixture({ remoteAttached: true });
  const request = f.invoke();
  f.validate(0);
  f.validate(1);
  await f.waitingForRemote.promise;
  f.replaceTransport();
  f.remoteReady.resolve();
  await assert.rejects(request, /capability:restart-state-changed/);
  assert.deepEqual(f.calls, ['verifyTaskSession', 'assertIdle', 'verifyTaskSession', 'assertIdle', 'assertUpdateRestorable',
    'pauseForMaintenance', 'finishRemote']);
  assert.deepEqual(f.restored, [undefined]);
  assert.deepEqual(f.completed, []);
});

test('restart resumes Remote on the verified refreshed binding before announcing Hooks', async () => {
  const f = restartFixture({ remoteAttached: true });
  const request = f.invoke();
  f.validate(0);
  f.validate(1);
  await f.waitingForRemote.promise;
  f.remoteReady.resolve();
  assert.deepEqual(await request, f.opened);
  const replacement = f.binding();
  assert.notEqual(replacement.rpc, f.original.rpc);
  assert.equal(replacement.sessionId, f.original.sessionId);
  const resumed = f.restored[0];
  assert.ok(resumed && runtime.sameRuntimeBinding(resumed, replacement));
  assert.deepEqual(f.completed, [{ binding: replacement, announce: true }]);
  assert.deepEqual(f.calls.slice(-4), ['assertUpdateRestorable', 'refresh', 'finishRemote', 'finishRuntimeReplacement']);
});

test('restart reopens the validated task with its saved session identity', async () => {
  const f = restartFixture();
  const request = f.invoke();
  await f.validations[0].started.promise;
  await assert.rejects(f.invoke(), /Session operation in progress/);
  f.validate(0);
  f.validate(1);
  assert.deepEqual(await request, f.opened);
  assert.deepEqual(f.connectArgs, [['task-worktree', 'history.jsonl', false, false, 'main', 'same-session', 'task-project']]);
  assert.deepEqual(f.calls, ['verifyTaskSession', 'assertIdle', 'verifyTaskSession', 'assertIdle', 'remove', 'connect']);
});

for (const [change, mutate] of [
  ['renderer generation', 'reloadRenderer'], ['conversation presentation', 'changePresentation'], ['runtime revision', 'changeRevision'],
] as const) {
  test(`restart cannot use background-command consent after the ${change} changes`, async () => {
    const f = restartFixture({ backgroundCommands: 1 });
    const request = f.invoke();
    f.validate(0);
    await f.waitingForConfirmation.promise;
    f[mutate]();
    f.confirmation.resolve({ response: 1 });
    await assert.rejects(request, /capability:restart-state-changed/);
    assert.deepEqual(f.calls, ['verifyTaskSession', 'assertIdle', 'assertUpdateRestorable', 'confirm']);
  });
}

test('restart rechecks confirmed background commands before stopping the saved session', async () => {
  const f = restartFixture({ backgroundCommands: 1 });
  const request = f.invoke();
  f.validate(0);
  f.validate(1);
  await f.waitingForConfirmation.promise;
  f.confirmation.resolve({ response: 1 });
  assert.deepEqual(await request, f.opened);
  assert.deepEqual(f.calls, ['verifyTaskSession', 'assertIdle', 'assertUpdateRestorable', 'confirm', 'verifyTaskSession',
    'assertConfirmedRestartIdle', 'assertUpdateRestorable', 'remove', 'connect']);
});

function browserFixture(signedIn = false) {
  const proxyStart = deferred<string>(), proxyReady = deferred<void>();
  const requestedProxy = deferred<void>();
  let allowed = true, created = 0, navigated = 0, started = 0, revealed = 0;
  const profile = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
    webRequest: { onBeforeRequest() {} },
    setProxy: () => { requestedProxy.resolve(); return proxyReady.promise; },
  });
  class View {
    webContents = Object.assign(new EventEmitter(), {
      session: profile,
      setWindowOpenHandler() {}, setWebRTCIPHandlingPolicy() {}, close() {},
      isDestroyed: () => false, getURL: () => 'https://fixture.example/',
    });
    constructor() { created++; }
    setVisible() {}
  }
  class Preview {
    readonly finished = Promise.resolve();
    private closed = false;
    constructor(_contents: unknown, _scope: unknown, private onClose: () => void) {}
    async start() {
      if (this.closed) throw new Error('Preview permission ended');
      started++;
    }
    close() { this.closed = true; this.onClose(); }
  }
  const code = find(browser, (node): node is ts.ClassDeclaration => ts.isClassDeclaration(node) && node.name?.text === 'BrowserTabs');
  const BrowserTabs = new Function('WebContentsView', 'PlaywrightPreview', 'randomUUID', 'browserUrl', 'partitions', 'MAX_BROWSER_TABS',
    js(`${code.replace(/^export /, '')}\nreturn BrowserTabs;`))(View, Preview, randomUUID, browserUrl, { agent: 'agent' }, MAX_BROWSER_TABS);
  const tabs = Object.assign(Object.create(BrowserTabs.prototype), {
    tabs: new Map(), conversations: new Map(), handoffs: new Map(), automation: new Map(), playwrightCleanup: new Set(),
    publicProxy: { start: () => proxyStart.promise }, prepareAgentNetwork: profile.setProxy,
    window: { isDestroyed: () => false, contentView: { addChildView() {}, removeChildView() {} } },
    render() {}, changed() {}, sync() {}, playwrightViewport() {},
    load: async (tab: { navigation: number }) => { tab.navigation++; navigated++; },
  });
  return {
    proxyStart, proxyReady, requestedProxy, revoke: () => { allowed = false; },
    start: () => tabs.startPlaywright('conversation', 'runtime', {
      url: 'https://fixture.example/', scope: { kind: 'public', site: 'fixture.example', signedIn },
    }, undefined, () => { revealed++; return false; }, () => {
      if (!allowed) throw new Error('Conversation ended');
    }),
    state: () => ({ created, navigated, started, revealed, tabs: tabs.tabs.size }),
    stop: () => tabs.stopPlaywright('runtime'),
  };
}

test('a revoked turn cannot create a browser guest after anonymous proxy startup', async () => {
  const f = browserFixture();
  const start = f.start();
  f.revoke();
  f.proxyStart.resolve('http://127.0.0.1:1234');
  f.proxyReady.resolve();
  await assert.rejects(start, /Conversation ended/);
  assert.deepEqual(f.state(), { created: 0, navigated: 0, started: 0, revealed: 0, tabs: 0 });
});

for (const signedIn of [false, true]) {
  test(`a revoked turn cannot navigate after ${signedIn ? 'Agent profile' : 'anonymous proxy'} setup`, async () => {
    const f = browserFixture(signedIn);
    const start = f.start();
    f.proxyStart.resolve('http://127.0.0.1:1234');
    await f.requestedProxy.promise;
    f.revoke();
    f.proxyReady.resolve();
    await assert.rejects(start, /Conversation ended/);
    assert.deepEqual(f.state(), { created: 1, navigated: 0, started: 0, revealed: 0, tabs: 0 });
  });
}

test('a stopped pending preview does not start a deferred navigation', async () => {
  const f = browserFixture();
  const start = f.start();
  f.proxyStart.resolve('http://127.0.0.1:1234');
  await f.requestedProxy.promise;
  f.stop();
  f.proxyReady.resolve();
  await assert.rejects(start, /permission ended/);
  assert.deepEqual(f.state(), { created: 1, navigated: 0, started: 0, revealed: 0, tabs: 0 });
});

test('an authorized preview still navigates and starts testing', async () => {
  const f = browserFixture(true);
  const start = f.start();
  f.proxyReady.resolve();
  await start;
  assert.deepEqual(f.state(), { created: 1, navigated: 1, started: 1, revealed: 1, tabs: 1 });
});
