import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeProviderImpact, isAdditiveModelCatalog, needIdleBeforeProviderSave } from '../electron/provider-impact';
import { saveProviderAuth, deleteProviderAuth } from '../electron/custom-providers';
import type { CustomProvider } from '../src/contracts';

const provider: CustomProvider = {
  id: 'desktop-custom-11111111-1111-1111-1111-111111111111',
  name: 'Example', baseUrl: 'https://example.test/v1', api: 'openai-completions',
  enabled: true, keyless: false,
  models: [{ id: 'model-a', name: 'A', reasoning: false, vision: false, contextWindow: 1000, maxTokens: 100 }],
};
const initial = () => saveProviderAuth({}, provider, 'secret-old');
const update = (auth: Record<string, unknown>, patch: Partial<CustomProvider>, key?: string) =>
  saveProviderAuth(auth, { ...provider, ...patch }, key);

test('display changes and projected catalog changes are distinct', () => {
  const before = initial();
  assert.deepEqual(analyzeProviderImpact(before, update(before, { name: 'Other' }))[0].kinds, ['display']);
  const model = { ...provider.models[0], name: 'New model name' };
  assert.deepEqual(analyzeProviderImpact(before, update(before, { models: [model] }))[0].kinds, ['display', 'catalog']);
  assert.deepEqual(analyzeProviderImpact(before, before), []);
});

test('brand derived from endpoint can change runtime compatibility', () => {
  const before = initial();
  const changes = analyzeProviderImpact(before, update(before, { baseUrl: 'https://api.minimax.cn/v1' }, 'secret-new'));
  assert.ok(changes[0].kinds.includes('catalog'));
  assert.deepEqual(changes[0].modelIds, ['model-a']);
});

test('credential, route, disable and delete report identifiers without secrets', () => {
  const before = initial();
  const credential = analyzeProviderImpact(before, update(before, {}, 'secret-new'));
  assert.deepEqual(credential[0].kinds, ['credential']);
  assert.ok(!JSON.stringify(credential).includes('secret'));
  const route = analyzeProviderImpact(before, update(before, { baseUrl: 'https://other.test/v1' }, 'secret-new'));
  assert.ok(route[0].kinds.includes('routing'));
  assert.ok(route[0].kinds.includes('credential'));
  assert.ok(analyzeProviderImpact(before, update(before, { enabled: false }))[0].kinds.includes('disabled'));
  assert.deepEqual(analyzeProviderImpact(before, deleteProviderAuth(before, provider.id))[0].kinds, ['deleted']);
});

test('model additions and removals identify affected models', () => {
  const before = initial();
  const next = update(before, { models: [{ ...provider.models[0], id: 'model-b' }] });
  const impact = analyzeProviderImpact(before, next)[0];
  assert.deepEqual(impact.modelIds, ['model-a', 'model-b']);
  assert.deepEqual(impact.addedModelIds, ['model-b']);
  assert.deepEqual(impact.removedModelIds, ['model-a']);
  assert.ok(impact.kinds.includes('catalog'));
});

test('revocation-sensitive saves compare against the applied version', () => {
  const applied = initial();
  assert.equal(needIdleBeforeProviderSave(applied, update(applied, { name: 'Renamed' })), false);
  assert.equal(needIdleBeforeProviderSave(applied, update(applied, {}, 'secret-new')), true);
  assert.equal(needIdleBeforeProviderSave(applied, update(applied, { enabled: false })), true);
  assert.equal(needIdleBeforeProviderSave(applied, deleteProviderAuth(applied, provider.id)), true);
  assert.equal(needIdleBeforeProviderSave(applied, update(applied, { baseUrl: 'https://other.test/v1' }, 'secret-new')), true);
  assert.equal(needIdleBeforeProviderSave(applied, update(applied, {
    models: [{ ...provider.models[0], id: 'new-model' }],
  })), true);
  assert.equal(needIdleBeforeProviderSave({}, deleteProviderAuth(applied, provider.id)), false);
  assert.equal(needIdleBeforeProviderSave(applied, applied), false);
});

test('additive model catalog accepts only unchanged enabled providers with new models', () => {
  const applied = initial();
  const second = { ...provider.models[0], id: 'model-b', name: 'B' };
  const third = { ...provider.models[0], id: 'model-c', name: 'C' };
  const withTwo = update(applied, { models: [provider.models[0], second] });
  assert.equal(isAdditiveModelCatalog(applied, withTwo), true);
  assert.equal(isAdditiveModelCatalog(withTwo, update(applied, { models: [provider.models[0], third, second] })), true);
  assert.equal(isAdditiveModelCatalog(applied, applied), false);
  assert.equal(isAdditiveModelCatalog(withTwo, update(applied, { models: [second, provider.models[0], third] })), false);
  assert.equal(isAdditiveModelCatalog(withTwo, update(applied, { models: [provider.models[0], third] })), false);
  assert.equal(isAdditiveModelCatalog(applied, update(applied, { name: 'Changed', models: [provider.models[0], second] })), false);
  assert.equal(isAdditiveModelCatalog(applied, update(applied, { models: [{ ...provider.models[0], vision: true }, second] })), false);
  assert.equal(isAdditiveModelCatalog(applied, update(applied, { models: [provider.models[0], second] }, 'other-secret')), false);
  assert.equal(isAdditiveModelCatalog({}, applied), false);
  const disabled = update(applied, { enabled: false });
  assert.equal(isAdditiveModelCatalog(disabled, update(disabled, { enabled: false, models: [provider.models[0], second] })), false);
});
