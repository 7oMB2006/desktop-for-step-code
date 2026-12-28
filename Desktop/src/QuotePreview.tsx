import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { LocateFixed, PencilLine, X } from 'lucide-react';
import { MAX_ANNOTATION_LENGTH, quoteDiagramKind, type ChatQuote } from './chat-quotes';
import { ScrollThumb } from './ConversationScrollThumb';
import { ComposerReferenceChip } from './ComposerContextBar';
import { mermaidDiagnosticText } from './mermaid-diagnostics';

function QuoteItem({ quote, index, language, remove, reveal, annotate, highlight, sourceIcon }: {
  quote: ChatQuote; index: number; language: 'zh' | 'en';
  remove: () => void; reveal: () => void;
  annotate: (text: string) => void;
  highlight?: (active: boolean) => void;
  sourceIcon?: boolean;
}) {
  const zh = language === 'zh';
  const annotated = quote.annotation !== undefined;
  const name = annotated ? (zh ? '批注' : 'Annotation') : (zh ? '引用' : 'Quote');
  const diagnostic = quote.diagramFailure && mermaidDiagnosticText(quote.diagramFailure, quote.diagramSyntax, language);
  const scroll = useRef<HTMLDivElement>(null);
  const scrollId = useId();
  return <div className="composer-quote" data-source-range={`${quote.messageIndex}:${quote.blockIndex ?? 0}:${quote.startOffset}:${quote.endOffset}`}
    onMouseEnter={() => highlight?.(true)} onMouseLeave={() => highlight?.(false)}
    onFocusCapture={() => highlight?.(true)} onBlurCapture={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) highlight?.(false);
    }}>
    <button type="button" className="quote-number" onClick={reveal}
      aria-label={zh ? `查看${name} ${index + 1} 的原文` : `Show source of ${name.toLowerCase()} ${index + 1}`}
      data-tooltip={zh ? '查看原文' : 'Show source'}>{sourceIcon ? <LocateFixed size={16}/> : `${index + 1}.`}</button>
    <div ref={scroll} id={scrollId} className="quote-excerpt" tabIndex={0}
      role="region" aria-label={`${name} ${index + 1}`}>
      <div className="quote-excerpt-content">
        {quote.diagramIndex !== undefined && <div className="quote-diagram-meta">
          {quoteDiagramKind(quote) === 'svg' ? 'SVG' : 'Mermaid'}{diagnostic && `: ${diagnostic.summary}`}</div>}
        {diagnostic && diagnostic.hint && <div className="mermaid-diagnostic-hint">{diagnostic.hint}</div>}
        {quote.text}
      </div>
    </div>
    <div className="quote-controls">
      <button type="button" className="icon-button" aria-label={zh ? `移除${name} ${index + 1}` : `Remove ${name.toLowerCase()} ${index + 1}`}
        data-tooltip={zh ? `移除${name}` : `Remove ${name.toLowerCase()}`} onClick={remove}><X size={14}/></button>
      <ScrollThumb scrollRef={scroll} language={language} sessionId={quote.id} messageCount={quote.text.length}
        scrollId={scrollId} label={zh ? `引用 ${index + 1} 滚动` : `Scroll quote ${index + 1}`}
        className="quote-scroll-track" contentSelector=".quote-excerpt-content" compact/>
    </div>
    {annotated && <label className="quote-annotation-editor">
      <span><PencilLine size={15}/>{zh ? '批注' : 'Annotation'}</span>
      <textarea aria-label={zh ? `批注 ${index + 1} 内容` : `Annotation ${index + 1} text`}
        placeholder={zh ? '添加批注…' : 'Add an annotation…'} rows={2}
        maxLength={MAX_ANNOTATION_LENGTH} value={quote.annotation ?? ''}
        onChange={event => annotate(event.target.value)}/>
    </label>}
  </div>;
}

type QuotePreviewProps = {
  quotes: ChatQuote[]; language: 'zh' | 'en';
  inline?: boolean;
  active?: boolean;
  anchorBounds?: RefObject<HTMLElement | null>;
  sourceIcon?: boolean;
  hideSingleCount?: boolean;
  remove: (id: string) => void; reveal: (quote: ChatQuote) => void; clear: () => void;
  annotate: (id: string, text: string) => void;
  onHighlight?: (id: string | null) => void;
};

export function QuotePreview(props: QuotePreviewProps) {
  if (!props.quotes.length) return null;
  if (props.inline) return <div className="inline-quote-preview"
    aria-label={props.language === 'zh' ? '待发送引用与批注' : 'Pending quotes and annotations'}>
    {props.quotes.map((quote, index) => <QuoteItem key={quote.id} quote={quote} index={index} language={props.language}
      remove={() => props.remove(quote.id)} reveal={() => props.reveal(quote)}
      annotate={text => props.annotate(quote.id, text)}
      sourceIcon={props.sourceIcon}
      highlight={active => props.onHighlight?.(active ? quote.id : null)}/>)}
  </div>;
  return <div className="composer-quotes" aria-label={props.language === 'zh' ? '待发送引用与批注' : 'Pending quotes and annotations'}>
    <QuoteGroup {...props} quotes={props.quotes.filter(quote => quote.annotation === undefined)} annotated={false}/>
    <QuoteGroup {...props} quotes={props.quotes.filter(quote => quote.annotation !== undefined)} annotated/>
  </div>;
}

