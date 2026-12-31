import { randomUUID } from 'node:crypto';
import { publicTextOption } from './plugin-text-resources';
import { stepHostModels } from '../src/step-host-catalog';
import type { PluginHostCapability } from '../src/capabilities';
import type { PluginDecision, PluginLimits } from '../src/plugin-permissions';
import { localScope, permissionId, type PermissionScope, type PluginPermissions } from './plugin-permissions';
import type { BackgroundSource } from './plugin-background';
import {
  FRONTEND_API_VERSION, frontendPermission, localFrontendPermission, type ActivitySnapshot, type FrontendPeer,
  type FrontendCapabilities, type FrontendError, type FrontendEvent,
  type FrontendInstruction, type FrontendPermission, type FrontendReply, type FrontendRequest,
} from '../src/plugin-frontend-capabilities.mjs';

export class FrontendFailure extends Error {
  constructor(readonly code: FrontendError) { super(code); }
}

export type FrontendBinding = {
  readonly surface?: string;
  readonly snapshot?: (multi: boolean) => ActivitySnapshot;
  readonly activityCurrent?: () => boolean;
  readonly viewId: string;
  readonly pluginId: string;
  readonly instance: string;
  readonly fingerprint: string;
  readonly entry: string;
  readonly label: string;
  readonly declaration: FrontendCapabilities;
  readonly backgroundSource?: BackgroundSource;
  readonly readScope?: FrontendReadScope;
  readonly textChoices?: () => import('./plugin-text-resources').TextChoice[];
  readonly workspace?: string;
  readonly ref?: string;
  readonly current: () => boolean;
  readonly emit: (event: FrontendEvent) => void;
};

type FrontendReadScope = {
  readonly accountId: string;
  readonly channel: string;
  readonly region: string;
  readonly workspace: string;
};

function readGrantKey(binding: FrontendBinding) {
  const scope = binding.readScope;
  if (scope) return JSON.stringify([binding.pluginId, binding.instance, binding.fingerprint, binding.entry,
    scope.accountId, scope.channel, scope.region, scope.workspace]);
}

export type FrontendOperation = {
  audio?: { owner: string; release(): void };
  invoke: (signal: AbortSignal, publish: (event: FrontendEvent) => void) => Promise<unknown>;
  description: string;
  target?: { model: string; reservation: PluginLimits };
  prepareDescription?: (signal: AbortSignal) => Promise<string>;
  dispose?: () => void;
};
export function frontendScope(binding: FrontendBinding, capability: FrontendPermission, model = '',
  caller: PermissionScope['caller'] = 'frontend'): PermissionScope | undefined {
  const { pluginId, instance, fingerprint, entry, readScope } = binding;
  if (localFrontendPermission(capability) && caller === 'frontend' && !model && entry.startsWith('static:'))
    return localScope(binding, entry, capability);
  const choice = capability === 'model.text' && binding.textChoices?.().find(c => c.selector === model);
  if (choice) return { ...choice.target, pluginId, instance, fingerprint, entry, caller, capability, workspace: binding.workspace ?? '' };
  if (!readScope || !(capability.startsWith('account.') || capability.startsWith('model.') && model)) return;
  return { ...readScope, pluginId, instance, fingerprint, entry, caller, capability, model };
}
type View = {
  stream?: { id: string; permission: 'agent.follow' | 'agent.sessions'; last: string };
  channel?: { id: string; peer: FrontendPeer; next: number };
  activity?: { id: string; last?: import('../src/plugin-frontend-capabilities.mjs').ActivityState };
  binding: FrontendBinding;
  audio: Map<string, { capability: FrontendPermission; exact?: string; agent?: string; release(): void }>;
  requests: Map<string, AbortController>;
  permissions: Map<string, { capability: FrontendPermission; exact?: string }>;
  seen: Set<string>;
  grants: Map<FrontendPermission, boolean>;
  instruction?: FrontendInstruction;
  response?: {
    id: string; signal: AbortSignal; resolve: (value: unknown) => void;
    delivered: boolean;
    audio?: { id: string; bytes: Buffer };
  };
  lifetime: AbortController;
};
type Confirm = (binding: FrontendBinding, permission: FrontendPermission, description: string,
  signal: AbortSignal, scope?: PermissionScope, advance?: boolean) => Promise<boolean | PluginDecision | 'once' | 'cancel'>;
