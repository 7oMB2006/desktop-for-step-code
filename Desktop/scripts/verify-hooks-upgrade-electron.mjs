import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { mkdtemp } from './test-profile.mjs';

const desktop = resolve(fileURLToPath(new URL('../', import.meta.url)));
const executablePath = process.env.DESKTOP_VERIFY_EXE && resolve(process.env.DESKTOP_VERIFY_EXE);
const output = resolve(process.env.DESKTOP_VERIFY_OUTPUT ?? join(desktop, 'test-results/hooks-upgrade'));
const scratch = resolve(process.env.DESKTOP_TEST_SCRATCH ?? join(dirname(output), 'hooks-upgrade-scratch'));
await mkdir(output, { recursive: true });
await mkdir(scratch, { recursive: true });
const profile = await realpath(await mkdtemp(join(scratch, 'profile-')));
const runtime = join(profile, 'step-runtime');
const project = join(profile, 'upgrade-project');
const market = join(profile, 'market');
const pluginId = 'dfsc-progress-board', pluginName = 'Progress Board';
const sessionId = 'hook-upgrade-history';
await mkdir(project);
await mkdir(join(runtime, 'sessions'), { recursive: true });
await mkdir(join(runtime, 'plugins'));
await writeFile(join(runtime, 'plugins/.stepcode-preinstalled'), '["steppage"]');
await writeFile(join(runtime, 'config.toml'), [
  'defaultProvider = "fixture"', 'defaultModel = "fixture"', 'permissionPreset = "ask"',
  '[telemetry]', 'enabled = false', '[mcp_servers.steppage__steppage]', 'enabled = false', '',
].join('\n'));
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  language: 'en', theme: 'light', autoCheckUpdates: false, autoGenerateSessionTitles: false,
  workspace: project, workspaces: [project],
  approvalNotifications: false, completionNotifications: false, completionSound: false,
}));
const timestamp = new Date().toISOString();
const text = 'Isolated Hook upgrade history.';
await writeFile(join(runtime, `sessions/${sessionId}.jsonl`), [
  { type: 'session', version: 3, id: sessionId, cwd: project, timestamp },
  { type: 'message', id: 'user', parentId: null, timestamp, message: { role: 'user', timestamp: Date.now(), content: text } },
  { type: 'message', id: 'assistant', parentId: 'user', timestamp, message: { role: 'assistant', timestamp: Date.now(),
    content: [{ type: 'text', text }], stopReason: 'stop', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } } } },
].map(record => JSON.stringify(record)).join('\n') + '\n');

await cp(resolve(desktop, '../examples/plugins/hooks-starter'), market, { recursive: true });
const manifestPath = join(market, 'plugins', pluginId, 'step.plugin.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const git = (...args) => execFileSync('git', ['-C', market, '-c', 'commit.gpgSign=false',
  '-c', `core.hooksPath=${join(profile, 'no-git-hooks')}`, ...args], { windowsHide: true, encoding: 'utf8', timeout: 30000 }).trim();
git('init', '--template=', '--initial-branch=main');
const publish = async version => {
  await writeFile(manifestPath, JSON.stringify({ ...manifest, version }) + '\n');
  git('add', '--all');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', `Hook fixture ${version}`);
  return git('rev-parse', 'HEAD');
};
const versions = { before: await publish('1.0.0') };

