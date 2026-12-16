import { launchDesktopAcceptance, requireVisibleDesktop } from './desktop-acceptance.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { cp, mkdir, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { waitForSessionFixtureSnapshot } from './session-fixture.mjs';
import { settleLayout } from './settle-layout.mjs';

const exe = process.env.DESKTOP_VERIFY_EXE ?? process.env.CI_COLD_SUBMISSION_EXE;
const output = process.env.DESKTOP_VERIFY_OUTPUT ?? process.env.CI_COLD_SUBMISSION_OUTPUT;
assert.equal(process.platform, 'win32', 'This fixture requires a packaged Windows resident runtime');
assert.ok(exe && output && isAbsolute(exe) && isAbsolute(output));
requireVisibleDesktop('Packaged cold-submission frame timing needs a native rendering cadence');
await mkdir(dirname(output), { recursive: true });
await mkdir(output);
const scratch = await realpath(await mkdtemp(join(tmpdir(), 'cold-submit-fixture-')));
const profile = join(scratch, 'profile');
const root = join(profile, 'step-runtime');
const project = join(scratch, 'project');
const missing = join(scratch, 'initially-missing');
const probe = join(scratch, 'mcp.mjs');
const node = join(dirname(exe), 'resources/runtime/node/node.exe');
const requests = [], errors = [], pageErrors = [], timings = [], checks = [], updates = [], handoffs = [];
const toolbarSamples = [];
const parity = [];
const gpt = 'gpt-6.2-sol';
const targetProvider = 'desktop-custom-11111111-1111-4111-8111-111111111111';
const unnamedProvider = 'desktop-custom-22222222-2222-4222-8222-222222222222';
const otherProvider = 'desktop-custom-33333333-3333-4333-8333-333333333333';
let app, phase = 'setup', failure, finalState;
async function closeOwnedInputHelper(parents) {
  const logs = await readdir(join(scratch, 'AppData/LocalLow/SogouPY/LOG/APP')).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const pids = logs.map(file => Number(/^SGTool_(\d+)\.log$/i.exec(file)?.[1])).filter(pid => Number.isSafeInteger(pid) && pid > 0);
  if (!pids.length) return;
  assert.ok(parents.length && parents.every(pid => Number.isSafeInteger(pid) && pid > 0));
  // Only a helper with a log in this synthetic HOME and an owned browser parent may be stopped.
  await promisify(execFile)(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', `
$ErrorActionPreference = 'Stop'
$parents = @(${parents.join(',')})
foreach ($pidValue in @(${pids.join(',')})) {
  $item = Get-CimInstance Win32_Process -Filter "ProcessId = $pidValue"
  if ($item.Name -eq 'SGTool.exe' -and $parents -contains $item.ParentProcessId) { Stop-Process -Id $item.ProcessId }
}`], { windowsHide: true, timeout: 12000 });
}
const server = createServer(async (req, res) => {
  try {
    const responses = req.url === '/v1/responses';
    assert.ok(responses || req.url === '/v1/chat/completions');
    assert.equal(req.headers.authorization, 'Bearer synthetic');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const messages = responses ? body.input : body.messages;
    const contents = JSON.stringify(messages.findLast(message => message.role === 'user')?.content);
    const token = contents?.match(/TOKEN-[A-Z-]+/)?.[0];
    assert.ok(token, 'Fixture received an unrecognized prompt');
    requests.push({ token, path: req.url, time: Date.now(), model: body.model, effort: responses ? body.reasoning?.effort : body.reasoning_effort,
      history: ['A', 'B', 'C', 'D', 'E'].filter(id => JSON.stringify(messages).includes(`history-${id}`)) });
    res.setHeader('content-type', 'text/event-stream');
    if (responses) {
      const content = `reply-${token}`;
      const item = { type: 'message', id: 'msg_fixture', role: 'assistant' };
      const sse = packet => res.write(`data: ${JSON.stringify(packet)}\n\n`);
      sse({ type: 'response.created', response: { id: 'resp_fixture' } });
      sse({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } });
      sse({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: content });
      sse({ type: 'response.output_item.done', output_index: 0, item: { ...item, status: 'completed',
        content: [{ type: 'output_text', text: content, annotations: [] }] } });
      sse({ type: 'response.completed', response: { id: 'resp_fixture', status: 'completed',
        usage: { input_tokens: 21000, output_tokens: 5, total_tokens: 21005, input_tokens_details: { cached_tokens: 0 } } } });
      res.end();
      return;
    }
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
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'en', theme: 'dark',
    workspace: project, workspaces: [project, missing], autoCheckUpdates: false,
    interfaceSettings: { preset: 'detailed' }, network: { mode: 'direct', proxyUrl: '' } }));
  await mkdir(join(root, 'plugins'), { recursive: true });
  await cp(new URL('../../theme-marketplace/plugins/stellar-cruise/', import.meta.url), join(root, 'plugins', 'stellar-cruise'), { recursive: true });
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
    if (['cold-a', 'cold-b', 'cold-c', 'cold-e', 'cold-n'].includes(id)) {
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
  for (const id of ['A', 'B', 'C', 'D', 'E', 'F', 'G']) {
    const session = `cold-${id.toLowerCase()}`, timestamp = new Date().toISOString();
    const modelId = ['B', 'G'].includes(id) ? gpt : 'model-a', thinkingLevel = id === 'B' ? 'high' : 'low';
    const provider = id === 'B' ? targetProvider : id === 'G' ? unnamedProvider : 'fixture';
    const entries = [{ type: 'session', id: session, version: 3, timestamp, cwd: id === 'D' ? missing : project },
      { type: 'message', id: 'u', parentId: null, timestamp, message: { role: 'user', content: `history-${id}`, timestamp: Date.now() } },
      { type: 'message', id: 'a', parentId: 'u', timestamp, message: { role: 'assistant', provider: 'fixture', model: modelId,
        api: 'openai-completions', stopReason: 'stop', timestamp: Date.now(), content: [{ type: 'text', text: `saved-${id}` }],
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } },
      { type: 'model_change', id: 'm', parentId: 't', timestamp, provider, modelId },
      { type: 'thinking_level_change', id: 'l', parentId: 'm', timestamp, thinkingLevel },
      { type: 'session_info', id: 'n', parentId: 'l', timestamp, name: `Cold ${id}` }];
    entries[2].message.content.push({ type: 'toolCall', id: `agent-${id}`, name: 'subagent',
      arguments: { tasks: [{ agent: 'reader', task: `record-${id}` }] } });
    entries.splice(3, 0, { type: 'message', id: 't', parentId: 'a', timestamp, message: {
      role: 'toolResult', toolName: 'subagent', toolCallId: `agent-${id}`, content: [{ type: 'text', text: 'Completed' }],
      details: { results: [{ agent: 'reader', task: `record-${id}`, status: 'completed' }] }, timestamp: Date.now(),
    } });
    if (id === 'A' || id === 'B') {
      entries.pop();
      let parentId = 'l';
      for (let turn = 0; turn < (id === 'B' ? 32 : 12); turn++) {
        const user = `scroll-user-${turn}`, assistant = `scroll-reply-${turn}`;
        entries.push({ type: 'custom', id: `padding-${turn}`, parentId, timestamp, customType: 'fixture-padding',
          data: id === 'B' ? '0123456789'.repeat(530) : '' });
        entries.push({ type: 'message', id: user, parentId: `padding-${turn}`, timestamp,
          message: { role: 'user', content: `scroll-marker-${turn}`, timestamp: Date.now() } });
        entries.push({ ...entries[2], id: assistant, parentId: user,
          message: { ...entries[2].message, content: [
            { type: 'thinking', thinking: `Offline fixture reasoning ${turn}. `.repeat(8) },
            { type: 'text', text: `Saved scroll response ${turn}. ` + 'A representative wrapped paragraph. '.repeat(12) },
          ] } });
        parentId = assistant;
      }
      if (id === 'B') {
        entries.push({ ...entries[1], id: 'summary-u', parentId,
          message: { ...entries[1].message, content: 'A saved turn with a delegated task' } });
        entries.push({ ...entries[2], id: 'summary-a', parentId: 'summary-u',
          message: { ...entries[2].message, content: [
            { type: 'text', text: 'The latest saved delegation' },
            { type: 'toolCall', id: 'latest-agent-b', name: 'subagent', arguments: { tasks: [{ agent: 'reader', task: 'record-B' }] } },
          ] } });
        entries.push({ ...entries[3], id: 'summary-t', parentId: 'summary-a',
          message: { ...entries[3].message, toolCallId: 'latest-agent-b' } });
        parentId = 'summary-t';
        entries.push({ type: 'model_change', id: 'sibling', parentId: 'a', timestamp, provider: 'fixture', modelId: 'model-a' });
        entries.push({ type: 'thinking_level_change', id: 'sibling-effort', parentId: 'sibling', timestamp, thinkingLevel: 'max' });
      }
      entries.push({ type: 'session_info', id: 'n', parentId, timestamp, name: `Cold ${id}` });
    }
    const lines = entries.map(value => JSON.stringify(value));
    if (id === 'B') assert.ok(Buffer.byteLength(lines.slice(entries.findIndex(entry => entry.id === 'l') + 1).join('\n')) > 128 * 1024);
    await writeFile(join(root, 'sessions', `${session}.jsonl`), lines.join('\n') + '\n');
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles(?:\(x86\))?|programw6432|processor_architecture)$/i.test(key)));
  Object.assign(env, { DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1', HOME: scratch, USERPROFILE: scratch,
    LOCALAPPDATA: join(scratch, 'AppData/Local'), APPDATA: join(scratch, 'AppData/Roaming'), TEMP: scratch, TMP: scratch,
    HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1' });
  phase = 'launch';
  app = await launchDesktopAcceptance(electron, { executablePath: exe, cwd: project, env, timeout: 60000,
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
  assert.equal(await page.evaluate(async () => (await window.desktop.snapshot()).runtimeExecution?.active), 'resident');
  await page.evaluate(async ({ targetProvider, unnamedProvider, otherProvider, gpt, baseUrl }) => {
    for (const [id, name] of [[targetProvider, gpt], [unnamedProvider, `${unnamedProvider}/${gpt}`], [otherProvider, 'Other connection GPT']]) {
      await window.desktop.saveProvider({ id, name: id === targetProvider ? 'Responses fixture' : 'Other fixture connection',
        baseUrl: id === targetProvider ? `${baseUrl}/v1` : `${baseUrl}/other/v1`, api: 'openai-responses', enabled: true,
        keyless: false, models: [{ id: gpt, name, reasoning: true, vision: false, contextWindow: 100000, maxTokens: 1024,
          thinkingLevels: ['low', 'high'] }] }, 'synthetic');
    }
  }, { targetProvider, unnamedProvider, otherProvider, gpt, baseUrl: `http://127.0.0.1:${server.address().port}` });
  await waitForSessionFixtureSnapshot(page, value => !value.providerSettingsPending, 'the provider-qualified model identities');
  await app.evaluate(({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0]; view.setOpacity(0); view.setIgnoreMouseEvents(true); view.setSize(1400, 900); view.showInactive();
  });
  await app.evaluate(({ ipcMain }) => {
    const original = ipcMain._invokeHandlers.get('desktop');
    globalThis.coldHandoffGates = new Map();
    globalThis.coldHandoffTrace = [];
    globalThis.releaseColdHandoff = key => {
      const release = globalThis.coldHandoffGates.get(key);
      globalThis.coldHandoffGates.set(key, true);
      globalThis.coldHandoffTrace.push(['release', key]);
      if (typeof release === 'function') release();
    };
    ipcMain.removeHandler('desktop');
    ipcMain.handle('desktop', async (event, method, ...args) => {
      const id = args[0];
      if (id === 'cold-b' && ['navigateSession', 'sessionSelectionPreview'].includes(method)) await globalThis.coldBStartupGate;
      let result;
      try {
        result = await original(event, method, ...args);
      } catch (error) {
        // Keep D's genuine bind rejection from painting before Enter reaches the cold composer.
        if (method === 'navigateSession' && id === 'cold-d' && globalThis.coldHandoffGates.get(id) !== true) {
          globalThis.coldHandoffTrace.push(['hold-rejection', method, id]);
          await new Promise(resolve => globalThis.coldHandoffGates.set(id, resolve));
        }
        throw error;
      }
      const key = method === 'navigateSession' && ['cold-a', 'cold-b', 'cold-f', 'cold-g'].includes(id) ? id
        : method === 'sessionSelectionPreview' && (id === 'cold-f' || id === 'cold-b' && globalThis.withholdColdBPreview)
          ? `preview-${id.at(-1)}` : undefined;
      if (key && globalThis.coldHandoffGates.get(key) !== true)
        await new Promise(resolve => globalThis.coldHandoffGates.set(key, resolve));
      if (key) globalThis.coldHandoffTrace.push(['return', method, key, result?.state?.sessionId ?? result?.sessionId ?? null]);
      return result;
    });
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
          if (label?.textContent?.includes(id === 'B' ? 'gpt-6.2-sol' : 'model-a')) {
            window.fixtureSample.model = Date.now(); window.fixtureSample.label = label.textContent;
          } else if (Date.now() - window.fixtureSample.clicked < 3000) requestAnimationFrame(observe);
        };
        requestAnimationFrame(observe);
      }, { capture: true, once: true });
    }, id);
    await row(id).click();
  };
  const trigger = async (mode, token, { retained = false } = {}) => {
    if (retained) assert.equal(await textbox.evaluate(element => element.value), token);
    else await textbox.fill(token);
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
    assert.equal(accepted[0].path, id === 'B' ? '/v1/responses' : '/v1/chat/completions');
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
  const body = page.locator('#conversation-scroll > .messages');
  const modelPreview = page.locator('.model-effort[data-selection]');
  const resize = (width, height) => app.evaluate(({ BrowserWindow }, { width, height }) => BrowserWindow.getAllWindows()[0].setSize(width, height), { width, height });
  const sidebar = page.getByRole('button', { name: 'Sidebar', exact: true });
  const narrow = async () => {
    await resize(700, 800);
    await page.waitForFunction(() => innerWidth <= 720 && document.documentElement.dataset.theme === 'dark'
      && document.querySelector('.app')?.classList.contains('sidebar-compact'));
    if (await sidebar.getAttribute('aria-expanded') === 'true') await sidebar.click();
    await page.waitForFunction(() => document.querySelector('.composer-tools')?.getBoundingClientRect().width > 570);
  };
  const toolbar = async (stage, remember = false) => {
    const value = await page.evaluate(remember => {
      const root = document.querySelector('.composer-tools');
      const elements = [root, root.querySelector('[aria-label="Add attachments"]'), root.querySelector('.permission-trigger'),
        root.querySelector('.model-effort-trigger'), root.querySelector('.composer-action-button'), root.querySelector('.speech-input > button')];
      if (remember) window.toolbarElements = elements;
      const box = root.getBoundingClientRect();
      const ring = root.querySelector('.context-ring');
      return { theme: document.documentElement.dataset.theme, material: document.documentElement.dataset.themeMaterial, width: window.innerWidth,
        ring: { usage: ring.getAttribute('aria-valuenow'), background: getComputedStyle(ring).background },
        same: elements.map((element, index) => window.toolbarElements?.[index] === element),
        buttons: elements.slice(1).map(element => element && ({
          text: element.textContent, modelName: element.querySelector('.model-effort-name')?.textContent,
          effort: element.querySelector('.model-effort-level')?.textContent,
          preset: element.className, disabled: element.disabled,
          color: getComputedStyle(element).color, opacity: getComputedStyle(element).opacity,
          background: getComputedStyle(element).backgroundColor,
          left: element.getBoundingClientRect().left - box.left, right: element.getBoundingClientRect().right - box.left,
          height: element.getBoundingClientRect().height,
        })), toolsWidth: box.width };
    }, remember);
    toolbarSamples.push({ stage, ...value });
    assert.equal(value.theme, 'dark');
    assert.ok(value.width <= 720);
    assert.ok(value.buttons.every(Boolean), 'Attachment, permission, model and send entries must all be present');
    assert.ok(value.same.slice(0, 5).every(Boolean), 'The toolbar and primary controls keep their DOM identities');
    const ordered = [...value.buttons].sort((a, b) => a.left - b.left);
    assert.ok(ordered.every(({ left, right }, index) => left >= 0 && right <= value.toolsWidth
      && (!index || left >= ordered[index - 1].right)), 'Toolbar controls must fit without overlap');
    assert.ok(!JSON.stringify(value.buttons).includes('desktop-custom-'), 'Internal connection identifiers never reach the toolbar');
    return value.buttons.map((button, index) => ({ ...button,
      offset: index < 2 ? button.left : value.toolsWidth - button.right, width: button.right - button.left }));
  };
  const slots = buttons => buttons.map(({ offset, width, height }) => [offset, width, height]);
  const sameSlots = (before, after) => {
    const from = slots(before), to = slots(after);
    assert.ok(to.every((slot, i) => slot.every((value, j) => Math.abs(value - from[i][j]) < 0.001)),
      `Toolbar slots changed: ${JSON.stringify({ from, to })}`);
  };
  const appearance = buttons => buttons.filter((_, index) => index !== 3)
    .map(({ color, opacity, background }) => ({ color, opacity, background }));
  const releaseHandoff = key => app.evaluate((_, key) => globalThis.releaseColdHandoff(key), key);
  async function sampleHandoff(id, follow, releaseReadiness) {
    const session = `cold-${id.toLowerCase()}`;
    await page.evaluate(({ session, follow }) => {
      const viewport = document.querySelector('#conversation-scroll');
      const host = viewport.querySelector('.messages.session-reading-preview');
      if (!host || host.dataset.transcriptSession !== session) throw new Error('Expected painted target preview');
      if (follow && viewport.scrollHeight <= viewport.clientHeight + 100) throw new Error('Expected a scrollable tail');
      const first = () => Array.from(host.querySelectorAll(':scope > article[data-message-index]'))
        .find(article => article.getBoundingClientRect().bottom > viewport.getBoundingClientRect().top);
      const anchor = first();
      if (!anchor || anchor.hasAttribute('data-history-placeholder')) throw new Error('Expected a painted message anchor');
      const frames = [];
      const deadline = performance.now() + 20_000;
      let live = 0;
      const capture = timestamp => {
        const current = viewport.querySelector(':scope > .messages');
        const preview = current?.classList.contains('session-reading-preview');
        frames.push({ timestamp, preview: Boolean(preview), session: current?.dataset.transcriptSession,
          sameHost: host === current, sameAnchor: anchor.isConnected, index: anchor.dataset.messageIndex,
          top: anchor.getBoundingClientRect().top, viewportTop: viewport.getBoundingClientRect().top,
          opacity: current && +getComputedStyle(current).opacity, distance: viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop });
        if (preview && frames.length > 24) frames.shift();
        if (!preview && ++live >= 12 || timestamp > deadline) return;
        requestAnimationFrame(capture);
      };
      window.coldHandoffFrames = frames;
      requestAnimationFrame(capture);
    }, { session, follow });
    await page.evaluate(() => new Promise(requestAnimationFrame));
    await releaseReadiness();
    await releaseHandoff(session);
    await page.waitForFunction(() => window.coldHandoffFrames?.filter(frame => !frame.preview).length >= 12)
      .catch(async error => { throw new Error(`${error.message}: ${JSON.stringify((await page.evaluate(() => window.coldHandoffFrames)).slice(-3))}`); });
    const frames = await page.evaluate(() => window.coldHandoffFrames);
    const previous = frames.filter(frame => frame.preview).at(-1);
    const after = frames.filter(frame => !frame.preview);
    assert.ok(previous && after.length >= 12, 'Both sides of the handoff were sampled');
    assert.ok(frames.every(frame => frame.session === session && frame.sameHost && frame.opacity === 1),
      `Unexpected remount, wrong session or opacity: ${JSON.stringify(frames.slice(-15))}`);
    const maxDelta = follow ? Math.max(...frames.map(frame => Math.abs(frame.distance)))
      : Math.max(...after.map(frame => Math.abs(frame.top - previous.top)));
    if (!follow) assert.ok(after.every(frame => frame.sameAnchor), 'Reading anchor survived binding');
    assert.ok(maxDelta <= 2, `Transcript moved ${maxDelta}px at handoff: ${JSON.stringify(frames.slice(-15))}`);
    handoffs.push({ id, mode: follow ? 'tail' : 'anchor', maxDelta, frames });
  }
  phase = 'cold enter, rapid repeat';
  await selectGate('A');
  await clickNav('A'); await trigger('enter', 'TOKEN-COLD-A');
  await pending.waitFor();
  await held('A');
  await textbox.press('Enter');
  assert.equal(requests.length, 0);
  await body.locator('article').first().waitFor();
  await sampleHandoff('A', true, () => release('A'));
  await sample('cold-enter', 'TOKEN-COLD-A', 'model-a', 'A');
  checks.push('held readiness and rapid duplicate Enter');
  phase = 'cold button and summary';
  await narrow();
  const aState = await waitForSessionFixtureSnapshot(page, value => value.state?.sessionId === 'cold-a' && value.permissionPreset === 'ask', 'A authoritative Ask');
  await page.evaluate(id => window.desktop.command('set_permission_preset', { preset: 'approve-for-me' }, id), aState.runtimeId);
  await page.locator('.composer-tools .permission-approve-for-me').waitFor();
  const steady = await toolbar('A ready', true);
  await page.screenshot({ path: join(output, 'toolbar-dark-narrow-before.png') });
  await selectGate('B');
  await app.evaluate(() => {
    globalThis.coldBStartupGate = new Promise(resolve => { globalThis.releaseColdBStartup = resolve; });
  });
  if (await sidebar.getAttribute('aria-expanded') === 'false') await sidebar.click();
  await clickNav('B');
  await page.waitForFunction(() => document.querySelector('.composer-tools')?.getBoundingClientRect().width > 570);
  await modelPreview.waitFor();
  const unknownToolbar = await toolbar('B before native start');
  assert.deepEqual(unknownToolbar.slice(0, 3).map(item => item.disabled), [true, true, true]);
  assert.equal(unknownToolbar[1].text, 'Permissions', 'Before binding, do not infer permission from A or global defaults');
  assert.equal(unknownToolbar[1].preset, 'permission-trigger');
  assert.equal(unknownToolbar[2].modelName, 'Model not confirmed');
  await app.evaluate(() => globalThis.releaseColdBStartup());
  await held('B');
  await page.waitForFunction(() => document.querySelector('.model-effort[data-selection]:not([data-selection="reading"])')
    && !document.querySelector('.model-effort-loading-icon'));
  const { residentPermissionPresets } = await waitForSessionFixtureSnapshot(page, value =>
    value.residentPermissionPresets?.some(entry => entry.sessionId === 'cold-b'), 'B authoritative permission while the renderer is still navigating');
  const heldPreset = residentPermissionPresets.find(entry => entry.sessionId === 'cold-b').preset;
  assert.ok(['ask', 'approve-for-me'].includes(heldPreset));
  await page.locator(`.permission-trigger.permission-${heldPreset}`).waitFor();
  const heldToolbar = await toolbar('B held');
  assert.deepEqual(heldToolbar.slice(0, 3).map(item => item.disabled), [true, true, true]);
  assert.equal(heldToolbar[1].text, heldPreset === 'ask' ? 'Ask' : 'Approve for Me');
  assert.ok(heldToolbar.slice(0, 4).every((button, index) => Math.abs(button.offset - steady[index].offset) < 0.001),
    'Natural label widths keep controls anchored on their original sides');
  assert.equal(await modelPreview.locator('.model-effort-level').textContent(), 'high');
  parity.push({ stage: 'B in navigation with MCP held', actual: heldToolbar[2].modelName, expected: gpt });
  assert.equal(await modelPreview.locator('.model-effort-loading-icon').count(), 0);
  await page.screenshot({ path: join(output, 'toolbar-dark-narrow-held.png') });
  assert.equal(requests.length, 1);
  await resize(1400, 900);
  await page.waitForFunction(() => innerWidth >= 1350 && !document.querySelector('.app')?.classList.contains('sidebar-compact'));
  const summary = page.locator('#summary-board');
  if (!(await summary.isVisible())) await page.locator('.right-tool-rail [aria-controls="summary-board"]').click();
  assert.ok(await summary.isVisible());
  await summary.getByText('record-B', { exact: true }).waitFor();
  assert.equal(await summary.getByText('record-A', { exact: true }).count(), 0);
  assert.equal(await summary.getByText('Available Skills').count(), 0);
  await page.screenshot({ path: join(output, 'preview-summary.png') });
  const middle = body.locator('article[data-message-index="32"]');
  await middle.evaluate(element => {
    const viewport = element.closest('#conversation-scroll');
    viewport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -100 }));
    viewport.scrollTop += element.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 50;
  });
  await middle.locator('details.thinking > summary').waitFor();
  const disclosure = middle.locator('details.thinking');
  const toggle = disclosure.locator('summary');
  await toggle.click();
  await page.waitForFunction(() => document.querySelector('article[data-message-index="32"] details.thinking')?.dataset.expanded === 'true');
  await toggle.click();
  await page.waitForFunction(() => document.querySelector('article[data-message-index="32"] details.thinking')?.dataset.expanded === 'false');
  await page.evaluate(() => Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations === 1)
    .map(animation => animation.finished.catch(() => {}))));
  assert.ok(await summary.isVisible());
  await trigger('button', 'TOKEN-COLD-B'); await pending.waitFor();
  assert.equal(await send.isDisabled(), true);
  assert.equal(requests.length, 1);
  await sampleHandoff('B', false, () => Promise.resolve());
  assert.equal(await disclosure.getAttribute('data-expanded'), 'false');
  assert.ok(await summary.isVisible());
  await summary.getByRole('button', { name: 'Close panel', exact: true }).click();
  await narrow();
  const boundWaiting = await waitForSessionFixtureSnapshot(page, value => value.state?.sessionId === 'cold-b'
    && value.state.desktopStartup?.tools.some(tool => tool.status === 'connecting'), 'B bound with held MCP');
  const boundToolbar = await toolbar('B bound, MCP held');
  assert.deepEqual(boundToolbar.slice(0, 3).map(item => item.disabled), [true, true, true]);
  assert.ok(['ask', 'approve-for-me'].includes(boundWaiting.permissionPreset));
  assert.equal(boundToolbar[1].text, boundWaiting.permissionPreset === 'ask' ? 'Ask' : 'Approve for Me');
  parity.push({ stage: 'B bound with MCP held', actual: boundToolbar[2].modelName, expected: gpt });
  await assert.rejects(page.evaluate(id => window.desktop.command('prompt', { message: 'TOKEN-DENIED' }, id), boundWaiting.runtimeId),
    /Resolve the pending submission first/);
  assert.equal(requests.length, 1, 'Even a bound runtime must not dispatch while the gate is held');
  await release('B');
  await sample('cold-button', 'TOKEN-COLD-B', gpt, 'B');
  await page.waitForFunction(() => ['[aria-label="Add attachments"]', '.permission-trigger', '.model-effort-trigger']
    .every(selector => document.querySelector('.composer-tools').querySelector(selector)?.disabled === false));
  const readyToolbar = await toolbar('B ready');
  sameSlots(boundToolbar, readyToolbar);
  parity.push({ stage: 'B ready', actual: readyToolbar[2].modelName, expected: gpt });
  parity.push({ stage: 'bound/ready toolbar paint', actual: appearance(boundToolbar), expected: appearance(readyToolbar) });
  assert.equal(readyToolbar[2].effort, 'high');
  await page.screenshot({ path: join(output, 'toolbar-dark-narrow-ready.png') });
  await page.getByRole('button', { name: 'Model and thinking level' }).click();
  parity.push({ stage: 'picker heading', actual: await page.locator('.model-effort-heading-name').innerText(), expected: gpt });
  await page.getByRole('button', { name: 'Model parameters' }).click();
  parity.push({ stage: 'model detail', actual: await page.locator('.model-parameters-identity strong').innerText(), expected: gpt });
  await page.getByRole('button', { name: 'Model parameters' }).last().click();
  await page.getByRole('button', { name: 'Select model', exact: true }).click({ position: { x: 8, y: 8 } });
  const selected = page.locator('.model-picker-select[aria-pressed=true]');
  assert.ok((await selected.innerText()).includes(gpt));
  assert.equal(await selected.locator('..').getAttribute('data-model-key'), JSON.stringify([targetProvider, gpt]));
  assert.equal(await page.getByText('Other connection GPT', { exact: true }).isVisible(), true);
  await page.keyboard.press('Escape');
  await resize(1400, 900);
  checks.push('target model and effort, Summary-only rail and duplicate button fence');
  phase = 'warm A';
  await selectGate();
  await clickNav('A'); await ready('A'); await trigger('enter', 'TOKEN-WARM');
  await sample('warm-enter', 'TOKEN-WARM', 'model-a', 'A');
  phase = 'late model preview after a switch';
  await clickNav('F');
  await page.waitForFunction(() => Boolean(document.querySelector('.session-reading-preview[data-transcript-session="cold-f"]')));
  const lateDeadline = Date.now() + 5000;
  while (!await app.evaluate(() => typeof globalThis.coldHandoffGates.get('preview-f') === 'function')) {
    assert.ok(Date.now() < lateDeadline, 'The abandoned preview did not reach its reply gate');
    await delay(25);
  }
  await clickNav('G');
  await modelPreview.locator('.model-effort-name').filter({ hasText: 'Model not confirmed' }).waitFor();
  await releaseHandoff('preview-f');
  await releaseHandoff('cold-f');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await modelPreview.locator('.model-effort-name').innerText(), 'Model not confirmed');
  assert.equal(await modelPreview.locator('.model-effort-level').innerText(), 'low');
  assert.equal(await modelPreview.locator('.model-effort-loading-icon').count(), 0);
  assert.equal(await body.getAttribute('data-transcript-session'), 'cold-g');
  await releaseHandoff('cold-g');
  await ready('G');
  checks.push('late preview and bind results cannot paint over another session; unknown model stays unconfirmed');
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
  await clickNav('D');
  const failedToken = 'TOKEN-FAILED';
  const dUpdatesStart = updates.length;
  await trigger('enter', failedToken);
  const retained = page.getByText('Not sent. Draft retained; review the conversation before retrying.', { exact: true });
  await retained.waitFor();
  assert.deepEqual(updates.slice(dUpdatesStart).filter(update => update.sessionId === 'cold-d'), [
    { sessionId: 'cold-d', status: 'waiting' },
    { sessionId: 'cold-d', status: 'failed', reason: 'binding' },
  ]);
  assert.ok(await app.evaluate(() => typeof globalThis.coldHandoffGates.get('cold-d') === 'function'),
    'The original missing-directory error is held at the renderer boundary');
  await releaseHandoff('cold-d');
  await page.getByText('Runtime disconnected · Model unavailable', { exact: true }).waitFor();
  assert.equal(await textbox.evaluate(element => element.value), failedToken);
  assert.equal(await send.isDisabled(), true);
  assert.equal(await page.evaluate(async () => (await window.desktop.snapshot()).state?.sessionId), 'cold-c');
  assert.ok(!requests.some(item => item.token === failedToken));
  await mkdir(missing);
  await page.getByRole('button', { name: 'Reconnect conversation' }).click();
  await ready('D');
  assert.ok(!requests.some(item => item.token === failedToken), 'Reconnecting must not send the retained draft');
  await trigger('button', failedToken, { retained: true });
  await sample('recovery', failedToken, 'model-a', 'D');
  checks.push('failed readiness, explicit recovery and single retry');
  phase = 'Full Access and Stellar toolbar';
  await clickNav('B'); await ready('B');
  const permission = page.getByRole('button', { name: 'Access permissions' });
  await permission.click();
  await page.getByRole('menuitemradio', { name: /^Full Access/ }).click();
  await page.getByRole('dialog', { name: 'Enable full access?' }).getByRole('button', { name: 'Enable for this session' }).click();
  await page.locator('.permission-full-access').waitFor();
  await page.evaluate(() => window.desktop.preferences({ theme: 'plugin:stellar-cruise', themeMotion: false }));
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send('runtime-event', { type: 'desktop_sessions_changed' }));
  await page.waitForFunction(() => document.documentElement.dataset.themeMaterial === 'stellar');
  await narrow();
  const liveFull = await toolbar('B Full Access ready in Stellar', true);
  assert.ok(liveFull[1].width < 132 && liveFull[2].width < 176, 'No extra reserved width on the original permission and model controls');
  assert.equal(liveFull[1].color, 'oklch(0.78 0.13 70)');
  const liveRing = toolbarSamples.at(-1).ring;
  assert.ok(Number(liveRing.usage) > 10, 'The target has measurable context usage from its previous Responses turn');
  await page.getByRole('button', { name: 'Model and thinking level' }).click();
  await page.getByRole('button', { name: 'Select model', exact: true }).click({ position: { x: 8, y: 8 } });
  const stellarSelected = page.locator('.model-picker-row.is-selected').filter({ has: page.locator('button[aria-pressed=true].model-picker-select') });
  await stellarSelected.locator('.model-picker-check svg').waitFor();
  assert.equal(await stellarSelected.getAttribute('data-model-key'), JSON.stringify([targetProvider, gpt]));
  assert.notEqual(await stellarSelected.evaluate(element => getComputedStyle(element).backgroundColor), 'rgba(0, 0, 0, 0)');
  await settleLayout(page.locator('.model-effort-popover'));
  await page.screenshot({ path: join(output, 'picker-stellar-selected.png') });
  await page.keyboard.press('Escape');
  const visit = async id => {
    if (await sidebar.getAttribute('aria-expanded') === 'false') await sidebar.click();
    await clickNav(id);
    if (await sidebar.getAttribute('aria-expanded') === 'true') await sidebar.click();
    await page.locator('.sidebar').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelector('.composer-tools')?.getBoundingClientRect().width > 570);
  };
  for (const withhold of [false, true]) {
    await visit('A'); await ready('A');
    assert.ok(Number(await page.locator('.context-ring').getAttribute('aria-valuenow')) < Number(liveRing.usage));
    await app.evaluate((_, withhold) => {
      globalThis.coldHandoffGates.delete('cold-b');
      globalThis.withholdColdBPreview = withhold;
    }, withhold);
    await visit('B');
    await modelPreview.waitFor();
    if (!withhold) {
      await page.locator('.permission-full-access').waitFor();
      const fullHeld = await toolbar('B Full Access preview in Stellar');
      sameSlots(liveFull, fullHeld);
      assert.deepEqual(fullHeld.slice(0, 3).map(item => item.disabled), [true, true, true]);
      parity.push({ stage: 'Stellar Full Access paint', actual: appearance(fullHeld), expected: appearance(liveFull) });
      parity.push({ stage: 'Stellar target context ring', actual: toolbarSamples.at(-1).ring, expected: liveRing });
      await page.screenshot({ path: join(output, 'toolbar-stellar-full-access-preview.png') });
    } else {
      assert.equal(await modelPreview.getAttribute('data-selection'), 'reading', 'The combined preview is still withheld');
      const early = await toolbar('B Full Access before model preview in Stellar');
      assert.equal(early[1].text, 'Full Access');
      sameSlots([liveFull[1]], [early[1]]);
      assert.equal(early[1].disabled, true);
      parity.push({ stage: 'Stellar Full Access color before model lookup', actual: early[1].color, expected: liveFull[1].color });
      await page.screenshot({ path: join(output, 'toolbar-stellar-full-access-before-model.png') });
    }
    const token = withhold ? 'TOKEN-FULL-WITHHELD' : 'TOKEN-FULL-KNOWN';
    const updateStart = updates.length;
    await textbox.fill(token);
    await send.click();
    await page.waitForFunction(() => document.querySelector('.composer-prepare-status, .cold-submission-row [role="status"]'));
    if (!withhold) {
      parity.push({ stage: 'Full Access preparation', actual: await pending.isVisible(), expected: true });
      await page.screenshot({ path: join(output, 'toolbar-stellar-full-access-wait.png') });
    } else {
      const deadline = Date.now() + 8000;
      while (!updates.slice(updateStart).some(update => update.sessionId === 'cold-b' && update.status === 'failed')) {
        assert.ok(Date.now() < deadline, 'The withheld preview must still reach the native permission fence');
        await delay(25);
      }
      parity.push({ stage: 'known native permission is not a provider failure', actual: updates.slice(updateStart)
        .some(update => update.sessionId === 'cold-b' && update.reason === 'full-access'), expected: true });
      await releaseHandoff('preview-b');
    }
    await releaseHandoff('cold-b');
    await ready('B');
    await page.waitForFunction(() => !document.querySelector('.composer-action-button').disabled);
    assert.equal(await textbox.evaluate(element => element.value), token);
    assert.ok(!requests.some(item => item.token === token), 'Full Access must never dispatch a cold receipt');
    parity.push({ stage: `Full Access requires explicit resend (withhold=${withhold})`,
      actual: await page.getByText('Full Access: draft retained. Send it manually.', { exact: true }).isVisible(), expected: true });
    if (!withhold) await page.screenshot({ path: join(output, 'toolbar-stellar-full-access-ready.png') });
    await trigger('enter', token);
    await sample('full-access-explicit', token, gpt, 'B');
  }
  assert.equal(await page.locator('.app-error-banner').count(), 0);
  await resize(1400, 900);
  checks.push('Full Access: same themed toolbar, target context, preserved draft and one explicit Responses send');
  phase = 'first send';
  await selectGate('N');
  await page.locator('.new-chat').click();
  await page.waitForFunction(async () => Boolean((await window.desktop.snapshot()).draftId));
  await page.evaluate(() => { window.fixtureSample = {}; });
  await trigger('enter', 'TOKEN-FIRST');
  await held('N');
  assert.ok(await page.locator('.composer-prepare-status').isVisible(), 'New-session composer retains its first-send waiting indicator');
  assert.ok(!requests.some(item => item.token === 'TOKEN-FIRST'));
  await release('N');
  await sample('first', 'TOKEN-FIRST', 'model-a');
  checks.push('first send still creates one session and admits one turn');
  assert.deepEqual(errors, []);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(parity.filter(({ actual, expected }) => JSON.stringify(actual) !== JSON.stringify(expected)), []);
} catch (error) {
  failure = `${phase}: ${error.stack}`;
  if (app) finalState = {
    trace: await app.evaluate(() => globalThis.coldHandoffTrace).catch(() => undefined),
    renderer: await (await app.firstWindow()).evaluate(async () => ({
      status: document.querySelector('.session-reading-status')?.textContent,
      banner: document.querySelector('.app-error-banner')?.textContent,
      active: (await window.desktop.snapshot()).state?.sessionId,
      current: document.querySelector('.messages')?.dataset.transcriptSession,
    })).catch(() => undefined),
  };
}
finally {
  for (const id of ['a', 'b', 'c', 'e', 'n']) await writeFile(join(scratch, `cold-${id}.release`), '').catch(() => {});
  if (app) {
    await app.evaluate(() => {
      globalThis.releaseColdBStartup?.();
      for (const key of globalThis.coldHandoffGates?.keys() ?? []) globalThis.releaseColdHandoff(key);
    }).catch(() => {});
    try {
      const parents = await app.evaluate(({ app }) => [process.pid, ...app.getAppMetrics().map(item => item.pid)]);
      await closeDesktopFixtureAndWait(app);
      await closeOwnedInputHelper(parents);
      await removeTestProfile(scratch);
    }
    catch (error) { retainTestProfile(scratch); failure = `${failure ?? ''}\nShutdown: ${error.message}`; }
  }
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await writeFile(join(output, 'results.json'), JSON.stringify({ exe, checks, timings, handoffs, toolbarSamples, parity, requests, updates, errors, pageErrors, failure, finalState }, null, 2));
}
assert.ok(!failure, failure);
