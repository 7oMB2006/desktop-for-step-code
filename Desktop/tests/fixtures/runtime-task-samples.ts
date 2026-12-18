import type { RuntimeTaskReport } from '../../src/runtime-tasks';

export function previewTasks(mode: string) {
  const start = Date.now() - 247000;
  const report: RuntimeTaskReport = {
    provider: { status: mode === 'waiting' || mode === 'failed' ? mode : 'applied',
      savedVersion: 3, appliedVersion: mode === 'waiting' ? 2 : 3, impact: 'catalog',
      blockers: mode === 'waiting' ? [{ reason: 'command', count: 1, runtimeId: 'app' }] : [] },
    services: mode === 'empty' ? [] : [{ pluginId: 'local-docs', taskId: 'docs', port: 4173, startedAt: start - 542000 }],
    sessions: mode === 'empty' ? [] : [{
      runtimeId: 'app', sessionId: 'main', title: '预览项目首页', workspace: 'D:\\Desktop For Step Code',
      phase: 'idle', blockers: [], commandCount: 1, tasks: [{
        sessionId: 'main', runtimeId: 'app', hostId: 'host', taskId: '36a78cd2-28c0', startedAt: start,
        label: 'Background command', status: 'running', ports: [5173], memoryBytes: 138412032, cpuPercent: 1.3, actions: ['logs', 'stop'],
      }],
    }],
  };
  Object.assign(window, { desktop: {
    runtimeTasks: async () => structuredClone(report),
    managedTaskAction: async (id: string, action: string) => {
      if (action === 'stop') report.services = [];
      else report.services = [{ ...report.services![0], taskId: id + '-next', startedAt: Date.now() }];
    },
    runtimeTaskAction: async (_: unknown, action: string) => {
      const session = report.sessions[0], task = session.tasks[0];
      if (action === 'logs') return { logs: `${new Date(start).toISOString()} started` };
      task.status = 'stopped'; task.actions = ['logs']; session.commandCount = 0;
      if (report.provider.status === 'waiting') report.provider.status = 'applied';
      return {};
    },
    retryProviderSettings: async () => { report.provider.status = 'applied'; },
  } });
}
