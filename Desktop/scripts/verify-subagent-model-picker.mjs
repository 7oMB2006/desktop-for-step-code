import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { installRuntimeFixturePreload } from './runtime-transport-fixture.mjs';
import { waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { mkdtemp } from './test-profile.mjs';

const profile = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-subagent-picker-')));
const workspace = join(profile, 'workspace');
const data = join(profile, 'step-runtime');
const official = 'step/shared-model';
const personal = 'custom:picker-review';
const planKey = 'isolated-picker-plan';
const customKey = 'isolated-picker-custom';
await mkdir(workspace);
await mkdir(join(data, 'agent'), { recursive: true });
await mkdir(join(data, 'plugins'));
await writeFile(join(data, 'plugins/.stepcode-preinstalled'), '["steppage"]');
await writeFile(join(data, 'agent/settings.json'), JSON.stringify({ defaultProjectTrust: 'never' }));
await writeFile(join(data, 'auth.json'), JSON.stringify({
  step: { type: 'oauth', access: planKey, refresh: 'step-static-credential', expires: Number.MAX_SAFE_INTEGER, profile: 'step_plan', uid: '42' },
}));
await writeFile(join(data, 'config.toml'),
  'permissionPreset = "approve-for-me"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  language: 'en', workspaces: [workspace], autoCheckUpdates: false, autoGenerateSessionTitles: false,
  network: { mode: 'manual', proxyUrl: 'http://127.0.0.1:1' },
}));

const content = message => typeof message.content === 'string' ? message.content
  : message.content?.map(block => block.text ?? '').join('') ?? '';
