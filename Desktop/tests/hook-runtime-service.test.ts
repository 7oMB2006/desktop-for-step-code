import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { HookRunnerError, type TrustedHookScript } from '../electron/hook-runner';
import { hookPost, inspectHookExecutable, parseHookResourceDraft } from '../electron/hook-runtime-actions';
import { HookRuntimeService, hookProjectPath, type HookRuntimeOwner } from '../electron/hook-runtime-service';
import { parseHookRecord, parseHookRuntimeDeclaration, parseHookRuntimeOutput, parseHookRuntimeScope } from '../electron/hook-runtime-schema.mjs';
import { HookRuntimeStore } from '../electron/hook-runtime-store';
import type { HookInstallation } from '../src/hooks-contract';
import type { HookRuntimeHandler, HookRuntimeInput } from '../src/hook-runtime-contract';
import { mkdtemp } from '../scripts/test-profile.mjs';
import { tmpdir } from 'node:os';

const firstProject = 'a'.repeat(64), secondProject = 'b'.repeat(64);
const instance = randomUUID();
const projectPath = 'src/test.txt';
const grantScope = parseHookRuntimeScope({
  id: 'gate', on: 'tool.beforeExecute', origins: ['local', 'subagent'], match: { category: 'write' },
  fields: ['tool.projectPath'], amend: ['tool.projectPath'],
});
const automation = parseHookRuntimeScope({
  id: 'observer', on: 'tool.finished', origins: ['local'], match: { category: 'write' },
  actions: [{ id: 'report', kind: 'artifact.emit', fields: ['status'] }, { id: 'board', kind: 'panel.publish', fields: ['status'] }],
});
const approveGrant = { confirm: async () => {}, assertActive: () => {} };

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-hook-service-')));
  const workspaces = await Promise.all(['first', 'second'].map(async name => {
    const path = join(root, name);
    await mkdir(path);
    return path;
  }));
  let plugins: HookInstallation[] = [];
  const inputs: HookRuntimeInput[] = [];
  const config = {
    reply: {} as unknown, trusted: true,
    run: undefined as undefined | ((signal: AbortSignal, input: HookRuntimeInput) => Promise<unknown>),
    recipe: undefined as undefined | ((cwd: string, signal: AbortSignal) => Promise<void>),
    prepareRecipe: undefined as undefined | (() => void),
    script: undefined as TrustedHookScript | undefined, localRuns: 0,
    setPlugin(handlers: HookRuntimeHandler[], fingerprint = 'c'.repeat(64)) {
      if (!handlers.length) { plugins = []; return; }
      const runtime = parseHookRuntimeDeclaration({ apiVersion: 1, abi: 'wasm-json-v1', handlers });
      plugins = [{ ref: instance, id: 'fixture-hooks', instance, fingerprint, name: 'Fixture',
        file: { schemaVersion: 1, hooksApiVersion: 1, rules: [], runtime },
        modules: new Map(runtime.handlers.map(handler => [handler.module, new Uint8Array([1])])) }];
    },
  };
  const opts = {
    root, supported: true,
    projects: async () => [{ ref: firstProject, label: 'One', trusted: config.trusted }, { ref: secondProject, label: 'Two', trusted: true }],
    projectRoot: async (ref: string) => ref === firstProject && config.trusted ? workspaces[0] : ref === secondProject ? workspaces[1] : undefined,
    plugins: async (instances?: readonly string[]) => plugins.filter(plugin => !instances || instances.includes(plugin.instance)),
    runners: {
      runCommunity: async (_value: Uint8Array, input: HookRuntimeInput, signal?: AbortSignal) => {
        inputs.push(structuredClone(input));
        return config.run ? config.run(signal!, input) : config.reply;
      },
      validateCommunity: async () => {},
      inspectLocalScript: async (path: string, args: string[]) => {
        if (!config.script || config.script.path !== path) throw new Error('not installed');
        assert.deepEqual(args, config.script.args);
        return config.script;
      },
      runLocal: async () => {
        if (!config.script) throw new Error('not installed');
        ++config.localRuns;
        return config.reply;
      },
      runRecipe: async (_recipe: unknown, cwd: string, signal?: AbortSignal, canLaunch?: () => boolean | Promise<boolean>) => {
        if (!config.recipe) throw new Error('not installed');
        config.prepareRecipe?.();
        if (!await canLaunch?.() || signal?.aborted) throw new HookRunnerError('aborted');
        return config.recipe(cwd, signal!);
      },
      drainCancelled: async () => {},
      dispose: async () => {},
    },
    notify: () => 'suppressed' as const,
  };
  const service = new HookRuntimeService(opts);
  t.after(() => service.dispose());
  const owner = (ref = firstProject, origin: HookRuntimeOwner['origin'] = 'local',
    relatedOrigins?: HookRuntimeOwner['relatedOrigins'], controller = new AbortController()): HookRuntimeOwner => {
    let seq = 0;
    return { projectRef: ref, sessionRef: randomUUID(), rawSessionId: 'internal', runRef: randomUUID(),
      origin, relatedOrigins, unattended: origin === 'cron', next: () => ++seq, signal: controller.signal, current: () => !controller.signal.aborted };
  };
  const authorize = async (id: string, protection = false, ref = firstProject, bindings: Record<string, string> = {}) => {
    const { handlers } = await service.pluginSettings(instance);
    const handler = handlers.find(row => row.scope.id === id)!;
    return service.authorizePlugin({ projectRef: ref, handlerId: id, revision: handler.revision, protection, bindings }, instance, approveGrant);
  };
  return { root, service, config, owner, authorize, inputs, opts };
}

