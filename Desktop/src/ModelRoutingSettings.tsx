import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Ban, Brain, Check, CornerDownRight, Diamond, History, Layers, Plus, RotateCcw, Save, Trash2, X } from 'lucide-react';
import { useAnimatedDisclosure } from './useAnimatedDisclosure';
import type { DesktopBridge, Model, Preferences } from './contracts';
import { DisclosureChevron } from './DisclosureChevron';
import { ModelPickerList } from './ModelPickerList';
import { ProviderBrand } from './ProviderBrand';
import { draftTarget, JEV_MODEL_REF, purposeTarget, type ModelPolicy, type ModelServicesSettings } from './model-services';
import './model-routing.css';

type Bridge = Pick<DesktopBridge, 'modelServicesSettings' | 'saveModelServices'>;
type Field = 'title' | 'next' | 'decision' | 'completion';
type PoolId = 'auxiliaryPool' | 'decisionPool' | 'workerPool';
type Location = { anchor: string };
const jev = 'Jev · TypeSafe';

function RoutingSection({ id, title, summary, location, children }: {
  id: PoolId; title: string; summary: string; location?: Location; children: ReactNode;
}) {
  const [toggle, setToggle] = useState<{ location?: Location; open: boolean }>();
  const anchor = location?.anchor;
  const targeted = anchor === 'routing-worker' ? 'workerPool' : anchor === 'routing-decision' ? 'decisionPool' : 'auxiliaryPool';
  const expanded = toggle && toggle.location === location ? toggle.open : targeted === id;
  const { details, body } = useAnimatedDisclosure(expanded);
  const Icon = id === 'decisionPool' ? Brain : Layers;
  return <details className="routing-pool" data-pool={id} ref={details}>
    <summary aria-expanded={expanded} onClick={event => {
      event.preventDefault(); setToggle({ location, open: !expanded });
    }}>
      {id === 'workerPool' ? <i className="worker-group-mark" aria-hidden="true" style={{width: 17, height: 17}}/> : <Icon size={17}/>}
      <strong>{title}</strong><small>{summary}</small><DisclosureChevron/>
    </summary>
    <div ref={body} inert={!expanded}>{children}</div>
  </details>;
}

export type PickerProps = {
  favoriteModels?: Preferences['favoriteModels'];
  onFavorite?: (model: Model, favorite: boolean) => Promise<unknown>;
};

export function RoutePicker({ label, value, choices, resources, language, onChange, add, ...favorites }: PickerProps & {
  add?: boolean;
  label: string; value: string; choices: Record<string, string>;
  resources: Pick<ModelServicesSettings['resources'][number], 'provider' | 'providerName' | 'providerBrand' | 'model' | 'name' | 'ref' | 'billing'>[];
  language: 'zh' | 'en'; onChange: (value: string) => void;
}) {
  const models = resources.map((r): Model & { ref: string } => ({
    ref: r.ref, provider: r.provider, providerName: r.providerName, providerBrand: r.providerBrand, id: r.model, name: r.name,
    providerBilling: r.billing === 'plan' ? 'subscription' : r.billing === 'api' ? 'usage' : undefined,
  }));
  return <SettingsModelPicker {...favorites} {...{ models, choices, label, value, language, onChange, add }}/>;
}

