import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';

export const HOST_ENV = 'DFSC_LAUNCH_CONTEXT';
export const CAPABILITIES = Object.freeze(['model.text', 'model.video', 'model.asr', 'model.tts', 'model.image',
  'model.audio', 'model.music', 'model.transcription', 'model.realtime', 'model.audiochat']);
export const LIMITS = Object.freeze({
  manifest: 65536, launch: 16384, request: 32 * 1024 * 1024,
  text: 2 * 1024 * 1024, response: 24 * 1024 * 1024, audio: 16 * 1024 * 1024, image: 10 * 1024 * 1024,
  lease: 30 * 60 * 1000, provider: 180000, confirmation: 60000, queue: 30000,
  perPluginConcurrency: 2, globalConcurrency: 8,
});
export const ERROR_CODES = Object.freeze([
  'HOST_UNAVAILABLE', 'UNSUPPORTED_VERSION', 'INVALID_REQUEST', 'CAPABILITY_UNAVAILABLE',
  'AUTHORIZATION_REQUIRED', 'DENIED', 'STALE_CONTEXT', 'CANCELLED', 'TIMEOUT',
  'TOO_LARGE', 'PROVIDER_FAILED', 'BUSY', 'CLOSED',
]);
export class HostClientError extends Error {
  constructor(code) {
    const safe = ERROR_CODES.includes(code) ? code : 'HOST_UNAVAILABLE';
    super(`dfsc-host:${safe}`);
    this.name = 'HostClientError';
    this.code = safe;
  }
}
export const fail = (code = 'INVALID_REQUEST') => { throw new HostClientError(code); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const id = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,47}$/u.test(value)
  && !['constructor', 'prototype', '__proto__'].includes(value);
