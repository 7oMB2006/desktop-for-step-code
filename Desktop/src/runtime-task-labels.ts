import type { RuntimeBlocker } from './runtime-tasks';

export function runtimeTaskLabel(label: string, language: string): string {
  return label === 'Background command' && language === 'zh' ? '后台命令' : label;
}

export function runtimeTaskDuration(startedAt: number, now: number, language: string): string {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const remaining = seconds % 60;
  return language === 'zh'
    ? `${hours ? `${hours}小时 ` : ''}${minutes ? `${minutes}分 ` : ''}${remaining}秒`
    : `${hours ? `${hours}h ` : ''}${minutes ? `${minutes}m ` : ''}${remaining}s`;
}

export function runtimeTaskEvents(logs: string, language: string): string[] {
  const labels: Record<string, [string, string]> = {
    started: ['已启动', 'Started'],
    'stop requested': ['已请求停止', 'Stop requested'],
    stopped: ['已停止', 'Stopped'],
    exited: ['已退出', 'Exited'],
  };
  return logs.split('\n').filter(Boolean).map(line => {
    const match = /^(\S+) (started|stop requested|stopped|exited)$/.exec(line);
    if (!match) return line;
    const date = new Date(match[1]);
    const time = Number.isNaN(date.getTime()) ? match[1] : date.toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US');
    return `${time} · ${labels[match[2]][language === 'zh' ? 0 : 1]}`;
  });
}

export function runtimeBlockerLabel(blocker: RuntimeBlocker, language: string): string {
  const zh = language === 'zh';
  const labels: Record<RuntimeBlocker['reason'], [string, string]> = {
    command: ['后台命令仍在运行', 'Background commands are running'],
    unknown: ['运行状态无法核验', 'Runtime state could not be verified'],
    turn: ['会话正在生成', 'A conversation turn is running'],
    agent: ['后台代理仍在运行', 'A background agent is running'],
    queue: ['存在待处理消息', 'Messages are queued'],
    goal: ['目标仍在运行', 'A goal is active'],
    cron: ['定时任务占用运行时', 'A scheduled task owns the runtime'],
    remote: ['远程连接占用运行时', 'A remote connection owns the runtime'],
    operation: ['其他操作正在进行', 'Another operation is in progress'],
    failed: ['应用配置失败', 'Applying the configuration failed'],
    'side-question': ['侧边提问正在进行', 'A side question is running'],
  };
  const label = labels[blocker.reason]?.[zh ? 0 : 1] ?? (zh ? '原因未知' : 'Unknown reason');
  return blocker.count === undefined ? label : `${label} (${blocker.count})`;
}
