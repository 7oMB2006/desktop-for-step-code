import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Bot, ChevronRight, Copy, Download, FileText, Pencil, Plus, Puzzle, RotateCcw, Save, ShieldOff, Trash2, Upload } from 'lucide-react';
import { PersonalColor, PersonalSwitch, PersonalTools } from './PersonalTools';
import { colorValue, exportRole, importRole, presets, selectedDraft } from './personal-role';
import { subagentModelLevels } from './subagent-role-models';
import { AgentRoleIcon, roleFor } from './AgentRole';
import { DisclosureSelect } from './DisclosureSelect';
import { RoleFavorites, RolePickers, RoleRow, SubagentModelPicker, SubagentModelSection, subagentEffortLabel } from './SubagentRoleSettings';
import type { PickerProps } from './ModelRoutingSettings';
import type { DesktopBridge, Model } from './contracts';
import { conflictingSubagentNames, type PersonalSubagent, type PluginNameSource,
  type SubagentDefinition, type SubagentDefinitionCatalog, type SubagentDefinitionDraft } from './subagent-definitions';
import { isSubagentRole, subagentModelCatalog, subagentModelId, type SubagentRoleSettings } from './subagent-role-models';
import './subagent-definitions-settings.css';

type Editor = SubagentDefinitionDraft & { revision: string | null; requested?: string[]; originalSlug?: string };
type Language = 'zh' | 'en';
type CurrentSession = { runtimeId: string; sessionId: string; name?: string; model?: Model };
type PluginRole = Extract<SubagentDefinition, { source: 'plugin' }>;
const blank: Editor = { slug: '', displayName: '', description: '', prompt: '', model: null, profile: 'read', revision: null };
const newId = '@new';
const groups = ['builtin', 'personal', 'plugin', 'file'] as const;
const labels = (language: Language) => (zh: string, en: string) => language === 'zh' ? zh : en;
const profileLabels = (t: ReturnType<typeof labels>) => ({
  read: t('读取和搜索', 'Read and search'),
  command: t('读取和命令', 'Read and run commands'),
  edit: t('读取、修改和命令', 'Read, edit and run commands'),
});
const editable = ({ slug, displayName, description, prompt, model, profile, revision, policy, tools }: PersonalSubagent): Editor =>
  ({ slug, displayName: displayName ?? slug, description, prompt, model, profile, revision, ...(policy ? { policy, tools } : {}) });

function suggestedSlug(name: string, fallback: string, ids: readonly string[]) {
  const stem = /^[\x20-\x7e]+$/u.test(name)
    ? name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 48)
    : '';
  const base = stem || fallback;
  let slug = base;
  for (let index = 2; ids.includes(`custom:${slug}`); index++) {
    const suffix = `-${index}`;
    slug = `${base.slice(0, 48 - suffix.length)}${suffix}`;
  }
  return slug;
}

function duplicateName(name: string, suffix: string) {
  const prefix = name.slice(0, 72).replace(/[\uD800-\uDBFF]$/u, '');
  return `${prefix} ${suffix}`;
}

function ModelValue({ label, value }: { label: string; value: string }) {
  return <div className="subagent-definition-model-value"><span>{label}</span><span>{value}</span></div>;
}

function RoleDefinition({ title, children }: { title: string; children: ReactNode }) {
  return <div className="subagent-definition-definition"><h4>{title}</h4>{children}</div>;
}

