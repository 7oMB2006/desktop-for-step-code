import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Clock3, Folder, GitBranch } from 'lucide-react';
import type { RepositoryWorkbenchStatus } from './contracts';

type ActiveTooltip = { anchor: HTMLElement; text: string };

export function sessionAge(modified: string, zh: boolean, now = Date.now()) {
  const elapsed = now - Date.parse(modified);
  if (!Number.isFinite(elapsed)) return '';
  if (elapsed < 60_000) return zh ? '刚刚' : 'Just now';
  const minutes = Math.floor(elapsed / 60_000);
  const [amount, unit, chinese] = minutes < 60 ? [minutes, 'minute', '分钟'] as const
    : minutes < 1440 ? [Math.floor(minutes / 60), 'hour', '小时'] as const
    : [Math.floor(minutes / 1440), 'day', '天'] as const;
  return zh ? `${amount} ${chinese}前` : `${amount} ${unit}${amount === 1 ? '' : 's'} ago`;
}

function SessionTooltip({ anchor, text }: ActiveTooltip) {
  const { sessionModified, sessionLanguage, sessionProject, sessionCount, sessionPreview, sessionActivity } = anchor.dataset;
  const zh = sessionLanguage === 'zh';
  const age = sessionAge(sessionModified ?? '', zh);
  const tags = anchor.getAttribute('aria-description');
  const count = Number(sessionCount);
  return <>
    <div className="session-tip-heading">
      <strong>{text}</strong>
      {age && <time dateTime={sessionModified}><Clock3 size={13} aria-hidden="true"/>{age}</time>}
    </div>
    {sessionActivity && <div className="session-tip-activity">{sessionActivity}</div>}
    <div className="session-tip-details">
      <div><Folder size={14} aria-hidden="true"/><span>{sessionProject}</span></div>
      {Number.isFinite(count) && <span>{zh ? `${count} 条消息` : `${count} message${count === 1 ? '' : 's'}`}</span>}
    </div>
    {tags && <div className="session-tip-extra">{tags}</div>}
    {sessionPreview && <div className="session-tip-extra">{sessionPreview}</div>}
  </>;
}

