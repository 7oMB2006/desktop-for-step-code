import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { HistoryEntry } from '../electron/session-branching';
import type { WorkerTransport } from '../electron/session-runtimes';
import { SshWorkspaceHost } from '../electron/ssh-host-core';
import { projectSshCommands, projectSshSummary } from '../electron/ssh-host-projection';
import { SshHostHistory } from '../electron/ssh-host-history';
import { SshHostWorkspaces } from '../electron/ssh-host-workspaces';
import type { Message, RuntimeEvent } from '../src/contracts';
import { pendingPlanReview, planReview } from '../src/plan-review';
import type { SshArgs, SshOperation, SshValue, SshWireReply } from '../src/ssh-workspace';
import { sshSessionTitle } from '../src/ssh-workspace';

type Entry = HistoryEntry & { customType?: string; data?: unknown };
class Transport implements WorkerTransport {
  sessionId = randomUUID();
  sessionFile: string;
  entries: Entry[] = [];
  calls: { type: string; args?: Record<string, unknown> }[] = [];
  answers: Record<string, unknown>[] = [];
  startArgs: string[] = [];
  running = false;
  stopped = false;
  prompt?: () => Promise<unknown>;
  beforeAbort?: () => Promise<void>;
  beforeState?: () => Promise<void>;
  nativeState: Record<string, unknown> = {};
  models: Record<string, unknown>[] = [];
  ignoreSelection = false;
  supportsAsk = true;
  commands: Record<string, unknown>[] = [];
  constructor(readonly receive: (event: RuntimeEvent) => void, root: string) {
    this.sessionFile = join(root, `${this.sessionId}.jsonl`);
  }
  start(_node: string, _entry: string, _cwd: string, _env: NodeJS.ProcessEnv, args: string[] = []) { this.startArgs = args; }
  async request(type: string, args?: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ type, args });
    if (type === 'get_state') {
      await this.beforeState?.();
      return { sessionId: this.sessionId, sessionFile: this.sessionFile, isStreaming: this.running,
        isCompacting: false, pendingMessageCount: 0, desktopBackgroundCommands: { version: 1, count: 0 }, ...this.nativeState };
    }
    if (type === 'get_entries') return { entries: this.entries.slice(), leafId: this.entries.at(-1)?.id ?? null };
    if (type === 'get_available_models') return { models: this.models };
    if (type === 'set_model' && !this.ignoreSelection)
      this.nativeState.model = this.models.find(model => model.provider === args?.provider && model.id === args?.modelId);
    if (type === 'set_thinking_level') this.nativeState.thinkingLevel = args?.level;
    if (type === 'get_commands') return { commands: [...['plan', ...(this.supportsAsk ? ['permissions'] : [])]
      .map(name => ({ name, source: 'extension' })), ...this.commands] };
    if (type === 'switch_session') {
      this.sessionFile = String(args?.sessionPath);
      const saved = JSON.parse(await readFile(this.sessionFile, 'utf8'));
      this.sessionId = saved.sessionId;
      this.entries = saved.entries;
    }
    if (type === 'prompt') {
      if (args?.message === '/permissions ask --session') {
        this.receive({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'step-permission', statusText: 'Mode: Ask' });
      } else if (args?.message === '/plan') {
        const previous = [...this.entries].reverse().find(item => item.customType === 'step-plan')?.data as { enabled?: boolean } | undefined;
        this.append({ type: 'custom', customType: 'step-plan', data: { enabled: !previous?.enabled } });
      } else await this.prompt?.();
    }
    if (type === 'abort') {
      await this.beforeAbort?.();
      this.finish('Aborted', 'aborted');
    }
    return {};
  }
  private append(entry: Omit<Entry, 'id' | 'parentId'>) {
    this.entries.push({ ...entry, id: randomUUID(), parentId: this.entries.at(-1)?.id ?? null });
  }
  message(message: Message, phase: 'start' | 'end' = 'end') {
    this.append({ type: 'message', message });
    this.receive({ type: `message_${phase}`, message });
  }
  begin(text: string) {
    this.running = true;
    this.receive({ type: 'agent_start' });
    this.message({ role: 'user', content: text }, 'start');
  }
  end(text: string, stopReason = 'stop') {
    this.message({ role: 'assistant', content: text, stopReason });
    this.receive({ type: 'agent_end' });
  }
  settle() { this.running = false; this.receive({ type: 'agent_settled' }); }
  finish(text: string, stopReason = 'stop') { this.end(text, stopReason); this.settle(); }
  async save() { await writeFile(this.sessionFile, JSON.stringify({ sessionId: this.sessionId, entries: this.entries })); }
  respond(value: Record<string, unknown>) { this.answers.push(value); }
  async stop() { this.stopped = true; }
}
async function fixture(t: TestContext, options: { terminal?: boolean; supportsAsk?: boolean; models?: Record<string, unknown>[] } = {}) {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, 'dfsc-ssh-host-'));
  const profile = join(root, 'private'), storage = join(profile, 'step');
  const first = join(root, 'project-a'), second = join(root, 'project-b');
  const hosts: SshWorkspaceHost[] = [];
  const transports: Transport[] = [];
  t.after(async () => {
    for (const host of hosts) await host.shutdown();
    const target = await realpath(root);
    assert.equal(dirname(target), temp);
    assert.match(basename(target), /^dfsc-ssh-host-[\w-]+$/);
    await rm(target, { recursive: true, force: true });
  });
  await Promise.all([mkdir(first), mkdir(second), mkdir(storage, { recursive: true })]);
  const workspaces = await SshHostWorkspaces.create([first, second], profile);
  async function start() {
    const history = await SshHostHistory.create(profile, storage);
    const host = new SshWorkspaceHost({
      history, workspaces, node: process.execPath, entry: 'step',
      platform: 'linux', arch: 'x64', environment: {},
      terminalHost: options.terminal ? resolve('tests/fixtures/terminal-host.cjs') : undefined,
      transport: receive => {
        const transport = new Transport(receive, history.sessionRoot);
        if (options.models) {
          transport.models = options.models;
          transport.nativeState = { model: options.models[0], thinkingLevel: 'off' };
        }
        transport.supportsAsk = options.supportsAsk ?? true;
        transports.push(transport);
        return transport;
      },
    });
    hosts.push(host);
    return { host, epoch: host.hello().epoch };
  }
  const connection = await start();
  return { ...connection, transports, start, projectId: workspaces.items[0].id, otherProject: workspaces.items[1].id, root: first };
}
const request = <Op extends SshOperation>(host: SshWorkspaceHost, op: Op, args: SshArgs<Op>) =>
  host.invoke({ id: randomUUID(), op, args });
