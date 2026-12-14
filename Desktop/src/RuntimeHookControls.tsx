import { useRef } from 'react';
import { Plus, X } from 'lucide-react';
import { DisclosureSelect } from './DisclosureSelect';
import { HookTime, hookCategoryLabel, hookPhaseLabel, type HookLanguage } from './HookControls';
import type { HookProject } from './hooks-contract';
import type {
  HookActionKind, HookDeliveryStatus, HookField, HookOrigin, HookRuntimeAction, HookRuntimeEventType,
  HookRuntimeRecord, HookRuntimeResourceView, HookRuntimeScope,
} from './hook-runtime-contract';

type Text = readonly [string, string];
const events: Record<HookRuntimeEventType, Text> = {
  'prompt.beforeSubmit': ['提交提示词前', 'Before prompt submission'],
  'tool.beforeExecute': ['执行工具前', 'Before tool execution'],
  'session.opened': ['打开会话', 'Session opened'],
  'session.closed': ['关闭会话', 'Session closed'],
  'run.started': ['运行开始', 'Run started'],
  'run.settled': ['运行结束', 'Run settled'],
  'turn.started': ['回合开始', 'Turn started'],
  'turn.finished': ['回合结束', 'Turn finished'],
  'context.compacted': ['上下文压缩完成', 'Context compacted'],
  'context.compactionFailed': ['上下文压缩失败', 'Context compaction failed'],
  'approval.requested': ['请求审批', 'Approval requested'],
  'approval.resolved': ['审批结束', 'Approval resolved'],
  'tool.progress': ['工具进度', 'Tool progress'],
  'tool.finished': ['工具结束', 'Tool finished'],
  'subagent.started': ['子代理开始', 'Subagent started'],
  'subagent.settled': ['子代理结束', 'Subagent settled'],
  'goal.settled': ['Goal 结束', 'Goal settled'],
  'cron.fired': ['定时任务触发', 'Scheduled job fired'],
  'cron.settled': ['定时任务结束', 'Scheduled job settled'],
  'workflow.nodeSettled': ['工作流节点结束', 'Workflow node settled'],
  'workflow.settled': ['工作流结束', 'Workflow settled'],
};
const origins: Record<HookOrigin, Text> = {
  local: ['本地会话', 'Local conversation'],
  queue: ['消息队列', 'Message queue'],
  remote: ['远程会话', 'Remote conversation'],
  goal: ['Goal', 'Goal'],
  cron: ['定时任务', 'Scheduled job'],
  workflow: ['工作流', 'Workflow'],
  subagent: ['子代理', 'Subagent'],
  external: ['外部会话', 'External conversation'],
};
const fields: Record<HookField, Text> = {
  'tool.name': ['工具名称', 'Tool name'],
  'tool.projectPath': ['项目内目标路径', 'Project-relative target path'],
};
const actions: Record<HookActionKind, Text> = {
  'local.notify': ['本地提醒', 'Local notification'],
  'panel.publish': ['更新插件面板', 'Publish to plugin panel'],
  'artifact.emit': ['生成结构化报告', 'Emit structured report'],
  'command.runRecipe': ['运行固定命令配方', 'Run fixed command recipe'],
  'http.postProfile': ['发送到指定地址', 'Post to approved endpoint'],
};
const statuses: Record<HookDeliveryStatus, Text> = {
  ran: ['处理器已运行', 'Handler ran'],
  blocked: ['已阻断', 'Blocked'],
  confirmation: ['需要确认', 'Confirmation required'],
  amended: ['已修改参数', 'Arguments amended'],
  failed: ['执行失败', 'Failed'],
  unsupported: ['此入口不受支持', 'Unsupported entry point'],
  expired: ['已过期', 'Expired'],
  cancelled: ['已取消', 'Cancelled'],
  unavailable: ['处理器不可用', 'Handler unavailable'],
  requested: ['已请求系统通知', 'System notification requested'],
  suppressed: ['已跳过通知', 'Notification suppressed'],
  published: ['已发布到面板', 'Published to panel'],
  emitted: ['已生成报告', 'Report emitted'],
  deduplicated: ['已跳过重复动作', 'Duplicate skipped'],
};

const keys = <K extends string>(labels: Record<K, Text>) => Object.keys(labels) as K[];
export const runtimeEvents = keys(events);
export const runtimeOrigins = keys(origins);
export const runtimeFields = keys(fields);
export const runtimeActions = keys(actions);
export const runtimeEventLabel = (key: HookRuntimeEventType, language: HookLanguage) => localize(events, key, language);
export const runtimeOriginLabel = (key: HookOrigin, language: HookLanguage) => localize(origins, key, language);
export const runtimeFieldLabel = (key: HookField, language: HookLanguage) => localize(fields, key, language);
export const runtimeActionLabel = (key: HookActionKind, language: HookLanguage) => localize(actions, key, language);

