import type { Model, ModelAvailabilityIssue } from '../src/contracts';
import { isStepPreview, STEP_5_MODEL } from '../src/step-host-catalog';
import { activeHistory, type HistoryEntry } from './session-branching';
import { isImportedHistoryEntry } from './session-transcript';
import type { SessionRuntime } from './session-runtimes';

export type ModelPreference = Pick<Model, 'provider' | 'id' | 'name'>;

export function modelPreference(value: unknown): ModelPreference | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { provider, id, name } = value as Partial<ModelPreference>;
  if (typeof provider !== 'string' || !provider.trim() || provider.length > 200
    || typeof id !== 'string' || !id.trim() || id.length > 300) return undefined;
  return { provider, id, name: typeof name === 'string' && name.length <= 300 && name.trim() ? name : id };
}

export function preferredModel(models: Model[], preferred: ModelPreference | undefined, fallback?: Model): Model | undefined {
  if (!preferred) return fallback;
  return models.find(model => model.provider === preferred.provider && model.id === preferred.id) ?? preferred;
}

export function defaultModelPreference(model: ModelPreference | undefined, plan: boolean) {
  return plan && isStepPreview(model) ? { provider: 'step', id: STEP_5_MODEL, name: STEP_5_MODEL } : model;
}

export function savedSessionModel(entries: HistoryEntry[], leafId: string | null): ModelPreference | undefined {
  const path = activeHistory(entries, leafId).filter(entry => !isImportedHistoryEntry(entry)).reverse();
  for (const entry of path) {
    if (entry.type === 'model_change') {
      const change = entry as HistoryEntry & { provider?: string; modelId?: string };
      const model = modelPreference({ provider: change.provider, id: change.modelId });
      if (model) return model;
    }
  }
  for (const entry of path) {
    if (entry.type === 'message' && entry.message?.role === 'assistant') {
      const model = modelPreference({ provider: entry.message.provider, id: entry.message.model });
      if (model) return model;
    }
  }
}

export class UnavailableModelError extends Error {
  constructor(message: string, readonly issue: ModelAvailabilityIssue) { super(message); }
}

export function unavailableModel(model: ModelPreference, language: 'zh' | 'en' = 'en', reason: ModelAvailabilityIssue['reason'] = 'not-listed') {
  return new UnavailableModelError(language === 'zh'
    ? `模型 ${model.provider}/${model.id} 当前不可用。请检查供应商配置或稍后重试，未自动切换到其他模型。`
    : `Model ${model.provider}/${model.id} is unavailable. Check its provider configuration or retry; no alternative model was selected.`, { model, reason });
}

export async function restoreSelectedModel(worker: SessionRuntime, expected?: ModelPreference, language: 'zh' | 'en' = 'en', explicit = false) {
  if (!expected) return;
  const selected = worker.models.find(model => model.provider === expected.provider && model.id === expected.id);
  if (!selected) throw unavailableModel(expected, language);
  if (!explicit && worker.state?.model?.provider === expected.provider && worker.state.model.id === expected.id) return;
  const rpc = worker.rpc, sessionId = worker.state?.sessionId;
  await rpc.request('set_model', { provider: selected.provider, modelId: selected.id });
  const state = await rpc.request('get_state');
  if (worker.rpc !== rpc || sessionId !== state.sessionId) throw new Error('Session changed while selecting model');
  if (state.model?.provider !== expected.provider || state.model.id !== expected.id)
    throw unavailableModel(expected, language, 'not-confirmed');
  worker.state = state;
}
