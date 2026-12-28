import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { WorkerExecution } from './worker-tasks';
import { workerLimits, workerTools } from './worker-protocol';

export interface WorkerAccount {
  id: string;
  channel: 'plan' | 'api' | 'fixture' | 'custom';
  limits?: ModelLimits;
  legacyChat?: boolean;
  endpoint: string;
  key: string;
}

type Request = (url: string, init: RequestInit) => Promise<Response>;
export const fallbackLimits = { contextWindow: 65536, maxTokens: 8192, source: 'fallback' as const };
export type ModelLimits = { contextWindow: number; maxTokens: number; source: 'catalog' | 'fallback' | 'mixed' | 'configured' };

// Only use the exact bound model's raw limits. SDK catalog defaults are not
// evidence of server capacity. Keep worker-specific resource ceilings.
export async function workerModelLimits(model: string, account: WorkerAccount, request: Request,
  signal: AbortSignal): Promise<ModelLimits> {
  if (account.limits) return account.limits;
  if (account.channel === 'fixture') return fallbackLimits;
  try {
    const response = await request(`${account.endpoint}/models`, { method: 'GET', redirect: 'error', credentials: 'omit',
      headers: { authorization: `Bearer ${account.key}` }, signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) });
    if (!response.ok || !response.body) return fallbackLimits;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if ((bytes += value.length) > 1024 * 1024) return fallbackLimits;
        chunks.push(value);
      }
    } finally { await reader.cancel(); }
    const catalog = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const entries = catalog.data.filter((m: any) => m?.id === model);
    if (entries.length !== 1) return fallbackLimits;
    const { max_input_tokens: input, max_output_tokens: output } = entries[0];
    const valid = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 10000000;
    if (!valid(input) && !valid(output)) return fallbackLimits;
    const contextWindow = valid(input) ? Math.min(input, 1048576) : fallbackLimits.contextWindow;
    return { contextWindow, maxTokens: Math.min(valid(output) ? output : fallbackLimits.maxTokens,
      Math.floor(contextWindow / 2), 32768), source: valid(input) && valid(output) ? 'catalog' : 'mixed' };
  } catch { return fallbackLimits; }
}

// Only a complete, unambiguous usage event counts. Never infer tokens from
// text, SDK defaults, or a stream interrupted before its final usage event.
export function observeUsage() {
  const decoder = new TextDecoder();
  let buffer = '', invalid = false, reported: { input: number; output: number } | undefined;
  return {
    push(chunk: Uint8Array) {
      if (invalid) return;
      const frames = (buffer + decoder.decode(chunk, { stream: true })).split(/\r?\n\r?\n/u);
      buffer = frames.pop()!;
      if (buffer.length > 65536) { invalid = true; return; }
      for (const frame of frames) {
        const data = frame.split(/\r?\n/u).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n').trim();
        if (!data || data === '[DONE]') continue;
        try {
          const usage = JSON.parse(data)?.usage;
          if (usage == null) continue;
          const input = usage.prompt_tokens, output = usage.completion_tokens;
          if (reported || ![input, output].every(v => Number.isSafeInteger(v) && v >= 0 && v <= 1_000_000_000)) {
            invalid = true; return;
          }
          reported = { input, output };
        } catch { invalid = true; return; }
      }
    },
    result: () => invalid || buffer.trim() ? undefined : reported,
  };
}

// Compare whole consecutive batches, not individual files in a parallel read.
// Ignore fresh call IDs, but keep offsets, arguments and actual results.
function batchDigest(messages: any[]) {
  let i = messages.length - 1;
  while (i >= 0 && messages[i]?.role === 'tool') i--;
  const calls = messages[i]?.tool_calls;
  if (!Array.isArray(calls) || !calls.length || calls.length !== messages.length - i - 1) return;
  const batch = calls.map((call, index) => [call.function, messages[i + 1 + index].content]);
  return createHash('sha256').update(JSON.stringify(batch)).digest('hex');
}

