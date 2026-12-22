import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PLUGIN_HOST_ACCOUNT_FIELD as HOST, savedHostIdentity, withPluginHostAccount } from './plugin-host-account';

export const SESSION_FIELD = 'desktopStepAccountSession';
type Auth = Record<string, unknown>;
type Session = {
  version: 1; profile: 'step_plan' | 'step_plan_oversea';
  accessToken: string; refreshToken: string; deviceId: string; appId: string;
  accessExpiresAt: number; refreshExpiresAt?: number;
};
type Refresh = (state: Session) => Promise<Session | null>;
type Channel = Auth & { profile: string };
function channel(value: unknown): Channel | undefined {
  const c = value as Channel | undefined;
  if (c?.type === 'oauth' && typeof c.access === 'string' && c.access.trim()
    && ['step_plan', 'step_plan_oversea', 'platform_cn', 'platform_oversea'].includes(c.profile)) return c;
}
const isPlan = (c: Channel) => c.profile.startsWith('step_plan');
function planAuth(auth: Auth, spare?: Channel) {
  return spare && isPlan(spare) ? { step: spare } : auth;
}
export type AccountWrite = { session: unknown; retainOther?: boolean } | { activate: string };

function binding(auth: Auth) {
  const step = auth.step as Auth | undefined;
  if (step?.type !== 'oauth' || typeof step.access !== 'string' || !step.access.trim()
    || (step.profile !== 'step_plan' && step.profile !== 'step_plan_oversea')) return;
  return createHash('sha256').update(JSON.stringify([step.profile, step.uid, step.access])).digest('hex');
}

function parse(value: unknown, auth: Auth): Session | undefined {
  const s = value as Session | undefined;
  if (!s || s.version !== 1 || !binding(auth) || s.profile !== (auth.step as Auth).profile
    || !Number.isSafeInteger(s.accessExpiresAt)
    || (s.refreshExpiresAt !== undefined && !Number.isSafeInteger(s.refreshExpiresAt))
    || ![s.accessToken, s.refreshToken, s.appId, s.deviceId].every(v =>
      typeof v === 'string' && v.length <= 65536 && /^[\x21-\x7e]+$/.test(v) && !v.includes(';'))) return;
  const { version, profile, accessToken, refreshToken, deviceId, appId, accessExpiresAt, refreshExpiresAt } = s;
  return { version, profile, accessToken, refreshToken, deviceId, appId, accessExpiresAt, refreshExpiresAt };
}

// Use only the pinned provider's stateless exchange, never the CLI's plaintext login-state file.
export function accountRefresh(runtime: string, request: typeof fetch = fetch): Refresh {
  return async state => {
    const provider = await import(pathToFileURL(join(runtime, 'account-refresh.mjs')).href);
    const authBaseUrl = state.profile === 'step_plan' ? 'https://platform.stepfun.com' : 'https://platform.stepfun.ai';
    try {
      const next = await provider.refreshStepLoginState({ state, authBaseUrl,
        fetch: (url: string, init: RequestInit) => request(url, { ...init, redirect: 'error' }) });
      return { ...state, accessToken: next.accessToken, refreshToken: next.refreshToken,
        accessExpiresAt: Math.floor(Date.now() / 1000) + next.expiresIn,
        refreshExpiresAt: state.refreshToken === next.refreshToken ? state.refreshExpiresAt : undefined };
    } catch (error) {
      if (error instanceof provider.StepLoginRefreshError && (error as { failure: string }).failure === 'unredeemable') return null;
      throw new Error('Account refresh unavailable');
    }
  };
}

// The session lives only in the encrypted envelope, never in the provider map.
export class AccountVault {
  private auth: Auth = {};
  private session?: Session;
  private spare?: Channel;
  private spareHost?: ReturnType<typeof savedHostIdentity>;
  private revision = randomUUID();
  private writes = Promise.resolve();
  private pending?: { session: Session; result: Promise<boolean> };
  private retryAfter = 0;
  constructor(private store: { load(): Promise<Auth>; loadExisting?(): Promise<Auth>; save(data: Auth): Promise<void> }, private refresh: Refresh) {}

  async load() {
    return this.restore(await this.store.load());
  }

  async loadExisting() {
    if (!this.store.loadExisting) throw new Error('Read-only account storage unavailable');
    return this.restore(await this.store.loadExisting());
  }

  private restore(record: Auth) {
    const { [SESSION_FIELD]: preview, ...auth } = record;
    const { [SESSION_FIELD]: nested, ...host } = (auth[HOST] ?? {}) as Auth;
    const raw = nested ?? preview;
    if (nested !== undefined) {
      if (Object.keys(host).length) auth[HOST] = host;
      else delete auth[HOST];
    }
    const legacy = auth.step as Auth | undefined;
    if (legacy?.type === 'oauth' && (legacy.profile == null || legacy.profile === 'step')) {
      const normalized = channel({ ...legacy, profile: 'step_plan' });
      if (normalized) {
        auth.step = normalized;
        if (auth[HOST] !== undefined) auth[HOST] = savedHostIdentity(legacy, auth[HOST], normalized);
      }
    }
    const saved = raw as { binding?: string; state?: unknown; spare?: unknown; spareHost?: unknown } | undefined;
    const active = channel(auth.step), spare = channel(saved?.spare);
    this.spare = active && spare && isPlan(active) !== isPlan(spare) ? spare : undefined;
    this.spareHost = this.spare && savedHostIdentity(this.spare, saved?.spareHost);
    this.revision = randomUUID();
    this.auth = auth;
    const plan = planAuth(auth, this.spare);
    this.session = saved?.binding === binding(plan) ? parse(saved?.state, plan) : undefined;
    return auth;
  }

