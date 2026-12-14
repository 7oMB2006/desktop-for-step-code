import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Shield, X } from 'lucide-react';
import type { BrowserBounds, PluginSidebarSnapshot } from './contracts';
import { RightPanelExpandButton } from './RightPanelExpandButton';
import { RightPanelWidthControl, type RightPanelWidth } from './RightPanelWidthControl';
import { MatrixPulse } from './WorkingIndicator';
import './right-webcontent.css';

export function PluginSidebarPanel({ snapshot, open, replaced, overlay, expanded, blocked, width, language,
  onWidthChange, onToggleExpanded, onClose }: {
  snapshot?: PluginSidebarSnapshot; open: boolean; replaced: boolean; overlay: boolean;
  expanded: boolean; blocked: boolean; width: 'standard' | 'wide'; language: 'zh' | 'en';
  onWidthChange: (value: RightPanelWidth) => void; onToggleExpanded: () => void; onClose: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [present, setPresent] = useState(open);
  const [error, setError] = useState('');
  const context = snapshot?.context;
  const selected = snapshot?.tabs.find(tab => tab.id === snapshot.activeId);
  const t = (cn: string, en: string) => language === 'zh' ? cn : en;
  const title = selected?.title ?? t('插件面板', 'Plugin panel');
  if (open && !present) setPresent(true);

  useEffect(() => {
    if (open || !present) return;
    const timer = setTimeout(() => setPresent(false), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 260);
    return () => clearTimeout(timer);
  }, [open, present]);
  useEffect(() => { setError(''); }, [open, selected?.id]);
  useLayoutEffect(() => {
    const bridge = window.desktop;
    if (context === undefined || !bridge?.pluginSidebarLayout) return;
    const layout = (bounds: BrowserBounds | null) => void bridge.pluginSidebarLayout!(bounds, context).catch(() => {});
    if (!open || replaced || blocked || !selected || selected.error) { layout(null); return; }
    const element = host.current;
    if (!element) return;
    const shell = element.parentElement;
    let last = '';
    let frame = 0;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const bounds = rect.width >= 1 && rect.height >= 1
        ? { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }
        : null;
      const key = JSON.stringify(bounds);
      if (key !== last) { last = key; layout(bounds); }
    };
    // The opening translation changes position without resizing the viewport.
    const followMotion = () => { measure(); frame = requestAnimationFrame(followMotion); };
    const startMotion = (event: TransitionEvent) => {
      if (event.target === shell && event.propertyName === 'transform' && !frame)
        frame = requestAnimationFrame(followMotion);
    };
    const stopMotion = (event: TransitionEvent) => {
      if (event.target !== shell || event.propertyName !== 'transform') return;
      cancelAnimationFrame(frame);
      frame = 0;
      measure();
    };
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(element);
    shell?.addEventListener('transitionrun', startMotion);
    shell?.addEventListener('transitionend', stopMotion);
    shell?.addEventListener('transitioncancel', stopMotion);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      shell?.removeEventListener('transitionrun', startMotion);
      shell?.removeEventListener('transitionend', stopMotion);
      shell?.removeEventListener('transitioncancel', stopMotion);
      window.removeEventListener('resize', measure);
      layout(null);
    };
  }, [context, selected?.id, selected?.error, open, replaced, blocked]);

  return <div className={`right-webcontent-track plugin-sidebar-track${open ? ' is-open' : ''}${!open && present ? ' is-closing' : ''}${width === 'wide' ? ' is-wide' : ''}${overlay ? ' is-overlay' : ''}${replaced ? ' is-replaced' : ''}`}>
    <aside id="plugin-sidebar-panel" className={`right-webcontent-panel right-inspector-surface${expanded ? ' is-expanded' : ''}${open ? '' : ' is-closing'}`}
      style={{ visibility: present && !replaced ? undefined : 'hidden' }} aria-label={title} aria-hidden={!open} inert={!open}>
      <header className="right-panel-header">
        <h2 title={title}>{title}</h2>
        {selected?.hostPermissions && window.desktop?.pluginSidebarPermissions && context !== undefined
          && <button type="button" className="icon-button" title={t('宿主权限', 'Host permissions')}
            aria-label={t('宿主权限', 'Host permissions')}
            onClick={() => void window.desktop!.pluginSidebarPermissions!(selected.id, context)
              .catch(() => setError(t('无法打开宿主权限', 'Could not open host permissions')))}><Shield size={16}/></button>}
        <RightPanelWidthControl panel="plugin-sidebar" language={language} value={expanded ? 'fullscreen' : width}
          onChange={onWidthChange} onError={setError}/>
        <RightPanelExpandButton expanded={expanded} language={language} onToggle={onToggleExpanded}/>
        <button type="button" className="icon-button" aria-label={t('关闭右栏', 'Close right panel')} onClick={onClose}><X size={16}/></button>
      </header>
      {error && <p role="alert" className="right-webcontent-error">{error}</p>}
      <div className="right-webcontent-viewport plugin-sidebar-viewport" ref={host}>
        {selected?.error ? <div className="plugin-sidebar-status" role="alert">{t('插件面板加载失败', 'Could not load plugin panel')}</div>
          : selected?.loading ? <div className="plugin-sidebar-status" role="status"><MatrixPulse/>{t('加载中', 'Loading')}</div> : null}
      </div>
    </aside>
  </div>;
}
