import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, realpath, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { launchDesktopAcceptance, requireVisibleDesktop } from './desktop-acceptance.mjs';
import { installRuntimeFixturePreload } from './runtime-transport-fixture.mjs';
import { submitColdSessionFixture, waitForNewSessionButton, waitForSessionFixtureSnapshot } from './session-fixture.mjs';
import { mkdtemp } from './test-profile.mjs';

const visibleReason = 'Task worktree acceptance with an instrumented Electron bootstrap';
if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'isolated-ci')
  throw new Error(`${visibleReason} must run on isolated GitHub-hosted CI`);
requireVisibleDesktop(visibleReason);

const profile = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-task-workspace-')));
const project = join(profile, 'Task fixture project');
const untrusted = join(profile, 'Untrusted fixture project');
const runtime = join(profile, 'step-runtime');
const taskRoot = join(profile, 'task-worktrees');
const failWorker = join(profile, 'fail-next-task-worker');
const workerLaunches = join(profile, 'task-worker-launches.jsonl');
const startupTrace = join(profile, 'task-startup-trace.jsonl');
const shared = 'shared.txt';
const originalShared = 'original dirty worktree\n';
const concurrentSourceEdit = 'original worktree edited while both tasks run\n';
const originalFiles = [shared, 'staged.txt', 'untracked.txt'];
const content = async (cwd, path) => readFile(join(cwd, path), 'utf8');
const privateKeyring = process.platform === 'linux' ? process.env.DFSC_TASK_FIXTURE_DBUS : undefined;
const desktopKeys = /^(?:PATH|PATHEXT|SystemRoot|WINDIR|COMSPEC|TMP|TEMP|TMPDIR|DISPLAY|XAUTHORITY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|LANG|LC_ALL)$/iu;
const minimalEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => desktopKeys.test(key)));
// Match the other native Windows fixtures: keep the host shell environment
// while explicitly isolating application storage, Git, and the model provider.
const env = process.platform === 'win32'
  ? Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:DESKTOP_|DFSC_|STEP|PI_|AI_AGENT|ELECTRON_|NODE_|GIT_|(?:HTTP|HTTPS|ALL|NO)_PROXY$)/iu.test(key)
    && !/(?:API_KEY|TOKEN|SECRET|PASSWORD|COOKIE|PRIVATE_KEY)$/iu.test(key)))
  : { ...minimalEnv, HOME: profile, USERPROFILE: profile, XDG_CACHE_HOME: join(profile, 'cache') };
