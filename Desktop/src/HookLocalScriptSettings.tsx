import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { FileCode, FileSearch, Plus, ShieldAlert, X } from 'lucide-react';
import { DisclosureSelect } from './DisclosureSelect';
import { HookProjectPicker, hookCategoryLabel, hookPhaseLabel, useHookMutation, type HookLanguage } from './HookControls';
import { hookCategories, hookPhases } from './hooks-contract';
import type {
  HookActionKind, HookLocalProposal, HookRuntimeAction, HookRuntimeBridge, HookRuntimeGrantView, HookRuntimeScope, HookRuntimeSettings,
} from './hook-runtime-contract';
import {
  HookProtectionOption, HookRuntimeBindings, HookRuntimeScopeSummary, HookTextList, hasActionFields, hasRuntimeBindings,
  isIntervention, matchesHookId, matchesTool, runtimeActionLabel, runtimeActions, runtimeEventLabel, runtimeEvents,
  runtimeFieldLabel, runtimeFields, runtimeOriginLabel, runtimeOrigins, type HookTextRow,
} from './RuntimeHookControls';

type LocalBridge = Pick<HookRuntimeBridge, 'hookLocalChoose' | 'hookLocalAuthorize'>;
type DraftAction = { key: number; id: string; kind: HookActionKind; fields: HookTextRow[] };

const initialScope: HookRuntimeScope = { id: '', on: 'run.settled', origins: ['local'], match: {}, fields: [], amend: [], actions: [] };
const localActions = runtimeActions.filter(kind => kind !== 'panel.publish');

function toggle<T>(items: T[], value: T, checked: boolean) {
  return checked ? [...items, value] : items.filter(item => item !== value);
}

function parseActions(items: DraftAction[]): HookRuntimeAction[] | undefined {
  if (new Set(items.map(item => item.id)).size !== items.length) return;
  const parsed: HookRuntimeAction[] = [];
  for (const item of items) {
    const fields = item.fields.map(field => field.value.trim());
    if (!matchesHookId(item.id) || !fields.every(matchesHookId) || new Set(fields).size !== fields.length) return;
    parsed.push({ id: item.id, kind: item.kind, fields });
  }
  return parsed;
}