async function call<Op extends SshOperation>(host: SshWorkspaceHost, op: Op, args: SshArgs<Op>): Promise<SshValue<Op>> {
  const reply = await request(host, op, args);
  assert.ok(reply.ok, JSON.stringify(reply));
  return reply.value as SshValue<Op>;
}
async function failure(requested: Promise<SshWireReply>, code: string) {
  const reply = await requested;
  assert.ok(!reply.ok, JSON.stringify(reply));
  assert.equal(reply.error.code, code);
}

test('SSH file.read withholds previews of ordinary files containing credentials', async t => {
  const { host, epoch, projectId, root } = await fixture(t);
  assert.equal(host.hello().guardedPreview, true);
  const files = {
    'config.json': (value: string) => JSON.stringify({ profiles: [{ apiKey: value }] }, null, 2),
    'settings.yaml': (value: string) => `database:\n  password: |-\n    ${value}\n`,
    'environment.yaml': (value: string) => `env:\n  "STEPFUN_API_KEY": "${value}"\n`,
    'providers.toml': (value: string) => `[service]\n"access_token" = """\n${value}\n"""\n`,
    'request.txt': (value: string) => `Authorization: Bearer ${value}\n`,
    'response.txt': (value: string) => `Set-Cookie: session=${value}; HttpOnly\n`,
    'extended-headers.txt': (value: string) => `Authorization: Bearer ${value}${'x'.repeat(64 * 1024)}\n`,
  };
  for (const [path, content] of Object.entries(files)) {
    const marker = `fixture-only-${randomUUID()}`;
    await writeFile(join(root, path), content(marker));
    const reply = await request(host, 'file.read', { epoch, projectId, path });
    assert.equal(JSON.stringify(reply).includes(marker), false, `Fixture credential escaped from ${path}`);
    assert.deepEqual(reply, { id: reply.id, ok: false, error: {
      code: 'host-failed', message: 'Operation could not be completed on the SSH host',
    } });
  }

  const path = 'preferences.json';
  const text = '{\r\n  "title": "\u6d4b\u8bd5",\r\n  "retries": 2\r\n}\r\n';
  await writeFile(join(root, path), text);
  assert.deepEqual(await call(host, 'file.read', { epoch, projectId, path }),
    { path, name: path, size: Buffer.byteLength(text), text });
});

async function until(predicate: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (await predicate()) return;
    await wait(10);
  }
  assert.fail('Timed out waiting for SSH host fixture');
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test('SSH slash projection excludes shadowed, reserved and malformed commands and private summary data', () => {
  const prompts = ['brief', 'brief', '摘要', 'permissions', 'clear', 'clm', 'skill:fake', '_desktop_goal_input', 'bad name', 'a/b', 'shadow']
    .map(name => ({ name, source: 'prompt', description: 'token=private-description', sourceInfo: { path: 'private-file' } }));
  const catalog = projectSshCommands([...prompts, { name: 'shadow', source: 'extension' },
    { name: 'skill:check', source: 'skill' }, { name: 'other', source: 'skill' }], false);
  assert.deepEqual(catalog.filter(c => c.source !== 'desktop').map(c => c.name), ['brief', '摘要', 'skill:check']);
  assert.doesNotMatch(JSON.stringify(catalog), /private-|sourceInfo/);
  const summary = projectSshSummary({ sessionId: 's', status: { agents: ['private-path'], endpoint: 'https://private-host' },
    tasks: { tasks: [{ id: '1', subject: 'Task', description: 'secret=private-token', status: 'completed' }] },
    mcp: [{ name: 'docs', status: 'connected', toolCount: 4, command: 'private-config' }] }, 's', 145);
  assert.equal(summary.totalTokens, 145);
  assert.deepEqual(summary.mcp, [{ name: 'docs', status: 'connected', toolCount: 4 }]);
  assert.doesNotMatch(JSON.stringify(summary), /private-/);
  assert.throws(() => projectSshSummary({ sessionId: 'other' }, 's'));
});

