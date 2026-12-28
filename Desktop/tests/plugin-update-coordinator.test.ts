import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { CapabilityGate } from '../electron/capability-gate';
import { PluginUpdateCoordinator } from '../electron/plugin-update-coordinator';
import { BackgroundCommandStateError, BackgroundCommandsRunningError, RuntimeIdleError, RuntimeUpdateRestoreError,
  runtimeUpdateTarget, sameRuntimeUpdateTarget,
  type RuntimeUpdateLease, type RuntimeUpdateTarget, type SessionRuntime, type SessionRuntimes } from '../electron/session-runtimes';
import type { PluginUpdateOperation, PluginUpdateRequest } from '../src/plugin-update';
import type { ToolStartup } from '../src/runtime-startup';

type Options = ConstructorParameters<typeof PluginUpdateCoordinator>[0];
type Checked = Awaited<ReturnType<Options['check']>> & { scope: 'runtime' | 'theme' };
type PrivateState = {
  operation?: PluginUpdateOperation;
  previews: Map<string, { expires: number }>;
  persist(): Promise<void>;
  readRestorationDiagnostics(operation: PluginUpdateOperation): Promise<void>;
};
type Event = { kind: string; locked: boolean; runtimeId?: string; phase?: PluginUpdateOperation['phase'] };
const request: PluginUpdateRequest = { id: 'example', ref: 'installed-ref', candidate: 'candidate-ref' };

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(config: {
  root?: string;
  scope?: 'runtime' | 'theme';
  workers?: { used?: boolean; busy?: boolean; disconnected?: boolean; unknownSummary?: boolean; missingHistory?: boolean;
    backgroundCommands?: number | 'unknown';
    mcpStatus?: ToolStartup['status']; jobEmpty?: boolean; remote?: boolean }[];
  failReleaseAt?: number;
  restoreFailures?: (Error | undefined)[];
  pauseMutation?: boolean;
  realPersistence?: boolean;
  warnings?: string[];
  removal?: boolean;
  failMutation?: boolean;
  frontendFailure?: 'stop' | 'intact' | 'unverified';
  remoteHandoff?: boolean;
  failForwarding?: boolean;
  releaseSupported?: boolean;
  now?: () => number;
} = {}) {
  const events: Event[] = [], restored: string[] = [], released: string[] = [];
  const enteredMutation = deferred(), finishMutation = deferred();
  const confirmed = new Set<RuntimeUpdateLease>(), gate = new CapabilityGate();
  let locked = false, queries = 0, mutations = 0, checks = 0, refreshes = 0;
  const record = (kind: string, extra: Partial<Event> = {}) => events.push({ kind, locked, ...extra });
  const workers = (config.workers ?? [{ used: true }]).map((input, index) => {
    const worker = {
      id: randomUUID(), cwd: `C:/coordinator-fixture/project-${index}`,
      status: input.disconnected ? 'disconnected' : 'connected',
      state: { sessionId: randomUUID(), sessionName: `Conversation ${index}`, isStreaming: false },
      startup: { startupEpoch: randomUUID(), cleanupConfirmed: true, targetBound: true, discovery: 'ready',
        tools: input.used === false ? [] : [{ name: 'example__server', status: input.mcpStatus ?? 'connected' }] },
      busy: input.busy === true, operations: 0, mutating: false, stopping: false,
      remoteAttached: input.remote === true,
      pendingUI: new Map(), messages: [], models: [], permissionPreset: 'ask',
      rpc: { async hasNoJobPayload() { return input.jobEmpty === true; }, async request(type: string) {
        assert.equal(type, 'desktop_startup');
        queries++;
        if (worker.status !== 'connected') throw new Error('Runtime is not connected');
        if (input.unknownSummary) return {};
        return worker.startup;
      } },
    } as unknown as SessionRuntime;
    return worker;
  });
  const workerMap = new Map(workers.map(worker => [worker.id, worker]));
  const isUpdateTargetCurrent = (target: RuntimeUpdateTarget) => workerMap.get(target.worker.id) === target.worker
    && sameRuntimeUpdateTarget(target, runtimeUpdateTarget(target.worker));
  const pool = {
    workers: workerMap,
    hasUnreleasedTransports: false,
    isUpdateTargetCurrent,
    readStartup(worker: SessionRuntime) { return worker.rpc.request('desktop_startup'); },
    async assertIdle(worker: SessionRuntime, options: { stopHost?: boolean }) {
      record('idle', { runtimeId: worker.id });
      if (worker.status !== 'connected' || worker.busy || worker.operations || worker.stopping)
        throw new RuntimeIdleError('Session operation in progress');
      if (options.stopHost) {
        const backgroundCommands = config.workers?.[workers.indexOf(worker)]?.backgroundCommands;
        if (backgroundCommands === 'unknown') throw new BackgroundCommandStateError('Unverified command count');
        if (backgroundCommands) throw new BackgroundCommandsRunningError(backgroundCommands);
      }
    },
    assertUpdateRestorable(worker: SessionRuntime) {
      if (config.workers?.[workers.indexOf(worker)]?.missingHistory)
        throw new Error('capability:runtime-history-unavailable');
    },
    async assertUpdateIdle(leases: readonly RuntimeUpdateLease[]) {
      record('update-idle');
      for (const worker of workers) {
        if (leases.some(lease => confirmed.has(lease) && lease.worker === worker)) continue;
        if (worker.status !== 'connected' || worker.busy || worker.operations || worker.mutating || worker.stopping)
          throw new Error('Session operation in progress');
      }
    },
    async releaseForUpdate(affected: readonly RuntimeUpdateTarget[], leases: RuntimeUpdateLease[],
      beforeStop: (target: RuntimeUpdateTarget) => Promise<void>) {
      for (let index = 0; index < affected.length; index++) {
        const target = affected[index], { worker } = target;
        await beforeStop(target);
        if (!isUpdateTargetCurrent(target)) throw new Error('capability:runtime-changed');
        record('release', { runtimeId: worker.id });
        worker.status = 'disconnected';
        if (index === config.failReleaseAt) {
          worker.failed = true;
          throw new Error('capability:release-unconfirmed');
        }
        worker.mutating = true;
        const lease = { worker, rpc: worker.rpc, sessionId: worker.state!.sessionId } as RuntimeUpdateLease;
        leases.push(lease); confirmed.add(lease); released.push(worker.id);
      }
    },
    isReleasedForUpdate(lease: RuntimeUpdateLease) {
      return confirmed.has(lease) && lease.worker.status === 'disconnected' && lease.worker.mutating;
    },
  } as unknown as SessionRuntimes;
  const checked: Checked = {
    scope: config.scope ?? 'runtime', status: 'compatible', stamp: 'configuration-stamp',
    identity: 'package-identity', version: '2.0.0', changes: [],
  };
  const cleanup: boolean[] = [];
  const coordinator = new PluginUpdateCoordinator({
    root: config.root ?? 'C:/unused-coordinator-fixture',
    pool, gate, releaseSupported: config.releaseSupported ?? true, now: config.now,
    recordName: config.removal ? 'removal-operation.json' : 'update-operation.json',
    mutationFailureUncertain: config.removal,
    async check() { checks++; return { ...checked }; },
    assertAvailable() {
      if (locked) throw new Error('capability:busy');
    },
    acquire() {
      record('acquire');
      assert.equal(locked, false, 'The coordinator acquires its main-process lock only once');
      locked = true;
      return () => { record('unlock'); locked = false; };
    },
    external: () => false,
    ...(config.remoteHandoff && { remote: {
      maintenanceBlocker: () => undefined,
      pauseForMaintenance(worker: SessionRuntime) {
        record('remote-pause', { runtimeId: worker.id });
        worker.remoteAttached = false;
        return { ready: Promise.resolve(), async finish(replacement?: SessionRuntime) {
          record('remote-finish', { runtimeId: worker.id });
          if (!replacement || config.failForwarding) return false;
          replacement.remoteAttached = true;
          return true;
        } };
      },
    } }),
    canRestore: () => true,
    async restore(lease) {
      record('restore', { runtimeId: lease.worker.id });
      restored.push(lease.worker.id);
      lease.worker.mutating = false;
      const error = config.restoreFailures?.[restored.length - 1];
      if (error) throw error;
      lease.worker.status = 'connected';
      confirmed.delete(lease);
    },
    async refreshed() { refreshes++; record('refresh'); },
    async mutate(input, guard, proof, frontendProgress) {
      const release = await guard({ scope: (proof as Checked).scope, pluginId: input.id }, async () => {
        record('recheck');
      });
      try {
        record('mutation');
        cleanup.push(proof.clearStorage === true);
        enteredMutation.resolve();
        if (config.pauseMutation) await finishMutation.promise;
        if (proof.frontendRunning) {
          if (config.frontendFailure === 'stop') throw new Error('capability:webui-stop-failed');
          frontendProgress('stopped');
          frontendProgress('writing');
          if (config.frontendFailure === 'intact') frontendProgress('intact');
          if (config.frontendFailure) throw new Error('capability:operation-failed');
        }
        mutations++;
        if (config.failMutation) throw new Error('capability:operation-failed');
        return { warnings: config.warnings ?? [] };
      } finally {
        release?.();
        record('guard-released');
      }
    },
  });
  const state = coordinator as unknown as PrivateState;
  if (!config.realPersistence) state.persist = async () => { record('persist', { phase: state.operation?.phase }); };
  return {
    coordinator, state, pool, gate, workers, checked, events, restored, released, enteredMutation, finishMutation, cleanup,
    record, locked: () => locked,
    counts: () => ({ queries, mutations, checks, refreshes }),
  };
}

