export interface RuntimeBlocker {
  reason: 'command' | 'unknown' | 'turn' | 'agent' | 'queue' | 'goal' | 'cron' | 'remote' | 'operation' | 'failed' | 'side-question';
  runtimeId?: string;
  sessionId?: string;
  count?: number;
}

export interface ProviderUpdate {
  status: 'applied' | 'waiting' | 'applying' | 'failed';
  savedVersion: number;
  appliedVersion: number;
  projectedVersion?: number;
  impact: 'none' | 'display' | 'catalog' | 'routing';
  blockers: RuntimeBlocker[];
}

export interface RuntimeTaskTarget {
  runtimeId: string;
  sessionId: string;
  hostId: string;
  taskId: string;
}

export type RuntimeTaskAction = 'logs' | 'stop' | 'restart';
export interface RuntimeTask extends RuntimeTaskTarget {
  label: string;
  startedAt: number;
  status: 'running' | 'stopped' | 'exited';
  ports?: number[];
  memoryBytes?: number;
  cpuPercent?: number;
  actions: RuntimeTaskAction[];
}

export interface RuntimeTaskSession {
  runtimeId: string;
  sessionId: string;
  workspace: string;
  title: string;
  phase: 'idle' | 'running' | 'unknown';
  blockers: RuntimeBlocker[];
  commandCount?: number;
  providerVersion?: number;
  tasks: RuntimeTask[];
}

export interface RuntimeTaskReport {
  sessions: RuntimeTaskSession[];
  provider: ProviderUpdate;
  services?: ManagedRuntimeService[];
}

export interface ManagedRuntimeService {
  icon?: import('./capabilities').CapabilityPluginIcon;
  desktopIcon?: import('./capabilities').PluginDesktop['icon'];
  taskId: string;
  pluginId: string;
  startedAt: number;
  port: number;
}

export function sameManagedService(a: ManagedRuntimeService, b: ManagedRuntimeService): boolean {
  return a.taskId === b.taskId && a.pluginId === b.pluginId && a.startedAt === b.startedAt && a.port === b.port;
}
