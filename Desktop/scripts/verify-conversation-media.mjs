import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { prepareSessionFixture, waitForSessionFixtureSnapshot } from './session-fixture.mjs';
import { mkdtemp } from './test-profile.mjs';

const profile = await mkdtemp(join(tmpdir(), 'step-conversation-media-'));
await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'en', theme: 'light', workspaces: [] }));
await mkdir('test-results', { recursive: true });
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const executablePath = process.env.DESKTOP_VERIFY_EXE;
const app = await electron.launch({ ...(executablePath ? { executablePath } : { args: [resolve('.')] }), env, timeout: 60000 });
const fenceSource = 'flowchart LR\n  A[Write reply] --> B[Show diagram]';
const chartAlt = 'Workspace screenshot';
const picturePath = './preview.png';
try {
  const page = await app.firstWindow();
  // Native windows can be clamped to the hosted display; layout assertions use CSS viewport sizes.
  const resizeViewport = (width, height) => page.setViewportSize({ width, height });
  const errors = [], remote = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.url().includes('media-fixture.test')) remote.push(request.url()); });
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
  });
  // A short transcript viewport exercises actual scrolling as the image loads.
  await resizeViewport(1200, 540);
  const snapshot = await prepareSessionFixture(page);
  const runtimeId = snapshot.runtimeId, sessionId = snapshot.state.sessionId;
  assert.ok(runtimeId && sessionId);
  const workspace = snapshot.runtimes.find(item => item.runtimeId === runtimeId).cwd;
  const raster = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 600; canvas.height = 238;
    const ctx = canvas.getContext('2d');
    const bars = [92, 126, 118, 156, 166, 188];
    ctx.fillStyle = '#eff4f5'; ctx.fillRect(0, 0, 600, 238);
    ctx.fillStyle = '#233740'; ctx.font = 'bold 23px system-ui'; ctx.fillText('Render pipeline', 30, 42);
    for (const [index, bar] of bars.entries()) {
      ctx.fillStyle = index === 5 ? '#255f76' : '#a4bac3';
      ctx.fillRect(30 + index * 91, 211 - bar * .68, 62, bar * .68);
    }
    return canvas.toDataURL('image/png');
  });
  await writeFile(join(workspace, 'preview.png'), Buffer.from(raster.split(',')[1], 'base64'));
  assert.equal(await page.evaluate(({ runtimeId, sessionId, picturePath }) => window.desktop.conversationImage(runtimeId, sessionId, picturePath),
    { runtimeId, sessionId, picturePath }), raster);
  assert.equal(await page.evaluate(({ runtimeId, picturePath }) => window.desktop.conversationImage(runtimeId, 'not-this-session', picturePath),
    { runtimeId, picturePath }), null);
  console.log('Conversation media: real workspace IPC passed');

  await app.evaluate(({ ipcMain }, snapshot) => {
    const handler = ipcMain._invokeHandlers.get('desktop');
    globalThis.mediaHandler = handler;
    // The fixture has no provider credentials. Keep the real session owner and
    // draft IPC, but bypass model readiness only in the synthetic renderer state.
    globalThis.mediaSnapshot = { ...snapshot, state: { ...snapshot.state, desktopStartup: undefined }, messages: [] };
    globalThis.mediaImageRequests = [];
    globalThis.mediaPrompts = [];
    ipcMain.removeHandler('desktop');
    ipcMain.handle('desktop', (event, method, ...args) => {
      if (method === 'snapshot') return globalThis.mediaSnapshot;
      if (method === 'command' && args[0] === 'prompt') {
        globalThis.mediaPrompts.push(args[1]);
        return; // This acceptance checks the renderer submission, not a model response.
      }
      if (method === 'copyText') { globalThis.mediaCopied = args[0]; return; }
      if (method === 'conversationImage') globalThis.mediaImageRequests.push(args);
      const result = handler(event, method, ...args);
      return method === 'saveDiagramSvg' ? Promise.resolve(result).catch(error => {
        globalThis.diagramSaveError = error.message;
        throw error;
      }) : result;
    });
  }, snapshot);
  await page.reload();
  await page.locator('.composer-input').waitFor();
  const emit = events => app.evaluate(({ BrowserWindow }, events) => {
    const snapshot = globalThis.mediaSnapshot;
    for (const event of events) {
      if (event.type === 'agent_start' || event.type === 'agent_end') snapshot.state.isStreaming = event.type === 'agent_start';
      if (event.type === 'message_start') snapshot.messages.push(event.message);
      if (event.type === 'message_update') {
        const part = snapshot.messages.at(-1).content[0];
        part.text += event.assistantMessageEvent.delta;
      }
      BrowserWindow.getAllWindows()[0].webContents.send('runtime-event', event);
    }
  }, events);
  const delta = text => emit([{ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } }]);
  const body = 'Build output\n\n' + '```mermaid\n' + fenceSource;
  await emit([
    { type: 'agent_start' },
    { type: 'message_start', message: { role: 'user', content: 'Show how the preview pipeline works.', timestamp: Date.now() } },
    { type: 'message_start', message: { role: 'assistant', content: [{ type: 'text', text: '' }], timestamp: Date.now() } },
  ]);
  await delta(body);
  await page.locator('.response-active pre').filter({ hasText: 'Write reply' }).waitFor();
  assert.equal(await page.locator('[data-mermaid-state]').count(), 0, 'an incomplete fence does not start diagram rendering');
  await delta('\n```');
  await page.locator('.response-active pre').filter({ hasText: 'Write reply' }).waitFor();
  assert.equal(await page.locator('[data-mermaid-state]').count(), 0, 'the last streaming line can still be extended');
  await delta('\n\n');
  const diagram = page.locator('.message-mermaid-image').first();
  const waitForDiagram = () => page.waitForFunction(() => {
    const image = document.querySelector('.message-mermaid-image');
    return image?.complete && image.naturalWidth > 0;
  });
  await waitForDiagram();
  assert.equal(await page.locator('.response-active').count(), 1, 'closed diagram renders before the turn completes');
  assert.ok(await diagram.evaluate(image => Math.abs(image.getBoundingClientRect().width - image.naturalWidth) <= 1),
    'a compact diagram stays at its original size');
  const light = await diagram.getAttribute('src');
  const svgLabels = xml => page.evaluate(xml => {
    return [...new DOMParser().parseFromString(xml, 'image/svg+xml').querySelectorAll('text')]
      .map(node => node.textContent.replace(/\s/g, ''));
  }, xml);
  const labels = await svgLabels(decodeURIComponent(light.slice(light.indexOf(',') + 1)));
  assert.ok(labels.includes('Writereply'), `SVG contains the expected node label: ${labels.join(', ')}`);
  assert.ok(await diagram.evaluate(image => {
    const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let painted = 0;
    for (let offset = 4; offset < pixels.length; offset += 4) {
      if (pixels[offset + 3] && [0, 1, 2].some(channel => Math.abs(pixels[offset + channel] - pixels[channel]) > 20)) painted++;
    }
    return pixels[3] === 0 && painted > 100;
  }), 'the inline diagram has painted content on a transparent background');
  await page.getByRole('button', { name: 'Copy source', exact: true }).click();
  assert.equal(await app.evaluate(() => globalThis.mediaCopied), fenceSource);
  await page.getByRole('button', { name: 'View source' }).click();
  assert.equal(await page.locator('.message-mermaid pre code').textContent(), fenceSource);
  await page.getByRole('button', { name: 'Show diagram' }).click();
  const viewer = page.getByRole('dialog', { name: 'Preview Mermaid diagram' });
  const viewport = viewer.locator('.attachment-preview-image');
  const settleDiagramViewer = (dialog = viewer) => dialog.evaluate(async element => {
    await Promise.allSettled(element.getAnimations({ subtree: true })
      .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
      .map(animation => animation.finished));
    await element.querySelector('img').decode();
  });
  const dimensions = (view = viewport) => view.locator('img').evaluate(image => {
    const shown = image.getBoundingClientRect(), stage = image.parentElement.getBoundingClientRect();
    return { source: image.naturalWidth, sourceHeight: image.naturalHeight, shown: shown.width, shownHeight: shown.height,
      stage: stage.width, stageHeight: stage.height, x: shown.left, y: shown.top, stageX: stage.left, stageY: stage.top };
  });
  const actualSize = viewer.getByRole('button', { name: 'Actual size (100%)', exact: true });
  const near = (value, target) => Math.abs(value - target) <= 1;
  const isFocused = locator => locator.evaluate(element => element === document.activeElement);
  const focusDiagramViewport = async () => {
    await viewer.getByRole('button', { name: 'Close preview' }).focus();
    await page.keyboard.press('Tab');
    assert.ok(await viewport.evaluate(element => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const extent = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      return element === document.activeElement && element.matches(':focus-visible')
        && style.outlineStyle !== 'none' && extent > 0
        && rect.left >= extent && rect.top >= extent && rect.right + extent <= innerWidth && rect.bottom + extent <= innerHeight;
    }), 'Tab reaches the diagram viewport and shows its full focus outline');
  };
  const rightEdge = size => near(size.x + size.shown, size.stageX + size.stage);
  const bottomEdge = size => near(size.y + size.shownHeight, size.stageY + size.stageHeight);
  const panToEdge = async (key, atEdge) => {
    for (let count = 0; count < 50 && !atEdge(await dimensions()); count++) await page.keyboard.press(key);
    assert.ok(atEdge(await dimensions()), `${key} reaches the diagram edge`);
    await page.keyboard.press(key);
    assert.ok(atEdge(await dimensions()), `${key} stops at the diagram edge`);
  };
  const expand = page.getByRole('button', { name: 'Expand diagram' }).first();
  await expand.focus(); await page.keyboard.press('Enter');
  await settleDiagramViewer();
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await page.getByText('125%', { exact: true }).waitFor();
  await actualSize.click();
  const compact = await dimensions();
  assert.ok(compact.source < compact.stage && compact.sourceHeight < compact.stageHeight
    && near(compact.shown, compact.source) && near(compact.shownHeight, compact.sourceHeight)
    && near(compact.x - compact.stageX, (compact.stage - compact.shown) / 2)
    && near(compact.y - compact.stageY, (compact.stageHeight - compact.shownHeight) / 2),
    `actual size keeps a compact diagram centered: ${JSON.stringify(compact)}`);
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'detached' });
  assert.ok(await expand.evaluate(element => element === document.activeElement));
  await diagram.focus();
  await page.keyboard.press('Space');
  await viewer.waitFor();
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'detached' });
  assert.ok(await diagram.evaluate(element => element === document.activeElement));
  console.log('Conversation media: streaming Mermaid, painted SVG, original size, source, and both keyboard preview triggers passed');

  const atConversationBottom = () => {
    const scroll = document.querySelector('.conversation');
    return scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 2;
  };
  const jumpToBottom = page.locator('.jump-to-bottom');
  // Focusing the earlier diagram can leave a short viewport reading history.
  // Start the streaming-image check in follow mode, not at the preview opener.
  if (await jumpToBottom.isVisible()) {
    await jumpToBottom.click();
    console.log('Conversation media: resumed following after keyboard previews');
  } else {
    await page.locator('.composer-input').focus();
  }
  await page.waitForFunction(atConversationBottom);

  const scrollState = () => page.locator('.conversation').evaluate(scroll => ({
    viewport: [innerWidth, innerHeight], top: scroll.scrollTop, height: scroll.scrollHeight, visible: scroll.clientHeight,
    overflowY: getComputedStyle(scroll).overflowY, scrollBehavior: getComputedStyle(scroll).scrollBehavior,
    contentHeight: scroll.querySelector('.messages')?.getBoundingClientRect().height,
    selectionCollapsed: window.getSelection()?.isCollapsed, jumpToBottom: Boolean(document.querySelector('.jump-to-bottom')),
  }));
  const beforePicture = await scrollState();
  await delta(`The bitmap below is a native screenshot, not an attachment card.\n\n![${chartAlt}](${picturePath})\n\n`);
  const picture = page.getByRole('button', { name: `Preview ${chartAlt}` });
  await picture.waitFor();
  await page.waitForFunction(alt => [...document.images].some(image => image.alt === alt && image.complete && image.naturalWidth === 600), chartAlt);
  try {
    await page.waitForFunction(atConversationBottom);
  } catch (error) {
    console.error('Conversation media: scroll before/after bitmap', beforePicture, await scrollState());
    throw error;
  }
  const afterPicture = await scrollState();
  assert.ok(afterPicture.height - afterPicture.visible > 100 && afterPicture.height - beforePicture.height > 180,
    'the decoded image increases the scrollable height in the short viewport');
  await page.screenshot({ path: 'test-results/conversation-media-light.png' });
  await picture.focus(); await page.keyboard.press('Enter');
  const picturePreview = page.getByRole('dialog', { name: `Preview ${chartAlt}` });
  await picturePreview.evaluate(async element => {
    await Promise.allSettled(element.getAnimations({ subtree: true })
      .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
      .map(animation => animation.finished));
  });
  assert.equal(await picturePreview.locator('.attachment-preview-image').getAttribute('tabindex'), null,
    'ordinary image preview keeps its existing Tab order');
  await page.screenshot({ path: 'test-results/conversation-media-image-preview.png' });
  await page.keyboard.press('Escape');
  await picturePreview.waitFor({ state: 'detached' });
  assert.ok(await picture.evaluate(element => element === document.activeElement));

  const rest = '![Remote stays text](https://media-fixture.test/photo.png)\n\n![Missing stays text](./missing.png)\n\n'
    + '[Ordinary file link](./preview.png)\n\n```mermaid\nnot a diagram\n```\n\n';
  await delta(rest);
  await page.locator('[data-mermaid-state="fallback"] pre').filter({ hasText: 'not a diagram' }).waitFor();
  assert.equal(await page.locator('img[alt="Remote stays text"], img[alt="Missing stays text"]').count(), 0);
  await page.getByText('Remote stays text', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Ordinary file link' }).waitFor();
  assert.deepEqual(remote, []);
  const requests = await app.evaluate(() => globalThis.mediaImageRequests);
  assert.ok(requests.some(args => args[2] === picturePath));
  assert.ok(!requests.some(args => String(args[2]).includes('media-fixture.test')));

  await page.evaluate(() => window.desktop.preferences({ theme: 'dark' }));
  await page.waitForFunction(() => document.documentElement.dataset.palette === 'dark');
  await page.waitForFunction(light => document.querySelector('.message-mermaid-image')?.getAttribute('src') !== light, light);
  await waitForDiagram();
  await resizeViewport(650, 760);
  await diagram.evaluate(image => image.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: 'test-results/conversation-media-dark-narrow.png' });
  assert.ok(await diagram.evaluate(image => {
    const rect = image.getBoundingClientRect(), column = image.closest('.response-text').getBoundingClientRect();
    return rect.width > 30 && rect.left >= column.left && rect.right <= column.right + 1;
  }), 'the diagram stays in the conversation column at narrow width');
  const scrollRect = await page.locator('.conversation').boundingBox();
  await page.mouse.move(scrollRect.x + scrollRect.width * .55, scrollRect.y + scrollRect.height * .5);
  await page.mouse.wheel(0, -1500);
  await page.waitForFunction(() => document.querySelector('.conversation').scrollTop <= 2);
  await delta('More completed prose.\n\n'.repeat(25));
  await page.getByText('More completed prose.', { exact: true }).last().waitFor({ state: 'attached' });
  assert.ok(await page.locator('.conversation').evaluate(element => element.scrollTop <= 2), 'historical reading stays anchored');
  await emit([{ type: 'agent_end' }]);
  await page.reload();
  await page.getByText('Build output', { exact: true }).scrollIntoViewIfNeeded();
  await waitForDiagram();
  await page.getByText('The bitmap below is a native screenshot, not an attachment card.', { exact: true }).scrollIntoViewIfNeeded();
  await picture.waitFor();
  await emit([{ type: 'message_start', message: { role: 'user', timestamp: Date.now(), content:
    '```mermaid\nsequenceDiagram\nEditor->>Runtime: Save the diagram\n```' } }]);
  const userDiagram = page.locator('.message.user .message-mermaid-image');
  await page.locator('.message.user [data-mermaid-state]').scrollIntoViewIfNeeded();
  await userDiagram.waitFor();
  assert.match(decodeURIComponent(await userDiagram.getAttribute('src')), /Save the diagram/);

  const savePath = join(profile, 'diagram-export.svg');
  const flowPath = join(profile, 'flowchart-export.svg');
  const portraitPath = join(profile, 'portrait-export.svg');
  const svgPath = join(profile, 'fenced-export.svg');
  await app.evaluate(({ dialog, clipboard, nativeImage }, paths) => {
    globalThis.diagramSaves = 0;
    dialog.showSaveDialog = async (_window, options) => {
      globalThis.diagramSaveOptions = options;
      const filePath = paths[globalThis.diagramSaves++];
      return filePath ? { canceled: false, filePath } : { canceled: true };
    };
    // Capture the actual clipboard payload without replacing the user's clipboard.
    clipboard.write = async items => {
      const blob = await items[0].getType('image/png');
      const bytes = Buffer.from(await blob.arrayBuffer());
      const raster = nativeImage.createFromBuffer(bytes);
      const { width, height } = raster.getSize();
      const alpha = raster.toBitmap()[(width * 4 + 4) * 4 + 3];
      globalThis.diagramPng = { mime: blob.type, bytes: [...bytes.subarray(0, 8)], width, height, alpha };
    };
  }, [savePath, null, flowPath, portraitPath, svgPath]);
  const wideDiagram = 'sequenceDiagram\n' + Array.from({ length: 9 }, (_, i) => `participant A${i} as Service ${i + 1}`).join('\n')
    + '\nA0->>A8: Publish a workspace diagram';
  const invalidSource = 'flowchart TD\n\n%% Example\nA[Call submit(text)] --> B[Done]';
  const invalid = `\`\`\`mermaid\n${invalidSource}\n\`\`\`\n\n`;
  const diagnosticHint = 'Wrap node labels containing parentheses in double quotes, e.g. A["submit(text)"].';
  const unsupported = '```mermaid\n%%{init: {}}%%\nflowchart TD\nA --> B\n```\n\n';
  const bulky = `\`\`\`mermaid\nflowchart TD\n${'A'.repeat(12001)}\n\`\`\`\n\n`;
  await emit([{ type: 'message_start', message: { role: 'assistant', timestamp: Date.now(), content: [
    { type: 'text', text: `Large sequence diagram\n\n\`\`\`mermaid\n${wideDiagram}\n\`\`\`\n\n${invalid}${unsupported}${bulky}` },
  ] } }]);
  const wideBlock = page.locator('.response-text').filter({ has: page.getByText('Large sequence diagram', { exact: true }) })
    .locator('[data-mermaid-source]').first();
  await page.getByText('Large sequence diagram', { exact: true }).scrollIntoViewIfNeeded();
  const wideExpand = wideBlock.getByRole('button', { name: 'Expand diagram' });
  const wideInline = wideBlock.getByRole('button', { name: 'Preview Mermaid diagram' });
  await wideInline.scrollIntoViewIfNeeded();
  const wideLayout = () => wideBlock.evaluate(block => {
    const column = block.closest('.response-text').getBoundingClientRect();
    const bounds = block.getBoundingClientRect();
    const scroll = block.closest('.conversation');
    const ruler = scroll.parentElement.querySelector('.turn-marker-layer').getBoundingClientRect();
    const rail = document.querySelector('.right-tool-rail').getBoundingClientRect();
    const image = block.querySelector('img');
    return { leftDelta: bounds.left - column.left, rightDelta: bounds.right - column.right,
      insideScroll: bounds.left >= scroll.getBoundingClientRect().left,
      beforeRuler: bounds.right <= ruler.left, beforeRail: bounds.right <= rail.left,
      noOverflow: scroll.scrollWidth <= scroll.clientWidth + 1,
      shown: image?.getBoundingClientRect().width, natural: image?.naturalWidth };
  });
  assert.ok(await wideInline.evaluate(async image => {
    await image.decode();
    const available = image.closest('.message-mermaid').clientWidth;
    return image.naturalWidth > available && Math.abs(image.getBoundingClientRect().width - available) <= 1;
  }), 'a wide diagram uses the full available inline width in a narrow window');
  assert.ok(Math.abs((await wideLayout()).leftDelta) <= 1, 'narrow windows keep the reading column');
  await page.screenshot({ path: 'test-results/conversation-media-figure-wide-narrow.png' });
  await wideInline.click();
  await settleDiagramViewer();
  const before = await dimensions();
  assert.ok(before.source > before.stage && Math.abs(before.shown - before.stage) <= 1, 'large diagram opens fitted');
  const stage = await viewport.boundingBox();
  const pointer = { x: stage.x + stage.width * .7, y: stage.y + stage.height * .5 };
  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.wheel(0, -125);
  await page.waitForFunction(previous => document.querySelector('.attachment-preview-image img').getBoundingClientRect().width > previous + 2, before.shown);
  const wheel = await dimensions();
  assert.ok(Math.abs(wheel.x + (pointer.x - before.x) / before.shown * wheel.shown - pointer.x) <= 1.5, 'wheel zoom holds its cursor anchor');
  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.down();
  await page.mouse.move(pointer.x + 35, pointer.y + 20);
  await page.mouse.up();
  const panned = await dimensions();
  assert.ok(Math.abs(panned.x - wheel.x - 35) <= 1.5, 'panning moves the diagram');
  assert.ok(near(panned.y, wheel.y), 'a drag cannot move an axis that fits');
  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.down();
  await page.mouse.move(stage.x + 10, pointer.y);
  const dragEdge = await dimensions();
  assert.ok(rightEdge(dragEdge), 'a long drag stops at the right edge with no blank strip');
  await page.mouse.move(stage.x + 28, pointer.y);
  await page.mouse.up();
  assert.ok(near((await dimensions()).x - dragEdge.x, 18), 'reversing a drag moves immediately after hitting the edge');
  const assertWideStart = size => assert.ok(size.source > size.stage && size.sourceHeight < size.stageHeight
    && near(size.shown, size.source) && near(size.x, size.stageX)
    && near(size.y - size.stageY, (size.stageHeight - size.shownHeight) / 2),
    `actual size shows the first participants and stays vertically centered: ${JSON.stringify(size)}`);
  await actualSize.click();
  assertWideStart(await dimensions());
  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 4);
  await page.screenshot({ path: 'test-results/conversation-media-diagram-actual-wide.png' });
  await focusDiagramViewport();
  const firstControl = viewer.locator('.attachment-preview-toolbar button:not(:disabled)').first();
  await page.keyboard.press('Tab');
  assert.ok(await isFocused(firstControl), 'Tab wraps from the diagram to the first toolbar control');
  await page.keyboard.press('Shift+Tab');
  assert.ok(await isFocused(viewport), 'Shift+Tab wraps back to the diagram');
  const wideStart = await dimensions();
  await page.keyboard.press('ArrowUp');
  assert.ok(near((await dimensions()).y, wideStart.y), 'the keyboard keeps the non-overflowing axis centered');
  await page.keyboard.press('ArrowRight');
  assert.ok((await dimensions()).x < wideStart.x, 'ArrowRight reveals content to the right');
  await panToEdge('ArrowRight', rightEdge);
  await page.screenshot({ path: 'test-results/conversation-media-diagram-keyboard-wide.png' });
  const wideEnd = await dimensions();
  await page.keyboard.press('ArrowLeft');
  assert.ok((await dimensions()).x > wideEnd.x, 'ArrowLeft moves back toward the start');
  await page.keyboard.press('ArrowRight');
  await resizeViewport(740, 760);
  await page.waitForFunction(() => {
    const stage = document.querySelector('.attachment-preview-image');
    return innerWidth === 740
      && Math.abs(stage.querySelector('img').getBoundingClientRect().right - stage.getBoundingClientRect().right) <= 1;
  });
  assert.ok(near((await dimensions()).shown, wideEnd.shown), 'manual pan is clamped after resize without resetting the zoom');
  await viewer.getByRole('button', { name: 'Zoom out', exact: true }).click();
  assert.ok(rightEdge(await dimensions()), 'zooming out also clamps the previous pan');
  await viewer.getByRole('button', { name: 'Fit to window' }).click();
  const fitAgain = await dimensions();
  assert.ok(near(fitAgain.shown, fitAgain.stage) && near(fitAgain.x, fitAgain.stageX), 'fit restores the whole diagram');
  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 4);
  await page.screenshot({ path: 'test-results/conversation-media-diagram-viewer.png' });
  await resizeViewport(820, 760);
  await page.waitForFunction(previous => {
    const stage = document.querySelector('.attachment-preview-image');
    const width = stage.clientWidth;
    return width > previous && Math.abs(stage.querySelector('img').getBoundingClientRect().width - width) <= 1;
  }, fitAgain.stage);
  await actualSize.click();
  assertWideStart(await dimensions());
  await resizeViewport(740, 760);
  await page.waitForFunction(() => {
    const stage = document.querySelector('.attachment-preview-image');
    return innerWidth === 740
      && Math.abs(stage.querySelector('img').getBoundingClientRect().left - stage.getBoundingClientRect().left) <= 1;
  });
  assertWideStart(await dimensions());
  await viewer.getByRole('button', { name: 'Fit to window' }).click();
  await viewer.getByRole('button', { name: 'Copy PNG' }).click();
  await viewer.getByText('PNG copied', { exact: true }).waitFor();
  const clipboard = await app.evaluate(() => globalThis.diagramPng);
  assert.deepEqual(clipboard.bytes, [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(clipboard.alpha, 255, 'copied PNG includes the preview backdrop');
  assert.ok(clipboard.width > before.stage && clipboard.height > 20 && clipboard.width * clipboard.height <= 2_000_000);
  await viewer.getByRole('button', { name: 'Export SVG' }).click();
  const saveStatus = viewer.getByRole('status').filter({ hasText: /SVG exported|Could not export SVG/u });
  await saveStatus.waitFor();
  assert.equal(await saveStatus.textContent(), 'SVG exported', await app.evaluate(() => globalThis.diagramSaveError));
  const exported = await readFile(savePath, 'utf8');
  assert.match(exported, /^<svg\b/);
  assert.ok((await svgLabels(exported)).includes('Publishaworkspacediagram'));
  const saveOptions = await app.evaluate(() => globalThis.diagramSaveOptions);
  assert.deepEqual(saveOptions.filters, [{ name: 'SVG', extensions: ['svg'] }]);
  await viewer.getByRole('button', { name: 'Export SVG' }).click();
  await viewer.locator('button[aria-label="Export SVG"][aria-disabled="false"]').waitFor();
  assert.equal(await app.evaluate(() => globalThis.diagramSaves), 2);
  assert.equal(await viewer.getByText('SVG exported', { exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'detached' });
  assert.ok(await wideInline.evaluate(image => image === document.activeElement));
  await expand.click();
  await viewer.getByRole('button', { name: 'Export SVG' }).click();
  await saveStatus.waitFor();
  assert.equal(await saveStatus.textContent(), 'SVG exported', await app.evaluate(() => globalThis.diagramSaveError));
  assert.ok((await svgLabels(await readFile(flowPath, 'utf8'))).includes('Writereply'));
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'detached' });
  for (const [snippet, reason] of [['A[Call submit(text)]', 'syntax'], ['%%{init:', 'configuration'], ['A'.repeat(12001), 'limit']]) {
    const pre = page.locator('[data-mermaid-state] pre').filter({ hasText: snippet });
    await pre.first().scrollIntoViewIfNeeded();
    await page.locator(`[data-mermaid-failure="${reason}"]`).waitFor();
  }
  const syntaxStatus = page.locator('[data-mermaid-failure="syntax"]');
  await syntaxStatus.scrollIntoViewIfNeeded();
  assert.equal(await syntaxStatus.getAttribute('data-mermaid-line'), '4');
  await syntaxStatus.getByText('Syntax error on line 4').waitFor();
  await syntaxStatus.getByText(diagnosticHint, { exact: true }).waitFor();
  const errorSource = page.locator('.message-mermaid-error-source');
  assert.equal(await errorSource.locator('code').textContent(), invalidSource);
  assert.equal(await errorSource.locator('mark[data-line="4"]').textContent(), 'A[Call submit(text)] --> B[Done]');
  assert.equal(await page.locator('.mermaid-error-line').count(), 1, 'only reliably mapped syntax errors are marked');
  await errorSource.getByRole('button', { name: 'Copy source', exact: true }).click();
  assert.equal(await app.evaluate(() => globalThis.mediaCopied), invalidSource);
  await syntaxStatus.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/conversation-media-diagnostics.png' });
  await resizeViewport(650, 760);
  await page.evaluate(() => window.desktop.preferences({ theme: 'dark' }));
  await page.waitForFunction(() => innerWidth === 650 && document.documentElement.dataset.palette === 'dark');
  await syntaxStatus.scrollIntoViewIfNeeded();
  assert.equal(await syntaxStatus.evaluate(element => {
    const text = element.querySelector('[role="status"]'), action = element.querySelector('button');
    return text.getBoundingClientRect().right < action.getBoundingClientRect().left && text.scrollWidth <= text.clientWidth + 1;
  }), true, 'the syntax hint wraps without covering the quote button');
  await page.screenshot({ path: 'test-results/conversation-media-diagnostics-dark-narrow.png' });
  await resizeViewport(820, 760);
  await page.evaluate(() => window.desktop.preferences({ theme: 'light' }));
  await page.waitForFunction(() => innerWidth === 820 && document.documentElement.dataset.palette === 'light');
  console.log('Conversation media: focus loop, bounded cursor zoom and drag, keyboard pan to the last participant, fit and export passed');

  const input = page.locator('.composer > .composer-input');
  const draftText = 'Why are these two diagrams different?';
  const quoteLabel = 'Quote this diagram';
  const owner = { sessionId };
  const readDraft = async () => (await page.evaluate(owner => window.desktop.composerRead(owner), owner)).value;
  const fileName = 'fixture.png';
  const batch = await page.evaluateHandle(({ raster, fileName }) => {
    const image = Uint8Array.from(atob(raster.split(',')[1]), char => char.charCodeAt(0));
    const transfer = new DataTransfer();
    for (let i = 0; i < 10; i++)
      transfer.items.add(new File([image], i ? `fixture-${i + 1}.png` : fileName, { type: 'image/png' }));
    return transfer;
  }, { raster, fileName });
  const transcriptDrop = page.locator('.conversation');
  await transcriptDrop.dispatchEvent('dragenter', { dataTransfer: batch });
  await page.locator('.composer-file-drop').waitFor();
  await transcriptDrop.dispatchEvent('dragover', { dataTransfer: batch });
  await transcriptDrop.dispatchEvent('drop', { dataTransfer: batch });
  await page.locator('.composer-file-drop').waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.querySelectorAll('.composer .attachment-card.image').length === 10);
  await batch.dispose();
  await page.getByRole('button', { name: `Preview ${fileName}` }).waitFor();
  await input.fill(draftText);
  await wideBlock.getByRole('button', { name: 'View source' }).click();
  const inlineQuote = wideBlock.getByRole('button', { name: quoteLabel });
  await inlineQuote.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'View quotes', exact: true }).waitFor();
  assert.ok(await input.evaluate(element => element === document.activeElement));
  await wideBlock.getByRole('button', { name: 'Show diagram' }).click();
  await wideExpand.click();
  const viewerQuote = viewer.getByRole('button', { name: quoteLabel });
  await viewerQuote.click();
  await viewer.waitFor({ state: 'detached' });
  assert.ok(await input.evaluate(element => element === document.activeElement));
  assert.match(await page.getByRole('button', { name: 'View quotes', exact: true }).textContent(), /1 quote$/);

  const badBlock = page.locator('[data-mermaid-source]').filter({ has: page.locator('[data-mermaid-failure="syntax"]') });
  await badBlock.getByRole('button', { name: quoteLabel }).click();
  const readyDraft = await waitForSessionFixtureSnapshot(page, async () => (await readDraft()).quotes.length === 2, 'stored diagram quotes');
  assert.equal(readyDraft.state.sessionId, sessionId);
  const stored = await readDraft();
  assert.equal(stored.text, draftText);
  assert.equal(stored.attachments[0].name, fileName);
  assert.equal(stored.attachments.at(-1).name, 'fixture-10.png');
  assert.equal(stored.attachments.length, 10);
  assert.deepEqual(stored.quotes.map(q => [q.role, q.text, q.diagramIndex, q.diagramFailure, q.diagramSyntax]), [
    ['assistant', wideDiagram, 0, undefined, undefined],
    ['assistant', invalidSource, 1, 'syntax', { line: 4, hint: 'quote-node-label' }],
  ]);
  assert.deepEqual(await app.evaluate(() => globalThis.mediaPrompts), [], 'quoting does not submit anything');
  await page.reload();
  const quoteChip = page.getByRole('button', { name: 'View quotes', exact: true });
  await quoteChip.click();
  const quotePreview = page.getByRole('dialog', { name: 'Quote preview' });
  await quotePreview.getByText('Mermaid: Syntax error on line 4', { exact: true }).waitFor();
  await quotePreview.getByText(diagnosticHint, { exact: true }).waitFor();
  await page.screenshot({ path: 'test-results/conversation-media-diagram-quote.png', animations: 'disabled' });
  await quotePreview.getByRole('button', { name: 'Show source of quote 2' }).click();
  const invalidQuote = badBlock.getByRole('button', { name: quoteLabel });
  await invalidQuote.evaluate(button => new Promise((resolve, reject) => {
    const deadline = performance.now() + 2000;
    const positioned = () => {
      const rect = button.getBoundingClientRect(), viewport = button.closest('.conversation').getBoundingClientRect();
      if (button === document.activeElement && rect.top >= viewport.top && rect.bottom <= viewport.bottom) resolve();
      else if (performance.now() > deadline) reject(new Error('Quote did not reveal and focus its exact diagram'));
      else requestAnimationFrame(positioned);
    };
    positioned();
  }));
  assert.equal(await input.evaluate(element => element.value), draftText);

  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const deadline = Date.now() + 5000;
  while (!(await app.evaluate(() => globalThis.mediaPrompts.length)) && Date.now() < deadline)
    await new Promise(resolve => setTimeout(resolve, 40));
  const prompts = await app.evaluate(() => globalThis.mediaPrompts);
  assert.equal(prompts.length, 1);
  assert.ok(prompts[0].message.includes(`> \`\`\`mermaid\n> ${wideDiagram.split('\n').join('\n> ')}\n> \`\`\``));
  const fenced = ['```mermaid', ...invalidSource.split('\n'), '```'].map(line => `> ${line}`).join('\n');
  assert.ok(prompts[0].message.includes(`${fenced}\nMermaid render failure: syntax\nMermaid source line: 4\nMermaid repair hint: ${diagnosticHint}`));
  assert.ok(prompts[0].message.endsWith(`Current user message:\n${draftText}`));
  assert.equal(prompts[0].images.length, 10, 'only the ten dropped user attachments are sent as images');
  assert.ok(prompts[0].images.every(image => image.mimeType === 'image/png'));
  await emit([{ type: 'message_start', message: { role: 'user', timestamp: Date.now(),
    content: [{ type: 'text', text: prompts[0].message }] } }]);
  const sentQuote = page.locator('.sent-quote').filter({ hasText: diagnosticHint });
  await sentQuote.getByText(diagnosticHint, { exact: true }).waitFor();
  await sentQuote.getByText('Syntax error on line 4').waitFor();
  const corrected = invalidSource.replace('A[Call submit(text)]', 'A["Call submit(text)"]');
  await emit([{ type: 'message_start', message: { role: 'assistant', timestamp: Date.now(),
    content: [{ type: 'text', text: `Corrected diagram\n\n\`\`\`mermaid\n${corrected}\n\`\`\`` }] } }]);
  const revision = page.locator('.response-text').filter({ has: page.getByText('Corrected diagram', { exact: true }) })
    .locator('[data-mermaid-source]');
  await revision.scrollIntoViewIfNeeded();
  await revision.locator('img').evaluate(image => image.decode());
  assert.equal(await revision.getAttribute('data-mermaid-source'), corrected);
  assert.equal(await badBlock.getAttribute('data-mermaid-source'), invalidSource);
  assert.equal(await badBlock.getAttribute('data-mermaid-state'), 'fallback');
  console.log('Conversation media: diagram quotes, focus, deduplication, reload, reveal, and explicit prompt payload passed');

  await resizeViewport(1840, 900);
  await page.waitForFunction(() => innerWidth === 1840 && innerHeight === 900);
  const summaryTool = page.locator('.right-tool-rail [aria-controls="summary-board"]');
  const settleInspector = () => page.locator('.summary-track').evaluate(async track => {
    await Promise.allSettled(track.getAnimations().map(animation => animation.finished));
  });
  if (await summaryTool.getAttribute('aria-pressed') === 'true') await summaryTool.click();
  await settleInspector();
  await wideBlock.evaluate(block => block.scrollIntoView({ block: 'center' }));
  await wideInline.evaluate(image => image.decode());
  const spacious = await wideLayout();
  assert.ok(Math.abs(spacious.leftDelta) <= 1 && Math.abs(spacious.rightDelta) <= 1 && spacious.noOverflow
    && spacious.insideScroll && spacious.beforeRuler && spacious.beforeRail && spacious.shown <= spacious.natural + 1,
    `even at desktop width, a wide diagram aligns with the reading column: ${JSON.stringify(spacious)}`);
  await page.screenshot({ path: 'test-results/conversation-media-figure-wide-desktop.png' });
  await wideBlock.getByRole('button', { name: 'View source' }).click();
  assert.equal(await wideBlock.locator('pre code').textContent(), wideDiagram);
  assert.ok(Math.abs((await wideLayout()).leftDelta) <= 1, 'source view shares the same left edge');
  await wideBlock.getByRole('button', { name: 'Show diagram' }).click();
  assert.ok(Math.abs((await wideLayout()).shown - spacious.shown) <= 1, 'returning to the diagram restores its width');
  const contextTool = page.locator('.right-tool-rail [aria-controls="context-panel"]');
  await contextTool.click();
  const contextPanel = page.locator('.right-inspector-surface.context-region');
  await contextPanel.waitFor();
  await settleInspector();
  const inspectorLeft = await contextPanel.evaluate(panel => panel.getBoundingClientRect().left);
  const diagramRight = await wideBlock.evaluate(block => block.getBoundingClientRect().right);
  const withInspector = await wideLayout();
  assert.ok(Math.abs(withInspector.leftDelta) <= 1 && withInspector.beforeRuler && withInspector.noOverflow
    && diagramRight <= inspectorLeft,
    `a docked inspector stays clear of the aligned diagram: ${JSON.stringify({
      ...withInspector, inspectorLeft, diagramRight,
    })}`);
  await contextTool.click();
  console.log(`Conversation media: the ${Math.round(spacious.shown)}px-wide figure aligned with the prose and stayed clear of the ruler and inspector`);

  const portraitDiagram = `flowchart TD
    Draft[Prepare request] --> Persist[Persist request ID]
    Persist --> Send[Submit to transport]
    Send --> Reply{Acknowledged?}
    Reply -->|Yes| Record[Record reply]
    Reply -->|No| Unknown["delivery-unknown"]
    Unknown --> Query["transport.status(id)"]
    Query --> Found{Found?}
    Found -->|Yes| Record
    Found -->|No| Retry[Retry with original request ID]
    Retry --> Send
    Record --> Publish[Publish result]
    Publish --> Finish[Return to idle]`;
  await resizeViewport(1200, 900);
  await page.waitForFunction(() => innerWidth === 1200 && innerHeight === 900);
  await page.evaluate(() => window.desktop.preferences({ theme: 'light' }));
  await page.waitForFunction(() => document.documentElement.dataset.palette === 'light');
  await emit([{ type: 'message_start', message: { role: 'assistant', timestamp: Date.now(), content: [
    { type: 'text', text: `Request lifecycle\n\n\`\`\`mermaid\n${portraitDiagram}\n\`\`\`` },
  ] } }]);
  const portrait = page.locator('[data-mermaid-layout="portrait"] .message-mermaid-image');
  await page.getByText('Request lifecycle', { exact: true }).scrollIntoViewIfNeeded();
  const flowStyles = (diagram = portrait) => diagram.evaluate(async image => {
    await image.decode();
    const source = decodeURIComponent(image.src.slice(image.src.indexOf(',') + 1));
    const svg = document.importNode(new DOMParser().parseFromString(source, 'image/svg+xml').documentElement, true);
    // Inspect applied styles on this controlled fixture without relying on serialized CSS ordering.
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none';
    document.body.append(host);
    try {
      host.attachShadow({ mode: 'open' }).append(svg);
      const decisions = [...svg.querySelectorAll('.desktop-diagram-decision > rect.label-container')];
      const polygons = [...svg.querySelectorAll('.node > polygon.label-container')];
      const branch = [...svg.querySelectorAll('.edgeLabel')].find(label => label.textContent.trim() === 'Yes');
      const steps = [...svg.querySelectorAll('.node:not(.desktop-diagram-decision) > rect.label-container')];
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d');
      const color = (element, property = 'fill') => {
        if (!element) return null;
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = getComputedStyle(element)[property];
        ctx.fillRect(0, 0, 1, 1);
        return '#' + [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)]
          .map(channel => channel.toString(16).padStart(2, '0')).join('');
      };
      const root = document.documentElement;
      const branchBackground = branch?.querySelector('rect.background');
      const shapeStyle = shape => {
        const { filter, strokeWidth } = getComputedStyle(shape);
        return { fill: color(shape), stroke: color(shape, 'stroke'), filter, strokeWidth };
      };
      return { accent: root.style.getPropertyValue(`--theme-${root.dataset.theme}-primary`).trim(),
        background: color(svg.querySelector(':scope > rect')),
        decisions: decisions.map(shape => {
          const { width, height } = shape.getBBox();
          const { rx, strokeDasharray } = getComputedStyle(shape);
          return { ...shapeStyle(shape), text: color(shape.parentElement.querySelector('text')),
            width, height, radius: rx, strokeDasharray };
        }),
        polygons: polygons.map(shape => ({
          ...shapeStyle(shape), text: color(shape.parentElement.querySelector('text')),
        })),
        steps: steps.map(shape => ({ ...shapeStyle(shape), radius: getComputedStyle(shape).rx })),
        nodeWeight: steps[0] && getComputedStyle(steps[0].parentElement.querySelector('text')).fontWeight,
        branchWeight: branch && getComputedStyle(branch.querySelector('text')).fontWeight,
        branchFill: color(branchBackground), branchText: color(branch?.querySelector('text')),
        branchOpacity: branchBackground && getComputedStyle(branchBackground).opacity,
        branchRadius: branchBackground?.getAttribute('rx') };
    } finally { host.remove(); }
  });
  const luminance = hex => [1, 3, 5].reduce((value, index, channel) => {
    const level = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
    return value + (level <= .04045 ? level / 12.92 : ((level + .055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][channel];
  }, 0);
  const contrast = (text, fill) => {
    const values = [luminance(text), luminance(fill)];
    return (Math.max(...values) + .05) / (Math.min(...values) + .05);
  };
  const assertAccent = (styles, dark) => {
    assert.equal(styles.background, null, 'an inline flowchart has no separate backdrop');
    assert.match(styles.accent, /^#[0-9a-f]{6}$/u);
    assert.equal(styles.decisions.length, 2);
    assert.equal(styles.polygons.length, 0);
    for (const decision of styles.decisions) {
      assert.equal(decision.stroke, styles.accent);
      assert.equal(decision.strokeWidth, '1px');
      assert.equal(decision.strokeDasharray, '3px, 3px');
      assert.equal(decision.radius, '8px');
      assert.equal(decision.filter, 'none');
      assert.ok(decision.width >= 64 && decision.width > decision.height, `horizontal decision: ${JSON.stringify(decision)}`);
      assert.ok(decision.fill !== styles.steps[0].fill && decision.fill !== styles.background && decision.fill !== decision.stroke);
      assert.ok(contrast(decision.text, decision.fill) >= 4.5, `decision label contrast: ${JSON.stringify(decision)}`);
      assert.ok(contrast(decision.stroke, decision.fill) >= 3, `decision outline contrast: ${JSON.stringify(decision)}`);
    }
    assert.ok(styles.steps.length > 0);
    for (const step of styles.steps) {
      assert.equal(step.radius, '8px');
      assert.equal(step.stroke, dark ? '#777777' : '#bdbdbd');
      assert.equal(step.filter, 'none');
    }
    assert.equal(styles.nodeWeight, '500');
    assert.equal(styles.branchWeight, '600');
    assert.equal(styles.branchFill, dark ? '#363636' : '#eeeeee');
    assert.equal(styles.branchOpacity, '1');
    assert.equal(styles.branchRadius, '6');
    assert.ok(contrast(styles.branchText, styles.branchFill) >= 4.5, 'branch label contrast');
  };
  const lightFlow = await flowStyles();
  assertAccent(lightFlow, false);
  const assertDecisionConnections = (locator, ids) => locator.evaluate(async (image, ids) => {
    await image.decode();
    const xml = decodeURIComponent(image.src.slice(image.src.indexOf(',') + 1));
    const svg = document.importNode(new DOMParser().parseFromString(xml, 'image/svg+xml').documentElement, true);
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none';
    document.body.append(host);
    try {
      host.attachShadow({ mode: 'open' }).append(svg);
      const rect = svg.querySelector(`.desktop-diagram-decision[id*="flowchart-${ids.decision}-"] > rect`);
      const incoming = svg.querySelector(`path[id*="L_${ids.from}_${ids.decision}_"]`);
      const outgoing = svg.querySelector(`path[id*="L_${ids.decision}_${ids.to}_"]`);
      if (!rect || !incoming || !outgoing) throw new Error('Missing decision or connecting edge');
      const box = rect.getBBox();
      const point = (x, y) => new DOMPoint(x, y).matrixTransform(rect.getCTM());
      const start = point(box.x, box.y), end = point(box.x + box.width, box.y + box.height);
      const entry = incoming.getPointAtLength(incoming.getTotalLength()).matrixTransform(incoming.getCTM());
      const exit = outgoing.getPointAtLength(0).matrixTransform(outgoing.getCTM());
      return { entryGap: start[ids.axis] - entry[ids.axis], exitGap: exit[ids.axis] - end[ids.axis] };
    } finally { host.remove(); }
  }, ids).then(gaps => {
    // The incoming path stops just short of the outline to leave room for its arrowhead.
    assert.ok(gaps.entryGap >= -1 && gaps.entryGap <= 10 && Math.abs(gaps.exitGap) <= 1,
      `edges attach to the new decision bounds: ${JSON.stringify(gaps)}`);
  });
  await assertDecisionConnections(portrait, { decision: 'Reply', from: 'Send', to: 'Unknown', axis: 'y' });
  const portraitSize = (locator = portrait) => locator.evaluate(async image => {
    await image.decode();
    const rect = image.getBoundingClientRect();
    const figure = image.closest('.message-mermaid');
    const frame = figure.getBoundingClientRect();
    const toolbar = figure.querySelector('.message-mermaid-header');
    const header = toolbar.getBoundingClientRect();
    const label = toolbar.firstElementChild;
    const labelText = document.createRange();
    labelText.selectNodeContents(label);
    const buttons = [...toolbar.querySelectorAll('button')];
    const controlsWidth = labelText.getBoundingClientRect().width + parseFloat(getComputedStyle(label).marginInlineEnd)
      + buttons.reduce((width, button) => width + button.getBoundingClientRect().width, 0)
      + buttons.length * parseFloat(getComputedStyle(toolbar).columnGap);
    const column = figure.closest('.response-text').getBoundingClientRect();
    const css = getComputedStyle(figure);
    const midpoint = box => box.left + box.width / 2;
    return { height: rect.height, width: rect.width, naturalHeight: image.naturalHeight,
      scale: rect.height / image.naturalHeight, frameWidth: frame.width, controlsWidth, columnWidth: column.width,
      withinColumn: frame.left >= column.left && frame.right <= column.right,
      imageCenterDelta: midpoint(rect) - midpoint(column),
      headerCenterDelta: midpoint(header) - midpoint(rect),
      compactFrame: Math.abs(header.width - frame.width) <= 1 && frame.width <= Math.max(rect.width, controlsWidth) + 1
        && css.borderTopWidth === '0px' && css.backgroundColor === 'rgba(0, 0, 0, 0)',
      proportional: Math.abs(rect.width - rect.height * image.naturalWidth / image.naturalHeight) <= 1 };
  });
  const isCenteredPortrait = size => size.withinColumn && size.proportional && size.scale <= 1 && size.compactFrame
    && Math.abs(size.imageCenterDelta) <= 1 && Math.abs(size.headerCenterDelta) <= 1;
  const tallDesktop = await portraitSize();
  assert.ok(tallDesktop.height > 800 && tallDesktop.height <= 1261 && isCenteredPortrait(tallDesktop),
    `a tall figure and its compact toolbar are centered in the prose column: ${JSON.stringify(tallDesktop)}`);
  const portraitBlock = portrait.locator('..');
  await portraitBlock.getByRole('button', { name: 'View source' }).click();
  const portraitSource = page.locator('[data-mermaid-layout="portrait"][data-mermaid-source-view] pre');
  assert.equal(await portraitSource.locator('code').textContent(), portraitDiagram);
  assert.ok(await portraitSource.evaluate(pre => {
    const source = pre.getBoundingClientRect();
    const column = pre.closest('.response-text').getBoundingClientRect();
    return Math.abs(source.left - column.left) <= 1 && Math.abs(source.right - column.right) <= 1;
  }), 'portrait source keeps the full-width code block alignment');
  await page.locator('[data-mermaid-layout="portrait"]').getByRole('button', { name: 'Show diagram' }).click();
  assert.ok(isCenteredPortrait(await portraitSize()), 'returning from source restores the centered portrait');
  const labelLines = await portrait.evaluate(image => {
    const xml = decodeURIComponent(image.src.slice(image.src.indexOf(',') + 1));
    const svg = new DOMParser().parseFromString(xml, 'image/svg+xml');
    return [...svg.querySelectorAll('tspan.text-outer-tspan')].map(line => line.textContent.trim());
  });
  for (const label of ['delivery-unknown', 'transport.status(id)'])
    assert.ok(labelLines.includes(label), `the flowchart keeps ${label} on one line: ${labelLines.join(' | ')}`);
  await portrait.evaluate(image => image.closest('.message-mermaid').scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: 'test-results/conversation-media-portrait-centered-light.png' });
  const changeDiagramTheme = async preferences => {
    const before = await portrait.getAttribute('src');
    await page.evaluate(next => window.desktop.preferences(next), preferences);
    await page.waitForFunction(({ before, theme }) => (!theme || document.documentElement.dataset.palette === theme)
      && document.querySelector('[data-mermaid-layout="portrait"] img')?.getAttribute('src') !== before,
    { before, theme: preferences.theme });
    return flowStyles();
  };
  const darkFlow = await changeDiagramTheme({ theme: 'dark' });
  assertAccent(darkFlow, true);
  assert.notEqual(darkFlow.accent, lightFlow.accent);
  await page.screenshot({ path: 'test-results/conversation-media-portrait-centered-dark.png' });
  await portraitBlock.getByRole('button', { name: 'Expand diagram' }).click();
  await viewer.getByRole('button', { name: 'Export SVG' }).click();
  await saveStatus.waitFor();
  assert.equal(await saveStatus.textContent(), 'SVG exported', await app.evaluate(() => globalThis.diagramSaveError));
  const exportedPortrait = await readFile(portraitPath, 'utf8');
  const exportedPortraitStyles = await page.evaluate(xml => {
    const svg = document.importNode(new DOMParser().parseFromString(xml, 'image/svg+xml').documentElement, true);
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none';
    document.body.append(host);
    try {
      host.attachShadow({ mode: 'open' }).append(svg);
      const decisions = [...svg.querySelectorAll('.desktop-diagram-decision > rect.label-container')];
      return {
        backing: svg.querySelector(':scope > rect')?.getAttribute('style'),
        stepRadius: svg.querySelector('rect.diagram-step')?.getAttribute('rx'),
        decisionOutlines: decisions.map(rect => getComputedStyle(rect).strokeDasharray),
        edgeRadius: svg.querySelector('.edgeLabel rect.background')?.getAttribute('rx'),
      };
    } finally { host.remove(); }
  }, exportedPortrait);
  assert.deepEqual(exportedPortraitStyles,
    { backing: 'fill: #202020; stroke: none;', stepRadius: '8', decisionOutlines: ['3px, 3px', '3px, 3px'], edgeRadius: '6' },
    'an exported SVG keeps its dark backdrop and rounded shapes');
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'detached' });
  const customFlow = await changeDiagramTheme({ accentColor: '#f5b354' });
  assertAccent(customFlow, true);
  assert.equal(customFlow.accent, '#f5b354');
  assert.notDeepEqual(customFlow.decisions, darkFlow.decisions, 'a same-theme accent change refreshes the cached graphic');
  const jadeFlow = await changeDiagramTheme({ theme: 'jade', accentColor: null });
  assertAccent(jadeFlow, true);
  assert.notEqual(jadeFlow.accent, darkFlow.accent, 'a different dark theme keeps dark neutrals and gets its own accent');
  await page.screenshot({ path: 'test-results/conversation-media-portrait-centered-jade.png' });
  await resizeViewport(650, 760);
  await page.waitForFunction(() => innerWidth === 650 && innerHeight === 760);
  await portraitBlock.evaluate(block => block.scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: 'test-results/conversation-media-portrait-centered-narrow.png' });
  const tallNarrow = await portraitSize();
  assert.ok(tallNarrow.height <= tallDesktop.height && tallNarrow.height <= 1065 && isCenteredPortrait(tallNarrow),
    `a tall diagram shrinks and stays centered in a shorter or narrower window: ${JSON.stringify(tallNarrow)}`);
  await portraitBlock.getByRole('button', { name: 'Expand diagram' }).click();
  await settleDiagramViewer();
  const tallFit = await dimensions();
  assert.ok(tallFit.sourceHeight > tallFit.stageHeight && near(tallFit.shownHeight, tallFit.stageHeight), 'the tall diagram opens fitted');
  await actualSize.focus();
  await page.keyboard.press('Enter');
  const tallActual = await dimensions();
  assert.ok(tallActual.source < tallActual.stage && near(tallActual.shownHeight, tallActual.sourceHeight)
    && near(tallActual.y, tallActual.stageY) && near(tallActual.x - tallActual.stageX, (tallActual.stage - tallActual.shown) / 2),
    `actual size shows the first node and stays horizontally centered: ${JSON.stringify(tallActual)}`);
  await page.screenshot({ path: 'test-results/conversation-media-diagram-actual-tall.png' });
  await focusDiagramViewport();
  await page.keyboard.press('ArrowDown');
  assert.ok((await dimensions()).y < tallActual.y, 'ArrowDown reveals content below the current view');
  await panToEdge('ArrowDown', bottomEdge);
  await page.screenshot({ path: 'test-results/conversation-media-diagram-keyboard-tall.png' });
  const tallEnd = await dimensions();
  await page.keyboard.press('ArrowUp');
  assert.ok((await dimensions()).y > tallEnd.y, 'ArrowUp moves back toward the first node');
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'detached' });
  assert.ok(await isFocused(portraitBlock.getByRole('button', { name: 'Expand diagram' })),
    'Escape from the diagram returns focus to the opener');
  console.log('Conversation media: compact diagrams center; keyboard panning reaches the last node and Escape returns focus');
  await emit([{ type: 'message_start', message: { role: 'assistant', timestamp: Date.now(), content: [
    { type: 'text', text: 'Explicit flowchart styles\n\n```mermaid\nflowchart LR\nA{Found?} --> B[Done] --> C(Already rounded)\n'
      + 'classDef explicit fill:#25486b,color:#fff,stroke-width:3px\nclass A explicit\nstyle A stroke:#597fa0\n'
      + 'style B fill:#405229,stroke:#e6b95b,rx:0px,ry:0px\n'
      + 'C --> D@{ shape: diam, label: "Explicit diamond" } --> E{OK?} --> F[Finish]\n```' },
  ] } }]);
  const explicit = page.locator('[data-mermaid-source*="Already rounded"]:not([data-mermaid-state="loading"])');
  await page.getByText('Explicit flowchart styles', { exact: true }).scrollIntoViewIfNeeded();
  assert.equal(await explicit.getAttribute('data-mermaid-state'), 'ready', await explicit.innerText());
  const explicitImage = explicit.locator('.message-mermaid-image');
  const explicitFlow = await flowStyles(explicitImage);
  assert.equal(explicitFlow.polygons.length, 2, 'styled and explicitly shaped diamonds keep their geometry');
  assert.deepEqual(explicitFlow.polygons[0],
    { fill: '#25486b', stroke: '#597fa0', text: '#ffffff', filter: 'none', strokeWidth: '3px' });
  assert.equal(explicitFlow.decisions.length, 1, 'only the default decision is restyled');
  await assertDecisionConnections(explicitImage, { decision: 'E', from: 'D', to: 'F', axis: 'x' });
  assert.deepEqual(explicitFlow.steps[0],
    { fill: '#405229', stroke: '#e6b95b', radius: '0px', filter: 'none', strokeWidth: '1px' });
  assert.equal(explicitFlow.steps[1]?.radius, '5px', 'an existing rounded step keeps its original radius');
  console.log('Conversation media: flat rounded flowcharts follow theme accents without overriding authored shape or paint');
  console.log(`Conversation media: centered portrait and toolbar at ${tallDesktop.height}px / ${tallNarrow.height}px tall, source alignment, wide inline fit and exact error-line highlight passed`);

  const svgSource = '<svg viewBox="0 0 240 120"><style>.sky { fill: #398291 }</style>'
    + '<circle class="sky" cx="120" cy="60" r="40"/></svg>';
  const unsafeSvg = '<svg><image href="https://media-fixture.test/external.svg"/></svg>';
  await emit([{ type: 'message_start', message: { role: 'assistant', timestamp: Date.now(), content: [
    { type: 'text', text: `\`\`\`svg\n${svgSource}\n\`\`\`\n\n\`\`\`svg\n${unsafeSvg}\n\`\`\`` },
  ] } }]);
  const svgBlock = page.locator('[data-svg-source]').first();
  await svgBlock.scrollIntoViewIfNeeded();
  const svgImage = svgBlock.getByRole('button', { name: 'Preview SVG diagram' });
  assert.deepEqual(await svgImage.evaluate(async image => {
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }), [240, 120]);
  await svgBlock.getByRole('button', { name: 'View source' }).click();
  assert.equal(await svgBlock.locator('pre code').textContent(), svgSource);
  await svgBlock.getByRole('button', { name: 'Show diagram' }).click();
  await svgImage.click();
  const svgViewer = page.getByRole('dialog', { name: 'Preview SVG diagram' });
  await settleDiagramViewer(svgViewer);
  await svgViewer.getByRole('button', { name: 'Copy PNG' }).click();
  await svgViewer.getByText('PNG copied', { exact: true }).waitFor();
  assert.equal(await app.evaluate(() => globalThis.diagramPng.width), 480);
  await svgViewer.getByRole('button', { name: 'Export SVG' }).click();
  await svgViewer.getByText('SVG exported', { exact: true }).waitFor();
  assert.match(await readFile(svgPath, 'utf8'), /<circle class="sky"/u);
  await svgViewer.getByRole('button', { name: quoteLabel }).click();
  await svgViewer.waitFor({ state: 'detached' });
  await waitForSessionFixtureSnapshot(page, async () => (await readDraft()).quotes.some(
    quote => quote.markdown === `\`\`\`svg\n${svgSource}\n\`\`\`` && quote.diagramIndex === 0), 'original SVG quote');
  await quoteChip.click();
  await quotePreview.getByText('SVG', { exact: true }).waitFor();
  await quotePreview.getByRole('button', { name: 'Remove quote 1' }).click();
  const rejected = page.locator('[data-svg-source]').last();
  await rejected.scrollIntoViewIfNeeded();
  await rejected.locator('.message-mermaid-diagnostic').waitFor();
  assert.equal(await rejected.locator('img').count(), 0);
  assert.equal((await rejected.locator('code').textContent()).trim(), unsafeSvg);
  assert.deepEqual(remote, []);
  console.log('Conversation media: passive SVG preview, source, PNG, SVG export, quote and external resource rejection passed');

  const [usageMarkdown, workspaceShot] = await Promise.all([
    readFile(new URL('../tests/fixtures/conversation-media-zh.md', import.meta.url), 'utf8'),
    readFile(new URL('../../assets/readme/home-workspace-v1.0.0.png', import.meta.url)),
  ]);
  const workspaceShotName = '\u684c\u9762 \u6837\u5f20.png';
  const workspaceShotAlt = '\u5de5\u4f5c\u533a\u622a\u56fe';
  await writeFile(join(workspace, workspaceShotName), workspaceShot);
  await resizeViewport(1200, 900);
  await page.waitForFunction(() => innerWidth === 1200 && innerHeight === 900);
  await page.evaluate(() => window.desktop.preferences({ language: 'zh', theme: 'light' }));
  await page.waitForFunction(() => document.documentElement.lang === 'zh-CN' && document.documentElement.dataset.palette === 'light');
  await emit([{ type: 'message_start', message: { role: 'assistant', timestamp: Date.now(), content: [
    { type: 'text', text: usageMarkdown },
  ] } }]);
  const usageFlowHeading = page.getByRole('heading', {
    name: '\u4e2d\u65ad\u540e\u5982\u4f55\u6062\u590d\u8349\u7a3f', exact: true,
  });
  const usageFlowImage = page.locator('[data-mermaid-source*="receipt-recovery"] .message-mermaid-image');
  const captureInlineFlow = async name => {
    await usageFlowHeading.evaluate(heading => heading.scrollIntoView({ block: 'start', behavior: 'instant' }));
    const size = await portraitSize(usageFlowImage);
    await page.screenshot({ path: `test-results/conversation-media-usage-zh-inline-${name}.png`, animations: 'disabled' });
    return size;
  };
  const usageInlineDesktop = await captureInlineFlow('desktop');
  assert.ok(isCenteredPortrait(usageInlineDesktop) && usageInlineDesktop.scale >= .7 && usageInlineDesktop.height <= 1261,
    `the Chinese flow is readable inline and stays centered: ${JSON.stringify(usageInlineDesktop)}`);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await resizeViewport(650, 760);
  await page.waitForFunction(() => innerWidth === 650 && innerHeight === 760
    && document.querySelector('.app.sidebar-compact.sidebar-hidden .sidebar')?.getBoundingClientRect().right <= 1);
  const usageInlineNarrow = await captureInlineFlow('narrow');
  assert.ok(isCenteredPortrait(usageInlineNarrow) && usageInlineNarrow.scale >= .6 && usageInlineNarrow.height <= 1065,
    `the Chinese flow stays readable without overflowing the narrow prose column: ${JSON.stringify(usageInlineNarrow)}`);
  assert.ok(await usageFlowImage.evaluate(image => {
    const transcript = image.closest('.conversation');
    const before = transcript.scrollTop;
    const middle = transcript.getBoundingClientRect().top + transcript.clientHeight / 2;
    transcript.scrollBy({ top: image.getBoundingClientRect().bottom - middle, behavior: 'instant' });
    return transcript.scrollTop > before && Math.abs(image.getBoundingClientRect().bottom - middle) <= 1;
  }), 'the end of the tall flow is reachable with ordinary transcript scrolling');
  console.log(`Conversation media: Chinese inline flow at ${Math.round(usageInlineDesktop.height)}px / ${Math.round(usageInlineNarrow.height)}px (source ${usageInlineDesktop.naturalHeight}px)`);
  await page.emulateMedia({ reducedMotion: null });
  const lightUsageSource = await usageFlowImage.getAttribute('src');
  await page.evaluate(() => window.desktop.preferences({ theme: 'dark' }));
  await page.waitForFunction(src => document.documentElement.dataset.palette === 'dark'
    && document.querySelector('[data-mermaid-source*="receipt-recovery"] img')?.getAttribute('src') !== src, lightUsageSource);
  const zhViewer = page.getByRole('dialog', { name: '\u9884\u89c8 Mermaid \u56fe\u8868', exact: true });
  const zhViewport = zhViewer.locator('.attachment-preview-image');
  const zhActual = zhViewer.getByRole('button', { name: '\u5b9e\u9645\u5927\u5c0f\uff08100%\uff09', exact: true });
  const showUsageDiagram = async (sourceMarker, expectedLabels, layout) => {
    const block = page.locator(`[data-mermaid-source*="${sourceMarker}"]`);
    await block.scrollIntoViewIfNeeded();
    const image = block.locator('.message-mermaid-image');
    const src = await image.evaluate(async node => { await node.decode(); return node.src; });
    assert.equal(await block.getAttribute('data-mermaid-layout'), layout);
    const renderedLabels = await svgLabels(decodeURIComponent(src.slice(src.indexOf(',') + 1)));
    for (const text of expectedLabels) assert.ok(renderedLabels.includes(text), `diagram keeps its label: ${text}`);
    await image.click();
    await settleDiagramViewer(zhViewer);
    await zhActual.click();
    return dimensions(zhViewport);
  };
  const usageTall = await showUsageDiagram('receipt-recovery', [
    '\u8bfb\u53d6\u5f53\u524d\u4f1a\u8bdd\u7684\u8349\u7a3f\u548c\u7248\u672c',
    '\u7b49\u5f85\u7528\u6237\u68c0\u67e5\u5e76\u51b3\u5b9a\u662f\u5426\u91cd\u65b0\u53d1\u9001',
  ], 'portrait');
  assert.ok(usageTall.sourceHeight > usageTall.stageHeight && near(usageTall.y, usageTall.stageY));
  await page.screenshot({ path: 'test-results/conversation-media-usage-zh-flow.png' });
  await page.keyboard.press('Escape');
  await zhViewer.waitFor({ state: 'detached' });
  const usageWide = await showUsageDiagram('JSONL', ['Electron\u4e3b\u8fdb\u7a0b', 'StepCode', '\u5bf9\u8bdd\u6b63\u6587'], 'landscape');
  assert.ok(usageWide.source > usageWide.stage && near(usageWide.x, usageWide.stageX));
  await page.screenshot({ path: 'test-results/conversation-media-usage-zh-sequence.png' });
  await page.keyboard.press('Escape');
  await zhViewer.waitFor({ state: 'detached' });
  await page.getByRole('heading', { name: '\u5bf9\u7167\u622a\u56fe', exact: true }).scrollIntoViewIfNeeded();
  const usageImage = page.getByRole('button', { name: `\u9884\u89c8 ${workspaceShotAlt}`, exact: true });
  assert.equal(await usageImage.evaluate(async image => { await image.decode(); return image.src; }),
    `data:image/png;base64,${workspaceShot.toString('base64')}`, 'the actual workspace screenshot loads from its Chinese filename');
  await usageImage.click();
  const usageImageViewer = page.getByRole('dialog', { name: `\u9884\u89c8 ${workspaceShotAlt}`, exact: true });
  await settleDiagramViewer(usageImageViewer);
  assert.equal((await dimensions(usageImageViewer.locator('.attachment-preview-image'))).source, 1320);
  await page.screenshot({ path: 'test-results/conversation-media-usage-zh-screenshot.png' });
  await page.keyboard.press('Escape');
  await usageImageViewer.waitFor({ state: 'detached' });
  assert.ok(await isFocused(usageImage));
  console.log('Conversation media: Chinese workflow and sequence labels, actual-size reading starts, and a native screenshot from a Chinese workspace path passed');
  assert.deepEqual(errors, []);

  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('desktop'); ipcMain.handle('desktop', globalThis.mediaHandler);
  });
  await page.evaluate(() => window.desktop.beginSession());
  assert.equal(await page.evaluate(({ runtimeId, sessionId, picturePath }) => window.desktop.conversationImage(runtimeId, sessionId, picturePath),
    { runtimeId, sessionId, picturePath }), null);
  console.log('Conversation media: user sequence diagram, inline raster, remote fallback, theme, narrow layout, reload, scrolling and stale selection passed');
} finally {
  await closeDesktopFixtureAndWait(app);
}
