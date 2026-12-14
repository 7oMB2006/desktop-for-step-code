import { useEffect, useRef, useState } from 'react';
import type { HookCategory, HookOutcome, HookPhase, HookProject, HookReceipt, HookRule, HookSource } from './hooks-contract';
import { DisclosureSelect } from './DisclosureSelect';
import './hooks-ui.css';

export type HookLanguage = 'zh' | 'en';
type Text = readonly [string, string];

function localize<T extends string>(labels: Record<T, Text>, id: T, language: HookLanguage) {
  return labels[id][language === 'zh' ? 0 : 1];
}

const eventLabels: Record<HookRule['on'], Text> = {
  'task.completed': ['达到桌面通知条件', 'Desktop notification conditions met'],
  'tool.progress': ['工具进度', 'Tool progress'],
};
const categoryLabels: Record<HookCategory, Text> = {
  read: ['读取', 'Read'], write: ['写入', 'Write'], edit: ['编辑', 'Edit'],
  command: ['命令', 'Command'], search: ['搜索', 'Search'], other: ['其他工具', 'Other tool'],
};
const phaseLabels: Record<HookPhase, Text> = {
  announced: ['已发起', 'Announced'], updated: ['有更新', 'Updated'], ended: ['已结束', 'Ended'],
};
const outcomeLabels: Record<HookOutcome, Text> = {
  not_executed: ['未执行', 'Did not run'], reported_error: ['报告错误', 'Reported an error'],
  returned: ['已返回', 'Returned'], unknown: ['结果未知', 'Outcome unknown'],
};
const sourceLabels: Record<HookSource, Text> = {
  user: ['用户规则', 'User rule'], project: ['项目导入', 'Imported from project'], plugin: ['插件声明', 'Plugin declaration'],
};
const receiptLabels: Record<HookReceipt['status'], Text> = {
  requested: ['已请求系统通知', 'System notification requested'],
  updated: ['已更新插件看板', 'Plugin view updated'],
  suppressed: ['已跳过通知', 'Notification suppressed'],
  unsupported: ['当前平台不支持通知', 'Notifications unavailable on this platform'],
  failed: ['执行失败', 'Action failed'],
  deduplicated: ['已去重', 'Duplicate skipped'],
  expired: ['事件已过期', 'Event expired'],
};
const runtimeErrorLabels: Record<string, Text> = {
  'runner:invalid-module': ['此插件的 WASM 模块不符合 Hooks 运行协议。请联系作者。', 'The plugin WASM module does not match the Hooks runtime protocol. Contact its author.'],
  'runner:invalid-script': ['无法读取此脚本。请选择不超过 128 KiB、且不是链接的本机 UTF-8 .cjs 文件。',
    'Could not read this script. Select a local UTF-8 .cjs file (up to 128 KiB, not a link).'],
  'runner:stale-script': ['脚本或解释器已变更。请重新选择并审核脚本。', 'The script or interpreter has changed. Select and review the script again.'],
  'runner:unavailable': ['无法启动 Hook 运行器。请检查客户端安装。', 'The Hook runner could not start. Check the client installation.'],
  'runner:busy': ['Hook 运行器正忙。请稍等后重试。', 'The Hook runner is busy. Wait a moment and try again.'],
  'runner:timed-out': ['Hook 校验超时。请稍后重新审核。', 'Hook validation timed out. Try reviewing it again.'],
  'invalid-arguments': ['固定参数无效，或命令行超出长度限制。请检查并缩短参数。',
    'The fixed arguments are invalid, or the command line is too long. Review and shorten the arguments.'],
  'invalid-executable': ['无法使用选定的可执行文件。请检查程序或重新选择。', 'The selected executable cannot be used. Check it or choose another.'],
  'invalid-resource': ['动作资源无效。请检查项目、名称和配置。', 'Invalid action resource. Check the project, name and settings.'],
  'invalid-store': ['无法读取或校验 Hook 配置。请保留现有配置以便排查。', 'Hook settings could not be read or verified. Keep the existing settings for diagnosis.'],
  'store-limit': ['已达到 Hook 配置上限。请先移除不再使用的脚本、授权或动作资源。',
    'The Hook configuration limit was reached. Remove unused scripts, grants or action resources first.'],
  unavailable: ['当前无法完成 Hook 设置。请返回主窗口后重试。', 'Hook settings are unavailable right now. Return to the main window and try again.'],
};

export const hookEventLabel = (id: HookRule['on'], language: HookLanguage) => localize(eventLabels, id, language);
export const hookCategoryLabel = (id: HookCategory, language: HookLanguage) => localize(categoryLabels, id, language);
export const hookPhaseLabel = (id: HookPhase, language: HookLanguage) => localize(phaseLabels, id, language);
export const hookOutcomeLabel = (id: HookOutcome, language: HookLanguage) => localize(outcomeLabels, id, language);
export const hookSourceLabel = (id: HookSource, language: HookLanguage) => localize(sourceLabels, id, language);

export function hookMatchLabel(rule: HookRule, language: HookLanguage) {
  if (rule.on !== 'tool.progress') return '';
  const zh = language === 'zh';
  const { category, phase } = rule.match;
  return [category ? hookCategoryLabel(category, language) : zh ? '全部类别' : 'All categories',
    phase ? hookPhaseLabel(phase, language) : zh ? '全部阶段' : 'All phases'].join(' · ');
}

