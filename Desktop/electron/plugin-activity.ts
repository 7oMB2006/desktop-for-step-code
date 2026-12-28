import type { ActivityState } from '../src/plugin-frontend-capabilities.mjs';
import type { SessionRuntime } from './session-runtimes';

const turns = new WeakMap<SessionRuntime, { tools: Set<string>; completed: boolean }>();

export function pluginActivity(worker: SessionRuntime, event: {
  type: string; toolCallId?: string; sessionId?: string; desktopRecoverySettled?: boolean;
}): ActivityState | undefined {
  if (event.type === 'desktop_exit') { turns.delete(worker); return 'idle'; }
  if (event.type === 'agent_start') turns.delete(worker);
  const turn = turns.get(worker) ?? { tools: new Set<string>(), completed: false };
  turns.set(worker, turn);
  if (event.type === 'desktop_task_completed') {
    if (event.sessionId !== worker.state?.sessionId || worker.runActive || worker.queued
      || worker.failed || worker.interrupted || worker.pendingUI.size) return;
    turn.completed = true;
    return 'success';
  }
  if (event.type === 'agent_end' || event.desktopRecoverySettled || event.type === 'desktop_completion_review') {
    turn.tools.clear();
    if (worker.interrupted) return 'idle';
    if (worker.failed) return 'error';
    if (worker.pendingUI.size) return 'waiting';
    if (worker.runActive || worker.queued || worker.backgroundActive) return 'working';
    return turn.completed ? undefined : 'idle';
  }
  if (event.type === 'tool_execution_start' && event.toolCallId) turn.tools.add(event.toolCallId);
  if (event.type === 'tool_execution_end' && event.toolCallId) turn.tools.delete(event.toolCallId);
  if (!['agent_start', 'tool_execution_start', 'tool_execution_end', 'extension_ui_request', 'desktop_ui_expired',
    'message_start'].includes(event.type)) return;
  if (worker.pendingUI.size) return 'waiting';
  if (turn.tools.size || event.type === 'tool_execution_start') return 'working';
  return worker.runActive || event.type === 'agent_start' ? 'thinking' : undefined;
}
