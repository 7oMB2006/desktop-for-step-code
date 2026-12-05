import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { mkdtemp } from './test-profile.mjs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { closeDesktopFixture } from './close-desktop-fixture.mjs';
import { settleLayout } from './settle-layout.mjs';
import { outlineWidthsAtScale } from './assert-focus-visible.mjs';

const profile = await realpath(await mkdtemp(join(tmpdir(), 'desktop-session-search-')));
const project = join(profile, 'project');
const other = join(profile, 'other');
const standalone = join(profile, 'standalone');
const root = join(profile, 'step-runtime');
const projectKey = project.replaceAll('\\', '/').toLowerCase();
const otherKey = other.replaceAll('\\', '/').toLowerCase();
await mkdir(project);
await mkdir(other);
await mkdir(standalone);
await mkdir(join(root, 'sessions'), { recursive: true });
await mkdir('test-results', { recursive: true });
const saved = {
  language: 'zh', theme: 'light', workspaces: [project, other], workspace: project,
  workspaceNames: { [projectKey]: '阶跃项目', [otherKey]: '另一项目' },
  pinnedWorkspaces: [projectKey], collapsedWorkspaces: [projectKey, '__independent__'],
  archivedSessionIds: ['search-archived'], sessionOrder: ['search-beta', 'search-alpha', 'search-independent', 'search-other'],
};
await writeFile(join(profile, 'preferences.json'), JSON.stringify(saved));
await writeFile(join(root, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\n[telemetry]\nenabled = false\n');
await writeFile(join(root, 'models.json'), JSON.stringify({ providers: {
  fixture: { baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'local-test-only',
    models: [{ id: 'fixture', name: 'Offline search verification' }] },
} }));
for (const [id, name, text, cwd] of [
  ['alpha', '修复登录', 'Investigate TOKEN refresh', project],
  ['beta', '登录测试', 'Check sign in', project],
  ['independent', '独立研究', 'Research notes', standalone],
  ['other', '界面布局', 'Review sidebar spacing', other],
  ['archived', '归档登录', 'TOKEN archived', project],
]) {
  const timestamp = new Date().toISOString();
  const entries = [
    { type: 'session', version: 3, id: `search-${id}`, cwd, timestamp },
    { type: 'message', id: 'user', parentId: null, timestamp,
      message: { role: 'user', content: [{ type: 'text', text }], timestamp: Date.parse(timestamp) } },
    { type: 'session_info', id: 'name', parentId: 'user', timestamp, name },
  ];
  await writeFile(join(root, 'sessions', `search-${id}.jsonl`), entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
}
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
delete env.STEP_API_KEY;
const executablePath = process.env.DESKTOP_VERIFY_EXE;
const launch = () => electron.launch({ ...(executablePath ? { executablePath } : { args: [resolve('.')] }), env, timeout: 60000 });
let app = await launch();
const errors = [];
let phase = 'startup';
let getHitProbe;
try {
  const page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  const cdp = await page.context().newCDPSession(page);
  await page.evaluate(() => {
    window.sessionSearchHitEvents = [];
    for (const type of ['pointerdown', 'mousedown', 'contextmenu']) document.addEventListener(type, event => {
      if (event.button !== 2) return;
      window.sessionSearchHitEvents.push({
        type, x: event.clientX, y: event.clientY, target: event.target?.className,
        row: event.target?.closest?.('.session-row')?.dataset.reorderId,
      });
    }, true);
  });
  getHitProbe = async () => {
    const selector = '.workspace-tree [data-reorder-id="search-alpha"] > button';
    const { root: { nodeId: rootNodeId } } = await cdp.send('DOM.getDocument');
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: rootNodeId, selector });
    const { quads } = nodeId ? await cdp.send('DOM.getContentQuads', { nodeId }) : { quads: [] };
    return page.evaluate(({ selector, quads }) => {
      const button = document.querySelector(selector);
      if (!button) return null;
      const rect = button.getBoundingClientRect();
      const viewport = window.visualViewport;
      const points = [[rect.x + rect.width / 2, rect.y + rect.height / 2], ...quads.map(quad => [
        (quad[0] + quad[2] + quad[4] + quad[6]) / 4, (quad[1] + quad[3] + quad[5] + quad[7]) / 4,
      ])];
      const describe = node => node && ({ tag: node.localName, className: node.getAttribute('class'),
        pointer: getComputedStyle(node).pointerEvents, drag: getComputedStyle(node).webkitAppRegion,
        interactivity: getComputedStyle(node).interactivity });
      return { rect: rect.toJSON(), quads, scale: devicePixelRatio, width: innerWidth, height: innerHeight,
        viewport: { x: viewport.offsetLeft, y: viewport.offsetTop, width: viewport.width, height: viewport.height, scale: viewport.scale },
        hits: points.map(([x, y]) => ({ x, y, hit: describe(document.elementFromPoint(x, y)),
          stack: document.elementsFromPoint(x, y).slice(0, 10).map(describe) })),
        events: window.sessionSearchHitEvents,
      };
    }, { selector, quads });
  };
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
  });
  await page.waitForFunction(() => document.querySelectorAll('.session-row').length === 4 && !document.querySelector('.new-chat')?.disabled,
    undefined, { timeout: 60000 });
  const search = page.getByRole('textbox', { name: '搜索会话', exact: true });
  const tree = page.locator('.workspace-tree');
  const projectGroup = page.locator('[data-reorder-kind="workspace"]').filter({ has: page.getByRole('button', { name: '阶跃项目', exact: true }) });
  const rowIds = () => tree.locator('.session-row').evaluateAll(rows => rows.map(row => row.dataset.reorderId));
  const snapshot = () => page.evaluate(() => window.desktop.snapshot());
  const before = await snapshot();
  const beforeIds = await rowIds();
  const message = page.getByRole('textbox', { name: '消息', exact: true });
  await message.fill('Keep my draft while searching');
  const searchToggle = page.getByRole('button', { name: '搜索', exact: true });
  const anchor = await searchToggle.boundingBox();
  await searchToggle.press('Enter');
  assert.equal(await search.evaluate(input => document.activeElement === input && !input.readOnly), true);
  await page.locator('.sidebar-search-field').evaluate(async element => {
    await Promise.all(element.getAnimations().map(animation => animation.finished));
  });
  assert.deepEqual(await page.locator('.sidebar-search-toggle').boundingBox(), anchor);
  phase = 'matches and temporary expansion';
  for (const query of ['token', 'TOKEN 阶跃', '修复登录', project.replaceAll('\\', '/') + ' token']) {
    await search.fill(query);
    await page.waitForFunction(() => document.querySelectorAll('.session-row').length === 1);
    assert.deepEqual(await rowIds(), ['search-alpha'], query);
    assert.equal(await projectGroup.locator('.workspace-disclosure').getAttribute('aria-hidden'), 'false');
    assert.ok(await tree.locator('.session-search-preview').innerText());
  }
  await search.fill('阶跃项目');
  await page.waitForFunction(() => document.querySelectorAll('.session-row').length === 2);
  assert.deepEqual(await rowIds(), ['search-beta', 'search-alpha'], 'Saved order is retained within results');
  await search.fill('独立会话');
  await page.waitForFunction(() => document.querySelectorAll('.session-row').length === 1);
  assert.deepEqual(await rowIds(), ['search-independent']);
  assert.equal(await tree.locator('.independent-group .workspace-disclosure').getAttribute('aria-hidden'), 'false');
  await search.fill('阶跃项目');
  await page.waitForFunction(() => document.querySelectorAll('.session-row').length === 2);
  const orderBefore = (await snapshot()).preferences.sessionOrder;
  await tree.locator('[data-reorder-id="search-alpha"] > button').first().press('Alt+ArrowUp');
  assert.deepEqual((await snapshot()).preferences.sessionOrder, orderBefore, 'Filtered rows cannot rewrite manual order');
  phase = 'no matches and composition escape';
  await search.fill('not-found');
  await page.getByText('没有匹配的会话', { exact: true }).waitFor();
  assert.equal(await tree.locator('.workspace-group').count(), 0, 'Do not leave empty project headings');
  await search.evaluate(input => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })));
  assert.equal(await page.locator('.sidebar-search-field').evaluate(element => element.inert), false, 'IME Escape does not dismiss search');
  phase = 'query does not launch a worker or discard the draft';
  const after = await snapshot();
  assert.equal(after.draftId, before.draftId);
  assert.equal(after.runtimeId, before.runtimeId);
  assert.deepEqual(after.runtimes, before.runtimes);
  assert.deepEqual(after.preferences.collapsedWorkspaces, before.preferences.collapsedWorkspaces);
  assert.equal(await message.innerText(), 'Keep my draft while searching');
  await search.press('Escape');
  assert.equal(await searchToggle.evaluate(button => document.activeElement === button), true);
  assert.deepEqual(await rowIds(), beforeIds);
  assert.equal(await projectGroup.locator('.workspace-disclosure').getAttribute('aria-hidden'), 'true');
  phase = 'session labels and right-click menu';
  const labelMenu = page.getByRole('group', { name: '会话操作', exact: true });
  const quick = labelMenu.getByRole('group', { name: '最近使用的标签' });
  const more = quick.getByRole('button', { name: '更多标签' });
  const allLabels = page.getByRole('region', { name: '全部标签', exact: true });
  const filter = page.getByRole('button', { name: /^筛选标签:/ });
  const filterMenu = page.getByRole('menu', { name: '筛选标签', exact: true });
  const chooseLabel = async name => {
    await filter.click();
    await filterMenu.getByRole('menuitemradio', { name, exact: true }).click();
  };
  assert.equal(await filter.count(), 0);
  await searchToggle.click();
  await search.fill('登录');
  assert.equal(await rowIds().then(ids => ids.length), 2);
  const alpha = tree.locator('[data-reorder-id="search-alpha"] > button').first();
  const openLabelMenu = async () => {
    // Search expands the filtered group; a pending tree scroll dismisses its menu.
    await settleLayout(alpha);
    await alpha.scrollIntoViewIfNeeded();
    await settleLayout(alpha);
    await alpha.click({ button: 'right' });
    await labelMenu.waitFor();
  };
  const titleX = () => alpha.locator(':scope > span').first().evaluate(text => text.getBoundingClientRect().x);
  const originalTitleX = await titleX();
  await openLabelMenu();
  assert.equal(await quick.getByRole('button').count(), 6, 'Five quick tags and a chevron');
  assert.equal(await labelMenu.getByRole('menuitem', { name: '重命名' }).isVisible(), true);
  const checkQuickAlignment = async () => {
    const offsets = await quick.getByRole('button').evaluateAll(buttons => {
      const centerX = node => {
        const bounds = node.getBoundingClientRect();
        return bounds.left + bounds.width / 2;
      };
      return buttons.flatMap(button => {
        const x = centerX(button);
        return [...button.querySelectorAll(':scope > .session-label-emoji, :scope > .session-label-check, :scope > svg')]
          .map(node => ({ label: button.getAttribute('aria-label'), offset: centerX(node) - x }));
      });
    });
    assert.equal(offsets.length, 11, 'Five quick icons, five selection marks and the chevron');
    for (const { label, offset } of offsets) {
      assert.ok(Math.abs(offset) <= 0.5, `${label}: quick controls must be centered, offset was ${offset}px`);
    }
  };
  await checkQuickAlignment();
  const resume = quick.getByRole('button', { name: '待续', exact: true });
  const setTag = async (button, pressed) => {
    await button.click();
    await page.waitForFunction(({ id, pressed }) =>
      [...document.querySelectorAll(`.session-label-context [data-label-id="${id}"]`)]
        .some(button => !button.closest('[inert]') && button.getAttribute('aria-pressed') === pressed),
    { id: await button.getAttribute('data-label-id'), pressed: String(pressed) });
  };
  const pressAndSample = async (button, pressed) => {
    await button.evaluate(element => {
      const observer = new MutationObserver(() => {
        const fill = element.querySelector('.session-label-fill');
        const motion = fill.getAnimations().find(animation => animation.effect.getTiming().duration === 210);
        const keyframes = motion?.effect.getKeyframes() ?? [];
        element.dataset.sampledMotion = JSON.stringify(keyframes.map(frame => [frame.offset, Number(frame.opacity), frame.easing]));
        observer.disconnect();
      });
      observer.observe(element, { attributes: true, attributeFilter: ['aria-pressed'] });
    });
    await setTag(button, pressed);
    return JSON.parse(await button.getAttribute('data-sampled-motion'));
  };
  const applying = await pressAndSample(resume, true);
  await checkQuickAlignment();
  assert.deepEqual(applying.map(frame => frame[0]), [0, .24, .72, 1]);
  assert.deepEqual(applying.map(frame => frame[1]), [0, .14, .9, 1]);
  assert.ok(applying.slice(0, 3).every(frame => frame[2].startsWith('cubic-bezier')));
  await alpha.locator('.session-label-gutter', { hasText: '📝' }).waitFor();
  assert.equal(await titleX(), originalTitleX, 'The label does not indent the title');
  await resume.evaluate(button => Promise.all(button.getAnimations({ subtree: true }).map(motion => motion.finished)));
  const removing = await pressAndSample(resume, false);
  assert.deepEqual(removing.map(frame => Number(frame[1].toFixed(2))), [1, .86, .1, 0]);
  assert.equal(await alpha.locator('.session-label-gutter').count(), 0);
  await setTag(resume, true);
  await more.press('ArrowRight');
  await allLabels.waitFor();
  const labelScroll = allLabels.getByRole('scrollbar', { name: '滚动标签列表' });
  const labelList = allLabels.locator('.session-label-list');
  await settleLayout(allLabels);
  assert.equal(await labelScroll.getAttribute('aria-controls'), await labelList.getAttribute('id'));
  assert.equal(await labelList.evaluate(list => getComputedStyle(list).scrollbarWidth), 'none');
  await labelList.hover();
  await page.mouse.wheel(0, 80);
  await page.waitForFunction(() => document.querySelector('.session-label-list')?.scrollTop > 0);
  await labelScroll.press('Home');
  assert.equal(await labelList.evaluate(list => list.scrollTop), 0);
  await labelScroll.press('End');
  assert.equal(await labelList.evaluate(list => list.scrollTop), await labelList.evaluate(list => list.scrollHeight - list.clientHeight));
  assert.equal(await labelScroll.evaluate(track => track === document.activeElement), true);
  await labelScroll.press('Home');
  await labelScroll.and(page.locator('[aria-valuenow="0"]')).waitFor();
  const trackBox = await labelScroll.boundingBox();
  const thumbBox = await labelScroll.locator('.conversation-scroll-thumb').boundingBox();
  await page.mouse.move(thumbBox.x + thumbBox.width / 2, thumbBox.y + thumbBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(thumbBox.x + thumbBox.width / 2, trackBox.y + trackBox.height - thumbBox.height / 2, { steps: 6 });
  await page.mouse.up();
  assert.ok(await labelList.evaluate(list => list.scrollTop > 0));
  await labelScroll.press('Home');
  await setTag(allLabels.getByRole('button', { name: '红', exact: true }), true);
  await setTag(allLabels.getByRole('button', { name: '黄', exact: true }), true);
  await alpha.locator('.session-label-gutter', { hasText: '🟡' }).waitFor();
  assert.equal(await allLabels.getByRole('button', { name: '红', exact: true }).getAttribute('aria-pressed'), 'false');
  await allLabels.getByRole('button', { name: '新建标签…', exact: true }).click();
  const labelName = allLabels.getByRole('textbox', { name: '标签名称' });
  assert.equal(await labelName.evaluate(input => document.activeElement === input), true);
  const nextIcons = allLabels.getByRole('button', { name: '下一页图标' });
  for (let pageIndex = 2; pageIndex <= 4; pageIndex++) {
    await nextIcons.click();
    await allLabels.getByText(new RegExp(`${pageIndex} / 4`)).waitFor();
  }
  await allLabels.getByRole('button', { name: '握手' }).click();
  await labelName.fill('待续');
  await labelName.press('Enter');
  await allLabels.getByRole('alert').getByText('已有同名标签').waitFor();
  await labelName.fill('发布确认');
  await labelName.press('Enter');
  await allLabels.getByRole('button', { name: '发布确认', exact: true, pressed: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await more.evaluate(button => document.activeElement === button), true);
  await page.keyboard.press('Escape');
  assert.equal(await alpha.evaluate(button => document.activeElement === button), true);
  phase = 'session label filtering and existing search';
  await chooseLabel('发布确认');
  assert.deepEqual(await rowIds(), ['search-alpha']);
  await search.fill('登录测试');
  await page.getByText('没有匹配的会话', { exact: true }).waitFor();
  await search.fill('');
  assert.deepEqual(await rowIds(), ['search-alpha']);
  assert.equal(await page.getByRole('button', { name: '搜索聊天记录', exact: true }).isVisible(), true);
  await filter.press('Escape');
  assert.deepEqual(await rowIds(), beforeIds);
  assert.equal(await filter.count(), 0);
  const storedLabels = (await snapshot()).preferences.sessionLabels;
  const custom = storedLabels.custom.find(label => label.zh === '发布确认');
  assert.equal(custom?.emoji, '🤝');
  assert.deepEqual(storedLabels.bySession['search-alpha'], ['resume', 'status-yellow', custom.id]);
  phase = 'bounded label popovers';
  for (const [theme, width] of [['light', 1200], ['dark', 600]]) {
    const size = await app.evaluate(({ BrowserWindow }, width) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setSize(width, 660);
      return window.getContentSize();
    }, width);
    await page.waitForFunction(([width, height]) => innerWidth === width && innerHeight === height, size);
    await page.evaluate(theme => window.desktop.preferences({ theme }), theme);
    if (width < 760) {
      await page.waitForFunction(() => document.querySelector('.app')?.classList.contains('sidebar-compact'));
      const toggle = page.locator('.window-sidebar-toggle');
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    }
    await searchToggle.click();
    await search.fill('修复登录');
    await openLabelMenu();
    console.log(`Packaged hit probe (${theme}, ${size}): ${JSON.stringify(await getHitProbe())}`);
    await checkQuickAlignment();
    if (theme === 'dark') await quick.screenshot({ path: 'test-results/session-label-quick-dark.png' });
    await more.click();
    await settleLayout(allLabels);
    await allLabels.screenshot({ path: `test-results/session-label-scroll-${theme}-${width}.png` });
    await allLabels.getByRole('button', { name: '新建标签…', exact: true }).click();
    await settleLayout(allLabels);
    assert.equal(await allLabels.evaluate(element => {
      const { top, left, bottom, right } = element.getBoundingClientRect();
      return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight;
    }), true, `${theme} ${width}px: label panel must stay within the window`);
    assert.equal(await allLabels.evaluate(element => element.scrollHeight <= element.clientHeight), true,
      'The inactive page must not add an outer scrollbar to the editor');
    await page.screenshot({ path: `test-results/session-labels-${theme}-${width}.png` });
    await labelName.press('Escape');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await search.press('Escape');
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1200, 850));
  await page.waitForFunction(() => innerWidth > 760 && !document.querySelector('.app')?.classList.contains('sidebar-compact'));
  phase = 'light, dark, narrow and keyboard focus bounds';
  for (const [theme, width] of [['light', 1200], ['dark', 1200], ['light', 600], ['dark', 600]]) {
    phase = `keyboard focus bounds (${theme}, ${width}px)`;
    await page.evaluate(theme => window.desktop.preferences({ theme }), theme);
    await page.reload();
    const size = await app.evaluate(({ BrowserWindow }, width) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setSize(width, 850);
      return window.getContentSize();
    }, width);
    await page.waitForFunction(([width, height]) => innerWidth === width && innerHeight === height, size);
    await page.waitForFunction(() => !document.querySelector('.new-chat')?.disabled);
    if (width < 760) {
      await page.waitForFunction(() => document.querySelector('.app')?.classList.contains('sidebar-compact'));
      const toggle = page.locator('.window-sidebar-toggle');
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    }
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    await search.fill('登录');
    await search.press('ArrowRight');
    await settleLayout(search);
    const focus = await search.evaluate(input => {
      const row = input.closest('.sidebar-utility-row');
      const style = getComputedStyle(row), rect = row.getBoundingClientRect();
      let contained = true;
      for (let parent = row.parentElement; parent; parent = parent.parentElement) {
        const bounds = parent.getBoundingClientRect(), css = getComputedStyle(parent);
        if (/(auto|scroll|hidden|clip)/.test(css.overflowX)) contained &&= rect.left - 4 >= bounds.left && rect.right + 4 <= bounds.right;
        if (/(auto|scroll|hidden|clip)/.test(css.overflowY)) contained &&= rect.top - 4 >= bounds.top && rect.bottom + 4 <= bounds.bottom;
      }
      return { outline: style.outlineWidth, outlineStyle: style.outlineStyle, contained, noOverflow: document.documentElement.scrollWidth <= innerWidth };
    });
    assert.deepEqual(focus, { outline: (await page.evaluate(outlineWidthsAtScale)).normal,
      outlineStyle: 'solid', contained: true, noOverflow: true });
    await page.locator('.sidebar').evaluate(async element => {
      await Promise.all(element.getAnimations({ subtree: true }).filter(animation =>
        animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})));
    });
    await page.screenshot({ path: `test-results/session-search-${theme}-${width}.png` });
  }
  phase = 'opening a filtered result';
  await tree.locator('[data-reorder-id="search-alpha"] > button').first().click();
  await page.waitForFunction(() => document.querySelector('.window-session-title')?.textContent === '修复登录' &&
    document.querySelector('.composer-wrap')?.getAttribute('aria-busy') === 'false' &&
    !document.querySelector('.composer > .composer-input')?.disabled, undefined, { timeout: 60000 });
  assert.equal((await snapshot()).state.sessionId, 'search-alpha');
  await page.evaluate(() => window.desktop.preferences({ language: 'en' }));
  await page.reload();
  await page.locator('.window-sidebar-toggle[aria-expanded=false]').click();
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const englishSearch = page.getByRole('textbox', { name: 'Search sessions', exact: true });
  await englishSearch.fill('missing');
  await page.getByText('No matching sessions', { exact: true }).waitFor();
  phase = 'focus fade and accessible overrides';
  const row = page.locator('.sidebar-utility-row');
  const outline = await page.evaluate(outlineWidthsAtScale);
  const motion = () => row.evaluate(element => {
    const { transitionProperty, transitionDuration, outlineWidth, outlineStyle } = getComputedStyle(element);
    return { transitionProperty, transitionDuration, outlineWidth, outlineStyle };
  });
  assert.equal((await motion()).transitionProperty, 'outline-color');
  assert.equal((await motion()).transitionDuration, '0.24s');
  await englishSearch.evaluate(element => element.blur());
  assert.equal((await motion()).transitionDuration, '0.18s');
  await englishSearch.focus();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { transitionProperty: _reducedTransition, ...reducedFocus } = await motion();
  assert.deepEqual(reducedFocus, { transitionDuration: '0s', outlineWidth: outline.normal, outlineStyle: 'solid' });
  await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' });
  const { transitionProperty: _forcedTransition, ...forcedFocus } = await motion();
  assert.deepEqual(forcedFocus, { transitionDuration: '0s', outlineWidth: outline.forced, outlineStyle: 'solid' });
  await englishSearch.press('Escape');
  assert.equal((await motion()).outlineStyle, 'none');
  assert.equal(await page.getByRole('button', { name: 'Search', exact: true }).evaluate(element => element === document.activeElement), true);
  phase = 'session labels survive a complete desktop restart';
  await closeDesktopFixture(app);
  app = undefined;
  app = await launch();
  const reopened = await app.firstWindow();
  reopened.on('pageerror', error => errors.push(error.message));
  await reopened.waitForFunction(() => document.querySelectorAll('.session-row').length === 4 && !document.querySelector('.new-chat')?.disabled);
  const restored = await reopened.evaluate(() => window.desktop.snapshot());
  assert.deepEqual(restored.preferences.sessionLabels, storedLabels);
  await assert.rejects(reopened.evaluate(() => window.desktop.changeSessionLabel('missing', { type: 'toggle', id: 'resume' })),
    /session-label:unavailable/);
  assert.deepEqual(errors, []);
  console.log('PASS: session search, labels and restart persistence, ordering, temporary expansion, archive exclusion, draft/runtime isolation, filtered navigation, IME, focus bounds, themes and narrow layouts');
} catch (error) {
  console.error(`Session search phase: ${phase}`);
  if (getHitProbe) console.error(`Packaged failure hit probe: ${JSON.stringify(await getHitProbe().catch(e => String(e)))}`);
  const page = await app?.firstWindow().catch(() => null);
  if (page) {
    if (phase === 'bounded label popovers') {
      const layout = await page.evaluate(() => {
        const inspect = element => {
          if (!element) return null;
          const { x, y, width, height } = element.getBoundingClientRect();
          const { display, visibility, opacity, overflowY, transform, gridTemplateRows } = getComputedStyle(element);
          return { x, y, width, height, display, visibility, opacity, overflowY, transform, gridTemplateRows,
            scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
            hidden: element.getAttribute('aria-hidden'), inInertTree: Boolean(element.closest('[inert]')),
            motion: element.getAnimations().map(animation => ({
              state: animation.playState, progress: animation.effect?.getComputedTiming().progress,
            })),
          };
        };
        const alpha = document.querySelector('[data-reorder-id="search-alpha"] > button');
        const project = alpha?.closest('.workspace-group');
        return { viewport: [innerWidth, innerHeight], app: document.querySelector('.app')?.className,
          sidebar: inspect(document.querySelector('.sidebar')), tree: inspect(document.querySelector('.workspace-tree')),
          pinned: inspect(document.querySelector('.pinned-projects')), project: inspect(project),
          heading: inspect(project?.querySelector('.workspace-heading')), disclosure: inspect(project?.querySelector('.workspace-disclosure')),
          row: inspect(alpha?.parentElement), button: inspect(alpha),
        };
      }).catch(() => null);
      if (layout) console.error(`Session search layout: ${JSON.stringify(layout)}`);
    }
    await page.screenshot({ path: 'test-results/session-search-failure.png' }).catch(() => {});
    console.error(await page.locator('.app-error-banner').allTextContents().catch(() => []));
  }
  throw error;
} finally {
  if (app) await closeDesktopFixture(app);
}
