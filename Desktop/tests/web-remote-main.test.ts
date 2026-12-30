import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { parseWebRemoteAction } from '../src/web-remote';
import { pluginWindowMethodAllowed } from '../electron/plugin-window-policy';
import { hasBackgroundWork } from '../electron/background-work';

const source = ts.createSourceFile('main.ts', readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const javascript = (value: string) => ts.transpileModule(value, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
function find(predicate: (node: ts.Node) => boolean, file = source) {
  let result: ts.Node | undefined;
  const visit = (node: ts.Node) => { if (predicate(node)) result = node; else ts.forEachChild(node, visit); };
  visit(file); assert.ok(result); return result;
}

test('Web stop rechecks live background work, local editors and the current turn at dispatch', async () => {
  const property = find(node => ts.isPropertyAssignment(node) && node.name.getText() === 'controls'
    && node.initializer.getText().includes('desktop_interrupt_turn'));
  const calls: unknown[] = [];
  const worker = { state: { sessionId: 'session' }, cwd: 'project', status: 'connected', backgroundActive: false,
    pendingUI: new Map(), runActive: true, webTurn: 'first', operations: 0,
    rpc: { request: async (...args: unknown[]) => { calls.push(args); return { stopped: true }; } } };
  const controls = new Function('runtimes', 'externallyOwned', 'webAvailable', 'webWorker', 'hasBackgroundWork',
    'webRemoteDecision', `${javascript(`const owner = { ${property.getText()} };`)} return owner.controls;`)(
    { workers: new Map([['session', worker]]), publish() {} }, () => false, () => true, () => worker,
    hasBackgroundWork, () => undefined);
  const snapshot = () => [...controls(() => true)][0];
  const first = snapshot();
  assert.equal(first.stop, 'first');
  worker.backgroundActive = true;
  assert.equal(snapshot().stop, undefined);
  assert.equal(await first.interrupt('first'), false);
  worker.backgroundActive = false;
  worker.pendingUI.set('local', { method: 'editor' });
  assert.equal(snapshot().stop, undefined);
  assert.equal(await first.interrupt('first'), false);
  worker.pendingUI.clear();
  worker.webTurn = 'next';
  assert.equal(await first.interrupt('first'), false);
  assert.equal(await snapshot().interrupt('next'), true);
  assert.deepEqual(calls, [['desktop_interrupt_turn', { sessionId: 'session', turn: 'next' }, 9000]]);
  assert.equal(worker.operations, 0);
});

test('actual Web catalog uses only directory metadata and excludes archived, child, external-owned, native and isolated worktree sessions', () => {
  const sessionsFunction = find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'webSessions');
  const remoteFunction = find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'remoteSessions');
  const nativeAssignments = find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'nativeExtensionSessions');
  const projectsFunction = find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'webProjects');
  const root = resolve('allowed'), child = resolve('allowed', 'child');
  const historical = resolve('unregistered-history');
  const taskWorktree = resolve('local-task-worktree');
  const rows = [
    { id: 'normal', cwd: root, name: 'Named', modified: 'today', firstMessage: 'DO NOT SEND', path: 'secret.jsonl' },
    { id: 'unnamed', cwd: root, firstMessage: 'DO NOT USE AS TITLE' },
    { id: 'child', cwd: root }, { id: 'archived', cwd: root }, { id: 'external-cold', cwd: root },
    { id: 'external-live', cwd: child }, { id: 'external-preparing', cwd: child },
    { id: 'old', cwd: historical, name: 'Old session' },
    { id: 'worktree', cwd: taskWorktree },
    { id: 'native-market', cwd: root }, { id: 'native-developer', cwd: root }, { id: 'native-disabled', cwd: root },
  ];
  const preferences = { archivedSessionIds: ['archived'], workspaces: [root], workspaceNames: {} };
  const runtimes = { workers: new Map(['external-live', 'external-preparing'].map(id =>
    [id, { state: { sessionId: id }, owned: true }])) };
  const externalTasks = { sessionIndexAvailable: true, ownsSession: (id: string) => id === 'external-cold' };
  let nativeIndexAvailable = true;
  const nativeMarket = { list: () => {
    if (!nativeIndexAvailable) throw new Error('Native assignment state is unavailable');
    return [{ enabled: true, sessionId: 'native-market' }, { enabled: false, sessionId: 'native-disabled' }];
  } };
  const functions = [nativeAssignments, sessionsFunction, projectsFunction, remoteFunction].map(node => node.getText(source));
  const f = new Function('cachedSessions', 'preferences', 'runtimes', 'externalTasks', 'externallyOwned', 'isChildSession',
    'pathKey', 'basename', 'isTaskWorktreePath', 'nativeStepMarket', 'nativeStepSession',
    javascript(`${functions.join('\n')}\nreturn { webSessions, webProjects, remoteSessions };`))(
      () => rows, preferences, runtimes, externalTasks, (worker: any) => worker.owned,
      (id: string) => id === 'child', (value: string) => value, () => 'Allowed project', (value: string) => value === taskWorktree,
      nativeMarket, 'native-developer');
  assert.deepEqual(f.webSessions(), [
    { id: 'normal', cwd: root, name: 'Named', modified: 'today' },
    { id: 'unnamed', cwd: root, name: undefined, modified: undefined },
    { id: 'old', cwd: historical, name: 'Old session', modified: undefined },
    { id: 'native-disabled', cwd: root, name: undefined, modified: undefined },
  ]);
  assert.equal(JSON.stringify(f.webSessions()).includes('DO NOT'), false);
  assert.deepEqual(f.webProjects(), [{ workspace: root, name: 'Allowed project', canCreate: true },
    { workspace: historical, name: 'Allowed project' }]);
  assert.doesNotMatch(sessionsFunction.getText(source), /snapshot|messages|firstMessage|prepareRemote|remoteAttached/);
  const visibleInRemote = new Set(f.remoteSessions().map((session: { sessionId: string }) => session.sessionId));
  assert.equal(visibleInRemote.has('native-market'), false);
  assert.equal(visibleInRemote.has('native-developer'), false);
  assert.equal(visibleInRemote.has('native-disabled'), true);
  nativeIndexAvailable = false;
  assert.deepEqual(f.webSessions(), [], 'an unreadable native assignment index must not expose bound sessions');
  assert.deepEqual(f.remoteSessions(), [], 'Remote must also fail closed on an unreadable native assignment index');
  nativeIndexAvailable = true;
  externalTasks.sessionIndexAvailable = false;
  assert.deepEqual(f.webSessions(), [], 'an unreadable ownership index must not expose external sessions');
});

