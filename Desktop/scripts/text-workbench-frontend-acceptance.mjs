import assert from 'node:assert/strict';
import { cp, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { settleLayout } from './settle-layout.mjs';

const example = fileURLToPath(new URL('../../examples/community/text-workbench/', import.meta.url));
const sample = ' Zebra\n\n**Alpha**\nZebra\n   Bravo ';
const expected = '## Sprint notes\n\n- [ ] **Alpha**\n- [ ] Bravo\n- [ ] Zebra';
const input = page => page.locator('#input');
const result = page => page.locator('#result-markdown');
const view = (page, name) => page.locator(`[data-view="${name}"]`);
const background = page => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);

async function readSource(page) {
  await view(page, 'source').click();
  const source = page.locator('#result-source');
  await source.waitFor();
  assert.equal(await source.evaluate(element => element.readOnly), true);
  const value = await source.inputValue();
  await page.locator('#select-source').click();
  assert.deepEqual(await source.evaluate(element =>
    [document.activeElement === element, element.selectionStart, element.selectionEnd]), [true, 0, value.length]);
  await view(page, 'preview').click();
  return value;
}

async function enterSample(page) {
  await page.locator('#language').selectOption('zh');
  await input(page).focus();
  // Enter multiline text through the guest without modifying the shared OS clipboard.
  await page.keyboard.insertText(sample);
  assert.equal(await input(page).inputValue(), sample);
  await page.locator('#heading').fill('Sprint notes');
  await page.locator('#style').selectOption('checklist');
  await page.locator('#order').selectOption('ascending');
  await page.locator('#max-items').fill('3');
  await page.locator('#deduplicate').check();
  await page.locator('#tidy').click();
  await result(page).getByRole('heading', { name: 'Sprint notes', exact: true }).waitFor();
  assert.equal(await result(page).locator('li strong').textContent(), 'Alpha');
  assert.deepEqual(await result(page).locator('li').allTextContents().then(items => items.map(item => item.trim())),
    ['Alpha', 'Bravo', 'Zebra']);
  assert.deepEqual(await result(page).getByRole('checkbox').evaluateAll(elements =>
    elements.map(element => [element.disabled, element.checked])), [[true, false], [true, false], [true, false]]);
}

async function capture(page, output, filename, { maxWidth, fullPage = false, nativeDesktop } = {}) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await settleLayout(page.locator('main'));
  const bounds = await page.evaluate(() => {
    const root = document.documentElement;
    const outside = [...document.querySelectorAll('button, input, textarea, select, h1, h2')]
      .filter(element => !element.closest('[hidden]') && element.getClientRects().length)
      .filter(element => {
        const box = element.getBoundingClientRect();
        return box.left < -1 || box.right > root.clientWidth + 1;
      })
      .map(element => element.id || element.textContent);
    return { viewport: innerWidth, width: root.clientWidth, content: root.scrollWidth, outside };
  });
  assert.ok(bounds.viewport > 0 && (maxWidth === undefined || bounds.viewport <= maxWidth),
    `Expected a native viewport for ${filename}: ${JSON.stringify(bounds)}`);
  assert.ok(bounds.content <= bounds.width + 1 && !bounds.outside.length,
    `Horizontal overflow in ${filename}: ${JSON.stringify(bounds)}`);
  const path = join(output, filename);
  if (nativeDesktop) {
    // Chromium screenshot capture can stall on the background packaged WebContentsView.
    const png = await nativeDesktop.evaluate(async ({ webContents }, url) => {
      const guest = webContents.getAllWebContents().find(contents => contents.getURL() === url);
      if (!guest) throw new Error(`No native guest for ${url}`);
      const frame = await guest.capturePage(undefined, { stayHidden: true });
      if (frame.isEmpty()) throw new Error(`Empty native frame for ${url}`);
      return frame.toPNG().toString('base64');
    }, page.url());
    await writeFile(path, Buffer.from(png, 'base64'));
  } else {
    await page.screenshot({ path, animations: 'disabled', fullPage });
  }
  return bounds.viewport;
}

async function verifyFocusGutter(page, locator) {
  await locator.focus();
  await settleLayout(locator);
  const focused = await locator.evaluate(field => {
    const style = getComputedStyle(field);
    const outset = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    const { left, right, top, bottom } = field.getBoundingClientRect();
    const boxes = [{ left: 0, right: document.documentElement.clientWidth, top: 0, bottom: innerHeight }];
    for (let parent = field.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      if (/hidden|clip|auto|scroll/u.test(getComputedStyle(parent).overflow))
        boxes.push(parent.getBoundingClientRect());
    }
    return document.activeElement === field && style.outlineStyle === 'solid' && style.outlineColor !== 'rgba(0, 0, 0, 0)'
      && outset >= 3 && boxes.every(box =>
        left - outset >= box.left && right + outset <= box.right && top - outset >= box.top && bottom + outset <= box.bottom);
  });
  assert.ok(focused, 'Focused text field and its complete outline fit in the viewport and clipping ancestors');
}

