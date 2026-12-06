import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, MessageCircleQuestion, PencilLine, X } from 'lucide-react';
import { fencedSelection, MAX_QUOTE_LENGTH, MAX_ANNOTATION_LENGTH, type ChatQuote } from './chat-quotes';
import { selectionMarkdown } from './selection-markdown';
import { setTextHighlight } from './text-highlights';

type Selected = { quote: ChatQuote; range: Range };
type Props = {
  root: RefObject<HTMLDivElement | null>;
  scope: string;
  language: 'zh' | 'en';
  enabled: boolean;
  quoteOnly?: boolean;
  keyboardAccess?: boolean;
  onQuote: (quote: ChatQuote) => boolean;
  onBtw?: (quote: ChatQuote) => boolean;
  btwDisabled?: boolean;
  onError: (message: string) => void;
  focusComposer?: () => void;
};

function closest(node: Node, selector: string) {
  return (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(selector);
}

function capture(root: HTMLElement): Selected | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const article = closest(range.startContainer, '.message');
  if (!article || !root.contains(article) || closest(range.endContainer, '.message') !== article) return null;
  // Only message prose is quotable; exclude thinking, controls and tool payloads.
  const blocks = [...article.querySelectorAll<HTMLElement>('.response-text, .user > .message-body')];
  const first = blocks.find(block => block.contains(range.startContainer));
  const last = blocks.find(block => block.contains(range.endContainer));
  if (!first || first !== last) return null;
  const fragment = range.cloneContents();
  if (closest(range.startContainer, '.code-header, [data-nonquotable]') || closest(range.endContainer, '.code-header, [data-nonquotable]')
    || fragment.querySelector('.process-tool, .thinking, .message-actions, [data-nonquotable]')) return null;
  const text = selection.toString().trim();
  if (!text || text.length > MAX_QUOTE_LENGTH) return null;
  const index = Number(closest(range.startContainer, '[data-message-index]')?.dataset.messageIndex);
  if (!Number.isInteger(index)) return null;
  const prefix = range.cloneRange();
  prefix.selectNodeContents(first);
  prefix.setEnd(range.startContainer, range.startOffset);
  const code = closest(range.startContainer, 'pre code');
  const inCode = code && code === closest(range.endContainer, 'pre code');
  const language = inCode ? /language-([\w+#.-]+)/.exec(code.className)?.[1] ?? '' : '';
  const startOffset = prefix.toString().length;
  return {
    range: range.cloneRange(),
    quote: {
      id: crypto.randomUUID(), messageIndex: index,
      entryId: closest(range.startContainer, '[data-message-entry-id]')?.dataset.messageEntryId,
      role: article.classList.contains('user') ? 'user' : 'assistant',
      text, markdown: inCode ? fencedSelection(selection.toString(), language) : selectionMarkdown(fragment, text),
      startOffset, endOffset: startOffset + range.toString().length, sourceText: range.toString(),
      blockIndex: blocks.indexOf(first),
    },
  };
}

export function SelectionToolbar({ root, scope, language, enabled, quoteOnly, keyboardAccess, onQuote, onBtw, btwDisabled, onError, focusComposer }: Props) {
  const [selected, setSelected] = useState<Selected | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [annotating, setAnnotating] = useState(false);
  const [annotation, setAnnotation] = useState('');
  const menu = useRef<HTMLDivElement>(null);
  const sourceFocus = useRef<HTMLElement | null>(null);
  const annotateButton = useRef<HTMLButtonElement>(null);
  const focusAction = useRef<'first' | 'annotate' | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const zh = language === 'zh';

  useEffect(() => { setSelected(null); setPosition(null); setAnnotating(false); setAnnotation(''); }, [scope, enabled]);
  useEffect(() => {
    let dragPointer: number | null = null;
    const update = () => {
      if (dragPointer !== null || menu.current?.contains(document.activeElement)) return;
      const next = root.current && enabled ? capture(root.current) : null;
      if (keyboardAccess) sourceFocus.current = next ? closest(next.range.startContainer, '.message-body[tabindex]') ?? null : null;
      setSelected(next);
      setCopied(false);
      setAnnotating(false);
      setAnnotation('');
    };
    const down = (event: PointerEvent) => {
      if (menu.current?.contains(event.target as Node)) return;
      // Native touch selection can change the range without a matching pointerup.
      if (event.pointerType !== 'touch' && event.button === 0) dragPointer = event.pointerId;
      setSelected(null);
    };
    const release = (event: PointerEvent) => {
      if (dragPointer === event.pointerId) dragPointer = null;
    };
    const up = (event: PointerEvent) => {
      release(event);
      if (event.pointerType !== 'touch' && !menu.current?.contains(event.target as Node)) update();
    };
    const key = (event: KeyboardEvent) => {
      if (!enabled || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        if (keyboardAccess && menu.current?.contains(document.activeElement)) sourceFocus.current?.focus({ preventScroll: true });
        setSelected(null); window.getSelection()?.removeAllRanges();
      }
      if (!keyboardAccess || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return;
      const host = root.current;
      const source = document.activeElement;
      if (!(source instanceof HTMLElement) || !host?.contains(source)) return;
      const next = capture(host);
      if (!next) return;
      event.preventDefault();
      sourceFocus.current = source;
      focusAction.current = 'first';
      setSelected(next); setAnnotating(false); setAnnotation(''); setCopied(false);
    };
    const blur = () => { dragPointer = null; setSelected(null); };
    document.addEventListener('selectionchange', update);
    document.addEventListener('pointerdown', down);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', release);
    document.addEventListener('keydown', key);
    window.addEventListener('blur', blur);
    return () => {
      document.removeEventListener('selectionchange', update);
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', release);
      document.removeEventListener('keydown', key);
      window.removeEventListener('blur', blur);
    };
  }, [root, enabled, keyboardAccess]);
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  useEffect(() => {
    if (!annotating || !selected || !('highlights' in CSS)) return;
    return setTextHighlight('quote-annotation-selection', new Highlight(selected.range));
  }, [annotating, selected]);

  useLayoutEffect(() => {
    if (!selected) { setPosition(null); return; }
    const place = () => {
      const viewport = root.current?.closest('[data-quote-viewport], .conversation')?.getBoundingClientRect();
      const box = menu.current?.getBoundingClientRect();
      if (!viewport || !box || !selected.range.startContainer.isConnected) { setPosition(null); return; }
      const rects = [...selected.range.getClientRects()].filter(rect =>
        rect.width > 0 && rect.bottom > viewport.top && rect.top < viewport.bottom);
      if (!rects.length) { setPosition(null); return; }
      const rect = rects[0];
      const minLeft = Math.max(8, viewport.left + 8);
      const maxLeft = Math.min(innerWidth - 8, viewport.right - 8) - box.width;
      const left = Math.max(minLeft, Math.min(maxLeft, rect.left + Math.min(rect.width, 260) / 2 - box.width / 2));
      const above = rect.top - box.height - 9;
      const top = above >= viewport.top + 8 ? above : Math.min(viewport.bottom - box.height - 8, rect.bottom + 9);
      setPosition({ left, top });
    };
    place();
    document.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    const observer = new ResizeObserver(place);
    if (root.current) observer.observe(root.current);
    if (menu.current) observer.observe(menu.current);
    return () => {
      document.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      observer.disconnect();
    };
  }, [selected, root, language, annotating]);

  useLayoutEffect(() => {
    if (!position || annotating || !focusAction.current) return;
    const target = focusAction.current === 'annotate' ? annotateButton.current : menu.current?.querySelector('button');
    focusAction.current = null;
    target?.focus({ preventScroll: true });
  }, [position, annotating]);
  const cancelAnnotation = () => {
    if (keyboardAccess && menu.current?.contains(document.activeElement)) focusAction.current = 'annotate';
    setAnnotating(false); setAnnotation('');
  };
  const add = (comment = '') => {
    if (!selected || !onQuote({ ...selected.quote, ...(comment.trim() ? { annotation: comment.trim() } : {}) })) return;
    setSelected(null);
    setAnnotating(false); setAnnotation('');
    window.getSelection()?.removeAllRanges();
    if (focusComposer) focusComposer();
    else document.querySelector<HTMLElement>('.composer > .composer-input')?.focus({ preventScroll: true });
  };
  const copy = async () => {
    if (!selected) return;
    try {
      if (window.desktop) await window.desktop.copyText(selected.quote.text);
      else if (navigator.clipboard) await navigator.clipboard.writeText(selected.quote.text);
      else throw new Error(zh ? '此页面无法访问剪贴板' : 'Clipboard access is unavailable on this page');
      setCopied(true);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1500);
    } catch (error) { setCopied(false); onError(String(error instanceof Error ? error.message : error)); }
  };
  return createPortal(selected && enabled ? <div ref={menu} className="selection-toolbar" role="toolbar"
    aria-label={zh ? '选中文字' : 'Selected text'}
    style={{ left: position?.left ?? 0, top: position?.top ?? 0, visibility: position ? 'visible' : 'hidden' }}
    onMouseDown={event => { if (!(event.target instanceof HTMLTextAreaElement)) event.preventDefault(); }}>
    {annotating ? <div className="selection-annotation">
      <textarea autoFocus rows={3} maxLength={MAX_ANNOTATION_LENGTH} value={annotation}
        aria-label={zh ? '选段批注' : 'Selection annotation'} placeholder={zh ? '对这段话添加批注…' : 'Annotate this excerpt…'}
        onChange={event => setAnnotation(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); if (annotation.trim()) add(annotation); }
          if (event.key === 'Escape') { event.stopPropagation(); cancelAnnotation(); }
        }}/>
      <div className="selection-annotation-actions">
        <button type="button" aria-label={zh ? '取消批注' : 'Cancel annotation'} onClick={cancelAnnotation}><X size={15}/></button>
        <button type="button" disabled={!annotation.trim()} aria-label={zh ? '添加批注' : 'Add annotation'}
          onClick={() => add(annotation)}><Check size={15}/></button>
      </div>
    </div> : <>
    <button type="button" onClick={() => add()}>{zh ? '引用' : 'Quote'}</button>
    {!quoteOnly && <>
      {onBtw && <button type="button" disabled={btwDisabled} onClick={() => {
        if (!selected || !onBtw(selected.quote)) return;
        setSelected(null);
        window.getSelection()?.removeAllRanges();
      }}><MessageCircleQuestion size={16}/>{zh ? '旁问' : 'Ask in side'}</button>}
      <button ref={annotateButton} type="button" onClick={() => setAnnotating(true)}><PencilLine size={16}/>{zh ? '批注' : 'Annotate'}</button>
      <span className="selection-toolbar-divider"/>
      <button type="button" onClick={() => void copy()} aria-label={zh ? '复制选段' : 'Copy selection'}
        data-tooltip={zh ? '复制选段' : 'Copy selection'}>{copied ? <Check size={15}/> : <Copy size={15}/>}</button>
    </>}
    </>}
  </div> : null, document.body);
}
