import type { PluginHostSettings, PluginHostSettingsInput } from '../src/capabilities';
import { stepHostModels, stepHostUnavailable } from '../src/step-host-catalog';
import { digest, object } from './plugin-files.mjs';
import { parseHostModels, parseHostIndependent } from './plugin-host-contract.mjs';

export function bindingProjection(state: PluginHostSettings, pluginId?: string) {
  const { mode, models, routing, configurationCurrent, independentCapabilities, runtime, account, source } = state;
  return {
    revision: digest(JSON.stringify([state.revision, state.independent?.revision, account?.ticket, state.textChoices])),
    mode, routing, configurationCurrent, source, accountMatches: state.accountMatches,
    account: account && { channel: account.channel, region: account.region },
    independentConfigured: !!state.independent?.configured, independentTools: !!state.independentTools,
    status: runtime.status, capabilities: state.capabilities.map(id => {
      const active = runtime.capabilities?.find(row => row.id === id);
      const local = mode === 'independent' || mode === 'routed' && independentCapabilities?.includes(id);
      const selected = (mode === 'account' || mode === 'routed') && models[id];
      return { id, source: local ? 'independent' : selected ? 'host' : 'off', model: selected || undefined,
        ...(id === 'model.text' && state.textChoices && {
          textChoices: state.textChoices.map(({ selector, model, pool, selection }) => ({ selector, model, pool, selection })),
        }),
        independent: !!state.supportedIndependentCapabilities?.includes(id),
        candidates: [...(account ? stepHostModels(id, account, pluginId).filter(model => !stepHostUnavailable(id, account, model, pluginId)) : []),
          ...(id === 'model.text' ? state.textChoices?.map(c => c.selector) ?? [] : [])],
        authorization: active?.authorization, available: active?.available,
        effective: runtime.status === 'connected' && (local ? mode === 'independent' || !!runtime.independentCapabilities?.includes(id)
          : !!selected && (selected.startsWith('dfsc-') ? active?.channel === 'service' && state.accountMatches
            && state.textChoices?.some(c => c.selector === selected && c.model === active.model) === true
            : active?.model === selected) && !!active?.available) };
    }),
  };
}

// The page can propose source assignments, never fields, credentials, refs or account tickets.
export function bindingProposal(state: PluginHostSettings, input: unknown): PluginHostSettingsInput {
  if (!object(input) || Object.keys(input).some(k => !['revision', 'mode', 'models', 'independentCapabilities'].includes(k))
    || !['account', 'independent', 'paused', 'routed'].includes(String(input.mode)))
    throw new Error('capability:invalid-input');
  if (input.revision !== bindingProjection(state).revision) throw new Error('capability:stale-configuration');
  const mode = input.mode as PluginHostSettingsInput['mode'];
  const proposal: PluginHostSettingsInput = { mode, revision: state.revision, ref: state.ref };
  if (mode === 'account' || mode === 'routed') {
    proposal.models = parseHostModels(input.models, state.capabilities);
    if (state.textChoices?.some(c => c.selector === proposal.models?.['model.text'])) {
      if (Object.keys(proposal.models).length !== 1) throw new Error('capability:invalid-input');
    } else if (proposal.models['model.text']?.startsWith('dfsc-')) {
      throw new Error('capability:host-unavailable');
    } else if (mode === 'account' || Object.keys(proposal.models).length) {
      if (!state.account) throw new Error('capability:host-unavailable');
      proposal.accountTicket = state.account.ticket;
    }
  } else if ('models' in input) throw new Error('capability:invalid-input');
  if (mode === 'routed') {
    proposal.independentCapabilities = parseHostIndependent(input.independentCapabilities,
      state.supportedIndependentCapabilities ?? [], proposal.models!, state.independentTools);
  } else if ('independentCapabilities' in input) throw new Error('capability:invalid-input');
  if (mode === 'routed' || mode === 'independent') {
    const saved = state.independent;
    if (!saved?.configured) throw new Error('capability:host-unavailable');
    proposal.configuration = { ref: state.ref, revision: saved.revision, values: { ...saved.values },
      secrets: Object.fromEntries(saved.schema.groups.flatMap(group => group.fields)
        .filter(field => field.type === 'secret').map(field => [field.id, { action: 'keep' as const }])) };
  }
  return proposal;
}