test('only opted-in removals carry cleanup through the exact confirmation, including idle waits', async () => {
  for (const busy of [true, false]) for (const clear of [true, false]) {
    const f = fixture({ removal: true, workers: [{ busy }] });
    f.checked.canClearStorage = true;
    const preview = await f.coordinator.preflight(request);
    assert.equal(preview.canClearStorage, true);
    const input = { token: preview.token, ...(clear && { clearStorage: true as const }) };
    if (busy) {
      const waiting = await f.coordinator.waitForRemoval(input);
      assert.equal(!!waiting.clearStorage, clear);
      await assert.rejects(f.coordinator.waitForRemoval({ token: preview.token, ...(!clear && { clearStorage: true }) }), /operation-denied/);
      assert.deepEqual(f.cleanup, []);
      f.workers[0].busy = false;
      await f.coordinator.tickRemovalWait();
    } else await f.coordinator.apply({ ...input, release: true });
    assert.deepEqual(f.cleanup, [clear]);
  }
  for (const removal of [true, false]) {
    const f = fixture({ removal });
    const { token } = await f.coordinator.preflight(request);
    await assert.rejects(f.coordinator.apply({ token, release: true, clearStorage: true }), /operation-denied|invalid-input/);
    assert.deepEqual(f.cleanup, []);
  }
});

test('incomplete cleanup needs attention without reversing committed removal', async () => {
  const f = fixture({ removal: true, warnings: ['capability:plugin-storage-incomplete'] });
  f.checked.canClearStorage = true;
  const { token } = await f.coordinator.preflight(request);
  const result = await f.coordinator.apply({ token, release: true, clearStorage: true });
  assert.equal(result.installation, 'committed');
  assert.equal(result.phase, 'attention');
  assert.equal(result.error, undefined);
});

test('preflight observes idle consumers without writing, stopping, restoring or acquiring a lock', async () => {
  const f = fixture();
  const before = f.workers.map(worker => ({ worker, rpc: worker.rpc, state: worker.state, status: worker.status }));
  const preview = await f.coordinator.preflight(request);
  assert.equal(preview.readiness, 'needs-release');
  assert.deepEqual(preview.blockers, []);
  assert.equal(preview.sessions[0].runtimeId, f.workers[0].id);
  assert.deepEqual(f.events.map(event => event.kind), ['idle']);
  assert.deepEqual(f.counts(), { queries: 1, mutations: 0, checks: 1, refreshes: 0 });
  for (const original of before) {
    assert.equal(original.worker.rpc, original.rpc);
    assert.equal(original.worker.state, original.state);
    assert.equal(original.worker.status, original.status);
  }
  assert.equal(f.locked(), false);
});

test('removal requires consent, consumes it once, releases and restores all idle owners', async () => {
  const f = fixture({ removal: true, workers: [{ used: true }, { used: true }] });
  const preview = await f.coordinator.preflight(request);
  assert.equal(f.counts().mutations, 0);
  await assert.rejects(f.coordinator.apply({ token: preview.token, release: false }), /operation-denied/);
  assert.equal(f.released.length, 0);
  const confirmed = await f.coordinator.preflight(request);
  const result = await f.coordinator.apply({ token: confirmed.token, release: true });
  assert.equal(result.installation, 'committed');
  assert.equal(f.released.length, 2);
  assert.equal(f.restored.length, 2);
  assert.equal(result.phase, 'done');
  await assert.rejects(f.coordinator.apply({ token: confirmed.token, release: true }), /stale/);
});

test('removal partial mutation has unknown outcome and still restores released sessions', async () => {
  const f = fixture({ removal: true, failMutation: true });
  const preview = await f.coordinator.preflight(request);
  const result = await f.coordinator.apply({ token: preview.token, release: true });
  assert.equal(result.installation, 'unknown');
  assert.equal(result.phase, 'attention');
  assert.equal(result.sessions[0].restoration, 'restored');
});

test('update requires separate one-shot shutdown consent even when no conversation needs release', async () => {
  const f = fixture({ workers: [] });
  f.checked.frontendRunning = true;
  const first = await f.coordinator.preflight(request);
  assert.equal(first.readiness, 'ready');
  assert.equal(first.frontendRunning, true);
  await assert.rejects(f.coordinator.apply({ token: first.token, release: false }), /operation-denied/);
  await assert.rejects(f.coordinator.apply({ token: first.token, release: false, closeFrontend: true }), /stale/);
  assert.equal(f.counts().mutations, 0);
  const next = await f.coordinator.preflight(request);
  const result = await f.coordinator.apply({ token: next.token, release: false, closeFrontend: true });
  assert.equal(result.frontendStopped, true);
  assert.equal(result.installation, 'committed');
});

