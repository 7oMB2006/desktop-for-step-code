import { isUltracodeInput } from '../src/ultracode-input';

export function validProjectName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,47}$/u.test(value)
    && !/^(?:con|prn|aux|nul|com\d|lpt\d)$/iu.test(value);
}

// Private host protocol, not an extension of the v1 connector method list.
export const workerProtocol = 'dfsc-workers-v1';
export const workerLimits = Object.freeze({
  modelRequestsPerTurn: 64, toolCallsPerTurn: 128, checksPerTurn: 8,
  reportAfterMs: 60 * 60_000, executionTimeoutMs: 71 * 60_000,
  concurrentPerProfile: 4, hourlyRequestsPerProfile: 256, ledgerBytesPerProfile: 32 * 1024 * 1024,
});
export function workerTools(worker: string) {
  return ['dfsc_read_file', 'dfsc_list_files', ...(['validator', 'repair'].includes(worker) ? ['dfsc_check_syntax'] : []),
    ...(worker === 'explorer' ? ['dfsc_search_file'] : []),
    ...(worker === 'validator' ? ['dfsc_run_cases'] : []),
    ...(worker === 'repair' ? ['dfsc_propose_edit'] : [])];
}
export const workerDispositions = ['hibernate', 'archive', 'retain', 'recycle'] as const;
export type WorkerDisposition = typeof workerDispositions[number];
export type WorkerProgress = {
  id: string;
  action: 'read' | 'list' | 'search' | 'check' | 'propose' | 'cases';
  status: 'in_progress' | 'completed' | 'failed';
};
export type WorkerWorkspace =
  | { mode: 'scratch' }
  | { mode: 'direct'; cwd: string }
  | { mode: 'direct' | 'isolated'; project: string };

export type WorkerOperation =
  | { method: 'create_project'; name: string }
  | { method: 'review_edit'; taskId: string; attemptId: string; version: string; digest: string; fileCount?: number; decision: 'allow' | 'deny' | 'escalate' }
  | { method: 'retention_challenge'; taskId: string; attemptId: string }
  | { method: 'retention_response'; taskId: string; attemptId: string; nonce: string; approve: boolean; signature: string }
  | { method: 'handoff'; taskId: string; attemptId: string; cwd?: string }
  | { method: 'resume_check'; taskId: string; attemptId: string; cwd: string }
  | { method: 'request_access'; key: string; cwd: string; reason: string }
  | { method: 'discover'; afterInstance?: string }
  | { method: 'propose'; key: string; name: string; instructions: string }
  | { method: 'dispatch'; route?: string; effort?: string; key: string; worker: string; title?: string; profileRevision?: string; authorizationRevision?: string; workspace: WorkerWorkspace; message: string; lease?: 'wait' }
  | { method: 'send'; route?: string; effort?: string; key: string; taskId: string; previousAttempt: string; authorizationRevision?: string; message: string; lease?: 'wait'; intent?: 'rework'; acknowledge?: string }
  | { method: 'status'; taskId: string }
  | { method: 'result'; taskId: string; attemptId?: string }
  | { method: 'wait'; taskId: string; attemptId: string; cursor: number }
  | { method: 'dispose'; taskId: string; attemptId: string; action: WorkerDisposition }
  | { method: 'accept'; taskId: string; attemptId: string; acceptPartial?: true; disposition?: 'archive' | 'retain' | 'recycle' }
  | { method: 'cancel'; taskId: string; attemptId: string };

