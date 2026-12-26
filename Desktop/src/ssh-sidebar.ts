import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import type { SshCatalog, SshHost, SshProject } from './ssh-workspace';
import { moveSession } from './sidebar-order';

const storageKey = 'dfsc.ssh.sidebar.v1';
export const sshProjectKey = (hostId: string, projectId: string) => `ssh:${JSON.stringify([hostId, projectId])}`;
type Metadata = { alias?: string; hidden?: boolean; collapsed?: boolean; position?: number; pin?: number };
export type SidebarProject = SshProject & Metadata & { hostId: string; key: string };

// Only cache project descriptors, never session contents or connection credentials.
export function readProjects(raw: string | null): SidebarProject[] {
  const rows: SidebarProject[] = [];
  const ids = new Set<string>();
  const index = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  try {
    const saved = JSON.parse(raw ?? '[]');
    if (!Array.isArray(saved)) return [];
    for (const row of saved) {
      if (!row || ![row.hostId, row.id, row.name, row.cwd].every(v => typeof v === 'string' && v && v.length <= 8192)) continue;
      const key = sshProjectKey(row.hostId, row.id);
      if (ids.has(key)) continue;
      ids.add(key);
      rows.push({ key, hostId: row.hostId, id: row.id, name: row.name, cwd: row.cwd,
        alias: typeof row.alias === 'string' ? row.alias.trim().slice(0, 100) || undefined : undefined,
        hidden: row.hidden === true, collapsed: row.collapsed === true, position: index(row.position), pin: index(row.pin) });
    }
  } catch { return []; }
  return rows;
}

type Devices = ReadonlyMap<string, { catalog?: SshCatalog }>;
export function reconcileProjects(previous: SidebarProject[], hosts: readonly Pick<SshHost, 'id'>[], devices: Devices) {
  const next: SidebarProject[] = [];
  const catalogs = new Map(hosts.map(({ id }) => {
    const catalog = devices.get(id)?.catalog;
    return [id, catalog && new Map(catalog.map(item => [item.id, item]))] as const;
  }));
  // A late connection or a host list refresh must not reshuffle existing projects.
  for (const row of previous) {
    if (!catalogs.has(row.hostId)) continue;
    const current = catalogs.get(row.hostId);
    if (!current) { next.push(row); continue; }
    const project = current.get(row.id);
    if (!project) continue;
    current.delete(row.id);
    next.push(row.name === project.name && row.cwd === project.cwd ? row : { ...row, name: project.name, cwd: project.cwd });
  }
  for (const [hostId, catalog] of catalogs) {
    if (!catalog) continue;
    for (const { id, name, cwd } of catalog.values())
      next.push({ id, name, cwd, hostId, key: sshProjectKey(hostId, id) });
  }
  return next.length === previous.length && next.every((item, index) => item === previous[index]) ? previous : next;
}

// Reserve slots even for hidden and pinned projects. Local preferences stay path-only.
export function projectLayout(local: string[], pinned: string[], projects: SidebarProject[]) {
  const remote = new Map(projects.map(row => [row.key, row]));
  const merge = (paths: string[], field: 'position' | 'pin') => {
    const order = [...paths];
    const rank = (row: SidebarProject) => row[field] ?? Infinity;
    const entries = projects.filter(row => field === 'position' || row.pin !== undefined);
    entries.sort((a, b) => rank(a) - rank(b));
    let last = -1;
    for (const row of entries) {
      last = Math.min(order.length, Math.max(last + 1, rank(row)));
      order.splice(last, 0, row.key);
    }
    return order;
  };
  const all = merge(local, 'position');
  const pins = merge([...new Set(pinned)].filter(key => local.includes(key)), 'pin');
  const visible = (key: string) => !remote.get(key)?.hidden;
  const normal = all.filter(key => visible(key) && !pins.includes(key));
  const top = pins.filter(visible);
  const result = (order: string[], pinned: boolean) => ({ pinned, order, local: order.filter(key => !remote.has(key)) });
  const togglePin = (id: string) => result(pins.includes(id) ? pins.filter(key => key !== id) : [...pins, id], true);
  function move(id: string, target: string, after: boolean) {
    const group = top.includes(id) ? top : normal;
    if (!group.includes(id) || !group.includes(target) || id === target) return;
    const moved = moveSession(group, id, target, after);
    let index = 0;
    const pinned = group === top;
    const order = (pinned ? pins : all).map(key => group.includes(key) ? moved[index++] : key);
    return result(order, pinned);
  }
  return { normal, top, togglePin, move };
}

export function useSshSidebar(hosts: SshHost[] | undefined, devices: Devices) {
  const [storageFailed, setStorageFailed] = useState(false);
  const [saved, setSaved] = useState(() => {
    try { return readProjects(localStorage.getItem(storageKey)); } catch { return []; }
  });
  const projects = useMemo(() => hosts ? reconcileProjects(saved, hosts, devices) : [], [saved, hosts, devices]);
  useLayoutEffect(() => {
    if (hosts && projects !== saved) setSaved(current => current === saved ? projects : reconcileProjects(current, hosts, devices));
  }, [hosts, devices, projects, saved]);
  useEffect(() => {
    if (!hosts || projects !== saved) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(saved));
      setStorageFailed(false);
    } catch { setStorageFailed(true); }
  }, [hosts, projects, saved]);
  const change = (key: string, patch: Metadata) =>
    setSaved(rows => rows.map(row => row.key === key ? { ...row, ...patch } : row));
  const reorder = (order: string[], pinned: boolean) => {
    const positions = new Map(order.map((key, index) => [key, index]));
    const field = pinned ? 'pin' : 'position';
    setSaved(rows => rows.map(row => row[field] === positions.get(row.key)
      ? row : { ...row, [field]: positions.get(row.key) }));
  };
  return { projects, change, reorder, storageFailed };
}
