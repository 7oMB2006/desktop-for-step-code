import type { Capability } from '../../examples/plugins/host-client/protocol.mjs';

export type StepHostRoute = { channel: 'plan' | 'api'; region: 'cn' | 'oversea'; allowedModels?: string[] };
export type Step5CatalogUnavailable = 'model-not-listed' | 'account-catalog-denied' | 'account-catalog-missing' | 'account-catalog-failed';
export type StepHostUnavailable = 'channel-unconfirmed' | 'region-unconfirmed' | 'model-not-adapted' | 'model-not-selected' | 'plan-preview-retired'
  | 'model-not-shared' | Step5CatalogUnavailable;

export const STEP_ASR_MODEL = 'stepaudio-2.5-asr';
export const STEP_TTS_MODEL = 'stepaudio-2.5-tts';
export const STEP_5_MODEL = 'step-5';
export const STEP_VISUAL_MODELS: readonly string[] = [STEP_5_MODEL, 'step-5-preview', 'step-3.7-flash'];

export function isStepPreview(model?: { provider: string; id: string }) {
  return model?.provider === 'step' && model.id === 'step-5-preview';
}

// Adapter allowlist, not a promise of individual account entitlement.
export const stepTtsModels: ReadonlyArray<{ id: string; apiOnly?: true; chinaOnly?: true }> = [
  { id: STEP_TTS_MODEL },
  { id: 'stepaudio-3-tts', apiOnly: true },
  { id: 'step-tts-2', apiOnly: true, chinaOnly: true },
  { id: 'step-tts-mini', apiOnly: true, chinaOnly: true },
];

export function stepTtsUnavailable(route: StepHostRoute | undefined, model: string): StepHostUnavailable | undefined {
  const entry = stepTtsModels.find(item => item.id === model);
  if (!entry) return 'model-not-adapted';
  if (entry.apiOnly && route?.channel !== 'api') return 'channel-unconfirmed';
  if (entry.chinaOnly && route?.region !== 'cn') return 'region-unconfirmed';
}

export function stepHostModels(id: Capability): readonly string[] {
  switch (id) {
    case 'model.asr': return [STEP_ASR_MODEL];
    case 'model.tts': return stepTtsModels.map(entry => entry.id);
    case 'model.text': case 'model.image': case 'model.video': return STEP_VISUAL_MODELS;
    default: return [];
  }
}

export function stepHostUnavailable(id: Capability, route: StepHostRoute,
  model: string | undefined): StepHostUnavailable | undefined {
  if (!model) return 'model-not-selected';
  if (route.allowedModels && !route.allowedModels.includes(model)) return 'model-not-shared';
  if (!stepHostModels(id).includes(model)) return 'model-not-adapted';
  if (model === 'step-5-preview' && route.channel === 'plan') return 'plan-preview-retired';
  if (id === 'model.tts') return stepTtsUnavailable(route, model);
}

export function step5CatalogCode(reason: Step5CatalogUnavailable) {
  switch (reason) {
    case 'account-catalog-denied': return 'AUTHORIZATION_REQUIRED';
    case 'account-catalog-failed': return 'PROVIDER_FAILED';
    default: return 'CAPABILITY_UNAVAILABLE';
  }
}
