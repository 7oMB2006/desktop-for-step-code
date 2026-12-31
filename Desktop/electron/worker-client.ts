import { open } from 'node:fs/promises';
import { workerBuiltins } from '../src/worker-management';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { unsealConnection } from './worker-key';
import type { AcpHost } from './worker-acp';
import { requestWorker, type WorkerConnection } from './worker-channel';
import { workerProtocol } from './worker-protocol';
import { connectWorker, workerPipe } from './worker-transport';

function invalid(): never { throw new Error('worker:invalid-response'); }
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Explicit, private pairing material only. Never infer a connection from cwd,
// the most recent desktop project, or a v1 connector descriptor.
export async function readWorkerConnection(path: string): Promise<WorkerConnection> {
  const config = await readDescriptor(path, join(__dirname, 'windows-worker-key.exe'));
  if (config.background) await ensureWorkerHost(config);
  return config;
}

async function readDescriptor(path: string, helper: string): Promise<WorkerConnection> {
  if (!isAbsolute(path) || /^[/\\]{2}/u.test(path)) throw new Error('worker:invalid-config');
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 32768) throw new Error('worker:invalid-config');
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await file.read(bytes);
    if (bytesRead !== info.size) throw new Error('worker:invalid-config');
    const config = await unsealConnection(helper, JSON.parse(bytes.toString('utf8', 0, bytesRead)));
    if (config?.protocol !== workerProtocol || typeof config.endpoint !== 'string'
      || typeof config.hostCert !== 'string' || typeof config.identity?.cert !== 'string'
      || typeof config.identity.key !== 'string') throw new Error('worker:invalid-config');
    workerPipe(config.endpoint);
    return { endpoint: config.endpoint, hostCert: config.hostCert, background: config.background === true,
      identity: { cert: config.identity.cert, key: config.identity.key } };
  } finally { await file.close(); }
}

// Only examine caller-supplied candidates. Never wake a background host or
// expose pairing material. An unanswered probe is not proof of revocation.
export async function probeConnections(paths: string[], helper = join(__dirname, 'windows-worker-key.exe')) {
  if (!paths.length || paths.length > 64) throw new Error('worker:limit');
  const active: number[] = [];
  for (const [index, path] of paths.entries()) {
    try {
      const connection = await readDescriptor(path, helper);
      const reply = await requestWorker(connection, { method: 'probe' });
      if (record(reply) && reply.active === true) active.push(index);
    } catch { /* Offline, invalid or unsupported: not verified. */ }
  }
  return { active, selected: active.length === 1 ? active[0] : null };
}

async function ensureWorkerHost(connection: WorkerConnection) {
  const reachable = async () => {
    try {
      const socket = await connectWorker(connection.endpoint, connection.hostCert, connection.identity);
      socket.destroy();
      return true;
    } catch (error) {
      if (error instanceof Error && error.message === 'worker:offline') return false;
      throw error;
    }
  };
  if (await reachable()) return;
  // Only launch the adjacent packaged desktop, never an executable, cwd,
  // command line or profile supplied by the caller or the pairing file.
  if (basename(__dirname) !== 'workers' || basename(resolve(__dirname, '..')) !== 'resources')
    throw new Error('worker:offline');
  const directory = resolve(__dirname, '../..');
  const env: NodeJS.ProcessEnv = { DFSC_WORKER_BACKGROUND: connection.endpoint };
  for (const key of ['SystemRoot', 'WINDIR', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'ProgramData',
    'HOMEDRIVE', 'HOMEPATH', 'ProgramFiles', 'ProgramFiles(x86)', 'USERNAME', 'USERDOMAIN']) env[key] = process.env[key];
  const child = spawn(join(directory, 'Desktop for Step Code.exe'), [], {
    cwd: directory, env, detached: true, windowsHide: true, stdio: 'ignore',
  });
  let failed = false;
  child.once('error', () => { failed = true; });
  child.unref();
  for (let attempt = 0; attempt < 60 && !failed; attempt++) {
    await delay(200);
    if (await reachable()) return;
  }
  throw new Error('worker:unavailable');
}

