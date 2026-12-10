import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ColdSubmissions } from '../electron/cold-submission';
import { ComposerStore } from '../electron/composer-store';
import type { ColdSubmissionUpdate } from '../src/contracts';

function fixture() {
  const updates: ColdSubmissionUpdate[] = [];
  const store = new ComposerStore(() => {});
  const queue = new ColdSubmissions(store, value => updates.push(value));
  const draft = (sessionId: string, text: string) =>
    store.write({ owner: { sessionId }, revision: store.read({ sessionId }).revision, value: { text } });
  const reserve = (id = 'A', issuer = 'main:1') => queue.reserve(id, store.read({ sessionId: id }).revision, issuer, () => {}).item;
  return { store, queue, updates, draft, reserve, state: (id: string) => store.read({ sessionId: id }).value.text };
}

test('waits for readiness and reserves only one draft per target and across surfaces', async () => {
  const { queue, updates, draft, reserve, state } = fixture();
  draft('A', 'to A'); draft('B', 'to B');
  const item = reserve();
  assert.throws(() => reserve('A', 'mini:1'), /already has a pending/);
  let release!: () => void, dispatches = 0;
  const run = queue.run(item, () => new Promise(resolve => { release = resolve; }), async dispatched => {
    dispatched(); dispatches++;
  });
  assert.equal(dispatches, 0);
  assert.equal(state('A'), '');
  assert.equal(state('B'), 'to B');
  draft('A', 'next draft');
  release();
  await run;
  assert.equal(dispatches, 1);
  assert.equal(state('A'), 'next draft');
  assert.deepEqual(updates.map(update => update.status), ['waiting', 'submitting', 'accepted']);
});

test('detach and A/B/A cannot revive a cancelled draft after a late readiness result', async () => {
  const { queue, draft, reserve, state } = fixture();
  draft('A', 'original');
  const item = reserve();
  let release!: () => void;
  const run = queue.run(item, () => new Promise(resolve => { release = resolve; }),
    async () => assert.fail('overtaken attempt dispatched'));
  draft('A', 'new edits');
  queue.cancel('A', 'mini:1');
  assert.equal(queue.state('A')?.status, 'waiting');
  queue.detach('main:1');
  assert.equal(state('A'), 'original\nnew edits');
  const again = reserve('A', 'main:3');
  release();
  await run;
  assert.equal(queue.state('A')?.status, 'waiting');
  queue.cancel('A', again.issuer);
  assert.equal(state('A'), 'original\nnew edits');
});

test('failed readiness restores, while ambiguous dispatch quarantines instead of replaying', async () => {
  const { queue, draft, reserve, state, updates } = fixture();
  draft('A', 'original');
  await queue.run(reserve(), async () => { throw new Error('not ready'); }, async () => assert.fail());
  assert.equal(state('A'), 'original');
  assert.equal(updates.at(-1)?.status, 'failed');
  await queue.run(reserve(), async () => {}, async dispatched => {
    dispatched(); queue.detach('main:1'); throw new Error('transport lost');
  });
  assert.equal(state('A'), '');
  assert.equal(queue.state('A')?.status, 'uncertain');
  assert.throws(() => reserve(), /already has a pending/);
  draft('A', 'later');
  queue.resolve('A', true);
  assert.equal(state('A'), 'original\nlater');
});
