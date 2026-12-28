import { createHmac, randomBytes } from 'node:crypto';
import type { SessionRuntime, SessionRuntimes } from './session-runtimes';
import { stepHostRoute } from './step-model-account';
import { pluginHostAccount } from './plugin-host-account';
import { sharedStepAccount, sharedStepRoute } from './model-services';
import { invokeText, serviceBinding, textChoices } from './plugin-text-resources';
import type { PluginHostAccountBinding } from './plugin-host-contract.mjs';
import type { PluginHostModels } from '../src/capabilities';
import { StepAsrError, transcribeStepAudio } from './step-asr';
import { synthesizeStepSpeech } from './step-tts';
import { StepAudio } from './step-audio';
import { STEP_5_MODEL, step5CatalogCode, stepHostUnavailable, type Step5CatalogUnavailable } from '../src/step-host-catalog';
import { checkStep5Catalog } from './plugin-host-models';
import type { HostProvider, HostProviderSnapshot } from './plugin-host-broker';
import { CAPABILITIES, HostClientError, LIMITS } from '../../examples/plugins/host-client/protocol.mjs';
import type { Capability, Invocation, Results } from '../../examples/plugins/host-client/protocol.mjs';

const fail = (code: ConstructorParameters<typeof HostClientError>[0]) => { throw new HostClientError(code); };
type ImageFailureStage = 'network' | 'http' | 'response-body' | 'response-json' | 'response-content';
export type ImageFailureDiagnostic = ReturnType<typeof stepHostRoute> & {
  capability: 'model.image'; model: string; requestId: string; stage: ImageFailureStage;
  httpStatus?: number; upstreamRequestId?: string;
};
function upstreamRequestId(response: Response, credential: string) {
  for (const name of ['x-request-id', 'request-id', 'x-stepfun-request-id']) {
    const id = response.headers.get(name);
    if (id && id !== credential
      && /^(?:[a-f0-9]{16,64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|req[-_][a-z0-9]{8,64})$/iu.test(id)) return id;
  }
}
async function body(response: Response) {
  if (!response.body) fail('PROVIDER_FAILED');
  const reader = response.body!.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > LIMITS.text) fail('TOO_LARGE');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks).toString('utf8');
}
export class StepPluginHostProvider implements HostProvider {
  private audio: StepAudio;
  releaseAudio(owner: string, capability?: 'model.music' | 'model.transcription' | 'model.realtime') {
    this.audio.release(owner, capability);
  }
  private salt = randomBytes(32);
  private accounts = new WeakMap<HostProviderSnapshot, NonNullable<ReturnType<typeof pluginHostAccount>>>();
  constructor(private pool: Pick<SessionRuntimes, 'workers'>,
    private auth: () => Record<string, unknown>, private changing: () => boolean,
    private request: typeof fetch = fetch,
    private recordImageFailure?: (details: ImageFailureDiagnostic) => void | Promise<void>) { this.audio = new StepAudio(request); }
  invalidateAccount() {
    this.audio.release();
    this.salt = randomBytes(32);
    this.accounts = new WeakMap();
  }
  private selection() {
    const selected = !this.changing() && pluginHostAccount(this.auth());
    if (selected && sharedStepAccount(this.auth(), { ...selected.binding, accountId: selected.binding.id })) return selected;
  }
  private ticket(selection: NonNullable<ReturnType<StepPluginHostProvider['selection']>>) {
    return createHmac('sha256', this.salt).update(JSON.stringify(selection)).digest('hex');
  }
  choice() {
    const selection = this.selection();
    if (!selection) return;
    return { ...sharedStepRoute(this.auth(), stepHostRoute(selection.account)), ticket: this.ticket(selection) };
  }
  select(ticket: unknown) {
    const selection = this.selection();
    if (selection && ticket === this.ticket(selection)) return selection.binding;
  }
  async step5Status(ticket: string) {
    const selection = this.selection();
    if (!selection || ticket !== this.ticket(selection)) return 'account-catalog-denied';
    const route = sharedStepRoute(this.auth(), stepHostRoute(selection.account));
    if (stepHostUnavailable('model.text', route, STEP_5_MODEL)) return 'account-catalog-missing';
    const reason = await checkStep5Catalog(selection.account, this.request);
    return this.select(ticket) ? reason : 'account-catalog-denied';
  }
  accountStatus(binding: PluginHostAccountBinding) {
    if (this.changing()) return 'account-unavailable';
    if (binding.channel === 'service') return textChoices(this.auth()).some(c =>
      serviceBinding(c.selector).id === binding.id) ? undefined : 'account-unavailable';
    const selected = pluginHostAccount(this.auth(), 0);
    if (!selected) return this.auth().step ? 'account-changed' : 'account-unavailable';
    if (selected.binding.id !== binding.id || selected.binding.region !== binding.region
      || selected.binding.channel !== binding.channel) return 'account-changed';
    if (selected.account.expires <= Date.now() + 1000) return 'account-expired';
    if (!sharedStepAccount(this.auth(), { ...binding, accountId: binding.id })) return 'account-unavailable';
  }
  async read(worker: SessionRuntime, models: PluginHostModels, binding?: PluginHostAccountBinding, pluginId?: string): Promise<HostProviderSnapshot> {
    if (this.pool.workers.get(worker.id) !== worker) return fail('STALE_CONTEXT');
    if (this.changing()) return fail('BUSY');
    if (binding?.channel === 'service') {
      const choice = textChoices(this.auth()).find(c => c.selector === models['model.text']
        && serviceBinding(c.selector).id === binding.id);
      if (!choice || Object.keys(models).length !== 1) return fail('CAPABILITY_UNAVAILABLE');
      return { revision: createHmac('sha256', this.salt).update(JSON.stringify(choice)).digest('hex'),
        expiresAt: Number.MAX_SAFE_INTEGER, textChoice: choice, capabilities: CAPABILITIES.map(id => id === 'model.text'
          ? { id, available: true, channel: 'service', region: 'provider', model: choice.target.model }
          : { id, available: false, reason: 'CAPABILITY_UNAVAILABLE' }) };
    }
    const selection = this.selection();
    if (!binding || !selection || this.accountStatus(binding)) return fail('CAPABILITY_UNAVAILABLE');
    const { account } = selection;
    const source = stepHostRoute(account), unavailable: NonNullable<HostProviderSnapshot['unavailable']> = {};
    const restriction = sharedStepRoute(this.auth(), source);
    const capabilities = CAPABILITIES.map(id => {
      const model = models[id];
      const reason = stepHostUnavailable(id, restriction, model, pluginId);
      if (model && !reason) return { id, available: true, model, ...source };
      unavailable[id] = reason ?? 'model-not-selected';
      return { id, available: false, reason: 'CAPABILITY_UNAVAILABLE' as const };
    });
    const snapshot: HostProviderSnapshot = {
      revision: createHmac('sha256', this.salt).update(JSON.stringify([selection, models])).digest('hex'),
      expiresAt: account.expires,
      source, unavailable, capabilities,
    };
    this.accounts.set(snapshot, selection);
    return snapshot;
  }
  async catalogAvailability(snapshot: HostProviderSnapshot, signal?: AbortSignal, capability?: Capability):
    Promise<Partial<Record<Capability, Step5CatalogUnavailable>> | undefined> {
    if (snapshot.textChoice) return;
    const candidates = snapshot.capabilities.filter(item => item.available && item.model === STEP_5_MODEL
      && (!capability || item.id === capability));
    if (!candidates.length) return;
    const selection = this.accounts.get(snapshot);
    if (!selection || !this.select(this.ticket(selection))) return fail('STALE_CONTEXT');
    const reason = await checkStep5Catalog(selection.account, this.request, signal);
    if (this.accounts.get(snapshot) !== selection || !this.select(this.ticket(selection))) return fail('STALE_CONTEXT');
    return reason ? Object.fromEntries(candidates.map(item => [item.id, reason])) : {};
  }
  async invoke(snapshot: HostProviderSnapshot, invocation: Invocation, signal: AbortSignal,
    revalidate?: () => Promise<void>, owner?: string): Promise<Results[Capability]> {
    if (snapshot.textChoice) {
      await revalidate?.();
      return invokeText(this.auth(), snapshot.textChoice, invocation, this.request, signal);
    }
    const selection = this.accounts.get(snapshot);
    if (!selection || !this.select(this.ticket(selection))) return fail('STALE_CONTEXT');
    const { account } = selection;
    const supported = snapshot.capabilities.find(item => item.id === invocation.capability && item.available);
    if (!supported?.model) return fail('CAPABILITY_UNAVAILABLE');
    if (!sharedStepAccount(this.auth(), { ...selection.binding, accountId: selection.binding.id, model: supported.model }))
      return fail('CAPABILITY_UNAVAILABLE');
    if (supported.model === STEP_5_MODEL) {
      if (invocation.capability === 'model.video' && invocation.input.video.mimeType !== 'video/mp4')
        return fail('INVALID_REQUEST');
      const reason = (await this.catalogAvailability(snapshot, signal, invocation.capability))?.[invocation.capability];
      if (reason) return fail(step5CatalogCode(reason));
      if (revalidate) {
        await revalidate();
      }
      if (this.accounts.get(snapshot) !== selection || !this.select(this.ticket(selection))) return fail('STALE_CONTEXT');
    }
    switch (invocation.capability) {
      case 'model.audio': case 'model.music': case 'model.transcription': case 'model.realtime': case 'model.audiochat':
        if (!owner) throw new HostClientError('STALE_CONTEXT');
        return this.audio.invoke(account, owner, invocation, signal);
    }
    if (invocation.capability === 'model.tts')
      return synthesizeStepSpeech(account, invocation.input, signal, this.request, supported.model);
    if (invocation.capability === 'model.asr') {
      try {
        return { type: 'text', text: await transcribeStepAudio(account, invocation.input.audio, signal, this.request, supported.model) };
      } catch (error) {
        signal.throwIfAborted();
        return fail(error instanceof StepAsrError && error.code === 'unavailable' ? 'CAPABILITY_UNAVAILABLE'
          : error instanceof StepAsrError && error.code === 'too-large' ? 'TOO_LARGE' : 'PROVIDER_FAILED');
      }
    }
    let payload: unknown;
    {
      const input = invocation.input;
      const messages: Array<{ role: string; content: unknown }> = input.messages.map(message => ({ ...message }));
      if (invocation.capability === 'model.video' || invocation.capability === 'model.image') {
        let index = messages.length - 1;
        while (index >= 0 && messages[index].role !== 'user') index--;
        if (index < 0) return fail('INVALID_REQUEST');
        const isImage = invocation.capability === 'model.image';
        const media = isImage ? invocation.input.image : invocation.input.video;
        const type = isImage ? 'image_url' : 'video_url';
        messages[index].content = [
          { type, [type]: { url: `data:${media.mimeType};base64,${media.data}` } },
          { type: 'text', text: messages[index].content },
        ];
      }
      payload = { model: supported.model, messages,
        ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
        ...(input.maxTokens !== undefined ? { max_tokens: input.maxTokens } : {}) };
    }
    signal.throwIfAborted();
    let stage: ImageFailureStage = 'network';
    let response: Response | undefined;
    try {
      response = await this.request(`${account.endpoint}/chat/completions`, {
        method: 'POST', redirect: 'error', signal,
        headers: { authorization: `Bearer ${account.key}`, 'content-type': 'application/json',
          accept: 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        stage = 'http';
        await response.body?.cancel().catch(() => {});
        if (supported.model === STEP_5_MODEL) {
          if ([401, 402, 403].includes(response.status)) return fail('DENIED');
          if (response.status === 429) return fail('BUSY');
        }
        return fail('PROVIDER_FAILED');
      }
      stage = 'response-body';
      const raw = await body(response);
      signal.throwIfAborted();
      stage = 'response-json';
      const text = JSON.parse(raw)?.choices?.[0]?.message?.content;
      stage = 'response-content';
      if (typeof text !== 'string' || !text.trim()) return fail('PROVIDER_FAILED');
      return { type: 'text', text };
    } catch (error) {
      signal.throwIfAborted();
      if (invocation.capability === 'model.image' && this.recordImageFailure) {
        try {
          const id = response && upstreamRequestId(response, account.key);
          void Promise.resolve(this.recordImageFailure({
            capability: invocation.capability, model: supported.model, requestId: invocation.requestId,
            ...stepHostRoute(account), stage,
            ...(response ? { httpStatus: response.status } : {}),
            ...(id ? { upstreamRequestId: id } : {}),
          })).catch(() => {});
        } catch { /* Diagnostics must not change the error sent to the plugin. */ }
      }
      if (error instanceof HostClientError) throw error;
      return fail('PROVIDER_FAILED');
    }
  }
}