function RoleDialog({ title, cancel, children }: { title: string; cancel(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="skills-preview-dialog subagent-role-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); cancel(); }}
    onKeyDown={event => event.stopPropagation()}>
    <header><h3 id={titleId}>{title}</h3></header>
    {children}
  </dialog>;
}

function PersonalEditor({ initial, language, modelCatalog, names, roleIds, namesAvailable, onSave, onClose, catalog, onColor }: {
  onColor(color?: string): void;
  catalog: SubagentDefinitionCatalog;
  initial: Editor; language: Language; modelCatalog: ReadonlyMap<string, Model>;
  names: string[]; roleIds: string[]; namesAvailable: boolean;
  onSave(value: Editor): Promise<void>; onClose(): void;
}) {
  const t = labels(language);
  const [start] = useState(() => catalog.policyAvailable ? { ...initial, ...selectedDraft(initial) } : initial);
  const [draft, setDraft] = useState<Editor>(start);
  const policy = draft.policy;
  const model = modelCatalog.get(draft.model ?? '');
  const levels = model ? subagentModelLevels(model) : [];
  const [busy, setBusy] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [error, setError] = useState('');
  const [customSlug, setCustomSlug] = useState(false);
  const firstField = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { firstField.current?.focus(); }, []);
  const dirty = JSON.stringify(draft) !== JSON.stringify(start);
  const normalizedName = draft.displayName.trim().normalize('NFC');
  const validName = !namesAvailable || normalizedName && draft.displayName.length <= 80 && normalizedName.length <= 80
    && !/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069\uD800-\uDFFF]/u.test(draft.displayName);
  const valid = /^[a-z0-9][a-z0-9-]{0,47}$/u.test(draft.slug) && validName && draft.description.trim() && draft.prompt.trim();
  const unavailableModel = (draft.model !== null && (!initial.revision || draft.model !== initial.model) && !model)
    || Boolean(policy?.effort && !levels.includes(policy.effort));
  const duplicateName = conflictingSubagentNames([draft.displayName], names).length > 0;
  const set = (patch: Partial<Editor>) => { setDraft(current => ({ ...current, ...patch })); setError(''); };
  function cancel() {
    if (busy) return;
    if (discard) { setDiscard(false); requestAnimationFrame(() => firstField.current?.focus()); }
    else if (dirty) setDiscard(true);
    else onClose();
  }
  async function save() {
    if (!valid || unavailableModel || busy || discard || (initial.revision && !dirty)) return;
    setBusy(true);
    setError('');
    const { requested, originalSlug, ...input } = draft;
    try { await onSave(input); }
    catch (cause) {
      setError(String(cause).includes('subagent:conflict')
        ? t('角色已存在或已在别处更改。可换一个标识，或取消后重新加载。',
          'This role already exists or changed elsewhere. Choose another identifier, or cancel and reload.')
        : String(cause).includes('subagent:tools-unavailable') ? t('项目或工具已变化，请重新加载角色。', 'Project or tools changed. Reload roles.')
        : String(cause).includes('subagent:model-unavailable') ? t('所选模型不可用。', 'The selected model is unavailable.')
          : t('无法保存角色，编辑内容已保留。', 'Could not save the role. Your draft is preserved.'));
    } finally { setBusy(false); }
  }
  return <form className="subagent-definition-form" aria-label={initial.revision ? t('编辑个人角色', 'Edit personal role') : t('新建角色', 'Create role')}
    onSubmit={event => { event.preventDefault(); void save(); }}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel(); } }}>
    <fieldset disabled={busy || discard}>
      {draft.requested && <p className="personal-import" role="status">
        {t('导入预览 · 默认停用，工具需重新授权。', 'Import preview · Disabled by default. Select permissions again.')}
        {draft.originalSlug !== initial.slug && <><br/>{t('标识冲突或不合规，已建议新标识。', 'Identifier unavailable. A new ID is suggested.')}</>}
        {draft.requested.length > 0 && <><br/>{t('文件声明：', 'Requested: ')}{draft.requested.map(name =>
          presets.edit.includes(name) || catalog.roleTools?.some(tool => tool.name === name) ? name : `${name} (${t('不可用', 'unavailable')})`).join(', ')}</>}
      </p>}
      {policy && <div className="personal-options">
        <PersonalSwitch label={t('启用角色', 'Enabled')} checked={policy.enabled} change={enabled => set({ policy: { ...policy, enabled } })}/>
        <PersonalColor label={t('列表图标颜色', 'List icon color')} value={policy.color} change={color => {
          set({ policy: { ...policy, color } });
          onColor(color);
        }}/>
      </div>}
      {namesAvailable && <label>{t('显示名称', 'Display name')}
        <input ref={firstField} value={draft.displayName} maxLength={80} required
          onChange={event => set({ displayName: event.target.value, ...(!initial.revision && !customSlug
            ? { slug: suggestedSlug(event.target.value, initial.slug, roleIds) } : {}) })}/>
        {normalizedName.length > 80 && <small className="muted" role="alert">
          {t('名称规范化后超过长度限制。', 'The normalized name exceeds the length limit.')}</small>}
        {duplicateName && <small className="muted">{t('名称与其他角色重复，调用时需要选择具体角色。',
          'Another role has this name. Choose the intended role when delegating.')}</small>}
      </label>}
      {!initial.revision && <label>{t('角色标识', 'Role identifier')}
        <input ref={!namesAvailable ? firstField : undefined} value={draft.slug} maxLength={48} required pattern={'[a-z0-9][a-z0-9\\-]{0,47}'}
          placeholder="release-review" onChange={event => {
            setCustomSlug(true);
            set({ slug: event.target.value, ...(!namesAvailable ? { displayName: event.target.value } : {}) });
          }}/>
        <small className="muted">{t('仅支持小写英文、数字和连字符；保存后不可更改。',
          'Use lowercase letters, digits and hyphens. The identifier cannot change after saving.')}</small>
      </label>}
      <label>{t('职责', 'Description')}
        <input ref={!namesAvailable && initial.revision ? firstField : undefined} value={draft.description} maxLength={240} required
          onChange={event => set({ description: event.target.value })}/>
      </label>
      <SubagentModelSection title={t('模型设置', 'Model settings')}>
        {policy ? <RolePickers catalog={modelCatalog} language={language} value={draft.model} effort={policy.effort}
          onModel={model => set({ model: model ? subagentModelId(model) : null, policy: { ...policy, effort: undefined } })}
          onEffort={effort => set({ policy: { ...policy, effort } })}/> : <>
          <SubagentModelPicker language={language} catalog={modelCatalog} value={draft.model}
            onChange={model => set({ model: model ? subagentModelId(model) : null })}/>
          <ModelValue label={t('思考强度', 'Thinking effort')} value={t('不单独设置', 'Not set separately')}/>
        </>}
      </SubagentModelSection>
      <RoleDefinition title={t('角色定义', 'Role definition')}>
        {policy ? <PersonalTools draft={selectedDraft(draft)} catalog={catalog} set={set} t={t}/> : <label>{t('可用工具', 'Available tools')}
          <DisclosureSelect value={draft.profile} onChange={event => set({ profile: event.target.value as Editor['profile'] })}>
            {Object.entries(profileLabels(t)).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </DisclosureSelect>
        </label>}
        <label>{t('系统提示词', 'System prompt')}
          <textarea value={draft.prompt} maxLength={12000} spellCheck={false} required onChange={event => set({ prompt: event.target.value })}/>
        </label>
      </RoleDefinition>
      {(error || unavailableModel) && <p className="subagent-definition-error" role="alert">
        {error || t('所选模型不可用。', 'The selected model is unavailable.')}</p>}
    </fieldset>
    <footer className="subagent-definition-footer">
      <small className="muted" role="status">{discard ? t('放弃未保存的更改？', 'Discard unsaved changes?') : dirty ? t('未保存', 'Unsaved') : ''}</small>
      <div className="subagent-definition-actions">{discard ? <>
        <button type="button" ref={button => button?.focus()} onClick={cancel}>{t('继续编辑', 'Keep editing')}</button>
        <button type="button" onClick={onClose}>{t('放弃更改', 'Discard changes')}</button>
      </> : <>
        <button type="button" disabled={busy} onClick={cancel}>{t('取消', 'Cancel')}</button>
        <button className="primary" type="submit" disabled={busy || !valid || unavailableModel || Boolean(initial.revision && !dirty)}>
          <Save size={15}/>{draft.requested ? t('确认导入', 'Confirm import') : t('保存角色', 'Save role')}</button>
      </>}</div>
    </footer>
  </form>;
}

