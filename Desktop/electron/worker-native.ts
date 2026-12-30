import { mkdir, open, realpath, stat } from 'node:fs/promises';
import { BackgroundAgents } from './background-agents';
import { BtwRequests } from './btw';
import { sessionSummary } from './session-summary';
import { repositoryDiff, repositoryFileDiff } from './repository-diff';
import { readPreview } from './file-previews';
import type { PanelRequest, PanelValues } from '../src/worker-management';
import { readSessionImage, selectedImage } from './session-image-read';
import { createHash } from 'node:crypto';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { assertDirectory, directoryIdentity, type DirectoryIdentity } from './external-connector-gateway';
import { SessionRuntimes, type SessionRuntime } from './session-runtimes';
import type { RuntimeEvent } from '../src/contracts';
import type { NativeReading } from '../src/worker-management';
import { PendingMessages } from './pending-messages';
import { submittedInputContent } from '../src/template-input';
import { fileReferenceMessage } from './attachment-utils';
import { TerminalSessions } from './terminal-sessions';
import type { TerminalEvent } from '../src/contracts';
import { sessionTranscript } from './session-transcript';
import { SessionCollaboration } from './session-collaboration';
import { fullAccessRiskCopy, isFullAccessRisk } from '../src/full-access-risk';

export interface NativeTicket {
  taskId: string;
  attemptId: string;
  id: string;
  generation: string;
  directory: DirectoryIdentity;
  resume?: NativeCheckpoint;
}

export type NativeCheckpoint = {
  history: DirectoryIdentity; sessionId: string; path: string; digest: string;
};

async function fingerprint(history: DirectoryIdentity, path: string, capture?: Buffer[]) {
  await assertDirectory(history);
  const part = relative(history.path, path);
  if (!part || isAbsolute(part) || part.split(sep).includes('..') || !part.endsWith('.jsonl')
    || resolve(await realpath(path)) !== resolve(path)) return stale();
  const handle = await open(path, 'r');
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n) return stale();
    const hash = createHash('sha256');
    let size = 0;
    for await (const bytes of handle.createReadStream({ autoClose: false })) {
      hash.update(bytes);
      if (capture) {
        size += bytes.length;
        if (size > 32 * 1024 * 1024) return stale();
        capture.push(bytes);
      }
    }
    const after = await handle.stat({ bigint: true });
    if (after.size !== before.size || after.mtimeNs !== before.mtimeNs) return stale();
    return `${before.dev}:${before.ino}:${hash.digest('hex')}`;
  } finally { await handle.close(); }
}

// Read only the bytes that matched the sealed checkpoint. Never start an RPC
// process or resolve attachments to render a historical private turn.
export async function nativeHistory(root: string, id: string, saved: NativeCheckpoint) {
  const chunks: Buffer[] = [];
  if (!/^[a-f0-9-]{36}$/u.test(id) || saved.history.path !== join(root, 'native-sessions', id)
    || await fingerprint(saved.history, saved.path, chunks) !== saved.digest) return stale();
  const [header, ...entries] = Buffer.concat(chunks).toString('utf8').split(/\r?\n/u).filter(Boolean).map(line => JSON.parse(line));
  if (header?.type !== 'session' || header.id !== saved.sessionId) return stale();
  return sessionTranscript(entries, entries.at(-1)?.id ?? null).flatMap(({ role, content }) => {
    if (role !== 'user' && role !== 'assistant') return [];
    const text = typeof content === 'string' ? content : content.filter(c => c.type === 'text').map(c => c.text).join('\n');
    return text ? [{ role, content: text }] : [];
  });
}

