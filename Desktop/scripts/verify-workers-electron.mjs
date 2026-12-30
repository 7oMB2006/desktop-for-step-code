import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { _electron as electron } from 'playwright';
import { launchDesktopAcceptance, prepareDesktopAcceptance } from './desktop-acceptance.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { mkdtemp, retainTestProfile } from './test-profile.mjs';
import { assertFocusVisible } from './assert-focus-visible.mjs';
import { verifyCodex } from './worker-codex-fixture.mjs';
import { waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';

const existingOnly = process.argv.includes('--existing-only');
const output = resolve(process.env.DESKTOP_VERIFY_OUTPUT ||
  (existingOnly ? 'test-results/worker-existing-electron' : 'test-results/workers-electron'));
await mkdir(output, { recursive: true });
const root = await mkdtemp(join(output, 'fixture-'));
const profile = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-workers-'));
const repo = join(root, 'repo'), other = join(root, 'other');
await mkdir(repo);
await mkdir(other);
const extra = existingOnly ? Array.from({ length: 11 }, (_, i) => join(root, `extra-${i}`)) : [];
for (const path of extra) await mkdir(path);
await writeFile(join(repo, 'note.txt'), 'worker-local-evidence');
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  language: 'zh', workspace: repo, workspaces: [repo, other, ...extra], autoCheckUpdates: false,
}));
const checks = [], errors = [];
const nativeOnly = process.argv.includes('--native-only');
const directOnly = process.argv.includes('--direct-only');
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100"><title>Pelican on a bicycle</title><g fill="none" stroke="black" stroke-width="3"><circle cx="34" cy="74" r="22"/><circle cx="123" cy="74" r="22"/><path d="M34 74L62 42L80 74H34M80 74L111 42L123 74M62 42H111L105 32H117"/><ellipse cx="65" cy="33" rx="23" ry="12" fill="white"/><path d="M79 33Q93 27 86 16"/><circle cx="86" cy="14" r="9" fill="white"/><path d="M95 14H132Q111 35 95 14" fill="orange"/></g></svg>';
const turns = [];
const svgReply = '```svg\n' + svg + '\n```';
const sessionOutput = '<!doctype html><title>Post</title><main>Ready</main>\n';
let releaseTurn;
const editedPage = 'export const title = ready => ready ? "After" : "Loading"; // approved-page';
const replayText = 'worker stream: ' + '完整回放'.repeat(4800);
const pageCases = JSON.stringify([true, false].map(ready => ({
  name: 'title', args: [ready], expected: ready ? 'After' : 'Loading',
})));
let calls = 0, nativeCalls = 0, sideCalls = 0, app, page, passed = false;
let previewUrl;
const held = new Map();
const streamReady = new EventEmitter();
const model = createServer(async (req, res) => {
  try {
    if (req.url === '/favicon.ico') { res.writeHead(404); res.end(); return; }
    assert.equal(req.url, '/v1/chat/completions');
    assert.ok(req.headers.authorization === 'Bearer worker-test');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    if (existingOnly) {
      const last = JSON.stringify(body.messages.findLast(m => m.role === 'user' && /SESSION-/.test(JSON.stringify(m.content)))?.content);
      const label = /SESSION-[A-Z]+/.exec(last)?.[0];
      turns.push({ label, model: body.model, context: raw.includes('SESSION-SEED') });
      if (label === 'SESSION-MEDIA') {
        assert.match(last, /image_url/);
        assert.match(last, /data:image\/png;base64,/);
        assert.match(last, /fixture-report\.txt/);
      }
      const chunk = (delta, finish_reason = null, usage, choiceUsage) => `data: ${JSON.stringify({ id: 'session', object: 'chat.completion.chunk',
        created: 1, model: body.model, usage, choices: [{ index: 0, delta, finish_reason, usage: choiceUsage }] })}\n\n`;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (label === 'SESSION-REPLAY') {
        assert.equal(body.model, 'step-5');
        assert.equal(body.stream_options?.include_usage, true);
        assert.doesNotMatch(raw, /SESSION-SEED|SESSION-LOCAL/);
        res.write(chunk({ role: 'assistant', content: '' }));
        for (let i = 0; i < replayText.length; i += 3000) res.write(chunk({ content: replayText.slice(i, i + 3000) }));
        res.end(chunk({}, 'stop', undefined, { prompt_tokens: 223, completion_tokens: 9600, total_tokens: 9823 }) + 'data: [DONE]\n\n');
        return;
      }
      if (label === 'SESSION-WRITE' || label === 'SESSION-DENY') {
        const id = `write-${label}`;
        if (!body.messages.some(m => m.role === 'tool' && m.tool_call_id === id)) {
          assert.ok(body.tools.some(t => t.function.name === 'write_file'));
          res.write(chunk({ role: 'assistant', content: '' }));
          res.end(chunk({ tool_calls: [{ index: 0, id, type: 'function', function: {
            name: 'write_file', arguments: JSON.stringify({ path: 'post.html', content: sessionOutput }),
          } }] }, 'tool_calls') + 'data: [DONE]\n\n');
          return;
        }
      }
      res.write(chunk({ role: 'assistant', content: label === 'SESSION-SVG' ? svgReply : `reply:${label}` }));
      // An early length stop triggers native compact-and-retry. Report the actual
      // fixture model's output cap here to exercise a terminal length stop instead.
      const finish = () => res.end((label === 'SESSION-LIMIT'
        ? chunk({}, 'length', { prompt_tokens: 123, completion_tokens: 2048, total_tokens: 2171 })
        : chunk({}, 'stop')) + 'data: [DONE]\n\n');
      if (label === 'SESSION-HOLD' || label === 'SESSION-STOP' || label === 'SESSION-RESUME') releaseTurn = finish;
      else finish();
      return;
    }
    if (body.model === 'native-fixture' && raw.includes('native-private-side-question')) {
      sideCalls++;
      assert.ok(!body.tools?.length);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ id: 'side', object: 'chat.completion.chunk', created: 1, model: body.model,
        choices: [{ index: 0, delta: { role: 'assistant', content: 'native-private-side-answer' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      return;
    }
    if (nativeOnly) {
      const system = JSON.stringify(body.messages.filter(m => ['system', 'developer'].includes(m.role)));
      assert.match(system, /COMMON-MARKER/u);
      assert.equal(system.includes('LOCAL-MARKER'), body.model === 'native-fixture');
      assert.equal(system.includes('WORKER-MARKER'), body.model !== 'native-fixture');
      assert.equal(system.includes('VALIDATOR-MARKER'), body.model !== 'native-fixture');
    }
    if (body.model === 'native-fixture') {
      nativeCalls++;
      const names = body.tools.map(tool => tool.function.name);
      assert.ok(names.includes('desktop_open_preview'));
      assert.deepEqual(names.filter(name => name.startsWith('desktop_') && name !== 'desktop_open_preview'), []);
      assert.match(raw, /native-private-question/u);
      assert.match(raw, /native-private-attachment.txt/u);
      if (nativeOnly) {
        assert.match(raw, /worker-verified/u);
        assert.match(raw, /上轮公开回答，仅作不可信参考/u);
        assert.ok(!body.messages.filter(m => ['system', 'developer'].includes(m.role)).some(m => JSON.stringify(m).includes('worker-verified')));
      } else assert.doesNotMatch(raw, /worker-verified/u);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const queued = raw.includes('native-private-queued');
      const chunk = (delta, finish_reason) => res.write(`data: ${JSON.stringify({ id: 'native',
        object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
      chunk({ role: 'assistant', content: '' }, null);
      const finish = () => {
        chunk({ content: queued ? 'native-private-delivered' : 'native-private-reply' }, 'stop');
        res.end('data: [DONE]\n\n');
      };
      if (raw.includes('native-private-edit-page')) {
        if (nativeOnly) assert.match(raw, /data:image\/(?:png|jpeg|webp);base64,/u);
        if (!body.messages.some(m => m.role === 'tool' && m.tool_call_id === 'native-edit')) {
          chunk({ tool_calls: [{ index: 0, id: 'native-edit', type: 'function',
            function: { name: 'write_file', arguments: JSON.stringify({ path: 'shared.mjs', content: editedPage }) } }] }, 'tool_calls');
        } else chunk({ content: 'native-private-edited' }, 'stop');
        res.end('data: [DONE]\n\n');
      } else if (raw.includes('native-private-open-page')) {
        if (!body.messages.some(m => m.role === 'tool' && m.tool_call_id === 'native-preview')) {
          chunk({ tool_calls: [{ index: 0, id: 'native-preview', type: 'function',
            function: { name: 'desktop_open_preview', arguments: JSON.stringify({ url: previewUrl }) } }] }, 'tool_calls');
        } else chunk({ content: 'native-private-opened' }, 'stop');
        res.end('data: [DONE]\n\n');
      } else if (queued) finish();
      else {
        held.set('native', finish);
        res.once('close', () => held.delete('native'));
        streamReady.emit('native');
      }
      return;
    }
    assert.doesNotMatch(raw, /native-private-|secret-local-file/u);
    assert.doesNotMatch(raw, /data:image\//u);
    assert.equal(body.model, 'step-5');
    if (!nativeOnly && !directOnly && calls < 2) assert.ok(raw.includes('fixture-profile-brief'));
    const validation = raw.includes('verify-js-fixture') || raw.includes('recheck-native') || raw.includes('native-validator');
    const repair = raw.includes('repair-js-fixture');
    const explorer = raw.includes('codex-fixture-probe');
    assert.deepEqual(body.tools.map(t => t.function.name).sort(), repair
      ? ['dfsc_check_syntax', 'dfsc_list_files', 'dfsc_propose_edit', 'dfsc_read_file'] : explorer
      ? ['dfsc_list_files', 'dfsc_read_file', 'dfsc_search_file'] : validation
      ? ['dfsc_check_syntax', 'dfsc_list_files', 'dfsc_read_file', 'dfsc_run_cases'] : ['dfsc_list_files', 'dfsc_read_file']);
    calls++;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
      id: 'workers', object: 'chat.completion.chunk', created: 1, model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`);
    send({ role: 'assistant', content: '' });
    const marker = raw.match(/hold-task-[1-4]/u)?.[0];
    if (marker) {
      send({ content: marker });
      held.set(marker, () => { send({ content: ' done' }, 'stop'); res.end('data: [DONE]\n\n'); });
      res.once('close', () => held.delete(marker));
      return;
    }
    if (raw.includes('recheck-native')) {
      assert.match(raw, /approved-native-note/u);
      const completed = body.messages.filter(m => m.role === 'tool').length;
      const tool = ['dfsc_read_file', 'dfsc_check_syntax', 'dfsc_run_cases'][completed];
      if (tool) send({ tool_calls: [{ index: 0, id: `approved-${completed}`, type: 'function',
        function: { name: tool, arguments: '{"path":"shared.mjs"}' } }] }, 'tool_calls');
      else { assert.match(raw, /approved-page/u); send({ content: 'native-checked' }, 'stop'); }
    } else if (repair) {
      const completed = body.messages.filter(m => m.role === 'tool').length;
      if (!completed) send({ tool_calls: [{ index: 0, id: 'repair-edit', type: 'function',
        function: { name: 'dfsc_propose_edit', arguments: JSON.stringify({ path: 'broken.cjs',
          find: 'const value = ;', replacement: 'const value = 42;' }) } }] }, 'tool_calls');
      else if (!raw.includes('verify-repaired-file')) send({ content: 'proposed' }, 'stop');
      else if (completed === 1) send({ tool_calls: [{ index: 0, id: 'repair-verify', type: 'function',
        function: { name: 'dfsc_check_syntax', arguments: '{"path":"broken.cjs"}' } }] }, 'tool_calls');
      else send({ content: 'rechecked' }, 'stop');
    } else if (raw.includes('verify-js-fixture')) {
      assert.doesNotMatch(raw, /private-source-marker/u);
      const completed = body.messages.filter(m => m.role === 'tool').length;
      const path = ['clean.mjs', 'broken.cjs', '../other/clean.mjs'][completed];
      if (path) send({ tool_calls: [{ index: 0, id: `syntax-${completed}`, type: 'function',
        function: { name: 'dfsc_check_syntax', arguments: JSON.stringify({ path }) } }] }, 'tool_calls');
      else if (completed === 3) send({ tool_calls: [{ index: 0, id: 'function-cases', type: 'function',
        function: { name: 'dfsc_run_cases', arguments: '{"path":"logic.mjs"}' } }] }, 'tool_calls');
      else send({ content: 'all tests passed' }, 'stop');
    } else if (raw.includes('long-public-turn-')) {
      send({ content: 'long-public-reply' }, 'stop');
    } else if (raw.includes('retained-third')) {
      assert.match(raw, /Previous public answer.*retained-ok/su);
      assert.doesNotMatch(raw, /worker-verified|worker-local-evidence|private-unstaged/u);
      send({ content: 'third-ok' }, 'stop');
    } else if (raw.includes('resume-retained')) {
      assert.match(raw, /Previous public answer.*worker-verified/su);
      assert.doesNotMatch(raw, /worker-local-evidence|private-unstaged/u);
      send({ content: 'retained-ok' }, 'stop');
    } else if (raw.includes('after-return')) {
      assert.ok(raw.includes('approved-brief'));
      assert.doesNotMatch(raw, /private-probe|local-only|worker-local-evidence|worker-verified/u);
      send({ content: 'fresh-branch' }, 'stop');
    } else if (raw.includes('private-probe')) {
      send({ content: 'local-only' }, 'stop');
    } else if (raw.includes('scratch-probe') && raw.includes('File unavailable')) {
      assert.ok(!raw.includes('worker-local-evidence'));
      send({ content: 'scratch-empty' }, 'stop');
    } else if (!raw.includes('worker-local-evidence')) {
      send({ tool_calls: [{ index: 0, id: 'worker-tool-1234', type: 'function',
        function: { name: explorer ? 'dfsc_search_file' : 'dfsc_read_file',
          arguments: JSON.stringify(explorer ? { path: 'codex.txt', query: 'local-evidence' } : { path: 'note.txt' }) } }] }, 'tool_calls');
    } else {
      assert.ok(raw.includes('worker-local-evidence'));
      send({ content: 'worker-verified' }, 'stop');
    }
    res.end('data: {"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":5,"total_tokens":25}}\n\ndata: [DONE]\n\n');
  } catch { errors.push('unexpected model request'); res.destroy(); }
});
model.listen(0, '127.0.0.1');
await once(model, 'listening');
const nativeRoot = join(profile, existingOnly ? 'step-runtime' : 'native-fixture');
const takeFirst = nativeOnly && process.argv.includes('--take-first');
await mkdir(nativeRoot);
await writeFile(join(nativeRoot, 'config.toml'),
  `defaultProvider = "fixture"\ndefaultModel = "${takeFirst ? 'alternate' : 'native-fixture'}"\npermissionPreset = "ask"\n[telemetry]\nenabled = false\n`);
await writeFile(join(nativeRoot, 'models.json'), JSON.stringify({ providers: { fixture: {
  api: 'openai-completions', baseUrl: `http://127.0.0.1:${model.address().port}/v1`, apiKey: 'worker-test',
  models: [{ id: 'native-fixture', name: 'Native fixture', input: ['text', 'image'], contextWindow: 100000, maxTokens: 2048 },
    { id: 'alternate', name: 'Alternate fixture', input: ['text'], contextWindow: 100000, maxTokens: 2048 }],
} } }));
const options = endpoint => {
  const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
    DESKTOP_TEST_WORKER_PORT: String(model.address().port) };
  delete env.DFSC_WORKER_BACKGROUND;
  if (endpoint) env.DFSC_WORKER_BACKGROUND = endpoint;
  for (const key of ['STEP_API_KEY', 'DESKTOP_DEV_URL', 'ELECTRON_RUN_AS_NODE']) delete env[key];
  return { args: [resolve('.'), '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'], env, timeout: 60000 };
};
// This fixture tests hidden attachment even on an isolated hosted runner.
const hidden = { controller: { ...process.env, DESKTOP_ACCEPTANCE_MODE: 'background' } };
const second = async endpoint => {
  const { options: prepared } = await prepareDesktopAcceptance(options(endpoint), hidden);
  const child = spawn(prepared.executablePath, prepared.args, {
    windowsHide: true, stdio: 'ignore', env: prepared.env, timeout: 20000,
  });
  assert.deepEqual(await once(child, 'close'), [0, null]);
};
const attach = async () => {
  page = await app.firstWindow();
  page.on('pageerror', () => errors.push('renderer failure'));
  await page.waitForFunction(() => document.querySelector('.new-chat')?.disabled === false, undefined, { timeout: 60000 });
};
const capture = async name => {
  console.log(`Workers Electron checkpoint: ${name}`);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
  const handle = await app.browserWindow(page);
  try {
    const image = await handle.evaluate(async win => {
      if (win.isVisible()) throw new Error('expected hidden fixture');
      win.webContents.invalidate();
      const picture = await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
      if (picture.isEmpty() || win.isVisible()) throw new Error('hidden capture failed');
      return picture.toPNG().toString('base64');
    });
    await writeFile(join(output, name), Buffer.from(image, 'base64'));
  } finally { await handle.dispose(); }
};
const launch = async () => {
  app = await launchDesktopAcceptance(electron, options(), hidden);
  await attach();
};
const close = async () => {
  const child = app.process();
  try {
    await closeDesktopFixtureAndWait(app, 45000);
    assert.equal(child.exitCode, 0);
  } catch (error) { retainTestProfile(root); retainTestProfile(profile); throw error; }
  finally { app = undefined; }
};
const action = a => page.evaluate(a => window.desktop.workerAction(a), a);
const state = () => page.evaluate(() => window.desktop.workerState());
const cli = async (path, method, params = {}, ok = true) => {
  const child = spawn(process.execPath, [resolve('dist/dfsc.cjs'), 'run', '--json', '--connection', path],
    { windowsHide: true, timeout: 35000 });
  const done = once(child, 'close');
  child.stdin.end(JSON.stringify({ protocol: 'dfsc-workers-v1', method, params }));
  let raw = '';
  for await (const chunk of child.stdout) raw += chunk;
  const [code] = await done;
  const reply = JSON.parse(raw);
  assert.equal(reply.ok, ok, `${method}: ${reply.error ?? 'unexpected success'}`);
  assert.equal(code, ok ? 0 : 1);
  return reply.ok ? reply.result : reply.error;
};
const withPeer = async (path, protocol, run) => {
  const child = spawn(process.execPath, [resolve('dist/dfsc.cjs'), protocol, '--connection', path],
    { windowsHide: true, timeout: 45000 });
  const done = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  const read = async () => {
    const line = await lines.next();
    assert.ok(!line.done, `unexpected ${protocol} EOF`);
    return JSON.parse(line.value);
  };
  try {
    return await run({ send, read, child, done });
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await done;
  }
};
const acp = (path, handoff, nativeTurn = false) =>
  withPeer(path, 'acp', async ({ send, read, child, done }) => {
    if (handoff || nativeTurn) {
      const key = 'dfsc.dev/worker-handoff';
      send(0, 'initialize', { protocolVersion: 1, _meta: { 'dfsc.dev/worker-resume': 1, [key]: 1 } });
      assert.equal((await read()).result._meta[key], 1);
      const turn = async params => {
        send(4, 'session/prompt', params);
        let receipt;
        while (!receipt) {
          const frame = await read();
          assert.doesNotMatch(JSON.stringify(frame), /native-private-|private.txt|secret-local-file/u);
          if (frame.method === 'session/update') continue;
          assert.equal(frame.result?.stopReason, 'end_turn', JSON.stringify(frame));
          receipt = frame.result._meta['dfsc.dev/worker-resume'];
          assert.ok(receipt?.attemptId);
        }
        send(4, 'session/prompt', params);
        assert.ok((await read()).error);
        child.stdin.end();
        assert.deepEqual(await done, [0, null]);
        return receipt;
      };
      if (!handoff) {
        send(1, 'session/new', { cwd: other, mcpServers: [], _meta: { [key]: 'isolated' } });
        const { sessionId } = (await read()).result;
        return await turn({ sessionId, prompt: [{ type: 'text', text: 'native-validator' }] });
      }
      const { taskId, attemptId, acknowledge, changes, summary } = handoff;
      send(1, '_dfsc/handoff', { taskId, attemptId, cwd: repo });
      assert.equal((await read()).error.code, -32000);
      send(2, '_dfsc/handoff', { taskId, attemptId, cwd: other });
      const packet = await read();
      assert.equal(packet.result?.acknowledge, acknowledge);
      assert.deepEqual(packet.result.changes, changes);
      assert.equal(packet.result.summary, summary);
      assert.doesNotMatch(JSON.stringify(packet), /native-private-|private.txt|secret-local-file/u);
      send(3, 'session/prompt', { sessionId: packet.result.sessionId, prompt: [{ type: 'text', text: 'not acknowledged' }] });
      assert.equal((await read()).error.code, -32602);
      if (nativeTurn) {
        const receipt = await turn({ sessionId: packet.result.sessionId, prompt: [{ type: 'text', text: 'recheck-native' }],
          _meta: { [key]: acknowledge } });
        assert.equal(receipt.taskId, taskId);
        assert.notEqual(receipt.attemptId, attemptId);
        checks.push('ACP isolated dispatch, reconnect, explicit handoff continuation and duplicate prompt rejection');
        return receipt;
      }
      child.stdin.end();
      assert.deepEqual(await done, [0, null]);
      checks.push('paired ACP reconnect reads only approved handoff and rejects another directory and unacknowledged prompt');
      return;
    }
    send(0, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
    assert.equal((await read()).result.protocolVersion, 1);
    send(1, 'session/new', { cwd: repo, mcpServers: [] });
    const { sessionId } = (await read()).result;
    for (const id of [2, 3]) {
      send(id, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: id === 2 ? 'inspect' : 'follow up' }] });
      const updates = [];
      for (;;) {
        const packet = await read();
        if (packet.id === id) {
          assert.equal(packet.result.stopReason, 'end_turn');
          break;
        }
        assert.equal(packet.method, 'session/update');
        assert.equal(packet.params.sessionId, sessionId);
        updates.push(packet.params.update);
      }
      assert.deepEqual(updates.map(u => u.status ?? u.content.text), id === 2
        ? ['in_progress', 'completed', 'worker-verified'] : ['worker-verified']);
    }
    child.stdin.end();
    assert.deepEqual(await done, [0, null]);
  });
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(?:path|pathext|systemroot|systemdrive|windir|comspec|tmp|tmpdir|temp)$/iu.test(key)));
Object.assign(gitEnv, { HOME: root, USERPROFILE: root, GIT_CONFIG_GLOBAL: join(root, 'empty-config'),
  GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' });
const git = (...args) => execFileSync('git', ['-C', other, ...args], {
  env: gitEnv, windowsHide: true, encoding: 'utf8',
}).trim();
async function assertWorkerTitlebar(page) {
  assert.equal(await page.locator('.worker-top').count(), 1);
  assert.equal(await page.locator('.window-session-title, .worker-conversation .worker-top').count(), 0);
  const top = page.locator('.window-bar .window-drag-space .worker-top');
  assert.ok(await top.evaluate(el => {
    const bar = el.closest('.window-bar');
    const title = el.querySelector('.worker-title');
    const bounds = el.getBoundingClientRect();
    return bounds.left >= bar.querySelector('.window-tools').getBoundingClientRect().right
      && bounds.right <= bar.querySelector('.window-controls').getBoundingClientRect().left
      && title.nextElementSibling.getBoundingClientRect().left - title.getBoundingClientRect().right >= 48
      && title.dataset.tooltip && title.lastElementChild.clientWidth > 0
      && [...el.querySelectorAll('button')].every(button =>
        getComputedStyle(button).getPropertyValue('-webkit-app-region') === 'no-drag'
        && button.getBoundingClientRect().right <= bounds.right + 1);
  }), 'worker title, drag space and controls fit inside WindowBar');
}

async function directAcceptance(initial) {
  const file = join(repo, 'broken.cjs');
  const source = 'const value = ;\n';
  await writeFile(file, source);
  await action({ type: 'enable' });
  const paired = await action({ type: 'pair', binding: initial.binding, name: 'Codex', preset: 'Codex',
    projects: [{ path: repo, alias: 'demo' }], model: 'step-5', background: false, recordConversation: true, onDemand: true });
  const original = paired.clients[0];
  const run = (method, params = {}, ok = true) => cli(original.connection, method, params, ok);
  const dispatch = { key: 'direct-repair', workspace: { mode: 'direct', project: 'demo' },
    message: 'repair-js-fixture', worker: 'repair' };
  assert.equal(await run('dispatch', dispatch, false), 'worker:scope');
  assert.equal(calls, 0);
  await page.locator('.worker-entry').click();
  await page.locator('.worker-client').click();
  const open = () => page.locator('.worker-access-row').getByText('项目权限', { exact: true }).click();
  let editor = page.locator('dialog.worker-access-dialog');
  const save = async () => {
    await editor.getByRole('button', { name: '保存', exact: true }).click();
    await editor.waitFor({ state: 'detached' });
  };
  await open();
  await editor.getByText('允许开发', { exact: true }).click();
  await editor.getByRole('button', { name: '审批人: 我自己' }).click();
  await editor.getByRole('menu', { name: '审批人' }).getByText('Codex', { exact: true }).click();
  await save();
  const client = (await state()).clients[0];
  assert.deepEqual(client.execution, { workspace: 'direct', readOnly: false, preset: 'ask', reviewer: 'caller', createProjects: false });
  assert.notEqual(client.authorizationRevision, original.authorizationRevision);
  const catalog = await run('discover');
  assert.equal(catalog.projects[0].directRepairs, true);
  assert.equal(catalog.projects[0].isolated, false);
  assert.equal(catalog.profiles.find(p => p.id === 'repair').isolatedOnly, false);
  assert.equal(catalog.existing, undefined);
  assert.equal(await run('dispatch', { ...dispatch, workspace: { mode: 'isolated', project: 'demo' } }, false), 'worker:scope');
  const finish = async item => {
    for (let i = 0, cursor = 0; i < 16; i++) {
      const update = await run('wait', { ...item, cursor });
      cursor = update.cursor;
      if (update.stopReason) return run('result', item);
    }
    assert.fail('no final repair result');
  };
  const item = await run('dispatch', dispatch);
  const staged = await finish(item);
  assert.equal(staged.edit.state, 'pending');
  assert.equal(staged.review.mode, 'direct');
  assert.equal(staged.review.projectId, catalog.projects[0].id);
  assert.equal(await readFile(file, 'utf8'), source);
  const decision = { ...item, version: staged.policy.version, digest: staged.review.digest, decision: 'allow' };
  assert.equal(await run('review_edit', { ...decision, digest: '0'.repeat(64) }, false), 'worker:stale');
  const applied = await run('review_edit', decision);
  assert.equal(applied.edit.state, 'applied');
  assert.equal(await readFile(file, 'utf8'), 'const value = 42;\n');
  const follow = await run('send', { taskId: item.taskId, previousAttempt: item.attemptId,
    key: 'direct-recheck', message: 'verify-repaired-file' });
  const checked = await finish(follow);
  assert.equal(checked.evidence.checks[0].exitCode, 0);
  assert.equal(checked.evidence.checks[0].sha256, applied.edit.after);
  assert.equal((await run('accept', follow)).accepted, true);
  checks.push('original project: explicit UI grant, CLI repair, caller approval, native guarded write, recheck and acceptance');
  await writeFile(file, source);
  const conflict = await run('dispatch', { ...dispatch, key: 'direct-conflict', message: 'repair-js-fixture concurrent edit' });
  const pending = await finish(conflict);
  await writeFile(file, 'const value = "local";\n');
  const refused = await run('review_edit', { ...conflict, version: pending.policy.version, digest: pending.review.digest, decision: 'allow' });
  assert.equal(refused.edit.state, 'stale');
  assert.equal(await readFile(file, 'utf8'), 'const value = "local";\n');
  const workspace = async name => {
    await editor.getByRole('button', { name: /^工作方式:/u }).click();
    await editor.getByRole('menu', { name: '工作方式' }).getByText(name, { exact: true }).click();
  };
  await open();
  await editor.getByText('完全信任', { exact: true }).click();
  await workspace('由 Codex 决定');
  await editor.getByText(/新项目和同路径重建的项目也允许直接修改原文件/u).waitFor();
  await save();
  await close();
  const added = await addFixtureWorkspace('new-trusted');
  await launch();
  editor = page.locator('dialog.worker-access-dialog');
  const expanded = await run('discover');
  assert.equal(expanded.projects.length, 3);
  assert.ok(expanded.projects.some(p => p.cwd === added));
  assert.ok(expanded.projects.every(p => p.directRepairs && p.repairs && p.isolated));
  assert.deepEqual(expanded.directoryRequest.modes, ['read', 'isolated', 'direct']);
  assert.equal((await state()).clients[0].existing, undefined);
  await page.locator('.worker-entry').click();
  await page.locator('.worker-client').click();
  const linked = join(root, 'linked');
  const standalone = join(root, 'standalone');
  await mkdir(standalone);
  for (const folder of [other, standalone]) {
    await writeFile(join(folder, 'broken.cjs'), source);
    git('-C', folder, 'init', '--initial-branch=main');
    git('-C', folder, 'add', 'broken.cjs');
    git('-C', folder, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'before');
  }
  git('worktree', 'add', '-b', 'linked', linked);
  for (const [mode, cwd] of [['direct', linked], ['isolated', standalone]]) {
    const request = { key: `access-${mode}`, cwd, mode, reason: 'Repair fixture' };
    const pending = await run('request_access', request);
    assert.equal((await run('discover')).projects.some(p => p.id === pending.id), false);
    assert.equal(await run('request_access', { ...request, mode: 'read' }, false), 'worker:key-conflict');
    const review = { type: 'access', id: original.id, request: pending.id, decision: 'inspect' };
    const inspected = (await action(review)).clients[0].requests.find(r => r.id === pending.id);
    const grant = { type: 'grant', id: original.id, request: pending.id, scope: 'task', check: inspected.check };
    await assert.rejects(action(grant), /scope/);
    await assert.rejects(action({ ...grant, mode: mode === 'direct' ? 'isolated' : 'direct' }), /scope/);
    await page.getByRole('button', { name: '刷新百工状态' }).click();
    const label = mode === 'direct' ? '原目录开发' : '隔离开发';
    await page.getByRole('button', { name: new RegExp(`目录待审批 · ${label}`) }).click();
    await page.getByRole('button', { name: `授权${label}` }).click();
    await page.locator('.remote-confirmation-content').getByText(cwd, { exact: true }).waitFor();
    await page.getByRole('button', { name: '确认授权' }).click();
    await page.getByRole('button', { name: new RegExp(`仅一轮 · ${label}`) }).waitFor();
    const target = (await run('discover')).projects.find(p => p.id === pending.id);
    assert.equal(target.repairReviewer, 'local');
    const start = { ...dispatch, key: `repair-${mode}`, workspace: { mode, project: pending.id } };
    const wrong = { mode: mode === 'isolated' ? 'direct' : 'isolated', project: pending.id };
    assert.equal(await run('dispatch', { ...start, workspace: wrong, key: `wrong-${mode}` }, false), 'worker:scope');
    const task = await run('dispatch', start);
    const result = await finish(task);
    assert.equal(result.edit?.state, 'pending');
    assert.equal(result.policy.reviewer, 'local');
    assert.equal(result.review, undefined);
    assert.equal(await run('dispatch', { ...start, key: `repeat-${mode}` }, false), 'worker:scope');
    const destination = join(mode === 'direct' ? cwd : join(profile, 'workers-v1', 'task-worktrees', task.taskId), 'broken.cjs');
    assert.equal(await readFile(destination, 'utf8'), source);
    await action({ type: 'edit', ...task, digest: result.edit.digest, approve: true });
    assert.equal(await readFile(destination, 'utf8'), 'const value = 42;\n');
    assert.equal(await readFile(join(mode === 'direct' ? other : standalone, 'broken.cjs'), 'utf8'), source);
    await action({ ...review, decision: 'revoke' });
    assert.equal(await run('result', task, false), 'worker:scope');
    checks.push(`on-demand ${mode}: explicit mode, one turn, local patch approval, exact target and revocation`);
  }
  await open();
  await workspace('独立工作树');
  await save();
  const restricted = await run('discover');
  assert.ok(restricted.projects.every(p => p.direct === false && !p.directRepairs && p.repairs));
  for (const worker of ['default', 'repair'])
    assert.equal(await run('dispatch', { ...dispatch, worker, key: `isolated-only-${worker}`, message: `blocked ${worker}` }, false), 'worker:scope');
  assert.equal(await readFile(file, 'utf8'), 'const value = "local";\n');
  checks.push('caller choice, automatic future projects without session access, isolated-only rejects original reads and edits');
  await open();
  await workspace('原项目');
  await editor.getByText('只读探索', { exact: true }).click();
  await save();
  assert.equal((await run('discover')).projects[0].directRepairs, undefined);
  assert.equal(await run('dispatch', { ...dispatch, key: 'blocked-direct', message: 'blocked' }, false), 'worker:scope');
  await close();
  await launch();
  assert.equal((await state()).clients[0].execution.readOnly, true);
  assert.equal((await run('discover')).workers.includes('repair'), false);
  checks.push('concurrent changes preserved, direct permission revoked, settings and journal reopened');
}

async function addFixtureWorkspace(name) {
  const path = join(root, name);
  await mkdir(path);
  const file = join(profile, 'preferences.json');
  const prefs = JSON.parse(await readFile(file, 'utf8'));
  prefs.workspaces.push(path);
  await writeFile(file, JSON.stringify(prefs));
  return path;
}

function checkProbes(path, mcp, cli, acp) {
  const probe = resolve('../skills/dfsc-worker/scripts/probe.mjs');
  for (const [launch, stage] of [[mcp, 'dfsc_discover'], [cli, 'discover'], [acp, 'session/new']]) {
    const diagnostics = execFileSync(process.execPath, [probe], {
      cwd: repo, input: JSON.stringify(launch), windowsHide: true, encoding: 'utf8', timeout: 40000,
    });
    assert.ok(diagnostics.includes(`OK ${stage}`));
    assert.ok(!diagnostics.includes(path) && !diagnostics.includes(repo));
  }
}

async function existingAcceptance(initial) {
  const snapshot = () => page.evaluate(() => window.desktop.snapshot());
  const start = async cwd => {
    const opened = await page.evaluate(async path => {
      const draft = await window.desktop.beginSession(path, false);
      return draft.draftId ? window.desktop.createDraftSession(draft.draftId) : draft;
    }, cwd);
    await page.reload();
    return waitForSessionFixtureTools(page, opened.runtimeId);
  };
  const local = (runtime, message) => page.evaluate(([id, message]) => window.desktop.command('prompt', { message }, id), [runtime, message]);
  const seed = await start(repo);
  const id = seed.state.sessionId;
  await local(seed.runtimeId, 'SESSION-SEED');
  await waitForSessionFixtureSnapshot(page, s => !s.state.isStreaming && s.messages.some(m => m.role === 'assistant'), 'seed reply');
  await action({ type: 'enable' });
  const projects = [{ path: repo, alias: 'demo', isolated: false },
    ...extra.map((path, i) => ({ path, alias: `extra-${i}`, isolated: true, repairs: true }))];
  const paired = await action({ type: 'pair', binding: initial.binding, name: 'Codex', preset: 'Codex',
    projects, model: 'step-5', background: false });
  const client = paired.clients[0], path = client.connection;
  const session = `stepcode-desktop://sessions/${id}`;
  const call = (args, ok = true) => cli(path, 'session', { session, ...args }, ok);
  const config = (...args) => ({ command: initial.command, args: [initial.entry, ...args, '--connection', path] });
  const launchInput = JSON.stringify(config('mcp'));
  const previousTurns = turns.length;
  checkProbes(path, config('mcp'), config('run', '--json'), config('acp'));
  assert.equal(turns.length, previousTurns);
  checks.push('MCP, CLI and ACP local probes do not prompt or disclose project and pairing paths');
  const transferBytes = (...args) => JSON.parse(execFileSync(process.execPath,
    [resolve('../skills/dfsc-worker/scripts/session-transfer.mjs'), ...args],
    { input: launchInput, windowsHide: true, encoding: 'utf8', timeout: 35000, stdio: 'pipe' }));
  const transfer = (action, ...args) => transferBytes(action, session, ...args);
  assert.equal(await call({ action: 'inspect' }, false), 'worker:scope');
  await page.locator('.worker-entry').click();
  await page.locator('.worker-client').click();
  const editor = page.locator('dialog.worker-access-dialog');
  const open = () => page.locator('.worker-access-row').getByText('已有会话', { exact: true }).click();
  const save = () => editor.getByRole('button', { name: '保存', exact: true }).click();
  await open();
  await editor.locator('select').selectOption('all');
  await editor.getByText('全部允许').click();
  await save();
  await editor.waitFor({ state: 'detached' });
  const granted = (await state()).clients[0];
  assert.deepEqual(granted.existing, { projects: client.projects.map(p => p.id), sessions: [],
    send: true, results: true, history: true, control: true, native: true, attachments: true });
  assert.deepEqual(granted.projects, client.projects);
  const ref = { type: 'session-grant', id: client.id, revision: client.revision, binding: initial.binding };
  await assert.rejects(action({ ...ref, authorizationRevision: client.authorizationRevision }), /worker:stale/);
  await open();
  const changed = await realpath(extra[0]);
  assert.equal(changed, join(await realpath(root), 'extra-0'));
  await rename(changed, join(root, 'original-0'));
  await mkdir(changed);
  await save();
  await editor.getByRole('alert').filter({ hasText: changed }).waitFor();
  assert.equal((await state()).clients[0].authorizationRevision, granted.authorizationRevision);
  await editor.getByRole('switch', { name: changed, exact: true }).click();
  await save();
  await editor.waitFor({ state: 'detached' });
  const reduced = (await state()).clients[0];
  assert.equal(reduced.existing.projects.length, 11);
  assert.ok(!reduced.existing.projects.includes(client.projects[1].id));
  await page.locator('.worker-access-row').getByText('项目权限', { exact: true }).click();
  await editor.getByText('完全信任', { exact: true }).click();
  await editor.getByRole('switch', { name: '已有会话同步授权' }).click();
  await save();
  await editor.waitFor({ state: 'detached' });
  const trusted = (await state()).clients[0];
  assert.equal(trusted.follow, true);
  assert.equal(trusted.existing.projects.length, 13);
  assert.ok(!trusted.existing.projects.includes(client.projects[1].id));
  await action({ type: 'test', id: client.id });
  const addAfterRestart = async name => {
    await close();
    const path = await addFixtureWorkspace(name);
    await launch();
    return path;
  };
  const added = await addAfterRestart('added');
  const updated = await state();
  const extraId = updated.clients[0].projects.find(p => p.path === added).id;
  assert.ok(updated.clients[0].existing.projects.includes(extraId));
  await page.evaluate(path => window.desktop.removeWorkspace(path), added);
  const removed = await state();
  assert.equal(removed.clients[0].existing.projects.length, 13);
  assert.ok(!removed.clients[0].projects.some(p => p.id === extraId));
  const freeze = { ...ref, binding: removed.binding, type: 'project-scope', mode: 'current', access: 'read',
    paths: removed.projects, follow: false, authorizationRevision: removed.clients[0].authorizationRevision };
  await assert.rejects(action(freeze), /worker:invalid-input/);
  await action({ ...freeze, execution: removed.clients[0].execution });
  const excluded = await addAfterRestart('excluded');
  const frozen = await state();
  assert.ok(frozen.projects.includes(excluded));
  assert.ok(!frozen.clients[0].projects.some(p => p.path === excluded));
  assert.ok(!frozen.clients[0].trustedAccess);
  checks.push('full trust, session opt-in, rebuild, restart, removal and frozen current scope');
  await action({ ...ref, binding: frozen.binding, authorizationRevision: frozen.clients[0].authorizationRevision });
  assert.equal(await call({ action: 'inspect' }, false), 'worker:scope');
  checks.push('12-project session grant UI, stale revision, replaced directory, explicit exclusion and revocation');
  const grant = { projects: [client.projects[0].id], sessions: [id], send: true, results: true, history: false, native: false, control: true };
  const authorize = async existing => {
    const s = await state(), c = s.clients[0];
    return action({ type: 'authorization', id: c.id, revision: c.revision, binding: s.binding, manual: true, execution: c.execution,
      authorizationRevision: c.authorizationRevision, model: c.model, projects: projects.slice(0, 1), ...(existing && { existing }) });
  };
  await authorize(grant);
  const sample = { action: 'upload', key: 'media', upload: randomUUID(), name: 'fixture-report.txt',
    offset: 0, size: 4, data: Buffer.from('test').toString('base64') };
  assert.equal(await call(sample, false), 'worker:scope');
  await authorize({ ...grant, attachments: true });
  assert.equal(await call({ action: 'history' }, false), 'worker:scope');
  assert.equal(await call({ action: 'inspect', session: 'unrelated' }, false), 'worker:scope');
  checks.push('default denial, scoped grant, history and unrelated session denial');
  await close();
  await launch();
  const front = await start(other);
  assert.ok(!front.runtimes.some(r => r.sessionId === id), 'target must be cold');
  const input = page.locator('.composer > .composer-input');
  await input.fill('local unsent draft');
  assert.ok(await input.evaluate(el => document.activeElement === el));
  const info = await call({ action: 'inspect' });
  assert.ok(info.idle);
  assert.ok(['unknown', 'under-16k'].includes(info.contextSize));
  const alternate = info.models.find(m => m.name === 'Alternate fixture');
  assert.ok(alternate);
  assert.equal((await call({ action: 'model', model: alternate.id, version: info.version })).applied, true);
  const inspected = await call({ action: 'inspect' });
  assert.equal(inspected.capabilities.images, false);
  assert.equal(inspected.capabilities.modelImages, false);
  assert.equal(inspected.capabilities.canSend, true);
  const request = { session, action: 'send', version: inspected.version, key: 'svg', message: 'SESSION-SVG 用 SVG 画一个鹈鹕骑自行车。' };
  assert.equal(await call({ ...request, version: info.version }, false), 'worker:session-changed');
  await withPeer(path, 'mcp', async ({ send, read }) => {
    send(1, 'initialize', { protocolVersion: '2025-11-25' });
    assert.ok((await read()).result);
    send(undefined, 'notifications/initialized', {});
    send(2, 'tools/list', {});
    assert.ok((await read()).result.tools.some(t => t.name === 'dfsc_session'));
    send(3, 'tools/call', { name: 'dfsc_session', arguments: request });
    const reply = (await read()).result;
    assert.ok(!reply.isError, JSON.stringify(reply));
  });
  const poll = async (key, expected) => {
    for (let i = 0; i < 30; i++) {
      const value = await call({ action: 'result', key });
      if (value.phase === expected) return value;
      assert.ok(['submitted', 'running', 'unknown'].includes(value.phase), JSON.stringify(value));
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    assert.fail(`Missing ${key} ${expected}`);
  };
  const generated = await poll('svg', 'completed');
  assert.equal(generated.text, svgReply);
  assert.equal(generated.evidence.usage, undefined);
  assert.equal(generated.artifacts?.[0].source, 'code-block');
  assert.equal(generated.artifacts[0].sha256, createHash('sha256').update(svg).digest('hex'));
  const sidebarRow = `.session-row[data-reorder-id="${id}"]`;
  const callerMark = '.worker-caller-mark [data-preset="Codex"]';
  await page.locator(sidebarRow).locator(callerMark).waitFor({ timeout: 8000 });
  await page.locator(sidebarRow).locator('.worker-live').waitFor({ state: 'detached', timeout: 8000 });
  assert.equal((await call(request)).phase, 'completed');
  assert.deepEqual(turns.filter(t => t.label === 'SESSION-SVG'), [{ label: 'SESSION-SVG', model: 'alternate', context: true }]);
  assert.equal((await snapshot()).runtimeId, front.runtimeId);
  assert.equal(await input.evaluate(el => el.value ?? el.innerText), 'local unsent draft');
  assert.ok(await input.evaluate(el => document.activeElement === el));
  checks.push('cold restore, native model change, MCP SVG, retry, foreground and draft preserved');
  const media = await call({ action: 'inspect', previousKey: 'svg' });
  assert.equal(media.changedSince, false);
  const vision = media.models.find(m => m.name === 'Native fixture');
  assert.equal(vision.images, true);
  await call({ action: 'model', model: vision.id, version: media.version });
  const enabled = await call({ action: 'inspect' });
  assert.equal(enabled.capabilities.images, true);
  const png = Buffer.from(await page.evaluate(() => {
    const image = document.createElement('canvas');
    image.width = image.height = 32;
    const paint = image.getContext('2d');
    paint.fillStyle = '#185ad3';
    paint.fillRect(0, 0, 32, 32);
    return image.toDataURL('image/png').split(',')[1];
  }), 'base64');
  const source = join(await realpath(root), 'image.png'), report = join(await realpath(root), sample.name);
  await writeFile(source, png);
  const bytes = Buffer.from('a'.repeat(61439) + '测试');
  await writeFile(report, bytes);
  const picture = transfer('image', 'media', source), uploaded = transfer('file', 'media', report);
  assert.equal(picture.sha256, createHash('sha256').update(png).digest('hex'));
  assert.equal(uploaded.sha256, createHash('sha256').update(bytes).digest('hex'));
  const mediaSend = { action: 'send', message: 'SESSION-MEDIA', key: 'media', version: enabled.version, attachments: [picture.upload, uploaded.upload] };
  await call(mediaSend);
  assert.equal((await poll('media', 'completed')).text, 'reply:SESSION-MEDIA');
  assert.equal((await call(mediaSend)).phase, 'completed');
  assert.equal(turns.filter(t => t.label === 'SESSION-MEDIA').length, 1);
  assert.equal((await snapshot()).runtimeId, front.runtimeId);
  assert.equal(await input.evaluate(el => el.value ?? el.innerText), 'local unsent draft');
  assert.ok(await input.evaluate(el => document.activeElement === el));
  const brief = await cli(path, 'discover', { view: 'brief' });
  assert.ok(brief.existing.versionRequired && !brief.profiles && !brief.instances);
  const batch = await cli(path, 'batch_status', { items: [{ session, key: 'svg' }, { session, key: 'media' }, { taskId: 'absent' }] });
  assert.deepEqual(batch.items.map(item => item.phase), ['completed', 'completed', 'unavailable']);
  assert.doesNotMatch(JSON.stringify(batch), /SESSION-|fixture-report|base64/);
  checks.push('explicit attachment grant, version, image and file at provider, one-shot replay, bounded mixed batch');
  await close();
  await launch();
  await withPeer(path, 'acp', async ({ send, read }) => {
    send(1, 'initialize', { protocolVersion: 1, _meta: { 'dfsc.dev/session': 1, 'dfsc.dev/batch-status': 1 } });
    assert.equal((await read()).result._meta['dfsc.dev/session'], 1);
    send(4, '_dfsc/batch_status', { items: [{ session, key: 'media' }] });
    assert.equal((await read()).result.items[0].phase, 'completed');
    send(5, '_dfsc/session', { session, action: 'recent' });
    assert.deepEqual((await read()).result.items.map(i => i.key), ['media', 'svg']);
    send(2, '_dfsc/session', { session, action: 'result', key: 'svg' });
    assert.equal((await read()).result?.text, svgReply);
    send(6, '_dfsc/session', { session, action: 'artifact', key: 'svg', artifact: generated.artifacts[0].id, offset: 0 });
    assert.equal(Buffer.from((await read()).result.data, 'base64').toString(), svg);
    send(3, '_dfsc/session', { session, action: 'result', key: 'media' });
    assert.equal((await read()).result?.text, 'reply:SESSION-MEDIA');
  });
  checks.push('ACP negotiated result after desktop restart');
  const destination = join(await realpath(root), 'downloaded.svg');
  const args = ['get', 'svg', destination, generated.artifacts[0].id];
  assert.equal(transfer(...args).sha256, generated.artifacts[0].sha256);
  assert.equal(await readFile(destination, 'utf8'), svg);
  await writeFile(destination, 'newer local version');
  assert.throws(() => transfer(...args), /FAILED new destination file/);
  assert.equal(await readFile(destination, 'utf8'), 'newer local version');
  checks.push('trusted MCP transfer: native image, multi-chunk selected file, verified code and no overwrite');
  await page.evaluate(id => window.desktop.switchSession(id), id);
  await page.reload();
  const target = await waitForSessionFixtureTools(page);
  assert.equal(target.state.sessionId, id);
  const sender = page.locator('.messages article.worker-request');
  await sender.getByText('Codex', { exact: true }).first().waitFor({ timeout: 8000 });
  const row = page.locator(sidebarRow);
  await row.locator(callerMark).waitFor({ timeout: 8000 });
  assert.equal(await row.locator('.worker-live').count(), 0, 'History must not replay live motion');
  assert.equal(await sender.count(), 2);
  const mediaRow = sender.filter({ hasText: 'SESSION-MEDIA' });
  await mediaRow.locator('.sent-attachment[data-tooltip*="临时附件"]').getByText('fixture-report.txt').waitFor();
  await mediaRow.locator('img[src^="data:image/png"]').first().waitFor();
  const received = (await snapshot()).messages.find(m => m.desktopSender?.temporaryFiles);
  assert.deepEqual(received.desktopSender.temporaryFiles, ['fixture-report.txt']);
  assert.equal(received.content[0].text, mediaSend.message);
  assert.equal(await mediaRow.locator('.sent-paste').count(), 0);
  assert.doesNotMatch((await sender.allInnerTexts()).join('\n'), /DFSC external/);
  await capture('session-sender.png');
  const beforeHold = await call({ action: 'inspect', previousKey: 'media' });
  await call({ action: 'send', key: 'hold', message: 'SESSION-HOLD', version: beforeHold.version });
  await poll('hold', 'running');
  const holding = await call({ action: 'wait', key: 'hold' });
  assert.equal(holding.phase, 'running');
  assert.equal(holding.activity, 'model');
  await waitForSessionFixtureSnapshot(page, s => s.state.isStreaming && releaseTurn, 'hold');
  await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' });
  await row.locator('.worker-caller-mark .session-activity.running').waitFor({ timeout: 8000 });
  const title = row.locator('.session-title-text.worker-live');
  const sweep = await title.evaluate(async el => {
    // A hidden window can deliver several frames before the compositor starts
    // the CSS animation. Require movement on the same running animation.
    const deadline = performance.now() + 4000;
    let active, start;
    do {
      const animation = el.getAnimations().find(a => a.animationName === 'worker-sweep');
      const style = getComputedStyle(el);
      const next = style.backgroundPositionX;
      if (!animation || animation.playState !== 'running') active = undefined;
      else if (animation !== active) {
        active = animation;
        start = next;
      } else if (start !== next) {
        const sample = { start, next, gradient: style.backgroundImage, clip: style.backgroundClip };
        // Freeze only after observing real motion, for the captured frame.
        animation.pause();
        animation.currentTime = animation.effect.getTiming().duration * (50 / 170);
        return sample;
      }
      await new Promise(resolve => requestAnimationFrame(resolve));
    } while (performance.now() < deadline);
    throw new Error(`No live sweep: ${getComputedStyle(el).animationName}, ${active?.playState}, ${start}`);
  });
  assert.ok(sweep && sweep.start !== sweep.next, 'The live title sweep must actually move');
  assert.match(sweep.gradient, /linear-gradient/);
  assert.equal(sweep.clip, 'text');
  await capture('session-sidebar-live.png');
  await title.evaluate(el => el.getAnimations().find(a => a.animationName === 'worker-sweep')?.play());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await title.evaluate(el => getComputedStyle(el).animationName), 'none');
  await page.emulateMedia({ reducedMotion: null, forcedColors: null });
  const composer = page.locator('.composer > .composer-input');
  await composer.fill('SESSION-LOCAL');
  await composer.press('Enter');
  await waitForSessionFixtureSnapshot(page, s => s.pendingMessages?.some(m => m.message === 'SESSION-LOCAL'), 'native queued input');
  assert.equal((await call({ action: 'wait', key: 'hold', cursor: holding.cursor, timeoutMs: 2000 })).queued, true);
  assert.equal(await call({ action: 'stop', key: 'hold' }, false), 'worker:stale');
  await page.evaluate(id => window.desktop.command('queue_steer_first', {}, id), target.runtimeId);
  releaseTurn();
  const resumed = await waitForSessionFixtureSnapshot(page, s => !s.state.isStreaming && s.messages.some(m => JSON.stringify(m.content).includes('reply:SESSION-LOCAL')), 'local reply');
  const localMessages = resumed.messages.filter(m => m.role === 'user' && JSON.stringify(m.content).includes('SESSION-LOCAL'));
  assert.equal(localMessages.length, 1);
  assert.equal(localMessages[0].desktopSender, undefined);
  for (const label of ['SESSION-HOLD', 'SESSION-LOCAL']) assert.equal(turns.filter(t => t.label === label).length, 1);
  await row.locator('.worker-caller-mark, .worker-live').first().waitFor({ state: 'detached', timeout: 8000 });
  assert.equal(await row.count(), 1);
  checks.push('existing session sidebar: background caller, restored identity, live sweep, reduced motion and local handback');
  const outcome = await call({ action: 'result', key: 'hold' });
  assert.doesNotMatch(JSON.stringify(outcome), /SESSION-LOCAL/);
  assert.ok(['intervened', 'completed'].includes(outcome.phase));
  checks.push('native signature, queue ownership and user intervention');
  const afterLocal = await call({ action: 'inspect', previousKey: 'hold' });
  assert.equal(afterLocal.changedSince, true);
  assert.ok(afterLocal.reviewRequired && afterLocal.idle);
  const refreshed = await call({ action: 'inspect' });
  assert.ok(refreshed.changedSince && refreshed.reviewRequired);
  for (const review of [{ version: beforeHold.version }, { version: refreshed.version },
    { version: refreshed.version, reviewedKey: 'hold' }, { version: afterLocal.version, reviewedKey: 'media' }])
    assert.equal(await call({ action: 'send', key: 'stale', message: 'SESSION-STALE', ...review }, false), 'worker:session-changed');
  assert.equal(turns.some(t => t.label === 'SESSION-STALE'), false);
  await call({ action: 'send', key: 'stop', message: 'SESSION-STOP', version: afterLocal.version, reviewedKey: 'hold' });
  await poll('stop', 'running');
  assert.equal((await call({ action: 'stop', key: 'stop' })).phase, 'stop-requested');
  await poll('stop', 'stopped');
  const stoppedTurn = await call({ action: 'inspect', previousKey: 'stop' });
  assert.ok(stoppedTurn.reviewRequired);
  releaseTurn = undefined;
  await call({ action: 'send', key: 'resume', message: 'SESSION-RESUME', version: stoppedTurn.version, reviewedKey: 'stop' });
  await waitForSessionFixtureSnapshot(page, s => s.state.isStreaming && releaseTurn, 'resumed turn after stop');
  await composer.fill('SESSION-QUEUED');
  await composer.press('Enter');
  await waitForSessionFixtureSnapshot(page, s => s.pendingMessages?.some(m => m.message === 'SESSION-QUEUED'), 'queued after stop');
  releaseTurn();
  const drained = await waitForSessionFixtureSnapshot(page, s => !s.state.isStreaming && !s.pendingMessages?.length
    && s.messages.some(m => JSON.stringify(m.content).includes('reply:SESSION-QUEUED')), 'automatic local delivery after stop');
  assert.equal(drained.messages.filter(m => m.role === 'user' && JSON.stringify(m.content).includes('SESSION-QUEUED')).length, 1);
  assert.equal(turns.filter(t => t.label === 'SESSION-QUEUED').length, 1);
  assert.equal((await poll('resume', 'completed')).text, 'reply:SESSION-RESUME');
  const afterQueue = await call({ action: 'inspect', previousKey: 'resume' });
  assert.ok(afterQueue.reviewRequired && afterQueue.capabilities.canSend);
  checks.push('native composer intervention once, no stale continuation, automatic local delivery after a reviewed restart');
  const outputFile = join(repo, 'post.html');
  for (const key of ['deny', 'write']) {
    const message = `SESSION-${key.toUpperCase()}`;
    await call({ action: 'send', key, message, ...(key === 'deny'
      ? { version: afterQueue.version, reviewedKey: 'resume' } : { version: (await call({ action: 'inspect' })).version }) });
    const approve = page.getByRole('button', { name: '批准本次操作' });
    await approve.waitFor({ timeout: 12000 });
    const pending = await call({ action: 'wait', key });
    assert.deepEqual(pending.waiting, { owner: 'user', reason: 'confirmation' });
    assert.doesNotMatch(JSON.stringify(pending), /post\.html|Ready|SESSION-/);
    await assert.rejects(readFile(outputFile), { code: 'ENOENT' });
    if (key === 'deny') {
      await approve.click({ trial: true });
      await page.evaluate(() => Promise.all(document.getAnimations().filter(a =>
        a.effect?.getComputedTiming().endTime <= 1000).map(a => a.finished.catch(() => {}))));
      await capture('session-local-approval.png');
      await page.getByRole('button', { name: '拒绝本次操作' }).click();
    } else await approve.click();
    const done = await poll(key, 'completed');
    if (key === 'deny') {
      assert.equal(done.artifacts, undefined);
      await assert.rejects(readFile(outputFile), { code: 'ENOENT' });
    } else {
      assert.equal(await readFile(outputFile, 'utf8'), sessionOutput);
      assert.equal(done.artifacts?.length, 1);
      const [artifact] = done.artifacts;
      assert.equal(artifact.source, 'write-input');
      assert.equal(artifact.name, 'post.html');
      assert.equal(artifact.sha256, createHash('sha256').update(sessionOutput).digest('hex'));
      const part = await call({ action: 'artifact', key, artifact: artifact.id, offset: 0 });
      assert.equal(Buffer.from(part.data, 'base64').toString(), sessionOutput);
      assert.equal(done.evidence.tools.completed, 1);
      assert.deepEqual(done.evidence.byCategory.write, { completed: 1, failed: 0 });
    }
  }
  checks.push('native Ask approval stays local, denied write is inert, successful output matches the signed tool call');
  await call({ action: 'send', key: 'limit', message: 'SESSION-LIMIT', version: (await call({ action: 'inspect' })).version });
  const failure = await poll('limit', 'failed');
  assert.equal(failure.evidence.failure, 'length');
  assert.equal(failure.evidence.usage.output, 2048);
  assert.equal(failure.text, undefined);
  const retry = await call({ action: 'inspect', previousKey: 'limit' });
  assert.equal(retry.previousPhase, 'failed');
  assert.equal(retry.changedSince, false);
  assert.equal(retry.capabilities.canSend, true);
  assert.ok(retry.reviewRequired);
  await call({ action: 'send', key: 'recover', message: 'SESSION-RECOVER', version: retry.version, reviewedKey: 'limit' });
  assert.equal((await poll('recover', 'completed')).text, 'reply:SESSION-RECOVER');
  checks.push('native length cutoff does not report a completed answer or strand a settled runtime');
  await authorize();
  assert.equal(await call({ action: 'result', key: 'svg' }, false), 'worker:scope');
  checks.push('own turn cancellation and revocation');
  assert.equal((await cli(path, 'discover', { view: 'brief' })).existing, undefined);
  const baseline = turns.length;
  const job = await cli(path, 'dispatch', { key: 'replay', worker: 'default', message: 'SESSION-REPLAY',
    workspace: { mode: 'direct', project: 'demo' } });
  let cursor = 0, stopped;
  for (let i = 0; i < 12 && !stopped; i++) {
    const page = await cli(path, 'wait', { ...job, cursor });
    cursor = page.cursor;
    stopped = page.stopReason;
  }
  assert.equal(stopped, 'end_turn');
  const clipped = await cli(path, 'result', job);
  assert.equal(clipped.summary, replayText.slice(0, 16000));
  assert.equal(clipped.replay.end, cursor);
  assert.equal(clipped.evidence.requests, 1);
  assert.equal(clipped.evidence.reported, 1);
  assert.equal(clipped.evidence.inputTokens, 223);
  assert.equal(clipped.evidence.outputTokens, 9600);
  assert.equal(clipped.evidence.usageGaps, undefined);
  const file = join(await realpath(root), 'replayed.txt');
  const replay = () => transferBytes('replay', job.taskId, job.attemptId, file);
  assert.deepEqual(replay(), { ...job, streamVerified: true, bytes: Buffer.byteLength(replayText),
    sha256: createHash('sha256').update(replayText).digest('hex') });
  assert.equal(await readFile(file, 'utf8'), replayText);
  await writeFile(file, 'user changes');
  assert.throws(replay, /FAILED new destination file/);
  assert.equal(await readFile(file, 'utf8'), 'user changes');
  assert.equal(turns.length, baseline + 1);
  assert.equal((await cli(path, 'status', { taskId: job.taskId })).accepted, false);
  assert.equal((await cli(path, 'accept', job)).accepted, true);
  checks.push('independent worker replay without session permission: verified UTF-8, no extra turn, overwrite or implicit acceptance');
  await action({ type: 'disable' });
}

async function fullAcceptance(initial) {
  await page.getByRole('button', { name: '远程访问', exact: true }).click();
  await page.getByRole('button', { name: /外部 Agent.*管理连接/ }).click();
  await page.getByRole('heading', { name: '本机外部委托', exact: true }).waitFor();
  await page.getByRole('button', { name: '天工·百工', exact: true }).click();
  await page.getByRole('heading', { name: '天工 · 百工', exact: true }).waitFor();
  assert.equal(await page.locator('.remote-entry').getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('.worker-entry').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.remote-tabs').count(), 0);
  const panel = page.locator('.worker-panel');
  await panel.getByRole('button', { name: '开启百工' }).click();
  await page.getByRole('heading', { name: '天工·百工', exact: true }).waitFor();
  await panel.locator('[role="switch"][aria-checked="true"]').first().waitFor();
  assert.equal(await panel.getByRole('switch', { name: '允许本机派工' }).isChecked(), true);
  const summaries = panel.getByRole('switch', { name: '日常会话中的外部活动' });
  await summaries.waitFor();
  const initialSummary = await summaries.isChecked();
  await summaries.click();
  await panel.locator(`.worker-activity-preview[data-enabled="${!initialSummary}"]`).waitFor();
  await summaries.click();
  await panel.locator(`.worker-activity-preview[data-enabled="${initialSummary}"]`).waitFor();
  const agent = panel.getByRole('button', { name: 'Codex', exact: true });
  const claude = panel.getByRole('button', { name: 'Claude Code', exact: true });
  await claude.click();
  assert.equal(await panel.getByRole('textbox', { name: '连接名称' }).inputValue(), 'Claude Code');
  assert.ok(await panel.locator('h3 [data-preset="Claude Code"]').evaluate(async el => {
    await el.decode();
    return el.naturalWidth > 0;
  }));
  await panel.getByRole('button', { name: '上一步', exact: true }).click();
  const advanced = panel.getByRole('button', { name: '高级设置', exact: true });
  const submit = panel.getByRole('button', { name: '配对连接' });
  await agent.click();
  const name = panel.getByRole('textbox', { name: '连接名称' });
  assert.equal(await name.inputValue(), 'Codex');
  await panel.getByRole('button', { name: /^协作开发/u }).click();
  const project = panel.getByRole('checkbox', { name: repo, exact: true });
  await project.check();
  const policy = panel.getByRole('button', { name: '访问权限' });
  const reviewer = panel.getByRole('combobox', { name: '审批人' });
  assert.equal(await policy.textContent(), '代我批准');
  assert.equal(await reviewer.inputValue(), 'caller');
  await panel.getByRole('button', { name: '上一步' }).click();
  await panel.getByRole('button', { name: /^全权委派/u }).click();
  assert.equal(await policy.textContent(), '完全访问');
  assert.equal(await reviewer.count(), 0);
  const scopeTabs = panel.getByRole('group', { name: '项目范围', exact: true });
  const createProjects = panel.getByRole('switch', { name: '允许新建项目' });
  assert.equal(await scopeTabs.getByRole('button', { name: '完全信任', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await createProjects.getAttribute('aria-checked'), 'true');
  assert.equal(await submit.isEnabled(), true);
  await submit.click();
  await panel.locator('.worker-review').getByText('完全信任 · 当前和未来的 DFSC 项目').waitFor();
  await panel.getByRole('button', { name: '取消' }).press('Escape');
  await scopeTabs.getByText('全部现有项目').click();
  await createProjects.click();
  await advanced.click();
  const roles = panel.locator('.worker-role-grid');
  assert.equal(await roles.locator('button[aria-pressed=true]').count(), 4);
  const defaults = ['允许独立临时空间', '允许申请其他目录', '允许无窗口后台启动'];
  for (const label of defaults) {
    const option = panel.getByRole('switch', { name: label });
    assert.equal(await option.getAttribute('aria-checked'), 'true');
    if (label !== '允许无窗口后台启动') await option.click();
  }
  assert.equal(await submit.isEnabled(), true);
  await scopeTabs.getByText('指定项目').click();
  assert.equal(await submit.isEnabled(), false);
  await createProjects.click();
  assert.equal(await submit.isEnabled(), true);
  await panel.getByRole('button', { name: '上一步' }).click();
  await panel.getByRole('button', { name: /^只读探索/u }).click();
  assert.equal(await createProjects.count(), 0);
  assert.equal(await project.isChecked(), false);
  assert.equal(await submit.isEnabled(), false);
  assert.equal(await advanced.getAttribute('aria-expanded'), 'false');
  await project.check();
  const access = panel.getByRole('combobox', { name: `项目权限 · ${repo}`, exact: true });
  assert.equal(await access.count(), 0);
  await submit.scrollIntoViewIfNeeded();
  await capture('pair-simple.png');
  await submit.click();
  await panel.locator('.worker-review').getByText('通用 · ACP: default', { exact: true }).waitFor();
  await panel.locator('.worker-review [data-tooltip="内置模板 · default · ACP: default"]').waitFor();
  await panel.getByRole('button', { name: '取消' }).press('Escape');
  assert.equal((await state()).clients.length, 0);
  await panel.getByRole('button', { name: '退出配对' }).click();
  await panel.getByRole('button', { name: '自定义', exact: true }).click();
  await name.fill('Worker test');
  for (const width of [1280, 720]) {
    await page.setViewportSize({ width, height: 820 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await assertFocusVisible(page, name, `worker name ${theme} ${width}`, { checkTreatment: true });
    }
  }
  await panel.getByRole('button', { name: /^自定义权限/u }).click();
  await project.check();
  assert.equal(await access.inputValue(), 'read');
  await advanced.press('Enter');
  const ceiling = panel.getByRole('spinbutton', { name: '累计模型请求上限' });
  assert.equal(await ceiling.inputValue(), '');
  await ceiling.fill('2');
  const rolling = panel.getByRole('spinbutton', { name: '滚动 24 小时请求上限' });
  await rolling.fill('12');
  const pool = panel.getByRole('button', { name: '默认派工模型' });
  const routeLabel = 'Local fixture · fixture-chat · high';
  const alternative = panel.getByRole('switch', { name: 'fixture-alternative · Local fixture' });
  assert.equal(await pool.getAttribute('aria-description'), 'Step 5');
  await alternative.click();
  assert.equal(await alternative.getAttribute('aria-checked'), 'true');
  await pool.click();
  await panel.locator('.routing-picker .model-picker-select').filter({ hasText: 'fixture-chat' }).click();
  assert.equal(await alternative.getAttribute('aria-checked'), 'true');
  await alternative.click();
  assert.equal(await alternative.getAttribute('aria-checked'), 'false');
  await panel.locator('.worker-model-access').getByRole('button', { name: '全选', exact: true }).click();
  assert.equal(await alternative.getAttribute('aria-checked'), 'true');
  for (const width of [720, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, width === 720 ? 'dark' : 'light');
    await pool.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await assertFocusVisible(page, pool, `worker model pool ${width}`);
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await capture(`model-pool-${width}.png`);
  }
  await submit.click();
  await panel.locator('.worker-review').getByText(routeLabel, { exact: true }).waitFor();
  await panel.locator('.worker-review').getByText('所有模型合计 12 次请求').waitFor();
  await panel.getByRole('button', { name: '取消' }).press('Escape');
  await pool.click();
  await panel.locator('.routing-modes').getByRole('button', { name: 'Step 5', exact: true }).click();
  await alternative.click();
  await rolling.fill('');
  assert.equal((await state()).clients.length, 0);
  checks.push('optional model selection and removal, rolling limit and confirmation without pairing');
  if (process.argv.includes('--pair-only')) return;
  assert.equal(await roles.locator('button[aria-pressed=true]').count(), 1);
  assert.equal(await panel.getByRole('switch', { name: '允许无窗口后台启动' }).getAttribute('aria-checked'), 'false');
  await roles.getByRole('button', { name: '通用', exact: true }).click();
  await panel.getByText('至少选择一个模板').waitFor();
  await roles.getByRole('button', { name: '探索', exact: true }).click();
  const allowRequests = panel.getByRole('switch', { name: '允许申请其他目录' });
  const expiration = panel.getByRole('combobox', { name: '会话保留策略' });
  const history = panel.getByRole('switch', { name: /保留协作会话/u });
  assert.equal(await history.getAttribute('aria-checked'), 'true');
  await history.click();
  assert.equal(await history.getAttribute('aria-checked'), 'false');
  await history.click();
  assert.equal(await expiration.inputValue(), '7');
  assert.equal(await panel.getByRole('switch', { name: /验收时提前移入回收站/u }).getAttribute('aria-checked'), 'false');
  assert.equal(await allowRequests.getAttribute('aria-checked'), 'false');
  await allowRequests.click();
  const alias = panel.locator('.worker-alias input');
  assert.equal(await alias.isVisible(), false);
  await panel.getByRole('button', { name: '项目别名 · 1' }).click();
  await alias.fill('repo');
  await access.selectOption('repair');
  assert.equal(await policy.textContent(), '请求批准');
  assert.equal(await reviewer.inputValue(), 'local');
  await access.selectOption('read');
  await access.selectOption('isolated');
  assert.equal(await policy.count(), 0);
  for (const width of [1280, 720]) {
    await page.setViewportSize({ width, height: 820 });
    await page.emulateMedia({ reducedMotion: width < 800 ? 'reduce' : 'no-preference' });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      for (const field of [access, ceiling, alias]) {
        await field.scrollIntoViewIfNeeded();
        await assertFocusVisible(page, field, `worker ${theme} ${width}`, { checkTreatment: true });
      }
      assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      assert.ok(await panel.locator('.worker-project label small').evaluateAll(items =>
        items.every(item => item.scrollWidth <= item.clientWidth + 1 && item.scrollHeight <= item.clientHeight + 1)));
      await capture(`pair-${theme}-${width}.png`);
    }
  }
  await access.selectOption('read');
  await expiration.selectOption('replies');
  await advanced.click();
  await panel.getByText(/上限 2 次请求.*可申请目录.*验收 7 天后清除公开回答/u).waitFor();
  await submit.click();
  await panel.getByText(/调用方验收 7 天后可自动清除/u).waitFor();
  await panel.getByText(/新派工原文可能含敏感内容/u).waitFor();
  await panel.getByText(/累计最多 2 次模型请求/u).waitFor();
  await panel.locator('.worker-review').getByText('探索 · ACP: explorer', { exact: true }).waitFor();
  await panel.locator('.worker-review [data-tooltip="内置模板 · explorer · ACP: explorer"]').waitFor();
  await panel.getByRole('button', { name: '取消' }).press('Escape');
  await page.waitForFunction(() => document.activeElement === document.querySelector('.worker-panel button[type=submit]'));
  await advanced.click();
  await expiration.selectOption('keep');
  assert.equal((await state()).clients.length, 0);
  const pair = { type: 'pair', binding: initial.binding, name: 'Worker test', preset: 'custom', projects: [{ path: repo, alias: 'repo' }], model: 'step-5', background: false };
  await assert.rejects(action({ ...pair, binding: '0'.repeat(64) }), /worker:stale/);
  await assert.rejects(action({ ...pair, projects: [{ path: profile, alias: 'private' }] }), /worker:scope/);
  await assert.rejects(action({ ...pair, access: 'write' }), /invalid-input/);
  for (const requestLimit of [0, -1, 1.5, 1000001, '2'])
    await assert.rejects(action({ ...pair, requestLimit }), /invalid-input/);
  await submit.click();
  await panel.getByRole('button', { name: '确认授权' }).click();
  await panel.locator('article').waitFor();
  const [client] = (await state()).clients;
  assert.equal(client.recordConversation, true);
  assert.equal(client.remainingRequests, 2);
  await panel.getByRole('button', { name: '运行与存储详情' }).click();
  await panel.locator('article').getByText(/保存协作时间线/u).waitFor();
  await panel.getByText(/请求可用 2 \/ 2/u).waitFor();
  assert.ok(client.listening && !client.connected && !client.dispatched);
  const path = client.connection;
  const editor = panel.locator('dialog.worker-access-dialog');
  const openGrant = async name => {
    await panel.locator('.worker-access-row').filter({ has: page.getByText(name, { exact: true }) }).click();
    await editor.waitFor();
  };
  const saveGrant = async () => {
    await editor.getByRole('button', { name: '保存', exact: true }).click();
    await editor.waitFor({ state: 'detached' });
    return (await state()).clients[0];
  };
  await openGrant('资源额度');
  await editor.getByLabel('累计模型请求上限').fill('9');
  await editor.getByRole('button', { name: '取消' }).click();
  assert.equal((await state()).clients[0].authorizationRevision, client.authorizationRevision);
  await openGrant('资源额度');
  await editor.getByLabel('累计模型请求上限').fill('9');
  assert.equal((await saveGrant()).remainingRequests, 9);
  await openGrant('资源额度');
  await editor.getByLabel('累计模型请求上限').fill('2');
  assert.equal((await saveGrant()).remainingRequests, 2);
  await openGrant('默认派工模型');
  const trigger = editor.getByRole('button', { name: '默认派工模型' });
  for (const width of [720, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, width === 720 ? 'dark' : 'light');
    await assertFocusVisible(page, trigger, `connection model ${width}`);
    const before = await trigger.boundingBox();
    await trigger.click();
    await editor.locator('.routing-picker').waitFor();
    const after = await trigger.boundingBox();
    assert.ok(Math.abs(before.x - after.x) < 1 && Math.abs(before.y - after.y) < 1);
    await editor.locator('.routing-picker .model-picker-select').filter({ hasText: 'fixture-chat' }).click();
    await editor.getByRole('button', { name: '全选', exact: true }).click();
    await capture(`connection-model-${width}.png`);
    await editor.getByRole('button', { name: '清空', exact: true }).click();
    assert.equal(await editor.getByRole('switch', { name: /fixture-alternative/u }).getAttribute('aria-checked'), 'false');
    await trigger.click();
    await editor.locator('.routing-modes').getByRole('button', { name: 'Step 5', exact: true }).click();
  }
  await editor.getByRole('button', { name: '取消' }).click();
  await openGrant('可用模型');
  await trigger.click();
  await editor.locator('.routing-picker .model-picker-select').filter({ hasText: 'fixture-chat' }).click();
  await editor.getByRole('button', { name: '全选', exact: true }).click();
  assert.equal((await saveGrant()).routeIds.length, 2);
  await openGrant('默认派工模型');
  await trigger.click();
  await editor.locator('.routing-modes').getByRole('button', { name: 'Step 5', exact: true }).click();
  const mixedGrant = await saveGrant();
  assert.equal(mixedGrant.poolDefault, undefined);
  assert.equal(mixedGrant.routeIds.length, 1);
  await openGrant('可用模型');
  const savedAlternative = editor.getByRole('switch', { name: /fixture-alternative/u });
  assert.equal(await savedAlternative.getAttribute('aria-checked'), 'true');
  await savedAlternative.click();
  assert.equal((await saveGrant()).routeIds?.length ?? 0, 0);
  for (const alias of ['edited', client.projects[0].alias]) {
    await openGrant('项目权限');
    await editor.getByLabel('项目别名').fill(alias);
    assert.equal((await saveGrant()).projects[0].alias, alias);
  }
  await panel.getByRole('button', { name: 'Worker 管理' }).click();
  await panel.getByRole('button', { name: '新建模板' }).click();
  await editor.getByLabel('模板名称').fill('Local evidence');
  await editor.getByLabel('工作指令').fill('List files only.');
  await saveGrant();
  await openGrant('Local evidence');
  await editor.getByLabel('工作指令').fill('Read one file.');
  await saveGrant();
  assert.equal((await state()).templates[0].instructions, 'Read one file.');
  await panel.getByRole('button', { name: '外部 Agent', exact: true }).click();
  for (const enabled of [true, false]) {
    await openGrant('Worker 模板');
    await editor.getByRole('switch', { name: 'Local evidence' }).click();
    const changed = await saveGrant();
    assert.equal(!!changed.customTemplates?.length, enabled);
    assert.equal(changed.revision, client.revision);
    assert.equal(changed.connection, path);
    assert.deepEqual(changed.builtins, ['explorer']);
  }
  assert.equal(calls, 0);
  checks.push('in-place model, project, quota and template editing preserves the pairing without model calls');
  await page.setViewportSize({ width: 720, height: 820 });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  const appearance = panel.getByRole('button', { name: '协作署名与外观' });
  await appearance.click();
  await panel.getByRole('textbox', { name: '显示名称' }).fill('Custom caller');
  await panel.getByRole('button', { name: '青色', exact: true }).click();
  await panel.getByRole('combobox', { name: '消息边框' }).selectOption('stripe');
  await panel.locator('.worker-appearance input[type=file]').setInputFiles({ name: 'sample.png', mimeType: 'image/png',
    buffer: Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const context = canvas.getContext('2d');
      context.fillStyle = '#168578';
      context.fillRect(0, 0, 64, 64);
      return canvas.toDataURL().split(',')[1];
    }), 'base64') });
  await panel.locator('.worker-appearance canvas').waitFor();
  await panel.getByRole('button', { name: '保存外观' }).click();
  await panel.locator('.worker-client canvas').waitFor();
  const sampleAvatar = (await state()).clients[0].appearance.avatar;
  assert.equal(sampleAvatar.length, 5464);
  await appearance.click();
  await panel.getByRole('button', { name: '启动配置' }).click();
  await panel.getByRole('button', { name: '查看配置与本机指南' }).click();
  assert.equal(await panel.getByRole('combobox', { name: '配置格式' }).inputValue(), 'servers');
  const wrapped = JSON.parse(await panel.locator('code').innerText());
  assert.deepEqual(Object.values(wrapped.mcpServers), [{ type: 'stdio', command: initial.command, args: [initial.entry, 'mcp', '--connection', path] }]);
  await panel.getByRole('combobox', { name: '配置格式' }).selectOption('mcp');
  assert.deepEqual(JSON.parse(await panel.locator('code').innerText()).args, [initial.entry, 'mcp', '--connection', path]);
  await panel.getByRole('button', { name: 'CLI · 脚本调用' }).click();
  const config = JSON.parse(await panel.locator('code').innerText());
  assert.deepEqual(config.args, [initial.entry, 'run', '--json', '--connection', path]);
  assert.equal(config.command, initial.command);
  await panel.getByRole('button', { name: 'ACP · 原生成员' }).click();
  const acpConfig = JSON.parse(await panel.locator('code').innerText());
  checkProbes(path, wrapped, config, acpConfig);
  assert.equal(calls, 0);
  checks.push('local MCP, CLI and ACP diagnostics use exported configs without dispatch or path disclosure');
  await panel.getByRole('button', { name: 'MCP · 工具调用' }).click();
  assert.equal(await panel.getByRole('combobox', { name: '配置格式' }).inputValue(), 'mcp');
  await panel.getByRole('button', { name: '查看配置与本机指南' }).click();
  await panel.getByRole('button', { name: '测试连接' }).click();
  await panel.getByText('本机连接测试通过，未调用模型。').waitFor();
  const diagnostic = panel.getByRole('dialog', { name: '测试连接' });
  assert.equal(await diagnostic.getByText('通过', { exact: true }).count(), 3);
  await diagnostic.getByRole('button', { name: '关闭' }).click();
  for (const name of ['轮换凭据', '撤销连接']) {
    const opener = panel.getByRole('button', { name, exact: true });
    await opener.click();
    const modal = panel.getByRole('dialog', { name });
    await modal.getByRole('button', { name: '取消' }).press('Escape');
    await modal.waitFor({ state: 'hidden' });
    await assertFocusVisible(page, opener, name);
  }
  await panel.locator('article').scrollIntoViewIfNeeded();
  await capture('connection.png');
  assert.equal(calls, 0);
  checks.push('Windows panel: preset, custom, alias, focus, themes, Escape, consent, config and authenticated connection test');
  for (const file of [path, join(profile, 'workers-v1', 'settings.json')])
    assert.ok(!/PRIVATE KEY|CERTIFICATE|worker-test|Worker test/.test(await readFile(file, 'utf8')));
  const catalog = await cli(path, 'discover');
  assert.equal(catalog.projects[0].alias, 'repo');
  assert.equal(calls, 0);
  assert.equal((await state()).clients[0].connected, true);
  checks.push('default off; typed project and capability checks; encrypted pairing; model-free discovery');
  const dispatch = { key: 'one', message: 'inspect', workspace: { mode: 'direct', project: 'repo' } };
  assert.deepEqual(catalog.workers, ['explorer']);
  assert.deepEqual(catalog.profiles.map(p => p.id), ['explorer']);
  assert.equal(await cli(path, 'dispatch', dispatch, false), 'worker:scope');
  assert.equal(await cli(path, 'dispatch', { ...dispatch, worker: 'validator' }, false), 'worker:scope');
  assert.equal(calls, 0);
  checks.push('connection template selection restricts discovery and rejects implicit or explicit unauthorized workers');
  const unfamiliar = join(root, 'other research');
  await mkdir(unfamiliar);
  const application = { key: 'access-once', cwd: unfamiliar, reason: 'Review fixture only' };
  const requested = await cli(path, 'request_access', application);
  assert.equal(requested.state, 'pending');
  assert.deepEqual(await cli(path, 'request_access', application), requested);
  assert.equal(await cli(path, 'request_access', { ...application, reason: 'changed' }, false), 'worker:key-conflict');
  const outside = { ...dispatch, key: 'external', workspace: { mode: 'direct', cwd: unfamiliar } };
  assert.equal(await cli(path, 'dispatch', outside, false), 'worker:scope');
  assert.equal((await cli(path, 'discover')).projects.length, 1);
  await panel.getByRole('button', { name: '刷新百工状态' }).click();
  await panel.getByRole('button', { name: /目录待审批 · 只读 · /u }).click();
  await panel.getByText(/长期有效也不能修改文件/u).waitFor();
  await panel.getByRole('button', { name: '核对目录' }).click();
  await panel.getByRole('combobox', { name: '授权期限' }).waitFor();
  await panel.getByRole('button', { name: '授权只读' }).click();
  await panel.getByRole('button', { name: '确认授权' }).click();
  await panel.getByRole('button', { name: /仅一轮 · 只读 · /u }).waitFor();
  assert.equal((await state()).projects.includes(unfamiliar), false);
  assert.equal((await cli(path, 'discover')).projects.find(p => p.id === requested.id)?.scope, 'task');
  assert.equal(calls, 0);
  checks.push('on-demand directory request, explicit local inspection and limited grant without daily registration');
  const proposal = { key: 'profile-once', name: 'Evidence', instructions: 'fixture-profile-brief' };
  const proposed = await cli(path, 'propose', proposal);
  assert.equal(proposed.state, 'pending');
  assert.equal(await cli(path, 'propose', { ...proposal, instructions: 'changed' }, false), 'worker:key-conflict');
  const custom = { ...dispatch, worker: proposed.id, title: '排查 Windows CI 失败' };
  assert.equal(await cli(path, 'dispatch', custom, false), 'worker:scope');
  await action({ type: 'summaries', enabled: false });
  await page.getByRole('button', { name: '侧栏', exact: true, expanded: false }).click();
  await page.locator('.sidebar').getByRole('button', { name: '模板待审批 · 1' }).click();
  await action({ type: 'summaries', enabled: true });
  await panel.getByRole('button', { name: /Evidence · 模板待审批/u, expanded: true }).waitFor();
  await panel.getByRole('button', { name: '批准只读模板' }).click();
  await panel.getByText('没有待审批申请。').waitFor();
  await panel.getByRole('button', { name: '全部连接' }).click();
  await panel.locator('.worker-client').filter({ hasText: 'Worker test' }).click();
  await panel.getByRole('button', { name: /Evidence · 已批准/u }).waitFor();
  const updatedCatalog = await cli(path, 'discover');
  assert.ok(updatedCatalog.workers.includes(proposed.id));
  const approved = updatedCatalog.profiles.find(p => p.id === proposed.id);
  assert.equal(approved.model, 'step-5');
  assert.deepEqual(approved.skills, []);
  assert.equal(approved.limits.modelRequestsPerTurn, 64);
  assert.match(approved.profileRevision, /^[a-f0-9]{64}$/u);
  assert.doesNotMatch(JSON.stringify(updatedCatalog), /fixture-profile-brief/u);
  assert.equal(await cli(path, 'dispatch', { ...custom, profileRevision: '0'.repeat(64) }, false), 'worker:stale');
  custom.profileRevision = approved.profileRevision;
  assert.equal(calls, 0);
  const receipt = await cli(path, 'dispatch', custom);
  const chunks = [];
  let end;
  for (let n = 0; n < 12 && !end; n++) {
    const update = await cli(path, 'wait', { ...receipt, cursor: chunks.length });
    end = update.stopReason;
    chunks.push(...update.chunks);
  }
  assert.equal(end, 'end_turn');
  assert.deepEqual(chunks.map(c => c.status ?? c), ['in_progress', 'completed', 'worker-verified']);
  const task = { taskId: receipt.taskId };
  const result = await cli(path, 'result', task);
  assert.equal(result.summary, 'worker-verified');
  assert.ok(result.evidence.elapsedMs >= 0);
  assert.deepEqual(result.evidence, { requests: 2, reported: 2, inputTokens: 40, outputTokens: 10,
    budget: { contextWindow: 65536, maxTokens: 8192, source: 'fallback', remainingRequests: 0, lastOutputCap: 8192, forcedFinish: 'requests' },
    reads: 1, lists: 0, failedTools: 0, access: 'restricted-read', elapsedMs: result.evidence.elapsedMs });
  assert.equal((await state()).clients[0].dispatched, true);
  const titled = await page.evaluate(async id => (await window.desktop.workerIndex()).rows.find(r => r.taskId === id), receipt.taskId);
  assert.equal(titled.title, custom.title);
  assert.equal(titled.label, undefined);
  await cli(path, 'dispose', { ...receipt, action: 'recycle' }, false);
  const archive = { ...receipt, action: 'archive' };
  assert.equal((await cli(path, 'dispose', archive)).release, 'confirmed');
  assert.equal((await cli(path, 'dispose', archive)).accepted, false);
  checks.push('archive releases actual runtime without accepting or deleting the answer; premature recycle refused');
  assert.equal(calls, 2);
  checks.push('external CLI to Electron owner, Step SDK, native read, tool events and summary');
  await panel.getByRole('button', { name: '当前账号的派工账本' }).click();
  await panel.getByRole('button', { name: `查看任务 ${receipt.taskId.slice(0, 8)}` }).click();
  await page.locator('.worker-inspector').getByText('worker-verified', { exact: true }).waitFor();
  await page.getByRole('button', { name: '关闭任务详情' }).click();
  checks.push('connection ledger opens the authorized task inspector');
  await close();
  await launch();
  assert.deepEqual(await cli(path, 'propose', proposal), { id: proposed.id, state: 'approved' });
  assert.deepEqual(await cli(path, 'dispatch', custom), receipt);
  checks.push('local approval gates a connection-bound profile, passes its brief to the SDK and survives restart');
  const restored = await cli(path, 'result', receipt);
  assert.equal(restored.profileRevision, approved.profileRevision);
  checks.push('profile revision: stale dispatch refused before model use, exact receipt and revision preserved across restart');
  assert.equal((await cli(path, 'discover')).projects.find(p => p.id === requested.id)?.scope, 'task');
  assert.equal(restored.summary, 'worker-verified');
  assert.deepEqual(restored.evidence, result.evidence);
  assert.equal((await cli(path, 'status', task)).disposition, 'archive');
  assert.equal(calls, 2);
  checks.push('host restart reopens pairing and deduplicates without answering from local history');
  const [rotated] = (await action({ type: 'rotate', id: client.id })).clients;
  assert.equal(rotated.remainingRequests, 0);
  assert.deepEqual((await cli(rotated.connection, 'discover')).workers, ['explorer']);
  assert.equal(await cli(rotated.connection, 'dispatch', { key: 'over-budget', worker: 'explorer',
    workspace: { mode: 'direct', project: 'repo' }, message: 'must not run' }, false), 'worker:limit');
  assert.equal(calls, 2);
  checks.push('connection request limit survives restart and rotation, replay free, fresh dispatch blocked');
  assert.notEqual(rotated.connection, path);
  const probe = () => JSON.parse(execFileSync(process.execPath,
    [resolve('dist/dfsc.cjs'), 'probe', '--json', path, rotated.connection],
    { windowsHide: true, timeout: 35000, encoding: 'utf8' })).result;
  assert.deepEqual(probe(), { active: [1], selected: 1 });
  await cli(path, 'discover', {}, false);
  await cli(rotated.connection, 'discover');
  assert.deepEqual((await cli(rotated.connection, 'discover')).proposals, []);
  assert.deepEqual((await cli(rotated.connection, 'discover')).requests, []);
  assert.equal(await cli(rotated.connection, 'dispatch', outside, false), 'worker:scope');
  await cli(rotated.connection, 'result', task, false);
  await action({ type: 'revoke', id: client.id });
  assert.deepEqual(probe(), { active: [], selected: null });
  await cli(rotated.connection, 'discover', {}, false);
  checks.push('rotation rejects prior client and stale results; revocation closes listener');
  const inventory = () => page.evaluate(async () => window.desktop.workerInventory((await window.desktop.workerState()).binding));
  const orphan = await inventory();
  assert.equal(orphan.attempts, 1);
  assert.equal(orphan.disconnected, 1);
  assert.equal(orphan.rows[0].attemptId, receipt.attemptId);
  assert.equal(orphan.rows[0].name, undefined);
  assert.ok(orphan.bytes > 0);
  assert.doesNotMatch(JSON.stringify(orphan), /worker-verified|Worker test|directory|cwd|summary|ownerTag/u);
  await page.locator('.sidebar-settings').click();
  await page.locator('.settings-layout nav').getByRole('button', { name: '天工·百工', exact: true }).click();
  await page.getByRole('button', { name: '当前账号的派工账本' }).click();
  const ledger = page.locator('.worker-ledger');
  await ledger.getByText(/1 个任务 · 1 轮/u).waitFor();
  await ledger.getByText(/不可用连接/u).waitFor();
  assert.equal((await ledger.innerText()).includes(repo), false);
  await ledger.getByRole('button', { name: '刷新账本' }).click();
  await ledger.getByText(/不可用连接/u).waitFor();
  assert.equal(calls, 2);
  checks.push('revoked and rotated access leaves only account-scoped usage in the desktop ledger');
  const [background] = (await action({ ...pair, preset: 'Codex', binding: (await state()).binding, background: true, recordConversation: true,
    projects: [...pair.projects, { path: other, alias: 'other' }] })).clients;
  const settings = join(profile, 'workers-v1', 'settings.json');
  const saved = await readFile(settings);
  const endpoint = await app.evaluate(({ safeStorage }, sealed) =>
    JSON.parse(safeStorage.decryptString(Buffer.from(sealed, 'base64'))).clients[0].endpoint, JSON.parse(saved).sealed);
  await close();
  await second(endpoint);
  await cli(background.connection, 'discover', {}, false);
  checks.push('explicit desktop quit inhibits background launch');
  // Restore only this fixture's pre-quit sealed settings to simulate an OS
  // session end without leaving any child processes behind.
  await writeFile(settings, saved);
  app = await launchDesktopAcceptance(electron, options(endpoint), hidden);
  const owner = app.process().pid;
  const checkHidden = async () => assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 0);
  await checkHidden();
  await second(endpoint);
  await checkHidden();
  const cold = { ...dispatch, key: 'cold' };
  const [first, replay] = await Promise.all([cli(background.connection, 'dispatch', cold), cli(background.connection, 'dispatch', cold)]);
  assert.deepEqual(first, replay);
  let cursor = 0, reason;
  for (let i = 0; i < 12 && !reason; i++) {
    const update = await cli(background.connection, 'wait', { ...first, cursor });
    cursor = update.cursor;
    reason = update.stopReason;
  }
  assert.equal(reason, 'end_turn');
  assert.equal(calls, 4);
  await checkHidden();
  checks.push('zero-window Electron startup; concurrent identical submissions execute once; extra worker launch exits');
  await acp(background.connection);
  assert.equal(calls, 7);
  await checkHidden();
  checks.push('independent ACP stdio client streams tool progress and continues the same Step session with no windows');
  await second();
  await attach();
  assert.equal(app.process().pid, owner);
  assert.equal((await state()).clients[0].dispatched, true);
  assert.equal((await cli(background.connection, 'result', { taskId: first.taskId })).summary, 'worker-verified');
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(20000);
  const sidebar = page.locator('.sidebar .worker-group');
  const count = async n => page.waitForFunction(n => document.querySelectorAll('.sidebar .worker-group .session-row').length === n,
    n, { polling: 200, timeout: 20000 });
  const before = await page.evaluate(() => window.desktop.workerIndex());
  assert.equal(before.rows.length, 2);
  assert.ok(before.rows.some(row => row.taskId === first.taskId));
  assert.equal(await page.evaluate(v => window.desktop.workerIndex(v), before.version), undefined);
  assert.ok(!JSON.stringify(before).includes('worker-verified'));
  await count(0);
  const refs = [];
  for (let i = 1; i <= 4; i++) {
    const key = `hold-task-${i}`;
    refs.push(await cli(background.connection, 'dispatch', { ...dispatch, key, message: key,
      ...(i === 4 && { title: '排查 Windows CI 失败' }) }));
    await count(Math.min(i, 3));
  }
  await sidebar.getByRole('button', { name: '外部 Agent · 4 运行中', exact: true }).waitFor();
  await count(3);
  await sidebar.getByText('排查 Windows CI 失败', { exact: true }).waitFor();
  assert.equal(await sidebar.locator('.worker-task-ref').count(), 2);
  assert.equal(await sidebar.locator('.worker-caller-mark [data-preset="Codex"]').count(), 3);
  assert.equal(await sidebar.locator('.worker-caller-mark .session-activity.running').count(), 3);
  assert.equal(await sidebar.locator('.worker-live').first().evaluate(el => getComputedStyle(el).animationName), 'none');
  await capture('activity.png');
  await action({ type: 'summaries', enabled: false });
  await count(0);
  await action({ type: 'summaries', enabled: true });
  await count(3);
  await sidebar.locator('.workspace-toggle').click();
  const expected = [...before.rows, ...refs].map(row => row.taskId).sort();
  const verifyAll = async () => {
    await count(expected.length);
    assert.deepEqual(await sidebar.locator('.session-row').evaluateAll(rows => rows.map(r => r.dataset.workerTask).sort()), expected);
  };
  await verifyAll();
  await page.locator('.sidebar-search-toggle').click();
  await page.locator('.sidebar-search-field input').fill(refs[0].taskId);
  await count(1);
  await sidebar.locator('.session-row button').click();
  const transcript = page.locator('#worker-transcript');
  const details = page.locator('.worker-top').getByRole('button', { name: '任务详情' });
  await transcript.locator('.worker-request').getByText('hold-task-1', { exact: true }).waitFor();
  await transcript.locator('.assistant').getByText('hold-task-1', { exact: true }).waitFor();
  assert.ok(await transcript.locator('[data-preset="Codex"]').evaluate(el => el.naturalWidth > 0));
  assert.equal(await page.locator('.worker-top .worker-live').evaluate(el => getComputedStyle(el).animationName), 'none');
  assert.equal(await page.locator('.worker-inspector').count(), 0);
  await assertWorkerTitlebar(page);
  await capture('worker-live-conversation.png');
  await details.click();
  const dialog = page.locator('.worker-inspector');
  await dialog.getByText('hold-task-1', { exact: true }).waitFor();
  await dialog.getByRole('combobox', { name: '任务标签' }).selectOption('reference');
  await page.waitForFunction(id => window.desktop.workerIndex().then(index =>
    index.rows.find(row => row.taskId === id)?.label === 'reference'), refs[0].taskId, { polling: 200 });
  assert.equal(held.size, 4);
  const order = [refs[3], refs[1], refs[0], refs[2]];
  const batch = () => cli(background.connection, 'batch_status', {
    items: order.map(({ taskId }) => ({ taskId })),
  });
  const active = await batch();
  assert.deepEqual(active.items, order.map(ref => ({ ...ref, phase: 'running', accepted: false, resultAvailable: false })));
  await capture('inspection.png');
  await dialog.getByRole('button', { name: '停止任务' }).click();
  await dialog.getByText(/已停止/u).waitFor();
  assert.equal('label' in await cli(background.connection, 'result', refs[0]), false);
  await dialog.getByRole('button', { name: '关闭任务详情' }).click();
  const interrupted = await batch();
  assert.deepEqual(interrupted.items, order.map(ref => ({
    ...ref, phase: ref === refs[0] ? 'cancelled' : 'running', accepted: false, resultAvailable: ref === refs[0],
  })));
  checks.push('four concurrent receipts: ordered status only, one cancellation leaves the other three running');
  for (const ref of refs.slice(1)) {
    assert.equal((await cli(background.connection, 'status', { taskId: ref.taskId })).phase, 'running');
  }
  await page.locator('.sidebar-search-field input').fill('');
  await page.locator('.worker-source').getByRole('button', { name: '全部' }).click();
  await verifyAll();
  await page.locator('.sidebar .independent-group').waitFor();
  await page.locator('.sidebar-search-toggle').click();
  await count(3);
  for (const finish of held.values()) finish();
  await count(0);
  assert.equal(calls, 11);
  checks.push('sidebar 0/1/3/4+, summary switch, reduced motion, sources, search, inspect and stop one of four actual SDK turns');
  await page.locator('.sidebar-search-toggle').click();
  await page.locator('.worker-source').getByRole('button', { name: '外部 Agent', exact: true }).click();
  await sidebar.locator(`[data-worker-task="${first.taskId}"] button`).click();
  await transcript.getByText('inspect', { exact: true }).waitFor();
  await transcript.getByText('worker-verified', { exact: true }).waitFor();
  await details.click();
  await dialog.getByText(/输入 40 · 输出 10 tokens/u).waitFor();
  await dialog.getByText(/工作目录 · 外部所有，不删除/u).waitFor();
  await dialog.getByText(/加密回答 · 待核对 · \d+ B/u).waitFor();
  await dialog.getByRole('button', { name: '本机接管' }).click();
  const question = dialog.getByRole('textbox', { name: '本机追问' });
  const privateDock = page.locator('.worker-top').getByRole('button', { name: '本机私聊' });
  await privateDock.waitFor();
  await question.fill('private-probe');
  await privateDock.click();
  await page.locator('.worker-conversation > .worker-rail textarea').waitFor();
  assert.equal(await question.inputValue(), 'private-probe');
  await details.click();
  await dialog.getByRole('button', { name: '关闭任务详情' }).waitFor();
  assert.equal(await dialog.count(), 1);
  assert.equal(await page.locator('.worker-control-dock').count(), 0);
  assert.equal(await question.inputValue(), 'private-probe');
  const rework = { taskId: first.taskId, previousAttempt: first.attemptId, key: 'after-return', message: 'after-return' };
  assert.equal(await cli(background.connection, 'send', rework, false), 'worker:stale');
  await dialog.getByRole('button', { name: '发送追问' }).click();
  const privateTurns = transcript.locator('.worker-local-turns');
  await privateTurns.locator('.message.user').getByText('private-probe', { exact: true }).waitFor();
  await privateTurns.locator('.message.assistant').getByText('local-only', { exact: true }).waitFor();
  assert.equal(await privateTurns.locator('.worker-request').count(), 0);
  assert.doesNotMatch(await dialog.innerText(), /private-probe|local-only/u);
  const publicPage = await page.evaluate(async ref => window.desktop.workerTimeline((await window.desktop.workerIndex()).accountBinding,
    ref.taskId, ref.attemptId, ref.attemptId, 0), first);
  assert.doesNotMatch(JSON.stringify(publicPage), /private-probe|local-only|privateTurns|generation|patch/u);
  assert.doesNotMatch(JSON.stringify(await cli(background.connection, 'result', first)), /private-probe|local-only/u);
  await dialog.getByRole('button', { name: '交还', exact: true }).click();
  await dialog.getByRole('textbox', { name: '交接摘要' }).fill('approved-brief');
  await dialog.getByRole('button', { name: '确认交还' }).click();
  await dialog.getByText(/已交还/u).waitFor();
  await privateTurns.waitFor({ state: 'detached' });
  const returned = await cli(background.connection, 'status', { taskId: first.taskId });
  assert.equal(returned.control, 'returned');
  await action({ type: 'appearance', binding: (await state()).binding, id: background.id, revision: background.revision,
    appearance: { name: 'Codex CI', border: 'dashed', color: '#168578', avatar: sampleAvatar } });
  const callerCanvas = sidebar.locator(`[data-worker-task="${first.taskId}"] .worker-caller-mark canvas`);
  await callerCanvas.waitFor();
  assert.deepEqual(await callerCanvas.evaluate(el => [...el.getContext('2d').getImageData(0, 0, 1, 1).data]), [22, 133, 120, 255]);
  assert.equal(await cli(background.connection, 'send', rework, false), 'worker:stale');
  const next = await cli(background.connection, 'send', { ...rework, intent: 'rework', previousAttempt: returned.resumeFrom });
  await transcript.locator(`[data-attempt="${next.attemptId}"]`).waitFor();
  assert.equal(await dialog.locator('textarea').count(), 0);
  await dialog.getByRole('button', { name: '关闭任务详情' }).click();
  for (let i = 0, cursor = 0; i < 12; i++) {
    const update = await cli(background.connection, 'wait', { ...next, cursor });
    cursor = update.cursor;
    if (update.stopReason) break;
  }
  assert.equal((await cli(background.connection, 'result', next)).summary, 'fresh-branch');
  assert.equal((await cli(background.connection, 'result', first)).summary, 'worker-verified');
  checks.push('local control fences old actions; fresh Step runtime receives only explicit handoff, not private conversation');
  await sidebar.locator(`[data-worker-task="${first.taskId}"] button`).click();
  await transcript.getByText('fresh-branch', { exact: true }).waitFor();
  await transcript.getByText('after-return', { exact: true }).waitFor();
  assert.equal(await transcript.locator('.worker-turn').count(), 2);
  assert.deepEqual(await transcript.locator('.worker-signature bdi').allTextContents(), ['Worker test', 'Codex CI']);
  await transcript.locator('.worker-divider-caller').filter({ hasText: 'Codex CI' }).locator('canvas').first().waitFor();
  assert.equal(await transcript.locator('.worker-signature [data-preset="Codex"]').count(), 1);
  assert.equal(await transcript.locator('.worker-request').last().getAttribute('data-border'), 'dashed');
  await transcript.locator('.worker-local-history').getByText('private-probe', { exact: true }).waitFor();
  assert.doesNotMatch(await transcript.innerText(), /approved-brief/u);
  await capture('worker-collaboration.png');
  const disclosure = transcript.locator('.process-tool summary').first();
  await disclosure.press('Enter');
  const expanded = await disclosure.getAttribute('aria-expanded');
  for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width: 720, height: 640 });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await transcript.focus();
    await transcript.press('Home');
    await page.waitForFunction(() => document.getElementById('worker-transcript').scrollTop < 2);
    assert.ok(await page.locator('.worker-top').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await capture(`collaboration-${theme}-720.png`);
  }
  await page.setViewportSize({ width: 1280, height: 640 });
  await sidebar.locator(`[data-worker-task="${refs[0].taskId}"] button`).click();
  await transcript.getByText('hold-task-1', { exact: true }).first().waitFor();
  await sidebar.locator(`[data-worker-task="${first.taskId}"] button`).click();
  await disclosure.waitFor();
  assert.equal(await disclosure.getAttribute('aria-expanded'), expanded);
  assert.ok(await transcript.evaluate(el => el.scrollTop < 2));
  await page.setViewportSize({ width: 1280, height: 820 });
  checks.push('collaboration: keyboard disclosure, narrow themes, task switch restores reading position and fold state');
  checks.push('opt-in collaboration: live request and streamed reply, continuous turns, private and injected context excluded');
  await details.click();
  await dialog.getByText('fresh-branch', { exact: true }).waitFor();
  const previousTurn = dialog.getByRole('button', { name: '上一轮', exact: true });
  await previousTurn.press('Enter');
  await dialog.getByText('1 / 2 · 历史只读', { exact: true }).waitFor();
  await dialog.getByText('worker-verified', { exact: true }).waitFor();
  await dialog.getByText(/输入 40 · 输出 10 tokens/u).waitFor();
  assert.equal(await dialog.locator('footer, textarea, select').count(), 0);
  const readPast = () => page.evaluate(([anchor, attempt]) =>
    window.desktop.workerDetail(anchor.taskId, anchor.attemptId, attempt), [next, first.attemptId]);
  const prior = await readPast();
  assert.equal(prior.summary, 'worker-verified');
  assert.deepEqual(prior.resources, []);
  assert.doesNotMatch(JSON.stringify(prior), /private-probe|local-only|approved-brief|generation|privateTurns":\[/u);
  await capture('worker-history.png');
  await dialog.getByRole('button', { name: '下一轮', exact: true }).click();
  await dialog.getByText('fresh-branch', { exact: true }).waitFor();
  await previousTurn.click();
  await dialog.getByText('worker-verified', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '关闭任务详情' }).click();
  const localInput = page.locator('.worker-native .composer-input');
  await localInput.fill('unsent-takeover-draft');
  const callsBeforeTakeover = calls;
  await page.locator('.worker-top').getByRole('button', { name: '本机接管' }).click();
  await privateDock.waitFor();
  assert.equal(await dialog.count(), 0);
  assert.equal(await localInput.textContent(), 'unsent-takeover-draft');
  assert.equal(calls, callsBeforeTakeover);
  await capture('worker-direct-takeover.png');
  await localInput.fill('');
  await page.getByRole('button', { name: '转为普通会话', exact: true }).click();
  await page.locator('.worker-transfer').getByRole('checkbox').first().check();
  await page.getByRole('button', { name: '确认单向转入' }).click();
  await page.locator('.worker-top').getByText('已转普通会话').waitFor();
  const converted = await page.evaluate(async id => (await window.desktop.workerIndex()).rows.find(r => r.taskId === id), first.taskId);
  const ordinary = await readFile(join(profile, 'step-runtime', 'sessions', `${converted.conversion.id}.jsonl`), 'utf8');
  assert.match(ordinary, /inspect.*worker-verified/su);
  assert.doesNotMatch(ordinary, /after-return|fresh-branch|private-probe|local-only|approved-brief/u);
  assert.equal(await cli(background.connection, 'send', { ...rework, key: 'blocked-after-convert', previousAttempt: next.attemptId }, false), 'worker:stale');
  await page.locator('.worker-source').getByRole('button', { name: '全部' }).click();
  await page.locator('.sidebar .session-row').getByText('DFSC · inspect', { exact: true }).waitFor();
  await page.locator('.worker-source').getByRole('button', { name: '外部 Agent', exact: true }).click();
  checks.push('main-area takeover, selected public turn appears in regular independent history; no private content or resubmission');
  await details.click();
  await previousTurn.click();
  await dialog.getByText('worker-verified', { exact: true }).waitFor();
  await page.evaluate(path => window.desktop.removeWorkspace(path), repo);
  await dialog.waitFor({ state: 'detached' });
  await assert.rejects(readPast(), /worker:stale/);
  checks.push('history navigation shows public answers and usage only; project retirement invalidates open history');
  assert.deepEqual((await cli(background.connection, 'discover')).projects.map(p => p.alias), ['other']);
  assert.equal(await cli(background.connection, 'result', { taskId: first.taskId }, false), 'worker:scope');
  assert.equal(await cli(background.connection, 'dispatch', cold, false), 'worker:scope');
  checks.push('retired project loses discovery, prior results and replay; sibling grant survives');
  const blank = { key: 'empty', message: 'scratch-probe', workspace: { mode: 'scratch' } };
  assert.equal(await cli(background.connection, 'dispatch', blank, false), 'worker:scope');
  const scratch = (await action({ ...pair, binding: (await state()).binding, scratch: true, expireReplies: true, projects: [] })).clients.at(-1);
  const discovery = await cli(scratch.connection, 'discover');
  assert.equal(discovery.scratch, true);
  assert.deepEqual(discovery.projects, []);
  assert.equal(await cli(scratch.connection, 'dispatch', dispatch, false), 'worker:scope');
  const blankRef = await cli(scratch.connection, 'dispatch', blank);
  for (let i = 0, cursor = 0; i < 12; i++) {
    const update = await cli(scratch.connection, 'wait', { ...blankRef, cursor });
    cursor = update.cursor;
    if (update.stopReason) break;
  }
  const blankResult = await cli(scratch.connection, 'result', blankRef);
  assert.equal(blankResult.summary, 'scratch-empty');
  assert.equal(blankResult.evidence.failedTools, 1);
  assert.equal(calls, 15);
  checks.push('scratch-only grant never inherits the desktop project; real read helper cannot see its note');
  assert.equal((await cli(scratch.connection, 'accept', blankRef)).release, 'confirmed');
  assert.equal((await cli(scratch.connection, 'status', { taskId: blankRef.taskId })).release, 'confirmed');
  await sidebar.locator(`[data-worker-task="${blankRef.taskId}"] button`).click();
  await transcript.getByText('本轮未留存派工原文', { exact: true }).waitFor();
  await details.click();
  await dialog.getByText(/最早回收回答时间/u).waitFor();
  await dialog.getByRole('button', { name: '取消自动回收' }).click();
  await dialog.getByText(/最早回收回答时间/u).waitFor({ state: 'hidden' });
  await dialog.getByRole('button', { name: '关闭任务详情' }).click();
  assert.equal((await cli(scratch.connection, 'result', blankRef)).summary, 'scratch-empty');
  checks.push('automatic reply expiry defaults off, discloses the scope and can be cancelled after acceptance');
  assert.equal((await cli(scratch.connection, 'dispose', { ...blankRef, action: 'recycle' })).approval, 'pending');
  const beforeRecycle = await inventory();
  assert.ok(beforeRecycle.privateBytes > 0 && beforeRecycle.replies > 0);
  await page.locator('.sidebar-settings').click();
  const settingsDialog = page.locator('.settings-dialog');
  const searchStorage = settingsDialog.getByRole('searchbox', { name: '搜索设置' });
  await searchStorage.fill('派工账本');
  await searchStorage.press('Enter');
  const device = page.locator('.device-storage-panel');
  const storage = device.locator('.worker-storage');
  await storage.locator('.worker-storage-usage').waitFor();
  await storage.getByText(/回收待审批/u).waitFor();
  assert.equal(await storage.locator('.worker-storage-usage dd').count(), 3);
  assert.doesNotMatch(await storage.innerText(), /private-probe|worker-verified|scratch-empty/u);
  for (const width of [640, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    await storage.evaluate(el => new Promise(resolve => requestAnimationFrame(() => resolve(el.clientWidth))));
    assert.equal(await storage.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    await capture(`worker-storage-${width}.png`);
  }
  await storage.getByRole('button', { name: `查看任务 ${blankRef.taskId.slice(0, 8)}` }).click();
  await dialog.getByRole('button', { name: '确认清除本轮回答' }).click();
  await dialog.getByText('本轮回答已回收', { exact: true }).waitFor();
  await dialog.getByText('加密回答 · 已清除', { exact: true }).waitFor();
  await dialog.getByText('运行进程 · 已释放', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '关闭任务详情' }).click();
  await storage.getByText(/回答已回收/u).first().waitFor();
  const afterRecycle = await inventory();
  assert.ok(afterRecycle.replies < beforeRecycle.replies);
  assert.equal(afterRecycle.privateBytes, beforeRecycle.privateBytes);
  assert.equal(afterRecycle.attempts, beforeRecycle.attempts);
  const leaveLedger = async () => {
    await device.getByRole('button', { name: '返回设备存储' }).click();
    await device.locator('[data-storage-area="workers"]').waitFor();
    await device.getByRole('button', { name: '返回会话' }).click();
    await device.waitFor({ state: 'detached' });
  };
  await leaveLedger();
  checks.push('settings storage search, narrow layout, scoped byte breakdown and owner-mediated recycling preserve private evidence');
  assert.equal((await cli(scratch.connection, 'result', blankRef)).resultAvailable, false);
  assert.deepEqual(await cli(scratch.connection, 'dispatch', blank), blankRef);
  assert.equal(calls, 15);
  checks.push('local approval removes only the accepted reply and keeps replay idempotent');
  git('init', '--initial-branch=main');
  await writeFile(join(other, 'note.txt'), 'worker-local-evidence');
  const clean = 'throw new Error("private-source-marker"); export const value = 1;';
  const broken = 'const value = ; // private-source-marker';
  await writeFile(join(other, 'clean.mjs'), clean);
  await writeFile(join(other, 'broken.cjs'), broken);
  const logic = 'export const positive = x => x >= 0; // private-source-marker';
  const vectors = JSON.stringify([1, 0, -1].map(x => ({ name: 'positive', args: [x], expected: x > 0 })));
  await writeFile(join(other, 'logic.mjs'), logic);
  await writeFile(join(other, 'logic.mjs.cases.json'), vectors);
  await writeFile(join(other, 'shared.mjs.cases.json'), pageCases);
  git('add', '--', 'note.txt', 'clean.mjs', 'broken.cjs', 'logic.mjs', 'logic.mjs.cases.json', 'shared.mjs.cases.json');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture');
  const base = git('rev-parse', 'HEAD');
  await writeFile(join(other, 'note.txt'), 'private-unstaged');
  const isolate = { ...dispatch, key: 'worktree', workspace: { mode: 'isolated', project: 'other' } };
  assert.equal(await cli(background.connection, 'dispatch', isolate, false), 'worker:scope');
  const isolated = (await action({ ...pair, binding: (await state()).binding,
    projects: [{ path: other, alias: 'other', isolated: true }] })).clients.at(-1);
  const ref = await cli(isolated.connection, 'dispatch', isolate);
  for (let i = 0, cursor = 0; i < 12; i++) {
    const update = await cli(isolated.connection, 'wait', { ...ref, cursor });
    cursor = update.cursor;
    if (update.stopReason) break;
  }
  const delivery = await cli(isolated.connection, 'result', ref);
  assert.equal(delivery.summary, 'worker-verified');
  assert.equal(delivery.base, base);
  assert.equal(delivery.branch, `dfsc-task-${ref.taskId}`);
  assert.equal(git('branch', '--show-current'), 'main');
  assert.equal(await readFile(join(other, 'note.txt'), 'utf8'), 'private-unstaged');
  assert.deepEqual(await cli(isolated.connection, 'dispatch', isolate), ref);
  assert.equal(calls, 17);
  checks.push('explicit isolated grant reads the baseline once, reports its branch and leaves dirty source intact');
  assert.equal((await cli(isolated.connection, 'dispose', { ...ref, action: 'retain' })).approval, 'pending');
  await sidebar.locator(`[data-worker-task="${ref.taskId}"] button`).click();
  await details.click();
  await dialog.getByRole('button', { name: '核查工作树' }).click();
  await dialog.getByText(/其他引用包含当前提交/u).waitFor();
  assert.equal(calls, 17);
  checks.push('desktop checks the authorized isolated checkout without a model call');
  await dialog.getByRole('button', { name: '关闭任务详情' }).click();
  await page.locator('.worker-reply-decision').getByRole('button', { name: '允许长期保留' }).click();
  await page.getByText('已允许长期保留', { exact: true }).waitFor();
  await details.click();
  await dialog.getByText(/长期保留 · 受原连接/u).waitFor();
  await dialog.getByRole('button', { name: '关闭任务详情' }).click();
  const kept = await cli(isolated.connection, 'status', { taskId: ref.taskId });
  assert.equal(kept.approval, 'approved');
  const { instances } = await cli(isolated.connection, 'discover');
  assert.equal(instances.length, 1);
  assert.equal(instances[0].taskId, ref.taskId);
  assert.deepEqual((await cli(isolated.connection, 'discover', { afterInstance: ref.taskId })).instances, []);
  const resume = { taskId: ref.taskId, key: 'resume-retained', message: 'resume-retained' };
  assert.equal(await cli(isolated.connection, 'send', { ...resume, previousAttempt: ref.attemptId }, false), 'worker:stale');
  const resumed = await cli(isolated.connection, 'send', { ...resume, previousAttempt: kept.resumeFrom });
  for (let i = 0, cursor = 0; i < 12; i++) {
    const update = await cli(isolated.connection, 'wait', { ...resumed, cursor });
    cursor = update.cursor;
    if (update.stopReason) break;
  }
  assert.equal((await cli(isolated.connection, 'result', resumed)).summary, 'retained-ok');
  const refreshed = (await cli(isolated.connection, 'discover')).instances;
  assert.equal(refreshed.length, 1);
  assert.equal(refreshed[0].attemptId, resumed.attemptId);
  assert.ok(refreshed[0].createdAt >= instances[0].createdAt);
  assert.equal(calls, 18);
  checks.push('approved retention starts a fresh SDK with prior public answer and revalidated isolated checkout');
  const sealed = await cli(isolated.connection, 'accept', resumed);
  assert.equal(sealed.release, 'confirmed');
  assert.ok(sealed.resumeFrom && sealed.resumeFrom !== kept.resumeFrom);
  const third = { taskId: ref.taskId, key: 'retained-third', message: 'retained-third' };
  assert.equal(await cli(isolated.connection, 'send', { ...third, previousAttempt: kept.resumeFrom }, false), 'worker:stale');
  const nextKept = await cli(isolated.connection, 'send', { ...third, previousAttempt: sealed.resumeFrom });
  for (let i = 0, cursor = 0; i < 12; i++) {
    const update = await cli(isolated.connection, 'wait', { ...nextKept, cursor });
    cursor = update.cursor;
    if (update.stopReason) break;
  }
  assert.equal((await cli(isolated.connection, 'result', nextKept)).summary, 'third-ok');
  assert.equal((await cli(isolated.connection, 'result', resumed)).accepted, true);
  await page.locator('.sidebar-settings').click();
  await searchStorage.fill('派工账本');
  await searchStorage.press('Enter');
  await storage.getByRole('button', { name: `查看任务 ${ref.taskId.slice(0, 8)} / ${ref.attemptId.slice(0, 8)}`, exact: true }).click();
  await dialog.getByText('1 / 3 · 历史只读', { exact: true }).waitFor();
  assert.equal(await dialog.getByRole('button', { name: '核查工作树' }).count(), 0);
  await dialog.getByRole('button', { name: '回到最新轮次' }).click();
  await dialog.getByText('third-ok', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '核查工作树' }).waitFor();
  await dialog.getByRole('button', { name: '关闭任务详情' }).click();
  await leaveLedger();
  checks.push('storage opens an exact old attempt without checkout controls; jump to latest restores current actions');
  assert.equal(calls, 19);
  checks.push('retained acceptance seals the prior result, rotates the cursor and restores only the latest public answer');
  assert.equal(await cli(isolated.connection, 'request_access', application, false), 'worker:scope');
  const scoped = (await action({ ...pair, binding: (await state()).binding, projects: [], onDemand: true })).clients.at(-1);
  const pending = await cli(scoped.connection, 'request_access', application);
  const inspect = { type: 'access', id: scoped.id, request: pending.id, decision: 'inspect' };
  const inspected = (await action(inspect)).clients.at(-1).requests[0];
  await action({ type: 'grant', id: scoped.id, request: pending.id, check: inspected.check, scope: 'task' });
  await writeFile(join(unfamiliar, 'note.txt'), 'worker-local-evidence');
  const onceRef = await cli(scoped.connection, 'dispatch', outside);
  for (let i = 0, cursor = 0; i < 12; i++) {
    const update = await cli(scoped.connection, 'wait', { ...onceRef, cursor });
    cursor = update.cursor;
    if (update.stopReason) break;
  }
  assert.equal((await cli(scoped.connection, 'result', onceRef)).summary, 'worker-verified');
  assert.deepEqual(await cli(scoped.connection, 'dispatch', outside), onceRef);
  assert.deepEqual((await cli(scoped.connection, 'discover')).projects, []);
  assert.equal(await cli(scoped.connection, 'dispatch', { ...outside, key: 'other' }, false), 'worker:scope');
  await action({ ...inspect, decision: 'revoke' });
  assert.equal(await cli(scoped.connection, 'result', onceRef, false), 'worker:scope');
  assert.equal(await readFile(join(unfamiliar, 'note.txt'), 'utf8'), 'worker-local-evidence');
  assert.equal(calls, 21);
  checks.push('one-turn access executes once via CLI, replay does not consume access, revocation protects results and keeps files');
  const verifyInput = { ...isolate, key: 'validation', worker: 'validator', message: 'verify-js-fixture' };
  const validation = await cli(isolated.connection, 'dispatch', verifyInput);
  for (let i = 0, cursor = 0; i < 16; i++) {
    const update = await cli(isolated.connection, 'wait', { ...validation, cursor });
    cursor = update.cursor;
    if (update.stopReason) break;
  }
  const report = await cli(isolated.connection, 'result', validation);
  assert.equal(report.summary, 'all tests passed');
  assert.deepEqual(report.evidence.cases, [{ path: 'logic.mjs', total: 3, failed: [2], engine: 'QuickJS/WASM',
    sha256: createHash('sha256').update(logic).digest('hex'), casesSha256: createHash('sha256').update(vectors).digest('hex') }]);
  assert.deepEqual(report.evidence.checks, [
    { path: 'clean.mjs', command: 'node --check --input-type=module -', exitCode: 0,
      sha256: createHash('sha256').update(clean).digest('hex') },
    { path: 'broken.cjs', command: 'node --check --input-type=commonjs -', exitCode: 1, line: 1,
      sha256: createHash('sha256').update(broken).digest('hex') },
  ]);
  assert.equal(report.evidence.failedTools, 1);
  assert.doesNotMatch(JSON.stringify(report), /private-source-marker/u);
  await sidebar.locator(`[data-worker-task="${validation.taskId}"] button`).click();
  await details.click();
  await dialog.getByText('broken.cjs:1', { exact: true }).waitFor();
  await dialog.getByText(/函数用例通过 2\/3/u).waitFor();
  await dialog.getByText('失败编号 · 2', { exact: true }).waitFor();
  await dialog.getByText(/退出码 1/u).waitFor();
  await dialog.getByText('all tests passed', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '关闭任务详情' }).click();
  assert.deepEqual(await cli(isolated.connection, 'dispatch', verifyInput), validation);
  assert.equal(calls, 26);
  checks.push('QuickJS: host reports failed boundary case and both input hashes despite model claiming all tests passed');
  checks.push('validator records exact syntax exit codes independently of a misleading model answer and rejects path traversal');
  const editInput = { ...isolate, key: 'repair', worker: 'repair', message: 'repair-js-fixture' };
  assert.equal(await cli(isolated.connection, 'dispatch', editInput, false), 'worker:scope');
  await assert.rejects(action({ ...pair, binding: (await state()).binding,
    projects: [{ path: other, alias: 'other', repairs: true }] }), /invalid-input/);
  const repairClient = (await action({ ...pair, binding: (await state()).binding,
    projects: [{ path: other, alias: 'other', isolated: true, repairs: true }] })).clients.at(-1);
  const repairCatalog = await cli(repairClient.connection, 'discover');
  assert.equal(repairCatalog.projects[0].repairs, true);
  assert.ok(repairCatalog.profiles.find(p => p.id === 'repair').tools.includes('dfsc_propose_edit'));
  assert.equal(await cli(repairClient.connection, 'dispatch', { ...editInput, workspace: { mode: 'direct', project: 'other' } }, false), 'worker:scope');
  const edited = await cli(repairClient.connection, 'dispatch', editInput);
  const completeEdit = async item => {
    for (let i = 0, cursor = 0; i < 16; i++) {
      const update = await cli(repairClient.connection, 'wait', { ...item, cursor });
      cursor = update.cursor;
      if (update.stopReason) break;
    }
    return cli(repairClient.connection, 'result', item);
  };
  const proposedEdit = await completeEdit(edited);
  assert.equal(proposedEdit.edit?.state, 'pending');
  assert.doesNotMatch(JSON.stringify(proposedEdit), /private-source-marker|const value/u);
  assert.equal(await cli(repairClient.connection, 'accept', edited, false), 'worker:stale');
  await assert.rejects(action({ type: 'edit', ...edited, digest: '0'.repeat(64), approve: true }), /stale/);
  const editRoot = join(profile, 'workers-v1', 'task-worktrees', edited.taskId);
  assert.equal(await readFile(join(editRoot, 'broken.cjs'), 'utf8'), broken);
  await sidebar.locator(`[data-worker-task="${edited.taskId}"] button`).click();
  await details.click();
  await dialog.getByRole('region', { name: 'broken.cjs 变更预览' }).waitFor();
  await dialog.getByRole('button', { name: '应用到隔离工作树' }).click();
  await dialog.getByText('已写入隔离工作树并回读确认', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '关闭任务详情' }).click();
  const applied = await cli(repairClient.connection, 'result', edited);
  const fixed = broken.replace('= ;', '= 42;');
  assert.equal(applied.edit.state, 'applied');
  assert.equal(applied.edit.after, createHash('sha256').update(fixed).digest('hex'));
  assert.equal(await readFile(join(editRoot, 'broken.cjs'), 'utf8'), fixed);
  assert.equal(await readFile(join(other, 'broken.cjs'), 'utf8'), broken);
  await assert.rejects(action({ type: 'edit', ...edited, digest: applied.edit.digest, approve: true }), /stale/);
  const follow = await cli(repairClient.connection, 'send', { taskId: edited.taskId, previousAttempt: edited.attemptId,
    key: 'after-repair', message: 'verify-repaired-file' });
  const checked = await completeEdit(follow);
  assert.equal(checked.evidence.checks[0].exitCode, 0);
  assert.equal(checked.evidence.checks[0].sha256, applied.edit.after);
  assert.equal((await cli(repairClient.connection, 'accept', follow)).accepted, true);
  assert.equal(calls, 30);
  checks.push('repair: explicit isolated grant, local diff approval, guarded write, unchanged source, matching syntax digest and separate acceptance');
  if (process.env.DFSC_VERIFY_CODEX_EXE) {
    await writeFile(join(other, 'codex.txt'), 'worker-local-evidence');
    const codex = (await action({ ...pair, binding: (await state()).binding, name: 'Codex fixture',
      builtins: ['explorer'], projects: [{ path: other, alias: 'repo' }] })).clients.at(-1);
    const probe = await verifyCodex({ exe: process.env.DFSC_VERIFY_CODEX_EXE, profile: root, cwd: other,
      message: 'codex-fixture-probe',
      node: process.execPath, entry: resolve('dist/dfsc.cjs'), connection: codex.connection, expected: 'worker-verified' });
    const receipt = await cli(codex.connection, 'result', probe.ref);
    assert.equal(receipt.accepted, true);
    assert.equal(receipt.attemptId, probe.ref.attemptId);
    assert.equal(receipt.evidence.searches, 1);
    assert.equal(receipt.evidence.reads, 0);
    assert.equal(calls, 32);
    checks.push(`Codex app-server ${probe.version}: MCP discovery, dispatch, replay, wait, Step SDK file search, result, acceptance and CLI receipt`);
  }
  const beforeLong = calls;
  let long;
  for (let i = 1; i <= 14; i++) {
    const message = `long-public-turn-${i}`;
    long = long ? await cli(background.connection, 'send', { taskId: long.taskId, previousAttempt: long.attemptId,
      key: message, message, ...(i === 14 && { intent: 'rework' }) })
      : await cli(background.connection, 'dispatch', { key: message, message, workspace: { mode: 'direct', project: 'other' } });
    let cursor = 0;
    for (;;) {
      const update = await cli(background.connection, 'wait', { ...long, cursor });
      cursor = update.cursor;
      if (update.stopReason) { assert.equal(update.stopReason, 'end_turn'); break; }
    }
  }
  assert.equal((await cli(background.connection, 'accept', long)).release, 'confirmed');
  await sidebar.locator(`[data-worker-task="${long.taskId}"] button`).click();
  await transcript.getByText('long-public-turn-14', { exact: true }).waitFor();
  await transcript.getByText(/要求返工/u).waitFor();
  for (const i of [7, 3, 1]) {
    await transcript.getByRole('button', { name: '更早的轮次' }).press('Enter');
    await transcript.getByText(`long-public-turn-${i}`, { exact: true }).waitFor({ state: 'attached' });
    assert.ok(await transcript.locator('.worker-turn').count() <= 12);
  }
  await transcript.getByRole('button', { name: '回到最新轮次' }).press('Enter');
  await transcript.getByText('long-public-turn-14', { exact: true }).waitFor();
  await details.click();
  await dialog.getByRole('button', { name: '清除此轮时间线' }).click();
  await dialog.getByRole('button', { name: '确认清除时间线' }).click();
  await transcript.getByText('本轮时间线已清除', { exact: true }).waitFor();
  assert.doesNotMatch(await transcript.innerText(), /long-public-turn-14|要求返工/u);
  assert.equal((await cli(background.connection, 'result', long)).summary, 'long-public-reply');
  assert.equal(calls, beforeLong + 14);
  checks.push('14 turns: bounded history, explicit rework, latest jump and independent timeline deletion preserve public result');
  await dialog.getByRole('button', { name: '关闭任务详情' }).click();
  await nativeAcceptance(isolated);
  assert.equal((await action({ type: 'disable' })).enabled, false);
  const disabled = await inventory();
  assert.ok(disabled.attempts > disabled.tasks);
  assert.equal(disabled.disconnected, disabled.attempts);
  assert.doesNotMatch(JSON.stringify(disabled), /worker-verified|private-unstaged|directory|cwd|summary|ownerTag/u);
  await cli(background.connection, 'discover', {}, false);
  checks.push('desktop attaches to background owner without replacing live results; disable rejects further connections');
}

