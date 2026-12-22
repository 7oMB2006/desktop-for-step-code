import assert from 'node:assert/strict';
import test from 'node:test';
import { WorkerDispatches, type WorkerTurn } from '../electron/worker-dispatch';

function fixture() {
  const calls: string[][] = [];
  const turn: WorkerTurn = {
    sessionId: 'session', turn: 'turn-1', current: () => true,
    interrupt: async (...args) => { calls.push(args); return true; },
  };
  return { dispatches: new WorkerDispatches(), turn, calls };
}

test('a rejected overlapping prompt never acquires cancellation authority', async () => {
  const { dispatches, turn, calls } = fixture();
  dispatches.admit(1, 'a', turn);
  assert.throws(() => dispatches.admit(2, 'b', turn), /unavailable/);
  assert.equal(await dispatches.cancelRequest(2), 'stale');
  assert.equal(await dispatches.cancelRequest('1'), 'stale');
  assert.equal(await dispatches.cancelAttempt('session', 'b'), 'stale');
  assert.equal(await new WorkerDispatches().cancelRequest(1), 'stale');
  assert.deepEqual(calls, []);
});

test('request and task cancellation share one exact native interruption', async () => {
  const { dispatches, turn, calls } = fixture();
  const settle = dispatches.admit(1, 'a', turn);
  assert.deepEqual(await Promise.all([dispatches.cancelRequest(1), dispatches.cancelAttempt('session', 'a')]),
    ['stopped', 'stopped']);
  assert.deepEqual(calls, [['session', 'turn-1']]);
  assert.throws(() => dispatches.admit(2, 'b', turn), /unavailable/);
  settle();
  dispatches.admit(2, 'b', { ...turn, turn: 'turn-2' });
  settle();
  assert.equal(await dispatches.cancelRequest(1), 'stale');
  assert.equal(await dispatches.cancelAttempt('session', 'a'), 'stale');
  assert.equal(await dispatches.cancelRequest(2), 'stopped');
  assert.deepEqual(calls.at(-1), ['session', 'turn-2']);
});

test('settlement, transport revocation or loss of ownership beats a pending cancellation', async () => {
  for (const action of ['settle', 'revoke', 'transfer']) {
    const { dispatches, turn, calls } = fixture();
    let current = true;
    const settle = dispatches.admit(0, 'a', { ...turn, current: () => current });
    const result = dispatches.cancelRequest(0);
    if (action === 'settle') settle();
    if (action === 'transfer') current = false;
    if (action === 'revoke') dispatches.revoke();
    assert.equal(await result, 'stale');
    assert.deepEqual(calls, []);
  }
});

test('unknown interrupt outcome neither releases the reservation nor retries', async () => {
  const { dispatches, turn } = fixture();
  let attempts = 0;
  dispatches.admit(1, 'a', { ...turn, interrupt: async () => { attempts++; throw new Error('timeout'); } });
  assert.equal(await dispatches.cancelRequest(1), 'unconfirmed');
  assert.equal(await dispatches.cancelRequest(1), 'unconfirmed');
  assert.equal(attempts, 1);
  assert.throws(() => dispatches.admit(2, 'b', turn), /unavailable/);
});
