import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { frontendResult, PluginFrontendAgent } from '../electron/plugin-frontend-agent';
import type { SessionRuntime, SessionRuntimes } from '../electron/session-runtimes';
import type { FrontendEvent, FrontendPermission } from '../src/plugin-frontend-capabilities.mjs';

const turn = () => new Promise<void>(resolve => setImmediate(resolve));
const plugin = 'Example (example-plugin)';
const output = { status: 'complete', text: 'Shared answer', files: [{ name: 'notes.txt', text: 'Public note' }] };

function lane() {
  const rpcCalls: string[] = [], prompts: string[] = [], events: FrontendEvent[] = [];
  const worker = {
    id: randomUUID(), cwd: join('private', 'example'), state: { sessionId: randomUUID() },
    status: 'connected', operations: 0, submissions: 0,
    rpc: { request: async (method: string) => { rpcCalls.push(method); } },
  } as unknown as SessionRuntime;
  const workers = new Map([[worker.id, worker]]);
  const pool = {
    workers, isBusy: () => false, publish: () => {}, preparePrompt: async () => {},
    submitPrompt: async (target, payload, _interactive, _timeout, valid, dispatched) => {
      assert.equal(target, worker);
      assert.ok(valid?.());
      dispatched?.();
      prompts.push(String(payload.message));
    },
  } satisfies Pick<SessionRuntimes, 'workers' | 'isBusy' | 'publish' | 'preparePrompt' | 'submitPrompt'>;
  const agent = new PluginFrontendAgent(pool);
  const controller = new AbortController();
  const start = (permission: FrontendPermission, input: unknown, files: string[] = []) =>
    agent.operation({ version: 1, id: randomUUID(), permission, input }, worker, () => true, plugin,
      async () => files).invoke(controller.signal, event => events.push(event));
  const event = (type: string) => agent.event(worker, { type });
  return { worker, workers, agent, controller, start, event, events, prompts, rpcCalls };
}

test('frontend receipts require a literal status and canonical job and artifact IDs', () => {
  const job = randomUUID(), artifact = randomUUID();
  for (const status of [['complete'], ['cancel'], ['error'], 'Complete', '', null, undefined, 1])
    assert.throws(() => frontendResult({ job, status }), { code: 'INVALID_REQUEST' });
  for (const bad of ['-'.repeat(36), job.replaceAll('-', ''), `${job}\n`, [job]])
    assert.throws(() => frontendResult({ status: 'complete', job: bad }), { code: 'INVALID_REQUEST' });
  assert.throws(() => frontendResult({ ...output, job, artifact: '-'.repeat(36) }), { code: 'INVALID_REQUEST' });
  assert.deepEqual(frontendResult({ ...output, job, artifact }), { ...output, job, artifact });
});

test('only completed receipts can include files or artifacts', () => {
  const job = randomUUID(), artifact = randomUUID();
  for (const status of ['cancel', 'error']) {
    assert.equal(frontendResult({ job, status, text: 'Operation did not finish' }).status, status);
    assert.throws(() => frontendResult({ job, status, files: [] }), { code: 'INVALID_REQUEST' });
    assert.throws(() => frontendResult({ job, status, artifact }), { code: 'INVALID_REQUEST' });
  }
  for (const files of [Array(1), [null], [{ name: '../notes.txt', text: 'note' }],
    [{ name: 'notes.txt', text: 'note', path: '/private' }], Array(3).fill(output.files[0])])
    assert.throws(() => frontendResult({ job, status: 'complete', files }), { code: 'INVALID_REQUEST' });
});