export interface NativeLaunch {
  workspaces?: import('./task-workspaces').TaskWorkspaces;
  safeAgents?: boolean;
  emitBtw?(generation: string, event: import('../src/btw').BtwEvent): void;
  pickFile?(directory: string): Promise<string | undefined>;
  menu?(request: Extract<PanelRequest, { action: 'menu' }>, bases: string[]): Promise<string | undefined>;
  stepPlan?: () => boolean;
  preview?: { path: string; open(owner: string, url: string, onUserStop?: () => void): unknown };
  instructions?(taskId: string): Promise<{ names: string[]; prompt: string }>;
  verifyAssets?(): void;
  terminal?: { host: string; script: string; helper(): string; home?: string; emit(generation: string, event: TerminalEvent): void };
  language?: () => 'zh' | 'en';
  node: string;
  entry: string;
  root: string;
  environment(): NodeJS.ProcessEnv;
}

function stale(): never { throw new Error('worker:stale'); }

// One pool per takeover. Ordinary session navigation, remote subscriptions,
// idle recycling and empty-runtime reuse must never see this transport.
export class WorkerNativeRuntime {
  onUnexpectedExit?: () => void;
  private terminals?: TerminalSessions;
  terminal(generation: string) {
    this.require(generation);
    const config = this.launch.terminal;
    if (!config || !this.history) return stale();
    return this.terminals ??= new TerminalSessions(this.launch.node, config.host, event => {
      if (this.current()) config.emit(generation, event);
    }, undefined, { script: config.script, helper: config.helper, home: config.home, directory: this.ticket.directory, cache: this.history.path });
  }
  async createTerminal(generation: string, ready: () => boolean) {
    this.require(generation);
    await assertDirectory(this.history!);
    await assertDirectory(this.ticket.directory);
    this.launch.verifyAssets?.();
    if (!ready()) return stale();
    const terminal = await this.terminal(generation).create(this.ticket.directory.path);
    await assertDirectory(this.ticket.directory);
    this.require(generation);
    return terminal;
  }
  private readonly pool: SessionRuntimes;
  private readonly btw: BtwRequests;
  private readonly agents: BackgroundAgents;
  private preview?: SessionCollaboration;
  private previewRun?: { stoppedByUser?: boolean };
  private levels: string[] = [];
  private permissionSupported = false;
  private worker?: SessionRuntime;
  private history?: DirectoryIdentity;
  private opening?: Promise<void>;
  private stopping?: Promise<void>;
  private closed = false;
  private sessionId?: string;
  private queueError = false;
  private readonly queue = new PendingMessages(() => {}, () => { this.queueError = true; },
    (message, files) => fileReferenceMessage(message, files, this.launch.language?.() ?? 'en'),
    undefined, undefined, async (worker, payload, valid, dispatched) => {
      const { nativeModel, ...input } = payload;
      const current = () => valid() && this.current() && this.matches(worker) && this.model(worker) === nativeModel;
      if (!current()) stale();
      await assertDirectory(this.ticket.directory);
      await assertDirectory(this.history!);
      return this.pool.submitPrompt(worker, input, true, 600000, current, dispatched, false, 'queue');
    });
  constructor(private ticket: NativeTicket, private launch: NativeLaunch,
    private authorized: () => boolean, event: (value: RuntimeEvent) => void,
    private closeViews: () => void = () => {}) {
    this.pool = new SessionRuntimes(value => {
      const worker = this.worker;
      if (this.closed || !worker || value.runtimeId !== worker.id) return;
      // Account renewal may temporarily pause access, but never suppress teardown.
      const admitted = this.authorized();
      if (!admitted && value.type !== 'desktop_exit') return;
      if (value.type === 'desktop_btw') return this.btw.event(worker, value);
      if (value.type === 'agent_start' && !worker.interrupted) this.previewRun ??= {};
      if (value.type === 'desktop_exit' || value.type === 'agent_settled'
        || value.type === 'agent_end' && !value.desktopRecoveryPending) this.previewRun = undefined;
      if (value.type === 'desktop_exit') {
        // Stop admission before any observer can try to reuse the disconnected writer.
        this.closed = true;
        void this.preview?.stop();
        this.onUnexpectedExit?.();
        if (!admitted) return;
      }
      if (value.type === 'message_start' && value.message?.role === 'user')
        this.queue.delivered(worker, submittedInputContent(value.message), value.message.timestamp);
      this.queue.runtimeEvent(worker, value);
      event(value);
    }, undefined, {
      stepPlan: launch.stepPlan, language: launch.language,
      launch: launch.preview ? worker => this.preview!.attach(worker) : undefined,
      dispose: worker => { this.btw.dispose(worker); this.preview?.detach(worker); },
      instructions: launch.instructions && (() => launch.instructions!(ticket.taskId)),
      validateWorkspace: async cwd => {
        if (cwd !== ticket.directory.path || !this.history) stale();
        await assertDirectory(ticket.directory);
        await assertDirectory(this.history);
        if (!this.current()) stale();
      },
    });
    this.btw = new BtwRequests(this.pool, event => {
      if (this.current()) launch.emitBtw?.(ticket.generation, event);
    });
    this.agents = new BackgroundAgents(this.pool.workers, () => !this.current(), launch.safeAgents);
    const preview = launch.preview;
    if (preview) this.preview = SessionCollaboration.localPreview(this.pool, preview.path, launch.language ?? (() => 'en'),
      worker => this.current() && worker === this.worker && !worker.interrupted && this.matches(worker),
      url => {
        const run = this.previewRun;
        return preview.open(`worker:${ticket.taskId}:${ticket.generation}`, url,
          run && (() => { run.stoppedByUser = true; }));
      }, () => this.previewRun);
  }

