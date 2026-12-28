import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import { ScrollThumb } from './ConversationScrollThumb';
import './app-menu.css';

export interface AppMenuItem { id: string; label: string; icon?: ReactNode; disabled?: boolean; separatorBefore?: boolean }
export function AppMenu({ anchor, open, label, items, selected, onSelect, onClose, maxVisibleItems, field, id: menuId, insideDialog, commands, placement }: {
  anchor: RefObject<HTMLButtonElement | null>; open: boolean; label: string;
  items: AppMenuItem[]; selected?: string; onSelect: (id: string) => void; onClose: () => void;
  maxVisibleItems?: number; id?: string; insideDialog?: boolean;
  commands?: boolean;
  placement?: 'top-start';
  field?: { language: 'zh' | 'en'; scrollLabel: string };
}) {
  const defaultId = useId();
  const id = menuId ?? defaultId;
  const panel = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const matchField = Boolean(field);
  const [position, setPosition] = useState<{ left: number; top: number; origin: string; width?: number }>();
  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    if (!open) { if (element.matches(':popover-open')) element.hidePopover(); return; }
    if (!element.matches(':popover-open')) element.showPopover();
    const dialog = insideDialog ? element.closest('dialog') : null;
    const place = () => {
      const trigger = anchor.current?.getBoundingClientRect();
      if (!trigger) { onClose(); return; }
      const bounds = dialog?.getBoundingClientRect();
      const width = matchField ? Math.min(trigger.width, (bounds?.width ?? innerWidth) - 20) : undefined;
      const box = { width: width ?? element.offsetWidth, height: element.offsetHeight };
      const top = bounds ? bounds.top + 10 : 54;
      const bottom = (bounds?.bottom ?? innerHeight) - 10;
      const below = bottom - trigger.bottom;
      const topStart = placement === 'top-start';
      const upwards = (topStart && trigger.top - top >= box.height + 5) || (below < box.height && trigger.top - top > below);
      const left = topStart ? trigger.left : trigger.right - box.width;
      setPosition({ left: Math.max((bounds?.left ?? 0) + 10, Math.min(left, (bounds?.right ?? innerWidth) - box.width - 10)),
        top: Math.max(top, upwards ? trigger.top - box.height - 5 : Math.min(trigger.bottom + 5, bottom - box.height)),
        origin: `${upwards ? 'bottom' : 'top'} ${topStart ? 'left' : 'right'}`, width });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    if (anchor.current) observer.observe(anchor.current);
    if (dialog) observer.observe(dialog);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    const focus = requestAnimationFrame(() => {
      (element.querySelector<HTMLButtonElement>('[aria-checked="true"]:not(:disabled)')
        ?? element.querySelector<HTMLButtonElement>('button:not(:disabled)'))?.focus();
    });
    return () => { cancelAnimationFrame(focus); observer.disconnect(); window.removeEventListener('resize', place); document.removeEventListener('scroll', place, true); };
  }, [open, anchor, onClose, matchField, insideDialog, placement]);
  const entries = items.map(item => <button type="button" key={item.id} role={commands ? 'menuitem' : 'menuitemradio'}
    data-separator-before={item.separatorBefore || undefined}
    aria-checked={commands ? undefined : selected === item.id}
    disabled={item.disabled} onClick={() => { onClose(); anchor.current?.focus(); onSelect(item.id); }}>
    <span className="app-menu-icon">{item.icon}</span><span className="app-menu-label">{item.label}</span>
    {!commands && <span className="app-menu-check">{selected === item.id && <Check size={14}/>}</span>}
  </button>);
  const menu = <div ref={panel} id={field ? undefined : id} popover="auto"
    className={`app-menu${maxVisibleItems ? ' app-menu-bounded' : ''}${field ? ' app-menu-field' : ''}`}
    role={field ? undefined : 'menu'} aria-label={field ? undefined : label}
    aria-hidden={!open} inert={!open} onToggle={event => { if (event.newState === 'closed') onClose(); }}
    style={{ left: position?.left ?? 0, top: position?.top ?? 0, width: position?.width, visibility: position ? undefined : 'hidden', transformOrigin: position?.origin,
      ...(maxVisibleItems ? { maxHeight: `min(${maxVisibleItems * 33 + 12}px, calc(100dvh - 76px))` } : {}) }}
    onKeyDown={event => {
      if (event.defaultPrevented) return;
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next]?.focus();
      } else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); anchor.current?.focus(); }
      else if (event.key === 'Tab') { onClose(); anchor.current?.focus(); }
    }}>
    {field ? <>
      <div ref={scroll} className="app-menu-scroll" id={id} role="menu" aria-label={label}>
        <div className="app-menu-items" role="presentation">{entries}</div>
      </div>
      {open && <ScrollThumb scrollRef={scroll} scrollId={id} language={field.language} label={field.scrollLabel}
        messageCount={items.length} className="app-menu-scroll-thumb" contentSelector=".app-menu-items" compact/>}
    </> : entries}
  </div>;
  // A popover opened from a native modal must stay inside its interactive subtree.
  return insideDialog ? menu : createPortal(menu, document.body);
}