test('running frontend requires explicit, single-use consent; queued removal does not silently stop it', async () => {
  const f = fixture({ removal: true, workers: [] });
  f.checked.frontendRunning = true;
  const first = await f.coordinator.preflight(request);
  assert.equal(first.frontendRunning, true);
  await assert.rejects(f.coordinator.apply({ token: first.token, release: false }), /operation-denied/);
  await assert.rejects(f.coordinator.apply({ token: first.token, release: false, closeFrontend: true }), /stale/);
  assert.equal(f.counts().mutations, 0);
  const next = await f.coordinator.preflight(request);
  assert.equal((await f.coordinator.apply({ token: next.token, release: false, closeFrontend: true })).frontendStopped, true);
  const busy = fixture({ removal: true, workers: [{ busy: true }] });
  busy.checked.frontendRunning = true;
  const blocked = await busy.coordinator.preflight(request);
  assert.equal(blocked.canWaitForIdle, undefined);
  await assert.rejects(busy.coordinator.waitForRemoval({ token: blocked.token }), /operation-denied/);
});

for (const failure of ['stop', 'intact', 'unverified'] as const) {
  test(`combined removal distinguishes ${failure} failure`, async () => {
    const f = fixture({ removal: true, frontendFailure: failure, workers: [] });
    f.checked.frontendRunning = true;
    const preview = await f.coordinator.preflight(request);
    const result = await f.coordinator.apply({ token: preview.token, release: false, closeFrontend: true });
    assert.equal(result.installation, failure === 'unverified' ? 'unknown' : 'unchanged');
    assert.equal(result.frontendStopped, failure === 'stop' ? undefined : true);
    assert.equal(result.phase, 'attention');
  });
}

test('data-only removal failure also reports an unknown installation outcome', async () => {
  const f = fixture({ removal: true, failMutation: true, scope: 'theme' });
  const preview = await f.coordinator.preflight(request);
  const result = await f.coordinator.apply({ token: preview.token, release: false });
  assert.equal(result.installation, 'unknown');
  assert.equal(f.released.length, 0);
});

test('removal writes its own journal without replacing the update record', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-removal-journal-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'desktop-plugins'), { recursive: true });
  const updatePath = join(root, 'desktop-plugins/update-operation.json');
  await writeFile(updatePath, 'existing-update-record');
  const f = fixture({ removal: true, root, realPersistence: true });
  const preview = await f.coordinator.preflight(request);
  await f.coordinator.apply({ token: preview.token, release: true });
  assert.equal(await readFile(updatePath, 'utf8'), 'existing-update-record');
  const record = JSON.parse(await readFile(join(root, 'desktop-plugins/removal-operation.json'), 'utf8'));
  assert.equal(record.operation.id, preview.token);
  assert.equal(record.operation.installation, 'committed');
});

test('an interrupted removal record is reviewed with removal-specific recovery wording', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-removal-recovery-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'desktop-plugins'), { recursive: true });
  const operation = { id: 'interrupted-removal', pluginId: 'example', version: '1.0.0',
    phase: 'applying', installation: 'unchanged', sessions: [], warnings: [] };
  await writeFile(join(root, 'desktop-plugins/removal-operation.json'), JSON.stringify({ version: 1, operation }));
  const f = fixture({ removal: true, root, realPersistence: true });
  const result = await f.coordinator.latest('example');
  assert.equal(result?.installation, 'unknown');
  assert.equal(result?.error, 'capability:removal-operation-interrupted');
  assert.equal(f.counts().mutations, 0);
  await assert.rejects(f.coordinator.apply({ token: operation.id, release: true }), /stale/);
});

test('an invalid removal journal fails closed without reporting an update transaction', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-removal-invalid-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'desktop-plugins'), { recursive: true });
  await writeFile(join(root, 'desktop-plugins/removal-operation.json'), '{invalid');
  const f = fixture({ removal: true, root, realPersistence: true });
  await assert.rejects(f.coordinator.latest('example'), /removal-operation-record-invalid/);
  assert.equal(f.counts().mutations, 0);
});

test('removal does not mutate after unconfirmed release', async () => {
  const f = fixture({ removal: true, failReleaseAt: 0 });
  const preview = await f.coordinator.preflight(request);
  const result = await f.coordinator.apply({ token: preview.token, release: true });
  assert.equal(f.counts().mutations, 0);
  assert.equal(result.installation, 'unchanged');
});

for (const worker of [{ busy: true }, { disconnected: true }]) {
  test(`removal blocks ${worker.busy ? 'busy' : 'unknown'} sessions before release`, async () => {
    const f = fixture({ removal: true, workers: [worker] });
    const preview = await f.coordinator.preflight(request);
    assert.equal(preview.readiness, 'blocked');
    assert.equal(preview.canWaitForIdle, worker.busy ? true : undefined);
    await assert.rejects(f.coordinator.apply({ token: preview.token, release: true }), /operation-denied/);
    assert.equal(f.released.length, 0);
    assert.equal(f.counts().mutations, 0);
  });
}

async function removalWaitFixture(t: TestContext, config: Parameters<typeof fixture>[0] = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-removal-wait-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, ...fixture({ removal: true, workers: [{ busy: true }], ...config, root }) };
}

test('removal names live background commands and waits for a confirmed natural exit', async t => {
  const owner = { backgroundCommands: 2 };
  const f = await removalWaitFixture(t, { workers: [owner, { used: false, backgroundCommands: 1 }] });
  const preview = await f.coordinator.preflight(request);
  assert.equal(preview.readiness, 'blocked');
  assert.equal(preview.canWaitForIdle, true);
  assert.deepEqual(preview.blockers, ['background-commands-running']);
  assert.equal(preview.sessions[0].reason, 'background-commands-running');
  assert.equal(preview.sessions.length, 1, 'Unrelated background commands do not need to stop');
  await f.coordinator.waitForRemoval({ token: preview.token });
  assert.equal(await f.coordinator.tickRemovalWait(), false);
  assert.deepEqual(f.released, []);
  assert.equal(f.counts().mutations, 0);
  owner.backgroundCommands = 0;
  assert.equal(await f.coordinator.tickRemovalWait(), true);
  assert.deepEqual(f.released, [f.workers[0].id]);
  assert.equal((await f.coordinator.latest(request.id))?.installation, 'committed');
});

test('unverified background commands never offer unattended removal, even on a connected owner', async () => {
  const f = fixture({ removal: true, workers: [{ backgroundCommands: 'unknown' }] });
  const preview = await f.coordinator.preflight(request);
  assert.equal(preview.readiness, 'blocked');
  assert.equal(preview.canWaitForIdle, undefined);
  assert.deepEqual(preview.blockers, ['runtime-state-unknown']);
  assert.equal(preview.sessions[0].status, 'unknown');
  await assert.rejects(f.coordinator.waitForRemoval({ token: preview.token }), /operation-denied/);
});

test('manual restart does not carry queued uninstall consent to a replacement transport in the same session', async t => {
  const owner = { backgroundCommands: 1 };
  const f = await removalWaitFixture(t, { workers: [owner] });
  const preview = await f.coordinator.preflight(request);
  await f.coordinator.waitForRemoval({ token: preview.token });
  owner.backgroundCommands = 0;
  f.workers[0].rpc = { ...f.workers[0].rpc };
  assert.equal(await f.coordinator.tickRemovalWait(), false);
  const current = await f.coordinator.latest(request.id);
  assert.equal(current?.error, 'capability:runtime-changed');
  assert.equal(current?.installation, 'unchanged');
  assert.deepEqual(f.released, []);
});