type Prepare = (binding: FrontendBinding, request: FrontendRequest, agentRequest?: string) => FrontendOperation;
const reject = (error: FrontendError): FrontendReply<never> => ({ ok: false, error });
const refusal = (error: unknown) => error instanceof FrontendFailure ? error.code : 'PROVIDER_FAILED';
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
export const isFrontendId = (id: unknown): id is string => typeof id === 'string' && id.length === 36 && idPattern.test(id);
const maxRequests = 512;
const maxConcurrent = 8;
const maxInputBytes = 24 * 1024 * 1024;
const readPermission = (permission: FrontendPermission) => permission.startsWith('account.');

function requestFrom(value: unknown): FrontendRequest | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { version, id, permission, input } = value as Partial<FrontendRequest>;
  if (Object.keys(value).length !== 4 || version !== FRONTEND_API_VERSION
    || !Object.hasOwn(value, 'input') || !isFrontendId(id) || !frontendPermission(permission)) return;
  try {
    if (Buffer.byteLength(JSON.stringify(input)) > maxInputBytes) return;
  } catch { return; }
  return { version, id, permission, input };
}

function withAbort<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    void Promise.resolve().then(() => { signal.throwIfAborted(); return run(); })
      .then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function emit(view: View, event: FrontendEvent) {
  try { view.binding.emit(event); } catch { /* The guest may have been destroyed. */ }
}

export class PluginFrontendBroker {
  private readonly views = new Map<string, View>();
  private readonly textRequests = new Map<AbortController, string>();
  private textRevision = 0;
  private readonly reads = new Map<string, { pluginId: string; instance: string; permissions: Set<FrontendPermission> }>();
  private active = 0;
  constructor(private readonly confirm: Confirm, private readonly prepare: Prepare,
    readonly policies?: PluginPermissions, private readonly notifyHost?: () => void) {
    policies?.onRevoke((pluginId, instance, capability, exact) => {
      for (const view of this.views.values()) {
        if (view.binding.pluginId !== pluginId || instance && view.binding.instance !== instance) continue;
        const matches = (name: string) => !capability || capability === name
          && (!exact || permissionId(localScope(view.binding, view.binding.entry, name)) === exact);
        if (view.stream && matches(view.stream.permission)) view.stream = undefined;
        if (view.channel && matches('frontend.channel')) this.leave(view);
        for (const [key, audio] of view.audio) {
          if (capability && audio.capability !== capability || exact && audio.exact !== exact) continue;
          view.audio.delete(key);
          audio.release();
        }
        for (const [id, controller] of view.requests) {
          const target = view.permissions.get(id);
          if (!capability || target?.capability === capability && (!exact || target.exact === exact))
            controller.abort(new FrontendFailure('DENIED'));
        }
      }
    });
  }

