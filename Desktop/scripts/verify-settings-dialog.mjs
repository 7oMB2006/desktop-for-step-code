import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { settleLayout } from './settle-layout.mjs';
import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { mkdtemp } from './test-profile.mjs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';

const profile = await realpath(await mkdtemp(join(tmpdir(), 'desktop-settings-dialog-')));
const preferencesFile = join(profile, 'preferences.json');
const readTitlePreference = async (path = preferencesFile) => JSON.parse(await readFile(path, 'utf8')).autoGenerateSessionTitles;
await mkdir('test-results', { recursive: true });
await writeFile(preferencesFile, JSON.stringify({ language: 'zh', theme: 'light', workspaces: [] }));
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
delete env.STEP_API_KEY;
let app, page;
try {
  app = await launchDesktopAcceptance(electron, {
    ...(process.env.DESKTOP_VERIFY_EXE ? { executablePath: process.env.DESKTOP_VERIFY_EXE } : { args: [resolve('.')] }),
    env, timeout: 60000,
  });
  page = await app.firstWindow();
  await app.evaluate(({ ipcMain }, preferencesFile) => {
    const fs = process.getBuiltinModule('node:fs/promises');
    const { syncBuiltinESMExports } = process.getBuiltinModule('node:module');
    const { readFileSync } = process.getBuiltinModule('node:fs');
    const rename = fs.rename;
    // Hold one real replacement in the disposable profile without substituting a write.
    globalThis.holdTitleCommit = () => {
      const gate = globalThis.titleCommit = {};
      gate.entered = new Promise(resolve => { gate.markEntered = resolve; });
      let resume;
      const held = new Promise(resolve => { resume = resolve; });
      const restore = () => {
        if (fs.rename === holdRename) {
          fs.rename = rename;
          syncBuiltinESMExports();
        }
      };
      const holdRename = async (source, target) => {
        if (source === `${preferencesFile}.tmp` && target === preferencesFile) {
          restore();
          gate.markEntered();
          await held;
        }
        return rename(source, target);
      };
      gate.release = () => { restore(); resume(); };
      fs.rename = holdRename;
      syncBuiltinESMExports();
    };
    const original = ipcMain._invokeHandlers.get('desktop');
    globalThis.settingsAcceptanceFailures = [];
    ipcMain.removeHandler('desktop');
    ipcMain.handle('desktop', async (event, method, ...args) => {
      try {
        const gate = method === 'preferences' && args[0]?.autoGenerateSessionTitles === true ? globalThis.titleCommit : undefined;
        const result = await original(event, method, ...args);
        if (gate) gate.valueAtReply = JSON.parse(readFileSync(preferencesFile, 'utf8')).autoGenerateSessionTitles;
        return result;
      } catch (error) {
        if (['compactionSettings', 'saveCompactionSettings'].includes(method)) {
          const message = String(error?.message ?? error);
          const reason = /Shared settings operation in progress/.test(message) ? 'shared-settings-busy'
            : /compaction:conflict/.test(message) ? 'conflict' : 'other';
          globalThis.settingsAcceptanceFailures.push({ method, reason });
        }
        throw error;
      }
    });
  }, preferencesFile);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const capture = async name => {
    await page.mouse.move(8, 8);
    await settleLayout(page.locator('.settings-backdrop'));
    await page.screenshot({ path: `test-results/${name}.png` });
  };
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') window.showInactive();
    window.setSize(1440, 960);
  });
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('Unsent settings fixture');
  const draft = await page.evaluate(() => window.desktop.snapshot());
  await page.locator('.sidebar-settings').click();
  await page.locator('.account-settings').waitFor();
  const dialog = page.locator('.settings-dialog');
  assert.equal(await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: 'MCP', exact: true }).locator('svg.lucide-mcp').count(), 1);
  const navigation = page.getByRole('navigation', { name: '设置分类' });
  const archivedTab = navigation.getByRole('button', { name: '已归档', exact: true });
  const migrationTab = navigation.getByRole('button', { name: '迁移中心', exact: true });
  const storageEntry = navigation.getByRole('button', { name: '设备存储', exact: true });
  {
    assert.deepEqual((await navigation.getByRole('button').allTextContents()).slice(-4), ['设备存储', '迁移中心', '已归档', '关于']);
    assert.equal(await storageEntry.locator('svg.lucide-hard-drive').count(), 1);
    assert.equal(await migrationTab.locator('svg.lucide-arrow-right-left').count(), 1);
    assert.equal(await storageEntry.evaluate(element => getComputedStyle(element).marginTop), '22px');
    assert.equal(await migrationTab.evaluate(element => getComputedStyle(element).marginTop), '0px');
    assert.equal(await archivedTab.evaluate(element => getComputedStyle(element).marginTop), '0px');
  }
  assert.equal(await navigation.getByRole('button', { name: '关于', exact: true }).locator('svg.lucide-info').count(), 1);
  await settleLayout(page.locator('.settings-backdrop'));
  const baseline = await dialog.boundingBox();
  const lightTint = await page.locator('.settings-backdrop').evaluate(element => getComputedStyle(element).backgroundColor);
  assert.equal(await page.locator('.settings-backdrop').evaluate(element => getComputedStyle(element).top), '0px');
  assert.equal(await page.evaluate(() => document.elementFromPoint(85, 22)?.classList.contains('settings-backdrop')), true, 'Application menus are behind the settings backdrop');
  if (process.platform !== 'darwin') assert.equal(await page.getByRole('button', { name: '最小化', exact: true }).evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)?.classList.contains('settings-backdrop');
  }), true, 'The entire titlebar is behind the settings backdrop');
  for (const title of ['账户', '供应商', 'MCP', 'Skills', '全局指令', '通用', '外观', '关于', '已归档']) {
    await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: title, exact: true }).click();
    const bounds = await dialog.boundingBox();
    assert.deepEqual(bounds, baseline, `${title}: same outer bounds across all categories`);
    assert.equal(await dialog.evaluate(element => element.scrollHeight > element.clientHeight), false);
    assert.equal(await page.locator('.settings-content').evaluate(element => element.scrollWidth > element.clientWidth), false);
    assert.equal(await page.getByRole('button', { name: title, exact: true }).getAttribute('aria-current'), 'page');
  }
  {
    await navigation.getByRole('button', { name: '通用', exact: true }).click();
    const search = dialog.getByRole('searchbox', { name: '搜索设置' });
    await search.fill('自动生成会话标题');
    await search.press('Enter');
    const titleSwitch = dialog.getByRole('switch', { name: '自动生成会话标题' });
    const help = dialog.getByRole('button', { name: '自动标题说明' });
    const tooltip = page.getByRole('tooltip').filter({ hasText: '可能消耗少量额度' });
    await titleSwitch.waitFor();
    assert.equal(await titleSwitch.evaluate(element => element === document.activeElement), true);
    assert.equal(await titleSwitch.isChecked(), true, 'automatic naming defaults on');
    assert.equal(await tooltip.count(), 0, 'quota wording starts hidden');
    await titleSwitch.press('Tab');
    await tooltip.waitFor();
    assert.match(await tooltip.textContent(), /即使用第三方模型聊天，也会将首条消息的一小段文字发给阶跃/);
    assert.equal(await help.evaluate(element => element === document.activeElement), true);
    await settleLayout(tooltip);
    await page.screenshot({ path: 'test-results/settings-session-title-tooltip-light.png' });
    await search.focus();
    await tooltip.waitFor({ state: 'hidden' });
    await help.hover();
    await tooltip.waitFor();
    for (const enabled of [false, true]) {
      if (enabled) await app.evaluate(() => globalThis.holdTitleCommit());
      try {
        await titleSwitch.setChecked(enabled);
        if (enabled) {
          await app.evaluate(async () => {
            const signal = AbortSignal.timeout(30000);
            await Promise.race([
              globalThis.titleCommit.entered,
              new Promise((_, reject) => signal.addEventListener('abort',
                () => reject(new Error('Title preferences did not reach atomic replacement')), { once: true })),
            ]);
          });
          assert.equal(await titleSwitch.isChecked(), true, 'The switch already displays the new value');
          assert.equal(await titleSwitch.getAttribute('aria-disabled'), 'true', 'The switch stays pending during replacement');
          assert.equal(await page.evaluate(async () => (await window.desktop.snapshot()).preferences.autoGenerateSessionTitles), true,
            'A snapshot can already see the new value');
          assert.equal(await readTitlePreference(`${preferencesFile}.tmp`), true, 'The new value is staged');
          assert.equal(await readTitlePreference(), false, 'The old value remains on disk before replacement');
          assert.equal(await app.evaluate(() => globalThis.titleCommit.valueAtReply), undefined, 'No success reply before replacement');
        }
      } finally {
        if (enabled) await app.evaluate(() => globalThis.titleCommit.release());
      }
      // Wait for the renderer to handle the save reply before independently checking memory and disk.
      await page.waitForFunction(expected => {
        const input = document.querySelector('[data-settings-anchor="auto-session-title"] input');
        return input?.checked === expected && !input.hasAttribute('aria-disabled');
      }, enabled);
      assert.equal(await page.evaluate(async () => (await window.desktop.snapshot()).preferences.autoGenerateSessionTitles), enabled);
      assert.equal(await readTitlePreference(), enabled);
      if (enabled) assert.equal(await app.evaluate(() => globalThis.titleCommit.valueAtReply), true, 'Success replies only after the file has the new value');
    }
    const threshold = page.getByRole('spinbutton', { name: '触发比例百分比', exact: true });
    await threshold.waitFor();
    const before = await page.evaluate(() => window.desktop.compactionSettings());
    await threshold.fill('80');
    await threshold.press('Enter');
    await page.getByRole('status').filter({ hasText: '已保存，现有会话未更改。' }).waitFor();
    assert.equal((await page.evaluate(() => window.desktop.compactionSettings())).triggerRatio, .8);
    const after = await page.evaluate(() => window.desktop.snapshot());
    assert.equal(after.draftId, draft.draftId);
    assert.equal(after.runtimeId, draft.runtimeId);
    assert.equal(after.messages.length, draft.messages.length, 'Changing thresholds never sends a prompt');
    await page.getByRole('button', { name: '恢复上下文整理默认值', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '已保存，现有会话未更改。' }).waitFor();
    assert.equal((await page.evaluate(() => window.desktop.compactionSettings())).triggerRatio, before.defaultTriggerRatio);
    assert.equal(before.triggerRatio, before.defaultTriggerRatio);
    await page.locator('.compaction-advanced summary').click();
    await capture('settings-compaction-general-light');
  }
  await navigation.getByRole('button', { name: '插件', exact: true }).click();
  const plugins = page.locator('.plugin-center');
  await plugins.waitFor();
  await dialog.waitFor({ state: 'detached' });
  await plugins.getByRole('button', { name: '返回会话', exact: true }).click();
  await plugins.waitFor({ state: 'hidden' });
  assert.equal(await page.getByRole('textbox', { name: '消息', exact: true }).innerText(), 'Unsent settings fixture');
  const returned = await page.evaluate(() => window.desktop.snapshot());
  assert.equal(returned.draftId, draft.draftId, 'Plugin navigation retains the current draft');
  assert.equal(returned.runtimeId, draft.runtimeId, 'Plugin navigation does not start or replace a worker');
  assert.equal(returned.messages.length, draft.messages.length);
  await page.locator('.sidebar-settings').click();
  await dialog.waitFor();
  await settleLayout(page.locator('.settings-backdrop'));
  assert.deepEqual(await dialog.boundingBox(), baseline, 'Returning from Plugins preserves the settings shell');
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await capture('settings-fixed-appearance-light');
  await page.getByRole('button', { name: '账户', exact: true }).click();
  await capture('settings-fixed-account-light');
  {
    await migrationTab.click();
    await capture('settings-fixed-import-light');
    assert.deepEqual(await dialog.boundingBox(), baseline, 'Migration center retains the settings shell bounds');
  }
  await page.getByRole('button', { name: '供应商', exact: true }).click();
  await page.getByRole('button', { name: '添加供应商', exact: true }).first().click();
  await page.getByRole('button', { name: '创建自定义供应商', exact: true }).click();
  await page.getByLabel('Base URL', { exact: true }).waitFor();
  assert.deepEqual(await dialog.boundingBox(), baseline, 'Provider editor does not resize the shell');
  await capture('settings-fixed-provider-light');
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await dialog.getByRole('button', { name: '暗', exact: true }).click();
  await page.locator('html[data-theme="dark"]').waitFor();
  assert.equal(await page.locator('.settings-backdrop').evaluate(element => getComputedStyle(element).backgroundColor), lightTint, 'Dark theme must not introduce a pale ink-color veil');
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await capture('settings-fixed-appearance-dark');
  await page.getByRole('button', { name: '\u5173\u95ed', exact: true }).focus();
  await page.getByRole('button', { name: '\u5173\u95ed', exact: true }).click();
  await page.locator('.settings-backdrop.is-closing').waitFor();
  const exitKeyboard = await page.evaluate(() => {
    const blocked = ['Tab', 'Enter', ' '].map(key => !document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
    return { blocked, sidebar: document.querySelector('.sidebar').inert, main: document.querySelector('main').inert };
  });
  assert.deepEqual(exitKeyboard, { blocked: [true, true, true], sidebar: true, main: true }, 'Exit blocks keyboard navigation and activation of covered controls');
  await page.locator('.settings-backdrop.is-closing').waitFor();
  assert.equal(await dialog.evaluate(element => element.inert), true, 'Closing contents cannot receive duplicate actions');
  assert.equal(await page.locator('.window-bar').evaluate(element => element.inert), true, 'Background titlebar stays blocked throughout exit');
  assert.equal(await dialog.evaluate(element => getComputedStyle(element).animationName), 'settings-dialog-exit');
  assert.equal(await page.locator('.settings-backdrop').evaluate(element => getComputedStyle(element).animationName), 'settings-backdrop-exit');
  await page.locator('.settings-backdrop').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.window-bar').evaluate(element => element.inert), false);
  assert.equal(await page.getByRole('textbox', { name: '消息', exact: true }).evaluate(element => element.value), 'Unsent settings fixture');
  await page.locator('.sidebar-settings').click();
  await dialog.waitFor();
  await settleLayout(page.locator('.settings-backdrop'));
  assert.equal(await page.locator('.settings-backdrop.is-closing').count(), 0, 'Reopening resets exit state');
  for (const [width, height] of [[800, 650], [640, 720], [480, 600]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height]);
    for (const title of ['账户', '供应商', '通用', '外观', '已归档']) {
      await page.getByRole('button', { name: title, exact: true }).click();
      await settleLayout(dialog);
      const bounds = await dialog.boundingBox();
      const viewport = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width && bounds.y + bounds.height <= viewport.height);
      assert.equal(await page.locator('.settings-content').evaluate(element => element.scrollWidth > element.clientWidth), false, `${width}: ${title} does not overflow horizontally`);
    }
    await capture(`settings-fixed-${width}`);
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await dialog.evaluate(element => getComputedStyle(element).animationName), 'none');
  await page.getByRole('button', { name: '通用', exact: true }).click();
  await dialog.getByLabel(/^语言/).selectOption('en');
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  assert.equal(await page.locator('.settings-content').evaluate(element => element.scrollWidth > element.clientWidth), false);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  assert.equal(await page.locator('.settings-backdrop').count(), 0, 'Reduced motion dismisses without a delayed exit');
  assert.equal(await page.getByRole('textbox', { name: 'Message', exact: true }).evaluate(element => element.value), 'Unsent settings fixture');
  assert.deepEqual(errors, []);
  console.log('Fixed settings dialog: all categories, provider editor, light/dark, narrow windows, English, reduced motion and draft retention passed.');
} catch (error) {
  const failures = await app?.evaluate(() => globalThis.settingsAcceptanceFailures).catch(() => []);
  console.error('Compaction IPC failures:', JSON.stringify(failures));
  await writeFile('test-results/settings-dialog-failure.json', JSON.stringify({ failures, error: String(error) }, null, 2));
  await page?.screenshot({ path: 'test-results/settings-dialog-failure.png' }).catch(() => {});
  throw error;
} finally {
  if (app) await closeDesktopFixtureAndWait(app);
}
