import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { checkServerIdentity, connect } from 'node:tls';
import { cp, mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';
import { mkdtemp, retainTestProfile } from './test-profile.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { terminateFixtureTree } from './fixture-runtime-children.mjs';
import { latestPhoneInput, phoneNote, phonePrompts, phoneReasoningModels, replyPhoneScenario } from './web-remote-phone-scenarios.mjs';
import { planContext } from './plan-context.mjs';
import { defaultRuntimeBaseline, readRuntimeBaseline, residentRuntimeBaseline } from './runtime-baseline.mjs';
import { waitForSessionFixtureTools } from './session-fixture.mjs';
import { assertStagingNodeVersion } from './staging-node-version.mjs';
import { sha256Tree } from './verification-artifacts.mjs';
import { acceptanceContract } from '../electron/acceptance-mode.mjs';

function assertWebCatalog(catalog, forbidden) {
  assert.deepEqual(Object.keys(catalog).sort(), ['projects', 'sessions', 'truncated']);
  assert.equal(typeof catalog.truncated, 'boolean');
  for (const project of catalog.projects) assert.deepEqual(Object.keys(project).sort(), ['id', 'name']);
  for (const session of catalog.sessions) {
    assert.deepEqual(Object.keys(session).sort(),
      session.modified === undefined ? ['id', 'name', 'projectId'] : ['id', 'modified', 'name', 'projectId']);
    assert.match(session.id, /^[\w-]{43}$/);
  }
  const strings = [...catalog.projects, ...catalog.sessions].flatMap(item => Object.values(item))
    .filter(value => typeof value === 'string').map(value => value.replaceAll('\\', '/'));
  for (const value of forbidden)
    assert.ok(!strings.some(text => text.includes(value.replaceAll('\\', '/'))),
      'Catalog must not leak paths, native IDs or first-message content');
}

function nativeProcessExists(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code !== 'ESRCH') throw error; return false; }
}

