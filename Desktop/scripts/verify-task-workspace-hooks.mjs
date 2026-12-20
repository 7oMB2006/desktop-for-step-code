import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron as electron } from 'playwright';
import { hookFixtureWasm } from '../tests/fixtures/hook-runner-wasm.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { submitColdSessionFixture, waitForNewSessionButton, waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';

const desktop = resolve(fileURLToPath(new URL('../', import.meta.url)));
const exe = process.env.DESKTOP_VERIFY_EXE && resolve(process.env.DESKTOP_VERIFY_EXE);
const mode = exe ? 'packaged' : 'source';
const output = resolve(process.env.DESKTOP_VERIFY_OUTPUT ?? join(desktop, `test-results/task-workspace-hooks-${mode}`));
const scratch = resolve(process.env.DESKTOP_TEST_SCRATCH ?? join(dirname(output), 'task-workspace-hooks-scratch'));
await mkdir(output, { recursive: true });
await mkdir(scratch, { recursive: true });
const profile = await realpath(await mkdtemp(join(scratch, 'profile-')));
const project = join(profile, 'Hook task fixture project');
const market = join(profile, 'market');
const runtime = join(profile, 'step-runtime');
const pluginId = 'dfsc-fixture-task-hooks';
const blocked = 'protected.txt', amendFrom = 'original-target.txt', amendTo = 'final-target.txt';
const control = 'task-control.txt', pending = 'awaiting-approval.txt', witness = 'recipe-witness.txt';
const afterRemoval = 'removed-project.txt';
const fileText = 'Harmless fixture write.\n';
const rootOnly = 'Not copied to an isolated worktree.\n';
const gitEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(?:PATH|PATHEXT|SystemRoot|SYSTEMDRIVE|WINDIR|COMSPEC|TMP|TEMP|TMPDIR)$/iu.test(key))),
  HOME: profile, USERPROFILE: profile, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(profile, 'gitconfig'),
  GIT_CONFIG_COUNT: '0', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' };
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'commit.gpgSign=false', '-c', 'core.fsmonitor=false',
  '-c', `core.hooksPath=${join(profile, 'no-git-hooks')}`, ...args], {
  env: gitEnv, encoding: 'utf8', windowsHide: true, timeout: 15000,
}).trimEnd();
const commit = (cwd, message) => {
  git(cwd, 'add', '--all');
  git(cwd, '-c', 'user.name=Task Hook Fixture', '-c', 'user.email=task-hook@example.invalid', 'commit', '--quiet', '-m', message);
  return git(cwd, 'rev-parse', 'HEAD');
};
const json = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');
const read = (cwd, file) => readFile(join(cwd, file), 'utf8');
const absent = (cwd, file) => assert.rejects(lstat(join(cwd, file)), { code: 'ENOENT' });
const pathToken = path => `"projectPath":"${path}"`;
const panelAction = { id: 'publish', kind: 'panel.publish', fields: ['result'] };
const publish = result => ({ id: panelAction.id, params: { result } });
const recipeAction = { id: 'recipe', kind: 'command.runRecipe', fields: [] };
const guardId = 'guard-writes', openedId = 'observe-opened', controlId = 'observe-task-write';
const progressAction = { id: 'task-progress', kind: 'status-card', view: 'progress' };
const progressRule = { id: 'write-progress', on: 'tool.progress', match: { category: 'write', phase: 'ended' },
  action: { id: `plugin:${pluginId}/${progressAction.id}`, params: {} } };
