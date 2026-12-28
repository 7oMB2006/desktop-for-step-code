import { createHash, randomUUID } from 'node:crypto';
import { parseWorkerOperation, workerProtocol, type WorkerOperation, type WorkerProgress } from './worker-protocol';

type RpcId = string | number;
type Prompt = Extract<WorkerOperation, { method: 'dispatch' | 'send' }>;
type Result = { taskId: string; attemptId: string; checkpoint?: object; stopReason: 'end_turn' | 'cancelled' | 'max_tokens' };
export interface AcpHost {
  existing?(op: import('./worker-protocol').SessionOperation, signal: AbortSignal): Promise<unknown>;
  batchStatus?(op: Extract<WorkerOperation, { method: 'batch_status' }>, signal: AbortSignal): Promise<unknown>;
  routes?(): Promise<unknown[]>;
  accept?(op: Extract<WorkerOperation, { method: 'accept' }>, signal: AbortSignal): Promise<unknown>;
  createProject?(op: Extract<WorkerOperation, { method: 'create_project' }>, signal: AbortSignal): Promise<unknown>;
  repair?(op: Extract<WorkerOperation, { method: 'review_edit' | 'status' }>, signal: AbortSignal): Promise<unknown>;
  retention?(op: Extract<WorkerOperation, { method: 'retention_challenge' | 'retention_response' }>, signal: AbortSignal): Promise<unknown>;
  isolatedProject?(cwd: string, repair?: boolean): Promise<string>;
  openDirectory?(cwd: string, isolated: boolean, repair: boolean): Promise<{ worker: string; project?: string; authorizationRevision?: string }>;
  handoff?(taskId: string, attemptId: string, cwd: string): Promise<{
    worker: string; resumeFrom: string; acknowledge: string; summary: string; changes: unknown[]; authorizationRevision?: string;
  }>;
  restore?(taskId: string, attemptId: string, cwd: string): Promise<{ worker: string; resumeFrom: string; authorizationRevision?: string }>;
  checkDirectory(cwd: string): Promise<string>;
  run(input: Prompt, signal: AbortSignal, emit: (text: string) => void, progress: (event: WorkerProgress) => void,
    policy?: (value: object) => void): Promise<Result>;
}
type Pending = { id: RpcId; controller: AbortController };
type Session = { id: string; cwd: string; worker: string; previous?: Pick<Result, 'taskId' | 'attemptId'>; resumeFrom?: string; pending?: Pending; uncertain?: boolean;
  project?: string; acknowledge?: string; authorizationRevision?: string };
const resumeKey = 'dfsc.dev/worker-resume';
const handoffKey = 'dfsc.dev/worker-handoff';
const approvalKey = 'dfsc.dev/retention-approval';
const repairKey = 'dfsc.dev/repair-review';
const creationKey = 'dfsc.dev/create-project';
const acceptanceKey = 'dfsc.dev/worker-accept';
const batchKey = 'dfsc.dev/batch-status';
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const only = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every(key => keys.includes(key));
const error = (id: RpcId | null, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });

// One ACP stdio process, one bound session. RPC identifiers never become
// durable request keys, session file names, or host identities.
export class WorkerAcp {
  private initialized = false;
  private negotiated = false;
  private handoffs = false;
  private approvals = false;
  private repairs = false;
  private creation = false;
  private acceptance = false;
  private opening = false;
  private session?: Session;
  private closed = false;
  private readonly lifetime = new AbortController();
  private readonly waits = new Map<unknown, AbortController>();
  private readonly admitted = new Set<string>();
  private existing = false;
  private batch = false;

  constructor(private host: AcpHost, private notify: (event: object) => void) {}

  close() {
    this.closed = true;
    this.lifetime.abort();
    this.session?.pending?.controller.abort();
  }

