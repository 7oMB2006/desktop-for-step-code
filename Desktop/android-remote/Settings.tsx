import { useCallback, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Link2, SunMoon, Unlink, X } from 'lucide-react';
import { AppMenu, type AppMenuItem } from '../src/AppMenu';
import { DisclosureChevron } from '../src/DisclosureChevron';
import type { AndroidPreferenceControls } from './preferences';
import { translate, type Connection } from './transport';
import '../src/settings-dialog.css';
import './settings.css';

function PreferenceSelect({ label, value, items, active, onChange }: {
  label: string; value: string; items: AppMenuItem[]; active: boolean; onChange(value: string): void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const expanded = active && open;
  return <div className="android-settings-select">
    <span id={`${id}-label`}>{label}</span>
    <button ref={trigger} type="button" aria-labelledby={`${id}-label ${id}-value`}
      aria-haspopup="menu" aria-expanded={expanded} aria-controls={`${id}-menu`} popoverTarget={`${id}-menu`}
      onClick={event => { event.preventDefault(); setOpen(current => !current); }}
      onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); } }}>
      <span id={`${id}-value`}>{items.find(item => item.id === value)?.label}</span><DisclosureChevron/>
    </button>
    <AppMenu id={`${id}-menu`} anchor={trigger} open={expanded} label={label} items={items} selected={value}
      insideDialog onClose={close} onSelect={onChange}/>
  </div>;
}

export function AndroidSettings({ id, dialog, open, connection, prefs, onDisconnect, close, onClose }: {
  id: string; dialog: RefObject<HTMLDialogElement | null>; connection: Connection; prefs: AndroidPreferenceControls;
  open: boolean; onDisconnect(): void; close(): void; onClose(): void;
}) {
  const t = translate(connection.language);
  const titleId = useId();
  const [tab, setTab] = useState<'general' | 'connection'>('general');
  const tabs = [
    ['general', SunMoon, t('通用', 'General')],
    ['connection', Link2, t('连接', 'Connection')],
  ] as const;
  const closeLabel = t('关闭设置', 'Close settings');
  const disconnect = t('断开此设备', 'Disconnect device');
  const permission = (granted?: boolean) => granted ? t('已授权', 'Granted') : t('未授权', 'Not granted');
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    element.showModal();
    return () => element.close();
  }, [dialog, open]);
  return <dialog id={id} ref={dialog} className="android-settings-frame" aria-labelledby={titleId} inert={!open}
    onClick={event => { if (event.target === event.currentTarget) close(); }}
    onCancel={event => { event.preventDefault(); close(); }} onClose={onClose}>
    <section className="settings-dialog">
      <header><h2 id={titleId}>{t('设置', 'Settings')}</h2>
        <button type="button" className="icon-button" aria-label={closeLabel} data-tooltip={closeLabel}
          autoFocus onClick={close}><X size={19}/></button>
      </header>
      <div className="settings-layout">
        <nav aria-label={t('设置分类', 'Settings categories')}>
          {tabs.map(([id, Icon, title]) => <button key={id} type="button" className={tab === id ? 'selected' : undefined}
            aria-label={title} data-tooltip={title} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>
            <Icon size={17}/><span>{title}</span>
          </button>)}
        </nav>
        <div className="settings-content" key={tab}>
          <h3>{tab === 'general' ? tabs[0][2] : tabs[1][2]}</h3>
          {tab === 'general' ? <>
            <PreferenceSelect label={t('主题', 'Theme')} active={open} value={prefs.value.theme}
              items={[{ id: 'system', label: t('跟随系统', 'System') }, { id: 'light', label: t('浅色', 'Light') }, { id: 'dark', label: t('深色', 'Dark') }]}
              onChange={theme => prefs.update({ theme })}/>
            <PreferenceSelect label={t('工作台语言', 'Workbench language')} active={open} value={prefs.value.language}
              items={[{ id: 'system', label: t('跟随系统', 'System') }, { id: 'zh', label: '简体中文' }, { id: 'en', label: 'English' }]}
              onChange={language => prefs.update({ language })}/>
          </> : <>
            <dl className="android-settings-connection">
              <div><dt>{t('局域网状态', 'LAN status')}</dt><dd><i/>{t('已连接', 'Connected')}</dd></div>
              {connection.host && <div><dt>{t('Desktop 地址', 'Desktop address')}</dt><dd>{connection.host}</dd></div>}
              <div><dt>{t('发送消息', 'Send messages')}</dt><dd>{permission(connection.canSend)}</dd></div>
              <div><dt>{t('审批、提问与停止', 'Decisions and stopping')}</dt><dd>{permission(connection.canControl)}</dd></div>
              <div><dt>{t('代我批准', 'Approve for Me')}</dt><dd>{permission(connection.canSend && connection.canAutoApprove)}</dd></div>
              {connection.projectTools && <div><dt>{t('管理定时任务', 'Manage schedules')}</dt><dd>{permission(connection.canSchedule)}</dd></div>}
            </dl>
            <button type="button" className="android-settings-disconnect" onClick={onDisconnect}><Unlink size={16}/>{disconnect}</button>
          </>}
        </div>
      </div>
    </section>
  </dialog>;
}