test('SSH templates use live command identity, native receipts and unexpanded transcript text', async t => {
  const { host, epoch, projectId, transports, otherProject } = await fixture(t);
  const opened = await call(host, 'session.open', { epoch, projectId, actionId: randomUUID() });
  const worker = transports[0], scope = { epoch, projectId, sessionId: opened.session.id };
  const submit = { ...scope, actionId: randomUUID(), turnId: null, message: '/brief 变更' };
  worker.commands = [{ name: 'brief', source: 'prompt' }];
  await failure(request(host, 'session.commands', { ...scope, projectId: otherProject }), 'unknown-session');
  await call(host, 'session.commands', scope);
  for (const message of ['/permissions full-access', '/_desktop_goal_input {}', '/init', '/unknown', ' /brief'])
    await failure(request(host, 'session.submit', { ...submit, actionId: randomUUID(), message }), 'invalid');
  const started = await call(host, 'session.submit', submit);
  await until(() => worker.calls.some(c => c.args?.message === submit.message));
  assert.equal((await call(host, 'operation.status', submit))?.status, 'dispatched');
  worker.receive({ type: 'agent_start' });
  worker.message({ role: 'user', desktopInput: { version: 1, text: submit.message },
    content: [{ type: 'text', text: 'private-expanded-prompt' }] }, 'start');
  worker.finish('done');
  assert.equal((await call(host, 'operation.status', submit))?.status, 'completed');
  assert.deepEqual(await call(host, 'session.submit', submit), started);
  const current = await call(host, 'session.state', scope);
  assert.equal(current?.messages[0].desktopInput?.text, submit.message);
  assert.doesNotMatch(JSON.stringify(current), /private-expanded-prompt/);
  worker.commands.push({ name: 'brief', source: 'extension' });
  const stale = { ...submit, ...started, actionId: randomUUID() };
  await call(host, 'session.submit', stale);
  await until(async () => (await call(host, 'operation.status', stale))?.status === 'rejected');
  assert.equal(worker.calls.filter(c => c.args?.message === submit.message).length, 1);
});

test('SSH compaction locks an idle session, uses native compact once and does not invent a turn', async t => {
  const { host, epoch, projectId, transports } = await fixture(t);
  const opened = await call(host, 'session.open', { epoch, projectId, actionId: randomUUID() });
  const scope = { epoch, projectId, sessionId: opened.session.id, turnId: null };
  const worker = transports[0], started = deferred(), resume = deferred();
  t.after(resume.resolve);
  worker.beforeState = async () => { started.resolve(); await resume.promise; };
  const args = { ...scope, actionId: randomUUID(), expected: 'ask' as const, setting: { type: 'compact' as const, instructions: '保留边界' } };
  const pending = call(host, 'session.configure', args);
  await started.promise;
  await failure(request(host, 'session.submit', { ...scope, actionId: randomUUID(), message: 'Wait' }), 'busy');
  resume.resolve();
  await pending;
  await call(host, 'session.configure', args);
  assert.deepEqual(worker.calls.filter(c => c.type === 'compact'), [{ type: 'compact', args: { customInstructions: '保留边界' } }]);
  assert.equal((await call(host, 'operation.status', args))?.status, 'completed');
  assert.equal((await call(host, 'session.state', scope))?.turnId, null);
});

test('remote model choices redact native settings and apply once, before the next turn', async t => {
  const provider = 'example';
  const models = ['alpha', 'beta'].map(id => ({ id, provider, name: 'private-name', baseUrl: 'private-url',
    headers: { Authorization: 'private-token' }, thinkingLevels: ['off', 'high', 'private-extra'] }));
  const { host, epoch, projectId, transports } = await fixture(t, { models });
  const opened = await call(host, 'session.open', { epoch, projectId, actionId: randomUUID() });
  assert(!JSON.stringify(opened).includes('private-'));
  assert.deepEqual(opened.models?.map(m => m.id), ['alpha', 'beta']);
  const worker = transports[0], scope = { epoch, projectId, sessionId: opened.session.id };
  const choice = { ...scope, provider, modelId: 'beta', level: 'high', actionId: randomUUID(), turnId: null };
  await failure(request(host, 'session.model', { ...choice, modelId: 'not-listed', actionId: randomUUID() }), 'invalid');
  await failure(request(host, 'session.model', { ...choice, level: 'ultra', actionId: randomUUID() }), 'invalid');
  const { turnId } = await call(host, 'session.submit', { ...scope, actionId: randomUUID(), turnId: null, message: 'First' });
  await until(() => worker.calls.some(c => c.args?.message === 'First'));
  worker.begin('First');
  await failure(request(host, 'session.model', { ...choice, actionId: randomUUID() }), 'stale-turn');
  await call(host, 'session.model', { ...choice, turnId });
  await call(host, 'session.model', { ...choice, turnId });
  const queued = await call(host, 'session.state', scope);
  assert.equal(queued?.model?.id, 'alpha');
  assert.deepEqual(queued?.nextModel, { provider, id: 'beta', level: 'high' });
  assert(!worker.calls.some(c => c.type === 'set_model'));
  worker.finish('Done');
  await call(host, 'session.submit', { ...scope, actionId: randomUUID(), turnId, message: 'Second' });
  await until(() => worker.calls.some(c => c.args?.message === 'Second'));
  assert.equal(worker.calls.filter(c => c.type === 'set_model').length, 1);
  const applied = await call(host, 'session.state', scope);
  assert.equal(applied?.model?.id, 'beta');
  assert.equal(applied?.thinkingLevel, 'high');
  assert.equal(applied?.nextModel, undefined);
  worker.begin('Second');
  worker.finish('Done');
  worker.ignoreSelection = true;
  await failure(request(host, 'session.model', { ...choice, turnId: applied!.turnId, modelId: 'alpha', actionId: randomUUID() }), 'unconfirmed');
  const actionId = randomUUID();
  await call(host, 'session.submit', { ...scope, actionId, turnId: applied!.turnId, message: 'Blocked' });
  await until(async () => (await call(host, 'operation.status', { epoch, actionId }))?.status === 'rejected');
  assert(!worker.calls.some(c => c.args?.message === 'Blocked'));
});

