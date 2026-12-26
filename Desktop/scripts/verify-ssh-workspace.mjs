// From Desktop after pnpm build and staging both native runtimes:
// node scripts/verify-ssh-workspace.mjs <WSL distro> <WSL SSH runtime directory> <WSL ssh2 package directory>
// Optional DESKTOP_VERIFY_ELECTRON points to an Electron binary; DESKTOP_VERIFY_EXE tests a packaged app.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';
import { require as tsRequire } from 'tsx/cjs/api';
import { assertFocusVisible } from './assert-focus-visible.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';

const [distro, hostRuntime, ssh2Path] = process.argv.slice(2);
assert.equal(process.platform, 'win32', 'This fixture covers Windows Electron and a Linux x64 WSL SSH host');
assert.ok(distro && hostRuntime?.startsWith('/') && ssh2Path?.startsWith('/'),
  'Pass the WSL distro, staged Linux SSH runtime and ssh2 package directory');
const desktop = resolve(fileURLToPath(new URL('..', import.meta.url)));
const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
const exe = join(system, 'OpenSSH', 'ssh.exe');
const keygen = join(system, 'OpenSSH', 'ssh-keygen.exe');
const exec = promisify(execFile);
const profile = await mkdtemp(join(tmpdir(), 'dfsc ssh acceptance-'));
const localProject = join(profile, 'same-project');
const packaged = process.env.DESKTOP_VERIFY_EXE;
const sourceRuntime = process.env.DESKTOP_VERIFY_RUNTIME;
assert.ok(!sourceRuntime || isAbsolute(sourceRuntime), 'DESKTOP_VERIFY_RUNTIME must be an absolute path');
const startedAt = new Date().toISOString();
const output = join(desktop, 'test-results', packaged ? 'ssh-workspace-packaged' : 'ssh-workspace',
  `run-${startedAt.replace(/[:.]/g, '-')}`);
const encode = value => `${JSON.stringify(value)}\n`;
const localFile = join(localProject, 'approved.txt');
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
  DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-personal-steppage.mjs') };
delete env.ELECTRON_RUN_AS_NODE;
delete env.SSH_AUTH_SOCK;
delete env.SSH_AGENT_PID;
const wsl = (file, args, options = {}) => exec('wsl.exe', ['-d', distro, '--exec', file, ...args], {
  cwd: desktop, windowsHide: true, timeout: 15000, ...options,
});
const checks = [];
let page;
let app;
let fixture;
let raw;
let stage = 'fixture setup';
let report;
const checked = label => { checks.push(label); console.log(`Passed: ${label}`); };

async function bounded(task, label, ms = 20000) {
  let timeout;
  try {
    return await Promise.race([task, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error(`Timed out: ${label}`)), ms);
    })]);
  } finally { clearTimeout(timeout); }
}

async function until(check, label, ms = 25000) {
  const end = Date.now() + ms;
  do {
    const result = await check();
    if (result) return result;
    await delay(80);
  } while (Date.now() < end);
  throw new Error(`Timed out: ${label}`);
}

function jsonPeer(program, args, options, request) {
  const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...options });
  const waiting = new Map();
  let exited;
  let tail = '';
  let start;
  let failStart;
  const started = new Promise((resolve, reject) => { start = resolve; failStart = reject; });
  // Raw SSH does not send a separate readiness line.
  void started.catch(() => {});
  child.stderr.on('data', data => { tail = (tail + data).slice(-1600); });
  const fail = error => {
    exited = error;
    failStart(error);
    for (const pending of waiting.values()) pending.reject(error);
    waiting.clear();
  };
  child.on('error', fail);
  child.stdin.on('error', () => {});
  const closed = new Promise(resolve => child.once('close', (code, signal) => {
    fail(new Error(`${program} closed (${code ?? signal}): ${tail.trim()}`));
    resolve(code);
  }));
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', line => {
    try {
      const response = JSON.parse(line);
      if (response.ready) { start(response.ready); return; }
      const pending = waiting.get(response.id);
      if (!pending) throw new Error('Unexpected fixture response identifier');
      pending.inspect?.(line);
      waiting.delete(response.id);
      if (response.ok === false) pending.reject(new Error(response.error.code));
      else pending.resolve(Object.hasOwn(response, 'result') ? response.result : response.value);
    } catch (error) { fail(error); child.stdin.end(); }
  });
  const send = (op, value, inspect) => {
    if (exited) return Promise.reject(exited);
    const id = randomUUID();
    const answer = new Promise((resolve, reject) => { waiting.set(id, { resolve, reject, inspect }); });
    child.stdin.write(encode(request(id, op, value)));
    return bounded(answer, op).finally(() => waiting.delete(id));
  };
  const close = () => { child.stdin.end(); return bounded(closed, `${program} to exit`); };
  return { child, started, send, close };
}

function probe(port) {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const finish = result => { socket.destroy(); resolve(result); };
    socket.once('connect', () => finish(true)).once('error', () => finish(false)).setTimeout(1000, () => finish(false));
  });
}

