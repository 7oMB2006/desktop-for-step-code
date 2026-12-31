import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { ConversationEntry } from './conversation-presentation';
import type { ReadingPosition } from './session-reading';

const overscan = 4;
const edgeRows = 8;
const windows = new WeakMap<HTMLElement, (index: number) => boolean>();
type Range = { start: number; end: number };
type Slot = { index: number; entryId?: string; height: number };
type Pin = { entryId?: string; index: number };
type FocusEdge = 'previous' | 'next';
type TranscriptFocus = { ordinal: number; edge?: FocusEdge };

/** Keep message geometry available to the ruler and reading restore even before the body is rendered. */
export function transcriptSlots(entries: readonly ConversationEntry[], messageCount: number): Slot[] | undefined {
  if (entries.length < 80 && messageCount < 256) {
    let weight = 0;
    for (const entry of entries) {
      for (const { message } of entry.type === 'user' ? [entry.item] : entry.items) {
        if (message.role === 'toolResult') continue;
        weight += typeof message.content === 'string' ? Math.min(32_768, message.content.length)
          : message.content?.reduce((sum, block) => sum + 320 + Math.min(32_768, block.text?.length ?? 0), 0) ?? 0;
      }
      if (weight >= 192_000) break;
    }
    if (weight < 192_000) return;
  }
  return entries.map(entry => {
    if (entry.type === 'user') {
      const { index, message } = entry.item;
      const chars = typeof message.content === 'string' ? message.content.length
        : message.content?.reduce((sum, block) => sum + (block.text?.length ?? (block.type === 'image' ? 900 : 0)), 0) ?? 0;
      return { index, entryId: message.entryId, height: 56 + Math.min(450, Math.ceil(chars / 72) * 22) };
    }
    let height = 52;
    for (const { message } of entry.items) {
      if (message.role === 'toolResult') continue;
      if (typeof message.content === 'string') height += textHeight(message.content);
      else for (const block of message.content ?? []) height += block.type === 'text' ? textHeight(block.text ?? '')
        : block.type === 'image' ? 220 : message.desktopImported ? 10 : 24;
      if (height >= 2600) break;
    }
    return { index: entry.index, entryId: entry.items[0]?.message.entryId, height: Math.min(2600, height) };
  });
}

function textHeight(text: string) {
  return Math.min(520, Math.ceil(text.length / 84) * 22);
}

function firstMatching(count: number, predicate: (index: number) => boolean) {
  let first = 0, end = count;
  while (first < end) {
    const middle = (first + end) >>> 1;
    if (predicate(middle)) end = middle;
    else first = middle + 1;
  }
  return first;
}

export function transcriptSlot(slots: readonly Slot[], index: number) {
  return firstMatching(slots.length, ordinal => slots[ordinal].index > index) - 1;
}

export function mountTranscriptMessage(viewport: HTMLElement | null, index: number): boolean {
  return viewport ? windows.get(viewport)?.(index) ?? false : false;
}

