import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright';
import { readAcceptanceRuntime } from './acceptance-runtime-pin.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { closeFixtureInputHelper } from './close-fixture-input-helper.mjs';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { fixtureRuntimeChildren } from './fixture-runtime-children.mjs';
import { restartIdleSessionFixture, waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';
import { sha256File, sha256Tree } from './verification-artifacts.mjs';

assert.equal(process.platform, 'win32', 'This verifier requires native Windows resident process ownership');
const args = process.argv.slice(2);
const publicCandidate = args.length === 1 && args[0] === '--public-candidate';
assert.ok(!args.length || publicCandidate, 'Only --public-candidate is supported');
const executablePath = process.env.DESKTOP_VERIFY_EXE ?? process.env.CI_COLD_SUBMISSION_EXE;
const ordinary = Boolean(executablePath && !publicCandidate);
const evidence = resolve(process.env.DESKTOP_VERIFY_OUTPUT ?? (process.env.CI_COLD_SUBMISSION_OUTPUT
  ? join(dirname(process.env.CI_COLD_SUBMISSION_OUTPUT), 'resident-session-isolation') : 'test-results/resident-session-isolation'));
assert.ok(!(process.env.CI_WINDOWS_GROUP || publicCandidate) || executablePath, 'An unpacked Windows resident package is required');
assert.ok(!executablePath || isAbsolute(executablePath), 'Use an absolute path to the resident candidate');
const json = async file => JSON.parse(await readFile(file, 'utf8'));
let packageSource;
if (executablePath) {
  const resources = join(dirname(await realpath(executablePath)), 'resources');
  const runtime = join(resources, 'runtime');
  const manifest = ordinary ? await readAcceptanceRuntime(runtime, executablePath) : await json(join(runtime, 'manifest.json'));
  if (ordinary) {
    assert.equal(manifest.runtimeRelease, 'v030');
    for (const id of ['desktop-resident-executor-v1', 'desktop-personal-policy'])
      assert.ok(manifest.patches.includes(id), `Missing packaged ${id}`);
  } else {
    const source = await json(new URL('../../patches/public-e1f1f19/manifest.json', import.meta.url));
    assert.equal(manifest.evaluationOnly, true);
    assert.equal(manifest.commit, source.upstreamCommit);
    assert.equal(manifest.patchedTree, source.patchedTree);
    assert.equal(manifest.patchSha256, source.patchSha256);
  }
  packageSource = {
    commit: manifest.commit, patchedTree: manifest.tree ?? manifest.patchedTree, patchSha256: manifest.patchSha256,
    manifestSha256: await sha256File(join(runtime, 'manifest.json')), runtimeTreeSha256: await sha256Tree(runtime),
    executableSha256: await sha256File(executablePath),
    appAsarSha256: await sha256File(join(resources, 'app.asar')),
    stepBundleTreeSha256: await sha256Tree(join(runtime, 'step/dist/bundle')),
  };
}
await mkdir(dirname(evidence), { recursive: true });
await mkdir(evidence);
const scratch = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-resident-session-isolation-')));
const profile = join(scratch, 'profile');
const root = join(profile, 'step-runtime');
const sessions = join(root, 'sessions');
const projects = { a: join(profile, 'project-a'), b: join(profile, 'project-b') };
const requests = [], streams = new Map(), disconnected = new Set(), pageErrors = [];
const rolePlans = new Map(), roleInputs = new Map();
const roleTool = 'notes__format_note';
const roleEvents = join(scratch, 'role-mcp-events.jsonl');
const readRoleEvents = async () => (await readFile(roleEvents, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
const initializedFor = async lane => (await readRoleEvents()).filter(event =>
  event.event === 'initialize' && event.cwd === projects[lane]).map(event => event.pid);
const image = { type: 'image', mimeType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==' };
const imageHash = createHash('sha256').update(Buffer.from(image.data, 'base64')).digest('hex');
let providerError;
const chunk = (delta, finishReason = null) => `data: ${JSON.stringify({
  id: 'resident-isolation', object: 'chat.completion.chunk', created: 1, model: 'fixture',
  choices: [{ index: 0, delta, finish_reason: finishReason }],
})}\n\n`;
const done = 'data: [DONE]\n\n';
const content = message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content);
const promptText = message => Array.isArray(message?.content)
  ? message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
  : message?.content ?? '';
const toolCall = (id, name, args) => chunk({ tool_calls: [{ index: 0, id, type: 'function',
  function: { name, arguments: JSON.stringify(args) },
}] }, 'tool_calls') + done;
function respondToRole(payload, response, task) {
  const [, kind, run] = /^ROLE-(PARENT|CHILD)-([\w-]+)$/.exec(task);
  const plan = rolePlans.get(run);
  assert.ok(plan);
  const result = payload.messages.findLast(message => message.role === 'tool' && message.tool_call_id === task);
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  if (kind === 'PARENT') {
    if (result) return response.end(chunk({ content: `${task}-DONE` }, 'stop') + done);
    assert.ok(payload.tools.some(tool => tool.function.name === 'subagent'));
    return response.end(toolCall(task, 'subagent', { agent: plan.role, agentScope: 'user', task: `ROLE-CHILD-${run}` }));
  }
  const tools = payload.tools?.map(tool => tool.function.name) ?? [];
  assert.deepEqual(tools, plan.empty ? [] : [roleTool]);
  if (result) {
    plan.childResult = content(result);
    return response.end(chunk({ content: `${task}-DONE` }, 'stop') + done);
  }
  assert.ok(!roleInputs.has(run), 'Child turn must not be silently retried');
  roleInputs.set(run, tools);
  if (plan.empty) return response.end(chunk({ content: `${task}-DONE` }, 'stop') + done);
  response.end(toolCall(task, roleTool, {}));
}
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.headers.authorization, 'Bearer local-only');
    let body = '';
    for await (const part of request) body += part;
    const payload = JSON.parse(body);
    const label = payload.messages.findLast(message => message.role === 'user'
      && /^(?:ISOLATION-[AB]|ROLE-(?:PARENT|CHILD)-[\w-]+)(?:\s|$)/u.test(promptText(message)));
    const turn = /^(?:ISOLATION-[AB]|ROLE-(?:PARENT|CHILD)-[\w-]+)/u.exec(promptText(label))?.[0];
    assert.ok(turn, 'Fixture provider received no matching user task');
    if (turn.startsWith('ROLE-')) return respondToRole(payload, response, turn);
    const peer = turn === 'ISOLATION-A' ? 'B' : 'A';
    assert.ok(!payload.messages.some(message => message.role === 'user' && content(message).includes(`ISOLATION-${peer}`)),
      'A peer prompt must not enter the other lane model history');
    const last = payload.messages.at(-1);
    requests.push({ turn, toolResult: last.role === 'tool' });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    if (turn === 'ISOLATION-A' && last.role !== 'tool') {
      assert.ok(payload.tools.some(tool => tool.function.name === 'write_file'));
      response.end(chunk({ tool_calls: [{ index: 0, id: 'isolation-write-a', type: 'function',
        function: { name: 'write_file', arguments: JSON.stringify({ path: 'approval.txt', content: 'Approved in project A only' }) },
      }] }, 'tool_calls') + done);
      return;
    }
    assert.ok(!streams.has(turn), `duplicate stream for ${turn}`);
    streams.set(turn, response);
    response.on('close', () => disconnected.add(turn));
    response.write(chunk({ role: 'assistant', content: `${turn} is active.` }));
  } catch (error) { providerError = error; response.destroy(); }
});
const waitForProvider = async (condition, description) => {
  const deadline = Date.now() + 30000;
  while (!condition()) {
    if (providerError) throw providerError;
    assert.ok(Date.now() < deadline, `Provider timeout: ${description}; ${JSON.stringify(requests)}`);
    await delay(30);
  }
};
let app, page, hostPid, receipt, phase = 'prepare';
try {
  await mkdir(sessions, { recursive: true });
  for (const [lane, cwd] of Object.entries(projects)) {
    await mkdir(cwd);
    const timestamp = new Date().toISOString();
    await writeFile(join(sessions, `isolation-${lane}.jsonl`), [
      { type: 'session', version: 3, id: `isolation-${lane}`, cwd, timestamp },
      { type: 'message', id: `seed-${lane}`, parentId: null, timestamp,
        message: { role: 'user', content: lane === 'b' ? [{ type: 'text', text: `Seed for project ${lane}` }, image]
          : `Seed for project ${lane}`, timestamp: Date.now() } },
    ].map(value => JSON.stringify(value)).join('\n') + '\n');
  }
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({
    language: 'en', workspaces: Object.values(projects), autoGenerateSessionTitles: false,
  }));
  if (ordinary) {
    await writeFile(join(profile, 'runtime-execution.json'), JSON.stringify({ mode: 'resident' }));
    await writeFile(roleEvents, '');
    // Upgraded profiles retain the old bundled manifest and disabled hosted consumers.
    const plugins = join(root, 'plugins');
    for (const id of ['playwright', 'inactive']) await mkdir(join(plugins, id), { recursive: true });
    await writeFile(join(plugins, '.stepcode-preinstalled'), '["steppage"]');
    await writeFile(join(plugins, 'playwright/step.plugin.json'), JSON.stringify({
      id: 'playwright', version: '0.1.0', mcpServers: { playwright: { command: 'npx', args: ['@playwright/mcp@latest'] } },
    }));
    await writeFile(join(plugins, 'inactive/step.plugin.json'), JSON.stringify({
      id: 'inactive', version: '1.0.0', mcpServers: { probe: { command: 'must-not-start' } },
    }));
    await writeFile(join(plugins, 'inactive/dfsc.host.json'), JSON.stringify({
      schemaVersion: 1, hostApiVersion: 1, consumer: { kind: 'mcp-stdio', server: 'probe' },
    }));
  }
  const mcp = ordinary ? `[mcp_servers.notes]\ncommand = ${JSON.stringify(join(dirname(executablePath), 'resources/runtime/node/node.exe'))}\n`
    + `args = ${JSON.stringify([join(import.meta.dirname, 'fixture-plugin-reload-mcp.mjs'), 'notes', roleEvents])}\n`
    + '[mcp_servers.inactive__probe]\nenabled = false\n' : '';
  await writeFile(join(root, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "ask"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n' + mcp);
  await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions',
    apiKey: 'local-only', models: [{ id: 'fixture', name: 'Fixture', contextWindow: 100000, maxTokens: 2048, input: ['text', 'image'] }],
  } } }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles(?:\(x86\))?|programw6432|processor_architecture)$/i.test(key)));
  Object.assign(env, { DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1', HOME: scratch, USERPROFILE: scratch,
    LOCALAPPDATA: join(scratch, 'AppData/Local'), APPDATA: join(scratch, 'AppData/Roaming'), TEMP: scratch, TMP: scratch,
    HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1' });
  await Promise.all([env.LOCALAPPDATA, env.APPDATA, join(scratch, 'Documents')].map(path => mkdir(path, { recursive: true })));
  if (!executablePath || publicCandidate) env.DFSC_RESIDENT_EXECUTOR = '1';
  phase = 'open distinct projects';
  app = await launchDesktopAcceptance(electron, { executablePath, args: [...(executablePath ? [] : [resolve('.')]),
    '--disable-background-networking', '--proxy-server=http://127.0.0.1:9'],
    cwd: process.env.DESKTOP_VERIFY_CWD ?? (executablePath ? projects.a : resolve('.')), env, timeout: 60000 },
  { controller: { ...process.env, DESKTOP_ACCEPTANCE_MODE: 'background' } });
  page = await app.firstWindow();
  page.on('pageerror', error => pageErrors.push(error.message));
  const owner = await app.evaluate(({ app, BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    globalThis.fixtureWindowEvents = [];
    for (const event of ['show', 'focus']) window.on(event, () => globalThis.fixtureWindowEvents.push(event));
    return { pid: process.pid, profile: app.getPath('userData'), packaged: app.isPackaged, executable: process.execPath };
  });
  const assertBackground = async () => assert.deepEqual(await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    return { visible: window.isVisible(), focused: window.isFocused(), focusable: window.isFocusable(),
      events: globalThis.fixtureWindowEvents };
  }), { visible: false, focused: false, focusable: false, events: [] });
  await assertBackground();
  assert.equal(owner.profile, profile);
  assert.equal(owner.packaged, Boolean(executablePath));
  if (executablePath) assert.equal(await realpath(owner.executable), await realpath(executablePath));
  await page.getByText('Step Code connected', { exact: true }).waitFor({ timeout: 60000 });
  const snapshot = () => page.evaluate(() => window.desktop.snapshot());
  if (ordinary) assert.equal((await snapshot()).runtimeExecution?.active, 'resident');
  const select = async lane => {
    const id = `isolation-${lane}`;
    await page.locator(`[data-reorder-kind="session"][data-reorder-id="${id}"]`).locator('button').first().click();
    return waitForSessionFixtureSnapshot(page, value => value.state?.sessionId === id && !value.draftId, id);
  };
  const command = (runtimeId, type, args = {}) => page.evaluate(({ runtimeId, type, args }) =>
    window.desktop.command(type, args, runtimeId), { runtimeId, type, args });
  const a = await select('a');
  const readyA = await waitForSessionFixtureTools(page, a.runtimeId);
  if (ordinary) {
    const tools = readyA.state.desktopStartup.tools;
    assert.ok(tools.some(tool => tool.name === 'playwright__playwright' && tool.status === 'connected'));
    assert.ok(!tools.some(tool => tool.name === 'inactive__probe' && tool.status !== 'disabled'));
  }
  const b = await select('b');
  assert.notEqual(a.runtimeId, b.runtimeId);
  const proveResident = () => {
    const hosts = fixtureRuntimeChildren(owner.pid, { resident: true });
    assert.equal(hosts.length, 1, 'Both sessions must use one resident host');
    assert.deepEqual(fixtureRuntimeChildren(owner.pid), [], 'A dedicated worker invalidates this receipt');
    if (hostPid) assert.equal(hosts[0], hostPid);
    return hosts[0];
  };
  assert.equal(b.runtimes.find(runtime => runtime.runtimeId === a.runtimeId)?.cwd, projects.a);
  assert.equal(b.runtimes.find(runtime => runtime.runtimeId === b.runtimeId)?.cwd, projects.b);
  hostPid = proveResident();
  await waitForSessionFixtureTools(page, b.runtimeId);
  const originalB = ordinary ? await initializedFor('b') : [];
  if (ordinary) assert.equal(originalB.length, 1, 'Only the original B lane owns an instance in project B before branching');
  await command(b.runtimeId, 'set_permission_preset', { preset: 'approve-for-me' });
  assert.equal((await snapshot()).permissionPreset, 'approve-for-me');
  await command(b.runtimeId, 'prompt', { message: 'ISOLATION-B' });
  await waitForProvider(() => streams.has('ISOLATION-B'), 'B streaming');

  phase = 'reject an approval addressed to the wrong lane';
  await command(a.runtimeId, 'prompt', { message: 'ISOLATION-A' });
  await waitForSessionFixtureSnapshot(page, value => value.runtimes.find(runtime => runtime.runtimeId === a.runtimeId)
    ?.status === 'waiting', 'A to require approval despite B using automatic permission');
  assert.equal((await snapshot()).state.sessionId, b.state.sessionId);
  assert.equal(await page.locator('.permission-approval').count(), 0);
  const waiting = await select('a');
  assert.equal(waiting.permissionPreset, 'ask');
  const approval = waiting.requests.find(request => request.method === 'confirm' || request.method === 'select');
  assert.equal(approval?.runtimeId, a.runtimeId);
  const approve = { id: approval.id, ...(approval.method === 'confirm' ? { confirmed: true } : { value: approval.options[0] }) };
  await select('b');
  await assert.rejects(command(b.runtimeId, 'extension_ui_response', approve), /request has expired/i);
  await assert.rejects(readFile(join(projects.a, 'approval.txt')), { code: 'ENOENT' });
  assert.equal(requests.filter(request => request.turn === 'ISOLATION-A').length, 1);
  assert.equal((await select('a')).requests.find(request => request.id === approval.id)?.runtimeId, a.runtimeId);
  await page.locator('.permission-approval').getByRole('button', { name: 'Approve this call', exact: true }).click();
  await waitForProvider(() => streams.has('ISOLATION-A'), 'approved A follow-up streaming');
  assert.equal(await readFile(join(projects.a, 'approval.txt'), 'utf8'), 'Approved in project A only');
  await assert.rejects(readFile(join(projects.b, 'approval.txt')), { code: 'ENOENT' });

  phase = 'stop A while B stays selected and streams';
  assert.equal((await select('b')).state.isStreaming, true);
  await command(a.runtimeId, 'abort');
  await waitForProvider(() => disconnected.has('ISOLATION-A'), 'A stream disconnect');
  await waitForSessionFixtureSnapshot(page, value => value.runtimes.find(runtime => runtime.runtimeId === a.runtimeId)
    ?.status === 'interrupted', 'the stopped A lane');
  assert.equal(disconnected.has('ISOLATION-B'), false);
  assert.equal((await snapshot()).runtimeId, b.runtimeId);
  proveResident();
  streams.get('ISOLATION-B').end(chunk({ content: ' B stayed active after A stopped.' }) + chunk({}, 'stop') + done);
  await waitForSessionFixtureSnapshot(page, value => !value.state?.isStreaming && value.messages.some(message =>
    message.role === 'assistant' && content(message).includes('B stayed active after A stopped.')), 'B to settle normally');
  assert.deepEqual(requests, [{ turn: 'ISOLATION-B', toolResult: false }, { turn: 'ISOLATION-A', toolResult: false },
    { turn: 'ISOLATION-A', toolResult: true }], 'No duplicate or replayed provider requests');
  const switches = [];
  if (publicCandidate) {
    phase = '200 background Electron session switches';
    const owners = { a, b };
    for (let i = 0; i < 200; i++) {
      const lane = i % 2 ? 'b' : 'a';
      const from = performance.now();
      const selected = await select(lane);
      assert.equal(selected.runtimeId, owners[lane].runtimeId, 'Switch must retain the same native lane');
      assert.equal(selected.permissionPreset, lane === 'a' ? 'ask' : 'approve-for-me');
      const history = selected.messages.map(message => content(message)).join('\n');
      assert.match(history, new RegExp(`Seed for project ${lane}`));
      assert.ok(!history.includes(`Seed for project ${lane === 'a' ? 'b' : 'a'}`), 'Switch must not display peer history');
      switches.push({ lane, historySelectedMs: performance.now() - from });
    }
    proveResident();
    assert.equal(requests.length, 3, 'History switches do not execute new turns');
  }
  phase = 'branch a saved session through the session list';
  const source = await select('b');
  const sourceFile = join(sessions, 'isolation-b.jsonl');
  const beforeBranch = await readFile(sourceFile);
  const sourceRow = page.locator('[data-reorder-kind="session"][data-reorder-id="isolation-b"]');
  await sourceRow.locator('button').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Branch', exact: true }).click();
  const copy = await waitForSessionFixtureSnapshot(page, value => value.state?.sessionId
    && !['isolation-a', 'isolation-b'].includes(value.state.sessionId), 'the new saved branch');
  const readyCopy = await waitForSessionFixtureTools(page, copy.runtimeId);
  assert.notEqual(readyCopy.runtimeId, source.runtimeId);
  assert.equal(readyCopy.permissionPreset, 'approve-for-me');
  assert.match(readyCopy.state.sessionName, /branch$/);
  assert.notEqual(await realpath(readyCopy.state.sessionFile), await realpath(sourceFile));
  assert.deepEqual(readyCopy.messages.map(content), source.messages.map(content));
  const copiedImages = readyCopy.messages.flatMap(message => Array.isArray(message.content)
    ? message.content.filter(block => block.type === 'image') : []);
  assert.deepEqual(copiedImages, [image], 'The branch must preserve the legacy image bytes and MIME type');
  assert.deepEqual(await readFile(sourceFile), beforeBranch, 'Branch creation changed the source history');
  assert.equal((await select('b')).runtimeId, source.runtimeId);
  proveResident();

  phase = 'clone the selected reply through the transcript button';
  await page.getByRole('button', { name: 'Branch from here', exact: true }).last().click();
  const selectedClone = await waitForSessionFixtureSnapshot(page, value => value.state?.sessionId
    && !['isolation-a', 'isolation-b', readyCopy.state.sessionId].includes(value.state.sessionId), 'the selected reply clone');
  const readyClone = await waitForSessionFixtureTools(page, selectedClone.runtimeId);
  assert.equal(readyClone.permissionPreset, 'approve-for-me');
  assert.deepEqual(readyClone.messages.map(content), source.messages.map(content));
  const readEntries = async file => (await readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal((await readEntries(readyClone.state.sessionFile))[0].parentSession, await realpath(sourceFile));
  proveResident();

  phase = 'fork before the selected user entry through Desktop IPC';
  const cloneBytes = await readFile(readyClone.state.sessionFile);
  const userMessages = readyClone.messages.filter(message => message.role === 'user');
  assert.equal(userMessages.length, 2);
  const forkEntry = userMessages[1].entryId;
  await assert.rejects(page.evaluate(({ runtimeId }) => window.desktop.branchSession('fork', 'forged', runtimeId),
    { runtimeId: readyClone.runtimeId }), /branch point/);
  await page.evaluate(({ runtimeId, forkEntry }) => window.desktop.branchSession('fork', forkEntry, runtimeId),
    { runtimeId: readyClone.runtimeId, forkEntry });
  const fork = await waitForSessionFixtureSnapshot(page, value => value.state?.sessionId
    && !['isolation-a', 'isolation-b', readyCopy.state.sessionId, readyClone.state.sessionId].includes(value.state.sessionId),
  'the selected user fork');
  const readyFork = await waitForSessionFixtureTools(page, fork.runtimeId);
  assert.equal(readyFork.permissionPreset, 'approve-for-me');
  assert.deepEqual(readyFork.messages.map(content), [content(userMessages[0])]);
  const forkHistory = await readEntries(readyFork.state.sessionFile);
  const cloneHistory = await readEntries(readyClone.state.sessionFile);
  assert.equal(forkHistory[0].parentSession, await realpath(readyClone.state.sessionFile));
  if (publicCandidate) {
    const ref = entries => entries.find(entry => entry.id === 'seed-b').message.content.find(block => block.type === 'dfsc_image_ref');
    assert.equal(ref(forkHistory)?.sha256, imageHash);
    assert.equal(ref(cloneHistory)?.sha256, imageHash);
    assert.notEqual(ref(forkHistory).scope, ref(cloneHistory).scope, 'The new transcript must own its image reference');
  }
  assert.deepEqual(await readFile(readyClone.state.sessionFile), cloneBytes);
  assert.deepEqual(await readFile(sourceFile), beforeBranch);
  assert.equal((await select('b')).runtimeId, source.runtimeId);
  proveResident();

  phase = 'fork before the first message without borrowing the source identity';
  const emptyFork = await page.evaluate(runtimeId => window.desktop.branchSession('fork', 'seed-b', runtimeId), source.runtimeId);
  assert.notEqual(emptyFork.state.sessionId, source.state.sessionId);
  assert.equal(emptyFork.permissionPreset, 'approve-for-me');
  assert.deepEqual(emptyFork.messages, []);
  assert.equal((await readEntries(emptyFork.state.sessionFile))[0].parentSession, await realpath(sourceFile));
  assert.deepEqual(await readFile(sourceFile), beforeBranch);
  proveResident();
  assert.equal(requests.length, 3, 'Creating a branch must not execute a model turn');
  await assertBackground();
  let personalPolicy;
  if (ordinary) {
    const catalog = () => page.evaluate(() => window.desktop.subagentDefinitions());
    const save = input => page.evaluate(input => window.desktop.saveSubagentDefinition(input), input);
    const remove = ({ slug, revision }) => page.evaluate(input => window.desktop.removeSubagentDefinition(input), { slug, revision });
    const saveRole = async (lane, slug, empty = false, revision = null) => {
      const selected = await select(lane);
      await waitForSessionFixtureTools(page, selected.runtimeId);
      const current = await catalog();
      assert.equal(current.policyAvailable, true);
      assert.equal(current.project, projects[lane]);
      assert.ok(current.roleTools.some(tool => tool.name === roleTool && tool.server === 'notes'));
      return save({ slug, revision, displayName: slug, description: 'Selected personal role fixture',
        prompt: 'SELECTED-ROLE-FIXTURE', profile: 'selected', model: null, tools: empty ? [] : [roleTool],
        policy: { enabled: true, inject: false, project: current.project, servers: empty ? {} : { [roleTool]: 'notes' } } });
    };
    const start = async (lane, run, role, empty = false) => {
      const selected = await select(lane);
      await waitForSessionFixtureTools(page, selected.runtimeId);
      await command(selected.runtimeId, 'set_permission_preset', { preset: 'ask' });
      const plan = { role: role.id, empty };
      rolePlans.set(run, plan);
      await command(selected.runtimeId, 'prompt', { message: `ROLE-PARENT-${run}` });
      let dispatch;
      await waitForSessionFixtureSnapshot(page, value => {
        if (providerError) throw providerError;
        dispatch = value.requests.find(request => request.runtimeId === selected.runtimeId
          && request.method === 'confirm' && /^Approve subagent\b/u.test(request.title)
          && request.message?.includes(`ROLE-PARENT-${run}`));
        return Boolean(dispatch);
      }, `parent dispatch confirmation for ${run}`);
      await command(selected.runtimeId, 'extension_ui_response', { id: dispatch.id, confirmed: true });
      return { plan, run, lane, runtimeId: selected.runtimeId };
    };
    const approvalFor = async ({ runtimeId, run }) => {
      let pending;
      await waitForSessionFixtureSnapshot(page, value => {
        if (providerError) throw providerError;
        pending = value.requests.find(request => request.runtimeId === runtimeId && request.method === 'confirm'
          && /format_note/u.test(`${request.title} ${request.message}`));
        if (!pending && value.runtimeId === runtimeId && !value.state?.isStreaming) {
          const result = value.messages.find(message => message.role === 'toolResult' && message.toolCallId === `ROLE-PARENT-${run}`);
          if (result) assert.fail(`Selected role ${run} settled without a tool confirmation: ${content(result)}`);
        }
        return Boolean(pending);
      }, `selected tool confirmation for ${run}`);
      return { id: pending.id, confirmed: true };
    };
    const finish = async ({ lane, run, runtimeId }) => {
      await select(lane);
      return waitForSessionFixtureSnapshot(page, value => {
        if (providerError) throw providerError;
        return value.runtimeId === runtimeId && !value.state?.isStreaming && value.messages.some(message =>
          message.role === 'assistant' && promptText(message) === `ROLE-PARENT-${run}-DONE`);
      }, `selected role ${run} to settle`);
    };
    const calls = async () => (await readRoleEvents()).filter(event => event.event === 'call');
    phase = 'bind concurrent selected roles to their own workspaces and instances';
    const roleA = await saveRole('a', 'notes-a');
    const roleB = await saveRole('b', 'notes-b');
    const original = { a: (await initializedFor('a')).at(-1), b: originalB[0] };
    assert.ok(original.a && original.b && original.a !== original.b);
    const runA = await start('a', 'a-switch', roleA);
    const approveA = await approvalFor(runA);
    const runB = await start('b', 'b-parallel', roleB);
    assert.equal(runB.runtimeId, b.runtimeId, 'B must still use its original lane after branching');
    const approveB = await approvalFor(runB);
    await assert.rejects(command(runB.runtimeId, 'extension_ui_response', approveA), /expired|different session/i);
    assert.deepEqual(await calls(), []);
    assert.equal((await snapshot()).runtimeId, runB.runtimeId);
    await command(runA.runtimeId, 'extension_ui_response', approveA);
    await waitForProvider(() => runA.plan.childResult, 'A tool result while B selected');
    assert.match(runA.plan.childResult, /fixture tool completed/u);
    assert.equal((await snapshot()).runtimeId, runB.runtimeId);
    assert.deepEqual((await calls()).map(event => event.pid), [original.a]);
    await command(runB.runtimeId, 'extension_ui_response', approveB);
    await finish(runB);
    await finish(runA);
    assert.match(runB.plan.childResult, /fixture tool completed/u);
    assert.deepEqual((await calls()).map(event => event.pid), [original.a, original.b]);

    phase = 'reject wrong workspace and revoke an already pending selected tool';
    const wrong = await start('b', 'b-wrong-project', roleA);
    await finish(wrong);
    assert.equal(roleInputs.has(wrong.run), false, 'Wrong workspace must not even start a child');
    const revoked = await start('a', 'a-revoked', roleA);
    const stale = await approvalFor(revoked);
    await remove(roleA);
    await command(revoked.runtimeId, 'extension_ui_response', stale).catch(error => {
      assert.match(error.message, /expired|no longer/i);
    });
    await finish(revoked);
    assert.doesNotMatch(revoked.plan.childResult ?? '', /fixture tool completed/u);
    assert.deepEqual((await calls()).map(event => event.pid), [original.a, original.b]);

    phase = 'reconnect A and use only its fresh tool instance, then dispatch an empty list';
    const peerInstances = await initializedFor('b');
    await restartIdleSessionFixture(page, revoked.runtimeId);
    const reconnected = await select('a');
    assert.notEqual(reconnected.runtimeId, revoked.runtimeId);
    await waitForSessionFixtureTools(page, reconnected.runtimeId);
    const replacement = (await initializedFor('a')).at(-1);
    assert.ok(replacement && replacement !== original.a && replacement !== original.b);
    assert.deepEqual(await initializedFor('b'), peerInstances, 'Reconnecting A cannot start another server in B');
    await assert.rejects(command(reconnected.runtimeId, 'extension_ui_response', stale), /expired|different session/i);
    const newRole = await saveRole('a', 'notes-a');
    const fresh = await start('a', 'a-reconnected', newRole);
    await command(fresh.runtimeId, 'extension_ui_response', await approvalFor(fresh));
    await finish(fresh);
    assert.match(fresh.plan.childResult, /fixture tool completed/u);
    const emptyRole = await saveRole('a', 'notes-a', true, newRole.revision);
    const empty = await start('a', 'a-empty', emptyRole, true);
    await finish(empty);
    assert.deepEqual(roleInputs.get(empty.run), []);
    assert.deepEqual((await calls()).map(event => event.pid), [original.a, original.b, replacement]);
    proveResident();
    personalPolicy = { selectedCatalog: [roleTool], original, replacement, wrongWorkspaceRejected: true,
      viewSwitchPreservedOwner: true, revokedApprovalHadNoToolSideEffect: true, staleApprovalRejected: true, emptyCatalog: [] };
  }
  assert.deepEqual(pageErrors, []);
  assert.equal(providerError, undefined);
  receipt = { mode: owner.packaged ? 'packaged' : 'source', packageSource, hostPid, projects: Object.keys(projects),
    backgroundWindow: true, switches, requests, wrongLaneApprovalRejected: true, personalPolicy,
    onlyAWasInterrupted: true, peerCompleted: true, dedicatedWorkers: 0,
    residentBranch: { sourceId: source.state.sessionId, copyId: readyCopy.state.sessionId,
      sourceBytesUnchanged: true, permissionPreset: readyCopy.permissionPreset, legacyImageSha256: imageHash },
    residentSelectedBranch: { cloneId: readyClone.state.sessionId, forkId: readyFork.state.sessionId,
      emptyForkId: emptyFork.state.sessionId, forkEntry, sourceBytesUnchanged: true, permissionPreset: readyFork.permissionPreset,
      durableImageRefRescoped: publicCandidate, legacyImageSha256: imageHash } };
} catch (error) {
  console.error(`Resident isolation failed during ${phase}:`, error);
  await page?.screenshot({ path: join(evidence, 'failure.png'), timeout: 5000 }).catch(() => {});
  throw error;
} finally {
  try {
    if (app) {
      const parents = await app.evaluate(({ app }) => [process.pid, ...app.getAppMetrics().map(item => item.pid)]);
      await closeDesktopFixtureAndWait(app);
      await closeFixtureInputHelper(scratch, parents);
    }
    if (hostPid) assert.throws(() => process.kill(hostPid, 0), { code: 'ESRCH' }, 'Resident host must exit with the fixture');
    await removeTestProfile(scratch);
  } catch (error) {
    retainTestProfile(scratch);
    throw error;
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
await writeFile(join(evidence, 'result.json'), JSON.stringify({ ...receipt, hostExited: true }, null, 2) + '\n');
console.log('Resident Electron isolation passed: wrong-lane approval denied, only A interrupted, B completed.');