  private current() { return !this.closed && this.authorized(); }

  private matches(worker: SessionRuntime) {
    const file = worker.state?.sessionFile;
    if (!this.history || !file || !isAbsolute(file)) return false;
    const part = relative(this.history.path, file);
    return !!part && !isAbsolute(part) && !part.split(sep).includes('..') && part.endsWith('.jsonl')
      && worker.status === 'connected' && worker.cwd === this.ticket.directory.path
      && !!this.sessionId && worker.state?.sessionId === this.sessionId;
  }

  start() {
    if (this.opening || !this.current()) stale();
    this.opening = this.open();
    return this.opening;
  }

  private async open() {
    const { id, directory } = this.ticket;
    if (!/^[a-f0-9-]{36}$/u.test(id)) stale();
    await assertDirectory(directory);
    const root = await directoryIdentity(this.launch.root);
    const histories = join(root.path, 'native-sessions');
    await mkdir(histories, { recursive: true, mode: 0o700 });
    await directoryIdentity(histories);
    const path = join(histories, id);
    const saved = this.ticket.resume;
    if (saved) {
      if (saved.history.path !== path || !saved.sessionId
        || await fingerprint(saved.history, saved.path) !== saved.digest) return stale();
    } else await mkdir(path, { mode: 0o700 });
    this.history = await directoryIdentity(path);
    await assertDirectory(root);
    if (!this.current()) stale();
    const env = {
      ...this.launch.environment(), STEP_CODING_AGENT_SESSION_DIR: path, STEP_PERMISSION_PRESET: 'ask',
      DESKTOP_CRON_STATE: undefined, DESKTOP_CRON_SCOPE_DIR: undefined,
    };
    this.launch.verifyAssets?.();
    await this.preview?.start();
    if (!this.current()) stale();
    const worker = saved ? await this.pool.prepareSaved(this.launch.node, this.launch.entry, directory.path, env,
      { id: saved.sessionId, path: saved.path }) : await this.pool.prepare(this.launch.node, this.launch.entry, directory.path, env);
    this.sessionId = worker.state?.sessionId;
    await assertDirectory(directory);
    await assertDirectory(this.history);
    if (!this.current() || !this.matches(worker) || (saved
      ? this.sessionId !== saved.sessionId || worker.state?.sessionFile !== saved.path : worker.messages.length)) stale();
    this.worker = worker;
    await this.capabilities(worker);
    this.require(this.ticket.generation);
  }

  private async capabilities(worker: SessionRuntime) {
    const [commands, effort] = await Promise.all(['get_commands', 'get_available_thinking_levels']
      .map(name => worker.rpc.request(name).catch(() => undefined)));
    this.permissionSupported = Array.isArray(commands?.commands) && commands.commands.some(
      (item: { name?: string; source?: string }) => item?.name === 'permissions' && item.source === 'extension');
    this.levels = Array.isArray(effort?.levels) ? effort.levels.filter((s: unknown) => typeof s === 'string') : [];
  }

