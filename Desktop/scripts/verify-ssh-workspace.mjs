// From Desktop after pnpm build and staging both native runtimes:
// node scripts/verify-ssh-workspace.mjs <WSL distro> <WSL SSH runtime directory> <WSL ssh2 package directory>
// Optional DESKTOP_VERIFY_ELECTRON points to an Electron binary; DESKTOP_VERIFY_EXE tests a packaged app.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';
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
    const surfaces = document.querySelectorAll('.summary-track, .summary-board, .approval-drawer, .composer-wrap, .messages, .right-inspector-surface');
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

  stage = 'Electron host enrollment and key rotation';
  const executablePath = packaged || process.env.DESKTOP_VERIFY_ELECTRON;
  const pageErrors = [];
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
    await page.getByTestId('ssh-workspace-entry').waitFor();
  };
  await launch();
  const select = () => page.evaluate(() => window.desktop.snapshot());
  const workspace = () => page.locator('main[data-environment="ssh"], .ssh-tool-region, #ssh-terminal-panel');
  const button = name => workspace().getByRole('button', { name, exact: true });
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
    await workspace().locator('.ssh-status[data-connected="true"]').waitFor();
  };
  const autoReconnect = () => workspace().locator('.ssh-status[data-connected="true"]').waitFor({ timeout: 20000 });
  const selectedSession = () => page.locator('.ssh-device .session-row.selected').getAttribute('data-ssh-session');
  await page.getByTestId('ssh-workspace-entry').click();
  assert.equal(await selectMenu('SSH host').locator('option').count(), 1, 'No machine is implicitly trusted');
  await button('Add SSH host').click();
  await edit('Host name').fill('Isolated SSH host');
  await edit('SSH host address').fill('127.0.0.1');
  await edit('SSH username').fill(ready.username);
  await workspace().getByRole('spinbutton', { name: 'SSH port', exact: true }).fill(String(ready.sshPort));
  await edit('SSH identity file').fill(keys[0]);
  await button('Inspect host key').click();
  await hasText(workspace(), ready.fingerprint);
  await edit('Trusted host fingerprint').fill(ready.rotatedFingerprint);
  assert.equal(await button('Save host').isDisabled(), true, 'Scanned data alone is not trust');
  await edit('Trusted host fingerprint').fill(ready.fingerprint);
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
    await button('Add remote project').click();
    await button('additional').click();
    await button('Register folder').click();
    await until(async () => await selectMenu('Remote project folder').locator('option').count() === 3, 'hot project registration');
    await capture('managed.png');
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
  await selectMenu('Remote project folder').selectOption(projects[0].id);
  await button('New remote session').click();
  const input = () => edit('Message');
  await until(() => input().isEnabled().catch(() => false), 'new native Step Code session to accept input');
  const sessionId = await selectedSession();
  const session = { ...scope, sessionId };
  const state = () => raw.send('session.state', session);
  const task = (op, turnId, args = {}) => raw.send(op, { ...session, actionId: randomUUID(), turnId, ...args });
  const idle = () => until(async () => {
    const value = await state();
    return value.mounted && value.status === 'idle' && value;
  }, 'native session to settle');
  const send = async prompt => { await input().fill(prompt); await button('Send message').click(); };
  const rail = () => page.getByRole('navigation', { name: 'Right tools' });
  const tool = name => rail().getByRole('button', { name, exact: true });
  assert.equal(await rail().count(), 1);
  assert.equal(await workspace().locator('.ssh-tool-buttons, .ssh-header').count(), 0);
  assert.equal(await workspace().locator('.conversation-shell .conversation:visible').count(), 1);
  assert.equal(await page.locator('main[data-environment="ssh"] .conversation-environment[hidden][inert] #conversation-scroll').count(), 1);
  assert.equal(await workspace().locator('.composer-action-button:visible').count(), 1);
  assert.equal(await rail().locator('[aria-controls="browser-panel"], [aria-controls="plugin-sidebar-panel"]').count(), 0);
  const deviceRow = () => page.locator(`[data-ssh-device="${stored.hosts[0].id}"]`);
  const folder = () => deviceRow().locator(`[data-ssh-project="${projects[0].id}"] .workspace-toggle`);
  assert.equal(await deviceRow().locator(':scope > .workspace-heading').count(), 0);
  assert.equal(await page.locator('[data-session-workspace] .ssh-folder-icon').count(), 0);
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
  await deviceRow().locator(`[data-ssh-project="${projects[0].id}"] .ssh-project-host`).click();
  assert.equal(await selectMenu('SSH host').inputValue(), stored.hosts[0].id);
  await button('Manage remote devices').click();
  assert.equal(await selectedSession(), sessionId);
  await deviceRow().locator(`[data-ssh-project="${projects[1].id}"] .ssh-project-host`).click();
  assert.equal(await selectMenu('Remote project folder').inputValue(), projects[1].id);
  await deviceRow().locator(`[data-ssh-session="${sessionId}"] button`).click();
  await until(() => input().isEnabled(), 'original project reselected');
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
  await button('Disconnect host').click();
  await button('Connect host').waitFor();
  await connect();
  assert.deepEqual((await state()).approvals.map(row => [row.turnId, row.request.id]), [[approval.turnId, approval.request.id]]);
  await closeDesktopFixtureAndWait(app);
  app = undefined;
  await launch();
  const localAfterRestart = await select();
  assert.equal(localAfterRestart.preferences.workspace, localProject);
  await page.getByTestId('ssh-workspace-entry').click();
  await until(async () => await selectMenu('SSH host').inputValue() === stored.hosts[0].id,
    'the saved host selection to load after reopen');
  assert.equal(await selectMenu('SSH host').inputValue(), stored.hosts[0].id, 'Reopen uses the same trusted host');
  await connect();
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
  const size = (width, height) => app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height]);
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
  await button('Manage remote devices').click();
  const projectSelect = selectMenu('Remote project folder');
  await assertFocusVisible(page, projectSelect, 'compact SSH project selector', { checkTreatment: true });
  await page.evaluate(() => window.desktop.preferences({ theme: 'dark' }));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await assertFocusVisible(page, projectSelect, 'dark compact SSH project selector', { checkTreatment: true });
  await capture('remote-dark-compact.png');
  await page.evaluate(() => window.desktop.preferences({ theme: 'light' }));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  const selection = await projectSelect.evaluate(element => {
    const indicator = element.parentElement.querySelector('svg[aria-hidden="true"]');
    const arrow = indicator?.getBoundingClientRect();
    const control = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      fullPath: element.selectedOptions[0]?.textContent,
      arrowFits: Boolean(arrow?.width && arrow.height && arrow.left >= control.left && arrow.right <= control.right
        && arrow.top >= control.top && arrow.bottom <= control.bottom && parseFloat(style.paddingRight) >= control.right - arrow.left),
      oneLine: style.whiteSpace === 'nowrap' && style.textOverflow === 'ellipsis',
    };
  });
  assert.equal(selection.fullPath, `${projects[0].name} (${ready.workspace})`);
  assert.equal(selection.arrowFits && selection.oneLine, true, 'Long project path must leave room for the chooser indicator');
  await button('Manage remote devices').click();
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
  assert.equal(await workspace().locator('.permission-option-full-access').isDisabled(), true);
  await workspace().getByRole('menuitemcheckbox', { name: 'Plan', exact: true }).click();
  await until(async () => await button('Plan').getAttribute('aria-pressed') === 'true' && await button('Plan').isEnabled(), 'native Plan control');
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
  await button('Stop task').click();
  await until(async () => (await state()).status === 'interrupted', 'confirmed native stop');
  await until(async () => (await stats()).aborted.includes('STOP'), 'remote SSE connection to close');
  assert.deepEqual((await stats()).aborted, ['STOP'], 'The remote SSE stream must actually be cancelled');
  await send('DFSC-AFTER');
  await hasText(transcript(), 'Remote follow-up completed.');
  await idle();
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
  stage = 'two endpoints with identical project and session IDs';
  const a = stored.hosts[0].id;
  const row = id => page.locator(`[data-ssh-device="${id}"] [data-ssh-session="${sessionId}"] button`);
  await input().fill('draft on endpoint A');
  await button('Manage remote devices').click();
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
  await capture('remote-summary.png');
  const composerBox = async () => {
    const composer = await page.locator('main .composer:visible').boundingBox();
    const summary = await page.locator('#summary-board').boundingBox();
    assert.ok(composer && summary && composer.x + composer.width <= summary.x, 'Docked summary must not overlap the composer');
    return composer;
  };
  const sshBox = await composerBox();
  await button('Return to local workspace').click();
  await page.locator('main[data-environment="local"] .conversation-shell:visible').waitFor();
  assert.equal(await tool('Port forwarding').count(), 0);
  assert.equal(await rail().locator('[aria-controls="terminal-panel"]').count(), 1);
  await capture('local-workbench.png');
  const localBox = await composerBox();
  assert.ok(Math.abs(sshBox.x - localBox.x) <= 1 && Math.abs(sshBox.width - localBox.width) <= 1,
    `Shared composer geometry: ${JSON.stringify({ sshBox, localBox })}`);
  await page.locator('main[data-environment="local"] .composer [contenteditable="true"]').fill('local draft');
  await row(a).click();
  await until(() => input().isEnabled(), 'first endpoint reselected');
  assert.equal(await input().textContent(), 'draft on endpoint A');
  await row(b).click();
  assert.equal(await input().textContent(), 'draft on endpoint B');
  await page.locator('#summary-board .sb-repository').waitFor();
  await size(1340, 900);
  await tool('Summary').click();
  await button('Disconnect host').click();
  await page.locator(`[data-ssh-device="${b}"][data-connection="offline"] .ssh-project-host`).first().waitFor();
  assert.equal(await deviceRow().getAttribute('data-connection'), 'online');
  assert.equal(await (await fetch(url, { signal: AbortSignal.timeout(10000) })).text(), ready.previewBody);
  await row(a).click();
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
  await remoteProject().click();
  await projectPicker().locator('.new-session-project-list button').nth(1).click();
  await remoteProject().filter({ hasText: projects[1].name }).waitFor();
  assert.equal((await select()).preferences.workspace, localProject);
  await row(a).click();
  await hasText(transcript(), 'Remote follow-up completed.');
  assert.equal(await input().textContent(), 'draft on endpoint A');
  await button('Disconnect host').click();
  await button('Return to local workspace').click();
  assert.equal(await page.locator('main[data-environment="local"] .composer [contenteditable="true"]').textContent(), 'local draft');
  checked('Loopback forwards close on disconnect; new sessions and project switching stay remote and preserve both local and remote drafts');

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
