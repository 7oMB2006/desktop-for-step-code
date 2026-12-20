import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { mkdtemp } from './test-profile.mjs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { finalizeCapabilityDiagnostics } from './capability-diagnostics-finalize.mjs';
import { pollCapabilityDiagnostic as poll, readJsonDuringRefresh,
  waitForNewCapabilityDiagnostic } from './capability-diagnostics-fixture.mjs';

const desktop = resolve('.');
const require = createRequire(join(desktop, 'package.json'));
const { _electron: electron } = require('playwright');
const output = resolve(process.env.DESKTOP_DIAGNOSTICS_OUTPUT ?? 'test-results/capability-diagnostics');
const executablePath = process.env.DESKTOP_VERIFY_EXE;
const isBackground = !process.env.DESKTOP_ACCEPTANCE_MODE || process.env.DESKTOP_ACCEPTANCE_MODE === 'background';
const stepAudioPackages = [process.env.DESKTOP_DIAGNOSTICS_STEPAUDIO_031, process.env.DESKTOP_DIAGNOSTICS_STEPAUDIO_032];
if (stepAudioPackages.some(Boolean))
  assert.ok(process.platform === 'win32' && stepAudioPackages.every(path => path && isAbsolute(path)),
    'Provide both immutable StepAudio package paths to verify a Windows upgrade');
const profile = await mkdtemp(join(tmpdir(), 'dfsc-capability-diagnostics-'));
const root = join(profile, 'step-runtime');
await mkdir(root);
await mkdir(output, { recursive: true });
await writeFile(join(output, 'results.json'), `${JSON.stringify({ passed: false, cleanupConfirmed: false, phase: 'running' })}\n`);
const marketSource = join(profile, 'theme-marketplace');
await cp(resolve('../theme-marketplace'), marketSource, { recursive: true, dereference: true });
// The shipped theme has no README; document-read acceptance needs an explicit fixture.
const guideHeading = 'Offline diagnostics theme guide';
await writeFile(join(marketSource, 'plugins/stellar-cruise/README.md'),
  `# ${guideHeading}\n\nFixture documentation for Remote-bound theme management.\n`);
// Preserve fixture bytes independently of the machine's Git line-ending policy.
await writeFile(join(marketSource, '.gitattributes'), '* -text\n');
const git = (...args) => execFileSync('git', args, { cwd: marketSource, encoding: 'utf8', stdio: 'pipe' });
git('init', '--quiet');
git('add', '--', '.');
const commitMarket = () => git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
  '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-am', 'Offline market revision');
commitMarket();
const executableId = 'diagnostic-executable';
const executableSource = join(marketSource, 'plugins', executableId);
const executableRoot = join(root, 'plugins', executableId);
const executableCommand = 'commands/diagnostic-never-invoke.md';
await mkdir(join(executableSource, 'commands'), { recursive: true });
await writeFile(join(executableSource, 'step.plugin.json'), JSON.stringify({
  id: executableId, name: 'Offline executable fixture', version: '1.0.0',
  skills: [], agents: [], commands: ['commands'], mcpServers: {},
}));
await writeFile(join(executableSource, executableCommand),
  '---\ndescription: Offline diagnostics only; never invoke.\n---\nNo executable action is authorized.\n');
const executableMarketPath = join(marketSource, '.step-plugin/marketplace.json');
const executableMarket = JSON.parse(await readFile(executableMarketPath, 'utf8'));
executableMarket.plugins.push({ name: executableId, source: `./plugins/${executableId}`,
  description: 'Offline command-only executable fixture' });
await writeFile(executableMarketPath, JSON.stringify(executableMarket));
git('add', '--', '.step-plugin/marketplace.json', `plugins/${executableId}`);
commitMarket();
const mcpHelper = join(profile, 'mcp-fixture.mjs');
await writeFile(mcpHelper, `
import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  const result = request.method === 'initialize' ? {
    protocolVersion: request.params.protocolVersion, capabilities: { tools: {} },
    serverInfo: { name: 'offline-diagnostics', version: '1.0.0' },
  } : request.method === 'tools/list' ? { tools: [] } : {};
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
});
`);
const remoteHelper = join(profile, 'remote-fixture.mjs');
await writeFile(remoteHelper, `
import { createInterface } from 'node:readline';
let bindingId;
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
const event = (kind, fields = {}) => send({ type: 'remote_channel', kind, bindingId, ...fields });
createInterface({ input: process.stdin }).on('line', line => {
  const value = JSON.parse(line);
  if (value.type === 'connect') event('connected', { botName: 'Offline diagnostics' });
  if (value.type === 'arm') event('candidate', { armId: value.armId, candidateId: 'fixture-candidate' });
  if (value.type === 'bind') {
    bindingId = value.bindingId;
    send({ type: 'fixture_binding', bindingId });
  }
  if (value.type === 'sessionScope') send({ type: 'fixture_scope',
    bindingId: value.bindingId, sessionKey: value.sessionKey, active: value.active });
  if (value.type === 'fixture-input') {
    event('input', { id: value.messageId ?? 'offline-remote-input', text: value.text ?? 'Offline guard check.' }); return;
  }
  if (value.type === 'card') send({ type: 'fixture_card',
    bindingId: value.bindingId, key: value.key, title: value.title, text: value.text });
  const data = value.type === 'snapshot' ? {
    identity: { botId: 'fixture-bot', credentials: { appId: 'fixture-app', appSecret: 'fixture-only', brand: 'feishu' } },
    peer: bindingId ? { actor: 'fixture-human', chat: 'fixture-chat' } : undefined,
  } : undefined;
  send({ type: 'response', id: value.id, success: true, data });
});
`);
const streams = new Set();
let modelRequests = 0;
const chunk = delta => `data: ${JSON.stringify({
  id: 'offline-guard-check', object: 'chat.completion.chunk', created: 1, model: 'fixture',
  choices: [{ index: 0, delta, finish_reason: null }],
})}\n\n`;
const server = createServer(async (req, res) => {
  for await (const _part of req) {}
  modelRequests++;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(chunk({ role: 'assistant', content: 'Offline guard check is running.' }));
  streams.add(res);
  res.on('close', () => streams.delete(res));
});
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
  GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
for (const name of ['DESKTOP_DEV_URL', 'ELECTRON_RUN_AS_NODE', 'STEP_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_CONFIG_DIR'])
  delete env[name];
let app, page, mainWindow, holder, operationError, result, remoteIdentity;
const errors = [], checks = [], diagnostics = [];
const ownedPids = new Set();
const blockedRemoteText = 'Remote input during capability management must not run.';
const catalog = () => page.evaluate(() => window.desktop.capabilityCatalog());
const mutate = input => page.evaluate(input => window.desktop.capabilityMutate(input), input);
const executableReceipt = async () => JSON.parse(await readFile(
  join(root, 'desktop-plugins/installations.json'), 'utf8')).installations.find(item => item.id === executableId);
const confirm = () => page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
const confirmThemeInstall = async () => {
  const dialog = page.getByRole('dialog', { name: '安装 星辰巡航？', exact: true });
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /不提供恶意插件沙箱/);
  await dialog.getByRole('button', { name: '安装插件', exact: true }).click();
};
const confirmThemeRemoval = async () => {
  const dialog = page.getByRole('dialog', { name: '卸载插件', exact: true });
  await dialog.getByText('确认卸载插件', { exact: true }).waitFor();
  assert.equal(await dialog.locator('.pc-update-sessions li').count(), 0,
    'A data-only theme must not release a streaming or Remote-bound worker');
  await dialog.getByRole('button', { name: '卸载插件', exact: true }).click();
  await dialog.getByText('插件已卸载', { exact: true }).waitFor();
  const operation = await page.evaluate(() => window.desktop.pluginRemovalOperation({ pluginId: 'stellar-cruise' }));
  assert.equal(operation.phase, 'done');
  assert.equal(operation.installation, 'committed');
  assert.deepEqual(operation.sessions, []);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
};
// Backend completion can precede perform's catalog refresh, selection change, and pending reset.
const waitForUiReady = (control, description) => poll(async () =>
  await control.isVisible() && await control.isEnabled()
    && (await page.locator('.plugin-center .cap-pending').count()) === 0,
  ready => ready, description);
