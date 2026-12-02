import { useCallback, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import type { DesktopBridge } from './contracts';
import { DisclosureSelect } from './DisclosureSelect';
import { hookCategories, hookPhases, type HookCategory, type HookPhase, type HookProjectPreview, type HookRule, type HookRuleView } from './hooks-contract';
import { HookProjectPicker, HookRunHistory, hookCategoryLabel, hookErrorLabel, hookEventLabel, hookMatchLabel, hookPhaseLabel, hookSourceLabel,
  useHookMutation, useHookSnapshot, type HookLanguage } from './HookControls';
import { canConfigureHookRuntime, RuntimeHooksSettings, type GlobalHookRuntimeBridge } from './RuntimeHooksSettings';

type Bridge = Pick<DesktopBridge, 'hookSettings' | 'hookSaveUser' | 'hookPreviewProject' | 'hookImportProject' | 'hookSetEnabled'>
  & Partial<GlobalHookRuntimeBridge>;

type Draft = {
  id: string;
  projectRef: string;
  revision?: string;
  on: HookRule['on'];
  action: Extract<HookRule, { on: 'tool.progress' }>['action']['id'] | '';
  category: HookCategory | '';
  phase: HookPhase | '';
};

function draftOf(row?: HookRuleView): Draft {
  const rule = row?.rule;
  return {
    id: rule?.id ?? '', projectRef: row?.projectRef ?? '', revision: row?.revision,
    on: rule?.on ?? 'task.completed', action: rule?.on === 'tool.progress' ? rule.action.id : '',
    category: rule?.on === 'tool.progress' ? rule.match.category ?? '' : '',
    phase: rule?.on === 'tool.progress' ? rule.match.phase ?? '' : '',
  };
}

function matchesId(value: string) {
  return /^[a-z][a-z0-9_\-]{0,63}$/u.test(value) && !['constructor', 'prototype'].includes(value);
}

export function HooksSettings({ bridge, language }: { bridge: Bridge; language: HookLanguage }) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const read = useCallback(() => bridge.hookSettings(), [bridge]);
  const { value, error, reload } = useHookSnapshot(read);
  const action = useHookMutation(language);
  const projectImport = useHookMutation(language);
  const [draft, setDraft] = useState<Draft>();
  const draftTrigger = useRef<HTMLButtonElement | null>(null);
  const [projectRef, setProjectRef] = useState('');
  const [preview, setPreview] = useState<HookProjectPreview>();
  const rules = (value?.rules ?? []).filter(row => row.source !== 'plugin');
  const projects = value?.projects ?? [];
  const projectName = (ref: string) => projects.find(project => project.ref === ref)?.label ?? t('项目已不可用', 'Project unavailable');
  const ruleAction = (rule: HookRule) => rule.action.id === 'local.notify' ? t('本地提醒', 'Local notification')
    : value?.actions.find(action => action.id === rule.action.id)?.label ?? rule.action.id;
  const previewProject = () => void projectImport.perform(async () => {
    setPreview(undefined);
    setPreview(await bridge.hookPreviewProject(projectRef));
  });
  const importProject = () => void projectImport.perform(async () => {
    if (!preview || preview.projectRef !== projectRef) return;
    await bridge.hookImportProject(projectRef, preview.revision);
    setPreview(undefined);
    reload();
  });
  const closeDraft = () => {
    setDraft(undefined);
    requestAnimationFrame(() => draftTrigger.current?.focus({ preventScroll: true }));
  };
  const save = () => void action.perform(async () => {
    if (!draft || !projects.some(project => project.trusted && project.ref === draft.projectRef) || !matchesId(draft.id)) return;
    let rule: HookRule;
    if (draft.on === 'task.completed') {
      rule = { id: draft.id, on: 'task.completed', match: {}, action: { id: 'local.notify', params: { preset: 'task-finished' } } };
    } else {
      if (!draft.action) return;
      rule = { id: draft.id, on: 'tool.progress', match: {
        ...(draft.category && { category: draft.category }), ...(draft.phase && { phase: draft.phase }),
      }, action: { id: draft.action, params: {} } };
    }
    await bridge.hookSaveUser({ projectRef: draft.projectRef, rule, revision: draft.revision });
    closeDraft();
    reload();
  });
  return <div className="hooks-panel">
    {canConfigureHookRuntime(bridge) && <RuntimeHooksSettings bridge={bridge} language={language}/>}
    <section>
      <div className="hooks-section-heading">
        <h3 data-settings-anchor="hook-rules">{t('Hook 规则', 'Hook rules')}</h3>
        <button type="button" data-testid="hooks-new-rule" disabled={action.pending || !projects.some(project => project.trusted) || Boolean(draft)}
          onClick={event => { draftTrigger.current = event.currentTarget; action.clearError(); setDraft(draftOf()); }}><Plus size={15}/>{t('新建规则', 'New rule')}</button>
      </div>
      <p>{t('规则仅在你启用的项目中运行。新建或修改规则后，请手动启用。',
        'Rules run in the project you enable them for. Enable new and changed rules before they can run.')}</p>
      {!value && <p role={error ? 'alert' : 'status'} className={error ? 'hooks-error' : undefined}>
        {error ? hookErrorLabel(error, language) : t('正在读取 Hooks…', 'Reading Hooks…')}
      </p>}
      {value && !projects.some(project => project.trusted) && <p>{t('请先打开并授权一个项目。', 'Open an authorized project to create or import rules.')}</p>}
      {action.error && <p className="hooks-error" role="alert">{action.error}</p>}
      {value && draft && <form className="hooks-form" onSubmit={event => { event.preventDefault(); save(); }}>
        <HookProjectPicker projects={projects} value={draft.projectRef} testId="hooks-rule-project" language={language} disabled={action.pending || Boolean(draft.revision)}
          onChange={projectRef => setDraft({ ...draft, projectRef })}/>
        <label>{t('规则 ID', 'Rule ID')}
          <input data-testid="hooks-rule-name" value={draft.id} maxLength={64} placeholder="task-reminder" required
            disabled={action.pending || Boolean(draft.revision)} aria-describedby="hooks-rule-id-format"
            onChange={event => setDraft({ ...draft, id: event.target.value })}/>
          <small id="hooks-rule-id-format">{t('以小写字母开头，可使用小写字母、数字、连字符和下划线。', 'Start with a lowercase letter. Use lowercase letters, digits, hyphens and underscores.')}</small>
        </label>
        <label>{t('事件', 'Event')}
          <DisclosureSelect data-testid="hooks-rule-event" value={draft.on} disabled={action.pending} onChange={event => setDraft({ ...draft, on: event.target.value as HookRule['on'] })}>
            <option value="task.completed">{hookEventLabel('task.completed', language)}</option>
            <option value="tool.progress">{hookEventLabel('tool.progress', language)}</option>
          </DisclosureSelect>
        </label>
        <label>{t('动作', 'Action')}
          {draft.on === 'task.completed' ? <DisclosureSelect data-testid="hooks-rule-action" value="local.notify" disabled>
            <option value="local.notify">{t('本地提醒', 'Local notification')}</option>
          </DisclosureSelect> : <DisclosureSelect data-testid="hooks-rule-action" value={draft.action} disabled={action.pending}
            onChange={event => setDraft({ ...draft, action: event.target.value as Draft['action'] })}>
            <option value="">{value.actions.length ? t('选择插件动作', 'Select a plugin action') : t('未安装可用的插件动作', 'No available plugin action installed')}</option>
            {draft.action && !value.actions.some(action => action.id === draft.action) && <option value={draft.action} disabled>{draft.action}</option>}
            {value.actions.map(action => <option key={action.id} value={action.id}>{action.label}</option>)}
          </DisclosureSelect>}
        </label>
        {draft.on === 'tool.progress' && <>
          <label>{t('工具类别', 'Tool category')}
            <DisclosureSelect value={draft.category} disabled={action.pending} onChange={event => setDraft({ ...draft, category: event.target.value as Draft['category'] })}>
              <option value="">{t('全部类别', 'All categories')}</option>
              {hookCategories.map(category => <option key={category} value={category}>{hookCategoryLabel(category, language)}</option>)}
            </DisclosureSelect>
          </label>
          <label>{t('事件阶段', 'Event phase')}
            <DisclosureSelect value={draft.phase} disabled={action.pending} onChange={event => setDraft({ ...draft, phase: event.target.value as Draft['phase'] })}>
              <option value="">{t('全部阶段', 'All phases')}</option>
              {hookPhases.map(phase => <option key={phase} value={phase}>{hookPhaseLabel(phase, language)}</option>)}
            </DisclosureSelect>
          </label>
        </>}
        <div className="hooks-actions">
          <button type="submit" className="primary" data-testid="hooks-save-rule" disabled={action.pending || !projects.some(project => project.trusted && project.ref === draft.projectRef)
            || !matchesId(draft.id) || draft.on === 'tool.progress' && !value.actions.some(action => action.id === draft.action)}>{t('保存规则', 'Save rule')}</button>
          <button type="button" disabled={action.pending} onClick={() => { action.clearError(); closeDraft(); }}>{t('取消', 'Cancel')}</button>
        </div>
      </form>}
      {value && <ul className="hooks-rows" aria-label={t('Hook 规则', 'Hook rules')}>
        {rules.map(row => <li className="hooks-rule-row" key={row.key} data-hook-rule={row.rule.id}>
          <div>
            <strong>{row.rule.id}</strong>
            <small>{[projectName(row.projectRef), hookSourceLabel(row.source, language), hookEventLabel(row.rule.on, language), ruleAction(row.rule), hookMatchLabel(row.rule, language)].filter(Boolean).join(' · ')}</small>
            <small>{row.enabled ? t('已启用', 'Enabled') : row.available ? t('未启用', 'Disabled') : t('不可用', 'Unavailable')}</small>
          </div>
          <div className="hooks-actions">
            {row.source === 'user' && <button type="button" disabled={action.pending || Boolean(draft)}
              onClick={event => { draftTrigger.current = event.currentTarget; action.clearError(); setDraft(draftOf(row)); }}>{t('编辑', 'Edit')}</button>}
            <button type="button" data-testid={row.enabled ? 'hooks-revoke' : 'hooks-grant'} disabled={action.pending || !row.enabled && !row.available}
              onClick={() => void action.perform(async () => {
                await bridge.hookSetEnabled({ key: row.key, revision: row.revision, approvalRevision: row.approvalRevision, enabled: !row.enabled });
                reload();
              })}>{row.enabled ? t('停用', 'Disable') : t('启用此项目的规则', 'Enable for this project')}</button>
          </div>
        </li>)}
      </ul>}
      {value && !rules.length && !draft && <p>{t('暂无用户规则。', 'No user rules yet.')}</p>}
    </section>
    <section>
      <h3 data-settings-anchor="hook-import">{t('导入项目 Hooks', 'Import project Hooks')}</h3>
      <p>{t('预览项目中的 .dfsc/hooks.json，再导入本机。新规则和已变更的规则需要逐条启用。',
        'Preview .dfsc/hooks.json in the project, then import it locally. Enable new and changed rules individually.')}</p>
      <HookProjectPicker projects={projects} value={projectRef} testId="hooks-import-project" language={language} disabled={projectImport.pending}
        onChange={value => { projectImport.clearError(); setProjectRef(value); setPreview(undefined); }}/>
      <div className="hooks-actions"><button type="button" data-testid="hooks-import-preview" disabled={projectImport.pending || !projects.some(project => project.trusted && project.ref === projectRef)}
        onClick={previewProject}>{t('预览项目规则', 'Preview project rules')}</button></div>
      {projectImport.error && <p className="hooks-error" role="alert">{projectImport.error}</p>}
      {preview && <div className="hooks-preview" data-testid="hooks-import-review">
        <h3>{projectName(preview.projectRef)}</h3>
        <ul className="hooks-rows">{preview.rules.map(rule => <li className="hooks-rule-row" key={rule.id}>
          <div><strong>{rule.id}</strong><small>{[hookEventLabel(rule.on, language), ruleAction(rule), hookMatchLabel(rule, language)].filter(Boolean).join(' · ')}</small></div>
        </li>)}</ul>
        {!preview.rules.length && <p>{t('项目未声明规则。', 'The project declares no rules.')}</p>}
        {rules.some(row => row.source === 'project' && row.projectRef === preview.projectRef) && <p>{t('再次导入会更新此项目已导入的规则。',
          'Import updates the previously imported rules for this project.')}</p>}
        <div className="hooks-actions">
          <button type="button" className="primary" data-testid="hooks-import-approve" disabled={projectImport.pending} onClick={importProject}
          >{t('导入规则', 'Import rules')}</button>
          <button type="button" disabled={projectImport.pending} onClick={() => { projectImport.clearError(); setPreview(undefined); }}>{t('取消', 'Cancel')}</button>
        </div>
      </div>}
    </section>
    <HookRunHistory rows={value?.history ?? []} projects={projects} language={language} testId="hooks-runs"/>
  </div>;
}
