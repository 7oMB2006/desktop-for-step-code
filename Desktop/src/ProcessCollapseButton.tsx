import { useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { DisclosureChevron } from './DisclosureChevron';

const activeCollapses = new WeakMap<Element, () => void>();

export function cancelProcessCollapse(viewport: Element | null) {
  if (viewport) activeCollapses.get(viewport)?.();
}

function followingProse(group: Element) {
  const slot = group.parentElement?.parentElement;
  const start = slot?.classList.contains('turn-process-slot') ? slot : group;
  for (let next = start.nextElementSibling; next; next = next.nextElementSibling) {
    if (!next.matches('.response-prose:not([data-folded])')) continue;
    const text = next.querySelector('.response-text') ?? next;
    if (text.getBoundingClientRect().height > 0) return text;
  }
}

export function ProcessCollapseButton({ id, language, collapse, onStart, onFinish }: {
  id: string; language: 'zh' | 'en'; collapse: () => void; onStart?: () => void; onFinish?: () => void;
}) {
  const stop = useRef<(notify?: boolean) => void>(undefined);
  useLayoutEffect(() => () => stop.current?.(false), []);

  function close(button: HTMLButtonElement) {
    const document = button.ownerDocument;
    const panel = document.getElementById(id);
    const header = panel?.previousElementSibling;
    const group = panel?.parentElement;
    if (!panel || !group || !(header instanceof HTMLButtonElement)) return;

    const scroller = button.closest<HTMLElement>('.conversation, .fulltext-history, .settings-content')
      ?? document.scrollingElement;
    cancelProcessCollapse(scroller);
    onStart?.();
    header.focus({ preventScroll: true });
    const height = panel.getBoundingClientRect().height;
    if (!scroller || !height) {
      collapse();
      return;
    }

    const viewport = scroller;
    const rootScroll = viewport === document.scrollingElement;
    const viewportTop = () => rootScroll ? 0 : viewport.getBoundingClientRect().top + viewport.clientTop;
    const prose = followingProse(group);
    const proseOffset = prose ? prose.getBoundingClientRect().top - viewportTop() : -1;
    const preserveProse = proseOffset >= 0 && proseOffset < viewport.clientHeight;
    const startTop = viewport.scrollTop;
    const headerDelta = Math.min(0, header.getBoundingClientRect().top - viewportTop() - 12);
    let expectedTop = startTop;

    const input = new AbortController();
    const resize = new ResizeObserver(adjustScroll);
    const timeout = setTimeout(finish, 500);
    function finish(notify = true) {
      if (activeCollapses.get(viewport) !== finish) return;
      clearTimeout(timeout);
      resize.disconnect();
      input.abort();
      activeCollapses.delete(viewport);
      viewport.removeAttribute('data-process-collapse-scroll');
      stop.current = undefined;
      if (notify) onFinish?.();
    }
    function adjustScroll() {
      if (!panel?.inert || !viewport.isConnected) return finish();
      const remaining = panel.getBoundingClientRect().height;
      // Match the shared disclosure's changing height before the viewport paints.
      viewport.scrollTop = preserveProse && prose?.isConnected
        ? viewport.scrollTop + prose.getBoundingClientRect().top - viewportTop() - proseOffset
        : startTop + headerDelta * Math.max(0, Math.min(1, 1 - remaining / height));
      expectedTop = viewport.scrollTop;
      if (remaining === 0) finish();
    }
    stop.current = finish;
    activeCollapses.set(viewport, finish);
    viewport.setAttribute('data-process-collapse-scroll', '');
    const listen = { capture: true, passive: true, signal: input.signal };
    for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown', 'visibilitychange'])
      document.addEventListener(type, () => finish(), listen);
    (rootScroll ? document : viewport).addEventListener('scroll', () => {
      const clamped = Math.max(0, Math.min(expectedTop, viewport.scrollHeight - viewport.clientHeight));
      if (Math.abs(viewport.scrollTop - clamped) > 2) finish();
    }, { passive: true, signal: input.signal });
    resize.observe(panel);
    flushSync(collapse);
    // Reduced motion reaches the final height without a transition event.
    adjustScroll();
  }

  return <div className="tool-group-footer">
    <button type="button" className="tool-group-collapse" aria-controls={id} onClick={event => close(event.currentTarget)}>
      <DisclosureChevron/><span>{language === 'zh' ? '收起过程' : 'Collapse process'}</span>
    </button>
  </div>;
}