export function acpChannel(connection: WorkerConnection): AcpHost {
  const authorization = (record: Record<string, unknown>) => {
    if (record.authorizationRevision === undefined) return {};
    if (typeof record.authorizationRevision !== 'string' || !/^[0-9a-f-]{36}$/u.test(record.authorizationRevision)) return invalid();
    return { authorizationRevision: record.authorizationRevision };
  };
  const openDirectory = async (cwd: string, isolated: boolean, repair: boolean) => {
    const catalog = await requestWorker(connection, { method: 'discover' });
    if (!record(catalog) || !Array.isArray(catalog.projects) || !Array.isArray(catalog.workers)) return invalid();
    const projects = catalog.projects.filter(p => record(p) && p.cwd === cwd
      && (isolated ? p.isolated === true && (p.isolation === undefined || p.isolation === 'candidate') : p.direct !== false));
    if (projects.length !== 1 || typeof projects[0].id !== 'string' || isolated && catalog.nativeHandoff !== 1
      || repair && (catalog.repairReview !== 1 || (isolated ? projects[0].repairs : projects[0].directRepairs) !== true
        || !catalog.workers.includes('repair')))
      throw new Error('worker:scope');
    const allowed = catalog.workers;
    const worker = repair ? 'repair' : workerBuiltins.find(id => allowed.includes(id))
      ?? allowed.find(id => typeof id === 'string' && /^[0-9a-f-]{36}$/u.test(id));
    if (!worker) throw new Error('worker:scope');
    return { worker, ...(isolated && { project: projects[0].id as string }), ...authorization(catalog) };
  };
  return {
    async routes() {
      const catalog = await requestWorker(connection, { method: 'discover' });
      if (!record(catalog)) return invalid();
      return Array.isArray(catalog.routes) ? catalog.routes : [];
    },
    createProject: (op, signal) => requestWorker(connection, op, signal),
    existing: (op, signal) => requestWorker(connection, op, signal),
    batchStatus: (op, signal) => requestWorker(connection, op, signal),
    retention: (op, signal) => requestWorker(connection, op, signal),
    async handoff(taskId, attemptId, cwd) {
      const item = await requestWorker(connection, { method: 'handoff', taskId, attemptId, cwd });
      if (!record(item) || item.taskId !== taskId || item.attemptId !== attemptId || typeof item.worker !== 'string'
        || typeof item.resumeFrom !== 'string' || typeof item.acknowledge !== 'string'
        || !/^[a-f0-9]{64}$/u.test(item.acknowledge) || typeof item.summary !== 'string' || !Array.isArray(item.changes)) return invalid();
      return { worker: item.worker, resumeFrom: item.resumeFrom, acknowledge: item.acknowledge,
        summary: item.summary, changes: item.changes, ...authorization(item) };
    },
    repair: (op, signal) => requestWorker(connection, op, signal),
    accept: (op, signal) => requestWorker(connection, op, signal),
    openDirectory,
    async isolatedProject(cwd, repair) { return (await openDirectory(cwd, true, !!repair)).project!; },
    async restore(taskId, attemptId, cwd) {
      const check = await requestWorker(connection, { method: 'resume_check', taskId, attemptId, cwd });
      if (!record(check) || check.taskId !== taskId || check.attemptId !== attemptId
        || typeof check.worker !== 'string' || typeof check.resumeFrom !== 'string') return invalid();
      return { worker: check.worker, resumeFrom: check.resumeFrom, ...authorization(check) };
    },
    async checkDirectory(cwd) { return (await openDirectory(cwd, false, false)).worker; },
    async run(input, signal, emit, progress, policy) {
      const receipt = await requestWorker(connection, { ...input, lease: 'wait' }).catch(reason => {
        if (input.method === 'send' && reason instanceof Error && reason.message === 'worker:stale')
          throw new Error('worker:resume-required');
        if (reason instanceof Error && ['worker:scope', 'worker:limit', 'worker:isolation-unavailable'].includes(reason.message))
          throw new Error(`not-submitted:${reason.message}`);
        throw reason;
      });
      if (!record(receipt) || typeof receipt.taskId !== 'string' || typeof receipt.attemptId !== 'string') return invalid();
      const { taskId, attemptId } = receipt;
      if (input.method === 'send' && (input.taskId !== taskId || input.previousAttempt === attemptId)) return invalid();
      let cancelling: Promise<unknown> | undefined;
      const cancel = () => {
        cancelling ??= requestWorker(connection, { method: 'cancel', taskId, attemptId });
        // The wait may still be pending when the cancel request fails.
        void cancelling.catch(() => {});
      };
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
      let cursor = 0, version = '';
      try {
        for (;;) {
          const update = await requestWorker(connection, { method: 'wait', taskId, attemptId, cursor });
          if (!record(update) || update.taskId !== taskId || update.attemptId !== attemptId
            || !Array.isArray(update.chunks)
            || update.cursor !== cursor + update.chunks.length) return invalid();
          if (record(update.policy) && typeof update.policy.version === 'string' && version !== update.policy.version) {
            version = update.policy.version;
            policy?.(update.policy);
          }
          for (const chunk of update.chunks) {
            if (typeof chunk === 'string') emit(chunk);
            else if (record(chunk) && typeof chunk.id === 'string' && /^[0-9a-f-]{36}$/u.test(chunk.id)
              && (chunk.action === 'read' || chunk.action === 'list' || chunk.action === 'check'
                || chunk.action === 'search' || chunk.action === 'cases' || chunk.action === 'propose')
              && (chunk.status === 'in_progress' || chunk.status === 'completed' || chunk.status === 'failed'))
              progress({ id: chunk.id, action: chunk.action, status: chunk.status });
            else return invalid();
          }
          cursor = update.cursor;
          if (update.stopReason === 'end_turn' || update.stopReason === 'cancelled' || update.stopReason === 'max_tokens')
            return { taskId, attemptId, stopReason: update.stopReason,
              ...(record(update.checkpoint) && { checkpoint: update.checkpoint }) };
          if (update.stopReason !== undefined) return invalid();
          if (cancelling) await cancelling;
        }
      } finally { signal.removeEventListener('abort', cancel); }
    },
  };
}
