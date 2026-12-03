import { useCallback, useState } from 'react';
import type { DesktopBridge } from './contracts';
import {
  HookProjectPicker, HookRunHistory, HookTime, hookCategoryLabel, hookErrorLabel, hookEventLabel, hookMatchLabel,
  hookOutcomeLabel, hookPhaseLabel, hookSourceLabel, useHookMutation, useHookSnapshot, type HookLanguage,
} from './HookControls';

export type PluginHooksSettingsBridge = Pick<DesktopBridge, 'hookPluginSettings' | 'hookSetPluginEnabled'>;
export type PluginHooksProgressBridge = Pick<DesktopBridge, 'hookPluginSettings' | 'hookProgress'>;

export function canConfigurePluginHooks(bridge: Partial<PluginHooksSettingsBridge>): bridge is PluginHooksSettingsBridge {
  return Boolean(bridge.hookPluginSettings && bridge.hookSetPluginEnabled);
}

export function canShowPluginProgress(bridge: Partial<PluginHooksProgressBridge>): bridge is PluginHooksProgressBridge {
  return Boolean(bridge.hookPluginSettings && bridge.hookProgress);
}

export function PluginHooksSettings({ bridge, packageRef, language, busy }: {
  bridge: PluginHooksSettingsBridge; packageRef: string; language: HookLanguage; busy: boolean;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const read = useCallback(() => bridge.hookPluginSettings(packageRef), [bridge, packageRef]);
  const { value, error, reload } = useHookSnapshot(read);
  const action = useHookMutation(language);
  const [projectRef, setProjectRef] = useState('');
  const projects = value?.projects ?? [];
  const project = projects.find(project => project.ref === projectRef);
  const selectedRules = value?.rules.filter(rule => rule.projectRef === projectRef) ?? [];
  return <div className="hooks-panel">
    <section>
      <h3>{t('项目授权', 'Project access')}</h3>
      <p>{t('启用后，此插件的面板可在所选项目中显示工具类别、阶段和结果。每个项目单独授权。',
        'Enabling access lets this plugin’s panel show tool categories, phases and outcomes for the selected project. Each project has its own grant.')}</p>
      {!value && <p role={error ? 'alert' : 'status'} className={error ? 'hooks-error' : undefined}>
        {error ? hookErrorLabel(error, language) : t('正在读取插件 Hooks…', 'Reading plugin Hooks…')}
      </p>}
      {value && <HookProjectPicker projects={projects} value={projectRef} testId="plugin-hooks-project" language={language} disabled={action.pending || busy}
        onChange={value => { action.clearError(); setProjectRef(value); }}/>}
      {action.error && <p className="hooks-error" role="alert">{action.error}</p>}
      {project && <ul className="hooks-rows" aria-label={t('项目 Hook 规则', 'Project Hook rules')}>
        {selectedRules.map(row => <li className="hooks-rule-row" key={row.key} data-hook-rule={row.rule.id}>
          <div>
            <strong>{row.rule.id}</strong>
            <small>{[hookSourceLabel(row.source, language), hookEventLabel(row.rule.on, language), hookMatchLabel(row.rule, language)].filter(Boolean).join(' · ')}</small>
            <small>{row.rule.action.id} · {row.enabled ? t('已启用', 'Enabled') : row.available ? t('未启用', 'Disabled') : t('不可用', 'Unavailable')}</small>
          </div>
          {row.source === 'plugin' && <button type="button" data-testid={row.enabled ? 'plugin-hooks-revoke' : 'plugin-hooks-grant'}
            disabled={action.pending || busy || !row.enabled && !row.available} onClick={() => void action.perform(async () => {
              if (!value) return;
              await bridge.hookSetPluginEnabled({ ref: packageRef, projectRef, ruleId: row.rule.id, revision: row.revision, enabled: !row.enabled });
              reload();
            })}>{row.enabled ? t('撤销此订阅', 'Revoke this subscription') : t('允许此项目的订阅', 'Allow this project subscription')}</button>}
        </li>)}
      </ul>}
      {project && !selectedRules.length && <p>{t('此插件未为该项目声明订阅。你可以在 Hooks 设置中使用它的动作创建规则。',
        'This plugin has no subscription for this project. You can use its action in a rule under Hooks settings.')}</p>}
      {value && !projects.length && <p>{t('先打开要授权的项目。', 'Open a project to grant access.')}</p>}
    </section>
    {value && <section>
      <h3>{t('可用动作', 'Available actions')}</h3>
      <ul className="hooks-rows" aria-label={t('可用动作', 'Available actions')}>
        {value.actions.map(action => <li className="hooks-rule-row" key={action.id}><div><strong>{action.label}</strong><small>{action.id}</small></div></li>)}
      </ul>
    </section>}
    <HookRunHistory rows={project ? value?.history.filter(row => row.projectRef === project.ref) ?? [] : []}
      projects={projects} language={language} testId="plugin-hooks-runs"/>
  </div>;
}

export function PluginHooksProgress({ bridge, packageRef, language }: {
  bridge: PluginHooksProgressBridge; packageRef: string; language: HookLanguage;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const [chosenProject, setChosenProject] = useState<string>();
  const readSettings = useCallback(() => bridge.hookPluginSettings(packageRef), [bridge, packageRef]);
  const { value: settings, error: settingsError } = useHookSnapshot(readSettings);
  const actionIds = new Set(settings?.actions.map(action => action.id));
  const grantedProjects = new Set(settings?.rules.flatMap(rule => rule.enabled && rule.available && rule.rule.on === 'tool.progress'
    && actionIds.has(rule.rule.action.id) ? [rule.projectRef] : []));
  const projects = settings?.projects.filter(project => project.trusted && grantedProjects.has(project.ref)) ?? [];
  const projectRef = chosenProject === undefined ? projects[0]?.ref ?? '' : projects.find(project => project.ref === chosenProject)?.ref ?? '';
  const readProgress = useCallback(() => bridge.hookProgress(packageRef, 'progress', projectRef), [bridge, packageRef, projectRef]);
  const { value, error } = useHookSnapshot(projectRef ? readProgress : undefined, 650);
  return <div className="hooks-panel hooks-progress-panel">
    <section>
      {settings && <HookProjectPicker projects={projects} value={projectRef} testId="plugin-hooks-progress-project" language={language}
        onChange={setChosenProject} disabled={!projects.length}/>}
      {settingsError || error ? <p className="hooks-error" role="alert">{hookErrorLabel(settingsError ?? error, language)}</p>
        : !settings ? <p role="status">{t('正在读取项目授权…', 'Reading project access…')}</p>
          : !projects.length ? <p>{t('请在插件中心为一个项目启用进度订阅。', 'Enable a progress subscription for a project in Plugin Center.')}</p>
            : projectRef && !value ? <p role="status">{t('正在读取工具进度…', 'Reading tool progress…')}</p> : null}
      {value?.partial && <p role="status">{t('有部分进度事件未保留。', 'Some progress events were not retained.')}</p>}
      <ol className="hooks-rows" aria-label={t('工具进度', 'Tool progress')} data-testid="plugin-hooks-events">
        {value?.rows.map(row => <li className="hooks-rule-row" key={`${row.sessionRef}/${row.runRef}/${row.toolRef}`}
          data-hook-phase={row.phase} data-hook-category={row.category} data-hook-outcome={row.outcome}>
          <div><strong>{hookCategoryLabel(row.category, language)}</strong>
            <small>{hookPhaseLabel(row.phase, language)}{row.outcome && ` · ${hookOutcomeLabel(row.outcome, language)}`}</small></div>
          <HookTime at={row.at} language={language}/>
        </li>)}
      </ol>
      {value && !value.rows.length && <p>{t('暂无工具进度。', 'No tool progress yet.')}</p>}
    </section>
  </div>;
}