test('SSH metrics track native phases, expose only counters and reset for each submission', async t => {
  const { host, epoch, projectId, transports } = await fixture(t);
  const opened = await call(host, 'session.open', { epoch, projectId, actionId: randomUUID() });
  assert.equal(opened.performance, undefined);
  assert.equal(sshSessionTitle(opened.session, 'zh'), '新会话');
  const worker = transports[0], scope = { epoch, projectId, sessionId: opened.session.id };
  const state = () => call(host, 'session.state', scope);
  const { turnId } = await call(host, 'session.submit', { ...scope, turnId: null, actionId: randomUUID(), message: 'New session' });
  await until(() => worker.calls.some(c => c.args?.message === 'New session'));
  worker.begin('New session');
  const usage = { input: 30, output: 8, cacheRead: 12, cacheWrite: 2, providerSecret: 'private-detail' };
  worker.receive({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'checking' }, usage });
  const live = await state();
  assert.ok(live?.performance);
  assert.equal(sshSessionTitle(live.session, 'zh'), 'New session', 'A real title is not a placeholder');
  assert.equal(live.performance.phase, 'thinking');
  assert.equal(live.performance.finished, false);
  assert.deepEqual(live.performance.usage, { input: 30, output: 8, cacheRead: 12, cacheWrite: 2 });
  await wait(120);
  worker.receive({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'done' } });
  worker.message({ role: 'assistant', content: 'done', usage });
  worker.receive({ type: 'agent_end' });
  worker.settle();
  const complete = (await state())?.performance;
  assert.ok(complete?.finished && complete.usageReported);
  assert.equal(complete.measuredOutputTokens, 8);
  assert.ok(complete.measuredOutputMs! >= 100);
  assert.deepEqual(complete.usage, live.performance.usage);
  assert.doesNotMatch(JSON.stringify(complete), /private-|startedAt|activeTools/);
  assert.deepEqual((await state())?.performance, complete);
  await call(host, 'session.submit', { ...scope, turnId, actionId: randomUUID(), message: 'Next' });
  await until(() => worker.calls.some(c => c.args?.message === 'Next'));
  assert.equal((await state())?.performance, undefined);
  worker.begin('Next');
  worker.message({ role: 'assistant', content: 'done', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
  worker.receive({ type: 'agent_end' });
  worker.settle();
  assert.equal((await state())?.performance?.usageReported, false);
});

test('session and prompt receipts recover lost replies and reject conflicting actions', async t => {
  const { host, epoch, projectId, otherProject, transports } = await fixture(t);
  const scope = { epoch, projectId }, openId = randomUUID();
  await request(host, 'session.open', { ...scope, actionId: openId });
  const opened = await call(host, 'operation.status', { epoch, actionId: openId });
  assert.equal(opened?.status, 'completed');
  assert.ok(opened.sessionId);
  const session = { ...scope, sessionId: opened.sessionId };
  const before = await call(host, 'session.state', session);
  assert.ok(before?.mounted && before.turnId === null);
  assert.equal(await call(host, 'session.state', { ...session, afterRevision: before.revision }), null);
  const payload = { ...session, turnId: null, message: 'Check the project', actionId: randomUUID() };
  await request(host, 'session.submit', payload);
  const worker = transports[0];
  await until(() => worker.calls.some(item => item.args?.message === payload.message));
  worker.begin(payload.message);
  const receipt = await call(host, 'operation.status', { epoch, actionId: payload.actionId });
  assert.equal(receipt?.status, 'delivered');
  const reconnected = await call(host, 'session.state', { ...session, afterRevision: before.revision });
  assert.ok(reconnected?.mounted && reconnected.revision > before.revision);
  assert.equal(reconnected.turnId, receipt?.turnId);
  assert.equal(reconnected.messages[0]?.content, payload.message);
  const reopened = await call(host, 'session.open', { ...scope, actionId: openId });
  assert.ok(reopened.performance && reconnected.performance && reopened.performance.elapsedMs >= reconnected.performance.elapsedMs);
  assert.deepEqual(reopened, { ...reconnected, performance: { ...reconnected.performance, elapsedMs: reopened.performance.elapsedMs } });
  assert.equal(transports.length, 1, 'A new client read cannot remount the session');
  assert.equal(worker.stopped, false);
  assert.deepEqual(await call(host, 'session.submit', payload), { turnId: reconnected.turnId });
  await failure(request(host, 'session.submit', { ...payload, message: 'Different action' }), 'action-conflict');
  assert.equal(worker.calls.filter(item => item.args?.message === payload.message).length, 1);
  await failure(request(host, 'session.state', { ...session, projectId: otherProject }), 'unknown-session');
  await failure(request(host, 'session.state', { ...session, epoch: randomUUID() }), 'stale-host');
  worker.end('A complete response');
  assert.equal((await call(host, 'session.state', session))?.status, 'running', 'Agent end is not final settlement');
  worker.settle();
  const complete = await call(host, 'operation.status', { epoch, actionId: payload.actionId });
  assert.equal(complete?.status, 'completed');
  assert.equal((await call(host, 'session.state', session))?.status, 'idle');
});

test('Remote rename and archive survive catalog reload, and archived sessions are read-only', async t => {
  const { host, epoch, projectId, otherProject, start } = await fixture(t);
  const open = await call(host, 'session.open', { epoch, projectId, actionId: randomUUID() });
  const scope = { epoch, projectId, sessionId: open.session.id };
  await failure(request(host, 'session.organize', { ...scope, projectId: otherProject, name: 'Wrong', actionId: randomUUID() }), 'unknown-session');
  await call(host, 'session.organize', { ...scope, name: 'Release notes', actionId: randomUUID() });
  await call(host, 'session.organize', { ...scope, archived: true, actionId: randomUUID() });
  await failure(request(host, 'session.submit', { ...scope, turnId: null, message: 'Archived', actionId: randomUUID() }), 'permission');
  await host.shutdown();
  const next = await start();
  const sessions = await call(next.host, 'session.list', { epoch: next.epoch, projectId });
  assert.equal(sessions[0].name, 'Release notes');
  assert.equal(sessions[0].archived, true);
  await call(next.host, 'session.organize', { ...scope, epoch: next.epoch, archived: false, actionId: randomUUID() });
  assert.equal((await call(next.host, 'session.list', { epoch: next.epoch, projectId }))[0].archived, false);
});