export const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(value);
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\0]/u.test(value);
export function keys(value, allowed, required = allowed) {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))
    || required.some(key => !Object.hasOwn(value, key))) fail();
}
export function boundedJson(value, limit) {
  let result;
  try { result = JSON.stringify(value); } catch { fail(); }
  if (typeof result !== 'string') fail();
  if (Buffer.byteLength(result) > limit) fail('TOO_LARGE');
  return result;
}
export function parseModelSelection(value, declared) {
  keys(value, ['model.asr', 'model.tts'], []);
  for (const [capability, model] of Object.entries(value))
    if (!declared.includes(capability) || !text(model, 160) || /[\u0000-\u001f]/u.test(model)) fail();
  return { ...value };
}
function capabilities(value, allowEmpty = false) {
  if (!Array.isArray(value) || !allowEmpty && !value.length || value.length > CAPABILITIES.length
    || value.some(item => !CAPABILITIES.includes(item)) || new Set(value).size !== value.length) fail();
}
export function parseIndependentCapabilities(value, declared, allowEmpty = false) {
  capabilities(value, allowEmpty);
  if (value.some(item => !declared.includes(item))) fail();
  return [...value];
}
export function parseRouting(routing, declared, independent = []) {
  keys(routing, ['version', 'groups']);
  if (routing.version !== 1 || !Array.isArray(routing.groups) || !routing.groups.length
    || routing.groups.length > declared.length) fail();
  const names = new Set(), seen = new Set();
  const groups = routing.groups.map(group => {
    keys(group, ['id', 'required', 'optional', 'sources', 'sameAccount'], ['id', 'required', 'optional', 'sources']);
    if (!id(group.id) || names.has(group.id) || group.sameAccount !== undefined && group.sameAccount !== true) fail();
    names.add(group.id);
    capabilities(group.required, true);
    capabilities(group.optional, true);
    const members = [...group.required, ...group.optional];
    if (!members.length || !Array.isArray(group.sources) || !group.sources.length || group.sources.length > 2
      || new Set(group.sources).size !== group.sources.length
      || group.sources.some(s => s !== 'host' && s !== 'independent')) fail();
    for (const member of members) {
      if (seen.has(member) || !declared.includes(member)
        || group.sources.includes('independent') && !independent.includes(member)) fail();
      seen.add(member);
    }
    return Object.freeze({ id: group.id, required: Object.freeze([...group.required]),
      optional: Object.freeze([...group.optional]), sources: Object.freeze([...group.sources]),
      ...(group.sameAccount ? { sameAccount: true } : {}) });
  });
  if (seen.size !== declared.length) fail();
  return Object.freeze({ version: 1, groups: Object.freeze(groups) });
}
export function parseHostDeclaration(value, manifest) {
  boundedJson(value, LIMITS.manifest);
  keys(value, ['$schema', 'schemaVersion', 'hostApiVersion', 'consumer', 'capabilities', 'independentCapabilities', 'independentTools', 'routing'],
    ['schemaVersion', 'hostApiVersion', 'consumer', 'capabilities']);
  if (value.schemaVersion !== 1 || value.hostApiVersion !== 1) fail('UNSUPPORTED_VERSION');
  if (value.$schema !== undefined && !text(value.$schema, 512)) fail();
  keys(value.consumer, ['kind', 'server']);
  if (value.consumer.kind !== 'mcp-stdio' || !id(value.consumer.server)) fail();
  capabilities(value.capabilities);
  const independent = value.independentCapabilities === undefined ? undefined
    : parseIndependentCapabilities(value.independentCapabilities, value.capabilities);
  if (value.independentTools !== undefined && value.independentTools !== true) fail();
  const server = manifest?.mcpServers?.[value.consumer.server];
  if (!object(manifest?.mcpServers) || !object(server) || !text(server.command, 2048) || !server.command.trim()
    || server.url !== undefined || server.transport !== undefined && server.transport !== 'stdio'
    || ['oauth', 'bearer_token_env_var', 'http_headers', 'env_http_headers'].some(key => server[key] !== undefined)
    || server.cwd !== undefined && (typeof server.cwd !== 'string' || server.cwd.length > 256
      || /[:\\\0]/u.test(server.cwd) || isAbsolute(server.cwd) || server.cwd.split('/').includes('..'))
    || server.args !== undefined && (!Array.isArray(server.args) || server.args.length > 64
      || server.args.some(arg => typeof arg !== 'string' || arg.length > 8192 || arg.includes('\0')))
    || server.env !== undefined && (!object(server.env) || Object.entries(server.env).some(([key, item]) =>
      /^DFSC_(?:HOST|LAUNCH)_/iu.test(key) || typeof item !== 'string' || item.includes('\0')))) fail();
  return Object.freeze({ schemaVersion: 1, hostApiVersion: 1,
    consumer: Object.freeze({ ...value.consumer }), capabilities: Object.freeze([...value.capabilities]),
    ...(independent ? { independentCapabilities: Object.freeze(independent) } : {}),
    ...(value.routing === undefined ? {} : { routing: parseRouting(value.routing, value.capabilities, independent) }),
    ...(value.independentTools ? { independentTools: true } : {}) });
}
export function parseLaunch(value, expected, now = Date.now()) {
  boundedJson(value, LIMITS.launch);
  keys(value, ['version', 'mode', 'pluginId', 'consumer', 'instance', 'fingerprint', 'declarationHash',
    'revision', 'configurationRevision', 'launchId', 'runtimeId', 'sessionId', 'accountRevision',
    'capabilities', 'models', 'dataDirectory', 'broker', 'independentCapabilities'],
  ['version', 'mode', 'pluginId', 'consumer', 'instance', 'fingerprint', 'declarationHash',
    'revision', 'configurationRevision', 'launchId', 'runtimeId', 'sessionId', 'accountRevision',
    'capabilities', 'models', 'dataDirectory']);
  if (value.version !== 'dfsc-launch-v1') fail('UNSUPPORTED_VERSION');
  if (!text(value.pluginId, 128) || !id(value.consumer) || !uuid(value.instance) || !uuid(value.launchId)
    || !uuid(value.runtimeId) || !text(value.sessionId, 128) || !hash(value.fingerprint)
    || !hash(value.declarationHash) || !hash(value.revision) || !hash(value.accountRevision)
    || !text(value.dataDirectory, 4096) || !isAbsolute(value.dataDirectory)
    || value.pluginId !== expected.pluginId || value.consumer !== expected.consumer) fail();
  capabilities(value.capabilities, value.mode === 'independent' && Array.isArray(value.independentCapabilities));
  parseModelSelection(value.models, value.capabilities);
  const independent = value.independentCapabilities === undefined ? undefined
    : parseIndependentCapabilities(value.independentCapabilities, CAPABILITIES, true);
  if (independent && (!hash(value.configurationRevision)
    || (value.mode === 'follow' ? independent.some(item => value.capabilities.includes(item))
      : independent.length !== value.capabilities.length || independent.some(item => !value.capabilities.includes(item))))) fail();
  if (value.mode === 'independent') {
    if (!hash(value.configurationRevision) || value.broker !== undefined || Object.keys(value.models).length) fail();
  } else if (value.mode === 'follow') {
    if (!independent && value.configurationRevision !== null) fail();
    keys(value.broker, ['origin', 'token', 'expiresAt']);
    const { origin, token, expiresAt } = value.broker;
    let url;
    try { url = new URL(origin); } catch { fail(); }
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port
      || Number(url.port) < 1 || Number(url.port) > 65535 || url.origin !== origin
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash
      || typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(token)
      || !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt - now > LIMITS.lease) fail();
  } else fail();
  return JSON.parse(boundedJson(value, LIMITS.launch));
}
export function takeLaunchContext(environment, expected, now) {
  const names = Object.keys(environment).filter(key => key.toUpperCase() === HOST_ENV);
  const raw = names.length === 1 ? environment[names[0]] : undefined;
  for (const key of names) delete environment[key];
  if (!names.length) fail('HOST_UNAVAILABLE');
  if (names.length !== 1 || typeof raw !== 'string') fail();
  if (Buffer.byteLength(raw) > LIMITS.launch) fail('TOO_LARGE');
  let value;
  try { value = JSON.parse(raw); } catch { fail(); }
  return parseLaunch(value, expected, now);
}
function media(value, types, max = Infinity) {
  keys(value, ['mimeType', 'data']);
  if (!types.includes(value.mimeType) || typeof value.data !== 'string'
    || value.data.length % 4 !== 0 || !value.data.length) fail();
  if (value.data.length > 4 * Math.ceil(max / 3)) fail('TOO_LARGE');
  // Canonical re-encoding checks the alphabet, padding and pad bits without a stack-growing regex.
  const bytes = Buffer.from(value.data, 'base64');
  if (bytes.length > max) fail('TOO_LARGE');
  if (bytes.toString('base64') !== value.data) fail();
  return bytes;
}
export const newRequestId = () => randomUUID();
export function parseInvoke(value) {
  boundedJson(value, LIMITS.request);
  keys(value, ['requestId', 'revision', 'capability', 'input']);
  if (!uuid(value.requestId) || !hash(value.revision) || !CAPABILITIES.includes(value.capability)) fail();
  const input = value.input;
  if (value.capability === 'model.text' || value.capability === 'model.video' || value.capability === 'model.image') {
    const attachment = value.capability === 'model.video' ? 'video' : value.capability === 'model.image' ? 'image' : undefined;
    keys(input, ['messages', 'temperature', 'maxTokens', ...(attachment ? [attachment] : [])],
      ['messages', ...(attachment ? [attachment] : [])]);
    if (!Array.isArray(input.messages) || !input.messages.length || input.messages.length > 64) fail();
    for (const message of input.messages) {
      keys(message, ['role', 'content']);
      if (!['system', 'user', 'assistant'].includes(message.role) || !text(message.content, 256 * 1024)) fail();
    }
    if (input.temperature !== undefined && (!Number.isFinite(input.temperature) || input.temperature < 0 || input.temperature > 2)
      || input.maxTokens !== undefined && (!Number.isSafeInteger(input.maxTokens) || input.maxTokens < 1 || input.maxTokens > 32768)) fail();
    if (value.capability === 'model.video') media(input.video, ['video/mp4', 'video/webm']);
    if (value.capability === 'model.image') {
      if (!input.messages.some(message => message.role === 'user')) fail();
      media(input.image, ['image/jpeg', 'image/png', 'image/webp'], LIMITS.image);
    }
  } else if (value.capability === 'model.audio') {
    keys(input, ['instruction']);
    if (!text(input.instruction, 500) || !input.instruction.trim()) fail();
  } else if (value.capability === 'model.audiochat') {
    keys(input, ['audio', 'prompt'], ['audio']);
    media(input.audio, ['audio/wav', 'audio/mpeg'], LIMITS.audio);
    if (input.prompt !== undefined && !text(input.prompt, 4096)) fail();
  } else if (value.capability === 'model.music' || value.capability === 'model.transcription') {
    if (object(input) && Object.hasOwn(input, 'job')) {
      keys(input, ['job']);
      if (!uuid(input.job)) fail();
    } else if (value.capability === 'model.music') {
      keys(input, ['caption', 'lyrics', 'instrumental'], ['caption']);
      if (!text(input.caption, 1000) || !input.caption.trim()
        || input.instrumental !== undefined && typeof input.instrumental !== 'boolean'
        || input.lyrics !== undefined && (input.instrumental || !text(input.lyrics, 6000))) fail();
    } else {
      keys(input, ['url', 'format', 'channels'], ['url', 'format']);
      if (!text(input.url, 4096) || !URL.canParse(input.url) || !['wav', 'mp3', 'ogg', 'm4a'].includes(input.format)
        || input.channels !== undefined && ![1, 2].includes(input.channels)) fail();
      const url = new URL(input.url);
      if (url.protocol !== 'https:' || url.username || url.password || url.hash || !url.hostname.includes('.')
        || /(?:\.local|\.localhost|\.internal|[\d.])\.?$/iu.test(url.hostname)) fail();
    }
  } else if (value.capability === 'model.realtime') {
    if (!object(input)) fail();
    if (input.action === 'open') {
      keys(input, ['action', 'voice', 'instructions'], ['action', 'voice']);
      if (!text(input.voice, 128) || !/^[\w.-]+$/u.test(input.voice)
        || input.instructions !== undefined && !text(input.instructions, 2048)) fail();
    } else {
      if (!uuid(input.session)) fail();
      if (input.action === 'send') {
        keys(input, ['action', 'session', 'pcm']);
        if (media({ mimeType: 'audio/pcm', data: input.pcm }, ['audio/pcm'], 96000).length % 2) fail();
      } else if (input.action === 'text') {
        keys(input, ['action', 'session', 'text']);
        if (!text(input.text, 2000)) fail();
      } else {
        keys(input, ['action', 'session']);
        if (!['commit', 'read', 'interrupt', 'close'].includes(input.action)) fail();
      }
    }
  } else if (value.capability === 'model.asr') {
    keys(input, ['audio']);
    media(input.audio, ['audio/wav', 'audio/mpeg', 'audio/mp4', 'audio/webm']);
  } else {
    keys(input, ['text', 'voice', 'format']);
    if (!text(input.text, 4096) || !text(input.voice, 128) || !['mp3', 'wav', 'pcm'].includes(input.format)) fail();
  }
  return JSON.parse(boundedJson(value, LIMITS.request));
}
export function parseContext(value, declared) {
  boundedJson(value, LIMITS.launch);
  keys(value, ['version', 'revision', 'capabilities']);
  if (value.version !== 1) fail('UNSUPPORTED_VERSION');
  if (!hash(value.revision) || !Array.isArray(value.capabilities) || value.capabilities.length !== declared.length) fail();
  const seen = new Set();
  for (const item of value.capabilities) {
    keys(item, ['id', 'available', 'reason', 'model', 'channel', 'region'], ['id', 'available']);
    if (!declared.includes(item.id) || seen.has(item.id) || typeof item.available !== 'boolean') fail();
    seen.add(item.id);
    if (item.reason !== undefined && !ERROR_CODES.includes(item.reason)
      || !item.available && item.reason === undefined
      || item.available && (!text(item.model, 160) || !(item.id === 'model.text' && item.channel === 'service'
        && item.region === 'provider' || ['plan', 'api'].includes(item.channel) && ['cn', 'oversea'].includes(item.region)))) fail();
    if (!item.available && (item.model !== undefined || item.channel !== undefined || item.region !== undefined)) fail();
  }
  return JSON.parse(boundedJson(value, LIMITS.launch));
}
export function parseResult(value, request) {
  keys(value, ['version', 'requestId', 'result']);
  if (value.version !== 1 || value.requestId !== request.requestId) fail();
  if (request.capability === 'model.realtime') {
    keys(value.result, ['type', 'session', 'pcm', 'text', 'done']);
    const { type, session, pcm, text: transcript, done } = value.result;
    if (type !== 'realtime' || !uuid(session) || request.input.session && session !== request.input.session
      || typeof done !== 'boolean' || typeof transcript !== 'string' || transcript.length > 65536
      || pcm !== '' && media({ mimeType: 'audio/pcm', data: pcm }, ['audio/pcm'], 1024 * 1024).length % 2) fail();
  } else if (['model.music', 'model.transcription'].includes(request.capability) && value.result?.type === 'pending') {
    keys(value.result, ['type', 'job']);
    if (!uuid(value.result.job) || request.input.job && request.input.job !== value.result.job) fail();
  } else if (['model.tts', 'model.audio', 'model.music'].includes(request.capability)) {
    keys(value.result, ['type', 'mimeType', 'data']);
    if (value.result.type !== 'audio') fail();
    const { mimeType, data } = value.result;
    if (mimeType !== (request.capability === 'model.tts'
      ? { mp3: 'audio/mpeg', wav: 'audio/wav', pcm: 'audio/pcm' }[request.input.format] : 'audio/mpeg')) fail();
    const bytes = media({ mimeType, data }, ['audio/mpeg', 'audio/wav', 'audio/pcm']);
    if (bytes.length > LIMITS.audio) fail('TOO_LARGE');
  } else {
    keys(value.result, ['type', 'text']);
    if (value.result.type !== 'text' || typeof value.result.text !== 'string') fail();
    if (Buffer.byteLength(value.result.text) > LIMITS.text) fail('TOO_LARGE');
  }
  return value.result;
}
