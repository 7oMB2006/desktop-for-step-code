import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { localScope, PluginPermissions, type PermissionScope } from '../electron/plugin-permissions';
import { verifiedPermissionUpdate } from '../electron/plugin-permission-update';
import { gitBytes } from '../electron/git-workbench-repo';
import { digest, packageFingerprint } from '../electron/plugin-files.mjs';
import { PluginFrontendBroker } from '../electron/plugin-frontend-broker';
import { permissionPanel } from '../electron/plugin-permission-panel';
import type { PluginPackage } from '../src/capabilities';

const scope: PermissionScope = { pluginId: 'audio', instance: 'installed', fingerprint: 'package-a',
  caller: 'frontend', capability: 'model.tts', model: 'tts', workspace: 'project-a',
  accountId: 'account-a', channel: 'plan', region: 'cn', entry: 'webui' };
const valid = () => true;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}
async function fixture(t: test.TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-permission-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  let day = 1;
  const open = async () => {
    const policies = new PluginPermissions(root, () => new Date(Date.UTC(2026, 11, day)));
    await policies.load();
    return policies;
  };
  return { root, open, policies: await open(), nextDay: () => day++ };
}

test('local channels require bilateral permission, isolate owners and retire peer addresses', async t => {
  const { policies } = await fixture(t);
  const broker = new PluginFrontendBroker(async () => 'once', () => ({ description: '', invoke: async () => true }), policies);
  async function joinPeer(instance = 'a', fingerprint = '1', pluginId = 'widget') {
    const id = randomUUID(), events: unknown[] = [], request = randomUUID();
    broker.bind(id, { instance, fingerprint, pluginId, viewId: id, entry: 'static:widget', label: 'Widget',
      current: valid, surface: 'window', emit: e => events.push(e), declaration: { version: 1, permissions: ['frontend.channel'] } });
    assert.deepEqual(broker.post(id, { to: id, text: 'hello' }), { ok: false, error: 'DENIED' });
    const result = await broker.invoke(id, { version: 1, id: request, permission: 'frontend.channel', input: {} });
    assert.ok(result.ok);
    const { self, peers } = result.value as { self: { id: string }; peers: unknown[] };
    return { id, events, request, self, peers };
  }
  const first = await joinPeer(), second = await joinPeer();
  assert.deepEqual(second.peers, [first.self]);
  for (const other of [await joinPeer('b'), await joinPeer('a', '2'), await joinPeer('a', '1', 'other')]) {
    assert.deepEqual(other.peers, []);
    assert.deepEqual(broker.post(other.id, { to: first.self.id, text: 'hello' }), { ok: false, error: 'UNAVAILABLE' });
  }
  assert.equal(broker.post(first.id, { to: second.self.id, text: 'x'.repeat(4097) }).ok, false);
  broker.cancel(first.id, first.request);
  assert.deepEqual(second.events.at(-1), { id: second.request, status: 'left', peer: first.self });
  assert.deepEqual(broker.post(second.id, { to: first.self.id, text: 'hello' }), { ok: false, error: 'UNAVAILABLE' });
});

test('follow permission survives policy reload but not fingerprint change or revocation', async t => {
  const { policies, open } = await fixture(t);
  const local = localScope(scope, 'static:monitor', 'agent.follow');
  await policies.change(local, 'allow');
  const restored = await open();
  assert.equal(restored.decision(local), 'allow');
  assert.equal(restored.decision({ ...local, fingerprint: 'new' }), undefined);
  assert.equal(restored.decision({ ...local, capability: 'agent.sessions' }), undefined);
  const events: unknown[] = [], id = randomUUID();
  let connected = false;
  const broker = new PluginFrontendBroker(async () => 'cancel', () => ({ description: '', invoke: async () => true }), restored);
  broker.bind(id, { ...local, viewId: id, label: 'Monitor', surface: 'floating', current: valid, emit: e => events.push(e),
    declaration: { version: 1, permissions: ['agent.follow', 'agent.sessions'] }, snapshot: () => ({ connected, state: 'idle' }) });
  const invoke = (permission: string) => broker.invoke(id, { version: 1, id: randomUUID(), permission, input: {} });
  assert.deepEqual(await invoke('agent.sessions'), { ok: false, error: 'DENIED' });
  assert.ok((await invoke('agent.follow')).ok);
  connected = true;
  broker.refreshActivity();
  broker.refreshActivity();
  assert.equal(events.filter(e => (e as { status: string }).status === 'snapshot').length, 1);
  const revoke = restored.change(local, undefined);
  connected = false;
  broker.refreshActivity();
  assert.equal(events.filter(e => (e as { status: string }).status === 'snapshot').length, 1);
  await revoke;
  assert.equal((await open()).decision(local), undefined);
});

