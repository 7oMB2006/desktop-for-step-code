import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { access, appendFile, cp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { mkdtemp } from './test-profile.mjs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { fixtureRuntimeChildren } from './fixture-runtime-children.mjs';
import { settleLayout } from './settle-layout.mjs';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const executablePath = process.env.DESKTOP_VERIFY_EXE;
if (executablePath) assert.ok(isAbsolute(executablePath), 'DESKTOP_VERIFY_EXE must be an absolute executable path');
const executionRoot = resolve(process.env.DESKTOP_VERIFY_ROOT ?? (executablePath ? dirname(executablePath) : desktop));
const entry = process.env.DESKTOP_VERIFY_ENTRY;
if (entry) assert.ok(isAbsolute(entry), 'DESKTOP_VERIFY_ENTRY must be an absolute main.cjs path');
assert.ok(!executablePath || !entry, 'Choose a packaged executable or a source main entry, not both');
const output = resolve(process.env.DESKTOP_PLUGIN_UPDATE_OUTPUT ?? join(desktop, 'test-results/plugin-update-electron'));
await mkdir(output, { recursive: true });
const scratch = resolve(process.env.DESKTOP_TEST_SCRATCH ?? join(dirname(output), 'plugin-update-scratch'));
await mkdir(scratch, { recursive: true });
const profile = await realpath(await mkdtemp(join(scratch, 'profile-')));
const root = join(profile, 'step-runtime');
const market = join(profile, 'update-market');
const id = 'dfsc-config-example', service = `${id}__notes`;
const name = 'DFSC Configuration Example', secret = 'isolated-update-private-key';
const runtimeRoot = join(executablePath ? join(dirname(executablePath), 'resources') : executionRoot, 'runtime');
const node = join(runtimeRoot, 'node', process.platform === 'win32' ? 'node.exe' : 'node');
await access(node);
await cp(resolve(desktop, '../examples/plugins/config-starter'), market, { recursive: true, errorOnExist: true });
const packageRoot = join(market, 'plugins', id);
const originalManifest = JSON.parse(await readFile(join(packageRoot, 'step.plugin.json'), 'utf8'));
const originalSchema = JSON.parse(await readFile(join(packageRoot, 'dfsc.settings.json'), 'utf8'));
const manifestFor = version => ({
  ...originalManifest, version, description: `Isolated configuration update acceptance ${version}.`,
  mcpServers: { notes: { ...originalManifest.mcpServers.notes, command: node,
    ...(version === '0.0.1' ? { env: { STEPFUN_API_KEY: 'legacy-managed-context' } } : {}) } },
});
const schemaFor = version => {
  const schema = structuredClone(originalSchema), fields = schema.groups[0].fields;
  fields.push({ id: 'key', label: 'Private key', type: 'secret', required: true });
  fields.push({ id: 'mode', label: 'Format', type: 'enum', default: 'brief',
    options: [{ value: 'brief', label: 'Brief' }] });
  if (version !== '0.1.0') {
    fields[0].label = 'Note prefix';
    fields.find(field => field.id === 'mode').options.push({ value: 'detailed', label: 'Detailed' });
    fields.push({ id: 'suffix', label: 'Optional suffix', type: 'text' });
  }
  if (['0.3.0', '0.4.0', '0.6.0'].includes(version))
    fields.push({ id: 'audience', label: 'Optional audience', type: 'text' });
  if (version === '0.4.0') {
    fields[0].default = 'Changed default: ';
    fields.find(field => field.id === 'uppercase').type = 'text';
    fields.find(field => field.id === 'uppercase').default = '';
    const mode = fields.find(field => field.id === 'mode');
    mode.options = [{ value: 'detailed', label: 'Detailed' }];
    delete mode.default;
    fields.push({ id: 'required_note', label: 'Required note', type: 'text', required: true });
  }
  return schema;
};
const git = (...args) => execFileSync('git', ['-C', market, ...args],
  { encoding: 'utf8', timeout: 30000, windowsHide: true });
git('init', '--initial-branch=main');
const publish = async version => {
  await writeFile(join(packageRoot, 'step.plugin.json'), JSON.stringify(manifestFor(version)));
  if (version === '0.0.1') await rm(join(packageRoot, 'dfsc.settings.json'), { force: true });
  else await writeFile(join(packageRoot, 'dfsc.settings.json'), JSON.stringify(schemaFor(version)));
  git('add', '--all');
  git('-c', 'user.name=Desktop Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--quiet', '-m', `Publish isolated fixture ${version}`);
};
await publish('0.0.1');
await mkdir(join(root, 'plugins'), { recursive: true });
await writeFile(join(root, 'plugins/.stepcode-preinstalled'), '["steppage"]');
await writeFile(join(root, 'config.toml'),
  'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "ask"\n[telemetry]\nenabled = false\n');
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  language: 'en', theme: 'light', workspaces: [], autoCheckUpdates: false, autoGenerateSessionTitles: false,
}));
const providerRequests = [];
const waitPrompt = 'Hold the isolated plugin-uninstall acceptance turn.';
const waitReply = 'The isolated turn finished normally.';
let waitStream, waitCalls = 0, allowWaitTurn = false;
const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({
  id: 'removal-wait-fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
  choices: [{ index: 0, delta, finish_reason }],
})}\n\n`;
const messageText = message => typeof message?.content === 'string' ? message.content
  : message?.content?.filter(part => part.type === 'text').map(part => part.text).join('') ?? '';
const fixturePrompt = messages => messageText(messages?.findLast(message => message.role === 'user'
  && !messageText(message).startsWith('<collaboration_mode>')
  && !messageText(message).includes('This is runtime state, not an additional user message.')));
let acceptLoopback, loopbackFailure;
const transport = createServer(async (request, response) => {
  const accept = acceptLoopback;
  let shape;
  if ((allowWaitTurn || accept) && request.method === 'POST' && request.url === '/v1/chat/completions') {
    try {
      const chunks = [];
      let bytes = 0;
      for await (const part of request) {
        bytes += part.length;
        assert.ok(bytes < 8 * 1024 * 1024, 'Fixture provider request is too large');
        chunks.push(part);
      }
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const prompt = fixturePrompt(payload.messages);
      const expectedModel = payload.model === 'fixture' && payload.stream === true;
      shape = { expectedModel, messageRoles: payload.messages?.map(message => message.role), removalPrompt: prompt === waitPrompt };
      if (expectedModel && allowWaitTurn && !waitCalls && prompt === waitPrompt) {
        waitCalls++;
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(chunk({ role: 'assistant', content: 'Fixture turn running. ' }));
        waitStream = response;
        return;
      }
      if (expectedModel && accept?.(payload, response)) return;
    } catch (error) { loopbackFailure = error; }
  } else request.resume();
  providerRequests.push({ method: request.method, path: request.url, ...(shape && { shape }) });
  if (!response.headersSent) response.writeHead(503, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ error: { message: 'Unexpected request to the isolated update fixture.' } }));
});
await new Promise(done => transport.listen(0, '127.0.0.1', done));
await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
  api: 'openai-completions', baseUrl: `http://127.0.0.1:${transport.address().port}/v1`, apiKey: 'fixture-unused',
  models: [{ id: 'fixture', name: 'Offline update fixture', input: ['text'], contextWindow: 32768, maxTokens: 1024 }],
} } }));
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
  DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-personal-steppage.mjs') };
