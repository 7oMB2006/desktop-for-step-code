import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';

type Drop = { id: string; after: boolean };
type Press = {
  id: string;
  pointerId: number;
  handle: HTMLButtonElement;
  startX: number;
  startY: number;
  x: number;
  y: number;
  dragging: boolean;
};
type Preview = { id: string; x: number; y: number; drop?: Drop };

function inside(rect: DOMRect, x: number, y: number) {
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
}

function pointToDrop(list: HTMLUListElement, id: string, x: number, y: number): Drop | undefined {
  if (!inside(list.getBoundingClientRect(), x, y)) return;
  const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-sort-id]');
  const target = row?.dataset.sortId;
  if (!row || row.parentElement !== list || !target || target === id) return;
  const bounds = row.getBoundingClientRect();
  return { id: target, after: y >= bounds.top + bounds.height / 2 };
}

export function useRightRailReorder(enabled: boolean, canMove: ReadonlySet<string>,
  onMove: (id: string, target: string, after: boolean) => void) {
  const list = useRef<HTMLUListElement>(null);
  const press = useRef<Press>(null);
  const frame = useRef(0);
  const [pressed, setPressed] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);

  const cancel = useCallback(() => {
    const current = press.current;
    if (!current) return false;
    press.current = null;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (current.handle.hasPointerCapture(current.pointerId)) current.handle.releasePointerCapture(current.pointerId);
    setPressed(false);
    setPreview(null);
    return true;
  }, []);

  useLayoutEffect(() => {
    if (press.current && (!enabled || !canMove.has(press.current.id))) cancel();
  }, [enabled, canMove, cancel]);
  useLayoutEffect(() => {
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('blur', cancel);
      cancel();
    };
  }, [cancel]);

  function updatePreview(current: Press) {
    const element = list.current;
    if (!element) return;
    const drop = pointToDrop(element, current.id, current.x, current.y);
    setPreview(previous => previous?.id === current.id && previous.x === current.x && previous.y === current.y
      && previous.drop?.id === drop?.id && previous.drop?.after === drop?.after
      ? previous : { id: current.id, x: current.x, y: current.y, drop });
  }

  function autoScroll() {
    const element = list.current, current = press.current;
    if (!element || !current?.dragging) return;
    const bounds = element.getBoundingClientRect();
    if (inside(bounds, current.x, current.y)) {
      const edge = Math.min(28, bounds.height / 4);
      const velocity = current.y < bounds.top + edge ? -7 : current.y > bounds.bottom - edge ? 7 : 0;
      if (velocity) {
        const before = element.scrollTop;
        element.scrollTop += velocity;
        if (element.scrollTop !== before) updatePreview(current);
      }
    }
    frame.current = requestAnimationFrame(autoScroll);
  }

  function start(id: string, event: PointerEvent<HTMLButtonElement>) {
    if (!enabled || !canMove.has(id) || press.current || event.button !== 0 || !event.isPrimary) return;
    const handle = event.currentTarget;
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
    press.current = {
      id, pointerId: event.pointerId, handle, startX: event.clientX, startY: event.clientY,
      x: event.clientX, y: event.clientY, dragging: false,
    };
    setPressed(true);
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const current = press.current;
    if (!current || current.pointerId !== event.pointerId) return;
    current.x = event.clientX;
    current.y = event.clientY;
    if (!current.dragging) {
      if (Math.hypot(current.x - current.startX, current.y - current.startY) < 4) return;
      current.dragging = true;
      frame.current = requestAnimationFrame(autoScroll);
    }
    updatePreview(current);
  }

  function finish(event: PointerEvent<HTMLButtonElement>) {
    const current = press.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const target = current.dragging && list.current
      ? pointToDrop(list.current, current.id, event.clientX, event.clientY) : undefined;
    cancel();
    if (enabled && target && canMove.has(current.id) && canMove.has(target.id))
      onMove(current.id, target.id, target.after);
  }

  function cancelPointer(event: PointerEvent<HTMLButtonElement>) {
    if (press.current?.pointerId === event.pointerId) cancel();
  }

  return { list, pressed, preview, start, move, finish, cancel, cancelPointer };
}
