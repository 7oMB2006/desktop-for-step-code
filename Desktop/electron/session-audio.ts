import { randomUUID } from 'node:crypto';
import { open, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fail, newRequestId, parseInvoke, type AudioCapability, type Invocation } from '../../examples/plugins/host-client/protocol.mjs';
import { audioModels, audioCapability } from '../src/step-host-catalog';
import { artifactFile } from './artifact-files';
import { StepAudio } from './step-audio';
import { validateSpeechWav, MAX_SPEECH_BYTES } from './speech';
import { stepModelAccount } from './step-model-account';
import type { SessionRuntime, SessionRuntimes } from './session-runtimes';

function wav(pcm: Buffer) {
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(24000, 24); header.writeUInt32LE(48000, 28); header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export class SessionAudio {
  private active = new WeakSet<SessionRuntime>();
  constructor(private audio: StepAudio, private pool: Pick<SessionRuntimes, 'confirm' | 'activeId'>,
    private auth: () => Record<string, unknown>, private zh: () => boolean) {}
  async run(worker: SessionRuntime, data: Record<string, unknown>, parent: AbortSignal, current: () => boolean) {
    const { action, operation, file, ...input } = data;
    const capability = `model.${String(operation)}`;
    if (action !== 'audio' || !audioCapability(capability) || this.active.has(worker)) fail('INVALID_REQUEST');
    const signal = AbortSignal.any([parent, AbortSignal.timeout(140000)]);
    const account = stepModelAccount(this.auth(), worker);
    if (account.region !== 'cn') fail('CAPABILITY_UNAVAILABLE');
    const owner = JSON.stringify(['native', worker.id, account.sessionId]);
    const cwd = worker.cwd;
    const check = () => {
      signal.throwIfAborted();
      const now = stepModelAccount(this.auth(), worker);
      if (!current() || this.pool.activeId !== worker.id || worker.cwd !== cwd || now.key !== account.key
        || now.sessionId !== account.sessionId || now.endpoint !== account.endpoint) fail('STALE_CONTEXT');
    };
    check();
    this.active.add(worker);
    try {
      const root = await realpath(cwd);
      const clip = capability === 'model.realtime' || capability === 'model.audiochat';
      if (!clip && file !== undefined || 'audio' in input || 'pcm' in input) fail('INVALID_REQUEST');
      const source = clip ? await artifactFile(root, file) : undefined;
      if (clip && (!source?.exists || !source.path.toLowerCase().endsWith('.wav') || !source.size || source.size > MAX_SPEECH_BYTES))
        fail('INVALID_REQUEST');
      const parse = (capability: AudioCapability, input: unknown) => parseInvoke({
        requestId: newRequestId(), revision: '0'.repeat(64), capability, input,
      }) as Invocation<AudioCapability>;
      const call = parse(capability, capability === 'model.realtime' ? { ...input, action: 'open' }
        : capability === 'model.audiochat' ? { ...input, audio: { mimeType: 'audio/wav', data: 'AA==' } } : input);
      const zh = this.zh(), channel = account.channel === 'plan' ? 'Step Plan' : 'Step API';
      check();
      if (!('job' in input)) {
        const detail = source?.path ?? (typeof input.url === 'string' ? new URL(input.url).origin
          : `${Buffer.byteLength(JSON.stringify(input))} B`);
        const approved = await this.pool.confirm(worker, zh ? '允许本次 StepAudio 调用？' : 'Allow this StepAudio call?',
          `${channel} · ${audioModels[capability]}\n${detail}\n` + (zh
            ? '输入将发送给阶跃并消耗额度。音频结果写入当前工作区，不自动重试。'
            : 'Input goes to Step and consumes quota. Audio is saved in this workspace. No automatic retry.'),
          signal, undefined, { id: randomUUID(), localOnly: true, preformatted: true });
        if (!approved) fail('DENIED');
      }
      check();
      let recording: Buffer | undefined;
      if (source) {
        const handle = await open(source.path, 'r');
        try {
          const info = await handle.stat();
          if (!info.isFile() || info.size !== source.size || (await artifactFile(root, source.path)).path !== source.path)
            fail('STALE_CONTEXT');
          const buffer = Buffer.alloc(info.size);
          if ((await handle.read(buffer)).bytesRead !== info.size) fail('INVALID_REQUEST');
          recording = Buffer.from(validateSpeechWav(buffer));
        } finally { await handle.close(); }
        if (call.capability === 'model.audiochat') call.input.audio.data = recording.toString('base64');
      }
      const invoke = async (request: Invocation<AudioCapability>) => {
        check();
        const result = await this.audio.invoke(account, owner, request, signal);
        check();
        return result;
      };
      const save = async (bytes: Buffer, ext: string) => {
        if (await realpath(cwd) !== root) fail('STALE_CONTEXT');
        check();
        const path = join(root, `stepaudio-${randomUUID()}.${ext}`);
        await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
        return path;
      };
      const result = await invoke(call);
      if (result.type === 'audio') return { path: await save(Buffer.from(result.data, 'base64'), 'mp3') };
      if (result.type === 'text') return { text: result.text.slice(0, 12000),
        ...(result.text.length > 12000 && { path: await save(Buffer.from(result.text), 'txt') }) };
      if (result.type === 'pending') return result;
      const exchange = async (action: string, pcm?: string) => {
        const response = await invoke(parse('model.realtime', { action, session: result.session, ...(pcm && { pcm }) }));
        if (response.type !== 'realtime') fail('PROVIDER_FAILED');
        return response;
      };
      const chunks: Buffer[] = [];
      let transcript = '', size = 0;
      for (let i = 44; i < recording!.length; i += 32000)
        await exchange('send', recording!.subarray(i, i + 32000).toString('base64'));
      await exchange('commit');
      for (;;) {
        await delay(100, undefined, { signal });
        const part = await exchange('read');
        const chunk = Buffer.from(part.pcm, 'base64');
        size += chunk.length; transcript += part.text;
        if (size > 8 * 1024 * 1024 || transcript.length > 12000) fail('TOO_LARGE');
        if (chunk.length) chunks.push(chunk);
        if (part.done) break;
      }
      if (!size) fail('PROVIDER_FAILED');
      return { text: transcript, path: await save(wav(Buffer.concat(chunks)), 'wav') };
    } finally {
      if (capability === 'model.realtime') this.audio.closeRealtime(owner);
      this.active.delete(worker);
    }
  }
}
