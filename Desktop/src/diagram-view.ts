export const diagramUrlPrefix = 'data:image/svg+xml;charset=utf-8,';

export function diagramFitZoom(viewWidth: number, viewHeight: number, width: number, height: number) {
  if (![viewWidth, viewHeight, width, height].every(value => Number.isFinite(value) && value > 0)) return 1;
  return Math.min(1, viewWidth / width, viewHeight / height);
}

export function diagramPanLimits(viewWidth: number, viewHeight: number, width: number, height: number) {
  if (![viewWidth, viewHeight, width, height].every(value => Number.isFinite(value) && value > 0)) return { x: 0, y: 0 };
  // From the center, half the overflow reaches either edge without a blank gap.
  return { x: Math.max(0, width - viewWidth) / 2, y: Math.max(0, height - viewHeight) / 2 };
}

export function clampDiagramPan(pan: { x: number; y: number }, viewWidth: number, viewHeight: number, width: number, height: number) {
  const limit = diagramPanLimits(viewWidth, viewHeight, width, height);
  const clamp = (value: number, extent: number) => extent ? Math.max(-extent, Math.min(extent, value)) : 0;
  const x = clamp(pan.x, limit.x), y = clamp(pan.y, limit.y);
  return x === pan.x && y === pan.y ? pan : { x, y };
}

export function diagramPngSize(width: number, height: number) {
  // Stay within the shared 10 MiB raster bridge, even for high-entropy output.
  const scale = Math.min(2, 4096 / Math.max(width, height), Math.sqrt(2_000_000 / (width * height)));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}
