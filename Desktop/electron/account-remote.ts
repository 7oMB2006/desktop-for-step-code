import type { RemoteMaintenanceLease, RemoteManager } from './remote-manager-core';
import type { SessionRuntime } from './session-runtimes';
import type { AccountRemoteReason } from '../src/account-remote';

type Remote = Pick<RemoteManager, 'accountChangeBlocker' | 'maintenanceBlocker' | 'pauseForMaintenance' | 'requireAccountReselection'>;
type Target = { worker: SessionRuntime; name: string };

function blocked(reason: AccountRemoteReason, name = '') {
  return new Error(`account-remote:${reason}:${encodeURIComponent(name.slice(0, 120).replace(/[\uD800-\uDFFF]/gu, '\uFFFD'))}`);
}

export async function pauseRemoteForAccountChange(
  targets: Target[], remote: Remote, preflight: () => Promise<void>, verifyPaused: () => Promise<void>,
) {
  function check(target: Target) {
    const { worker } = target;
    if (!worker.remoteAttached) return;
    if (worker.pendingUI.size || worker.runActive || worker.state?.isStreaming || worker.state?.isCompacting)
      throw blocked('remote-task-active', target.name);
    const reason = remote.maintenanceBlocker(worker);
    if (reason) throw blocked(reason, target.name);
    if (worker.queued || worker.submissions || worker.state?.pendingMessageCount)
      throw blocked('remote-input-pending', target.name);
    if (worker.busy) throw blocked('remote-task-active', target.name);
  }
  function checkRemote() {
    targets.forEach(check);
    const reason = remote.accountChangeBlocker();
    if (reason) throw blocked(reason);
  }
  checkRemote();
  try { await preflight(); }
  catch {
    checkRemote();
    throw blocked('desktop-busy');
  }
  checkRemote();
  const leases: { target: Target; lease: RemoteMaintenanceLease }[] = [];
  async function finish(restore: boolean) {
    return Promise.all(leases.map(({ target, lease }) => lease.finish(restore ? target.worker : undefined)));
  }
  try {
    for (const target of targets) {
      if (!target.worker.remoteAttached) continue;
      try { leases.push({ target, lease: remote.pauseForMaintenance(target.worker) }); }
      catch { check(target); throw blocked('remote-unavailable', target.name); }
    }
    await Promise.all(leases.map(async ({ target, lease }) => {
      try { await lease.ready; }
      catch { throw blocked('remote-unavailable', target.name); }
    }));
    if (leases.length) {
      try { await verifyPaused(); }
      catch { throw blocked('desktop-busy'); }
    }
  } catch (error) {
    await finish(true);
    throw error;
  }
  return { finish, requireReselection: async () => {
    try { return await remote.requireAccountReselection(); }
    catch { throw blocked('remote-unavailable', targets[0]?.name); }
  } };
}
