import type { RuntimeUpdateLease, RuntimeUpdateTarget, SessionRuntimes, WorkerTransport } from './session-runtimes';
import { runtimeUpdateTarget } from './session-runtimes';

export type PluginHolding = 'clear' | 'held' | 'starting' | 'cleanup-unconfirmed' | 'unknown';
const uncertainReloads = new WeakMap<WorkerTransport, Set<string>>();

export function markPluginReloadUnconfirmed(rpc: WorkerTransport, id: string) {
  const ids = uncertainReloads.get(rpc) ?? new Set<string>();
  ids.add(id);
  uncertainReloads.set(rpc, ids);
}

export async function inspectPluginHolding(pool: SessionRuntimes, target: RuntimeUpdateTarget, id: string): Promise<PluginHolding> {
  const { worker, rpc } = target;
  const connected = () => pool.isUpdateTargetCurrent(target) && worker.status === 'connected';
  if (!connected() || !target.sessionId || !target.epoch) return 'unknown';
  if (uncertainReloads.get(rpc)?.has(id)) return 'cleanup-unconfirmed';
  const read = async () => {
    const state = await pool.readStartup(worker);
    if (!connected() || !state?.targetBound || state.discovery !== 'ready') return;
    const tools = state.tools.filter(tool => tool.name.startsWith(`${id}__`));
    const holding: PluginHolding = tools.some(tool => tool.status === 'connecting' || tool.status === 'pending') ? 'starting'
      : tools.some(tool => tool.status === 'connected') ? 'held'
      : tools.some(tool => tool.status === 'failed' || tool.cleanupConfirmed === false) ? 'cleanup-unconfirmed'
      : state.cleanupConfirmed ? 'clear' : 'unknown';
    return { holding, state };
  };
  try {
    const before = await read();
    if (before?.holding !== 'cleanup-unconfirmed') return before?.holding ?? 'unknown';
    // A failed MCP handshake is not process-tree evidence. Only clear a failure
    // once the native state is safe and the Windows Job has no payload child.
    if (!before.state.cleanupConfirmed || !await rpc.hasNoJobPayload?.()) return before.holding;
    const after = await read();
    if (after?.holding === before.holding && after.state.cleanupConfirmed
      && after.state.catalogRevision === before.state.catalogRevision) return 'clear';
    return after?.holding ?? 'unknown';
  } catch { return 'unknown'; }
}

export async function assertPluginUnused(id: string, pool: SessionRuntimes, leases: readonly RuntimeUpdateLease[] = []) {
  if (pool.hasUnreleasedTransports) throw new Error('capability:runtime-cleanup-unconfirmed');
  const released = new Set(leases.map(lease => {
    if (!pool.isReleasedForUpdate(lease)) throw new Error('capability:release-unconfirmed');
    return lease.worker;
  }));
  const targets = [...pool.workers.values()].map(runtimeUpdateTarget);
  const holds = await Promise.all(targets.map(target =>
    released.has(target.worker) ? 'clear' : inspectPluginHolding(pool, target, id)));
  if (pool.hasUnreleasedTransports) throw new Error('capability:runtime-cleanup-unconfirmed');
  if (targets.length !== pool.workers.size || targets.some(target => !pool.isUpdateTargetCurrent(target))
    || leases.some(lease => !pool.isReleasedForUpdate(lease))) throw new Error('capability:runtime-changed');
  if (holds.includes('unknown')) throw new Error('capability:runtime-ownership-unknown');
  if (holds.includes('starting')) throw new Error('capability:runtime-plugin-starting');
  if (holds.includes('cleanup-unconfirmed')) throw new Error('capability:runtime-cleanup-unconfirmed');
  if (holds.includes('held')) throw new Error('capability:resource-in-use');
}
