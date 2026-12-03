import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { mkdtemp } from './test-profile.mjs';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const executablePath = process.env.DESKTOP_VERIFY_EXE && resolve(process.env.DESKTOP_VERIFY_EXE);
const output = resolve(process.env.DESKTOP_VERIFY_OUTPUT ?? join(desktop, 'test-results/hooks-electron'));
const scratch = resolve(process.env.DESKTOP_TEST_SCRATCH ?? join(dirname(output), 'hooks-scratch'));
await mkdir(output, { recursive: true });
await mkdir(scratch, { recursive: true });
const profile = await realpath(await mkdtemp(join(scratch, 'profile-')));
const runtimeProfile = join(profile, 'step-runtime');
const primary = { id: 'hooks-primary', name: 'Primary hooks conversation', cwd: join(profile, 'primary-project') };
const unrelated = { id: 'hooks-unrelated', name: 'Unrelated hooks conversation', cwd: join(profile, 'unrelated-project') };
const market = join(profile, 'hooks-marketplace');
const pluginId = 'dfsc-progress-board';
const pluginName = 'Progress Board';
const userRule = 'local-completion-reminder';
const projectRule = 'project-completion-candidate';
const promptCanary = 'DFSC_HOOKS_PRIVATE_PROMPT_4C34';
const outputCanary = 'DFSC_HOOKS_PRIVATE_OUTPUT_42A2';
const resultCanary = 'DFSC_HOOKS_PRIVATE_ANSWER_342C';
const apiCanary = 'DFSC_HOOKS_PRIVATE_API_44FA';

await mkdir(join(runtimeProfile, 'sessions'), { recursive: true });
await mkdir(join(runtimeProfile, 'plugins'));
await writeFile(join(runtimeProfile, 'plugins', '.stepcode-preinstalled'), '["steppage"]');
await writeFile(join(runtimeProfile, 'config.toml'), [
  'defaultProvider = "fixture"', 'defaultModel = "fixture"', 'permissionPreset = "ask"',
  '[telemetry]', 'enabled = false', '[mcp_servers.steppage__steppage]', 'enabled = false', '',
].join('\n'));
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  language: 'en', theme: 'light', autoCheckUpdates: false, autoGenerateSessionTitles: false,
  workspace: primary.cwd, workspaces: [primary.cwd, unrelated.cwd],
  approvalNotifications: false, completionNotifications: false, completionSound: false,
}));
for (const fixture of [primary, unrelated]) {
  await mkdir(fixture.cwd, { recursive: true });
  const timestamp = new Date().toISOString();
  const initialMessage = 'Isolated Hooks acceptance conversation.';
  await writeFile(join(runtimeProfile, 'sessions', `${fixture.id}.jsonl`), [
    { type: 'session', version: 3, id: fixture.id, cwd: fixture.cwd, timestamp },
    { type: 'message', id: `${fixture.id}-user`, parentId: null, timestamp,
      message: { role: 'user', timestamp: Date.now(), content: initialMessage } },
    { type: 'message', id: `${fixture.id}-assistant`, parentId: `${fixture.id}-user`, timestamp,
      message: { role: 'assistant', timestamp: Date.now(), content: [{ type: 'text', text: initialMessage }],
        stopReason: 'stop', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } } } },
    { type: 'session_info', id: `${fixture.id}-name`, parentId: `${fixture.id}-assistant`, timestamp, name: fixture.name },
  ].map(value => JSON.stringify(value)).join('\n') + '\n');
}
await mkdir(join(primary.cwd, '.dfsc'));
await writeFile(join(primary.cwd, '.dfsc', 'hooks.json'), JSON.stringify({
  schemaVersion: 1, hooksApiVersion: 1,
  rules: [{ id: projectRule, on: 'task.completed', match: {}, action: { id: 'local.notify', params: { preset: 'task-finished' } } }],
}));
await cp(resolve(desktop, '../examples/plugins/hooks-starter'), market, { recursive: true });
const git = (...args) => execFileSync('git', ['-C', market, '-c', 'commit.gpgSign=false',
  '-c', `core.hooksPath=${join(profile, 'empty-git-hooks')}`, ...args], { windowsHide: true, stdio: 'pipe' });
git('init', '--template=', '--initial-branch=main');
git('add', '--all');
git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'Isolated Hooks fixture');

