export const MAX_FILE_PREVIEW_TABS = 16;
export const FILE_PREVIEW_ZOOM_LEVELS = [80, 90, 100, 110, 125, 150, 175, 200] as const;

type PreviewKey = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing'>;
export function previewZoomAction(event: PreviewKey, mac: boolean) {
  if (event.altKey || event.isComposing || (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return;
  if (event.key === '+' || event.key === '=') return 'in';
  if (event.key === '-') return 'out';
  if (event.key === '0') return 'reset';
}

type PreviewWheel = Pick<WheelEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'deltaY' | 'timeStamp'
  | 'cancelable' | 'defaultPrevented' | 'preventDefault' | 'stopPropagation'>;
const WHEEL_ZOOM_STEP_INTERVAL_MS = 120;

export function createPreviewWheelZoom(step: (direction: 'in' | 'out') => void) {
  let lastStep = -Infinity;
  return (event: PreviewWheel) => {
    if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !event.cancelable || event.defaultPrevented
      || !Number.isFinite(event.deltaY) || event.deltaY === 0) return;
    event.preventDefault();
    event.stopPropagation();
    // Consume the whole gesture without allowing high-resolution events to race through the steps.
    if (event.timeStamp - lastStep < WHEEL_ZOOM_STEP_INTERVAL_MS) return;
    lastStep = event.timeStamp;
    step(event.deltaY < 0 ? 'in' : 'out');
  };
}

export function stepPreviewZoom(current: number, action: 'in' | 'out' | 'reset') {
  if (action === 'reset') return 100;
  if (action === 'in') return FILE_PREVIEW_ZOOM_LEVELS.find(level => level > current) ?? FILE_PREVIEW_ZOOM_LEVELS.at(-1)!;
  for (let index = FILE_PREVIEW_ZOOM_LEVELS.length - 1; index > 0; index--) {
    if (FILE_PREVIEW_ZOOM_LEVELS[index] < current) return FILE_PREVIEW_ZOOM_LEVELS[index];
  }
  return FILE_PREVIEW_ZOOM_LEVELS[0];
}

export type FilePreviewTab = {
  key: string; name: string; path?: string; target: import('./contracts').FileTarget; dropId?: string;
};
export function previewTabPathHint(tab: FilePreviewTab, tabs: FilePreviewTab[]) {
  if (!tab.path) return;
  const directory = (path: string) => path.split(/[\\/]/).slice(0, -1);
  const peers = tabs.flatMap(other => other !== tab && other.path && other.name.toLowerCase() === tab.name.toLowerCase()
    ? [directory(other.path)] : []);
  if (!peers.length) return;
  const parts = directory(tab.path);
  const suffix = (dirs: string[], count: number) => dirs.slice(-count).join('/');
  for (let count = 1; count < parts.length; count++) {
    const hint = suffix(parts, count);
    if (peers.every(peer => suffix(peer, count) !== hint)) return hint;
  }
  return parts.join('/');
}
export type PreviewOffset = { left: number; top: number };
export type FilePreviewReading = {
  source: boolean; wrap: boolean; actualSize: boolean;
  offsets: Record<string, PreviewOffset>;
  pdf: { page: number; actual: boolean; offset?: PreviewOffset };
  table: { firstRow: boolean; page: number; offset?: PreviewOffset };
};
export function newPreviewReading(): FilePreviewReading {
  return { source: false, wrap: false, actualSize: false, offsets: {},
    pdf: { page: 1, actual: false }, table: { firstRow: true, page: 0 } };
}
