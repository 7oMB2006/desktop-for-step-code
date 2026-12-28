import { createHash, randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { fail, HostClientError, LIMITS, type AudioCapability, type Inputs, type Invocation, type Results } from '../../examples/plugins/host-client/protocol.mjs';
import { audioModels } from '../src/step-host-catalog';
import type { StepAccount } from './step-model-account';

type Job = { scope: string; task: string; expires: number };
type Live = { scope: string; socket: WebSocket; timer: NodeJS.Timeout; pcm: Buffer; text: string; done: boolean; ready: boolean };
const connect = (url: string, key: string) => new WebSocket(url, {
  headers: { Authorization: `Bearer ${key}` }, followRedirects: false, handshakeTimeout: 12000,
  maxPayload: 1024 * 1024, perMessageDeflate: false,
});
async function bytes(response: Response, limit: number) {
  if (!response.ok || response.redirected || !response.body) {
    await response.body?.cancel().catch(() => {});
    fail('PROVIDER_FAILED');
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) fail('TOO_LARGE');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks);
}
function mp3(data: Buffer): Results['model.audio'] {
  if (data.length > LIMITS.audio) fail('TOO_LARGE');
  if (data.length < 4 || data.toString('ascii', 0, 3) !== 'ID3' && !(data[0] === 255 && (data[1] & 224) === 224))
    fail('PROVIDER_FAILED');
  return { type: 'audio', mimeType: 'audio/mpeg', data: data.toString('base64') };
}
function text(value: unknown): Results['model.audiochat'] {
  if (typeof value !== 'string' || !value.trim()) fail('PROVIDER_FAILED');
  if (Buffer.byteLength(value) > LIMITS.text) fail('TOO_LARGE');
  return { type: 'text', text: value };
}

