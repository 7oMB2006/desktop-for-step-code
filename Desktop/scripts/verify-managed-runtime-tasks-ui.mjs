import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';

const scratch = await mkdtemp(join(tmpdir(), 'dfsc-managed-task-ui-'));
const profile = join(scratch, 'profile');
const root = join(profile, 'step-runtime');
const market = join(profile, 'fixture-market');
const id = 'managed-task-fixture';
const trace = join(scratch, 'service-trace.txt');
const reservation = createServer();
await new Promise((done, fail) => reservation.once('error', fail).listen(0, '127.0.0.1', done));
const { port } = reservation.address();
await new Promise((done, fail) => reservation.close(error => error ? fail(error) : done()));
let app;
let modelRequests = 0;
const modelServer = createHttpServer((_req, res) => { modelRequests++; res.writeHead(500).end(); });
try {
  for (const dir of [join(root, 'plugins'), join(market, '.step-plugin'), join(market, 'plugins', id, 'dist'),
    join(scratch, 'AppData/Local'), join(scratch, 'AppData/Roaming')]) await mkdir(dir, { recursive: true });
  await writeFile(join(root, 'plugins/.stepcode-preinstalled'), '["steppage"]');
  await writeFile(join(root, 'config.toml'), '[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'zh', workspaces: [], autoCheckUpdates: false }));
  await writeFile(join(market, '.step-plugin/marketplace.json'), JSON.stringify({
    name: 'task-fixture-market', plugins: [{ name: id, source: `./plugins/${id}` }],
  }));
  const plugin = join(market, 'plugins', id);
  await writeFile(join(plugin, 'step.plugin.json'), JSON.stringify({ id, name: 'Managed Task Fixture', version: '1.0.0' }));
  await writeFile(join(plugin, 'dfsc.plugin.json'), JSON.stringify({
    schemaVersion: 1, webui: { port, auth: 'local-ticket-v1', managedEntry: 'dist/webui.mjs', guide: 'README.md' },
  }));
  await writeFile(join(plugin, 'README.md'), '# Managed Task Fixture\n');
  await writeFile(join(plugin, 'dist/webui.mjs'), `
import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { appendFileSync } from 'node:fs';
const trace = value => appendFileSync(${JSON.stringify(trace)}, value + '\\n');
process.on('uncaughtException', error => { trace('uncaught: ' + error.message); process.exit(1); });
trace('started');
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
process.once('disconnect', () => process.exit(0));
process.once('message', ({ type, instance, key }) => {
  trace('init: ' + type);
  if (type !== 'dfsc-webui-init') process.exit(1);
  const proof = (...fields) => createHmac('sha256', Buffer.from(key, 'base64url')).update(JSON.stringify(fields)).digest('base64url');
  createServer(async (req, res) => {
    trace('request: ' + req.method + ' ' + req.url);
    if (req.method === 'GET' && req.url === '/health') return res.end(JSON.stringify({ pid: process.pid }));
    if (req.method !== 'POST' || req.url !== '/.well-known/dfsc-webui/issue') return res.writeHead(404).end();
    let body = ''; for await (const part of req) body += part;
    const issued = JSON.parse(body);
    if (issued.proof !== proof('local-ticket-v1', 'issue', instance, port, issued.nonce, issued.at)) return res.writeHead(403).end();
    const ticket = randomBytes(32).toString('base64url');
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ticket, proof: proof('local-ticket-v1', 'issued', issued.nonce, ticket) }));
  }).listen(port, '127.0.0.1', () => { trace('listening'); process.send({ type: 'dfsc-webui-ready', port }); });
});
`);
  await new Promise((done, fail) => modelServer.once('error', fail).listen(0, '127.0.0.1', done));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles(?:\(x86\))?|programw6432|processor_architecture)$/i.test(key)));
  Object.assign(env, { DESKTOP_TEST_USER_DATA: profile, HOME: scratch, USERPROFILE: scratch,
    LOCALAPPDATA: join(scratch, 'AppData/Local'), APPDATA: join(scratch, 'AppData/Roaming'), TMP: scratch, TEMP: scratch,
    DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-steppage.mjs'),
    HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1' });
  const executablePath = process.env.DESKTOP_VERIFY_EXE;
  app = await launchDesktopAcceptance(electron, { executablePath,
    ...(!executablePath && { cwd: resolve('test-results/acceptance-cli-task-jobs') }),
    args: [...(executablePath ? [] : [resolve('.')]), '--disable-background-networking', '--proxy-server=http://127.0.0.1:9'], env, timeout: 60000 });
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.desktop));
  const ipc = (method, input) => page.evaluate(({ method, input }) => window.desktop[method](input), { method, input });
  await ipc('capabilityMutate', { action: 'marketplace-add', source: market });
  const candidate = (await ipc('capabilityCatalog')).available.find(item => item.name === id);
  assert.ok(candidate?.package?.ref);
  await ipc('capabilityMutate', { action: 'plugin-install', name: id, marketplace: candidate.marketplace, ref: candidate.package.ref });
  const installed = (await ipc('capabilityCatalog')).plugins.find(item => item.id === id);
  assert.ok(installed?.package?.ref);
  const service = action => ipc('pluginWebuiService', { ref: installed.package.ref, action, ...(['start', 'restart'].includes(action) && { port: null }) });
  const tasks = () => page.evaluate(() => window.desktop.runtimeTasks());
  assert.equal((await service('start')).state, 'running');
  const first = (await tasks()).services.find(item => item.pluginId === id);
  assert.ok(first && first.port === port);
  const health = async () => {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200);
    return response.json();
  };
  const before = await health();
  const mockProvider = {
    id: 'desktop-custom-22222222-2222-4222-8222-222222222222', name: 'Task fixture provider',
    baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`, api: 'openai-completions', enabled: true, keyless: false,
    models: [{ id: 'fixture-model', name: 'Fixture model', reasoning: false, vision: false, contextWindow: 100000, maxTokens: 1024 }],
  };
  await page.evaluate(provider => window.desktop.saveProvider(provider, 'synthetic'), mockProvider);
  await page.waitForFunction(async () => {
    const update = (await window.desktop.runtimeTasks()).provider;
    return update.status === 'applied' && update.savedVersion === update.appliedVersion;
  });
  const after = (await tasks()).services.find(item => item.pluginId === id);
  assert.deepEqual(after, first, 'provider catalog refresh must preserve service generation and port');
  assert.equal((await health()).pid, before.pid, 'provider refresh must not restart the service process');
  assert.equal(modelRequests, 0, 'provider refresh must not make model requests');
  await page.locator('.runtime-tasks-entry').click();
  const group = page.locator('.runtime-task-services');
  await group.getByText(id, { exact: true }).waitFor();
  await group.getByText(new RegExp(`端口: ${port}.*运行时长`)).waitFor();
  await group.getByRole('button', { name: '停止', exact: true }).click();
  await group.getByRole('group', { name: '确认服务操作' }).getByText('这会断开已打开的插件页面连接。').waitFor();
  assert.equal((await service('restart')).state, 'running');
  const second = (await tasks()).services.find(item => item.pluginId === id);
  assert.ok(second && second.taskId !== first.taskId, 'restart must create a new service generation');
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.runtime-task-services [aria-label="确认服务操作"]'));
  await group.getByRole('button', { name: '重启', exact: true }).click();
  await group.getByRole('group', { name: '确认服务操作' }).getByRole('button', { name: '确认' }).click();
  await page.waitForFunction(async ({ id, old }) => {
    const report = await window.desktop.runtimeTasks();
    return report.services?.some(item => item.pluginId === id && item.taskId !== old);
  }, { id, old: second.taskId });
  await group.getByRole('button', { name: '停止', exact: true }).click();
  await group.getByRole('group', { name: '确认服务操作' }).getByRole('button', { name: '确认' }).click();
  await group.waitFor({ state: 'detached' });
  assert.equal((await tasks()).services.some(item => item.pluginId === id), false);
  console.log('Managed WebUI service UI: separate group, generation invalidation, restart and stop passed.');
} catch (error) {
  console.error('Managed WebUI acceptance failed:', error);
  console.error('Fixture service trace:', await readFile(trace, 'utf8').catch(() => '(service did not start)'));
  throw error;
} finally {
  if (app) await closeDesktopFixtureAndWait(app);
  modelServer.closeAllConnections();
  if (modelServer.listening) await new Promise(done => modelServer.close(done));
  await removeTestProfile(scratch);
}