function webSendFixture() {
  const calls: unknown[][] = [];
  const events: unknown[] = [];
  const cwd = resolve('allowed');
  const rpc = { async request(...args: unknown[]) { calls.push(args); } };
  const worker = {
    id: 'worker', cwd, rpc, status: 'connected', permissionPreset: 'ask',
    state: { sessionId: 'session', isStreaming: false, desktopCompletionReview: 1 }, submissions: 0, messages: [],
    launch: { reviewArmed: false, review: undefined as { status: string } | undefined },
  };
  const flags = { available: true, ready: true, hooks: true };
  const runtimes = {
    workers: new Map([[worker.id, worker]]), async assertExecutionReady() {},
    async waitForTools() {}, async remove(removed: typeof worker) { assert.equal(removed, worker); this.workers.delete(removed.id); },
    activityStatus: () => worker.submissions ? 'running' : 'idle', publish() {},
    async assertDesktopHookAdmission(_worker: unknown, origin: string) {
      assert.equal(origin, 'remote');
      if (!flags.hooks) throw new Error('hooks:unavailable');
    },
  };
  const extract = (name: string) => {
    const property = find(node => ts.isPropertyAssignment(node) && node.name.getText(source) === name) as ts.PropertyAssignment;
    return property.initializer.getText(source);
  };
  const definitions = ['webWorker', 'webCanSend'].map(name => `const ${find(node => ts.isVariableDeclaration(node)
    && node.name.getText(source) === name).getText(source)};`);
  definitions.push(find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'dispatchWebText').getText(source));
  const f = new Function('runtimes', 'webAvailable', 'webEnvironmentReady', 'webSessions', 'pathKey', 'externallyOwned', 'pendingMessages',
    'withRemotePreparation', 'prepareRemoteWorker', 'emit',
    javascript(`${definitions.join('\n')}\nreturn { send: ${extract('sendText')}, create: ${extract('createText')} };`))(
    runtimes, () => flags.available, () => flags.ready, () => [{ id: 'session', cwd }], (value: string) => value, () => false, { drain() {} },
    async (source: string, work: () => Promise<void>) => { assert.equal(source, 'web-session'); await work(); },
    async (id: unknown, workspace: string) => { assert.equal(id, undefined); assert.equal(workspace, cwd); return worker; },
    (event: unknown) => events.push(event));
  return { ...f, calls, cwd, worker, runtimes, flags, events };
}

