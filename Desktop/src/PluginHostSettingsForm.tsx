import { useEffect, useRef, useState } from 'react';
import { textOptionLabel } from './model-services';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { capabilityErrorText } from './CapabilitySettings';
import { stepHostUnavailableLabels } from './capability-errors';
import { PluginConnectionSources } from './PluginConnectionSources';
import { editablePluginConfiguration, PluginConfigurationEnumField, PluginConfigurationFields } from './PluginConfigurationForm';
import type { DesktopBridge } from './contracts';
import type { PluginConfigurationInput, PluginHostCapability, PluginHostModels, PluginHostRuntime, PluginHostSettings, PluginPackage } from './capabilities';
import { STEP_5_MODEL, stepHostModels, stepHostUnavailable, type StepHostUnavailable } from './step-host-catalog';

type Bridge = Pick<DesktopBridge, 'pluginHostSettings' | 'pluginSaveHostSettings' | 'pluginChoosePath'>
  & Partial<Pick<DesktopBridge, 'pluginHostApprove'>>;
const labels: Record<PluginHostCapability, [string, string]> = {
  'model.text': ['文本', 'Text'], 'model.video': ['视频理解', 'Video understanding'],
  'model.asr': ['语音识别', 'Speech recognition'], 'model.tts': ['语音合成', 'Speech synthesis'],
  'model.image': ['图片理解', 'Image understanding'],
  'model.audio': ['音频生成', 'Audio generation'], 'model.music': ['音乐生成', 'Music generation'],
  'model.transcription': ['文件转写', 'File transcription'], 'model.realtime': ['实时语音对话', 'Realtime voice'],
  'model.audiochat': ['语音对话', 'Voice chat'],
};
function runtimeLabel(status: PluginHostRuntime['status'], zh: boolean) {
  const values: Record<PluginHostRuntime['status'], [string, string]> = {
    unsupported: ['当前宿主版本不支持', 'Unsupported host version'],
    'no-session': ['尚无已连接会话', 'No connected session'],
    unconfigured: ['尚未选择模型来源', 'Model source not selected'],
    disabled: ['服务已停用', 'Service disabled'],
    'source-paused': ['模型连接已暂停', 'Model connections paused'],
    'restart-required': ['待重启会话', 'Session restart required'],
    connected: ['当前会话已连接', 'Connected in current session'],
    unavailable: ['连接状态未确认', 'Connection unconfirmed'],
    'choose-account': ['请重新选择额度账户', 'Select a quota account again'],
    'account-unavailable': ['额度账户未连接', 'Quota account not connected'],
    'account-expired': ['额度账户登录已过期', 'Quota account login expired'],
    'account-changed': ['额度账户已变化，请重新选择', 'Quota account changed; select it again'],
  };
  return values[status][zh ? 0 : 1];
}
export function PluginHostSettingsForm({ bridge, pkg, pluginId, language, busy, visible, formId, runtimeKey, onState, onSaved }: {
  pluginId?: string;
  bridge: Bridge; pkg: PluginPackage; language: string; busy: boolean; visible: boolean; formId: string; runtimeKey: string;
  onState(value: { dirty: boolean; pending: boolean; ready: boolean }): void; onSaved(): Promise<void>;
}) {
  const zh = language === 'zh', t = (cn: string, en: string) => zh ? cn : en;
  const [saved, setSaved] = useState<PluginHostSettings>();
  const [mode, setMode] = useState<PluginHostSettings['mode']>(null), [models, setModels] = useState<PluginHostModels>({});
  const [selectedRows, setSelectedRows] = useState<PluginHostCapability[]>([]);
  const [independentRows, setIndependentRows] = useState<PluginHostCapability[]>([]);
  const [routeAccount, setRouteAccount] = useState(false);
  const [account, setAccount] = useState<PluginHostSettings['account']>();
  const [ticket, setTicket] = useState<string>();
  const [reselected, setReselected] = useState(false);
  const [configuration, setConfiguration] = useState<PluginConfigurationInput>();
  const [runtime, setRuntime] = useState<PluginHostRuntime>(), [pending, setPending] = useState(false);
  const [needsStatus, setNeedsStatus] = useState(false);
  const [error, setError] = useState(''), [reloadReview, setReloadReview] = useState(false);
  const [authorizing, setAuthorizing] = useState<PluginHostCapability>();
  const [declined, setDeclined] = useState<PluginHostCapability>();
  const operation = useRef(false), alive = useRef(true), callback = useRef(onState), observedRuntime = useRef(runtimeKey);
  observedRuntime.current = runtimeKey;
  callback.current = onState;
  const routed = mode === 'routed', accountEnabled = mode === 'account' || routed && routeAccount;
  const directEnabled = mode === 'independent' || routed;
  const independentSupport = saved?.supportedIndependentCapabilities;
  const independentTools = saved?.independentTools;
  const groups = saved?.routing?.groups;
  const groupFor = (id: PluginHostCapability) => groups?.find(g => g.required.includes(id) || g.optional.includes(id));
  const groupIncomplete = mode && mode !== 'paused' && groups?.some(group => {
    const sources = new Set<string>();
    for (const id of [...group.required, ...group.optional]) {
      if (accountEnabled && selectedRows.includes(id)) sources.add('host');
      else if (mode === 'independent' || routed && independentRows.includes(id)) sources.add('independent');
      else if (group.required.includes(id)) return true;
    }
    return sources.size > 1 || sources.has('host') && !group.sources.includes('host')
      || sources.has('independent') && !group.sources.includes('independent');
  });
  const canMix = Boolean((independentSupport?.length || independentTools) && saved?.independent);
  const incomplete = accountEnabled && selectedRows.some(id => !models[id]);
  const missingRoutes = routed && !independentTools && (!independentRows.length || routeAccount && !selectedRows.length);
  const dirty = Boolean(saved && mode && (saved.mode !== mode || mode !== 'paused' && !saved.configurationCurrent
    || accountEnabled && (reselected || incomplete || saved.capabilities.some(id => models[id] !== saved.models[id]))
    || routed && (routeAccount !== Boolean(saved.source) || saved.capabilities.some(id =>
      independentRows.includes(id) !== Boolean(saved.independentCapabilities?.includes(id))))
    || directEnabled && configuration && saved.independent
      && (!saved.independent.configured || JSON.stringify(configuration) !== JSON.stringify(editablePluginConfiguration(saved.independent)))));
  const draftState = useRef(dirty);
  draftState.current = dirty;
  const supported = saved?.runtime.status !== 'unsupported';
  const service = accountEnabled && models['model.text']?.startsWith('dfsc-');
  const serviceChoice = saved?.textChoices?.find(c => c.selector === models['model.text']);
  const accountReady = service ? !!serviceChoice : Boolean(ticket && ticket === account?.ticket);
  const locked = busy || pending;
  const source = service ? { channel: 'service' as const, region: 'provider' as const }
    : accountReady && account ? account : saved?.source;
  const channelName = (value: 'plan' | 'api') => value === 'plan' ? 'Step Plan' : t('开放平台 API', 'Open Platform API');
  const regionName = (value: 'cn' | 'oversea') => value === 'cn' ? t('中国大陆', 'China') : t('海外', 'Overseas');
  const unavailable = (reason: StepHostUnavailable) => stepHostUnavailableLabels[reason][zh ? 0 : 1];
  const modelUnavailable = (id: PluginHostCapability, model: string): StepHostUnavailable | undefined => {
    if (source?.channel === 'service')
      return id === 'model.text' && serviceChoice?.selector === model ? undefined : 'model-not-adapted';
    const reason = source && stepHostUnavailable(id, source, model, pluginId);
    if (reason || model !== STEP_5_MODEL) return reason;
    const catalog = accountReady && account?.step5Catalog;
    if (catalog !== 'listed') return catalog || 'account-catalog-missing';
  };
  const unavailableDraft = selectedRows.map(id => models[id] ? modelUnavailable(id, models[id]) : undefined)
    .find(reason => reason !== undefined);
  const ready = Boolean(saved && supported && mode && (!accountEnabled || accountReady && !incomplete && !unavailableDraft)
    && (!directEnabled || configuration) && !missingRoutes && !groupIncomplete);
  const accept = (value: PluginHostSettings) => {
    setSaved(value); setMode(value.mode); setModels({ ...value.models });
    setSelectedRows(value.capabilities.filter(id => Boolean(value.models[id])));
    setIndependentRows(value.independentCapabilities ?? []);
    setRouteAccount(value.mode === 'routed' && Boolean(value.source));
    setAccount(value.account); setReselected(false);
    setTicket((value.mode === 'account' || value.mode === 'routed') && value.source?.channel !== 'service'
      && value.accountMatches ? value.account?.ticket : undefined);
    setConfiguration(value.independent ? editablePluginConfiguration(value.independent) : undefined);
    setRuntime(value.runtime); setReloadReview(false);
  };
  const read = async (statusOnly = false) => {
    if (operation.current) return;
    const currentRuntime = runtimeKey;
    operation.current = true; setPending(true); setRuntime(undefined);
    if (!statusOnly) setError('');
    try {
      const value = await bridge.pluginHostSettings({ ref: pkg.ref });
      if (alive.current) {
        const changed = value.revision !== saved?.revision
          || Boolean(pkg.webui) && value.independent?.revision !== saved?.independent?.revision;
        const refresh = !statusOnly || changed && Boolean(pkg.webui || pkg.frontends?.some(entry => entry.host?.bindings)) && !draftState.current;
        if (refresh) accept(value);
        if (observedRuntime.current === currentRuntime) {
          setAccount(value.account);
          setRuntime(!changed || refresh ? value.runtime : { status: 'restart-required' });
          setNeedsStatus(false);
          if (statusOnly && changed && !refresh)
            setError(previous => previous || capabilityErrorText('capability:stale-configuration', zh));
        } else { setRuntime(undefined); setNeedsStatus(true); }
      }
    } catch (error) {
      if (alive.current && observedRuntime.current === currentRuntime) {
        setError(previous => statusOnly && previous ? previous : capabilityErrorText(error, zh)); setNeedsStatus(false);
      }
    }
    finally { operation.current = false; if (alive.current) setPending(false); }
  };
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { if (visible && !saved && !error) void read(); }, [visible, saved, pkg.ref]);
  useEffect(() => {
    setRuntime(undefined);
    setNeedsStatus(true);
    setDeclined(undefined);
  }, [runtimeKey, visible]);
  useEffect(() => {
    if (saved && visible && needsStatus && !busy && !pending && !operation.current) void read(true);
  }, [saved, visible, needsStatus, busy, pending]);
  useEffect(() => { callback.current({ dirty, pending, ready }); }, [dirty, pending, ready]);
  const submit = async () => {
    if (!saved || !mode || !ready || locked || operation.current) return;
    const currentRuntime = runtimeKey;
    operation.current = true; setPending(true); setError(''); setRuntime(undefined); setNeedsStatus(false);
    try {
      const value = await bridge.pluginSaveHostSettings({ ref: pkg.ref, revision: saved.revision, mode,
        ...(accountEnabled ? { models, accountTicket: ticket } : {}),
        ...(directEnabled ? { configuration } : {}),
        ...(routed ? { independentCapabilities: independentRows } : {}) });
      if (alive.current) {
        accept(value);
        if (observedRuntime.current !== currentRuntime) { setRuntime(undefined); setNeedsStatus(true); }
      }
      await onSaved();
    } catch (error) {
      if (alive.current) { setError(capabilityErrorText(error, zh)); setRuntime(undefined); setNeedsStatus(true); }
    }
    finally { operation.current = false; if (alive.current) setPending(false); }
  };
  const choosePath = async (field: { id: string }) => {
    if (locked || operation.current) return;
    operation.current = true; setPending(true); setError('');
    try {
      const path = await bridge.pluginChoosePath({ ref: pkg.ref, field: field.id });
      if (path !== null && alive.current) setConfiguration(previous => previous && ({ ...previous, values: { ...previous.values, [field.id]: path } }));
    } catch (error) { if (alive.current) setError(capabilityErrorText(error, zh)); }
    finally { operation.current = false; if (alive.current) setPending(false); }
  };
  const authorize = async (capability: PluginHostCapability) => {
    if (!bridge.pluginHostApprove || !runtime?.approvalRef || dirty || locked || operation.current) return;
    const currentRuntime = runtimeKey;
    operation.current = true; setPending(true); setAuthorizing(capability); setError(''); setDeclined(undefined);
    try {
      const result = await bridge.pluginHostApprove({ ref: pkg.ref, approvalRef: runtime.approvalRef, capability });
      if (alive.current && observedRuntime.current === currentRuntime && result === 'declined') setDeclined(capability);
    } catch (error) {
      if (alive.current && observedRuntime.current === currentRuntime) setError(capabilityErrorText(error, zh));
    } finally {
      operation.current = false;
      if (alive.current) { setRuntime(undefined); setNeedsStatus(true); setAuthorizing(undefined); setPending(false); }
    }
  };
  const chooseAccount = () => {
    if (!saved || !account) return;
    const mix = directEnabled && canMix;
    setMode(mix ? 'routed' : 'account'); setRouteAccount(mix); setTicket(account.ticket);
    setReselected(previous => previous || Boolean(saved.source && (!ticket || ticket !== account.ticket)));
    if ((mode === 'independent' && mix) || source?.channel !== account.channel || source.region !== account.region) {
      setModels({}); setSelectedRows([]);
    }
  };
  const pause = () => setMode(saved?.mode || saved?.legacyFollow ? 'paused' : null);
  const toggleAccount = () => {
    if (routed) { setRouteAccount(false); setTicket(undefined); setModels({}); setSelectedRows([]); }
    else pause();
  };
  const toggleIndependent = () => {
    if (directEnabled) {
      setIndependentRows([]);
      if (accountEnabled) setMode('account');
      else pause();
      return;
    }
    if (canMix) {
      setRouteAccount(accountEnabled);
      if (!accountEnabled) { setModels({}); setSelectedRows([]); }
      setMode('routed');
    } else setMode('independent');
  };
  const preset = (target: 'host' | 'independent') => {
    if (!saved || !groups) return;
    const direct = target === 'independent';
    const keepTools = !direct && Boolean(independentTools && configuration);
    const rows = groups.flatMap(g => [...g.required, ...g.optional]);
    setMode(direct || keepTools ? 'routed' : 'account');
    setRouteAccount(keepTools);
    setTicket(direct ? undefined : account?.ticket);
    setReselected(!direct && !saved.accountMatches);
    setSelectedRows(direct ? [] : rows);
    setIndependentRows(direct ? rows : []);
    const next: PluginHostModels = {};
    if (!direct && account) for (const id of rows) {
      const eligible = stepHostModels(id, account, pluginId).filter(model => !stepHostUnavailable(id, account, model, pluginId)
        && (model !== STEP_5_MODEL || account.step5Catalog === 'listed'));
      const selected = eligible.find(model => model === models[id]) ?? eligible[0];
      if (selected) next[id] = selected;
    }
    setModels(next);
  };
  const chooseRowSource = (id: PluginHostCapability, value: string) => {
    const direct = value === 'independent';
    const group = groupFor(id);
    const rows = new Set(group && value ? [...group.required, id,
      ...group.optional.filter(item => independentRows.includes(item) || selectedRows.includes(item))] : [id]);
    const excluding = (item: PluginHostCapability) => !rows.has(item);
    setIndependentRows(previous => [...previous.filter(excluding), ...(direct ? rows : [])]);
    setSelectedRows(previous => [...previous.filter(excluding), ...(value && !direct ? rows : [])]);
    if (direct || !value) setModels(previous => {
      const next = { ...previous };
      for (const item of rows) delete next[item];
      return next;
    });
  };
  const officialSource = (channel: 'plan' | 'api') => {
    const enabled = accountEnabled && source?.channel === channel;
    if (enabled) return { enabled, toggle: toggleAccount };
    if ((!service && accountEnabled && canMix && !independentTools) || account?.channel !== channel) return {};
    return { toggle: chooseAccount };
  };
  return <form id={formId} hidden={!visible} className="pc-generic-form pc-host-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
    {error && <p className="cap-error" role="alert">{error}</p>}
    {!saved ? <button type="button" disabled={pending} onClick={() => void read()}>{pending ? t('读取中', 'Loading') : t('重试', 'Retry')}</button> : <>
      <fieldset className="pc-form-fields" disabled={locked || !supported}>
        <PluginConnectionSources language={language}
          summary={accountEnabled && directEnabled ? t('2 项已启用', '2 enabled')
              : accountEnabled || directEnabled ? t('1 项已启用', '1 enabled')
              : t('未启用', 'None enabled')}
          sources={{ plan: officialSource('plan'), api: officialSource('api'), independent: directEnabled
            ? { enabled: true, toggle: toggleIndependent }
            : configuration ? { toggle: toggleIndependent } : {} }}>
          <p className="pc-hint">{canMix && independentTools
            ? t('官方连接和独立配置可同时启用。模型调用使用各行所选来源；插件的其他工具由独立配置提供。',
              'Both connections can be enabled. Each model call uses the source selected below; independent settings support other plugin tools.')
            : canMix
            ? t('官方连接只使用绑定的 Step 渠道，切走后暂停。独立配置可同时启用，各项能力不自动切换来源。',
              'The official connection pauses when you switch away from its bound Step channel. Independent settings can stay enabled. Sources never switch automatically.')
            : t('此版本插件每次仅使用一种连接来源。', 'This plugin version uses one source per launch.')}</p>
          {!account && !directEnabled && !service && <p className="pc-hint">{t('官方账户未连接或未共享。', 'Official account disconnected or not shared.')}</p>}
          {saved.legacyFollow && mode === null && <p className="pc-hint">{t('旧版「跟随会话」已停用，请重新选择额度来源。',
            'The legacy session-following setting is inactive. Select a billing source again.')}</p>}
        </PluginConnectionSources>
        <section className="pc-form-section" aria-label={t('模型调用', 'Model calls')}>
          <div className="pc-section-title"><h3>{t('模型调用', 'Model calls')}</h3>
            <button type="button" className="icon-button" disabled={locked} aria-label={t('刷新宿主状态', 'Refresh host status')}
              onClick={() => void read(true)}><RefreshCw size={14}/></button></div>
          {saved.previousSelection && <p className="pc-hint" role="status">
            {t('升级前的选择（未生效，请重新核对）', 'Previous selection (inactive, review required)')} · {saved.previousSelection.mode}
            {' · '}{Object.entries(saved.previousSelection.models).map(([id, model]) => `${id}: ${model}`).join(', ')}
            {' '}{saved.previousSelection.independentCapabilities?.join(', ')}</p>}
          {groups && <div className="pc-check-row">
            <strong>{t('连接预设', 'Connection presets')}</strong>
            {groups.every(group => group.sources.includes('host')) && <button type="button" disabled={!account}
              onClick={() => preset('host')}>{t('使用 DFSC 账户', 'Use DFSC account')}</button>}
            {groups.every(group => group.sources.includes('independent')) && <button type="button" disabled={!configuration}
              onClick={() => preset('independent')}>{t('使用独立配置', 'Use independent configuration')}</button>}
          </div>}
          {groupFor('model.text')?.sources.includes('host') && (service || !!saved.textChoices?.length)
            && groups?.every(g => g.required.every(id => id === 'model.text' || g.sources.includes('independent')
              && !g.required.includes('model.text') && configuration)) &&
            <div className="pc-host-route-field"><PluginConfigurationEnumField disabled={locked}
              field={{ label: t('共享文本服务', 'Shared text service'), options: [
                { value: '', label: service ? t('暂停模型连接', 'Pause model connections') : t('选择共享文本服务', 'Select shared text service'), disabled: !service },
                ...(saved.textChoices ?? []).map(c => ({ value: c.selector, label: textOptionLabel(c, zh) })),
              ] }} value={service ? models['model.text']! : ''} onChange={value => {
                if (!value) { pause(); return; }
                if (service) { setModels(previous => ({ ...previous, 'model.text': value })); return; }
                const other = groups.filter(g => !g.required.includes('model.text') && !g.optional.includes('model.text'))
                  .flatMap(g => [...g.required, ...g.optional.filter(id => directEnabled &&
                    (mode === 'independent' || independentRows.includes(id)))]);
                const mix = !!other.length || !!independentTools && !!configuration;
                setMode(mix ? 'routed' : 'account'); setRouteAccount(mix); setTicket(undefined);
                setSelectedRows(['model.text']); setIndependentRows(other); setModels({ 'model.text': value });
              }}/>{service && !serviceChoice && <p role="alert">{t('已选服务不可用', 'Selected service unavailable')}</p>}</div>}
          <p className="pc-host-runtime" role="status">{runtime ? runtimeLabel(runtime.status, zh) : t('状态待刷新', 'Status needs refresh')}
            <span>{t('当前会话快照', 'Current session snapshot')}</span></p>
          <div className="pc-host-route-grid pc-host-route-head" aria-hidden="true">
            <span>{t('能力', 'Capability')}</span><span>{t('调用来源', 'Source')}</span><span>{t('模型', 'Model')}</span>
            <span>{t('当前会话', 'Current session')}</span>
          </div>
          <ul className="pc-host-routes">{saved.capabilities.map(id => {
            const label = labels[id][zh ? 0 : 1];
            const direct = routed && independentRows.includes(id);
            const group = groupFor(id);
            const canUseDirect = routed && Boolean(independentSupport?.includes(id)) && (!group || group.sources.includes('independent'));
            const selected = selectedRows.includes(id) && Boolean(source) && !direct;
            const state = runtime?.capabilities?.find(item => item.id === id);
            const runningDirect = runtime?.independentCapabilities?.includes(id);
            const editableAccount = !service && accountEnabled && accountReady && Boolean(source) && (!group || group.sources.includes('host'));
            return <li key={id} className="pc-host-route-grid">
              <strong>{label}{group && <small className="pc-host-group">{group.id} · {group.required.includes(id)
                ? t('必需', 'Required') : t('可选', 'Optional')}</small>}</strong>
              <div className="pc-host-route-field"><PluginConfigurationEnumField field={{
                label: `${label} · ${t('调用来源', 'Source')}`, options: [
                  { value: '', label: t('不使用', 'Do not use'), disabled: group?.required.includes(id) },
                  ...(service && selected ? [{ value: 'service', label: t('共享服务', 'Shared service'), disabled: true }] : []),
                  ...(['plan', 'api'] as const).map(option => ({
                    value: option, label: channelName(option), disabled: !editableAccount || option !== source?.channel,
                  })),
                  ...(canMix ? [{ value: 'independent', label: t('独立配置', 'Independent'), disabled: !canUseDirect }] : []),
                ],
              }} value={direct ? 'independent' : selected ? source!.channel : ''}
                disabled={!editableAccount && !canUseDirect && !(routed && selected)}
                onChange={value => chooseRowSource(id, value)}/></div>
              <div className="pc-host-route-field"><PluginConfigurationEnumField field={{
                label: `${label} · ${t('模型', 'Model')}`, options: [
                  { value: 'independent', label: t('由插件配置', 'Set by plugin'), disabled: true },
                  { value: '', label: t('选择模型', 'Select a model'), disabled: true },
                  ...(service && selected ? [{ value: models[id]!, label: serviceChoice?.model ?? t('不可用', 'Unavailable'), disabled: true }] : []),
                  ...stepHostModels(id, account, pluginId).filter(value => value === models[id] || modelUnavailable(id, value) !== 'plan-preview-retired').map(value => {
                    const reason = modelUnavailable(id, value);
                    return { value, label: reason ? `${value} · ${unavailable(reason)}` : value, disabled: Boolean(reason) };
                  }),
                ],
              }} value={direct ? 'independent' : models[id] ?? ''} disabled={!editableAccount || !selected}
                onChange={value => setModels(previous => ({ ...previous, [id]: value }))}/></div>
              <div className="pc-host-route-state">
                <span role="status" className={state?.authorization === 'approved' ? 'pc-host-approved'
                  : state?.authorization === 'required' && runtime?.approvalRef ? 'pc-host-approval-required' : undefined}>
                  {runningDirect ? t('插件独立直连', 'Plugin connects directly')
                    : state?.authorization === 'approved' ? t('本次启动已授权', 'Approved for this launch')
                    : state?.authorization === 'required' ? declined === id ? t('已拒绝授权', 'Authorization declined')
                      : runtime?.approvalRef ? t('待授权', 'Awaiting authorization') : t('首次调用需确认', 'First use needs confirmation')
                      : state?.unavailable ? unavailable(state.unavailable)
                        : state ? t('不可用', 'Unavailable')
                          : runtime?.status === 'connected' && (saved.mode === 'routed' || independentTools) ? t('未启用', 'Not enabled')
                            : t('未确认授权', 'Authorization unconfirmed')}</span>
                {state?.available && state.channel && state.region && <small>{state.channel === 'service' || state.region === 'provider'
                  ? t('共享服务', 'Shared service') : `${channelName(state.channel)} · ${regionName(state.region)}`} · {state.model}</small>}
                {state?.authorization === 'required' && runtime?.approvalRef && bridge.pluginHostApprove && <button type="button"
                  className="pc-host-approve" disabled={dirty || locked} aria-label={t(`立即授权：${label}`, `Authorize now: ${label}`)}
                  onClick={() => void authorize(id)}><ShieldCheck size={13}/>
                  {authorizing === id ? t('等待确认', 'Waiting for confirmation') : t('立即授权', 'Authorize now')}</button>}
              </div>
            </li>;
          })}</ul>
          {groupIncomplete && <p className="pc-hint" role="status">{t('同组能力需使用同一来源，并启用所有必需项。',
            'Use one source per group and enable every required capability.')}</p>}
          {incomplete && <p className="pc-hint" role="status">{t('请为已选来源的能力补选模型。', 'Select a model for each capability with a source.')}</p>}
          {accountEnabled && unavailableDraft && <p className="pc-hint" role="status">
            {unavailable(unavailableDraft)}</p>}
          {missingRoutes && <p className="pc-hint" role="status">{t('请为每个已启用的来源至少分配一项能力。',
            'Assign at least one capability to each enabled source.')}</p>}
          {accountEnabled && (!independentTools || selectedRows.length > 0) && <div className="pc-permission-row"><ShieldCheck size={17}/><div>
            <strong>{t('逐项调用前确认', 'Per-capability request confirmation')}</strong>
            <p>{t('可提前授权；未提前授权时，首次调用会请求确认。', 'Authorize in advance, or confirm when the capability is first used.')}</p></div></div>}
        </section>
        {directEnabled && saved.independent && configuration && <div className="pc-entrance">
          <p className="pc-body-copy">{t('独立配置由插件直连，不经过 Broker，不使用 DFSC 额度。', 'Independent calls go directly through the plugin, without Broker or DFSC quota.')}</p>
          <PluginConfigurationFields saved={saved.independent} draft={configuration} setDraft={setConfiguration} language={language} locked={locked} choosePath={choosePath}/>
        </div>}
        {saved.independentError && !configuration && <p className="pc-hint">{capabilityErrorText(saved.independentError, zh)}</p>}
      </fieldset>
      {(saved.mode === 'independent' || saved.mode === 'routed') && !saved.configurationCurrent && <p className="cap-error" role="status">{t('独立配置已变化。请核对并重新保存模型来源，旧启动不可继续使用。',
          'Independent settings changed. Review and save the source again; previous launches cannot continue.')}</p>}
      <div className="pc-check-row"><button type="button" disabled={pending} onClick={() => dirty ? setReloadReview(true) : void read()}>
        {t('重新载入配置', 'Reload configuration')}</button></div>
      {reloadReview && <div className="pc-reload-review"><p>{t('丢弃当前草稿并重新载入已保存配置？', 'Discard this draft and reload saved settings?')}</p>
        <button type="button" disabled={pending} onClick={() => setReloadReview(false)}>{t('取消', 'Cancel')}</button>
        <button type="button" disabled={pending} onClick={() => void read()}>{t('丢弃并载入', 'Discard and reload')}</button></div>}
    </>}
  </form>;
}
