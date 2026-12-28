import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';
import { waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { assertFocusVisible } from './assert-focus-visible.mjs';

const scratch = await mkdtemp(join(tmpdir(), 'dfsc-runtime-tasks-ui-'));
const profile = join(scratch, 'profile');
const release = join(scratch, 'release');
const held = Promise.withResolvers();
let app, calls = 0, replyHeld = false;
const server = createServer(async (req, res) => {
  if (req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer synthetic' || ++calls > 2) {
    res.writeHead(400).end();
    return;
  }
  for await (const _ of req) { /* drain fixture request */ }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
    id: 'fixture', object: 'chat.completion.chunk', model: 'fixture',
    choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`);
  send({ role: 'assistant', content: '' });
  if (calls === 1) {
    const child = `const fs=require("node:fs");setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)}))process.exit(0)},100);setTimeout(()=>process.exit(1),90000)`;
    const command = `"${process.execPath.replaceAll('\\', '/')}" -e 'eval(Buffer.from("${Buffer.from(child).toString('base64')}","base64").toString())'`;
    send({ tool_calls: [{ index: 0, id: 'fixture-task', type: 'function', function: {
      name: 'run_command', arguments: JSON.stringify({ command, run_in_background: true }),
    } }] });
    send({}, 'tool_calls');
  } else {
    replyHeld = true;
    await held.promise;
    send({ content: 'Fixture task started.' });
    send({}, 'stop');
  }
  res.end('data: [DONE]\n\n');
});

async function assertVisibleBounds(locator, label) {
  const geometry = await locator.evaluate(element => {
    const rect = element.getBoundingClientRect();
    let clipped = rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight;
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (!/(auto|scroll|hidden|clip)/.test(`${style.overflowX} ${style.overflowY}`)) continue;
      const box = parent.getBoundingClientRect();
      if (rect.left < box.left || rect.right > box.right || rect.top < box.top || rect.bottom > box.bottom) clipped = true;
    }
    return { clipped, width: rect.width, height: rect.height };
  });
  assert.ok(geometry.width > 0 && geometry.height > 0 && !geometry.clipped, `${label}: ${JSON.stringify(geometry)}`);
}

try {
  console.log('Preparing isolated UI fixture.');
  const local = join(scratch, 'AppData/Local'), roaming = join(scratch, 'AppData/Roaming');
  for (const path of [join(profile, 'step-runtime'), local, roaming]) await mkdir(path, { recursive: true });
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'zh', workspaces: [] }));
  await writeFile(join(profile, 'step-runtime/config.toml'),
    'permissionPreset = "approve-for-me"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  console.log('Starting background Electron.');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles(?:\(x86\))?|programw6432|processor_architecture)$/i.test(key)));
  Object.assign(env, { DESKTOP_TEST_USER_DATA: profile, HOME: scratch,
    LOCALAPPDATA: local, APPDATA: roaming, TMP: scratch, TEMP: scratch,
    HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1' });
  const executablePath = process.env.DESKTOP_VERIFY_EXE;
  app = await launchDesktopAcceptance(electron, { executablePath, env, timeout: 60000,
    ...(!executablePath && { cwd: resolve('test-results/acceptance-cli-task-jobs') }),
    args: [...(executablePath ? [] : [resolve('.')]), '--disable-background-networking', '--proxy-server=http://127.0.0.1:9'] });
  const page = await app.firstWindow();
  console.log('Electron launched; preparing provider.');
  await page.waitForFunction(() => Boolean(window.desktop));
  const wait = (predicate, label) => waitForSessionFixtureSnapshot(page, predicate, label);
  const provider = {
    id: 'desktop-custom-11111111-1111-4111-8111-111111111111', name: 'UI fixture',
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', enabled: true, keyless: false,
    models: [{ id: 'fixture', name: 'Fixture', reasoning: false, vision: false, contextWindow: 100000, maxTokens: 1024 }],
  };
  await page.evaluate(p => window.desktop.saveProvider(p, 'synthetic'), provider);
  await wait(s => !s.providerSettingsPending, 'initial provider');
  console.log('Provider ready; starting fixture task.');
  const session = await page.evaluate(() => window.desktop.newIndependentSession());
  await waitForSessionFixtureTools(page, session.runtimeId);
  await page.evaluate(async ({ id, provider }) => {
    await window.desktop.command('set_model', { provider, modelId: 'fixture' }, id);
    await window.desktop.command('set_permission_preset', { preset: 'approve-for-me' }, id);
    await window.desktop.command('prompt', { message: 'Start fixture background task' }, id);
  }, { id: session.runtimeId, provider: provider.id });
  await wait(s => replyHeld && s.state?.isStreaming, 'fixture response held');
  held.resolve();
  await wait(s => !s.state?.isStreaming && s.state?.desktopBackgroundCommands?.count === 1, 'background command');
  await page.evaluate(p => window.desktop.saveProvider({ ...p, models: [...p.models,
    { ...p.models[0], id: 'fixture-added', name: 'Fixture added' }] }), provider);
  const staged = await wait(s => s.providerUpdate?.projectedVersion !== undefined, 'staged provider version');
  const projectedVersion = staged.providerUpdate.projectedVersion;
  const report = await page.evaluate(() => window.desktop.runtimeTasks());
  const existing = report.sessions.find(item => item.runtimeId === session.runtimeId);
  assert.ok(existing, 'running session must appear in task report');
  assert.equal(report.provider.projectedVersion, projectedVersion);
  assert.ok(existing.providerVersion !== undefined && existing.providerVersion < projectedVersion,
    'the busy session must report its previous provider version');
  const peer = await page.evaluate(() => window.desktop.newIndependentSession());
  assert.notEqual(peer.runtimeId, session.runtimeId);
  assert.ok(peer.models.some(model => model.provider === provider.id && model.id === 'fixture-added'),
    'new runtime must expose the added model in its own catalog');
  await page.evaluate(({ runtimeId, providerId }) =>
    window.desktop.command('set_model', { provider: providerId, modelId: 'fixture-added' }, runtimeId),
  { runtimeId: peer.runtimeId, providerId: provider.id });
  await wait(snapshot => snapshot.runtimeId === peer.runtimeId
    && snapshot.state?.model?.provider === provider.id && snapshot.state?.model?.id === 'fixture-added',
  'new runtime selected the added model');
  const retained = (await page.evaluate(() => window.desktop.runtimeTasks())).sessions.find(item => item.runtimeId === session.runtimeId);
  assert.equal(retained?.commandCount, 1, 'the original runtime must retain its background command');
  assert.equal(retained?.providerVersion, existing.providerVersion);
  console.log('Background command observed; testing UI.');

  const entry = page.locator('.runtime-tasks-entry');
  const shortcuts = page.locator('.sidebar-utility-row button');
  assert.deepEqual(await shortcuts.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))),
    ['站点', '用量统计', '定时任务', '后台任务', '搜索']);
  await assertVisibleBounds(entry, 'Background tasks sidebar entry');
  await entry.click();
  await page.locator('.runtime-tasks').getByRole('heading', { name: '后台任务', exact: true, level: 1 }).waitFor();
  await page.locator('.runtime-tasks-content').getByText(`新会话使用版本: ${projectedVersion}`, { exact: false }).waitFor();
  await page.locator('.runtime-task-session').filter({ hasText: '后台命令: 1' })
    .getByText(`此已打开会话使用版本: ${existing.providerVersion}`, { exact: true }).waitFor();
  await page.getByText('后台命令: 1', { exact: false }).first().waitFor();
  assert.equal(await entry.getAttribute('aria-pressed'), 'true');
  const task = page.locator('.runtime-task-item').first();
  await task.getByText('后台命令', { exact: true }).waitFor();
  const taskId = await task.locator('code').getAttribute('title');
  assert.ok(taskId && taskId.length >= 8);
  assert.equal(await task.locator('code').textContent(), taskId.slice(0, 8));
  await task.getByText(/开始于.*运行时长/).waitFor();
  await task.getByRole('button', { name: '生命周期记录' }).click();
  await task.getByText('不包含命令输出。').waitFor();
  await task.locator('.runtime-task-logs li').first().waitFor();
  await task.getByRole('button', { name: '关闭' }).click();
  await task.getByRole('button', { name: '停止', exact: true }).click();
  await task.getByRole('group', { name: '确认任务操作' }).getByText(/停止此任务/).waitFor();
  await task.getByRole('button', { name: '取消' }).click();
  assert.equal(await task.getByRole('group', { name: '确认任务操作' }).count(), 0);
  await page.locator('.runtime-tasks > header button').first().click();
  await page.locator('.sidebar-settings').click();
  await page.getByRole('button', { name: '供应商', exact: true }).click();
  await page.locator('.provider-name').waitFor();
  await page.locator('.provider-update-status').getByText(`新会话使用版本: ${projectedVersion}`, { exact: false }).waitFor();
  const name = page.locator('.provider-name');
  const key = page.getByLabel('API Key', { exact: true });
  await name.fill('Unsaved fixture name');
  await page.locator('.provider-editor input[type=url]').fill('http://127.0.0.1:9/v1');
  await key.fill('unsaved-fixture-secret');
  await page.locator('.provider-save button[type=submit]').click();
  await page.getByRole('alert').getByText(/安全空闲/).waitFor();
  const openTasks = page.getByRole('button', { name: '查看后台任务', exact: true }).last();
  await openTasks.click();
  await page.locator('.provider-runtime-tasks .runtime-tasks h1').waitFor();
  await page.locator('.provider-runtime-tasks .runtime-tasks > header button').first().click();
  assert.equal(await name.inputValue(), 'Unsaved fixture name');
  assert.equal(await key.inputValue(), 'unsaved-fixture-secret');
  assert.equal(await page.locator('.provider-editor input[type=url]').inputValue(), 'http://127.0.0.1:9/v1');
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === '查看后台任务'
    && Boolean(document.activeElement.closest('.provider-settings-form')), undefined, { timeout: 3000 });

  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => window.desktop.preferences({ theme }), theme);
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
    for (const width of [1280, 640]) {
      await page.setViewportSize({ width, height: 800 });
      await name.focus();
      await name.scrollIntoViewIfNeeded();
      await assertVisibleBounds(name, `${theme}/${width} provider name`);
      await assertFocusVisible(page, name, `${theme}/${width} provider name focus`, { focus: false });
      await openTasks.scrollIntoViewIfNeeded();
      await openTasks.click();
      const heading = page.locator('.provider-runtime-tasks .runtime-tasks h1');
      await assertVisibleBounds(heading, `${theme}/${width} task heading`);
      await assertVisibleBounds(page.locator('.provider-runtime-tasks .runtime-tasks > header button').first(), `${theme}/${width} back`);
      await page.locator('.provider-runtime-tasks .runtime-tasks > header button').first().click();
      await page.waitForFunction(() => document.activeElement?.textContent?.trim() === '查看后台任务'
        && Boolean(document.activeElement.closest('.provider-settings-form')), undefined, { timeout: 3000 });
      assert.equal(await key.inputValue(), 'unsaved-fixture-secret');
    }
  }
  await name.fill('Updated unsaved fixture name');
  assert.equal(await page.locator('.provider-editor fieldset').getByRole('button', { name: '查看后台任务' }).count(), 0);
  assert.equal(await key.inputValue(), 'unsaved-fixture-secret');
  await page.locator('.provider-save button[type=submit]').click();
  await page.getByRole('alert').getByText(/安全空闲/).waitFor();
  assert.equal(await name.inputValue(), 'Updated unsaved fixture name');
  assert.equal(await key.inputValue(), 'unsaved-fixture-secret');
  console.log('Background Electron UI: main entry, guarded settings task view, draft retention, focus and light/dark layout passed.');
} finally {
  held.resolve();
  await writeFile(release, '');
  server.closeAllConnections();
  if (server.listening) await new Promise(ok => server.close(ok));
  if (app) await closeDesktopFixtureAndWait(app);
  await removeTestProfile(scratch);
}
