import { randomUUID } from 'node:crypto';
import type { SessionRuntime } from '../electron/session-runtimes';
import type { RuntimeStartup } from '../src/runtime-startup';

export function ownershipStartup(worker: SessionRuntime, read: () => { name: string; status: string }[] | undefined) {
  const startup: RuntimeStartup = {
    protocol: 1, sessionId: worker.state!.sessionId!, runtimeId: worker.id, startupEpoch: randomUUID(),
    configurationRevision: randomUUID(), targetBound: true, modelReady: true, cleanupConfirmed: true,
    discovery: 'ready', catalogRevision: 1, coreReadyAt: 1, tools: [],
  };
  worker.startup = startup;
  worker.startupConfigurationRevision = startup.configurationRevision;
  return () => {
    const rows = read();
    return rows && { ...startup, tools: rows.map(row => ({ ...row, toolCount: 0, startedAt: 1 })) };
  };
}
