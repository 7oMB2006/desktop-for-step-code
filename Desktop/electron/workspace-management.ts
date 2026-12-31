import { normalizedWorkspaceKey } from '../src/workspace-key';
import { projectSourceFolders } from '../src/project-source-folders';
import type { Preferences, Session } from '../src/contracts';

export const workspaceKey = (path: string, platform: string = process.platform) => normalizedWorkspaceKey(path, platform);

export function registeredWorkspace(preferences: Preferences, path?: string, platform: string = process.platform) {
  if (path) return preferences.workspaces.find(value => workspaceKey(value, platform) === workspaceKey(path, platform));
}

/** Collapse host-verified legacy aliases without relocating the physical project. */
export function canonicalizeWorkspaceAliases(preferences: Preferences, aliases: readonly string[], canonical: string,
  platform: string = process.platform): Preferences {
  const identity = (path: string) => workspaceKey(path, platform);
  const keys = new Set(aliases.map(identity));
  const canonicalKey = identity(canonical);
  const canonicalPath = (path: string) => keys.has(identity(path)) ? canonical : path;
  const keyed = (paths?: string[]) => paths && [...new Set(paths.map(path => keys.has(identity(path)) ? canonicalKey : path))];
  const names = preferences.workspaceNames && { ...preferences.workspaceNames };
  if (names) {
    const name = names[canonicalKey] ?? aliases.map(path => names[identity(path)]).find(label => label !== undefined);
    for (const key of keys) delete names[key];
    if (name !== undefined) names[canonicalKey] = name;
  }
  return { ...preferences, workspaces: [...new Set(preferences.workspaces.map(canonicalPath))],
    workspace: preferences.workspace && canonicalPath(preferences.workspace), workspaceNames: names,
    pinnedWorkspaces: keyed(preferences.pinnedWorkspaces), collapsedWorkspaces: keyed(preferences.collapsedWorkspaces),
    workspaceSessionProjects: preferences.workspaceSessionProjects && Object.fromEntries(
      Object.entries(preferences.workspaceSessionProjects).map(([id, owner]) => [id, owner === null ? null : canonicalPath(owner)])),
    workspaceSessionRedirects: preferences.workspaceSessionRedirects && Object.fromEntries(
      Object.entries(preferences.workspaceSessionRedirects).map(([id, path]) => [id, canonicalPath(path)])),
  };
}

export function sessionProject(preferences: Preferences, id: string | undefined, fallback?: string, platform: string = process.platform) {
  const assigned = id ? preferences.workspaceSessionProjects?.[id] : undefined;
  return registeredWorkspace(preferences, assigned === undefined ? fallback : assigned ?? undefined, platform);
}

export function relocatedWorkspace(path: string, preferences: Preferences, sessionId: string): string {
  return preferences.workspaceSessionRedirects?.[sessionId] ?? path;
}

export function needsMoveApproval(preferences: Preferences, id: string, cwd: string) {
  const destination = preferences.workspaceSessionRedirects?.[id];
  if (!destination) return false;
  const acknowledged = preferences.workspaceSessionAcknowledgements?.[id];
  return typeof acknowledged !== 'string' || workspaceKey(destination) !== workspaceKey(cwd)
    || workspaceKey(acknowledged) !== workspaceKey(cwd);
}

export function acknowledgeMove(preferences: Preferences, id: string, cwd: string, remember: boolean) {
  const destination = preferences.workspaceSessionRedirects?.[id];
  if (!destination || workspaceKey(destination) !== workspaceKey(cwd)) throw new Error('Session destination changed');
  const records = { ...preferences.workspaceSessionAcknowledgements };
  if (remember) records[id] = destination;
  else delete records[id];
  return { ...preferences, workspaceSessionAcknowledgements: records };
}

