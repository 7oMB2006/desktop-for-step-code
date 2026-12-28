import { isAbsolute } from 'node:path';
import type { PluginConfiguration, PluginConfigurationInput, PluginHostSourceChoice } from '../src/capabilities';
import { STEP_5_MODEL, stepHostModels, stepHostUnavailable } from '../src/step-host-catalog';
import { digest, optionalFile } from './plugin-files.mjs';
import { parseHostIndependent, parseHostModels, type HostBinding, type UnconfiguredHostBinding } from './plugin-host-contract.mjs';

export const catalystSettingsProtocol = 'catalyst-settings-v1';
const fields = ['provider', 'stepfun_base_url', 'stepfun_video_model', 'stepfun_asr_model', 'asr_language',
  'gemini_video_model', 'custom_base_url', 'custom_video_model', 'custom_asr_model',
  'ytdlp_path', 'ytdlp_python', 'ffmpeg_path', 'bilibili_cookies_file', 'youtube_cookies_file', 'xiaohongshu_cookies_file'];
const secretFields = ['stepfun_api_key', 'gemini_api_key', 'custom_api_key'];
type Binding = HostBinding | UnconfiguredHostBinding;
const fail = (code = 'invalid-configuration'): never => { throw new Error(`capability:${code}`); };
const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype);
const line = (value: unknown): value is string => typeof value === 'string' && !/[\x00-\x1f\x7f]/u.test(value) && value.length <= 4096;

export async function supportsCatalystSettings(descriptor: { id: string; root: string }, entry: string | undefined) {
  return descriptor.id === 'catalyst' && entry === 'dist/catalyst-webui.mjs'
    && (await optionalFile(descriptor.root, 'dist/webui-settings-v1.txt', 64))?.toString('utf8').trim() === catalystSettingsProtocol;
}

export function projectCatalystSettings(current: PluginConfiguration, binding: Binding, choice?: PluginHostSourceChoice,
  selected = false) {
  const active = 'mode' in binding ? binding : undefined;
  const capabilities = binding.declaration.capabilities.map(id => ({
    id, independent: binding.declaration.independentCapabilities?.includes(id) === true,
    models: choice ? stepHostModels(id, choice, 'catalyst').filter(model => !stepHostUnavailable(id, choice, model, 'catalyst')
      && (model !== STEP_5_MODEL || choice.step5Catalog === 'listed')) : [],
  }));
  const writable = !active || active.mode === 'paused' || active.mode === 'follow'
    || active.mode === 'routed' && active.configurationCurrent;
  return {
    revision: current.revision, writable,
    values: Object.fromEntries(fields.flatMap(key => Object.hasOwn(current.values, key) ? [[key, current.values[key]]] : [])),
    hasSecret: Object.fromEntries(secretFields.map(key => [key, current.hasSecret[key] === true])),
    routing: {
      revision: binding.revision, mode: active?.mode ?? 'unconfigured',
      models: active?.mode === 'routed' || active?.mode === 'follow' ? active.models : {},
      independentCapabilities: active?.mode === 'routed' ? active.independentCapabilities ?? [] : [],
      capabilities, accountMatches: selected,
      account: choice && { channel: choice.channel, region: choice.region, revision: digest(choice.ticket) },
    },
  };
}

function endpoint(value: unknown, fallback: string, custom: boolean) {
  if (value !== undefined && !line(value)) return fail();
  const raw = String(value || fallback);
  if (!raw) return '';
  if (!/^https?:\/\//iu.test(raw) || /[\s\\]/u.test(raw)) return fail();
  let parsed: URL;
  try { parsed = new URL(raw); } catch { return fail(); }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return fail();
  if (parsed.protocol === 'http:' && (!custom || !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname))) return fail();
  return parsed.href.replace(/\/+$/u, '');
}

export function catalystWebuiInput(current: PluginConfiguration, binding: Binding, body: unknown,
  choice?: PluginHostSourceChoice) {
  if (!object(body) || Object.keys(body).some(key => !['revision', 'selection', 'values', 'secrets', 'routing'].includes(key))
    || !object(body.values) || !object(body.secrets)) return fail();
  if (body.revision !== current.revision || body.selection !== binding.revision) return fail('stale-configuration');
  if (!projectCatalystSettings(current, binding).writable && body.routing === undefined) return fail('read-only');
  const values = { ...current.values };
  const secrets: PluginConfigurationInput['secrets'] = Object.fromEntries(
    current.schema.groups.flatMap(group => group.fields.filter(field => field.type === 'secret').map(field => [field.id, { action: 'keep' }])));
  for (const [key, value] of Object.entries(body.values)) {
    if (!fields.includes(key) || !line(value)) return fail();
    if (value && (key.endsWith('_path') || key.endsWith('_cookies_file') || key === 'ytdlp_python') && !isAbsolute(value))
      return fail();
    values[key] = value;
  }
  for (const [key, change] of Object.entries(body.secrets)) {
    if (!secretFields.includes(key) || !object(change) || Object.keys(change).length !== 2
      || change.action !== 'replace' || !line(change.value) || !change.value.trim()) return fail();
    secrets[key] = { action: 'replace', value: change.value.trim() };
  }
  for (const [field, secret, fallback] of [
    ['stepfun_base_url', 'stepfun_api_key', 'https://api.stepfun.com/v1'], ['custom_base_url', 'custom_api_key', ''],
  ]) {
    if (!Object.hasOwn(body.values, field)) continue;
    const custom = field === 'custom_base_url';
    const next = endpoint(values[field], fallback, custom);
    let previous: string | undefined;
    try { previous = endpoint(current.values[field], fallback, custom); } catch { /* An invalid old destination cannot retain a key. */ }
    if (next !== previous && current.hasSecret[secret] && secrets[secret]?.action !== 'replace') return fail('webui-key-required');
  }
  const configuration: PluginConfigurationInput = { ref: current.ref, revision: current.revision, values, secrets };
  if (body.routing === undefined) return { configuration };
  const routing = body.routing;
  if (!object(routing) || Object.keys(routing).some(key => !['models', 'independentCapabilities', 'accountRevision'].includes(key)))
    return fail();
  const models = parseHostModels(routing.models, binding.declaration.capabilities);
  const independentCapabilities = parseHostIndependent(routing.independentCapabilities,
    binding.declaration.independentCapabilities ?? [], models, true);
  if (Object.keys(models).length) {
    if (!choice || routing.accountRevision !== digest(choice.ticket)) return fail('stale-configuration');
    if (binding.declaration.capabilities.some(id => models[id] && stepHostUnavailable(id, choice, models[id], 'catalyst'))) return fail();
  } else if (routing.accountRevision !== undefined) return fail();
  return { configuration, routing: { models, independentCapabilities, needsAccount: Object.keys(models).length > 0 } };
}