Object.assign(env, { DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' });
if (process.platform === 'win32') env.DESKTOP_STEPPAGE_BUNDLE = join(profile, 'no-personal-steppage.mjs');
if (privateKeyring) Object.assign(env, { DBUS_SESSION_BUS_ADDRESS: privateKeyring, XDG_CURRENT_DESKTOP: 'GNOME' });
const gitEnv = { ...minimalEnv, HOME: profile, USERPROFILE: profile, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(profile, 'gitconfig'),
  GIT_CONFIG_COUNT: '0', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '', GIT_OPTIONAL_LOCKS: '0' };
const gitBytes = (cwd, ...args) => execFileSync('git', ['-c', 'core.fsmonitor=false', ...args],
  { cwd, env: gitEnv, windowsHide: true, timeout: 10000 });
const git = (cwd, ...args) => gitBytes(cwd, ...args).toString('utf8').trimEnd();

await mkdir(join(runtime, 'agent'), { recursive: true });
await writeFile(gitEnv.GIT_CONFIG_GLOBAL, '');
for (const directory of [project, untrusted]) {
  await mkdir(directory);
  git(directory, 'init', '--initial-branch=main', '--template=');
  git(directory, 'config', 'core.autocrlf', 'false');
  await writeFile(join(directory, shared), 'checked-in base\n');
  await writeFile(join(directory, 'staged.txt'), 'checked-in index base\n');
  git(directory, 'add', '--', shared, 'staged.txt');
  git(directory, '-c', 'user.name=Task Fixture', '-c', 'user.email=task-fixture@example.invalid', 'commit', '-m', 'Fixture baseline');
}
await writeFile(join(project, shared), originalShared);
await writeFile(join(project, 'staged.txt'), 'original staged change\n');
git(project, 'add', '--', 'staged.txt');
await writeFile(join(project, 'untracked.txt'), 'original untracked change\n');
const sourceState = async () => ({
  branch: git(project, 'branch', '--show-current'),
  head: git(project, 'rev-parse', 'HEAD'),
  index: git(project, 'ls-files', '--stage', '-z'),
  status: git(project, 'status', '--porcelain=v1', '-z'),
  files: await Promise.all(originalFiles.map(path => content(project, path))),
});
const before = await sourceState();
const headFiles = [shared, 'staged.txt'].map(path => [path, gitBytes(project, 'show', `${before.head}:${path}`)]);
const assertCommittedFiles = async cwd => {
  for (const [path, bytes] of headFiles) assert.deepEqual(await readFile(join(cwd, path)), bytes, `${path} matches the original HEAD`);
  await assert.rejects(lstat(join(cwd, 'untracked.txt')), { code: 'ENOENT' });
};
const sourceTrees = git(project, 'worktree', 'list', '--porcelain');
const sourceRefs = git(project, 'for-each-ref', '--format=%(refname) %(objectname)');
const untrustedTrees = git(untrusted, 'worktree', 'list', '--porcelain');
const untrustedRefs = git(untrusted, 'for-each-ref', '--format=%(refname) %(objectname)');
const trustFile = join(runtime, 'agent', 'trust.json');
await writeFile(trustFile, JSON.stringify({ [project]: true }));
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  language: 'zh', theme: 'dark', workspace: project, workspaces: [project, untrusted], autoGenerateSessionTitles: false,
}));
const workerPreload = join(profile, 'task-worker-fixture.cjs');
await writeFile(workerPreload, `
  const { appendFileSync, existsSync, realpathSync } = require('node:fs');
  const { dirname, relative } = require('node:path');
  const cwd = process.cwd();
  const fail = existsSync(${JSON.stringify(failWorker)})
    && relative(realpathSync.native(${JSON.stringify(taskRoot)}), dirname(realpathSync.native(cwd))) === '';
  appendFileSync(${JSON.stringify(workerLaunches)}, JSON.stringify({ cwd, fail, pid: process.pid }) + '\\n');
  if (fail) {
    process.once('exit', code => {
      try { appendFileSync(${JSON.stringify(startupTrace)}, JSON.stringify({
        role: 'worker', event: 'exit', at: Date.now(), pid: process.pid, code,
      }) + '\\n'); } catch {}
    });
    process.exit(64);
  }
`);
const readRecords = async path => {
  const log = await readFile(path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  return log.trimEnd().split('\n').filter(Boolean).map(line => JSON.parse(line));
};
const observedWorkerLaunches = () => readRecords(workerLaunches);
const registeredWorktrees = () => git(project, 'worktree', 'list', '--porcelain').split(/\r?\n/u)
  .filter(line => line.startsWith('worktree ')).map(line => line.slice('worktree '.length));

function installTaskStartupTrace({ ipcMain }, { startupTrace, jobScript, workerPreload }) {
  const { appendFileSync } = require('node:fs');
  const { basename, relative } = require('node:path');
  const { ChildProcess } = require('node:child_process');
  const record = data => {
    try { appendFileSync(startupTrace, JSON.stringify({ at: Date.now(), ...data }) + '\n'); }
    catch {}
  };
  if (process.platform === 'win32') {
    const subjects = new WeakMap();
    const supervisors = new Map();
    const jobs = new Set();
    // execFile uses its own spawn binding; observe the child lifecycle without consuming its pipes.
    const emit = ChildProcess.prototype.emit;
    ChildProcess.prototype.emit = function(event, ...values) {
      try {
        if (event === 'spawn' || event === 'error' && !subjects.has(this)) {
          const args = this.spawnargs ?? [];
          const file = args.indexOf('-File'), spec = args.indexOf('-Spec'), verify = args.indexOf('-Verify');
          if (file >= 0 && typeof args[file + 1] === 'string' && relative(jobScript, args[file + 1]) === '') {
            if (spec >= 0) {
              const launch = JSON.parse(Buffer.from(args[spec + 1], 'base64').toString('utf8'));
              if (Array.isArray(launch.args) && launch.args[0] === '--require' && launch.args[1] === workerPreload) {
                subjects.set(this, 'supervisor');
                if (this.pid) supervisors.set(this.pid, launch.job);
                jobs.add(launch.job);
                this.stdout?.once('data', chunk => {
                  if (chunk.subarray(0, 512).includes('"dfsc_runtime_job"')) {
                    record({ role: 'supervisor', event: 'worker-assigned', pid: this.pid });
                  }
                });
              }
            } else if (verify >= 0 && jobs.has(args[verify + 1])) subjects.set(this, 'verify');
          } else if (args[0] && basename(args[0]).toLowerCase() === 'taskkill.exe'
            && args[1] === '/PID' && supervisors.has(Number(args[2]))) subjects.set(this, 'terminate');
        }
        const role = subjects.get(this);
        if (role && ['spawn', 'exit', 'close', 'error'].includes(event)) {
          const [code, signal] = values;
          record({ role, event, pid: this.pid, code: event === 'error' ? code?.code : code, signal });
          if (role === 'supervisor' && event === 'exit') supervisors.delete(this.pid);
        }
      } catch {}
      return emit.call(this, event, ...values);
    };
  }
  const handle = ipcMain.handle;
  ipcMain.handle = function(channel, handler) {
    if (channel !== 'desktop') return handle.call(this, channel, handler);
    return handle.call(this, channel, (event, method, ...args) => {
      if (method !== 'createDraftSession') return handler(event, method, ...args);
      record({ role: 'draft-ipc', event: 'begin' });
      return handler(event, method, ...args).then(value => {
        record({ role: 'draft-ipc', event: 'resolve' });
        return value;
      }, error => {
        record({ role: 'draft-ipc', event: 'reject' });
        throw error;
      });
    });
  };
}

async function printStartupTrace(stage) {
  const directory = join(profile, 'logs');
  const files = await readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const crashes = await Promise.all(files.filter(file => /^crash-.*\.log$/u.test(file)).sort().slice(-8).map(async file =>
    (await readFile(join(directory, file), 'utf8')).split(/\r?\n/u)
      .filter(line => /^(?:kind|phase|exitCode|signal):/u.test(line)).join(', ')));
  console.error(`Task startup trace (${stage}):`, JSON.stringify({ events: await readRecords(startupTrace), crashes }));
}
async function printWindowsHelperProbes() {
  if (process.platform !== 'win32') return;
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  for (const [label, args] of [
    ['bootstrap', ['-Command', 'exit 0']],
    ['job-query', ['-File', resolve('runtime/windows-runtime-job.ps1'), '-Verify', `Local\\DFSC-${randomUUID()}`]],
  ]) {
    const startedAt = Date.now();
    await new Promise(done => {
      execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args],
        { env, windowsHide: true, timeout: 35000 }, error => {
          console.error('Task fixture PowerShell probe:', {
            label, elapsedMs: Date.now() - startedAt, code: error?.code ?? null, signal: error?.signal ?? null,
          });
          done();
        });
    });
  }
}
const entry = join(profile, 'task-electron-fixture.cjs');
await writeFile(entry, `
  const electron = require('electron');
  if (process.env.DESKTOP_TEST_USER_DATA !== ${JSON.stringify(profile)}) throw new Error('Expected the disposable fixture profile');
  // Playwright selects its basic backend unless this disposable fixture supplies its own D-Bus keyring.
  if (process.platform === 'linux') {
    if (${Boolean(privateKeyring)}) electron.app.commandLine.appendSwitch('password-store', 'gnome-libsecret');
    else electron.safeStorage.setUsePlainTextEncryption(true);
  }
  (${installRuntimeFixturePreload.toString()})(electron, { preload: ${JSON.stringify(workerPreload)}, admin: false });
  (${installTaskStartupTrace.toString()})(electron, ${JSON.stringify({
    startupTrace, jobScript: resolve('runtime/windows-runtime-job.ps1'), workerPreload,
  })});
  require(${JSON.stringify(resolve('dist/main.cjs'))});
`);

