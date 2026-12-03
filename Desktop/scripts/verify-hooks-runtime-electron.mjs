import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron as electron } from 'playwright';
import { readReceipts } from '../electron/plugin-files.mjs';
import { hookFixtureWasm } from '../tests/fixtures/hook-runner-wasm.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';

const desktop = resolve(fileURLToPath(new URL('../', import.meta.url)));
const exe = process.env.DESKTOP_VERIFY_EXE && resolve(process.env.DESKTOP_VERIFY_EXE);
const output = resolve(process.env.DESKTOP_VERIFY_OUTPUT ?? join(desktop, 'test-results/hooks-runtime-electron'));
const scratch = resolve(process.env.DESKTOP_TEST_SCRATCH ?? join(dirname(output), 'hooks-runtime-scratch'));
await mkdir(output, { recursive: true });
await mkdir(scratch, { recursive: true });
const profile = await realpath(await mkdtemp(join(scratch, 'profile-')));
const runtime = join(profile, 'step-runtime');
const market = join(profile, 'market');
const project = join(profile, 'private-hook-project-c554');
const otherProject = join(profile, 'other-hook-project-c551');
const lateProject = join(profile, 'late-hook-project-e246');
const primary = { id: 'dfsc-private-session-d8d2', cwd: project };
const sibling = { id: 'dfsc-private-session-993a', cwd: project };
const unrelated = { id: 'dfsc-private-session-12cb', cwd: otherProject };
const cjs = join(profile, 'trusted-write-guard.cjs');
const localWitness = join(profile, 'local-witness.txt');
const localId = 'fixture-local-write';
const nonce = 'approved-fixed-argument-24bb';
const modelId = 'fixture';
const promptCanary = 'DFSC_RUNTIME_PRIVATE_PROMPT_443A';
const apiCanary = 'DFSC_RUNTIME_PRIVATE_TOKEN_744D';
const contentCanary = 'DFSC_RUNTIME_PRIVATE_CONTENT_849B';
const answerCanary = 'DFSC_RUNTIME_PRIVATE_ANSWER_D44B';
const canaries = [promptCanary, apiCanary, contentCanary, answerCanary, primary.id, sibling.id, unrelated.id,
  basename(project), basename(otherProject), basename(lateProject)];
const json = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');
const assertPublic = value => {
  const text = JSON.stringify(value);
  for (const canary of canaries) assert.ok(!text.includes(canary), 'The Hook projection must omit private fixture values');
  assert.doesNotMatch(text, /"(?:prompt|cwd|arguments|toolInput|stdout|apiKey|sessionId|runtimeId|script|projectPath)"/u);
};

for (const directory of [project, otherProject, lateProject, join(runtime, 'sessions'), join(runtime, 'plugins'),
  join(market, '.step-plugin')]) await mkdir(directory, { recursive: true });
await writeFile(join(runtime, 'plugins/.stepcode-preinstalled'), '["steppage"]');
await writeFile(join(runtime, 'config.toml'), [
  'defaultProvider = "fixture"', 'defaultModel = "fixture"', 'permissionPreset = "ask"',
  '[telemetry]', 'enabled = false', '[mcp_servers.steppage__steppage]', 'enabled = false', '',
].join('\n'));
await json(join(profile, 'preferences.json'), {
  language: 'en', theme: 'light', workspace: project, workspaces: [project, otherProject],
  autoCheckUpdates: false, autoGenerateSessionTitles: false, approvalNotifications: false,
  completionNotifications: false, completionSound: false,
});
for (const [index, fixture] of [primary, sibling, unrelated].entries()) {
  const timestamp = new Date().toISOString();
  await writeFile(join(runtime, `sessions/${fixture.id}.jsonl`), [
    { type: 'session', version: 3, id: fixture.id, cwd: fixture.cwd, timestamp },
    { type: 'message', id: 'seed', parentId: null, timestamp, message: { role: 'user', timestamp: Date.now(), content: 'Isolated test.' } },
    { type: 'message', id: 'seed-answer', parentId: 'seed', timestamp, message: { role: 'assistant', timestamp: Date.now(),
      content: [{ type: 'text', text: 'Isolated test.' }], stopReason: 'stop',
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } } } },
    { type: 'session_info', id: 'name', parentId: 'seed-answer', timestamp, name: `Hooks runtime fixture ${index + 1}` },
  ].map(value => JSON.stringify(value)).join('\n') + '\n');
}

const observer = { id: 'dfsc-fixture-observer', name: 'Fixture Observer', handler: 'observe-settlement' };
const stopObserver = { ...observer, handler: 'observe-stopped-effects' };
const approvalObserver = { ...observer, handler: 'observe-cancelled-approval' };
const goalObserver = { ...observer, handler: 'observe-goal-settlement' };
const offlineProtection = { ...observer, handler: 'offline-protection-fixture' };
const queueProtection = { ...observer, handler: 'guard-steered-prompt' };
const idleQueueGuard = { ...observer, handler: 'guard-idle-queued-prompt' };
const automation = { id: 'dfsc-fixture-automation', name: 'Fixture Automation', handler: 'after-fixture-write' };
const guard = { id: 'dfsc-fixture-guard', name: 'Fixture Guard', handler: 'guard-fixture-write' };
const guardRecipe = { ...guard, handler: 'hold-guard-old-manifest' };
const powerShell = process.platform === 'win32'
  ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe') : undefined;
const guardLockRequest = join(profile, 'guard-lock-request');
const guardLockWitness = join(profile, 'guard-lock-witness.json');
const guardManifest = join(runtime, 'plugins', guard.id, 'step.plugin.json');
const psLiteral = value => `'${value.replaceAll("'", "''")}'`;
const psArgs = script => ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
  Buffer.from(script, 'utf16le').toString('base64')];
const packages = [observer, automation, guard];
await json(join(market, '.step-plugin/marketplace.json'), {
  name: 'dfsc-runtime-test-market',
  plugins: packages.map(({ id, name }) => ({ name: id, source: `./plugins/${id}`, description: name })),
});
const git = (...args) => execFileSync('git', ['-C', market, '-c', 'commit.gpgSign=false',
  '-c', `core.hooksPath=${join(profile, 'no-git-hooks')}`, ...args], { encoding: 'utf8', windowsHide: true, timeout: 30000 }).trim();
git('init', '--template=', '--initial-branch=main');
const commit = message => {
  git('add', '--all');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', message);
  return git('rev-parse', 'HEAD');
};
const destination = plugin => join(market, 'plugins', plugin.id);
const respond = (decision, changes) => ({ decision: { kind: decision, ...(changes && { changes }) } });
const pathToken = name => `"projectPath":"${name}"`;
const effects = { actions: [{ id: 'recipe', params: {} }, { id: 'report', params: { result: 'ok' } },
  { id: 'post', params: { result: 'ok' } }] };
const effectActions = [{ id: 'recipe', kind: 'command.runRecipe', fields: [] },
  { id: 'report', kind: 'artifact.emit', fields: ['result'] }, { id: 'post', kind: 'http.postProfile', fields: ['result'] }];
