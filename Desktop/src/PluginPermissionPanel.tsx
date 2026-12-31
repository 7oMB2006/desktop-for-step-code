import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { DesktopBridge } from './contracts';
import type { PluginCaller, PluginDecision, PluginLimits, PluginPermissionRequest, PluginPermissionSnapshot } from './plugin-permissions';
import { PluginConfigurationEnumField } from './PluginConfigurationForm';
import { capabilityErrorText } from './CapabilitySettings';

export function PluginPermissionPanel({ pkgRef, pluginName, request, language }: {
  pkgRef: string; pluginName: string; request: DesktopBridge['pluginPermissions']; language: string;
}) {
  const t = (cn: string, en: string) => language === 'zh' ? cn : en;
  const localLabel = (name: string) => name === 'agent.follow' ? t('跨工作区跟随当前本地会话状态', 'Follow local activity across workspaces')
    : name === 'agent.sessions' ? t('所有工作区的本地会话匿名状态和当前选择', 'Anonymous local states and selection across workspaces')
    : name === 'frontend.channel' ? t('同一安装内已授权页面间的文本和连接事件', 'Text and presence between authorized pages of this installation') : undefined;
  const [state, setState] = useState<PluginPermissionSnapshot>();
  const [pending, setPending] = useState(false), [error, setError] = useState('');
  const [caller, setCaller] = useState<PluginCaller>();
  const [review, setReview] = useState<PluginPermissionRequest>();
  const [limits, setLimits] = useState<PluginLimits>({});
  const [refresh, setRefresh] = useState(false);
  const serial = useRef(0);
  const confirmation = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = confirmation.current;
    if (!review || !dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [review]);
  const run = async (input: PluginPermissionRequest) => {
    const seq = ++serial.current;
    setPending(true); setError(''); setReview(undefined);
    try {
      const next = await request(input);
      if (seq !== serial.current) return;
      setState(next);
      if (input.action === 'read' || input.action === 'budget') setLimits(next.usage.limits);
    } catch (e) {
      if (input.action !== 'read' && seq === serial.current && String(e).includes('stale-configuration')) setRefresh(true);
      if (seq === serial.current) setError(capabilityErrorText(e, language === 'zh'));
    } finally { if (seq === serial.current) setPending(false); }
  };
  const read = () => void run({ ref: pkgRef, action: 'read', measure: true });
  useEffect(() => { read(); return () => { serial.current++; }; }, [pkgRef]);
  useEffect(() => window.desktop?.onEvent?.(event => {
    if (event.type === 'desktop_plugin_permissions_changed') setRefresh(true);
  }), []);
  useEffect(() => {
    if (!refresh || pending || review) return;
    setRefresh(false);
    const seq = ++serial.current;
    void request({ ref: pkgRef, action: 'read', measure: true }).then(next => {
      if (seq !== serial.current) return;
      setState(next);
      setLimits(previous => JSON.stringify(previous) === JSON.stringify(state?.usage.limits) ? next.usage.limits : previous);
    }).catch(e => {
      if (seq === serial.current) setError(capabilityErrorText(e, language === 'zh'));
    });
  }, [refresh, pending, review]);
  const callers = { frontend: t('插件前端', 'Frontend'), agent: 'Agent / MCP', background: t('后台自动化', 'Automation') };
  const choices = [
    { value: 'reset', label: t('未设置', 'Default') }, { value: 'ask', label: t('每次询问', 'Ask each time') },
    { value: 'session', label: t('本次运行允许', 'Until quit') }, { value: 'allow', label: t('持续允许', 'Always allow') },
    { value: 'deny', label: t('禁止', 'Block') },
  ];
  const units = { requests: t('调用次数', 'Requests'), outputTokens: t('输出 Token 上限', 'Output tokens'),
    audioSeconds: t('识别秒数', 'ASR seconds'), characters: t('合成字符数', 'TTS characters') };
  const available = (Object.keys(callers) as PluginCaller[]).filter(key => state?.rows.some(row => row.caller === key));
  const source = caller && available.includes(caller) ? caller : available[0];
  const target = { ref: pkgRef, revision: state?.revision ?? '' };
  const storage = state?.localStorage;
  const size = (bytes: number | null) => bytes === null ? t('无法统计', 'Unavailable')
    : bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`;
  const reviewed = review?.action === 'change' && state?.rows.find(row => row.id === review.id);
  const reviewTitle = review?.action === 'change' ? t('确认授权', 'Confirm permission')
    : review?.action === 'revoke' ? t('撤销全部授权', 'Revoke all permissions')
    : review?.action === 'clear-cache' ? t('清除缓存', 'Clear cache')
    : review?.action === 'clear-data' ? t('删除托管数据', 'Delete managed data')
    : t('清除偏好', 'Clear preferences');
  return <div className="pc-host-form">
    <div className="pc-section-title"><h3>{state?.rows.some(row => localLabel(row.capability))
      ? t('插件权限', 'Plugin permissions') : t('模型和账户权限', 'Model and account permissions')}</h3>
      <button className="icon-button" disabled={pending} aria-label={t('刷新权限', 'Refresh permissions')} onClick={read}>
        <RefreshCw size={14}/></button></div>
    {error && <p role="alert" className="cap-error">{error}</p>}
    {state && <>
      {state.rows.some(row => localLabel(row.capability)) && <p className="pc-host-runtime">
        {t('本机状态和窗口通信按安装入口授权，不依赖模型共享。', 'Local status and messaging are granted per installed entry, independently of model sharing.')}</p>}
      {(!state.rows.length || state.rows.some(row => !localLabel(row.capability))) && <p className="pc-host-runtime">{state.channel ? `${state.channel === 'plan' ? 'Step Plan' : 'Step API'} · ${state.region}`
        : t('未连接账户', 'No account connected')}
        <span>{state.shared ? t('当前工作区', 'Current workspace') : t('未共享该来源', 'Source not shared')}</span></p>}
      <dialog ref={confirmation} className="pc-dialog" aria-label={reviewTitle}
        onCancel={event => { event.preventDefault(); setReview(undefined); }}>
        {review && <>
        <header><h2>{reviewTitle}</h2></header>
        <p><strong>{pluginName}</strong></p>
        {reviewed ? <>
          <p>{callers[reviewed.caller]} · {reviewed.entry}<br/>
            {reviewed.capability} · {localLabel(reviewed.capability) || reviewed.destination || reviewed.model || t('只读', 'Read only')}</p>
          <p>{localLabel(reviewed.capability) ? t('允许此入口自动连接，独立窗口在工作台关闭后仍可使用此权限。', 'This entry may connect automatically. Separate windows can stay connected after the workbench closes.')
            : t('允许后自动请求也可使用此权限，可能消耗额度。', 'Automatic requests can also use this permission. Charges may apply.')}</p>
        </> : <p>{review.action === 'change' ? t('权限已变化，请刷新。', 'Permissions changed. Refresh to continue.')
          : review.action === 'clear' ? state.backgroundAdjustments
            ? t('清除此插件的所有偏好和壁纸调节记录？当前壁纸保持不变。此操作无法撤销。',
              'Erase all preferences and wallpaper adjustments for this plugin? The current wallpaper stays unchanged. This cannot be undone.')
            : t('清除所有工作区和账户的插件偏好？此操作无法撤销。', 'Erase preferences across workspaces and accounts? This cannot be undone.')
          : review.action === 'clear-data' ? t('永久删除此插件的托管数据？偏好、缓存和旧版目录会保留。', 'Permanently delete managed data? Preferences, cache and legacy files will remain.')
          : review.action === 'clear-cache' ? t('清除此插件的缓存？下次运行可能需要重新下载。', 'Clear this plugin’s cache? Files may need to be downloaded again.')
          : t('撤销所有入口的授权并中止调用？已产生的费用无法撤回。', 'Revoke all access and abort requests? Incurred charges cannot be reversed.')}</p>}
        <footer>
          <button onClick={() => setReview(undefined)}>{t('取消', 'Cancel')}</button>
          <button className="primary" disabled={pending || (review.action === 'change' && !reviewed)}
            onClick={() => void run(review)}>{review.action === 'change'
              ? choices.find(choice => choice.value === review.decision)?.label : t('确认', 'Confirm')}</button>
        </footer>
        </>}
      </dialog>
      <fieldset className="pc-form-fields" disabled={pending}>
        {available.length > 0 && <div className="pc-mode">{available.map(key => <button key={key} aria-pressed={key === source}
          onClick={() => setCaller(key)}>{callers[key]}</button>)}</div>}
        {source === 'background' && <p className="pc-hint">{t('后台不会弹出询问。未明确允许时拒绝调用。',
          'Automation cannot prompt. Requests require explicit permission.')}</p>}
        <ul className="pc-host-routes">{state.rows.filter(row => row.caller === source).map(row =>
          <li className="pc-host-route-grid" key={row.id}>
            <strong>{row.entry}</strong><strong>{row.capability}</strong>
            <div className="pc-host-route-state">{localLabel(row.capability) || row.destination || row.model || t('只读', 'Read only')}</div>
            <div className="pc-host-route-field"><PluginConfigurationEnumField
              field={{ label: `${row.entry} · ${row.capability} ${row.model}`, options: choices }}
              disabled={pending || !row.shared} value={row.decision ?? 'reset'} onChange={value => {
                const input = { ...target, action: 'change' as const, id: row.id, decision: value as PluginDecision | 'reset' };
                if (value === 'allow' || value === 'session') setReview(input);
                else void run(input);
              }}/></div>
          </li>)}</ul>
        <section className="pc-form-section">
          <h3>{t('每日预算', 'Daily budget')} · UTC</h3>
          <p className="pc-hint">{t('所有入口共用。留空不限，0 禁用。按请求上限预留，非实际账单；无法计量时拒绝受限调用。',
            'Shared across entries. Blank means unlimited, zero blocks use. Reserved upper bounds are not bills. Unmetered requests subject to a limit are blocked.')}</p>
          <form onSubmit={event => { event.preventDefault(); void run({ ...target, action: 'budget', limits }); }}>
            <div className="pc-generic-fields">{(Object.keys(units) as (keyof typeof units)[]).map(key =>
              <label className="pc-field" key={key}><span className="pc-generic-label">{units[key]} · {state.usage.used[key] ?? 0}</span>
                <input type="number" min={0} max={Number.MAX_SAFE_INTEGER} step={1} value={limits[key] ?? ''}
                  placeholder={t('不限', 'Unlimited')} onChange={event => {
                    const next = { ...limits };
                    if (!event.target.value) delete next[key];
                    else next[key] = event.target.valueAsNumber;
                    setLimits(next);
                  }}/></label>)}</div>
            <button type="submit" disabled={JSON.stringify(limits) === JSON.stringify(state.usage.limits)}>{t('保存预算', 'Save budget')}</button>
          </form>
        </section>
        <div className="pc-check-row">
          <button onClick={() => setReview({ ...target, action: 'revoke' })}>{t('撤销全部授权', 'Revoke all permissions')}</button>
        </div>
        {(state.storage || state.backgroundAdjustments || storage) && <section className="pc-form-section">
          <h3>{t('插件存储', 'Plugin storage')}</h3>
          {storage?.running && <p className="pc-hint">{t('请先停止前端服务，再清除托管数据或缓存。', 'Stop the frontend service before clearing managed data or cache.')}</p>}
          {(state.storage || state.backgroundAdjustments || storage?.preferences) ? <div className="pc-check-row">
            <button onClick={() => setReview({ ...target, action: 'clear' })}>{t('清除插件偏好', 'Clear plugin preferences')}</button>
            {storage && <span className="pc-hint">{size(storage.preferences)}</span>}
          </div> : null}
          {(['data', 'cache'] as const).map(area => storage?.[area] !== undefined && <div key={area} className="pc-check-row">
            <button disabled={storage.running}
              onClick={() => setReview({ ...target, action: area === 'data' ? 'clear-data' : 'clear-cache' })}>
              {area === 'data' ? t('清除托管数据', 'Clear managed data') : t('清除缓存', 'Clear cache')}</button>
            <span className="pc-hint">{size(storage[area])}</span>
          </div>)}
        </section>}
      </fieldset>
    </>}
  </div>;
}