const handler = (scope: typeof grantScope) => ({ ...scope, module: `hooks/${scope.id}.wasm` });
const candidate = { category: 'write', toolName: 'write_file', projectPath } as const;

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 200; ++i) {
    if (await check()) return;
    await delay(10);
  }
  assert.fail('expected the service to reach the fixture checkpoint');
}

function checkpoint<T>() {
  let release!: (value: T) => void;
  const ready = new Promise<T>(resolve => { release = resolve; });
  const wait = async (signal: AbortSignal) => {
    signal.throwIfAborted();
    return new Promise<T>((resolve, reject) => {
      const cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      void ready.then(value => { signal.removeEventListener('abort', cancel); resolve(value); });
    });
  };
  return { ready, release, wait };
}

test('unavailable resources remain removable in local settings but are not exposed for plugin binding', async t => {
  const f = await fixture(t);
  f.config.setPlugin([handler(automation)]);
  const resource = {
    id: randomUUID(), revision: randomUUID(), projectRef: firstProject, name: 'Fixture endpoint',
    kind: 'http.postProfile', url: 'http://127.0.0.1:9876/report', fields: ['status'],
  } as const;
  await f.service.addResource({ ...resource, fields: [...resource.fields] }, f.service.epoch);
  assert.equal((await f.service.pluginSettings(instance)).resources.length, 1);
  f.config.trusted = false;
  assert.deepEqual((await f.service.settings()).resources.map(row => row.id), [resource.id]);
  assert.deepEqual((await f.service.pluginSettings(instance)).resources, []);
  assert.deepEqual((await f.service.removeResource(resource.id, resource.revision)).resources, []);
});

test('hook scope accepts omitted lists but rejects explicit null, as in the author schema', () => {
  const scope = { id: 'gate', on: 'tool.beforeExecute', origins: ['local'] };
  assert.deepEqual(parseHookRuntimeScope(scope).fields, []);
  assert.deepEqual(parseHookRuntimeScope({ ...scope, fields: [], amend: [] }).amend, []);
  for (const key of ['fields', 'amend']) {
    assert.throws(() => parseHookRuntimeScope({ ...scope, [key]: null }), /invalid-runtime-definition/u);
    assert.throws(() => parseHookRuntimeDeclaration({
      apiVersion: 1, abi: 'wasm-json-v1', handlers: [{ ...scope, [key]: null, module: 'hooks/gate.wasm' }],
    }), /invalid-runtime-definition/u);
  }
});

test('host text limits count UTF-16 code units in records and path amendments', () => {
  const character = '\u{1f642}';
  const status = character.repeat(160);
  assert.deepEqual(parseHookRecord({ status }), { status });
  assert.throws(() => parseHookRecord({ status: status + character }), /invalid-runtime-definition/u);
  const output = (path: string) => ({ decision: { kind: 'amend', changes: { path } } });
  const path = character.repeat(510) + '.txt';
  assert.deepEqual(parseHookRuntimeOutput(output(path), grantScope), output(path));
  assert.throws(() => parseHookRuntimeOutput(output(path + character), grantScope), /invalid-runtime-definition/u);
});