test('one queued confirmation waits without locking, then releases and restores only owners', async t => {
  const f = await removalWaitFixture(t, { workers: [{ busy: true }, {}, { used: false, busy: true }] });
  const preview = await f.coordinator.preflight(request);
  assert.equal(preview.canWaitForIdle, true);
  const [queued, duplicate] = await Promise.all([
    f.coordinator.waitForRemoval({ token: preview.token }), f.coordinator.waitForRemoval({ token: preview.token }),
  ]);
  assert.equal(queued.phase, 'waiting');
  assert.deepEqual(queued, duplicate);
  assert.equal(await f.coordinator.tickRemovalWait(), false);
  assert.equal(f.gate.active, false);
  assert.equal(f.events.some(event => ['persist', 'acquire', 'release', 'mutation'].includes(event.kind)), false);
  f.workers[0].busy = false;
  assert.equal(await f.coordinator.tickRemovalWait(), false, 'A busy non-owner still protects the shared write');
  f.workers[2].busy = false;
  assert.equal(await f.coordinator.tickRemovalWait(), true);
  const result = await f.coordinator.latest(request.id);
  assert.equal(result?.id, queued.id);
  assert.equal(result?.phase, 'done');
  assert.deepEqual([...f.released].sort(), [f.workers[0].id, f.workers[1].id].sort());
  assert.deepEqual(f.restored, f.released);
  assert.equal(f.counts().mutations, 1);
  assert.equal(await f.coordinator.tickRemovalWait(), false);
  await assert.rejects(f.coordinator.waitForRemoval({ token: preview.token }), /stale/);
});

test('cancellation during a probe prevents automatic removal and is not replayed on restart', async t => {
  const f = await removalWaitFixture(t);
  const preview = await f.coordinator.preflight(request);
  await f.coordinator.waitForRemoval({ token: preview.token });
  assert.equal(await fixture({ removal: true, root: f.root }).coordinator.latest(request.id), null);
  f.workers[0].busy = false;
  const readStartup = f.pool.readStartup.bind(f.pool), suspended = deferred();
  f.pool.readStartup = async worker => { await suspended.promise; return readStartup(worker); };
  const tick = f.coordinator.tickRemovalWait();
  assert.equal(f.coordinator.cancelRemovalWait({ token: preview.token }).phase, 'cancelled');
  suspended.resolve();
  assert.equal(await tick, false);
  assert.equal((await f.coordinator.latest(request.id))?.phase, 'cancelled');
  assert.equal(f.counts().mutations, 0);
  assert.deepEqual(f.released, []);
});

for (const scenario of ['new-owner', 'package-changed', 'ownership-unknown', 'expired'] as const) {
  test(`a pending uninstall does not change anything when ${scenario}`, async t => {
    let now = 1_000;
    const f = await removalWaitFixture(t, { now: () => now });
    const preview = await f.coordinator.preflight(request);
    await f.coordinator.waitForRemoval({ token: preview.token });
    f.workers[0].busy = false;
    if (scenario === 'new-owner') f.workers[0].state!.sessionId = randomUUID();
    if (scenario === 'package-changed') f.checked.identity = 'replacement-package';
    if (scenario === 'ownership-unknown') f.workers[0].status = 'disconnected';
    if (scenario === 'expired') now += 30 * 60_000;
    assert.equal(await f.coordinator.tickRemovalWait(), false);
    const result = await f.coordinator.latest(request.id);
    assert.equal(result?.phase, 'attention');
    assert.equal(result.installation, 'unchanged');
    assert.equal(result.error, `capability:${({
      'new-owner': 'runtime-changed', 'package-changed': 'stale',
      'ownership-unknown': 'runtime-ownership-unknown', expired: 'removal-wait-expired',
    })[scenario]}`);
    assert.deepEqual(f.released, []);
    assert.equal(f.counts().mutations, 0);
  });
}

test('a new turn before the first release returns to waiting without exposing a terminal result', { timeout: 5000 }, async t => {
  const f = await removalWaitFixture(t);
  const preview = await f.coordinator.preflight(request);
  await f.coordinator.waitForRemoval({ token: preview.token });
  f.workers[0].busy = false;
  const assertIdle = f.pool.assertUpdateIdle.bind(f.pool);
  f.pool.assertUpdateIdle = async () => { throw new RuntimeIdleError('Another turn started'); };
  const persist = f.state.persist.bind(f.state), settling = deferred(), resume = deferred();
  f.state.persist = async () => {
    if (f.state.operation?.phase === 'attention') { settling.resolve(); await resume.promise; }
    await persist();
  };
  const tick = f.coordinator.tickRemovalWait();
  await settling.promise;
  try { assert.equal((await f.coordinator.latest(request.id))?.phase, 'waiting'); }
  finally { resume.resolve(); await tick; }
  assert.deepEqual(f.released, []);
  assert.equal(f.counts().mutations, 0);
  f.pool.assertUpdateIdle = assertIdle;
  await f.coordinator.tickRemovalWait();
  assert.equal((await f.coordinator.latest(request.id))?.phase, 'done');
});

test('waiting for an unsupported release or an unknown owner is never offered or accepted', async () => {
  const peers = [
    fixture({ removal: true, releaseSupported: false, workers: [{ busy: true }] }),
    fixture({ removal: true, workers: [{ disconnected: true }] }),
    fixture({ workers: [{ busy: true }] }),
  ];
  for (const f of peers) {
    const preview = await f.coordinator.preflight(request);
    assert.equal(preview.canWaitForIdle, undefined);
    await assert.rejects(f.coordinator.waitForRemoval({ token: preview.token }), /operation-denied/);
    assert.deepEqual(f.released, []);
  }
});

test('preflight blocks an unsaved consumer without releasing any session', async () => {
  const f = fixture({ workers: [{ used: true, missingHistory: true }, { used: true }] });
  const preview = await f.coordinator.preflight(request);
  assert.equal(preview.readiness, 'blocked');
  assert.deepEqual(preview.blockers, ['runtime-history-unavailable']);
  assert.equal(preview.sessions[0].reason, 'history-unavailable');
  await assert.rejects(f.coordinator.apply({ token: preview.token, release: true }), /capability:operation-denied/);
  assert.deepEqual(f.released, []);
  assert.deepEqual(f.restored, []);
  assert.equal(f.counts().mutations, 0);
});

test('an unused unsaved session does not need restart history', async () => {
  const f = fixture({ workers: [{ used: false, missingHistory: true }] });
  const preview = await f.coordinator.preflight(request);
  assert.equal(preview.readiness, 'ready');
  assert.deepEqual(preview.blockers, []);
});

