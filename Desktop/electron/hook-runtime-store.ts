import { digest, optionalFile, writePrivateData } from './plugin-files.mjs';
import { hookId, hookInterventions, hookObject, hookObservations, hookOrigins, parseHookRuntimeScope } from './hook-runtime-schema.mjs';
import { hookFail, hookHash, hookUuid, parseHookResource, safeHookText, type HookResource } from './hook-runtime-actions';
import { parseTrustedHookScript, type TrustedHookScript } from './hook-runner';
import type { HookDeliveryStatus, HookRuntimeRecord, HookRuntimeScope } from '../src/hook-runtime-contract';

const settingsPath = 'desktop-plugins/hooks/runtime-v1.json';
const historyPath = 'desktop-plugins/hooks/runtime-history-v1.json';
const age = 7 * 24 * 60 * 60 * 1000;
const statuses: HookDeliveryStatus[] = ['ran', 'blocked', 'confirmation', 'amended', 'failed', 'unsupported',
  'expired', 'cancelled', 'unavailable', 'requested', 'suppressed', 'published', 'emitted', 'deduplicated'];

export type HookTarget = { source: 'plugin'; id: string; instance: string; fingerprint: string }
  | { source: 'local'; script: TrustedHookScript };
export interface RuntimeScopeRow {
  key: string;
  revision: string;
  projectRef: string;
  name: string;
  scope: HookRuntimeScope;
  target: HookTarget;
}
export type RuntimeBinding = { id: string; revision: string };
export type RuntimeGrant = RuntimeScopeRow & { bindings: Record<string, RuntimeBinding> };
export interface RuntimeConfig { grants: RuntimeGrant[]; protections: RuntimeScopeRow[]; resources: HookResource[] }
interface WriteBoundary { beforeCommit?(): void; afterCommit?(): void }

export function runtimeScopeKey(projectRef: string, scope: HookRuntimeScope, target: HookTarget) {
  // The protection keeps its original coverage even when its code or declaration becomes unavailable.
  return digest(JSON.stringify([projectRef, target.source, target.source === 'plugin' ? target.id : target.script.path,
    scope.id, scope.on, [...scope.origins].sort(), scope.match]));
}

function scopeRow(value: unknown): RuntimeScopeRow {
  if (!hookObject(value) || !hookHash(value.projectRef) || !hookHash(value.key)
    || !hookUuid(value.revision) || !safeHookText(value.name, 128) || !hookObject(value.target)) hookFail('invalid-store');
  let target: HookTarget;
  if (value.target.source === 'local') target = { source: 'local', script: parseTrustedHookScript(value.target.script) };
  else {
    const { id, instance, fingerprint, source } = value.target;
    if (source !== 'plugin' || typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,127}$/u.test(id)
      || !hookUuid(instance) || !hookHash(fingerprint)) hookFail('invalid-store');
    target = { source, id, instance, fingerprint };
  }
  const scope = parseHookRuntimeScope(value.scope);
  if (value.key !== runtimeScopeKey(value.projectRef, scope, target)) hookFail('invalid-store');
  return { key: value.key, revision: value.revision, projectRef: value.projectRef, name: value.name, scope, target };
}

function unique<T extends { key: string }>(rows: T[]) {
  if (new Set(rows.map(row => row.key)).size !== rows.length) hookFail('invalid-store');
  return rows;
}

function parseConfig(value: unknown): RuntimeConfig {
  if (!hookObject(value) || value.version !== 1 || !Array.isArray(value.grants) || value.grants.length > 96
    || !Array.isArray(value.protections) || value.protections.length > 96
    || !Array.isArray(value.resources) || value.resources.length > 64) hookFail('invalid-store');
  const grants = unique(value.grants.map((item: unknown): RuntimeGrant => {
    const row = scopeRow(item);
    if (!hookObject(item) || !hookObject(item.bindings)) hookFail('invalid-store');
    const required = row.scope.actions.filter(action => action.kind === 'command.runRecipe' || action.kind === 'http.postProfile');
    if (Object.keys(item.bindings).length !== required.length) hookFail('invalid-store');
    const bindings = Object.fromEntries(required.map(action => {
      const binding = (item.bindings as Record<string, unknown>)[action.id];
      if (!hookObject(binding) || !hookUuid(binding.id) || !hookUuid(binding.revision)) hookFail('invalid-store');
      return [action.id, { id: binding.id, revision: binding.revision }];
    }));
    return { ...row, bindings };
  }));
  const protections = unique(value.protections.map(scopeRow));
  if (protections.some(row => !hookInterventions.includes(row.scope.on as never))) hookFail('invalid-store');
  const resources = value.resources.map(parseHookResource);
  if (new Set(resources.map(resource => resource.id)).size !== resources.length) hookFail('invalid-store');
  return { grants, protections, resources };
}

