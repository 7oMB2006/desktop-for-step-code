import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { access, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startMcp } from './mcp-client.mjs';

const options = {};
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index], value = process.argv[index + 1];
  assert.ok(['--desktop', '--main', '--output'].includes(key) && !options[key] && isAbsolute(value ?? ''),
    'Use --desktop <Desktop directory> --main <existing built main.cjs> --output <new absolute directory>');
  options[key] = value;
}
assert.ok(options['--desktop'] && options['--main'] && options['--output']);
await access(join(dirname(options['--main']), 'runtime/capability-settings.mjs'));
const source = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(options['--output']);
await mkdir(output, { recursive: false });
const desktopScript = name => pathToFileURL(join(options['--desktop'], 'scripts', name)).href;
const { mkdtemp, removeTestProfile } = await import(desktopScript('test-profile.mjs'));
const { closeDesktopFixtureAndWait } = await import(desktopScript('close-desktop-fixture.mjs'));
const { launchDesktopAcceptance } = await import(desktopScript('desktop-acceptance.mjs'));
const { restartIdleSessionFixture, waitForSessionFixtureSnapshot } = await import(desktopScript('session-fixture.mjs'));
const require = createRequire(join(options['--desktop'], 'package.json'));
const { _electron: electron } = require('playwright');
const profile = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-text-workbench-acceptance-')));
const root = join(profile, 'step-runtime');
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
delete env.DESKTOP_DEV_URL;
for (const key of Object.keys(env))
  if (/api.?key|token|secret|password|authorization|cookie/iu.test(key)) delete env[key];
