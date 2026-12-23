import { sshId, type SshActionReceipt, type SshSessionState } from './ssh-workspace';

export type SshActionIntent = { kind: 'submit' } | { kind: 'stop' } | { kind: 'model' | 'configure' } | { kind: 'plan'; enabled: boolean } |
  { kind: 'approve'; requestId: string; approvalTurnId: string };
export type SshPendingAction = {
  id: string; epoch: string; intent: SshActionIntent; turnId: string | null; revision: number;
  result: 'sending' | 'received' | 'uncertain'; resultTurnId?: string;
};
export const sshJournalKey = 'dfsc.ssh.pending-actions.v1';
export const sshJournalLimit = 64;
export const sshActionKey = (scope: string, kind: SshActionIntent['kind']) => `${scope}:${kind === 'stop' ? 'stop' : 'turn'}`;

function intent(value: unknown): SshActionIntent | undefined {
  if (!value || typeof value !== 'object' || !('kind' in value)) return;
  if (value.kind === 'submit' || value.kind === 'stop' || value.kind === 'model' || value.kind === 'configure') return { kind: value.kind };
  if (value.kind === 'plan' && 'enabled' in value && typeof value.enabled === 'boolean') return { kind: value.kind, enabled: value.enabled };
  if (value.kind === 'approve' && 'requestId' in value && typeof value.requestId === 'string' && sshId.test(value.requestId)
    && 'approvalTurnId' in value && typeof value.approvalTurnId === 'string' && sshId.test(value.approvalTurnId))
    return { kind: value.kind, requestId: value.requestId, approvalTurnId: value.approvalTurnId };
}

export function encodeSshActionJournal(entries: ReadonlyMap<string, SshPendingAction>) {
  return JSON.stringify([...entries].map(([key, action]) => [key, {
    id: action.id, epoch: action.epoch, intent: intent(action.intent), turnId: action.turnId, revision: action.revision,
  }]));
}

export function restoreSshActionJournal(raw: string | null) {
  const actions = new Map<string, SshPendingAction>();
  try {
    const rows = JSON.parse(raw ?? 'null');
    if (!Array.isArray(rows) || rows.length > sshJournalLimit) return actions;
    for (const row of rows) {
      if (!Array.isArray(row) || typeof row[0] !== 'string' || row[0].length > 460) continue;
      const [key, saved] = row;
      const scope = key.slice(0, key.lastIndexOf(':'));
      let ids: unknown;
      try { ids = JSON.parse(scope); } catch { continue; }
      if (!Array.isArray(ids) || ids.length !== 3 || ids.some(id => typeof id !== 'string' || !id || id.length > 128)) continue;
      const op = intent(saved?.intent);
      if (!op || key !== sshActionKey(scope, op.kind) || typeof saved.id !== 'string' || !sshId.test(saved.id)
        || typeof saved.epoch !== 'string' || !sshId.test(saved.epoch)
        || (saved.turnId !== null && (typeof saved.turnId !== 'string' || !sshId.test(saved.turnId)))
        || !Number.isSafeInteger(saved.revision) || saved.revision < 0) continue;
      actions.set(key, { id: saved.id, epoch: saved.epoch, intent: op, turnId: saved.turnId, revision: saved.revision, result: 'uncertain' });
    }
  } catch { /* Unreadable entries cannot authorize a write. */ }
  return actions;
}

export function sshTurnBusy(state?: SshSessionState) { return state?.status === 'running' || state?.status === 'waiting'; }

export function sshActionProgress(pending: SshPendingAction, receipt: SshActionReceipt | null, state: SshSessionState, epoch: string) {
  if (pending.epoch !== epoch || pending.result === 'sending') return 'waiting';
  if (receipt?.status === 'rejected') return 'rejected';
  const { intent } = pending;
  const delivered = receipt?.status === 'delivered' || receipt?.status === 'completed';
  if (intent.kind === 'submit') {
    // A submit acknowledgement only reserves the turn. Delivery needs a native receipt.
    const turn = receipt?.turnId;
    return turn && state.revision > pending.revision && delivered &&
      (!pending.resultTurnId || turn === pending.resultTurnId) ? 'settled' : 'waiting';
  }
  if (intent.kind === 'approve') {
    const gone = !state.approvals.some(item => item.turnId === intent.approvalTurnId && item.request.id === intent.requestId);
    return gone && (pending.result === 'received' || delivered || receipt?.status === 'dispatched') ? 'settled' : 'waiting';
  }
  if (pending.result !== 'received' && !delivered) return 'waiting';
  if (intent.kind === 'model' || intent.kind === 'configure') return state.revision > pending.revision ? 'settled' : 'waiting';
  if (intent.kind === 'stop') return !sshTurnBusy(state) || state.turnId !== pending.turnId ? 'settled' : 'waiting';
  return intent.kind === 'plan' && Boolean(state.launch?.plan) === intent.enabled ? 'settled' : 'waiting';
}

// These errors precede the corresponding mutation. Other failures need a receipt or explicit acknowledgement.
const preDispatchErrors = new Set([
  'SSH_CLIENT_BUSY', 'SSH_INVALID_REQUEST', 'SSH_REQUEST_BUSY', 'SSH_REQUEST_TOO_LARGE',
  'action-conflict', 'busy', 'expired', 'host-limit', 'invalid', 'permission', 'stale-host', 'stale-turn',
  'storage', 'unavailable', 'unknown-session', 'unmounted', 'unsupported',
]);
export function sshErrorCode(error: unknown) {
  return (error instanceof Error ? error.message : String(error))
    .replace(/^Error invoking remote method ['"]desktop-ssh['"]:\s*(?:Error:\s*)?/, '');
}
export function sshRejectedBeforeDispatch(error: unknown) { return preDispatchErrors.has(sshErrorCode(error)); }
