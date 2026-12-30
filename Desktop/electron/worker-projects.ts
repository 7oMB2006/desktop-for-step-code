import { assertDirectory, directoryIdentity, type DirectoryIdentity } from './external-connector-gateway';
import { validProjectName, type WorkerWorkspace } from './worker-protocol';
import { lstat, mkdir, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { workerCreationLimit } from '../src/worker-management';
import { join } from 'node:path';
import type { TaskWorkspaces } from './task-workspaces';
import type { WorkerCheckoutReport, WorkerScope } from '../src/worker-management';

export interface WorkerProject {
  created?: true;
  scope?: WorkerScope;
  approvedRepair?: 'direct' | 'isolated';
  id: string;
  alias?: string;
  directory: DirectoryIdentity;
  access: 'read' | 'write';
  isolated: boolean;
  repairs?: boolean;
  direct?: boolean;
  directRepairs?: true;
}

export function allowsRepair(p: WorkerProject, mode: WorkerWorkspace['mode']) {
  if (p.scope && p.approvedRepair !== mode) return false;
  return mode === 'direct' ? !p.created && p.direct !== false && p.directRepairs === true
    : mode === 'isolated' && p.isolated && !!p.repairs;
}

export interface ProjectGrant {
  readonly projects: readonly WorkerProject[];
  readonly scratch: boolean;
  // Bound to the authenticated connection, account and policy revision.
  current(): boolean;
}

const denied = (): never => { throw new Error('worker:scope'); };

// Discovery must not start Git or create a workspace. A local .git directory
// is necessary, not sufficient: creation still verifies HEAD and Git ownership.
export async function isolationReadiness(directory: DirectoryIdentity) {
  try {
    await assertDirectory(directory);
    const info = await lstat(join(directory.path, '.git')).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    await assertDirectory(directory);
    if (!info) return 'not-git-root';
    return info.isDirectory() && !info.isSymbolicLink() ? 'candidate' : 'unsupported-git-layout';
  } catch { return 'unavailable'; }
}

export async function createWorkerProject(service: TaskWorkspaces, root: string, client: string,
  name: string, current: () => boolean): Promise<WorkerProject> {
  if (!validProjectName(name) || !/^[a-f0-9-]{36}$/u.test(client) || !current()) return denied();
  const base = await directoryIdentity(root);
  let parent = base;
  for (const segment of ['projects', client]) {
    const path = join(parent.path, segment);
    await assertDirectory(parent);
    if (!current()) return denied();
    await mkdir(path, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
    parent = await directoryIdentity(path);
  }
  if ((await readdir(parent.path)).length >= workerCreationLimit) throw new Error('worker:limit');
  const path = join(parent.path, name);
  await assertDirectory(parent);
  if (!current()) return denied();
  // Never adopt a directory left by an interrupted request or another process.
  await mkdir(path, { mode: 0o700 });
  const project = await bindWorkerProject(path, { id: randomUUID(), alias: name, access: 'read', isolated: true, repairs: true, created: true });
  await service.initializeWorkerProject(path, async () => {
    await assertDirectory(base);
    await assertDirectory(parent);
    await assertDirectory(project.directory);
    if (!current()) return denied();
  });
  return project;
}

export type IsolatedBinding = { directory: DirectoryIdentity; branch: string; base: string };

export async function checkoutGone(service: TaskWorkspaces, taskId: string, source: DirectoryIdentity,
  binding: IsolatedBinding, current: () => boolean) {
  if (!current() || binding.branch !== `dfsc-task-${taskId}`) return false;
  await assertDirectory(source);
  const { path, dev, ino } = binding.directory;
  if (!await service.confirmCheckoutGone(taskId, source.path, path, `${dev}:${ino}`, current)) return false;
  await assertDirectory(source);
  return current();
}

// A point-in-time observation, never authority to remove a checkout. Keep raw
// names, ref names and Git diagnostics out of the renderer.
export async function inspectIsolation(service: TaskWorkspaces, taskId: string, source: DirectoryIdentity,
  binding: IsolatedBinding, current: () => boolean): Promise<WorkerCheckoutReport> {
  let state: 'binding' | 'git' | 'changed' = 'binding';
  const verify = async () => {
    if (!current()) return denied();
    await assertDirectory(source);
    await assertDirectory(binding.directory);
    if (!current()) return denied();
  };
  try {
    await verify();
    const path = binding.directory.path;
    const workspace = await service.find(taskId, path);
    if (!workspace || workspace.project !== source.path || workspace.branch !== binding.branch
      || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(binding.base)) return denied();
    await service.verifyBinding(taskId, workspace);
    state = 'git';
    const git = await service.diffGit(workspace);
    const run = async (...args: string[]) => {
      if (!current()) return denied();
      return git(path, ['--no-replace-objects', ...args]);
    };
    const head = async () => (await run('rev-parse', '--verify', 'HEAD^{commit}')).trim();
    const before = await head();
    const status = await run('status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all',
      '--ignored=matching', '--ignore-submodules=none');
    const records = status.split('\0').filter(Boolean);
    const beyondBase = !!(await run('rev-list', '--max-count=1', before, `^${binding.base}`)).trim();
    const refs = (await run('for-each-ref', `--contains=${before}`, '--format=%(refname)')).split(/\r?\n/u);
    state = 'changed';
    if (before !== await head()) return denied();
    await service.verifyBinding(taskId, workspace);
    await service.verify(workspace);
    await verify();
    return { state: 'observed', checkedAt: Date.now(), headChanged: before !== binding.base, beyondBase,
      sharedTip: refs.some(ref => !!ref && ref !== `refs/heads/${workspace.branch}`),
      tracked: records.some(line => !line.startsWith('?? ') && !line.startsWith('!! ')),
      untracked: records.some(line => line.startsWith('?? ')), ignored: records.some(line => line.startsWith('!! ')) };
  } catch { return { state, checkedAt: Date.now() }; }
}

export async function taskIsolation(service: TaskWorkspaces, taskId: string, source: DirectoryIdentity,
  current: () => boolean, previous?: IsolatedBinding, record?: (base: string) => Promise<void>): Promise<IsolatedBinding> {
  const authorize = async () => {
    await assertDirectory(source);
    if (!current()) return denied();
  };
  await authorize();
  if (previous) {
    const workspace = await service.find(taskId, previous.directory.path);
    if (!workspace || workspace.project !== source.path || workspace.branch !== previous.branch) return denied();
    const git = await service.diffGit(workspace);
    if ((await git(workspace.path, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim() !== previous.base) return denied();
    await assertDirectory(previous.directory);
    await authorize();
    return previous;
  }
  let base = '';
  const workspace = await service.create(source.path, { id: taskId, authorize, record: async value => {
    await authorize();
    await record?.(value);
    base = value;
  } });
  await authorize();
  await service.bind(taskId, workspace, workspace.path);
  const directory = await directoryIdentity(workspace.path);
  await service.verifyBinding(taskId, workspace);
  await authorize();
  return { directory, base, branch: workspace.branch };
}

export async function taskScratch(root: string, taskId: string, previous?: DirectoryIdentity) {
  if (!/^[a-f0-9-]{36}$/u.test(taskId)) return denied();
  await directoryIdentity(root);
  const parent = join(root, 'scratch');
  const path = join(parent, taskId);
  if (!previous) await mkdir(parent, { recursive: true, mode: 0o700 });
  await directoryIdentity(parent);
  if (previous) {
    if (previous.path !== path) return denied();
    await assertDirectory(previous).catch(denied);
    return previous;
  }
  await mkdir(path, { mode: 0o700 });
  const identity = await directoryIdentity(path);
  if (identity.ino === '0') return denied();
  return identity;
}

export async function resolveWorkerProject(grant: ProjectGrant, request: WorkerWorkspace, access: 'read' | 'write'): Promise<
  { mode: 'scratch'; projectId?: never; directory?: DirectoryIdentity }
  | { mode: 'direct' | 'isolated'; projectId: string; directory: DirectoryIdentity }
> {
  if (!grant.current()) return denied();
  if (request.mode === 'scratch') {
    if (!grant.scratch) return denied();
    return { mode: request.mode };
  }

  // Match the authorized spelling before touching the filesystem. Unknown
  // names and paths must not become an existence oracle.
  const matches = grant.projects.filter(project => 'project' in request
    ? project.id === request.project || project.alias === request.project
    : project.directory.path === request.cwd);
  if (matches.length !== 1) return denied();
  const project = matches[0];
  if (access === 'write' && project.access !== 'write' || request.mode === 'isolated' && !project.isolated
    || request.mode === 'direct' && project.direct === false) return denied();
  const directory = { ...project.directory };
  await assertDirectory(directory).catch(denied);
  if (!grant.current()) return denied();
  return { mode: request.mode, projectId: project.id, directory };
}

// Only Desktop binds paths, including repositories it creates for a connection.
export async function bindWorkerProject(path: string, options: Omit<WorkerProject, 'directory'>): Promise<WorkerProject> {
  const directory = await directoryIdentity(path);
  if (directory.ino === '0') return denied();
  return { ...options, directory };
}
