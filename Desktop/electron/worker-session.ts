import { randomUUID } from 'node:crypto';
import { readdir, realpath, rmdir, unlink } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Content, Message, Model, RuntimeEvent, SessionSignature } from '../src/contracts';
import type { SessionGrant } from '../src/worker-management';
import type { SessionRuntime } from './session-runtimes';
import { sessionChunkBytes, sessionWaitMs, type SessionOperation } from './worker-protocol';
import type { WorkerProject } from './worker-projects';
import { assertDirectory, ConnectorJsonStore } from './external-connector-gateway';
import { modelThinkingLevels } from './model-selection';
import { RpcCommandError } from './runtime';
import { isUserMessage } from '../src/user-message';
import { startupBlocked } from '../src/runtime-startup';
import { AttachmentUploads } from './ssh-attachments';
import { fileReferenceMessage } from './attachment-utils';
import { activityFor, addUsage, contentDigest, outputDigest, prose, sessionArtifacts, sessionHash as hash, toolOutcome,
  type SessionArtifact, type SessionEvidence, type ToolActivity } from './worker-session-output';

export interface SessionAuthority {
  caller: string; revision: string; signature: SessionSignature; projects: WorkerProject[];
  grant: SessionGrant; signal?: AbortSignal; current(): boolean; authorized?(): boolean;
}
interface Bridge {
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
  target(id: string): string | undefined;
  open(id: string, cwd: string, valid: () => boolean): Promise<SessionRuntime>;
  eligible(worker: SessionRuntime): boolean;
  idle(worker: SessionRuntime, reserved: boolean): boolean;
  contextTokens?(worker: SessionRuntime): number | undefined;
  release(worker: SessionRuntime): void;
  submit(worker: SessionRuntime, text: string, original: string, valid: () => boolean, dispatched: () => void, images: Content[]): Promise<unknown>;
  language?(): 'zh' | 'en';
  stop(worker: SessionRuntime): Promise<unknown>;
  models(worker: SessionRuntime): Model[];
  select(worker: SessionRuntime, model: Model, effort: string | undefined, guard: () => void): Promise<void>;
}
type Receipt = {
  id: string; session: string; revision: string; project?: string; nonce: string; digest: string; signature: SessionSignature;
  phase: 'unknown' | 'running' | 'intervened' | 'completed' | 'stopped' | 'failed';
  timestamp?: number; entry?: string; output?: string;
  request?: string; evidence?: SessionEvidence; artifacts?: SessionArtifact[];
  visible?: { length: number; digest: string; files: string[] };
};
type Live = {
  receipt: Receipt; worker: SessionRuntime; rpc: SessionRuntime['rpc']; started?: boolean; answer?: string;
  began: number; evidence: SessionEvidence; tools: Map<string, ToolActivity>; latest?: { category: ToolActivity; status: ReturnType<typeof toolOutcome> };
  collect: boolean; release?: () => void; recovering?: boolean; authorized: () => boolean;
};
const modelKey = (model: Model) => hash(model.provider, model.id);
function contextSize(tokens?: number) {
  if (tokens === undefined || !Number.isSafeInteger(tokens) || tokens < 0) return 'unknown';
  return tokens < 16_000 ? 'under-16k' : tokens < 64_000 ? '16k-64k' : tokens < 128_000 ? '64k-128k' : '128k-plus';
}
function supportsImages(worker: SessionRuntime) {
  const model = worker.state?.model;
  if (!model) return false;
  const selected = worker.models?.find(m => m.provider === model.provider && m.id === model.id);
  return (model.input ?? selected?.input)?.includes('image') === true;
}
const prefix = (r: Receipt) => `[DFSC external ${r.id}:${r.nonce} ${JSON.stringify(r.signature.name)}]\n`;
function clean(m: Message): Message {
  if (!Object.hasOwn(m, 'desktopSender')) return m;
  const { desktopSender: _, ...rest } = m;
  return rest;
}
function signed(m: Message, r: Receipt): Message {
  // Only the runtime needs the generated staging paths. Project the original
  // prompt for copy, quote, edit and history; never infer uploads from prose.
  const text = prose(m).slice(prefix(r).length).slice(0, r.visible?.length);
  const images = Array.isArray(m.content) ? m.content.filter(b => b.type === 'image') : [];
  return { ...clean(m), content: images.length ? [{ type: 'text', text }, ...images] : text,
    desktopInput: undefined, desktopSender: r.visible ? { ...r.signature, temporaryFiles: r.visible.files } : r.signature };
}
function fail(code: string): never { throw new Error(`worker:${code}`); }

