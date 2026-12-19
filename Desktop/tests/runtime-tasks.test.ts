import assert from 'node:assert/strict';
import test from 'node:test';
import { RuntimeTasks } from '../electron/runtime-tasks';
import { SessionRuntimes, type SessionRuntime } from '../electron/session-runtimes';

const target = { runtimeId: 'r', sessionId: 's', taskId: 't', hostId: 'h' };
function fixture() {
  const pool = new SessionRuntimes(() => {});
  const state = { sessionId: 's', isStreaming: false, isCompacting: false, pendingMessageCount: 0,
    desktopBackgroundCommands: { version: 1, count: 1 } };
  const calls: string[] = [];
  const flags = { supported: true, trusted: true, external: false, locked: false, logs: '2026-01-01T00:00:00.000Z started',
    onState: () => {} };
  const task = { taskId: 't', startedAt: 123, status: 'running', actions: ['logs', 'stop', 'exec'],
    command: 'secret', ports: [8080], memoryBytes: 10, cpuPercent: 0 };
  const worker = { id: 'r', status: 'connected', state, pendingUI: new Map(), messages: [], cwd: 'fixture',
    operations: 0, submissions: 0, busy: false, revision: 1, rpc: { request: async (type: string) => {
      calls.push(type);
      if (type === 'get_state') { flags.onState(); return state; }
      if (type === 'get_desktop_tasks') return { version: 1, hostId: 'h', tasks: [task] };
      return { logs: flags.logs };
    } } } as unknown as SessionRuntime;
  pool.workers.set('r', worker);
  const api = new RuntimeTasks(pool, () => flags.external, () => flags.supported, () => flags.locked, () => flags.trusted);
  return { api, state, flags, worker, calls, pool };
}

test('a slow peer cannot keep obsolete task snapshots or permissions alive', async () => {
  for (const change of ['host', 'revision', 'remote']) {
    const { api, worker, pool, flags, state } = fixture();
    const peer = fixture().worker;
    peer.id = 'slow';
    peer.state = { ...peer.state!, sessionId: 'slow-session' };
    peer.rpc.request = async (type: string) => {
      await new Promise(resolve => setImmediate(resolve));
      if (change === 'host') worker.rpc = fixture().worker.rpc;
      if (change === 'revision') worker.revision++;
      if (change === 'remote') flags.external = true;
      return type === 'get_state' ? { ...state, sessionId: 'slow-session', desktopBackgroundCommands: { version: 1, count: 0 } }
        : { version: 1, hostId: 'slow-host', tasks: [] };
    };
    pool.workers.set(peer.id, peer);
    const reports = await api.sessions();
    assert.equal(reports.find(r => r.runtimeId === 'slow')?.phase, 'idle');
    const owner = reports.find(r => r.runtimeId === 'r');
    if (change === 'host') assert.equal(owner, undefined);
    if (change === 'revision') {
      assert.equal(owner?.phase, 'unknown');
      assert.equal(owner?.commandCount, undefined);
      assert.deepEqual(owner?.tasks, []);
    }
    if (change === 'remote') {
      assert.ok(owner);
      assert.ok(owner.blockers.some(b => b.reason === 'remote'));
      assert.deepEqual(owner.tasks[0].actions, []);
    }
  }
});

test('old hosts expose counts only; unknown state is never idle', async () => {
  const { api, state, flags, calls } = fixture();
  flags.supported = false;
  const [owner] = await api.sessions();
  assert.equal(owner.commandCount, 1);
  assert.deepEqual(owner.tasks, []);
  await assert.rejects(api.act(target, 'stop'), /task:unavailable/);
  assert.deepEqual(calls, ['get_state']);
  state.desktopBackgroundCommands.version = 2;
  assert.equal((await api.sessions())[0].phase, 'unknown');
});

test('task snapshot and lifecycle log use allowlists', async () => {
  const { api, flags } = fixture();
  const [owner] = await api.sessions();
  assert.equal(owner.phase, 'idle');
  assert.equal(JSON.stringify(owner).includes('secret'), false);
  assert.deepEqual(owner.tasks[0].actions, ['logs', 'stop']);
  assert.deepEqual(owner.tasks[0].ports, [8080]);
  flags.trusted = false;
  assert.deepEqual((await api.sessions())[0].tasks[0].actions, ['logs']);
  await assert.rejects(api.act(target, 'stop'), /task:unavailable/);
  assert.deepEqual(await api.act(target, 'logs'), { logs: flags.logs });
  flags.logs += '\nsecret';
  await assert.rejects(api.act(target, 'logs'), /task:unavailable/);
});

test('stale identities, concurrent actions and late transfer cannot dispatch a stop', async () => {
  const { api, flags, worker, calls } = fixture();
  for (const key of Object.keys(target))
    await assert.rejects(api.act({ ...target, [key]: 'obsolete' }, 'stop'), /task:unavailable/);
  flags.onState = () => { flags.external = true; };
  const pending = api.act(target, 'stop');
  await Promise.all([assert.rejects(api.act(target, 'stop')), assert.rejects(pending)]);
  assert.equal(calls.includes('desktop_task_action'), false);
  assert.equal(worker.operations, 0);
  assert.equal(worker.mutating, false);
});

test('a reloaded task manager cannot complete an earlier stop confirmation', async () => {
  const { api, flags, calls } = fixture();
  let current = true;
  flags.onState = () => { current = false; };
  await assert.rejects(api.act(target, 'stop', () => current), /task:unavailable/);
  assert.equal(calls.includes('desktop_task_action'), false);
});

test('goal, cron, count mismatch, streaming and malformed idle state block task actions', async () => {
  for (const change of [{ launch: { goal: { status: 'active' } } }, { cron: { status: 'unavailable' } },
    { remoteAttached: true }, { queued: true }, { btwActive: true }]) {
    const { api, worker } = fixture();
    Object.assign(worker, change);
    assert.deepEqual((await api.sessions())[0].tasks[0].actions, []);
    await assert.rejects(api.act(target, 'stop'));
  }
  for (const change of [{ desktopBackgroundCommands: { version: 1, count: 2 } },
    { isStreaming: true }, { isCompacting: undefined }, { pendingMessageCount: -1 }]) {
    const { api, state, calls } = fixture();
    Object.assign(state, change);
    await assert.rejects(api.act(target, 'stop'));
    assert.equal(calls.includes('desktop_task_action'), false);
  }
});
