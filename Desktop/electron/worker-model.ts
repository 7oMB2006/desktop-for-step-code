import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { WorkerExecution } from './worker-tasks';
import { workerLimits, workerTools } from './worker-protocol';

export interface WorkerAccount {
  id: string;
  channel: 'plan' | 'api' | 'fixture';
  endpoint: string;
  key: string;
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

// Never proxy a client-controlled URL, headers or model. A lease is usable
// only during this runtime's current turn, including every streaming read.
export async function workerModelLease(model: string, account: () => WorkerAccount | undefined,
  request: (url: string, init: RequestInit) => Promise<Response>) {
  const token = randomBytes(32).toString('hex');
  let live: WorkerExecution | undefined;
  let requests = 0;
  const server = createServer(async (req, res) => {
    const turn = live;
    const bound = account();
    const current = () => {
      const active = account();
      return !!turn && live === turn && turn.current() && !turn.signal.aborted
        && !!bound && active?.id === bound.id && active.channel === bound.channel && active.endpoint === bound.endpoint;
    };
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || req.headers.origin
      || req.headers.authorization !== `Bearer ${token}` || !bound || !turn || !current() || ++requests > workerLimits.modelRequestsPerTurn) {
      res.writeHead(403).end(); return;
    }
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const signal = AbortSignal.any([controller.signal, turn.signal, AbortSignal.timeout(120000)]);
    try {
      let size = 0;
      const parts: Buffer[] = [];
      for await (const chunk of req) {
        if ((size += chunk.length) > 2 * 1024 * 1024) throw new Error();
        parts.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      const allowed = workerTools(turn.worker);
      if (!current() || body.model !== model || body.stream !== true || !Array.isArray(body.messages)
        || !Array.isArray(body.tools) || body.tools.some((tool: any) => !allowed.includes(tool?.function?.name))) throw new Error();
      turn.modelRequest?.();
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
