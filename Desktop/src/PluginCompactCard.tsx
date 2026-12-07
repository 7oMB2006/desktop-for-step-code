import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Ellipsis } from 'lucide-react';
import { AppMenu, type AppMenuItem } from './AppMenu';
import { CapabilityPluginIconView } from './CapabilitySettings';
import type { CapabilityPluginIcon } from './capabilities';
import { IconButton } from './IconButton';
import './plugin-compact-card.css';

type Action = AppMenuItem & { accessibleLabel?: string } & (
  { href: string; run?: never; destructive?: never }
  | { href?: never; run(trigger: HTMLButtonElement): void; destructive?: boolean }
);

export function PluginCompactCard({ name, icon, description, source, identityMeta, state, warnings, stars, actions, menu, moreLabel, guideLabel, onGuide }: {
  name: string; icon?: CapabilityPluginIcon; description?: string; source?: string;
  identityMeta: ReactNode; state?: ReactNode; warnings?: ReactNode; stars?: ReactNode; actions: ReactNode;
  menu: Action[]; moreLabel: string; guideLabel: string; onGuide(event: MouseEvent<HTMLButtonElement>): void;
}) {
  const identity = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  useLayoutEffect(() => {
    const button = trigger.current;
    if (!open || !button) return;
    const observer = new ResizeObserver(() => {
      if (button.getClientRects().length) return;
      close();
      identity.current?.focus({ preventScroll: true });
    });
    observer.observe(button);
    return () => observer.disconnect();
  }, [open, close]);
  return <article className="pc-plugin-row pc-compact-card">
    <header className="pc-compact-header">
      <button ref={identity} type="button" className="pc-card-open pc-compact-identity" aria-label={guideLabel} onClick={onGuide}>
        <CapabilityPluginIconView icon={icon}/>
        <span className="pc-compact-name"><strong>{name}</strong><span className="pc-card-version">{identityMeta}</span></span>
      </button>
      {state}
    </header>
    {description && <p className="pc-compact-description">{description}</p>}
    {(warnings || stars) && <div className="pc-compact-metadata">
      {warnings && <div className="pc-compact-warnings">{warnings}</div>}
      {stars}
    </div>}
    <footer className="pc-compact-footer">
      <span className="pc-compact-source" data-tooltip={source}>{source}</span>
      <div className="pc-compact-actions">
        {actions}
        {menu.map(item => item.href !== undefined
          ? <a key={item.id} className="icon-button pc-project-link pc-compact-inline-action" href={item.href}
            target="_blank" rel="noopener noreferrer" aria-label={item.accessibleLabel ?? item.label} data-tooltip={item.label}>{item.icon}</a>
          : <IconButton key={item.id} title={item.label} aria-label={item.accessibleLabel ?? item.label} disabled={item.disabled}
            className={`icon-button pc-compact-inline-action${item.destructive ? ' pc-compact-destructive' : ''}`}
            onClick={event => item.run(event.currentTarget)}>{item.icon}</IconButton>)}
        <button ref={trigger} type="button" className="icon-button pc-compact-overflow" aria-label={moreLabel} data-tooltip={moreLabel}
          aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(value => !value)}><Ellipsis size={17}/></button>
        {open && <AppMenu anchor={trigger} open label={moreLabel} items={menu} commands onClose={close} onSelect={id => {
          const item = menu.find(action => action.id === id);
          if (item?.href !== undefined) window.open(item.href, '_blank', 'noopener,noreferrer');
          else if (trigger.current) item?.run(trigger.current);
        }}/>}
      </div>
    </footer>
  </article>;
}
