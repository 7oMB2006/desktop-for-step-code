import type { AudioCapability, Capability } from '../../examples/plugins/host-client/protocol.mjs';

export const audioModels = {
  'model.audio': 'stepaudio-3-gen', 'model.music': 'stepaudio-3-music', 'model.transcription': 'stepaudio-3-asr',
  'model.realtime': 'stepaudio-3-realtime', 'model.audiochat': 'stepaudio-3-chat',
} as const satisfies Record<AudioCapability, string>;
export const audioCapability = (id: string): id is AudioCapability => Object.hasOwn(audioModels, id);

export type StepHostRoute = { channel: 'plan' | 'api'; region: 'cn' | 'oversea'; allowedModels?: string[] };
export type Step5CatalogUnavailable = 'model-not-listed' | 'account-catalog-denied' | 'account-catalog-missing' | 'account-catalog-failed';
export type StepHostUnavailable = 'channel-unconfirmed' | 'region-unconfirmed' | 'model-not-adapted' | 'model-not-selected' | 'plan-preview-retired'
  | 'model-not-shared' | Step5CatalogUnavailable;

export const STEP_ASR_MODEL = 'stepaudio-2.5-asr';
const STEP_ASR_MAX = 'stepaudio-3-asr-max';
export const STEP_TTS_MODEL = 'stepaudio-2.5-tts';
const STEP_TTS_3 = 'stepaudio-3-tts';
type AudioRoute = { channel?: 'plan' | 'api'; region?: 'cn' | 'global' | 'oversea' };
export function defaultStepAudio(id: 'model.asr' | 'model.tts', route?: AudioRoute) {
  const plan = route?.channel === 'plan' && route.region === 'cn';
  return id === 'model.asr' ? (plan ? STEP_ASR_MAX : STEP_ASR_MODEL) : (plan ? STEP_TTS_3 : STEP_TTS_MODEL);
}
export const STEP_5_MODEL = 'step-5';
export const STEP_VISUAL_MODELS: readonly string[] = [STEP_5_MODEL, 'step-5-preview', 'step-3.7-flash'];

export function isStepPreview(model?: { provider: string; id: string }) {
  return model?.provider === 'step' && model.id === 'step-5-preview';
}

// Adapter allowlist, not a promise of individual account entitlement.
export const stepTtsModels: ReadonlyArray<{ id: string; apiOnly?: true; chinaOnly?: true; planRegion?: 'cn' }> = [
  { id: STEP_TTS_MODEL },
  { id: STEP_TTS_3, planRegion: 'cn' },
  { id: 'step-tts-2', apiOnly: true, chinaOnly: true },
  { id: 'step-tts-mini', apiOnly: true, chinaOnly: true },
];

export function stepTtsUnavailable(route: StepHostRoute | undefined, model: string): StepHostUnavailable | undefined {
  const entry = stepTtsModels.find(item => item.id === model);
  if (!entry) return 'model-not-adapted';
  if (entry.planRegion && route?.channel !== 'api' && route?.region !== entry.planRegion) return 'region-unconfirmed';
  if (entry.apiOnly && route?.channel !== 'api') return 'channel-unconfirmed';
  if (entry.chinaOnly && route?.region !== 'cn') return 'region-unconfirmed';
}

export function stepHostModels(id: Capability, route?: StepHostRoute, pluginId?: string): readonly string[] {
  if (pluginId === 'catalyst' && id === 'model.asr' && route?.channel === 'plan' && route.region === 'cn')
    return [audioModels['model.transcription'], STEP_ASR_MAX, STEP_ASR_MODEL];
  if (audioCapability(id)) return [audioModels[id]];
  switch (id) {
    case 'model.asr': case 'model.tts': {
      const preferred = defaultStepAudio(id, route);
      const models = id === 'model.asr' ? [STEP_ASR_MODEL, STEP_ASR_MAX] : stepTtsModels.map(entry => entry.id);
      return [preferred, ...models.filter(model => model !== preferred)];
    }
    case 'model.text': case 'model.image': case 'model.video': return STEP_VISUAL_MODELS;
    default: return [];
  }
}

export function stepHostUnavailable(id: Capability, route: StepHostRoute,
  model: string | undefined, pluginId?: string): StepHostUnavailable | undefined {
  if (!model) return 'model-not-selected';
  if (route.allowedModels && !route.allowedModels.includes(model)) return 'model-not-shared';
  if (!stepHostModels(id, route, pluginId).includes(model)) return 'model-not-adapted';
  if (audioCapability(id) && route.region !== 'cn') return 'region-unconfirmed';
  if (model === STEP_ASR_MAX && route.region !== 'cn') return 'region-unconfirmed';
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