test('project and mixed-source scoping; required protection survives new or missing receipts and restart', async t => {
  const f = await fixture(t);
  f.config.setPlugin([handler(grantScope)]);
  f.config.reply = { decision: { kind: 'block' } };
  const ungranted = await f.service.before(f.owner(), 'tool.beforeExecute', candidate);
  assert.ok(ungranted);
  assert.equal(f.inputs.length, 0);
  const granted = await f.authorize(grantScope.id, true);
  assert.equal(granted.grants[0].protection, true);
  assert.ok(await f.service.before(f.owner(secondProject), 'tool.beforeExecute', candidate));
  assert.ok(await f.service.before(f.owner(firstProject, 'queue'), 'tool.beforeExecute', candidate));
  assert.equal(await f.service.before(f.owner(firstProject, 'queue', ['local']), 'tool.beforeExecute', candidate), undefined);
  assert.deepEqual(f.inputs.at(-1)?.event.payload, { category: 'write', projectPath });
  f.service.invalidatePlugin('fixture-hooks');
  f.config.setPlugin([handler(grantScope)], 'd'.repeat(64));
  f.service.pluginsChanged();
  const stale = await f.service.settings();
  assert.equal(stale.grants[0].available, false);
  assert.equal(stale.grants[0].protection, true);
  assert.equal(await f.service.before(f.owner(), 'tool.beforeExecute', candidate), undefined);
  assert.equal(await f.service.before(f.owner(), 'tool.beforeExecute', {}, false), undefined);
  const reopened = new HookRuntimeService(f.opts);
  try {
    assert.equal(await reopened.before(f.owner(), 'tool.beforeExecute', candidate), undefined);
    const { grants } = await reopened.settings();
    await reopened.disable(grants[0].key, grants[0].revision, () => {});
    assert.ok(await reopened.before(f.owner(), 'tool.beforeExecute', candidate));
  } finally { await reopened.dispose(); }
});

test('plugin invalidation waits runner cleanup without waiting the capability-dependent Hook queue', async t => {
  const f = await fixture(t);
  f.config.setPlugin([handler(grantScope), handler(automation)]);
  await f.authorize(grantScope.id, true);
  await f.authorize(automation.id);
  const running = checkpoint<AbortSignal>(), proof = checkpoint<void>(), queuedLookup = checkpoint<void>();
  f.config.run = async signal => {
    running.release(signal);
    await proof.wait(signal);
    return { decision: { kind: 'continue' } };
  };
  const before = f.service.before(f.owner(), 'tool.beforeExecute', candidate);
  const blocked = await running.ready;
  const lookup = f.opts.plugins;
  let queueEntered = false;
  f.opts.plugins = async instances => {
    queueEntered = true;
    await queuedLookup.ready;
    return lookup(instances);
  };
  f.service.observe(f.owner(), 'tool.finished', candidate);
  try {
    await until(() => queueEntered);
    f.opts.runners.drainCancelled = async () => {
      assert.ok(blocked.aborted, 'policy cancellation must precede native verification');
      await proof.ready;
    };
    let wrote = false;
    const writing = f.service.invalidatePluginAndDrain('fixture-hooks').then(() => { wrote = true; });
    assert.ok(blocked.aborted);
    await before;
    assert.equal(wrote, false);
    proof.release(undefined);
    await writing;
    assert.equal(wrote, true, 'an independent Hook queue must not block the writer');
    f.service.pluginsChanged();
    f.opts.runners.drainCancelled = async () => { throw new HookRunnerError('release-unconfirmed'); };
    wrote = false;
    await assert.rejects(f.service.invalidatePluginAndDrain('fixture-hooks').then(() => { wrote = true; }),
      /capability:release-unconfirmed/u);
    assert.equal(wrote, false);
  } finally { queuedLookup.release(undefined); }
});

test('a stale disable confirmation cannot revoke the replacement protection or its live permit', async t => {
  const f = await fixture(t);
  f.config.setPlugin([handler(grantScope)]);
  f.config.reply = { decision: { kind: 'continue' } };
  const old = (await f.authorize(grantScope.id, true)).grants[0];
  const fresh = (await f.authorize(grantScope.id, true)).grants[0];
  assert.equal(fresh.key, old.key);
  assert.notEqual(fresh.revision, old.revision);
  const owner = f.owner();
  const ticket = await f.service.before(owner, 'tool.beforeExecute', candidate);
  assert.ok(ticket);
  await assert.rejects(f.service.disable(old.key, old.revision, () => {}), /hooks:stale/u);
  assert.equal(await f.service.revalidate(owner, ticket), true);
  assert.ok((await f.service.settings()).grants.some(row => row.key === fresh.key && row.revision === fresh.revision && row.protection));
});

