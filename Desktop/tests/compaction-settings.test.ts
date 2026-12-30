import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCompactionConfiguration } from '../electron/compaction-configuration';
import { defaultCompactionConfiguration, validateCompactionUpdate } from '../src/compaction-settings';
import { removeLinkEntry } from './fixtures/artifact-cleanup';

const upstreamDefaults = (triggerRatio: number) => ({
  SettingsManager: { inMemory: () => ({ getCompactionTriggerSettings: () => ({ triggerRatio }) }) },
});

async function fixture(triggerRatio = .85) {
  const root = await mkdtemp(join(tmpdir(), 'desktop-compaction-'));
  let document: Record<string, any> = {
    permissionPreset: 'ask', telemetry: { enabled: false },
    mcp_servers: { private: { env: { API_KEY: 'fixture-secret-not-for-renderer' } } },
    compaction: { enabled: false, contextProjection: 'clm-v1', keepRecentTokens: 4000, reserveTokens: 12000, future: true },
  };
  const open = (ratio = triggerRatio) => createCompactionConfiguration({
    ...upstreamDefaults(ratio),
    readGlobalStepConfig: () => structuredClone(document),
    updateGlobalStepConfig: (_env, update) => { document = update(structuredClone(document)); },
  }, root, { STEPCODE_STORAGE_ROOT_DIR: root, STEP_CODING_AGENT_DIR: join(root, 'agent') });
  return { api: open(), open, get: () => document, replace: (next: Record<string, any>) => { document = next; },
    dispose: () => rm(root, { recursive: true, force: true }) };
}

test('runtime options update one field across legacy aliases, preserving permissions, MCP and summary settings', async () => {
  const f = await fixture();
  try {
    Object.assign(f.get(), { toolSearchMode: 'auto', repeatReasoningGuard: true, tools: { other: 1, toolSearchMode: 'native' } });
    f.get().compaction.triggerPolicy = 'legacy';
    const initial = f.api.read();
    assert.equal(initial.runtimeOptions?.toolSearchMode, 'auto');
    const change = (option: string, value: unknown) => f.api.save({ revision: f.api.read().revision, option, value });
    change('toolSearchMode', 'local');
    assert.deepEqual(f.get().tools, { other: 1, tool_search_mode: 'local' });
    assert.throws(() => f.api.save({ revision: initial.revision, option: 'toolSearchMode', value: 'off' }), /conflict/);
    change('repeatReasoningGuard', false); change('repeatToolCallGuard', false); change('repeatSingleTurnGuard', false);
    change('summaryTargetTokens', 4096); change('thinkingLevel', 'inherit');
    assert.deepEqual(f.open().read().runtimeOptions, { toolSearchMode: 'local', repeatReasoningGuard: false,
      repeatToolCallGuard: false, repeatSingleTurnGuard: false, summaryTargetTokens: 4096, thinkingLevel: 'inherit' });
    assert.equal(f.get().compaction.triggerPolicy, 'legacy');
    assert.equal(f.get().mcp_servers.private.env.API_KEY, 'fixture-secret-not-for-renderer');
    for (const [key, value] of Object.entries({ toolSearchMode: 'foo', repeatToolCallGuard: 1, summaryTargetTokens: 0,
      thinkingLevel: 'maximal', permissionPreset: 'allow', constructor: true })) assert.throws(() => change(key, value), /invalid/);
  } finally { await f.dispose(); }
});

test('compaction editor validates only bounded ratio/token/model data', () => {
  const base = { revision: 'a'.repeat(64), configuration: defaultCompactionConfiguration() };
  assert.deepEqual(validateCompactionUpdate(base), base);
  for (const triggerRatio of [.49, .951, NaN, Infinity, '0.9', null])
    assert.throws(() => validateCompactionUpdate({ ...base, configuration: { ...base.configuration, triggerRatio } }), /compaction:invalid/);
  for (const tokenLimit of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '100'])
    assert.throws(() => validateCompactionUpdate({ ...base, configuration: { ...base.configuration, tokenLimit } }), /compaction:invalid/);
  for (const modelTriggerRatios of [{ 'no-provider': .8 }, { 'step/a': .99 }, { 'step/a\n': .8 }, []])
    assert.throws(() => validateCompactionUpdate({ ...base, configuration: { ...base.configuration, modelTriggerRatios } }), /compaction:invalid/);
  assert.throws(() => validateCompactionUpdate({ ...base, root: 'C:/personal' }), /compaction:invalid/);
  assert.throws(() => validateCompactionUpdate({ ...base, revision: 'stale' }), /compaction:invalid/);
  assert.throws(() => validateCompactionUpdate({ ...base, revision: null }), /compaction:invalid/);
  assert.throws(() => validateCompactionUpdate({ ...base, configuration: { ...base.configuration,
    modelTriggerRatios: Object.fromEntries(Array.from({ length: 201 }, (_, index) => [`step/${index}`, .8])),
  } }), /compaction:invalid/);
});

