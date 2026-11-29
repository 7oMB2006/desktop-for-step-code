import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, Quote } from 'lucide-react';
import { diagramQuoteLabel } from './ConversationMedia';
import { diagramPngSize, diagramUrlPrefix } from './diagram-view';

type Action = 'save' | 'copy';
type Feedback = { action: Action; ok: boolean } | { action: 'quote'; ok: false; message: string };
const labels = {
  zh: {
    save: '\u5bfc\u51fa SVG', copy: '\u590d\u5236 PNG',
    saved: '\u5df2\u5bfc\u51fa SVG', copied: '\u5df2\u590d\u5236 PNG',
    saveFailed: '\u65e0\u6cd5\u5bfc\u51fa SVG', copyFailed: '\u65e0\u6cd5\u590d\u5236 PNG',
  },
  en: {
    save: 'Export SVG', copy: 'Copy PNG', saved: 'SVG exported', copied: 'PNG copied',
    saveFailed: 'Could not export SVG', copyFailed: 'Could not copy PNG',
  },
};

export function DiagramPreviewActions({ src, image, language, quote }: {
  src: string; image: React.RefObject<HTMLImageElement | null>; language: 'zh' | 'en';
  quote?: () => string | undefined;
}) {
  const [pending, setPending] = useState<Action>();
  const [feedback, setFeedback] = useState<Feedback>();
  const running = useRef(false);
  const alive = useRef(true);
  const label = labels[language];
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    if (!feedback) return;
    const timeout = window.setTimeout(() => setFeedback(undefined), feedback.ok ? 2600 : 6500);
    return () => window.clearTimeout(timeout);
  }, [feedback]);
  const act = async (action: Action) => {
    if (running.current) return;
    const bridge = window.desktop;
    if (!bridge || (action === 'copy' ? !bridge.imageAction : !bridge.saveDiagramSvg)) return;
    running.current = true;
    setPending(action);
    setFeedback(undefined);
    try {
      let ok: boolean;
      if (action === 'save') {
        if (!src.startsWith(diagramUrlPrefix)) throw new Error('Invalid diagram');
        ok = await bridge.saveDiagramSvg(decodeURIComponent(src.slice(diagramUrlPrefix.length)));
      } else {
        const svg = image.current;
        if (!svg) throw new Error('Missing diagram');
        await svg.decode();
        if (!alive.current || svg !== image.current) return;
        const canvas = document.createElement('canvas');
        const size = diagramPngSize(svg.naturalWidth, svg.naturalHeight);
        canvas.width = size.width; canvas.height = size.height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Missing canvas context');
        context.drawImage(svg, 0, 0, size.width, size.height);
        ok = await bridge.imageAction('copy', canvas.toDataURL('image/png'), 'mermaid-diagram.png');
        if (!ok) throw new Error('Clipboard write failed');
      }
      if (alive.current && ok) setFeedback({ action, ok: true });
    } catch {
      if (alive.current) setFeedback({ action, ok: false });
    } finally {
      running.current = false;
      if (alive.current) setPending(undefined);
    }
  };
  const status = feedback && (feedback.action === 'quote' ? feedback.message : feedback.action === 'save'
    ? feedback.ok ? label.saved : label.saveFailed : feedback.ok ? label.copied : label.copyFailed);
  const CopyIcon = feedback?.action === 'copy' && feedback.ok ? Check : Copy;
  const SaveIcon = feedback?.action === 'save' && feedback.ok ? Check : Download;
  const quoteLabel = diagramQuoteLabel(language);
  return <>
    {quote && <button type="button" className="icon-button" data-tooltip={quoteLabel} aria-label={quoteLabel}
      onClick={() => {
        const error = quote();
        if (error) setFeedback({ action: 'quote', ok: false, message: error });
      }}><Quote size={17}/></button>}
    <button type="button" className="icon-button" data-tooltip={label.copy} aria-label={label.copy}
      aria-disabled={!!pending || !window.desktop?.imageAction} onClick={() => void act('copy')}><CopyIcon size={17}/></button>
    <button type="button" className="icon-button" data-tooltip={label.save} aria-label={label.save}
      aria-disabled={!!pending || !window.desktop?.saveDiagramSvg} onClick={() => void act('save')}><SaveIcon size={17}/></button>
    <div role="status" className="diagram-preview-feedback">{status && <span>{status}</span>}</div>
  </>;
}
