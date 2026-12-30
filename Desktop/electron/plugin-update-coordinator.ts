import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { optionalFile, writePrivateJson } from './plugin-files.mjs';
import type { PluginUpdateCompatibility, PluginUpdateOperation, PluginUpdatePreflight, PluginUpdateRequest, PluginUpdateRestorationFailure,
  PluginUpdateSession } from '../src/plugin-update';
import { pluginUpdateRestorationFailures, pluginUpdateSessionReasons, pluginUpdateSessionRecovered } from '../src/plugin-update';
import { BackgroundCommandsRunningError, BackgroundCommandStateError, RuntimeIdleError, RuntimeUpdateRestoreError,
  runtimeUpdateTarget, sameRuntimeUpdateTarget, type SessionRuntime, type SessionRuntimes,
  type RuntimeUpdateLease, type RuntimeUpdateTarget } from './session-runtimes';
import { assertPluginUnused, inspectPluginHolding } from './plugin-ownership';
import type { CapabilityGuard } from './capability-policy';
import type { CapabilityGate } from './capability-gate';
import type { RemoteMaintenanceLease, RemoteManager } from './remote-manager-core';

type Checked = PluginUpdateCompatibility & { stamp: string; identity: string; version: string; scope: 'runtime' | 'theme';
  frontendRunning?: true; canClearStorage?: true; clearStorage?: true };
