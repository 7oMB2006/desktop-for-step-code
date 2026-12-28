import { newRequestId, parseInvoke, fail } from '../../examples/plugins/host-client/protocol.mjs';
import { StepAudio } from './step-audio';
import { stepAccount } from './step-model-account';
import type { VoiceRequest } from '../src/speech';

export class RealtimeVoice {
  private active?: { controller: AbortController; current: () => boolean; timer: NodeJS.Timeout;
    session?: string; microphoneUntil: number; samples: number };
  constructor(private audio = new StepAudio(fetch, undefined, true)) {}
  allowMicrophone() {
    return Boolean(this.active?.current() && this.active.microphoneUntil > Date.now());
  }
  cancel() {
    if (!this.active) return;
    clearTimeout(this.active.timer);
    this.active.controller.abort();
    this.active = undefined;
    this.audio.release();
  }
  async invoke(request: VoiceRequest, auth: Record<string, unknown>, current: () => boolean) {
    if (this.active && !this.active.current()) this.cancel();
    const account = stepAccount(auth);
    if (account.region !== 'cn' || !current()) fail('CAPABILITY_UNAVAILABLE');
    const input = request.action === 'open' ? { action: 'open', voice: request.voice } : request;
    const call = parseInvoke({ requestId: newRequestId(), revision: '0'.repeat(64), capability: 'model.realtime', input });
    if (call.capability !== 'model.realtime' || !['open', 'send', 'read', 'interrupt', 'close'].includes(call.input.action))
      fail('INVALID_REQUEST');
    if (request.action === 'open') {
      if (request.channel !== account.channel) fail('STALE_CONTEXT');
      if (this.active) fail('BUSY');
      this.active = { current, controller: new AbortController(), microphoneUntil: 0, samples: 0,
        timer: setTimeout(() => this.cancel(), Math.min(180000, account.expires - Date.now())).unref() };
    } else if (!this.active?.session || this.active.session !== request.session) fail('STALE_CONTEXT');
    const live = this.active;
    try {
      if (request.action === 'send') {
        live.microphoneUntil = 0;
        live.samples += Buffer.byteLength(request.pcm, 'base64') / 2;
        if (live.samples > 180 * 16000) fail('TOO_LARGE');
      }
      const result = await this.audio.invoke(account, 'voice', call, live.controller.signal);
      if (result.type !== 'realtime' || !live.current() || live !== this.active) fail('STALE_CONTEXT');
      if (request.action === 'open') { live.session = result.session; live.microphoneUntil = Date.now() + 15000; }
      if (request.action === 'close') this.cancel();
      return result;
    } catch (error) { if (live === this.active) this.cancel(); throw error; }
  }
}
