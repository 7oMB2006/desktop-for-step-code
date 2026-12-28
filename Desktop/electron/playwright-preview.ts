import * as electron from 'electron';
import type { UtilityProcess, WebContents } from 'electron';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PreviewProtocolScope, previewNetworkSummary } from './playwright-preview-scope';
import { automationNavigation, previewNeedsControl, type AutomationScope } from './browser-policy';

type Content = { type: 'text'; text: string } | { type: 'image'; mimeType: 'image/png'; data: string };
export type PreviewResult = { content: Content[]; isError?: boolean };
export type PreviewInput = { action: string; url?: string; ref?: string; text?: string; key?: string; values?: string[];
  level?: 'error' | 'warning' | 'info' };
type Request = { resolve: (value: any) => void; reject: (error: Error) => void };
const operations = new Map([
  ['start', ['url']], ['attach', []], ['navigate', ['url']], ['click', ['ref']], ['type', ['ref', 'text']], ['press', ['key']],
  ['select', ['ref', 'values']],
  ['snapshot', []], ['console', []], ['network', []], ['screenshot', []], ['show', []], ['stop', []],
]);

// Some models populate every optional tool field even for a no-argument snapshot.
function unusedPlaceholder(key: string, value: unknown) {
  if (key === 'level') return value === 'error';
  if (key === 'values') return Array.isArray(value) && value.length === 1 && value[0] === '';
  return ['url', 'ref', 'text', 'key'].includes(key) && value === '';
}

export function previewRequest(raw: Record<string, unknown>) {
  const { lane, previewRun, childId, ...request } = raw;
  const target = childId === '' ? undefined : childId;
  if (request.operation === 'list_children' && (lane !== undefined || previewRun !== undefined || target !== undefined
    || Object.entries(request).some(([key, value]) => key !== 'action' && key !== 'operation' && !unusedPlaceholder(key, value))))
    throw new Error('Unexpected Playwright arguments for list_children. Send only operation.');
  return { lane, previewRun, childId: target, request };
}

export function previewInput(raw: Record<string, unknown>): PreviewInput {
  const action = raw.operation;
  const keys = typeof action === 'string' ? operations.get(action) : undefined;
  const hasLevel = action === 'console' && Object.hasOwn(raw, 'level');
  if (typeof action !== 'string' || !keys || raw.action !== 'playwright-preview')
    throw new Error(`Invalid Playwright operation. Use one of: ${[...operations.keys()].join(', ')}.`);
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'action' || key === 'operation' || keys.includes(key) || (key === 'level' && hasLevel)) continue;
    if (unusedPlaceholder(key, value)) continue;
    const fields = action === 'console' ? ['optional level'] : keys;
    throw new Error(`Unexpected Playwright arguments for ${action}. Send only ${['operation', ...fields].join(', ')}.`);
  }
  const input: PreviewInput = { action };
  if (hasLevel) {
    if (raw.level !== 'error' && raw.level !== 'warning' && raw.level !== 'info')
      throw new Error('Invalid Playwright console level');
    input.level = raw.level;
  }
  for (const key of keys as Array<'url' | 'ref' | 'text' | 'key' | 'values'>) {
    const value = raw[key];
    if (key === 'values') {
      if (!Array.isArray(value) || !value.length || value.length > 20
        || !value.every(option => typeof option === 'string' && option.length <= 512))
        throw new Error('Invalid Playwright select options');
      input.values = [...value];
      continue;
    }
    if (typeof value !== 'string' || value.length > 4096 || (key === 'url' && !value.trim())
      || (key === 'ref' && !/^(?:f\d{1,10})?e\d{1,10}$/.test(value))
      || (key === 'key' && !/^(?:[a-z\d]|Enter|Tab|Escape|Backspace|Delete|Space|Arrow(?:Up|Down|Left|Right)|Home|End|Page(?:Up|Down))$/i.test(value)))
      throw new Error(`Invalid or missing Playwright ${key} for ${action}.`);
    input[key] = value;
  }
  return input;
}