  bind(id: string, binding: FrontendBinding) {
    if (this.views.has(id)) throw new FrontendFailure('STALE_CONTEXT');
    this.views.set(id, { binding, audio: new Map(), requests: new Map(), permissions: new Map(), seen: new Set(), grants: new Map(), lifetime: new AbortController() });
  }
  lookup(id: string) {
    const view = this.views.get(id);
    if (!view) return;
    if (!this.current(view)) { this.revoke(id); return; }
    return view;
  }
  changed(instance: string, status: 'bindings-changed' | 'permissions-changed') {
    if (status === 'permissions-changed') this.notifyHost?.();
    for (const [id, view] of this.views) {
      if (view.binding.instance !== instance || !this.lookup(id)) continue;
      if (status === 'bindings-changed' && !view.binding.declaration.bindings) continue;
      emit(view, { id, status });
    }
  }
  textBindingsChanged(lost: ReadonlySet<string>) {
    this.textRevision++;
    for (const [controller, selector] of this.textRequests)
      if (lost.has(selector)) controller.abort(new FrontendFailure('STALE_CONTEXT'));
    for (const [id, view] of this.views)
      if (view.binding.declaration.bindings && this.lookup(id)) emit(view, { id, status: 'bindings-changed' });
  }
  async requestPermission(id: string, value: unknown): Promise<FrontendReply> {
    const view = this.lookup(id);
    if (!view || !this.policies) return reject('STALE_CONTEXT');
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !['permission', 'model'].includes(key))) return reject('INVALID_REQUEST');
    const { permission, model } = value as { permission?: unknown; model?: unknown };
    if (!frontendPermission(permission) || !view.binding.declaration.permissions.includes(permission))
      return reject('UNDECLARED');
    if (localFrontendPermission(permission)) return reject('UNAVAILABLE');
    if (typeof model !== 'string' || !/^[a-zA-Z0-9._-]{0,160}$/.test(model)) return reject('INVALID_REQUEST');
    if (permission.startsWith('model.') && !stepHostModels(permission as PluginHostCapability).includes(model)
      && !(permission === 'model.text' && view.binding.textChoices?.().some(c => c.selector === model)))
      return reject('INVALID_REQUEST');
    const instruction = view.instruction;
    const scope = frontendScope(view.binding, permission, model, view.response ? 'agent' : 'frontend');
    if (!scope) return reject('UNAVAILABLE');
    const signal = AbortSignal.any([view.response?.signal ?? view.lifetime.signal, AbortSignal.timeout(60_000)]);
    const revision = this.textRevision;
    const current = () => !signal.aborted && this.lookup(id) === view && view.instruction === instruction
      && (!model.startsWith('dfsc-') || revision === this.textRevision);
    try {
      const before = this.policies.decision(scope);
      const allowed = await this.policies.authorize(scope, async () => {
        const result = await this.confirm(view.binding, permission, `${scope.channel} · ${scope.region} · ${scope.model}`, signal, scope, true);
        return result === 'allow' || result === 'session' || result === 'deny' ? result : 'cancel';
      }, current);
      const decision = this.policies.decision(scope);
      if (before !== decision) this.changed(view.binding.instance, 'permissions-changed');
      return allowed && current() && (decision === 'allow' || decision === 'session')
        ? { ok: true, value: { granted: true } } : reject('DENIED');
    } catch { return reject('UNAVAILABLE'); }
  }
  private current(view: View) {
    try { return view.binding.current(); } catch { return false; }
  }
  context(id: string): FrontendReply<{
    version: typeof FRONTEND_API_VERSION;
    textChoices?: ReturnType<typeof publicTextOption>[];
    instruction?: FrontendInstruction;
    permissions: { permission: FrontendPermission; state: 'granted' | 'denied' | 'ungranted' }[];
  }> {
    const view = this.lookup(id);
    if (!view) return reject('STALE_CONTEXT');
    return { ok: true, value: {
      version: FRONTEND_API_VERSION,
      ...(view.binding.declaration.permissions.includes('model.text') && view.binding.textChoices && {
        textChoices: view.binding.textChoices().map(publicTextOption),
      }),
      instruction: view.instruction,
      permissions: view.binding.declaration.permissions.map(permission => {
        const allowed = this.permission(view, permission);
        return { permission, state: allowed === undefined ? 'ungranted' : allowed ? 'granted' : 'denied' };
      }),
    } };
  }
  private permission(view: View, permission: FrontendPermission) {
    if (view.stream?.permission === permission || permission === 'frontend.channel' && view.channel) return true;
    if (permission === 'agent.activity' && view.activity) return true;
    const target = frontendScope(view.binding, permission, '', view.response ? 'agent' : 'frontend');
    if (target && this.policies) {
      const decision = this.policies.decision(target);
      return decision === 'deny' ? false : decision === 'allow' || decision === 'session' ? true : undefined;
    }
    if (view.grants.has(permission)) return view.grants.get(permission);
    const scope = readGrantKey(view.binding);
    if (scope && readPermission(permission) && this.reads.get(scope)?.permissions.has(permission)) return true;
  }
  private allow(view: View, permission: FrontendPermission, allowed: boolean) {
    if (permission === 'appearance.background.apply') return; // Denial is for this offered asset only.
    if (!readPermission(permission) && allowed) return; // Confirm the exact write or billable operation each time.
    view.grants.set(permission, allowed);
    const scope = readGrantKey(view.binding);
    if (allowed && scope && readPermission(permission)) {
      if (!this.reads.has(scope) && this.reads.size >= 128) this.reads.delete(this.reads.keys().next().value!);
      const grant = this.reads.get(scope) ?? { pluginId: view.binding.pluginId, instance: view.binding.instance,
        permissions: new Set<FrontendPermission>() };
      grant.permissions.add(permission);
      this.reads.set(scope, grant);
    }
  }
  forgetReads(instance?: string, permission?: FrontendPermission, pluginId?: string) {
    for (const [scope, grant] of this.reads) {
      if (instance && grant.instance !== instance) continue;
      if (pluginId && grant.pluginId !== pluginId) continue;
      if (permission) grant.permissions.delete(permission);
      if (!permission || !grant.permissions.size) this.reads.delete(scope);
    }
  }
  async revokePermission(id: string, permission: FrontendPermission) {
    const view = this.lookup(id);
    if (!view || !view.binding.declaration.permissions.includes(permission)) return;
    const scope = frontendScope(view.binding, permission, '', view.response ? 'agent' : 'frontend');
    if (scope && this.policies) {
      const reset = this.policies.change(scope, undefined);
      this.invalidate(binding => binding.instance === view.binding.instance && binding.entry === view.binding.entry);
      await reset;
      this.changed(view.binding.instance, 'permissions-changed');
      return;
    }
    this.forgetReads(view.binding.instance, permission);
    // A data-bearing page may have cached an earlier result; close all its peers as well.
    this.invalidate(binding => binding.instance === view.binding.instance);
  }
  revoke(id: string) {
    const view = this.views.get(id);
    if (!view) return;
    this.views.delete(id);
    this.leave(view);
    view.lifetime.abort(new FrontendFailure('STALE_CONTEXT'));
    for (const audio of view.audio.values()) audio.release();
    view.audio.clear();
    for (const request of view.requests.values()) request.abort(new FrontendFailure('STALE_CONTEXT'));
    emit(view, { id, status: 'invalidated' });
  }
  async present(id: string, instruction: FrontendInstruction, signal: AbortSignal) {
    const view = this.lookup(id);
    if (!view || !view.binding.declaration.permissions.includes('agent.frontend'))
      throw new FrontendFailure('UNAVAILABLE');
    if (view.response) throw new FrontendFailure('BUSY');
    const finished = new AbortController();
    const lifetime = AbortSignal.any([signal, view.lifetime.signal, finished.signal]);
    lifetime.throwIfAborted();
    view.instruction = instruction;
    if (instruction.status !== 'request') {
      emit(view, instruction);
      return { delivered: true };
    }
    let resolve!: (value: unknown) => void;
    const completion = new Promise<unknown>(receive => { resolve = receive; });
    const waiter = { id: instruction.id, resolve, signal: lifetime, delivered: false };
    view.response = waiter;
    try {
      emit(view, instruction);
      return await withAbort(() => completion, lifetime);
    } finally {
      view.response = undefined;
      for (const [key, audio] of view.audio) if (audio.agent === waiter.id) {
        view.audio.delete(key);
        audio.release();
      }
      if (view.instruction === instruction) view.instruction = undefined;
      if (lifetime.aborted && this.lookup(id) === view) emit(view, { id: instruction.id, status: 'cancelled' });
      finished.abort(new FrontendFailure('STALE_CONTEXT'));
    }
  }
  response(id: string, job: string, artifact?: string) {
    const view = this.lookup(id), waiter = view?.response;
    if (!view || !waiter || waiter.delivered || waiter.id !== job || waiter.signal.aborted
      || (artifact && waiter.audio?.id !== artifact)) throw new FrontendFailure('STALE_CONTEXT');
    const audio = artifact ? waiter.audio : undefined;
    const current = () => !waiter.delivered && !waiter.signal.aborted && this.lookup(id) === view && view.response === waiter
      && (!audio || waiter.audio === audio);
    const deliver = (value: unknown) => {
      if (!current()) throw new FrontendFailure('STALE_CONTEXT');
      waiter.delivered = true;
      waiter.resolve(value);
    };
    return Object.assign(deliver, { current, signal: waiter.signal, bytes: audio?.bytes });
  }
  invalidate(match: (binding: FrontendBinding) => boolean = () => true) {
    for (const [id, view] of this.views) if (match(view.binding)) this.revoke(id);
  }
  private *peers(view: View) {
    const owner = view.binding;
    for (const [id, other] of this.views) {
      const b = other.binding;
      if (other !== view && other.channel && b.pluginId === owner.pluginId && b.instance === owner.instance
        && b.fingerprint === owner.fingerprint && this.lookup(id) === other)
        yield { other, channel: other.channel };
    }
  }
  private leave(view: View) {
    const old = view.channel;
    if (!old) return;
    view.channel = undefined;
    for (const { other, channel } of this.peers(view))
      emit(other, { id: channel.id, status: 'left', peer: old.peer });
  }
  post(id: string, value: unknown): FrontendReply {
    const view = this.lookup(id);
    if (!view?.channel) return reject('DENIED');
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2
      || !('to' in value) || !isFrontendId(value.to) || !('text' in value) || typeof value.text !== 'string'
      || !value.text || Buffer.byteLength(value.text) > 4096) return reject('INVALID_REQUEST');
    if (view.channel.next > Date.now()) return reject('BUSY');
    view.channel.next = Date.now() + 50;
    for (const { other, channel } of this.peers(view)) if (channel.peer.id === value.to) {
      emit(other, { id: channel.id, status: 'message', peer: view.channel.peer, text: value.text });
      return { ok: true, value: true };
    }
    return reject('UNAVAILABLE');
  }
  refreshActivity() {
    for (const [id, view] of this.views) {
      const stream = view.stream;
      if (!stream || !view.binding.snapshot || this.lookup(id) !== view) continue;
      const snapshot = view.binding.snapshot(stream.permission === 'agent.sessions');
      const key = JSON.stringify(snapshot);
      if (stream.last === key) continue;
      stream.last = key;
      emit(view, { id: stream.id, status: 'snapshot', snapshot });
    }
  }
  activity(state: import('../src/plugin-frontend-capabilities.mjs').ActivityState) {
    for (const [id, view] of this.views) {
      const active = view.activity;
      if (!active || this.lookup(id) !== view) continue;
      if (!view.binding.activityCurrent?.()) { this.revoke(id); continue; }
      if (active.last === state) continue;
      active.last = state;
      emit(view, { id: active.id, status: 'activity', state });
    }
  }
  cancel(id: string, request: unknown): FrontendReply {
    if (!isFrontendId(request)) return reject('INVALID_REQUEST');
    const view = this.lookup(id);
    if (!view) return reject('STALE_CONTEXT');
    if (view.channel?.id === request) { this.leave(view); return { ok: true, value: true }; }
    if (view.stream?.id === request) { view.stream = undefined; return { ok: true, value: true }; }
    if (view.activity?.id === request) {
      view.activity = undefined;
      return { ok: true, value: true };
    }
    const pending = view.requests.get(request);
    pending?.abort(new FrontendFailure('CANCELLED'));
    return { ok: true, value: Boolean(pending) };
  }
  async invoke(id: string, value: unknown): Promise<FrontendReply> {
    const view = this.lookup(id);
    if (!view) return reject('STALE_CONTEXT');
    const request = requestFrom(value);
    if (!request) return reject('INVALID_REQUEST');
    if (!view.binding.declaration.permissions.includes(request.permission)) return reject('UNDECLARED');
    if (view.seen.has(request.id)) return reject('REPLAY');
    if (localFrontendPermission(request.permission)) {
      const channel = request.permission === 'frontend.channel';
      if (!this.policies || !view.binding.entry.startsWith('static:') || view.response
        || !view.binding.surface || (!channel && !view.binding.snapshot)) return reject('UNAVAILABLE');
      if (!request.input || typeof request.input !== 'object' || Array.isArray(request.input)
        || Object.keys(request.input).length) return reject('INVALID_REQUEST');
      if ((channel ? view.channel : view.stream) || [...view.permissions.values()].some(p =>
        localFrontendPermission(p.capability) && (p.capability === 'frontend.channel') === channel)) return reject('BUSY');
    }
    if (request.permission === 'agent.activity') {
      if (view.activity || [...view.permissions.values()].some(p => p.capability === 'agent.activity')) return reject('BUSY');
      if (!view.binding.activityCurrent?.()) return reject('UNAVAILABLE');
    }
    if (this.permission(view, request.permission) === false) return reject('DENIED');
    if (view.requests.size >= 2 || this.active >= maxConcurrent || view.seen.size >= maxRequests) return reject('BUSY');
    view.seen.add(request.id);
    const controller = new AbortController();
    const signal = view.response && !request.permission.startsWith('agent.')
      ? AbortSignal.any([controller.signal, view.response.signal]) : controller.signal;
    view.requests.set(request.id, controller);
    const instruction = view.instruction;
    this.active++;
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (this.lookup(id) !== view || instruction !== view.instruction && !request.permission.startsWith('agent.'))
        throw new FrontendFailure('STALE_CONTEXT');
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(new FrontendFailure('TIMEOUT')), ms);
    };
    let operation: FrontendOperation | undefined;
    try {
      const agent = view.response?.id;
      operation = this.prepare(view.binding, request, agent);
      const prepared = operation;
      if (request.permission === 'model.text' && operation.target?.model.startsWith('dfsc-'))
        this.textRequests.set(controller, operation.target.model);
      const waiter = request.permission === 'model.tts' ? view.response : undefined;
      const scope = frontendScope(view.binding, request.permission, operation.target?.model,
        view.response ? 'agent' : 'frontend');
      view.permissions.set(request.id, { capability: request.permission, exact: scope && permissionId(scope) });
      const policies = this.policies;
      if (policies && !scope && !request.permission.startsWith('agent.') && request.permission !== 'appearance.background.apply'
        && request.permission !== 'frontend.open')
        throw new FrontendFailure('DENIED');
      if (scope && policies) {
        const current = () => !signal.aborted && this.lookup(id) === view
          && instruction === view.instruction && policies.decision(scope) !== 'deny';
        deadline(60_000);
        const before = policies.decision(scope);
        const allowed = await withAbort(() => policies.authorize(scope, async () => {
          emit(view, { id: request.id, status: 'confirming' });
          const choice = await this.confirm(view.binding, request.permission, prepared.description, signal, scope);
          // Keep the denying prompt alive to report the committed decision; other requests are revoked.
          if (choice === 'deny') view.permissions.delete(request.id);
          return choice === true ? 'once' : choice === false ? 'cancel' : choice;
        }, current), signal);
        if (before !== policies.decision(scope)) this.changed(view.binding.instance, 'permissions-changed');
        if (!allowed || !current()) throw new FrontendFailure('DENIED');
        if (operation.target && !await policies.reserve(scope, operation.target.reservation, current))
          throw new FrontendFailure('DENIED');
        if (!current()) throw new FrontendFailure('STALE_CONTEXT');
      } else if (!this.permission(view, request.permission)) {
        deadline(60_000);
        emit(view, { id: request.id, status: 'confirming' });
        const description = prepared.prepareDescription
          ? await withAbort(() => prepared.prepareDescription!(signal), signal) : prepared.description;
        assertCurrent();
        const allowed = await withAbort(() => this.confirm(view.binding, request.permission, description, signal), signal) === true;
        assertCurrent();
        this.allow(view, request.permission, allowed);
        if (!allowed) throw new FrontendFailure('DENIED');
      }
      deadline(180_000);
      assertCurrent();
      emit(view, { id: request.id, status: 'running' });
      let result = await withAbort(() => {
        assertCurrent();
        if (prepared.audio) view.audio.set(prepared.audio.owner, {
          capability: request.permission, exact: scope && permissionId(scope), agent, release: prepared.audio.release,
        });
        return prepared.invoke(signal, event => {
          if (!signal.aborted && this.lookup(id) === view) emit(view, event);
        });
      }, signal);
      assertCurrent();
      if (request.permission === 'agent.activity') {
        if (!view.binding.activityCurrent?.()) throw new FrontendFailure('STALE_CONTEXT');
        const state = view.binding.snapshot?.(false).state;
        view.activity = { id: request.id, last: state };
        if (state) emit(view, { id: request.id, status: 'activity', state });
      } else if (request.permission === 'agent.follow' || request.permission === 'agent.sessions') {
        const snapshot = view.binding.snapshot!(request.permission === 'agent.sessions');
        view.stream = { id: request.id, permission: request.permission, last: JSON.stringify(snapshot) };
        result = { subscribed: true, snapshot };
      } else if (request.permission === 'frontend.channel') {
        const peer = { id: randomUUID(), entry: view.binding.entry.slice(7), surface: view.binding.surface! };
        view.channel = { id: request.id, peer, next: 0 };
        const peers = [];
        for (const { other, channel } of this.peers(view)) {
          peers.push(channel.peer);
          emit(other, { id: channel.id, status: 'joined', peer });
        }
        result = { self: peer, peers };
      }
      emit(view, { id: request.id, status: 'succeeded' });
      if (waiter && view.response === waiter && !waiter.signal.aborted
        && result && typeof result === 'object' && 'mimeType' in result && result.mimeType === 'audio/wav'
        && 'data' in result && typeof result.data === 'string') {
        const bytes = Buffer.from(result.data, 'base64');
        if (bytes.length >= 44 && bytes.length <= 16 * 1024 * 1024
          && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE') {
          const artifact = randomUUID();
          waiter.audio = { id: artifact, bytes };
          return { ok: true, value: { ...result, artifact } };
        }
      }
      return { ok: true, value: result };
    } catch (error) {
      const code = refusal(error);
      if (this.lookup(id) === view) emit(view, {
        id: request.id, status: code === 'CANCELLED' ? 'cancelled' : 'failed', error: code,
      });
      return reject(code);
    } finally {
      operation?.dispose?.();
      clearTimeout(timer);
      view.requests.delete(request.id);
      this.textRequests.delete(controller);
      view.permissions.delete(request.id);
      this.active--;
    }
  }
}