for (const removal of [false, true]) {
  test(`a clean failed service in an idle Remote session never needs release (${removal ? 'removal' : 'update'})`, async () => {
    const f = fixture({ removal, workers: [{ mcpStatus: 'failed', jobEmpty: true, remote: true }] });
    const preview = await f.coordinator.preflight(request);
    assert.equal(preview.readiness, 'ready');
    assert.deepEqual(preview.sessions, []);
    const result = await f.coordinator.apply({ token: preview.token, release: false });
    assert.equal(result.installation, 'committed');
    assert.deepEqual(f.released, []);
    assert.equal(f.workers[0].remoteAttached, true);
  });
  test(`idle Remote ownership yields without touching another binding (${removal ? 'removal' : 'update'})`, async () => {
    const f = fixture({ removal, remoteHandoff: true, workers: [{ remote: true }, { remote: true, used: false }] });
    const preview = await f.coordinator.preflight(request);
    assert.deepEqual(preview.sessions.map(item => [item.runtimeId, item.remotePause]), [[f.workers[0].id, true]]);
    assert.equal(preview.readiness, 'needs-release');
    const result = await f.coordinator.apply({ token: preview.token, release: true });
    assert.equal(result.installation, 'committed');
    assert.equal(result.sessions[0].remote, 'restored');
    assert.deepEqual(f.events.filter(event => ['remote-pause', 'release', 'restore', 'remote-finish'].includes(event.kind))
      .map(event => [event.kind, event.runtimeId, event.locked]), ['remote-pause', 'release', 'restore', 'remote-finish']
      .map(kind => [kind, f.workers[0].id, true]));
    assert.equal(f.workers[1].remoteAttached, true);
  });
}

test('Remote forwarding failure does not make a committed plugin operation retryable', async () => {
  const f = fixture({ remoteHandoff: true, failForwarding: true, workers: [{ remote: true }] });
  const preview = await f.coordinator.preflight(request);
  const result = await f.coordinator.apply({ token: preview.token, release: true });
  assert.deepEqual([result.phase, result.installation, result.sessions[0].restoration, result.sessions[0].remote],
    ['attention', 'committed', 'restored', 'not-restored']);
});

test('a new Remote attachment cannot extend previously confirmed restart scope', async () => {
  const f = fixture({ remoteHandoff: true });
  const preview = await f.coordinator.preflight(request);
  assert.equal(preview.readiness, 'needs-release');
  f.workers[0].remoteAttached = true;
  const result = await f.coordinator.apply({ token: preview.token, release: true });
  assert.deepEqual([result.installation, result.error], ['unchanged', 'capability:runtime-changed']);
  assert.deepEqual(f.released, []);
  assert.equal(f.workers[0].remoteAttached, true);
});

test('an unproved failed service and a hosted pending service are not false no-owner results', async () => {
  const f = fixture({ workers: [{ mcpStatus: 'failed', remote: true }, { mcpStatus: 'pending' }] });
  const preview = await f.coordinator.preflight(request);
  assert.equal(preview.readiness, 'blocked');
  assert.deepEqual(preview.sessions.map(item => item.reason), ['remote-attached', 'plugin-starting']);
  assert.equal(f.counts().mutations, 0);
});

test('the same worker object cannot carry release consent across RPC replacement', async () => {
  const f = fixture();
  const preview = await f.coordinator.preflight(request);
  f.workers[0].rpc = { ...f.workers[0].rpc };
  const result = await f.coordinator.apply({ token: preview.token, release: true });
  assert.equal(result.installation, 'unchanged');
  assert.equal(result.error, 'capability:runtime-changed');
  assert.equal(f.counts().mutations, 0);
  assert.deepEqual(f.released, []);
});

test('expired and consumed preview tokens cannot stop a session or apply an update', async () => {
  const f = fixture();
  const expired = await f.coordinator.preflight(request);
  f.state.previews.get(expired.token)!.expires = Date.now() - 1;
  await assert.rejects(f.coordinator.apply({ token: expired.token, release: true }), /capability:stale/);
  assert.deepEqual(f.released, []);
  const current = await f.coordinator.preflight(request);
  const result = await f.coordinator.apply({ token: current.token, release: true });
  assert.equal(result.id, current.token, 'The preview token is also the stable host-owned operation identity');
  await assert.rejects(f.coordinator.apply({ token: current.token, release: true }), /capability:stale/);
  assert.equal(f.counts().mutations, 1);
});

test('double application and a new preflight cannot enter a running update', { timeout: 10000 }, async () => {
  const f = fixture({ pauseMutation: true });
  const preview = await f.coordinator.preflight(request);
  const first = f.coordinator.apply({ token: preview.token, release: true });
  try {
    await Promise.race([f.enteredMutation.promise, first.then(() => {
      throw new Error('The update finished before reaching the paused mutation');
    })]);
    await assert.rejects(f.coordinator.apply({ token: preview.token, release: true }), /capability:busy/);
    await assert.rejects(f.coordinator.preflight(request), /capability:busy/);
  } finally {
    f.finishMutation.resolve();
    await first;
  }
  assert.equal(f.counts().mutations, 1);
  assert.equal(f.released.length, 1);
  assert.equal(f.restored.length, 1);
});

for (const scenario of ['busy', 'unknown'] as const) {
  test(`an unrelated ${scenario} session blocks runtime updates before interruption`, async () => {
    const f = fixture({ workers: [{ used: true }, scenario === 'busy'
      ? { used: false, busy: true } : { used: false, disconnected: true }] });
    const preview = await f.coordinator.preflight(request);
    assert.equal(preview.readiness, 'blocked');
    assert.ok(preview.blockers.includes(scenario === 'busy' ? 'session-busy' : 'runtime-ownership-unknown'));
    await assert.rejects(f.coordinator.apply({ token: preview.token, release: true }), /capability:operation-denied/);
    assert.deepEqual(f.released, []);
    assert.equal(f.counts().mutations, 0);
  });
}

test('partial release restores every confirmed lease without restarting failed or untouched workers', async () => {
  const f = fixture({ workers: [{}, {}, {}, {}], failReleaseAt: 2 });
  const preview = await f.coordinator.preflight(request);
  const result = await f.coordinator.apply({ token: preview.token, release: true });
  assert.deepEqual(f.released, f.workers.slice(0, 2).map(worker => worker.id));
  assert.deepEqual(f.restored, f.released);
  assert.equal(f.workers[2].status, 'disconnected');
  assert.equal(f.workers[3].status, 'connected');
  assert.equal(f.counts().mutations, 0);
  assert.equal(result.installation, 'unchanged');
  assert.equal(result.phase, 'attention');
  assert.match(result.error!, /capability:release-unconfirmed/);
  assert.deepEqual(result.sessions.map(session => session.restoration), ['restored', 'restored', 'unknown', 'untouched']);
});

for (const checkpoint of ['before-restoration', 'between-restorations'] as const) {
  test(`${checkpoint} record failure cannot skip remaining runtime restoration`, async () => {
    const f = fixture({ workers: [{}, {}] });
    const persist = f.state.persist.bind(f.state);
    let failed = false;
    f.state.persist = async () => {
      await persist();
      if (!failed && f.state.operation?.phase === 'restoring'
        && (checkpoint === 'before-restoration' ? f.restored.length === 0 : f.restored.length === 1)) {
        failed = true;
        throw new Error('ENOSPC');
      }
    };
    const preview = await f.coordinator.preflight(request);
    const result = await f.coordinator.apply({ token: preview.token, release: true });
    assert.equal(failed, true, 'The intended persistence failure was exercised');
    assert.deepEqual(f.restored, f.workers.map(worker => worker.id));
    assert.ok(f.workers.every(worker => worker.status === 'connected' && !worker.mutating));
    assert.ok(result.sessions.every(session => session.restoration === 'restored'));
    assert.equal(result.installation, 'committed');
    assert.ok(result.warnings.includes('capability:update-operation-record-failed'));
    assert.equal(f.locked(), false);
  });
}

