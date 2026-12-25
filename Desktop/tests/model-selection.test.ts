import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelSelections, modelThinkingLevels } from '../electron/model-selection';
import type { SessionRuntime } from '../electron/session-runtimes';
import type { Model } from '../src/contracts';

const a: Model = { id: 'a', provider: 'fixture', name: 'Original Model', reasoning: true, thinkingLevels: ['off', 'low', 'high'] };
const b: Model = { id: 'b', provider: 'fixture', name: 'Next Model', thinkingLevels: ['off', 'high'] };
test('Step Plan DeepSeek defaults to high without replacing an explicit off selection', async () => {
  const deepseek: Model = { id: 'deepseek-v4.1-flash', provider: 'step', name: 'DeepSeek', reasoning: true,
    thinkingLevelMap: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max', ultra: null } };
  assert.deepEqual(modelThinkingLevels(deepseek), ['off', 'low', 'high', 'max']);
  const f = await fixture();
  try {
    f.worker.models.push(deepseek);
    f.selections.select(f.worker, deepseek, 'medium');
    assert.equal(f.worker.pendingModel?.thinkingLevel, 'high');
    f.selections.selectEffort(f.worker, 'off');
    assert.equal(f.worker.pendingModel?.thinkingLevel, 'off');
  } finally { await f.close(); }
});
test('Ultra is opt-in for raw runtime models and remains distinct during pending selection', async () => {
  const raw = { id: 'ultra', provider: 'fixture', name: 'Ultra', reasoning: true, thinkingLevelMap: { max: 'max', ultra: 'ultra' } };
  assert.deepEqual(modelThinkingLevels(raw).slice(-2), ['max', 'ultra']);
  const withoutUltra = { ...raw, thinkingLevelMap: { max: 'max' } };
  assert.equal(modelThinkingLevels(withoutUltra).includes('ultra'), false);
  const f = await fixture();
  try {
    f.worker.models.push(raw);
    f.worker.busy = true;
    f.selections.select(f.worker, raw);
    f.selections.selectEffort(f.worker, 'ultra');
    assert.equal(f.worker.pendingModel?.thinkingLevel, 'ultra');
    assert.equal(f.worker.state?.thinkingLevel, 'low');
    f.worker.busy = false;
    await f.selections.apply(f.worker);
    assert.equal(f.worker.state?.thinkingLevel, 'ultra');
    assert.ok(f.calls.some(call => call.type === 'set_thinking_level' && call.args?.level === 'ultra'));
    f.selections.select(f.worker, b);
    assert.notEqual(f.worker.pendingModel?.thinkingLevel, 'ultra');
    assert.throws(() => f.selections.selectEffort(f.worker, 'ultra'));
  } finally { await f.close(); }
});
test('host invalidation runs immediately before an actual model change, not pending selection or effort', async () => {
  const f = await fixture();
  let invalidated = 0;
  const selections = new ModelSelections(f.root, () => {}, () => {}, worker => {
    assert.equal(worker.state?.model?.id, 'a');
    assert.equal(worker.mutating, true);
    invalidated++;
  });
  try {
    selections.selectEffort(f.worker, 'high');
    await selections.apply(f.worker);
    assert.equal(invalidated, 0);
    f.worker.busy = true;
    selections.select(f.worker, b);
    await selections.apply(f.worker);
    assert.equal(invalidated, 0);
    f.worker.busy = false;
    await selections.apply(f.worker);
    assert.equal(invalidated, 1);
  } finally { await selections.flush(); await f.close(); }
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'step-selection-'));
  const calls: { type: string; args?: Record<string, unknown> }[] = [];
  const worker = { id: 'worker-a', models: [a, b], state: { sessionId: 'session-a', model: a, thinkingLevel: 'low', isStreaming: false },
    busy: false, runActive: false, mutating: false, messages: [{ role: 'assistant', content: 'Previous answer', provider: 'fixture', model: 'a' }],
    rpc: { request: async (type: string, args?: Record<string, unknown>) => {
      calls.push({ type, args });
      if (type === 'set_model') worker.state!.model = worker.models.find(model => model.id === args?.modelId)!;
      if (type === 'set_thinking_level') worker.state!.thinkingLevel = String(args?.level);
      if (type === 'get_state') return { ...worker.state };
      return {};
    } },
  } as unknown as SessionRuntime;
  const selections = new ModelSelections(root, () => {});
  await selections.load('session-a');
  const close = async () => { await selections.flush(); await rm(root, { recursive: true, force: true }); };
  return { selections, worker, calls, root, close };
}
test('running selection and steering never mutate the active model; last choice applies before a new prompt', async () => {
  const { selections, worker, calls, close } = await fixture();
  try {
    worker.busy = worker.runActive = true;
    selections.select(worker, b);
    selections.selectEffort(worker, 'high');
    await selections.prepare(worker, 'steer');
    assert.equal(calls.length, 0);
    assert.equal(worker.state?.model?.id, 'a');
    assert.equal(selections.changes(worker).length, 0);
    worker.busy = worker.runActive = false;
    await selections.prepare(worker, 'next task');
    assert.equal(worker.state?.model?.id, 'b');
    assert.equal(worker.state?.thinkingLevel, 'high');
    assert.equal(worker.pendingModel, undefined);
    assert.equal(selections.changes(worker).length, 0, 'not a fabricated user message');
    assert.equal(selections.delivered(worker, 'system reminder', 1), false);
    assert.equal(selections.delivered(worker, 'next task', 2), true);
    assert.equal(selections.delivered(worker, 'next task', 2), false, 'delivery updates do not duplicate');
    assert.deepEqual(selections.changes(worker)[0].from, { id: 'a', provider: 'fixture', name: 'Original Model' });
    assert.equal(selections.changes(worker)[0].to.id, 'b');
    assert.deepEqual(worker.messages, [{ role: 'assistant', content: 'Previous answer', provider: 'fixture', model: 'a' }]);
  } finally { await close(); }
});
test('selecting back to the original configuration cancels pending changes without RPC or a timeline note', async () => {
  const { selections, worker, calls, close } = await fixture();
  try {
    worker.busy = true;
    selections.select(worker, b);
    selections.select(worker, a, 'low');
    assert.equal(worker.pendingModel, undefined);
    worker.busy = false;
    await selections.prepare(worker, 'next');
    assert.equal(calls.length, 0);
    assert.equal(selections.delivered(worker, 'next', 3), false);
  } finally { await close(); }
});
test('thinking-only changes do not claim a model switch; unsupported effort fails closed', async () => {
  const { selections, worker, calls, close } = await fixture();
  try {
    selections.selectEffort(worker, 'high');
    await selections.prepare(worker, 'task');
    assert.equal(worker.state?.thinkingLevel, 'high');
    assert.equal(calls.some(call => call.type === 'set_model'), false);
    assert.throws(() => selections.selectEffort(worker, 'xhigh'), /Unsupported/);
    assert.equal(selections.delivered(worker, 'task', 2), false);
  } finally { await close(); }
});
test('failed application keeps the selection for retry, releases its lock and emits no false switch', async () => {
  const { selections, worker, close } = await fixture();
  try {
    selections.select(worker, b);
    const request = worker.rpc.request;
    worker.rpc.request = async (type, args) => {
      if (type === 'set_model') throw new Error('fixture authentication failure');
      return request(type, args);
    };
    await assert.rejects(selections.prepare(worker, 'task'), /authentication/);
    assert.equal(worker.mutating, false);
    assert.equal(worker.pendingModel?.model.id, 'b');
    assert.equal(selections.delivered(worker, 'task', 1), false);
    worker.rpc.request = request;
    await selections.prepare(worker, 'retry');
    assert.equal(selections.delivered(worker, 'retry', 2), true);
  } finally { await close(); }
});
test('unconfirmed model application retains the pending choice for retry', async () => {
  const { selections, worker, close } = await fixture();
  try {
    selections.select(worker, b);
    const request = worker.rpc.request;
    worker.rpc.request = async (type, args) => type === 'set_model' ? {} : request(type, args);
    await assert.rejects(selections.apply(worker), /did not apply/);
    assert.equal(worker.state?.model?.id, 'a');
    assert.equal(worker.pendingModel?.model.id, 'b');
    assert.equal(worker.mutating, false);
  } finally { await close(); }
});
test('idle choices collapse before consumption; sidecars survive reopen and contain no prompt text', async () => {
  const { selections, worker, root, close } = await fixture();
  try {
    selections.select(worker, b);
    await selections.apply(worker);
    selections.select(worker, a, 'low');
    await selections.apply(worker);
    await selections.prepare(worker, 'no change');
    assert.equal(selections.delivered(worker, 'no change', 1), false);
    selections.select(worker, b, 'high');
    await selections.prepare(worker, 'PRIVATE PROMPT TEXT');
    await selections.flush();
    const reopened = new ModelSelections(root, () => {});
    await reopened.load('session-a');
    assert.equal(reopened.delivered(worker, 'PRIVATE PROMPT TEXT', 5), true);
    await reopened.flush();
    const saved = await readFile(join(root, (await readdir(root))[0]), 'utf8');
    assert.equal(saved.includes('PRIVATE PROMPT TEXT'), false);
    const history = new ModelSelections(root, () => {});
    await history.load('session-a');
    assert.equal(history.changes(worker).length, 1);
    assert.equal(history.changes({ ...worker, state: { ...worker.state!, sessionId: 'session-b' } }).length, 0);
  } finally { await close(); }
});
test('clones inherit settled switch history independently without pending transitions', async () => {
  const { selections, worker, root, close } = await fixture();
  try {
    selections.select(worker, b);
    await selections.prepare(worker, 'retained turn');
    assert.equal(selections.delivered(worker, 'retained turn', 10), true);
    selections.select(worker, a, 'low');
    await selections.prepare(worker, 'not delivered');
    await selections.copyHistory('session-a', 'session-branch');
    const branch = { ...worker, state: { ...worker.state!, sessionId: 'session-branch' } };
    assert.equal(selections.changes(branch).length, 1);
    assert.equal(selections.changes(branch)[0].userTimestamp, 10);
    assert.equal(selections.delivered(branch, 'not delivered', 11), false, 'unconfirmed transitions are not inherited');
    selections.changes(branch)[0].to.name = 'branch-only mutation';
    assert.equal(selections.changes(worker)[0].to.name, 'Next Model');
    const reopened = new ModelSelections(root, () => {});
    await reopened.load('session-branch');
    assert.equal(reopened.changes(branch)[0].to.name, 'Next Model');
  } finally { await close(); }
});

