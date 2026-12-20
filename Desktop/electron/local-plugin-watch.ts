import { watch, type FSWatcher } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { optionalFile } from './plugin-files.mjs';
import type { CapabilityMarketplace } from '../src/capabilities';

export async function localPluginDirectory(root: string) {
  const fallback = join(dirname(root), 'local-plugins');
  const bytes = await optionalFile(root, 'desktop-plugins/sources.json', 256 * 1024);
  const record = bytes && JSON.parse(bytes.toString('utf8')).sources.find((item: { name: string }) => item.name === 'local-plugins');
  if (record?.local?.type !== 'default') return fallback;
  const path = record.local.path;
  if (typeof path !== 'string' || !isAbsolute(path) || path !== resolve(path) || path === dirname(path)
    || /^[/\\]{2}/u.test(path)) throw new Error('capability:invalid-path');
  return path;
}

export class LocalPluginWatch {
  private active = new Map<string, { path: string; watcher: FSWatcher; timer?: NodeJS.Timeout }>();
  private revision = 0;
  constructor(private root: string, private notify: (name: string, failed: boolean, current: () => boolean) => void) {}

  private close(name: string) {
    const entry = this.active.get(name);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.watcher.close();
    this.active.delete(name);
  }

  async reconcile(markets?: CapabilityMarketplace[]) {
    const revision = ++this.revision;
    let records: { name: string; local?: { path: string; watch: boolean } }[] = [];
    try {
      const bytes = await optionalFile(this.root, 'desktop-plugins/sources.json', 256 * 1024);
      const sources = bytes && JSON.parse(bytes.toString('utf8')).sources;
      if (Array.isArray(sources) && sources.length <= 128) records = sources.filter(item =>
        typeof item?.name === 'string' && item.local?.watch === true && typeof item.local.path === 'string');
    } catch { /* A damaged registry must not prevent opening the app. */ }
    if (revision !== this.revision) return;
    const names = new Set(records.filter(({ name }) => !markets || markets.some(item =>
      item.name === name && item.localType && item.watching)).map(item => item.name));
    for (const key of this.active.keys()) if (!names.has(key)) this.close(key);
    if (!names.size) return;
    for (const { name, local } of records) {
      if (revision !== this.revision) return;
      if (!names.has(name) || !local?.watch || this.active.get(name)?.path === local.path) continue;
      this.close(name);
      try {
        if (!isAbsolute(local.path) || relative(await realpath(local.path), local.path)) throw new Error();
        if (revision !== this.revision) return;
        const watcher = watch(local.path, { recursive: true, persistent: false });
        this.active.set(name, { path: local.path, watcher });
        watcher.on('change', (_, file) => {
          const entry = this.active.get(name);
          if (entry?.watcher !== watcher || file?.toString().split(/[\\/]/u).includes('.git')) return;
          clearTimeout(entry.timer);
          // Invalidate even a dispatched refresh while it waits for another plugin operation.
          const timer = entry.timer = setTimeout(() => this.notify(name, false,
            () => this.active.get(name) === entry && entry.timer === timer), 650);
        });
        watcher.on('error', () => {
          if (this.active.get(name)?.watcher !== watcher) return;
          this.close(name);
          this.notify(name, true, () => !this.active.has(name));
        });
      } catch { if (revision === this.revision) this.notify(name, true, () => !this.active.has(name)); }
    }
  }
}
