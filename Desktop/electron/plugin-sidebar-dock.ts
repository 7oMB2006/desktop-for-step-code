import type { BrowserWindow, WebContents, WebContentsView } from 'electron';
import { randomUUID } from 'node:crypto';
import type { BrowserBounds, PluginSidebarSnapshot } from '../src/contracts';
import { browserBounds } from './browser-policy';
import type { FrontendSidebar } from './plugin-frontends';
import type { FrontendAttachment } from './plugin-frontend-ipc';

type DockTab = PluginSidebarSnapshot['tabs'][number] & {
  owner: string;
  view: WebContentsView;
  ready: boolean;
  presentation?: object;
  managedTarget?: { fingerprint: string; port: number };
};

export class PluginSidebarDock {
  private readonly tabs = new Map<string, DockTab>();
  private readonly selected = new Map<string, string>();
  private owner: string;
  private context = 0;
  private revision = 0;
  private latestRequest = 0;
  private bounds: BrowserBounds | null = null;
  private disposed = false;

  constructor(private window: BrowserWindow, private currentOwner: () => string,
    private emit: (snapshot: PluginSidebarSnapshot) => void, private renderHidden = false) {
    this.owner = currentOwner();
    window.webContents.on('did-start-loading', () => this.hide());
    window.webContents.on('render-process-gone', () => this.hide());
    window.on('resize', () => this.render());
    window.on('hide', () => this.render());
    window.on('show', () => this.render());
    window.on('minimize', () => this.render());
    window.on('restore', () => this.render());
    window.on('closed', () => this.dispose());
  }

  sync() {
    const next = this.currentOwner();
    if (next === this.owner || this.disposed) return;
    this.owner = next;
    this.context++;
    this.hide();
    this.changed();
  }

  assertContext(expected: number) {
    this.sync();
    if (this.disposed || !this.owner || expected !== this.context)
      throw new Error('capability:frontend-context');
  }

  hasTabs(owner: string) { return [...this.tabs.values()].some(tab => tab.owner === owner); }

  promoteDraft(previous: string, next: string) {
    if (!next || previous === next || !this.hasTabs(previous)) return;
    const selected = this.selected.get(previous);
    for (const tab of this.tabs.values()) if (tab.owner === previous) tab.owner = next;
    if (selected && !this.selected.has(next)) this.selected.set(next, selected);
    this.selected.delete(previous);
    this.render();
    this.changed();
  }

  discard(owner: string) {
    this.destroy([...this.tabs.values()].filter(tab => tab.owner === owner));
  }

  snapshot(): PluginSidebarSnapshot {
    return {
      revision: this.revision, owner: this.owner || undefined, context: this.context,
      activeId: this.selected.get(this.owner),
      tabs: [...this.tabs.values()].filter(tab => tab.owner === this.owner)
        .map(({ id, installationId, entry, title, loading, error, managedTarget, hostPermissions }) =>
          ({ id, installationId, entry, title, loading, error, ...(managedTarget && { managed: true as const }),
            ...(hostPermissions && { hostPermissions }) })),
    };
  }

  visiblePresentation(id: string) {
    this.sync();
    const tab = this.tabs.get(id);
    if (!this.disposed && this.bounds && this.selected.get(this.owner) === id && tab?.managedTarget
      && tab.ready && !tab.loading && !tab.error && !tab.view.webContents.isDestroyed() && tab.view.getVisible())
      return tab.presentation;
  }

