import { digest, object, optionalFile, writePrivateData } from './plugin-files.mjs';
import type { PluginCaller, PluginDecision, PluginLimits, PluginUsage } from '../src/plugin-permissions';
import type { Invocation } from '../../examples/plugins/host-client/protocol.mjs';

export type PermissionScope = {
  pluginId: string; instance: string; fingerprint: string; entry: string; caller: PluginCaller;
  workspace: string; accountId: string; channel: string; region: string; capability: string; model: string;
};
type Saved = { version: 1; grants: Record<string, Exclude<PluginDecision, 'session'>>;
  usage: Record<string, PluginUsage> };
const path = 'desktop-plugins/permission-policy.json';
const units = ['requests', 'outputTokens', 'audioSeconds', 'characters', 'costMicros'] as const;
const hash = (...values: string[]) => digest(JSON.stringify(values));
const owner = (scope: Pick<PermissionScope, 'pluginId' | 'instance'>) => hash(scope.pluginId, scope.instance);
const prefix = (s: Pick<PermissionScope, 'pluginId' | 'instance' | 'capability'>) =>
  `${hash(s.pluginId)}:${owner(s)}:${hash(s.capability)}:`;
function validScope(s: PermissionScope) {
  return [s.pluginId, s.instance, s.entry, s.fingerprint, s.accountId, s.channel, s.region]
    .every(v => typeof v === 'string' && !!v) && typeof s.workspace === 'string'
    && ['frontend', 'agent', 'background'].includes(s.caller)
    && (/^account\.(voices|models|usage)$/.test(s.capability) && s.model === ''
      || /^model\.(text|image|video|asr|tts)$/.test(s.capability) && typeof s.model === 'string' && !!s.model);
}
export function permissionId(s: PermissionScope) {
  return prefix(s) + hash(s.fingerprint, s.entry, s.caller, s.workspace, s.accountId, s.channel, s.region, s.model);
}
function validLimits(value: unknown): value is PluginLimits {
  return object(value) && Object.entries(value).every(([unit, amount]) =>
    units.some(u => unit === u) && typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 0);
}
function validState(value: unknown): value is Saved {
  return object(value) && value.version === 1 && object(value.grants) && object(value.usage)
    && Object.entries(value.grants).every(([id, action]) => /^(?:[a-f0-9]{64}:){3}[a-f0-9]{64}$/.test(id)
      && (action === 'ask' || action === 'deny' || action === 'allow'))
    && Object.entries(value.usage).every(([id, row]) => /^[a-f0-9]{64}$/.test(id) && object(row)
      && typeof row.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.day)
      && validLimits(row.limits) && validLimits(row.used));
}

// Accept a canonical PCM WAV only when a duration ceiling must be enforced.
function seconds(data: string) {
  const b = Buffer.from(data, 'base64');
  if (b.length < 44 || b.toString('ascii', 0, 4) !== 'RIFF' || b.readUInt32LE(4) !== b.length - 8
    || b.toString('ascii', 8, 16) !== 'WAVEfmt ' || b.readUInt32LE(16) !== 16 || b.readUInt16LE(20) !== 1
    || b.toString('ascii', 36, 40) !== 'data' || b.readUInt32LE(40) !== b.length - 44) return;
  const align = b.readUInt16LE(32), rate = b.readUInt32LE(24);
  if (!align || !rate || b.readUInt32LE(28) !== align * rate || (b.length - 44) % align
    || align * 8 !== b.readUInt16LE(22) * b.readUInt16LE(34)) return;
  return Math.ceil((b.length - 44) / (align * rate));
}
export function usageReservation(invocation: Invocation): PluginLimits {
  switch (invocation.capability) {
    case 'model.asr': return { requests: 1, audioSeconds: invocation.input.audio.mimeType === 'audio/wav'
      ? seconds(invocation.input.audio.data) : undefined };
    case 'model.tts': return { requests: 1, characters: Array.from(invocation.input.text).length };
    default: return { requests: 1, outputTokens: invocation.input.maxTokens };
  }
}

