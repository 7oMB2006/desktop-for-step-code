import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { SettingsModelPicker, type PickerProps } from './ModelRoutingSettings';
import { effortLabel, ModelEffortPicker } from './ModelEffortPicker';
import './model-picker-list.css';
import { RotateCcw, Save } from 'lucide-react';
import type { DesktopBridge, Model } from './contracts';
import { AgentRoleIcon } from './AgentRole';
import { DisclosureSelect } from './DisclosureSelect';
import { subagentModelCatalog, subagentModelId, subagentModelLevels, subagentRoles, validSubagentModel,
  type SubagentEffort, type SubagentRole, type SubagentRoleModel, type SubagentRoleSettings } from './subagent-role-models';
import './subagent-role-settings.css';

const names = { general: ['通用', 'General'], explore: ['探路', 'Explore'], review: ['审查', 'Review'], planner: ['规划', 'Planner'] };
export function subagentEffortLabel(effort: SubagentEffort | undefined, language: 'zh' | 'en') {
  if (effort === undefined) return language === 'zh' ? '模型默认' : 'Model default';
  return effortLabel(effort, language);
}

export function SubagentModelPicker({ language, catalog, value, onChange, name, disabled }: {
  language: 'zh' | 'en'; catalog: ReadonlyMap<string, Model>; value: string | null;
  onChange: (model: Model | null) => void; name?: string; disabled?: boolean;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const label = t('模型', 'Model');
  const options = [...catalog].map(([ref, model]) => [ref, `${model.name} · ${model.providerName ?? model.provider}`] as const);
  const labels = new Set<string>();
  const duplicates = new Set<string>();
  for (const [, text] of options) {
    if (labels.has(text)) duplicates.add(text);
    labels.add(text);
  }
  return <label>{label}<DisclosureSelect aria-label={name ? `${name} ${label}` : undefined} value={value ?? ''} disabled={disabled}
    onChange={event => {
      const ref = event.target.value;
      const model = catalog.get(ref);
      if (!ref) onChange(null);
      else if (model) onChange(model);
    }}>
    <option value="">{t('继承主会话', 'Inherit conversation')}</option>
    {value && !catalog.has(value) && <option value={value} disabled>{value} ({t('不可用', 'unavailable')})</option>}
    {options.map(([ref, text]) => <option key={ref} value={ref}>{duplicates.has(text) ? `${text} (${ref})` : text}</option>)}
  </DisclosureSelect></label>;
}

export const RoleFavorites = createContext<PickerProps & { inheritedModel?: Model }>({});

export function RolePickers({ catalog, language, value, effort, name, disabled = false, optional = true, onModel, onEffort }: {
  catalog: ReadonlyMap<string, Model>; language: 'zh' | 'en'; value: string | null; effort?: SubagentEffort;
  name?: string; disabled?: boolean; optional?: boolean; onModel(model: Model | null): void; onEffort(level?: SubagentEffort): void;
}) {
  const { inheritedModel, ...favorites } = useContext(RoleFavorites);
  const zh = language === 'zh';
  const modelLabel = zh ? '模型' : 'Model';
  const effortTitle = zh ? '思考强度' : 'Thinking effort';
  const label = (title: string) => name ? `${name} ${title}` : title;
  const models = Array.from(catalog, ([ref, model]) => ({ ...model, ref }));
  const model = catalog.get(value ?? '');
  const available = model ? subagentModelLevels(model) : [];
  const fallback = subagentEffortLabel(undefined, language);
  const levels = optional ? [fallback, ...available] : available;
  const stale = effort && !available.includes(effort);
  const caption = !value ? zh ? '继承' : 'Inherited' : effort ? effortLabel(effort, language)
    : model?.thinkingServiceDefault ? zh ? '服务默认' : 'Service default' : fallback;
  return <>
    <div className="role-picker-field"><span className="role-model-label">{modelLabel}
      {!value && inheritedModel && <small className="muted" title={`${inheritedModel.provider}/${inheritedModel.id}`}>{inheritedModel.name}</small>}
    </span>
      <SettingsModelPicker {...favorites} models={models} language={language} label={label(modelLabel)} disabled={disabled}
        value={value ?? ''} choices={{ '': zh ? '继承主会话' : 'Inherit conversation' }}
        onChange={ref => { if (ref !== (value ?? '')) onModel(catalog.get(ref) ?? null); }}/>
    </div>
    <div className="role-picker-field">{effortTitle}
      <ModelEffortPicker {...favorites} effortField={{ label: label(effortTitle), caption }} language={language}
        models={models} model={model} levels={levels} level={effort ?? fallback}
        disabled={disabled || !model || !available.length || model.reasoning === false}
        onModel={async next => onModel(next)}
        onEffort={async next => onEffort(available.find(level => level === next))}/>
      {optional && stale && <button type="button" disabled={disabled} onClick={() => onEffort(undefined)}>
        <RotateCcw size={14}/>{fallback}</button>}
    </div>
  </>;
}

export function SubagentModelSection({ title, children, footer }: { title: string; children: ReactNode; footer?: ReactNode }) {
  return <div className="subagent-definition-model">
    <h4>{title}</h4>
    <div className="subagent-definition-model-fields">{children}</div>
    {footer && <div className="subagent-definition-footer">{footer}</div>}
  </div>;
}

export function LegacySubagentRoleSettings(props: Parameters<typeof SubagentRoleSettings>[0] & {
  bridge: Pick<DesktopBridge, 'subagentRoleSettings' | 'saveSubagentRole' | 'subagentDefinitions'>;
}) {
  const [legacy, setLegacy] = useState(false);
  useEffect(() => {
    let active = true;
    void props.bridge.subagentDefinitions().then(result => { if (active) setLegacy(!result.available); },
      () => { if (active) setLegacy(true); });
    return () => { active = false; };
  }, [props.bridge]);
  return legacy ? <SubagentRoleSettings {...props}/> : null;
}

export function SubagentRoleSettings({ bridge, language, models }: {
  bridge: Pick<DesktopBridge, 'subagentRoleSettings' | 'saveSubagentRole'>;
  language: 'zh' | 'en';
  models: Model[];
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const [settings, setSettings] = useState<SubagentRoleSettings>();
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void bridge.subagentRoleSettings().then(value => { if (active) setSettings(value); },
      () => { if (active) setLoadError(true); });
    return () => { active = false; };
  }, [bridge, attempt]);
  const catalog = subagentModelCatalog(models);
  return <section className="subagent-role-settings" data-settings-anchor="subagent-models">
    <h3>{t('子代理模型', 'Subagent models')}</h3>
    {loadError ? <div role="alert">{t('无法读取角色配置。', 'Could not read role settings.')} <button onClick={() => { setLoadError(false); setAttempt(n => n + 1); }}>{t('重试', 'Retry')}</button></div>
      : !settings ? <p role="status">{t('加载中…', 'Loading…')}</p>
        : !settings.available ? <p>{t('当前 Step Code 运行时不支持角色配置。', 'This Step Code runtime does not support role settings.')}</p>
          : <>
            <p className="subagent-role-scope">{t('仅用于新发起的普通委派。Workflow 和已启动的子代理不受影响。', 'Applies to new standard delegations. Workflows and existing subagents are unaffected.')}</p>
            {subagentRoles.map(role => <RoleRow key={role} role={role} language={language} catalog={catalog} modelOnly={settings.modelOnly} saved={settings.values[role]}
              onSave={async value => { const result = await bridge.saveSubagentRole(role, value); setSettings(current => current && ({ ...current, values: result })); }}/>)}
          </>}
  </section>;
}