test('a queued offline disable requires the confirming window to still be current when its write starts', async t => {
  const f = await fixture(t);
  f.config.setPlugin([handler(grantScope)]);
  const { key, revision } = (await f.authorize(grantScope.id, true)).grants[0];
  f.config.trusted = false;
  const before = await f.service.settings();
  assert.ok(before.grants.some(row => row.key === key && row.protection && !row.available));

  const writing = checkpoint<void>(), proceed = checkpoint<void>();
  const projectRoot = f.opts.projectRoot;
  let checks = 0;
  f.opts.projectRoot = async ref => {
    if (ref === secondProject && ++checks === 2) {
      writing.release(undefined);
      await proceed.ready;
    }
    return projectRoot(ref);
  };
  const resource = { id: randomUUID(), revision: randomUUID(), projectRef: secondProject, name: 'Fixture endpoint',
    kind: 'http.postProfile', url: 'http://127.0.0.1:9876/report', fields: ['status'] } as const;
  const writer = f.service.addResource({ ...resource, fields: [...resource.fields] }, f.service.epoch);
  try {
    await writing.ready;
    const epoch = f.service.epoch;
    let current = true, activityChecks = 0;
    const assertActive = () => {
      ++activityChecks;
      if (!current) throw new Error('hooks:unavailable');
    };
    assertActive();
    const denied = assert.rejects(f.service.disable(key, revision, assertActive), /hooks:unavailable/u);
    assert.equal(activityChecks, 1);
    current = false;
    proceed.release(undefined);
    await writer;
    await denied;
    assert.equal(activityChecks, 2);
    assert.equal(f.service.epoch, epoch);
  } finally {
    proceed.release(undefined);
    await writer;
  }

  const reopened = new HookRuntimeService(f.opts);
  try {
    assert.ok((await reopened.settings()).grants.some(row => row.key === key && row.revision === revision && row.protection));
    const allowed = await reopened.disable(key, revision, () => {});
    assert.ok(!allowed.grants.some(row => row.key === key));
  } finally { await reopened.dispose(); }
});

test('an offline disable loses write authority if its window changes during durable staging', async t => {
  const f = await fixture(t);
  f.config.setPlugin([handler(grantScope)]);
  const { key, revision } = (await f.authorize(grantScope.id, true)).grants[0];
  f.config.trusted = false;
  const settingsDirectory = join(f.root, 'desktop-plugins', 'hooks');
  const path = join(settingsDirectory, 'runtime-v1.json');
  const original = await readFile(path);
  const epoch = f.service.epoch;
  let current = true, checks = 0;
  await assert.rejects(f.service.disable(key, revision, () => {
    if (++checks === 1) {
      queueMicrotask(() => { current = false; });
      return;
    }
    assert.ok(readdirSync(settingsDirectory).some(name => name.endsWith('.tmp')));
    if (!current) throw new Error('hooks:unavailable');
  }), /hooks:unavailable/u);
  assert.equal(checks, 2);
  assert.equal(f.service.epoch, epoch);
  assert.deepEqual(await readFile(path), original);
  assert.ok(!(await readdir(settingsDirectory)).some(name => name.endsWith('.tmp')));
});

test('reauthorization cannot weaken required protection if the confirming window expires at the write boundary', async t => {
  const f = await fixture(t);
  f.config.setPlugin([handler(grantScope)]);
  f.config.reply = { decision: { kind: 'continue' } };
  const { key, revision } = (await f.authorize(grantScope.id, true)).grants[0];
  const { handlers: [handlerView] } = await f.service.pluginSettings(instance);
  const owner = f.owner();
  const permit = await f.service.before(owner, 'tool.beforeExecute', candidate);
  assert.ok(permit);

  const directory = join(f.root, 'desktop-plugins', 'hooks'), path = join(directory, 'runtime-v1.json');
  const original = await readFile(path);
  const epoch = f.service.epoch;
  let windowCurrent = true, confirmed = 0, staged: string | undefined;
  const change = HookRuntimeStore.prototype.change;
  const mock = t.mock.method(HookRuntimeStore.prototype, 'change', function(this: HookRuntimeStore,
    ...[apply, boundary]: Parameters<typeof change>) {
    return change.call(this, apply, { ...boundary, beforeCommit: () => {
      staged = readdirSync(directory).find(name => name.endsWith('.tmp'));
      windowCurrent = false;
      boundary?.beforeCommit?.();
    } });
  });
  const input = { projectRef: firstProject, handlerId: grantScope.id, revision: handlerView.revision, protection: false, bindings: {} };
  const confirm: Parameters<HookRuntimeService['authorizePlugin']>[2]['confirm'] = async (row, protection, resources, weakening) => {
    ++confirmed;
    assert.equal(row.key, key);
    assert.equal(protection, false);
    assert.deepEqual(resources, []);
    assert.equal(weakening, true);
  };
  await assert.rejects(f.service.authorizePlugin(input, instance, {
    confirm,
    assertActive: () => { if (!windowCurrent) throw new Error('hooks:unavailable'); },
  }), /hooks:unavailable/u);
  mock.mock.restore();

  assert.ok(staged && !(await readdir(directory)).includes(staged));
  assert.equal(confirmed, 1);
  assert.equal(f.service.epoch, epoch);
  assert.deepEqual(await readFile(path), original);
  assert.ok((await f.service.settings()).grants.some(row => row.key === key && row.revision === revision && row.protection && row.available));
  assert.equal(permit.signal.aborted, false);
  assert.equal(await f.service.revalidate(owner, permit), true);

  const { grants: [updated] } = await f.service.authorizePlugin(input, instance, { ...approveGrant, confirm });
  assert.equal(confirmed, 2);
  assert.equal(updated.key, key);
  assert.notEqual(updated.revision, revision);
  assert.equal(updated.protection, false);
  assert.equal(f.service.epoch, epoch + 1);
  assert.equal(permit.signal.aborted, true);
});

