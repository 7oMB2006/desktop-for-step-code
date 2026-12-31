import { useEffect, useRef, useState } from 'react';
import { ChevronRight, RefreshCw, Settings2 } from 'lucide-react';
import { ProviderPresetMark } from './ProviderBrand';
import type { CapabilityPlugin } from './capabilities';
import type { PluginCenterBridge } from './PluginCenter';
import { CapabilityPluginIconView } from './CapabilitySettings';
import { IconButton } from './IconButton';
import { pluginSources, sharedModel, type ModelServicesSettings } from './model-services';
import type { PluginPermissionSnapshot } from './plugin-permissions';

type Source = ReturnType<typeof pluginSources>[number];
type Mode = 'off' | 'selected' | 'all';
export function hasPluginPermissions(pkg: CapabilityPlugin['package']) {
  return Boolean(pkg?.provenance === 'recorded'
    && (pkg.hostSettingsAvailable || pkg.webui?.host || pkg.frontends?.some(entry => entry.host)));
}
export const pluginCapabilityNames: Record<string, [string, string]> = {
  'model.text': ['文本', 'Text'], 'model.image': ['识图', 'Vision'], 'model.video': ['视频', 'Video'],
  'model.asr': ['语音识别', 'ASR'], 'model.tts': ['语音合成', 'TTS'], 'account.voices': ['音色', 'Voices'],
  'model.audio': ['音频生成', 'Audio generation'], 'model.music': ['音乐生成', 'Music generation'],
  'model.transcription': ['文件转写', 'File transcription'], 'model.realtime': ['实时语音对话', 'Realtime voice'],
  'model.audiochat': ['语音对话', 'Voice chat'],
  'account.usage': ['账户用量', 'Account usage'], 'account.models': ['模型列表', 'Model list'],
};
function selection(group: Source, share: string[]) {
  const selected = [...group.models].filter(model => sharedModel(share, group.source, model));
  const mode: Mode = share.includes(group.source) ? 'all' : selected.length ? 'selected' : 'off';
  return { mode, selected };
}

function ShareDialog({ group, settings, bridge, zh, close }: {
  group: Source; settings: ModelServicesSettings; bridge: PluginCenterBridge; zh: boolean;
  close(saved?: ModelServicesSettings): void;
}) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const ref = useRef<HTMLDialogElement>(null);
  const { policy, revision } = settings;
  const initial = selection(group, policy.share);
  const [mode, setMode] = useState<Mode>(initial.mode);
  const [selected, select] = useState(initial.selected);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const dirty = mode !== initial.mode || mode === 'selected' && (selected.length !== initial.selected.length
    || selected.some(model => !initial.selected.includes(model)));
  const save = async () => {
    const share = policy.share.filter(key => key !== group.source && !key.startsWith(`${group.source}:`));
    if (mode === 'all') share.push(group.source);
    if (mode === 'selected') share.push(...selected.map(model => `${group.source}:${model}`));
    setBusy(true);
    try { close(await bridge.saveModelServices!({ revision, policy: { ...policy, share } })); }
    catch (e) {
      setBusy(false);
      setError(String(e).includes('model-services:stale')
        ? t('配置已更改，请取消后刷新。', 'Settings changed. Cancel and refresh.')
        : t('保存失败，请稍后重试。', 'Could not save. Try again.'));
    }
  };
  return <dialog className="pc-dialog" ref={ref} aria-label={group.name}
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <header><h2>{group.name}</h2></header>
    <p>{group.destination}</p>
    <div className="pc-mode">{(['off', 'selected', 'all'] as const).map((value, i) =>
      <button key={value} disabled={busy} aria-pressed={mode === value} onClick={() => setMode(value)}>
        {(zh ? ['不共享', '指定模型', '全部模型'] : ['Off', 'Selected', 'All models'])[i]}</button>)}</div>
    {mode === 'selected' && <fieldset className="pc-form-fields pc-share-models" disabled={busy}>
      {[...group.models].map(model => <label key={model} className="checkbox">
        <input type="checkbox" checked={selected.includes(model)} onChange={e =>
          select(e.target.checked ? [...selected, model] : selected.filter(value => value !== model))}/>{model}</label>)}
    </fieldset>}
    {mode === 'all' && <p>{t('包含今后新增的可用模型。', 'Includes future eligible models.')}</p>}
    {initial.mode !== 'off' && dirty && <p>{t('缩小范围可能中断插件调用。重新共享后，已有授权仍有效。',
      'Restricting access may interrupt plugin calls. Existing grants still apply when sharing resumes.')}</p>}
    {error && <p role="alert" className="cap-error">{error}</p>}
    <footer><button disabled={busy} onClick={() => close()}>{t('取消', 'Cancel')}</button>
      <button className="primary" disabled={busy || !dirty || mode === 'selected' && !selected.length}
        onClick={() => void save()}>{t('保存', 'Save')}</button></footer>
  </dialog>;
}