function QuoteGroup({ quotes, language, remove, reveal, annotate, onHighlight, annotated, anchorBounds, sourceIcon, hideSingleCount, active = true }: QuotePreviewProps & { annotated: boolean }) {
  const zh = language === 'zh';
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => { if (!quotes.length) { setOpen(false); setPosition(null); } }, [quotes.length]);
  useLayoutEffect(() => {
    if (!active && panel.current?.matches(':popover-open')) panel.current.hidePopover();
  }, [active]);
  useLayoutEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || !panel.current?.matches(':popover-open')) return;
      event.preventDefault(); event.stopPropagation();
      panel.current?.hidePopover(); anchor.current?.focus({ preventScroll: true });
    };
    document.addEventListener('keydown', escape, true);
    return () => document.removeEventListener('keydown', escape, true);
  }, [open]);
  useLayoutEffect(() => {
    if (!open) { setPosition(null); return; }
    const element = panel.current;
    if (!element) return;
    const place = () => {
      const trigger = anchor.current?.getBoundingClientRect();
      if (!trigger) return;
      const bounds = anchorBounds?.current?.getBoundingClientRect();
      if (bounds) {
        const leftEdge = Math.max(8, bounds.left + 8);
        const rightEdge = Math.min(innerWidth - 8, bounds.right - 8);
        // On short viewports, borrow a little header space before covering the trigger.
        const topEdge = Math.max(8, Math.min(bounds.top + 8, trigger.top - 128));
        element.style.maxWidth = `${Math.max(0, rightEdge - leftEdge)}px`;
        element.style.maxHeight = `${Math.min(320, Math.max(0, trigger.top - topEdge - 8))}px`;
        const box = element.getBoundingClientRect();
        setPosition({
          left: Math.max(leftEdge, Math.min(trigger.left, rightEdge - box.width)),
          top: trigger.top - box.height - 8,
        });
        return;
      }
      const box = element.getBoundingClientRect();
      const titlebar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--window-bar-height')) || 46;
      const left = Math.max(12, Math.min(trigger.left, innerWidth - box.width - 12));
      const above = trigger.top - box.height - 8;
      const top = above >= titlebar + 8 ? above
        : Math.max(titlebar + 8, Math.min(trigger.bottom + 8, innerHeight - box.height - 12));
      setPosition({ left, top });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    if (anchorBounds?.current) observer.observe(anchorBounds.current);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      element.style.removeProperty('max-width');
      element.style.removeProperty('max-height');
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
    };
  }, [anchorBounds, open]);
  if (!quotes.length) return null;
  const viewLabel = annotated ? (zh ? '查看批注' : 'View annotations') : (zh ? '查看引用' : 'View quotes');
  const clearLabel = annotated ? (zh ? '清空批注' : 'Clear annotations') : (zh ? '清空引用' : 'Clear quotes');
  const label = annotated ? (zh ? '批注' : 'Annotation') : (zh ? '引用' : 'Quote');
  const count = quotes.length;
  const chipLabel = hideSingleCount && count === 1 ? label
    : zh ? `${count} 条${label}` : `${count} ${label.toLowerCase()}${count === 1 ? '' : 's'}`;
  return <><ComposerReferenceChip className="quote-chip">
      <button ref={anchor} type="button" popoverTarget={id} aria-expanded={open} aria-controls={id}
        aria-label={viewLabel}>
        {annotated && <PencilLine size={15}/>}
        {chipLabel}</button>
      <button type="button" className="quote-clear" aria-label={clearLabel}
        data-tooltip={clearLabel} onClick={() => quotes.forEach(quote => remove(quote.id))}><X size={13}/></button>
    </ComposerReferenceChip>
  {createPortal(<div id={id} ref={panel} popover="auto" className="quote-popover"
    role="dialog" aria-label={annotated ? (zh ? '批注预览' : 'Annotation preview') : (zh ? '引用预览' : 'Quote preview')}
    onFocusCapture={event => {
      if (anchorBounds) event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }}
    onToggle={event => {
      const visible = event.currentTarget.matches(':popover-open');
      setOpen(visible); if (!visible) onHighlight?.(null);
    }}
    style={{ left: position?.left ?? 0, top: position?.top ?? 0, visibility: position ? 'visible' : 'hidden' }}>
    {quotes.map((quote, index) => <QuoteItem key={quote.id} quote={quote} index={index} language={language}
      annotate={text => annotate(quote.id, text)}
      sourceIcon={sourceIcon}
      highlight={active => onHighlight?.(active ? quote.id : null)}
      remove={() => remove(quote.id)} reveal={() => { panel.current?.hidePopover(); reveal(quote); }}/>)}
  </div>, document.body)}</>;
}
