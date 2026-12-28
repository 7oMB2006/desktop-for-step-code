import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { _electron as electron } from 'playwright';
import { desktopAcceptanceMode } from '../electron/acceptance-mode.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { fixtureRuntimeChildren } from './fixture-runtime-children.mjs';
import { waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { mkdtemp } from './test-profile.mjs';

const profile = await realpath(await mkdtemp(join(tmpdir(), 'desktop-subagent-roles-')));
const workspace = join(profile, 'workspace');
const runtimeData = join(profile, 'step-runtime');
const pluginAlias = '档案审查员';
const pluginDisplayName = '插件档案审查';
const pluginReadFile = 'plugin-role-fixture.txt';
const pluginReadValue = `PLUGIN_ROLE_NATIVE_READ_${randomUUID()}`;
const pluginReadTrace = join(profile, 'plugin-role-parent-reads.jsonl');
await mkdir(workspace);
await mkdir(runtimeData);
await mkdir(join(runtimeData, 'agent'));
await mkdir(join(runtimeData, 'agent/extensions'));
await mkdir(join(runtimeData, 'plugins'));
await writeFile(join(runtimeData, 'plugins/.stepcode-preinstalled'), '["steppage"]');
await writeFile(join(workspace, pluginReadFile), `${pluginReadValue}\n`);
await writeFile(pluginReadTrace, '');
// Observe the real parent session's result hook; plugin workers load no extensions.
await writeFile(join(runtimeData, 'agent/extensions/plugin-read-trace.ts'), [
  "import { appendFile } from 'node:fs/promises';",
  'export default function tracePluginReads(pi) {',
  "  pi.on('tool_result', async (event, ctx) => {",
  "    if (event.toolName !== 'read_file' || !event.toolCallId.startsWith('ROLE-CHILD-plugin-')) return;",
  `    await appendFile(${JSON.stringify(pluginReadTrace)}, JSON.stringify({`,
  '      pid: process.pid, child: process.env.STEPCODE_SUBAGENT_CHILD === "1",',
  '      sessionId: ctx.sessionManager.getSessionId(), callId: event.toolCallId,',
  '      path: event.input.path, isError: event.isError,',
  "      output: event.content.filter(block => block.type === 'text').map(block => block.text).join('\\n'),",
  "    }) + '\\n');",
  '  });',
  '}',
  '',
].join('\n'));
await writeFile(join(runtimeData, 'agent/settings.json'), JSON.stringify({ defaultProjectTrust: 'never' }));
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  language: 'zh', theme: 'dark', workspaces: [workspace], autoCheckUpdates: false, autoGenerateSessionTitles: false,
}));
const roleEvents = join(profile, 'role-mcp-events.jsonl');
const roleServer = join(import.meta.dirname, 'fixture-plugin-reload-mcp.mjs');
await writeFile(join(runtimeData, 'config.toml'), 'permissionPreset = "approve-for-me"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n'
  + `[mcp_servers.notes]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify([roleServer, 'notes', roleEvents])}\n`);

const text = message => typeof message?.content === 'string' ? message.content
  : message?.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? '';
