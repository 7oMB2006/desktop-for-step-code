import assert from 'node:assert/strict';
import { access, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { settleLayout } from './settle-layout.mjs';
import { mkdtemp, retainTestProfile } from './test-profile.mjs';

const build = process.argv[2], output = process.argv[3];
assert.ok(isAbsolute(build ?? '') && isAbsolute(output ?? ''), 'Pass the isolated source build and a new absolute evidence directory');
await access(join(build, 'main.cjs'));
await mkdir(output);
const profile = await realpath(await mkdtemp(join(output, 'profile-')));
const root = join(profile, 'step-runtime'), market = join(profile, 'fixture-market');
const specs = [
  { id: 'webui-target', name: 'Removal Target' },
  { id: 'webui-retry', name: 'Removal Retry' },
  { id: 'webui-control', name: 'Removal Control' },
];
const [target, retry, control] = specs;
const marketManifest = { name: 'fixture-market', plugins: specs.map(({ id }) => ({ name: id, source: `./plugins/${id}` })) };

async function freePort() {
  const server = createServer();
  await new Promise((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
  const { port } = server.address();
  await new Promise((done, fail) => server.close(error => error ? fail(error) : done()));
  return port;
}
await mkdir(join(root, 'plugins'), { recursive: true });
await writeFile(join(root, 'plugins/.stepcode-preinstalled'), '["steppage"]');
await writeFile(join(root, 'config.toml'), '[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  language: 'en', theme: 'light', workspaces: [], autoCheckUpdates: false, autoGenerateSessionTitles: false,
  network: { mode: 'manual', proxyUrl: 'http://127.0.0.1:1' },
}));
await mkdir(join(market, '.step-plugin'), { recursive: true });
await writeFile(join(market, '.step-plugin/marketplace.json'), JSON.stringify(marketManifest));
for (const spec of specs) {
  do { spec.port = await freePort(); } while (specs.some(other => other !== spec && other.port === spec.port));
  const dir = join(market, 'plugins', spec.id);
  await mkdir(join(dir, 'dist'), { recursive: true });
  await writeFile(join(dir, 'step.plugin.json'), JSON.stringify({ id: spec.id, name: spec.name, version: '1.0.0' }));
  await writeFile(join(dir, 'dfsc.plugin.json'), JSON.stringify({
    schemaVersion: 1,
    webui: { port: spec.port, auth: 'local-ticket-v1', managedEntry: 'dist/webui.mjs', guide: 'README.md' },
  }));
  await writeFile(join(dir, 'README.md'), `# ${spec.name}\n`);
  await writeFile(join(dir, 'dist/webui.mjs'), `
import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
process.once('disconnect', () => process.exit(0));
process.once('message', ({ type, instance, key }) => {
  if (type !== 'dfsc-webui-init') process.exit(1);
  const proof = (...fields) => createHmac('sha256', Buffer.from(key, 'base64url')).update(JSON.stringify(fields)).digest('base64url');
  createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') return res.end(JSON.stringify({ pid: process.pid }));
    if (req.method !== 'POST' || req.url !== '/.well-known/dfsc-webui/issue') return res.writeHead(404).end();
    let body = '';
    for await (const part of req) body += part;
    const issued = JSON.parse(body);
    if (issued.proof !== proof('local-ticket-v1', 'issue', instance, port, issued.nonce, issued.at)) return res.writeHead(403).end();
    const ticket = randomBytes(32).toString('base64url');
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      .end(JSON.stringify({ ticket, proof: proof('local-ticket-v1', 'issued', issued.nonce, ticket) }));
  }).listen(port, '127.0.0.1', () => process.send({ type: 'dfsc-webui-ready', port }));
});
`);
}
const denyRemoval = join(profile, 'deny-removal');
const fault = join(profile, 'capability-admin-fixture.cjs');
await writeFile(fault, `
const fs = require('node:fs/promises');
const disk = require('node:fs'), flag = ${JSON.stringify(denyRemoval)};
const rm = fs.rm, target = ${JSON.stringify(join(root, 'plugins', retry.id))};
fs.rm = function(path, ...options) {
  if (path === target && disk.existsSync(flag) && disk.readFileSync(flag, 'utf8') === 'on')
    throw Object.assign(new Error('Isolated uninstall fixture denied deleting the target'), { code: 'EBUSY' });
  return rm.call(this, path, ...options);
};
require('node:module').syncBuiltinESMExports();
`);
const env = { ...process.env };
for (const key of Object.keys(env))
  if (/^(ELECTRON_|DESKTOP_(?:DEV_URL|TEST_STARTUP_WINDOW)|NODE_OPTIONS|NODE_PATH|STEP|PI_|AI_AGENT)/i.test(key)
    || /(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|COOKIE)$/i.test(key)
    || /^(?:HTTP|HTTPS|ALL|NO)_PROXY$/i.test(key)) delete env[key];
Object.assign(env, { DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
  DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-steppage.mjs') });

let app, page, phase = 'launch', passed = false, firstPid;
const checks = [], windowEvents = [], rendererErrors = [];
const check = label => { checks.push(label); console.log(`PASS: ${label}`); };
const ipc = (method, input) => page.evaluate(({ method, input }) => window.desktop[method](input), { method, input });
const catalog = () => ipc('capabilityCatalog');
const installed = async spec => (await catalog()).plugins.find(item => item.id === spec.id);
const request = async spec => ({ id: spec.id, ref: (await installed(spec)).package.ref });
const receipts = async () => JSON.parse(await readFile(join(root, 'desktop-plugins/installations.json'), 'utf8')).installations;
const service = async (spec, action, port) => ipc('pluginWebuiService', {
  ref: (await request(spec)).ref, action, ...(action === 'start' && { port: port ?? null }),
});
const health = spec => fetch(`http://127.0.0.1:${spec.port}/health`, { signal: AbortSignal.timeout(1000) }).then(value => value.json());
const plugins = () => page.getByRole('button', { name: 'Plugin marketplace', exact: true });
const dialog = () => page.getByRole('dialog', { name: 'Uninstall plugin', exact: true });
const click = (scope, name) => scope.getByRole('button', { name, exact: true }).click();
const activePopover = () => page.locator('.pc-messages-popover:popover-open');
const openRemoval = async spec => {
  if (!await page.getByRole('heading', { name: spec.name, exact: true }).isVisible()) {
    if (await page.getByRole('button', { name: 'All plugins', exact: true }).isVisible())
      await click(page, 'All plugins');
    await click(page, `Configure ${spec.name}`);
  }
  await click(page, 'Uninstall plugin');
  await dialog().waitFor();
};
async function launch() {
  app = await electron.launch({ args: [resolve(build)], cwd: resolve(build), env, timeout: 60000 });
  const pid = await app.evaluate(({ app, BrowserWindow }, { profile, fault }) => {
    const { resolve, basename } = process.getBuiltinModule('node:path');
    if (resolve(app.getPath('userData')) !== resolve(profile)) throw new Error('Unexpected app profile');
    const observe = window => {
      if (window.isVisible() || window.isFocused()) throw new Error('This acceptance requires hidden Electron windows');
      for (const event of ['show', 'focus']) window.on(event, () => globalThis.fixtureWindowEvents.push(event));
    };
    globalThis.fixtureWindowEvents = [];
    BrowserWindow.getAllWindows().forEach(observe);
    app.on('browser-window-created', (_event, window) => observe(window));
    const cp = process.getBuiltinModule('node:child_process'), spawn = cp.spawn;
    globalThis.fixtureWebui = new Map();
    cp.spawn = function(file, args, options) {
      if (args?.[0] && basename(args[0]) === 'capability-admin.mjs') args = ['--require', fault, ...args];
      const child = spawn.call(this, file, args, options);
      if (basename(args?.[0] ?? '') === 'webui.mjs' && args.includes('--dfsc-managed')) {
        globalThis.fixtureWebui.set(child.pid, child);
        child.once('exit', () => globalThis.fixtureWebui.delete(child.pid));
      }
      return child;
    };
    return process.pid;
  }, { profile, fault });
  page = await app.firstWindow();
  page.on('pageerror', error => rendererErrors.push(String(error)));
  await plugins().waitFor();
  return pid;
}
async function close() {
  if (!app) return;
  const state = await app.evaluate(({ BrowserWindow }) => ({ events: globalThis.fixtureWindowEvents,
    visible: BrowserWindow.getAllWindows().some(window => window.isVisible() || window.isFocused()) })).catch(() => undefined);
  await closeDesktopFixtureAndWait(app);
  app = undefined;
  assert.ok(state, 'Could not audit window visibility');
  windowEvents.push(state);
  assert.deepEqual(state, { events: [], visible: false });
}
const stopFault = (pid, enabled) => app.evaluate((_electron, { pid, enabled }) => {
  if (enabled) {
    const child = globalThis.fixtureWebui.get(pid);
    if (!child?.connected) throw new Error('The exact managed fixture child was not found');
    const { disconnect, kill } = child;
    globalThis.restoreFixtureStop = () => Object.assign(child, { disconnect, kill });
    child.disconnect = () => {};
    child.kill = () => false;
  } else globalThis.restoreFixtureStop?.();
}, { pid, enabled });

try {
  firstPid = await launch();
  await ipc('capabilityMutate', { action: 'marketplace-add', source: market });
  for (const spec of specs) {
    const candidate = (await catalog()).available.find(item => item.name === spec.id);
    assert.ok(candidate?.package?.ref);
    await ipc('capabilityMutate', { action: 'plugin-install', name: spec.id, marketplace: candidate.marketplace, ref: candidate.package.ref });
  }
  const before = await receipts();
  const baseline = before.find(item => item.id === control.id);
  assert.equal(baseline.state, 'installed');
  const cachedManifest = join(root, 'marketplaces', baseline.marketplace, '.step-plugin/marketplace.json');
  const pristine = await readFile(cachedManifest);
  const duplicate = JSON.stringify({ ...marketManifest, plugins: [...marketManifest.plugins, marketManifest.plugins[0]] });
  const duplicateText = `Duplicate marketplace package: ${target.id}`;
  await writeFile(cachedManifest, duplicate);
  assert.ok((await catalog()).warnings.includes(duplicateText));
  await plugins().click();
  await page.locator('.pc-messages-trigger[data-level=notice]').waitFor();
  assert.equal(await activePopover().count(), 0, 'A hydrated catalog warning does not auto-open');
  await click(page, 'Plugin messages');
  await activePopover().getByText(duplicateText, { exact: true }).waitFor();
  await click(activePopover(), 'Close plugin messages');
  await writeFile(cachedManifest, pristine);
  const refreshCatalog = async () => {
    await click(page, 'Check plugin updates');
    await page.waitForFunction(() => !document.querySelector('.pc-check-updates')?.disabled);
  };
  await refreshCatalog();
  await click(page, `Configure ${target.name}`);
  await click(page, 'All plugins');

  phase = 'plugin messages';
  await page.getByRole('tab', { name: 'Marketplaces', exact: true }).click();
  assert.equal(await activePopover().count(), 0);
  await click(page, 'Add marketplace');
  const form = page.locator('.pc-source-form');
  const source = form.getByRole('textbox');
  await source.fill(market);
  const focusSentinel = page.getByRole('tab', { name: 'Marketplaces', exact: true });
  await focusSentinel.focus();
  await form.evaluate(el => el.requestSubmit());
  await activePopover().waitFor({ timeout: 10000 });
  const firstIssue = Date.now();
  const error = await activePopover().locator('.cap-error').textContent();
  assert.match(error, /already exists|operation failed/i);
  assert.equal(await focusSentinel.evaluate(el => document.activeElement === el), true, 'Automatic popover does not take focus');
  await delay(2700);
  await form.evaluate(el => el.requestSubmit());
  await page.waitForFunction(() => !document.querySelector('.pc-source-form button.primary')?.disabled);
  await delay(2450);
  assert.ok(Date.now() - firstIssue >= 5000);
  assert.equal(await activePopover().count(), 1, 'The next actual error restarts the timer');
  const latestError = await activePopover().locator('.cap-error').textContent();
  assert.match(latestError, /Diagnostic ID: [a-f0-9]{12}/);
  const elapsed = Date.now();
  await activePopover().waitFor({ state: 'hidden', timeout: 4700 });
  assert.ok(Date.now() - elapsed >= 1400, 'Do not collapse until roughly five seconds after the latest error');
  await page.getByRole('tab', { name: 'Installed', exact: true }).click();
  await page.getByRole('tab', { name: 'Marketplaces', exact: true }).click();
  assert.equal(await activePopover().count(), 0, 'Tab navigation does not reopen the message');
  await click(page, 'Plugin messages');
  assert.equal(await activePopover().locator('.cap-error').textContent(), latestError);
  await form.evaluate(el => el.requestSubmit());
  await delay(5600);
  assert.equal(await activePopover().count(), 1, 'A new issue does not time out a manual opening');
  await page.screenshot({ path: join(output, 'plugin-messages.png'), timeout: 10000 });
  await click(activePopover(), 'Close plugin messages');
  await click(page, 'Back to conversation');
  await plugins().click();
  await page.getByRole('tab', { name: 'Installed', exact: true }).click();
  await click(page, `Configure ${target.name}`);
  await click(page, 'All plugins');
  assert.equal(await activePopover().count(), 0, 'An unchanged activation refresh does not replay the issue');
  check('real marketplace error, no focus steal, newest-error timeout, history and manual ownership, no tab/refresh replay');
  await writeFile(cachedManifest, duplicate);
  await refreshCatalog();
  await activePopover().getByText(duplicateText, { exact: true }).waitFor();
  await page.screenshot({ path: join(output, 'duplicate-package.png'), animations: 'disabled', timeout: 10000 });
  await activePopover().waitFor({ state: 'hidden', timeout: 7000 });
  await refreshCatalog();
  assert.equal(await activePopover().count(), 0, 'An unchanged catalog does not replay the same warning');
  await writeFile(cachedManifest, pristine);
  await refreshCatalog();
  check('actual duplicate-package warning opens only when new; hydration and unchanged snapshots do not replay it');

  phase = 'changed service state';
  const stopped = await ipc('pluginRemovalPreflight', await request(target));
  assert.equal(stopped.frontendRunning, undefined);
  for (const spec of specs) {
    assert.equal((await installed(spec)).package.webui?.port, spec.port, `Managed WebUI projected for ${spec.id}`);
    assert.equal((await service(spec, 'start')).state, 'running');
  }
  const live = await health(control);
  const raced = await ipc('pluginRemovalApply', { token: stopped.token, release: false });
  assert.equal(raced.installation, 'unchanged');
  assert.equal(raced.error, 'capability:webui-in-use');
  assert.equal((await service(target, 'status')).state, 'running');
  check('a newly running service invalidates previously stopped-plugin consent');

  phase = 'cancel and unverified stop';
  await openRemoval(target);
  await settleLayout(dialog());
  await page.screenshot({ path: join(output, 'shutdown-confirmation.png'), timeout: 10000 });
  await click(dialog(), 'Cancel');
  assert.deepEqual(await receipts(), before);
  const targetHealth = await health(target);
  await openRemoval(target);
  await stopFault(targetHealth.pid, true);
  try {
    await click(dialog(), 'Close service and uninstall');
    await dialog().getByText(/WebUI process exit could not be confirmed/).waitFor();
    const failed = await ipc('pluginRemovalOperation', { pluginId: target.id });
    assert.equal(failed.installation, 'unchanged');
    assert.equal(failed.frontendStopped, undefined);
    assert.deepEqual(await receipts(), before);
    assert.deepEqual(await health(target), targetHealth);
  } finally { await stopFault(targetHealth.pid, false); }
  assert.deepEqual(await health(control), live);
  check('cancel is inert; unverifiable target stop never calls the removal writer');

  phase = 'happy path';
  await click(dialog(), 'Check again');
  await click(dialog(), 'Close service and uninstall');
  await dialog().getByText('Plugin uninstalled', { exact: true }).waitFor();
  assert.equal(await installed(target), undefined);
  await assert.rejects(health(target));
  assert.deepEqual(await health(control), live);
  await click(dialog(), 'Close');
  check('one confirmed shutdown and uninstall removes only the target');

  phase = 'verified stop, native deletion failure and retry';
  await writeFile(denyRemoval, 'on');
  await openRemoval(retry);
  await click(dialog(), 'Close service and uninstall');
  await dialog().getByText('The frontend service stopped, but the plugin was not uninstalled.', { exact: true }).waitFor();
  await settleLayout(dialog());
  await page.screenshot({ path: join(output, 'stopped-removal-retry.png'), timeout: 10000 });
  const retryReceipt = (await receipts()).find(item => item.id === retry.id);
  assert.equal(retryReceipt.state, 'removing');
  await assert.rejects(health(retry));
  assert.deepEqual(await health(control), live);
  await writeFile(denyRemoval, '');
  await click(dialog(), 'Retry uninstall');
  await click(dialog(), 'Uninstall plugin');
  await dialog().getByText('Plugin uninstalled', { exact: true }).waitFor();
  assert.equal(await installed(retry), undefined);
  assert.deepEqual((await receipts()).find(item => item.id === control.id), baseline);
  await click(dialog(), 'Close');
  check('native deletion failure preserves revoked receipt and complete package; in-place retry uses normal stopped flow');

  phase = 'real relaunch';
  await close();
  const secondPid = await launch();
  assert.notEqual(firstPid, secondPid);
  await plugins().click();
  await click(page, `Configure ${control.name}`);
  for (const spec of [target, retry]) {
    assert.equal(await installed(spec), undefined);
    assert.ok(!(await receipts()).some(item => item.id === spec.id));
    await assert.rejects(access(join(root, 'plugins', spec.id)), { code: 'ENOENT' });
    await assert.rejects(health(spec));
  }
  assert.deepEqual((await receipts()).find(item => item.id === control.id), baseline);
  assert.equal((await service(control, 'status')).state, 'stopped');
  assert.equal((await service(control, 'start')).state, 'running');
  assert.notEqual((await health(control)).pid, live.pid);
  assert.deepEqual(rendererErrors, []);
  await close();
  check('new Electron PID, same isolated profile: targets stay absent and inactive; control remains usable');
  passed = true;
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(output, 'failure.png'), animations: 'disabled', timeout: 4000 }).catch(() => {});
  }
  throw error;
} finally {
  try { await close(); }
  catch (error) { if (app) retainTestProfile(profile); throw error; }
  finally {
    await writeFile(join(output, 'results.json'), JSON.stringify({ passed, phase, checks, windowEvents, rendererErrors }, null, 2) + '\n');
  }
}
