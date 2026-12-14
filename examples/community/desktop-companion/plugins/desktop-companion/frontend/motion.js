export function isRect(rect) {
  return rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
    && rect.width > 0 && rect.height > 0;
}

function envelope(bounds, area, inset = 10) {
  const spaceX = Math.max(0, area.width - bounds.width);
  const spaceY = Math.max(0, area.height - bounds.height);
  const padX = Math.min(inset, Math.floor(spaceX / 2));
  const padY = Math.min(inset, Math.floor(spaceY / 2));
  return { left: area.x + padX, right: area.x + spaceX - padX,
    top: area.y + padY, bottom: area.y + spaceY - padY };
}

const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
const keepInside = (point, limit) => ({
  x: clamp(point.x, limit.left, limit.right),
  y: clamp(point.y, limit.top, limit.bottom),
});
export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function nearestWorkArea(bounds, workAreas) {
  if (!isRect(bounds) || !Array.isArray(workAreas)) return;
  const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  let nearest;
  let bestDistance = Infinity;
  for (const area of workAreas) {
    if (!isRect(area) || area.width < bounds.width || area.height < bounds.height) continue;
    const edge = { left: area.x, right: area.x + area.width, top: area.y, bottom: area.y + area.height };
    const travel = distance(center, keepInside(center, edge));
    if (travel >= bestDistance) continue;
    nearest = area;
    bestDistance = travel;
  }
  return nearest;
}

export function parkPoint(bounds, area) {
  const limit = envelope(bounds, area);
  return { x: limit.right, y: limit.bottom };
}

export function waypoint(bounds, area, random = Math.random) {
  const limit = envelope(bounds, area);
  const start = keepInside(bounds, limit);
  let best = start;
  for (let attempt = 0; attempt < 5; attempt++) {
    const angle = random() * 2 * Math.PI;
    const range = 145 + random() * 165;
    const point = keepInside({ x: start.x + Math.cos(angle) * range, y: start.y + Math.sin(angle) * range }, limit);
    if (distance(point, start) >= 110) return point;
    if (distance(point, start) > distance(best, start)) best = point;
  }
  if (distance(best, start) >= 16) return best;
  return [
    { x: limit.left, y: limit.top }, { x: limit.left, y: limit.bottom },
    { x: limit.right, y: limit.top }, { x: limit.right, y: limit.bottom },
  ].reduce((farthest, point) => distance(point, start) > distance(farthest, start) ? point : farthest, best);
}

export function advancePoint(from, to, speed, elapsedMs) {
  const range = distance(from, to);
  if (!range) return to;
  const ratio = Math.min(1, speed * elapsedMs / 1000 / range);
  return { x: Math.round(from.x + (to.x - from.x) * ratio), y: Math.round(from.y + (to.y - from.y) * ratio) };
}