async function closeNativeFixture(owned, profile) {
  let nativePid;
  try {
    nativePid = await owned.evaluate(() => process.pid);
    assert.ok(Number.isSafeInteger(nativePid) && nativePid > 0 && nativePid !== process.pid);
    await closeDesktopFixtureAndWait(owned);
    const deadline = Date.now() + 5000;
    while (nativeProcessExists(nativePid)) {
      assert.ok(Date.now() < deadline, 'Native Electron process did not exit');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  catch (error) {
    try {
      const launcher = owned.process(), pids = new Set();
      if (Number.isSafeInteger(nativePid) && nativePid > 0 && nativePid !== process.pid) pids.add(nativePid);
      if (launcher.exitCode === null && launcher.signalCode === null) {
        assert.ok(Number.isSafeInteger(launcher.pid) && launcher.pid > 0 && launcher.pid !== process.pid);
        pids.add(launcher.pid);
      }
      for (const pid of pids) if (nativeProcessExists(pid)) terminateFixtureTree(pid);
      const deadline = Date.now() + 5000;
      while ([...pids].some(nativeProcessExists)) {
        assert.ok(Date.now() < deadline, 'Owned Electron process did not terminate');
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.ok(Number.isSafeInteger(nativePid) && nativePid > 0 && nativePid !== process.pid,
        'Native Electron identity unavailable; launcher exit cannot establish cleanup');
    } catch (cleanupError) {
      retainTestProfile(profile);
      throw new AggregateError([error, cleanupError], 'Native shutdown unconfirmed; disposable profile retained');
    }
    throw error;
  }
}

async function closeNativeResources(owned, model, profile) {
  const errors = [];
  try { if (owned) await closeNativeFixture(owned, profile); } catch (error) { errors.push(error); }
  try {
    model.closeAllConnections();
    await new Promise((resolve, reject) => model.close(error => error ? reject(error) : resolve()));
  } catch (error) { errors.push(error); }
  if (errors.length) throw new AggregateError(errors, 'Native fixture cleanup failed');
}

// Windows source wiring only. The injected entry confines the listener to loopback.
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
assert.ok(!process.env.DESKTOP_VERIFY_EXE, 'The injected Web Remote fixture cannot verify an installed package');
const requestedHost = process.env.DESKTOP_WEB_REMOTE_HOST;
assert.ok(requestedHost && isAbsolute(requestedHost), 'Set DESKTOP_WEB_REMOTE_HOST to an isolated Desktop host');
const host = await realpath(requestedHost);
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
assert.notEqual(host, await realpath(desktop), 'Never launch against the shared source runtime');
const runtime = join(host, 'runtime');
assert.equal(await realpath(runtime), runtime, 'The host needs its own staged runtime, not a runtime junction');
const build = process.env.DESKTOP_WEB_REMOTE_HOST_BUILD === '1' ? join(host, 'dist') : join(desktop, 'dist');
for (const file of ['main.cjs', 'renderer/index.html', 'web-remote/index.html'])
  assert.ok((await stat(join(build, file))).isFile(), `Build the source fixture first: ${file}`);
const requestedElectron = process.env.DESKTOP_TEST_ELECTRON;
assert.ok(!requestedElectron || isAbsolute(requestedElectron), 'DESKTOP_TEST_ELECTRON must be an absolute path');
const executablePath = requestedElectron ? await realpath(requestedElectron) : undefined;
assert.ok(!executablePath || basename(executablePath).toLowerCase() === 'electron.exe',
  'DESKTOP_TEST_ELECTRON must be a source Electron binary, not a packaged app');
const { name: baseline, manifest: pin } = await readRuntimeBaseline();
const useResident = baseline === residentRuntimeBaseline;
assert.ok(useResident || baseline === defaultRuntimeBaseline, `Choose ${defaultRuntimeBaseline} or ${residentRuntimeBaseline} for LAN acceptance`);
const taskCandidate = process.env.DESKTOP_WEB_REMOTE_TASK_CANDIDATE === '1';
if (taskCandidate) assert.equal(host, await realpath(join(desktop, 'test-results/acceptance-cli-task-jobs')));
const output = resolve(process.env.DESKTOP_VERIFY_OUTPUT ||
  (useResident ? 'test-results/web-remote-electron-resident' : 'test-results/web-remote-electron'));
const manifest = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
const platformPin = pin.platforms?.win32;
const sha256 = async file => createHash('sha256').update(await readFile(file)).digest('hex');
assert.equal(manifest.platform, 'win32');
assert.equal(manifest.arch, 'x64');
if (taskCandidate) {
  const patches = join(desktop, '../patches/public-e1f1f19');
  const read = async name => JSON.parse(await readFile(join(patches, name), 'utf8'));
  const base = await read('manifest.json');
  const overlays = await Promise.all(['desktop-tasks.json', 'desktop-task-resources.json', 'desktop-cli-task-jobs.json'].map(read));
  assert.equal(manifest.commit, base.upstreamCommit);
  assert.equal(manifest.patchSha256, base.patchSha256);
  assert.equal(await sha256(join(patches, base.patchFile)), base.patchSha256);
  let tree = base.patchedTree;
  for (const overlay of overlays) {
    assert.equal(overlay.baseTree, tree);
    assert.equal(await sha256(join(patches, overlay.patchFile)), overlay.patchSha256);
    tree = overlay.patchedTree;
  }
  assert.equal(tree, 'd627c7b30f7d282891e01b831fd2134092c760fa');
  assert.equal(manifest.patchedTree, tree);
  assert.equal(manifest.taskOverlayTree, overlays[0].patchedTree);
  assert.equal(manifest.taskOverlaySha256, overlays[0].patchSha256);
  assert.equal(manifest.taskResourceOverlaySha256, overlays[1].patchSha256);
  assert.equal(manifest.cliTaskJobsOverlaySha256, overlays[2].patchSha256);
  assert.deepEqual(manifest.patches.slice(-3), overlays.map(overlay => overlay.feature));
  assert.equal(manifest.evaluationOnly, true);
  assert.equal(await sha256Tree(join(runtime, 'step/dist/bundle')),
    'f88df1eda0daf7a2f306dca1a9e6ae90c17d5d281278eacfde9e63821f379344');
  assert.equal(manifest.nodeSha256, 'b3094d0b49f9ad602262a9921551737bb97637c05dd357a06ae98188d7290aa3');
  assert.equal(await sha256(join(runtime, 'windows-resident-job.exe')), manifest.windowsResidentJobSha256);
  assert.equal(await sha256(join(runtime, 'windows-task-resources.exe')), manifest.taskResourceHelperSha256);
} else {
  assert.equal(manifest.commit, pin.commit);
  assert.deepEqual(manifest.patches, [...pin.patchIds, ...(platformPin?.patchIds ?? [])]);
  assert.deepEqual(manifest.patchedSourceHashes, { ...pin.patchedSources, ...platformPin?.patchedSources });
}
assertStagingNodeVersion(manifest.node, manifest.platform);
assert.equal(manifest.entry, 'step/dist/bundle/step.js');
const nodePath = join(runtime, 'node/node.exe'), step = join(runtime, manifest.entry);
const admin = join(runtime, 'admin.mjs'), runtimeJob = join(runtime, 'windows-runtime-job.ps1');
assert.ok((await stat(step)).isFile(), 'The staged Step Code bundle is missing');
assert.equal(await sha256(nodePath), manifest.nodeSha256);
if (useResident) assert.equal(await sha256(join(runtime, 'windows-resident-job.exe')), manifest.windowsResidentJobSha256);
for (const name of ['admin.mjs', 'windows-runtime-job.ps1'])
  assert.equal(await sha256(join(runtime, name)), await sha256(join(desktop, 'electron', name)), `Restage the current ${name}`);
await mkdir(output, { recursive: true });

const profile = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-web-native-')));
const root = join(profile, 'step-runtime'), allowed = join(profile, 'allowed'), hidden = join(profile, 'hidden');
const independent = join(profile, 'workspaces', 'independent', 'c3e33a30-46c2-4427-a7b3-78ddc480cfef');
await mkdir(join(root, 'sessions'), { recursive: true });
await mkdir(allowed);
await mkdir(hidden);
await mkdir(independent, { recursive: true });
await writeFile(join(allowed, phoneNote.path), phoneNote.before);
const mediaFixture = {
  chart: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="20"><rect width="32" height="20"/></svg>'),
  report: Buffer.from('\uFEFFcase,result\r\nrestore,pass\r\n'),
};
await Promise.all([
  writeFile(join(allowed, 'reading-anchor.svg'), mediaFixture.chart),
  writeFile(join(allowed, 'reading-report.csv'), mediaFixture.report),
]);
const modelRequests = [];
const mobileRequests = [];
const modelSwitchRequests = [];
const mobilePermissionRequests = [];
const permissionMessages = {
  cancelled: 'ANDROID-FULL-CANCELLED-MUST-NOT-DISPATCH',
  first: 'ANDROID-FULL-FIRST',
  existing: 'ANDROID-FULL-EXISTING',
};
const mobile = {
  first: 'ANDROID-COMPOSE-FIRST', quote: 'Quoted excerpt from an earlier answer.',
  independent: 'ANDROID-INDEPENDENT-FIRST',
  plan: 'ANDROID-ENABLE-PLAN', stale: 'ANDROID-STALE-PLAN', ordinary: 'ANDROID-ORDINARY',
  goal: 'ANDROID-COMPLETE-GOAL', ultra: 'ANDROID-ORCHESTRATED-TURN', review: 'ANDROID-COMPLETION-REVIEW',
};
const first = 'First prompt through the browser', followup = 'Stop this exact browser turn';
const onDesktop = 'Stop a browser turn in the Desktop-opened session';
const partial = 'Received the first browser message.', final = 'Native response completed.', stopping = 'Waiting for the precise stop.';
let allowFixtureModel = false, stream, modelError;
const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({
  id: 'fixture', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta, finish_reason }],
})}\n\n`;
const model = createServer(async (request, response) => {
  try {
    if (!allowFixtureModel || request.method !== 'POST' || request.url !== '/v1/chat/completions')
      throw new Error(`Unexpected fixture inference: ${request.method} ${request.url}`);
    const body = [];
    for await (const item of request) body.push(item);
    const payload = JSON.parse(Buffer.concat(body).toString());
    const messages = taskCandidate ? payload.messages.filter(message => {
      const content = typeof message.content === 'string' ? message.content : Array.isArray(message.content)
        ? message.content.filter(block => block.type === 'text').map(block => block.text).join('\n') : '';
      return !(message.role === 'user' && content.startsWith(
        '<system-reminder>\nCurrent runtime context. This snapshot supersedes earlier runtime-context snapshots.'));
    }) : payload.messages;
    if (replyPhoneScenario({ ...payload, messages }, response, allowed)) return;
    const text = latestPhoneInput(messages);
    if (text.includes(mobile.first) || [mobile.plan, mobile.ordinary].includes(text))
      modelSwitchRequests.push({ message: text.includes(mobile.first) ? mobile.first : text,
        model: payload.model, effort: payload.reasoning_effort });
    const finishMobile = (marker, result, tool) => {
      mobileRequests.push(marker);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(chunk({ role: 'assistant', ...(tool ? { tool_calls: [tool] } : { content: result }) },
        tool ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
    };
    if (text.includes(mobile.first)) {
      assert.match(text, /(^|\n)> Quoted excerpt from an earlier answer\./u);
      return finishMobile(mobile.first, 'Android quote read.');
    }
    if (text === mobile.independent) return finishMobile(text, 'Android independent chat received.');
    if (text === mobile.plan || text === mobile.ordinary) {
      assert.equal(planContext(messages).includes('# Plan Mode'), text === mobile.plan);
      return finishMobile(text, text === mobile.plan ? 'Android Plan is active.' : 'Android Plan has exited.');
    }
    assert.notEqual(text, permissionMessages.cancelled, 'Cancelling Full Access must not send the first message');
    if ([permissionMessages.first, permissionMessages.existing].includes(text)) {
      mobilePermissionRequests.push(text);
      return finishMobile(text, 'Android Full Access message received.');
    }
    const contains = marker => messages.some(message => JSON.stringify(message.content)?.includes(marker));
    if (contains(mobile.ultra)) {
      assert.ok(contains('opting this turn'), 'One-turn Ultracode consent must reach the provider');
      return finishMobile(mobile.ultra, 'Android Ultracode received.');
    }
    if (contains(mobile.review)) {
      return contains('Final self-review:') ? finishMobile('self-review', 'Android self-review finished.')
        : finishMobile(mobile.review, 'Android initial answer finished.');
    }
    if (contains(mobile.goal)) {
      const result = messages.find(message => message.role === 'tool' && message.tool_call_id === 'finish-android-goal');
      if (result) {
        assert.ok(!mobileRequests.includes('goal-completed'), 'A completed Goal must not launch another turn');
        assert.equal(JSON.parse(result.content).goal?.status, 'complete', 'The runtime must complete the Goal, not just return a tool result');
        return finishMobile('goal-completed', 'Android Goal finished.');
      }
      assert.ok(!mobileRequests.includes(mobile.goal), 'The Goal tool call must not be retried');
      assert.ok(payload.tools?.some(tool => tool.function?.name === 'update_goal'), 'The Goal runtime must expose its update tool');
      return finishMobile(mobile.goal, undefined, { index: 0, id: 'finish-android-goal', type: 'function',
        function: { name: 'update_goal', arguments: '{"status":"complete"}' } });
    }
    assert.ok([first, followup, onDesktop].includes(text),
      `Unexpected inference in the isolated runtime (${messages.map(item => item.role).slice(-10).join(', ')}); ` +
      `fixture prompt present: ${messages.some(item => JSON.stringify(item.content)?.includes(first))}, ` +
      `last input starts with metadata: ${text.startsWith('Current task state')}, length: ${text.length}`);
    modelRequests.push(text);
    assert.equal(modelRequests.filter(prompt => prompt === text).length, 1, 'No inference replay or duplicate send');
    assert.equal(stream, undefined, 'Only one fixture turn is allowed at a time');
    stream = response;
    response.once('close', () => { if (stream === response) stream = undefined; });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(chunk({ role: 'assistant', content: text === first ? partial : stopping }));
  } catch (error) {
    modelError = error;
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
});
let app, failure, phase = 'preparation';
const errors = [];
try {
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({
    language: 'zh', theme: 'light', workspaces: [allowed, hidden], workspace: allowed,
    workspaceNames: { [allowed.replaceAll('\\', '/').toLowerCase()]: 'Allowed project',
      [hidden.replaceAll('\\', '/').toLowerCase()]: 'Hidden project' },
    archivedSessionIds: ['web-native-archived'],
  }));
  await writeFile(join(root, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\ndefaultThinkingLevel = "low"\npermissionPreset = "ask"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
  await mkdir(join(root, 'agent'), { recursive: true });
  await writeFile(join(root, 'agent', 'trust.json'), JSON.stringify({ [allowed]: true }));
  await writeFile(join(root, 'models.json'), JSON.stringify({ providers: {
    fixture: { baseUrl: `http://127.0.0.1:${model.address().port}/v1`, api: 'openai-completions',
      apiKey: 'isolated-fixture-only', models: phoneReasoningModels },
  } }));
  for (const [id, cwd, name] of [
    ['named', allowed, 'Native named session'], ['unnamed', allowed, undefined],
    ['hidden', hidden, 'Hidden session'], ['archived', allowed, 'Archived session'],
    ['child', allowed, 'Child session'], ['independent', independent, 'Independent fixture chat'],
  ]) {
    const timestamp = new Date().toISOString(), sessionId = id === 'child' ? 'subagent-web-native-child' : `web-native-${id}`;
    const entries = [
      { type: 'session', version: 3, id: sessionId, cwd, timestamp },
      { type: 'message', id: 'user', parentId: null, timestamp,
        message: { role: 'user', content: [{ type: 'text', text: 'PRIVATE-FIRST-MESSAGE-MUST-NOT-LEAVE' }], timestamp: Date.parse(timestamp) } },
      ...(name ? [{ type: 'session_info', id: 'name', parentId: 'user', timestamp, name }] : []),
    ];
    if (id === 'archived' || id === 'hidden') entries.push({
      type: 'message', id: 'usage', parentId: 'name', timestamp,
      message: { role: 'assistant', content: [{ type: 'text', text: 'Hidden usage fixture' }], timestamp: Date.parse(timestamp),
        provider: 'step', model: 'internal-usage-model',
        usage: { input: id === 'archived' ? 1234 : 900000000, output: 0, cacheRead: 0, cacheWrite: 0 } },
    });
    if (id === 'named') entries.push({
      type: 'message', id: 'media', parentId: 'name', timestamp,
      message: { role: 'assistant', content: [{ type: 'text',
        text: '![Saved anchor](./reading-anchor.svg)\n\n[Reading report](./reading-report.csv)' }], timestamp: Date.parse(timestamp),
        api: 'openai-completions', provider: 'fixture', model: 'fixture', stopReason: 'stop',
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } },
    });
    await writeFile(join(root, 'sessions', `${sessionId}.jsonl`), entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
  }
  const certPath = join(profile, 'server.crt'), keyPath = join(profile, 'server.key');
  const automaticPath = join(profile, 'android-lan-certificate.v1.enc');
  const entry = join(profile, 'dist/main.cjs');
  const realMain = await readFile(join(build, 'main.cjs'));
  assert.ok(realMain.includes(Buffer.from(JSON.stringify(acceptanceContract))),
    'The real Desktop build must implement the background acceptance contract');
  await cp(build, join(profile, 'dist'), { recursive: true });
  await writeFile(join(profile, 'package.json'), JSON.stringify({ name: 'desktop-for-step-code', main: 'dist/main.cjs' }));
  const shim = `
(function() {
const cp = require('node:child_process'), util = require('node:util'), https = require('node:https');
const electron = require('electron');
const fixture = globalThis.webNativeFixture = { queries: 0, listens: 0, pickers: 0,
  cancelPicker: true, allowPublic: false, confirmations: [], firstSendRoutes: [], existingSendRoutes: [],
  dialogCalls: [], networkProfile: 'isolated-native-public' };
const originalSpawn = cp.spawn;
let adminInput;
cp.spawn = function(command, args) {
  const child = originalSpawn.apply(this, arguments);
  if (args?.[0] === ${JSON.stringify(admin)}) adminInput = child.stdin;
  const direct = command === ${JSON.stringify(nodePath)} && args?.[0] === ${JSON.stringify(step)};
  const job = args?.includes(${JSON.stringify(runtimeJob)}) && args.includes('-Spec');
  const route = direct && args[1] === '--desktop-resident-stdio' ? 'resident'
    : (job || (direct && args[1] === '--mode' && args[2] === 'rpc')) ? 'process' : undefined;
  if (route) {
    const write = child.stdin.write;
    child.stdin.write = function(chunk) {
      let packet;
      try { packet = JSON.parse(chunk.toString()); } catch {}
      const message = route === 'resident' ? packet?.command : packet;
      if (message?.type === 'prompt' && message.message === ${JSON.stringify(first)}) fixture.firstSendRoutes.push(route);
      if (message?.type === 'prompt' && message.message === ${JSON.stringify(onDesktop)}) fixture.existingSendRoutes.push(route);
      return write.apply(this, arguments);
    };
  }
  return child;
};
globalThis.disconnectWebNativeAdmin = () => {
  if (!adminInput?.writable) throw new Error('Expected an isolated admin input pipe');
  adminInput.end();
};
const originalExec = cp.execFile, originalAsync = util.promisify(originalExec);
const isNetwork = args => Array.isArray(args) && args.some(value => typeof value === 'string' && value.includes('[DesktopWebRemoteNetwork]::Read()'));
const networkResult = () => { fixture.queries++; return { stdout: JSON.stringify([{
  index: 7, name: 'Isolated native fixture', profileName: 'Fixture Wi-Fi',
    address: '10.64.0.2', prefixLength: 24, category: 'Public', profile: fixture.networkProfile
}]), stderr: '' }; };
cp.execFile = function(command, args, options, callback) {
  if (!isNetwork(args)) return originalExec.apply(this, arguments);
  const result = networkResult();
  process.nextTick(() => callback(null, result.stdout, result.stderr));
};
cp.execFile[util.promisify.custom] = async (command, args, ...rest) =>
  isNetwork(args) ? networkResult() : originalAsync(command, args, ...rest);
const originalListen = https.Server.prototype.listen;
https.Server.prototype.listen = function(options, ready) {
  if (options?.host !== '10.64.0.2' || options.port !== 0) throw new Error('Fixture refuses any unconfined HTTPS listener');
  fixture.listens++;
  for (const event of ['connection', 'secureConnection']) this.prependListener(event, socket => {
    const source = socket.remoteAddress;
    const address = source === '127.0.0.3' || source === '10.64.0.5' ? '10.64.0.5'
      : source === '127.0.0.2' || source === '10.64.0.4' ? '10.64.0.4' : '10.64.0.3';
    Object.defineProperty(socket, 'remoteAddress', { configurable: true, get: () => address });
  });
  return originalListen.call(this, { ...options, host: '127.0.0.1' }, ready);
};
})();
`;
  await writeFile(entry, Buffer.concat([Buffer.from(shim), realMain]));
  const launch = async () => {
    const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
      DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-personal-steppage.mjs') };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.DESKTOP_DEV_URL;
    delete env.STEP_API_KEY;
    delete env.DESKTOP_TEST_WEB_REMOTE_HOSTNAME;
    if (useResident) env.DFSC_RESIDENT_EXECUTOR = '1';
    else delete env.DFSC_RESIDENT_EXECUTOR;
    app = await launchDesktopAcceptance(electron, { executablePath, args: [entry], cwd: host, env, timeout: 60000 });
    assert.equal(await app.evaluate(() => process.env.DESKTOP_TEST_WEB_REMOTE_HOSTNAME), undefined);
    await app.evaluate(({ dialog }, paths) => {
      const fixture = globalThis.webNativeFixture;
      dialog.showMessageBox = async (_owner, options) => {
        fixture.dialogCalls.push(options?.title ?? null);
        if (options?.title !== '确认公用网络访问') throw new Error('Unexpected fixture dialog');
        fixture.confirmations.push(options);
        return { response: fixture.allowPublic ? 1 : 0 };
      };
      dialog.showOpenDialog = async (_owner, options) => {
        if (!['选择 HTTPS 证书 (PEM)', '选择对应私钥 (PEM)'].includes(options?.title))
          throw new Error('Unexpected fixture picker');
        if (fixture.cancelPicker) { fixture.cancelPicker = false; return { canceled: true, filePaths: [] }; }
        const path = fixture.pickers++ % 2 === 0 ? paths.cert : paths.key;
        return { canceled: false, filePaths: [path] };
      };
    }, { cert: certPath, key: keyPath });
    const page = await app.firstWindow();
    page.on('pageerror', error => errors.push(error.message));
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.setOpacity(0); window.setIgnoreMouseEvents(true);
      }
    });
    await page.getByRole('button', { name: '远程访问', exact: true }).waitFor({ timeout: 60000 });
    await page.getByRole('button', { name: '远程访问', exact: true }).click();
    await page.getByRole('button', { name: /^局域网访问/ }).click();
    await page.getByRole('region', { name: '局域网访问', exact: true }).waitFor();
    return page;
  };
  let page = await launch();
  const capture = async (path, locator) => {
    const box = locator && await locator.boundingBox();
    if (locator && !box) throw new Error('Screenshot target is not visible');
    const rect = box && { x: Math.floor(box.x), y: Math.floor(box.y),
      width: Math.ceil(box.x + box.width) - Math.floor(box.x), height: Math.ceil(box.y + box.height) - Math.floor(box.y) };
    const window = await app.browserWindow(page);
    try {
      const png = await window.evaluate(async (win, bounds) => {
        if (win.isVisible() || win.isFocused()) throw new Error('Capture requires a hidden window');
        let timer;
        try {
          const image = await Promise.race([win.webContents.capturePage(bounds, { stayHidden: true }),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Hidden capture timed out')), 10000); })]);
          if (image.isEmpty() || win.isVisible() || win.isFocused()) throw new Error('Hidden capture failed');
          return image.toPNG().toString('base64');
        } finally { clearTimeout(timer); }
      }, rect);
      await writeFile(path, Buffer.from(png, 'base64'));
    } finally { await window.dispose(); }
  };
  const configurationProvider = {
    id: 'desktop-custom-11111111-1111-4111-8111-111111111111', name: 'Web fixture original',
    baseUrl: `http://127.0.0.1:${model.address().port}/v1`, api: 'openai-completions', enabled: true, keyless: false,
    models: [{ id: 'configuration-fixture', name: 'Configuration fixture', reasoning: false, vision: false,
      contextWindow: 100000, maxTokens: 1024 }],
  };
  const state = () => page.evaluate(() => window.desktop.webRemoteState());
  const action = value => page.evaluate(value => window.desktop.webRemoteAction(value), value);
  const waitState = async predicate => {
    const deadline = Date.now() + 30000;
    for (;;) {
      const current = await state();
      if (predicate(current)) return current;
      assert.ok(Date.now() < deadline, `Native Web state timed out: ${phase}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  };
  const lanPanel = () => page.getByRole('region', { name: '局域网访问', exact: true });
  const panel = lanPanel();
  const accessQr = panel.getByRole('img', { name: '访问地址二维码', exact: true });
  const accessMatrix = async url => {
    await panel.getByText(url, { exact: true }).waitFor();
    await accessQr.waitFor();
    return accessQr.locator('path').last().getAttribute('d');
  };
  const selectNetwork = async () => {
    await lanPanel().getByRole('button', { name: '局域网接口', exact: true }).click();
    await page.getByRole('menuitemradio', { name: /Fixture Wi-Fi · 公用 · 10\.64\.0\.2\/24/ }).click();
  };
  const requestTo = async (origin, ca, path, options = {}) => {
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    return new Promise((resolve, reject) => {
      const request = httpsRequest({ hostname: '127.0.0.1', localAddress: options.localAddress, port: Number(new URL(origin).port),
        path, ca, agent: false, method: options.method ?? (body === undefined ? 'GET' : 'POST'),
        ...(options.checkServerIdentity ? { checkServerIdentity: options.checkServerIdentity } : {}),
        headers: { Host: new URL(origin).host, ...(options.cookie ? { Cookie: options.cookie } : {}),
          ...(body === undefined ? {} : { Origin: origin, 'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body) }),
          ...(options.csrf ? { 'X-DFSC-CSRF': options.csrf } : {}), ...options.headers } }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          const bytes = Buffer.concat(chunks), text = bytes.toString('utf8');
          resolve({ status: response.statusCode, headers: response.headers, bytes, text,
            value: text && response.headers['content-type']?.includes('application/json') ? JSON.parse(text) : undefined,
            cookie: response.headers['set-cookie']?.[0]?.split(';')[0] });
        });
      });
      request.on('error', reject);
      request.setTimeout(options.timeout ?? 10000, () => request.destroy(new Error('Native HTTPS request timed out')));
      request.end(body);
    });
  };
  async function enableAndroid(visiblePanel = lanPanel()) {
    await visiblePanel.getByRole('button', { name: '启用 Android 局域网访问', exact: true }).click();
    const current = await waitState(current => current.status === 'listening');
    assert.equal(current.androidOnly, true);
    assert.equal(current.pairing?.client, 'android', 'A successful Android start arms pairing without a second click');
    assert.ok(current.certificate?.fingerprint);
    await visiblePanel.getByRole('img', { name: 'Android App 配对二维码', exact: true }).waitFor();
    assert.equal(await visiblePanel.getByRole('img', { name: '访问地址二维码', exact: true }).count(), 0);
    return current;
  }
  async function assertAndroidPairingInView(visiblePanel = lanPanel()) {
    const fullyInView = locator => locator.evaluate(element => {
      const scrollport = element.closest('.remote-scroll');
      if (!scrollport) return false;
      const viewport = scrollport.getBoundingClientRect(), bounds = element.getBoundingClientRect();
      const left = viewport.left + scrollport.clientLeft, top = viewport.top + scrollport.clientTop;
      return bounds.left >= Math.max(0, left) - 0.5 && bounds.top >= Math.max(0, top) - 0.5
        && bounds.right <= Math.min(innerWidth, left + scrollport.clientWidth) + 0.5
        && bounds.bottom <= Math.min(innerHeight, top + scrollport.clientHeight) + 0.5;
    });
    // Check the scrollport before any interaction can auto-scroll to either element.
    assert.equal(await fullyInView(visiblePanel.getByRole('img', { name: 'Android App 配对二维码', exact: true })), true,
      'Show the full Android QR immediately after enabling access');
    assert.equal(await fullyInView(visiblePanel.getByRole('button', { name: '关闭入口并撤销全部设备', exact: true })), true,
      'Keep the stop-and-revoke action visible alongside the QR');
  }
  const enableAndroidButton = panel.getByRole('button', { name: '启用 Android 局域网访问', exact: true });
  phase = 'fresh profile without certificate files';
  assert.ok((await state()).projects.some(project => project.workspace === allowed));
  assert.equal((await state()).status, 'off');
  assert.equal((await state()).certificate, undefined);
  await assert.rejects(readFile(automaticPath), { code: 'ENOENT' });
  assert.equal(await enableAndroidButton.isDisabled(), true, 'Opening the panel must not select or enable a network');
  assert.equal(await panel.getByRole('button', { name: '导入 PEM 证书与私钥', exact: true }).isVisible(), false);
  await selectNetwork();
  await page.setViewportSize({ width: 900, height: 760 });
  assert.equal(await enableAndroidButton.isEnabled(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await capture(join(output, 'android-lan-first-enable.png'));
  await enableAndroidButton.click();
  const confirmationDeadline = Date.now() + 10000;
  while (!await app.evaluate(() => globalThis.webNativeFixture.confirmations.length)) {
    if (Date.now() >= confirmationDeadline) {
      const network = (await state()).networks[0];
      let cause = 'no error';
      try { await action({ type: 'start', networkId: network.id, networkSignature: network.signature, client: 'android' }); }
      catch (error) { cause = String(error); }
      const hostEnvironment = await app.evaluate(({ app }) => ({ packaged: app.isPackaged,
        hostname: process.env.DESKTOP_TEST_WEB_REMOTE_HOSTNAME ?? null, queries: globalThis.webNativeFixture.queries,
        dialogs: globalThis.webNativeFixture.dialogCalls }));
      throw new Error(`Expected the Public network confirmation; retry: ${cause}; host: ${JSON.stringify(hostEnvironment)}`);
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  await waitState(current => current.status === 'off');
  assert.equal(await app.evaluate(() => globalThis.webNativeFixture.listens), 0, 'Canceling on Public creates no listener');
  await assert.rejects(readFile(automaticPath), { code: 'ENOENT' });
  const automaticConfirmations = await app.evaluate(() => globalThis.webNativeFixture.confirmations);
  assert.equal(automaticConfirmations[0].cancelId, 0);
  assert.match(automaticConfirmations[0].detail, /Android.*本机确认/);
  await app.evaluate(() => { globalThis.webNativeFixture.allowPublic = true; });
  phase = 'automatic pinned Android pairing and local confirmation';
  await page.evaluate(() => window.desktop.preferences({ theme: 'dark' }));
  await page.locator('html[data-theme="dark"]').waitFor();
  const automatic = await enableAndroid();
  await assertAndroidPairingInView();
  await capture(join(output, 'android-lan-qr-narrow-dark.png'));
  await page.setViewportSize({ width: 1320, height: 880 });
  await page.evaluate(() => window.desktop.preferences({ theme: 'light' }));
  assert.equal(await app.evaluate(() => globalThis.webNativeFixture.pickers), 0);
  assert.equal(JSON.stringify(automatic.certificate).includes('BEGIN'), false);
  const protectedRecord = await readFile(automaticPath);
  assert.equal(protectedRecord.includes('PRIVATE KEY'), false);
  const automaticOrigin = new URL(automatic.url);
  // Probe the public leaf with no HTTP data; then use an independently checked
  // leaf pin and IP for every authenticated request below.
  const peer = await new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port: Number(automaticOrigin.port), rejectUnauthorized: false }, () => {
      const cert = socket.getPeerCertificate(true);
      socket.end();
      resolve(cert);
    });
    socket.on('error', reject);
    socket.setTimeout(5000, () => socket.destroy(new Error('Peer certificate probe timed out')));
  });
  const leaf = new X509Certificate(peer.raw);
  assert.equal(leaf.fingerprint256, automatic.certificate.fingerprint);
  assert.equal(leaf.checkIP(automaticOrigin.hostname), automaticOrigin.hostname);
  assert.equal(leaf.ca, false);
  assert.ok(Date.parse(leaf.validFrom) < Date.now() && Date.parse(leaf.validTo) > Date.now());
  const pin = (options, expected = automatic.certificate.fingerprint) => ({
    ...options, checkServerIdentity: (_host, cert) => cert.fingerprint256 === expected
      ? checkServerIdentity(automaticOrigin.hostname, cert) : new Error('Android pin mismatch'),
  });
  const phoneRequest = (path, options) => requestTo(automatic.url, leaf.toString(), path, pin(options));
  await assert.rejects(requestTo(automatic.url, undefined, '/api/bootstrap'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
  await assert.rejects(requestTo(automatic.url, leaf.toString(), '/api/bootstrap', pin({}, 'incorrect')), /Android pin mismatch/);
  assert.equal((await phoneRequest('/')).status, 404, 'Automatic mode does not serve the browser client');
  await assert.rejects(action({ type: 'armPairing' }), /web-remote:unavailable/);
  const bootstrap = await phoneRequest('/api/bootstrap');
  assert.equal(bootstrap.value.browserWorkspace, undefined);
  const phone = { cookie: bootstrap.cookie, csrf: bootstrap.value.csrf };
  const pair = body => phoneRequest('/api/pair', { ...phone, body: { code: automatic.pairing.code, name: 'Automatic fixture phone', ...body } });
  assert.equal((await pair({})).status, 403, 'A browser pairing request cannot use the Android code');
  assert.equal((await pair({ client: 'android', workbench: 1, androidWorkspace: 1 })).value.phase, 'pending');
  assert.equal((await phoneRequest('/api/catalog', phone)).status, 401);
  assert.equal((await phoneRequest('/api/claim', { ...phone, body: {} })).value.phase, 'pending');
  await panel.getByRole('button', { name: '连接此设备', exact: true }).click();
  await waitState(current => current.candidates[0]?.approved);
  const claimed = await phoneRequest('/api/claim', { ...phone, body: {} });
  assert.equal(claimed.value.phase, 'ready');
  const device = { cookie: claimed.cookie, csrf: claimed.value.csrf };
  assert.equal((await phoneRequest('/api/catalog', device)).status, 200);
  await panel.getByRole('button', { name: '撤销', exact: true }).click();
  assert.equal((await phoneRequest('/api/catalog', device)).status, 401);
  await panel.getByRole('button', { name: '关闭入口并撤销全部设备', exact: true }).click();
  await waitState(current => current.status === 'off');
  await assert.rejects(phoneRequest('/api/bootstrap'));
  await app.evaluate(() => { globalThis.webNativeFixture.allowPublic = false; });
  const listenCount = await app.evaluate(() => globalThis.webNativeFixture.listens);
  const automaticConfirmationCount = await app.evaluate(() => globalThis.webNativeFixture.confirmations.length);

  phase = 'native certificate picker';
  const before = await page.evaluate(() => window.desktop.snapshot());
  const openssl = process.env.DESKTOP_TEST_OPENSSL || 'C:/Program Files/Git/usr/bin/openssl.exe';
  await promisify(execFile)(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath, '-out', certPath, '-days', '1', '-subj', '/CN=isolated-web-native',
    '-addext', 'subjectAltName=IP:10.64.0.2,IP:127.0.0.1', '-addext', 'basicConstraints=critical,CA:FALSE',
    '-addext', 'extendedKeyUsage=serverAuth'], { timeout: 15000, windowsHide: true });
  const ca = await readFile(certPath);
  const picker = panel.getByRole('button', { name: '局域网接口', exact: true });
  await picker.click();
  await page.getByRole('menuitemradio', { name: '选择接口', exact: true }).click();
  const advanced = panel.locator('summary').filter({ hasText: '高级：浏览器与自备证书' });
  await advanced.click();
  await advanced.locator('..').evaluate(element => Promise.all(element.querySelector('.cap-disclosure-body').getAnimations().map(animation => animation.finished)));
  const importCertificate = panel.getByRole('button', { name: '导入 PEM 证书与私钥', exact: true });
  await importCertificate.click();
  assert.equal((await state()).certificate, undefined, 'Canceling the native picker grants nothing');
  await importCertificate.click();
  await waitState(current => Boolean(current.certificate));
  assert.equal((await state()).status, 'off');
  assert.equal(await accessQr.count(), 0, 'Disabled access must not show a QR code');
  assert.equal(await app.evaluate(() => globalThis.webNativeFixture.listens), listenCount);
  assert.equal(JSON.stringify((await state()).certificate).includes('BEGIN'), false);
  phase = 'Public network selection and host confirmation';
  const network = (await state()).networks[0];
  assert.equal(network.category, 'Public');
  assert.equal(network.profileName, 'Fixture Wi-Fi');
  const enable = panel.getByRole('button', { name: '启用浏览器访问', exact: true });
  assert.equal(await enable.isDisabled(), true, 'Importing a certificate must not select a network');
  await selectNetwork();
  await app.evaluate(() => { globalThis.webNativeFixture.networkProfile = 'replacement-native-profile'; });
  await panel.getByRole('button', { name: '刷新接口', exact: true }).click();
  await waitState(current => current.networks[0]?.signature !== network.signature);
  await page.waitForFunction(() =>
    document.querySelector('.web-remote-setup .scheduled-select > button > span')?.textContent === '选择接口');
  assert.equal(await enable.isDisabled(), true, 'A changed profile must clear selection even at the same address');
  await selectNetwork();
  await panel.getByText(/此网络被 Windows 标记为公用/).waitFor();
  for (const theme of ['light', 'dark']) {
    for (const width of [1320, 900]) {
      await page.setViewportSize({ width, height: 880 });
      await page.evaluate(theme => window.desktop.preferences({ theme }), theme);
      await page.keyboard.press('Tab');
      await picker.focus();
      const focus = await picker.evaluate(element => {
        const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
        const extent = Number.parseFloat(style.outlineWidth) + Math.max(0, Number.parseFloat(style.outlineOffset));
        const clipped = [];
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
          const css = getComputedStyle(parent), bounds = parent.getBoundingClientRect();
          const left = bounds.left + parent.clientLeft, top = bounds.top + parent.clientTop;
          if (/(auto|hidden|scroll|clip)/.test(css.overflowX)
            && (rect.left - extent < left - 0.5 || rect.right + extent > left + parent.clientWidth + 0.5))
            clipped.push(`${parent.className}:x`);
          if (/(auto|hidden|scroll|clip)/.test(css.overflowY)
            && (rect.top - extent < top - 0.5 || rect.bottom + extent > top + parent.clientHeight + 0.5))
            clipped.push(`${parent.className}:y`);
        }
        return { active: document.activeElement === element, extent, clipped,
          overflow: document.documentElement.scrollWidth > innerWidth };
      });
      assert.equal(focus.active, true);
      assert.equal(focus.extent, 4, 'Keep the complete shared focus ring');
      assert.deepEqual(focus.clipped, [], `${theme}/${width} must not clip any side of the focus ring`);
      assert.equal(focus.overflow, false);
      await capture(join(output, `native-public-${theme}-${width}.png`));
    }
  }
  await page.setViewportSize({ width: 1320, height: 880 });
  await page.evaluate(() => window.desktop.preferences({ theme: 'light' }));
  await capture(join(output, 'native-public-network.png'));
  await enable.click();
  await waitState(current => current.status === 'off');
  assert.equal(await app.evaluate(() => globalThis.webNativeFixture.listens), listenCount,
    'Canceling the native Public confirmation must not bind a listener');
  const confirmations = (await app.evaluate(() => globalThis.webNativeFixture.confirmations)).slice(automaticConfirmationCount);
  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].defaultId, 0);
  assert.equal(confirmations[0].cancelId, 0);
  assert.deepEqual(confirmations[0].buttons, ['取消', '仅本次启用']);
  assert.match(confirmations[0].detail, /Fixture Wi-Fi.*Isolated native fixture/);
  assert.equal(await accessQr.count(), 0, 'Canceling the confirmation must not show a QR code');
  await app.evaluate(() => { globalThis.webNativeFixture.allowPublic = true; });
  await enable.click();
  await waitState(current => current.status === 'listening');
  assert.equal(await app.evaluate(() => globalThis.webNativeFixture.confirmations.length), automaticConfirmationCount + 2,
    'A canceled decision cannot be reused by the next start');
  const start = async () => {
    const selected = (await state()).networks.find(item => item.id === network.id);
    assert.ok(selected);
    return action({ type: 'start', networkId: selected.id, networkSignature: selected.signature });
  };
  let origin = (await state()).url;
  const firstOrigin = origin;
  const firstMatrix = await accessMatrix(origin);
  assert.ok(firstMatrix);
  await capture(join(output, 'native-access-qr.png'), accessQr);
  const request = (path, options) => requestTo(origin, ca, path, options);
  const authorize = async ({ browserWorkspace = false, android = false, localAddress = android ? '127.0.0.2' : '127.0.0.1' } = {}) => {
    const workspaceAccess = browserWorkspace || android;
    // Simulated devices use different loopback source addresses, so each
    // retains the same real per-source request budget it would have on a LAN.
    const browser = await request('/api/bootstrap', { localAddress });
    assert.equal(browser.value.phase, 'pair');
    assert.match(browser.headers['set-cookie'][0], /Path=\/; Secure; HttpOnly; SameSite=Strict/);
    const auth = { cookie: browser.cookie, csrf: browser.value.csrf, localAddress };
    const matrix = await accessMatrix(origin);
    const current = await action(android ? { type: 'armPairing', client: 'android' } : { type: 'armPairing' });
    if (android) await panel.getByRole('img', { name: 'Android App 配对二维码', exact: true }).waitFor();
    else await panel.getByText(current.pairing.code, { exact: true }).waitFor();
    assert.equal(await accessMatrix(origin), matrix, 'Arming pairing must not change the address QR code');
    assert.equal((await request('/api/pair', { ...auth, body: { code: current.pairing.code, name: 'Native fixture phone',
      ...(android ? { client: 'android', workbench: 1, androidWorkspace: 1 } : browserWorkspace ? { browserWorkspace: 1 } : {}) } })).value.phase, 'pending');
    assert.equal((await request('/api/catalog', auth)).status, 401);
    assert.equal((await request('/api/claim', { ...auth, body: {} })).value.phase, 'pending');
    const candidate = panel.locator('.web-remote-candidate');
    await candidate.getByText('Native fixture phone', { exact: true }).waitFor();
    const approve = panel.getByRole('button', { name: workspaceAccess ? '连接此设备' : '确认授权', exact: true });
    if (workspaceAccess) {
      assert.equal(browser.value[android ? 'androidWorkspace' : 'browserWorkspace'], 1);
      assert.equal(await candidate.getByRole('checkbox').count(), 0, 'Confirm the device, not each project or capability');
      await candidate.getByText(/此设备可访问整个工作台/).waitFor();
      if (browserWorkspace) await candidate.getByText(/独立会话和之后新增的项目/).waitFor();
      assert.equal(await approve.isEnabled(), true);
      await capture(join(output, android ? 'android-workspace-pairing.png' : 'browser-workspace-pairing.png'));
    } else {
      assert.equal(await approve.isDisabled(), true);
      await panel.locator('.remote-scope label').filter({ hasText: 'Allowed project' }).getByRole('checkbox').check();
      assert.equal(await approve.isDisabled(), true, 'Selecting scope is not certificate trust confirmation');
      await panel.getByRole('checkbox', { name: /已在手机核对 HTTPS/ }).check();
    }
    await approve.click();
    const approved = await waitState(current => current.candidates[0]?.approved);
    const claimed = await request('/api/claim', { ...auth, body: {} });
    assert.equal(claimed.value.phase, 'ready');
    assert.equal(claimed.value.workbench, android ? 1 : undefined);
    assert.equal(claimed.value.canSend, workspaceAccess || undefined);
    assert.equal(claimed.value.canControl, workspaceAccess || undefined);
    assert.equal(claimed.value.canAutoApprove, android || undefined);
    assert.equal(claimed.value.projectTools, android ? 1 : undefined);
    assert.equal(claimed.value.canSchedule, android || undefined);
    assert.equal(claimed.value.modelPicker, android ? 1 : undefined);
    assert.equal(claimed.value.permissionPicker, android ? 1 : undefined);
    assert.ok(claimed.cookie !== browser.cookie, 'Claim must rotate the browser credential');
    assert.equal((await request('/api/catalog', auth)).status, 401);
    assert.equal((await state()).devices.find(device => device.id === approved.candidates[0].id)?.workspaceAccess, workspaceAccess || undefined);
    return { cookie: claimed.cookie, csrf: claimed.value.csrf, localAddress, deviceId: approved.candidates[0].id };
  };
  phase = 'pair, local approval and real native catalog';
  assert.equal((await request('/')).status, 200, 'Serve the built browser document');
  const fontName = (await readdir(join(build, 'web-remote/assets'))).find(name => /^KaTeX_Main-Regular-.*\.woff2$/u.test(name));
  assert.ok(fontName, 'Built KaTeX browser font must exist');
  const font = await request(`/assets/${fontName}`);
  assert.equal(font.status, 200);
  assert.equal(font.headers['content-type'], 'font/woff2');
  assert.ok(font.text.startsWith('wOF2'));
  let auth = await authorize();
  const catalog = await request('/api/catalog', auth);
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.value.projects.map(project => project.name), ['Allowed project']);
  assert.deepEqual(catalog.value.sessions.map(session => session.name).sort(), ['Native named session', 'Step Code']);
  assertWebCatalog(catalog.value, [allowed, hidden, 'web-native-', 'PRIVATE-FIRST-MESSAGE-MUST-NOT-LEAVE']);
  const named = catalog.value.sessions.find(session => session.name === 'Native named session');
  const transcriptPath = `/api/transcript/${named.id}`;
  assert.equal((await request('/api/activity')).status, 401);
  assert.deepEqual((await request('/api/activity', auth)).value, { sessions: [] }, 'cold histories are not active');
  assert.equal((await request(transcriptPath)).status, 401);
  const transcript = await request(transcriptPath, auth);
  assert.equal(transcript.status, 200);
  assert.ok(transcript.value.messages.some(message => message.role === 'user'
    && message.text === 'PRIVATE-FIRST-MESSAGE-MUST-NOT-LEAVE'));
  assert.ok(!transcript.text.includes(allowed));
  for (const path of ['/api/history', '/api/send', '/api/rpc', '/api/files'])
    assert.equal((await request(path, auth)).status, 404);
  await capture(join(output, 'native-authorized.png'));
  phase = 'revoke, stop and epoch invalidation';
  await panel.getByRole('button', { name: '撤销', exact: true }).click();
  await waitState(current => !current.devices.length);
  assert.equal((await request('/api/catalog', auth)).status, 401);
  assert.equal((await request(transcriptPath, auth)).status, 401);
  assert.equal((await request('/api/activity', auth)).status, 401);
  auth = await authorize();
  await panel.getByRole('button', { name: '关闭入口并撤销全部设备', exact: true }).click();
  await waitState(current => current.status === 'off');
  await accessQr.waitFor({ state: 'detached' });
  await assert.rejects(request('/api/catalog', auth));
  await start();
  origin = (await state()).url;
  const restartedMatrix = await accessMatrix(origin);
  assert.ok(restartedMatrix);
  if (origin !== firstOrigin) assert.notEqual(restartedMatrix, firstMatrix, 'Use the new listener address after restart');
  assert.equal(await app.evaluate(() => globalThis.webNativeFixture.confirmations.length), automaticConfirmationCount + 3,
    'Stopping access must require a fresh Public confirmation');
  assert.equal((await request('/api/catalog', auth)).status, 401, 'Reopening cannot revive the old credential');
  const after = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(after.runtimeId, before.runtimeId);
  assert.equal(after.draftId, before.draftId);
  assert.deepEqual(after.runtimes, before.runtimes, 'Reading the native directory cannot start a session worker');
  assert.deepEqual(modelRequests, []);
  assert.equal(modelError, undefined);
  phase = 'one-click browser workspace pairing and independent catalog';
  const writer = await authorize({ browserWorkspace: true });
  if (taskCandidate) {
    await page.evaluate(provider => window.desktop.saveProvider(provider, 'isolated-configuration-key'), configurationProvider);
    await page.waitForFunction(async () => !(await window.desktop.snapshot()).providerSettingsPending);
    assert.equal((await request('/api/catalog', writer)).status, 200);
  }
  const writerCatalog = (await request('/api/catalog', writer)).value;
  assert.deepEqual(writerCatalog.projects.map(item => item.independent ? 'Independent chats' : item.name),
    ['Independent chats', 'Allowed project', 'Hidden project']);
  const [browserIndependent, project] = writerCatalog.projects;
  assert.equal(browserIndependent.canCreate, undefined);
  const browserIndependentChat = writerCatalog.sessions.find(item => item.name === 'Independent fixture chat');
  assert.equal(browserIndependentChat.projectId, browserIndependent.id);
  assert.equal((await request(`/api/transcript/${browserIndependentChat.id}`, writer)).status, 200);
  assert.ok(!writerCatalog.sessions.some(item => ['Archived session', 'Child session'].includes(item.name)));
  phase = 'first browser text in a new Ask session without activating it on Desktop';
  const cold = writerCatalog.sessions.find(session => session.name === 'Step Code');
  assert.equal(project.canCreate, true);
  const createPath = `/api/project/${project.id}`;
  const creation = { id: randomUUID(), message: first };
  allowFixtureModel = true;
  const created = await request(`${createPath}/send`, { ...writer, body: creation, timeout: 25000 });
  assert.equal(created.status, 200, created.text);
  assert.equal(created.value.status, 'accepted');
  assert.match(created.value.session.id, /^[\w-]{43}$/u);
  assert.equal(created.value.session.projectId, project.id);
  const target = `/api/transcript/${created.value.session.id}`;
  assert.deepEqual((await request(`${createPath}/send-status`, { ...writer, body: { id: creation.id } })).value, created.value);
  assert.deepEqual((await request(`${createPath}/send`, { ...writer, body: creation })).value, created.value);
  const waitNative = async (path, predicate, device = writer) => {
    const deadline = Date.now() + 10000;
    for (;;) {
      if (modelError) throw modelError;
      const data = await request(path, device);
      if (data.status === 200 && predicate(data.value)) return data.value;
      const endpoint = path.split('/').at(-1);
      const state = endpoint === 'controls' && data.value
        ? `; decisions=${data.value.decisions?.map(item => item.kind).join(',') ?? 'none'}, localOnly=${!!data.value.localOnly}`
        : '';
      assert.ok(Date.now() < deadline, `Native operation did not converge: ${phase} (${endpoint}, ${data.status}${state}); recent mobile fixture steps: ${mobileRequests.slice(-8).join(', ')}`);
      await new Promise(resolve => setTimeout(resolve, 260));
    }
  };
  const initial = await waitNative(`${target}/live`, value => value?.messages.some(item => item.text.includes(partial)));
  assert.ok(initial.messages.some(item => item.role === 'user' && item.text === first));
  assert.equal(initial.sendReady, false);
  if (taskCandidate) {
    phase = 'paired Web device survives display update and streaming credential rejection';
    const devicesBeforeSettings = (await state()).devices.map(device => device.id).sort();
    assert.ok(devicesBeforeSettings.includes(writer.deviceId));
    const renamed = await page.evaluate(provider => window.desktop.saveProvider({ ...provider, name: 'Web fixture renamed' }),
      configurationProvider);
    assert.equal(renamed.providerSettingsPending, false);
    assert.equal(renamed.providerUpdate.impact, 'display');
    assert.equal((await page.evaluate(() => window.desktop.settings())).providers.find(
      provider => provider.id === configurationProvider.id)?.name, 'Web fixture renamed');
    await assert.rejects(page.evaluate(provider => window.desktop.saveProvider(
      { ...provider, name: 'Web fixture renamed' }, 'replacement-isolated-key'), configurationProvider), /provider:requires-idle/);
    assert.deepEqual((await state()).devices.map(device => device.id).sort(), devicesBeforeSettings);
    assert.equal((await request('/api/catalog', writer)).status, 200);
    assert.equal((await request(`${target}/live`, writer)).value.sendReady, false);
    await writeFile(join(output, 'provider-joint-result.json'), JSON.stringify({
      passedAt: new Date().toISOString(), mode: 'source', runtimeCommit: manifest.commit,
      patchedTree: manifest.patchedTree,
      bundleSha256: 'f88df1eda0daf7a2f306dca1a9e6ae90c17d5d281278eacfde9e63821f379344',
      scope: 'Simulated paired browser on verified loopback TLS, isolated local HTTP model and temporary Desktop profile.',
      passed: ['display-only provider update while a remote turn streams',
        'credential replacement rejected while the remote turn streams',
        'paired device and authenticated catalog remain available after both changes'],
      limitations: 'Not a real device, LAN, external provider, system trust or packaged application.',
    }, null, 2) + '\n');
  }
  // Remote-created workers deliberately start with a dedicated Ask/Cron scope.
  const firstSendTransport = 'process';
  assert.deepEqual(await app.evaluate(() => globalThis.webNativeFixture.firstSendRoutes), [firstSendTransport],
    'The first browser turn must reach its dedicated executor exactly once');
  const firstStop = (await waitNative(`${target}/controls`, value => value?.stop)).stop;
  const tasks = await request(`${target}/tasks`, writer);
  assert.equal(tasks.status, 200, tasks.text);
  assert.deepEqual(tasks.value.tasks, []);
  assert.equal(tasks.value.outcome, 'running');
  const changes = await request(`${target}/changes`, writer);
  assert.equal(changes.status, 200, changes.text);
  assert.deepEqual(changes.value, { files: [], added: 0, removed: 0, incomplete: false });
  stream.end(chunk({ content: `\n\n${final}` }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  await waitNative(`${target}/live`, value => value?.sendReady && value.messages.at(-1)?.text.includes(final));
  const during = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(during.runtimeId, before.runtimeId);
  assert.equal(during.draftId, before.draftId);
  phase = 'existing session send and real exact stop';
  const sent = await request(`${target}/send`, { ...writer, body: { id: randomUUID(), message: followup } });
  assert.deepEqual(sent.value, { status: 'accepted' });
  await waitNative(`${target}/live`, value => value?.messages.some(item => item.text.includes(stopping)));
  const active = await waitNative(`${target}/controls`, value => value?.stop && value.stop !== firstStop);
  const stop = id => request(`${target}/interrupt`, { ...writer, body: { id } });
  assert.equal((await stop(firstStop)).status, 409, 'The earlier browser stop token cannot interrupt a replacement turn');
  assert.deepEqual((await stop(active.stop)).value, { status: 'stopped' });
  assert.equal((await stop(active.stop)).status, 409);
  await waitNative(`${target}/controls`, value => value && !value.stop);
  assert.deepEqual(modelRequests, [first, followup]);
  const nextDecision = async (path, matches, device = writer) => (await waitNative(`${path}/controls`,
    value => value?.decisions.some(matches), device)).decisions.find(matches);
  const decision = (path, kind) => nextDecision(path, item => item.kind === kind);
  const decide = (path, item, option, form, device = writer) => request(`${path}/decision`, {
    ...device, body: { id: item.id, option, ...(form ? { form } : {}) },
  });
  const submitted = { status: 'submitted' };
  const allowTool = async (path, name, excluded) => {
    const item = await nextDecision(path, item => item.kind === 'permission' && item.id !== excluded
      && item.text.includes(`\nTool: ${name}\n`));
    assert.deepEqual((await decide(path, item, 0)).value, submitted);
    return item.id;
  };
  phase = 'live task, file permission and applied edit receipt';
  const inspected = await request(`${createPath}/send`, { ...writer, timeout: 25000,
    body: { id: randomUUID(), message: phonePrompts.inspect } });
  assert.equal(inspected.value?.status, 'accepted', inspected.text);
  const inspection = `/api/transcript/${inspected.value.session.id}`;
  await allowTool(inspection, 'task_create');
  const started = await allowTool(inspection, 'task_update');
  const permission = await nextDecision(inspection, item => item.kind === 'permission' && item.text.includes('\nTool: edit_file\n'));
  assert.match(permission.text, /phone-note\.txt/u);
  assert.equal(await readFile(join(allowed, phoneNote.path), 'utf8'), phoneNote.before);
  await waitNative(`${inspection}/tasks`, value => value?.tasks.some(task => task.status === 'in_progress'));
  assert.deepEqual((await decide(inspection, permission, 0)).value, submitted);
  assert.equal((await decide(inspection, permission, 0)).status, 409);
  await allowTool(inspection, 'task_update', started);
  const finishedTasks = await waitNative(`${inspection}/tasks`, value => value?.tasks.some(task => task.status === 'completed'));
  assert.deepEqual(finishedTasks.tasks.map(task => task.status), ['completed']);
  const changed = await waitNative(`${inspection}/changes`, value => value?.files.some(file => file.path === phoneNote.path));
  assert.equal(changed.added, 1);
  assert.equal(changed.removed, 1);
  assert.equal(await readFile(join(allowed, phoneNote.path), 'utf8'), phoneNote.after);
  phase = 'allowing a structured question is not answering it';
  await waitNative(`${inspection}/live`, value => value?.sendReady);
  const asked = await request(`${inspection}/send`, { ...writer, body: { id: randomUUID(), message: phonePrompts.question } });
  assert.deepEqual(asked.value, { status: 'accepted' });
  const questionPermission = await decision(inspection, 'question-permission');
  assert.deepEqual((await decide(inspection, questionPermission, 0)).value, submitted);
  const question = await decision(inspection, 'question');
  assert.notEqual(question.id, questionPermission.id);
  assert.deepEqual(question.form[0].options, ['UI check', 'Unit test']);
  assert.deepEqual((await decide(inspection, question, 0, { q0: '0' })).value, submitted);
  await waitNative(`${inspection}/live`, value => value?.sendReady && value.messages.at(-1)?.text.includes('Received: UI check.'));
  await waitNative(`${inspection}/tasks`, value => value?.history.some(plan => plan.tasks.some(task => task.status === 'completed')));
  assert.deepEqual((await request(`${inspection}/changes`, writer)).value.files, []);
  phase = 'browser reuses the configured executor of a Desktop-opened session';
  const selected = await page.evaluate(() => window.desktop.switchSession('web-native-named'));
  await waitForSessionFixtureTools(page, selected.runtimeId);
  const writerNamed = (await request('/api/catalog', writer)).value.sessions.find(session => session.name === 'Native named session');
  const planTarget = `/api/transcript/${writerNamed.id}`;
  await waitNative(`${planTarget}/live`, value => value?.sendReady);
  assert.deepEqual((await request(`${planTarget}/send`, { ...writer, body: { id: randomUUID(), message: onDesktop } })).value,
    { status: 'accepted' });
  await waitNative(`${planTarget}/live`, value => value?.messages.some(item => item.text.includes(stopping)));
  const existingSendTransport = useResident ? 'resident' : 'process';
  assert.deepEqual(await app.evaluate(() => globalThis.webNativeFixture.existingSendRoutes), [existingSendTransport],
    'The browser must send exactly once through the existing Desktop session executor');
  const desktopActivity = status => value => value?.sessions.some(session => session.id === writerNamed.id && session.status === status);
  await waitNative('/api/activity', desktopActivity('running'));
  const desktopStop = (await waitNative(`${planTarget}/controls`, value => value?.stop)).stop;
  const stopDesktop = () => request(`${planTarget}/interrupt`, { ...writer, body: { id: desktopStop } });
  assert.deepEqual((await stopDesktop()).value, { status: 'stopped' });
  await waitNative('/api/activity', desktopActivity('interrupted'));
  await waitNative(`${planTarget}/controls`, value => value && !value.stop);
  assert.equal((await stopDesktop()).status, 409, 'The stopped Desktop turn cannot be interrupted again');
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).runtimeId, selected.runtimeId);
  assert.deepEqual(modelRequests, [first, followup, onDesktop]);

  phase = 'review a Desktop-started Plan and distinguish revision from approval';
  await page.evaluate(async ({ runtimeId, message }) => {
    await window.desktop.command('set_launch_mode', { mode: 'plan', enabled: true }, runtimeId);
    await window.desktop.command('prompt', { message }, runtimeId);
  }, { runtimeId: selected.runtimeId, message: phonePrompts.plan });
  const waitPlan = async () => {
    for (let i = 0; i < 3; i++) {
      const item = await nextDecision(planTarget, item => item.kind === 'plan' || item.kind === 'permission');
      if (item.kind === 'plan') return item;
      assert.match(item.text, /\nTool: (?:write_file|exit_plan_mode)\n/u);
      assert.deepEqual((await decide(planTarget, item, 0)).value, submitted);
    }
    assert.fail('Expected Plan review after authorizing preparation tools');
  };
  const original = await waitPlan();
  assert.match(original.text, /# Phone acceptance plan/u);
  assert.deepEqual((await decide(planTarget, original, 1)).value, submitted);
  const feedback = await decision(planTarget, 'plan-feedback');
  assert.deepEqual((await decide(planTarget, feedback, 0, { c0: 'Add a verification step' })).value, submitted);
  const revised = await waitPlan();
  assert.notEqual(revised.id, original.id);
  assert.match(revised.text, /# Revised phone acceptance plan/u);
  assert.equal((await decide(planTarget, original, 0)).status, 409);
  assert.deepEqual((await decide(planTarget, revised, 0)).value, submitted);
  await waitNative(`${planTarget}/live`, value => value?.messages.at(-1)?.text.includes('Plan approved.'));
  phase = 'Android workspace grant, quoted first turn and verified session permission';
  const beforeMobile = await page.evaluate(() => window.desktop.snapshot());
  const android = await authorize({ android: true });
  const androidCatalog = (await request('/api/catalog', android)).value;
  assert.deepEqual(androidCatalog.projects.map(item => item.independent ? 'Independent chats' : item.name),
    ['Independent chats', 'Allowed project', 'Hidden project']);
  const independentGroup = androidCatalog.projects[0];
  assert.equal(independentGroup.canCreate, true);
  const independentChat = androidCatalog.sessions.find(item => item.name === 'Independent fixture chat');
  assert.equal(independentChat.projectId, independentGroup.id);
  assert.equal((await request(`/api/transcript/${independentChat.id}`, android)).status, 200);
  assert.ok(!androidCatalog.sessions.some(item => ['Archived session', 'Child session'].includes(item.name)));
  const androidProject = androidCatalog.projects.find(item => item.name === project.name);
  assert.equal(androidProject.canCreate, true);
  assert.notEqual(androidProject.id, project.id, 'Project handles belong to a particular device grant');
  phase = 'Android saved transcript image and original output over native TLS';
  const androidMedia = { ...android, headers: { 'X-DFSC-Android-Media': '1' } };
  const mediaTarget = `/api/transcript/${androidCatalog.sessions.find(session => session.name === named.name).id}`;
  const rich = await request(mediaTarget, androidMedia);
  assert.equal(rich.status, 200, rich.text);
  const richReply = rich.value.messages.find(message => message.text.includes('./reading-anchor.svg'));
  const plainReply = transcript.value.messages.find(message => message.text === richReply?.text);
  assert.ok(richReply?.images && richReply.outputs && plainReply, rich.text);
  assert.equal(richReply.images[0].reference, './reading-anchor.svg');
  assert.equal(richReply.outputs[0].file.name, 'reading-report.csv');
  assert.equal(plainReply.images, undefined);
  assert.equal(plainReply.outputs, undefined);
  const chartPath = `${mediaTarget}/media/${richReply.images[0].id}`;
  const reportPath = `${mediaTarget}/media/${richReply.outputs[0].file.id}`;
  const reportMeta = await request(reportPath, { ...androidMedia, method: 'HEAD' });
  assert.equal(reportMeta.status, 200);
  assert.equal(reportMeta.bytes.length, 0);
  assert.equal(Number(reportMeta.headers['content-length']), mediaFixture.report.length);
  for (const [path, expected, mime] of [[chartPath, mediaFixture.chart, 'image/svg+xml'],
    [reportPath, mediaFixture.report, 'application/octet-stream']]) {
    const asset = await request(path, androidMedia);
    assert.equal(asset.status, 200, asset.text);
    assert.equal(asset.headers['content-type'], mime);
    assert.deepEqual(asset.bytes, expected);
  }
  assert.equal((await request(chartPath, android)).status, 403);
  assert.equal((await request(`/api/transcript/${independentChat.id}/media/${richReply.images[0].id}`, androidMedia)).status, 404);
  const mobileCreate = `/api/project/${androidProject.id}`;
  const independentCreate = `/api/project/${independentGroup.id}`;
  const independentFolders = await readdir(dirname(independent));
  const coldTarget = `/api/transcript/${cold.id}`;
  const requestedModel = { provider: 'fixture', id: 'fixture-b', thinkingLevel: 'high' };
  const automaticModel = { ...requestedModel, id: 'fixture', thinkingLevel: 'low' };
  phase = 'Android model catalogs do not activate or create a session';
  const projectModels = await request(`${mobileCreate}/models`, android);
  assert.equal(projectModels.status, 200, projectModels.text);
  assert.deepEqual(projectModels.value.current, automaticModel);
  assert.deepEqual(projectModels.value.models.filter(model => model.provider === 'fixture').map(model => model.id), ['fixture', 'fixture-b']);
  assert.doesNotMatch(projectModels.text, /isolated-fixture-only|baseUrl|127\.0\.0\.1/);
  const independentModels = await request(`${independentCreate}/models`, android);
  assert.equal(independentModels.status, 200, independentModels.text);
  assert.deepEqual(independentModels.value, projectModels.value, 'New independent chats use Desktop model defaults');
  assert.deepEqual(await readdir(dirname(independent)), independentFolders, 'Reading models does not allocate a workspace');
  const coldModels = await request(`${coldTarget}/models`, android);
  assert.equal(coldModels.status, 200, coldModels.text);
  assert.equal(coldModels.value.current, undefined, 'Cold chat does not claim the Desktop default as its current model');
  assert.ok(coldModels.value.models.some(model => model.id === requestedModel.id && model.thinkingLevels.includes('high')));
  assert.deepEqual((await page.evaluate(() => window.desktop.snapshot())).runtimes, beforeMobile.runtimes);
  phase = 'Android isolated project usage';
  const usage = await request(`${mobileCreate}/usage`, { ...android, timeout: 40000 });
  assert.equal(usage.status, 200, usage.text);
  assert.equal(usage.value.days.length, 365);
  assert.equal(usage.value.days.reduce((sum, day) => sum + day.official, 0), 1234, 'The hidden project must not be included');
  assert.ok(usage.value.days.every(day => !day.samples.length && day.plan === null && day.api === null && day.usd === null));
  assert.doesNotMatch(usage.text, /internal-usage-model|Hidden usage fixture/);
  phase = 'Android quoted first turn and model approval policy';
  const ask = { permission: 'ask', expectedPlan: false };
  const sendMobile = (path, message, options = {}, id = randomUUID(), device = android) => request(`${path}/send`, {
    ...device, timeout: 35000, body: { id, message, options: { ...ask, ...options } },
  });
  const createId = randomUUID();
  const quotes = [{ role: 'assistant', text: mobile.quote }];
  const firstOptions = { permission: 'approve-for-me', quotes, model: requestedModel };
  const newChat = await sendMobile(mobileCreate, mobile.first, firstOptions, createId);
  assert.equal(newChat.value?.status, 'accepted', newChat.text);
  assert.equal(newChat.value.session.projectId, androidProject.id);
  const mobileTarget = `/api/transcript/${newChat.value.session.id}`;
  assert.deepEqual((await request(`${mobileCreate}/send-status`, { ...android, body: { id: createId } })).value, newChat.value);
  assert.deepEqual((await sendMobile(mobileCreate, mobile.first, firstOptions, createId)).value, newChat.value);
  assert.equal((await sendMobile(mobileCreate, mobile.first,
    { ...firstOptions, model: { ...requestedModel, thinkingLevel: 'low' } }, createId)).status, 409);
  const readyMobile = (path, predicate, device = android) => waitNative(`${path}/live`, predicate, device);
  const responds = (value, result) => value?.ready && value.transcript?.messages.at(-1)?.text === result;
  const mobilePost = (path, body, device) => request(path, { ...device, body });
  const mobileStatus = (path, id, predicate, device) => waitNative(path, predicate, { ...device, body: { id } });
  const permissionEdit = async (path, expected, preset, device = android) => {
    const id = randomUUID(), status = `${path}/permission-status`;
    const start = await mobilePost(`${path}/permission`, { id, expected, preset }, device);
    assert.equal(start.status, 200, start.text);
    const result = start.value.status === 'pending' && !start.value.confirmation
      ? await mobileStatus(status, id, value => value?.status !== 'pending' || value?.confirmation, device) : start.value;
    return { id, ...result };
  };
  const quoted = await readyMobile(mobileTarget, value => responds(value, 'Android quote read.'));
  assert.equal(quoted.permission, 'approve-for-me');
  assert.deepEqual(quoted.model, requestedModel);
  assert.deepEqual(quoted.transcript.messages.find(message => message.text === mobile.first).quotes, quotes);
  assert.equal((await sendMobile(mobileTarget, mobile.stale)).value?.status, 'not-ready', 'Existing policy must not silently change');
  const afterMobile = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(afterMobile.runtimeId, beforeMobile.runtimeId);
  assert.equal(afterMobile.draftId, beforeMobile.draftId);

  phase = 'Android first independent turn and its device-scoped receipt';
  const independentId = randomUUID();
  const independentSend = await sendMobile(independentCreate, mobile.independent, { model: requestedModel }, independentId);
  assert.equal(independentSend.value?.status, 'accepted', independentSend.text);
  assert.equal(independentSend.value.session.projectId, independentGroup.id);
  const freshIndependent = (await readdir(dirname(independent))).filter(folder => !independentFolders.includes(folder));
  assert.equal(freshIndependent.length, 1);
  assert.match(freshIndependent[0], /^[\da-f-]{36}$/u);
  const independentTarget = `/api/transcript/${independentSend.value.session.id}`;
  const independentLive = await readyMobile(independentTarget, value => responds(value, 'Android independent chat received.'));
  assert.deepEqual(independentLive.model, requestedModel);
  assert.deepEqual((await request(`${independentCreate}/send-status`, { ...android, body: { id: independentId } })).value, independentSend.value);
  assert.deepEqual((await sendMobile(independentCreate, mobile.independent, { model: requestedModel }, independentId)).value, independentSend.value);
  const afterIndependent = (await request('/api/catalog', android)).value;
  assert.deepEqual(afterIndependent.projects, androidCatalog.projects, 'A new independent chat does not register a project');
  assert.equal(afterIndependent.sessions.find(item => item.id === independentSend.value.session.id)?.projectId, independentGroup.id);
  assert.equal((await request(independentTarget, writer)).status, 200, 'The browser grant includes later independent chats');
  const localIndependent = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(localIndependent.runtimeId, beforeMobile.runtimeId);
  assert.equal(localIndependent.draftId, beforeMobile.draftId);
  assert.ok(localIndependent.sessions.some(item => item.independent && item.cwd === join(dirname(independent), freshIndependent[0])));

  phase = 'Android cold permission switching without changing the active Desktop chat';
  assert.equal((await request(`${coldTarget}/live`, android)).value.permissionReady, true);
  assert.equal((await permissionEdit(coldTarget, 'ask', 'approve-for-me')).status, 'applied');
  await readyMobile(coldTarget, value => value?.permission === 'approve-for-me');
  assert.equal((await permissionEdit(coldTarget, 'approve-for-me', 'ask')).status, 'applied');
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).runtimeId, beforeMobile.runtimeId);

  phase = 'Android cold Ask continuation, explicit Plan entry and stale Plan protection';
  assert.equal((await sendMobile(coldTarget, mobile.plan, { mode: 'plan' })).value?.status, 'accepted');
  const planned = await readyMobile(coldTarget, value => responds(value, 'Android Plan is active.'));
  assert.equal(planned.plan, true);
  assert.deepEqual(planned.model, automaticModel);
  assert.equal((await sendMobile(coldTarget, mobile.stale)).value?.status, 'not-ready');
  assert.equal((await request(`${coldTarget}/live`, android)).value.plan, true, 'Stale Android options cannot exit Plan');
  phase = 'Android switches a resident chat and rejects stale selections without dispatch';
  for (const unavailable of [{ ...requestedModel, id: 'fixture-missing' }, { ...requestedModel, thinkingLevel: 'xhigh' }]) {
    const invalidId = randomUUID();
    const reply = await sendMobile(coldTarget, 'ANDROID-MODEL-MUST-NOT-DISPATCH', { expectedPlan: true, model: unavailable }, invalidId);
    assert.deepEqual(reply.value, { status: 'model-unavailable' });
    assert.deepEqual((await request(`${coldTarget}/send-status`, { ...android, body: { id: invalidId } })).value, reply.value);
  }
  assert.deepEqual((await request(`${coldTarget}/live`, android)).value.model, automaticModel);
  assert.equal((await sendMobile(coldTarget, mobile.ordinary, { expectedPlan: true, model: requestedModel })).value?.status, 'accepted');
  const switched = await readyMobile(coldTarget, value => responds(value, 'Android Plan has exited.'));
  assert.equal(switched.plan, false);
  assert.deepEqual(switched.model, requestedModel);
  assert.ok(switched.transcript.messages.some(message => message.text === mobile.plan), 'Switching does not replace prior history');
  assert.deepEqual(modelSwitchRequests, [
    { message: mobile.first, model: requestedModel.id, effort: 'high' },
    { message: mobile.plan, model: automaticModel.id, effort: 'low' },
    { message: mobile.ordinary, model: requestedModel.id, effort: 'high' },
  ]);
  const unchangedModel = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(unchangedModel.runtimeId, beforeMobile.runtimeId);
  assert.equal(unchangedModel.state?.model?.id, beforeMobile.state?.model?.id);
  assert.deepEqual((await request(`${mobileCreate}/models`, android)).value.current, automaticModel);

  phase = 'Android one-turn Ultracode and completion review';
  assert.equal((await sendMobile(mobileTarget, mobile.ultra, { permission: 'approve-for-me', ultracode: true })).value?.status, 'accepted');
  const ultra = await readyMobile(mobileTarget, value => responds(value, 'Android Ultracode received.'));
  assert.ok(ultra.transcript.messages.some(message => message.role === 'user' && message.text === mobile.ultra));
  assert.equal((await sendMobile(coldTarget, mobile.review, { review: true })).value?.status, 'accepted');
  await readyMobile(coldTarget, value => responds(value, 'Android self-review finished.'));

  phase = 'Android unattended Goal input and verified completion under Approve for Me';
  const goal = await sendMobile(mobileCreate, mobile.goal, { mode: 'goal', permission: 'approve-for-me' });
  assert.equal(goal.value?.status, 'accepted', goal.text);
  const goalTarget = `/api/transcript/${goal.value.session.id}`;
  const goalDone = await readyMobile(goalTarget, value => responds(value, 'Android Goal finished.'));
  assert.equal(goalDone.permission, 'approve-for-me');
  assert.ok(goalDone.transcript.messages.some(message => message.role === 'user' && message.text === mobile.goal));
  assert.deepEqual(goalDone.model, automaticModel, 'A separate proposal keeps Desktop defaults');
  assert.deepEqual(mobileRequests, [mobile.first, mobile.independent, mobile.plan, mobile.ordinary, mobile.ultra,
    mobile.review, 'self-review', mobile.goal, 'goal-completed']);

  phase = 'Android cancellation of the real native first-send Full Access acknowledgment';
  const permissionPhone = await authorize({ android: true, localAddress: '127.0.0.3' });
  const permissionCatalog = (await request('/api/catalog', permissionPhone)).value;
  const permissionProject = permissionCatalog.projects.find(item => item.name === project.name);
  assert.ok(permissionProject?.canCreate);
  const permissionCreate = `/api/project/${permissionProject.id}`;
  const postPermission = (path, body) => mobilePost(path, body, permissionPhone);
  const waitPermission = (path, id, predicate) => mobileStatus(path, id, predicate, permissionPhone);
  const sessionsBeforeConsent = permissionCatalog.sessions.map(item => item.id).sort();
  const fullOptions = { permission: 'full-access' };
  const firstFull = async (message, id, target = permissionCreate) => {
    const pending = await sendMobile(target, message, fullOptions, id, permissionPhone);
    assert.equal(pending.status, 200, pending.text);
    assert.equal(pending.value.status, 'pending', pending.text);
    return pending.value.confirmation ?? (await waitPermission(`${target}/send-status`, id, value => value?.confirmation)).confirmation;
  };
  const cancelTarget = `/api/project/${permissionCatalog.projects.find(item => item.independent).id}`;
  const foldersBeforeConsent = await readdir(dirname(independent));
  const cancelledId = randomUUID(), cancelledPrompt = await firstFull(permissionMessages.cancelled, cancelledId, cancelTarget);
  assert.match(cancelledPrompt.token, /^[\w-]{43}$/u);
  assert.ok(cancelledPrompt.remainingMs > 0 && cancelledPrompt.remainingMs <= 120000);
  assert.deepEqual((await request('/api/catalog', permissionPhone)).value.sessions.map(item => item.id).sort(), sessionsBeforeConsent);
  assert.equal((await postPermission(`${cancelTarget}/send-permission`,
    { id: cancelledId, token: cancelledPrompt.token, choice: 'cancel' })).status, 200);
  assert.deepEqual(await waitPermission(`${cancelTarget}/send-status`, cancelledId, value => value?.status === 'cancelled'), { status: 'cancelled' });
  assert.deepEqual((await request('/api/catalog', permissionPhone)).value.sessions.map(item => item.id).sort(), sessionsBeforeConsent);
  assert.deepEqual(await readdir(dirname(independent)), foldersBeforeConsent, 'Cancelled proposal removes only its empty workspace');
  assert.deepEqual(mobilePermissionRequests, []);

  phase = 'Android native Full Access switching and first/existing sends without duplicate acknowledgment';
  const resident = await permissionEdit(mobileTarget, 'approve-for-me', 'full-access', permissionPhone);
  assert.equal(resident.status, 'pending');
  assert.equal((await postPermission(`${mobileTarget}/permission-answer`,
    { id: resident.id, token: resident.confirmation.token, choice: 'session' })).status, 200);
  assert.equal((await waitPermission(`${mobileTarget}/permission-status`, resident.id, value => value?.status !== 'pending')).status, 'applied');
  await readyMobile(mobileTarget, value => value?.ready && value.permission === 'full-access', permissionPhone);
  assert.equal((await sendMobile(mobileTarget, permissionMessages.existing, fullOptions, undefined, permissionPhone)).value?.status, 'accepted');
  await readyMobile(mobileTarget, value => responds(value, 'Android Full Access message received.'), permissionPhone);
  assert.equal((await permissionEdit(mobileTarget, 'full-access', 'ask', permissionPhone)).status, 'applied');
  await readyMobile(mobileTarget, value => value?.ready && value.permission === 'ask', permissionPhone);

  const fullId = randomUUID(), nativePrompt = await firstFull(permissionMessages.first, fullId);
  const fullCount = mobilePermissionRequests.length;
  assert.equal((await postPermission(`${permissionCreate}/send-permission`,
    { id: fullId, token: nativePrompt.token, choice: 'session' })).status, 200);
  const firstFullReceipt = await waitPermission(`${permissionCreate}/send-status`, fullId, value => value?.status === 'accepted');
  assert.equal(firstFullReceipt.session.projectId, permissionProject.id);
  const fullLive = await readyMobile(`/api/transcript/${firstFullReceipt.session.id}`,
    value => responds(value, 'Android Full Access message received.'), permissionPhone);
  assert.equal(fullLive.permission, 'full-access');
  assert.deepEqual((await postPermission(`${permissionCreate}/send-status`, { id: fullId })).value, firstFullReceipt);
  assert.equal((await postPermission(`${permissionCreate}/send-permission`, { id: fullId, token: nativePrompt.token, choice: 'session' })).status, 409);
  assert.equal(mobilePermissionRequests.length, fullCount + 1);
  assert.deepEqual(mobilePermissionRequests, [permissionMessages.existing, permissionMessages.first]);
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).runtimeId, beforeMobile.runtimeId);

  phase = 'Android native schedule lifecycle, revision protection and revocation';
  const schedules = async () => {
    const result = await request(`${mobileCreate}/schedules`, android);
    assert.equal(result.status, 200, result.text);
    return result.value;
  };
  const jobs = await schedules();
  const hostChoice = jobs.hosts.find(host => host.trusted && host.writable && !host.busy && host.permission === 'ask');
  assert.ok(hostChoice, JSON.stringify(jobs.hosts));
  const write = (change, requestId = randomUUID()) =>
    request(`${mobileCreate}/schedule-write`, { ...android, body: { requestId, ...change }, timeout: 40000 });
  const when = new Date();
  when.setDate(when.getDate() + 3);
  const dateFields = `${when.getDate()} ${when.getMonth() + 1} *`;
  const createdId = randomUUID(), prompt = 'Review the isolated fixture notes';
  const create = { kind: 'create', host: hostChoice.id, prompt, cron: `0 9 ${dateFields}`, recurring: false, durable: true };
  const createdSchedule = await write(create, createdId);
  assert.equal(createdSchedule.status, 200, createdSchedule.text);
  assert.equal((await write(create, createdId)).value.error, 'already-submitted');
  let job = (await schedules()).tasks.find(job => job.prompt === prompt);
  assert.ok(job?.online && job.revision && job.hostSession?.projectId === androidProject.id && job.associatedSession?.projectId === androidProject.id);
  const stale = { kind: 'update', task: job.id, revision: job.revision, paused: true };
  const editJob = await write({ ...stale, cron: `30 9 ${dateFields}`, prompt: `${prompt} once` });
  assert.equal(editJob.status, 200, editJob.text);
  assert.equal((await write(stale)).status, 409);
  job = (await schedules()).tasks.find(task => task.id === job.id);
  assert.equal(job.prompt, `${prompt} once`);
  assert.equal(job.cron, `30 9 ${dateFields}`);
  for (const paused of [true, false]) {
    const result = await write({ kind: 'update', task: job.id, revision: job.revision, paused });
    assert.equal(result.status, 200, result.text);
    job = (await schedules()).tasks.find(task => task.id === job.id);
    assert.equal(job.scheduling, paused ? 'paused' : undefined);
  }
  const deleted = await write({ kind: 'delete', task: job.id, revision: job.revision });
  assert.equal(deleted.status, 200, deleted.text);
  assert.ok(!(await schedules()).tasks.some(task => task.id === job.id));
  phase = 'status and revocation after the local admin disconnects';
  await app.evaluate(() => globalThis.disconnectWebNativeAdmin());
  await assert.rejects(page.evaluate(() => window.desktop.sessions()), /Runtime is not connected/);
  const degraded = await state();
  assert.equal(degraded.status, 'listening');
  assert.equal(degraded.url, origin);
  assert.ok(degraded.networks.some(network => network.id === degraded.network.id));
  const nativeDevice = degraded.devices.find(device => device.id === android.deviceId);
  assert.ok(nativeDevice);
  const revoked = await action({ type: 'revoke', deviceId: nativeDevice.id });
  assert.ok(!revoked.devices.some(device => device.id === nativeDevice.id));
  for (const path of ['usage', 'schedules', 'models']) assert.equal((await request(`${mobileCreate}/${path}`, android)).status, 401);
  assert.equal((await write(create)).status, 401);
  assert.equal((await request(chartPath, androidMedia)).status, 401);
  assert.equal((await request(reportPath, { ...androidMedia, method: 'HEAD' })).status, 401);
  await action({ type: 'revoke', deviceId: writer.deviceId });
  assert.equal((await request('/api/catalog', writer)).status, 401);
  assert.equal((await request(independentTarget, writer)).status, 401);
  const fixtures = await app.evaluate(() => ({ ...globalThis.webNativeFixture }));
  phase = 'actual orderly quit and relaunch';
  const previous = app; app = undefined;
  await closeNativeFixture(previous, profile);
  await assert.rejects(request('/api/bootstrap'));
  page = await launch();
  const restored = await state();
  assert.equal(restored.status, 'off');
  assert.equal(restored.certificate, undefined);
  assert.equal(restored.devices.length, 0);
  assert.equal(restored.candidates.length, 0);
  assert.equal(await app.evaluate(() => globalThis.webNativeFixture.confirmations.length), 0,
    'A fresh host must not recover Public approval');
  assert.equal(restored.pairing, undefined);
  assert.equal(await app.evaluate(() => globalThis.webNativeFixture.listens), 0);
  phase = 'relaunch reuses only the protected Android certificate';
  await page.setViewportSize({ width: 640, height: 540 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await selectNetwork();
  await app.evaluate(() => { globalThis.webNativeFixture.allowPublic = true; });
  const reused = await enableAndroid();
  await assertAndroidPairingInView();
  await capture(join(output, 'android-lan-qr-minimum-light.png'));
  assert.equal(reused.certificate.fingerprint, automatic.certificate.fingerprint);
  assert.deepEqual(await readFile(automaticPath), protectedRecord, 'Relaunch must not rewrite a reusable identity');
  assert.equal(await app.evaluate(() => globalThis.webNativeFixture.pickers), 0);
  assert.equal(reused.devices.length, 0);
  assert.equal((await requestTo(reused.url, leaf.toString(), '/api/catalog', pin(device))).status, 401);
  await lanPanel().getByRole('button', { name: '关闭入口并撤销全部设备', exact: true }).click();
  await waitState(current => current.status === 'off');
  assert.deepEqual(modelRequests, [first, followup, onDesktop]);
  assert.equal(modelError, undefined);
  assert.deepEqual(errors, []);
  await writeFile(join(output, 'results.json'), JSON.stringify({
    mode: 'source', runtimeBaseline: taskCandidate ? 'cli-task-jobs-candidate' : baseline, firstSendTransport, existingSendTransport,
    runtimePin: manifest.commit, patchedSources: Object.keys(manifest.patchedSourceHashes ?? {}).length,
    scope: 'Real Electron/main/preload, native admin/session metadata and verified loopback TLS; simulated network enumeration/socket source. Not phone, LAN, system trust or package acceptance.',
    passed: ['fresh profile automatic Android TLS, same-leaf reload, no remembered grants or auto-start',
      'automatic Android pairing still requires local consent, permits no browser pairing and does not serve the Web client',
      'complete Android QR and stop action without manual scrolling at 900x760 dark and 640x540 light with reduced motion',
      'picker cancellation', 'PEM metadata only', 'explicit Public network selection', 'stale UI selection invalidation',
      'light/dark 900/1320px complete focus gutters',
      'cancel-first host network confirmation', 'Public reapproval after stop', 'address QR lifecycle independent of pairing',
      'approval and trust gate', 'credential rotation',
      'real native scoped directory and saved transcript', 'no transcript leaks from catalog or before authorization',
      'read-only access starts neither a worker nor inference', 'HTTPS serves built font assets',
      'one-click browser workspace grant, independent history, native send and takeover without Android-only privileges',
      'first-send worker creation in approved project with no takeover of Desktop selection',
      'live partial and finished reply, task and change projections, idempotent first-send receipt, exact stop',
      ...(taskCandidate ? ['paired browser device retained across display-only provider update; credential change rejected while remote turn streams'] : []),
      'browser send and exact stop in an existing Desktop-opened session, preserving its configured executor',
      'native in-progress task, explicit file approval, applied edit receipt and archived task',
      'question permission and structured answers, Plan feedback, revised approval and rejection of stale actions',
      'one-confirmation Android workspace grant, independent chats, first-send quotes and Approve for Me, no Desktop selection takeover',
      'Android independent proposal reads no workspace, allocates on first send, deduplicates retries and preserves Desktop grouping',
      'Android saved transcript image, output metadata, exact original bytes, session scoping and revocation',
      'Android model and thinking selection verified at the provider for new and existing chats, no default or receipt changes',
      'Android cold Ask continuation, explicit Plan entry/exit, stale Plan protection, Ultracode, self-review and Goal',
      'Android switches all native permission tiers, cancels a first send without inference, and sends once in existing and new Full Access chats',
      'Android project-scoped native usage, Cron create/edit/pause/resume/delete and revocation',
      'listener, network and device status remain readable and devices can be revoked when the local admin transport disconnects',
      'revocation', 'listener stop', 'epoch invalidation', 'orderly quit and relaunch'],
    fixture: { accessUrl: firstOrigin, queries: fixtures.queries, listeners: fixtures.listens, pickers: fixtures.pickers,
      publicConfirmations: fixtures.confirmations.length },
    modelRequests: modelRequests.length, mobileModelRequests: mobileRequests.length, modelSwitchRequests, rendererErrors: errors.length,
  }, null, 2) + '\n');
  console.log(`Web Remote native source acceptance passed (${taskCandidate ? 'cli-task-jobs-candidate' : baseline}; remote new: ${firstSendTransport}, Desktop existing: ${existingSendTransport}): verified loopback TLS, read-only pairing, new/existing sends with offline fixture model, live transcript, exact stop, revocation and relaunch.`);
} catch (error) {
  failure = error;
  console.error(`Web Remote native acceptance failed at ${phase}:`, error);
} finally {
  try { await closeNativeResources(app, model, profile); }
  catch (error) {
    if (!failure) failure = error;
    else console.error('Additional native fixture cleanup failure:', error);
  }
}
if (failure) throw failure;