export function forgetSessionWorkspace(preferences: Preferences, id: string) {
  if (preferences.workspaceSessionProjects?.[id] === undefined && preferences.workspaceSessionRedirects?.[id] === undefined
    && preferences.workspaceSessionWorktrees?.[id] === undefined)
    return false;
  delete preferences.workspaceSessionWorktrees?.[id];
  delete preferences.workspaceSessionProjects?.[id];
  delete preferences.workspaceSessionRedirects?.[id];
  delete preferences.workspaceSessionAcknowledgements?.[id];
  return true;
}

export function moveSessionToWorkspace(preferences: Preferences, session: Pick<Session, 'id' | 'path' | 'cwd' | 'workspacePath'>,
  destination: string, platform: string = process.platform): Preferences {
  const key = workspaceKey(destination, platform);
  const registered = preferences.workspaces.find(path => workspaceKey(path, platform) === key);
  if (!registered) throw new Error('Unknown destination project');
  if (!session.id || !session.path) throw new Error('Save this conversation before moving it');
  const owner = sessionProject(preferences, session.id, session.workspacePath ?? session.cwd, platform);
  const primary = projectSourceFolders(preferences, registered, platform).primary;
  if (owner && workspaceKey(owner, platform) === key && (preferences.workspaceSessionWorktrees?.[session.id]
    || workspaceKey(session.cwd, platform) === workspaceKey(primary, platform))) throw new Error('Conversation is already in this project');
  const linked = preferences.workspaceSessionWorktrees && { ...preferences.workspaceSessionWorktrees };
  if (linked) delete linked[session.id];
  const acknowledgements = { ...preferences.workspaceSessionAcknowledgements };
  delete acknowledgements[session.id];
  return { ...preferences,
    workspaceSessionAcknowledgements: acknowledgements,
    ...(linked ? { workspaceSessionWorktrees: linked } : {}),
    workspaceSessionProjects: { ...preferences.workspaceSessionProjects, [session.id]: registered },
    workspaceSessionRedirects: { ...preferences.workspaceSessionRedirects, [session.id]: primary },
    collapsedWorkspaces: preferences.collapsedWorkspaces?.filter(value => value !== key) };
}

export function removeWorkspace(preferences: Preferences, path: string, platform: string = process.platform): Preferences {
  const identity = (path: string) => workspaceKey(path, platform);
  const key = identity(path);
  if (!preferences.workspaces.some(value => identity(value) === key)) throw new Error('Unknown workspace');
  const names = { ...preferences.workspaceNames };
  const sourceFolders = preferences.workspaceSourceFolders && { ...preferences.workspaceSourceFolders };
  const owners = preferences.workspaceSessionProjects && Object.fromEntries(Object.entries(preferences.workspaceSessionProjects)
    .map(([id, owner]) => [id, owner && identity(owner) === key ? null : owner]));
  delete names[key];
  const git = preferences.git && { ...preferences.git, projects: { ...preferences.git.projects } };
  if (git) delete git.projects[key];
  if (sourceFolders) delete sourceFolders[key];
  return { ...preferences, workspaces: preferences.workspaces.filter(value => identity(value) !== key),
    workspace: preferences.workspace && identity(preferences.workspace) === key ? undefined : preferences.workspace,
    workspaceNames: names, workspaceSourceFolders: sourceFolders, workspaceSessionProjects: owners, ...(git ? { git } : {}),
    workspaceSessionAcknowledgements: Object.fromEntries(Object.entries(preferences.workspaceSessionAcknowledgements ?? {})
      .filter(([id]) => owners?.[id] !== null)),
    pinnedWorkspaces: preferences.pinnedWorkspaces?.filter(value => identity(value) !== key),
    collapsedWorkspaces: preferences.collapsedWorkspaces?.filter(value => identity(value) !== key) };
}

