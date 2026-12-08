import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AppWindow, LocateFixed, Monitor, PanelRight, X } from 'lucide-react';
import type { PluginFrontendAction, PluginFrontendInstance, PluginFrontendSurface, PluginPackage } from './capabilities';
import { capabilityErrorText } from './capability-errors';

export function PluginFrontendsPanel({ pkg, control, subscribe, openSidebar, active, locked, windows, language, children }: {
  pkg: PluginPackage;
  control?(input: PluginFrontendAction): Promise<PluginFrontendInstance[]>;
  subscribe?(callback: () => void): () => void;
  openSidebar?: (ref: string, entry: string) => Promise<PluginFrontendInstance[]>;
  active: boolean; locked: boolean; windows: boolean; language: string;
  children?: ReactNode;
}) {
  const [instances, setInstances] = useState<PluginFrontendInstance[]>([]);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<unknown>();
  const [readError, setReadError] = useState<unknown>();
  const flight = useRef(false);
  const sequence = useRef(0);
  const zh = language === 'zh';
  const t = (cn: string, en: string) => zh ? cn : en;

  useEffect(() => {
    if (!active || !control) return;
    let live = true;
    const refresh = () => {
      const id = ++sequence.current;
      void control({ action: 'list', ref: pkg.ref }).then(next => {
        if (!live || id !== sequence.current) return;
        setInstances(next);
        setReadError(undefined);
      }).catch(error => { if (live && id === sequence.current) setReadError(error); });
    };
    const release = subscribe?.(refresh);
    refresh();
    return () => { live = false; release?.(); };
  }, [active, control, pkg.ref, subscribe]);

  async function act(input: PluginFrontendAction) {
    if (flight.current || locked || !control) return;
    flight.current = true;
    setPending(true);
    setActionError(undefined);
    try {
      if (input.action === 'open' && input.surface === 'sidebar' && openSidebar)
        await openSidebar(input.ref, input.entry);
      else await control(input);
      const id = ++sequence.current;
      const next = await control({ action: 'list', ref: input.ref });
      if (id === sequence.current) { setInstances(next); setReadError(undefined); }
    } catch (error) { setActionError(error); }
    finally { flight.current = false; setPending(false); }
  }
  const names: Record<PluginFrontendSurface, string> = {
    sidebar: t('右栏', 'Right panel'), window: t('独立窗口', 'Window'), floating: t('桌面浮窗', 'Desktop window'),
  };
  const Icons = { sidebar: PanelRight, window: AppWindow, floating: Monitor };
  const disabled = locked || pending;
  return <section className="pc-form-section pc-frontend-list">
    <header className="pc-section-title">
      <h3>{t('前端入口', 'Frontend entries')}</h3>
      {instances.length > 0 && <button type="button" className="pc-check-updates" disabled={disabled}
        onClick={() => void act({ action: 'close-all', ref: pkg.ref })}><X size={14}/>
        {children ? t('关闭随包页面', 'Close packaged pages') : t('关闭全部前端', 'Close all frontends')}</button>}
    </header>
    {(actionError !== undefined || readError !== undefined) && <p role="alert" className="cap-error">
      {capabilityErrorText(actionError ?? readError, zh)}</p>}
    {control && pkg.frontends?.map(entry => <section className="pc-frontend-row" aria-label={entry.title} key={entry.id}>
      <h4>{entry.title}</h4>
      {entry.surfaces.map(surface => {
        const runs = instances.filter(run => run.entry === entry.id && run.surface === surface);
        const supported = surface !== 'floating' || windows;
        const Icon = Icons[surface];
        const label = surface === 'sidebar' ? t('在右栏打开', 'Open in right panel') : surface === 'window'
          ? runs.length ? t('显示独立窗口', 'Show window') : t('在窗口打开', 'Open in window')
          : runs.length ? t('找回桌面浮窗', 'Find desktop window') : t('打开桌面浮窗', 'Open desktop window');
        const attributes = surface === 'floating' && entry.floating ? [
          entry.floating.movable && t('可移动', 'Movable'),
          entry.floating.alwaysOnTop && t('置顶', 'Always on top'),
          entry.floating.shaped && t('轮廓输入', 'Shaped input'),
        ].filter(Boolean) : [];
        return <div className="pc-capability-row pc-frontend-placement" key={surface}>
          <Icon size={16} aria-hidden="true"/>
          <div><strong>{names[surface]}</strong><p>{[
            supported ? runs.length ? t(`已打开 · ${runs.length}`, `Open · ${runs.length}`) : t('未打开', 'Closed')
              : t('仅支持 Windows', 'Windows only'),
            ...attributes,
          ].join(' · ')}</p></div>
          <div className="pc-frontend-actions">
            <button type="button" disabled={disabled || !supported || surface === 'sidebar' && !openSidebar}
              onClick={() => void act({ action: 'open', ref: pkg.ref, entry: entry.id, surface })}>
              {surface === 'floating' && runs.length ? <LocateFixed size={14}/> : <Icon size={14}/>}<span>{label}</span>
            </button>
            {runs.map((run, index) => {
              const close = t(`关闭${names[surface]}`, `Close ${names[surface].toLowerCase()}`)
                + (runs.length > 1 ? ` ${index + 1}` : '');
              return <button type="button" key={run.id} className="icon-button" aria-label={close}
                data-tooltip={close} disabled={disabled} onClick={() => void act({ action: 'close', ref: pkg.ref, id: run.id })}><X size={15}/></button>;
            })}
          </div>
        </div>;
      })}
    </section>)}
    {children}
  </section>;
}
