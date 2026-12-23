import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PluginPermissions, type PermissionScope } from '../electron/plugin-permissions';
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