test('actual Web send rechecks the target and Ask policy after async preparation and never queues remote input', async () => {
  const { send, calls, cwd, worker, flags } = webSendFixture();
  assert.equal(await send('wrong', cwd, 'ordinary prose', async () => {}, () => {}), 'not-ready');
  assert.equal(await send('session', cwd, 'ordinary prose',
    async () => { worker.permissionPreset = 'full-access'; }, () => {}), 'not-ready');
  worker.permissionPreset = 'ask';
  assert.equal(await send('session', cwd, 'ordinary prose',
    async () => {}, () => { throw new Error('revoked'); }), 'not-ready');
  worker.launch.reviewArmed = true;
  assert.equal(await send('session', cwd, 'ordinary prose', async () => {}, () => {}), 'not-ready');
  worker.launch.reviewArmed = false;
  worker.launch.review = { status: 'reviewing' };
  assert.equal(await send('session', cwd, 'ordinary prose', async () => {}, () => {}), 'not-ready');
  worker.launch.review = undefined;
  flags.hooks = false;
  assert.equal(await send('session', cwd, 'ordinary prose', async () => {}, () => {}), 'not-ready');
  flags.hooks = true;
  assert.deepEqual(calls, []);
  assert.equal(await send('session', cwd, 'ordinary prose', async () => {}, () => {}), 'accepted',
    'support for completion review is not an armed review');
  assert.deepEqual(calls, [['prompt', { message: 'ordinary prose', desktopHookOrigin: 'remote' }, 30000]]);
  assert.equal(worker.submissions, 0);
});

test('actual Web first send checks authority again after worker startup and discards an unused worker', async () => {
  const revoked = webSendFixture();
  let checks = 0;
  assert.deepEqual(await revoked.create(revoked.cwd, 'must not dispatch', async () => {
    if (++checks === 2) throw new Error('revoked while preparing');
  }, () => {}), { status: 'not-ready' });
  assert.equal(checks, 2);
  assert.equal(revoked.runtimes.workers.size, 0);
  assert.deepEqual(revoked.calls, []);
  const accepted = webSendFixture();
  assert.deepEqual(await accepted.create(accepted.cwd, 'first prompt', async () => {}, () => {}),
    { status: 'accepted', session: { id: 'session', cwd: accepted.cwd, name: undefined } });
  assert.deepEqual(accepted.calls, [['prompt', { message: 'first prompt', desktopHookOrigin: 'remote' }, 30000]]);
  assert.deepEqual(accepted.events, [{ type: 'desktop_sessions_changed' }]);
});