export function PluginAccess({ plugins, language, bridge, locked, open }: {
  plugins: CapabilityPlugin[]; language: string; bridge: PluginCenterBridge; locked: boolean;
  open(plugin: CapabilityPlugin, trigger: HTMLButtonElement): void;
}) {
  const zh = language === 'zh';
  const t = (cn: string, en: string) => zh ? cn : en;
  const [settings, setSettings] = useState<ModelServicesSettings>();
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<{ group: Source; settings: ModelServicesSettings }>();
  const [snapshots, setSnapshots] = useState<Record<string, PluginPermissionSnapshot | null>>({});
  const [revision, refresh] = useState(0);
  const list = plugins.filter(plugin => hasPluginPermissions(plugin.package));
  const refs = JSON.stringify(list.map(plugin => plugin.package!.ref));
  useEffect(() => {
    let alive = true;
    setFailed(false);
    void bridge.modelServicesSettings!().then(value => { if (alive) setSettings(value); })
      .catch(() => { if (alive) { setSettings(undefined); setFailed(true); } });
    return () => { alive = false; };
  }, [bridge, revision]);
  useEffect(() => {
    let alive = true;
    // Package verification is serialized by the host. Stop queuing reads after navigation.
    void (async () => {
      for (const ref of JSON.parse(refs) as string[]) {
        const result = await bridge.pluginPermissions!({ ref, action: 'read' }).catch(() => null);
        if (!alive) return;
        setSnapshots(previous => ({ ...previous, [ref]: result }));
      }
    })();
    return () => { alive = false; };
  }, [bridge, refs, revision]);
  useEffect(() => bridge.onEvent?.(event => {
    if (event.type === 'desktop_plugin_permissions_changed' || event.type === 'desktop_suggestions') refresh(n => n + 1);
  }), [bridge]);
  const groups = pluginSources(settings?.pluginAccount ? [settings.pluginAccount, ...settings.resources] : settings?.resources ?? []);
  const labels = { requests: t('次', ' requests'), outputTokens: ' tokens', audioSeconds: t('秒', ' s'),
    characters: t('字符', ' chars'), costMicros: ' micros' };
  return <div className="pc-access">
    <section>
      <div className="pc-section-title"><h2>{t('模型资源共享', 'Model sharing')}</h2>
        <IconButton title={t('刷新权限与额度', 'Refresh permissions and usage')} disabled={locked}
          onClick={() => refresh(n => n + 1)}><RefreshCw size={15}/></IconButton></div>
      <p>{t('共享后，插件可以申请使用模型。每个插件仍需单独授权。', 'Plugins can request shared models. Each plugin still needs separate approval.')}</p>
      {failed ? <div className="cap-error" role="alert">{t('无法读取共享设置', 'Could not load sharing settings')}</div>
        : !settings ? t('加载中', 'Loading') : !groups.length ? t('暂无可用供应商', 'No providers available')
        : groups.map(group => {
          const { mode, selected } = selection(group, settings.policy.share);
          return <button key={group.source} className="pc-access-row pc-share-row" disabled={locked}
            onClick={() => setEditing({ group, settings })}>
            <ProviderPresetMark brand={group.brand} size={18}/><span><strong>{group.name}</strong><small>{group.destination}</small></span>
            <span data-active={mode !== 'off'}>{mode === 'off' ? t('未共享', 'Not shared')
              : mode === 'all' ? t('全部模型', 'All models') : t(`已选 ${selected.length} 个模型`, `${selected.length} selected`)}</span>
            <Settings2 size={16}/></button>;
        })}
    </section>
    <section>
      <div className="pc-section-title"><h2>{t('插件授权与用量', 'Plugin access and usage')}</h2></div>
      <p>{t('模型授权按工作区和账户显示，本机状态和通信授权按安装入口显示。每日预算由所有入口共用，按 UTC 重置。',
        'Model grants depend on workspace and account. Local activity and messaging grants are per installation entry. Daily limits are shared across entries and reset at UTC midnight.')}</p>
      {list.length ? <div className="pc-usage-grid pc-usage-head"><span>{t('插件', 'Plugin')}</span>
        <span>{t('已授权能力', 'Granted capabilities')}</span><span>{t('今日调用', 'Calls today')}</span>
        <span>{t('每日预算', 'Daily limits')}</span></div> : <p>{t('没有匹配的受管插件', 'No matching managed plugins')}</p>}
      {list.map(plugin => {
        const row = snapshots[plugin.package!.ref];
        const capabilities = new Set(row?.rows.filter(r => r.shared && (r.decision === 'allow' || r.decision === 'session'))
          .map(r => pluginCapabilityNames[r.capability]?.[zh ? 0 : 1] ?? r.capability));
        const limits = Object.entries(row?.usage.limits ?? {}).map(([key, amount]) => `${amount}${labels[key as keyof typeof labels]}`);
        return <button className="pc-access-row pc-usage-grid" key={plugin.id} disabled={locked}
          onClick={e => open(plugin, e.currentTarget)}>
          <span><CapabilityPluginIconView icon={plugin.icon}/><strong>{plugin.name}</strong></span>
          <span>{row ? [...capabilities].join(zh ? '、' : ', ') || t('未授权', 'No grants')
            : row === null ? t('读取失败', 'Unavailable') : t('读取中', 'Loading')}</span>
          <span data-label={t('今日', 'Today')}>{row ? `${row.usage.used.requests ?? 0}${labels.requests}` : '-'}</span>
          <span data-label={t('每日预算', 'Daily limits')}>{row ? limits.join(' / ') || t('不限', 'Unlimited') : '-'}</span><ChevronRight size={15}/>
        </button>;
      })}
    </section>
    {editing && <ShareDialog {...editing} bridge={bridge} zh={zh} close={value => {
      setEditing(undefined);
      if (value) { setSettings(value); refresh(n => n + 1); }
    }}/>}
  </div>;
}
