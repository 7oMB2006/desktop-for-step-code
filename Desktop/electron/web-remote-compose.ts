import { MAX_ANNOTATION_LENGTH, quotePrompt, type ChatQuote } from '../src/chat-quotes';
import type { Model, ModelSelection } from '../src/contracts';
import { emptyLaunch, type LaunchState } from '../src/launch-state';
import type { WebRemoteMobileCompose, WebRemoteModelChoice } from '../src/web-remote';
import { modelThinkingLevels } from './model-selection';
import { isPermissionPreset } from './permission-status';
import { THINKING_LEVELS } from './provider-discovery';

const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/u;
const reserved = /^(?:\/|!|(?:ultracode|ultraloop):)/iu;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const unsafeModelText = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const modelText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max && !!value.trim() && !unsafeModelText.test(value);
const modelIdentity = (value: unknown): value is Pick<Model, 'provider' | 'id'> =>
  record(value) && modelText(value.provider, 200) && modelText(value.id, 300);
const allowedLevel = (value: unknown): value is string => typeof value === 'string' && THINKING_LEVELS.includes(value);

export function mobileModelChoice(model: unknown, thinkingLevel?: unknown): WebRemoteModelChoice | undefined {
  if (!modelIdentity(model)) return;
  return { provider: model.provider, id: model.id, ...(allowedLevel(thinkingLevel) ? { thinkingLevel } : {}) };
}

export function mobileModelSelection(models: readonly Model[], requested: WebRemoteModelChoice): ModelSelection | undefined {
  const model = models.find(candidate => candidate.provider === requested.provider && candidate.id === requested.id);
  if (!model || requested.thinkingLevel !== undefined
    && (model.thinkingServiceDefault || !modelThinkingLevels(model).includes(requested.thinkingLevel))) return;
  return { model, thinkingLevel: requested.thinkingLevel };
}

export function mobileModelCatalog(models: readonly Model[]): Model[] {
  const result = new Map<string, Model>();
  for (const model of models) {
    if (result.size >= 512) break;
    const identity = mobileModelChoice(model);
    if (!identity) continue;
    const key = JSON.stringify([identity.provider, identity.id]);
    if (result.has(key)) continue;
    // Runtime models can carry connection fields beyond the UI type.
    result.set(key, {
      ...identity, name: modelText(model.name, 300) ? model.name : identity.id,
      ...(modelText(model.providerName, 200) ? { providerName: model.providerName } : {}),
      thinkingLevels: model.thinkingServiceDefault ? [] : [...new Set(modelThinkingLevels(model).filter(allowedLevel))],
      ...(model.thinkingServiceDefault === true ? { thinkingServiceDefault: true } : {}),
      ...(model.capabilitySources?.contextWindow !== 'default' && Number.isSafeInteger(model.contextWindow)
        && model.contextWindow! > 0 ? { contextWindow: model.contextWindow } : {}),
      ...(model.capabilitySources?.maxTokens !== 'default' && Number.isSafeInteger(model.maxTokens)
        && model.maxTokens! > 0 ? { maxTokens: model.maxTokens } : {}),
      ...(Array.isArray(model.input)
        ? { input: [...new Set(model.input.filter(value => ['text', 'image', 'audio', 'video', 'file'].includes(value)))] } : {}),
    });
  }
  return [...result.values()];
}

export function validWebRemoteMessage(value: unknown, mobile = false): value is string {
  return typeof value === 'string' && !!value.trim() && Buffer.byteLength(value) <= 4096
    && !controls.test(value) && !(mobile ? reserved : /^(?:\/|!|ultracode:)/iu).test(value.trimStart());
}

export function parseMobileCompose(input: unknown): WebRemoteMobileCompose | undefined {
  if (!record(input) || Object.keys(input).some(key => !['permission', 'expectedPlan', 'model', 'mode', 'ultracode', 'review', 'quotes'].includes(key))
    || !isPermissionPreset(input.permission)
    || typeof input.expectedPlan !== 'boolean'
    || (input.mode !== undefined && input.mode !== 'plan' && input.mode !== 'goal')
    || (input.ultracode !== undefined && input.ultracode !== true)
    || (input.review !== undefined && (input.review !== true || input.mode || input.ultracode))) return;
  const requested = input.model;
  const model = record(requested) ? mobileModelChoice(requested, requested.thinkingLevel) : undefined;
  if (requested !== undefined && (!record(requested) || !model
    || Object.keys(requested).some(key => !['provider', 'id', 'thinkingLevel'].includes(key))
    || requested.thinkingLevel !== undefined && model.thinkingLevel === undefined)) return;
  const quotes = input.quotes === undefined ? [] : input.quotes;
  if (!Array.isArray(quotes) || quotes.length > 8 || quotes.some(quote => !record(quote)
    || Object.keys(quote).some(key => !['role', 'text', 'annotation'].includes(key))
    || (quote.role !== 'user' && quote.role !== 'assistant')
    || typeof quote.text !== 'string' || !quote.text.trim() || controls.test(quote.text)
    || (quote.annotation !== undefined && (typeof quote.annotation !== 'string'
      || !quote.annotation.trim() || quote.annotation.length > MAX_ANNOTATION_LENGTH || controls.test(quote.annotation))))
    || Buffer.byteLength(quotes.flatMap(quote => quote.annotation ? [quote.text, quote.annotation] : [quote.text]).join('\n')) > 8192) return;
  // Normalize the input so reordering JSON keys cannot change its receipt identity.
  return { permission: input.permission, expectedPlan: input.expectedPlan,
    ...(model ? { model } : {}),
    ...(input.mode ? { mode: input.mode } : {}),
    ...(input.ultracode ? { ultracode: true } : {}),
    ...(input.review ? { review: true } : {}),
    ...(quotes.length ? { quotes: quotes.map(({ role, text, annotation }) =>
      ({ role, text, ...(annotation ? { annotation } : {}) })) } : {}) };
}

export function mobilePrompt(message: string, options: WebRemoteMobileCompose, language: 'zh' | 'en') {
  const quotes: ChatQuote[] = options.quotes?.map(({ role, text, annotation }, index) => ({
    id: String(index), messageIndex: 0, role, text, markdown: text, startOffset: 0, endOffset: text.length, annotation,
  })) ?? [];
  return quotePrompt(message, quotes, language);
}

export function mobileLaunch(options: WebRemoteMobileCompose): LaunchState {
  return { ...emptyLaunch(), plan: options.mode === 'plan', goalArmed: options.mode === 'goal',
    ultracodeArmed: options.ultracode ?? false, reviewArmed: options.review ?? false };
}
