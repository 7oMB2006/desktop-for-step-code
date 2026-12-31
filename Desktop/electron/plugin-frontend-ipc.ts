import { dialog, ipcMain, Menu, type BrowserWindow, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { type FrontendBinding, PluginFrontendBroker } from './plugin-frontend-broker';
import { type FrontendReply } from '../src/plugin-frontend-capabilities.mjs';
import { PluginPreferences, preferencePartition } from './plugin-preferences';

export type FrontendAttachment = (id: string, contents: WebContents, address: string) => void;
type Attached = {
  id: string;
  binding: FrontendBinding;
  document: (url: string) => boolean;
  pending?: boolean;
  next?: number;
  nextRead?: number;
};
const stale: FrontendReply<never> = { ok: false, error: 'STALE_CONTEXT' };

export class PluginFrontendIpc {
  private readonly attached = new Map<WebContents, Attached>();
  readonly preferences: PluginPreferences;
  constructor(private broker: PluginFrontendBroker, private lang: () => string, root: string,
    bindings: (binding: FrontendBinding, input: unknown, current: () => boolean) => Promise<FrontendReply>,
    private manage: (pluginId: string) => void) {
    this.preferences = new PluginPreferences(root, (partition, scope, revision) => {
      for (const view of this.attached.values()) {
        if (preferencePartition(view.binding, scope) !== partition) continue;
        this.broker.lookup(view.id)?.binding.emit({ id: view.id, status: 'storage-changed', scope, revision });
      }
    });
    ipcMain.handle('dfsc-frontend-host-v1', (event, action: unknown, value: unknown) => {
      const view = this.sender(event);
      if (!view) return stale;
      if (action === 'context') return this.broker.context(view.id);
      if (action === 'post') return this.broker.post(view.id, value);
      if (action === 'invoke') return this.broker.invoke(view.id, value);
      if (action === 'cancel') return this.broker.cancel(view.id, value);
      if (action === 'storage') return this.preferences.request(view.binding, value,
        () => this.sender(event) === view && !!this.broker.lookup(view.id));
      if (action === 'bindings' || action === 'permission') {
        if (action === 'bindings' && !view.binding.declaration.bindings) return { ok: false, error: 'UNDECLARED' };
        const bucket = action === 'bindings' && value === undefined ? 'nextRead' : 'next';
        if (view.pending || (view[bucket] ?? 0) > Date.now()) return { ok: false, error: 'BUSY' };
        const current = () => this.attached.get(event.sender) === view && !!this.broker.lookup(view.id);
        if (!current()) return stale;
        view.pending = true;
        view[bucket] = Date.now() + (action === 'permission' ? 1000 : 150);
        return (action === 'permission' ? this.broker.requestPermission(view.id, value)
          : bindings(view.binding, value, current)).finally(() => { view.pending = false; });
      }
      return { ok: false, error: 'INVALID_REQUEST' };
    });
  }
  private sender(event: IpcMainInvokeEvent) {
    const view = this.attached.get(event.sender), frame = event.senderFrame;
    if (view && frame && frame === event.sender.mainFrame && view.document(frame.url)) return view;
  }
  attach(id: string, contents: WebContents, address: string, binding: FrontendBinding) {
    const expected = new URL(address);
    const document = (value: string) => {
      try {
        const url = new URL(value);
        return !url.username && !url.password && url.protocol === expected.protocol && url.host === expected.host
          && url.pathname === expected.pathname && url.search === expected.search;
      } catch { return false; }
    };
    const view = { id, binding, document };
    if (this.attached.has(contents)) throw new Error('capability:stale');
    this.attached.set(contents, view);
    this.broker.bind(id, { ...binding, emit: event => {
      if (!contents.isDestroyed() && document(contents.getURL())) contents.send('dfsc-frontend-host-event-v1', event);
    } });
    const detach = () => {
      if (this.attached.get(contents) !== view) return;
      this.attached.delete(contents);
      this.broker.revoke(id);
    };
    let initial = true;
    contents.on('did-start-navigation', event => {
      if (!event.isMainFrame || event.isSameDocument) return;
      if (initial && document(event.url)) { initial = false; return; }
      detach();
      // A new document needs a verified launch, not the previous guest's partition.
      if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
    });
    contents.once('destroyed', detach);
    contents.once('render-process-gone', detach);
    contents.on('context-menu', () => {
      if (this.attached.get(contents) === view && document(contents.getURL())) this.permissionsMenu(id);
    });
  }
  permissionsMenu(id: string, window?: BrowserWindow) {
    const context = this.broker.context(id);
    if (!context.ok) return;
    const zh = this.lang() === 'zh';
    const items: Electron.MenuItemConstructorOptions[] = context.value.permissions.map(({ permission, state }) => {
      const action = state === 'granted' ? (zh ? '已允许 · 撤销' : 'Allowed · Revoke')
        : state === 'denied' ? (zh ? '已拒绝 · 重置' : 'Denied · Reset')
        : permission.startsWith('account.') ? (zh ? '未授权' : 'Not granted')
        : permission.startsWith('model.') ? (zh ? '按模型管理' : 'Managed per model')
        : (zh ? '每次确认' : 'Ask each time');
      return {
        label: `${permission} · ${action}`,
        enabled: state !== 'ungranted',
        click: () => {
          if (this.broker.lookup(id)?.instruction !== context.value.instruction) return;
          void this.broker.revokePermission(id, permission).catch(() => {
            void dialog.showMessageBox({ type: 'error', message: zh ? '权限更新失败，请重新检查权限。' : 'Permission update failed. Check permissions again.' });
          });
          this.closeInvalid();
        },
      };
    });
    if (items.length) items.push({ type: 'separator' });
    items.push({ label: zh ? '管理权限与预算' : 'Manage permissions and budget', click: () => {
      const view = this.broker.lookup(id);
      if (view) this.manage(view.binding.pluginId);
    } });
    Menu.buildFromTemplate(items).popup({ window });
  }
  closeInvalid() {
    for (const [contents, view] of this.attached) {
      if (this.broker.lookup(view.id)) continue;
      if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
    }
  }
  replacement(pluginId: string) {
    this.broker.forgetReads(undefined, undefined, pluginId);
    this.broker.invalidate(binding => binding.pluginId === pluginId);
    this.closeInvalid();
  }
}