test('a frontend task accepts only an explicitly shared result from its own Agent turn', async () => {
  const { agent, worker, event, events, prompts, start, controller } = lane();
  const result = start('agent.task', { title: 'Analyze', fields: { count: 2 } });
  await turn();
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /"fields":\{"count":2\}/u);
  await assert.rejects(start('agent.message', { text: 'another' }), { code: 'BUSY' });
  event('agent_start');
  event('tool_execution_start');
  await assert.rejects(agent.respond(lane().worker, output, controller.signal, async () => true), { code: 'UNAVAILABLE' });
  for (const invalid of [{ ...output, status: ['complete'] }, { ...output, job: randomUUID() }])
    await assert.rejects(agent.respond(worker, invalid, controller.signal, async () => {
      assert.fail('A malformed result must not reach the share prompt');
    }), { code: 'INVALID_REQUEST' });
  assert.deepEqual(await agent.respond(worker, output, controller.signal, async (recipient, value) => {
    assert.equal(recipient, plugin);
    assert.deepEqual(value, output);
    return true;
  }), { delivered: true });
  await assert.rejects(agent.respond(worker, output, controller.signal, async () => true), { code: 'STALE_CONTEXT' });
  event('agent_end');
  assert.deepEqual(await result, { status: 'completed', output });
  assert.deepEqual(events.map(item => 'phase' in item && item.phase), ['agent-started', 'agent-tool', 'agent-returned']);
  assert.equal(worker.operations, 0);
  assert.equal(worker.submissions, 0);
  assert.equal(agent.fromFrontend(worker), false);
});

test('rejected sharing does not deliver a transcript, hidden tool content or files', async () => {
  const { agent, worker, event, events, start, controller } = lane();
  const result = start('agent.message', { text: 'Request a summary' });
  await turn();
  event('agent_start');
  agent.event(worker, { type: 'message_end', message: { content: 'private transcript' } });
  agent.event(worker, { type: 'tool_execution_start', args: { private: 'hidden input' } });
  assert.deepEqual(await agent.respond(worker, output, controller.signal, async () => false),
    { delivered: false, reason: 'denied' });
  event('agent_end');
  assert.deepEqual(await result, { status: 'completed' });
  assert.doesNotMatch(JSON.stringify(events), /private transcript|hidden input|notes\.txt/u);
});

test('only host-picked files go to the Agent and no host path returns to the page', async () => {
  const { start, prompts, event, events } = lane();
  assert.deepEqual(await start('agent.context', {}), { connected: true, workspace: 'example' });
  assert.throws(() => start('agent.files', { text: 'Analyze', path: 'unapproved.txt' }), { code: 'INVALID_REQUEST' });
  await assert.rejects(start('agent.files', { text: 'Analyze' }), { code: 'CANCELLED' });
  assert.equal(prompts.length, 0);
  const result = start('agent.files', { text: 'Analyze' }, [join('private', 'chosen.txt')]);
  await turn();
  assert.match(prompts[0], /approvedFileReferences.*chosen\.txt/u);
  event('agent_start');
  event('agent_end');
  assert.deepEqual(await result, { status: 'completed' });
  assert.doesNotMatch(JSON.stringify(events), /chosen\.txt/u);
});

test('stopping a delivery aborts only the original transport and releases its counters', async () => {
  for (const replace of [false, true]) {
    const { start, worker, controller, rpcCalls, event, agent } = lane();
    const result = start('agent.message', { text: 'Start' });
    await turn();
    event('agent_start');
    const other = lane();
    if (replace) worker.rpc = other.worker.rpc;
    controller.abort();
    await assert.rejects(result, { name: 'AbortError' });
    assert.deepEqual(rpcCalls, replace ? [] : ['abort']);
    assert.deepEqual(other.rpcCalls, []);
    assert.equal(agent.fromFrontend(worker), false);
    assert.equal(worker.operations, 0);
    assert.equal(worker.submissions, 0);
  }
});

test('replacing the bound runtime during a share prompt discards the late approval', async () => {
  const { agent, worker, workers, event, start, controller, events } = lane();
  const result = start('agent.message', { text: 'Start' });
  await turn();
  event('agent_start');
  await assert.rejects(agent.respond(worker, output, controller.signal, async () => {
    workers.set(worker.id, lane().worker);
    return true;
  }), { code: 'STALE_CONTEXT' });
  event('agent_end');
  await assert.rejects(result, { code: 'STALE_CONTEXT' });
  assert.doesNotMatch(JSON.stringify(events), /agent-returned/u);
});