const requests = [];
let discovery = 0;
let failure;
const server = createServer(async (req, res) => {
  try {
    const plan = req.url.startsWith('/step_plan/');
    assert.equal(req.headers.authorization, `Bearer ${plan ? planKey : customKey}`);
    if (req.method === 'GET') {
      assert.equal(req.url, '/step_plan/v1/models');
      discovery++;
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ data: [{ id: 'shared-model', name: 'Step picker fixture',
        enable_reason: true, reasoning_effort_support_list: ['medium', 'high'] }] }));
    }
    assert.ok(['/step_plan/v1/chat/completions', '/fixture/chat/completions'].includes(req.url), req.url);
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    const index = body.messages.findLastIndex(message => message.role === 'user' && /^PICKER-(PARENT|CHILD)-/.test(content(message)));
    assert.ok(index >= 0);
    const task = content(body.messages[index]);
    const result = body.messages.slice(index + 1).some(message => message.role === 'tool' && message.tool_call_id === task);
    requests.push({ task, path: req.url, model: body.model, effort: body.reasoning_effort ?? null });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
      id: `picker-${requests.length}`, object: 'chat.completion.chunk', created: 1, model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`);
    send({ role: 'assistant', content: '' });
    if (task.startsWith('PICKER-PARENT-') && !result) {
      const stage = task.slice('PICKER-PARENT-'.length);
      const roles = stage === 'shared' ? ['review', personal, 'general'] : [stage === 'inherit' ? 'general' : 'review'];
      const args = { tasks: roles.map(agent => ({ agent, task: `PICKER-CHILD-${stage}-${agent}` })) };
      send({ tool_calls: [{ index: 0, id: task, type: 'function', function: { name: 'subagent', arguments: JSON.stringify(args) } }] });
      send({}, 'tool_calls');
    } else { send({ content: `${task}-DONE` }); send({}, 'stop'); }
    res.end('data: [DONE]\n\n');
  } catch (error) { failure = error; if (!res.headersSent) res.writeHead(500); res.end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;
const preload = join(profile, 'subagent-picker-transport.cjs');
await writeFile(preload, `
const base = ${JSON.stringify(base)};
process.env.STEP_PROVIDER_API_URL = base + '/step_plan';
process.env.STEPCODE_STEP_PLAN_API_URL = base + '/step_plan';
const native = globalThis.fetch;
const loopbackOnly = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin !== base) throw new Error('Subagent fixture transport is loopback only');
  return native(input, init);
};
Object.defineProperty(globalThis, 'fetch', { configurable: true, get: () => loopbackOnly, set: () => {} });
process.env.NODE_OPTIONS = '--require=' + JSON.stringify(__filename);
`);

const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
  DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-steppage.mjs') };
for (const key of Object.keys(env)) {
  if (/^(ELECTRON_|DESKTOP_(?:DEV_URL|TEST_STARTUP_WINDOW)|NODE_OPTIONS|NODE_PATH|STEP|PI_|AI_AGENT)/i.test(key)
    || /(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|COOKIE)$/i.test(key)
    || /^(?:HTTP|HTTPS|ALL|NO)_PROXY$/i.test(key)) delete env[key];
}
let app;
try {
  const desktop = resolve(import.meta.dirname, '..');
  app = await electron.launch({ ...(process.env.DESKTOP_VERIFY_EXE ? { executablePath: process.env.DESKTOP_VERIFY_EXE }
    : { args: [desktop], cwd: process.argv[2] ? resolve(process.argv[2]) : desktop }), env, timeout: 60000 });
  await app.evaluate(({ app, BrowserWindow }, expected) => {
    if (app.getPath('userData') !== expected || BrowserWindow.getAllWindows().some(window => window.isVisible() || window.isFocused()))
      throw new Error('Subagent acceptance requires an isolated, hidden app');
    globalThis.subagentPickerWindowEvents = [];
    const observe = window => { for (const event of ['show', 'focus']) window.on(event, () => globalThis.subagentPickerWindowEvents.push(event)); };
    BrowserWindow.getAllWindows().forEach(observe);
    app.on('browser-window-created', (_event, window) => observe(window));
  }, profile);
  await app.evaluate(installRuntimeFixturePreload, { preload });
  const page = await app.firstWindow();
  await page.waitForFunction(() => document.querySelector('.sidebar-settings') && window.desktop);
  const provider = await page.evaluate(async ({ base, customKey, workspace }) => {
    const model = { id: 'shared-model', name: 'Parent fixture', reasoning: true, vision: false, contextWindow: 32768, maxTokens: 2048 };
    await window.desktop.saveProvider({ id: '', name: 'Picker fixture', baseUrl: `${base}/fixture`,
      api: 'openai-completions', enabled: true, keyless: false, models: [
        { ...model, thinkingLevels: ['high'], thinkingControl: { source: 'manual', levels: ['high'], defaultLevel: 'high', mapping: { high: 'high' } } },
        { ...model, id: 'service-default', name: 'Service default fixture' },
      ] }, customKey);
    await window.desktop.beginSession(workspace);
    return (await window.desktop.settings()).providers.find(model => model.name === 'Picker fixture').id;
  }, { base, customKey, workspace });
  const ready = snapshot => snapshot.models.some(model => `${model.provider}/${model.id}` === official && model.thinkingLevelMap?.high === 'high');
  const draft = await waitForSessionFixtureSnapshot(page, snapshot => snapshot.draftId && ready(snapshot), 'the draft Step catalog');
  await page.evaluate(async ({ provider, runtimeId, draftId }) => {
    await window.desktop.command('set_model', { provider, modelId: 'shared-model' }, runtimeId);
    await window.desktop.command('set_thinking_level', { level: 'high' }, runtimeId);
    await window.desktop.createDraftSession(draftId);
  }, { provider, runtimeId: draft.runtimeId, draftId: draft.draftId });
  await waitForSessionFixtureTools(page);
  await waitForSessionFixtureSnapshot(page, snapshot => !snapshot.draftId && ready(snapshot), 'the live Step catalog');

  const openSettings = async () => {
    await page.locator('.sidebar-settings').click();
    await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Subagents', exact: true }).click();
    await page.locator('[data-role-id="review"]').click();
  };
  const closeSettings = async () => {
    await page.locator('.settings-dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await page.locator('.settings-backdrop').waitFor({ state: 'detached' });
  };
  const review = page.locator('[data-definition-id="review"]');
  const model = review.getByRole('button', { name: 'Review Model', exact: true });
  const effort = review.getByRole('button', { name: 'Review Thinking effort', exact: true });
  const openPicker = async trigger => {
    await trigger.click();
    const picker = page.locator('.routing-picker:visible');
    await picker.getByRole('searchbox').waitFor();
    return picker;
  };
  const catalog = async trigger => {
    const picker = await openPicker(trigger);
    const rows = await picker.locator('.model-picker-provider-group .model-picker-row')
      .evaluateAll(items => items.map(item => JSON.parse(item.getAttribute('data-model-key')).join('/')).sort());
    await picker.getByRole('button', { name: 'Close model list' }).click();
    return rows;
  };
  const rowFor = (picker, providerId, modelId) =>
    picker.locator(`.model-picker-row[data-model-key=${JSON.stringify(JSON.stringify([providerId, modelId]))}]`);
  const choose = async (trigger, providerId, modelId) => {
    const picker = await openPicker(trigger);
    await rowFor(picker, providerId, modelId).getByRole('button').first().click();
  };
  const saveReview = async () => {
    await review.getByRole('button', { name: 'Save Review' }).click();
    await review.getByRole('status').getByText('Saved', { exact: true }).waitFor();
  };
  await openSettings();
  await choose(model, 'step', 'shared-model');
  await effort.click();
  const slider = page.getByRole('slider', { name: 'Thinking level' });
  assert.equal(await slider.getAttribute('aria-valuemax'), '2');
  await slider.press('Home');
  assert.equal(await slider.getAttribute('aria-valuetext'), 'Model default');
  await slider.press('ArrowUp');
  assert.equal(await slider.getAttribute('aria-valuetext'), 'medium');
  await slider.press('End');
  assert.equal(await slider.getAttribute('aria-valuetext'), 'high');
  await page.keyboard.press('Escape');
  await saveReview();
  const builtinOptions = await catalog(model);
  assert.equal(builtinOptions.filter(value => value.includes('shared-model')).length, 2);
  await page.getByRole('button', { name: 'New subagent', exact: true }).click();
  const editor = page.getByRole('form', { name: 'Create role' });
  const personalPolicy = await page.evaluate(() => window.desktop.subagentDefinitions().then(state => state.policyAvailable));
  const personalModel = editor.getByRole(personalPolicy ? 'button' : 'combobox', { name: 'Model', exact: true });
  const personalOptions = personalPolicy ? await catalog(personalModel)
    : await personalModel.locator('option').evaluateAll(options => options.map(option => option.value).filter(Boolean).sort());
  assert.deepEqual(personalOptions, builtinOptions);
  await editor.getByRole('textbox', { name: 'Display name' }).fill('Picker review');
  await editor.getByRole('textbox', { name: 'Description' }).fill('Inspect a fixture.');
  await editor.getByRole('textbox', { name: 'System prompt' }).fill('Reply to the fixture.');
  if (personalPolicy) {
    await choose(personalModel, provider, 'service-default');
    await choose(personalModel, 'step', 'shared-model');
  } else {
    await personalModel.selectOption(`${provider}/service-default`);
    await personalModel.selectOption(official);
  }
  await editor.getByRole('button', { name: 'Save role' }).click();
  await editor.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(id => window.desktop.subagentDefinitions().then(state => state.roles.find(role => role.id === id)?.model), personal), official);
  await closeSettings();

  const run = async stage => {
    const task = `PICKER-PARENT-${stage}`;
    await page.evaluate(message => window.desktop.command('prompt', { message }), task);
    const settled = await waitForSessionFixtureSnapshot(page, snapshot => {
      if (failure) throw failure;
      assert.equal(snapshot.requests?.length ?? 0, 0, 'the fixture must not request native interaction');
      return !snapshot.state?.isStreaming && snapshot.messages.some(message => message.content?.some?.(block => block.text === `${task}-DONE`));
    }, `the ${stage} parent response`, 45000);
    return settled.messages.find(message => message.toolCallId === task && message.role === 'toolResult').details.results;
  };
  const shared = await run('shared');
  assert.deepEqual(shared.map(row => [row.status, row.desktopModel?.provider, row.desktopModel?.source]),
    [['completed', 'step', 'role'], ['completed', 'step', 'definition'], ['completed', provider, 'inherited']]);
  assert.equal(shared[0].desktopModel.effort, 'high');
  assert.ok(requests.some(request => request.task === `PICKER-CHILD-shared-${personal}` && request.path === '/step_plan/v1/chat/completions'));

  await openSettings();
  const selected = await openPicker(model);
  assert.equal(await rowFor(selected, 'step', 'shared-model').getByRole('button').first().getAttribute('aria-pressed'), 'true');
  await selected.getByRole('button', { name: 'Close model list' }).click();
  assert.equal(await effort.getAttribute('aria-description'), 'high');
  await choose(model, provider, 'shared-model');
  assert.equal(await effort.getAttribute('aria-description'), 'high', 'switching providers preserves a still-valid explicit effort');
  await choose(model, provider, 'service-default');
  assert.equal(await effort.isDisabled(), true);
  assert.equal(await effort.getAttribute('aria-description'), 'Service default');
  await saveReview();
  const saved = await page.evaluate(() => window.desktop.subagentRoleSettings());
  assert.deepEqual(saved.values.review, { provider, id: 'service-default' });
  await assert.rejects(page.evaluate(provider => window.desktop.saveSubagentRole('review', { provider, id: 'service-default', effort: 'high' }), provider),
    /Unavailable subagent model or thinking level/);
  await closeSettings();
  const [implicit] = await run('implicit');
  assert.equal(implicit.status, 'completed');
  assert.deepEqual(requests.find(request => request.task === 'PICKER-CHILD-implicit-review'),
    { task: 'PICKER-CHILD-implicit-review', model: 'service-default', path: '/fixture/chat/completions', effort: null });

  await writeFile(join(data, 'desktop-subagent-models.json'), JSON.stringify({ version: 1, roles: { review: { provider, id: 'service-defaul' } } }));
  await openSettings();
  await model.waitFor();
  assert.equal(await model.getAttribute('aria-description'), `${provider}/service-defaul (Unavailable)`);
  await closeSettings();
  const [stale] = await run('stale');
  assert.equal(stale.status, 'failed');
  assert.match(stale.errorMessage, /No fallback model was used/);
  assert.ok(!requests.some(request => request.task === 'PICKER-CHILD-stale-review'));
  await page.evaluate(() => window.desktop.saveSubagentRole('review', null));
  await page.evaluate(() => window.desktop.command('set_model', { provider: 'step', modelId: 'shared-model' }));
  const [inherited] = await run('inherit');
  assert.equal(inherited.desktopModel.provider, 'step');
  assert.equal(inherited.desktopModel.source, 'inherited');
  assert.ok(requests.some(request => request.task === 'PICKER-CHILD-inherit-general' && request.path === '/step_plan/v1/chat/completions'));
  assert.ok(discovery > 0);
  assert.deepEqual(await app.evaluate(({ BrowserWindow }) => ({
    events: globalThis.subagentPickerWindowEvents,
    visible: BrowserWindow.getAllWindows().some(window => window.isVisible() || window.isFocused()),
  })), { events: [], visible: false });
  if (process.env.DESKTOP_VERIFY_PICKER_EVIDENCE) {
    const output = resolve(process.env.DESKTOP_VERIFY_PICKER_EVIDENCE);
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, JSON.stringify({ discovery, requests, visibleOrFocused: false }, null, 2));
  }
  console.log('PASS: hidden Electron; shared draft/live Step catalog, both pickers, exact cross-provider and Plan inheritance, implicit effort, and fail-closed stale model.');
} finally {
  try { if (app) await closeDesktopFixtureAndWait(app); }
  finally { server.closeAllConnections(); await new Promise(done => server.close(done)); }
}