test('SSH attachment handles cannot be reused by another session or connection', async t => {
  const { host, epoch, projectId, transports } = await fixture(t);
  const open = async () => (await call(host, 'session.open', { epoch, projectId, actionId: randomUUID() })).session.id;
  const sessionId = await open(), other = await open();
  const scope = { epoch, projectId, sessionId };
  const owner = new AbortController(), upload = randomUUID();
  const chunk = { ...scope, upload, name: 'note.txt', size: 3, data: 'YWJj', offset: 0 };
  const write = (name: string) => host.invoke({ id: randomUUID(), op: 'attachment.write', args: { ...chunk, name } }, owner.signal);
  await failure(write('../note.txt'), 'host-failed');
  assert.ok((await write(chunk.name)).ok);
  const submit = (sessionId: string, signal: AbortSignal) => host.invoke({ id: randomUUID(), op: 'session.submit',
    args: { ...scope, sessionId, turnId: null, actionId: randomUUID(), message: 'Look', attachments: [{ upload }] } }, signal);
  await failure(submit(other, owner.signal), 'host-failed');
  await failure(submit(sessionId, new AbortController().signal), 'host-failed');
  owner.abort();
  await failure(submit(sessionId, owner.signal), 'host-failed');
  assert.ok(transports.every(worker => !worker.calls.some(c => String(c.args?.message).includes('note.txt'))));
});

async function queueFixture(t: TestContext) {
  const { host, epoch, projectId, transports } = await fixture(t);
  const open = await call(host, 'session.open', { epoch, projectId, actionId: randomUUID() });
  const scope = { epoch, projectId, sessionId: open.session.id };
  const { turnId } = await call(host, 'session.submit', { ...scope, turnId: null, actionId: randomUUID(), message: 'First' });
  const worker = transports[0];
  await until(() => worker.calls.some(c => c.args?.message === 'First'));
  worker.begin('First');
  const state = () => call(host, 'session.state', scope);
  const queued = { ...scope, turnId, message: 'Second', queue: true, actionId: randomUUID() };
  return { host, worker, scope, state, queued, turnId };
}

test('Queued image rejected by model preflight remains visible and removable', async t => {
  const { host, worker, scope, state, queued } = await queueFixture(t);
  const upload = randomUUID();
  const image = await readFile(resolve('build/icon.png'));
  assert.equal(await call(host, 'attachment.write', { ...scope, upload, offset: 0, name: 'icon.png', mime: 'image/png',
    size: image.length, data: image.toString('base64') }), image.length);
  await call(host, 'session.submit', { ...queued, attachments: [{ upload }] });
  worker.finish('Done');
  await until(async () => (await state())?.queue?.[0]?.retry === 'rejected');
  const current = (await state())!;
  const row = current.queue![0];
  assert.equal(row.message, 'Second');
  assert.equal(row.attachmentCount, 1);
  assert.equal(worker.calls.some(c => c.args?.message === 'Second'), false);
  await call(host, 'session.configure', { ...scope, turnId: current.turnId, expected: 'ask', actionId: randomUUID(),
    setting: { type: 'queue', action: 'queue_remove', id: row.id, version: row.version } });
  assert.deepEqual((await state())?.queue, []);
});

test('Steer ACK is not consumption: Stop preserves the uncertain draft without replay', async t => {
  const { host, worker, scope, state, queued, turnId } = await queueFixture(t);
  await call(host, 'session.submit', queued);
  const row = (await state())!.queue![0];
  const steer = { ...scope, turnId, expected: 'ask' as const, actionId: randomUUID(),
    setting: { type: 'queue' as const, action: 'queue_steer' as const, id: row.id, version: row.version } };
  await call(host, 'session.configure', steer);
  assert.equal((await state())!.queue![0]?.sending, true);
  await call(host, 'session.stop', { ...scope, turnId, actionId: randomUUID() });
  const held = (await state())!.queue![0];
  assert.equal(held.retry, 'unknown');
  await failure(request(host, 'session.configure', { ...steer, actionId: randomUUID(),
    setting: { ...steer.setting, version: held.version } }), 'permission');
  assert.equal(worker.calls.filter(c => c.args?.message === 'Second').length, 1);
});

test('A queued draft survives a worker crash and is not replayed on remount', async t => {
  const { host, worker, scope, queued } = await queueFixture(t);
  await call(host, 'session.submit', queued);
  await worker.save();
  worker.receive({ type: 'desktop_exit', code: 1 });
  const reopened = await call(host, 'session.open', { ...scope, actionId: randomUUID() });
  assert.equal(reopened.permission, 'ask');
  assert.equal(reopened.queue?.[0].message, 'Second');
  assert.equal(reopened.queue?.[0].retry, 'rejected');
});

test('Queued input advances only after native settlement and consumption', async t => {
  const { host, worker, state, queued } = await queueFixture(t);
  await call(host, 'session.submit', queued);
  worker.finish('Done');
  await until(() => worker.calls.some(c => c.args?.message === 'Second'));
  assert.equal((await state())!.queue![0].sending, true);
  worker.begin('Second');
  assert.deepEqual((await state())!.queue, []);
  worker.finish('Done again');
  assert.equal((await state())!.status, 'idle');
});