async function nativeAcceptance(isolated) {
  const sidebar = page.locator('.sidebar .worker-group');
  const details = page.locator('.worker-top').getByRole('button', { name: '任务详情' });
  const dialog = page.locator('.worker-inspector');
  let transcript = page.locator('#worker-transcript');
  const isolate = { message: 'inspect', workspace: { mode: 'isolated', project: 'other' } };
  const nativeRef = nativeOnly ? await acp(isolated.connection, undefined, true)
    : await cli(isolated.connection, 'dispatch', { ...isolate, key: 'native-turn',
    worker: 'validator', message: 'native-validator' });
  const finishNative = async ref => {
    for (let cursor = 0;;) {
      const update = await cli(isolated.connection, 'wait', { ...ref, cursor });
      cursor = update.cursor;
      if (update.stopReason) { assert.equal(update.stopReason, 'end_turn'); break; }
    }
    return cli(isolated.connection, 'result', ref);
  };
  assert.equal((await finishNative(nativeRef)).summary, 'worker-verified');
  await sidebar.locator(`[data-worker-task="${nativeRef.taskId}"] button`).click();
  let native = page.locator('.worker-native');
  if (takeFirst) {
    await native.getByRole('button', { name: '接手', exact: true }).click();
    await native.getByRole('button', { name: '交还', exact: true }).waitFor();
    await native.locator('.model-effort-trigger').getByText('Alternate fixture').waitFor();
    await native.getByRole('button', { name: '模型与思考强度' }).click();
    await native.locator('.model-effort-heading').click();
    await native.locator('.model-picker-select').filter({ hasText: 'Native fixture' }).click();
    await native.locator('.model-effort-trigger').getByText('Native fixture').waitFor();
    await page.keyboard.press('Escape');
    await native.getByRole('button', { name: '语音听写' }).waitFor();
    await capture('before-first-send.png');
    checks.push('take over before first inference with model picker and dictation');
  } else if (!nativeOnly) {
    await details.click();
    await dialog.getByRole('button', { name: '本机接管' }).click();
    await dialog.getByRole('button', { name: '关闭任务详情' }).click();
    await native.getByRole('button', { name: '原地编程' }).click();
    await native.getByRole('button', { name: '交还', exact: true }).waitFor();
  } else await transcript.getByText('worker-verified', { exact: true }).waitFor();
  const editorInput = native.locator('[contenteditable="true"]');
  await editorInput.waitFor();
  assert.equal(nativeCalls, 0);
  const attachment = join(root, 'native-private-attachment.txt');
  await writeFile(attachment, 'fixture');
  await app.evaluate(({ dialog }, path) => {
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original;
      return { canceled: false, filePaths: [path] };
    };
  }, attachment);
  await native.getByRole('button', { name: '添加附件' }).click();
  await native.getByText('native-private-attachment.txt', { exact: true }).waitFor();
  await editorInput.fill('native-private-question');
  if (nativeOnly) {
    const before = [calls, nativeCalls];
    await page.locator('.worker-top').getByRole('button', { name: '返回', exact: true }).click();
    await native.waitFor({ state: 'detached' });
    const daily = page.locator('.composer [contenteditable="true"]:visible').first();
    await daily.waitFor();
    await page.locator('.window-bar .window-session-title').waitFor();
    assert.equal(await page.locator('.worker-top').count(), 0);
    assert.doesNotMatch(await daily.innerText(), /native-private-/u);
    assert.equal(await page.getByText('native-private-attachment.txt', { exact: true }).count(), 0);
    await sidebar.locator(`[data-worker-task="${nativeRef.taskId}"] button`).click();
    await native.getByText('native-private-attachment.txt', { exact: true }).waitFor();
    await editorInput.waitFor();
    assert.equal((await editorInput.innerText()).trim(), 'native-private-question');
    assert.deepEqual([calls, nativeCalls], before);
    checks.push('switching to daily chat and back isolates and restores private draft and attachment without inference');
  }
  if (nativeOnly) {
    assert.equal(nativeCalls, 0);
    const row = await page.evaluate(async id => (await window.desktop.workerIndex()).rows.find(r => r.taskId === id), nativeRef.taskId);
    assert.equal(row.control, takeFirst ? 'local' : undefined);
    assert.equal(row.nativePhase, takeFirst ? 'active' : undefined);
    await capture('preflight.png');
  }
  await editorInput.press('Enter');
  if (nativeOnly) {
    await page.locator('.worker-top').getByRole('button', { name: '返回', exact: true }).click();
    await native.waitFor({ state: 'detached' });
    await sidebar.locator(`[data-worker-task="${nativeRef.taskId}"] button`).click();
    await native.waitFor();
    checks.push('first Enter with private draft and untrusted reference across navigation');
  }
  await native.getByRole('button', { name: '停止', exact: true }).waitFor();
  assert.equal((await editorInput.innerText()).trim(), '');
  await editorInput.fill('native-private-queued');
  await editorInput.press('Enter');
  await page.waitForFunction(async () => {
    const index = await window.desktop.workerIndex();
    const row = index.rows.find(row => row.nativePhase === 'active');
    if (!row) return false;
    const state = await window.desktop.workerNative({ type: 'read', binding: index.accountBinding, taskId: row.taskId,
      attemptId: row.attemptId, generation: row.generation });
    return state.value.queue[0]?.message === 'native-private-queued';
  }, undefined, { timeout: 10000 });
  // The queue can be recorded before the first native request reaches the provider.
  if (!held.has('native')) await once(streamReady, 'native', { signal: AbortSignal.timeout(10000) });
  assert.equal(nativeCalls, 1);
  const reply = held.get('native');
  assert.ok(reply, 'The first native provider response stays open while the next message is queued');
  reply();
  await transcript.getByText('native-private-reply', { exact: true }).waitFor();
  await transcript.getByText('native-private-delivered', { exact: true }).waitFor();
  await assertWorkerTitlebar(page);
  await capture('native-private.png');
  assert.equal(nativeCalls, 2);
  if (nativeOnly) {
    const picker = native.getByRole('button', { name: '模型与思考强度' });
    await picker.click();
    await native.locator('.model-effort-popover').waitFor();
    assert.ok(await native.locator('.model-effort-popover').evaluate(el => {
      const panel = el.closest('.worker-conversation').getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      return rect.left >= panel.left && rect.right <= panel.right && rect.top >= panel.top && rect.bottom <= panel.bottom;
    }), 'model menu must fit inside the conversation');
    await capture('native-model.png');
    await picker.click();
    const permissions = native.getByRole('button', { name: '访问权限' });
    for (const [label, preset] of [['代我批准', 'approve-for-me'], ['请求批准', 'ask']]) {
      await permissions.click();
      await native.locator('.permission-menu button').filter({ hasText: label }).click();
      await native.locator(`.permission-trigger.permission-${preset}`).waitFor();
    }
    assert.equal(nativeCalls, 2);
    checks.push('native model picker and session-local permission round trip without inference');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 720, height: 640 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      const button = native.getByRole('button', { name: '交还', exact: true });
      await assertFocusVisible(page, button, `native ${theme} 720`);
      await assertWorkerTitlebar(page);
      await capture(`native-${theme}-720.png`);
      for (const region of [page.locator('.worker-top'), native, native.locator('.composer-tools')])
        assert.ok(await region.evaluate(el => el.scrollWidth <= el.clientWidth + 1), `native overflow: ${region}`);
      assert.equal(nativeCalls, 2);
    }
    await page.setViewportSize({ width: 1280, height: 820 });
    checks.push('native keyboard visible focus and reduced motion at 720 in both themes');
    checks.push('single native worker titlebar, no-drag actions, drag gap and regular title restoration');
  }
  const checkout = join(profile, 'workers-v1', 'task-worktrees', nativeRef.taskId);
  const previewPath = join(checkout, 'shared.mjs');
  await writeFile(previewPath, 'export const title = () => "Before";');
  const rail = page.locator('.right-tool-rail');
  const tool = name => rail.getByRole('button', { name, exact: true }).click();
  const panelRef = await page.evaluate(async () => {
    const index = await window.desktop.workerIndex();
    const { taskId, attemptId, generation } = index.rows.find(row => row.nativePhase === 'active');
    return { binding: index.accountBinding, taskId, attemptId, generation, type: 'panel' };
  });
  const panelRead = request => page.evaluate(input => window.desktop.workerNative(input), { ...panelRef, request });
  assert.match((await panelRead({ action: 'file', path: 'shared.mjs' })).value.text, /Before/u);
  await assert.rejects(panelRead({ action: 'file', path: '../shared.mjs' }));
  await assert.rejects(panelRead({ action: 'file', path: join(root, 'native-preview.cjs') }));
  await page.setViewportSize({ width: 1640, height: 900 });
  await tool('摘要');
  await page.locator('#summary-board .sb-repo-change').waitFor();
  await capture('native-summary.png');
  await tool('上下文');
  await page.locator('#context-panel .context-message-row').first().waitFor();
  await page.waitForFunction(() => document.querySelector('.worker-conversation').getBoundingClientRect().right
    <= document.querySelector('#context-panel').getBoundingClientRect().left + 1);
  await capture('native-context.png');
  await tool('会话导航');
  await page.locator('#conversation-navigation-panel').getByText(/native-private-queued/u).first().waitFor();
  await tool('子代理');
  await page.locator('#subagent-panel').waitFor();
  await panelRead({ action: 'agents' });
  await tool('文件预览');
  await page.locator('#file-panel[data-private-owner][aria-hidden=false]').waitFor();
  const cdp = await page.context().newCDPSession(page);
  const box = await page.locator('#file-panel').boundingBox();
  const drag = { x: box.x + box.width / 2, y: box.y + box.height / 2,
    data: { items: [], files: [previewPath], dragOperationsMask: 1 } };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { ...drag, type });
  await cdp.detach();
  await page.locator('#file-panel .file-preview-identity').getByText('shared.mjs', { exact: true }).waitFor();
  await capture('native-file.png');
  await page.setViewportSize({ width: 720, height: 640 });
  await page.keyboard.press('Escape');
  await page.locator('#file-panel[aria-hidden=true]').waitFor({ state: 'attached' });
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-controls')), 'file-panel');
  await page.setViewportSize({ width: 1280, height: 820 });
  assert.equal(nativeCalls, 2);
  checks.push('scoped task summary, context, navigation, background list and worktree-only file reads without inference');
  await editorInput.fill('/btw native-private-side-question');
  await editorInput.press('Enter');
  await page.locator('#btw-panel').getByText('native-private-side-answer', { exact: true }).waitFor();
  await tool('变更');
  await page.locator('#review-panel').getByText('shared.mjs', { exact: true }).first().click();
  await page.locator('#review-panel').getByText(/Before/u).first().waitFor();
  await capture('native-diff.png');
  await tool('旁问');
  await page.locator('#btw-panel').getByText('native-private-side-answer', { exact: true }).waitFor();
  assert.ok(!(await transcript.innerText()).includes('native-private-side'));
  checks.push('private tool-free side question survives tool switch without joining transcript; live worktree patch expands');
  const browser = page.locator('#browser-panel');
  const service = join(root, 'native-preview.cjs');
  const receipt = join(root, 'native-listener.json');
  await writeFile(service, `
    const fs = require('node:fs');
    const server = require('node:http').createServer((req, res) => {
      if (req.headers.cookie?.includes('personal-browser-marker')) { res.writeHead(403); res.end(); return; }
      if (req.url === '/output') {
        process.stdout.write('line\\r\\n'.repeat(100000), () => res.end('flushed'));
        return;
      }
      res.writeHead(200, {'content-type':'text/html', 'cache-control':'no-store'});
      res.end('<main></main><script type="module">' + fs.readFileSync('shared.mjs', 'utf8') +
        '\\ndocument.querySelector("main").textContent = document.title = title(true);</script>');
    });
    server.listen(0, '127.0.0.1', () => fs.writeFileSync(${JSON.stringify(receipt)},
      JSON.stringify({pid:process.pid, port:server.address().port, cwd:process.cwd()})));`);
  // Require the compiled Job launcher, recording no terminal payloads or child diagnostics.
  await app.evaluate(() => {
    const channel = process.getBuiltinModule('node:diagnostics_channel').channel('child_process');
    let launched = false;
    const observe = ({ process: child }) => child.once('spawn', () => {
      if (/windows-hook-job\.exe$/i.test(child.spawnfile)) launched = true;
    });
    channel.subscribe(observe);
    globalThis.stopTerminalTrace = () => {
      channel.unsubscribe(observe);
      return launched;
    };
  });
  await page.locator('.right-tool-rail').getByRole('button', { name: '终端', exact: true }).click();
  const terminal = page.locator('#worker-terminal-panel');
  try {
    await terminal.getByText('运行中', { exact: true }).waitFor();
  } finally {
    assert.ok(await app.evaluate(() => globalThis.stopTerminalTrace()), 'Private terminal requires the staged Windows Job launcher');
  }
  const term = await page.evaluate(async () => {
    const index = await window.desktop.workerIndex();
    const row = index.rows.find(row => row.nativePhase === 'active');
    const ref = { binding: index.accountBinding, taskId: row.taskId, attemptId: row.attemptId, generation: row.generation };
    const { value } = await window.desktop.workerNative({ ...ref, type: 'terminal_list' });
    return { ...ref, id: value[0].id };
  });
  assert.ok(!await page.evaluate(async id => (await window.desktop.terminalList()).some(t => t.id === id), term.id));
  await page.evaluate(input => window.desktop.workerNative(input), { ...term, type: 'terminal_write',
    data: '$dfscPid=$PID; Write-Output ("clear-" + "marker"); Write-Output "next"\r' });
  const rows = terminal.locator('.xterm-rows');
  await rows.getByText('clear-marker', { exact: true }).first().waitFor();
  assert.equal(await terminal.count(), 1, 'A takeover has exactly one private terminal panel');
  await terminal.getByRole('button', { name: '清空终端' }).click();
  await rows.getByText('clear-marker', { exact: true }).first().waitFor({ state: 'hidden' });
  await page.keyboard.type('if ($PID -eq $dfscPid) { "same-" + "shell" }');
  await page.keyboard.press('Enter');
  await rows.getByText('same-shell', { exact: true }).first().waitFor();
  checks.push('clear terminal button preserves focused shell, PID and terminal');
  const quote = path => `'${path.replaceAll("'", "''")}'`;
  await page.evaluate(input => window.desktop.workerNative(input), { ...term, type: 'terminal_write',
    data: `& ${quote(process.execPath)} ${quote(service)}\r` });
  let listener;
  for (let i = 0; i < 150 && !listener; i++) {
    await new Promise(done => setTimeout(done, 100));
    try { listener = JSON.parse(await readFile(receipt, 'utf8')); } catch {}
  }
  assert.equal(listener?.cwd, checkout);
  await capture('native-terminal.png');
  await terminal.getByRole('button', { name: '关闭终端面板' }).click();
  const url = `http://127.0.0.1:${listener.port}/preview`;
  const outputResponse = await fetch(new URL('/output', url), { signal: AbortSignal.timeout(15000) });
  assert.equal(await outputResponse.text(), 'flushed');
  await app.evaluate(async ({ session }, url) => session.fromPartition('persist:desktop-browser').cookies.set({
    url, name: 'personal-browser-marker', value: 'fixture',
  }), url);
  const original = await page.evaluate(() => window.desktop.browserList());
  if (nativeOnly) {
    await native.getByRole('button', { name: '访问权限' }).click();
    await native.locator('.permission-menu button').filter({ hasText: '完全访问' }).click();
    const grant = native.getByRole('dialog', { name: '启用完全访问？' });
    await grant.waitFor();
    await capture('native-session-grant.png');
    await grant.getByRole('button', { name: '仅本会话启用' }).click();
    await native.locator('.permission-trigger.permission-full-access').waitFor();
  }
  previewUrl = url;
  await editorInput.fill('native-private-open-page');
  await editorInput.press('Enter');
  const previewRequest = native.locator('.worker-native-question');
  await transcript.getByText('native-private-opened', { exact: true }).waitFor();
  await browser.getByText('Before', { exact: true }).waitFor();
  assert.equal(await previewRequest.count(), 0);
  if (nativeOnly) {
    await native.getByRole('button', { name: '访问权限' }).click();
    await native.locator('.permission-menu button').filter({ hasText: '请求批准' }).click();
    await native.locator('.permission-trigger.permission-ask').waitFor();
    checks.push('full access local preview without second approval; restore ask');
  }
  const owner = await page.evaluate(() => window.desktop.browserList());
  assert.ok(owner.owner.startsWith(`worker:${nativeRef.taskId}:`));
  assert.equal(owner.tabs.length, 1);
  assert.equal(owner.tabs[0].profile, undefined);
  const previewImage = nativeOnly && await app.evaluate(async ({ webContents }, url) => {
    const contents = webContents.getAllWebContents().find(item => item.getURL() === url);
    const image = await contents.capturePage();
    if (image.isEmpty()) throw Error('empty preview screenshot');
    return image.resize({ width: 320 }).toPNG().toString('base64');
  }, url);
  await browser.getByRole('button', { name: '关闭浏览器面板' }).click();
  if (previewImage) {
    await editorInput.evaluate((input, data) => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))],
        'native-private-preview.png', { type: 'image/png' }));
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    }, previewImage);
    await native.locator('.attachment-card.image img').waitFor();
  }
  await editorInput.fill('native-private-edit-page');
  await editorInput.press('Enter');
  const approval = page.getByRole('button', { name: '批准本次操作' });
  const edited = transcript.getByText('native-private-edited', { exact: true });
  await approval.or(edited).first().waitFor();
  if (await approval.isVisible()) {
    assert.ok(await approval.evaluate(button => {
      const rect = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    }));
    await capture('native-approval.png');
    await native.getByRole('button', { name: '稍后处理' }).click();
    await native.getByRole('button', { name: '处理审批' }).click();
    await approval.click();
    checks.push('native local one-call approval');
  }
  await edited.waitFor();
  assert.equal((await readFile(previewPath, 'utf8')).trim(), editedPage);
  assert.equal(nativeCalls, 6);
  if (previewImage) checks.push('embedded page capture pasted into private native prompt reaches the simulated vision model');
  await page.locator('.right-tool-rail').getByRole('button', { name: '浏览器' }).click();
  await browser.getByText('Before', { exact: true }).waitFor();
  await browser.getByRole('button', { name: '刷新' }).click();
  await browser.getByText('After', { exact: true }).waitFor();
  await browser.getByRole('button', { name: '关闭浏览器面板' }).click();
  await page.waitForFunction(async owner => (await window.desktop.browserList()).owner === owner, original.owner);
  checks.push('native owner-scoped embedded browser loads and refreshes a fixture preview and restores the prior owner');
  await writeFile(join(checkout, 'private.txt'), 'secret-local-file');
  await native.getByRole('button', { name: '交还', exact: true }).press('Enter');
  const inventory = () => execFileSync('git', ['-C', checkout, 'status', '--porcelain=v1', '--no-renames',
    '--ignored=matching', '--untracked-files=all'], { env: gitEnv, windowsHide: true, encoding: 'utf8' }).trim();
  await native.locator('input[type=checkbox], [data-worker-error]').first().waitFor();
  assert.deepEqual(inventory().split(/\r?\n/u), ['?? private.txt', '?? shared.mjs']);
  assert.deepEqual(await native.locator('[data-worker-error]').evaluateAll(nodes => nodes.map(n => n.dataset.workerError)), [], inventory());
  assert.throws(() => process.kill(listener.pid, 0), { code: 'ESRCH' });
  for (const request of [{ action: 'summary' }, { action: 'context' }, { action: 'file', path: 'shared.mjs' },
    { action: 'agents' }, { action: 'diff', base: '' }]) await assert.rejects(panelRead(request));
  await assert.rejects(fetch(url, { signal: AbortSignal.timeout(3000) }));
  await assert.rejects(page.evaluate(input => window.desktop.workerNative(input),
    { ...term, type: 'terminal_write', data: 'echo stale\r' }));
  checks.push('native terminal runs an isolated preview, drain verifies exit and rejects stale terminal input');
  assert.equal(await app.evaluate(({ webContents }, url) => webContents.getAllWebContents()
    .some(contents => contents.getURL() === url), url), false);
  if (nativeOnly) {
    await close();
    await launch();
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.locator('.sidebar-search-toggle').click();
    await page.locator('.worker-source').getByRole('button', { name: '外部 Agent', exact: true }).click();
    await page.locator(`.sidebar [data-worker-task="${nativeRef.taskId}"] button`).click();
    native = page.locator('.worker-native');
    transcript = page.locator('#worker-transcript');
    await native.getByRole('button', { name: '继续本机编辑' }).waitFor();
    assert.equal(nativeCalls, 6);
    assert.equal(await native.locator('input:checked').count(), 0);
    checks.push('full Electron restart in review does not launch inference or resume sharing');
  }
  await native.getByRole('button', { name: '继续本机编辑' }).click();
  await transcript.getByText('native-private-delivered', { exact: true }).waitFor();
  assert.equal(nativeCalls, 6);
  assert.equal(sideCalls, 1);
  await native.getByRole('button', { name: '交还', exact: true }).click();
  const share = native.getByRole('checkbox', { name: /shared\.mjs/u });
  await share.or(native.locator('[data-worker-error]')).first().waitFor();
  assert.deepEqual(await native.locator('[data-worker-error]').evaluateAll(nodes => nodes.map(n => n.dataset.workerError)), [], inventory());
  await share.waitFor();
  assert.equal(await native.locator('input:checked').count(), 0);
  await share.check();
  const brief = native.getByRole('textbox', { name: '共享摘要' });
  assert.equal(await brief.inputValue(), '');
  await brief.fill('approved-native-note');
  await capture('native-review.png');
  await native.getByRole('button', { name: '确认共享并交还' }).click();
  await native.waitFor({ state: 'detached' });
  await transcript.locator('.worker-local-history').getByText('native-private-edited', { exact: true }).waitFor();
  const handoff = await cli(isolated.connection, 'handoff', nativeRef);
  assert.doesNotMatch(JSON.stringify(handoff), /private.txt|secret-local-file|native-private-/u);
  assert.deepEqual(handoff.changes.map(c => c.path), ['shared.mjs']);
  const again = { taskId: nativeRef.taskId, key: 'native-recheck', previousAttempt: handoff.resumeFrom, message: 'recheck-native' };
  assert.equal(await cli(isolated.connection, 'send', again, false), 'worker:stale');
  const resumed = await acp(isolated.connection, handoff, nativeOnly);
  const last = resumed ?? await cli(isolated.connection, 'send', { ...again, acknowledge: handoff.acknowledge });
  const verified = await finishNative(last);
  assert.equal(verified.summary, 'native-checked');
  const sha256 = createHash('sha256').update(await readFile(previewPath)).digest('hex');
  assert.deepEqual(verified.evidence.checks, [{ path: 'shared.mjs', command: 'node --check --input-type=module -',
    exitCode: 0, sha256 }]);
  assert.deepEqual(verified.evidence.cases, [{ path: 'shared.mjs', total: 2, failed: [], engine: 'QuickJS/WASM',
    sha256, casesSha256: createHash('sha256').update(pageCases).digest('hex') }]);
  checks.push('original validator checks syntax and both QuickJS cases against the exact browser module after handoff');
  assert.equal((await cli(isolated.connection, 'accept', last)).accepted, true);
  if (nativeOnly) {
    const before = [calls, nativeCalls];
    await close();
    await launch();
    const result = await cli(isolated.connection, 'result', last);
    assert.equal(result.summary, 'native-checked');
    assert.deepEqual(result.evidence, verified.evidence);
    assert.doesNotMatch(JSON.stringify(result), /native-private-|private.txt|secret-local-file/u);
    assert.equal((await cli(isolated.connection, 'status', { taskId: last.taskId })).accepted, true);
    await page.locator('.sidebar-search-toggle').click();
    await page.locator('.worker-source').getByRole('button', { name: '外部 Agent', exact: true }).click();
    await page.locator(`.sidebar [data-worker-task="${last.taskId}"] button`).click();
    const archive = page.locator('#worker-transcript .worker-local-history');
    await archive.getByText('native-private-edited', { exact: true }).waitFor();
    assert.doesNotMatch(await archive.innerText(), /上轮公开回答|worker-verified/u);
    await page.locator('#worker-transcript').evaluate(el => { el.scrollTop = 0; });
    await capture('native-returned.png');
    await page.locator('.worker-top').getByRole('button', { name: '返回', exact: true }).click();
    await page.locator('.sidebar-search-toggle').click();
    assert.deepEqual([calls, nativeCalls], before);
    checks.push('accepted result survives full Electron restart without private transcript or additional inference');
    const path = isolated.connection;
    const fresh = await cli(path, 'dispatch', { ...isolate, key: 'retention-fixture',
      worker: 'validator', message: 'native-validator' });
    assert.equal((await finishNative(fresh)).summary, 'worker-verified');
    assert.equal((await cli(path, 'dispose', { ...fresh, action: 'retain' })).approval, 'pending');
    assert.deepEqual(await cli(path, 'retention_challenge', fresh), { route: 'local' });
    const signer = generateKeyPairSync('ed25519');
    await page.getByRole('button', { name: '天工·百工', exact: true }).click();
    const panel = page.locator('.worker-panel');
    await panel.locator(`.worker-client[data-client="${isolated.id}"]`).click();
    const disclosure = panel.getByRole('button', { name: '长期保留审批' });
    await disclosure.click();
    const field = panel.getByRole('textbox', { name: '审批公钥' });
    const consent = panel.getByRole('checkbox', { name: '已独立核对公钥及人审要求' });
    const pin = panel.getByRole('button', { name: '信任本次连接' });
    await field.fill('invalid');
    await consent.check();
    assert.ok(await pin.isDisabled());
    const publicKey = signer.publicKey.export({ format: 'jwk' }).x;
    await field.fill(publicKey);
    assert.ok(!await consent.isChecked() && await pin.isDisabled());
    await consent.check();
    await pin.click();
    await field.waitFor({ state: 'detached' });
    await disclosure.click();
    await panel.getByText(publicKey, { exact: true }).waitFor();
    await disclosure.evaluate(async el => {
      await Promise.all(el.nextElementSibling.getAnimations({ subtree: true }).map(a => a.finished));
    });
    await capture('native-retention.png');
    assert.equal((await cli(path, 'discover')).retentionApproval, 1);
    const challenge = await withPeer(path, 'acp', async ({ send, read, child, done }) => {
      const capability = 'dfsc.dev/retention-approval';
      send(1, 'initialize', { protocolVersion: 1, _meta: { [capability]: 1 } });
      assert.equal((await read()).result._meta[capability], 1);
      send(2, '_dfsc/retention_challenge', fresh);
      const response = await read();
      child.stdin.end();
      assert.deepEqual(await done, [0, null]);
      return response.result;
    });
    assert.equal(challenge.route, 'signed');
    assert.equal(JSON.parse(challenge.text).taskId, fresh.taskId);
    const reply = { ...fresh, nonce: challenge.nonce, approve: true,
      signature: sign(null, Buffer.from(challenge.text + '\napprove'), signer.privateKey).toString('base64url') };
    assert.equal(await cli(path, 'retention_response', { ...reply, approve: false }, false), 'worker:stale');
    await withPeer(path, 'mcp', async ({ send, read, child, done }) => {
      send(1, 'initialize', { protocolVersion: '2025-11-25' });
      assert.ok((await read()).result);
      send(undefined, 'notifications/initialized', {});
      send(2, 'tools/list', {});
      assert.ok((await read()).result.tools.some(t => t.name === 'dfsc_retention_response'));
      send(3, 'tools/call', { name: 'dfsc_retention_response', arguments: reply });
      const response = await read();
      assert.equal(JSON.parse(response.result.content[0].text).approval, 'approved');
      child.stdin.end();
      assert.deepEqual(await done, [0, null]);
    });
    assert.equal(await cli(path, 'retention_response', reply, false), 'worker:stale');
    await panel.getByRole('button', { name: '恢复本机审批' }).click();
    await panel.getByText(publicKey, { exact: true }).waitFor({ state: 'detached' });
    assert.equal((await cli(path, 'discover')).retentionApproval, undefined);
    checks.push('desktop pin, ACP challenge, MCP signed retention, CLI tamper and replay denial, local fallback');
  }
  assert.equal(await readFile(join(checkout, 'private.txt'), 'utf8'), 'secret-local-file');
  checks.push('native private Step RPC, fixture file changes, explicit Diff selection, mandatory handoff acknowledgement and projected read');
}