export function SubagentDefinitionsSettings({ bridge, language, models, currentSession, ...favorites }: PickerProps & {
  bridge: Pick<DesktopBridge, 'subagentDefinitions' | 'saveSubagentDefinition' | 'removeSubagentDefinition' | 'copyText' |
    'subagentRoleSettings' | 'saveSubagentRole' | 'revokePluginSubagentRole'>;
  language: Language;
  models: Model[];
  currentSession?: CurrentSession;
}) {
  const t = labels(language);
  const [catalog, setCatalog] = useState<SubagentDefinitionCatalog>();
  const [builtin, setBuiltin] = useState<SubagentRoleSettings>();
  const [selectedId, setSelectedId] = useState('review');
  const [showDetail, setShowDetail] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Editor>>({});
  function previewColor(id: string, color?: string) {
    setDrafts(current => {
      const draft = current[id];
      if (!draft) return current;
      return { ...current, [id]: { ...draft, policy: { ...selectedDraft(draft).policy, color } } };
    });
  }
  const [pendingDelete, setPendingDelete] = useState<PersonalSubagent>();
  const [deleting, setDeleting] = useState(false);
  const [pendingRevoke, setPendingRevoke] = useState<{ role: PluginRole; session: CurrentSession }>();
  const [revoking, setRevoking] = useState(false);
  const [loading, setLoading] = useState(true);
  const [catalogError, setCatalogError] = useState(false);
  const [builtinError, setBuiltinError] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const inspector = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const editFocus = useRef<string | null>(null);
  const currentSessionRef = useRef(currentSession);
  const roles = catalog?.roles ?? [];
  const namesAvailable = catalog?.nameMappingAvailable === true;
  const newDraft = drafts[newId];
  const modelCatalog = subagentModelCatalog(models);
  const inherit = t('继承主会话', 'Inherit conversation');
  const inheritedModel = currentSession?.model;
  const modelTitle = (id: string | null) => id === null
    ? inheritedModel ? `${inherit} · ${inheritedModel.name}` : inherit
    : modelCatalog.get(id)?.name ?? id;
  const roleTitle = (role: SubagentDefinition) => role.source === 'builtin' ? roleFor(role.id).name[language === 'zh' ? 0 : 1]
    : role.source === 'personal' ? role.displayName || role.slug
    : role.source === 'plugin' ? role.displayName || role.id : role.id;
  const roleNames = (role: SubagentDefinition) => [
    role.id,
    ...(role.source === 'builtin' ? roleFor(role.id).name
      : role.source === 'personal' ? [role.displayName || role.slug]
      : role.source === 'plugin' && role.displayName ? [role.displayName] : []),
    ...(role.source === 'plugin' ? role.aliases ?? [] : []),
    ...(role.source === 'builtin' && role.id === 'general' ? ['general-purpose', 'general purpose', 'general_purpose'] : []),
  ];
  const otherNames = (id: string) => roles.filter(role => role.id !== id).flatMap(roleNames);
  const pluginNameSource = (source: PluginNameSource) => source === 'compatibility'
    ? t('Desktop 兼容映射（非插件作者声明）', 'Desktop compatibility mapping (not declared by the plugin author)')
    : t('插件作者声明', 'Declared by the plugin author');
  const sourceLabel = (source: SubagentDefinition['source']) => source === 'builtin' ? t('内置角色', 'Built-in role')
    : source === 'file' ? t('本地配置文件 · 只读', 'Local configuration file · Read only')
    : source === 'plugin' ? t('插件角色 · 只读', 'Plugin role · Read only') : t('个人角色', 'Personal role');
  const groupTitle = { builtin: t('内置角色', 'Built-in roles'), personal: t('个人角色', 'Personal roles'),
    plugin: t('插件角色', 'Plugin roles'), file: t('本地配置文件', 'Local configuration files') };

  const refresh = useCallback(async (active: () => boolean = () => true) => {
    setLoading(true);
    setCatalogError(false);
    setBuiltinError(false);
    const [definitions, settings] = await Promise.allSettled([bridge.subagentDefinitions(), bridge.subagentRoleSettings()]);
    if (!active()) return;
    if (definitions.status === 'fulfilled') {
      setCatalog(definitions.value);
      setSelectedId(id => definitions.value.roles.some(role => role.id === id) ? id
        : (definitions.value.roles.find(role => role.id === 'review') ?? definitions.value.roles[0])?.id ?? '');
    } else setCatalogError(true);
    if (settings.status === 'fulfilled') setBuiltin(settings.value);
    else setBuiltinError(true);
    setLoading(false);
  }, [bridge]);
  useEffect(() => {
    let active = true;
    void refresh(() => active);
    return () => { active = false; };
  }, [refresh]);
  useLayoutEffect(() => {
    currentSessionRef.current = currentSession;
    setPendingRevoke(undefined);
    setStatus('');
    setError('');
  }, [currentSession?.runtimeId, currentSession?.sessionId]);

  function select(id: string) {
    setSelectedId(id);
    setShowDetail(true);
    setStatus('');
    setError('');
    requestAnimationFrame(() => {
      if (inspector.current) inspector.current.scrollTop = 0;
      if (backButton.current?.checkVisibility()) inspector.current?.focus();
    });
  }
  function returnToList() {
    setShowDetail(false);
    requestAnimationFrame(() => (list.current?.querySelector<HTMLButtonElement>('[aria-current="true"]') ?? addButton.current)?.focus());
  }
  async function preview(file: File) {
    try {
      if (file.size > 65536 || !/\.md$/iu.test(file.name)) throw new Error();
      const { name, ...data } = importRole(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
      const slug = suggestedSlug(name, 'imported-role', roles.map(role => role.id));
      setDrafts(current => current[newId] ? current : { ...current, [newId]: { ...data, slug, originalSlug: name, revision: null } });
      select(newId);
    } catch { setError(t('无法导入，请检查 Markdown 格式、名称、职责和提示词（最大 64 KB）。',
      'Check Markdown format, name, description and prompt (64 KB maximum).')); }
  }
  function startNew(role?: SubagentDefinition) {
    if (newDraft) { select(newId); return; }
    let slug: string;
    do slug = `agent-${crypto.randomUUID().replace(/-/gu, '').slice(0, 12)}`;
    while (roles.some(item => item.id === `custom:${slug}`));
    // Duplication must not grant the source role's permissions or model.
    const displayName = role ? duplicateName(roleTitle(role), t('副本', 'copy')) : '';
    if (!namesAvailable) {
      const stem = role?.id.split(':').at(-1)?.replace(/[^a-z0-9-]/gu, '-').replace(/^-+/u, '').slice(0, 39);
      slug = stem ? suggestedSlug(`${stem}-copy`, slug, roles.map(item => item.id)) : '';
    } else if (role) slug = suggestedSlug(displayName, slug, roles.map(item => item.id));
    setDrafts(current => ({ ...current, [newId]: role ? { ...blank, slug, ...(catalog?.policyAvailable ? { tools: [] } : {}),
      displayName: namesAvailable ? displayName : slug, description: role.description.slice(0, 240),
      prompt: role.prompt.slice(0, 12000) } : { ...blank, slug, displayName: namesAvailable ? '' : slug } }));
    setSelectedId(newId);
    setShowDetail(true);
    setStatus('');
    setError('');
    if (inspector.current) inspector.current.scrollTop = 0;
  }
  function closeDraft(id: string) {
    setDrafts(current => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  }
  // The edit button is mounted by the commit that closes the editor.
  useLayoutEffect(() => {
    const id = editFocus.current;
    if (!id) return;
    editFocus.current = null;
    if (selectedId !== id || !showDetail) return;
    const detail = inspector.current?.querySelector<HTMLElement>('section[data-definition-id]:not([hidden])');
    if (detail?.dataset.definitionId === id && detail.checkVisibility()) detail.querySelector<HTMLButtonElement>('.subagent-definition-edit')?.focus();
  }, [drafts, selectedId, showDetail]);
  async function save(id: string, draft: Editor) {
    const saved = await bridge.saveSubagentDefinition(draft);
    editFocus.current = saved.id;
    setCatalog(current => current && { ...current, roles: [...current.roles.filter(role => role.id !== saved.id), saved] });
    closeDraft(id);
    setSelectedId(current => current === id ? saved.id : current);
    setStatus(t('角色已保存', 'Role saved'));
  }
  async function remove() {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      await bridge.removeSubagentDefinition({ slug: pendingDelete.slug, revision: pendingDelete.revision });
      setCatalog(current => current && { ...current, roles: current.roles.filter(role => role.id !== pendingDelete.id) });
      setSelectedId('review');
      setShowDetail(false);
      setStatus(t('角色已删除', 'Role deleted'));
      requestAnimationFrame(() => addButton.current?.focus());
    } catch (cause) {
      setError(String(cause).includes('subagent:conflict') ? t('角色已在别处更改。请重新加载后再删除。',
        'This role changed elsewhere. Reload before deleting it.') : t('无法删除角色。', 'Could not delete the role.'));
    } finally { setDeleting(false); setPendingDelete(undefined); }
  }
  async function revoke() {
    const target = pendingRevoke;
    if (!target || revoking) return;
    setRevoking(true);
    setError('');
    setStatus('');
    try {
      await bridge.revokePluginSubagentRole(target.session.runtimeId, target.session.sessionId, target.role.id);
      if (currentSessionRef.current?.runtimeId === target.session.runtimeId
        && currentSessionRef.current?.sessionId === target.session.sessionId)
        setStatus(t('当前会话中此角色的授权已撤销。', 'This role authorization was revoked in the current conversation.'));
    } catch {
      if (currentSessionRef.current?.runtimeId === target.session.runtimeId
        && currentSessionRef.current?.sessionId === target.session.sessionId)
        setError(t('未能确认撤销结果，请返回原会话后重试。', 'Could not confirm revocation. Return to the original conversation and try again.'));
    } finally {
      setRevoking(false);
      setPendingRevoke(current => current === target ? undefined : current);
    }
  }

  return <RoleFavorites.Provider value={{ ...favorites, inheritedModel }}><section className="subagent-definitions" data-detail={showDetail ? 'open' : 'closed'} aria-labelledby="subagent-definitions-title">
    <header className="subagent-definition-header">
      <h3 id="subagent-definitions-title">{t('子代理', 'Subagents')}</h3>
      <small className="muted" role="status">{status}</small>
      <div className="subagent-definition-actions">
        {catalog?.policyAvailable && <>
          <input hidden type="file" accept=".md" ref={upload} onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void preview(file);
          }}/>
          <button type="button" className="icon-button" disabled={loading || !!newDraft} onClick={() => upload.current?.click()}
            aria-label={t('导入角色', 'Import role')} data-tooltip={t('导入 Markdown', 'Import Markdown')}><Upload size={15}/></button>
        </>}
        <button type="button" ref={addButton} disabled={!catalog?.available || loading} onClick={() => startNew()}>
          <Plus size={15}/>{t('新建子代理', 'New subagent')}</button>
        <button type="button" className="icon-button" disabled={loading || Object.keys(drafts).length > 0}
          aria-label={t('重新加载角色', 'Reload roles')} data-tooltip={t('重新加载角色', 'Reload roles')}
          onClick={() => { setError(''); setStatus(''); void refresh(); }}><RotateCcw size={15}/></button>
      </div>
    </header>
    {(catalogError || error) && <p role="alert" className="subagent-definition-message subagent-definition-error">
      {error || t('无法读取角色。', 'Could not load roles.')}</p>}
    {loading && !catalog && <p className="muted subagent-definition-message" role="status">{t('加载中…', 'Loading…')}</p>}
    {catalog && !catalog.available && <p className="muted subagent-definition-message">
      {t('当前运行时不支持自定义角色。内置模型设置仍可在「通用」中使用。',
        'This runtime does not support custom roles. Built-in model settings are still in General.')}</p>}
    {catalog?.available && !namesAvailable && <p className="muted subagent-definition-message" role="status">
      {t('当前运行时仅支持使用角色标识调用，中文名称映射不可用。', 'This runtime only supports role IDs; display-name mapping is unavailable.')}</p>}
    {catalog?.available && <div className="subagent-definition-workspace">
      <div className="subagent-definition-list" ref={list} aria-label={t('角色列表', 'Role list')}>
        <div className="subagent-definition-columns"><span>{t('角色', 'Role')}</span><span>{t('当前模型', 'Current model')}</span></div>
        {groups.map(group => {
          const items = roles.filter(role => role.source === group);
          if ((group === 'file' || group === 'plugin') && !items.length) return null;
          if (group !== 'builtin') items.sort((a, b) => a.id.localeCompare(b.id));
          return <section key={group} className="subagent-definition-group" aria-labelledby={`subagent-group-${group}`}>
            <h4 id={`subagent-group-${group}`}>{groupTitle[group]}</h4>
            {group === 'personal' && newDraft && <button type="button" className="subagent-definition-row"
              aria-controls="subagent-inspector" aria-current={selectedId === newId || undefined} onClick={() => select(newId)}>
              <Bot size={15} aria-hidden="true" style={{ color: colorValue(newDraft.policy?.color) }}/><strong>{t('新角色草稿', 'New role draft')}</strong>
              <span className="subagent-definition-row-model muted">{t('未保存', 'Unsaved')}</span><ChevronRight size={14}/>
            </button>}
            {!items.length && !(group === 'personal' && newDraft) && <p className="muted">{t('暂无角色', 'No roles')}</p>}
            {items.map(role => {
              const config = role.source === 'builtin' && isSubagentRole(role.id) ? builtin?.values[role.id] : undefined;
              const modelId = config ? subagentModelId(config) : role.model;
              const model = modelTitle(modelId);
              const Icon = role.source === 'file' ? FileText : role.source === 'plugin' ? Puzzle : Bot;
              return <button key={role.id} type="button" className="subagent-definition-row" data-role-id={role.id}
                aria-controls="subagent-inspector" aria-current={selectedId === role.id || undefined} onClick={() => select(role.id)}>
                {role.source === 'builtin' ? <span aria-hidden="true"><AgentRoleIcon agent={role.id} language={language}/></span> : <Icon size={15} aria-hidden="true" style={{ color: role.source === 'personal' ? colorValue((drafts[role.id]?.policy ?? role.policy)?.color) : undefined }}/>}
                <span title={role.id}><strong>{roleTitle(role)}</strong>
                  {role.source === 'personal' && !drafts[role.id] && role.policy && (!role.policy.enabled || role.policy.project) &&
                    <small title={role.policy.project}>{!role.policy.enabled ? t('已停用', 'Disabled') : t('仅项目', 'Project')}</small>}
                  {(role.source === 'builtin' || drafts[role.id]) &&
                    <small>{drafts[role.id] ? t('编辑中', 'Editing') : role.id}</small>}</span>
                <span title={model} className="subagent-definition-row-model">{modelId === null ? inherit : model}
                  {modelId === null && inheritedModel && <small>{inheritedModel.name}</small>}
                  {config && <small>{subagentEffortLabel(config.effort, language)}</small>}</span>
                <ChevronRight size={14} aria-hidden="true"/>
              </button>;
            })}
          </section>;
        })}
      </div>
      <div className="subagent-definition-inspector" id="subagent-inspector" tabIndex={-1} ref={inspector} aria-label={t('角色详情', 'Role details')}>
        <button type="button" className="subagent-definition-back" ref={backButton} onClick={returnToList}>
          <ArrowLeft size={15}/>{t('返回角色列表', 'Back to roles')}</button>
        {newDraft && <section hidden={selectedId !== newId}>
          <div className="subagent-definition-heading"><h3>{t('新建子代理', 'New subagent')}</h3></div>
          <PersonalEditor catalog={catalog} initial={newDraft} language={language} modelCatalog={modelCatalog} names={otherNames(newId)}
            onColor={color => previewColor(newId, color)} roleIds={roles.map(role => role.id)} namesAvailable={namesAvailable}
            onSave={draft => save(newId, draft)} onClose={() => {
            closeDraft(newId);
            setSelectedId('review');
            returnToList();
          }}/>
        </section>}
        {roles.map(role => {
          const editing = drafts[role.id];
          const modelRole = role.source === 'builtin' && isSubagentRole(role.id) ? role.id : undefined;
          const conflicts = role.source === 'personal' || role.source === 'plugin'
            ? conflictingSubagentNames(roleNames(role), otherNames(role.id)) : [];
          if (selectedId !== role.id && !editing && !modelRole) return null;
          return <section key={role.id} data-definition-id={role.id} hidden={selectedId !== role.id} aria-label={`${roleTitle(role)} ${t('详情', 'details')}`}>
            <div className="subagent-definition-heading">
              <div><h3>{roleTitle(role)}</h3>
                <p className="subagent-definition-identity">
                  <span>{sourceLabel(role.source)}</span><code>{role.id}</code>
                  <button type="button" className="icon-button" aria-label={t('复制调用名', 'Copy role ID')}
                    data-tooltip={t('复制调用名', 'Copy role ID')} onClick={() => {
                      void bridge.copyText(role.id).then(() => setStatus(t('调用名已复制', 'Role ID copied')),
                        () => setError(t('无法复制调用名。', 'Could not copy the role ID.')));
                    }}><Copy size={14}/></button>
                </p>
              </div>
              {role.source === 'personal' && !editing && <div className="subagent-definition-actions">
                {catalog.policyAvailable && <button type="button" className="icon-button" aria-label={t('导出角色', 'Export role')}
                  data-tooltip={t('导出 Markdown', 'Export Markdown')} onClick={() => {
                    const link = document.createElement('a');
                    link.href = URL.createObjectURL(new Blob([exportRole(role)], { type: 'text/markdown' }));
                    link.download = `${role.slug}.md`;
                    link.click();
                    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
                  }}><Download size={15}/></button>}
                <button type="button" className="icon-button"
                aria-label={t('删除角色', 'Delete role')} data-tooltip={t('删除角色', 'Delete role')}
                onClick={() => { setError(''); setPendingDelete(role); }}><Trash2 size={15}/></button></div>}
            </div>
            {editing ? <PersonalEditor catalog={catalog} initial={editing} language={language} modelCatalog={modelCatalog} names={otherNames(role.id)}
              roleIds={roles.map(item => item.id)} namesAvailable={namesAvailable}
              onColor={color => previewColor(role.id, color)} onSave={draft => save(role.id, draft)}
              onClose={() => { editFocus.current = role.id; closeDraft(role.id); }}/> : <>
              <p className="subagent-definition-duty">{role.description}</p>
              {conflicts.length > 0 && <p className="muted subagent-definition-name-conflict" role="status">
                {t('以下名称与其他角色重复，调用时需要选择具体角色：', 'These names also identify other roles; choose the intended role when delegating:')}
                {' '}<code>{conflicts.join('、')}</code>
              </p>}
              {modelRole && builtin?.available ? <RoleRow role={modelRole} language={language} catalog={modelCatalog} modelOnly={builtin.modelOnly} detail
                saved={builtin.values[modelRole]} onSave={async value => {
                  const values = await bridge.saveSubagentRole(modelRole, value);
                  setBuiltin(current => current && { ...current, values });
                }}/> : <SubagentModelSection title={t('模型设置', 'Model settings')}
                  footer={role.source === 'personal' && <button type="button" className="subagent-definition-edit" onClick={() => {
                    setStatus('');
                    setDrafts(current => ({ ...current, [role.id]: editable(role) }));
                  }}><Pencil size={14}/>{t('编辑角色', 'Edit role')}</button>}>
                <ModelValue label={t('模型', 'Model')} value={modelRole && (loading || builtinError)
                  ? loading ? t('加载中…', 'Loading…') : t('无法读取角色配置', 'Could not read role settings') : modelTitle(role.model)}/>
                <ModelValue label={t('思考强度', 'Thinking effort')} value={role.source === 'personal'
                  ? role.policy ? role.model ? subagentEffortLabel(role.policy.effort, language) : inherit : t('不单独设置', 'Not set separately') : inherit}/>
              </SubagentModelSection>}
              <RoleDefinition title={t('角色定义', 'Role definition')}>
                <dl className="subagent-definition-properties">
                  {role.source === 'plugin' && <>
                    <dt>{t('所属插件', 'Plugin')}</dt><dd><code>{role.pluginId}</code></dd>
                    {role.displayNameSource && <>
                      <dt>{t('显示名称来源', 'Display name source')}</dt><dd>{pluginNameSource(role.displayNameSource)}</dd>
                    </>}
                    {role.aliases !== undefined && <>
                      <dt>{t('可调用别名', 'Callable aliases')}</dt><dd>
                        {role.aliases.length ? <code>{role.aliases.join('、')}</code> : t('无', 'None')}
                        {role.aliasesSource && <> · {pluginNameSource(role.aliasesSource)}</>}
                      </dd>
                    </>}
                  </>}
                  <dt>{t('可用工具', 'Available tools')}</dt>
                  <dd>{role.source === 'personal' && role.profile !== 'selected' ? profileLabels(t)[role.profile] : role.tools
                    ? <code>{role.tools.join(', ') || t('无工具', 'No tools')}</code> : t('默认子代理工具', 'Default subagent tools')}</dd>
                  {role.source === 'personal' && role.policy && <>
                    <dt>{t('适用范围', 'Scope')}</dt><dd>{role.policy.project || t('全局', 'Global')}</dd>
                    <dt>AGENTS.md</dt><dd>{role.policy.inject ? t('载入', 'Load') : t('不载入', 'Skip')}</dd>
                  </>}
                  <dt>{t('系统提示词', 'System prompt')}</dt><dd className="subagent-definition-prompt">{role.prompt}</dd>
                </dl>
                <div className="subagent-definition-actions subagent-definition-role-actions">
                  <button type="button" disabled={Boolean(newDraft)} onClick={() => startNew(role)}>
                    <Copy size={14}/>{t('复制为个人角色', 'Duplicate as personal role')}</button>
                  {role.source === 'plugin' && <button type="button"
                    disabled={!catalog.pluginAuthorityAvailable || !currentSession || revoking}
                    onClick={() => currentSession && setPendingRevoke({ role, session: currentSession })}>
                    <ShieldOff size={14}/>{t('撤销本会话授权', 'Revoke for this conversation')}</button>}
                </div>
                {role.source === 'plugin' && (!catalog.pluginAuthorityAvailable || !currentSession) &&
                  <p className="muted">{!catalog.pluginAuthorityAvailable
                    ? t('当前运行时不支持撤销插件角色授权。', 'This runtime does not support revoking plugin role authorization.')
                    : t('没有可用的当前运行会话。', 'No current running conversation is available.')}</p>}
              </RoleDefinition>
            </>}
          </section>;
        })}
      </div>
    </div>}
    {pendingDelete && <RoleDialog cancel={() => { if (!deleting) setPendingDelete(undefined); }}
      title={t('删除个人角色？', 'Delete personal role?')}>
      <div className="skills-preview-dialog-content"><code>{pendingDelete.id}</code></div>
      <footer className="subagent-definition-actions">
        <button type="button" autoFocus disabled={deleting} onClick={() => setPendingDelete(undefined)}>{t('取消', 'Cancel')}</button>
        <button type="button" disabled={deleting} onClick={() => void remove()}>{t('确认删除', 'Confirm delete')}</button>
      </footer>
    </RoleDialog>}
    {pendingRevoke && <RoleDialog cancel={() => { if (!revoking) setPendingRevoke(undefined); }}
      title={t('撤销本会话授权？', 'Revoke for this conversation?')}>
      <div className="skills-preview-dialog-content">
        <p>{t('角色', 'Role')}: <strong>{roleTitle(pendingRevoke.role)}</strong> <code>{pendingRevoke.role.id}</code></p>
        <p>{t('当前会话', 'Current conversation')}: {pendingRevoke.session.name || pendingRevoke.session.sessionId}</p>
        <p>{t('只影响当前会话，将中止此角色在该会话中的相关运行。不会卸载插件或影响其他会话。',
          'This affects only the current conversation and stops this role’s related runs there. It does not uninstall the plugin or affect other conversations.')}</p>
      </div>
      <footer className="subagent-definition-actions">
        <button type="button" autoFocus disabled={revoking} onClick={() => setPendingRevoke(undefined)}>{t('取消', 'Cancel')}</button>
        <button type="button" disabled={revoking} onClick={() => void revoke()}>{t('确认撤销', 'Confirm revocation')}</button>
      </footer>
    </RoleDialog>}
  </section></RoleFavorites.Provider>;
}
