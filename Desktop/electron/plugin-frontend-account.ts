import { createHmac } from 'node:crypto';
import { usageReservation } from './plugin-permissions';
import { invokeText, textChoices, textOutputLimit } from './plugin-text-resources';
import { HostClientError, parseInvoke, parseResult, type Invocation } from '../../examples/plugins/host-client/protocol.mjs';
import { STEP_5_MODEL, stepHostModels, stepHostUnavailable } from '../src/step-host-catalog';
import { FrontendFailure, type FrontendOperation } from './plugin-frontend-broker';
import type { FrontendRequest } from '../src/plugin-frontend-capabilities.mjs';
import type { SessionRuntime } from './session-runtimes';
import type { StepPluginHostProvider } from './plugin-host-step';
import type { pluginHostAccount } from './plugin-host-account';
import type { AccountAllowanceService } from './account-allowance';
import { stepHostRoute } from './step-model-account';
import { sharedStepRoute } from './model-services';
import { AccountCatalogError, readPluginAccountModels } from './plugin-host-models';

const models = ['model.text', 'model.asr', 'model.tts', 'model.image',
  'model.audio', 'model.music', 'model.transcription', 'model.realtime', 'model.audiochat'] as const;
type Model = typeof models[number];
type Account = NonNullable<ReturnType<typeof pluginHostAccount>>;
const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype);
const unavailable = () => new FrontendFailure('UNAVAILABLE');
const invalid = () => new FrontendFailure('INVALID_REQUEST');
const failed = () => new FrontendFailure('PROVIDER_FAILED');

function modelSummary(request: Invocation, zh: boolean) {
  const media = (value: { mimeType: string; data: string }) =>
    `${value.mimeType} · ${Buffer.byteLength(value.data, 'base64')} B`;
  if (request.capability === 'model.asr' || request.capability === 'model.audiochat') return media(request.input.audio);
  if (request.capability === 'model.realtime') return `Realtime · ${request.input.action}`;
  if (request.capability === 'model.audio') return `${Buffer.byteLength(request.input.instruction)} B`;
  if (request.capability === 'model.transcription') return 'job' in request.input ? 'Query' : new URL(request.input.url).origin;
  if (request.capability === 'model.music') return 'job' in request.input ? 'Query'
    : `${Buffer.byteLength(request.input.caption + (request.input.lyrics ?? ''))} B`;
  if (request.capability === 'model.tts') {
    const { voice, text, format } = request.input;
    const label = JSON.stringify(voice.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ''));
    const count = Array.from(text).length;
    return zh ? `音色 ${label} · ${count} 字符 · ${format}` : `Voice ${label} · ${count} characters · ${format}`;
  }
  const { messages, maxTokens } = request.input;
  const bytes = messages.reduce((total, item) => total + Buffer.byteLength(item.content), 0);
  const parts = [zh ? `${messages.length} 条消息 · 文本 ${bytes} B` : `${messages.length} messages · ${bytes} B of text`];
  if (request.capability === 'model.image') parts.push(media(request.input.image));
  if (maxTokens !== undefined) parts.push(zh ? `输出上限 ${maxTokens} tokens` : `Max output: ${maxTokens} tokens`);
  return parts.join(' · ');
}

async function json(response: Response, signal: AbortSignal) {
  if (!response.body) throw failed();
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 256 * 1024) throw failed();
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } finally { void reader.cancel().catch(() => {}); }
}

