import { useEffect, useRef, useState } from 'react';
import { AudioLines, MicOff, PhoneOff } from 'lucide-react';
import type { SpeechBridge } from './speech';
import { captureSpeech, type SpeechCapture } from './speech-capture';
import { pcmWav } from './speech-audio';

type Call = { output: AudioContext; stream?: MediaStream; capture?: SpeechCapture; session?: string;
  poll?: ReturnType<typeof setTimeout>; limit?: ReturnType<typeof setTimeout>; players: Set<AudioBufferSourceNode> };

export function RealtimeVoice({ invoke, channel, language }: {
  invoke: NonNullable<SpeechBridge['realtimeVoice']>; channel: 'plan' | 'api'; language: string;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const [voice, setVoice] = useState('cixingnansheng');
  const [phase, setPhase] = useState<'idle' | 'connecting' | 'talking' | 'error'>('idle');
  const [reply, setReply] = useState('');
  const current = useRef<Call | undefined>(undefined);
  function stop(call: Call, failed = false) {
    if (current.current !== call) return;
    current.current = undefined;
    clearTimeout(call.poll); clearTimeout(call.limit);
    call.capture?.cancel();
    call.stream?.getTracks().forEach(track => track.stop());
    void call.output.close().catch(() => {});
    if (call.session) void invoke({ action: 'close', session: call.session }).catch(() => {});
    setPhase(failed ? 'error' : 'idle');
  }
  useEffect(() => {
    const leave = () => { if (current.current) stop(current.current); };
    const hide = () => { if (document.hidden) leave(); };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); leave(); };
  }, [invoke, channel]);
  async function start() {
    if (current.current) return;
    const call: Call = { output: new AudioContext(), players: new Set() };
    current.current = call;
    setPhase('connecting'); setReply('');
    const failed = () => stop(call, true);
    call.limit = setTimeout(() => stop(call), 180000);
    try {
      await call.output.resume();
      if (current.current !== call) return;
      const { session } = await invoke({ action: 'open', voice: voice.trim(), channel });
      if (current.current !== call) { await invoke({ action: 'close', session }); return; }
      call.session = session;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (current.current !== call) { stream.getTracks().forEach(track => track.stop()); return; }
      call.stream = stream;
      stream.getAudioTracks().forEach(track => track.addEventListener('ended', failed, { once: true }));
      let queued = 0, playAt = 0;
      const capture = await captureSpeech(stream, samples => {
        if (current.current !== call) return;
        if (++queued > 10) return failed();
        const pcm = btoa(String.fromCharCode(...pcmWav(samples).subarray(44)));
        void invoke({ action: 'send', session, pcm }).catch(failed).finally(() => queued--);
      }, failed);
      if (current.current !== call) { capture.cancel(); return; }
      call.capture = capture;
      setPhase('talking');
      const read = async () => {
        const part = await invoke({ action: 'read', session });
        if (current.current !== call) return;
        if (part.text) setReply(previous => (previous + part.text).slice(-500));
        if (part.pcm) {
          const bytes = Uint8Array.from(atob(part.pcm), c => c.charCodeAt(0));
          const pcm = new Int16Array(bytes.buffer);
          const audio = call.output.createBuffer(1, pcm.length, 24000);
          audio.copyToChannel(Float32Array.from(pcm, x => x / 32768), 0);
          const player = call.output.createBufferSource();
          player.buffer = audio; player.connect(call.output.destination);
          call.players.add(player);
          player.onended = () => call.players.delete(player);
          playAt = Math.max(call.output.currentTime, call.players.size === 1 ? 0 : playAt);
          player.start(playAt);
          playAt += audio.duration;
        }
        call.poll = setTimeout(() => void read().catch(failed), 80);
      };
      await read();
    } catch { failed(); }
  }
  const active = phase === 'connecting' || phase === 'talking';
  return <section className="speech-settings">
    <h3>{t('实时语音对话', 'Realtime voice chat')}</h3>
    <p className="muted">{channel === 'plan' ? 'Step Plan' : 'Step API'} · stepaudio-3-realtime</p>
    <fieldset disabled={active}>
      <label>{t('音色 ID', 'Voice ID')}<input value={voice} spellCheck={false} maxLength={128}
        onChange={e => setVoice(e.target.value)}/></label>
    </fieldset>
    <p className="muted">{t('开始后麦克风音频将实时发送至阶跃，回复会直接播放。每次最多 3 分钟，离开此页即结束。',
      'Starting streams microphone audio to Step and plays spoken replies. Calls end after 3 minutes or when you leave this page.')}
      {channel === 'plan' ? t(' 消耗套餐额度。', ' Uses plan credits.') : t(' API 按量计费。', ' Metered API charges apply.')}</p>
    <div className="speech-save">
      {active ? <button onClick={() => current.current && stop(current.current)}><PhoneOff size={15}/>
        {phase === 'connecting' ? t('取消连接', 'Cancel connection') : t('结束对话', 'End call')}</button>
        : <button disabled={!/^[\w.-]+$/u.test(voice.trim())} onClick={() => void start()}><AudioLines size={15}/>
          {t('开启麦克风并对话', 'Start voice chat')}</button>}
      {phase === 'talking' && <button onClick={() => {
        const call = current.current;
        if (!call?.session) return;
        call.players.forEach(player => player.stop()); call.players.clear();
        void invoke({ session: call.session, action: 'interrupt' }).catch(() => stop(call, true));
      }}><MicOff size={15}/>{t('打断回复', 'Interrupt reply')}</button>}
    </div>
    {phase === 'error' && <p className="speech-error" role="alert">{t('对话已停止，请检查麦克风、音色和账户权限。',
      'Call stopped. Check microphone access, voice ID and account permissions.')}</p>}
    {reply && <p className="muted">{reply}</p>}
  </section>;
}
