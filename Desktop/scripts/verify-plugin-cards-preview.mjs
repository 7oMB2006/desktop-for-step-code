import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const cacheDir = await mkdtemp(join(tmpdir(), 'dfsc-plugin-cards-vite-'));
const server = process.env.DESKTOP_PREVIEW_URL ? undefined : await createServer({
  cacheDir, server: { host: '127.0.0.1', port: 0 }, logLevel: 'warn',
});
await server?.listen();
const base = process.env.DESKTOP_PREVIEW_URL ?? `http://127.0.0.1:${server.httpServer.address().port}`;
const output = process.env.DESKTOP_PREVIEW_OUTPUT ?? 'test-results/plugin-cards';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
  const errors = [];
  const external = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === base) return route.continue();
    external.push(url.origin);
    return route.abort();
  });
  await page.goto(`${base}/tests/fixtures/plugin-center-live.html?cards=1`);
  const cards = page.locator('.pc-plugin-row');
  const bvr = cards.filter({ hasText: 'Bilibili Video Research' });
  const audio = cards.filter({ hasText: 'StepAudio' });
  const theme = cards.filter({ hasText: '星辰巡航' });
  const bvrStars = bvr.locator('.pc-stars');
  await cards.first().waitFor();
  assert.equal(await cards.count(), 6);
  assert.equal(await cards.locator('img').count(), 3);
  assert.equal(await cards.locator('img').evaluateAll(images => images.every(image => image.complete && image.naturalWidth > 0)), true);
  assert.equal(await theme.getByRole('switch').count(), 0);
  assert.equal(await bvr.getByText('版本不符', { exact: true }).isVisible(), true);
  assert.equal(await audio.getByRole('button', { name: '界面入口' }).isVisible(), true);
  assert.match(await bvr.locator('.pc-compact-description').innerText(), /基于字幕、语音和画面/);
  assert.match(await audio.locator('.pc-compact-source').innerText(), /dfsc-community/);
  assert.equal(await theme.locator('.pc-category-tag').innerText(), '界面主题');
  assert.equal(await theme.locator('.pc-stars, .pc-github-mark').count(), 0, 'no GitHub metadata without a repository');
  assert.equal(await bvrStars.innerText(), '20');
  assert.match(await bvrStars.getAttribute('title'), /GitHub Stars：20，查询于/);
  assert.equal(await cards.filter({ hasText: 'Playwright' }).locator('.pc-stars').innerText(), '4万');
  const starBox = await bvrStars.boundingBox();
  const footerBox = await bvr.locator('.pc-compact-footer').boundingBox();
  assert.ok(starBox.y + starBox.height <= footerBox.y && Math.abs(starBox.x + starBox.width - footerBox.x - footerBox.width) < 1,
    'GitHub stars sit at the right edge above the footer');
  assert.equal(await bvr.locator('.pc-category-tag').first().evaluate(el => {
    const style = getComputedStyle(el);
    return Number(style.fontWeight) >= 600 && style.backgroundColor !== 'rgba(0, 0, 0, 0)';
  }), true);
  assert.equal(await cards.locator('.pc-compact-description').count(), 6);
  const messages = page.getByRole('button', { name: '插件消息', exact: true });
  const messagePanel = page.getByRole('dialog', { name: '插件消息', exact: true });
  const marketplaces = page.getByRole('tab', { name: '市场来源' });
  assert.equal(await messages.getAttribute('data-level'), 'notice');
  assert.equal(await messagePanel.isVisible(), false);
  assert.equal(await page.getByText(/MCP declarations saved/).isVisible(), false);
  assert.equal(await page.locator('.plugin-center').evaluate(element => {
    const reference = document.createElement('span');
    reference.className = 'workbench-surface';
    element.parentElement.append(reference);
    const color = getComputedStyle(reference).backgroundColor;
    reference.remove();
    return color.startsWith('rgb(') && getComputedStyle(element).backgroundColor === color;
  }), true, 'plugin center uses the shared solid surface');
  const title = await page.getByRole('heading', { name: '插件', exact: true }).boundingBox();
  const source = await marketplaces.boundingBox();
  const trigger = await messages.boundingBox();
  assert.ok(Math.abs(title.y + title.height / 2 - source.y - source.height / 2) < 2);
  assert.ok(trigger.x >= source.x + source.width, 'messages follow marketplaces in the header');
  const firstCard = await cards.first().boundingBox();
  await messages.press('Enter');
  await messagePanel.waitFor();
  await messagePanel.getByText(/MCP declarations saved/).waitFor();
  assert.deepEqual(await cards.first().boundingBox(), firstCard, 'opening messages does not shift the cards');
  await page.screenshot({ path: join(output, 'messages-dark.png') });
  await page.keyboard.press('Escape');
  await messagePanel.waitFor({ state: 'hidden' });
  assert.equal(await messages.evaluate(element => element === document.activeElement), true);
  const geometry = async () => cards.evaluateAll(elements => elements.map(el => {
    const rect = el.getBoundingClientRect();
    return { width: Math.round(rect.width), height: Math.round(rect.height), top: Math.round(rect.top) };
  }));
  const layouts = new Map();
  for (const [variant, screenshot] of [['紧凑', 'compact-dark.png'], ['当前', 'current-dark.png']]) {
    await page.getByRole('button', { name: variant, exact: true }).click();
    for (const [width, columns] of [[1920, 2], [1600, 2], [390, 1], [320, 1]]) {
      await page.setViewportSize({ width, height: 1000 });
      const layout = await geometry();
      const rows = new Map();
      for (const { top } of layout) rows.set(top, (rows.get(top) ?? 0) + 1);
      assert.deepEqual([...rows.values()], Array(6 / columns).fill(columns), `${variant}: ${columns} per row at ${width}px`);
      if (width === 1600) {
        layouts.set(variant, layout);
        await page.screenshot({ path: join(output, screenshot) });
      }
    }
  }
  const compact = layouts.get('紧凑');
  const original = layouts.get('当前');
  assert.equal(compact[0].width, original[0].width, 'compare both variants at the same card width');
  assert.ok(compact[0].height < original[0].height * .65, 'compact card should materially reduce height');
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.getByRole('button', { name: '紧凑', exact: true }).click();

  const toggle = bvr.getByRole('switch');
  const more = bvr.getByRole('button', { name: 'Bilibili Video Research 更多操作' });
  const guide = bvr.getByRole('button', { name: '使用说明', exact: true });
  const repository = bvr.getByRole('link', { name: '打开 Bilibili Video Research GitHub 项目', exact: true });
  const repositoryUrl = 'https://github.com/7oMB2006/Bilibili-Video-Research';
  const uninstall = bvr.getByRole('button', { name: '卸载 Bilibili Video Research', exact: true });
  assert.equal(await more.count(), 0, 'wide cards expose actions without an overflow menu');
  assert.equal(await repository.locator('.pc-github-mark').isVisible(), true);
  assert.equal(await repository.getAttribute('href'), repositoryUrl);
  assert.equal(await repository.getAttribute('target'), '_blank');
  assert.equal(await repository.getAttribute('rel'), 'noopener noreferrer');
  await guide.click();
  await page.getByRole('tabpanel', { name: '使用说明', exact: true }).waitFor();
  await page.getByRole('button', { name: '全部插件', exact: true }).click();
  await uninstall.click();
  const removal = page.getByRole('dialog');
  await removal.waitFor();
  assert.equal(await cards.count(), 6, 'wide action must not uninstall before confirmation');
  await page.keyboard.press('Escape');
  await removal.waitFor({ state: 'hidden' });

  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  await bvr.getByRole('button', { name: '重载 Bilibili Video Research', exact: true }).click();
  const notice = page.getByText('Bilibili Video Research 已重载', { exact: true });
  await notice.waitFor();
  await page.locator('.pc-reload-notice .notice-toast button').click();
  await page.setViewportSize({ width: 390, height: 1000 });
  await more.waitFor();
  assert.equal(await bvrStars.isVisible(), true, 'the star count stays visible on narrow cards');
  assert.equal(await guide.count() + await repository.count() + await uninstall.count(), 0,
    'narrow cards expose actions only through the menu');
  await more.press('Enter');
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'menuitem');
  await page.keyboard.press('ArrowDown');
  const repositoryMenuItem = page.getByRole('menuitem', { name: '打开 GitHub 项目' });
  assert.equal(await repositoryMenuItem.evaluate(el => el === document.activeElement), true);
  assert.equal(await repositoryMenuItem.locator('.pc-github-mark').isVisible(), true);
  await page.keyboard.press('Escape');
  assert.equal(await more.evaluate(el => el === document.activeElement), true);
  await page.evaluate(() => {
    window.open = (url, target, features) => { window.lastRepositoryOpen = [url, target, features]; };
  });
  await more.click();
  await repositoryMenuItem.click();
  assert.deepEqual(await page.evaluate(() => window.lastRepositoryOpen), [repositoryUrl, '_blank', 'noopener,noreferrer']);
  await more.click();
  await page.getByRole('menuitem', { name: '卸载插件' }).click();
  await removal.waitFor();
  assert.equal(await cards.count(), 6, 'narrow action must not uninstall before confirmation');
  await page.keyboard.press('Escape');
  await removal.waitFor({ state: 'hidden' });
  await more.click();
  const actionsMenu = page.getByRole('menu', { name: 'Bilibili Video Research 更多操作' });
  await actionsMenu.waitFor();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await actionsMenu.waitFor({ state: 'hidden' });
  await guide.waitFor();
  assert.equal(await bvr.getByRole('button', { name: '查看 Bilibili Video Research 使用说明' })
    .evaluate(el => el === document.activeElement), true, 'focus stays on the card when resize closes the menu');
  await bvr.getByRole('button', { name: /作者声明/ }).click();
  assert.equal(await page.getByRole('dialog').getByText('BVR 本体', { exact: true }).isVisible(), true);
  await page.keyboard.press('Escape');
  await audio.getByRole('button', { name: '界面入口' }).click();
  await page.getByRole('button', { name: '在右栏打开', exact: true }).click();
  await page.getByText('已打开 · 1', { exact: true }).waitFor();
  await page.getByRole('button', { name: '关闭右栏', exact: true }).click();
  await page.getByText('未打开', { exact: true }).waitFor();
  await page.getByRole('button', { name: '全部插件', exact: true }).click();
  await page.getByRole('tab', { name: /发现/ }).click();
  assert.equal(await page.locator('.pc-compact-card').count(), 0, 'discovery remains unchanged');
  await page.getByRole('tab', { name: /已安装/ }).click();
  const noOverflow = async width => {
    await page.setViewportSize({ width, height: 840 });
    const issues = await page.locator('.pc-page-header, .pc-catalog-toolbar, .pc-compact-grid, .pc-compact-card, .pc-compact-header, .pc-compact-metadata, .pc-compact-warnings, .pc-compact-footer, .pc-compact-actions').evaluateAll(elements => {
      const overflow = elements.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className);
      if (document.documentElement.scrollWidth > innerWidth) overflow.push('document');
      for (const description of document.querySelectorAll('.pc-compact-description')) {
        if (description.getBoundingClientRect().height > 2 * parseFloat(getComputedStyle(description).lineHeight) + 1)
          overflow.push('overlong description');
      }
      for (const footer of elements.filter(el => el.classList.contains('pc-compact-actions'))) {
        const centers = [...footer.children].filter(el => el.getClientRects().length).map(el => {
          const box = el.getBoundingClientRect();
          return box.top + box.height / 2;
        });
        if (Math.max(...centers) - Math.min(...centers) > 3) overflow.push('misaligned actions');
      }
      return overflow;
    });
    assert.deepEqual(issues, [], `no horizontal overflow or action wrap at ${width}px`);
  };
  for (const width of [1600, 1100, 860, 640, 390, 320]) await noOverflow(width);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '切换明暗主题' }).click();
  await messages.click();
  await messagePanel.waitFor();
  const panelBox = await messagePanel.boundingBox();
  assert.ok(panelBox.x >= 12 && panelBox.x + panelBox.width <= 378 && panelBox.y + panelBox.height <= 832, JSON.stringify(panelBox));
  await messagePanel.getByRole('button', { name: '关闭插件消息' }).click();
  await page.screenshot({ path: join(output, 'compact-narrow-light.png') });
  await page.getByRole('button', { name: '切换为英文' }).click();
  await noOverflow(320);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, [], 'no remote resources or plugin processes');
  console.log(JSON.stringify({ compact, original, screenshots: output }));
} finally {
  await browser.close();
  await server?.close();
  await removeTestProfile(cacheDir);
}