function invalid(): never { throw new Error('worker:invalid-input'); }
function selection(p: Record<string, unknown>) {
  return { ...(p.route !== undefined && { route: id(p.route) }), ...(p.effort !== undefined && { effort: id(p.effort) }) };
}
function authorization(p: Record<string, unknown>) {
  if (p.authorizationRevision === undefined) return {};
  if (typeof p.authorizationRevision !== 'string' || !/^[0-9a-f-]{36}$/u.test(p.authorizationRevision)) return invalid();
  return { authorizationRevision: p.authorizationRevision };
}
function lease(value: unknown) {
  if (value === undefined) return {};
  if (value !== 'wait') invalid();
  return { lease: 'wait' as const };
}
function object(value: unknown, ...keys: string[]) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype
    || Object.keys(value).some(key => !keys.includes(key))) invalid();
  return value as Record<string, unknown>;
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/u.test(value)) invalid();
  return value;
}
export function validWorkerTitle(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 80 && !!value.trim()
    && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
}
function message(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 32000 || value.includes('\0')) invalid();
  const start = value.trimStart().replaceAll('\r\n', '\n');
  if (start.startsWith('/') || isUltracodeInput(start)) throw new Error('worker:control-command');
  return value;
}
function workspace(value: unknown): WorkerWorkspace {
  const { mode, cwd, project } = object(value, 'mode', 'cwd', 'project');
  if (mode === 'scratch' && cwd === undefined && project === undefined) return { mode };
  if (mode !== 'direct' && mode !== 'isolated') invalid();
  if (cwd === undefined) return { mode, project: id(project) };
  // Only syntactic validation. The host must resolve against the authenticated grant.
  if (mode !== 'direct' || project !== undefined || typeof cwd !== 'string' || cwd.length > 4096
    || !/^(?:[a-zA-Z]:[\\/]|\/(?!\/))/u.test(cwd) || /[\x00-\x1f\x7f]/u.test(cwd)) invalid();
  return { mode, cwd };
}

