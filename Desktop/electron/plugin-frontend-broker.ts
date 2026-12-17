import { randomUUID } from 'node:crypto';
import type { BackgroundSource } from './plugin-background';
import {
  FRONTEND_API_VERSION, frontendPermission,
  type FrontendCapabilities, type FrontendError, type FrontendEvent,
  type FrontendInstruction, type FrontendPermission, type FrontendReply, type FrontendRequest,
} from '../src/plugin-frontend-capabilities.mjs';

export class FrontendFailure extends Error {
  constructor(readonly code: FrontendError) { super(code); }
}

export type FrontendBinding = {
  readonly viewId: string;
  readonly pluginId: string;
  readonly instance: string;
  readonly fingerprint: string;
  readonly entry: string;
  readonly label: string;
  readonly declaration: FrontendCapabilities;
  readonly backgroundSource?: BackgroundSource;
  readonly readScope?: FrontendReadScope;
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
  invoke: (signal: AbortSignal, publish: (event: FrontendEvent) => void) => Promise<unknown>;
  description: string;
  prepareDescription?: (signal: AbortSignal) => Promise<string>;
  dispose?: () => void;
};
type View = {
  binding: FrontendBinding;
  requests: Map<string, AbortController>;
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
  signal: AbortSignal) => Promise<boolean>;
type Prepare = (binding: FrontendBinding, request: FrontendRequest) => FrontendOperation;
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
  private readonly reads = new Map<string, { pluginId: string; instance: string; permissions: Set<FrontendPermission> }>();
  private active = 0;
  constructor(private readonly confirm: Confirm, private readonly prepare: Prepare) {}

  bind(id: string, binding: FrontendBinding) {
    if (this.views.has(id)) throw new FrontendFailure('STALE_CONTEXT');
    this.views.set(id, { binding, requests: new Map(), seen: new Set(), grants: new Map(), lifetime: new AbortController() });
  }
  lookup(id: string) {
    const view = this.views.get(id);
    if (!view) return;
    if (!this.current(view)) { this.revoke(id); return; }
    return view;
  }
  private current(view: View) {
    try { return view.binding.current(); } catch { return false; }
  }
  context(id: string): FrontendReply<{
    version: typeof FRONTEND_API_VERSION;
    instruction?: FrontendInstruction;
    permissions: { permission: FrontendPermission; state: 'granted' | 'denied' | 'ungranted' }[];
  }> {
    const view = this.lookup(id);
    if (!view) return reject('STALE_CONTEXT');
    return { ok: true, value: {
      version: FRONTEND_API_VERSION,
      instruction: view.instruction,
      permissions: view.binding.declaration.permissions.map(permission => {
        const allowed = this.permission(view, permission);
        return { permission, state: allowed === undefined ? 'ungranted' : allowed ? 'granted' : 'denied' };
      }),
    } };
  }
  private permission(view: View, permission: FrontendPermission) {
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
  revokePermission(id: string, permission: FrontendPermission) {
    const view = this.lookup(id);
    if (!view || !view.binding.declaration.permissions.includes(permission)) return;
    this.forgetReads(view.binding.instance, permission);
    // A data-bearing page may have cached an earlier result; close all its peers as well.
    this.invalidate(binding => binding.instance === view.binding.instance);
  }
  revoke(id: string) {
    const view = this.views.get(id);
    if (!view) return;
    this.views.delete(id);
    view.lifetime.abort(new FrontendFailure('STALE_CONTEXT'));
    for (const request of view.requests.values()) request.abort(new FrontendFailure('STALE_CONTEXT'));
    emit(view, { id, status: 'invalidated' });
  }
  async present(id: string, instruction: FrontendInstruction, signal: AbortSignal) {
    const view = this.lookup(id);
    if (!view || !view.binding.declaration.permissions.includes('agent.frontend'))
      throw new FrontendFailure('UNAVAILABLE');
    if (view.response) throw new FrontendFailure('BUSY');
    const lifetime = AbortSignal.any([signal, view.lifetime.signal]);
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
      if (view.instruction === instruction) view.instruction = undefined;
      if (lifetime.aborted && this.lookup(id) === view) emit(view, { id: instruction.id, status: 'cancelled' });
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
  cancel(id: string, request: unknown): FrontendReply {
    if (!isFrontendId(request)) return reject('INVALID_REQUEST');
    const view = this.lookup(id);
    if (!view) return reject('STALE_CONTEXT');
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
    if (this.permission(view, request.permission) === false) return reject('DENIED');
    if (view.requests.size >= 2 || this.active >= maxConcurrent || view.seen.size >= maxRequests) return reject('BUSY');
    view.seen.add(request.id);
    const controller = new AbortController();
    const signal = controller.signal;
    view.requests.set(request.id, controller);
    this.active++;
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (this.lookup(id) !== view) throw new FrontendFailure('STALE_CONTEXT');
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(new FrontendFailure('TIMEOUT')), ms);
    };
    let operation: FrontendOperation | undefined;
    try {
      operation = this.prepare(view.binding, request);
      const prepared = operation;
      const waiter = request.permission === 'model.tts' ? view.response : undefined;
      if (!this.permission(view, request.permission)) {
        deadline(60_000);
        emit(view, { id: request.id, status: 'confirming' });
        const description = prepared.prepareDescription
          ? await withAbort(() => prepared.prepareDescription!(signal), signal) : prepared.description;
        assertCurrent();
        const allowed = await withAbort(() => this.confirm(view.binding, request.permission, description, signal), signal);
        assertCurrent();
        this.allow(view, request.permission, allowed);
        if (!allowed) throw new FrontendFailure('DENIED');
      }
      deadline(180_000);
      assertCurrent();
      emit(view, { id: request.id, status: 'running' });
      const result = await withAbort(() => {
        assertCurrent();
        return prepared.invoke(signal, event => {
          if (!signal.aborted && this.lookup(id) === view) emit(view, event);
        });
      }, signal);
      assertCurrent();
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
      this.active--;
    }
  }
}
