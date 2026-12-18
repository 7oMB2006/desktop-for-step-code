import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';
import { waitForSessionFixtureSnapshot } from './session-fixture.mjs';
import { sha256File, sha256Tree } from './verification-artifacts.mjs';

const scratch = await mkdtemp(join(tmpdir(), 'dfsc-provider-lifecycle-'));
const profile = join(scratch, 'profile');
const marker = join(profile, 'release');
const portFile = join(profile, 'port');
const projection = join(profile, 'step-runtime', 'models.json');
const held = Promise.withResolvers();
let app, awaitingReply = false, calls = 0;
let oldAttempts = 0, newAttempts = 0, verifiedRotation = false;
const replacement = createServer(async (req, res) => {
  newAttempts++;
  if (req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer rotated-synthetic' || newAttempts !== 1) {
    res.writeHead(400).end();
    return;
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  verifiedRotation = raw.includes('check-rotated-route');
  const chunk = { id: 'rotated', object: 'chat.completion.chunk', model: 'fixture',
    choices: [{ index: 0, delta: { role: 'assistant', content: 'Verified new route.' }, finish_reason: 'stop' }] };
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
});
const server = createServer(async (req, res) => {
  oldAttempts++;
  if (req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer synthetic' || ++calls > 2) {
    res.writeHead(400).end();
    return;
  }
  for await (const _ of req) { /* drain the fixture request */ }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
    id: 'fixture', object: 'chat.completion.chunk', model: 'fixture',
    choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`);
  send({ role: 'assistant', content: '' });
  if (calls === 1) {
    const child = `
      const fs = require("node:fs");
      const s = require("node:http").createServer((req,res) => res.end("preview"));
      s.listen(0,"127.0.0.1",()=>fs.writeFileSync(${JSON.stringify(portFile)}, String(s.address().port)));
      setInterval(()=>{if(fs.existsSync(${JSON.stringify(marker)}))process.exit(0)},100);
      setTimeout(()=>process.exit(1),90000);`;
    const command = `"${process.execPath.replaceAll('\\', '/')}" -e 'eval(Buffer.from("${Buffer.from(child).toString('base64')}","base64").toString())'`;
    send({ tool_calls: [{ index: 0, id: 'preview', type: 'function', function: {
      name: 'run_command', arguments: JSON.stringify({ command, run_in_background: true }),
    } }] });
    send({}, 'tool_calls');
  } else {
    awaitingReply = true;
    await held.promise;
    send({ content: 'Service started.' });
    send({}, 'stop');
  }
  res.end('data: [DONE]\n\n');
});

try {
  const local = join(scratch, 'AppData/Local'), roaming = join(scratch, 'AppData/Roaming');
  for (const path of [join(profile, 'step-runtime'), local, roaming])
    await mkdir(path, { recursive: true });
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'zh', workspaces: [] }));
  await writeFile(join(profile, 'step-runtime/config.toml'),
    'permissionPreset = "approve-for-me"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  await new Promise((ok, fail) => replacement.once('error', fail).listen(0, '127.0.0.1', ok));
  const nextUrl = `http://127.0.0.1:${replacement.address().port}/v1`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles(?:\(x86\))?|programw6432|processor_architecture)$/i.test(key)));
  Object.assign(env, { DESKTOP_TEST_USER_DATA: profile, HOME: scratch, USERPROFILE: scratch,
    LOCALAPPDATA: local, APPDATA: roaming, TMP: scratch, TEMP: scratch,
    HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1' });
  const executablePath = process.env.DESKTOP_VERIFY_EXE;
  const jobCandidate = process.argv.includes('--cli-jobs');
  const macStage = process.argv[2] === '--mac-stage' ? process.argv[3] : undefined;
  if (process.argv[2] === '--mac-stage') {
    assert.ok(process.platform === 'darwin' && process.arch === 'arm64' && !executablePath && !jobCandidate && macStage && isAbsolute(macStage));
    const runtime = join(macStage, 'runtime');
    const manifest = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
    const base = JSON.parse(await readFile('../patches/public-e1f1f19/manifest.json', 'utf8'));
    const overlay = JSON.parse(await readFile('../patches/public-e1f1f19/desktop-tasks.json', 'utf8'));
    assert.equal(manifest.commit, base.upstreamCommit);
    assert.equal(manifest.patchSha256, base.patchSha256);
    assert.equal(overlay.baseTree, base.patchedTree);
    assert.equal(manifest.entry, 'step/dist/bundle/step.js');
    assert.equal(manifest.platform, process.platform);
    assert.equal(manifest.arch, process.arch);
    assert.equal(manifest.patchedTree, overlay.patchedTree);
    assert.equal(manifest.taskOverlayTree, overlay.patchedTree);
    assert.equal(manifest.taskOverlaySha256, overlay.patchSha256);
    assert.deepEqual(manifest.patches, ['desktop-background-command-state', overlay.feature]);
    assert.equal(manifest.evaluationOnly, true);
    const node = join(runtime, 'node/node');
    const checkStage = async () => {
      assert.equal(await sha256File(node), manifest.nodeSha256);
      assert.equal(await sha256Tree(join(runtime, 'step/dist/bundle')), manifest.candidateBundleSha256);
    };
    await checkStage();
    execFileSync(process.execPath, ['--import', 'tsx', '--test', 'tests/background-task-macos-rpc.test.ts'], {
      stdio: 'inherit', env: { ...env, DFSC_TEST_MACOS_TASK_ENTRY: join(runtime, manifest.entry), DFSC_TEST_MACOS_TASK_NODE: node },
    });
    await checkStage();
    console.log('Native RPC verified staged bundle:', manifest.candidateBundleSha256);
  }
  if (jobCandidate) assert.ok(!executablePath && process.platform === 'win32');
  app = await launchDesktopAcceptance(electron, { executablePath, env, timeout: 60000,
    ...(jobCandidate ? { cwd: resolve('test-results/acceptance-cli-task-jobs') } : macStage ? { cwd: macStage } : {}),
    args: [...(executablePath ? [] : [resolve('.')]), '--disable-background-networking', '--proxy-server=http://127.0.0.1:9'] });
  const page = await app.firstWindow();
  const wait = (predicate, label) => waitForSessionFixtureSnapshot(page, predicate, label);
  await page.waitForFunction(() => !!window.desktop);
  const provider = {
    id: 'desktop-custom-11111111-1111-4111-8111-111111111111', name: 'Original',
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', enabled: true, keyless: false,
    models: [{ id: 'fixture', name: 'Fixture', reasoning: false, vision: false, contextWindow: 100000, maxTokens: 1024 }],
  };
  await page.evaluate(p => window.desktop.saveProvider(p, 'synthetic'), provider);
  await wait(s => !s.providerSettingsPending, 'initial provider');
  console.log('Initial provider applied.');
  const open = () => page.evaluate(() => window.desktop.newIndependentSession());
  const a = await open();
  await page.evaluate(async ({ id, provider }) => {
    await window.desktop.command('set_model', { provider, modelId: 'fixture' }, id);
    await window.desktop.command('set_permission_preset', { preset: 'approve-for-me' }, id);
    await window.desktop.command('prompt', { message: 'Start preview' }, id);
  }, { id: a.runtimeId, provider: provider.id });
  await wait(s => awaitingReply && s.state?.isStreaming, 'held reply');
  console.log('A is streaming after the tool call.');
  const before = await readFile(projection, 'utf8');
  const renamed = await page.evaluate(p => window.desktop.saveProvider(p), { ...provider, name: 'Display only' });
  assert.equal(renamed.providerSettingsPending, false);
  assert.equal(renamed.providerUpdate.impact, 'display');
  assert.equal(renamed.state.isStreaming, true);
  assert.equal(renamed.models.find(m => m.provider === provider.id)?.providerName, 'Display only');
  await assert.rejects(page.evaluate(p => window.desktop.saveProvider(p, 'replacement'), provider), /provider:requires-idle/);
  await assert.rejects(page.evaluate(p => window.desktop.saveProvider(p, 'rotated-synthetic'),
    { ...provider, baseUrl: nextUrl }), /provider:requires-idle/);
  assert.equal(newAttempts, 0);
  const interim = await page.evaluate(p => window.desktop.saveProvider(p), { ...provider, name: 'Intermediate',
    models: [{ ...provider.models[0], name: 'Intermediate fixture' }] });
  const saved = await page.evaluate(p => window.desktop.saveProvider(p), { ...provider, name: 'Updated',
    models: [{ ...provider.models[0], name: 'Updated fixture' }] });
  assert.equal(saved.providerSettingsPending, true);
  assert.equal(saved.providerUpdate.savedVersion, interim.providerUpdate.savedVersion + 1);
  held.resolve();
  await wait(s => !s.state?.isStreaming && s.state?.desktopBackgroundCommands?.count === 1, 'idle with preview');
  const b = await open();
  assert.notEqual(a.state.sessionId, b.state.sessionId);
  const enable = () => page.evaluate(([id, session]) =>
    window.desktop.clmAction(id, session, 'on'), [b.runtimeId, b.state.sessionId]);
  await delay(2200);
  const port = Number(await readFile(portFile, 'utf8'));
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
  const response = await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(3000) });
  assert.equal(await response.text(), 'preview');
  assert.equal(await readFile(projection, 'utf8'), before);
  const report = await page.evaluate(() => window.desktop.runtimeTasks());
  const owner = report.sessions.find(s => s.runtimeId === a.runtimeId);
  assert.equal(owner.commandCount, 1);
  assert.ok(report.provider.blockers.some(blocker => blocker.reason === 'command' && blocker.runtimeId === a.runtimeId));
  await assert.rejects(page.evaluate(b => window.desktop.clmAction(b.runtimeId, b.state.sessionId, 'compact'), b), /provider:pending/);
  await enable();
  assert.equal(await page.evaluate(id => window.desktop.clm(id).then(x => x.enabled), b.runtimeId), true);
  assert.equal(await (await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(3000) })).text(), 'preview');
  console.log('A retained the live HTTP preview; B enabled CLM while the catalog change waited.');
  const task = owner.tasks.find(t => t.status === 'running');
  assert.ok(task?.actions.includes('logs'));
  const hasJob = process.platform === 'win32' && (jobCandidate || !!executablePath);
  assert.equal(task.actions.includes('stop'), hasJob);
  if (hasJob) {
    assert.ok(task.memoryBytes > 0 && task.cpuPercent >= 0);
    assert.ok(task.ports?.includes(port));
  }
  const act = (target, action) => page.evaluate(({ target, action }) =>
    window.desktop.runtimeTaskAction(target, action), { target, action });
  if (hasJob) {
    const network = () => page.evaluate(() => window.desktop.networkSettings());
    const originalNetwork = await network();
    await assert.rejects(page.evaluate(() => window.desktop.saveNetwork({ mode: 'manual', proxyUrl: 'http://127.0.0.1:9' })),
      /Stop background commands/);
    assert.deepEqual(await network(), originalNetwork);
    const mcpName = 'isolated_disabled_mcp';
    const mcp = () => page.evaluate(async name => (await window.desktop.settings()).mcp[name], mcpName);
    assert.equal(await mcp(), undefined);
    await page.evaluate(name => window.desktop.saveMcp(name, { enabled: false, url: 'http://127.0.0.1:9/mcp' }), mcpName);
    assert.equal((await mcp()).enabled, false);
    assert.equal(await readFile(projection, 'utf8'), before);
    assert.equal((await page.evaluate(() => window.desktop.runtimeTasks())).sessions.find(s => s.runtimeId === a.runtimeId)
      ?.tasks.find(t => t.taskId === task.taskId)?.hostId, task.hostId);
    console.log('Disabled MCP saved without replacing the host; network changes remained fenced.');
    const cron = () => page.evaluate(() => window.desktop.cronList());
    const remove = job => page.evaluate(job => window.desktop.cronDelete(job.runtimeId, job.id, job.revision), job);
    const schedule = { runtimeId: a.runtimeId, expectedSessionId: a.state.sessionId, cron: '0 0 1 1 *',
      runAt: Date.now() + 86400000, prompt: 'isolated-future-task', recurring: false, durable: false };
    await page.evaluate(input => window.desktop.cronCreate(input), schedule);
    const jobs = await cron();
    assert.equal(jobs.sessionOwned, true);
    const job = jobs.tasks.find(item => item.prompt === schedule.prompt);
    assert.equal(job?.runtimeId, a.runtimeId);
    assert.ok(job.revision);
    await wait(s => s.providerUpdate.blockers.some(item => item.reason === 'cron' && item.runtimeId === a.runtimeId),
      'native scheduled job blocks provider restart');
    await assert.rejects(page.evaluate(name => window.desktop.saveMcp(name, null), mcpName), /capability:scheduled-work/);
    assert.equal((await mcp()).enabled, false);
    const protectedOwner = (await page.evaluate(() => window.desktop.runtimeTasks())).sessions.find(s => s.runtimeId === a.runtimeId);
    assert.equal(protectedOwner.commandCount, 1);
    assert.deepEqual(protectedOwner.tasks.find(t => t.taskId === task.taskId)?.actions, []);
    await assert.rejects(act(task, 'stop'), /task:unavailable/);
    await assert.rejects(page.evaluate(p => window.desktop.saveProvider(p, 'rejected-during-cron'), provider), /provider:requires-idle/);
    await page.evaluate(b => window.desktop.clmAction(b.runtimeId, b.state.sessionId, 'off'), b);
    await enable();
    assert.equal((await cron()).tasks.find(item => item.id === job.id)?.revision, job.revision);
    assert.equal(await (await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(3000) })).text(), 'preview');
    await remove(job);
    assert.equal((await cron()).tasks.some(item => item.id === job.id), false);
    await wait(s => s.providerUpdate.blockers.some(item => item.reason === 'command' && item.runtimeId === a.runtimeId)
      && !s.providerUpdate.blockers.some(item => item.reason === 'cron'), 'scheduled protection released');
    await page.evaluate(name => window.desktop.saveMcp(name, null), mcpName);
    assert.equal(await mcp(), undefined);
    console.log('Native Cron preserved the preview and blocked stale stop; B toggled CLM independently.');
  }
  assert.match((await act(task, 'logs')).logs, /started/);
  await assert.rejects(act({ ...task, hostId: 'expired' }, 'stop'), /task:unavailable/);
  if (hasJob) await act(task, 'stop');
  else {
    await assert.rejects(act(task, 'stop'), /task:unavailable/);
    assert.equal(await (await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(3000) })).text(), 'preview');
    await writeFile(marker, '');
  }
  // Avoid snapshot IPC here: it can itself trigger a provider retry.
  const deadline = Date.now() + 30000;
  while (JSON.parse(await readFile(projection, 'utf8')).providers[provider.id].models[0].name !== 'Updated fixture') {
    assert.ok(Date.now() < deadline, 'automatic projection timed out');
    await delay(100);
  }
  const after = await wait(s => !s.providerSettingsPending || s.providerApplyFailed, 'automatic recovery');
  assert.equal(after.providerApplyFailed, false);
  assert.equal(after.providerUpdate.appliedVersion, saved.providerUpdate.savedVersion);
  assert.equal(after.state.sessionId, b.state.sessionId);
  assert.equal(after.models.find(m => m.provider === provider.id)?.providerName, 'Updated');
  assert.equal(await page.evaluate(id => window.desktop.clm(id).then(x => x.enabled), b.runtimeId), true);
  assert.equal(calls, 2);
  console.log('Provider applied automatically; B enabled CLM without an extra model call.');
  const good = await readFile(projection);
  await writeFile(projection, '{');
  try {
    const failed = await page.evaluate(p => window.desktop.saveProvider(p, 'rotated-synthetic'), {
      ...provider, baseUrl: nextUrl, name: 'Updated', models: [{ ...provider.models[0], name: 'Updated fixture' }],
    });
    assert.equal(failed.providerUpdate.status, 'failed');
    assert.equal(failed.providerUpdate.appliedVersion, after.providerUpdate.appliedVersion);
    await assert.rejects(enable(), /provider:failed/);
    await page.locator('.runtime-tasks-entry').click();
    await page.getByRole('region', { name: '供应商配置状态' }).getByRole('button', { name: '重试应用' }).waitFor();
  } finally { await writeFile(projection, good); }
  await page.getByRole('region', { name: '供应商配置状态' }).getByRole('button', { name: '重试应用' }).click();
  const recovered = await wait(s => s.providerUpdate?.status === 'applied'
    && s.providerUpdate.appliedVersion === after.providerUpdate.appliedVersion + 1, 'UI retry recovery');
  assert.equal(recovered.providerUpdate.status, 'applied');
  assert.equal(recovered.providerUpdate.appliedVersion, after.providerUpdate.appliedVersion + 1);
  assert.equal(recovered.state.sessionId, b.state.sessionId);
  assert.equal(await page.evaluate(id => window.desktop.clm(id).then(x => x.enabled), b.runtimeId), true);
  assert.equal(calls, 2);
  console.log('Failed projection stayed isolated; retry restored the original session and CLM.');
  assert.equal(newAttempts, 0);
  assert.equal(oldAttempts, 2);
  await page.locator('.runtime-tasks > header button').first().click();
  await page.evaluate(async ({ runtimeId, provider }) => {
    await window.desktop.command('set_model', { provider, modelId: 'fixture' }, runtimeId);
    await window.desktop.command('prompt', { message: 'check-rotated-route' }, runtimeId);
  }, { runtimeId: recovered.runtimeId, provider: provider.id });
  await wait(s => s.state?.sessionId === b.state.sessionId && !s.state.isStreaming &&
    s.messages.some(message => message.role === 'assistant' && JSON.stringify(message.content).includes('Verified new route.')),
  'response after routing and credential rotation');
  assert.equal(verifiedRotation, true);
  assert.equal(newAttempts, 1);
  assert.equal(oldAttempts, 2);
  console.log('Only the replacement endpoint received the post-recovery request, with the replacement credential.');
} catch (error) {
  console.error(error.message);
  for (const file of await readdir(join(profile, 'logs')).catch(() => [])) {
    const log = await readFile(join(profile, 'logs', file), 'utf8');
    if (log.includes('provider-settings-apply'))
      console.error(log.match(/STARTUP_NOT_READY|Could not restore working context mode|Runtime changed session identity|Session operation in progress|Error: [A-Za-z ]{1,80}/g));
  }
  throw error;
} finally {
  held.resolve();
  await writeFile(marker, '');
  replacement.closeAllConnections();
  if (replacement.listening) await new Promise(ok => replacement.close(ok));
  server.closeAllConnections();
  if (server.listening) await new Promise(ok => server.close(ok));
  if (app) await closeDesktopFixtureAndWait(app);
  await removeTestProfile(scratch);
}