export function parseWorkerOperation(value: unknown): WorkerOperation {
  const { protocol, method, params } = object(value, 'protocol', 'method', 'params');
  if (protocol !== workerProtocol) throw new Error('worker:unsupported-version');
  switch (method) {
    case 'create_project': {
      const { name } = object(params, 'name');
      if (!validProjectName(name)) invalid();
      return { method, name };
    }
    case 'review_edit': {
      const p = object(params, 'taskId', 'attemptId', 'version', 'digest', 'decision', 'fileCount');
      const count = p.fileCount;
      if (count !== undefined && (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 8)) invalid();
      if (typeof p.digest !== 'string' || !/^[a-f0-9]{64}$/u.test(p.digest)
        || p.decision !== 'allow' && p.decision !== 'deny' && p.decision !== 'escalate') invalid();
      return { method, taskId: id(p.taskId), attemptId: id(p.attemptId), version: id(p.version), digest: p.digest, decision: p.decision,
        ...(typeof count === 'number' && { fileCount: count }) };
    }
    case 'retention_challenge': {
      const p = object(params, 'taskId', 'attemptId');
      return { method, taskId: id(p.taskId), attemptId: id(p.attemptId) };
    }
    case 'retention_response': {
      const p = object(params, 'taskId', 'attemptId', 'nonce', 'approve', 'signature');
      if (typeof p.approve !== 'boolean' || typeof p.signature !== 'string'
        || !/^[a-zA-Z0-9_-]{86}$/u.test(p.signature)) return invalid();
      return { method, taskId: id(p.taskId), attemptId: id(p.attemptId), nonce: id(p.nonce),
        approve: p.approve, signature: p.signature };
    }
    case 'handoff': {
      const p = object(params, 'taskId', 'attemptId', 'cwd');
      const target = p.cwd === undefined ? undefined : workspace({ mode: 'direct', cwd: p.cwd });
      return { method, taskId: id(p.taskId), attemptId: id(p.attemptId),
        ...(target && 'cwd' in target && { cwd: target.cwd }) };
    }
    case 'resume_check': {
      const p = object(params, 'taskId', 'attemptId', 'cwd');
      const target = workspace({ mode: 'direct', cwd: p.cwd });
      if (!('cwd' in target)) return invalid();
      return { method, taskId: id(p.taskId), attemptId: id(p.attemptId), cwd: target.cwd };
    }
    case 'request_access': {
      const p = object(params, 'key', 'cwd', 'reason');
      if (typeof p.cwd !== 'string' || p.cwd.length > 512 || !/^[a-z]:\\[^\\]/iu.test(p.cwd)
        || /[\p{Cf}\p{Cc}<>:"/|?*]/u.test(p.cwd.slice(2))
        || p.cwd.slice(3).split('\\').some(part => !part || /[. ]$/u.test(part))
        || typeof p.reason !== 'string' || !p.reason.trim() || p.reason.length > 300 || /[\p{Cf}\p{Cc}]/u.test(p.reason))
        invalid();
      return { method, key: id(p.key), cwd: p.cwd, reason: p.reason };
    }
    case 'propose': {
      const p = object(params, 'key', 'name', 'instructions');
      if (typeof p.name !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/u.test(p.name)
        || typeof p.instructions !== 'string' || p.instructions.length > 1500
        || /[\p{Bidi_Control}\x00-\x09\x0b-\x1f\x7f]/u.test(p.instructions)) invalid();
      return { method, key: id(p.key), name: p.name, instructions: message(p.instructions) };
    }
    case 'discover': {
      const p = object(params, 'afterInstance');
      return { method, ...(p.afterInstance !== undefined && { afterInstance: id(p.afterInstance) }) };
    }
    case 'dispatch': {
      const p = object(params, 'key', 'workspace', 'worker', 'message', 'lease', 'profileRevision', 'title', 'route', 'effort', 'authorizationRevision');
      if (p.title !== undefined && !validWorkerTitle(p.title)) return invalid();
      if (p.profileRevision !== undefined && (typeof p.profileRevision !== 'string' || !/^[a-f0-9]{64}$/u.test(p.profileRevision))) return invalid();
      return { method, ...lease(p.lease), key: id(p.key), worker: p.worker === undefined ? 'default' : id(p.worker),
        ...(typeof p.title === 'string' && { title: p.title.trim() }),
        ...(typeof p.profileRevision === 'string' && { profileRevision: p.profileRevision }),
        workspace: workspace(p.workspace), message: message(p.message), ...selection(p), ...authorization(p) };
    }
    case 'send': {
      const p = object(params, 'key', 'taskId', 'previousAttempt', 'message', 'lease', 'intent', 'acknowledge', 'route', 'effort', 'authorizationRevision');
      if (p.acknowledge !== undefined && (typeof p.acknowledge !== 'string' || !/^[a-f0-9]{64}$/u.test(p.acknowledge))) return invalid();
      if (p.intent !== undefined && p.intent !== 'rework') return invalid();
      return { method, ...lease(p.lease), key: id(p.key), taskId: id(p.taskId), previousAttempt: id(p.previousAttempt), message: message(p.message),
        ...(p.acknowledge !== undefined && { acknowledge: p.acknowledge }),
        ...(p.intent === 'rework' && { intent: 'rework' as const }), ...selection(p), ...authorization(p) };
    }
    case 'wait': {
      const p = object(params, 'taskId', 'attemptId', 'cursor');
      if (typeof p.cursor !== 'number' || !Number.isSafeInteger(p.cursor) || p.cursor < 0) invalid();
      return { method, taskId: id(p.taskId), attemptId: id(p.attemptId), cursor: p.cursor };
    }
    case 'result': {
      const p = object(params, 'taskId', 'attemptId');
      return { method, taskId: id(p.taskId), ...(p.attemptId !== undefined && { attemptId: id(p.attemptId) }) };
    }
    case 'status':
      return { method, taskId: id(object(params, 'taskId').taskId) };
    case 'dispose': {
      const p = object(params, 'taskId', 'attemptId', 'action');
      const action = workerDispositions.find(v => v === p.action);
      if (!action) invalid();
      return { method, taskId: id(p.taskId), attemptId: id(p.attemptId), action };
    }
    case 'accept': {
      const p = object(params, 'taskId', 'attemptId', 'disposition', 'acceptPartial');
      if (p.acceptPartial !== undefined && p.acceptPartial !== true) invalid();
      const disposition = p.disposition;
      if (disposition !== undefined && disposition !== 'archive' && disposition !== 'retain' && disposition !== 'recycle') invalid();
      return { method, taskId: id(p.taskId), attemptId: id(p.attemptId), ...(disposition && { disposition }),
        ...(p.acceptPartial === true && { acceptPartial: true }) };
    }
    case 'cancel': {
      const p = object(params, 'taskId', 'attemptId');
      return { method, taskId: id(p.taskId), attemptId: id(p.attemptId) };
    }
    default: throw new Error('worker:unsupported-method');
  }
}
