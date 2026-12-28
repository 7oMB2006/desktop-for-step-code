import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { JsonLines, isolatedEnvironment } from './runtime';
import { WorkerDispatches } from './worker-dispatch';
import { fallbackLimits, type ModelLimits } from './worker-model';
import { searchWorkerText, searchWorkerTree, workerRead } from './worker-read';
import { checkWorkerSource, runWorkerCases } from './worker-check';
import { proposeWorkerEdit } from './worker-edit';
import { workerLimits, workerTools } from './worker-protocol';
import type { WorkerExecution, WorkerExecutor } from './worker-tasks';

type Model = { model: string; baseUrl: string; token: string };
const unavailable = () => new Error('worker:unconfirmed');

// The restricted worker has no normal Desktop hook, resident or plugin
// lifecycle. The host binds one instance to a single admitted task.
export function startWorkerRuntime(runtime: string, home: string, model: Model, taskId: string, worker = 'default', instructions = '',
  limits: ModelLimits = fallbackLimits) {
  const tools = workerTools(worker).sort();
  const child = spawn(join(runtime, 'node', 'node.exe'), [join(runtime, 'worker-restricted.mjs')], {
    cwd: home, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    env: isolatedEnvironment(home, { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home }),
  });
  const dispatches = new WorkerDispatches();
  const shutdown = new AbortController();
  const helpers = new Set<Promise<void>>();
  let closed = false, ready = false;
  let active: { execution: WorkerExecution; turn: string; tools: number; scans: number; checks: number; finish(reason?: Awaited<ReturnType<WorkerExecutor>>): void } | undefined;
  let resolveReady!: () => void, rejectReady!: (reason: Error) => void;
  const started = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  void started.catch(() => {});
  const close = () => {
    if (closed) return;
    closed = true;
    shutdown.abort();
    dispatches.revoke();
    rejectReady(unavailable());
    if (child.exitCode === null && child.signalCode === null) child.kill();
  };
  const startup = setTimeout(close, 20000);
  const exited = new Promise<void>(resolve => child.once('close', () => {
    clearTimeout(startup);
    close();
    active?.finish();
    void Promise.allSettled([...helpers]).then(() => resolve());
  }));
  child.on('error', close);
  child.stdin.on('error', close);
  const send = (packet: object) => {
    if (closed || !child.stdin.writable) return close();
    child.stdin.write(JSON.stringify(packet) + '\n');
  };
  const lines = new JsonLines(event => {
    if (closed) return;
    if (!ready) {
      if (event.type !== 'ready' || event.version !== 1 || !Array.isArray(event.tools)
        || event.tools.length !== tools.length || event.tools.sort().some((name: unknown, i: number) => name !== tools[i])) return close();
      ready = true;
      clearTimeout(startup);
      resolveReady();
      return;
    }
    const entry = active;
    if (!entry || event.turn !== entry.turn) return close();
    const { execution, turn } = entry;
    if (event.type === 'end') {
      const reason = event.reason;
      if (event.projected === true) execution.projectedContext?.();
      if (reason === 'max_tokens') execution.limit?.(event.limit === 'context' ? 'context' : 'output');
      if (reason !== 'end_turn' && reason !== 'cancelled' && reason !== 'max_tokens') return close();
      return entry.finish(reason);
    }
    if (event.type === 'text' && typeof event.text === 'string') return execution.publish(event.text);
    if (event.type !== 'tool' || typeof event.id !== 'string' || !/^[0-9a-f-]{36}$/u.test(event.id) || typeof event.path !== 'string'
      || !tools.includes(event.name)
      || !execution.project.directory) return close();
    if (execution.reporting || ++entry.tools > workerLimits.toolCallsPerTurn) { execution.limit?.('tools'); return close(); }
    const current = () => !closed && active === entry && execution.current() && !execution.signal.aborted;
    const action = event.name === 'dfsc_propose_edit' ? 'propose'
      : event.name === 'dfsc_search_file' ? 'search'
      : event.name === 'dfsc_run_cases' ? 'cases'
      : event.name === 'dfsc_check_syntax' ? 'check' : event.name === 'dfsc_read_file' ? 'read' : 'list';
    const signal = AbortSignal.any([execution.signal, shutdown.signal]);
    execution.progress({ id: event.id, action, status: 'in_progress' });
    const run = async () => {
      if (action === 'propose') {
        if (!execution.propose || execution.worker !== 'repair'
          || !(execution.project.mode === 'isolated' || execution.project.mode === 'direct' && execution.directRepair)) return;
        const edit = await proposeWorkerEdit(join(runtime, 'windows-worker-read.exe'), execution.project.directory!,
          event.path, event.find, event.replacement, current, signal, execution.projected);
        if (!current() || !execution.propose(edit)) return;
        return 'Proposal staged for policy review after this turn. Not written yet.';
      }
      if (action === 'cases' && (execution.project.mode !== 'isolated' || !execution.cases)) return;
      if ((action === 'check' || action === 'cases') && ++entry.checks > workerLimits.checksPerTurn) return;
      const read = execution.projected ?? ((mode: 'list' | 'read', path: string) =>
        workerRead(join(runtime, 'windows-worker-read.exe'), execution.project.directory!, mode, path, current, signal));
      if (action === 'search' && (event.path === '.' || event.path.endsWith('/')))
        return JSON.stringify(await searchWorkerTree(event.path, event.query, read, current,
          () => ++entry.scans <= 512));
      const contents = await read(action === 'list' ? 'list' : 'read', event.path);
      if (action === 'search') return JSON.stringify(searchWorkerText(contents, event.query));
      if (action === 'cases') {
        const raw = await read('read', `${event.path}.cases.json`);
        const result = await runWorkerCases(runtime, home, event.path, contents, raw, current, signal);
        if (!current()) return;
        execution.cases?.(result);
        return JSON.stringify(result);
      }
      if (action !== 'check') return contents;
      const check = await checkWorkerSource(runtime, home, event.path, contents, current, signal);
      if (!current()) return;
      execution.checked?.(check);
      return JSON.stringify(check);
    };
    const helper = run()
      .catch(() => undefined).then(text => {
        if (!current()) return;
        execution.progress({ id: event.id, action, status: text === undefined ? 'failed' : 'completed' });
        send({ type: 'tool_result', turn, id: event.id, text: text ?? 'File unavailable' });
      }).finally(() => helpers.delete(helper));
    helpers.add(helper);
  }, 128 * 1024);
  child.stdout.on('data', chunk => { try { lines.push(chunk); } catch { close(); } });
  send({ type: 'open', model: model.model, baseUrl: model.baseUrl, token: model.token, tools, instructions,
    contextWindow: limits.contextWindow, maxTokens: limits.maxTokens });
  const execute: WorkerExecutor = async execution => {
    await started;
    if (closed || active || execution.taskId !== taskId || !execution.project.directory
      || worker !== execution.worker) throw unavailable();
    if (execution.signal.aborted || !execution.current()) return 'cancelled';
    return new Promise((resolve, reject) => {
      const turn = randomUUID();
      const release = dispatches.admit(execution.attemptId, execution.attemptId, {
        sessionId: taskId, turn, current: () => !closed && (!active || active.turn === turn),
        interrupt: async () => { send({ type: 'cancel', turn }); return true; },
      });
      let stopping: ReturnType<typeof setTimeout> | undefined;
      const abort = () => {
        stopping = setTimeout(close, 5000);
        void dispatches.cancelAttempt(taskId, execution.attemptId);
      };
      execution.modelLimits?.(limits);
      const timeout = setTimeout(() => { execution.limit?.('timeout'); close(); }, workerLimits.executionTimeoutMs);
      active = { execution, turn, tools: 0, scans: 0, checks: 0, finish(reason) {
        clearTimeout(stopping);
        clearTimeout(timeout);
        execution.signal.removeEventListener('abort', abort);
        release();
        active = undefined;
        void Promise.allSettled([...helpers]).then(() => {
          if (!reason) reject(unavailable());
          else resolve(reason);
        });
      } };
      execution.signal.addEventListener('abort', abort, { once: true });
      send({ type: 'prompt', turn, message: execution.message });
    });
  };
  return { started, execute, exited, async dispose() { close(); await exited; } };
}
