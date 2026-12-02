import type { Preferences, RuntimeEvent } from '../src/contracts';
import { notificationPreferences } from '../src/notification-preferences';
import type { SessionRuntime } from './session-runtimes';

type Kind = 'approval' | 'completion';
export type HookNotificationOutcome = 'requested' | 'suppressed' | 'unsupported' | 'failed' | 'deduplicated';
export interface NativeNotice {
  once(event: 'click' | 'failed', listener: () => void): unknown;
  on(event: 'close', listener: (details: { reason?: string }) => void): unknown;
  show(): void;
  close(): void;
}
interface Entry {
  notice: NativeNotice; kind: Kind; sessionId: string; runtimeId: string; requestId?: string;
  hookOnly?: boolean;
  hookActivity?: boolean;
}

export class DesktopNotifications {
  private entries = new Map<string, Entry>();
  private seenRequests = new Map<string, Set<string>>();
  private completionAttempts = new Map<string, Exclude<HookNotificationOutcome, 'deduplicated'>>();
  constructor(private options: {
    preferences: () => Preferences;
    workers: () => ReadonlyMap<string, SessionRuntime>;
    foreground: (sessionId: string) => boolean;
    create: (options: { title: string; body: string; silent: true }) => NativeNotice | undefined;
    open: (sessionId: string, kind: Kind) => void;
  }) {}

  handle(event: RuntimeEvent) {
    if (!['desktop_task_completed', 'desktop_runtimes', 'agent_start', 'desktop_exit',
      'desktop_ui_expired', 'extension_ui_request'].includes(event.type)) return;
    this.sync();
    const worker = this.options.workers().get(event.runtimeId);
    const sessionId = worker?.state?.sessionId;
    if (!worker || !sessionId) return;
    if (event.type === 'desktop_task_completed') {
      if (event.desktopHookRunId) {
        if (event.sessionId !== sessionId || this.completionAttempts.has(event.desktopHookRunId)) return;
        if (notificationPreferences(this.options.preferences()).completionNotifications)
          this.recordCompletion(event.desktopHookRunId, this.show('completion', worker.id, sessionId));
      } else this.show('completion', worker.id, sessionId);
    } else if (event.type === 'extension_ui_request' && worker.pendingUI.has(event.id)) {
      const seen = this.seenRequests.get(worker.id) ?? new Set<string>();
      this.seenRequests.set(worker.id, seen);
      if (seen.has(event.id)) return;
      seen.add(event.id);
      this.show('approval', worker.id, sessionId, event.id);
    }
  }

  hookCompletion(runtimeId: string, sessionId: string, runId: string): HookNotificationOutcome {
    const worker = this.options.workers().get(runtimeId);
    if (!worker || worker.status !== 'connected' || worker.state?.sessionId !== sessionId || worker.runActive)
      return 'suppressed';
    const prior = this.completionAttempts.get(runId);
    if (prior) return prior === 'requested' ? 'deduplicated' : prior;
    const result = this.show('completion', runtimeId, sessionId, undefined, true);
    this.recordCompletion(runId, result);
    return result;
  }

  hookActivity(runtimeId: string, sessionId: string, eventId: string): HookNotificationOutcome {
    const worker = this.options.workers().get(runtimeId);
    if (!worker || worker.status !== 'connected' || worker.state?.sessionId !== sessionId) return 'suppressed';
    if (this.completionAttempts.has(eventId)) return 'deduplicated';
    const result = this.show('completion', runtimeId, sessionId, undefined, true, true);
    this.recordCompletion(eventId, result);
    return result;
  }

  private recordCompletion(runId: string, result: Exclude<HookNotificationOutcome, 'deduplicated'>) {
    this.completionAttempts.set(runId, result);
    while (this.completionAttempts.size > 256) this.completionAttempts.delete(this.completionAttempts.keys().next().value!);
  }

  sync() {
    const workers = this.options.workers();
    const preferences = notificationPreferences(this.options.preferences());
    for (const [id, seen] of this.seenRequests) {
      const worker = workers.get(id);
      for (const requestId of seen) if (!worker?.pendingUI.has(requestId)) seen.delete(requestId);
      if (!seen.size) this.seenRequests.delete(id);
    }
    for (const [key, entry] of this.entries) {
      const worker = entry.kind === 'approval' ? workers.get(entry.runtimeId)
        : [...workers.values()].find(worker => worker.state?.sessionId === entry.sessionId);
      if (this.options.foreground(entry.sessionId) ||
        (entry.kind === 'approval' ? !preferences.approvalNotifications || worker?.state?.sessionId !== entry.sessionId || !worker.pendingUI.has(entry.requestId!)
          : (!entry.hookOnly && !preferences.completionNotifications) || worker?.runActive && !entry.hookActivity)) this.dismiss(key);
    }
  }

  private dismiss(key: string) {
    const entry = this.entries.get(key);
    this.entries.delete(key);
    try { entry?.notice.close(); } catch {}
  }

  private show(kind: Kind, runtimeId: string, sessionId: string, requestId?: string,
    hookOnly = false, hookActivity = false): Exclude<HookNotificationOutcome, 'deduplicated'> {
    const preferences = this.options.preferences();
    const enabled = notificationPreferences(preferences);
    if (!(kind === 'approval' ? enabled.approvalNotifications : hookOnly || enabled.completionNotifications) ||
      this.options.foreground(sessionId)) return 'suppressed';
    const key = `${kind}:${sessionId}`;
    this.dismiss(key);
    try {
      const zh = preferences.language === 'zh';
      // Never put commands, paths, prompts or reply content on the lock screen.
      const notice = this.options.create({
        title: kind === 'approval' ? (zh ? '需要审批' : 'Approval requested')
          : hookOnly ? (zh ? '任务提醒' : 'Task notification') : (zh ? '任务已完成' : 'Task completed'),
        body: kind === 'approval' ? (zh ? '有一项操作正在等待你的确认。' : 'An operation is waiting for your confirmation.')
          : hookActivity ? (zh ? '\u9879\u76ee Hook \u8bf7\u6c42\u4e86\u4e00\u6761\u684c\u9762\u63d0\u9192\u3002' : 'A project Hook requested a desktop notification.')
          : hookOnly ? (zh ? '本轮已满足桌面提醒条件。' : 'This run met the conditions for a desktop notification.')
          : (zh ? '本轮任务已完成。' : 'This task has finished.'),
        silent: true,
      });
      if (!notice) return 'unsupported';
      const entry: Entry = { notice, kind, sessionId, runtimeId, requestId, hookOnly, hookActivity };
      this.entries.set(key, entry);
      const forget = () => { if (this.entries.get(key) === entry) this.entries.delete(key); };
      notice.once('click', () => {
        if (this.entries.get(key) !== entry) return;
        this.dismiss(key);
        this.options.open(sessionId, kind);
      });
      // Timed-out banners remain actionable in Windows Notification Center.
      notice.on('close', details => { if (details?.reason !== 'timedOut') forget(); });
      notice.once('failed', forget);
      while (this.entries.size > 32) this.dismiss(this.entries.keys().next().value!);
      notice.show();
      return 'requested';
    } catch { this.dismiss(key); return 'failed'; }
  }

  dispose() {
    for (const key of this.entries.keys()) this.dismiss(key);
    this.seenRequests.clear();
    this.completionAttempts.clear();
  }
}