function ipcFixture() {
  const block = find(node => ts.isIfStatement(node) && node.expression.getText(source) === "method === 'webRemoteState' || method === 'webRemoteAction'");
  const calls: string[] = [], flags = { available: true, cancel: true, adminDisconnected: false };
  const lanState = { status: 'listening', networks: [{ id: 'n' }], devices: [{ id: 'd' }], projects: [{ workspace: 'cached' }] };
  const manager = {
    async stop() { calls.push('stop'); return {}; }, revoke() { calls.push('revoke'); return {}; },
    reject() { calls.push('reject'); return {}; }, snapshot() { return { status: 'off' }; },
    async start() { calls.push('start'); return {}; }, async approve() { calls.push('approve'); return {}; },
    armPairing() { calls.push('arm'); return {}; }, setCertificate() { calls.push('set-certificate'); },
    async refresh() { calls.push('refresh'); return lanState; },
  };
  const f = new Function('webRemote', 'webAvailable', 'parseWebRemoteAction', 'dialog', 'readWebRemoteTLSFile', 'listSessions',
    javascript(`const preferences = { language: 'zh' }, window = {};
      return async (method, args, surface = 'main') => { ${block.getText(source)} };`))(
    manager, () => flags.available, parseWebRemoteAction,
    { async showOpenDialog() { calls.push('picker'); return { canceled: flags.cancel, filePaths: [] }; } },
    async () => { throw new Error('PEM must not be read after cancellation'); },
    async () => {
      calls.push('list');
      if (flags.adminDisconnected) throw new Error('Runtime is not connected');
    });
  return { invoke: f, calls, flags, lanState };
}
test('actual Web IPC is main-only; stop and revocation remain available while business operations are blocked', async () => {
  const f = ipcFixture();
  for (const surface of ['mini', 'plugin']) {
    await assert.rejects(f.invoke('webRemoteState', [], surface), /unavailable/);
    await assert.rejects(f.invoke('webRemoteAction', [{ type: 'stop' }], surface), /unavailable/);
  }
  assert.deepEqual(f.calls, []);
  f.flags.available = false;
  await assert.rejects(f.invoke('webRemoteAction', [{ type: 'start', networkId: 'n', networkSignature: 'reviewed-network' }]), /busy/);
  await assert.rejects(f.invoke('webRemoteAction', [{ type: 'armPairing' }]), /busy/);
  for (const action of [{ type: 'stop' }, { type: 'revoke', deviceId: 'd' }, { type: 'reject', candidateId: 'c' }])
    await f.invoke('webRemoteAction', [action]);
  assert.deepEqual(f.calls, ['stop', 'revoke', 'reject']);
  for (const method of ['webRemoteState', 'webRemoteAction']) assert.equal(pluginWindowMethodAllowed(method, [], 'test'), false);
});
test('actual LAN status still refreshes when the admin session catalog is disconnected', async () => {
  const f = ipcFixture();
  f.flags.adminDisconnected = true;
  assert.deepEqual(await f.invoke('webRemoteState', []), f.lanState);
  assert.deepEqual(f.calls, ['list', 'refresh']);
});
test('actual LAN status skips the session scan while the desktop is busy', async () => {
  const f = ipcFixture();
  f.flags.available = false;
  assert.deepEqual(await f.invoke('webRemoteState', []), f.lanState);
  assert.deepEqual(f.calls, ['refresh']);
});
test('actual PEM picker cancellation retains the certificate and does not enable a listener', async () => {
  const f = ipcFixture();
  await f.invoke('webRemoteAction', [{ type: 'chooseCertificate' }]);
  assert.deepEqual(f.calls, ['picker']);
});
test('main preload methods and shutdown use the dedicated Web owner', () => {
  const preload = readFileSync(new URL('../electron/preload.ts', import.meta.url), 'utf8');
  assert.match(preload, /webRemoteState: \(\) => invoke\('webRemoteState'\)/);
  assert.match(preload, /webRemoteAction: action => invoke\('webRemoteAction', action\)/);
  const text = source.getFullText();
  assert.equal(text.match(/await webRemote\.stop\(\)/g)?.length, 2, 'accepted quit and installer cleanup stop Web');
  assert.match(text, /quitting = true; void pluginReloads\.close\(\)\.then\(\(\) => Promise\.all\(\[[^\n]+webRemote\.stop\(\)/, 'startup failure also stops Web');
});

test('Web authorization snapshots are delivered only to the live main window', () => {
  const declaration = find(node => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'webRemote') as ts.VariableDeclaration;
  assert.ok(declaration.initializer && ts.isNewExpression(declaration.initializer));
  const callback = declaration.initializer.arguments![1]!;
  const calls: unknown[] = [], window = { isDestroyed: () => false,
    webContents: { isDestroyed: () => false, send: (...args: unknown[]) => calls.push(args) } };
  const notify = new Function('window', javascript(`return (${callback.getText(source)});`))(window);
  notify({ pairing: { code: '123456' } });
  assert.deepEqual(calls, [['runtime-event', { type: 'desktop_web_remote', state: { pairing: { code: '123456' } } }]]);
  assert.doesNotMatch(callback.getText(source), /\bemit\(|miniChat|pluginHosts/);
  window.isDestroyed = () => true;
  notify({ pairing: { code: '654321' } });
  assert.equal(calls.length, 1);
});

test('Public network confirmation is host-owned, cancel-first and never changes system network settings', async () => {
  const declaration = find(node => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'webRemote') as ts.VariableDeclaration;
  const initializer = declaration.initializer as ts.NewExpression;
  const host = initializer.arguments![0] as ts.ObjectLiteralExpression;
  const property = host.properties.find(node => node.name?.getText(source) === 'confirmPublicNetwork') as ts.PropertyAssignment;
  assert.ok(property && ts.isArrowFunction(property.initializer));
  const calls: any[] = [], flags = { response: 0, destroyed: false };
  const confirm = new Function('window', 'preferences', 'dialog',
    javascript(`return (${property.initializer.getText(source)});`))(
    { isDestroyed: () => flags.destroyed }, Object.freeze({ language: 'zh' }),
    { async showMessageBox(owner: unknown, options: unknown) { calls.push({ owner, options }); return { response: flags.response }; } });
  const network = { profileName: 'Trusted home', name: 'Wi-Fi', address: '192.168.50.2', prefixLength: 24 };
  assert.equal(await confirm(network), false);
  assert.equal(calls[0].options.type, 'warning');
  assert.equal(calls[0].options.defaultId, 0);
  assert.equal(calls[0].options.cancelId, 0);
  assert.deepEqual(calls[0].options.buttons, ['取消', '仅本次启用']);
  assert.match(calls[0].options.detail, /Trusted home.*Wi-Fi/);
  assert.match(calls[0].options.detail, /192\.168\.50\.2\/24/);
  flags.response = 1;
  assert.equal(await confirm(network), true);
  flags.destroyed = true;
  assert.equal(await confirm(network), false);
  assert.equal(calls.length, 2);
  assert.doesNotMatch(property.getText(source), /execFile|Set-Net|New-Net|netsh/);
  const writes: ts.BinaryExpression[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
      && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      && /^preferences(?:\.|\[)/.test(node.left.getText(source))) writes.push(node);
    ts.forEachChild(node, visit);
  };
  visit(property);
  assert.equal(writes.length, 0, 'network confirmation must not persist an approval in preferences');
});

test('outer trusted IPC bypasses provider waits for LAN status and safety actions', async () => {
  const callback = find(node => ts.isArrowFunction(node) && node.parameters[0]?.name.getText(source) === 'markCapabilityPhase') as ts.ArrowFunction;
  assert.ok(ts.isBlock(callback.body));
  const safety = callback.body.statements.findIndex(statement => statement.getText(source).includes("method === 'webRemoteAction'"));
  const waiting = callback.body.statements.findIndex(statement => statement.getText(source).includes('if (providerApplication)'));
  assert.ok(safety >= 0 && safety < waiting);
  const prefix = callback.body.statements.slice(0, waiting).map(statement => statement.getText(source)).join('\n');
  const calls: string[] = [];
  const invoke = new Function('parseWebRemoteAction', 'handle', javascript(`return async (method, args, surface = 'main') => { ${prefix} };`))(
    parseWebRemoteAction, async (method: string, args: any[]) => { calls.push(method === 'webRemoteAction' ? args[0].type : method); });
  await invoke('webRemoteState', []);
  for (const action of [{ type: 'stop' }, { type: 'revoke', deviceId: 'd' }, { type: 'reject', candidateId: 'c' }])
    await invoke('webRemoteAction', [action]);
  assert.deepEqual(calls, ['webRemoteState', 'stop', 'revoke', 'reject']);
  const classification = find(node => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'capabilityRead');
  assert.match(classification.getText(source), /'webRemoteAction'/);
});

test('actual admin keeps one physical scan until both native and imported trees settle, even after a partial failure', async () => {
  const admin = ts.createSourceFile('admin.mjs', readFileSync(new URL('../electron/admin.mjs', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const fn = find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'listDesktopSessions', admin);
  let reads = 0, rejectFirst!: (reason: Error) => void, releaseSecond!: () => void;
  const first = new Promise((_resolve, reject) => { rejectFirst = reject; });
  const second = new Promise<void>(resolve => { releaseSecond = resolve; });
  const list = new Function('upstream', 'sessions', 'join', javascript(`let sessionListing;
    ${fn.getText(admin)}; return listDesktopSessions;`))(
    { SessionManager: { listAll: async () => {
      reads++; if (reads === 1) return first; if (reads === 2) { await second; return []; }
      return [{ id: String(reads), modified: '2026-11-17', allMessagesText: 'must not export' }];
    } } }, resolve('isolated'), join);
  const a = list(), b = list();
  const results = Promise.allSettled([a, b]);
  assert.equal(a, b);
  assert.equal(reads, 2);
  rejectFirst(new Error('one tree failed'));
  await new Promise(resolve => setImmediate(resolve));
  const retry = list();
  assert.equal(retry, a, 'a failed tree cannot release the other physical scan');
  assert.equal(reads, 2, 'caller timeout/retry does not dispatch more listAll work');
  releaseSecond();
  assert.deepEqual((await results).map(result => result.status), ['rejected', 'rejected']);
  await assert.rejects(retry, /one tree failed/);
  const next = await list();
  assert.equal(reads, 4);
  assert.equal(JSON.stringify(next).includes('allMessagesText'), false);
  assert.match(admin.getFullText(), /case 'sessions': return listDesktopSessions\(\)/);
});