test('upstream busy state is rechecked before application and concurrent mutation is rejected', async () => {
  const { selections, worker, calls, close } = await fixture();
  try {
    selections.select(worker, b);
    worker.state!.isStreaming = true;
    await assert.rejects(selections.prepare(worker, 'task'), /finish/);
    assert.equal(calls.some(call => call.type === 'set_model'), false);
    worker.state!.isStreaming = false;
    worker.mutating = true;
    await assert.rejects(selections.apply(worker), /operation/);
  } finally { await close(); }
});

test('an explicitly reserved turn applies without queuing a Desktop choice and observes delivery once', async () => {
  const { selections, worker, calls, close } = await fixture();
  try {
    await assert.rejects(selections.applyForTurn(worker, { model: b, thinkingLevel: 'high' }, () => {}), /operation/);
    worker.mutating = true;
    await selections.applyForTurn(worker, { model: b, thinkingLevel: 'high' }, () => assert.equal(worker.mutating, true));
    assert.equal(worker.mutating, true);
    assert.equal(worker.pendingModel, undefined);
    assert.equal(worker.state?.model?.id, 'b');
    assert.equal(worker.state?.thinkingLevel, 'high');
    assert.deepEqual(calls.filter(call => call.type !== 'get_state'), [
      { type: 'set_model', args: { provider: 'fixture', modelId: 'b' } },
      { type: 'set_thinking_level', args: { level: 'high' } },
    ]);
    assert.equal(selections.delivered(worker, 'mobile task', 1), false);
    selections.observePrompt(worker, 'mobile task');
    assert.equal(selections.delivered(worker, 'mobile task', 2), true);
    assert.equal(selections.delivered(worker, 'mobile task', 2), false);
  } finally { await close(); }
});