function record(value: unknown): HookRuntimeRecord | undefined {
  if (!hookObject(value)) return;
  const { at, eventId, type, projectRef, origin, handlerId, revision, actionId, status, durationMs } = value;
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < Date.now() - age || !hookUuid(eventId) || !hookHash(projectRef)
    || !hookInterventions.includes(type as never) && !hookObservations.includes(type as never)
    || !statuses.includes(status as HookDeliveryStatus) || typeof durationMs !== 'number' || !Number.isSafeInteger(durationMs)
    || durationMs < 0 || durationMs > 60_000 || origin !== undefined && !hookOrigins.includes(origin as never)
    || handlerId !== undefined && !hookId(handlerId) || revision !== undefined && !hookUuid(revision)
    || actionId !== undefined && !hookId(actionId)) return;
  return { at, eventId, type: type as HookRuntimeRecord['type'], projectRef, status: status as HookDeliveryStatus, durationMs,
    ...(typeof origin === 'string' && { origin }), ...(handlerId && { handlerId }), ...(revision && { revision }), ...(actionId && { actionId }) } as HookRuntimeRecord;
}

export class HookRuntimeStore {
  private loaded?: Promise<RuntimeConfig>;
  private history?: Promise<HookRuntimeRecord[]>;
  private historyTimer?: ReturnType<typeof setTimeout>;
  private historyWrites = Promise.resolve();
  private writes = Promise.resolve();
  private writable = true;
  private closed = false;
  pending = 0;

  constructor(private readonly root: string) {}

  read() {
    return this.loaded ??= optionalFile(this.root, settingsPath, 1024 * 1024).then(bytes => bytes
      ? parseConfig(JSON.parse(bytes.toString('utf8'))) : { grants: [], protections: [], resources: [] });
  }

  change(apply: (current: RuntimeConfig) => Promise<RuntimeConfig>, boundary?: WriteBoundary) {
    return this.write(apply, true, boundary);
  }

  forgetProject(projectRef: string) {
    // The service retires this project before cleanup. Unchanged project rows
    // remain usable from the previous snapshot while the purge is persisted.
    return this.write(config => ({
      grants: config.grants.filter(row => row.projectRef !== projectRef),
      protections: config.protections.filter(row => row.projectRef !== projectRef),
      resources: config.resources.filter(row => row.projectRef !== projectRef),
    }), false);
  }

  private write(apply: (current: RuntimeConfig) => RuntimeConfig | Promise<RuntimeConfig>, blocksRuntime: boolean,
    { beforeCommit, afterCommit }: WriteBoundary = {}) {
    if (this.closed) hookFail('unavailable');
    if (blocksRuntime) ++this.pending;
    const operation = this.writes.then(async () => {
      const next = await apply(await this.read());
      const file = { version: 1, ...next };
      parseConfig(file);
      if (Buffer.byteLength(JSON.stringify(file)) >= 1024 * 1024) hookFail('store-limit');
      await writePrivateData(this.root, settingsPath, file, { beforeCommit });
      this.loaded = Promise.resolve(next);
      afterCommit?.();
    }).finally(() => { if (blocksRuntime) --this.pending; });
    this.writes = operation.catch(() => {});
    return operation;
  }

  recent() {
    return this.history ??= optionalFile(this.root, historyPath, 256 * 1024).then(bytes => {
      if (!bytes) return [];
      const data = JSON.parse(bytes.toString('utf8'));
      if (!hookObject(data) || data.version !== 1 || !Array.isArray(data.records) || data.records.length > 400) hookFail('invalid-history');
      return data.records.map(record).filter((value): value is HookRuntimeRecord => Boolean(value));
    }).catch(() => { this.writable = false; return []; });
  }

  log(entry: HookRuntimeRecord) {
    void this.recent().then(history => {
      history.push(entry);
      while (history.length > 400 || history[0]?.at < Date.now() - age) history.shift();
      if (this.historyTimer || !this.writable || this.closed) return;
      this.historyTimer = setTimeout(() => { void this.flush(); }, 250);
      this.historyTimer.unref();
    });
  }

  private flush() {
    clearTimeout(this.historyTimer);
    this.historyTimer = undefined;
    this.historyWrites = this.historyWrites.then(async () => {
      if (this.writable && this.history) await writePrivateData(this.root, historyPath, { version: 1, records: await this.history });
    }).catch(() => {});
    return this.historyWrites;
  }

  async close() {
    this.closed = true;
    await this.writes;
    await this.flush();
  }
}
