import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SubagentRoleStore } from '../electron/subagent-role-store';
import { readSubagentModelEvidence, subagentModelCatalog, subagentModelLevels } from '../src/subagent-role-models';

const catalog = [
  { provider: 'first', id: 'same', name: 'Same', thinkingLevels: ['high'] },
  { provider: 'second', id: 'same', name: 'Same', thinkingLevels: ['medium'] },
];
const explore = { provider: 'first', id: 'same', effort: 'high' };
const review = { provider: 'second', id: 'same', effort: 'medium' };

test('role settings serialize concurrent edits and validate exact model identity and effort', async t => {
  const root = await mkdtemp(join(tmpdir(), 'subagent-role-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'desktop-subagent-models.json');
  const store = new SubagentRoleStore(file);
  assert.deepEqual(await store.read(), {});
  await Promise.all([store.save('explore', explore, catalog), store.save('review', review, catalog)]);
  assert.deepEqual(await new SubagentRoleStore(file).read(), { explore, review });
  await assert.rejects(store.save('review', { ...review, provider: 'first' }, catalog), /Unavailable/);
  await assert.rejects(store.save('review', { ...review, id: 'sam' }, catalog), /Unavailable/);
  await assert.rejects(store.save('__proto__', review, catalog), /Unknown/);
  await store.save('review', null, []);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { version: 1, roles: { explore } });
});

test('execution provenance requires an explicit runtime source and bounded model identity', () => {
  assert.equal(readSubagentModelEvidence(review), undefined);
  assert.equal(readSubagentModelEvidence({ ...review, source: 'planned' }), undefined);
  assert.equal(readSubagentModelEvidence({ provider: review.provider, id: review.id, source: 'role' }), undefined);
  assert.deepEqual(readSubagentModelEvidence({ ...review, source: 'role', secret: 'ignored' }),
    { ...review, source: 'role' });
});

test('live and draft reasoning declarations yield the same selectable efforts without composer defaults', () => {
  const live = { provider: 'step', id: 'fixture', name: 'Step fixture', reasoning: true,
    thinkingLevelMap: { off: null, high: 'high', ultra: 'max' } };
  assert.deepEqual(subagentModelLevels(live), ['high', 'ultra']);
  assert.deepEqual(subagentModelLevels({ ...live, thinkingLevels: ['low', 'high', 'ultra'] }), ['high', 'ultra']);
  assert.deepEqual(subagentModelLevels({ ...live, thinkingLevelMap: {}, thinkingLevels: ['off', 'medium'] }), []);
  assert.deepEqual(subagentModelLevels({ ...live, thinkingServiceDefault: true }), []);
});

test('the shared catalog deduplicates exact references but not model IDs across providers', () => {
  const [first, second] = catalog;
  const models = subagentModelCatalog([first, { ...first, name: 'Duplicate' }, second,
    { provider: 'service', id: 'default', name: 'Service defaults', thinkingServiceDefault: true },
    { provider: 'step', id: 'offline', name: 'Offline model', catalogFallback: true }]);
  assert.deepEqual([...models.keys()], ['first/same', 'second/same', 'service/default']);
  assert.equal(models.get('first/same')?.name, first.name);
});

test('model-only routing persists without a manufactured level and checks explicit effort separately', async t => {
  const root = await mkdtemp(join(tmpdir(), 'subagent-model-only-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'desktop-subagent-models.json');
  const store = new SubagentRoleStore(file);
  const service = { provider: 'service', id: 'default' };
  const step = { provider: 'step', id: 'online' };
  const models = [
    { ...service, name: 'Default', thinkingServiceDefault: true, thinkingLevels: ['off'] },
    { ...step, name: 'Online', reasoning: true, thinkingLevelMap: { high: 'high', low: null } },
    { provider: 'step', id: 'offline', name: 'Offline', catalogFallback: true },
  ];
  await assert.rejects(store.save('review', { ...service, effort: 'off' }, models), /Unavailable/);
  await assert.rejects(store.save('review', { ...step, effort: 'low' }, models), /Unavailable/);
  await assert.rejects(store.save('review', { ...step, effort: null }, models), /Invalid/);
  await assert.rejects(store.save('review', { ...step, id: 'offline' }, models), /Unavailable/);
  await assert.rejects(store.save('review', service, models, false), /Unsupported model-only/);
  await store.save('review', service, models);
  await store.save('planner', { ...step, effort: 'high' }, models);
  assert.deepEqual(await new SubagentRoleStore(file).read(), { review: service, planner: { ...step, effort: 'high' } });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).roles.review, service);
  await store.save('review', null, []);
  assert.equal((await store.read()).review, undefined);
});
