import { useState } from 'react';
import { DisclosureSelect } from './DisclosureSelect';
import { gitTemplateDefaults, gitTemplateFields, gitTemplatesFor, parseGitTemplates, type GitPreferences, type GitTemplateValues } from './git-preferences';
import './git-preferences.css';

export function GitPreferencesSettings({ language, projects, value, save }: {
  language: 'zh' | 'en';
  projects: { id: string; name: string }[];
  value?: GitPreferences;
  save: (project: string | null, templates: GitTemplateValues) => Promise<unknown>;
}) {
  const zh = language === 'zh';
  return <GitPreferencesEditor language={language} projects={projects} value={value} save={save}
    description={zh ? '为新分支、提交和拉取请求填入默认内容。留空使用继承的默认值。'
      : 'Prefill new branches, commits, and pull requests. Leave a field blank to inherit its default.'}/>;
}

function GitPreferencesEditor({ language, projects, value, save, description }: {
  language: 'zh' | 'en'; projects: { id: string; name: string }[]; value?: GitPreferences;
  save: (project: string | null, templates: GitTemplateValues) => Promise<unknown>; description: string;
}) {
  const t = (cn: string, en: string) => language === 'zh' ? cn : en;
  const [project, setProject] = useState('');
  const saved = project ? value?.projects[project] : value?.defaults;
  const [edit, setEdit] = useState<GitTemplateValues>();
  const [state, setState] = useState<'saving' | 'invalid' | 'failed' | 'saved'>();
  const drafts = edit ?? saved ?? {};
  const inherited = project ? gitTemplatesFor(value) : {};
  const preview = gitTemplateDefaults({ defaults: { ...inherited, ...drafts }, projects: {} }, undefined, {
    project: projects.find(item => item.id === project)?.name ?? 'Demo', branch: 'main',
    issue: '292', title: t('保留会话', 'Preserve session'), slug: 'preserve-session',
  });
  const fields = {
    branchName: t('分支命名模板', 'Branch name template'),
    commitMessage: t('提交消息模板', 'Commit message template'),
    prTitle: t('拉取请求标题模板', 'Pull request title template'),
    prBody: t('拉取请求正文模板', 'Pull request body template'),
  };
  async function submit() {
    let templates: GitTemplateValues;
    try { templates = parseGitTemplates(drafts); }
    catch { setState('invalid'); return; }
    setState('saving');
    try { await save(project || null, templates); setEdit(undefined); setState('saved'); }
    catch { setState('failed'); }
  }

  return <form className="git-preferences-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <h3>Git</h3>
    <p>{description}</p>
    <label>
      {t('应用范围', 'Applies to')}
      <DisclosureSelect value={project} disabled={state === 'saving'} onChange={event => {
        setProject(event.target.value); setEdit(undefined); setState(undefined);
      }}>
        <option value="">{t('全局默认', 'Global defaults')}</option>
        {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </DisclosureSelect>
    </label>
    <p>{t('可用占位符', 'Placeholders')} <code>{'{{project}} {{branch}} {{issue}} {{title}} {{slug}}'}</code></p>
    {gitTemplateFields.map(field => {
      const common = {
        value: drafts[field] ?? '', placeholder: inherited[field],
        onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
          setEdit({ ...drafts, [field]: event.target.value }); setState(undefined);
        },
      };
      return <div key={field} className="git-template-field">
        <label>{fields[field]}
          {(field === 'commitMessage' || field === 'prBody') ? <textarea rows={4} {...common}/> : <input type="text" {...common}/>}
        </label>
        {preview[field] && <p><small>{t('预览', 'Preview')}</small> <code>{preview[field]}</code></p>}
      </div>;
    })}
    <button type="submit" disabled={!edit || state === 'saving'}>{t('保存模板', 'Save templates')}</button>
    {state === 'saved' && <p role="status">{t('已保存', 'Saved')}</p>}
    {state === 'failed' && <p role="alert">{t('无法保存模板', 'Could not save templates')}</p>}
    {state === 'invalid' && <p role="alert">{t('检查占位符、模板长度和单行字段。', 'Check the placeholders, template length, and single-line fields.')}</p>}
  </form>;
}
