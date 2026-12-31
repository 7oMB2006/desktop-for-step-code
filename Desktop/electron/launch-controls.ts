import { goalEditMayRun, runtimeUpdateTarget, type SessionRuntime, type SessionRuntimes } from './session-runtimes';
import { emptyLaunch, type LaunchMode, type LaunchState } from '../src/launch-state';
import { ultracodeInput } from '../src/ultracode-input';

export class LaunchControls {
  private choices = new WeakMap<SessionRuntime, number>();
  constructor(private pool: SessionRuntimes) {}
  private async supports(worker: SessionRuntime, names: string[]) {
    const { commands } = await worker.rpc.request('get_commands');
    for (const name of names) if (!commands?.some((item: { name: string; source: string }) => item.name === name && item.source === 'extension'))
      throw new Error(`This runtime does not support /${name}`);
  }
  private async command(worker: SessionRuntime, name: string, args = '', assertCurrent?: () => void, startsGoal = false) {
    await this.supports(worker, [name]);
    assertCurrent?.();
    const rpc = worker.rpc;
    const desktopHookGoalApproval = startsGoal ? this.pool.localGoalApproval(worker, rpc) : undefined;
    await rpc.request('prompt', { message: `/${name}${args ? ` ${args}` : ''}`,
      ...(desktopHookGoalApproval && { desktopHookGoalApproval, desktopHookOrigin: 'local' }) }, 60000);
    await this.pool.readLaunch(worker);
  }
  private async exitPlanForGoal(worker: SessionRuntime, assertCurrent?: () => void) {
    if (!worker.launch?.plan) return;
    await this.command(worker, 'plan', '', assertCurrent);
    if (worker.launch?.plan) throw new Error('Exit Plan before enabling Goal');
    if (worker.launch) worker.launch.planArmed = false;
  }
  async set(worker: SessionRuntime, mode: LaunchMode, enabled: boolean) {
    this.choices.set(worker, (this.choices.get(worker) ?? 0) + 1);
    await this.pool.readLaunch(worker);
    worker.launch ??= emptyLaunch();
    if (mode === 'review') {
      if (worker.submissions) throw new Error('Wait for the current prompt submission');
      if (worker.state?.desktopCompletionReview !== 1) throw new Error('This runtime does not support completion review');
      if (enabled && (worker.launch.plan || worker.launch.goalArmed || worker.launch.goal?.status === 'active'
        || worker.launch.ultracode || worker.launch.ultracodeArmed))
        throw new Error('Completion review is only available for ordinary main tasks');
      worker.launch.reviewArmed = enabled;
      this.pool.publishLaunch(worker);
      return;
    }
    if (enabled && worker.launch.reviewArmed) throw new Error('Disable completion review before selecting another task mode');
    await this.supports(worker, [mode === 'ultracode' ? 'ultraloop' : mode]);
    if (mode === 'ultracode') {
      worker.launch.ultracodeArmed = enabled;
    } else if (mode === 'plan') {
      if (enabled && worker.launch.goal?.status === 'active') await this.goal(worker, 'pause');
      worker.launch.goalArmed = false;
      if (worker.launch.plan !== enabled) await this.command(worker, 'plan');
      if (worker.launch.plan !== enabled) throw new Error('Plan change was not confirmed');
      worker.launch.planArmed = enabled;
    } else {
      const goal = worker.launch.goal;
      const resumes = enabled && goal && goal.status !== 'active' && goal.status !== 'complete';
      if (enabled && !resumes) await this.exitPlanForGoal(worker);
      if (goal && goal.status !== 'complete') {
        if (resumes) await this.goal(worker, 'resume');
        if (!enabled && goal.status === 'active') await this.goal(worker, 'pause');
      } else {
        if (enabled && (worker.busy || worker.state?.isStreaming || worker.queued))
          throw new Error('Finish the current task before starting a new goal');
        worker.launch.goalArmed = enabled;
      }
    }
    this.pool.publishLaunch(worker);
  }
  async goal(worker: SessionRuntime, action: string, value?: unknown) {
    const target = runtimeUpdateTarget(worker);
    await this.pool.readLaunch(worker);
    const goal = worker.launch?.goal;
    if (!goal) throw new Error('No goal is set');
    if (action === 'resume' && goal.status === 'budget_limited') throw new Error('Increase or remove the exhausted Token budget before resuming');
    let args = action;
    if (action === 'edit') {
      if (typeof value !== 'string' || !value.trim() || value.length > 16000) throw new Error('Goal requires 1 to 16000 characters');
      const objective = goal.ultracode ? `ultracode: ${value.trim()}` : value.trim();
      if (objective.length > 16000) throw new Error('Goal is too long for the selected launch options');
      args += ` ${objective}`;
    } else if (action === 'budget') {
      if (value !== null && (!Number.isSafeInteger(value) || Number(value) <= 0)) throw new Error('Budget must be a positive integer');
      args += ` ${value === null ? 'none' : value}`;
    } else if (!['pause', 'resume', 'clear'].includes(action)) throw new Error('Unknown goal action');
    const startsGoal = action === 'resume' || action === 'edit' && goalEditMayRun(goal.status);
    const assertCurrent = startsGoal ? () => {
      if (worker.status !== 'connected' || worker.stopping || !this.pool.isUpdateTargetCurrent(target))
        throw new Error('STARTUP_NOT_READY: submission context changed');
    } : undefined;
    if (assertCurrent) {
      assertCurrent();
      await this.pool.assertDesktopHookAdmission(worker, 'goal');
      assertCurrent();
    }
    if (action === 'resume') await this.exitPlanForGoal(worker, assertCurrent);
    await this.command(worker, 'goal', args, assertCurrent, startsGoal);
    const next = worker.launch?.goal;
    if (action === 'clear' ? Boolean(next) : !next || next.id !== goal.id
      || action === 'pause' && next.status !== 'paused'
      || action === 'resume' && !['active', 'complete'].includes(next.status)
      || action === 'budget' && next.tokenBudget !== (value ?? undefined)
      || action === 'edit' && next.objective !== String(value).trim().replace(/\s+/gu, ' '))
      throw new Error('Goal change was not confirmed; check its current state');
  }
  async startGoal(worker: SessionRuntime, payload: Record<string, unknown>, selected?: LaunchState,
    gate?: { recheck: () => Promise<void>; beforeWrite: () => void }) {
    const target = runtimeUpdateTarget(worker);
    const assertCurrent = () => {
      if (worker.status !== 'connected' || worker.stopping || !this.pool.isUpdateTargetCurrent(target))
        throw new Error('STARTUP_NOT_READY: submission context changed');
    };
    await this.pool.readLaunch(worker);
    worker.launch ??= emptyLaunch();
    if (!(selected ?? worker.launch)?.goalArmed) return false;
    if (worker.launch.plan) throw new Error('Exit Plan before starting Goal');
    if (worker.busy || worker.state?.isStreaming || worker.queued) throw new Error('Finish the current task before starting a new goal');
    if (typeof payload.message !== 'string' || !payload.message.trim() || payload.message.length > 16000)
      throw new Error('Goal requires 1 to 16000 characters');
    const task = payload.message.trimStart().replace(/^(?:\/skill:[^\s/]+\s+)+/u, '');
    if (!task.trim() || task.startsWith('/')) throw new Error('Send a task description to start Goal, or disable Goal before using a command');
    if (worker.launch.goal && worker.launch.goal.status !== 'complete') throw new Error('An unfinished goal already exists');
    const ultra = (selected ?? worker.launch).ultracodeArmed;
    if (ultra && payload.message.trimStart().startsWith('/skill:')) throw new Error('Disable Ultracode before starting a Goal with skills');
    const objective = ultra ? `ultracode: ${payload.message}` : payload.message;
    if (objective.length > 16000) throw new Error('Goal is too long for the selected launch options');
    const { commands } = await worker.rpc.request('get_commands');
    if (!['goal', '_desktop_goal_input'].every(name => commands?.some((item: { name: string; source: string }) => item.name === name && item.source === 'extension')))
      throw new Error('This runtime does not support Desktop Goal input');
    const previousId = worker.launch.goal?.id;
    assertCurrent();
    if (!selected) this.consume(worker);
    if (gate) { await gate.recheck(); assertCurrent(); gate.beforeWrite(); }
    await worker.rpc.request('prompt', { message: `/_desktop_goal_input ${JSON.stringify({ message: payload.message, images: payload.images })}`,
      ...(gate && { desktopHookOrigin: 'remote' }) });
    if (gate) {
      await gate.recheck();
      assertCurrent();
      gate.beforeWrite();
      await worker.rpc.request('prompt', { message: `/goal start ${objective}`, desktopHookOrigin: 'remote', desktopHookUnattended: true }, 60000);
      await this.pool.readLaunch(worker);
    } else await this.command(worker, 'goal', `start ${objective}`, assertCurrent, true);
    if (!worker.launch.goal || worker.launch.goal.id === previousId
      || worker.launch.goal.objective !== payload.message.trim().replace(/\s+/gu, ' ')) throw new Error('Goal creation was not confirmed');
    this.pool.publishLaunch(worker);
    return true;
  }
  input(worker: SessionRuntime, payload: Record<string, unknown>, selected = worker.launch) {
    if (selected?.ultracodeArmed && String(payload.message ?? '').trimStart().startsWith('/'))
      throw new Error('Disable the pending Ultracode choice before sending a command');
    return selected?.ultracodeArmed ? { ...payload, message: ultracodeInput(String(payload.message ?? '')) } : payload;
  }
  consume(worker: SessionRuntime) {
    if (!worker.launch) return;
    const rpc = worker.rpc, sessionId = worker.state?.sessionId;
    const selected = { ultracodeArmed: worker.launch.ultracodeArmed,
      planArmed: worker.launch.planArmed, goalArmed: worker.launch.goalArmed };
    const choice = (this.choices.get(worker) ?? 0) + 1;
    this.choices.set(worker, choice);
    worker.launch.ultracodeArmed = false;
    worker.launch.planArmed = false;
    worker.launch.goalArmed = false;
    this.pool.publishLaunch(worker);
    return () => {
      if (this.choices.get(worker) !== choice || this.pool.workers.get(worker.id) !== worker
        || worker.rpc !== rpc || worker.state?.sessionId !== sessionId || !worker.launch) return;
      this.choices.set(worker, choice + 1);
      Object.assign(worker.launch, selected);
      this.pool.publishLaunch(worker);
    };
  }
  async disableStandingUltracode(worker: SessionRuntime) {
    await this.command(worker, 'ultraloop', 'off');
    if (worker.launch?.ultracode) throw new Error('Ultracode change was not confirmed');
  }
}
