import { randomUUID } from 'node:crypto';
import { session, WebContentsView, type BrowserWindow } from 'electron';
import { browserBounds } from './browser-policy';
import { PublicBrowserProxy } from './public-browser-proxy';
import { publicBrowserSite } from './public-browser-policy';

export class SitePreview {
  private selected?: { key: string; bounds?: Electron.Rectangle | null; view?: WebContentsView; origin?: string };
  private readonly proxy = new PublicBrowserProxy();
  private readonly profile = session.fromPartition(`dfsc-site-preview-${randomUUID()}`, { cache: false });
  private network?: Promise<void>;
  private disposed = false;

  constructor(private window: BrowserWindow) {
    const profile = this.profile;
    profile.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    profile.setPermissionCheckHandler(() => false);
    profile.setDevicePermissionHandler(() => false);
    profile.on('will-download', event => event.preventDefault());
    profile.webRequest.onBeforeRequest((details, callback) => {
      const active = this.selected;
      const document = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
      const scoped = Boolean(active?.view && active.view.webContents.id === details.webContentsId && active.origin);
      const allowed = scoped && ['GET', 'HEAD'].includes(details.method) && details.resourceType !== 'webSocket'
        && (publicBrowserSite(details.url) ? !document || new URL(details.url).origin === active!.origin
          : !document && (details.url.startsWith('data:') || details.url.startsWith(`blob:${active!.origin}/`)));
      callback({ cancel: !allowed });
    });
    profile.webRequest.onBeforeSendHeaders((details, callback) => {
      const requestHeaders = details.requestHeaders;
      for (const key of Object.keys(requestHeaders))
        if (/^(cookie|authorization|referer)$/i.test(key)) delete requestHeaders[key];
      callback({ requestHeaders });
    });
    profile.webRequest.onHeadersReceived((details, callback) => {
      const responseHeaders = details.responseHeaders;
      if (responseHeaders) {
        for (const key of Object.keys(responseHeaders)) if (/^set-cookie2?$/i.test(key)) delete responseHeaders[key];
        // Keep signed links out of Referer even for requests Chromium initiates itself.
        responseHeaders['Referrer-Policy'] = ['no-referrer'];
      }
      callback({ responseHeaders });
    });
    window.on('resize', () => this.sync());
    window.on('hide', () => this.sync());
    window.on('show', () => this.sync());
    window.on('closed', () => this.dispose());
    window.webContents.on('did-start-navigation', details => { if (details.isMainFrame) this.close(); });
    window.webContents.on('render-process-gone', () => this.close());
  }

  select(key: string) {
    this.close();
    this.selected = { key };
  }

  async load(key: string, url: string) {
    const target = this.selected;
    if (this.disposed || target?.key !== key || !publicBrowserSite(url)) return false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      this.network ??= this.proxy.start().then(proxyRules =>
        this.profile.setProxy({ mode: 'fixed_servers', proxyRules, proxyBypassRules: '<-loopback>' }));
      await this.network;
      if (this.selected !== target || this.window.isDestroyed()) return false;
      await this.profile.clearStorageData();
      if (this.selected !== target || this.window.isDestroyed()) return false;
      target.origin = new URL(url).origin;
      const view = target.view = new WebContentsView({ webPreferences: { session: this.profile, sandbox: true,
        nodeIntegration: false, contextIsolation: true, devTools: false, webSecurity: true, webviewTag: false } });
      view.setVisible(false);
      this.window.contentView.addChildView(view);
      const contents = view.webContents;
      contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      contents.on('login', event => event.preventDefault());
      const guard = (event: Electron.Event, destination: string) => {
        if (!publicBrowserSite(destination) || new URL(destination).origin !== target.origin) event.preventDefault();
      };
      contents.on('will-navigate', guard);
      contents.on('will-redirect', guard);
      contents.on('will-frame-navigate', event => guard(event, event.url));
      contents.on('will-attach-webview', event => event.preventDefault());
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && input.key === 'Escape' && !this.window.isDestroyed()) {
          event.preventDefault();
          this.window.webContents.focus();
        }
      });
      await Promise.race([contents.loadURL(url), new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Preview timeout')), 18_000);
      })]);
      if (this.selected !== target) return false;
      this.sync();
      return true;
    } catch {
      if (this.selected === target) this.close(key);
      return false;
    } finally { clearTimeout(timeout); }
  }

  layout(key: string, input: unknown) {
    if (this.selected?.key !== key || this.window.isDestroyed()) return;
    const [width, height] = this.window.getContentSize();
    this.selected.bounds = browserBounds(input, width, height);
    this.sync();
  }

  close(key?: string) {
    const current = this.selected;
    if (!current || key !== undefined && current.key !== key) return;
    this.selected = undefined;
    if (current.view) {
      current.view.setVisible(false);
      if (!this.window.isDestroyed()) this.window.contentView.removeChildView(current.view);
      if (!current.view.webContents.isDestroyed()) current.view.webContents.close();
    }
  }

  private sync() {
    const { bounds, view } = this.selected ?? {};
    if (!view || this.window.isDestroyed()) return;
    const visible = this.window.isVisible() && !!bounds;
    if (visible && bounds) view.setBounds(bounds);
    view.setVisible(visible);
  }

  private dispose() {
    this.disposed = true;
    this.close();
    this.proxy.close();
  }
}