export async function verifyTextWorkbench({ desktop, main, profile, runtime, output, observe, until, install,
  getRef, showFrontends, list, control, verifyBridge, visibleSidebar, assertClosed }) {
  const captureSurface = (page, filename, options) => capture(page, output, filename, {
    ...options, nativeDesktop: process.env.DESKTOP_VERIFY_EXE ? desktop : undefined,
  });
  const location = join(profile, 'text-workbench-market');
  await cp(example, location, { recursive: true });
  const json = async file => JSON.parse(await readFile(file, 'utf8'));
  const market = await json(join(location, '.step-plugin', 'marketplace.json'));
  const item = market.plugins.find(item => item.name === 'text-workbench');
  assert.ok(item);
  const packageRoot = join(location, item.source);
  const manifest = await json(join(packageRoot, 'step.plugin.json'));
  const declaration = await json(join(packageRoot, 'dfsc.plugin.json'));
  const [entry] = declaration.frontends;
  assert.equal(manifest.id, 'text-workbench');
  assert.equal(entry.id, 'workbench');
  assert.deepEqual(entry.surfaces, ['sidebar', 'window']);
  const ref = await install({ location, marketplace: market.name, pluginId: manifest.id, pluginName: manifest.name });
  assert.ok(ref);
  const installed = join(runtime, 'plugins', manifest.id);
  assert.deepEqual(await json(join(installed, 'step.plugin.json')), manifest);
  assert.deepEqual(await json(join(installed, 'dfsc.plugin.json')), declaration);
  assert.deepEqual(await readFile(join(installed, entry.entry)), await readFile(join(packageRoot, entry.entry)));
  const runs = () => list(ref);
  const config = () => main.evaluate(ref => window.desktop.pluginConfiguration({ ref }), ref);
  const before = await config();
  assert.equal(before.configured, false, 'UI requires no saved MCP configuration');
  assert.deepEqual(await runs(), [], 'Installation must not auto-open the workbench');
  const mainWindow = await desktop.browserWindow(main);

  async function open(surface, previous) {
    await showFrontends(manifest.name);
    await main.getByRole('button', {
      name: surface === 'sidebar' ? 'Open in right panel' : 'Open in window', exact: true,
    }).click();
    const page = observe(await until(`installed workbench ${surface}`, () => desktop.windows().find(candidate => {
      if (candidate.isClosed() || candidate === previous || !candidate.url().startsWith('dfsc-frontend:')) return false;
      return new URL(candidate.url()).pathname === `/${entry.entry}`;
    })));
    await input(page).waitFor();
    await verifyBridge(page);
    if (surface === 'sidebar') {
      await until('native workbench in the right panel', () => visibleSidebar(mainWindow, page));
      assert.equal(await page.evaluate(() => window.dfscFrontend.getWindow()), null);
    }
    assert.equal(await page.locator('.workbench-header img').evaluate(async image => {
      await image.decode();
      return image.naturalWidth > 0;
    }), true, 'The installed package serves its own icon');
    return page;
  }

  let sidebar = await open('sidebar');
  await sidebar.emulateMedia({ colorScheme: 'light' });
  await enterSample(sidebar);
  const sidebarMarkdown = await readSource(sidebar);
  assert.equal(sidebarMarkdown, expected);
  const sidebarWidth = await captureSurface(sidebar, 'sidebar-light.png', { fullPage: true });

  let ordinary = await open('window', sidebar);
  assert.equal(await input(ordinary).inputValue(), '', 'The second surface starts with independent editor state');
  assert.notEqual(new URL(sidebar.url()).host, new URL(ordinary.url()).host);
  const ordinaryWindow = await desktop.browserWindow(ordinary);
  const native = await ordinaryWindow.evaluate(window => ({ bounds: window.getBounds(), topmost: window.isAlwaysOnTop() }));
  assert.equal(native.topmost, false);
  assert.deepEqual((await ordinary.evaluate(() => window.dfscFrontend.getWindow())).bounds, native.bounds);
  const opened = await runs();
  assert.deepEqual(opened.map(run => [run.entry, run.surface]).sort(), [['workbench', 'sidebar'], ['workbench', 'window']]);
  assert.equal(new Set(opened.map(run => run.id)).size, 2);

  await ordinary.emulateMedia({ colorScheme: 'light' });
  await enterSample(ordinary);
  const windowMarkdown = await readSource(ordinary);
  assert.equal(windowMarkdown, sidebarMarkdown, 'Both real surfaces emit the same exact Markdown');
  const windowWidth = await captureSurface(ordinary, 'window-light.png');
  const light = await background(ordinary);
  await ordinary.emulateMedia({ colorScheme: 'dark' });
  assert.notEqual(await background(ordinary), light, 'The packaged CSS responds to dark color scheme');
  await captureSurface(ordinary, 'window-dark.png');
  await ordinaryWindow.evaluate(window => window.setContentSize(344, 680));
  await ordinary.waitForFunction(() => Math.abs(innerWidth - 344) <= 1);
  const narrowWidth = await captureSurface(ordinary, 'window-dark-344.png', { maxWidth: 345 });
  await verifyFocusGutter(ordinary, input(ordinary));
  await verifyFocusGutter(ordinary, ordinary.locator('#max-items'));
  await ordinaryWindow.evaluate((window, bounds) => window.setBounds(bounds), native.bounds);

  await input(ordinary).fill('Window only');
  assert.equal(await input(sidebar).inputValue(), sample, 'Editing the window does not change the sidebar draft');
  await ordinary.locator('#result-status[data-stale]').waitFor();
  assert.equal(await readSource(ordinary), expected, 'The shown source still belongs to the last completed result');
  await ordinary.locator('#heading').fill('');
  await ordinary.locator('#style').selectOption('numbered');
  await ordinary.locator('#tidy').click();
  await result(ordinary).locator('ol').getByText('Window only', { exact: true }).waitFor();
  assert.equal(await readSource(ordinary), '1. Window only');

  const overLimit = 'A'.repeat(16001);
  await input(ordinary).fill(overLimit);
  assert.equal((await input(ordinary).inputValue()).length, overLimit.length, 'Oversized input is not truncated');
  assert.equal(await ordinary.locator('#tidy').isDisabled(), true);
  assert.equal(await input(ordinary).getAttribute('aria-invalid'), 'true');
  await ordinary.locator('#clear').click();
  await ordinary.locator('#result-empty').waitFor();
  assert.equal(await input(ordinary).inputValue(), '');
  await input(ordinary).fill('<em>Literal HTML</em>\n[Link label](https://example.invalid)\n![Image label](https://example.invalid/image.png)');
  await ordinary.locator('#style').selectOption('bullet');
  await ordinary.locator('#order').selectOption('original');
  await ordinary.locator('#tidy').click();
  await result(ordinary).getByText('<em>Literal HTML</em>', { exact: true }).waitFor();
  assert.equal(await result(ordinary).locator('a, img, em').count(), 0);
  assert.deepEqual(await result(ordinary).locator('li').allTextContents().then(items => items.map(item => item.trim())),
    ['<em>Literal HTML</em>', 'Link label', 'Image label']);
  assert.deepEqual(await config(), before, 'Both surfaces leave persistent MCP settings unchanged');

  await showFrontends(manifest.name);
  await main.locator('.pc-detail').getByRole('button', { name: 'Close right panel', exact: true }).click();
  await assertClosed(sidebar);
  assert.match(await input(ordinary).inputValue(), /Literal HTML/u, 'Closing the sidebar preserves the native window');
  sidebar = await open('sidebar', ordinary);
  assert.equal(await input(sidebar).inputValue(), '', 'Reopening creates a fresh sidebar editor');
  await enterSample(sidebar);
  await ordinaryWindow.evaluate(window => window.close());
  await assertClosed(ordinary);
  await until('sidebar still visible after closing the standalone window', () => visibleSidebar(mainWindow, sidebar));
  assert.equal(await readSource(sidebar), expected, 'Closing the standalone window preserves the sidebar result');

  ordinary = await open('window', sidebar);
  await showFrontends(manifest.name);
  await main.locator('.pc-detail-scroll').getByRole('button', { name: 'Uninstall plugin', exact: true }).click();
  const discard = main.getByRole('dialog', { name: 'Discard unsaved plugin configuration?', exact: true });
  const dialog = main.getByRole('dialog', { name: 'Uninstall plugin', exact: true });
  await discard.or(dialog).waitFor();
  if (await discard.isVisible())
    await discard.getByRole('button', { name: 'Confirm', exact: true }).click();
  await dialog.getByText('Confirm plugin removal', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Uninstall plugin', exact: true }).click();
  await dialog.getByText('Plugin uninstalled', { exact: true }).waitFor();
  await assertClosed(sidebar, ordinary);
  assert.equal(await getRef(manifest.id), undefined);
  await assert.rejects(stat(installed), { code: 'ENOENT' });
  await assert.rejects(control({ action: 'open', entry: entry.id, surface: 'window' }, ref));
  await writeFile(join(output, 'verification.json'), JSON.stringify({
    version: manifest.version, installedFrom: market.name, screenshots: { sidebarWidth, windowWidth, narrowWidth },
    inputMethod: 'Playwright keyboard.insertText, system clipboard untouched', expectedMarkdown: expected,
    outputs: { sidebar: sidebarMarkdown, window: windowMarkdown },
    status: 'passed', checks: [
      'market installation; manual launch; isolated sidebar and native window',
      'equal exact and rendered output; text selection and stale state',
      'light, dark, narrow width and complete focus outlines',
      'length restriction; passive Markdown; unchanged MCP settings',
      'independent close, reopen, uninstall and ref invalidation',
    ],
  }, null, 2) + '\n');
  console.log(`Verified installed Text Workbench ${manifest.version}: both native surfaces, exact Markdown and source selection,
light/dark and a 344px native window, independent editing/close, and uninstall. Multiline input used Playwright, not OS paste.`);
}
