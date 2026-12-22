import type { CapabilityCatalog, CapabilityPluginIcon } from './capabilities';

export const rightRailBuiltins = [
  'summary', 'context', 'btw', 'review', 'git', 'collaboration', 'terminal', 'browser', 'file', 'subagent', 'turns',
] as const;
export type RightRailBuiltin = typeof rightRailBuiltins[number];
const builtinIds: ReadonlySet<string> = new Set(rightRailBuiltins);
const pluginKey = /^plugin:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}:[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const webuiKey = /^plugin-webui:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const orderLimit = 4096;
const isPlugin = (id: string) => id.length <= 108 && (pluginKey.test(id) || webuiKey.test(id));
const isBuiltin = (id: unknown): id is RightRailBuiltin => typeof id === 'string' && builtinIds.has(id);
const isItem = (id: unknown): id is string => typeof id === 'string' && (isBuiltin(id) || isPlugin(id));
const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export interface RightRailLayout {
  order: string[];
  hidden: RightRailBuiltin[];
}

export const workerRailItem = (id: string) => isBuiltin(id) && id !== 'git' && id !== 'collaboration';

export function resetBuiltins(layout: RightRailLayout): RightRailLayout {
  const tools = rightRailBuiltins.filter(workerRailItem);
  let index = 0;
  return { order: layout.order.map(id => workerRailItem(id) ? tools[index++] : id),
    hidden: layout.hidden.filter(id => !workerRailItem(id)) };
}

export const rightRailPluginKey = (installationId: string, entryId: string, managed?: boolean) =>
  managed ? `plugin-webui:${installationId}` : `plugin:${installationId}:${entryId}`;

export interface RightRailPluginEntry {
  id: string;
  ref: string;
  entry: string;
  title: string;
  pluginName: string;
  icon?: CapabilityPluginIcon;
  managed?: true;
}

export function rightRailPluginEntries(catalog: CapabilityCatalog, managed = false): RightRailPluginEntry[] {
  const entries = new Map<string, RightRailPluginEntry>();
  for (const plugin of catalog.plugins) {
    const pkg = plugin.package;
    if (pkg?.provenance !== 'recorded' || !pkg.installationId) continue;
    if (managed && pkg.webui) {
      const id = rightRailPluginKey(pkg.installationId, 'webui', true);
      if (isPlugin(id)) entries.set(id, { id, ref: pkg.ref, entry: 'webui', title: plugin.name, pluginName: plugin.name,
        managed: true, ...(plugin.icon && { icon: plugin.icon }) });
    }
    for (const entry of pkg.frontends ?? []) {
      if (!entry.surfaces.includes('sidebar')) continue;
      const id = rightRailPluginKey(pkg.installationId, entry.id);
      if (!isPlugin(id)) continue;
      entries.set(id, {
        id, ref: pkg.ref, entry: entry.id, title: entry.title, pluginName: plugin.name,
        ...(plugin.icon && { icon: plugin.icon }),
      });
    }
  }
  return [...entries.values()];
}

export function normalizeRightRailLayout(value?: unknown): RightRailLayout {
  const order = isObject(value) && Array.isArray(value.order) ? value.order.slice(0, orderLimit).filter(isItem) : [];
  const hidden = isObject(value) && Array.isArray(value.hidden) ? value.hidden.slice(0, rightRailBuiltins.length).filter(isBuiltin) : [];
  const items = new Set(order);
  const missing = rightRailBuiltins.filter(id => !items.has(id));
  let pluginSlots = orderLimit - rightRailBuiltins.length;
  const normalized = [...[...items].filter(id => isBuiltin(id) || pluginSlots-- > 0), ...missing];
  if (items.has('review') && !items.has('git')) {
    normalized.splice(normalized.indexOf('git'), 1);
    normalized.splice(normalized.indexOf('review') + 1, 0, 'git');
  }
  if (!items.has('collaboration')) {
    normalized.splice(normalized.indexOf('collaboration'), 1);
    normalized.splice(normalized.indexOf('git') + 1, 0, 'collaboration');
  }
  return { order: normalized, hidden: [...new Set(hidden)] };
}

export function validateRightRailLayout(value: unknown): RightRailLayout {
  if (!isObject(value) || Object.keys(value).some(key => key !== 'order' && key !== 'hidden')
    || !Array.isArray(value.order) || value.order.length > orderLimit
    || !Array.isArray(value.hidden) || value.hidden.length > rightRailBuiltins.length
    || !Array.from(value.order).every(isItem) || !Array.from(value.hidden).every(isBuiltin))
    throw new Error('Invalid right rail layout');
  return normalizeRightRailLayout(value);
}

export function toggleRightRailItem(layout: RightRailLayout, id: string): RightRailLayout {
  if (isBuiltin(id)) return {
    order: layout.order,
    hidden: layout.hidden.includes(id) ? layout.hidden.filter(item => item !== id) : [...layout.hidden, id],
  };
  if (!isPlugin(id)) return layout;
  return { ...layout, order: layout.order.includes(id) ? layout.order.filter(item => item !== id) : [...layout.order, id] };
}

export function visibleRightRailItems(layout: RightRailLayout, plugins: ReadonlyMap<string, RightRailPluginEntry>) {
  const hidden = new Set<string>(layout.hidden);
  return layout.order.filter(id => !hidden.has(id) && (isBuiltin(id) || plugins.has(id)));
}

export function moveRightRailItem(layout: RightRailLayout, id: string, visible: readonly string[],
  target: string, after: boolean): RightRailLayout {
  if (id === target) return layout;
  const visibleIds = new Set(visible);
  const hidden = new Set<string>(layout.hidden);
  const isVisible = (item: string) => visibleIds.has(item) && !hidden.has(item);
  const items = layout.order.filter(isVisible);
  const from = items.indexOf(id), to = items.indexOf(target);
  if (from < 0 || to < 0) return layout;
  const destination = to + (after ? 1 : 0) - (from < to ? 1 : 0);
  if (destination === from) return layout;
  items.splice(from, 1);
  items.splice(destination, 0, id);
  let slot = 0;
  return { ...layout, order: layout.order.map(item => isVisible(item) ? items[slot++] : item) };
}
