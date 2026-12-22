import { parseWorkerOperation, workerDispositions, workerProtocol, type WorkerOperation } from './worker-protocol';

type Call = (operation: WorkerOperation, signal?: AbortSignal) => Promise<unknown>;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const id = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$' };
const message = { type: 'string', minLength: 1, maxLength: 32000 };
const ref = { taskId: id, attemptId: id };
const schema = (properties: object, required = Object.keys(properties)) =>
  ({ type: 'object', properties, required, additionalProperties: false });
const workspace = { oneOf: [
  schema({ mode: { const: 'direct' }, cwd: { type: 'string' } }),
  schema({ mode: { enum: ['direct', 'isolated'] }, project: id }),
  schema({ mode: { const: 'scratch' } }),
] };
const definitions = {
  create_project: ['Create a dedicated Git project with README.md. Pass a simple name, never a path. Repeating the same name returns the existing project.',
    schema({ name: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,47}$' } })],
  review_edit: ['Review the exact isolated patch returned by status.review. Use policy.version and review.digest. Escalate uncertainty to the local user. Check edit.state for the actual write outcome.',
    schema({ ...ref, version: id, digest: { type: 'string', pattern: '^[a-f0-9]{64}$' }, decision: { enum: ['allow', 'deny', 'escalate'] } })],
  retention_challenge: ['Request a short-lived retention review. If local, wait for desktop approval.', schema(ref)],
  retention_response: ['Relay a signed human retention decision from a trusted independent approver.',
    schema({ ...ref, nonce: id, approve: { type: 'boolean' }, signature: { type: 'string', pattern: '^[a-zA-Z0-9_-]{86}$' } })],
  request_access: ['Request local review of one read-only directory. This does not grant access.',
    schema({ key: id, cwd: { type: 'string', maxLength: 512 }, reason: { type: 'string', minLength: 1, maxLength: 300 } })],
  discover: ['List authorized projects, workers and retained task references. Pass nextInstance as afterInstance for more. Check status before send.',
    schema({ afterInstance: id }, [])],
  propose: ['Submit a read-only worker profile for local review. Approval does not grant new tools or projects.',
    schema({ key: id, name: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,47}$' },
      instructions: { type: 'string', minLength: 1, maxLength: 1500 } })],
  dispatch: ['Start one task. Reuse the key only for an identical retry.',
    schema({ key: id, message, workspace, worker: id, profileRevision: { type: 'string', pattern: '^[a-f0-9]{64}$',
      description: 'Optional revision from discover.profiles. Reject dispatch if the profile changed.' } }, ['key', 'message', 'workspace'])],
  status: ['Check execution, current policy, pending review and acceptance. Inspect review.patch before dfsc_review_edit.', schema({ taskId: id })],
  handoff: ['When status reports handoffRequired, read the approved summary and changes before replanning. No model call.', schema(ref)],
  wait: ['Read updates from an attempt, starting at cursor zero.', schema({ ...ref, cursor: { type: 'integer', minimum: 0 } })],
  result: ['Read a specific result or the latest attempt.', schema(ref, ['taskId'])],
  send: ['Continue a task. For a native handoff use resumeFrom as previousAttempt and include acknowledge from dfsc_handoff. Use intent=rework only to request corrections.',
    schema({ key: id, taskId: id, previousAttempt: id, message, intent: { const: 'rework' },
      acknowledge: { type: 'string', pattern: '^[a-f0-9]{64}$' } }, ['key', 'taskId', 'previousAttempt', 'message'])],
  cancel: ['Request cancellation of this exact attempt.', schema(ref)],
  accept: ['After review, accept the final turn. Omit disposition for the connection policy, archive to keep history, retain to request reuse, or recycle to move disposable history to trash if discover.cleanup.caller is true. Never deletes project files.',
    schema({ ...ref, disposition: { enum: ['archive', 'retain', 'recycle'] } }, ['taskId', 'attemptId'])],
  dispose: ['Release a finished runtime or request retention/recycling. Never deletes project files.',
    schema({ ...ref, action: { enum: workerDispositions } })],
} satisfies Record<Exclude<WorkerOperation['method'], 'resume_check'>, [string, object]>;

export function workerError(reason: unknown) {
  return reason instanceof Error && /^worker:[a-z-]+$/u.test(reason.message) ? reason.message : 'worker:unconfirmed';
}

export class WorkerMcp {
  private phase: 'new' | 'initializing' | 'ready' | 'closed' = 'new';
  constructor(private call: Call) {}
  private readonly lifetime = new AbortController();
  close() { this.phase = 'closed'; this.lifetime.abort(); }

  async receive(packet: unknown) {
    const error = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
    if (!record(packet) || packet.jsonrpc !== '2.0' || typeof packet.method !== 'string')
      return error(null, -32600, 'Invalid request');
    const { id, method, params } = packet;
    if (id === undefined) {
      if (method === 'notifications/initialized' && this.phase === 'initializing') this.phase = 'ready';
      return;
    }
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return error(null, -32600, 'Invalid request');
    const result = (value: object) => ({ jsonrpc: '2.0', id, result: value });
    const invalid = () => error(id, -32602, 'Invalid parameters');
    if (method === 'ping') return result({});
    if (method === 'initialize') {
      if (this.phase !== 'new' || !record(params) || typeof params.protocolVersion !== 'string') return invalid();
      this.phase = 'initializing';
      return result({ protocolVersion: '2025-11-25', capabilities: { tools: {} },
        serverInfo: { name: 'dfsc-workers', version: '1.0.0' } });
    }
    if (this.phase !== 'ready') return error(id, -32000, 'Not initialized');
    if (method === 'tools/list') {
      try {
        const catalog = await this.call({ method: 'discover' });
        if (!record(catalog) || !Array.isArray(catalog.workers)) throw new Error();
        const available = catalog.workers.length > 0;
        return result({ tools: Object.entries(definitions)
          .filter(([name]) => name === 'request_access' ? catalog.onDemand === true
            : name === 'create_project' ? catalog.createProjects === true
            : name === 'review_edit' ? available && catalog.repairReview === 1
            : name.startsWith('retention_') ? catalog.retentionApproval === 1
            : name === 'handoff' ? available && catalog.nativeHandoff === 1 : available || name === 'discover')
          .map(([name, [description, inputSchema]]) => ({ name: `dfsc_${name}`, description, inputSchema })) });
      } catch { return error(id, -32000, 'Connection unavailable'); }
    }
    if (method !== 'tools/call') return error(id, -32601, 'Method not found');
    if (!record(params) || typeof params.name !== 'string' || !params.name.startsWith('dfsc_')) return invalid();
    const name = params.name.slice(5);
    if (!Object.hasOwn(definitions, name)) return invalid();
    let op: WorkerOperation;
    try { op = parseWorkerOperation({ protocol: workerProtocol, method: name, params: params.arguments ?? {} }); }
    catch { return invalid(); }
    try {
      const response = await this.call(op, name.startsWith('retention_') || name === 'review_edit' || name === 'create_project' ? this.lifetime.signal : undefined);
      return result({ content: [{ type: 'text', text: JSON.stringify(response) }] });
    } catch (reason) { return result({ isError: true, content: [{ type: 'text', text: workerError(reason) }] }); }
  }
}