const pluginName = '文本整理台';
const serverName = 'text-workbench__text';
const sessionId = 'text-workbench-acceptance';
const ownedSkill = skill => skill.name === 'text-workbench' && skill.source === 'plugin' && skill.pluginName === pluginName;
const workbenchOptions = { heading: 'Sprint notes', style: 'checklist', order: 'ascending', max_items: 3, deduplicate: true };
const sample = ' Zebra\n\n**Alpha**\nZebra\n   Bravo ';
const markdown = '## Sprint notes\n\n- [ ] **Alpha**\n- [ ] Bravo\n- [ ] Zebra';
let app, page, client, failure;
const errors = [], checks = [];
try {
  const sessions = join(root, 'sessions');
  await mkdir(sessions, { recursive: true });
  const timestamp = new Date().toISOString();
  const history = [
    { type: 'session', version: 3, id: sessionId, cwd: profile, timestamp },
    { type: 'message', id: 'message-1', parentId: null, timestamp,
      message: { role: 'user', content: [{ type: 'text', text: sessionId }], timestamp: Date.parse(timestamp) } },
  ];
  await writeFile(join(sessions, `${sessionId}.jsonl`), history.map(record => JSON.stringify(record)).join('\n') + '\n');
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'zh', theme: 'light', autoCheckUpdates: false }));
  await writeFile(join(root, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\n[telemetry]\nenabled = false\n');
  await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'local-unused',
    models: [{ id: 'fixture', name: 'Offline verification', contextWindow: 32768, maxTokens: 1024 }],
  } } }));
  app = await launchDesktopAcceptance(electron, {
    args: [resolve(options['--main']), '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
    cwd: dirname(options['--main']), env, timeout: 60000,
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')).then(realpath), profile);
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().includes('index.html'));
    if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') {
      window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
    }
    window.setSize(1440, 1000);
  });
  await page.waitForFunction(() => Boolean(window.desktop));
  const catalog = () => page.evaluate(() => window.desktop.capabilityCatalog());
  assert.ok(!(await catalog()).skills.some(ownedSkill), 'The disposable profile starts without the plugin Skill');
  const row = page.locator(`[data-reorder-kind="session"][data-reorder-id="${sessionId}"]`);
  await row.locator('button').first().click();
  await page.waitForFunction(id => document.querySelector('.session-row.selected')?.dataset.reorderId === id
    && document.querySelector('.new-chat')?.disabled === false
    && !document.querySelector('.composer-wrap.session-navigation-pending'), sessionId);
  const ready = snapshot => snapshot.status === 'connected' && snapshot.runtimeId && snapshot.state?.sessionId === sessionId;
  const original = await waitForSessionFixtureSnapshot(page, ready, 'the offline fixture session');
  await page.getByRole('button', { name: '插件市场', exact: true }).click();
  await page.getByRole('tab', { name: '市场来源', exact: true }).click();
  await page.getByRole('button', { name: '添加市场', exact: true }).click();
  const sourceForm = page.locator('.pc-source-form');
  await sourceForm.getByRole('textbox', { name: '市场来源', exact: true }).fill(source);
  await sourceForm.getByRole('button', { name: '添加', exact: true }).click();
  await sourceForm.waitFor({ state: 'detached' });
  const available = (await catalog()).available.find(item => item.name === 'text-workbench');
  assert.ok(available);
  assert.equal(available.package.provenance, 'recorded');
  assert.equal(available.icon.kind, 'png');
  checks.push('actual native market discovery');
  const discover = page.getByRole('tab', { name: '发现', exact: true });
  const card = page.locator('.pc-plugin-row').filter({
    has: page.getByRole('button', { name: `查看 ${pluginName} 使用说明`, exact: true }),
  });
  const configure = () => card.getByRole('button', { name: `配置 ${pluginName}`, exact: true }).click();
  const allPlugins = () => page.getByRole('button', { name: '全部插件', exact: true }).click();
  await discover.click();
  await page.getByLabel('搜索插件', { exact: true }).fill(pluginName);
  await card.waitFor();
  await page.screenshot({ path: join(output, '01-discovery.png'), animations: 'disabled' });
  await card.getByRole('button', { name: '安装', exact: true }).click();
  const installation = page.getByRole('dialog', { name: `安装 ${pluginName}？`, exact: true });
  await installation.getByText('市场：text-workbench-demo-local', { exact: false }).waitFor();
  await installation.getByRole('button', { name: '安装插件', exact: true }).click();
  await page.getByRole('heading', { name: pluginName, exact: true, level: 2 }).waitFor();
  await page.getByRole('tab', { name: '配置', exact: true }).click();
  const pkg = (await catalog()).plugins.find(item => item.id === 'text-workbench')?.package;
  assert.ok(pkg);
  assert.equal(pkg.configurationAvailable, true);
  assert.equal(pkg.provenance, 'recorded');
  checks.push('actual native installation and generic configuration');
  const panel = page.getByRole('tabpanel', { name: '配置', exact: true });
  const select = async (name, label) => {
    await panel.getByRole('button', { name, exact: true }).click();
    await page.getByRole('menu', { name, exact: true }).getByRole('menuitemradio', { name: label, exact: true }).click();
  };
  await panel.getByLabel('清单标题', { exact: true }).fill(workbenchOptions.heading);
  await panel.getByLabel('最多输出条数', { exact: true }).fill(String(workbenchOptions.max_items));
  await select('清单格式', '待办清单');
  await panel.locator('summary').filter({ hasText: /^文本处理$/u }).click();
  await select('排列顺序', '字符升序');
  await panel.getByRole('checkbox', { name: '合并重复行', exact: true }).check();
  await page.getByRole('button', { name: '保存配置', exact: true }).click();
  await page.getByRole('status').filter({ hasText: '已保存，运行实例待应用' }).waitFor();
  const configuration = await page.evaluate(ref => window.desktop.pluginConfiguration({ ref }), pkg.ref);
  assert.equal(configuration.configured, true);
  assert.deepEqual(configuration.values, workbenchOptions);
  checks.push('real form save with applied values');
  await page.screenshot({ path: join(output, '02-configuration.png'), animations: 'disabled' });
  await page.getByRole('tab', { name: '使用说明', exact: true }).click();
  await page.getByRole('heading', { name: '可以做什么', exact: true }).waitFor();
  await page.screenshot({ path: join(output, '03-guide.png'), animations: 'disabled' });
  const guide = await page.evaluate(ref => window.desktop.pluginDocument({ ref, path: 'docs/GUIDE.md' }), pkg.ref);
  assert.ok(Object.values(guide.links).includes('docs/SETTINGS.md'));
  await page.getByRole('button', { name: '配置说明', exact: true }).click();
  await page.getByRole('heading', { name: '配置说明', exact: true }).waitFor();
  checks.push('installed author guide and package-relative navigation');
  await page.getByRole('tab', { name: '更新记录', exact: true }).click();
  await page.getByRole('heading', { name: '0.2.0 · 包内前端', exact: true }).waitFor();
  await page.getByRole('heading', { name: '0.1.0 · 本地示范', exact: true }).waitFor();
  await page.getByRole('tab', { name: '配置', exact: true }).click();
  await page.getByRole('button', { name: '重启当前会话', exact: true }).click();
  const waitForService = (previousRuntime, status, toolCount) => waitForSessionFixtureSnapshot(page, async snapshot => {
    if (!ready(snapshot) || snapshot.runtimeId === previousRuntime) return false;
    const summary = await page.evaluate(id => window.desktop.summary(id), snapshot.runtimeId);
    const services = summary.mcp.filter(server => server.name === serverName);
    return services.length === 1 && services[0].status === status && services[0].toolCount === toolCount;
  }, `${serverName} ${status} (${toolCount} tools) after restart`, 45000);
  const connected = await waitForService(original.runtimeId, 'connected', 2);
  checks.push('real runtime MCP connection after explicit restart');
  const commands = await page.evaluate(() => window.desktop.command('get_commands'));
  assert.ok(commands.commands.some(command => command.name === 'tidy-text'), 'The worker loads the installed command');
  const installedCapabilities = await catalog();
  const skill = installedCapabilities.skills.find(ownedSkill);
  assert.equal(skill?.enabled, true);
  const skillDetail = await page.evaluate(id => window.desktop.capabilitySkillDetail(id), skill.id);
  assert.equal(skillDetail.editable, false);
  assert.match(skillDetail.document.body, /prepare_list[\s\S]*analyze_text/u);
  const ownedService = server => server.name === serverName && server.pluginId === 'text-workbench';
  assert.equal(installedCapabilities.mcp.find(ownedService)?.enabled, true);
  checks.push('actual command and skill resource loading');
  await page.getByRole('tab', { name: '能力', exact: true }).click();
  await page.screenshot({ path: join(output, '04-capabilities.png'), animations: 'disabled' });
  const installed = join(root, 'plugins/text-workbench');
  client = startMcp(installed);
  assert.ok((await client.request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'acceptance', version: '1' } })).result);
  client.notify('notifications/initialized');
  assert.deepEqual((await client.request('tools/list')).result.tools.map(tool => tool.name), ['prepare_list', 'analyze_text']);
  const result = await client.request('tools/call', { name: 'prepare_list', arguments: { text: sample } });
  assert.equal(result.result.content[0].text, markdown, 'Installed MCP result matches the frontend acceptance fixture');
  const stats = await client.request('tools/call', { name: 'analyze_text', arguments: { text: 'beta\nalpha\nbeta' } });
  assert.equal(JSON.parse(stats.result.content[0].text).repeatedLines, 1);
  checks.push('real installed stdio MCP calls, exact Markdown parity with both frontends, no model request');
  const changed = await page.evaluate(async ref => {
    const config = await window.desktop.pluginConfiguration({ ref });
    return window.desktop.pluginSaveConfiguration({ ref, revision: config.revision,
      values: { ...config.values, heading: '', style: 'numbered', max_items: 1, order: 'ascending' }, secrets: {} });
  }, pkg.ref);
  assert.notEqual(changed.revision, configuration.revision);
  const stale = await client.request('tools/call', { name: 'prepare_list', arguments: { text: 'beta\nalpha\nbeta' } });
  assert.equal(stale.result.isError, true);
  await client.close(); client = startMcp(installed);
  assert.ok((await client.request('initialize', { protocolVersion: '2025-03-26' })).result);
  const reapplied = await client.request('tools/call', { name: 'prepare_list', arguments: { text: 'beta\nalpha\nbeta' } });
  assert.equal(reapplied.result.content[0].text, '1. alpha\n\n另有 1 条未展示（受最多输出条数限制）。');
  checks.push('saved configuration changes output only after restarting consumer');
  await allPlugins();
  await discover.click();
  await configure();
  await page.getByLabel('清单标题', { exact: true }).waitFor();
  checks.push('Discover settings resolve the installed generic configuration');
  await allPlugins();
  for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(theme => window.desktop.preferences({ theme }), theme);
    await page.reload();
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
    await page.getByRole('button', { name: '插件市场', exact: true }).click();
    await discover.click();
    for (const width of [1440, 640, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await card.waitFor();
      await page.screenshot({ path: join(output, `catalog-${theme}-${width}.png`), animations: 'disabled' });
      await configure();
      const field = page.getByLabel('清单标题', { exact: true });
      await field.waitFor(); await field.focus();
      assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      await page.screenshot({ path: join(output, `settings-${theme}-${width}.png`), animations: 'disabled' });
      await allPlugins();
    }
  }
  checks.push('real generic UI light/dark and 1440/640/390 widths');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('tab', { name: /^已安装/u }).click();
  const serviceSwitch = card.getByRole('switch', { name: `启用 ${pluginName} 服务`, exact: true });
  assert.equal(await serviceSwitch.getAttribute('aria-checked'), 'true');
  await serviceSwitch.click();
  await serviceSwitch.and(page.locator('[aria-checked="false"]:enabled')).waitFor();
  const disabled = await catalog();
  assert.equal(disabled.mcp.find(ownedService)?.enabled, false);
  assert.equal(disabled.skills.find(ownedSkill)?.id, skill.id, 'Disabling MCP preserves the installed Skill');
  await restartIdleSessionFixture(page, connected.runtimeId);
  await waitForService(connected.runtimeId, 'disabled', 0);
  checks.push('real service toggle mutation');
  await card.getByRole('button', { name: `卸载 ${pluginName}`, exact: true }).click();
  const removal = page.getByRole('dialog', { name: '卸载插件', exact: true });
  await removal.getByText('确认卸载插件', { exact: true }).waitFor();
  await removal.getByRole('button', { name: '卸载插件', exact: true }).click();
  await removal.getByText('插件已卸载', { exact: true }).waitFor();
  const revoked = await client.request('tools/call', { name: 'prepare_list', arguments: { text: 'x' } });
  assert.equal(revoked.result.isError, true);
  const binding = JSON.parse(await readFile(join(root, 'desktop-plugins/bindings/text-workbench.json'), 'utf8'));
  assert.equal(binding.revoked, true);
  await assert.rejects(access(installed), /ENOENT/);
  const removed = await catalog();
  assert.ok(!removed.plugins.some(plugin => plugin.id === 'text-workbench'));
  assert.ok(!removed.skills.some(item => item.id === skill.id || ownedSkill(item)));
  await assert.rejects(page.evaluate(id => window.desktop.capabilitySkillDetail(id), skill.id), /capability:not-found/u);
  checks.push('uninstall removes package and resources; old consumer rejects revoked binding');
  assert.equal(client.stderr(), '');
  await client.close(); client = undefined;
  assert.deepEqual(errors, []);
  await writeFile(join(output, 'verification.json'), JSON.stringify({
    date: new Date().toISOString(), independentSource: source,
    desktopMain: options['--main'], isolatedProfile: true, noModelRequest: true,
    noHostPluginExceptions: true, publicSubmission: false, checks,
    hostRegression: 'Discover settings must use the installed configuration reference, not the marketplace preview reference.',
    examples: { initial: result.result.content[0].text, changed: reapplied.result.content[0].text },
  }, null, 2) + '\n');
  console.log(JSON.stringify({ result: 'passed', output, checks }, null, 2));
} catch (error) {
  failure = error;
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(output, 'failure.png'), timeout: 5000 }).catch(() => {});
    console.error(await page.getByRole('alert').allTextContents().catch(() => []));
  }
  throw error;
} finally {
  try {
    try { await client?.close(); }
    finally { if (app) await closeDesktopFixtureAndWait(app); }
    await removeTestProfile(profile);
  } catch (error) {
    if (!failure) throw error;
    console.error('Workbench fixture cleanup also failed:', error);
  }
}