for (const removal of [false, true]) {
  test(`${removal ? 'removal' : 'update'} records safe reasons and restores unaffected peers`, async () => {
    const privateDetail = 'C:/private/project/auth.json';
    const restoreFailures = [
      new RuntimeUpdateRestoreError('history', { cause: new Error(privateDetail) }),
      new RuntimeUpdateRestoreError('model'),
      Object.assign(new Error(`capability:runtime-open ${privateDetail}`), { code: 'runtime-open' }),
    ];
    await storedRecord({ version: 1, operation: operation() }, async (f, root) => {
      const preview = await f.coordinator.preflight(request);
      const result = await f.coordinator.apply({ token: preview.token, release: true });
      assert.deepEqual(f.restored, f.workers.map(worker => worker.id));
      assert.deepEqual(result.sessions.map(item => [item.restoration, item.restorationFailure]), [
        ['failed', 'history'], ['failed', 'model'], ['failed', 'unconfirmed'], ['restored', undefined],
      ]);
      assert.equal(result.installation, 'committed');
      assert.equal(result.phase, 'attention');
      assert.equal(result.error, undefined, 'The package mutation succeeded');
      const kind = removal ? 'removal' : 'update';
      const disk = await readFile(join(root, 'desktop-plugins', `${kind}-operation.json`), 'utf8');
      const diagnostics = await readFile(join(root, 'desktop-plugins', `${kind}-restoration-diagnostics.json`), 'utf8');
      assert.ok([disk, diagnostics, JSON.stringify(result)].every(value => !value.includes(privateDetail)));
      assert.deepEqual(JSON.parse(disk), { version: 1, operation: {
        id: preview.token, pluginId: request.id, version: '2.0.0', phase: 'attention', installation: 'committed', warnings: [],
        sessions: f.workers.map((worker, index) => ({
          runtimeId: worker.id, sessionId: worker.state!.sessionId, name: worker.state!.sessionName, status: 'idle',
          restoration: index < 3 ? 'failed' : 'restored',
        })),
      } }, 'The previous build strictly validates this journal before selecting a plugin');
      assert.deepEqual(JSON.parse(diagnostics), {
        version: 1, operationId: result.id,
        failures: ['history', 'model', 'unconfirmed'].map((code, index) => ({
          runtimeId: f.workers[index].id, sessionId: f.workers[index].state!.sessionId, code,
        })),
      });
      assert.deepEqual(await fixture({ root, workers: [], removal }).coordinator.latest(request.id), result);
      assert.equal(f.counts().mutations, 1, 'Recovery never reapplies the package mutation');
    }, { workers: [{}, {}, {}, {}], realPersistence: true, removal, restoreFailures });
  });
}

for (const remote of [false, true]) {
  test(`a later connection updates details without rewriting history${remote ? ' or confirming remote forwarding' : ''}`, async () => {
    const f = fixture({ workers: [{ remote }], remoteHandoff: remote,
      restoreFailures: [new RuntimeUpdateRestoreError('runtime-open')] });
    const preview = await f.coordinator.preflight(request);
    const result = await f.coordinator.apply({ token: preview.token, release: true });
    const original = f.workers[0];
    const timing = { processReadyMs: 1, sessionRestoreMs: 1, snapshotMs: 1, modelRestoreMs: 1, totalMs: 4 };
    const replacement: SessionRuntime = { ...original, id: randomUUID(), status: 'connected',
      mutating: false, startup: undefined, startupTiming: undefined };
    const workers = f.pool.workers;
    workers.delete(original.id);
    workers.set(replacement.id, replacement);
    assert.equal((await f.coordinator.latest(request.id))?.sessions[0].restoration, 'failed', 'Startup must finish first');
    replacement.startupTiming = timing;
    replacement.state = { ...original.state!, sessionId: randomUUID() };
    assert.equal((await f.coordinator.latest(request.id))?.sessions[0].restoration, 'failed', 'A different chat is not recovery');
    replacement.state = original.state;
    const current = await f.coordinator.latest(request.id);
    assert.equal(current?.sessions[0].restoration, 'reconnected');
    assert.equal(current?.sessions[0].restorationFailure, undefined);
    assert.equal(current?.phase, remote ? 'attention' : 'done');
    assert.equal(current?.sessions[0].remote, remote ? 'not-restored' : undefined);
    assert.equal(f.state.operation?.sessions[0].restoration, 'failed');
    assert.equal(f.state.operation?.sessions[0].restorationFailure, 'runtime-open');
    assert.equal(result.sessions[0].restoration, 'failed');
    workers.delete(replacement.id);
    assert.equal((await f.coordinator.latest(request.id))?.sessions[0].restoration, 'reconnected');
    assert.equal(f.counts().mutations, 1);
  });
}

test('the main-process lock remains held from first interruption through the last restoration', async () => {
  const f = fixture({ workers: [{}, {}] });
  const preview = await f.coordinator.preflight(request);
  const result = await f.coordinator.apply({ token: preview.token, release: true });
  assert.equal(result.phase, 'done');
  assert.equal(f.events.filter(event => event.kind === 'acquire').length, 1);
  assert.equal(f.events.filter(event => event.kind === 'unlock').length, 1);
  const guarded = f.events.filter(event => ['release', 'mutation', 'guard-released', 'restore'].includes(event.kind)
    || event.kind === 'persist' && event.phase === 'restoring');
  assert.ok(guarded.length >= 6);
  assert.ok(guarded.every(event => event.locked), JSON.stringify(guarded));
  assert.ok(f.events.findIndex(event => event.kind === 'unlock')
    > f.events.map(event => event.kind).lastIndexOf('restore'));
  assert.equal(f.locked(), false);
  assert.equal(f.gate.active, false);
});

test('proven data-only theme updates do not observe or interrupt busy or unknown runtimes', async () => {
  const f = fixture({ scope: 'theme', workers: [{ used: false, busy: true }, { disconnected: true }] });
  const preview = await f.coordinator.preflight(request);
  assert.equal(preview.readiness, 'ready');
  assert.deepEqual(preview.sessions, []);
  assert.deepEqual(preview.blockers, []);
  const result = await f.coordinator.apply({ token: preview.token, release: false });
  assert.equal(result.phase, 'done');
  assert.equal(result.installation, 'committed');
  assert.equal(f.counts().queries, 0);
  assert.equal(f.counts().mutations, 1);
  assert.deepEqual(f.released, []);
  assert.deepEqual(f.restored, []);
  assert.equal(f.events.some(event => ['acquire', 'idle', 'update-idle'].includes(event.kind)), false);
});

function operation(phase: PluginUpdateOperation['phase'] = 'done'): PluginUpdateOperation {
  return {
    id: randomUUID(), pluginId: request.id, version: '2.0.0', phase,
    installation: 'committed', warnings: [],
    sessions: [{ runtimeId: randomUUID(), sessionId: randomUUID(), name: 'Conversation',
      status: 'idle', restoration: 'restored' }],
  };
}

