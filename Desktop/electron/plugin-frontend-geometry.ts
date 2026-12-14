export type FrontendRect = { x: number; y: number; width: number; height: number };
type Size = Pick<FrontendRect, 'width' | 'height'>;
type Position = Pick<FrontendRect, 'x' | 'y'>;
type Edges = { left: number; top: number; right: number; bottom: number };

function validSize({ width, height }: Size): boolean {
  return Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0;
}

function rectEdges(value: unknown): Edges | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { x, y, width, height } = value as FrontendRect;
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || !validSize({ width, height })) return;
  const right = x + width, bottom = y + height;
  if (Number.isSafeInteger(right) && Number.isSafeInteger(bottom)) return { left: x, top: y, right, bottom };
}

function intersect(a: Edges, b: Edges): Edges | undefined {
  const left = Math.max(a.left, b.left), right = Math.min(a.right, b.right);
  const top = Math.max(a.top, b.top), bottom = Math.min(a.bottom, b.bottom);
  if (left < right && top < bottom) return { left, top, right, bottom };
}

function coveredByWorkAreas(window: Edges, areas: readonly Edges[]): boolean {
  if (areas.some(a => a.left <= window.left && a.right >= window.right
    && a.top <= window.top && a.bottom >= window.bottom)) return true;

  // Verify continuous vertical coverage in each slab; neither a bounding box
  // nor a test of the four corners can see a hole between displays.
  const edges = new Set([window.left, window.right]);
  const overlaps: Edges[] = [];
  for (const area of areas) {
    const overlap = intersect(window, area);
    if (!overlap) continue;
    edges.add(overlap.left).add(overlap.right);
    overlaps.push(overlap);
  }
  const cuts = [...edges].sort((a, b) => a - b);
  overlaps.sort((a, b) => a.top - b.top);
  for (let i = 1; i < cuts.length; i++) {
    let bottom = window.top;
    for (const part of overlaps) {
      if (part.top > bottom) break;
      if (part.left <= cuts[i - 1] && part.right >= cuts[i]) bottom = Math.max(bottom, part.bottom);
      if (bottom >= window.bottom) break;
    }
    if (bottom < window.bottom) return false;
  }
  return true;
}

export function placeFrontendWindow(
  areas: readonly FrontendRect[], size: Size, requested: Position,
): FrontendRect | undefined {
  if (!validSize(size) || !Number.isFinite(requested.x) || !Number.isFinite(requested.y)) return;
  const x = Math.round(requested.x), y = Math.round(requested.y);
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return;
  const workAreas: Edges[] = [];
  for (const area of areas) {
    const edges = rectEdges(area);
    if (edges) workAreas.push(edges);
  }
  if (!workAreas.length) return;

  const rounded = { x: x || 0, y: y || 0, width: size.width, height: size.height };
  const fits = (rect: FrontendRect) => {
    const edges = rectEdges(rect);
    return edges && coveredByWorkAreas(edges, workAreas);
  };
  if (fits(rounded)) return rounded;

  // Fit can change only when a window edge crosses a work-area edge.
  // The closest integer position in each feasible region is either the
  // rounded request or one of those boundaries on each axis.
  const xs = new Set([rounded.x]), ys = new Set([rounded.y]);
  for (const { left, right, top, bottom } of workAreas) {
    xs.add(left).add(right).add(left - size.width).add(right - size.width);
    ys.add(top).add(bottom).add(top - size.height).add(bottom - size.height);
  }
  const nearestFirst = (origin: number) => (a: number, b: number) =>
    Math.abs(a - origin) - Math.abs(b - origin) || a - b;
  const candidateXs = [...xs].sort(nearestFirst(requested.x));
  const candidateYs = [...ys].sort(nearestFirst(requested.y));
  let best: FrontendRect | undefined, bestDistance = Infinity;
  for (const cx of candidateXs) {
    const dx = Math.abs(cx - requested.x);
    if (dx >= bestDistance) break;
    for (const cy of candidateYs) {
      const distance = Math.hypot(dx, cy - requested.y);
      if (distance >= bestDistance) break;
      const rect = { x: cx, y: cy, width: size.width, height: size.height };
      if (!fits(rect)) continue;
      best = rect;
      bestDistance = distance;
      break;
    }
  }
  return best;
}

export function frontendInputShape(value: unknown, size: Size): FrontendRect[] | undefined {
  if (!validSize(size) || !Array.isArray(value) || !value.length || value.length > 12) return;
  const window = { left: 0, top: 0, right: size.width, bottom: size.height };
  const shape: FrontendRect[] = [];
  for (const item of value) {
    const rect = rectEdges(item);
    const clipped = rect && intersect(window, rect);
    if (!clipped) return;
    const { left: x, top: y, right, bottom } = clipped;
    shape.push({ x, y, width: right - x, height: bottom - y });
  }
  return shape;
}