test('optional handlers preserve upstream permission on transport failure, but not invalid decisions or conflicting amendments', async t => {
  const f = await fixture(t);
  const also = { ...grantScope, id: 'other' };
  f.config.setPlugin([handler(grantScope), handler(also)]);
  await f.authorize(grantScope.id);
  f.config.run = async () => { throw new HookRunnerError('unavailable'); };
  assert.ok(await f.service.before(f.owner(), 'tool.beforeExecute', candidate));
  f.config.run = async () => { throw new HookRunnerError('invalid-output'); };
  assert.equal(await f.service.before(f.owner(), 'tool.beforeExecute', candidate), undefined);
  f.config.run = undefined;
  f.config.reply = { decision: { kind: 'allow' } };
  assert.equal(await f.service.before(f.owner(), 'tool.beforeExecute', candidate), undefined);
  f.config.reply = { decision: { kind: 'amend', changes: { path: 'within.txt' } } };
  const owner = f.owner();
  const ticket = await f.service.before(owner, 'tool.beforeExecute', candidate);
  assert.equal(ticket?.path, 'within.txt');
  assert.equal(await f.service.revalidate(owner, ticket!), true);
  await f.authorize(also.id);
  assert.equal(await f.service.revalidate(owner, ticket!), false);
  assert.equal(await f.service.before(f.owner(), 'tool.beforeExecute', candidate), undefined);
  for (const path of ['../escape.txt', '/absolute.txt', 'C:streams', 'one\\two.txt', 'NUL.txt', 'folder/..', 'folder /a']) {
    assert.equal(hookProjectPath(path), undefined);
  }
});

test('managed tasks inherit the parent grant but expose and amend paths only in the verified checkout', async t => {
  const f = await fixture(t);
  const parent = (await f.opts.projectRoot(firstProject))!, checkout = join(f.root, 'managed-task');
  const target = 'target.txt', parentOnly = 'parent-only.txt';
  await mkdir(join(parent, projectPath), { recursive: true });
  await mkdir(join(parent, target));
  await mkdir(join(checkout, parentOnly), { recursive: true });
  await mkdir(join(checkout, 'src'));
  await writeFile(join(checkout, projectPath), 'fixture');
  await writeFile(join(parent, parentOnly), 'fixture');
  f.config.setPlugin([handler(grantScope)]);
  await f.authorize(grantScope.id, true);
  f.config.reply = { decision: { kind: 'amend', changes: { path: target } } };
  assert.equal(await f.service.before(f.owner(), 'tool.beforeExecute', candidate), undefined);
  assert.deepEqual(f.inputs.at(-1)?.event.payload, { category: 'write' });
  const task = { ...f.owner(), taskWorktree: checkout, verifyTaskWorkspace: async () => true };
  const ticket = await f.service.before(task, 'tool.beforeExecute', candidate);
  assert.ok(ticket);
  assert.equal(ticket.path, target);
  assert.deepEqual(f.inputs.at(-1)?.event.payload, { category: 'write', projectPath });
  assert.equal(Object.hasOwn(f.inputs.at(-1)!.event, 'taskWorktree'), false);
  assert.equal(await f.service.revalidate(task, ticket), true);
  assert.equal(await f.service.revalidate(f.owner(), ticket), false);
  assert.equal(await f.service.revalidate({ ...task, taskWorktree: parent }, ticket), false);
  await mkdir(join(checkout, target));
  assert.equal(await f.service.revalidate(task, ticket), false);
  f.config.reply = { decision: { kind: 'amend', changes: { path: parentOnly } } };
  assert.equal(await f.service.before(task, 'tool.beforeExecute', candidate), undefined);

  const noHandler = await f.service.before(task, 'prompt.beforeSubmit', {});
  assert.ok(noHandler);
  f.config.trusted = false;
  assert.equal(await f.service.before(task, 'prompt.beforeSubmit', {}), undefined);
  assert.equal(await f.service.revalidate(task, noHandler), false);
});

