export type AccountRemoteReason = 'remote-input-pending' | 'remote-task-active' | 'remote-unavailable' | 'remote-paused' | 'desktop-busy';
export type AccountChangeResult = { remotePaused: boolean };

export function accountRemoteError(error: unknown): { reason: AccountRemoteReason; name: string } | undefined {
  const match = String(error instanceof Error ? error.message : error)
    .match(/\baccount-remote:(remote-input-pending|remote-task-active|remote-unavailable|remote-paused|desktop-busy):([^\s]*)$/u);
  if (!match) return;
  try { return { reason: match[1] as AccountRemoteReason, name: decodeURIComponent(match[2]) }; }
  catch { return; }
}
