import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { optionalFile, writePrivateJson } from './plugin-files.mjs';
import type { PluginUpdateCompatibility, PluginUpdateOperation, PluginUpdatePreflight, PluginUpdateRequest,
  PluginUpdateSession } from '../src/plugin-update';
import { pluginUpdateSessionReasons } from '../src/plugin-update';
import { RuntimeIdleError, runtimeUpdateTarget, sameRuntimeUpdateTarget, type SessionRuntime, type SessionRuntimes,
  type RuntimeUpdateLease, type RuntimeUpdateTarget } from './session-runtimes';
import { assertPluginUnused, inspectPluginHolding } from './plugin-ownership';
import type { CapabilityGuard } from './capability-policy';
import type { CapabilityGate } from './capability-gate';
import type { RemoteMaintenanceLease, RemoteManager } from './remote-manager-core';

type Checked = PluginUpdateCompatibility & { stamp: string; identity: string; version: string; scope: 'runtime' | 'theme' };
type Observation = { sessions: PluginUpdateSession[]; affected: RuntimeUpdateTarget[]; blockers: string[] };
type ObservationRow = { session?: PluginUpdateSession; target?: RuntimeUpdateTarget; blocker?: string };
type Preview = { input: PluginUpdateRequest; checked: Checked; observation: Observation; expires: number };
const copy = <T>(value: T): T => structuredClone(value);
const failure = (error: unknown) => /capability:[a-z-]+/u.exec(String(error))?.[0] ?? 'capability:operation-failed';
const text = (value: unknown, max: number) => typeof value === 'string' && value.length > 0
  && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
const displayText = (value: string, max: number) => value.replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim().slice(0, max);
const recordValid = (value: any): value is PluginUpdateOperation => {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['id', 'pluginId', 'version', 'phase', 'installation', 'sessions', 'warnings', 'error'].includes(key))
    || !text(value.id, 128) || !text(value.pluginId, 128) || !text(value.version, 80)
    || !['releasing', 'applying', 'restoring', 'done', 'attention'].includes(value.phase)
    || !['unchanged', 'committed', 'unknown'].includes(value.installation)
    || !Array.isArray(value.sessions) || value.sessions.length > 100
    || !Array.isArray(value.warnings) || value.warnings.length > 100
    || value.warnings.some((item: unknown) => !text(item, 500))
    || value.error !== undefined && (typeof value.error !== 'string' || !/^capability:[a-z-]+$/u.test(value.error))) return false;
  const ids = new Set<string>();
  for (const item of value.sessions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)
      || Object.keys(item).some(key => !['runtimeId', 'sessionId', 'name', 'status', 'reason', 'restoration', 'remotePause', 'remote'].includes(key))
      || !text(item.runtimeId, 128) || item.sessionId !== undefined && !text(item.sessionId, 128)
      || !text(item.name, 120) || !['idle', 'busy', 'unknown'].includes(item.status)
      || item.reason !== undefined && !pluginUpdateSessionReasons.includes(item.reason)
      || item.remotePause !== undefined && item.remotePause !== true
      || item.remote !== undefined && (!item.remotePause || !['paused', 'restored', 'not-restored'].includes(item.remote))
      || !['pending', 'restored', 'failed', 'unknown', 'untouched'].includes(item.restoration) || ids.has(item.runtimeId)) return false;
    ids.add(item.runtimeId);
  }
  return true;
};