async function storedRecord(record: unknown, action: (f: ReturnType<typeof fixture>, root: string) => Promise<void>,
  config: Parameters<typeof fixture>[0] = { workers: [] }) {
  const temporary = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(join(temporary, 'dfsc-plugin-update-coordinator-')));
  try {
    await mkdir(join(root, 'desktop-plugins'));
    await writeFile(join(root, 'desktop-plugins', config.removal ? 'removal-operation.json' : 'update-operation.json'),
      JSON.stringify(record));
    await action(fixture({ ...config, root }), root);
  } finally {
    assert.equal(dirname(root), temporary);
    await rm(root, { recursive: true, force: true });
  }
}

function restorationDiagnostics(saved: PluginUpdateOperation, code = 'permission') {
  return { version: 1, operationId: saved.id, failures: saved.sessions.filter(item => item.restoration === 'failed')
    .map(({ runtimeId, sessionId }) => ({ runtimeId, sessionId, code })) };
}

test('a saved update failure is reconciled when its exact conversation is usable', async () => {
  const saved = operation('attention');
  saved.sessions[0].restoration = 'failed';
  await storedRecord({ version: 1, operation: saved }, async (f, root) => {
    const diagnosticsPath = join(root, 'desktop-plugins/update-restoration-diagnostics.json');
    const diagnostics = restorationDiagnostics(saved);
    await writeFile(diagnosticsPath, JSON.stringify(diagnostics));
    assert.equal((await f.coordinator.latest(request.id))?.sessions[0].restorationFailure, 'permission');
    const worker = f.workers[0];
    worker.state = { ...worker.state!, sessionId: saved.sessions[0].sessionId };
    worker.startupTiming = { processReadyMs: 1, sessionRestoreMs: 1, snapshotMs: 1, modelRestoreMs: 1, totalMs: 4 };
    worker.startup = undefined;
    const current = await f.coordinator.latest(request.id);
    assert.equal(current?.phase, 'done');
    assert.equal(current?.sessions[0].restoration, 'reconnected');
    assert.equal(current?.sessions[0].restorationFailure, undefined);
    assert.equal(f.counts().mutations, 0);
    assert.deepEqual(JSON.parse(await readFile(join(root, 'desktop-plugins/update-operation.json'), 'utf8')),
      { version: 1, operation: saved });
    assert.deepEqual(JSON.parse(await readFile(diagnosticsPath, 'utf8')), diagnostics);
  }, { workers: [{}] });
});

for (const [name, bytes] of [
  ['stale operation', (record) => JSON.stringify({ ...record, operationId: randomUUID() })],
  ['unknown version', (record) => JSON.stringify({ ...record, version: 2 })],
  ['malformed JSON', () => '{"failures":'],
  ['oversized record', () => ' '.repeat(65537)],
  ['wrong runtime', (record) => JSON.stringify({ ...record,
    failures: [record.failures[0], { ...record.failures[1], runtimeId: randomUUID() }] })],
  ['wrong conversation', (record) => JSON.stringify({ ...record,
    failures: [record.failures[0], { ...record.failures[1], sessionId: randomUUID() }] })],
  ['restored row', (record, op) => JSON.stringify({ ...record,
    failures: [record.failures[0], { ...record.failures[1], runtimeId: op.sessions[2].runtimeId, sessionId: op.sessions[2].sessionId }] })],
  ['duplicate row', (record) => JSON.stringify({ ...record, failures: [record.failures[0], record.failures[0]] })],
  ['unknown reason', (record) => JSON.stringify({ ...record,
    failures: [record.failures[0], { ...record.failures[1], code: 'injected' }] })],
  ['private detail', (record) => JSON.stringify({ ...record,
    failures: [record.failures[0], { ...record.failures[1], path: 'C:/private' }] })],
] satisfies [string, (record: ReturnType<typeof restorationDiagnostics>, op: PluginUpdateOperation) => string][]) {
  test(`${name} diagnostics do not hide or partially modify a saved removal result`, async () => {
    const saved = operation('attention');
    saved.sessions[0].restoration = 'failed';
    saved.sessions.push({ ...operation().sessions[0], restoration: 'failed' }, operation().sessions[0]);
    await storedRecord({ version: 1, operation: saved }, async (f, root) => {
      await writeFile(join(root, 'desktop-plugins/removal-restoration-diagnostics.json'), bytes(restorationDiagnostics(saved), saved));
      assert.deepEqual(await f.coordinator.latest(request.id), saved);
      assert.equal(await f.coordinator.latest('another-plugin'), null);
    }, { workers: [], removal: true });
  });
}

test('unwritable diagnostics leave removal progress and the canonical operation intact', async () => {
  await storedRecord({ version: 1, operation: operation() }, async (f, root) => {
    await mkdir(join(root, 'desktop-plugins/removal-restoration-diagnostics.json'));
    const preview = await f.coordinator.preflight(request);
    const result = await f.coordinator.apply({ token: preview.token, release: true });
    assert.equal(result.phase, 'attention');
    assert.equal(result.installation, 'committed');
    assert.equal(result.sessions[0].restorationFailure, 'permission');
    assert.deepEqual(result.warnings, []);
    const canonical = structuredClone(result);
    delete canonical.sessions[0].restorationFailure;
    assert.deepEqual(await fixture({ root, workers: [], removal: true }).coordinator.latest(request.id), canonical);
  }, { workers: [{}], realPersistence: true, removal: true, restoreFailures: [new RuntimeUpdateRestoreError('permission')] });
});

for (const [name, normalized] of [
  ['\u7814\u7a76\n\u6807\u9898\t\u540e\u7eed', '\u7814\u7a76 \u6807\u9898 \u540e\u7eed'],
  ['\u0000\u0001\t\n\u007f', undefined],
  [' \t \n ', undefined],
] as const) {
  test(`normalized session display names survive a real persisted roundtrip (${JSON.stringify(name)})`, async () => {
    await storedRecord({ version: 1, operation: operation() }, async (f, root) => {
      const worker = f.workers[0];
      worker.state!.sessionName = name;
      const preview = await f.coordinator.preflight(request);
      assert.equal(preview.sessions[0].name, normalized ?? worker.state!.sessionId);
      const result = await f.coordinator.apply({ token: preview.token, release: true });
      assert.equal(result.phase, 'done');
      assert.equal(worker.state!.sessionName, name, 'Display normalization does not rename the actual session');
      const reopened = fixture({ root, workers: [] });
      assert.deepEqual(await reopened.coordinator.latest(request.id), result);
    }, { workers: [{}], realPersistence: true });
  });
}

test('successful update warning displays survive a real persisted roundtrip', async () => {
  const serviceWarning = `MCP declarations saved for ${Array.from({ length: 20 }, (_, index) =>
    `server-${index}-${'x'.repeat(24)}`).join(', ')}; the server starts after Step restarts.`;
  const warnings = [serviceWarning, ' First line\nSecond\tline\r ', '', '\u0000 \t\n', 'Existing safe warning'];
  await storedRecord({ version: 1, operation: operation() }, async (f, root) => {
    const preview = await f.coordinator.preflight(request);
    const result = await f.coordinator.apply({ token: preview.token, release: true });
    assert.equal(result.phase, 'done');
    assert.deepEqual(result.warnings, [serviceWarning.slice(0, 500), 'First line Second line', 'Existing safe warning']);
    assert.equal(warnings[0], serviceWarning, 'Display limits do not modify the source warning list');
    assert.deepEqual(await fixture({ root, workers: [] }).coordinator.latest(request.id), result);
  }, { workers: [{}], realPersistence: true, warnings });
});

