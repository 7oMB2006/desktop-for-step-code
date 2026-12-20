import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';
import { chromium } from 'playwright';
import { expandSidebarFixture } from './expand-sidebar-fixture.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = resolve(root, 'test-results/sidebar-interaction');
const outDir = resolve(output, 'acceptance-site');
await mkdir(output, { recursive: true });
await build({ root, base: './', logLevel: 'warn',
  build: { outDir, emptyOutDir: true, rolldownOptions: { input: resolve(root, 'tests/fixtures/long-session-interaction.html') } } });
const server = await preview({ root, configFile: false, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } });
let browser;
let page;
const errors = [], gates = [];
try {
  browser = await chromium.launch({ headless: true,
    ...(process.env.DESKTOP_BROWSER_CHANNEL ? { channel: process.env.DESKTOP_BROWSER_CHANNEL } : {}) });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => errors.push(error.message));
  const url = `http://127.0.0.1:${server.httpServer.address().port}/tests/fixtures/long-session-interaction.html`;
  await page.goto(`${url}?size=short`);
  const more = page.getByRole('button', { name: 'Show more', exact: true });
  const countRows = count => page.waitForFunction(n => document.querySelectorAll('.session-row').length === n, count);
  await more.waitFor();
  await countRows(5);
  await more.click();
  await countRows(15);
  assert.equal(await page.locator('.workspace-tree').evaluate(node => node.scrollTop), 0);
  await more.press('Enter');
  await countRows(25);
  await page.waitForFunction(() => document.activeElement?.parentElement?.dataset.reorderId === 'session-15');
  await expandSidebarFixture(page, 180);
  await page.getByRole('button', { name: 'Show less', exact: true }).click();
  await countRows(5);
  await expandSidebarFixture(page, 180);
  gates.push('initial-five-ten-more-keyboard-scroll-and-collapse');
  const row = id => page.locator(`.session-row[data-reorder-id="${id}"]`);
  await page.evaluate(() => {
    window.sidebarRetainedRow = document.querySelector('[data-reorder-id="session-7"]');
    window.interactionFixture.setRuntimes([{ runtimeId: 'peer', sessionId: 'session-7', cwd: 'D:\\Projects\\Performance', status: 'running' }]);
  });
  await row('session-7').locator('.session-activity.running').waitFor();
  assert.equal(await row('session-7').getAttribute('data-reorder-locked'), 'true');
  for (const status of ['waiting', 'failed', 'completed']) {
    await page.evaluate(status => window.interactionFixture.setRuntimes([
      { runtimeId: 'peer', sessionId: 'session-7', cwd: 'D:\\Projects\\Performance', status },
    ], status === 'completed' ? ['session-7'] : []), status);
    await row('session-7').locator(`.session-activity.${status}`).waitFor();
  }
  await page.evaluate(() => window.interactionFixture.setRuntimes([
    { runtimeId: 'peer', sessionId: 'session-7', cwd: 'D:\\Projects\\Performance', status: 'completed' },
  ]));
  await row('session-7').locator('.session-activity.idle').waitFor({ state: 'attached' });
  assert.equal(await row('session-7').getAttribute('data-reorder-locked'), 'false');
  gates.push('live-runtime-status-unread-and-drag-lock');

  await page.evaluate(() => window.interactionFixture.setRuntimes([
    { runtimeId: 'peer', sessionId: 'session-7', cwd: 'D:\\Projects\\Performance', status: 'idle', name: 'Renamed peer' },
  ]));
  await row('session-7').getByText('Renamed peer', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.sidebarRetainedRow === document.querySelector('[data-reorder-id="session-7"]')), true);
  await row('session-7').locator('.icon-button').click();
  await page.locator('.sidebar-context [role="menuitem"]').filter({ hasText: 'Copy session reference' }).click();
  await page.locator('.sidebar-context').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.interactionFixture.copiedText), 'stepcode-desktop://sessions/session-7');
  await page.evaluate(() => window.interactionFixture.setNavigationDelays(30, 600));
  await row('session-7').locator('button').first().click();
  await page.waitForFunction(() => document.querySelector('.window-session-title')?.textContent === 'Renamed peer'
    && document.querySelector('.composer-wrap')?.getAttribute('aria-busy') === 'true');
  await page.waitForFunction(() => document.querySelector('.window-session-title')?.textContent === 'Renamed peer'
    && document.querySelector('.composer-wrap')?.getAttribute('aria-busy') !== 'true');
  gates.push('retained-row-current-name-menu-and-navigation');

  await page.evaluate(async () => {
    const remaining = window.interactionFixture.sessions.slice(3).map(session => session.id);
    await window.desktop.preferences({ sessionOrder: [...remaining, 'session-2', 'session-1', 'session-0'] });
    window.interactionFixture.updateSessions(window.interactionFixture.sessions);
  });
  await page.waitForFunction(() => document.querySelector('[data-reorder-kind="workspace"] .session-row')?.dataset.reorderId === 'session-3');
  const expectedOrder = await page.locator('[data-reorder-kind="workspace"] .session-row')
    .evaluateAll(rows => rows.map(row => row.dataset.reorderId).filter(id => id !== 'session-1'));
  expectedOrder.splice(expectedOrder.indexOf('session-2'), 0, 'session-1');
  // Verify the entire current order, not just the moved pair from an old closure.
  await row('session-1').locator('button').first().press('Alt+ArrowUp');
  await page.waitForFunction(expected => {
    const rows = [...document.querySelectorAll('[data-reorder-kind="workspace"] .session-row')].map(row => row.dataset.reorderId);
    return JSON.stringify(rows) === JSON.stringify(expected);
  }, expectedOrder);
  gates.push('latest-sibling-order-keyboard-action');

  await page.evaluate(() => {
    for (const id of ['session-8', 'session-9', 'session-10'])
      document.querySelector(`.session-row[data-reorder-id="${id}"] > button`).click();
  });
  await page.waitForFunction(() => document.querySelector('.session-row.selected')?.dataset.reorderId === 'session-10'
    && document.querySelector('.composer-wrap')?.getAttribute('aria-busy') !== 'true');
  assert.equal((await page.evaluate(() => window.desktop.snapshot())).state.sessionId, 'session-10');
  gates.push('rapid-latest-selection');

  for (const theme of ['light', 'dark']) for (const width of [1440, 760, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${url}?size=short&theme=${theme}`);
    await page.waitForFunction(() => !document.querySelector('.new-chat')?.disabled);
    if (width <= 760) await page.locator('.window-sidebar-toggle[aria-expanded=false]').click();
    const toggle = page.locator('[data-reorder-kind="workspace"] .workspace-toggle').first();
    await page.keyboard.press('Tab');
    await toggle.focus();
    assert.equal(await toggle.evaluate(element => element === document.activeElement), true);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: resolve(output, `sidebar-${theme}-${width}.png`) });
    const session = row('session-1').locator('button').first();
    const before = await session.boundingBox();
    await page.mouse.move(width - 10, 15);
    await session.hover();
    const tip = page.locator('.app-tooltip.session-tip');
    await tip.locator('time').waitFor();
    await tip.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
    assert.match(await tip.locator('time').innerText(), /ago|Just now/);
    assert.equal(await tip.locator('strong').innerText(), 'Performance 2');
    assert.deepEqual(await session.boundingBox(), before);
    const box = await tip.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 900);
    await page.screenshot({ path: resolve(output, `session-tip-${theme}-${width}.png`) });
    await page.mouse.move(width - 10, 15);
    await tip.waitFor({ state: 'detached' });
  }
  gates.push('session-tooltip-age-without-row-reflow');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const toggle = page.locator('[data-reorder-kind="workspace"] .workspace-toggle').first();
  await toggle.click();
  await page.waitForFunction(() => document.querySelector('[data-reorder-kind="workspace"] .workspace-toggle')?.getAttribute('aria-expanded') === 'false');
  gates.push('light-dark-narrow-focus-and-reduced-motion');
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto(`${url}?size=short&language=zh`);
  const target = row('session-1').locator('button').first();
  await target.waitFor();
  const modified = await target.getAttribute('data-session-modified');
  await page.clock.setFixedTime(new Date(Date.parse(modified) + 18 * 3600_000));
  await page.evaluate(() => window.interactionFixture.setRuntimes([
    { runtimeId: 'peer', sessionId: 'session-1', cwd: 'D:\\Projects\\Performance', status: 'idle',
      name: '杂项修复：内置浏览器黑屏、动态壁纸以及左栏会话时间' },
  ]));
  await target.getByText(/杂项修复/).waitFor();
  await target.focus();
  const age = page.locator('.session-tip time');
  await age.waitFor();
  assert.equal(await age.innerText(), '18 小时前');
  await page.screenshot({ path: resolve(output, 'session-tip-zh.png'), clip: { x: 0, y: 240, width: 600, height: 270 } });
  await page.keyboard.press('Escape');
  await age.waitFor({ state: 'detached' });
  gates.push('chinese-session-age-keyboard-focus-and-dismiss');
  assert.deepEqual(errors, []);
  await writeFile(resolve(output, 'acceptance.json'), JSON.stringify({ gates, errors }, null, 2) + '\n');
  console.log(JSON.stringify({ gates, errors }));
} catch (error) {
  await page?.screenshot({ path: resolve(output, 'acceptance-failure.png') }).catch(() => {});
  await writeFile(resolve(output, 'acceptance-failure.json'), JSON.stringify({ gates, errors, failure: String(error) }, null, 2) + '\n');
  throw error;
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