const traffic = [];
const childInputs = new Map();
const pluginReads = new Map();
const pluginMappings = new Map();
const delegations = new Map();
const heldChildren = new Map();
let serverFailure;
let reviewProvider;
const server = createServer(async (req, res) => {
  try {
    assert.equal(req.headers.authorization, 'Bearer subagent-role-test');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const index = body.messages.findLastIndex(message => message.role === 'user' && /^ROLE-(PARENT|CHILD)-/.test(text(message).trim()));
    assert.ok(index >= 0, 'fixture request has a task marker');
    const input = text(body.messages[index]).trim();
    const task = input.split(/\r?\n/u)[0];
    const result = body.messages.slice(index + 1).find(message => message.role === 'tool' && message.tool_call_id === task);
    traffic.push({ task, path: req.url, model: body.model, effort: body.reasoning_effort });
    if (task.startsWith('ROLE-CHILD-')) childInputs.set(task, {
      system: body.messages.filter(message => message.role === 'system' || message.role === 'developer').map(text).join('\n'),
      tools: body.tools?.map(tool => tool.function.name).sort() ?? [],
      history: body.messages.map(text).join('\n'),
    });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
      id: `fixture-${traffic.length}`, object: 'chat.completion.chunk', created: 1, model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`);
    send({ role: 'assistant', content: '' });
    if (task.startsWith('ROLE-PARENT-') && !result) {
      const workflow = task.endsWith('-workflow');
      const toolName = workflow ? 'workflow' : 'subagent';
      assert.ok(body.tools.some(tool => tool.function?.name === toolName));
      const roles = task.endsWith('-routed') ? ['explore', 'review', 'planner', 'general'] : ['review'];
      const options = { model: `${reviewProvider}/same-id`, effort: 'high', agentType: 'review' };
      let args = workflow ? { script: `return await agent("ROLE-CHILD-workflow", ${JSON.stringify(options)});`, agentTimeoutMs: 30000 }
        : delegations.get(task) ?? { tasks: roles.map(agent => ({ agent, task: `ROLE-CHILD-${agent}` })) };
      if (task === 'ROLE-PARENT-chinese') {
        assert.match(input, /请让代码审查员检查改动/u);
        assert.ok(body.tools.some(tool => tool.function?.name === 'subagent_catalog'));
        const context = body.messages.map(text).join('\n');
        const catalogLine = context.split(/\r?\n/u).find(line => line.startsWith('{"roles":'));
        assert.ok(catalogLine, 'model request contains a role catalog');
        const matches = JSON.parse(catalogLine).roles.filter(role => role.names.includes('代码审查员'));
        assert.equal(matches.length, 1);
        args = { agent: matches[0].id, requestedDisplayName: '代码审查员', task: 'ROLE-CHILD-chinese' };
      }
      if (task === 'ROLE-PARENT-plugin-approved' || task === 'ROLE-PARENT-plugin-reapproved') {
        assert.ok(input.includes(`请让${pluginAlias}读取工作区验收文件`));
        assert.ok(input.includes(pluginReadFile));
        assert.ok(body.tools.some(tool => tool.function?.name === 'subagent_catalog'));
        const catalogLines = body.messages.map(text).join('\n').split(/\r?\n/u).filter(line => line.startsWith('{"roles":'));
        assert.ok(catalogLines.length, 'model request contains a role catalog');
        const matches = JSON.parse(catalogLines.at(-1)).roles.filter(role => role.names.includes(pluginAlias));
        assert.equal(matches.length, 1);
        pluginMappings.set(task, matches[0]);
        args = { agent: matches[0].id, requestedDisplayName: pluginAlias,
          task: `${task.replace('PARENT', 'CHILD')}\n读取 ${pluginReadFile}` };
      }
      send({ tool_calls: [{ index: 0, id: task, type: 'function', function: { name: toolName, arguments: JSON.stringify(args) } }] });
      send({}, 'tool_calls');
    } else if (task === 'ROLE-CHILD-personal-mcp') {
      assert.deepEqual(body.tools.map(tool => tool.function.name), ['notes__format_note']);
      if (!result) {
        send({ tool_calls: [{ index: 0, id: task, type: 'function', function: { name: 'notes__format_note', arguments: '{}' } }] });
        send({}, 'tool_calls');
      } else {
        assert.match(text(result), /fixture tool completed/u);
        send({ content: `${task}-DONE` }); send({}, 'stop');
      }
    } else if (task.startsWith('ROLE-CHILD-plugin-')) {
      assert.deepEqual(body.tools?.map(tool => tool.function.name).sort(), ['read_file']);
      if (!result) {
        assert.ok(!body.messages.some(message => text(message).includes(pluginReadValue)), 'file content was not supplied in the prompt');
        send({ tool_calls: [{ index: 0, id: task, type: 'function',
          function: { name: 'read_file', arguments: JSON.stringify({ path: pluginReadFile }) } }] });
        send({}, 'tool_calls');
      } else {
        assert.ok(text(result).includes(pluginReadValue), 'delegated read_file did not return the fixture file');
        assert.equal(pluginReads.has(task), false);
        pluginReads.set(task, text(result));
        send({ content: `${task}-DONE` }); send({}, 'stop');
      }
    } else {
      assert.ok(task.startsWith('ROLE-'));
      await heldChildren.get(task)?.promise;
      send({ content: `${task}-DONE` }); send({}, 'stop');
    }
    res.end('data: [DONE]\n\n');
  } catch (error) {
    serverFailure = error;
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

let app;
let page;
try {
  const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
    DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-personal-steppage.mjs') };
  for (const key of Object.keys(env)) if (/^(ELECTRON_RUN_AS_NODE|DESKTOP_DEV_URL|NODE_OPTIONS|NODE_PATH|STEP|PI_|AI_AGENT)/i.test(key)
    || /(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|COOKIE)$/i.test(key)
    || /^(?:HTTP|HTTPS|ALL|NO)_PROXY$/i.test(key)) delete env[key];
  const desktop = resolve(import.meta.dirname, '..');
  const executablePath = process.env.DESKTOP_VERIFY_EXE;
  const showNativeWindows = desktopAcceptanceMode({ ...process.env, DESKTOP_TEST_USER_DATA: profile }, hostname()) !== 'background';
  const launch = () => launchDesktopAcceptance(electron, {
    ...(executablePath ? { executablePath } : { cwd: process.argv[2] ? resolve(process.argv[2]) : desktop }),
    args: [...(executablePath ? [] : [desktop]), ...(!showNativeWindows ? ['--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion'] : [])],
    env, timeout: 60000,
  });
  const captureHidden = async (target, path, rect) => {
    const window = await app.browserWindow(target);
    try {
      const png = await window.evaluate(async (window, rect) => {
        if (window.isVisible() || window.isFocused()) throw new Error('Capture requires a hidden window');
        const image = await window.capturePage(rect, { stayHidden: true });
        if (image.isEmpty() || window.isVisible() || window.isFocused()) throw new Error('Hidden capture failed');
        return image.toPNG().toString('base64');
      }, rect);
      await writeFile(path, Buffer.from(png, 'base64'));
    } finally {
      await window.dispose();
    }
  };
  app = await launch();
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  page = await app.firstWindow();
  const mainWindowId = await app.evaluate(({ BrowserWindow }, show) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (show) {
      window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
    }
    return window.id;
  }, showNativeWindows);
  await page.waitForFunction(() => document.querySelector('.composer .composer-input') && !document.querySelector('.composer-wrap[aria-busy="true"]') && !document.querySelector('.composer .composer-input').disabled);
  const ids = await page.evaluate(async ({ workspace, baseUrl }) => {
    const model = (id, levels) => ({ id, name: id, reasoning: true, vision: false, contextWindow: 128000, maxTokens: 16384,
      thinkingLevels: levels, thinkingControl: { source: 'manual', levels, defaultLevel: levels[0], mapping: Object.fromEntries(levels.map(level => [level, level])) } });
    for (const [name, route, models] of [
      ['Parent fixture', '/parent', [model('same-id', ['high']), model('fast', ['low'])]],
      ['Review fixture', '/review', [model('near-id', ['medium']), model('same-id', ['medium', 'high'])]],
      ['Retiring fixture', '/retiring', [model('retiring', ['medium'])]],
    ]) await window.desktop.saveProvider({ id: '', name, baseUrl: baseUrl + route, api: 'openai-completions', enabled: true, keyless: false, models }, 'subagent-role-test');
    await window.desktop.beginSession(workspace);
    const providers = (await window.desktop.settings()).providers;
    return {
      parent: providers.find(p => p.name === 'Parent fixture').id,
      review: providers.find(p => p.name === 'Review fixture').id,
      retiring: providers.find(p => p.name === 'Retiring fixture').id,
    };
  }, { workspace, baseUrl: `http://127.0.0.1:${server.address().port}` });
  reviewProvider = ids.review;

  const draft = await page.evaluate(async provider => {
    const state = await window.desktop.snapshot();
    await window.desktop.command('set_model', { provider, modelId: 'same-id' }, state.runtimeId);
    await window.desktop.command('set_thinking_level', { level: 'high' }, state.runtimeId);
    return state.draftId;
  }, ids.parent);
  await page.evaluate(id => window.desktop.createDraftSession(id), draft);
  await waitForSessionFixtureTools(page);
  const before = await page.evaluate(() => window.desktop.snapshot());
  const initialRoles = await page.evaluate(() => window.desktop.subagentRoleSettings());
  assert.equal(initialRoles.available, true);
  assert.deepEqual(initialRoles.values, {});
  await page.evaluate(async ({ parent, review }) => {
    await Promise.all([
      window.desktop.saveSubagentRole('explore', { provider: parent, id: 'fast', effort: 'low' }),
      window.desktop.saveSubagentRole('review', { provider: review, id: 'same-id', effort: 'medium' }),
      window.desktop.saveSubagentRole('planner', { provider: review, id: 'near-id', effort: 'medium' }),
    ]);
  }, ids);

  async function waitForSnapshot(predicate, label) {
    return waitForSessionFixtureSnapshot(page, snapshot => {
      if (serverFailure) throw serverFailure;
      return predicate(snapshot);
    }, label);
  }

  async function run(name, background = false, userText = '', onRequest) {
    const request = `ROLE-PARENT-${name}`;
    await page.evaluate(message => window.desktop.command('prompt', { message }),
      userText ? `${request}\n${userText}` : request);
    const deadline = Date.now() + 45000;
    let state;
    while (Date.now() < deadline) {
      if (serverFailure) throw serverFailure;
      const snapshot = await page.evaluate(() => window.desktop.snapshot());
      for (const pending of snapshot.requests ?? []) {
        if (name === 'workflow' && pending.method === 'confirm' && pending.title?.startsWith('Approve workflow')) {
          await page.evaluate(request => window.desktop.command('extension_ui_response',
            { id: request.id, confirmed: true }, request.runtimeId), pending);
        } else if (onRequest) {
          await onRequest(pending);
        } else {
          throw new Error(`Unexpected fixture request: ${pending.method} ${pending.title}`);
        }
        await waitForSnapshot(next => !(next.requests ?? []).some(request => request.id === pending.id),
          `request ${pending.id} to clear`);
      }
      if (!snapshot.state?.isStreaming && snapshot.messages.some(message => message.role === 'assistant' && text(message) === `${request}-DONE`)) {
        state = snapshot;
        break;
      }
      await page.waitForTimeout(100);
    }
    assert.ok(state, `parent did not settle for ${request}`);
    if (serverFailure) throw serverFailure;
    assert.equal(state.runtimeId, before.runtimeId);
    assert.equal(state.state.sessionId, before.state.sessionId);
    assert.equal(state.state.model.provider, ids.parent);
    assert.equal(state.state.model.id, 'same-id');
    assert.equal(state.state.thinkingLevel, 'high');
    const result = state.messages.find(message => message.role === 'toolResult' && message.toolCallId === request);
    if (name === 'workflow') {
      assert.equal(result?.isError, false);
      assert.equal(result?.details?.status, 'completed');
      return;
    }
    if (background) {
      assert.match(result?.details?.agentId, /^lane_[0-9a-f]{8}$/);
      return result.details.agentId;
    }
    assert.ok(Array.isArray(result?.details?.results), `missing subagent record for ${request}`);
    return result.details.results;
  }

  const routed = await run('routed');
  assert.deepEqual(routed.map(row => [row.agent, row.status, row.desktopModel]), [
    ['explore', 'completed', { provider: ids.parent, id: 'fast', effort: 'low', source: 'role' }],
    ['review', 'completed', { provider: ids.review, id: 'same-id', effort: 'medium', source: 'role' }],
    ['planner', 'completed', { provider: ids.review, id: 'near-id', effort: 'medium', source: 'role' }],
    ['general', 'completed', { provider: ids.parent, id: 'same-id', effort: 'high', source: 'inherited' }],
  ]);
  const parent = task => ({ task, path: '/parent/chat/completions', model: 'same-id', effort: 'high' });
  const between = traffic.slice(1, -1).sort((a, b) => a.task.localeCompare(b.task));
  assert.deepEqual(between, [
    { task: 'ROLE-CHILD-explore', path: '/parent/chat/completions', model: 'fast', effort: 'low' },
    parent('ROLE-CHILD-general'),
    { task: 'ROLE-CHILD-planner', path: '/review/chat/completions', model: 'near-id', effort: 'medium' },
    { task: 'ROLE-CHILD-review', path: '/review/chat/completions', model: 'same-id', effort: 'medium' },
  ]);
  assert.deepEqual([traffic[0], traffic.at(-1)], Array(2).fill(parent('ROLE-PARENT-routed')));

  const workflowStart = traffic.length;
  await run('workflow');
  assert.deepEqual(traffic.slice(workflowStart), [
    parent('ROLE-PARENT-workflow'),
    { task: 'ROLE-CHILD-workflow', path: '/review/chat/completions', model: 'same-id', effort: 'high' },
    parent('ROLE-PARENT-workflow'),
  ]);

  if (process.env.DESKTOP_VERIFY_LEGACY_ROLE_MODELS !== '1') {
    delegations.set('ROLE-PARENT-placeholders', {
      agent: 'explore', task: 'ROLE-CHILD-placeholders', requestedDisplayName: '',
      list_roles: { query: '', offset: 0 }, tasks: [], chain: [],
    });
    const rows = await run('placeholders');
    assert.deepEqual(rows.map(row => [row.agent, row.status, row.desktopModel]), [
      ['explore', 'completed', { provider: ids.parent, id: 'fast', effort: 'low', source: 'role' }],
    ]);
    console.log('PASS: empty optional fields preserve a single explore dispatch and its model route.');
  }

  const settingsFile = join(runtimeData, 'desktop-subagent-models.json');
  for (const [name, id, effort] of [['missing', 'same-i', 'medium'], ['unsupported', 'same-id', 'low']]) {
    // Reproduce stale settings after a provider catalog change without allowing
    // the settings UI to save invalid values to begin with.
    await writeFile(settingsFile, JSON.stringify({ version: 1, roles: { review: { provider: ids.review, id, effort } } }));
    const start = traffic.length;
    const [row] = await run(name);
    assert.equal(row.status, 'failed');
    assert.equal(row.desktopModel, undefined);
    assert.match(row.errorMessage, /Configured model or thinking level unavailable/);
    assert.deepEqual(traffic.slice(start), Array(2).fill(parent(`ROLE-PARENT-${name}`)));
  }
  await page.evaluate(() => window.desktop.saveSubagentRole('review', null));
  const [reset] = await run('reset');
  assert.deepEqual(reset.desktopModel, { provider: ids.parent, id: 'same-id', effort: 'high', source: 'inherited' });
  console.log('PASS: all four built-in roles, exact provider routing, distinct efforts, fail-closed stale settings, reset, Workflow override, and unchanged parent.');

  // Older runtime baselines only ship the built-in model feature.
  if (!(await page.evaluate(() => window.desktop.subagentDefinitions())).available) {
    assert.equal(process.env.DESKTOP_VERIFY_LEGACY_ROLE_MODELS, '1', 'Personal roles are required for this verification');
  } else {
    const nameMappingAvailable = (await page.evaluate(() => window.desktop.subagentDefinitions())).nameMappingAvailable === true;
    if (process.env.DESKTOP_VERIFY_LEGACY_ROLE_MODELS !== '1') assert.equal(nameMappingAvailable, true);
    let personalId = 'custom:fixture-review';
    const readTools = ['find_files', 'list_directory', 'read_file', 'search_files'];
    const owner = { runtimeId: before.runtimeId, sessionId: before.state.sessionId };
    const catalog = () => page.evaluate(() => window.desktop.subagentDefinitions());
    const lanes = () => page.evaluate(({ runtimeId, sessionId }) => window.desktop.backgroundAgents(runtimeId, sessionId), owner);
    const reply = (laneId, prompt) => page.evaluate(request => window.desktop.replyBackgroundAgent(request),
      { ...owner, laneId, prompt, requestId: randomUUID() });
    const resize = (width, height) => app.evaluate(({ BrowserWindow }, { id, size }) =>
      BrowserWindow.fromId(id).setSize(...size), { id: mainWindowId, size: [width, height] });
    const openRoles = async () => {
      await resize(1160, 760);
      await page.locator('.sidebar-settings').click();
      await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '子代理', exact: true }).click();
      await page.getByRole('button', { name: '新建子代理' }).waitFor();
    };
    const closeRoles = async () => {
      await page.locator('.settings-dialog').getByRole('button', { name: '关闭', exact: true }).click();
      await page.locator('.settings-backdrop').waitFor({ state: 'detached' });
    };
    const rowFor = id => page.locator('.subagent-definition-row').filter({ has: page.locator(`[title="${id}"]`) });
    const back = page.getByRole('button', { name: '返回角色列表' });
    const narrowDetail = async () => {
      await resize(760, 640);
      // Electron's resize request can resolve before Chromium applies the container query.
      await back.waitFor({ state: 'visible' });
    };
    const chooseRole = async id => {
      if (await back.isVisible()) await back.click();
      await rowFor(id).click();
    };
    const newRole = page.getByRole('button', { name: '新建子代理' });
    const form = page.locator('.subagent-definition-form:visible');
    const edit = page.getByRole('button', { name: '编辑角色', exact: true });
    const waitForEditFocus = () => page.waitForFunction(() => Boolean(
      document.activeElement?.matches('.subagent-definition-edit'),
    ));
    const duplicate = page.getByRole('button', { name: '复制为个人角色' });
    const slug = form.getByRole('textbox', { name: '角色标识' });
    const displayName = form.getByRole('textbox', { name: '显示名称' });
    const prompt = form.getByRole('textbox', { name: '系统提示词' });
    const personalPolicy = (await catalog()).policyAvailable;
    const model = form.getByRole(personalPolicy ? 'button' : 'combobox', { name: '模型', exact: true });
    const pickReview = async trigger => {
      await trigger.click();
      const picker = page.locator('.routing-picker:visible');
      await picker.getByRole('searchbox').fill('same-id');
      await picker.locator('.model-picker-provider-group').filter({ hasText: 'Review fixture' })
        .getByRole('button', { name: /^same-id ·/u }).click();
    };
    const tools = form.getByRole('combobox', { name: '可用工具' });
    const save = async () => {
      await form.getByRole('button', { name: '保存角色' }).click();
      await form.waitFor({ state: 'hidden' });
      await waitForEditFocus();
    };
    const roleDialog = () => page.getByRole('dialog', { name: '选择重名角色 / Select a matching role' });
    async function chooseRoleRequest(request, id, source) {
      assert.equal(request.method, 'select');
      assert.equal(request.title, '选择重名角色 / Select a matching role');
      const dialog = roleDialog();
      await dialog.waitFor();
      const options = dialog.locator('.extension-select-options .option');
      assert.ok(await options.count() >= 2);
      const choice = options.filter({ hasText: `(${id})` }).filter({ hasText: source });
      assert.equal(await choice.count(), 1);
      await choice.click();
    }
    async function pendingRequest(method) {
      const snapshot = await waitForSnapshot(value => value.requests?.some(request => request.method === method),
        `${method} request`);
      return snapshot.requests.find(request => request.method === method);
    }
    async function stopPendingRole(stage, projectId) {
      const label = `stop-${stage}`;
      const parentTask = `ROLE-PARENT-${label}`;
      const childTask = `ROLE-CHILD-${label}`;
      const previousLanes = (await lanes()).lanes.map(lane => lane.id);
      delegations.set(parentTask, {
        agent: personalId, requestedDisplayName: '代码审查员', agentScope: 'user',
        confirmProjectAgents: false, task: childTask, run_in_background: true,
      });
      await page.evaluate(message => window.desktop.command('prompt', { message }), parentTask);
      let request = await pendingRequest('select');
      if (stage === 'confirm') {
        await chooseRoleRequest(request, projectId, '项目配置 / Project');
        request = await pendingRequest('confirm');
        assert.equal(request.title, 'Run project-local agents?');
      }
      const dialog = page.getByRole('dialog', { name: request.title });
      await dialog.waitFor();
      const lateAnswer = stage === 'select'
        ? { value: request.options.find(option => option.includes(`(${projectId})`) && option.includes('项目配置 / Project')) }
        : { confirmed: true };
      if (stage === 'select') assert.ok(lateAnswer.value);
      await dialog.getByRole('button', { name: '稍后处理', exact: true }).click();
      await page.getByRole('button', { name: '停止此轮', exact: true }).click();
      await waitForSnapshot(snapshot => snapshot.state?.isStreaming === false
        && !(snapshot.requests ?? []).some(item => item.id === request.id),
      `stopped request ${request.id} to clear`);
      await assert.rejects(page.evaluate(({ request, answer }) =>
        window.desktop.command('extension_ui_response', { id: request.id, ...answer }, request.runtimeId),
      { request, answer: lateAnswer }), /expired/u);
      assert.equal(childInputs.has(childTask), false);
      assert.deepEqual((await lanes()).lanes.map(lane => lane.id), previousLanes);
    }
    async function delegate(label, agent, onRequest) {
      const task = `ROLE-CHILD-${label}`;
      delegations.set(`ROLE-PARENT-${label}`, { agentScope: 'both', agent, task });
      const [row] = await run(label, false, '', onRequest);
      return { row, request: childInputs.get(task) };
    }
    async function assertUnavailable(label, outcome) {
      assert.equal(outcome.request, undefined);
      if (!nameMappingAvailable) {
        assert.equal(outcome.row.status, 'failed');
        return;
      }
      assert.equal(outcome.row, undefined);
      const result = (await page.evaluate(() => window.desktop.snapshot())).messages
        .find(message => message.role === 'toolResult' && message.toolCallId === `ROLE-PARENT-${label}`);
      assert.equal(result?.isError, true);
      assert.deepEqual(result?.details?.results, []);
      assert.match(text(result), /Unknown agent:/u);
    }
    async function waitForLane(id, task, status) {
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        if (serverFailure) throw serverFailure;
        const lane = (await lanes()).lanes.find(lane => lane.id === id);
        if (lane?.status === status && (status === 'running' || !lane.settling) && childInputs.has(task)) return;
        await page.waitForTimeout(100);
      }
      assert.fail(`Background lane did not reach ${status}: ${task}`);
    }
    const focusVisible = async control => {
      await control.focus();
      assert.equal(await control.evaluate(element => {
        const box = element.getBoundingClientRect();
        for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
          const overflow = getComputedStyle(parent);
          if (!/(auto|scroll|hidden|clip)/.test(`${overflow.overflowX} ${overflow.overflowY}`)) continue;
          const bounds = parent.getBoundingClientRect();
          if (box.left - 4 < bounds.left || box.right + 4 > bounds.right ||
              box.top - 4 < bounds.top || box.bottom + 4 > bounds.bottom) return false;
          if (parent instanceof HTMLDialogElement) break;
        }
        return element === document.activeElement;
      }), true, 'focused control has a full 4px gutter');
    };
    const screenshot = async (control, path) => {
      if (showNativeWindows) return control.screenshot({ path });
      await control.waitFor({ state: 'visible' });
      await control.evaluate(element => element.scrollIntoView({ block: 'nearest', behavior: 'instant' }));
      const clip = await control.boundingBox();
      assert.ok(clip?.width > 0 && clip?.height > 0, `Missing screenshot bounds for ${path}`);
      const x = Math.floor(clip.x), y = Math.floor(clip.y);
      return captureHidden(page, path, { x, y, width: Math.ceil(clip.x + clip.width) - x, height: Math.ceil(clip.y + clip.height) - y });
    };
    await mkdir('test-results', { recursive: true });
    await mkdir(join(runtimeData, 'agent/agents'), { recursive: true });
    await writeFile(join(runtimeData, 'agent/agents/local-fixture.md'),
      '---\nname: local-fixture\ndescription: Read-only local fixture\n---\nLOCAL-FIXTURE\n');

    await openRoles();
    await chooseRole('local-fixture');
    assert.equal(await edit.count(), 0);
    assert.equal(await page.getByRole('button', { name: '删除角色', exact: true }).count(), 0);
    await chooseRole('planner');
    const planner = page.locator('[data-definition-id="planner"]');
    await pickReview(planner.getByRole('button', { name: '规划 模型', exact: true }));
    await planner.getByRole('button', { name: '规划 思考强度' }).click();
    await planner.getByRole('slider').press('End');
    await planner.getByRole('slider').press('Escape');
    await planner.getByRole('button', { name: '保存 规划' }).click();
    await planner.getByRole('status').getByText('已保存').waitFor();
    assert.deepEqual((await page.evaluate(() => window.desktop.subagentRoleSettings())).values.planner,
      { provider: ids.review, id: 'same-id', effort: 'high' });
    await screenshot(page.locator('.subagent-definitions'), 'test-results/personal-subagent-catalog-wide-dark.png');
    await narrowDetail();
    await chooseRole('review');
    await back.click();
    assert.ok(await rowFor('review').evaluate(element =>
      new Promise(resolve => requestAnimationFrame(() => resolve(document.activeElement === element)))));
    await rowFor('review').click();
    await duplicate.click();
    if (nameMappingAvailable) {
      assert.equal(await displayName.inputValue(), '审查 副本');
      assert.match(await slug.inputValue(), /^agent-[a-f0-9]{12}$/u);
    } else assert.equal(await slug.inputValue(), 'review-copy');
    assert.equal(await tools.inputValue(), personalPolicy ? 'none' : 'read');
    await form.getByRole('button', { name: '取消', exact: true }).click();
    await newRole.click();
    if (nameMappingAvailable) {
      assert.ok(await displayName.evaluate(element => document.activeElement === element));
      await displayName.fill('代码审查员');
      assert.match(await slug.inputValue(), /^agent-[a-f0-9]{12}$/u);
      personalId = `custom:${await slug.inputValue()}`;
      await focusVisible(displayName);
    } else {
      assert.ok(await slug.evaluate(element => document.activeElement === element));
      await slug.fill('fixture-review');
    }
    await form.getByRole('textbox', { name: '职责' }).fill('Review fixture notes');
    await prompt.fill('PERSONAL-ROLE-SENTINEL-V1');
    await page.keyboard.press('Escape');
    await form.getByRole('button', { name: '继续编辑' }).click();
    assert.ok(await (nameMappingAvailable ? displayName : slug).evaluate(field => document.activeElement === field));
    assert.equal(await prompt.inputValue(), 'PERSONAL-ROLE-SENTINEL-V1');
    if (personalPolicy) await pickReview(model);
    else await model.selectOption(`${ids.review}/same-id`);
    await focusVisible(tools);
    await screenshot(form, 'test-results/personal-subagent-editor-narrow-dark.png');
    await save();
    assert.equal(await page.locator(`[data-definition-id="${personalId}"] select`).count(), 0);
    await duplicate.click();
    if (personalPolicy) assert.equal(await model.innerText(), '继承主会话');
    else assert.equal(await model.inputValue(), '');
    assert.equal(await prompt.inputValue(), 'PERSONAL-ROLE-SENTINEL-V1');
    const copyId = `custom:${await slug.inputValue()}`;
    if (nameMappingAvailable) {
      assert.equal(await displayName.inputValue(), '代码审查员 副本');
      assert.notEqual(copyId, personalId);
    }
    await save();
    assert.ok((await catalog()).roles.some(role => role.id === copyId && role.source === 'personal'));
    await closeRoles();

    if (personalPolicy) {
      const empty = await delegate('personal-empty', copyId);
      assert.deepEqual(empty.request.tools, []);
      const current = await catalog();
      const copied = current.roles.find(role => role.id === copyId);
      const tool = current.roleTools.find(item => item.name === 'notes__format_note');
      assert.equal(tool?.server, 'notes');
      const events = async () => (await readFile(roleEvents, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      const beforeCalls = await events();
      await page.evaluate(input => window.desktop.saveSubagentDefinition(input), { ...copied, tools: [tool.name],
        policy: { ...copied.policy, servers: { [tool.name]: tool.server }, inject: false, project: current.project } });
      const mcp = await delegate('personal-mcp', copyId, async request => {
        assert.equal(request.method, 'confirm');
        assert.match(`${request.title} ${request.message}`, /format_note/u);
        await page.evaluate(request => window.desktop.command('extension_ui_response',
          { id: request.id, confirmed: true }, request.runtimeId), request);
      });
      assert.equal(mcp.row.status, 'completed');
      const added = (await events()).slice(beforeCalls.length);
      assert.deepEqual(added.map(item => item.event), ['call', 'finished']);
      assert.ok(beforeCalls.some(item => item.event === 'initialize' && item.pid === added[0].pid));
      console.log('PASS: empty personal tools, exact MCP selection and reuse of an existing server.');
    }

    await mkdir(join(workspace, '.stepcode/agents'), { recursive: true });
    const shadowPath = join(workspace, '.stepcode/agents/shadow.md');
    const projectId = nameMappingAvailable ? '代码审查员' : personalId;
    await writeFile(shadowPath,
      `---\nname: ${projectId}\ndescription: Shadow\n---\nPROJECT-SHADOW-SENTINEL\n`);
    const v1 = await delegate('personal-v1', personalId, nameMappingAvailable
      ? request => chooseRoleRequest(request, personalId, '个人 / Personal') : undefined);
    assert.equal(v1.row.status, 'completed');
    assert.equal(v1.row.agentSource, 'personal');
    assert.equal(v1.row.desktopModel.provider, ids.review);
    assert.match(v1.request.system, /PERSONAL-ROLE-SENTINEL-V1/);
    assert.doesNotMatch(v1.request.system, /PROJECT-SHADOW-SENTINEL/);
    assert.deepEqual(v1.request.tools, readTools);
    if (nameMappingAvailable) {
      for (const approved of [false, true]) {
        const label = approved ? 'project-approved' : 'project-denied';
        const task = `ROLE-CHILD-${label}`;
        let selections = 0;
        let confirmations = 0;
        delegations.set(`ROLE-PARENT-${label}`, {
          agent: personalId, requestedDisplayName: '代码审查员',
          agentScope: 'user', confirmProjectAgents: false, task,
        });
        const rows = await run(label, false, '', async request => {
          if (request.method === 'select') {
            selections++;
            await chooseRoleRequest(request, projectId, '项目配置 / Project');
            return;
          }
          assert.equal(request.method, 'confirm');
          assert.equal(request.title, 'Run project-local agents?');
          assert.match(request.message, /repository-controlled/u);
          assert.equal(childInputs.has(task), false);
          confirmations++;
          const dialog = page.getByRole('dialog', { name: request.title });
          await dialog.getByRole('button', { name: approved ? '确认' : '取消', exact: true }).click();
        });
        assert.equal(selections, 1);
        assert.equal(confirmations, 1);
        const result = (await page.evaluate(() => window.desktop.snapshot())).messages
          .find(message => message.role === 'toolResult' && message.toolCallId === `ROLE-PARENT-${label}`);
        if (approved) {
          assert.equal(result.isError, false);
          assert.equal(rows[0].agentSource, 'project');
          assert.match(childInputs.get(task).system, /PROJECT-SHADOW-SENTINEL/u);
          assert.doesNotMatch(childInputs.get(task).system, /PERSONAL-ROLE-SENTINEL-V1/u);
        } else {
          assert.equal(result.isError, true);
          assert.deepEqual(rows, []);
          assert.equal(childInputs.has(task), false);
        }
      }
      await stopPendingRole('select', projectId);
      await stopPendingRole('confirm', projectId);
    }
    await unlink(shadowPath);
    if (nameMappingAvailable) {
      const [chinese] = await run('chinese', false, '请让代码审查员检查改动');
      assert.equal(chinese.agent, personalId);
      assert.equal(chinese.displayName, '代码审查员');
      assert.equal(chinese.status, 'completed');
      assert.match(childInputs.get('ROLE-CHILD-chinese').system, /PERSONAL-ROLE-SENTINEL-V1/);
      await resize(1160, 760);
      const row = page.locator(`.lane-row[data-lane-agent="${personalId}"]`).filter({ hasText: '代码审查员' }).last();
      await row.waitFor();
      const summaryButton = page.locator('.right-tool-rail').getByRole('button', { name: '摘要', exact: true });
      if (await summaryButton.getAttribute('aria-pressed') !== 'true') await summaryButton.click();
      const summaryRow = page.locator('#summary-board .sb-agent-row').filter({ hasText: '代码审查员' });
      await summaryRow.waitFor();
      await page.waitForFunction(() => {
        const board = document.querySelector('#summary-board');
        return board && getComputedStyle(board).opacity === '1'
          && board.getAnimations().every(animation => animation.playState !== 'running');
      });
      await mkdir('output/playwright', { recursive: true });
      const conversationPath = 'output/playwright/subagent-name-conversation.png';
      if (showNativeWindows) await page.screenshot({ path: conversationPath });
      else await captureHidden(page, conversationPath);
      await summaryRow.click();
      await page.locator('#subagent-panel .lane-type').getByText('代码审查员', { exact: true }).waitFor();
      await page.locator('#subagent-panel').getByRole('button', { name: '关闭面板' }).click();

      const miniOpened = app.waitForEvent('window');
      await page.getByRole('button', { name: 'MiniChat', exact: true }).click();
      const mini = await miniOpened;
      await mini.waitForFunction(() => window.desktop?.surface === 'mini' && document.querySelector('.composer .composer-input'));
      if (showNativeWindows) await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows().find(item => item.getTitle() === 'MiniChat');
        window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
      });
      await waitForSessionFixtureSnapshot(mini, snapshot => snapshot.state?.sessionId === before.state.sessionId
        && snapshot.messages.some(message => message.toolCallId === 'ROLE-PARENT-chinese'), 'MiniChat role history');
      const miniRow = mini.locator(`.lane-row[data-lane-agent="${personalId}"]`).filter({ hasText: '代码审查员' }).last();
      await miniRow.waitFor();
      assert.equal(await miniRow.locator('.lane-type').textContent(), '代码审查员');
      const miniPath = 'output/playwright/subagent-name-mini-chat.png';
      if (showNativeWindows) await mini.screenshot({ path: miniPath });
      else await captureHidden(mini, miniPath);
      await mini.getByRole('button', { name: '关闭小窗', exact: true }).click();

      await openRoles();
      await chooseRole(copyId);
      await edit.click();
      await displayName.fill('代码审查员');
      await form.getByText('名称与其他角色重复，调用时需要选择具体角色。').waitFor();
      await save();
      await closeRoles();
      const ambiguousTask = 'ROLE-CHILD-ambiguous';
      delegations.set('ROLE-PARENT-ambiguous', {
        agent: personalId, requestedDisplayName: '代码审查员', task: ambiguousTask,
      });
      const [ambiguous] = await run('ambiguous', false, '请让代码审查员检查改动',
        request => chooseRoleRequest(request, copyId, '个人 / Personal'));
      assert.equal(ambiguous.agent, copyId);
      assert.equal(ambiguous.displayName, '代码审查员');
      assert.equal(ambiguous.status, 'completed');
      assert.match(childInputs.get(ambiguousTask).system, /PERSONAL-ROLE-SENTINEL-V1/u);
      const chosen = await delegate('explicit-choice', personalId,
        request => chooseRoleRequest(request, personalId, '个人 / Personal'));
      assert.equal(chosen.row.agent, personalId);
      assert.equal(chosen.row.status, 'completed');

      const buttonTask = 'ROLE-CHILD-ambiguous-cancel-button';
      const beforeButtonCancel = (await lanes()).lanes.map(lane => lane.id);
      delegations.set('ROLE-PARENT-ambiguous-cancel-button', {
        agent: personalId, requestedDisplayName: '代码审查员', task: buttonTask, run_in_background: true,
      });
      await run('ambiguous-cancel-button', false, '', async request => {
        assert.equal(request.method, 'select');
        await roleDialog().getByRole('button', { name: '取消', exact: true }).click();
      });
      const buttonCancel = (await page.evaluate(() => window.desktop.snapshot())).messages
        .find(message => message.role === 'toolResult' && message.toolCallId === 'ROLE-PARENT-ambiguous-cancel-button');
      assert.equal(buttonCancel.isError, true);
      assert.equal(childInputs.has(buttonTask), false);
      assert.deepEqual((await lanes()).lanes.map(lane => lane.id), beforeButtonCancel);

      const extras = await page.evaluate(async () => {
        const roles = [];
        for (let index = 0; index < 8; index++) {
          roles.push(await window.desktop.saveSubagentDefinition({
            slug: `long-choice-${index}`, displayName: '代码审查员',
            description: `长职责${'检查'.repeat(100)}-${index}`,
            prompt: `LONG-CHOICE-${index}`, model: null, profile: 'read', revision: null,
          }));
        }
        return roles.map(({ slug, revision }) => ({ slug, revision }));
      });
      await resize(640, 540);
      const composer = page.locator('.composer .composer-input');
      await composer.focus();
      const cancelledTask = 'ROLE-CHILD-ambiguous-cancel';
      const beforeCancel = (await lanes()).lanes.map(lane => lane.id);
      delegations.set('ROLE-PARENT-ambiguous-cancel', {
        agent: personalId, requestedDisplayName: '代码审查员', task: cancelledTask, run_in_background: true,
      });
      await run('ambiguous-cancel', false, '请让代码审查员检查改动', async request => {
        assert.equal(request.method, 'select');
        const dialog = roleDialog();
        await dialog.waitFor();
        const options = dialog.locator('.extension-select-options .option');
        assert.equal(await options.count(), 10);
        const first = options.first();
        try {
          await page.waitForFunction(() => document.activeElement?.matches('.extension-select-options .option'),
            undefined, { timeout: 6000 });
        } catch (error) {
          console.error('Selection focus diagnostics:', await page.evaluate(() => ({
            focused: document.hasFocus(), activeTag: document.activeElement?.tagName,
            activeClass: document.activeElement?.className,
            dialogs: [...document.querySelectorAll('[role="dialog"]')].map(element => ({
              className: element.className, label: element.getAttribute('aria-label'),
            })),
          })));
          throw error;
        }
        assert.equal(await first.evaluate(element => document.activeElement === element), true);
        await page.keyboard.press('Shift+Tab');
        assert.equal(await dialog.getByRole('button', { name: '取消', exact: true })
          .evaluate(element => document.activeElement === element), true);
        await page.keyboard.press('Tab');
        assert.equal(await first.evaluate(element => document.activeElement === element), true);
        const scroll = dialog.locator('.extension-select-options');
        const metrics = await scroll.evaluate(element => ({
          clientHeight: element.clientHeight, scrollHeight: element.scrollHeight,
          clientWidth: element.clientWidth, scrollWidth: element.scrollWidth,
          optionOverflow: [...element.querySelectorAll('.option')].some(option => option.scrollWidth > option.clientWidth + 1),
        }));
        assert.ok(metrics.scrollHeight > metrics.clientHeight);
        assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1);
        assert.equal(metrics.optionOverflow, false);
        const last = options.filter({ hasText: '(custom:long-choice-7)' });
        await focusVisible(last);
        assert.ok(await scroll.evaluate(element => element.scrollTop) > 0);
        await dialog.getByRole('scrollbar', { name: '滚动选项' }).waitFor();
        const bounds = await dialog.evaluate(element => {
          const rect = element.getBoundingClientRect();
          return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
            width: window.innerWidth, height: window.innerHeight };
        });
        assert.ok(bounds.left >= 0 && bounds.top >= 0 && bounds.right <= bounds.width && bounds.bottom <= bounds.height);
        await screenshot(dialog, 'output/playwright/subagent-role-choice-narrow-dark.png');
        await page.evaluate(() => window.desktop.preferences({ theme: 'light' }));
        await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
        await focusVisible(last);
        await screenshot(dialog, 'output/playwright/subagent-role-choice-narrow-light.png');
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        await page.waitForFunction(() => document.activeElement?.matches('.composer .composer-input'));
      });
      const cancelled = (await page.evaluate(() => window.desktop.snapshot())).messages
        .find(message => message.role === 'toolResult' && message.toolCallId === 'ROLE-PARENT-ambiguous-cancel');
      assert.equal(cancelled.isError, true);
      assert.match(text(cancelled), /Canceled/u);
      assert.equal(childInputs.has(cancelledTask), false);
      assert.deepEqual((await lanes()).lanes.map(lane => lane.id), beforeCancel);
      await page.evaluate(async roles => {
        for (const role of roles) await window.desktop.removeSubagentDefinition(role);
      }, extras);
      await page.evaluate(() => window.desktop.preferences({ theme: 'dark' }));
      await openRoles();
      await chooseRole(copyId);
      await edit.click();
      await displayName.fill('代码审查员 副本');
      await save();
      await closeRoles();
    }
    const liveTask = 'ROLE-CHILD-personal-live';
    heldChildren.set(liveTask, Promise.withResolvers());
    delegations.set('ROLE-PARENT-personal-live', { agent: personalId, task: liveTask, run_in_background: true,
      ...(nameMappingAvailable ? { requestedDisplayName: '代码审查员' } : {}) });
    const laneId = await run('personal-live', true);
    await waitForLane(laneId, liveTask, 'running');
    let permissionTask = liveTask;
    let permissionLane = laneId;
    if (nameMappingAvailable) {
      await openRoles();
      await chooseRole(personalId);
      await edit.click();
      await displayName.fill('审查专家');
      await save();
      await closeRoles();
      assert.equal((await lanes()).lanes.find(lane => lane.id === laneId).steps[0].displayName, '代码审查员');
      heldChildren.get(liveTask).resolve();
      await waitForLane(laneId, liveTask, 'completed');
      const followTask = 'ROLE-CHILD-personal-follow-up';
      await reply(laneId, followTask);
      await waitForLane(laneId, followTask, 'completed');
      const continued = (await lanes()).lanes.find(lane => lane.id === laneId);
      assert.equal(continued.steps[0].agent, personalId);
      assert.equal(continued.steps[0].displayName, '代码审查员');
      assert.match(childInputs.get(followTask).history, /ROLE-CHILD-personal-live-DONE/u);
      await page.reload();
      await page.locator(`.lane-row[data-lane-agent="${personalId}"]`).filter({ hasText: '代码审查员' }).first().waitFor();

      permissionTask = 'ROLE-CHILD-personal-permission-live';
      heldChildren.set(permissionTask, Promise.withResolvers());
      delegations.set('ROLE-PARENT-personal-permission-live', {
        agent: personalId, requestedDisplayName: '审查专家', task: permissionTask, run_in_background: true,
      });
      permissionLane = await run('personal-permission-live', true);
      await waitForLane(permissionLane, permissionTask, 'running');
    }

    await page.evaluate(() => window.desktop.preferences({ theme: 'light' }));
    await openRoles();
    await chooseRole(personalId);
    await edit.click();
    await form.getByRole('button', { name: '取消', exact: true }).click();
    await waitForEditFocus();
    await edit.click();
    await prompt.fill('PERSONAL-ROLE-SENTINEL-V2');
    if (personalPolicy) {
      await model.click();
      await form.getByRole('button', { name: '继承主会话', exact: true }).click();
    } else await model.selectOption('');
    await tools.selectOption('edit');
    await chooseRole('planner');
    await chooseRole(personalId);
    assert.equal(await prompt.inputValue(), 'PERSONAL-ROLE-SENTINEL-V2');
    await narrowDetail();
    await focusVisible(prompt);
    await screenshot(page.locator('.settings-dialog'), 'test-results/personal-subagent-editor-narrow-light.png');
    await save();
    await closeRoles();
    const staleReply = 'ROLE-CHILD-personal-stale-reply';
    await assert.rejects(reply(permissionLane, staleReply), /Start a new delegation/);
    heldChildren.get(permissionTask).resolve();
    await waitForLane(permissionLane, permissionTask, 'completed');
    assert.equal(childInputs.has(staleReply), false);
    const v2 = await delegate('personal-v2', personalId);
    assert.equal(v2.row.status, 'completed');
    assert.match(v2.request.system, /PERSONAL-ROLE-SENTINEL-V2/);
    assert.equal(v2.row.desktopModel.provider, ids.parent);
    assert.deepEqual(v2.request.tools, [...readTools, 'edit_file', 'write_file', 'run_command'].sort());
    const current = (await catalog()).roles.find(role => role.id === personalId);
    const mutate = input => page.evaluate(input => window.desktop.saveSubagentDefinition(input), input);
    await assert.rejects(mutate({ ...current, revision: '0'.repeat(64) }), /subagent:conflict/);
    await assert.rejects(mutate({ ...current, profile: ['read'] }), /subagent:invalid/);
    await assert.rejects(mutate({ ...current, model: 'missing-provider/missing-model' }), /subagent:model-unavailable/);
    assert.equal((await catalog()).roles.find(role => role.id === personalId).revision, current.revision);
    const retiringModel = `${ids.retiring}/retiring`;
    const saved = await mutate({ ...current, model: retiringModel });
    assert.equal(saved.model, retiringModel);
    await page.evaluate(id => window.desktop.deleteProvider(id), ids.retiring);
    await waitForSnapshot(snapshot => snapshot.models?.length
      && !snapshot.models.some(model => model.provider === ids.retiring), 'the retired model to leave the active catalog');
    assert.equal((await catalog()).roles.find(role => role.id === personalId).model, retiringModel);
    const invalid = await delegate('personal-missing-model', personalId);
    assert.equal(invalid.row.status, 'failed');
    assert.match(invalid.row.errorMessage, /No fallback model was used/);
    assert.equal(invalid.request, undefined);
    await openRoles();
    await chooseRole(personalId);
    await page.getByRole('button', { name: '删除角色', exact: true }).click();
    const dialog = page.locator('.subagent-role-dialog');
    await dialog.getByRole('button', { name: '确认删除' }).click();
    await dialog.waitFor({ state: 'detached' });
    await closeRoles();
    const deleted = await delegate('personal-deleted', personalId);
    await assertUnavailable('personal-deleted', deleted);

    const pluginAuthorityAvailable = (await catalog()).pluginAuthorityAvailable === true;
    if (process.env.DESKTOP_VERIFY_LEGACY_ROLE_MODELS !== '1') {
      assert.equal(pluginAuthorityAvailable, true, 'Plugin role authorization is required for this verification');
    }
    if (pluginAuthorityAvailable && nameMappingAvailable) {
      const pluginId = 'subagent-e2e-fixture';
      const pluginRole = `plugin:${pluginId}:review`;
      const market = join(profile, 'fixture-market');
      const pkg = join(market, pluginId);
      await mkdir(join(market, '.step-plugin'), { recursive: true });
      await mkdir(join(pkg, 'roles'), { recursive: true });
      await writeFile(join(market, '.step-plugin/marketplace.json'), JSON.stringify({
        name: 'subagent-e2e-fixture', plugins: [{ name: pluginId, source: `./${pluginId}` }],
      }));
      await writeFile(join(pkg, 'step.plugin.json'), JSON.stringify({
        id: pluginId, name: 'Independent subagent fixture', version: '1.0.0', agents: ['roles'], skills: [], commands: [],
      }));
      await writeFile(join(pkg, 'roles/review.md'), [
        '---',
        'name: review',
        'description: Read the isolated fixture file',
        `display-name: ${JSON.stringify(pluginDisplayName)}`,
        `aliases: ${JSON.stringify([pluginAlias])}`,
        'tools: ["read_file"]',
        '---',
        'PLUGIN-ROLE-SENTINEL',
        '',
      ].join('\n'));
      const git = (...args) => execFileSync('git', ['-C', market, '-c', 'commit.gpgSign=false',
        '-c', `core.hooksPath=${join(profile, 'no-git-hooks')}`, ...args], { windowsHide: true, stdio: 'pipe' });
      git('init', '--template=', '--initial-branch=main');
      git('add', '.step-plugin', pluginId);
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'Independent role fixture');
      await page.evaluate(async ({ uri, name }) => {
        await window.desktop.capabilityMutate({ action: 'marketplace-add', source: uri });
        const available = (await window.desktop.capabilityCatalog()).available.find(item => item.name === name);
        if (!available?.package?.ref) throw new Error('Fixture package not discovered');
        await window.desktop.capabilityMutate({
          action: 'plugin-install', name, marketplace: available.marketplace, ref: available.package.ref,
        });
        if (!(await window.desktop.capabilityCatalog()).plugins.some(item => item.id === name)) throw new Error('Fixture not installed');
      }, { uri: pathToFileURL(market).href, name: pluginId });
      const installedRole = (await catalog()).roles.find(role => role.id === pluginRole);
      assert.deepEqual({
        id: installedRole?.id, source: installedRole?.source, pluginId: installedRole?.pluginId,
        displayName: installedRole?.displayName, displayNameSource: installedRole?.displayNameSource,
        aliases: installedRole?.aliases, aliasesSource: installedRole?.aliasesSource, tools: installedRole?.tools,
      }, {
        id: pluginRole, source: 'plugin', pluginId, displayName: pluginDisplayName, displayNameSource: 'author',
        aliases: [pluginAlias], aliasesSource: 'author', tools: ['read_file'],
      });
      assert.match(installedRole.prompt, /PLUGIN-ROLE-SENTINEL/u);

      const fixtureParents = fixtureRuntimeChildren(await app.evaluate(() => process.pid));
      assert.equal(fixtureParents.length, 1, 'the fixture has one parent session runtime');
      const parentPid = fixtureParents[0];
      const beforeApproval = new Map();
      const captureChildren = task => beforeApproval.set(task, new Set(fixtureRuntimeChildren(parentPid)));
      const parentReads = async () => (await readFile(pluginReadTrace, 'utf8')).split(/\r?\n/u).filter(Boolean).map(line => JSON.parse(line));
      let approvals = 0;
      const approve = (task, accepted) => async request => {
        assert.equal(request.method, 'confirm');
        assert.equal(request.title, 'Allow plugin role in this session?');
        assert.ok(request.message.includes(`Role: ${pluginRole}`));
        assert.ok(request.message.includes(`Project: ${await realpath(workspace)}`));
        assert.match(request.message, /Read files in this project: read_file/u);
        assert.match(request.message, /Normal session restrictions and per-tool approvals still apply/u);
        assert.equal(childInputs.has(task), false, 'authorization precedes a child model request');
        const previous = beforeApproval.get(task);
        assert.ok(previous);
        assert.deepEqual(fixtureRuntimeChildren(parentPid).filter(pid => !previous.has(pid)), [],
          'authorization precedes child process startup');
        assert.ok(!(await parentReads()).some(entry => entry.callId === task), 'authorization precedes tool execution');
        approvals++;
        const dialog = page.getByRole('dialog', { name: request.title });
        await dialog.getByRole('button', { name: accepted ? '确认' : '取消', exact: true }).click();
      };
      const assertPluginRead = async (label, row) => {
        const task = `ROLE-CHILD-${label}`;
        assert.equal(row?.agent, pluginRole);
        assert.equal(row?.agentSource, 'plugin');
        assert.equal(row?.displayName, pluginDisplayName);
        assert.equal(row?.status, 'completed');
        const request = childInputs.get(task);
        assert.match(request?.system, /PLUGIN-ROLE-SENTINEL/u);
        assert.deepEqual(request?.tools, ['read_file']);
        assert.ok(pluginReads.get(task)?.includes(pluginReadValue), 'the child received the actual file contents');
        const observed = (await parentReads()).filter(entry => entry.callId === task);
        assert.equal(observed.length, 1, 'the parent session observed exactly one real read_file result');
        assert.equal(observed[0].child, false);
        assert.equal(observed[0].sessionId, owner.sessionId);
        assert.equal(observed[0].pid, parentPid);
        assert.equal(await realpath(observed[0].path), await realpath(join(workspace, pluginReadFile)));
        assert.equal(observed[0].isError, false);
        assert.ok(observed[0].output.includes(pluginReadValue));
      };

      const lanesBeforeDeny = (await lanes()).lanes.map(lane => lane.id);
      captureChildren('ROLE-CHILD-plugin-denied');
      const denied = await delegate('plugin-denied', pluginRole, approve('ROLE-CHILD-plugin-denied', false));
      assert.equal(approvals, 1);
      assert.equal(denied.row, undefined);
      assert.equal(denied.request, undefined);
      const deniedResult = (await page.evaluate(() => window.desktop.snapshot())).messages
        .find(message => message.role === 'toolResult' && message.toolCallId === 'ROLE-PARENT-plugin-denied');
      assert.equal(deniedResult?.isError, true);
      assert.match(text(deniedResult), /Plugin role not approved/u);
      assert.deepEqual((await lanes()).lanes.map(lane => lane.id), lanesBeforeDeny);
      assert.deepEqual(await parentReads(), []);

      const pluginPrompt = `请让${pluginAlias}读取工作区验收文件 ${pluginReadFile}`;
      captureChildren('ROLE-CHILD-plugin-approved');
      const [approved] = await run('plugin-approved', false, pluginPrompt, approve('ROLE-CHILD-plugin-approved', true));
      assert.equal(approvals, 2);
      await assertPluginRead('plugin-approved', approved);
      const reused = await delegate('plugin-reused', pluginRole);
      assert.equal(approvals, 2, 'the same current-session grant is reused');
      await assertPluginRead('plugin-reused', reused.row);

      await openRoles();
      await chooseRole(pluginRole);
      const pluginDetail = page.locator(`[data-definition-id="${pluginRole}"]`);
      await pluginDetail.getByText(pluginAlias, { exact: true }).waitFor();
      await pluginDetail.getByRole('button', { name: '撤销本会话授权', exact: true }).click();
      const revokeDialog = page.getByRole('dialog', { name: '撤销本会话授权？' });
      await revokeDialog.getByText(pluginRole, { exact: true }).waitFor();
      await revokeDialog.getByRole('button', { name: '确认撤销', exact: true }).click();
      await revokeDialog.waitFor({ state: 'detached' });
      await page.locator('.subagent-definition-header [role="status"]')
        .getByText('当前会话中此角色的授权已撤销。', { exact: true }).waitFor();
      await closeRoles();

      captureChildren('ROLE-CHILD-plugin-reapproved');
      const [reapproved] = await run('plugin-reapproved', false, pluginPrompt, approve('ROLE-CHILD-plugin-reapproved', true));
      assert.equal(approvals, 3, 'revocation requires a fresh approval');
      await assertPluginRead('plugin-reapproved', reapproved);
      for (const task of ['ROLE-PARENT-plugin-approved', 'ROLE-PARENT-plugin-reapproved']) {
        const mapping = pluginMappings.get(task);
        assert.equal(mapping?.id, pluginRole);
        assert.equal(mapping?.source, 'plugin');
        assert.equal(mapping?.displayName, pluginDisplayName);
        assert.ok(mapping?.names.includes(pluginAlias));
      }
      console.log('PASS: independent plugin catalog and Chinese alias mapping, explicit denial and approval, parent-hosted read_file, grant reuse, and revocation.');
    } else {
      assert.equal(process.env.DESKTOP_VERIFY_LEGACY_ROLE_MODELS, '1', 'Plugin role name mapping and authorization are required');
      console.log('SKIP: plugin role authorization is unavailable in the explicitly selected legacy runtime.');
    }
    const builtinReview = await delegate('builtin-review-unchanged', 'review');
    assert.equal(builtinReview.row.agentSource, 'builtin');
    assert.equal(builtinReview.row.status, 'completed');
    assert.doesNotMatch(builtinReview.request.system, /PLUGIN-ROLE-SENTINEL/);
    if (nameMappingAvailable) {
      const sessionId = before.state.sessionId;
      const requestsBeforeRestart = traffic.length;
      await closeDesktopFixtureAndWait(app);
      app = undefined;
      page = undefined;
      app = await launch();
      assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
      page = await app.firstWindow();
      if (showNativeWindows) await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0];
        window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
      });
      await page.waitForFunction(() => window.desktop?.snapshot && document.querySelector('.composer .composer-input'),
        undefined, { timeout: 60000 });
      await waitForSnapshot(snapshot => ['ready', 'connected'].includes(snapshot.status)
        && snapshot.sessions?.some(session => session.id === sessionId), 'saved session after application restart');
      await page.evaluate(id => window.desktop.switchSession(id), sessionId);
      const restored = await waitForSnapshot(snapshot => snapshot.state?.sessionId === sessionId
        && snapshot.messages.some(message => message.role === 'toolResult'
          && message.toolCallId === 'ROLE-PARENT-ambiguous'), 'historical name after application restart');
      assert.ok(restored.runtimeId);
      const historical = restored.messages.find(message => message.role === 'toolResult'
        && message.toolCallId === 'ROLE-PARENT-ambiguous').details.results[0];
      assert.equal(historical.agent, copyId);
      assert.equal(historical.displayName, '代码审查员');
      assert.equal((await catalog()).roles.find(role => role.id === copyId)?.displayName, '代码审查员 副本');
      assert.equal(traffic.length, requestsBeforeRestart, 'restoring history does not request the model');
    }
    console.log(`PASS: personal role settings and dispatch${nameMappingAvailable ? ', Chinese mapping, collision selection, historical names and background continuation' : ''}, stale background reply blocked, active child preserved, and built-in review unchanged.`);
  }
} catch (error) {
  console.error(JSON.stringify(traffic));
  throw serverFailure ?? error;
} finally {
  for (const entry of heldChildren.values()) entry.resolve();
  if (page) await page.evaluate(async () => {
    const snapshot = await window.desktop.snapshot();
    for (const request of snapshot.requests ?? []) await window.desktop.command('extension_ui_response', { id: request.id, cancelled: true }, request.runtimeId);
    if (snapshot.state?.isStreaming) await window.desktop.command('abort', {}, snapshot.runtimeId);
  }).catch(() => {});
  server.closeAllConnections();
  try { if (app) await closeDesktopFixtureAndWait(app); }
  finally { await new Promise(resolve => server.close(resolve)); }
}