export function SettingsModelPicker({ models, label, value, choices, language, onChange, add, disabled, ...favorites }: PickerProps & {
  models: (Model & { ref: string })[]; label: string; value: string; choices: Record<string, string>;
  language: 'zh' | 'en'; onChange(value: string): void; add?: boolean; disabled?: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const current = models.find(m => m.ref === value);
  const caption = add ? (language === 'zh' ? '添加模型' : 'Add model')
    : current?.name ?? choices[value] ?? `${value} (${language === 'zh' ? '不可用' : 'Unavailable'})`;
  const close = () => { setOpen(false); trigger.current?.focus({ preventScroll: true }); };
  const choose = (ref: string) => { onChange(ref); close(); };
  const strategies = Object.keys(choices).filter(ref => ref !== JEV_MODEL_REF)
    .sort((a, b) => Number(b === 'inherit') - Number(a === 'inherit'));
  const choice = (ref: string) => {
    const Icon = ref === JEV_MODEL_REF ? Diamond : ref === 'off' ? Ban : ref === 'legacy' ? History : CornerDownRight;
    return <button key={ref} type="button" className="model-picker-select" aria-pressed={ref === value} onClick={() => choose(ref)}>
      <Icon size={15} aria-hidden="true"/><span>{choices[ref]}</span>
      <span className="model-picker-check">{ref === value && <Check size={14} aria-hidden="true"/>}</span>
    </button>;
  };
  const builtin = strategies.length > 0 && strategies.every(id => ['step', 'step-5', 'step-3.7-flash'].includes(id));
  const strategyLabel = builtin ? (language === 'zh' ? '百工内置模型' : 'Built-in worker models')
    : (language === 'zh' ? '路由策略' : 'Routing policy');
  const serviceLabel = language === 'zh' ? '专用服务' : 'Dedicated services';
  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current, panel = popup.current;
    if (!button || !panel) return;
    let anchor: DOMRect;
    const place = () => {
      const rect = button.getBoundingClientRect();
      anchor = rect;
      const below = innerHeight - rect.bottom - 16, above = rect.top - 16;
      const up = below < 350 && above > below;
      panel.style.maxHeight = `${Math.min(430, up ? above : below)}px`;
      panel.style.top = up ? 'auto' : `${rect.bottom + 5}px`;
      panel.style.bottom = up ? `${innerHeight - rect.top + 5}px` : 'auto';
      panel.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - panel.offsetWidth - 8))}px`;
    };
    panel.showPopover();
    place();
    panel.querySelector('input')?.focus({ preventScroll: true });
    const dismiss = (event: Event) => {
      // A scroll that revealed the trigger may be delivered after the picker opens.
      if (event.type === 'scroll') {
        const rect = button.getBoundingClientRect();
        if (rect.top === anchor.top && rect.left === anchor.left) return;
      }
      const target = event.target as Node;
      // A scroll queued before opening can arrive after the picker has been placed.
      if (event.type === 'scroll') {
        const rect = button.getBoundingClientRect();
        if (rect.top === anchor.top && rect.left === anchor.left) return;
      }
      if (!button.contains(target) && !panel.contains(target)) setOpen(false);
    };
    window.addEventListener('resize', place);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', dismiss, true);
    document.addEventListener('scroll', dismiss, true);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('focusin', dismiss, true);
      document.removeEventListener('scroll', dismiss, true);
      panel.hidePopover();
    };
  }, [open]);
  return <>
    <button ref={trigger} type="button" disabled={disabled} className="routing-trigger" aria-label={label} aria-description={caption} aria-expanded={open} aria-haspopup="dialog"
      title={caption} onClick={() => setOpen(!open)}>
      {add && <Plus size={14}/>}{current && <ProviderBrand model={current} variant="row"/>}<span>{caption}</span><DisclosureChevron/>
    </button>
    {open && <div popover="manual" ref={popup} className="routing-picker" role="dialog" aria-label={label}
      onKeyDown={event => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing) event.preventDefault();
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
          event.stopPropagation(); event.preventDefault(); close();
        }
      }}>
      <ModelPickerList language={language} models={models} selected={current} hideNoticeOnSearch {...favorites}
        emptyLabel={builtin ? (language === 'zh' ? '尚无可选的池内模型' : 'No pool models available') : undefined}
        onBack={close} onSelect={async model => {
          const target = models.find(m => m.provider === model.provider && m.id === model.id);
          if (target) choose(target.ref);
        }}
        notice={<>
          {strategies.length > 0 && <div className="routing-modes" role="group" aria-label={strategyLabel}>
            {(builtin || strategies.length > 1) && <div className="model-picker-section" aria-hidden="true">{strategyLabel}</div>}
            {strategies.map(choice)}
          </div>}
          {choices[JEV_MODEL_REF] && <div className="routing-modes routing-services" role="group" aria-label={serviceLabel}>
            <div className="model-picker-section" aria-hidden="true">{serviceLabel}</div>
            {choice(JEV_MODEL_REF)}
          </div>}
        </>}/>
    </div>}
  </>;
}

export function ModelRoutingSettings({ bridge, language, onProviders, onReady, location, ...favorites }: PickerProps & {
  location?: Location;
  bridge: Bridge; language: string; onProviders: () => void; onReady: (ready: boolean) => void;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const [settings, setSettings] = useState<ModelServicesSettings>();
  const [draft, setDraft] = useState<ModelPolicy>();
  const [key, setKey] = useState<string | null>();
  const [consent, setConsent] = useState<string>();
  const [status, setStatus] = useState<'loading' | 'ready' | 'saving' | 'saved' | 'failed' | 'stale'>('loading');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    void bridge.modelServicesSettings().then(value => {
      if (!active) return;
      setSettings(value); setDraft(value.policy); setStatus('ready'); setKey(undefined); setConsent(undefined);
      onReady(true);
    }, () => { if (active) setStatus('failed'); });
    return () => { active = false; onReady(false); };
  }, [bridge, reload, onReady]);
  const retry = <button type="button" disabled={status === 'loading'} onClick={() => {
    setStatus('loading'); setReload(value => value + 1);
  }}><RotateCcw size={15}/>{t('重新加载', 'Reload')}</button>;
  if (!settings || !draft) return status === 'failed'
    ? <div role="alert">{t('无法读取模型路由。', 'Could not load model routing.')} {retry}</div> : null;
  const busy = status === 'saving' || status === 'loading';
  const dirty = key !== undefined || JSON.stringify(settings.policy) !== JSON.stringify(draft);
  const target = draftTarget(draft);
  const draftResource = settings.resources.find(r => r.ref === target);
  const needsConsent = !!target && target !== draftTarget(settings.policy);
  const hasJev = draft.decisionPool.members.includes('jev');
  const needsKey = hasJev && !(key === undefined ? settings.hasJevKey : key);
  const pending = needsKey ? t('决策模型：请填写 TypeSafe API Key', 'Decision models: enter a TypeSafe API key')
    : needsConsent && consent !== target ? t('辅助模型：请确认草稿发送目标', 'Auxiliary models: confirm the draft destination') : null;
  const update = (patch: Partial<ModelPolicy>) => {
    const next = { ...draft, ...patch };
    if (draftTarget(next) !== target) {
      setConsent(undefined);
      delete next.completionContextTarget;
    }
    setDraft(next); setStatus('ready');
  };
  const off = t('关闭', 'Off'), inherit = t('跟随默认', 'Use default');
  const decisionResources = settings.resources.map(r => r.decisionsRef && draft.decisionPool.members.includes(r.decisionsRef)
    ? { ...r, ref: r.decisionsRef, name: `${r.name} · Decisions API` } : r);
  const nameOf = (ref: string | null) => ref === 'jev' ? jev : !ref ? t('未指定默认模型', 'No default')
    : (settings.resources.find(r => r.ref === ref) ?? decisionResources.find(r => r.ref === ref)
      ?? settings.workerResources?.find(r => r.ref === ref))?.name ?? t('模型不可用', 'Model unavailable');
  const pickerProps = { ...favorites, language: language === 'zh' ? 'zh' as const : 'en' as const };
  const field = (id: Field, label: string, choices: Record<string, string>, hint?: string) => {
    const value = draft[id];
    const pool = id === 'decision' ? draft.decisionPool : draft.auxiliaryPool;
    const resources = (id === 'decision' ? decisionResources : settings.resources).filter(r => pool.members.includes(r.ref));
    const ref = purposeTarget(draft, id);
    if (pool.members.includes('jev')) choices.jev = jev;
    if (pool.default || value === 'inherit') choices.inherit = inherit;
    return <div className="routing-field" data-settings-anchor={`routing-${id}`}>
      <span>{label}{hint && <small>{hint}</small>}</span>
      <div className="routing-control">
      {value === 'inherit' && <small>{nameOf(ref)}</small>}
      <RoutePicker {...pickerProps} label={label} value={value} choices={choices} resources={resources}
        onChange={ref => update({ [id]: ref })}/>
      </div>
    </div>;
  };
  const poolSection = (id: PoolId, children: ReactNode) => {
    const auxiliary = id === 'auxiliaryPool';
    const worker = id === 'workerPool';
    const pool = worker ? { members: draft.workerPool?.members ?? [], default: null } : draft[id];
    const purposes: Field[] = worker ? [] : auxiliary ? ['title', 'next', 'completion'] : ['decision'];
    const count = purposes.filter(p => purposeTarget(draft, p)).length;
    const resources = worker ? settings.workerResources ?? [] : settings.resources;
    const available = (id === 'decisionPool' ? decisionResources : resources).filter(r => !pool.members.includes(r.ref));
    const canAddJev = id === 'decisionPool' && !hasJev;
    const edit = (patch: Partial<typeof pool>) => {
      const next = { ...pool, ...patch };
      if (!worker) return update({ [id]: next });
      update({ workerPool: { members: next.members } });
    };
    const add = (ref: string) => {
      const first = !worker && !pool.members.length && !purposes.some(p => draft[p] === 'inherit');
      edit({ members: [...pool.members, ref], default: first ? ref : pool.default });
    };
    return <RoutingSection id={id} location={location}
      title={worker ? t('百工模型池', 'Worker model pool') : auxiliary ? t('辅助模型', 'Auxiliary models') : t('决策模型', 'Decision models')}
      summary={worker ? `${pool.members.length} / 16` : pool.members.length ? `${nameOf(pool.default)} · ${t(`${count} 项用途`, `${count} uses`)}` : t('未配置', 'Not configured')}>
      <div className="routing-body" data-settings-anchor={worker ? 'routing-worker' : auxiliary ? 'routing-auxiliary' : undefined}>
        <div className="routing-list-head">
          <strong>{t('池内模型', 'Models')} · {pool.members.length}</strong>
          {(!worker || pool.members.length < 16) && (available.length > 0 || canAddJev) && <RoutePicker {...pickerProps} add value="" resources={available}
            label={worker ? t('添加百工模型', 'Add worker model') : auxiliary ? t('添加辅助模型', 'Add auxiliary model') : t('添加决策模型', 'Add decision model')}
            choices={canAddJev ? { jev } : {}} onChange={add}/>}
          {!resources.length && <button type="button" onClick={onProviders}>{t('配置供应商', 'Configure providers')}</button>}
        </div>
        {pool.members.map(ref => {
          const resource = resources.find(r => r.ref === ref || (id === 'decisionPool' && r.decisionsRef === ref));
          const selected = pool.default === ref;
          const locked = purposes.some(p => draft[p] === ref || (selected && draft[p] === 'inherit'));
          const remove = locked ? t('请先调整引用此模型的用途', 'Reassign its uses first') : t('移出模型池', 'Remove from pool');
          return <div key={ref} className="routing-member">
            {resource ? <ProviderBrand model={{ provider: resource.provider, providerBrand: resource.providerBrand, id: resource.model, name: resource.name }} variant="row"/> : <Brain size={16}/>}
            <div>
              <strong>{nameOf(ref)}</strong>
              <small>{resource ? `${resource.providerName} · ${resource.destination}`
                : ref === 'jev' ? 'api.typesafe.ai' : ref.slice(0, 10)}</small>
              {id === 'decisionPool' && resource?.decisionsRef && <label className="checkbox"
                title={t('仅用于支持 /decisions 的服务。此成员不再提供插件文本调用。', 'Requires /decisions support. This member will not provide plugin text calls.')}>
                <input type="checkbox" checked={ref === resource.decisionsRef}
                  aria-label={`Decisions API: ${resource.name}`} onChange={e => {
                    const next = e.target.checked ? resource.decisionsRef! : resource.ref;
                    update({ decision: draft.decision === ref ? next : draft.decision,
                      decisionPool: { members: pool.members.map(m => m === ref ? next : m),
                        default: selected ? next : pool.default } });
                  }}/>Decisions API</label>}
            </div>
            {!worker && <button type="button" className="routing-default" aria-pressed={selected}
              disabled={!resource && ref !== 'jev' && !selected}
              aria-label={`${t('默认模型', 'Default model')}: ${nameOf(ref)}`}
              onClick={() => edit({ default: selected ? null : ref })}>
              {selected && <Check size={14}/>}{selected ? t('默认', 'Default') : t('设为默认', 'Set default')}
            </button>}
            <button type="button" className="icon-button" aria-label={`${remove}: ${nameOf(ref)}`} data-tooltip={remove}
              aria-disabled={locked} onClick={() => {
                if (locked) return;
                if (ref === 'jev' && key) setKey(undefined);
                edit({ members: pool.members.filter(m => m !== ref), default: selected ? null : pool.default });
              }}><X size={15}/></button>
          </div>;
        })}
        {!worker && <strong className="routing-uses">{t('用途', 'Uses')}</strong>}
        {children}
      </div>
    </RoutingSection>;
  };
  const save = async () => {
    if (busy || !dirty || pending) return;
    setStatus('saving');
    try {
      const value = await bridge.saveModelServices({ revision: settings.revision, policy: draft,
        jevKey: key, confirmDraftTarget: consent });
      setSettings(value); setDraft(value.policy); setKey(undefined); setConsent(undefined); setStatus('saved');
    } catch (error) { setStatus(String(error).includes('model-services:stale') ? 'stale' : 'failed'); }
  };
  return <section className="model-routing" aria-busy={busy}>
    <fieldset disabled={busy}>
      {poolSection('auxiliaryPool', <>
        {field('title', t('会话标题', 'Session titles'), { legacy: t('沿用原设置', 'Use original settings') },
          t('自动生成标题时使用首条消息片段。', 'Use an excerpt of the first message for automatic titles.'))}
        {field('next', t('预测下一句', 'Suggest a follow-up'), { off },
          t('回复结束后，在空输入框中建议下一句。', 'Suggest a message in the empty composer after a reply.'))}
        {field('completion', t('补全草稿', 'Complete drafts as I type'), { off },
          t('输入停顿时发送未提交的草稿片段，可能消耗额度。', 'Pausing sends unsent draft excerpts. Charges may apply.'))}
        {needsConsent && <label className="checkbox"><input type="checkbox" checked={consent === target}
          onChange={e => setConsent(e.target.checked ? target : undefined)}/>
          {t('允许自动发送草稿片段至', 'Allow automatic draft sharing with')} {draftResource?.providerName} · {nameOf(target)} · {draftResource?.destination}</label>}
        {target && <label className="checkbox"><input type="checkbox" role="switch" checked={draft.completionContextTarget === target}
          onChange={e => update({ completionContextTarget: e.target.checked ? target : undefined })}/>
          {t('补全时一并发送最近一轮脱敏对话至', 'Include the latest redacted exchange when completing drafts with')} {draftResource?.providerName} · {nameOf(target)}</label>}
        <label className="checkbox"><input type="checkbox" role="switch" checked={draft.history}
          onChange={e => update({ history: e.target.checked })}/>{t('优先匹配当前会话的历史输入（仅本地）', 'Match previous prompts in this chat locally first')}</label>
        {draft.next !== 'off' && <p className="muted">{t('最近一轮对话片段将发送至预测服务及已启用的筛选服务，可能分别消耗额度。',
          'The latest exchange is shared with the generator and any enabled classifier. Each may incur charges.')}</p>}
      </>)}
      {poolSection('decisionPool', <>
      {field('decision', t('建议筛选模型', 'Suggestion classifier'), { off },
        t('仅在预测下一句前判断是否需要建议，不读取草稿。', 'Filter follow-ups before generation, without reading drafts.'))}
      {(hasJev || (settings.hasJevKey && key !== null)) && <div className="routing-key">
        <label>TypeSafe API Key<input type="password" autoComplete="new-password" spellCheck={false}
          placeholder={settings.hasJevKey && key !== null ? t('已保存，留空不修改', 'Saved, leave blank to keep') : ''}
          value={key ?? ''} onChange={e => { setKey(e.target.value.trim() || undefined); setStatus('ready'); }}/></label>
        {settings.hasJevKey && <button type="button" className="icon-button" aria-label={t('移除密钥并关闭筛选', 'Remove key and disable classifier')}
          data-tooltip={t('移除密钥并关闭筛选', 'Remove key and disable classifier')}
          onClick={() => {
            setKey(null);
            update({ decision: purposeTarget(draft, 'decision') === 'jev' ? 'off' : draft.decision,
              decisionPool: { members: draft.decisionPool.members.filter(ref => ref !== 'jev'),
                default: draft.decisionPool.default === 'jev' ? null : draft.decisionPool.default } });
          }}><Trash2 size={15}/></button>}
      </div>}
      </>)}
      {poolSection('workerPool', <p className="muted">{t('此池只列出兼容的自定义供应商模型。Step 5 和 Step 3.7 Flash 是百工内置选项，无需入池。移出池内模型会撤销已有连接对该模型的授权。',
        'This pool lists compatible custom provider models. Built-in Step 5 and Step 3.7 Flash do not need to be added. Removing a pool model revokes existing access to it.')}</p>)}
    </fieldset>
    <div className="button-row">
      {pending && <small role="status">{pending}</small>}
      {status === 'saved' && <small role="status">{t('已保存', 'Saved')}</small>}
      {(status === 'failed' || status === 'stale') && <small role="alert">{status === 'stale'
        ? t('配置已更改，重新加载会放弃本次编辑。', 'Settings changed. Reloading discards these edits.')
        : t('保存失败，请检查配置后重试。', 'Save failed. Check your settings and retry.')}</small>}
      {status === 'stale' && retry}
      <button type="button" disabled={busy || !dirty} onClick={() => {
        setDraft(settings.policy); setKey(undefined); setConsent(undefined); setStatus('ready');
      }}>{t('放弃更改', 'Discard changes')}</button>
      <button type="button" className="primary" disabled={busy || !dirty || !!pending}
        onClick={() => void save()}><Save size={15}/>{t('保存', 'Save')}</button>
    </div>
  </section>;
}
