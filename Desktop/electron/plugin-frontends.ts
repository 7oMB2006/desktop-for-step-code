import { BrowserWindow, ipcMain, protocol, screen, session, WebContentsView,
  type IpcMainEvent, type IpcMainInvokeEvent, type Session, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import type { PluginFrontendEntry, PluginFrontendInstance, PluginFrontendSurface } from '../src/capabilities';
import type { PluginSidebarSnapshot } from '../src/contracts';
import { frontendAssetPath, frontendAssetResponse, type readFrontendPackage } from './plugin-frontend-package.mjs';
import { frontendInputShape, placeFrontendWindow, type FrontendRect } from './plugin-frontend-geometry';
import type { FrontendAttachment } from './plugin-frontend-ipc';

const scheme = 'dfsc-frontend';
const maxInstances = 8;
const moveInterval = 16;
const shapeInterval = 34;
export const registerPluginFrontendScheme = (...additional: Parameters<typeof protocol.registerSchemesAsPrivileged>[0]) => protocol.registerSchemesAsPrivileged([{
  scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}, ...additional]);

export type FrontendOwner = { pluginId: string; instance: string; fingerprint: string };
export type FrontendTarget = FrontendOwner & {
  plugin: string; entry: PluginFrontendEntry; assets: Awaited<ReturnType<typeof readFrontendPackage>>['assets'];
};
export type FrontendSidebar = {
  open(view: WebContentsView, item: Omit<PluginSidebarSnapshot['tabs'][number], 'loading' | 'error'>): void;
  belongs(contents: WebContents): boolean;
  select(contents: WebContents): void;
  close(contents: WebContents): void;
};
type FrontendRun = PluginFrontendInstance & FrontendOwner & {
  host: string; ready: boolean; slot: number; session: Session;
  declaration: PluginFrontendEntry; contents: WebContents; window?: BrowserWindow; sidebar?: FrontendSidebar;
  workAreas: FrontendRect[];
  pending?: { x: number; y: number }; moveTimer?: NodeJS.Timeout; lastMove?: FrontendRect;
  shape?: FrontendRect[]; pendingShape?: FrontendRect[]; shapeTimer?: NodeJS.Timeout;
  holdUntil?: number;
  clickThrough?: boolean; topmost?: boolean; nextControl?: number;
};

const sameOwner = (a: FrontendOwner, b: FrontendOwner) => a.pluginId === b.pluginId
  && a.instance === b.instance && a.fingerprint === b.fingerprint;
const workAreas = () => screen.getAllDisplays().map(display => display.workArea);
const matches = (run: FrontendRun, entry: string, surface: PluginFrontendSurface, sidebar?: FrontendSidebar) =>
  run.entry === entry && run.surface === surface && (surface !== 'sidebar' || sidebar?.belongs(run.contents));
const sameRect = (a: FrontendRect | undefined, b: FrontendRect) =>
  a?.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export class PluginFrontends {
  private readonly runs = new Map<string, FrontendRun>();
  private readonly contents = new Map<WebContents, FrontendRun>();
  private readonly slots = new Set<number>();
  revision = 0;
  constructor(private preload: string, private changed: () => void, private noFocus: boolean, private hidden = false) {
    ipcMain.handle('dfsc-frontend-window', event => {
      const run = this.authorized(event);
      if (!run?.window || run.window.isDestroyed()) return null;
      return { bounds: run.window.getBounds(), workAreas: run.surface === 'floating' ? run.workAreas : [] };
    });
    ipcMain.handle('dfsc-frontend-control', (event, control: unknown, enabled: unknown) => {
      const run = this.authorized(event);
      if (!run?.window || run.window.isDestroyed() || run.surface !== 'floating'
        || !run.declaration.host || typeof enabled !== 'boolean' || Date.now() < (run.nextControl ?? 0)) return false;
      const floating = run.declaration.floating;
      if (control === 'clickThrough' && floating?.shaped) {
        run.window.setIgnoreMouseEvents(enabled || !run.shape);
        run.clickThrough = enabled;
      } else if (control === 'alwaysOnTop' && floating?.alwaysOnTop) {
        if (!this.hidden) run.window.setAlwaysOnTop(enabled, 'normal');
        run.topmost = enabled;
      } else return false;
      run.nextControl = Date.now() + 100;
      return true;
    });
    ipcMain.on('dfsc-frontend-move', (event, x: unknown, y: unknown) => {
      const run = this.authorized(event);
      if (run?.surface !== 'floating' || !run.declaration.floating?.movable
        || Date.now() < (run.holdUntil ?? 0) || typeof x !== 'number' || typeof y !== 'number'
        || !Number.isFinite(x) || !Number.isFinite(y)) return;
      run.pending = { x, y };
      run.moveTimer ??= setTimeout(() => {
        run.moveTimer = undefined;
        const pending = run.pending;
        run.pending = undefined;
        if (pending && Date.now() >= (run.holdUntil ?? 0)) this.position(run, pending);
      }, moveInterval);
    });
    ipcMain.on('dfsc-frontend-shape', (event, value: unknown) => {
      const run = this.authorized(event);
      if (run?.surface !== 'floating' || !run.declaration.floating?.shaped) return;
      const next = frontendInputShape(value, run.declaration.floating);
      if (!next) return;
      run.pendingShape = next;
      run.shapeTimer ??= setTimeout(() => {
        run.shapeTimer = undefined;
        this.applyShape(run, run.pendingShape);
      }, shapeInterval);
    });
    ipcMain.on('dfsc-frontend-close', event => {
      const run = this.authorized(event);
      if (run) this.closeRun(run);
    });
    const screensChanged = () => {
      for (const run of this.runs.values()) {
        if (run.surface !== 'floating' || !run.window || run.window.isDestroyed()) continue;
        run.workAreas = workAreas();
        run.lastMove = undefined;
        if (!this.position(run, run.window.getBounds())) { this.closeRun(run); continue; }
        this.applyShape(run, run.shape, true);
      }
    };
    screen.on('display-added', screensChanged);
    screen.on('display-removed', screensChanged);
    screen.on('display-metrics-changed', screensChanged);
  }

  private authorized(event: IpcMainEvent | IpcMainInvokeEvent) {
    const run = this.contents.get(event.sender);
    const frame = event.senderFrame;
    if (run && frame && frame === event.sender.mainFrame && frontendAssetPath(frame.url, run.host)) return run;
  }
  list(owner: FrontendOwner): PluginFrontendInstance[] {
    return [...this.runs.values()].filter(run => sameOwner(run, owner))
      .map(({ id, entry, surface }) => ({ id, entry, surface }));
  }
  close(owner: FrontendOwner, id?: string) {
    for (const run of this.runs.values())
      if (sameOwner(run, owner) && (id === undefined || run.id === id)) this.closeRun(run);
    return this.list(owner);
  }
  invalidate(pluginId?: string) {
    this.revision++;
    for (const run of this.runs.values()) if (!pluginId || run.pluginId === pluginId) this.closeRun(run);
  }

  async open(target: FrontendTarget, surface: PluginFrontendSurface, parent: BrowserWindow,
    current: () => boolean, sidebar?: FrontendSidebar, attach?: FrontendAttachment) {
    if (!current()) throw new Error('capability:stale');
    if (!target.entry.surfaces.includes(surface) || (surface === 'sidebar' && !sidebar)
      || (surface === 'floating' && (process.platform !== 'win32' || !target.entry.floating)))
      throw new Error('capability:frontend-unsupported');
    const existing = [...this.runs.values()].find(run => sameOwner(run, target) && matches(run, target.entry.id, surface, sidebar));
    if (existing) {
      if (!existing.ready) throw new Error('capability:busy');
      if (surface === 'floating') this.findFloating(existing, parent);
      else if (existing.window) this.show(existing.window);
      else sidebar?.select(existing.contents);
      return this.list(target);
    }
    const slot = Array.from({ length: maxInstances }, (_, index) => index).find(index => !this.slots.has(index));
    if (slot === undefined) throw new Error('capability:frontend-limit');
    const floating = surface === 'floating' ? target.entry.floating : undefined;
    const areas = floating ? workAreas() : [];
    const bounds = floating ? this.home(areas, floating, parent) : undefined;
    if (floating && !bounds) throw new Error('capability:frontend-unsupported');
    const id = randomUUID(), host = `view-${id}`;
    const isolated = session.fromPartition(`dfsc-frontend-slot:${slot}`, { cache: false });
    this.slots.add(slot);
    const url = `${scheme}://${host}/${target.entry.entry}`;
    const assets = target.assets;
    const assetAt = (address: string) => assets.get(frontendAssetPath(address, host) ?? '');
    let run: FrontendRun | undefined, contents: WebContents | undefined, nativeWindow: BrowserWindow | undefined;
    try {
      isolated.protocol.handle(scheme, request => {
        const asset = assetAt(request.url);
        return asset ? frontendAssetResponse(request, asset) : new Response(null, { status: 404 });
      });
      isolated.webRequest.onBeforeRequest((details, callback) => {
        callback({ cancel: !assetAt(details.url) && !/^(data:|blob:)/u.test(details.url) });
      });
      isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      isolated.setPermissionCheckHandler(() => false);
      isolated.setDevicePermissionHandler(() => false);
      // Storage partitions are reused only after the old guest is destroyed and storage is cleared.
      isolated.on('will-download', cancelDownload);
      const webPreferences = { session: isolated, preload: this.preload, nodeIntegration: false,
        nodeIntegrationInSubFrames: false, sandbox: true, contextIsolation: true, webSecurity: true,
        ...(attach && { additionalArguments: ['--dfsc-frontend-host-v1'] }),
        navigateOnDragDrop: false, disableDialogs: true, disableHtmlFullscreenWindowResize: true,
        ...(this.hidden ? { backgroundThrottling: false } : {}) };
      const view = surface === 'sidebar' ? new WebContentsView({ webPreferences }) : undefined;
      if (!view) nativeWindow = new BrowserWindow({
        title: `${target.plugin} · ${target.entry.title}`, show: false, autoHideMenuBar: true, fullscreenable: false,
        ...(floating && bounds ? { ...bounds, transparent: true, backgroundColor: '#00000000', frame: false,
          resizable: false, maximizable: false, minimizable: false, focusable: false, skipTaskbar: true,
        } : { width: 900, height: 650, minWidth: 320, minHeight: 240, focusable: !this.noFocus }),
        webPreferences,
      });
      contents = view?.webContents ?? nativeWindow!.webContents;
      nativeWindow?.on('page-title-updated', event => event.preventDefault());
      if (nativeWindow && process.platform !== 'darwin') nativeWindow.setMenu(null);
      if (floating?.shaped) nativeWindow!.setIgnoreMouseEvents(true);
      run = { id, host, slot, ready: false, pluginId: target.pluginId, instance: target.instance, fingerprint: target.fingerprint,
        entry: target.entry.id, surface, workAreas: areas, declaration: target.entry,
        session: isolated, contents, window: nativeWindow, sidebar };
      const active = run;
      this.runs.set(id, active);
      this.contents.set(contents, active);
      contents.once('destroyed', () => this.forget(active));
      contents.on('render-process-gone', () => this.closeRun(active));
      contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.on('will-attach-webview', event => event.preventDefault());
      contents.on('will-frame-navigate', event => {
        if (!event.isMainFrame || !assetAt(event.url)?.contentType.startsWith('text/html')) event.preventDefault();
      });
      contents.on('will-redirect', event => event.preventDefault());
      if (view) sidebar!.open(view, { id, installationId: target.instance, entry: target.entry.id, title: target.entry.title,
        ...(attach && { hostPermissions: true as const }) });
      this.changed();
      attach?.(id, contents, url);
      await contents.loadURL(url);
      if (!current() || this.runs.get(id) !== active) throw new Error('capability:stale');
      sidebar?.select(contents);
      active.ready = true;
      if (nativeWindow) this.show(nativeWindow, active.topmost ?? floating?.alwaysOnTop);
      return this.list(target);
    } catch (error) {
      if (run) this.closeRun(run);
      else {
        if (contents && !contents.isDestroyed()) {
          contents.once('destroyed', () => this.release(isolated, slot));
          if (nativeWindow && !nativeWindow.isDestroyed()) nativeWindow.destroy();
          else contents.close({ waitForBeforeUnload: false });
        } else {
          if (nativeWindow && !nativeWindow.isDestroyed()) nativeWindow.destroy();
          this.release(isolated, slot);
        }
      }
      if (error instanceof Error && error.message.startsWith('capability:')) throw error;
      throw new Error('capability:frontend-load');
    }
  }

  private show(window: BrowserWindow, floatingTopmost?: boolean) {
    if (window.isDestroyed()) return;
    if (this.hidden) return;
    if (window.isMinimized()) window.restore();
    if (floatingTopmost !== undefined) {
      window.showInactive();
      // Apply the declared z-order after showing the non-activating Windows window.
      window.setAlwaysOnTop(floatingTopmost, 'normal');
    } else if (this.noFocus) window.showInactive();
    else { window.show(); window.focus(); }
  }
  private home(areas: FrontendRect[], size: { width: number; height: number }, parent: BrowserWindow) {
    const { workArea } = screen.getDisplayMatching(parent.getBounds());
    return placeFrontendWindow(areas, size, {
      x: workArea.x + workArea.width - size.width - 28, y: workArea.y + workArea.height - size.height - 38,
    });
  }
  private findFloating(run: FrontendRun, parent: BrowserWindow) {
    if (!run.window || run.window.isDestroyed() || !run.declaration.floating) return;
    run.holdUntil = Date.now() + 3000;
    const bounds = this.home(run.workAreas, run.window.getBounds(), parent);
    if (bounds) this.position(run, bounds);
    if (run.clickThrough && run.shape) {
      run.clickThrough = false;
      run.window.setIgnoreMouseEvents(false);
    }
    this.show(run.window, run.topmost ?? run.declaration.floating.alwaysOnTop);
  }
  private position(run: FrontendRun, target: { x: number; y: number }) {
    if (!this.runs.has(run.id) || !run.window || run.window.isDestroyed() || !run.declaration.floating) return false;
    const next = placeFrontendWindow(run.workAreas, run.declaration.floating, target);
    if (!next) return false;
    if (!sameRect(run.lastMove, next)) {
      run.lastMove = next;
      try { run.window.setPosition(next.x, next.y); }
      catch { this.closeRun(run); return false; }
    }
    return true;
  }
  private applyShape(run: FrontendRun, next?: FrontendRect[], force = false) {
    if (!next || !this.runs.has(run.id) || !run.window || run.window.isDestroyed()) return;
    if (!force && next.length === run.shape?.length && next.every((item, index) => sameRect(run.shape?.[index], item))) return;
    try {
      run.window.setShape(next);
      run.window.setIgnoreMouseEvents(!!run.clickThrough);
      run.shape = next;
    } catch {
      this.closeRun(run);
    }
  }
  private closeRun(run: FrontendRun) {
    if (this.runs.get(run.id) !== run) return;
    this.contents.delete(run.contents);
    if (run.window && !run.window.isDestroyed()) run.window.destroy();
    else if (!run.contents.isDestroyed()) {
      run.sidebar?.close(run.contents);
      if (!run.contents.isDestroyed()) run.contents.close({ waitForBeforeUnload: false });
    }
    // The destroyed listener erases the record and frees the partition.
    if (run.contents.isDestroyed()) this.forget(run);
  }
  private forget(run: FrontendRun) {
    if (!this.runs.delete(run.id)) return;
    this.contents.delete(run.contents);
    clearTimeout(run.moveTimer);
    clearTimeout(run.shapeTimer);
    this.release(run.session, run.slot);
    this.changed();
  }
  private release(isolated: Session, slot: number) {
    isolated.webRequest.onBeforeRequest((_details, callback) => callback({ cancel: true }));
    if (isolated.protocol.isProtocolHandled(scheme)) isolated.protocol.unhandle(scheme);
    isolated.off('will-download', cancelDownload);
    void isolated.closeAllConnections().then(() => isolated.clearData()).then(() => this.slots.delete(slot)).catch(() => {
      // Fail closed: an uncleared partition is not a reusable guest.
    });
  }
}

const cancelDownload = (event: Electron.Event) => event.preventDefault();
