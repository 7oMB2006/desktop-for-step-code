import { contextBridge, ipcRenderer } from 'electron';
import type { FrontendEvent, FrontendPermission } from '../src/plugin-frontend-capabilities.mjs';

if (process.isMainFrame && process.argv.includes('--dfsc-frontend-host-v1')) {
  const listeners = new Set<(event: FrontendEvent) => void>();
  ipcRenderer.on('dfsc-frontend-host-event-v1', (_event, value: FrontendEvent) => {
    for (const listener of listeners) {
      try { listener(value); } catch { /* Isolate page subscribers. */ }
    }
  });
  contextBridge.exposeInMainWorld('dfscHost', Object.freeze({
    version: 1,
    context: () => ipcRenderer.invoke('dfsc-frontend-host-v1', 'context'),
    post: (to: string, text: string) => ipcRenderer.invoke('dfsc-frontend-host-v1', 'post', { to, text }),
    storage: (request: unknown) => ipcRenderer.invoke('dfsc-frontend-host-v1', 'storage', request),
    bindings: (request?: unknown) => ipcRenderer.invoke('dfsc-frontend-host-v1', 'bindings', request),
    requestPermission: (permission: FrontendPermission, model = '') =>
      ipcRenderer.invoke('dfsc-frontend-host-v1', 'permission', { permission, model }),
    invoke: (id: string, permission: FrontendPermission, input: unknown) =>
      permission === 'frontend.open' && !navigator.userActivation.isActive
        ? Promise.resolve({ ok: false, error: 'DENIED' })
        : ipcRenderer.invoke('dfsc-frontend-host-v1', 'invoke', { version: 1, id, permission, input }),
    cancel: (id: string) => ipcRenderer.invoke('dfsc-frontend-host-v1', 'cancel', id),
    subscribe: (listener: (event: FrontendEvent) => void) => {
      if (typeof listener !== 'function' || listeners.size >= 8) return () => {};
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  }));
}

if (process.isMainFrame && location.protocol === 'dfsc-frontend:') contextBridge.exposeInMainWorld('dfscFrontend', Object.freeze({
  getWindow: () => ipcRenderer.invoke('dfsc-frontend-window'),
  ...(process.argv.includes('--dfsc-frontend-host-v1') && {
    setClickThrough: (enabled: boolean) => ipcRenderer.invoke('dfsc-frontend-control', 'clickThrough', enabled),
    setAlwaysOnTop: (enabled: boolean) => ipcRenderer.invoke('dfsc-frontend-control', 'alwaysOnTop', enabled),
  }),
  moveTo: (x: number, y: number) => {
    if (Number.isFinite(x) && Number.isFinite(y)) ipcRenderer.send('dfsc-frontend-move', x, y);
  },
  setInputShape: (rects: unknown[]) => {
    if (!Array.isArray(rects) || !rects.length || rects.length > 12) return;
    const shape = rects.map(rect => {
      if (!rect || typeof rect !== 'object') return null;
      const { x, y, width, height } = rect as Record<string, unknown>;
      return { x, y, width, height };
    });
    if (shape.every(rect => rect && Object.values(rect).every(Number.isSafeInteger)))
      ipcRenderer.send('dfsc-frontend-shape', shape);
  },
  close: () => ipcRenderer.send('dfsc-frontend-close'),
}));