export function relocateWorkspace(preferences: Preferences, path: string, destination: string,
  sessions: readonly Pick<Session, 'id' | 'cwd' | 'workspacePath'>[], platform: string = process.platform): Preferences {
  const identity = (path: string) => workspaceKey(path, platform);
  const key = identity(path);
  const project = registeredWorkspace(preferences, path, platform);
  if (!project) throw new Error('Unknown workspace');
  const folders = projectSourceFolders(preferences, project, platform);
  const previousPrimary = identity(folders.primary);
  const destinationKey = identity(destination);
  if (preferences.workspaces.some(value => identity(value) !== key
    && [value, projectSourceFolders(preferences, value, platform).primary].some(folder => identity(folder) === destinationKey)))
    throw new Error('Destination is already a project');
  // Keep the stable project handle when only the configured primary is moving.
  const nextProject = previousPrimary === key ? destination : project;
  const nextKey = identity(nextProject);
  const names = { ...preferences.workspaceNames };
  const name = names[key];
  delete names[key];
  if (name) names[nextKey] = name;
  const git = preferences.git && { ...preferences.git, projects: { ...preferences.git.projects } };
  if (git && key !== nextKey) {
    const templates = git.projects[key];
    delete git.projects[key];
    if (templates) git.projects[nextKey] = templates;
  }
  // Bind existing histories, never future sessions created at a reused path.
  const owners = Object.fromEntries(Object.entries(preferences.workspaceSessionProjects ?? {})
    .map(([id, owner]) => [id, owner && identity(owner) === key ? nextProject : owner]));
  const belongs = (id: string, fallback: string) =>
    identity(sessionProject(preferences, id, fallback, platform) ?? '') === key;
  const redirects = Object.fromEntries(Object.entries(preferences.workspaceSessionRedirects ?? {})
    .map(([source, target]) => [source, identity(target) === previousPrimary && belongs(source, project) ? destination : target]));
  for (const session of sessions) {
    if (belongs(session.id, session.workspacePath ?? session.cwd) && identity(session.cwd) === previousPrimary) {
      redirects[session.id] = destination;
      if (nextKey !== destinationKey) owners[session.id] = nextProject;
    }
  }
  const sourceFolders = { ...preferences.workspaceSourceFolders };
  delete sourceFolders[key];
  const additional = folders.additional.filter(folder => identity(folder) !== destinationKey);
  if (nextKey !== destinationKey || additional.length) sourceFolders[nextKey] = { primary: destination, additional };
  return { ...preferences, workspaces: preferences.workspaces.map(value => identity(value) === key ? nextProject : value),
    workspace: preferences.workspace && identity(preferences.workspace) === key ? nextProject : preferences.workspace,
    workspaceNames: names, workspaceSessionRedirects: redirects,
    workspaceSessionAcknowledgements: Object.fromEntries(Object.entries(preferences.workspaceSessionAcknowledgements ?? {})
      .filter(([id]) => redirects[id] === preferences.workspaceSessionRedirects?.[id] && !belongs(id, project))),
    workspaceSessionProjects: owners, workspaceSourceFolders: sourceFolders, ...(git ? { git } : {}),
    pinnedWorkspaces: preferences.pinnedWorkspaces?.map(value => identity(value) === key ? nextKey : value),
    collapsedWorkspaces: preferences.collapsedWorkspaces?.map(value => identity(value) === key ? nextKey : value) };
}

/** Retain metadata written by earlier Mac previews when its owner is unambiguous. */
export function migrateWorkspaceIdentity(preferences: Preferences, platform: string = process.platform): Preferences {
  if (platform === 'win32') return preferences;
  const keys = preferences.workspaces.map(path => workspaceKey(path, platform));
  const migrate = (key: string) => {
    if (keys.includes(key) || key === '__independent__') return key;
    const matches = keys.filter(path => path.toLowerCase() === key);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const names = { ...preferences.workspaceNames };
  for (const [key, name] of Object.entries(preferences.workspaceNames ?? {})) {
    const next = migrate(key);
    if (next === undefined) delete names[key];
    else if (next !== key) { if (!(next in names)) names[next] = name; delete names[key]; }
  }
  return { ...preferences, workspaceNames: names,
    pinnedWorkspaces: preferences.pinnedWorkspaces?.map(migrate).filter((key): key is string => key !== undefined),
    collapsedWorkspaces: preferences.collapsedWorkspaces?.map(migrate).filter((key): key is string => key !== undefined) };
}
