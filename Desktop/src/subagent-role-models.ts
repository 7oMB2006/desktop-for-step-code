import type { Model } from './contracts';

export const subagentRoles = ['general', 'explore', 'review', 'planner'] as const;
export type SubagentRole = typeof subagentRoles[number];
export const subagentEfforts = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export type SubagentEffort = typeof subagentEfforts[number];
export type SubagentRoleModel = { provider: string; id: string; effort?: SubagentEffort };
export type SubagentRoleModels = Partial<Record<SubagentRole, SubagentRoleModel>>;
export type SubagentRoleSettings = { values: SubagentRoleModels; available: boolean; modelOnly?: boolean };

export function isSubagentRole(value: unknown): value is SubagentRole {
  return subagentRoles.some(role => role === value);
}

export function parseSubagentRoleModel(value: unknown): SubagentRoleModel {
  const row = value as Partial<SubagentRoleModel> | null;
  if (!row || typeof row.provider !== 'string' || !row.provider || row.provider.length > 200 || /[\/\s:]/.test(row.provider)
    || typeof row.id !== 'string' || !row.id || row.id.length > 300 || /[\r\n\0]/.test(row.id)
    || (row.effort !== undefined && !subagentEfforts.includes(row.effort))) throw new Error('Invalid subagent role model');
  return { provider: row.provider, id: row.id, ...(row.effort === undefined ? {} : { effort: row.effort }) };
}

export const subagentModelId = (model: Pick<Model, 'provider' | 'id'>) => `${model.provider}/${model.id}`;

export function subagentModelCatalog(models: readonly Model[]): ReadonlyMap<string, Model> {
  const catalog = new Map<string, Model>();
  for (const model of models) {
    const ref = subagentModelId(model);
    if (!model.catalogFallback && !catalog.has(ref) && model.provider.length <= 200 && /^[^\s/:\x00-\x1f]+$/u.test(model.provider)
      && ref.length <= 220 && /^[^\s\x00-\x1f]+$/u.test(model.id)) catalog.set(ref, model);
  }
  return catalog;
}

export function subagentModelLevels(model: Model): SubagentEffort[] {
  if (model.thinkingServiceDefault) return [];
  if (model.reasoning === false) return ['off'];
  const map = model.thinkingLevelMap;
  if (map) return subagentEfforts.filter(level => typeof map[level] === 'string');
  return subagentEfforts.filter(level => model.thinkingLevels?.includes(level));
}

export function validSubagentModel(catalog: ReadonlyMap<string, Model>, value: SubagentRoleModel): boolean {
  const model = catalog.get(subagentModelId(value));
  return Boolean(model && model.provider === value.provider && model.id === value.id
    && (value.effort === undefined || subagentModelLevels(model).includes(value.effort)));
}

export type SubagentModelEvidence = SubagentRoleModel & { effort: SubagentEffort; source: 'role' | 'inherited' | 'definition' | 'explicit' };

export function readSubagentModelEvidence(value: unknown): SubagentModelEvidence | undefined {
  const source = (value as { source?: unknown } | null)?.source;
  if (source !== 'role' && source !== 'inherited' && source !== 'definition' && source !== 'explicit') return undefined;
  try {
    const { provider, id, effort } = parseSubagentRoleModel(value);
    return effort === undefined ? undefined : { provider, id, effort, source };
  } catch { return undefined; }
}
