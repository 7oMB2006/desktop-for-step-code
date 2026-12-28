import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalystWebuiInput, projectCatalystSettings } from '../electron/catalyst-webui-settings';
import type { UnconfiguredHostBinding } from '../electron/plugin-host-contract.mjs';
import type { PluginConfiguration, PluginHostSourceChoice } from '../src/capabilities';

const current: PluginConfiguration = {
  ref: 'installed', revision: 'current', configured: true, values: { provider: 'stepfun', runtime_directory: '/retained',
    stepfun_base_url: 'https://api.stepfun.com/v1' },
  hasSecret: { stepfun_api_key: true, unrelated_key: true },
  schema: { schemaVersion: 1, consumer: { kind: 'json-file-v1', server: 'research' },
    groups: [{ id: 'provider', title: 'Provider', fields: ['stepfun_api_key', 'unrelated_key'].map(id =>
      ({ id, type: 'secret', label: id, required: false, maxLength: 512 })) }] },
};
const binding: UnconfiguredHostBinding = {
  revision: 'unconfigured', declaration: { schemaVersion: 1, hostApiVersion: 1,
    consumer: { kind: 'mcp-stdio', server: 'research' }, capabilities: ['model.text', 'model.asr'],
    independentCapabilities: ['model.asr'], independentTools: true },
};
const choice = { channel: 'plan', region: 'cn', ticket: 'fixture-host-only-ticket' } as const;
const change = { revision: 'current', selection: 'unconfigured', values: {}, secrets: {} };

test('Catalyst prefers standard ASR 3 only on shared China Plan and preserves explicit alternatives', () => {
  const models = (account: PluginHostSourceChoice) => projectCatalystSettings(current, binding, account)
    .routing.capabilities.find(row => row.id === 'model.asr')!.models;
  assert.deepEqual(models(choice), ['stepaudio-3-asr', 'stepaudio-3-asr-max', 'stepaudio-2.5-asr']);
  assert.deepEqual(models({ ...choice, allowedModels: ['stepaudio-2.5-asr'] }), ['stepaudio-2.5-asr']);
  assert.equal(models({ ...choice, channel: 'api' })[0], 'stepaudio-2.5-asr');
  assert.deepEqual(models({ ...choice, region: 'oversea' }), ['stepaudio-2.5-asr']);
  const accountRevision = projectCatalystSettings(current, binding, choice).routing.account!.revision;
  for (const model of models(choice)) {
    const routing = { accountRevision, models: { 'model.asr': model }, independentCapabilities: [] };
    assert.deepEqual(catalystWebuiInput(current, binding, { ...change, routing }, choice).routing?.models, routing.models);
  }
});

test('settings expose only the Catalyst allowlist and keep noneditable settings and secrets intact', () => {
  const projected = projectCatalystSettings(current, binding, choice);
  assert.equal(projected.values.runtime_directory, undefined);
  assert.equal(projected.hasSecret.stepfun_api_key, true);
  assert.equal('unrelated_key' in projected.hasSecret, false);
  assert.doesNotMatch(JSON.stringify(projected), /fixture-host-only-ticket/u);
  const { configuration } = catalystWebuiInput(current, binding, {
    ...change, values: { ffmpeg_path: '/opt/ffmpeg', youtube_cookies_file: '/tmp/cookies.txt' },
  });
  assert.equal(configuration.values.runtime_directory, '/retained');
  assert.deepEqual(configuration.secrets, { stepfun_api_key: { action: 'keep' }, unrelated_key: { action: 'keep' } });
  assert.throws(() => catalystWebuiInput(current, binding, { ...change, values: { runtime_directory: '/wrong' } }),
    /invalid-configuration/u);
  assert.throws(() => catalystWebuiInput(current, binding, { ...change, values: { stepfun_base_url: 'https://other.test' } }),
    /webui-key-required/u);
  assert.throws(() => catalystWebuiInput(current, binding, { ...change, revision: 'old' }), /stale-configuration/u);
});

test('route saves require the current rendered account and the exact available model; never silently substitute', () => {
  const projected = projectCatalystSettings(current, binding, choice);
  const routing = { models: { 'model.text': 'step-3.7-flash' }, independentCapabilities: ['model.asr'],
    accountRevision: projected.routing.account!.revision };
  assert.deepEqual(catalystWebuiInput(current, binding, { ...change, routing }, choice).routing,
    { models: routing.models, independentCapabilities: routing.independentCapabilities, needsAccount: true });
  assert.throws(() => catalystWebuiInput(current, binding, { ...change, routing }, { ...choice, ticket: 'other' }),
    /stale-configuration/u);
  assert.throws(() => catalystWebuiInput(current, binding, { ...change, routing }, undefined), /stale-configuration/u);
  assert.throws(() => catalystWebuiInput(current, binding, {
    ...change, routing: { ...routing, models: { 'model.text': 'fixture-unsupported' } },
  }, choice), /invalid-configuration/u);
});

test('Catalyst only advertises exact Step 5 with positive catalog evidence on the supported route', () => {
  const models = (account: PluginHostSourceChoice = choice) => projectCatalystSettings(current, binding, account).routing.capabilities
    .find(row => row.id === 'model.text')!.models;
  assert.deepEqual(models(), ['step-3.7-flash']);
  assert.deepEqual(models({ ...choice, step5Catalog: 'model-not-listed' }), models());
  assert.deepEqual(models({ ...choice, step5Catalog: 'listed' }), ['step-5', ...models()]);
  assert.ok(projectCatalystSettings(current, binding, { ...choice, channel: 'api', step5Catalog: 'listed' })
    .routing.capabilities.some(row => row.models.includes('step-5')));
});
