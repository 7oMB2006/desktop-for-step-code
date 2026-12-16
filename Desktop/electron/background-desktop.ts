import { app, BrowserWindow, dialog, Menu, shell } from 'electron';

/** Block native escapes from hidden fixtures. A fixture can explicitly stub a
 * dialog or shell action, but should never fall through to the real OS call. */
export function installBackgroundDesktopGuards() {
  const refuse = (operation: string) => () => {
    throw new Error(`${operation} is unavailable in background desktop acceptance; use a fixture or explicitly approved isolated/foreground acceptance`);
  };
  for (const name of ['showOpenDialog', 'showOpenDialogSync', 'showSaveDialog', 'showSaveDialogSync',
    'showMessageBox', 'showMessageBoxSync', 'showErrorBox', 'showCertificateTrustDialog'] as const)
    dialog[name] = refuse(`dialog.${name}`);
  for (const name of ['openExternal', 'openPath', 'showItemInFolder'] as const)
    shell[name] = refuse(`shell.${name}`);
  Menu.prototype.popup = refuse('Menu.popup');
  app.focus = refuse('app.focus');
  app.on('browser-window-created', (_event, window: BrowserWindow) => {
    for (const name of ['show', 'showInactive', 'focus', 'moveTop', 'restore', 'maximize', 'minimize', 'setFullScreen'] as const)
      window[name] = refuse(`BrowserWindow.${name}`);
  });
}
