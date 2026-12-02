import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { normalizedWorkspaceKey } from '../src/workspace-key';
import { plainFile } from './plugin-files.mjs';

interface ProjectIdentity {
  ref: string;
  canonical: string;
  registered: string;
}

// Workspace ownership comes from the host's registered roots, not renderer input or cwd alone.
export class HookProjects {
  private seen = new Map<string, ProjectIdentity>();

  constructor(private options: {
    registered: () => readonly string[];
    name: (registered: string) => string | undefined;
    trusted: (canonical: string) => Promise<boolean>;
  }) {}

  private key(path: string) { return normalizedWorkspaceKey(path, process.platform); }

  private async identity(registered: string): Promise<ProjectIdentity | undefined> {
    try {
      const canonical = await realpath(registered);
      const info = await stat(canonical, { bigint: true });
      if (!info.isDirectory() || info.ino === 0n) return;
      const ref = createHash('sha256').update(JSON.stringify([
        'dfsc-hook-project-v1', this.key(canonical), String(info.dev), String(info.ino), String(info.birthtimeNs),
      ])).digest('hex');
      return { ref, canonical, registered };
    } catch { return; }
  }

  private async all() {
    const paths = this.options.registered();
    const identities = await Promise.all(paths.map(path => this.identity(path)));
    const registered = new Set(this.options.registered());
    const current = new Map<string, ProjectIdentity>();
    for (const item of identities) {
      if (item && registered.has(item.registered) && !current.has(item.ref)) current.set(item.ref, item);
    }
    this.seen = current;
    return current;
  }

  private async current(ref: string): Promise<ProjectIdentity | undefined> {
    const previous = this.seen.get(ref) ?? (await this.all()).get(ref);
    if (!previous || !this.options.registered().includes(previous.registered)) return;
    const item = await this.identity(previous.registered);
    if (item?.ref === ref && this.options.registered().includes(previous.registered)) return item;
  }

  private async trust(item: ProjectIdentity) {
    try { return await this.options.trusted(item.canonical); }
    catch { return false; }
  }

  async list() {
    const current = await this.all();
    const entries = [...current.values()].map(item => ({ item,
      name: (this.options.name(item.registered) || basename(item.canonical) || 'Project').slice(0, 160),
    }));
    return Promise.all(entries.map(async ({ item, name }) => ({
      ref: item.ref,
      label: entries.some(other => other.item !== item && other.name === name) ? `${name} (${item.ref.slice(0, 8)})` : name,
      trusted: await this.trust(item),
    })));
  }

  async trusted(ref: string) {
    const item = await this.current(ref);
    return Boolean(item && await this.trust(item) && await this.current(ref));
  }

  async workspace(path: string) {
    const exact = this.options.registered().find(registered => this.key(registered) === this.key(path));
    const item = exact ? await this.identity(exact) : await this.identity(path);
    if (!item) return;
    if (exact && this.options.registered().includes(exact)) {
      this.seen.set(item.ref, item);
      return item.ref;
    }
    if ((await this.all()).has(item.ref)) return item.ref;
  }

  async proposal(ref: string): Promise<unknown> {
    const item = await this.current(ref);
    if (!item || !await this.trust(item)) throw new Error('hooks:untrusted-project');
    try {
      const bytes = await plainFile(item.canonical, '.dfsc/hooks.json');
      if (!await this.trusted(ref)) throw new Error('Project changed');
      return JSON.parse(bytes.toString('utf8'));
    } catch { throw new Error('hooks:project-file-unavailable'); }
  }
}
