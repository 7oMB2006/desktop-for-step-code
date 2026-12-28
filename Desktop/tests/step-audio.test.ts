import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket, { WebSocketServer } from 'ws';
import { StepAudio } from '../electron/step-audio';
import { RealtimeVoice } from '../electron/realtime-voice';
import { pcmWav } from '../src/speech-audio';
import { join } from 'node:path';
import { SessionAudio } from '../electron/session-audio';
import { stepAccount } from '../electron/step-model-account';
import { hostService } from './fixtures/plugin-host-service';
import { newRequestId, parseInvoke, type Inputs } from '../../examples/plugins/host-client/protocol.mjs';

const revision = 'a'.repeat(64), signal = AbortSignal.timeout(30000);
test('native StepAudio asks before sending, writes a unique workspace file and never retries on failure', async t => {
  const f = await hostService(t);
  const requests: string[] = [];
  const audio = new SessionAudio(new StepAudio(async (url, init) => {
    requests.push(String(url));
    assert.equal(JSON.parse(String(init?.body)).model, 'stepaudio-3-gen');
    return requests.length === 1 ? new Response('ID3x') : new Response('fixture-private-key', { status: 403 });
  }), f.pool, () => f.state.auth, () => true);
  const run = () => audio.run(f.worker, { action: 'audio', operation: 'audio', instruction: 'fixture' }, signal, () => true);
  f.state.approved = false;
  await assert.rejects(run(), /DENIED/);
  assert.deepEqual(requests, []);
  f.state.approved = true;
  const result = await run();
  assert.ok('path' in result && result.path);
  assert.equal(await readFile(result.path, 'utf8'), 'ID3x');
  await assert.rejects(run(), /dfsc-host:PROVIDER_FAILED$/);
  assert.deepEqual(requests, Array(2).fill('https://api.stepfun.com/step_plan/v1/audio/generate'));
});
test('bounded realtime session accepts PCM, returns deltas, isolates owners and closes the actual socket', async t => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const received: string[] = [];
  server.on('connection', client => client.on('message', raw => {
    const event = JSON.parse(raw.toString());
    received.push(event.type);
    if (event.type === 'session.update') client.send(JSON.stringify({ type: 'session.updated' }));
    if (event.type === 'response.create') {
      client.send(JSON.stringify({ type: 'response.audio.delta', delta: 'AQI=' }));
      client.send(JSON.stringify({ type: 'response.audio_transcript.delta', delta: 'test' }));
      client.send(JSON.stringify({ type: 'response.done' }));
    }
  }));
  const service = new StepAudio(fetch, url => {
    assert.equal(url, 'wss://api.stepfun.com/step_plan/v1/realtime?model=stepaudio-3-realtime');
    return new WebSocket(`ws://127.0.0.1:${address.port}`);
  });
  t.after(() => { service.release(); server.close(); });
  const account = stepAccount({ step: { type: 'oauth', access: 'fixture', profile: 'step_plan', expires: Date.now() + 60000 } });
  const run = async (input: Inputs['model.realtime'], owner = 'one') => {
    const result = await service.invoke(account, owner, { input, capability: 'model.realtime', revision, requestId: newRequestId() }, signal);
    assert.equal(result.type, 'realtime');
    return result;
  };
  const { session } = await run({ action: 'open', voice: 'fixture' });
  await assert.rejects(run({ action: 'read', session }, 'other'), /STALE_CONTEXT/);
  await run({ action: 'send', session, pcm: 'AQI=' });
  await run({ action: 'commit', session });
  let response = await run({ action: 'read', session });
  for (let i = 0; i < 100 && !response.done; i++) { await delay(10); response = await run({ action: 'read', session }); }
  assert.deepEqual(response, { type: 'realtime', session, pcm: 'AQI=', text: 'test', done: true });
  assert.deepEqual(received, ['session.update', 'input_audio_buffer.append', 'input_audio_buffer.commit', 'response.create']);
  await run({ action: 'close', session });
  await assert.rejects(run({ action: 'read', session }), /STALE_CONTEXT/);
});
test('audio inputs reject endpoint overrides, unknown task fields, local URLs and malformed media', () => {
  for (const [capability, input] of [
    ['model.music', { caption: 'fixture', instrumental: true, lyrics: 'fixture' }],
    ['model.audio', { instruction: 'fixture', endpoint: 'https://example.org' }],
    ['model.transcription', { url: 'https://127.0.0.1/file', format: 'wav' }],
    ['model.audiochat', { audio: { mimeType: 'audio/wav', data: '#123' } }],
    ['model.realtime', { action: 'send', session: newRequestId(), pcm: 'AQ==' }],
  ]) assert.throws(() => parseInvoke({ capability, input, requestId: newRequestId(), revision }), /INVALID_REQUEST/);
});
test('native voice gates microphone on connection and revokes it on account change, audio or close', async t => {
  const auth = { step: { type: 'oauth', access: 'fake', profile: 'step_plan', expires: Date.now() + 60000 } };
  const transport = new StepAudio();
  const calls: string[] = [];
  const session = newRequestId();
  t.mock.method(transport, 'invoke', async (...[, , call]: Parameters<StepAudio['invoke']>) => {
    assert.equal(call.capability, 'model.realtime');
    calls.push(call.input.action);
    return { type: 'realtime', pcm: '', text: '', done: false, session };
  });
  const voice = new RealtimeVoice(transport);
  t.after(() => voice.cancel());
  let applied = true;
  const invoke = (request: Parameters<typeof voice.invoke>[0]) => voice.invoke(request, auth, () => applied);
  const open = () => invoke({ action: 'open', voice: 'fixture', channel: 'plan' });
  assert.equal(voice.allowMicrophone(), false);
  await assert.rejects(invoke({ action: 'open', voice: 'fixture', channel: 'api' }), /STALE_CONTEXT/);
  await open();
  assert.equal(voice.allowMicrophone(), true);
  applied = false;
  assert.equal(voice.allowMicrophone(), false);
  await assert.rejects(invoke({ action: 'send', session, pcm: 'AAA=' }));
  voice.cancel(); applied = true;
  await open();
  await invoke({ action: 'send', session, pcm: 'AAA=' });
  assert.equal(voice.allowMicrophone(), false);
  await invoke({ action: 'close', session });
  await assert.rejects(invoke({ action: 'read', session }), /STALE_CONTEXT/);
  assert.deepEqual(calls, ['open', 'open', 'send', 'close']);
});
test('native audio chat uses only a validated workspace recording on the selected route', async t => {
  const f = await hostService(t);
  const file = join(f.root, 'input.wav'), clip = pcmWav(new Float32Array(1600));
  await writeFile(file, clip);
  const audio = new SessionAudio(new StepAudio(async (url, init) => {
    assert.equal(url, 'https://api.stepfun.com/step_plan/v1/chat/completions');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, 'stepaudio-3-chat');
    assert.equal(body.messages[0].content[0].input_audio.data, `data:audio/wav;base64,${Buffer.from(clip).toString('base64')}`);
    return Response.json({ choices: [{ message: { content: 'hello' } }] });
  }), f.pool, () => f.state.auth, () => true);
  const run = (file: string) => audio.run(f.worker, { action: 'audio', operation: 'audiochat', file }, signal, () => true);
  await assert.rejects(run('../outside.wav'));
  assert.deepEqual(await run(file), { text: 'hello' });
});