export type RemovalFrontendProgress = (phase: 'stopped' | 'writing' | 'intact') => void;
type Owner = { target: RuntimeUpdateTarget; remote: boolean };
type Observation = { sessions: PluginUpdateSession[]; affected: RuntimeUpdateTarget[]; owners: Owner[]; blockers: string[] };
type ObservationRow = { session?: PluginUpdateSession; target?: RuntimeUpdateTarget; owner?: Owner; blocker?: string };
type Preview<Request> = { input: Request; checked: Checked; observation: Observation; expires: number };
type Waiting<Request> = { preview: Preview<Request>; operation: PluginUpdateOperation; expires: number };
const waitMs = 30 * 60_000;
const idleBlockers = new Set(['session-busy', 'background-commands-running']);
const waitingBlockers = new Set([...idleBlockers, 'runtime-changed', 'runtime-plugin-starting']);
const retryBeforeRelease = new Set(['capability:busy', 'capability:session-busy', 'capability:background-commands-running', 'capability:scheduled-work']);
const restorationDiagnosticsLimit = 65536;
const copy = <T>(value: T): T => structuredClone(value);
const failure = (error: unknown) => /capability:[a-z-]+/u.exec(String(error))?.[0] ?? 'capability:operation-failed';
const restorationCode = (value: unknown): value is PluginUpdateRestorationFailure =>
  pluginUpdateRestorationFailures.some(code => code === value);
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
  private previews = new Map<string, Preview<Request>>();
  private operation?: PluginUpdateOperation;
  private reconnectObservation?: { operation: PluginUpdateOperation; sessionIds: Set<string> };
  private running = false;
  private waiting?: Waiting<Request>;
  private waitingResult?: PluginUpdateOperation;
  private checkingWait = false;
  constructor(private options: {
    root: string; pool: SessionRuntimes; gate: CapabilityGate;
    check(input: Request): Promise<Checked>;
    mutate(input: Request, guard: CapabilityGuard, checked: Checked, frontendProgress: RemovalFrontendProgress): Promise<{ warnings: string[] }>;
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
    now?: () => number;
  }) {}
  private now() { return this.options.now?.() ?? Date.now(); }
  private get releaseSupported() { return this.options.releaseSupported ?? process.platform === 'win32'; }
  private canWait(checked: Checked, observation: Observation) {
    return this.options.recordName === 'removal-operation.json' && checked.status === 'compatible' && !checked.frontendRunning
      && observation.blockers.length > 0 && observation.blockers.every(code => idleBlockers.has(code))
      && (this.releaseSupported || !observation.owners.length);
  }
  private async observe(id: string, scope: Checked['scope']): Promise<Observation> {
    if (scope === 'theme') return { sessions: [], affected: [], owners: [], blockers: [] };
    const { pool } = this.options;
    const targets = [...pool.workers.values()].map(runtimeUpdateTarget);
    const draining = pool.hasUnreleasedTransports;
    const rows = await Promise.all(targets.map(async (target): Promise<ObservationRow> => {
      const { worker, sessionId } = target;
      const holding = await inspectPluginHolding(pool, target, id);
      const affected = holding === 'held' || holding === 'cleanup-unconfirmed';
      const owner = affected ? { target, remote: worker.remoteAttached === true } : undefined;
      const name = displayText(String(worker.state?.sessionName || basename(worker.cwd) || sessionId || worker.id), 120);
      const row = { runtimeId: worker.id, sessionId, name: name || (sessionId || worker.id).slice(0, 120) };
      const issue = (status: PluginUpdateSession['status'], reason: PluginUpdateSession['reason'], blocker: string) =>
        ({ session: { ...row, status, reason, ...(owner?.remote && idleBlockers.has(blocker)
          && this.options.recordName === 'removal-operation.json' ? { remotePause: true as const } : {}) }, owner, blocker });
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
        if (pool.isUpdateTargetCurrent(target) && worker.status === 'connected') {
          if (error instanceof BackgroundCommandsRunningError)
            return issue('busy', 'background-commands-running', 'background-commands-running');
          if (error instanceof RuntimeIdleError && !(error instanceof BackgroundCommandStateError)) return busy();
        }
        return issue('unknown', 'runtime-state-unknown', 'runtime-state-unknown');
      }
      if (!affected) return {};
      if (!this.releaseSupported)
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
      return { session, target, owner };
    }));
    const sessions = rows.flatMap(row => row.session ? [row.session] : []);
    const affected = rows.flatMap(row => row.target ? [row.target] : []);
    const owners = rows.flatMap(row => row.owner ? [row.owner] : []);
    const blockers = rows.flatMap(row => row.blocker ? [row.blocker] : []);
    if (draining || pool.hasUnreleasedTransports) blockers.push('runtime-cleanup-unconfirmed');
    if (targets.length !== pool.workers.size || targets.some(target => !pool.isUpdateTargetCurrent(target))) blockers.push('runtime-changed');
    return { sessions, affected, owners, blockers: [...new Set(blockers)] };
  }
  async preflight(input: Request): Promise<PluginUpdatePreflight> {
    this.options.assertAvailable();
    if (this.running || this.options.gate.active) throw new Error('capability:busy');
    const checked = await this.options.check(input);
    const observation = await this.observe(input.id, checked.scope);
    const token = randomUUID();
    for (const [key, value] of this.previews) if (value.expires < this.now()) this.previews.delete(key);
    if (this.previews.size >= 32) this.previews.delete(this.previews.keys().next().value!);
    this.previews.set(token, { input: { ...input }, checked, observation, expires: this.now() + 120000 });
    return { token, pluginId: input.id, version: checked.version, status: checked.status, changes: checked.changes,
      readiness: checked.status !== 'compatible' || observation.blockers.length ? 'blocked'
        : observation.affected.length ? 'needs-release' : 'ready', sessions: observation.sessions, blockers: observation.blockers,
      ...(checked.frontendRunning && { frontendRunning: true }),
      ...(checked.canClearStorage && { canClearStorage: true }),
      ...(this.canWait(checked, observation) ? { canWaitForIdle: true } : {}) };
  }
  private waitToken(input: { token: string }) {
    if (!input || Object.keys(input).some(key => key !== 'token') || !text(input.token, 128))
      throw new Error('capability:invalid-input');
    return input.token;
  }
  private acceptedWait(token: string, clearStorage?: true) {
    if (this.waiting?.operation.id !== token) return;
    if (this.waiting.operation.clearStorage !== clearStorage) throw new Error('capability:operation-denied');
    return copy(this.waiting.operation);
  }
  async waitForRemoval(input: { token: string; clearStorage?: true }): Promise<PluginUpdateOperation> {
    if (!input || input.clearStorage !== undefined && input.clearStorage !== true) throw new Error('capability:invalid-input');
    const { clearStorage, ...request } = input;
    const token = this.waitToken(request);
    const existing = this.acceptedWait(token, clearStorage);
    if (existing) return existing;
    this.options.assertAvailable();
    if (this.waiting) throw new Error('capability:removal-already-waiting');
    if (this.running || this.options.gate.active) throw new Error('capability:busy');
    const preview = this.previews.get(token);
    if (!preview || preview.expires < this.now()) throw new Error('capability:stale');
    if (!this.canWait(preview.checked, preview.observation)) throw new Error('capability:operation-denied');
    if (clearStorage && !preview.checked.canClearStorage) throw new Error('capability:operation-denied');
    const previous = await this.latest(preview.input.id);
    if (previous?.installation === 'unknown') throw new Error('capability:removal-review-required');
    const concurrent = this.acceptedWait(token, clearStorage);
    if (concurrent) return concurrent;
    this.options.assertAvailable();
    if (this.waiting) throw new Error('capability:removal-already-waiting');
    if (this.running || this.options.gate.active) throw new Error('capability:busy');
    if (this.previews.get(token) !== preview || preview.expires < this.now()) throw new Error('capability:stale');
    this.previews.delete(token);
    if (clearStorage) preview.checked = { ...preview.checked, clearStorage };
    this.waiting = { preview, expires: this.now() + waitMs, operation: {
      id: token, pluginId: preview.input.id, version: preview.checked.version, phase: 'waiting',
      ...(clearStorage && { clearStorage }),
      installation: 'unchanged', sessions: preview.observation.sessions.map(item => ({ ...item, restoration: 'pending' })), warnings: [],
    } };
    return copy(this.waiting.operation);
  }
  private finishWaiting(waiting: Waiting<Request>, error?: string): PluginUpdateOperation {
    this.waiting = undefined;
    return this.waitingResult = { ...waiting.operation, phase: error ? 'attention' : 'cancelled', error,
      sessions: waiting.operation.sessions.map(item => ({ ...item, restoration: 'untouched' })) };
  }
  cancelRemovalWait(input: { token: string }): PluginUpdateOperation {
    const token = this.waitToken(input);
    if (this.waiting?.operation.id !== token) throw new Error('capability:removal-no-longer-waiting');
    return copy(this.finishWaiting(this.waiting));
  }
  async tickRemovalWait(): Promise<boolean> {
    const waiting = this.waiting;
    if (!waiting || this.checkingWait) return false;
    if (waiting.expires <= this.now()) { this.finishWaiting(waiting, 'capability:removal-wait-expired'); return false; }
    if (this.running || this.options.gate.active) return false;
    this.checkingWait = true;
    const { preview } = waiting;
    try {
      this.options.assertAvailable();
      const observation = await this.observe(preview.input.id, preview.checked.scope);
      if (this.waiting !== waiting) return false;
      if (observation.blockers.includes('runtime-changed')) return false;
      const newOwner = observation.owners.some(owner => !preview.observation.owners.some(approved =>
        sameRuntimeUpdateTarget(approved.target, owner.target) && approved.remote === owner.remote));
      if (newOwner) { this.finishWaiting(waiting, 'capability:runtime-changed'); return false; }
      waiting.operation.sessions = observation.sessions.map(item => ({ ...item, restoration: 'pending' }));
      if (observation.blockers.length) {
        const blocker = observation.blockers.find(code => !waitingBlockers.has(code));
        if (blocker) this.finishWaiting(waiting, `capability:${blocker}`);
        return false;
      }
      const checked = await this.options.check(preview.input);
      if (this.waiting !== waiting) return false;
      if (checked.status !== 'compatible' || checked.frontendRunning || checked.identity !== preview.checked.identity
        || preview.checked.clearStorage && !checked.canClearStorage
        || checked.stamp !== preview.checked.stamp || checked.scope !== preview.checked.scope
        || checked.version !== preview.checked.version) {
        this.finishWaiting(waiting, 'capability:stale'); return false;
      }
      if (waiting.expires <= this.now()) { this.finishWaiting(waiting, 'capability:removal-wait-expired'); return false; }
      this.options.assertAvailable();
      if (this.options.gate.active) return false;
      this.waiting = undefined;
      await this.execute({ token: waiting.operation.id, release: true }, { ...preview, observation }, waiting);
      return true;
    } catch (error) {
      if (this.waiting === waiting && !retryBeforeRelease.has(failure(error))) this.finishWaiting(waiting, failure(error));
      return false;
    } finally { this.checkingWait = false; }
  }
  private get restorationDiagnosticsName() {
    return this.options.recordName === 'removal-operation.json'
      ? 'removal-restoration-diagnostics.json' : 'update-restoration-diagnostics.json';
  }
  private async readRestorationDiagnostics(operation: PluginUpdateOperation) {
    if (operation.phase !== 'attention') return;
    const failed = new Map(operation.sessions.filter(item => item.restoration === 'failed').map(item => [item.runtimeId, item]));
    if (!failed.size) return;
    try {
      const bytes = await optionalFile(this.options.root, `desktop-plugins/${this.restorationDiagnosticsName}`, restorationDiagnosticsLimit);
      if (!bytes) return;
      const record = JSON.parse(bytes.toString('utf8'));
      if (record?.version !== 1 || record.operationId !== operation.id
        || Object.keys(record).some(key => !['version', 'operationId', 'failures'].includes(key))
        || !Array.isArray(record.failures) || !record.failures.length || record.failures.length > failed.size) return;
      const codes = new Map<string, PluginUpdateRestorationFailure>();
      for (const entry of record.failures) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)
          || Object.keys(entry).some(key => !['runtimeId', 'sessionId', 'code'].includes(key))
          || !restorationCode(entry.code) || codes.has(entry.runtimeId)) return;
        const row = failed.get(entry.runtimeId);
        if (!row || row.sessionId !== entry.sessionId) return;
        codes.set(entry.runtimeId, entry.code);
      }
      for (const [id, code] of codes) failed.get(id)!.restorationFailure = code;
    } catch { /* The canonical result does not depend on diagnostics. */ }
  }
  private async persist() {
    const { frontendStopped: _frontendStopped, ...operation } = this.operation!;
    // Older builds reject new fields in the shared mutation journal.
    const sessions = operation.sessions.map(({ restorationFailure: _failure, ...item }) => item);
    await writePrivateJson(this.options.root, this.options.recordName ?? 'update-operation.json', { version: 1, operation: { ...operation, sessions } });
    if (operation.phase !== 'attention') return;
    try {
      const failures = operation.sessions.flatMap(({ runtimeId, sessionId, restoration, restorationFailure: code }) =>
        restoration === 'failed' && restorationCode(code) ? [{ runtimeId, sessionId, code }] : []);
      if (!failures.length || failures.length > 100) return;
      const record = { version: 1, operationId: operation.id, failures };
      if (Buffer.byteLength(JSON.stringify(record)) < restorationDiagnosticsLimit)
        await writePrivateJson(this.options.root, this.restorationDiagnosticsName, record);
    } catch { /* A diagnostic write failure must not mark the mutation journal as failed. */ }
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
  private present(operation: PluginUpdateOperation) {
    if (this.options.recordName === 'removal-operation.json'
      || operation.installation !== 'committed' || operation.phase !== 'attention' || this.running) return copy(operation);

    // Observe later connections without rewriting the original update result.
    if (this.reconnectObservation?.operation !== operation)
      this.reconnectObservation = { operation, sessionIds: new Set() };
    const { sessionIds } = this.reconnectObservation;
    const ready = new Set([...this.options.pool.workers.values()]
      .filter(worker => worker.status === 'connected' && !worker.mutating && !worker.stopping && !worker.modelUnavailable
        && worker.startupTiming && (!worker.startup || worker.startup.targetBound && worker.startup.modelReady))
      .map(worker => worker.state?.sessionId));
    const result = copy(operation);
    for (const item of result.sessions) {
      if (item.restoration !== 'failed' || !item.sessionId) continue;
      if (ready.has(item.sessionId)) sessionIds.add(item.sessionId);
      if (sessionIds.has(item.sessionId)) {
        item.restoration = 'reconnected';
        delete item.restorationFailure;
      }
    }
    if (!result.error && result.sessions.some(item => item.restoration === 'reconnected')
      && result.sessions.every(item => pluginUpdateSessionRecovered(item)
      && item.remote !== 'paused' && item.remote !== 'not-restored')) result.phase = 'done';
    return result;
  }
  async latest(pluginId: string): Promise<PluginUpdateOperation | null> {
    if (typeof pluginId !== 'string' || pluginId.length > 128) throw new Error('capability:invalid-input');
    const waiting = () => this.waiting?.operation.pluginId === pluginId ? this.waiting.operation
      : this.waitingResult?.pluginId === pluginId ? this.waitingResult : undefined;
    const pending = waiting();
    if (pending) return copy(pending);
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
        if (op.phase === 'done' || op.phase === 'attention') {
          await this.readRestorationDiagnostics(op);
          if (!this.operation) this.operation = op;
        } else {
          this.operation = { ...op, phase: 'attention', installation: 'unknown', sessions: op.sessions.map(item => ({
            ...item, restoration: 'unknown', ...(item.remote === 'paused' ? { remote: 'not-restored' } : {}) })),
            error: this.options.recordName === 'removal-operation.json'
              ? 'capability:removal-operation-interrupted' : 'capability:update-operation-interrupted' };
        }
      }
    }
    const current = waiting() ?? (this.operation?.pluginId === pluginId ? this.operation : undefined);
    return current ? this.present(current) : null;
  }
  async apply(input: { token: string; release: boolean; closeFrontend?: true; clearStorage?: true }): Promise<PluginUpdateOperation> {
    if (!input || Object.keys(input).some(key => !['token', 'release', 'closeFrontend', 'clearStorage'].includes(key)) || typeof input.token !== 'string'
      || input.clearStorage !== undefined && (input.clearStorage !== true || this.options.recordName !== 'removal-operation.json')
      || typeof input.release !== 'boolean' || input.closeFrontend !== undefined && input.closeFrontend !== true)
      throw new Error('capability:invalid-input');
    if (this.waiting) throw new Error('capability:removal-already-waiting');
    if (this.running) throw new Error('capability:busy');
    const preview = this.previews.get(input.token);
    this.previews.delete(input.token);
    if (!preview || preview.expires < this.now()) throw new Error('capability:stale');
    if (preview.checked.status !== 'compatible' || preview.observation.blockers.length
      || input.clearStorage && !preview.checked.canClearStorage
      || input.closeFrontend !== preview.checked.frontendRunning
      || preview.observation.affected.length && !input.release) throw new Error('capability:operation-denied');
    if (input.clearStorage) preview.checked = { ...preview.checked, clearStorage: true };
    if (this.options.recordName === 'removal-operation.json') {
      const previous = await this.latest(preview.input.id);
      if (previous?.installation === 'unknown') throw new Error('capability:removal-review-required');
      if (this.waiting) throw new Error('capability:removal-already-waiting');
      if (this.running) throw new Error('capability:busy');
    }
    return this.execute(input, preview);
  }
  private async execute(input: { token: string; release: boolean }, preview: Preview<Request>, waiting?: Waiting<Request>) {
    this.running = true;
    if (this.waitingResult?.pluginId === preview.input.id) this.waitingResult = undefined;
    const leases: RuntimeUpdateLease[] = [];
    const remoteLeases = new Map<string, { target: RuntimeUpdateTarget; lease: RemoteMaintenanceLease }>();
    let releaseStarted = false;
    let writeUncertain = !preview.checked.frontendRunning;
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
                releaseStarted = true;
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
            const result = await this.options.mutate(preview.input, guard, preview.checked, phase => {
              if (phase === 'stopped') this.operation!.frontendStopped = true;
              else writeUncertain = phase === 'writing';
            });
            this.operation!.installation = 'committed';
            this.operation!.warnings = [...this.operation!.warnings, ...result.warnings]
              .map(warning => displayText(warning, 500)).filter(Boolean).slice(0, 100);
          } catch (error) {
            this.operation!.error = failure(error);
            if (!this.options.canRestore() || this.options.mutationFailureUncertain && writeUncertain && this.operation!.phase === 'applying')
              this.operation!.installation = 'unknown';
          } finally {
            this.operation!.phase = 'restoring';
            await this.persistProgress();
            for (const lease of leases) {
              const item = this.operation!.sessions.find(session => session.runtimeId === lease.worker.id);
              if (!item) continue;
              if (!this.options.canRestore()) { item.restoration = 'unknown'; continue; }
              try { await this.options.restore(lease); item.restoration = 'restored'; }
              catch (error) {
                item.restoration = 'failed';
                item.restorationFailure = error instanceof RuntimeUpdateRestoreError && restorationCode(error.code)
                  ? error.code : 'unconfirmed';
              }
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
      this.operation.phase = this.operation.error || this.operation.warnings.includes('capability:plugin-storage-incomplete')
        || this.operation.warnings.includes('capability:plugin-permissions-unavailable')
        || this.operation.warnings.includes('capability:plugin-selection-unavailable')
        || this.operation.sessions.some(item => item.restoration !== 'restored' || item.remote === 'not-restored')
        ? 'attention' : 'done';
      // Consent can keep waiting after a race only if no runtime or package was touched.
      if (waiting && !releaseStarted && this.operation.installation === 'unchanged'
        && this.operation.error && retryBeforeRelease.has(this.operation.error)) this.waiting = waiting;
      await this.persistProgress();
      this.running = false;
    }
    return copy(this.operation);
  }
}
