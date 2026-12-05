import type { BrowserWindow, WebContents, WebContentsView } from 'electron';
import type { BrowserBounds, PluginSidebarSnapshot } from '../src/contracts';
import { browserBounds } from './browser-policy';
import type { FrontendSidebar } from './plugin-frontends';

type DockTab = PluginSidebarSnapshot['tabs'][number] & {
  owner: string;
  view: WebContentsView;
  ready: boolean;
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
    private emit: (snapshot: PluginSidebarSnapshot) => void) {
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
        .map(({ id, installationId, entry, title, loading, error }) => ({ id, installationId, entry, title, loading, error })),
    };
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
    const bounds = this.window.isVisible() && !this.window.isMinimized()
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
    }
  }
}
