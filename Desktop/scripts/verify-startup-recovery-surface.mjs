import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const output = resolve(process.env.DESKTOP_STARTUP_RECOVERY_OUTPUT ?? 'test-results/startup-plugin-recovery');
await mkdir(output, { recursive: true });
const server = await createServer({
  configFile: false, server: { host: '127.0.0.1', port: 0 }, logLevel: 'error',
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch(process.env.DESKTOP_VERIFY_BROWSER
    ? { executablePath: process.env.DESKTOP_VERIFY_BROWSER } : {});
  for (const [width, height] of [[360, 480], [288, 360]]) {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const state = { surface: 'recovery', stage: 'capability-recovery', elapsed: 1200, version: 'fixture',
        platform: 'win32-x64', failure: 'PLUGIN_UPDATE_RECOVERY_REQUIRED', busy: false,
        error: 'C:\\private\\secret-config', message: 'SECRET_TOKEN' };
      window.startupTestCommands = [];
      window.startupRecovery = {
        subscribe(listener) { listener(state); return () => {}; },
        command(command) { window.startupTestCommands.push(command); },
      };
    });
    await page.goto(new URL('startup-logo.html?material=default&motion=off', server.resolvedUrls.local[0]).href);
    await page.locator('.startup-surface[data-surface=recovery]').waitFor();
    const notice = await page.locator('.startup-message p').innerText();
    assert.match(notice, /插件更新恢复未完成/);
    assert.match(notice, /保留插件和恢复文件/);
    assert.match(notice, /不要卸载、重装或覆盖/);
    assert.match(notice, /重试可能无法解决/);
    assert.doesNotMatch(await page.locator('body').innerText(), /SECRET_TOKEN|private|secret-config/);
    const horizontal = await page.locator('.startup-message').evaluate(element => ({
      client: element.clientWidth, scroll: element.scrollWidth,
      textClient: element.querySelector('p').clientWidth, textScroll: element.querySelector('p').scrollWidth,
    }));
    assert.ok(horizontal.scroll <= horizontal.client && horizontal.textScroll <= horizontal.textClient,
      `Recovery content must not overflow horizontally at ${width}x${height}`);
    const retryVisible = await page.locator('.startup-primary').evaluate(button => {
      const content = button.closest('.startup-message').getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      return rect.top >= content.top && rect.bottom <= content.bottom && rect.bottom <= innerHeight;
    });
    assert.ok(retryVisible, `Retry must be fully visible on the initial surface at ${width}x${height}`);
    await page.screenshot({ path: resolve(output, `startup-plugin-recovery-${width}x${height}.png`) });

    await page.getByRole('button', { name: '退出应用' }).focus();
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), '重试启动');
    const focus = await page.locator('.startup-primary').evaluate(button => {
      const parent = button.closest('.startup-message').getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      return { top: rect.top - parent.top, bottom: parent.bottom - rect.bottom,
        outline: parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset) };
    });
    assert.ok(focus.top >= focus.outline && focus.bottom >= focus.outline,
      `Keyboard focus must remain visible at ${width}x${height}`);
    await page.getByRole('button', { name: '重试启动' }).click();
    await page.locator('.startup-diagnostic summary').click();
    const diagnostic = await page.locator('.startup-diagnostic pre').innerText();
    assert.match(diagnostic, /code: PLUGIN_UPDATE_RECOVERY_REQUIRED/);
    assert.doesNotMatch(diagnostic, /SECRET_TOKEN|private|secret-config/);
    await page.getByRole('button', { name: '退出应用' }).click();
    assert.deepEqual(await page.evaluate(() => window.startupTestCommands), ['retry', 'close']);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`Startup recovery surface ${width}x${height}: text, focus, diagnostics and actions passed`);
  }
} finally {
  await browser?.close();
  await server.close();
}
