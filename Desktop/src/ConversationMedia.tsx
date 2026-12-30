import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode, RefObject } from 'react';
import { CircleAlert, CodeXml, Maximize2, Quote, Workflow } from 'lucide-react';
import { MermaidRenderError, renderConversationMermaid, renderConversationSvg, standaloneDiagramUrl, type MermaidTheme, type RenderedDiagram } from './mermaid-renderer';
import { isMermaidFailure, mermaidDiagnosticText, parseMermaidSyntaxDetail, type MermaidFailure, type MermaidSyntaxDetail } from './mermaid-diagnostics';
import { fencedSelection, quoteDiagramKind, type ChatQuote } from './chat-quotes';
import { conversationImageReference, isConversationRasterUrl } from './conversation-media';
import type { SessionImageSelection } from './contracts';
import './conversation-media.css';

export type OpenConversationImage = (src: string, name: string, anchor: HTMLElement, kind?: 'diagram') => void;

type ImageProps = {
  language: 'zh' | 'en';
  openImage: OpenConversationImage;
};
export const ConversationImageScope = createContext<{ runtimeId: string; sessionId: string } | undefined>(undefined);
export const PrivateImageReader = createContext<((selection: SessionImageSelection) => Promise<string | null>) | undefined>(undefined);
export const ConversationDiagramQuote = createContext<((anchor: HTMLElement) => void) | undefined>(undefined);
export const diagramQuoteLabel = (language: ImageProps['language']) =>
  language === 'zh' ? '\u5f15\u7528\u8fd9\u5f20\u56fe\u8ffd\u95ee' : 'Quote this diagram';

const proseBlocks = '.response-text, .user > .message-body';
// Stored diagram indices predate SVG. Keep each language's ordinal independent.
const diagramBlocks = { mermaid: '[data-mermaid-source]', svg: '[data-svg-source]' };

export function captureDiagramQuote(root: HTMLElement | null, anchor: HTMLElement): ChatQuote | undefined {
  if (!root?.contains(anchor)) return;
  const diagram = anchor.closest<HTMLElement>('[data-mermaid-source], [data-svg-source]');
  const block = diagram?.closest<HTMLElement>(proseBlocks);
  const article = block?.closest('.message');
  const message = block?.closest<HTMLElement>('[data-message-index]');
  const kind = diagram?.dataset.svgSource !== undefined ? 'svg' : 'mermaid';
  const source = diagram?.dataset.svgSource ?? diagram?.dataset.mermaidSource;
  if (!diagram || !block || !article || !message || !source?.trim()) return;
  const diagnostic = diagram.querySelector<HTMLElement>('[data-mermaid-failure]')?.dataset;
  const failure = diagnostic?.mermaidFailure;
  const syntax = failure === 'syntax' && diagnostic?.mermaidLine
    ? parseMermaidSyntaxDetail({ line: Number(diagnostic.mermaidLine), hint: diagnostic.mermaidHint }, source) : undefined;
  const messageIndex = Number(message.dataset.messageIndex);
  const blockIndex = [...article.querySelectorAll(proseBlocks)].indexOf(block);
  const diagramIndex = [...block.querySelectorAll(diagramBlocks[kind])].indexOf(diagram);
  if (!Number.isSafeInteger(messageIndex) || messageIndex < 0 || blockIndex < 0 || diagramIndex < 0) return;
  return { id: crypto.randomUUID(), messageIndex, entryId: message.dataset.messageEntryId,
    role: article.classList.contains('user') ? 'user' : 'assistant', text: source,
    markdown: fencedSelection(source, kind), blockIndex, diagramIndex, startOffset: 0, endOffset: source.length,
    ...(isMermaidFailure(failure) ? { diagramFailure: failure } : {}), ...(syntax ? { diagramSyntax: syntax } : {}) };
}

export function findQuotedDiagram(message: HTMLElement, quote: ChatQuote) {
  if (quote.diagramIndex === undefined) return;
  const block = message.closest('.message')?.querySelectorAll<HTMLElement>(proseBlocks)[quote.blockIndex ?? 0];
  if (block?.closest('[data-message-index]') !== message) return;
  const diagram = block.querySelectorAll<HTMLElement>(diagramBlocks[quoteDiagramKind(quote)])[quote.diagramIndex];
  if ((diagram?.dataset.svgSource ?? diagram?.dataset.mermaidSource) === quote.text) return diagram;
}

export function useNearViewport(ref: RefObject<HTMLElement | null>, enabled = true) {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!enabled || near || !element) return;
    if (!window.IntersectionObserver) { setNear(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        setNear(true);
      }
    }, { root: element.closest('.conversation, [data-quote-viewport]'), rootMargin: '250px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, near, ref]);
  return near;
}