async function capture(name) {
  // A hidden compositor can retain the first frame even after the transition duration.
  await bounded(page.evaluate(async () => {
    await Promise.allSettled(document.documentElement.getAnimations()
      .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
      .map(animation => animation.finished));
    const surfaces = document.querySelectorAll('.settings-backdrop, .settings-dialog, .settings-dialog *, .app-menu, .summary-track, .summary-board, .approval-drawer, .composer-wrap, .messages, .right-inspector-surface, .permission-menu, [role="listbox"], .ssh-conversation .composer *');
    await Promise.allSettled([...surfaces].flatMap(element => element.getAnimations()
      .filter(animation => animation.playState === 'running' && Number.isFinite(animation.effect?.getComputedTiming().endTime))
      .map(animation => animation.finished)));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }), `settled layout ${name}`);
  const image = await bounded(app.evaluate(async ({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    const options = { stayHidden: true, stayAwake: true };
    await contents.capturePage(undefined, options);
    await new Promise(resolve => setTimeout(resolve, 250));
    const image = await contents.capturePage(undefined, options);
    return { size: image.getSize(), empty: image.isEmpty(), png: image.toPNG().toString('base64') };
  }), `hidden screenshot ${name}`);
  assert.ok(!image.empty && image.size.width > 0 && image.size.height > 0 && image.png.length > 0,
    `Hidden screenshot ${name} must contain an image`);
  await writeFile(join(output, name), Buffer.from(image.png, 'base64'));
}

try {
  await mkdir(output, { recursive: true });
  console.log(`SSH acceptance evidence: ${output}`);
  await mkdir(localProject);
  if (sourceRuntime && !packaged) {
    for (const [name, target] of [['runtime', sourceRuntime], ['terminal-runtime', join(desktop, 'terminal-runtime')],
      ['build', join(desktop, 'build')]]) {
      await symlink(target, join(profile, name), 'junction');
    }
  }
  await mkdir(join(profile, 'step-runtime'));
  await writeFile(join(profile, 'step-runtime', 'config.toml'), '[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
  await writeFile(localFile, 'Windows must stay unchanged\n');
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'en', theme: 'light',
    workspace: localProject, workspaces: [localProject] }));
  const keys = [join(profile, 'fixture identity'), join(profile, 'wrong identity')];
  for (const key of keys) {
    await exec(keygen, ['-q', '-t', 'ed25519', '-N', '', '-C', 'dfsc-test-only', '-f', key],
      { windowsHide: true, timeout: 10000 });
  }
  const pub = (await readFile(`${keys[0]}.pub`, 'utf8')).trim().split(/\s+/).slice(0, 2).join(' ');
  const fixturePath = (await wsl('wslpath', ['-a', '-u', join(desktop, 'scripts', 'ssh-workspace-fixture.mjs')])).stdout.trim();
  const digest = process.env.DFSC_SSH_BUNDLES && createHash('sha256').update(await readFile(join(process.env.DFSC_SSH_BUNDLES, 'linux-x64.tgz'))).digest('hex');
  fixture = jsonPeer('wsl.exe', ['-d', distro, '--exec', `${hostRuntime}/node/node`, fixturePath, hostRuntime, ssh2Path, pub, ...(digest ? [digest] : [])],
    { cwd: desktop }, (id, op, value) => ({ id, op, value }));
  const ready = await bounded(fixture.started, 'native isolated SSH fixture startup');
  const stats = () => fixture.send('stats');
  await until(() => probe(ready.sshPort), 'WSL loopback to become reachable from Windows');
  const pin = `known-${randomUUID()}`;
  await writeFile(join(profile, pin), `dfsc-fixture-host ssh-ed25519 ${ready.publicKey}\n`, { flag: 'wx' });
  const connectRaw = (identity = keys[0], username = ready.username) => jsonPeer(exe, [
    '-T', '-F', 'none', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none',
    '-o', 'StrictHostKeyChecking=yes', '-o', 'HostKeyAlias=dfsc-fixture-host', '-o', `UserKnownHostsFile=${pin}`,
    '-o', 'GlobalKnownHostsFile=none', '-o', 'UpdateHostKeys=no', '-o', 'PreferredAuthentications=publickey',
    '-o', 'ConnectTimeout=5', '-i', identity, '-p', String(ready.sshPort), '-l', username, '--', '127.0.0.1',
    'exec "$HOME/.local/share/dfsc-ssh/connect"',
  ], { cwd: profile, env }, (id, op, args) => ({ id, op, args }));
  raw = connectRaw();
  const hello = await raw.send('hello', {});
  assert.deepEqual({ version: hello.version, platform: hello.platform, arch: hello.arch },
    { version: 1, platform: 'linux', arch: 'x64' });
  for (const invalid of [connectRaw(keys[1]), connectRaw(keys[0], 'wrong-user')]) {
    try { await assert.rejects(invalid.send('hello', {}), /Permission denied/); }
    finally { await invalid.close(); }
  }
  assert.ok((await stats()).failedSignIns >= 2);
  checked('System OpenSSH uses a strict pin from a cwd with spaces, executes the fixed connect wrapper, and rejects wrong keys or usernames');

  stage = 'isolated WSL agent signature';
  const { sshClientArgs } = tsRequire('../electron/ssh-client.ts', import.meta.url);
  const agentArgs = sshClientArgs({ hostname: '127.0.0.1', port: ready.agentPort, username: ready.username }, 'agent-pin');
  assert.ok(agentArgs.includes('IdentityFile=none') && !agentArgs.includes('-i'));
  await fixture.send('agent', agentArgs);
  checked('WSL OpenSSH with desktop client options rejects an empty isolated SSH Agent and verifies its temporary key signature');

  stage = 'Electron host enrollment and key rotation';
  const executablePath = packaged || process.env.DESKTOP_VERIFY_ELECTRON;
  const pageErrors = [];
  const checkSidebarUtilities = async () => {
    const utilities = page.locator('.sidebar-remote-utilities');
    assert.equal(await utilities.locator('button.worker-entry').count(), 1);
    assert.equal(await utilities.locator('button:not(.worker-entry)').count(), 2);
  };
  const launch = async () => {
    app = await launchDesktopAcceptance(electron, { ...(executablePath ? { executablePath } : {}),
      cwd: sourceRuntime && !packaged ? profile : desktop, env, timeout: 60000,
      args: [...(packaged ? [] : [desktop]), '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'] });
    page = await app.firstWindow();
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => pageErrors.push(error.message));
    await app.evaluate(({ BrowserWindow, shell }) => {
      const main = BrowserWindow.getAllWindows()[0];
      main.setSize(1340, 900);
      globalThis.sshFixtureBrowserOpens = [];
      shell.openExternal = async url => { globalThis.sshFixtureBrowserOpens.push(url); };
    });
    await page.getByRole('button', { name: 'Add workspace', exact: true }).waitFor();
    await checkSidebarUtilities();
  };
  await launch();
  const select = () => page.evaluate(() => window.desktop.snapshot());
  const workspace = () => page.locator('main[data-environment="ssh"], .ssh-tool-region, #ssh-terminal-panel, .settings-dialog .ssh-settings');
  const closeSettings = async () => {
    await page.locator('.settings-dialog > header > .icon-button').click();
    await page.locator('.settings-dialog').waitFor({ state: 'detached' });
  };
  const newInProject = async project => {
    await project.locator('.workspace-toggle').hover();
    await project.getByRole('button', { name: /^New session in / }).click();
  };
  const chooseSshAction = async action => {
    await menuItem(action).click();
    if (action === 'Disconnect host') {
      const dialog = page.getByRole('dialog', { name: action, exact: true });
      await dialog.getByText(/All projects on this host/).waitFor();
      await dialog.getByRole('button', { name: action, exact: true }).click();
    }
  };
  const footerAction = async action => {
    await page.locator('button.ssh-footer-status').click();
    await chooseSshAction(action);
  };
  const button = name => workspace().getByRole('button', { name, exact: true });
  const menuItem = name => page.getByRole('menuitem', { name, exact: true });
  const addWorkspace = async () => {
    const heading = page.locator('.workspace-tree > .section-label');
    await heading.hover();
    await heading.locator('.icon-button').click();
  };
  const projectAction = async (folder, action, more = false) => {
    if (more) {
      await folder.hover();
      await folder.locator('..').locator('[aria-haspopup="menu"]').click();
    } else await folder.click({ button: 'right' });
    await chooseSshAction(action);
  };
  const selectMenu = name => workspace().getByRole('combobox', { name, exact: true });
  const edit = name => workspace().getByRole('textbox', { name, exact: true });
  const transcript = () => workspace().locator('.ssh-conversation .messages');
  const hasText = (locator, text) => locator.getByText(text, { exact: false }).first().waitFor();
  const review = async (trigger, dialog) => {
    await button(trigger).or(dialog).first().waitFor();
    if (!await dialog.isVisible()) await button(trigger).click();
    await dialog.waitFor();
  };
  const connect = async () => {
    await button('Connect host').click();
    await page.locator('.ssh-settings .ssh-status[data-connected="true"]').waitFor();
    await closeSettings();
  };
  const autoReconnect = () => page.locator('.sidebar .ssh-footer-status[data-connected="true"]').waitFor({ timeout: 20000 });
  const selectedSession = () => page.locator('.ssh-device .session-row.selected').getAttribute('data-ssh-session');
  await addWorkspace();
  await menuItem('Add local project').waitFor();
  await menuItem('Add remote project').click();
  await hasText(page.locator('.settings-dialog .ssh-settings'), 'No saved hosts');
  assert.equal(await selectMenu('SSH host').count(), 0, 'No machine is implicitly trusted');
  assert.equal(await page.locator('main[data-environment="local"]').count(), 1);
  await button('Add SSH host').click();
  stage = 'SSH config import and connection preflight';
  const importConfig = button('Import from SSH config');
  const editor = workspace().locator('.ssh-host-editor');
  await assertFocusVisible(page, edit('Host name'), 'new SSH host', { checkTreatment: true });
  await edit('Host name').fill('Manual');
  await importConfig.click();
  await hasText(editor, 'No direct hosts to import');
  assert.equal(await edit('Host name').inputValue(), 'Manual');
  const config = join(profile, '.ssh', 'config');
  await mkdir(join(profile, '.ssh'), { recursive: true });
  const entries = `Host remote-agent\n  HostName 127.0.0.1\nHost remote-key\n  HostName 127.0.0.1\n  IdentityFile "${keys[0]}"\nHost *\n  User ${ready.username}\n  Port ${ready.sshPort}\n`;
  await writeFile(config, entries, { flag: 'wx' });
  const candidate = name => page.getByRole('menuitem', { name: new RegExp(`^${name} `) });
  await importConfig.click();
  await candidate('remote-agent').click();
  assert.equal(await selectMenu('Authentication').inputValue(), 'agent');
  assert.equal(await edit('SSH identity file').count(), 0);
  await importConfig.click();
  await candidate('remote-key').waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('.app-menu:popover-open')].some(menu => getComputedStyle(menu).opacity === '1'));
  await capture('ssh-import.png');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await edit('SSH identity file').waitFor();
  assert.equal(await candidate('remote-key').count(), 0);
  assert.equal(await edit('Host name').inputValue(), 'remote-key');
  assert.equal(await edit('SSH host address').inputValue(), '127.0.0.1');
  assert.equal(await edit('SSH username').inputValue(), ready.username);
  assert.equal(await workspace().getByRole('spinbutton', { name: 'SSH port', exact: true }).inputValue(), String(ready.sshPort));
  assert.equal(await edit('SSH identity file').inputValue(), keys[0]);
  await editor.getByText('Connection requirements', { exact: true }).click();
  await hasText(editor, 'Password login is not supported.');
  await assertFocusVisible(page, selectMenu('Authentication'), 'SSH authentication', { checkTreatment: true });
  await edit('Host name').fill('Isolated SSH host');
  await edit('SSH identity file').fill(keys[1]);
  await button('Inspect host key').click();
  await edit('Trusted host fingerprint').fill(ready.fingerprint);
  await button('Test connection').click();
  await hasText(editor.getByRole('alert'), 'SSH authentication failed');
  await edit('SSH identity file').fill(keys[0]);
  assert.equal(await editor.getByRole('alert').count(), 0);
  assert.equal(await button('Test connection').count(), 0);
  await button('Inspect host key').click();
  await hasText(workspace(), ready.fingerprint);
  await edit('Trusted host fingerprint').fill(ready.rotatedFingerprint);
  assert.equal(await button('Save host').isDisabled(), true, 'Scanned data alone is not trust');
  assert.equal(await button('Test connection').isDisabled(), true);
  await edit('Trusted host fingerprint').fill(ready.fingerprint);
  const initialAuth = (await stats()).signedIn;
  await fixture.send('rotate', true);
  await button('Test connection').click();
  await hasText(editor.getByRole('alert'), 'The host key does not match');
  assert.equal((await stats()).signedIn, initialAuth);
  await fixture.send('rotate', false);
  for (const banner of ['short', 'long']) {
    await fixture.send('noisy-probe', banner);
    await button('Test connection').click();
    await button('Test connection').waitFor();
    await hasText(editor.getByRole('alert'), 'Unexpected host check output');
    assert.equal(await editor.getByRole('status').count(), 0);
    assert.equal((await stats()).signedIn, initialAuth + (banner === 'short' ? 1 : 2));
  }
  await fixture.send('noisy-probe', false);
  await button('Test connection').click();
  await hasText(editor.getByRole('status'), 'SSH test passed');
  assert.equal((await stats()).signedIn, initialAuth + 3);
  assert.equal(await readFile(config, 'utf8'), entries);
  assert.deepEqual(await readdir(join(profile, 'ssh-workspace')), [], 'No saved hosts or temporary pins after testing');
  await edit('SSH username').fill('edited');
  assert.equal(await editor.getByRole('status').count(), 0);
  assert.equal(await button('Save host').count(), 0);
  await edit('SSH username').fill(ready.username);
  await button('Inspect host key').click();
  await edit('Trusted host fingerprint').fill(ready.fingerprint);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(680, 600));
  await page.evaluate(() => window.desktop.preferences({ theme: 'dark', language: 'zh' }));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await assertFocusVisible(page, edit('独立核验的主机指纹'), 'compact dark SSH fingerprint', { checkTreatment: true });
  await assertFocusVisible(page, edit('主机名称'), 'compact dark SSH host', { checkTreatment: true });
  await capture('ssh-host-compact-zh.png');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1340, 900));
  await button('测试连接').click();
  await hasText(editor.getByRole('status'), 'SSH 测试通过');
  await capture('ssh-host-tested-zh.png');
  await page.evaluate(() => window.desktop.preferences({ theme: 'light', language: 'en' }));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  checked('SSH config import, manual edits, key verification and a read-only connection test stay separate from saving or starting a host');
  await button('Save host').click();
  await button('Connect host').waitFor();
  const stored = JSON.parse(await readFile(join(profile, 'ssh-workspace', 'hosts.json'), 'utf8'));
  assert.equal(stored.hosts.length, 1);
  assert.equal(stored.hosts[0].fingerprint, ready.fingerprint);
  await fixture.send('rotate', true);
  const authBefore = (await stats()).signedIn;
  await button('Connect host').click();
  await hasText(workspace().getByRole('alert'), 'The host key does not match the saved fingerprint.');
  assert.equal((await stats()).signedIn, authBefore, 'Key mismatch is rejected before client authentication');
  assert.deepEqual(JSON.parse(await readFile(join(profile, 'ssh-workspace', 'hosts.json'), 'utf8')), stored);
  await fixture.send('rotate', false);
  if (digest) {
    stage = 'managed host provisioning over pinned OpenSSH';
    await button('Add SSH host').click();
    await edit('Host name').fill('Managed host');
    await edit('SSH host address').fill('127.0.0.1');
    await edit('SSH username').fill(ready.username);
    await workspace().getByRole('spinbutton', { name: 'SSH port', exact: true }).fill(String(ready.managedPort));
    await edit('SSH identity file').fill(keys[0]);
    await button('Inspect host key').click();
    await edit('Trusted host fingerprint').fill(ready.fingerprint);
    await button('Save host').click();
    await button('Check host installation').click();
    await edit('First project absolute path').fill(ready.managedProject);
    await button('Install and start').click();
    await button('Add remote project').waitFor({ timeout: 120000 });
    await fixture.send('stop-managed');
    const settings = page.locator('.ssh-settings');
    const restart = settings.getByRole('button', { name: 'Start and connect', exact: true });
    await restart.waitFor();
    assert.equal(await fixture.send('managed-running'), false, 'Automatic reconnect must not wake a stopped shared host');
    await restart.click();
    await settings.locator('.ssh-status[data-connected=true]').waitFor();
    assert.equal(await fixture.send('managed-running'), true);
    checked('A stopped shared host stays stopped until Start and connect is explicitly requested');
    await button('Model services').click();
    const services = page.getByRole('dialog', { name: 'Remote model services' });
    await services.getByRole('button', { name: 'Sign in to StepFun' }).waitFor();
    await capture('model-services.png');
    await button('Configure API').click();
    const endpoint = services.getByLabel('Base URL');
    const password = services.getByLabel('API Key');
    await endpoint.click();
    await assertFocusVisible(page, endpoint, 'remote endpoint', { checkTreatment: true });
    await endpoint.fill('http://127.0.0.1:9/v1');
    await services.locator('input[name="models"]').fill('alpha, beta');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(840, 610));
    await page.evaluate(() => window.desktop.preferences({ theme: 'dark' }));
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await password.focus();
    await assertFocusVisible(page, password, 'remote key in compact dark mode', { checkTreatment: true });
    await capture('model-api.png');
    await password.fill(`fixture-${randomUUID()}`);
    await button('Save on host').click();
    await hasText(services, 'dfsc-ssh-api / alpha');
    await services.getByRole('button', { name: 'Close', exact: true }).click();
    await page.evaluate(() => window.desktop.preferences({ theme: 'light' }));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1340, 900));
    checked('Managed model settings save only to the remote profile; API form focus fits in light and compact dark layouts');
    await button('Add remote project').click();
    await button('additional').click();
    await button('Register folder').click();
    const managedId = await selectMenu('SSH host').inputValue();
    const managedProjects = page.locator(`[data-ssh-device="${managedId}"] [data-ssh-project]`);
    await until(async () => await managedProjects.count() === 2, 'hot project registration');
    await hasText(page.locator('.ssh-setup'), 'additional');
    await capture('managed.png');
    await page.evaluate(() => window.desktop.preferences({ language: 'zh', theme: 'dark' }));
    await button('模型服务').waitFor();
    await page.mouse.move(290, 240);
    await page.waitForFunction(() => {
      const selected = document.querySelector('.settings-layout nav [aria-current="page"]');
      const rect = selected.getBoundingClientRect();
      const nav = selected.parentElement.getBoundingClientRect();
      return document.documentElement.dataset.theme === 'dark' && rect.top >= nav.top && rect.bottom <= nav.bottom + 1;
    });
    await capture('ssh-settings-zh.png');
    await page.evaluate(() => window.desktop.preferences({ language: 'en', theme: 'light' }));
    await button('Model services').waitFor();
    await closeSettings();
    assert.equal(await page.locator('main[data-environment="local"]').count(), 1);
    const additional = managedProjects.filter({ hasText: 'additional' });
    await projectAction(additional.locator('.workspace-toggle'), 'Add remote project');
    await edit('Remote directory').waitFor();
    await closeSettings();
    await newInProject(additional);
    const picker = workspace().locator('.ssh-conversation .model-effort-trigger');
    await hasText(picker, 'alpha');
    await picker.click();
    await button('Select model').click();
    await workspace().locator('.ssh-conversation .model-picker-select').filter({ hasText: 'beta' }).click();
    await hasText(picker, 'beta');
    await footerAction('Manage device');
    await button('Model services').click();
    await hasText(services, 'Sessions are loaded');
    assert(await button('Configure API').isDisabled());
    await services.getByRole('button', { name: 'Close', exact: true }).click();
    checked('Native Step Code opened the configured model and switched to a second remote model without sending a prompt');
    await button('Stop host').click();
    await button('Confirm stop idle host for all clients').click();
    await until(async () => !await fixture.send('managed-running'), 'managed host explicitly stopped');
    await selectMenu('SSH host').selectOption(stored.hosts[0].id);
    checked('Verified platform bundle installs over pinned SSH, registers an additional folder and stops explicitly');
  }
  stage = 'remote conversation';
  await connect();
  const projects = await raw.send('project.list', { epoch: hello.epoch });
  assert.equal(projects.length, 2);
  assert.equal(projects[0].cwd, ready.workspace);
  const scope = { epoch: hello.epoch, projectId: projects[0].id };
  const firstProject = () => page.locator(`[data-ssh-device="${stored.hosts[0].id}"] [data-ssh-project="${projects[0].id}"]`);
  await newInProject(firstProject());
  const input = () => edit('Message');
  await until(() => input().isEnabled().catch(() => false), 'new native Step Code session to accept input');
  const sessionId = await selectedSession();
  const session = { ...scope, sessionId };
  const state = () => raw.send('session.state', session);
  const task = (op, turnId, args = {}) => raw.send(op, { ...session, actionId: randomUUID(), turnId, ...args });
  const catalog = (await state()).controls.commands;
  for (const name of ['mcp', 'init', 'brief', 'skill:code-check', 'todos'])
    assert.ok(catalog.some(c => c.name === name), `Missing ${name}: ${catalog.map(c => c.name).join(', ')}`);
  assert.doesNotMatch(JSON.stringify(catalog), /sourceInfo|DFSC-SKILL|DFSC-TEMPLATE|\/var\/tmp/);
  for (const message of ['/permissions full-access', '/_desktop_goal_input {}', '/clear', '/missing', '/mcp'])
    await assert.rejects(task('session.submit', null, { message }), /invalid/);
  const summary = await raw.send('session.summary', session);
  assert.ok(summary.mcp.some(s => s.name === 'reference-library' && s.status === 'disabled'));
  assert.doesNotMatch(JSON.stringify(summary), /disabled-fixture|endpoint|\/var\/tmp/);
  await assert.rejects(raw.send('session.summary', { ...session, projectId: projects[1].id }), /unknown-session/);
  checked('Native SSH catalog and read-only MCP are scoped to this session; administrative slash text is rejected');
  const idle = () => until(async () => {
    const value = await state();
    return value.mounted && value.status === 'idle' && value;
  }, 'native session to settle');
  const send = async prompt => { await input().fill(prompt); await button('Send message').click(); };
  const rail = () => page.getByRole('navigation', { name: 'Right tools' });
  const tool = name => rail().getByRole('button', { name, exact: true });
  assert.equal(await rail().count(), 1);
  assert.equal(await workspace().locator('.ssh-tool-buttons, .ssh-header, .ssh-navigation, .ssh-host-editor, .ssh-setup').count(), 0);
  assert.equal(await workspace().locator('.composer-context-bar .ssh-target').count(), 0);
  await hasText(page.locator('.sidebar .ssh-footer-status'), 'Isolated SSH host');
  assert.equal(await workspace().locator('.conversation-shell .conversation:visible').count(), 1);
  assert.equal(await page.locator('main[data-environment="ssh"] .conversation-environment[hidden][inert] #conversation-scroll').count(), 1);
  assert.equal(await workspace().locator('.composer-action-button:visible').count(), 1);
  assert.equal(await rail().locator('[aria-controls="plugin-sidebar-panel"]').count(), 0);
  assert.equal(await rail().locator('[aria-controls="browser-panel"]').count(), 1);
  assert.deepEqual((await state()).controls, { permissions: true, commands: catalog, modes: { plan: true, goal: true, ultracode: true, review: true } });
  const deviceRow = () => page.locator(`[data-ssh-device="${stored.hosts[0].id}"]`);
  const folder = () => deviceRow().locator(`[data-ssh-project="${projects[0].id}"] .workspace-toggle`);
  assert.equal(await deviceRow().locator(':scope > .workspace-heading').count(), 0);
  assert.equal(await page.locator('[data-session-workspace] .ssh-folder-icon').count(), 0);
  assert.equal(await page.locator('[data-session-workspace] .workspace-heading.current').count(), 0);
  await folder().locator('.lucide-folder-open').waitFor();
  await folder().locator('.lucide-globe').waitFor();
  assert.equal(await folder().locator(':scope > span:last-child').evaluate(el => el.scrollWidth <= el.clientWidth), true,
    'The project name gets priority over a long host label');
  await folder().hover();
  const projectHint = page.getByRole('tooltip').filter({ hasText: ready.workspace });
  await projectHint.waitFor();
  assert.match(await projectHint.textContent(), /Isolated SSH host · 1 session\nConnected/);
  await capture('remote-project.png');
  const hintBox = await projectHint.boundingBox();
  const sidebarBox = await page.locator('.sidebar').boundingBox();
  assert.ok(hintBox.x >= sidebarBox.x + sidebarBox.width, 'Project details leave the sidebar reachable');
  await folder().click();
  await folder().locator('.lucide-folder').waitFor();
  await folder().locator('.lucide-globe').waitFor();
  await folder().click();
  await checkSidebarUtilities();
  assert.equal(await deviceRow().locator('button.ssh-project-host').count(), 0);
  await projectAction(folder(), 'Edit connection...');
  const editDialog = page.getByRole('dialog', { name: 'Edit connection', exact: true });
  await hasText(editDialog, 'Isolated SSH host');
  await page.keyboard.press('Control+o');
  await editDialog.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await page.locator('.ssh-settings').count(), 0);
  assert.equal(await deviceRow().first().getAttribute('data-connection'), 'online');
  assert.equal(await selectedSession(), sessionId);
  await app.evaluate(({ dialog }) => {
    globalThis.sshFolderPicker = 0;
    dialog.showOpenDialog = async () => { globalThis.sshFolderPicker++; return { canceled: true, filePaths: [] }; };
  });
  await addWorkspace();
  await menuItem('Add local project').click();
  await until(() => app.evaluate(() => globalThis.sshFolderPicker === 1), 'local folder picker');
  await until(() => page.locator('.workspace-tree > .section-label .icon-button').isEnabled(), 'cancelled picker');
  assert.equal(await selectedSession(), sessionId);
  await projectAction(folder(), 'Manage device');
  assert.equal(await selectMenu('SSH host').inputValue(), stored.hosts[0].id);
  await closeSettings();
  assert.equal(await selectedSession(), sessionId);
  await projectAction(deviceRow().locator(`[data-ssh-project="${projects[1].id}"] .workspace-toggle`), 'Manage device', true);
  assert.equal(await selectMenu('SSH host').inputValue(), stored.hosts[0].id);
  assert.equal(await page.locator('.settings-dialog nav button[aria-current=page]').textContent(), 'SSH connections');
  await closeSettings();
  assert.equal(await selectedSession(), sessionId);
  await until(() => input().isEnabled(), 'original project remains selected');
  stage = 'native SSH permissions';
  const permissions = async () => {
    await button('Access permissions').click();
    await workspace().locator('.permission-menu').waitFor();
  };
  const switchTier = async preset => {
    await permissions();
    await workspace().locator(`.permission-option-${preset}`).click();
    if (preset === 'full-access') await page.getByRole('button', { name: 'Enable for this session', exact: true }).click();
    await until(async () => (await state()).permission === preset && await input().isEnabled(), `confirmed ${preset}`, 10000);
  };
  await permissions();
  await workspace().locator('.permission-option-full-access').click();
  await page.locator('.ssh-risk').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.ssh-risk').waitFor({ state: 'hidden' });
  assert.equal((await state()).permission, 'ask');
  await switchTier('approve-for-me');
  await switchTier('full-access');
  await assert.rejects(task('session.submit', null, { message: 'stale permission' }), /permission/);
  await switchTier('ask');
  for (const mode of ['goal', 'ultracode', 'review']) {
    for (const enabled of [true, false]) {
      await task('session.configure', null, { expected: 'ask', setting: { type: 'launch', mode, enabled } });
      assert.equal(!!(await state()).launch[`${mode}Armed`], enabled);
    }
  }
  checked('Goal, Ultracode and self-review can each be armed and cancelled on the native host');
  checked('Three session-only native permission tiers, cancellation and stale permission rejection');
  checked('Remote projects share local folder rows, keep a globe when collapsed, and expose host details and device management');
  const projectPicker = () => page.locator('#ssh-project-picker');
  const remoteProject = () => workspace().locator('[aria-controls="ssh-project-picker"]');
  await remoteProject().click();
  await projectPicker().waitFor();
  assert.deepEqual(await projectPicker().locator('.new-session-project-list button').evaluateAll(rows => rows.map(row => row.title)),
    projects.map(project => project.cwd));
  assert.equal(await projectPicker().getByText('Independent session').count(), 0);
  await page.keyboard.press('Escape');
  await projectPicker().waitFor({ state: 'hidden' });
  await tool('Configure right rail').click();
  const showFile = page.getByRole('checkbox', { name: 'Show File preview', exact: true });
  await showFile.uncheck();
  await tool('File preview').waitFor({ state: 'hidden' });
  await showFile.check();
  await tool('File preview').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Restore defaults' }).count(), 0);
  await page.getByRole('button', { name: 'Close right rail configuration' }).click();
  assert.equal((await state()).turnId, null);
  await assert.rejects(raw.send('session.state', { ...session, epoch: randomUUID() }), /stale-host/);
  await assert.rejects(raw.send('session.state', { ...session, projectId: projects[1].id }), /unknown-session/);
  checked('Electron enrolls the verified host, rejects replacement keys and opens the registered Linux project; wrong epoch and project scope are rejected');

  stage = 'delivery ambiguity and approval';
  await fixture.send('drop-next-submit');
  await send('DFSC-APPROVAL');
  await hasText(workspace(), 'Connection lost. History is read-only');
  assert.equal(await input().isDisabled(), true);
  const dropped = (await stats()).droppedAck;
  assert.ok(dropped && dropped.sessionId === sessionId);
  await autoReconnect();
  await hasText(transcript(), 'Remote stream first.');
  await button('Stop task').waitFor();
  await until(() => button('Stop task').isEnabled(), 'lost reply to be reconciled without resending');
  assert.equal(await selectedSession(), sessionId);
  const resumed = await state();
  assert.equal(resumed.status, 'running');
  assert.equal(resumed.performance.finished, false);
  assert.ok(resumed.performance.elapsedMs > 0);
  await page.locator('.ssh-conversation .working-elapsed').waitFor();
  assert.equal((await stats()).submitActions[dropped.actionId], 1, 'Renderer must not replay a lost acknowledgment');
  const duplicate = await raw.send('session.submit', dropped);
  assert.equal(duplicate.turnId, resumed.turnId, 'Retrying exactly the same action returns the original turn');
  await assert.rejects(raw.send('session.submit', { ...dropped, message: 'different' }), /action-conflict/);
  await fixture.send('deliver-approval');
  await button('Review approval').waitFor();
  const waiting = await state();
  const approval = waiting.approvals[0];
  assert.equal(approval.turnId, resumed.turnId);
  assert.deepEqual(await fixture.send('files'), ['remote baseline\n', null]);
  await projectAction(folder(), 'Disconnect host');
  await button('Reconnect host').waitFor();
  await projectAction(folder(), 'Edit connection...');
  assert.equal(await edit('Host name').inputValue(), 'Isolated SSH host');
  await button('Close host editor').click();
  await closeSettings();
  await projectAction(folder(), 'Reconnect host');
  await autoReconnect();
  assert.deepEqual((await state()).approvals.map(row => [row.turnId, row.request.id]), [[approval.turnId, approval.request.id]]);
  await closeDesktopFixtureAndWait(app);
  app = undefined;
  await launch();
  const localAfterRestart = await select();
  assert.equal(localAfterRestart.preferences.workspace, localProject);
  await page.locator('.sidebar-settings').click();
  const sshTab = page.getByRole('button', { name: 'SSH connections', exact: true });
  await sshTab.click();
  assert.deepEqual(await sshTab.evaluate(tab => [
    tab.previousElementSibling?.getAttribute('aria-label'), tab.nextElementSibling?.getAttribute('aria-label'),
    tab.nextElementSibling?.nextElementSibling?.getAttribute('aria-label'),
  ]), ['Built-in browser', 'Integrations', 'Plugins']);
  await sshTab.locator('.ssh-folder-icon .lucide-globe').waitFor();
  await until(async () => await selectMenu('SSH host').inputValue() === stored.hosts[0].id,
    'the saved host selection to load after reopen');
  assert.equal(await selectMenu('SSH host').inputValue(), stored.hosts[0].id, 'Reopen uses the same trusted host');
  await connect();
  await deviceRow().locator(`[data-ssh-session="${sessionId}"] > button:first-child`).click();
  await button('Review approval').waitFor();
  assert.equal(await selectedSession(), sessionId);
  assert.deepEqual((await state()).approvals.map(row => [row.turnId, row.request.id]), [[approval.turnId, approval.request.id]]);
  assert.deepEqual(await fixture.send('files'), ['remote baseline\n', null], 'Application exit and reopen must not approve the action');
  assert.equal((await stats()).model.APPROVAL, 1, 'Application exit and reopen must not replay the prompt');
  await button('Review approval').click();
  const approvalDialog = workspace().getByRole('dialog');
  await approvalDialog.waitFor();
  await capture('approval.png');
  await approvalDialog.getByRole('button', { name: /^(Approve this call|Confirm)$/ }).click();
  await hasText(transcript(), 'Remote approval completed.');
  await idle();
  assert.deepEqual(await fixture.send('files'), ['remote approved content\n', null]);
  assert.equal((await stats()).model.APPROVAL, 2, 'Exactly one prompt and one post-tool completion');
  checked('Lost acknowledgment preserves the original live turn, action retries are idempotent, and approval survives reconnect and client restart');

  stage = 'credential rejection through OpenSSH and Electron';
  await tool('File preview').click();
  const inspector = () => page.locator('.ssh-tool-region');
  const settings = inspector().getByRole('button', { name: 'settings.json', exact: true });
  await settings.waitFor();
  assert.equal(typeof ready.previewSentinel, 'string');
  await assert.rejects(raw.send('file.read', { ...scope, path: 'settings.json' }, line => {
    assert.equal(line.includes(ready.previewSentinel), false, 'The raw SSH reply contains fixture credential data');
  }), { message: 'host-failed' });
  const issue = workspace().getByRole('alert');
  await issue.waitFor({ state: 'hidden' });
  await settings.click();
  await issue.waitFor();
  assert.equal(await workspace().getByText(ready.previewSentinel, { exact: false }).count(), 0);
  await button('Dismiss error').click();
  checked('The native host rejects an ordinary config file with a mock credential before it reaches OpenSSH or the Electron preview');

  stage = 'file, Git diff and PTY';
  await inspector().getByRole('button', { name: 'approved.txt', exact: true }).click();
  await hasText(inspector(), 'remote approved content');
  await button('Expand view').click();
  await page.locator('#ssh-file-panel.is-expanded').waitFor();
  assert.equal(await input().evaluate(element => !!element.closest('[inert]')), true);
  await page.keyboard.press('Escape');
  await page.locator('#ssh-file-panel:not(.is-expanded)').waitFor();
  await hasText(inspector(), 'remote approved content');
  await capture('file-preview.png');
  stage = 'remote preview tab ownership and reading state';
  const size = (width, height) => app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height]);
  const tabs = () => page.locator('#ssh-file-panel').getByRole('tab');
  const openRemote = async name => {
    await button('Open remote file').click();
    await inspector().getByRole('button', { name, exact: true }).click();
  };
  await openRemote('README.md');
  await hasText(inspector(), 'Workspace');
  await button('Wrap lines').click();
  await button('Increase text size').click();
  await openRemote('docs');
  await inspector().getByRole('button', { name: 'README.md', exact: true }).click();
  await hasText(inspector(), 'Remote project notes');
  assert.equal(await tabs().count(), 3);
  assert.equal(await tabs().last().locator('small').textContent(), 'docs');
  await openRemote('README.md');
  await hasText(inspector(), 'Remote project notes');
  assert.equal(await tabs().count(), 3);
  await tabs().last().press('ArrowLeft');
  await hasText(inspector(), 'Workspace');
  assert.equal(await button('Wrap lines').getAttribute('aria-pressed'), 'true');
  await tool('Changes').click();
  await tool('File preview').click();
  await hasText(inspector(), 'Workspace');
  assert.equal(await tabs().count(), 3);
  assert.equal(await button('Wrap lines').getAttribute('aria-pressed'), 'true');
  await button('110%, reset to 100%').waitFor();
  await size(1680, 970);
  await page.waitForFunction(() => innerWidth > 1600);
  await page.mouse.move(290, 240);
  await page.getByRole('tooltip').waitFor({ state: 'hidden' });
  await capture('ssh-file-tabs.png');
  await tabs().nth(1).press('Delete');
  await hasText(inspector(), 'Remote project notes');
  await tabs().last().press('Delete');
  await hasText(inspector(), 'remote approved content');
  assert.equal(await tabs().count(), 0);
  checked('Remote preview deduplicates paths, distinguishes same-name tabs and retains tab reading state across tools');
  await size(900, 700);
  await page.waitForFunction(() => innerWidth <= 900 && innerHeight <= 700);
  const compact = await page.locator('#ssh-file-panel').evaluate(panel => {
    const rail = document.querySelector('.right-tool-rail').getBoundingClientRect();
    const body = document.querySelector('main[data-environment="ssh"]').getBoundingClientRect();
    const rect = panel.getBoundingClientRect();
    return !!panel.closest('.file-preview-track.is-overlay') && rect.width > 0 && rect.height > 0 &&
      rect.x >= 0 && rect.right <= rail.left + 1 && rect.y >= body.y - 1 && rect.bottom <= innerHeight + 1;
  });
  assert.equal(compact, true, 'Compact inspector stays inside the desktop and leaves the rail reachable');
  await capture('file-preview-compact.png');
  await tool('File preview').click();
  await page.keyboard.press('Control+o');
  const hostSelect = selectMenu('SSH host');
  await assertFocusVisible(page, hostSelect, 'compact SSH host selector', { checkTreatment: true });
  await page.evaluate(() => window.desktop.preferences({ theme: 'dark' }));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await assertFocusVisible(page, hostSelect, 'dark compact SSH host selector', { checkTreatment: true });
  await capture('remote-dark-compact.png');
  await page.evaluate(() => window.desktop.preferences({ theme: 'light' }));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  const selection = await hostSelect.evaluate(element => {
    const indicator = element.parentElement.querySelector('svg[aria-hidden="true"]');
    const arrow = indicator?.getBoundingClientRect();
    const control = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      host: element.selectedOptions[0]?.textContent,
      arrowFits: Boolean(arrow?.width && arrow.height && arrow.left >= control.left && arrow.right <= control.right
        && arrow.top >= control.top && arrow.bottom <= control.bottom && parseFloat(style.paddingRight) >= control.right - arrow.left),
      oneLine: style.whiteSpace === 'nowrap' && style.textOverflow === 'ellipsis',
    };
  });
  assert.equal(selection.host, 'Isolated SSH host');
  assert.equal(selection.arrowFits && selection.oneLine, true, 'Host name must leave room for the chooser indicator');
  await closeSettings();
  await size(1340, 900);
  await page.waitForFunction(() => innerWidth > 900);
  await tool('Changes').click();
  await button('Preview changes approved.txt').click();
  await hasText(inspector().locator('[aria-label="Changes"]'), 'remote approved content');
  const diff = await raw.send('git.diff', scope);
  assert.match(JSON.stringify(diff), /approved\.txt/);
  await assert.rejects(raw.send('file.read', { ...scope, path: '../private-marker.txt' }), /host-failed/);
  await page.keyboard.press('Control+j');
  await page.locator('#ssh-terminal-panel').waitFor();
  assert.equal(await page.locator('#terminal-panel:visible').count(), 0);
  assert.equal(await page.locator('#worker-terminal-panel:visible, #collaboration-workspace:visible').count(), 0);
  assert.equal(await page.locator('main[data-environment="ssh"] > .conversation-environment:not([hidden])').count(), 1);
  await button('New terminal').click();
  const terminal = edit('Remote shell');
  await terminal.focus();
  await page.keyboard.type('printf "\\nDFSC-PTY:%s\\n" "$PWD"', { delay: 30 });
  await page.keyboard.press('Enter');
  const snapshots = () => raw.send('terminal.list', scope);
  const typed = await until(async () => (await snapshots()).find(value =>
    value.chunks.map(chunk => chunk.data).join('').includes(`DFSC-PTY:${ready.workspace}`)), 'real Linux PTY output');
  await capture('terminal.png');
  const local = await select();
  assert.equal(local.runtimeId, localAfterRestart.runtimeId);
  assert.equal(local.preferences.workspace, localAfterRestart.preferences.workspace);
  assert.equal(await readFile(localFile, 'utf8'), 'Windows must stay unchanged\n');
  checked('Remote file preview, compact layout, Git diff and native Linux PTY use the selected host directory without changing the same-name Windows folder');

  stage = 'terminal input loss';
  assert.ok(Number.isSafeInteger(typed.inputSeq) && typed.inputSeq > 0);
  await assert.rejects(raw.send('terminal.write', { ...scope, terminalId: typed.id, seq: typed.inputSeq, data: 'duplicate' }), /stale-input/);
  await assert.rejects(raw.send('terminal.write', { ...scope, projectId: projects[1].id,
    terminalId: typed.id, seq: typed.inputSeq + 1, data: 'wrong-project' }), /unknown-terminal/);
  await fixture.send('hold-next-terminal-ack');
  const writesBeforeDrop = (await stats()).terminalWrites;
  await terminal.focus();
  await page.keyboard.type('Zdiscard');
  assert.deepEqual(await until(async () => (await stats()).heldTerminalAck, 'withheld keyboard input acknowledgment'),
    { seq: typed.inputSeq + 1, length: 1 });
  assert.equal((await stats()).terminalWrites, writesBeforeDrop + 1, 'Only one input may be in flight');
  await fixture.send('drop-terminal-ack');
  await hasText(workspace(), 'Connection lost. History is read-only');
  await autoReconnect();
  await tool('Terminal').click();
  await terminal.focus();
  const reattached = (await snapshots()).find(value => value.id === typed.id);
  assert.equal(reattached?.inputSeq, typed.inputSeq + 1, 'Queued keys must not be replayed after reconnect');
  assert.equal((await stats()).terminalWrites, writesBeforeDrop + 1, 'Do not resend even an already-dispatched input');
  await page.keyboard.press('Control+u');
  await page.keyboard.type('printf "\\nDFSC-PTY-REOPEN\\n"', { delay: 30 });
  await page.keyboard.press('Enter');
  await until(async () => (await snapshots()).some(value =>
    value.id === typed.id && value.chunks.map(chunk => chunk.data).join('').includes('\r\nDFSC-PTY-REOPEN\r\n')),
  'reattached PTY to accept explicitly re-entered input');
  await button(`End ${typed.title}`).click();
  await until(async () => !(await snapshots()).some(value => value.id === typed.id), 'explicit close to remove the remote PTY');
  await tool('Terminal').click();
  checked('PTY input rejects stale and cross-project writes; a lost acknowledgment does not replay queued keys, and the same terminal can be used and closed after reconnect');

  stage = 'Plan review';
  await button('Access permissions').click();
  assert.equal(await workspace().locator('.permission-option-full-access').isDisabled(), false);
  await workspace().getByRole('menuitemcheckbox', { name: 'Plan', exact: true }).click();
  await until(async () => await workspace().locator('.launch-status-composer').isEnabled() && (await state()).launch.plan, 'native Plan control');
  await send('DFSC-PLAN');
  const allowOnce = { name: 'Approve this call', exact: true };
  const planWrite = workspace().getByRole('dialog').filter({ has: page.getByRole('button', allowOnce) });
  await review('Review approval', planWrite);
  await hasText(planWrite, 'Remote proposal');
  assert.equal((await fixture.send('files'))[1], null, 'Plan blocks writes outside the allowlisted proposal');
  await planWrite.getByRole('button', allowOnce).click();
  const planExit = workspace().getByRole('dialog').filter({
    has: page.getByRole('heading', { name: 'Call tool exit_plan_mode', exact: true }),
  });
  await review('Review approval', planExit);
  await planExit.getByRole('button', allowOnce).click();
  const plan = workspace().getByRole('dialog', { name: 'Review plan', exact: true });
  await review('Review plan', plan);
  await hasText(plan, 'Remote proposal');
  const planWait = await state();
  assert.equal(planWait.status, 'waiting');
  assert.equal(planWait.launch.plan, true);
  await assert.rejects(task('session.approve', resumed.turnId, { requestId: approval.request.id, answer: { confirmed: true } }), /stale-turn/);
  await assert.rejects(task('session.stop', resumed.turnId), /stale-turn/);
  assert.deepEqual((await state()).approvals.map(item => item.request.id), planWait.approvals.map(item => item.request.id));
  assert.equal((await fixture.send('files'))[1], null);
  await capture('plan.png');
  await plan.getByRole('button', { name: 'Approve and execute', exact: true }).click();
  await hasText(transcript(), 'Remote plan approved.');
  assert.equal((await idle()).launch.plan, false);
  assert.equal((await fixture.send('files'))[1], null);
  checked('Native Plan blocks implementation writes before approval, renders the proposal, and rejects stale-turn approval and stop');

  stage = 'stop and post-stop session';
  await send('DFSC-STOP');
  await hasText(transcript(), 'Remote slow stream.');
  await input().fill('DFSC-QUEUED');
  await button('Queue message').click();
  await until(async () => (await state()).queue.length === 1 && await input().isEnabled(), 'queue admission');
  await workspace().locator('.queue-trigger').click();
  await page.getByText('DFSC-QUEUED', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: 'Withdraw queued message' }).click();
  await until(async () => !(await state()).queue.length && await input().isEnabled(), 'remove queue item');
  await button('Stop task').click();
  await until(async () => (await state()).status === 'interrupted', 'confirmed native stop');
  await until(async () => (await stats()).aborted.includes('STOP'), 'remote SSE connection to close');
  assert.deepEqual((await stats()).aborted, ['STOP'], 'The remote SSE stream must actually be cancelled');
  await send('DFSC-AFTER');
  await hasText(transcript(), 'Remote follow-up completed.');
  await idle();
  await until(() => input().evaluate(el => !el.disabled && el === document.activeElement), 'composer focus after sending');
  checked('Stop aborts the native model stream and the same session can accept a new turn');

  stage = 'shared workspace navigation and remote summary';
  await tool('Conversation navigation').click();
  const navigation = page.locator('#conversation-navigation-panel');
  await hasText(navigation, 'DFSC-APPROVAL');
  await navigation.locator('.conversation-turn-list button').last().click();
  await tool('Summary').click();
  await page.locator('#summary-board .sb-repository').waitFor();
  await page.locator('#summary-board .sb-repo-change').click();
  await page.locator('#ssh-review-panel').waitFor();
  await tool('Changes').click();
  checked('One native rail, remote summary and navigation, expansion and Escape, and the terminal shortcut stay scoped to SSH');

  stage = 'explicit loopback preview';
  await tool('Port forwarding').click();
  await edit('Remote port').fill('65536');
  assert.equal(await button('Forward port').isDisabled(), true);
  assert.equal((await stats()).openedPreviews, 0);
  await edit('Remote port').fill(String(ready.previewPort));
  await button('Forward port').click();
  await button('Open preview').waitFor();
  const browserOpens = () => app.evaluate(() => globalThis.sshFixtureBrowserOpens);
  assert.deepEqual(await browserOpens(), []);
  assert.equal((await stats()).openedPreviews, 0, 'Registering forwarding must not trigger a preview request');
  const url = new URL(await workspace().locator('.ssh-forward-list small').textContent());
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, '127.0.0.1');
  const pid = await app.evaluate(() => process.pid);
  const connections = (await exec(join(system, 'netstat.exe'), ['-ano', '-p', 'tcp'], { windowsHide: true, timeout: 10000 })).stdout;
  const listeners = connections.split(/\r?\n/).map(line => line.trim().split(/\s+/))
    .filter(([kind, address, _foreign, status, owner]) =>
      kind === 'TCP' && address?.endsWith(`:${url.port}`) && status === 'LISTENING' && Number(owner) === pid);
  assert.deepEqual(listeners.map(row => row[1]), [`127.0.0.1:${url.port}`]);
  await button('Open preview').click();
  await until(async () => (await browserOpens()).length, 'the explicit browser invocation');
  assert.deepEqual(await browserOpens(), [url.href]);
  assert.equal(await (await fetch(url, { signal: AbortSignal.timeout(10000) })).text(), ready.previewBody);
  assert.equal((await stats()).openedPreviews, 1);
  await capture('forward.png');
  await button('Open in built-in browser').click();
  await page.locator('#browser-panel[aria-hidden="false"]').waitFor();
  await until(async () => {
    const panel = await page.evaluate(() => window.desktop.browserList());
    return panel.owner.startsWith('ssh:') && panel.tabs.some(tab => tab.url === url.href && !tab.error && !tab.loading && !tab.canHandoff);
  }, 'isolated forwarded browser tab');
  assert.ok((await stats()).openedPreviews > 1);
  await page.getByRole('button', { name: 'Close browser panel', exact: true }).click();
  await until(async () => !(await page.evaluate(() => window.desktop.browserList())).owner.startsWith('ssh:'), 'restore local browser owner');
  checked('A forwarded preview loads in the shared browser panel without local tabs or Agent handoff');
  stage = 'two endpoints with identical project and session IDs';
  const a = stored.hosts[0].id;
  const row = id => page.locator(`[data-ssh-device="${id}"] [data-ssh-session="${sessionId}"] > button:first-child`);
  await input().fill('draft on endpoint A');
  await projectAction(folder(), 'Manage device');
  await button('Add SSH host').click();
  await edit('Host name').fill('Second endpoint');
  await edit('SSH host address').fill('127.0.0.1');
  await edit('SSH username').fill(ready.username);
  await workspace().getByRole('spinbutton', { name: 'SSH port', exact: true }).fill(String(ready.secondPort));
  await edit('SSH identity file').fill(keys[0]);
  await button('Inspect host key').click();
  await edit('Trusted host fingerprint').fill(ready.fingerprint);
  await button('Save host').click();
  await button('Connect host').waitFor();
  const b = await selectMenu('SSH host').inputValue();
  assert.notEqual(a, b);
  await connect();
  assert.equal(await input().textContent(), 'draft on endpoint A');
  assert.equal(await deviceRow().locator('.session-row.selected').count(), 1);
  await row(b).click();
  await until(() => input().isEnabled(), 'second endpoint opened');
  assert.equal(await input().textContent(), '');
  await input().fill('draft on endpoint B');
  await capture('two-devices.png');
  await size(1560, 940);
  await page.waitForFunction(() => innerWidth > 1500);
  if (await tool('Summary').getAttribute('aria-pressed') !== 'true') await tool('Summary').click();
  await page.locator('#summary-board .sb-repository').waitFor();
  await page.waitForFunction(() => {
    const summary = document.getElementById('summary-board');
    const composer = document.querySelector('.ssh-conversation .composer');
    return summary && composer && getComputedStyle(summary).opacity === '1' &&
      composer.getBoundingClientRect().right <= summary.getBoundingClientRect().left;
  });
  const metrics = page.locator('.ssh-conversation .performance-bar strong');
  await metrics.first().waitFor();
  assert.match(await metrics.first().textContent(), /\d/);
  assert.equal(await metrics.nth(2).textContent(), '320 / 24');
  const meter = page.locator('.ssh-conversation .composer-tools [role=meter]');
  const remotePercent = (await state()).contextUsage?.percent;
  assert.equal(await meter.getAttribute('aria-valuenow'), remotePercent == null ? null : String(remotePercent));
  await capture('remote-summary.png');
  const composerBox = async () => {
    const composer = await page.locator('main .composer:visible').boundingBox();
    const summary = await page.locator('#summary-board').boundingBox();
    assert.ok(composer && summary && composer.x + composer.width <= summary.x, 'Docked summary must not overlap the composer');
    return composer;
  };
  const sshBox = await composerBox();
  await page.locator('[data-session-workspace] .workspace-toggle').click();
  await page.locator('main[data-environment="local"] .conversation-shell:visible').waitFor();
  assert.equal(await tool('Port forwarding').count(), 0);
  assert.equal(await rail().locator('[aria-controls="terminal-panel"]').count(), 1);
  await page.mouse.move(290, 240);
  await page.getByRole('tooltip').waitFor({ state: 'hidden' });
  await capture('local-workbench.png');
  const localBox = await composerBox();
  assert.ok(['x', 'y', 'width', 'height'].every(key => Math.abs(sshBox[key] - localBox[key]) <= 1),
    `Shared composer geometry: ${JSON.stringify({ sshBox, localBox })}`);
  checked('Remote elapsed time survives reconnect, native token totals reach the performance bar and composer geometry matches local');
  await page.locator('main[data-environment="local"] .composer [contenteditable="true"]').fill('local draft');
  await row(a).click();
  await until(() => input().isEnabled(), 'first endpoint reselected');
  assert.equal(await input().textContent(), 'draft on endpoint A');
  await row(b).click();
  assert.equal(await input().textContent(), 'draft on endpoint B');
  await page.locator('#summary-board .sb-repository').waitFor();
  await size(1340, 900);
  await tool('Summary').click();
  await row(a).click();
  await until(() => input().isEnabled(), 'endpoint A active before disconnecting B');
  const secondFolder = page.locator(`[data-ssh-device="${b}"] [data-ssh-project="${projects[0].id}"] .workspace-toggle`);
  await row(b).click({ button: 'right' });
  await page.locator('.session-label-quick [data-label-id="resume"]').click();
  await row(b).locator('.session-label-gutter').waitFor();
  assert.equal(await row(a).locator('.session-label-gutter').count(), 0);
  await page.keyboard.press('Escape');
  assert.equal(await input().textContent(), 'draft on endpoint A');
  checked('SSH session labels isolate identical session IDs without selecting or writing the other session');
  const firstName = await folder().textContent();
  const renameRemote = async name => {
    await projectAction(secondFolder, 'Rename project');
    const dialog = page.getByRole('dialog', { name: 'Rename project', exact: true });
    await dialog.getByRole('textbox').fill(name);
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  };
  await renameRemote('Endpoint B alias');
  await projectAction(secondFolder, 'Pin project', true);
  await page.locator(`.pinned-projects [data-ssh-device="${b}"] [data-ssh-project="${projects[0].id}"]`).waitFor();
  assert.equal(await folder().textContent(), firstName);
  await projectAction(secondFolder, 'Remove from sidebar');
  await page.getByRole('dialog', { name: 'Remove project from sidebar?' }).getByRole('button', { name: 'Remove', exact: true }).click();
  await secondFolder.waitFor({ state: 'detached' });
  await addWorkspace();
  await page.getByRole('menuitem', { name: /^Restore Endpoint B alias/ }).click();
  await projectAction(secondFolder, 'Unpin project');
  await renameRemote('');
  assert.equal(await secondFolder.textContent(), firstName);
  assert.equal(await input().textContent(), 'draft on endpoint A');
  checked('Remote project aliases, pins and hide/restore stay scoped to the host without switching chats');
  await projectAction(secondFolder, 'Manage device');
  assert.equal(await selectMenu('SSH host').inputValue(), b);
  await closeSettings();
  assert.equal(await deviceRow().locator('.session-row.selected').count(), 1);
  await projectAction(secondFolder, 'Disconnect host', true);
  await page.mouse.move(290, 240);
  await page.locator(`[data-ssh-device="${b}"][data-connection="offline"] .ssh-project-host`).first().waitFor();
  assert.equal(await deviceRow().first().getAttribute('data-connection'), 'online');
  assert.equal(await (await fetch(url, { signal: AbortSignal.timeout(10000) })).text(), ready.previewBody);
  assert.equal(await input().textContent(), 'draft on endpoint A');
  assert.equal(await deviceRow().locator('.session-row.selected').count(), 1);
  await tool('Port forwarding').click();
  await button('Open preview').waitFor();
  checked('Two simultaneous endpoints isolate same-ID drafts across local navigation; disconnecting B preserves the A tunnel');
  await edit('Remote port').fill(String(ready.unavailablePort));
  await button('Forward port').click();
  await until(() => button('Open preview').count().then(count => count === 2), 'local listener for an unavailable remote service');
  const unavailable = new URL(await workspace().locator('.ssh-forward-list small').last().textContent());
  await assert.rejects(fetch(unavailable, { signal: AbortSignal.timeout(10000) }), /fetch failed/);
  await fixture.send('drop-links');
  await hasText(workspace(), 'Connection lost. History is read-only');
  for (const port of [url.port, unavailable.port]) await until(async () => !await probe(Number(port)), 'listener to close on disconnect');
  await raw.close();
  raw = connectRaw();
  await autoReconnect();
  assert.equal((await state()).status, 'idle', 'Detaching preview does not stop the host session');
  await hasText(transcript(), 'Remote follow-up completed.');
  stage = 'new sessions stay on the selected host';
  await page.keyboard.press('Control+n');
  await remoteProject().waitFor();
  assert.notEqual(await selectedSession(), sessionId);
  assert.equal(await input().textContent(), '');
  await capture('remote-new-session.png');
  assert.equal(await page.locator('.ssh-body .new-session-settings').count(), 0);
  await remoteProject().click();
  await projectPicker().locator('.new-session-project-list button').nth(1).click();
  await remoteProject().filter({ hasText: projects[1].name }).waitFor();
  assert.equal((await select()).preferences.workspace, localProject);
  stage = 'SSH draft and transfer';
  await page.keyboard.press('Control+n');
  await until(() => input().isEnabled(), 'attachment session');
  const newSession = await selectedSession();
  await row(a).click();
  await newInProject(firstProject());
  await until(async () => await selectedSession() !== newSession && await input().isEnabled(), 'attachment project');
  const commandScope = { ...scope, sessionId: await selectedSession() };
  await page.evaluate(() => window.desktop.preferences({ language: 'zh', theme: 'dark' }));
  const chatZh = page.locator('.ssh-conversation');
  await chatZh.locator('.permission-trigger').filter({ hasText: '请求批准' }).waitFor();
  await hasText(deviceRow().locator(`[data-ssh-session="${commandScope.sessionId}"]`), '新会话');
  await inputZh().fill('请检查项目里的配置，结合截图帮我看一下这次改动。');
  function inputZh() { return page.locator('.ssh-conversation .composer [contenteditable="true"]'); }
  const note = join(localProject, 'notes.txt');
  await writeFile(note, 'fixture text\n'.repeat(26000));
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, note);
  await workspace().getByRole('button', { name: '添加附件', exact: true }).click();
  await workspace().getByRole('option', { name: /文件和图片/ }).click();
  await workspace().locator('.attachment-file').waitFor();
  const png = await readFile(join(output, 'terminal.png'));
  await inputZh().evaluate((el, data) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], 'screenshot.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, png.toString('base64'));
  await workspace().locator('.attachment-open').waitFor();
  await workspace().getByRole('button', { name: '添加附件', exact: true }).click();
  const reference = workspace().getByRole('option', { name: /approved.txt/ });
  await reference.waitFor();
  await page.mouse.move(290, 240);
  await capture('ssh-attachments-zh.png');
  await reference.click();
  await workspace().locator('.attachment-card').nth(2).waitFor();
  await capture('ssh-composer-zh.png');
  await chatZh.locator('.permission-picker .permission-trigger').click();
  await page.locator('.permission-menu:visible').waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('.permission-menu')].some(el => el.offsetHeight && getComputedStyle(el).opacity === '1'));
  await capture('ssh-permissions-zh.png');
  await page.keyboard.press('Escape');
  await chatZh.locator('.composer-action-button').click();
  await hasText(transcript(), '已收到项目文件、截图和笔记。');
  await until(async () => !await workspace().locator('.attachment-card').count(), 'clear only delivered attachments');
  await capture('ssh-conversation-zh.png');
  await size(1680, 970);
  await page.waitForFunction(() => innerWidth > 1600);
  await page.locator('.right-tool-rail [aria-controls="ssh-review-panel"]').click();
  const changes = page.locator('.ssh-tool-region[data-tool=changes]');
  await changes.getByRole('button', { name: /approved\.txt/ }).first().click();
  await hasText(changes, 'remote approved content');
  await page.mouse.move(290, 240);
  await capture('ssh-changes-zh.png');
  await page.locator('.right-tool-rail [aria-controls="ssh-review-panel"]').click();
  stage = 'SSH slash discovery and remote expansion';
  const slash = chatZh.locator('.composer-discovery[data-mode="commands"]');
  await inputZh().fill('/');
  await slash.getByRole('option', { name: /创建 AI 工作规范/ }).waitFor();
  await page.mouse.move(290, 240);
  await capture('ssh-commands-zh.png');
  await slash.getByText('/skill:code-check', { exact: true }).scrollIntoViewIfNeeded();
  await capture('ssh-skills-zh.png');
  await inputZh().fill('/mcp');
  await slash.getByRole('option', { name: /MCP/ }).click();
  const mcp = page.locator('#summary-board .sb-mcp');
  await mcp.locator('[aria-expanded=true]').waitFor();
  await hasText(mcp, 'reference-library');
  assert.equal(await mcp.locator('[role=switch]').count(), 0);
  await capture('ssh-mcp-zh.png');
  for (const [query, command, args, reply] of [
    ['梳理变更', 'brief', '变更范围', '已按模板梳理变更范围。'],
    ['skill:code', 'skill:code-check', '最近提交', '已检查最近提交。'],
    ['init', 'init', '', '已检查项目规则。'],
  ]) {
    if (command === 'init') {
      const { turnId } = await raw.send('session.state', commandScope);
      await raw.send('session.configure', { ...commandScope, turnId, actionId: randomUUID(), expected: 'ask',
        setting: { type: 'launch', mode: 'goal', enabled: true } });
    }
    await inputZh().fill(`/${query}`);
    await slash.getByText(`/${command}`, { exact: true }).waitFor();
    await inputZh().press('Tab');
    await until(() => inputZh().evaluate((el, expected) => el.value === expected && el.selectionStart === expected.length,
      `/${command} `), `completion of ${command}`);
    if (args) await page.keyboard.insertText(args);
    await until(() => inputZh().evaluate((el, expected) => el.value === expected, `/${command} ${args}`), `arguments of ${command}`);
    await inputZh().press('Enter');
    await hasText(transcript(), reply);
    await until(() => inputZh().evaluate(el => !el.disabled && !el.value), `delivery of ${command}`);
    assert.ok((await transcript().textContent()).includes(`/${command}`));
    assert.doesNotMatch(await transcript().textContent(), /DFSC-SKILL|DFSC-TEMPLATE|Desktop project AI instructions/);
  }
  const commandState = await raw.send('session.state', commandScope);
  assert.equal(commandState.launch.goalArmed, true);
  assert.equal(commandState.launch.goal, undefined);
  assert.doesNotMatch(JSON.stringify(commandState.messages), /DFSC-SKILL|DFSC-TEMPLATE|Desktop project AI instructions/);
  await raw.send('session.configure', { ...commandScope, turnId: commandState.turnId, actionId: randomUUID(), expected: 'ask',
    setting: { type: 'launch', mode: 'goal', enabled: false } });
  await page.mouse.move(290, 240);
  await capture('ssh-slash-chat-zh.png');
  checked('SSH composer filters and completes commands, reveals read-only MCP, and runs native templates, skills and protected /init');
  stage = 'SSH native quotes, annotations and draft isolation';
  const replyDraft = '请结合这两处，列出下一步要验证的内容。';
  await inputZh().fill(`${replyDraft} @已检查最近`);
  await chatZh.getByRole('option', { name: /已检查最近提交/ }).click();
  await button('查看引用').waitFor();
  assert.equal(await inputZh().evaluate(el => el.value.trim()), replyDraft);
  await row(a).click();
  await hasText(transcript(), 'Remote follow-up completed.');
  assert.equal(await chatZh.locator('.composer-quotes').count(), 0);
  await deviceRow().locator(`[data-ssh-session="${commandScope.sessionId}"] > button:first-child`).click();
  await button('查看引用').click();
  await page.getByRole('button', { name: '查看引用 1 的原文' }).click();
  const source = transcript().locator('.response-text p').filter({ hasText: '已检查项目规则。' });
  await source.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection();
    selection.removeAllRanges(); selection.addRange(range);
  });
  const toolbar = page.getByRole('toolbar', { name: '选中文字' });
  await toolbar.getByRole('button', { name: '批注' }).click();
  await toolbar.getByRole('textbox').fill('这里优先确认已有规则是否保留。');
  await toolbar.getByRole('button', { name: '添加批注' }).click();
  await button('查看批注').waitFor();
  assert.equal(await inputZh().evaluate(el => el === document.activeElement), true);
  await button('查看批注').click();
  await page.getByRole('textbox', { name: '批注 1 内容' }).waitFor();
  await page.mouse.move(290, 240);
  await capture('ssh-annotations-zh.png');
  await page.keyboard.press('Escape');
  await folder().click({ button: 'right' });
  await menuItem('管理设备').waitFor();
  await page.mouse.move(290, 240);
  await capture('ssh-project-menu-zh.png');
  await page.keyboard.press('Escape');
  await menuItem('管理设备').waitFor({ state: 'hidden' });
  await page.locator('button.ssh-footer-status').click();
  await menuItem('管理设备').waitFor();
  await page.mouse.move(290, 240);
  await capture('ssh-footer-zh.png');
  await page.keyboard.press('Escape');
  await menuItem('管理设备').waitFor({ state: 'hidden' });
  await addWorkspace();
  await menuItem('添加远端项目').waitFor();
  await page.mouse.move(290, 240);
  await capture('ssh-add-project-zh.png');
  await page.keyboard.press('Escape');
  await menuItem('添加远端项目').waitFor({ state: 'hidden' });
  await inputZh().press('Enter');
  await hasText(transcript(), '先核对最近提交，再确认已有项目规则没有被覆盖。');
  await until(async () => !await chatZh.locator('.composer-quotes').count() && await inputZh().evaluate(el => !el.disabled && !el.value), 'confirmed quote delivery');
  assert.equal(await transcript().locator('.sent-quote').count(), 2);
  assert.equal((await stats()).model.QUOTES, 1);
  await capture('ssh-quotes-zh.png');
  checked('SSH quotes and annotations survive switching, return focus to the right editor and reach the native provider exactly once');
  await page.evaluate(() => window.desktop.preferences({ language: 'en', theme: 'light' }));
  await input().waitFor();
  checked('Opaque local file across multiple frames, clipboard image and project reference reached the native provider together');
  await row(a).click();
  await hasText(transcript(), 'Remote follow-up completed.');
  assert.equal(await input().textContent(), 'draft on endpoint A');
  await projectAction(folder(), 'Edit connection...');
  await page.getByRole('button', { name: 'Disconnect and edit', exact: true }).click();
  assert.equal(await edit('Host name').inputValue(), 'Isolated SSH host');
  await button('Close host editor').click();
  await closeSettings();
  checked('Secondary project menus, SSH settings, edit confirmation, offline editing and reconnect preserve the shared sidebar');
  await footerAction('Return to local workspace');
  assert.equal(await page.locator('main[data-environment="local"] .composer [contenteditable="true"]').textContent(), 'local draft');
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, localProject);
  await addWorkspace();
  await menuItem('Add local project').click();
  await until(() => page.locator('.workspace-tree > .section-label .icon-button').isEnabled(), 'local project reopened');
  assert.deepEqual((await select()).preferences.workspaces, [localProject]);
  checked('Loopback forwards close on disconnect; new sessions and project switching stay remote and preserve both local and remote drafts');

  stage = 'native SSH self-review and goal';
  const trial = await raw.send('session.open', { ...scope, actionId: randomUUID() });
  const trialScope = { ...scope, sessionId: trial.session.id };
  const trialState = () => raw.send('session.state', trialScope);
  const startTrial = async (mode, message) => {
    const { turnId } = await trialState();
    await raw.send('session.configure', { ...trialScope, turnId, actionId: randomUUID(), expected: 'ask',
      setting: { type: 'launch', mode, enabled: true } });
    return raw.send('session.submit', { ...trialScope, turnId, actionId: randomUUID(), message });
  };
  await startTrial('review', 'DFSC-REVIEW');
  await until(async () => {
    const value = await trialState();
    return value.status === 'idle' && value.launch.review?.status === 'ended';
  }, 'native review completion');
  assert.equal((await stats()).model.REVIEW, 2);
  checked('Native self-review runs a separate review and settles the turn');
  await startTrial('goal', 'DFSC-GOAL');
  await until(async () => {
    const value = await trialState();
    const approval = value.approvals[0];
    if (approval && approval.request.method === 'confirm' && /update_goal/.test(approval.request.title)) {
      await raw.send('session.approve', { ...trialScope, turnId: approval.turnId, actionId: randomUUID(),
        requestId: approval.request.id, answer: { confirmed: true } });
    }
    return value.status === 'idle' && value.launch.goal?.status === 'complete';
  }, 'native goal completion');
  checked('Native Goal reaches update_goal and completes');

  stage = 'saved conversation after SSH host restart';
  const beforeRestart = await stats();
  assert.deepEqual(beforeRestart.historyOpens, [], 'Live sessions should only need state reads');
  await raw.close();
  raw = undefined;
  await fixture.send('restart-supervisor');
  await row(a).click();
  await projectAction(folder(), 'Reconnect host');
  await autoReconnect();
  await button('Open conversation').waitFor();
  await hasText(transcript(), 'Remote follow-up completed.');
  assert.equal(await remoteProject().count(), 0);
  await capture('ssh-history-cached.png');
  assert.deepEqual((await stats()).historyOpens, [], 'Reconnect alone must not mount a conversation');
  await button('Open conversation').click();
  await inputZh().waitFor();
  assert.equal(await input().textContent(), 'draft on endpoint A');
  assert.deepEqual((await stats()).historyOpens, [sessionId]);

  // The trial was created over an independent SSH link, so the renderer has no cached messages.
  const trialRow = deviceRow().locator(`[data-ssh-session="${trial.session.id}"] > button:first-child`);
  await trialRow.waitFor();
  await projectAction(folder(), 'Disconnect host');
  await button('Reconnect host').waitFor();
  await trialRow.click();
  await button('Reconnect host').click();
  await autoReconnect();
  await button('Open conversation').waitFor();
  const checkRestore = async () => {
    assert.equal(await remoteProject().count(), 0);
    assert.equal(await page.locator('.ssh-conversation .jump-to-bottom').count(), 0);
    const restore = await page.locator('.ssh-history-restore button').boundingBox();
    const composer = await page.locator('.ssh-conversation .composer-wrap').boundingBox();
    assert.ok(restore && composer && restore.y + restore.height <= composer.y - 72, 'Restore action must clear the composer fade');
  };
  await size(860, 650);
  await page.waitForFunction(() => innerWidth < 900);
  await checkRestore();
  await capture('ssh-history-compact.png');
  await size(1340, 900);
  await page.evaluate(() => window.desktop.preferences({ language: 'zh', theme: 'dark' }));
  await button('打开会话').waitFor();
  await checkRestore();
  await capture('ssh-history-zh.png');
  await trialRow.click();
  await hasText(transcript(), 'DFSC-GOAL');
  await inputZh().waitFor();
  assert.equal(await selectedSession(), trial.session.id);
  assert.equal(await page.locator('.ssh-history-restore, .ssh-conversation .session-reading-placeholder').count(), 0);
  await capture('ssh-history-open-zh.png');
  await trialRow.click();
  await inputZh().waitFor();
  const restored = await stats();
  assert.deepEqual(restored.historyOpens, [sessionId, trial.session.id]);
  assert.deepEqual(restored.submitActions, beforeRestart.submitActions);
  assert.deepEqual(restored.model, beforeRestart.model);
  checked('After host restart, passive reconnect stays read-only; the recovery action and sidebar each load saved history once without replay');

  stage = 'conclusion';
  assert.deepEqual(pageErrors, []);
  const result = await stats();
  assert.equal(result.modelError, null);
  report = { client: 'Windows x64 Electron with system OpenSSH', host: 'Linux x64 WSL (real Step Code, isolated ssh2 server)',
    startedAt, packaged: Boolean(packaged), commit: ready.commit, node: ready.node, realProvider: false, macTested: false,
    browserLaunchIntercepted: true, modelCalls: result.model, checks };
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(`SSH acceptance failed during ${stage}: ${error.stack ?? error}`);
  if (app) await capture('failure.png').catch(() => {});
  // Print counts and model fixture assertions, not credentials or transcripts.
  const stats = await fixture?.send('stats').catch(() => undefined);
  if (stats) console.error(JSON.stringify({ model: stats.model, modelError: stats.modelError, aborted: stats.aborted,
    terminalWrites: stats.terminalWrites, heldTerminalAck: stats.heldTerminalAck }));
  throw error;
} finally {
  const closing = await Promise.allSettled([app && closeDesktopFixtureAndWait(app), raw?.close()]);
  const fixtureClosing = await Promise.allSettled([fixture?.close().then(code =>
    assert.equal(code, 0, 'Fixture must stop its own supervisor, SSH listener and model server cleanly'))]);
  if ([...closing, ...fixtureClosing].some(result => result.status === 'rejected')) retainTestProfile(profile);
  else await removeTestProfile(profile);
  for (const result of [...closing, ...fixtureClosing]) if (result.status === 'rejected') throw result.reason;
}
