import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { link, mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const fixture = fileURLToPath(import.meta.url);
const lifetimeMs = 10 * 60_000;
const fixtureKey = 'resident-execution-loopback-only';
export const text = content => typeof content === 'string' ? content
  : (content ?? []).map(part => part.text ?? '').join('');
export const readOptional = path => readFile(path, 'utf8').catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return undefined;
});
export const readJson = async path => {
  const raw = await readOptional(path);
  return raw === undefined ? undefined : JSON.parse(raw);
};
export const writeJson = (path, value, options) => writeFile(path, `${JSON.stringify(value)}\n`, options);
export async function writeExclusiveJson(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  let handle;
  let owned = false;
  try {
    handle = await open(temporary, 'wx');
    owned = true;
    await handle.writeFile(`${JSON.stringify(value)}\n`);
    await handle.close();
    handle = undefined;
    await link(temporary, path);
  } finally {
    try {
      if (handle) await handle.close();
    } finally {
      if (owned) await unlink(temporary);
    }
  }
}

export async function within(promise, label, timeout = 30_000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), timeout);
    })]);
  } finally { clearTimeout(timer); }
}

export async function wait(check, label, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await delay(30);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}

async function listen(server) {
  await within(new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve)),
    'loopback listen');
  return server.address().port;
}

function sse(response, id) {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const delta = (value, finish = null) => response.write(`data: ${JSON.stringify({
    id, model: 'fixture', object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: value, finish_reason: finish }],
  })}\n\n`);
  const finish = reason => {
    delta({}, reason);
    response.end('data: [DONE]\n\n');
  };
  return { delta, finish };
}