for (const key of Object.keys(env)) if (/^(ELECTRON_RUN_AS_NODE|DESKTOP_DEV_URL|NODE_OPTIONS|STEP|PI_|AI_AGENT)/i.test(key)
  || /(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|COOKIE)$/i.test(key)) delete env[key];

const checks = [], errors = [], screenshots = [];
const operations = [], historyTransitions = [], removals = [];
let app, page, ownerPid, runtimeTransition, windowsOwnership, phase = 'launch', complete = false;
const mark = value => { phase = value; console.log(`Plugin update acceptance: ${value}`); };
const ipc = (method, input) => page.evaluate(({ method, input }) =>
  input === undefined ? window.desktop[method]() : window.desktop[method](input), { method, input });
const mutate = input => ipc('capabilityMutate', input);
const catalog = () => ipc('capabilityCatalog');
const snapshot = () => ipc('snapshot');
const plugin = async () => {
  const installed = (await catalog()).plugins.find(plugin => plugin.id === id);
  assert.ok(installed?.package?.ref, 'The receipt-backed installed package is projected');
  return installed;
};
const installAvailable = async () => {
  const available = (await catalog()).available.find(plugin => plugin.name === id);
  assert.ok(available?.package?.ref);
  await mutate({ action: 'plugin-install', name: id, marketplace: available.marketplace, ref: available.package.ref });
};
const updateInput = async () => {
  const installed = await plugin();
  assert.equal(installed.update?.status, 'available');
  assert.ok(installed.update.ref);
  return { id, ref: installed.package.ref, candidate: installed.update.ref };
};
const until = async (read, accept, label) => {
  const deadline = Date.now() + 60000;
  do {
    if (loopbackFailure) throw loopbackFailure;
    assert.deepEqual(providerRequests, [], 'Session and MCP discovery must not call a provider');
    const value = await read();
    if (accept(value)) return value;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error(label);
};
const currentConfiguration = async () => ipc('pluginConfiguration', { ref: (await plugin()).package.ref });
const defaultValues = { prefix: '', uppercase: false, limit: 160, mode: 'brief' };
const saveConfiguration = async values => {
  const current = await currentConfiguration();
  await ipc('pluginSaveConfiguration', { ref: current.ref, revision: current.revision, values,
    secrets: { key: { action: 'replace', value: secret } } });
};
const assertConfiguration = async (version, values = defaultValues) => {
  const installed = await plugin(), configuration = await currentConfiguration();
  assert.equal(installed.version, version);
  assert.equal(configuration.configured, true);
  assert.deepEqual(configuration.values, values);
  assert.equal(configuration.hasSecret.key, true);
  assert.doesNotMatch(JSON.stringify([installed, configuration]), new RegExp(secret));
  const receipts = JSON.parse(await readFile(join(root, 'desktop-plugins/installations.json'), 'utf8'));
  const receipt = receipts.installations.find(item => item.id === id);
  const binding = JSON.parse(await readFile(join(root, `desktop-plugins/bindings/${receipt.folder}.json`), 'utf8'));
  const saved = JSON.parse(await readFile(join(root,
    `desktop-plugins/settings/${receipt.instance}/${binding.revision}.json`), 'utf8'));
  assert.equal(saved.secrets.key === secret, true, 'The same private secret survives the binding migration');
  assert.deepEqual(saved.values, configuration.values, 'Optional added values are not silently populated');
  return { instance: receipt.instance, folder: receipt.folder, revision: binding.revision };
};
const mcpEnabled = async () => (await catalog()).mcp.find(server => server.name === service)?.enabled;
const identities = value => value.runtimes.map(runtime => ({
  runtimeId: runtime.runtimeId, sessionId: runtime.sessionId,
})).sort((a, b) => a.runtimeId.localeCompare(b.runtimeId));
const pids = () => fixtureRuntimeChildren(ownerPid).sort((a, b) => a - b);
const exists = pid => {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
};
const shot = async (filename, dialogName = 'Plugin update') => {
  await settleLayout(page.getByRole('dialog', { name: dialogName, exact: true }));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false,
    `${filename}: the application does not overflow horizontally`);
  await page.screenshot({ path: join(output, filename), animations: 'disabled' });
  screenshots.push(filename);
};
const launch = async () => {
  app = await electron.launch({
    ...(executablePath ? { executablePath, args: [] } : { args: [entry ?? executionRoot] }),
    cwd: executionRoot, env, timeout: 60000,
  });
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(30000);
  await app.evaluate(({ BrowserWindow, dialog }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive(); window.setSize(1440, 960);
    dialog.showMessageBox = async () => ({ response: 1 });
  });
  ownerPid = await app.evaluate(() => process.pid);
  assert.equal(resolve(await app.evaluate(({ app }) => app.getPath('userData'))), resolve(profile));
  await page.waitForFunction(() => Boolean(window.desktop?.pluginUpdatePreflight));
  await page.waitForFunction(() => Boolean(window.desktop?.pluginRemovalPreflight && window.desktop?.pluginRemovalApply));
  await page.getByRole('button', { name: 'Plugin marketplace', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
};
const historyFixtures = ['background', 'foreground'].map(role => ({
  id: `update-${role}-history`, cwd: join(profile, 'workspaces/independent', `update-${role}-history`),
  name: `${role === 'background' ? 'Background' : 'Foreground'} update history`,
  text: `Persisted offline ${role} history retained across plugin update.`,
}));
const writeHistoryFixtures = async () => {
  await mkdir(join(root, 'sessions'), { recursive: true });
  for (const fixture of historyFixtures) {
    await mkdir(fixture.cwd, { recursive: true });
    const timestamp = new Date().toISOString();
    const lines = [
      { type: 'session', version: 3, id: fixture.id, cwd: fixture.cwd, timestamp },
      { type: 'message', id: `${fixture.id}-user`, parentId: null, timestamp, message: {
        role: 'user', timestamp: Date.now(), content: fixture.text,
      } },
      { type: 'message', id: `${fixture.id}-assistant`, parentId: `${fixture.id}-user`, timestamp, message: {
        role: 'assistant', timestamp: Date.now() + 1, content: [{ type: 'text', text: `Offline fixture: ${fixture.text}` }],
        stopReason: 'stop', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
      } },
      { type: 'session_info', id: `${fixture.id}-name`, parentId: `${fixture.id}-assistant`, timestamp, name: fixture.name },
    ];
    await writeFile(join(root, 'sessions', `${fixture.id}.jsonl`), lines.map(line => JSON.stringify(line)).join('\n') + '\n');
  }
};
const historyEntries = async fixture => (await readFile(join(root, 'sessions', `${fixture.id}.jsonl`), 'utf8'))
  .trim().split('\n').map(line => {
    const entry = JSON.parse(line);
    return { type: entry.type, id: entry.id, parentId: entry.parentId, customType: entry.customType,
      thinkingLevel: entry.thinkingLevel, role: entry.message?.role };
  });

const observeWindowsUpdate = () => app.evaluate((_, runtime) => {
  const childProcess = process.getBuiltinModule('node:child_process');
  const { createInterface } = process.getBuiltinModule('node:readline');
  const { existsSync } = process.getBuiltinModule('node:fs');
  const { join } = process.getBuiltinModule('node:path');
  const admin = join(runtime, 'capability-admin.mjs'), jobScript = join(runtime, 'windows-runtime-job.ps1');
  const observer = globalThis.fixturePluginUpdate = { jobs: {}, verified: [], writes: [], errors: [] };
  const { spawn, execFile } = childProcess;
  const alive = pid => {
    try { process.kill(pid, 0); return true; } catch (error) { if (error.code === 'ESRCH') return false; throw error; }
  };
  // Observe the real OS verification and the actual request sent to the package writer.
  childProcess.execFile = function (file, args, options, callback) {
    if (!Array.isArray(args) || typeof callback !== 'function' || args.at(-3) !== jobScript || args.at(-2) !== '-Verify')
      return execFile.apply(this, arguments);
    return execFile.call(this, file, args, options, function (error, ...rest) {
      if (!error) observer.verified.push(args.at(-1));
      return callback.call(this, error, ...rest);
    });
  };
  childProcess.spawn = function (file, args, options) {
    const child = spawn.apply(this, arguments);
    if (args?.[0] === admin && observer.expectation) {
      const write = child.stdin.write;
      child.stdin.write = function (data, ...rest) {
        try {
          const { type, input } = JSON.parse(data.toString());
          const expected = observer.expectation;
          if (type === 'mutate' && input?.action === 'plugin-update' && input.id === expected.id) {
            observer.writes.push({
              verifiedJobs: [...observer.verified], installedManifestPresent: existsSync(expected.manifest),
              ownerAlive: expected.ownerPids.map(alive), unrelatedAlive: expected.unrelatedPids.map(alive),
            });
          }
        } catch (error) { observer.errors.push(error.code ?? error.name); }
        return write.call(this, data, ...rest);
      };
    }
    const specIndex = args?.indexOf('-Spec'), runtimeId = options?.env?.DFSC_RUNTIME_ID;
    if (!(specIndex >= 0) || !runtimeId) return child;
    const { job } = JSON.parse(Buffer.from(args[specIndex + 1], 'base64').toString('utf8'));
    createInterface({ input: child.stdout }).on('line', line => {
      if (!line.startsWith('{"type":"dfsc_runtime_job",')) return;
      const ack = JSON.parse(line);
      if (ack.job === job) (observer.jobs[runtimeId] ??= []).push({ job, nodePid: ack.pid, supervisorPid: child.pid });
    });
    return child;
  };
}, runtimeRoot);

const windowsMcpChildren = nodePid => {
  assert.ok(Number.isSafeInteger(nodePid) && nodePid > 0);
  const command = `
    Get-CimInstance Win32_Process -Filter 'ParentProcessId = ${nodePid}' |
      Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'fixture-plugin-reload-mcp[.]mjs|server[\\\\/]stdio[.]mjs' } |
      ForEach-Object {
        $role = if ($_.CommandLine -match 'fixture-plugin-reload-mcp[.]mjs') { 'control' } else { 'target' }
        [pscustomobject]@{ role = $role; pid = $_.ProcessId }
      } | ConvertTo-Json -Compress`;
  const rows = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 }).trim();
  return rows ? [].concat(JSON.parse(rows)).sort((a, b) => a.role.localeCompare(b.role)) : [];
};

