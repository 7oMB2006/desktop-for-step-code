import { useId, useLayoutEffect, useRef, useState } from 'react';
import { CircleAlert, Info, X } from 'lucide-react';
import { capabilityWarningText } from './capability-errors';

export function PluginCatalogMessages({ language, error, warnings, catalogWarnings }: {
  language: string; error: string; warnings: string[]; catalogWarnings?: string[];
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const zh = language === 'zh';
  const title = zh ? '插件消息' : 'Plugin messages';
  const messages = [...new Set([...warnings, ...(catalogWarnings ?? [])].map(value => capabilityWarningText(value, zh)))];
  const count = messages.length + Number(Boolean(error));

  const place = () => {
    if (!trigger.current || !panel.current) return;
    const rect = trigger.current.getBoundingClientRect();
    const { style, offsetWidth } = panel.current;
    style.left = `${Math.max(12, Math.min(rect.left, innerWidth - offsetWidth - 12))}px`;
    style.top = `${rect.bottom + 6}px`;
    style.maxHeight = `${Math.max(0, innerHeight - rect.bottom - 18)}px`;
    style.visibility = 'visible';
  };
  useLayoutEffect(() => {
    if (!open) return;
    const observer = new ResizeObserver(place);
    if (trigger.current?.parentElement) observer.observe(trigger.current.parentElement);
    window.addEventListener('resize', place);
    return () => { observer.disconnect(); window.removeEventListener('resize', place); };
  }, [open]);

  return <>
    <button ref={trigger} type="button" className="icon-button pc-messages-trigger" data-level={error ? 'error' : count ? 'notice' : undefined}
      aria-label={title} aria-haspopup="dialog" aria-expanded={open} aria-controls={id}
      data-tooltip={title} popoverTarget={id}>
      {error ? <CircleAlert size={16} aria-hidden="true"/> : <Info size={16} aria-hidden="true"/>}
      {count > 0 && <span className="pc-messages-dot" aria-hidden="true"/>}
    </button>
    <div className="pc-messages-announcement" aria-live="assertive" aria-atomic="true">{error}</div>
    <div className="pc-messages-announcement" role="status">
      {messages.length > 0 && (zh ? `${messages.length} 条插件提示` : `${messages.length} plugin notices`)}
    </div>
    <div ref={panel} id={id} popover="auto" role="dialog" aria-labelledby={`${id}-title`} className="pc-messages-popover"
      onToggle={event => {
        const next = event.currentTarget.matches(':popover-open');
        setOpen(next);
        if (next) { place(); closeButton.current?.focus({ preventScroll: true }); }
        else event.currentTarget.style.visibility = 'hidden';
      }}>
      <header><strong id={`${id}-title`}>{title}</strong>
        <button ref={closeButton} type="button" className="icon-button" aria-label={zh ? '关闭插件消息' : 'Close plugin messages'} onClick={() => {
          panel.current?.hidePopover(); trigger.current?.focus({ preventScroll: true });
        }}><X size={14}/></button></header>
      {error && <p className="cap-error">{error}</p>}
      {!!messages.length && <ul className="cap-notes">{messages.map(value => <li key={value}>{value}</li>)}</ul>}
      {!count && <p>{zh ? '暂无消息' : 'No messages'}</p>}
    </div>
  </>;
}