export async function fixtureModel(root, { subagentNotifications = false, imageInput = false, observeProcess } = {}) {
  const requests = new Map();
  const errors = [];
  const observerPath = observeProcess && `/fixture-process/${randomUUID()}`;
  const server = createServer(async (request, response) => {
    try {
      if (request.method === 'GET' && request.url === '/v1/models') {
        response.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[{"id":"fixture"}]}');
        return;
      }
      assert.equal(request.method, 'POST');
      assert.ok(request.url === '/v1/chat/completions' || (observerPath && request.url === observerPath));
      assert.ok(request.headers.authorization === `Bearer ${fixtureKey}`, 'Only the synthetic fixture credential is allowed');
      let raw = '';
      for await (const part of request) {
        raw += part;
        assert.ok(raw.length < 8 * 1024 * 1024, 'Fixture model request too large');
      }
      if (observerPath && request.url === observerPath) {
        const started = await observeProcess(JSON.parse(raw));
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(started));
        return;
      }
      const { messages, model, tools } = JSON.parse(raw);
      assert.equal(model, 'fixture');
      // Hidden runtime context also reaches this provider as user-role content.
      const user = messages.findLastIndex(entry => entry.role === 'user' && requests.has(text(entry.content).trim()));
      if (subagentNotifications && messages.slice(user + 1).some(entry =>
        entry.role === 'user' && /^<agent-notification lane="lane_[0-9a-f]{8}"/.test(text(entry.content).trim()))) {
        const stream = sse(response, `notice_${randomUUID()}`);
        stream.delta({ role: 'assistant', content: 'Synthetic notification processed.' });
        stream.finish('stop');
        return;
      }
      const plan = requests.get(text(messages[user]?.content).trim());
      assert.ok(plan, 'Unexpected non-fixture turn');
      const history = messages.slice(0, user).filter(entry => entry.role === 'user').map(entry => text(entry.content));
      if (plan.seed) assert.ok(history.some(entry => entry.includes(plan.seed)), 'Model did not get its own saved history');
      assert.ok(!history.some(entry => plan.peerSeed && entry.includes(plan.peerSeed)), 'Model received peer-session history');
      plan.checkHistory?.(history, tools);
      plan.checkMessages?.(messages);
      const results = messages.slice(user + 1).filter(entry => entry.role === 'tool');
      assert.equal(++plan.requests, results.length + 1, 'Unexpected model retry or repeated tool call');
      assert.ok(plan.requests <= (plan.tool ? 2 : 1));
      plan.firstRequestAt ??= performance.timeOrigin + performance.now();
      if (plan.gitBranch || plan.outsideRepository) {
        const latest = messages.map(message => text(message.content))
          .findLast(content => content.includes('Current runtime context. This snapshot supersedes'));
        const expected = plan.outsideRepository
          ? 'Git: the working directory is not inside a git repository.' : `Git branch: ${plan.gitBranch}`;
        assert.ok(latest?.split(/\r?\n/).includes(expected), 'Model did not get the expected Git context');
      }
      if (results.length) {
        assert.equal(results[0].tool_call_id, plan.id);
        plan.checkResult?.(text(results[0].content));
        if (plan.dropAfterTool) {
          plan.dropped = true;
          response.destroy();
          return;
        }
      }
      const stream = sse(response, plan.id);
      if (plan.tool && !results.length) {
        assert.ok(tools?.some(tool => tool.function?.name === plan.tool), `Expected native tool ${plan.tool}`);
        stream.delta({ role: 'assistant', tool_calls: [{
          index: 0, id: plan.id, type: 'function',
          function: { name: plan.tool, arguments: JSON.stringify(plan.args) },
        }] });
        stream.finish('tool_calls');
      } else if (plan.hold) {
        plan.started = true;
        stream.delta({ role: 'assistant', content: plan.token });
        const timer = setInterval(() => stream.delta({ content: plan.token }), 100);
        plan.finish = () => {
          assert.ok(!plan.closed, 'Cannot finish a disconnected fixture stream');
          clearInterval(timer);
          stream.finish('stop');
        };
        response.once('close', () => { clearInterval(timer); plan.closed = true; });
      } else {
        stream.delta({ role: 'assistant', content: plan.token });
        stream.finish('stop');
      }
    } catch (error) {
      errors.push(error.message);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  });
  const port = await listen(server);
  try {
    await writeJson(join(root, 'models.json'), { providers: { fixture: {
      api: 'openai-completions', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: fixtureKey,
      models: [{ id: 'fixture', name: 'Resident execution fixture', input: imageInput ? ['text', 'image'] : ['text'],
        contextWindow: 32_768, maxTokens: 1024 }],
    } } });
  } catch (error) {
    server.close();
    throw error;
  }
  return {
    errors,
    observerUrl: observerPath && `http://127.0.0.1:${port}${observerPath}`,
    plan(lane, peer, name, options) {
      const id = `call_${randomUUID().replaceAll('-', '')}`;
      const prompt = options?.prompt ?? `Resident fixture ${name} ${id}`;
      assert.ok(!requests.has(prompt), 'One fixture plan per exact user message');
      const plan = { ...options, id, prompt, requests: 0, token: `${lane.key}-${id} `, seed: lane.seed, peerSeed: peer.seed };
      requests.set(prompt, plan);
      return plan;
    },
    close() {
      server.closeAllConnections();
      return within(new Promise(done => server.close(done)), 'loopback model exit');
    },
  };
}

export function fixtureMcpDeclaration(tracks, name, version, cwd, executable = process.execPath, observerUrl) {
  return { command: executable, cwd, args: [fixture, 'mcp', tracks, name, version, ...(observerUrl ? [observerUrl] : [])] };
}

