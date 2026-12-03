import { isDeepStrictEqual } from 'node:util';
import type { SessionRuntime } from './session-runtimes';
import type { TaskWorkspace, TaskWorkspaces } from './task-workspaces';
import { normalizedWorkspaceKey } from '../src/workspace-key';

type Worker = Pick<SessionRuntime, 'cwd' | 'rpc' | 'state'>;
const key = (path: string) => normalizedWorkspaceKey(path, process.platform);
type Binding = {
  workspace: TaskWorkspace;
  sessionId: string;
  cwd: string;
  transport: Worker['rpc'];
  active: boolean;
};

export class TaskHookWorkspaces {
  private readonly bindings = new WeakMap<Worker, Binding>();

  constructor(private readonly workspaces: Pick<TaskWorkspaces, 'ownsPath' | 'verify' | 'verifyBinding'>) {}

  required(worker: Worker) {
    return this.bindings.has(worker) || this.workspaces.ownsPath(worker.cwd);
  }

  parent(worker: Worker) { return this.bindings.get(worker)?.workspace.project; }

  private matches(worker: Worker, binding: Binding) {
    return this.bindings.get(worker) === binding && worker.cwd === binding.cwd && worker.rpc === binding.transport
      && worker.state?.sessionId === binding.sessionId;
  }

  current(worker: Worker) {
    const binding = this.bindings.get(worker);
    return binding?.active && this.matches(worker, binding) ? binding : undefined;
  }

  async stage(worker: Worker, workspace: TaskWorkspace, pending: boolean) {
    const sessionId = worker.state?.sessionId;
    const { cwd, rpc: transport } = worker;
    if (!sessionId || key(cwd) !== key(workspace.path)) throw new Error('Task session or working directory changed during startup');
    const previous = this.bindings.get(worker);
    if (previous && (previous.sessionId !== sessionId || !isDeepStrictEqual(previous.workspace, workspace)))
      throw new Error('Task workspace association changed during restart');
    const binding = { workspace, sessionId, cwd, transport, active: false };
    this.bindings.set(worker, binding);
    await this.workspaces.verify(workspace);
    if (!this.matches(worker, binding)) throw new Error('Task session changed during startup');
    if (!pending) await this.activate(worker, sessionId);
  }

  async activate(worker: Worker, sessionId: string) {
    const binding = this.bindings.get(worker);
    if (!binding || binding.sessionId !== sessionId || !this.matches(worker, binding))
      throw new Error('Task session changed during startup');
    await this.workspaces.verifyBinding(sessionId, binding.workspace);
    if (!this.matches(worker, binding)) throw new Error('Task session changed during startup');
    binding.active = true;
  }

  async verify(worker: Worker) {
    const binding = this.current(worker);
    if (!binding) throw new Error('Task workspace binding is unavailable');
    await this.workspaces.verifyBinding(binding.sessionId, binding.workspace);
    if (this.current(worker) !== binding) throw new Error('Task session changed');
    return binding;
  }
}