// Never proxy a client-controlled URL, headers or model. A lease is usable
// only during this runtime's current turn, including every streaming read.
export async function workerModelLease(model: string, account: () => WorkerAccount | undefined,
  request: (url: string, init: RequestInit) => Promise<Response>) {
  const token = randomBytes(32).toString('hex');
  let live: WorkerExecution | undefined;
  let requests = 0;
  let previousBatch: string | undefined, repeats = 0, finishing = false;
  const server = createServer(async (req, res) => {
    const turn = live;
    const bound = account();
    const current = () => {
      const active = account();
      return !!turn && live === turn && turn.current() && !turn.signal.aborted
        && !!bound && active?.id === bound.id && active.channel === bound.channel && active.endpoint === bound.endpoint;
    };
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || req.headers.origin
      || req.headers.authorization !== `Bearer ${token}` || !bound || !turn || !current()) {
      res.writeHead(403).end(); return;
    }
    const ordinal = ++requests;
    if (ordinal > (turn.requestBudget ?? workerLimits.modelRequestsPerTurn)) {
      turn.limit?.('requests');
      res.writeHead(403).end(); return;
    }
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const signal = AbortSignal.any([controller.signal, turn.signal, AbortSignal.timeout(300000)]);
    try {
      let size = 0;
      const parts: Buffer[] = [];
      for await (const chunk of req) {
        if ((size += chunk.length) > 2 * 1024 * 1024) throw new Error();
        parts.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      delete body.reasoning_effort;
      if (turn.wireEffort) body.reasoning_effort = turn.wireEffort;
      const allowed = workerTools(turn.worker);
      if (!current() || body.model !== model || body.stream !== true || !Array.isArray(body.messages)
        || !Array.isArray(body.tools) || body.tools.some((tool: any) => !allowed.includes(tool?.function?.name))) throw new Error();
      if (bound.legacyChat) {
        if (body.max_completion_tokens !== undefined) body.max_tokens = body.max_completion_tokens;
        delete body.max_completion_tokens;
        delete body.store;
        for (const m of body.messages) if (m.role === 'developer') m.role = 'system';
        for (const tool of body.tools) delete tool.function.strict;
      }
      const output = body.max_completion_tokens ?? body.max_tokens;
      if (body.max_completion_tokens === 1 || body.max_tokens === 1) { turn.limit?.('context'); throw new Error(); }
      if (finishing) { turn.limit?.('tools'); throw new Error(); }
      const batch = batchDigest(body.messages);
      repeats = batch && batch === previousBatch ? repeats + 1 : 1;
      previousBatch = batch;
      const finish = repeats >= 3 ? 'repetition'
        : ordinal === (turn.requestBudget ?? workerLimits.modelRequestsPerTurn) ? 'requests' : turn.finishSoon?.();
      if (finish) {
        finishing = true;
        turn.reporting = true;
        body.tool_choice = 'none';
        body.messages.push({ role: 'user', content: `DFSC checkpoint (${finish}). Stop using tools. Report completed work, evidence, unverified items, blockers and the next recommended action. Do not claim the whole task is done. Wait for the caller to decide.` });
        turn.forcedFinish?.(finish);
      }
      turn.modelRequest?.(Number.isSafeInteger(output) && output > 0 ? output : undefined);
      const response = await request(`${bound.endpoint}/chat/completions`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${bound.key}` },
        body: JSON.stringify(body), signal, redirect: 'error', credentials: 'omit',
      });
      if (!response.ok || !response.body || !current()) throw new Error();
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      const reader = response.body.getReader();
      const usage = observeUsage();
      let total = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          if (!current() || (total += chunk.value.length) > 8 * 1024 * 1024) throw new Error();
          usage.push(chunk.value);
          if (!res.write(chunk.value)) await once(res, 'drain', { signal });
        }
      } finally { await reader.cancel(); }
      const reported = usage.result();
      if (reported && current()) turn.modelUsage?.(reported.input, reported.output);
      res.end();
    } catch {
      controller.abort();
      if (!res.headersSent) res.writeHead(502).end();
      else res.destroy();
    }
  });
  server.maxConnections = 4;
  server.requestTimeout = 15000;
  server.headersTimeout = 5000;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') { server.close(); throw new Error('worker:unavailable'); }
  return {
    model: { baseUrl: `http://127.0.0.1:${address.port}/v1`, token, model },
    begin(execution: WorkerExecution) {
      if (live || !execution.current() || !account()) throw new Error('worker:revoked');
      live = execution;
      requests = 0;
      previousBatch = undefined;
      repeats = 0;
      finishing = false;
      return () => { if (live === execution) live = undefined; };
    },
    close() {
      live = undefined;
      const closed = new Promise<void>(resolve => server.close(() => resolve()));
      server.closeAllConnections();
      return closed;
    },
  };
}
