import { backgroundCommandCount, type SessionRuntime, type SessionRuntimes } from './session-runtimes';
import { hasBackgroundWork } from './background-work';
import { hasScheduledCron } from './cron-state';
import type { RuntimeBlocker, RuntimeTask, RuntimeTaskAction, RuntimeTaskSession, RuntimeTaskTarget } from '../src/runtime-tasks';

const id = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const actions: RuntimeTaskAction[] = ['logs', 'stop', 'restart'];
const bytes = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const unavailable = () => new Error('task:unavailable');
function checkedCount(state: any, sessionId: string) {
  const count = backgroundCommandCount(state, sessionId);
  if (count === undefined || typeof state.isStreaming !== 'boolean' || typeof state.isCompacting !== 'boolean'
      || !bytes(state.pendingMessageCount)) throw unavailable();
  return count;
}

export function runtimeBlockers(pool: SessionRuntimes, worker: SessionRuntime, external: boolean): RuntimeBlocker[] {
  const result: RuntimeBlocker[] = [];
  const add = (reason: RuntimeBlocker['reason']) => result.push({ runtimeId: worker.id, sessionId: worker.state?.sessionId, reason });
  if (external || worker.remoteAttached) add('remote');
  if (worker.status === 'connecting' || worker.operations || worker.stopping || worker.mutating) add('operation');
  if (worker.queued || worker.state?.pendingMessageCount) add('queue');
  if (pool.isBusy(worker) && !worker.state?.pendingMessageCount) add('turn');
  if (hasBackgroundWork(worker)) add('agent');
  if (worker.btwActive) add('side-question');
  if (worker.launch?.goal?.status === 'active') add('goal');
  if (hasScheduledCron(worker.cron)) add('cron');
  return result;
}

export class RuntimeTasks {
  constructor(private pool: SessionRuntimes, private external: (worker: SessionRuntime) => boolean,
    private supported: () => boolean, private locked: () => boolean, private trustedStop: () => boolean = () => false) {}

  private async list(worker: SessionRuntime, sessionId: string): Promise<RuntimeTask[]> {
    const { hostId, version, tasks } = await worker.rpc.request('get_desktop_tasks', { sessionId }, 3000);
    if (!id(hostId) || version !== 1 || !Array.isArray(tasks) || tasks.length > 1024) throw unavailable();
    const seen = new Set<string>();
    return tasks.map(task => {
      if (!id(task.taskId) || seen.has(task.taskId) || !bytes(task.startedAt)
          || !['running', 'stopped', 'exited'].includes(task.status) || !Array.isArray(task.actions)) throw unavailable();
      seen.add(task.taskId);
      return { runtimeId: worker.id, sessionId, hostId, taskId: task.taskId,
        label: 'Background command', startedAt: task.startedAt, status: task.status,
        actions: actions.filter(action => task.actions.includes(action) && (action === 'logs'
          || action === 'stop' && task.status === 'running' && this.trustedStop())),
        ports: Array.isArray(task.ports) && task.ports.every((port: unknown) => bytes(port) && port > 0 && port <= 65535)
          ? task.ports.slice(0, 64) : undefined,
        memoryBytes: bytes(task.memoryBytes) ? task.memoryBytes : undefined,
        cpuPercent: Number.isFinite(task.cpuPercent) && task.cpuPercent >= 0 ? task.cpuPercent : undefined };
    });
  }