export class PluginUpdateCoordinator<Request extends { id: string } = PluginUpdateRequest> {
  private previews = new Map<string, Omit<Preview, 'input'> & { input: Request }>();
  private operation?: PluginUpdateOperation;
  private running = false;
  constructor(private options: {
    root: string; pool: SessionRuntimes; gate: CapabilityGate;
    check(input: Request): Promise<Checked>;
    mutate(input: Request, guard: CapabilityGuard, checked: Checked): Promise<{ warnings: string[] }>;
    assertAvailable(): void;
    acquire(): () => void;
    external(worker: SessionRuntime): boolean;
    canRestore(): boolean;
    restore(lease: RuntimeUpdateLease): Promise<void>;
    remote?: Pick<RemoteManager, 'maintenanceBlocker' | 'pauseForMaintenance'>;
    refreshed(): Promise<void>;
    releaseSupported?: boolean;
    recordName?: 'update-operation.json' | 'removal-operation.json';
    mutationFailureUncertain?: boolean;
  }) {}
  private async observe(id: string, scope: Checked['scope']): Promise<Observation> {
    if (scope === 'theme') return { sessions: [], affected: [], blockers: [] };
    const { pool } = this.options;
    const releaseSupported = this.options.releaseSupported ?? process.platform === 'win32';
    const targets = [...pool.workers.values()].map(runtimeUpdateTarget);
    const draining = pool.hasUnreleasedTransports;
    const rows = await Promise.all(targets.map(async (target): Promise<ObservationRow> => {
      const { worker, sessionId } = target;
      const holding = await inspectPluginHolding(pool, target, id);
      const affected = holding === 'held' || holding === 'cleanup-unconfirmed';
      const name = displayText(String(worker.state?.sessionName || basename(worker.cwd) || sessionId || worker.id), 120);
      const row = { runtimeId: worker.id, sessionId, name: name || (sessionId || worker.id).slice(0, 120) };
      const issue = (status: PluginUpdateSession['status'], reason: PluginUpdateSession['reason'], blocker: string) =>
        ({ session: { ...row, status, reason }, blocker });
      if (holding === 'unknown') return issue('unknown', 'ownership-unknown', 'runtime-ownership-unknown');
      if (holding === 'starting') return issue('unknown', 'plugin-starting', 'runtime-plugin-starting');
      if (this.options.external(worker)) return issue('busy', 'external', 'runtime-protected');
      const remotePause = affected && worker.remoteAttached === true;
      if (worker.pendingUI.size) return issue('busy', 'pending-approval', 'session-busy');
      if (worker.queued || worker.state?.pendingMessageCount) return issue('busy', 'queued-input', 'session-busy');
      const busy = () => issue('busy', affected ? 'target-runtime-busy' : 'shared-runtime-busy', 'session-busy');
      if (worker.operations || worker.mutating || worker.stopping) return busy();
      try { await pool.assertIdle(worker, { stopHost: affected, allowRemote: !affected, previewRemotePause: remotePause,
        resources: true, verifyState: true }); }
      catch (error) {
        return pool.isUpdateTargetCurrent(target) && worker.status === 'connected' && error instanceof RuntimeIdleError
          ? busy() : issue('unknown', 'runtime-state-unknown', 'runtime-state-unknown');
      }
      if (!affected) return {};
      if (!releaseSupported)
        return issue('unknown', holding === 'cleanup-unconfirmed' ? 'cleanup-unconfirmed' : 'release-unsupported', 'release-unsupported');
      try { pool.assertUpdateRestorable(worker); }
      catch { return issue('unknown', 'history-unavailable', 'runtime-history-unavailable'); }
      if (remotePause && !this.options.remote) return issue('busy', 'remote-attached', 'runtime-protected');
      const remoteBlocker = remotePause && this.options.remote?.maintenanceBlocker(worker);
      if (remoteBlocker) return issue('busy', remoteBlocker, remoteBlocker === 'remote-unavailable'
        ? 'remote-maintenance-unavailable' : 'session-busy');
      const session: PluginUpdateSession = { ...row, status: 'idle',
        ...(remotePause ? { remotePause: true as const } : {}),
        ...(holding === 'cleanup-unconfirmed' ? { reason: 'cleanup-unconfirmed' } : {}) };
      return { session, target };
    }));
    const sessions = rows.flatMap(row => row.session ? [row.session] : []);
    const affected = rows.flatMap(row => row.target ? [row.target] : []);
    const blockers = rows.flatMap(row => row.blocker ? [row.blocker] : []);
    if (draining || pool.hasUnreleasedTransports) blockers.push('runtime-cleanup-unconfirmed');
    if (targets.length !== pool.workers.size || targets.some(target => !pool.isUpdateTargetCurrent(target))) blockers.push('runtime-changed');
    return { sessions, affected, blockers: [...new Set(blockers)] };
  }
  async preflight(input: Request): Promise<PluginUpdatePreflight> {
    this.options.assertAvailable();
    if (this.running || this.options.gate.active) throw new Error('capability:busy');
    const checked = await this.options.check(input);
    const observation = await this.observe(input.id, checked.scope);
    const token = randomUUID();
    for (const [key, value] of this.previews) if (value.expires < Date.now()) this.previews.delete(key);
    if (this.previews.size >= 32) this.previews.delete(this.previews.keys().next().value!);
    this.previews.set(token, { input: { ...input }, checked, observation, expires: Date.now() + 120000 });
    return { token, pluginId: input.id, version: checked.version, status: checked.status, changes: checked.changes,
      readiness: checked.status !== 'compatible' || observation.blockers.length ? 'blocked'
        : observation.affected.length ? 'needs-release' : 'ready', sessions: observation.sessions, blockers: observation.blockers };
  }
  private async persist() {
    await writePrivateJson(this.options.root, this.options.recordName ?? 'update-operation.json', { version: 1, operation: this.operation });
  }
  private async persistProgress() {
    try { await this.persist(); }
    catch {
      const warning = this.options.recordName === 'removal-operation.json'
        ? 'capability:removal-operation-record-failed' : 'capability:update-operation-record-failed';
      if (!this.operation!.warnings.includes(warning))
        this.operation!.warnings = [...this.operation!.warnings.slice(0, 99), warning];
    }
  }
  async latest(pluginId: string): Promise<PluginUpdateOperation | null> {
    if (typeof pluginId !== 'string' || pluginId.length > 128) throw new Error('capability:invalid-input');
    if (!this.operation) {
      const bytes = await optionalFile(this.options.root, `desktop-plugins/${this.options.recordName ?? 'update-operation.json'}`, 65536);
      if (!this.operation && bytes) {
        let record;
        const recordError = this.options.recordName === 'removal-operation.json'
          ? 'capability:removal-operation-record-invalid' : 'capability:update-recovery-required';
        try { record = JSON.parse(bytes.toString('utf8')); } catch { throw new Error(recordError); }
        const op = record?.operation;
        if (record?.version !== 1 || Object.keys(record).some(key => !['version', 'operation'].includes(key))
          || !recordValid(op)) throw new Error(recordError);
        // A prior process cannot attest restoration or replay a user's restart consent.
        this.operation = ['done', 'attention'].includes(op.phase) ? op : { ...op, phase: 'attention', installation: 'unknown',
          sessions: op.sessions.map((item: PluginUpdateOperation['sessions'][number]) => ({ ...item, restoration: 'unknown',
            ...(item.remote === 'paused' ? { remote: 'not-restored' } : {}) })),
          error: this.options.recordName === 'removal-operation.json'
            ? 'capability:removal-operation-interrupted' : 'capability:update-operation-interrupted' };
      }
    }
    return this.operation?.pluginId === pluginId ? copy(this.operation) : null;
  }
  async apply(input: { token: string; release: boolean }): Promise<PluginUpdateOperation> {
    if (!input || Object.keys(input).some(key => !['token', 'release'].includes(key)) || typeof input.token !== 'string'
      || typeof input.release !== 'boolean') throw new Error('capability:invalid-input');
    if (this.running) throw new Error('capability:busy');
    const preview = this.previews.get(input.token);
    this.previews.delete(input.token);
    if (!preview || preview.expires < Date.now()) throw new Error('capability:stale');
    if (preview.checked.status !== 'compatible' || preview.observation.blockers.length
      || preview.observation.affected.length && !input.release) throw new Error('capability:operation-denied');
    this.running = true;
    const leases: RuntimeUpdateLease[] = [];
    const remoteLeases = new Map<string, { target: RuntimeUpdateTarget; lease: RemoteMaintenanceLease }>();
    this.operation = { id: input.token, pluginId: preview.input.id, version: preview.checked.version,
      phase: 'releasing', installation: 'unchanged', sessions: preview.observation.sessions.map(session =>
        ({ ...session, restoration: 'pending' })), warnings: [] };
    try {
      await this.options.gate.run(async () => {
        let unlock: (() => void) | undefined;
        const guard: CapabilityGuard = async (policy, recheck) => {
          if (policy.scope !== preview.checked.scope) throw new Error('capability:stale');
          const release = await this.options.gate.guard(policy, {
            assertAvailable: () => this.options.assertAvailable(),
            acquireRuntime: () => {
              unlock ??= this.options.acquire();
              // The service ends its writer lease before restoration. The outer
              // operation retains the runtime barrier until every lease is handled.
              return () => {};
            },
            assertIdle: async () => {
              if ([...this.options.pool.workers.values()].some(this.options.external)) throw new Error('capability:runtime-protected');
              try { await this.options.pool.assertUpdateIdle(leases); }
              catch (error) {
                if (failure(error) !== 'capability:operation-failed') throw error;
                throw new Error(error instanceof RuntimeIdleError ? 'capability:session-busy' : 'capability:runtime-state-unknown');
              }
            },
            assertResource: async id => {
              // Recheck configuration before the first interruption, not only before disk commit.
              if (!recheck) throw new Error('capability:operation-denied');
              await recheck();
              if (policy.scope === 'theme') return;
              const current = await this.observe(id, preview.checked.scope);
              if (current.blockers.length) throw new Error(`capability:${current.blockers[0]}`);
              if (current.affected.length && !input.release || current.affected.length !== preview.observation.affected.length
                || current.affected.some(target => !preview.observation.affected.some(previous => sameRuntimeUpdateTarget(target, previous))
                  || Boolean(current.sessions.find(row => row.runtimeId === target.worker.id)?.remotePause)
                    !== Boolean(preview.observation.sessions.find(row => row.runtimeId === target.worker.id)?.remotePause)))
                throw new Error('capability:runtime-changed');
              await this.persist();
              await this.options.pool.releaseForUpdate(current.affected, leases, async target => {
                if (this.options.external(target.worker)) throw new Error('capability:runtime-protected');
                const holding = await inspectPluginHolding(this.options.pool, target, id);
                if (holding !== 'held' && holding !== 'cleanup-unconfirmed') throw new Error('capability:runtime-changed');
                const item = this.operation!.sessions.find(row => row.runtimeId === target.worker.id)!;
                if (Boolean(target.worker.remoteAttached) !== Boolean(item.remotePause))
                  throw new Error('capability:runtime-changed');
                if (item.remotePause) {
                  const lease = this.options.remote!.pauseForMaintenance(target.worker);
                  remoteLeases.set(target.worker.id, { target, lease });
                  item.remote = 'paused';
                  await lease.ready;
                  await this.persist();
                }
              });
              const released = new Set(leases.filter(lease => this.options.pool.isReleasedForUpdate(lease)).map(lease => lease.worker));
              if (released.size !== current.affected.length) throw new Error('capability:release-unconfirmed');
              await assertPluginUnused(id, this.options.pool, leases);
              this.operation!.phase = 'applying';
              await this.persist();
            },
          });
          if (policy.scope === 'theme') {
            this.operation!.phase = 'applying';
            try { await this.persist(); } catch (error) { release?.(); throw error; }
          }
          return release;
        };
        try {
          try {
            const result = await this.options.mutate(preview.input, guard, preview.checked);
            this.operation!.installation = 'committed';
            this.operation!.warnings = [...this.operation!.warnings, ...result.warnings]
              .map(warning => displayText(warning, 500)).filter(Boolean).slice(0, 100);
          } catch (error) {
            this.operation!.error = failure(error);
            if (!this.options.canRestore() || this.options.mutationFailureUncertain && this.operation!.phase === 'applying')
              this.operation!.installation = 'unknown';
          } finally {
            this.operation!.phase = 'restoring';
            await this.persistProgress();
            for (const lease of leases) {
              const item = this.operation!.sessions.find(session => session.runtimeId === lease.worker.id);
              if (!item) continue;
              if (!this.options.canRestore()) { item.restoration = 'unknown'; continue; }
              try { await this.options.restore(lease); item.restoration = 'restored'; }
              catch { item.restoration = 'failed'; }
              await this.persistProgress();
            }
            for (const item of this.operation!.sessions) {
              const paused = remoteLeases.get(item.runtimeId);
              if (!paused) continue;
              const { target, lease } = paused;
              const unchanged = item.restoration === 'pending' && this.options.pool.isUpdateTargetCurrent(target);
              const safe = this.operation!.installation !== 'unknown' && (item.restoration === 'restored' || unchanged);
              item.remote = await lease.finish(safe ? target.worker : undefined).catch(() => false) ? 'restored' : 'not-restored';
              await this.persistProgress();
            }
          }
        } finally { unlock?.(); }
      });
      await this.options.refreshed();
    } catch (error) {
      this.operation.error = failure(error);
      if (!this.options.canRestore()) this.operation.installation = 'unknown';
    } finally {
      for (const item of this.operation.sessions) {
        if (item.restoration !== 'pending') continue;
        const worker = this.options.pool.workers.get(item.runtimeId);
        item.restoration = worker?.status === 'connected' && worker.state?.sessionId === item.sessionId && !worker.mutating
          ? 'untouched' : 'unknown';
      }
      this.operation.phase = this.operation.error || this.operation.sessions.some(item => item.restoration !== 'restored' || item.remote === 'not-restored')
        ? 'attention' : 'done';
      await this.persistProgress();
      this.running = false;
    }
    return copy(this.operation);
  }
}