function localize<K extends string>(labels: Record<K, Text>, key: K, language: HookLanguage) {
  return labels[key]?.[language === 'zh' ? 0 : 1] ?? key;
}

export function matchesHookId(value: string) {
  return /^[a-z][a-z0-9_-]{0,63}$/u.test(value) && value !== 'constructor' && value !== 'prototype';
}

export const isIntervention = (event: HookRuntimeEventType) => event === 'prompt.beforeSubmit' || event === 'tool.beforeExecute';
export const matchesTool = (event: HookRuntimeEventType) => event === 'tool.beforeExecute' || event === 'tool.progress' || event === 'tool.finished';
export const needsResource = (kind: HookActionKind): kind is HookRuntimeResourceView['kind'] =>
  kind === 'command.runRecipe' || kind === 'http.postProfile';
export const hasActionFields = (kind: HookActionKind) => kind !== 'local.notify' && kind !== 'command.runRecipe';

function boundResource(action: HookRuntimeAction, projectRef: string, resources: HookRuntimeResourceView[],
  bindings: Record<string, string>) {
  return resources.find(resource => resource.id === bindings[action.id] && resource.kind === action.kind && resource.projectRef === projectRef
    && (resource.kind !== 'http.postProfile' || !resource.fields || action.fields.every(field => resource.fields?.includes(field))));
}

export function hasRuntimeBindings(actions: HookRuntimeAction[], projectRef: string, resources: HookRuntimeResourceView[],
  bindings: Record<string, string>) {
  return actions.every(action => !needsResource(action.kind) || Boolean(boundResource(action, projectRef, resources, bindings)));
}

export function HookRuntimeScopeSummary({ scope, language }: { scope: HookRuntimeScope; language: HookLanguage }) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const origins = scope.origins.map(origin => runtimeOriginLabel(origin, language));
  const matches = [scope.match.category && hookCategoryLabel(scope.match.category, language), scope.match.phase && hookPhaseLabel(scope.match.phase, language)].filter(Boolean);
  return <dl className="hooks-scope">
    <div><dt>{t('事件', 'Event')}</dt><dd>{runtimeEventLabel(scope.on, language)} <code>{scope.on}</code></dd></div>
    <div><dt>{t('来源', 'Origins')}</dt><dd>{origins.join(t('、', ', '))}</dd></div>
    {!!matches.length && <div><dt>{t('过滤条件', 'Filters')}</dt><dd>{matches.join(' · ')}</dd></div>}
    <div><dt>{t('额外字段', 'Additional fields')}</dt>
      <dd>{scope.fields.length ? scope.fields.map(field => runtimeFieldLabel(field, language)).join(t('、', ', ')) : t('无', 'None')}</dd></div>
    {isIntervention(scope.on)
      ? <div><dt>{t('执行前决定', 'Before execution')}</dt><dd>{scope.amend.length
        ? t('可阻止、要求确认或修改项目内目标路径', 'Can block, require confirmation or amend the project-relative target path')
        : t('可阻止或要求确认', 'Can block or require confirmation')}</dd></div>
      : <div><dt>{t('动作', 'Actions')}</dt><dd>{scope.actions.length
        ? scope.actions.map(action => <span key={action.id}>{runtimeActionLabel(action.kind, language)} <code>{action.id}</code>
          {!!action.fields.length && <> · <code>{action.fields.join(', ')}</code></>}</span>)
        : t('无', 'None')}</dd></div>}
  </dl>;
}

