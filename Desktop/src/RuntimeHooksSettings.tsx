import { useCallback, useRef, useState } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { DisclosureChevron } from './DisclosureChevron';
import { useAnimatedDisclosure } from './useAnimatedDisclosure';
import { hookErrorLabel, useHookMutation, useHookSnapshot, type HookLanguage } from './HookControls';
import { HookLocalScriptSettings, HookScriptDetails } from './HookLocalScriptSettings';
import { HookResourceSettings } from './HookResourceSettings';
import { HookRuntimeHistory, HookRuntimeScopeSummary, runtimeEventLabel } from './RuntimeHookControls';
import type { HookRuntimeBridge, HookRuntimeGrantView, HookRuntimeSettings } from './hook-runtime-contract';

export type GlobalHookRuntimeBridge = Pick<HookRuntimeBridge, 'hookRuntimeSettings' | 'hookRuntimeDisable' | 'hookLocalChoose'
  | 'hookLocalAuthorize' | 'hookRuntimeAddResource' | 'hookRuntimeRemoveResource'>;

export function canConfigureHookRuntime(bridge: Partial<GlobalHookRuntimeBridge>): bridge is GlobalHookRuntimeBridge {
  return Boolean(bridge.hookRuntimeSettings && bridge.hookRuntimeDisable && bridge.hookLocalChoose
    && bridge.hookLocalAuthorize && bridge.hookRuntimeAddResource && bridge.hookRuntimeRemoveResource);
}

function GrantRow({ row, value, language, onDisable, disabled }: {
  row: HookRuntimeGrantView; value: HookRuntimeSettings; language: HookLanguage; onDisable(): void; disabled: boolean;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const [expanded, setExpanded] = useState(false);
  const { details, body } = useAnimatedDisclosure(expanded);
  const project = value.projects.find(item => item.ref === row.projectRef);
  const ready = value.supported && row.available;
  const protectedAndUnavailable = !ready && row.protection && Boolean(project);
  const status = ready ? row.protection ? t('强制保护', 'Required protection') : t('已启用', 'Enabled')
    : protectedAndUnavailable ? t('处理器不可用，保护仍生效', 'Handler unavailable; still blocking')
    : row.protection ? t('已设置强制保护', 'Required protection configured') : t('不可用', 'Unavailable');
  const resources = new Map(value.resources.filter(resource => resource.projectRef === row.projectRef).map(resource => [resource.id, resource]));
  const bindings = Object.entries(row.bindings ?? {});
  return <li data-hook-runtime-grant={row.scope.id} data-hook-status={ready ? 'enabled' : protectedAndUnavailable ? 'protecting' : 'unavailable'}>
    <div className="hooks-rule-row">
      <div>
        <strong>{row.name}</strong>
        <small>{[project?.label ?? t('项目已不可用', 'Project unavailable'),
          row.source === 'local' ? t('本地脚本', 'Local script') : t('插件', 'Plugin'), runtimeEventLabel(row.scope.on, language)].join(' · ')}</small>
        <small className={protectedAndUnavailable ? 'hooks-runtime-warning' : undefined}>
          {row.protection && (ready ? <ShieldCheck size={14} aria-hidden="true"/> : <ShieldAlert size={14} aria-hidden="true"/>)} {status}
        </small>
      </div>
      <button type="button" disabled={disabled} data-testid="hooks-runtime-disable"
        aria-label={row.protection ? t(`关闭 ${row.name} 的保护`, `Disable protection for ${row.name}`)
          : t(`停用 ${row.name}`, `Disable ${row.name}`)}
        onClick={onDisable}>{row.protection ? t('关闭保护', 'Disable protection') : t('停用', 'Disable')}</button>
    </div>
    <details ref={details} className="hooks-runtime-disclosure">
      <summary data-expanded={expanded} onClick={event => { event.preventDefault(); setExpanded(!expanded); }}>
        <DisclosureChevron/>{t('查看授权范围', 'View granted scope')}
      </summary>
      <div ref={body} inert={!expanded} className="hooks-grant-details">
        <HookRuntimeScopeSummary scope={row.scope} language={language}/>
        {row.script && <HookScriptDetails script={row.script} language={language}/>}
        {!!bindings.length && <dl className="hooks-scope">
          {bindings.map(([action, id]) => <div key={action}><dt><code>{action}</code></dt>
            <dd>{resources.get(id)?.name ?? t('资源已不可用', 'Resource unavailable')}</dd></div>)}
        </dl>}
      </div>
    </details>
  </li>;
}

export function RuntimeHooksSettings({ bridge, language }: { bridge: GlobalHookRuntimeBridge; language: HookLanguage }) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const read = useCallback(() => bridge.hookRuntimeSettings(), [bridge]);
  const { value, error, reload, replace } = useHookSnapshot(read);
  const action = useHookMutation(language);
  const heading = useRef<HTMLHeadingElement>(null);
  const save = (next: HookRuntimeSettings) => { replace(next); reload(); };
  return <>
    <section>
      <h3 ref={heading} tabIndex={-1} data-settings-anchor="hook-runtime-grants">{t('事件处理器与保护', 'Event handlers and protections')}</h3>
      {!value && <p className={error ? 'hooks-error' : undefined} role={error ? 'alert' : 'status'}>
        {error ? hookErrorLabel(error, language) : t('正在读取事件处理器…', 'Reading event handlers…')}
      </p>}
      {value && !value.supported && <p role="status">{t('当前运行时不支持事件处理器。已有的强制保护仍会阻止匹配操作，直到你关闭保护。',
        'The current runtime does not support event handlers. Existing required protections still block matching operations until disabled.')}</p>}
      {value && !value.grants.length && <p>{t('暂无已授权的处理器。可在插件中心启用插件处理器，或在此添加本地脚本。',
        'No handlers have project access. Enable a plugin handler in Plugin Center or add a local script here.')}</p>}
      {value?.supported && !value.projects.some(project => project.trusted) && <p>{t('请先打开并授权一个项目。',
        'Open an authorized project before setting up a handler or action resource.')}</p>}
      {action.error && <p className="hooks-error" role="alert">{action.error}</p>}
      {!!value?.grants.length && <ul className="hooks-rows" aria-label={t('事件处理器与保护', 'Event handlers and protections')}>
        {[...value.grants].sort((a, b) => Number(b.protection && !b.available) - Number(a.protection && !a.available)).map(row =>
          <GrantRow key={row.key} row={row} value={value} language={language} disabled={action.pending}
            onDisable={() => void action.perform(async () => {
              save(await bridge.hookRuntimeDisable(row.key, row.revision));
              heading.current?.focus({ preventScroll: true });
            })}/>)}
      </ul>}
    </section>
    {value && <>
      <HookLocalScriptSettings bridge={bridge} value={value} language={language} onSave={save}/>
      <HookResourceSettings bridge={bridge} value={value} language={language} onChange={save}/>
      <HookRuntimeHistory rows={value.history} projects={value.projects} language={language} testId="hook-runtime-activity"/>
    </>}
  </>;
}
