import type { Invocation } from '../../examples/plugins/host-client/protocol.mjs';
import { HostClientError } from '../../examples/plugins/host-client/protocol.mjs';
import { modelServicesSettings, resolveTextResource } from './model-services';
import { requestText, type TextFetch } from './model-text-gateway';
import { digest } from './plugin-files.mjs';
import { TEXT_POOLS, sharedModel, type PluginTextOption } from '../src/model-services';

type Auth = Record<string, unknown>;
export function textChoices(auth: Auth) {
  const { resources, policy } = modelServicesSettings(auth);
  const fixed = resources.filter(r => sharedModel(policy.share, r.source, r.model) && r.model.length <= 160).map(r => {
    const target = { accountId: r.source, model: r.model, channel: r.billing, region: r.destination };
    return { selector: `dfsc-${r.ref}`, label: `${r.providerName} · ${r.model} · ${r.destination}`,
      target, ref: r.ref, maxTokens: r.maxTokens, selection: 'fixed' as const, pool: undefined };
  });
  // Pools constrain bindings, never expand the shared text resource catalog.
  const shared = new Map(fixed.map(c => [c.ref, c]));
  const pooled = TEXT_POOLS.flatMap(pool => {
    const group = policy[`${pool}Pool`];
    const members = group.members.flatMap(ref => {
      const choice = shared.get(ref);
      return choice ? [{ ...choice, pool, selection: 'member' as const, selector: `dfsc-${pool}-${ref}` }] : [];
    });
    const current = members.find(c => c.ref === group.default);
    return current ? [{ ...current, selection: 'default' as const, selector: `dfsc-${pool}` }, ...members] : members;
  });
  return [...fixed, ...pooled];
}
export type TextChoice = ReturnType<typeof textChoices>[number];
export function textOutputLimit(choice: TextChoice, requested?: number) {
  return Math.min(requested ?? 2048, choice.maxTokens ?? Infinity);
}
export function publicTextOption({ selector, target, pool, selection }: TextChoice): PluginTextOption {
  return { selector, model: target.model, pool, selection };
}

export function textBindingChanges(before: Auth, after: Auth) {
  const previous = textChoices(before);
  const next = new Map(textChoices(after).map(c => [c.selector, c.ref]));
  const lost = new Set(previous.filter(c => next.get(c.selector) !== c.ref).map(c => c.selector));
  return { lost, changed: lost.size > 0 || next.size !== previous.length };
}
export function serviceBinding(selector: string) {
  return { id: digest(selector), channel: 'service' as const, region: 'provider' as const };
}
export async function invokeText(auth: Auth, selected: TextChoice, invocation: Invocation,
  fetch: TextFetch, signal: AbortSignal) {
  signal.throwIfAborted();
  if (invocation.capability !== 'model.text') throw new HostClientError('INVALID_REQUEST');
  const choice = textChoices(auth).find(r => r.selector === selected.selector && r.ref === selected.ref);
  const route = choice && resolveTextResource(auth, choice.ref, textOutputLimit(selected, invocation.input.maxTokens));
  if (!route) throw new HostClientError('STALE_CONTEXT');
  const result = await requestText(route, '', '', fetch, signal, invocation.input);
  if (!('text' in result)) throw new HostClientError('PROVIDER_FAILED');
  signal.throwIfAborted();
  return { type: 'text' as const, text: result.text };
}
