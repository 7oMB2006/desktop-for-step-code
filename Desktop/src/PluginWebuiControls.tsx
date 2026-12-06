import { useEffect, useId, useRef, useState } from 'react';
import { Play, RotateCcw, Save, Square } from 'lucide-react';
import type { PluginPackage, PluginWebuiServiceAction, PluginWebuiServiceState } from './capabilities';
import { capabilityErrorText } from './capability-errors';
import type { DesktopBridge } from './contracts';

type Control = NonNullable<DesktopBridge['pluginWebuiService']>;
type Request = PluginWebuiServiceAction['action'];

export function PluginWebuiControls({ pkg, control, active, locked, language, onSuccess }: {
  pkg: PluginPackage & { webui: NonNullable<PluginPackage['webui']> };
  control: Control; active: boolean; locked: boolean; language: string; onSuccess(): void;
}) {
  const zh = language === 'zh';
  const t = (cn: string, en: string) => zh ? cn : en;
  const inputId = useId();
  const [state, setState] = useState<PluginWebuiServiceState>();
  const [mode, setMode] = useState<'default' | 'custom'>('default');
  const [port, setPort] = useState('');
  const [pending, setPending] = useState<Request>();
  const [error, setError] = useState('');
  const loaded = useRef(false);
  const action = useRef(false);
  const epoch = useRef(0);
  const applyState = (next: PluginWebuiServiceState) => {
    setState(next);
    setMode(next.customPort === null ? 'default' : 'custom');
    setPort(String(next.customPort ?? pkg.webui.port));
    loaded.current = true;
  };
  useEffect(() => {
    if (!active || locked) return;
    let cancelled = false, polling = false;
    const read = async () => {
      if (action.current || polling) return;
      polling = true;
      const rev = epoch.current;
      try {
        const next = await control({ ref: pkg.ref, action: 'status' });
        if (cancelled || rev !== epoch.current || action.current) return;
        if (loaded.current) setState(next);
        else { applyState(next); setError(''); }
      } catch (failure) {
        if (!cancelled && !loaded.current) setError(capabilityErrorText(failure, zh));
      } finally { polling = false; }
    };
    void read();
    const interval = setInterval(() => void read(), 5000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [active, locked, control, pkg.ref, pkg.webui.port, zh]);

  const custom = mode === 'default' ? null : Number(port);
  const invalid = custom !== null && (!/^[0-9]{1,5}$/u.test(port) || custom < 1 || custom > 65535);
  const dirty = !!state && custom !== state.customPort;
  const running = state?.state === 'running';
  const unavailable = locked || !state;
  const run = async (operation: Exclude<Request, 'status'>) => {
    if (action.current || unavailable || operation !== 'stop' && invalid) return;
    action.current = true;
    epoch.current++;
    setPending(operation);
    setError('');
    try {
      const ref = pkg.ref;
      const next = await control(operation === 'stop' ? { ref, action: operation }
        : { ref, action: operation, port: custom });
      if (operation === 'stop') setState(next);
      else applyState(next);
      onSuccess();
    } catch (failure) {
      try { setState(await control({ ref: pkg.ref, action: 'status' })); }
      catch { /* Preserve the error from the explicit action. */ }
      setError(capabilityErrorText(failure, zh));
    } finally { setPending(undefined); action.current = false; }
  };
  const status = pending === 'start' ? t('正在启动', 'Starting')
    : pending === 'stop' ? t('正在停止', 'Stopping')
    : pending === 'restart' ? t('正在重启', 'Restarting')
    : pending === 'save' ? t('正在保存', 'Saving')
    : running ? t('运行中 · DFSC 托管', 'Running · managed by DFSC')
    : state?.state === 'occupied' ? t('已选端口被占用', 'Selected port is occupied')
    : state ? t('未启动', 'Stopped') : t('待确认', 'Not yet confirmed');
  const address = `http://127.0.0.1:${state?.activePort ?? state?.customPort ?? pkg.webui.port}${pkg.webui.path}`;
  const interruption = t('这会关闭已打开的内置 WebUI 标签，中断正在进行的合成。', 'This closes built-in WebUI tabs and can interrupt synthesis.');
  return <section className="pc-webui-service" aria-label={t('WebUI 服务', 'WebUI service')}>
    <div className="pc-webui-status">
      <strong>{t('本机服务', 'Local service')}</strong>
      <span role="status" data-state={pending ? 'pending' : state?.state}>{status}</span>
      <code>{address}</code>
    </div>
    <div className="pc-webui-fields">
      <div className="pc-webui-field">
        <span>{t('端口', 'Port')}</span>
        <div className="segmented" role="group" aria-label={t('端口模式', 'Port mode')}>
          <button type="button" aria-pressed={mode === 'default'} disabled={unavailable || !!pending}
            onClick={() => { setMode('default'); setError(''); }}>{t('默认', 'Default')} · {pkg.webui.port}</button>
          <button type="button" aria-pressed={mode === 'custom'} disabled={unavailable || !!pending}
            onClick={() => { setMode('custom'); setError(''); }}>{t('自定义', 'Custom')}</button>
        </div>
      </div>
      {mode === 'custom' && <div className="pc-webui-field pc-field">
        <label htmlFor={inputId}>{t('自定义端口', 'Custom port')}</label>
        <input id={inputId} inputMode="numeric" value={port} disabled={unavailable || !!pending}
          aria-invalid={invalid || undefined} onChange={event => { setPort(event.target.value); setError(''); }}/>
      </div>}
    </div>
    <div className="pc-webui-actions">
      {running ? <>
        <button type="button" disabled={unavailable} aria-disabled={!!pending} title={interruption} onClick={() => void run('stop')}>
          <Square size={14}/>{t('停止 WebUI', 'Stop WebUI')}</button>
        <button type="button" disabled={unavailable || invalid} aria-disabled={!!pending} title={interruption} onClick={() => void run('restart')}>
          <RotateCcw size={14}/>{dirty ? t('应用端口并重启', 'Apply port and restart') : t('重启 WebUI', 'Restart WebUI')}</button>
      </> : <>
        <button type="button" className="primary" disabled={unavailable || invalid} aria-disabled={!!pending}
          onClick={() => void run('start')}><Play size={14}/>{t('启动 WebUI', 'Start WebUI')}</button>
        {dirty && <button type="button" disabled={unavailable || invalid} aria-disabled={!!pending}
          onClick={() => void run('save')}><Save size={14}/>{t('保存端口', 'Save port')}</button>}
      </>}
    </div>
    {invalid && <p className="cap-error">{t('请输入 1 至 65535 之间的整数。', 'Enter a whole number from 1 to 65535.')}</p>}
    {error && <p className="cap-error" role="alert">{error}</p>}
  </section>;
}