function matches(m: Message, r: Receipt) {
  return !!m.desktopSender && (!r.entry || r.entry === m.entryId) && r.timestamp === m.timestamp
    && contentDigest(prose(m), m.content) === (r.visible?.digest ?? r.digest);
}
function completedTurn(messages: Message[], r: Receipt) {
  const start = messages.findIndex(m => matches(m, r));
  if (start < 0 || !r.output) return;
  for (let i = start + 1; i < messages.length; i++) {
    const m = messages[i];
    if (isUserMessage(m) || m.role === 'user') return;
    if (m.role === 'assistant' && outputDigest(m) === r.output) return messages.slice(start + 1, i + 1);
  }
}

// A receipt is reserved before RPC submission. Never store the conversation or a second copy of the reply.
export class WorkerSessions {
  private active = new WeakMap<SessionRuntime, Live>();
  private live = new Map<string, Live>();
  private epochs = new WeakMap<SessionRuntime, { rpc: SessionRuntime['rpc']; value: string }>();
  private uploads: AttachmentUploads;
  private pending = new Set<string>();
  private preparingInput = new WeakMap<SessionRuntime, { issued: boolean; withdrawn: boolean; done: Promise<void> }>();
  private opening = new Map<string, Promise<SessionRuntime>>();
  private writes = new Map<string, { store: ConnectorJsonStore; last: Promise<void> }>();
  constructor(private root: string, private bridge: Bridge) {
    this.uploads = new AttachmentUploads(join(root, 'staging'), sessionChunkBytes, 64 * 1024 * 1024);
  }