export function hookErrorLabel(error: unknown, language: HookLanguage) {
  const message = String(error);
  const zh = language === 'zh';
  const code = /\bhooks:((?:runner:)?[a-z-]+)\b/u.exec(message)?.[1];
  const runtimeError = code && Object.hasOwn(runtimeErrorLabels, code) ? runtimeErrorLabels[code] : undefined;
  if (runtimeError) return runtimeError[zh ? 0 : 1];
  if (message.includes('hooks:unsupported-version')) return zh ? '此 Hook 定义需要其他 API 版本。' : 'This Hook definition requires a different API version.';
  if (message.includes('hooks:invalid-runtime-definition')) return zh ? '处理器定义无效。请检查事件、字段与动作。' : 'Invalid handler definition. Check the event, fields and actions.';
  if (message.includes('hooks:invalid-endpoint')) return zh ? '无法使用此 HTTP 目的地。' : 'This HTTP endpoint cannot be used.';
  if (message.includes('hooks:invalid-bindings'))
    return zh ? '动作绑定已失效。请重新选择此项目的资源。' : 'The action bindings are no longer valid. Select project resources again.';
  if (message.includes('hooks:invalid-definition')) return zh ? 'Hook 定义无效。请检查规则和动作。' : 'The Hook definition is invalid. Review the rule and action.';
  if (message.includes('hooks:project-file-unavailable')) return zh ? '无法读取项目中的 .dfsc/hooks.json。' : 'Could not read .dfsc/hooks.json in this project.';
  if (/hooks:(?:stale|changed)/u.test(message)) return zh ? 'Hook 定义已变更。请重新查看后重试。' : 'The Hook definition changed. Review it and try again.';
  if (/hooks:(?:untrusted|project-unavailable|plugin-unavailable|denied|not-authorized)/u.test(message))
    return zh ? '此项目或 Hook 的授权已失效。' : 'Access to this project or Hook is unavailable.';
  if (/hooks:(?:missing|not-found)/u.test(message)) return zh ? '未找到 Hook 定义。' : 'No Hook definition was found.';
  return zh ? 'Hook 操作未完成。请重试。' : 'The Hook operation could not be completed. Try again.';
}

export function useHookSnapshot<T>(read: (() => Promise<T>) | undefined, interval = 1500) {
  const [snapshot, setSnapshot] = useState<{ read: typeof read; value?: T; error?: unknown }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!read) return;
    let live = true;
    let timer: number;
    const refresh = async () => {
      try {
        const value = await read();
        if (live) setSnapshot({ read, value });
      } catch (error) {
        if (live) setSnapshot({ read, error });
      } finally {
        if (live) timer = window.setTimeout(() => void refresh(), interval);
      }
    };
    void refresh();
    return () => { live = false; window.clearTimeout(timer); };
  }, [read, revision, interval]);
  return { ...(snapshot?.read === read ? snapshot : undefined), reload: () => setRevision(value => value + 1),
    replace: (value: T) => setSnapshot({ read, value }) };
}

export function useHookMutation(language: HookLanguage) {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const perform = async (action: () => Promise<void>) => {
    if (busy.current) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    busy.current = true;
    setPending(true);
    setError('');
    try { await action(); }
    catch (error) { if (!String(error).includes('hooks:cancelled')) setError(hookErrorLabel(error, language)); }
    finally {
      busy.current = false;
      setPending(false);
      if (previous && previous !== document.body) requestAnimationFrame(() => {
        if (document.activeElement === document.body && previous.isConnected && !previous.matches(':disabled')
          && !previous.closest('[hidden], [inert]')) previous.focus({ preventScroll: true });
      });
    }
  };
  return { pending, error, perform, clearError: () => setError('') };
}

export function HookProjectPicker({ projects, value, onChange, testId, language, disabled }: {
  projects: HookProject[]; value: string; onChange(value: string): void; testId: string; language: HookLanguage; disabled?: boolean;
}) {
  const zh = language === 'zh';
  return <label className="hooks-project-control">
    {zh ? '项目' : 'Project'}
    <DisclosureSelect data-testid={testId} value={value} onChange={event => onChange(event.target.value)} disabled={disabled}>
      <option value="">{zh ? '选择项目' : 'Select a project'}</option>
      {projects.map(project => <option key={project.ref} value={project.ref} disabled={!project.trusted}>
        {project.label}{!project.trusted && (zh ? ' · 未授权' : ' · Access unavailable')}
      </option>)}
    </DisclosureSelect>
  </label>;
}

export function HookTime({ at, language }: { at: number; language: HookLanguage }) {
  const date = new Date(at);
  return <time className="hooks-receipt-time" dateTime={date.toISOString()}>
    {date.toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US')}
  </time>;
}

export function HookRunHistory({ rows, projects, language, testId }: {
  rows: HookReceipt[]; projects: HookProject[]; language: HookLanguage; testId: string;
}) {
  const zh = language === 'zh', title = zh ? '执行记录' : 'Hook activity';
  const labels = new Map(projects.map(project => [project.ref, project.label]));
  return <section>
    <h3 data-settings-anchor="hook-runs">{title}</h3>
    <ol className="hooks-rows" aria-label={title} data-testid={testId}>
      {[...rows].sort((a, b) => b.at - a.at).map((row, index) => <li key={`${row.eventId}/${row.revision}/${index}`} data-hook-status={row.status}>
        <div className="hooks-rule-row">
          <div>
            <strong>{localize(receiptLabels, row.status, language)}</strong>
            <small>{[row.ruleId, labels.get(row.projectRef), hookSourceLabel(row.source, language), hookEventLabel(row.event, language), row.actionId, `${row.durationMs} ms`].filter(Boolean).join(' · ')}</small>
          </div>
          <HookTime at={row.at} language={language}/>
        </div>
      </li>)}
    </ol>
    {!rows.length && <p>{zh ? '暂无执行记录。' : 'No Hook activity yet.'}</p>}
  </section>;
}
