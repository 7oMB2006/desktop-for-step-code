import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { BackgroundCommandsRunningError, BackgroundCommandStateError, SessionRuntimes, type SessionRuntime } from '../electron/session-runtimes';

function fixture() {
  const source = readFileSync('electron/main.ts', 'utf8');
  const section = (start: string, end: string) => {
    const from = source.indexOf(start), to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from);
    return source.slice(from, to);
  };
  const code = `
    ${section('async function guardIdle(', 'setInterval(() => {')}
    async function enable() {
      switch ('clmAction') {
        ${section("case 'clmAction':", "case 'backgroundAgents':")}
      }
    }
    ({ enable, performProviderSettings, canApplyProviders, applyProviderSettings })
  `;
  const runtimes = new SessionRuntimes(() => {}, undefined, { backgroundCommandsAvailable: () => true });
  const effects: string[] = [];
  let count = 1;
  const state = { sessionId: 's', isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
  runtimes.workers.set('r', {
    id: 'r', status: 'connected', state, pendingUI: new Map(), messages: [], cwd: 'fixture',
    operations: 0, submissions: 0, busy: false,
    rpc: { request: async (type: string, params: { message: string }) => {
      if (type === 'prompt') effects.push(params.message);
      if (type === 'get_desktop_clm') return { sessionId: 's', enabled: effects.at(-1) === '/clm on' };
      return { ...state, desktopBackgroundCommands: { version: 1, count } };
    } },
  } as unknown as SessionRuntime);
  const context = {
    BackgroundCommandsRunningError, BackgroundCommandStateError, providerWait: [] as {reason: string; runtimeId?: string}[],
    providerApplication: undefined, providerTestController: undefined, discoveringProviders: 0,
    crashLog: { record() {} }, preferences: {}, pluginHosts: { resumeDeferred() {} },
    savedProviderVersion: 2, appliedProviderVersion: 1,
    predictionScope: () => 'fixture-scope',
    predictedTurns: { reset: (scope: string) => assert.equal(scope, 'fixture-scope') },
    projectedVersion: undefined, previousCatalogVersions: new WeakMap(), isAdditiveModelCatalog: () => false, appliedAuthData: {},
    additiveRecoveryVersion: undefined, providerProjectionUnsafe: false, runtimeManifest: { patches: ['desktop-background-command-state'] },
    runtimes: Object.assign(runtimes, {
      refresh: async () => { effects.push('refresh'); }, read: async () => {}, publish: () => {},
    }),
    transition: false, quitPending: false, quitting: false, updateInstalling: false, miniNavigation: {},
    sessionNavigation: {}, deletingArchived: false, speechSaving: false, settingsMutation: false,
    capabilityService: { available: true, runtimeAvailable: true, recover: async () => {} }, capabilityGate: {},
    providerApplyFailed: false, undoBusy: false, admin: { stop() {}, start() {} },
    externallyOwned: () => false, providerSettingsPending: true, validateRuntimeWorkspace: () => {},
    selectedDraft: () => undefined, projectProviders: () => effects.push('project'), authData: {}, runtimeV030: true,
    dataRoot: 'fixture', nodePath: '', runtimeRoot: '', join: () => '', authEnvironment: () => ({}),
    restoreEnvironment: () => ({}), workerProject: () => undefined,
    emit: () => {}, args: ['r', 's', 'on'], text: (x: string) => x, hasBackgroundWork: () => false,
  };
  const api = runInNewContext(ts.transpile(code, { target: ts.ScriptTarget.ES2022 }), context);
  return { api, context, runtimes, effects, setCount: (n: number) => { count = n; } };
}

test('live command defers provider projection without blocking CLM toggles or allowing compaction', async () => {
  const { api, context, runtimes, effects, setCount } = fixture();
  assert.equal(api.canApplyProviders(), true);
  await assert.rejects(runtimes.assertAllIdle({ stateTimeout: 2000 }), /Stop background commands/);
  await api.performProviderSettings();
  assert.equal(context.providerWait[0]?.reason, 'command');
  context.args[2] = 'compact';
  await assert.rejects(api.enable(), /provider:pending/);
  context.args[2] = 'on';
  await api.enable();
  assert.equal(context.providerSettingsPending, true);
  assert.deepEqual(effects, ['/clm on']);
  setCount(0);
  await api.performProviderSettings();
  context.args[2] = 'off';
  await api.enable();
  assert.equal(context.providerSettingsPending, false);
  assert.equal(context.appliedProviderVersion, 2);
  assert.deepEqual(effects, ['/clm on', 'project', 'refresh', '/clm off']);
});

