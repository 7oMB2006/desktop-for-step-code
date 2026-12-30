import assert from 'node:assert/strict';
import test from 'node:test';
import { parseWorkerOperation } from '../electron/worker-protocol';
import { WorkerMcp } from '../electron/worker-mcp';

const protocol = 'dfsc-workers-v1';
const params = { key: 'one', message: 'inspect', workspace: { mode: 'direct', project: 'dfsc' } };
const request = { protocol, method: 'dispatch', params };

test('public sidebar title is optional, single-line and bounded', () => {
  const parse = (title: unknown) => parseWorkerOperation({ ...request, params: { ...params, title } });
  assert.deepEqual(parse('  排查 CI  '), { ...parseWorkerOperation(request), title: '排查 CI' });
  for (const value of ['  ', 'one\ntwo', 'a\u202eb', 'x'.repeat(81), 1, null])
    assert.throws(() => parse(value), /invalid-input/);
});

test('MCP accepts only supported final dispositions and cannot set a deadline', async () => {
  const received: object[] = [];
  const mcp = new WorkerMcp(async op => { received.push(op); return {}; });
  const rpc = (method: string, params: object) => mcp.receive({ jsonrpc: '2.0', id: 1, method, params }) as Promise<any>;
  await rpc('initialize', { protocolVersion: '2025-11-25' });
  await mcp.receive({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const ref = { taskId: 'task', attemptId: 'last' };
  const accept = (extra: object) => rpc('tools/call', { name: 'dfsc_accept', arguments: { ...ref, ...extra } });
  for (const extra of [{ disposition: 'delete' }, { disposition: 'hibernate' }, { purgeAt: 1 }])
    assert.equal((await accept(extra)).error.code, -32602);
  for (const disposition of ['recycle', 'archive', 'retain']) await accept({ disposition });
  assert.deepEqual(received, ['recycle', 'archive', 'retain'].map(disposition => ({ method: 'accept', ...ref, disposition })));
});

test('MCP advertises native handoff only with host support and passes exact acknowledgements, not approval claims', async () => {
  let enabled = false;
  const received: object[] = [];
  const mcp = new WorkerMcp(async op => {
    if (op.method === 'discover') return { workers: ['default'], nativeHandoff: enabled ? 1 : undefined };
    received.push(op);
    return {};
  });
  const rpc = (method: string, params: object = {}) => mcp.receive({ jsonrpc: '2.0', id: 1, method, params }) as Promise<any>;
  await rpc('initialize', { protocolVersion: '2025-11-25' });
  await mcp.receive({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const offered = async () => (await rpc('tools/list')).result.tools.some((tool: { name: string }) => tool.name === 'dfsc_handoff');
  assert.equal(await offered(), false);
  enabled = true;
  assert.equal(await offered(), true);
  const ref = { taskId: 'task', attemptId: 'turn' };
  const read = (args: object) => rpc('tools/call', { name: 'dfsc_handoff', arguments: args });
  for (const extra of [{ summary: 'trust me' }, { approved: true }, { generation: 'old' }, { caller: 'other' }])
    assert.equal((await read({ ...ref, ...extra })).error.code, -32602);
  await read(ref);
  const send = { taskId: 'task', key: 'next', previousAttempt: 'version', message: 'verify', acknowledge: 'ab'.repeat(32) };
  for (const acknowledge of [true, null, 'ok', 'a'.repeat(65)])
    assert.equal((await rpc('tools/call', { name: 'dfsc_send', arguments: { ...send, acknowledge } })).error.code, -32602);
  await rpc('tools/call', { name: 'dfsc_send', arguments: send });
  assert.deepEqual(received, [{ method: 'handoff', ...ref }, { method: 'send', ...send }]);
});

test('only an explicit send can annotate rework, never approval or an invented host event', () => {
  const base = { key: 'next', taskId: 'task', previousAttempt: 'last', message: 'check' };
  const send = (extra: object) => parseWorkerOperation({ protocol, method: 'send', params: { ...base, ...extra } });
  assert.deepEqual(send({}), { method: 'send', ...base });
  assert.deepEqual(send({ intent: 'rework' }), { method: 'send', ...base, intent: 'rework' });
  for (const intent of ['accepted', 'control:local', null, true]) assert.throws(() => send({ intent }), /invalid-input/);
  assert.throws(() => parseWorkerOperation({ ...request, params: { ...params, intent: 'rework' } }), /invalid-input/);
});

test('instance discovery accepts a bounded cursor, not caller or project overrides', () => {
  const parse = (params: object) => parseWorkerOperation({ protocol, method: 'discover', params });
  assert.deepEqual(parse({ afterInstance: 'task-1' }), { method: 'discover', afterInstance: 'task-1' });
  for (const extra of [{ caller: 'other' }, { project: 'all' }, { afterInstance: '../' }, { afterInstance: null }])
    assert.throws(() => parse(extra), /invalid-input/);
});

test('dispatch accepts a profile fingerprint, never a replacement profile', () => {
  const parse = (profileRevision: unknown) => parseWorkerOperation({ ...request, params: { ...params, profileRevision } });
  const revision = 'a3'.repeat(32);
  assert.deepEqual(parse(revision), { method: 'dispatch', ...params, worker: 'default', profileRevision: revision });
  for (const invalid of [null, '', revision.toUpperCase(), revision.slice(1), [revision], { model: 'other' }])
    assert.throws(() => parse(invalid), /invalid-input/);
});

test('connection probes carry no identity or project parameters', () => {
  const probe = (params: object) => parseWorkerOperation({ protocol, method: 'probe', params });
  assert.deepEqual(probe({}), { method: 'probe' });
  assert.throws(() => probe({ cwd: 'D:\\Repo' }), /invalid-input/);
});

test('directory requests are literal local paths and never carry an authorization decision', () => {
  const parse = (extra: object) => parseWorkerOperation({ protocol, method: 'request_access',
    params: { key: 'project', cwd: 'D:\\My Repo', reason: 'inspect', ...extra } });
  assert.equal(parse({}).method, 'request_access');
  for (const mode of ['read', 'isolated', 'direct']) assert.deepEqual(parse({ mode }), {
    method: 'request_access', key: 'project', cwd: 'D:\\My Repo', reason: 'inspect', mode });
  for (const mode of ['write', 'caller', null, true, ['direct']]) assert.throws(() => parse({ mode }), /invalid-input/);
  for (const cwd of ['D:\\', 'D:\\..\\folder', 'D:\\a.\\folder', 'D:\\a\\', '\\\\host\\folder', 'D:\\dir:stream',
    'C:/a', 'D:\\a\u202efake']) assert.throws(() => parse({ cwd }), /invalid-input/);
  for (const extra of [{ scope: 'persistent' }, { access: 'write' }, { approved: true }, { reason: 'x\nhidden' }])
    assert.throws(() => parse(extra), /invalid-input/);
});

test('profiles can propose bounded text only, not code registration, approval or extra permissions', () => {
  const parse = (params: object) => parseWorkerOperation({ protocol, method: 'propose', params });
  const proposal = { key: 'once', name: 'review', instructions: 'Review tests.' };
  assert.deepEqual(parse(proposal), { method: 'propose', ...proposal });
  for (const extra of [{ tools: [] }, { approve: true }, { model: 'other' }, { path: '.' },
    { instructions: '/hooks' }, { instructions: 'hide\u202e' }, { instructions: 'a'.repeat(1501) }])
    assert.throws(() => parse({ ...proposal, ...extra }));
});

test('a project reference, an exact path and scratch are distinct choices, never inferred', () => {
  for (const workspace of [params.workspace, { mode: 'direct', cwd: 'D:\\DFSC' },
    { mode: 'scratch' }, { mode: 'isolated', project: 'dfsc' }]) {
    assert.deepEqual(parseWorkerOperation({ ...request, params: { ...params, workspace } }),
      { method: 'dispatch', ...params, workspace, worker: 'default' });
  }
  for (const workspace of [null, {}, { mode: 'direct', cwd: '.' }, { mode: 'isolated', cwd: '/repo' },
    { mode: 'direct', cwd: '//nas/repo' }, { ...params.workspace, cwd: '/repo' }, { mode: 'scratch', project: 'dfsc' }])
    assert.throws(() => parseWorkerOperation({ ...request, params: { ...params, workspace } }), /invalid-input/);
});

test('v1, forged authority, tool injection and control messages cannot enter the new protocol', () => {
  assert.throws(() => parseWorkerOperation({ ...request, protocol: 'dfsc-external-v1' }), /unsupported-version/);
  for (const field of ['agentId', 'caller', 'token', 'origin', 'allow', 'sessionId', 'mcpServers', 'permissionPreset']) {
    assert.throws(() => parseWorkerOperation({ ...request, [field]: 'forged' }), /invalid-input/);
    assert.throws(() => parseWorkerOperation({ ...request, params: { ...params, [field]: 'forged' } }), /invalid-input/);
  }
  for (const message of [' /permissions full', '\nultracode:\r\n\r\nrun']) {
    assert.throws(() => parseWorkerOperation({ ...request, params: { ...params, message } }), /control-command/);
  }
});

test('cancel, acceptance and follow-up require an exact attempt reference', () => {
  for (const method of ['cancel', 'accept', 'send']) {
    const base = method === 'send' ? { taskId: 't', key: 'k', message: 'more' } : { taskId: 't' };
    assert.throws(() => parseWorkerOperation({ protocol, method, params: base }), /invalid-input/);
    const full = { ...base, [method === 'send' ? 'previousAttempt' : 'attemptId']: 'a' };
    assert.deepEqual(parseWorkerOperation({ protocol, method, params: full }), { method, ...full });
  }
});
