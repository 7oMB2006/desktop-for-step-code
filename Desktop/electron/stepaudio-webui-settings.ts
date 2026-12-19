import type { PluginConfiguration, PluginConfigurationInput, PluginHostSettingsInput } from '../src/capabilities';
import type { HostBinding, UnconfiguredHostBinding } from './plugin-host-contract.mjs';
import { optionalFile } from './plugin-files.mjs';

export const stepAudioSettingsProtocol = 'stepaudio-settings-v1';
export async function supportsStepAudioSettings(descriptor: { id: string; root: string }, entry: string | undefined) {
  return descriptor.id === 'dfsc-stepaudio' && entry === 'dist/webui-server.mjs'
    && (await optionalFile(descriptor.root, 'dist/webui-settings-v1.txt', 64))?.toString('utf8').trim() === stepAudioSettingsProtocol;
}
const editable = ['mode', 'base_url', 'model', 'voice', 'instruction', 'response_format'] as const;
const fail = (code = 'invalid-configuration'): never => { throw new Error(`capability:${code}`); };
const record = (input: unknown): input is Record<string, unknown> =>
  Boolean(input && typeof input === 'object' && !Array.isArray(input));

export function projectStepAudioSettings(configuration: PluginConfiguration, binding: HostBinding | UnconfiguredHostBinding) {
  const { revision, values, hasSecret } = configuration;
  return { revision, selection: binding.revision, writable: webuiWritable(binding),
    values: Object.fromEntries([...editable, 'output_dir'].filter(key => Object.hasOwn(values, key)).map(key => [key, values[key]])),
    hasKey: hasSecret.api_key === true };
}

export function activeStepAudioConfiguration(binding: HostBinding | UnconfiguredHostBinding): binding is HostBinding {
  return 'mode' in binding && (binding.mode === 'routed' || binding.mode === 'independent') && binding.configurationCurrent;
}
const webuiWritable = (binding: HostBinding | UnconfiguredHostBinding) =>
  !('mode' in binding) || binding.mode === 'paused' || binding.mode === 'follow' || activeStepAudioConfiguration(binding);

export function stepAudioWebuiInput(current: PluginConfiguration, binding: HostBinding | UnconfiguredHostBinding,
  body: unknown): PluginConfigurationInput {
  if (!record(body) || Object.keys(body).some(key => !['revision', 'selection', 'values', 'apiKey'].includes(key))
    || !record(body.values)) throw fail();
  if (body.revision !== current.revision || body.selection !== binding.revision) throw fail('stale-configuration');
  if (!webuiWritable(binding)) throw fail('read-only');
  const values = { ...current.values };
  for (const [key, value] of Object.entries(body.values)) {
    if (!editable.some(field => field === key) || typeof value !== 'string') throw fail();
    values[key] = value;
  }
  if (body.apiKey !== undefined && (typeof body.apiKey !== 'string' || !body.apiKey.trim())) throw fail();
  const input = { ref: current.ref, revision: current.revision, values,
    secrets: { api_key: body.apiKey === undefined ? { action: 'keep' as const }
      : { action: 'replace' as const, value: body.apiKey.trim() } } };
  checkStepAudioConnection(current, input);
  return input;
}

export function checkStepAudioConnection(current: PluginConfiguration, input: PluginConfigurationInput) {
  if (!record(input.values) || !record(input.secrets)) throw fail();
  if (input.revision !== current.revision) throw fail('stale-configuration');
  const endpoint = (values: typeof current.values) => {
    const mode = String(values.mode || 'stepplan').trim().toLowerCase();
    if (mode !== 'openapi' && mode !== 'stepplan') throw fail();
    const fallback = mode === 'openapi' ? 'https://api.stepfun.com/v1' : 'https://api.stepfun.com/step_plan/v1';
    const raw = String(values.base_url ?? '').trim();
    if (raw && (!/^https?:\/\//u.test(raw) || /[\s\\]/u.test(raw))) throw fail();
    let url;
    try { url = new URL(raw || fallback); } catch { throw fail(); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw fail();
    return `${mode}:${url.href.replace(/\/+$/u, '')}`;
  };
  const dest = endpoint(input.values);
  let previous;
  try { previous = endpoint(current.values); } catch { /* An invalid old destination cannot retain a credential. */ }
  if (current.hasSecret.api_key && dest !== previous && input.secrets.api_key?.action !== 'replace')
    throw fail('webui-key-required');
  if (!['', 'mp3', 'wav', 'flac', 'opus', 'pcm'].includes(String(input.values.response_format ?? '').trim().toLowerCase()))
    throw fail();
}

export function stepAudioConnectionChanged(current: PluginConfiguration, input: PluginConfigurationInput) {
  return ['mode', 'base_url', 'model', 'output_dir'].some(key => (current.values[key] ?? '') !== (input.values[key] ?? ''))
    || input.secrets.api_key?.action !== 'keep';
}

export function keepsStepAudioSelection(binding: HostBinding | UnconfiguredHostBinding, save: PluginHostSettingsInput,
  selectedAccount: string | undefined) {
  if (!activeStepAudioConfiguration(binding) || binding.mode !== save.mode
    || (save.accountTicket !== undefined && (!selectedAccount || selectedAccount !== binding.account?.id))) return false;
  return binding.declaration.capabilities.every(id => binding.models[id] === save.models?.[id])
    && Object.keys(save.models ?? {}).every(id => Object.hasOwn(binding.models, id))
    && [...(binding.independentCapabilities ?? [])].sort().join(',') === [...(save.independentCapabilities ?? [])].sort().join(',');
}
