import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { settleLayout } from './settle-layout.mjs';

const example = fileURLToPath(new URL('../../examples/community/text-workbench/', import.meta.url));
const toolLabels = {
  summary: 'Summary', context: 'Context', btw: 'Side question', review: 'Changes', git: 'Git workbench', collaboration: 'Code collaboration', terminal: 'Terminal',
  browser: 'Browser', file: 'File preview', subagent: 'Subagents', turns: 'Conversation navigation',
};
const defaults = Object.values(toolLabels);
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const browserState = snapshot => ({
  owner: snapshot.owner, active: snapshot.activeId,
  tabs: snapshot.tabs.map(({ id, title, url }) => ({ id, title, url })),
});
const hasEntry = (page, path) => !page.isClosed()
  && page.url().startsWith('dfsc-frontend:') && new URL(page.url()).pathname === `/${path}`;
const draft = page => page.locator('#input');

async function holdPinActivation(desktop, entryPath) {
  await desktop.evaluate(({ app, ipcMain }, path) => {
    const handler = ipcMain._invokeHandlers.get('desktop');
    if (!handler) throw new Error('Desktop IPC is not ready');
    let resumeLoad, resumeCatalog, started = false;
    const load = new Promise(resolve => { resumeLoad = resolve; });
    const catalog = new Promise(resolve => { resumeCatalog = resolve; });
    const restore = new Set();
    const onContents = (_event, contents) => {
      const loadURL = contents.loadURL;
      const descriptor = Object.getOwnPropertyDescriptor(contents, 'loadURL');
      const undo = () => {
        if (descriptor) Object.defineProperty(contents, 'loadURL', descriptor);
        else delete contents.loadURL;
        restore.delete(undo);
      };
      contents.loadURL = (url, ...args) => {
        if (!url.startsWith('dfsc-frontend:') || new URL(url).pathname !== `/${path}`)
          return loadURL.call(contents, url, ...args);
        undo();
        started = true;
        return load.then(() => loadURL.call(contents, url, ...args));
      };
      restore.add(undo);
    };
    app.on('web-contents-created', onContents);
    ipcMain.removeHandler('desktop');
    ipcMain.handle('desktop', async (event, method, ...args) => {
      // A second lookup must not finish opening the panel on behalf of the first click.
      if (started && method === 'pluginDesktopCatalog') await catalog;
      return handler(event, method, ...args);
    });
    globalThis.railFixturePin = {
      started: () => started, resumeLoad,
      restore() {
        app.off('web-contents-created', onContents);
        for (const undo of restore) undo();
        ipcMain.removeHandler('desktop');
        ipcMain.handle('desktop', handler);
        resumeLoad();
        resumeCatalog();
        delete globalThis.railFixturePin;
      },
    };
  }, entryPath);
}

