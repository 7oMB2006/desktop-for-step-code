import { providerList } from './custom-providers';
import { supportsTitleModel } from '../src/session-title-model';
import type { ModelIdentity } from '../src/model-favorites';
import type { ProviderApi } from '../src/contracts';
import { providerAnthropicMessagesPath } from '../src/provider-presets';

const MAX_RESPONSE_BYTES = 16 * 1024;

export type TextRoute = { endpoint: string; key?: string; api: ProviderApi; model: string; maxTokens: number;
  billing: 'plan' | 'api' | 'custom'; lowEffort?: boolean };
export type TextUsage = { inputTokens?: number; outputTokens?: number; reasoningTokens?: number; totalTokens?: number };
export type TextFetch = (url: string, options: RequestInit) => Promise<Response>;
export type TextFailure = { stage: 'response'; reason: 'http-error'; status: number }
  | { stage: 'response'; reason: 'empty-body' | 'response-too-large' | 'invalid-json' | 'provider-error'
    | 'incomplete' | 'output-limit' | 'invalid-text' };

// Resolve only in the main process, against the currently applied credentials.
export function customTextRoute(auth: Record<string, unknown>, selected: ModelIdentity, limit: number): TextRoute | undefined {
  const provider = providerList(auth).find(item => item.id === selected.provider && item.enabled);
  const model = provider?.models.find(item => item.id === selected.id && supportsTitleModel(item));
  if (!provider || !model) return;
  const key = provider.keyless ? undefined : (auth[provider.id] as { key?: string } | undefined)?.key;
  if (!provider.keyless && !key) return;
  const control = model.thinkingControl;
  const lowEffort = model.reasoning && (control?.levels ?? model.thinkingLevels)?.includes('low')
    && (!control?.mapping || control.mapping.low === 'low');
  return { endpoint: provider.baseUrl, key, api: provider.api, model: model.id,
    ...(lowEffort && { lowEffort: true }),
    maxTokens: Math.min(limit, model.maxTokens), billing: 'custom' };
}

function textParts(parts: unknown, type: string) {
  if (!Array.isArray(parts)) return;
  const text = parts.filter(part => part?.type === type && typeof part.text === 'string');
  if (text.length === 1) return text[0].text as string;
}

export async function readModelJson(response: Response, limit = MAX_RESPONSE_BYTES): Promise<{ data: unknown } | TextFailure> {
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    return { stage: 'response', reason: 'http-error', status: response.status };
  }
  if (!response.body) return { stage: 'response', reason: 'empty-body' };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) return { stage: 'response', reason: 'response-too-large' };
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { return { stage: 'response', reason: 'invalid-json' }; }
  if (data?.error) return { stage: 'response', reason: 'provider-error' };
  return { data };
}

// Keep only provider-reported counters, even when generation ran out of tokens.
function textUsage(usage: Record<string, any>): TextUsage {
  const counts = {
    inputTokens: usage.input_tokens ?? usage.prompt_tokens,
    outputTokens: usage.output_tokens ?? usage.completion_tokens,
    reasoningTokens: usage.output_tokens_details?.reasoning_tokens ?? usage.completion_tokens_details?.reasoning_tokens
      ?? usage.reasoning_tokens,
    totalTokens: usage.total_tokens,
  };
  return Object.fromEntries(Object.entries(counts).filter(([, n]) => Number.isSafeInteger(n) && n >= 0));
}