  async configure(generation: string, field: string, value: string, ready: () => boolean) {
    const worker = this.require(generation), rpc = worker.rpc;
    if (this.read(generation).busy || worker.btwActive || worker.queued || worker.pendingUI.size) return stale();
    const recheck = async () => {
      await assertDirectory(this.ticket.directory);
      await assertDirectory(this.history!);
      if (!ready() || this.require(generation) !== worker || worker.rpc !== rpc || worker.stopping) stale();
    };
    worker.mutating = true;
    try {
      await recheck();
      if (field === 'permission' && this.permissionSupported
        && (value === 'ask' || value === 'approve-for-me' || value === 'full-access')) {
        const signal = AbortSignal.timeout(120000);
        if (value === 'full-access') {
          const copy = fullAccessRiskCopy(this.launch.language?.() ?? 'en');
          if (!await this.pool.confirm(worker, copy.title, copy.message, signal)) return;
          await recheck();
        }
        await this.pool.setPermissionPreset(worker, value, { recheck, sessionOnly: true,
          consent: { signal, prompt: async () => 'session' } });
      } else if (field === 'model') {
        const matches = worker.models.filter(m => `${m.provider}/${m.id}` === value);
        if (matches.length !== 1) return stale();
        await rpc.request('set_model', { provider: matches[0].provider, modelId: matches[0].id });
      } else if (field === 'effort' && this.levels.includes(value)) {
        await rpc.request('set_thinking_level', { level: value });
      } else return stale();
      await recheck();
      await this.pool.read(worker);
      await this.capabilities(worker);
      await recheck();
      if ((field === 'model' ? this.model(worker) : field === 'effort' ? worker.state?.thinkingLevel : worker.permissionPreset) !== value)
        throw new Error('worker:unconfirmed');
    } finally { worker.mutating = false; }
  }

  checkpoint(generation: string): (() => Promise<NativeCheckpoint>) | undefined {
    const worker = this.require(generation);
    if (this.read(generation).busy || worker.queued) return stale();
    if (!worker.messages.length) return;
    const history = this.history!, sessionId = this.sessionId!, path = worker.state!.sessionFile!;
    return async () => ({ history, sessionId, path, digest: await fingerprint(history, path) });
  }

  require(generation: string) {
    const worker = this.worker;
    if (!this.current() || generation !== this.ticket.generation || !worker || !this.matches(worker)) return stale();
    return worker;
  }

  private model(worker: SessionRuntime) {
    const model = worker.state?.model;
    return model?.provider && model.id ? `${model.provider}/${model.id}` : '';
  }

  read(generation: string): NativeReading {
    const worker = this.require(generation);
    return { model: this.model(worker), busy: !!(worker.mutating || this.pool.isBusy(worker) || worker.runActive || worker.stopping),
      runtimeId: worker.id, sessionId: this.sessionId!, stats: worker.stats, revision: worker.revision,
      sideActive: !!worker.btwActive, compacting: !!worker.state?.isCompacting,
      models: worker.models, selectedModel: worker.state?.model, levels: this.levels, thinkingLevel: worker.state?.thinkingLevel,
      permissionPreset: worker.permissionPreset, permissionSupported: this.permissionSupported, configuring: worker.mutating,
      queue: this.queue.list(worker), queueError: this.queueError,
      instructionNames: worker.instructionNames,
      messages: worker.messages.map(message => this.queue.decorate(worker, message)), requests: [...worker.pendingUI.values()] };
  }

