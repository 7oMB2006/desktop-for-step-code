import type { GitHubScope } from '../src/github-contract';
import { fail } from './github-rest';

type Session = { cwd: string; rpc: object; status: string; state?: { sessionId?: string } };
type Target = { cwd: string; isCurrent(): Promise<boolean> };
type Worktree = { project: string; path: string };
type Linked = Worktree & { identity: string };

export async function resolveGitHubScope<T extends Session>(scope: GitHubScope, host: {
  key(path: string): string;
  registered(path: string): string | undefined;
  primary(project: string): Promise<Target>;
  activeSession(): T | undefined;
  sessionOwner(worker: T, id: string): string | null | undefined;
  savedDirectory(id: string): string | undefined;
  linked(id: string): Linked | undefined;
  verifyTaskSession(id: string, cwd: string, requireProject: true): Promise<Worktree | undefined>;
  samePath(a: string, b: string): Promise<boolean>;
}) {
  const project = host.registered(scope.workspace);
  if (!project) return fail('WORKSPACE_REQUIRED');
  const projectKey = host.key(project);
  const id = scope.sessionId;
  if (!id) {
    const target = await host.primary(project).catch(() => fail('WORKSPACE_REQUIRED'));
    if (!await target.isCurrent()) return fail('WORKSPACE_REQUIRED');
    return { project: projectKey, worktree: target.cwd };
  }

  const worker = host.activeSession();
  if (!worker) return fail('SESSION_CHANGED');
  const { cwd, rpc } = worker;
  const owner = host.sessionOwner(worker, id);
  const saved = host.savedDirectory(id);
  const linked = host.linked(id);
  const current = () => host.activeSession() === worker && worker.status === 'connected'
    && worker.state?.sessionId === id && worker.cwd === cwd && worker.rpc === rpc
    && host.sessionOwner(worker, id) === owner && host.linked(id) === linked && host.savedDirectory(id) === saved;
  if (!current() || (owner !== undefined && (!owner || host.key(owner) !== projectKey)))
    return fail('SESSION_CHANGED');

  const target = await host.primary(project).catch(() => fail('WORKSPACE_REQUIRED'));
  if (!current()) return fail('SESSION_CHANGED');
  const task = await host.verifyTaskSession(id, cwd, true).catch(() => fail('SESSION_CHANGED'));
  const binding = linked ?? task;
  if (binding) {
    // Both binding formats store the physical primary, not the project handle.
    if ((linked && task) || !owner || host.key(binding.project) !== host.key(target.cwd)
      || host.key(binding.path) !== host.key(cwd)) return fail('SESSION_CHANGED');
  } else if (!await host.samePath(cwd, target.cwd)) {
    // Changing the primary preserves existing shells. Only a verified ordinary
    // session can carry its account to the same project target as Git Workbench.
    if (!owner || host.key(saved ?? project) !== host.key(cwd)) return fail('SESSION_CHANGED');
  }
  if (!await target.isCurrent() || !current()) return fail('SESSION_CHANGED');
  return { project: projectKey, worktree: binding ? cwd : target.cwd, sessionId: id };
}