test('revoke closes access synchronously even before the persistent write finishes', async t => {
  const { policies, open } = await fixture(t);
  await policies.change(scope, 'allow');
  const reset = policies.change(scope, 'ask');
  assert.equal(policies.decision(scope), 'deny');
  await reset;
  assert.equal(policies.decision(scope), 'ask');
  await policies.change(scope, 'allow');
  const done = policies.revoke(scope.pluginId);
  assert.equal(policies.decision(scope), 'deny');
  await done;
  assert.equal((await open()).decision(scope), undefined);
});

test('persistent decisions are exact; session, installation, caller and fingerprint cannot leak', async t => {
  const { policies, open } = await fixture(t);
  await policies.change(scope, 'allow');
  const other = { ...scope, caller: 'background' as const };
  await policies.change(other, 'session');
  assert.equal(policies.decision(other), 'session');
  const restarted = await open();
  assert.equal(restarted.decision(scope), 'allow');
  for (const field of Object.keys(scope)) {
    const changed = { ...scope, [field]: field === 'caller' ? 'agent' : 'different' };
    assert.ok([undefined, 'deny'].includes(restarted.decision(changed)));
  }
  assert.equal(restarted.decision(other), undefined);
  await restarted.change(other, 'deny');
  assert.equal((await open()).decision(other), 'deny');
  await restarted.revoke(scope.pluginId);
  assert.equal((await open()).decision(scope), undefined);
  await assert.rejects(restarted.change({ ...scope, capability: 'model.secret' }, 'allow'));
});

test('only matching declared routes in a locked community update are eligible', async t => {
  const { root } = await fixture(t);
  const market = join(root, 'market');
  const installed = join(root, 'installed'), candidate = join(market, 'plugins', 'audio');
  const descriptor = { id: 'audio', name: 'audio', source: 'recorded-source', marketplace: 'dfsc-community', provenance: 'recorded' };
  const make = async (dir: string, version: string, permissions: string[]) => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'step.plugin.json'), JSON.stringify({ id: 'audio', version }));
    await writeFile(join(dir, 'dfsc.plugin.json'), JSON.stringify({ schemaVersion: 1, frontends: [{
      id: 'monitor', title: 'Monitor', entry: 'frontend/index.html', surfaces: ['window'],
      host: { version: 1, permissions: dir === installed ? ['agent.follow'] : ['agent.follow', 'agent.sessions', 'frontend.channel'] },
    }], webui: {
      port: 3200, guide: 'README.md', auth: 'local-ticket-v1', managedEntry: 'dist/web.mjs', host: { version: 1, permissions },
    } }));
    await writeFile(join(dir, 'README.md'), 'Reviewed guide');
    return { ...descriptor, root: dir, kind: dir === installed ? 'installed' : 'available', fingerprint: await packageFingerprint(dir) };
  };
  const previous = { ...await make(installed, '1.0.0', ['model.tts', 'account.voices']), instance: 'instance' };
  const next = await make(candidate, '1.1.0', ['model.tts', 'model.text', 'agent.frontend']);
  const files: { path: string; sha256: string }[] = [];
  await packageFingerprint(candidate, (path, bytes) => files.push({ path, sha256: digest(bytes) }));
  await writeFile(join(market, 'registry.lock.json'), JSON.stringify({ schemaVersion: 1, plugins: [{ id: 'audio', files }] }));
  const git = (...args: string[]) => gitBytes(market, args, { author: { name: 'Fixture', email: 'fixture@example.invalid' },
    config: [['core.autocrlf', 'false'], ['commit.gpgsign', 'false']] });
  await git('init', '--quiet');
  await git('remote', 'add', 'origin', 'https://github.com/7oMB2006/dfsc-community-plugins.git');
  await git('add', '-f', '.');
  const tree = (await git('write-tree')).toString().trim();
  const commit = (await git('commit-tree', tree, '-m', 'Fixture')).toString().trim();
  await git('update-ref', 'refs/remotes/origin/main', commit);
  const update = await verifiedPermissionUpdate(previous, next);
  assert.deepEqual(update?.added.filter(id => ['agent.follow', 'agent.sessions', 'frontend.channel'].includes(id)),
    ['agent.sessions', 'frontend.channel']);
  assert.deepEqual(update?.routes,
    [{ entry: 'managed:webui', caller: 'frontend', capability: 'model.tts' }]);
  assert.equal(await verifiedPermissionUpdate(previous, { ...next, source: 'different' }), undefined);
  await writeFile(join(candidate, 'README.md'), 'Local edit');
  await assert.rejects(verifiedPermissionUpdate(previous, { ...next, fingerprint: await packageFingerprint(candidate) }), /unverified/);
  await git('remote', 'set-url', 'origin', 'https://example.invalid/dfsc-community-plugins.git');
  assert.equal(await verifiedPermissionUpdate(previous, next), undefined);
});