  async openWebui(expected: number, target: { instance: string; fingerprint: string; port: number; url: string;
    title: string; ticket: string }, current: () => boolean, View: typeof WebContentsView,
    bridge?: { preload: string; attach: FrontendAttachment }) {
    if (!current()) throw new Error('capability:frontend-context');
    const sidebar = this.sidebar(expected);
    const existing = [...this.tabs.values()].find(tab => tab.owner === this.owner && tab.installationId === target.instance
      && tab.managedTarget?.fingerprint === target.fingerprint && tab.managedTarget.port === target.port);
    if (existing && !existing.error && !existing.view.webContents.isDestroyed()) {
      if (!existing.ready) throw new Error('capability:busy');
      sidebar.select(existing.view.webContents);
      return this.snapshot();
    }
    if (existing) this.destroy([existing]);
    if ([...this.tabs.values()].filter(tab => tab.managedTarget).length >= 8)
      throw new Error('capability:frontend-limit');
    const id = randomUUID(), url = new URL(target.url), origin = `http://127.0.0.1:${target.port}`;
    if (url.origin !== origin) throw new Error('capability:webui-panel-failed');
    url.hash = `dfsc-ticket=${target.ticket}`;
    const view = new View({ webPreferences: {
      partition: `plugin-webui:${id}`, nodeIntegration: false, nodeIntegrationInSubFrames: false,
      ...(bridge && { preload: bridge.preload, additionalArguments: ['--dfsc-frontend-host-v1'] }),
      sandbox: true, contextIsolation: true, webSecurity: true, navigateOnDragDrop: false,
      disableDialogs: true, disableHtmlFullscreenWindowResize: true,
    } });
    const contents = view.webContents, isolated = contents.session;
    const sameOrigin = (address: string) => {
      try { return new URL(address).origin === origin; } catch { return false; }
    };
    const download = (_event: Electron.Event, item: Electron.DownloadItem, source: WebContents) => {
      if (source !== contents || !this.tabs.has(id) || !sameOrigin(item.getURL())) item.cancel();
      else item.setSaveDialogOptions({ title: target.title, defaultPath: item.getFilename() });
    };
    contents.once('destroyed', () => {
      isolated.off('will-download', download);
      void isolated.clearStorageData().catch(() => {});
    });
    try {
      isolated.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
      isolated.setPermissionCheckHandler(() => false);
      isolated.setDevicePermissionHandler(() => false);
      isolated.webRequest.onBeforeRequest((details, answer) => answer({
        cancel: !sameOrigin(details.url) && !/^(data:|blob:)/u.test(details.url),
      }));
      isolated.on('will-download', download);
      contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.on('will-attach-webview', event => event.preventDefault());
      contents.on('will-frame-navigate', event => {
        if (!event.isMainFrame || !sameOrigin(event.url)) event.preventDefault();
      });
      contents.on('will-redirect', (event, address) => { if (!sameOrigin(address)) event.preventDefault(); });
      contents.on('render-process-gone', () => { const tab = this.tabs.get(id); if (tab) this.destroy([tab]); });
      sidebar.open(view, { id, installationId: target.instance, entry: 'webui', title: target.title,
        ...(bridge && { hostPermissions: true as const }) });
      this.tabs.get(id)!.managedTarget = { fingerprint: target.fingerprint, port: target.port };
      bridge?.attach(id, contents, url.href);
      await contents.loadURL(url.href);
      if (!current() || !this.tabs.has(id)) throw new Error('capability:frontend-context');
      sidebar.select(contents);
      return this.snapshot();
    } catch (error) {
      sidebar.close(contents);
      if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
      if (error instanceof Error && error.message.startsWith('capability:')) throw error;
      throw new Error('capability:webui-panel-failed');
    }
  }

  closeWebui(instance: string, port: number) {
    this.destroy([...this.tabs.values()].filter(tab => tab.installationId === instance && tab.managedTarget?.port === port));
  }

  dismissHost(id: string, expected: number, revoke: () => void) {
    this.assertContext(expected);
    const tab = this.tabs.get(id);
    if (this.selected.get(this.owner) !== id || !tab?.hostPermissions) return;
    revoke();
    this.destroy([tab]);
  }

