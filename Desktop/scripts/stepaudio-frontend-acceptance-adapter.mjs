// Loaded only by the copied, pinned StepAudio page in the real-package acceptance.
import { connectFrontendHost } from './dfsc-frontend.mjs';

export function stepAudioHost(defaults) {
  const host = connectFrontendHost();
  const official = defaults.voices.map(id => ({ id, ...defaults['voices-details'][id] }));
  let voices;
  let audioUrl;
  let activeId, artifact;
  const send = document.createElement('button');
  send.type = 'button';
  send.textContent = 'Return WAV to Agent';
  send.disabled = true;
  const clearJob = () => {
    activeId = artifact = undefined;
    send.remove();
  };
  const discard = () => {
    voices = undefined;
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = undefined;
    clearJob();
  };
  void host.then(async value => {
    const instruction = event => {
      if (event?.status === 'invalidated') discard();
      else if (event?.status === 'request') {
        activeId = event.id;
        artifact = undefined;
        send.disabled = true;
        const form = document.querySelector('#synth-form');
        form.querySelector('#synth-text').value = String(event.fields.title ?? '');
        form.append(send);
      } else if (event?.id === activeId && event.status === 'cancelled') clearJob();
    };
    value.subscribe(instruction);
    instruction((await value.context()).instruction);
    send.addEventListener('click', async () => {
      send.disabled = true;
      try {
        await value.begin('agent.frontend', { job: activeId, status: 'complete', artifact }).result;
        clearJob();
      } catch (error) { send.textContent = error.code ?? 'UNAVAILABLE'; }
    });
  }).catch(discard);
  async function list(scope) {
    const defaults = scope === 'cloned' ? [] : official;
    if (scope !== 'official') {
      voices ??= host.then(value => value.begin('account.voices').result);
      try {
        const result = await voices;
        return { official: { voices: defaults }, cloned: { voices: result.voices } };
      } catch (error) {
        voices = undefined;
        return { official: { voices: defaults }, hostError: error.code ?? 'UNAVAILABLE' };
      }
    }
    return { official: { voices: defaults } };
  }
  async function speech(input) {
    const started = performance.now();
    const model = input.model || 'stepaudio-2.5-tts';
    const format = input.response_format || 'wav';
    const result = await (await host).begin('model.tts', {
      model, parameters: { text: input.text, voice: input.voice, format },
    }).result;
    if (result.artifact && activeId) { artifact = result.artifact; send.disabled = false; }
    const bytes = Uint8Array.from(atob(result.data), character => character.charCodeAt(0));
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = URL.createObjectURL(new Blob([bytes], { type: result.mimeType }));
    return { audioUrl, model, voice: input.voice, bytes: bytes.length, response_format: format,
      elapsedMs: performance.now() - started };
  }
  addEventListener('pagehide', discard, { once: true });
  return { list, speech };
}