const lanes = ['alpha', 'bravo'].map(label => ({ label, prompt: `TASK-WORKTREE-${label}`, bytes: `${label} worktree changed\n` }));
const fixtureErrors = [];
const rendererErrors = [];
let modelRequests = 0;
const responseChunk = (lane, delta, finish_reason = null) => `data: ${JSON.stringify({
  id: lane.prompt, object: 'chat.completion.chunk', model: 'fixture', created: 1,
  choices: [{ index: 0, delta, finish_reason }],
})}\n\n`;
const finish = (lane, response, reason = 'stop') => response.end(responseChunk(lane, {}, reason) + 'data: [DONE]\n\n');
const server = createServer(async (request, response) => {
  try {
    if (request.url?.endsWith('/models')) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'fixture' }] }));
      return;
    }
    modelRequests++;
    const parts = [];
    let size = 0;
    for await (const part of request) {
      size += part.length;
      if (size > 8 * 1024 * 1024) throw new Error('Oversized fixture request');
      parts.push(part);
    }
    const payload = JSON.parse(Buffer.concat(parts));
    const index = payload.messages.findLastIndex(message => message.role === 'user'
      && lanes.some(lane => JSON.stringify(message.content).includes(lane.prompt)));
    assert.notEqual(index, -1, 'only the two normal composer prompts can call the model');
    const lane = lanes.find(item => JSON.stringify(payload.messages[index].content).includes(item.prompt));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const toolResult = payload.messages.slice(index + 1).findLast(message => message.role === 'tool');
    if (toolResult) {
      assert.equal(lane.followup, undefined, 'each accepted prompt has one tool result');
      lane.followup = response;
      response.on('close', () => { lane.followupClosed = true; });
      response.write(responseChunk(lane, { role: 'assistant', content: `${lane.label} edit applied. ` }));
      return;
    }
    assert.equal(lane.opening, undefined, 'the first prompt must not be replayed');
    assert.ok(payload.tools?.some(tool => tool.function.name === 'write_file'), 'the native runtime must expose write_file');
    lane.opening = response;
    response.write(responseChunk(lane, { role: 'assistant', content: `Starting task ${lane.label}. ` }));
  } catch (error) {
    fixtureErrors.push(error.message);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
});

