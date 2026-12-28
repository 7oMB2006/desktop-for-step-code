import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSshTerminalInput } from '../src/ssh-terminal-input';
import type { SshTerminalSnapshot } from '../src/ssh-workspace';

const terminalId = 'test-terminal';
const snapshot = (inputSeq: number): SshTerminalSnapshot => ({
  id: terminalId, inputSeq, cwd: '/test/project', title: 'Shell', status: 'running', cols: 80, rows: 24, chunks: [],
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('SSH terminal input is serialized without regressing sequence on a lagging list', async () => {
  const read = deferred<SshTerminalSnapshot[]>();
  const sent: [number, string][] = [];
  const input = createSshTerminalInput(() => read.promise, async (id, seq, data) => {
    assert.equal(id, terminalId);
    sent.push([seq, data]);
  }, () => assert.fail('valid input should be confirmed'));
  const dispose = input.activate();
  input.remember(snapshot(8));
  const listing = input.list();
  await Promise.all([input.write(terminalId, 'a'), input.write(terminalId, 'b')]);
  read.resolve([snapshot(8)]);
  await listing;
  await input.write(terminalId, 'c');
  assert.deepEqual(sent, [[9, 'a'], [10, 'b'], [11, 'c']]);
  dispose();
});

test('unconfirmed SSH terminal input is never retried; only a fresh list resumes new input', async () => {
  const lost = deferred<void>();
  const oldList = deferred<SshTerminalSnapshot[]>();
  const newList = deferred<SshTerminalSnapshot[]>();
  const sent: [number, string][] = [];
  let reads = 0;
  let warnings = 0;
  const input = createSshTerminalInput(() => ++reads === 1 ? oldList.promise : newList.promise,
    async (_id, seq, data) => { sent.push([seq, data]); if (seq === 1) await lost.promise; },
    () => { warnings++; });
  const dispose = input.activate();
  input.remember(snapshot(0));
  const stale = input.list();
  const first = input.write(terminalId, 'a');
  const queued = input.write(terminalId, 'must not send');
  lost.reject(new Error('lost SSH reply'));
  await Promise.all([first, queued]);
  assert.deepEqual(sent, [[1, 'a']]);
  assert.equal(reads, 2);
  assert.equal(warnings, 1);
  oldList.resolve([snapshot(0)]);
  await stale;
  await input.write(terminalId, 'still blocked');
  assert.deepEqual(sent, [[1, 'a']]);
  newList.resolve([snapshot(3)]);
  await input.list();
  await input.write(terminalId, 'new input');
  assert.deepEqual(sent, [[1, 'a'], [4, 'new input']]);
  dispose();
});

test('detaching the SSH terminal discards queued input without acquiring a new listing', async () => {
  const lost = deferred<void>();
  const sent: string[] = [];
  const input = createSshTerminalInput(async () => assert.fail('a detached terminal must not read back'),
    async (_id, _seq, data) => { sent.push(data); await lost.promise; },
    () => assert.fail('a stale response must not report into the current workspace'));
  const dispose = input.activate();
  input.remember(snapshot(0));
  const first = input.write(terminalId, 'a');
  const queued = input.write(terminalId, 'must not send');
  dispose();
  lost.reject(new Error('disconnected'));
  await Promise.all([first, queued]);
  assert.deepEqual(sent, ['a']);
});