test('verified updates carry exact persistent grants across restarts, not transient or expanded scopes', async t => {
  const { policies, open } = await fixture(t);
  const a = { ...scope, fingerprint: 'a'.repeat(64) };
  const b = { ...a, fingerprint: 'b'.repeat(64) };
  const c = { ...b, fingerprint: 'c'.repeat(64) };
  const denied = { ...a, workspace: 'project-b' };
  await policies.change(a, 'allow');
  await policies.change(denied, 'deny');
  await policies.change({ ...a, model: 'temporary' }, 'session');
  await policies.change({ ...a, entry: 'removed' }, 'allow');
  await policies.change({ ...a, capability: 'account.voices', model: '' }, 'allow');
  await policies.setLimits(a, { requests: 5 });
  const finish = policies.beginUpdate(a.pluginId, { ...b, previous: a.fingerprint, routes: [a] });
  assert.equal(policies.decision(a), 'deny');
  await finish(true);
  const updated = await open();
  assert.equal(updated.decision(a), undefined);
  assert.equal(updated.decision(b), 'allow');
  assert.equal(updated.decision({ ...b, workspace: denied.workspace }), 'deny');
  assert.equal(updated.decision({ ...b, model: 'temporary' }), undefined);
  assert.equal(updated.decision({ ...b, entry: 'removed' }), undefined);
  assert.equal(updated.decision({ ...b, capability: 'account.voices', model: '' }), undefined);
  assert.equal(updated.usage(b).limits.requests, 5);
  for (const field of Object.keys(b)) {
    const changed = { ...b, [field]: field === 'caller' ? 'agent' : 'different' };
    assert.notEqual(updated.decision(changed), 'allow');
  }
  await updated.beginUpdate(b.pluginId, { ...c, previous: b.fingerprint, routes: [b, { ...b, entry: 'removed' }] })(true);
  const latest = await open();
  assert.equal(latest.decision(c), 'allow');
  assert.equal(latest.decision({ ...c, entry: 'removed' }), undefined);
  await latest.change(c, undefined);
  assert.equal((await open()).decision(c), undefined);
  await latest.change(c, 'allow');
  await latest.revoke(c.pluginId, c);
  assert.equal((await open()).decision(c), undefined);
});

test('failed replacement retains old decisions; unverified replacement and revoke cannot resurrect grants', async t => {
  const { policies, open } = await fixture(t);
  const a = { ...scope, fingerprint: 'a'.repeat(64) };
  const b = { ...a, fingerprint: 'b'.repeat(64) };
  await policies.change(a, 'allow');
  await policies.beginUpdate(a.pluginId)(false);
  assert.equal(policies.decision(a), 'allow');
  const finish = policies.beginUpdate(a.pluginId, { ...b, previous: a.fingerprint, routes: [a] });
  await policies.revoke(a.pluginId);
  await finish(true);
  assert.equal((await open()).decision(b), undefined);
  await policies.change(b, 'allow');
  await policies.beginUpdate(b.pluginId)(true);
  assert.equal((await open()).decision(b), undefined);
});