test('Stop clears only the target native turn and a lost Stop reply is idempotent', async t => {
  const { host, epoch, projectId, otherProject, transports } = await fixture(t);
  const a = await call(host, 'session.open', { epoch, projectId, actionId: randomUUID() });
  const b = await call(host, 'session.open', { epoch, projectId: otherProject, actionId: randomUUID() });
  const aScope = { epoch, projectId, sessionId: a.session.id };
  const bScope = { epoch, projectId: otherProject, sessionId: b.session.id };
  const startedA = await call(host, 'session.submit', { ...aScope, turnId: null, message: 'Do A', actionId: randomUUID() });
  await call(host, 'session.submit', { ...bScope, turnId: null, message: 'Do B', actionId: randomUUID() });
  transports[0].begin('Do A');
  transports[1].begin('Do B');
  const stop = { ...aScope, turnId: startedA.turnId, actionId: randomUUID() };
  await request(host, 'session.stop', stop);
  const receipt = await call(host, 'operation.status', { epoch, actionId: stop.actionId });
  assert.deepEqual(receipt, { status: 'completed', turnId: startedA.turnId });
  assert.equal((await call(host, 'session.state', aScope))?.status, 'interrupted');
  assert.equal((await call(host, 'session.state', bScope))?.status, 'running');
  const commands = () => transports[0].calls.map(item => item.type).filter(type => ['abort', 'clear_queue'].includes(type));
  assert.deepEqual(commands(), ['abort', 'clear_queue']);
  assert.ok(!transports[1].calls.some(item => item.type === 'abort'));
  const next = await call(host, 'session.submit', { ...aScope, turnId: stop.turnId, message: 'New task', actionId: randomUUID() });
  transports[0].begin('New task');
  assert.notEqual(next.turnId, stop.turnId);
  await call(host, 'session.stop', stop);
  await failure(request(host, 'session.stop', { ...stop, actionId: randomUUID() }), 'stale-turn');
  assert.deepEqual(commands(), ['abort', 'clear_queue']);
  assert.equal((await call(host, 'session.state', aScope))?.turnId, next.turnId);
});

test('ambiguous prompt delivery does not resend and can be reconciled by late native events', async t => {
  const { host, epoch, projectId, transports } = await fixture(t);
  const open = await call(host, 'session.open', { epoch, projectId, actionId: randomUUID() });
  const scope = { epoch, projectId, sessionId: open.session.id };
  const transport = transports[0];
  let reject!: (error: Error) => void;
  transport.prompt = () => new Promise((_resolve, fail) => { reject = fail; });
  const submit = { ...scope, turnId: null, message: 'Original task', actionId: randomUUID() };
  const sent = await call(host, 'session.submit', submit);
  assert.ok(reject);
  // A previous turn's late terminal event cannot settle an unobserved new prompt.
  transport.receive({ type: 'agent_settled' });
  assert.equal((await call(host, 'operation.status', { epoch, actionId: submit.actionId }))?.status, 'dispatched');
  reject(new Error('Native acknowledgment lost'));
  await until(async () => (await call(host, 'operation.status', { epoch, actionId: submit.actionId }))?.status === 'unknown');
  assert.equal((await call(host, 'session.state', scope))?.status, 'interrupted');
  await failure(request(host, 'session.submit', { ...submit, actionId: randomUUID(), turnId: sent.turnId }), 'busy');
  assert.deepEqual(await call(host, 'session.submit', submit), sent);
  transport.begin(submit.message);
  assert.equal((await call(host, 'operation.status', { epoch, actionId: submit.actionId }))?.status, 'delivered');
  assert.equal((await call(host, 'session.state', scope))?.error, undefined);
  transport.finish('The original task settled');
  assert.equal((await call(host, 'operation.status', { epoch, actionId: submit.actionId }))?.status, 'completed');
  assert.equal((await call(host, 'session.state', scope))?.status, 'idle');
  assert.equal(transport.calls.filter(item => item.args?.message === submit.message).length, 1);
});

test('native Plan projects its review history and accepts only the current approval token', async t => {
  const { host, epoch, projectId, transports } = await fixture(t);
  const open = await call(host, 'session.open', { epoch, projectId, actionId: randomUUID() });
  const scope = { epoch, projectId, sessionId: open.session.id };
  const transport = transports[0];
  for (const flag of ['--desktop-plan-review', '--plan-review-surface', '--desktop-clarification'])
    assert.ok(transport.startArgs.includes(flag), `SSH host must explicitly declare ${flag}`);
  const mode = { ...scope, turnId: null, actionId: randomUUID(), enabled: true };
  await request(host, 'session.plan', mode);
  assert.equal((await call(host, 'operation.status', { epoch, actionId: mode.actionId }))?.status, 'completed');
  assert.equal((await call(host, 'session.state', scope))?.launch?.plan, true);
  const turn = await call(host, 'session.submit', { ...scope, turnId: null, actionId: randomUUID(), message: 'Make a plan' });
  transport.begin('Make a plan');
  const native = {
    type: 'extension_ui_request', method: 'select', id: 'native-only',
    title: 'Desktop Plan review\n.plan/example.md\n\nUse an example. api_key=fixture-secret-value',
    options: ['Approve plan', 'Request refinements', 'Keep planning'],
  };
  transport.receive(native);
  const pending = await call(host, 'session.state', scope);
  assert.equal(pending?.status, 'waiting');
  assert.equal(pending?.approvals.length, 1);
  const token = pending.approvals[0];
  assert.notEqual(token.request.id, native.id);
  assert.equal(token.turnId, turn.turnId);
  assert.deepEqual(planReview(token.request), { path: '.plan/example.md', content: 'Use an example. api_key=[redacted]' });
  const approval = { ...scope, ...turn, requestId: token.request.id, actionId: randomUUID(), answer: { value: 'Keep planning' } };
  await failure(request(host, 'session.approve', { ...approval, actionId: randomUUID(), answer: { value: 'Unknown option' } }), 'invalid');
  await request(host, 'session.approve', approval);
  assert.equal((await call(host, 'operation.status', { epoch, actionId: approval.actionId }))?.status, 'dispatched');
  assert.deepEqual(transport.answers, [{ id: native.id, value: 'Keep planning' }]);
  assert.deepEqual((await call(host, 'session.state', scope))?.approvals, []);
  await call(host, 'session.approve', approval);
  transport.receive({ ...native, timeout: 500 });
  const replacement = (await call(host, 'session.state', scope))?.approvals[0];
  assert.ok(replacement && replacement.request.id !== token.request.id);
  await failure(request(host, 'session.approve', { ...approval, actionId: randomUUID() }), 'expired');
  await until(() => transport.answers.length === 2);
  assert.deepEqual(transport.answers[1], { id: native.id, cancelled: true });
  await failure(request(host, 'session.approve', { ...approval, requestId: replacement.request.id, actionId: randomUUID() }), 'expired');
  transport.message({ role: 'toolResult', toolName: 'exit_plan_mode', toolCallId: 'plan-tool', content: 'Waiting for user',
    details: { planFilePath: '.plan/example.md', planContents: '# Proposed plan', outcome: 'dismissed' } });
  transport.finish('Planning remains active');
  const current = await call(host, 'session.state', scope);
  assert.equal(pendingPlanReview(current!.messages, current!.launch!.plan), true);
});