test('additions advance new consumers while a service holds its host; only stale hosts catch up', async () => {
  const { api, context, runtimes, effects, setCount } = fixture();
  context.isAdditiveModelCatalog = () => true;
  const owner = runtimes.workers.get('r')!;
  await api.applyProviderSettings();
  assert.equal(context.projectedVersion, 2);
  assert.equal(context.previousCatalogVersions.get(owner.rpc), 1);
  assert.equal(context.providerSettingsPending, true);
  context.savedProviderVersion++;
  await api.applyProviderSettings();
  assert.equal(context.projectedVersion, 3);
  assert.equal(context.previousCatalogVersions.get(owner.rpc), 1);
  const fresh = { ...owner, id: 'fresh', rpc: { ...owner.rpc } } as SessionRuntime;
  runtimes.workers.set(fresh.id, fresh);
  await api.applyProviderSettings();
  assert.deepEqual(effects, ['project', 'project']);
  setCount(0);
  runtimes.refresh = async current => { effects.push(current.id); };
  await api.applyProviderSettings();
  assert.equal(context.providerSettingsPending, false);
  assert.equal(context.appliedProviderVersion, 3);
  assert.deepEqual(effects, ['project', 'project', 'r']);
});

test('sensitive writes stay behind command, late discovery and workspace preflight', async () => {
  const { api, context, effects, setCount } = fixture();
  context.providerSettingsPending = false;
  const commit = async () => { effects.push('save'); context.providerSettingsPending = true; };
  await assert.rejects(api.applyProviderSettings(commit), /provider:requires-idle/);
  setCount(0);
  context.validateRuntimeWorkspace = () => { context.discoveringProviders++; };
  await api.applyProviderSettings(commit);
  context.discoveringProviders = 0;
  context.validateRuntimeWorkspace = () => { throw new Error('wrong workspace'); };
  await assert.rejects(api.applyProviderSettings(commit), /wrong workspace/);
  context.validateRuntimeWorkspace = () => {};
  await assert.rejects(api.applyProviderSettings(async () => { throw new Error('vault'); }), /vault/);
  assert.deepEqual(effects, []);
  assert.equal(context.providerApplyFailed, false);
  assert.equal(context.settingsMutation, false);
  await api.applyProviderSettings(commit);
  assert.deepEqual(effects, ['save', 'project', 'refresh']);
});

test('a missing command capability and replacement during preflight cannot authorize a write', async () => {
  const { api, context, runtimes, effects, setCount } = fixture();
  const commit = async () => { effects.push('save'); };
  setCount(0);
  context.runtimeManifest.patches = [];
  await assert.rejects(api.applyProviderSettings(commit), /provider:requires-idle/);
  await api.applyProviderSettings();
  assert.equal(context.providerWait[0]?.reason, 'unknown');
  context.runtimeManifest.patches.push('desktop-background-command-state');
  context.validateRuntimeWorkspace = () => {
    const worker = runtimes.workers.get('r')!;
    worker.rpc = { ...worker.rpc } as SessionRuntime['rpc'];
  };
  await api.applyProviderSettings(commit);
  assert.deepEqual(effects, []);
});

test('missing state fields or a service appearing during credential preflight prevent vault writes', async () => {
  for (const incomplete of [true, false]) {
    const { api, context, runtimes, effects, setCount } = fixture();
    setCount(0);
    context.validateRuntimeWorkspace = () => {
      if (incomplete) Object.assign(runtimes.workers.get('r')!.state!, { isCompacting: undefined });
      else setCount(1);
    };
    await assert.rejects(api.applyProviderSettings(async () => { effects.push('save'); }), /provider:requires-idle/);
    assert.deepEqual(effects, []);
  }
});

test('a late live service is quarantined rather than killed when refresh fails', async () => {
  const { api, context, runtimes, effects, setCount } = fixture();
  setCount(0);
  runtimes.refresh = async () => { setCount(1); throw new Error('late command'); };
  runtimes.suspend = async () => { effects.push('stopped'); };
  await api.applyProviderSettings();
  assert.deepEqual(effects, ['project']);
  assert.equal(context.providerApplyFailed, true);
  assert.throws(() => runtimes.require('r'), /provider:failed/);
  assert.equal(runtimes.workers.get('r')!.status, 'connected');
});