test('Catalyst standard ASR is manageable only for its bound MCP consumer', async t => {
  const { policies } = await fixture(t);
  const account = { id: scope.accountId, channel: 'plan' as const, region: 'cn' as const };
  const pkg: PluginPackage = { ref: 'fixture', provenance: 'recorded', documentation: {}, tutorials: [], links: [],
    frontends: [{ id: 'webui', title: 'Static', entry: 'index.html', surfaces: ['sidebar'],
      host: { version: 1, permissions: ['model.asr'] } }], warnings: [] };
  const model = 'stepaudio-3-asr';
  const request = (pluginId: string, input: Parameters<typeof permissionPanel>[0]) =>
    permissionPanel(input, { ...scope, pluginId }, pkg, {
      account, configurationCurrent: true, mode: 'follow', consumer: 'video', models: { 'model.asr': model },
    } as Parameters<typeof permissionPanel>[3], policies, {
      account, workspace: scope.workspace, agentWorkspace: scope.workspace, shared: true, current: valid,
      clear: async () => {}, clearBackground: async () => {}, invalidate() {},
    });
  const read = { ref: 'fixture', action: 'read' as const };
  assert.equal((await request('other', read)).rows.some(r => r.model === model), false);
  const panel = await request('catalyst', read);
  const rows = panel.rows.filter(r => r.model === model);
  assert.deepEqual(rows.map(r => [r.entry, r.caller]), [['mcp:video', 'agent'], ['mcp:video', 'background']]);
  const changed = await request('catalyst', { ...read, action: 'change', id: rows[0].id, revision: panel.revision, decision: 'deny' });
  assert.equal(changed.rows.find(r => r.id === rows[0].id)?.decision, 'deny');
});

test('frontend audio is released for the ending agent request, revoked capability or closed page', async t => {
  const { policies } = await fixture(t);
  const released: string[] = [];
  const broker = new PluginFrontendBroker(async () => 'allow', (binding, req, agent) => {
    const owner = `${binding.viewId}:${agent ?? 'page'}`;
    return { description: 'audio', target: { model: 'stepaudio-3-realtime', reservation: {} },
      audio: { owner, release: () => released.push(owner) }, invoke: async () => owner };
  }, policies);
  for (const id of ['a', 'b']) broker.bind(id, { ...scope, label: 'Audio', viewId: id, readScope: scope,
    declaration: { version: 1, permissions: ['model.realtime', 'agent.frontend'] }, current: valid, emit() {} });
  const invoke = (id: string) => broker.invoke(id, { version: 1, permission: 'model.realtime', input: {}, id: randomUUID() });
  assert.deepEqual(await invoke('a'), { ok: true, value: 'a:page' });
  assert.deepEqual(await invoke('b'), { ok: true, value: 'b:page' });
  const id = randomUUID();
  const pending = broker.present('a', { id, status: 'request', fields: {} }, new AbortController().signal);
  assert.deepEqual(await invoke('a'), { ok: true, value: `a:${id}` });
  broker.response('a', id)('done');
  await pending;
  assert.deepEqual(released, [`a:${id}`]);
  broker.revoke('a');
  assert.deepEqual(released, [`a:${id}`, 'a:page']);
  await policies.revoke(scope.pluginId, { instance: scope.instance, capability: 'model.realtime' });
  assert.deepEqual(released, [`a:${id}`, 'a:page', 'b:page']);
});

