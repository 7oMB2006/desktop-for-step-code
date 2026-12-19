import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const [width, theme, lang] of [[960, 'dark', 'zh'], [390, 'light', 'en']]) {
    await page.setViewportSize({ width, height: 600 });
    await page.emulateMedia({ reducedMotion: width < 500 ? 'reduce' : 'no-preference' });
    await page.goto(`${server.resolvedUrls.local[0]}tests/fixtures/provider-review.html?theme=${theme}&lang=${lang}`);
    const button = name => page.getByRole('button', { name, exact: true });
    const provider = name => page.locator('.provider-list button').filter({ hasText: name });
    const name = page.locator('.provider-name');
    const fieldset = page.locator('.provider-editor fieldset');
    const alert = page.locator('.provider-review [role=alert]');
    const cancel = button(lang === 'zh' ? '取消' : 'Cancel');
    const discard = button(lang === 'zh' ? '放弃' : 'Discard');
    await name.fill('Draft');
    await provider('Beta').click();
    const first = await alert.elementHandle();
    assert.ok(await fieldset.evaluate(node => node.scrollHeight > node.clientHeight && node.scrollTop === 0));
    assert.ok(await cancel.evaluate(node => node === document.activeElement));
    assert.equal(await alert.evaluate(node => getComputedStyle(node).animationName.includes('permission-review-flow')), width >= 500);
    assert.ok(await page.locator('.provider-save').evaluate(node =>
      node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().bottom <= innerHeight));
    const rows = await page.locator('.provider-save button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
    assert.equal(rows.length, 4);
    assert.equal(new Set(rows).size, width >= 500 ? 1 : 2);
    await provider('Gamma').click();
    assert.ok(!await first.evaluate(node => node.isConnected));
    assert.match(await alert.innerText(), /Beta/);
    await page.screenshot({ path: `test-results/provider-review/${theme}.png` });
    await cancel.click();
    assert.equal(await name.inputValue(), 'Draft');
    await provider('Beta').click();
    await page.locator('.provider-save button[type=submit]').click();
    await page.locator('.provider-save [role=status] svg').waitFor();
    assert.equal(await name.inputValue(), 'Draft');
    await name.fill('Draft 2');
    await provider('Beta').click();
    await provider('Gamma').click();
    await discard.press('Enter');
    assert.equal(await name.inputValue(), 'Beta');
    await button(lang === 'zh' ? '移除供应商' : 'Remove provider').click();
    await provider('Gamma').click();
    await cancel.click();
    assert.equal(await name.inputValue(), 'Beta');
    await name.fill('New draft');
    await page.locator('.provider-heading button').click();
    await discard.click();
    await button(lang === 'zh' ? '创建自定义供应商' : 'Create custom provider').waitFor();
  }
  assert.deepEqual(errors, []);
  console.log('Provider review passed');
} finally {
  await browser?.close();
  await server.close();
}