  sidebar(expected: number): FrontendSidebar {
    this.assertContext(expected);
    const owner = this.owner;
    let request: number | undefined;
    const findTab = (contents: WebContents) => [...this.tabs.values()]
      .find(tab => tab.view.webContents === contents);
    return {
      open: (view, item) => {
        this.assertContext(expected);
        const { id } = item;
        view.setVisible(false);
        this.window.contentView.addChildView(view);
        const tab: DockTab = { ...item, view, owner, loading: true, ready: false };
        this.tabs.set(id, tab);
        request = ++this.latestRequest;
        const update = () => {
          if (this.tabs.get(id) !== tab) return;
          this.render();
          if (this.owner === tab.owner) this.changed();
        };
        const contents = view.webContents;
        contents.on('did-start-loading', () => {
          tab.loading = true;
          tab.error = undefined;
          update();
        });
        contents.on('did-stop-loading', () => {
          tab.loading = false;
          update();
        });
        contents.on('did-fail-load', (_event, code, _message, _url, mainFrame) => {
          if (!mainFrame || code === -3) return;
          tab.loading = false;
          tab.error = 'capability:frontend-load';
          update();
        });
        contents.once('destroyed', () => this.remove(tab));
        this.render();
        this.changed();
      },
      belongs: contents => findTab(contents)?.owner === owner,
      select: contents => {
        this.assertContext(expected);
        const tab = findTab(contents);
        if (tab?.owner !== owner) throw new Error('capability:stale');
        tab.ready = true;
        // A slow load must not take over after another panel has been requested.
        request ??= ++this.latestRequest;
        if (request === this.latestRequest) this.selected.set(owner, tab.id);
        this.render();
        this.changed();
      },
      close: contents => {
        const tab = findTab(contents);
        if (tab) this.remove(tab);
      },
    };
  }

  layout(input: unknown, expected: number, beforeShow: () => void) {
    this.sync();
    if (this.disposed || expected !== this.context) return;
    const [width, height] = this.window.getContentSize();
    const bounds = browserBounds(input, width, height);
    if (bounds && this.selected.has(this.owner)) beforeShow();
    this.bounds = bounds;
    this.render();
  }

  hide() {
    this.bounds = null;
    this.render();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.bounds = null;
    this.destroy([...this.tabs.values()]);
  }

  private changed() {
    if (this.disposed) return;
    this.revision++;
    this.emit(this.snapshot());
  }

  private detach(tab: DockTab) {
    if (this.tabs.get(tab.id) !== tab) return;
    this.tabs.delete(tab.id);
    if (!this.window.isDestroyed()) this.window.contentView.removeChildView(tab.view);
    if (this.selected.get(tab.owner) !== tab.id) return;
    const fallback = [...this.tabs.values()].find(candidate => candidate.owner === tab.owner && candidate.ready);
    if (fallback) this.selected.set(tab.owner, fallback.id);
    else this.selected.delete(tab.owner);
  }

  private remove(tab: DockTab) {
    if (this.tabs.get(tab.id) !== tab) return;
    this.detach(tab);
    this.render();
    if (tab.owner === this.owner) this.changed();
  }

  private destroy(tabs: DockTab[]) {
    if (!tabs.length) return;
    for (const tab of tabs) this.detach(tab);
    for (const { view } of tabs) if (!view.webContents.isDestroyed())
      view.webContents.close({ waitForBeforeUnload: false });
    this.render();
    if (tabs.some(tab => tab.owner === this.owner)) this.changed();
  }

  private render() {
    if (this.disposed || this.window.isDestroyed()) return;
    const [width, height] = this.window.getContentSize();
    const bounds = (this.renderHidden || this.window.isVisible()) && !this.window.isMinimized()
      ? browserBounds(this.bounds, width, height) : null;
    const active = this.selected.get(this.owner);
    for (const tab of this.tabs.values()) {
      if (tab.view.webContents.isDestroyed()) continue;
      const visible = Boolean(bounds && tab.id === active && tab.ready && !tab.error);
      if (visible && bounds) {
        const previous = tab.view.getBounds();
        if (bounds.x !== previous.x || bounds.y !== previous.y || bounds.width !== previous.width || bounds.height !== previous.height)
          tab.view.setBounds(bounds);
      }
      if (tab.view.getVisible() !== visible) tab.view.setVisible(visible);
      tab.presentation = visible && !tab.loading ? tab.presentation ?? {} : undefined;
    }
  }
}