test('a synchronous trusted local Hook cannot launch for a stale task checkout', async t => {
  const f = await fixture(t);
  const taskWorktree = join(f.root, 'managed-task');
  await mkdir(taskWorktree);
  const script = f.config.script = { path: join(f.root, 'fixture.cjs'), sha256: '1'.repeat(64), bytes: 1, args: [],
    interpreter: { kind: 'node', path: process.execPath, identity: '2'.repeat(64) } };
  const proposal = await f.service.chooseLocal(script.path, { scope: grantScope, args: [] });
  await f.service.authorizeLocal({ ticket: proposal.ticket, projectRef: firstProject, protection: true, bindings: {} }, approveGrant);
  f.config.reply = { decision: { kind: 'continue' } };
  let available = false, checked = 0;
  const owner = { ...f.owner(), verifyTaskWorkspace: async () => { ++checked; return available; } };
  const task = { ...owner, taskWorktree };
  assert.equal(await f.service.before(task, 'tool.beforeExecute', candidate), undefined);
  assert.equal(f.config.localRuns, 0);
  assert.equal(checked, 1);
  assert.ok(await f.service.before(owner, 'tool.beforeExecute', candidate), 'ordinary local Hooks need no task lookup');
  assert.equal(checked, 1);
  available = true;
  assert.ok(await f.service.before(task, 'tool.beforeExecute', candidate));
  assert.equal(checked, 2);
  assert.equal(f.config.localRuns, 2);
});

test('delayed task Hooks recheck the checkout before handlers and effects, but recipes stay in the granted parent', async t => {
  const f = await fixture(t);
  const scope = parseHookRuntimeScope({ ...automation, fields: ['tool.projectPath'], actions: [
    { id: 'board', kind: 'panel.publish', fields: ['status'] }, { id: 'recipe', kind: 'command.runRecipe', fields: [] },
  ] });
  const parent = (await f.opts.projectRoot(firstProject))!, checkout = join(f.root, 'managed-task');
  await mkdir(join(parent, projectPath), { recursive: true });
  await mkdir(join(checkout, 'src'), { recursive: true });
  const executable = join(f.root, 'fixture-recipe.exe');
  await writeFile(executable, 'Mocked recipe, never executed', { mode: 0o700 });
  const resource = { id: randomUUID(), revision: randomUUID(), projectRef: firstProject, name: 'Fixture recipe',
    kind: 'command.runRecipe' as const, args: [], ...await inspectHookExecutable(executable) };
  f.config.setPlugin([handler(scope)]);
  await f.service.addResource(resource, f.service.epoch);
  await f.authorize(scope.id, false, firstProject, { recipe: resource.id });
  const calls: string[] = [];
  f.config.recipe = async cwd => { calls.push(cwd); };
  f.config.reply = { actions: [{ id: 'board', params: { status: 'ready' } }, { id: 'recipe', params: {} }] };
  let available = true;
  const task = { ...f.owner(), taskWorktree: checkout, verifyTaskWorkspace: async () => available };
  f.service.observe(task, 'tool.finished', candidate);
  await until(() => calls.length === 1);
  assert.deepEqual(calls, [parent]);
  assert.deepEqual(f.inputs[0].event.payload, { category: 'write', projectPath });
  assert.equal((await f.service.panel(instance, firstProject)).length, 1);

  let invalidateAtDispatch = false;
  f.config.run = async () => { invalidateAtDispatch = true; return f.config.reply; };
  const projectRoot = f.opts.projectRoot;
  f.opts.projectRoot = async ref => {
    if (invalidateAtDispatch) { invalidateAtDispatch = false; available = false; }
    return projectRoot(ref);
  };
  f.service.observe(task, 'tool.finished', candidate);
  await until(async () => (await f.service.settings()).history.filter(row => row.actionId && row.status === 'cancelled').length === 2);
  assert.equal(f.inputs.length, 2, 'the observation completed before the checkout went stale');
  assert.deepEqual(calls, [parent]);
  assert.equal((await f.service.panel(instance, firstProject)).length, 1);

  f.service.observe(task, 'tool.finished', candidate);
  await until(async () => (await f.service.settings()).history.some(row => !row.actionId && row.status === 'cancelled'));
  assert.equal(f.inputs.length, 2, 'stale task jobs do not start another handler');

  available = true;
  f.config.run = undefined;
  f.config.prepareRecipe = () => { available = false; };
  f.service.observe(task, 'tool.finished', candidate);
  await until(async () => (await f.service.settings()).history.filter(row => row.actionId === 'recipe' && row.status === 'cancelled').length === 2);
  assert.deepEqual(calls, [parent], 'the checkout is checked again after recipe preparation');
});

