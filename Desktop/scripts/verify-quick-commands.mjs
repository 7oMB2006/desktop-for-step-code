import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp } from './test-profile.mjs';
import { queueFixture } from './queue-demo-fixture.mjs';
import { captureAccount as captureWindow } from './account-capture.mjs';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { waitForNewSessionButton, waitForSessionFixtureSnapshot } from './session-fixture.mjs';

const profile = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-quick-')));
const fixture = await queueFixture(profile);
const other = join(profile, 'Other');
let app;
try {
  await mkdir(other);
  const skill = join(profile, 'step-runtime', 'agent', 'skills', 'fixture-review');
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, 'SKILL.md'), '---\nname: fixture-review\ndescription: Review fixture\n---\nOffline only.\n');
  await mkdir('test-results', { recursive: true });
  const prefs = { language: 'zh', theme: 'light', workspace: fixture.workspace, workspaces: [fixture.workspace, other], autoCheckUpdates: false };
  await writeFile(join(profile, 'preferences.json'), JSON.stringify(prefs));
  app = await launchDesktopAcceptance(electron, { ...(process.env.DESKTOP_VERIFY_EXE
    ? { executablePath: process.env.DESKTOP_VERIFY_EXE } : {}),
    args: [...(process.env.DESKTOP_VERIFY_EXE ? [] : [resolve('.')]), '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding'], timeout: 60000,
    env: { ...process.env, DESKTOP_TEST_USER_DATA: profile } });
  let page;
  const deadline = AbortSignal.timeout(60000);
  while (!page) {
    page = app.windows().find(candidate => candidate.url().endsWith('/renderer/index.html'));
    if (!page) await delay(50, undefined, { signal: deadline });
  }
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.evaluate(() => window.desktop.finishFirstRun('skipped'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await waitForNewSessionButton(page);
  await page.locator('.new-chat').click();
  await waitForSessionFixtureSnapshot(page, value => value.draftId && value.preferences.workspace === fixture.workspace,
    'the project draft');
  const home = page.locator('.quick-home');
  const more = home.getByRole('button', { name: '查看全部快捷指令', exact: true });
  const dialog = page.locator('.quick-dialog');
  const input = page.locator('main .composer-input');
  const snapshot = () => page.evaluate(() => window.desktop.snapshot());
  const resize = width => app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 760), width);
  await home.waitFor();
  await resize(1180);
  await home.locator('[draggable=true]').first().waitFor();
  assert.equal(await home.locator('[draggable=true]').count(), 3);
  assert.doesNotMatch(await page.locator('.new-session').innerText(), /账户设置|独立工作区/);
  await page.locator('.composer-workspace button[aria-haspopup="menu"]').filter({ hasText: '当前工作区' }).waitFor();
  assert.equal(await page.locator('.composer-tools [aria-label="快捷指令"]').count(), 0);
  const greeting = () => page.waitForFunction(() => {
    const heading = document.querySelector('.new-session h1');
    return heading && heading.querySelector('.terminal-heading-output').textContent === heading.getAttribute('aria-label');
  }, undefined, { polling: 30 });
  await greeting();
  const capture = name => captureWindow(app, page, `test-results/quick-${name}.png`);
  await capture('light');
  await more.click();
  await dialog.locator('.quick-row').nth(2).waitFor();
  assert.equal(await dialog.getByRole('button', { name: /^(上移|下移)$/ }).count(), 0);
  await dialog.getByRole('button', { name: '关闭' }).click();
  await input.click();
  await page.keyboard.insertText('检查 $fxrv');
  const picker = page.getByRole('listbox', { name: '技能', exact: true });
  await picker.getByRole('option').filter({ hasText: 'fixture-review' }).waitFor({ timeout: 30000 });
  assert.equal(await picker.getByRole('option').count(), 1);
  const favorite = page.getByRole('button', { name: '收藏 /skill:fixture-review', exact: true });
  const starLayout = await favorite.evaluate(button => {
    const root = document.documentElement, material = root.dataset.themeMaterial;
    const option = button.previousElementSibling;
    const detail = option.querySelector('.composer-discovery-detail'), original = detail.textContent;
    try {
      root.dataset.themeMaterial = 'stellar';
      detail.textContent = 'Long skill description '.repeat(30);
      const icon = button.querySelector('svg').getBoundingClientRect(), box = button.getBoundingClientRect();
      return { display: getComputedStyle(option).display, gap: icon.left - option.getBoundingClientRect().right,
        dx: (icon.left + icon.right - box.left - box.right) / 2, dy: (icon.top + icon.bottom - box.top - box.bottom) / 2 };
    } finally {
      detail.textContent = original;
      if (material === undefined) delete root.dataset.themeMaterial;
      else root.dataset.themeMaterial = material;
    }
  });
  assert.ok(starLayout.display === 'grid' && starLayout.gap >= 0 && Math.abs(starLayout.dx) < 1
    && Math.abs(starLayout.dy) < 1, JSON.stringify(starLayout));
  await favorite.click();
  await favorite.and(page.locator('[aria-pressed=true]')).waitFor();
  // The star updates optimistically; quick actions remain busy until the save settles.
  await home.locator('button[title="/skill:fixture-review"]:enabled').waitFor({ state: 'attached' });
  await input.press('Tab');
  await page.waitForFunction(() => document.querySelector('main .composer-input').value === '/skill:fixture-review 检查 ');
  await input.press('ControlOrMeta+a');
  await page.keyboard.insertText('/skill:fixture-review');
  await favorite.and(page.locator('[aria-pressed=true]')).waitFor();
  await favorite.click();
  await favorite.and(page.locator('[aria-pressed=false]')).waitFor();
  await more.and(page.locator(':enabled')).waitFor({ state: 'attached' });
  await input.press('Escape');
  await input.press('ControlOrMeta+a');
  await input.press('Backspace');
  await home.getByText('了解项目').click();
  await home.locator('..').locator('.quick-home[inert]').waitFor({ state: 'attached' });
  assert.match(await input.textContent(), /目录结构/);
  assert.equal((await snapshot()).runtimes.length, 0);
  await input.press('ControlOrMeta+a');
  await page.keyboard.insertText('/status');
  const star = page.getByRole('button', { name: '收藏 /status', exact: true });
  await star.click();
  await page.locator('.quick-star[aria-pressed=true]').waitFor();
  assert.equal(await input.evaluate(element => element.value), '/status');
  await input.press('Escape');
  await input.press('ControlOrMeta+a');
  await input.press('Backspace');
  await home.locator('[draggable=true]').nth(3).waitFor();
  await more.waitFor();
  await home.getByRole('button', { name: '新增快捷指令' }).click();
  await dialog.locator('input[type=text],input:not([type])').fill('测试收藏');
  await dialog.locator('textarea').fill('第一行\n第二行');
  await dialog.locator('[aria-label="测试"]').click();
  await dialog.locator('input[type=checkbox]').check();
  await dialog.getByRole('button', { name: '保存' }).click();
  await dialog.getByText('测试收藏', { exact: false }).first().waitFor();
  const rows = dialog.locator('.quick-row');
  await rows.last().locator('[data-order-grip]').dragTo(rows.nth(3), { targetPosition: { x: 12, y: 6 } });
  await dialog.locator('.quick-row').nth(3).getByText('测试收藏').waitFor();
  await dialog.locator('footer button:enabled').waitFor();
  await capture('list');
  await dialog.getByLabel('在首页显示').uncheck();
  await home.waitFor({ state: 'detached' });
  await dialog.locator('footer button:enabled').waitFor();
  await dialog.getByRole('button', { name: '关闭' }).click();
  await page.reload();
  await page.locator('.sidebar-settings').click();
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '界面复杂度' }).click();
  const visibility = page.getByRole('switch', { name: '在新会话首页显示快捷指令' });
  await visibility.waitFor();
  assert.equal(await visibility.isChecked(), false);
  assert.equal(await home.count(), 0);
  await visibility.click();
  await visibility.and(page.locator(':checked:enabled')).waitFor();
  await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '关闭', exact: true }).click();
  await home.waitFor();
  await resize(760);
  await page.evaluate(() => window.desktop.preferences({ theme: 'dark' }));
  await page.reload();
  await home.getByText('测试收藏').waitFor();
  await greeting();
  await capture('dark');
  assert.equal(await more.getAttribute('data-tooltip'), '查看全部快捷指令');
  await more.click();
  await dialog.locator('.quick-row').nth(4).waitFor();
  await dialog.locator('.quick-row').nth(3).locator('.quick-use').click();
  await page.waitForFunction(() => document.querySelector('main .composer-input').value === '第一行\n第二行');
  await page.locator('.new-session-project-trigger').click();
  await page.locator('.new-session-project-list').getByText('Other', { exact: true }).click();
  await page.waitForFunction(async path => (await window.desktop.snapshot()).projectPath === path, other);
  await page.waitForFunction(() => document.querySelector('.new-session-project-trigger')?.textContent.includes('Other')
    && document.querySelectorAll('.quick-home [draggable=true]').length === 3, undefined, { polling: 50 });
  assert.deepEqual(await home.locator('[draggable=true]').allTextContents(), ['了解项目', '审查改动', '制定计划']);
  assert.equal(await input.evaluate(element => element.value), '第一行\n第二行');
  await input.press('ControlOrMeta+a');
  await input.press('Backspace');
  await home.evaluate(element => {
    const buttons = element.querySelectorAll('[draggable=true]');
    const dataTransfer = new DataTransfer();
    for (const [event, index] of [['dragstart', 0], ['dragover', 2], ['drop', 2], ['dragend', 0]])
      buttons[index].dispatchEvent(new DragEvent(event, { bubbles: true, cancelable: true, dataTransfer }));
  });
  await page.waitForFunction(() => document.querySelector('.quick-home [draggable=true]')?.textContent === '审查改动');
  assert.deepEqual(await home.locator('[draggable=true]').allTextContents(), ['审查改动', '制定计划', '了解项目']);
  assert.equal((await snapshot()).runtimes.length, 0);
  assert.deepEqual(fixture.requests, []);
  assert.deepEqual(errors, []);
  console.log('Quick commands: home, composer, slash favorite, scope, ordering, hide, reload, no send passed.');
} finally {
  try { if (app) await closeDesktopFixtureAndWait(app); } finally { await fixture.close(); }
}
