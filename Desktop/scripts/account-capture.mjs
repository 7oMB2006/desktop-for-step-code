import { writeFile } from 'node:fs/promises';

export async function captureAccount(app, page, path) {
  if (['foreground', 'isolated-ci'].includes(process.env.DESKTOP_ACCEPTANCE_MODE))
    return page.screenshot({ path });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const window = await app.browserWindow(page);
  try {
    const png = await window.evaluate(async win => {
      if (win.isVisible() || win.isFocused()) throw new Error('Expected hidden account fixture');
      let timer;
      const throttled = win.webContents.getBackgroundThrottling();
      try {
        win.webContents.setBackgroundThrottling(false);
        win.webContents.invalidate();
        const image = await Promise.race([
          win.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))')
            .then(() => win.webContents.capturePage(undefined, { stayHidden: true })),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Account capture timed out')), 10000); }),
        ]);
        if (image.isEmpty() || win.isVisible() || win.isFocused()) throw new Error('Invalid hidden account capture');
        return image.toPNG().toString('base64');
      } finally {
        clearTimeout(timer);
        win.webContents.setBackgroundThrottling(throttled);
      }
    });
    await writeFile(path, Buffer.from(png, 'base64'));
  } finally { await window.dispose(); }
}
