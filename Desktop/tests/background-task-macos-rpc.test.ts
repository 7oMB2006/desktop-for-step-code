import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { backgroundEnvironment, backgroundJobVerifier, completionNotice, expectNotices } from './fixtures/background-environment';
import { SessionRuntimes, type SessionRuntime } from '../electron/session-runtimes';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';

const mac = process.platform === 'darwin';
const candidate = mac ? process.env.DFSC_TEST_MACOS_TASK_ENTRY
  : process.platform === 'win32' ? process.env.DFSC_TEST_BACKGROUND_COMMAND_ENTRY : undefined;
const requests = ['PROCESS-FIXTURE-A', 'PROCESS-FIXTURE-B'];
const text = (content: unknown): string => typeof content === 'string' ? content : Array.isArray(content)
  ? content.filter(block => block?.type === 'text').map(block => block.text).join('\n') : '';

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false; throw error; }
}

test(`${process.platform} RPC without trusted stop observes independent service exits`, {
  skip: !candidate && 'Set the platform-specific isolated task bundle entry',
  timeout: 180000,
}, async t => {
  const profile = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'dfsc-background-command-'));
  const workspace = join(profile, 'workspace');
  const executable = mac ? process.env.DFSC_TEST_MACOS_TASK_NODE || process.execPath : process.execPath;
  const entry = join(profile, 'runtime', 'step', 'dist', 'bundle', 'step.js');
  const pool = new SessionRuntimes(() => {}, undefined, {
    windowsJobVerifier: backgroundJobVerifier,
    backgroundAvailable: () => false,
    backgroundCommandsAvailable: () => true,
    idleLimit: () => 0,
  });
  const failures: unknown[] = [];
  const calls = new Map<string, number>();
  const notices = new Set<number>();
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, 'Bearer background-command-fixture');
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      const prompt = text(body.messages.findLast((part: { role: string; content: unknown }) =>
        part.role === 'user' && requests.includes(text(part.content)))?.content);
      assert.ok(requests.includes(prompt), 'Unexpected model request');
      const slot = requests.indexOf(prompt);
      const id = `start-background-command-${slot}`;
      const tool = body.messages.find((part: { role: string; tool_call_id?: string }) =>
        part.role === 'tool' && part.tool_call_id === id);
      const completed = completionNotice(text(body.messages.at(-1)?.content), text(tool?.content), slot, notices);
      const count = (calls.get(prompt) ?? 0) + (completed ? 0 : 1);
      calls.set(prompt, count);
      assert.ok(count <= 2 && (!completed || count === 2), 'Unexpected repeat model request');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (delta: unknown, finish_reason: string | null = null) => res.write(`data: ${JSON.stringify({
        id, object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`);
      send({ role: 'assistant', content: '' });
      if (completed) send({ content: `ENDED-${slot}` }, 'stop');
      else if (tool) send({ content: `STARTED-${slot}` }, 'stop');
      else {
        assert.ok(body.tools.some((item: { function?: { name: string } }) => item.function?.name === 'run_command'));
        const node = JSON.stringify(process.execPath.replaceAll('\\', '/'));
        const child = `const fs=require("node:fs");fs.writeFileSync("proc-${slot}.pid",String(process.pid));` +
          `setInterval(()=>{if(fs.existsSync("exit-${slot}"))process.exit(0)},100);setTimeout(()=>process.exit(1),120000)`;
        send({ tool_calls: [{ index: 0, id, type: 'function', function: { name: 'run_command',
          arguments: JSON.stringify({ command: `${node} -e '${child}' & wait`, run_in_background: true }),
        } }] }, 'tool_calls');
      }
      res.end('data: [DONE]\n\n');
    } catch (error) { failures.push(error); if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  const waitFor = async <T>(label: string, check: () => T | Promise<T>, timeout = 25000): Promise<NonNullable<T>> => {
    const end = Date.now() + timeout;
    do {
      t.signal.throwIfAborted();
      if (failures.length) throw failures[0];
      const result = await check();
      if (result) return result;
      await delay(50, undefined, { signal: t.signal });
    } while (Date.now() < end);
    throw new Error(`Timed out waiting for ${label}`);
  };
  const state = (worker: SessionRuntime) => worker.rpc.request('get_state');
  const assertCommands = async (worker: SessionRuntime, count: number) => {
    const live = await state(worker);
    assert.equal(live.sessionId, worker.state?.sessionId);
    assert.deepEqual(live.desktopBackgroundCommands, { version: 1, count });
  };
  const start = async (worker: SessionRuntime, slot: number) => {
    await worker.rpc.request('prompt', { message: requests[slot] });
    const pid = await waitFor(`background command ${slot} and settled turn`, async () => {
      for (const request of worker.pendingUI.values()) {
        assert.equal(request.method, 'confirm');
        pool.respondToRequest(worker, { id: request.id, confirmed: true });
      }
      if (pool.isBusy(worker) || !worker.messages.some(message => message.role === 'assistant' &&
        text(message.content) === `STARTED-${slot}`)) return;
      const pid = Number(await readFile(join(workspace, `proc-${slot}.pid`), 'utf8').catch(() => ''));
      return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
    });
    assert.equal(alive(pid), true);
    await assertCommands(worker, 1);
    return pid;
  };

  try {
    await mkdir(workspace);
    const candidateEntry = resolve(candidate!);
    assert.equal(basename(candidateEntry), 'step.js');
    assert.equal(basename(dirname(candidateEntry)), 'bundle');
    const sourcePackage = resolve(candidateEntry, '../../..');
    const runtimePackage = join(profile, 'runtime', 'step');
    await cp(join(sourcePackage, 'dist'), join(runtimePackage, 'dist'), { recursive: true });
    for (const name of ['package.json', 'README.md']) await cp(join(sourcePackage, name), join(runtimePackage, name));
    if (!mac) await cp(resolve('electron/windows-runtime-job.ps1'), join(profile, 'runtime', 'windows-runtime-job.ps1'));
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    await writeFile(join(profile, 'config.toml'),
      'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "approve-for-me"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
    await writeFile(join(profile, 'models.json'), JSON.stringify({ providers: { fixture: {
      api: 'openai-completions', baseUrl: origin, apiKey: 'background-command-fixture',
      models: [{ id: 'fixture', name: 'Background command fixture', contextWindow: 100000, maxTokens: 2048 }],
    } } }));
    const env = await backgroundEnvironment(profile, origin);
    const a = await pool.open(executable, entry, workspace, env);
    const pidA = await start(a, 0);
    const b = await pool.open(executable, entry, workspace, env);
    assert.notEqual(b.state?.sessionId, a.state?.sessionId);
    await assertCommands(b, 0);
    await pool.recycle();
    assert.equal(pool.workers.get(a.id), a);
    assert.equal(alive(pidA), true);
    const pidB = await start(b, 1);
    const peer = await b.rpc.request('get_desktop_tasks', { sessionId: b.state!.sessionId });
    assert.equal(peer.tasks.length, 1);
    assert.deepEqual(peer.tasks[0].actions, ['logs']);
    const sessionId = a.state!.sessionId;
    const { hostId, tasks } = await a.rpc.request('get_desktop_tasks', { sessionId });
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].status, 'running');
    assert.deepEqual(tasks[0].actions, ['logs']);
    const taskId = tasks[0].taskId;
    const action = { sessionId, hostId, taskId, action: 'stop' };
    await assert.rejects(a.rpc.request('desktop_task_action', { ...action, hostId: 'stale' }));
    await assert.rejects(b.rpc.request('desktop_task_action', action));
    await assert.rejects(a.rpc.request('desktop_task_action', { ...action, action: 'restart' }));
    await assert.rejects(a.rpc.request('desktop_task_action', action), mac ? /cannot verify exit/ : /verified Job/);
    assert.equal(alive(pidA), true);
    const { logs } = await a.rpc.request('desktop_task_action', { ...action, action: 'logs' });
    assert.match(logs, /started/);
    assert.doesNotMatch(logs, /node|background-command-fixture/);
    await writeFile(join(workspace, 'exit-0'), '');
    await waitFor('service exits on its own', () => !alive(pidA));
    await waitFor('A task exit observed', async () => {
      const result = await a.rpc.request('get_desktop_tasks', { sessionId });
      return result.hostId === hostId && result.tasks[0]?.taskId === taskId && result.tasks[0].status === 'exited';
    });
    await assertCommands(a, 0);
    const history = await a.rpc.request('desktop_task_action', { ...action, action: 'logs' });
    assert.match(history.logs, / exited$/);
    assert.doesNotMatch(history.logs, /stop requested|stopped/);
    await assert.rejects(a.rpc.request('desktop_task_action', action));
    assert.equal(alive(pidB), true);
    await assertCommands(b, 1);
    const samePeer = await b.rpc.request('get_desktop_tasks', { sessionId: b.state!.sessionId });
    assert.equal(samePeer.hostId, peer.hostId);
    assert.equal(samePeer.tasks[0].taskId, peer.tasks[0].taskId);
    assert.equal(samePeer.tasks[0].status, 'running');
    await writeFile(join(workspace, 'exit-1'), '');
    await waitFor('peer exit observed', async () =>
      !alive(pidB) && (await state(b)).desktopBackgroundCommands.count === 0);
    await assertCommands(b, 0);
    if (expectNotices) {
      await waitFor('both exit notices settled', () => [a, b].every((worker, slot) =>
        !pool.isBusy(worker) && worker.messages.some(m => m.role === 'assistant' && text(m.content) === `ENDED-${slot}`)));
      assert.equal(notices.size, 2);
      t.diagnostic('both natural exits delivered one notice each');
    }
    await pool.stopAll();
    assert.deepEqual(failures, []);
    assert.deepEqual([...calls.values()], [2, 2]);
  } finally {
    server.closeAllConnections();
    await Promise.allSettled([0, 1].map(slot => writeFile(join(workspace, `exit-${slot}`), '')));
    try { await pool.stopAll(); }
    finally {
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    }
    await removeTestProfile(profile);
  }
});
