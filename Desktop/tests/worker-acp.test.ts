import assert from 'node:assert/strict';
import test from 'node:test';
import { WorkerAcp, type AcpHost } from '../electron/worker-acp';

function expectError(response: Awaited<ReturnType<WorkerAcp['receive']>>, code: number) {
  assert.ok(response && 'error' in response);
  assert.equal(response.error.code, code);
}

async function fixture(run: AcpHost['run']) {
  const events: object[] = [];
  const acp = new WorkerAcp({ checkDirectory: async cwd => { assert.equal(cwd, '/repo'); return 'explorer'; }, run }, e => events.push(e));
  const rpc = (method: string, params: object, id?: number) => acp.receive({ jsonrpc: '2.0', method, id, params });
  assert.deepEqual(await rpc('initialize', { protocolVersion: 1 }, 0), { id: 0, jsonrpc: '2.0',
    result: { protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: {} }, authMethods: [] } });
  expectError(await rpc('session/new', { cwd: '/repo', mcpServers: [{}] }, 1), -32602);
  expectError(await rpc('session/new', { cwd: '/other', mcpServers: [] }, 2), -32000);
  const opened = await rpc('session/new', { cwd: '/repo', mcpServers: [] }, 3);
  assert.ok(opened && 'result' in opened && 'sessionId' in opened.result);
  const sessionId = opened.result.sessionId;
  const prompt = (id: number, text = 'inspect') => rpc('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }, id);
  return { rpc, prompt, events, sessionId };
}

test('ACP exposes authorized routes, allows correction before admission and reports checkpoints', async () => {
  const routes = [{ id: 'custom', efforts: ['high'] }];
  const checkpoint = { state: 'needs_decision', reason: 'time' };
  const acp = new WorkerAcp({ routes: async () => routes, checkDirectory: async () => 'explorer',
    async run(op) {
      if (op.route !== 'custom') throw new Error('not-submitted:worker:scope');
      assert.equal(op.effort, 'high');
      return { taskId: 'task', attemptId: 'attempt', stopReason: 'end_turn', checkpoint };
    } }, () => {});
  const rpc = (id: number, method: string, params: object) => acp.receive({ jsonrpc: '2.0', id, method, params });
  const init = await rpc(1, 'initialize', { protocolVersion: 1, _meta: { 'dfsc.dev/routes': 1 } }) as any;
  assert.deepEqual(init.result._meta['dfsc.dev/routes'], routes);
  const opened = await rpc(2, 'session/new', { cwd: '/repo', mcpServers: [] }) as any;
  const params = { sessionId: opened.result.sessionId, prompt: [{ type: 'text', text: 'inspect' }] };
  const refused = await rpc(3, 'session/prompt', params) as any;
  assert.equal(refused.error.message, 'worker:scope; no task submitted');
  const result = await rpc(4, 'session/prompt', { ...params,
    _meta: { 'dfsc.dev/route': 'custom', 'dfsc.dev/effort': 'high' } }) as any;
  assert.deepEqual(result.result._meta['dfsc.dev/checkpoint'], checkpoint);
});

test('ACP forwards the first public title separately from prompt text', async () => {
  let received: unknown;
  const { rpc, sessionId } = await fixture(async op => {
    received = op;
    return { taskId: 'task', attemptId: 'attempt', stopReason: 'end_turn' };
  });
  await rpc('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'private' }],
    _meta: { 'dfsc.dev/title': 'Review CI' } }, 4);
  assert.ok(received && typeof received === 'object' && 'title' in received && 'message' in received);
  assert.equal(received.title, 'Review CI');
  assert.equal(received.message, 'private');
});

test('project creation requires negotiation and a name only, before opening a session', async () => {
  for (const enabled of [false, true]) {
    const calls: string[] = [];
    const acp = new WorkerAcp({
      checkDirectory: async () => 'explorer', run: async () => assert.fail(),
      createProject: async op => { calls.push(op.name); return { cwd: '/repo' }; },
    }, () => {});
    const rpc = (method: string, params: object) => acp.receive({ jsonrpc: '2.0', id: 1, method, params });
    await rpc('initialize', { protocolVersion: 1, _meta: enabled ? { 'dfsc.dev/create-project': 1 } : {} });
    const create = (params: object) => rpc('_dfsc/create_project', params);
    if (!enabled) {
      expectError(await create({ name: 'demo' }), -32601);
      assert.deepEqual(calls, []);
      continue;
    }
    for (const params of [{ name: 'demo', cwd: '/repo' }, { name: '../demo' }, { name: 'NUL' }, { name: 'Key' }])
      expectError(await create(params), -32602);
    assert.deepEqual(await create({ name: 'demo' }), { id: 1, jsonrpc: '2.0', result: { cwd: '/repo' } });
    await rpc('session/new', { cwd: '/repo', mcpServers: [] });
    expectError(await create({ name: 'other' }), -32000);
    assert.deepEqual(calls, ['demo']);
  }
});