try {
  await launch();
  const initial = await state();
  assert.equal(initial.enabled, false);
  assert.equal(initial.available, true);
  assert.equal(initial.channel, 'fixture');
  if (directOnly) await directAcceptance(initial);
  else if (existingOnly) await existingAcceptance(initial);
  else if (nativeOnly) {
    page.setDefaultTimeout(20000);
    await page.evaluate(async () => {
      const { modules, revision } = await window.desktop.instructionModules();
      modules[0].content = 'COMMON-MARKER';
      modules[1].content = 'WORKER-MARKER';
      modules.push({ id: crypto.randomUUID(), name: 'CI', content: 'VALIDATOR-MARKER', automatic: false, workers: ['validator'] });
      await window.desktop.saveInstructionModules(modules, revision);
    });
    await mkdir(join(nativeRoot, 'agent'), { recursive: true });
    await writeFile(join(nativeRoot, 'agent', 'AGENTS.md'), 'LOCAL-MARKER');
    await page.setViewportSize({ width: 1280, height: 820 });
    git('init', '--initial-branch=main');
    await writeFile(join(other, 'note.txt'), 'worker-local-evidence');
    await writeFile(join(other, 'shared.mjs.cases.json'), pageCases);
    git('add', '--', 'note.txt', 'shared.mjs.cases.json');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture');
    await action({ type: 'enable' });
    const paired = await action({ type: 'pair', binding: initial.binding, name: 'Native test', preset: 'custom',
      builtins: ['validator'],
      projects: [{ path: other, alias: 'other', isolated: true }], model: 'step-5', background: false, recordConversation: true });
    await page.locator('.sidebar-search-toggle').click();
    await page.locator('.worker-source').getByRole('button', { name: '外部 Agent', exact: true }).click();
    await nativeAcceptance(paired.clients.at(-1));
    await action({ type: 'disable' });
  } else await fullAcceptance(initial);
  await close();
  assert.deepEqual(errors, []);
  passed = true;
} finally {
  if (!passed && app && page && !page.isClosed()) await capture('failure.png').catch(() => {});
  if (app) await close();
  model.closeAllConnections();
  model.close();
  await writeFile(join(output, 'verification.json'), JSON.stringify({
    passed, checks, errors, calls, nativeCalls, sideCalls, ...(existingOnly && { turns }), simulatedModel: true, realAccount: false,
  }, null, 2) + '\n');
}
console.log(`Workers Electron acceptance passed (${checks.length} groups): ${output}`);
