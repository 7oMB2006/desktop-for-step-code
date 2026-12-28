import type { CapabilityCatalog, CapabilityPlugin, PluginDesktop } from './capabilities';

export interface PluginDesktopEntry {
  id: string;
  plugin: CapabilityPlugin;
  desktop: PluginDesktop;
  frontend?: { entry: string; surface: 'window' | 'floating' };
}

export function getPluginDesktopEntries(catalog: CapabilityCatalog, platform?: string): PluginDesktopEntry[] {
  const seen = new Set<string>();
  return catalog.plugins.flatMap(plugin => {
    const desktop = plugin.package?.desktop;
    if (!plugin.id || seen.has(plugin.id) || plugin.package?.provenance !== 'recorded') return [];
    seen.add(plugin.id);
    const entries: PluginDesktopEntry[] = desktop?.pages.length ? [{ id: plugin.id, plugin, desktop }] : [];
    for (const entry of plugin.package.frontends ?? []) {
      const surface = platform === 'win32' && entry.floating && entry.surfaces.includes('floating') ? 'floating'
        : platform && entry.surfaces.includes('window') ? 'window' : undefined;
      if (!surface) continue;
      entries.push({ id: `${plugin.id}:${entry.id}`, plugin, frontend: { entry: entry.id, surface },
        desktop: { title: `${plugin.name} · ${entry.title}`, surface: 'window', pages: [], icon: desktop?.icon } });
    }
    return entries;
  });
}

export function pluginDesktopDefaultPage(desktop: PluginDesktop) {
  return desktop.pages.find(page => page.id === desktop.defaultPage) ?? desktop.pages[0];
}

export function pluginActionLayout(entries: PluginDesktopEntry[], narrow: boolean, maxVisible = 3) {
  const limit = narrow ? 1 : Math.max(1, Math.min(3, Number.isFinite(maxVisible) ? Math.floor(maxVisible) : 3));
  return { visible: entries.slice(0, limit), overflow: entries.slice(limit) };
}

export function pluginDesktopIconUrl(value: string | undefined) {
  return value && /^data:image\/(?:png|jpeg|webp|x-icon);base64,[A-Za-z0-9+/]+=*$/u.test(value) ? value : undefined;
}
