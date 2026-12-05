import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { GripVertical, RotateCcw, Settings, X } from 'lucide-react';
import { ScrollThumb } from './ConversationScrollThumb';
import { useRightRailReorder } from './use-right-rail-reorder';
import './app-menu.css';
import './right-rail-customization.css';

export interface RightRailCustomizationItem {
  id: string;
  label: string;
  icon: ReactNode;
  kind: 'builtin' | 'plugin';
  visible: boolean;
  disabled?: boolean;
}

export function RightRailCustomization({ language, items, active = true, disabled = false,
  onToggle, onMove, onReset, onOpenChange }: {
  language: string;
  items: readonly RightRailCustomizationItem[];
  active?: boolean;
  disabled?: boolean;
  onToggle(id: string): void;
  onMove(id: string, target: string, after: boolean): void;
  onReset?(): void;
  onOpenChange?(open: boolean): void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const handles = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocus = useRef<string>(null);
  const changeListener = useRef(onOpenChange);
  const reportedOpen = useRef(false);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number }>();
  const [announcement, setAnnouncement] = useState('');
  const t = (cn: string, en: string) => language === 'zh' ? cn : en;
  const title = t('配置右栏', 'Configure right rail');
  const visible = items.filter(item => item.visible);
  const order = new Map(visible.map((item, index) => [item.id, index]));
  const canMove = new Set(visible.filter(item => !item.disabled).map(item => item.id));
  const drag = useRightRailReorder(open && active && !disabled, canMove, move);
  const dragged = drag.preview && visible.find(item => item.id === drag.preview?.id);
  const dragBounds = drag.preview && panel.current?.getBoundingClientRect();

  useLayoutEffect(() => { changeListener.current = onOpenChange; }, [onOpenChange]);
  useLayoutEffect(() => () => {
    if (reportedOpen.current) changeListener.current?.(false);
  }, []);

  useLayoutEffect(() => {
    const element = panel.current, anchor = trigger.current;
    if (!open || !element || !anchor) return;
    if (!active) { element.hidePopover(); return; }
    const place = () => {
      const bounds = anchor.getBoundingClientRect();
      setPosition({
        left: Math.max(10, Math.min(bounds.left - element.offsetWidth - 6, innerWidth - element.offsetWidth - 10)),
        top: Math.max(54, Math.min(bounds.bottom - element.offsetHeight, innerHeight - element.offsetHeight - 10)),
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    observer.observe(anchor);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    const frame = requestAnimationFrame(() => {
      (element.querySelector<HTMLInputElement>('input:not(:disabled)') ?? element).focus({ preventScroll: true });
    });
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
      cancelAnimationFrame(frame);
    };
  }, [open, active]);

  useLayoutEffect(() => {
    const request = pendingFocus.current;
    if (!open || !request || disabled) return;
    pendingFocus.current = null;
    const handle = handles.current.get(request);
    handle?.focus({ preventScroll: true });
    handle?.scrollIntoView({ block: 'nearest' });
    const index = items.filter(item => item.visible).findIndex(item => item.id === request);
    const item = items.find(item => item.id === request);
    if (item && index >= 0) setAnnouncement(language === 'zh'
      ? `${item.label} 移到第 ${index + 1} 位` : `${item.label} moved to position ${index + 1}`);
  }, [open, items, disabled, language]);

  function close() {
    panel.current?.hidePopover();
    trigger.current?.focus();
  }
  function move(id: string, target: string, after: boolean) {
    const from = order.get(id), to = order.get(target);
    if (disabled || from === undefined || to === undefined || !canMove.has(id) || !canMove.has(target)
      || from === to || from === to + Number(after) - Number(from < to)) return;
    pendingFocus.current = id;
    onMove(id, target, after);
  }
  return <>
    <button ref={trigger} type="button" className="icon-button right-rail-config-trigger" aria-label={title}
      aria-haspopup="dialog" aria-controls={id} aria-expanded={open} data-tooltip={title} data-tooltip-side="left"
      popoverTarget={id} disabled={!active || (disabled && !open)}><Settings size={17} /></button>
    {createPortal(<div ref={panel} id={id} className="app-menu right-rail-config" popover="auto" role="dialog"
      aria-labelledby={`${id}-title`} tabIndex={-1}
      style={{ left: position?.left, top: position?.top, visibility: position ? undefined : 'hidden', transformOrigin: 'bottom right' }}
      onToggle={event => {
        const shown = event.newState === 'open';
        if (!shown) { drag.cancel(); pendingFocus.current = null; setAnnouncement(''); }
        setOpen(shown);
        const element = event.currentTarget;
        const report = () => {
          if (panel.current !== element || element.matches(':popover-open') !== shown || reportedOpen.current === shown) return;
          reportedOpen.current = shown;
          changeListener.current?.(shown);
        };
        // A native guest must also yield through the menu's exit transition.
        const animations = shown ? [] : element.getAnimations();
        if (animations.length) void Promise.allSettled(animations.map(animation => animation.finished)).then(report);
        else report();
      }}
      onBlur={event => {
        const destination = event.relatedTarget;
        if (destination && destination !== trigger.current && !event.currentTarget.contains(destination))
          event.currentTarget.hidePopover();
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          if (!drag.cancel()) close();
        }
      }}>
      <header className="right-rail-config-header">
        <h2 id={`${id}-title`}>{title}</h2>
        <button type="button" className="icon-button" aria-label={t('关闭右栏配置', 'Close right rail configuration')}
          onClick={close}><X size={15} /></button>
      </header>
      <div className="right-rail-config-scroll">
      <ul id={`${id}-list`} className="right-rail-config-list" ref={drag.list}>
        {items.map(item => {
          const index = order.get(item.id);
          const locked = disabled || item.disabled;
          const reorderLabel = t(`调整 ${item.label} 的顺序`, `Reorder ${item.label}`);
          return <li className="right-rail-config-row" key={item.id}
            data-sort-id={index !== undefined && !locked ? item.id : undefined}
            data-dragging={dragged?.id === item.id || undefined}
            data-drop={drag.preview?.drop?.id === item.id ? drag.preview.drop.after ? 'after' : 'before' : undefined}>
            <label className="right-rail-config-item">
              <input type="checkbox" checked={item.visible} disabled={locked}
                aria-label={item.kind === 'plugin' ? t(`固定 ${item.label}`, `Pin ${item.label}`) : t(`显示 ${item.label}`, `Show ${item.label}`)}
                onChange={() => onToggle(item.id)} />
              <span className="app-menu-icon right-rail-entry-icon" aria-hidden="true">{item.icon}</span>
              <span>{item.label}</span>
            </label>
            {index !== undefined && <button type="button" className="icon-button right-rail-reorder"
              ref={node => { if (node) handles.current.set(item.id, node); else handles.current.delete(item.id); }}
              aria-label={reorderLabel} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" aria-describedby={`${id}-reorder-help`}
              data-tooltip={drag.pressed ? undefined : reorderLabel} disabled={locked || canMove.size < 2}
              onPointerDown={event => drag.start(item.id, event)} onPointerMove={drag.move} onPointerUp={drag.finish}
              onPointerCancel={drag.cancelPointer} onLostPointerCapture={drag.cancelPointer}
              onKeyDown={event => {
                if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || drag.pressed
                  || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
                event.preventDefault();
                event.stopPropagation();
                const after = event.key === 'ArrowDown';
                const neighbor = visible[index + (after ? 1 : -1)];
                if (neighbor) move(item.id, neighbor.id, after);
              }}><GripVertical size={16} /></button>}
          </li>;
        })}
      </ul>
      <ScrollThumb scrollRef={drag.list} language={language === 'zh' ? 'zh' : 'en'} scrollId={`${id}-list`}
        messageCount={items.length} label={t('滚动右栏配置', 'Scroll right rail configuration')}
        className="right-rail-config-thumb" compact/>
      </div>
      {onReset && <footer className="right-rail-config-footer">
        <button type="button" disabled={disabled} onClick={onReset}><RotateCcw size={14} />{t('恢复默认', 'Restore defaults')}</button>
      </footer>}
      <span className="right-rail-announcement" id={`${id}-reorder-help`}>
        {t('按 Alt 加上或下方向键移动。', 'Press Alt and the Up or Down arrow to move.')}
      </span>
      <span className="right-rail-announcement" role="status">{announcement}</span>
      {dragged && drag.preview && dragBounds && <div className="right-rail-drag-preview" aria-hidden="true" style={{
        left: Math.min(dragBounds.width - 8, Math.max(Math.min(150, dragBounds.width - 8), drag.preview.x - dragBounds.left - 8)),
        top: Math.min(dragBounds.height - 8, Math.max(35, drag.preview.y - dragBounds.top - 8)),
      }}>
        <span className="app-menu-icon right-rail-entry-icon">{dragged.icon}</span>
        <span className="right-rail-drag-label">{dragged.label}</span>
      </div>}
    </div>, document.body)}
  </>;
}
