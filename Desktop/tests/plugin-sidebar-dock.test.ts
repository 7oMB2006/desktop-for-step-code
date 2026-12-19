import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type { BrowserWindow, WebContents, WebContentsView } from 'electron';
import { PluginSidebarDock } from '../electron/plugin-sidebar-dock';
import type { BrowserBounds, PluginSidebarSnapshot } from '../src/contracts';

class Contents extends EventEmitter {
  destroyed = false;
  isDestroyed = () => this.destroyed;
  close(options: { waitForBeforeUnload: boolean }) {
    assert.equal(options.waitForBeforeUnload, false);
    assert.equal(this.destroyed, false);
    this.destroyed = true;
    this.emit('destroyed');
  }
  get electron() { return this as unknown as WebContents; }
}

class View {
  webContents = new Contents();
  bounds = { x: 0, y: 0, width: 0, height: 0 };
  layouts = 0;
  visible = true;
  getVisible = () => this.visible;
  setVisible = (value: boolean) => { this.visible = value; };
  getBounds = () => this.bounds;
  setBounds = (bounds: BrowserBounds) => { this.bounds = bounds; this.layouts++; };
  get electron() { return this as unknown as WebContentsView; }
}

class Window extends EventEmitter {
  webContents = new Contents();
  visible = true;
  minimized = false;
  destroyed = false;
  children = new Set<View>();
  contentView = { addChildView: (view: View) => this.children.add(view), removeChildView: (view: View) => this.children.delete(view) };
  getContentSize = () => [800, 600];
  isVisible = () => this.visible;
  isMinimized = () => this.minimized;
  isDestroyed = () => this.destroyed;
  get electron() { return this as unknown as BrowserWindow; }
}

function fixture(owner: string) {
  const window = new Window(), updates: PluginSidebarSnapshot[] = [];
  const dock = new PluginSidebarDock(window.electron, () => owner, snapshot => updates.push(snapshot));
  const select = (next: string) => { owner = next; dock.sync(); };
  const layout = (bounds: BrowserBounds | null, beforeShow = () => {}) =>
    dock.layout(bounds, dock.snapshot().context, beforeShow);
  const open = (id: string) => {
    const view = new View(), sidebar = dock.sidebar(dock.snapshot().context);
    sidebar.open(view.electron, { id, installationId: 'installed', entry: 'workbench', title: 'Text Workbench' });
    return { view, sidebar };
  };
  return { window, dock, updates, select, layout, open };
}

const bounds = { x: 400, y: 64, width: 500, height: 600 };

test('native plugin dock clips bounds, stops covering other panels, and preserves the hidden view', () => {
  const f = fixture('draft:one');
  const { view, sidebar } = f.open('a');
  assert.equal(view.visible, false);
  view.webContents.emit('did-stop-loading');
  assert.equal(view.visible, false, 'Chromium load alone does not activate the page');
  sidebar.select(view.webContents.electron);
  f.layout(bounds, () => assert.equal(view.visible, false, 'outgoing Browser hides before the dock shows'));
  assert.equal(view.visible, true);
  assert.deepEqual(view.bounds, { x: 400, y: 64, width: 400, height: 536 });
  assert.deepEqual(f.dock.snapshot().tabs, [
    { id: 'a', installationId: 'installed', entry: 'workbench', title: 'Text Workbench', loading: false, error: undefined },
  ]);
  f.layout(bounds);
  f.window.emit('resize');
  assert.equal(view.layouts, 1, 'unchanged bounds do not re-layout Chromium');
  f.layout(null);
  assert.equal(view.visible, false);
  assert.equal(view.webContents.destroyed, false);
  assert.equal(f.dock.snapshot().activeId, 'a');
  f.layout(bounds);
  f.window.minimized = true;
  f.window.emit('minimize');
  assert.equal(view.visible, false);
  f.window.minimized = false;
  f.window.emit('restore');
  assert.equal(view.visible, true);
  f.window.webContents.emit('did-start-loading');
  assert.equal(view.visible, false, 'a reloaded renderer must publish new geometry');
  f.window.destroyed = true;
  f.window.emit('closed');
  assert.equal(view.webContents.destroyed, true);
  assert.deepEqual(f.dock.snapshot().tabs, []);
});

test('native plugin dock follows promoted drafts without showing a page from another conversation', () => {
  const f = fixture('draft:one');
  const { view: first, sidebar } = f.open('a');
  first.webContents.emit('did-stop-loading');
  sidebar.select(first.webContents.electron);
  f.layout(bounds);
  const old = f.dock.snapshot().context;
  f.dock.promoteDraft('draft:one', 'session:one');
  f.select('session:one');
  assert.equal(f.dock.hasTabs('draft:one'), false);
  assert.equal(f.dock.snapshot().activeId, 'a');
  assert.equal(first.visible, false);
  f.dock.layout(bounds, old, () => assert.fail('old context must not hide another surface'));
  assert.throws(() => sidebar.select(first.webContents.electron), /capability:frontend-context/);
  f.layout(bounds);
  assert.equal(first.visible, true);
  f.select('session:two');
  assert.equal(first.visible, false);
  assert.deepEqual(f.dock.snapshot().tabs, []);
  const { view: second, sidebar: secondSidebar } = f.open('b');
  second.webContents.emit('did-stop-loading');
  assert.throws(() => secondSidebar.select(first.webContents.electron), /capability:stale/);
  secondSidebar.select(second.webContents.electron);
  f.layout(bounds);
  assert.equal(second.visible, true);
  const updates = f.updates.length;
  f.dock.discard('session:one');
  assert.equal(first.webContents.destroyed, true);
  assert.equal(f.window.children.has(first), false);
  assert.equal(f.updates.length, updates, 'discarding a background page does not publish the current pane');
  assert.equal(second.visible, true);
  secondSidebar.close(second.webContents.electron);
  assert.equal(f.window.children.has(second), false);
  assert.deepEqual(f.dock.snapshot().tabs, []);
  second.webContents.close({ waitForBeforeUnload: false });
  f.select('');
  assert.equal(f.dock.snapshot().owner, undefined);
  assert.throws(() => f.open('c'), /capability:frontend-context/);
});

test('the dock keeps its selection during failed or superseded launches', () => {
  const f = fixture('session:one');
  const first = f.open('first'), active = f.open('active');
  first.sidebar.select(first.view.webContents.electron);
  active.sidebar.select(active.view.webContents.electron);
  f.layout(bounds);
  const failed = f.open('failed');
  assert.equal(f.dock.snapshot().activeId, 'active');
  assert.equal(active.view.visible, true);
  assert.equal(failed.view.visible, false);
  failed.view.webContents.emit('did-fail-load', {}, -2, 'Failure', 'dfsc-frontend://guest/index.html', true);
  failed.sidebar.close(failed.view.webContents.electron);
  assert.equal(f.dock.snapshot().activeId, 'active');
  assert.equal(active.view.visible, true);
  const slow = f.open('slow'), latest = f.open('latest');
  latest.sidebar.select(latest.view.webContents.electron);
  slow.sidebar.select(slow.view.webContents.electron);
  assert.equal(f.dock.snapshot().activeId, 'latest');
  assert.equal(latest.view.visible, true);
  assert.equal(slow.view.visible, false);
});