export function AppTooltip() {
  const [active, setActive] = useState<ActiveTooltip | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const session = active?.anchor.dataset.sessionModified !== undefined;
  const project = active?.anchor.dataset.tooltipProject;
  const [git, setGit] = useState<{ owner: ActiveTooltip; status: RepositoryWorkbenchStatus }>();
  const status = active && git?.owner === active ? git.status : undefined;
  const zh = active?.anchor.dataset.projectLanguage === 'zh';
  const [revision, refresh] = useState(0);

  useEffect(() => {
    const desktop = window.desktop;
    if (!active || !project || !desktop?.repositoryStatus) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const result = await desktop.repositoryStatus({ kind: 'project', path: project })
        .catch(() => ({ state: 'failed' as const }));
      if (!cancelled) setGit({ owner: active, status: result });
    }, 220);
    return () => { cancelled = true; clearTimeout(timer); setGit(undefined); };
  }, [active, project]);

  useEffect(() => {
    if (!active || !session) return;
    const update = () => refresh(value => value + 1);
    const observer = new MutationObserver(() => {
      const text = active.anchor.dataset.tooltip;
      if (text !== active.text) setActive(text ? { anchor: active.anchor, text } : null);
      else update();
    });
    observer.observe(active.anchor, { attributes: true, attributeFilter: ['data-tooltip', 'data-session-modified',
      'data-session-project', 'data-session-count', 'data-session-language', 'data-session-preview', 'data-session-activity', 'aria-description'] });
    const timer = window.setInterval(update, 60_000);
    return () => { observer.disconnect(); clearInterval(timer); };
  }, [active, session]);

  useEffect(() => {
    let focusFrame = 0;
    const cancelFocus = () => { cancelAnimationFrame(focusFrame); focusFrame = 0; };
    const find = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>('[data-tooltip]') : null;
    const show = (anchor: HTMLElement | null) => {
      const text = anchor?.dataset.tooltip;
      if (anchor && text) setActive(current => current?.anchor === anchor && current.text === text ? current : { anchor, text });
      else setActive(null);
    };
    const pointerOver = (event: PointerEvent) => { cancelFocus(); show(find(event.target)); };
    const pointerOut = (event: PointerEvent) => {
      const anchor = find(event.target);
      if (anchor && !anchor.contains(event.relatedTarget as Node | null)) setActive(current => current?.anchor === anchor ? null : current);
    };
    const focusIn = (event: FocusEvent) => {
      cancelFocus();
      const anchor = find(event.target);
      if (!anchor) { setActive(null); return; }
      // Focus can scroll its control into view; measure after that scroll settles.
      focusFrame = requestAnimationFrame(() => {
        focusFrame = 0;
        if (anchor.contains(document.activeElement)) show(anchor);
      });
    };
    const focusOut = (event: FocusEvent) => {
      cancelFocus();
      const anchor = find(event.target);
      if (anchor && !anchor.contains(event.relatedTarget as Node | null)) setActive(current => current?.anchor === anchor ? null : current);
    };
    const hide = () => { cancelFocus(); setActive(null); };
    const scroll = () => setActive(null);
    document.addEventListener('pointerover', pointerOver);
    document.addEventListener('pointerout', pointerOut);
    document.addEventListener('focusin', focusIn);
    document.addEventListener('focusout', focusOut);
    document.addEventListener('pointerdown', hide);
    document.addEventListener('scroll', scroll, true);
    document.addEventListener('keydown', hide);
    window.addEventListener('resize', hide);
    return () => {
      cancelFocus();
      document.removeEventListener('pointerover', pointerOver);
      document.removeEventListener('pointerout', pointerOut);
      document.removeEventListener('focusin', focusIn);
      document.removeEventListener('focusout', focusOut);
      document.removeEventListener('pointerdown', hide);
      document.removeEventListener('scroll', scroll, true);
      document.removeEventListener('keydown', hide);
      window.removeEventListener('resize', hide);
    };
  }, []);

  useLayoutEffect(() => {
    const element = tooltip.current;
    if (!active || !element) return;
    const anchorVisible = () => active.anchor.isConnected
      && active.anchor.checkVisibility({ visibilityProperty: true }) && !active.anchor.closest('[inert]');
    if (!anchorVisible()) { setActive(null); return; }
    // Native popovers paint above every ordinary z-index, including body portals.
    element.showPopover();
    const hideWithSurface = (event: Event) => {
      if (event.target instanceof HTMLElement && event.target.contains(active.anchor)
        && (event.type === 'close' || (event as ToggleEvent).newState === 'closed')) setActive(null);
    };
    const observer = new ResizeObserver(() => { if (!anchorVisible()) setActive(null); });
    observer.observe(active.anchor);
    const changes = new MutationObserver(() => {
      const text = active.anchor.dataset.tooltip;
      setActive(current => current?.anchor !== active.anchor ? current : text ? { anchor: active.anchor, text } : null);
    });
    changes.observe(active.anchor, { attributes: true, attributeFilter: ['data-tooltip'] });
    document.addEventListener('beforetoggle', hideWithSurface, true);
    document.addEventListener('close', hideWithSurface, true);
    return () => {
      observer.disconnect();
      changes.disconnect();
      document.removeEventListener('beforetoggle', hideWithSurface, true);
      document.removeEventListener('close', hideWithSurface, true);
      if (element.matches(':popover-open')) element.hidePopover();
    };
  }, [active]);

  useLayoutEffect(() => {
    if (!active || !tooltip.current?.matches(':popover-open') || !active.anchor.isConnected) return;
    const anchor = active.anchor.getBoundingClientRect();
    const element = tooltip.current;
    if (session || project) {
      const sidebar = active.anchor.closest('.sidebar')?.getBoundingClientRect();
      const left = (sidebar?.right ?? anchor.right) + 6;
      const viewport = document.querySelector('.right-webcontent-track.is-open:not(.is-replaced) .right-webcontent-viewport')?.getBoundingClientRect();
      const limit = viewport?.width && viewport.left >= anchor.right ? viewport.left : window.innerWidth;
      element.style.maxWidth = `${Math.max(0, limit - 16)}px`;
      const box = element.getBoundingClientRect();
      if (left + box.width <= limit - 8) {
        setPosition({ left, top: Math.max(8, Math.min(window.innerHeight - box.height - 8, anchor.top)) });
        return;
      }
      const above = anchor.top - box.height - 9;
      setPosition({ left: Math.max(8, Math.min(anchor.left, limit - box.width - 8)),
        top: above >= 8 ? above : Math.min(window.innerHeight - box.height - 8, anchor.bottom + 9) });
      return;
    }
    element.style.removeProperty('max-width');
    const box = element.getBoundingClientRect();
    if (active.anchor.dataset.tooltipSide === 'right') {
      const edge = active.anchor.closest('.sidebar')?.getBoundingClientRect().right ?? anchor.right;
      const left = Math.max(8, Math.min(window.innerWidth - box.width - 8, edge + 8));
      const top = Math.max(8, Math.min(window.innerHeight - box.height - 8, anchor.top));
      setPosition({ left, top });
      return;
    }
    if (active.anchor.dataset.tooltipSide === 'left') {
      const left = Math.max(8, anchor.left - box.width - 9);
      let top = Math.max(8, Math.min(window.innerHeight - box.height - 8, anchor.top + (anchor.height - box.height) / 2));
      const close = document.querySelector<HTMLElement>('.conversation-nav-panel header .icon-button, .details-panel header .icon-button')?.getBoundingClientRect();
      if (close && left < close.right && left + box.width > close.left && top < close.bottom && top + box.height > close.top) {
        const above = anchor.top - box.height - 9;
        const titlebarHeight = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--window-bar-height')) || 0;
        top = above >= titlebarHeight + 8 ? above : Math.min(window.innerHeight - box.height - 8, anchor.bottom + 9);
      }
      setPosition({ left, top });
      return;
    }
    const left = Math.max(8, Math.min(window.innerWidth - box.width - 8, anchor.left + anchor.width / 2 - box.width / 2));
    const above = anchor.top - box.height - 9;
    const top = above >= 8 ? above : Math.min(window.innerHeight - box.height - 8, anchor.bottom + 9);
    setPosition({ left, top });
  }, [active, session, project, status, revision]);

  return createPortal(active && <div ref={tooltip} popover="manual" className={`app-tooltip${session || project ? ' session-tip' : ''}`}
    role="tooltip" data-side={active.anchor.dataset.tooltipSide} style={position ?? { left: -9999, top: -9999 }}>
    {session ? <SessionTooltip {...active}/> : project ? <>
      <div className="session-tip-heading"><strong>{active.text}</strong></div>
      <div className="session-tip-details project-tip-path"><Folder size={14} aria-hidden="true"/><span>{project}</span></div>
      {status && <div className="session-tip-details project-tip-git">
        {status.state === 'ready' ? <>
          <div><GitBranch size={14} aria-hidden="true"/><span><bdi>{status.branch ?? (zh ? '游离 HEAD' : 'Detached HEAD')}</bdi></span></div>
          <span>{status.grouped ? zh ? `${status.changedCount} 项改动` : `${status.changedCount} changes`
            : status.changedCount ? zh ? `${status.changedCount} 个文件有改动`
            : `${status.changedCount} ${status.changedCount === 1 ? 'file' : 'files'} changed` : zh ? '无改动' : 'No changes'}</span>
        </> : status.state === 'not-git' ? zh ? '非 Git 仓库' : 'Not a Git repository'
          : zh ? 'Git 状态不可用' : 'Git status unavailable'}
      </div>}
    </> : active.text}
  </div>, document.body);
}
