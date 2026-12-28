export const MODEL_SERVICES_FIELD = '__desktopModelServices';
export const JEV_MODEL_REF = 'jev';
export const DECISIONS_PREFIX = 'decisions:';
export const TEXT_POOLS = ['auxiliary', 'decision'] as const;
export type PluginTextOption = {
  selector: string; model: string;
  pool?: typeof TEXT_POOLS[number];
  selection: 'fixed' | 'default' | 'member';
};

export function textOptionLabel(option: PluginTextOption & { label: string }, zh: boolean) {
  if (!option.pool) return `${zh ? '固定资源' : 'Fixed resource'} · ${option.label}`;
  const pool = option.pool === 'auxiliary' ? (zh ? '辅助池' : 'Auxiliary') : (zh ? '决策池' : 'Decision');
  const mode = option.selection === 'default' ? (zh ? '跟随默认' : 'Follow default') : (zh ? '固定成员' : 'Pin member');
  return `${pool} · ${mode} · ${option.label}`;
}
export type TextResource = {
  hostOnly?: boolean;
  decisionsRef?: string;
  providerBrand?: import('./provider-presets').ProviderBrandId;
  maxTokens?: number;
  ref: string; source: string; provider: string; providerName: string; model: string; name: string;
  billing: 'plan' | 'api' | 'custom'; destination: string;
  pluginModels?: string[];
};
// Bare sources include future models. A pinned list only includes explicit source/model pairs.
export function sharedModel(share: string[], source: string, model: string) {
  return share.includes(source) || share.includes(`${source}:${model}`);
}
export function pluginSources(resources: TextResource[]) {
  const groups = new Map<string, { source: string; name: string; brand?: TextResource['providerBrand']; destination: string; models: Set<string> }>();
  for (const r of resources) {
    if (r.hostOnly) continue;
    const group = groups.get(r.source) ?? { source: r.source, name: r.providerName, brand: r.providerBrand, destination: r.destination, models: new Set<string>() };
    if (r.model.length <= 160) group.models.add(r.model);
    for (const model of r.pluginModels ?? []) group.models.add(model);
    groups.set(r.source, group);
  }
  return [...groups.values()];
}
export type ModelPool = {
  members: string[];
  default: string | null;
};
export type ModelPurpose = 'title' | 'next' | 'completion' | 'decision';
export type ModelPolicy = {
  workerPool?: Pick<ModelPool, 'members'>;
  auxiliaryPool: ModelPool;
  decisionPool: ModelPool;
  title: string;
  next: string;
  completion: string;
  completionContextTarget?: string;
  history: boolean;
  decision: string;
  share: string[];
};
export type LegacyModelPolicy = Omit<ModelPolicy, 'auxiliaryPool' | 'decisionPool'> & {
  auxiliary: string | null;
};
export type ModelServicesSettings = {
  workerResources?: TextResource[];
  pluginAccount?: TextResource;
  revision: number; policy: ModelPolicy; resources: TextResource[]; hasJevKey: boolean;
};
export type ModelServicesSave = Pick<ModelServicesSettings, 'revision' | 'policy'> & {
  jevKey?: string | null; confirmDraftTarget?: string;
};

export function purposeTarget(policy: ModelPolicy, purpose: ModelPurpose): string | null {
  const pool = purpose === 'decision' ? policy.decisionPool : policy.auxiliaryPool;
  const selected = policy[purpose];
  const ref = selected === 'inherit' ? pool.default : selected;
  return ref && ref !== 'off' && ref !== 'legacy' && ref !== 'inherit' && pool.members.includes(ref) ? ref : null;
}

export function draftTarget(policy: ModelPolicy) {
  return purposeTarget(policy, 'completion');
}

export function normalizeModelPolicy(policy: ModelPolicy | LegacyModelPolicy): ModelPolicy {
  if (!('auxiliary' in policy)) return policy.workerPool
    ? { ...policy, workerPool: { members: policy.workerPool.members } } : policy;
  const { auxiliary, decision, ...rest } = policy;
  const refs = [auxiliary, policy.title, policy.next, policy.completion]
    .filter((ref): ref is string => !!ref && !['off', 'legacy', 'inherit'].includes(ref));
  const decisionDefault = decision === 'off' ? null : decision;
  return {
    ...rest,
    auxiliaryPool: { members: [...new Set(refs)], default: auxiliary },
    decisionPool: { members: decisionDefault ? [decisionDefault] : [], default: decisionDefault },
    decision: decisionDefault ? 'inherit' : 'off',
  };
}

export function defaultModelPolicy(): ModelPolicy {
  return {
    auxiliaryPool: { members: [], default: null },
    decisionPool: { members: [], default: null },
    title: 'legacy', next: 'off', completion: 'off', history: false, decision: 'off', share: [],
  };
}