  async sessions(): Promise<RuntimeTaskSession[]> {
    const reports = await Promise.all(this.pool.summaries().map(async summary => {
      const { runtimeId, sessionId, cwd, name } = summary;
      const worker = this.pool.workers.get(runtimeId);
      if (!worker) return;
      const { rpc, revision } = worker;
      const current = () => this.pool.workers.get(runtimeId) === worker && worker.rpc === rpc
        && worker.state?.sessionId === sessionId && !worker.mobileProposal && !worker.cronGated;
      const readable = () => worker.revision === revision && worker.status === 'connected'
        && !worker.mutating && !worker.stopping && !this.locked();
      const result: RuntimeTaskSession = { runtimeId, sessionId, workspace: cwd, title: name || sessionId.slice(0, 8),
        phase: 'unknown', blockers: [], tasks: [] };
      try {
        if (!readable()) throw unavailable();
        const state = await rpc.request('get_state', {}, 2000);
        if (!current()) return;
        if (!readable()) throw unavailable();
        const count = checkedCount(state, sessionId);
        const tasks = this.supported() ? await this.list(worker, sessionId) : [];
        if (this.supported() && tasks.filter(task => task.status === 'running').length !== count) throw unavailable();
        result.phase = state.isStreaming || state.isCompacting || state.pendingMessageCount || this.pool.isBusy(worker) ? 'running' : 'idle';
        result.commandCount = count;
        result.tasks = tasks;
      } catch { /* Keep unverifiable reports unknown. */ }
      return { current, readable, worker, result };
    }));
    // A fast host can change ownership while another host is still answering.
    return reports.flatMap(report => {
      if (!report?.current()) return [];
      const { worker, result } = report;
      const { runtimeId, sessionId, commandCount: count } = result;
      const blockers = runtimeBlockers(this.pool, worker, this.external(worker));
      result.blockers = blockers;
      if (!report.readable() || result.phase === 'unknown') {
        blockers.push({ runtimeId, sessionId, reason: 'unknown' });
        result.phase = 'unknown';
        delete result.commandCount;
        result.tasks = [];
      } else {
        if (this.pool.isBusy(worker)) result.phase = 'running';
        if (blockers.length || result.phase !== 'idle')
          for (const task of result.tasks) task.actions = [];
        if (count) blockers.push({ runtimeId, sessionId, reason: 'command', count });
      }
      return [result];
    });
  }

  async act(target: RuntimeTaskTarget, action: RuntimeTaskAction, current = () => true): Promise<{ logs?: string }> {
    if (!this.supported() || !target || !actions.includes(action) ||
        ![target.runtimeId, target.sessionId, target.hostId, target.taskId].every(id)) throw unavailable();
    const { runtimeId, sessionId, hostId, taskId } = target;
    const worker = this.pool.workers.get(runtimeId);
    if (!worker || worker.mutating || worker.operations) throw unavailable();
    const { rpc, revision } = worker;
    const validate = () => {
      if (!current() || this.locked() || this.pool.workers.get(runtimeId) !== worker || worker.rpc !== rpc
          || worker.state?.sessionId !== sessionId || worker.revision !== revision || worker.status !== 'connected'
          || worker.mobileProposal || worker.cronGated || worker.stopping || this.external(worker) || worker.remoteAttached
          || worker.launch?.goal?.status === 'active' || hasScheduledCron(worker.cron)
          || this.pool.isBusy(worker) || worker.queued || worker.btwActive || hasBackgroundWork(worker)) throw unavailable();
    };
    validate();
    worker.operations++;
    worker.mutating = true;
    try {
      const tasks = await this.list(worker, sessionId);
      const task = tasks.find(t => t.taskId === taskId && t.hostId === hostId);
      validate();
      if (!task?.actions.includes(action)) throw unavailable();
      const state = await rpc.request('get_state', {}, 2000);
      validate();
      if (worker.operations !== 1 || !worker.mutating || checkedCount(state, sessionId) !== tasks.filter(t => t.status === 'running').length
          || state.isStreaming || state.isCompacting || state.pendingMessageCount) throw unavailable();
      const result = await rpc.request('desktop_task_action', { sessionId, hostId, taskId, action }, 10000);
      if (this.pool.workers.get(runtimeId) !== worker || worker.rpc !== rpc || worker.state?.sessionId !== sessionId) throw unavailable();
      if (action !== 'logs') return {};
      // Only the protocol's bounded lifecycle events may cross the preload boundary.
      if (typeof result?.logs !== 'string' || result.logs.length > 16384 || !result.logs.split('\n').every((line: string) =>
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z (started|stop requested|stopped|exited)$/.test(line))) throw unavailable();
      return { logs: result.logs };
    } catch { throw unavailable(); }
    finally { worker.operations--; worker.mutating = false; this.pool.publish(); }
  }
}