const requests = [], modelErrors = [], pageErrors = [], checks = [];
const phases = new Set(['before', 'ungranted', 'regranted']);
const witness = phase => `DFSC_HOOK_UPGRADE_${phase.toUpperCase()}`;
const transport = createServer(async (request, response) => {
  try {
    if (request.method === 'GET' && request.url === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[{"id":"fixture"}]}');
      return;
    }
    assert.equal(request.url, '/v1/chat/completions');
    let raw = '';
    for await (const part of request) { raw += part; assert.ok(raw.length < 8 * 1024 * 1024); }
    const body = JSON.parse(raw);
    const pattern = /HOOK-UPGRADE:(before|ungranted|regranted)/;
    const index = body.messages.findLastIndex(message => message.role === 'user' && pattern.test(JSON.stringify(message.content)));
    assert.ok(index >= 0, 'Unexpected model request in the upgrade fixture');
    const phase = pattern.exec(JSON.stringify(body.messages[index].content))[1];
    assert.ok(phases.has(phase));
    const result = body.messages.slice(index + 1).find(message => message.role === 'tool');
    requests.push({ phase, stage: result ? 'executed' : 'proposed' });
    if (result) assert.ok(JSON.stringify(result.content).includes(witness(phase)), 'The native command must actually return its witness');
    else assert.ok(body.tools.some(item => item.function.name === 'run_command'));
    const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({
      id: 'hook-upgrade', object: 'chat.completion.chunk', model: 'fixture', created: 1,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`;
    const command = `printf '${witness(phase)}\\n'; for ((attempt = 0; attempt < 450; attempt++)); do if [ -f release-${phase} ]; then exit 0; fi; sleep 0.1; done; exit 9`;
    const reply = result
      ? chunk({ role: 'assistant', content: `Fixture finished ${phase}.` }) + chunk({}, 'stop')
      : chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `command-${phase}`, type: 'function',
        function: { name: 'run_command', arguments: JSON.stringify({ command, cwd: project }) } }] }) + chunk({}, 'tool_calls');
    response.writeHead(200, { 'content-type': 'text/event-stream' }).end(`${reply}data: [DONE]\n\n`);
  } catch (error) {
    modelErrors.push(error.message);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
});
await new Promise(done => transport.listen(0, '127.0.0.1', done));
let app, page, phase = 'launch', complete = false, trustAcknowledged;
const mark = name => { phase = name; console.log(`Hooks upgrade acceptance: ${name}`); };
const ipc = (method, ...args) => page.evaluate(({ method, args }) => window.desktop[method](...args), { method, args });
const button = name => page.getByRole('button', { name, exact: true });
const catalog = () => ipc('capabilityCatalog');
const mutate = input => ipc('capabilityMutate', input);
const installed = async () => (await catalog()).plugins.find(item => item.id === pluginId);
const progress = (ref, projectRef) => ipc('hookProgress', ref, 'progress', projectRef);
async function until(read, accept, label) {
  const deadline = Date.now() + 30000;
  do {
    assert.deepEqual(modelErrors, []);
    const value = await read();
    if (accept(value)) return value;
    await delay(75);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${label}`);
}

try {
  await writeFile(join(runtime, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: `http://127.0.0.1:${transport.address().port}/v1`, api: 'openai-completions', apiKey: 'fixture',
    models: [{ id: 'fixture', name: 'Loopback Hook fixture', input: ['text'], contextWindow: 32768, maxTokens: 1024 }],
  } } }));
  for (const name of phases) await writeFile(join(project, `release-${name}`), 'release\n');
  const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
    DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-personal-steppage.mjs') };
  for (const key of Object.keys(env)) if (/^(ELECTRON_RUN_AS_NODE|DESKTOP_DEV_URL|NODE_OPTIONS|STEP|PI_|AI_AGENT)/i.test(key)
    || /(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|COOKIE)$/i.test(key)) delete env[key];
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), env, cwd: desktop, timeout: 60000,
    args: [...(executablePath ? [] : [desktop]), '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion'] });
  page = await app.firstWindow();
  page.setDefaultTimeout(25000);
  page.on('pageerror', error => pageErrors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive(); window.setSize(1440, 950);
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  const savedSession = page.locator(`[data-reorder-kind="session"][data-reorder-id="${sessionId}"] > button`).first();
  assert.equal(await savedSession.evaluate(() => typeof window.require), 'undefined');
  await savedSession.click();
  const initial = await waitForSessionFixtureSnapshot(page, value => value.status === 'connected'
    && value.state?.sessionId === sessionId, 'the persisted fixture conversation');
  const submit = async value => {
    const input = page.locator('.composer > .composer-input');
    await input.fill(value);
    await input.press('Escape');
    await input.press('Enter');
  };
  const turn = async name => {
    await waitForSessionFixtureTools(page);
    await submit(`HOOK-UPGRADE:${name}`);
    await button('Approve this call').click();
    await waitForSessionFixtureSnapshot(page, value => value.state?.sessionId === sessionId
      && !value.state.isStreaming && value.messages.some(message => message.role === 'assistant'
        && JSON.stringify(message.content).includes(`Fixture finished ${name}.`)), `actual native command result (${name})`);
    assert.deepEqual(requests.filter(item => item.phase === name).map(item => item.stage), ['proposed', 'executed']);
  };
  await waitForSessionFixtureTools(page, initial.runtimeId);

  mark('install, grant and observe the first package');
  await submit('/trust');
  const trust = page.getByRole('dialog', { name: 'Trust this project?', exact: true });
  const confirm = trust.getByRole('button', { name: 'Trust project and save', exact: true }).and(page.locator('button:enabled'));
  await confirm.waitFor();
  const approval = (await ipc('snapshot')).requests.find(item => item.projectTrust?.cwd === project);
  assert.ok(approval && approval.runtimeId === initial.runtimeId, 'The drawer must represent the native project trust request');
  // Activate the real control without targeting coordinates on the moving drawer.
  trustAcknowledged = false;
  await confirm.press('Enter');
  const trusted = await until(async () => {
    const snapshot = await ipc('snapshot');
    assert.equal(snapshot.runtimeId, initial.runtimeId, 'Saving project trust must not replace the host');
    trustAcknowledged = !snapshot.requests.some(item => item.id === approval.id);
    if (trustAcknowledged) return (await ipc('hookSettings')).projects.find(item => item.label === 'upgrade-project');
  }, item => item?.trusted, 'the project trust response and saved decision');
  assert.deepEqual(JSON.parse(await readFile(join(runtime, 'agent/trust.json'), 'utf8')), { [project]: true });
  const projectRef = trusted.ref;
  assert.deepEqual((await mutate({ action: 'marketplace-add', source: pathToFileURL(market).href })).warnings, []);
  const candidate = (await catalog()).available.find(item => item.name === pluginId);
  assert.ok(candidate?.package?.ref);
  await mutate({ action: 'plugin-install', name: pluginId, marketplace: candidate.marketplace, ref: candidate.package.ref });
  const previous = await until(installed, item => item?.version === '1.0.0' && item.package?.hooksAvailable, 'old installed receipt');
  const oldRef = previous.package.ref;
  const projectRule = async ref => (await ipc('hookPluginSettings', ref)).rules.find(item => item.projectRef === projectRef);
  const oldRule = await projectRule(oldRef);
  const grant = (ref, rule) => ipc('hookSetPluginEnabled', { ref, projectRef, ruleId: rule.rule.id,
    revision: rule.revision, enabled: true });
  assert.equal(oldRule.enabled, false);
  await grant(oldRef, oldRule);
  assert.equal((await projectRule(oldRef)).enabled, true);
  await turn('before');
  const oldRows = (await until(() => progress(oldRef, projectRef), state => state.rows.some(row => row.phase === 'ended'
    && row.outcome === 'returned'), 'old authorized board rows')).rows;
  checks.push(phase);

  mark('the native update button replaces the receipt without inheriting the grant');
  versions.after = await publish('1.1.0');
  assert.deepEqual(git('diff', '--name-only', versions.before, versions.after).split(/\r?\n/), [`plugins/${pluginId}/step.plugin.json`]);
  await mutate({ action: 'plugin-check-updates' });
  const pending = await until(installed, item => item?.update?.status === 'available', 'verified update candidate');
  assert.equal(pending.version, '1.0.0');
  const preflight = await ipc('pluginUpdatePreflight', { id: pluginId, ref: pending.package.ref, candidate: pending.update.ref });
  assert.equal(preflight.status, 'compatible');
  assert.equal(preflight.readiness, 'ready');
  assert.equal((await installed()).version, '1.0.0', 'Preflight is read-only');
  await button('Plugin marketplace').click();
  await page.getByRole('region', { name: 'Plugin center', exact: true })
    .getByRole('button', { name: `Update ${pluginName} to v1.1.0`, exact: true }).click();
  const update = await until(() => ipc('pluginUpdateOperation', { pluginId }), value => value?.phase === 'done',
    'the compatible update to commit from the real button');
  assert.equal(update.installation, 'committed');
  const next = await until(installed, item => item?.version === '1.1.0' && item.package?.hooksAvailable, 'new installed receipt');
  const newRef = next.package.ref;
  assert.notEqual(newRef, oldRef);
  const newRule = await projectRule(newRef);
  assert.deepEqual(newRule.rule, oldRule.rule);
  assert.notEqual(newRule.revision, oldRule.revision);
  assert.equal(newRule.enabled, false);
  await assert.rejects(progress(oldRef, projectRef), /hooks:stale-plugin/);
  await assert.rejects(grant(newRef, oldRule), /hooks:stale/);
  assert.deepEqual((await progress(newRef, projectRef)).rows, []);
  await button('Back to conversation').click();
  assert.equal((await ipc('snapshot')).state.sessionId, sessionId);
  assert.equal(requests.length, 2, 'Checking and installing the update must not send a model request');
  checks.push(phase);

  mark('a real turn without a new grant does not reach either board');
  await turn('ungranted');
  assert.equal((await projectRule(newRef)).enabled, false);
  assert.deepEqual((await progress(newRef, projectRef)).rows, []);
  await assert.rejects(progress(oldRef, projectRef), /hooks:stale-plugin/);
  checks.push(phase);

  mark('a fresh grant resumes delivery without historical replay');
  await grant(newRef, newRule);
  assert.ok((await projectRule(newRef)).enabled);
  assert.deepEqual((await progress(newRef, projectRef)).rows, []);
  await turn('regranted');
  const freshRows = (await until(() => progress(newRef, projectRef),
    state => state.rows.some(row => row.phase === 'ended' && row.outcome === 'returned'), 'new authorized board rows')).rows;
  assert.equal(new Set(freshRows.map(row => row.runRef)).size, 1);
  assert.ok(freshRows.every(row => !oldRows.some(old => old.runRef === row.runRef)));
  assert.deepEqual(modelErrors, []);
  assert.deepEqual(pageErrors, []);
  checks.push(phase);
  complete = true;
} catch (error) {
  await page?.screenshot({ path: join(output, 'failure.png'), timeout: 1500 }).catch(() => {});
  await writeFile(join(output, 'failure.json'), JSON.stringify({ phase, checks, versions, requests, modelErrors,
    pageErrors, trustAcknowledged, error: String(error) }, null, 2));
  throw error;
} finally {
  transport.closeAllConnections();
  try {
    if (app) await closeDesktopFixtureAndWait(app);
  } finally {
    await new Promise(done => transport.close(done));
  }
}
assert.equal(complete, true);
await writeFile(join(output, 'result.json'), JSON.stringify({ complete, mode: executablePath ? 'packaged' : 'source',
  platform: process.platform, versions, checks, requests,
  scope: 'Independent local Git installation and upgrade, production Electron and pinned runtime, loopback model; not public market or installer acceptance.',
}, null, 2) + '\n');
