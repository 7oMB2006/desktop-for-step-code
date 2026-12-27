import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { MemoryScope } from '../src/project-memory';
import { normalizedWorkspaceKey } from '../src/workspace-key';
import { pluginHostAccount } from './plugin-host-account';
import type { SessionRuntime } from './session-runtimes';

const key = (path: string) => normalizedWorkspaceKey(path, process.platform);
const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export const memoryOwner = (binding: string) => digest('dfsc-memory-owner-v1', binding);
export const memoryProfile = (owner: string): MemoryScope =>
  ({ ref: digest('dfsc-memory-profile-v2', owner), label: '', directory: '' });

// A sign-in rotates the plugin-host capability, not the user's local library.
// Without a verified numeric account ID, only the same credential can reopen it.
export function appliedMemoryOwner(auth: Record<string, unknown>) {
  if (!auth.step) return memoryOwner('local');
  const active = pluginHostAccount(auth);
  if (!active) return;
  const { region, channel, key } = active.account;
  const { uid } = auth.step as { uid?: unknown };
  const identity = typeof uid === 'string' && /^\d{1,64}$/u.test(uid) ? `uid:${uid}` : `credential:${key}`;
  return memoryOwner(JSON.stringify(['step', region, channel, identity]));
}

interface Project {
  registered: string;
  primary: string;
  generation: string | null;
  name?: string;
}
interface Host {
  projects(): string[];
  project(registered: string): Project | undefined;
  current(worker: SessionRuntime): boolean;
  registered(worker: SessionRuntime): string | undefined;
  independent?(worker: SessionRuntime): boolean;
  checkout(worker: SessionRuntime): Promise<{ project: string; path: string } | undefined>;
}

async function physical(path: string) {
  const directory = await realpath(path);
  const info = await stat(directory, { bigint: true });
  if (!info.isDirectory() || !info.ino || key(directory) !== key(path)) throw new Error('memory:changed');
  return { directory, id: digest(key(directory), String(info.dev), String(info.ino), String(info.birthtimeNs)) };
}

// Durable decisions follow the registered project. The physical checkout is
// still a per-launch constraint, never inferred from a name, remote or branch.
export class MemoryScopes {
  private launches = new WeakMap<SessionRuntime['rpc'], Promise<string | undefined>>();
  private registrations = new WeakMap<MemoryScope, Project>();
  constructor(private host: Host) {}

  async bind(worker: SessionRuntime) {
    const { cwd, rpc } = worker;
    const bound = Promise.race([
      physical(cwd).then(work => worker.rpc === rpc && worker.cwd === cwd ? work.id : undefined).catch(() => undefined),
      delay(400, undefined, { ref: false }),
    ]);
    this.launches.set(rpc, bound);
    await bound;
  }

  private async resolve(owner: string, project: Project, checkout?: string, launch?: string): Promise<MemoryScope | undefined> {
    const root = await physical(project.primary);
    const work = checkout ? await physical(checkout) : root;
    if (launch && work.id !== launch) return;
    const current = this.host.project(project.registered);
    if (!current || current.primary !== project.primary || current.generation !== project.generation) return;
    const ref = digest('dfsc-memory-project-v2', owner, key(project.registered), project.generation ?? '', root.id);
    const name = (current.name || basename(root.directory) || root.directory).slice(0, 160);
    const scope = { ref, directory: root.directory, label: name };
    this.registrations.set(scope, project);
    return scope;
  }

  async revalidate(owner: string, scope: MemoryScope) {
    const project = this.registrations.get(scope);
    return project && (await this.resolve(owner, project))?.ref === scope.ref;
  }

  async primary(owner: string, registered: string) {
    const project = this.host.project(registered);
    if (project) return this.resolve(owner, project);
  }

  async list(owner: string) {
    const targets = await Promise.all(this.host.projects().map(path => this.primary(owner, path).catch(() => undefined)));
    return targets.filter((target): target is MemoryScope => !!target);
  }

  async session(owner: string, worker: SessionRuntime) {
    const { rpc, cwd } = worker;
    const launched = this.launches.get(rpc);
    const id = worker.state?.sessionId;
    const registered = this.host.registered(worker);
    const project = registered && this.host.project(registered);
    const current = () => this.host.current(worker) && worker.state?.sessionId === id && worker.rpc === rpc
      && worker.cwd === cwd && this.host.registered(worker) === registered;
    if (!id || !launched || !current()) return;
    const launch = await launched;
    if (!launch || !current()) return;
    if (!project) {
      if (!registered && this.host.independent?.(worker) && (await physical(cwd)).id === launch
        && current() && this.host.independent(worker))
        return { ...memoryProfile(owner), sessionId: id, checkoutId: launch };
      return;
    }
    const binding = await this.host.checkout(worker);
    if (binding ? key(binding.path) !== key(cwd) || key(binding.project) !== key(project.primary)
      || key(binding.path) === key(project.primary) : key(cwd) !== key(project.primary)) return;
    const scope = await this.resolve(owner, project, binding?.path, launch);
    return scope && current() ? { ...scope, sessionId: id, checkoutId: launch } : undefined;
  }
}