export function permittedPreviewAction(scope: AutomationScope, action: string) {
  if (scope.kind === 'attached' && scope.mode === 'read' || scope.kind === 'public' && scope.signedIn)
    return ['snapshot', 'screenshot', 'show', 'stop'].includes(action);
  if (action === 'select') return scope.kind === 'attached' && scope.mode === 'control';
  return scope.kind === 'local' || !['console', 'network'].includes(action);
}

function sanitize(result: unknown): PreviewResult {
  const raw = result as { content?: unknown[]; isError?: boolean } | undefined;
  const content: Content[] = [];
  let remaining = 60_000;
  for (const part of (Array.isArray(raw?.content) ? raw.content : []).slice(0, 12)) {
    const value = part as Partial<{ type: string; text: string; mimeType: string; data: string }>;
    if (value?.type === 'text' && typeof value.text === 'string' && remaining) {
      content.push({ type: 'text', text: value.text.slice(0, remaining) });
      remaining -= Math.min(remaining, value.text.length);
    } else if (value?.type === 'image' && value.mimeType === 'image/png'
      && typeof value.data === 'string' && value.data.length <= 12_000_000) {
      content.push({ type: 'image', mimeType: 'image/png', data: value.data });
    }
  }
  return content.length ? { content, isError: raw?.isError === true }
    : { content: [{ type: 'text', text: 'No preview result was available.' }], isError: true };
}

export class PlaywrightPreview {
  private scope: PreviewProtocolScope;
  private child?: UtilityProcess;
  private started?: Request;
  private inflight?: Request;
  private inflightAction?: string;
  private tail: Promise<unknown> = Promise.resolve();
  private queuedCalls = 0;
  private output?: Promise<string>;
  private closed = false;
  private cleaning = false;
  private resumeThrottling = false;
  private finish!: () => void;
  readonly finished = new Promise<void>(resolve => { this.finish = resolve; });
  private id = 0;
  private readonly leaseTimeout: NodeJS.Timeout;
  private readonly lifetime = new AbortController();

  constructor(private guest: WebContents, private boundary: AutomationScope, private ended: () => void,
    private authorized: () => boolean = () => true,
    private control?: (signal: AbortSignal) => Promise<boolean>,
    private helper = join(electron.app.isPackaged ? process.resourcesPath : join(electron.app.getAppPath(), 'dist'),
      'playwright-preview', 'playwright-preview-helper.cjs')) {
    this.scope = new PreviewProtocolScope(guest, boundary, message => this.post({ type: 'cdp-response', message }),
      () => this.close(), authorized, () => this.inflightAction);
    this.leaseTimeout = setTimeout(() => this.close(), 10 * 60_000);
    this.leaseTimeout.unref();
  }

  private post(value: unknown) {
    if (!this.closed) this.child?.postMessage(value);
  }

  async start(size?: { width: number; height: number }) {
    if (this.closed) throw new Error('Preview permission ended');
    try {
      this.output = mkdtemp(join(tmpdir(), 'dfsc-playwright-'));
      const output = await this.output;
      this.assertAuthorized();
      await this.scope.attach();
      this.assertAuthorized();
      this.resumeThrottling = this.guest.getBackgroundThrottling();
      if (this.resumeThrottling) this.guest.setBackgroundThrottling(false);
      await this.layout(size);
      this.assertAuthorized();
      const child = electron.utilityProcess.fork(this.helper, [], {
        cwd: output, env: {}, stdio: 'ignore', serviceName: 'DFSC Playwright Preview',
      });
      this.child = child;
      child.on('message', this.receive);
      child.once('exit', () => {
        this.child = undefined;
        this.close();
        void this.clearOutput();
      });
      child.once('spawn', () => {
        if (this.closed) child.kill();
        else this.post({ type: 'start', outputDir: output });
      });
      try { await this.wait<void>(pending => { this.started = pending; }); }
      finally { this.started = undefined; }
    } catch {
      this.close();
      throw new Error('Could not connect Playwright to the built-in preview');
    }
  }