  async receive(packet: unknown) {
    if (!record(packet) || packet.jsonrpc !== '2.0' || typeof packet.method !== 'string')
      return error(null, -32600, 'Invalid request');
    const { id, method, params } = packet;
    if (id === undefined) {
      const session = this.session;
      if (method === '$/cancel_request' && record(params) && this.waits.has(params.requestId)) {
        this.waits.get(params.requestId)!.abort();
        return;
      }
      if (!this.closed && session?.pending && record(params)
        && (method === 'session/cancel' && params.sessionId === session.id
          || method === '$/cancel_request' && params.requestId === session.pending.id))
        session.pending.controller.abort();
      return;
    }
    if (typeof id !== 'string' && !(typeof id === 'number' && Number.isSafeInteger(id)))
      return error(null, -32600, 'Invalid request');
    const result = (value: object) => ({ jsonrpc: '2.0', id, result: value });
    const invalid = () => error(id, -32602, 'Invalid parameters');
    const unavailable = () => error(id, -32000, 'Session unavailable');
    if (this.closed) return unavailable();
    if (this.waits.has(id)) return invalid();
    if (!record(params)) return invalid();
    if (method === 'initialize') {
      if (this.initialized || params.protocolVersion !== 1) return invalid();
      this.initialized = true;
      this.existing = !!this.host.existing && record(params._meta) && params._meta['dfsc.dev/session'] === 1;
      this.batch = !!this.host.batchStatus && record(params._meta) && params._meta[batchKey] === 1;
      this.negotiated = !!this.host.restore && record(params._meta) && params._meta[resumeKey] === 1;
      this.handoffs = this.negotiated && !!this.host.handoff && !!(this.host.openDirectory || this.host.isolatedProject)
        && record(params._meta) && params._meta[handoffKey] === 1;
      this.approvals = !!this.host.retention && record(params._meta) && params._meta[approvalKey] === 1;
      this.repairs = this.handoffs && !!this.host.repair && record(params._meta) && params._meta[repairKey] === 1;
      this.creation = !!this.host.createProject && record(params._meta) && params._meta[creationKey] === 1;
      this.acceptance = this.negotiated && !!this.host.accept && record(params._meta) && params._meta[acceptanceKey] === 1;
      const routes = this.host.routes && record(params._meta) && params._meta['dfsc.dev/routes'] === 1
        ? await this.host.routes().catch(() => []) : undefined;
      return result({ protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: {} }, authMethods: [],
        ...((this.existing || this.batch || this.negotiated || this.approvals || this.creation || routes) && { _meta: { ...(this.negotiated && { [resumeKey]: 1 }),
          ...(this.existing && { 'dfsc.dev/session': 1 }),
          ...(this.batch && { [batchKey]: 1 }),
          ...(routes && { 'dfsc.dev/routes': routes }),
          ...(this.creation && { [creationKey]: 1 }),
          ...(this.acceptance && { [acceptanceKey]: 1 }),
          ...(this.repairs && { [repairKey]: 1 }), ...(this.handoffs && { [handoffKey]: 1 }), ...(this.approvals && { [approvalKey]: 1 }) } }) });
    }
    if (!this.initialized) return unavailable();
    if (method === '_dfsc/batch_status') {
      if (!this.batch || !this.host.batchStatus) return error(id, -32601, 'Batch status not negotiated');
      let op: WorkerOperation;
      try { op = parseWorkerOperation({ protocol: workerProtocol, method: 'batch_status', params }); }
      catch { return invalid(); }
      if (op.method !== 'batch_status' || !this.existing && op.items.some(item => 'session' in item)) return invalid();
      try { return result(await this.host.batchStatus(op, this.lifetime.signal) as object); }
      catch { return unavailable(); }
    }
    if (method === '_dfsc/session') {
      if (!this.existing || !this.host.existing) return error(id, -32601, 'Session extension not negotiated');
      let op: WorkerOperation;
      try { op = parseWorkerOperation({ protocol: workerProtocol, method: 'session', params }); }
      catch { return invalid(); }
      if (op.method !== 'session') return invalid();
      const wait = op.action === 'wait' ? new AbortController() : undefined;
      if (wait && this.session?.pending?.id === id) return invalid();
      if (wait) this.waits.set(id, wait);
      const cancelled = () => error(id, -32800, 'Wait cancelled');
      try {
        const value = await this.host.existing(op, wait ? AbortSignal.any([wait.signal, this.lifetime.signal]) : this.lifetime.signal);
        return wait?.signal.aborted ? cancelled() : result(value as object);
      }
      catch (e) {
        if (wait?.signal.aborted) return cancelled();
        return e instanceof Error && /^worker:(session-changed|inspect-required|image-unsupported|attachment-unavailable|busy|stale|scope|key-conflict)$/u.test(e.message)
          ? error(id, -32000, e.message) : unavailable();
      } finally { if (wait) this.waits.delete(id); }
    }
    if (method === '_dfsc/accept') {
      if (!this.acceptance || !this.host.accept) return error(id, -32601, 'Acceptance not negotiated');
      const session = this.session;
      if (this.opening || !session?.previous || session.pending || session.uncertain || session.acknowledge) return unavailable();
      let op: WorkerOperation;
      try { op = parseWorkerOperation({ protocol: workerProtocol, method: 'accept', params }); }
      catch { return invalid(); }
      if (op.method !== 'accept' || op.taskId !== session.previous.taskId || op.attemptId !== session.previous.attemptId) return invalid();
      this.opening = true;
      try {
        const value = await this.host.accept(op, this.lifetime.signal);
        return !this.closed && record(value) && value.taskId === op.taskId && value.attemptId === op.attemptId
          && value.accepted === true ? result(value) : unavailable();
      } catch { return unavailable(); }
      finally { this.opening = false; }
    }
    if (method === '_dfsc/create_project') {
      if (!this.creation || !this.host.createProject) return error(id, -32601, 'Project creation not negotiated');
      if (this.opening || this.session) return unavailable();
      let op: WorkerOperation;
      try { op = parseWorkerOperation({ protocol: workerProtocol, method: 'create_project', params }); }
      catch { return invalid(); }
      if (op.method !== 'create_project') return invalid();
      this.opening = true;
      try {
        const value = await this.host.createProject(op, this.lifetime.signal);
        return !this.closed && record(value) ? result(value) : unavailable();
      } catch { return unavailable(); }
      finally { this.opening = false; }
    }
    if (method === '_dfsc/review_edit' || method === '_dfsc/status') {
      if (!this.repairs || !this.host.repair) return error(id, -32601, 'Repair review not negotiated');
      const session = this.session;
      if (session?.worker !== 'repair' || !session.previous || session.pending || session.uncertain) return unavailable();
      let op: WorkerOperation;
      try { op = parseWorkerOperation({ protocol: workerProtocol, method: method.slice(6), params }); }
      catch { return invalid(); }
      if (op.method !== 'review_edit' && op.method !== 'status' || op.taskId !== session.previous.taskId
        || op.method === 'review_edit' && op.attemptId !== session.previous.attemptId) return invalid();
      try {
        const value = await this.host.repair(op, this.lifetime.signal);
        return !this.closed && record(value) && value.attemptId === session.previous.attemptId ? result(value) : unavailable();
      } catch { return unavailable(); }
    }
    if (method === '_dfsc/retention_challenge' || method === '_dfsc/retention_response') {
      if (!this.approvals || !this.host.retention) return error(id, -32601, 'Use desktop approval');
      let op: WorkerOperation;
      try { op = parseWorkerOperation({ protocol: workerProtocol, method: method.slice(6), params }); }
      catch { return invalid(); }
      if (op.method !== 'retention_challenge' && op.method !== 'retention_response') return invalid();
      try {
        const response = await this.host.retention(op, this.lifetime.signal);
        return !this.closed && record(response) ? result(response) : unavailable();
      } catch { return error(id, -32000, 'Check task status and use desktop approval; do not replay'); }
    }
    if (method === '_dfsc/resume' || method === '_dfsc/handoff') {
      if (method === '_dfsc/handoff' && !this.handoffs)
        return error(id, -32601, 'DFSC handoff not negotiated; no task submitted');
      if (!this.negotiated || !this.host.restore) return error(id, -32601, 'DFSC resume not negotiated; no task submitted');
      const { taskId, attemptId, cwd } = params;
      if (!only(params, ['taskId', 'attemptId', 'cwd']) || typeof taskId !== 'string'
        || typeof attemptId !== 'string' || typeof cwd !== 'string') return invalid();
      const original = this.session;
      if (this.opening || original && (original.pending || original.uncertain || original.cwd !== cwd
        || original.previous?.taskId !== taskId || original.previous.attemptId !== attemptId)) return unavailable();
      this.opening = true;
      try {
        if (method === '_dfsc/handoff') {
          const { worker, resumeFrom, acknowledge, summary, changes, authorizationRevision } = await this.host.handoff!(taskId, attemptId, cwd);
          if (this.closed || !resumeFrom || !acknowledge || worker === 'repair' && !this.repairs
            || original && original.worker !== worker) return unavailable();
          const same = original?.resumeFrom === resumeFrom && original.acknowledge === acknowledge;
          this.session = { id: same ? original.id : randomUUID(), worker, cwd, previous: { taskId, attemptId },
            resumeFrom, acknowledge, authorizationRevision };
          return result({ sessionId: this.session.id, resumeFrom, acknowledge, summary, changes });
        }
        const { worker, resumeFrom, authorizationRevision } = await this.host.restore(taskId, attemptId, cwd);
        if (this.closed || !resumeFrom || worker === 'repair' && !this.repairs
          || original && original.worker !== worker) return unavailable();
        if (original?.resumeFrom === resumeFrom) return result({ sessionId: original.id });
        if (original?.resumeFrom) return unavailable();
        this.session = { id: randomUUID(), worker, cwd, previous: { taskId, attemptId }, resumeFrom, authorizationRevision };
        return result({ sessionId: this.session.id });
      } catch { return error(id, -32000, 'DFSC resume unavailable; no task submitted'); }
      finally { this.opening = false; }
    }
    if (method === 'session/new') {
      if (this.session || this.opening) return unavailable();
      if (!only(params, ['cwd', 'mcpServers', '_meta']) || typeof params.cwd !== 'string'
        || !Array.isArray(params.mcpServers) || params.mcpServers.length) return invalid();
      const mode = record(params._meta) ? params._meta[handoffKey] : undefined;
      const repair = record(params._meta) ? params._meta[repairKey] : undefined;
      const directRepair = mode === 'direct' && repair === 'repair' && !!this.host.openDirectory;
      if (repair !== undefined && (repair !== 'repair' || mode !== 'isolated' && !directRepair || !this.repairs)) return invalid();
      if (mode !== undefined && (!this.handoffs || mode !== 'isolated' && !directRepair)) return invalid();
      this.opening = true;
      try {
        const { worker, project, authorizationRevision } = this.host.openDirectory
          ? await this.host.openDirectory(params.cwd, mode === 'isolated', !!repair)
          : { worker: repair ? 'repair' : await this.host.checkDirectory(params.cwd),
            project: mode === 'isolated' ? await this.host.isolatedProject!(params.cwd, !!repair) : undefined,
            authorizationRevision: undefined };
        if (mode === 'isolated' && !project || directRepair && (project || worker !== 'repair')) return unavailable();
        if (this.closed) return unavailable();
        this.session = { id: randomUUID(), cwd: params.cwd, worker, project, authorizationRevision };
        return result({ sessionId: this.session.id });
      } catch { return unavailable(); }
      finally { this.opening = false; }
    }
    if (method !== 'session/prompt') return error(id, -32601, 'Method not found');
    const session = this.session;
    if (this.opening || !session || params.sessionId !== session.id || session.pending || session.uncertain) return unavailable();
    if (!only(params, ['sessionId', 'prompt', '_meta']) || !Array.isArray(params.prompt) || !params.prompt.length
      || !params.prompt.every(block => record(block) && block.type === 'text' && typeof block.text === 'string')) return invalid();
    const message = params.prompt.map(block => block.text).join('\n');
    const acknowledge = record(params._meta) ? params._meta[handoffKey] : undefined;
    if (acknowledge !== session.acknowledge) return error(id, -32602, 'Check the latest handoff before sending; no task submitted');
    const key = randomUUID();
    const selection = record(params._meta) ? { route: params._meta['dfsc.dev/route'], effort: params._meta['dfsc.dev/effort'] } : {};
    let input: WorkerOperation;
    try {
      input = parseWorkerOperation(session.previous
        ? { protocol: workerProtocol, method: 'send', params: { key, taskId: session.previous.taskId,
          previousAttempt: session.resumeFrom ?? session.previous.attemptId, message, ...selection,
          authorizationRevision: session.authorizationRevision,
          ...(typeof acknowledge === 'string' && { acknowledge }) } }
        : { protocol: workerProtocol, method: 'dispatch', params: { key, worker: session.worker, ...selection, authorizationRevision: session.authorizationRevision,
          title: record(params._meta) ? params._meta['dfsc.dev/title'] : undefined, workspace: session.project
          ? { mode: 'isolated', project: session.project } : { mode: 'direct', cwd: session.cwd }, message } });
    } catch { return invalid(); }
    if (input.method !== 'dispatch' && input.method !== 'send') return invalid();
    // A transport retry must not turn into a new paid follow-up after previous advances.
    const fingerprint = createHash('sha256').update(JSON.stringify([session.id, id, message])).digest('hex');
    if (this.admitted.has(fingerprint) || this.admitted.size >= 4096)
      return error(id, -32000, 'Duplicate prompt or session limit; check task status; do not replay');
    this.admitted.add(fingerprint);
    const pending = session.pending = { id, controller: new AbortController() };
    try {
      const end = await this.host.run(input, pending.controller.signal, text => {
        if (this.closed || session.pending !== pending || pending.controller.signal.aborted || !text) return;
        this.notify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: session.id,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
      }, event => {
        if (this.closed || session.pending !== pending || pending.controller.signal.aborted) return;
        const update = event.status === 'in_progress'
          ? { sessionUpdate: 'tool_call', toolCallId: event.id,
          title: event.action === 'propose' ? 'Propose repair' : event.action === 'check' ? 'Check syntax' : event.action === 'search' ? 'Search file'
              : event.action === 'cases' ? 'Run cases' : event.action === 'read' ? 'Read file' : 'List directory',
            kind: event.action === 'propose' ? 'edit' : event.action === 'check' || event.action === 'cases' ? 'other' : event.action === 'search' ? 'search' : 'read',
            status: event.status }
          : { sessionUpdate: 'tool_call_update', toolCallId: event.id, status: event.status };
        this.notify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: session.id, update } });
      }, policy => {
        if (this.repairs && session.worker === 'repair' && !this.closed && session.pending === pending && !pending.controller.signal.aborted)
          this.notify({ jsonrpc: '2.0', method: '_dfsc/policy', params: { sessionId: session.id, policy } });
      });
      if (!end.taskId || !end.attemptId || session.previous && (end.taskId !== session.previous.taskId
        || end.attemptId === session.previous.attemptId)) throw new Error('worker:unconfirmed');
      session.previous = end;
      delete session.resumeFrom;
      delete session.acknowledge;
      return result({ stopReason: end.stopReason, ...((this.negotiated || end.checkpoint) && {
        _meta: { ...(this.negotiated && { [resumeKey]: { taskId: end.taskId, attemptId: end.attemptId } }),
          ...(end.checkpoint && { 'dfsc.dev/checkpoint': end.checkpoint }) },
      }) });
    } catch (reason) {
      if (reason instanceof Error && reason.message === 'worker:authorization-changed')
        return error(id, -32000, 'Worker authorization changed; no task submitted. Reopen the ACP session.');
      if (reason instanceof Error && /^not-submitted:worker:(scope|limit|isolation-unavailable)$/u.test(reason.message))
        return error(id, -32000, `${reason.message.slice(14)}; no task submitted`);
      if (input.method === 'send' && reason instanceof Error && reason.message === 'worker:resume-required')
        return error(id, -32000, this.negotiated ? 'Check task status and explicitly resume after handback; do not replay'
          : 'Original session unavailable; resume not negotiated. Check task status; do not replay');
      session.uncertain = true;
      return error(id, -32000, 'Turn outcome unconfirmed');
    } finally { session.pending = undefined; }
  }
}
