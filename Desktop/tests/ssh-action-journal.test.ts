import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeSshActionJournal, restoreSshActionJournal, sshActionKey, sshActionProgress, sshRejectedBeforeDispatch,
  type SshPendingAction } from '../src/ssh-action-journal';
import type { SshApproval, SshSessionState } from '../src/ssh-workspace';

const actionId = '5162838b-d077-489d-99e0-39a51be6c45b';
const epoch = '21c22754-2728-4ac0-96bd-56c7db5e02ef';
const turnId = '32526ca1-bceb-42b6-aa11-3b7346c3cb4f';
const requestId = '53dc86bf-094b-456a-9a14-096d8b9fc4f1';
const approval: SshApproval = { turnId, request: { type: 'extension_ui_request', id: requestId, method: 'confirm' } };
const state: SshSessionState = {
  revision: 12, session: { id: 'session', name: 'Session', projectId: 'project' }, mounted: true, status: 'running',
  turnId, messages: [], approvals: [],
};
const submit: SshPendingAction = { id: actionId, epoch, intent: { kind: 'submit' }, revision: 11, turnId: null, result: 'uncertain' };

test('the journal records no user input or approval answer and restores only a readback intent', () => {
  const scope = JSON.stringify(['host', 'project', 'session']);
  const encoded = encodeSshActionJournal(new Map([
    [sshActionKey(scope, 'approve'), {
      ...submit, result: 'received', resultTurnId: turnId,
      intent: { kind: 'approve', requestId, approvalTurnId: turnId, answer: 'not retained' },
      text: 'not retained',
    } as SshPendingAction],
  ]));
  assert.doesNotMatch(encoded, /not retained|received|resultTurnId/);
  assert.deepEqual(restoreSshActionJournal(encoded).get(sshActionKey(scope, 'approve')), {
    ...submit, intent: { kind: 'approve', requestId, approvalTurnId: turnId },
  });
  const differentSlot = encoded.replace(':turn', ':stop');
  assert.equal(restoreSshActionJournal(differentSlot).size, 0);
  assert.equal(restoreSshActionJournal('not JSON').size, 0);
});

test('submit reservation, dispatch, and host restart do not prove native delivery', () => {
  const received: SshPendingAction = { ...submit, result: 'received', resultTurnId: turnId };
  for (const status of ['accepted', 'dispatched', 'unknown'] as const)
    assert.equal(sshActionProgress(received, { status, turnId }, state, epoch), 'waiting');
  assert.equal(sshActionProgress(received, { status: 'delivered', turnId }, state, 'old epoch'), 'waiting');
  assert.equal(sshActionProgress(received, { status: 'delivered', turnId }, { ...state, revision: 11 }, epoch), 'waiting');
  assert.equal(sshActionProgress(received, { status: 'delivered', turnId: actionId }, state, epoch), 'waiting');
  assert.equal(sshActionProgress(received, { status: 'delivered', turnId }, state, epoch), 'settled');
  assert.equal(sshActionProgress(received, { status: 'rejected', turnId }, state, epoch), 'rejected');
});

test('approval readback requires both remote dispatch evidence and disappearance of the exact token', () => {
  const pending: SshPendingAction = { ...submit, turnId, intent: { kind: 'approve', requestId, approvalTurnId: turnId } };
  assert.equal(sshActionProgress(pending, { status: 'dispatched' }, { ...state, approvals: [approval] }, epoch), 'waiting');
  assert.equal(sshActionProgress(pending, null, state, epoch), 'waiting');
  assert.equal(sshActionProgress(pending, { status: 'dispatched' }, state, epoch), 'settled');
  assert.equal(sshActionProgress(pending, { status: 'unknown' }, state, epoch), 'waiting');
});

test('stop resolves against authoritative settled state and definite rejects do not require a retry', () => {
  const pending: SshPendingAction = { ...submit, turnId, intent: { kind: 'stop' } };
  assert.equal(sshActionProgress(pending, { status: 'completed' }, state, epoch), 'waiting');
  assert.equal(sshActionProgress(pending, { status: 'completed' }, { ...state, status: 'interrupted' }, epoch), 'settled');
  assert.equal(sshRejectedBeforeDispatch(new Error("Error invoking remote method 'desktop-ssh': Error: stale-turn")), true);
  assert.equal(sshRejectedBeforeDispatch(new Error('SSH_REQUEST_TIMEOUT')), false);
  assert.equal(sshRejectedBeforeDispatch(new Error('unconfirmed')), false);
});
