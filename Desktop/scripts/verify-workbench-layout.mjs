import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { assertFocusVisible } from './assert-focus-visible.mjs';

const output = 'test-results/workbench-layout';
await mkdir(output, { recursive: true });
let preview;
let browser;
try {
  if (!process.env.WORKBENCH_PREVIEW_ORIGIN) {
    preview = await createServer({
      configFile: fileURLToPath(new URL('../vite.theme-preview.config.mjs', import.meta.url)),
      server: { host: '127.0.0.1', port: 0 },
    });
    await preview.listen();
  }
  const origin = (process.env.WORKBENCH_PREVIEW_ORIGIN || preview.resolvedUrls.local[0]).replace(/\/$/, '');
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 790 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const entry = name => page.locator('.sidebar-utility-links').getByRole('button', { name, exact: true });
  const cron = page.getByRole('region', { name: '定时任务', exact: true });
  const sites = page.getByRole('region', { name: '站点', exact: true });
  const search = cron.getByRole('searchbox', { name: '搜索定时任务' });
  const siteSearch = sites.getByRole('searchbox', { name: '搜索站点' });
  const scroller = cron.locator('.scheduled-scroll');
  const snapshot = name => page.screenshot({ path: `${output}/${name}.png`, animations: 'disabled' });
  const visit = (theme, view = 'cron', language = 'zh') =>
    page.goto(`${origin}/tests/fixtures/theme-pack.html?view=${view}&theme=${theme}&lang=${language}`);
  const innerColumn = header => header.evaluate(node => {
    const { x, width } = node.getBoundingClientRect();
    return [x + parseFloat(getComputedStyle(node).paddingInlineStart), width];
  });
  const aligned = async (workbench, list) => {
    const [left, width] = await innerColumn(workbench.locator('.workbench-heading'));
    assert.ok(width <= 1140);
    assert.ok(Math.abs((await workbench.locator(list).boundingBox()).x - left) < 1, 'Heading and body share the content column');
    return [left, width];
  };
  const assertFits = async (nodes, label) => {
    assert.deepEqual(await nodes.evaluateAll(elements => elements.filter(node => node.scrollWidth > node.clientWidth + 1)
      .map(node => node.className)), [], label);
  };
  const delayUsageRead = () => page.evaluate(() => {
    const read = window.desktop.usageOverview;
    window.desktop.usageOverview = async () => {
      window.desktop.usageOverview = read;
      await new Promise(resolve => { window.finishUsageRead = resolve; });
      delete window.finishUsageRead;
      return read();
    };
  });
  const finishUsageRead = () => page.evaluate(() => { window.finishUsageRead(); });
  const checkDates = async usage => {
    await usage.getByRole('button', { name: '近 7 天', exact: true }).click();
    const samples = usage.locator('.trend-sample');
    assert.equal(await samples.count(), 7);
    const [start, end] = await samples.evaluateAll(nodes => [nodes.at(-3), nodes.at(-1)]
      .map(node => node.getAttribute('aria-label').slice(0, 10)));
    await usage.getByRole('button', { name: '自定义日期', exact: true }).click();
    const dates = page.getByRole('dialog', { name: '选择日期范围' });
    await dates.getByRole('textbox', { name: '开始日期', exact: true }).fill(start);
    await dates.getByRole('textbox', { name: '结束日期', exact: true }).fill(end);
    await dates.getByRole('button', { name: '应用', exact: true }).click();
    await dates.waitFor({ state: 'hidden' });
    assert.equal(await samples.count(), 3);
    const total = await samples.evaluateAll(nodes => nodes.reduce((sum, node) =>
      sum + Number(node.getAttribute('aria-label').split('，')[1].replace(/[^\d]/g, '')), 0));
    assert.equal(await usage.getByTestId('trend-total').innerText(), total.toLocaleString('zh-CN'));
    await usage.getByRole('button', { name: '折线图', exact: true }).click();
    await usage.locator('.chart-line').waitFor();
  };
  const assertSearchRing = async field => {
    await field.focus();
    await field.evaluate(async input => {
      await Promise.all(input.parentElement.getAnimations().map(animation => animation.finished));
    });
    assert.ok(await field.evaluate(input => {
      const shell = input.parentElement;
      const style = getComputedStyle(shell);
      const extent = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      const rect = shell.getBoundingClientRect(), bounds = shell.closest('header').getBoundingClientRect();
      return getComputedStyle(input).outlineStyle === 'none' && style.outlineWidth === '1px'
        && style.outlineColor !== 'rgba(0, 0, 0, 0)' && extent === 3
        && rect.left - extent >= bounds.left && rect.right + extent <= bounds.right
        && rect.top - extent >= bounds.top && rect.bottom + extent <= bounds.bottom;
    }), 'Only the shared search shell has a complete focus ring');
  };
  await visit('light');
  await cron.locator('.scheduled-row').first().waitFor();
  const cronColumn = await aligned(cron, '.scheduled-list');
  const cronTitle = await cron.getByRole('heading', { name: '定时任务', exact: true }).boundingBox();
  await snapshot('01-schedules-light');
  await entry('站点').click();
  await sites.locator('.sites-list > li').first().waitFor();
  assert.deepEqual(await aligned(sites, '.sites-list'), cronColumn);
  await snapshot('02-sites-light');
  await assertSearchRing(siteSearch);
  await siteSearch.fill('stellar');
  assert.equal(await sites.locator('.sites-list > li').count(), 1);
  await siteSearch.press('Escape');
  assert.equal(await siteSearch.inputValue(), '');
  assert.equal(await sites.locator('.sites-list > li').count(), 6);
  const newSite = sites.getByRole('button', { name: '新建站点', exact: true });
  await newSite.click();
  const siteProject = sites.getByRole('button', { name: '项目 独立会话', exact: true });
  const siteProjectMenu = page.getByRole('menu', { name: '项目', exact: true });
  await siteProject.press('ArrowDown');
  await siteProjectMenu.waitFor();
  await page.getByRole('scrollbar', { name: '滚动项目列表' }).waitFor();
  assert.equal(await siteProjectMenu.evaluate(node => getComputedStyle(node).scrollbarWidth), 'none');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await siteProjectMenu.waitFor({ state: 'hidden' });
  assert.ok(await sites.locator('#sites-project').evaluate(node => node === document.activeElement));
  assert.equal(await sites.locator('#sites-project-value').textContent(), '选择本地文件夹…');
  await sites.getByRole('button', { name: '取消', exact: true }).click();
  await siteSearch.waitFor();
  await delayUsageRead();
  await entry('用量统计').click();
  const usage = page.getByRole('region', { name: '用量统计', exact: true });
  await usage.getByRole('status').filter({ hasText: '正在加载本机用量统计' }).waitFor();
  assert.equal(await usage.locator('.heat-cell').count(), 0);
  await finishUsageRead();
  const usageHeading = usage.locator('.workbench-heading');
  const heatmap = usage.getByRole('group', { name: '每日用量热力图' });
  const usageScroller = usage.locator('.usage-scroll');
  const sources = usageHeading.getByRole('group', { name: '统计来源' });
  const refresh = usageHeading.getByRole('button', { name: '刷新统计' });
  const usageThumb = usage.getByRole('scrollbar', { name: '用量页面滚动' });
  await heatmap.waitFor();
  assert.deepEqual(await aligned(usage, '.usage-summary'), cronColumn);
  const usageTitle = await usageHeading.getByRole('heading', { name: '用量', exact: true }).boundingBox();
  assert.equal(usageTitle.x, cronTitle.x);
  assert.ok(Math.abs(usageTitle.y - cronTitle.y) < 1, 'Usage and Schedules anchor the title at the same height');
  assert.equal(await usage.getByRole('navigation', { name: '用量页面' }).count(), 0);
  await usageThumb.waitFor();
  assert.equal(await usageScroller.evaluate(node => getComputedStyle(node).scrollbarWidth), 'none');
  await snapshot('03-usage-light');

  const selectedDay = heatmap.getByRole('button', { pressed: true });
  const initialDay = await usage.locator('.daily-analysis').getAttribute('data-date');
  await selectedDay.press('ArrowLeft');
  const nextDay = (await selectedDay.getAttribute('aria-label')).slice(0, 10);
  assert.notEqual(nextDay, initialDay);
  assert.equal(await usage.locator('.daily-analysis').getAttribute('data-date'), nextDay);
  await selectedDay.hover();
  const chartTooltip = page.getByRole('tooltip', { name: '图表数据' });
  await chartTooltip.waitFor();
  await usageScroller.evaluate(node => { node.scrollTop += 10; });
  await chartTooltip.waitFor({ state: 'hidden' });
  const tokenTotal = usage.locator('.usage-summary strong').first();
  const allTokens = await tokenTotal.innerText();
  await sources.getByRole('button', { name: '自定义第三方', exact: true }).click();
  await usage.getByText('第三方仅统计 Token，不提供费用估算。', { exact: true }).waitFor();
  const customTokens = await tokenTotal.innerText();
  assert.notEqual(customTokens, allTokens);
  const initialHeader = await usageHeading.boundingBox();
  await usageScroller.hover();
  await page.mouse.wheel(0, 270);
  await page.waitForFunction(() => document.querySelector('.usage-scroll').scrollTop > 0);
  assert.deepEqual(await usageHeading.boundingBox(), initialHeader, 'The header stays put during wheel scrolling');
  await delayUsageRead();
  await refresh.click();
  await usageHeading.getByRole('status').filter({ hasText: '刷新中' }).waitFor();
  assert.equal(await refresh.isDisabled(), true);
  assert.equal(await tokenTotal.innerText(), customTokens, 'Refreshing must keep reported values visible');
  assert.equal(await usage.locator('.usage-body.is-loading').count(), 0);
  await finishUsageRead();
  await usage.locator('.usage-body[aria-busy=false]').waitFor();
  assert.equal(await refresh.isEnabled(), true);
  assert.equal(await sources.getByRole('button', { name: '自定义第三方', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await usage.locator('.daily-analysis').getAttribute('data-date'), nextDay);
  await checkDates(usage);
  await usageThumb.press('Home');
  assert.equal(await usageScroller.evaluate(node => node.scrollTop), 0);
  await usageHeading.getByRole('button', { name: '返回会话', exact: true }).click();
  await usage.waitFor({ state: 'detached' });
  assert.ok(await entry('用量统计').evaluate(node => node === document.activeElement));
  await entry('定时任务').click();
  await cron.locator('.scheduled-row').first().waitFor();
  await assertSearchRing(search);
  await search.fill('发布前检查');
  assert.equal(await cron.locator('.scheduled-row').count(), 1);
  assert.equal(await cron.locator('.workbench-heading .workbench-count').textContent(), '1 项任务');
  assert.equal(await cron.getByRole('scrollbar', { name: '任务页面滚动' }).count(), 0, 'A short result list needs no thumb');
  await page.keyboard.press('Tab');
  const clear = cron.getByRole('button', { name: '清除搜索' });
  assert.ok(await clear.evaluate(node => node === document.activeElement));
  await page.keyboard.press('Enter');
  assert.equal(await search.inputValue(), '');
  assert.ok(await search.evaluate(node => node === document.activeElement));
  const project = cron.getByRole('button', { name: '筛选项目' });
  await project.click();
  const menu = page.getByRole('menu', { name: '筛选项目' });
  await menu.waitFor();
  await page.getByRole('scrollbar', { name: '筛选项目选项滚动' }).waitFor();
  assert.equal(await menu.evaluate(node => getComputedStyle(node).scrollbarWidth), 'none');
  await snapshot('04-project-menu');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  assert.ok(await project.evaluate(node => node === document.activeElement));
  await project.click();
  await menu.getByRole('menuitemradio', { name: '全部项目', exact: true }).click();
  const thumb = cron.getByRole('scrollbar', { name: '任务页面滚动' });
  await thumb.waitFor();
  const top = await cron.locator('header').boundingBox();
  await scroller.hover();
  await page.mouse.wheel(0, 520);
  await page.waitForFunction(() => document.querySelector('.scheduled-scroll').scrollTop > 0);
  assert.deepEqual(await cron.locator('header').boundingBox(), top);
  await thumb.focus();
  await page.keyboard.press('End');
  const history = scroller.locator('.scheduled-history summary');
  await history.click();
  assert.equal(await history.getAttribute('aria-expanded'), 'true');
  await history.locator('..').getByText('本轮已完成', { exact: true }).waitFor();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.querySelector('.scheduled-history').open);
  await page.setViewportSize({ width: 390, height: 540 });
  await visit('dark');
  await search.waitFor();
  await assertSearchRing(search);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 540 });
    const titleLines = await cron.getByRole('heading', { name: '定时任务', exact: true }).evaluate(node => {
      const text = document.createRange();
      text.selectNodeContents(node);
      return text.getClientRects().length;
    });
    assert.equal(titleLines, 1, `Schedules title fits on one line at ${width}px`);
    await assertFits(cron.locator('.workbench-heading, .scheduled-row, .scheduled-scroll'), `Schedules fits at ${width}px`);
  }
  await page.setViewportSize({ width: 390, height: 540 });
  await snapshot('05-schedules-narrow-dark');
  await cron.getByRole('button', { name: '创建任务', exact: true }).click();
  const create = cron.locator('form.scheduled-editor');
  await create.waitFor();
  await assertFocusVisible(page, create.getByRole('button', { name: '调度宿主' }), 'Cron host selector', { checkTreatment: true });
  await assertFocusVisible(page, create.getByRole('textbox', { name: '任务指令' }), 'Cron scrolled prompt', { checkTreatment: true });
  await snapshot('06-create-narrow-dark');

  await visit('dark', 'sites');
  await siteSearch.waitFor();
  await assertSearchRing(siteSearch);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 540 });
    await assertFits(sites.locator('.workbench-heading, .sites-list-entry'), `Sites fits at ${width}px`);
  }
  await page.setViewportSize({ width: 390, height: 540 });
  await visit('dark', 'usage');
  await heatmap.waitFor();
  await assertFocusVisible(page, refresh, 'Usage header refresh');
  await snapshot('07-usage-narrow-dark');
  await assertFocusVisible(page, selectedDay, 'Usage selected day');
  await checkDates(usage);
  const usageFit = '.workbench-heading, .workbench-title, .workbench-filters, .usage-page, .usage-scroll, .usage-trends, .chart-legend';
  for (const [lang, region] of [['zh', usage], ['en', page.getByRole('region', { name: 'Usage overview', exact: true })]]) {
    await page.setViewportSize({ width: 390, height: 540 });
    await visit('dark', 'usage', lang);
    await region.locator('.heat-grid').waitFor();
    for (const width of [390, 320, 840]) {
      await page.setViewportSize({ width, height: 540 });
      await assertFits(region.locator(usageFit), `Usage fits in ${lang} at ${width}px`);
    }
  }

  assert.equal(await page.evaluate(() => typeof window.desktop.onFilePreviewDrop), 'undefined');
  await assert.rejects(page.evaluate(() => window.desktop.releaseFilePreviewDrops(['offline-test-grant'])),
    /离线样例不执行系统、账户或文件操作/);
  await page.goto(`${origin}/tests/fixtures/usage-overview.html`);
  await page.getByRole('link', { name: '套餐与余额', exact: true }).waitFor();
  assert.equal(await page.getByRole('navigation', { name: '用量页面' }).count(), 1, 'The standalone preview retains its account navigation');
  assert.deepEqual(errors, []);
  console.log('PASS: shared Schedules, Sites and Usage layout; focus, wheel and trackless scrolling, project menu, history, Usage loading/refresh, filters, dates and charts, Chinese/English narrow layouts, standalone account navigation.');
} finally {
  try {
    await browser?.close();
  } finally {
    await preview?.close();
  }
}
