import type { PluginPackage, PluginHostCapability } from '../src/capabilities';
import type { PluginPermissionRequest, PluginPermissionSnapshot } from '../src/plugin-permissions';
import { stepHostModels, stepHostUnavailable } from '../src/step-host-catalog';
import type { HostBinding } from './plugin-host-contract.mjs';
import type { TextChoice } from './plugin-text-resources';
import { digest } from './plugin-files.mjs';
import { localScope, permissionId, type PermissionScope, type PluginPermissions } from './plugin-permissions';
import { localFrontendPermission } from '../src/plugin-frontend-capabilities.mjs';

type Owner = Pick<PermissionScope, 'pluginId' | 'instance' | 'fingerprint'>;
export async function permissionPanel(input: PluginPermissionRequest, owner: Owner, pkg: PluginPackage,
  binding: HostBinding | undefined, policies: PluginPermissions, options: {
    account?: import('../src/step-host-catalog').StepHostRoute & { id: string };
    workspace: string; agentWorkspace?: string; shared: boolean; textChoices?: TextChoice[];
    current(): boolean; clear(): Promise<void>; clearBackground(): Promise<void>; invalidate(): void;
    clearFiles?(area: 'data' | 'cache'): Promise<void>;
  }): Promise<PluginPermissionSnapshot> {
  const { account, workspace, agentWorkspace, shared, current } = options;
  const targets = new Map<string, PermissionScope>();
  const entries = [...(pkg.frontends ?? []).map(({ id, host }) => ({ id: `static:${id}`, host })),
    { id: 'managed:webui', host: pkg.webui?.host }];
  const add = (scope: PermissionScope) => targets.set(permissionId(scope), scope);
  for (const { id, host } of pkg.frontends ?? []) for (const capability of host?.permissions ?? [])
    if (localFrontendPermission(capability)) add(localScope(owner, `static:${id}`, capability));
  for (const { selector, target } of options.textChoices ?? []) {
    const base = { ...owner, ...target, capability: 'model.text' };
    for (const { id: entry, host } of entries) {
      if (!host?.permissions.includes('model.text')) continue;
      add({ ...base, caller: 'frontend', entry, workspace });
      if (host.permissions.includes('agent.frontend')) add({ ...base, caller: 'agent', entry, workspace });
    }
    if (agentWorkspace && binding?.configurationCurrent && binding.account?.channel === 'service'
      && binding.models['model.text'] === selector && (binding.mode === 'follow' || binding.mode === 'routed'))
      for (const caller of ['agent', 'background'] as const)
        add({ ...base, caller, entry: `mcp:${binding.consumer}`, workspace: agentWorkspace });
  }
  if (account) {
    const base = { ...owner, accountId: account.id, region: account.region, channel: account.channel };
    for (const { id: entry, host } of entries) {
      if (!host) continue;
      for (const capability of host.permissions) {
        if (!capability.startsWith('account.') && !capability.startsWith('model.')) continue;
        const modelId = capability as PluginHostCapability;
        const models = capability.startsWith('account.') ? [''] :
          stepHostModels(modelId, account).filter(model => !stepHostUnavailable(modelId, account, model));
        for (const model of models) {
          add({ ...base, caller: 'frontend', entry, workspace, capability, model });
          if (host.permissions.includes('agent.frontend'))
            add({ ...base, caller: 'agent', entry, workspace, capability, model });
        }
      }
    }
    if (agentWorkspace && binding?.configurationCurrent && binding.account?.id === account.id
      && (binding.mode === 'follow' || binding.mode === 'routed')) {
      for (const [capability, model] of Object.entries(binding.models)) {
        if (!model || stepHostUnavailable(capability as PluginHostCapability, account, model, owner.pluginId)) continue;
        for (const caller of ['agent', 'background'] as const)
          add({ ...base, caller, entry: `mcp:${binding.consumer}`, workspace: agentWorkspace, capability, model });
      }
    }
  }
  const snapshot = () => {
    const rows = Array.from(targets, ([id, target]) => {
      const service = options.textChoices?.find(c => c.target.accountId === target.accountId && c.target.model === target.model);
      const available = localFrontendPermission(target.capability) || !!service || shared;
      return { id, entry: target.entry, caller: target.caller, shared: available,
        capability: target.capability, model: target.model, destination: service?.label,
        decision: available ? policies.savedDecision(target) : undefined };
    });
    const usage = policies.usage(owner);
    const revision = digest(JSON.stringify([owner, workspace, binding?.revision, account, rows, shared, usage.limits]));
    return { rows, usage, revision, shared, channel: account?.channel, region: account?.region,
      storage: entries.some(entry => entry.host?.storage?.length),
      backgroundAdjustments: pkg.webui?.host?.permissions.includes('appearance.background.apply') === true };
  };
  if (!current()) throw new Error('capability:stale');
  const initial = snapshot();
  if (input.action === 'read') return initial;
  const valid = () => current() && snapshot().revision === input.revision;
  if (!valid()) throw new Error('capability:stale-configuration');
  switch (input.action) {
    case 'change': {
      const target = targets.get(input.id);
      if (!target || !initial.rows.find(row => row.id === input.id)?.shared || !input.decision)
        throw new Error('capability:invalid-input');
      await policies.change(target, input.decision === 'reset' ? undefined : input.decision, valid);
      if ((target.capability.startsWith('account.') || localFrontendPermission(target.capability))
        && !['allow', 'session'].includes(input.decision)) options.invalidate();
      break;
    }
    case 'budget': await policies.setLimits(owner, input.limits, valid); break;
    case 'clear':
      if (!initial.storage && !pkg.webui?.storage && !initial.backgroundAdjustments) throw new Error('capability:invalid-input');
      if (initial.storage || pkg.webui?.storage) { options.invalidate(); await options.clear(); }
      if (initial.backgroundAdjustments) await options.clearBackground();
      break;
    case 'clear-data':
    case 'clear-cache':
      if (!pkg.webui?.storage || !options.clearFiles) throw new Error('capability:invalid-input');
      await options.clearFiles(input.action === 'clear-data' ? 'data' : 'cache');
      break;
    case 'revoke': options.invalidate(); await policies.revoke(owner.pluginId); break;
    default: throw new Error('capability:invalid-input');
  }
  if (!current()) throw new Error('capability:settings-committed-unverified');
  return snapshot();
}