test('compaction save and reset preserve every unrelated and CLM option', async () => {
  const f = await fixture();
  try {
    const before = structuredClone(f.get());
    const initial = f.api.read();
    assert.equal(initial.triggerRatio, .85); assert.equal(initial.defaultTriggerRatio, .85);
    assert.equal(initial.enabled, false);
    assert.equal(JSON.stringify(initial).includes('fixture-secret'), false);
    const changed = f.api.save({ revision: initial.revision, configuration: {
      triggerRatio: .8, tokenLimit: 50000, modelTriggerRatios: { 'step/a': .75, 'custom/a': .65 },
    } });
    assert.equal(changed.triggerRatio, .8);
    assert.deepEqual(changed.modelTriggerRatios, { 'step/a': .75, 'custom/a': .65 });
    assert.deepEqual(f.get().mcp_servers, before.mcp_servers);
    assert.equal(f.get().permissionPreset, before.permissionPreset);
    for (const [key, value] of Object.entries(before.compaction)) assert.deepEqual(f.get().compaction[key], value);
    f.api.save({ revision: changed.revision, configuration: defaultCompactionConfiguration() });
    assert.deepEqual(f.get(), before);
  } finally { await f.dispose(); }
});

test('runtime upgrades change only the omitted ratio; explicit 90% survives saves and reopening', async () => {
  const f = await fixture(.9);
  try {
    const upgraded = f.open(.85);
    assert.equal(f.api.read().triggerRatio, .9);
    assert.equal(upgraded.read().triggerRatio, .85);
    const before = structuredClone(f.get().compaction);
    f.get().compaction.triggerRatio = .9;
    const legacy = f.api.read();
    f.api.save({ revision: legacy.revision, configuration: { ...defaultCompactionConfiguration(.9), tokenLimit: 64000 } });
    const initial = upgraded.read();
    assert.equal(initial.defaultTriggerRatio, .85);
    assert.equal(initial.triggerRatio, .9);
    upgraded.save({ revision: initial.revision, configuration: { ...defaultCompactionConfiguration(.9), tokenLimit: 55000,
      modelTriggerRatios: { 'step/a': .75 } } });
    const reopened = f.open(.85).read();
    assert.equal(reopened.triggerRatio, .9);
    assert.deepEqual(reopened.modelTriggerRatios, { 'step/a': .75 });
    assert.equal(reopened.tokenLimit, 55000);
    assert.equal(f.get().compaction.triggerRatio, .9);
    upgraded.save({ revision: reopened.revision, configuration: defaultCompactionConfiguration(reopened.defaultTriggerRatio) });
    assert.deepEqual(f.get().compaction, before);
  } finally { await f.dispose(); }
});

test('stale saves conflict but unrelated MCP changes do not', async () => {
  const f = await fixture();
  try {
    const initial = f.api.read();
    f.get().mcp_servers.added = { enabled: false };
    const next = f.api.save({ revision: initial.revision, configuration: { ...defaultCompactionConfiguration(), triggerRatio: .7 } });
    assert.ok(f.get().mcp_servers.added);
    const stored = structuredClone(f.get());
    assert.throws(() => f.api.save({ revision: initial.revision, configuration: defaultCompactionConfiguration() }), /compaction:conflict/);
    assert.deepEqual(f.get(), stored);
    assert.notEqual(next.revision, initial.revision);
  } finally { await f.dispose(); }
});

test('legacy policy requires explicit migration, without enabling automatic compaction', async () => {
  const f = await fixture();
  try {
    f.get().compaction.triggerPolicy = 'legacy';
    const initial = f.api.read();
    assert.equal(initial.policy, 'legacy');
    const update = { revision: initial.revision, configuration: defaultCompactionConfiguration() };
    assert.throws(() => f.api.save(update), /compaction:legacy/);
    const next = f.api.save({ ...update, useRatioPolicy: true });
    assert.equal(next.policy, 'v2'); assert.equal(next.enabled, false);
    assert.equal(f.get().compaction.contextProjection, 'clm-v1');
  } finally { await f.dispose(); }
});

