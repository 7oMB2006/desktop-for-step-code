import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { HooksService, type HookInput } from '../electron/hooks-service';
import { parseHookFile, parseHookRule } from '../electron/hooks-schema.mjs';
import type { HookInstallation, HookRule } from '../src/hooks-contract';

const primary = 'a'.repeat(64);
const secondary = 'b'.repeat(64);
const preset = { id: 'local.notify', params: { preset: 'task-finished' } } as const;
const localRule: HookRule = { id: 'reminder', on: 'task.completed', match: {}, action: preset };
const pluginRule: HookRule = {
  id: 'reminder', on: 'tool.progress', match: { category: 'command' },
  action: { id: 'plugin:progress-board/show', params: {} },
};
const definition = (rules: unknown[]) => ({ schemaVersion: 1, hooksApiVersion: 1, rules });
const installation = (): HookInstallation => {
  const ref = randomUUID();
  return {
    ref, instance: ref, id: 'progress-board', fingerprint: 'c'.repeat(64), name: 'Progress board',
    file: parseHookFile({
      ...definition([pluginRule]), actions: [{ id: 'show', kind: 'status-card', view: 'progress' }],
    }, 'progress-board'),
  };
};

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-hook-service-'));
  const item = installation();
  const plugins: HookInstallation[] = [item];
  const projects = [
    { ref: primary, label: 'Project A', trusted: true },
    { ref: secondary, label: 'Project B', trusted: true },
  ];
  const notifications: string[] = [];
  const trust: { gate?: Promise<boolean> } = {};
  const create = () => new HooksService({
    root, projects: async () => projects, plugins: async () => plugins,
    projectTrusted: async ref => trust.gate ?? projects.some(project => project.ref === ref && project.trusted),
    notify: context => {
      assert.ok(context.isCurrent());
      notifications.push(context.sessionId);
      return 'requested';
    },
  });
  const hooks = create();
  t.after(async () => {
    // dispose flushes pending history to this directory.
    await hooks.dispose();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return { hooks, root, item, plugins, projects, notifications, create, trust };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  for (let i = 0; i < 100; ++i) {
    const value = await read();
    if (done(value)) return value;
    await delay(10);
  }
  assert.fail('Hook condition was not observed');
}

test('strict Hook parser denies executable, external, cross-package and unexpected declarations', () => {
  assert.doesNotThrow(() => parseHookFile(definition([localRule])));
  assert.throws(() => parseHookFile({ ...definition([]), hooksApiVersion: 2 }), /unsupported-version/u);
  assert.throws(() => parseHookFile(definition([localRule, localRule])), /invalid-definition/u);
  assert.throws(() => parseHookFile(definition([{ ...localRule, command: 'test' }])), /invalid-definition/u);
  assert.throws(() => parseHookRule({ ...localRule, action: { id: preset.id, params: { ...preset.params, url: 'https://invalid.example' } } }));
  assert.throws(() => parseHookRule({ ...pluginRule, match: { tool: 'arbitrary' } }));
  assert.throws(() => parseHookRule({ ...pluginRule, action: { id: 'plugin:../show', params: {} } }));
  assert.throws(() => parseHookFile({
    ...definition([localRule]), actions: [{ id: 'show', kind: 'status-card', view: 'progress' }],
  }, 'progress-board'));
  assert.throws(() => parseHookFile({
    ...definition([pluginRule]), actions: [{ id: 'show', kind: 'status-card', view: 'progress' }],
  }, 'other-plugin'));
  assert.throws(() => parseHookFile({
    ...definition([]), actions: [{ id: 'show', kind: 'status-card', view: 'progress', entry: 'file.js' }],
  }, 'progress-board'));
});

test('user and project rules share a store, require explicit approval and do not replay after restart', async t => {
  const { hooks, create, notifications, projects } = await fixture(t);
  const saved = (await hooks.saveUser({ projectRef: primary, rule: localRule })).rules[0];
  const preview = await hooks.previewProject(primary, definition([localRule]));
  await assert.rejects(() => hooks.importProject(primary, definition([{ ...localRule, id: 'changed' }]), preview.revision), /stale/u);
  const imported = await hooks.importProject(primary, definition([localRule]), preview.revision);
  assert.equal(imported.rules.length, 2);
  assert.equal(imported.rules.find(row => row.source === 'user')?.key, saved.key);
  assert.ok(imported.rules.every(row => !row.enabled));
  for (const row of imported.rules) await hooks.setEnabled({ key: row.key, revision: row.revision, enabled: true });
  await assert.rejects(() => hooks.setEnabled({ key: saved.key, revision: saved.revision, enabled: false }), /stale/u);

  hooks.publish(secondary, 'wrong-project', 'different-run', { type: 'task.completed' });
  hooks.publish(primary, 'secret-session-id', 'ineligible-run', { type: 'task.completed' }, () => false);
  hooks.publish(primary, 'secret-session-id', 'local-run', { type: 'task.completed' });
  hooks.publish(primary, 'secret-session-id', 'local-run', { type: 'task.completed' });
  const history = await until(() => hooks.settings(), value => value.history.length === 2);
  assert.deepEqual(notifications, ['secret-session-id']);
  assert.deepEqual(history.history.map(row => row.status).sort(), ['deduplicated', 'requested']);
  assert.equal(new Set(history.history.map(row => row.eventId)).size, 1);
  assert.doesNotMatch(JSON.stringify(history.history), /secret-session-id|local-run|wrong-project/u);

  await hooks.dispose();
  const reopened = create();
  try {
    const state = await reopened.settings();
    assert.equal(state.history.length, 2);
    assert.equal(state.rules.filter(row => row.enabled).length, 2);
    assert.equal(notifications.length, 1);
    await reopened.forgetProject(primary);
    projects[0].trusted = true;
    assert.ok((await reopened.settings()).rules.every(row => !row.enabled));
  } finally { await reopened.dispose(); }
});

test('plugin views require exact scope and whitelist live fields, including for user-declared references', async t => {
  const { hooks, item, plugins } = await fixture(t);
  const installed = await hooks.pluginSettings(item.ref);
  const declared = installed.rules.find(row => row.projectRef === primary)!;
  assert.equal(declared.enabled, false);
  assert.deepEqual(await hooks.progress(item.ref, 'progress', primary), { rows: [], partial: false });
  const saved = (await hooks.saveUser({ projectRef: primary, rule: pluginRule })).rules[0];
  assert.equal(saved.enabled, false);
  const approval = { key: saved.key, revision: saved.revision, approvalRevision: saved.approvalRevision, enabled: true };
  plugins[0] = { ...item, fingerprint: 'd'.repeat(64) };
  await assert.rejects(() => hooks.setEnabled(approval), /hooks:stale/u);
  plugins[0] = item;
  await hooks.setEnabled(approval);

  const sentinel = 'DO-NOT-FORWARD-private-data';
  const event = {
    type: 'tool.progress', category: 'command', phase: 'announced', callId: sentinel,
    params: { cwd: sentinel }, command: sentinel, partialResult: sentinel, rawArgs: sentinel,
  } as unknown as HookInput;
  hooks.publish(primary, sentinel, 'original-run', event);
  hooks.publish(secondary, 'wrong-session', 'original-run', { type: 'task.completed' });
  hooks.publish(primary, 'wrong-session', 'original-run', event);
  hooks.publish(secondary, sentinel, 'other-run', event);
  hooks.publish(primary, sentinel, 'original-run', { ...event, phase: 'ended', outcome: 'returned' } as HookInput);
  hooks.publish(primary, sentinel, 'original-run', { ...event, phase: 'ended', outcome: 'reported_error' } as HookInput);
  const visible = await until(() => hooks.progress(item.ref, 'progress', primary), view => view.rows[0]?.phase === 'ended');
  assert.equal(visible.rows.length, 1);
  assert.equal(visible.rows[0].outcome, 'returned');
  assert.deepEqual(Object.keys(visible.rows[0]).sort(), ['at', 'category', 'outcome', 'phase', 'runRef', 'sessionRef', 'toolRef']);
  assert.deepEqual(await hooks.progress(item.ref, 'progress', secondary), { rows: [], partial: false });
  assert.doesNotMatch(JSON.stringify([visible, (await hooks.settings()).history]), /DO-NOT-FORWARD|secret|original-run|wrong-session|cwd/u);
  assert.equal((await hooks.pluginSettings(item.ref)).history.length, 2);

  const enabled = (await hooks.settings()).rules.find(row => row.key === saved.key)!;
  await hooks.setEnabled({ key: enabled.key, revision: enabled.revision, enabled: false });
  assert.deepEqual(await hooks.progress(item.ref, 'progress', primary), { rows: [], partial: false });
  assert.deepEqual((await hooks.pluginSettings(item.ref)).history, []);
});

test('revoke in-flight validation and require a new grant after the installed package changes', async t => {
  const { hooks, item, plugins, trust } = await fixture(t);
  const pluginRow = (await hooks.pluginSettings(item.ref)).rules.find(row => row.projectRef === primary)!;
  const grant = { ref: item.ref, projectRef: primary, ruleId: pluginRow.rule.id, revision: pluginRow.revision, enabled: true };
  await hooks.setPluginEnabled(grant);
  let release: (value: boolean) => void = () => {};
  trust.gate = new Promise(resolve => { release = resolve; });

  hooks.publish(primary, 'session', 'run', { type: 'tool.progress', category: 'command', phase: 'announced', callId: 'a' });
  await delay(10);
  await hooks.setPluginEnabled({ ...grant, enabled: false });
  trust.gate = undefined;
  release(true);
  assert.deepEqual(await hooks.progress(item.ref, 'progress', primary), { rows: [], partial: false });
  assert.equal((await hooks.settings()).history.length, 0);

  await hooks.setPluginEnabled(grant);
  hooks.publish(primary, 'session', 'run', { type: 'tool.progress', category: 'command', phase: 'announced', callId: 'b' });
  await until(() => hooks.progress(item.ref, 'progress', primary), view => view.rows.length > 0);
  hooks.invalidatePlugin(item.id);
  plugins[0] = { ...item, fingerprint: 'd'.repeat(64) };
  await hooks.refreshPlugins();
  await assert.rejects(() => hooks.setPluginEnabled(grant), /hooks:stale/u);
  assert.deepEqual(await hooks.progress(item.ref, 'progress', primary), { rows: [], partial: false });
  assert.equal((await hooks.pluginSettings(item.ref)).history.length, 0);

  plugins[0] = item;
  assert.equal((await hooks.pluginSettings(item.ref)).rules.some(row => row.enabled), false);
});

test('unknown on-disk config is preserved and does not enable actions', async t => {
  const { hooks, root, notifications } = await fixture(t);
  await mkdir(join(root, 'desktop-plugins', 'hooks'), { recursive: true });
  const path = join(root, 'desktop-plugins', 'hooks', 'rules.json');
  const future = '{"schemaVersion":99,"rules":[]}\n';
  await writeFile(path, future);
  await assert.rejects(() => hooks.settings(), /invalid-store/u);
  await assert.rejects(() => hooks.saveUser({ projectRef: primary, rule: localRule }), /invalid-store/u);
  await assert.doesNotReject(() => hooks.forgetProject(primary));
  hooks.publish(primary, 'session', 'run', { type: 'task.completed' });
  await hooks.dispose();
  assert.equal(await readFile(path, 'utf8'), future);
  assert.deepEqual(notifications, []);
});
