import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { assertFocusVisible } from './assert-focus-visible.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { fixtureRuntimeChildren } from './fixture-runtime-children.mjs';
import { submitColdSessionFixture, waitForNewSessionButton, waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { mkdtemp } from './test-profile.mjs';

const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-project-sources-')));
const profile = join(root, 'profile');
const runtime = join(profile, 'step-runtime');
const primary = join(root, 'shop-client');
const extra = join(root, 'backend-service-with-a-long-folder-name-for-layout');
const other = join(root, 'another-project');
const output = resolve('test-results/output/playwright/project-source-folders');
const marker = 'Desktop project source folders (JSON paths): ';
const ownRules = 'PRIMARY_ONLY_INSTRUCTIONS_FIXTURE';
const extraRules = 'EXTRA_ONLY_INSTRUCTIONS_FIXTURE';
const ownFile = 'FILE_FROM_PROJECT_CLIENT';
const extraFile = 'FILE_FROM_PROJECT_BACKEND';
const text = message => typeof message?.content === 'string' ? message.content
  : message?.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? '';
await mkdir(join(runtime, 'agent'), { recursive: true });
for (const directory of [primary, extra, other]) {
  await mkdir(directory);
  execFileSync('git', ['init', '-q', directory], { windowsHide: true });
}
await mkdir(output, { recursive: true });
await writeFile(join(primary, 'client.txt'), ownFile);
await writeFile(join(extra, 'backend.txt'), extraFile);
await writeFile(join(primary, 'AGENTS.md'), ownRules);
await writeFile(join(extra, 'AGENTS.md'), extraRules);
const trustFile = join(runtime, 'agent', 'trust.json');
await writeFile(trustFile, JSON.stringify({ [primary]: true }));
await writeFile(join(runtime, 'config.toml'), [
  'defaultProvider = "fixture"', 'defaultModel = "fixture"', 'permissionPreset = "ask"',
  '[telemetry]', 'enabled = false', '[mcp_servers.steppage__steppage]', 'enabled = false', '',
].join('\n'));
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  language: 'zh', theme: 'dark', workspaces: [primary, other], workspace: primary, autoCheckUpdates: false,
  autoGenerateSessionTitles: false,
}));