  // Only after acquiring the profile lock, before admitting any new uploads.
  async recoverStaging() {
    const root = join(this.root, 'staging');
    if (await realpath(root).catch(() => undefined) !== root) return;
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(entry.name)) continue;
      const folder = join(root, entry.name);
      try {
        if (await realpath(folder) !== folder) continue;
        const files = await readdir(folder, { withFileTypes: true });
        if (files.length > 1 || files.some(file => !file.isFile())) continue;
        if (files.length) await unlink(join(folder, files[0].name));
        await rmdir(folder);
      } catch { /* A locked file can be retried on the next launch. */ }
    }
  }

  // UI refreshes and streaming deltas are not interventions. A new transport, a new
  // input or an explicit stop must invalidate plans even if the runtime is idle again.
  private version(worker: SessionRuntime, auth: SessionAuthority, project: string, includeModel = true) {
    let epoch = this.epochs.get(worker);
    if (!epoch || epoch.rpc !== worker.rpc) {
      epoch = { rpc: worker.rpc, value: randomUUID() };
      this.epochs.set(worker, epoch);
    }
    const last = worker.messages.at(-1);
    const model = worker.state?.model;
    return hash(epoch.value, auth.caller, auth.revision, project, worker.state?.sessionId, worker.stopRevision,
      worker.messages.length, worker.leafId, last?.entryId, last?.timestamp, last?.role, worker.permissionPreset,
      ...(includeModel ? [model?.provider, model?.id, worker.state?.thinkingLevel] : []));
  }

  private async recent(auth: SessionAuthority, session: string, project: string, add?: string) {
    const store = new ConnectorJsonStore(this.root, `recent/${hash(auth.caller, session, project)}.json`);
    const entry = await store.load() as { sealed: string } | undefined;
    const index: { revision: string; keys: string[] } | undefined = entry
      ? JSON.parse(this.bridge.decrypt(Buffer.from(entry.sealed, 'base64'))) : undefined;
    const keys = index?.revision === auth.revision ? index.keys : [];
    if (!add) return keys;
    const value = { revision: auth.revision, keys: [add, ...keys.filter(k => k !== add)].slice(0, 8) };
    await store.save({ sealed: this.bridge.encrypt(JSON.stringify(value)).toString('base64') });
    return value.keys;
  }

  private store(id: string) {
    return this.writes.get(id)?.store ?? new ConnectorJsonStore(this.root, `${id}.json`);
  }
  private async read(id: string) {
    const value = await this.store(id).load() as { sealed: string } | undefined;
    if (value === undefined) return;
    const r: Receipt = JSON.parse(this.bridge.decrypt(Buffer.from(value.sealed, 'base64')));
    if (r.id !== id) fail('unconfirmed');
    return r;
  }
  private async save(r: Receipt) {
    const store = this.store(r.id);
    const last = store.save({ sealed: this.bridge.encrypt(JSON.stringify(r)).toString('base64') });
    this.writes.set(r.id, { store, last });
    try { await last; }
    finally { if (this.writes.get(r.id)?.last === last) this.writes.delete(r.id); }
  }
  private record(r: Receipt) {
    void this.save(r).catch(() => { r.phase = 'unknown'; });
  }

  sidebarSender(worker: SessionRuntime) {
    // Only signed input identifies a caller. Background work alone is not a live external turn.
    for (let i = worker.messages.length - 1; i >= 0; i--) {
      const message = worker.messages[i];
      if (!isUserMessage(message)) continue;
      if (!message.desktopSender) return;
      const { name, preset, avatar } = message.desktopSender;
      const active = this.active.get(worker);
      const live = active?.rpc === worker.rpc && active.receipt.phase === 'running'
        && active.receipt.session === worker.state?.sessionId && active.receipt.timestamp === message.timestamp;
      return { name, preset, avatar, live };
    }
  }

  async decorate(session: string, messages: Message[]) {
    const result = messages.map(clean);
    const seen = new Set<string>();
    for (const [index, m] of result.entries()) {
      if (m.role !== 'user' || !m.entryId || m.desktopImported) continue;
      const text = prose(m), id = /^\[DFSC external ([a-f0-9]{64}):/.exec(text)?.[1];
      if (!id || seen.has(id)) continue;
      const r = await this.read(id).catch(() => undefined);
      if (!r || r.session !== session || !r.timestamp || m.timestamp !== r.timestamp || r.entry && r.entry !== m.entryId
        || !text.startsWith(prefix(r)) || contentDigest(text.slice(prefix(r).length), m.content) !== r.digest) continue;
      seen.add(id);
      if (!r.entry && r.phase !== 'running') { r.entry = m.entryId; this.record(r); }
      result[index] = signed(m, r);
    }
    return result;
  }

  retains(worker: SessionRuntime) { return this.active.has(worker); }
  preparing(worker: SessionRuntime) { return this.preparingInput.has(worker); }
  yieldToLocalInput(worker: SessionRuntime) {
    const pending = this.preparingInput.get(worker);
    if (!pending || pending.issued) return;
    pending.withdrawn = true;
    return pending.done;
  }
  awaitingInput(worker: SessionRuntime) {
    const live = this.active.get(worker);
    return !!live && live.rpc === worker.rpc && live.receipt.session === worker.state?.sessionId && !live.receipt.timestamp;
  }
  locallyStopped(worker: SessionRuntime) {
    // Called only after abort and clear_queue both acknowledged on this transport.
    // Release the native composer without declaring that an uncertain send never ran.
    const live = this.active.get(worker);
    if (live && this.awaitingInput(worker) && !worker.busy && !worker.runActive) this.finish(live, 'unknown');
  }
  // Only the desktop can answer. Pin the hook run before agent_start and require
  // signed input from that exact submission again at approval and commit.
  approvalOwner(worker: SessionRuntime, submitting = false) {
    const live = this.active.get(worker);
    if (live && live.rpc === worker.rpc && live.receipt.session === worker.state?.sessionId
      && (submitting || live.receipt.phase === 'running' && !worker.interrupted)
      && !worker.stopping && !worker.remoteAttached && !worker.cronGated && live.authorized()) return live.receipt.nonce;
  }
  dispose(worker: SessionRuntime) {
    this.epochs.delete(worker);
    const live = this.active.get(worker);
    if (live) this.finish(live, 'unknown');
  }
  private finish(live: Live, phase: Receipt['phase']) {
    const { receipt: r, worker } = live;
    if (this.active.get(worker) !== live) return;
    this.active.delete(worker);
    this.live.delete(r.id);
    live.release?.();
    r.phase = phase;
    if (phase === 'completed' || phase === 'failed' || phase === 'stopped') {
      live.evidence.durationMs = Math.max(0, Date.now() - live.began);
      if (phase === 'failed') live.evidence.failure ??= 'no-final-output';
      r.evidence = live.evidence;
    }
    if (phase === 'completed') {
      r.output = live.answer;
      if (live.collect) {
        const turn = completedTurn(worker.messages, r);
        if (turn) r.artifacts = sessionArtifacts(worker.cwd, r.id, turn).map(a => a.descriptor);
      }
    }
    this.record(r);
  }

  event(worker: SessionRuntime, event: RuntimeEvent) {
    const m: Message | undefined = event.message;
    if (m && Object.hasOwn(m, 'desktopSender')) event = { ...event, message: clean(m) };
    if (event.type === 'agent_start' || event.type === 'desktop_exit' || event.type === 'message_start' && m && isUserMessage(m))
      this.epochs.delete(worker);
    const live = this.active.get(worker);
    if (!live) return event;
    const r = live.receipt;
    const finish = (phase: Receipt['phase']) => this.finish(live, phase);
    if (live.rpc !== worker.rpc || worker.state?.sessionId !== r.session || event.type === 'desktop_exit') finish('unknown');
    else if (event.type === 'agent_start') {
      if (live.started && !event.desktopRecoveryContinuation) finish('intervened');
      else { live.started = true; live.recovering = false; }
    } else if (m && (m.role === 'user' || isUserMessage(m)) && ['message_start', 'message_update', 'message_end'].includes(event.type)) {
      const text = prose(m);
      if (m.role !== 'user' || !live.started || !m.timestamp || !text.startsWith(prefix(r))
        || contentDigest(text.slice(prefix(r).length), m.content) !== r.digest
        || r.timestamp && (r.timestamp !== m.timestamp || event.type === 'message_start')
        || r.entry && m.entryId && m.entryId !== r.entry) finish('intervened');
      else {
        r.timestamp = m.timestamp;
        r.entry ??= m.entryId;
        r.phase = 'running';
        this.record(r);
        return { ...event, message: signed(m, r) };
      }
    } else if (r.timestamp && event.type === 'tool_execution_start' && typeof event.toolCallId === 'string') {
      if (!live.tools.has(event.toolCallId)) {
        live.tools.set(event.toolCallId, activityFor(event.toolName));
        live.evidence.tools.started++;
      }
    } else if (r.timestamp && event.type === 'tool_execution_end') {
      const category = live.tools.get(event.toolCallId);
      if (category && live.tools.delete(event.toolCallId)) {
        const status = toolOutcome(category, event);
        live.latest = { category, status };
        const categories = live.evidence.byCategory ??= {};
        const counts = categories[category] ??= { completed: 0, failed: 0 };
        for (const row of [live.evidence.tools, counts]) row[status] = (row[status] ?? 0) + 1;
      }
    } else if (event.type === 'message_end' && m?.role === 'assistant' && r.timestamp) {
      addUsage(live.evidence, m);
      live.answer = outputDigest(m);
      if (live.answer) delete live.evidence.failure;
      else live.evidence.failure = m.incomplete ? 'incomplete' : m.stopReason === 'length' ? 'length'
        : m.stopReason === 'error' ? 'error' : 'no-final-output';
    } else if (event.type === 'agent_end' && event.desktopRecoveryPending) {
      live.recovering = true;
    } else if (event.type === 'agent_end' && !event.desktopRecoveryPending || event.desktopRecoverySettled) {
      if (worker.stopping || worker.interrupted) finish('stopped');
      else if (!r.timestamp || event.desktopReviewPending) finish('unknown');
      else if (!live.answer || worker.failed) finish('failed');
      else finish('completed');
    }
    return event;
  }

  private progress(r: Receipt) {
    const live = this.live.get(r.id), worker = live?.worker;
    // Admission may be temporarily closed during unrelated navigation. Only the
    // bound transport and session (or disposal) determine whether this run is live.
    if (!live || !worker || live.rpc !== worker.rpc || live.receipt.session !== worker.state?.sessionId) {
      const phase = r.phase === 'running' ? 'unknown' : r.phase;
      return { phase, cursor: hash(r.id, phase), ...(r.evidence && { evidence: r.evidence }) };
    }
    // An RPC timeout is not cancellation. Preserve the receipt and staged bytes
    // until an actual input, terminal event or transport retirement resolves it.
    if (!live.receipt.timestamp && Date.now() - live.began >= 30_000)
      return { phase: 'unknown', cursor: hash(r.id, 'unknown') };
    const request = worker.pendingUI.values().next().value;
    const waiting = request && { owner: 'user', reason: request.projectTrust ? 'project-trust'
      : request.method === 'confirm' ? 'confirmation' : 'input' };
    const category = live.tools.values().next().value;
    const activity = waiting ? 'waiting' : worker.stopping ? 'stopping' : live.recovering ? 'recovering'
      : !live.receipt.timestamp ? 'starting' : category ? 'tool' : 'model';
    const state = { phase: live.receipt.timestamp ? 'running' : 'submitted', activity, approvalPending: !!waiting,
      ...(waiting && { waiting }), ...(category && { tool: { category, status: 'in_progress' } }),
      ...(live.latest && { lastTool: live.latest }), tools: { ...live.evidence.tools }, queued: !!(worker.queued || worker.state?.pendingMessageCount) };
    return { ...state, cursor: hash(r.id, state), elapsedMs: Math.max(0, Date.now() - live.began) };
  }

  private async wait(saved: Receipt, op: Extract<SessionOperation, { action: 'wait' }>, auth: SessionAuthority) {
    const end = performance.now() + (op.timeoutMs ?? sessionWaitMs);
    const live = this.live.get(saved.id);
    let progress = this.progress(saved);
    // pendingUI can change outside the event hook. Check only while a caller is waiting;
    // never hold a write reservation, renew a lease, or abort a turn on disconnect.
    while (live && op.cursor === progress.cursor && performance.now() < end && this.live.get(saved.id) === live) {
      await delay(Math.min(200, end - performance.now()), undefined, { signal: auth.signal }).catch(() => fail('revoked'));
      if (!auth.current()) fail('revoked');
      progress = this.progress(live.receipt);
    }
    // Completion can also land between loading a running receipt and entering wait().
    if (live ? this.live.get(saved.id) !== live : saved.phase === 'running')
      progress = this.progress(await this.read(saved.id) ?? saved);
    return progress;
  }

  async handle(op: SessionOperation, auth: SessionAuthority) {
    const { session, action } = op, { grant } = auth;
    if (grant.sessions.length && !grant.sessions.includes(session)
      || action === 'history' && !grant.history || ['result', 'wait', 'recent', 'artifact'].includes(action) && !grant.results
      || (action === 'send' || action === 'upload') && !grant.send
      || (action === 'upload' || action === 'artifact' || op.action === 'send' && op.attachments) && !grant.attachments
      || (action === 'model' || action === 'stop') && !grant.control) fail('scope');
    const cwd = this.bridge.target(session);
    const project = auth.projects.find(p => p.directory.path === cwd && grant.projects.includes(p.id));
    if (!project || !cwd || !auth.current()) fail('scope');
    const valid = () => auth.current() && this.bridge.target(session) === cwd;
    await assertDirectory(project.directory);
    if (!valid()) fail('revoked');
    // A trusted workspace can be re-created at the same path without rotating
    // the pairing. Never carry a plan, upload or old receipt to its replacement.
    const binding = hash(project.id, project.directory.path, project.directory.dev, project.directory.ino);
    const ref = (key: string) => hash(auth.caller, session, key);
    const id = 'key' in op ? ref(op.key) : '';
    const load = async (key: string) => {
      const saved = await this.read(key);
      if (!valid()) fail('revoked');
      if (saved && (saved.revision !== auth.revision || saved.session !== session || saved.project && saved.project !== binding)) fail('stale');
      return saved;
    };
    if (action === 'recent') {
      const keys = await this.recent(auth, session, binding);
      const items = await Promise.all(keys.map(async key => {
        const r = await load(ref(key));
        return { key, phase: r ? this.progress(r).phase : 'unknown' };
      }));
      if (!valid()) fail('revoked');
      return { session, items };
    }
    const scope = hash(id, auth.revision, binding);
    // A duplicate send is not a status query, even when the session is cold.
    if (op.action === 'send' && !grant.results && await load(id)) fail('key-conflict');
    if (op.action === 'upload') {
      if (this.pending.has(id) || await load(id)) fail('key-conflict');
      const offset = await this.uploads.write(scope, undefined, op).catch(() => fail('attachment-unavailable'));
      if (!valid() || this.pending.has(id)) {
        this.uploads.cancel(scope, undefined, op.upload);
        fail('stale');
      }
      return { upload: op.upload, offset, complete: offset === op.size };
    }
    if (op.action === 'wait') {
      const saved = await load(id);
      if (!saved) fail(this.pending.has(id) ? 'busy' : 'stale');
      const update = await this.wait(saved, op, auth);
      await assertDirectory(project.directory);
      if (!valid()) fail('revoked');
      return update;
    }
    // Only the completed reply or an artifact needs the signed transcript.
    // Looking up a failed, pending or intervened receipt must not wake a cold session.
    const reading = op.action === 'result' || op.action === 'artifact';
    const receipt = reading ? await load(id) : undefined;
    if (reading && (!receipt?.output || receipt.phase !== 'completed')) {
      if (!receipt || op.action === 'artifact') fail(this.pending.has(id) ? 'busy' : 'stale');
      const progress = this.progress(receipt);
      if (this.live.has(id)) return progress;
      return { phase: progress.phase, ...(receipt.evidence && { evidence: receipt.evidence }) };
    }
    // Share only the cold-open operation for concurrent reads. Each caller
    // still validates its own authorization and directory after the await.
    const openKey = hash(auth.caller, auth.revision, session, binding);
    const share = reading || op.action === 'inspect' || op.action === 'history';
    const opening = (share ? this.opening.get(openKey) : undefined) ?? this.bridge.open(session, cwd, valid);
    if (share) this.opening.set(openKey, opening);
    let worker: SessionRuntime;
    try { worker = await opening; }
    finally { if (this.opening.get(openKey) === opening) this.opening.delete(openKey); }
    const rpc = worker.rpc;
    const current = () => valid() && worker.rpc === rpc && worker.state?.sessionId === session
      && worker.cwd === cwd && this.bridge.eligible(worker);
    await assertDirectory(project.directory);
    if (!current()) fail('revoked');
    const continuation = async (requested?: string) => {
      // Sending without permission to read replies still respects a local turn.
      const latest = grant.send ? (await this.recent(auth, session, binding))[0] : undefined;
      const previous = requested ?? latest;
      const prior = previous && grant.send ? await load(ref(previous)) : undefined;
      if (!current()) fail('revoked');
      const version = this.version(worker, auth, binding);
      if (!previous) return { version, base: version };
      let last: Message | undefined;
      for (let i = worker.messages.length - 1; i >= 0; i--) {
        if (isUserMessage(worker.messages[i])) { last = worker.messages[i]; break; }
      }
      const changedSince = !prior || prior.phase === 'intervened' || !last || !matches(last, prior);
      const previousPhase = prior && this.progress(prior).phase;
      const blocked = grant.send && (latest !== previous
        || !previousPhase || !['completed', 'stopped', 'failed', 'intervened'].includes(previousPhase));
      const reviewRequired = !blocked && !!previousPhase && (changedSince || previousPhase !== 'completed');
      // A refreshed version alone is not acknowledgement of a human turn.
      // Bind the review to an explicit inspection of this caller's own key.
      return { version: reviewRequired && requested ? hash(version, previous, previousPhase) : version, base: version,
        changedSince, previousPhase, blocked, reviewRequired };
    };
    if (op.action === 'inspect') {
      const previous = await continuation(op.previousKey);
      if (!current()) fail('revoked');
      if (previous.base !== this.version(worker, auth, binding)) fail('session-changed');
      const idle = !this.active.has(worker) && this.bridge.idle(worker, false);
      const allowed = !!worker.permissionPreset && (grant.native || worker.permissionPreset === 'ask');
      const ready = idle && allowed && !previous.blocked && (!previous.reviewRequired || !!op.previousKey);
      const canSend = ready && grant.send && !worker.modelUnavailable && !worker.providerRecoveryPending
        && !startupBlocked(worker.startup);
      const modelImages = supportsImages(worker);
      return { session, idle, permission: worker.permissionPreset,
        version: previous.version,
        ...(canSend && grant.results && { contextSize: contextSize(this.bridge.contextTokens?.(worker)) }),
        ...(grant.results && previous.changedSince !== undefined && { changedSince: previous.changedSince }),
        ...(grant.results && previous.previousPhase && { previousPhase: previous.previousPhase }),
        // A send-only client must distinguish "checked, no review" from an
        // older host which does not enforce the preceding key at all.
        ...(previous.reviewRequired || (op.previousKey && grant.send && !grant.results && !previous.blocked)
          ? { reviewRequired: !!previous.reviewRequired } : {}),
        model: worker.state?.model?.name, effort: worker.state?.thinkingLevel,
        capabilities: { canSend, canSelectModel: ready && grant.control,
          modelImages, images: !!grant.attachments && grant.send && modelImages, files: !!grant.attachments && grant.send,
          artifacts: !!grant.attachments && grant.results, wait: grant.results, chunkBytes: sessionChunkBytes },
        ...(grant.control && { models: this.bridge.models(worker).slice(0, 128).map(m => ({
          id: modelKey(m), name: m.name, provider: m.providerName, images: m.input?.includes('image') === true,
          efforts: m.thinkingServiceDefault ? [] : modelThinkingLevels(m),
        })) }) };
    }
    if (action === 'history') return { messages: worker.messages.filter(m => ['user', 'assistant'].includes(m.role)
      && m.display !== false && !m.excludeFromContext).slice(-16).map(m => ({
        role: m.role, sender: m.desktopSender?.name, text: prose(m).slice(0, 2000),
      })) };
    const writing = !!id && (action === 'send' || action === 'stop');
    if (writing && this.pending.has(id)) fail('busy');
    if (writing) this.pending.add(id);
    try {
      const saved = receipt ?? (id ? await load(id) : undefined);
      if (!current()) fail('revoked');
      if (saved) {
        if (op.action === 'send' && !grant.results) fail('key-conflict');
        if (op.action === 'send' && (op.attachments ? hash(op.message, op.attachments) : hash(op.message)) !== (saved.request ?? saved.digest))
          fail('key-conflict');
        const live = this.active.get(worker);
        const running = live?.receipt.id === id && live.rpc === rpc && live.receipt.phase === 'running';
        if (action === 'stop') {
          if (!running || !worker.runActive || worker.stopping || worker.queued || worker.state?.pendingMessageCount) fail('stale');
          await this.bridge.stop(worker);
          return { phase: 'stop-requested' };
        }
        const phase = saved.phase === 'running' && !running ? 'unknown' : saved.phase;
        if (action !== 'result' && action !== 'artifact') return { phase };
        if (!saved.output || phase !== 'completed') fail('stale');
        const turn = completedTurn(worker.messages, saved);
        if (!turn) fail('unconfirmed');
        if (op.action === 'artifact') {
          if (!saved.artifacts?.some(a => a.id === op.artifact)) fail('scope');
          const item = sessionArtifacts(cwd, id, turn).find(a => a.descriptor.id === op.artifact);
          if (!item) fail('unconfirmed');
          if (op.offset >= item.bytes.length || op.offset % sessionChunkBytes) fail('invalid-input');
          const part = item.bytes.subarray(op.offset, op.offset + sessionChunkBytes);
          return { ...item.descriptor, offset: op.offset, data: part.toString('base64'), next: op.offset + part.length };
        }
        const text = prose(turn.at(-1)!);
        return { phase, text: text.slice(0, 32000), truncated: text.length > 32000,
          ...(saved.evidence && { evidence: saved.evidence }),
          ...(grant.attachments && saved.artifacts?.length && { artifacts: saved.artifacts }) };
      }
      if (op.action !== 'send' && op.action !== 'model') fail('stale');
      if (!op.version) fail('inspect-required');
      const previous = await continuation(op.reviewedKey);
      if (!current()) fail('revoked');
      if (previous.base !== this.version(worker, auth, binding) || previous.version !== op.version
        || !!previous.reviewRequired !== !!op.reviewedKey) fail('session-changed');
      if (!worker.permissionPreset || !grant.native && worker.permissionPreset !== 'ask') fail('scope');
      const preset = worker.permissionPreset;
      if (!this.bridge.idle(worker, false)) fail('busy');
      const prior = this.active.get(worker);
      if (prior && prior.rpc === rpc && prior.receipt.session === session) fail('busy');
      if (previous.blocked) fail('session-changed');
      if (prior) this.finish(prior, 'unknown');
      const admission = this.version(worker, auth, binding, action !== 'model');
      worker.mutating = true;
      let releaseInput: (() => void) | undefined;
      const preparing = op.action === 'send' ? { issued: false, withdrawn: false,
        done: new Promise<void>(resolve => { releaseInput = resolve; }) } : undefined;
      if (preparing) this.preparingInput.set(worker, preparing);
      const guard = () => {
        if (preparing?.withdrawn) fail('session-changed');
        if (!current() || !this.bridge.idle(worker, true) || worker.permissionPreset !== preset) fail('stale');
        if (this.version(worker, auth, binding, action !== 'model') !== admission) fail('session-changed');
      };
      let files: ReturnType<AttachmentUploads['take']> | undefined;
      try {
        guard();
        if (op.action === 'model') {
          const model = this.bridge.models(worker).find(m => modelKey(m) === op.model);
          if (!model || op.effort && (model.thinkingServiceDefault || !modelThinkingLevels(model).includes(op.effort))) fail('scope');
          await this.bridge.select(worker, model, op.effort, guard);
          return { applied: true };
        }
        if (op.attachments) {
          try { files = this.uploads.take(scope, undefined, op.attachments); }
          catch { fail('attachment-unavailable'); }
        }
        const images = files?.images() ?? [];
        if (images.length && !supportsImages(worker)) fail('image-unsupported');
        const message = fileReferenceMessage(op.message, files?.paths ?? [], this.bridge.language?.() ?? 'en', 'worker');
        const r: Receipt = { id, session, project: binding, revision: auth.revision, nonce: randomUUID(), signature: auth.signature,
          digest: contentDigest(message, images), phase: 'unknown',
          ...(files?.paths.length && { visible: { length: op.message.length, digest: contentDigest(op.message, images),
            files: files.paths.map(path => basename(path)) } }),
          ...(op.attachments && { request: hash(op.message, op.attachments) }) };
        await this.save(r);
        try {
          await this.recent(auth, session, binding, op.key);
          await assertDirectory(project.directory);
          guard();
          await this.bridge.submit(worker, prefix(r) + message, op.message, () => { guard(); return true; }, () => {
            guard();
            preparing!.issued = true;
            const held = files;
            files = undefined;
            const live: Live = { receipt: r, worker, rpc, began: Date.now(), tools: new Map(), collect: !!grant.attachments && grant.results,
              authorized: auth.authorized ?? auth.current,
              evidence: { tools: { started: 0, completed: 0, failed: 0 }, durationMs: 0 }, release: () => held?.release(true) };
            this.active.set(worker, live);
            this.live.set(id, live);
          }, images);
        } catch (error) {
          if (!preparing?.issued) {
            r.phase = 'failed';
            r.evidence = { tools: { started: 0, completed: 0, failed: 0 }, durationMs: 0, failure: 'not-submitted' };
            await this.save(r);
            if (error instanceof Error && error.message === 'worker:session-changed') throw error;
            fail('stale');
          }
          const live = this.live.get(id);
          if (error instanceof RpcCommandError && live && !live.started && live.rpc === worker.rpc) {
            live.evidence.failure = 'rejected';
            this.finish(live, 'failed');
            return { phase: 'failed' };
          }
          return { phase: 'unknown' };
        }
        return { phase: !grant.results || r.phase === 'unknown' ? 'submitted' : r.phase };
      } finally {
        files?.release(true);
        this.preparingInput.delete(worker);
        worker.mutating = false;
        releaseInput?.();
        this.bridge.release(worker);
      }
    } finally { if (writing) this.pending.delete(id); }
  }
}