export function frontendAccountOperation(request: FrontendRequest, selection: Account | undefined,
  worker: SessionRuntime | undefined, provider: StepPluginHostProvider,
  allowance: Pick<AccountAllowanceService, 'query'>, fetcher: (input: string, init: RequestInit) => Promise<Response>,
  language = 'en', pluginId?: string, auth?: () => Record<string, unknown>, audioOwner?: string): FrontendOperation {
  if (auth && request.permission === 'model.text' && record(request.input)) {
    const input = request.input;
    const choice = textChoices(auth()).find(c => c.selector === input.model);
    if (choice) {
      if (Object.keys(input).length !== 2 || !worker) throw invalid();
      let invocation;
      try { invocation = parseInvoke({ requestId: request.id, revision: '0'.repeat(64), capability: 'model.text', input: input.parameters }); }
      catch { throw invalid(); }
      if (invocation.capability !== 'model.text') throw invalid();
      invocation.input.maxTokens = textOutputLimit(choice, invocation.input.maxTokens);
      return { target: { model: choice.selector, reservation: usageReservation(invocation) },
        description: `${choice.label}\n${modelSummary(invocation, language === 'zh')}`,
        invoke: async signal => parseResult({ version: 1, requestId: request.id,
          result: await invokeText(auth(), choice, invocation, fetcher, signal) }, invocation) };
    }
  }
  if (!selection) throw unavailable();
  const { account, binding } = selection;
  const route = stepHostRoute(account);
  const restriction = auth ? sharedStepRoute(auth(), route) : route;
  const description = `${route.channel === 'plan' ? 'Step Plan' : 'Step API'} · ${route.region}`;
  const input = request.input;
  if (!record(input)) throw invalid();
  if (request.permission.startsWith('account.') && Object.keys(input).length) throw invalid();
  switch (request.permission) {
    case 'account.models':
      return { description, invoke: async parent => {
        let accountModels: string[];
        try { accountModels = await readPluginAccountModels(account, fetcher, parent); }
        catch (error) {
          if (!(error instanceof AccountCatalogError)) throw error;
          throw error.reason === 'account-catalog-denied' ? new FrontendFailure('DENIED')
            : error.reason === 'account-catalog-missing' ? unavailable() : failed();
        }
        return {
          ...route, accountModels: accountModels.filter(model => !restriction.allowedModels || restriction.allowedModels.includes(model)), kind: 'authenticated-catalog',
          capabilities: models.map(capability => ({
            capability, models: stepHostModels(capability, restriction)
              .filter(model => !stepHostUnavailable(capability, restriction, model)
                && (model !== STEP_5_MODEL || accountModels.includes(model))),
          })),
        };
      } };
    case 'account.usage':
      return { description, invoke: async signal => {
        const result = await allowance.query();
        signal.throwIfAborted();
        if (result.status === 'unsupported' || result.issue === 'not-available') throw unavailable();
        if (result.source !== route.channel || (result.status !== 'ready' && result.status !== 'stale')) throw failed();
        const { status, source, fetchedAt, observedAt, expiresAt, meters, balance, issue, quota } = result;
        return { status, source, fetchedAt, observedAt, expiresAt, meters, balance, issue, allowed: quota?.allowed };
      } };
    case 'account.voices':
      return { description, invoke: async parent => {
        const payload = await accountJson('/audio/voices?limit=100&order=desc', account, parent, fetcher);
        if (!record(payload) || !Array.isArray(payload.data) || payload.data.length > 100) throw failed();
        const voices = new Map<string, { id: string; name: string }>();
        for (const item of payload.data) {
          if (!record(item)) throw failed();
          const id = item.id ?? item.voice_id;
          if (typeof id !== 'string' || !/^[\w.-]{1,128}$/u.test(id)) throw failed();
          const label = item.name ?? item.voice_name;
          const name = typeof label === 'string'
            ? label.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 128) : '';
          voices.set(id, { id, name: name || id });
        }
        return {
          ...route, voices: [...voices.values()],
          ...(pluginId && { voiceScope: createHmac('sha256', binding.id)
            .update(JSON.stringify([pluginId, route.channel, route.region])).digest('hex') }),
        };
      } };
  }
  const perm = request.permission as Model;
  if (!models.includes(perm) || !worker) throw unavailable();
  if (Object.keys(input).length !== 2 || typeof input.model !== 'string' || !Object.hasOwn(input, 'parameters')) throw invalid();
  const model = input.model;
  if (stepHostUnavailable(perm, restriction, model)) throw unavailable();
  let invocation;
  try { invocation = parseInvoke({ requestId: request.id, revision: '0'.repeat(64), capability: perm, input: input.parameters }); }
  catch { throw invalid(); }
  if (invocation.capability === 'model.asr' && invocation.input.audio.mimeType !== 'audio/wav') throw unavailable();
  const owner = pluginId && JSON.stringify(['frontend', pluginId, audioOwner, worker.id, worker.state?.sessionId, perm]);
  const audio = owner && (perm === 'model.music' || perm === 'model.transcription' || perm === 'model.realtime')
    ? { owner, release: () => provider.releaseAudio(owner, perm) } : undefined;
  return { audio, target: { model, reservation: usageReservation(invocation) },
    description: `${description} · ${model}\n${modelSummary(invocation, language === 'zh')}`, invoke: async signal => {
    const snapshot = await provider.read(worker, { [perm]: model }, binding);
    signal.throwIfAborted();
    try {
      const result = await provider.invoke(snapshot, { ...invocation, revision: snapshot.revision }, signal, undefined, owner);
      return parseResult({ version: 1, requestId: request.id, result }, invocation);
    } catch (error) {
      if (model !== STEP_5_MODEL || !(error instanceof HostClientError)) throw error;
      if (error.code === 'AUTHORIZATION_REQUIRED' || error.code === 'DENIED') throw new FrontendFailure('DENIED');
      if (error.code === 'BUSY' || error.code === 'STALE_CONTEXT') throw new FrontendFailure(error.code);
      if (error.code === 'CAPABILITY_UNAVAILABLE') throw unavailable();
      throw error;
    }
  } };
}

async function accountJson(path: '/audio/voices?limit=100&order=desc',
  account: Account['account'], parent: AbortSignal, fetcher: (input: string, init: RequestInit) => Promise<Response>) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(12_000)]);
  signal.throwIfAborted();
  const response = await fetcher(`${account.endpoint}${path}`, {
    method: 'GET', redirect: 'error', credentials: 'omit', signal,
    headers: { authorization: `Bearer ${account.key}`, accept: 'application/json' },
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw [404, 405, 501].includes(response.status) ? unavailable() : failed();
  }
  return json(response, signal);
}