const wait = async (condition, label) => {
  const deadline = Date.now() + 30000;
  do {
    assert.deepEqual(fixtureErrors, []);
    if (await condition()) return;
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${label}`);
};
const state = (page, predicate, label) => waitForSessionFixtureSnapshot(page, predicate, label);
const worktreeTrigger = page => page.locator('.composer-workspace button[aria-haspopup="menu"]');
const chooseWorktree = async (page, isolated) => {
  await worktreeTrigger(page).click();
  await page.getByRole('menuitemradio', { name: isolated ? '独立工作区' : '当前工作区', exact: true }).click();
};
// A host snapshot can reflect the selection before its IPC response is painted.
const worktreeChoice = (page, checked) => worktreeTrigger(page)
  .and(page.locator('button:enabled')).filter({ hasText: checked ? '独立工作区' : '当前工作区' }).waitFor({ timeout: 30000 });
const sessionRow = (page, id) => page.locator(`.session-row[data-reorder-id=${JSON.stringify(id)}]`);
let app;
let appProcess;
let page;
let credentialBackend;
let acceptanceFailed = false;
let phase = 'starting local provider';
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await writeFile(join(runtime, 'config.toml'), [
    'defaultProvider = "fixture"', 'defaultModel = "fixture"', 'permissionPreset = "approve-for-me"',
    '[telemetry]', 'enabled = false', '[mcp_servers.steppage__steppage]', 'enabled = false', '',
  ].join('\n'));
  await writeFile(join(runtime, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'local-task-fixture',
    models: [{ id: 'fixture', name: 'Task worktree fixture', contextWindow: 32768, maxTokens: 2048 }],
  } } }));

  const launch = async () => {
    app = await launchDesktopAcceptance(electron, { args: [entry], env, timeout: 60000 }, { visibleReason });
    appProcess = app.process();
    assert.equal(await realpath(await app.evaluate(({ app }) => app.getPath('userData'))), profile);
    const page = await app.firstWindow();
    if (process.platform === 'linux') {
      credentialBackend = await app.evaluate(({ safeStorage }) => safeStorage.getSelectedStorageBackend());
      if (privateKeyring) assert.equal(credentialBackend, 'gnome_libsecret');
    }
    page.on('pageerror', error => rendererErrors.push(error.message));
    await app.evaluate(({ app, BrowserWindow, shell }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setSize(1280, 900);
      window.showInactive();
      app.taskFixtureReveals = [];
      // Observe the final OS hand-off after the real preload and host validation.
      shell.openPath = async path => { app.taskFixtureReveals.push(path); return ''; };
    });
    await waitForNewSessionButton(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    return page;
  };
  page = await launch();
  const pickProject = async name => {
    await page.locator('.new-session-project-trigger').click();
    const picker = page.getByRole('dialog', { name: '选择项目', exact: true });
    await picker.getByRole('button', { name, exact: true }).click();
  };
  const projectHeading = path => page.getByRole('region', { name: path, exact: true }).locator('.workspace-heading');
  const projectMenu = path => projectHeading(path).getByRole('button', { name: '更多操作', exact: true });
  const manager = () => page.locator('.task-worktree-manager');
  const managerRow = id => manager().locator(`.task-worktree-manager-row[data-session-id=${JSON.stringify(id)}]`);
  const openManager = async (path, captureEntry = false) => {
    await projectHeading(path).hover();
    await projectMenu(path).click();
    const menuItem = page.locator('.sidebar-context[role="menu"]').getByRole('menuitem', { name: '工作树', exact: true });
    if (captureEntry) {
      await menuItem.waitFor();
      try {
        await page.screenshot({ path: 'test-results/task-worktree-manager-entry.png', animations: 'disabled', timeout: 5000 });
      } catch (error) { console.warn(`Supplemental worktree menu screenshot unavailable (${error.name}).`); }
    }
    await menuItem.click();
    await manager().getByRole('heading', { name: '工作树', exact: true }).waitFor();
  };
  const closeManager = () => manager().getByRole('button', { name: '返回会话', exact: true }).click();
  const managerClosed = async path => {
    await manager().waitFor({ state: 'hidden' });
    await projectMenu(path).and(page.locator(':focus')).waitFor();
  };
  const trustRequired = () => page.getByRole('alert').filter({ hasText: '请先通过 /trust 信任此项目，再创建独立工作区。' });

  phase = 'rejecting a registered untrusted project';
  await pickProject('Untrusted fixture project');
  await state(page, value => value.draftId && value.preferences.workspace === untrusted, 'untrusted project draft');
  await worktreeChoice(page, false);
  await chooseWorktree(page, true);
  await trustRequired().waitFor();
  await worktreeChoice(page, false);
  const rejected = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(rejected.runtimeId, undefined);
  assert.equal(rejected.taskWorkspace, undefined);
  assert.deepEqual(rejected.sessions, []);
  assert.equal(git(untrusted, 'worktree', 'list', '--porcelain'), untrustedTrees);
  assert.equal(git(untrusted, 'for-each-ref', '--format=%(refname) %(objectname)'), untrustedRefs);
  await pickProject('Task fixture project');

  phase = 'rejecting trust revoked after draft selection';
  await state(page, value => value.draftId && value.preferences.workspace === project, 'trusted project draft');
  await worktreeChoice(page, false);
  await chooseWorktree(page, true);
  const readyToRevoke = await state(page, value => value.draftTaskWorkspace === true, 'isolated worktree choice before revocation');
  await worktreeChoice(page, true);
  await writeFile(trustFile, '{}');
  const composer = page.getByRole('textbox', { name: '消息', exact: true });
  await composer.fill('TASK-WORKTREE-REVOKED');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await trustRequired().waitFor();
  const revoked = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(revoked.draftId, readyToRevoke.draftId);
  assert.equal(revoked.runtimeId, undefined);
  assert.equal(revoked.taskWorkspace, undefined);
  assert.deepEqual(revoked.sessions, []);
  assert.equal(await composer.evaluate(element => element.value), 'TASK-WORKTREE-REVOKED');
  assert.equal(git(project, 'worktree', 'list', '--porcelain'), sourceTrees);
  assert.equal(git(project, 'for-each-ref', '--format=%(refname) %(objectname)'), sourceRefs);
  await writeFile(trustFile, JSON.stringify({ [project]: true }));
  await chooseWorktree(page, false);
  await state(page, value => value.draftTaskWorkspace === false, 'resetting worktree choice for a normal launch');
  await worktreeChoice(page, false);
  await composer.fill('');

  phase = 'opening two isolated tasks from the project composer';
  let retainedWorktree;
  for (const [index, lane] of lanes.entries()) {
    if (index) await page.getByRole('button', { name: '新建会话', exact: true }).click();
    const draft = await state(page, value => value.draftId && value.preferences.workspace === project, 'normal project draft');
    assert.equal(draft.permissionPreset, 'approve-for-me');
    assert.equal(draft.draftTaskWorkspace, false, 'each new task defaults to its shared project');
    await worktreeChoice(page, false);
    const treesBeforeChoice = git(project, 'worktree', 'list', '--porcelain');
    await chooseWorktree(page, true);
    const chosen = await state(page, value => value.draftId === draft.draftId && value.draftTaskWorkspace === true, 'selected isolated worktree');
    await worktreeChoice(page, true);
    assert.match(await worktreeTrigger(page).evaluate(input =>
      document.getElementById(input.getAttribute('aria-describedby'))?.textContent ?? ''), /未提交的改动不会带入/u);
    assert.equal(chosen.runtimeId, undefined, 'the worktree choice alone launches no runtime');
    assert.equal(git(project, 'worktree', 'list', '--porcelain'), treesBeforeChoice);
    await composer.fill(lane.prompt);
    const send = () => page.getByRole('button', { name: '发送', exact: true }).click();
    if (!index) {
      phase = 'failing just after the first worktree is created';
      await writeFile(failWorker, '');
      const requestsBeforeFailure = modelRequests;
      await send();
      const retainedNotice = page.getByRole('alert').filter({ hasText: '工作区已保留，可在当前草稿重试' });
      await wait(async () => {
        assert.equal(modelRequests, requestsBeforeFailure, 'the fault-injected startup must not reach the model');
        return retainedNotice.isVisible();
      }, 'the retained-worktree retry notice');
      const failed = await page.evaluate(() => window.desktop.snapshot());
      assert.equal(failed.draftId, chosen.draftId);
      assert.equal(failed.runtimeId, undefined);
      assert.equal(failed.taskWorkspace, undefined);
      assert.deepEqual(failed.sessions, []);
      assert.equal(lane.opening, undefined, 'the failed runtime did not call the model');
      assert.equal(await composer.evaluate(element => element.value), lane.prompt);
      const trees = registeredWorktrees();
      assert.equal(trees.length, 2, 'the failure retains the original and exactly one new worktree');
      const canonicalTrees = await Promise.all(trees.map(path => realpath(path)));
      retainedWorktree = canonicalTrees.find(path => path !== project);
      assert.ok(retainedWorktree, 'the retained worktree is distinct from the original');
      const retained = relative(taskRoot, retainedWorktree);
      assert.ok(retained && retained !== '..' && !isAbsolute(retained) && !retained.includes(sep));
      const injected = (await observedWorkerLaunches()).filter(launch => launch.fail);
      assert.equal(injected.length, 1, 'the actual task worker must have hit the injected startup failure once');
      assert.equal(relative(retainedWorktree, await realpath(injected[0].cwd)), '', 'injected worker owns the retained worktree');
      assert.ok((await retainedNotice.textContent()).includes(retainedWorktree), 'the error shows the retained task directory');
      await assertCommittedFiles(retainedWorktree);
      assert.deepEqual(await sourceState(), before);
      await unlink(failWorker);
      phase = 'retrying the first task in its retained worktree';
    }
    await submitColdSessionFixture(page, send);
    await wait(() => Boolean(lane.opening), `${lane.label} provider stream`);
    const running = await state(page, value => value.taskWorkspace && value.state?.sessionId && value.state.isStreaming, 'task runtime and binding');
    assert.equal(running.permissionPreset, 'approve-for-me');
    lane.sessionId = running.state.sessionId;
    lane.runtimeId = running.runtimeId;
    lane.workspace = running.taskWorkspace;
    const { path, branch, project: parent } = lane.workspace;
    const inside = relative(profile, await realpath(path));
    assert.ok(inside && !isAbsolute(inside) && inside !== '..' && !inside.startsWith(`..${sep}`),
      'the fixture worktree stays under the disposable profile');
    assert.equal(parent, project);
    assert.notEqual(path, project);
    if (!index) assert.equal(path, retainedWorktree, 'retry uses the preserved worktree and creates no duplicate');
    assert.equal(running.preferences.workspace, path);
    assert.equal(git(path, 'branch', '--show-current'), branch);
    assert.notEqual(branch, before.branch);
    assert.equal(git(path, 'rev-parse', 'HEAD'), before.head);
    assert.equal(await realpath(git(path, 'rev-parse', '--path-format=absolute', '--git-common-dir')),
      await realpath(git(project, 'rev-parse', '--path-format=absolute', '--git-common-dir')));
    await assertCommittedFiles(path);
  }
  for (const field of ['sessionId', 'runtimeId']) assert.notEqual(lanes[0][field], lanes[1][field]);
  for (const field of ['path', 'branch']) assert.notEqual(lanes[0].workspace[field], lanes[1].workspace[field]);
  assert.equal(git(project, 'worktree', 'list', '--porcelain').split(/\r?\n/u).filter(line => line.startsWith('worktree ')).length, 3);
  await state(page, value => lanes.every(lane => value.runtimes?.some(item =>
    item.runtimeId === lane.runtimeId && item.status === 'running')), 'both native tasks running at once');

  phase = 'reading both concurrently running worktrees from the project menu';
  await openManager(project);
  for (const lane of lanes) {
    await managerRow(lane.sessionId).locator('.task-worktree-manager-activity[data-state="running"]').waitFor();
  }
  await closeManager();
  await managerClosed(project);

  phase = 'editing the original worktree while both tasks await their tool calls';
  assert.deepEqual(await sourceState(), before);
  await writeFile(join(project, shared), concurrentSourceEdit);
  const editedSource = { ...before, files: [concurrentSourceEdit, ...before.files.slice(1)] };
  assert.deepEqual(await sourceState(), editedSource, 'only the original worktree file was edited');
  for (const lane of lanes) await assertCommittedFiles(lane.workspace.path);

  phase = 'relative native writes in the two worktrees';
  for (const lane of lanes) {
    lane.opening.write(responseChunk(lane, { tool_calls: [{ index: 0, id: `${lane.label}-write`, type: 'function',
      function: { name: 'write_file', arguments: JSON.stringify({ path: shared, content: lane.bytes }) },
    }] }));
    finish(lane, lane.opening, 'tool_calls');
  }
  await wait(() => lanes.every(lane => Boolean(lane.followup)), 'two independent native tool results');
  for (const lane of lanes) assert.equal(await content(lane.workspace.path, shared), lane.bytes);
  assert.deepEqual(await sourceState(), editedSource, 'concurrent tool writes preserve the source branch, index and local edit');

  phase = 'stopping one active task without deleting its worktree';
  const [alpha, bravo] = lanes;
  await page.getByRole('button', { name: '停止此轮', exact: true }).click();
  await state(page, value => value.runtimes?.some(item => item.runtimeId === bravo.runtimeId && item.status === 'interrupted')
    && value.runtimes?.some(item => item.runtimeId === alpha.runtimeId && item.status === 'running'), 'only Bravo stopped');
  await wait(() => bravo.followupClosed, 'only Bravo provider response disconnected');
  assert.equal(alpha.followupClosed, undefined);
  for (const lane of lanes) assert.equal(await content(lane.workspace.path, shared), lane.bytes);
  assert.deepEqual(await sourceState(), editedSource);
  finish(alpha, alpha.followup);
  await wait(() => alpha.followupClosed, 'Alpha provider response completed');

  phase = 'restarting and reviewing changes from the restored task';
  await closeDesktopFixtureAndWait(app);
  app = undefined;
  assert.deepEqual(await sourceState(), editedSource);
  for (const lane of lanes) {
    assert.equal(await content(lane.workspace.path, shared), lane.bytes);
    assert.equal(git(lane.workspace.path, 'branch', '--show-current'), lane.workspace.branch);
  }
  let replacedWorktreeRejected;
  if (process.platform === 'linux') {
    phase = 'refusing a replaced worktree on cold sidebar reopen';
    const path = alpha.workspace.path;
    const saved = join(profile, 'alpha-worktree-before-replacement');
    const launchesBefore = await readFile(workerLaunches, 'utf8');
    const launchedDirectories = (await observedWorkerLaunches()).map(launch => launch.cwd);
    assert.ok(lanes.every(lane => launchedDirectories.includes(lane.workspace.path)), 'recording observes the actual task workers');
    const requestsBefore = modelRequests;
    await rename(path, saved);
    try {
      await symlink(untrusted, path, 'dir');
      try {
        assert.equal(await realpath(path), untrusted);
        page = await launch();
        await sessionRow(page, alpha.sessionId).locator('button').first().click();
        await page.getByText('运行时未连接 · 模型未就绪', { exact: true }).waitFor();
        const rejected = await page.evaluate(() => window.desktop.snapshot());
        assert.equal(rejected.runtimeId, undefined);
        assert.equal(rejected.taskWorkspace, undefined);
        assert.equal(rejected.runtimes.length, 0);
        assert.notEqual(rejected.preferences.workspace, untrusted);
        assert.equal(rejected.sessions.find(session => session.id === alpha.sessionId).cwd, path);
        assert.equal(await readFile(workerLaunches, 'utf8'), launchesBefore, 'reopen must refuse before spawning a worker');
        assert.equal(modelRequests, requestsBefore, 'reopen must not call the model');
        assert.equal(await page.locator('.task-worktree').count(), 0);
        assert.equal(await content(untrusted, shared), 'checked-in base\n');
        replacedWorktreeRejected = true;
      } finally { await unlink(path); }
    } finally { await rename(saved, path); }
  } else page = await launch();

  phase = 'reopening the verified task directories and their diffs';
  await state(page, value => lanes.every(lane => value.sessions.some(session =>
    session.id === lane.sessionId && session.cwd === lane.workspace.path && session.workspacePath === project)),
  'both restored tasks grouped under the original project');
  await mkdir('test-results', { recursive: true });
  let screenshotCaptured = false;
  for (const lane of lanes) {
    await sessionRow(page, lane.sessionId).locator('button').first().click();
    const restored = await state(page, value => value.state?.sessionId === lane.sessionId && value.taskWorkspace, 'restored task workspace');
    assert.deepEqual(restored.taskWorkspace, lane.workspace);
    assert.equal(restored.preferences.workspace, lane.workspace.path);
    assert.equal(await content(lane.workspace.path, shared), lane.bytes);
    const details = page.locator('.task-worktree');
    await details.getByText('任务工作区', { exact: true }).click();
    const directory = details.getByText(lane.workspace.path, { exact: true });
    await directory.waitFor();
    await details.getByText(lane.workspace.branch, { exact: true }).waitFor();
    await details.getByRole('button', { name: '打开工作区目录', exact: true }).click();
    await wait(async () => (await app.evaluate(({ app }) => app.taskFixtureReveals)).at(-1) === lane.workspace.path, 'actual directory handed to Electron shell');
    await details.getByRole('button', { name: '查看变更', exact: true }).click();
    const review = page.getByRole('complementary', { name: '变更', exact: true });
    const file = review.getByRole('button', { name: `预览变更 ${shared}`, exact: true });
    await review.getByText(lane.workspace.branch, { exact: true }).waitFor();
    await file.click();
    await review.getByText(lane.bytes.trim(), { exact: false }).waitFor();
    const pathLayout = await directory.evaluate(element => {
      const review = document.getElementById('review-panel').getBoundingClientRect();
      const details = element.closest('.task-worktree-content').getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(element);
      return { reviewLeft: review.left, detailsTop: details.top, detailsBottom: details.bottom,
        text: Array.from(range.getClientRects(), ({ right, top, bottom, width }) => ({ right, top, bottom, width })) };
    });
    assert.ok(pathLayout.text.length > 0 && pathLayout.text.every(rect => rect.width > 0
      && rect.right <= pathLayout.reviewLeft + 1 && rect.top >= pathLayout.detailsTop - 1 && rect.bottom <= pathLayout.detailsBottom + 1),
    `Every line of the worktree folder remains visible beside the open diff panel: ${JSON.stringify(pathLayout)}`);
    assert.equal(await review.getByText(originalShared.trim(), { exact: false }).count(), 0);
    assert.equal(await review.getByText(concurrentSourceEdit.trim(), { exact: false }).count(), 0);
    assert.equal(await review.getByText(lanes.find(peer => peer !== lane).bytes.trim(), { exact: false }).count(), 0);
    assert.equal(await review.getByRole('button', { name: '预览变更 staged.txt', exact: true }).count(), 0);
    if (lane === bravo) {
      try {
        await page.screenshot({ path: 'test-results/task-workspaces-review.png', animations: 'disabled', timeout: 5000 });
        screenshotCaptured = true;
      } catch (error) { console.warn(`Supplemental task screenshot unavailable (${error.name}).`); }
    }
    await review.getByRole('button', { name: '关闭变更', exact: true }).click();
  }

  phase = 'checking project manager scope, dirty files and unique commits';
  git(alpha.workspace.path, 'add', '--', shared);
  git(alpha.workspace.path, '-c', 'user.name=Task Fixture', '-c', 'user.email=task-fixture@example.invalid',
    'commit', '-m', 'Alpha unique task commit');
  const extra = 'manager-untracked.txt';
  await writeFile(join(alpha.workspace.path, extra), 'alpha untracked after the commit\n');
  const gitState = async (cwd, files) => ({
    head: git(cwd, 'rev-parse', 'HEAD'),
    branch: git(cwd, 'branch', '--show-current'),
    headFile: await readFile(git(cwd, 'rev-parse', '--path-format=absolute', '--git-path', 'HEAD')),
    index: await readFile(git(cwd, 'rev-parse', '--path-format=absolute', '--git-path', 'index')),
    status: gitBytes(cwd, 'status', '--porcelain=v1', '-z'),
    files: await Promise.all(files.map(file => readFile(join(cwd, file)))),
  });
  const managerGitState = () => Promise.all([
    ...[project, untrusted].map(async path => ({
      refs: gitBytes(path, 'for-each-ref', '--format=%(refname) %(objectname)'),
      worktrees: gitBytes(path, 'worktree', 'list', '--porcelain'),
      checkout: await gitState(path, path === project ? originalFiles : [shared, 'staged.txt']),
    })),
    gitState(alpha.workspace.path, [shared, 'staged.txt', extra]),
    gitState(bravo.workspace.path, [shared, 'staged.txt']),
    readFile(join(taskRoot, '.session-bindings.json')),
  ]);
  const gitBeforeManager = await managerGitState();
  const newProjectDraft = async () => {
    await projectHeading(project).hover();
    await projectHeading(project).getByRole('button', { name: '在 Task fixture project 新建会话', exact: true }).click();
    return state(page, value => value.draftId && value.preferences.workspace === project, 'project draft for manager navigation');
  };
  const managerDraft = await newProjectDraft();
  const draftComposer = page.getByRole('textbox', { name: '消息', exact: true });
  const draftText = 'Unsent draft retained by the worktree manager';
  await draftComposer.fill(draftText);
  const requestsBeforeManager = modelRequests;
  const inventory = path => page.evaluate(project => window.desktop.projectTaskWorktrees(project), path);
  const assertDraftReturned = async path => {
    await managerClosed(path);
    await state(page, value => value.draftId === managerDraft.draftId && value.preferences.workspace === project,
      'the same draft after closing the worktree manager');
    await draftComposer.waitFor();
    assert.equal(await draftComposer.evaluate(element => element.value), draftText);
  };

  await openManager(project, true);
  const rows = manager().locator('.task-worktree-manager-row');
  for (const [lane, uniqueCommits] of [[alpha, 1], [bravo, 0]]) {
    const row = managerRow(lane.sessionId);
    await row.getByText(lane.workspace.branch, { exact: true }).waitFor();
    await row.getByText(lane.workspace.path, { exact: true }).waitFor();
    const gitStatus = row.locator('.task-worktree-manager-git[data-state="dirty"]');
    await gitStatus.getByText('有未提交改动', { exact: true }).waitFor();
    await gitStatus.getByText(`${uniqueCommits} 个提交不在项目 HEAD`, { exact: true }).waitFor();
    assert.equal(await row.locator('.task-worktree-manager-open-session').isEnabled(), true);
  }
  assert.equal(await rows.count(), 2);
  const items = await inventory(project);
  assert.deepEqual(items.map(item => item.sessionId).sort(), lanes.map(lane => lane.sessionId).sort());
  for (const [lane, uniqueCommits] of [[alpha, 1], [bravo, 0]]) {
    const item = items.find(item => item.sessionId === lane.sessionId);
    assert.equal(item.path, lane.workspace.path);
    assert.equal(item.branch, lane.workspace.branch);
    assert.equal(item.session, 'available');
    assert.deepEqual(item.git, { state: 'ready', dirty: true, uniqueCommits });
  }
  await manager().locator('.task-worktree-manager-refresh').click();
  await manager().locator('.task-worktree-manager-refresh:not([aria-disabled="true"])').waitFor();
  assert.equal(await rows.count(), 2);
  assert.equal(await manager().locator('.task-worktree-manager-error').count(), 0);
  await page.mouse.move(8, 8);
  await page.screenshot({ path: 'test-results/task-worktree-manager.png', animations: 'disabled', timeout: 5000 });

  phase = 'revealing a verified task path without changing the draft';
  const revealedFolders = () => app.evaluate(({ app }) => app.taskFixtureReveals);
  const priorReveals = await revealedFolders();
  await assert.rejects(page.evaluate(({ project, sessionId }) => window.desktop.openProjectTaskWorktreeFolder(project, sessionId),
    { project: untrusted, sessionId: alpha.sessionId }));
  assert.deepEqual(await revealedFolders(), priorReveals, 'A different project cannot reveal this task path');
  await managerRow(alpha.sessionId).locator('.task-worktree-manager-open-folder').click();
  await wait(async () => (await revealedFolders()).length > priorReveals.length, 'manager folder handed to Electron shell');
  assert.deepEqual(await revealedFolders(), [...priorReveals, alpha.workspace.path]);
  await closeManager();
  await assertDraftReturned(project);

  phase = 'returning the original draft and focus from an empty project manager';
  await openManager(untrusted);
  await manager().locator('.task-worktree-manager-empty').waitFor();
  assert.equal(await rows.count(), 0);
  assert.deepEqual(await inventory(untrusted), []);
  await page.keyboard.press('Escape');
  await assertDraftReturned(untrusted);

  const openBravoFromManager = async () => {
    const openSession = managerRow(bravo.sessionId).locator('.task-worktree-manager-open-session');
    assert.equal(await openSession.isEnabled(), true);
    await openSession.click();
    await manager().waitFor({ state: 'hidden' });
    const opened = await state(page, value => value.state?.sessionId === bravo.sessionId && value.taskWorkspace,
      'Bravo session selected from the worktree manager');
    assert.deepEqual(opened.taskWorkspace, bravo.workspace);
  };
  phase = 'opening the existing Bravo conversation without any Git write';
  await openManager(project);
  await openBravoFromManager();

  phase = 'opening the existing Bravo conversation when the project HEAD is unavailable';
  await newProjectDraft();
  const projectHeadRef = git(project, 'symbolic-ref', '--quiet', 'HEAD');
  const bravoHead = git(bravo.workspace.path, 'rev-parse', '--verify', 'HEAD^{commit}');
  try {
    git(project, 'symbolic-ref', 'HEAD', `refs/heads/dfsc-fixture-unborn-${randomUUID()}`);
    assert.throws(() => git(project, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}'), { status: 1 });
    assert.equal(git(bravo.workspace.path, 'rev-parse', '--verify', 'HEAD^{commit}'), bravoHead);
    await openManager(project);
    await managerRow(bravo.sessionId).locator('.task-worktree-manager-git[data-state="unavailable"]')
      .getByText('Git 状态不可用', { exact: true }).waitFor();
    const unavailable = (await inventory(project)).find(item => item.sessionId === bravo.sessionId);
    assert.equal(unavailable?.session, 'available');
    assert.deepEqual(unavailable.git, { state: 'unavailable' });
    await openBravoFromManager();
  } finally {
    git(project, 'symbolic-ref', 'HEAD', projectHeadRef);
  }
  assert.deepEqual(await managerGitState(), gitBeforeManager, 'Inventory, refresh, reveal and navigation must preserve Git and checkout data');
  assert.equal(modelRequests, requestsBeforeManager, 'Manager actions must not prompt the model');

  assert.deepEqual(await sourceState(), editedSource);
  assert.deepEqual(rendererErrors, []);
  assert.deepEqual(fixtureErrors, []);
  const runtimeManifest = JSON.parse(await readFile('runtime/manifest.json', 'utf8'));
  await writeFile('test-results/task-workspaces.json', JSON.stringify({
    electron: true, platform: process.platform, arch: process.arch, model: 'loopback fixture', credentialBackend,
    runtimeCommit: runtimeManifest.commit, concurrentlyRunning: true, sourcePreserved: true,
    committedBaselineVerified: true, simultaneousSourceEditPreserved: true,
    failedStartupInjected: true, failedStartupRetryReusedWorktree: true, retainedWorktreeErrorShowsPath: true,
    untrustedRejected: true, revokedTrustRejected: true, restoredTaskWorktrees: true, actualFolderReveal: true, taskDiffsVerified: true,
    managerProjectScope: true, managerActivity: true, managerDirtyAndUniqueCommits: true, managerDraftAndFocusRestored: true,
    managerFolderAndSessionOpened: true, managerSessionWhenGitUnavailable: true, managerReadOnly: true,
    replacedWorktreeRejected, directoryTextVisibleBesideReview: true, screenshotCaptured,
    tasks: lanes.map(lane => ({ label: lane.label, id: lane.sessionId, ...lane.workspace })),
  }, null, 2) + '\n');
  console.log('Task worktree acceptance passed: committed baselines, concurrent native edits, stop/restart retention, and read-only worktree management.');
  if (replacedWorktreeRejected) console.log('Cold sidebar reopen rejected the replaced worktree before spawning a worker or calling the model.');
} catch (error) {
  acceptanceFailed = true;
  console.error(`Task worktree acceptance failed during ${phase}.`, { fixtureErrors, rendererErrors, modelRequests }, error);
  try {
    await printStartupTrace('assertion failure');
    console.error('Task worktree fixture diagnostics:', {
      worktrees: registeredWorktrees(), workerLaunches: await observedWorkerLaunches(),
      alerts: page && !page.isClosed() ? await page.getByRole('alert').allTextContents() : [],
    });
    if (page && !page.isClosed()) {
      await mkdir('test-results', { recursive: true });
      await page.screenshot({ path: 'test-results/task-workspaces-failure.png', animations: 'disabled', timeout: 5000 });
    }
  } catch (diagnosticsError) { console.warn('Task worktree fixture diagnostics incomplete.', diagnosticsError); }
  throw error;
} finally {
  try {
    if (app && appProcess?.exitCode === null && appProcess.signalCode === null) await closeDesktopFixtureAndWait(app);
  } catch (error) {
    if (!acceptanceFailed) throw error;
    console.error('The failed Electron fixture could not be closed.', error);
  }
  finally {
    if (acceptanceFailed) {
      await printStartupTrace('after shutdown').catch(error => console.warn('Task startup trace unavailable.', error));
      await printWindowsHelperProbes();
    }
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