test('permission management only accepts current projected targets, separates preference reset and revocation', async t => {
  const { policies } = await fixture(t);
  const pkg: PluginPackage = { ref: 'fixture', provenance: 'recorded', documentation: {}, tutorials: [], links: [],
    frontends: [{ id: 'webui', title: 'Static', entry: 'index.html', surfaces: ['sidebar'],
      host: { version: 1, permissions: ['model.tts'] } }],
    warnings: [], webui: { port: 3100, path: '/', guide: 'guide.md', auth: 'local-ticket-v1', managedEntry: 'entry.js',
      host: { version: 1, permissions: ['model.tts', 'agent.frontend', 'account.voices'], storage: ['plugin'] } } };
  const owner = { pluginId: scope.pluginId, instance: scope.instance, fingerprint: scope.fingerprint };
  let cleared = 0;
  const options = { account: { id: scope.accountId, channel: 'plan' as const, region: 'cn' as const },
    workspace: scope.workspace, shared: true, current: valid, clear: async () => { cleared++; },
    clearBackground: async () => assert.fail('No wallpaper permission'), invalidate() {} };
  const request = (input: Parameters<typeof permissionPanel>[0]) => permissionPanel(input, owner, pkg, undefined, policies, options);
  const first = await request({ ref: 'fixture', action: 'read' });
  assert.deepEqual([...new Set(first.rows.map(row => row.entry))].sort(), ['managed:webui', 'static:webui']);
  assert.doesNotMatch(JSON.stringify(first), /account-a|project-a|package-a/);
  const row = first.rows.find(item => item.caller === 'frontend' && item.capability === 'model.tts')!;
  const edit = { ref: 'fixture', action: 'change' as const, id: row.id, decision: 'allow' as const, revision: first.revision };
  await assert.rejects(request({ ...edit, id: 'foreign' }));
  const saved = await request(edit);
  assert.deepEqual(saved.rows.filter(r => r.decision).map(r => r.id), [row.id]);
  await assert.rejects(request(edit), /stale-configuration/);
  const budget = await request({ ref: 'fixture', revision: saved.revision, action: 'budget', limits: { requests: 3 } });
  const reset = await request({ ref: 'fixture', revision: budget.revision, action: 'clear' });
  assert.equal(cleared, 1);
  assert.equal(reset.rows.find(r => r.id === row.id)?.decision, 'allow');
  const revoked = await request({ ref: 'fixture', revision: reset.revision, action: 'revoke' });
  assert.equal(revoked.rows.some(r => r.decision), false);
  assert.equal(revoked.usage.limits.requests, 3);
});

test('wallpaper memory is clearable without a model grant or frontend storage declaration', async t => {
  const { policies } = await fixture(t);
  for (const mixed of [false, true]) {
    const pkg: PluginPackage = { ref: 'fixture', provenance: 'recorded', documentation: {}, tutorials: [], links: [],
      warnings: [], webui: { port: 3100, path: '/', guide: 'guide.md', auth: 'local-ticket-v1', managedEntry: 'entry.js',
        host: { version: 1, permissions: ['appearance.background.apply'], storage: mixed ? ['plugin'] : undefined } } };
    const events: string[] = [];
    const options = { workspace: scope.workspace, shared: mixed, current: valid,
      account: mixed ? { id: scope.accountId, channel: 'plan' as const, region: 'cn' as const } : undefined,
      clear: async () => { events.push('storage'); }, clearBackground: async () => { events.push('wallpaper'); },
      invalidate: () => { events.push('invalidate'); } };
    const state = await permissionPanel({ ref: 'fixture', action: 'read' }, scope, pkg, undefined, policies, options);
    assert.deepEqual(state.rows, []);
    assert.equal(state.backgroundAdjustments, true);
    assert.equal(state.storage, mixed);
    await permissionPanel({ ref: 'fixture', action: 'clear', revision: state.revision }, scope, pkg, undefined, policies, options);
    assert.deepEqual(events, mixed ? ['invalidate', 'storage', 'wallpaper'] : ['wallpaper']);
  }
});

test('concurrent single-use asks are not shared; revocation invalidates pending approval', async t => {
  const { policies } = await fixture(t);
  let count = 0;
  const once = () => policies.authorize(scope, async () => { count++; return 'once'; }, valid);
  assert.deepEqual(await Promise.all([once(), once()]), [true, true]);
  assert.equal(count, 2);
  const started = deferred<void>(), resolve = deferred<'allow'>();
  const pending = policies.authorize(scope, () => { started.resolve(); return resolve.promise; }, valid);
  await started.promise;
  await policies.revoke(scope.pluginId);
  resolve.resolve('allow');
  assert.equal(await pending, false);
  assert.equal(policies.decision(scope), undefined);
});