export class StepAudio {
  private jobs = new Map<string, Job>();
  private live = new Map<string, Live>();
  constructor(private request: typeof fetch = fetch, private dial = connect, private vad = false) {}
  private close(id: string) {
    const live = this.live.get(id);
    if (!live) return;
    this.live.delete(id);
    clearTimeout(live.timer);
    live.socket.terminate();
  }
  closeRealtime(owner?: string) {
    for (const [id, live] of this.live) if (!owner || live.scope.startsWith(`${owner}\0`)) this.close(id);
  }
  release(owner?: string, capability?: AudioCapability) {
    if (!capability || capability === 'model.realtime') this.closeRealtime(owner);
    const prefix = `${owner}\0${capability ? `${audioModels[capability]}\0` : ''}`;
    for (const [id, job] of this.jobs) if (!owner || job.scope.startsWith(prefix)) this.jobs.delete(id);
  }
  async invoke(account: StepAccount, owner: string, call: Invocation<AudioCapability>, signal: AbortSignal):
    Promise<Results[AudioCapability]> {
    const base = account.channel === 'plan' ? 'https://api.stepfun.com/step_plan/v1' : 'https://api.stepfun.com/v1';
    if (!owner || account.region !== 'cn' || account.endpoint !== base || account.expires <= Date.now() + 1000)
      fail('CAPABILITY_UNAVAILABLE');
    const model = audioModels[call.capability];
    const scope = `${owner}\0${model}\0${base}\0${createHash('sha256').update(account.key).digest('hex')}`;
    signal.throwIfAborted();
    const post = async (path: string, payload: unknown, binary = false) => {
      const response = await this.request(base + path, { method: 'POST', redirect: 'error', credentials: 'omit', signal,
        headers: { authorization: `Bearer ${account.key}`, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      const data = await bytes(response, binary ? LIMITS.audio : LIMITS.response);
      signal.throwIfAborted();
      return binary ? data : JSON.parse(data.toString('utf8'));
    };
    try {
      if (call.capability === 'model.realtime') return await this.exchange(account, scope, call.input, signal);
      if (call.capability === 'model.audio') return mp3(await post('/audio/generate', {
        model, task: 'text_to_audio', instruction: call.input.instruction, response_format: 'mp3', stream_format: 'audio',
      }, true));
      if (call.capability === 'model.audiochat') {
        const { audio, prompt } = call.input;
        const response = await post('/chat/completions', { model, messages: [{ role: 'user', content: [
          ...(prompt ? [{ type: 'text', text: prompt }] : []),
          { type: 'input_audio', input_audio: { data: `data:${audio.mimeType};base64,${audio.data}` } },
        ] }] });
        return text(response.choices?.[0]?.message?.content);
      }
      for (const [id, job] of this.jobs) if (job.expires <= Date.now()) this.jobs.delete(id);
      const path = call.capability === 'model.music' ? '/audio/music/' : '/audio/asr/file/';
      if ('job' in call.input) {
        const id = call.input.job, job = this.jobs.get(id);
        if (!job || job.scope !== scope) fail('STALE_CONTEXT');
        const result = await post(path + 'query', { task_id: job.task });
        if (this.jobs.get(id) !== job) fail('STALE_CONTEXT');
        if (['PENDING', 'RUNNING'].includes(result.status)) return { type: 'pending', job: id };
        if (result.status === 'FAILED') { this.jobs.delete(id); fail('PROVIDER_FAILED'); }
        if (call.capability === 'model.music') {
          if (result.status !== 'SUCCESS' || typeof result.audio !== 'string' || result.response_format && result.response_format !== 'mp3')
            fail('PROVIDER_FAILED');
          return mp3(Buffer.from(result.audio, 'base64'));
        }
        if (!Array.isArray(result.result) || !result.result.every((item: any) => typeof item?.text === 'string')) fail('PROVIDER_FAILED');
        return text(result.result.map((item: { text: string }) => item.text).join('\n'));
      }
      if (this.jobs.size >= 512) fail('BUSY');
      const input = call.input;
      const payload = 'caption' in input
        ? { model_id: model, task: 'text_to_music', caption: input.caption, instrumental: input.instrumental,
          lyrics: input.lyrics, response_format: 'mp3' }
        : { audio: { url: input.url, format: input.format, channel: input.channels ?? 1 }, request: { model_name: model } };
      const submitted = await post(path + 'submit', payload);
      if (typeof submitted.task_id !== 'string' || !/^[\w.-]{1,256}$/u.test(submitted.task_id)) fail('PROVIDER_FAILED');
      const job = randomUUID();
      this.jobs.set(job, { scope, task: submitted.task_id, expires: Math.min(account.expires, Date.now() + 86400000) });
      return { type: 'pending', job };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof HostClientError) throw error;
      fail('PROVIDER_FAILED');
    }
  }
  private async exchange(account: StepAccount, scope: string, input: Inputs['model.realtime'], signal: AbortSignal):
    Promise<Results['model.realtime']> {
    const session = input.action === 'open' ? randomUUID() : input.session;
    const empty = { type: 'realtime' as const, session, text: '', pcm: '', done: false };
    if (input.action === 'open') {
      if (this.live.size >= 8 || [...this.live.values()].some(item => item.scope === scope)) fail('BUSY');
      const socket = this.dial(`${account.endpoint.replace('https:', 'wss:')}/realtime?model=${audioModels['model.realtime']}`, account.key);
      const stop = () => this.close(session);
      const live: Live = { scope, socket, pcm: Buffer.alloc(0), text: '', done: false, ready: false,
        timer: setTimeout(stop, Math.min(90000, account.expires - Date.now())).unref() };
      this.live.set(session, live);
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(stop, 15000);
        const finish = () => { clearTimeout(timeout); signal.removeEventListener('abort', stop); };
        signal.addEventListener('abort', stop, { once: true });
        socket.on('error', stop);
        socket.once('close', () => { finish(); stop(); reject(new HostClientError('PROVIDER_FAILED')); });
        socket.once('open', () => socket.send(JSON.stringify({ type: 'session.update', session: {
          modalities: ['text', 'audio'], voice: input.voice, instructions: input.instructions,
          ...(this.vad && { turn_detection: { type: 'server_vad' } }),
          input_audio_format: 'pcm16', output_audio_format: 'pcm16',
        } })));
        socket.on('message', raw => {
          try {
            const event = JSON.parse(raw.toString());
            if (event.type === 'session.updated') { live.ready = true; finish(); resolve(); }
            if (event.type === 'error') return stop();
            if (event.type === 'response.audio.delta') live.pcm = Buffer.concat([live.pcm, Buffer.from(event.delta, 'base64')]);
            if (event.type === 'response.audio_transcript.delta') live.text += event.delta;
            if (live.pcm.length > 1024 * 1024 || live.text.length > 65536) return stop();
            if (event.type === 'response.done') {
              if (['failed', 'incomplete'].includes(event.response?.status)) return stop();
              live.done = true;
            }
          } catch { stop(); }
        });
      });
      return empty;
    }
    const live = this.live.get(session);
    if (!live?.ready || live.scope !== scope || live.socket.readyState !== WebSocket.OPEN) fail('STALE_CONTEXT');
    if (input.action === 'close') { this.close(session); return { ...empty, done: true }; }
    if (live.socket.bufferedAmount > 512 * 1024) fail('BUSY');
    live.timer.refresh();
    const send = (type: string, fields = {}) => live.socket.send(JSON.stringify({ type, ...fields }));
    switch (input.action) {
      case 'send': send('input_audio_buffer.append', { audio: input.pcm }); break;
      case 'commit': send('input_audio_buffer.commit'); send('response.create'); break;
      case 'text':
        send('conversation.item.create', { item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: input.text }] } });
        send('response.create'); break;
      case 'interrupt':
        live.pcm = Buffer.alloc(0); live.text = ''; live.done = false;
        send('response.cancel'); send('input_audio_buffer.clear'); break;
      case 'read': {
        const result = { ...empty, pcm: live.pcm.toString('base64'), text: live.text, done: live.done };
        live.pcm = Buffer.alloc(0); live.text = ''; live.done = false;
        return result;
      }
    }
    return empty;
  }
}
