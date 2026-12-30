import { parseWorkerOperation, sessionChunkBytes, sessionWaitMs, workerBatchLimit, workerDispositions, workerProtocol, type WorkerOperation } from './worker-protocol';
import { workerInstructions } from '../src/worker-onboarding';

type Call = (operation: WorkerOperation, signal?: AbortSignal) => Promise<unknown>;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const id = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$' };
const message = { type: 'string', minLength: 1, maxLength: 32000 };
const ref = { taskId: id, attemptId: id };
const session = { type: 'string', description: 'Exact ID or stepcode-desktop://sessions/<id>' };
const digest = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const upload = { type: 'string', format: 'uuid', description: 'Fresh UUID v4 per attachment. Use the same key as send.' };
const selection = { route: { ...id, description: 'Authorized discover.routes ID or default. Switching starts fresh context.' },
  effort: { ...id, description: 'Choose a supported effort for this turn only. Omit for the provider default.' } };
const schema = (properties: object, required = Object.keys(properties)) =>
  ({ type: 'object', properties, required, additionalProperties: false });
const workspace = { oneOf: [
  schema({ mode: { const: 'direct' }, cwd: { type: 'string' } }),
  schema({ mode: { enum: ['direct', 'isolated'] }, project: id }),
  schema({ mode: { const: 'scratch' } }),
] };
const definitions = {
  session: ['Authorized native session only. Inspect (latest own previousKey on continuation); contextSize is approximate, not cost. For send-only continuation require an explicit boolean reviewRequired. Pass version to send/model. Stop on change, queued input or uncertainty. Send once. Only with results access, wait with key and returned cursor, then read result. Recent recovers own keys; absence is not proof of non-delivery. Stop only your active turn. Model changes persist. History requires separate permission. For upload pass key, upload, name, optional image mime, size, offset, base64 data. For artifact use key, artifact id and offset; verify SHA-256.',
    schema({ session, action: { enum: ['inspect', 'history', 'send', 'result', 'stop', 'model', 'recent', 'wait', 'upload', 'artifact'], type: 'string' },
      key: id, message, model: digest, effort: id, previousKey: id, version: digest, cursor: digest,
      reviewedKey: { ...id, description: 'Only when inspect.reviewRequired: after explicit new instructions, inspect the latest settled previousKey and acknowledge that same key on send/model. Never replay.' },
      timeoutMs: { type: 'integer', minimum: 0, maximum: sessionWaitMs },
      attachments: { type: 'array', minItems: 1, maxItems: 10, uniqueItems: true, items: upload },
      upload, name: { type: 'string', description: 'Filename only. Never pass paths.' },
      mime: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp'] },
      data: { type: 'string', maxLength: sessionChunkBytes * 4 / 3, description: `Base64 of exactly ${sessionChunkBytes} bytes except last chunk.` },
      size: { type: 'integer', minimum: 1 }, offset: { type: 'integer', minimum: 0 }, artifact: digest }, ['session', 'action'])],
  batch_status: ['Check up to 16 own tasks or native turns. Status only; no task starts, replies or review contents.',
    schema({ items: { type: 'array', minItems: 1, maxItems: workerBatchLimit, items: { oneOf: [schema({ taskId: id }), schema({ session, key: id })] } } })],
  create_project: ['Create a dedicated Git project with README.md. Pass a simple name, never a path. Repeating the same name returns the existing project.',
    schema({ name: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,47}$' } })],
  review_edit: ['Review the exact patch or ALL patches in status.review.patches. review.mode=direct writes to the original project. Approval covers the whole digest; writes are sequential, not atomic. Use policy.version and review.digest. Escalate uncertainty to the local user. Check edit.state for the actual write outcome.',
    schema({ ...ref, version: id, digest: { type: 'string', pattern: '^[a-f0-9]{64}$' }, decision: { enum: ['allow', 'deny', 'escalate'] },
      fileCount: { type: 'integer', minimum: 1, maximum: 8, description: 'Required for multi-file allow: exact number of patches reviewed.' } },
      ['taskId', 'attemptId', 'version', 'digest', 'decision'])],
  retention_challenge: ['Request a short-lived retention review. If local, wait for desktop approval.', schema(ref)],
  retention_response: ['Relay a signed human retention decision from a trusted independent approver.',
    schema({ ...ref, nonce: id, approve: { type: 'boolean' }, signature: { type: 'string', pattern: '^[a-zA-Z0-9_-]{86}$' } })],
  request_access: ['Request one directory in a discover.directoryRequest.modes mode. Omission means read only. For repair request isolated (main Git root, new checkout) or direct (original files) only with explicit user intent. Never switch modes automatically. Wait for local approval, discover again and use worker repair. Each patch requires local review.',
    schema({ key: id, cwd: { type: 'string', maxLength: 512 }, reason: { type: 'string', minLength: 1, maxLength: 300 },
      mode: { type: 'string', enum: ['read', 'isolated', 'direct'] } }, ['key', 'cwd', 'reason'])],
  discover: ['List authorized projects, workers and retained tasks. direct=false forbids original workspace. For repair require directRepairs=true for original files, repairs=true for isolated. Only isolation=candidate can attempt Git isolation when reported. Never silently switch isolated to direct. Pass nextInstance as afterInstance for more. Check status before send.',
    schema({ afterInstance: id, view: { type: 'string', const: 'brief', description: 'Skip profiles, retained instances, requests and proposals.' } }, [])],
  propose: ['Submit a read-only worker profile for local review. Approval does not grant new tools or projects.',
    schema({ key: id, name: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,47}$' },
      instructions: { type: 'string', minLength: 1, maxLength: 1500 } })],
  dispatch: ['Start one task. Reuse the key only for an identical retry.',
    schema({ key: id, message, workspace, worker: id, ...selection,
      title: { type: 'string', minLength: 1, maxLength: 80, description: 'Short public sidebar title. No secrets, private text or paths.' },
      profileRevision: { type: 'string', pattern: '^[a-f0-9]{64}$',
      description: 'Optional revision from discover.profiles. Reject dispatch if the profile changed.' } }, ['key', 'message', 'workspace'])],
  status: ['Check execution, budget.remainingRequests, limit, current policy, pending review and acceptance. Inspect review.patch before dfsc_review_edit.', schema({ taskId: id })],
  handoff: ['When status reports handoffRequired, read the approved summary and changes before replanning. No model call.', schema(ref)],
  wait: ['Read updates from an attempt, starting at cursor zero.', schema({ ...ref, cursor: { type: 'integer', minimum: 0 } })],
  result: ['Read one result. Check checkpoint and evidence.limit. When truncated with replay, use wait from cursor 0 through replay.end; join string chunks only and verify UTF-8 bytes and SHA-256. Never assume missing text is complete.', schema(ref, ['taskId'])],
  send: ['Continue a task. For a native handoff use resumeFrom as previousAttempt and include acknowledge from dfsc_handoff. Use intent=rework only to request corrections.',
    schema({ key: id, taskId: id, previousAttempt: id, message, ...selection, intent: { const: 'rework' },
      acknowledge: { type: 'string', pattern: '^[a-f0-9]{64}$' } }, ['key', 'taskId', 'previousAttempt', 'message'])],
  cancel: ['Request cancellation of this exact attempt.', schema(ref)],
  accept: ['After review, accept the final turn. Omit disposition for the connection policy, archive to keep history, retain to request reuse, or recycle to move disposable history to trash if discover.cleanup.caller is true. Never deletes project files.',
    schema({ ...ref, acceptPartial: { const: true, description: 'Required only to explicitly accept a partial checkpoint after review. Otherwise use send to continue or dispose to close.' },
      disposition: { enum: ['archive', 'retain', 'recycle'] } }, ['taskId', 'attemptId'])],
  dispose: ['Release a finished runtime or request retention/recycling. Never deletes project files.',
    schema({ ...ref, action: { enum: workerDispositions } })],
} satisfies Record<Exclude<WorkerOperation['method'], 'resume_check' | 'probe'>, [string, object]>;

export function workerError(reason: unknown) {
  return reason instanceof Error && /^worker:[a-z-]+$/u.test(reason.message) ? reason.message : 'worker:unconfirmed';
}

export class WorkerMcp {
  private phase: 'new' | 'initializing' | 'ready' | 'closed' = 'new';
  constructor(private call: Call) {}
  private readonly lifetime = new AbortController();
  private readonly waits = new Map<unknown, AbortController>();
  close() { this.phase = 'closed'; this.lifetime.abort(); }

  async receive(packet: unknown) {
    const error = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
    if (!record(packet) || packet.jsonrpc !== '2.0' || typeof packet.method !== 'string')
      return error(null, -32600, 'Invalid request');
    const { id, method, params } = packet;
    if (id === undefined) {
      if (method === 'notifications/initialized' && this.phase === 'initializing') this.phase = 'ready';
      if (method === 'notifications/cancelled' && record(params)) this.waits.get(params.requestId)?.abort();
      return;
    }
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return error(null, -32600, 'Invalid request');
    const result = (value: object) => ({ jsonrpc: '2.0', id, result: value });
    const invalid = () => error(id, -32602, 'Invalid parameters');
    if (this.waits.has(id)) return invalid();
    if (method === 'ping') return result({});
    if (method === 'initialize') {
      if (this.phase !== 'new' || !record(params) || typeof params.protocolVersion !== 'string') return invalid();
      this.phase = 'initializing';
      return result({ protocolVersion: '2025-11-25', capabilities: { tools: {} }, instructions: workerInstructions,
        serverInfo: { name: 'dfsc-workers', version: '1.0.0' } });
    }
    if (this.phase !== 'ready') return error(id, -32000, 'Not initialized');
    if (method === 'tools/list') {
      try {
        const catalog = await this.call({ method: 'discover', view: 'brief' });
        if (!record(catalog) || !Array.isArray(catalog.workers)) throw new Error();
        const available = catalog.workers.length > 0;
        return result({ tools: Object.entries(definitions)
          .filter(([name]) => name === 'session' ? record(catalog.existing)
            : name === 'batch_status' ? !!catalog.batchStatus && (available || record(catalog.existing) && catalog.existing.results === true)
            : name === 'request_access' ? catalog.onDemand === true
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
    const wait = op.method === 'wait' || op.method === 'session' && op.action === 'wait' ? new AbortController() : undefined;
    if (wait) this.waits.set(id, wait);
    try {
      const response = await this.call(op, wait ? AbortSignal.any([wait.signal, this.lifetime.signal])
        : name.startsWith('retention_') || name === 'review_edit' || name === 'create_project'
        || name === 'session' ? this.lifetime.signal : undefined);
      if (wait?.signal.aborted) return;
      return result({ content: [{ type: 'text', text: JSON.stringify(response) }] });
    } catch (reason) {
      if (wait?.signal.aborted) return;
      return result({ isError: true, content: [{ type: 'text', text: workerError(reason) }] });
    } finally { if (wait) this.waits.delete(id); }
  }
}
