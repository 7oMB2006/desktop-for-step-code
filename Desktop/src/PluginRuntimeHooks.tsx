import { useCallback, useRef, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { HookProjectPicker, HookTime, hookErrorLabel, useHookMutation, useHookSnapshot, type HookLanguage } from './HookControls';
import {
  HookProtectionOption, HookRuntimeBindings, HookRuntimeHistory, HookRuntimeScopeSummary, hasRuntimeBindings, isIntervention, runtimeEventLabel,
} from './RuntimeHookControls';
import type { HookRuntimeBridge, HookRuntimePluginSettings } from './hook-runtime-contract';

export type PluginRuntimeSettingsBridge = Pick<HookRuntimeBridge, 'hookRuntimePluginSettings' | 'hookRuntimeAuthorize' | 'hookRuntimeDisable'>;
export type PluginRuntimePanelBridge = Pick<HookRuntimeBridge, 'hookRuntimePluginSettings' | 'hookRuntimePanel'>;

export function canConfigurePluginRuntime(bridge: Partial<PluginRuntimeSettingsBridge>): bridge is PluginRuntimeSettingsBridge {
  return Boolean(bridge.hookRuntimePluginSettings && bridge.hookRuntimeAuthorize && bridge.hookRuntimeDisable);
}
export function canShowPluginRuntimePanel(bridge: Partial<PluginRuntimePanelBridge>): bridge is PluginRuntimePanelBridge {
  return Boolean(bridge.hookRuntimePluginSettings && bridge.hookRuntimePanel);
}

function PluginHandlerRow({ item, projectRef, packageRef, value, bridge, language, busy, reload }: {
  item: HookRuntimePluginSettings['handlers'][number]; projectRef: string; packageRef: string; value: HookRuntimePluginSettings;
  bridge: PluginRuntimeSettingsBridge; language: HookLanguage; busy: boolean; reload(): void;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const { scope, revision } = item;
  const [approving, setApproving] = useState(false);
  const [bindings, setBindings] = useState<Record<string, string>>({});
  const [protection, setProtection] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const action = useHookMutation(language);
  const grants = value.grants.filter(row => row.scope.id === scope.id && row.projectRef === projectRef);
  const current = grants.find(row => row.available);
  const stale = grants.filter(row => row.protection && !row.available);
  const keepsScope = stale.some(row => row.scope.on === scope.on && row.scope.match.category === scope.match.category
    && row.scope.match.phase === scope.match.phase && row.scope.origins.length === scope.origins.length
    && scope.origins.every(origin => row.scope.origins.includes(origin)));
  const needsRebind = Boolean(current && !hasRuntimeBindings(scope.actions, projectRef, value.resources, current.bindings ?? {}));
  const readOnly = Boolean(current && !needsRebind);
  const project = value.projects.find(row => row.ref === projectRef);
  const available = value.supported && Boolean(project?.trusted);
  const disabled = busy || action.pending || !available;
  const required = isIntervention(scope.on);
  const close = () => {
    setApproving(false);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  };
  return <li data-hook-runtime-handler={scope.id}>
    <div className="hooks-rule-row">
      <div>
        <strong>{scope.id}</strong>
        <small>{runtimeEventLabel(scope.on, language)} · {required ? t('执行前决定', 'Before-execution policy') : t('观察与动作', 'Observation and actions')}</small>
        <small>{current ? current.protection ? t('强制保护', 'Required protection') : needsRebind
          ? t('已授权，动作资源不可用', 'Authorized; action resource unavailable') : t('已启用', 'Enabled')
          : t('未授权', 'Not authorized')}</small>
        {!!stale.length && <small className="hooks-runtime-warning"><ShieldAlert size={14} aria-hidden="true"/>
          {t('旧版本不可用，保护仍生效', 'Previous revision unavailable; still blocking')}</small>}
      </div>
      <div className="hooks-actions">
        <button ref={trigger} type="button" data-testid="plugin-runtime-review" disabled={action.pending || busy}
          aria-expanded={approving} onClick={() => {
            action.clearError();
            if (approving) { close(); return; }
            setBindings(current?.bindings ?? {});
            setProtection(required && (keepsScope || Boolean(current?.protection)));
            setApproving(true);
          }}>{approving ? t('关闭详情', 'Close details') : readOnly || !available ? t('查看范围', 'View scope')
            : needsRebind ? t('重新绑定资源', 'Rebind resources') : t('审核授权', 'Review authorization')}</button>
        {current && <button type="button" disabled={action.pending || busy} data-testid="plugin-runtime-revoke"
          onClick={() => void action.perform(async () => {
            await bridge.hookRuntimeDisable(current.key, current.revision);
            reload();
            close();
          })}>{current.protection ? t('关闭保护', 'Disable protection') : t('撤销授权', 'Revoke access')}</button>}
      </div>
    </div>
    {action.error && <p className="hooks-error" role="alert">{action.error}</p>}
    {approving && <div className="hooks-runtime-review">
      <HookRuntimeScopeSummary scope={scope} language={language}/>
      {!!stale.length && <p>{keepsScope && !current ? t('重新授权相同范围可恢复此保护。也可在「设置 → Hooks」中关闭该保护。',
        'Authorizing the same scope can restore this protection. It can also be disabled in Settings → Hooks.')
        : t('旧保护仍覆盖原范围，可在「设置 → Hooks」中审核并关闭。',
          'Previous protection still covers its original scope. Review or disable it in Settings → Hooks.')}</p>}
      {(current || available) && <HookRuntimeBindings actions={scope.actions} projectRef={projectRef} resources={value.resources}
        bindings={bindings} onChange={setBindings} disabled={disabled || readOnly} language={language}/>}
      {required && !readOnly && available && <HookProtectionOption checked={keepsScope || protection} onChange={setProtection} language={language} disabled={disabled || keepsScope}/>}
      {!readOnly && available && <div className="hooks-actions">
        <button type="button" className="primary" data-testid="plugin-runtime-grant"
          disabled={disabled || !hasRuntimeBindings(scope.actions, projectRef, value.resources, bindings)}
          onClick={() => void action.perform(async () => {
            await bridge.hookRuntimeAuthorize({ ref: packageRef, projectRef, handlerId: scope.id, revision, protection: keepsScope || protection, bindings });
            reload();
            close();
          })}>{t('授权此项目的处理器', 'Authorize handler for this project')}</button>
        <button type="button" disabled={action.pending} onClick={close}>{t('取消', 'Cancel')}</button>
      </div>}
    </div>}
  </li>;
}

export function PluginRuntimeHooks({ bridge, packageRef, language, busy }: {
  bridge: PluginRuntimeSettingsBridge; packageRef: string; language: HookLanguage; busy: boolean;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const read = useCallback(() => bridge.hookRuntimePluginSettings(packageRef), [bridge, packageRef]);
  const { value, error, reload } = useHookSnapshot(read);
  const [projectRef, setProjectRef] = useState('');
  const projects = value?.projects ?? [];
  const project = projects.find(row => row.ref === projectRef);
  return <div className="hooks-panel">
    <section>
      <h3>{t('项目处理器', 'Project handlers')}</h3>
      <p>{t('每个处理器单独授权。插件只能读取列出的额外字段，并请求声明内的动作。',
        'Each handler has a separate grant. Plugin handlers can read only the listed additional fields and request only their declared actions.')}</p>
      {!value && <p className={error ? 'hooks-error' : undefined} role={error ? 'alert' : 'status'}>
        {error ? hookErrorLabel(error, language) : t('正在读取项目处理器…', 'Reading project handlers…')}
      </p>}
      {value && !value.supported && <p role="status">{t('当前运行时不支持启用处理器。', 'This runtime cannot enable handlers.')}</p>}
      {value && projects.length > 0 && <HookProjectPicker projects={projects} value={projectRef} onChange={setProjectRef}
        testId="plugin-runtime-project" language={language} disabled={busy}/>}
      {value && !projects.some(row => row.trusted) && <p>{t('请先打开并授权一个项目。', 'Open an authorized project first.')}</p>}
      {value && project && <ul className="hooks-rows" aria-label={t('项目处理器', 'Project handlers')}>
        {value.handlers.map(item => <PluginHandlerRow key={`${projectRef}/${item.scope.id}/${item.revision}`} item={item} value={value}
          projectRef={projectRef} packageRef={packageRef} language={language} bridge={bridge} busy={busy} reload={reload}/>)}
      </ul>}
      {value && !value.handlers.length && <p>{t('此插件未声明运行时处理器。', 'This plugin declares no runtime handlers.')}</p>}
    </section>
    {value && project && <HookRuntimeHistory rows={value.history.filter(row => row.projectRef === projectRef)}
      projects={projects} language={language} testId="plugin-runtime-activity"/>}
  </div>;
}

export function PluginRuntimePanel({ bridge, packageRef, language }: {
  bridge: PluginRuntimePanelBridge; packageRef: string; language: HookLanguage;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const [chosen, setChosen] = useState<string>();
  const readSettings = useCallback(() => bridge.hookRuntimePluginSettings(packageRef), [bridge, packageRef]);
  const { value: settings, error: settingsError } = useHookSnapshot(readSettings);
  const granted = new Set(settings?.supported ? settings.grants.filter(row => row.available && row.scope.actions
    .some(action => action.kind === 'panel.publish')).map(row => row.projectRef) : []);
  const projects = settings?.projects.filter(row => row.trusted && granted.has(row.ref)) ?? [];
  const projectRef = chosen === undefined ? projects[0]?.ref ?? '' : projects.find(row => row.ref === chosen)?.ref ?? '';
  const readPanel = useCallback(() => bridge.hookRuntimePanel(packageRef, projectRef), [bridge, packageRef, projectRef]);
  const { value: entries, error } = useHookSnapshot(projectRef ? readPanel : undefined, 650);
  return <div className="hooks-panel hooks-progress-panel">
    <section>
      {settings && <HookProjectPicker projects={projects} value={projectRef} onChange={setChosen} testId="plugin-runtime-panel-project"
        language={language} disabled={!projects.length}/>}
      {settingsError || error ? <p className="hooks-error" role="alert">{hookErrorLabel(settingsError ?? error, language)}</p>
        : !settings ? <p role="status">{t('正在读取项目授权…', 'Reading project access…')}</p>
          : !projects.length ? <p>{t('请在插件中心授权可发布面板内容的处理器。', 'Authorize a handler that can publish to this panel in Plugin Center.')}</p>
            : projectRef && !entries ? <p role="status">{t('正在读取处理器输出…', 'Reading handler output…')}</p> : null}
      {entries && <ol className="hooks-rows" aria-label={t('处理器输出', 'Handler output')} data-testid="plugin-runtime-panel">
        {entries.map(entry => <li key={entry.id}>
          <div className="hooks-rule-row">
            <div><strong>{entry.handlerId}</strong><small>{entry.actionId}</small></div>
            <HookTime at={entry.at} language={language}/>
          </div>
          {!!Object.keys(entry.fields).length && <dl className="hooks-scope">
            {Object.entries(entry.fields).map(([key, field]) => <div key={key}><dt><code>{key}</code></dt>
              <dd className="hooks-exact">{typeof field === 'string' ? field : String(field)}</dd></div>)}
          </dl>}
        </li>)}
      </ol>}
      {entries && !entries.length && <p>{t('尚无处理器输出。', 'No handler output yet.')}</p>}
    </section>
  </div>;
}
