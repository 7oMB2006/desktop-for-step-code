import { createHash, createHmac } from 'node:crypto';
import { MODEL_SERVICES_FIELD, type ModelPolicy, type ModelServicesSettings } from '../src/model-services';
import { providerBrandFor } from '../src/provider-presets';
import { projectedProvider, providerList } from './custom-providers';
import type { WorkerRoute } from '../src/worker-management';
import type { WorkerAccount } from './worker-model';

export type WorkerSource = { route: WorkerRoute; account: WorkerAccount; mapping: Record<string, string> };

// Opaque IDs bind the exact endpoint, credential and model configuration. A
// replacement provider must be authorized again, even if its label is unchanged.
type RoutingConfig = { policy: ModelPolicy; bindings?: Record<string, string>; workerBindings?: Record<string, string> };
function* candidates(auth: Record<string, unknown>) {
  const config = auth[MODEL_SERVICES_FIELD] as RoutingConfig | undefined;
  for (const p of providerList(auth)) {
    if (!p.enabled || p.keyless || p.api !== 'openai-completions' || !p.baseUrl.startsWith('https://')) continue;
    const key = (auth[p.id] as { key?: string } | undefined)?.key;
    if (!key) continue;
    const projected = projectedProvider(p).models[0];
    const legacyChat = !!projected && 'compat' in projected && 'maxTokensField' in projected.compat
      && projected.compat.maxTokensField === 'max_tokens';
    for (const m of p.models) {
      if (m.contextWindow < 8192 || m.maxTokens < 2) continue;
      const ref = createHash('sha256').update(JSON.stringify(['worker', p.id, p.baseUrl, config?.bindings?.[p.id], m])).digest('hex');
      const mapping: Record<string, string> = {};
      for (const level of m.reasoning ? m.thinkingLevels ?? [] : []) {
        const wire = m.thinkingControl?.mapping?.[level] ?? level;
        if (level !== 'off' && /^(minimal|low|medium|high|xhigh)$/u.test(wire)) mapping[level] = wire;
      }
      yield { p, m, ref, mapping, legacyChat, key };
    }
  }
}

export function workerResources(auth: Record<string, unknown>): NonNullable<ModelServicesSettings['workerResources']> {
  return Array.from(candidates(auth), ({ p, m, ref }) => ({
    ref, source: p.id, provider: p.id, providerName: p.name, providerBrand: providerBrandFor(p),
    model: m.id, name: m.name || m.id, destination: new URL(p.baseUrl).origin, billing: 'custom',
  }));
}

export function workerSources(auth: Record<string, unknown>, secret: string): WorkerSource[] {
  const out: WorkerSource[] = [];
  const config = auth[MODEL_SERVICES_FIELD] as RoutingConfig | undefined;
  const pool = config?.policy.workerPool;
  if (!pool?.members.length) return out;
  for (const { p, m, ref, mapping, legacyChat, key } of candidates(auth)) {
      const generation = config?.workerBindings?.[ref];
      if (!generation || !pool.members.includes(ref)) continue;
      const id = createHmac('sha256', secret).update(JSON.stringify(['worker-route', ref, generation, p.name, key])).digest('hex');
      out.push({ route: { id, model: m.id, provider: p.name, efforts: Object.keys(mapping) }, mapping,
        account: { id, channel: 'custom', endpoint: p.baseUrl.replace(/\/+$/u, ''), key,
          legacyChat,
          limits: { contextWindow: Math.min(m.contextWindow, 1048576),
            maxTokens: Math.min(m.maxTokens, Math.floor(m.contextWindow / 2), 32768), source: 'configured' } } });
  }
  return out;
}

// Vault writes replace the snapshots. Never rehash all models per SSE chunk.
export function activeWorkerSources() {
  const cache = new WeakMap<object, { secret: string; sources: WorkerSource[] }>();
  const catalog = (auth: Record<string, unknown>, secret: string) => {
    const cached = cache.get(auth);
    if (cached?.secret === secret) return cached.sources;
    const sources = workerSources(auth, secret);
    cache.set(auth, { secret, sources });
    return sources;
  };
  return (saved: Record<string, unknown>, active: Record<string, unknown>, secret: string) => {
    const applied = catalog(active, secret);
    if (saved === active) return applied;
    const allowed = new Set(catalog(saved, secret).map(s => s.route.id));
    return applied.filter(s => allowed.has(s.route.id));
  };
}