async function verifyWindowsUpdateOwnership() {
  const local = windowsOwnership = { loopbackRequests: [] };
  const owner = historyFixtures[0], unrelated = historyFixtures[1];
  const control = 'fixture_control';
  mark('stage independent MCP and open unrelated B before installing the target');
  await closeDesktopFixtureAndWait(app);
  app = undefined;
  const controlArgs = [join(desktop, 'scripts/fixture-plugin-reload-mcp.mjs'), 'control',
    join(profile, 'asymmetric-mcp.jsonl'), join(profile, 'unused-release'), join(profile, 'unused-fail')];
  await appendFile(join(root, 'config.toml'), `\n[mcp_servers.${control}]\ncommand = ${JSON.stringify(node)}\nargs = ${JSON.stringify(controlArgs)}\n`);
  await publish('0.5.0');
  await launch();
  assert.ok(!(await snapshot()).runtimeId, 'The fixture must observe both workers from their first launch');
  await observeWindowsUpdate();
  const observe = () => app.evaluate(() => globalThis.fixturePluginUpdate);
  const jobFor = async (runtimeId, count = 1) => (await until(observe, value => value.jobs[runtimeId]?.length === count,
    `Missing Job launch ${count} for the fixture runtime`)).jobs[runtimeId].at(-1);
  const open = async fixture => {
    await page.locator(`[data-reorder-id="${fixture.id}"] > button`).first().click();
    const current = await until(snapshot, value => value.status === 'connected' && value.state?.sessionId === fixture.id,
      `The fixture runtime ${fixture.id} did not connect`);
    assert.ok(JSON.stringify(current.messages).includes(fixture.text), 'The original session history is readable');
    await page.getByText(fixture.text, { exact: true }).first().waitFor();
    return current.runtimeId;
  };
  const summary = (runtimeId, server) => until(() => ipc('summary', runtimeId), value => value.mcp?.some(item =>
    item.name === server && item.status === 'connected'), `MCP ${server} did not connect`);

  const runtimeB = await open(unrelated);
  assert.ok(!(await summary(runtimeB, control)).mcp.some(item => item.name === service));
  const jobB = await jobFor(runtimeB);
  const childrenB = windowsMcpChildren(jobB.nodePid);
  assert.deepEqual(childrenB.map(item => item.role), ['control']);
  assert.deepEqual((await mutate({ action: 'plugin-check-updates' })).failures ?? [], []);
  await installAvailable();
  const savedValues = { ...defaultValues, prefix: 'Preserved config: ', uppercase: true };
  await saveConfiguration(savedValues);
  await mutate({ action: 'mcp-toggle', name: service, enabled: true });
  const installed = await assertConfiguration('0.5.0', savedValues);
  const runtimeA = await open(owner);
  await summary(runtimeA, service);
  await summary(runtimeA, control);
  assert.equal(await open(unrelated), runtimeB);
  assert.deepEqual((await observe()).jobs[runtimeB], [jobB], 'Installing the target did not replace B');
  assert.ok(!(await summary(runtimeB, control)).mcp.some(item => item.name === service), 'B has no target service');
  const jobA = await jobFor(runtimeA);
  const childrenA = windowsMcpChildren(jobA.nodePid);
  assert.deepEqual(childrenA.map(item => item.role), ['control', 'target']);
  const originalIdentities = identities(await snapshot());
  assert.equal(originalIdentities.length, 2);
  const pidSet = ({ nodePid, supervisorPid }, children) => [nodePid, supervisorPid, ...children.map(item => item.pid)];
  const ownerPids = pidSet(jobA, childrenA), unrelatedPids = pidSet(jobB, childrenB);
  assert.ok([...ownerPids, ...unrelatedPids].every(exists));
  const manifest = join(root, 'plugins', installed.folder, 'step.plugin.json');
  const diskState = () => Promise.all([manifest, join(root, 'desktop-plugins/installations.json'),
    join(root, 'desktop-plugins/bindings', `${installed.folder}.json`)].map(path => readFile(path)));
  const originalDisk = await diskState(), originalHistory = await historyEntries(owner);
  local.before = { jobA, jobB, ownerPids, unrelatedPids };
  await app.evaluate((_, expected) => { globalThis.fixturePluginUpdate.expectation = expected; },
    { id, manifest, ownerPids, unrelatedPids });
  await publish('0.6.0');
  assert.deepEqual((await mutate({ action: 'plugin-check-updates' })).failures ?? [], []);
  const currentOwners = report => report.sessions.map(({ runtimeId, sessionId, status }) => ({ runtimeId, sessionId, status }));
  const expectedOwner = [{ runtimeId: runtimeA, sessionId: owner.id, status: 'idle' }];
  const idlePreview = await ipc('pluginUpdatePreflight', await updateInput());
  assert.equal(idlePreview.readiness, 'needs-release');
  assert.deepEqual(currentOwners(idlePreview), expectedOwner);

  const busyPrompt = 'Keep unrelated session B busy in the local fixture.';
  const probePrompt = 'Use the updated local note formatter.';
  const busyText = 'Unrelated fixture turn has finished.', probeText = 'Updated local configuration was consumed.';
  const toolName = `${service}__format_note`;
  const frame = (delta, finish_reason = null) => `data: ${JSON.stringify({
    id: 'update-ownership-fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
    choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`;
  const finish = (response, data) => response.end(`${data}data: [DONE]\n\n`);
  const startStream = response => response.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = async text => {
    const composer = page.locator('.composer-input');
    await composer.fill(text);
    await composer.press('Enter');
  };
  const readTurn = () => {
    if (loopbackFailure) throw loopbackFailure;
    assert.equal(providerRequests.length, 0, 'Unexpected provider request during the ownership fixture');
    return snapshot();
  };
  let finishBusyTurn;
  acceptLoopback = (payload, response) => {
    const { messages, tools } = payload;
    const prompt = fixturePrompt(messages);
    const callNames = tools?.map(tool => tool.function.name) ?? [];
    if (local.loopbackRequests.length === 0 && prompt === busyPrompt) {
      assert.ok(callNames.includes(`${control}__format_note`) && !callNames.includes(toolName));
      local.loopbackRequests.push('unrelated-turn');
      startStream(response);
      response.write(frame({ role: 'assistant', content: 'Unrelated fixture turn still running. ' }));
      finishBusyTurn = () => finish(response, frame({ content: busyText }) + frame({}, 'stop'));
      return true;
    }
    if (local.loopbackRequests.length === 1 && prompt === probePrompt) {
      assert.ok(callNames.includes(toolName), 'Restored A must expose the actual target plugin tool');
      local.loopbackRequests.push('updated-tool-request');
      startStream(response);
      finish(response, frame({ role: 'assistant', tool_calls: [{ index: 0, id: 'verify-owned-config', type: 'function',
        function: { name: toolName, arguments: '{"text":"Mixed notes"}' } }] }) + frame({}, 'tool_calls'));
      return true;
    }
    if (local.loopbackRequests.length === 2 && prompt === probePrompt && messages?.at(-1)?.role === 'tool') {
      assert.equal(messageText(messages.at(-1)), 'Preserved config: MIXED NOTES', 'The updated MCP actually consumed the saved configuration');
      local.loopbackRequests.push('updated-tool-result');
      startStream(response);
      finish(response, frame({ role: 'assistant', content: probeText }) + frame({}, 'stop'));
      return true;
    }
    return false;
  };
  try {
    mark('unrelated B holds a real turn and blocks a package update without releasing either Job');
    await send(busyPrompt);
    await until(readTurn, value => finishBusyTurn && value.runtimeId === runtimeB && value.state?.isStreaming,
      'B did not hold a real active turn');
    const blocked = local.busyPreview = await ipc('pluginUpdatePreflight', await updateInput());
    assert.equal(blocked.readiness, 'blocked');
    assert.ok(blocked.blockers.includes('session-busy'));
    assert.ok(blocked.sessions.some(item => item.runtimeId === runtimeB && item.sessionId === unrelated.id
      && item.status === 'busy' && item.reason === 'shared-runtime-busy'));
    await assert.rejects(ipc('pluginUpdateApply', { token: blocked.token, release: true }), /capability:operation-denied/);
    const refused = local.refusedIdlePreview = await ipc('pluginUpdateApply', { token: idlePreview.token, release: true });
    assert.equal(refused.installation, 'unchanged');
    assert.equal(refused.error, 'capability:session-busy', 'Old consent cannot skip the new unrelated busy turn');
    assert.deepEqual(await diskState(), originalDisk, 'A denied update leaves package, receipt and settings binding byte-identical');
    assert.equal((await plugin()).version, '0.5.0');
    assert.ok([...ownerPids, ...unrelatedPids].every(exists));
    assert.deepEqual((await observe()).writes, []);
    assert.equal((await snapshot()).runtimeId, runtimeB);
    checks.push('a real busy unrelated session denies current and prior update consent without changing package bytes or either Job');
    finishBusyTurn();
    finishBusyTurn = undefined;
    await until(readTurn, value => value.runtimeId === runtimeB && !value.state?.isStreaming
      && JSON.stringify(value.messages).includes(busyText), 'B did not finish its original turn');

    mark('apply A-only update after proven Job release and verify original B and restored A');
    const preview = local.idlePreview = await ipc('pluginUpdatePreflight', await updateInput());
    assert.equal(preview.readiness, 'needs-release');
    assert.deepEqual(currentOwners(preview), expectedOwner);
    const applied = local.applied = await ipc('pluginUpdateApply', { token: preview.token, release: true });
    operations.push(applied);
    assert.equal(applied.id, preview.token);
    assert.equal(applied.installation, 'committed', JSON.stringify(applied));
    assert.equal(applied.phase, 'done', JSON.stringify(applied));
    assert.deepEqual(currentOwners(applied), expectedOwner);
    assert.equal(applied.sessions[0].restoration, 'restored');
    const observed = await observe();
    local.beforeWrite = observed.writes;
    assert.deepEqual(observed.errors, []);
    assert.deepEqual(observed.writes, [{ verifiedJobs: [jobA.job], installedManifestPresent: true,
      ownerAlive: ownerPids.map(() => false), unrelatedAlive: unrelatedPids.map(() => true) }]);
    const restored = await snapshot();
    assert.equal(restored.runtimeId, runtimeB);
    assert.equal(restored.state?.sessionId, unrelated.id);
    assert.ok(JSON.stringify(restored.messages).includes(busyText));
    assert.deepEqual(identities(restored), originalIdentities);
    assert.ok(unrelatedPids.every(exists) && ownerPids.every(pid => !exists(pid)));
    assert.deepEqual(windowsMcpChildren(jobB.nodePid), childrenB);
    assert.deepEqual(observed.jobs[runtimeB], [jobB]);
    assert.ok(!(await summary(runtimeB, control)).mcp.some(item => item.name === service));
    await summary(runtimeA, service);
    const newJob = await jobFor(runtimeA, 2);
    local.after = { jobA: newJob, jobB };
    assert.notEqual(newJob.job, jobA.job);
    assert.notEqual(newJob.nodePid, jobA.nodePid);
    assert.ok(exists(newJob.nodePid) && exists(newJob.supervisorPid));
    const updated = await assertConfiguration('0.6.0', savedValues);
    assert.equal(updated.instance, installed.instance);
    assert.notEqual(updated.revision, installed.revision);
    assert.equal(await open(owner), runtimeA);
    const restoredHistory = await historyEntries(owner);
    for (const item of originalHistory) assert.ok(restoredHistory.some(row => JSON.stringify(row) === JSON.stringify(item)));
    await send(probePrompt);
    await until(readTurn, () => local.loopbackRequests.includes('updated-tool-request'),
      'The restored A runtime did not request its updated tool');
    await page.getByRole('button', { name: 'Approve this call', exact: true }).click();
    await until(readTurn, value => !value.state?.isStreaming && JSON.stringify(value.messages).includes(probeText),
      'The restored A runtime did not complete its real configured MCP call');
    assert.deepEqual(local.loopbackRequests, ['unrelated-turn', 'updated-tool-request', 'updated-tool-result']);
    assert.equal(await open(unrelated), runtimeB);
    assert.deepEqual((await observe()).jobs, { [runtimeB]: [jobB], [runtimeA]: [jobA, newJob] });
    checks.push('only A releases its entire Windows Job before the writer, then restores history and consumes migrated configuration; B keeps its original Job and MCP');
  } finally {
    finishBusyTurn?.();
    acceptLoopback = undefined;
  }
}

