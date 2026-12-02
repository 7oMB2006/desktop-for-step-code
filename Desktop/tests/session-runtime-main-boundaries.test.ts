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
  const calls: string[] = [];
  const worker = { id: 'runtime', status: 'connected', mutating: false, state: { sessionId: 'same-session' }, startup: { startupEpoch: 'first' },
    rpc: { request: (command: string) => { calls.push(command); return response.promise; } } };
  const runtimes = new runtime.SessionRuntimes(() => {});
  runtimes.workers.set(worker.id, worker as unknown as runtime.SessionRuntime);
  const invoke = new Function('runtimes', 'runtime', 'readFile', js(`
    const { runtimeBinding } = runtime;
    const text = value => value, transition = false;
    const join = () => 'manifest.json', runtimeRoot = '', statusBuild = value => value;
    const sessionSummary = result => ({ result }), clmSnapshot = result => result;
    return async args => { switch (${JSON.stringify(method)}) { ${code} } };
  `))(runtimes, runtime, () => { readingManifest.resolve(); return manifest.promise; });
  return { invoke, calls, worker, response, manifest, readingManifest,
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
    assert.deepEqual(await read, method === 'summary'
      ? { result: { value: 'current' }, status: { runtimeVersion: 'fixture' } } : { value: 'current' });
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

function restartFixture(remoteAttached = false) {
  const task = deferred<{ path: string }>(), checking = deferred<void>();
  const remoteReady = deferred<void>(), waitingForRemote = deferred<void>();
  const calls: string[] = [], restored: unknown[] = [];
  const worker = { id: 'runtime', cwd: 'task-worktree', rpc: {}, remoteAttached,
    state: { sessionId: 'same-session', sessionFile: 'history.jsonl' }, startup: { startupEpoch: 'first' } };
  const runtimes = Object.assign(new runtime.SessionRuntimes(() => {}), {
    assertIdle: async () => { calls.push('assertIdle'); },
    assertUpdateRestorable: () => { calls.push('assertUpdateRestorable'); },
    remove: async () => { calls.push('remove'); },
    refresh: async () => { calls.push('refresh'); },
  });
  runtimes.activeId = worker.id;
  runtimes.workers.set(worker.id, worker as unknown as runtime.SessionRuntime);
  const fixtures = {
    verifyTaskSession: (...args: unknown[]) => {
      assert.deepEqual(args, ['same-session', 'task-worktree', true]);
      checking.resolve();
      return task.promise;
    },
    connect: (...args: unknown[]) => { calls.push('connect'); return args; },
    remote: { pauseForMaintenance: () => {
      calls.push('pauseForMaintenance');
      waitingForRemote.resolve();
      return { ready: remoteReady.promise, finish: async (owner: unknown) => { restored.push(owner); return false; } };
    } },
  };
  const handler = new Function('runtimes', 'runtime', 'fixtures', js(`
    const { runtimeBinding } = runtime;
    const { verifyTaskSession, connect, remote } = fixtures;
    const quitting = false, quitPending = false, updateInstalling = false;
    const nodePath = '', runtimeRoot = '', surface = 'main', preferences = {};
    const externallyOwned = () => false, existsSync = () => true;
    const join = () => '', authEnvironment = () => ({});
    let transition = false, settingsMutation = false;
    return {
      invoke: async () => { switch ('restart') { ${mainCase('restart')} } },
      startWriter: () => { settingsMutation = true; },
    };
  `))(runtimes, runtime, fixtures);
  return { ...handler, checking, remoteReady, waitingForRemote, calls, restored,
    validate: () => task.resolve({ path: worker.cwd }),
    replaceTransport: () => { worker.rpc = {}; },
  };
}

test('restart does not stop the task when a settings writer starts during workspace validation', async () => {
  const f = restartFixture();
  const request = f.invoke();
  await f.checking.promise;
  f.startWriter();
  f.validate();
  await assert.rejects(request, /Workspace operation in progress/);
  assert.deepEqual(f.calls, []);
});

test('restart cannot refresh the replacement transport after workspace validation', async () => {
  const f = restartFixture(true);
  const request = f.invoke();
  await f.checking.promise;
  f.replaceTransport();
  f.validate();
  await assert.rejects(request, /Workspace operation in progress/);
  assert.deepEqual(f.calls, []);
});

test('restart does not refresh or restore Remote onto a replacement transport during handoff', async () => {
  const f = restartFixture(true);
  const request = f.invoke();
  f.validate();
  await f.waitingForRemote.promise;
  f.replaceTransport();
  f.remoteReady.resolve();
  await assert.rejects(request, /Session operation in progress/);
  assert.deepEqual(f.calls, ['assertIdle', 'assertUpdateRestorable', 'pauseForMaintenance']);
  assert.deepEqual(f.restored, [undefined]);
});

test('restart reopens the validated task with its saved session identity', async () => {
  const f = restartFixture();
  const request = f.invoke();
  f.validate();
  assert.deepEqual(await request, ['task-worktree', 'history.jsonl', false, false, 'main', 'same-session']);
  assert.deepEqual(f.calls, ['assertIdle', 'remove', 'connect']);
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