export function HookScriptDetails({ script, language }: {
  script: NonNullable<HookRuntimeGrantView['script']>; language: HookLanguage;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  return <dl className="hooks-scope">
    <div><dt>{t('脚本路径', 'Script path')}</dt><dd><code>{script.path}</code></dd></div>
    <div><dt>{t('解释器', 'Interpreter')}</dt><dd><code>{script.interpreter}</code></dd></div>
    <div><dt>SHA-256</dt><dd><code>{script.sha256}</code></dd></div>
    <div><dt>{t('固定参数', 'Fixed arguments')}</dt>
      <dd><code className="hooks-exact">{JSON.stringify(script.args)}</code></dd></div>
  </dl>;
}

function LocalScriptForm({ bridge, value, language, onClose, onSave }: {
  bridge: LocalBridge; value: HookRuntimeSettings; language: HookLanguage;
  onClose(): void; onSave(settings: HookRuntimeSettings): void;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const selection = useHookMutation(language);
  const review = useHookMutation(language);
  const [projectRef, setProjectRef] = useState('');
  const [scope, setScope] = useState(initialScope);
  const [args, setArgs] = useState<HookTextRow[]>([]);
  const [actions, setActions] = useState<DraftAction[]>([]);
  const [proposal, setProposal] = useState<HookLocalProposal>();
  const [bindings, setBindings] = useState<Record<string, string>>({});
  const [requireProtection, setRequireProtection] = useState(false);
  const sequence = useRef(0);
  const formHeading = useId();
  const form = useRef<HTMLFormElement>(null);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const focusReview = useCallback((element: HTMLHeadingElement | null) => element?.focus(), []);
  useLayoutEffect(() => { form.current?.querySelector('select')?.focus(); }, []);
  const trusted = value.projects.some(project => project.ref === projectRef && project.trusted);
  const parsed = isIntervention(scope.on) ? [] : parseActions(actions);
  const validScope = trusted && matchesHookId(scope.id) && Boolean(scope.origins.length) && Boolean(parsed);
  const canAmend = scope.on === 'tool.beforeExecute' && (scope.match.category === 'write' || scope.match.category === 'edit')
    && scope.fields.includes('tool.projectPath');
  const select = () => void selection.perform(async () => {
    if (!validScope || !parsed) return;
    const next = await bridge.hookLocalChoose({ scope: { ...scope, actions: parsed }, args: args.map(arg => arg.value) });
    if (next) {
      setBindings({});
      setRequireProtection(false);
      setProposal(next);
    } else requestAnimationFrame(() => chooseButton.current?.focus({ preventScroll: true }));
  });
  const back = () => {
    review.clearError();
    setProposal(undefined);
    requestAnimationFrame(() => chooseButton.current?.focus({ preventScroll: true }));
  };
  const authorize = () => void review.perform(async () => {
    if (!proposal || !trusted || !hasRuntimeBindings(proposal.scope.actions, projectRef, value.resources, bindings)) return;
    onSave(await bridge.hookLocalAuthorize({ ticket: proposal.ticket, projectRef, bindings, protection: requireProtection }));
  });
  if (proposal) return <div className="hooks-runtime-review" data-testid="hooks-local-review">
    <h4 ref={focusReview} tabIndex={-1}>{t('审核本地脚本', 'Review local script')}</h4>
    <p className="hooks-runtime-warning"><ShieldAlert size={16} aria-hidden="true"/><span>{t(
      '此脚本以你的本机权限运行，不在沙箱内。它可以访问你有权访问的文件和网络。',
      'This script runs with your local permissions outside a sandbox. It can access files and networks available to you.')}</span></p>
    <p>{value.projects.find(project => project.ref === projectRef)?.label ?? t('项目已不可用', 'Project unavailable')}</p>
    <HookScriptDetails script={proposal.script} language={language}/>
    <HookRuntimeScopeSummary scope={proposal.scope} language={language}/>
    <HookRuntimeBindings actions={proposal.scope.actions} resources={value.resources} projectRef={projectRef} bindings={bindings}
      onChange={setBindings} language={language} disabled={review.pending}/>
    {isIntervention(proposal.scope.on) && <HookProtectionOption checked={requireProtection} onChange={setRequireProtection} disabled={review.pending} language={language}/>}
    {review.error && <p className="hooks-error" role="alert">{review.error}</p>}
    <div className="hooks-actions">
      <button type="button" className="primary" data-testid="hooks-local-authorize"
        disabled={review.pending || !value.supported || !trusted || !hasRuntimeBindings(proposal.scope.actions, projectRef, value.resources, bindings)}
        onClick={authorize}>{t('授权此脚本', 'Authorize this script')}</button>
      <button type="button" disabled={review.pending} onClick={back}>{t('返回编辑', 'Back to editing')}</button>
      <button type="button" disabled={review.pending} onClick={onClose}>{t('取消', 'Cancel')}</button>
    </div>
  </div>;
  return <form ref={form} className="hooks-runtime-form" aria-labelledby={formHeading} onSubmit={event => { event.preventDefault(); select(); }}>
    <h4 id={formHeading}>{t('配置本地脚本', 'Configure local script')}</h4>
    <div className="hooks-runtime-grid">
      <HookProjectPicker projects={value.projects} value={projectRef} onChange={setProjectRef} language={language}
        testId="hooks-local-project" disabled={selection.pending}/>
      <label>{t('处理器 ID', 'Handler ID')}
        <input value={scope.id} maxLength={64} placeholder="local-check" pattern={'[a-z][a-z0-9_\\-]{0,63}'} required disabled={selection.pending}
          aria-invalid={Boolean(scope.id && !matchesHookId(scope.id))}
          data-testid="hooks-local-id" onChange={event => setScope({ ...scope, id: event.target.value })}/>
        {scope.id && !matchesHookId(scope.id) && <small>{t('使用有效的小写 ID。', 'Use a valid lowercase ID.')}</small>}
      </label>
      <label>{t('事件', 'Event')}
        <DisclosureSelect value={scope.on} data-testid="hooks-local-event" disabled={selection.pending} onChange={event => {
          const on = event.target.value as HookRuntimeScope['on'];
          setScope({ ...scope, on, match: {}, fields: matchesTool(on) ? scope.fields : [], amend: [] });
        }}>
          {runtimeEvents.map(key => <option key={key} value={key}>{runtimeEventLabel(key, language)}</option>)}
        </DisclosureSelect>
      </label>
      {matchesTool(scope.on) && <label>{t('工具类别', 'Tool category')}
        <DisclosureSelect value={scope.match.category ?? ''} data-testid="hooks-local-category" disabled={selection.pending} onChange={event => {
          const category = event.target.value as NonNullable<HookRuntimeScope['match']['category']> | '';
          setScope({ ...scope, match: { ...scope.match, category: category || undefined }, amend: [] });
        }}>
          <option value="">{t('全部类别', 'All categories')}</option>
          {hookCategories.map(category => <option key={category} value={category}>{hookCategoryLabel(category, language)}</option>)}
        </DisclosureSelect>
      </label>}
      {scope.on === 'tool.progress' && <label>{t('事件阶段', 'Event phase')}
        <DisclosureSelect value={scope.match.phase ?? ''} disabled={selection.pending} onChange={event => {
          const phase = event.target.value as NonNullable<HookRuntimeScope['match']['phase']> | '';
          setScope({ ...scope, match: { ...scope.match, phase: phase || undefined } });
        }}>
          <option value="">{t('全部阶段', 'All phases')}</option>
          {hookPhases.map(phase => <option key={phase} value={phase}>{hookPhaseLabel(phase, language)}</option>)}
        </DisclosureSelect>
      </label>}
    </div>
    <fieldset className="hooks-runtime-fieldset" disabled={selection.pending}>
      <legend>{t('来源', 'Origins')}</legend>
      <div className="hooks-runtime-options">
        {runtimeOrigins.map(origin => <label className="hooks-runtime-check" key={origin}>
          <input type="checkbox" checked={scope.origins.includes(origin)} data-hook-origin={origin}
            onChange={event => setScope({ ...scope, origins: toggle(scope.origins, origin, event.target.checked) })}/>
          <span>{runtimeOriginLabel(origin, language)}</span>
        </label>)}
      </div>
    </fieldset>
    {matchesTool(scope.on) && <fieldset className="hooks-runtime-fieldset" disabled={selection.pending}>
      <legend>{t('额外字段', 'Additional fields')}</legend>
      <div className="hooks-runtime-options">
        {runtimeFields.map(field => <label className="hooks-runtime-check" key={field}>
          <input type="checkbox" checked={scope.fields.includes(field)} data-hook-field={field} onChange={event => setScope({
            ...scope, fields: toggle(scope.fields, field, event.target.checked),
            amend: field === 'tool.projectPath' && !event.target.checked ? [] : scope.amend,
          })}/>
          <span>{runtimeFieldLabel(field, language)}</span>
        </label>)}
      </div>
      {canAmend && <label className="hooks-runtime-check">
        <input type="checkbox" checked={Boolean(scope.amend.length)} data-testid="hooks-local-amend"
          onChange={event => setScope({ ...scope, amend: event.target.checked ? ['tool.projectPath'] : [] })}/>
        <span>{t('允许修改项目内目标路径', 'Allow amendment of the project-relative target path')}</span>
      </label>}
    </fieldset>}
    {!isIntervention(scope.on) && <fieldset className="hooks-runtime-fieldset" disabled={selection.pending}>
      <legend>{t('动作', 'Actions')}</legend>
      {actions.map((item, index) => {
        const update = (next: DraftAction) => setActions(actions.map(action => action.key === next.key ? next : action));
        return <div key={item.key} className="hooks-runtime-action">
          <div className="hooks-runtime-grid">
            <label>{t(`动作 ${index + 1} ID`, `Action ${index + 1} ID`)}
              <input value={item.id} required maxLength={64} onChange={event => update({ ...item, id: event.target.value })}/>
            </label>
            <label>{t('动作类型', 'Action type')}
              <DisclosureSelect value={item.kind} onChange={event => {
                const kind = event.target.value as HookActionKind;
                update({ ...item, kind, fields: hasActionFields(kind) ? item.fields : [] });
              }}>
                {localActions.map(kind => <option key={kind} value={kind}>{runtimeActionLabel(kind, language)}</option>)}
              </DisclosureSelect>
            </label>
          </div>
          {hasActionFields(item.kind) && <HookTextList title={t('动作字段', 'Action fields')} label={t('字段', 'Field')}
            addLabel={t('添加字段', 'Add field')} removeLabel={t('移除字段', 'Remove field')} values={item.fields}
            onChange={fields => update({ ...item, fields })} max={12} maxLength={64}/>}
          <div className="hooks-actions">
            <button type="button" onClick={() => setActions(actions.filter(action => action.key !== item.key))}>
              <X size={15}/>{t('移除动作', 'Remove action')}</button>
          </div>
        </div>;
      })}
      <div className="hooks-actions"><button type="button" disabled={actions.length >= 8} onClick={() => {
        const key = ++sequence.current;
        setActions([...actions, { key, id: '', kind: 'local.notify', fields: [] }]);
      }}><Plus size={15}/>{t('添加动作', 'Add action')}</button></div>
      {!parsed && <small>{t('动作 ID 必须不同，且每个动作的字段名必须是不重复的小写 ID。',
        'Use distinct action IDs and unique lowercase IDs for each action’s fields.')}</small>}
    </fieldset>}
    <HookTextList title={t('固定参数', 'Fixed arguments')} label={t('参数', 'Argument')}
      addLabel={t('添加参数', 'Add argument')} removeLabel={t('移除参数', 'Remove argument')} values={args}
      onChange={setArgs} max={16} maxLength={256} disabled={selection.pending}/>
    {selection.error && <p className="hooks-error" role="alert">{selection.error}</p>}
    <div className="hooks-actions">
      <button ref={chooseButton} type="submit" className="primary" data-testid="hooks-local-choose"
        disabled={selection.pending || !value.supported || !validScope}><FileSearch size={15}/>{t('选择 .cjs 脚本', 'Choose .cjs script')}</button>
      <button type="button" disabled={selection.pending} onClick={onClose}>{t('取消', 'Cancel')}</button>
    </div>
  </form>;
}

export function HookLocalScriptSettings({ bridge, value, language, onSave }: {
  bridge: LocalBridge; value: HookRuntimeSettings; language: HookLanguage; onSave(settings: HookRuntimeSettings): void;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setEditing(false);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  };
  return <section>
    <div className="hooks-section-heading">
      <h3 data-settings-anchor="hook-local-scripts">{t('可信本地脚本', 'Trusted local scripts')}</h3>
      <button ref={trigger} type="button" data-testid="hooks-local-new"
        disabled={editing || !value.supported || !value.projects.some(project => project.trusted)} onClick={() => setEditing(true)}>
        <FileCode size={15}/>{t('添加本地脚本', 'Add local script')}</button>
    </div>
    {editing && <LocalScriptForm bridge={bridge} value={value} language={language} onClose={close} onSave={settings => { close(); onSave(settings); }}/>}
  </section>;
}
