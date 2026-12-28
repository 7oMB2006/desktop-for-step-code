import { _electron as electron } from 'playwright';
import { captureWaapi } from './capture-waapi.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { settleLayout } from './settle-layout.mjs';
import { waitForSessionFixtureSnapshot } from './session-fixture.mjs';
import { readReceipts } from '../electron/plugin-files.mjs';
import assert from 'node:assert/strict';
import { cp, mkdir, readdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { mkdtemp } from './test-profile.mjs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const profile = await realpath(await mkdtemp(join(tmpdir(), 'desktop-capability-ui-')));
const market = join(profile, 'fixture-market');
const workspace = join(profile, 'Capability fixture');
const sessionId = 'capability-fixture';
const sessionTitle = 'Capability restart fixture';
const iconPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jCj0AAAAASUVORK5CYII=', 'base64');
await mkdir(join(market, '.step-plugin'), { recursive: true });
await mkdir(join(market, 'example', 'skills', 'review'), { recursive: true });
await writeFile(join(market, '.step-plugin', 'marketplace.json'), JSON.stringify({
  name: 'fixture-market', plugins: [{ name: 'example', source: './example', description: 'Local verification plugin' }],
}));
await writeFile(join(market, 'example', 'step.plugin.json'), JSON.stringify({
  id: 'example', name: 'Example plugin', version: '1.0.0', skills: ['skills'], icon: 'logo.png',
  mcpServers: { tools: { command: process.execPath, args: [resolve('tests/fixtures/steppage-mcp-server.mjs')],
    env: { FIXTURE_API_KEY: 'must-not-enter-the-renderer' } } },
}));
await writeFile(join(market, 'example', 'logo.png'), iconPng);
await writeFile(join(market, 'example', 'skills', 'review', 'SKILL.md'),
  '---\nname: review\ndescription: Review fixture\n---\nReview the task.\n');
await mkdir(workspace);
await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'zh', theme: 'light', workspaces: [workspace], workspace }));
const sessions = join(profile, 'step-runtime', 'sessions');
const sessionFile = join(sessions, `${sessionId}.jsonl`);
await mkdir(sessions, { recursive: true });
const timestamp = new Date().toISOString();
await writeFile(sessionFile, [
  { type: 'session', version: 3, id: sessionId, cwd: workspace, timestamp },
  { type: 'message', id: 'user-1', parentId: null, timestamp,
    message: { role: 'user', content: [{ type: 'text', text: 'Verify capability settings without sending a prompt.' }], timestamp: Date.now() } },
  { type: 'session_info', id: 'name-1', parentId: 'user-1', timestamp, name: sessionTitle },
].map(entry => JSON.stringify(entry)).join('\n') + '\n');
await writeFile(join(profile, 'step-runtime', 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\n[telemetry]\nenabled = false\n');
await writeFile(join(profile, 'step-runtime', 'models.json'), JSON.stringify({ providers: { fixture: {
  api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'fixture-only',
  models: [{ id: 'fixture', name: 'Offline management verification', contextWindow: 32768, maxTokens: 1024 }],
} } }));
await mkdir('test-results', { recursive: true });
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
delete env.STEP_API_KEY;
const executablePath = process.env.DESKTOP_VERIFY_EXE;
const app = await electron.launch({ ...(executablePath ? { executablePath } : { args: [resolve(process.env.DESKTOP_VERIFY_MAIN ?? '.')] }),
  ...(process.env.DESKTOP_VERIFY_CWD ? { cwd: process.env.DESKTOP_VERIFY_CWD } : {}), env, timeout: 60000 });
const errors = [];
async function verifyDisclosure(locator, reducedMotion = false) {
  let result;
  if (reducedMotion) result = await locator.evaluate(async (panel) => {
    const summary = panel.querySelector('summary');
    const body = panel.querySelector('.cap-disclosure-body');
    const chevron = summary.querySelector('.cap-chevron svg');
    const check = { chevron: chevron?.getAttribute('viewBox'), closed: !panel.open && body.inert };
    summary.click();
    await new Promise(requestAnimationFrame);
    const opening = body.getAnimations();
    check.opening = opening.map(animation => animation.effect.getTiming());
    check.accessible = summary.getAttribute('aria-expanded') === 'true' && !body.inert;
    await Promise.all(opening.map(animation => animation.finished));
    check.open = panel.open && body.getBoundingClientRect().height > 0;
    summary.click();
    await new Promise(requestAnimationFrame);
    const closing = body.getAnimations();
    check.closing = closing.map(animation => animation.effect.getTiming());
    check.inertOnClose = body.inert && body.getAttribute('aria-hidden') === 'true';
    check.retainedDuringClose = panel.open;
    await Promise.all(closing.map(animation => animation.finished));
    check.settled = !panel.open;
    return check;
  });
  else {
    const page = locator.page(), body = locator.locator('.cap-disclosure-body');
    result = await locator.evaluate(panel => ({
      chevron: panel.querySelector('.cap-chevron svg')?.getAttribute('viewBox'),
      closed: !panel.open && panel.querySelector('.cap-disclosure-body').inert,
    }));
    const opening = await captureWaapi(page, body, () => locator.locator(':scope > summary').click());
    Object.assign(result, await locator.evaluate(panel => ({
      opening: panel.querySelector('.cap-disclosure-body').getAnimations().map(animation => animation.effect.getTiming()),
      accessible: panel.querySelector('summary').getAttribute('aria-expanded') === 'true'
        && !panel.querySelector('.cap-disclosure-body').inert,
    })));
    await opening.evaluate(async animation => { animation.play(); await animation.finished; });
    await opening.dispose();
    result.open = await locator.evaluate(panel => panel.open && panel.querySelector('.cap-disclosure-body').getBoundingClientRect().height > 0);
    const closing = await captureWaapi(page, body, () => locator.locator(':scope > summary').click());
    Object.assign(result, await locator.evaluate(panel => {
      const body = panel.querySelector('.cap-disclosure-body');
      return { closing: body.getAnimations().map(animation => animation.effect.getTiming()),
        inertOnClose: body.inert && body.getAttribute('aria-hidden') === 'true', retainedDuringClose: panel.open };
    }));
    await closing.evaluate(async animation => { animation.play(); await animation.finished; });
    await closing.dispose();
    result.settled = await locator.evaluate(panel => !panel.open);
  }
  assert.equal(result.chevron, '0 0 14 14', 'Use the shared disclosure icon');
  for (const key of ['closed', 'accessible', 'open', 'inertOnClose', 'settled']) assert.equal(result[key], true, key);
  for (const direction of ['opening', 'closing']) {
    assert.equal(result[direction].length, reducedMotion ? 0 : 1, direction);
    if (!reducedMotion) {
      assert.equal(result[direction][0].duration, 240);
      assert.equal(result[direction][0].easing, 'cubic-bezier(0.215, 0.61, 0.355, 1)');
    }
  }
  assert.equal(result.retainedDuringClose, !reducedMotion);
}
try {
  const page = await app.firstWindow();
  const openCategory = async name => {
    if (!await page.locator('.settings-dialog').isVisible()) {
      if (await page.locator('.sidebar').evaluate(element => element.inert)) {
        await page.locator('.window-sidebar-toggle').click();
        await page.waitForFunction(() => !document.querySelector('.sidebar')?.inert);
      }
      await page.locator('.sidebar-settings').click();
    }
    await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name, exact: true }).click();
  };
  const closeSurface = async () => {
    if (await page.locator('.settings-dialog').isVisible()) {
      await page.locator('.settings-dialog > header').getByRole('button', { name: /^(?:Close|\u5173\u95ed)$/u }).click();
      await page.locator('.settings-dialog').waitFor({ state: 'detached' });
    } else if (await page.locator('.plugin-center').isVisible()) await page.locator('.plugin-center').getByRole('button', { name: '返回会话', exact: true }).click();
  };
  const restartSession = async (footer = '.cap-footer', { hidesRestart = false } = {}) => {
    const before = await page.evaluate(() => window.desktop.snapshot());
    const restart = page.locator(footer).getByRole('button', { name: '重启当前会话', exact: true, includeHidden: true });
    await restart.click();
    await waitForSessionFixtureSnapshot(page, snapshot => snapshot.runtimeId && snapshot.runtimeId !== before.runtimeId
      && snapshot.state?.sessionId === before.state?.sessionId
      && snapshot.status === 'connected', 'the replacement capability runtime to reconnect to the same session');
    if (hidesRestart) await restart.waitFor({ state: 'detached' });
    else await restart.and(page.locator('button:enabled')).waitFor({ state: 'visible' });
  };
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
  });
  await page.getByRole('textbox', { name: '消息', exact: true }).waitFor();
  const draft = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(draft.firstRun?.required, false, 'The seeded existing profile bypasses onboarding');
  assert.ok(draft.draftId && !draft.runtimeId, 'Management navigation starts from a draft without a runtime');
  const schedules = page.getByRole('button', { name: '定时任务', exact: true });
  const message = page.getByRole('textbox', { name: '消息', exact: true });
  await message.fill('Preserve this draft when toggling schedules');
  await schedules.click();
  await page.locator('.scheduled-tasks').waitFor();
  assert.equal(await schedules.getAttribute('aria-pressed'), 'true');
  assert.equal(await schedules.getAttribute('data-tooltip'), '返回会话');
  await schedules.click();
  await page.locator('.scheduled-tasks').waitFor({ state: 'detached' });
  assert.equal(await schedules.getAttribute('aria-pressed'), 'false');
  assert.equal(await message.innerText(), 'Preserve this draft when toggling schedules');
  const returned = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(returned.draftId, draft.draftId);
  assert.equal(returned.runtimeId, undefined, 'Toggling schedules does not create a worker');
  const tree = page.locator('.workspace-tree');
  await tree.evaluate(element => {
    const spacer = document.createElement('div');
    spacer.dataset.focusFadeFixture = 'true';
    spacer.style.height = '1200px';
    element.append(spacer);
    element.scrollTop = 24;
  });
  await page.waitForFunction(() => document.querySelector('.workspace-tree')?.dataset.scrolled === 'true');
  assert.match(await tree.evaluate(element => getComputedStyle(element).maskImage), /linear-gradient/);
  await tree.getByRole('button').first().focus();
  await tree.getByRole('button').first().press('ArrowRight');
  assert.equal(await tree.evaluate(element => getComputedStyle(element).maskImage), 'none', 'Keep keyboard-focused controls fully visible');
  await schedules.focus();
  await tree.evaluate(element => { element.scrollTop = 0; });
  await page.waitForFunction(() => document.querySelector('.workspace-tree')?.dataset.scrolled === 'false');
  assert.equal(await tree.evaluate(element => getComputedStyle(element).maskImage), 'none', 'Do not fade stationary first rows');
  await tree.locator('[data-focus-fade-fixture]').evaluate(element => element.remove());
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('/mcp');
  await page.getByRole('option', { name: /MCP/ }).click();
  await page.locator('.cap-heading').getByRole('heading', { name: 'MCP', exact: true }).waitFor();
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).runtimeId, undefined, 'Local MCP navigation does not start a runtime');
  await page.locator('.settings-dialog > header').getByRole('button', { name: /^(?:Close|\u5173\u95ed)$/u }).click();
  await page.locator('.settings-dialog').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: sessionTitle, exact: true }).click();
  await waitForSessionFixtureSnapshot(page, snapshot => snapshot.runtimeId && snapshot.state?.sessionId === sessionId
    && snapshot.status === 'connected', 'the persisted capability fixture to connect');
  const commands = () => page.evaluate(async () => {
    const active = await window.desktop.snapshot();
    return (await window.desktop.command('get_commands', undefined, active.runtimeId)).commands;
  });
  const initialCommands = await commands();
  assert.equal(initialCommands.some(command => command.name === 'skill:local-review'), false);
  await page.reload();
  const sidebarActions = page.getByRole('group', { name: '快捷入口', exact: true });
  const searchButton = sidebarActions.getByRole('button', { name: '搜索', exact: true });
  await sidebarActions.locator('.sidebar-search-toggle:enabled').waitFor();
  assert.equal(await searchButton.isEnabled(), true);
  await sidebarActions.getByRole('button', { name: '插件市场', exact: true }).click();
  await page.getByRole('tab', { name: /^已安装/ }).waitFor();
  assert.equal(await page.getByRole('tab', { name: /^已安装/ }).getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('.settings-dialog').count(), 0, 'Plugins use the main view');
  await closeSurface();
  const geometry = await page.locator('.sidebar-task-actions').evaluate(element => {
    const primary = element.querySelector('.sidebar-primary-actions').getBoundingClientRect();
    const primaryButtons = [...element.querySelectorAll('.sidebar-primary-actions > button')].map(button => button.getBoundingClientRect());
    const row = element.querySelector('.sidebar-utility-row').getBoundingClientRect();
    const utilityButtons = [...element.querySelectorAll('.sidebar-utility-row button')];
    const buttons = utilityButtons.map(button => button.getBoundingClientRect());
    return { equalPrimary: primaryButtons.length === 2 && Math.abs(primaryButtons[0].width - primaryButtons[1].width) < 1,
      utilityOrder: utilityButtons.map(button => button.getAttribute('aria-label')),
      compactIcons: buttons.length === 5 && buttons.every((button, index) => index === 0
        || Math.abs(button.left - buttons[index - 1].right - (index === buttons.length - 1 ? 2 : 0)) < 1)
        && Math.abs(buttons.at(-1).right - row.right) < 1,
      sameRow: buttons.every(button => Math.abs(button.top - buttons[0].top) < 1),
      contained: element.scrollWidth <= element.clientWidth,
      compactGap: Math.abs(row.top - primary.bottom - 6) < 1 };
  });
  assert.deepEqual(geometry, { equalPrimary: true, utilityOrder: ['站点', '用量统计', '定时任务', '后台任务', '搜索'],
    compactIcons: true, sameRow: true, contained: true, compactGap: true });
  const actionsBox = await page.locator('.sidebar-task-actions').boundingBox();
  const sessionsBox = await page.locator('.workspace-tree').boundingBox();
  assert.ok(Math.abs(sessionsBox.y - actionsBox.y - actionsBox.height) < 1, 'No extra spacer before the session list');
  await page.screenshot({ path: 'test-results/capabilities-sidebar-light.png' });
  const anchorBefore = await page.locator('.sidebar-search-toggle').boundingBox();
  const treeBefore = await page.locator('.workspace-tree').boundingBox();
  await searchButton.press('Enter');
  const searchInput = page.getByRole('textbox', { name: '搜索会话', exact: true });
  await searchInput.waitFor();
  assert.equal(await searchInput.evaluate(input => !input.readOnly && document.activeElement === input), true);
  assert.equal(await page.locator('.sidebar-utility-links').evaluate(element => element.inert), true);
  await page.locator('.sidebar-task-actions').evaluate(async element => {
    await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished));
  });
  assert.deepEqual(await page.locator('.sidebar-search-toggle').boundingBox(), anchorBefore, 'Search keeps its original anchor');
  const disclosure = page.locator('.sidebar-fulltext-disclosure');
  const expandedBox = await disclosure.boundingBox();
  const treeExpanded = await page.locator('.workspace-tree').boundingBox();
  assert.ok(expandedBox.height > 0, 'The fulltext entry expands below the anchored search field');
  assert.equal(await disclosure.evaluate(element => element.inert), false);
  assert.deepEqual({ x: treeExpanded.x, width: treeExpanded.width }, { x: treeBefore.x, width: treeBefore.width });
  assert.ok(Math.abs(treeExpanded.y - treeBefore.y - expandedBox.height) < 1, 'Only the fulltext disclosure displaces the list');
  assert.ok(Math.abs(treeExpanded.y + treeExpanded.height - treeBefore.y - treeBefore.height) < 1, 'The list keeps its bottom edge');
  assert.ok(expandedBox.y + expandedBox.height <= treeExpanded.y + 1, 'The fulltext entry cannot overlap the list');
  await page.screenshot({ path: 'test-results/capabilities-sidebar-search-light.png' });
  await searchInput.press('Escape');
  assert.equal(await searchButton.evaluate(button => document.activeElement === button), true);
  await page.locator('.sidebar-task-actions').evaluate(async element => {
    await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished));
  });
  assert.equal(await page.locator('.sidebar-search-field').evaluate(element => element.inert), true);
  assert.equal(await disclosure.evaluate(element => element.inert), true);
  assert.equal((await disclosure.boundingBox()).height, 0, 'Closed fulltext entry reserves no blank space');
  assert.deepEqual(await page.locator('.workspace-tree').boundingBox(), treeBefore, 'Closing restores the complete list bounds');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await searchButton.click();
  assert.equal(await page.locator('.sidebar-search-field').evaluate(element => element.getAnimations().length), 0);
  assert.equal(await disclosure.evaluate(element => element.getAnimations().length), 0);
  await page.getByRole('button', { name: '收起搜索', exact: true }).click();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => window.desktop.preferences({ theme: 'dark', language: 'en' }));
  await page.reload();
  await page.getByRole('button', { name: 'Schedules', exact: true }).waitFor();
  assert.equal(await page.locator('.sidebar-primary-actions > button > span').evaluateAll(elements =>
    elements.length === 2 && elements.every(element => element.scrollWidth <= element.clientWidth)), true, 'English primary labels fit');
  await page.screenshot({ path: 'test-results/capabilities-sidebar-dark-en.png' });
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search sessions', exact: true }).press('Escape');
  await page.evaluate(() => window.desktop.preferences({ theme: 'light', language: 'zh' }));
  await page.reload();
  await page.getByRole('button', { name: '定时任务', exact: true }).waitFor();
  await page.locator('.sidebar-settings').click();
  await page.getByRole('button', { name: '插件', exact: true }).click();
  await page.getByRole('tab', { name: /^已安装/ }).waitFor();
  await page.getByRole('tab', { name: /^市场来源/ }).click();
  await page.getByRole('button', { name: '添加市场', exact: true }).click();
  await page.getByRole('textbox', { name: '市场来源', exact: true }).fill(market);
  await page.locator('.pc-source-form').getByRole('button', { name: '添加', exact: true }).click();
  await page.locator('.pc-source-form').waitFor({ state: 'detached' });
  await page.getByRole('tab', { name: /^发现/ }).click();
  await page.locator('.pc-plugin-row').filter({ hasText: /steppage/i }).locator('[data-icon-kind="step"]').waitFor();
  await page.getByRole('searchbox', { name: '搜索插件' }).fill('example');
  await page.waitForFunction(() => document.querySelector('.pc-plugin-row .cap-plugin-icon img')?.naturalWidth === 1);
  await page.locator('.pc-plugin-row').filter({ hasText: 'Example plugin' }).getByRole('button', { name: '安装', exact: true }).click();
  const installConfirmation = page.getByRole('dialog', { name: '安装 Example plugin？', exact: true });
  await installConfirmation.waitFor();
  assert.match(await installConfirmation.innerText(), /fixture-market.*example/s);
  assert.match(await installConfirmation.innerText(), /不提供恶意插件沙箱/);
  await installConfirmation.getByRole('button', { name: '安装插件', exact: true }).click();
  const installedManifest = join(profile, 'step-runtime', 'plugins', 'example', 'step.plugin.json');
  // The package can be present before the second receipt write commits the installation.
  const installationState = async () => {
    const { installations } = await readReceipts(join(profile, 'step-runtime'));
    return installations.find(item => item.id === 'example' && item.folder === 'example')?.state ?? 'absent';
  };
  try {
    await page.getByRole('heading', { name: 'Example plugin', exact: true }).waitFor();
    assert.equal(JSON.parse(await readFile(installedManifest, 'utf8')).id, 'example');
    assert.equal(await installationState(), 'installed');
  } catch (error) {
    // Plugin messages collapse before the locator timeout. Inspect the retained error, not just visible alerts.
    console.error('Example installation:', {
      manifestPresent: await readFile(installedManifest).then(() => true, () => false),
      receipt: await installationState().catch(() => 'unreadable'),
      stagingPresent: await readdir(join(profile, 'step-runtime', 'desktop-plugins'))
        .then(names => names.some(name => name.startsWith('install-')), () => 'unreadable'),
      pending: await page.locator('.pc-catalog-scroll[aria-busy=true]').count() > 0,
      errors: await page.locator('.pc-messages-popover .cap-error').allTextContents(),
    });
    throw error;
  }
  await page.getByRole('button', { name: '全部插件', exact: true }).click();
  await page.getByRole('tab', { name: /^已安装/ }).click();
  const examplePanel = page.locator('.pc-plugin-row').filter({ hasText: 'Example plugin' });
  const openExampleRemoval = async () => {
    if (!await page.getByRole('heading', { name: 'Example plugin', exact: true }).isVisible())
      await page.getByRole('button', { name: '配置 Example plugin', exact: true }).click();
    await settleLayout(page.locator('.pc-detail'));
    await page.getByRole('button', { name: '卸载插件', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: '卸载插件', exact: true });
    await confirmation.waitFor();
    return confirmation;
  };
  await examplePanel.locator('.cap-plugin-icon img').waitFor();
  await page.waitForFunction(() => document.querySelector('.pc-plugin-row .cap-plugin-icon img')?.naturalWidth === 1);
  await writeFile(join(profile, 'step-runtime', 'plugins', 'example', 'logo.png'), iconPng.subarray(0, 33));
  await page.getByRole('button', { name: '检查插件更新', exact: true }).click();
  await examplePanel.locator('[data-icon-kind="fallback"]').waitFor();
  await writeFile(join(profile, 'step-runtime', 'plugins', 'example', 'logo.png'), iconPng);
  await page.getByRole('button', { name: '检查插件更新', exact: true }).click();
  await examplePanel.locator('.cap-plugin-icon img').waitFor();
  const source = join(market, 'example');
  const candidateManifest = JSON.parse(await readFile(join(source, 'step.plugin.json'), 'utf8'));
  const updatedIcon = await readFile('tests/fixtures/plugin-center-assets/bvr-update.png');
  const switchesBefore = await readFile(join(profile, 'step-runtime/config.toml'));
  const installedBefore = JSON.parse(await readFile(join(profile, 'step-runtime/desktop-plugins/installations.json'), 'utf8')).installations.find(item => item.id === 'example');
  await writeFile(join(source, 'step.plugin.json'), JSON.stringify({ ...candidateManifest, version: '1.1.0' }));
  await writeFile(join(source, 'logo.png'), updatedIcon);
  await page.getByRole('button', { name: '检查插件更新', exact: true }).click();
  const runtimeBeforeUpdate = (await page.evaluate(() => window.desktop.snapshot())).runtimeId;
  await examplePanel.getByRole('button', { name: '更新 Example plugin 至 v1.1.0', exact: true }).click();
  await page.getByRole('dialog', { name: '插件更新' }).getByRole('button', { name: '安装更新', exact: true }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.pc-plugin-row')]
    .some(row => row.textContent.includes('Example plugin') && /^v1.1.0/.test(row.querySelector('.pc-card-version')?.textContent)));
  assert.equal(await examplePanel.getByRole('button', { name: '重启会话以应用 Example plugin 更新', exact: true }).count(), 0,
    'Updating a plugin with no loaded worker does not require a session restart');
  const updatedOperation = await page.evaluate(() => window.desktop.pluginUpdateOperation({ pluginId: 'example' }));
  assert.equal(updatedOperation.version, '1.1.0');
  assert.equal(updatedOperation.phase, 'done');
  assert.equal(updatedOperation.installation, 'committed');
  assert.deepEqual(updatedOperation.sessions, [], 'The existing worker has not loaded this newly installed plugin');
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).runtimeId, runtimeBeforeUpdate,
    'A ready update does not replace an unaffected worker');
  assert.match(await examplePanel.locator('.pc-card-version').innerText(), /^v1.1.0/);
  await page.getByRole('dialog', { name: '插件更新' }).getByRole('button', { name: '关闭更新详情', exact: true }).click();
  assert.equal(await examplePanel.locator('img').getAttribute('src'), `data:image/png;base64,${updatedIcon.toString('base64')}`);
  assert.ok((await readFile(join(profile, 'step-runtime/config.toml'))).equals(switchesBefore));
  const installedAfter = JSON.parse(await readFile(join(profile, 'step-runtime/desktop-plugins/installations.json'), 'utf8')).installations.find(item => item.id === 'example');
  assert.equal(installedAfter.instance, installedBefore.instance);
  assert.notEqual(installedAfter.fingerprint, installedBefore.fingerprint);
  await page.screenshot({ path: 'test-results/capabilities-plugin-updated.png' });
  await page.getByRole('searchbox', { name: '搜索插件' }).fill('');
  await page.locator('.pc-plugin-row').filter({ hasText: /steppage/i }).locator('.pc-card-settings').click();
  await page.locator('.steppage-settings').waitFor();
  await page.getByRole('button', { name: '全部插件', exact: true }).click();
  await page.getByRole('button', { name: '配置 Example plugin', exact: true }).click();
  await page.getByRole('tab', { name: '能力', exact: true }).click();
  await page.locator('.pc-capability-row').filter({ hasText: 'example__tools' }).waitFor();
  await page.screenshot({ path: 'test-results/capabilities-plugins-light.png' });
  await openCategory('Skills');
  const skillRow = name => page.locator('.skills-preview-list').getByRole('button', { name, exact: true });
  const activeSkill = () => page.locator('.skills-preview-detail');
  await skillRow('review').click();
  await activeSkill().getByText('Review the task.', { exact: true }).waitFor();
  const sessionCommands = page.locator('.cap-preparation').filter({ hasText: '会话命令' });
  await verifyDisclosure(sessionCommands);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await verifyDisclosure(sessionCommands, true);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await sessionCommands.locator('summary').focus();
  await sessionCommands.locator('summary').press('Enter');
  await page.waitForFunction(() => document.querySelector('.cap-preparation > summary')?.getAttribute('aria-expanded') === 'true');
  await sessionCommands.evaluate(async panel => {
    await Promise.all(panel.querySelector('.cap-disclosure-body').getAnimations().map(animation => animation.finished));
  });
  await sessionCommands.locator('summary').press('Space');
  await page.waitForFunction(() => !document.querySelector('.cap-preparation')?.open);
  assert.equal(await activeSkill().getByRole('button', { name: '删除 Skill', exact: true }).count(), 0);
  const createSkill = page.getByRole('button', { name: '新建', exact: true });
  await createSkill.click();
  const creation = page.getByRole('dialog', { name: '新建 Skill', exact: true });
  async function verifySkillDialogKeyboard(dialog, first, last) {
    await dialog.waitFor();
    assert.equal(await dialog.evaluate(element => element.matches(':modal')), true);
    await last.focus();
    await page.keyboard.press('Tab');
    assert.equal(await first.evaluate(element => document.activeElement === element), true,
      'Tab wraps from the last control inside the Skills modal, not to settings');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await last.evaluate(element => document.activeElement === element), true,
      'Shift+Tab wraps from the first control inside the Skills modal');
    assert.equal(await last.evaluate(element => {
      let bubbled = false;
      const mark = () => { bubbled = true; };
      document.addEventListener('keydown', mark);
      try { element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })); }
      finally { document.removeEventListener('keydown', mark); }
      return bubbled;
    }), false, 'Modal keystrokes never reach the outer settings focus trap');
  }
  await verifySkillDialogKeyboard(creation, creation.getByRole('textbox', { name: '名称', exact: true }),
    creation.getByRole('button', { name: '保存', exact: true }));
  await page.keyboard.press('Escape');
  await creation.waitFor({ state: 'hidden' });
  assert.equal(await createSkill.evaluate(element => document.activeElement === element), true,
    'Escape closes only the Skills modal and restores the settings trigger');
  await createSkill.click();
  const originalViewport = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const originalTheme = await page.evaluate(() => document.documentElement.dataset.theme);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    for (const [layout, width, height] of [['wide', 1280, 900], ['narrow', 640, 720]]) {
      await page.setViewportSize({ width, height });
      for (const name of ['名称', '描述', '正文 (Markdown)']) {
        const field = page.getByRole('textbox', { name, exact: true });
        await field.click();
        await field.focus();
        await field.evaluate(element => element.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
        const focus = await field.evaluate(element => {
          const style = getComputedStyle(element);
          const extent = Math.max(0, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset));
          const rect = element.getBoundingClientRect();
          const clipped = [];
          for (let parent = element.parentElement; parent; parent = parent.parentElement) {
            const css = getComputedStyle(parent);
            const box = parent.getBoundingClientRect();
            const left = box.left + parent.clientLeft;
            const top = box.top + parent.clientTop;
            if (css.overflowX !== 'visible' && (rect.left - extent < left - .5 || rect.right + extent > left + parent.clientWidth + .5)) clipped.push(`${parent.className}: horizontal`);
            if (css.overflowY !== 'visible' && (rect.top - extent < top - .5 || rect.bottom + extent > top + parent.clientHeight + .5)) clipped.push(`${parent.className}: vertical`);
            if (parent instanceof HTMLDialogElement && parent.matches(':modal')) break;
          }
          return { focused: document.activeElement === element, extent, clipped };
        });
        assert.equal(focus.focused, true, `${theme}/${layout}/${name}: focus`);
        assert.ok(focus.extent > 0, 'Preserve the shared outer focus outline');
        assert.deepEqual(focus.clipped, [], `${theme}/${layout}/${name}: full focus indicator`);
      }
      await page.screenshot({ path: `test-results/capabilities-form-focus-${theme}-${layout}.png` });
    }
  }
  await page.setViewportSize(originalViewport);
  await page.evaluate(theme => {
    if (theme) document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
  }, originalTheme);
  await page.getByRole('textbox', { name: '名称', exact: true }).fill('local-review');
  await page.getByRole('textbox', { name: '描述', exact: true }).fill('Local review fixture');
  await page.getByRole('textbox', { name: '正文 (Markdown)', exact: true }).fill('Inspect the current task.');
  await page.getByRole('dialog', { name: '新建 Skill', exact: true }).getByRole('button', { name: '保存', exact: true }).click();
  const mode = activeSkill().getByRole('button', { name: '调用方式', exact: true });
  const selectMode = async label => {
    await mode.click();
    await page.getByRole('menu', { name: '调用方式', exact: true }).getByRole('menuitemradio', { name: label, exact: true }).click();
    await mode.getByText(label, { exact: true }).waitFor();
  };
  await activeSkill().getByText('Inspect the current task.', { exact: true }).waitFor();
  await selectMode('仅手动');
  const manual = (await page.evaluate(() => window.desktop.capabilityCatalog())).skills.find(skill => skill.name === 'local-review');
  assert.equal(manual.manualOnly, true);
  assert.equal(manual.enabled, true);
  assert.equal((await commands()).some(command => command.name === 'skill:local-review'), false, 'Changes never implicitly reload an existing session');
  await restartSession('.skills-preview-foot');
  assert.ok((await commands()).some(command => command.name === 'skill:local-review'), 'Manual mode retains the slash command after explicit restart');
  await selectMode('关闭');
  const catalog = await page.evaluate(() => window.desktop.capabilityCatalog());
  assert.equal(catalog.skills.find(skill => skill.name === 'local-review').enabled, false);
  assert.ok((await commands()).some(command => command.name === 'skill:local-review'), 'Disabling in configuration does not rewrite a live session');
  await restartSession('.skills-preview-foot');
  assert.equal((await commands()).some(command => command.name === 'skill:local-review'), false, 'Restart respects the upstream disabled pattern');
  await selectMode('自动');
  await activeSkill().getByRole('button', { name: '编辑', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '编辑 Skill', exact: true });
  await editor.getByRole('textbox', { name: '正文 (Markdown)', exact: true }).fill('Updated fixture instructions.');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await activeSkill().getByText('Updated fixture instructions.', { exact: true }).waitFor();
  await activeSkill().getByRole('button', { name: '源文', exact: true }).click();
  assert.match(await activeSkill().locator('.skills-preview-source').innerText(), /name: local-review/);
  await activeSkill().getByRole('button', { name: '阅读', exact: true }).click();
  await activeSkill().getByRole('button', { name: /配套文件/ }).click();
  await activeSkill().getByRole('button', { name: '新建文件', exact: true }).click();
  const newFile = page.getByRole('dialog', { name: '新建文件', exact: true });
  await newFile.getByRole('textbox', { name: '文件路径', exact: true }).fill('references/checklist.md');
  await newFile.getByRole('textbox', { name: '文本内容', exact: true }).fill('Native fixture checklist.');
  await newFile.getByRole('button', { name: '保存', exact: true }).click();
  await activeSkill().getByText('Native fixture checklist.', { exact: true }).waitFor();
  await activeSkill().getByRole('button', { name: '编辑文件', exact: true }).click();
  const editFile = page.getByRole('dialog', { name: '编辑文件', exact: true });
  await editFile.getByRole('textbox', { name: '文件路径', exact: true }).fill('references/renamed.md');
  await editFile.getByRole('textbox', { name: '文本内容', exact: true }).fill('Renamed fixture checklist.');
  await editFile.getByRole('button', { name: '保存', exact: true }).click();
  await activeSkill().getByText('Renamed fixture checklist.', { exact: true }).waitFor();
  assert.equal(await activeSkill().getByRole('button', { name: 'references/renamed.md', exact: true }).getAttribute('aria-expanded'), 'true');
  await activeSkill().getByRole('button', { name: 'references/checklist.md', exact: true }).waitFor({ state: 'detached' });
  await activeSkill().getByRole('button', { name: '删除文件', exact: true }).click();
  const deleteFile = page.getByRole('dialog', { name: '删除文件？', exact: true });
  await verifySkillDialogKeyboard(deleteFile, deleteFile.getByRole('button', { name: '取消', exact: true }),
    deleteFile.getByRole('button', { name: '删除', exact: true }));
  await deleteFile.getByRole('button', { name: '删除', exact: true }).click();
  await activeSkill().getByText('没有配套文件', { exact: true }).waitFor();
  const importedSkill = join(profile, 'fixture-skill-import');
  await mkdir(join(importedSkill, 'references'), { recursive: true });
  await writeFile(join(importedSkill, 'SKILL.md'), '---\nname: native-imported-skill\ndescription: Imported fixture\n---\nImported in Electron.\n');
  await writeFile(join(importedSkill, 'references', 'note.md'), 'Copied from the chosen folder.');
  await app.evaluate(({ dialog }, filePath) => {
    globalThis.originalSkillPicker = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
  }, importedSkill);
  try {
    await page.getByRole('button', { name: '导入文件夹', exact: true }).click();
    await activeSkill().getByText('Imported in Electron.', { exact: true }).waitFor();
    await activeSkill().getByRole('button', { name: /配套文件/ }).click();
    await activeSkill().getByRole('button', { name: 'references/note.md', exact: true }).click();
    await activeSkill().getByText('Copied from the chosen folder.', { exact: true }).waitFor();
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = globalThis.originalSkillPicker; });
  }
  await page.getByRole('button', { name: 'MCP', exact: true }).click();
  const serverToggle = page.getByRole('switch', { name: '启用 example__tools', exact: true });
  await serverToggle.waitFor();
  const serverRow = serverToggle.locator('..');
  await serverRow.getByText(/已连接 · 1 个工具/).waitFor();
  assert.equal(await serverRow.getByRole('button', { name: /^编辑/ }).count(), 0, 'Plugin declarations are not edited independently');
  await serverToggle.click();
  await page.waitForFunction(() => document.querySelector('[aria-label="启用 example__tools"]')?.getAttribute('aria-checked') === 'false');
  await serverRow.getByText(/配置已停用 · 已连接/).waitFor();
  assert.doesNotMatch(JSON.stringify(await page.evaluate(() => window.desktop.capabilityCatalog())), /must-not-enter-the-renderer/);
  await page.screenshot({ path: 'test-results/capabilities-mcp-light.png' });
  await restartSession();
  await serverRow.getByText(/会话中已停用/).waitFor();
  await serverToggle.click();
  await page.waitForFunction(() => document.querySelector('[aria-label="启用 example__tools"]')?.getAttribute('aria-checked') === 'true');
  await restartSession();
  await serverRow.getByText(/已连接 · 1 个工具/).waitFor();
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  await skillRow('local-review').click();
  await activeSkill().getByText('Updated fixture instructions.', { exact: true }).waitFor();
  await settleLayout(activeSkill());
  await page.screenshot({ path: 'test-results/capabilities-skills-light.png' });
  await page.evaluate(() => window.desktop.preferences({ theme: 'dark' }));
  await page.reload();
  await page.locator('.sidebar-settings').click();
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  await skillRow('local-review').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await activeSkill().getByText('Updated fixture instructions.', { exact: true }).waitFor();
  await settleLayout(activeSkill());
  await page.screenshot({ path: 'test-results/capabilities-skills-dark.png' });
  await page.setViewportSize({ width: 640, height: 720 });
  await settleLayout(activeSkill());
  await page.screenshot({ path: 'test-results/capabilities-skills-narrow.png' });
  assert.equal(await page.locator('.settings-content').evaluate(element => element.scrollWidth > element.clientWidth + 1), false);
  await activeSkill().getByRole('button', { name: '删除 Skill', exact: true }).click();
  const deleteSkill = page.getByRole('dialog', { name: '删除 Skill？', exact: true });
  await deleteSkill.getByRole('button', { name: '删除', exact: true }).click();
  await deleteSkill.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '刷新 Skills', exact: true }).and(page.locator('button:enabled')).waitFor();
  await skillRow('local-review').waitFor({ state: 'detached' });
  await writeFile(join(source, 'step.plugin.json'), JSON.stringify({ ...candidateManifest, version: '1.2.0' }));
  await page.evaluate(() => window.desktop.capabilityMutate({ action: 'marketplace-update', name: 'fixture-market' }));
  const blockedUpdate = await page.evaluate(async () => {
    const plugin = (await window.desktop.capabilityCatalog()).plugins.find(item => item.id === 'example');
    try {
      await window.desktop.capabilityMutate({ action: 'plugin-update', id: plugin.id,
        ref: plugin.package.ref, candidate: plugin.update.ref });
      return 'unexpected success';
    } catch (error) { return String(error); }
  });
  assert.match(blockedUpdate, /capability:resource-in-use/, 'A connected MCP must block package replacement');
  assert.equal(JSON.parse(await readFile(join(profile, 'step-runtime/plugins/example/step.plugin.json'), 'utf8')).version, '1.1.0');
  await page.getByRole('button', { name: '插件', exact: true }).click();
  const beforeBlockedRemoval = await page.evaluate(() => window.desktop.snapshot());
  // Only Windows can reach the history check; other platforms block automatic release first.
  const canRelease = process.platform === 'win32';
  const unavailableHistory = `${sessionFile}.unavailable`;
  if (canRelease) await rename(sessionFile, unavailableHistory);
  try {
    const blockedRemoval = await openExampleRemoval();
    await blockedRemoval.getByText('需要重新检查', { exact: true }).waitFor();
    const expectedBlocker = canRelease ? /会话尚无可用的持久历史/ : /当前平台尚未提供可验证的自动释放/;
    await blockedRemoval.locator('.pc-update-reasons').getByText(expectedBlocker).waitFor();
    assert.equal(await blockedRemoval.locator('.pc-update-sessions li').count(), 1,
      'Preflight must identify the runtime that cannot be released');
    assert.equal(await blockedRemoval.getByRole('button', { name: /^(释放占用并卸载|卸载插件)$/ }).count(), 0,
      'A blocked runtime cannot be released for uninstall');
    await blockedRemoval.getByRole('button', { name: '取消', exact: true }).click();
    await blockedRemoval.waitFor({ state: 'hidden' });
  } finally {
    if (canRelease) await rename(unavailableHistory, sessionFile);
  }
  const afterBlockedRemoval = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(afterBlockedRemoval.runtimeId, beforeBlockedRemoval.runtimeId);
  assert.equal(afterBlockedRemoval.state.sessionId, beforeBlockedRemoval.state.sessionId);
  assert.deepEqual(afterBlockedRemoval.messages, beforeBlockedRemoval.messages, 'Preflight and cancel preserve history');
  assert.ok((await page.evaluate(() => window.desktop.capabilityCatalog())).plugins.some(plugin => plugin.id === 'example'));
  assert.match(await readFile(join(profile, 'step-runtime', 'plugins', 'example', 'step.plugin.json'), 'utf8'), /Example plugin/);
  assert.match(await readFile(join(profile, 'step-runtime', 'plugins', 'example', 'skills', 'review', 'SKILL.md'), 'utf8'), /Review fixture/);
  await openCategory('MCP');
  await page.getByRole('switch', { name: '启用 example__tools', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="启用 example__tools"]')?.getAttribute('aria-checked') === 'false');
  await restartSession();
  await page.getByText(/会话中已停用/).waitFor();
  await page.getByRole('button', { name: '插件', exact: true }).click();
  const beforeRemoval = await page.evaluate(() => window.desktop.snapshot());
  const removal = await openExampleRemoval();
  await removal.getByText('确认卸载插件', { exact: true }).waitFor();
  assert.equal(await removal.locator('.pc-update-sessions li').count(), 0, 'Disabled, restarted services no longer own the plugin');
  await removal.getByRole('button', { name: '卸载插件', exact: true }).click();
  await removal.getByText('插件已卸载', { exact: true }).waitFor();
  const removedOperation = await page.evaluate(() => window.desktop.pluginRemovalOperation({ pluginId: 'example' }));
  assert.equal(removedOperation.phase, 'done');
  assert.equal(removedOperation.installation, 'committed');
  assert.deepEqual(removedOperation.sessions, [], 'Uninstall must not release unrelated workers');
  const afterRemoval = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(afterRemoval.runtimeId, beforeRemoval.runtimeId);
  assert.equal(afterRemoval.state.sessionId, beforeRemoval.state.sessionId);
  assert.deepEqual(afterRemoval.messages, beforeRemoval.messages);
  await removal.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('heading', { name: 'Example plugin', exact: true }).waitFor({ state: 'detached' });
  assert.equal((await page.evaluate(() => window.desktop.capabilityCatalog())).plugins.some(plugin => plugin.id === 'example'), false);
  await assert.rejects(readFile(join(profile, 'step-runtime/plugins/example/step.plugin.json')), { code: 'ENOENT' });
  const messagesBefore = (await page.evaluate(() => window.desktop.snapshot())).messages.length;
  for (const [command, heading] of [['/plugin browse', '插件'], ['/mcp', 'MCP'], ['/skills', 'Skills']]) {
    await closeSurface();
    await page.getByRole('textbox', { name: '消息', exact: true }).fill(command);
    await page.getByRole('textbox', { name: '消息', exact: true }).press('Escape');
    await page.getByRole('textbox', { name: '消息', exact: true }).press('Enter');
    const header = heading === '插件' ? '.pc-page-header' : heading === 'Skills' ? '.skills-preview-list-title' : '.cap-heading';
    await page.locator(header).getByRole('heading', { name: heading, exact: true }).waitFor();
  }
  await page.locator('.settings-dialog > header').getByRole('button', { name: /^(?:Close|\u5173\u95ed)$/u }).click();
  await page.locator('.settings-dialog').waitFor({ state: 'detached' });
  const composer = page.getByRole('textbox', { name: '消息', exact: true });
  await composer.fill('/plugin install filter-only-for-plugins');
  await composer.press('Escape');
  await composer.press('Enter');
  const pluginSearch = page.getByRole('searchbox', { name: '搜索插件', exact: true });
  await pluginSearch.waitFor();
  await page.waitForFunction(() => document.querySelector('input[aria-label="搜索插件"]')?.value === 'filter-only-for-plugins');
  assert.equal(await pluginSearch.inputValue(), 'filter-only-for-plugins');
  await closeSurface();
  await composer.fill('/mcp');
  await page.getByRole('option', { name: 'MCP 查看与管理服务器', exact: true }).click();
  await page.locator('.cap-heading').getByRole('heading', { name: 'MCP', exact: true }).waitFor();
  const resourceSearch = page.getByRole('textbox', { name: '搜索资源', exact: true });
  assert.equal(await resourceSearch.inputValue(), '', 'Plugin command filters cannot leak into MCP action navigation');
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).messages.length, messagesBefore, 'Management commands are local navigation, not model prompts');
  assert.match(await readFile(join(market, 'example', 'step.plugin.json'), 'utf8'), /Example plugin/);
  await closeSurface();
  await page.evaluate(async source => {
    await window.desktop.capabilityMutate({ action: 'marketplace-add', source });
    const catalog = await window.desktop.capabilityCatalog();
    const plugin = catalog.available.find(plugin => plugin.name === 'dfsc-example');
    await window.desktop.capabilityMutate({ action: 'plugin-install', name: plugin.name,
      marketplace: plugin.marketplace, ref: plugin.package.ref });
  }, resolve('../examples/plugins/resource-starter'));
  await openCategory('插件');
  await page.getByRole('searchbox', { name: '搜索插件', exact: true }).fill('');
  await page.getByRole('tab', { name: /^已安装/ }).click();
  await page.getByRole('button', { name: '检查插件更新', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="检查插件更新"]')?.disabled === false);
  await page.getByRole('button', { name: '查看 DFSC Example 使用说明', exact: true }).click();
  await page.getByRole('heading', { name: 'DFSC Example', exact: true, level: 2 }).waitFor();
  const installedImage = page.getByRole('img', { name: 'Installed resource capabilities', exact: true });
  await installedImage.waitFor();
  await installedImage.evaluate(image => image.decode());
  await page.getByRole('tab', { name: '能力', exact: true }).click();
  await page.locator('.pc-capability-row').getByText('dfsc-example', { exact: true }).waitFor();
  await page.setViewportSize({ width: 1280, height: 860 });
  const starterScreenshot = process.env.DESKTOP_STARTER_SCREENSHOT ?? 'test-results/plugin-resource-starter.png';
  await page.screenshot({ path: starterScreenshot });
  await page.getByRole('button', { name: '全部插件', exact: true }).click();
  await closeSurface();
  const configMarket = join(profile, 'config-market');
  await cp(resolve('../examples/plugins/config-starter'), configMarket, { recursive: true });
  const configPackage = join(configMarket, 'plugins/dfsc-config-example');
  const configSchema = JSON.parse(await readFile(join(configPackage, 'dfsc.settings.json'), 'utf8'));
  configSchema.groups[0].fields.push({ id: 'key', type: 'secret', label: 'Local secret' });
  await writeFile(join(configPackage, 'dfsc.settings.json'), JSON.stringify(configSchema));
  const configManifest = JSON.parse(await readFile(join(configPackage, 'step.plugin.json'), 'utf8'));
  configManifest.mcpServers.notes.command = process.execPath;
  await writeFile(join(configPackage, 'step.plugin.json'), JSON.stringify(configManifest));
  await page.evaluate(async source => {
    await window.desktop.capabilityMutate({ action: 'marketplace-add', source });
    const catalog = await window.desktop.capabilityCatalog();
    const plugin = catalog.available.find(plugin => plugin.name === 'dfsc-config-example');
    await window.desktop.capabilityMutate({ action: 'plugin-install', name: plugin.name,
      marketplace: plugin.marketplace, ref: plugin.package.ref });
  }, configMarket);
  await openCategory('插件');
  await page.getByRole('searchbox', { name: '搜索插件', exact: true }).fill('');
  await page.getByRole('tab', { name: /^已安装/ }).click();
  await page.getByRole('button', { name: '检查插件更新', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="检查插件更新"]')?.disabled === false);
  await page.getByRole('button', { name: '配置 DFSC Configuration Example', exact: true }).click();
  await page.getByLabel('Prefix', { exact: true }).fill('Electron ');
  await page.getByLabel('Uppercase text', { exact: true }).check();
  await page.getByLabel('Local secret', { exact: true }).fill('isolated-ui-secret');
  await page.getByRole('tab', { name: '使用说明', exact: true }).click();
  await page.getByRole('button', { name: 'the consumer contract', exact: true }).click();
  await page.getByRole('heading', { name: 'json-file-v1', exact: true }).waitFor();
  await page.getByRole('tab', { name: '配置', exact: true }).click();
  assert.equal(await page.getByLabel('Prefix', { exact: true }).inputValue(), 'Electron ');
  await page.getByRole('button', { name: '保存配置', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.pc-generic-form input[type=password]')?.value === '');
  const actual = await page.evaluate(async () => {
    const plugin = (await window.desktop.capabilityCatalog()).plugins.find(plugin => plugin.id === 'dfsc-config-example');
    return window.desktop.pluginConfiguration({ ref: plugin.package.ref });
  });
  assert.equal(actual.configured, true); assert.equal(actual.hasSecret.key, true);
  assert.doesNotMatch(JSON.stringify(actual), /isolated-ui-secret/);
  const installedScript = join(profile, 'step-runtime/plugins/dfsc-config-example/server/stdio.mjs');
  const consumer = execFileSync(process.execPath, [installedScript], { encoding: 'utf8', input: [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'format_note', arguments: { text: 'hello' } } },
  ].map(value => JSON.stringify(value)).join('\n') + '\n', timeout: 15000 });
  assert.match(consumer, /Electron HELLO/); assert.doesNotMatch(consumer, /isolated-ui-secret/);
  await restartSession('.pc-detail-footer', { hidesRestart: true });
  let connected;
  await waitForSessionFixtureSnapshot(page, async snapshot => {
    connected = await page.evaluate(runtimeId => window.desktop.summary(runtimeId), snapshot.runtimeId);
    const service = connected.mcp.find(server => server.name === 'dfsc-config-example__notes');
    assert.notEqual(service?.status, 'failed', 'the configured MCP must connect successfully');
    return service?.status === 'connected';
  }, 'the configured plugin MCP to connect after restart');
  assert.ok(connected.mcp.some(server => server.name === 'dfsc-config-example__notes' && server.status === 'connected'));
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  await page.screenshot({ path: 'test-results/plugin-skeleton-electron.png' });
  await closeSurface();
  await openCategory('MCP');
  const savedSettings = await page.evaluate(() => window.desktop.settings());
  await app.evaluate(({ ipcMain }, settings) => {
    globalThis.refreshFixture = {
      plugins: [], available: [{ name: 'refresh-plugin', description: '', marketplace: 'refresh-market', installed: false }],
      marketplaces: [{ name: 'refresh-market', kind: 'git', origin: 'fixture' }],
      mcp: [{ name: 'refresh-mcp', source: 'user', transport: 'stdio', enabled: true, configurable: true }],
      skills: [{ id: 'refresh-skill', name: 'refresh-skill', description: '', source: 'user',
        location: 'agent/skills/refresh-skill/SKILL.md', enabled: true, toggleable: true, deletable: true }],
      warnings: [],
    };
    globalThis.holdCatalog = false;
    globalThis.releaseCatalog = undefined;
    globalThis.refreshMutations = 0;
    ipcMain.removeHandler('desktop');
    ipcMain.handle('desktop', async (_event, method, ...args) => {
      if (method === 'settings') return settings;
      if (method === 'summary') return { tasks: [], mcp: [], skillCount: 1 };
      if (method === 'stepPageState') return { status: 'missing', installed: false };
      if (method === 'capabilityCatalog') {
        const result = structuredClone(globalThis.refreshFixture);
        if (!globalThis.holdCatalog) return result;
        return new Promise((resolve, reject) => {
          globalThis.releaseCatalog = fail => {
            globalThis.holdCatalog = false;
            globalThis.releaseCatalog = undefined;
            if (fail) reject(new Error('capability:marketplace-failed'));
            else resolve(result);
          };
        });
      }
      if (method === 'capabilityMutate') {
        globalThis.refreshMutations++;
        const input = args[0];
        if (input.action === 'mcp-toggle') globalThis.refreshFixture.mcp[0].enabled = input.enabled;
        return { warnings: [] };
      }
      return {};
    });
  }, savedSettings);
  const refreshButton = page.getByRole('button', { name: '刷新', exact: true });
  await refreshButton.click();
  await page.getByRole('switch', { name: '启用 refresh-mcp', exact: true }).waitFor();
  for (const [category, tab] of [['MCP'], ['插件', '发现'], ['插件', '市场来源'], ['Skills']]) {
    await openCategory(category);
    if (category === '插件') await page.getByRole('searchbox', { name: '搜索插件', exact: true }).fill('');
    if (tab) await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
    const currentRefresh = page.getByRole('button', { name: category === '插件' ? '刷新插件目录' : category === 'Skills' ? '刷新 Skills' : '刷新', exact: true });
    await currentRefresh.waitFor();
    const refreshElement = await currentRefresh.elementHandle();
    await page.waitForFunction(button => !button.disabled, refreshElement);
    await app.evaluate(() => { globalThis.holdCatalog = true; });
    await currentRefresh.click();
    await page.waitForFunction(button => button.disabled, refreshElement);
    const controls = category === '插件' ? page.locator('.plugin-center > .pc-page-header button[aria-label="刷新插件目录"], .pc-card-state button, .pc-sources button')
      : category === 'Skills' ? page.locator('.skills-preview-list-actions button, .skills-preview-foot > button')
      : page.locator('.cap-heading button, .cap-row button, .cap-footer button');
    assert.ok(await controls.count() > 1, `${category}/${tab ?? ''}: loaded rows remain visible during refresh`);
    assert.equal(await controls.evaluateAll(buttons => buttons.every(button => button.disabled)), true,
      `${category}/${tab ?? ''}: mutations and restart are disabled during refresh`);
    assert.equal(await app.evaluate(() => globalThis.refreshMutations), 0);
    await app.evaluate(() => globalThis.releaseCatalog(false));
    await page.waitForFunction(button => !button.disabled, refreshElement);
  }
  await openCategory('MCP');
  const refreshToggle = page.getByRole('switch', { name: '启用 refresh-mcp', exact: true });
  await refreshToggle.waitFor();
  await page.waitForFunction(() => !document.querySelector('[aria-label="启用 refresh-mcp"]')?.disabled);
  await app.evaluate(() => { globalThis.holdCatalog = true; });
  await refreshButton.click();
  await page.waitForFunction(() => document.querySelector('[aria-label="启用 refresh-mcp"]')?.disabled);
  await app.evaluate(() => globalThis.releaseCatalog(true));
  await page.getByRole('alert').waitFor();
  await refreshToggle.click();
  await page.waitForFunction(() => document.querySelector('[aria-label="启用 refresh-mcp"]')?.getAttribute('aria-checked') === 'false');
  assert.equal(await app.evaluate(() => globalThis.refreshMutations), 1, 'A failed refresh unlocks mutations and the next catalog reflects the mutation');
  assert.deepEqual(errors, []);
  console.log('Capability Electron acceptance passed (isolated profile, real upstream management APIs).');
} catch (error) {
  console.error(error);
  const page = await app.firstWindow();
  await page.screenshot({ path: 'test-results/capabilities-failure.png' }).catch(() => {});
  console.error('Visible errors:', await page.locator('[role="alert"]').allTextContents());
  console.error('Capability removal diagnostic:', await page.evaluate(() => {
    const section = document.querySelector('.capability-settings');
    return section ? {
      pending: Boolean(section.querySelector('.cap-pending')),
      restartDisabled: section.querySelector('.cap-footer button')?.disabled,
      confirmations: [...section.querySelectorAll('.cap-confirm')].map(element => element.getAttribute('aria-label')),
      plugins: [...section.querySelectorAll('.cap-resource')].map(panel => ({
        expanded: panel.dataset.expanded, open: panel.open,
        inert: panel.querySelector('.cap-disclosure-body')?.inert,
        animations: panel.querySelector('.cap-disclosure-body')?.getAnimations().map(animation => ({
          state: animation.playState, time: animation.currentTime,
        })),
      })),
    } : undefined;
  }).catch(() => undefined));
  throw error;
} finally {
  await closeDesktopFixtureAndWait(app);
}