test('display instructions do not borrow agent grants and a menu reset leaves agent denial intact', async t => {
  const { policies, open } = await fixture(t);
  const read = { ...scope, capability: 'account.voices', model: '' };
  const agent = { ...read, caller: 'agent' as const };
  await policies.change(read, 'deny');
  await policies.change(agent, 'allow');
  const broker = new PluginFrontendBroker(async () => false, () => ({ description: '', invoke: async () => 1 }), policies);
  broker.bind('page', { ...scope, label: 'Audio', viewId: 'page', readScope: read,
    declaration: { version: 1, permissions: ['account.voices', 'agent.frontend'] }, current: valid, emit() {} });
  const invoke = async () => (await broker.invoke('page', { version: 1, permission: 'account.voices', input: {}, id: randomUUID() })).ok;
  const signal = new AbortController().signal;
  for (const status of ['open', 'update'] as const) {
    await broker.present('page', { id: randomUUID(), status, fields: {} }, signal);
    assert.equal(await invoke(), false);
  }
  const id = randomUUID();
  const pending = broker.present('page', { id, status: 'request', fields: {} }, signal);
  assert.equal(await invoke(), true);
  broker.response('page', id)({});
  await pending;
  assert.equal(await invoke(), false);
  await policies.change(agent, 'deny');
  await broker.revokePermission('page', 'account.voices');
  const restarted = await open();
  assert.equal(restarted.decision(read), undefined);
  assert.equal(restarted.decision(agent), 'deny');
});

test('a single grant reset only aborts its own model and job cancellation aborts agent transport', async t => {
  const { policies } = await fixture(t);
  const started = [deferred<AbortSignal>(), deferred<AbortSignal>(), deferred<AbortSignal>()];
  let calls = 0;
  const broker = new PluginFrontendBroker(async () => 'allow', (_, request) => ({
    description: 'TTS', target: { model: String(request.input), reservation: { requests: 1 } },
    invoke: async signal => { started[calls++].resolve(signal); return new Promise(() => {}); },
  }), policies);
  broker.bind('page', { ...scope, label: 'Audio', viewId: 'page', readScope: scope,
    declaration: { version: 1, permissions: ['model.tts', 'agent.frontend'] }, current: valid, emit() {} });
  const invoke = (model: string) => broker.invoke('page', { version: 1, permission: 'model.tts', input: model, id: randomUUID() });
  const first = invoke(scope.model), a = await started[0].promise;
  const second = invoke('other'), b = await started[1].promise;
  await policies.change(scope, 'deny');
  assert.ok(a.aborted && !b.aborted);
  assert.equal((await first).ok, false);
  await policies.change({ ...scope, model: 'other' }, 'ask');
  assert.equal((await second).ok, false);
  const job = new AbortController();
  const pending = broker.present('page', { id: randomUUID(), status: 'request', fields: {} }, job.signal);
  const third = invoke(scope.model), c = await started[2].promise;
  job.abort();
  await assert.rejects(pending);
  assert.equal(c.aborted, true);
  assert.equal((await third).ok, false);
});

test('blocking in a second prompt cancels the first transport and persists the denial', async t => {
  const { policies, open } = await fixture(t);
  const started = deferred<AbortSignal>();
  let prompts = 0;
  const broker = new PluginFrontendBroker(async () => ++prompts === 1 ? 'once' : 'deny', () => ({
    description: 'TTS', target: { model: scope.model, reservation: { requests: 1 } },
    invoke: async signal => { started.resolve(signal); return new Promise(() => {}); },
  }), policies);
  broker.bind('page', { ...scope, label: 'Audio', viewId: 'page', readScope: scope,
    declaration: { version: 1, permissions: ['model.tts'] }, current: valid, emit() {} });
  const invoke = () => broker.invoke('page', { version: 1, permission: 'model.tts', input: {}, id: randomUUID() });
  const first = invoke(), signal = await started.promise;
  assert.equal((await invoke()).ok, false);
  assert.equal(signal.aborted, true);
  assert.equal((await first).ok, false);
  assert.equal((await open()).decision(scope), 'deny');
});
test('background offers keep their own per-offer consent and disposal with model policies active', async t => {
  const { policies } = await fixture(t);
  let disposed = 0, prompts = 0;
  const broker = new PluginFrontendBroker(async (_, __, description) => description === 'offer' && ++prompts === 2,
    () => ({ description: '', prepareDescription: async () => 'offer', invoke: async () => true, dispose: () => disposed++ }), policies);
  broker.bind('page', { ...scope, label: 'Background', viewId: 'page', readScope: scope,
    declaration: { version: 1, permissions: ['appearance.background.apply'] }, current: valid, emit() {} });
  const invoke = () => broker.invoke('page', { version: 1, permission: 'appearance.background.apply', input: {}, id: randomUUID() });
  assert.equal((await invoke()).ok, false);
  assert.equal((await invoke()).ok, true);
  assert.equal(disposed, 2);
});
test('new daily limits include earlier usage across callers even when limits were off', async t => {
  const { policies, open } = await fixture(t);
  assert.ok(await policies.reserve(scope, { requests: 1, characters: 5 }, valid));
  await policies.setLimits(scope, { characters: 10 });
  assert.ok(await policies.reserve({ ...scope, caller: 'agent' }, { requests: 1, characters: 2 }, valid));
  const restarted = await open();
  await restarted.setLimits(scope, { requests: 2 });
  assert.equal(await restarted.reserve(scope, { requests: 1 }, valid), false);
  assert.deepEqual(restarted.usage(scope).used, { requests: 2, characters: 7 });
});