const panelAction = { id: 'panel', kind: 'panel.publish', fields: ['result'] };
async function publish(plugin, version, scope, bytes, extra = []) {
  const root = destination(plugin);
  await mkdir(join(root, 'hooks'), { recursive: true });
  await json(join(root, 'step.plugin.json'), {
    id: plugin.id, name: plugin.name, description: `Isolated ${plugin.name.toLowerCase()} package.`,
    version, skills: [], commands: [], agents: [],
  });
  await json(join(root, 'dfsc.plugin.json'), {
    schemaVersion: 1, requirements: { external: [] }, documentation: { readme: 'README.md' },
    desktop: { title: plugin.name, surface: 'side-panel', symbol: 'wrench', defaultPage: 'guide',
      pages: [{ id: 'guide', title: 'Guide', document: 'README.md' }] },
  });
  await writeFile(join(root, 'README.md'), `# ${plugin.name}\n\nDisposable marketplace acceptance package.\n`);
  const handlers = await Promise.all([{ id: plugin.handler, scope, bytes }, ...extra].map(async item => {
    const module = `hooks/${item.id}.wasm`;
    await writeFile(join(root, module), item.bytes);
    return { id: item.id, module, origins: ['local'], ...item.scope };
  }));
  await json(join(root, 'dfsc.hooks.json'), {
    schemaVersion: 1, hooksApiVersion: 1, rules: [],
    runtime: { apiVersion: 1, abi: 'wasm-json-v1', handlers },
  });
}
const panelOutput = value => ({ actions: [{ id: 'panel', params: { result: value } }] });
await publish(observer, '1.0.0', { on: 'run.settled', actions: [panelAction] },
  hookFixtureWasm({}, { cases: [
    ...[...canaries, '"projectPath"', '"toolName"', '"cwd"', '"prompt"', '"stdout"', '"arguments"']
      .map(token => ({ tokens: [token], response: panelOutput('invalid-projection') })),
    { tokens: ['"type":"run.settled"', '"origin":"local"'], response: panelOutput('observed-settlement') },
  ] }), [{
  id: stopObserver.handler, scope: { on: 'run.settled', actions: [panelAction, ...effectActions] },
  bytes: hookFixtureWasm({}, { cases: [{ tokens: ['"type":"run.settled"', '"status":"stopped"'], response: {
    actions: [...panelOutput('observed-stop').actions, { id: 'recipe', params: {} },
      { id: 'report', params: { result: 'unexpected-stop-effect' } }, { id: 'post', params: { result: 'unexpected-stop-effect' } }],
  } }] }),
}, {
  id: approvalObserver.handler, scope: { on: 'approval.resolved', actions: [panelAction] },
  bytes: hookFixtureWasm({}, { cases: [{ tokens: ['"type":"approval.resolved"', '"status":"cancelled"'],
    response: panelOutput('observed-cancelled-approval') }] }),
}, {
  id: goalObserver.handler, scope: { on: 'goal.settled', origins: ['goal'], actions: [panelAction, ...effectActions] },
  bytes: hookFixtureWasm(panelOutput('invalid-goal-projection'), { cases: [
    ...[...canaries, '"goalId"', '"runId"', '"parentRunId"', '"objective"']
      .map(token => ({ tokens: [token], response: panelOutput('private-goal-projection') })),
    { tokens: ['"type":"goal.settled"', '"origin":"goal"', '"status":"complete"', '"parentRunRef":"', '"runRef":"', '"ref":"'],
      response: panelOutput('observed-goal-completion') },
    { tokens: ['"type":"goal.settled"', '"origin":"goal"', '"status":"paused"', '"parentRunRef":"', '"runRef":"', '"ref":"'],
      response: { actions: [...panelOutput('observed-goal-pause').actions, { id: 'recipe', params: {} },
        { id: 'report', params: { result: 'unexpected-goal-effect' } }, { id: 'post', params: { result: 'unexpected-goal-effect' } }] } },
  ] }),
}, {
  id: offlineProtection.handler, scope: { on: 'prompt.beforeSubmit' },
  bytes: hookFixtureWasm(respond('continue')),
}, {
  id: queueProtection.handler, scope: { on: 'prompt.beforeSubmit', origins: ['queue'] },
  // A new run starts with prompt admission; steering is evaluated within the existing run.
  bytes: hookFixtureWasm(respond('block'), { cases: [{ tokens: ['"origin":"queue"', '"seq":1,'],
    response: respond('continue') }] }),
}, {
  id: idleQueueGuard.handler, scope: { on: 'prompt.beforeSubmit', origins: ['queue'] },
  bytes: hookFixtureWasm(respond('block')),
}]);
await publish(automation, '1.0.0', { on: 'tool.finished', match: { category: 'write' }, fields: ['tool.projectPath'],
  actions: effectActions },
  hookFixtureWasm({}, { cases: [{ tokens: [pathToken('automation-target.txt'), '"outcome":"returned"'], response: effects }] }));
const guardScope = { on: 'tool.beforeExecute', origins: ['local', 'subagent'], match: { category: 'write' },
  fields: ['tool.projectPath'], amend: ['tool.projectPath'] };
const guardLockHandlers = powerShell ? [{
  id: guardRecipe.handler, scope: { on: 'tool.finished', match: { category: 'write' },
    fields: ['tool.projectPath'], actions: [effectActions[0]] },
  bytes: hookFixtureWasm({}, { cases: [{ tokens: [pathToken('guard-control.txt'), '"outcome":"returned"'],
    response: { actions: [{ id: 'recipe', params: {} }] } }] }),
}] : [];
const blockPaths = names => names.map(name => ({ tokens: [pathToken(name)], response: respond('block') }));
await publish(guard, '1.0.0', guardScope, hookFixtureWasm(respond('continue'), {
  cases: blockPaths(['guarded.txt', 'guarded-child.txt']),
}), guardLockHandlers);
const versions = { before: commit('Three independent managed Hook fixture packages') };