  private enqueue(write: () => Promise<void>) {
    const result = this.writes.then(write);
    this.writes = result.catch(() => {});
    return result;
  }

  private async commit(auth: Auth, session: Session | undefined, spare: Channel | undefined, refreshed = false) {
    const data = { ...auth };
    delete data[SESSION_FIELD];
    let spareHost = spare && this.spareHost;
    if (spare && spare !== this.spare) {
      const previous = { step: this.spare, [HOST]: this.spareHost };
      const stored = spare === this.auth.step ? this.auth[HOST]
        : withPluginHostAccount({ step: spare }, previous, true)[HOST];
      spareHost = savedHostIdentity(spare, stored);
    }
    // The previous desktop also strips this entire private field before launching workers.
    if (session || spare) data[HOST] = { ...(auth[HOST] as Auth),
      [SESSION_FIELD]: { binding: binding(planAuth(auth, spare)), state: session, spare, spareHost } };
    await this.store.save(data);
    if (!refreshed && (spare !== this.spare || auth.step !== this.auth.step)) this.revision = randomUUID();
    this.spare = spare;
    this.spareHost = spareHost;
    if (session !== this.session) this.retryAfter = 0;
    this.auth = auth;
    this.session = session;
  }

  savedChannel() {
    if (!this.spare) return;
    const { profile, uid } = this.spare;
    return { profile, revision: this.revision,
      userId: isPlan(this.spare) && typeof uid === 'string' ? uid.trim().slice(0, 256) : undefined };
  }

  requireSaved(revision: string) {
    if (!this.spare || revision !== this.revision) throw new Error('Saved channel changed');
    return this.spare;
  }

  activation(revision: string): Auth {
    return { ...this.auth, step: this.requireSaved(revision), [HOST]: this.spareHost };
  }

  forget(revision: string) {
    return this.enqueue(() => {
      const spare = this.requireSaved(revision);
      return this.commit(this.auth, isPlan(spare) ? undefined : this.session, undefined);
    });
  }

  refreshSavedPlan(revision: string, next: Auth, signal: AbortSignal) {
    return this.enqueue(() => {
      const previous = this.requireSaved(revision), updated = channel(next);
      if (signal.aborted || !updated || !isPlan(previous) || previous.profile !== updated.profile
        || previous.uid !== updated.uid || typeof updated.expires !== 'number' || !Number.isFinite(updated.expires)
        || updated.expires <= Date.now() + 60000)
        throw new Error('Saved Plan credential changed');
      return this.commit(this.auth, this.session, updated, true);
    });
  }

  save(auth: Auth, login?: AccountWrite) {
    return this.enqueue(() => {
      const current = channel(this.auth.step), target = channel(auth.step);
      if (login && 'activate' in login) {
        if (!current || this.requireSaved(login.activate) !== target || auth[HOST] !== this.spareHost)
          throw new Error('Saved channel changed');
        return this.commit(auth, this.session, current);
      }
      if (login?.retainOther && target) {
        const spare = current && isPlan(current) !== isPlan(target) ? current : this.spare;
        return this.commit(auth, isPlan(target) ? parse(login.session, auth) : this.session, spare);
      }
      const before = this.auth.step as Auth | undefined, after = auth.step as Auth | undefined;
      const same = binding(auth) === binding(this.auth) || (before?.uid && before.uid === after?.uid && before.profile === after?.profile);
      const spare = !login && target && current?.profile === target.profile ? this.spare : undefined;
      return this.commit(auth, login ? parse(login.session, auth)
        : (spare && isPlan(spare)) || (same && binding(auth)) ? this.session : undefined, spare, !login && !!same);
    });
  }

  status() {
    if (!this.session) return 'missing';
    return this.session.accessExpiresAt > Date.now() / 1000 ? 'present' : 'needs-refresh';
  }

  async renew(force = false): Promise<boolean> {
    const session = this.session;
    if (!session || (!force && session.accessExpiresAt > Date.now() / 1000 + 300)
      || performance.now() < this.retryAfter) return false;
    if (this.pending?.session === session) return this.pending.result;
    const result = this.exchange(session).catch(() => {
      if (this.session === session) this.retryAfter = performance.now() + 30000;
      return false;
    });
    this.pending = { session, result };
    try { return await result; }
    finally { if (this.pending?.result === result) this.pending = undefined; }
  }

  private async exchange(session: Session) {
    const next = session.refreshExpiresAt !== undefined && session.refreshExpiresAt + 3600 <= Date.now() / 1000
      ? null : await this.refresh(session);
    let renewed = false;
    await this.enqueue(async () => {
      if (this.session !== session) return;
      const updated = parse(next, planAuth(this.auth, this.spare));
      if (next !== null && !updated) throw new Error('Invalid account refresh');
      await this.commit(this.auth, updated, this.spare);
      renewed = !!updated && updated.accessExpiresAt > Date.now() / 1000;
    });
    return renewed;
  }
}