export async function verifyRightRail({ desktop, main, profile, output, sessionIds, install, getRef, list, showFrontends,
  selectSession, visibleSidebar, observe, until, relaunch }) {
  const location = join(profile, 'text-workbench-market');
  await cp(example, location, { recursive: true });
  const marketplace = await json(join(location, '.step-plugin', 'marketplace.json'));
  const workbench = marketplace.plugins.find(plugin => plugin.name === 'text-workbench');
  assert.ok(workbench, 'The offline marketplace advertises the real Text Workbench package');
  const pkg = join(location, workbench.source);
  const manifest = await json(join(pkg, 'step.plugin.json'));
  assert.match(manifest.icon, /\.png$/i, 'Text Workbench declares a package PNG icon');
  const iconDataUrl = `data:image/png;base64,${(await readFile(join(pkg, manifest.icon))).toString('base64')}`;
  const { frontends: [entry] } = await json(join(pkg, 'dfsc.plugin.json'));
  const { title } = entry;
  const [first, second] = sessionIds;
  const ref = await install({ location, marketplace: marketplace.name, pluginId: manifest.id, pluginName: manifest.name });
  assert.deepEqual(await list(ref), [], 'Installing the plugin does not start any frontend');
  const installationId = (await getRef(manifest.id))?.installationId;
  assert.ok(installationId, 'The recorded installation provides a stable rail identity');
  const pinnedId = `plugin:${installationId}:${entry.id}`;
  await selectSession(first);

  const nav = () => main.getByRole('navigation', { name: 'Right tools', exact: true });
  const action = name => nav().getByRole('button', { name, exact: true });
  const gear = () => action('Configure right rail');
  const config = () => main.getByRole('dialog', { name: 'Configure right rail', exact: true });
  const checkbox = name => config().getByRole('checkbox', { name, exact: true });
  const pin = () => checkbox(`Pin ${title}`);
  const reorderName = name => ({ name: `Reorder ${name}`, exact: true });
  const handle = name => config().getByRole('button', reorderName(name));
  const row = name => config().getByRole('listitem').filter({ has: main.getByRole('button', reorderName(name)) });
  const svgGlyph = async icon => {
    await icon.waitFor({ timeout: 2000 });
    return icon.evaluate(svg => ({
      classes: [...svg.classList].filter(name => name.startsWith('lucide-')),
      drawing: svg.innerHTML,
    }));
  };
  const assertBuiltinIcon = async name => {
    const expected = await svgGlyph(action(name).locator('svg'));
    assert.ok(expected.drawing.trim(), `${name} renders an SVG drawing in the right rail`);
    assert.deepEqual(await svgGlyph(row(name).locator('.right-rail-entry-icon > svg')), expected,
      `The configuration row uses the same glyph as the ${name} shortcut`);
  };
  const assertPackageIcon = async (scope, location) => {
    const icon = scope.locator('img');
    await icon.waitFor({ timeout: 2000 });
    const image = await icon.evaluate(async element => {
      await element.decode();
      return { source: element.currentSrc, decoded: element.naturalWidth > 0 && element.naturalHeight > 0 };
    });
    assert.ok(image.decoded, `${location} decodes the package icon`);
    assert.equal(image.source, iconDataUrl, `${location} uses the manifest PNG as a restricted data URL`);
  };
  const dropIndicator = () => config().locator('[data-drop="before"], [data-drop="after"]');
  const press = (locator, key) => locator.and(main.locator(':enabled')).press(key);
  const order = () => nav().locator('button[aria-pressed]').evaluateAll(buttons =>
    buttons.map(button => button.getAttribute('aria-label')));
  const readLayout = async () => (await json(join(profile, 'preferences.json'))).rightRail;
  const savedOrder = async () => {
    const layout = await readLayout();
    return layout?.order.filter(id => !layout.hidden.includes(id))
      .map(id => id === pinnedId ? title : toolLabels[id] ?? id);
  };
  const assertSavedOrder = expected => until(`saved right rail order ${JSON.stringify(expected)}`, async () =>
    JSON.stringify(await savedOrder()) === JSON.stringify(expected));
  const assertOrder = async expected => {
    try {
      await until(`right rail order ${JSON.stringify(expected)}`, async () =>
        JSON.stringify(await order()) === JSON.stringify(expected));
    } catch (cause) {
      const actual = await order().catch(() => undefined);
      const persisted = await readLayout().catch(() => undefined);
      throw new Error(`Right rail order did not settle: ${JSON.stringify({ expected, actual, persisted })}`, { cause });
    }
  };
  const point = async (locator, y = .5) => {
    const box = await locator.boundingBox();
    assert.ok(box?.width && box.height, 'The drag target has rendered geometry');
    return { x: box.x + box.width / 2, y: box.y + box.height * y };
  };
  const drag = async (source, target, side, whileHeld) => {
    await settleLayout(config());
    await handle(source).focus();
    const from = await point(handle(source));
    const to = await point(row(target), side === 'before' ? .25 : .75);
    await main.mouse.move(from.x, from.y);
    await main.mouse.down();
    try {
      await main.mouse.move(to.x, to.y, { steps: 6 });
      await row(target).and(main.locator(`[data-drop="${side}"]`)).waitFor({ timeout: 2000 });
      await whileHeld?.();
    } finally {
      await main.mouse.up();
    }
    await dropIndicator().waitFor({ state: 'hidden' });
  };
  const assertHandleFocus = name => until(`focus on the ${name} handle`, () =>
    handle(name).evaluate(button => button === document.activeElement));
  const openConfig = async () => {
    await press(gear(), 'Enter');
    await config().waitFor();
  };
  const closeConfig = async () => {
    await main.keyboard.press('Escape');
    await config().waitFor({ state: 'hidden' });
    assert.ok(await gear().evaluate(button => document.activeElement === button),
      'Escape returns focus to the right rail configuration button');
  };
  const summary = main.getByRole('complementary', { name: 'Summary', exact: true });
  await assertOrder(defaults);
  assert.equal(await action(title).count(), 0, 'Marketplace installation does not pin a right rail shortcut');
  if (await summary.isVisible()) await action('Summary').click();
  await action('Summary').click();
  await summary.waitFor();
  await openConfig();
  assert.equal(await pin().isChecked(), false);
  const showSummary = checkbox('Show Summary');
  assert.equal(await showSummary.isChecked(), true);
  await press(showSummary, 'Space');
  const noSummary = defaults.filter(name => name !== 'Summary');
  await assertOrder(noSummary);
  assert.equal(await showSummary.isChecked(), false);
  await press(pin(), 'Space');
  const pinned = [...noSummary, title];
  await assertOrder(pinned);
  await assertSavedOrder(pinned);
  assert.equal(await pin().isChecked(), true);
  assert.equal(await handle('Summary').and(main.locator(':enabled')).count(), 0, 'Hidden shortcuts cannot be dragged');
  await assertBuiltinIcon('Context');
  await assertPackageIcon(action(title), 'The plugin shortcut');
  await assertPackageIcon(row(title).locator('.right-rail-entry-icon'), 'The plugin configuration row');

  await drag(title, 'Changes', 'before', async () => {
    assert.deepEqual(await order(), pinned, 'Moving the pointer alone does not reorder the rail');
    assert.deepEqual(await savedOrder(), pinned, 'Ordering is saved only after an accepted drop');
  });
  await assertOrder(['Context', 'Side question', title, ...noSummary.slice(2)]);
  await press(handle(title), 'Alt+ArrowDown');
  await assertOrder(['Context', 'Side question', 'Changes', title, ...noSummary.slice(3)]);
  await assertHandleFocus(title);
  await press(handle('Browser'), 'Alt+ArrowUp');
  const desktopOrder = [
    'Context', 'Side question', 'Changes', title, 'Browser', 'Terminal', 'File preview', 'Subagents',
    'Conversation navigation',
  ];
  const customized = [
    'Context', 'Side question', 'Changes', 'Browser', 'Terminal', 'File preview', 'Subagents',
    title, 'Conversation navigation',
  ];
  await assertOrder(desktopOrder);
  await assertHandleFocus('Browser');
  await assertSavedOrder(desktopOrder);

  await drag(title, 'Context', 'before', async () => {
    await main.keyboard.press('Escape');
    await dropIndicator().waitFor({ state: 'hidden' });
    assert.equal(await config().isVisible(), true, 'Escape cancels the drag without closing the popover');
  });
  await assertOrder(desktopOrder);
  await assertSavedOrder(desktopOrder);
  await drag(title, 'Context', 'before', async () => {
    const outside = await point(config().getByRole('heading', { name: 'Configure right rail', exact: true }));
    await main.mouse.move(outside.x, outside.y);
    await dropIndicator().waitFor({ state: 'hidden' });
  });
  await assertOrder(desktopOrder);
  await assertSavedOrder(desktopOrder);
  await closeConfig();
  assert.equal(await summary.isVisible(), true, 'Hiding a shortcut does not close its open built-in panel');

  const mainWindow = await desktop.browserWindow(main);
  const browser = () => main.locator('#browser-panel');
  const tabs = () => browser().getByRole('tablist', { name: 'Browser tabs', exact: true });
  const address = () => browser().getByRole('textbox', { name: 'Web address', exact: true });
  const plugin = () => main.locator('#plugin-sidebar-panel');
  const browserSnapshot = () => main.evaluate(() => window.desktop.browserList());
  const visible = page => visibleSidebar(mainWindow, page);
  const captureConfig = async filename => {
    await settleLayout(config());
    const png = Buffer.from(await mainWindow.evaluate(async window =>
      (await window.webContents.capturePage(undefined, { stayHidden: true })).toPNG().toString('base64')), 'base64');
    assert.ok(png.length > 500, 'The native configuration capture contains a rendered frame');
    await writeFile(join(output, filename), png);
  };
  const pressed = name => nav().getByRole('button', { name, exact: true, pressed: true });
  const workbenchPanel = async () => {
    await plugin().waitFor();
    assert.equal(await plugin().getAttribute('aria-label'), title);
    await plugin().getByRole('heading', { name: title, exact: true }).waitFor();
    await plugin().locator('.plugin-sidebar-viewport').waitFor();
    await browser().waitFor({ state: 'hidden' });
    assert.equal(await plugin().getByRole('tablist').count(), 0);
    assert.equal(await plugin().getByRole('textbox', { name: 'Web address', exact: true }).count(), 0);
  };
  const displayWorkbench = async () => {
    if (!await pressed(title).isVisible()) await action(title).click();
    await workbenchPanel();
  };
  const guest = async (owner, other) => {
    const page = observe(await until(`installed Text Workbench guest for ${owner}`, () =>
      desktop.windows().find(page => page !== other && hasEntry(page, entry.entry))));
    await until(`visible Text Workbench guest for ${owner}`, () => visible(page));
    await draft(page).waitFor();
    return page;
  };

  // Load ordinary pages through the real Browser controls without external network access.
  const local = createServer((request, response) => {
    const tabTitle = request.url === '/first' ? 'First fixture page'
      : request.url === '/second' ? 'Second fixture page' : undefined;
    if (!tabTitle) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      .end(`<!doctype html><title>${tabTitle}</title><h1>${tabTitle}</h1><input aria-label="Browser draft">`);
  });
  try {
    local.listen(0, '127.0.0.1');
    await once(local, 'listening');
    const origin = `http://127.0.0.1:${local.address().port}`;
    await action('Browser').click();
    await browser().waitFor();
    for (const [path, name] of [['first', 'First fixture page'], ['second', 'Second fixture page']]) {
      if (path === 'second') await tabs().getByRole('button', { name: 'New tab', exact: true }).click();
      await tabs().getByRole('tab', { name: 'New tab', exact: true, selected: true }).waitFor();
      await address().fill(`${origin}/${path}`);
      await address().press('Enter');
      await tabs().getByRole('tab', { name, exact: true, selected: true }).waitFor();
    }
    const firstTab = tabs().getByRole('tab', { name: 'First fixture page', exact: true });
    await firstTab.click();
    const browserGuest = observe(await until('the first ordinary browser guest', () =>
      desktop.windows().find(page => !page.isClosed() && page.url() === `${origin}/first`)));
    await until('visible first ordinary browser guest', () => visible(browserGuest));
    const browserDraft = browserGuest.getByRole('textbox', { name: 'Browser draft', exact: true });
    const browserText = 'Unsaved browser form';
    await browserDraft.fill(browserText);
    const savedBrowser = browserState(await browserSnapshot());
    assert.equal(savedBrowser.tabs.length, 2);
    assert.equal(savedBrowser.tabs.find(tab => tab.id === savedBrowser.active)?.url, `${origin}/first`);
    await openConfig();
    await until('the ordinary guest to yield to right rail configuration', async () => !await visible(browserGuest));
    await closeConfig();
    await until('the ordinary guest to resume after right rail configuration', () => visible(browserGuest));

    await holdPinActivation(desktop, entry.entry);
    let a;
    try {
      await action(title).click();
      await until('the pinned guest to reach the held navigation', () =>
        desktop.evaluate(() => globalThis.railFixturePin.started()));
      const pending = await list(ref);
      assert.equal(pending.length, 1);
      assert.equal(pending[0].surface, 'sidebar');
      assert.equal(await pressed(title).count(), 0);
      assert.equal(await visible(browserGuest), true, 'The previous guest remains visible while the pin loads');
      await action(title).click();
      await desktop.evaluate(() => globalThis.railFixturePin.resumeLoad());
      await pressed(title).waitFor();
      await workbenchPanel();
      a = await guest(first);
      assert.deepEqual(await list(ref), pending, 'Repeated activation keeps only the first native instance');
      assert.equal(await main.locator('.app-error-banner').count(), 0, 'Repeated activation does not report a busy error');
    } finally {
      await desktop.evaluate(() => globalThis.railFixturePin.restore());
    }
    await until('the browser guest to hide behind the plugin view', async () => !await visible(browserGuest));
    assert.deepEqual(browserState(await browserSnapshot()), savedBrowser,
      'Opening the plugin sidebar must not add a browser tab or change its active selection');
    const textA = 'Unsaved Text Workbench draft in chat A\nSecond line';
    await draft(a).focus();
    await a.keyboard.insertText(textA);
    assert.equal(await draft(a).inputValue(), textA);

    async function revealBrowser() {
      await action('Browser').click();
      await firstTab.and(tabs().getByRole('tab', { selected: true })).waitFor();
      assert.equal(await tabs().getByRole('tab').count(), 2);
      assert.equal(await address().inputValue(), `${origin}/first`);
      await plugin().waitFor({ state: 'hidden' });
      await until('the original browser guest to reappear', () => visible(browserGuest));
      assert.equal(await browserDraft.inputValue(), browserText, 'The original browser page keeps its live form state');
      assert.deepEqual(browserState(await browserSnapshot()), savedBrowser);
    }
    await revealBrowser();
    await until('the plugin guest to hide while Browser is visible', async () => !await visible(a));
    assert.equal(a.isClosed(), false);
    await displayWorkbench();
    await until('the original plugin guest to reappear', () => visible(a));
    assert.equal(await draft(a).inputValue(), textA);

    const ownerB = await selectSession(second);
    assert.deepEqual(ownerB.tabs, [], 'Chat B does not inherit chat A browser tabs');
    await until('chat A plugin guest to hide in chat B', async () => !await visible(a));
    await displayWorkbench();
    const b = await guest(second, a);
    assert.equal(await draft(b).inputValue(), '', 'Chat B starts with its own editor state');
    await draft(b).fill('Unsaved Text Workbench draft in chat B');
    assert.equal((await list(ref)).filter(run => run.entry === entry.id && run.surface === 'sidebar').length, 2);

    await selectSession(first);
    await displayWorkbench();
    await until('chat A original plugin guest to return', () => visible(a));
    await until('chat B plugin guest to hide in chat A', async () => !await visible(b));
    assert.equal(await draft(a).inputValue(), textA, 'Returning to chat A restores its own unsaved draft');
    await revealBrowser();
    await displayWorkbench();
    await until('chat A plugin guest to resume', () => visible(a));

    await openConfig();
    await until('the plugin guest to yield to right rail configuration', async () => !await visible(a));
    await press(pin(), 'Space');
    await assertOrder(desktopOrder.filter(name => name !== title));
    await closeConfig();
    await until('the unpinned but open guest to remain visible', () => visible(a));
    await plugin().getByRole('button', { name: 'Close right panel', exact: true }).click();
    await plugin().waitFor({ state: 'hidden' });
    await until('the closed right panel to hide its native guest', async () => !await visible(a));
    assert.equal(a.isClosed(), false, 'Closing the host panel does not tear down the frontend');

    await showFrontends(manifest.name);
    await main.getByRole('button', { name: 'Open in right panel', exact: true }).click();
    await plugin().waitFor();
    await until('the unpinned entry to reveal the same guest from plugin details', () => visible(a));
    assert.equal(await draft(a).inputValue(), textA, 'Pinning controls the shortcut, not the guest lifecycle');
    assert.deepEqual(browserState(await browserSnapshot()), savedBrowser);
    await openConfig();
    await press(pin(), 'Space');
    const repinned = [...desktopOrder.filter(name => name !== title), title];
    await assertOrder(repinned);
    await drag(title, 'Browser', 'before');
    await assertOrder(desktopOrder);
    await assertSavedOrder(desktopOrder);
    await captureConfig('right-rail-customization.png');
    await closeConfig();

    const originalBounds = await mainWindow.evaluate(window => window.getBounds());
    try {
      await mainWindow.evaluate(window => window.setContentSize(680, 560));
      await main.waitForFunction(() => Math.abs(innerWidth - 680) <= 1);
      const viewport = plugin().locator('.plugin-sidebar-viewport');
      await settleLayout(viewport);
      const expected = await viewport.evaluate(element => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height, right: x + width, bottom: y + height, maxX: innerWidth, maxY: innerHeight };
      });
      assert.ok(expected.x >= 0 && expected.y >= 0 && expected.right <= expected.maxX + 1
        && expected.bottom <= expected.maxY + 1 && expected.width > 0 && expected.height > 0,
      `680px plugin viewport fits the window: ${JSON.stringify(expected)}`);
      await until('the native guest to match its 680px viewport', async () => {
        const bounds = await mainWindow.evaluate((window, url) => window.contentView.children
          .find(view => view.webContents?.getURL() === url && view.getVisible())?.getBounds(), a.url());
        return bounds && ['x', 'y', 'width', 'height'].every(key => Math.abs(bounds[key] - expected[key]) <= 2);
      });
      await openConfig();
      await captureConfig('right-rail-customization-680.png');
      assert.ok(await config().evaluate(dialog => {
        const rect = dialog.getBoundingClientRect();
        const anchor = document.querySelector('.right-rail-config-trigger').getBoundingClientRect();
        const contained = box => box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
        return contained(rect) && contained(anchor) && rect.right <= anchor.left && dialog.scrollWidth <= dialog.clientWidth;
      }), 'The 680px configuration menu fits in the window beside its visible gear');
      await drag(title, 'Subagents', 'after', async () => {
        assert.deepEqual(await order(), desktopOrder, 'The narrow menu previews a drop without moving the rail');
        assert.deepEqual(await savedOrder(), desktopOrder, 'The narrow preview does not persist');
        await assertPackageIcon(config().locator('.right-rail-drag-preview .right-rail-entry-icon'), 'The 680px drag preview');
        await main.locator('.app-tooltip').waitFor({ state: 'hidden', timeout: 2000 });
        await captureConfig('right-rail-customization-680-drag.png');
      });
      await assertOrder(customized);
      await assertSavedOrder(customized);

      const railList = config().getByRole('list', { exact: true });
      // Limit the real list viewport so the same installed plugin exercises overflow.
      const initialScroll = await railList.evaluate(element => {
        element.style.maxHeight = '160px';
        element.scrollTop = element.scrollHeight;
        return element.scrollTop;
      });
      assert.ok(initialScroll > 0, 'The narrow list scrolls');
      await settleLayout(config());
      const from = await point(handle('Conversation navigation'));
      const bounds = await railList.boundingBox();
      assert.ok(bounds && from.y > bounds.y && from.y < bounds.y + bounds.height,
        'The source handle starts inside the scrolled list');
      await main.mouse.move(from.x, from.y);
      await main.mouse.down();
      try {
        await main.mouse.move(bounds.x + bounds.width / 2, bounds.y + 12);
        await until('the held pointer to scroll the list to the top', async () =>
          await railList.evaluate(element => element.scrollTop) === 0);
        await row('Context').and(main.locator('[data-drop="before"]')).waitFor({ timeout: 2000 });
        await main.keyboard.press('Escape');
        await dropIndicator().waitFor({ state: 'hidden' });
      } finally {
        await main.mouse.up();
        await railList.evaluate(element => element.style.removeProperty('max-height'));
      }
      await assertOrder(customized);
      await assertSavedOrder(customized);
      await closeConfig();
    } finally {
      await mainWindow.evaluate((window, bounds) => window.setBounds(bounds), originalBounds);
    }

    main = await relaunch();
    await selectSession(first);
    await assertOrder(customized);
    await openConfig();
    assert.equal(await pin().isChecked(), true, 'The shortcut is still pinned after restarting the app');
    assert.equal(await checkbox('Show Summary').isChecked(), false, 'Built-in visibility persists after restarting the app');
    const restoredRef = (await getRef(manifest.id))?.ref;
    assert.ok(restoredRef, 'Text Workbench remains installed after restarting the app');
    assert.deepEqual(await list(restoredRef), [], 'Persisting the right rail does not auto-open plugin frontends');
    await press(config().getByRole('button', { name: 'Restore defaults', exact: true }), 'Enter');
    await assertOrder(defaults);
    assert.equal(await pin().isChecked(), false);
    assert.equal(await checkbox('Show Summary').isChecked(), true);
    await closeConfig();
  } finally {
    if (local.listening) await new Promise((resolve, reject) =>
      local.close(error => error ? reject(error) : resolve()));
  }

  await writeFile(join(output, 'right-rail-verification.json'), JSON.stringify({
    status: 'passed', plugin: manifest.id, marketplace: marketplace.name, customized,
    screenshots: ['right-rail-customization.png', 'right-rail-customization-680.png', 'right-rail-customization-680-drag.png'],
    checks: [
      'keyboard visibility, pin, Alt+ArrowUp/Down reorder, retained focus and reset',
      'built-in glyph matches the configuration row; the installed package PNG decodes on the shortcut, row and 680px drag preview',
      'cross-row drag, before/after insertion, and save on release only',
      'stationary edge scroll updates the drop target in the overflowing list',
      'Escape and outside-list release cancel without changing the saved order',
      'profile persistence without auto-launch',
      'dedicated native plugin sidebar, isolated from Browser chrome and tabs',
      'native guests yield while rail customization is open',
      'configuration popover and native guest bounds fit at 680px',
      'repeated activation of a loading pin reveals one native guest without an error',
      'retained browser tabs, selection and live page; retained plugin draft',
      'session-scoped plugin guests, non-destructive unpin and panel dismissal',
    ],
  }, null, 2) + '\n');
  console.log('Verified right rail drag and keyboard customization, profile persistence, native Browser and plugin switching, and per-chat drafts.');
}
