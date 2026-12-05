import { contextBridge, ipcRenderer } from 'electron';

if (process.isMainFrame) contextBridge.exposeInMainWorld('dfscFrontend', Object.freeze({
  getWindow: () => ipcRenderer.invoke('dfsc-frontend-window'),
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