test('remote ownership, Cron, goals and queued work protect hosts until released', async () => {
  for (const blocker of [{ remoteAttached: true }, { cron: { status: 'unavailable' } },
    { cron: { status: 'ready', jobs: [{ id: 'daily', recurring: true, durable: true, nextFireAt: Date.now() + 60000 }] } },
    { launch: { goal: { status: 'active' } } }, { queued: true }, { btwActive: true }]) {
    const { api, context, runtimes, effects, setCount } = fixture();
    setCount(0);
    const worker = runtimes.workers.get('r')!;
    Object.assign(worker, blocker);
    await api.applyProviderSettings();
    assert.equal(context.providerSettingsPending, true);
    assert.deepEqual(effects, []);
    Object.assign(worker, Object.fromEntries(Object.keys(blocker).map(key => [key, undefined])));
    await api.applyProviderSettings();
    assert.deepEqual(effects, ['project', 'refresh']);
  }
});

test('an externally owned worker cannot receive CLM or authorize credential changes', async () => {
  const { api, context, effects, setCount } = fixture();
  setCount(0);
  context.externallyOwned = () => true;
  await assert.rejects(api.enable(), /external task/);
  await api.applyProviderSettings(async () => { effects.push('save'); });
  assert.deepEqual(effects, []);
});

test('CLM never dispatches on stale ownership, concurrent work or incomplete state', async () => {
  for (const change of ['rpc', 'remote', 'external', 'goal', 'operation', 'btw', 'stopping', 'missing']) {
    const { api, context, runtimes, effects } = fixture();
    const worker = runtimes.workers.get('r')!;
    const request = worker.rpc.request;
    Object.assign(worker.rpc, { request: async (type: string, params: Record<string, unknown>) => {
      if (type !== 'get_state') return request(type, params);
      if (change === 'rpc') worker.rpc = { ...worker.rpc } as SessionRuntime['rpc'];
      if (change === 'remote') worker.remoteAttached = true;
      if (change === 'external') context.externallyOwned = () => true;
      if (change === 'goal') Object.assign(worker, { launch: { goal: { status: 'active' } } });
      if (change === 'operation') worker.operations++;
      if (change === 'btw') worker.btwActive = true;
      if (change === 'stopping') worker.stopping = true;
      return change === 'missing' ? { sessionId: 's' } : worker.state;
    } });
    await assert.rejects(api.enable(), /Session changed|become idle/, change);
    assert.deepEqual(effects, []);
    assert.equal(worker.mutating, false);
    assert.equal(worker.operations, change === 'operation' ? 1 : 0);
  }
});

test('a staged catalog reports every stale host and drops departed blockers', async () => {
  const { api, context, runtimes } = fixture();
  context.isAdditiveModelCatalog = () => true;
  const owner = runtimes.workers.get('r')!;
  runtimes.workers.set('second', { ...owner, id: 'second', rpc: { ...owner.rpc } } as SessionRuntime);
  await api.applyProviderSettings();
  assert.deepEqual(Array.from(context.providerWait, item => item.runtimeId), ['r', 'second']);
  runtimes.workers.delete('r');
  await api.applyProviderSettings();
  assert.deepEqual(Array.from(context.providerWait, item => item.runtimeId), ['second']);
});

test('partial failure keeps protection through a blocked retry and rebuilds disconnected workers', async () => {
  const { api, context, runtimes, effects, setCount } = fixture();
  setCount(0);
  const worker = runtimes.workers.get('r')!;
  runtimes.suspend = async () => { worker.status = 'disconnected'; };
  runtimes.refresh = async () => { throw new Error('refresh failed'); };
  await api.applyProviderSettings();
  assert.equal(context.providerApplyFailed, true);
  assert.equal(context.appliedProviderVersion, 1);
  context.discoveringProviders++;
  await api.applyProviderSettings(undefined, true);
  assert.equal(context.providerApplyFailed, true);
  await assert.rejects(api.enable(), /provider:failed/);
  context.discoveringProviders--;
  runtimes.refresh = async current => {
    assert.equal(current, worker);
    assert.equal(context.providerApplyFailed, true);
    worker.status = 'connected';
    effects.push('recover');
  };
  await api.applyProviderSettings(undefined, true);
  assert.deepEqual(effects, ['project', 'project', 'recover']);
  assert.equal(context.providerApplyFailed, false);
  assert.equal(context.appliedProviderVersion, 2);
});
