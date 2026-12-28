import { useEffect, useRef, useState } from 'react';
import { KeyRound, LogIn, RefreshCw, SlidersHorizontal, X } from 'lucide-react';
import { DisclosureSelect } from './DisclosureSelect';
import type { SshApi, SshConnection, SshHost, SshModelServices as Services, SshRegion, SshWorkspaceBridge } from './ssh-workspace';

type Props = { bridge: SshWorkspaceBridge; connection: SshConnection; host: SshHost; zh: boolean };

export function SshModelServices(props: Props) {
  const [show, setShow] = useState(false);
  return <>
    <button type="button" onClick={() => setShow(true)}><SlidersHorizontal size={15}/>{props.zh ? '模型服务' : 'Model services'}</button>
    {show && <ServicesDialog {...props} close={() => setShow(false)}/>}
  </>;
}

function ServicesDialog({ bridge, connection, host, zh, close }: Props & { close: () => void }) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const dialog = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState<Services>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [edit, setEdit] = useState(false);
  const [remove, setRemove] = useState<'step' | 'api'>();
  const [region, setRegion] = useState<SshRegion>('step_plan');
  const [waiting, setWaiting] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const dirty = useRef(false);
  const login = useRef<string | undefined>(undefined);
  const epoch = connection.epoch;
  const id = connection.id;
  const refresh = async () => {
    const value = await bridge.call(id, 'models.status', { epoch });
    setStatus(value);
    setRegion(value.step === 'step_plan_oversea' ? value.step : 'step_plan');
  };
  const task = async (run: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setIssue(''); setRemove(undefined);
    try { await run(); }
    catch { setIssue(t('未能确认结果。请刷新远端配置后再试。', 'Result not confirmed. Refresh remote settings before retrying.')); }
    finally { setBusy(false); }
  };
  const cancelLogin = async () => {
    const actionId = login.current;
    if (!actionId) return;
    login.current = undefined;
    await bridge.call(id, 'models.cancel', { epoch, actionId });
  };
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    void task(refresh);
    return () => { element.close(); void cancelLogin().catch(() => {}); };
  }, []);
  const authorize = () => task(async () => {
    const actionId = crypto.randomUUID();
    login.current = actionId;
    setWaiting(true);
    try {
      await bridge.loginStep(id, { epoch, actionId, region });
      while (login.current === actionId) {
        const receipt = await bridge.call(id, 'operation.status', { epoch, actionId });
        if (login.current !== actionId) break;
        if (receipt?.status === 'completed') { login.current = undefined; break; }
        if (!receipt || receipt.status === 'rejected' || receipt.status === 'unknown') throw new Error('Login failed');
        await new Promise(resolve => setTimeout(resolve, 1200));
      }
      if (dialog.current) await refresh();
    } finally {
      setWaiting(false);
      await cancelLogin();
    }
  });
  const dismiss = () => {
    if (dirty.current) { setConfirmDiscard(true); return; }
    if (edit || remove) { setEdit(false); setRemove(undefined); setIssue(''); return; }
    close();
  };
  const configured = status?.api;
  const manage = (service: 'api' | 'step') => remove === service ? <>
    <button type="button" onClick={() => setRemove(undefined)}>{t('取消', 'Cancel')}</button>
    <button type="button" disabled={busy} onClick={() => void task(async () => {
      await bridge.call(id, 'models.remove', { epoch, actionId: crypto.randomUUID(), service });
      await refresh();
    })}>{service === 'step' ? t('确认退出远端账号', 'Confirm remote sign out') : t('确认移除远端 API', 'Confirm remote API removal')}</button>
  </> : <button type="button" disabled={busy || status?.locked} onClick={() => setRemove(service)}>
    {service === 'step' ? t('退出登录', 'Sign out') : t('移除', 'Remove')}</button>;
  return <dialog className="small-dialog ssh-services" ref={dialog} aria-label={t('远端模型服务', 'Remote model services')}
    onCancel={event => { event.preventDefault(); if (!busy || waiting) dismiss(); }}>
    <header><div><h2>{t('模型服务', 'Model services')} · {host.label}</h2>
      <small>{host.username}@{host.hostname}:{host.port}</small></div>
      <button type="button" className="icon-button" aria-label={t('关闭', 'Close')} disabled={busy && !waiting} onClick={dismiss}><X size={16}/></button>
    </header>
    {issue && <p role="alert">{issue}</p>}
    {!status && busy && <p role="status">{t('正在读取远端配置', 'Loading remote settings')}</p>}
    {status && !edit && <>
      <p className="muted">{t('新会话默认模型', 'Default for new sessions')} · {status.active
        ? `${status.active.provider} / ${status.active.id}` : t('未指定', 'Not set')}</p>
      {status.locked && <p className="muted">{t('宿主已载入会话。更改凭据前，请等任务结束后停止宿主，再重新连接。',
        'Sessions are loaded. Finish active tasks, stop the host and reconnect before changing credentials.')}</p>}
      <div className="resource-row">
        <div><strong>{t('阶跃星辰', 'StepFun')}</strong>
          <small>{status.step ? status.step === 'api' ? 'API' : status.step === 'step_plan' ? 'Step Plan' : 'Step Plan Overseas' : t('未登录', 'Not signed in')}</small></div>
        {status.step ? manage('step') : waiting ? <>
          <span role="status">{t('等待浏览器授权', 'Waiting for browser authorization')}</span>
          <button type="button" onClick={() => void cancelLogin().catch(() => setIssue(t('取消未确认', 'Cancellation not confirmed')))}>{t('取消', 'Cancel')}</button>
        </> : <>
          <DisclosureSelect aria-label={t('阶跃地区', 'Step region')} disabled={busy || status.locked} value={region}
            onChange={e => setRegion(e.target.value as SshRegion)}>
            <option value="step_plan">{t('中国大陆', 'China')}</option><option value="step_plan_oversea">{t('海外', 'Overseas')}</option>
          </DisclosureSelect>
          <button type="button" disabled={busy || status.locked} onClick={authorize}><LogIn size={14}/>{t('登录阶跃星辰', 'Sign in to StepFun')}</button>
        </>}
      </div>
      <div className="resource-row">
        <div><strong>{t('自定义 API', 'Custom API')}</strong><small>{configured ? configured.baseUrl : t('未配置', 'Not configured')}</small>
          {status.missingKey && <small>{t('缺少密钥，请重新配置或移除。', 'Key missing. Reconfigure or remove this API.')}</small>}</div>
        {configured && manage('api')}
        {remove !== 'api' && <button type="button" disabled={busy || status.locked} onClick={() => { setRemove(undefined); setEdit(true); setIssue(''); }}>
          <KeyRound size={14}/>{t('配置 API', 'Configure API')}</button>}
      </div>
    </>}
    {!edit && <div className="button-row"><button type="button" disabled={busy} onClick={() => void task(refresh)}>
      <RefreshCw size={14}/>{t('刷新', 'Refresh')}</button></div>}
    {edit && <form autoComplete="off" onChange={() => { dirty.current = true; setConfirmDiscard(false); }}
      onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        const models = String(data.get('models')).trim().split(/[\s,，]+/).filter(Boolean);
        if (!models.length || models.length > 100 || models.some(m => !/^[\w./:-]{1,128}$/.test(m))) {
          setIssue(t('请输入有效的模型 ID。', 'Enter valid model IDs.')); return;
        }
        void task(async () => {
          const key = String(data.get('key')).trim();
          (form.elements.namedItem('key') as HTMLInputElement).value = '';
          await bridge.call(id, 'models.save', { epoch, actionId: crypto.randomUUID(), key, models: [...new Set(models)],
            baseUrl: String(data.get('baseUrl')).trim(), api: (configured?.api ?? data.get('api')) as SshApi });
          dirty.current = false; setEdit(false); await refresh();
        });
      }}>
      <fieldset disabled={busy}>
        <label>{t('协议', 'Protocol')}<DisclosureSelect name="api" disabled={!!configured} defaultValue={configured?.api}>
          <option value="openai-completions">OpenAI Chat Completions</option>
          <option value="openai-responses">OpenAI Responses</option>
          <option value="anthropic-messages">Anthropic Messages</option>
        </DisclosureSelect></label>
        <label>{t('服务地址', 'Base URL')}<input required name="baseUrl" type="url" readOnly={!!configured} defaultValue={configured?.baseUrl}
          placeholder="https://api.example.com/v1" maxLength={1024} spellCheck={false}/></label>
        <label>{t('模型 ID（逗号分隔，首项作为默认）', 'Model IDs (comma-separated, first is default)')}
          <input required name="models" defaultValue={configured?.models.join(', ')} spellCheck={false} maxLength={13000}/></label>
        <label>API Key<input type="password" required name="key" autoComplete="new-password" maxLength={8192}/></label>
        <p className="muted">{t(`密钥将经 SSH 保存到 ${host.label} 的独立配置中。`, `The key will be saved over SSH in the separate profile on ${host.label}.`)}</p>
        <div className="button-row">{confirmDiscard ? <>
          <button type="button" onClick={() => setConfirmDiscard(false)}>{t('继续编辑', 'Keep editing')}</button>
          <button type="button" onClick={() => { dirty.current = false; setConfirmDiscard(false); dismiss(); }}>{t('放弃更改', 'Discard changes')}</button>
        </> : <>
          <button type="button" onClick={dismiss}>{t('取消', 'Cancel')}</button>
          <button type="submit" className="primary">{busy ? t('正在保存', 'Saving') : t('保存到远端', 'Save on host')}</button>
        </>}</div>
      </fieldset>
    </form>}
  </dialog>;
}
