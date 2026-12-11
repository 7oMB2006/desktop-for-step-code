import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const file = ts.createSourceFile('main.ts', readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
function find(predicate: (node: ts.Node) => boolean): ts.Node {
  let result: ts.Node | undefined;
  const visit = (node: ts.Node) => { if (predicate(node)) result = node; else ts.forEachChild(node, visit); };
  visit(file);
  assert.ok(result);
  return result;
}
const javascript = (source: string) => ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const roleCase = find(node => ts.isCaseClause(node) && ts.isStringLiteral(node.expression)
  && node.expression.text === 'revokePluginSubagentRole') as ts.CaseClause;
const catalogCase = find(node => ts.isCaseClause(node) && ts.isStringLiteral(node.expression)
  && node.expression.text === 'subagentDefinitions') as ts.CaseClause;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}

function fixture() {
  const calls: { worker: string; type: string; args: unknown }[] = [];
  const state = { selected: 'worker-a', draft: false, reading: false, surface: 'main',
    available: true, result: async () => ({ revoked: true }) as unknown };
  const worker = (id: string, sessionId: string) => ({
    id, state: { sessionId }, status: 'connected', mutating: false, stopping: false, operations: 0,
    busy: true, queued: true,
    rpc: { async request(type: string, args: unknown) {
      calls.push({ worker: id, type, args });
      return state.result();
    } },
  });
  const first = worker('worker-a', 'session-a'), second = worker('worker-b', 'session-b');
  const workers = new Map([[first.id, first], [second.id, second]]);
  const runtimes = { workers, require(id: string) {
    const found = workers.get(id);
    if (!found || found.status !== 'connected') throw new Error('Session is not connected');
    return found;
  } };
  const runtimeManifest = { get patches() { return state.available ? ['desktop-plugin-subagent-authority'] : []; } };
  const text = (value: unknown, max: number) => {
    if (typeof value !== 'string' || value.length > max) throw new Error('Invalid text');
    return value;
  };
  const create = new Function('runtimeManifest', 'runtimes', 'text', 'selectedDraft', 'readingSelections',
    'readingOwner', 'selectedRuntime', 'surface', javascript(`return async (...args) => {
      ${roleCase.statements.map(node => node.getText(file)).join('\n')}
    };`));
  const invoke = (...args: unknown[]) => create(runtimeManifest, runtimes, text, () => state.draft,
    { has: () => state.reading }, () => 'reader', () => state.selected, state.surface)(...args) as Promise<void>;
  return { calls, state, first, second, workers, invoke };
}

test('revocation targets only the selected live session, including while it is busy', async () => {
  const f = fixture();
  const pending = deferred<{ revoked: true }>();
  f.state.result = () => pending.promise;
  const action = f.invoke('worker-a', 'session-a', 'plugin:agent-team:review');
  assert.equal(f.first.operations, 1);
  assert.equal(f.second.operations, 0);
  assert.deepEqual(f.calls, [{ worker: 'worker-a', type: 'desktop_plugin_role_revoke',
    args: { roleId: 'plugin:agent-team:review', sessionId: 'session-a' } }]);
  pending.resolve({ revoked: true });
  await action;
  assert.equal(f.first.operations, 0);
  assert.equal(f.first.busy, true);
  assert.equal(f.first.queued, true);
  assert.equal(f.calls.length, 1);
});

test('revocation fails closed for unavailable runtimes and invalid or unrelated targets', async () => {
  for (const change of ['unsupported', 'invalid-role', 'wrong-session', 'wrong-runtime', 'draft', 'reading', 'mini',
    'disconnected', 'mutating', 'stopping'] as const) {
    const f = fixture();
    const args = ['worker-a', 'session-a', 'plugin:agent-team:review'];
    if (change === 'unsupported') f.state.available = false;
    if (change === 'invalid-role') args[2] = 'plugin:agent-team:../review';
    if (change === 'wrong-session') args[1] = 'session-b';
    if (change === 'wrong-runtime') args[0] = 'worker-b';
    if (change === 'draft') f.state.draft = true;
    if (change === 'reading') f.state.reading = true;
    if (change === 'mini') f.state.surface = 'mini';
    if (change === 'disconnected') f.first.status = 'disconnected';
    if (change === 'mutating') f.first.mutating = true;
    if (change === 'stopping') f.first.stopping = true;
    await assert.rejects(f.invoke(...args), change);
    assert.equal(f.calls.length, 0, change);
    assert.equal(f.first.operations, 0, change);
    assert.equal(f.second.operations, 0, change);
  }
});

for (const change of ['session', 'runtime', 'transport', 'selection', 'draft', 'reading', 'disconnect', 'mutating', 'stopping'] as const) {
  test(`late revocation cannot claim success after ${change} changes`, async () => {
    const f = fixture();
    const pending = deferred<{ revoked: true }>();
    f.state.result = () => pending.promise;
    const action = f.invoke('worker-a', 'session-a', 'plugin:agent-team:review');
    if (change === 'session') f.first.state.sessionId = 'session-b';
    if (change === 'runtime') f.workers.set(f.first.id, { ...f.first });
    if (change === 'transport') f.first.rpc = { ...f.first.rpc };
    if (change === 'selection') f.state.selected = 'worker-b';
    if (change === 'draft') f.state.draft = true;
    if (change === 'reading') f.state.reading = true;
    if (change === 'disconnect') f.first.status = 'disconnected';
    if (change === 'mutating') f.first.mutating = true;
    if (change === 'stopping') f.first.stopping = true;
    pending.resolve({ revoked: true });
    await assert.rejects(action, /not confirmed/u);
    assert.equal(f.first.operations, 0);
    assert.equal(f.calls.length, 1);
  });
}