export function RoleRow({ role, language, catalog, modelOnly, saved, onSave, detail }: {
  role: SubagentRole;
  language: 'zh' | 'en';
  catalog: ReadonlyMap<string, Model>;
  modelOnly?: boolean;
  saved?: SubagentRoleModel;
  onSave: (value: SubagentRoleModel | null) => Promise<void>;
  detail?: boolean;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const name = names[role][language === 'zh' ? 0 : 1];
  const [pending, setDraft] = useState<SubagentRoleModel | null>();
  const draft = pending === undefined ? saved ?? null : pending;
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<'saved' | 'error'>();
  const selected = draft && catalog.get(subagentModelId(draft));
  const levels = selected ? subagentModelLevels(selected) : [];
  const canEditEffort = Boolean(selected && levels.length && selected.reasoning !== false);
  const invalid = Boolean(draft && (!validSubagentModel(catalog, draft) || (!modelOnly && draft.effort === undefined)));
  const changed = JSON.stringify(draft) !== JSON.stringify(saved ?? null);
  function update(value: SubagentRoleModel | null) {
    setState(undefined);
    setDraft(value);
  }
  function chooseModel(model: Model | null) {
    if (!model) return update(null);
    const available = subagentModelLevels(model);
    const effort = draft?.effort && available.includes(draft.effort) ? draft.effort : modelOnly ? undefined : available[0];
    update({ provider: model.provider, id: model.id, ...(effort === undefined ? {} : { effort }) });
  }
  const fields = detail ? <RolePickers language={language} catalog={catalog} value={draft ? subagentModelId(draft) : null}
    name={name} disabled={busy} optional={!!modelOnly} effort={draft?.effort} onModel={chooseModel}
    onEffort={effort => { if (draft) update({ provider: draft.provider, id: draft.id, ...(effort ? { effort } : {}) }); }}/> : <>
    <SubagentModelPicker language={language} catalog={catalog} value={draft ? subagentModelId(draft) : null} name={name} disabled={busy}
      onChange={chooseModel}/>
    <label>{t('思考强度', 'Thinking effort')}<DisclosureSelect aria-label={`${name} ${t('思考强度', 'thinking effort')}`} value={draft?.effort ?? ''} disabled={busy || !canEditEffort} onChange={event => {
      if (!draft) return;
      const { provider, id } = draft;
      const effort = levels.find(level => level === event.target.value);
      if (effort) update({ provider, id, effort });
      else if (modelOnly && !event.target.value) update({ provider, id });
    }}>
      {(!draft || modelOnly || draft.effort === undefined) && <option value="">{!draft ? t('继承', 'Inherited')
        : selected?.thinkingServiceDefault ? t('服务默认', 'Service default') : subagentEffortLabel(undefined, language)}</option>}
      {draft?.effort && !levels.includes(draft.effort) && <option value={draft.effort} disabled>{subagentEffortLabel(draft.effort, language)}</option>}
      {levels.map(level => <option key={level} value={level}>{subagentEffortLabel(level, language)}</option>)}
    </DisclosureSelect></label>
  </>;
  const save = <button type="button" aria-label={`${t('保存', 'Save')} ${name}`} aria-disabled={!changed || invalid || busy} onClick={() => {
      if (!changed || invalid || busy) return;
      setBusy(true); setState(undefined);
      void onSave(draft).then(() => { setDraft(undefined); setState('saved'); }, () => setState('error')).finally(() => setBusy(false));
    }}>{detail && <Save size={14}/>}
      {busy ? t('保存中…', 'Saving…') : detail ? t('保存模型设置', 'Save model settings') : t('保存', 'Save')}</button>;
  const resetLabel = t('恢复模型默认档位', 'Restore model default effort');
  const resetEffort = !detail && modelOnly && selected && !canEditEffort && draft?.effort !== undefined && invalid
    ? <button type="button" title={resetLabel} aria-label={resetLabel} disabled={busy}
      onClick={() => update({ provider: draft.provider, id: draft.id })}><RotateCcw size={14}/></button> : null;
  const result = (invalid || state) && <small className="subagent-role-result" role={invalid || state === 'error' ? 'alert' : 'status'}>{invalid
      ? t('所选模型或档位不可用。', 'The selected model or effort is unavailable.') : state === 'error'
        ? t('保存失败，请检查模型后重试。', 'Save failed. Check the model and retry.') : t('已保存', 'Saved')}</small>;
  if (detail) return <SubagentModelSection title={t('模型设置', 'Model settings')}
    footer={<>{result || <small role="status" className="muted">{changed ? t('未保存', 'Unsaved') : ''}</small>}{resetEffort}{save}</>}>
    {fields}
  </SubagentModelSection>;
  return <div className="subagent-role-row">
    <div className="subagent-role-name">
      <span aria-hidden="true"><AgentRoleIcon agent={role} language={language}/></span>
      <div className="subagent-role-name-text"><strong>{name}</strong><small>{role}</small></div>
    </div>
    {fields}{save}{resetEffort}{result}
  </div>;
}
