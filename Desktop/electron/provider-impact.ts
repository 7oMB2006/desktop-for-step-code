import { isDeepStrictEqual } from 'node:util';
import { projectedProvider, providerList } from './custom-providers';
import { providerBrandFor, providerPresetFor } from '../src/provider-presets';

type AuthData = Record<string, unknown>;
export type ProviderChangeKind = 'display' | 'catalog' | 'routing' | 'credential' | 'disabled' | 'deleted';
export interface ProviderImpact {
  providerId: string;
  kinds: ProviderChangeKind[];
  modelIds: string[];
  addedModelIds: string[];
  removedModelIds: string[];
}

export function isAdditiveModelCatalog(applied: AuthData, next: AuthData): boolean {
  const oldProviders = providerList(applied);
  const newProviders = providerList(next);
  if (!isDeepStrictEqual(oldProviders.map(provider => provider.id), newProviders.map(provider => provider.id))) return false;
  const withoutProviders = (auth: AuthData) => Object.fromEntries(
    Object.entries(auth).filter(([key]) => key !== '__desktopCustomProviders'));
  if (!isDeepStrictEqual(withoutProviders(applied), withoutProviders(next))) return false;
  let added = false;
  for (let i = 0; i < oldProviders.length; i++) {
    const old = oldProviders[i], replacement = newProviders[i];
    const { models: oldModels, ...oldFields } = old;
    const { models: newModels, ...newFields } = replacement;
    if (!isDeepStrictEqual(oldFields, newFields)) return false;
    const ids = new Set(oldModels.map(model => model.id));
    const retained = newModels.filter(model => ids.has(model.id));
    if (!isDeepStrictEqual(oldModels, retained)) return false;
    const oldProjection = projectedProvider(old).models;
    const newProjection = projectedProvider(replacement).models.filter(model => ids.has(model.id));
    if (!isDeepStrictEqual(oldProjection, newProjection)) return false;
    if (newModels.length > oldModels.length) {
      if (!old.enabled) return false;
      added = true;
    }
  }
  return added;
}

// Compare against the configuration actually held by consumers, not merely the
// last saved version. A saved-only addition can then be removed without
// needlessly waiting for unrelated runtimes.
export function needIdleBeforeProviderSave(applied: AuthData, next: AuthData): boolean {
  const nextProviders = new Map(providerList(next).map(provider => [provider.id, provider]));
  return providerList(applied).some(old => {
    if (!old.enabled) return false;
    const replacement = nextProviders.get(old.id);
    if (!replacement || !replacement.enabled) return true;
    if (old.baseUrl !== replacement.baseUrl || old.api !== replacement.api ||
        old.keyless !== replacement.keyless || old.presetId !== replacement.presetId) return true;
    if (!old.keyless && !isDeepStrictEqual(applied[old.id], next[old.id])) return true;
    const nextModels = new Set(replacement.models.map(model => model.id));
    return old.models.some(model => !nextModels.has(model.id));
  });
}

// This is a comparison of saved custom-provider state, not proof of runtime
// reload support. Never return the compared objects or credential material.
export function analyzeProviderImpact(before: AuthData, after: AuthData): ProviderImpact[] {
  const oldProviders = new Map(providerList(before).map(p => [p.id, p]));
  const newProviders = new Map(providerList(after).map(p => [p.id, p]));
  const result: ProviderImpact[] = [];
  for (const id of new Set([...oldProviders.keys(), ...newProviders.keys()])) {
    const old = oldProviders.get(id);
    const next = newProviders.get(id);
    const kinds = new Set<ProviderChangeKind>();
    const affected = new Set<string>();
    const oldIds = new Set(old?.models.map(model => model.id) ?? []);
    const newIds = new Set(next?.models.map(model => model.id) ?? []);
    if (!old || !next) {
      kinds.add(next ? 'catalog' : 'deleted');
      for (const model of (old ?? next)!.models) affected.add(model.id);
    } else {
      const oldProjection = projectedProvider(old);
      const newProjection = projectedProvider(next);
      if (old.name !== next.name || providerBrandFor(old) !== providerBrandFor(next) ||
          providerPresetFor(old)?.billing !== providerPresetFor(next)?.billing ||
          !isDeepStrictEqual(old.models, next.models)) kinds.add('display');
      if (old.baseUrl !== next.baseUrl || old.api !== next.api || old.keyless !== next.keyless) kinds.add('routing');
      if (old.keyless !== next.keyless ||
          (!old.keyless && !next.keyless && !isDeepStrictEqual(before[id], after[id]))) kinds.add('credential');
      if (old.enabled && !next.enabled) kinds.add('disabled');
      if (!old.enabled && next.enabled) kinds.add('catalog');
      if (!isDeepStrictEqual(oldProjection.models, newProjection.models)) kinds.add('catalog');
      const oldModels = new Map(old.models.map((model, index) => [model.id, { model, projection: oldProjection.models[index] }]));
      const newModels = new Map(next.models.map((model, index) => [model.id, { model, projection: newProjection.models[index] }]));
      for (const modelId of new Set([...oldModels.keys(), ...newModels.keys()])) {
        if (!isDeepStrictEqual(oldModels.get(modelId), newModels.get(modelId))) affected.add(modelId);
      }
      if (kinds.size && (old.name !== next.name || old.enabled !== next.enabled ||
          kinds.has('routing') || kinds.has('credential') ||
          !isDeepStrictEqual(oldProjection.models.map(model => model.id), newProjection.models.map(model => model.id)))) {
        for (const modelId of [...oldModels.keys(), ...newModels.keys()]) affected.add(modelId);
      }
      // Preserve otherwise unprojected metadata changes conservatively.
      if (!isDeepStrictEqual(old, next) && !kinds.size) {
        kinds.add('display');
        for (const modelId of [...oldModels.keys(), ...newModels.keys()]) affected.add(modelId);
      }
    }
    if (kinds.size) result.push({ providerId: id, kinds: [...kinds], modelIds: [...affected],
      addedModelIds: [...newIds].filter(modelId => !oldIds.has(modelId)),
      removedModelIds: [...oldIds].filter(modelId => !newIds.has(modelId)) });
  }
  return result;
}