export class PluginPermissions {
  private state: Saved = { version: 1, grants: {}, usage: {} };
  private ready = false;
  private transient = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  private pending = new Map<string, Promise<boolean>>();
  private epochs = new Map<string, number>();
  private revoking = new Map<string, symbol>();
  private listeners = new Set<(pluginId: string, instance?: string, capability?: string, exact?: string) => void>();
  constructor(private root: string, private now = () => new Date(),
    private shared: (scope: PermissionScope) => boolean = () => true) {}
  onRevoke(fn: (pluginId: string, instance?: string, capability?: string, exact?: string) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  revoke(pluginId: string, target?: { instance: string; capability: string }) {
    const key = target ? prefix({ pluginId, ...target }) : `${hash(pluginId)}:`;
    const token = Symbol();
    this.revoking.set(key, token);
    for (const id of new Set([...this.pending.keys(), ...this.epochs.keys(), ...this.transient])) {
      if (!id.startsWith(key)) continue;
      this.epochs.set(id, (this.epochs.get(id) ?? 0) + 1);
      this.transient.delete(id);
    }
    for (const listener of this.listeners) listener(pluginId, target?.instance, target?.capability);
    return this.serial(async () => {
      const grants = Object.fromEntries(Object.entries(this.state.grants).filter(([id]) => !id.startsWith(key)));
      if (Object.keys(grants).length !== Object.keys(this.state.grants).length)
        await this.commit({ ...this.state, grants }, () => true);
      if (this.revoking.get(key) === token) this.revoking.delete(key);
    });
  }

  async load() {
    this.ready = false;
    const bytes = await optionalFile(this.root, path, 1024 * 1024);
    if (bytes) {
      const value: unknown = JSON.parse(bytes.toString('utf8'));
      if (!validState(value)) throw new Error('permission:storage');
      this.state = value;
    }
    this.ready = true;
  }
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const work = this.queue.then(async () => {
      if (!this.ready) throw new Error('permission:storage');
      return operation();
    });
    this.queue = work.catch(() => {});
    return work;
  }
  private async commit(next: Saved, valid: () => boolean) {
    if (Buffer.byteLength(JSON.stringify(next)) > 1024 * 1024) throw new Error('permission:storage');
    await writePrivateData(this.root, path, next, { beforeCommit: () => {
      if (!valid()) throw new Error('permission:stale');
    } });
    this.state = next;
  }
  decision(scope: PermissionScope): PluginDecision | undefined {
    const id = permissionId(scope);
    if ([...this.revoking.keys()].some(key => id.startsWith(key))) return 'deny';
    return this.savedDecision(scope);
  }
  // Settings revisions compare committed state, not the temporary dispatch barrier.
  savedDecision(scope: PermissionScope): PluginDecision | undefined {
    if (!this.ready || !validScope(scope) || !this.shared(scope)) return 'deny';
    const id = permissionId(scope);
    return this.transient.has(id) ? 'session' : this.state.grants[id];
  }
  change(scope: PermissionScope, action: PluginDecision | undefined, valid = () => true) {
    return this.update(scope, action, valid, false);
  }
  private update(scope: PermissionScope, action: PluginDecision | undefined, valid: () => boolean, fromPrompt: boolean) {
    if (!validScope(scope) || action !== undefined && !['allow', 'deny', 'ask', 'session'].includes(action))
      return Promise.reject(new Error('permission:invalid'));
    const id = permissionId(scope);
    const barrier = Symbol();
    if (!fromPrompt && action !== 'allow' && action !== 'session') {
      this.revoking.set(id, barrier);
      for (const listener of this.listeners) listener(scope.pluginId, scope.instance, scope.capability, id);
    }
    const epoch = (this.epochs.get(id) ?? 0) + 1;
    this.epochs.set(id, epoch);
    return this.serial(async () => {
      const current = () => valid() && this.epochs.get(id) === epoch
        && (action !== 'session' && action !== 'allow' || this.shared(scope));
      if (!current()) throw new Error('permission:stale');
      const grants = { ...this.state.grants };
      if (action === 'session' || action === undefined) delete grants[id];
      else grants[id] = action;
      if (grants[id] !== this.state.grants[id]) await this.commit({ ...this.state, grants }, current);
      if (action === 'session') this.transient.add(id);
      else this.transient.delete(id);
      this.revoking.delete(id);
    }).catch(error => {
      if (this.revoking.get(id) === barrier && String(error).includes('permission:stale')) this.revoking.delete(id);
      throw error;
    });
  }
  // Concurrent requests share a remembered choice, never a single-use approval.
  async authorize(scope: PermissionScope, ask: () => Promise<PluginDecision | 'once' | 'cancel'>,
    current: () => boolean): Promise<boolean> {
    const id = permissionId(scope), epoch = this.epochs.get(id);
    while (current()) {
      const decision = this.decision(scope);
      if (decision === 'deny') return false;
      if (decision === 'allow' || decision === 'session') return true;
      const pending = this.pending.get(id);
      if (pending) {
        if (!await pending) return false;
        continue;
      }
      const prompt = Promise.resolve().then(async () => {
        if (!current()) return false;
        const choice = await ask();
        if (!current() || this.epochs.get(id) !== epoch || choice === 'cancel') return false;
        if (choice === 'once') return true;
        await this.update(scope, choice, current, true);
        return current() && (choice === 'allow' || choice === 'session');
      });
      this.pending.set(id, prompt);
      try { return await prompt; } finally { this.pending.delete(id); }
    }
    return false;
  }
  usage(scope: Pick<PermissionScope, 'pluginId' | 'instance'>): PluginUsage {
    const row = this.state.usage[owner(scope)], day = this.now().toISOString().slice(0, 10);
    return structuredClone(row && row.day >= day ? row : { day, limits: row?.limits ?? {}, used: {} });
  }
  setLimits(scope: Pick<PermissionScope, 'pluginId' | 'instance'>, limits: PluginLimits, valid = () => true) {
    return this.serial(async () => {
      if (!validLimits(limits)) throw new Error('permission:invalid-budget');
      const row = { ...this.usage(scope), limits: { ...limits } };
      await this.commit({ ...this.state, usage: { ...this.state.usage, [owner(scope)]: row } }, valid);
    });
  }
  // Charge reserved upper bounds before transport. A cancelled transport may already have incurred costs.
  reserve(scope: PermissionScope, amounts: PluginLimits, current: () => boolean) {
    return this.serial(async () => {
      if (!current() || this.decision(scope) === 'deny') return false;
      const row = this.usage(scope);
      for (const unit of units) {
        const limit = row.limits[unit];
        const amount = amounts[unit];
        if (amount === undefined) {
          if (limit !== undefined && (unit === 'costMicros' || Object.hasOwn(amounts, unit))) return false;
          continue;
        }
        if (!Number.isSafeInteger(amount) || amount < 0) return false;
        const next = (row.used[unit] ?? 0) + amount;
        if (!Number.isSafeInteger(next) || limit !== undefined && next > limit) return false;
        row.used[unit] = next;
      }
      await this.commit({ ...this.state, usage: { ...this.state.usage, [owner(scope)]: row } }, current);
      return current();
    });
  }
}