const requests = [];
const modelErrors = [];
const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({
  id: 'hooks-fixture', object: 'chat.completion.chunk', model: 'fixture', created: 1,
  choices: [{ index: 0, delta, finish_reason }],
})}\n\n`;
const server = createServer(async (request, response) => {
  try {
    if (request.method === 'GET' && request.url === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'fixture' }] }));
      return;
    }
    assert.equal(request.url, '/v1/chat/completions');
    let raw = '';
    for await (const part of request) {
      raw += part;
      assert.ok(raw.length < 8 * 1024 * 1024);
    }
    const payload = JSON.parse(raw);
    const index = payload.messages.findLastIndex(message => message.role === 'user' && /HOOKS-(?:MAIN|REVOKED|OTHER)/.test(JSON.stringify(message.content)));
    const scenario = index < 0 ? undefined : /HOOKS-(MAIN|REVOKED|OTHER)/.exec(JSON.stringify(payload.messages[index].content))[1];
    const alreadyCalled = index >= 0 && payload.messages.slice(index + 1).some(message => message.role === 'tool');
    requests.push({ scenario: scenario ?? 'auxiliary', alreadyCalled });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    if (scenario && scenario !== 'OTHER' && !alreadyCalled) {
      const offering = payload.tools.find(tool => tool.function.name === 'run_command');
      assert.ok(offering, 'The staged runtime must offer its native command tool');
      const marker = `release-${scenario.toLowerCase()}`;
      const command = `printf '${outputCanary}\\n'; for ((attempt = 0; attempt < 450; attempt++)); do if [ -f ${marker} ]; then exit 0; fi; sleep 0.1; done; exit 9`;
      response.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `tool-${scenario}`, type: 'function', function: {
        name: offering.function.name, arguments: JSON.stringify({ command, cwd: primary.cwd }),
      } }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
      return;
    }
    const text = scenario ? `${scenario} completed. ${resultCanary}` : 'Fixture auxiliary response.';
    response.end(chunk({ role: 'assistant', content: text }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  } catch (error) {
    modelErrors.push(error.message);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
await writeFile(join(runtimeProfile, 'models.json'), JSON.stringify({ providers: { fixture: {
  baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: apiCanary,
  models: [{ id: 'fixture', name: 'Local Hooks fixture', input: ['text'], contextWindow: 32768, maxTokens: 1024 }],
} } }));

const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
  DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-personal-steppage.mjs') };
for (const key of Object.keys(env)) if (/^(ELECTRON_RUN_AS_NODE|DESKTOP_DEV_URL|NODE_OPTIONS|STEP|PI_|AI_AGENT)/i.test(key)
  || /(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|COOKIE)$/i.test(key)) delete env[key];

let app, page;
let failed = false;
let phase = 'launch';
const checks = [];
const errors = [];
const mark = value => { phase = value; console.log(`Hooks Electron acceptance: ${phase}`); };
const ipc = (method, ...args) => page.evaluate(({ method, args }) => window.desktop[method](...args), { method, args });
const testId = id => page.getByTestId(id);
const button = name => page.getByRole('button', { name, exact: true });
const chat = () => page.locator('.composer > .composer-input');
const submit = async text => { await chat().fill(text); await chat().press('Escape'); await chat().press('Enter'); };
const installed = async () => (await ipc('capabilityCatalog')).plugins.find(plugin => plugin.id === pluginId);
const notices = () => app.evaluate(() => globalThis.hooksAcceptanceNotices);
const waitFor = async (read, accepts, title, timeoutMs = 12000) => {
  const deadline = Date.now() + timeoutMs;
  do {
    assert.deepEqual(modelErrors, []);
    const value = await read();
    if (accepts(value)) return value;
    await delay(55);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${title}`);
};
const navigate = async fixture => {
  await page.locator(`[data-reorder-kind="session"][data-reorder-id="${fixture.id}"] > button`).first().click();
  const snapshot = await waitForSessionFixtureSnapshot(page,
    value => value.status === 'connected' && value.state?.sessionId === fixture.id, `the ${fixture.id} runtime`);
  await waitForSessionFixtureTools(page, snapshot.runtimeId);
  return snapshot;
};
const waitForCompletion = (fixture, scenario) => waitForSessionFixtureSnapshot(page, value => value.state?.sessionId === fixture.id
  && !value.state?.isStreaming && value.messages.some(message => message.role === 'assistant'
    && JSON.stringify(message.content).includes(`${scenario} completed.`)), `the ${scenario} model turn to complete`);