const handlers = [
  [guardId, { on: 'tool.beforeExecute', match: { category: 'write' }, fields: ['tool.projectPath'], amend: ['tool.projectPath'] },
    hookFixtureWasm({ decision: { kind: 'continue' } }, { cases: [
      { tokens: [pathToken(blocked)], response: { decision: { kind: 'block' } } },
      { tokens: [pathToken(amendFrom)], response: { decision: { kind: 'amend', changes: { path: amendTo } } } },
      { tokens: [pathToken(pending)], response: { decision: { kind: 'require-confirmation' } } },
    ] })],
  [openedId, { on: 'session.opened', actions: [panelAction] }, hookFixtureWasm({ actions: [publish('session-opened')] })],
  [controlId, { on: 'tool.finished', match: { category: 'write' }, fields: ['tool.projectPath'], actions: [panelAction, recipeAction] },
    hookFixtureWasm({}, { cases: [{ tokens: [pathToken(control), '"outcome":"returned"'],
      response: { actions: [publish('task-write-finished'), { id: recipeAction.id, params: {} }] } }] })],
];
const scenarios = new Map([
  ['root-protected', blocked], ['task-protected', blocked], ['task-control', control],
  ['task-amend', amendFrom], ['reopened-protected', blocked], ['task-pending-revocation', pending],
  ['task-after-removal', afterRemoval],
]);
const prompt = name => `TASK-HOOK-FIXTURE:${name}`;
const answer = name => `Fixture completed ${name}.`;
const messageText = message => (typeof message.content === 'string' ? message.content
  : (message.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n'));
const requests = [], errors = [], pageErrors = [], checks = [];
let app, page, server, phase = 'creating disposable fixtures';
let projectRef, pluginRef, runtimeIdentity, repositoryCommit, packageCommit;
const stage = label => { phase = label; console.log(`Task workspace Hooks: ${label}`); };
const ipc = (method, ...args) => page.evaluate(({ method, args }) => window.desktop[method](...args), { method, args });
const settings = () => ipc('hookRuntimeSettings');
const panel = () => ipc('hookRuntimePanel', pluginRef, projectRef);
const panelRows = async id => (await panel()).filter(row => row.handlerId === id);
const progress = async () => (await ipc('hookProgress', pluginRef, 'progress', projectRef)).rows;
const native = input => app.evaluate((_electron, input) => {
  globalThis.taskHookFixture.picker.push(...(input?.picker ?? []));
  globalThis.taskHookFixture.confirm.push(...(input?.confirm ?? []));
  return globalThis.taskHookFixture;
}, input);
const history = rows => rows.filter(row => row.projectRef === projectRef);
const historyCount = async (id, status, actionId) => history((await settings()).history)
  .filter(row => row.handlerId === id && row.status === status && row.actionId === actionId).length;
async function until(read, satisfied, label) {
  const deadline = Date.now() + 20000;
  do {
    assert.deepEqual(errors, []);
    const value = await read();
    if (satisfied(value)) return value;
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${label}`);
}
async function launch() {
  const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
    DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-personal-steppage.mjs') };
  for (const key of Object.keys(env)) if (/^(?:ELECTRON_RUN_AS_NODE|DESKTOP_DEV_URL|NODE_OPTIONS|STEP|PI_|AI_AGENT)/iu.test(key)
    || /(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|COOKIE)$/iu.test(key)) delete env[key];
  app = await electron.launch({ ...(exe && { executablePath: exe }), cwd: desktop, env, timeout: 60000,
    args: [...(exe ? [] : [desktop]), '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
      '--disable-features=CalculateNativeWinOcclusion'] });
  page = await app.firstWindow();
  page.on('pageerror', error => pageErrors.push(error.message));
  const actual = await app.evaluate(({ app }) =>
    ({ profile: app.getPath('userData'), version: app.getVersion(), packaged: app.isPackaged, resources: process.resourcesPath }));
  assert.equal(await realpath(actual.profile), profile);
  assert.equal(actual.packaged, Boolean(exe));
  const manifestBytes = await readFile(join(exe ? actual.resources : desktop, 'runtime/manifest.json'));
  const manifest = JSON.parse(manifestBytes);
  assert.ok(manifest.patches.includes('desktop-hooks-bridge'), 'the tested runtime must contain the real Hooks patch');
  runtimeIdentity = { appVersion: actual.version, runtimeCommit: manifest.commit,
    manifestSha256: createHash('sha256').update(manifestBytes).digest('hex') };
  await app.evaluate(({ BrowserWindow, dialog }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setSize(1280, 900); window.showInactive(); window.setOpacity(0); window.setIgnoreMouseEvents(true);
    const state = globalThis.taskHookFixture = { picker: [], confirm: [], unexpected: [] };
    // Mock only actual native picker and grant-dialog button choices.
    dialog.showOpenDialog = async (...args) => {
      const path = state.picker.shift();
      if (!path) state.unexpected.push(args.at(-1).title);
      return { canceled: !path, filePaths: path ? [path] : [] };
    };
    dialog.showMessageBox = async (...args) => {
      const choice = state.confirm.shift(), options = args.at(-1);
      if (choice !== true || options.buttons?.length !== 2) state.unexpected.push(options.title ?? options.message);
      const cancel = options.cancelId ?? 0;
      return { response: choice === true ? 1 - cancel : cancel, checkboxChecked: false };
    };
  });
  await waitForNewSessionButton(page);
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  assert.equal((await settings()).supported, true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
}
async function startTurn(name, cold = false) {
  assert.ok(scenarios.has(name));
  const input = page.locator('.composer > .composer-input');
  const send = () => page.getByRole('button', { name: 'Send', exact: true }).click();
  await input.fill(prompt(name));
  if (cold) await submitColdSessionFixture(page, send);
  else { await waitForSessionFixtureTools(page); await send(); }
}
async function finishTurn(name) {
  const result = await waitForSessionFixtureSnapshot(page, value => value.state?.sessionId
    && !value.state.isStreaming && value.messages.some(message => message.role === 'assistant'
      && messageText(message).includes(answer(name))), name);
  assert.deepEqual(requests.filter(row => row.name === name).map(row => row.stage), ['initial', 'result']);
  assert.deepEqual(errors, []);
  return result;
}
async function turn(name, cold = false) {
  await startTurn(name, cold);
  return finishTurn(name);
}

try {
  const packageRoot = join(market, 'plugins', pluginId);
  await Promise.all([project, join(packageRoot, 'hooks'), join(market, '.step-plugin'),
    join(runtime, 'agent'), join(runtime, 'plugins')].map(path => mkdir(path, { recursive: true })));
  await writeFile(gitEnv.GIT_CONFIG_GLOBAL, '');
  for (const directory of [project, market]) git(directory, 'init', '--template=', '--initial-branch=main');
  await writeFile(join(project, 'baseline.txt'), 'Committed fixture baseline.\n');
  repositoryCommit = commit(project, 'Isolated worktree fixture baseline');
  // In the original checkout both names are directories; only a real task path
  // check can project the source filename and permit the amended target file.
  for (const path of [amendFrom, amendTo]) {
    await mkdir(join(project, path));
    await writeFile(join(project, path, 'original-only.txt'), rootOnly);
  }
  await json(join(market, '.step-plugin/marketplace.json'), { name: 'dfsc-task-hook-fixture-market',
    plugins: [{ name: pluginId, source: `./plugins/${pluginId}`, description: 'Task Hooks fixture' }] });
  await json(join(packageRoot, 'step.plugin.json'), {
    id: pluginId, name: 'Task Hooks fixture', description: 'Independent task Hooks acceptance package.',
    version: '1.0.0', skills: [], commands: [], agents: [],
  });
  const declarations = [];
  for (const [id, scope, bytes] of handlers) {
    const module = `hooks/${id}.wasm`;
    await writeFile(join(packageRoot, module), bytes);
    declarations.push({ id, module, origins: ['local'], ...scope });
  }
  await json(join(packageRoot, 'dfsc.hooks.json'), { schemaVersion: 1, hooksApiVersion: 1,
    actions: [progressAction], rules: [progressRule],
    runtime: { apiVersion: 1, abi: 'wasm-json-v1', handlers: declarations } });
  packageCommit = commit(market, 'Independent task Hook marketplace package');
  await writeFile(join(runtime, 'plugins/.stepcode-preinstalled'), '["steppage"]');
  await json(join(runtime, 'agent/trust.json'), { [project]: true });
  await json(join(profile, 'preferences.json'), { language: 'en', theme: 'light', workspace: project, workspaces: [project],
    autoGenerateSessionTitles: false, autoCheckUpdates: false, approvalNotifications: false, completionNotifications: false,
    completionSound: false });
  await writeFile(join(runtime, 'config.toml'), [
    'defaultProvider = "fixture"', 'defaultModel = "fixture"', 'permissionPreset = "approve-for-me"',
    '[telemetry]', 'enabled = false', '[mcp_servers.steppage__steppage]', 'enabled = false', '',
  ].join('\n'));
  server = createServer(async (request, response) => {
    try {
      if (request.method === 'GET' && request.url === '/v1/models') {
        response.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[{"id":"fixture"}]}');
        return;
      }
      assert.equal(request.method, 'POST');
      assert.equal(request.url, '/v1/chat/completions');
      let raw = '';
      for await (const chunk of request) { raw += chunk; assert.ok(raw.length < 8 * 1024 * 1024); }
      const { messages, tools, model } = JSON.parse(raw);
      assert.equal(model, 'fixture');
      const index = messages.findLastIndex(message => message.role === 'user' && messageText(message).startsWith(prompt('')));
      const name = index >= 0 ? messageText(messages[index]).trim().slice(prompt('').length) : '';
      const file = scenarios.get(name);
      assert.ok(file, 'Only an expected harmless write can call the fixture model');
      const call = `fixture-${name}`;
      const result = messages.slice(index + 1).find(message => message.role === 'tool' && message.tool_call_id === call);
      requests.push({ name, stage: result ? 'result' : 'initial' });
      if (!result) assert.ok(tools.some(tool => tool.function.name === 'write_file'), 'the real runtime must expose write_file');
      const delta = result ? { role: 'assistant', content: answer(name) } : { role: 'assistant', tool_calls: [
        { index: 0, id: call, type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: file, content: fileText }) } },
      ] };
      const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: call, object: 'chat.completion.chunk',
        model, created: 1, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      response.writeHead(200, { 'content-type': 'text/event-stream' })
        .end(chunk(delta) + chunk({}, result ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n');
    } catch (error) {
      errors.push(error.message);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  await json(join(runtime, 'models.json'), { providers: { fixture: {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'local-fixture-only',
    models: [{ id: 'fixture', name: 'Task Hooks fixture', input: ['text'], contextWindow: 32768, maxTokens: 1024 }],
  } } });

  stage('installing and granting an independent package to the registered project');
  await launch();
  const projectEntry = (await settings()).projects.find(item => item.label === basename(project));
  assert.ok(projectEntry?.trusted);
  projectRef = projectEntry.ref;
  const mutate = input => ipc('capabilityMutate', input);
  const catalog = () => ipc('capabilityCatalog');
  assert.deepEqual((await mutate({ action: 'marketplace-add', source: pathToFileURL(market).href })).warnings, []);
  const candidate = (await catalog()).available.find(item => item.name === pluginId);
  assert.ok(candidate?.package?.ref);
  assert.deepEqual((await mutate({ action: 'plugin-install', name: pluginId, marketplace: candidate.marketplace,
    ref: candidate.package.ref })).warnings, []);
  const installed = await until(async () => (await catalog()).plugins.find(item => item.id === pluginId),
    item => item?.package?.provenance === 'recorded', 'the installed package receipt');
  assert.equal(installed.package.hooksRuntimeAvailable, true);
  pluginRef = installed.package.ref;
  const declaration = (await ipc('hookPluginSettings', pluginRef)).rules
    .find(rule => rule.projectRef === projectRef && rule.rule.id === progressRule.id);
  assert.equal(declaration?.enabled, false);
  const enabled = await ipc('hookSetPluginEnabled', { ref: pluginRef, projectRef, ruleId: progressRule.id,
    revision: declaration.revision, enabled: true });
  assert.ok(enabled.rules.some(rule => rule.projectRef === projectRef && rule.rule.id === progressRule.id && rule.enabled));
  assert.deepEqual(await progress(), []);
  const initial = await ipc('hookRuntimePluginSettings', pluginRef);
  assert.deepEqual(initial.grants, []);
  await native({ picker: [await realpath(process.execPath)], confirm: [true] });
  const resources = await ipc('hookRuntimeAddResource', { kind: 'command.runRecipe', projectRef, name: 'Fixture root recipe',
    args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(witness)},'Approved project root.\\n')`] });
  const resource = resources.resources.find(item => item.kind === 'command.runRecipe');
  assert.ok(resource);
  for (const handlerId of [guardId, openedId, controlId]) {
    const handler = initial.handlers.find(item => item.scope.id === handlerId);
    assert.ok(handler);
    await native({ confirm: [true] });
    const granted = await ipc('hookRuntimeAuthorize', { ref: pluginRef, projectRef, handlerId, revision: handler.revision,
      protection: handlerId === guardId, bindings: handlerId === controlId ? { recipe: resource.id } : {} });
    assert.ok(granted.grants.some(grant => grant.scope.id === handlerId && grant.projectRef === projectRef && grant.available));
  }
  assert.deepEqual(await native(), { picker: [], confirm: [], unexpected: [] });
  checks.push(phase);

  stage('blocking the same native write in the original root and managed task');
  const root = await turn('root-protected', true);
  assert.equal(root.preferences.workspace, project);
  assert.equal(root.taskWorkspace, undefined);
  await absent(project, blocked);
  await until(() => historyCount(guardId, 'blocked'), n => n === 1, 'the root protection decision');
  await until(() => panelRows(openedId), rows => rows.length === 1, 'one original project session open');
  await page.locator('.new-chat').click();
  const draft = await waitForSessionFixtureSnapshot(page, value => value.draftId && value.preferences.workspace === project,
    'a new draft under the registered project');
  const picker = page.locator('.composer-workspace button[aria-haspopup="menu"]:enabled');
  await picker.filter({ hasText: 'Current workspace' }).click();
  await page.getByRole('menuitemradio', { name: 'Isolated worktree', exact: true }).click();
  await waitForSessionFixtureSnapshot(page, value => value.draftId === draft.draftId && value.draftTaskWorkspace === true,
    'the chosen isolated worktree');
  await picker.filter({ hasText: 'Isolated worktree' }).waitFor();
  assert.equal((await panelRows(openedId)).length, 1, 'choosing isolation does not open a runtime');
  const result = await turn('task-protected', true);
  const task = result.taskWorkspace;
  const taskSession = result.state.sessionId;
  assert.ok(task?.path && taskSession !== root.state.sessionId);
  assert.equal(task.project, project);
  const within = relative(join(profile, 'task-worktrees'), await realpath(task.path));
  assert.ok(within && within !== '..' && !within.startsWith(`..${sep}`) && !isAbsolute(within));
  assert.equal(git(task.path, 'rev-parse', 'HEAD'), repositoryCommit);
  await absent(task.path, blocked);
  await absent(project, blocked);
  await until(() => historyCount(guardId, 'blocked'), n => n === 2, 'the worktree protection decision under the same grant');
  await until(() => panelRows(openedId), rows => rows.length === 2, 'one additional verified task session open');
  checks.push(phase);

  stage('writing in the checkout while the authorized recipe retains its fixed root');
  assert.ok(!(await progress()).some(row => row.outcome === 'returned'));
  await turn('task-control');
  assert.equal(await read(task.path, control), fileText);
  await absent(project, control);
  await until(progress, rows => rows.some(row => row.category === 'write' && row.phase === 'ended' && row.outcome === 'returned'),
    'declarative task write progress in the parent project');
  const observations = await until(() => panelRows(controlId), rows => rows.length === 1, 'the granted task write observation');
  assert.deepEqual(observations[0].fields, { result: 'task-write-finished' });
  await until(() => historyCount(controlId, 'ran', 'recipe'), n => n === 1, 'the approved fixed-root recipe');
  assert.equal(await read(project, witness), 'Approved project root.\n');
  await absent(task.path, witness);
  await turn('task-amend');
  await until(() => historyCount(guardId, 'amended'), n => n === 1, 'the task-relative path amendment');
  await absent(task.path, amendFrom);
  assert.equal(await read(task.path, amendTo), fileText);
  for (const path of [amendFrom, amendTo]) assert.equal(await read(project, join(path, 'original-only.txt')), rootOnly);
  checks.push(phase);

  stage('cold-restoring the verified task and its protection');
  await closeDesktopFixtureAndWait(app);
  app = undefined;
  await launch();
  const restoredPackage = (await catalog()).plugins.find(item => item.id === pluginId);
  assert.equal(restoredPackage?.package?.provenance, 'recorded');
  pluginRef = restoredPackage.package.ref;
  await page.locator(`[data-reorder-kind="session"][data-reorder-id=${JSON.stringify(taskSession)}] > button`).first().click();
  const restored = await waitForSessionFixtureSnapshot(page, value => value.state?.sessionId === taskSession && value.taskWorkspace,
    'the original managed worktree session after relaunch');
  assert.deepEqual(restored.taskWorkspace, task);
  await until(() => panelRows(openedId), rows => rows.length === 1, 'the verified reopening without historical replay');
  const blocks = await historyCount(guardId, 'blocked');
  await turn('reopened-protected');
  await absent(task.path, blocked);
  await until(() => historyCount(guardId, 'blocked'), n => n === blocks + 1, 'the restored protection decision');
  checks.push(phase);

  stage('revoking pending worktree approval when its project is removed');
  await startTurn('task-pending-revocation');
  const waiting = await waitForSessionFixtureSnapshot(page, value => value.state?.sessionId === taskSession
    && value.requests?.some(request => request.message?.includes(pending)), 'the pending worktree approval');
  const approval = waiting.requests.find(request => request.message?.includes(pending));
  const taskRuntime = waiting.runtimeId;
  assert.ok(taskRuntime);
  const removed = await ipc('removeWorkspace', project);
  assert.ok(!removed.preferences.workspaces.includes(project));
  const after = await finishTurn('task-pending-revocation');
  assert.equal(after.runtimeId, taskRuntime);
  assert.ok(!after.requests?.some(request => request.id === approval.id));
  await absent(task.path, pending);
  await absent(project, pending);
  assert.deepEqual(await panel(), []);
  assert.deepEqual(await progress(), []);
  assert.ok(!(await settings()).grants.some(grant => grant.projectRef === projectRef));
  checks.push(phase);

  stage('refusing a new turn in the resident worktree after project removal');
  const providerRequests = requests.length;
  await assert.rejects(ipc('command', 'prompt', { message: prompt('task-after-removal') }, taskRuntime), /hooks:unavailable$/u);
  assert.equal(requests.length, providerRequests, 'a removed task must not reach the provider');
  await absent(task.path, afterRemoval);
  await absent(project, afterRemoval);
  assert.deepEqual(await native(), { picker: [], confirm: [], unexpected: [] });
  assert.deepEqual(errors, []);
  assert.deepEqual(pageErrors, []);
  checks.push(phase);

  await json(join(output, 'result.json'), { mode, platform: process.platform, arch: process.arch, ...runtimeIdentity,
    repositoryCommit, packageCommit, checks, requests,
    scope: 'Independent Git marketplace and project, real Electron/Step runtime, disposable profile and loopback model fixture.' });
  console.log(`Task workspace Hooks acceptance passed (${checks.length} checks; ${mode}).`);
} catch (error) {
  await page?.screenshot({ path: join(output, 'failure.png'), timeout: 1500 }).catch(() => {});
  await json(join(output, 'failure.json'), { mode, phase, checks, requests, errors, pageErrors, error: String(error), stack: error?.stack });
  throw error;
} finally {
  try { if (app) await closeDesktopFixtureAndWait(app); }
  finally {
    if (server?.listening) await new Promise(done => { server.close(done); server.closeAllConnections(); });
  }
  await removeTestProfile(profile);
}