export async function seedFixtureSession(sessionRoot, cwd, name) {
  const sessionId = randomUUID();
  const seed = `SAVED_HISTORY_${name}_${randomUUID()}`;
  const sessionFile = join(sessionRoot, `${sessionId}.jsonl`);
  const timestamp = new Date().toISOString();
  const savedMessages = [
    { role: 'user', content: seed, timestamp: Date.parse(timestamp) },
    { role: 'assistant', content: [{ type: 'text', text: 'Saved fixture answer.' }], stopReason: 'stop',
      api: 'openai-completions', provider: 'fixture', model: 'fixture',
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: Date.parse(timestamp) },
  ];
  await writeFile(sessionFile, [
    { type: 'session', version: 3, cwd, id: sessionId, timestamp },
    ...savedMessages.map((message, index) => ({ type: 'message', id: `saved-${index}`,
      parentId: index === 0 ? null : 'saved-0', timestamp, message })),
    { type: 'session_info', id: 'saved-name', parentId: 'saved-1', timestamp, name },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n', { flag: 'wx' });
  return { cwd, key: sessionId, sessionId, sessionFile, seed };
}

function processBirth(nonce, port) {
  return { pid: process.pid, ppid: process.ppid, nonce, port,
    startedAt: Date.now() - Math.ceil(process.uptime() * 1000) - 2000, expiresAt: Date.now() + lifetimeMs };
}

async function observedBirth(birth, observerUrl) {
  if (!observerUrl) return birth;
  const response = await fetch(observerUrl, {
    method: 'POST', headers: { authorization: `Bearer ${fixtureKey}` }, body: JSON.stringify(birth.pid),
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200, 'Native fixture handle was not registered');
  const nativeStarted = await response.json();
  assert.match(nativeStarted, /^[1-9][0-9]*$/);
  return { ...birth, nativeStarted };
}

// Use active listener/nonce proofs as well as Windows Job membership; neither
// a stale PID file nor an unrelated process reusing the PID can pass a challenge.
function proofListener(nonce) {
  return createServer((request, response) => {
    const [first, owner, challenge, extra] = request.url?.split('/') ?? [];
    if (first !== '' || owner !== nonce || extra !== undefined || !/^[a-f0-9-]{36}$/.test(challenge ?? '')) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'cache-control': 'no-store' }).end(JSON.stringify({ pid: process.pid, nonce, challenge }));
  });
}

async function runMcp(tracks, name, version, observerUrl) {
  const nonce = randomUUID();
  const path = join(tracks, nonce);
  const listener = proofListener(nonce);
  try {
    const birth = { ...await observedBirth(processBirth(nonce, await listen(listener)), observerUrl),
      cwd: process.cwd(), name, version };
    await mkdir(path);
    await writeJson(join(path, 'mcp.json'), birth, { flag: 'wx' });
    const close = async () => {
      if (Date.now() < birth.expiresAt && await readOptional(join(path, 'release')) === undefined) return;
      process.stdin.destroy();
    };
    const timer = setInterval(() => void close().catch(error => { process.stderr.write(`${error.message}\n`); process.stdin.destroy(); }), 100);
    const input = createInterface({ input: process.stdin });
    try {
      for await (const line of input) {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) continue;
        let result;
        if (method === 'initialize') {
          result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name, version } };
        } else if (method === 'tools/list') {
          result = { tools: [{ name: 'identify', inputSchema: { type: 'object', properties: {} } }] };
        } else if (method === 'tools/call' && params.name === 'identify') {
          const pathToChild = join(path, 'child.json');
          if (!await readJson(pathToChild)) {
            const child = spawn(process.execPath, [fixture, 'child', path, nonce, ...(observerUrl ? [observerUrl] : [])],
              { stdio: 'ignore', windowsHide: true });
            child.on('error', error => { process.stderr.write(`${error.message}\n`); process.stdin.destroy(); });
            child.unref();
          }
          const child = await wait(() => readJson(pathToChild), 'fixture grandchild birth');
          const marker = await readFile('resident-marker.txt', 'utf8');
          result = { content: [{ type: 'text', text: JSON.stringify({ ...birth, child, marker }) }] };
        } else assert.fail(`Unsupported fixture MCP request: ${method}`);
        await new Promise((resolve, reject) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`,
          error => error ? reject(error) : resolve()));
      }
    } finally {
      clearInterval(timer);
      input.close();
    }
  } finally { listener.close(); }
}

async function runMcpChild(path, nonce, observerUrl) {
  const listener = proofListener(nonce);
  try {
    const birth = await observedBirth(processBirth(nonce, await listen(listener)), observerUrl);
    await writeExclusiveJson(join(path, 'child.json'), birth);
    while (Date.now() < birth.expiresAt && await readOptional(join(path, 'release')) === undefined) await delay(100);
  } finally { listener.close(); }
}

export async function challenge(member) {
  assert.ok(Number.isSafeInteger(member.pid) && member.pid > 0);
  assert.ok(Number.isSafeInteger(member.port) && member.port > 0 && member.port < 65536);
  const nonce = randomUUID();
  const response = await fetch(`http://127.0.0.1:${member.port}/${member.nonce}/${nonce}`, { signal: AbortSignal.timeout(2000) });
  assert.equal(response.ok, true);
  assert.deepEqual(await response.json(), { pid: member.pid, nonce: member.nonce, challenge: nonce });
}

if (process.argv[1] === fixture) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === 'mcp') await runMcp(...args);
  else if (mode === 'child') await runMcpChild(...args);
  else assert.fail('This is a helper for verify-resident-step-executor.mjs');
}
