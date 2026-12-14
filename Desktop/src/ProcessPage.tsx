import { ArrowLeft, ArrowRight } from 'lucide-react';
import { createContext, useContext, useEffect, useState } from 'react';

const pageSize = 24;
export const ProcessPageMemory = createContext<Map<string, number> | undefined>(undefined);

export function useProcessPage(count: number, running: boolean, stateKey?: string) {
  const memory = useContext(ProcessPageMemory);
  const [selected, setSelected] = useState(() => stateKey ? memory?.get(stateKey) : undefined);
  const pages = Math.ceil(count / pageSize);
  const page = Math.max(0, Math.min(pages - 1, selected ?? (running ? pages - 1 : 0)));
  return { page, pages, start: page * pageSize, end: (page + 1) * pageSize,
    select(next: number) {
      setSelected(next);
      if (!memory || !stateKey) return;
      memory.delete(stateKey);
      memory.set(stateKey, next);
      while (memory.size > 128) memory.delete(memory.keys().next().value!);
    } };
}

export function ProcessPageControls({ pagination, language }: {
  pagination: ReturnType<typeof useProcessPage>; language: 'zh' | 'en';
}) {
  const { page, pages, select } = pagination;
  if (pages < 2) return null;
  const previous = language === 'zh' ? '\u4e0a\u4e00\u9875\u8bb0\u5f55' : 'Previous records';
  const next = language === 'zh' ? '\u4e0b\u4e00\u9875\u8bb0\u5f55' : 'Next records';
  return <div className="large-message-controls process-page-controls">
    <button className="icon-button" type="button" aria-label={previous} data-tooltip={previous}
      disabled={page === 0} onClick={() => select(page - 1)}><ArrowLeft size={14}/></button>
    <span aria-live="polite">{page + 1} / {pages}</span>
    <button className="icon-button" type="button" aria-label={next} data-tooltip={next}
      disabled={page + 1 === pages} onClick={() => select(page + 1)}><ArrowRight size={14}/></button>
  </div>;
}

export function useGroupContent(open: boolean, releaseOnClose: boolean) {
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  useEffect(() => {
    if (open || !releaseOnClose || !present) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { setPresent(false); return; }
    const fallback = setTimeout(() => setPresent(false), 280);
    return () => clearTimeout(fallback);
  }, [open, present, releaseOnClose]);
  return {
    mounted: !releaseOnClose || open || present,
    transitionEnded: () => { if (!open && releaseOnClose) setPresent(false); },
  };
}