test('async state and panel are grant-and-project scoped; reports are structured and stopped work is not replayed', async t => {
  const f = await fixture(t);
  f.config.setPlugin([handler(automation)]);
  const granted = await f.authorize(automation.id);
  f.config.reply = { state: { count: 2 }, actions: [{ id: 'board', params: { status: 'ready' } }, { id: 'report', params: { status: 'ready' } }] };
  const owner = f.owner();
  f.service.observe(owner, 'tool.finished', candidate);
  const directory = join(f.root, 'desktop-plugins', 'hooks', 'artifacts');
  let panel = await f.service.panel(instance, firstProject);
  let files: string[] = [];
  for (let i = 0; i < 80 && (!panel.length || !files.length); ++i) {
    await delay(10);
    panel = await f.service.panel(instance, firstProject);
    files = (await readdir(directory).catch(() => [] as string[])).filter(name => name.endsWith('.json'));
  }
  assert.equal(panel.length, 1);
  assert.equal(files.length, 1);
  assert.deepEqual(panel[0].fields, { status: 'ready' });
  assert.deepEqual((await f.service.panel(instance, secondProject)), []);
  assert.deepEqual(JSON.parse(await readFile(join(directory, files[0]), 'utf8')).fields, { status: 'ready' });
  assert.deepEqual(f.inputs[0].event.payload, { category: 'write' });
  const controller = new AbortController();
  let finish: (value: unknown) => void = () => {};
  f.config.run = async () => new Promise(resolve => { finish = resolve; });
  f.service.observe(f.owner(firstProject, 'local', undefined, controller), 'tool.finished', candidate);
  for (let i = 0; i < 80 && f.inputs.length < 2; ++i) await delay(10);
  assert.deepEqual(f.inputs[1].state, { count: 2 });
  controller.abort();
  finish(f.config.reply);
  await f.service.disable(granted.grants[0].key, granted.grants[0].revision, () => {});
  assert.deepEqual(await f.service.panel(instance, firstProject), []);
});

test('project retirement aborts only its own jobs and tickets while durable cleanup is pending', { timeout: 10000 }, async t => {
  const f = await fixture(t);
  const scope = parseHookRuntimeScope({
    id: 'progress', on: 'tool.progress', origins: ['local'], match: { category: 'write', phase: 'updated' },
    actions: [{ id: 'board', kind: 'panel.publish', fields: ['status'] }, { id: 'recipe', kind: 'command.runRecipe', fields: [] }],
  });
  f.config.setPlugin([handler(grantScope), handler(scope)]);
  const executable = join(f.root, 'fixture-recipe.exe');
  await writeFile(executable, 'Mocked recipe, never executed', { mode: 0o700 });
  const identity = await inspectHookExecutable(executable);
  for (const projectRef of [firstProject, secondProject]) {
    const resource = { id: randomUUID(), revision: randomUUID(), projectRef, name: 'Fixture recipe',
      kind: 'command.runRecipe' as const, args: [], ...identity };
    await f.service.addResource(resource, f.service.epoch);
    await f.authorize(grantScope.id, true, projectRef);
    await f.authorize(scope.id, false, projectRef, { recipe: resource.id });
  }
  const owners = [f.owner(firstProject), f.owner(secondProject)] as const;
  const decision = { decision: { kind: 'require-confirmation' } };
  f.config.reply = decision;
  const [firstTicket, secondTicket] = await Promise.all(owners.map(owner => f.service.before(owner, 'tool.beforeExecute', candidate)));
  const emptyTicket = await f.service.before(owners[0], 'prompt.beforeSubmit', {});
  assert.ok(firstTicket?.requireConfirmation && secondTicket?.requireConfirmation && emptyTicket && !emptyTicket.grants.length);

  const decide = checkpoint<typeof decision>(), finishEffect = checkpoint<void>();
  const evaluating = new Map<string, AbortSignal>();
  const running = new Map<string, AbortSignal>();
  const completed: string[] = [];
  f.config.run = async (signal, { event, state }) => {
    if (event.type === 'tool.beforeExecute') {
      evaluating.set(event.projectRef, signal);
      return decide.wait(signal);
    }
    const count = Number(state.count ?? 0) + 1;
    return { state: { count }, actions: [{ id: 'board', params: { status: String(count) } },
      ...(count === 2 ? [{ id: 'recipe', params: {} }] : [])] };
  };
  const firstCwd = await f.opts.projectRoot(firstProject);
  f.config.recipe = async (cwd, signal) => {
    const ref = cwd === firstCwd ? firstProject : secondProject;
    running.set(ref, signal);
    await finishEffect.wait(signal);
    completed.push(ref);
  };
  const progress = (ref: string) => f.service.observe(f.owner(ref), 'tool.progress', { ...candidate, phase: 'updated' });
  const hasPanel = async (ref: string, status: string) =>
    (await f.service.panel(instance, ref)).some(row => row.fields.status === status);
  const [pendingFirst, pendingSecond] = owners.map(owner => f.service.before(owner, 'tool.beforeExecute', candidate));
  const purgeEntered = checkpoint<void>(), allowPurge = checkpoint<void>();
  let retired: Promise<void> | undefined;
  try {
    progress(firstProject); progress(secondProject);
    await until(async () => await hasPanel(firstProject, '1') && await hasPanel(secondProject, '1'));
    progress(firstProject);
    await until(() => running.has(firstProject));
    progress(secondProject);
    await until(async () => (await f.service.settings()).history.filter(row => row.projectRef === secondProject
      && row.type === 'tool.progress' && row.handlerId === scope.id && !row.actionId && row.status === 'ran').length === 2);
    await until(() => evaluating.size === 2);

    const read = HookRuntimeStore.prototype.read;
    let held = false;
    t.mock.method(HookRuntimeStore.prototype, 'read', function(this: HookRuntimeStore) {
      if (held) return read.call(this);
      held = true;
      purgeEntered.release();
      return allowPurge.ready.then(() => read.call(this));
    });
    retired = f.service.forgetProject(firstProject);
    await purgeEntered.ready;
    assert.equal(firstTicket.signal.aborted, true);
    assert.equal(emptyTicket.signal.aborted, true);
    assert.equal(evaluating.get(firstProject)?.aborted, true);
    assert.equal(running.get(firstProject)?.aborted, true);
    assert.equal(evaluating.get(secondProject)?.aborted, false);
    assert.equal(await pendingFirst, undefined);
    assert.deepEqual(await f.service.panel(instance, firstProject), []);
    assert.equal(await hasPanel(secondProject, '1'), true);

    decide.release(decision);
    const freshTicket = await pendingSecond;
    assert.ok(freshTicket?.requireConfirmation);
    assert.equal(await f.service.revalidate(owners[1], freshTicket), true);
    assert.equal(await f.service.revalidate(owners[1], secondTicket), true);
    await until(() => running.has(secondProject));
    assert.equal(running.get(secondProject)?.aborted, false);
    progress(secondProject);
    assert.deepEqual(completed, []);
    finishEffect.release();
    await until(() => hasPanel(secondProject, '3'));
    assert.deepEqual(completed, [secondProject]);
    assert.deepEqual(f.inputs.filter(input => input.event.projectRef === secondProject && input.event.type === 'tool.progress')
      .map(input => input.state), [{}, { count: 1 }, { count: 2 }]);

    allowPurge.release();
    await retired;
    assert.equal(await f.service.revalidate(owners[0], firstTicket), false);
    assert.equal(await f.service.revalidate(owners[0], emptyTicket), false);
    assert.equal(await f.service.revalidate(owners[1], freshTicket), true);
    assert.equal(await hasPanel(secondProject, '3'), true);
    const settings = await f.service.settings();
    assert.deepEqual(settings.grants.map(row => row.projectRef), [secondProject, secondProject]);
    assert.deepEqual(settings.resources.map(row => row.projectRef), [secondProject]);
  } finally {
    decide.release(decision);
    finishEffect.release();
    allowPurge.release();
    await retired;
  }
});