test('revocation requires an explicit runtime receipt and releases its operation on failure', async () => {
  for (const value of [undefined, {}, { revoked: false }, { revoked: 'true' }]) {
    const f = fixture();
    f.state.result = async () => value;
    await assert.rejects(f.invoke('worker-a', 'session-a', 'plugin:agent-team:review'), /not confirmed/u);
    assert.equal(f.first.operations, 0);
  }
  const f = fixture();
  f.state.result = async () => { throw new Error('transport lost'); };
  await assert.rejects(f.invoke('worker-a', 'session-a', 'plugin:agent-team:review'), /transport lost/u);
  assert.equal(f.first.operations, 0);
});

test('plugin role capability is independently negotiated for the catalog', async () => {
  const create = new Function('runtimeManifest', 'admin', javascript(`return async () => {
    ${catalogCase.statements.map(node => node.getText(file)).join('\n')}
  };`));
  for (const [patches, expected] of [
    [[], [false, false, false]],
    [['desktop-custom-subagents'], [true, false, false]],
    [['desktop-custom-subagents', 'desktop-subagent-display-names', 'desktop-plugin-subagent-authority'], [true, true, true]],
  ] as const) {
    let reads = 0;
    const result = await create({ patches }, { async request() { reads++; return ['fixture']; } })();
    assert.deepEqual([result.available, result.nameMappingAvailable, result.pluginAuthorityAvailable], expected);
    assert.deepEqual(result.roles, expected[0] ? ['fixture'] : []);
    assert.equal(reads, expected[0] ? 1 : 0);
  }
});

test('preload forwards the explicit owner and role without widening the bridge', () => {
  const preload = ts.createSourceFile('preload.ts', readFileSync(new URL('../electron/preload.ts', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const bridge = preload.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : [])
    .find(node => node.name.getText(preload) === 'bridge');
  assert.ok(bridge?.initializer && ts.isObjectLiteralExpression(bridge.initializer));
  const property = bridge.initializer.properties.find(node => node.name?.getText(preload) === 'revokePluginSubagentRole');
  assert.ok(property);
  const calls: unknown[][] = [];
  const api = new Function('invoke', javascript(`return { ${property.getText(preload)} };`))((...args: unknown[]) => calls.push(args));
  api.revokePluginSubagentRole('worker-a', 'session-a', 'plugin:agent-team:review');
  assert.deepEqual(calls, [['revokePluginSubagentRole', 'worker-a', 'session-a', 'plugin:agent-team:review']]);
});

test('revocation IPC remains main-only and bypasses pending provider application', async () => {
  const ipcCall = find(node => ts.isCallExpression(node) && node.expression.getText(file) === 'ipcMain.handle'
    && node.arguments[0]?.getText(file) === "'desktop'") as ts.CallExpression;
  const miniMethods = find(node => ts.isVariableDeclaration(node) && node.name.getText(file) === 'miniMethods') as ts.VariableDeclaration;
  const state = { generation: 1, reload: false, applications: 0 };
  const main = { id: 1, mainFrame: {} }, mini = { id: 2, mainFrame: {} }, plugin = { id: 3, mainFrame: {} };
  const calls: unknown[][] = [];
  const create = new Function('window', 'mini', 'plugin', 'state', 'handle', javascript(`
    const pluginWindows = { owner: event => event.sender === plugin ? { ref: 'fixture' } : undefined };
    const pluginWindowMethodAllowed = () => false;
    const miniChat = { owns: event => event.sender === mini && event.senderFrame === mini.mainFrame };
    const miniMethods = ${miniMethods.initializer!.getText(file)};
    const rendererGenerations = { get: () => state.generation };
    const coldNavigations = new Map();
    const diagnoseCapabilityMutation = async (_method, _input, action) => {
      if (state.reload) state.generation++;
      return action(() => {});
    };
    const crashLog = { record: async () => {} };
    const providerApplication = new Promise(() => {});
    const applyProviderSettings = async () => { state.applications++; };
    const invoke = ${ipcCall.arguments[1].getText(file)};
    return (event, ...args) => invoke(event, ...args);
  `));
  const invoke = create({ webContents: main }, mini, plugin, state,
    (...args: unknown[]) => { calls.push(args); return 'done'; });
  const args = ['revokePluginSubagentRole', 'worker-a', 'session-a', 'plugin:agent-team:review'];
  const pending = invoke({ sender: main, senderFrame: main.mainFrame }, ...args);
  const timeout = new Promise(resolve => setTimeout(() => resolve('provider wait'), 1000).unref());
  assert.equal(await Promise.race([pending, timeout]), 'done');
  assert.deepEqual(calls, [['revokePluginSubagentRole', args.slice(1), 'main']]);
  assert.equal(state.applications, 0);
  await assert.rejects(invoke({ sender: mini, senderFrame: mini.mainFrame }, ...args), /Return to the main window/u);
  await assert.rejects(invoke({ sender: plugin, senderFrame: plugin.mainFrame }, ...args), /invalid-input/u);
  await assert.rejects(invoke({ sender: main, senderFrame: {} }, ...args), /Untrusted sender/u);
  state.reload = true;
  await assert.rejects(invoke({ sender: main, senderFrame: main.mainFrame }, ...args), /Window reloaded/u);
  assert.equal(calls.length, 1);
  assert.equal(state.applications, 0);
});