test('invalid stored thresholds are projected as upstream defaults without mutating reads', async () => {
  const f = await fixture();
  try {
    f.get().compaction = { ...f.get().compaction, triggerRatio: 5, tokenLimit: -100,
      modelTriggerRatios: { 'step/good': .8, 'step/bad': .99 } };
    const before = structuredClone(f.get()), result = f.api.read();
    assert.equal(result.invalidConfiguration, true);
    assert.equal(result.triggerRatio, .85); assert.equal(result.tokenLimit, null);
    assert.deepEqual(result.modelTriggerRatios, { 'step/good': .8 });
    assert.deepEqual(f.get(), before);
    const repaired = f.api.save({ revision: result.revision, configuration: {
      triggerRatio: result.triggerRatio, tokenLimit: result.tokenLimit, modelTriggerRatios: result.modelTriggerRatios,
    } });
    assert.equal(repaired.invalidConfiguration, false);
    assert.equal(f.get().compaction.contextProjection, 'clm-v1');
  } finally { await f.dispose(); }
});

test('unavailable model overrides survive ordinary saves and inherited policy defaults stay untouched', async () => {
  const f = await fixture();
  try {
    f.get().compaction = { ...f.get().compaction, triggerPolicy: 'unknown-policy',
      modelTriggerRatios: { 'removed-provider/old-model': .72 } };
    const initial = f.api.read();
    assert.equal(initial.policy, 'v2');
    assert.equal(initial.invalidConfiguration, false, 'Only editor-owned thresholds are repaired');
    const saved = f.api.save({ revision: initial.revision, configuration: {
      triggerRatio: .85, tokenLimit: null, modelTriggerRatios: initial.modelTriggerRatios,
    } });
    assert.deepEqual(saved.modelTriggerRatios, { 'removed-provider/old-model': .72 });
    assert.equal(f.get().compaction.triggerPolicy, 'unknown-policy');
  } finally { await f.dispose(); }
});

test('linked Desktop roots fail closed before touching the configuration', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'desktop-compaction-link-'));
  try {
    const target = join(parent, 'target');
    await mkdir(target);
    const linkedRoot = join(parent, 'linked');
    await symlink(target, linkedRoot, process.platform === 'win32' ? 'junction' : 'dir');
    const api = createCompactionConfiguration({
      ...upstreamDefaults(.85),
      readGlobalStepConfig: () => { throw new Error('must not read'); },
      updateGlobalStepConfig: () => { throw new Error('must not write'); },
    }, linkedRoot, { STEPCODE_STORAGE_ROOT_DIR: linkedRoot, STEP_CODING_AGENT_DIR: join(linkedRoot, 'agent') });
    assert.throws(() => api.read(), /compaction:profile/);
    assert.throws(() => api.save({ revision: 'a'.repeat(64), configuration: defaultCompactionConfiguration() }), /compaction:profile/);
  } finally { await rm(parent, { recursive: true, force: true }); }
});
test('a linked configuration file also fails closed before reading', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'desktop-compaction-config-link-'));
  const linked = join(parent, 'root', 'config.toml');
  try {
    const root = join(parent, 'root');
    const outside = join(parent, 'outside');
    await mkdir(root); await mkdir(outside);
    await symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
    const api = createCompactionConfiguration({
      ...upstreamDefaults(.85),
      readGlobalStepConfig: () => { throw new Error('must not read'); },
      updateGlobalStepConfig: () => { throw new Error('must not write'); },
    }, root, { STEPCODE_STORAGE_ROOT_DIR: root, STEP_CODING_AGENT_DIR: join(root, 'agent') });
    assert.throws(() => api.read(), /compaction:profile/);
  } finally { await removeLinkEntry(linked); await rm(parent, { recursive: true, force: true }); }
});
test('profile mismatch and malformed compaction tables fail closed', async () => {
  const f = await fixture();
  try {
    f.replace({ compaction: 'invalid' });
    assert.throws(() => f.api.read(), /compaction:unavailable/);
    const invalid = createCompactionConfiguration({
      ...upstreamDefaults(.85),
      readGlobalStepConfig: () => { throw new Error('must not read'); },
      updateGlobalStepConfig: () => { throw new Error('must not write'); },
    }, 'relative/profile', {});
    assert.throws(() => invalid.read(), /compaction:profile/);
  } finally { await f.dispose(); }
});
