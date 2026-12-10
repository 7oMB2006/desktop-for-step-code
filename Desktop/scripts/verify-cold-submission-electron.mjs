import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { mkdir, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, retainTestProfile } from './test-profile.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';

const { DESKTOP_VERIFY_EXE: exe, DESKTOP_VERIFY_OUTPUT: output } = process.env;
assert.ok(exe && output && isAbsolute(exe) && isAbsolute(output));
await mkdir(output);
const scratch = await realpath(await mkdtemp(join(tmpdir(), 'cold-submit-fixture-')));
const profile = join(scratch, 'profile');
const root = join(profile, 'step-runtime');
const project = join(scratch, 'project');
const missing = join(scratch, 'initially-missing');
const probe = join(scratch, 'mcp.mjs');
const node = join(dirname(exe), 'resources/runtime/node/node.exe');
const requests = [], errors = [], pageErrors = [], timings = [], checks = [], updates = [];
let app, phase = 'setup', failure;
const server = createServer(async (req, res) => {
  try {
    assert.equal(req.url, '/v1/chat/completions');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const contents = JSON.stringify(body.messages.findLast(message => message.role === 'user')?.content);
    const token = contents?.match(/TOKEN-[A-Z-]+/)?.[0];
    assert.ok(token, 'Fixture received an unrecognized prompt');
    requests.push({ token, time: Date.now(), model: body.model, effort: body.reasoning_effort,
      history: ['A', 'B', 'C', 'D', 'E'].filter(id => JSON.stringify(body.messages).includes(`history-${id}`)) });
    res.setHeader('content-type', 'text/event-stream');
    const frame = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk',
      created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    res.end(frame({ role: 'assistant', content: `reply-${token}` }) + frame({}, 'stop') + 'data: [DONE]\n\n');
  } catch (error) {
    errors.push(String(error.message)); res.writeHead(500).end('{}');
  }
});
try {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  for (const path of [root, project, join(root, 'sessions'), join(scratch, 'AppData/Roaming'), join(scratch, 'AppData/Local')])
    await mkdir(path, { recursive: true });
  await writeFile(join(profile, 'runtime-execution.json'), JSON.stringify({ mode: 'resident' }));
  await writeFile(join(scratch, 'requested-gate'), '');
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'en', theme: 'light',
    workspace: project, workspaces: [project, missing], autoCheckUpdates: false, network: { mode: 'direct', proxyUrl: '' } }));
  await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'synthetic',
    models: ['model-a', 'model-b'].map(id => ({ id, name: id, reasoning: true,
      thinkingLevelMap: { minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null } })),
  } } }));
  await writeFile(probe, `
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
const dir = process.argv[2];
for await (const line of createInterface({ input: process.stdin })) {
  const packet = JSON.parse(line);
  if (packet.id === undefined) continue;
  let result;
  if (packet.method === 'initialize') {
    const id = readFileSync(join(dir, 'requested-gate'), 'utf8').trim();
    if (['cold-a', 'cold-b', 'cold-c', 'cold-e'].includes(id)) {
      writeFileSync(join(dir, id + '.held'), '');
      for (let i = 0; i < 500 && !existsSync(join(dir, id + '.release')); i++) await delay(20);
      if (!existsSync(join(dir, id + '.release'))) process.exit(1);
    }
    result = { protocolVersion: packet.params.protocolVersion, serverInfo: { name: 'held', version: '1' }, capabilities: { tools: {} } };
  } else if (packet.method === 'tools/list') result = { tools: [] };
  else if (packet.method === 'ping') result = {};
  else throw Error('Unexpected tool invocation');
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: packet.id, result }) + '\\n');
}`);
  await writeFile(join(root, 'config.toml'), [
    'defaultProvider = "fixture"', 'defaultModel = "model-a"', 'permissionPreset = "ask"',
    '[telemetry]', 'enabled = false', '[mcp_servers.steppage__steppage]', 'enabled = false',
    '[mcp_servers.held_fixture]', `command = ${JSON.stringify(node)}`, `args = ${JSON.stringify([probe, scratch])}`, 'enabled = true',
  ].join('\n'));
  for (const id of ['A', 'B', 'C', 'D', 'E']) {
    const session = `cold-${id.toLowerCase()}`, timestamp = new Date().toISOString();
    const modelId = id === 'B' ? 'model-b' : 'model-a', thinkingLevel = id === 'B' ? 'high' : 'low';
    const entries = [{ type: 'session', id: session, version: 3, timestamp, cwd: id === 'D' ? missing : project },
      { type: 'message', id: 'u', parentId: null, timestamp, message: { role: 'user', content: `history-${id}`, timestamp: Date.now() } },
      { type: 'message', id: 'a', parentId: 'u', timestamp, message: { role: 'assistant', provider: 'fixture', model: modelId,
        api: 'openai-completions', stopReason: 'stop', timestamp: Date.now(), content: [{ type: 'text', text: `saved-${id}` }],
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } },
      { type: 'model_change', id: 'm', parentId: 't', timestamp, provider: 'fixture', modelId },
      { type: 'thinking_level_change', id: 'l', parentId: 'm', timestamp, thinkingLevel },
      { type: 'session_info', id: 'n', parentId: 'l', timestamp, name: `Cold ${id}` }];
    entries[2].message.content.push({ type: 'toolCall', id: `agent-${id}`, name: 'subagent',
      arguments: { tasks: [{ agent: 'reader', task: `record-${id}` }] } });
    entries.splice(3, 0, { type: 'message', id: 't', parentId: 'a', timestamp, message: {
      role: 'toolResult', toolName: 'subagent', toolCallId: `agent-${id}`, content: [{ type: 'text', text: 'Completed' }],
      details: { results: [{ agent: 'reader', task: `record-${id}`, status: 'completed' }] }, timestamp: Date.now(),
    } });
    await writeFile(join(root, 'sessions', `${session}.jsonl`), entries.map(value => JSON.stringify(value)).join('\n') + '\n');
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles(?:\(x86\))?|programw6432|processor_architecture)$/i.test(key)));
  Object.assign(env, { DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1', HOME: scratch, USERPROFILE: scratch,
    LOCALAPPDATA: join(scratch, 'AppData/Local'), APPDATA: join(scratch, 'AppData/Roaming'), TEMP: scratch, TMP: scratch,
    HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1' });
  phase = 'launch';
  app = await electron.launch({ executablePath: exe, cwd: project, env, timeout: 60000,
    args: ['--disable-background-networking', '--proxy-server=http://127.0.0.1:9'] });
  const page = await app.firstWindow();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.exposeFunction('recordColdUpdate', update => updates.push(update));
  await page.evaluate(() => window.desktop.onEvent(event => {
    if (event.type === 'desktop_cold_submission') void window.recordColdUpdate(event.update);
  }));
  const identity = await app.evaluate(({ app }) => ({ pack: app.isPackaged, exe: process.execPath, profile: app.getPath('userData') }));
  assert.equal(identity.pack, true); assert.equal(relative(await realpath(exe), await realpath(identity.exe)), '');
  assert.equal(relative(await realpath(profile), await realpath(identity.profile)), '');
  await app.evaluate(({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0]; view.setOpacity(0); view.setIgnoreMouseEvents(true); view.setSize(1400, 900); view.showInactive();
  });
  const textbox = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = page.locator('.composer-action-button[data-action="send"]');
  const row = id => page.locator(`[data-reorder-id="cold-${id.toLowerCase()}"] > button`).first();
  const bound = async id => page.waitForFunction(async id => (await window.desktop.snapshot()).state?.sessionId === `cold-${id.toLowerCase()}`
    && !document.querySelector('.session-navigation-pending'), id, { timeout: 30000 });
  const ready = async id => {
    await bound(id);
    await page.waitForFunction(async () => {
      const state = (await window.desktop.snapshot()).state?.desktopStartup;
      return state?.modelReady && state.discovery === 'ready' && state.tools.every(tool => !['pending', 'connecting'].includes(tool.status));
    }, null, { timeout: 30000 });
  };
  const clickNav = async id => {
    await row(id).waitFor();
    await page.evaluate(id => {
      window.fixtureSample = {};
      document.addEventListener('click', event => {
        if (event.target.closest('.session-row')?.dataset.reorderId !== 'cold-' + id.toLowerCase()) return;
        window.fixtureSample.clicked = Date.now();
        const observe = () => {
          const label = document.querySelector('.model-effort-trigger .model-effort-name');
          if (label?.textContent?.includes(id === 'B' ? 'model-b' : 'model-a')) {
            window.fixtureSample.model = Date.now(); window.fixtureSample.label = label.textContent;
          } else if (Date.now() - window.fixtureSample.clicked < 3000) requestAnimationFrame(observe);
        };
        requestAnimationFrame(observe);
      }, { capture: true, once: true });
    }, id);
    await row(id).click();
  };
  const trigger = async (mode, token) => {
    await textbox.fill(token);
    await page.evaluate(({ mode, token }) => {
      const start = event => {
        if (mode === 'enter' ? event.key !== 'Enter' : !event.target.closest('.composer-action-button')) return;
        window.fixtureSample.sent = Date.now();
        const observe = () => {
          if (document.querySelector('.composer-prepare-status') ||
              document.querySelector('.composer-action-button[data-action="stop"]')) window.fixtureSample.feedback = Date.now();
          else if (Date.now() - window.fixtureSample.sent < 5000) requestAnimationFrame(observe);
        };
        requestAnimationFrame(observe);
        document.removeEventListener(mode === 'enter' ? 'keydown' : 'click', start, true);
      };
      document.addEventListener(mode === 'enter' ? 'keydown' : 'click', start, true);
      window.fixtureSample.token = token;
    }, { mode, token });
    if (mode === 'enter') await textbox.press('Enter');
    else await send.click();
  };
  async function sample(lane, token, model, id) {
    await page.getByText(`reply-${token}`, { exact: true }).waitFor({ timeout: 30000 });
    const observed = await page.evaluate(() => window.fixtureSample);
    const accepted = requests.filter(item => item.token === token);
    assert.equal(accepted.length, 1);
    assert.equal(accepted[0].model, model);
    assert.deepEqual(accepted[0].history, id ? [id] : []);
    if (id) assert.equal(accepted[0].effort, id === 'B' ? 'high' : 'low');
    assert.ok(observed.feedback >= observed.sent, 'Feedback was not observed');
    timings.push({ lane, token, label: observed.label, clickToModelMs: observed.model && observed.model - observed.clicked,
      sendToFeedbackMs: observed.feedback - observed.sent, sendToProviderMs: accepted[0].time - observed.sent });
  }
  const release = id => writeFile(join(scratch, `cold-${id.toLowerCase()}.release`), '');
  const selectGate = id => writeFile(join(scratch, 'requested-gate'), id ? `cold-${id.toLowerCase()}` : '');
  const held = async id => {
    const deadline = Date.now() + 8000;
    while (!await stat(join(scratch, `cold-${id.toLowerCase()}.held`)).catch(() => undefined)) {
      assert.ok(Date.now() < deadline, `Fixture MCP never entered the ${id} gate`);
      await delay(30);
    }
  };
  const pending = page.getByText('Waiting for conversation · Not sent', { exact: true }).last();
  phase = 'cold enter, rapid repeat';
  await selectGate('A');
  await clickNav('A'); await trigger('enter', 'TOKEN-COLD-A');
  await pending.waitFor();
  await held('A');
  await textbox.press('Enter');
  assert.equal(requests.length, 0);
  await release('A'); await sample('cold-enter', 'TOKEN-COLD-A', 'model-a', 'A');
  checks.push('held readiness and rapid duplicate Enter');
  phase = 'cold button and summary';
  await selectGate('B');
  await clickNav('B');
  await page.locator('.model-effort-placeholder[data-selection="saved"]').waitFor();
  assert.match(await page.locator('.model-effort-placeholder').innerText(), /fixture \/ model-b · high/);
  const summary = page.locator('#summary-board');
  if (!(await summary.isVisible())) await page.locator('.right-tool-rail [aria-controls="summary-board"]').click();
  assert.ok(await summary.isVisible());
  await summary.getByText('record-B', { exact: true }).waitFor();
  assert.equal(await summary.getByText('record-A', { exact: true }).count(), 0);
  assert.equal(await summary.getByText('Available Skills').count(), 0);
  await page.screenshot({ path: join(output, 'preview-summary.png') });
  await trigger('button', 'TOKEN-COLD-B'); await pending.waitFor();
  await held('B');
  assert.equal(await send.isDisabled(), true);
  await release('B'); await sample('cold-button', 'TOKEN-COLD-B', 'model-b', 'B');
  checks.push('target model and effort, Summary-only rail and duplicate button fence');
  phase = 'warm A';
  await selectGate();
  await clickNav('A'); await ready('A'); await trigger('enter', 'TOKEN-WARM');
  await sample('warm-enter', 'TOKEN-WARM', 'model-a', 'A');
  phase = 'cancel and detach';
  await selectGate('C');
  await clickNav('C'); await trigger('enter', 'TOKEN-CANCEL'); await pending.waitFor();
  await held('C');
  await page.getByRole('button', { name: 'Cancel pending send' }).click();
  await page.waitForFunction(() => document.querySelector('.composer-input')?.value === 'TOKEN-CANCEL');
  await release('C');
  await selectGate('E');
  await clickNav('E');
  await trigger('button', 'TOKEN-DETACH'); await pending.waitFor();
  await held('E');
  await clickNav('A'); await ready('A');
  await release('E'); await clickNav('E'); await ready('E');
  assert.equal(await textbox.evaluate(element => element.value), 'TOKEN-DETACH');
  await clickNav('C'); await ready('C');
  assert.equal(await textbox.evaluate(element => element.value), 'TOKEN-CANCEL');
  assert.ok(!requests.some(item => ['TOKEN-DETACH', 'TOKEN-CANCEL'].includes(item.token)));
  checks.push('cancel, navigate away, late readiness, revisit restores precisely once');
  phase = 'failed readiness and draft recovery';
  await selectGate();
  await clickNav('D'); await trigger('enter', 'TOKEN-FAILED');
  await page.getByText('Not sent. Draft retained; review the conversation before retrying.').waitFor();
  assert.equal(await textbox.evaluate(element => element.value), 'TOKEN-FAILED');
  assert.ok(!requests.some(item => item.token === 'TOKEN-FAILED'));
  await mkdir(missing);
  await page.getByRole('button', { name: 'Reconnect conversation' }).click();
  await ready('D');
  await page.waitForFunction(() => !document.querySelector('.session-navigation-pending'));
  await trigger('button', 'TOKEN-RECOVERED');
  await sample('recovery', 'TOKEN-RECOVERED', 'model-a', 'D');
  checks.push('failed readiness, explicit recovery and single retry');
  phase = 'first send';
  await page.locator('.new-chat').click();
  await page.waitForFunction(async () => Boolean((await window.desktop.snapshot()).draftId));
  await page.evaluate(() => { window.fixtureSample = {}; });
  await trigger('enter', 'TOKEN-FIRST');
  await sample('first', 'TOKEN-FIRST', 'model-a');
  checks.push('first send still creates one session and admits one turn');
  assert.deepEqual(errors, []);
  assert.deepEqual(pageErrors, []);
} catch (error) { failure = `${phase}: ${error.stack}`; }
finally {
  for (const id of ['a', 'b', 'c', 'e']) await writeFile(join(scratch, `cold-${id}.release`), '').catch(() => {});
  if (app) {
    try { await closeDesktopFixtureAndWait(app); }
    catch (error) { retainTestProfile(scratch); failure = `${failure ?? ''}\nShutdown: ${error.message}`; }
  }
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await writeFile(join(output, 'results.json'), JSON.stringify({ exe, checks, timings, requests, updates, errors, pageErrors, failure }, null, 2));
}
assert.ok(!failure, failure);
