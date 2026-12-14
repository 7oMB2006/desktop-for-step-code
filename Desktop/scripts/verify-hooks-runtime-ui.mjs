import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';

await mkdir('test-results', { recursive: true });
let preview;
let browser;
try {
  if (!process.env.DESKTOP_PREVIEW_URL) {
    preview = await createServer({ server: { host: '127.0.0.1', port: 0 } });
    await preview.listen();
  }
  const base = process.env.DESKTOP_PREVIEW_URL ?? preview.resolvedUrls.local[0].replace(/\/$/, '');
  const url = `${base}/tests/fixtures/hooks-runtime-ui.html`;
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 930 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const screen = id => page.getByRole('navigation', { name: 'Fixture view' }).getByRole('button', { name: id, exact: true }).click();
  const cancel = type => page.evaluate(type => { window.hookRuntimeFixture.cancelNext = type; }, type);
  const fail = (type, code) => page.evaluate(value => { window.hookRuntimeFixture.failNext = value; }, { type, code });
  const active = selector => page.evaluate(selector => document.activeElement?.matches(selector), selector);
  const overflow = () => page.locator('.settings-content').evaluate(el => el.scrollWidth > el.clientWidth + 1);
  await page.goto(url);
  const stale = page.locator('[data-hook-runtime-grant="guard-writes"]');
  await stale.getByText('Handler unavailable; still blocking').waitFor();
  const offline = page.locator('[data-hook-runtime-grant="offline-guard"]');
  await offline.getByText('Required protection configured', { exact: true }).waitFor();
  assert.equal(await offline.getAttribute('data-hook-status'), 'unavailable');
  const disclosure = stale.locator('summary');
  await disclosure.focus();
  await disclosure.press('Enter');
  await stale.getByText('Can block, require confirmation or amend the project-relative target path').waitFor();
  await disclosure.press('Enter');
  await stale.locator('details:not([open])').waitFor({ state: 'attached' });
  assert.equal(await active('.hooks-runtime-disclosure summary'), true);

  await screen('plugin');
  await page.getByTestId('plugin-runtime-project').selectOption('alpha');
  const handler = page.locator('[data-hook-runtime-handler="review-edits"]');
  await handler.getByTestId('plugin-runtime-review').click();
  const grant = handler.getByTestId('plugin-runtime-grant');
  const recipe = handler.locator('[data-hook-binding="verify"]');
  const endpoint = handler.locator('[data-hook-binding="send"]');
  assert.equal(await grant.isDisabled(), true);
  assert.deepEqual(await recipe.locator('option').evaluateAll(elements => elements.map(option => option.value)), ['', 'recipe-alpha']);
  assert.deepEqual(await endpoint.locator('option').evaluateAll(elements => elements.map(option => option.value)), ['', 'http-alpha']);
  await recipe.selectOption('recipe-alpha');
  await handler.getByText('["--verify","reports with spaces"]', { exact: true }).waitFor();
  assert.equal(await grant.isDisabled(), true);
  await endpoint.selectOption('http-alpha');
  await cancel('authorize');
  await grant.click();
  await page.waitForFunction(() => window.hookRuntimeFixture.calls.some(call => call.type === 'authorize'));
  await handler.getByText('Not authorized', { exact: true }).waitFor();
  assert.equal(await grant.isEnabled(), true);
  await page.waitForFunction(() => document.activeElement?.matches('[data-testid="plugin-runtime-grant"]'));
  assert.equal(await endpoint.inputValue(), 'http-alpha');
  assert.equal(await page.getByRole('alert').count(), 0);
  await fail('authorize', 'runner:invalid-module');
  await grant.click();
  await handler.getByRole('alert').getByText(/WASM module does not match the Hooks runtime protocol/).waitFor();
  assert.equal(await endpoint.inputValue(), 'http-alpha', 'ABI validation must retain resource bindings');
  await grant.click();
  await handler.getByTestId('plugin-runtime-revoke').waitFor();
  assert.equal(await handler.getByText('Enabled', { exact: true }).isVisible(), true, 'grant UUID is not the declaration revision');
  assert.deepEqual(await page.evaluate(() => window.hookRuntimeFixture.calls.filter(call => call.type === 'authorize').at(-1).input), {
    ref: 'fixture-verified-package', projectRef: 'alpha', handlerId: 'review-edits', revision: 'review-edits-declaration-hash',
    protection: false, bindings: { verify: 'recipe-alpha', send: 'http-alpha' },
  });

  const protect = page.locator('[data-hook-runtime-handler="guard-writes"]');
  await protect.getByText('Previous revision unavailable; still blocking').waitFor();
  await protect.getByTestId('plugin-runtime-review').click();
  assert.equal(await protect.getByTestId('hooks-runtime-protection').isChecked(), true);
  assert.equal(await protect.getByTestId('hooks-runtime-protection').isDisabled(), true);
  await page.screenshot({ path: 'test-results/hooks-runtime-plugin-review.png' });
  await screen('workspace');
  await page.getByTestId('plugin-runtime-panel-tab').click();
  const output = page.getByTestId('plugin-runtime-panel');
  await output.getByText('result-for-alpha', { exact: true }).waitFor();
  await page.getByTestId('plugin-runtime-panel-project').selectOption('beta');
  await output.getByText('result-for-beta', { exact: true }).waitFor();
  assert.equal(await output.getByText('result-for-alpha', { exact: true }).count(), 0);

  await screen('settings');
  const removeOffline = page.getByRole('button', { name: 'Remove resource Offline callback' });
  await removeOffline.click();
  await removeOffline.waitFor({ state: 'detached' });
  await stale.getByTestId('hooks-runtime-disable').click();
  await stale.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.hookRuntimeFixture.calls.find(call => call.type === 'disable').input),
    { key: 'guard-required', revision: 'old-grant-uuid' });
  await page.getByTestId('hooks-local-new').click();
  assert.equal(await active('[data-testid="hooks-local-project"]'), true);
  await page.getByTestId('hooks-local-project').selectOption('alpha');
  await page.getByTestId('hooks-local-id').fill('local-check');
  await page.getByTestId('hooks-local-event').selectOption('tool.beforeExecute');
  await page.getByTestId('hooks-local-category').selectOption('write');
  await page.locator('[data-hook-field="tool.projectPath"]').check();
  await page.getByTestId('hooks-local-amend').check();
  const scriptForm = page.getByRole('form', { name: 'Configure local script' });
  await scriptForm.getByRole('button', { name: 'Add argument' }).click();
  await scriptForm.getByRole('textbox', { name: 'Argument 1' }).fill('with spaces');
  await cancel('choose');
  await page.getByTestId('hooks-local-choose').click();
  await page.waitForFunction(() => window.hookRuntimeFixture.calls.filter(call => call.type === 'choose').length === 1);
  assert.equal(await scriptForm.getByRole('textbox', { name: 'Argument 1' }).inputValue(), 'with spaces');
  await fail('choose', 'runner:invalid-script');
  await page.getByTestId('hooks-local-choose').click();
  await scriptForm.getByRole('alert').getByText(/UTF-8 \.cjs file \(up to 128 KiB, not a link\)/).waitFor();
  assert.equal(await scriptForm.getByRole('textbox', { name: 'Argument 1' }).inputValue(), 'with spaces');
  await page.getByTestId('hooks-local-choose').click();
  const review = page.getByTestId('hooks-local-review');
  await review.getByText('C:/Isolated Hook paths/check.cjs', { exact: true }).waitFor();
  await review.getByText('C:/Staged runtime/node.exe', { exact: true }).waitFor();
  await review.getByText('ab'.repeat(32), { exact: true }).waitFor();
  await review.getByText('["with spaces"]', { exact: true }).waitFor();
  assert.equal(await review.getByText(/outside a sandbox/).isVisible(), true);
  assert.equal(await active('#root .hooks-runtime-review h4'), true, 'the file review takes focus once');
  const requireProtection = review.getByTestId('hooks-runtime-protection');
  assert.equal(await requireProtection.isChecked(), false);
  await requireProtection.check();
  await cancel('local');
  await review.getByTestId('hooks-local-authorize').click();
  await page.waitForFunction(() => window.hookRuntimeFixture.calls.some(call => call.type === 'local'));
  assert.equal(await requireProtection.isChecked(), true);
  assert.equal(await page.getByRole('alert').count(), 0);
  await fail('local', 'store-limit');
  await review.getByTestId('hooks-local-authorize').click();
  await review.getByRole('alert').getByText(/Remove unused scripts, grants or action resources/).waitFor();
  assert.equal(await requireProtection.isChecked(), true);
  await review.getByTestId('hooks-local-authorize').click();
  await page.locator('[data-hook-runtime-grant="local-check"]').getByText('Required protection', { exact: true }).waitFor();

  await page.getByTestId('hooks-resource-new').click();
  assert.equal(await active('[data-testid="hooks-resource-project"]'), true);
  await page.getByTestId('hooks-resource-project').selectOption('alpha');
  await page.getByTestId('hooks-resource-kind').selectOption('http.postProfile');
  await page.getByTestId('hooks-resource-name').fill('Change results');
  await page.getByTestId('hooks-resource-url').fill('https://events.example.com/change?token=sample');
  await page.getByTestId('hooks-resource-save').click();
  await page.getByRole('alert').getByText(/without credentials, query or fragment/).waitFor();
  await page.getByTestId('hooks-resource-url').fill('https://events.example.com/change');
  await page.getByRole('button', { name: 'Add field', exact: true }).click();
  await page.getByRole('textbox', { name: 'Field 1' }).fill('result');
  await cancel('resource');
  await page.getByTestId('hooks-resource-save').click();
  await page.waitForFunction(() => window.hookRuntimeFixture.calls.some(call => call.type === 'resource'));
  assert.equal(await page.getByRole('textbox', { name: 'Field 1' }).inputValue(), 'result');
  await page.getByTestId('hooks-resource-save').click();
  await page.getByRole('button', { name: 'Remove resource Change results' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.hookRuntimeFixture.calls.filter(call => call.type === 'resource').at(-1).input), {
    projectRef: 'alpha', kind: 'http.postProfile', name: 'Change results', fields: ['result'], url: 'https://events.example.com/change',
  });
  assert.equal(await overflow(), false);

  await page.setViewportSize({ width: 460, height: 820 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`${url}?lang=zh&theme=dark`);
  await page.getByTestId('hooks-local-new').click();
  const localId = page.getByTestId('hooks-local-id');
  await localId.focus();
  const visibleFocus = await localId.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const clip = el.closest('.settings-content').getBoundingClientRect();
    return rect.left - 4 >= clip.left && rect.right + 4 <= clip.right && rect.top - 4 >= clip.top && rect.bottom + 4 <= clip.bottom
      && getComputedStyle(el).outlineWidth !== '0px';
  });
  assert.equal(visibleFocus, true);
  assert.equal(await overflow(), false);
  await page.screenshot({ path: 'test-results/hooks-runtime-settings-narrow.png' });
  await page.getByTestId('hooks-local-project').selectOption('alpha');
  await localId.fill('local-check');
  await fail('choose', 'runner:invalid-script');
  await page.getByTestId('hooks-local-choose').click();
  const zhScript = page.getByRole('form', { name: '配置本地脚本' });
  await zhScript.getByRole('alert').getByText(/无法读取此脚本。.*不是链接/).waitFor();
  await zhScript.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByTestId('hooks-resource-new').click();
  await page.getByTestId('hooks-resource-project').selectOption('alpha');
  await page.getByTestId('hooks-resource-name').fill('示例配方');
  await fail('resource', 'invalid-arguments');
  await page.getByTestId('hooks-resource-save').click();
  await page.getByRole('alert').getByText(/命令行超出长度限制。请检查并缩短参数/).waitFor();
  assert.equal(await page.getByTestId('hooks-resource-name').inputValue(), '示例配方');
  assert.deepEqual(errors, []);
  console.log('Hook runtime UI: source review, project bindings, authorization revisions, draft retention, localized errors, stale protection and project panel isolation passed (mocked bridge).');
} finally {
  if (browser) await browser.close();
  if (preview) await preview.close();
}