test('acceptance is negotiated and bound to the last completed prompt', async () => {
  const ref = { taskId: 'task', attemptId: 'latest' };
  for (const enabled of [false, true]) {
    const calls: object[] = [];
    const acp = new WorkerAcp({
      checkDirectory: async () => 'explorer', restore: async () => assert.fail(),
      run: async () => ({ ...ref, stopReason: 'end_turn' }),
      accept: async op => { calls.push(op); return { ...ref, accepted: true }; },
    }, () => {});
    const rpc = (method: string, params: object) => acp.receive({ jsonrpc: '2.0', id: 1, method, params });
    await rpc('initialize', { protocolVersion: 1, _meta: { 'dfsc.dev/worker-resume': 1, 'dfsc.dev/worker-accept': Number(enabled) } });
    const opened = await rpc('session/new', { cwd: '/repo', mcpServers: [] });
    assert.ok(opened && 'result' in opened && 'sessionId' in opened.result);
    await rpc('session/prompt', { sessionId: opened.result.sessionId, prompt: [{ type: 'text', text: 'inspect' }] });
    if (!enabled) expectError(await rpc('_dfsc/accept', ref), -32601);
    else {
      expectError(await rpc('_dfsc/accept', { ...ref, attemptId: 'old' }), -32602);
      expectError(await rpc('_dfsc/accept', { ...ref, disposition: 'delete' }), -32602);
      await rpc('_dfsc/accept', { ...ref, disposition: 'recycle' });
    }
    assert.deepEqual(calls, enabled ? [{ method: 'accept', ...ref, disposition: 'recycle' }] : []);
  }
});

test('original ACP repairs require negotiation and an explicit workspace, never an isolation fallback', async () => {
  const key = 'dfsc.dev/repair-review', handoff = 'dfsc.dev/worker-handoff';
  for (const negotiated of [false, true]) {
    let dispatched = false;
    const acp = new WorkerAcp({
      async checkDirectory() { throw Error(); }, async restore() { throw Error(); }, async handoff() { throw Error(); },
      async repair() { return {}; },
      async openDirectory(cwd, isolated, repair) {
        assert.equal(cwd, '/repo');
        assert.equal(isolated, false);
        assert.equal(repair, true);
        return { worker: 'repair' };
      },
      async run(op) {
        if (op.method === 'dispatch') {
          assert.equal(op.worker, 'repair');
          assert.deepEqual(op.workspace, { mode: 'direct', cwd: '/repo' });
          dispatched = true;
        }
        return { taskId: 'task', attemptId: 'turn', stopReason: 'end_turn' };
      },
    }, () => {});
    const rpc = (method: string, params: object) => acp.receive({ jsonrpc: '2.0', id: 1, method, params });
    await rpc('initialize', { protocolVersion: 1, _meta: { 'dfsc.dev/worker-resume': 1, [handoff]: 1, [key]: Number(negotiated) } });
    const opened = await rpc('session/new', { cwd: '/repo', mcpServers: [], _meta: { [key]: 'repair', [handoff]: 'direct' } });
    if (!negotiated) expectError(opened, -32602);
    else {
      assert.ok(opened && 'result' in opened && 'sessionId' in opened.result);
      await rpc('session/prompt', { sessionId: opened.result.sessionId, prompt: [{ type: 'text', text: 'fix' }] });
    }
    assert.equal(dispatched, negotiated);
  }
});

test('restoring a repair requires a new repair negotiation, not just a resume receipt', async () => {
  for (const negotiated of [false, true]) {
    const acp = new WorkerAcp({
      async checkDirectory() { throw Error(); }, async openDirectory() { throw Error(); },
      async restore() { return { worker: 'repair', resumeFrom: 'generation' }; },
      async handoff() { throw Error(); }, async repair() { return {}; },
      async run() { throw Error(); },
    }, () => {});
    const rpc = (method: string, params: object) => acp.receive({ jsonrpc: '2.0', id: 1, method, params });
    await rpc('initialize', { protocolVersion: 1, _meta: { 'dfsc.dev/worker-resume': 1,
      'dfsc.dev/worker-handoff': 1, 'dfsc.dev/repair-review': Number(negotiated) } });
    const response = await rpc('_dfsc/resume', { taskId: 'task', attemptId: 'turn', cwd: '/repo' });
    if (negotiated) assert.ok(response && 'result' in response && 'sessionId' in response.result);
    else expectError(response, -32000);
  }
});

