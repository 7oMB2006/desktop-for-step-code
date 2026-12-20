import assert from 'node:assert/strict';

export async function verifyCommunityMarketplaceUi({ browser, base }) {
  const preview = mode => `${base}/tests/fixtures/plugin-center-live.html?community=${mode}`;
  const page = await browser.newPage({ viewport: { width: 760, height: 820 } });
  try {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(preview('retry'));
    const sources = page.getByRole('tab', { name: '市场来源' });
    const discover = page.getByRole('tab', { name: '发现' });
    const row = page.locator('.pc-community-source');
    const add = row.getByRole('button', { name: '添加社区市场' });
    const added = row.getByText('已添加', { exact: true });
    const example = page.getByText('Community Example', { exact: true });

    await discover.click();
    assert.equal(await row.count(), 0);
    assert.equal(await example.count(), 0);
    await sources.click();
    await add.waitFor();
    await row.locator('img').evaluate(img => img.decode());
    await add.click();
    const messages = page.getByRole('button', { name: '插件消息', exact: true });
    await page.waitForFunction(() => document.querySelector('.pc-messages-trigger')?.dataset.level === 'error');
    const feedback = page.getByRole('dialog', { name: '插件消息', exact: true });
    const failure = feedback.getByText('市场操作失败，请检查来源、网络和 Git 环境。', { exact: true });
    const closeFeedback = async () => {
      await feedback.getByRole('button', { name: '关闭插件消息', exact: true }).click();
      await feedback.waitFor({ state: 'hidden' });
    };
    await failure.waitFor();
    await closeFeedback();
    await add.click();
    await added.waitFor();
    assert.equal(await feedback.isVisible(), false, 'A successful retry must not reopen the previous error');
    assert.equal(await messages.getAttribute('data-level'), 'error', 'The previous error remains available for review');
    await messages.click();
    await failure.waitFor();
    await closeFeedback();
    assert.equal(await sources.getAttribute('aria-selected'), 'true');
    assert.equal(await add.count(), 0);
    await discover.click();
    await example.waitFor();
    assert.equal(await row.count(), 0);
    await sources.click();
    await row.getByRole('button', { name: '移除市场 DFSC 社区市场' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认' }).click();
    await add.waitFor();
    assert.equal(await sources.getAttribute('aria-selected'), 'true');

    await page.goto(preview('existing'));
    await sources.click();
    await added.waitFor();
    assert.equal(await page.locator('.pc-source-row').count(), 2, 'Existing SSH source must only have one row');
    assert.equal(await add.count(), 0);

    await page.goto(preview('lookalike'));
    await sources.click();
    await add.waitFor();
    assert.equal(await added.count(), 0, 'A matching market name must not identify the community repository');
    await page.goto(preview('local'));
    await sources.click();
    const local = page.locator('.pc-source-row').filter({ hasText: 'wallpaper-pilot-local' });
    await local.getByRole('button', { name: '关联目录' }).click();
    await local.getByRole('checkbox').check();
    await page.waitForFunction(() => document.querySelector('.pc-local-watch input:checked:not(:disabled)'));
    for (const language of ['zh', 'en']) {
      await page.evaluate(detail => dispatchEvent(new CustomEvent('plugin-center-language', { detail })), language);
      await page.getByRole('button', { name: language === 'zh' ? '从文件夹添加' : 'Add from folder' }).waitFor();
      for (const theme of ['light', 'dark']) {
        await page.evaluate(value => window.pluginCenterTest.theme(value), theme);
        for (const width of [390, 760, 1440]) {
          await page.setViewportSize({ width, height: 820 });
          assert.equal(await local.getByRole('checkbox').isChecked(), true);
          const overflow = await page.locator('.pc-local-actions,.pc-source-row,.pc-local-watch,.pc-local-actions button')
            .evaluateAll(items => items.filter(item => item.scrollWidth > item.clientWidth + 1).map(item => item.className));
          assert.deepEqual(overflow, [], `${language}/${theme}/${width}: local source controls fit`);
        }
      }
    }
    assert.deepEqual(errors, []);
    console.log('Community marketplace UI: preset add and retry, tab retention, discover, removal, and source recognition passed.');
  } finally {
    await page.close();
  }
}