const diagnosticIdOf = text => /(?:诊断编号：|diagnostic:)([a-f0-9]{12})/u.exec(text)?.[1];
const openPluginMessages = async () => {
  const dialog = page.getByRole('dialog', { name: '插件消息', exact: true });
  if (!await dialog.isVisible()) await page.getByRole('button', { name: '插件消息', exact: true }).click();
  return dialog;
};
const screenshot = async name => {
  const path = join(output, name);
  if (!isBackground) return page.screenshot({ path });
  const png = await mainWindow.evaluate(async window => {
    const image = await window.webContents.capturePage(undefined, { stayHidden: true });
    if (image.isEmpty()) throw new Error('Capability diagnostics screenshot is empty');
    return image.toPNG().toString('base64');
  });
  await writeFile(path, Buffer.from(png, 'base64'));
};
const readDiagnostic = async (expectedCode, expectedPhase, text, gitExitCode) => {
  const diagnosticId = diagnosticIdOf(text);
  assert.ok(diagnosticId, text);
  const logs = await Promise.all((await readdir(join(profile, 'logs'))).filter(name => name.endsWith('.log'))
    .map(name => readFile(join(profile, 'logs', name), 'utf8')));
  const record = logs.find(content => content.includes(`diagnosticId: ${diagnosticId}`));
  assert.ok(record, `Missing local diagnostic ${diagnosticId}`);
  assert.match(record, new RegExp(`code: ${expectedCode}`));
  assert.match(record, new RegExp(`operationPhase: ${expectedPhase}`));
  assert.doesNotMatch(record, /fixture-only|Offline guard check|apiKey|Bearer |private-missing-git-source/);
  if (gitExitCode !== undefined) {
    assert.match(record, /^operation: marketplace-refresh$/mu);
    assert.match(record, new RegExp(`^gitExitCode: ${gitExitCode}$`, 'mu'));
    assert.match(record, /^elapsedMs: \d+$/mu);
    assert.doesNotMatch(record, /stderr:|stdout:|fatal:|remoteUrl:|env:/);
  }
  diagnostics.push({ diagnosticId, text, phase: expectedPhase, ...(gitExitCode !== undefined ? {
    gitExitCode, elapsedMs: Number(/^elapsedMs: (\d+)$/mu.exec(record)[1]),
  } : {}) });
};
const expectUiDiagnostic = async (perform, code, gitExitCode) => {
  const alert = page.locator('.plugin-center .pc-messages-popover .cap-error');
  const currentId = async () => diagnosticIdOf((await alert.allTextContents())[0] ?? '');
  const nextId = await waitForNewCapabilityDiagnostic(currentId, perform, `new ${code} diagnostic`);
  await page.locator('.pc-messages-trigger[data-level=error]').waitFor();
  const dialog = await openPluginMessages();
  const nextAlert = dialog.locator('.cap-error').filter({ hasText: nextId });
  await nextAlert.waitFor({ timeout: 30000 });
  await readDiagnostic(code, 'mutation', await nextAlert.innerText(), gitExitCode);
  await dialog.getByRole('button', { name: '关闭插件消息', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
};
const expectBackendRefusal = async input => {
  let refusal;
  try { await mutate(input); }
  catch (error) { refusal = error.message; }
  assert.ok(refusal, 'The streaming Remote-bound runtime must refuse executable plugin removal');
  await readDiagnostic('session-busy', 'idle-check', refusal);
};
const releaseMutationHold = async () => {
  if (!app) return;
  await app.evaluate(() => {
    const hold = globalThis.diagnosticMutationHold;
    globalThis.diagnosticMutationHold = undefined;
    hold?.release?.();
  });
};
const remoteState = () => page.evaluate(() => window.desktop.remoteState());
const scopeEvents = () => app.evaluate(() => globalThis.diagnosticRemoteScopes);
const assertRemoteRetained = async runtimeId => {
  const state = await remoteState();
  const { summary, runtime } = await page.evaluate(async id => {
    const summary = await window.desktop.summary(id);
    const snapshot = await window.desktop.snapshot();
    return { summary, runtime: snapshot.runtimes?.find(runtime => runtime.runtimeId === id) };
  }, runtimeId);
  assert.ok(runtime, 'The Remote peer must remain resident');
  assert.equal(runtime.sessionId, summary.sessionId);
  assert.equal(state.status, 'connected');
  assert.equal(state.binding?.runtimeId, runtimeId);
  assert.equal(state.binding?.sessionId, summary.sessionId);
  assert.equal(state.sharing.some(session => session.runtimeId === runtimeId), true);
  const transport = await app.evaluate((_, { sessionId, capture }) => {
    const records = globalThis.diagnosticNatives.filter(record => record.sessionId === sessionId);
    const native = records.at(-1), remote = globalThis.diagnosticRemote;
    if (capture) globalThis.diagnosticExpectedChildren = { native: native?.child, remote };
    return {
      nativeGeneration: native?.generation, nativePid: native?.pid, supervisorPid: native?.supervisorPid,
      remotePid: remote?.pid, bindingIds: globalThis.diagnosticBindingIds,
      nativeAlive: Boolean(native && native.child.exitCode === null && native.child.signalCode === null),
      remoteAlive: Boolean(remote && remote.exitCode === null && remote.signalCode === null),
      sameNativeObject: native?.child === globalThis.diagnosticExpectedChildren?.native,
      sameRemoteObject: remote === globalThis.diagnosticExpectedChildren?.remote,
      permission: native?.permission,
    };
  }, { sessionId: summary.sessionId, capture: !remoteIdentity });
  assert.ok(summary.sessionId && transport.nativePid && transport.remotePid);
  ownedPids.add(transport.nativePid);
  if (transport.supervisorPid) ownedPids.add(transport.supervisorPid);
  ownedPids.add(transport.remotePid);
  assert.equal(transport.nativeAlive, true);
  assert.equal(transport.remoteAlive, true);
  assert.equal(transport.sameNativeObject, true);
  assert.equal(transport.sameRemoteObject, true);
  assert.equal(transport.bindingIds.length, 1, 'No silent Remote rebind');
  assert.ok(transport.bindingIds[0]);
  assert.match(transport.permission, /^Mode: (?:Ask|Approve for Me|Full Access)$/u);
  assert.equal(summary.status?.provider, 'fixture');
  assert.equal(summary.status?.model, 'fixture');
  const identity = {
    runtimeId, sessionId: summary.sessionId, model: { id: summary.status?.model, provider: summary.status?.provider },
    binding: { sessionId: state.binding.sessionId, runtimeId: state.binding.runtimeId, workspace: state.binding.workspace },
    sharing: state.sharing.map(session => ({
      runtimeId: session.runtimeId, sessionId: session.sessionId, workspace: session.workspace,
    })).sort((a, b) => a.sessionId.localeCompare(b.sessionId)),
    approvalReady: state.approvalReady, transport,
  };
  if (!remoteIdentity) remoteIdentity = identity;
  else assert.deepEqual(identity, remoteIdentity);
  await page.evaluate(id => window.desktop.command('get_commands', undefined, id), runtimeId);
  return runtime;
};
const assertBusyRemoteRetained = async runtimeId => {
  const runtime = await assertRemoteRetained(runtimeId);
  assert.equal(runtime.status, 'running', 'Allowed management operations must not abort the streaming peer');
  assert.ok(streams.size > 0, 'The loopback response must still be open');
};
const verifyStepAudio = async peer => {
  const id = 'dfsc-stepaudio', service = `${id}__stepaudio`;
  const market = 'stepaudio-upgrade-fixture', checkout = join(profile, market);
  const source = join(checkout, 'plugins', id), installed = join(root, 'plugins', id);
  const marketGit = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8', stdio: 'pipe' });
  await mkdir(join(checkout, '.step-plugin'), { recursive: true });
  await writeFile(join(checkout, '.gitattributes'), '* -text\n');
  await writeFile(join(checkout, '.step-plugin/marketplace.json'), JSON.stringify({
    name: market, plugins: [{ name: id, source: `./plugins/${id}`, description: 'Exact StepAudio upgrade artifact' }],
  }));
  marketGit('init', '--quiet', '--initial-branch=main');
  const ipc = (method, input) => page.evaluate(({ method, input }) => window.desktop[method](input), { method, input });
  const plugin = async () => (await catalog()).plugins.find(item => item.id === id);
  const sessionId = 'diagnostics-stepaudio-history', cwd = (await remoteState()).binding?.workspace;
  assert.ok(cwd, 'The StepAudio fixture must be within the peer authorization scope');
  await mkdir(join(root, 'sessions'), { recursive: true });
  const history = join(root, 'sessions', `${sessionId}.jsonl`), timestamp = new Date().toISOString();
  await writeFile(history, [
    { type: 'session', version: 3, id: sessionId, cwd, timestamp },
    { type: 'message', id: 'offline-entry', parentId: null, timestamp, message: {
      role: 'user', content: 'Offline StepAudio history', timestamp: Date.now(),
    } },
  ].map(line => JSON.stringify(line)).join('\n') + '\n');
  const publish = async (path, version, entry) => {
    const manifest = JSON.parse(await readFile(join(path, 'step.plugin.json'), 'utf8'));
    assert.deepEqual([manifest.id, manifest.version, ...manifest.mcpServers.stepaudio.args], [id, version, entry]);
    await rm(source, { recursive: true, force: true });
    await cp(path, source, { recursive: true });
    marketGit('add', '--all');
    marketGit('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
      'commit', '--quiet', '-m', `Offline StepAudio ${version}`);
  };
  const configure = async () => {
    const { ref } = (await plugin()).package;
    const current = await ipc('pluginHostSettings', { ref });
    const saved = await ipc('pluginSaveHostSettings', {
      ref, revision: current.revision, mode: 'routed', independentCapabilities: [],
      configuration: { ref, revision: current.independent.revision,
        values: { ...current.independent.values, mode: 'openapi', base_url: `http://127.0.0.1:${server.address().port}/v1` },
        secrets: { api_key: { action: 'replace', value: 'offline-stepaudio-key-not-a-credential' } } },
    });
    assert.equal(saved.configurationCurrent, true);
  };
  const open = () => ipc('navigateSession', sessionId);
  const waitForService = async status => {
    const snapshot = await poll(() => ipc('snapshot'), snapshot => {
      const startup = snapshot.state?.desktopStartup;
      return snapshot.state?.sessionId === sessionId && startup?.targetBound && startup.discovery === 'ready'
        && startup.cleanupConfirmed && startup.toolsSettledAt && startup.tools.some(tool => tool.name === service && tool.status === status);
    }, `StepAudio ${status} in the native catalog`);
    return { tool: snapshot.state.desktopStartup.tools.find(tool => tool.name === service), tools: snapshot.state.desktopStartup.tools };
  };
  const nativeIdentity = () => app.evaluate((_, id) => globalThis.diagnosticNatives.filter(record => record.sessionId === id)
    .map(({ generation, pid, supervisorPid }) => ({ generation, pid, supervisorPid })), sessionId);
  const beforeRequests = modelRequests;
  await publish(stepAudioPackages[0], '0.3.1', 'dist/index.js');
  assert.deepEqual((await mutate({ action: 'marketplace-add', source: pathToFileURL(checkout).href })).warnings, []);
  const candidate = (await catalog()).available.find(item => item.name === id && item.marketplace === market);
  assert.ok(candidate?.package?.ref, `StepAudio 0.3.1 not projected from ${market}: ${JSON.stringify(
    (await catalog()).available.filter(item => item.name === id).map(item => [item.marketplace, Boolean(item.package?.ref)]),
  )}`);
  await mutate({ action: 'plugin-install', name: id, marketplace: market, ref: candidate.package.ref });
  await configure();
  const node = join(executablePath ? join(dirname(executablePath), 'resources') : desktop, 'runtime/node/node.exe');
  const companion = 'diagnostic_live_stepaudio_peer';
  await page.evaluate(({ name, command, args }) => window.desktop.saveMcp(name, { command, args, enabled: true }),
    { name: companion, command: node, args: [mcpHelper] });
  await open();
  const failed = await waitForService('failed');
  assert.equal(failed.tool.hosted, true);
  assert.equal(failed.tool.toolCount, 0);
  assert.ok(failed.tools.some(tool => tool.name === companion && tool.status === 'connected'));
  const legacy = spawn(node, ['--check', join(installed, 'dist/index.js')], {
    cwd: installed, windowsHide: true, env: { SystemRoot: process.env.SystemRoot, USERPROFILE: profile },
  });
  let legacyError = '';
  legacy.stderr.on('data', bytes => { legacyError += bytes; });
  assert.notEqual((await once(legacy, 'close'))[0], 0, 'Packaged Node rejects the legacy entry');
  assert.match(legacyError, /Cannot use import statement outside a module/u);
  await publish(stepAudioPackages[1], '0.3.2', 'dist/index.mjs');
  assert.deepEqual((await mutate({ action: 'marketplace-update', name: market })).warnings, []);
  const old = await plugin();
  assert.equal(old.version, '0.3.1');
  assert.equal(old.update?.version, '0.3.2');
  assert.ok(old.update?.ref);
  const updateRequest = { id, ref: old.package.ref, candidate: old.update.ref };
  const receipts = join(root, 'desktop-plugins/installations.json'), switches = join(root, 'config.toml');
  const bytes = () => Promise.all([readFile(receipts), readFile(switches), readFile(join(installed, 'step.plugin.json'))]);
  const beforeProofFailure = await bytes();
  const unconfirmed = await ipc('pluginUpdatePreflight', updateRequest);
  assert.equal(unconfirmed.readiness, 'needs-release', JSON.stringify(unconfirmed));
  assert.deepEqual(unconfirmed.sessions.map(({ sessionId, reason }) => [sessionId, reason]),
    [[sessionId, 'cleanup-unconfirmed']]);
  await assert.rejects(ipc('pluginUpdateApply', { token: unconfirmed.token, release: false }), /capability:operation-denied/u);
  await assert.rejects(mutate({ action: 'plugin-update', ...updateRequest }), /capability:runtime-cleanup-unconfirmed/u);
  assert.deepEqual(await bytes(), beforeProofFailure);
  await assertRemoteRetained(peer.runtimeId);
  checks.push('exact-stepaudio-update-with-unproved-job-exit-refuses-writes-while-another-mcp-child-is-alive');
  await page.evaluate(name => window.desktop.saveMcp(name, null), companion);
  await ipc('restart');
  await waitForService('failed');
  const before = await nativeIdentity();
  assert.equal(before.length, 2);
  assert.ok(before[1].pid);

  const update = await ipc('pluginUpdatePreflight', updateRequest);
  assert.deepEqual([update.status, update.readiness, update.sessions, update.blockers], ['compatible', 'ready', [], []]);
  const applied = await ipc('pluginUpdateApply', { token: update.token, release: false });
  assert.deepEqual([applied.phase, applied.installation, applied.sessions], ['done', 'committed', []], JSON.stringify(applied));
  assert.deepEqual(await nativeIdentity(), before, 'A disposed failed StepAudio process must not cause a runtime restart');
  assert.equal((await plugin()).version, '0.3.2');
  assert.deepEqual(await readFile(join(installed, 'dist/index.mjs')), await readFile(join(stepAudioPackages[1], 'dist/index.mjs')));
  await assertRemoteRetained(peer.runtimeId);
  checks.push('exact-stepaudio-031-to-032-upgrade-clears-failed-owner-without-restarting-it-or-relatum-remote');

  await configure();
  await ipc('restart');
  const connected = await waitForService('connected');
  assert.equal(connected.tool.toolCount, 3, 'Actual native MCP published all StepAudio tools');
  const child = spawn(node, [join(installed, 'dist/index.mjs')], {
    cwd: installed, windowsHide: true, env: { SystemRoot: process.env.SystemRoot, USERPROFILE: profile, HOME: profile },
  });
  const childClosed = once(child, 'close');
  const send = payload => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...payload })}\n`);
  const lines = createInterface({ input: child.stdout });
  const reader = lines[Symbol.asyncIterator]();
  const mcp = async (id, method, params) => {
    send({ id, method, params });
    for (;;) {
      const row = await reader.next();
      assert.equal(row.done, false, `Awaiting ${method}`);
      const reply = JSON.parse(row.value);
      if (reply.id === id) { assert.ok(reply.result, JSON.stringify(reply.error)); return reply.result; }
    }
  };
  const deadline = setTimeout(() => child.kill(), 15000);
  try {
    const initialized = await mcp(1, 'initialize', {
      protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'isolated-diagnostics', version: '1.0.0' },
    });
    assert.ok(initialized.capabilities.tools);
    send({ method: 'notifications/initialized' });
    const { tools } = await mcp(2, 'tools/list', {});
    assert.deepEqual(tools.map(tool => tool.name).sort(), ['clone_voice', 'list_voices', 'text_to_speech']);
  } finally {
    child.stdin.end();
    try { assert.deepEqual(await childClosed, [0, null]); }
    finally { clearTimeout(deadline); lines.close(); }
  }
  checks.push('exact-installed-stepaudio-032-native-handshake-and-stdio-tool-names-without-audio-calls');

  await ipc('remoteAction', { type: 'select', sessionId });
  assert.equal((await remoteState()).binding?.sessionId, sessionId);
  const scopesBeforeRemoval = (await scopeEvents()).length;
  const nativesBeforeRemoval = await nativeIdentity();
  const request = { id, ref: (await plugin()).package.ref };
  const beforeRemoval = await bytes();
  const removal = await ipc('pluginRemovalPreflight', request);
  assert.equal(removal.readiness, 'needs-release', JSON.stringify(removal));
  assert.deepEqual(removal.sessions.map(item => item.sessionId), [sessionId], 'Only the connected StepAudio consumer needs release');
  assert.equal(removal.sessions[0].remotePause, true);
  await assert.rejects(ipc('pluginRemovalApply', { token: removal.token, release: false }), /capability:operation-denied/u);
  await assert.rejects(mutate({ action: 'plugin-remove', id }), /capability:resource-in-use/u);
  assert.deepEqual(await bytes(), beforeRemoval, 'Unreleased holder must not change the package, switches or receipt');
  await page.getByRole('button', { name: /^(插件|插件市场)$/u }).click();
  await page.getByRole('tab', { name: /^已安装/u }).click();
  await page.getByRole('button', { name: /^卸载 .*StepAudio/u }).click();
  const removalDialog = page.getByRole('dialog', { name: '卸载插件', exact: true });
  const releaseAndRemove = removalDialog.getByRole('button', { name: '暂停回传并卸载', exact: true });
  await releaseAndRemove.waitFor();
  await removalDialog.getByText('空闲，将暂停远程回传', { exact: true }).waitFor();
  await screenshot('remote-maintenance-confirmation.png');
  await releaseAndRemove.click();
  await removalDialog.getByText('插件已卸载', { exact: true }).waitFor();
  const removed = await ipc('pluginRemovalOperation', { pluginId: id });
  assert.deepEqual([removed.phase, removed.installation, removed.sessions[0]?.restoration, removed.sessions[0]?.remote],
    ['done', 'committed', 'restored', 'restored'],
    JSON.stringify(removed));
  assert.equal((await remoteState()).binding?.sessionId, sessionId);
  const removalScopes = (await scopeEvents()).slice(scopesBeforeRemoval);
  assert.deepEqual(removalScopes.map(({ sessionKey, active }) => [sessionKey, active]), [[sessionId, false], [sessionId, true]]);
  assert.ok(removalScopes.every(event => event.bindingId === remoteIdentity.transport.bindingIds[0]));
  const nativesAfterRemoval = await nativeIdentity();
  assert.equal(nativesAfterRemoval.length, nativesBeforeRemoval.length + 1);
  assert.notEqual(nativesAfterRemoval.at(-1).pid, nativesBeforeRemoval.at(-1).pid);
  assert.equal(await plugin(), undefined);
  assert.ok(!(await readdir(join(root, 'plugins'))).includes(id));
  assert.match(await readFile(history, 'utf8'), /Offline StepAudio history/u);
  await removalDialog.getByRole('button', { name: '关闭', exact: true }).click();
  await removalDialog.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: /^(插件|插件市场)$/u }).click();
  await ipc('remoteAction', { type: 'select', sessionId: peer.state.sessionId });
  await ipc('remoteAction', { type: 'detach', sessionId });
  await assertRemoteRetained(peer.runtimeId);
  assert.equal(modelRequests, beforeRequests);
  await mutate({ action: 'marketplace-remove', name: market });
  checks.push('exact-stepaudio-uninstall-keeps-bytes-without-consent-then-replaces-only-its-remote-owned-consumer');
};
const holdDirectory = async path => {
  holder = spawn(process.execPath, ['-e', 'process.stdout.write("ready\\n");process.stdin.resume()'],
    { cwd: path, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  await Promise.race([once(holder.stdout, 'data'), once(holder, 'error').then(([error]) => Promise.reject(error))]);
};
const releaseDirectory = async () => {
  if (!holder) return;
  const processToClose = holder;
  let timer, closed;
  try {
    await new Promise((resolve, reject) => {
      closed = (code, signal) => code === 0 && !signal ? resolve() : reject(new Error('Directory holder did not exit cleanly'));
      if ((processToClose.exitCode !== null || processToClose.signalCode !== null)
        && processToClose.stdio.every(stream => !stream || stream.destroyed)) {
        closed(processToClose.exitCode, processToClose.signalCode);
        return;
      }
      processToClose.once('close', closed);
      timer = setTimeout(() => reject(new Error('Directory holder shutdown timed out')), 5000);
      processToClose.stdin.end();
    });
    holder = undefined;
  } finally {
    clearTimeout(timer);
    if (closed) processToClose.off('close', closed);
  }
};
const confirmOwnedProcessesExited = async () => {
  const deadline = Date.now() + 5000;
  while (ownedPids.size) {
    for (const pid of ownedPids) {
      try { process.kill(pid, 0); }
      catch (error) {
        if (error.code !== 'ESRCH') throw new Error('Unable to confirm owned fixture process exit');
        ownedPids.delete(pid);
      }
    }
    if (!ownedPids.size) return;
    if (Date.now() >= deadline) throw new Error('Owned fixture processes remain alive after cleanup');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
};
try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({
    theme: 'original-dark', language: 'zh', workspaces: [],
  }));
  await writeFile(join(root, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
  await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
    api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'fixture-only',
    models: [{ id: 'fixture', name: 'Offline diagnostics', contextWindow: 32768, maxTokens: 1024 }],
  } } }));
  app = await launchDesktopAcceptance(electron, { executablePath: executablePath ?? require('electron'),
    args: executablePath ? [] : [desktop], cwd: desktop, env, timeout: 60000 });
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), Boolean(executablePath));
  page = await app.firstWindow();
  mainWindow = await app.browserWindow(page);
  page.on('pageerror', error => errors.push(error.message));
  await mainWindow.evaluate(window => {
    if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') {
      window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
    }
    window.setSize(1440, 960);
  });
  await page.waitForURL('**/renderer/index.html');
  await page.waitForFunction(() => Boolean(window.desktop));
  // Install observers before creating the peer so replacements cannot hide behind a cached runtime ID.
  await app.evaluate(({ app }, path) => {
    const cp = process.getBuiltinModule('node:child_process'), original = cp.spawn;
    const { StringDecoder } = process.getBuiltinModule('node:string_decoder');
    const { join, resolve } = process.getBuiltinModule('node:path');
    const runtime = app.isPackaged ? join(process.resourcesPath, 'runtime') : resolve('runtime');
    const sessionEntry = join(runtime, 'step/dist/bundle/step.js');
    globalThis.diagnosticNatives = [];
    globalThis.diagnosticBindingIds = [];
    globalThis.diagnosticRemoteScopes = [];
    globalThis.diagnosticChildren = [];
    globalThis.diagnosticRemoteCards = [];
    globalThis.diagnosticPromptMessages = [];
    const remember = child => { globalThis.diagnosticChildren.push(child); return child; };
    const observe = (child, receive) => {
      const decoder = new StringDecoder('utf8');
      let pending = '';
      child.stdout.on('data', chunk => {
        const lines = (pending + decoder.write(chunk)).split('\n');
        pending = lines.pop();
        for (const line of lines) {
          let value;
          try { value = JSON.parse(line); } catch { continue; }
          receive(value);
        }
      });
    };
    cp.spawn = (command, args, options) => {
      const entry = args?.[0]?.replaceAll('\\', '/');
      let workerArgs = args, job;
      const jobIndex = args?.indexOf('-File'), specIndex = args?.indexOf('-Spec');
      if (jobIndex >= 0 && specIndex >= 0 && args[jobIndex + 1] === join(runtime, 'windows-runtime-job.ps1')) {
        try {
          const spec = JSON.parse(Buffer.from(args[specIndex + 1], 'base64').toString('utf8'));
          if (typeof spec.job === 'string' && spec.job) {
            workerArgs = spec.args;
            job = spec.job;
          }
        } catch {}
      }
      if (entry?.endsWith('/remote-channel.mjs')) {
        const child = globalThis.diagnosticRemote = remember(original(command, [path], options));
        observe(child, value => {
          if (value.type === 'fixture_binding') globalThis.diagnosticBindingIds.push(value.bindingId);
          if (value.type === 'fixture_scope') globalThis.diagnosticRemoteScopes.push(value);
          if (value.type === 'fixture_card') globalThis.diagnosticRemoteCards.push(value);
        });
        return child;
      }
      const child = remember(original(command, args, options));
      if (entry?.endsWith('/capability-admin.mjs')) {
        // Hold the admitted write so main keeps its real runtime barrier until release.
        const write = child.stdin.write.bind(child.stdin);
        child.stdin.write = (chunk, ...args) => {
          let request;
          try { request = JSON.parse(chunk.toString()); } catch {}
          const hold = globalThis.diagnosticMutationHold;
          if (request?.type === 'mutate' && hold && !hold.request
            && request.input?.action === hold.action && request.input?.id === hold.pluginId) {
            hold.request = { id: request.id, action: request.input.action, pluginId: request.input.id };
            hold.release = () => {
              if (hold.released) return;
              hold.released = true;
              write(chunk, ...args);
            };
            return true;
          }
          return write(chunk, ...args);
        };
      }
      if (Array.isArray(workerArgs) && workerArgs[0] === sessionEntry
        && workerArgs.includes('--mode') && workerArgs.includes('rpc')) {
        const record = { child, pid: job ? undefined : child.pid,
          supervisorPid: job ? child.pid : undefined, generation: globalThis.diagnosticNatives.length + 1 };
        globalThis.diagnosticNatives.push(record);
        const write = child.stdin.write.bind(child.stdin);
        child.stdin.write = (chunk, ...args) => {
          let request;
          try { request = JSON.parse(chunk.toString()); } catch {}
          if (request?.type === 'prompt' && typeof request.message === 'string')
            globalThis.diagnosticPromptMessages.push(request.message);
          return write(chunk, ...args);
        };
        observe(child, value => {
          if (job && !record.pid && value.type === 'dfsc_runtime_job' && value.job === job
            && Number.isInteger(value.pid) && value.pid > 0) record.pid = value.pid;
          if (value.type === 'response' && value.success && value.data?.sessionId)
            record.sessionId = value.data.sessionId;
          if (value.type === 'extension_ui_request' && value.method === 'setStatus' && value.statusKey === 'step-permission')
            record.permission = /^(Mode: (?:Ask|Approve for Me|Full Access))(?: \(auto-resume\))?$/.exec(value.statusText)?.[1];
        });
      }
      return child;
    };
  }, remoteHelper);
  await page.evaluate(() => window.desktop.snapshot());
  await mutate({ action: 'marketplace-add', source: pathToFileURL(marketSource).href });
  let current = await catalog();
  const market = current.marketplaces.find(item => item.kind === 'git');
  const theme = current.available.find(item => item.name === 'stellar-cruise');
  assert.ok(market && theme);
  assert.equal(theme.package?.documentation.readme, 'README.md', 'The theme fixture must expose its guide before UI acceptance');
  const availableExecutable = current.available.find(item => item.name === executableId && item.marketplace === theme.marketplace);
  assert.ok(availableExecutable?.package?.ref);
  assert.deepEqual((await mutate({ action: 'plugin-install', name: executableId,
    marketplace: availableExecutable.marketplace, ref: availableExecutable.package.ref })).warnings, []);
  const initialExecutable = (await catalog()).plugins.find(item => item.id === executableId);
  assert.ok(initialExecutable?.package?.ref);
  assert.equal(initialExecutable.version, '1.0.0');
  assert.equal(initialExecutable.package.provenance, 'recorded');
  assert.notEqual(initialExecutable.package.dataOnlyTheme, true);
  assert.deepEqual(initialExecutable.mcpServers, []);
  assert.deepEqual(initialExecutable.installationSource, { status: 'recorded', marketplaces: [availableExecutable.marketplace] });
  const installedExecutableReceipt = await executableReceipt();
  assert.ok(installedExecutableReceipt);
  assert.equal(installedExecutableReceipt.state, 'installed');
  assert.equal(installedExecutableReceipt.folder, executableId);
  assert.equal(installedExecutableReceipt.marketplace, availableExecutable.marketplace);
  assert.match(installedExecutableReceipt.instance, /^[a-f0-9-]{36}$/u);
  assert.match(installedExecutableReceipt.fingerprint, /^[a-f0-9]{64}$/u);
  checks.push('command-only-executable-installed-through-native-marketplace-with-recorded-receipt-before-peer-start');
  const peer = await page.evaluate(() => window.desktop.newIndependentSession());
  await page.evaluate(id => window.desktop.command('get_commands', undefined, id), peer.runtimeId);
  await page.evaluate(id => window.desktop.command('set_session_name', { name: 'Relatum' }, id), peer.runtimeId);
  await page.evaluate(() => window.desktop.remoteAction({ type: 'connect' }));
  await poll(remoteState, value => value.status === 'connected' && value.saved, 'offline Remote connected');
  await page.evaluate(() => window.desktop.remoteAction({ type: 'armBinding' }));
  await poll(remoteState, value => value.candidate?.id === 'fixture-candidate', 'offline Remote candidate');
  await page.evaluate(({ runtimeId, sessionId }) => window.desktop.remoteAction({
    type: 'bind', candidateId: 'fixture-candidate', runtimeId, sessionId,
  }), { runtimeId: peer.runtimeId, sessionId: peer.state.sessionId });
  await assertRemoteRetained(peer.runtimeId);
  if (stepAudioPackages[0]) {
    console.log('Capability diagnostics: exact StepAudio upgrade with a retained Remote peer');
    await verifyStepAudio(peer);
    await page.evaluate(id => window.desktop.navigateSession(id), peer.state.sessionId);
  }
  await page.getByRole('button', { name: /^(插件|插件市场)$/u }).click();
  await page.getByRole('tab', { name: '发现', exact: true }).click();
  await page.getByRole('button', { name: '查看 星辰巡航 使用说明', exact: true }).click();
  await page.locator('.pc-document-markdown').getByRole('heading', { name: guideHeading, exact: true }).waitFor();
  await page.getByRole('button', { name: '安装', exact: true }).click();
  await confirmThemeInstall();
  await poll(catalog, value => value.plugins.some(item => item.id === 'stellar-cruise'), 'Remote-bound theme installed');
  await waitForUiReady(page.getByRole('button', { name: '卸载插件', exact: true }), 'installed theme UI settled');
  await page.getByRole('tab', { name: '使用说明', exact: true }).click();
  await page.locator('.pc-document-markdown').getByRole('heading', { name: guideHeading, exact: true }).waitFor();
  await assertRemoteRetained(peer.runtimeId);
  await screenshot('remote-installed-theme-document.png');
  await page.getByRole('button', { name: '返回会话', exact: true }).click();
  checks.push('remote-preserved-through-ui-theme-installation-and-document-read');
  const installedManifest = await readFile(join(root, 'plugins/stellar-cruise/step.plugin.json'), 'utf8');
  for (const [revision, action] of ['marketplace-update', 'plugin-check-updates'].entries()) {
    const manifestPath = join(marketSource, '.step-plugin/marketplace.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    manifest.description = `Offline revision ${revision}`;
    await writeFile(manifestPath, JSON.stringify(manifest));
    commitMarket();
    if (action === 'marketplace-update') await mutate({ action, name: market.name });
    else await mutate({ action });
    assert.equal(JSON.parse(await readFile(join(root, 'marketplaces', market.name, '.step-plugin/marketplace.json'), 'utf8')).description,
      `Offline revision ${revision}`);
    assert.equal(await readFile(join(root, 'plugins/stellar-cruise/step.plugin.json'), 'utf8'), installedManifest);
    await assertRemoteRetained(peer.runtimeId);
  }
  checks.push('remote-preserved-through-single-market-refresh-and-check-all-without-updating-installed-theme');
  const healthySource = join(profile, 'healthy-marketplace');
  await cp(marketSource, healthySource, { recursive: true });
  const healthyManifestPath = join(healthySource, '.step-plugin/marketplace.json');
  const healthyManifest = JSON.parse(await readFile(healthyManifestPath, 'utf8'));
  healthyManifest.name = 'diagnostic-healthy';
  await writeFile(healthyManifestPath, JSON.stringify(healthyManifest));
  const commitHealthy = () => git('-C', healthySource, '-c', 'user.name=Fixture',
    '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '--quiet', '-am', 'Offline healthy market revision');
  commitHealthy();
  await mutate({ action: 'marketplace-add', source: pathToFileURL(healthySource).href });
  const healthyMarket = (await catalog()).marketplaces.find(item => item.kind === 'git' && item.name !== market.name);
  assert.ok(healthyMarket);
  const marketCache = join(root, 'marketplaces', market.name);
  const originalOrigin = git('-C', marketCache, 'remote', 'get-url', 'origin').trim();
  git('-C', marketCache, 'remote', 'set-url', 'origin',
    pathToFileURL(join(profile, 'private-missing-git-source')).href);
  try {
    let expectedGitExitCode;
    try { git('-C', marketCache, 'pull', '--ff-only', '--quiet'); }
    catch (error) { expectedGitExitCode = error.status; }
    assert.ok(Number.isInteger(expectedGitExitCode) && expectedGitExitCode > 0 && expectedGitExitCode <= 255,
      'The fixture must observe an actual Git failure exit code');
    await page.getByRole('button', { name: /^(插件|插件市场)$/u }).click();
    await page.getByRole('button', { name: '全部插件', exact: true }).click();
    await page.getByRole('tab', { name: '市场来源', exact: true }).click();
    const refresh = page.getByRole('button', { name: `更新市场 ${market.name}`, exact: true });
    await waitForUiReady(refresh, 'failing market refresh enabled');
    await expectUiDiagnostic(() => refresh.click(), 'marketplace-source-unavailable', expectedGitExitCode);
    await waitForUiReady(refresh, 'failed refresh released its worker');
    await assertRemoteRetained(peer.runtimeId);
    checks.push('single-market-git-failure-reaches-localized-ui-with-exit-code-and-elapsed-time');
    healthyManifest.description = 'Healthy market advances despite another source failing';
    await writeFile(healthyManifestPath, JSON.stringify(healthyManifest));
    commitHealthy();
    const checkUpdates = page.getByRole('button', { name: '检查插件更新', exact: true });
    await waitForUiReady(checkUpdates, 'bulk update check enabled');
    await checkUpdates.click();
    await poll(() => readJsonDuringRefresh(
      join(root, 'marketplaces', healthyMarket.name, '.step-plugin/marketplace.json')),
    value => value?.description === healthyManifest.description, 'healthy source refreshed after another source failed');
    await waitForUiReady(checkUpdates, 'partial update check completed');
    const messages = await openPluginMessages();
    const warning = messages.locator('.cap-notes li').filter({ hasText: '诊断编号' });
    await warning.waitFor();
    await readDiagnostic('marketplace-source-unavailable', 'mutation', await warning.innerText(), expectedGitExitCode);
    // Git checkout can temporarily remove the manifest; read only after the UI operation settles.
    assert.equal(JSON.parse(await readFile(
      join(root, 'marketplaces', healthyMarket.name, '.step-plugin/marketplace.json'), 'utf8')).description,
    healthyManifest.description, 'The healthy source must refresh despite another source failing');
    assert.equal(await readFile(join(root, 'plugins/stellar-cruise/step.plugin.json'), 'utf8'), installedManifest);
    await assertRemoteRetained(peer.runtimeId);
    await screenshot('partial-market-refresh-diagnostic.png');
    await page.getByRole('button', { name: '关闭插件消息' }).click();
    checks.push('partial-update-check-advances-healthy-market-and-keeps-a-localized-correlated-failure');
  } finally {
    git('-C', marketCache, 'remote', 'set-url', 'origin', originalOrigin);
  }
  await mutate({ action: 'marketplace-update', name: market.name });
  await mutate({ action: 'marketplace-remove', name: healthyMarket.name });
  await assertRemoteRetained(peer.runtimeId);
  await page.getByRole('button', { name: '返回会话', exact: true }).click();
  checks.push('explicit-refresh-recovers-after-source-restoration-without-restarting-remote');
  const mcpName = 'diagnostic-managed-mcp';
  const mcpConfig = { command: process.execPath, args: [mcpHelper], enabled: false };
  await page.evaluate(({ name, config }) => window.desktop.saveMcp(name, config), { name: mcpName, config: mcpConfig });
  const assertMcpSaved = async enabled => {
    const saved = await page.evaluate(async name => (await window.desktop.settings()).mcp[name], mcpName);
    assert.ok(saved);
    assert.equal(saved.command, mcpConfig.command);
    assert.deepEqual(saved.args, mcpConfig.args);
    assert.equal(saved.enabled, enabled);
    assert.deepEqual(saved.configuredSecrets, []);
    assert.deepEqual((await catalog()).mcp.find(server => server.name === mcpName), {
      name: mcpName, source: 'user', transport: 'stdio', enabled, configurable: true,
    });
    await assertRemoteRetained(peer.runtimeId);
  };
  await assertMcpSaved(false);
  for (const enabled of [true, false]) {
    assert.deepEqual((await mutate({ action: 'mcp-toggle', name: mcpName, enabled })).warnings, []);
    await assertMcpSaved(enabled);
  }
  await page.evaluate(name => window.desktop.saveMcp(name, null), mcpName);
  assert.equal(await page.evaluate(async name => (await window.desktop.settings()).mcp[name], mcpName), undefined);
  assert.equal((await catalog()).mcp.some(server => server.name === mcpName), false);
  await assertRemoteRetained(peer.runtimeId);
  checks.push('idle-remote-preserved-through-native-mcp-save-toggle-on-off-and-removal');
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).runtimeId, peer.runtimeId);
  const beforeEmptyRestart = await scopeEvents();
  await assert.rejects(page.evaluate(() => window.desktop.restart()), /capability:runtime-history-unavailable/u);
  assert.deepEqual(await scopeEvents(), beforeEmptyRestart);
  await assertRemoteRetained(peer.runtimeId);
  checks.push('native-unpersisted-remote-session-is-not-interrupted-or-replaced-with-a-different-session');

  const executableManifestPath = join(executableSource, 'step.plugin.json');
  const nextExecutableManifest = JSON.parse(await readFile(executableManifestPath, 'utf8'));
  nextExecutableManifest.version = '1.1.0';
  const nextExecutableCommand = '---\ndescription: Updated offline diagnostics only; never invoke.\n---\nNo executable action is authorized.\n';
  await writeFile(executableManifestPath, JSON.stringify(nextExecutableManifest));
  await writeFile(join(executableSource, executableCommand), nextExecutableCommand);
  commitMarket();
  assert.deepEqual((await mutate({ action: 'marketplace-update', name: market.name })).warnings, []);
  await assertRemoteRetained(peer.runtimeId);
  const executableCandidate = (await catalog()).plugins.find(item => item.id === executableId);
  assert.ok(executableCandidate?.package?.ref);
  assert.equal(executableCandidate.version, '1.0.0');
  assert.equal(executableCandidate.update?.status, 'available');
  assert.equal(executableCandidate.update.version, '1.1.0');
  assert.ok(executableCandidate.update.ref);
  assert.deepEqual(await executableReceipt(), installedExecutableReceipt);
  const executableBeforeUpdate = await readFile(join(executableRoot, 'step.plugin.json'), 'utf8');
  const configBeforeUpdate = await readFile(join(root, 'config.toml'), 'utf8');
  await app.evaluate((_, pluginId) => {
    globalThis.diagnosticMutationHold = { action: 'plugin-update', pluginId, released: false };
  }, executableId);
  const pendingUpdate = mutate({ action: 'plugin-update', id: executableId,
    ref: executableCandidate.package.ref, candidate: executableCandidate.update.ref })
    .then(value => ({ value }), error => ({ error: error.message }));
  try {
    await poll(() => app.evaluate(() => {
      const hold = globalThis.diagnosticMutationHold;
      return hold?.request && { ...hold.request, released: hold.released };
    }), value => value?.action === 'plugin-update' && value.pluginId === executableId && !value.released,
    'native executable update reached the management write barrier');
    assert.equal(await readFile(join(executableRoot, 'step.plugin.json'), 'utf8'), executableBeforeUpdate);
    assert.deepEqual(await executableReceipt(), installedExecutableReceipt);
    const requestsBeforeBlockedInput = modelRequests;
    const cardOffset = await app.evaluate(() => globalThis.diagnosticRemoteCards.length);
    await app.evaluate((_, text) => globalThis.diagnosticRemote.stdin.write(
      `${JSON.stringify({ type: 'fixture-input', messageId: 'offline-management-blocked', text })}\n`), blockedRemoteText);
    const cards = await poll(() => app.evaluate((_, start) => globalThis.diagnosticRemoteCards.slice(start), cardOffset),
      values => values.some(card => card.key === 'receipt' && card.title === 'Not accepted / 未接收'),
      'Remote reports that input was not accepted while management holds the write barrier');
    const rejection = cards.find(card => card.key === 'receipt' && card.title === 'Not accepted / 未接收');
    assert.equal(rejection.bindingId, await app.evaluate(() => globalThis.diagnosticBindingIds[0]));
    assert.match(rejection.text, /Input was not retried/u);
    assert.equal(modelRequests, requestsBeforeBlockedInput);
    const blockedSnapshot = await page.evaluate(() => window.desktop.snapshot());
    assert.equal(blockedSnapshot.runtimeId, peer.runtimeId);
    assert.deepEqual(blockedSnapshot.pendingMessages, []);
    assert.equal(JSON.stringify(blockedSnapshot.messages).includes(blockedRemoteText), false);
    assert.equal(await app.evaluate(() => globalThis.diagnosticMutationHold?.released), false);
    checks.push('runtime-management-write-barrier-refuses-real-remote-input-without-model-or-queue-admission');
  } finally {
    await releaseMutationHold();
  }
  const updateOutcome = await pendingUpdate;
  assert.equal(updateOutcome.error, undefined, updateOutcome.error);
  assert.deepEqual(updateOutcome.value.warnings, []);
  const updatedExecutable = (await catalog()).plugins.find(item => item.id === executableId);
  assert.equal(updatedExecutable?.version, '1.1.0');
  assert.equal(updatedExecutable.package?.provenance, 'recorded');
  assert.notEqual(updatedExecutable.package.dataOnlyTheme, true);
  assert.notEqual(updatedExecutable.package.ref, executableCandidate.package.ref);
  assert.equal(updatedExecutable.update?.status, 'current');
  assert.deepEqual(updatedExecutable.mcpServers, []);
  assert.deepEqual(updatedExecutable.installationSource, initialExecutable.installationSource);
  assert.deepEqual(JSON.parse(await readFile(join(executableRoot, 'step.plugin.json'), 'utf8')), nextExecutableManifest);
  assert.equal(await readFile(join(executableRoot, executableCommand), 'utf8'), nextExecutableCommand);
  const updatedExecutableReceipt = await executableReceipt();
  assert.ok(updatedExecutableReceipt);
  assert.match(updatedExecutableReceipt.fingerprint, /^[a-f0-9]{64}$/u);
  assert.notEqual(updatedExecutableReceipt.fingerprint, installedExecutableReceipt.fingerprint);
  assert.deepEqual(updatedExecutableReceipt, {
    ...installedExecutableReceipt, fingerprint: updatedExecutableReceipt.fingerprint,
  });
  assert.equal(await readFile(join(root, 'config.toml'), 'utf8'), configBeforeUpdate);
  await assertRemoteRetained(peer.runtimeId);
  checks.push('idle-remote-preserved-through-native-command-only-update-with-same-installation-instance-and-new-fingerprint');
  const requestsBeforeStreaming = modelRequests;
  await page.evaluate(id => { void window.desktop.command('prompt', { message: 'Offline guard check.' }, id).catch(() => {}); }, peer.runtimeId);
  await poll(async () => modelRequests, value => value > requestsBeforeStreaming, 'loopback task started');
  await assertBusyRemoteRetained(peer.runtimeId);
  await page.evaluate(() => window.desktop.newIndependentSession());
  await page.getByRole('button', { name: /^(插件|插件市场)$/u }).click();
  const allPlugins = page.getByRole('button', { name: '全部插件', exact: true });
  if (await allPlugins.isVisible()) await allPlugins.click();
  await page.getByRole('tab', { name: '市场来源', exact: true }).click();
  const busyManifestPath = join(marketSource, '.step-plugin/marketplace.json');
  const busyManifest = JSON.parse(await readFile(busyManifestPath, 'utf8'));
  busyManifest.description = 'Offline streaming revision';
  await writeFile(busyManifestPath, JSON.stringify(busyManifest));
  commitMarket();
  await waitForUiReady(page.getByRole('button', { name: `更新市场 ${market.name}`, exact: true }),
    'market maintenance enabled after the plugin catalog loads');
  assert.equal(await page.getByRole('button', { name: `更新市场 ${market.name}`, exact: true }).isDisabled(), false);
  await page.getByRole('button', { name: `更新市场 ${market.name}`, exact: true }).click();
  await poll(() => readJsonDuringRefresh(join(root, 'marketplaces', market.name, '.step-plugin/marketplace.json')),
    value => value?.description === busyManifest.description, 'market refreshed while peer streams');
  await waitForUiReady(page.getByRole('button', { name: `更新市场 ${market.name}`, exact: true }),
    'market refresh UI settled while peer streams');
  assert.equal(JSON.parse(await readFile(
    join(root, 'marketplaces', market.name, '.step-plugin/marketplace.json'), 'utf8')).description,
  busyManifest.description, 'The market must refresh while its Remote peer keeps streaming');
  await assertBusyRemoteRetained(peer.runtimeId);
  await page.getByRole('tab', { name: /^已安装/u }).click();
  await page.getByRole('button', { name: '查看 星辰巡航 使用说明', exact: true }).click();
  await waitForUiReady(page.getByRole('button', { name: '卸载插件', exact: true }),
    'pure theme removal enabled while peer streams');
  await page.getByRole('button', { name: '卸载插件', exact: true }).click();
  await confirmThemeRemoval();
  await poll(catalog, value => !value.plugins.some(item => item.id === 'stellar-cruise'), 'theme removed while peer streams');
  await waitForUiReady(page.getByRole('tab', { name: /^已安装/u }), 'theme removal UI settled while peer streams');
  await page.getByRole('button', { name: '查看 星辰巡航 使用说明', exact: true }).waitFor({ state: 'hidden' });
  await assertBusyRemoteRetained(peer.runtimeId);
  await page.getByRole('tab', { name: '发现', exact: true }).click();
  await page.getByRole('button', { name: '查看 星辰巡航 使用说明', exact: true }).click();
  await waitForUiReady(page.getByRole('button', { name: '安装', exact: true }),
    'pure theme installation enabled while peer streams');
  await page.getByRole('button', { name: '安装', exact: true }).click();
  await confirmThemeInstall();
  await poll(catalog, value => value.plugins.some(item => item.id === 'stellar-cruise'), 'theme installed while peer streams');
  await waitForUiReady(page.getByRole('button', { name: '卸载插件', exact: true }),
    'theme installation UI settled while peer streams');
  await page.getByRole('tab', { name: '使用说明', exact: true }).click();
  await page.locator('.pc-document-markdown').getByRole('heading', { name: guideHeading, exact: true }).waitFor();
  await assertBusyRemoteRetained(peer.runtimeId);
  await screenshot('busy-peer-plugin.png');
  await page.getByRole('button', { name: '全部插件', exact: true }).click();
  await page.getByRole('tab', { name: '市场来源', exact: true }).click();
  await waitForUiReady(page.getByRole('button', { name: `移除市场 ${market.name}`, exact: true }),
    'market removal enabled while peer streams');
  await page.getByRole('button', { name: `移除市场 ${market.name}`, exact: true }).click();
  await confirm();
  await poll(catalog, value => !value.marketplaces.some(item => item.name === market.name), 'market removed while peer streams');
  await waitForUiReady(page.getByRole('button', { name: '添加市场', exact: true }),
    'market removal UI settled while peer streams');
  await page.getByRole('button', { name: `移除市场 ${market.name}`, exact: true }).waitFor({ state: 'hidden' });
  await screenshot('busy-peer-marketplace.png');
  assert.ok((await catalog()).plugins.some(item => item.id === 'stellar-cruise'));
  await assertBusyRemoteRetained(peer.runtimeId);
  checks.push('streaming-peer-preserved-through-ui-market-refresh-theme-remove-install-and-market-removal');
  await page.getByRole('tab', { name: /^已安装/u }).click();
  await page.getByRole('button', { name: '查看 Offline executable fixture 使用说明', exact: true }).click();
  const executable = (await catalog()).plugins.find(item => item.id === 'diagnostic-executable');
  assert.ok(executable);
  assert.notEqual(executable.package?.dataOnlyTheme, true);
  assert.equal(executable.version, '1.1.0');
  assert.equal(executable.package?.provenance, 'recorded');
  assert.equal(await page.getByRole('button', { name: '卸载插件', exact: true }).isEnabled(), true);
  await page.getByRole('button', { name: '卸载插件', exact: true }).click();
  const busyRemoval = page.getByRole('dialog', { name: '卸载插件', exact: true });
  await busyRemoval.getByRole('button', { name: '空闲后自动卸载', exact: true }).waitFor();
  const waitingPeer = busyRemoval.locator('.pc-update-sessions li').filter({ hasText: 'Relatum' });
  await waitingPeer.getByText('等待会话空闲，非插件占用', { exact: true }).waitFor();
  assert.equal(await busyRemoval.getByRole('button', { name: /^(释放占用并卸载|卸载插件)$/ }).count(), 0);
  await busyRemoval.getByRole('button', { name: '取消', exact: true }).click();
  await busyRemoval.waitFor({ state: 'hidden' });
  await expectBackendRefusal({ action: 'plugin-remove', id: executableId });
  assert.deepEqual(await executableReceipt(), updatedExecutableReceipt);
  assert.deepEqual(JSON.parse(await readFile(join(executableRoot, 'step.plugin.json'), 'utf8')), nextExecutableManifest);
  await assertBusyRemoteRetained(peer.runtimeId);
  checks.push('streaming-peer-offers-wait-but-blocks-direct-executable-removal-with-receipt-intact');
  await page.getByRole('button', { name: '全部插件', exact: true }).click();
  await page.getByRole('tab', { name: '市场来源', exact: true }).click();
  await page.getByRole('button', { name: '添加市场', exact: true }).click();
  await page.getByRole('textbox', { name: '市场来源', exact: true }).fill(pathToFileURL(marketSource).href);
  await page.getByRole('button', { name: '添加', exact: true }).click();
  await poll(catalog, value => value.marketplaces.some(item => item.name === market.name), 'market restored while peer streams');
  await waitForUiReady(page.getByRole('button', { name: `移除市场 ${market.name}`, exact: true }),
    'market restoration UI settled while peer streams');
  await assertBusyRemoteRetained(peer.runtimeId);
  for (const stream of streams) {
    stream.write(`data: ${JSON.stringify({ id: 'offline-guard-check', object: 'chat.completion.chunk',
      created: 1, model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
    stream.end('data: [DONE]\n\n');
  }
  await poll(() => page.evaluate(() => window.desktop.snapshot()),
    value => Array.isArray(value.runtimes) && value.runtimes.some(runtime => runtime.runtimeId === peer.runtimeId)
      && !value.runtimes.some(runtime => runtime.status === 'running' || runtime.status === 'waiting'), 'peer task ended');
  assert.deepEqual((await mutate({ action: 'plugin-remove', id: executableId })).warnings, []);
  assert.equal((await catalog()).plugins.some(item => item.id === executableId), false);
  assert.equal((await readdir(join(root, 'plugins'))).includes(executableId), false);
  assert.equal(await executableReceipt(), undefined);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'desktop-plugins/bindings', `${executableId}.json`), 'utf8')),
    { version: 1, instance: updatedExecutableReceipt.instance, id: executableId, revoked: true });
  await assertRemoteRetained(peer.runtimeId);
  checks.push('idle-remote-preserved-through-receipt-backed-executable-removal-and-revocation');
  if (process.platform === 'win32') {
    await holdDirectory(join(root, 'marketplaces', market.name));
    await expectUiDiagnostic(async () => {
      await page.getByRole('button', { name: `移除市场 ${market.name}`, exact: true }).click();
      await confirm();
    }, '(?:operation-denied|file-in-use|directory-not-empty)');
    await waitForUiReady(page.getByRole('button', { name: `移除市场 ${market.name}`, exact: true }),
      'failed market removal UI settled before retry');
    await mainWindow.evaluate(window => window.setSize(560, 780));
    await page.waitForFunction(() => innerWidth <= 740);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const dialog = await openPluginMessages();
    const alertLayout = await dialog.locator('.cap-error').evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const parent = element.closest('main').getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(element);
      return { bounds: bounds.toJSON(), parent: parent.toJSON(), text: [...range.getClientRects()].map(rect => rect.toJSON()) };
    });
    assert.ok(alertLayout.bounds.left >= alertLayout.parent.left && alertLayout.bounds.right <= alertLayout.parent.right,
      JSON.stringify(alertLayout));
    assert.ok(alertLayout.text.every(rect => rect.left >= alertLayout.bounds.left - 1 && rect.right <= alertLayout.bounds.right + 1),
      JSON.stringify(alertLayout));
    await screenshot('locked-directory-narrow.png');
    await page.getByRole('button', { name: '关闭插件消息' }).click();
    await releaseDirectory();
    await mainWindow.evaluate(window => window.setSize(1440, 960));
    checks.push('windows-directory-lock-reports-filesystem-reason-without-raw-paths');
  }
  await page.getByRole('button', { name: `移除市场 ${market.name}`, exact: true }).click();
  await confirm();
  await poll(catalog, value => !value.marketplaces.some(item => item.name === market.name), 'marketplace removed');
  await waitForUiReady(page.getByRole('button', { name: '添加市场', exact: true }), 'market removal UI settled');
  await page.getByRole('button', { name: `移除市场 ${market.name}`, exact: true }).waitFor({ state: 'hidden' });
  assert.ok((await catalog()).plugins.some(item => item.id === 'stellar-cruise'));
  checks.push('marketplace-removal-retries-and-retains-installed-theme');
  await page.getByRole('tab', { name: /^已安装/u }).click();
  await page.getByRole('button', { name: '查看 星辰巡航 使用说明', exact: true }).click();
  if (process.platform === 'win32') {
    await holdDirectory(join(root, 'plugins/stellar-cruise'));
    // Diagnostics belong to capabilityMutate; native uncertain removals must not be replayed.
    let refusal;
    await assert.rejects(mutate({ action: 'plugin-remove', id: 'stellar-cruise' }), error => {
      refusal = error.message;
      return /capability:(?:operation-denied|file-in-use|directory-not-empty)/u.test(refusal);
    });
    await readDiagnostic('(?:operation-denied|file-in-use|directory-not-empty)', 'mutation', refusal);
    await waitForUiReady(page.getByRole('button', { name: '卸载插件', exact: true }),
      'failed theme removal UI settled before retry');
    await screenshot('locked-plugin.png');
    await releaseDirectory();
    // A failed legacy removal can invalidate package references; finish its own retry path.
    assert.deepEqual((await mutate({ action: 'plugin-remove', id: 'stellar-cruise' })).warnings, []);
  } else {
    await page.getByRole('button', { name: '卸载插件', exact: true }).click();
    await confirmThemeRemoval();
  }
  if (await allPlugins.isVisible()) await allPlugins.click();
  await page.getByRole('button', { name: '检查插件更新', exact: true }).click();
  await poll(catalog, value => !value.plugins.some(item => item.id === 'stellar-cruise'), 'theme uninstalled');
  await waitForUiReady(page.getByRole('tab', { name: /^已安装/u }), 'theme uninstall UI settled');
  await page.getByRole('button', { name: '查看 星辰巡航 使用说明', exact: true }).waitFor({ state: 'hidden' });
  await assertRemoteRetained(peer.runtimeId);
  checks.push('theme-uninstall-retries-after-release');
  await page.evaluate(id => window.desktop.navigateSession(id), peer.state.sessionId);
  const oldRemote = remoteIdentity, scopesBeforeRestart = (await scopeEvents()).length;
  const restarted = await page.evaluate(() => window.desktop.restart());
  assert.equal(restarted.state?.sessionId, peer.state.sessionId);
  assert.equal(restarted.restartRemoteNotRestored, undefined);
  const restartScopes = (await scopeEvents()).slice(scopesBeforeRestart);
  assert.deepEqual(restartScopes.map(({ sessionKey, active }) => [sessionKey, active]),
    [[peer.state.sessionId, false], [peer.state.sessionId, true]]);
  assert.ok(restartScopes.every(event => event.bindingId === oldRemote.transport.bindingIds[0]));
  remoteIdentity = undefined;
  await assertRemoteRetained(peer.runtimeId);
  assert.notEqual(remoteIdentity.transport.nativePid, oldRemote.transport.nativePid);
  assert.equal(remoteIdentity.transport.remotePid, oldRemote.transport.remotePid);
  checks.push('native-idle-remote-restart-replaces-runtime-and-restores-forwarding-without-rebinding');
  const previousRequests = modelRequests;
  await app.evaluate(() => globalThis.diagnosticRemote.stdin.write('{"type":"fixture-input"}\n'));
  await poll(async () => modelRequests, value => value > previousRequests, 'Remote still accepts input after removals');
  await page.evaluate(id => window.desktop.command('abort', {}, id), peer.runtimeId);
  for (const stream of streams) stream.end();
  checks.push('remote-preserved-through-both-removals-and-submits-a-new-loopback-task-afterward');
  const promptEvidence = await app.evaluate((_, text) => ({
    blocked: globalThis.diagnosticPromptMessages.some(message => message.includes(text)),
    accepted: globalThis.diagnosticPromptMessages.some(message => message.includes('Offline guard check.')),
  }), blockedRemoteText);
  assert.equal(promptEvidence.accepted, true, 'The native prompt observer must have seen the allowed loopback input');
  assert.equal(promptEvidence.blocked, false,
    'Rejected Remote input must never reach a native prompt, including after the management barrier releases');
  checks.push('rejected-management-remote-input-never-replayed-after-release-and-remote-accepts-fresh-input');
  assert.deepEqual(errors, []);
  result = { packaged: Boolean(executablePath), checks, diagnostics, modelRequests, rendererErrors: errors,
    realProfileModified: false, realAccountTested: false, profile };
} catch (error) {
  operationError = error instanceof Error ? error : new Error('Capability diagnostics failed');
  if (page) await screenshot('failure.png').catch(() => {});
  console.error(await page?.locator('body').innerText().catch(() => ''));
} finally {
  await finalizeCapabilityDiagnostics(operationError, [
    ['directory-holder', releaseDirectory],
    ['management-mutation-hold', releaseMutationHold],
    ['model-streams', async () => { for (const stream of streams) stream.end(); }],
    ['desktop-fixture', async () => {
      if (!app) return;
      try {
        const pids = await app.evaluate(() => (globalThis.diagnosticChildren ?? [])
          .filter(child => child.exitCode === null && child.signalCode === null).map(child => child.pid).filter(Boolean));
        for (const pid of pids) ownedPids.add(pid);
      } finally { await closeDesktopFixtureAndWait(app); }
    }],
    ['owned-process-exits', confirmOwnedProcessesExited],
    ['loopback-server', async () => {
      if (!server.listening) return;
      const closed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      server.closeAllConnections();
      await closed;
    }],
  ], async completion => {
    const report = { ...result, packaged: Boolean(executablePath), profile, checks, diagnostics, modelRequests, rendererErrors: errors,
      realProfileModified: false, realAccountTested: false, ...completion };
    await writeFile(join(output, 'results.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
  });
}