  async panel(generation: string, request: PanelRequest, current: () => boolean): Promise<PanelValues[keyof PanelValues]> {
    const worker = this.require(generation), rpc = worker.rpc, sessionId = this.sessionId!;
    const { directory, taskId } = this.ticket;
    const check = () => {
      if (!current() || this.require(generation) !== worker || worker.rpc !== rpc || worker.state?.sessionId !== sessionId) stale();
    };
    const checked = async <T>(operation: Promise<T>) => {
      const result = await operation;
      await assertDirectory(directory);
      check();
      return result;
    };
    await assertDirectory(directory);
    check();
    const valid = (text: string, limit: number) => typeof text === 'string' && text.length <= limit && !text.includes('\0');
    switch (request?.action) {
      case 'image': {
        if (request.sessionId !== sessionId || !request.selection) return stale();
        const find = () => selectedImage(worker.messages.find(m => m.entryId === request.selection.id)?.content, request.selection);
        const block = find();
        if (!block) return stale();
        const image = await checked(readSessionImage(rpc, block));
        return find() && image.data ? `data:${image.mimeType};base64,${image.data}` : undefined;
      }
      case 'summary': return sessionSummary(await checked(rpc.request('get_desktop_summary')), sessionId);
      case 'context': {
        const { messages } = await checked(rpc.request('get_messages'));
        return Array.isArray(messages) ? messages : stale();
      }
      case 'agents': return checked(this.agents.read(worker.id, sessionId));
      case 'stopAgent': return checked(this.agents.stop(worker.id, sessionId, request.laneId));
      case 'ask': case 'cancel': case 'clear': {
        const owner = { runtimeId: worker.id, sessionId, scopeId: request.scopeId };
        if (request.action === 'clear') return checked(this.btw.clear(owner));
        const input = { ...owner, requestId: request.requestId };
        if (request.action === 'cancel') return checked(this.btw.cancel(input));
        if (worker.pendingUI.size || !this.launch.emitBtw) return stale();
        return checked(this.btw.ask({ ...input, question: request.question }));
      }
      case 'file': {
        if (!valid(request.path, 4096)) return stale();
        const selected = request.path || await checked(this.launch.pickFile?.(directory.path) ?? Promise.resolve(undefined));
        if (!selected) return;
        const path = resolve(directory.path, selected);
        const part = relative(directory.path, path);
        if (!part || isAbsolute(part) || part.split(sep).some(p => p === '..' || p.includes(':') || /^\.git$/i.test(p))) return stale();
        const verify = async () => {
          if (await checked(realpath(path)) !== path) return stale();
          const info = await checked(stat(path, { bigint: true }));
          if (!info.isFile() || info.nlink !== 1n) return stale();
          return info;
        };
        const before = await verify();
        const file = await checked(readPreview(path, before));
        const after = await verify();
        if (before.dev !== after.dev || before.ino !== after.ino) return stale();
        return { ...file, id: path };
      }
      case 'menu': case 'diff': case 'patch': {
        const service = this.launch.workspaces, cwd = directory.path;
        if (!service) return stale();
        const workspace = await checked(service.find(taskId, cwd));
        if (!workspace) return stale();
        await checked(service.verifyBinding(taskId, workspace));
        const git = await checked(service.diffGit(workspace));
        const run: typeof git = (...args) => { check(); return git(...args); };
        if (request.action === 'menu') {
          if (!this.launch.menu || !['source', 'base'].includes(request.kind) || !valid(request.selected, 512)
            || !Number.isFinite(request.x) || !Number.isFinite(request.y)) return stale();
          const bases = request.kind === 'base' ? (await checked(repositoryDiff(cwd, 'HEAD', run))).bases : [];
          return checked(this.launch.menu(request, bases));
        }
        if (!valid(request.base, 512)) return stale();
        if (request.action === 'diff') return checked(repositoryDiff(cwd, request.base || 'HEAD', run));
        if (!valid(request.path, 4096)) return stale();
        return checked(repositoryFileDiff(cwd, request.base, request.path, run));
      }
      default: return stale();
    }
  }

