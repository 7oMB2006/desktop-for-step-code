import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';
import { bindWorkerLaunch } from '../electron/worker-launch';
import { WorkerMcp } from '../electron/worker-mcp';
import { workerGuide, workerLaunch, workerPrompt } from '../src/worker-onboarding';

const state = { command: 'D:\\DFSC App\\node.exe', entry: 'D:\\DFSC App\\workers\\dfsc.cjs' };
const client = { id: '01234567-89ab', connection: 'C:\\测试 用户\\clients\\agent.json' };

test('old launch JSON follows a moved Windows package, never overwrites regular directories', { skip: process.platform !== 'win32' }, async () => {
  const profile = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-launch-'));
  try {
    const install = async (version: string) => {
      const root = join(profile, version, 'resources');
      await mkdir(join(root, 'runtime/node'), { recursive: true });
      await mkdir(join(root, 'workers'));
      for (const file of ['runtime/node/node.exe', 'workers/dfsc.cjs', 'workers/windows-worker-key.exe'])
        await writeFile(join(root, file), version);
      return root;
    };
    const first = await install('first');
    const root = await bindWorkerLaunch(profile, first);
    const saved = JSON.parse(workerLaunch({ command: join(root, 'runtime/node/node.exe'),
      entry: join(root, 'workers/dfsc.cjs') }, client, 'run'));
    await rename(first, join(profile, 'retired'));
    const next = await install('second');
    await rename(root, join(profile, 'worker-launch-v1/previous'));
    assert.equal(await bindWorkerLaunch(profile, next), root);
    assert.equal(await bindWorkerLaunch(profile, next), root);
    for (const path of [saved.command, saved.args[0]]) assert.equal(await readFile(path, 'utf8'), 'second');
    const other = join(profile, 'other');
    const file = join(other, 'worker-launch-v1/resources');
    await mkdir(file, { recursive: true });
    await writeFile(join(file, 'existing'), 'keep');
    await assert.rejects(bindWorkerLaunch(other, next));
    assert.equal(await readFile(join(file, 'existing'), 'utf8'), 'keep');
  } finally { await removeTestProfile(profile); }
});

test('custom MCP config wraps a single stdio server with separate absolute arguments', () => {
  const raw = JSON.parse(workerLaunch(state, client, 'mcp'));
  const full = JSON.parse(workerLaunch(state, client, 'servers'));
  assert.deepEqual(raw, { command: state.command, args: [state.entry, 'mcp', '--connection', client.connection] });
  assert.deepEqual(full, { mcpServers: { 'dfsc-01234567': { type: 'stdio', ...raw } } });
  for (const mode of ['run', 'acp'] as const) {
    const config = workerLaunch(state, client, mode);
    assert.deepEqual(JSON.parse(config).args, [state.entry, mode, ...(mode === 'run' ? ['--json'] : []), '--connection', client.connection]);
    const guide = workerGuide(mode, config, 'explorer');
    assert.match(guide, mode === 'run' ? /dfsc-workers-v1.*"worker":"explorer"/s : /session\/new/);
    assert.doesNotMatch(guide, /"worker":"default"/);
  }
});

test('chat prompts request only protocol-specific checks without local configuration', () => {
  for (const zh of [true, false]) {
    for (const mode of ['mcp', 'acp', 'run'] as const) {
      const text = workerPrompt(mode, zh);
      assert.match(text, { mcp: /dfsc_discover/, acp: /initialize.*session\/new/, run: /"method":"discover"/ }[mode]);
      assert.match(text, zh ? /不派工/ : /do not dispatch/);
      assert.doesNotMatch(text, /--connection|[A-Z]:\\|mcpServers|01234567/);
    }
  }
});

test('all connection guides distinguish native continuity from automatic replay', () => {
  for (const mode of ['mcp', 'servers', 'run', 'acp'] as const) {
    const guide = workerGuide(mode, '{}', 'default');
    assert.match(guide, /previousKey.*contextSize.*reviewRequired.*new user instruction.*version.*reviewedKey/s);
    assert.match(guide, /send-only continuation.*boolean reviewRequired.*Only with results access/s);
    assert.match(guide, /busy reads briefly, never writes/);
  }
});

test('a fresh MCP client gets operating guidance and can list tools without dispatch', async () => {
  const methods: string[] = [];
  const server = new WorkerMcp(async op => { methods.push(op.method); return { workers: ['default'] }; });
  const rpc = (method: string, id?: number, params = {}) => server.receive({ jsonrpc: '2.0', method, id, params });
  const init = await rpc('initialize', 1, { protocolVersion: '2025-11-25' });
  assert.ok(init && 'result' in init && 'instructions' in init.result);
  assert.match(String(init.result.instructions), /dfsc_discover.*dfsc_accept/);
  await rpc('notifications/initialized');
  const list = await rpc('tools/list', 2);
  assert.ok(list && 'result' in list && 'tools' in list.result && Array.isArray(list.result.tools));
  assert.ok(list.result.tools.some(tool => tool.name === 'dfsc_discover'));
  assert.deepEqual(methods, ['discover']);
  server.close();
});