test('concurrent reservations survive reboot, roll over in UTC and block unmetered requests', async t => {
  const { policies, nextDay, open, root } = await fixture(t);
  await policies.setLimits(scope, { requests: 2, characters: 5 });
  const reserve = () => policies.reserve(scope, { requests: 1, characters: 2 }, valid);
  assert.deepEqual(await Promise.all([reserve(), reserve(), reserve()]), [true, true, false]);
  const restarted = await open();
  assert.deepEqual(restarted.usage(scope).used, { requests: 2, characters: 4 });
  assert.equal(await restarted.reserve(scope, { requests: 1 }, valid), false);
  nextDay();
  assert.equal(await restarted.reserve(scope, { requests: 1 }, valid), true);
  for (const unit of ['costMicros', 'outputTokens', 'audioSeconds']) {
    await restarted.setLimits(scope, { [unit]: 1 });
    assert.equal(await restarted.reserve(scope, { requests: 1, [unit]: undefined }, valid), false);
  }
  await assert.rejects(restarted.setLimits(scope, { requests: -1 }));
  await writeFile(join(root, 'desktop-plugins', 'permission-policy.json'), '{"version":1,"grants":{"x":"allow"}}');
  await assert.rejects(restarted.load());
  assert.equal(restarted.decision(scope), 'deny');
  await assert.rejects(restarted.reserve(scope, { requests: 1 }, valid));
});

test('20 frontend TTS calls use one remembered prompt, including concurrent first calls and restart', async t => {
  const { policies, open } = await fixture(t);
  let prompts = 0, calls = 0;
  const running = deferred<AbortSignal>();
  const attach = (policy: PluginPermissions) => {
    const broker = new PluginFrontendBroker(async () => { prompts++; return 'allow'; }, () => ({
      description: 'TTS fixture', target: { model: scope.model, reservation: { requests: 1 } },
      invoke: async signal => {
        if (++calls === 21) { running.resolve(signal); return new Promise(() => {}); }
        return 'audio';
      },
    }), policy);
    broker.bind('page', { ...scope, label: 'Audio', viewId: 'page', readScope: scope,
      declaration: { version: 1, permissions: ['model.tts'] }, current: valid, emit() {} });
    return () => broker.invoke('page', { version: 1, permission: 'model.tts', input: {}, id: randomUUID() });
  };
  const invoke = attach(policies);
  for (const result of await Promise.all([invoke(), invoke()])) assert.equal(result.ok, true);
  const restarted = await open(), again = attach(restarted);
  for (let i = 2; i < 20; i++) assert.equal((await again()).ok, true);
  assert.equal(calls, 20);
  assert.equal(prompts, 1);
  const pending = again(), signal = await running.promise;
  await restarted.revoke(scope.pluginId, scope);
  assert.equal(signal.aborted, true);
  assert.deepEqual(await pending, { ok: false, error: 'DENIED' });
  assert.equal((await open()).decision(scope), undefined);
});