let resumeHeld;
const held = new Promise(resolve => { resumeHeld = resolve; });
const traffic = [];
let providerFailure;
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.url, '/v1/chat/completions');
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const inputs = body.messages.map(text);
    const index = inputs.findLastIndex(value => /SOURCE-(HOLD|READ|CRON|NEW|REMOVED|OTHER)/.test(value));
    const tag = inputs[index]?.match(/SOURCE-(HOLD|READ|CRON|NEW|REMOVED|OTHER)/)?.[0];
    assert.ok(tag, 'Fixture reached the provider without a recognized input');
    if (tag !== 'SOURCE-CRON') assert.equal(inputs[index], tag, 'The user input is not rewritten');
    const notes = inputs.flatMap(value => value.split('\n').filter(line => line.startsWith(marker)));
    const sources = notes.flatMap(line => JSON.parse(line.slice(marker.length)));
    const toolResults = body.messages.slice(index + 1).filter(message => message.role === 'tool').map(text);
    traffic.push({ tag, sources, toolResults, instructions: inputs.filter((_, i) => body.messages[i].role === 'system').join('\n') });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta, finish_reason = null) => response.write(`data: ${JSON.stringify({
      id: 'project-source-fixture', object: 'chat.completion.chunk', created: 1, model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`);
    send({ role: 'assistant', content: '' });
    if (tag === 'SOURCE-HOLD') { send({ content: 'Holding the original turn. ' }); await held; }
    if (tag === 'SOURCE-READ' && !toolResults.length) {
      assert.deepEqual(sources, [extra]);
      assert.ok(body.tools?.some(tool => tool.function?.name === 'read_file'), 'Uses the pinned native file tool');
      send({ tool_calls: ['client.txt', join(sources[0], 'backend.txt')].map((path, index) => ({
        index, id: `fixture-read-${index}`, type: 'function',
        function: { name: 'read_file', arguments: JSON.stringify({ path }) },
      })) });
      send({}, 'tool_calls');
    } else {
      if (tag === 'SOURCE-READ') {
        assert.ok(toolResults.some(value => value.includes(ownFile)), 'The relative file was read from the original cwd');
        assert.ok(toolResults.some(value => value.includes(extraFile)), 'The absolute file was read from the added source');
      }
      send({ content: `${tag}-DONE` }); send({}, 'stop');
    }
    response.end('data: [DONE]\n\n');
  } catch (error) {
    providerFailure ??= error;
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
await writeFile(join(runtime, 'models.json'), JSON.stringify({ providers: { fixture: {
  baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'project-source-fixture',
  models: [{ id: 'fixture', name: 'Project source fixture', contextWindow: 32768, maxTokens: 2048 }],
} } }));

const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const pageErrors = [];
let app, page, phase;
async function launch() {
  const desktop = resolve(import.meta.dirname, '..');
  const executablePath = process.env.DESKTOP_VERIFY_EXE;
  app = await electron.launch({
    ...(executablePath ? { executablePath } : { args: [desktop] }),
    cwd: process.env.DESKTOP_VERIFY_CWD ?? desktop, env, timeout: 60000,
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  page = await app.firstWindow();
  page.on('pageerror', error => pageErrors.push(error.message));
  await app.evaluate(({ BrowserWindow, dialog }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
    dialog.showOpenDialog = async (_window, options) => {
      if (!options.properties?.includes('openDirectory')) throw new Error('Expected a native directory picker');
      const folder = globalThis.projectSourceFixtureSelection;
      return folder ? { canceled: false, filePaths: [folder] } : { canceled: true, filePaths: [] };
    };
  });
  await waitForNewSessionButton(page);
}
const snapshot = () => page.evaluate(() => window.desktop.snapshot());
const start = workspace => page.evaluate(async project => {
  const { draftId } = await window.desktop.beginSession(project);
  return window.desktop.createDraftSession(draftId);
}, workspace);
const submit = message => page.evaluate(message => window.desktop.command('prompt', { message }), message);
const done = tag => waitForSessionFixtureSnapshot(page, state => {
  if (providerFailure) throw providerFailure;
  return !state.state?.isStreaming && state.messages.some(message => message.role === 'assistant' && text(message).includes(`${tag}-DONE`));
}, `settled ${tag}`);
const list = tag => traffic.filter(entry => entry.tag === tag);
const group = name => page.locator('.workspace-group').filter({ has: page.getByRole('button', { name, exact: true }) });
const editor = () => page.getByRole('dialog', { name: '编辑项目', exact: true });
const save = () => editor().getByRole('button', { name: '保存', exact: true });
const add = () => editor().getByRole('button', { name: '添加文件夹…', exact: true });
const line = path => editor().getByRole('listitem').filter({ hasText: path });
const pick = async path => {
  await app.evaluate((_electron, path) => { globalThis.projectSourceFixtureSelection = path; }, path);
  await add().click();
  await page.waitForFunction(() => document.querySelector('.project-sources-dialog')?.getAttribute('aria-busy') === 'false');
};
const openEditor = async (name = 'shop-client', rightClick = false) => {
  const heading = group(name).locator('.workspace-heading');
  if (!rightClick) await heading.hover();
  const trigger = rightClick ? heading.getByRole('button', { name, exact: true })
    : heading.getByRole('button', { name: '更多操作' });
  await trigger.click(rightClick ? { button: 'right' } : undefined);
  await page.getByRole('menuitem', { name: '编辑项目…' }).click();
  await editor().waitFor();
  await page.waitForFunction(() => document.querySelector('.project-sources-dialog')?.getAttribute('aria-busy') === 'false');
  return trigger;
};
const commit = async () => {
  await save().click();
  await editor().waitFor({ state: 'hidden' });
};
const setTheme = async theme => {
  await page.evaluate(theme => window.desktop.preferences({ theme }), theme);
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
};
const resize = async size => {
  const [width] = await app.evaluate(({ BrowserWindow }, size) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setSize(...size); return window.getContentSize();
  }, size);
  await page.waitForFunction(width => innerWidth === width, width);
};
const row = (projectName, id) => group(projectName).locator(`[data-reorder-id="${id}"]`);
const sendFromSidebar = async (projectName, message) => {
  const heading = group(projectName).locator('.workspace-heading');
  await heading.hover();
  await heading.getByRole('button', { name: `在 ${projectName} 新建会话`, exact: true }).click();
  await page.locator('.new-session').waitFor();
  const input = page.getByRole('textbox', { name: '消息', exact: true });
  await input.fill(message);
  await submitColdSessionFixture(page, () => input.press('Enter'));
  return done(message);
};
const disk = async () => JSON.parse(await readFile(join(profile, 'preferences.json'), 'utf8'));

try {
  phase = 'initial local turn';
  await launch();
  const first = await start(primary);
  const sessionId = first.state.sessionId;
  await page.reload();
  await waitForSessionFixtureTools(page, first.runtimeId);
  assert.equal(first.permissionPreset, 'ask');
  await submit('SOURCE-HOLD');
  await waitForSessionFixtureSnapshot(page, state => state.state?.isStreaming && list('SOURCE-HOLD').length === 1, 'held provider stream');
  const pid = await app.evaluate(() => process.pid);
  const children = fixtureRuntimeChildren(pid).sort((a, b) => a - b);
  assert.ok(children.length >= 1);

  phase = 'folder editor and save during streaming';
  const trigger = await openEditor(undefined, true);
  assert.equal(await save().isDisabled(), true);
  assert.equal(await editor().getByRole('button', { name: '取消', exact: true }).evaluate(button => button === document.activeElement), true);
  await pick(null);
  assert.equal(await save().isDisabled(), true);
  await pick(profile);
  await editor().getByRole('alert').filter({ hasText: '不能添加应用数据' }).waitFor();
  await pick(primary);
  await editor().getByRole('alert').filter({ hasText: '已经在列表里' }).waitFor();
  await pick(extra);
  await line(extra).waitFor();
  await assertFocusVisible(page, line(extra).getByRole('button', { name: /^设为主目录/ }), 'dark source row');
  await page.screenshot({ path: join(output, 'dark.png'), animations: 'disabled' });
  await setTheme('light');
  await resize([650, 550]);
  await assertFocusVisible(page, line(extra).getByRole('button', { name: /^移除源文件夹/ }), 'narrow light source row');
  assert.equal(await editor().evaluate(element => element.scrollWidth <= element.clientWidth), true);
  await page.screenshot({ path: join(output, 'light-narrow.png'), animations: 'disabled' });
  await resize([1320, 880]);
  await commit();
  await page.waitForFunction(() => document.activeElement?.matches('.workspace-toggle'));
  assert.equal(await trigger.evaluate(button => document.activeElement === button), true);
  const stillRunning = await snapshot();
  assert.equal(stillRunning.runtimeId, first.runtimeId);
  assert.equal(stillRunning.state.sessionId, sessionId);
  assert.equal(stillRunning.state.isStreaming, true);
  assert.equal(stillRunning.permissionPreset, 'ask');
  assert.deepEqual(fixtureRuntimeChildren(pid).sort((a, b) => a - b), children);
  assert.deepEqual(list('SOURCE-HOLD')[0].sources, []);
  resumeHeld();
  await done('SOURCE-HOLD');

  phase = 'real reads and approval boundary';
  await submit('SOURCE-READ');
  const read = await done('SOURCE-READ');
  assert.equal(read.runtimeId, first.runtimeId);
  assert.equal(read.preferences.workspace, primary);
  assert.equal(read.projectPath, primary);
  assert.deepEqual(read.messages.filter(message => message.role === 'user').map(text), ['SOURCE-HOLD', 'SOURCE-READ']);
  assert.equal(JSON.stringify(read.messages).includes(marker), false);
  assert.ok(list('SOURCE-READ').every(entry => entry.instructions.includes(ownRules) && !entry.instructions.includes(extraRules)));
  assert.deepEqual(JSON.parse(await readFile(trustFile, 'utf8')), { [primary]: true });
  await row('shop-client', sessionId).waitFor();
  await page.locator('.right-tool-rail').getByRole('button', { name: '上下文', exact: true }).click();
  await page.getByRole('tab', { name: '状态', exact: true }).click();
  const details = page.getByRole('complementary', { name: '上下文', exact: true });
  await details.getByText('附加源文件夹', { exact: true }).waitFor();
  await details.getByText(extra, { exact: true }).waitFor();
  await details.getByText(primary, { exact: true }).waitFor();
  await details.getByRole('button', { name: '关闭上下文', exact: true }).click();

  phase = 'stale editor, conflicting primary, and promotion';
  const edit = () => page.evaluate(project => window.desktop.editProjectSources(project), primary);
  const stale = await edit(), latest = await edit();
  const persist = (editId, folders) => page.evaluate(({ editId, folders }) => window.desktop.saveProjectSources(editId, folders), { editId, folders });
  await assert.rejects(persist(stale.editId, stale.folders), /project-folders:changed/);
  await assert.rejects(persist(latest.editId, { primary: other, additional: [] }), /project-folders:unselected/);
  await openEditor();
  await pick(other);
  await line(other).getByRole('button', { name: /^设为主目录/ }).click();
  await save().click();
  await editor().getByRole('alert').filter({ hasText: '另一个项目' }).waitFor();
  await page.keyboard.press('Escape');
  await editor().waitFor({ state: 'hidden' });
  await openEditor();
  assert.equal(await line(other).count(), 0, 'Cancel discards even newly selected paths');
  await line(extra).getByRole('button', { name: /^设为主目录/ }).click();
  await commit();
  assert.equal((await snapshot()).preferences.workspace, primary);
  assert.equal((await snapshot()).projectPath, primary);
  assert.equal((await disk()).workspaceSessionRedirects?.[sessionId], undefined);

  phase = 'Cron retains its real execution directory and does not receive source context';
  await page.evaluate(({ runtimeId, sessionId }) => window.desktop.cronCreate({
    runtimeId, expectedSessionId: sessionId, cron: '* * * * *', runAt: Date.now() + 7000, prompt: 'SOURCE-CRON',
    durable: true, recurring: false,
  }), { runtimeId: first.runtimeId, sessionId });
  const overview = await page.evaluate(() => window.desktop.cronList());
  const job = overview.tasks.find(task => task.prompt === 'SOURCE-CRON');
  assert.equal(job?.workspace, primary);
  assert.equal(job?.association?.sessionId, sessionId);
  const fired = await done('SOURCE-CRON');
  assert.equal(fired.runtimeId, first.runtimeId);
  assert.deepEqual(list('SOURCE-CRON').flatMap(entry => entry.sources), []);

  phase = 'new session and cold reopen';
  const next = await sendFromSidebar('shop-client', 'SOURCE-NEW');
  const nextId = next.state.sessionId;
  assert.notEqual(nextId, sessionId);
  assert.equal(next.preferences.workspace, extra);
  assert.equal(next.projectPath, primary);
  assert.deepEqual(list('SOURCE-NEW')[0].sources, [primary]);
  await row('shop-client', nextId).waitFor();
  assert.equal(await page.getByRole('button', { name: 'backend-service-with-a-long-folder-name-for-layout', exact: true }).count(), 0);
  await closeDesktopFixtureAndWait(app);
  app = undefined;
  await launch();
  await row('shop-client', sessionId).locator('button').first().click();
  const old = await waitForSessionFixtureSnapshot(page, state => state.state?.sessionId === sessionId, 'old conversation reopens cold');
  assert.equal(old.preferences.workspace, primary);
  assert.equal(old.projectPath, primary);
  await row('shop-client', nextId).locator('button').first().click();
  const reopened = await waitForSessionFixtureSnapshot(page, state => state.state?.sessionId === nextId, 'new conversation reopens cold');
  assert.equal(reopened.preferences.workspace, extra);
  assert.equal(reopened.projectPath, primary);

  phase = 'unrelated project isolation with the source still configured';
  const unrelated = await sendFromSidebar('another-project', 'SOURCE-OTHER');
  assert.equal(unrelated.projectPath, other);
  assert.deepEqual(list('SOURCE-OTHER')[0].sources, []);

  phase = 'removal from the original project';
  await row('shop-client', nextId).locator('button').first().click();
  const returned = await waitForSessionFixtureSnapshot(page, state => state.state?.sessionId === nextId, 'original project is active');
  await openEditor();
  await line(primary).getByRole('button', { name: /^移除源文件夹/ }).click();
  await commit();
  await waitForSessionFixtureTools(page, returned.runtimeId);
  await submit('SOURCE-REMOVED');
  await done('SOURCE-REMOVED');
  assert.deepEqual(list('SOURCE-REMOVED')[0].sources, []);
  assert.deepEqual(pageErrors, []);
  assert.equal(providerFailure, undefined);
  console.log('Project source folders passed: native picker, save during a held stream, real file reads, focus and layouts, promotion, Cron, cold reopen, removal, and isolation.');
} catch (error) {
  console.error('Project source folder acceptance failed:', phase, providerFailure ?? error);
  await page?.screenshot({ path: join(output, 'failure.png'), animations: 'disabled', timeout: 5000 }).catch(() => {});
  throw error;
} finally {
  resumeHeld();
  try { if (app) await closeDesktopFixtureAndWait(app); }
  finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