test('revoking a reserved turn after model mutation prevents the remaining effort write', async () => {
  const { selections, worker, calls, close } = await fixture();
  try {
    worker.mutating = true;
    await assert.rejects(selections.applyForTurn(worker, { model: b, thinkingLevel: 'high' }, () => {
      if (calls.some(call => call.type === 'set_model')) throw new Error('revoked');
    }), /revoked/);
    assert.equal(calls.filter(call => call.type === 'set_model').length, 1);
    assert.equal(calls.some(call => call.type === 'set_thinking_level'), false);
    assert.equal(worker.pendingModel, undefined);
  } finally { await close(); }
});
test('effort capabilities follow declared maps, not model names', () => {
  assert.deepEqual(modelThinkingLevels({ ...a, thinkingLevels: undefined, reasoning: false }), ['off']);
  assert.deepEqual(modelThinkingLevels({ ...a, thinkingLevels: undefined, thinkingLevelMap: { low: null, xhigh: 'high' } } as Model),
    ['off', 'minimal', 'medium', 'high', 'xhigh']);
});
test('model setup for a proposed first turn is not presented as switching an existing conversation', async () => {
  const { selections, worker, close } = await fixture();
  try {
    worker.messages = [];
    selections.select(worker, b, 'high');
    await selections.prepare(worker, 'first task');
    assert.equal(worker.state?.model?.id, 'b');
    assert.equal(selections.delivered(worker, 'first task', 1), false);
    assert.equal(selections.changes(worker).length, 0);
  } finally { await close(); }
});