test('repair review requires explicit isolated ACP negotiation and matches the session receipt', async () => {
  const key = 'dfsc.dev/repair-review', handoff = 'dfsc.dev/worker-handoff';
  const events: object[] = [];
  const ref = { taskId: 'task', attemptId: 'turn' };
  const acp = new WorkerAcp({
    async checkDirectory() { throw Error(); }, async restore() { throw Error(); }, async handoff() { throw Error(); },
    async isolatedProject(cwd, repair) { assert.equal(cwd, '/repo'); assert.equal(repair, true); return 'project'; },
    async repair(op) { assert.equal(op.method, 'review_edit'); return ref; },
    async run(op, _signal, _emit, _progress, policy) {
      assert.equal(op.method, 'dispatch');
      if (op.method === 'dispatch') {
        assert.equal(op.worker, 'repair');
        assert.deepEqual(op.workspace, { mode: 'isolated', project: 'project' });
      }
      policy?.({ version: 'current' });
      return { ...ref, stopReason: 'end_turn' };
    },
  }, event => events.push(event));
  const rpc = (method: string, params: object) => acp.receive({ jsonrpc: '2.0', id: 1, method, params });
  await rpc('initialize', { protocolVersion: 1, _meta: { 'dfsc.dev/worker-resume': 1, [handoff]: 1, [key]: 1 } });
  const args = { cwd: '/repo', mcpServers: [] };
  expectError(await rpc('session/new', { ...args, _meta: { [key]: 'repair' } }), -32602);
  const opened = await rpc('session/new', { ...args, _meta: { [key]: 'repair', [handoff]: 'isolated' } });
  assert.ok(opened && 'result' in opened && 'sessionId' in opened.result);
  const sessionId = opened.result.sessionId;
  await rpc('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'repair' }] });
  assert.deepEqual(events, [{ jsonrpc: '2.0', method: '_dfsc/policy', params: { sessionId, policy: { version: 'current' } } }]);
  const decision = { ...ref, version: 'current', digest: 'a'.repeat(64), decision: 'allow' };
  expectError(await rpc('_dfsc/review_edit', { ...decision, attemptId: 'other' }), -32602);
  expectError(await rpc('_dfsc/review_edit', { ...decision, preset: 'full-access' }), -32602);
  assert.deepEqual(await rpc('_dfsc/review_edit', decision), { jsonrpc: '2.0', id: 1, result: ref });
});

test('ACP text updates are live only; follow-ups bind to the last exact result', async () => {
  let n = 0, late: (text: string) => void = () => {};
  const f = await fixture(async (op, _signal, emit) => {
    if (!n) {
      assert.equal(op.method, 'dispatch');
      assert.equal(op.worker, 'explorer');
    }
    else {
      assert.equal(op.method, 'send');
      assert.equal(op.taskId, 'task');
      assert.equal(op.previousAttempt, 'a1');
    }
    late = emit;
    emit('answer');
    return { taskId: 'task', attemptId: `a${++n}`, stopReason: 'end_turn' };
  });
  assert.deepEqual(await f.prompt(4), { jsonrpc: '2.0', id: 4, result: { stopReason: 'end_turn' } });
  late('stale');
  expectError(await f.prompt(4), -32000);
  assert.deepEqual(await f.prompt(5), { jsonrpc: '2.0', id: 5, result: { stopReason: 'end_turn' } });
  expectError(await f.prompt(4), -32000);
  assert.equal(n, 2);
  assert.equal(f.events.length, 2);
});

test('only admitted prompt cancellation reaches the host; cancellation waits for host settlement', async () => {
  let aborted = false;
  const f = await fixture((_op, signal) => new Promise(resolve => {
    signal.addEventListener('abort', () => {
      aborted = true;
      resolve({ taskId: 'task', attemptId: 'a', stopReason: 'cancelled' });
    });
  }));
  const pending = f.prompt(4);
  expectError(await f.prompt(5), -32000);
  await f.rpc('$/cancel_request', { requestId: 5 });
  await f.rpc('session/cancel', { sessionId: 'foreign' });
  assert.equal(aborted, false);
  await f.rpc('session/cancel', { sessionId: f.sessionId });
  assert.deepEqual(await pending, { jsonrpc: '2.0', id: 4, result: { stopReason: 'cancelled' } });
});

test('ambiguous delivery freezes the session, and control prompts never dispatch', async () => {
  let calls = 0;
  const f = await fixture(async () => { calls++; throw new Error('private'); });
  expectError(await f.prompt(4, '/permissions full'), -32602);
  assert.equal(calls, 0);
  expectError(await f.prompt(5), -32000);
  expectError(await f.prompt(6), -32000);
  assert.equal(calls, 1);
});

test('native handoff requires negotiated isolation and fresh explicit acknowledgement', async () => {
  const key = 'dfsc.dev/worker-handoff', ack = 'a'.repeat(64);
  let runs = 0;
  const receipt = { taskId: 'task', attemptId: 'first', cwd: '/repo' };
  const host: AcpHost = {
    async checkDirectory() { return 'explorer'; },
    async isolatedProject() { return 'project'; },
    async restore() { throw Error(); },
    async handoff(task, attempt, cwd) {
      assert.deepEqual([task, attempt, cwd], ['task', 'first', '/repo']);
      return { worker: 'explorer', resumeFrom: 'generation', acknowledge: ack, summary: 'approved', changes: [] };
    },
    async run(op) {
      runs++;
      if (op.method === 'dispatch') assert.deepEqual(op.workspace, { mode: 'isolated', project: 'project' });
      else { assert.equal(op.previousAttempt, 'generation'); assert.equal(op.acknowledge, ack); }
      return { taskId: 'task', attemptId: runs === 1 ? 'first' : 'second', stopReason: 'end_turn' };
    },
  };
  for (const enabled of [false, true]) {
    const acp = new WorkerAcp(host, () => {});
    const rpc = (method: string, params: object) => acp.receive({ jsonrpc: '2.0', method, params, id: 1 });
    await rpc('initialize', { protocolVersion: 1, _meta: { 'dfsc.dev/worker-resume': 1, [key]: Number(enabled) } });
    const opened = await rpc('session/new', { cwd: '/repo', mcpServers: [], _meta: { [key]: 'isolated' } });
    if (!enabled) {
      expectError(opened, -32602);
      expectError(await rpc('_dfsc/handoff', receipt), -32601);
      continue;
    }
    assert.ok(opened && 'result' in opened && 'sessionId' in opened.result);
    const prompt = (sessionId: unknown, token?: string) => rpc('session/prompt',
      { sessionId, prompt: [{ type: 'text', text: 'check' }], _meta: { [key]: token } });
    await prompt(opened.result.sessionId);
    expectError(await rpc('_dfsc/handoff', { ...receipt, cwd: '/other' }), -32000);
    const handoff = await rpc('_dfsc/handoff', receipt);
    assert.ok(handoff && 'result' in handoff && 'sessionId' in handoff.result);
    const id = handoff.result.sessionId;
    assert.deepEqual(await rpc('_dfsc/handoff', receipt), handoff);
    expectError(await prompt(opened.result.sessionId, ack), -32000);
    expectError(await prompt(id), -32602);
    expectError(await prompt(id, 'b'.repeat(64)), -32602);
    assert.equal(runs, 1);
    await prompt(id, ack);
    expectError(await prompt(id, ack), -32602);
    assert.equal(runs, 2);
  }
});

test('resume requires negotiation, a matching receipt and explicit follow-up; never replays a prompt', async () => {
  const key = 'dfsc.dev/worker-resume';
  const receipt = { taskId: 'task', attemptId: 'first', cwd: '/repo' };
  let runs = 0, checks = 0;
  const host: AcpHost = {
    async checkDirectory() { return 'explorer'; },
    async restore(taskId, attemptId, cwd) {
      checks++;
      if (taskId !== 'task' || attemptId !== 'first' || cwd !== '/repo') throw Error();
      return { worker: 'explorer', resumeFrom: 'new-generation' };
    },
    async run(op) {
      runs++;
      assert.equal(op.method, 'send');
      assert.equal(op.previousAttempt, 'new-generation');
      return { taskId: 'task', attemptId: 'second', stopReason: 'end_turn' };
    },
  };
  for (const negotiate of [false, true]) {
    const acp = new WorkerAcp(host, () => {});
    const rpc = (method: string, params: object) => acp.receive({ jsonrpc: '2.0', method, params, id: 1 });
    await rpc('initialize', { protocolVersion: 1, _meta: { [key]: negotiate ? 1 : 0 } });
    if (!negotiate) {
      expectError(await rpc('_dfsc/resume', receipt), -32601);
      assert.equal(checks, 0);
      continue;
    }
    expectError(await rpc('_dfsc/resume', { ...receipt, cwd: '/other' }), -32000);
    const resumed = await rpc('_dfsc/resume', receipt);
    assert.ok(resumed && 'result' in resumed && 'sessionId' in resumed.result);
    assert.deepEqual(await rpc('_dfsc/resume', receipt), resumed);
    assert.equal(runs, 0);
    const prompt = { prompt: [{ type: 'text', text: 'next' }] };
    expectError(await rpc('session/prompt', { ...prompt, sessionId: 'old' }), -32000);
    assert.deepEqual(await rpc('session/prompt', { ...prompt, sessionId: resumed.result.sessionId }), {
      jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn', _meta: { [key]: { taskId: 'task', attemptId: 'second' } } },
    });
    assert.equal(runs, 1);
    expectError(await rpc('_dfsc/resume', receipt), -32000);
  }
});
