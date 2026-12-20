import { useLayoutEffect, useState } from 'react';
import type { BrowserBounds } from './contracts';

// Only non-modal surfaces participate. Modal backdrops must block the whole page.
const floatingSurfaces = ['live-turn-popover', 'queue-popover', 'new-session-project-picker',
  'window-menu-popover', 'sidebar-context', 'app-menu', 'plugin-status-popover'];

export function useNativePanelOverlap(active: boolean) {
  const [overlap, setOverlap] = useState(false);
  useLayoutEffect(() => {
    if (!active) { setOverlap(false); return; }
    // Live collections follow menu replacement and portals without scanning the
    // conversation on each frame. Anchors can move without changing size.
    const panels = document.getElementsByClassName('right-webcontent-viewport');
    const surfaces = floatingSurfaces.map(name => document.getElementsByClassName(name));
    let frame = 0;
    let previous = false;
    const measure = () => {
      const panel = Array.from(panels).find(node => node.closest('.right-webcontent-track.is-open:not(.is-replaced)'));
      const page = panel?.getBoundingClientRect();
      const next = Boolean(page?.width && page.height && surfaces.some(group => Array.from(group).some(node => {
        if (node.getAttribute('aria-hidden') === 'true' || node.matches('[popover]:not(:popover-open)')) return false;
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && box.left < page.right && box.right > page.left
          && box.top < page.bottom && box.bottom > page.top;
      })));
      if (next !== previous) setOverlap(previous = next);
      frame = requestAnimationFrame(measure);
    };
    measure();
    return () => cancelAnimationFrame(frame);
  }, [active]);
  return active && overlap;
}

// Measure after layout, including drag writes made in the current animation frame.
export function observeNativeViewport(element: HTMLElement, layout: (bounds: BrowserBounds | null) => void) {
  const shell = element.parentElement;
  let last: BrowserBounds | null | undefined;
  let frame = 0;
  const measure = () => {
    const rect = element.getBoundingClientRect();
    const x = Math.round(rect.left), y = Math.round(rect.top);
    const width = Math.round(rect.right) - x, height = Math.round(rect.bottom) - y;
    if (width < 1 || height < 1) {
      if (last !== null) layout(last = null);
    } else if (!last || last.x !== x || last.y !== y || last.width !== width || last.height !== height) {
      layout(last = { x, y, width, height });
    }
  };
  // Translation changes position without triggering ResizeObserver.
  const follow = () => { measure(); frame = requestAnimationFrame(follow); };
  const motion = (event: TransitionEvent) => {
    if (event.target !== shell || event.propertyName !== 'transform') return;
    cancelAnimationFrame(frame);
    frame = event.type === 'transitionrun' ? requestAnimationFrame(follow) : 0;
    measure();
  };
  const observer = new ResizeObserver(measure);
  observer.observe(element);
  shell?.addEventListener('transitionrun', motion);
  shell?.addEventListener('transitionend', motion);
  shell?.addEventListener('transitioncancel', motion);
  window.addEventListener('resize', measure);
  measure();
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    shell?.removeEventListener('transitionrun', motion);
    shell?.removeEventListener('transitionend', motion);
    shell?.removeEventListener('transitioncancel', motion);
    window.removeEventListener('resize', measure);
    layout(null);
  };
}