try {
  await launch();
  assert.ok(!(await snapshot()).runtimeId, 'The isolated profile starts without a session runtime');

  mark('install legacy package and introduce first configuration through the real update button');
  assert.deepEqual((await mutate({ action: 'marketplace-add', source: pathToFileURL(market).href })).warnings, []);
  await installAvailable();
  assert.equal((await plugin()).package.configurationAvailable, false);
  await mutate({ action: 'mcp-toggle', name: service, enabled: false });
  const oldReceipts = await readFile(join(root, 'desktop-plugins/installations.json'));
  const oldReceipt = JSON.parse(oldReceipts).installations.find(receipt => receipt.id === id);
  const switches = await readFile(join(root, 'config.toml'));
  const legacyPath = join(root, 'legacy-plugin.json'), legacyBytes = JSON.stringify({ key: 'legacy-fixture-private-key' });
  await writeFile(legacyPath, legacyBytes);
  await publish('0.1.0');
  await mutate({ action: 'plugin-check-updates' });
  const first = await ipc('pluginUpdatePreflight', await updateInput());
  assert.equal(first.status, 'compatible');
  assert.equal(first.readiness, 'ready');
  assert.deepEqual(first.changes, [{ code: 'configuration-added' }]);
  assert.deepEqual(await readFile(join(root, 'desktop-plugins/installations.json')), oldReceipts);
  assert.equal((await plugin()).version, '0.0.1');
  await page.getByRole('button', { name: 'Plugin marketplace', exact: true }).click();
  await page.getByRole('region', { name: 'Plugin center', exact: true })
    .getByRole('button', { name: `Update ${name} to v0.1.0`, exact: true }).click();
  const firstUpdateDialog = page.getByRole('dialog', { name: 'Plugin update', exact: true });
  await firstUpdateDialog.getByText('Confirm plugin update', { exact: true }).waitFor();
  assert.match(await firstUpdateDialog.innerText(), /First configuration added/);
  assert.equal((await plugin()).version, '0.0.1', 'Configuration setup changes are explained before installation');
  await firstUpdateDialog.getByRole('button', { name: 'Install update', exact: true }).click();
  const firstApplied = await until(() => ipc('pluginUpdateOperation', { pluginId: id }),
    value => value?.phase === 'done', 'The real update button did not commit the first configuration upgrade');
  await firstUpdateDialog.getByText('New version installed', { exact: true }).waitFor();
  await firstUpdateDialog.getByRole('button', { name: 'Close update details', exact: true }).click();
  operations.push(firstApplied);
  assert.equal(firstApplied.installation, 'committed');
  assert.deepEqual(firstApplied.sessions, []);
  assert.equal((await plugin()).version, '0.1.0');
  const firstConfiguration = await currentConfiguration();
  assert.equal(firstConfiguration.configured, false);
  assert.equal(firstConfiguration.revision, 'unconfigured');
  assert.equal(firstConfiguration.hasSecret.key, false);
  const firstReceipt = JSON.parse(await readFile(join(root, 'desktop-plugins/installations.json'), 'utf8'))
    .installations.find(receipt => receipt.id === id);
  assert.equal(firstReceipt.instance, oldReceipt.instance);
  assert.equal(firstReceipt.source, oldReceipt.source);
  assert.deepEqual(await readFile(join(root, 'config.toml')), switches);
  assert.equal(await readFile(legacyPath, 'utf8'), legacyBytes);
  await assert.rejects(readFile(join(root, 'desktop-plugins/bindings', `${firstReceipt.folder}.json`)), { code: 'ENOENT' });
  assert.ok(!(await snapshot()).runtimeId);
  checks.push('first configuration upgrade uses the real update button, preserves instance, source, disabled service and legacy data, and requires explicit setup');

  mark('configure through the real preload');
  await saveConfiguration(defaultValues);
  await mutate({ action: 'mcp-toggle', name: service, enabled: false });
  const baseline = await assertConfiguration('0.1.0');
  assert.equal(await mcpEnabled(), false);
  checks.push('old package installed and configured through receipt-backed native preload IPC');

  mark('uninstall without runtime still requires native confirmation');
  await page.getByRole('button', { name: `Uninstall ${name}`, exact: true }).click();
  const noOwners = page.getByRole('dialog', { name: 'Uninstall plugin', exact: true });
  await noOwners.getByText('Confirm plugin removal', { exact: true }).waitFor();
  assert.equal(await noOwners.locator('.pc-update-sessions li').count(), 0);
  assert.ok(!(await snapshot()).runtimeId);
  await noOwners.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal((await plugin()).version, '0.1.0');
  await assertConfiguration('0.1.0');
  checks.push('no-owner uninstall opens a destructive confirmation; cancel retains package, configuration and runtime state');

  mark('ready update without runtime and disabled service preservation');
  await publish('0.2.0');
  await mutate({ action: 'plugin-check-updates' });
  const ready = await ipc('pluginUpdatePreflight', await updateInput());
  assert.equal(ready.readiness, 'ready');
  assert.equal(ready.status, 'compatible');
  assert.deepEqual(ready.sessions, []);
  assert.ok(!(await snapshot()).runtimeId);
  assert.equal((await plugin()).version, '0.1.0', 'Preflight never installs the candidate');
  const direct = await ipc('pluginUpdateApply', { token: ready.token, release: false });
  operations.push(direct);
  assert.equal(direct.id, ready.token);
  assert.equal(direct.phase, 'done');
  assert.equal(direct.installation, 'committed');
  assert.equal((await assertConfiguration('0.2.0')).instance, baseline.instance);
  assert.equal(await mcpEnabled(), false, 'An explicitly disabled plugin service remains disabled');
  assert.ok(!(await snapshot()).runtimeId, 'A ready update does not create a worker');
  checks.push('no-runtime ready apply preserves secret, false, empty string, enum choice, installation instance and disabled service');

  mark('real empty-session preview is blocked without interruption');
  await mutate({ action: 'mcp-toggle', name: service, enabled: true });
  await ipc('newIndependentSession');
  const empty = await until(snapshot, value => value.status === 'connected' && value.runtimeId && value.state?.sessionId,
    'The real empty isolated runtime did not connect');
  await until(() => ipc('summary', empty.runtimeId), value => value.mcp?.some(server =>
    server.name === service && server.status === 'connected'), 'The real empty-session MCP consumer did not connect');
  const emptyPids = pids();
  assert.equal(emptyPids.length, 1);
  await publish('0.3.0');
  await mutate({ action: 'plugin-check-updates' });
  const emptyPreview = await ipc('pluginUpdatePreflight', await updateInput());
  assert.equal(emptyPreview.status, 'compatible');
  assert.equal(emptyPreview.readiness, 'blocked');
  assert.ok(emptyPreview.blockers.includes('runtime-history-unavailable'));
  await assert.rejects(ipc('pluginUpdateApply', { token: emptyPreview.token, release: true }), /capability:operation-denied/);
  assert.deepEqual(pids(), emptyPids);
  assert.equal((await snapshot()).runtimeId, empty.runtimeId);
  assert.equal((await plugin()).version, '0.2.0');
  checks.push('a real unpersisted empty session is blocked during read-only preflight, without changing its PID or installed version');

  mark('load explicit persisted offline JSONL acceptance histories');
  await closeDesktopFixtureAndWait(app);
  app = undefined;
  await writeHistoryFixtures();
  await launch();
  for (const fixture of historyFixtures) {
    await ipc('navigateSession', fixture.id);
    const loaded = await until(snapshot, value => value.status === 'connected' && value.state?.sessionId === fixture.id,
      `The real ${fixture.id} runtime did not connect`);
    assert.ok(JSON.stringify(loaded.messages).includes(fixture.text), 'The explicit offline transcript is loaded by the real runtime');
  }
  const before = await snapshot();
  assert.equal(before.state.sessionId, historyFixtures[1].id);
  assert.equal(before.runtimes.length, 2);
  for (const runtime of before.runtimes)
    await until(() => ipc('summary', runtime.runtimeId), value => value.mcp?.some(server =>
      server.name === service && server.status === 'connected'), 'A real MCP consumer did not connect');
  assert.equal(before.state.model.provider, 'fixture');
  const beforePids = pids(), beforeIdentities = identities(before);
  runtimeTransition = { ownerPid, beforePids, identities: beforeIdentities,
    activeRuntimeId: before.runtimeId, activeSessionId: before.state.sessionId };
  assert.equal(beforePids.length, 2, 'Exactly the two isolated chat runtimes are owned by this fixture');
  assert.ok(before.runtimes.some(runtime => runtime.sessionId === historyFixtures[0].id));

  mark('read-only needs-release preview, native UI and cancel');
  const preview = await ipc('pluginUpdatePreflight', await updateInput());
  assert.equal(preview.status, 'compatible');
  assert.equal(preview.readiness, 'needs-release');
  assert.equal(preview.sessions.length, 2);
  assert.ok(preview.sessions.every(session => session.status === 'idle'));
  assert.deepEqual(preview.sessions.map(({ runtimeId, sessionId }) => ({ runtimeId, sessionId }))
    .sort((a, b) => a.runtimeId.localeCompare(b.runtimeId)), beforeIdentities);
  await page.getByRole('button', { name: 'Plugin marketplace', exact: true }).click();
  const center = page.getByRole('region', { name: 'Plugin center', exact: true });
  await center.getByRole('button', { name: `Update ${name} to v0.3.0`, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Plugin update', exact: true });
  await dialog.getByText('Sessions need to release this plugin', { exact: true }).waitFor();
  assert.equal(await dialog.locator('.pc-update-sessions li').count(), 2);
  for (const [theme, width] of [['light', 1440], ['dark', 1440], ['dark', 640]]) {
    await ipc('preferences', { theme });
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 960), width);
    await shot(`needs-release-${theme}-${width}.png`);
  }
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal((await plugin()).version, '0.2.0');
  assert.deepEqual(pids(), beforePids, 'Preflight and UI cancellation leave every process untouched');
  const cancelled = await snapshot();
  assert.equal(cancelled.runtimeId, before.runtimeId);
  assert.deepEqual(identities(cancelled), beforeIdentities);
  await assertConfiguration('0.2.0');
  checks.push('needs-release preview identifies both real idle consumers; native light/dark/narrow dialog and cancel are read-only');

  mark('release and restore real runtimes without changing active conversation');
  for (const fixture of historyFixtures)
    historyTransitions.push({ sessionId: fixture.id, before: await historyEntries(fixture) });
  const applied = await ipc('pluginUpdateApply', { token: preview.token, release: true });
  operations.push(applied);
  for (const [index, fixture] of historyFixtures.entries())
    historyTransitions[index].after = await historyEntries(fixture);
  assert.equal(applied.id, preview.token);
  assert.equal(applied.installation, 'committed', JSON.stringify(applied));
  assert.equal(applied.phase, 'done', JSON.stringify(applied));
  assert.ok(applied.sessions.every(session => session.restoration === 'restored'));
  await until(async () => beforePids.every(pid => !exists(pid)), Boolean, 'An old runtime process survived update release');
  const restored = await snapshot();
  assert.equal(restored.runtimeId, before.runtimeId, 'Restoring a background worker does not steal the active selection');
  assert.equal(restored.state.sessionId, before.state.sessionId);
  assert.ok(JSON.stringify(restored.messages).includes(historyFixtures[1].text));
  assert.deepEqual(identities(restored), beforeIdentities, 'All original session and runtime identities survive');
  const restoredPids = pids();
  runtimeTransition.restoredPids = restoredPids;
  assert.equal(restoredPids.length, 2);
  assert.ok(restoredPids.every(pid => !beforePids.includes(pid)));
  assert.equal((await assertConfiguration('0.3.0')).instance, baseline.instance);
  assert.equal(await mcpEnabled(), true);
  for (const runtime of restored.runtimes)
    await until(() => ipc('summary', runtime.runtimeId), value => value.mcp?.some(server =>
      server.name === service && server.status === 'connected'), 'A restored MCP consumer did not reconnect');
  for (const fixture of historyFixtures) {
    await ipc('navigateSession', fixture.id);
    const inspected = await snapshot();
    assert.ok(JSON.stringify(inspected.messages).includes(fixture.text), 'Both persisted transcripts remain available after restoration');
  }
  assert.equal((await snapshot()).runtimeId, before.runtimeId);
  checks.push('release apply terminates both old real worker PIDs, reconnects MCP and preserves foreground/background history, runtime and session IDs');

  mark('incompatible multi-change update remains blocked');
  await publish('0.4.0');
  await mutate({ action: 'plugin-check-updates' });
  const blocked = await ipc('pluginUpdatePreflight', await updateInput());
  assert.equal(blocked.readiness, 'blocked');
  assert.notEqual(blocked.status, 'compatible');
  for (const code of ['default-changed', 'type-changed', 'option-removed', 'input-required'])
    assert.ok(blocked.changes.some(change => change.code === code), `The preview retains the ${code} reason`);
  await assert.rejects(ipc('pluginUpdateApply', { token: blocked.token, release: true }), /capability:operation-denied/);
  assert.equal((await plugin()).version, '0.3.0');
  assert.deepEqual(pids(), restoredPids);
  await assertConfiguration('0.3.0');
  await ipc('preferences', { theme: 'light' });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960));
  await page.reload();
  await page.getByRole('button', { name: 'Plugin marketplace', exact: true }).click();
  await page.getByRole('region', { name: 'Plugin center', exact: true })
    .getByRole('button', { name: `Update ${name} to v0.4.0`, exact: true }).click();
  await page.getByRole('dialog', { name: 'Plugin update', exact: true }).waitFor();
  assert.equal(await page.getByRole('dialog', { name: 'Plugin update', exact: true })
    .getByRole('button', { name: 'Restart affected sessions and update', exact: true }).count(), 0);
  await shot('blocked-multiple-changes-light-1440.png');
  checks.push('incompatible default, type, enum removal and required-field changes are all reported; native apply is rejected without stopping a worker');

  await page.getByRole('dialog', { name: 'Plugin update', exact: true })
    .getByRole('button', { name: 'Cancel', exact: true }).click();
  mark('real uninstall confirmation, direct session navigation and read-only cancel');
  const removalInput = { id, ref: (await plugin()).package.ref };
  const removalPreview = await ipc('pluginRemovalPreflight', removalInput);
  assert.equal(removalPreview.readiness, 'needs-release');
  assert.equal(removalPreview.sessions.length, 2);
  await assert.rejects(ipc('pluginRemovalApply', { token: removalPreview.token, release: false }), /operation-denied/);
  assert.deepEqual(pids(), restoredPids);
  const beforeRemoval = await snapshot(), beforeRemovalIdentities = identities(beforeRemoval);
  const removalHistory = await Promise.all(historyFixtures.map(historyEntries));
  await page.getByRole('button', { name: `Uninstall ${name}`, exact: true }).click();
  const uninstall = page.getByRole('dialog', { name: 'Uninstall plugin', exact: true });
  await uninstall.getByText('Sessions need to release this plugin', { exact: true }).waitFor();
  assert.equal(await uninstall.locator('.pc-update-sessions li').count(), 2);
  for (const [theme, width] of [['light', 1440], ['dark', 640]]) {
    await ipc('preferences', { theme });
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 960), width);
    await shot(`uninstall-${theme}-${width}.png`, 'Uninstall plugin');
  }
  await uninstall.locator('summary').click();
  await uninstall.getByRole('button', { name: `View session ${historyFixtures[0].name}`, exact: true }).click();
  await until(snapshot, value => value.state?.sessionId === historyFixtures[0].id,
    'The uninstall dialog did not navigate directly to the owning session');
  await ipc('navigateSession', historyFixtures[1].id);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960));
  await page.getByRole('button', { name: 'Plugin marketplace', exact: true }).click();
  await page.getByRole('button', { name: `Uninstall ${name}`, exact: true }).click();
  await uninstall.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.deepEqual(pids(), restoredPids);
  assert.equal((await plugin()).version, '0.3.0');
  assert.deepEqual(identities(await snapshot()), beforeRemovalIdentities);
  await assertConfiguration('0.3.0');
  checks.push('real uninstall confirmation lists both owners; navigation opens the exact session and cancel leaves processes and installation unchanged');

  mark('real busy-and-idle owners: schedule, close, reopen and cancel without interrupting either worker');
  allowWaitTurn = true;
  await page.evaluate(({ message, runtimeId }) => window.desktop.command('prompt', { message }, runtimeId),
    { message: waitPrompt, runtimeId: beforeRemoval.runtimeId });
  await until(snapshot, value => waitCalls === 1 && value.state?.isStreaming === true,
    'The isolated fixture did not enter a real streaming turn');
  const waitConsent = async () => {
    await page.getByRole('button', { name: `Uninstall ${name}`, exact: true }).click();
    await uninstall.getByText('Sessions are still busy', { exact: true }).waitFor();
    assert.equal(await uninstall.locator('.pc-update-sessions li').count(), 2);
    assert.equal(await uninstall.getByRole('button', { name: 'Check again', exact: true }).count(), 0);
    await uninstall.getByRole('button', { name: 'Uninstall when idle', exact: true }).click();
    await uninstall.getByText('Waiting for sessions to be idle', { exact: true }).waitFor();
  };
  await waitConsent();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(640, 960));
  await shot('uninstall-waiting-dark-640.png', 'Uninstall plugin');
  await uninstall.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: `View removal progress for ${name}`, exact: true }).click();
  await uninstall.getByRole('button', { name: 'Cancel uninstall', exact: true }).click();
  await uninstall.getByText('Uninstall cancelled', { exact: true }).waitFor();
  await uninstall.getByRole('button', { name: 'Close', exact: true }).click();
  assert.deepEqual(pids(), restoredPids);
  assert.ok((await snapshot()).state.isStreaming);
  assert.equal((await plugin()).version, '0.3.0');
  assert.equal((await ipc('pluginRemovalOperation', { pluginId: id })).phase, 'cancelled');
  await assert.rejects(access(join(root, 'desktop-plugins/removal-operation.json')), { code: 'ENOENT' });
  checks.push('known busy owner offers one scheduled uninstall, progress can be reopened, and cancellation changes neither workers nor plugin files');

  mark('wait confirmation completes uninstall and restores both sessions after the real turn ends');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960));
  await waitConsent();
  const waiting = await ipc('pluginRemovalOperation', { pluginId: id });
  assert.equal(waiting.phase, 'waiting');
  await uninstall.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  assert.deepEqual(pids(), restoredPids);
  assert.equal((await plugin()).version, '0.3.0');
  assert.ok(waitStream && !waitStream.destroyed, 'The model stream was not interrupted while waiting');
  waitStream.end(chunk({ content: waitReply }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  allowWaitTurn = false;
  const removed = await until(() => ipc('pluginRemovalOperation', { pluginId: id }),
    value => value?.id === waiting.id && ['done', 'attention'].includes(value.phase), 'The scheduled uninstall did not finish');
  removals.push(removed);
  assert.equal(removed.installation, 'committed', JSON.stringify(removed));
  assert.equal(removed.phase, 'done', JSON.stringify(removed));
  const removalNotice = page.locator('.pc-reload-notice').getByText(`${name} uninstalled`, { exact: true });
  await Promise.all([
    removalNotice.waitFor(),
    page.getByRole('button', { name: 'Plugin marketplace', exact: true }).click(),
  ]);
  await uninstall.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: `Uninstall ${name}`, exact: true }).waitFor({ state: 'hidden' });
  assert.equal(removed.sessions.length, 2);
  assert.ok(removed.sessions.every(session => session.restoration === 'restored'));
  assert.ok(!(await catalog()).plugins.some(plugin => plugin.id === id));
  await assert.rejects(access(join(root, 'plugins', baseline.folder)), { code: 'ENOENT' });
  const receiptsAfterRemoval = JSON.parse(await readFile(join(root, 'desktop-plugins/installations.json'), 'utf8'));
  assert.ok(!receiptsAfterRemoval.installations.some(receipt => receipt.id === id));
  await until(async () => restoredPids.every(pid => !exists(pid)), Boolean,
    'An old runtime process survived uninstall release');
  const afterRemoval = await snapshot(), afterRemovalPids = pids();
  assert.equal(afterRemoval.runtimeId, beforeRemoval.runtimeId);
  assert.equal(afterRemoval.state.sessionId, beforeRemoval.state.sessionId);
  assert.deepEqual(identities(afterRemoval), beforeRemovalIdentities);
  assert.ok(JSON.stringify(afterRemoval.messages).includes(waitReply), 'The model turn finished and its reply survived automatic removal');
  assert.equal(afterRemovalPids.length, 2);
  assert.ok(afterRemovalPids.every(pid => !restoredPids.includes(pid)));
  for (const [index, fixture] of historyFixtures.entries()) {
    await ipc('navigateSession', fixture.id);
    assert.ok(JSON.stringify((await snapshot()).messages).includes(fixture.text));
    const entries = await historyEntries(fixture);
    for (const entry of removalHistory[index])
      assert.ok(entries.some(candidate => JSON.stringify(candidate) === JSON.stringify(entry)),
        'Uninstall preserves every existing history entry');
  }
  for (const runtime of afterRemoval.runtimes) {
    const summary = await ipc('summary', runtime.runtimeId);
    assert.ok(!summary.mcp?.some(server => server.name === service));
  }
  await assert.rejects(ipc('pluginRemovalApply', { token: removed.id, release: true }), /stale/);
  checks.push('after the fixture turn finishes, real scheduled uninstall commits without a second click, replaces both worker PIDs, preserves session history and removes its MCP');

  mark('no-owner uninstall commits without restarting unrelated runtimes');
  await installAvailable();
  await page.reload();
  await page.getByRole('button', { name: 'Plugin marketplace', exact: true }).click();
  await page.getByRole('button', { name: `Uninstall ${name}`, exact: true }).click();
  await uninstall.getByText('Confirm plugin removal', { exact: true }).waitFor();
  assert.equal(await uninstall.locator('.pc-update-sessions li').count(), 0);
  await uninstall.getByRole('button', { name: 'Uninstall plugin', exact: true }).click();
  await uninstall.getByText('Plugin uninstalled', { exact: true }).waitFor({ timeout: 60000 });
  const unownedRemoval = await ipc('pluginRemovalOperation', { pluginId: id });
  removals.push(unownedRemoval);
  assert.equal(unownedRemoval.phase, 'done', JSON.stringify(unownedRemoval));
  assert.equal(unownedRemoval.installation, 'committed');
  assert.deepEqual(unownedRemoval.sessions, []);
  assert.deepEqual(pids(), afterRemovalPids);
  assert.ok(!(await catalog()).plugins.some(plugin => plugin.id === id));
  checks.push('confirmed no-owner uninstall commits with no release, leaving both unrelated live runtimes untouched');
  await uninstall.getByRole('button', { name: 'Close', exact: true }).click();
  if (process.platform === 'win32') await verifyWindowsUpdateOwnership();
  else await installAvailable();

  mark('an explicitly seeded interrupted journal survives restart without replaying removal');
  const interruptedVersion = (await plugin()).version;
  await closeDesktopFixtureAndWait(app);
  app = undefined;
  const interrupted = { id: 'offline-interrupted-removal-fixture', pluginId: id, version: interruptedVersion,
    phase: 'applying', installation: 'unchanged', sessions: [], warnings: [] };
  await writeFile(join(root, 'desktop-plugins/removal-operation.json'), JSON.stringify({ version: 1, operation: interrupted }));
  const retainedReceipt = await readFile(join(root, 'desktop-plugins/installations.json'));
  await launch();
  await page.getByRole('button', { name: 'Plugin marketplace', exact: true }).click();
  await page.getByRole('button', { name: `Uninstall ${name}`, exact: true }).click();
  const recoveredDialog = page.getByRole('dialog', { name: 'Uninstall plugin', exact: true });
  await recoveredDialog.getByText('Removal outcome needs review', { exact: true }).waitFor();
  assert.equal(await recoveredDialog.getByRole('button', { name: 'Release sessions and uninstall', exact: true }).count(), 0);
  assert.equal(await recoveredDialog.getByRole('button', { name: 'Uninstall plugin', exact: true }).count(), 0);
  assert.equal(await recoveredDialog.getByRole('button', { name: 'Check again', exact: true }).count(), 0);
  assert.equal((await plugin()).version, interruptedVersion);
  assert.deepEqual(await readFile(join(root, 'desktop-plugins/installations.json')), retainedReceipt);
  const recovered = await ipc('pluginRemovalOperation', { pluginId: id });
  removals.push(recovered);
  assert.equal(recovered.id, interrupted.id);
  assert.equal(recovered.installation, 'unknown');
  assert.equal(recovered.phase, 'attention');
  await assert.rejects(ipc('pluginRemovalApply', { token: interrupted.id, release: true }), /stale/);
  await shot('uninstall-interrupted-after-restart.png', 'Uninstall plugin');
  checks.push('an explicitly seeded interrupted removal record becomes unknown after restart; the real renderer offers review without reusing consent or deleting the installed fixture');

  if (loopbackFailure) throw loopbackFailure;
  assert.deepEqual(providerRequests, []);
  assert.deepEqual(errors, []);
  complete = true;
} catch (error) {
  await page?.screenshot({ path: join(output, 'failure.png'), animations: 'disabled' }).catch(() => {});
  throw error;
} finally {
  waitStream?.destroy();
  if (app) await closeDesktopFixtureAndWait(app);
  transport.closeAllConnections();
  await new Promise(done => transport.close(done));
  await writeFile(join(output, 'acceptance.json'), JSON.stringify({
    complete, phase, entry: executablePath ?? entry ?? executionRoot, executionRoot, profile,
    realMainAndPreload: true, realRenderer: true, realRuntime: true,
    providerRequests: providerRequests.length + waitCalls + (windowsOwnership?.loopbackRequests.length ?? 0),
    unexpectedProviderRequests: providerRequests.length, checks, screenshots, pageErrors: errors,
    isolatedWaitFixtureRequests: waitCalls,
    operations, removals, runtimeTransition, windowsOwnership, historyTransitions,
    historyFixtures: historyFixtures.map(({ id, name }) => ({ id, name, kind: 'explicit-offline-jsonl-acceptance-fixture' })),
    scope: 'Isolated local Git marketplace and offline model fixture. No personal profile, real provider, public market or installer lifecycle acceptance.',
  }, null, 2) + '\n');
}
console.log(`Production Electron plugin update/removal acceptance passed: ${checks.length} checks; `
  + `${waitCalls + (windowsOwnership?.loopbackRequests.length ?? 0)} expected loopback requests and zero unexpected provider requests.`);
console.log(output);