test('HTTP profile enforces the approved destination, fields, no redirect and cancellation at dispatch', async t => {
  const requests: { path?: string; body: unknown }[] = [];
  const server = createServer((request, response) => {
    let bytes = '';
    request.on('data', value => { bytes += value.toString('utf8'); });
    request.on('end', () => {
      requests.push({ path: request.url, body: JSON.parse(bytes) });
      if (request.url === '/move') response.writeHead(307, { Location: '/not-approved' }).end();
      else response.writeHead(204).end();
    });
  });
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}`;
  const create = (path: string) => ({
    ...parseHookResourceDraft({ kind: 'http.postProfile', name: 'Fixture', projectRef: firstProject, url: url + path, fields: ['status'] }),
    id: randomUUID(), revision: randomUUID(),
  });
  const approved = create('/approved'), redirect = create('/move');
  assert.equal(approved.kind, 'http.postProfile');
  assert.equal(redirect.kind, 'http.postProfile');
  await hookPost(approved, { status: 'ok' }, AbortSignal.timeout(2_000), () => true);
  await assert.rejects(hookPost(approved, { different: 'no' }, AbortSignal.timeout(2_000), () => true), /invalid-fields/u);
  await assert.rejects(hookPost(approved, {}, AbortSignal.timeout(2_000), () => false), /cancelled/u);
  await assert.rejects(hookPost(redirect, {}, AbortSignal.timeout(2_000), () => true), /delivery-failed/u);
  assert.deepEqual(requests, [{ path: '/approved', body: { status: 'ok' } }, { path: '/move', body: {} }]);
  assert.throws(() => parseHookResourceDraft({ kind: 'http.postProfile', name: 'Unsafe', projectRef: firstProject,
    url: 'http://192.0.2.1/upload', fields: [] }), /invalid-endpoint/u);
});