for (const failedRecord of [false, true]) {
  test(`persisted warnings stay bounded with a full source list (record failure: ${failedRecord})`, async () => {
    const warnings = Array.from({ length: 101 }, (_, index) => `Source warning ${index}`);
    await storedRecord({ version: 1, operation: operation() }, async (f, root) => {
      const persist = f.state.persist.bind(f.state);
      let failed = false;
      f.state.persist = async () => {
        if (failedRecord && !failed && f.state.operation?.phase === 'restoring') {
          failed = true;
          throw new Error('ENOSPC');
        }
        await persist();
      };
      const preview = await f.coordinator.preflight(request);
      const result = await f.coordinator.apply({ token: preview.token, release: true });
      assert.equal(result.phase, 'done');
      assert.equal(result.warnings.length, 100);
      assert.deepEqual(result.warnings, failedRecord
        ? [...warnings.slice(0, 99), 'capability:update-operation-record-failed'] : warnings.slice(0, 100));
      assert.equal(failed, failedRecord);
      assert.deepEqual(await fixture({ root, workers: [] }).coordinator.latest(request.id), result);
    }, { workers: [{}], realPersistence: true, warnings });
  });
}

for (const historical of ['terminal', 'invalid'] as const) {
  test(`a delayed ${historical} record read cannot replace a newly started operation`, { timeout: 10000 }, async () => {
    const saved = operation();
    saved.version = '1.0.0';
    const record = { version: historical === 'invalid' ? 2 : 1, operation: saved };
    await storedRecord(record, async f => {
      const preview = await f.coordinator.preflight(request);
      const reading = f.coordinator.latest(request.id);
      const applying = f.coordinator.apply({ token: preview.token, release: true });
      try {
        await f.enteredMutation.promise;
        const current = await reading;
        assert.equal(current?.id, preview.token);
        assert.equal(current?.version, preview.version);
        assert.equal(current?.phase, 'applying');
      } finally {
        f.finishMutation.resolve();
        await applying;
      }
      const result = await applying;
      assert.equal(result.id, preview.token);
      assert.equal(result.version, preview.version);
      assert.equal(result.installation, 'committed');
      assert.equal(result.phase, 'done');
      assert.deepEqual(f.restored, f.workers.map(worker => worker.id));
      assert.ok(f.workers.every(worker => worker.status === 'connected' && !worker.mutating));
    }, { workers: [{}, {}], pauseMutation: true });
  });
}

test('a delayed diagnostics read cannot replace a newly started operation', { timeout: 10000 }, async () => {
  const saved = operation('attention');
  saved.sessions[0].restoration = 'failed';
  await storedRecord({ version: 1, operation: saved }, async (f, root) => {
    await writeFile(join(root, 'desktop-plugins/update-restoration-diagnostics.json'), JSON.stringify(restorationDiagnostics(saved)));
    const enteredRead = deferred(), finishRead = deferred();
    const read = f.state.readRestorationDiagnostics.bind(f.state);
    f.state.readRestorationDiagnostics = async operation => {
      enteredRead.resolve();
      await finishRead.promise;
      await read(operation);
    };
    const preview = await f.coordinator.preflight(request);
    const reading = f.coordinator.latest(request.id);
    await enteredRead.promise;
    const applying = f.coordinator.apply({ token: preview.token, release: true });
    try {
      await f.enteredMutation.promise;
      finishRead.resolve();
      const current = await reading;
      assert.equal(current?.id, preview.token);
      assert.equal(current?.phase, 'applying');
      assert.equal(current?.sessions[0].restorationFailure, undefined);
    } finally {
      finishRead.resolve();
      f.finishMutation.resolve();
      await applying;
    }
  }, { workers: [{}], pauseMutation: true });
});

for (const phase of ['done', 'attention'] as const) {
  test(`legacy terminal ${phase} records without failure codes remain readable`, async () => {
    const saved = operation(phase);
    if (phase === 'attention') {
      saved.sessions[0].restoration = 'failed';
      saved.error = 'capability:operation-failed';
    }
    await storedRecord({ version: 1, operation: saved }, async f => {
      assert.deepEqual(await f.coordinator.latest(request.id), saved);
      assert.equal(await f.coordinator.latest('another-plugin'), null);
      assert.deepEqual(f.restored, []);
      assert.equal(f.counts().mutations, 0);
    });
  });
}

for (const phase of ['releasing', 'applying', 'restoring'] as const) {
  test(`interrupted ${phase} records do not replay consent or claim confirmed restoration`, async () => {
    const saved = operation(phase);
    if (phase === 'restoring') saved.sessions[0].restoration = 'failed';
    await storedRecord({ version: 1, operation: saved }, async (f, root) => {
      if (phase === 'restoring') await writeFile(join(root, 'desktop-plugins/update-restoration-diagnostics.json'),
        JSON.stringify(restorationDiagnostics(saved, 'session-identity')));
      const loaded = await f.coordinator.latest(request.id);
      assert.equal(loaded?.id, saved.id);
      assert.equal(loaded?.phase, 'attention');
      assert.equal(loaded?.installation, 'unknown');
      assert.equal(loaded?.error, 'capability:update-operation-interrupted');
      assert.ok(loaded?.sessions.every(session => session.restoration === 'unknown' && session.restorationFailure === undefined));
      assert.deepEqual(JSON.parse(await readFile(join(root, 'desktop-plugins/update-operation.json'), 'utf8')),
        { version: 1, operation: saved });
      assert.deepEqual(f.restored, []);
      assert.equal(f.counts().mutations, 0);
      assert.equal(f.locked(), false);
    });
  });
}

for (const [name, alter] of [
  ['unknown record version', (record: any) => { record.version = 2; }],
  ['unknown phase', (record: any) => { record.operation.phase = 'invented'; }],
  ['invalid installation fact', (record: any) => { record.operation.installation = 'installed-maybe'; }],
  ['non-string version', (record: any) => { record.operation.version = {}; }],
  ['null session', (record: any) => { record.operation.sessions = [null]; }],
  ['unknown restoration state', (record: any) => { record.operation.sessions[0].restoration = 'invented'; }],
  ['non-v1 row field', (record: any) => {
    Object.assign(record.operation.sessions[0], { restoration: 'failed', restorationFailure: 'history' });
  }],
  ['non-string warning', (record: any) => { record.operation.warnings = [{ secret: 'not-for-renderer' }]; }],
  ['unexpected private data', (record: any) => { record.operation.secret = 'not-for-renderer'; }],
] as const) {
  test(`persisted ${name} is rejected before projection to the renderer`, async () => {
    const record = { version: 1, operation: operation() };
    alter(record);
    await storedRecord(record, async f => {
      await assert.rejects(f.coordinator.latest(request.id), /capability:update-recovery-required/);
      assert.deepEqual(f.restored, []);
      assert.equal(f.counts().mutations, 0);
    });
  });
}