export function HookRuntimeBindings({ actions, bindings, resources, projectRef, onChange, disabled, language }: {
  actions: HookRuntimeAction[]; bindings: Record<string, string>; resources: HookRuntimeResourceView[]; projectRef: string;
  onChange(bindings: Record<string, string>): void; disabled?: boolean; language: HookLanguage;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const needs = actions.filter(action => needsResource(action.kind));
  if (!needs.length) return null;
  return <fieldset className="hooks-runtime-fieldset">
    <legend>{t('动作绑定', 'Action bindings')}</legend>
    {needs.map(action => {
      const options = resources.filter(resource => resource.projectRef === projectRef && resource.kind === action.kind
        && (resource.kind !== 'http.postProfile' || !resource.fields || action.fields.every(field => resource.fields?.includes(field))));
      const selected = options.find(resource => resource.id === bindings[action.id]);
      return <label key={action.id}>
        <span>{runtimeActionLabel(action.kind, language)} <code>{action.id}</code></span>
        <DisclosureSelect value={selected?.id ?? ''} data-hook-binding={action.id} disabled={disabled || !options.length}
          onChange={event => onChange({ ...bindings, [action.id]: event.target.value })}>
          <option value="">{options.length ? t('选择此项目的资源', 'Select a project resource') : t('没有匹配的资源', 'No matching resource')}</option>
          {options.map(resource => <option key={resource.id} value={resource.id}>{resource.name}</option>)}
        </DisclosureSelect>
        {selected ? <small className="hooks-exact">{selected.detail}{selected.args && <> <code>{JSON.stringify(selected.args)}</code></>}</small>
          : !options.length && <small>{t('在「设置 → Hooks」中为此项目添加匹配的资源。', 'Add a matching resource for this project in Settings → Hooks.')}</small>}
      </label>;
    })}
  </fieldset>;
}

export function HookProtectionOption({ checked, onChange, disabled, language }: {
  checked: boolean; onChange(checked: boolean): void; disabled?: boolean; language: HookLanguage;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  return <label className="hooks-runtime-check">
    <input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} data-testid="hooks-runtime-protection"/>
    <span><strong>{t('设为强制保护', 'Require this protection')}</strong>
      <small>{t('处理器不可用、更新或超时时，仍阻止匹配的操作。', 'Block matching operations if this handler becomes unavailable, changes or times out.')}</small>
    </span>
  </label>;
}

export function HookRuntimeHistory({ rows, projects, language, testId, title }: {
  rows: HookRuntimeRecord[]; projects: HookProject[]; language: HookLanguage; testId: string; title?: string;
}) {
  const zh = language === 'zh';
  const heading = title ?? (zh ? '处理器活动' : 'Handler activity');
  const labels = new Map(projects.map(project => [project.ref, project.label]));
  return <section>
    <h3 data-settings-anchor={testId}>{heading}</h3>
    <ol className="hooks-rows" aria-label={heading} data-testid={testId}>
      {[...rows].sort((a, b) => b.at - a.at).map((row, index) => <li key={`${row.eventId}/${row.revision}/${row.actionId}/${index}`}
        data-hook-status={row.status}>
        <div className="hooks-rule-row">
          <div>
            <strong>{localize(statuses, row.status, language)}</strong>
            <small>{[labels.get(row.projectRef), runtimeEventLabel(row.type, language), row.origin && runtimeOriginLabel(row.origin, language),
              row.handlerId, row.actionId, `${row.durationMs} ms`].filter(Boolean).join(' · ')}</small>
          </div>
          <HookTime at={row.at} language={language}/>
        </div>
      </li>)}
    </ol>
    {!rows.length && <p>{zh ? '暂无处理器活动。' : 'No handler activity yet.'}</p>}
  </section>;
}

export type HookTextRow = { key: number; value: string };

export function HookTextList({ title, label, addLabel, removeLabel, values, onChange, max, maxLength, disabled }: {
  title: string; label: string; addLabel: string; removeLabel: string; values: HookTextRow[];
  onChange(values: HookTextRow[]): void; max: number; maxLength: number; disabled?: boolean;
}) {
  const sequence = useRef(0);
  const addTrigger = useRef<HTMLButtonElement>(null);
  const newField = useRef<number | null>(null);
  return <fieldset className="hooks-runtime-fieldset">
    <legend>{title}</legend>
    {values.map((item, index) => <div className="hooks-runtime-entry" key={item.key}>
      <input value={item.value} type="text" aria-label={`${label} ${index + 1}`} maxLength={maxLength} disabled={disabled}
        ref={element => {
          if (element && newField.current === item.key) { newField.current = null; element.focus(); }
        }}
        onChange={event => onChange(values.map(row => row.key === item.key ? { ...row, value: event.target.value } : row))}/>
      <button type="button" className="icon-button" aria-label={`${removeLabel} ${index + 1}`} data-tooltip={removeLabel} disabled={disabled}
        onClick={() => { onChange(values.filter(row => row.key !== item.key)); requestAnimationFrame(() => addTrigger.current?.focus()); }}>
        <X size={15}/>
      </button>
    </div>)}
    <div className="hooks-actions">
      <button ref={addTrigger} type="button" disabled={disabled || values.length >= max} onClick={() => {
        const key = Math.max(sequence.current, ...values.map(row => row.key)) + 1;
        sequence.current = key;
        newField.current = key;
        onChange([...values, { key, value: '' }]);
      }}><Plus size={15}/>{addLabel}</button>
    </div>
  </fieldset>;
}
