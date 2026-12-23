import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import { backgroundEnvironment, backgroundJobVerifier, completionNotice, expectNotices } from './fixtures/background-environment';
import { SessionRuntimes, type SessionRuntime } from '../electron/session-runtimes';
import { ResidentRuntime } from '../electron/resident-runtime';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';

const candidate = process.env.DFSC_TEST_TASK_RESOURCES_RUNTIME;
const cli = process.env.DFSC_TEST_TASK_RESOURCES_CLI === '1';
const fallback = process.env.DFSC_TEST_TASK_RESOURCES_FALLBACK === '1';
const crash = process.env.DFSC_TEST_TASK_RESOURCES_CRASH;
const requests = ['PROCESS-FIXTURE-A', 'PROCESS-FIXTURE-B', 'PROCESS-FIXTURE-SIBLING'];
const text = (content: unknown): string => typeof content === 'string' ? content : Array.isArray(content)
  ? content.filter(block => block?.type === 'text').map(block => block.text).join('\n') : '';

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false; throw error; }
}

test('real RPC task identity isolates sessions and stops only the selected process', {
  skip: !candidate ? 'Set DFSC_TEST_TASK_RESOURCES_RUNTIME to an isolated candidate runtime' : process.platform !== 'win32',
  timeout: 180000,
}, async t => {
  const profile = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'dfsc-background-command-'));
  const workspace = join(profile, 'workspace');
  const runtime = fallback ? join(profile, 'candidate') : resolve(candidate!);
  const entry = join(runtime, 'step', 'dist', 'bundle', 'step.js');
  const node = join(runtime, 'node', 'node.exe');
  const resident = new ResidentRuntime(profile, join(runtime, 'windows-resident-job.exe'), join(runtime, 'windows-runtime-job.ps1'));
  const pool = new SessionRuntimes(() => {}, cli ? undefined : receive => resident.create(receive), {
    backgroundAvailable: () => false,
    backgroundCommandsAvailable: () => true,
    windowsJobVerifier: backgroundJobVerifier,
    idleLimit: () => 0,
    stopResident: () => resident.stopEmpty(),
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
        const child = `require("node:net").createServer().listen(0,"127.0.0.1",function(){require("node:fs").writeFileSync("proc-${slot}.pid",JSON.stringify({pid:process.pid,port:this.address().port}))})`;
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
  const start = async (worker: SessionRuntime, slot: number, count = 1) => {
    await worker.rpc.request('prompt', { message: requests[slot] });
    const pid = await waitFor(`background command ${slot} and settled turn`, async () => {
      for (const request of worker.pendingUI.values()) {
        assert.equal(request.method, 'confirm');
        pool.respondToRequest(worker, { id: request.id, confirmed: true });
      }
      if (pool.isBusy(worker) || !worker.messages.some(message => message.role === 'assistant' &&
        text(message.content) === `STARTED-${slot}`)) return;
      const data = await readFile(join(workspace, `proc-${slot}.pid`), 'utf8').catch(() => '');
      const pid = data ? JSON.parse(data).pid : 0;
      return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
    });
    assert.equal(alive(pid), true);
    await assertCommands(worker, count);
    return pid;
  };

  try {
    await mkdir(workspace);
    if (fallback) {
      assert.equal(cli, true);
      await cp(resolve(candidate!), runtime, { recursive: true });
      const manifestPath = join(runtime, 'manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      manifest.patches = manifest.patches.filter((feature: string) => feature !== 'desktop-cli-task-jobs-v1');
      await writeFile(manifestPath, JSON.stringify(manifest));
    }
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    await writeFile(join(profile, 'config.toml'),
      'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "approve-for-me"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
    await writeFile(join(profile, 'models.json'), JSON.stringify({ providers: { fixture: {
      api: 'openai-completions', baseUrl: origin, apiKey: 'background-command-fixture',
      models: [{ id: 'fixture', name: 'Background command fixture', contextWindow: 100000, maxTokens: 2048 }],
    } } }));
    const env = await backgroundEnvironment(profile, origin);
    env.PATH = `C:\\Program Files\\Git\\bin;C:\\Program Files\\Git\\usr\\bin;${env.PATH ?? ''}`;
    env.DESKTOP_SESSION_URL = 'http://127.0.0.1:12345/sessions';
    env.DESKTOP_SESSION_TOKEN = 'a'.repeat(64);
    delete env.STEP_PERMISSION_PRESET;
    const a = await pool.open(node, entry, workspace, env);
    assert.equal(Boolean(a.rpc.isResident), !cli);
    const sibling = expectNotices && !crash && !fallback ? await start(a, 2) : undefined;
    const pidA = await start(a, 0, sibling ? 2 : 1);
    if (crash) {
      assert.equal(cli, true);
      const hostPid = a.rpc.pid;
      assert.ok(hostPid);
      if (crash === 'host') {
        process.kill(hostPid);
      } else {
        assert.equal(crash, 'keeper');
        const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
        const query = () => promisify(execFile)(ps, ['-NoProfile', '-NonInteractive', '-Command',
          `Get-CimInstance Win32_Process -Filter 'ParentProcessId = ${hostPid}' -Property ProcessId,ExecutablePath,CommandLine -ErrorAction Stop | Where-Object { $_.ExecutablePath -eq $env:DFSC_FIXTURE_KEEPER_PATH -and $_.CommandLine -match '\\s+hold\\s+' } | ForEach-Object { $_.ProcessId }`],
        { windowsHide: true, timeout: 30000, signal: t.signal,
          env: { ...process.env, DFSC_FIXTURE_KEEPER_PATH: join(runtime, 'windows-resident-job.exe') } });
        const { stdout } = await query().catch((error: NodeJS.ErrnoException & { killed?: boolean }) => {
          // An overloaded runner can time out a read-only CIM query. Never retry the kill.
          if (!error.killed || t.signal.aborted || a.rpc.pid !== hostPid || !alive(hostPid)) throw error;
          return query();
        });
        const keepers = stdout.trim().split(/\s+/).filter(Boolean).map(Number);
        assert.equal(keepers.length, 1);
        assert.ok(Number.isSafeInteger(keepers[0]) && keepers[0] > 0 && keepers[0] !== hostPid);
        assert.equal(a.rpc.pid, hostPid);
        assert.ok(alive(hostPid));
        process.kill(keepers[0]);
      }
      await waitFor(`${crash} failure reclaims background process`, () => !alive(pidA));
      assert.deepEqual(failures, []);
      t.diagnostic(`reclaimed after ${crash} exit`);
      return;
    }
    // Compare the live registry with a fresh host reading the same isolated projection.
    const registryName = async (worker: SessionRuntime) => {
      const { models } = await worker.rpc.request('get_available_models');
      return models.find((model: { provider: string; id: string }) =>
        model.provider === 'fixture' && model.id === 'fixture')?.name;
    };
    const projection = join(profile, 'models.json');
    const updated = JSON.parse(await readFile(projection, 'utf8'));
    updated.providers.fixture.models[0].name = 'Updated fixture';
    await writeFile(projection, JSON.stringify(updated));
    const b = await pool.open(node, entry, workspace, env);
    assert.equal(Boolean(b.rpc.isResident), !cli);
    assert.equal(await registryName(b), 'Updated fixture');
    assert.equal(await registryName(a), 'Background command fixture');
    assert.notEqual(b.state?.sessionId, a.state?.sessionId);
    await assertCommands(b, 0);
    await pool.recycle();
    assert.equal(pool.workers.get(a.id), a);
    assert.equal(alive(pidA), true);
    const pidB = await start(b, 1);
    const sessionId = a.state!.sessionId;
    const { hostId, tasks } = await a.rpc.request('get_desktop_tasks', { sessionId });
    assert.equal(tasks.length, sibling ? 2 : 1);
    assert.equal(tasks[0].status, 'running');
    if (fallback) {
      assert.deepEqual(tasks[0].actions, ['logs']);
      assert.equal(tasks[0].memoryBytes, undefined);
      assert.equal(tasks[0].cpuPercent, undefined);
      assert.equal(tasks[0].ports, undefined);
      const target = { sessionId, hostId, taskId: tasks[0].taskId };
      const { logs } = await a.rpc.request('desktop_task_action', { ...target, action: 'logs' });
      assert.match(logs, /started/);
      await assert.rejects(a.rpc.request('desktop_task_action', { ...target, action: 'stop' }), /verified Job/);
      assert.ok(alive(pidA) && alive(pidB));
      await pool.stopAll();
      await waitFor('both processes exit', () => !alive(pidA) && !alive(pidB));
      assert.deepEqual(failures, []);
      t.diagnostic('untrusted Job: logs only, stop refused');
      return;
    }
    const portFor = async (slot: number): Promise<number> =>
      JSON.parse(await readFile(join(workspace, `proc-${slot}.pid`), 'utf8')).port;
    const port = await portFor(0);
    const selected = tasks.filter((task: { ports?: number[] }) => task.ports?.includes(port));
    assert.equal(selected.length, 1);
    assert.ok(selected[0].memoryBytes > 0);
    assert.ok(selected[0].cpuPercent >= 0);
    assert.deepEqual(selected[0].actions, ['logs', 'stop']);
    const taskId = selected[0].taskId;
    const siblingId = tasks.find((task: { taskId: string }) => task.taskId !== taskId)?.taskId;
    if (sibling) assert.ok(siblingId);
    const action = { sessionId, hostId, taskId, action: 'stop' };
    await assert.rejects(a.rpc.request('desktop_task_action', { ...action, hostId: 'stale' }));
    await assert.rejects(b.rpc.request('desktop_task_action', action));
    await assert.rejects(a.rpc.request('desktop_task_action', { ...action, action: 'restart' }));
    const { logs } = await a.rpc.request('desktop_task_action', { ...action, action: 'logs' });
    assert.match(logs, /started/);
    assert.doesNotMatch(logs, /node|background-command-fixture/);
    await a.rpc.request('desktop_task_action', action);
    await waitFor('A process exit', () => !alive(pidA));
    assert.equal(alive(pidB), true);
    await assertCommands(b, 1);
    await waitFor('A task exit observed', async () => {
      const result = await a.rpc.request('get_desktop_tasks', { sessionId });
      return result.tasks.some((task: { taskId: string; status: string }) =>
        task.taskId === taskId && task.status === 'stopped');
    });
    if (expectNotices) {
      await waitFor('selected command completion settled', () => !pool.isBusy(a)
        && a.messages.some(m => m.role === 'assistant' && text(m.content) === 'ENDED-0'));
      assert.deepEqual([...notices], [0]);
    }
    if (sibling) {
      assert.equal(alive(sibling), true);
      await assertCommands(a, 1);
      const current = await a.rpc.request('get_desktop_tasks', { sessionId });
      const live = current.tasks.find((task: { taskId: string }) => task.taskId === siblingId);
      assert.equal(live.status, 'running');
      assert.ok(live.ports.includes(await portFor(2)));
      const peer = await b.rpc.request('get_desktop_tasks', { sessionId: b.state!.sessionId });
      assert.equal(peer.tasks.length, 1);
      assert.ok(peer.tasks[0].ports.includes(await portFor(1)));
    }
    const successor = createServer((_request, response) => response.end('new owner'));
    try {
      await new Promise<void>((resolve, reject) => successor.once('error', reject).listen(port, '127.0.0.1', resolve));
      await assert.rejects(a.rpc.request('desktop_task_action', action));
      const response = await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(3000) });
      assert.equal(await response.text(), 'new owner');
      assert.equal(alive(pidB), true);
    } finally {
      successor.closeAllConnections();
      if (successor.listening) await new Promise<void>(resolve => successor.close(() => resolve()));
    }
    await pool.stopAll();
    await waitFor('B process exit', () => !alive(pidB));
    if (sibling) await waitFor('sibling process exit', () => !alive(sibling));
    assert.deepEqual([...calls.values()], sibling ? [2, 2, 2] : [2, 2]);
    assert.deepEqual(failures, []);
    if (cli && sibling && expectNotices) t.diagnostic('dedicated CLI: selected stop, isolated peers, one notice, port reused');
  } finally {
    server.closeAllConnections();
    try { await pool.stopAll(); }
    finally {
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    }
    await removeTestProfile(profile);
  }
});
