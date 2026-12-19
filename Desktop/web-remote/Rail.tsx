import { useLayoutEffect, useRef, type ReactNode } from 'react';

export function Rail({ id, side, open, docked, close, label, children }: {
  id?: string; side: 'left' | 'right'; open: boolean; docked: boolean; close(): void; label: string; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element || !open) return;
    if (docked) element.setAttribute('open', '');
    else {
      element.showModal();
      element.querySelector<HTMLElement>('[aria-current="page"], [role=tab][aria-selected=true]')?.focus({ preventScroll: true });
    }
    return () => {
      if (docked) element.removeAttribute('open');
      else element.close();
    };
  }, [open, docked]);
  return <dialog id={id} ref={dialog} className={`web-rail web-rail-${side}`} data-docked={docked} aria-label={label} inert={!open}
    onClick={event => { if (!docked && event.target === event.currentTarget) close(); }}
    onCancel={event => { event.preventDefault(); close(); }}>{children}</dialog>;
}
