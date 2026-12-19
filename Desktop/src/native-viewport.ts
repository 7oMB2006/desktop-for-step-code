import type { BrowserBounds } from './contracts';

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