  private receive = (value: any) => {
    if (this.closed || !value) return;
    if (!this.authorized()) { this.close(); return; }
    if (value.type === 'ready') this.started?.resolve(undefined);
    if (value.type === 'failed') this.close();
    if (value.type === 'result' && value.id === this.id) {
      const result = sanitize(value.result);
      if (this.inflightAction === 'network' && this.boundary.kind === 'local') {
        const origin = this.boundary.origin;
        const text = !result.isError && result.content.flatMap(part => part.type === 'text' ? previewNetworkSummary(part.text, origin) : [])
          .filter(Boolean).join('\n');
        result.content = [{ type: 'text', text: result.isError ? 'Network summary unavailable.' : text || 'No same-origin requests to report.' }];
      }
      this.inflight?.resolve(result);
    }
    if (value.type === 'cdp-command' && Number.isSafeInteger(value.message?.id)) {
      const { id, sessionId } = value.message;
      void this.scope.dispatch(value.message).then(result => {
        this.post({ type: 'cdp-response', message: { id, sessionId, result } });
      }, () => {
        this.post({ type: 'cdp-response', message: { id, sessionId,
          error: { code: -32000, message: 'Command unavailable in this preview' } } });
      });
    }
  };

  private async wait<T>(begin: (request: Request) => void, signal?: AbortSignal): Promise<T> {
    if (this.closed || signal?.aborted) throw new Error('Preview permission ended');
    const timer = setTimeout(() => this.close(), 15_000);
    const abort = () => this.close();
    signal?.addEventListener('abort', abort, { once: true });
    try { return await new Promise<T>((resolve, reject) => begin({ resolve, reject })); }
    finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }

  async call(input: PreviewInput, signal?: AbortSignal, onActivity?: (busy: boolean) => void): Promise<PreviewResult> {
    this.assertAuthorized();
    if (!permittedPreviewAction(this.boundary, input.action))
      throw new Error('This browser grant does not allow that operation');
    if (input.action === 'navigate' && !automationNavigation(input.url, this.boundary))
      throw new Error('Address is outside the attached browser site');
    if (this.queuedCalls >= 4) throw new Error('Too many operations for this built-in tab; wait before retrying.');
    this.queuedCalls++;
    const next = this.tail.then(() => this.execute(input, signal, onActivity));
    this.tail = next.catch(() => {});
    try { return await next; }
    finally { this.queuedCalls--; }
  }

  private async execute(input: PreviewInput, signal?: AbortSignal, onActivity?: (busy: boolean) => void): Promise<PreviewResult> {
    this.assertAuthorized();
    if (previewNeedsControl(this.boundary, input.action)) {
      const permission = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
      if (!await this.control?.(permission)) throw new Error('Playwright control was not approved');
      this.assertAuthorized();
    }
    let started = false;
    try {
      const result = await this.wait<PreviewResult>(request => {
        this.inflight = request;
        this.inflightAction = input.action;
        started = true;
        onActivity?.(true);
        this.post({ type: 'call', id: ++this.id, input });
      }, signal);
      this.assertAuthorized();
      return result;
    } finally {
      this.inflight = undefined;
      this.inflightAction = undefined;
      if (started) onActivity?.(false);
    }
  }

  async layout(size?: { width: number; height: number }) {
    if (this.boundary.kind !== 'attached') return this.scope.layout(size);
  }

  assertAuthorized() {
    if (this.closed || !this.authorized()) {
      this.close();
      throw new Error('Playwright preview permission ended');
    }
  }

  private async clearOutput() {
    if (this.cleaning) return;
    this.cleaning = true;
    let path: string | undefined;
    try {
      path = await this.output;
      if (path) await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (error) {
      if (path) console.warn(`Could not clean up Playwright preview output at ${path}: ${String(error)}`);
    } finally { this.finish(); }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.lifetime.abort();
    clearTimeout(this.leaseTimeout);
    const error = new Error('Playwright preview permission ended');
    this.started?.reject(error);
    this.inflight?.reject(error);
    this.scope.close();
    if (this.resumeThrottling && !this.guest.isDestroyed()) this.guest.setBackgroundThrottling(true);
    if (this.child) this.child.kill();
    else void this.clearOutput();
    this.ended();
  }
}