const assertPublic = value => {
  const serialized = JSON.stringify(value);
  for (const canary of [promptCanary, outputCanary, resultCanary, apiCanary, primary.id, unrelated.id, 'run_command', 'release-main', 'release-revoked']) {
    assert.ok(!serialized.includes(canary), `Public Hook payload disclosed fixture value ${canary}`);
  }
  for (const path of [primary.cwd, unrelated.cwd, runtimeProfile]) {
    assert.ok(!serialized.includes(JSON.stringify(path).slice(1, -1)), 'Public Hook payload disclosed a filesystem path');
  }
  assert.doesNotMatch(serialized, /"(?:partialResult|toolCallId|toolInput|cwd|runtimeId|sessionId|arguments|prompt|stdout|transcriptPath|apiKey)"/);
};

try {
  app = await electron.launch({
    ...(executablePath ? { executablePath } : {}), env, timeout: 60000, cwd: desktop,
    args: [...(executablePath ? [] : [desktop]), '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion'],
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(25000);
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow, Notification }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive(); window.setSize(1440, 950);
    // Observe requests at the OS boundary and leave the real Hook and notification routing in place.
    globalThis.hooksAcceptanceNotices = [];
    BrowserWindow.prototype.isFocused = () => false;
    Notification.isSupported = () => true;
    Notification.prototype.show = function () { globalThis.hooksAcceptanceNotices.push({ title: this.title, body: this.body }); };
    Notification.prototype.close = function () {};
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  const original = await navigate(primary);
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  await page.evaluate(outputCanary => {
    window.hooksAcceptanceObserved = { nativeCanary: false, completions: [] };
    window.desktop.onEvent(event => {
      if (event.type === 'tool_execution_update' && JSON.stringify(event.partialResult)?.includes(outputCanary)) {
        window.hooksAcceptanceObserved.nativeCanary = true;
      }
      if (event.type === 'desktop_task_completed') window.hooksAcceptanceObserved.completions.push(event.sessionId);
    });
  }, outputCanary);
  const observed = () => page.evaluate(() => window.hooksAcceptanceObserved);
  const settings = () => ipc('hookSettings');
  const openSettings = async () => { await page.locator('.sidebar-settings').click(); await button('Hooks').click(); };
  const closeSettings = async () => {
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
  };
  const getProject = async name => {
    const projects = (await settings()).projects;
    const project = projects.find(project => project.label === name);
    assert.ok(project, `Missing ${name} from Hooks Settings`);
    return project;
  };

  mark('real project trust, explicit import and local rule authorization');
  const project = await getProject('primary-project');
  assert.equal(project.trusted, false);
  const otherProject = await getProject('unrelated-project');
  assert.equal((await settings()).rules.length, 0, 'A checked-in project file does not register enabled rules');
  await submit('/trust');
  const trust = page.getByRole('dialog', { name: 'Trust this project?', exact: true });
  await trust.getByRole('button', { name: 'Trust project and save', exact: true }).click();
  await waitFor(() => getProject('primary-project'), value => value.trusted, 'native project trust');
  assert.equal((await ipc('snapshot')).runtimeId, original.runtimeId, 'Project trust does not replace the active worker');
  assert.equal((await settings()).rules.length, 0, 'Project trust does not approve checked-in hooks');
  await openSettings();
  await testId('hooks-import-project').selectOption(project.ref);
  await testId('hooks-import-preview').click();
  await testId('hooks-import-approve').click();
  const findRule = async id => (await settings()).rules.find(item => item.rule.id === id);
  await waitFor(() => findRule(projectRule), value => value?.source === 'project' && !value.enabled, 'imported project rule to stay disabled');
  await testId('hooks-new-rule').click();
  await testId('hooks-rule-project').selectOption(project.ref);
  await testId('hooks-rule-name').fill(userRule);
  assert.equal(await testId('hooks-rule-event').inputValue(), 'task.completed');
  assert.equal(await testId('hooks-rule-action').inputValue(), 'local.notify');
  await testId('hooks-save-rule').click();
  await waitFor(() => findRule(userRule), value => value?.source === 'user' && !value.enabled, 'saved user rule without an implicit grant');
  const ruleRow = page.locator(`[data-hook-rule="${userRule}"]`);
  await ruleRow.getByTestId('hooks-grant').click();
  await waitFor(() => findRule(userRule), value => value?.enabled, 'the scoped local reminder grant');
  await closeSettings();
  assert.deepEqual(await notices(), []);
  checks.push(phase);

  mark('market install remains inert before separate project consent');
  const marketplace = button('Plugin marketplace');
  await marketplace.click();
  await page.getByRole('tab', { name: 'Marketplaces', exact: true }).click();
  await button('Add marketplace').click();
  await page.getByLabel('Marketplace source', { exact: true }).fill(pathToFileURL(market).href);
  await button('Add').click();
  await waitFor(() => ipc('capabilityCatalog'), value => value.available.some(plugin => plugin.name === pluginId), 'local market discovery');
  await page.getByRole('tab', { name: 'Discover', exact: true }).click();
  await page.getByRole('article').filter({ hasText: pluginName }).getByRole('button', { name: 'Install', exact: true }).click();
  await page.getByRole('dialog', { name: `Install ${pluginName}?`, exact: true }).getByRole('button', { name: 'Install plugin', exact: true }).click();
  const plugin = await waitFor(installed, value => value?.package?.provenance === 'recorded', 'verified installed plugin receipt');
  assert.equal(plugin.package.hooksAvailable, true, 'The installed receipt must expose the verified Hook declaration');
  const pluginSettings = () => ipc('hookPluginSettings', plugin.package.ref);
  const progress = () => ipc('hookProgress', plugin.package.ref, 'progress', project.ref);
  const openPluginHooks = async (alreadyInstalling = false) => {
    const panel = page.getByRole('tab', { name: 'Hooks', exact: true });
    const installedTab = page.getByRole('tab', { name: /Installed/ });
    const catalogBack = button('All plugins');
    if (!alreadyInstalling) {
      await marketplace.click();
      await installedTab.or(catalogBack).first().waitFor();
      if (!await panel.isVisible()) {
        if (await catalogBack.isVisible()) await catalogBack.click();
        await installedTab.click();
        await button(`Configure ${pluginName}`).click();
      }
    }
    await panel.click();
    await testId('plugin-hooks-project').selectOption(project.ref);
  };
  // Installation flows into the installed detail asynchronously after the receipt is written.
  await openPluginHooks(true);
  const disabled = await pluginSettings();
  assert.ok(disabled.rules.some(rule => rule.projectRef === project.ref));
  assert.ok(disabled.rules.every(rule => !rule.enabled));
  assert.deepEqual(disabled.history, []);
  await testId('plugin-hooks-grant').click();
  await waitFor(pluginSettings, value => value.rules.some(rule => rule.projectRef === project.ref && rule.enabled), 'the separate scoped plugin grant');
  assert.deepEqual((await progress()).rows, []);
  await button('Back to conversation').click();
  assert.deepEqual(requests, [], 'Trust, settings and marketplace operations never issue a model request');
  checks.push(phase);

  mark('real live tool progress, independent second runtime and sanitized plugin card');
  const beginCommand = async scenario => {
    await submit(`HOOKS-${scenario} ${promptCanary}`);
    await button('Approve this call').click();
  };
  await beginCommand('MAIN');
  await waitFor(observed, event => event.nativeCanary, 'the native tool progress payload with its synthetic output canary');
  const runningProgress = await waitFor(progress, result => result.rows.some(row => row.phase === 'updated' && row.category === 'command'), 'a public observed tool update');
  assert.deepEqual(await notices(), [], 'A tool progress frame does not complete a task');
  assert.equal((await ipc('snapshot')).runtimes.find(value => value.sessionId === primary.id).status, 'running');
  assertPublic(runningProgress);
  assert.ok(runningProgress.rows.every(row => row.phase !== 'ended'), 'The held command cannot publish an ended row');

  const second = await navigate(unrelated);
  assert.notEqual(second.runtimeId, original.runtimeId);
  await submit(`HOOKS-OTHER ${promptCanary}`);
  await waitForCompletion(unrelated, 'OTHER');
  await waitFor(observed, value => value.completions.includes(unrelated.id), 'an independent host completion');
  assert.deepEqual(await notices(), [], 'A completed task in an unrelated project cannot notify this rule');
  assert.deepEqual(await progress(), runningProgress, 'The unrelated worker cannot contribute rows for the granted project');
  assert.equal((await ipc('snapshot')).runtimes.find(value => value.sessionId === primary.id).status, 'running');
  const ungranted = (await pluginSettings()).rules.filter(rule => rule.projectRef === otherProject.ref);
  assert.ok(ungranted.every(rule => !rule.enabled));

  await openPluginHooks();
  await button(`Open ${pluginName}`).click();
  await testId('plugin-hooks-progress-tab').click();
  await testId('plugin-hooks-progress-project').selectOption(project.ref);
  await testId('plugin-hooks-events').getByText('Updated', { exact: true }).waitFor();
  assertPublic(await testId('plugin-hooks-events').innerText());
  const pluginWorkspace = page.locator(`[data-plugin-workspace="${pluginId}"]`);
  await pluginWorkspace.getByRole('button', { name: 'Close panel', exact: true }).click();
  checks.push(phase);

  mark('host completion requests one local reminder and records its result');
  await writeFile(join(primary.cwd, 'release-main'), 'release\n');
  await navigate(primary);
  await waitForCompletion(primary, 'MAIN');
  await waitFor(notices, value => value.length === 1, 'one native notification request');
  const finishedProgress = await waitFor(progress, value => value.rows.some(row => row.phase === 'ended'), 'a real public tool end');
  assertPublic(finishedProgress);
  for (const row of finishedProgress.rows) {
    assert.deepEqual(Object.keys(row).sort(), [
      'at', 'category', ...(row.phase === 'ended' ? ['outcome'] : []), 'phase', 'runRef', 'sessionRef', 'toolRef',
    ]);
  }
  assertPublic(await notices());
  const receipt = await waitFor(settings, value => value.history.some(run => run.ruleId === userRule && run.status === 'requested'), 'the local reminder receipt');
  assert.equal(receipt.history.filter(run => run.ruleId === userRule && run.event === 'task.completed').length, 1);
  assert.equal(receipt.history.filter(run => run.ruleId === projectRule).length, 0);
  assertPublic(receipt.history);
  await openSettings();
  await testId('hooks-runs').getByText('System notification requested', { exact: true }).waitFor();
  await closeSettings();
  checks.push(phase);

  mark('revocation removes access during live work and blocks subsequent actions');
  await beginCommand('REVOKED');
  await waitFor(progress, value => value.rows.some(row => row.phase === 'updated'
    && !finishedProgress.rows.some(previous => previous.toolRef === row.toolRef)), 'new live progress before revocation');
  await openPluginHooks();
  await testId('plugin-hooks-revoke').click();
  await waitFor(pluginSettings, value => value.rules.every(rule => !rule.enabled), 'plugin grant revocation');
  assert.deepEqual((await progress()).rows, []);
  await button('Back to conversation').click();
  await openSettings();
  await ruleRow.getByTestId('hooks-revoke').click();
  await waitFor(() => findRule(userRule), value => value?.enabled === false, 'notification grant revocation');
  await closeSettings();
  await writeFile(join(primary.cwd, 'release-revoked'), 'release\n');
  await waitForCompletion(primary, 'REVOKED');
  const final = await waitFor(observed, value => value.completions.filter(id => id === primary.id).length === 2,
    'the revoked task to complete normally');
  assert.deepEqual(final.completions, [unrelated.id, primary.id, primary.id]);
  assert.deepEqual((await progress()).rows, []);
  assert.equal((await notices()).length, 1);
  assert.equal((await settings()).history.filter(run => run.ruleId === userRule).length, 1);
  assert.deepEqual(errors, []);
  assert.deepEqual(modelErrors, []);
  checks.push(phase);
  await writeFile(join(output, 'result.json'), JSON.stringify({ checks, nativeNotificationRequests: 1, modelRequests: requests, platform: process.platform }, null, 2));
  console.log(`Hooks Electron acceptance passed (${checks.length} checks).`);
} catch (error) {
  failed = true;
  await page?.screenshot({ path: join(output, 'failure.png'), timeout: 1500 }).catch(() => {});
  await writeFile(join(output, 'failure.json'), JSON.stringify({ phase, checks, requests, modelErrors, errors, error: String(error) }, null, 2));
  throw error;
} finally {
  server.closeAllConnections();
  try {
    if (app) await closeDesktopFixtureAndWait(app).catch(error => {
      if (!failed) throw error;
      console.error(`Hooks fixture shutdown: ${error.message}`);
    });
  } finally {
    await new Promise(done => server.close(done));
  }
}