export function PreviewImage({ src, alt, reference, onError, openImage, language, diagram, eager }: ImageProps & {
  src: string; alt: string; reference?: string; onError?: () => void; diagram?: RenderedDiagram; eager?: boolean;
}) {
  const show = (anchor: HTMLElement) => diagram
    ? openImage(standaloneDiagramUrl(diagram), alt, anchor, 'diagram')
    : openImage(src, alt, anchor);
  return <img src={src} alt={alt} loading={diagram ? undefined : eager ? 'eager' : 'lazy'} decoding="async" role="button" tabIndex={0}
    width={diagram?.width} height={diagram?.height} draggable={diagram ? false : undefined}
    className={diagram ? 'message-mermaid-image previewable-image' : 'attachment previewable-image'}
    data-conversation-image-reference={reference} onError={onError}
    aria-label={`${language === 'zh' ? '\u9884\u89c8' : 'Preview'} ${alt}`}
    onClick={event => show(event.currentTarget)}
    onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!event.repeat) show(event.currentTarget);
    } }}/>;
}

let activeImageReads = 0;
const imageQueue: Array<() => void> = [];
function drainImageQueue() {
  while (activeImageReads < 2 && imageQueue.length) imageQueue.shift()!();
}

export function ConversationMarkdownImage({ reference, selection, alt, ...props }: ImageProps & {
  reference?: string; selection?: SessionImageSelection; alt?: string;
}) {
  const privateReader = useContext(PrivateImageReader);
  const liveScope = useContext(ConversationImageScope);
  const scope = privateReader ?? liveScope;
  const anchor = useRef<HTMLSpanElement>(null);
  const local = !!scope && (!!selection || (!privateReader && conversationImageReference(reference)));
  const key = selection ? JSON.stringify([selection.id, selection.index]) : reference;
  const near = useNearViewport(anchor, local);
  const [result, setResult] = useState<{ reference: string; scope: typeof scope; src: string | null }>();
  const current = result && result.scope === scope && result.reference === key ? result : undefined;
  const src = current?.src;
  const name = alt || (props.language === 'zh' ? '\u56fe\u7247' : 'Image');
  useEffect(() => {
    const bridge = window.desktop;
    const target = selection ?? reference;
    if (!scope || !target || !key || !local || !near || (typeof scope !== 'function' && !bridge?.conversationImage)) return;
    let disposed = false;
    let retries = 0, timer: ReturnType<typeof setTimeout> | undefined;
    const save = (src: string | null) => { if (!disposed) setResult({ reference: key, scope, src }); };
    const job = () => {
      if (disposed) return;
      activeImageReads++;
      const read = typeof scope === 'function' ? scope(selection!) : bridge!.conversationImage(scope.runtimeId, scope.sessionId, target);
      void read.then(value => save(value && (selection
        ? value.length <= 16 * 1024 * 1024 + 32 && /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z\d+/]+={0,2}$/.test(value)
        : isConversationRasterUrl(value)) ? value : null), error => {
          if (!disposed && privateReader && /worker:busy\b/.test(String(error)) && retries < 4) {
            timer = setTimeout(() => {
              if (!disposed) { imageQueue.push(job); drainImageQueue(); }
            }, 250 * 2 ** retries++);
          } else save(null);
        })
        .finally(() => { activeImageReads--; drainImageQueue(); });
    };
    imageQueue.push(job);
    drainImageQueue();
    return () => {
      disposed = true;
      clearTimeout(timer);
      const index = imageQueue.indexOf(job);
      if (index >= 0) imageQueue.splice(index, 1);
    };
  }, [local, near, reference, scope, key]);
  return <span ref={anchor} className={src ? 'conversation-image' : undefined}>
    {src ? <PreviewImage src={src} alt={name} reference={reference} {...props}
      onError={() => setResult({ reference: key!, scope, src: null })}/> : selection && current
        ? (props.language === 'zh' ? '历史图片无法读取' : 'History image unavailable') : alt || (local ? name : undefined)}
  </span>;
}

const initialDiagramTheme: MermaidTheme = { scheme: 'light' };
let diagramTheme = initialDiagramTheme;
function readDiagramTheme(): MermaidTheme {
  const root = document.documentElement;
  const scheme = root.dataset.theme === 'dark' ? 'dark' : 'light';
  // Read the resolved target color, not the animated --primary value.
  const accent = root.style.getPropertyValue(`--theme-${scheme}-primary`);
  if (diagramTheme.scheme !== scheme || diagramTheme.accent !== accent) diagramTheme = { scheme, accent };
  return diagramTheme;
}
const diagramThemeListeners = new Set<() => void>();
let diagramThemeObserver: MutationObserver | undefined;
function observeDiagramTheme(listener: () => void) {
  diagramThemeListeners.add(listener);
  if (!diagramThemeObserver) {
    diagramThemeObserver = new MutationObserver(() => diagramThemeListeners.forEach(notify => notify()));
    diagramThemeObserver.observe(document.documentElement, { attributeFilter: ['data-theme', 'style'] });
  }
  return () => {
    diagramThemeListeners.delete(listener);
    if (!diagramThemeListeners.size) { diagramThemeObserver?.disconnect(); diagramThemeObserver = undefined; }
  };
}
const serverDiagramTheme = () => initialDiagramTheme;