test('a worker crash is not a client disconnect; a fresh epoch restores only saved history without replay', async t => {
  const fixtureHost = await fixture(t);
  const { host, epoch, projectId, transports } = fixtureHost;
  const created = await call(host, 'session.open', { epoch, projectId, actionId: randomUUID() });
  const empty = await call(host, 'session.open', { epoch, projectId, actionId: randomUUID() });
  const scope = { epoch, projectId, sessionId: created.session.id };
  const turn = await call(host, 'session.submit', { ...scope, turnId: null, message: 'First task', actionId: randomUUID() });
  transports[0].begin('First task');
  transports[0].finish('Saved response');
  await transports[0].save();
  const crashed = { ...scope, ...turn, message: 'Unsettled task', actionId: randomUUID() };
  await call(host, 'session.submit', crashed);
  transports[0].begin(crashed.message);
  transports[0].receive({ type: 'desktop_exit', code: 1 });
  const unavailable = await call(host, 'session.state', scope);
  assert.equal(unavailable?.mounted, false);
  assert.equal(unavailable?.status, 'interrupted');
  assert.equal((await call(host, 'operation.status', { epoch, actionId: crashed.actionId }))?.status, 'unknown');
  assert.equal((await call(host, 'session.state', { ...scope, sessionId: empty.session.id }))?.mounted, true);
  await host.shutdown();
  const next = await fixtureHost.start();
  assert.notEqual(next.epoch, epoch);
  await failure(request(next.host, 'session.state', scope), 'stale-host');
  const newScope = { ...scope, epoch: next.epoch };
  const archived = await call(next.host, 'session.state', newScope);
  assert.equal(archived?.mounted, false);
  assert.equal(archived?.status, 'interrupted');
  assert.equal(await call(next.host, 'operation.status', { epoch: next.epoch, actionId: crashed.actionId }), null);
  const restored = await call(next.host, 'session.open', { ...newScope, actionId: randomUUID() });
  assert.ok(restored.mounted);
  assert.notEqual(restored.turnId, turn.turnId);
  assert.deepEqual(restored.messages.map(message => message.content), ['First task', 'Saved response']);
  assert.deepEqual(transports[2].calls.filter(call => call.type === 'prompt').map(call => call.args?.message), ['/permissions ask --session']);
  const emptyScope = { ...newScope, sessionId: empty.session.id };
  const emptyArchived = await call(next.host, 'session.state', emptyScope);
  assert.equal(emptyArchived?.mounted, false);
  assert.match(emptyArchived?.error ?? '', /did not save a transcript/);
  await failure(request(next.host, 'session.open', { ...emptyScope, actionId: randomUUID() }), 'unsaved-session');
  assert.equal(transports.length, 3, 'An empty archive must not silently create a different session');
});

test('no usable worker is exposed without verified native Ask mode', async t => {
  const { host, epoch, projectId, transports } = await fixture(t, { supportsAsk: false });
  await failure(request(host, 'session.open', { epoch, projectId, actionId: randomUUID() }), 'permission');
  assert.equal(transports[0].stopped, true);
  assert.deepEqual(await call(host, 'session.list', { epoch, projectId }), []);
  assert.ok(!transports[0].calls.some(item => item.type === 'prompt'));
});

test('capacity releases a least-recently viewed saved idle worker and remount requires a new action', async t => {
  const { host, epoch, projectId, otherProject, transports } = await fixture(t);
  const scope = { epoch, projectId };
  const first = await call(host, 'session.open', { ...scope, actionId: randomUUID() });
  const createSecond = { ...scope, actionId: randomUUID() };
  const second = await call(host, 'session.open', createSecond);
  transports[0].begin('First saved');
  transports[0].finish('First result');
  transports[1].begin('Second saved');
  transports[1].finish('Second result');
  await Promise.all(transports.map(worker => worker.save()));
  const secondScope = { ...scope, sessionId: second.session.id };
  const previous = (await call(host, 'session.state', secondScope))!;
  await Promise.all(Array.from({ length: 30 }, () =>
    call(host, 'session.open', { ...scope, actionId: randomUUID() })));
  await call(host, 'session.state', { ...scope, sessionId: first.session.id });
  const readStarted = deferred(), readDone = deferred();
  t.after(readDone.resolve);
  transports[1].beforeState = () => { readStarted.resolve(); return readDone.promise; };
  const newProjectScope = { epoch, projectId: otherProject, actionId: randomUUID() };
  const pressure = call(host, 'session.open', newProjectScope);
  try {
    await readStarted.promise;
    await failure(request(host, 'session.submit', {
      ...secondScope, turnId: previous.turnId, actionId: randomUUID(), message: 'Must not enter a releasing session',
    }), 'busy');
  } finally { readDone.resolve(); }
  assert.equal((await pressure).session.projectId, otherProject);
  assert.equal(transports[0].stopped, false);
  assert.equal(transports[1].stopped, true);
  const released = await call(host, 'session.state', { ...secondScope, afterRevision: previous.revision });
  assert.ok(released?.revision && released.revision > previous.revision);
  assert.equal(released.mounted, false);
  assert.equal(released.status, 'idle');
  assert.deepEqual(await call(host, 'session.open', createSecond), released);
  assert.deepEqual(await call(host, 'operation.status', { epoch, actionId: createSecond.actionId }),
    { status: 'completed', sessionId: second.session.id });
  assert.equal(transports.length, 33, 'An old creation receipt must not mount a replacement');
  const restored = await call(host, 'session.open', { ...secondScope, actionId: randomUUID() });
  assert.equal(transports[0].stopped, true);
  assert.equal(transports.length, 34);
  assert.equal(restored.mounted, true);
  assert.equal(restored.session.id, second.session.id);
  assert.notEqual(restored.turnId, previous.turnId);
  assert.deepEqual(restored.messages.map(message => message.content), ['Second saved', 'Second result']);
  assert.deepEqual(transports[33].calls.filter(item => item.type === 'prompt').map(item => item.args?.message), ['/permissions ask --session']);
});