async function readText(response: Response, api: ProviderApi, limit?: number,
  reportUsage?: (usage: TextUsage) => void): Promise<{ text: string } | TextFailure> {
  const parsed = await readModelJson(response, limit);
  if (!('data' in parsed)) return parsed;
  const data = parsed.data as Record<string, any> | null;
  if (data?.usage) reportUsage?.(textUsage(data.usage));
  let content: string | undefined;
  if (api === 'google-generative-ai') {
    const usage = data?.usageMetadata;
    if (usage) reportUsage?.(textUsage({ input_tokens: usage.promptTokenCount, total_tokens: usage.totalTokenCount,
      output_tokens: usage.candidatesTokenCount + (usage.thoughtsTokenCount ?? 0), reasoning_tokens: usage.thoughtsTokenCount }));
    const candidate = data?.candidates?.[0];
    if (candidate?.finishReason !== 'STOP')
      return { stage: 'response', reason: candidate?.finishReason === 'MAX_TOKENS' ? 'output-limit' : 'incomplete' };
    if (Array.isArray(candidate.content?.parts)) content = candidate.content.parts
      .filter((part: any) => !part?.thought && typeof part?.text === 'string').map((part: any) => part.text).join('');
  } else if (api === 'openai-responses') {
    if (data?.status !== 'completed')
      return { stage: 'response', reason: data?.incomplete_details?.reason === 'max_output_tokens' ? 'output-limit' : 'incomplete' };
    const messages = Array.isArray(data.output) && data.output.filter(
      (item: { type?: string; role?: string }) => item?.type === 'message' && item.role === 'assistant');
    if (messages && messages.length === 1 && Array.isArray(messages[0].content)
      && !messages[0].content.some((part: { type?: string }) => part?.type === 'refusal'))
      content = textParts(messages[0].content, 'output_text');
  } else if (api === 'anthropic-messages') {
    if (data?.stop_reason !== 'end_turn')
      return { stage: 'response', reason: data?.stop_reason === 'max_tokens' ? 'output-limit' : 'incomplete' };
    if (data.role === 'assistant') content = textParts(data.content, 'text');
  } else if (api === 'openai-completions') {
    const choice = data?.choices?.[0];
    if (choice?.finish_reason !== 'stop')
      return { stage: 'response', reason: choice?.finish_reason === 'length' ? 'output-limit' : 'incomplete' };
    if (!choice.message?.refusal)
      content = typeof choice.message?.content === 'string' ? choice.message.content : textParts(choice.message?.content, 'text');
  }
  if (typeof content !== 'string' || !content.trim()) return { stage: 'response', reason: 'invalid-text' };
  return { text: content };
}

export function textRequestUrl(endpoint: string, api: ProviderApi, model?: string) {
  const url = new URL(endpoint);
  if (api === 'google-generative-ai') {
    if (!model || !/^[\w.-]+$/.test(model)) throw new Error('Invalid Google model ID');
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/models/${model}:generateContent`;
    return url.href;
  }
  url.pathname = api === 'anthropic-messages' ? providerAnthropicMessagesPath(url)
    : `${url.pathname.replace(/\/+$/, '')}/${api === 'openai-responses' ? 'responses' : 'chat/completions'}`;
  return url.href;
}

export async function requestText(route: TextRoute, system: string, input: string, fetch: TextFetch, signal: AbortSignal,
  conversation?: { messages: readonly { role: string; content: string }[]; temperature?: number },
  reportUsage?: (usage: TextUsage) => void) {
  const { endpoint, key, api, model, maxTokens, billing } = route;
  const url = new URL(endpoint);
  const headers = new Headers({ 'content-type': 'application/json', accept: 'application/json' });
  const messages = conversation?.messages.filter(m => m.role !== 'system') ?? [{ role: 'user', content: input }];
  const systemMessages = conversation?.messages ?? [{ role: 'system', content: system }, ...messages];
  if (conversation) system = conversation.messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
  let body: Record<string, unknown>;
  if (api === 'google-generative-ai') {
    if (key) headers.set('x-goog-api-key', key);
    body = { ...(system && { systemInstruction: { parts: [{ text: system }] } }),
      contents: messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: { maxOutputTokens: maxTokens, temperature: conversation?.temperature } };
  } else if (api === 'anthropic-messages') {
    headers.set('anthropic-version', '2023-06-01');
    if (key) headers.set('x-api-key', key);
    body = { model, system, messages, max_tokens: maxTokens };
  } else {
    if (key) headers.set('authorization', `Bearer ${key}`);
    if (api === 'openai-responses') {
      body = { model, instructions: system, input: conversation ? messages : input, store: false, max_output_tokens: maxTokens };
    } else {
      const officialOpenAI = url.hostname === 'api.openai.com';
      body = billing !== 'custom' ? { model, reasoning_effort: 'low', max_tokens: maxTokens, messages: systemMessages }
        : { model, [officialOpenAI ? 'max_completion_tokens' : 'max_tokens']: maxTokens, messages: systemMessages,
          ...(officialOpenAI ? { store: false } : {}) };
    }
  }
  if (!conversation && route.lowEffort) {
    if (api === 'openai-responses') body.reasoning = { effort: 'low' };
    if (api === 'openai-completions') body.reasoning_effort = 'low';
  }
  if (conversation?.temperature !== undefined && api !== 'google-generative-ai') body.temperature = conversation.temperature;
  const response = await fetch(textRequestUrl(endpoint, api, model), {
    method: 'POST', redirect: 'error', signal, credentials: 'omit', cache: 'no-store', headers, body: JSON.stringify(body),
  });
  return readText(response, api, conversation ? 1024 * 1024 : undefined, reportUsage);
}