function MermaidErrorSource({ source, line, copy }: { source: string; line: number; copy: ReactNode }) {
  const parts = source.split(/(\r\n?|\n)/u);
  const index = (line - 1) * 2;
  return <pre className="message-mermaid-error-source"><span className="code-block">
    <span className="code-header">mermaid{copy}</span>
    <code className="language-mermaid">{parts.slice(0, index).join('')}
      <mark className="mermaid-error-line" data-line={line}>{parts[index]}</mark>
      {parts.slice(index + 1).join('')}</code>
  </span></pre>;
}

export function DiagramBlock({ kind, source, fallback, copy, language, openImage }: ImageProps & {
  kind: 'mermaid' | 'svg'; source: string; fallback: ReactNode; copy: ReactNode;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const near = useNearViewport(anchor);
  const onQuote = useContext(ConversationDiagramQuote);
  const theme = useSyncExternalStore(observeDiagramTheme, readDiagramTheme, serverDiagramTheme);
  const [result, setResult] = useState<{ source: string; diagram?: RenderedDiagram; failure?: MermaidFailure; syntax?: MermaidSyntaxDetail }>();
  const [sourceMode, setSourceMode] = useState(false);
  const diagram = result?.source === source ? result.diagram : undefined;
  const layout = diagram && (diagram.height > diagram.width * 1.15 ? 'portrait'
    : diagram.width >= diagram.height * 1.6 ? 'landscape' : 'balanced');
  const failure = result?.source === source ? result.failure : undefined;
  const syntax = failure === 'syntax' ? result?.syntax : undefined;
  const diagnostic = failure && mermaidDiagnosticText(failure, syntax, language);
  const zh = language === 'zh';
  const label = kind === 'svg' ? 'SVG' : 'Mermaid';
  const name = zh ? `${label} \u56fe\u8868` : `${label} diagram`;
  const toggle = sourceMode ? (zh ? '\u663e\u793a\u56fe\u8868' : 'Show diagram') : (zh ? '\u67e5\u770b\u6e90\u7801' : 'View source');
  const expand = zh ? '\u653e\u5927\u56fe\u8868' : 'Expand diagram';
  const quoteLabel = diagramQuoteLabel(language);
  const quoteAction = onQuote && source.trim() && <button type="button" className="icon-button" data-quote-diagram
    aria-label={quoteLabel} data-tooltip={quoteLabel} onClick={event => onQuote(event.currentTarget)}><Quote size={15}/></button>;
  useEffect(() => {
    if (!near) return;
    let disposed = false;
    const render = kind === 'svg' ? renderConversationSvg : renderConversationMermaid;
    void render(source, theme).then(
      diagram => { if (!disposed) setResult({ source, diagram }); },
      error => { if (!disposed) setResult(error instanceof MermaidRenderError
        ? { source, failure: error.reason, syntax: error.syntax } : { source, failure: 'render' }); },
    );
    return () => { disposed = true; };
  }, [kind, near, source, theme]);
  return <div ref={anchor} className={diagram ? 'message-mermaid' : undefined}
    data-mermaid-source={kind === 'mermaid' ? source : undefined} data-svg-source={kind === 'svg' ? source : undefined}
    data-mermaid-layout={layout} data-mermaid-source-view={sourceMode || undefined}
    data-mermaid-state={diagram ? 'ready' : result?.source === source ? 'fallback' : 'loading'}>
    {diagram ? <>
      <div className="message-mermaid-header">
        <span>{label}</span>
        <button type="button" className="icon-button" aria-label={toggle} data-tooltip={toggle}
          onClick={() => setSourceMode(!sourceMode)}>{sourceMode ? <Workflow size={15}/> : <CodeXml size={15}/>}</button>
        {copy}
        {quoteAction}
        <button type="button" className="icon-button" aria-label={expand} data-tooltip={expand} disabled={sourceMode}
          onClick={event => openImage(standaloneDiagramUrl(diagram), name, event.currentTarget, 'diagram')}><Maximize2 size={15}/></button>
      </div>
      {sourceMode ? <pre><code className={`language-${kind}`}>{source}</code></pre>
        : <PreviewImage src={diagram.src} alt={name} diagram={diagram} language={language} openImage={openImage}
          onError={() => setResult({ source, failure: 'render' })}/>}
    </> : <>{diagnostic && <div className="message-mermaid-diagnostic" data-mermaid-failure={failure}
      data-mermaid-line={syntax?.line} data-mermaid-hint={syntax?.hint}>
      <CircleAlert size={13} aria-hidden="true"/><span role="status">
        {diagnostic.summary}{diagnostic.hint && <span className="mermaid-diagnostic-hint">{diagnostic.hint}</span>}
      </span>{quoteAction}
    </div>}{syntax ? <MermaidErrorSource source={source} line={syntax.line} copy={copy}/> : fallback}</>}
  </div>;
}