const scenarios = new Map([
  ['observer-inert', {}], ['observer-granted', {}], ['observer-other-project', {}], ['observer-same-project', {}],
  ['automation', { file: 'automation-target.txt' }],
  ['guard-control', { file: 'guard-control.txt' }], ['guard-block', { file: 'guarded.txt' }],
  ['child-control', { file: 'child-control.txt', child: true }], ['child-block', { file: 'guarded-child.txt', child: true }],
  ['guard-stale', { file: 'guard-stale.txt' }], ['guard-amend', { file: 'move-me.txt' }],
  ['guard-stop', { file: 'stop-before-confirm.txt' }],
  ['guard-revoked', { file: 'move-me.txt' }], ['guard-uninstalled', { file: 'guard-uninstalled.txt' }],
  ['guard-disabled', { file: 'guard-uninstalled.txt' }],
  ['local-approved', { file: 'local-approved.txt' }], ['local-changed', { file: 'local-changed.txt' }],
  ['local-revoked', { file: 'local-revoked.txt' }],
  ['workspace-registered', {}], ['workspace-observed', {}], ['workspace-removed', {}],
  ['workspace-before-offline', {}], ['workspace-restored-inert', {}], ['workspace-restored-granted', {}],
  ['workspace-peer-seed', {}], ['workspace-peer-write', { file: 'workspace-peer-live.txt' }],
  ['goal-ungranted', { goal: true }], ['goal-granted', { goal: true }], ['goal-stopped', { goal: true, hold: true }],
  ['queue-host', { waitForRelease: true }], ['queue-first', {}], ['queue-second', {}],
  ['queue-idle-host', { waitForRelease: true }], ['queue-resume-host', { waitForRelease: true }], ['queue-after-resume', {}],
]);
const requests = [], posts = [], errors = [], pageErrors = [], checks = [], approvals = [];
let releaseQueueHost;
const textOf = message => typeof message.content === 'string' ? message.content
  : (message.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n');
// Native Goal continuations wrap the objective inside a system-generated user message.
const pattern = new RegExp(`^HOOK-RUNTIME(-CHILD)?:([a-z-]+) ${promptCanary}$|\\bHOOK-RUNTIME:(goal-[a-z-]+) ${promptCanary}\\b`, 'u');
const prompt = (name, child = false) => `HOOK-RUNTIME${child ? '-CHILD' : ''}:${name} ${promptCanary}`;
const answer = name => `Fixture finished ${name}.`;
const absent = path => assert.rejects(readFile(path), { code: 'ENOENT' });
const written = async (file, data = contentCanary) => assert.equal(await readFile(join(project, file), 'utf8'), data);
const transport = createServer(async (request, response) => {
  try {
    if (request.method === 'GET' && request.url === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[{"id":"fixture"}]}');
      return;
    }
    assert.equal(request.method, 'POST');
    let raw = '';
    for await (const chunk of request) { raw += chunk; assert.ok(raw.length < 8 * 1024 * 1024); }
    const body = JSON.parse(raw);
    if (request.url === '/hooks-fixture') {
      await written('automation-target.txt');
      assert.equal(request.headers.authorization, undefined, 'The Hook request must never inherit model credentials');
      assert.equal(request.headers.cookie, undefined);
      assert.equal(request.headers['user-agent'], 'DFSC-Hooks/1');
      posts.push(body);
      response.writeHead(204).end();
      return;
    }
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(body.model, modelId);
    assert.ok(!body.messages.some(message => ['queue-blocked', 'queue-idle-blocked']
      .some(name => textOf(message).includes(prompt(name)))),
      'The rejected draft must never reach the model, including in later request history');
    const index = body.messages.findLastIndex(message => message.role === 'user' && pattern.test(textOf(message).trim()));
    const [, child, direct, goal] = index >= 0 ? pattern.exec(textOf(body.messages[index]).trim()) : [];
    const name = direct ?? goal;
    const scenario = scenarios.get(name);
    assert.ok(scenario, 'Unexpected model request in the isolated fixture');
    const call = `tool-${child ? 'child-' : ''}${name}`;
    const result = scenario.goal
      ? body.messages.find(message => message.role === 'tool' && message.tool_call_id === call)
      : body.messages.slice(index + 1).find(message => message.role === 'tool');
    if (scenario.goal && result) {
      const outcome = textOf(result);
      assert.ok(outcome.trimStart().startsWith('{'), `Expected a native update_goal result, got: ${outcome.slice(0, 240)}`);
      const { goal: updated } = JSON.parse(outcome);
      assert.equal(updated?.status, 'complete', 'The native update_goal tool must actually complete its Goal');
      assert.equal(updated.objective, prompt(name));
    }
    requests.push({ name, lane: child ? 'child' : 'root', stage: result ? 'result' : 'initial' });
    const send = (delta, finish_reason = null) => response.write(`data: ${JSON.stringify({
      id: 'hooks-runtime-fixture', object: 'chat.completion.chunk', model: modelId, created: 1,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    if (scenario.hold || scenario.waitForRelease) {
      response.flushHeaders();
      if (scenario.hold) return;
      await new Promise(resolve => { releaseQueueHost = resolve; });
    }
    if (result || !scenario.file && !scenario.goal) {
      send({ role: 'assistant', content: `${answer(name)} ${answerCanary}` });
      send({}, 'stop');
    } else {
      const spawn = scenario.child && !child;
      const tool = spawn ? 'subagent' : scenario.goal ? 'update_goal' : 'write_file';
      assert.ok(body.tools.some(item => item.function.name === tool), `Missing native tool ${tool} for ${name}`);
      const args = spawn ? { agent: 'general', task: prompt(name, true) } : scenario.goal ? { status: 'complete' }
        : { path: scenario.file, content: contentCanary };
      send({ role: 'assistant', tool_calls: [{ index: 0, id: call, type: 'function',
        function: { name: tool, arguments: JSON.stringify(args) } }] });
      send({}, 'tool_calls');
    }
    response.end('data: [DONE]\n\n');
  } catch (error) {
    errors.push(error.message);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
});
await new Promise(done => transport.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${transport.address().port}`;
let app, page, stage = 'launch', projectRef;
const mark = label => { stage = label; console.log(`Hooks runtime Electron: ${label}`); };
const ipc = (method, ...args) => page.evaluate(({ method, args }) => window.desktop[method](...args), { method, args });
const button = name => page.getByRole('button', { name, exact: true });
const testId = id => page.getByTestId(id);
const toolApprovalModal = () => page.locator('.small-dialog[role="dialog"]').filter({ has: page.locator('.request-message') });
const globalSettings = () => ipc('hookRuntimeSettings');
const pluginSettings = ref => ipc('hookRuntimePluginSettings', ref);
const catalog = () => ipc('capabilityCatalog');
const mutate = input => ipc('capabilityMutate', input);
const installed = async id => (await catalog()).plugins.find(row => row.id === id);
const panel = (ref, owner = projectRef) => ipc('hookRuntimePanel', ref, owner);
const back = () => button('Back to conversation').click();
const nativeResponses = input => app.evaluate((_electron, input) => {
  globalThis.runtimeAcceptanceNative.picker.push(...(input.picker ?? []));
  globalThis.runtimeAcceptanceNative.confirm.push(...(input.confirm ?? []));
}, input);
const nativeState = () => app.evaluate(() => globalThis.runtimeAcceptanceNative);
async function until(read, accepts, label, timeout = 25000) {
  const deadline = Date.now() + timeout;
  do {
    assert.deepEqual(errors, []);
    const value = await read();
    if (accepts(value)) return value;
    await delay(60);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${label}`);
}
async function withGuardLock(apply) {
  const { pid, started } = await until(() => readFile(guardLockWitness, 'utf8').then(JSON.parse).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  }), Boolean, 'the updated plugin recipe holding its old manifest');
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  assert.match(started, /^[0-9]+$/u);
  // Retain the original process handle; a fresh PID lookup after the transaction is not an exit check.
  const probe = spawn(powerShell, psArgs(`
    $ErrorActionPreference = 'Stop'
    $member = [Diagnostics.Process]::GetProcessById(${pid})
    $null = $member.Handle
    if ($member.StartTime.ToUniversalTime().Ticks.ToString() -ne '${started}' -or $member.WaitForExit(0)) {
      throw 'The original Hook descendant is not live'
    }
    try {
      [IO.File]::Open(${psLiteral(guardManifest)}, 'Open', 'ReadWrite', 'Read').Dispose()
      throw 'The Hook descendant did not lock the installed manifest'
    } catch [IO.IOException] {
      if (($_.Exception.HResult -band 0xffff) -ne 32) { throw }
    }
    [Console]::WriteLine('locked')
    if ([Console]::ReadLine() -ne 'committed') { exit 3 }
    if (-not $member.WaitForExit(0)) { throw 'Hook descendant still running after plugin commit' }
  `), { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], timeout: 35000 });
  const lines = createInterface({ input: probe.stdout });
  const ready = once(lines, 'line');
  let errors = '';
  probe.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  probe.on('error', error => { errors += String(error); });
  probe.stdin.on('error', error => { errors += String(error); });
  const closed = new Promise(done => probe.once('close', done));
  try {
    assert.equal(await Promise.race([ready.then(([line]) => line), closed.then(() => errors)]), 'locked');
    await apply();
    probe.stdin.end('committed\n');
    assert.equal(await closed, 0, errors);
  } finally {
    if (probe.exitCode === null && probe.signalCode === null) probe.kill();
    await closed;
  }
}
async function navigate(fixture) {
  await page.locator(`[data-reorder-kind="session"][data-reorder-id="${fixture.id}"] > button`).first().click();
  const snapshot = await waitForSessionFixtureSnapshot(page, value => value.status === 'connected'
    && value.state?.sessionId === fixture.id, `the ${basename(fixture.cwd)} runtime`);
  await waitForSessionFixtureTools(page, snapshot.runtimeId);
  return snapshot;
}
async function submit(text) {
  const input = page.locator('.composer > .composer-input');
  await input.fill(text);
  await input.press('Escape');
  await input.press('Enter');
}
async function turn(fixture, name, send = submit) {
  assert.equal((await ipc('snapshot')).state?.sessionId, fixture.id);
  await waitForSessionFixtureTools(page);
  await send(prompt(name));
  const controls = page.locator('.permission-approval:not(.is-closing)');
  const drawerAllow = controls.getByRole('button', { name: 'Approve this call', exact: true });
  const modal = toolApprovalModal();
  const modalAllow = modal.getByRole('button', { name: 'Confirm', exact: true });
  await until(async () => {
    const drawer = await drawerAllow.isVisible();
    const allow = drawer ? drawerAllow : modalAllow;
    if (await allow.isVisible() && await allow.isEnabled()) {
      const target = drawer ? await controls.locator('.permission-approval-target code').allTextContents() : [];
      if (name === 'guard-amend') {
        const presentation = target.length ? target.join('\n') : await (drawer ? controls : modal).innerText();
        assert.match(presentation, /final-target\.txt/u, 'Human approval must show the final target');
        assert.doesNotMatch(presentation, /move-me\.txt/u, 'The old target must not be authorized');
        if (!target.length) target.push('final-target.txt');
      }
      approvals.push({ name, target });
      await allow.click();
    }
    return ipc('snapshot');
  }, value => value.state?.sessionId === fixture.id && !value.state.isStreaming
    && value.messages.some(message => message.role === 'assistant' && textOf(message).includes(answer(name))), name, 60000);
  const scenario = scenarios.get(name);
  assert.deepEqual(requests.filter(row => row.name === name && row.lane === 'root').map(row => row.stage),
    scenario.file || scenario.goal ? ['initial', 'result'] : ['initial']);
  if (scenario.child) assert.deepEqual(requests.filter(row => row.name === name && row.lane === 'child').map(row => row.stage), ['initial', 'result']);
}
async function trustCurrent(cwd) {
  const get = async () => (await globalSettings()).projects.find(row => row.label === basename(cwd));
  assert.equal((await get()).trusted, false);
  await submit('/trust');
  await page.getByRole('dialog', { name: 'Trust this project?', exact: true })
    .getByRole('button', { name: 'Trust project and save', exact: true }).click();
  return until(get, row => row?.trusted, 'the real project trust');
}
async function trust(fixture) {
  await navigate(fixture);
  return trustCurrent(fixture.cwd);
}
async function install(plugin) {
  const candidate = (await catalog()).available.find(row => row.name === plugin.id);
  assert.ok(candidate?.package?.ref, `Missing independent marketplace package ${plugin.id}`);
  const state = await mutate({ action: 'plugin-install', name: plugin.id, marketplace: candidate.marketplace, ref: candidate.package.ref });
  assert.deepEqual(state.warnings, []);
  const entry = await until(() => installed(plugin.id), row => row?.package?.provenance === 'recorded', `${plugin.id} receipt`);
  assert.equal(entry.package.hooksRuntimeAvailable, true);
  assert.equal((await pluginSettings(entry.package.ref)).grants.length, 0);
  return entry.package.ref;
}
async function grant(ref, plugin, { protection = false, bindings = {}, owner = projectRef } = {}) {
  const { handlers } = await pluginSettings(ref);
  const handler = handlers.find(({ scope }) => scope.id === plugin.handler);
  assert.ok(handler);
  await nativeResponses({ confirm: [true] });
  const granted = await ipc('hookRuntimeAuthorize', { ref, projectRef: owner, handlerId: plugin.handler, revision: handler.revision, protection, bindings });
  const row = granted.grants.find(row => row.scope.id === plugin.handler && row.available && row.projectRef === owner);
  assert.ok(row);
  assert.equal(row.protection, protection);
  return row;
}
async function disable(grant) {
  if (grant.protection) await nativeResponses({ confirm: [true] });
  return ipc('hookRuntimeDisable', grant.key, grant.revision);
}
function checkHistory(handlerId, status, event) {
  return until(async () => (await globalSettings()).history,
    rows => rows.some(row => row.handlerId === handlerId && row.status === status && row.type === event),
    `${handlerId} ${status} at ${event}`);
}
function openHooksSettings() {
  return page.locator('.sidebar-settings').click().then(() => button('Hooks').click());
}
async function closeSettings() {
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await settings.waitFor({ state: 'hidden' });
}

async function launch() {
  const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
    DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-personal-steppage.mjs') };
  for (const key of Object.keys(env)) if (/^(ELECTRON_RUN_AS_NODE|DESKTOP_DEV_URL|NODE_OPTIONS|STEP|PI_|AI_AGENT)/iu.test(key)
    || /(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|COOKIE)$/iu.test(key)) delete env[key];
  app = await electron.launch({
    ...(exe && { executablePath: exe }), cwd: desktop, env, timeout: 60000,
    args: [...(exe ? [] : [desktop]), '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion'],
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(22000);
  page.on('pageerror', error => pageErrors.push(error.message));
  await app.evaluate(({ BrowserWindow, dialog }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive(); window.setSize(1440, 950);
    // Substitute native choices, not authorization, IPC, worker events, or actions.
    const state = globalThis.runtimeAcceptanceNative = { picker: [], confirm: [], shown: [], unexpected: [] };
    dialog.showOpenDialog = async (...args) => {
      const path = state.picker.shift(), { title, properties, filters } = args.at(-1);
      if (!path) state.unexpected.push(`Unplanned picker: ${title}`);
      state.shown.push({ kind: 'picker', title, properties, filters });
      return { canceled: !path, filePaths: path ? [path] : [] };
    };
    dialog.showMessageBox = async (...args) => {
      const approved = state.confirm.shift(), { title, message, detail, buttons, cancelId } = args.at(-1);
      const cancel = Number.isInteger(cancelId) ? cancelId : 0;
      if (approved === undefined || buttons?.length !== 2) state.unexpected.push(`Unplanned confirmation: ${title ?? message}`);
      state.shown.push({ kind: 'confirm', title, message, detail, approved: approved === true });
      return { response: approved ? 1 - cancel : cancel, checkboxChecked: false };
    };
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  await page.waitForURL('**/renderer/index.html');
  await page.waitForFunction(() => typeof window.desktop?.hookRuntimeSettings === 'function');
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  assert.equal((await globalSettings()).supported, true, 'The exact candidate must include the negotiated runtime');
}

try {
  await json(join(runtime, 'models.json'), { providers: { fixture: {
    baseUrl: `${origin}/v1`, api: 'openai-completions', apiKey: apiCanary,
    models: [{ id: modelId, name: 'Hooks runtime loopback fixture', input: ['text'], contextWindow: 32768, maxTokens: 1024 }],
  } } });
  await launch();

  mark('A: independent observer is inert before consent and receives a redacted lifecycle projection');
  const otherRef = (await trust(unrelated)).ref;
  projectRef = (await trust(primary)).ref;
  assert.deepEqual((await mutate({ action: 'marketplace-add', source: pathToFileURL(market).href })).warnings, []);
  const observerRef = await install(observer);
  await turn(primary, 'observer-inert');
  assert.deepEqual(await panel(observerRef), []);
  assert.deepEqual((await pluginSettings(observerRef)).history, []);
  await button('Plugin marketplace').click();
  await page.getByRole('tab', { name: /Installed/ }).click();
  await button(`Configure ${observer.name}`).click();
  await page.getByRole('tab', { name: 'Hooks', exact: true }).click();
  await testId('plugin-runtime-project').selectOption(projectRef);
  const observerRow = page.locator(`[data-hook-runtime-handler="${observer.handler}"]`);
  await observerRow.getByTestId('plugin-runtime-review').click();
  await nativeResponses({ confirm: [true] });
  await observerRow.getByTestId('plugin-runtime-grant').click();
  await observerRow.getByText('Enabled', { exact: true }).waitFor();
  await back();
  await turn(primary, 'observer-granted');
  const first = await until(() => panel(observerRef), rows => rows.length === 1, 'one genuine managed panel publication');
  assert.deepEqual(first[0].fields, { result: 'observed-settlement' });
  assertPublic(first);
  await button('Plugin marketplace').click();
  const showObserver = button(`Open ${observer.name}`);
  const installedTab = page.getByRole('tab', { name: /Installed/ });
  await showObserver.or(installedTab).first().waitFor();
  if (!await showObserver.isVisible()) {
    await installedTab.click();
    await button(`Configure ${observer.name}`).click();
  }
  await showObserver.click();
  const observerPanel = page.locator(`[data-plugin-workspace="${observer.id}"]`);
  await observerPanel.getByTestId('plugin-runtime-panel-tab').click();
  const display = observerPanel.getByTestId('plugin-runtime-panel');
  await display.getByText('observed-settlement', { exact: true }).waitFor();
  assertPublic(await display.innerText());
  await observerPanel.screenshot({ path: join(output, 'observer-panel.png') });
  await observerPanel.getByRole('button', { name: 'Close panel', exact: true }).click();
  await navigate(unrelated);
  await turn(unrelated, 'observer-other-project');
  assert.deepEqual(await panel(observerRef, otherRef), []);
  await navigate(sibling);
  await turn(sibling, 'observer-same-project');
  const second = await until(() => panel(observerRef), rows => rows.length >= 2, 'the sibling session publication');
  assert.equal(second.length, 2, 'The trusted but ungranted project did not publish or contribute to the first board');
  assert.ok(second.every(row => row.fields.result === 'observed-settlement'));
  assertPublic(second);
  await navigate(primary);
  checks.push(stage);

  mark('B: successful native write triggers the separately approved fixed recipe, artifact, and HTTP profile');
  const autoRef = await install(automation);
  const runnable = await realpath(process.execPath);
  const recipeScript = join(profile, 'approved-fixture-recipe.cjs');
  await writeFile(recipeScript, `
    const fs = require('node:fs');
    ${powerShell ? `
    if (fs.existsSync(${JSON.stringify(guardLockRequest)})) {
      fs.unlinkSync(${JSON.stringify(guardLockRequest)});
      if (fs.readFileSync('guard-control.txt', 'utf8') !== ${JSON.stringify(contentCanary)}) process.exit(2);
      const child = require('node:child_process').spawn(${JSON.stringify(powerShell)}, ${JSON.stringify(psArgs(`
        $ErrorActionPreference = 'Stop'
        $stream = [IO.File]::Open(${psLiteral(guardManifest)}, 'Open', 'Read', 'Read')
        try {
          $current = [Diagnostics.Process]::GetCurrentProcess()
          $record = @{pid = $PID; started = $current.StartTime.ToUniversalTime().Ticks.ToString()} | ConvertTo-Json -Compress
          [IO.File]::WriteAllText(${psLiteral(`${guardLockWitness}.part`)}, $record)
          [IO.File]::Move(${psLiteral(`${guardLockWitness}.part`)}, ${psLiteral(guardLockWitness)})
          Start-Sleep -Seconds 75
        } finally { $stream.Dispose() }
      `))}, { stdio: 'ignore', windowsHide: true });
      child.on('exit', () => { process.exitCode = 3; });
    } else` : ''}
    {
      if (fs.readFileSync('automation-target.txt', 'utf8') !== ${JSON.stringify(contentCanary)}) process.exit(2);
      fs.appendFileSync('recipe-witness.txt', 'recipe-observed-write\\n');
    }
  `);
  const args = [recipeScript];
  await nativeResponses({ picker: [runnable], confirm: [true] });
  const recipe = (await ipc('hookRuntimeAddResource', { kind: 'command.runRecipe', projectRef, name: 'Fixture recipe', args }))
    .resources.find(row => row.kind === 'command.runRecipe');
  assert.ok(recipe);
  await nativeResponses({ confirm: [true] });
  const endpoint = (await ipc('hookRuntimeAddResource', { kind: 'http.postProfile', projectRef, name: 'Fixture endpoint',
    url: `${origin}/hooks-fixture`, fields: ['result'] })).resources.find(row => row.kind === 'http.postProfile');
  assert.ok(endpoint);
  const autoHandler = (await pluginSettings(autoRef)).handlers[0];
  const autoGrant = { ref: autoRef, projectRef, handlerId: automation.handler, revision: autoHandler.revision, protection: false,
    bindings: { recipe: recipe.id, post: endpoint.id } };
  await assert.rejects(ipc('hookRuntimeAuthorize', { ...autoGrant, bindings: {} }), /hooks:invalid-bindings/u);
  await nativeResponses({ confirm: [false] });
  await assert.rejects(ipc('hookRuntimeAuthorize', autoGrant), /hooks:(?:cancelled|declined|denied)/u);
  assert.deepEqual((await pluginSettings(autoRef)).grants, []);
  await grant(autoRef, automation, { bindings: autoGrant.bindings });
  await absent(join(project, 'recipe-witness.txt'));
  assert.deepEqual(posts, []);
  await turn(primary, 'automation');
  await written('automation-target.txt');
  const expectedActions = { recipe: 'ran', report: 'emitted', post: 'requested' };
  const effectsHistory = await until(async () => (await globalSettings()).history,
    rows => Object.entries(expectedActions).every(([id, status]) => rows.some(row => row.handlerId === automation.handler
      && row.actionId === id && row.status === status && row.type === 'tool.finished')), 'all broker outcomes');
  assertPublic(effectsHistory);
  await written('recipe-witness.txt', 'recipe-observed-write\n');
  assert.deepEqual(posts, [{ result: 'ok' }]);
  const directory = join(profile, 'desktop-plugins', 'hooks', 'artifacts');
  const files = await readdir(directory);
  assert.equal(files.length, 1);
  const artifact = JSON.parse(await readFile(join(directory, files[0]), 'utf8'));
  assert.deepEqual(artifact.fields, { result: 'ok' });
  assert.equal(artifact.handlerId, automation.handler);
  assert.equal(artifact.projectRef, projectRef);
  assertPublic(artifact);
  checks.push(stage);

  mark('C: market package blocks a real root and child write but passes positive controls');
  const oldRef = await install(guard);
  const originalGuard = (await pluginSettings(oldRef)).handlers[0];
  await grant(oldRef, guard, { protection: true });
  await turn(primary, 'guard-block');
  await absent(join(project, 'guarded.txt'));
  await checkHistory(guard.handler, 'blocked', 'tool.beforeExecute');
  await turn(primary, 'child-control');
  await written('child-control.txt');
  await turn(primary, 'child-block');
  await absent(join(project, 'guarded-child.txt'));
  await until(async () => (await globalSettings()).history,
    rows => rows.some(row => row.handlerId === guard.handler && row.status === 'blocked' && row.origin === 'subagent'),
    'the real child block under its own origin');
  checks.push(stage);

  mark('C: changed package requires a new grant and amendments cannot use the old target approval');
  await publish(guard, '1.1.0', guardScope, hookFixtureWasm(respond('continue'), {
    cases: [{ tokens: [pathToken('move-me.txt')], response: respond('amend', { path: 'final-target.txt' }) },
      { tokens: [pathToken('stop-before-confirm.txt')], response: respond('amend', { path: 'stopped-final-target.txt' }) }],
  }), guardLockHandlers);
  versions.after = commit('Update only the independent guard package');
  assert.deepEqual(git('diff', '--name-only', versions.before, versions.after).split(/\r?\n/u).sort(),
    [`plugins/${guard.id}/hooks/${guard.handler}.wasm`, `plugins/${guard.id}/step.plugin.json`]);
  await mutate({ action: 'plugin-check-updates' });
  const previous = await until(() => installed(guard.id), row => row?.update?.status === 'available', 'the marketplace update');
  const guardReceipt = async () => (await readReceipts(runtime)).installations
    .find(row => row.id === guard.id && row.state === 'installed');
  const oldReceipt = await guardReceipt();
  assert.equal(oldReceipt.folder, guard.id);
  assert.equal(JSON.parse(await readFile(guardManifest, 'utf8')).version, '1.0.0');
  if (powerShell) {
    await grant(previous.package.ref, guardRecipe, { bindings: { recipe: recipe.id } });
    await writeFile(guardLockRequest, '', { flag: 'wx' });
  }
  await turn(primary, 'guard-control');
  await written('guard-control.txt');
  const applyGuardUpdate = async () => {
    const preflight = await ipc('pluginUpdatePreflight', { id: guard.id, ref: previous.package.ref, candidate: previous.update.ref });
    assert.equal(preflight.readiness, 'ready');
    assert.equal((await ipc('pluginUpdateApply', { token: preflight.token, release: false })).installation, 'committed');
  };
  if (powerShell) {
    await withGuardLock(applyGuardUpdate);
    checks.push('C: Windows plugin update replaces a manifest previously locked by its own approved Hook descendant');
  } else await applyGuardUpdate();
  const newReceipt = await guardReceipt();
  assert.equal(newReceipt.folder, oldReceipt.folder);
  assert.notEqual(newReceipt.fingerprint, oldReceipt.fingerprint);
  assert.equal(JSON.parse(await readFile(guardManifest, 'utf8')).version, '1.1.0');
  const next = await until(() => installed(guard.id), row => row?.version === '1.1.0', 'the replaced package receipt');
  const newRef = next.package.ref;
  assert.notEqual(newRef, previous.package.ref);
  await assert.rejects(pluginSettings(previous.package.ref), /hooks:(?:plugin-unavailable|stale-plugin)/u);
  const replacement = await pluginSettings(newRef);
  assert.deepEqual(replacement.handlers[0].scope, originalGuard.scope);
  assert.notEqual(replacement.handlers[0].revision, originalGuard.revision);
  assert.ok(replacement.grants.some(row => row.protection && !row.available));
  if (powerShell) {
    const staleRecipe = replacement.grants.find(row => row.scope.id === guardRecipe.handler);
    assert.ok(staleRecipe && !staleRecipe.available);
    await disable(staleRecipe);
  }
  await assert.rejects(ipc('hookRuntimeAuthorize', { ref: newRef, projectRef, protection: true,
    handlerId: guard.handler, revision: originalGuard.revision, bindings: {} }), /hooks:stale/u);
  await turn(primary, 'guard-stale');
  await absent(join(project, 'guard-stale.txt'));
  await checkHistory(guard.handler, 'unavailable', 'tool.beforeExecute');
  const newGrant = await grant(newRef, guard, { protection: true });
  await turn(primary, 'guard-amend');
  assert.ok(approvals.some(row => row.name === 'guard-amend'), 'The changed path must require an actual approval');
  await absent(join(project, 'move-me.txt'));
  await written('final-target.txt');
  await checkHistory(guard.handler, 'amended', 'tool.beforeExecute');
  checks.push(stage);

  mark('C: Stop cancels a pending final-target approval; terminal observers can publish without running effects');
  const stopObserverRef = (await installed(observer.id)).package.ref;
  await grant(stopObserverRef, approvalObserver);
  await grant(stopObserverRef, stopObserver, { bindings: autoGrant.bindings });
  await submit(prompt('guard-stop'));
  const modal = toolApprovalModal();
  await modal.getByText(/stopped-final-target\.txt/u).waitFor();
  assert.doesNotMatch(await modal.innerText(), /stop-before-confirm\.txt/u);
  await modal.screenshot({ path: join(output, 'stop-pending-approval.png') });
  const pendingApproval = (await ipc('snapshot')).requests.find(request => request.message?.includes('stopped-final-target.txt'));
  assert.ok(pendingApproval?.id);
  await modal.getByRole('button', { name: 'Review later', exact: true }).click();
  assert.ok((await ipc('snapshot')).requests.some(request => request.id === pendingApproval.id),
    'Review later must leave the same approval pending before Stop');
  await button('Stop response').click();
  await until(() => ipc('snapshot'), value => value.state?.sessionId === primary.id && !value.state.isStreaming
    && !value.requests?.some(request => request.id === pendingApproval.id), 'Stop clears the pending approval');
  const stopRows = await until(() => panel(stopObserverRef),
    rows => ['observed-cancelled-approval', 'observed-stop'].every(label => rows.some(row => row.fields.result === label)),
    'cancelled approval and terminal report in the managed panel');
  assertPublic(stopRows);
  const suppressed = await until(async () => (await globalSettings()).history, rows => effectActions.every(action =>
    rows.some(row => row.handlerId === stopObserver.handler && row.actionId === action.id && row.status === 'suppressed'
      && row.type === 'run.settled')), 'all three stopped-run effects are explicitly suppressed');
  assertPublic(suppressed);
  assert.deepEqual(requests.filter(row => row.name === 'guard-stop').map(row => row.stage), ['initial']);
  await absent(join(project, 'stop-before-confirm.txt'));
  await absent(join(project, 'stopped-final-target.txt'));
  await written('recipe-witness.txt', 'recipe-observed-write\n');
  assert.deepEqual(await readdir(directory), files);
  assert.deepEqual(posts, [{ result: 'ok' }]);
  checks.push(stage);

  mark('C: explicit revocation disables protection; uninstall does not silently disable re-enabled protection');
  await disable(newGrant);
  assert.deepEqual((await pluginSettings(newRef)).grants, []);
  await turn(primary, 'guard-revoked');
  await written('move-me.txt');
  const lastGrant = await grant(newRef, guard, { protection: true });
  const removal = await ipc('pluginRemovalPreflight', { id: guard.id, ref: newRef });
  assert.equal(removal.readiness, 'ready');
  assert.equal((await ipc('pluginRemovalApply', { token: removal.token, release: false })).installation, 'committed');
  assert.equal(await installed(guard.id), undefined);
  await assert.rejects(pluginSettings(newRef), /hooks:(?:plugin-unavailable|stale-plugin)/u);
  assert.ok((await globalSettings()).grants.some(row => row.key === lastGrant.key && row.protection && !row.available));
  await turn(primary, 'guard-uninstalled');
  await absent(join(project, 'guard-uninstalled.txt'));
  await disable(lastGrant);
  await turn(primary, 'guard-disabled');
  await written('guard-uninstalled.txt');
  checks.push(stage);

  mark('D: a trusted local script runs only after exact-byte approval and stops working after replacement or revocation');
  const script = (version, kind) => `const fs = require('node:fs');
(async () => {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const value = JSON.parse(input);
  if (value.event.type !== 'tool.beforeExecute' || value.event.payload.projectPath || value.event.payload.toolName) process.exit(3);
  fs.appendFileSync(process.argv[2], ${JSON.stringify(`${version} ${nonce}\n`)});
  if (process.argv[3] !== ${JSON.stringify(nonce)}) process.exit(4);
  process.stdout.write(${JSON.stringify(JSON.stringify(respond(kind)))});
})().catch(() => { process.exitCode = 5; });
`;
  const original = script('v1', 'block');
  await writeFile(cjs, original);
  await openHooksSettings();
  await testId('hooks-local-new').click();
  await testId('hooks-local-project').selectOption(projectRef);
  await testId('hooks-local-id').fill(localId);
  await testId('hooks-local-event').selectOption('tool.beforeExecute');
  await testId('hooks-local-category').selectOption('write');
  await button('Add argument').click();
  await button('Add argument').click();
  await page.getByLabel('Argument 1', { exact: true }).fill(localWitness);
  await page.getByLabel('Argument 2', { exact: true }).fill(nonce);
  await nativeResponses({ picker: [cjs] });
  await testId('hooks-local-choose').click();
  const localReview = testId('hooks-local-review');
  await localReview.getByText(createHash('sha256').update(original).digest('hex'), { exact: true }).waitFor();
  assert.match(await localReview.innerText(), /outside a sandbox/u);
  assert.equal((await globalSettings()).grants.some(row => row.scope.id === localId), false);
  await absent(localWitness);
  await localReview.getByRole('checkbox').check();
  await nativeResponses({ confirm: [true] });
  await testId('hooks-local-authorize').click();
  const getLocal = async () => (await globalSettings()).grants.find(row => row.scope.id === localId);
  const local = await until(getLocal, row => row?.available && row?.protection, 'the explicit native local-script receipt');
  assert.deepEqual(local.script.args, [localWitness, nonce]);
  await closeSettings();
  await turn(primary, 'local-approved');
  await checkHistory(localId, 'blocked', 'tool.beforeExecute');
  await absent(join(project, 'local-approved.txt'));
  assert.equal(await readFile(localWitness, 'utf8'), `v1 ${nonce}\n`);
  await writeFile(cjs, script('v2', 'continue'));
  assert.equal((await getLocal()).available, false);
  await turn(primary, 'local-changed');
  await checkHistory(localId, 'unavailable', 'tool.beforeExecute');
  await absent(join(project, 'local-changed.txt'));
  assert.equal(await readFile(localWitness, 'utf8'), `v1 ${nonce}\n`);
  await writeFile(cjs, original);
  await disable(local);
  await turn(primary, 'local-revoked');
  await written('local-revoked.txt');
  assert.equal(await readFile(localWitness, 'utf8'), `v1 ${nonce}\n`);
  checks.push(stage);

  mark('E: registering then removing a workspace changes the policy of the same resident session');
  const lateLabel = basename(lateProject);
  assert.ok(!(await globalSettings()).projects.some(row => row.label === lateLabel));
  await nativeResponses({ picker: [lateProject] });
  const added = await ipc('chooseWorkspace');
  assert.equal(added?.status, 'connected');
  assert.equal(added.independent, false);
  assert.ok(added.runtimeId && added.state?.sessionId);
  const resident = { id: added.state.sessionId, cwd: lateProject };
  canaries.push(resident.id);
  const sendResident = message => ipc('command', 'prompt', { message }, added.runtimeId);
  await turn(resident, 'workspace-registered', sendResident);
  // The direct chooser selects the main runtime but does not install a renderer snapshot.
  await page.reload();
  await page.getByText(`${answer('workspace-registered')} ${answerCanary}`, { exact: true }).waitFor();
  assert.equal((await ipc('snapshot')).runtimeId, added.runtimeId);
  const { ref: lateRef } = await trustCurrent(lateProject);
  const residentObserver = (await installed(observer.id))?.package?.ref;
  assert.ok(residentObserver);
  assert.deepEqual(await panel(residentObserver, lateRef), []);
  await grant(residentObserver, observer, { owner: lateRef });
  await turn(resident, 'workspace-observed', sendResident);
  const registeredRows = await until(() => panel(residentObserver, lateRef), rows => rows.length === 1, 'a publication for the newly registered project');
  assert.deepEqual(registeredRows[0].fields, { result: 'observed-settlement' });
  assertPublic(registeredRows);

  const removed = await ipc('removeWorkspace', lateProject);
  assert.equal(removed.runtimeId, added.runtimeId);
  assert.equal(removed.state?.sessionId, resident.id);
  assert.equal(removed.independent, true);
  const projectHistory = async ref => (await globalSettings()).history.filter(row => row.projectRef === ref);
  const lateHistory = () => projectHistory(lateRef);
  const historyAfterRemoval = await lateHistory();
  await turn(resident, 'workspace-removed', sendResident);
  assert.equal((await ipc('snapshot')).runtimeId, added.runtimeId);
  assert.ok(!(await globalSettings()).projects.some(row => row.ref === lateRef));
  assert.ok(!(await pluginSettings(residentObserver)).grants.some(row => row.projectRef === lateRef));
  assert.deepEqual(await lateHistory(), historyAfterRemoval);
  assert.deepEqual(await panel(residentObserver, lateRef), []);
  checks.push(stage);

  mark('F: an offline workspace supports explicit protection revocation without restoring its older grants');
  await navigate(unrelated);
  const offlineGrant = await grant(residentObserver, observer, { owner: otherRef });
  const offlineRequired = await grant(residentObserver, offlineProtection, { owner: otherRef, protection: true });
  await turn(unrelated, 'workspace-before-offline');
  await until(() => panel(residentObserver, otherRef), rows => rows.length === 1, 'the grant before the workspace goes offline');
  await navigate(primary);
  const beforeRestart = await nativeState();
  await closeDesktopFixtureAndWait(app);
  app = undefined;
  page = undefined;
  const offlineDirectory = join(profile, 'temporarily-offline-project-c551');
  await rename(otherProject, offlineDirectory);
  await launch();
  await navigate(primary);
  const offline = await globalSettings();
  assert.ok(offline.grants.some(row => row.key === offlineGrant.key && !row.available));
  assert.ok(offline.grants.some(row => row.key === offlineRequired.key && row.protection && !row.available));
  assert.ok(!offline.projects.some(row => row.ref === otherRef));
  await openHooksSettings();
  const offlineRow = page.locator(`[data-hook-runtime-grant="${offlineProtection.handler}"]`);
  await offlineRow.getByText(/Project unavailable/u).waitFor();
  const disableOffline = offlineRow.getByTestId('hooks-runtime-disable');
  const lastNativeChoice = async () => (await nativeState()).shown.at(-1);
  await nativeResponses({ confirm: [false] });
  await disableOffline.click();
  await until(lastNativeChoice, row => row?.approved === false, 'native cancellation for the offline protection');
  assert.ok((await globalSettings()).grants.some(row => row.key === offlineRequired.key && row.protection));
  await nativeResponses({ confirm: [true] });
  await disableOffline.click();
  await offlineRow.waitFor({ state: 'detached' });
  const choice = await lastNativeChoice();
  assert.equal(choice.message, 'Disable required protection for this project?');
  assert.equal(choice.approved, true);
  assert.ok(choice.detail.includes(`Project reference: ${otherRef}`));
  const updated = await globalSettings();
  assert.ok(!updated.grants.some(row => row.key === offlineRequired.key));
  assert.ok(updated.grants.some(row => row.key === offlineGrant.key));
  await assert.rejects(ipc('hookRuntimeDisable', offlineRequired.key, offlineRequired.revision), /hooks:stale/u);
  await closeSettings();
  await ipc('removeWorkspace', otherProject);
  assert.ok(!(await ipc('snapshot')).preferences.workspaces.includes(otherProject));
  const previousHistory = await projectHistory(otherRef);
  await rename(offlineDirectory, otherProject);
  await nativeResponses({ picker: [otherProject] });
  const restored = await ipc('chooseWorkspace');
  assert.equal(restored?.status, 'connected');
  assert.equal(restored.independent, false);
  assert.ok(restored.runtimeId && restored.state?.sessionId);
  const restoredSession = { id: restored.state.sessionId, cwd: otherProject };
  canaries.push(restoredSession.id);
  const getRestored = async () => (await globalSettings()).projects.find(row => row.label === basename(otherProject));
  const restoredProject = await until(getRestored, Boolean, 'the restored workspace registration');
  assert.notEqual(restoredProject.ref, otherRef, 'A fresh registration must not revive the offline registration identity');
  if (!restoredProject.trusted) {
    await page.reload();
    await trustCurrent(otherProject);
  }
  const restoredObserver = (await installed(observer.id))?.package?.ref;
  assert.ok(restoredObserver);
  const sendRestored = message => ipc('command', 'prompt', { message }, restored.runtimeId);
  assert.ok(!(await pluginSettings(restoredObserver)).grants.some(row => row.projectRef === restoredProject.ref));
  await turn(restoredSession, 'workspace-restored-inert', sendRestored);
  assert.deepEqual(await panel(restoredObserver, restoredProject.ref), []);
  await grant(restoredObserver, observer, { owner: restoredProject.ref });
  await turn(restoredSession, 'workspace-restored-granted', sendRestored);
  const restoredRows = await until(() => panel(restoredObserver, restoredProject.ref), rows => rows.length === 1,
    'a publication only after the fresh grant');
  assert.deepEqual(restoredRows[0].fields, { result: 'observed-settlement' });
  assertPublic(restoredRows);
  assert.deepEqual(await projectHistory(otherRef), previousHistory);
  checks.push(stage);

  mark('G: removing one project preserves another project board and pending native write approval');
  await page.reload();
  await navigate(primary);
  await turn(primary, 'workspace-peer-seed');
  const peerRows = await until(() => panel(restoredObserver), rows => rows.length === 1, 'the surviving project board');
  await submit(prompt('workspace-peer-write'));
  const peerRequest = (await until(() => ipc('snapshot'), value => value.requests?.some(request =>
    request.message?.includes('workspace-peer-live.txt')), 'the surviving project write approval'))
    .requests.find(request => request.message?.includes('workspace-peer-live.txt'));
  const peerApproval = page.locator('.permission-approval:not(.is-closing)').filter({ hasText: 'workspace-peer-live.txt' })
    .getByRole('button', { name: 'Approve this call', exact: true });
  await peerApproval.waitFor();
  await absent(join(project, 'workspace-peer-live.txt'));
  const removedPeer = await ipc('removeWorkspace', otherProject);
  assert.ok(!removedPeer.preferences.workspaces.includes(otherProject));
  assert.equal(removedPeer.state?.sessionId, primary.id);
  assert.deepEqual(await panel(restoredObserver, restoredProject.ref), []);
  assert.deepEqual(await panel(restoredObserver), peerRows, 'The existing board of the other project must remain');
  assert.ok((await ipc('snapshot')).requests.some(request => request.id === peerRequest.id),
    'Removing a peer project must not cancel this native approval');
  await peerApproval.click();
  await until(() => ipc('snapshot'), value => value.state?.sessionId === primary.id && !value.state.isStreaming
    && value.messages.some(message => message.role === 'assistant' && textOf(message).includes(answer('workspace-peer-write'))),
    'the approved write settling after the other project was removed');
  await written('workspace-peer-live.txt');
  assert.deepEqual(requests.filter(row => row.name === 'workspace-peer-write').map(row => row.stage), ['initial', 'result']);
  const settledRows = await until(() => panel(restoredObserver), rows => rows.length === 2, 'a new publication in the surviving project');
  assert.ok(settledRows.some(row => row.id === peerRows[0].id));
  assertPublic(settledRows);
  checks.push(stage);

  mark('H: a real Goal completes with an opaque parent run and publishes only after its own project grant');
  // Goal continuations are unattended, so the Ask preset used for earlier cases cannot approve update_goal.
  const goalRuntime = await ipc('snapshot');
  assert.equal(goalRuntime.state?.sessionId, primary.id);
  assert.ok(goalRuntime.runtimeId);
  await ipc('command', 'set_permission_preset', { preset: 'approve-for-me' }, goalRuntime.runtimeId);
  assert.equal((await ipc('snapshot')).permissionPreset, 'approve-for-me');
  const goalRows = async () => (await panel(restoredObserver)).filter(row => row.handlerId === goalObserver.handler);
  async function finishGoal(name) {
    await turn(primary, name, message => submit(`/goal ${message}`));
    const state = await until(() => ipc('snapshot'), value => value.state?.sessionId === primary.id
      && value.launch?.goal?.status === 'complete' && value.launch.goal.objective === prompt(name), `the completed ${name} Goal`);
    return state.launch.goal.id;
  }
  const ungrantedGoal = await finishGoal('goal-ungranted');
  assert.deepEqual(await goalRows(), []);
  assert.ok(!(await pluginSettings(restoredObserver)).history.some(row => row.handlerId === goalObserver.handler));
  await grant(restoredObserver, goalObserver, { bindings: autoGrant.bindings });
  assert.deepEqual(await goalRows(), [], 'Adding the grant must not replay the earlier Goal');
  const grantedGoal = await finishGoal('goal-granted');
  assert.notEqual(grantedGoal, ungrantedGoal, 'The granted Goal must be a separate native run');
  const observedGoal = await until(goalRows, rows => rows.length > 0, 'the granted native Goal publication');
  assert.deepEqual(observedGoal.map(row => row.fields), [{ result: 'observed-goal-completion' }]);
  assertPublic(observedGoal);
  await checkHistory(goalObserver.handler, 'published', 'goal.settled');
  checks.push(stage);

  mark('I: Stop delivers the paused Goal once without allowing terminal side effects');
  await submit(`/goal ${prompt('goal-stopped')}`);
  await until(() => requests, rows => rows.some(row => row.name === 'goal-stopped' && row.stage === 'initial'),
    'the real in-flight Goal continuation');
  await button('Stop response').click();
  await until(() => ipc('snapshot'), value => !value.state?.isStreaming && value.launch?.goal?.status === 'paused'
    && value.launch.goal.objective === prompt('goal-stopped'), 'the native paused Goal');
  const paused = await until(goalRows, rows => rows.some(row => row.fields.result === 'observed-goal-pause'), 'the paused Goal publication');
  assert.deepEqual(paused.map(row => row.fields.result).sort(), ['observed-goal-completion', 'observed-goal-pause']);
  assertPublic(paused);
  await until(async () => (await globalSettings()).history, rows => effectActions.every(action =>
    rows.some(row => row.handlerId === goalObserver.handler && row.actionId === action.id && row.status === 'suppressed'
      && row.type === 'goal.settled')), 'all paused-Goal effects are suppressed');
  assert.deepEqual(requests.filter(row => row.name === 'goal-stopped').map(row => row.stage), ['initial']);
  checks.push(stage);

  mark('J: a denied steering attempt restores its editable draft without delaying the remaining queue');
  const rejectedText = prompt('queue-blocked');
  const followers = ['queue-first', 'queue-second'];
  await grant(restoredObserver, queueProtection, { protection: true });
  await submit(prompt('queue-host'));
  await until(() => requests, rows => rows.some(row => row.name === 'queue-host'), 'the running queue fixture');
  const pending = async () => (await ipc('snapshot')).pendingMessages ?? [];
  for (const [index, text] of [rejectedText, ...followers.map(name => prompt(name))].entries()) {
    await submit(text);
    await until(pending, rows => rows[index]?.message === text && !rows[index].sending, `queued draft ${index + 1}`);
  }
  const [rejectedDraft] = await pending();
  const queue = page.getByRole('dialog', { name: 'Pending messages', exact: true });
  const queueTrigger = page.locator('.queue-trigger');
  const rejectedRow = queue.locator('.queue-row').filter({ hasText: rejectedText });
  await queueTrigger.click();
  await rejectedRow.getByRole('button', { name: 'Steer queued message', exact: true }).click();
  await until(pending, rows => rows.some(row => row.id === rejectedDraft.id && row.sending && row.steered),
    'a dispatched steering attempt awaiting native dequeue');
  releaseQueueHost();
  await checkHistory(queueProtection.handler, 'blocked', 'prompt.beforeSubmit');
  const recovered = await until(pending, rows => rows[0]?.id === rejectedDraft.id && !rows[0].sending
    && rows[0].version === rejectedDraft.version + 1, 'the original rejected draft restored in place');
  assert.equal(recovered[0].message, rejectedText);
  assert.equal(recovered[0].attachmentCount, rejectedDraft.attachmentCount);
  assert.ok(!recovered[0].steered);
  const queueDone = await until(() => ipc('snapshot'), value => value.state?.sessionId === primary.id
    && !value.state.isStreaming && value.pendingMessages?.length === 1
    && value.messages.some(message => message.role === 'assistant' && textOf(message).includes(answer(followers[1]))),
  'the later queued drafts finishing in order');
  assert.equal(queueDone.pendingMessages[0].id, rejectedDraft.id);
  assert.deepEqual(requests.filter(row => row.name.startsWith('queue-')).map(row => row.name), ['queue-host', ...followers]);
  assert.ok(!queueDone.messages.some(message => textOf(message).includes(rejectedText)));
  if (!await queue.isVisible()) await queueTrigger.click();
  await rejectedRow.getByRole('button', { name: 'Edit queued message', exact: true }).click();
  const editor = queue.getByRole('textbox', { name: 'Edit queued message', exact: true });
  assert.equal(await editor.inputValue(), rejectedText);
  await editor.fill(`${rejectedText} edited`);
  await queue.getByRole('button', { name: 'Save queued edit', exact: true }).click();
  await until(pending, rows => rows.length === 1 && rows[0].id === rejectedDraft.id && !rows[0].sending
    && rows[0].version === rejectedDraft.version + 2 && rows[0].message === `${rejectedText} edited`,
  'the original rejected draft editable in the real Desktop queue');
  checks.push(stage);

  mark('K: disabling a Hook and making an unrelated send does not retry a denied automatic dispatch');
  const idleBlocked = prompt('queue-idle-blocked');
  const idleGrant = await grant(restoredObserver, idleQueueGuard);
  const waitForQueueHost = async name => {
    await submit(prompt(name));
    await until(() => requests, rows => rows.some(row => row.name === name), `the ${name} model request`);
  };
  const findDraft = async text => until(async () => (await pending()).find(row => row.message === text && !row.sending),
    Boolean, 'the newly queued draft');
  await waitForQueueHost('queue-idle-host');
  await submit(idleBlocked);
  const idleDraft = await findDraft(idleBlocked);
  releaseQueueHost();
  await checkHistory(idleQueueGuard.handler, 'blocked', 'prompt.beforeSubmit');
  const parkedIdle = await until(async () => (await pending()).find(row => row.id === idleDraft.id),
    row => row?.version === idleDraft.version + 1 && !row.sending && row.message === idleBlocked,
    'the automatically dispatched draft parked after its initial denial');
  await disable(idleGrant);
  await waitForQueueHost('queue-resume-host');
  await submit(prompt('queue-after-resume'));
  await findDraft(prompt('queue-after-resume'));
  releaseQueueHost();
  const resumedQueue = await until(() => ipc('snapshot'), value => value.state?.sessionId === primary.id
    && !value.state.isStreaming && value.pendingMessages?.length === 2
    && value.messages.some(message => message.role === 'assistant' && textOf(message).includes(answer('queue-after-resume'))),
  'the unrelated submission and its authorized queued draft completing');
  assert.deepEqual(resumedQueue.pendingMessages.find(row => row.id === idleDraft.id), parkedIdle);
  assert.ok(!resumedQueue.messages.some(message => textOf(message).includes(idleBlocked)));
  checks.push(stage);

  const afterRestart = await nativeState();
  for (const native of [beforeRestart, afterRestart]) {
    assert.deepEqual(native.unexpected, []);
    assert.deepEqual(native.picker, []);
    assert.deepEqual(native.confirm, []);
  }
  const dialogs = [...beforeRestart.shown, ...afterRestart.shown];
  assert.equal(dialogs.filter(row => row.kind === 'picker').length, 4);
  assert.equal(dialogs.filter(row => row.kind === 'confirm' && !row.approved).length, 2);
  assert.equal(dialogs.filter(row => row.message === 'Disable required protection for this project?').length, 5);
  assert.deepEqual(posts, [{ result: 'ok' }]);
  assert.deepEqual(errors, []);
  assert.deepEqual(pageErrors, []);
  await writeFile(join(output, 'result.json'), JSON.stringify({ mode: exe ? 'packaged' : 'source', platform: process.platform,
    checks, versions, approvals, requests, nativeDialogs: dialogs.length, posts,
    scope: 'Independent marketplace packages, genuine Electron services and pinned Step Code with a disposable loopback provider; not installer, OSS marketplace, or real-model acceptance.',
  }, null, 2) + '\n');
  console.log(`Hooks runtime Electron acceptance passed (${checks.length} checks).`);
} catch (error) {
  await page?.screenshot({ path: join(output, 'failure.png'), timeout: 1500 }).catch(() => {});
  const hookActivity = page && await globalSettings().then(value => value.history.map(({ type, handlerId, actionId, status }) =>
    ({ type, handlerId, actionId, status }))).catch(() => undefined);
  await json(join(output, 'failure.json'), { stage, checks, versions, requests, approvals, errors, pageErrors,
    hookActivity, error: String(error), stack: error?.stack });
  throw error;
} finally {
  try { if (app) await closeDesktopFixtureAndWait(app); }
  finally {
    await new Promise(done => { transport.close(done); transport.closeAllConnections(); });
  }
  await removeTestProfile(profile);
}