  async pending(generation: string, action: 'queue_edit' | 'queue_remove' | 'queue_steer' | 'queue_steer_first' | 'queue_recover',
    id = '', version = 0, text = '') {
    const worker = this.require(generation);
    if (worker.stopping || worker.mutating) return stale();
    if (action === 'queue_recover') {
      if (worker.busy || worker.runActive || worker.submissions) return stale();
      await this.queue.recoverConnected(worker, () => this.current() && this.matches(worker));
    } else if (action === 'queue_edit') {
      if (text.length > 128000 || text.includes('\0') || text.trimStart().startsWith('/')) return stale();
      this.queue.edit(worker, id, version, text);
    } else if (action === 'queue_remove') this.queue.remove(worker, id, version);
    else {
      const item = action === 'queue_steer_first' ? this.queue.firstSendable(worker) : { id, version };
      if (!item || worker.pendingUI.size) return stale();
      await this.queue.steer(worker, item.id, item.version);
    }
    this.queueError = false;
  }

  answer(generation: string, id: string, response: string | boolean | null) {
    const worker = this.require(generation);
    const request = worker.pendingUI.get(id);
    if (!request || worker.stopping) return stale();
    if (isFullAccessRisk(request) && response !== null && response !== request.options?.[2]) return stale();
    if (response !== null && !(request.method === 'confirm' && typeof response === 'boolean'
      || typeof response === 'string' && response.length <= 32000 && (request.method === 'input'
        || request.method === 'editor' || request.method === 'select' && request.options?.includes(response)))) return stale();
    this.pool.respondToRequest(worker, { id, ...(response === null ? { cancelled: true }
      : typeof response === 'boolean' ? { confirmed: response } : { value: response }) });
  }

  async interrupt(generation: string) {
    const worker = this.require(generation);
    if (worker.stopping || worker.mutating || !this.read(generation).busy) return stale();
    worker.stopping = true;
    worker.interrupted = true;
    this.previewRun = undefined;
    worker.stopRevision = (worker.stopRevision ?? 0) + 1;
    this.queue.pause(worker);
    try { await this.queue.recoverConnected(worker, () => this.current() && this.matches(worker), true); }
    finally { worker.stopping = false; }
  }

  async prompt(generation: string, message: string, model: string, ready: () => boolean,
    files: string[] = [], images: { type: 'image'; mimeType: string; data: string }[] = []) {
    const worker = this.require(generation);
    const revision = worker.stopRevision;
    const current = () => ready() && this.current() && this.matches(worker) && !worker.stopping && !worker.mutating
      && worker.stopRevision === revision && !!model && model === this.model(worker);
    if (!current() || !message.trim() && !files.length && !images.length
      || images.length && !worker.state?.model?.input?.includes('image')
      || message.trimStart().startsWith('/') || message.includes('\0')
      || message.length > 128000) return stale();
    const payload = { message: fileReferenceMessage(message, files, this.launch.language?.() ?? 'en'),
      ...(images.length && { images }) };
    if (this.pool.isBusy(worker) || worker.runActive || worker.queued) {
      this.queue.enqueue(worker, message, { ...payload, nativeModel: model }, files);
      return;
    }
    this.queue.resumed(worker);
    worker.submissions++;
    try {
      await assertDirectory(this.ticket.directory);
      await assertDirectory(this.history!);
      this.require(generation);
      await this.pool.submitPrompt(worker, payload, true, 600000, current);
    } catch (error) {
      this.queue.pause(worker);
      throw error;
    } finally { worker.submissions--; void this.queue.drain(worker); }
  }

  stop() {
    this.closed = true;
    if (this.worker) this.queue.pause(this.worker);
    return this.stopping ??= this.drain();
  }

  private async drain() {
    // A late prepare must finish before we can certify that no writer remains.
    await this.opening?.catch(() => {});
    if (this.worker) await this.btw.shutdown(this.worker).catch(() => {});
    try {
      const results = await Promise.allSettled([this.pool.stopAll(), this.terminals?.stopAll(), this.preview?.stop()]);
      if (results.some(result => result.status === 'rejected')) throw new Error('worker:unconfirmed');
    }
    finally { this.closeViews(); }
    if (this.pool.hasUnreleasedTransports || this.pool.workers.size) throw new Error('worker:unconfirmed');
  }
}