export function useTranscriptWindow(viewportRef: RefObject<HTMLElement | null> | undefined, slots: readonly Slot[] | undefined,
  anchor: ReadingPosition['anchor'], startAt: 'start' | 'end') {
  const [range, setRange] = useState<Range>();
  const [focus, setFocus] = useState<TranscriptFocus>();
  const [selection, setSelection] = useState<Set<number>>();
  const [revealed, setRevealed] = useState<Pin>();
  const adjustment = useRef<{ node: HTMLElement; offset: number; scrollTop: number } | undefined>(undefined);
  const count = slots?.length ?? 0;
  const anchorSlot = anchor && slots ? anchor.entryId
    ? slots.findIndex(slot => slot.entryId === anchor.entryId) : slots.findIndex(slot => slot.index === anchor.index) : -1;
  const initial = anchorSlot >= 0 ? { start: Math.max(0, anchorSlot - overscan), end: Math.min(count, anchorSlot + edgeRows) }
    : startAt === 'end' ? { start: Math.max(0, count - edgeRows), end: count } : { start: 0, end: Math.min(count, edgeRows) };
  const current = range && range.start < count ? range : initial;

  useLayoutEffect(() => {
    const viewport = viewportRef?.current, position = adjustment.current;
    adjustment.current = undefined;
    if (!viewport || !position?.node.isConnected || Math.abs(viewport.scrollTop - position.scrollTop) > 2) return;
    const displacement = position.node.getBoundingClientRect().top - viewport.getBoundingClientRect().top - position.offset;
    if (Math.abs(displacement) > 1) viewport.scrollTop += displacement;
  }, [range, viewportRef]);

  useEffect(() => {
    const viewport = viewportRef?.current;
    const host = viewport?.querySelector<HTMLElement>(':scope > .messages');
    if (!viewport || !host || !count) return;
    const doc = host.ownerDocument;
    let frame = 0;
    let planned = current;
    const row = (ordinal: number) => host.children[ordinal] as HTMLElement | undefined;
    const ordinalAt = (node: Node | null) => {
      const element = node instanceof Element ? node : node?.parentElement;
      const article = element?.closest<HTMLElement>('article[data-transcript-slot]');
      return article?.parentElement === host ? Number(article.dataset.transcriptSlot) : undefined;
    };
    const measure = () => {
      frame = 0;
      if (!viewport.clientHeight || row(count - 1)?.dataset.transcriptSlot !== String(count - 1)) return;
      const bounds = viewport.getBoundingClientRect();
      const first = firstMatching(count, index => row(index)!.getBoundingClientRect().bottom > bounds.top);
      const past = firstMatching(count, index => row(index)!.getBoundingClientRect().top >= bounds.bottom);
      const next = { start: Math.max(0, first - overscan), end: Math.min(count, past + overscan) };
      if (next.start === planned.start && next.end === planned.end) return;
      // A newly measured row above the viewport can change the estimated offset.
      const anchorNode = row(first);
      if (anchorNode && viewport.scrollTop > 0 && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 1
        && !viewport.hasAttribute('data-layout-window')) {
        adjustment.current = { node: anchorNode, offset: anchorNode.getBoundingClientRect().top - bounds.top,
          scrollTop: viewport.scrollTop };
      }
      planned = next;
      setRange(next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const focusChanged = () => {
      const active = doc.activeElement;
      const ordinal = ordinalAt(active);
      const marker = active?.getAttribute('data-transcript-edge');
      const edge = marker === 'previous' || marker === 'next' ? marker : undefined;
      setFocus(previous => ordinal === undefined ? undefined
        : previous?.ordinal === ordinal && previous.edge === edge ? previous : { ordinal, edge });
    };
    const onFocusOut = () => queueMicrotask(focusChanged);
    const selectionChanged = () => {
      const value = doc.getSelection();
      const first = value && !value.isCollapsed ? ordinalAt(value.anchorNode) : undefined;
      const last = value && !value.isCollapsed ? ordinalAt(value.focusNode) : undefined;
      if (first === undefined || last === undefined) { setSelection(undefined); return; }
      const start = Math.min(first, last), end = Math.max(first, last);
      const next = new Set<number>();
      for (let ordinal = start; ordinal <= end; ordinal++) {
        if (row(ordinal)?.hasAttribute('data-history-placeholder') === false) next.add(ordinal);
      }
      setSelection(previous => previous?.size === next.size && [...next].every(ordinal => previous.has(ordinal)) ? previous : next);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(host);
    observer.observe(viewport);
    viewport.addEventListener('scroll', schedule, { passive: true });
    host.addEventListener('focusin', focusChanged);
    host.addEventListener('focusout', onFocusOut);
    doc.addEventListener('selectionchange', selectionChanged);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      viewport.removeEventListener('scroll', schedule);
      host.removeEventListener('focusin', focusChanged);
      host.removeEventListener('focusout', onFocusOut);
      doc.removeEventListener('selectionchange', selectionChanged);
    };
  }, [count, viewportRef]);

  useEffect(() => {
    const viewport = viewportRef?.current;
    if (!viewport || !slots?.length) return;
    const reveal = (messageIndex: number) => {
      if (messageIndex < 0) return false;
      const ordinal = transcriptSlot(slots, messageIndex);
      const shell = viewport.querySelector(':scope > .messages')?.children[ordinal];
      if (!shell?.hasAttribute('data-history-placeholder')) return false;
      const { index, entryId } = slots[ordinal];
      flushSync(() => setRevealed({ index, entryId }));
      return true;
    };
    windows.set(viewport, reveal);
    return () => { if (windows.get(viewport) === reveal) windows.delete(viewport); };
  }, [slots, viewportRef]);

  return {
    visible(ordinal: number) {
      if (!slots) return true;
      const slot = slots[ordinal];
      return ordinal >= count - 2 || ordinal === anchorSlot || ordinal === focus?.ordinal
        || ordinal >= current.start && ordinal < current.end
        || Boolean(selection?.has(ordinal))
        || Boolean(revealed && (revealed.entryId ? revealed.entryId === slot.entryId : revealed.index === slot.index));
    },
    focusEdge(ordinal: number): FocusEdge | undefined {
      return ordinal + 1 === current.start ? 'previous' : ordinal === current.end ? 'next' : undefined;
    },
    enterFrom(ordinal: number): FocusEdge | undefined {
      return ordinal === focus?.ordinal ? focus.edge : undefined;
    },
  };
}

export const TranscriptArticle = memo(function TranscriptArticle({ index, entryId, ordinal, user, active, arriving, sender,
  estimatedHeight, visible, focusEdge, enterFrom, language, children }: {
  index: number; entryId?: string; ordinal: number; user?: boolean; active?: boolean; arriving?: boolean;
  sender?: import('./contracts').SessionSignature;
  estimatedHeight?: number; visible: boolean; focusEdge?: FocusEdge; enterFrom?: FocusEdge;
  language: 'zh' | 'en'; children?: ReactNode;
}) {
  const article = useRef<HTMLElement>(null);
  const height = useRef<number | undefined>(undefined);
  const played = useRef(false);
  useLayoutEffect(() => {
    const node = article.current;
    if (!node || !visible || estimatedHeight === undefined) return;
    const observer = new ResizeObserver(([size]) => {
      if (size.contentRect.width > 0) height.current = size.borderBoxSize[0]?.blockSize ?? size.contentRect.height;
    });
    observer.observe(node, { box: 'border-box' });
    return () => observer.disconnect();
  }, [visible, estimatedHeight]);
  useLayoutEffect(() => {
    const node = article.current;
    if (!visible || !enterFrom || !node || node.ownerDocument.activeElement !== node) return;
    const stops = [...node.querySelectorAll<HTMLElement>('a[href], button, summary, input, select, textarea, [tabindex]')]
      .filter(element => !element.matches(':disabled') && element.tabIndex >= 0
        && !element.closest('[inert]') && element.getClientRects().length > 0);
    (enterFrom === 'previous' ? stops.at(-1) : stops[0])?.focus();
  }, [visible, enterFrom]);
  useLayoutEffect(() => {
    if (!arriving || played.current) return;
    played.current = true;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const animation = article.current?.animate(
      [{ opacity: .45, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' }],
      { id: 'user-arrival', duration: 160, easing: 'cubic-bezier(.215, .61, .355, 1)' },
    );
    return () => animation?.cancel();
  }, [arriving]);
  const edge = !visible ? focusEdge : undefined;
  const label = language === 'zh' ? '\u4f1a\u8bdd\u6d88\u606f' : 'Conversation message';
  return <article ref={article} className={`message ${user ? sender ? 'user worker-request' : 'user' : `assistant${active ? ' response-active' : ''}`}`}
    data-border={sender?.border}
    data-message-index={index} data-message-entry-id={user ? entryId : undefined}
    data-transcript-slot={estimatedHeight === undefined ? undefined : ordinal}
    data-history-placeholder={!visible || undefined}
    data-transcript-edge={edge}
    style={visible ? sender?.color ? { '--worker-color': sender.color } as React.CSSProperties : undefined : { height: height.current ?? estimatedHeight }}
    tabIndex={edge ? 0 : enterFrom ? -1 : undefined} aria-label={edge ? label : undefined}
    aria-hidden={!visible && !edge || undefined}>
    {children}
  </article>;
});