test('concurrent allocation cannot reclaim busy, waiting, ambiguous, unsaved or native background sessions', async t => {
  const { host, epoch, projectId, transports } = await fixture(t);
  const scope = { epoch, projectId };
  const sessions = await Promise.all(Array.from({ length: 6 }, () =>
    call(host, 'session.open', { ...scope, actionId: randomUUID() })));
  const workers = sessions.map(item => transports.find(worker => worker.sessionId === item.session.id)!);
  for (const [index, worker] of workers.entries()) {
    worker.begin(`Saved task ${index}`);
    worker.finish(`Saved result ${index}`);
    await worker.save();
  }
  workers[0].begin('Still running');
  workers[1].begin('Awaiting approval');
  workers[1].receive({ type: 'extension_ui_request', method: 'select', id: 'approval',
    title: 'Desktop Plan review\n.plan/example.md\n\nA plan', options: ['Approve plan', 'Request refinements', 'Keep planning'] });
  const ambiguousScope = { ...scope, sessionId: sessions[2].session.id };
  const current = (await call(host, 'session.state', ambiguousScope))!;
  workers[2].prompt = async () => { throw new Error('Native acknowledgment lost'); };
  const submission = { ...ambiguousScope, turnId: current.turnId, actionId: randomUUID(), message: 'Ambiguous prompt' };
  await call(host, 'session.submit', submission);
  await until(async () => (await call(host, 'operation.status', { epoch, actionId: submission.actionId }))?.status === 'unknown');
  workers[3].nativeState.desktopBackgroundCommands = { version: 1, count: 1 };
  workers[4].nativeState.desktopBackgroundCommands = undefined;
  await Promise.all(Array.from({ length: 26 }, () =>
    call(host, 'session.open', { ...scope, actionId: randomUUID() })));
  const outcomes = await Promise.all([randomUUID(), randomUUID()].map(actionId =>
    request(host, 'session.open', { ...scope, actionId })));
  assert.equal(outcomes.filter(reply => reply.ok).length, 1);
  assert.deepEqual(outcomes.flatMap(reply => reply.ok ? [] : [reply.error.code]), ['host-limit']);
  assert.equal(transports.length, 33);
  assert.deepEqual(transports.filter(worker => worker.stopped), [workers[5]]);
});

test('terminal input only accepts the next scoped sequence, independent of creation receipts and output', async t => {
  const { host, epoch, projectId, otherProject } = await fixture(t, { terminal: true });
  const scope = { epoch, projectId };
  const create = { ...scope, cols: 80, rows: 24, actionId: randomUUID() };
  await request(host, 'terminal.create', create);
  const receipt = await call(host, 'operation.status', { epoch, actionId: create.actionId });
  assert.ok(receipt?.status === 'completed' && receipt.terminalId);
  const target = { ...scope, terminalId: receipt.terminalId };
  assert.equal((await call(host, 'terminal.list', scope)).length, 1);
  const initial = await call(host, 'terminal.create', create);
  assert.equal(initial.id, target.terminalId);
  assert.equal(initial.inputSeq, 0);
  const write = { ...target, data: 'hello', seq: 1 };
  await failure(request(host, 'terminal.write', { ...write, projectId: otherProject }), 'unknown-terminal');
  await failure(request(host, 'terminal.write', { ...write, epoch: randomUUID() }), 'stale-host');
  await failure(request(host, 'terminal.close', { ...target, projectId: otherProject }), 'unknown-terminal');
  await failure(request(host, 'terminal.write', { ...write, seq: 2 }), 'stale-input');
  await failure(request(host, 'terminal.write', { ...write, seq: 0 }), 'invalid');
  await request(host, 'terminal.write', write);
  await until(async () => (await call(host, 'terminal.list', scope))[0]?.chunks.at(-1)?.seq === 5);
  const replayed = await call(host, 'terminal.create', create);
  assert.equal(replayed.inputSeq, 1);
  assert.equal(replayed.chunks.at(-1)?.seq, 5);
  await failure(request(host, 'terminal.write', { ...write, data: 'exit' }), 'stale-input');
  assert.equal((await call(host, 'terminal.list', scope))[0]?.status, 'running');
  assert.equal(await call(host, 'terminal.write', { ...write, seq: 2, data: 'exit' }), null);
  await until(async () => (await call(host, 'terminal.list', scope))[0]?.status === 'exited');
  const [exited] = await call(host, 'terminal.list', scope);
  assert.equal(exited.inputSeq, 2);
  await call(host, 'terminal.close', target);
  assert.deepEqual(await call(host, 'terminal.list', scope), []);
  await failure(request(host, 'terminal.create', create), 'unknown-terminal');
  await failure(request(host, 'terminal.write', { ...write, seq: 3 }), 'unknown-terminal');
  assert.deepEqual(await call(host, 'operation.status', { epoch, actionId: create.actionId }), receipt);
});
