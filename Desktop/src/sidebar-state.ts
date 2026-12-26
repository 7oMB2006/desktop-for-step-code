import type { GuardStopReason, RuntimeSummary, Session } from './contracts';

export type SidebarActivity = RuntimeSummary['status'];

export function guardStopText(reason: GuardStopReason, zh: boolean) {
  switch (reason) {
    case 'repeated_tool_calls': return zh ? '主任务已停止：反复调用工具，没有取得进展。' : 'Main task stopped: repeated tool calls made no progress.';
    case 'repeated_reasoning_no_progress': return zh ? '主任务已停止：反复推理，没有取得进展。' : 'Main task stopped: repeated reasoning made no progress.';
    case 'single_turn_loop': return zh ? '主任务已停止：本轮陷入重复循环。' : 'Main task stopped: this turn got stuck in a loop.';
  }
}

export function activityLabel(status: SidebarActivity, zh: boolean) {
  switch (status) {
    case 'waiting': return zh ? '等待你确认或回复' : 'Waiting for your approval or reply';
    case 'failed': return zh ? '上次任务失败或连接中断' : 'Last task failed or connection lost';
    case 'interrupted': return zh ? '上次任务已中止' : 'Last task interrupted';
    case 'completed': return zh ? '有未读回复' : 'Unread reply';
    case 'running': return zh ? '正在运行' : 'Running';
    case 'idle': return undefined;
  }
}

// Only the live roster can explain a running dot. Recorded subagent messages cannot.
export function createActivityHintsReader() {
  let previous = new Map<string, string>();
  return (runtimes: readonly RuntimeSummary[], zh: boolean) => {
    const next = new Map<string, string>();
    const seen = new Set<string>();
    for (const runtime of runtimes) {
      if (seen.has(runtime.sessionId)) continue;
      seen.add(runtime.sessionId);
      if (runtime.status === 'waiting') continue;
      const stop = runtime.guardStop && guardStopText(runtime.guardStop.reason, zh);
      const count = runtime.backgroundCount;
      let background: string | undefined;
      if (runtime.status === 'running' && count) {
        const settling = runtime.background?.status === 'known' && runtime.background.lanes.length === count
          && runtime.background.lanes.every(lane => lane.status === 'settling');
        background = zh ? `${count} 个后台任务${settling ? '正在收尾' : '仍在处理'}`
          : `${count} background task${count === 1 ? '' : 's'} ${settling ? 'finishing' : 'in progress'}`;
      }
      if (stop || background) next.set(runtime.sessionId, [stop, background].filter(Boolean).join(' '));
    }
    if (next.size !== previous.size || [...next].some(([id, text]) => previous.get(id) !== text)) previous = next;
    return previous;
  };
}

export function updateSidebarSessionNames(sessions: Session[], runtimes: RuntimeSummary[]): Session[] {
  const bySession = new Map<string, RuntimeSummary>();
  for (const runtime of runtimes) if (!bySession.has(runtime.sessionId)) bySession.set(runtime.sessionId, runtime);
  let changed = false;
  const next = sessions.map(session => {
    const runtime = bySession.get(session.id);
    const firstMessage = runtime?.firstMessage || session.firstMessage;
    const name = runtime?.name ?? session.name;
    const automaticTitle = runtime?.automaticTitle;
    if (firstMessage === session.firstMessage && name === session.name && automaticTitle === session.automaticTitle) return session;
    changed = true;
    return { ...session, firstMessage, name, automaticTitle };
  });
  return changed ? next : sessions;
}

export function createSidebarActivityReader() {
  let previous = new Map<string, SidebarActivity>();
  return (runtimes: readonly RuntimeSummary[], saved: ReadonlyMap<string, SidebarActivity>, unread: readonly string[]) => {
    const statuses = new Map(saved);
    const current = new Set<string>();
    for (const runtime of runtimes) if (!current.has(runtime.sessionId)) {
      current.add(runtime.sessionId);
      statuses.set(runtime.sessionId, runtime.status);
    }
    const pending = new Set(unread);
    for (const id of pending) if (!statuses.has(id)) statuses.set(id, 'idle');
    const next = new Map<string, SidebarActivity>();
    for (const [id, status] of statuses) {
      const activity = status === 'idle' || status === 'completed' ? pending.has(id) ? 'completed' : 'idle' : status;
      if (activity !== 'idle') next.set(id, activity);
    }
    if (next.size !== previous.size || [...next].some(([id, status]) => previous.get(id) !== status)) previous = next;
    return previous;
  };
}
