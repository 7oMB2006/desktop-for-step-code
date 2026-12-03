import { createHash, randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { normalizedWorkspaceKey } from '../src/workspace-key';
import { plainFile } from './plugin-files.mjs';

type RegistrationGeneration = string | null;
export type HookWorkspaceGenerations = ReadonlyMap<string, RegistrationGeneration>;
export interface HookWorkspaceGenerationChange {
  alias?: { from: string; to: string };
  relocate?: string;
}

export function restoreHookWorkspaceGenerations(raw: unknown, workspaces: readonly string[],
  platform: string = process.platform): HookWorkspaceGenerations {
  const saved = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
  return new Map(workspaces.map(path => {
    const key = normalizedWorkspaceKey(path, platform);
    const value = saved && Object.hasOwn(saved, key) ? saved[key] : undefined;
    // An unset field is a profile predating registration identities. Once
    // written, a missing or invalid entry must not fall back to its old ref.
    const generation = raw === undefined || value === null ? null
      : typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value)
        ? value : randomUUID();
    return [key, generation];
  }));
}

export function nextHookWorkspaceGenerations(current: HookWorkspaceGenerations, workspaces: readonly string[],
  options?: HookWorkspaceGenerationChange, platform: string = process.platform): HookWorkspaceGenerations {
  const keyOf = (path: string) => normalizedWorkspaceKey(path, platform);
  const aliasTarget = options?.alias && keyOf(options.alias.to);
  const aliasGeneration = options?.alias && current.get(keyOf(options.alias.from));
  const relocating = options?.relocate === undefined ? undefined : keyOf(options.relocate);
  return new Map(workspaces.map(path => {
    const key = keyOf(path);
    const previous = current.get(key);
    const generation = previous === undefined && key === aliasTarget ? aliasGeneration : previous;
    return [key, key === relocating || generation === undefined ? randomUUID() : generation];
  }));
}

interface PhysicalProject {
  physical: string;
  canonical: string;
}

interface ProjectIdentity extends PhysicalProject {
  ref: string;
  registered: string;
  generation: RegistrationGeneration;
}

// Workspace ownership comes from the host's registered roots, not renderer input or cwd alone.
export class HookProjects {
  private seen = new Map<string, ProjectIdentity>();

  constructor(private options: {
    registered: () => readonly string[];
    directory?: (registered: string) => string;
    generation: (registered: string) => RegistrationGeneration | undefined;
    name: (registered: string) => string | undefined;
    trusted: (canonical: string) => Promise<boolean>;
  }) {}

  private key(path: string) { return normalizedWorkspaceKey(path, process.platform); }
  private directory(registered: string) { return this.options.directory?.(registered) ?? registered; }

  private async physical(path: string): Promise<PhysicalProject | undefined> {
    try {
      const canonical = await realpath(path);
      const info = await stat(canonical, { bigint: true });
      if (!info.isDirectory() || info.ino === 0n) return;
      const physical = createHash('sha256').update(JSON.stringify([
        'dfsc-hook-project-v1', this.key(canonical), String(info.dev), String(info.ino), String(info.birthtimeNs),
      ])).digest('hex');
      return { physical, canonical };
    } catch { return; }
  }

  private isRegistered(registered: string, generation: RegistrationGeneration) {
    return this.options.registered().includes(registered) && this.options.generation(registered) === generation;
  }

  private async identity(registered: string): Promise<ProjectIdentity | undefined> {
    const generation = this.options.generation(registered);
    if (generation === undefined) return;
    const path = this.directory(registered);
    const item = await this.physical(path);
    if (!item || !this.isRegistered(registered, generation) || this.directory(registered) !== path) return;
    const ref = generation === null ? item.physical : createHash('sha256').update(JSON.stringify([
      'dfsc-hook-registration-v1', item.physical, generation,
    ])).digest('hex');
    return { ...item, ref, registered, generation };
  }

  private async all() {
    const paths = this.options.registered();
    const identities = await Promise.all(paths.map(path => this.identity(path)));
    const current = new Map<string, ProjectIdentity>();
    for (const item of identities) {
      if (item && this.isRegistered(item.registered, item.generation) && !current.has(item.ref)) current.set(item.ref, item);
    }
    this.seen = current;
    return current;
  }

  private async current(ref: string): Promise<ProjectIdentity | undefined> {
    const previous = this.seen.get(ref);
    if (previous && this.isRegistered(previous.registered, previous.generation)) {
      const item = await this.identity(previous.registered);
      if (item?.ref === ref && this.isRegistered(item.registered, item.generation)) return item;
    }
    return (await this.all()).get(ref);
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

  async authorizedRoot(ref: string) {
    const item = await this.current(ref);
    if (item && await this.trust(item) && await this.current(ref)) return item.canonical;
  }

  async workspace(path: string) {
    const exact = this.options.registered().find(registered => this.key(this.directory(registered)) === this.key(path));
    if (exact !== undefined) {
      const item = await this.identity(exact);
      if (!item || !this.isRegistered(item.registered, item.generation)) return;
      this.seen.set(item.ref, item);
      return item.ref;
    }
    const physical = await this.physical(path);
    if (!physical) return;
    return [...(await this.all()).values()].find(item => item.physical === physical.physical
      && this.isRegistered(item.registered, item.generation))?.ref;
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
